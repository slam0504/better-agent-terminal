import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

import { createMockAgyBin } from './mock-agy-bin.mjs'
import { spawnSidecar } from './sidecar-client.mjs'
import {
  assertClaudeEventPayload,
  assertListSessionEntryShape,
  assertPresetMetadataShape,
  assertSessionMetaShape,
} from './contracts.mjs'
import { runTsxCheck } from './tsx-bridge.mjs'

function spawnJsonRpcClient(binPath, args, env) {
  const child = spawn(binPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  const notifications = []
  const serverRequests = []
  const stderr = []
  let nextId = 1

  child.stderr.on('data', d => stderr.push(String(d)))
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try { msg = JSON.parse(trimmed) } catch { return }
    if (msg.id !== undefined && !msg.method) {
      const p = pending.get(msg.id)
      if (!p) return
      pending.delete(msg.id)
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }))
      else p.resolve(msg.result)
    } else if (msg.id !== undefined && msg.method) {
      serverRequests.push(msg)
    } else if (msg.method) {
      notifications.push(msg)
    }
  })

  return {
    child,
    notifications,
    serverRequests,
    stderr,
    request(method, params = {}) {
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    },
    reply(id, result) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
    },
    async close() {
      child.stdin.end()
      await new Promise(resolve => child.once('exit', resolve))
      rl.close()
    },
  }
}

describe('E2E Harness Self-Tests', () => {
  it('mock-agy-bin handles --version, isolates HOME, sets BAT_AGY_PATH, and logs env', () => {
    const mock = createMockAgyBin()
    try {
      const defaultEnv = mock.envWithMock()
      assert.equal(defaultEnv.BAT_AGY_PATH, mock.binPath, 'envWithMock must set BAT_AGY_PATH to mock binary')
      assert.equal(defaultEnv.HOME, mock.mockHomeDir, 'envWithMock must isolate HOME to mockHomeDir by default')
      assert.notEqual(defaultEnv.HOME, process.env.HOME, 'mockHomeDir must differ from real process.env.HOME')

      const versionOut = execFileSync(mock.binPath, ['--version'], { env: defaultEnv, encoding: 'utf8' }).trim()
      assert.equal(versionOut, '1.5.20')
      assert.ok(existsSync(mock.envLogPath), 'MOCK_AGY_ENV_LOG should be created')
      const loggedDefault = JSON.parse(readFileSync(mock.envLogPath, 'utf8'))
      assert.deepEqual(loggedDefault.argv, ['--version'])
      assert.equal(loggedDefault.env.HOME, mock.mockHomeDir)

      const explicitHome = '/tmp/bat-e2e-explicit-home-override'
      const overrideEnv = mock.envWithMock({ HOME: explicitHome })
      assert.equal(overrideEnv.HOME, explicitHome, 'envWithMock must respect explicit extraEnv.HOME overrides')
      assert.equal(overrideEnv.BAT_AGY_PATH, mock.binPath)
    } finally {
      mock.cleanup()
    }
    assert.equal(existsSync(mock.mockHomeDir), false, 'cleanup() must remove mockHomeDir')
  })

  it('mock-acp-server implements initialize, new, config narrowing, mode, list, prompt, permission, cancel, load, and close', async () => {
    const mock = createMockAgyBin()
    try {
      const env = mock.envWithMock()
      const client = spawnJsonRpcClient(mock.binPath, ['acp', '--stdio'], env)
      try {
        const init = await client.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
        assert.equal(init.protocolVersion, 1)
        assert.equal(init.agentCapabilities.loadSession, true)
        assert.ok(init.authMethods.length >= 3)

        const created = await client.request('session/new', { cwd: '/repo/a', mcpServers: [] })
        const sid = created.sessionId
        assert.ok(sid)
        assert.equal(created._meta.antigravity.tier.id, 'g1-pro-tier')

        // Switch model to gemini-4-carbon (and gemini-3.8-flash) and verify thought_level narrows to exclude xhigh
        const carbonRes = await client.request('session/set_config_option', {
          sessionId: sid,
          configId: 'model',
          value: 'gemini-4-carbon',
        })
        const carbonThoughtOpt = carbonRes.configOptions.find(o => o.id === 'thought_level')
        assert.ok(carbonThoughtOpt)
        assert.equal(carbonThoughtOpt.options.some(o => o.value === 'xhigh'), false)
        await assert.rejects(
          () => client.request('session/set_config_option', {
            sessionId: sid,
            configId: 'thought_level',
            value: 'xhigh',
          }),
          err => err?.code === -32602 && /Unsupported thought_level/.test(err.message),
        )

        const modelRes = await client.request('session/set_config_option', {
          sessionId: sid,
          configId: 'model',
          value: 'gemini-3.8-flash',
        })
        const thoughtOpt = modelRes.configOptions.find(o => o.id === 'thought_level')
        assert.ok(thoughtOpt)
        assert.equal(thoughtOpt.options.some(o => o.value === 'xhigh'), false)

        await assert.rejects(
          () => client.request('session/set_config_option', {
            sessionId: sid,
            configId: 'thought_level',
            value: 'xhigh',
          }),
          err => err?.code === -32602 && /Unsupported thought_level/.test(err.message),
        )

        await client.request('session/set_mode', { sessionId: sid, modeId: 'plan' })
        assert.ok(client.notifications.some(n => n.params?.update?.sessionUpdate === 'current_mode_update'))

        const promptRes = await client.request('session/prompt', {
          sessionId: sid,
          prompt: [{ type: 'text', text: 'hello mock' }],
        })
        assert.equal(promptRes.stopReason, 'end_turn')

        // Permission round-trip (allow)
        const permPrompt = client.request('session/prompt', {
          sessionId: sid,
          prompt: [{ type: 'text', text: '[SCENARIO:tool_permission] run cmd' }],
        })
        await new Promise((resolve, reject) => {
          const started = Date.now()
          const poll = setInterval(() => {
            if (client.serverRequests.length > 0) {
              clearInterval(poll)
              resolve()
            } else if (Date.now() - started > 3000) {
              clearInterval(poll)
              reject(new Error('Timed out waiting for session/request_permission'))
            }
          }, 15)
        })
        const permReq = client.serverRequests.shift()
        assert.equal(permReq.method, 'session/request_permission')
        client.reply(permReq.id, { outcome: { outcome: 'selected', optionId: 'allow' } })
        const permDone = await permPrompt
        assert.equal(permDone.stopReason, 'end_turn')

        // Slow cancel round-trip
        const cancelPrompt = client.request('session/prompt', {
          sessionId: sid,
          prompt: [{ type: 'text', text: '[SCENARIO:slow_cancel] wait' }],
        })
        await new Promise(r => setTimeout(r, 40))
        client.notify('session/cancel', { sessionId: sid })
        const cancelled = await cancelPrompt
        assert.equal(cancelled.stopReason, 'cancelled')

        // session/list intentionally returns unrelated cwds too
        const listed = await client.request('session/list', { cwd: '/repo/a' })
        assert.ok(listed.sessions.some(s => s.sessionId === sid))
        assert.ok(listed.sessions.some(s => s.cwd === '/unrelated/other-workspace'))

        // session/close
        await client.request('session/close', { sessionId: sid })
      } finally {
        await client.close()
      }

      // Second process can load persisted session and replay chunks
      const client2 = spawnJsonRpcClient(mock.binPath, ['acp', '--stdio'], env)
      try {
        await client2.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
        const listed2 = await client2.request('session/list', { cwd: '/repo/a' })
        const match = listed2.sessions.find(s => s.cwd === '/repo/a')
        assert.ok(match)
        const loaded = await client2.request('session/load', { sessionId: match.sessionId, cwd: '/repo/a', mcpServers: [] })
        assert.equal(loaded.sessionId, match.sessionId)
        assert.ok(client2.notifications.some(n => n.params?.update?.sessionUpdate === 'user_message_chunk'))
        assert.ok(client2.notifications.some(n => n.params?.update?.sessionUpdate === 'agent_message_chunk'))
        assert.ok(client2.notifications.some(n => n.params?.update?.sessionUpdate === 'available_commands_update'))
        assert.ok(client2.notifications.some(n => n.params?.update?.sessionUpdate === 'usage_update'))
        assert.ok(client2.notifications.some(n => n.params?.update?.sessionUpdate === 'session_info_update'))
        await assert.rejects(
          () => client2.request('session/load', { sessionId: 'does-not-exist', cwd: '/repo/a', mcpServers: [] }),
          /Session not found/,
        )
      } finally {
        await client2.close()
      }
    } finally {
      mock.cleanup()
    }
  })

  it('sidecar-client drives real node-sidecar/src/server.mjs with isolated dataDir and event collection', async () => {
    const sidecar = spawnSidecar()
    try {
      const [pong, logPathRes] = await Promise.all([
        sidecar.request('ping', { check: 'harness' }),
        sidecar.request('sidecar.getLogPath'),
      ])
      assert.equal(pong.ok, true)
      assert.equal(pong.echo.check, 'harness')
      assert.ok(typeof logPathRes.path === 'string' && logPathRes.path.length > 0)

      const cursor = sidecar.eventCursor()
      await sidecar.request('claude.startSession', {
        sessionId: 'harness-claude-1',
        options: { cwd: process.cwd(), agentPreset: 'claude-code', permissionMode: 'default' },
      })
      await sidecar.request('claude.setPermissionMode', { sessionId: 'harness-claude-1', mode: 'plan' })
      const modeEv = await sidecar.waitForEvent(
        'claude:modeChange',
        p => p?.sessionId === 'harness-claude-1' && p?.mode === 'plan',
        5000,
        cursor,
      )
      assertClaudeEventPayload('claude:modeChange', modeEv.params)

      const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 'harness-claude-1' })
      assertSessionMetaShape(meta, 'harness claude meta')
      assert.equal(meta.permissionMode, 'plan')

      const stopped = await sidecar.request('claude.stopSession', { sessionId: 'harness-claude-1' })
      assert.equal(stopped.ok, true)
    } finally {
      await sidecar.close()
    }
  })

  it('contracts validators accept valid shapes and reject malformed payloads', () => {
    assertSessionMetaShape({
      permissionMode: 'default',
      model: 'gemini-4-neon',
      effort: 'high',
      sdkSessionId: 'sdk-1',
      cwd: '/tmp/proj',
      totalCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 0,
      numTurns: 0,
      contextWindow: 1048576,
      maxOutputTokens: 0,
      contextTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      isStreaming: false,
      runtimeStatus: null,
      runtimeMessage: null,
      runtimeStatusStartedAt: null,
    })

    assert.throws(
      () => assertSessionMetaShape({ permissionMode: 'default', inputTokens: 'bad' }),
      /missing required key|must be number/,
    )

    assertClaudeEventPayload('claude:turn-end', { sessionId: 's1', payload: { reason: 'completed' } })
    assert.throws(
      () => assertClaudeEventPayload('claude:turn-end', { sessionId: 's1', payload: { reason: 'bogus' } }),
      /unexpected reason/,
    )

    assertListSessionEntryShape({ sdkSessionId: 's1', timestamp: Date.now(), preview: 'hi', messageCount: 2 })
    assertPresetMetadataShape({ id: 'agy-agent', name: 'Antigravity', icon: '✦', color: '#4285f4', backend: 'sdk' })
  })

  it('tsx-bridge evaluates TypeScript repo modules with mocked Tauri window', () => {
    const count = runTsxCheck(`
      const presetsMod = await importRepoModule<{ AGENT_PRESETS: unknown[] }>('renderer/src/types/agent-presets.ts')
      assert.ok(Array.isArray(presetsMod.AGENT_PRESETS))
      assert.ok(presetsMod.AGENT_PRESETS.length > 0)
      console.log(presetsMod.AGENT_PRESETS.length)
    `)
    assert.ok(Number(count) > 0)
  })
})
