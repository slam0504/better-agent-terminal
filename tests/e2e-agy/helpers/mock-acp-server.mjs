#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// Mock `agy` CLI + `agy acp --stdio` JSON-RPC 2.0 server matching observed
// Antigravity ACP Server v1.5.20 wire shapes.

const BASE_MODELS = [
  { value: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Flagship fast reasoning model' },
  { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon', description: 'Balanced engineering model' },
  { value: 'gemini-4-argon', name: 'Gemini 4 Argon', description: 'Lightweight reasoning model' },
  { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: 'Compact model' },
  { value: 'gemini-pro-orchestrator-neon', name: 'Gemini Pro Orchestrator Neon', description: 'Orchestrator model' },
  { value: 'gemini-pro-orchestrator', name: 'Gemini Pro Orchestrator', description: 'Orchestrator model' },
  { value: 'gemini-pro-orchestrator-argon', name: 'Gemini Pro Orchestrator Argon', description: 'Orchestrator model' },
  { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', description: 'Fast model without xhigh' },
  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5', description: 'Anthropic model on Antigravity' },
  { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: 'Anthropic model on Antigravity' },
  { value: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B', description: 'Open-weight model' },
]

const ALL_THOUGHT_LEVELS = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
  { value: 'xhigh', name: 'Extra' },
]

const STANDARD_THOUGHT_LEVELS = [
  { value: 'low', name: 'Low' },
  { value: 'medium', name: 'Medium' },
  { value: 'high', name: 'High' },
]

const XHIGH_CAPABLE_MODELS = new Set(['gemini-4-neon', 'gemini-4-hydrogen'])

const AVAILABLE_MODES = [
  { id: 'default', name: 'Default', description: 'Prompt before risky actions' },
  { id: 'accept-edits', name: 'Accept Edits', description: 'Auto-accept file edits' },
  { id: 'auto', name: 'Auto', description: 'Smart automatic mode' },
  { id: 'plan', name: 'Plan', description: 'Read-only planning mode' },
]

const AVAILABLE_COMMANDS = [
  { name: 'goal', description: 'Set or inspect session goal' },
  { name: 'plan', description: 'Enter planning mode' },
  { name: 'compact', description: 'Compact conversation context' },
  { name: 'review', description: 'Review current changes' },
]

function allowedThoughtLevelsForModel(model) {
  return XHIGH_CAPABLE_MODELS.has(model) ? ALL_THOUGHT_LEVELS : STANDARD_THOUGHT_LEVELS
}

function buildAvailableModels() {
  const list = []
  for (const m of BASE_MODELS) {
    if (m.value === 'gpt-oss-120b-medium' || m.value.startsWith('gemini-pro-orchestrator')) {
      list.push({ modelId: m.value, name: m.name, description: m.description })
      continue
    }
    for (const lvl of allowedThoughtLevelsForModel(m.value)) {
      list.push({
        modelId: `${m.value}-${lvl.value}`,
        name: `${m.name} (${lvl.name})`,
        description: m.description,
      })
    }
  }
  return list
}

const AVAILABLE_MODELS = buildAvailableModels()

function buildConfigOptions(session) {
  const levels = allowedThoughtLevelsForModel(session.model)
  if (!levels.some(l => l.value === session.thoughtLevel)) {
    session.thoughtLevel = 'high'
  }
  return [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: session.model,
      options: BASE_MODELS,
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      name: 'Thought Level',
      type: 'select',
      currentValue: session.thoughtLevel,
      options: levels,
    },
    {
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      type: 'select',
      currentValue: session.mode,
      options: AVAILABLE_MODES.map(m => ({ value: m.id, name: m.name, description: m.description })),
    },
  ]
}

function currentCombinedModelId(session) {
  if (session.model === 'gpt-oss-120b-medium' || session.model.startsWith('gemini-pro-orchestrator')) {
    return session.model
  }
  return `${session.model}-${session.thoughtLevel}`
}

function buildSessionEnvelope(session) {
  return {
    sessionId: session.sessionId,
    models: {
      currentModelId: currentCombinedModelId(session),
      availableModels: AVAILABLE_MODELS,
    },
    modes: {
      currentModeId: session.mode,
      availableModes: AVAILABLE_MODES,
    },
    configOptions: buildConfigOptions(session),
    _meta: {
      antigravity: {
        tier: {
          name: 'Google AI Pro',
          id: 'g1-pro-tier',
          upgradeUri: 'https://antigravity.google/g1-upgrade',
        },
      },
    },
  }
}

function recordEnvInvocationIfConfigured() {
  const envLogPath = process.env.MOCK_AGY_ENV_LOG
  if (!envLogPath) return
  try {
    mkdirSync(dirname(envLogPath), { recursive: true })
    writeFileSync(
      envLogPath,
      JSON.stringify({
        argv: process.argv.slice(2),
        env: { ...process.env },
        cwd: process.cwd(),
        pid: process.pid,
      }, null, 2),
      'utf8',
    )
  } catch {
    // Ignore logging errors in mock
  }
}

function loadPersistedSessions(stateFile) {
  const map = new Map()
  if (!stateFile || !existsSync(stateFile)) return map
  try {
    const raw = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (Array.isArray(raw?.sessions)) {
      for (const s of raw.sessions) {
        if (s && typeof s.sessionId === 'string') map.set(s.sessionId, s)
      }
    }
  } catch {
    // Ignore malformed state file
  }
  return map
}

function savePersistedSessions(stateFile, sessionsMap) {
  if (!stateFile) return
  try {
    mkdirSync(dirname(stateFile), { recursive: true })
    writeFileSync(
      stateFile,
      JSON.stringify({ sessions: [...sessionsMap.values()] }, null, 2),
      'utf8',
    )
  } catch {
    // Ignore save errors
  }
}

function writeOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function writeNotification(method, params) {
  writeOut({ jsonrpc: '2.0', method, params })
}

function writeSessionUpdate(sessionId, update) {
  writeNotification('session/update', { sessionId, update })
}

function parsePromptScenario(promptText) {
  const match = promptText.match(/\[SCENARIO:([a-zA-Z0-9_-]+)\]/)
  if (match) return match[1]
  return process.env.MOCK_AGY_SCENARIO || 'normal'
}

export async function runMockAcpCli(argv = process.argv.slice(2)) {
  recordEnvInvocationIfConfigured()

  if (argv.includes('--version') || argv[0] === 'version') {
    process.stdout.write('1.5.20\n')
    process.exit(0)
  }

  if (argv.includes('--help') && !argv.includes('acp')) {
    process.stdout.write('Antigravity CLI (mock) 1.5.20\nCommands:\n  acp  Start ACP server\n')
    process.exit(0)
  }

  if (argv[0] === 'acp' && argv.includes('--help')) {
    process.stdout.write('Usage: agy acp --stdio [flags]\n  --stdio\n  --disable-telemetry\n')
    process.exit(0)
  }

  if (argv[0] !== 'acp') {
    process.stderr.write(`mock-agy: unsupported command: ${argv.join(' ')}\n`)
    process.exit(2)
  }

  const stateFile = process.env.MOCK_AGY_STATE_FILE || ''
  const sessions = loadPersistedSessions(stateFile)
  const pendingClientRequests = new Map()
  const activeCancels = new Map()
  let nextServerReqId = 1
  let initialized = false

  function sendServerRequest(method, params) {
    const id = String(nextServerReqId++)
    return new Promise((resolve, reject) => {
      pendingClientRequests.set(id, { resolve, reject })
      writeOut({ jsonrpc: '2.0', id, method, params })
    })
  }

  function persist() {
    savePersistedSessions(stateFile, sessions)
  }

  async function handleRequest(msg) {
    const { id, method, params } = msg

    if (method === 'initialize') {
      if (process.env.MOCK_AGY_FAIL_INIT === '1' || process.env.MOCK_AGY_SCENARIO === 'init_error') {
        writeOut({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: 'Failed to start Antigravity: mock init failure' },
        })
        return
      }
      initialized = true
      writeOut({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.20' },
          agentCapabilities: {
            loadSession: true,
            load_session: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: {
              resume: {},
              close: {},
              load: {},
              list: {},
              additionalDirectories: {},
            },
            session_capabilities: {
              resume: {},
              close: {},
              load: {},
              list: {},
              additionalDirectories: {},
            },
            auth: { logout: {} },
            _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
          },
          authMethods: [
            { id: 'oauth-personal', name: 'Google Account' },
            { id: 'oauth-business', name: 'Google Workspace' },
            { id: 'gemini-api-key', name: 'Gemini API Key' },
            { id: 'agent-platform', name: 'Agent Platform' },
          ],
        },
      })
      return
    }

    if (!initialized && method !== 'initialize') {
      writeOut({
        jsonrpc: '2.0',
        id,
        error: { code: -32002, message: 'Server not initialized' },
      })
      return
    }

    if (method === 'session/new') {
      const cwd = typeof params?.cwd === 'string' && params.cwd ? params.cwd : process.cwd()
      const sessionId = randomUUID()
      const session = {
        sessionId,
        cwd,
        title: 'New Antigravity Session',
        model: 'gemini-4-neon',
        thoughtLevel: 'high',
        mode: 'default',
        updatedAt: new Date().toISOString(),
        turns: [],
      }
      sessions.set(sessionId, session)
      persist()

      writeOut({
        jsonrpc: '2.0',
        id,
        result: buildSessionEnvelope(session),
      })

      writeSessionUpdate(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: AVAILABLE_COMMANDS,
      })
      writeSessionUpdate(sessionId, {
        sessionUpdate: 'usage_update',
        used: 0,
        size: 1048576,
      })
      return
    }

    if (method === 'session/list') {
      // Intentionally include unrelated cwd sessions (matching real agy 1.5.20 behavior)
      // so sidecar client-side cwd filtering is genuinely tested!
      const list = [
        {
          sessionId: 'unrelated-cwd-session-001',
          cwd: '/unrelated/other-workspace',
          title: 'Unrelated project session',
          updatedAt: '2026-11-29T10:00:00.000Z',
        },
        {
          sessionId: 'unrelated-cwd-session-002',
          cwd: '/tmp/someone-elses-repo/',
          title: 'Another unrelated session',
          updatedAt: '2026-11-29T11:00:00.000Z',
        },
      ]
      for (const s of sessions.values()) {
        // Match real agy 1.5.20 behavior: only list sessions that have at least one turn
        if (!Array.isArray(s.turns) || s.turns.length === 0) continue
        list.push({
          sessionId: s.sessionId,
          cwd: s.cwd,
          title: s.title || s.turns?.[0]?.user || 'Untitled session',
          updatedAt: s.updatedAt || new Date().toISOString(),
        })
      }
      if (process.env.MOCK_AGY_EXTRA_SESSIONS) {
        try {
          const extra = JSON.parse(process.env.MOCK_AGY_EXTRA_SESSIONS)
          if (Array.isArray(extra)) list.push(...extra)
        } catch {
          // Ignore malformed extra sessions
        }
      }
      writeOut({ jsonrpc: '2.0', id, result: { sessions: list } })
      return
    }

    if (method === 'session/load' || method === 'session/resume') {
      const sessionId = params?.sessionId
      const session = sessions.get(sessionId)
      if (!session) {
        writeOut({
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Session not found: ${sessionId}` },
        })
        return
      }
      for (const turn of session.turns || []) {
        const userText = String(turn.user || '')
        const mid = Math.max(1, Math.floor(userText.length / 2))
        writeSessionUpdate(sessionId, {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: userText.slice(0, mid) },
        })
        if (userText.slice(mid)) {
          writeSessionUpdate(sessionId, {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: userText.slice(mid) },
          })
        }
        const assistantText = String(turn.assistant || '')
        const amid = Math.max(1, Math.floor(assistantText.length / 2))
        writeSessionUpdate(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: assistantText.slice(0, amid) },
        })
        if (assistantText.slice(amid)) {
          writeSessionUpdate(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: assistantText.slice(amid) },
          })
        }
      }
      writeSessionUpdate(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: AVAILABLE_COMMANDS,
      })
      writeSessionUpdate(sessionId, {
        sessionUpdate: 'usage_update',
        used: session.turns?.length ? 1100 * session.turns.length : 0,
        size: 1048576,
      })
      writeSessionUpdate(sessionId, {
        sessionUpdate: 'session_info_update',
        title: session.title || 'New Antigravity Session',
      })
      writeOut({ jsonrpc: '2.0', id, result: buildSessionEnvelope(session) })
      return
    }

    if (method === 'session/set_config_option') {
      const session = sessions.get(params?.sessionId)
      if (!session) {
        writeOut({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Session not found' } })
        return
      }
      const { configId, value } = params || {}
      if (configId === 'model') {
        if (!BASE_MODELS.some(m => m.value === value)) {
          writeOut({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown model: ${value}` } })
          return
        }
        session.model = value
        const allowed = allowedThoughtLevelsForModel(value)
        if (!allowed.some(l => l.value === session.thoughtLevel)) {
          session.thoughtLevel = 'high'
        }
        persist()
        const configOptions = buildConfigOptions(session)
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'config_option_update',
          configOptions,
        })
        writeOut({ jsonrpc: '2.0', id, result: { configOptions } })
        return
      }
      if (configId === 'thought_level') {
        const allowed = allowedThoughtLevelsForModel(session.model)
        if (!allowed.some(l => l.value === value)) {
          writeOut({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unsupported thought_level "${value}" for model "${session.model}"` },
          })
          return
        }
        session.thoughtLevel = value
        persist()
        const configOptions = buildConfigOptions(session)
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'config_option_update',
          configOptions,
        })
        writeOut({ jsonrpc: '2.0', id, result: { configOptions } })
        return
      }
      if (configId === 'mode') {
        if (!AVAILABLE_MODES.some(m => m.id === value)) {
          writeOut({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown mode: ${value}` } })
          return
        }
        session.mode = value
        persist()
        const configOptions = buildConfigOptions(session)
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'config_option_update',
          configOptions,
        })
        writeOut({ jsonrpc: '2.0', id, result: { configOptions } })
        return
      }
      writeOut({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown configId: ${configId}` } })
      return
    }

    if (method === 'session/set_mode') {
      const session = sessions.get(params?.sessionId)
      if (!session) {
        writeOut({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Session not found' } })
        return
      }
      const modeId = params?.modeId
      if (!AVAILABLE_MODES.some(m => m.id === modeId)) {
        writeOut({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown modeId: ${modeId}` } })
        return
      }
      session.mode = modeId
      persist()
      writeSessionUpdate(session.sessionId, {
        sessionUpdate: 'current_mode_update',
        currentModeId: modeId,
      })
      writeSessionUpdate(session.sessionId, {
        sessionUpdate: 'config_option_update',
        configOptions: buildConfigOptions(session),
      })
      writeOut({ jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'session/prompt') {
      const session = sessions.get(params?.sessionId)
      if (!session) {
        writeOut({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Session not found' } })
        return
      }
      const promptBlocks = Array.isArray(params?.prompt) ? params.prompt : []
      const promptText = promptBlocks
        .filter(b => b && b.type === 'text' && typeof b.text === 'string')
        .map(b => b.text)
        .join('\n')
      const scenario = parsePromptScenario(promptText)
      const turnNumber = session.turns.length + 1

      if (scenario === 'rpc_error') {
        writeOut({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: 'Internal Antigravity language server error' },
        })
        return
      }

      if (scenario === 'crash_mid_turn') {
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Partial chunk before crash...' },
        })
        process.stderr.write('fatal: simulated agy crash\n')
        process.exit(1)
        return
      }

      if (scenario === 'malformed_stdout') {
        process.stderr.write('I1130 12:00:00.000000 serve.go:42] noisy stderr diagnostic\n')
        process.stdout.write('NOT_JSON_STDOUT_NOISE_LINE\n')
      }

      if (scenario === 'slow_cancel') {
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Planning long response...' },
        })
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Starting slow response... ' },
        })
        const cancelResult = await new Promise((resolve) => {
          const timer = setTimeout(() => {
            activeCancels.delete(session.sessionId)
            resolve('timeout')
          }, 30000)
          activeCancels.set(session.sessionId, () => {
            clearTimeout(timer)
            activeCancels.delete(session.sessionId)
            resolve('cancelled')
          })
        })
        if (cancelResult === 'cancelled') {
          writeOut({
            jsonrpc: '2.0',
            id,
            result: { stopReason: 'cancelled' },
          })
          return
        }
        writeOut({
          jsonrpc: '2.0',
          id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 10, totalTokens: 130 },
          },
        })
        return
      }

      if (scenario === 'tool_permission' || scenario === 'permission') {
        const readCallId = `call_read_${turnNumber}`
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: readCallId,
          name: 'read_file',
          args: { Path: 'README.md' },
          status: 'in_progress',
          kind: 'read',
          title: 'Read README.md',
          locations: [{ path: 'README.md' }],
          rawInput: { Path: 'README.md' },
        })
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: readCallId,
          name: 'read_file',
          status: 'completed',
          kind: 'read',
          rawOutput: 'Mock README content',
          content: [{ type: 'content', content: { type: 'text', text: 'Mock README content' } }],
        })

        const cmdCallId = `call_exec_${turnNumber}`
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: cmdCallId,
          name: 'run_command',
          args: { CommandLine: 'echo mock-cmd' },
          status: 'in_progress',
          kind: 'execute',
          title: 'Run echo mock-cmd',
          rawInput: { CommandLine: 'echo mock-cmd' },
        })
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: cmdCallId,
          name: 'run_command',
          status: 'pending',
          kind: 'execute',
          rawInput: { CommandLine: 'echo mock-cmd' },
        })

        let permResponse
        try {
          permResponse = await sendServerRequest('session/request_permission', {
            sessionId: session.sessionId,
            toolCall: {
              toolCallId: cmdCallId,
              name: 'run_command',
              status: 'pending',
              kind: 'execute',
              rawInput: { CommandLine: 'echo mock-cmd' },
            },
            options: [
              { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
              { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
            ],
          })
        } catch {
          permResponse = { outcome: { outcome: 'cancelled' } }
        }

        const selectedOption = permResponse?.outcome?.optionId
        const allowed = selectedOption === 'allow' || permResponse?.outcome?.outcome === 'approved'

        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: cmdCallId,
          name: 'run_command',
          status: 'in_progress',
          kind: 'execute',
        })
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId: cmdCallId,
          name: 'run_command',
          status: allowed ? 'completed' : 'failed',
          kind: 'execute',
          rawOutput: allowed ? 'mock-cmd output' : 'Permission denied',
          content: [{
            type: 'content',
            content: { type: 'text', text: allowed ? 'mock-cmd output' : 'Permission denied' },
          }],
        })

        const replyText = allowed
          ? `Permission allowed; command executed for turn ${turnNumber}.`
          : `Permission denied by user for turn ${turnNumber}.`

        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: replyText },
        })
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'usage_update',
          used: 1500 * turnNumber,
          size: 1048576,
        })

        session.turns.push({ user: promptText, assistant: replyText })
        session.updatedAt = new Date().toISOString()
        persist()

        writeOut({
          jsonrpc: '2.0',
          id,
          result: {
            stopReason: 'end_turn',
            usage: {
              inputTokens: 1200,
              outputTokens: 300,
              cachedReadTokens: 400,
              cachedWriteTokens: 0,
              thoughtTokens: 50,
              totalTokens: 1950,
            },
          },
        })
        return
      }

      // Normal (or delayed) scenario
      const cleanPrompt = promptText.replace(/\[SCENARIO:[^\]]+\]\s*/g, '').trim()
      const stateTag = `[model=${session.model};effort=${session.thoughtLevel};mode=${session.mode};turn=${turnNumber}]`
      const replyText = `Mock agy reply ${stateTag}: ${cleanPrompt}`
      const part1 = replyText.slice(0, Math.ceil(replyText.length / 2))
      const part2 = replyText.slice(Math.ceil(replyText.length / 2))

      session.title = cleanPrompt.slice(0, 60) || session.title
      writeSessionUpdate(session.sessionId, {
        sessionUpdate: 'session_info_update',
        title: session.title,
      })
      writeSessionUpdate(session.sessionId, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: `Thinking about turn ${turnNumber}...` },
      })
      if (scenario === 'delayed') {
        await new Promise(resolve => setTimeout(resolve, 180))
      }
      writeSessionUpdate(session.sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: part1 },
      })
      if (part2) {
        writeSessionUpdate(session.sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: part2 },
        })
      }
      writeSessionUpdate(session.sessionId, {
        sessionUpdate: 'usage_update',
        used: 1100 * turnNumber,
        size: 1048576,
      })

      session.turns.push({ user: cleanPrompt, assistant: replyText })
      session.updatedAt = new Date().toISOString()
      persist()

      writeOut({
        jsonrpc: '2.0',
        id,
        result: {
          stopReason: 'end_turn',
          usage: {
            inputTokens: 800,
            outputTokens: 200,
            cachedReadTokens: 100,
            cachedWriteTokens: 0,
            thoughtTokens: 40,
            totalTokens: 1140,
          },
        },
      })
      return
    }

    if (method === 'session/close') {
      persist()
      writeOut({ jsonrpc: '2.0', id, result: {} })
      return
    }

    writeOut({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    })
  }

  function handleNotification(msg) {
    if (msg.method === 'session/cancel') {
      const sid = msg.params?.sessionId
      const cancelFn = activeCancels.get(sid)
      if (cancelFn) cancelFn()
    }
  }

  function handleClientResponse(msg) {
    const key = String(msg.id)
    const pending = pendingClientRequests.get(key)
    if (!pending) return
    pendingClientRequests.delete(key)
    if (msg.error) pending.reject(new Error(msg.error.message || 'Client RPC error'))
    else pending.resolve(msg.result)
  }

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      writeOut({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }

    // Response to a server->client request (e.g. session/request_permission)
    if (!msg.method && msg.id !== undefined) {
      handleClientResponse(msg)
      return
    }

    // Request with id
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      Promise.resolve(handleRequest(msg)).catch((err) => {
        writeOut({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        })
      })
      return
    }

    // Notification without id
    if (typeof msg.method === 'string') {
      handleNotification(msg)
    }
  })

  rl.on('close', () => {
    process.exit(0)
  })
}

const isCliEntry = process.argv[1] && (
  process.argv[1].endsWith('mock-acp-server.mjs')
  || process.argv[1].endsWith('agy')
)

if (isCliEntry) {
  runMockAcpCli().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`)
    process.exit(1)
  })
}
