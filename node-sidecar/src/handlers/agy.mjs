// Antigravity (`agy acp --stdio`) sidecar session manager.
//
// Sidecar-owned `agy-agent` and `agy-agent-worktree` sessions emit the
// established Claude-shaped events (`claude:message`, `claude:stream`,
// `claude:tool-use`, `claude:tool-result`, `claude:status`, `claude:history`,
// `claude:resume-loading`, `claude:result`, `claude:error`, `claude:turn-end`,
// `claude:commands`, `claude:modeChange`, `claude:permission-request`,
// `claude:permission-resolved`, `claude:session-reset`, `claude:worktree-info`).

import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'

import { sendEvent } from '../lib/protocol.mjs'
import { sessions as hostSessions, saveSessionConfig, cancelPendingSends } from '../lib/state.mjs'
import { info as logInfo, warn as logWarn, error as logError } from '../lib/logger.mjs'
import { activeWorktrees, worktreeCreate, worktreeRehydrate, worktreeGetBranch, worktreeStatus, worktreeRemove } from './worktree.mjs'
import { AgyAcpClient, buildAgyEnv, cleanStderrText, resolveAgyBinary } from '../runtimes/agy-acp.mjs'

export const DEFAULT_AGY_MODEL = 'gemini-4-neon'
export const DEFAULT_AGY_EFFORT = 'high'
export const DEFAULT_AGY_CONTEXT_WINDOW = 1_048_576
export const AGY_SUPPORTED_EFFORTS = ['low', 'medium', 'high', 'xhigh']

export const AGY_BUILTIN_MODELS = [
  { value: 'gemini-4-neon', displayName: 'Gemini 4 Neon', description: 'Flagship reasoning & coding model' },
  { value: 'gemini-4-carbon', displayName: 'Gemini 4 Carbon', description: 'Balanced reasoning & coding model' },
  { value: 'gemini-4-argon', displayName: 'Gemini 4 Argon', description: 'Fast balanced coding model' },
  { value: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', description: 'High-capability reasoning model' },
  { value: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', description: 'Fast low-latency model' },
  { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5 (agy)', description: 'Claude Opus 5.5 via Antigravity' },
  { value: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5 (agy)', description: 'Claude Sonnet 5.5 via Antigravity' },
  { value: 'gemini-pro-orchestrator-neon', displayName: 'Orchestrator (Neon)', description: 'Antigravity Orchestrator Neon' },
  { value: 'gemini-pro-orchestrator', displayName: 'Orchestrator (Carbon)', description: 'Antigravity Orchestrator Carbon' },
  { value: 'gemini-pro-orchestrator-argon', displayName: 'Orchestrator (Argon)', description: 'Antigravity Orchestrator Argon' },
  { value: 'gpt-oss-120b-medium', displayName: 'GPT-OSS 120B (agy)', description: 'GPT-OSS 120B via Antigravity' },
]

const LEGACY_AGY_MODEL_ALIASES = new Map([
  ['gpt-oss-120b', 'gpt-oss-120b-medium'],
])

const VALID_AGY_EFFORTS = new Set(AGY_SUPPORTED_EFFORTS)
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh']
const BAT_TO_AGY_MODE = new Map([
  ['default', 'default'],
  ['acceptEdits', 'accept-edits'],
  ['auto', 'auto'],
  ['plan', 'plan'],
  ['bypassPlan', 'plan'],
  ['bypassPermissions', 'auto'],
  ['dontAsk', 'default'],
])
const AGY_TO_BAT_MODE = new Map([
  ['default', 'default'],
  ['accept-edits', 'acceptEdits'],
  ['auto', 'auto'],
  ['plan', 'plan'],
])

const sessions = new Map()
let discoveredModels = null
let lastAccountInfo = null

export function isAgyAgentPreset(agentPreset) {
  return agentPreset === 'agy-agent' || agentPreset === 'agy-agent-worktree'
}

export function isAgySession(sessionId) {
  return sessions.has(sessionId)
}

function send(name, sessionId, key, value) {
  sendEvent(name, { sessionId, [key]: value })
}

function normalizeCwdForMatch(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  let normalized = raw.replace(/\\/g, '/').replace(/\/+/g, '/')
  while (
    normalized.length > 1
    && normalized.endsWith('/')
    && !/^[A-Za-z]:\/$/.test(normalized)
  ) {
    normalized = normalized.slice(0, -1)
  }
  return normalized
}

function realpathForMatch(value) {
  const normalized = normalizeCwdForMatch(value)
  if (!normalized) return ''
  try {
    return normalizeCwdForMatch(realpathSync.native(normalized))
  } catch {
    return normalized
  }
}

export function mapBatPermissionModeToAgy(mode) {
  if (typeof mode !== 'string') return 'default'
  return BAT_TO_AGY_MODE.get(mode) || 'default'
}

export function mapAgyModeToBat(acpModeId, currentBatMode = 'default') {
  if (currentBatMode === 'bypassPermissions' || currentBatMode === 'dontAsk' || currentBatMode === 'bypassPlan') {
    const expectedAcp = mapBatPermissionModeToAgy(currentBatMode)
    if (acpModeId === expectedAcp) return currentBatMode
  }
  return AGY_TO_BAT_MODE.get(acpModeId) || 'default'
}

export function normalizeAgyEffort(effort, allowedEfforts = null) {
  let mapped = typeof effort === 'string' ? effort.trim().toLowerCase() : ''
  if (mapped === 'max' || mapped === 'ultracode') mapped = 'xhigh'
  else if (mapped === 'minimal') mapped = 'low'
  if (!VALID_AGY_EFFORTS.has(mapped)) mapped = DEFAULT_AGY_EFFORT

  const allowed = Array.isArray(allowedEfforts) && allowedEfforts.length > 0
    ? allowedEfforts.filter(v => VALID_AGY_EFFORTS.has(v))
    : null
  if (!allowed || allowed.length === 0 || allowed.includes(mapped)) {
    return mapped
  }
  const targetIdx = EFFORT_ORDER.indexOf(mapped)
  for (let i = targetIdx; i >= 0; i--) {
    if (allowed.includes(EFFORT_ORDER[i])) return EFFORT_ORDER[i]
  }
  for (let i = targetIdx + 1; i < EFFORT_ORDER.length; i++) {
    if (allowed.includes(EFFORT_ORDER[i])) return EFFORT_ORDER[i]
  }
  return allowed[0]
}

function getKnownAgyModelIds(knownModelsOrSession = null) {
  const set = new Set(AGY_BUILTIN_MODELS.map(m => m.value))
  if (Array.isArray(discoveredModels)) {
    for (const m of discoveredModels) {
      if (typeof m?.value === 'string' && m.value) set.add(m.value)
    }
  }
  const extra = Array.isArray(knownModelsOrSession)
    ? knownModelsOrSession
    : knownModelsOrSession?.modelOptions
  if (Array.isArray(extra)) {
    for (const item of extra) {
      const val = typeof item === 'string' ? item : item?.value
      if (typeof val === 'string' && val) set.add(val)
    }
  }
  return set
}

export function mapAgyModelAndEffort(selection, explicitEffort, knownModelsOrSession = null) {
  let raw = typeof selection === 'string' ? selection.trim() : ''
  raw = raw.replace(/:\d+k$/i, '')
  let model = raw || DEFAULT_AGY_MODEL
  let suffixEffort = null
  const knownModels = getKnownAgyModelIds(knownModelsOrSession)
  if (!knownModels.has(model)) {
    const match = /^(.+)-(low|medium|high|xhigh|max)$/i.exec(model)
    if (match) {
      model = match[1]
      suffixEffort = normalizeAgyEffort(match[2])
    }
    if (!knownModels.has(model) && LEGACY_AGY_MODEL_ALIASES.has(model)) {
      model = LEGACY_AGY_MODEL_ALIASES.get(model)
    }
  }
  const effort = explicitEffort !== undefined && explicitEffort !== null
    ? normalizeAgyEffort(explicitEffort)
    : suffixEffort
  return { model, effort }
}

function makeMetadata(overrides = {}) {
  return {
    permissionMode: 'bypassPermissions',
    model: DEFAULT_AGY_MODEL,
    effort: DEFAULT_AGY_EFFORT,
    ultracode: false,
    fastMode: false,
    supportsFastMode: false,
    fastModeAllowed: false,
    fastModeState: 'off',
    fastModePending: false,
    fastModeDisabledReason: null,
    autoCompactWindow: null,
    sdkSessionId: null,
    cwd: null,
    totalCost: 0,
    inputTokens: 0,
    outputTokens: 0,
    durationMs: 0,
    numTurns: 0,
    contextWindow: DEFAULT_AGY_CONTEXT_WINDOW,
    maxOutputTokens: 0,
    contextTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    lastTurnApiMs: null,
    lastTurnTtftMs: null,
    lastTurnDurationMs: null,
    lastTurnFirstTokenMs: null,
    callCacheRead: 0,
    callCacheWrite: 0,
    lastQueryCalls: 0,
    isStreaming: false,
    runtimeStatus: null,
    runtimeMessage: null,
    runtimeStatusStartedAt: null,
    ...overrides,
  }
}

function emitStatus(session, sessionId) {
  if (!session) return
  session.metadata.isStreaming = session.isRunning === true || Boolean(session.metadata.runtimeStatus)
  send('claude:status', sessionId, 'meta', { ...session.metadata })
}

function setRuntimeStatus(session, sessionId, status, message) {
  if (!session) return
  session.metadata.runtimeStatus = status
  session.metadata.runtimeMessage = message
  session.metadata.runtimeStatusStartedAt = Date.now()
  emitStatus(session, sessionId)
}

function clearRuntimeStatus(session) {
  if (!session) return
  session.metadata.runtimeStatus = null
  session.metadata.runtimeMessage = null
  session.metadata.runtimeStatusStartedAt = null
}

function pushMessage(session, message) {
  session.state.messages.push(message)
  if (session.state.messages.length > 300) {
    session.state.messages = session.state.messages.slice(-300)
  }
}

function addMessage(sessionId, msg) {
  const s = sessions.get(sessionId)
  if (s) pushMessage(s, msg)
  send('claude:message', sessionId, 'message', msg)
}

function addToolCall(sessionId, toolCall) {
  const s = sessions.get(sessionId)
  if (s) pushMessage(s, toolCall)
  send('claude:tool-use', sessionId, 'toolCall', toolCall)
}

function updateToolCall(sessionId, toolId, updates) {
  const s = sessions.get(sessionId)
  if (s) {
    const idx = s.state.messages.findIndex(m => m && 'toolName' in m && m.id === toolId)
    if (idx !== -1) s.state.messages[idx] = { ...s.state.messages[idx], ...updates }
  }
  send('claude:tool-result', sessionId, 'result', { id: toolId, ...updates })
}

function stringifyError(err, fallback = 'Unknown error') {
  if (!err) return fallback
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message || fallback
  if (typeof err === 'object') {
    const nested = err.message ?? err.error ?? err.cause
    if (typeof nested === 'string') return nested
    try { return JSON.stringify(err) } catch { return String(err) }
  }
  return String(err)
}

export function formatAgyToolOutput(rawOutput, content) {
  let rawText = ''
  if (typeof rawOutput === 'string') {
    rawText = rawOutput
  } else if (rawOutput && typeof rawOutput === 'object') {
    if (typeof rawOutput.output === 'string') {
      rawText = rawOutput.output
    } else if (typeof rawOutput.stdout === 'string' || typeof rawOutput.stderr === 'string') {
      rawText = [rawOutput.stdout, rawOutput.stderr].filter(Boolean).join('\n')
    } else if (Object.keys(rawOutput).length > 0) {
      try { rawText = JSON.stringify(rawOutput, null, 2) } catch { rawText = String(rawOutput) }
    }
  }

  const contentParts = []
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      if (item.type === 'content' && item.content && typeof item.content.text === 'string') {
        contentParts.push(item.content.text)
      } else if (item.type === 'diff') {
        const pathLabel = item.path || 'file'
        const lines = [`Diff (${pathLabel}):`]
        if (typeof item.oldText === 'string') lines.push(`--- old\n${item.oldText}`)
        if (typeof item.newText === 'string') lines.push(`+++ new\n${item.newText}`)
        contentParts.push(lines.join('\n'))
      } else if (typeof item.text === 'string') {
        contentParts.push(item.text)
      }
    }
  }
  const contentText = contentParts.join('\n\n').trim()
  const trimmedRaw = rawText.trim()
  if (trimmedRaw && contentText && trimmedRaw !== contentText) {
    if (contentText.includes(trimmedRaw)) return contentText
    if (trimmedRaw.includes(contentText)) return trimmedRaw
    return `${trimmedRaw}\n\n${contentText}`
  }
  return trimmedRaw || contentText || ''
}

function applyConfigOptions(session, sessionId, configOptions, { syncCurrentValues = false } = {}) {
  if (!Array.isArray(configOptions)) return
  let sawModel = false
  let sawThoughtLevel = false
  for (const opt of configOptions) {
    const id = opt?.id || opt?.configId
    const options = Array.isArray(opt?.options) ? opt.options : []
    if (id === 'model') sawModel = true
    if (id === 'thought_level') sawThoughtLevel = true
    if (id === 'model') {
      if (options.length > 0) {
        const mapped = options
          .filter(o => typeof o?.value === 'string' && o.value)
          .map(o => ({
            value: o.value,
            displayName: o.name || o.value,
            description: o.description || '',
            source: 'acp',
          }))
        if (mapped.length > 0) {
          session.modelOptions = mapped
          discoveredModels = mapped
        }
      }
      if (syncCurrentValues && typeof opt.currentValue === 'string' && opt.currentValue) {
        session.model = opt.currentValue
        session.metadata.model = opt.currentValue
      }
    } else if (id === 'thought_level') {
      const allowed = options
        .map(o => o?.value)
        .filter(v => typeof v === 'string' && VALID_AGY_EFFORTS.has(v))
      if (allowed.length > 0) {
        session.thoughtOptions = allowed
        session.effortUnsupported = false
        const clamped = normalizeAgyEffort(session.effort, allowed)
        if (clamped !== session.effort) {
          session.effort = clamped
          session.metadata.effort = clamped
          if (sessionId) emitStatus(session, sessionId)
        }
      }
      if (syncCurrentValues && typeof opt.currentValue === 'string' && VALID_AGY_EFFORTS.has(opt.currentValue)) {
        session.effort = normalizeAgyEffort(opt.currentValue, session.thoughtOptions)
        session.metadata.effort = session.effort
      }
    }
  }
  // agy returns the full option list on every config change and omits
  // `thought_level` entirely for fixed-effort models (e.g. gpt-oss-120b-medium).
  // Treat that as "effort not configurable" so we stop offering stale levels.
  if (sawModel && !sawThoughtLevel) {
    session.effortUnsupported = true
  }
}

function updateAccountInfo(session, initResult, sessionResult) {
  const tier = sessionResult?._meta?.antigravity?.tier || initResult?._meta?.antigravity?.tier || null
  const info = {
    provider: 'antigravity',
    agentInfo: initResult?.agentInfo ?? null,
    authMethods: Array.isArray(initResult?.authMethods)
      ? initResult.authMethods.map(m => (typeof m === 'string' ? m : m?.id || m?.name)).filter(Boolean)
      : [],
    subscriptionType: tier?.name || null,
    tierId: tier?.id || null,
    tier: tier || null,
  }
  if (session) session.accountInfo = info
  lastAccountInfo = info
  return info
}

function flushTurnAssistantSegment(session, sessionId, suffix = '') {
  const turn = session?.currentTurn
  if (!turn) return
  const text = turn.turnText
  const thinking = turn.turnThinking
  if (!text && !thinking) return
  turn.lastAssistantText = text || turn.lastAssistantText
  turn.turnText = ''
  turn.turnThinking = ''
  session.state.streamingText = ''
  session.state.streamingThinking = ''
  if (text.trim() || thinking.trim()) {
    addMessage(sessionId, {
      id: `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${suffix}`,
      sessionId,
      role: 'assistant',
      content: text,
      ...(thinking ? { thinking } : {}),
      timestamp: Date.now(),
    })
  }
}

function flushHistoryPendingUser(session, sessionId) {
  const text = session.historyPendingUser
  if (!text) return
  session.historyPendingUser = ''
  session.historyBuffer.push({
    id: `hist-user-${session.historyBuffer.length}`,
    sessionId,
    role: 'user',
    content: text,
    timestamp: Date.now(),
  })
}

function flushHistoryPendingAssistant(session, sessionId) {
  const text = session.historyPendingText
  const thinking = session.historyPendingThought
  if (!text && !thinking) return
  session.historyPendingText = ''
  session.historyPendingThought = ''
  if (text.trim() || thinking.trim()) {
    session.historyBuffer.push({
      id: `hist-assistant-${session.historyBuffer.length}`,
      sessionId,
      role: 'assistant',
      content: text,
      ...(thinking ? { thinking } : {}),
      timestamp: Date.now(),
    })
  }
}

function handleHistoryUpdate(session, sessionId, update) {
  const kind = update?.sessionUpdate
  if (kind === 'user_message_chunk') {
    flushHistoryPendingAssistant(session, sessionId)
    const text = update?.content?.text
    if (typeof text === 'string') session.historyPendingUser += text
  } else if (kind === 'agent_thought_chunk') {
    flushHistoryPendingUser(session, sessionId)
    const text = update?.content?.text
    if (typeof text === 'string') session.historyPendingThought += text
  } else if (kind === 'agent_message_chunk') {
    flushHistoryPendingUser(session, sessionId)
    const text = update?.content?.text
    if (typeof text === 'string') session.historyPendingText += text
  } else if (kind === 'tool_call' || kind === 'tool_call_update') {
    flushHistoryPendingUser(session, sessionId)
    flushHistoryPendingAssistant(session, sessionId)
    const toolCallId = String(update?.toolCallId || '')
    if (!toolCallId) return
    const statusRaw = update?.status
    const status = (statusRaw === 'failed' || statusRaw === 'error')
      ? 'error'
      : statusRaw === 'completed'
        ? 'completed'
        : 'running'
    const formatted = formatAgyToolOutput(update?.rawOutput, update?.content)
    const existingIdx = session.historyBuffer.findIndex(m => m && 'toolName' in m && m.id === toolCallId)
    if (existingIdx !== -1) {
      session.historyBuffer[existingIdx] = {
        ...session.historyBuffer[existingIdx],
        status,
        ...(formatted ? { result: formatted } : {}),
        ...(update?.title ? { description: update.title } : {}),
      }
    } else {
      session.historyBuffer.push({
        id: toolCallId,
        sessionId,
        toolName: update?.name || update?.kind || 'Tool',
        input: update?.rawInput || update?.args || {},
        status,
        ...(formatted ? { result: formatted } : {}),
        ...(update?.title ? { description: update.title } : {}),
        timestamp: Date.now(),
      })
    }
  }
}

function handleLiveUpdate(session, sessionId, msg) {
  if (msg?.method !== 'session/update') return
  const params = msg.params || {}
  if (session.acpSessionId && params.sessionId && params.sessionId !== session.acpSessionId) return
  const update = params.update
  if (!update || typeof update !== 'object') return

  const kind = update.sessionUpdate

  if (kind === 'available_commands_update') {
    const raw = Array.isArray(update.availableCommands) ? update.availableCommands : []
    const commands = raw
      .filter(c => typeof c?.name === 'string' && c.name)
      .map(c => ({
        name: c.name,
        description: typeof c.description === 'string' ? c.description : '',
        argumentHint: typeof c.input?.hint === 'string' ? c.input.hint : '',
      }))
    session.supportedCommands = commands
    send('claude:commands', sessionId, 'commands', commands)
    return
  }

  if (kind === 'session_info_update') {
    if (typeof update.title === 'string') session.title = update.title
    return
  }

  if (kind === 'current_mode_update') {
    const acpMode = update.currentModeId
    if (typeof acpMode === 'string') {
      if (session.suppressNextModeEcho && session.suppressNextModeEcho === acpMode) {
        session.suppressNextModeEcho = null
        return
      }
      session.suppressNextModeEcho = null
      const mapped = mapAgyModeToBat(acpMode, session.permissionMode)
      if (mapped !== session.permissionMode) {
        session.permissionMode = mapped
        session.metadata.permissionMode = mapped
        const host = hostSessions.get(sessionId)
        if (host) {
          host.permissionMode = mapped
          host._agyPermissionMode = mapped
          saveSessionConfig(sessionId, host)
        }
        send('claude:modeChange', sessionId, 'mode', mapped)
        emitStatus(session, sessionId)
      }
    }
    return
  }

  if (kind === 'config_option_update') {
    applyConfigOptions(session, sessionId, update.configOptions)
    return
  }

  if (kind === 'usage_update') {
    if (typeof update.used === 'number' && Number.isFinite(update.used)) {
      session.metadata.contextTokens = update.used
    }
    if (typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0) {
      session.metadata.contextWindow = update.size
    }
    emitStatus(session, sessionId)
    return
  }

  if (session.bufferingHistory) {
    handleHistoryUpdate(session, sessionId, update)
    return
  }

  if (kind === 'agent_thought_chunk') {
    const delta = update?.content?.text
    if (typeof delta !== 'string' || !delta) return
    clearRuntimeStatus(session)
    if (session.currentTurn) {
      if (!session.currentTurn.gotFirstToken) {
        session.currentTurn.gotFirstToken = true
        session.currentTurn.firstTokenAt = Date.now()
      }
      session.currentTurn.turnThinking += delta
    }
    session.state.streamingThinking = (session.state.streamingThinking || '') + delta
    send('claude:stream', sessionId, 'data', { thinking: delta })
    return
  }

  if (kind === 'agent_message_chunk') {
    const delta = update?.content?.text
    if (typeof delta !== 'string' || !delta) return
    clearRuntimeStatus(session)
    if (session.currentTurn) {
      if (!session.currentTurn.gotFirstToken) {
        session.currentTurn.gotFirstToken = true
        session.currentTurn.firstTokenAt = Date.now()
      }
      session.currentTurn.turnText += delta
    }
    session.state.streamingText = (session.state.streamingText || '') + delta
    send('claude:stream', sessionId, 'data', { text: delta })
    return
  }

  if (kind === 'tool_call') {
    const toolCallId = String(update?.toolCallId || '')
    if (!toolCallId) return
    clearRuntimeStatus(session)
    const turn = session.currentTurn
    if (turn && !turn.seenToolIds.has(toolCallId)) {
      flushTurnAssistantSegment(session, sessionId)
      turn.seenToolIds.add(toolCallId)
      addToolCall(sessionId, {
        id: toolCallId,
        sessionId,
        toolName: update.name || update.kind || 'Tool',
        input: update.rawInput || update.args || {},
        status: 'running',
        ...(update.title ? { description: update.title } : {}),
        timestamp: Date.now(),
      })
    } else if (!turn) {
      addToolCall(sessionId, {
        id: toolCallId,
        sessionId,
        toolName: update.name || update.kind || 'Tool',
        input: update.rawInput || update.args || {},
        status: 'running',
        ...(update.title ? { description: update.title } : {}),
        timestamp: Date.now(),
      })
    }
    const status = update.status
    if (status === 'completed' || status === 'failed' || status === 'error') {
      const isError = status === 'failed' || status === 'error'
      const resultText = formatAgyToolOutput(update.rawOutput, update.content)
      updateToolCall(sessionId, toolCallId, {
        status: isError ? 'error' : 'completed',
        ...(resultText ? { result: resultText } : {}),
        ...(update.title ? { description: update.title } : {}),
        completedAt: Date.now(),
      })
    }
    return
  }

  if (kind === 'tool_call_update') {
    const toolCallId = String(update?.toolCallId || '')
    if (!toolCallId) return
    clearRuntimeStatus(session)
    const turn = session.currentTurn
    if (turn && !turn.seenToolIds.has(toolCallId)) {
      flushTurnAssistantSegment(session, sessionId)
      turn.seenToolIds.add(toolCallId)
      addToolCall(sessionId, {
        id: toolCallId,
        sessionId,
        toolName: update.name || update.kind || 'Tool',
        input: update.rawInput || update.args || {},
        status: 'running',
        ...(update.title ? { description: update.title } : {}),
        timestamp: Date.now(),
      })
    }
    const status = update.status
    if (status === 'pending' || status === 'in_progress') {
      // Non-terminal transition; wait for completed/failed.
      return
    }
    if (status === 'completed' || status === 'failed' || status === 'error') {
      const isError = status === 'failed' || status === 'error'
      const resultText = formatAgyToolOutput(update.rawOutput, update.content)
      const denied = isError && /user denied|permission check failed/i.test(resultText)
      updateToolCall(sessionId, toolCallId, {
        status: isError ? 'error' : 'completed',
        ...(resultText ? { result: resultText } : {}),
        ...(update.title ? { description: update.title } : {}),
        ...(denied ? { denied: true, denyReason: resultText } : {}),
        completedAt: Date.now(),
      })
    }
  }
}

function pickPermissionOptionId(options, kindPreference) {
  if (!Array.isArray(options) || options.length === 0) return null
  for (const pref of kindPreference) {
    const found = options.find(o => o?.kind === pref && typeof o?.optionId === 'string')
    if (found) return found.optionId
  }
  return null
}

function cancelPendingPrompts(session, sessionId) {
  if (!session) return
  if (session.pendingPermissions.size > 0) {
    for (const [toolUseId, pending] of session.pendingPermissions.entries()) {
      session.pendingPermissions.delete(toolUseId)
      try { pending.resolve({ outcome: { outcome: 'cancelled' } }) } catch { /* ignore */ }
      send('claude:permission-resolved', sessionId, 'toolUseId', toolUseId)
    }
  }
  if (session.pendingAskUser.size > 0) {
    for (const [toolUseId, pending] of session.pendingAskUser.entries()) {
      session.pendingAskUser.delete(toolUseId)
      try { pending.reject?.(new Error('session cancelled')) } catch { /* ignore */ }
      send('claude:ask-user-resolved', sessionId, 'toolUseId', toolUseId)
    }
  }
}

function handleServerRequest(session, sessionId, msg, UNHANDLED) {
  if (msg.method === 'session/request_permission') {
    const params = msg.params || {}
    const toolCall = params.toolCall || {}
    const toolUseId = String(toolCall.toolCallId || `perm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
    const options = Array.isArray(params.options) ? params.options : []

    if (session.permissionMode === 'bypassPermissions' || session.permissionMode === 'bypassPlan') {
      const allowId = pickPermissionOptionId(options, ['allow_once', 'allow_always'])
        || options.find(o => o?.optionId === 'allow')?.optionId
        || options[0]?.optionId
        || 'allow'
      return { outcome: { outcome: 'selected', optionId: allowId } }
    }

    if (session.permissionMode === 'dontAsk') {
      const denyId = pickPermissionOptionId(options, ['reject_once', 'reject_always'])
        || options.find(o => o?.optionId === 'deny')?.optionId
      return denyId
        ? { outcome: { outcome: 'selected', optionId: denyId } }
        : { outcome: { outcome: 'cancelled' } }
    }

    const data = {
      toolUseId,
      toolName: toolCall.name || toolCall.kind || 'Tool',
      input: toolCall.rawInput || toolCall.args || {},
      suggestions: options,
      decisionReason: toolCall.title || undefined,
    }
    return new Promise((resolve) => {
      session.pendingPermissions.set(toolUseId, { resolve, options, data })
      send('claude:permission-request', sessionId, 'data', data)
    })
  }

  if (msg.method === 'askQuestion' || msg.method === 'session/ask_question') {
    const params = msg.params || {}
    const toolUseId = String(params.toolCallId || params.id || `ask-${Date.now()}`)
    const questions = Array.isArray(params.questions)
      ? params.questions
      : params.question
        ? [{ question: String(params.question), header: 'Question', options: Array.isArray(params.options) ? params.options : [] }]
        : []
    const data = { toolUseId, questions }
    return new Promise((resolve, reject) => {
      session.pendingAskUser.set(toolUseId, { resolve, reject, data })
      send('claude:ask-user', sessionId, 'data', data)
    })
  }

  return UNHANDLED
}

function createSessionClient(session, sessionId) {
  const client = new AgyAcpClient({
    cwd: session.cwd,
    addDirs: session.addDirs,
    agent: session.agent,
    overridePath: session.binaryOverride,
    env: process.env,
  })
  client.setHandlers({
    onNotification: (msg) => handleLiveUpdate(session, sessionId, msg),
    onRequest: (msg, UNHANDLED) => handleServerRequest(session, sessionId, msg, UNHANDLED),
    onExit: ({ code, signal, stderrTail }) => {
      cancelPendingPrompts(session, sessionId)
      if (session.client === client && session.isRunning && session.currentTurn && !session.currentTurn.settled) {
        // Unexpected process exit during an active turn is handled by sendAgyMessage catch,
        // unless we want to keep track here. Nothing else needed here.
        logWarn(`[agy:${sessionId.slice(0, 8)}] acp exited during turn code=${code} signal=${signal} stderr=${stderrTail.slice(0, 300)}`)
      }
    },
  })
  return client
}

async function resolveEffectiveCwd(sessionId, options) {
  if (!options?.useWorktree) return { cwd: options.cwd }
  try {
    if (options.worktreePath && existsSync(options.worktreePath)) {
      const branchName = options.worktreeBranch || await worktreeGetBranch(options.worktreePath)
      const info = worktreeRehydrate(sessionId, options.cwd, options.worktreePath, branchName)
      return { cwd: options.worktreePath, worktreeInfo: info }
    }
    const info = await worktreeCreate(sessionId, options.cwd)
    return { cwd: info.worktreePath, worktreeInfo: info }
  } catch (err) {
    return { cwd: options.cwd, warning: `Failed to create worktree. Running in normal mode.\n${stringifyError(err)}` }
  }
}

async function applyInitialSessionSettings(session, sessionId, initModel, initEffort, initPermissionMode) {
  const client = session.client
  const isClientUsable = () =>
    sessions.get(sessionId) === session
    && Boolean(client)
    && session.client === client
    && !client.closed
    && !client.exited

  if (!isClientUsable()) return

  if (initModel) {
    const { model: baseModel, effort: suffixEffort } = mapAgyModelAndEffort(initModel, initEffort, session)
    if (baseModel && baseModel !== session.metadata.model) {
      const res = await client.rpc('session/set_config_option', {
        sessionId: session.acpSessionId,
        configId: 'model',
        value: baseModel,
      }).catch(err => {
        logWarn(`[agy:${sessionId.slice(0, 8)}] initial set model failed: ${stringifyError(err)}`)
        return null
      })
      if (!isClientUsable()) return
      session.model = baseModel
      session.metadata.model = baseModel
      if (res?.configOptions) applyConfigOptions(session, null, res.configOptions)
    } else if (baseModel) {
      session.model = baseModel
      session.metadata.model = baseModel
    }
    const targetEffort = suffixEffort || (initEffort ? normalizeAgyEffort(initEffort) : null)
    if (targetEffort) {
      const clamped = normalizeAgyEffort(targetEffort, session.thoughtOptions)
      if (clamped !== session.metadata.effort) {
        if (!isClientUsable()) return
        const res = await client.rpc('session/set_config_option', {
          sessionId: session.acpSessionId,
          configId: 'thought_level',
          value: clamped,
        }).catch(() => null)
        if (!isClientUsable()) return
        session.effort = clamped
        session.metadata.effort = clamped
        if (res?.configOptions) applyConfigOptions(session, null, res.configOptions)
      }
    }
  } else if (initEffort) {
    const clamped = normalizeAgyEffort(initEffort, session.thoughtOptions)
    if (clamped !== session.metadata.effort) {
      if (!isClientUsable()) return
      await client.rpc('session/set_config_option', {
        sessionId: session.acpSessionId,
        configId: 'thought_level',
        value: clamped,
      }).catch(() => null)
      if (!isClientUsable()) return
      session.effort = clamped
      session.metadata.effort = clamped
    }
  }

  if (initPermissionMode) {
    if (!isClientUsable()) return
    session.permissionMode = initPermissionMode
    session.metadata.permissionMode = initPermissionMode
    const acpMode = mapBatPermissionModeToAgy(initPermissionMode)
    if (acpMode !== session.acpModeId) {
      session.suppressNextModeEcho = acpMode
      await client.rpc('session/set_mode', {
        sessionId: session.acpSessionId,
        modeId: acpMode,
      }).catch(err => {
        session.suppressNextModeEcho = null
        logWarn(`[agy:${sessionId.slice(0, 8)}] initial set_mode failed: ${stringifyError(err)}`)
      })
      if (!isClientUsable()) return
      session.acpModeId = acpMode
    }
  }
}

async function initializeAndAttachAcp(session, sessionId, { mode = 'new', sdkSessionId = null } = {}) {
  const client = createSessionClient(session, sessionId)
  session.client = client
  client.start()

  const initResult = await client.rpc('initialize', {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'better-agent-terminal', version: '1.0.0' },
  })
  session.initResult = initResult

  let sessionResult
  if (mode === 'load' && sdkSessionId) {
    session.bufferingHistory = true
    session.historyBuffer = []
    session.historyPendingUser = ''
    session.historyPendingThought = ''
    session.historyPendingText = ''
    try {
      sessionResult = await client.rpc('session/load', {
        sessionId: sdkSessionId,
        cwd: session.cwd,
        mcpServers: [],
      })
      flushHistoryPendingUser(session, sessionId)
      flushHistoryPendingAssistant(session, sessionId)
      session.state.messages = session.historyBuffer.slice(-300)
    } finally {
      session.bufferingHistory = false
    }
  } else if (mode === 'resume' && sdkSessionId) {
    sessionResult = await client.rpc('session/resume', {
      sessionId: sdkSessionId,
      cwd: session.cwd,
      mcpServers: [],
    })
  } else {
    sessionResult = await client.rpc('session/new', {
      cwd: session.cwd,
      mcpServers: [],
    })
  }

  const acpSessionId = sessionResult?.sessionId || sdkSessionId || null
  session.acpSessionId = acpSessionId
  session.metadata.sdkSessionId = acpSessionId
  session.acpModeId = sessionResult?.modes?.currentModeId || 'default'
  if (Array.isArray(sessionResult?.configOptions)) {
    applyConfigOptions(session, null, sessionResult.configOptions, { syncCurrentValues: true })
  }
  updateAccountInfo(session, initResult, sessionResult)
  return { initResult, sessionResult }
}

export async function startAgySession(params) {
  const sessionId = params?.sessionId
  const options = params?.options || {}
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('agy.startSession: missing sessionId')
  const existing = sessions.get(sessionId)
  if (existing && existing.client && !existing.client.closed && !existing.client.exited && existing.acpSessionId) {
    return { ok: true, sessionId }
  }
  if (typeof options.cwd !== 'string' || !options.cwd) throw new Error('agy.startSession: missing cwd')

  const { cwd, worktreeInfo, warning } = await resolveEffectiveCwd(sessionId, options)
  const { model: initialModel, effort: initialEffortFromModel } = mapAgyModelAndEffort(options.model, options.effort)
  const permissionMode = typeof options.permissionMode === 'string' && options.permissionMode
    ? options.permissionMode
    : 'bypassPermissions'

  const session = {
    state: { sessionId, messages: [], isStreaming: false, streamingText: '', streamingThinking: '' },
    cwd,
    originalCwd: options.cwd,
    worktreeInfo,
    addDirs: Array.isArray(options.addDirs) ? options.addDirs : [],
    agent: typeof options.agent === 'string' ? options.agent : null,
    binaryOverride: typeof options.agyPath === 'string' ? options.agyPath : null,
    model: initialModel || DEFAULT_AGY_MODEL,
    effort: initialEffortFromModel || DEFAULT_AGY_EFFORT,
    permissionMode,
    acpModeId: 'default',
    suppressNextModeEcho: null,
    modelOptions: null,
    thoughtOptions: [...AGY_SUPPORTED_EFFORTS],
    supportedCommands: [],
    accountInfo: null,
    metadata: makeMetadata({
      model: initialModel || DEFAULT_AGY_MODEL,
      effort: initialEffortFromModel || DEFAULT_AGY_EFFORT,
      permissionMode,
      cwd,
    }),
    startTime: Date.now(),
    isRunning: false,
    isResting: false,
    reloading: false,
    interruptRequested: false,
    abortRequested: false,
    acpSessionId: null,
    client: null,
    currentTurn: null,
    lastUsage: null,
    bufferingHistory: false,
    historyBuffer: [],
    historyPendingUser: '',
    historyPendingThought: '',
    historyPendingText: '',
    pendingPermissions: new Map(),
    pendingAskUser: new Map(),
    title: null,
  }
  sessions.set(sessionId, session)

  if (worktreeInfo) {
    send('claude:worktree-info', sessionId, 'payload', {
      branchName: worktreeInfo.branchName,
      worktreePath: worktreeInfo.worktreePath,
      sourceBranch: worktreeInfo.sourceBranch,
      gitRoot: worktreeInfo.gitRoot,
    })
  }
  if (warning) {
    addMessage(sessionId, { id: `sys-worktree-warn-${sessionId}`, sessionId, role: 'system', content: warning, timestamp: Date.now() })
  }

  try {
    const resumeId = typeof options.sdkSessionId === 'string' && options.sdkSessionId ? options.sdkSessionId : null
    await initializeAndAttachAcp(session, sessionId, {
      mode: resumeId ? 'load' : 'new',
      sdkSessionId: resumeId,
    })
    if (sessions.get(sessionId) !== session) {
      await session.client?.close().catch(() => {})
      session.client = null
      return { ok: false, error: 'session stopped' }
    }
    await applyInitialSessionSettings(
      session,
      sessionId,
      options.model || null,
      options.effort || initialEffortFromModel || null,
      permissionMode,
    )
    if (sessions.get(sessionId) !== session) {
      await session.client?.close().catch(() => {})
      session.client = null
      return { ok: false, error: 'session stopped' }
    }
    const host = hostSessions.get(sessionId)
    if (host) {
      host.permissionMode = session.permissionMode
      host._agyPermissionMode = session.permissionMode
    }
    emitStatus(session, sessionId)
    if (resumeId) {
      send('claude:history', sessionId, 'items', session.state.messages)
    }
    if (options.prompt) {
      await sendAgyMessage({ sessionId, prompt: options.prompt })
    }
    return { ok: true, sessionId }
  } catch (err) {
    await session.client?.close().catch(() => {})
    session.client = null
    if (sessions.get(sessionId) === session) {
      sessions.delete(sessionId)
    }
    const host = hostSessions.get(sessionId)
    if (host && isAgyAgentPreset(host.agentPreset) && !host.options?.cwd) {
      hostSessions.delete(sessionId)
    }
    const message = `Failed to start agy: ${stringifyError(err)}`
    logError(`[agy:${sessionId.slice(0, 8)}] ${message}`)
    send('claude:error', sessionId, 'error', message)
    return { ok: false, error: message }
  }
}

export async function resumeAgySession(params) {
  const sessionId = params?.sessionId
  const sdkSessionId = params?.sdkSessionId
  const options = params?.options || {}
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('agy.resumeSession: missing sessionId')
  if (typeof sdkSessionId !== 'string' || !sdkSessionId) throw new Error('agy.resumeSession: missing sdkSessionId')

  const existing = sessions.get(sessionId)
  if (
    existing
    && existing.acpSessionId === sdkSessionId
    && existing.client
    && !existing.client.closed
    && !existing.client.exited
    && existing.isRunning
  ) {
    logInfo(`[agy:${sessionId.slice(0, 8)}] resumeSession: already attached to live acpSessionId=${sdkSessionId}`)
    return { ok: true, sessionId, sdkSessionId, alreadyLive: true }
  }

  const priorPermissionMode = typeof existing?.permissionMode === 'string' && existing.permissionMode
    ? existing.permissionMode
    : null
  if (existing) {
    cancelPendingPrompts(existing, sessionId)
    await existing.client?.close({ sessionId: existing.acpSessionId }).catch(() => {})
    sessions.delete(sessionId)
  }

  const cwd = typeof options.cwd === 'string' && options.cwd ? options.cwd : process.cwd()
  const { cwd: effectiveCwd, worktreeInfo, warning } = await resolveEffectiveCwd(sessionId, { ...options, cwd })
  const { model: initialModel, effort: initialEffortFromModel } = mapAgyModelAndEffort(options.model, options.effort)
  const host = hostSessions.get(sessionId)
  const hostPermissionMode = typeof host?._agyPermissionMode === 'string' && host._agyPermissionMode
    ? host._agyPermissionMode
    : (typeof host?.permissionMode === 'string' && host.permissionMode && host.permissionMode !== 'default'
        ? host.permissionMode
        : null)
  const permissionMode = typeof options.permissionMode === 'string' && options.permissionMode
    ? options.permissionMode
    : (priorPermissionMode || hostPermissionMode || 'bypassPermissions')

  const session = {
    state: { sessionId, messages: [], isStreaming: false, streamingText: '', streamingThinking: '' },
    cwd: effectiveCwd,
    originalCwd: cwd,
    worktreeInfo,
    addDirs: Array.isArray(options.addDirs) ? options.addDirs : [],
    agent: typeof options.agent === 'string' ? options.agent : null,
    binaryOverride: typeof options.agyPath === 'string' ? options.agyPath : null,
    model: initialModel || DEFAULT_AGY_MODEL,
    effort: initialEffortFromModel || DEFAULT_AGY_EFFORT,
    permissionMode,
    acpModeId: 'default',
    suppressNextModeEcho: null,
    modelOptions: null,
    thoughtOptions: [...AGY_SUPPORTED_EFFORTS],
    supportedCommands: [],
    accountInfo: null,
    metadata: makeMetadata({
      model: initialModel || DEFAULT_AGY_MODEL,
      effort: initialEffortFromModel || DEFAULT_AGY_EFFORT,
      permissionMode,
      cwd: effectiveCwd,
      sdkSessionId,
    }),
    startTime: Date.now(),
    isRunning: false,
    isResting: false,
    reloading: false,
    interruptRequested: false,
    abortRequested: false,
    acpSessionId: sdkSessionId,
    client: null,
    currentTurn: null,
    lastUsage: null,
    bufferingHistory: false,
    historyBuffer: [],
    historyPendingUser: '',
    historyPendingThought: '',
    historyPendingText: '',
    pendingPermissions: new Map(),
    pendingAskUser: new Map(),
    title: null,
  }
  sessions.set(sessionId, session)

  if (worktreeInfo) {
    send('claude:worktree-info', sessionId, 'payload', {
      branchName: worktreeInfo.branchName,
      worktreePath: worktreeInfo.worktreePath,
      sourceBranch: worktreeInfo.sourceBranch,
      gitRoot: worktreeInfo.gitRoot,
    })
  }
  if (warning) {
    addMessage(sessionId, { id: `sys-worktree-warn-${sessionId}`, sessionId, role: 'system', content: warning, timestamp: Date.now() })
  }

  send('claude:resume-loading', sessionId, 'loading', true)
  try {
    await initializeAndAttachAcp(session, sessionId, { mode: 'load', sdkSessionId })
    if (sessions.get(sessionId) !== session) {
      await session.client?.close().catch(() => {})
      session.client = null
      send('claude:resume-loading', sessionId, 'loading', false)
      return { ok: false, error: 'session stopped' }
    }
    await applyInitialSessionSettings(
      session,
      sessionId,
      options.model || null,
      options.effort || initialEffortFromModel || null,
      permissionMode,
    )
    if (sessions.get(sessionId) !== session) {
      await session.client?.close().catch(() => {})
      session.client = null
      send('claude:resume-loading', sessionId, 'loading', false)
      return { ok: false, error: 'session stopped' }
    }
    const items = session.state.messages
    const liveHost = hostSessions.get(sessionId)
    if (liveHost) {
      liveHost.permissionMode = session.permissionMode
      liveHost._agyPermissionMode = session.permissionMode
    }
    send('claude:history', sessionId, 'items', items)
    emitStatus(session, sessionId)
    send('claude:resume-loading', sessionId, 'loading', false)
    return { ok: true, found: true, sessionId, sdkSessionId: session.acpSessionId, items }
  } catch (err) {
    await session.client?.close().catch(() => {})
    session.client = null
    if (sessions.get(sessionId) === session) {
      sessions.delete(sessionId)
    }
    const host = hostSessions.get(sessionId)
    if (host && isAgyAgentPreset(host.agentPreset) && !host.options?.cwd) {
      hostSessions.delete(sessionId)
    }
    send('claude:resume-loading', sessionId, 'loading', false)
    const msg = stringifyError(err)
    if (err?.code === -32002 || /session not found/i.test(msg)) {
      logWarn(`[agy:${sessionId.slice(0, 8)}] resumeSession stale sdkSessionId=${sdkSessionId}: ${msg}`)
      send('claude:status', sessionId, 'meta', makeMetadata({ cwd: effectiveCwd, sdkSessionId: null, permissionMode }))
      return { ok: true, sessionId, stale: true, requestedSdkSessionId: sdkSessionId }
    }
    logError(`[agy:${sessionId.slice(0, 8)}] resumeSession failed: ${msg}`)
    send('claude:error', sessionId, 'error', `Failed to resume agy session: ${msg}`)
    throw new Error(`Failed to resume agy session: ${msg}`)
  }
}

export async function clientResumeAgySession(params) {
  const sessionId = params?.sessionId
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('agy.clientResume: missing sessionId')
  const existing = sessions.get(sessionId)
  const requestedSdkSessionId = typeof params?.sdkSessionId === 'string' ? params.sdkSessionId : ''
  const sdkSessionId = existing?.acpSessionId || requestedSdkSessionId
  if (!sdkSessionId) throw new Error('agy.clientResume: missing sdkSessionId')

  if (existing) {
    if (params?.options?.historyBefore !== undefined) {
      return { ok: true, sessionId, sdkSessionId, items: [], hasMore: false, existed: true, alreadyLive: !!existing.isRunning }
    }
    const items = Array.isArray(existing.state.messages) ? existing.state.messages : []
    send('claude:resume-loading', sessionId, 'loading', true)
    send('claude:history', sessionId, 'items', items)
    emitStatus(existing, sessionId)
    send('claude:resume-loading', sessionId, 'loading', false)
    return {
      ok: true,
      found: true,
      sessionId,
      sdkSessionId,
      items,
      existed: true,
      alreadyLive: !!existing.isRunning,
    }
  }

  if (params?.options?.historyBefore !== undefined) {
    throw new Error('Resume the session before loading older history')
  }
  return resumeAgySession({ ...params, sdkSessionId })
}

function buildAgyPromptBlocks(prompt, images) {
  const blocks = []
  if (Array.isArray(images)) {
    for (const img of images) {
      if (typeof img !== 'string') continue
      const m = img.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i)
      if (!m) continue
      if (m[2].length > 20 * 1024 * 1024) continue
      blocks.push({ type: 'image', data: m[2], mimeType: m[1] })
    }
  }
  blocks.push({ type: 'text', text: prompt })
  return blocks
}

function emitAgyUserEcho(params, sessionId, prompt, images) {
  if (params?.suppressUserEcho === true || params?._suppressUserEcho === true) return
  let content = typeof params?.displayPrompt === 'string' ? params.displayPrompt : null
  if (content === null) {
    const count = Array.isArray(images) ? images.length : 0
    const imageNote = count > 0 ? `\n[${count} image${count > 1 ? 's' : ''} attached]` : ''
    content = `${prompt || ''}${imageNote}`.replace(/^\n/, '')
  }
  addMessage(sessionId, {
    id: typeof params?.clientMessageId === 'string' && params.clientMessageId
      ? params.clientMessageId
      : `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    sessionId,
    role: 'user',
    content: content || ' ',
    timestamp: Date.now(),
  })
}

export async function sendAgyMessage(params, onAccepted) {
  const sessionId = params?.sessionId
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('agy.sendMessage: missing sessionId')
  const session = sessions.get(sessionId)
  if (!session) return { ok: false, error: 'Agy session not started' }
  if (session.reloading) throw new Error('Session is reloading; wait before sending a message')

  let prompt = typeof params?.prompt === 'string' ? params.prompt.trim() : ''
  const images = Array.isArray(params?.images) ? params.images : []
  if (!prompt && images.length > 0) prompt = 'Please analyze the attached image.'
  if (!prompt) return { ok: false, error: 'empty prompt' }

  if (session.isResting || !session.client || session.client.closed || session.client.exited) {
    let woke = false
    try {
      woke = await wakeAgySession({ sessionId })
    } catch (err) {
      if (sessions.get(sessionId) !== session) return { ok: false, error: 'session stopped' }
      throw err
    }
    if (!woke) {
      return { ok: false, error: 'session stopped' }
    }
  }
  if (sessions.get(sessionId) !== session) {
    return { ok: false, error: 'session stopped' }
  }
  if (session.reloading) {
    return { ok: false, cancelled: true }
  }
  if (!session.client || session.client.closed || session.client.exited || !session.acpSessionId) {
    return { ok: false, error: 'Agy ACP process is not running' }
  }

  emitAgyUserEcho(params, sessionId, prompt, images)

  const startedAt = Date.now()
  const turnId = `agy-turn-${startedAt}-${Math.random().toString(36).slice(2, 7)}`
  const turn = {
    id: turnId,
    startedAt,
    turnText: '',
    turnThinking: '',
    lastAssistantText: '',
    seenToolIds: new Set(),
    gotFirstToken: false,
    firstTokenAt: null,
    settled: false,
  }
  session.currentTurn = turn
  session.isRunning = true
  session.interruptRequested = false
  session.abortRequested = false
  session.state.isStreaming = true
  session.state.streamingText = ''
  session.state.streamingThinking = ''
  setRuntimeStatus(session, sessionId, 'waiting_for_api', 'Still waiting for Antigravity API response.')

  const promptBlocks = buildAgyPromptBlocks(prompt, images)
  const rpcPromise = session.client.rpc('session/prompt', {
    sessionId: session.acpSessionId,
    prompt: promptBlocks,
  }, 0)

  // Acknowledge receipt immediately once session/prompt is dispatched so
  // claude.sendMessage returns without blocking on multi-minute turns.
  if (typeof onAccepted === 'function') onAccepted()

  try {
    const result = await rpcPromise
    if (sessions.get(sessionId) !== session || session.currentTurn !== turn) {
      return { ok: false, cancelled: true }
    }

    flushTurnAssistantSegment(session, sessionId)
    const usage = result?.usage && typeof result.usage === 'object' ? result.usage : null
    if (usage) {
      const turnInput = Number(usage.inputTokens || 0)
      const turnOutput = Number(usage.outputTokens || 0)
      const turnCacheRead = Number(usage.cachedReadTokens || 0)
      const turnCacheWrite = Number(usage.cachedWriteTokens || 0)
      session.metadata.inputTokens = turnInput
      session.metadata.outputTokens = turnOutput
      session.metadata.cacheReadTokens = turnCacheRead
      session.metadata.cacheCreationTokens = turnCacheWrite
      session.metadata.totalInputTokens = (session.metadata.totalInputTokens || 0) + turnInput + turnCacheRead + turnCacheWrite
      session.metadata.totalOutputTokens = (session.metadata.totalOutputTokens || 0) + turnOutput
      if (!session.metadata.contextTokens && (turnInput || turnCacheRead)) {
        session.metadata.contextTokens = turnInput + turnCacheRead
      }
      session.lastUsage = {
        model: session.model,
        totalTokens: session.metadata.contextTokens || (turnInput + turnCacheRead + turnOutput),
        input_tokens: turnInput,
        output_tokens: turnOutput,
        cache_creation_input_tokens: turnCacheWrite,
        cache_read_input_tokens: turnCacheRead,
      }
    }
    session.metadata.numTurns += 1
    session.metadata.durationMs = Date.now() - (session.startTime || startedAt)
    session.metadata.lastTurnDurationMs = Date.now() - startedAt
    if (turn.firstTokenAt) {
      session.metadata.lastTurnFirstTokenMs = turn.firstTokenAt - startedAt
    }

    clearRuntimeStatus(session)
    session.isRunning = false
    session.state.isStreaming = false
    session.state.streamingText = ''
    session.state.streamingThinking = ''
    emitStatus(session, sessionId)

    const stopReason = result?.stopReason || 'end_turn'
    if (stopReason === 'cancelled' || session.interruptRequested || session.abortRequested) {
      const reason = session.abortRequested ? 'aborted' : 'interrupted'
      session.interruptRequested = false
      session.abortRequested = false
      if (!turn.settled) {
        turn.settled = true
        send('claude:turn-end', sessionId, 'payload', {
          reason,
          sdkSessionId: session.acpSessionId,
          turnId,
        })
      }
      return { ok: true, interrupted: reason === 'interrupted', aborted: reason === 'aborted' }
    }

    const finalText = turn.lastAssistantText || ''
    send('claude:result', sessionId, 'result', {
      subtype: 'success',
      result: finalText || undefined,
      totalCost: session.metadata.totalCost,
      num_turns: session.metadata.numTurns,
      stop_reason: stopReason,
    })
    if (!turn.settled) {
      turn.settled = true
      send('claude:turn-end', sessionId, 'payload', {
        reason: 'completed',
        result: finalText || undefined,
        sdkSessionId: session.acpSessionId,
        turnId,
      })
    }
    return { ok: true }
  } catch (err) {
    if (sessions.get(sessionId) !== session || session.currentTurn !== turn) {
      return { ok: false, cancelled: true }
    }
    clearRuntimeStatus(session)
    session.isRunning = false
    session.state.isStreaming = false
    session.state.streamingText = ''
    session.state.streamingThinking = ''
    emitStatus(session, sessionId)

    if (session.abortRequested) {
      session.abortRequested = false
      if (!turn.settled) {
        turn.settled = true
        send('claude:turn-end', sessionId, 'payload', { reason: 'aborted', sdkSessionId: session.acpSessionId, turnId })
      }
      return { ok: true, aborted: true }
    }
    if (session.interruptRequested) {
      session.interruptRequested = false
      if (!turn.settled) {
        turn.settled = true
        send('claude:turn-end', sessionId, 'payload', { reason: 'interrupted', sdkSessionId: session.acpSessionId, turnId })
      }
      return { ok: true, interrupted: true }
    }

    const tail = session.client?.getStderrTail?.() || ''
    const rawMsg = stringifyError(err)
    const errMsg = tail && !rawMsg.includes(tail) && /exited|closed|spawn/i.test(rawMsg)
      ? `${rawMsg}\n\n${tail}`
      : rawMsg
    logError(`[agy:${sessionId.slice(0, 8)}] turn error: ${errMsg}`)
    send('claude:error', sessionId, 'error', errMsg)
    if (!turn.settled) {
      turn.settled = true
      send('claude:turn-end', sessionId, 'payload', {
        reason: 'error',
        error: errMsg,
        sdkSessionId: session.acpSessionId,
        turnId,
      })
    }
    return { ok: false, error: errMsg }
  } finally {
    if (session.currentTurn === turn) {
      session.currentTurn = null
      session.interruptRequested = false
      session.abortRequested = false
    }
  }
}

export async function interruptAgyTurn(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  const host = hostSessions.get(sessionId)
  cancelPendingSends(host)
  if (!session || !session.isRunning || !session.client || session.client.closed || session.client.exited || !session.acpSessionId) {
    return { ok: false, error: 'no active turn to interrupt' }
  }
  session.interruptRequested = true
  cancelPendingPrompts(session, sessionId)
  session.client.notify('session/cancel', { sessionId: session.acpSessionId })
  return { ok: true }
}

export async function abortAgySession(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  const host = hostSessions.get(sessionId)
  cancelPendingSends(host)
  if (!session) return { ok: true }

  cancelPendingPrompts(session, sessionId)
  session.abortRequested = true
  clearRuntimeStatus(session)
  session.isRunning = false
  session.state.isStreaming = false
  session.state.streamingText = ''
  session.state.streamingThinking = ''

  if (session.client && !session.client.closed && !session.client.exited && session.acpSessionId) {
    session.client.notify('session/cancel', { sessionId: session.acpSessionId })
  }

  const turn = session.currentTurn
  if (turn && !turn.settled) {
    turn.settled = true
    send('claude:turn-end', sessionId, 'payload', {
      reason: 'aborted',
      sdkSessionId: session.acpSessionId,
      turnId: turn.id,
    })
  } else if (!turn) {
    send('claude:turn-end', sessionId, 'payload', {
      reason: 'aborted',
      sdkSessionId: session.acpSessionId,
    })
  }
  emitStatus(session, sessionId)

  // Close the ACP process if a turn is stuck or on explicit hard abort; next
  // sendMessage will transparently re-attach via session/resume or session/new.
  const client = session.client
  if (client && !client.closed && !client.exited) {
    session.client = null
    await client.close({ sessionId: session.acpSessionId }).catch(() => {})
  }
  if (!turn) {
    session.interruptRequested = false
    session.abortRequested = false
  }
  return { ok: true }
}

export async function stopAgySession(params) {
  const sessionId = params?.sessionId
  const host = hostSessions.get(sessionId)
  cancelPendingSends(host)
  if (host) host.sendQueue = null
  const session = sessions.get(sessionId)
  if (!session) {
    if (host && isAgyAgentPreset(host.agentPreset)) {
      hostSessions.delete(sessionId)
    }
    return { ok: true, existed: false }
  }
  cancelPendingPrompts(session, sessionId)
  session.isRunning = false
  session.state.isStreaming = false
  const client = session.client
  session.client = null
  sessions.delete(sessionId)
  hostSessions.delete(sessionId)
  if (client) {
    await client.close({ sessionId: session.acpSessionId }).catch(() => {})
  }
  return { ok: true, existed: true }
}

export async function resetAgySession(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  if (!session) return false
  if (session.reloading) throw new Error('Session is already reloading')
  session.reloading = true
  const host = hostSessions.get(sessionId)
  cancelPendingSends(host)
  if (host) {
    host.runtimeGeneration = (host.runtimeGeneration || 0) + 1
    host.reloading = true
    host.sendQueue = null
  }
  cancelPendingPrompts(session, sessionId)
  const oldClient = session.client
  const oldAcpId = session.acpSessionId
  session.client = null
  session.acpSessionId = null
  session.isRunning = false
  session.isResting = false
  session.interruptRequested = false
  session.abortRequested = false
  session.currentTurn = null
  session.lastUsage = null
  session.state = { sessionId, messages: [], isStreaming: false, streamingText: '', streamingThinking: '' }
  session.metadata = makeMetadata({
    model: session.model,
    effort: session.effort,
    permissionMode: session.permissionMode,
    cwd: session.cwd,
    sdkSessionId: null,
  })
  const targetModel = session.model
  const targetEffort = session.effort
  const targetPermissionMode = session.permissionMode
  try {
    if (oldClient) {
      await oldClient.close({ sessionId: oldAcpId }).catch(() => {})
    }
    if (sessions.get(sessionId) !== session) return false
    if (session.client) {
      const strayClient = session.client
      session.client = null
      await strayClient.close({ sessionId: session.acpSessionId }).catch(() => {})
      if (sessions.get(sessionId) !== session) return false
    }
    try {
      await initializeAndAttachAcp(session, sessionId, { mode: 'new' })
      if (sessions.get(sessionId) !== session) {
        await session.client?.close().catch(() => {})
        session.client = null
        return false
      }
      await applyInitialSessionSettings(session, sessionId, targetModel, targetEffort, targetPermissionMode)
      if (sessions.get(sessionId) !== session) {
        await session.client?.close().catch(() => {})
        session.client = null
        return false
      }
    } catch (err) {
      await session.client?.close().catch(() => {})
      session.client = null
      if (sessions.get(sessionId) !== session) return false
      session.model = targetModel
      session.effort = targetEffort
      session.permissionMode = targetPermissionMode
      session.metadata.model = targetModel
      session.metadata.effort = targetEffort
      session.metadata.permissionMode = targetPermissionMode
      logWarn(`[agy:${sessionId.slice(0, 8)}] resetSession respawn failed: ${stringifyError(err)}`)
    }
    if (sessions.get(sessionId) !== session) return false
    sendEvent('claude:session-reset', { sessionId })
    emitStatus(session, sessionId)
    return true
  } finally {
    session.reloading = false
    if (host && hostSessions.get(sessionId) === host) {
      host.reloading = false
    }
  }
}

export async function reloadAgySession(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not started')
  if (session.reloading) throw new Error('Session is already reloading')
  session.reloading = true
  const host = hostSessions.get(sessionId)
  cancelPendingSends(host)
  if (host) {
    host.runtimeGeneration = (host.runtimeGeneration || 0) + 1
    host.reloading = true
    host.sendQueue = null
  }
  const hadWork = session.isRunning || session.state.isStreaming
  cancelPendingPrompts(session, sessionId)
  if (session.state.streamingText || session.state.streamingThinking) {
    addMessage(sessionId, {
      id: `assistant-reload-${Date.now()}`,
      sessionId,
      role: 'assistant',
      content: session.state.streamingText || '',
      ...(session.state.streamingThinking ? { thinking: session.state.streamingThinking } : {}),
      timestamp: Date.now(),
    })
  }
  session.state.streamingText = ''
  session.state.streamingThinking = ''
  session.isRunning = false
  session.state.isStreaming = false
  if (hadWork) {
    if (session.currentTurn) session.currentTurn.settled = true
    send('claude:turn-end', sessionId, 'payload', {
      reason: 'aborted',
      sdkSessionId: session.acpSessionId,
      turnId: session.currentTurn?.id,
    })
  }
  session.currentTurn = null
  session.interruptRequested = false
  session.abortRequested = false
  setRuntimeStatus(session, sessionId, 'reloading', 'Stopping the current agent and restarting.')
  send('claude:resume-loading', sessionId, 'loading', true)
  const targetModel = session.model
  const targetEffort = session.effort
  const targetPermissionMode = session.permissionMode
  try {
    const oldClient = session.client
    session.client = null
    if (oldClient) {
      await oldClient.close({ sessionId: session.acpSessionId }).catch(() => {})
    }
    if (sessions.get(sessionId) !== session) {
      return { ok: false, error: 'session stopped' }
    }
    const mode = session.acpSessionId ? 'resume' : 'new'
    try {
      await initializeAndAttachAcp(session, sessionId, { mode, sdkSessionId: session.acpSessionId })
    } catch (err) {
      await session.client?.close().catch(() => {})
      session.client = null
      if (sessions.get(sessionId) !== session) {
        return { ok: false, error: 'session stopped' }
      }
      if (mode === 'resume') {
        logWarn(`[agy:${sessionId.slice(0, 8)}] reloadSession resume failed, falling back to session/new: ${stringifyError(err)}`)
        try {
          await initializeAndAttachAcp(session, sessionId, { mode: 'new' })
        } catch (fallbackErr) {
          await session.client?.close().catch(() => {})
          session.client = null
          if (sessions.get(sessionId) !== session) {
            return { ok: false, error: 'session stopped' }
          }
          throw fallbackErr
        }
      } else {
        throw err
      }
    }
    if (sessions.get(sessionId) !== session) {
      await session.client?.close().catch(() => {})
      session.client = null
      return { ok: false, error: 'session stopped' }
    }
    await applyInitialSessionSettings(session, sessionId, targetModel, targetEffort, targetPermissionMode)
    if (sessions.get(sessionId) !== session) {
      await session.client?.close().catch(() => {})
      session.client = null
      return { ok: false, error: 'session stopped' }
    }
    session.isResting = false
    return { ok: true, sessionId, sdkSessionId: session.acpSessionId ?? null, deferred: false }
  } finally {
    session.reloading = false
    if (host && hostSessions.get(sessionId) === host) host.reloading = false
    if (sessions.get(sessionId) === session) {
      clearRuntimeStatus(session)
      emitStatus(session, sessionId)
      send('claude:resume-loading', sessionId, 'loading', false)
    }
  }
}

export async function restAgySession(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  if (!session) return false
  const host = hostSessions.get(sessionId)
  cancelPendingSends(host)
  const hadWork = session.isRunning || session.state.isStreaming || Boolean(session.currentTurn)
  cancelPendingPrompts(session, sessionId)
  if (hadWork && session.client && !session.client.closed && session.acpSessionId) {
    session.client.notify('session/cancel', { sessionId: session.acpSessionId })
  }
  clearRuntimeStatus(session)
  session.isRunning = false
  session.state.isStreaming = false
  session.state.streamingText = ''
  session.state.streamingThinking = ''
  if (hadWork) {
    session.abortRequested = true
    if (session.currentTurn && !session.currentTurn.settled) {
      session.currentTurn.settled = true
      send('claude:turn-end', sessionId, 'payload', {
        reason: 'aborted',
        sdkSessionId: session.acpSessionId,
        turnId: session.currentTurn.id,
      })
    }
  }
  session.currentTurn = null
  session.interruptRequested = false
  session.abortRequested = false
  session.isResting = true
  const oldClient = session.client
  session.client = null
  if (oldClient) {
    await oldClient.close({ sessionId: session.acpSessionId }).catch(() => {})
  }
  addMessage(sessionId, {
    id: `sys-rest-${Date.now()}`,
    sessionId,
    role: 'system',
    content: 'Session is resting. Send a message to wake it up.',
    timestamp: Date.now(),
  })
  emitStatus(session, sessionId)
  return true
}

export async function wakeAgySession(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  if (!session || session.reloading) return false
  session.isResting = false
  if (!session.client || session.client.closed || session.client.exited) {
    const targetModel = session.model
    const targetEffort = session.effort
    const targetPermissionMode = session.permissionMode
    const mode = session.acpSessionId ? 'resume' : 'new'
    try {
      await initializeAndAttachAcp(session, sessionId, { mode, sdkSessionId: session.acpSessionId })
    } catch (err) {
      if (!session.reloading) {
        await session.client?.close().catch(() => {})
        session.client = null
      }
      if (sessions.get(sessionId) !== session || session.reloading) {
        return false
      }
      if (mode === 'resume') {
        logWarn(`[agy:${sessionId.slice(0, 8)}] wakeSession resume failed, falling back to session/new: ${stringifyError(err)}`)
        try {
          await initializeAndAttachAcp(session, sessionId, { mode: 'new' })
        } catch (fallbackErr) {
          if (!session.reloading) {
            await session.client?.close().catch(() => {})
            session.client = null
          }
          if (sessions.get(sessionId) !== session || session.reloading) {
            return false
          }
          throw fallbackErr
        }
      } else {
        throw err
      }
    }
    if (sessions.get(sessionId) !== session || session.reloading) {
      if (!session.reloading) {
        await session.client?.close().catch(() => {})
        session.client = null
      }
      return false
    }
    await applyInitialSessionSettings(session, sessionId, targetModel, targetEffort, targetPermissionMode)
    if (sessions.get(sessionId) !== session || session.reloading) {
      if (!session.reloading) {
        await session.client?.close().catch(() => {})
        session.client = null
      }
      return false
    }
    emitStatus(session, sessionId)
  }
  return true
}

export function isAgyResting(params) {
  return sessions.get(params?.sessionId)?.isResting === true
}

export async function setAgyModel(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  if (!session || typeof params?.model !== 'string' || !params.model.trim()) return false
  const { model: baseModel, effort: suffixEffort } = mapAgyModelAndEffort(params.model, undefined, session)

  const client = session.client
  if (client && !client.closed && !client.exited && session.acpSessionId) {
    const prevModel = session.model
    const prevMetaModel = session.metadata.model
    const prevEffort = session.effort
    const prevMetaEffort = session.metadata.effort
    const prevThoughtOptions = session.thoughtOptions ? [...session.thoughtOptions] : null
    const prevModelOptions = session.modelOptions ? session.modelOptions.map(m => ({ ...m })) : null
    const prevEffortUnsupported = session.effortUnsupported === true
    let res
    try {
      res = await client.rpc('session/set_config_option', {
        sessionId: session.acpSessionId,
        configId: 'model',
        value: baseModel,
      })
    } catch (err) {
      session.model = prevModel
      session.metadata.model = prevMetaModel
      session.effort = prevEffort
      session.metadata.effort = prevMetaEffort
      session.thoughtOptions = prevThoughtOptions
      session.modelOptions = prevModelOptions
      session.effortUnsupported = prevEffortUnsupported
      throw err
    }
    if (sessions.get(sessionId) !== session) return false
    session.model = baseModel
    session.metadata.model = baseModel
    if (res?.configOptions) applyConfigOptions(session, null, res.configOptions)
    if (suffixEffort && !session.effortUnsupported && session.client === client && !client.closed && !client.exited && session.acpSessionId) {
      const clamped = normalizeAgyEffort(suffixEffort, session.thoughtOptions)
      const effRes = await client.rpc('session/set_config_option', {
        sessionId: session.acpSessionId,
        configId: 'thought_level',
        value: clamped,
      }).catch(() => null)
      if (sessions.get(sessionId) !== session) return false
      if (effRes) {
        session.effort = clamped
        session.metadata.effort = clamped
        if (effRes.configOptions) applyConfigOptions(session, null, effRes.configOptions)
      }
    }
  } else {
    session.model = baseModel
    session.metadata.model = baseModel
    if (suffixEffort) {
      session.effort = normalizeAgyEffort(suffixEffort, session.thoughtOptions)
      session.metadata.effort = session.effort
    }
  }

  if (sessions.get(sessionId) !== session) return false
  emitStatus(session, sessionId)
  return true
}

export async function setAgyEffort(params) {
  const sessionId = params?.sessionId
  const session = sessions.get(sessionId)
  if (!session || typeof params?.effort !== 'string') return false
  const clamped = normalizeAgyEffort(params.effort, session.thoughtOptions)

  const client = session.client
  if (client && !client.closed && !client.exited && session.acpSessionId) {
    if (session.effortUnsupported === true) {
      // The active model has a fixed thinking level; agy would reject the change.
      return false
    }
    const prevEffort = session.effort
    const prevMetaEffort = session.metadata.effort
    const prevThoughtOptions = session.thoughtOptions ? [...session.thoughtOptions] : null
    let res
    try {
      res = await client.rpc('session/set_config_option', {
        sessionId: session.acpSessionId,
        configId: 'thought_level',
        value: clamped,
      })
    } catch (err) {
      session.effort = prevEffort
      session.metadata.effort = prevMetaEffort
      session.thoughtOptions = prevThoughtOptions
      throw err
    }
    if (sessions.get(sessionId) !== session) return false
    session.effort = clamped
    session.metadata.effort = clamped
    if (res?.configOptions) applyConfigOptions(session, null, res.configOptions)
  } else {
    session.effort = clamped
    session.metadata.effort = clamped
  }

  if (sessions.get(sessionId) !== session) return false
  emitStatus(session, sessionId)
  return true
}

export async function setAgyPermissionMode(params) {
  const sessionId = params?.sessionId
  const mode = params?.mode
  const session = sessions.get(sessionId)
  if (!session || typeof mode !== 'string') return false

  const client = session.client
  if (client && !client.closed && !client.exited && session.acpSessionId) {
    const prevMode = session.permissionMode
    const prevMetaMode = session.metadata.permissionMode
    const prevAcpModeId = session.acpModeId
    const host = hostSessions.get(sessionId)
    const prevHostMode = host?.permissionMode
    const prevHostAgyMode = host?._agyPermissionMode
    const acpMode = mapBatPermissionModeToAgy(mode)
    session.suppressNextModeEcho = acpMode
    try {
      await client.rpc('session/set_mode', {
        sessionId: session.acpSessionId,
        modeId: acpMode,
      })
      if (sessions.get(sessionId) !== session) return false
      session.acpModeId = acpMode
    } catch (err) {
      session.suppressNextModeEcho = null
      session.permissionMode = prevMode
      session.metadata.permissionMode = prevMetaMode
      session.acpModeId = prevAcpModeId
      if (host && prevHostMode !== undefined) {
        host.permissionMode = prevHostMode
      }
      if (host && prevHostAgyMode !== undefined) {
        host._agyPermissionMode = prevHostAgyMode
      }
      throw err
    }
  }

  if (sessions.get(sessionId) !== session) return false
  session.permissionMode = mode
  session.metadata.permissionMode = mode
  const host = hostSessions.get(sessionId)
  if (host) {
    host.permissionMode = mode
    host._agyPermissionMode = mode
    saveSessionConfig(sessionId, host)
  }

  send('claude:modeChange', sessionId, 'mode', mode)
  emitStatus(session, sessionId)
  return true
}

export async function resolveAgyPermission(params) {
  const sessionId = params?.sessionId
  const toolUseId = params?.toolUseId
  const result = params?.result
  if (typeof sessionId !== 'string' || !sessionId) return false
  if (typeof toolUseId !== 'string' || !toolUseId) return false
  const session = sessions.get(sessionId)
  if (!session) return false
  const pending = session.pendingPermissions.get(toolUseId)
  if (!pending) {
    send('claude:permission-resolved', sessionId, 'toolUseId', toolUseId)
    return false
  }
  session.pendingPermissions.delete(toolUseId)

  let acpOutcome
  const explicitOptionId = typeof params?.optionId === 'string' && params.optionId
    ? params.optionId
    : (typeof result?.optionId === 'string' && result.optionId ? result.optionId : null)

  if (explicitOptionId) {
    acpOutcome = { outcome: { outcome: 'selected', optionId: explicitOptionId } }
  } else if (result?.behavior === 'allow') {
    const preferAlways = Boolean(
      result.dontAskAgain
      || (Array.isArray(result.updatedPermissions) && result.updatedPermissions.length > 0),
    )
    const optionId = pickPermissionOptionId(
      pending.options,
      preferAlways ? ['allow_always', 'allow_once'] : ['allow_once', 'allow_always'],
    ) || pending.options.find(o => o?.optionId === 'allow')?.optionId || 'allow'
    acpOutcome = { outcome: { outcome: 'selected', optionId } }
  } else {
    const denyId = pickPermissionOptionId(pending.options, ['reject_once', 'reject_always'])
      || pending.options.find(o => o?.optionId === 'deny')?.optionId
    acpOutcome = denyId
      ? { outcome: { outcome: 'selected', optionId: denyId } }
      : { outcome: { outcome: 'cancelled' } }
  }

  try { pending.resolve(acpOutcome) } catch { /* ignore */ }
  send('claude:permission-resolved', sessionId, 'toolUseId', toolUseId)
  return true
}

export async function resolveAgyAskUser(params) {
  const sessionId = params?.sessionId
  const toolUseId = params?.toolUseId
  const answers = params?.answers
  if (typeof sessionId !== 'string' || !sessionId) return false
  if (typeof toolUseId !== 'string' || !toolUseId) return false
  const session = sessions.get(sessionId)
  if (!session) return false
  const pending = session.pendingAskUser.get(toolUseId)
  if (!pending) {
    send('claude:ask-user-resolved', sessionId, 'toolUseId', toolUseId)
    return false
  }
  session.pendingAskUser.delete(toolUseId)
  try { pending.resolve({ answers }) } catch { /* ignore */ }
  send('claude:ask-user-resolved', sessionId, 'toolUseId', toolUseId)
  return true
}

function firstPendingData(pending) {
  if (!(pending instanceof Map)) return null
  for (const entry of pending.values()) {
    if (entry?.data) return entry.data
  }
  return null
}

export function getAgySessionState(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  if (!session) return null
  return {
    ...session.state,
    active: true,
    permissionMode: session.permissionMode ?? 'bypassPermissions',
    model: session.model ?? null,
    effort: session.effort ?? null,
    ultracode: false,
    meta: { ...session.metadata },
    pendingAskUser: firstPendingData(session.pendingAskUser),
    pendingPermission: firstPendingData(session.pendingPermissions),
  }
}

export function getAgySessionMeta(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  return session ? { ...session.metadata } : null
}

export function getAgyContextUsage(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  if (!session) return null
  const u = session.lastUsage
  const totalTokens = session.metadata.contextTokens || u?.totalTokens || 0
  if (!totalTokens && !u) return null
  const maxTokens = session.metadata.contextWindow || DEFAULT_AGY_CONTEXT_WINDOW
  const percentage = maxTokens > 0 ? Math.round((totalTokens / maxTokens) * 100) : 0
  return {
    categories: [{ name: 'Context', tokens: totalTokens, color: '#8B5CF6' }],
    totalTokens,
    maxTokens,
    percentage,
    model: session.model || 'unknown',
    apiUsage: {
      input_tokens: u?.input_tokens ?? session.metadata.inputTokens ?? 0,
      output_tokens: u?.output_tokens ?? session.metadata.outputTokens ?? 0,
      cache_creation_input_tokens: u?.cache_creation_input_tokens ?? session.metadata.cacheCreationTokens ?? 0,
      cache_read_input_tokens: u?.cache_read_input_tokens ?? session.metadata.cacheReadTokens ?? 0,
    },
  }
}

export function getAgySupportedModels(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  if (session?.modelOptions?.length) return session.modelOptions.map(m => ({ ...m }))
  if (discoveredModels?.length) return discoveredModels.map(m => ({ ...m }))
  return AGY_BUILTIN_MODELS.map(m => ({ ...m, source: 'builtin' }))
}

export function getAgySupportedEfforts(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  if (session?.effortUnsupported === true) return []
  if (session?.thoughtOptions?.length) return [...session.thoughtOptions]
  return [...AGY_SUPPORTED_EFFORTS]
}

export function getAgySupportedCommands(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  return Array.isArray(session?.supportedCommands) ? [...session.supportedCommands] : []
}

export function getAgyAccountInfo(params) {
  const sessionId = String(params?.sessionId ?? '')
  const session = sessions.get(sessionId)
  if (session?.accountInfo) return { ...session.accountInfo }
  if (lastAccountInfo) return { ...lastAccountInfo }
  return null
}

export async function listAgySessions(cwd = '') {
  const targetCwd = normalizeCwdForMatch(cwd)
  if (!targetCwd) return []

  // Reuse an already-running ACP client when available to avoid spawning.
  let reusableClient = null
  for (const s of sessions.values()) {
    if (s.client && !s.client.closed && !s.client.exited) {
      reusableClient = s.client
      break
    }
  }

  let ephemeralClient = null
  try {
    let client = reusableClient
    if (!client) {
      ephemeralClient = new AgyAcpClient({ cwd: targetCwd, env: process.env })
      ephemeralClient.start()
      await ephemeralClient.rpc('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'better-agent-terminal', version: '1.0.0' },
      }, 15_000)
      client = ephemeralClient
    }
    // agy matches `cwd` literally, so a session created under `/var/...` is not
    // found when queried as `/private/var/...` (macOS symlinks). Query both the
    // given path and its realpath, then de-duplicate.
    const candidateCwds = [targetCwd]
    const realTarget = realpathForMatch(targetCwd)
    if (realTarget && realTarget !== targetCwd) candidateCwds.push(realTarget)
    const acceptedCwds = new Set(candidateCwds)
    const rawList = []
    const seenIds = new Set()
    for (const queryCwd of candidateCwds) {
      const res = await client.rpc('session/list', { cwd: queryCwd }, 15_000)
      for (const entry of Array.isArray(res?.sessions) ? res.sessions : []) {
        if (!entry || typeof entry.sessionId !== 'string' || seenIds.has(entry.sessionId)) continue
        seenIds.add(entry.sessionId)
        rawList.push(entry)
      }
    }
    const results = []
    for (const entry of rawList) {
      if (!entry || typeof entry.sessionId !== 'string' || !entry.sessionId) continue
      const entryCwd = normalizeCwdForMatch(entry.cwd)
      if (!entryCwd) continue
      if (!acceptedCwds.has(entryCwd) && !acceptedCwds.has(realpathForMatch(entryCwd))) continue
      const parsedTs = typeof entry.updatedAt === 'string' ? Date.parse(entry.updatedAt) : NaN
      const timestamp = Number.isFinite(parsedTs) ? parsedTs : Date.now()
      const title = typeof entry.title === 'string' ? entry.title.trim() : ''
      results.push({
        sdkSessionId: entry.sessionId,
        timestamp,
        preview: title || `(${entry.sessionId.slice(0, 8)}...)`,
        ...(title ? { customTitle: title } : {}),
        messageCount: 0,
        cwd: entry.cwd,
      })
    }
    return results.sort((a, b) => b.timestamp - a.timestamp).slice(0, 50)
  } catch (err) {
    logWarn(`[agy] listAgySessions failed: ${stringifyError(err)}`)
    return []
  } finally {
    if (ephemeralClient) {
      await ephemeralClient.close().catch(() => {})
    }
  }
}

export async function cleanupAgyWorktree(params) {
  const sessionId = params?.sessionId
  if (typeof sessionId !== 'string' || !sessionId) return false
  const info = activeWorktrees.get(sessionId)
  await worktreeRemove(sessionId, params?.deleteBranch !== false)
  const session = sessions.get(sessionId)
  if (session) {
    const restoredCwd = info?.originalCwd || session.originalCwd
    if (typeof restoredCwd === 'string' && restoredCwd) {
      session.cwd = restoredCwd
      session.metadata.cwd = restoredCwd
    }
    session.worktreeInfo = undefined
    emitStatus(session, sessionId)
  }
  send('claude:worktree-info', sessionId, 'payload', null)
  return true
}

export function getAgyWorktreeStatus(params) {
  const sessionId = params?.sessionId
  const info = activeWorktrees.get(sessionId)
  if (!info) return null
  // The host may remove a stopped session's worktree natively (without calling
  // claude.cleanupWorktree); drop the stale entry instead of reporting it.
  if (typeof info.worktreePath === 'string' && info.worktreePath && !existsSync(info.worktreePath)) {
    activeWorktrees.delete(sessionId)
    return null
  }
  return worktreeStatus(sessionId)
}

export function __resetAgyStateForTests() {
  for (const s of sessions.values()) {
    try { s.client?.close().catch(() => {}) } catch { /* ignore */ }
  }
  sessions.clear()
  discoveredModels = null
  lastAccountInfo = null
}

export { AgyAcpClient, buildAgyEnv, cleanStderrText, resolveAgyBinary, homedir }
