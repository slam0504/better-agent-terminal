// Tests that every Claude SDK query carries this terminal's ID as
// BAT_AGENT_SESSION_ID, and its owning BAT profile as BAT_PROFILE_ID, in
// options.env.
//
// The SDK forwards options.env to the spawned Claude Code CLI, so this is how
// the CLI's hooks (e.g. SessionStart) and MCP servers learn which BAT terminal
// they belong to. `/clear` resets the SDK session but keeps the terminal, so
// the value must be the terminal ID, never the SDK session ID, and it must win
// over any stale value inherited from the sidecar's own environment.
// BAT_PROFILE_ID comes from options.profileId (set by the Rust host from the
// session owner) and is deleted, not inherited, when there is no such value.
//
// Run with: pnpm exec node node-sidecar/tests/claude-agent-session-env.test.mjs

import * as assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { dispatch } = await import('../src/server.mjs')
const { __setSdkOverrideForTests } = await import('../src/lib/sdk-loader.mjs')
const { sessions, ensureSession } = await import('../src/lib/state.mjs')
const { closeLiveQuery } = await import('../src/handlers/claude-send.mjs')

let nextRequestId = 1
function send(method, params) {
  return dispatch({ jsonrpc: '2.0', id: nextRequestId++, method, params })
}

// A fake SDK that records the options of every query() call and answers each
// pushed prompt with an immediate result frame.
function capturingSdk() {
  const calls = []
  const sdk = {
    calls,
    query({ prompt, options }) {
      calls.push(options)
      const generator = (async function* run() {
        for await (const _userMessage of prompt) {
          yield {
            type: 'result',
            subtype: 'success',
            result: 'done',
            session_id: 'fake-sdk-session',
            duration_ms: 1,
            num_turns: 1,
            is_error: false,
          }
        }
      })()
      generator.interrupt = async () => {}
      return generator
    },
  }
  return sdk
}

function seedSession(sessionId, cwd, { autoCompactWindow = null, options = {} } = {}) {
  const s = ensureSession(sessionId)
  s.options = { cwd, ...options }
  s.active = true
  s.autoCompactWindow = autoCompactWindow
  return s
}

// Temporarily set (or delete, with undefined) env vars for one case.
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

async function sendOnce(sdk, sessionId, cwd, seedOpts) {
  const s = seedSession(sessionId, cwd, seedOpts)
  const before = sdk.calls.length
  const reply = await send('claude.sendMessage', { sessionId, prompt: 'hello', suppressUserEcho: true })
  assert.equal(reply.error, undefined, `unexpected RPC error: ${JSON.stringify(reply.error)}`)
  assert.equal(reply.result?.accepted, true, `send not accepted: ${JSON.stringify(reply.result)}`)
  assert.equal(sdk.calls.length, before + 1, 'sendMessage should start exactly one SDK query')
  return { s, options: sdk.calls[before] }
}

function cleanup(sessionId) {
  const s = sessions.get(sessionId)
  if (s) closeLiveQuery(s)
  sessions.delete(sessionId)
}

const cwd = mkdtempSync(join(tmpdir(), 'bat-agent-session-env-'))
let failures = 0

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`ok - ${name}`))
    .catch(err => {
      failures += 1
      console.error(`FAIL - ${name}\n  ${err?.message || err}`)
    })
}

try {
  await check('auto compact off: env carries the terminal ID and no auto compact window', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const sessionId = 'agent-env-ac-off'
    try {
      await withEnv({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: undefined, BAT_AGENT_SESSION_ID: undefined }, async () => {
        const { options } = await sendOnce(sdk, sessionId, cwd)
        assert.equal(typeof options.env, 'object', 'options.env should be set')
        assert.equal(options.env.BAT_AGENT_SESSION_ID, sessionId)
        assert.equal('CLAUDE_CODE_AUTO_COMPACT_WINDOW' in options.env, false)
      })
    } finally {
      cleanup(sessionId)
      __setSdkOverrideForTests(undefined)
    }
  })

  await check('auto compact on: env carries the terminal ID and the configured window', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const sessionId = 'agent-env-ac-on'
    try {
      await withEnv({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: undefined, BAT_AGENT_SESSION_ID: undefined }, async () => {
        const { options } = await sendOnce(sdk, sessionId, cwd, { autoCompactWindow: 160_000 })
        assert.equal(typeof options.env, 'object', 'options.env should be set')
        assert.equal(options.env.BAT_AGENT_SESSION_ID, sessionId)
        assert.equal(options.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '160000')
      })
    } finally {
      cleanup(sessionId)
      __setSdkOverrideForTests(undefined)
    }
  })

  await check('a stale inherited BAT_AGENT_SESSION_ID is overridden by the terminal ID', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const sessionId = 'agent-env-stale'
    try {
      await withEnv({ BAT_AGENT_SESSION_ID: 'stale' }, async () => {
        const { options } = await sendOnce(sdk, sessionId, cwd)
        assert.equal(options.env.BAT_AGENT_SESSION_ID, sessionId)
        assert.notEqual(options.env.BAT_AGENT_SESSION_ID, 'stale')
      })
    } finally {
      cleanup(sessionId)
      __setSdkOverrideForTests(undefined)
    }
  })

  await check('two sessions sent in turn each get their own terminal ID', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const first = 'agent-env-first'
    const second = 'agent-env-second'
    try {
      await withEnv({ BAT_AGENT_SESSION_ID: undefined }, async () => {
        const a = await sendOnce(sdk, first, cwd)
        const b = await sendOnce(sdk, second, cwd)
        assert.equal(a.options.env.BAT_AGENT_SESSION_ID, first)
        assert.equal(b.options.env.BAT_AGENT_SESSION_ID, second)
        assert.notEqual(a.options.env, b.options.env, 'each query should get its own env object')
      })
    } finally {
      cleanup(first)
      cleanup(second)
      __setSdkOverrideForTests(undefined)
    }
  })

  await check('the inherited process.env is kept (PATH spot check)', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const sessionId = 'agent-env-inherit'
    try {
      assert.equal(typeof process.env.PATH, 'string', 'test needs PATH in the sidecar env')
      const { options } = await sendOnce(sdk, sessionId, cwd)
      assert.equal(options.env.PATH, process.env.PATH)
    } finally {
      cleanup(sessionId)
      __setSdkOverrideForTests(undefined)
    }
  })
  await check('startSession options.profileId is exposed as BAT_PROFILE_ID next to the terminal ID', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const sessionId = 'agent-env-profile'
    try {
      await withEnv({ BAT_AGENT_SESSION_ID: undefined, BAT_PROFILE_ID: undefined }, async () => {
        const { options } = await sendOnce(sdk, sessionId, cwd, { options: { profileId: 'tauri-dev-local' } })
        assert.equal(options.env.BAT_PROFILE_ID, 'tauri-dev-local')
        assert.equal(options.env.BAT_AGENT_SESSION_ID, sessionId)
      })
    } finally {
      cleanup(sessionId)
      __setSdkOverrideForTests(undefined)
    }
  })

  await check('stale inherited BAT_PROFILE_ID is overridden', async () => {
    const sdk = capturingSdk()
    __setSdkOverrideForTests(sdk)
    const sessionId = 'agent-env-profile-stale'
    try {
      await withEnv({ BAT_PROFILE_ID: 'stale' }, async () => {
        const { options } = await sendOnce(sdk, sessionId, cwd, { options: { profileId: 'p1' } })
        assert.equal(options.env.BAT_PROFILE_ID, 'p1')
      })
    } finally {
      cleanup(sessionId)
      __setSdkOverrideForTests(undefined)
    }
  })

  await check('missing profileId deletes inherited BAT_PROFILE_ID', async () => {
    const shapes = [
      ['absent', {}],
      ['empty string', { profileId: '' }],
      ['non-string', { profileId: 42 }],
    ]
    for (const [label, sessionOptions] of shapes) {
      const sdk = capturingSdk()
      __setSdkOverrideForTests(sdk)
      const sessionId = `agent-env-profile-missing-${label.replace(/\W/g, '-')}`
      try {
        await withEnv({ BAT_PROFILE_ID: 'stale' }, async () => {
          const { options } = await sendOnce(sdk, sessionId, cwd, { options: sessionOptions })
          assert.equal('BAT_PROFILE_ID' in options.env, false, `${label}: BAT_PROFILE_ID must be absent, got ${JSON.stringify(options.env.BAT_PROFILE_ID)}`)
        })
      } finally {
        cleanup(sessionId)
        __setSdkOverrideForTests(undefined)
      }
    }
  })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} test(s) failed`)
  process.exit(1)
}
console.log('\nclaude-agent-session-env: all tests passed')
