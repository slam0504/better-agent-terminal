// #13 interaction tests (S5 identity injection x requireIdle warm-up, S2 cancel of combined pending sends).
// Spec: s13 execution spec section 4 (docs/plans/2026-12-03-bat-s13-execution-spec.md in the context-checkpoint repo).
//
// Isolation: throwaway data/config dirs, injected fake SDK, no real SDK / claude CLI / network / keychain. Every environment
// variable is set BEFORE server.mjs is imported. Any TCP/unix connect and any fetch throws.
//
// Failure message prefixes (the reverse checks in spec 4.5 classify failures by them):
//   IDENTITY: BAT_AGENT_SESSION_ID value is wrong
//   REUSE:    query count, LiveQuery object identity, or where a prompt landed is wrong
//   CANCEL:   state / reply after a cancel is wrong, or a prompt reached the SDK after the cancel
//   SETUP:    the scenario was not established (also used by the isolation evidence test)
//
// Run only as described in spec section 2 (env -i, HOME/TMPDIR in a throwaway dir). Not part of test:sidecar.

import test, { after } from 'node:test'
import * as assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

// ---- isolation preamble -----------------------------------------------------------------------------------------------
const realHome = userInfo().homedir
const safeReal = p => { try { return realpathSync(p) } catch { return p } }
if (process.env.HOME && safeReal(process.env.HOME) === safeReal(realHome)) {
  throw new Error('claude-send-s13-interaction.test: refusing to run with the real user HOME; run it as described in the #13 execution spec section 2')
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bat-s13-')))
const cwd = join(root, 'workspace')
mkdirSync(cwd)
process.env.BAT_SIDECAR_DATA_DIR = join(root, 'data')
process.env.BAT_SIDECAR_CLAUDE_BIN = process.execPath
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config')
const BLOCKED = 'blocked by test isolation'
net.Socket.prototype.connect = function blockedConnect() { throw new Error(`${BLOCKED}: socket connect`) }
globalThis.fetch = function blockedFetch() { throw new Error(`${BLOCKED}: fetch`) }
after(() => rmSync(root, { recursive: true, force: true }))

// Value of BAT_AGENT_SESSION_ID when this file was loaded (undefined under env -i); the last test checks it was restored.
const initialIdentity = process.env.BAT_AGENT_SESSION_ID

const { dispatch, __setSendEventForTests } = await import('../src/server.mjs')
const { __setSdkOverrideForTests } = await import('../src/lib/sdk-loader.mjs')
const { sessions, ensureSession } = await import('../src/lib/state.mjs')
const { closeLiveQuery } = await import('../src/handlers/claude-send.mjs')

// ---- helpers ----------------------------------------------------------------------------------------------------------
let nextRequestId = 1
const send = (method, params) => dispatch({ jsonrpc: '2.0', id: nextRequestId++, method, params })
const sendMessage = params => send('claude.sendMessage', params)
const resultOf = reply => reply.result ?? { rpcError: reply.error?.message }
const boundary = () => new Promise(resolve => setImmediate(resolve))

// Fake SDK in the shape of claude-send-deadline.test.mjs, but it records EVERY query() call:
// state.queries = [{ options, pushed: [<message.content of each prompt that reached this query>] }].
// The argument object of query() is the LiveQuery's own _queryArgs, so `options` is the very object the LiveQuery stored.
function fakeSdk() {
  const state = { pushed: [], queries: [], releases: [] }
  state.release = () => { for (const resolve of state.releases.splice(0)) resolve() }
  const waiting = []
  return {
    state,
    pushed(count) {
      if (state.pushed.length >= count) return Promise.resolve()
      return new Promise(resolve => { waiting.push({ count, resolve }) })
    },
    query({ prompt, options }) {
      const entry = { options, pushed: [] }
      state.queries.push(entry)
      const generator = (async function* run() {
        for await (const userMessage of prompt) {
          entry.pushed.push(userMessage?.message?.content)
          state.pushed.push(userMessage?.message?.content)
          const released = new Promise(resolve => { state.releases.push(resolve) })
          for (let i = waiting.length - 1; i >= 0; i -= 1) {
            if (state.pushed.length >= waiting[i].count) waiting.splice(i, 1)[0].resolve()
          }
          await released
          yield { type: 'result', subtype: 'success', result: 'done', session_id: 'fake-sdk-session', duration_ms: 1, num_turns: 1, is_error: false }
        }
      })()
      generator.interrupt = async () => { state.release() }
      return generator
    },
  }
}

// Cleanup only: the deadline stops a broken cleanup from spinning forever and never decides a test result.
const CLEANUP_GUARD_MS = 2000
async function drain(sdk, replies = []) {
  let settled = false
  Promise.allSettled(replies).then(() => { settled = true })
  const deadline = Date.now() + CLEANUP_GUARD_MS
  for (let turn = 0; turn < 20 || (!settled && Date.now() < deadline); turn += 1) {
    sdk.state.release()
    await boundary()
  }
}

const isUserEcho = ({ name, params }) => name === 'claude:message' && params?.message?.role === 'user'

// Runs `body` with the given sessions registered and every global it touches restored in `finally`:
// BAT_AGENT_SESSION_ID, the SDK override, the event hook; live queries closed, sessions deleted.
// `echoes` maps clientMessageId -> snapshot taken synchronously inside the user echo emit (commit is done, performSendMessage
// has not run yet): the session's live query at that moment and how many queries / prompts the SDK had seen.
async function withScenario(ids, body, { sdk = fakeSdk(), identity } = {}) {
  const hadIdentity = Object.hasOwn(process.env, 'BAT_AGENT_SESSION_ID')
  const previousIdentity = process.env.BAT_AGENT_SESSION_ID
  const events = []
  const echoes = new Map()
  const restoreEvents = __setSendEventForTests((name, params) => {
    events.push({ name, params })
    if (isUserEcho({ name, params })) {
      const live = sessions.get(params.sessionId)?.liveQuery
      const queryEntry = live ? sdk.state.queries.find(entry => entry.options === live._queryArgs?.options) : undefined
      echoes.set(params.message.id, {
        live,
        queriesLen: sdk.state.queries.length,
        pushedLen: sdk.state.pushed.length,
        queryEntry,
        queryPushedLen: queryEntry?.pushed.length,
      })
    }
  })
  __setSdkOverrideForTests(sdk)
  if (identity !== undefined) process.env.BAT_AGENT_SESSION_ID = identity
  const states = ids.map(id => {
    const s = ensureSession(id)
    s.options = { cwd }
    s.active = true
    return s
  })
  const inflight = []
  try {
    await body({ states, s: states[0], sdk, events, echoes, track: p => { inflight.push(p); return p } })
  } finally {
    await drain(sdk, inflight)
    for (const [index, id] of ids.entries()) {
      const s = states[index]
      s.pendingPermissions?.clear()
      s.pendingAskUser?.clear()
      closeLiveQuery(s)
      sessions.delete(id)
    }
    __setSdkOverrideForTests(undefined)
    restoreEvents()
    if (hadIdentity) process.env.BAT_AGENT_SESSION_ID = previousIdentity
    else delete process.env.BAT_AGENT_SESSION_ID
  }
}

async function pollUntil(predicate, message) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return
    await boundary()
  }
  assert.fail(message)
}

const hasCommit = result => result.accepted === true && typeof result.committedMonoNs === 'string'

// ---- S5: identity injection x requireIdle warm-up ---------------------------------------------------------------------
const STALE = 'stale-sidecar-value'

test('S5-i: a requireIdle warm-up builds the live query with this terminal\'s BAT_AGENT_SESSION_ID, not a stale inherited value', async () => {
  const id = 's5-i-terminal'
  const requestId = 'mailroom-s5-i'
  await withScenario([id], async ({ s, sdk, echoes, track }) => {
    const reply = resultOf(await track(sendMessage({ sessionId: id, prompt: 'prompt-i', clientMessageId: requestId, requireIdle: true })))
    assert.equal(reply.ok, true, `SETUP: the requireIdle send must answer ok, got ${JSON.stringify(reply)}`)
    assert.equal(hasCommit(reply), true, `SETUP: the reply must be accepted with a string committedMonoNs (requireIdle commit path), got ${JSON.stringify(reply)}`)
    await sdk.pushed(1)
    const snap = echoes.get(requestId)
    assert.ok(snap, 'SETUP: the user echo of the requireIdle send was not observed')
    assert.ok(snap.live, 'REUSE: the live query must already exist when the user echo is emitted (built by the warm-up)')
    assert.equal(snap.queriesLen, 1, `REUSE: exactly one SDK query must exist at echo time, got ${snap.queriesLen}`)
    assert.equal(snap.pushedLen, 0, `REUSE: no prompt may have reached the SDK at echo time, got ${snap.pushedLen}`)
    assert.equal(snap.live._queryArgs.options, sdk.state.queries[0].options, 'REUSE: the live query at echo time must be the one whose options the SDK received')
    assert.equal(sessions.get(id).liveQuery, snap.live, 'REUSE: the session must keep the live query built during warm-up')
    assert.equal(s.liveQuery, snap.live, 'REUSE: the session must keep the live query built during warm-up')
    assert.equal(sdk.state.queries.length, 1, `REUSE: exactly one SDK query may exist after the send, got ${sdk.state.queries.length}`)
    assert.deepEqual(sdk.state.queries[0].pushed, ['prompt-i'], 'REUSE: the prompt must be pushed to the warm-up query')
    const identity = sdk.state.queries[0].options.env.BAT_AGENT_SESSION_ID
    assert.equal(identity, id, `IDENTITY: the live query must carry this terminal's id ${id}, got ${identity}`)
    assert.notEqual(identity, STALE, 'IDENTITY: the stale inherited value must not win')
  }, { identity: STALE })
})

test('S5-ii: requireIdle warm-ups on two terminals give each live query its own terminal ID', async () => {
  const A = 's5-ii-terminal-A'
  const B = 's5-ii-terminal-B'
  await withScenario([A, B], async ({ sdk, echoes, track }) => {
    const replyA = track(sendMessage({ sessionId: A, prompt: 'prompt-A', clientMessageId: 'mailroom-s5-ii-A', requireIdle: true }))
    const replyB = track(sendMessage({ sessionId: B, prompt: 'prompt-B', clientMessageId: 'mailroom-s5-ii-B', requireIdle: true }))
    const resultA = resultOf(await replyA)
    const resultB = resultOf(await replyB)
    assert.equal(hasCommit(resultA), true, `SETUP: terminal A must be accepted with a string committedMonoNs, got ${JSON.stringify(resultA)}`)
    assert.equal(hasCommit(resultB), true, `SETUP: terminal B must be accepted with a string committedMonoNs, got ${JSON.stringify(resultB)}`)
    await sdk.pushed(2)
    const snapA = echoes.get('mailroom-s5-ii-A')
    const snapB = echoes.get('mailroom-s5-ii-B')
    assert.ok(snapA && snapB, 'SETUP: both user echoes must be observed')
    assert.ok(snapA.live && snapA.queryEntry, 'REUSE: terminal A must have a live query registered with the SDK when its echo is emitted')
    assert.ok(snapB.live && snapB.queryEntry, 'REUSE: terminal B must have a live query registered with the SDK when its echo is emitted')
    assert.equal(snapA.queryPushedLen, 0, 'REUSE: A\'s live query must not have received a prompt at echo time')
    assert.equal(snapB.queryPushedLen, 0, 'REUSE: B\'s live query must not have received a prompt at echo time')
    assert.equal(sdk.state.queries.length, 2, `REUSE: exactly two SDK queries must exist, got ${sdk.state.queries.length}`)
    assert.notEqual(snapA.queryEntry, snapB.queryEntry, 'REUSE: A and B must map to different SDK queries')
    assert.deepEqual(snapA.queryEntry.pushed, ['prompt-A'], 'REUSE: A\'s query must receive only prompt-A')
    assert.deepEqual(snapB.queryEntry.pushed, ['prompt-B'], 'REUSE: B\'s query must receive only prompt-B')
    assert.equal(snapA.queryEntry.options.env.BAT_AGENT_SESSION_ID, A, `IDENTITY: A's live query must carry A, got ${snapA.queryEntry.options.env.BAT_AGENT_SESSION_ID}`)
    assert.equal(snapB.queryEntry.options.env.BAT_AGENT_SESSION_ID, B, `IDENTITY: B's live query must carry B, got ${snapB.queryEntry.options.env.BAT_AGENT_SESSION_ID}`)
    assert.notEqual(snapA.queryEntry.options.env, snapB.queryEntry.options.env, 'IDENTITY: the two queries must not share one env object')
    assert.equal(sessions.get(A).liveQuery, snapA.live, 'REUSE: A must keep its own live query')
    assert.equal(sessions.get(B).liveQuery, snapB.live, 'REUSE: B must keep its own live query')
    assert.notEqual(sessions.get(A).liveQuery, sessions.get(B).liveQuery, 'REUSE: A and B must not share a live query')
  }, { identity: STALE })
})

test('S5-iii: after a requireIdle commit the prompt goes to the query built during warm-up and later requireIdle sends reuse it', async () => {
  const id = 's5-iii-terminal'
  const STALE_LATER = 'stale-after-warm-up'
  await withScenario([id], async ({ s, sdk, echoes, track }) => {
    const first = resultOf(await track(sendMessage({ sessionId: id, prompt: 'prompt-1', clientMessageId: 'mailroom-s5-iii-1', requireIdle: true })))
    assert.equal(hasCommit(first), true, `SETUP: the first requireIdle send must be accepted with a string committedMonoNs, got ${JSON.stringify(first)}`)
    await sdk.pushed(1)
    sdk.state.release()
    await pollUntil(
      () => s.clientMessageRequests.get('mailroom-s5-iii-1')?.status === 'fulfilled' && !s.streaming && !s.sendQueue && !s.runtimeStatus && s.liveQuery && !s.liveQuery.isClosed,
      'SETUP: the session did not return to idle with an open live query after the first turn',
    )
    process.env.BAT_AGENT_SESSION_ID = STALE_LATER
    const second = resultOf(await track(sendMessage({ sessionId: id, prompt: 'prompt-2', clientMessageId: 'mailroom-s5-iii-2', requireIdle: true })))
    assert.equal(hasCommit(second), true, `SETUP: the second requireIdle send must be accepted with a string committedMonoNs, got ${JSON.stringify(second)}`)
    await sdk.pushed(2)
    const snap1 = echoes.get('mailroom-s5-iii-1')
    const snap2 = echoes.get('mailroom-s5-iii-2')
    assert.ok(snap1 && snap2, 'SETUP: both user echoes must be observed')
    assert.ok(snap1.live, 'REUSE: the first send must have a live query built during warm-up at echo time')
    assert.equal(snap1.queriesLen, 1, `REUSE: exactly one SDK query at the first echo, got ${snap1.queriesLen}`)
    assert.equal(snap1.pushedLen, 0, `REUSE: no prompt may have reached the SDK at the first echo, got ${snap1.pushedLen}`)
    assert.equal(snap2.live, snap1.live, 'REUSE: the second send must see the same live query as the first')
    assert.equal(snap2.queriesLen, 1, `REUSE: still exactly one SDK query at the second echo, got ${snap2.queriesLen}`)
    assert.equal(sdk.state.queries.length, 1, `REUSE: exactly one SDK query for the whole run, got ${sdk.state.queries.length}`)
    assert.deepEqual(sdk.state.queries[0].pushed, ['prompt-1', 'prompt-2'], 'REUSE: both prompts must go to the one query, in order')
    assert.equal(sessions.get(id).liveQuery, snap1.live, 'REUSE: the session must still hold the warm-up live query')
    const identity = sdk.state.queries[0].options.env.BAT_AGENT_SESSION_ID
    assert.equal(identity, id, `IDENTITY: the live query must carry this terminal's id ${id}, got ${identity}`)
    assert.equal(sdk.state.queries.some(q => q.options.env.BAT_AGENT_SESSION_ID === STALE_LATER), false, 'IDENTITY: no query may carry the value set after warm-up')
  }, { identity: STALE })
})

// ---- S2: one cancel RPC, two pending sends ----------------------------------------------------------------------------
// The SDK override is a gate Promise held by the test, so the requireIdle warm-up is parked inside loadAnthropicSdk().
// Both sends and the setup check run in the same tick (the handler has no await before the warm-up starts or before the
// default send registers its cancel token), then the cancel RPC runs in that same tick.
const isExactNotReady = reply => reply?.ok === false && reply.busy === true && reply.reason === 'not_ready'
  && Object.keys(reply).length === 3

async function cancelCombinedCase(method, expectedCancelReply) {
  const id = `s2-${method}`
  const gatedId = `mailroom-s2-${method}`
  const plainId = `user-s2-${method}`
  await withScenario([id], async ({ s, sdk, track }) => {
    let openGate
    __setSdkOverrideForTests(new Promise(resolve => { openGate = resolve }))
    let gated
    let plain
    try {
      gated = track(sendMessage({ sessionId: id, prompt: 'gated prompt', clientMessageId: gatedId, requireIdle: true }))
      plain = track(sendMessage({ sessionId: id, prompt: 'default prompt', clientMessageId: plainId }))
      assert.ok(s.pendingSendCancel, 'SETUP: the warming requireIdle send must have registered s.pendingSendCancel')
      assert.equal(s.pendingSendCancels instanceof Set && s.pendingSendCancels.size >= 1, true, 'SETUP: the queued default send must have registered a token in s.pendingSendCancels')
      const cancelReply = resultOf(await send(method, { sessionId: id }))
      assert.deepEqual(cancelReply, expectedCancelReply, `SETUP: ${method} must answer ${JSON.stringify(expectedCancelReply)}`)
    } finally {
      openGate(sdk)
    }
    const gatedReply = resultOf(await gated)
    const plainReply = resultOf(await plain)
    assert.equal(s.pendingSendCancel, null, 'CANCEL: s.pendingSendCancel must be null after the cancel')
    assert.equal(s.pendingSendCancels.size, 0, 'CANCEL: s.pendingSendCancels must be empty after the cancel')
    assert.equal(isExactNotReady(gatedReply), true, `CANCEL: the requireIdle send must answer exactly { ok: false, busy: true, reason: 'not_ready' }, got ${JSON.stringify(gatedReply)}`)
    assert.equal(plainReply.ok === false && plainReply.cancelled === true, true, `CANCEL: the default send must answer ok false with cancelled true, got ${JSON.stringify(plainReply)}`)
    assert.equal(sdk.state.queries.length, 0, `CANCEL: no SDK query may be created after the cancel, got ${sdk.state.queries.length}`)
    assert.equal(sdk.state.pushed.length, 0, `CANCEL: no prompt may reach the SDK after the cancel, got ${sdk.state.pushed.length}`)
    assert.equal(Boolean(s.liveQuery), false, 'CANCEL: no live query may remain after the cancel')
    assert.equal(Boolean(s.runtimeStatus), false, 'CANCEL: runtimeStatus must be cleared after the cancel')
    assert.equal(s.clientMessageRequests.has(gatedId), false, 'CANCEL: the cancelled requireIdle send must not leave a dedup record')
    // The default send is different, by the handler's own order: claude-send.mjs writes its dedup record (line 1619) and emits
    // the user echo (line 1622) when it is queued, before the cancel; the queue entry is then skipped with
    // { ok: false, cancelled: true } (line 1664) and `queued.then` (lines 1674-1681) settles the record as 'fulfilled' with that result.
    await pollUntil(() => s.clientMessageRequests.get(plainId)?.status !== 'pending', 'CANCEL: the default send\'s dedup record never settled')
    const record = s.clientMessageRequests.get(plainId)
    assert.equal(record?.status, 'fulfilled', `CANCEL: the cancelled default send's record must be fulfilled, got ${JSON.stringify(record)}`)
    assert.deepEqual(record.result, { ok: false, cancelled: true }, 'CANCEL: the cancelled default send\'s record must hold the cancelled result')
  })
}

test('S2: claude.abortSession cancels a warming requireIdle send and a default send queued behind it together', async () => {
  await cancelCombinedCase('claude.abortSession', { ok: true })
})

test('S2: claude.interruptTurn cancels a warming requireIdle send and a default send queued behind it together', async () => {
  await cancelCombinedCase('claude.interruptTurn', { ok: false, error: 'no active turn to interrupt' })
})

// ---- isolation evidence (keep last) -----------------------------------------------------------------------------------
test('test isolation: throwaway dirs, real HOME refused, connections and fetch blocked, no stale BAT_AGENT_SESSION_ID leaks between tests', async () => {
  assert.ok(process.env.BAT_SIDECAR_DATA_DIR.startsWith(root), 'SETUP: BAT_SIDECAR_DATA_DIR must be under the throwaway root')
  assert.ok(process.env.CLAUDE_CONFIG_DIR.startsWith(root), 'SETUP: CLAUDE_CONFIG_DIR must be under the throwaway root')
  assert.notEqual(process.env.HOME && safeReal(process.env.HOME), safeReal(realHome), 'SETUP: HOME must not be the real HOME')
  for (const port of [9876, 8765]) {
    assert.throws(() => net.connect(port, '127.0.0.1'), new RegExp(BLOCKED), 'SETUP: net.connect must be blocked')
  }
  assert.throws(() => globalThis.fetch('http://127.0.0.1:9876/'), new RegExp(BLOCKED), 'SETUP: fetch must be blocked')
  assert.equal(process.env.BAT_AGENT_SESSION_ID, initialIdentity, 'SETUP: BAT_AGENT_SESSION_ID must be back to its value at file load')
})
