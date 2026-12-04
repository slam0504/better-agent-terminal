// Lifecycle tests for BAT_AGENT_SESSION_ID in the Claude SDK child environment.
//
// T2: every query created on a terminal lifecycle path (resume, reload,
//     `/clear`, a replacement terminal ID, interleaved sessions) carries this
//     terminal's ID in options.env. The collision repair itself (renderer
//     store) is not covered here; see tests/workspace-sdk-session-owner.test.ts.
// T3: one-shot queries that belong to no terminal (claude.forkSession,
//     claude.getSupportedModels) must NOT pass BAT_AGENT_SESSION_ID on, even
//     when the sidecar's own environment holds a stale value.
//
// T4: the owning BAT profile (options.profileId, set by the Rust host) reaches
//     the child as BAT_PROFILE_ID on the same lifecycle paths, never leaks
//     between sessions or from a stale sidecar environment, and is absent (not
//     inherited) on one-shot queries and when no profile is given.
//
// Failures are classified by message prefix so a reverse test can tell why a
// case failed:
//   IDENTITY: the identity assertion failed (lists the actual value)
//   SETUP:    anything else (preconditions, call counts, other assertions)
//
// Every case reports PASS/FAIL on its own; exit code is 1 if any case failed.
//
// Run with: node node-sidecar/tests/claude-agent-session-lifecycle.test.mjs

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

const { dispatch } = await import('../src/server.mjs')
const { __setSdkOverrideForTests } = await import('../src/lib/sdk-loader.mjs')
const { __setProjectsDirOverrideForTests } = await import('../src/lib/data-paths.mjs')
const { sessions } = await import('../src/lib/state.mjs')
const { closeLiveQuery, reloadClaudeSession } = await import('../src/handlers/claude-send.mjs')
const { __resetMetadataCacheForTests } = await import('../src/handlers/claude-readonly.mjs')

const ENV_KEY = 'BAT_AGENT_SESSION_ID'
const PROFILE_KEY = 'BAT_PROFILE_ID'

// ---- assertion helpers -----------------------------------------------------

function setup(condition, message) {
  if (!condition) throw new Error(`SETUP: ${message}`)
}

// The environment the child process would really get: options.env replaces
// process.env when set, otherwise the child inherits process.env.
function effectiveEnv(options) {
  return options?.env && typeof options.env === 'object' ? options.env : process.env
}

function describeValue(value) {
  return value === undefined ? '<absent>' : JSON.stringify(value)
}

function identityEquals(options, expected, label) {
  const actual = effectiveEnv(options)[ENV_KEY]
  if (actual !== expected) {
    throw new Error(`IDENTITY: ${label}: expected ${ENV_KEY}=${describeValue(expected)}, actual ${describeValue(actual)}`)
  }
}

function identityNotEquals(options, forbidden, label) {
  const actual = effectiveEnv(options)[ENV_KEY]
  if (actual === forbidden) {
    throw new Error(`IDENTITY: ${label}: ${ENV_KEY} must not be ${describeValue(forbidden)}, actual ${describeValue(actual)}`)
  }
}

function identityAbsent(options, label) {
  const actual = effectiveEnv(options)[ENV_KEY]
  if (actual !== undefined) {
    throw new Error(`IDENTITY: ${label}: ${ENV_KEY} must be absent, actual ${describeValue(actual)}`)
  }
}

function profileEquals(options, expected, label) {
  const actual = effectiveEnv(options)[PROFILE_KEY]
  if (actual !== expected) {
    throw new Error(`IDENTITY: ${label}: expected ${PROFILE_KEY}=${describeValue(expected)}, actual ${describeValue(actual)}`)
  }
}

function profileAbsent(options, label) {
  const actual = effectiveEnv(options)[PROFILE_KEY]
  if (actual !== undefined) {
    throw new Error(`IDENTITY: ${label}: ${PROFILE_KEY} must be absent, actual ${describeValue(actual)}`)
  }
}

// ---- fake SDK --------------------------------------------------------------

let nextRequestId = 1
function rpc(method, params) {
  return dispatch({ jsonrpc: '2.0', id: nextRequestId++, method, params })
}

// Records every query() call. Normal queries answer each pushed prompt with a
// result frame and support the control calls reload uses. One-shot queries
// (string prompt) are served per the `oneShot` behaviours.
function fakeSdk({ forkedSessionId = 'forked-sdk-session', supportedModels = [] } = {}) {
  const calls = []
  return {
    calls,
    query({ prompt, options }) {
      calls.push(options)
      if (typeof prompt === 'string') {
        const gen = (async function* run() {
          yield { type: 'system', subtype: 'init', session_id: forkedSessionId }
          yield { type: 'result', subtype: 'success', result: 'done', session_id: forkedSessionId, is_error: false }
        })()
        gen.interrupt = async () => {}
        gen.supportedModels = async () => supportedModels
        return gen
      }
      const gen = (async function* run() {
        for await (const _msg of prompt) {
          yield {
            type: 'result', subtype: 'success', result: 'done', session_id: 'fake-sdk-session',
            duration_ms: 1, num_turns: 1, is_error: false,
          }
        }
      })()
      gen.interrupt = async () => {}
      gen.initializationResult = async () => ({ commands: [], agents: [], models: [] })
      gen.mcpServerStatus = async () => []
      gen.supportedCommands = async () => []
      return gen
    },
  }
}

async function withSdk(sdk, fn) {
  __setSdkOverrideForTests(sdk)
  try {
    return await fn()
  } finally {
    __setSdkOverrideForTests(undefined)
  }
}

async function withEnv(vars, fn) {
  const saved = {}
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

// ---- lifecycle steps -------------------------------------------------------

const cwd = mkdtempSync(join(here, '.lifecycle-cwd-'))
const projectsDir = mkdtempSync(join(here, '.lifecycle-projects-'))
const touchedSessions = new Set()

async function start(sessionId, extraOptions = {}) {
  touchedSessions.add(sessionId)
  const reply = await rpc('claude.startSession', { sessionId, options: { cwd, ...extraOptions } })
  setup(reply.error === undefined, `startSession(${sessionId}) RPC error: ${JSON.stringify(reply.error)}`)
}

// Sends one message and returns the options of the single query it created.
async function sendOne(sdk, sessionId) {
  const before = sdk.calls.length
  const reply = await rpc('claude.sendMessage', { sessionId, prompt: 'hello', suppressUserEcho: true })
  setup(reply.error === undefined, `sendMessage(${sessionId}) RPC error: ${JSON.stringify(reply.error)}`)
  setup(reply.result?.accepted === true, `sendMessage(${sessionId}) not accepted: ${JSON.stringify(reply.result)}`)
  setup(sdk.calls.length === before + 1, `sendMessage(${sessionId}) should create exactly 1 query, created ${sdk.calls.length - before}`)
  return sdk.calls[before]
}

async function reloadOne(sdk, sessionId) {
  const before = sdk.calls.length
  try {
    await reloadClaudeSession(sessionId)
  } catch (err) {
    throw new Error(`SETUP: reloadClaudeSession(${sessionId}) threw: ${err?.message || err}`)
  }
  setup(sdk.calls.length === before + 1, `reload(${sessionId}) should create exactly 1 new query, created ${sdk.calls.length - before}`)
  return sdk.calls[before]
}

function cleanupSessions() {
  for (const sessionId of touchedSessions) {
    const s = sessions.get(sessionId)
    if (s) closeLiveQuery(s)
    sessions.delete(sessionId)
  }
  touchedSessions.clear()
}

// ---- cases -----------------------------------------------------------------

const cases = []
function testCase(name, fn) {
  cases.push({ name, fn })
}

testCase('T2 resume: query keeps resume and carries the terminal ID', async () => {
  const sdk = fakeSdk()
  const terminalId = 'lifecycle-resume'
  const sdkSessionId = 'prior-sdk-session'
  // A transcript on disk lets resumeSession's history replay find the session.
  const projectDir = join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(join(projectDir, `${sdkSessionId}.jsonl`), [
    JSON.stringify({ type: 'user', uuid: 'hist-u-1', timestamp: '2026-05-10T00:00:00.000Z', message: { role: 'user', content: 'ping' } }),
    JSON.stringify({ type: 'assistant', uuid: 'hist-a-1', timestamp: '2026-05-10T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'pong' }] } }),
  ].join('\n') + '\n')
  __setProjectsDirOverrideForTests(projectsDir)
  try {
    await withSdk(sdk, async () => {
      touchedSessions.add(terminalId)
      const reply = await rpc('claude.resumeSession', { sessionId: terminalId, sdkSessionId, options: { cwd } })
      setup(reply.error === undefined, `resumeSession RPC error: ${JSON.stringify(reply.error)}`)
      setup(reply.result?.ok === true && !reply.result?.stale, `resumeSession should find history, got ${JSON.stringify(reply.result)}`)
      const options = await sendOne(sdk, terminalId)
      setup(options.resume === sdkSessionId, `options.resume should be ${sdkSessionId}, actual ${describeValue(options.resume)}`)
      identityEquals(options, terminalId, 'resumed query')
    })
  } finally {
    __setProjectsDirOverrideForTests(undefined)
  }
})

testCase('T2 reload: rebuilt query carries the same terminal ID', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, async () => {
    const terminalId = 'lifecycle-reload'
    await start(terminalId)
    const first = await sendOne(sdk, terminalId)
    const rebuilt = await reloadOne(sdk, terminalId)
    setup(rebuilt !== first, 'reload should build a new options object')
    identityEquals(first, terminalId, 'initial query')
    identityEquals(rebuilt, terminalId, 'reloaded query')
  })
})

testCase('T2 /clear: query after resetSession + start carries the same terminal ID without resume', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, async () => {
    const terminalId = 'lifecycle-clear'
    await start(terminalId)
    const first = await sendOne(sdk, terminalId)
    const reset = await rpc('claude.resetSession', { sessionId: terminalId })
    setup(reset.error === undefined, `resetSession RPC error: ${JSON.stringify(reset.error)}`)
    setup(!sessions.has(terminalId), 'resetSession should drop the session record')
    await start(terminalId)
    const second = await sendOne(sdk, terminalId)
    setup(second.resume === undefined, `query after /clear must not resume, actual resume=${describeValue(second.resume)}`)
    identityEquals(first, terminalId, 'query before /clear')
    identityEquals(second, terminalId, 'query after /clear')
  })
})

// This only checks the sidecar side: a session started under a replacement ID
// carries the new ID, not the old one. The actual collision repair lives in
// renderer/src/stores/workspace-store.ts (repairTerminalIdentityCollision, :332)
// and is covered by tests/workspace-sdk-session-owner.test.ts.
testCase('T2 replacement terminal ID: query env carries the new ID, not the old one', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, async () => {
    const oldId = 'lifecycle-collision-old'
    const newId = 'lifecycle-collision-new'
    await start(oldId)
    const oldQuery = await sendOne(sdk, oldId)
    await start(newId)
    const newQuery = await sendOne(sdk, newId)
    identityEquals(oldQuery, oldId, 'query with the old ID')
    identityEquals(newQuery, newId, 'query with the new ID')
    identityNotEquals(newQuery, oldId, 'query with the new ID')
  })
})

// Sessions are keyed by terminal ID: stopping the replacement ID must not touch
// the original ID's session record, live query or abort controller; the
// original then accepts another message on the SAME live query (no new query),
// and a later reload still builds its env from the original ID.
// Note: failures here are target-behaviour failures (the original runtime was
// disturbed), not environment problems. They keep the SETUP prefix only because
// this file classifies every non-env-identity assertion as SETUP (see header).
testCase('T2 replacement ID: stopping the replacement leaves the original session and live query untouched', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, async () => {
    const oldId = 'lifecycle-stop-old'
    const newId = 'lifecycle-stop-new'
    await start(oldId)
    await sendOne(sdk, oldId)
    await start(newId)
    await sendOne(sdk, newId)
    const oldSession = sessions.get(oldId)
    const oldLive = oldSession?.liveQuery
    const oldController = oldSession?.abortController
    setup(oldSession && oldLive && oldController, 'precondition: the original session should hold a live query and abort controller')
    setup(!oldLive.isClosed && !oldController.signal.aborted, 'precondition: the original live query should be open and its controller not aborted')
    const callsBeforeStop = sdk.calls.length
    const stop = await rpc('claude.stopSession', { sessionId: newId })
    setup(stop.error === undefined, `stopSession(${newId}) RPC error: ${JSON.stringify(stop.error)}`)
    setup(stop.result?.existed === true, `stopSession(${newId}) should report existed=true, got ${JSON.stringify(stop.result)}`)
    setup(!sessions.has(newId), 'the stopped replacement session should be gone')
    // The original runtime must be unaffected BEFORE anything rebuilds it.
    setup(sessions.get(oldId) === oldSession, 'the original session record must be the same object after stopping the replacement')
    setup(oldSession.liveQuery === oldLive, 'stopping the replacement must not detach the original live query')
    setup(!oldLive.isClosed, 'stopping the replacement must not close the original live query')
    setup(!oldController.signal.aborted && oldSession.abortController === oldController, 'stopping the replacement must not abort the original abort controller')
    // A second send reuses the existing live query: it must be accepted without creating a query.
    const reply = await rpc('claude.sendMessage', { sessionId: oldId, prompt: 'hello again', suppressUserEcho: true })
    setup(reply.error === undefined, `sendMessage(${oldId}) after stopping the replacement RPC error: ${JSON.stringify(reply.error)}`)
    setup(reply.result?.accepted === true, `sendMessage(${oldId}) after stopping the replacement not accepted: ${JSON.stringify(reply.result)}`)
    setup(sdk.calls.length === callsBeforeStop, `sendMessage(${oldId}) should reuse the live query, but created ${sdk.calls.length - callsBeforeStop} new query`)
    setup(sessions.get(oldId)?.liveQuery === oldLive && !oldLive.isClosed, 'the original live query should still be the open one after the second send')
    // Only now rebuild: the new query is created from the surviving session record.
    const rebuilt = await reloadOne(sdk, oldId)
    identityEquals(rebuilt, oldId, 'query rebuilt from the original session after the replacement was stopped')
    identityNotEquals(rebuilt, newId, 'query rebuilt from the original session')
  })
})

testCase('T2 two sessions: interleaved sends and reloads keep each ID separate', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, async () => {
    const a = 'lifecycle-two-a'
    const b = 'lifecycle-two-b'
    await start(a)
    await start(b)
    const sendA = await sendOne(sdk, a)
    const sendB = await sendOne(sdk, b)
    const reloadA = await reloadOne(sdk, a)
    const reloadB = await reloadOne(sdk, b)
    identityEquals(sendA, a, 'send A')
    identityEquals(sendB, b, 'send B')
    identityEquals(reloadA, a, 'reload A')
    identityEquals(reloadB, b, 'reload B')
  })
})

// T3 cases: sidecar env holds a stale ID that must not reach the one-shot child.

testCase('T3 forkSession: child env has no BAT_AGENT_SESSION_ID and keeps PATH', async () => {
  const sdk = fakeSdk({ forkedSessionId: 'forked-sdk-session' })
  await withSdk(sdk, () => withEnv({ [ENV_KEY]: 'stale' }, async () => {
    const terminalId = 'lifecycle-fork'
    await start(terminalId, { sdkSessionId: 'prior-sdk-session' })
    const reply = await rpc('claude.forkSession', { sessionId: terminalId })
    setup(reply.error === undefined, `forkSession RPC error: ${JSON.stringify(reply.error)}`)
    setup(sdk.calls.length === 1, `forkSession should call sdk.query exactly once, called ${sdk.calls.length}`)
    setup(reply.result?.newSdkSessionId === 'forked-sdk-session', `forkSession should return the fake SDK's new session ID, got ${JSON.stringify(reply.result)}`)
    const options = sdk.calls[0]
    setup(options.forkSession === true, 'the fork query should set forkSession: true')
    setup(typeof effectiveEnv(options).PATH === 'string' && effectiveEnv(options).PATH === process.env.PATH, 'child env should keep PATH')
    identityAbsent(options, 'forkSession child env')
  }))
})

testCase('T3 getSupportedModels: child env has no BAT_AGENT_SESSION_ID and keeps PATH', async () => {
  const marker = { value: 'lifecycle-marker-model', displayName: 'Lifecycle Marker', description: 'marker' }
  const sdk = fakeSdk({ supportedModels: [marker] })
  await withSdk(sdk, () => withEnv({ [ENV_KEY]: 'stale' }, async () => {
    __resetMetadataCacheForTests()
    try {
      const reply = await rpc('claude.getSupportedModels', { sessionId: 'lifecycle-models' })
      setup(reply.error === undefined, `getSupportedModels RPC error: ${JSON.stringify(reply.error)}`)
      setup(sdk.calls.length === 1, `getSupportedModels should call sdk.query exactly once, called ${sdk.calls.length}`)
      const models = Array.isArray(reply.result) ? reply.result : []
      setup(models.some(m => m?.value === marker.value), 'result should include the fake SDK marker model (SDK path not taken?)')
      const options = sdk.calls[0]
      setup(typeof effectiveEnv(options).PATH === 'string' && effectiveEnv(options).PATH === process.env.PATH, 'child env should keep PATH')
      identityAbsent(options, 'getSupportedModels child env')
    } finally {
      __resetMetadataCacheForTests()
    }
  }))
})

// T4 cases: BAT_PROFILE_ID follows options.profileId on each lifecycle path.

// Workspace Restart: stopSession then startSession(id, {cwd, agentPreset,
// profileId}). The profile comes from the new start options, never from the
// options the stopped session left behind.
testCase('T4 restart stop then start keeps owner profile', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: undefined }, async () => {
    const terminalId = 'profile-restart'
    await start(terminalId, { agentPreset: 'claude-code', profileId: 'p1' })
    const first = await sendOne(sdk, terminalId)
    const stop = await rpc('claude.stopSession', { sessionId: terminalId })
    setup(stop.error === undefined, `stopSession RPC error: ${JSON.stringify(stop.error)}`)
    await start(terminalId, { agentPreset: 'claude-code', profileId: 'p1' })
    const second = await sendOne(sdk, terminalId)
    profileEquals(first, 'p1', 'query before restart')
    profileEquals(second, 'p1', 'query after restart')
  }))
})

testCase('T4 restart without profileId in the new start options has no BAT_PROFILE_ID', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: undefined }, async () => {
    const terminalId = 'profile-restart-missing'
    await start(terminalId, { agentPreset: 'claude-code', profileId: 'p1' })
    const first = await sendOne(sdk, terminalId)
    const stop = await rpc('claude.stopSession', { sessionId: terminalId })
    setup(stop.error === undefined, `stopSession RPC error: ${JSON.stringify(stop.error)}`)
    await start(terminalId, { agentPreset: 'claude-code' })
    const second = await sendOne(sdk, terminalId)
    profileEquals(first, 'p1', 'query before restart')
    profileAbsent(second, 'query after restart without profileId (no leftover from the old options)')
  }))
})

// Conversation panel Reload: reloadSession reuses the stored s.options.
testCase('T4 reload keeps stored profile', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: undefined }, async () => {
    const terminalId = 'profile-reload'
    await start(terminalId, { profileId: 'p1' })
    const first = await sendOne(sdk, terminalId)
    const rebuilt = await reloadOne(sdk, terminalId)
    profileEquals(first, 'p1', 'initial query')
    profileEquals(rebuilt, 'p1', 'reloaded query')
  }))
})

testCase('T4 resume: query carries the profile from resume options', async () => {
  const sdk = fakeSdk()
  const terminalId = 'profile-resume'
  const sdkSessionId = 'prior-sdk-session-profile'
  const projectDir = join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(join(projectDir, `${sdkSessionId}.jsonl`), [
    JSON.stringify({ type: 'user', uuid: 'hist-pu-1', timestamp: '2026-05-10T00:00:00.000Z', message: { role: 'user', content: 'ping' } }),
    JSON.stringify({ type: 'assistant', uuid: 'hist-pa-1', timestamp: '2026-05-10T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'pong' }] } }),
  ].join('\n') + '\n')
  __setProjectsDirOverrideForTests(projectsDir)
  try {
    await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: undefined }, async () => {
      touchedSessions.add(terminalId)
      const reply = await rpc('claude.resumeSession', { sessionId: terminalId, sdkSessionId, options: { cwd, profileId: 'p1' } })
      setup(reply.error === undefined, `resumeSession RPC error: ${JSON.stringify(reply.error)}`)
      setup(reply.result?.ok === true && !reply.result?.stale, `resumeSession should find history, got ${JSON.stringify(reply.result)}`)
      const options = await sendOne(sdk, terminalId)
      setup(options.resume === sdkSessionId, `options.resume should be ${sdkSessionId}, actual ${describeValue(options.resume)}`)
      profileEquals(options, 'p1', 'resumed query')
    }))
  } finally {
    __setProjectsDirOverrideForTests(undefined)
  }
})

testCase('T4 /clear: query after resetSession + start carries the profile from the new start', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: undefined }, async () => {
    const terminalId = 'profile-clear'
    await start(terminalId, { profileId: 'p1' })
    const first = await sendOne(sdk, terminalId)
    const reset = await rpc('claude.resetSession', { sessionId: terminalId })
    setup(reset.error === undefined, `resetSession RPC error: ${JSON.stringify(reset.error)}`)
    setup(!sessions.has(terminalId), 'resetSession should drop the session record')
    await start(terminalId, { profileId: 'p1' })
    const second = await sendOne(sdk, terminalId)
    profileEquals(first, 'p1', 'query before /clear')
    profileEquals(second, 'p1', 'query after /clear')
  }))
})

testCase('T4 two sessions: interleaved sends and reloads keep each profile separate', async () => {
  const sdk = fakeSdk()
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: undefined }, async () => {
    const a = 'profile-two-a'
    const b = 'profile-two-b'
    await start(a, { profileId: 'p1' })
    await start(b, { profileId: 'p2' })
    const sendA = await sendOne(sdk, a)
    const sendB = await sendOne(sdk, b)
    const reloadA = await reloadOne(sdk, a)
    const reloadB = await reloadOne(sdk, b)
    profileEquals(sendA, 'p1', 'send A')
    profileEquals(sendB, 'p2', 'send B')
    profileEquals(reloadA, 'p1', 'reload A')
    profileEquals(reloadB, 'p2', 'reload B')
  }))
})

testCase('T4 forkSession: child env has no BAT_PROFILE_ID even when the sidecar env holds a stale one', async () => {
  const sdk = fakeSdk({ forkedSessionId: 'forked-sdk-session' })
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: 'stale' }, async () => {
    const terminalId = 'profile-fork'
    await start(terminalId, { sdkSessionId: 'prior-sdk-session', profileId: 'p1' })
    const reply = await rpc('claude.forkSession', { sessionId: terminalId })
    setup(reply.error === undefined, `forkSession RPC error: ${JSON.stringify(reply.error)}`)
    setup(sdk.calls.length === 1, `forkSession should call sdk.query exactly once, called ${sdk.calls.length}`)
    const options = sdk.calls[0]
    setup(options.forkSession === true, 'the fork query should set forkSession: true')
    setup(typeof effectiveEnv(options).PATH === 'string' && effectiveEnv(options).PATH === process.env.PATH, 'child env should keep PATH')
    profileAbsent(options, 'forkSession child env')
  }))
})

testCase('T4 getSupportedModels: child env has no BAT_PROFILE_ID even when the sidecar env holds a stale one', async () => {
  const marker = { value: 'lifecycle-marker-model', displayName: 'Lifecycle Marker', description: 'marker' }
  const sdk = fakeSdk({ supportedModels: [marker] })
  await withSdk(sdk, () => withEnv({ [PROFILE_KEY]: 'stale' }, async () => {
    __resetMetadataCacheForTests()
    try {
      const reply = await rpc('claude.getSupportedModels', { sessionId: 'profile-models' })
      setup(reply.error === undefined, `getSupportedModels RPC error: ${JSON.stringify(reply.error)}`)
      setup(sdk.calls.length === 1, `getSupportedModels should call sdk.query exactly once, called ${sdk.calls.length}`)
      const models = Array.isArray(reply.result) ? reply.result : []
      setup(models.some(m => m?.value === marker.value), 'result should include the fake SDK marker model (SDK path not taken?)')
      const options = sdk.calls[0]
      setup(typeof effectiveEnv(options).PATH === 'string' && effectiveEnv(options).PATH === process.env.PATH, 'child env should keep PATH')
      profileAbsent(options, 'getSupportedModels child env')
    } finally {
      __resetMetadataCacheForTests()
    }
  }))
})

// ---- runner ----------------------------------------------------------------

let failed = 0
try {
  for (const { name, fn } of cases) {
    try {
      // T2 cases must not see an inherited ID, so a missing injection shows up
      // as an absent value rather than a leaked one.
      await withEnv(name.startsWith('T2') ? { [ENV_KEY]: undefined } : {}, fn)
      console.log(`PASS - ${name}`)
    } catch (err) {
      failed += 1
      const message = String(err?.message || err)
      const text = /^(IDENTITY|SETUP):/.test(message) ? message : `SETUP: unexpected error: ${message}`
      console.log(`FAIL - ${name}\n  ${text}`)
    } finally {
      cleanupSessions()
    }
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
  rmSync(projectsDir, { recursive: true, force: true })
}

console.log(`\n${cases.length - failed}/${cases.length} cases passed`)
process.exit(failed > 0 ? 1 : 0)
