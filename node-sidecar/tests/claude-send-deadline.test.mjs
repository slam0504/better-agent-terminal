// T1a / CP-T1a-2 (sidecar side): claude.sendMessage deadline (`notAfterMonoNs` + `clockEpoch`), warm-up and commit boundary.
// Plan: plans/mailroom-delivery-phase2a.md section 4.2.5 (shared interface, 22-row test list) and 4.6 (K-2, K-4, K-6..K-10, K-12, K-13).
// Written BEFORE the implementation: against the current handler the deadline fields are ignored and there is no warm-up
// phase, so the "red" tests fail on their own assertions; the remaining tests are regressions that must keep passing.
// The clock comes from src/lib/mono-clock.mjs (skeleton, not wired into the handler); tests install a fake BigInt clock.
//
// Isolation (plan 5.3): throwaway data/config dirs, decoy CLI binary, injected fake SDK, no real SDK / claude CLI / network /
// keychain. Every environment variable is set BEFORE server.mjs is imported. Any TCP/unix connect and any fetch throws.
//
// Run only through scripts/test-isolation/run.sh node-test (allowlist entry required).

import test, { after } from 'node:test'
import * as assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import net from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// ---- isolation preamble -----------------------------------------------------------------------------------------------
const realHome = userInfo().homedir
const safeReal = p => { try { return realpathSync(p) } catch { return p } }
if (process.env.HOME && safeReal(process.env.HOME) === safeReal(realHome)) {
  throw new Error('claude-send-deadline.test: refusing to run with the real user HOME; run it through scripts/test-isolation/run.sh')
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bat-deadline-')))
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
const { closeLiveQuery } = await import('../src/handlers/claude-send.mjs')
const { monoNowNs, clockEpoch, __setMonoClockForTests } = await import('../src/lib/mono-clock.mjs')

// ---- helpers ----------------------------------------------------------------------------------------------------------
// Progress is decided by events the test controls or observes, never by how long a reply takes (see
// claude-send-require-idle.test.mjs). `await` on a reply is only used where the plan's flow always produces one.
let nextRequestId = 1
const send = (method, params) => dispatch({ jsonrpc: '2.0', id: nextRequestId++, method, params })
const sendMessage = params => send('claude.sendMessage', params)
const resultOf = reply => reply.result ?? { rpcError: reply.error?.message }
const boundary = () => new Promise(resolve => setImmediate(resolve))

const NS = 1_000_000_000n
const T0 = 5_000n * NS

// Fake clock: returns whatever BigInt the test last set. Always restored.
async function withClock(startNs, body) {
  let now = startNs
  __setMonoClockForTests(() => now)
  try {
    await body({ now: () => now, set: value => { now = value } })
  } finally {
    __setMonoClockForTests(undefined)
  }
}

// Same shape as claude-send-require-idle.test.mjs plus two hooks: `onQuery` runs when the SDK query is created (during
// warm-up) and `queryThrows` makes query() itself throw.
function fakeSdk({ onQuery, queryThrows } = {}) {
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
      onQuery?.()
      if (queryThrows) throw new Error(queryThrows)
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

// Cleanup only: the deadline stops a broken cleanup from spinning forever and never decides a test result.
const CLEANUP_GUARD_MS = 2000
async function drain(sdk, replies = []) {
  let settled = false
  Promise.allSettled(replies).then(() => { settled = true })
  const deadline = Date.now() + CLEANUP_GUARD_MS
  for (let turn = 0; turn < 20 || (!settled && Date.now() < deadline); turn += 1) {
    sdk.state.release?.()
    await boundary()
  }
}

// `onEvent` sees every event synchronously, from inside the emit call (so a test can act at the exact moment of the user echo).
async function withSession(id, body, { patch = {}, sdk = fakeSdk(), onEvent } = {}) {
  const events = []
  const restoreEvents = __setSendEventForTests((name, params) => {
    events.push({ name, params })
    onEvent?.({ name, params })
  })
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

const isUserEcho = ({ name, params }) => name === 'claude:message' && params?.message?.role === 'user'
const userEchoes = events => events.filter(isUserEcho)

async function pollUntil(predicate, what) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return
    await boundary()
  }
  assert.fail(`${what} did not happen`)
}

function assertNoTrace({ s, sdk, events }, requestId, before, label) {
  assert.equal(s.clientMessageRequests.has(requestId), false, `${label}: no clientMessageRequests record may be written`)
  assert.equal(userEchoes(events).length, 0, `${label}: no claude:message user echo may be emitted`)
  assert.equal(sdk.state.queryCalls, 0, `${label}: no SDK query may be started`)
  assert.equal(sdk.state.pushed.length, 0, `${label}: nothing may reach the SDK`)
  assert.equal(s.sendQueue, before.sendQueue, `${label}: sendQueue must be unchanged`)
  assert.equal(s.isResting, before.isResting, `${label}: isResting must be unchanged`)
}

// A refusal before warm-up: synchronous "no trace" check (the handler has no await before these refusals), then the reply.
async function refusalCase(id, label, extra, expected, patch = {}) {
  const requestId = `mailroom-${id}`
  await withSession(id, async ctx => {
    const { s } = ctx
    const before = { sendQueue: s.sendQueue, isResting: s.isResting }
    const reply = ctx.track(sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: requestId, requireIdle: true, ...extra }))
    assertNoTrace(ctx, requestId, before, label)
    assert.deepEqual(resultOf(await reply), expected, `${label}: the reply must be ${JSON.stringify(expected)}`)
    assertNoTrace(ctx, requestId, before, label)
  }, { patch })
}

// Leaves the session idle with an open live query: one default send completes while its turn is released by the test.
async function seedIdleLiveQuery({ s, sdk, track }, id) {
  const seedId = `seed-${id}`
  const first = await track(sendMessage({ sessionId: id, prompt: 'seed', clientMessageId: seedId, suppressUserEcho: true }))
  assert.equal(resultOf(first).accepted, true, 'the seed send must be accepted')
  await sdk.pushed(1)
  sdk.state.release()
  await pollUntil(() => s.clientMessageRequests.get(seedId)?.status === 'fulfilled', 'the seed turn completing')
  await pollUntil(() => !s.streaming && !s.sendQueue && !s.runtimeStatus && s.liveQuery && !s.liveQuery.isClosed, 'the session going idle with an open live query')
}

// ---- 1. clockPing -----------------------------------------------------------------------------------------------------
test('clockPing reports the fake clock reading as a decimal string together with the sidecar clock epoch', async () => {
  await withClock(123456789n, async clock => {
    const reply = await send('sidecar.clockPing')
    assert.equal(reply.error, undefined, 'sidecar.clockPing must be a registered method')
    const result = resultOf(reply)
    assert.equal(result.ok, true, 'clockPing must answer ok true')
    assert.equal(result.monoNs, '123456789', 'clockPing must report the fake clock reading as a decimal string')
    assert.equal(result.clockEpoch, clockEpoch(), 'clockPing must report the clock epoch of this process')
    assert.equal(typeof result.clockEpoch === 'string' && result.clockEpoch.length > 0, true, 'the clock epoch must be a non-empty string')
    clock.set(987654321n)
    assert.equal(resultOf(await send('sidecar.clockPing')).monoNs, '987654321', 'clockPing must read the clock on every call')
  })
  assert.equal(typeof monoNowNs(), 'bigint', 'without a fake clock monoNowNs returns a BigInt')
})

// ---- 2..6. refusals before warm-up -----------------------------------------------------------------------------------
test('a requireIdle send whose deadline has passed or equals now is refused as expired and leaves no trace', async () => {
  await withClock(T0, async () => {
    const variants = [['deadline 1ns in the past', T0 - 1n], ['deadline equal to now', T0]]
    for (const [index, [label, deadline]] of variants.entries()) {
      await refusalCase(`dl-expired-${index}`, label, { notAfterMonoNs: String(deadline), clockEpoch: clockEpoch() }, { ok: false, expired: true })
    }
  })
})

test('a requireIdle send with a deadline but no clock epoch is refused as clock_unverified missing_clock_epoch and leaves no trace', async () => {
  await withClock(T0, async () => {
    await refusalCase('dl-no-epoch', 'missing clock epoch', { notAfterMonoNs: String(T0 + 10n * NS) },
      { ok: false, busy: true, reason: 'clock_unverified', detail: 'missing_clock_epoch' })
  })
})

test('a requireIdle send carrying a clock epoch of another sidecar is refused as clock_unverified clock_epoch_mismatch and leaves no trace', async () => {
  await withClock(T0, async () => {
    await refusalCase('dl-bad-epoch', 'foreign clock epoch', { notAfterMonoNs: String(T0 + 10n * NS), clockEpoch: `other-${clockEpoch()}` },
      { ok: false, busy: true, reason: 'clock_unverified', detail: 'clock_epoch_mismatch' })
  })
})

test('a requireIdle send with a malformed notAfterMonoNs is refused as clock_unverified invalid_not_after and leaves no trace, while large valid deadlines are compared exactly', async () => {
  await withClock(T0, async () => {
    const malformed = [123, '-5', '1.5', 'abc', '1e9', '', '18446744073709551616', '100000000000000000000']
    for (const [index, value] of malformed.entries()) {
      await refusalCase(`dl-malformed-${index}`, `malformed notAfterMonoNs ${JSON.stringify(value)}`, { notAfterMonoNs: value, clockEpoch: clockEpoch() },
        { ok: false, busy: true, reason: 'clock_unverified', detail: 'invalid_not_after' })
    }
  })
  // Each deadline is 1ns ahead of the clock but both round to the same Number, so a Number comparison (now >= deadline)
  // answers expired. 2^64-1 is also the largest valid value: it must pass the range check.
  const exact = [
    ['deadline 2^53+1 against a 2^53 clock', 2n ** 53n, '9007199254740993'],
    ['deadline 2^64-1 against a 2^64-2 clock', 2n ** 64n - 2n, '18446744073709551615'],
  ]
  for (const [index, [label, now, deadline]] of exact.entries()) {
    const id = `dl-exact-${index}`
    await withClock(now, async () => {
      await withSession(id, async ({ sdk, track }) => {
        const result = resultOf(await track(sendMessage({
          sessionId: id, prompt: 'hello', clientMessageId: `mailroom-${id}`, requireIdle: true, notAfterMonoNs: deadline, clockEpoch: clockEpoch(),
        })))
        assert.equal(result.busy, undefined, `${label}: a valid deadline must not be refused as busy or clock_unverified`)
        assert.equal(result.expired, undefined, `${label}: a deadline 1ns ahead must not be refused as expired`)
        assert.equal(result.accepted, true, `${label}: the send must be accepted`)
        await sdk.pushed(1)
      })
    })
  }
})

test('clock_unverified outranks expired and expired outranks busy', async () => {
  await withClock(T0, async () => {
    await refusalCase('dl-order-clock', 'invalid clock outranks an expired deadline', { notAfterMonoNs: String(T0 - 1n), clockEpoch: `other-${clockEpoch()}` },
      { ok: false, busy: true, reason: 'clock_unverified', detail: 'clock_epoch_mismatch' })
    await refusalCase('dl-order-busy', 'an expired deadline outranks busy', { notAfterMonoNs: String(T0 - 1n), clockEpoch: clockEpoch() },
      { ok: false, expired: true }, { streaming: true })
  })
})

// ---- 7..9. regressions: no deadline, default calls, no relative-budget fallback ---------------------------------------
test('a requireIdle send without a deadline needs no clock epoch and is accepted', async () => {
  await withClock(T0, async () => {
    await withSession('dl-no-deadline', async ({ s, sdk, events, track }) => {
      const result = resultOf(await track(sendMessage({ sessionId: 'dl-no-deadline', prompt: 'hello', clientMessageId: 'mailroom-dl-7', requireIdle: true })))
      assert.equal(result.ok, true, 'a requireIdle send without a deadline must be accepted')
      assert.equal(result.accepted, true, 'the reply must carry accepted true')
      assert.equal(result.queued, false, 'the send must not be reported queued')
      assert.equal(result.busy, undefined, 'the send must not be refused as busy')
      assert.equal(result.expired, undefined, 'the send must not be refused as expired')
      assert.equal(s.clientMessageRequests.has('mailroom-dl-7'), true, 'the accepted request must be recorded')
      assert.equal(userEchoes(events).length, 1, 'exactly one user echo')
      await sdk.pushed(1)
      assert.equal(sdk.state.pushed.length, 1, 'the prompt must reach the SDK')
    })
  })
})

test('a default call ignores an expired deadline and a wrong clock epoch', async () => {
  await withClock(T0, async () => {
    const variants = [['without requireIdle', {}], ['requireIdle false', { requireIdle: false }], ['requireIdle as the string true', { requireIdle: 'true' }]]
    for (const [index, [label, extra]] of variants.entries()) {
      const id = `dl-default-${index}`
      await withSession(id, async ({ s, sdk, track }) => {
        const result = resultOf(await track(sendMessage({
          sessionId: id, prompt: 'hello', clientMessageId: `mailroom-${id}`, notAfterMonoNs: '1', clockEpoch: 'not-this-sidecar', ...extra,
        })))
        assert.equal(result.ok, true, `${label}: the deadline fields must be ignored`)
        assert.equal(result.accepted, true, `${label}: the send must be accepted`)
        assert.equal(result.queued, false, `${label}: the send must not be queued`)
        assert.equal(result.busy, undefined, `${label}: the send must not be refused as busy`)
        assert.equal(result.expired, undefined, `${label}: the send must not be refused as expired`)
        assert.equal(s.clientMessageRequests.has(`mailroom-${id}`), true, `${label}: the request must be recorded`)
        await sdk.pushed(1)
        assert.equal(sdk.state.pushed.length, 1, `${label}: the prompt must reach the SDK`)
      })
    }
  })
})

test('the sidecar source never mentions notAfterMs so there is no relative-budget fallback', () => {
  const srcDir = fileURLToPath(new URL('../src/', import.meta.url))
  const files = readdirSync(srcDir, { recursive: true }).map(name => join(srcDir, name)).filter(path => statSync(path).isFile())
  assert.ok(files.length > 0, 'node-sidecar/src must contain source files')
  const offenders = files.filter(path => readFileSync(path, 'utf8').includes('notAfterMs'))
  assert.deepEqual(offenders, [], 'notAfterMs must not appear anywhere in node-sidecar/src')
})

// ---- 10..13. warm-up ---------------------------------------------------------------------------------------------------
test('a warm-up that outlasts the deadline answers expired and leaves no record, echo or runtime status', async () => {
  await withClock(T0, async clock => {
    const deadline = T0 + 5n * NS
    const sdk = fakeSdk({ onQuery: () => clock.set(deadline + 5n * NS) })
    await withSession('dl-warm-expired', async ({ s, events, track }) => {
      const reply = await track(sendMessage({
        sessionId: 'dl-warm-expired', prompt: 'hello', clientMessageId: 'mailroom-dl-10', requireIdle: true,
        notAfterMonoNs: String(deadline), clockEpoch: clockEpoch(),
      }))
      assert.equal(sdk.state.queryCalls, 1, 'the warm-up must have created the SDK query (the clock hook ran)')
      assert.deepEqual(resultOf(reply), { ok: false, expired: true }, 'a warm-up past the deadline must answer expired')
      assert.equal(s.clientMessageRequests.has('mailroom-dl-10'), false, 'an expired warm-up must not leave a dedup record')
      assert.equal(userEchoes(events).length, 0, 'an expired warm-up must not emit a user echo')
      assert.equal(Boolean(s.runtimeStatus), false, 'an expired warm-up must clear runtimeStatus')
      assert.equal(sdk.state.pushed.length, 0, 'an expired warm-up must not send the prompt')
    }, { sdk })
  })
})

test('a warm-up failure answers not_ready after cleaning up and emits no error or turn-end events', async () => {
  const sdk = fakeSdk({ queryThrows: 'warm-up exploded' })
  await withSession('dl-warm-fail', async ({ s, events, track }) => {
    const reply = await track(sendMessage({ sessionId: 'dl-warm-fail', prompt: 'hello', clientMessageId: 'mailroom-dl-11', requireIdle: true }))
    assert.equal(sdk.state.queryCalls, 1, 'the warm-up must have attempted the SDK query')
    assert.deepEqual(resultOf(reply), { ok: false, busy: true, reason: 'not_ready' }, 'a failed warm-up must answer busy not_ready')
    assert.equal(Boolean(s.liveQuery), false, 'a failed warm-up must leave no live query')
    assert.equal(Boolean(s.runtimeStatus), false, 'a failed warm-up must clear runtimeStatus')
    assert.equal(s.clientMessageRequests.has('mailroom-dl-11'), false, 'a failed warm-up must not leave a dedup record')
    assert.equal(userEchoes(events).length, 0, 'a failed warm-up must not emit a user echo')
    assert.equal(events.some(e => e.name === 'claude:error'), false, 'a failed warm-up must not emit claude:error')
    assert.equal(events.some(e => e.name === 'claude:turn-end'), false, 'a failed warm-up must not emit claude:turn-end')
  }, { sdk })
})

test('an unavailable SDK answers not_ready for requireIdle instead of a stub reply', async () => {
  await withSession('dl-sdk-missing', async ({ s, events, track }) => {
    __setSdkOverrideForTests(null)
    const reply = await track(sendMessage({ sessionId: 'dl-sdk-missing', prompt: 'hello', clientMessageId: 'mailroom-dl-12', requireIdle: true }))
    assert.deepEqual(resultOf(reply), { ok: false, busy: true, reason: 'not_ready' }, 'an unavailable SDK must answer busy not_ready')
    assert.equal(events.some(e => e.name === 'claude:message' && !isUserEcho(e)), false, 'no stub reply message may be emitted')
    assert.equal(s.clientMessageRequests.has('mailroom-dl-12'), false, 'an unavailable SDK must not leave a dedup record')
    assert.equal(userEchoes(events).length, 0, 'an unavailable SDK must not emit a user echo')
    assert.equal(Boolean(s.runtimeStatus), false, 'an unavailable SDK must clear runtimeStatus')
  })
})

test('a user send in the same tick as a warming requireIdle send wins the critical section and the SDK query is created once', async () => {
  await withSession('dl-warm-user', async ({ sdk, track }) => {
    const gated = track(sendMessage({ sessionId: 'dl-warm-user', prompt: 'gated prompt', clientMessageId: 'mailroom-dl-13', requireIdle: true }))
    const user = track(sendMessage({ sessionId: 'dl-warm-user', prompt: 'user prompt', clientMessageId: 'user-dl-13' }))
    const gatedResult = resultOf(await gated)
    assert.equal(gatedResult.busy, true, 'the requireIdle send must be refused as busy once the user send holds the critical section')
    assert.equal(gatedResult.ok, false, 'a refused requireIdle send must carry ok false')
    assert.equal(resultOf(await user).accepted, true, 'the user send must be accepted')
    await sdk.pushed(1)
    assert.equal(sdk.state.pushed[0]?.message?.content, 'user prompt', 'the user prompt must be the one that reaches the SDK')
    await boundary()
    assert.equal(sdk.state.pushed.length, 1, 'only the user prompt may reach the SDK')
    assert.equal(sdk.state.queryCalls, 1, 'the SDK query must be created exactly once')
  })
})

// ---- 14..16. concurrency regressions ----------------------------------------------------------------------------------
test('with a live query already open a requireIdle send commits within the same tick and a later user send queues behind it', async () => {
  const id = 'dl-live-commit'
  await withSession(id, async ctx => {
    const { s, sdk, track } = ctx
    await seedIdleLiveQuery(ctx, id)
    const gated = track(sendMessage({ sessionId: id, prompt: 'gated prompt', clientMessageId: 'mailroom-dl-14', requireIdle: true }))
    assert.equal(s.clientMessageRequests.has('mailroom-dl-14'), true, 'the dedup record must exist as soon as the call returns')
    const user = track(sendMessage({ sessionId: id, prompt: 'user after', clientMessageId: 'user-dl-14' }))
    let userAnswered = false
    user.then(() => { userAnswered = true })
    const gatedResult = resultOf(await gated)
    assert.equal(gatedResult.ok, true, 'the requireIdle send must be accepted')
    assert.equal(gatedResult.accepted, true, 'the requireIdle reply must carry accepted true')
    assert.equal(gatedResult.queued, false, 'the requireIdle send must not be queued')
    await sdk.pushed(2)
    assert.equal(sdk.state.pushed[1]?.message?.content, 'gated prompt', 'the requireIdle prompt must reach the SDK first')
    await boundary()
    assert.equal(userAnswered, false, 'the user send must wait for the turn of the requireIdle send')
    assert.equal(sdk.state.pushed.length, 2, 'the user prompt must not reach the SDK before that turn ends')
    sdk.state.release()
    const userResult = resultOf(await user)
    assert.equal(userResult.queued, true, 'the user send must be reported queued')
    await sdk.pushed(3)
    assert.equal(sdk.state.pushed[2]?.message?.content, 'user after', 'the user prompt must follow the requireIdle prompt')
  })
})

test('a second requireIdle send during warm-up is refused as busy and the SDK query is created once', async () => {
  await withSession('dl-warm-two', async ({ s, sdk, events, track }) => {
    const first = track(sendMessage({ sessionId: 'dl-warm-two', prompt: 'first', clientMessageId: 'mailroom-dl-15a', requireIdle: true }))
    const second = track(sendMessage({ sessionId: 'dl-warm-two', prompt: 'second', clientMessageId: 'mailroom-dl-15b', requireIdle: true }))
    const secondResult = resultOf(await second)
    assert.equal(secondResult.ok, false, 'the second requireIdle send must be refused')
    assert.equal(secondResult.busy, true, 'the second requireIdle send must be refused as busy')
    assert.equal(s.clientMessageRequests.has('mailroom-dl-15b'), false, 'the refused request must not be recorded')
    assert.equal(resultOf(await first).accepted, true, 'the first requireIdle send must be accepted')
    await sdk.pushed(1)
    await boundary()
    assert.equal(sdk.state.pushed.length, 1, 'only the first prompt may reach the SDK')
    assert.equal(sdk.state.queryCalls, 1, 'the SDK query must be created exactly once')
    assert.equal(userEchoes(events).length, 1, 'only the first send may emit a user echo')
  })
})

// Which of the two calls ends up answered as the duplicate depends on the implementation (today the requireIdle send
// commits first, with warm-up the default call does), so the checks are about the pair.
test('a default call reusing the clientMessageId of a warming requireIdle send is answered as duplicate not busy', async () => {
  await withSession('dl-warm-dup', async ({ sdk, events, track }) => {
    const gated = track(sendMessage({ sessionId: 'dl-warm-dup', prompt: 'same prompt', clientMessageId: 'mailroom-dl-16', requireIdle: true }))
    const plain = track(sendMessage({ sessionId: 'dl-warm-dup', prompt: 'same prompt', clientMessageId: 'mailroom-dl-16' }))
    const results = [resultOf(await gated), resultOf(await plain)]
    assert.equal(results.some(r => r.busy === true), false, 'neither call sharing the clientMessageId may be answered busy')
    assert.equal(results.filter(r => r.duplicate === true).length, 1, 'exactly one of the two calls must be answered as duplicate')
    assert.equal(results.filter(r => r.accepted === true && r.duplicate !== true).length, 1, 'exactly one of the two calls must be the accepted original')
    assert.equal(userEchoes(events).length, 1, 'exactly one user echo')
    await sdk.pushed(1)
    await boundary()
    assert.equal(sdk.state.pushed.length, 1, 'exactly one prompt may reach the SDK')
  })
})

// ---- 17..19. commit boundary -------------------------------------------------------------------------------------------
test('an accepted requireIdle reply carries committed and accepted times and a later duplicate returns the original values', async () => {
  await withClock(T0, async clock => {
    await withSession('dl-times', async ({ s, sdk, track }) => {
      const send17 = () => sendMessage({ sessionId: 'dl-times', prompt: 'hello', clientMessageId: 'mailroom-dl-17', requireIdle: true })
      const result = resultOf(await track(send17()))
      assert.equal(result.accepted, true, 'the requireIdle send must be accepted')
      assert.equal(typeof result.committedMonoNs, 'string', 'the accepted reply must carry committedMonoNs as a string')
      assert.equal(typeof result.acceptedMonoNs, 'string', 'the accepted reply must carry acceptedMonoNs as a string')
      assert.match(result.committedMonoNs, /^\d+$/, 'committedMonoNs must be a decimal string')
      assert.match(result.acceptedMonoNs, /^\d+$/, 'acceptedMonoNs must be a decimal string')
      assert.ok(BigInt(result.committedMonoNs) <= BigInt(result.acceptedMonoNs), 'committedMonoNs must not be later than acceptedMonoNs')
      assert.equal(result.committedMonoNs, String(T0), 'committedMonoNs must be read from the mono clock')
      assert.equal(result.acceptedMonoNs, String(T0), 'acceptedMonoNs must be read from the mono clock')
      clock.set(T0 + 100n * NS)
      const pending = resultOf(await track(send17()))
      assert.equal(pending.duplicate, true, 'a resend must be answered as duplicate')
      assert.equal(pending.committedMonoNs, result.committedMonoNs, 'a pending duplicate must return the original committedMonoNs')
      assert.equal(pending.acceptedMonoNs, result.acceptedMonoNs, 'a pending duplicate must return the original acceptedMonoNs')
      await sdk.pushed(1)
      sdk.state.release()
      await pollUntil(() => s.clientMessageRequests.get('mailroom-dl-17')?.status === 'fulfilled', 'the request completing')
      clock.set(T0 + 200n * NS)
      const done = resultOf(await track(send17()))
      assert.equal(done.duplicate, true, 'a resend after completion must be answered as duplicate')
      assert.equal(done.committedMonoNs, result.committedMonoNs, 'a completed duplicate must return the original committedMonoNs')
      assert.equal(done.acceptedMonoNs, result.acceptedMonoNs, 'a completed duplicate must return the original acceptedMonoNs')
    })
  })
})

test('a deadline that passes after commit does not turn an accepted send into expired and acceptedMonoNs is later than the deadline', async () => {
  await withClock(T0, async clock => {
    const deadline = T0 + 5n * NS
    let fired = false
    const onEvent = event => {
      if (!fired && isUserEcho(event)) {
        fired = true
        clock.set(deadline + 4n * NS)
      }
    }
    await withSession('dl-late-accept', async ({ sdk, track }) => {
      const result = resultOf(await track(sendMessage({
        sessionId: 'dl-late-accept', prompt: 'hello', clientMessageId: 'mailroom-dl-18', requireIdle: true,
        notAfterMonoNs: String(deadline), clockEpoch: clockEpoch(),
      })))
      assert.equal(fired, true, 'the user echo hook must have run')
      assert.equal(result.expired, undefined, 'a send that passed the final check must not be answered expired')
      assert.equal(result.ok, true, 'the send must be answered ok')
      assert.equal(result.accepted, true, 'the send must be answered accepted')
      assert.equal(typeof result.acceptedMonoNs, 'string', 'the late accepted reply must carry acceptedMonoNs')
      assert.equal(result.committedMonoNs, String(T0), 'committedMonoNs must be the clock reading at commit, before the deadline passed')
      assert.ok(BigInt(result.acceptedMonoNs) > deadline, 'acceptedMonoNs must be later than the deadline')
      await sdk.pushed(1)
      await boundary()
      assert.equal(sdk.state.pushed.length, 1, 'the prompt must reach the SDK exactly once')
    }, { onEvent })
  })
})

test('a live query closed after commit is not rebuilt: the reply carries committedMonoNs without accepted and duplicates keep that', async () => {
  const id = 'dl-closed-after-commit'
  await withClock(T0, async () => {
    let armed = false
    let fired = false
    const onEvent = event => {
      if (armed && !fired && isUserEcho(event)) {
        fired = true
        closeLiveQuery(sessions.get(id))
      }
    }
    await withSession(id, async ctx => {
      const { s, sdk, events, track } = ctx
      await seedIdleLiveQuery(ctx, id)
      const eventsBefore = events.length
      armed = true
      const send19 = () => sendMessage({ sessionId: id, prompt: 'gated prompt', clientMessageId: 'mailroom-dl-19', requireIdle: true })
      const result = resultOf(await track(send19()))
      assert.equal(fired, true, 'the user echo hook must have run')
      assert.equal('accepted' in result, false, 'a send whose live query closed after commit must not be reported accepted')
      assert.equal(typeof result.committedMonoNs, 'string', 'the reply must carry committedMonoNs')
      assert.equal(result.committedMonoNs, String(T0), 'committedMonoNs must be read from the mono clock')
      assert.equal(sdk.state.queryCalls, 1, 'the live query must not be rebuilt after commit')
      assert.equal(sdk.state.pushed.length, 1, 'only the seed prompt may reach the SDK')
      const after = events.slice(eventsBefore)
      assert.equal(after.some(e => e.name === 'claude:error'), true, 'a claude:error event must be emitted')
      assert.equal(after.some(e => e.name === 'claude:turn-end'), true, 'a claude:turn-end event must be emitted')
      await pollUntil(() => s.clientMessageRequests.get('mailroom-dl-19')?.status !== 'pending', 'the request settling')
      const again = resultOf(await track(send19()))
      assert.equal(again.duplicate, true, 'a resend must be answered as duplicate')
      assert.equal('accepted' in again, false, 'the duplicate must not be reported accepted')
      assert.equal(again.committedMonoNs, result.committedMonoNs, 'the duplicate must return the original committedMonoNs')
    }, { onEvent })
  })
})

// ---- 20. static: critical section of the final check ------------------------------------------------------------------
const sendSource = readFileSync(new URL('../src/handlers/claude-send.mjs', import.meta.url), 'utf8')
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

test('there is no await between any requireIdleFinalRefusal call and the dedup record write that follows it', () => {
  const code = stripComments(sendSource)
  assert.equal(/function\s+requireIdleFinalRefusal\b/.test(code), true, 'the handler has no final check yet')
  const calls = [...code.matchAll(/(?<!function\s+)\brequireIdleFinalRefusal\s*\(/g)]
  assert.notEqual(calls.length, 0, 'requireIdleFinalRefusal is defined but never called')
  for (const [ordinal, call] of calls.entries()) {
    const write = code.indexOf('clientMessageRequests.set(', call.index)
    assert.notEqual(write, -1, `call ${ordinal + 1} of ${calls.length}: a dedup record write must follow the final check`)
    assert.doesNotMatch(code.slice(call.index, write), /\bawait\b/,
      `call ${ordinal + 1} of ${calls.length}: an await between the final check and the write breaks the critical section`)
  }
})

// ---- 21. isolation evidence -------------------------------------------------------------------------------------------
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

// ---- 22. the duplicate lookup comes before the deadline pre-check -----------------------------------------------------
test('a requireIdle resend of an existing clientMessageId whose deadline has passed is answered as duplicate not expired', async () => {
  await withClock(T0, async clock => {
    await withSession('dl-dup-expired', async ({ s, sdk, events, track }) => {
      const send22 = () => sendMessage({
        sessionId: 'dl-dup-expired', prompt: 'hello', clientMessageId: 'mailroom-dl-22', requireIdle: true,
        notAfterMonoNs: String(T0 + 10n * NS), clockEpoch: clockEpoch(),
      })
      assert.equal(resultOf(await track(send22())).accepted, true, 'the original requireIdle send must be accepted')
      await sdk.pushed(1)
      clock.set(T0 + 20n * NS)
      const pending = resultOf(await track(send22()))
      assert.equal(pending.duplicate, true, 'a resend while the original is pending must be answered as duplicate')
      assert.equal(pending.expired, undefined, 'a pending duplicate must not be refused as expired')
      assert.equal(pending.busy, undefined, 'a pending duplicate must not be refused as busy')
      sdk.state.release()
      await pollUntil(() => s.clientMessageRequests.get('mailroom-dl-22')?.status === 'fulfilled', 'the request completing')
      const done = resultOf(await track(send22()))
      assert.equal(done.duplicate, true, 'a resend after completion must be answered as duplicate')
      assert.equal(done.expired, undefined, 'a completed duplicate must not be refused as expired')
      assert.equal(done.busy, undefined, 'a completed duplicate must not be refused as busy')
      assert.equal(userEchoes(events).length, 1, 'exactly one user echo')
      assert.equal(sdk.state.pushed.length, 1, 'exactly one prompt may reach the SDK')
      assert.equal(sdk.state.queryCalls, 1, 'the SDK query must be created once')
    })
  })
})

// ---- 23..24. a warm-up cancelled by Esc (abortSession / interruptTurn) ------------------------------------------------
// The SDK override is a gate Promise held by the test, so the warm-up is parked inside loadAnthropicSdk() until the test
// resolves it. The cancel RPC runs in the same tick as the send (the handler has no await before the warm-up starts).
const isExactNotReady = reply => reply?.ok === false && reply.busy === true && reply.reason === 'not_ready'
  && Object.keys(reply).length === 3

async function cancelDuringWarmUpCase(id, requestId, cancelMethod, label, checkCancelReply) {
  await withSession(id, async ({ s, sdk, events, track }) => {
    let openGate
    __setSdkOverrideForTests(new Promise(resolve => { openGate = resolve }))
    let gated
    try {
      gated = track(sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: requestId, requireIdle: true }))
      const cancel = send(cancelMethod, { sessionId: id })
      checkCancelReply(resultOf(await cancel))
    } finally {
      openGate(sdk)
    }
    // The red run must come from the send being accepted despite the cancel, not from an unrelated RPC error or any other
    // reply; those fail first with messages that do not contain the expected red fragment.
    const reply = resultOf(await gated)
    assert.equal(reply.rpcError, undefined, `${label}: the gated send ended in an RPC error instead of a reply`)
    if (!isExactNotReady(reply)) {
      assert.equal(reply.accepted, true, `${label}: the gated send answered neither exactly not_ready nor an accepted send`)
    }
    assert.deepEqual(reply, { ok: false, busy: true, reason: 'not_ready' },
      `${label}: a requireIdle send cancelled during warm-up must answer busy not_ready`)
    assert.equal(s.clientMessageRequests.has(requestId), false, `${label}: a send cancelled during warm-up must not leave a dedup record`)
    assert.equal(userEchoes(events).length, 0, `${label}: a send cancelled during warm-up must not emit a user echo`)
    assert.equal(sdk.state.queryCalls, 0, `${label}: a send cancelled during warm-up must not start an SDK query`)
    assert.equal(sdk.state.pushed.length, 0, `${label}: a send cancelled during warm-up must not reach the SDK`)
    assert.equal(Boolean(s.runtimeStatus), false, `${label}: a send cancelled during warm-up must clear runtimeStatus`)
    assert.equal(Boolean(s.liveQuery), false, `${label}: a send cancelled during warm-up must leave no live query`)
  })
}

test('a requireIdle send whose warm-up is cancelled by claude.abortSession answers not_ready and leaves no record, echo, query or live query', async () => {
  await cancelDuringWarmUpCase('dl-warm-abort', 'mailroom-dl-23', 'claude.abortSession', 'abortSession',
    reply => assert.equal(reply.ok, true, 'abortSession must answer ok'))
})

test('a requireIdle send whose warm-up is cancelled by claude.interruptTurn answers not_ready and leaves no record, echo, query or live query', async () => {
  await cancelDuringWarmUpCase('dl-warm-interrupt', 'mailroom-dl-24', 'claude.interruptTurn', 'interruptTurn',
    reply => assert.deepEqual(reply, { ok: false, error: 'no active turn to interrupt' }, 'interruptTurn must report that no turn is active'))
})

// ---- 25. a reload during warm-up --------------------------------------------------------------------------------------
// SDK variant that can serve a reload (modelled on session-reload.test.mjs): the control calls resolve immediately and
// close() is recorded. Kept apart from fakeSdk so tests 1..24 are unaffected.
function reloadCapableSdk() {
  const state = { queryCalls: 0, closeCalls: 0, prompts: [] }
  return {
    state,
    query({ prompt }) {
      state.queryCalls += 1
      const generator = (async function* run() {
        for await (const userMessage of prompt) {
          state.prompts.push(userMessage)
          yield { type: 'result', subtype: 'success', result: 'done', session_id: 'fake-sdk-session', duration_ms: 1, num_turns: 1, is_error: false }
        }
      })()
      generator.close = () => { state.closeCalls += 1 }
      generator.initializationResult = () => Promise.resolve({})
      generator.mcpServerStatus = async () => []
      generator.supportedCommands = async () => []
      return generator
    },
  }
}

// Bounded wait for test 25 only: setImmediate turns, no timer. With the fix the default send needs a handful of microtask
// hops (no real I/O on the reuse path), so one turn is normally enough; this count is only generous headroom. It is not
// claimed to be independent of machine speed: a stalled event loop could in theory exhaust it and report a false red.
const DEFAULT_SEND_POLL_TURNS = 50

test('a reload while a requireIdle warm-up is parked releases the default send from the stale warm-up and the stale warm-up closes nothing of the reloaded session', async () => {
  const id = 'dl-warm-reload'
  await withSession(id, async ({ s, track }) => {
    const reloadSdk = reloadCapableSdk()
    let openGate
    __setSdkOverrideForTests(new Promise(resolve => { openGate = resolve }))
    let gated
    let plain
    try {
      let reloadLive
      try {
        gated = track(sendMessage({ sessionId: id, prompt: 'gated prompt', clientMessageId: 'mailroom-dl-25a', requireIdle: true }))
        __setSdkOverrideForTests(reloadSdk)
        const reloaded = resultOf(await send('claude.reloadSession', { sessionId: id }))
        assert.equal(reloaded.ok, true, 'the reload must succeed while the warm-up is parked')
        reloadLive = s.liveQuery
        assert.ok(reloadLive, 'the reload must leave a live query')
        assert.equal(reloadLive.isClosed, false, 'the reloaded live query must be open')
        assert.equal(reloadSdk.state.queryCalls, 1, 'the reload must have created exactly one SDK query')
        plain = track(sendMessage({ sessionId: id, prompt: 'default prompt', clientMessageId: 'user-dl-25b' }))
        for (let turn = 0; turn < DEFAULT_SEND_POLL_TURNS && reloadSdk.state.prompts.length === 0; turn += 1) await boundary()
        if (reloadSdk.state.prompts.length === 0) assert.fail('the default send is still waiting for the stale warm-up')
      } finally {
        openGate(reloadSdk)
      }
      assert.deepEqual(resultOf(await gated), { ok: false, busy: true, reason: 'not_ready' }, 'the warm-up parked before the reload must answer busy not_ready')
      assert.equal(s.liveQuery, reloadLive, 'the stale warm-up must not replace the reloaded live query')
      assert.equal(reloadLive.isClosed, false, 'the stale warm-up must not close the reloaded live query')
      assert.equal(reloadSdk.state.queryCalls, 1, 'the stale warm-up must not start another SDK query')
      assert.equal(resultOf(await plain).accepted, true, 'the default send must be accepted')
    } finally {
      // Outermost cleanup, last: let the two sends settle (bounded, same guard as the shared cleanup), then close the
      // query the reload left open; the shared cleanup only deletes the session.
      await drain(reloadSdk, [gated, plain].filter(Boolean))
      closeLiveQuery(s)
    }
  })
})
