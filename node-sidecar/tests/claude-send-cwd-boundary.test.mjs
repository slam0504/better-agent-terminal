// T1a / K-17 (dynamic part): a session whose cwd does not exist on this host must be refused before anything is started.
// Plan: plans/mailroom-delivery-phase2a.md sections 4.6 (K-17), 5.11 B and 9.1.4.
//
// The cwd-existence check in buildQueryOptions stands down while __setSdkOverrideForTests is in use, so it can only be
// exercised on the real loader path. This file never sets the override and never sets BAT_SIDECAR_DISABLE_SDK; a module
// resolve hook sends the bare specifier `@anthropic-ai/claude-agent-sdk` to a fake module instead, so the real SDK
// package is never imported. A second redirect wraps claude-send.mjs's import of ./claude-auth.mjs to count calls to
// resolveClaudeCliBinaryWithInstall. sdk-loader.mjs caches its result per process, which is why this lives in its own
// file (own process) and not next to the override-based tests.
//
// Hooks and blocks are installed BEFORE any project module is imported.
// Run only through scripts/test-isolation/run.sh node-test (allowlist entry required).

import test, { after } from 'node:test'
import * as assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { registerHooks, syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

// ---- isolation preamble -----------------------------------------------------------------------------------------------
const realHome = userInfo().homedir
const safeReal = p => { try { return realpathSync(p) } catch { return p } }
if (process.env.HOME && safeReal(process.env.HOME) === safeReal(realHome)) {
  throw new Error('claude-send-cwd-boundary.test: refusing to run with the real user HOME; run it through scripts/test-isolation/run.sh')
}
// The decoy CLI and its marker file come from run.sh; without them "the CLI was never executed" cannot be shown.
const decoyCli = process.env.BAT_SIDECAR_CLAUDE_BIN
const markerFile = process.env.BAT_ISOLATION_MARKER
if (!decoyCli || !markerFile) {
  throw new Error('claude-send-cwd-boundary.test: BAT_SIDECAR_CLAUDE_BIN and BAT_ISOLATION_MARKER must be provided by scripts/test-isolation/run.sh')
}
if (process.env.BAT_SIDECAR_DISABLE_SDK) {
  throw new Error('claude-send-cwd-boundary.test: BAT_SIDECAR_DISABLE_SDK must not be set; the loader path under test would be skipped')
}
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bat-cwd-boundary-')))
const existingCwd = join(root, 'workspace')
const missingCwd = join(root, 'not-on-this-machine')
mkdirSync(existingCwd)
process.env.BAT_SIDECAR_DATA_DIR = join(root, 'data')
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config')

const BLOCKED = 'blocked by test isolation'
const counts = globalThis.__k17 = { sdkLoads: 0, queryCalls: 0, cliResolveCalls: 0, childProcessCalls: 0, connects: 0, fetches: 0, pushed: 0, release: null }
net.Socket.prototype.connect = function blockedConnect() { counts.connects += 1; throw new Error(`${BLOCKED}: socket connect`) }
globalThis.fetch = function blockedFetch() { counts.fetches += 1; throw new Error(`${BLOCKED}: fetch`) }
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[name] = function blockedChildProcess() { counts.childProcessCalls += 1; throw new Error(`${BLOCKED}: child_process.${name}`) }
}
syncBuiltinESMExports()

const SDK_SPECIFIER = '@anthropic-ai/claude-agent-sdk'
const sendUrl = new URL('../src/handlers/claude-send.mjs', import.meta.url).href
const authUrl = new URL('../src/handlers/claude-auth.mjs', import.meta.url).href
const moduleUrl = source => `data:text/javascript,${encodeURIComponent(source)}`
// Same turn shape as the fake SDK in claude-send-ack.test.mjs: a turn hangs until the test releases it.
const fakeSdkUrl = moduleUrl(`
const k = globalThis.__k17
k.sdkLoads += 1
export function query({ prompt }) {
  k.queryCalls += 1
  const generator = (async function* run() {
    for await (const userMessage of prompt) {
      k.pushed += 1
      await new Promise(resolve => { k.release = resolve })
      yield { type: 'result', subtype: 'success', result: 'done', session_id: 'fake-sdk-session', duration_ms: 1, num_turns: 1, is_error: false }
    }
  })()
  generator.interrupt = async () => { k.release?.() }
  return generator
}
`)
const authWrapperUrl = moduleUrl(`
export * from ${JSON.stringify(authUrl)}
import { resolveClaudeCliBinaryWithInstall as real } from ${JSON.stringify(authUrl)}
export async function resolveClaudeCliBinaryWithInstall(...args) {
  globalThis.__k17.cliResolveCalls += 1
  return real(...args)
}
`)
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === SDK_SPECIFIER) return { url: fakeSdkUrl, shortCircuit: true }
    if (specifier.startsWith(`${SDK_SPECIFIER}/`)) throw new Error(`${BLOCKED}: import of ${specifier}`)
    if (specifier === './claude-auth.mjs' && context.parentURL === sendUrl) return { url: authWrapperUrl, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
after(() => rmSync(root, { recursive: true, force: true }))

const { dispatch, __setSendEventForTests } = await import('../src/server.mjs')
const { hasSdkOverrideForTests } = await import('../src/lib/sdk-loader.mjs')
const { sessions, ensureSession } = await import('../src/lib/state.mjs')
const { closeLiveQuery } = await import('../src/handlers/claude-send.mjs')

// ---- helpers ----------------------------------------------------------------------------------------------------------
let nextRequestId = 1
const sendMessage = params => dispatch({ jsonrpc: '2.0', id: nextRequestId++, method: 'claude.sendMessage', params })
const errorOf = reply => reply.error?.message ?? reply.result?.error ?? ''
const markerText = () => (existsSync(markerFile) ? readFileSync(markerFile, 'utf8') : '')

function resetCounts() {
  Object.assign(counts, { queryCalls: 0, cliResolveCalls: 0, childProcessCalls: 0, connects: 0, fetches: 0, pushed: 0, release: null })
}

function assertNothingStarted(what) {
  assert.equal(counts.cliResolveCalls, 0, `${what}: resolveClaudeCliBinaryWithInstall must not be called`)
  assert.equal(counts.queryCalls, 0, `${what}: the SDK query must not be started`)
  assert.equal(counts.childProcessCalls, 0, `${what}: no child process may be started`)
  assert.equal(counts.connects, 0, `${what}: no connection may be attempted`)
  assert.equal(counts.fetches, 0, `${what}: no fetch (download) may be attempted`)
  assert.equal(markerText(), '', `${what}: the decoy CLI must not have been executed`)
  assert.equal(hasSdkOverrideForTests(), false, `${what}: this file must stay on the loader path without an SDK override`)
}

async function withSession(id, options, body) {
  const events = []
  const restoreEvents = __setSendEventForTests((name, params) => { events.push({ name, params }) })
  resetCounts()
  const s = ensureSession(id)
  s.options = options
  s.active = true
  try {
    await body({ s, events })
  } finally {
    for (let turn = 0; turn < 20; turn += 1) {
      counts.release?.()
      await new Promise(resolve => setImmediate(resolve))
    }
    if (sessions.has(id)) closeLiveQuery(s)
    sessions.delete(id)
    restoreEvents()
  }
}

// ---- K-17: cwd points to a directory that does not exist ----------------------------------------------------------------
for (const [label, requireIdle] of [['a default send', undefined], ['a requireIdle send', true]]) {
  test(`${label} to a session whose cwd does not exist reports workspace folder not found and starts nothing`, async () => {
    const id = `cwd-missing-${requireIdle === true}`
    await withSession(id, { cwd: missingCwd }, async () => {
      const reply = await sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: `mailroom-${id}`, requireIdle })
      assert.match(errorOf(reply), /workspace folder not found on this host/i)
      assert.match(errorOf(reply), /not-on-this-machine/)
      assert.notEqual(reply.result?.busy, true, 'an idle session with a missing cwd is an error, not a busy refusal')
      assertNothingStarted(label)
    })
  })
}

test('a session without cwd is rejected with session has no cwd and starts nothing on the loader path, with or without requireIdle', async () => {
  for (const requireIdle of [undefined, true]) {
    const id = `cwd-none-${requireIdle === true}`
    await withSession(id, null, async () => {
      const reply = await sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: `mailroom-${id}`, requireIdle })
      assert.match(errorOf(reply), /session has no cwd/i)
      assertNothingStarted(`no cwd (requireIdle ${requireIdle === true})`)
    })
  }
})

// ---- control: the zero counts above only mean something if the same path does reach the counters ------------------------
test('control: with an existing cwd the same loader path resolves the CLI once and starts the fake SDK query', async () => {
  const id = 'cwd-present-control'
  await withSession(id, { cwd: existingCwd }, async () => {
    const reply = await sendMessage({ sessionId: id, prompt: 'hello', clientMessageId: `mailroom-${id}` })
    assert.equal(errorOf(reply), '', 'a session with an existing cwd must be accepted')
    assert.equal(hasSdkOverrideForTests(), false, 'the control must run without an SDK override')
    assert.equal(counts.sdkLoads, 1, 'the fake module must have been loaded through the resolve hook exactly once')
    assert.equal(counts.cliResolveCalls, 1, 'the wrapper must see the CLI resolution')
    assert.equal(counts.queryCalls, 1, 'the fake SDK query must have been started')
    assert.equal(counts.pushed, 1, 'the prompt must have reached the fake SDK')
    assert.equal(counts.childProcessCalls, 0, 'resolving the decoy path must not execute it')
    assert.equal(markerText(), '', 'the decoy CLI must not have been executed')
  })
})

// ---- isolation evidence -----------------------------------------------------------------------------------------------
test('test isolation: no SDK override, SDK not disabled, decoy CLI from run.sh, real HOME refused, connections fetch and child processes blocked', async () => {
  assert.equal(hasSdkOverrideForTests(), false)
  assert.equal(process.env.BAT_SIDECAR_DISABLE_SDK, undefined)
  assert.equal(process.env.BAT_SIDECAR_CLAUDE_BIN, decoyCli)
  assert.ok(process.env.BAT_SIDECAR_DATA_DIR.startsWith(root))
  assert.ok(process.env.CLAUDE_CONFIG_DIR.startsWith(root))
  assert.notEqual(process.env.HOME && safeReal(process.env.HOME), safeReal(realHome))
  assert.equal(existsSync(missingCwd), false)
  assert.throws(() => net.connect(9876, '127.0.0.1'), new RegExp(BLOCKED))
  assert.throws(() => globalThis.fetch('http://127.0.0.1:9876/'), new RegExp(BLOCKED))
  assert.throws(() => childProcess.execFileSync(decoyCli, ['--version']), new RegExp(BLOCKED))
  const { execFile } = await import('node:child_process')
  assert.throws(() => execFile(decoyCli, ['--version']), new RegExp(BLOCKED))
  await assert.rejects(() => import(`${SDK_SPECIFIER}/sdk-tools.js`), new RegExp(BLOCKED))
  assert.equal(markerText(), '', 'the decoy CLI must not have been executed by any test in this file')
})
