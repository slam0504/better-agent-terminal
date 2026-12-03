// T1a / CP-T1a-1: claude.sendMessage `requireIdle` and the D3 `accepted` flag on duplicate results.
// Plan: plans/mailroom-delivery-phase2a.md sections 3.2, 4.2 (S-1..S-6, S-8..S-12, S-13 static) and 4.6 (K-17 boundary, partial).
// Written BEFORE the implementation: against the current handler `requireIdle` is ignored, so the "busy" and "accepted" tests
// fail on their own assertions; the remaining tests are regressions that must keep passing once the handler is wired.
//
// Isolation (plan 5.3): throwaway data/config dirs, decoy CLI binary, injected fake SDK, no real SDK / claude CLI / network /
// keychain. Every environment variable is set BEFORE server.mjs is imported. Any TCP/unix connect and any fetch throws.
//
// Run only through scripts/test-isolation/run.sh node-test (allowlist entry required).

import test, { after } from 'node:test'
import * as assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

// ---- isolation preamble -----------------------------------------------------------------------------------------------
const realHome = userInfo().homedir
const safeReal = p => { try { return realpathSync(p) } catch { return p } }
if (process.env.HOME && safeReal(process.env.HOME) === safeReal(realHome)) {
  throw new Error('claude-send-require-idle.test: refusing to run with the real user HOME; run it through scripts/test-isolation/run.sh')
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bat-require-idle-')))
const cwd = join(root, 'workspace')
mkdirSync(cwd)
process.env.BAT_SIDECAR_DATA_DIR = join(root, 'data')
process.env.BAT_SIDECAR_CLAUDE_BIN = process.execPath
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config')
const BLOCKED = 'blocked by test isolation'
net.Socket.prototype.connect = function blockedConnect() { throw new Error(`${BLOCKED}: socket connect`) }
globalThis.fetch = function blockedFetch() { throw new Error(`${BLOCKED}: fetch`) }
after(() => rmSync(root, { recursive: true, force: true }))

const { dispatch, __setSendEventForTests } = await import('../src/server.mjs')
const { __setSdkOverrideForTests } = await import('../src/lib/sdk-loader.mjs')
const { sessions, ensureSession } = await import('../src/lib/state.mjs')

// ---- helpers ----------------------------------------------------------------------------------------------------------
// Progress is decided by events the test controls or observes, never by how long a reply takes: dispatch() enters the
// handler without an await and the handler body has none, so whatever an accepting handler writes (dedup record, user
// echo, queue link) is already there when sendMessage() returns; prompts reaching the fake SDK and turns the test
// releases cover the rest. A reply that never comes is not turned into a result here: node cancels the test once the
// event loop is empty, and the run's wall-clock limit (scripts/test-isolation) covers a loop that stays busy.
let nextRequestId = 1
const send = (method, params) => dispatch({ jsonrpc: '2.0', id: nextRequestId++, method, params })
const sendMessage = params => send('claude.sendMessage', params)
const resultOf = reply => reply.result ?? { rpcError: reply.error?.message }

// Same shape as claude-send-ack.test.mjs: the turn hangs until the test releases it. `pushed(count)` resolves once that
// many prompts have reached the SDK; `state.release` for the newest turn exists from that moment on.
function fakeSdk() {
  const state = { pushed: [], queryCalls: 0, release: null }
  const waiting = []
  return {
    state,
    pushed(count) {
      if (state.pushed.length >= count) return Promise.resolve()
      return new Promise(resolve => { waiting.push({ count, resolve }) })
    },
    query({ prompt }) {
      state.queryCalls += 1
      const generator = (async function* run() {
        for await (const userMessage of prompt) {
          state.pushed.push(userMessage)
          const released = new Promise(resolve => { state.release = resolve })
          for (let i = waiting.length - 1; i >= 0; i -= 1) {
            if (state.pushed.length >= waiting[i].count) waiting.splice(i, 1)[0].resolve()
          }
          await released
          yield { type: 'result', subtype: 'success', result: 'done', session_id: 'fake-sdk-session', duration_ms: 1, num_turns: 1, is_error: false }
        }
      })()
      generator.interrupt = async () => { state.release?.() }
      return generator
    },
  }
}

// Cleanup only: keeps releasing held turns until every tracked reply has settled. The deadline stops a broken cleanup
// from spinning forever and never decides a test result.
const CLEANUP_GUARD_MS = 2000
async function drain(sdk, replies = []) {
  let settled = false
  Promise.allSettled(replies).then(() => { settled = true })
  const deadline = Date.now() + CLEANUP_GUARD_MS
  for (let turn = 0; turn < 20 || (!settled && Date.now() < deadline); turn += 1) {
    sdk.state.release?.()
    await new Promise(resolve => setImmediate(resolve))
  }
}

// Runs `body` with a fake SDK, a captured event stream and a seeded session, and always cleans up (turns released,
// session deleted, overrides cleared) so a failing assertion never leaks into the next test.
async function withSession(id, body, { patch = {}, sdk = fakeSdk() } = {}) {
  const events = []
  const restoreEvents = __setSendEventForTests((name, params) => { events.push({ name, params }) })
  __setSdkOverrideForTests(sdk)
  const s = ensureSession(id)
  s.options = { cwd }
  s.active = true
  Object.assign(s, patch)
  const inflight = []
  try {
    await body({ s, sdk, events, track: p => { inflight.push(p); return p } })
  } finally {
    await drain(sdk, inflight)
    s.pendingPermissions?.clear()
    s.pendingAskUser?.clear()
    sessions.delete(id)
    __setSdkOverrideForTests(undefined)
    restoreEvents()
  }
}

const userEchoes = events => events.filter(e => e.name === 'claude:message' && e.params?.message?.role === 'user')

async function pollUntil(predicate, what) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.fail(`${what} did not happen`)
}

// A busy refusal must leave no trace: no dedup record, no user echo, no SDK work, queue and resting untouched.
function assertNoTrace({ s, sdk, events }, requestId, before) {
  assert.equal(s.clientMessageRequests.has(requestId), false, 'no clientMessageRequests record may be written')
  assert.equal(userEchoes(events).length, 0, 'no claude:message user echo may be emitted')
  assert.equal(sdk.state.queryCalls, 0, 'no SDK query may be started')
  assert.equal(sdk.state.pushed.length, 0, 'nothing may reach the SDK')
  assert.equal(s.sendQueue, before.sendQueue, 'sendQueue must be unchanged')
  assert.equal(s.isResting, before.isResting, 'isResting must be unchanged')
}

// `arrange` makes the session busy; it may return a function that lets a send that was wrongly queued run on, so the
// cleanup of a failing run does not wait on a queue nobody opens.
async function busyCase(id, reason, arrange) {
  const requestId = `mailroom-${id}`
  await withSession(id, async ctx => {
    const { s } = ctx
    const unblock = arrange(s)
    const before = { sendQueue: s.sendQueue, isResting: s.isResting }
    try {
      const reply = ctx.track(sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: requestId, requireIdle: true }))
      assertNoTrace(ctx, requestId, before)
      assert.deepEqual(resultOf(await reply), { ok: false, busy: true, reason }, `the reply must be the busy refusal for ${reason}`)
      assertNoTrace(ctx, requestId, before)
    } finally {
      unblock?.()
    }
  })
}

// ---- busy refusals (S-1 .. S-6, S-11) ---------------------------------------------------------------------------------
test('require idle refuses with busy streaming and leaves no trace while a turn is streaming', async () => {
  await busyCase('ri-streaming', 'streaming', s => { s.streaming = true })
})

test('require idle refuses with busy queued and leaves no trace while a send is already queued', async () => {
  await busyCase('ri-queued', 'queued', s => {
    let open
    s.sendQueue = new Promise(resolve => { open = resolve })
    return open
  })
})

test('require idle refuses with busy pending_permission and leaves no trace while a permission prompt is open', async () => {
  await busyCase('ri-permission', 'pending_permission', s => { s.pendingPermissions.set('tool-1', {}) })
})

test('require idle refuses with busy pending_ask_user and leaves no trace while a question is open', async () => {
  await busyCase('ri-ask-user', 'pending_ask_user', s => { s.pendingAskUser.set('tool-1', {}) })
})

test('require idle refuses with busy resting and does not clear isResting', async () => {
  await busyCase('ri-resting', 'resting', s => { s.isResting = true })
})

test('require idle refuses with busy runtime_status when runtimeStatus is set but streaming is still false', async () => {
  await busyCase('ri-runtime-status', 'runtime_status', s => { s.runtimeStatus = 'starting'; s.streaming = false })
})

test('require idle refuses with busy reloading instead of throwing while the session is reloading', async () => {
  await busyCase('ri-reloading', 'reloading', s => { s.reloading = true })
})

test('a default call while the session is reloading still throws and writes no dedup record', async () => {
  await withSession('ri-reloading-default', async ({ s }) => {
    s.reloading = true
    const reply = await sendMessage({ sessionId: 'ri-reloading-default', prompt: 'hello', clientMessageId: 'mailroom-reloading-default' })
    assert.match(reply.error?.message ?? '', /reloading/i)
    assert.equal(s.clientMessageRequests.has('mailroom-reloading-default'), false)
  })
})

// ---- dedup runs before the idle check, and the D3 accepted flag (S-8, S-9) -------------------------------------------
test('a duplicate clientMessageId is answered as duplicate pending, not busy, even though the first send made the session streaming', async () => {
  await withSession('ri-dup-before-idle', async ({ track }) => {
    const first = await track(sendMessage({ sessionId: 'ri-dup-before-idle', prompt: 'one', clientMessageId: 'mailroom-dup-1' }))
    assert.equal(resultOf(first).accepted, true)
    const again = await track(sendMessage({ sessionId: 'ri-dup-before-idle', prompt: 'one', clientMessageId: 'mailroom-dup-1', requireIdle: true }))
    const result = resultOf(again)
    assert.equal(result.duplicate, true)
    assert.equal(result.pending, true)
    assert.equal(result.busy, undefined)
  })
})

test('a pending duplicate of a request that reached the SDK carries accepted true', async () => {
  await withSession('ri-accepted-pending', async ({ track }) => {
    const first = await track(sendMessage({ sessionId: 'ri-accepted-pending', prompt: 'one', clientMessageId: 'mailroom-acc-1' }))
    assert.equal(resultOf(first).accepted, true)
    const again = await track(sendMessage({ sessionId: 'ri-accepted-pending', prompt: 'one', clientMessageId: 'mailroom-acc-1', requireIdle: true }))
    assert.deepEqual(resultOf(again), { ok: true, duplicate: true, pending: true, accepted: true }, 'a pending duplicate of an accepted request must carry accepted true')
  })
})

test('a completed duplicate of a request that reached the SDK carries accepted true', async () => {
  await withSession('ri-accepted-done', async ({ s, sdk, track }) => {
    const first = await track(sendMessage({ sessionId: 'ri-accepted-done', prompt: 'one', clientMessageId: 'mailroom-acc-2' }))
    assert.equal(resultOf(first).accepted, true)
    await sdk.pushed(1)
    sdk.state.release()
    await pollUntil(() => s.clientMessageRequests.get('mailroom-acc-2')?.status === 'fulfilled', 'the first request completing')
    const again = await track(sendMessage({ sessionId: 'ri-accepted-done', prompt: 'one', clientMessageId: 'mailroom-acc-2', requireIdle: true }))
    const result = resultOf(again)
    assert.equal(result.duplicate, true)
    assert.equal(result.ok, true)
    assert.equal(result.accepted, true, 'a completed duplicate of an accepted request must carry accepted true')
  })
})

test('a duplicate of a queued send cancelled before it reached the SDK carries no accepted flag', async () => {
  await withSession('ri-no-accept-cancelled', async ({ s, sdk, track }) => {
    const first = await track(sendMessage({ sessionId: 'ri-no-accept-cancelled', prompt: 'one', suppressUserEcho: true }))
    assert.equal(resultOf(first).accepted, true)
    await sdk.pushed(1)
    const second = track(sendMessage({ sessionId: 'ri-no-accept-cancelled', prompt: 'two', clientMessageId: 'mailroom-cancelled', suppressUserEcho: true }))
    await send('claude.interruptTurn', { sessionId: 'ri-no-accept-cancelled' })
    assert.deepEqual(resultOf(await second), { ok: false, cancelled: true })
    await pollUntil(() => s.clientMessageRequests.get('mailroom-cancelled')?.status === 'fulfilled', 'the cancelled request completing')
    const again = await track(sendMessage({ sessionId: 'ri-no-accept-cancelled', prompt: 'two', clientMessageId: 'mailroom-cancelled', requireIdle: true }))
    assert.equal(resultOf(again).duplicate, true)
    assert.equal('accepted' in resultOf(again), false, 'a request that never reached the SDK must not be reported accepted')
    assert.equal(sdk.state.pushed.length, 1, 'only the first prompt reached the SDK')
  })
})

test('a duplicate of an SDK-unavailable stub reply carries no accepted flag even though the stub result is ok', async () => {
  await withSession('ri-no-accept-stub', async ({ s, track }) => {
    __setSdkOverrideForTests(null)
    const first = await track(sendMessage({ sessionId: 'ri-no-accept-stub', prompt: 'one', clientMessageId: 'mailroom-stub', suppressUserEcho: true }))
    assert.deepEqual(resultOf(first), { ok: true, stub: true })
    await pollUntil(() => s.clientMessageRequests.get('mailroom-stub')?.status === 'fulfilled', 'the stub request completing')
    const again = await track(sendMessage({ sessionId: 'ri-no-accept-stub', prompt: 'one', clientMessageId: 'mailroom-stub', requireIdle: true }))
    assert.equal(resultOf(again).duplicate, true)
    assert.equal('accepted' in resultOf(again), false)
  })
})

test('a duplicate of a rejected request still throws the original error', async () => {
  await withSession('ri-dup-rejected', async ({ s }) => {
    s.clientMessageRequests.set('mailroom-rejected', { status: 'rejected', error: 'previous send exploded', acceptedAt: Date.now() })
    const reply = await sendMessage({ sessionId: 'ri-dup-rejected', prompt: 'one', clientMessageId: 'mailroom-rejected', requireIdle: true })
    assert.match(reply.error?.message ?? '', /previous send exploded/)
  })
})

// ---- default calls keep today's behaviour (S-10) ----------------------------------------------------------------------
test('a default call while resting still clears isResting, emits the user echo and is accepted', async () => {
  await withSession('ri-default-resting', async ({ s, sdk, events, track }) => {
    s.isResting = true
    const reply = await track(sendMessage({ sessionId: 'ri-default-resting', prompt: 'hello', clientMessageId: 'mailroom-default-1' }))
    assert.deepEqual(resultOf(reply), { ok: true, accepted: true, queued: false })
    assert.equal(s.isResting, false)
    assert.equal(userEchoes(events).length, 1)
    await sdk.pushed(1)
    assert.equal(sdk.state.pushed.length, 1)
  })
})

// The queue is a real one: the first turn is held inside the fake SDK until the test releases it.
test('a default call behind an existing queue still queues, emits the user echo and answers once the queue opens', async () => {
  await withSession('ri-default-queued', async ({ sdk, events, track }) => {
    const first = await track(sendMessage({ sessionId: 'ri-default-queued', prompt: 'first', suppressUserEcho: true }))
    assert.equal(resultOf(first).accepted, true)
    await sdk.pushed(1)
    let answered = false
    const queued = track(sendMessage({ sessionId: 'ri-default-queued', prompt: 'hello', clientMessageId: 'mailroom-default-2' }))
    queued.then(() => { answered = true })
    assert.equal(userEchoes(events).length, 1)
    // With the live query already open, a send that skipped the queue would be answered through promise reactions
    // alone; one macrotask later all of those have run, so an unanswered reply here is waiting on the held turn.
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(answered, false, 'a queued default call must wait for the turn ahead of it')
    sdk.state.release()
    assert.deepEqual(resultOf(await queued), { ok: true, accepted: true, queued: true })
    await sdk.pushed(2)
    assert.equal(sdk.state.pushed.length, 2, 'the queued prompt reaches the SDK once the turn ahead of it has ended')
  })
})

test('values other than boolean true for requireIdle behave exactly like a default call', async () => {
  for (const [index, value] of ['true', 1, 'yes', false, null].entries()) {
    const id = `ri-non-true-${index}`
    await withSession(id, async ({ s, track }) => {
      s.isResting = true
      const reply = await track(sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: `mailroom-non-true-${index}`, requireIdle: value }))
      assert.deepEqual(resultOf(reply), { ok: true, accepted: true, queued: false }, `requireIdle=${JSON.stringify(value)}`)
      assert.equal(s.isResting, false, `requireIdle=${JSON.stringify(value)} must not keep resting`)
    })
  }
})

// ---- race in the same tick (S-12) -------------------------------------------------------------------------------------
test('a require idle call dispatched in the same tick as an earlier send sees its queue and is refused as busy queued', async () => {
  await withSession('ri-race', async ({ s, sdk, events, track }) => {
    const first = track(sendMessage({ sessionId: 'ri-race', prompt: 'first', clientMessageId: 'mailroom-race-1' }))
    const second = track(sendMessage({ sessionId: 'ri-race', prompt: 'second', clientMessageId: 'mailroom-race-2', requireIdle: true }))
    assert.equal(s.clientMessageRequests.has('mailroom-race-2'), false, 'the refused request must not be recorded')
    assert.equal(userEchoes(events).length, 1, 'only the first send may emit a user echo')
    assert.deepEqual(resultOf(await second), { ok: false, busy: true, reason: 'queued' }, 'the reply must be the busy refusal for queued')
    assert.equal(resultOf(await first).accepted, true)
    await sdk.pushed(1)
    assert.equal(sdk.state.pushed.length, 1, 'only the first prompt may reach the SDK')
  })
})

// ---- static ordering checks (S-13 and the K-17 boundary): read the handler source, no import of the SDK ---------------
const sendSource = readFileSync(new URL('../src/handlers/claude-send.mjs', import.meta.url), 'utf8')
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
const handlerSource = (() => {
  const start = sendSource.indexOf("registerHandler('claude.sendMessage'")
  const end = sendSource.indexOf('registerHandler(', start + 1)
  return stripComments(sendSource.slice(start, end === -1 ? undefined : end))
})()

test('the claude.sendMessage handler has no await between the requireIdle check and the dedup record write', () => {
  const check = handlerSource.indexOf('requireIdle')
  assert.notEqual(check, -1, 'the handler does not read requireIdle yet')
  const write = handlerSource.indexOf('clientMessageRequests.set(', check)
  assert.notEqual(write, -1, 'the dedup record write must come after the requireIdle check')
  assert.doesNotMatch(handlerSource.slice(check, write), /\bawait\b/, 'an await between the check and the write breaks the critical section')
})

// ---- K-17 boundary (plan 5.11 B, 9.1.4): warm-up must never move ahead of the cwd checks ------------------------------
// Partial coverage only: the "no cwd" preflight (dynamic) and the source order (static). The "cwd points to a directory
// that does not exist" case needs the real SDK loader and is NOT exercised here, so these two tests do not complete K-17.
test('a session without cwd is rejected with session has no cwd before any SDK work, with or without requireIdle', async () => {
  for (const requireIdle of [true, undefined]) {
    const id = `ri-no-cwd-${requireIdle === true}`
    const sdk = fakeSdk()
    const events = []
    const restoreEvents = __setSendEventForTests((name, params) => { events.push({ name, params }) })
    __setSdkOverrideForTests(sdk)
    ensureSession(id).options = null
    try {
      const reply = await sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: `mailroom-${id}`, requireIdle })
      assert.match(reply.error?.message ?? reply.result?.error ?? '', /session has no cwd/i)
      assert.equal(sessions.has(id), false, 'the phantom session must be deleted')
      assert.equal(sdk.state.queryCalls, 0, 'the SDK must not be touched')
      assert.equal(events.length, 0, 'no event may be emitted')
    } finally {
      sessions.delete(id)
      __setSdkOverrideForTests(undefined)
      restoreEvents()
    }
  }
})

test('the missing-cwd check in buildQueryOptions stays ahead of the CLI binary resolution and the handler does no warm-up before its cwd preflight', () => {
  const cwdCheck = sendSource.indexOf('!isExistingDirectory(cwd)')
  const resolve = sendSource.indexOf('await resolveClaudeCliBinaryWithInstall()')
  assert.notEqual(cwdCheck, -1)
  assert.notEqual(resolve, -1)
  assert.ok(cwdCheck < resolve, 'the cwd existence check must come before resolveClaudeCliBinaryWithInstall')
  const preflight = handlerSource.indexOf('missingSessionCwdError(')
  assert.notEqual(preflight, -1)
  for (const warmUp of ['loadAnthropicSdk(', 'ensureLiveQuery(', 'resolveClaudeCliBinaryWithInstall(']) {
    const at = handlerSource.indexOf(warmUp)
    assert.ok(at === -1 || at > preflight, `${warmUp} must not run before the cwd preflight`)
  }
  // Warm-up call chain: handler -> startRequireIdleWarmUp -> warmUpLiveQuery -> loadAnthropicSdk + ensureLiveQuery. Other
  // call sites of the SDK loader and ensureLiveQuery (reload, performSendMessage) are legitimate and not restricted here.
  const warmUpStart = handlerSource.indexOf('startRequireIdleWarmUp(')
  assert.notEqual(warmUpStart, -1, 'the handler must start the requireIdle warm-up through startRequireIdleWarmUp(')
  assert.ok(warmUpStart > preflight, 'startRequireIdleWarmUp( must come after the cwd preflight')
  const code = stripComments(sendSource)
  const bodyOf = declaration => {
    const start = code.indexOf(declaration)
    assert.notEqual(start, -1, `${declaration} must be declared in claude-send.mjs`)
    const next = code.slice(start + declaration.length).search(/^(?:function|async function|export)\b/m)
    assert.notEqual(next, -1, `a top-level declaration must follow ${declaration}`)
    return code.slice(start, start + declaration.length + next)
  }
  assert.ok(bodyOf('function startRequireIdleWarmUp').includes('warmUpLiveQuery('), 'startRequireIdleWarmUp must call warmUpLiveQuery(')
  const warmUpBody = bodyOf('async function warmUpLiveQuery')
  assert.ok(warmUpBody.includes('loadAnthropicSdk('), 'warmUpLiveQuery must load the SDK')
  assert.ok(warmUpBody.includes('ensureLiveQuery('), 'warmUpLiveQuery must bring up the live query')
})

// ---- isolation evidence -----------------------------------------------------------------------------------------------
test('test isolation: throwaway dirs, decoy CLI binary, real HOME refused and every connection or fetch blocked', async () => {
  assert.ok(process.env.BAT_SIDECAR_DATA_DIR.startsWith(root))
  assert.ok(process.env.CLAUDE_CONFIG_DIR.startsWith(root))
  assert.equal(process.env.BAT_SIDECAR_CLAUDE_BIN, process.execPath)
  assert.notEqual(process.env.HOME && safeReal(process.env.HOME), safeReal(realHome))
  for (const port of [9876, 8765]) {
    assert.throws(() => net.connect(port, '127.0.0.1'), new RegExp(BLOCKED))
  }
  assert.throws(() => globalThis.fetch('http://127.0.0.1:9876/'), new RegExp(BLOCKED))
})
