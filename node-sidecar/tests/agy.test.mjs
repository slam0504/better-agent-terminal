// Tests for the Node sidecar Antigravity (`agy acp --stdio`) runtime and handler.
//
// Runs offline using a mock `agy` ACP stdio executable (via BAT_SIDECAR_AGY_BIN)
// and `dispatch` + `__setSendEventForTests` from `../src/server.mjs`.

import * as assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const serverMod = await import('../src/server.mjs')
const { dispatch, __setSendEventForTests, sessions: hostSessions } = serverMod
const agyMod = await import('../src/handlers/agy.mjs')
const {
  AgyAcpClient,
  __resetAgyStateForTests,
  buildAgyEnv,
  isAgyAgentPreset,
  isAgySession,
  mapAgyModelAndEffort,
  resolveAgyBinary,
} = agyMod

let nextRpcId = 1
function rpc(method, params) {
  return dispatch({ jsonrpc: '2.0', id: nextRpcId++, method, params })
}

function makeFakeAgy(root, stateFile, controlFile) {
  const js = join(root, 'fake-agy.mjs')
  const exe = join(root, process.platform === 'win32' ? 'agy.cmd' : 'agy')
  const script = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const stateFile = ${JSON.stringify(stateFile)}
const controlFile = ${JSON.stringify(controlFile)}
function readControls() {
  try {
    return JSON.parse(readFileSync(controlFile, 'utf8'))
  } catch {
    return {}
  }
}
function record(entry) {
  try {
    const existing = JSON.parse(readFileSync(stateFile, 'utf8'))
    existing.push(entry)
    writeFileSync(stateFile, JSON.stringify(existing))
  } catch {
    writeFileSync(stateFile, JSON.stringify([entry]))
  }
}

const args = process.argv.slice(2)
record({ type: 'spawn', pid: process.pid, args, envHasAntigravity: Object.keys(process.env).some(k => k.startsWith('ANTIGRAVITY_')), home: process.env.HOME || '' })

let activeSessionId = 'acp-sess-1'
let currentMode = 'default'
let currentModel = 'gemini-4-neon'
let currentThought = 'high'
let promptPending = null

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

function configOptionsFor(model) {
  const thoughts = model === 'gemini-3.8-flash'
    ? [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
      ]
    : [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'XHigh' },
      ]
  const extraModels = Array.isArray(readControls().extraModels)
    ? readControls().extraModels.map(v => ({ value: v, name: v, description: 'Extra' }))
    : []
  // Real agy omits thought_level entirely for fixed-effort models.
  const fixedEffort = Array.isArray(readControls().fixedEffortModels) && readControls().fixedEffortModels.includes(model)
  return [
    {
      id: 'model',
      currentValue: model,
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Flagship' },
        { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', description: 'Fast' },
        { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)', description: 'Open-weight' },
        ...extraModels,
      ],
    },
    ...(fixedEffort ? [] : [{
      id: 'thought_level',
      currentValue: currentThought,
      options: thoughts,
    }]),
  ]
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const msg = JSON.parse(trimmed)
  record({ type: 'rx', id: msg.id ?? null, hasId: Object.prototype.hasOwnProperty.call(msg, 'id'), method: msg.method ?? null, params: msg.params ?? null })

  // Response to server->client request
  if (msg.id !== undefined && !msg.method) {
    if (msg.id === 'perm-1' && promptPending?.onPermReply) {
      promptPending.onPermReply(msg.result)
    }
    if (msg.id === 'unknown-srv-req-1' && promptPending?.onUnknownReply) {
      promptPending.onUnknownReply(msg)
    }
    return
  }

  const { id, method, params } = msg

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Fake Antigravity ACP', version: '1.5.20' },
        authMethods: [{ id: 'oauth-personal' }],
        _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } },
      },
    })
    return
  }

  if (method === 'session/new') {
    activeSessionId = 'acp-sess-' + Math.random().toString(36).slice(2, 7)
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'plan', description: 'Enter plan mode' }],
        },
      },
    })
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: activeSessionId,
        modes: { currentModeId: currentMode },
        configOptions: configOptionsFor(currentModel),
        _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } },
      },
    })
    return
  }

  if (method === 'session/resume') {
    const controls = readControls()
    if (controls.hangResume) {
      return
    }
    if (process.env.FAKE_AGY_FAIL_RESUME === '1' || controls.failResume) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Failed to read session; retry, or load it with session/load' } })
      return
    }
    activeSessionId = params.sessionId
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: activeSessionId,
        modes: { currentModeId: currentMode },
        configOptions: configOptionsFor(currentModel),
      },
    })
    return
  }

  if (method === 'session/load') {
    if (readControls().failLoad) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Disk corrupt' } })
      return
    }
    if (params.sessionId === 'missing-session-id') {
      send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Session not found: missing-session-id' } })
      return
    }
    activeSessionId = params.sessionId
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'History user' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: ' prompt' } } } })
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'hist-tool-1',
          name: 'read_file',
          rawInput: { path: 'README.md' },
          status: 'completed',
          title: 'Read README.md',
          rawOutput: 'readme body',
        },
      },
    })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'History thinking' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: activeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'History reply' } } } })
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: activeSessionId,
        modes: { currentModeId: currentMode },
        configOptions: configOptionsFor(currentModel),
      },
    })
    return
  }

  if (method === 'session/list') {
    const storedCwd = readControls().listStoredCwd
    if (typeof storedCwd === 'string' && storedCwd) {
      // Literal cwd matching, like real agy (no symlink resolution).
      send({
        jsonrpc: '2.0',
        id,
        result: {
          sessions: params.cwd === storedCwd
            ? [{ sessionId: 'list-real-path', cwd: storedCwd, title: 'Stored under realpath', updatedAt: '2026-11-29T22:00:00Z' }]
            : [],
        },
      })
      return
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessions: [
          { sessionId: 'list-match-1', cwd: params.cwd, title: 'Matching session', updatedAt: '2026-11-29T20:00:00Z' },
          { sessionId: 'list-other-cwd', cwd: '/some/other/repo', title: 'Other repo', updatedAt: '2026-11-29T21:00:00Z' },
        ],
      },
    })
    return
  }

  if (method === 'session/set_mode') {
    if (params.modeId === 'invalid-mode' || process.env.FAKE_AGY_FAIL_SET_MODE === '1' || readControls().failSetMode) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid mode' } })
      return
    }
    currentMode = params.modeId
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: currentMode } } })
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }

  if (method === 'session/set_config_option') {
    const controls = readControls()
    if (params.configId === 'model' && controls.hangSetModel) {
      return
    }
    if (params.configId === 'model' && (params.value === 'nonexistent-model-xyz-999' || params.value === 'gpt-oss-120b' || String(params.value).startsWith('bad-'))) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown model ID: ' + params.value } })
      return
    }
    if (params.configId === 'thought_level' && (process.env.FAKE_AGY_FAIL_SET_EFFORT === '1' || controls.failSetEffort)) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid config option' } })
      return
    }
    if (params.configId === 'model') currentModel = params.value
    if (params.configId === 'thought_level') currentThought = params.value
    const opts = configOptionsFor(currentModel)
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: opts } } })
    send({ jsonrpc: '2.0', id, result: { configOptions: opts } })
    return
  }

  if (method === 'session/cancel') {
    // CRITICAL: real agy acp ignores id on session/cancel; only reply to session/prompt.
    if (readControls().ignoreCancel) {
      return
    }
    if (promptPending) {
      const p = promptPending
      promptPending = null
      send({ jsonrpc: '2.0', id: p.id, result: { stopReason: 'cancelled', usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 0, cachedWriteTokens: 0 } } })
    }
    return
  }

  if (method === 'session/close') {
    const delayMs = Number(readControls().delayCloseMs || 0)
    if (delayMs > 0) {
      setTimeout(() => {
        send({ jsonrpc: '2.0', id, result: {} })
      }, delayMs)
      return
    }
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }

  if (method === 'session/prompt') {
    const text = (params?.prompt || []).find(b => b.type === 'text')?.text || ''
    if (text.includes('TRIGGER_CRASH')) {
      process.stderr.write('fatal: mock agy acp crashed\\n')
      process.exit(42)
    }
    if (text.includes('TRIGGER_SLOW')) {
      promptPending = { id }
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial ' } } } })
      return
    }
    if (text.includes('TRIGGER_PERMISSION')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-perm-1',
            name: 'run_command',
            rawInput: { CommandLine: 'echo hi' },
            status: 'in_progress',
            title: 'Run echo hi',
          },
        },
      })
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-perm-1', status: 'pending' },
        },
      })
      promptPending = {
        id,
        onPermReply: (outcomeRes) => {
          const controls = readControls()
          if (outcomeRes?.outcome?.outcome === 'cancelled') {
            if (controls.ignoreCancelOnPerm) {
              return
            }
            if (controls.permCancelReturnsEndTurn) {
              promptPending = null
              send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0 } } })
              return
            }
          }
          const selected = outcomeRes?.outcome?.optionId
          const allowed = selected === 'allow' || selected === 'allow_always'
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-perm-1', status: 'in_progress' } } })
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: params.sessionId,
              update: {
                sessionUpdate: 'tool_call_update',
                toolCallId: 'call-perm-1',
                status: allowed ? 'completed' : 'failed',
                rawOutput: allowed ? { output: 'hi (' + selected + ')' } : 'user denied permission',
              },
            },
          })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: allowed ? 'Ran command.' : 'Denied.' } } } })
          promptPending = null
          send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 5, cachedReadTokens: 3, cachedWriteTokens: 0 } } })
        },
      }
      send({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: {
          sessionId: params.sessionId,
          toolCall: { toolCallId: 'call-perm-1', name: 'run_command', rawInput: { CommandLine: 'echo hi' }, title: 'Run echo hi' },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      })
      return
    }

    if (text.includes('TRIGGER_UNKNOWN_SERVER_REQ')) {
      promptPending = {
        id,
        onUnknownReply: (reply) => {
          promptPending = null
          const errCode = reply?.error?.code
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'unknown-req-code:' + errCode } } } })
          send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 5 } } })
        },
      }
      send({ jsonrpc: '2.0', id: 'unknown-srv-req-1', method: 'workspace/unsupported_ping', params: {} })
      return
    }

    if (text.includes('TRIGGER_ASK_USER')) {
      promptPending = {
        id,
        onUnknownReply: (reply) => {
          promptPending = null
          const ans = reply?.result?.answers?.q1 || 'none'
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ask-ans:' + ans } } } })
          send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 5 } } })
        },
      }
      send({
        jsonrpc: '2.0',
        id: 'unknown-srv-req-1',
        method: 'askQuestion',
        params: { toolCallId: 'ask-1', questions: [{ question: 'Pick one?', options: [{ label: 'A' }] }] },
      })
      return
    }

    // Standard streaming + tool_call + diff + usage_update turn
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking...' } } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Before tool.' } } } })
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-write-1',
          name: 'write_file',
          rawInput: { path: 'a.txt' },
          status: 'in_progress',
          title: 'Write a.txt',
        },
      },
    })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-write-1', status: 'pending' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-write-1', status: 'in_progress' } } })
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-write-1',
          status: 'completed',
          rawOutput: {},
          content: [{ type: 'diff', path: 'a.txt', oldText: 'old', newText: 'new' }],
        },
      },
    })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: 2048, size: 1048576 } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'After tool.' } } } })
    send({
      jsonrpc: '2.0',
      id,
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 100, outputTokens: 25, cachedReadTokens: 50, cachedWriteTokens: 10 },
      },
    })
  }
})
`
  if (process.platform === 'win32') {
    writeFileSync(js, script)
    writeFileSync(exe, `@echo off\r\nnode "${js}" %*\r\n`)
  } else {
    writeFileSync(exe, script, { mode: 0o755 })
    chmodSync(exe, 0o755)
  }
  return exe
}

async function waitFor(predicate, label, timeoutMs = 5000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = predicate()
    if (val) return val
    await new Promise(r => setTimeout(r, 20))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const root = mkdtempSync(join(tmpdir(), 'bat-agy-test-'))
const workDir = join(root, 'work')
mkdirSync(workDir, { recursive: true })
const stateFile = join(root, 'trace.json')
const controlFile = join(root, 'control.json')
writeFileSync(controlFile, '{}')
const fakeExe = makeFakeAgy(root, stateFile, controlFile)

const savedBin = process.env.BAT_SIDECAR_AGY_BIN
const savedAgyPath = process.env.BAT_AGY_PATH
const savedAntigravity = process.env.ANTIGRAVITY_CONVERSATION_ID

let failures = 0
async function test(name, fn) {
  try {
    await fn()
    console.log(`ok - ${name}`)
  } catch (err) {
    failures += 1
    console.error(`FAIL - ${name}\n  ${err?.stack || err}`)
  }
}

try {
  // 1. Binary discovery & missing error
  await test('resolveAgyBinary discovers explicit override, ~/.local/bin, PATH, and throws actionable error when missing', async () => {
    assert.equal(resolveAgyBinary({ overridePath: fakeExe }), fakeExe)

    const fakeHome = join(root, 'home')
    const localBin = join(fakeHome, '.local', 'bin')
    mkdirSync(localBin, { recursive: true })
    const homeExe = join(localBin, process.platform === 'win32' ? 'agy.cmd' : 'agy')
    writeFileSync(homeExe, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', { mode: 0o755 })
    if (process.platform !== 'win32') chmodSync(homeExe, 0o755)
    assert.equal(resolveAgyBinary({ env: { PATH: '' }, homeDir: fakeHome }), homeExe)

    assert.throws(
      () => resolveAgyBinary({ overridePath: join(root, 'nonexistent-agy') }),
      /nonexistent-agy/,
    )
    assert.throws(
      () => resolveAgyBinary({ env: { PATH: join(root, 'empty-bin') }, homeDir: join(root, 'no-home') }),
      /agy CLI binary not found/,
    )
  })

  // 2. Env sanitization
  await test('buildAgyEnv strips ANTIGRAVITY_* and preserves HOME', async () => {
    const sanitized = buildAgyEnv({
      HOME: '/Users/someone',
      PATH: '/usr/bin',
      ANTIGRAVITY_CONVERSATION_ID: 'conv-123',
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
    })
    assert.equal(sanitized.HOME, '/Users/someone')
    assert.equal(sanitized.PATH, '/usr/bin')
    assert.equal('ANTIGRAVITY_CONVERSATION_ID' in sanitized, false)
    assert.equal('ANTIGRAVITY_LS_ADDRESS' in sanitized, false)
  })

  // 3. Model & effort normalization helpers
  await test('mapAgyModelAndEffort splits effort suffix, preserves known base IDs verbatim, and normalizes max->xhigh', async () => {
    assert.deepEqual(mapAgyModelAndEffort('gemini-4-neon-high'), { model: 'gemini-4-neon', effort: 'high' })
    assert.deepEqual(mapAgyModelAndEffort('gemini-4-hydrogen-high'), { model: 'gemini-4-hydrogen', effort: 'high' })
    assert.deepEqual(mapAgyModelAndEffort('gemini-pro-orchestrator-neon'), { model: 'gemini-pro-orchestrator-neon', effort: null })
    assert.deepEqual(mapAgyModelAndEffort('gemini-4-neon', 'max'), { model: 'gemini-4-neon', effort: 'xhigh' })
    assert.deepEqual(mapAgyModelAndEffort('gpt-oss-120b-medium'), { model: 'gpt-oss-120b-medium', effort: null })
    assert.deepEqual(mapAgyModelAndEffort('gpt-oss-120b-medium', 'high'), { model: 'gpt-oss-120b-medium', effort: 'high' })
    assert.deepEqual(mapAgyModelAndEffort('gpt-oss-120b-medium-high'), { model: 'gpt-oss-120b-medium', effort: 'high' })
    assert.deepEqual(mapAgyModelAndEffort('gpt-oss-120b'), { model: 'gpt-oss-120b-medium', effort: null })
    assert.deepEqual(
      mapAgyModelAndEffort('discovered-model-high', null, { modelOptions: [{ value: 'discovered-model-high' }] }),
      { model: 'discovered-model-high', effort: null },
    )
  })

  process.env.BAT_SIDECAR_AGY_BIN = fakeExe
  process.env.ANTIGRAVITY_CONVERSATION_ID = 'leaked-parent-id'

  // 4. Full lifecycle, streaming, tool calls, diff formatting, early ack, env stripping in child
  await test('startSession -> sendMessage streams text/thinking, tool_use/tool_result (ignores pending/in_progress), usage & early ack', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      const startRes = await rpc('claude.startSession', {
        sessionId: 'agy-1',
        options: { cwd: workDir, agentPreset: 'agy-agent', model: 'gemini-4-neon-high' },
      })
      assert.equal(startRes.result.ok, true)
      assert.equal(isAgySession('agy-1'), true)

      const statusEv = events.find(e => e.name === 'claude:status' && e.params.sessionId === 'agy-1')
      assert.ok(statusEv)
      assert.equal(statusEv.params.meta.contextWindow, 1048576)
      assert.equal(typeof statusEv.params.meta.inputTokens, 'number')
      assert.equal(typeof statusEv.params.meta.totalCost, 'number')

      const cmdEv = events.find(e => e.name === 'claude:commands' && e.params.sessionId === 'agy-1')
      assert.ok(cmdEv)
      assert.equal(cmdEv.params.commands[0].name, 'plan')

      const sendRes = await rpc('claude.sendMessage', {
        sessionId: 'agy-1',
        prompt: 'Write a.txt',
      })
      assert.equal(sendRes.result.ok, true)
      assert.equal(sendRes.result.accepted, true)

      const turnEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-1'),
        'turn-end',
      )
      assert.equal(turnEnd.params.payload.reason, 'completed')

      // Thinking & text streamed
      assert.ok(events.some(e => e.name === 'claude:stream' && e.params.data?.thinking === 'Thinking...'))
      assert.ok(events.some(e => e.name === 'claude:stream' && e.params.data?.text === 'Before tool.'))
      assert.ok(events.some(e => e.name === 'claude:stream' && e.params.data?.text === 'After tool.'))

      // Tool use & single terminal tool result (intermediate pending/in_progress ignored)
      const toolUses = events.filter(e => e.name === 'claude:tool-use' && e.params.toolCall?.id === 'call-write-1')
      const toolResults = events.filter(e => e.name === 'claude:tool-result' && e.params.result?.id === 'call-write-1')
      assert.equal(toolUses.length, 1)
      assert.equal(toolResults.length, 1)
      assert.equal(toolResults[0].params.result.status, 'completed')
      assert.ok(toolResults[0].params.result.result.includes('Diff (a.txt):'))
      assert.ok(toolResults[0].params.result.result.includes('+++ new\nnew'))

      // Check usage & result
      const resultEv = events.find(e => e.name === 'claude:result' && e.params.sessionId === 'agy-1')
      assert.equal(resultEv.params.result.subtype, 'success')
      const metaRes = await rpc('claude.getSessionMeta', { sessionId: 'agy-1' })
      assert.equal(metaRes.result.inputTokens, 100)
      assert.equal(metaRes.result.outputTokens, 25)
      assert.equal(metaRes.result.contextTokens, 2048)

      const ctxRes = await rpc('claude.getContextUsage', { sessionId: 'agy-1' })
      assert.equal(ctxRes.result.totalTokens, 2048)
      assert.equal(ctxRes.result.maxTokens, 1048576)

      // Check spawned child had ANTIGRAVITY_* stripped and HOME preserved
      const trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const spawnEntry = trace.find(t => t.type === 'spawn')
      assert.equal(spawnEntry.envHasAntigravity, false)
      assert.ok(spawnEntry.home.length > 0)

      // Catalogs & accountInfo
      const modelsRes = await rpc('claude.getSupportedModels', { sessionId: 'agy-1', agentPreset: 'agy-agent' })
      assert.ok(modelsRes.result.some(m => m.value === 'gemini-4-neon'))
      const effortsRes = await rpc('claude.getSupportedEfforts', { sessionId: 'agy-1', agentPreset: 'agy-agent' })
      assert.deepEqual(effortsRes.result, ['low', 'medium', 'high', 'xhigh'])
      const acctRes = await rpc('claude.getAccountInfo', { sessionId: 'agy-1', agentPreset: 'agy-agent' })
      assert.equal(acctRes.result.subscriptionType, 'Google AI Pro')

      await rpc('claude.stopSession', { sessionId: 'agy-1' })
      assert.equal(isAgySession('agy-1'), false)
    } finally {
      restore()
    }
  })

  // 5. Permissions, string id preservation, getSessionState pending replay, bypassPermissions & dontAsk
  await test('session/request_permission + resolvePermission + getSessionState pending replay + bypassPermissions/dontAsk', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-perm',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'default' },
      })

      // Allow with dontAskAgain -> allow_always
      await rpc('claude.sendMessage', { sessionId: 'agy-perm', prompt: 'TRIGGER_PERMISSION' })
      const permReq = await waitFor(
        () => events.find(e => e.name === 'claude:permission-request' && e.params.sessionId === 'agy-perm'),
        'permission-request',
      )
      assert.equal(permReq.params.data.toolUseId, 'call-perm-1')

      const stateDuringPerm = await rpc('claude.getSessionState', { sessionId: 'agy-perm' })
      assert.equal(stateDuringPerm.result.pendingPermission.toolUseId, 'call-perm-1')

      const resolved = await rpc('claude.resolvePermission', {
        sessionId: 'agy-perm',
        toolUseId: 'call-perm-1',
        result: { behavior: 'allow', dontAskAgain: true },
      })
      assert.equal(resolved.result, true)
      assert.ok(events.some(e => e.name === 'claude:permission-resolved' && e.params.toolUseId === 'call-perm-1'))

      await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-perm'),
        'perm turn-end',
      )
      const toolResult = events.find(e => e.name === 'claude:tool-result' && e.params.result?.id === 'call-perm-1')
      assert.equal(toolResult.params.result.status, 'completed')
      assert.ok(toolResult.params.result.result.includes('allow_always'))

      // Deny outcome in default mode -> error tool result
      events.length = 0
      await rpc('claude.setPermissionMode', { sessionId: 'agy-perm', mode: 'default' })
      await rpc('claude.sendMessage', { sessionId: 'agy-perm', prompt: 'TRIGGER_PERMISSION' })
      await waitFor(
        () => events.find(e => e.name === 'claude:permission-request' && e.params.sessionId === 'agy-perm'),
        'deny permission-request',
      )
      await rpc('claude.resolvePermission', {
        sessionId: 'agy-perm',
        toolUseId: 'call-perm-1',
        result: { behavior: 'deny', message: 'Nope' },
      })
      await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'deny turn-end')
      const deniedToolResult = events.find(e => e.name === 'claude:tool-result' && e.params.result?.id === 'call-perm-1')
      assert.equal(deniedToolResult.params.result.status, 'error')
      assert.equal(deniedToolResult.params.result.denied, true)

      // Switch to bypassPermissions -> auto-allows without claude:permission-request
      events.length = 0
      const modeRes = await rpc('claude.setPermissionMode', { sessionId: 'agy-perm', mode: 'bypassPermissions' })
      assert.equal(modeRes.result, true)
      assert.ok(events.some(e => e.name === 'claude:modeChange' && e.params.mode === 'bypassPermissions'))

      await rpc('claude.sendMessage', { sessionId: 'agy-perm', prompt: 'TRIGGER_PERMISSION' })
      await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'bypass turn-end')
      assert.equal(events.some(e => e.name === 'claude:permission-request'), false)
      assert.equal(events.find(e => e.name === 'claude:tool-result').params.result.status, 'completed')

      // Switch to dontAsk -> auto-denies without claude:permission-request
      events.length = 0
      await rpc('claude.setPermissionMode', { sessionId: 'agy-perm', mode: 'dontAsk' })
      await rpc('claude.sendMessage', { sessionId: 'agy-perm', prompt: 'TRIGGER_PERMISSION' })
      await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'dontAsk turn-end')
      assert.equal(events.some(e => e.name === 'claude:permission-request'), false)
      assert.equal(events.find(e => e.name === 'claude:tool-result').params.result.status, 'error')

      await rpc('claude.stopSession', { sessionId: 'agy-perm' })
    } finally {
      restore()
    }
  })

  // 6. setModel clamping + setEffort + unknown server request -32601
  await test('setModel clamps effort via configOptions, setEffort maps max->xhigh, unsupported server request gets -32601', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-cfg',
        options: { cwd: workDir, agentPreset: 'agy-agent', model: 'gemini-4-neon', effort: 'max' },
      })
      let meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-cfg' })).result
      assert.equal(meta.effort, 'xhigh')

      // Switch to gemini-3.8-flash -> configOptions drops xhigh -> clamps to high
      await rpc('claude.setModel', { sessionId: 'agy-cfg', model: 'gemini-3.8-flash' })
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-cfg' })).result
      assert.equal(meta.model, 'gemini-3.8-flash')
      assert.equal(meta.effort, 'high')

      // Switch to gemini-4-neon-medium -> splits model + thought_level: medium
      await rpc('claude.setModel', { sessionId: 'agy-cfg', model: 'gemini-4-neon-medium' })
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-cfg' })).result
      assert.equal(meta.model, 'gemini-4-neon')
      assert.equal(meta.effort, 'medium')

      // Unknown server request returns -32601 so turn completes cleanly
      await rpc('claude.sendMessage', { sessionId: 'agy-cfg', prompt: 'TRIGGER_UNKNOWN_SERVER_REQ' })
      const turnEnd = await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'unknown-req turn-end')
      assert.ok(turnEnd.params.payload.result.includes('unknown-req-code:-32601'))

      // askQuestion -> claude:ask-user -> resolveAskUser
      events.length = 0
      await rpc('claude.sendMessage', { sessionId: 'agy-cfg', prompt: 'TRIGGER_ASK_USER' })
      const askEv = await waitFor(() => events.find(e => e.name === 'claude:ask-user'), 'ask-user event')
      assert.equal(askEv.params.data.toolUseId, 'ask-1')
      await rpc('claude.resolveAskUser', { sessionId: 'agy-cfg', toolUseId: 'ask-1', answers: { q1: 'A' } })
      const askTurnEnd = await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'ask-user turn-end')
      assert.ok(askTurnEnd.params.payload.result.includes('ask-ans:A'))

      await rpc('claude.stopSession', { sessionId: 'agy-cfg' })
    } finally {
      restore()
    }
  })

  // 7. interruptTurn (session/cancel without id) + abortSession + crash error
  await test('interruptTurn sends session/cancel without id and keeps session alive; abortSession and crash emit clean turn-end', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      writeFileSync(stateFile, '[]')
      await rpc('claude.startSession', {
        sessionId: 'agy-int',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      await rpc('claude.sendMessage', { sessionId: 'agy-int', prompt: 'TRIGGER_SLOW' })
      await waitFor(() => events.some(e => e.name === 'claude:stream'), 'slow stream chunk')

      const intRes = await rpc('claude.interruptTurn', { sessionId: 'agy-int' })
      assert.equal(intRes.result.ok, true)

      const intTurnEnd = await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'interrupt turn-end')
      assert.equal(intTurnEnd.params.payload.reason, 'interrupted')

      const trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const cancelMsg = trace.find(t => t.type === 'rx' && t.method === 'session/cancel')
      assert.ok(cancelMsg)
      assert.equal(cancelMsg.hasId, false)

      // Session stays alive after interruptTurn
      events.length = 0
      await rpc('claude.sendMessage', { sessionId: 'agy-int', prompt: 'After interrupt' })
      const okTurnEnd = await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'post-interrupt turn-end')
      assert.equal(okTurnEnd.params.payload.reason, 'completed')

      // Test crash during turn surfaces stderr tail & error turn-end
      events.length = 0
      await rpc('claude.sendMessage', { sessionId: 'agy-int', prompt: 'TRIGGER_CRASH' })
      const errEv = await waitFor(() => events.find(e => e.name === 'claude:error'), 'crash error event')
      assert.ok(errEv.params.error.includes('fatal: mock agy acp crashed'))
      const errTurnEnd = await waitFor(() => events.find(e => e.name === 'claude:turn-end'), 'crash turn-end')
      assert.equal(errTurnEnd.params.payload.reason, 'error')

      await rpc('claude.stopSession', { sessionId: 'agy-int' })
    } finally {
      restore()
    }
  })

  // 8. listSessions, resumeSession (session/load history replay), stale resume, clientResume, reset/reload/rest/wake
  await test('listSessions filters by cwd, resumeSession buffers history without polluting stream, clientResume is non-destructive, reset/reload/rest/wake work', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      const listRes = await rpc('claude.listSessions', { cwd: workDir, agentKind: 'agy' })
      assert.equal(listRes.result.length, 1)
      assert.equal(listRes.result[0].sdkSessionId, 'list-match-1')

      // Stale resume
      const staleRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-stale',
        sdkSessionId: 'missing-session-id',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(staleRes.result.stale, true)
      assert.equal(isAgySession('agy-stale'), false)

      // Valid resume via session/load
      events.length = 0
      const resRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-res',
        sdkSessionId: 'hist-acp-1',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(resRes.result.ok, true)
      assert.equal(events.some(e => e.name === 'claude:stream'), false)
      assert.equal(events.some(e => e.name === 'claude:resume-loading' && e.params.loading === true), true)
      assert.equal(events.some(e => e.name === 'claude:resume-loading' && e.params.loading === false), true)
      const histEv = events.find(e => e.name === 'claude:history')
      assert.equal(histEv.params.items.length, 3)
      assert.equal(histEv.params.items[0].role, 'user')
      assert.equal(histEv.params.items[0].content, 'History user prompt')
      assert.equal(histEv.params.items[1].toolName, 'read_file')
      assert.equal(histEv.params.items[2].role, 'assistant')
      assert.equal(histEv.params.items[2].thinking, 'History thinking')
      assert.equal(histEv.params.items[2].content, 'History reply')

      // Non-destructive clientResume on live session
      events.length = 0
      const crRes = await rpc('claude.clientResume', {
        sessionId: 'agy-res',
        sdkSessionId: 'hist-acp-1',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(crRes.result.existed, true)
      assert.equal(events.some(e => e.name === 'claude:history'), true)

      // Rest & wake
      assert.equal((await rpc('claude.restSession', { sessionId: 'agy-res' })).result, true)
      assert.equal((await rpc('claude.isResting', { sessionId: 'agy-res' })).result, true)
      assert.equal((await rpc('claude.wakeSession', { sessionId: 'agy-res' })).result, true)
      assert.equal((await rpc('claude.isResting', { sessionId: 'agy-res' })).result, false)

      // Reload & reset & abort
      const reloadRes = await rpc('claude.reloadSession', { sessionId: 'agy-res' })
      assert.equal(reloadRes.result.ok, true)

      events.length = 0
      assert.equal((await rpc('claude.resetSession', { sessionId: 'agy-res' })).result, true)
      assert.ok(events.some(e => e.name === 'claude:session-reset' && e.params.sessionId === 'agy-res'))

      await rpc('claude.abortSession', { sessionId: 'agy-res' })
      await rpc('claude.stopSession', { sessionId: 'agy-res' })
    } finally {
      restore()
    }
  })

  // 9. Worktree integration
  await test('agy-agent-worktree creates and cleans up git worktree with claude:worktree-info', async () => {
    const repo = join(root, 'git-repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo })
    writeFileSync(join(repo, 'README.md'), '# test\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })

    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      const res = await rpc('claude.startSession', {
        sessionId: 'agy-wt',
        options: { cwd: repo, agentPreset: 'agy-agent-worktree', useWorktree: true },
      })
      assert.equal(res.result.ok, true)
      const wtEv = events.find(e => e.name === 'claude:worktree-info' && e.params.sessionId === 'agy-wt')
      assert.ok(wtEv?.params?.payload?.worktreePath)
      const wtStatus = await rpc('claude.getWorktreeStatus', { sessionId: 'agy-wt' })
      assert.equal(wtStatus.result.worktreePath, wtEv.params.payload.worktreePath)

      assert.equal((await rpc('claude.cleanupWorktree', { sessionId: 'agy-wt' })).result, true)
      assert.equal((await rpc('claude.getWorktreeStatus', { sessionId: 'agy-wt' })).result, null)
      await rpc('claude.stopSession', { sessionId: 'agy-wt' })
    } finally {
      restore()
    }
  })

  // 10. Non-regression for Claude & Codex
  await test('Claude and Codex routing remain unaffected', async () => {
    assert.equal(isAgyAgentPreset('claude-code'), false)
    assert.equal(isAgyAgentPreset('codex-agent'), false)
    assert.equal(isAgyAgentPreset('agy-agent'), true)
    assert.equal(isAgyAgentPreset('agy-agent-worktree'), true)

    const efforts = await rpc('claude.getSupportedEfforts', { sessionId: 'claude-1', agentPreset: 'claude-code' })
    assert.deepEqual(efforts.result, ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'])

    const noCwdRes = await rpc('claude.sendMessage', { sessionId: 'unstarted-claude', prompt: 'hi' })
    assert.ok(noCwdRes.error?.message?.includes('session has no cwd'))
    hostSessions.delete('unstarted-claude')
  })

  // 11. Regression: queued sendMessage + stopSession race & failed startSession cleanup
  await test('queued sendMessage + stopSession race settles cleanly and failed startSession leaves no orphan hostSessions record', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-race',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      const r1 = await rpc('claude.sendMessage', { sessionId: 'agy-race', prompt: 'TRIGGER_SLOW' })
      assert.equal(r1.result.ok, true)
      assert.equal(r1.result.accepted, true)
      await waitFor(() => events.some(e => e.name === 'claude:stream' && e.params.sessionId === 'agy-race'), 'race stream chunk')

      // Queue a second send behind the active slow turn, then immediately stopSession
      const queuedSendPromise = rpc('claude.sendMessage', { sessionId: 'agy-race', prompt: 'queued behind stop' })
      const stopRes = await rpc('claude.stopSession', { sessionId: 'agy-race' })
      assert.equal(stopRes.result.ok, true)
      assert.equal(stopRes.result.existed, true)

      const r2 = await queuedSendPromise
      assert.equal(r2.error, undefined, `queued send should not reject: ${JSON.stringify(r2.error)}`)
      assert.equal(r2.result?.ok, false)
      assert.ok(
        r2.result?.cancelled === true || r2.result?.error === 'session stopped',
        `unexpected queued result: ${JSON.stringify(r2.result)}`,
      )
      assert.equal(isAgySession('agy-race'), false)
      assert.equal(hostSessions.has('agy-race'), false)

      // Failed startSession (missing binary) leaves no orphan hostSessions record
      const failStart = await rpc('claude.startSession', {
        sessionId: 'agy-fail-bin',
        options: { cwd: workDir, agentPreset: 'agy-agent', agyPath: join(root, 'missing-agy-bin') },
      })
      assert.equal(failStart.result.ok, false)
      assert.equal(isAgySession('agy-fail-bin'), false)
      assert.equal(hostSessions.has('agy-fail-bin'), false)
      assert.equal((await rpc('claude.getSessionMeta', { sessionId: 'agy-fail-bin' })).result, null)
      assert.equal((await rpc('claude.getSessionState', { sessionId: 'agy-fail-bin' })).result, null)

      // Failed startSession (missing cwd throw) leaves no orphan hostSessions record
      const failNoCwd = await rpc('claude.startSession', {
        sessionId: 'agy-fail-nocwd',
        options: { agentPreset: 'agy-agent' },
      })
      assert.ok(failNoCwd.error?.message?.includes('missing cwd'))
      assert.equal(hostSessions.has('agy-fail-nocwd'), false)
    } finally {
      restore()
    }
  })

  // 12. Regression: rejected setModel / setEffort / setPermissionMode RPCs do not corrupt session state
  await test('rejected setModel, setEffort, and setPermissionMode RPCs leave session state and getSessionMeta unchanged', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-rollback',
        options: {
          cwd: workDir,
          agentPreset: 'agy-agent',
          model: 'gemini-4-neon',
          effort: 'high',
          permissionMode: 'default',
        },
      })

      let meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-rollback' })).result
      let state = (await rpc('claude.getSessionState', { sessionId: 'agy-rollback' })).result
      assert.equal(meta.model, 'gemini-4-neon')
      assert.equal(meta.effort, 'high')
      assert.equal(meta.permissionMode, 'default')
      assert.equal(state.model, 'gemini-4-neon')
      assert.equal(state.effort, 'high')
      assert.equal(state.permissionMode, 'default')

      // Rejected setModel
      events.length = 0
      const badModelRes = await rpc('claude.setModel', {
        sessionId: 'agy-rollback',
        model: 'nonexistent-model-xyz-999',
      })
      assert.ok(badModelRes.error?.message?.includes('Unknown model ID'))
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-rollback' })).result
      state = (await rpc('claude.getSessionState', { sessionId: 'agy-rollback' })).result
      assert.equal(meta.model, 'gemini-4-neon')
      assert.equal(state.model, 'gemini-4-neon')
      assert.equal(meta.effort, 'high')
      assert.equal(events.some(e => e.name === 'claude:status'), false)

      // Rejected setEffort
      events.length = 0
      writeFileSync(controlFile, JSON.stringify({ failSetEffort: true }))
      try {
        const badEffortRes = await rpc('claude.setEffort', {
          sessionId: 'agy-rollback',
          effort: 'low',
        })
        assert.ok(badEffortRes.error?.message?.includes('Invalid config option'))
      } finally {
        writeFileSync(controlFile, '{}')
      }
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-rollback' })).result
      state = (await rpc('claude.getSessionState', { sessionId: 'agy-rollback' })).result
      assert.equal(meta.effort, 'high')
      assert.equal(state.effort, 'high')
      assert.equal(events.some(e => e.name === 'claude:status'), false)

      // Rejected setPermissionMode
      events.length = 0
      writeFileSync(controlFile, JSON.stringify({ failSetMode: true }))
      try {
        const badModeRes = await rpc('claude.setPermissionMode', {
          sessionId: 'agy-rollback',
          mode: 'plan',
        })
        assert.ok(badModeRes.error?.message?.includes('Invalid mode'))
      } finally {
        writeFileSync(controlFile, '{}')
      }
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-rollback' })).result
      state = (await rpc('claude.getSessionState', { sessionId: 'agy-rollback' })).result
      assert.equal(meta.permissionMode, 'default')
      assert.equal(state.permissionMode, 'default')
      assert.equal(hostSessions.get('agy-rollback')?.permissionMode, 'default')
      assert.equal(events.some(e => e.name === 'claude:modeChange'), false)
      assert.equal(events.some(e => e.name === 'claude:status'), false)

      // Subsequent valid updates still succeed cleanly
      assert.equal((await rpc('claude.setPermissionMode', { sessionId: 'agy-rollback', mode: 'acceptEdits' })).result, true)
      assert.equal((await rpc('claude.setEffort', { sessionId: 'agy-rollback', effort: 'medium' })).result, true)
      assert.equal((await rpc('claude.setModel', { sessionId: 'agy-rollback', model: 'gemini-3.8-flash' })).result, true)
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-rollback' })).result
      assert.equal(meta.permissionMode, 'acceptEdits')
      assert.equal(meta.effort, 'medium')
      assert.equal(meta.model, 'gemini-3.8-flash')

      // Rejected setPermissionMode after a prior persisted change rolls back to 'acceptEdits'
      events.length = 0
      writeFileSync(controlFile, JSON.stringify({ failSetMode: true }))
      try {
        const badModeRes2 = await rpc('claude.setPermissionMode', {
          sessionId: 'agy-rollback',
          mode: 'plan',
        })
        assert.ok(badModeRes2.error?.message?.includes('Invalid mode'))
      } finally {
        writeFileSync(controlFile, '{}')
      }
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-rollback' })).result
      state = (await rpc('claude.getSessionState', { sessionId: 'agy-rollback' })).result
      assert.equal(meta.permissionMode, 'acceptEdits')
      assert.equal(state.permissionMode, 'acceptEdits')
      assert.equal(hostSessions.get('agy-rollback')?.permissionMode, 'acceptEdits')
      assert.equal(events.some(e => e.name === 'claude:modeChange'), false)
      assert.equal(events.some(e => e.name === 'claude:status'), false)

      await rpc('claude.stopSession', { sessionId: 'agy-rollback' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 13. Regression: reloadSession falls back to session/new when session/resume fails
  await test('reloadSession falls back to session/new when session/resume fails', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-reload-fb',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      await rpc('claude.setModel', { sessionId: 'agy-reload-fb', model: 'gemini-3.8-flash' })
      await rpc('claude.setEffort', { sessionId: 'agy-reload-fb', effort: 'medium' })
      await rpc('claude.setPermissionMode', { sessionId: 'agy-reload-fb', mode: 'acceptEdits' })
      const beforeMeta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-reload-fb' })).result
      assert.ok(beforeMeta.sdkSessionId)

      writeFileSync(stateFile, '[]')
      process.env.FAKE_AGY_FAIL_RESUME = '1'
      const reloadRes = await rpc('claude.reloadSession', { sessionId: 'agy-reload-fb' })
      delete process.env.FAKE_AGY_FAIL_RESUME

      assert.equal(reloadRes.error, undefined)
      assert.equal(reloadRes.result.ok, true)
      assert.ok(reloadRes.result.sdkSessionId)
      assert.notEqual(reloadRes.result.sdkSessionId, beforeMeta.sdkSessionId)
      const afterMeta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-reload-fb' })).result
      assert.equal(afterMeta.model, 'gemini-3.8-flash')
      assert.equal(afterMeta.effort, 'medium')
      assert.equal(afterMeta.permissionMode, 'acceptEdits')

      const trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      assert.ok(trace.some(t => t.type === 'rx' && t.method === 'session/resume'))
      assert.ok(trace.some(t => t.type === 'rx' && t.method === 'session/new'))

      events.length = 0
      const sendAfter = await rpc('claude.sendMessage', { sessionId: 'agy-reload-fb', prompt: 'After fallback reload' })
      assert.equal(sendAfter.result.ok, true)
      const turnEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-reload-fb'),
        'post-reload turn-end',
      )
      assert.equal(turnEnd.params.payload.reason, 'completed')

      await rpc('claude.stopSession', { sessionId: 'agy-reload-fb' })
    } finally {
      delete process.env.FAKE_AGY_FAIL_RESUME
      restore()
    }
  })

  // 14. Regression: wakeSession (direct & via restSession -> sendMessage, incl. fallback) and resetSession preserve custom model/effort/permissionMode
  await test('wakeSession and resetSession preserve custom model, effort, and permissionMode across respawn and session/new fallback', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-preserve',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal((await rpc('claude.setModel', { sessionId: 'agy-preserve', model: 'gemini-3.8-flash' })).result, true)
      assert.equal((await rpc('claude.setEffort', { sessionId: 'agy-preserve', effort: 'medium' })).result, true)
      assert.equal((await rpc('claude.setPermissionMode', { sessionId: 'agy-preserve', mode: 'acceptEdits' })).result, true)

      // Direct wakeSession after restSession with session/resume -> session/new fallback
      assert.equal((await rpc('claude.restSession', { sessionId: 'agy-preserve' })).result, true)
      writeFileSync(controlFile, JSON.stringify({ failResume: true }))
      assert.equal((await rpc('claude.wakeSession', { sessionId: 'agy-preserve' })).result, true)
      writeFileSync(controlFile, '{}')

      let meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-preserve' })).result
      let state = (await rpc('claude.getSessionState', { sessionId: 'agy-preserve' })).result
      assert.equal(meta.model, 'gemini-3.8-flash')
      assert.equal(meta.effort, 'medium')
      assert.equal(meta.permissionMode, 'acceptEdits')
      assert.equal(state.model, 'gemini-3.8-flash')
      assert.equal(state.effort, 'medium')
      assert.equal(state.permissionMode, 'acceptEdits')

      // restSession -> sendMessage auto-wake with session/resume -> session/new fallback
      assert.equal((await rpc('claude.restSession', { sessionId: 'agy-preserve' })).result, true)
      events.length = 0
      writeFileSync(controlFile, JSON.stringify({ failResume: true }))
      const sendWakeRes = await rpc('claude.sendMessage', { sessionId: 'agy-preserve', prompt: 'Wake via sendMessage' })
      writeFileSync(controlFile, '{}')
      assert.equal(sendWakeRes.result.ok, true)
      const wakeTurnEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-preserve'),
        'wake sendMessage turn-end',
      )
      assert.equal(wakeTurnEnd.params.payload.reason, 'completed')

      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-preserve' })).result
      assert.equal(meta.model, 'gemini-3.8-flash')
      assert.equal(meta.effort, 'medium')
      assert.equal(meta.permissionMode, 'acceptEdits')

      // resetSession preserves custom model/effort/permissionMode on respawned session/new
      assert.equal((await rpc('claude.resetSession', { sessionId: 'agy-preserve' })).result, true)
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-preserve' })).result
      state = (await rpc('claude.getSessionState', { sessionId: 'agy-preserve' })).result
      assert.equal(meta.model, 'gemini-3.8-flash')
      assert.equal(meta.effort, 'medium')
      assert.equal(meta.permissionMode, 'acceptEdits')
      assert.equal(state.model, 'gemini-3.8-flash')
      assert.equal(state.effort, 'medium')
      assert.equal(state.permissionMode, 'acceptEdits')

      await rpc('claude.stopSession', { sessionId: 'agy-preserve' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 15. Regression: stopSession racing mid-wakeAgySession / mid-sendMessage leaves zero orphaned ACP processes
  await test('stopSession racing mid-wakeAgySession and mid-reloadAgySession spawns no fallback child process and cleans up session', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    const isPidAlive = (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    try {
      // 15a: stopSession mid-wakeSession
      await rpc('claude.startSession', {
        sessionId: 'agy-wake-stop',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal((await rpc('claude.restSession', { sessionId: 'agy-wake-stop' })).result, true)

      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, JSON.stringify({ hangResume: true }))
      const wakePromise = rpc('claude.wakeSession', { sessionId: 'agy-wake-stop' })
      await waitFor(() => {
        try {
          const t = JSON.parse(readFileSync(stateFile, 'utf8'))
          return t.some(e => e.type === 'rx' && e.method === 'session/resume')
        } catch {
          return false
        }
      }, 'wake session/resume rx')

      const stopRes = await rpc('claude.stopSession', { sessionId: 'agy-wake-stop' })
      assert.equal(stopRes.result.ok, true)
      assert.equal(stopRes.result.existed, true)

      const wakeRes = await wakePromise
      assert.equal(wakeRes.error, undefined)
      assert.equal(wakeRes.result, false)
      assert.equal(isAgySession('agy-wake-stop'), false)
      assert.equal(hostSessions.has('agy-wake-stop'), false)

      const trace1 = JSON.parse(readFileSync(stateFile, 'utf8'))
      const spawns1 = trace1.filter(e => e.type === 'spawn')
      assert.equal(spawns1.length, 1, `expected exactly 1 spawn during stopped wake, got ${spawns1.length}`)
      assert.equal(trace1.some(e => e.type === 'rx' && e.method === 'session/new'), false)
      assert.equal(isPidAlive(spawns1[0].pid), false)

      // 15b: stopSession mid-sendMessage wake
      writeFileSync(controlFile, '{}')
      await rpc('claude.startSession', {
        sessionId: 'agy-send-wake-stop',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal((await rpc('claude.restSession', { sessionId: 'agy-send-wake-stop' })).result, true)

      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, JSON.stringify({ hangResume: true }))
      const sendPromise = rpc('claude.sendMessage', { sessionId: 'agy-send-wake-stop', prompt: 'Should stop mid wake' })
      await waitFor(() => {
        try {
          const t = JSON.parse(readFileSync(stateFile, 'utf8'))
          return t.some(e => e.type === 'rx' && e.method === 'session/resume')
        } catch {
          return false
        }
      }, 'sendMessage wake session/resume rx')

      const stopSendRes = await rpc('claude.stopSession', { sessionId: 'agy-send-wake-stop' })
      assert.equal(stopSendRes.result.ok, true)
      const sendRes = await sendPromise
      assert.equal(sendRes.error, undefined)
      assert.equal(sendRes.result.ok, false)
      assert.equal(sendRes.result.error, 'session stopped')
      assert.equal(isAgySession('agy-send-wake-stop'), false)
      assert.equal(hostSessions.has('agy-send-wake-stop'), false)

      const trace2 = JSON.parse(readFileSync(stateFile, 'utf8'))
      const spawns2 = trace2.filter(e => e.type === 'spawn')
      assert.equal(spawns2.length, 1)
      assert.equal(isPidAlive(spawns2[0].pid), false)

      // 15c: stopSession mid-reloadSession
      writeFileSync(controlFile, '{}')
      await rpc('claude.startSession', {
        sessionId: 'agy-reload-stop',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, JSON.stringify({ hangResume: true }))
      const reloadPromise = rpc('claude.reloadSession', { sessionId: 'agy-reload-stop' })
      await waitFor(() => {
        try {
          const t = JSON.parse(readFileSync(stateFile, 'utf8'))
          return t.some(e => e.type === 'rx' && e.method === 'session/resume')
        } catch {
          return false
        }
      }, 'reload session/resume rx')

      const stopReloadRes = await rpc('claude.stopSession', { sessionId: 'agy-reload-stop' })
      assert.equal(stopReloadRes.result.ok, true)
      const reloadRes = await reloadPromise
      assert.equal(reloadRes.error, undefined)
      assert.equal(reloadRes.result.ok, false)
      assert.equal(reloadRes.result.error, 'session stopped')
      assert.equal(isAgySession('agy-reload-stop'), false)
      assert.equal(hostSessions.has('agy-reload-stop'), false)

      const trace3 = JSON.parse(readFileSync(stateFile, 'utf8'))
      const spawns3 = trace3.filter(e => e.type === 'spawn')
      assert.equal(spawns3.length, 1)
      assert.equal(isPidAlive(spawns3[0].pid), false)
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 16. Regression: interruptTurn and abortSession cancel ALL (>=2) queued sendMessage calls
  await test('interruptTurn and abortSession cancel all queued sendMessage calls behind an active turn without reaching ACP', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      await rpc('claude.startSession', {
        sessionId: 'agy-multi-q',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })

      // 16a: interruptTurn with 3 queued sends
      writeFileSync(stateFile, '[]')
      events.length = 0
      const active1 = await rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'TRIGGER_SLOW int' })
      assert.equal(active1.result.ok, true)
      await waitFor(() => events.some(e => e.name === 'claude:stream' && e.params.sessionId === 'agy-multi-q'), 'int slow stream')

      const iq1 = rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'QUEUED_INT_1' })
      const iq2 = rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'QUEUED_INT_2' })
      const iq3 = rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'QUEUED_INT_3' })

      const intRes = await rpc('claude.interruptTurn', { sessionId: 'agy-multi-q' })
      assert.equal(intRes.result.ok, true)

      const [r1, r2, r3] = await Promise.all([iq1, iq2, iq3])
      for (const r of [r1, r2, r3]) {
        assert.equal(r.error, undefined)
        assert.deepEqual(r.result, { ok: false, cancelled: true })
      }

      const traceInt = JSON.parse(readFileSync(stateFile, 'utf8'))
      const promptsInt = traceInt
        .filter(e => e.type === 'rx' && e.method === 'session/prompt')
        .map(e => e.params?.prompt?.find(b => b.type === 'text')?.text)
      assert.deepEqual(promptsInt, ['TRIGGER_SLOW int'])

      // Subsequent send still works cleanly after interrupt
      events.length = 0
      const afterInt = await rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'AFTER_INTERRUPT' })
      assert.equal(afterInt.result.ok, true)
      const afterIntEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-multi-q'),
        'after-interrupt turn-end',
      )
      assert.equal(afterIntEnd.params.payload.reason, 'completed')

      // 16b: abortSession with 3 queued sends
      writeFileSync(stateFile, '[]')
      events.length = 0
      const active2 = await rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'TRIGGER_SLOW abort' })
      assert.equal(active2.result.ok, true)
      await waitFor(() => events.some(e => e.name === 'claude:stream' && e.params.sessionId === 'agy-multi-q'), 'abort slow stream')

      const aq1 = rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'QUEUED_ABORT_1' })
      const aq2 = rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'QUEUED_ABORT_2' })
      const aq3 = rpc('claude.sendMessage', { sessionId: 'agy-multi-q', prompt: 'QUEUED_ABORT_3' })

      const abortRes = await rpc('claude.abortSession', { sessionId: 'agy-multi-q' })
      assert.equal(abortRes.result.ok, true)

      const [ar1, ar2, ar3] = await Promise.all([aq1, aq2, aq3])
      for (const r of [ar1, ar2, ar3]) {
        assert.equal(r.error, undefined)
        assert.deepEqual(r.result, { ok: false, cancelled: true })
      }

      const traceAbort = JSON.parse(readFileSync(stateFile, 'utf8'))
      const promptsAbort = traceAbort
        .filter(e => e.type === 'rx' && e.method === 'session/prompt')
        .map(e => e.params?.prompt?.find(b => b.type === 'text')?.text)
      assert.deepEqual(promptsAbort, ['TRIGGER_SLOW abort'])
      assert.equal(traceAbort.filter(e => e.type === 'spawn').length, 0)

      await rpc('claude.stopSession', { sessionId: 'agy-multi-q' })
    } finally {
      restore()
    }
  })

  // 17. Regression: resumeSession stale/failure on previously live agy session cleans up hostSessions
  await test('resumeSession stale or failing on a previously live agy session leaves no dangling hostSessions marker', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      // Stale resume on previously live session
      await rpc('claude.startSession', {
        sessionId: 'agy-live-stale',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(isAgySession('agy-live-stale'), true)
      assert.equal(hostSessions.has('agy-live-stale'), true)

      const staleRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-live-stale',
        sdkSessionId: 'missing-session-id',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(staleRes.result.stale, true)
      assert.equal(isAgySession('agy-live-stale'), false)
      assert.equal(hostSessions.has('agy-live-stale'), false)

      // Error resume on previously live session
      await rpc('claude.startSession', {
        sessionId: 'agy-live-err',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(isAgySession('agy-live-err'), true)
      assert.equal(hostSessions.has('agy-live-err'), true)

      writeFileSync(controlFile, JSON.stringify({ failLoad: true }))
      const errRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-live-err',
        sdkSessionId: 'corrupt-session-id',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      writeFileSync(controlFile, '{}')
      assert.ok(errRes.error?.message?.includes('Failed to resume agy session'))
      assert.equal(isAgySession('agy-live-err'), false)
      assert.equal(hostSessions.has('agy-live-err'), false)
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 18. Regression: resetSession rejects concurrent sendMessage cleanly (no orphaned PID) and cancels pre-reset queued sends
  await test('resetSession guards concurrent sendMessage without leaking ACP child PID and cancels pre-reset queued sends', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    const isPidAlive = (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    try {
      // 18a: concurrent claude.sendMessage while resetSession is awaiting oldClient.close()
      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, '{}')
      await rpc('claude.startSession', {
        sessionId: 'agy-reset-race',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      const startTrace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const initialPid = startTrace.find(e => e.type === 'spawn')?.pid
      assert.ok(initialPid)

      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, JSON.stringify({ delayCloseMs: 250 }))
      const resetPromise = rpc('claude.resetSession', { sessionId: 'agy-reset-race' })
      await waitFor(() => {
        try {
          const t = JSON.parse(readFileSync(stateFile, 'utf8'))
          return t.some(e => e.type === 'rx' && e.method === 'session/close')
        } catch {
          return false
        }
      }, 'reset session/close rx')

      const concurrentSend = await rpc('claude.sendMessage', { sessionId: 'agy-reset-race', prompt: 'DURING_RESET' })
      assert.ok(concurrentSend.error?.message?.includes('reloading'), `expected reloading error, got ${JSON.stringify(concurrentSend)}`)

      const resetRes = await resetPromise
      assert.equal(resetRes.error, undefined)
      assert.equal(resetRes.result, true)

      const resetTrace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const spawnsDuringReset = resetTrace.filter(e => e.type === 'spawn')
      assert.equal(spawnsDuringReset.length, 1, `expected exactly 1 respawned child, got ${spawnsDuringReset.length}`)
      assert.equal(resetTrace.some(e => e.type === 'rx' && e.method === 'session/prompt'), false)

      await rpc('claude.stopSession', { sessionId: 'agy-reset-race' })
      assert.equal(isPidAlive(initialPid), false)
      assert.equal(isPidAlive(spawnsDuringReset[0].pid), false)

      // 18b: pre-reset queued sendMessage calls behind an active turn settle cancelled and never run after reset
      writeFileSync(controlFile, '{}')
      writeFileSync(stateFile, '[]')
      events.length = 0
      await rpc('claude.startSession', {
        sessionId: 'agy-reset-queue',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      const slowRes = await rpc('claude.sendMessage', { sessionId: 'agy-reset-queue', prompt: 'TRIGGER_SLOW resetq' })
      assert.equal(slowRes.result.ok, true)
      await waitFor(() => events.some(e => e.name === 'claude:stream' && e.params.sessionId === 'agy-reset-queue'), 'resetq slow stream')

      const rq1 = rpc('claude.sendMessage', { sessionId: 'agy-reset-queue', prompt: 'PRE_RESET_Q1' })
      const rq2 = rpc('claude.sendMessage', { sessionId: 'agy-reset-queue', prompt: 'PRE_RESET_Q2' })
      const rq3 = rpc('claude.sendMessage', { sessionId: 'agy-reset-queue', prompt: 'PRE_RESET_Q3' })

      const resetQRes = await rpc('claude.resetSession', { sessionId: 'agy-reset-queue' })
      assert.equal(resetQRes.error, undefined)
      assert.equal(resetQRes.result, true)

      const [qr1, qr2, qr3] = await Promise.all([rq1, rq2, rq3])
      for (const r of [qr1, qr2, qr3]) {
        assert.equal(r.error, undefined)
        assert.deepEqual(r.result, { ok: false, cancelled: true })
      }

      // Give microtasks/event loop a moment to ensure no pre-reset prompt executes on the new session
      await new Promise(r => setTimeout(r, 50))
      const queueTrace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const promptsSent = queueTrace
        .filter(e => e.type === 'rx' && e.method === 'session/prompt')
        .map(e => e.params?.prompt?.find(b => b.type === 'text')?.text)
      assert.deepEqual(promptsSent, ['TRIGGER_SLOW resetq'])

      // Post-reset send works normally
      events.length = 0
      const postReset = await rpc('claude.sendMessage', { sessionId: 'agy-reset-queue', prompt: 'POST_RESET_OK' })
      assert.equal(postReset.result.ok, true)
      const postEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-reset-queue'),
        'post-reset turn-end',
      )
      assert.equal(postEnd.params.payload.reason, 'completed')

      await rpc('claude.stopSession', { sessionId: 'agy-reset-queue' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 19. Regression: stopSession racing mid-applyInitialSessionSettings (session/set_config_option model)
  await test('stopSession mid-applyInitialSessionSettings in wakeSession and reloadSession returns cleanly without TypeError', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    const isPidAlive = (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    try {
      // 19a: wakeSession
      writeFileSync(controlFile, '{}')
      await rpc('claude.startSession', {
        sessionId: 'agy-stop-init-wake',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal((await rpc('claude.setModel', { sessionId: 'agy-stop-init-wake', model: 'gemini-3.8-flash' })).result, true)
      assert.equal((await rpc('claude.setEffort', { sessionId: 'agy-stop-init-wake', effort: 'medium' })).result, true)
      assert.equal((await rpc('claude.setPermissionMode', { sessionId: 'agy-stop-init-wake', mode: 'acceptEdits' })).result, true)
      assert.equal((await rpc('claude.restSession', { sessionId: 'agy-stop-init-wake' })).result, true)

      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, JSON.stringify({ hangSetModel: true }))
      const wakePromise = rpc('claude.wakeSession', { sessionId: 'agy-stop-init-wake' })
      await waitFor(() => {
        try {
          const t = JSON.parse(readFileSync(stateFile, 'utf8'))
          return t.some(e => e.type === 'rx' && e.method === 'session/set_config_option' && e.params?.configId === 'model')
        } catch {
          return false
        }
      }, 'wake applyInitialSessionSettings model rx')

      const stopWake = await rpc('claude.stopSession', { sessionId: 'agy-stop-init-wake' })
      assert.equal(stopWake.result.ok, true)
      const wakeRes = await wakePromise
      assert.equal(wakeRes.error, undefined)
      assert.equal(wakeRes.result, false)
      assert.equal(isAgySession('agy-stop-init-wake'), false)
      assert.equal(hostSessions.has('agy-stop-init-wake'), false)
      const wakeTrace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const wakeSpawns = wakeTrace.filter(e => e.type === 'spawn')
      assert.equal(wakeSpawns.length, 1)
      assert.equal(isPidAlive(wakeSpawns[0].pid), false)

      // 19b: reloadSession
      writeFileSync(controlFile, '{}')
      await rpc('claude.startSession', {
        sessionId: 'agy-stop-init-reload',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal((await rpc('claude.setModel', { sessionId: 'agy-stop-init-reload', model: 'gemini-3.8-flash' })).result, true)
      assert.equal((await rpc('claude.setEffort', { sessionId: 'agy-stop-init-reload', effort: 'medium' })).result, true)
      assert.equal((await rpc('claude.setPermissionMode', { sessionId: 'agy-stop-init-reload', mode: 'acceptEdits' })).result, true)

      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, JSON.stringify({ hangSetModel: true }))
      const reloadPromise = rpc('claude.reloadSession', { sessionId: 'agy-stop-init-reload' })
      await waitFor(() => {
        try {
          const t = JSON.parse(readFileSync(stateFile, 'utf8'))
          return t.some(e => e.type === 'rx' && e.method === 'session/set_config_option' && e.params?.configId === 'model')
        } catch {
          return false
        }
      }, 'reload applyInitialSessionSettings model rx')

      const stopReload = await rpc('claude.stopSession', { sessionId: 'agy-stop-init-reload' })
      assert.equal(stopReload.result.ok, true)
      const reloadRes = await reloadPromise
      assert.equal(reloadRes.error, undefined)
      assert.deepEqual(reloadRes.result, { ok: false, error: 'session stopped' })
      assert.equal(isAgySession('agy-stop-init-reload'), false)
      assert.equal(hostSessions.has('agy-stop-init-reload'), false)
      const reloadTrace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const reloadSpawns = reloadTrace.filter(e => e.type === 'spawn')
      assert.equal(reloadSpawns.length, 1)
      assert.equal(isPidAlive(reloadSpawns[0].pid), false)
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 20. Regression: gpt-oss-120b-medium & discovered suffixed model IDs preserved in setModel
  await test('setModel preserves gpt-oss-120b-medium and discovered suffixed model IDs without stripping suffix', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      writeFileSync(controlFile, JSON.stringify({ extraModels: ['discovered-model-high'] }))
      writeFileSync(stateFile, '[]')
      await rpc('claude.startSession', {
        sessionId: 'agy-gpt-oss',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })

      const modelsRes = await rpc('claude.getSupportedModels', { sessionId: 'agy-gpt-oss', agentPreset: 'agy-agent' })
      assert.ok(modelsRes.result.some(m => m.value === 'gpt-oss-120b-medium'))
      assert.ok(modelsRes.result.some(m => m.value === 'discovered-model-high'))

      // Setting gpt-oss-120b-medium passes it verbatim to ACP and succeeds
      const setExact = await rpc('claude.setModel', { sessionId: 'agy-gpt-oss', model: 'gpt-oss-120b-medium' })
      assert.equal(setExact.error, undefined)
      assert.equal(setExact.result, true)
      let meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-gpt-oss' })).result
      assert.equal(meta.model, 'gpt-oss-120b-medium')

      // Combined effort suffix on top of gpt-oss-120b-medium still splits cleanly
      const setCombo = await rpc('claude.setModel', { sessionId: 'agy-gpt-oss', model: 'gpt-oss-120b-medium-low' })
      assert.equal(setCombo.error, undefined)
      assert.equal(setCombo.result, true)
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-gpt-oss' })).result
      assert.equal(meta.model, 'gpt-oss-120b-medium')
      assert.equal(meta.effort, 'low')

      // Legacy gpt-oss-120b falls back to gpt-oss-120b-medium
      const setLegacy = await rpc('claude.setModel', { sessionId: 'agy-gpt-oss', model: 'gpt-oss-120b' })
      assert.equal(setLegacy.error, undefined)
      assert.equal(setLegacy.result, true)
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-gpt-oss' })).result
      assert.equal(meta.model, 'gpt-oss-120b-medium')

      // Discovered model whose base ID ends with -high is preserved verbatim
      const setDiscovered = await rpc('claude.setModel', { sessionId: 'agy-gpt-oss', model: 'discovered-model-high' })
      assert.equal(setDiscovered.error, undefined)
      assert.equal(setDiscovered.result, true)
      meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-gpt-oss' })).result
      assert.equal(meta.model, 'discovered-model-high')

      const trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const modelValues = trace
        .filter(e => e.type === 'rx' && e.method === 'session/set_config_option' && e.params?.configId === 'model')
        .map(e => e.params.value)
      assert.deepEqual(modelValues, ['gpt-oss-120b-medium', 'gpt-oss-120b-medium', 'gpt-oss-120b-medium', 'discovered-model-high'])

      await rpc('claude.stopSession', { sessionId: 'agy-gpt-oss' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 21. Regression: restSession while blocked on permission-request emits no claude:error
  await test('restSession while blocked on permission-request settles turn cleanly without claude:error', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      writeFileSync(controlFile, JSON.stringify({ ignoreCancel: true, ignoreCancelOnPerm: true }))
      await rpc('claude.startSession', {
        sessionId: 'agy-rest-perm',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'default' },
      })

      events.length = 0
      const sendRes = await rpc('claude.sendMessage', { sessionId: 'agy-rest-perm', prompt: 'TRIGGER_PERMISSION' })
      assert.equal(sendRes.result.ok, true)
      await waitFor(
        () => events.find(e => e.name === 'claude:permission-request' && e.params.sessionId === 'agy-rest-perm'),
        'rest-perm permission-request',
      )

      const restRes = await rpc('claude.restSession', { sessionId: 'agy-rest-perm' })
      assert.equal(restRes.error, undefined)
      assert.equal(restRes.result, true)

      // Allow event loop ticks so any pending rpcPromise rejection from oldClient.close() settles
      await new Promise(r => setTimeout(r, 50))

      const errors = events.filter(e => e.name === 'claude:error' && e.params.sessionId === 'agy-rest-perm')
      assert.deepEqual(errors, [], `unexpected claude:error on restSession: ${JSON.stringify(errors)}`)

      const turnEnds = events.filter(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-rest-perm')
      assert.equal(turnEnds.length, 1)
      assert.equal(turnEnds[0].params.payload.reason, 'aborted')

      assert.ok(events.some(e => e.name === 'claude:permission-resolved' && e.params.toolUseId === 'call-perm-1'))
      assert.equal((await rpc('claude.isResting', { sessionId: 'agy-rest-perm' })).result, true)
      const state = (await rpc('claude.getSessionState', { sessionId: 'agy-rest-perm' })).result
      assert.equal(state.pendingPermission, null)
      assert.equal(state.meta.isStreaming, false)

      // Session can wake and complete another turn cleanly
      writeFileSync(controlFile, '{}')
      events.length = 0
      assert.equal((await rpc('claude.wakeSession', { sessionId: 'agy-rest-perm' })).result, true)
      const postWake = await rpc('claude.sendMessage', { sessionId: 'agy-rest-perm', prompt: 'After rest-perm' })
      assert.equal(postWake.result.ok, true)
      const postEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-rest-perm'),
        'post-rest-perm turn-end',
      )
      assert.equal(postEnd.params.payload.reason, 'completed')

      await rpc('claude.stopSession', { sessionId: 'agy-rest-perm' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 22. Regression: interruptTurn while blocked on permission-request when ACP returns stopReason end_turn
  await test('interruptTurn while blocked on permission-request emits interrupted even when ACP returns end_turn', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      writeFileSync(controlFile, JSON.stringify({ permCancelReturnsEndTurn: true }))
      await rpc('claude.startSession', {
        sessionId: 'agy-int-perm',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'default' },
      })

      events.length = 0
      const sendRes = await rpc('claude.sendMessage', { sessionId: 'agy-int-perm', prompt: 'TRIGGER_PERMISSION' })
      assert.equal(sendRes.result.ok, true)
      await waitFor(
        () => events.find(e => e.name === 'claude:permission-request' && e.params.sessionId === 'agy-int-perm'),
        'int-perm permission-request',
      )

      const intRes = await rpc('claude.interruptTurn', { sessionId: 'agy-int-perm' })
      assert.equal(intRes.error, undefined)
      assert.equal(intRes.result.ok, true)

      const turnEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-int-perm'),
        'int-perm turn-end',
      )
      assert.equal(turnEnd.params.payload.reason, 'interrupted')
      assert.equal(events.some(e => e.name === 'claude:result' && e.params.sessionId === 'agy-int-perm'), false)
      assert.ok(events.some(e => e.name === 'claude:permission-resolved' && e.params.toolUseId === 'call-perm-1'))

      // Flag must not leak into subsequent turn
      writeFileSync(controlFile, '{}')
      events.length = 0
      const nextRes = await rpc('claude.sendMessage', { sessionId: 'agy-int-perm', prompt: 'Normal after perm interrupt' })
      assert.equal(nextRes.result.ok, true)
      const nextEnd = await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-int-perm'),
        'post-int-perm turn-end',
      )
      assert.equal(nextEnd.params.payload.reason, 'completed')

      await rpc('claude.stopSession', { sessionId: 'agy-int-perm' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 23. Fixed-effort models: agy omits thought_level, so effort must not be offered or sent.
  await test('fixed-effort model clears supported efforts, rejects setEffort without ACP call, and recovers on switch back', async () => {
    const restore = __setSendEventForTests(() => {})
    try {
      writeFileSync(controlFile, JSON.stringify({ fixedEffortModels: ['gpt-oss-120b-medium'] }))
      writeFileSync(stateFile, '[]')
      await rpc('claude.startSession', {
        sessionId: 'agy-fixed-effort',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      let efforts = (await rpc('claude.getSupportedEfforts', { sessionId: 'agy-fixed-effort', agentPreset: 'agy-agent' })).result
      assert.deepEqual(efforts, ['low', 'medium', 'high', 'xhigh'])

      await rpc('claude.setModel', { sessionId: 'agy-fixed-effort', model: 'gemini-3.8-flash' })
      efforts = (await rpc('claude.getSupportedEfforts', { sessionId: 'agy-fixed-effort', agentPreset: 'agy-agent' })).result
      assert.deepEqual(efforts, ['low', 'medium', 'high'])

      const setFixed = await rpc('claude.setModel', { sessionId: 'agy-fixed-effort', model: 'gpt-oss-120b-medium' })
      assert.equal(setFixed.result, true)
      efforts = (await rpc('claude.getSupportedEfforts', { sessionId: 'agy-fixed-effort', agentPreset: 'agy-agent' })).result
      assert.deepEqual(efforts, [])

      writeFileSync(stateFile, '[]')
      const effortRes = await rpc('claude.setEffort', { sessionId: 'agy-fixed-effort', effort: 'high' })
      assert.equal(effortRes.error, undefined)
      assert.equal(effortRes.result, false)
      // Effort suffix on a fixed-effort model is ignored instead of sent to agy.
      const comboRes = await rpc('claude.setModel', { sessionId: 'agy-fixed-effort', model: 'gpt-oss-120b-medium-low' })
      assert.equal(comboRes.result, true)
      let trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      assert.equal(
        trace.some(e => e.type === 'rx' && e.method === 'session/set_config_option' && e.params?.configId === 'thought_level'),
        false,
      )

      await rpc('claude.setModel', { sessionId: 'agy-fixed-effort', model: 'gemini-4-neon' })
      efforts = (await rpc('claude.getSupportedEfforts', { sessionId: 'agy-fixed-effort', agentPreset: 'agy-agent' })).result
      assert.deepEqual(efforts, ['low', 'medium', 'high', 'xhigh'])
      const effortOk = await rpc('claude.setEffort', { sessionId: 'agy-fixed-effort', effort: 'xhigh' })
      assert.equal(effortOk.result, true)
      trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      assert.ok(trace.some(e => e.type === 'rx' && e.method === 'session/set_config_option' && e.params?.configId === 'thought_level' && e.params?.value === 'xhigh'))

      await rpc('claude.stopSession', { sessionId: 'agy-fixed-effort' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 24. listSessions resolves symlinked cwd (macOS /var -> /private/var) against agy's literal matching.
  await test('listSessions finds sessions stored under the realpath when queried through a symlinked cwd', async () => {
    if (process.platform === 'win32') return
    const { realpathSync, symlinkSync } = await import('node:fs')
    const realDir = join(root, 'real-cwd')
    const linkDir = join(root, 'link-cwd')
    mkdirSync(realDir, { recursive: true })
    symlinkSync(realDir, linkDir)
    const storedCwd = realpathSync(realDir)
    try {
      writeFileSync(controlFile, JSON.stringify({ listStoredCwd: storedCwd }))
      const viaLink = await rpc('claude.listSessions', { cwd: linkDir, agentKind: 'agy' })
      assert.deepEqual(viaLink.result.map(s => s.sdkSessionId), ['list-real-path'])
      const viaReal = await rpc('claude.listSessions', { cwd: storedCwd, agentKind: 'agy' })
      assert.deepEqual(viaReal.result.map(s => s.sdkSessionId), ['list-real-path'])
      const unrelated = await rpc('claude.listSessions', { cwd: workDir, agentKind: 'agy' })
      assert.deepEqual(unrelated.result, [])
    } finally {
      writeFileSync(controlFile, '{}')
    }
  })

  // 25. Default permissionMode is bypassPermissions (ACP auto + auto-approve), explicit plan/default preserved
  await test('startSession defaults permissionMode to bypassPermissions (ACP auto + auto-approve) and preserves explicit plan/default', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      // 25a: Omitted permissionMode -> bypassPermissions, ACP set_mode 'auto', auto-approves permission requests
      writeFileSync(stateFile, '[]')
      writeFileSync(controlFile, '{}')
      const startRes = await rpc('claude.startSession', {
        sessionId: 'agy-default-bypass',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(startRes.result.ok, true)

      const statusEv = events.find(e => e.name === 'claude:status' && e.params.sessionId === 'agy-default-bypass')
      assert.equal(statusEv?.params?.meta?.permissionMode, 'bypassPermissions')

      const meta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-default-bypass' })).result
      const state = (await rpc('claude.getSessionState', { sessionId: 'agy-default-bypass' })).result
      assert.equal(meta.permissionMode, 'bypassPermissions')
      assert.equal(state.permissionMode, 'bypassPermissions')

      const trace = JSON.parse(readFileSync(stateFile, 'utf8'))
      const spawnEntry = trace.find(t => t.type === 'spawn')
      assert.ok(spawnEntry)
      assert.equal(spawnEntry.args.includes('--dangerously-skip-permissions'), false)
      assert.ok(
        trace.some(t => t.type === 'rx' && t.method === 'session/set_mode' && t.params?.modeId === 'auto'),
        'expected ACP session/set_mode with modeId=auto for default bypassPermissions',
      )

      events.length = 0
      await rpc('claude.sendMessage', { sessionId: 'agy-default-bypass', prompt: 'TRIGGER_PERMISSION' })
      await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-default-bypass'),
        'default bypass turn-end',
      )
      assert.equal(events.some(e => e.name === 'claude:permission-request'), false)
      const toolResult = events.find(e => e.name === 'claude:tool-result' && e.params.result?.id === 'call-perm-1')
      assert.equal(toolResult?.params?.result?.status, 'completed')
      await rpc('claude.stopSession', { sessionId: 'agy-default-bypass' })

      // 25b: Explicit permissionMode: 'plan' is preserved and maps to ACP 'plan'
      writeFileSync(stateFile, '[]')
      events.length = 0
      await rpc('claude.startSession', {
        sessionId: 'agy-explicit-plan',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'plan' },
      })
      const planMeta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-explicit-plan' })).result
      assert.equal(planMeta.permissionMode, 'plan')
      const planTrace = JSON.parse(readFileSync(stateFile, 'utf8'))
      assert.ok(
        planTrace.some(t => t.type === 'rx' && t.method === 'session/set_mode' && t.params?.modeId === 'plan'),
        'expected ACP session/set_mode with modeId=plan for explicit plan mode',
      )
      await rpc('claude.stopSession', { sessionId: 'agy-explicit-plan' })

      // 25c: Explicit permissionMode: 'default' is preserved and prompts for permission
      events.length = 0
      await rpc('claude.startSession', {
        sessionId: 'agy-explicit-default',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'default' },
      })
      const defaultMeta = (await rpc('claude.getSessionMeta', { sessionId: 'agy-explicit-default' })).result
      assert.equal(defaultMeta.permissionMode, 'default')
      await rpc('claude.sendMessage', { sessionId: 'agy-explicit-default', prompt: 'TRIGGER_PERMISSION' })
      const permReq = await waitFor(
        () => events.find(e => e.name === 'claude:permission-request' && e.params.sessionId === 'agy-explicit-default'),
        'explicit default permission-request',
      )
      assert.equal(permReq.params.data.toolUseId, 'call-perm-1')
      await rpc('claude.resolvePermission', {
        sessionId: 'agy-explicit-default',
        toolUseId: 'call-perm-1',
        result: { behavior: 'allow' },
      })
      await waitFor(
        () => events.find(e => e.name === 'claude:turn-end' && e.params.sessionId === 'agy-explicit-default'),
        'explicit default turn-end',
      )
      await rpc('claude.stopSession', { sessionId: 'agy-explicit-default' })
    } finally {
      writeFileSync(controlFile, '{}')
      restore()
    }
  })

  // 26. Stale resumeSession preserves resolved permissionMode (plan / default) and defaults to bypassPermissions when unset
  await test('resumeSession stale error emits claude:status preserving explicit plan/default permissionMode and falling back to bypassPermissions when unset', async () => {
    const events = []
    const restore = __setSendEventForTests((name, params) => events.push({ name, params }))
    try {
      // Stale resume with explicit 'plan'
      events.length = 0
      const planRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-stale-plan',
        sdkSessionId: 'missing-session-id',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'plan' },
      })
      assert.equal(planRes.result.stale, true)
      const planStatus = events.find(e => e.name === 'claude:status' && e.params.sessionId === 'agy-stale-plan')
      assert.ok(planStatus, 'expected claude:status on stale plan resume')
      assert.equal(planStatus.params.meta.sdkSessionId, null)
      assert.equal(planStatus.params.meta.permissionMode, 'plan')

      // Stale resume with explicit 'default'
      events.length = 0
      const defaultRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-stale-default',
        sdkSessionId: 'missing-session-id',
        options: { cwd: workDir, agentPreset: 'agy-agent', permissionMode: 'default' },
      })
      assert.equal(defaultRes.result.stale, true)
      const defaultStatus = events.find(e => e.name === 'claude:status' && e.params.sessionId === 'agy-stale-default')
      assert.ok(defaultStatus, 'expected claude:status on stale default resume')
      assert.equal(defaultStatus.params.meta.sdkSessionId, null)
      assert.equal(defaultStatus.params.meta.permissionMode, 'default')

      // Stale resume with omitted permissionMode -> bypassPermissions
      events.length = 0
      const unsetRes = await rpc('claude.resumeSession', {
        sessionId: 'agy-stale-unset',
        sdkSessionId: 'missing-session-id',
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(unsetRes.result.stale, true)
      const unsetStatus = events.find(e => e.name === 'claude:status' && e.params.sessionId === 'agy-stale-unset')
      assert.ok(unsetStatus, 'expected claude:status on stale unset resume')
      assert.equal(unsetStatus.params.meta.sdkSessionId, null)
      assert.equal(unsetStatus.params.meta.permissionMode, 'bypassPermissions')
    } finally {
      restore()
    }
  })
} finally {
  __resetAgyStateForTests()
  delete process.env.FAKE_AGY_FAIL_RESUME
  delete process.env.FAKE_AGY_FAIL_SET_EFFORT
  delete process.env.FAKE_AGY_FAIL_SET_MODE
  if (savedBin === undefined) delete process.env.BAT_SIDECAR_AGY_BIN
  else process.env.BAT_SIDECAR_AGY_BIN = savedBin
  if (savedAgyPath === undefined) delete process.env.BAT_AGY_PATH
  else process.env.BAT_AGY_PATH = savedAgyPath
  if (savedAntigravity === undefined) delete process.env.ANTIGRAVITY_CONVERSATION_ID
  else process.env.ANTIGRAVITY_CONVERSATION_ID = savedAntigravity
  rmSync(root, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`\n${failures} test(s) failed`)
  process.exit(1)
}
console.log('\nall agy sidecar tests passed')
