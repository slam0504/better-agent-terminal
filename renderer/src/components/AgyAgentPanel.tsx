import { createBackoff, formatError } from '../utils/resume-recovery'
import { persistTranscriptArchive, readArchivePage, releaseArchivedSnapshots, transcriptArchivePrefix, type ArchivePage } from '../utils/transcript-window'
import { host, isTauri } from '../host-api'
import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore, Fragment, cloneElement, isValidElement, memo } from 'react'
import { describePendingAction } from '../utils/attention'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ClaudeMessage, ClaudeSessionState, ClaudeToolCall } from '../types/claude-agent'
import { isToolCall, normalizeMessageItem, normalizeMessageItems } from '../types/claude-agent'
import { BoundedSeenIds, dedupeMessagesById } from '../utils/message-dedupe'
import type { AgyEffortLevel } from '../types'
import { normalizeAgentParams } from '../types/agent-profiles'
import { settingsStore } from '../stores/settings-store'
import { workspaceStore } from '../stores/workspace-store'
import { shallowEqual } from '../stores/use-store'
import { getAgentPreset } from '../types/agent-presets'
import { LinkedText, FilePreviewModal } from './PathLinker'
import { ChatMarkdown } from './ChatMarkdown'
import { WorktreeMergedChip } from './WorktreeMergedChip'
import { buildMessageStream } from './messageSkip'
import { InterruptedTurnCard } from './InterruptedTurnCard'
import { summarizeInterruptedTurn } from '../utils/interrupted-turn'
import { filenameForPastedImage, readFileAsDataUrl } from '../utils/file-data-url'
import { extractInterruptedContinuation } from '../utils/interrupted-prompt'
import { isTauriNativeDropInside, listenTauriNativeDrop } from '../utils/tauri-native-drop'
import { useRemoteDropUpload } from '../utils/remote-drop-upload'
import { RemoteUploadConfirmDialog } from './RemoteUploadConfirmDialog'
import {
  AGY_EFFORT_LEVELS,
  AGY_MODELS,
  DEFAULT_AGY_CONTEXT_WINDOW,
  DEFAULT_AGY_EFFORT,
  DEFAULT_AGY_MODEL,
  displayNameForAgyModel,
  formatAgyResetRemaining,
  formatAgyUsageBadge,
  normalizeAgyEffort,
  resolveAgyUsageGroup,
} from '../utils/agy-models'
import {
  getHostUsageSnapshot,
  subscribeHostUsage,
  type HostUsageSnapshot,
} from '../utils/claude-usage-cache'
import { PERMISSION_MODES, PERMISSION_MODE_LABELS, normalizePermissionMode } from '../utils/permission-modes'
import { shouldNavigateInputHistoryFromTextarea } from '../utils/input-history-navigation'
import { buildSnippetContextPrompt, parseSnippetSlashCommand, type SnippetForContext } from '../utils/snippet-command'
import { createToolRenderCache, getOrComputeToolRender, pruneToolRenderCache } from '../utils/tool-result-cache'
import { useBatchedSubagentStreams } from '../utils/use-batched-subagent-streams'
import { useRafBatchedString } from '../utils/use-raf-batched-string'
import { translateRuntimeMessage } from '../utils/runtime-status-message'
import { agentSendResultError, isMissingSessionCwdError } from '../utils/agent-send-recovery'
import { formatErrorMessage } from '../utils/error-message'
import { dispatchWorkerCommand, parseWorkerSlashCommand } from '../utils/worker-command'
import { BAT_RELOAD_SLASH_COMMAND } from '../utils/session-reload'
import { useSessionReload } from '../hooks/useSessionReload'
import { buildAskUserQnA, normalizePendingAskUser, wrapPreviewHtml } from './AskUserQuestion.helpers'
import { AgentAskUserQnA } from './AgentAskUserQnA'
import {
  buildCollapsedOutputPreview,
  clampToolOutputText,
  formatContentSize,
  formatElapsed,
  formatFullTimestamp,
  formatTimestamp,
  formatToolElapsed,
  parseContentBlocks,
  parseShellInvocation,
  prepareSpecialToolResult,
  shouldShowTimeDivider,
  splitSystemReminders,
  stringifyToolResult,
  summarizeToolSearchResult,
  toolDescription,
  toolInputContent,
  toolInputSummary,
  toolRowLayout,
  truncateMiddle,
} from './CodexAgentPanel.helpers'
import { AgentFilePreview } from './AgentFilePreview'
import { AgentToolInput } from './AgentToolInput'
import { codexChangeDiffText, codexDiffLineClass, isCodexDiffChangeLine } from './CodexFileDiff.helpers'
import { countTextLines } from '../utils/text-lines'
import { SubagentTranscriptCache } from '../utils/subagent-transcript-cache'
import { AgentToolRow } from './AgentToolRow'
import type {
  AttachedFile,
  AttachedImage,
  MessageItem,
  ModelInfo,
  PendingAskUser,
  PendingPermission,
  SessionMeta,
  SessionSummary,
  SlashCommandInfo,
} from './CodexAgentPanel.types'
import { ReasoningSummary } from './ReasoningSummary'
import { bindPanelActiveEvent, usePanelActivation, usePanelActiveEffect, type PanelActivation } from '../utils/panel-activation'
import { prepareFilePickerResults, type FilePickerSearchEntry } from '../utils/file-picker-search'

export interface AgyAgentPanelProps {
  sessionId: string
  cwd: string
  isActive: boolean
  workspaceId?: string
  onClose?: (id: string) => void
  showUserMsg?: boolean
  showAssistantMsg?: boolean
  showToolMsg?: boolean
  showThinkingMsg?: boolean
  isRemoteConnected?: boolean
  onRequestLogin?: (kind: 'claude' | 'codex') => void
  onUnreadChange?: (unread: boolean) => void
  onBusyChange?: (busy: boolean) => void
}

interface AcpPermissionOption {
  optionId: string
  name?: string
  kind?: string
}

interface AgyAccountInfo {
  provider?: string
  agentInfo?: { name?: string; title?: string; version?: string } | null
  authMethods?: string[]
  subscriptionType?: string | null
  tierId?: string | null
  tier?: { name?: string; displayName?: string } | null
}

function clearRuntimeStatusMeta(meta: SessionMeta | null): SessionMeta | null {
  if (!meta?.runtimeStatus && !meta?.runtimeMessage && !meta?.runtimeStatusStartedAt) return meta
  return { ...meta, runtimeStatus: null, runtimeMessage: null, runtimeStatusStartedAt: null }
}

function formatUnknownError(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

class AgySendError extends Error {
  constructor(message: string, readonly alreadyReported: boolean) {
    super(message)
    this.name = 'AgySendError'
  }
}

function isAgentSessionCollision(message: string): boolean {
  return message.includes('BAT_AGENT_SESSION_COLLISION')
}

function abortResultError(result: unknown): string | null {
  if (!result || typeof result !== 'object' || !('ok' in result)) return null
  const response = result as { ok?: unknown; error?: unknown }
  if (response.ok !== false) return null
  return typeof response.error === 'string' && response.error.trim()
    ? response.error
    : 'Antigravity did not confirm that the turn was interrupted.'
}

function isRemoteDisconnectedError(message: string): boolean {
  return /not connected to remote server|remote\.invoke: connection closed/i.test(message)
}

function runtimeWaitingMessage(t: TFunction, meta: SessionMeta | null, isStreaming: boolean, now: number): string | null {
  if (!isStreaming || !meta?.runtimeStatus) return null
  const startedAt = typeof meta.runtimeStatusStartedAt === 'number' ? meta.runtimeStatusStartedAt : now
  const elapsedMs = Math.max(0, now - startedAt)
  const elapsed = elapsedMs >= 1000 ? ` (${Math.floor(elapsedMs / 1000)}s)` : ''
  const translated = translateRuntimeMessage(t, meta.runtimeMessage)
  if (meta.runtimeStatus === 'compacting') {
    return `${translated || t('claude.runtimeStatus.compacting')}${elapsed}`
  }
  if (meta.runtimeStatus === 'waiting_for_api' && elapsedMs >= 8000) {
    return `${translated || t('claude.runtimeStatus.waitingAgy')}${elapsed}`
  }
  if (meta.runtimeStatus === 'starting' && elapsedMs >= 8000) {
    return `${translated || t('claude.runtimeStatus.preparing')}${elapsed}`
  }
  if (meta.runtimeStatus === 'queued') {
    return `${translated || t('claude.runtimeStatus.queued')}${elapsed}`
  }
  if (meta.runtimeStatus === 'reconnecting') {
    return `${translated || t('claude.runtimeStatus.reconnecting')}${elapsed}`
  }
  return null
}

const startedSessions = new Set<string>()
const startedSessionCleanupTimers = new Map<string, number>()
const startedSessionPromises = new Map<string, Promise<void>>()

function clearStartedSessionTracking(sessionId: string): void {
  startedSessions.delete(sessionId)
  startedSessionPromises.delete(sessionId)
}

function cancelStartedSessionCleanup(sessionId: string): void {
  const timer = startedSessionCleanupTimers.get(sessionId)
  if (timer !== undefined) {
    window.clearTimeout(timer)
    startedSessionCleanupTimers.delete(sessionId)
  }
}

function scheduleStartedSessionCleanup(sessionId: string): void {
  cancelStartedSessionCleanup(sessionId)
  const timer = window.setTimeout(() => {
    clearStartedSessionTracking(sessionId)
    startedSessionCleanupTimers.delete(sessionId)
  }, 1000)
  startedSessionCleanupTimers.set(sessionId, timer)
}

function scheduleAgentMetadataRefresh(callback: () => void): () => void {
  if (!isTauri()) {
    callback()
    return () => {}
  }
  const timer = window.setTimeout(callback, 1500)
  return () => window.clearTimeout(timer)
}

function waitForTauriAgentListeners(): Promise<void> {
  if (!isTauri()) return Promise.resolve()
  return new Promise(resolve => window.setTimeout(resolve, 75))
}

function resolveAgyModel(saved?: string, fallback?: string): string {
  if (saved && saved.trim()) return saved.trim()
  if (fallback && fallback.trim()) return fallback.trim()
  return DEFAULT_AGY_MODEL
}

function formatContextWindowSuffix(displayName: string, contextWindow?: number): string {
  if (!contextWindow || contextWindow <= 0) return ''
  const label = contextWindow >= 1_000_000
    ? `${Math.round(contextWindow / 1_000_000)}M`
    : `${Math.round(contextWindow / 1_000)}k`
  return displayName.toLowerCase().includes(label.toLowerCase()) ? '' : ` (${label})`
}

function includeCurrentOption(values: readonly string[], current: string): string[] {
  const filtered = values.filter(value => typeof value === 'string' && value.length > 0)
  return current && !filtered.includes(current) ? [current, ...filtered] : filtered
}

function extractAcpPermissionOptions(suggestions: unknown[] | undefined): AcpPermissionOption[] {
  if (!Array.isArray(suggestions)) return []
  return suggestions.filter((item): item is AcpPermissionOption => (
    !!item
    && typeof item === 'object'
    && typeof (item as { optionId?: unknown }).optionId === 'string'
    && (item as { optionId: string }).optionId.length > 0
  ))
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function agyFileChanges(input: Record<string, unknown>): Record<string, unknown>[] {
  const changes = input.changes
  return Array.isArray(changes) ? changes.filter(isObjectRecord) : []
}

type AgyAgentPanelContentProps = Omit<AgyAgentPanelProps, 'isActive'> & {
  activation: PanelActivation
}

const subscribeSettingsStore = (listener: () => void) => settingsStore.subscribe(listener)

function useAgySettings<U>(
  selector: (state: ReturnType<typeof settingsStore.getSettings>) => U,
  isEqual: (a: U, b: U) => boolean = Object.is,
): U {
  const cacheRef = useRef<{ state: ReturnType<typeof settingsStore.getSettings>; selected: U } | null>(null)
  const getSnapshot = () => {
    const state = settingsStore.getSettings()
    const cached = cacheRef.current
    if (cached && cached.state === state) return cached.selected
    const selected = selector(state)
    if (cached && isEqual(cached.selected, selected)) {
      cacheRef.current = { state, selected: cached.selected }
      return cached.selected
    }
    cacheRef.current = { state, selected }
    return selected
  }
  return useSyncExternalStore(subscribeSettingsStore, getSnapshot, getSnapshot)
}

export function AgyAgentPanel({ isActive, ...props }: Readonly<AgyAgentPanelProps>) {
  const activation = usePanelActivation(isActive)
  return <AgyAgentPanelContent {...props} activation={activation} />
}

const AgyAgentPanelContent = memo(function AgyAgentPanelContent({
  sessionId,
  cwd,
  activation,
  workspaceId,
  onClose,
  showUserMsg = true,
  showAssistantMsg = true,
  showToolMsg = true,
  showThinkingMsg = true,
  isRemoteConnected = false,
  onUnreadChange,
  onBusyChange,
}: Readonly<AgyAgentPanelContentProps>) {
  const { t, i18n } = useTranslation()
  const terminal = workspaceStore.getState().terminals.find(t => t.id === sessionId)
  const isWorktreeSession = terminal?.agentPreset === 'agy-agent-worktree'
  const normalizedAgentParams = normalizeAgentParams(terminal?.agentPreset, terminal?.agentParams)

  const [messages, setMessages] = useState<MessageItem[]>([])
  const toolRenderCacheRef = useRef(createToolRenderCache<{
    outText: string
    outLineCount: number
    isLongOutput: boolean
    outPreviewLines: string[]
    reminders: string[]
    errors: string[]
  }>())
  const specialToolRenderCacheRef = useRef(createToolRenderCache<ReturnType<typeof prepareSpecialToolResult>>())
  const getSpecialResult = (item: ClaudeToolCall) => getOrComputeToolRender(
    specialToolRenderCacheRef.current, item.id, item.result,
    () => prepareSpecialToolResult(item.result, item.toolName),
  )

  const inputValueRef = useRef('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [runtimeWaitNow, setRuntimeWaitNow] = useState(() => Date.now())
  const [isInterrupted, setIsInterrupted] = useState(false)
  const [isResting, setIsResting] = useState(false)
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null)
  const lastAgentEventAtRef = useRef<number>(Date.now())
  const [turnNow, setTurnNow] = useState(() => Date.now())
  const noteAgentEvent = useCallback(() => {
    lastAgentEventAtRef.current = Date.now()
  }, [])
  const lastEscRef = useRef(0)

  const streamingTextStore = useRafBatchedString('', { activation })
  const streamingThinkingStore = useRafBatchedString('', { activation })
  const streamingText = streamingTextStore.value
  const streamingThinking = streamingThinkingStore.value
  const setStreamingText = streamingTextStore.reset
  const setStreamingThinking = streamingThinkingStore.reset
  const [showThinking, setShowThinking] = useState(false)
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set())
  const [autoExpandThinking, setAutoExpandThinking] = useState(false)

  const [sessionMeta, setSessionMeta] = useState<SessionMeta | null>(() => {
    const tState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
    if (tState?.sessionMeta) {
      return {
        ...tState.sessionMeta,
        contextWindow: tState.sessionMeta.contextWindow || DEFAULT_AGY_CONTEXT_WINDOW,
        model: tState.model,
        sdkSessionId: tState.sdkSessionId,
      }
    }
    return null
  })
  const [hasSdkSession, setHasSdkSession] = useState(() => {
    const tState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
    return !!tState?.sdkSessionId
  })
  const [permissionMode, setPermissionMode] = useState<string>(() => {
    const tState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
    return normalizePermissionMode(tState?.permissionMode)
  })
  const [currentModel, setCurrentModel] = useState<string>(() => {
    const tState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
    return resolveAgyModel(tState?.model, settingsStore.getSettings().defaultAgyModel)
  })
  const [availableModels, setAvailableModels] = useState<ModelInfo[]>(() =>
    AGY_MODELS.map(m => ({ ...m, source: 'builtin' })),
  )
  const [availableEfforts, setAvailableEfforts] = useState<string[]>(() => [...AGY_EFFORT_LEVELS])
  const [effortLevel, setEffortLevel] = useState<AgyEffortLevel>(() => {
    const saved = normalizedAgentParams?.effortLevel
    if (typeof saved === 'string' && AGY_EFFORT_LEVELS.includes(saved as AgyEffortLevel)) {
      return saved as AgyEffortLevel
    }
    const globalDefault = settingsStore.getSettings().defaultAgyEffort
    if (typeof globalDefault === 'string' && AGY_EFFORT_LEVELS.includes(globalDefault as AgyEffortLevel)) {
      return globalDefault as AgyEffortLevel
    }
    return DEFAULT_AGY_EFFORT
  })
  const [effortChangePending, setEffortChangePending] = useState(false)
  // True when the active model exposes no configurable thinking level (e.g. gpt-oss-120b-medium).
  const [effortFixed, setEffortFixed] = useState(false)
  const [effortChangeError, setEffortChangeError] = useState('')
  const [accountInfo, setAccountInfo] = useState<AgyAccountInfo | null>(null)
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([])
  const [agyUsage, setAgyUsage] = useState<HostUsageSnapshot | null>(() => getHostUsageSnapshot('agy'))
  const [usageTickNow, setUsageTickNow] = useState(() => Date.now())

  useEffect(() => {
    const apply = () => setAgyUsage(getHostUsageSnapshot('agy'))
    apply()
    return subscribeHostUsage(apply)
  }, [])

  const activeUsageModel = sessionMeta?.model || currentModel
  const activeUsageGroup = useMemo(
    () => resolveAgyUsageGroup(agyUsage, activeUsageModel),
    [agyUsage, activeUsageModel],
  )
  const hasActiveUsageReset = Boolean(activeUsageGroup?.fiveHour?.resetsAt || activeUsageGroup?.sevenDay?.resetsAt)
  const runUsageResetTicker = useCallback(() => {
    if (!hasActiveUsageReset) return
    setUsageTickNow(Date.now())
    const timer = window.setInterval(() => setUsageTickNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [hasActiveUsageReset])
  usePanelActiveEffect(activation, runUsageResetTicker)

  const lastLoggedAgyStaleRef = useRef<string | null>(null)
  useEffect(() => {
    const staleKey = agyUsage?.stale ? `${agyUsage.stale.reason}:${agyUsage.stale.retryAt ?? ''}` : null
    if (staleKey && staleKey !== lastLoggedAgyStaleRef.current) {
      host.debug.log(`[Agy:${sessionId.slice(0, 8)}] host usage degraded reason=${agyUsage!.stale!.reason}`)
    }
    lastLoggedAgyStaleRef.current = staleKey
  }, [agyUsage?.stale, sessionId])

  const currentModelLabel = useMemo(() => {
    const live = availableModels.find(m => m.value === currentModel)
    return live?.displayName || displayNameForAgyModel(currentModel)
  }, [availableModels, currentModel])
  const currentModelContextSuffix = useMemo(
    () => formatContextWindowSuffix(currentModelLabel, sessionMeta?.contextWindow || DEFAULT_AGY_CONTEXT_WINDOW),
    [currentModelLabel, sessionMeta?.contextWindow],
  )
  const currentModelTitle = currentModel
    ? `${currentModelLabel || currentModel}${currentModelLabel && currentModelLabel !== currentModel ? ` (${currentModel})` : ''}`
    : '(default)'

  const effortOptions = useMemo(
    () => includeCurrentOption(availableEfforts, effortLevel),
    [availableEfforts, effortLevel],
  )

  const refreshSupportedEfforts = useCallback(async (currentEffort?: string) => {
    try {
      const levels = await host.claude.getSupportedEfforts(sessionId) as string[]
      if (Array.isArray(levels) && levels.length === 0) {
        setEffortFixed(true)
      } else if (Array.isArray(levels) && levels.length > 0) {
        setEffortFixed(false)
        setAvailableEfforts(levels)
        const target = currentEffort ?? effortLevel
        const clamped = normalizeAgyEffort(target, levels)
        if (clamped !== target) {
          setEffortLevel(clamped)
          workspaceStore.updateTerminalAgentParams(sessionId, { effortLevel: clamped })
        }
      }
    } catch {
      // keep existing supported efforts
    }
  }, [sessionId, effortLevel])

  const refreshSupportedModels = useCallback(async () => {
    try {
      const models = await host.claude.getSupportedModels(sessionId) as ModelInfo[]
      if (Array.isArray(models) && models.length > 0) {
        setAvailableModels(models)
      }
    } catch {
      // keep built-in catalog fallback
    }
  }, [sessionId])

  const adoptHostSessionMeta = useCallback((meta: SessionMeta) => {
    workspaceStore.applyTerminalSessionMeta(sessionId, meta)
    if (Object.prototype.hasOwnProperty.call(meta, 'sdkSessionId')) {
      setHasSdkSession(!!meta.sdkSessionId)
    }
    if (typeof meta.effort === 'string') {
      const normalized = normalizeAgyEffort(meta.effort, availableEfforts)
      setEffortLevel(normalized)
    }
  }, [sessionId, availableEfforts])

  const [pendingPermission, setPendingPermission] = useState<PendingPermission | null>(null)
  const [planFileContent, setPlanFileContent] = useState<string | null>(null)
  const [permissionFocus, setPermissionFocus] = useState(0)
  const [permissionCustomText, setPermissionCustomText] = useState('')
  const [pendingQuestion, setPendingQuestion] = useState<PendingAskUser | null>(null)
  const [askAnswers, setAskAnswers] = useState<Record<string, string | string[]>>({})
  const [askOtherText, setAskOtherText] = useState<Record<string, string>>({})
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([])
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([])
  const [isDragOver, setIsDragOver] = useState(false)
  const [gitBranch, setGitBranch] = useState<string | null>(null)
  const [showResumeList, setShowResumeList] = useState(false)
  const [resumeSessions, setResumeSessions] = useState<SessionSummary[]>([])
  const [resumeLoading, setResumeLoading] = useState(false)
  const [showModelList, setShowModelList] = useState(false)
  const [contentModal, setContentModal] = useState<{ title: string; content: string; markdown?: boolean } | null>(null)
  const [showPromptHistory, setShowPromptHistory] = useState(false)
  const [contextUsagePopup, setContextUsagePopup] = useState<{
    categories: { name: string; tokens: number; color: string; isDeferred?: boolean }[]
    totalTokens: number
    maxTokens: number
    percentage: number
    model: string
    apiUsage?: { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number } | null
  } | null>(null)

  const refreshResumeSessions = useCallback(async () => {
    setResumeLoading(true)
    try {
      setResumeSessions((await host.claude.listSessions(cwd, 'agy')) || [])
    } catch {
      setResumeSessions([])
    } finally {
      setResumeLoading(false)
    }
  }, [cwd])

  useEffect(() => {
    if (showResumeList) void refreshResumeSessions()
  }, [showResumeList, refreshResumeSessions])

  const subagentMessagesRef = useRef(new SubagentTranscriptCache<MessageItem>())
  const { text: subagentStreamingText, thinking: subagentStreamingThinking, controller: subagentStreams } = useBatchedSubagentStreams(activation)
  const [taskModal, setTaskModal] = useState<{ taskId: string; label: string; subagentType?: string } | null>(null)
  const [taskModalTick, setTaskModalTick] = useState(0)
  const resetSubagentState = useCallback(() => {
    subagentMessagesRef.current.clear()
    subagentStreams.clear()
    setTaskModal(null)
  }, [subagentStreams])

  const [worktreeInfo, setWorktreeInfo] = useState<{ branchName: string; worktreePath: string; sourceBranch: string; gitRoot?: string } | null>(() => {
    if (terminal?.worktreePath && terminal?.worktreeBranch) {
      return { branchName: terminal.worktreeBranch, worktreePath: terminal.worktreePath, sourceBranch: '' }
    }
    return null
  })
  useEffect(() => {
    if (!isWorktreeSession || !terminal?.worktreePath || !terminal?.worktreeBranch) return
    setWorktreeInfo(prev => {
      if (prev?.worktreePath === terminal.worktreePath && prev?.branchName === terminal.worktreeBranch) return prev
      return {
        branchName: terminal.worktreeBranch!,
        worktreePath: terminal.worktreePath!,
        sourceBranch: prev?.sourceBranch || '',
        gitRoot: prev?.gitRoot,
      }
    })
  }, [isWorktreeSession, terminal?.worktreePath, terminal?.worktreeBranch])

  const markdownCwd = worktreeInfo?.worktreePath || terminal?.worktreePath || cwd
  const [promptSuggestion, setPromptSuggestion] = useState<string | null>(null)
  const [isResumingHistory, setIsResumingHistory] = useState(false)
  const [activePlanFile, setActivePlanFile] = useState<string | null>(null)
  const [planFileTitle, setPlanFileTitle] = useState<string | null>(null)
  const [planFileTrigger, setPlanFileTrigger] = useState(0)
  const [planFileShownAt, setPlanFileShownAt] = useState<number | null>(null)
  const dismissedPlanFileRef = useRef<string | null>(null)
  const PLAN_BADGE_TTL_MS = 10 * 60 * 1000
  useEffect(() => {
    if (!activePlanFile || !planFileShownAt) return
    const remaining = PLAN_BADGE_TTL_MS - (Date.now() - planFileShownAt)
    if (remaining <= 0) { setActivePlanFile(null); setPlanFileShownAt(null); return }
    const timer = setTimeout(() => { setActivePlanFile(null); setPlanFileShownAt(null) }, remaining)
    return () => clearTimeout(timer)
  }, [activePlanFile, planFileShownAt])

  useEffect(() => {
    if (!activePlanFile) { setPlanFileTitle(null); return }
    host.fs.readFile(activePlanFile).then(r => {
      if (!r.content) return
      const firstLine = r.content.split('\n').find((l: string) => l.trim().length > 0)
      if (firstLine) setPlanFileTitle(firstLine.replace(/^#+\s*/, '').trim())
    }).catch(() => setPlanFileTitle(null))
  }, [activePlanFile, planFileTrigger])

  const statuslineConfig = useAgySettings(() => settingsStore.getStatuslineItems(), shallowEqual)
  const [showSlashMenu, setShowSlashMenu] = useState(false)
  const showSlashMenuRef = useRef(false)
  const [slashFilter, setSlashFilter] = useState('')
  const [slashMenuIndex, setSlashMenuIndex] = useState(0)

  const [showFilePicker, setShowFilePicker] = useState(false)
  const [filePickerMode, setFilePickerMode] = useState<'preview' | 'attach'>('preview')
  const [filePickerQuery, setFilePickerQuery] = useState('')
  const [filePickerResults, setFilePickerResults] = useState<FilePickerSearchEntry[]>([])
  const [filePickerIndex, setFilePickerIndex] = useState(0)
  const [filePickerLoading, setFilePickerLoading] = useState(false)
  const [filePickerError, setFilePickerError] = useState<string | null>(null)
  const filePickerSearchRequestRef = useRef(0)
  const [filePickerPreview, setFilePickerPreview] = useState<string | null>(null)
  const filePickerInputRef = useRef<HTMLInputElement>(null)

  const runtimeWaitMessage = useMemo(
    () => runtimeWaitingMessage(t, sessionMeta, isStreaming, runtimeWaitNow),
    [t, sessionMeta, isStreaming, runtimeWaitNow],
  )
  const runRuntimeWaitTicker = useCallback(() => {
    if (!isStreaming || !sessionMeta?.runtimeStatus) return
    setRuntimeWaitNow(Date.now())
    const timer = window.setInterval(() => setRuntimeWaitNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isStreaming, sessionMeta?.runtimeStatus, sessionMeta?.runtimeStatusStartedAt])
  usePanelActiveEffect(activation, runRuntimeWaitTicker)

  useEffect(() => {
    if (isStreaming) {
      setTurnStartedAt(Date.now())
      lastAgentEventAtRef.current = Date.now()
      setTurnNow(Date.now())
      return
    }
    setTurnStartedAt(null)
  }, [isStreaming])

  const runTurnTicker = useCallback(() => {
    if (!isStreaming) return
    setTurnNow(Date.now())
    const timer = window.setInterval(() => setTurnNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isStreaming])
  usePanelActiveEffect(activation, runTurnTicker)

  const TURN_QUIET_WARN_SEC = 30
  const awaitingUser = !!(pendingPermission || pendingQuestion)
  const turnElapsedSec = isStreaming && turnStartedAt
    ? Math.max(0, Math.floor((turnNow - turnStartedAt) / 1000))
    : 0
  const turnQuietSec = isStreaming && !awaitingUser
    ? Math.max(0, Math.floor((turnNow - lastAgentEventAtRef.current) / 1000))
    : 0
  const turnStalled = isStreaming && !awaitingUser && turnQuietSec >= TURN_QUIET_WARN_SEC
  useEffect(() => {
    if (!awaitingUser) noteAgentEvent()
  }, [awaitingUser, noteAgentEvent])

  // Message archiving
  const [loadedArchive, setLoadedArchive] = useState<MessageItem[]>([])
  const [hasMoreArchived, setHasMoreArchived] = useState(false)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const archivedCountRef = useRef(0)
  const loadedFromArchiveRef = useRef(0)
  const archivedIdsRef = useRef<Set<string>>(new Set())
  const seenMessageIds = useMemo(() => new BoundedSeenIds(), [sessionId])
  const archivingRef = useRef(false)
  const archiveRevisionRef = useRef(0)
  const archiveRequestRef = useRef<symbol | null>(null)
  const archiveWindowRef = useRef({ start: 0, end: 0, total: 0 })
  const [hasNewerArchived, setHasNewerArchived] = useState(false)
  const archiveWriteQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const serializeArchiveWrite = useCallback((operation: () => Promise<boolean>) => {
    const revision = archiveRevisionRef.current
    const pending = archiveWriteQueueRef.current.catch(() => {}).then(() =>
      revision === archiveRevisionRef.current ? operation() : false)
    archiveWriteQueueRef.current = pending
    return pending
  }, [])
  const resetArchivePage = useCallback(() => {
    archiveRevisionRef.current++
    archiveRequestRef.current = null
    archiveWindowRef.current = { start: 0, end: 0, total: 0 }
    archivingRef.current = false
    setHasNewerArchived(false)
    setIsLoadingMore(false)
  }, [])
  const applyArchivePage = useCallback((page: ArchivePage<MessageItem>) => {
    const total = Math.max(page.total, archivedCountRef.current)
    archiveWindowRef.current = { start: page.start, end: page.end, total }
    archivedCountRef.current = total
    loadedFromArchiveRef.current = page.end > 0 ? total - page.start : 0
    for (const item of page.items) archivedIdsRef.current.add(item.id)
    setLoadedArchive(page.items)
    setHasMoreArchived(page.start > 0 || (page.end === 0 && total > 0))
    setHasNewerArchived(page.end > 0 && page.end < total)
  }, [])

  useEffect(() => () => {
    archiveRevisionRef.current++
    archiveRequestRef.current = null
  }, [])

  const INITIAL_ARCHIVE_LOAD = 120
  const LOAD_BATCH = 40
  const historyLoadedRef = useRef(false)
  const historyItemsReceivedRef = useRef(false)
  const inputHistoryRef = useRef<string[]>([])
  const inputHistoryIndexRef = useRef(-1)
  const inputDraftRef = useRef('')
  const pendingPromptSentRef = useRef(false)
  const messageCountRef = useRef(0)
  const autoLoadedArchiveSessionRef = useRef<string | null>(null)
  const initialArchiveLoadInFlightRef = useRef(false)

  const currentTurnMsgIdRef = useRef<string | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const streamingThinkingRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isComposingRef = useRef(false)
  const permissionCardRef = useRef<HTMLDivElement>(null)
  const [userScrolledUp, setUserScrolledUp] = useState(false)
  const isNearBottomRef = useRef(true)
  const followOutputRef = useRef(true)
  const lastScrollTopRef = useRef(0)
  const userScrollIntentUntilRef = useRef(0)
  const scrollSettleRafRef = useRef<number | null>(null)
  const middleMessageScrollRef = useRef<{ startX: number; startY: number; startScrollTop: number; startScrollLeft: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; kind: 'messages' } | null>(null)
  const activeTasksRef = useRef<HTMLDivElement>(null)
  const [aboveViewportUserMsgIds, setAboveViewportUserMsgIds] = useState<Set<string>>(new Set())
  const claudeFontSize = useAgySettings(s => s.fontSize)
  const userMsgRefsMap = useRef<Map<string, HTMLDivElement>>(new Map())
  const observerRef = useRef<IntersectionObserver | null>(null)

  const checkIfNearBottom = useCallback(() => {
    const el = messagesContainerRef.current
    if (!el) return true
    return el.scrollHeight - el.scrollTop - el.clientHeight < 96
  }, [])

  const scrollToBottomNow = useCallback(() => {
    userScrollIntentUntilRef.current = 0
    const el = messagesContainerRef.current
    if (el) {
      const bottom = Math.max(0, el.scrollHeight - el.clientHeight)
      el.scrollTop = bottom
      el.scrollTo({ top: bottom, behavior: 'auto' })
      lastScrollTopRef.current = el.scrollTop
    }
    setUserScrolledUp(false)
    isNearBottomRef.current = true
    followOutputRef.current = true
  }, [])

  const scrollToBottomAfterRender = useCallback(() => {
    if (scrollSettleRafRef.current !== null) cancelAnimationFrame(scrollSettleRafRef.current)
    let frames = 0
    let stableFrames = 0
    let lastHeight = -1
    const settle = () => {
      scrollSettleRafRef.current = null
      const el = messagesContainerRef.current
      if (!el || !followOutputRef.current) return
      scrollToBottomNow()
      stableFrames = el.scrollHeight === lastHeight ? stableFrames + 1 : 0
      lastHeight = el.scrollHeight
      if (stableFrames >= 2 || ++frames >= 12) return
      scrollSettleRafRef.current = requestAnimationFrame(settle)
    }
    scrollSettleRafRef.current = requestAnimationFrame(settle)
  }, [scrollToBottomNow])

  const forceScrollToBottom = useCallback(() => {
    scrollToBottomNow()
    scrollToBottomAfterRender()
  }, [scrollToBottomNow, scrollToBottomAfterRender])

  const handleScrollToBottomPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    forceScrollToBottom()
  }, [forceScrollToBottom])

  const handleScrollToBottomClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    forceScrollToBottom()
  }, [forceScrollToBottom])

  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current
    if (!el) return
    const nearBottom = checkIfNearBottom()
    const delta = el.scrollTop - lastScrollTopRef.current
    lastScrollTopRef.current = el.scrollTop
    isNearBottomRef.current = nearBottom
    if (nearBottom) {
      followOutputRef.current = true
      setUserScrolledUp(false)
      return
    }
    if (performance.now() < userScrollIntentUntilRef.current && delta < -1) {
      followOutputRef.current = false
      setUserScrolledUp(true)
      return
    }
    if (!followOutputRef.current) setUserScrolledUp(true)
  }, [checkIfNearBottom])

  const markUserScrollIntent = useCallback(() => {
    userScrollIntentUntilRef.current = performance.now() + 1500
  }, [])

  const clearMiddleMessageScroll = useCallback(() => {
    middleMessageScrollRef.current = null
  }, [])

  const handleMessagesWheel = useCallback((e: { deltaY: number }) => {
    markUserScrollIntent()
    if (e.deltaY < 0) {
      followOutputRef.current = false
      isNearBottomRef.current = false
      setUserScrolledUp(true)
    }
  }, [markUserScrollIntent])

  const handleMessagesMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button === 1) {
      e.preventDefault()
      markUserScrollIntent()
      const el = messagesContainerRef.current
      if (el) {
        middleMessageScrollRef.current = {
          startX: e.clientX,
          startY: e.clientY,
          startScrollTop: el.scrollTop,
          startScrollLeft: el.scrollLeft,
        }
      }
      return
    }
    if (e.button === 0) markUserScrollIntent()
  }, [markUserScrollIntent])

  const handleMessagesMouseUp = useCallback(() => {
    clearMiddleMessageScroll()
    userScrollIntentUntilRef.current = performance.now() + 300
  }, [clearMiddleMessageScroll])

  const handleMessagesAuxClick = useCallback((e: React.MouseEvent) => {
    if (e.button === 1) e.preventDefault()
  }, [])

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      const active = middleMessageScrollRef.current
      if (!active) return
      if ((e.buttons & 4) === 0) {
        clearMiddleMessageScroll()
        return
      }
      const el = messagesContainerRef.current
      if (!el) return
      e.preventDefault()
      markUserScrollIntent()
      el.scrollTop = active.startScrollTop - (e.clientY - active.startY)
      el.scrollLeft = active.startScrollLeft - (e.clientX - active.startX)
      lastScrollTopRef.current = el.scrollTop
      const nearBottom = checkIfNearBottom()
      isNearBottomRef.current = nearBottom
      followOutputRef.current = nearBottom
      setUserScrolledUp(!nearBottom)
    }

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 1 || (e.buttons & 4) === 0) clearMiddleMessageScroll()
    }

    const handleVisibilityChange = () => {
      if (document.hidden) clearMiddleMessageScroll()
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    window.addEventListener('blur', clearMiddleMessageScroll)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      window.removeEventListener('blur', clearMiddleMessageScroll)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [checkIfNearBottom, clearMiddleMessageScroll, markUserScrollIntent])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    window.addEventListener('click', close, true)
    return () => window.removeEventListener('click', close, true)
  }, [contextMenu])

  useEffect(() => {
    const handler = (e: Event) => {
      const { path } = (e as CustomEvent).detail as { path: string }
      setFilePickerPreview(path)
    }
    return bindPanelActiveEvent(activation, window, 'preview-file', handler)
  }, [activation])

  useEffect(() => {
    const closeWhenInactive = (active: boolean) => {
      if (!active) setFilePickerPreview(null)
    }
    const unsubscribe = activation.subscribe(closeWhenInactive)
    closeWhenInactive(activation.current)
    return unsubscribe
  }, [activation])

  useEffect(() => {
    if (followOutputRef.current) {
      scrollToBottomAfterRender()
    }
  }, [messages, scrollToBottomAfterRender, streamingText, streamingThinking])

  useEffect(() => {
    const el = streamingThinkingRef.current
    if (el && showThinking) {
      el.scrollTop = el.scrollHeight
    }
  }, [streamingThinking, showThinking])

  const allMessages = useMemo(
    () => dedupeMessagesById([...loadedArchive, ...messages]),
    [loadedArchive, messages],
  )
  messageCountRef.current = allMessages.length
  const allMessagesRef = useRef<MessageItem[]>(allMessages)
  allMessagesRef.current = allMessages

  const seenUpToIdRef = useRef<string | null>(null)
  const [unseenFromId, setUnseenFromId] = useState<string | null>(null)
  const revealUnseen = useCallback(() => {
    const list = allMessagesRef.current
    const lastId = list.length > 0 ? list[list.length - 1].id : null
    const seen = seenUpToIdRef.current
    if (seen && lastId && seen !== lastId) {
      const idx = list.findIndex(m => m.id === seen)
      setUnseenFromId(idx >= 0 ? (list[idx + 1]?.id ?? null) : null)
    }
    seenUpToIdRef.current = lastId
  }, [])
  const watchUnseenBoundary = useCallback(() => {
    revealUnseen()
    window.addEventListener('focus', revealUnseen)
    return () => window.removeEventListener('focus', revealUnseen)
  }, [revealUnseen])
  usePanelActiveEffect(activation, watchUnseenBoundary)
  useEffect(() => {
    if (activation.current && typeof document !== 'undefined' && document.hasFocus()) {
      seenUpToIdRef.current = allMessages.length > 0 ? allMessages[allMessages.length - 1].id : null
    }
  }, [allMessages, activation])
  useEffect(() => {
    onUnreadChange?.(!!unseenFromId)
  }, [unseenFromId, onUnreadChange])

  const [interruptedTurn, setInterruptedTurn] = useState<{ at: number } | null>(null)
  const activeTurnRef = useRef(false)
  const streamingRef = useRef(false)
  const interruptedCardTimerRef = useRef<number | null>(null)
  useEffect(() => {
    activeTurnRef.current = isStreaming || isInterrupted
    streamingRef.current = isStreaming
    onBusyChange?.(isStreaming)
    if (isStreaming) {
      if (interruptedCardTimerRef.current != null) {
        window.clearTimeout(interruptedCardTimerRef.current)
        interruptedCardTimerRef.current = null
      }
      setInterruptedTurn(null)
    }
  }, [isStreaming, isInterrupted, onBusyChange])
  useEffect(() => () => {
    if (interruptedCardTimerRef.current != null) window.clearTimeout(interruptedCardTimerRef.current)
  }, [])
  const markInterruptedTurn = useCallback(() => {
    if (!activeTurnRef.current) return
    if (interruptedCardTimerRef.current != null) window.clearTimeout(interruptedCardTimerRef.current)
    interruptedCardTimerRef.current = window.setTimeout(() => {
      interruptedCardTimerRef.current = null
      if (!streamingRef.current) setInterruptedTurn({ at: Date.now() })
    }, 800)
  }, [])
  const interruptedSummary = useMemo(
    () => (interruptedTurn ? summarizeInterruptedTurn(allMessages) : null),
    [interruptedTurn, allMessages],
  )

  const archiveDlog = useCallback((message: string) => {
    if (host.debug.isDebugMode === true) host.debug.log(message)
  }, [])

  const loadInitialArchivedMessages = useCallback((reason: string) => {
    if (initialArchiveLoadInFlightRef.current) return undefined
    initialArchiveLoadInFlightRef.current = true
    let cancelled = false
    const revision = archiveRevisionRef.current
    const token = Symbol('initial-archive-page')
    archiveRequestRef.current = token
    archiveDlog(`[Agy:${sessionId.slice(0, 8)}] ${reason} archived start limit=${INITIAL_ARCHIVE_LOAD}`)
    setIsLoadingMore(true)
    readArchivePage((offset, limit) => host.claude.loadArchived(sessionId, offset, limit), normalizeMessageItems,
      { total: archivedCountRef.current, limit: INITIAL_ARCHIVE_LOAD })
      .then(page => {
        if (cancelled || revision !== archiveRevisionRef.current || archiveRequestRef.current !== token) return
        applyArchivePage(page)
      })
      .catch((err) => {
        archiveDlog(`[Agy:${sessionId.slice(0, 8)}] ${reason} archived failed: ${err instanceof Error ? err.message : String(err)}`)
        if (!cancelled && revision === archiveRevisionRef.current) setHasMoreArchived(false)
      })
      .finally(() => {
        initialArchiveLoadInFlightRef.current = false
        if (archiveRequestRef.current === token) { archiveRequestRef.current = null; setIsLoadingMore(false) }
      })
    return () => { cancelled = true }
  }, [archiveDlog, applyArchivePage, sessionId])

  useEffect(() => {
    if (autoLoadedArchiveSessionRef.current === sessionId) return
    autoLoadedArchiveSessionRef.current = sessionId
    const cancelLoad = loadInitialArchivedMessages('auto-load')
    return () => {
      cancelLoad?.()
      if (autoLoadedArchiveSessionRef.current === sessionId) {
        autoLoadedArchiveSessionRef.current = null
      }
    }
  }, [loadInitialArchivedMessages, sessionId])

  useEffect(() => {
    if (!hasMoreArchived || isLoadingMore) return
    if (messages.length > 0 || loadedArchive.length > 0 || loadedFromArchiveRef.current > 0) return
    loadInitialArchivedMessages('repair-empty')
  }, [hasMoreArchived, isLoadingMore, loadInitialArchivedMessages, loadedArchive.length, messages.length])

  const activeTasks = useMemo(
    () => allMessages.filter(m => isToolCall(m) && (m.toolName === 'Task' || m.toolName === 'Agent') && m.status === 'running') as ClaudeToolCall[],
    [allMessages],
  )

  const [, setElapsedTick] = useState(0)
  const runActiveTaskTicker = useCallback(() => {
    if (activeTasks.length === 0) return
    const interval = setInterval(() => setElapsedTick(t => t + 1), 1000)
    return () => clearInterval(interval)
  }, [activeTasks.length])
  usePanelActiveEffect(activation, runActiveTaskTicker)

  const pinnedMessages = useMemo(() => {
    if (aboveViewportUserMsgIds.size === 0) return []
    const userMsgs = allMessages.filter(m => !isToolCall(m) && (m as ClaudeMessage).role === 'user') as ClaudeMessage[]
    return userMsgs.filter(m => aboveViewportUserMsgIds.has(m.id)).slice(-3)
  }, [allMessages, aboveViewportUserMsgIds])

  useEffect(() => {
    const container = messagesContainerRef.current
    if (!container) return
    observerRef.current?.disconnect()
    const obs = new IntersectionObserver(
      (entries) => {
        setAboveViewportUserMsgIds(prev => {
          const next = new Set(prev)
          let changed = false
          for (const entry of entries) {
            const msgId = (entry.target as HTMLElement).dataset.userMsgId
            if (!msgId) continue
            if (!entry.isIntersecting && entry.boundingClientRect.bottom < (entry.rootBounds?.top ?? 0)) {
              if (!next.has(msgId)) { next.add(msgId); changed = true }
            } else if (entry.isIntersecting) {
              if (next.has(msgId)) { next.delete(msgId); changed = true }
            }
          }
          return changed ? next : prev
        })
      },
      { root: container, threshold: 0 },
    )
    observerRef.current = obs
    userMsgRefsMap.current.forEach((el) => obs.observe(el))
    return () => obs.disconnect()
  }, [allMessages])

  const setUserMsgRef = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) {
      userMsgRefsMap.current.set(id, el)
      observerRef.current?.observe(el)
    } else {
      const prev = userMsgRefsMap.current.get(id)
      if (prev) observerRef.current?.unobserve(prev)
      userMsgRefsMap.current.delete(id)
    }
  }, [])

  const scrollToUserMsg = useCallback((msgId: string) => {
    const el = userMsgRefsMap.current.get(msgId)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [])

  useEffect(() => {
    if (archivingRef.current) return
    const snapshots = transcriptArchivePrefix(messages)
    if (snapshots.length === 0) return
    const revision = archiveRevisionRef.current
    archivingRef.current = true
    const toArchive = snapshots.filter(m => !archivedIdsRef.current.has(m.id))
    serializeArchiveWrite(() => persistTranscriptArchive(toArchive, batch => revision === archiveRevisionRef.current
      ? host.claude.archiveMessages(sessionId, batch) : Promise.resolve(false)))
      .then(ok => {
        if (revision !== archiveRevisionRef.current) return
        archivingRef.current = false
        if (!ok) { host.debug.log('[AgyAgentPanel] archive write failed; keeping messages in memory'); return }
        for (const item of toArchive) archivedIdsRef.current.add(item.id)
        archivedCountRef.current += toArchive.length
        setHasMoreArchived(archiveWindowRef.current.start > 0 || archiveWindowRef.current.end === 0)
        setHasNewerArchived(archiveWindowRef.current.end > 0 && archiveWindowRef.current.end < archivedCountRef.current)
        setMessages(prev => releaseArchivedSnapshots(prev, snapshots))
      })
      .catch(err => {
        if (revision !== archiveRevisionRef.current) return
        archivingRef.current = false
        host.debug.log('[AgyAgentPanel] archiveMessages failed:', String(err))
      })
  }, [messages, sessionId, serializeArchiveWrite])

  useEffect(() => {
    const liveIds = new Set<string>()
    for (const m of allMessages) {
      if ('toolName' in m) liveIds.add(m.id)
    }
    pruneToolRenderCache(toolRenderCacheRef.current, liveIds)
    pruneToolRenderCache(specialToolRenderCacheRef.current, liveIds)
  }, [allMessages])

  const navigateArchive = useCallback(async (direction: 'older' | 'newer' | 'latest') => {
    if (archiveRequestRef.current) return
    const token = Symbol('archive-page')
    archiveRequestRef.current = token
    const revision = archiveRevisionRef.current
    const current = archiveWindowRef.current
    setIsLoadingMore(true)
    followOutputRef.current = direction === 'latest'
    try {
      const page = await readArchivePage((offset, limit) => host.claude.loadArchived(sessionId, offset, limit), normalizeMessageItems, {
        total: archivedCountRef.current,
        limit: LOAD_BATCH,
        ...(direction === 'older' && current.end > 0 ? { end: current.start } : {}),
        ...(direction === 'newer' ? { start: current.end } : {}),
      })
      if (revision !== archiveRevisionRef.current || archiveRequestRef.current !== token) return
      applyArchivePage(page)
      if (direction === 'latest') scrollToBottomAfterRender()
      else requestAnimationFrame(() => {
        if (revision !== archiveRevisionRef.current) return
        const container = messagesContainerRef.current
        if (container) container.scrollTop = 0
      })
    } catch (err) {
      if (revision === archiveRevisionRef.current) host.debug.log('[AgyAgentPanel] archive page failed:', String(err))
    } finally {
      if (archiveRequestRef.current === token) { archiveRequestRef.current = null; setIsLoadingMore(false) }
    }
  }, [sessionId, applyArchivePage, scrollToBottomAfterRender])
  const loadMoreArchived = useCallback(() => navigateArchive('older'), [navigateArchive])
  const loadNewerArchived = useCallback(() => navigateArchive('newer'), [navigateArchive])
  const loadLatestArchived = useCallback(() => navigateArchive('latest'), [navigateArchive])

  useEffect(() => {
    const hasPending = !!(pendingPermission || pendingQuestion)
    workspaceStore.setTerminalPendingAction(sessionId, hasPending, {
      label: describePendingAction(pendingPermission, pendingQuestion),
      kind: pendingPermission ? 'permission' : pendingQuestion ? 'question' : null,
    })
  }, [sessionId, pendingPermission, pendingQuestion])

  useEffect(() => {
    workspaceStore.setTerminalAgentRunning(sessionId, isStreaming)
  }, [sessionId, isStreaming])

  useEffect(() => {
    if (!isStreaming) return
    workspaceStore.updateTerminalActivity(sessionId)
    const interval = setInterval(() => {
      workspaceStore.updateTerminalActivity(sessionId)
    }, 5000)
    return () => clearInterval(interval)
  }, [isStreaming, sessionId])

  const sendAgyMessage = useCallback(async (
    prompt: string,
    images?: string[],
    autoCompactWindow?: number | null,
    clientMessage?: { id?: string; displayContent?: string; suppressUserEcho?: boolean },
  ) => {
    await ensureSessionStarted()
    const recoverMissingSession = async (message: string) => {
      host.debug.log(`[Agy:${sessionId.slice(0, 8)}] sendMessage hit no-cwd — re-establishing and retrying`)
      await host.claude.stopSession(sessionId).catch((stopErr: unknown) => {
        host.debug.log(`[Agy:${sessionId.slice(0, 8)}] no-cwd phantom cleanup failed: ${formatUnknownError(stopErr)}`)
      })
      clearStartedSessionTracking(sessionId)
      await ensureSessionStarted()
      host.debug.log(`[Agy:${sessionId.slice(0, 8)}] no-cwd recovery ready; retrying detail=${message}`)
      return host.claude.sendMessage(sessionId, prompt, images, autoCompactWindow, clientMessage)
    }
    try {
      const result = await host.claude.sendMessage(sessionId, prompt, images, autoCompactWindow, clientMessage)
      const resultError = agentSendResultError(result)
      if (resultError && isMissingSessionCwdError(resultError)) {
        return await recoverMissingSession(resultError)
      }
      return result
    } catch (err: unknown) {
      const message = formatUnknownError(err)
      if (!isMissingSessionCwdError(message)) throw err
      return await recoverMissingSession(message)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Subscribe to IPC events
  useEffect(() => {
    const api = host.claude
    const tag = `[Agy:${sessionId.slice(0, 8)}]`
    host.debug.log(`${tag} subscribing to IPC events`)

    const unsubs = [
      api.onMessage((sid: string, msg: unknown) => {
        if (sid !== sessionId) return
        noteAgentEvent()
        if (host.debug.isDebugMode === true) host.debug.log(`${tag} onMessage`, (msg as ClaudeMessage).id)
        workspaceStore.updateTerminalActivity(sessionId)
        const message = msg as ClaudeMessage
        const alreadySeen = seenMessageIds.has(message.id)
        seenMessageIds.add(message.id)
        if (message.role !== 'user') {
          setSessionMeta(prev => clearRuntimeStatusMeta(prev))
        }
        if (message.id === `sys-init-${sessionId}`) {
          host.debug.log(`${tag} sys-init historyLoaded=${historyLoadedRef.current}`)
          if (!historyLoadedRef.current) {
            setMessages([message])
            resetArchivePage()
            setLoadedArchive([])
            archivedCountRef.current = 0
            loadedFromArchiveRef.current = 0
            archivedIdsRef.current = new Set()
            seenMessageIds.clear()
            setHasMoreArchived(false)
            serializeArchiveWrite(() => host.claude.clearArchive(sessionId)).catch(() => {})
          }
          setStreamingText('')
          setStreamingThinking('')
          setIsStreaming(false)
          const savedTerminal = workspaceStore.getState().terminals.find(t => t.id === sessionId)
          if (savedTerminal?.sessionMeta) {
            setSessionMeta({
              ...savedTerminal.sessionMeta,
              contextWindow: savedTerminal.sessionMeta.contextWindow || DEFAULT_AGY_CONTEXT_WINDOW,
              model: savedTerminal.model,
              sdkSessionId: savedTerminal.sdkSessionId,
            })
          } else {
            setSessionMeta(null)
          }
          return
        }
        if (message.role === 'user') {
          setIsStreaming(true)
          setIsResting(false)
        }
        if (message.parentToolUseId) {
          const bucket = subagentMessagesRef.current.get(message.parentToolUseId) || []
          if (!bucket.some(m => m.id === message.id)) {
            bucket.push(message)
            subagentMessagesRef.current.set(message.parentToolUseId, bucket)
            if (taskModal?.taskId === message.parentToolUseId) setTaskModalTick(t => t + 1)
          }
          subagentStreams.delete(message.parentToolUseId)
          return
        }
        const prevThinking = streamingThinkingStore.peek()
        const finalMsg = (!message.thinking && prevThinking && message.role === 'assistant')
          ? { ...message, thinking: prevThinking }
          : message
        setMessages(prev => {
          const interruptedContinuation = finalMsg.role === 'user'
            ? extractInterruptedContinuation(finalMsg.content)
            : null
          const nextPrev = interruptedContinuation
            ? prev.filter(m => !(
              !isToolCall(m) &&
              (m as ClaudeMessage).role === 'user' &&
              (m as ClaudeMessage).content === interruptedContinuation &&
              Math.abs((m as ClaudeMessage).timestamp - finalMsg.timestamp) < 10000
            ))
            : prev
          const existingMessageIndex = nextPrev.findIndex(m => m.id === finalMsg.id)
          if (existingMessageIndex >= 0) {
            const existing = nextPrev[existingMessageIndex]
            if (!isToolCall(existing) && (existing as ClaudeMessage).status) {
              const copy = [...nextPrev]
              copy[existingMessageIndex] = { ...(existing as ClaudeMessage), status: undefined }
              return copy
            }
            return nextPrev
          }
          if (finalMsg.role === 'user') {
            const dupIdx = nextPrev.findIndex(m =>
              !isToolCall(m) && (m as ClaudeMessage).role === 'user' &&
              (m as ClaudeMessage).content === finalMsg.content &&
              Math.abs((m as ClaudeMessage).timestamp - finalMsg.timestamp) < 5000
            )
            if (dupIdx >= 0) {
              const dup = nextPrev[dupIdx] as ClaudeMessage
              if (dup.status) {
                const copy = [...nextPrev]
                copy[dupIdx] = { ...dup, status: undefined }
                return copy
              }
              return nextPrev
            }
          }
          if (finalMsg.role === 'assistant' && finalMsg.content.trim()) {
            const last = nextPrev[nextPrev.length - 1]
            if (last && !isToolCall(last) && (last as ClaudeMessage).role === 'assistant') {
              const lastMsg = last as ClaudeMessage
              const merged: ClaudeMessage = {
                ...lastMsg,
                content: [lastMsg.content.trimEnd(), finalMsg.content.trimStart()].filter(Boolean).join('\n\n'),
                thinking: [lastMsg.thinking, finalMsg.thinking].filter(Boolean).join('\n\n') || undefined,
                timestamp: finalMsg.timestamp,
              }
              return [...nextPrev.slice(0, -1), merged]
            }
          }
          if (alreadySeen) return nextPrev
          return [...nextPrev, finalMsg]
        })
        streamingThinkingStore.reset('')
        streamingTextStore.reset('')
      }),

      api.onToolUse((sid: string, tool: unknown) => {
        if (sid !== sessionId) return
        noteAgentEvent()
        workspaceStore.updateTerminalActivity(sessionId)
        setSessionMeta(prev => clearRuntimeStatusMeta(prev))
        const normalizedTool = normalizeMessageItem(tool)
        if (!normalizedTool || !isToolCall(normalizedTool)) {
          host.debug.log('[AgyAgentPanel] ignored malformed tool-use payload')
          return
        }
        const toolCall = normalizedTool
        if (toolCall.parentToolUseId) {
          const bucket = subagentMessagesRef.current.get(toolCall.parentToolUseId) || []
          if (!bucket.some(m => 'toolName' in m && m.id === toolCall.id)) {
            bucket.push(toolCall)
            subagentMessagesRef.current.set(toolCall.parentToolUseId, bucket)
            if (taskModal?.taskId === toolCall.parentToolUseId) setTaskModalTick(t => t + 1)
          }
          return
        }
        if (toolCall.toolName === 'EnterPlanMode') {
          setActivePlanFile(null)
          setPlanFileShownAt(null)
        } else if (toolCall.toolName === 'ExitPlanMode' && toolCall.input.planFilePath) {
          setActivePlanFile(String(toolCall.input.planFilePath))
          setPlanFileTrigger(n => n + 1)
          setPlanFileShownAt(Date.now())
          dismissedPlanFileRef.current = null
        }
        const isAgentTool = toolCall.toolName === 'Agent' || toolCall.toolName === 'Task'
        const doUpdate = () => setMessages(prev => {
          if (prev.some(m => 'toolName' in m && m.id === toolCall.id)) return prev
          return [...prev, toolCall]
        })
        if (isAgentTool) flushSync(doUpdate)
        else doUpdate()
      }),

      api.onToolResult((sid: string, result: unknown) => {
        if (sid !== sessionId) return
        noteAgentEvent()
        workspaceStore.updateTerminalActivity(sessionId)
        const { id, ...updates } = result as { id: string; status: string; result?: string; description?: string; completedAt?: number }
        if (updates.status && updates.status !== 'running') updates.completedAt = Date.now()
        let foundInSubagent = false
        for (const [parentId, bucket] of subagentMessagesRef.current.entries()) {
          const idx = bucket.findIndex(m => 'toolName' in m && m.id === id)
          if (idx !== -1) {
            bucket[idx] = { ...bucket[idx], ...updates } as ClaudeToolCall
            foundInSubagent = true
            if (taskModal?.taskId === parentId) setTaskModalTick(t => t + 1)
            break
          }
        }
        if (foundInSubagent) return
        const isAgentStatusChange = updates.status && updates.status !== 'running'
        const doResultUpdate = () => setMessages(prev => prev.map(m => {
          if ('toolName' in m && m.id === id) {
            if (m.toolName === 'Task' || m.toolName === 'Agent') {
              subagentStreams.delete(id)
            }
            return { ...m, ...updates } as ClaudeToolCall
          }
          return m
        }))
        if (isAgentStatusChange) flushSync(doResultUpdate)
        else doResultUpdate()
      }),

      api.onTurnEnd((sid: string, payload) => {
        if (sid !== sessionId) return
        const reason = payload?.reason
        if (reason === 'aborted' || reason === 'error' || reason === 'interrupted') markInterruptedTurn()
        setIsStreaming(false)
        setIsInterrupted(false)
        setSessionMeta(prev => clearRuntimeStatusMeta(prev))
        setStreamingText('')
        setStreamingThinking('')
        if (reason === 'aborted' || reason === 'error') {
          setPendingPermission(null)
          setPendingQuestion(null)
          setMessages(prev => prev.map(m => {
            if ('toolName' in m && (m as ClaudeToolCall).status === 'running') {
              return { ...m, status: 'error', denied: true } as ClaudeToolCall
            }
            return m
          }))
        }
      }),

      api.onResult((sid: string, resultData: unknown) => {
        if (sid !== sessionId) return
        setIsStreaming(false)
        setIsInterrupted(false)
        setSessionMeta(prev => clearRuntimeStatusMeta(prev))
        setStreamingText('')
        setStreamingThinking('')
        const rd = resultData as { result?: string; subtype?: string } | undefined
        if (rd?.result && rd.subtype === 'success') {
          setMessages(prev => {
            const resultText = rd.result!
            const currentTurnIdx = currentTurnMsgIdRef.current
              ? prev.findIndex(m => m.id === currentTurnMsgIdRef.current)
              : -1
            const candidates = currentTurnIdx >= 0
              ? prev.slice(currentTurnIdx + 1)
              : prev.filter(m => 'timestamp' in m && Date.now() - (m as ClaudeMessage).timestamp < 3000)
            const alreadyShown = candidates.some(m =>
              'role' in m && m.role === 'assistant' && typeof m.content === 'string' &&
              (m.content === resultText || m.content.includes(resultText) || resultText.includes(m.content))
            )
            if (alreadyShown) return prev
            return [...prev, {
              id: `result-${Date.now()}`,
              sessionId,
              role: 'assistant' as const,
              content: resultText,
              timestamp: Date.now(),
            }]
          })
        }
      }),

      api.onError((sid: string, error: string) => {
        if (sid !== sessionId) return
        setMessages(prev => [...prev, {
          id: `err-${Date.now()}`,
          sessionId: sid,
          role: 'system' as const,
          content: `Error: ${error}`,
          timestamp: Date.now(),
        }])
        setIsStreaming(false)
        setIsInterrupted(false)
        setSessionMeta(prev => clearRuntimeStatusMeta(prev))
      }),

      api.onStream((sid: string, data: unknown) => {
        if (sid !== sessionId) return
        setIsStreaming(true)
        const d = data as { text?: string; thinking?: string; parentToolUseId?: string }
        if (d.text || d.thinking) noteAgentEvent()
        workspaceStore.updateTerminalActivity(sessionId)
        setSessionMeta(prev => clearRuntimeStatusMeta(prev))
        if (d.parentToolUseId) {
          subagentStreams.append(d.parentToolUseId, d)
        } else {
          if (d.text) streamingTextStore.append(d.text)
          if (d.thinking) streamingThinkingStore.append(d.thinking)
        }
      }),

      api.onStatus((sid: string, meta: unknown) => {
        if (sid !== sessionId) return
        noteAgentEvent()
        const m = meta as unknown as SessionMeta
        if (host.debug.isDebugMode === true) {
          host.debug.log(`${tag} onStatus sdkSessionId=${(m.sdkSessionId || '').slice(0, 8)} model=${m.model || ''}`)
        }
        if (typeof m.isStreaming === 'boolean') {
          setIsStreaming(m.isStreaming)
        } else if (m.runtimeStatus) {
          setIsStreaming(true)
        }
        const normalizedMeta: SessionMeta = {
          ...m,
          contextWindow: m.contextWindow > 0 ? m.contextWindow : DEFAULT_AGY_CONTEXT_WINDOW,
        }
        setSessionMeta(normalizedMeta)
        adoptHostSessionMeta(normalizedMeta)
        if (m.model) {
          setCurrentModel(m.model)
          workspaceStore.updateTerminalModel(sessionId, m.model)
          void refreshSupportedEfforts(m.effort)
        }
        if (normalizedMeta.contextWindow > 0 || normalizedMeta.totalCost > 0 || normalizedMeta.inputTokens > 0) {
          workspaceStore.setTerminalSessionMeta(sessionId, {
            totalCost: normalizedMeta.totalCost,
            inputTokens: normalizedMeta.inputTokens,
            outputTokens: normalizedMeta.outputTokens,
            durationMs: normalizedMeta.durationMs,
            numTurns: normalizedMeta.numTurns,
            contextWindow: normalizedMeta.contextWindow,
            cacheReadTokens: normalizedMeta.cacheReadTokens,
            cacheCreationTokens: normalizedMeta.cacheCreationTokens,
          })
        }
        if (m.permissionMode) {
          setPermissionMode(m.permissionMode)
          workspaceStore.updateTerminalPermissionMode(sessionId, m.permissionMode)
        }
        if (m.sdkSessionId) {
          setHasSdkSession(true)
          workspaceStore.setTerminalSdkSessionId(sessionId, m.sdkSessionId)
        } else if (Object.prototype.hasOwnProperty.call(m, 'sdkSessionId')) {
          setHasSdkSession(false)
          workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
        }
      }),

      api.onCommands((sid: string, commands: unknown) => {
        if (sid !== sessionId) return
        if (Array.isArray(commands)) {
          setSlashCommands(commands as SlashCommandInfo[])
        }
      }),

      api.onPermissionRequest((sid: string, data: unknown) => {
        if (sid !== sessionId) return
        setPendingPermission(data as PendingPermission)
        setPermissionFocus(0)
        setPermissionCustomText('')
      }),

      api.onAskUser((sid: string, data: unknown) => {
        if (sid !== sessionId) return
        setPendingQuestion(normalizePendingAskUser(data) as PendingAskUser)
        setAskAnswers({})
        setAskOtherText({})
      }),

      api.onAskUserResolved((sid: string, toolUseId: string) => {
        if (sid !== sessionId) return
        setPendingQuestion(prev => {
          if (!prev) return null
          if (toolUseId && prev.toolUseId && prev.toolUseId !== toolUseId) return prev
          return null
        })
      }),

      api.onPermissionResolved((sid: string, toolUseId: string) => {
        if (sid !== sessionId) return
        setPendingPermission(prev => {
          if (!prev) return null
          if (toolUseId && prev.toolUseId && prev.toolUseId !== toolUseId) return prev
          return null
        })
      }),

      api.onSessionReset((sid: string) => {
        if (sid !== sessionId) return
        historyItemsReceivedRef.current = false
        resetSubagentState()
        setMessages([])
        resetArchivePage()
        setLoadedArchive([])
        autoLoadedArchiveSessionRef.current = null
        archivedCountRef.current = 0
        loadedFromArchiveRef.current = 0
        archivedIdsRef.current = new Set()
        seenMessageIds.clear()
        setHasMoreArchived(false)
        setStreamingText('')
        setStreamingThinking('')
        setPendingPermission(null)
        setPendingQuestion(null)
        setAskAnswers({})
        setAskOtherText({})
        setSessionMeta(null)
        setHasSdkSession(false)
        setIsResting(false)
        setActivePlanFile(null)
        dismissedPlanFileRef.current = null
        workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
      }),

      api.onResumeLoading((sid: string, loading: boolean) => {
        if (sid !== sessionId) return
        setIsResumingHistory(loading)
      }),

      api.onHistory((sid: string, items: unknown[]) => {
        if (sid !== sessionId) return
        archiveDlog(`${tag} onHistory items=${(items as unknown[]).length}`)
        historyItemsReceivedRef.current = true
        historyLoadedRef.current = true
        setIsResumingHistory(false)
        const mainItems: MessageItem[] = []
        const subagentBuckets = new Map<string, MessageItem[]>()
        for (const item of normalizeMessageItems(items)) {
          const parentId = (item as { parentToolUseId?: string }).parentToolUseId
          if (parentId) {
            const bucket = subagentBuckets.get(parentId) || []
            bucket.push(item)
            subagentBuckets.set(parentId, bucket)
          } else {
            mainItems.push(item)
          }
        }
        subagentMessagesRef.current.replace(subagentBuckets)
        for (let i = mainItems.length - 1; i >= 0; i--) {
          const it = mainItems[i]
          if ('toolName' in it && (it.toolName === 'EnterPlanMode' || it.toolName === 'ExitPlanMode')) {
            if (it.toolName === 'ExitPlanMode' && it.input?.planFilePath) {
              const pf = String(it.input.planFilePath)
              const shownAt = typeof it.timestamp === 'number' ? it.timestamp : Date.now()
              if (dismissedPlanFileRef.current !== pf && Date.now() - shownAt < PLAN_BADGE_TTL_MS) {
                setActivePlanFile(pf)
                setPlanFileShownAt(shownAt)
              }
            }
            break
          }
        }
        const historyItems = dedupeMessagesById(mainItems)
        const archiveHistoryItems = transcriptArchivePrefix(historyItems)
        const liveHistoryItems = historyItems.slice(archiveHistoryItems.length)
        if (historyItems.length > 0 || loadedFromArchiveRef.current === 0) {
          resetArchivePage()
          const revision = archiveRevisionRef.current
          setLoadedArchive([])
          archivedCountRef.current = 0
          loadedFromArchiveRef.current = 0
          setHasMoreArchived(false)
          archivedIdsRef.current = new Set()
          seenMessageIds.clear()
          archivingRef.current = true
          serializeArchiveWrite(async () => {
            if (!await host.claude.clearArchive(sessionId)) return false
            if (revision !== archiveRevisionRef.current) return false
            return persistTranscriptArchive(archiveHistoryItems, batch => revision === archiveRevisionRef.current
              ? host.claude.archiveMessages(sessionId, batch) : Promise.resolve(false))
          })
            .then(ok => {
              if (revision !== archiveRevisionRef.current) return
              archivingRef.current = false
              if (ok) {
                for (const item of archiveHistoryItems) archivedIdsRef.current.add(item.id)
                archivedCountRef.current = archiveHistoryItems.length
                setHasMoreArchived(archiveHistoryItems.length > 0)
                setMessages(prev => [...prev])
              } else {
                setMessages(prev => dedupeMessagesById([...archiveHistoryItems, ...prev]))
              }
            })
            .catch(() => {
              if (revision !== archiveRevisionRef.current) return
              archivingRef.current = false
              setMessages(prev => dedupeMessagesById([...archiveHistoryItems, ...prev]))
            })
        }
        for (const item of historyItems) seenMessageIds.add(item.id)
        setStreamingText('')
        setStreamingThinking('')

        const tState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
        if (!pendingPromptSentRef.current && (tState?.pendingPrompt || tState?.pendingImages?.length)) {
          pendingPromptSentRef.current = true
          const prompt = tState.pendingPrompt || ''
          const images = tState.pendingImages
          workspaceStore.setTerminalPendingPrompt(sessionId, '')
          setMessages([...liveHistoryItems, {
            id: `user-pending-${Date.now()}`,
            sessionId,
            role: 'user' as const,
            content: prompt,
            timestamp: Date.now(),
          }])
          scrollToBottomAfterRender()
          setIsStreaming(true)
          void sendAgyMessage(prompt, images)
        } else {
          setMessages(liveHistoryItems)
          scrollToBottomAfterRender()
        }
      }),

      api.onModeChange((sid: string, mode: string) => {
        if (sid !== sessionId) return
        setPermissionMode(mode)
        workspaceStore.updateTerminalPermissionMode(sessionId, mode)
      }),

      api.onPromptSuggestion((sid: string, suggestion: string) => {
        if (sid !== sessionId) return
        setPromptSuggestion(suggestion)
      }),

      api.onWorktreeInfo((sid: string, info: { branchName: string; worktreePath: string; sourceBranch: string; gitRoot?: string } | null) => {
        if (sid !== sessionId) return
        setWorktreeInfo(info)
        workspaceStore.setTerminalWorktreeInfo(sessionId, info?.worktreePath, info?.branchName)
      }),
    ]

    return () => {
      host.debug.log(`${tag} unsubscribing IPC events`)
      unsubs.forEach(unsub => unsub())
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, archiveDlog, resetSubagentState])

  const remoteDisconnectNoticeId = `sys-remote-disconnected-${sessionId}`

  const adoptHostPendingPrompts = useCallback((state: ClaudeSessionState | null | undefined) => {
    const permission = state?.pendingPermission as PendingPermission | null | undefined
    if (permission?.toolUseId) {
      setPendingPermission(prev => {
        if (prev?.toolUseId === permission.toolUseId) return prev
        setPermissionFocus(0)
        setPermissionCustomText('')
        return permission
      })
    }
    const question = (state as { pendingAskUser?: unknown } | null | undefined)?.pendingAskUser
    if (question) {
      const normalized = normalizePendingAskUser(question) as PendingAskUser | null
      if (normalized?.toolUseId) {
        setPendingQuestion(prev => (prev?.toolUseId === normalized.toolUseId ? prev : normalized))
      }
    }
  }, [])

  const previousRemoteConnectedRef = useRef(isRemoteConnected)
  useEffect(() => {
    const wasConnected = previousRemoteConnectedRef.current
    previousRemoteConnectedRef.current = isRemoteConnected
    if (wasConnected && !isRemoteConnected) {
      clearStartedSessionTracking(sessionId)
      host.debug.log(`[Agy:${sessionId.slice(0, 8)}] remote disconnected; cleared cached session startup state`)
      return
    }
    if (!wasConnected && isRemoteConnected) {
      setMessages(prev => prev.map(m => (!isToolCall(m) && m.id === remoteDisconnectNoticeId)
        ? { ...m, content: 'Remote connection restored — your message is still in the input box, ready to resend.', timestamp: Date.now() }
        : m))
      void host.claude.getSessionState(sessionId)
        .then(state => adoptHostPendingPrompts(state as unknown as ClaudeSessionState))
        .catch(() => {})
    }
  }, [isRemoteConnected, sessionId, remoteDisconnectNoticeId, adoptHostPendingPrompts])

  const ensureSessionStarted = useCallback(async () => {
    const existingStart = startedSessionPromises.get(sessionId)
    if (existingStart) {
      await existingStart
      return
    }

    const startPromise = (async () => {
      const stag = `[Agy:${sessionId.slice(0, 8)}]`
      const dlog = (...args: unknown[]) => host.debug.log(...args)
      await waitForTauriAgentListeners()
      const terminalState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
      const savedSdkSessionId = terminalState?.sdkSessionId
      const savedModel = terminalState?.model
      const useWorktree = terminalState?.agentPreset === 'agy-agent-worktree' || !!terminalState?.worktreePath
      const globalSettings = settingsStore.getSettings()
      const effectiveModel = resolveAgyModel(currentModel || savedModel, globalSettings.defaultAgyModel)
      const effectiveEffort = normalizeAgyEffort(effortLevel, availableEfforts)

      const existingState = await host.claude.getSessionState(sessionId)
      if (existingState) {
        dlog(`${stag} ensureSessionStarted: existing session`)
        if (isRemoteConnected && savedSdkSessionId) {
          await host.claude.clientResume(
            sessionId,
            savedSdkSessionId,
            cwd,
            effectiveModel,
            undefined,
            useWorktree ? true : undefined,
            terminalState?.worktreePath,
            terminalState?.worktreeBranch,
            terminalState?.agentPreset,
            undefined,
            undefined,
            permissionMode,
            effectiveEffort,
          ).catch(() => {})
        }
        return
      }

      if (savedSdkSessionId) {
        const owner = workspaceStore.findSdkSessionOwner(savedSdkSessionId, terminalState?.agentPreset, sessionId)
        if (owner) {
          dlog(`${stag} ensureSessionStarted: sdkSessionId already owned by ${owner.id}; focusing owner and starting fresh`)
          workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
          workspaceStore.setFocusedTerminal(owner.id)
        } else {
          dlog(`${stag} ensureSessionStarted: resume sdkSessionId=${savedSdkSessionId.slice(0, 8)}`)
          if (isRemoteConnected) {
            await host.claude.clientResume(
              sessionId,
              savedSdkSessionId,
              cwd,
              effectiveModel,
              undefined,
              useWorktree ? true : undefined,
              terminalState?.worktreePath,
              terminalState?.worktreeBranch,
              terminalState?.agentPreset,
              undefined,
              undefined,
              permissionMode,
              effectiveEffort,
            )
            return
          }
          const resumeResult = await host.claude.resumeSession(
            sessionId,
            savedSdkSessionId,
            cwd,
            effectiveModel,
            undefined,
            useWorktree ? true : undefined,
            terminalState?.worktreePath,
            terminalState?.worktreeBranch,
            terminalState?.agentPreset,
            undefined,
            undefined,
            permissionMode,
            effectiveEffort,
          ) as { stale?: boolean } | null
          if (!resumeResult?.stale) return
          dlog(`${stag} ensureSessionStarted: stale sdkSessionId=${savedSdkSessionId.slice(0, 8)}; starting fresh session`)
          workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
        }
      }

      dlog(`${stag} ensureSessionStarted: startSession`)
      await host.claude.startSession(sessionId, {
        cwd,
        permissionMode,
        model: effectiveModel || undefined,
        effort: effectiveEffort,
        agentPreset: terminalState?.agentPreset,
        ...(useWorktree ? { useWorktree: true, worktreePath: terminalState?.worktreePath, worktreeBranch: terminalState?.worktreeBranch } : {}),
      })
    })().catch((err: unknown) => {
      clearStartedSessionTracking(sessionId)
      throw err
    })

    startedSessions.add(sessionId)
    startedSessionPromises.set(sessionId, startPromise)
    await startPromise
  }, [sessionId, cwd, currentModel, effortLevel, availableEfforts, permissionMode, isRemoteConnected])

  useEffect(() => {
    const stag = `[Agy:${sessionId.slice(0, 8)}]`
    const dlog = (...args: unknown[]) => host.debug.log(...args)
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const retryBackoff = createBackoff()
    cancelStartedSessionCleanup(sessionId)
    const initialize = async () => {
      try {
        await ensureSessionStarted()
        retryBackoff.reset()
        if (cancelled) return
        setMessages(prev => prev.filter(m => m.id !== `sys-resume-failed-${sessionId}`))
        const existingState = await host.claude.getSessionState(sessionId)
        if (cancelled || !existingState) return
        const existingMessages = normalizeMessageItems(existingState.messages)
        historyLoadedRef.current = true
        setIsResumingHistory(false)
        const terminalState = workspaceStore.getState().terminals.find(t => t.id === sessionId)
        let sentPendingPrompt = false
        if (!pendingPromptSentRef.current && (terminalState?.pendingPrompt || terminalState?.pendingImages?.length)) {
          sentPendingPrompt = true
          pendingPromptSentRef.current = true
          const prompt = terminalState.pendingPrompt || ''
          const images = terminalState.pendingImages
          workspaceStore.setTerminalPendingPrompt(sessionId, '')
          setMessages([...existingMessages, {
            id: `user-pending-${Date.now()}`,
            sessionId,
            role: 'user' as const,
            content: prompt,
            timestamp: Date.now(),
          }])
          scrollToBottomAfterRender()
          setIsStreaming(true)
          void sendAgyMessage(prompt, images)
        } else if (existingMessages.length > 0) {
          for (const item of existingMessages) seenMessageIds.add(item.id)
          setMessages(dedupeMessagesById(existingMessages))
        } else if (
          messageCountRef.current === 0 &&
          !historyItemsReceivedRef.current &&
          archivedCountRef.current === 0 &&
          loadedFromArchiveRef.current === 0
        ) {
          setMessages([])
        }
        if (!sentPendingPrompt && typeof existingState.isStreaming === 'boolean') {
          setIsStreaming(existingState.isStreaming)
          setStreamingText(existingState.streamingText || '')
          setStreamingThinking(existingState.streamingThinking || '')
        }
        adoptHostPendingPrompts(existingState as unknown as ClaudeSessionState)
        const meta = await host.claude.getSessionMeta(sessionId).catch(() => null)
        if (cancelled || !meta) return
        const typedMeta = meta as unknown as SessionMeta
        const normalizedMeta: SessionMeta = {
          ...typedMeta,
          contextWindow: typedMeta.contextWindow > 0 ? typedMeta.contextWindow : DEFAULT_AGY_CONTEXT_WINDOW,
        }
        setSessionMeta(normalizedMeta)
        adoptHostSessionMeta(normalizedMeta)
        if (normalizedMeta.model) {
          setCurrentModel(normalizedMeta.model)
          workspaceStore.updateTerminalModel(sessionId, normalizedMeta.model)
        }
        if (!normalizedMeta.sdkSessionId) {
          setHasSdkSession(false)
        }
        void refreshSupportedModels()
        void refreshSupportedEfforts(normalizedMeta.effort)
      } catch (err: unknown) {
        if (!cancelled) {
          setIsResumingHistory(false)
          const message = formatUnknownError(err)
          if (isAgentSessionCollision(message)) {
            const replacementId = workspaceStore.repairTerminalIdentityCollision(sessionId)
            dlog(`${stag} repaired duplicate profile session identity replacement=${replacementId?.slice(0, 8) || 'failed'} detail=${message}`)
            return
          }
          dlog(`${stag} mount effect init failed: ${formatError(err, { sessionId })}`)
          setMessages(prev => [...prev.filter(m => m.id !== `sys-resume-failed-${sessionId}`), {
            id: `sys-resume-failed-${sessionId}`,
            sessionId,
            role: 'system' as const,
            content: t('claude.sessionResumeFailed', { message }),
            timestamp: Date.now(),
          }])
          retryTimer = setTimeout(() => { void initialize() }, retryBackoff.next())
        }
      }
    }
    void initialize()
    return () => {
      clearTimeout(retryTimer)
      cancelled = true
      scheduleStartedSessionCleanup(sessionId)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, cwd, isRemoteConnected])

  const refreshActiveSessionMeta = useCallback(() => {
    host.claude.getSessionMeta(sessionId).then(meta => {
      if (!meta) return
      const nextMeta = meta as unknown as SessionMeta
      const normalizedMeta: SessionMeta = {
        ...nextMeta,
        contextWindow: nextMeta.contextWindow > 0 ? nextMeta.contextWindow : DEFAULT_AGY_CONTEXT_WINDOW,
      }
      setSessionMeta(previous => JSON.stringify(previous) === JSON.stringify(normalizedMeta) ? previous : normalizedMeta)
      adoptHostSessionMeta(normalizedMeta)
      if (normalizedMeta.model) {
        setCurrentModel(normalizedMeta.model)
        workspaceStore.updateTerminalModel(sessionId, normalizedMeta.model)
      }
    }).catch(() => {})
    void host.claude.isResting(sessionId).then(resting => {
      setIsResting(resting === true)
    }).catch(() => {})
  }, [sessionId, adoptHostSessionMeta])
  usePanelActiveEffect(activation, refreshActiveSessionMeta)

  useEffect(() => {
    if (showModelList) {
      void refreshSupportedModels()
    }
  }, [showModelList, refreshSupportedModels])

  useEffect(() => {
    if (!sessionMeta?.sdkSessionId) return
    let cancelled = false
    const cancelRefresh = scheduleAgentMetadataRefresh(() => {
      if (cancelled) return
      void refreshSupportedModels()
      void refreshSupportedEfforts(sessionMeta?.effort)
      host.claude.getAccountInfo(sessionId).then(info => {
        if (!cancelled && info) setAccountInfo(info as AgyAccountInfo)
      }).catch(() => {})
      host.claude.getSupportedCommands(sessionId).then((cmds: SlashCommandInfo[]) => {
        if (!cancelled && Array.isArray(cmds) && cmds.length > 0) {
          setSlashCommands(cmds)
        }
      }).catch(() => {})
    })
    return () => {
      cancelled = true
      cancelRefresh()
    }
  }, [sessionId, sessionMeta?.sdkSessionId, sessionMeta?.effort, refreshSupportedModels, refreshSupportedEfforts])

  const watchActiveGitBranch = useCallback(() => {
    let disposed = false
    const refreshGitBranch = () => {
      host.git.getBranch(cwd)
        .then(branch => { if (!disposed) setGitBranch(branch) })
        .catch(() => { if (!disposed) setGitBranch(null) })
    }
    refreshGitBranch()
    const interval = window.setInterval(refreshGitBranch, 5000)
    const handleFocus = () => refreshGitBranch()
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshGitBranch()
    }
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      disposed = true
      window.clearInterval(interval)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [cwd])
  usePanelActiveEffect(activation, watchActiveGitBranch)

  useEffect(() => {
    if (!taskModal) return
    const existing = subagentMessagesRef.current.get(taskModal.taskId)
    if (existing && existing.length > 0) return
    const parentTask = allMessages.find(m => isToolCall(m) && m.id === taskModal.taskId) as ClaudeToolCall | undefined
    if (parentTask?.status === 'running') return
    subagentMessagesRef.current.load(taskModal.taskId,
      async () => await host.claude.fetchSubagentMessages(sessionId, taskModal.taskId) as MessageItem[],
    ).then(msgs => {
      if (msgs && msgs.length > 0) setTaskModalTick(t => t + 1)
    }).catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskModal?.taskId])

  useEffect(() => {
    const requestId = ++filePickerSearchRequestRef.current
    const query = filePickerQuery.trim()
    if (!showFilePicker || !query) {
      setFilePickerResults([])
      setFilePickerIndex(0)
      setFilePickerLoading(false)
      setFilePickerError(null)
      return
    }
    setFilePickerResults([])
    setFilePickerIndex(0)
    setFilePickerLoading(true)
    setFilePickerError(null)
    const timer = setTimeout(() => {
      host.fs.search(cwd, query, true).then((results: FilePickerSearchEntry[]) => {
        if (filePickerSearchRequestRef.current !== requestId) return
        const prepared = prepareFilePickerResults(results, query)
        setFilePickerResults(prepared)
        setFilePickerIndex(0)
      }).catch((error) => {
        if (filePickerSearchRequestRef.current !== requestId) return
        const message = formatUnknownError(error)
        setFilePickerResults([])
        setFilePickerError(`${isRemoteConnected ? 'Remote file search failed' : 'File search failed'}: ${message}`)
      }).finally(() => {
        if (filePickerSearchRequestRef.current === requestId) setFilePickerLoading(false)
      })
    }, isRemoteConnected ? 250 : 150)
    return () => {
      clearTimeout(timer)
      if (filePickerSearchRequestRef.current === requestId) filePickerSearchRequestRef.current += 1
    }
  }, [filePickerQuery, showFilePicker, cwd, isRemoteConnected])

  const focusActiveTextarea = useCallback(() => {
    textareaRef.current?.focus()
  }, [])
  usePanelActiveEffect(activation, focusActiveTextarea)

  const handleModelSelect = useCallback(async (modelValue: string) => {
    setShowModelList(false)
    const previousModel = currentModel
    setCurrentModel(modelValue)
    setTimeout(() => textareaRef.current?.focus(), 0)
    try {
      await host.claude.setModel(sessionId, modelValue, settingsStore.getSettings().autoCompactWindow)
    } catch (error) {
      setCurrentModel(previousModel)
      host.debug.log(`[Agy:${sessionId.slice(0, 8)}] setModel failed: ${formatErrorMessage(error, 'unknown error')}`)
      setEffortChangeError(formatErrorMessage(error, 'Unable to change model.'))
      return
    }
    workspaceStore.updateTerminalModel(sessionId, modelValue)
    await refreshSupportedEfforts()
  }, [sessionId, currentModel, refreshSupportedEfforts])

  const handleResumeSelect = useCallback(async (sdkSessionId: string, knownSession = false) => {
    host.debug.log(`[Agy:${sessionId.slice(0, 8)}] handleResumeSelect sdkSessionId=${sdkSessionId.slice(0, 8)}`)
    const owner = workspaceStore.findSdkSessionOwner(sdkSessionId, terminal?.agentPreset, sessionId)
    if (owner) {
      workspaceStore.setFocusedTerminal(owner.id)
      setShowResumeList(false)
      setResumeSessions([])
      setResumeLoading(false)
      window.alert(`This Antigravity session is already open in "${owner.alias || owner.title}". Switched to that session instead.`)
      return
    }
    if (!knownSession) {
      setResumeLoading(true)
      try {
        const latest = (await host.claude.listSessions(cwd, 'agy')) || []
        if (!latest.some((s: SessionSummary) => s.sdkSessionId === sdkSessionId)) {
          setResumeSessions(latest)
          setShowResumeList(true)
          return
        }
      } catch {
        setResumeSessions([])
        setShowResumeList(true)
        return
      } finally {
        setResumeLoading(false)
      }
    }
    setShowResumeList(false)
    setResumeSessions([])
    resetSubagentState()
    historyItemsReceivedRef.current = false
    autoLoadedArchiveSessionRef.current = null
    setMessages([])
    resetArchivePage()
    setLoadedArchive([])
    archivedCountRef.current = 0
    loadedFromArchiveRef.current = 0
    archivedIdsRef.current = new Set()
    seenMessageIds.clear()
    setHasMoreArchived(false)
    setStreamingText('')
    setStreamingThinking('')
    setIsStreaming(false)
    setSessionMeta(null)
    clearStartedSessionTracking(sessionId)
    historyLoadedRef.current = true
    const resumeUsesWorktree = terminal?.agentPreset === 'agy-agent-worktree' || !!terminal?.worktreePath
    const resumeModel = resolveAgyModel(currentModel, settingsStore.getSettings().defaultAgyModel)
    const resumeEffort = normalizeAgyEffort(effortLevel, availableEfforts)
    await host.claude.resumeSession(
      sessionId,
      sdkSessionId,
      cwd,
      resumeModel,
      undefined,
      resumeUsesWorktree ? true : undefined,
      terminal?.worktreePath,
      terminal?.worktreeBranch,
      terminal?.agentPreset,
      undefined,
      undefined,
      permissionMode,
      resumeEffort,
    )
    workspaceStore.setTerminalSdkSessionId(sessionId, sdkSessionId)
  }, [sessionId, cwd, terminal?.agentPreset, terminal?.worktreePath, terminal?.worktreeBranch, currentModel, permissionMode, effortLevel, availableEfforts, resetSubagentState, resetArchivePage, seenMessageIds, setStreamingText, setStreamingThinking])

  const clearInput = useCallback(() => {
    inputValueRef.current = ''
    if (textareaRef.current) {
      textareaRef.current.value = ''
      textareaRef.current.style.height = 'auto'
    }
  }, [])

  const setInputValue = useCallback((val: string) => {
    inputValueRef.current = val
    if (textareaRef.current) {
      textareaRef.current.value = val
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + 'px'
    }
  }, [])

  const bindActiveSkillInsertion = useCallback(() => {
    const handler = (e: Event) => {
      const { name } = (e as CustomEvent).detail as { name: string }
      setInputValue('/' + name + ' ')
      textareaRef.current?.focus()
    }
    window.addEventListener('claude-insert-command', handler)
    return () => window.removeEventListener('claude-insert-command', handler)
  }, [setInputValue])
  usePanelActiveEffect(activation, bindActiveSkillInsertion)

  const reloadFeedback = useCallback((content: string) => {
    setMessages(prev => [...prev, {
      id: `sys-reload-${Date.now()}`,
      sessionId,
      role: 'system' as const,
      content,
      timestamp: Date.now(),
    }])
  }, [sessionId])
  const { reload: reloadSession, pending: reloadPending } = useSessionReload({
    sessionId,
    available: true,
    busy: sessionMeta?.runtimeStatus === 'reloading',
    ensureSessionStarted,
    onFeedback: reloadFeedback,
  })

  const handleSend = useCallback(async () => {
    const trimmed = inputValueRef.current.trim()
    if (!trimmed && attachedImages.length === 0 && attachedFiles.length === 0) return
    setUnseenFromId(null)

    if (trimmed) inputHistoryRef.current.push(trimmed)
    inputHistoryIndexRef.current = -1
    inputDraftRef.current = ''

    if (trimmed === '/bat-reload' || trimmed === '/reload') {
      clearInput()
      setShowSlashMenu(false)
      await reloadSession()
      return
    }
    if (reloadPending) return

    if (trimmed === '/rest') {
      clearInput()
      setShowSlashMenu(false)
      const ok = await host.claude.restSession(sessionId)
      if (ok) setIsResting(true)
      return
    }

    if (trimmed === '/wake') {
      clearInput()
      setShowSlashMenu(false)
      const ok = await host.claude.wakeSession(sessionId)
      if (ok) {
        setIsResting(false)
        setMessages(prev => [...prev, {
          id: `sys-wake-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: 'Antigravity session resumed.',
          timestamp: Date.now(),
        }])
      }
      return
    }

    const workerCommand = parseWorkerSlashCommand(trimmed)
    if (workerCommand) {
      clearInput()
      const content = await dispatchWorkerCommand(workerCommand, workspaceId)
      setMessages(prev => [...prev, {
        id: `sys-worker-${Date.now()}`,
        sessionId,
        role: 'system' as const,
        content,
        timestamp: Date.now(),
      }])
      return
    }

    if (trimmed === '/resume') {
      clearInput()
      setShowResumeList(true)
      return
    }

    if (trimmed === '/model') {
      clearInput()
      setShowModelList(true)
      return
    }

    if (trimmed === '/abort') {
      clearInput()
      void host.claude.abortSession(sessionId).then(result => {
        const failure = abortResultError(result)
        if (failure) {
          setMessages(prev => [...prev, {
            id: `err-abort-${Date.now()}`,
            sessionId,
            role: 'system' as const,
            content: `Warning: ${failure}`,
            timestamp: Date.now(),
          }])
          return
        }
        setIsStreaming(false)
        setIsInterrupted(false)
        setStreamingText('')
        setStreamingThinking('')
        setPendingPermission(null)
        setMessages(prev => {
          const updated = prev.map(m => {
            if ('toolName' in m && (m as ClaudeToolCall).status === 'running') {
              return { ...m, status: 'error', denied: true } as ClaudeToolCall
            }
            return m
          })
          return [...updated, {
            id: `sys-abort-${Date.now()}`,
            sessionId,
            role: 'system' as const,
            content: 'Session aborted.',
            timestamp: Date.now(),
          }]
        })
      }).catch(error => {
        setMessages(prev => [...prev, {
          id: `err-abort-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: `Warning: ${formatUnknownError(error)}`,
          timestamp: Date.now(),
        }])
      })
      return
    }

    if (!isStreaming && (trimmed === '/new' || trimmed === '/clear')) {
      clearInput()
      resetSubagentState()
      historyItemsReceivedRef.current = false
      autoLoadedArchiveSessionRef.current = null
      setMessages([])
      resetArchivePage()
      setLoadedArchive([])
      archivedCountRef.current = 0
      loadedFromArchiveRef.current = 0
      archivedIdsRef.current = new Set()
      seenMessageIds.clear()
      setHasMoreArchived(false)
      setStreamingText('')
      setStreamingThinking('')
      setIsResting(false)
      workspaceStore.setTerminalSdkSessionId(sessionId, undefined)
      await host.claude.resetSession(sessionId)
      return
    }

    const snippetCommand = parseSnippetSlashCommand(trimmed)
    if (snippetCommand) {
      clearInput()
      try {
        const snippets = snippetCommand.searchQuery
          ? await host.snippet.search(snippetCommand.searchQuery)
          : await host.snippet.getByWorkspace(workspaceId)
        const contextPrompt = buildSnippetContextPrompt(snippets as SnippetForContext[], snippetCommand, workspaceId)
        setMessages(prev => [...prev, {
          id: `user-${Date.now()}`,
          sessionId,
          role: 'user' as const,
          content: trimmed,
          timestamp: Date.now(),
        }])
        setIsStreaming(true)
        setIsInterrupted(false)
        setStreamingText('')
        setStreamingThinking('')
        await sendAgyMessage(contextPrompt)
      } catch {
        setMessages(prev => [...prev, {
          id: `error-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: 'Failed to load snippets.',
          timestamp: Date.now(),
        }])
      }
      return
    }

    const imageDataUrls = attachedImages.map(i => i.dataUrl)
    const filePaths = attachedFiles.map(f => f.path)
    clearInput()
    setAttachedImages([])
    setAttachedFiles([])
    setPromptSuggestion(null)
    setShowSlashMenu(false)
    setIsStreaming(true)
    setIsInterrupted(false)
    setIsResting(false)
    setStreamingText('')
    setStreamingThinking('')

    let promptToSend = trimmed
    if (filePaths.length > 0) {
      const filePrefix = filePaths.map(p => `@${p}`).join('\n')
      promptToSend = filePrefix + (trimmed ? '\n\n' + trimmed : '')
    }

    const shouldEchoUserMessageLocally = !isStreaming
    const imageNote = imageDataUrls.length > 0
      ? `\n[${imageDataUrls.length} image${imageDataUrls.length > 1 ? 's' : ''} attached]`
      : ''
    const fileNames = filePaths.map(p => p.split('/').pop()).join(', ')
    const fileNote = filePaths.length > 0
      ? `\n[${filePaths.length} file${filePaths.length > 1 ? 's' : ''} attached: ${fileNames}]`
      : ''
    const displayContent = (trimmed + imageNote + fileNote).replace(/^\n/, '')
    const userMsgId = `user-${Date.now()}`
    currentTurnMsgIdRef.current = userMsgId
    if (shouldEchoUserMessageLocally) {
      setMessages(prev => [...prev, {
        id: userMsgId,
        sessionId,
        role: 'user' as const,
        content: displayContent,
        timestamp: Date.now(),
        status: isRemoteConnected ? ('sending' as const) : undefined,
      }])
    }

    try {
      const result = await sendAgyMessage(
        promptToSend,
        imageDataUrls.length > 0 ? imageDataUrls : undefined,
        undefined,
        { id: userMsgId, displayContent },
      ) as { ok?: boolean; error?: string; errorEmitted?: boolean } | undefined
      if (result?.ok === false) {
        throw new AgySendError(
          result.error || 'Antigravity rejected the request.',
          result.errorEmitted === true,
        )
      }
      if (isRemoteConnected) {
        setMessages(prev => prev.map(m => (!isToolCall(m) && m.id === userMsgId) ? { ...m, status: 'sent' as const } : m))
      }
    } catch (err) {
      const message = formatUnknownError(err)
      setIsStreaming(false)
      setIsInterrupted(false)
      setStreamingText('')
      setStreamingThinking('')
      setPendingPermission(null)
      setSessionMeta(prev => clearRuntimeStatusMeta(prev))
      if (isRemoteDisconnectedError(message)) {
        setMessages(prev => {
          const withoutEcho = prev.filter(m => isToolCall(m) || m.id !== userMsgId)
          const notice = {
            id: remoteDisconnectNoticeId,
            sessionId,
            role: 'system' as const,
            content: 'Remote connection lost — your message was not sent and has been restored to the input box. Reconnecting automatically; please resend once the connection is back.',
            timestamp: Date.now(),
          }
          const existing = withoutEcho.findIndex(m => m.id === remoteDisconnectNoticeId)
          if (existing < 0) return [...withoutEcho, notice]
          const copy = [...withoutEcho]
          copy[existing] = notice
          return copy
        })
        if (trimmed && !inputValueRef.current.trim()) setInputValue(trimmed)
        return
      }
      if (isRemoteConnected) {
        setMessages(prev => prev.map(m => (!isToolCall(m) && m.id === userMsgId) ? { ...m, status: 'failed' as const } : m))
      }
      if (!(err instanceof AgySendError && err.alreadyReported)) {
        setMessages(prev => [...prev, {
          id: `err-send-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: `Error: ${message}`,
          timestamp: Date.now(),
        }])
      }
    }
  }, [
    attachedImages,
    attachedFiles,
    clearInput,
    setInputValue,
    reloadSession,
    reloadPending,
    sessionId,
    workspaceId,
    isStreaming,
    resetSubagentState,
    resetArchivePage,
    seenMessageIds,
    setStreamingText,
    setStreamingThinking,
    sendAgyMessage,
    isRemoteConnected,
    remoteDisconnectNoticeId,
  ])

  const handleInterrupt = useCallback(() => {
    if (!isStreaming) return
    if (host.debug.isDebugMode === true) {
      host.debug.log(`[Agy:${sessionId.slice(0, 8)}] handleInterrupt interruptTurn`)
    }
    void host.claude.interruptTurn(sessionId).then(async (result) => {
      const failure = abortResultError(result)
      if (failure) {
        return host.claude.abortSession(sessionId)
      }
      return result
    }).then(result => {
      const failure = abortResultError(result)
      if (failure) {
        setIsInterrupted(false)
        setMessages(prev => [...prev, {
          id: `err-interrupt-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: `Warning: ${failure}`,
          timestamp: Date.now(),
        }])
        return
      }
      markInterruptedTurn()
      setIsInterrupted(true)
      setStreamingText('')
      setStreamingThinking('')
      setPendingPermission(null)
    }).catch(error => {
      setIsInterrupted(false)
      setMessages(prev => [...prev, {
        id: `err-interrupt-${Date.now()}`,
        sessionId,
        role: 'system' as const,
        content: `Warning: ${formatUnknownError(error)}`,
        timestamp: Date.now(),
      }])
    })
    textareaRef.current?.focus()
  }, [sessionId, isStreaming, markInterruptedTurn, setStreamingText, setStreamingThinking])

  const handleStop = useCallback(() => {
    void host.claude.abortSession(sessionId).then(result => {
      const failure = abortResultError(result)
      if (failure) {
        setMessages(prev => [...prev, {
          id: `err-stop-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: `Warning: ${failure}`,
          timestamp: Date.now(),
        }])
        return
      }
      markInterruptedTurn()
      setIsStreaming(false)
      setIsInterrupted(false)
      setStreamingText('')
      setStreamingThinking('')
      setPendingPermission(null)
      setMessages(prev => {
        const updated = prev.map(m => {
          if ('toolName' in m && (m as ClaudeToolCall).status === 'running') {
            return { ...m, status: 'error', denied: true } as ClaudeToolCall
          }
          return m
        })
        return [...updated, {
          id: `sys-stop-${Date.now()}`,
          sessionId,
          role: 'system' as const,
          content: 'Interrupted by user. You can continue typing.',
          timestamp: Date.now(),
        }]
      })
    }).catch(error => {
      setMessages(prev => [...prev, {
        id: `err-stop-${Date.now()}`,
        sessionId,
        role: 'system' as const,
        content: `Warning: ${formatUnknownError(error)}`,
        timestamp: Date.now(),
      }])
    })
    textareaRef.current?.focus()
  }, [sessionId, markInterruptedTurn, setStreamingText, setStreamingThinking])

  const permissionModes = PERMISSION_MODES
  const permissionModeLabels = PERMISSION_MODE_LABELS

  const handlePermissionModeCycle = useCallback(async () => {
    const allowBypass = settingsStore.getSettings().allowBypassPermissions
    const availableModes: readonly (typeof permissionModes[number])[] = allowBypass
      ? permissionModes
      : permissionModes.filter(m => m !== 'bypassPermissions' && m !== 'bypassPlan')
    const idx = availableModes.indexOf(permissionMode as typeof permissionModes[number])
    const nextMode = availableModes[(idx + 1) % availableModes.length]
    setPermissionMode(nextMode)
    workspaceStore.updateTerminalPermissionMode(sessionId, nextMode)
    await host.claude.setPermissionMode(sessionId, nextMode)
  }, [sessionId, permissionMode])

  useEffect(() => { showSlashMenuRef.current = showSlashMenu }, [showSlashMenu])

  const filteredSlashCommands = useMemo(() => {
    if (!showSlashMenu) return []
    const q = slashFilter.toLowerCase()
    const builtIn: SlashCommandInfo[] = [
      { name: 'new', description: 'Reset session (clear conversation)', argumentHint: '' },
      { name: 'clear', description: 'Reset session (same as /new)', argumentHint: '' },
      { name: 'model', description: 'Select model', argumentHint: '' },
      { name: 'resume', description: 'Resume a previous Antigravity session', argumentHint: '' },
      { name: 'rest', description: 'Put session to rest (free process, keep session)', argumentHint: '' },
      { name: 'wake', description: 'Wake resting session', argumentHint: '' },
      { name: 'abort', description: 'Force stop current operation immediately', argumentHint: '' },
      { name: 'snippet', description: 'Insert workspace snippets', argumentHint: '' },
      { name: 'worker', description: 'Inspect or control worker processes', argumentHint: '<name|all> [status|start|stop|restart|reload|clear]' },
      BAT_RELOAD_SLASH_COMMAND,
    ]
    const all = [...builtIn, ...slashCommands]
    return q ? all.filter(c => c.name.toLowerCase().includes(q)) : all
  }, [showSlashMenu, slashFilter, slashCommands])

  const autoResizeTextarea = useCallback(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px'
  }, [])

  const handleInputChange = useCallback((e: React.FormEvent<HTMLTextAreaElement>) => {
    const val = (e.target as HTMLTextAreaElement).value
    inputValueRef.current = val
    autoResizeTextarea()
    if (val.startsWith('/') && !val.includes(' ')) {
      setShowSlashMenu(true)
      setSlashFilter(val.slice(1))
      setSlashMenuIndex(0)
    } else if (showSlashMenuRef.current) {
      setShowSlashMenu(false)
    }
  }, [autoResizeTextarea])

  const handleSlashSelect = useCallback((cmd: SlashCommandInfo) => {
    setInputValue('/' + cmd.name + ' ')
    setShowSlashMenu(false)
    textareaRef.current?.focus()
  }, [setInputValue])

  const handleEffortChange = useCallback(async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = normalizeAgyEffort(e.target.value, availableEfforts)
    setEffortChangePending(true)
    setEffortChangeError('')
    try {
      await ensureSessionStarted()
      const applied = await host.claude.setEffort(sessionId, next)
      if (applied !== true) throw new Error('The host did not apply the thinking level change.')
      setEffortLevel(next)
      setSessionMeta(previous => previous ? { ...previous, effort: next } : previous)
      workspaceStore.updateTerminalAgentParams(sessionId, { effortLevel: next })
    } catch (error) {
      setEffortChangeError(formatErrorMessage(error, 'Unable to change thinking level.'))
    } finally {
      setEffortChangePending(false)
    }
  }, [sessionId, availableEfforts, ensureSessionStarted])

  const acpPermissionOptions = useMemo(
    () => extractAcpPermissionOptions(pendingPermission?.suggestions),
    [pendingPermission?.suggestions],
  )
  const useAcpOptions = acpPermissionOptions.length > 0

  const showDontAskAgain = !useAcpOptions && (
    (pendingPermission?.suggestions?.length ?? 0) > 0
    || pendingPermission?.toolName === 'ExitPlanMode'
  )

  const dontAskAgainLabel = useMemo(() => {
    if (!pendingPermission?.suggestions?.length) return t('claude.yesDontAskAgain')
    const suggestion = pendingPermission.suggestions[0] as { type?: string; rules?: { toolName?: string; ruleContent?: string }[] }
    if (suggestion.type === 'addRules' && suggestion.rules?.length) {
      const descriptions = suggestion.rules.map(r => r.ruleContent?.split(':')[0] ?? r.ruleContent)
      return t('claude.yesDontAskAgainForCommands', { commands: descriptions.join(' and ') })
    }
    return t('claude.yesDontAskAgain')
  }, [pendingPermission, t])

  const PERMISSION_OPTION_COUNT = useAcpOptions
    ? acpPermissionOptions.length + 1
    : (showDontAskAgain ? 4 : 3)

  const handlePermissionSelect = useCallback((index?: number) => {
    if (!pendingPermission) return
    const choice = index ?? permissionFocus

    if (useAcpOptions) {
      const customIndex = acpPermissionOptions.length
      if (choice === customIndex) {
        const msg = permissionCustomText.trim()
        if (!msg) return
        const toolId = pendingPermission.toolUseId
        setMessages(prev => prev.map(m => {
          if ('toolName' in m && m.id === toolId) {
            return { ...m, denyReason: msg, denied: true } as ClaudeToolCall
          }
          return m
        }))
        host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, {
          behavior: 'deny',
          message: msg,
        })
        setPendingPermission(null)
        setPermissionCustomText('')
        return
      }
      const selected = acpPermissionOptions[choice] ?? acpPermissionOptions[0]
      if (!selected) return
      const isReject = (selected.kind || '').startsWith('reject')
        || selected.optionId === 'deny'
        || selected.optionId.includes('reject')
      if (isReject) {
        const toolId = pendingPermission.toolUseId
        setMessages(prev => prev.map(m => {
          if ('toolName' in m && m.id === toolId) {
            return { ...m, denied: true } as ClaudeToolCall
          }
          return m
        }))
      }
      host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, {
        optionId: selected.optionId,
        behavior: isReject ? 'deny' : 'allow',
        updatedInput: pendingPermission.input,
      })
      setPendingPermission(null)
      return
    }

    const action = showDontAskAgain
      ? (['yes', 'dontAskAgain', 'no', 'custom'] as const)[choice]
      : (['yes', 'no', 'custom'] as const)[choice]

    if (action === 'yes') {
      host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, {
        behavior: 'allow',
        updatedInput: pendingPermission.input,
      })
      setPendingPermission(null)
    } else if (action === 'dontAskAgain') {
      host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, {
        behavior: 'allow',
        updatedInput: pendingPermission.input,
        dontAskAgain: true,
        updatedPermissions: pendingPermission.suggestions,
      })
      setPendingPermission(null)
    } else if (action === 'no') {
      const toolId = pendingPermission.toolUseId
      setMessages(prev => prev.map(m => {
        if ('toolName' in m && m.id === toolId) {
          return { ...m, denied: true } as ClaudeToolCall
        }
        return m
      }))
      host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, {
        behavior: 'deny',
        message: "The user doesn't want to proceed with this tool use.",
      })
      setPendingPermission(null)
    } else if (action === 'custom') {
      const msg = permissionCustomText.trim()
      if (!msg) return
      const toolId = pendingPermission.toolUseId
      setMessages(prev => prev.map(m => {
        if ('toolName' in m && m.id === toolId) {
          return { ...m, denyReason: msg, denied: true } as ClaudeToolCall
        }
        return m
      }))
      host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, {
        behavior: 'deny',
        message: msg,
      })
      setPendingPermission(null)
      setPermissionCustomText('')
    }
  }, [sessionId, pendingPermission, permissionFocus, permissionCustomText, showDontAskAgain, useAcpOptions, acpPermissionOptions])

  useEffect(() => {
    if (!pendingPermission) return
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail
      if (detail?.sessionId !== sessionId) return
      if (useAcpOptions) {
        const allowIdx = acpPermissionOptions.findIndex(o =>
          o.kind === 'allow_once' || o.kind === 'allow_always' || o.optionId === 'allow',
        )
        // Never auto-approve by falling back to an arbitrary (possibly reject) option.
        if (allowIdx < 0) return
        handlePermissionSelect(allowIdx)
      } else {
        handlePermissionSelect(0)
      }
    }
    window.addEventListener('bat:approve-pending', handler)
    return () => window.removeEventListener('bat:approve-pending', handler)
  }, [sessionId, pendingPermission, handlePermissionSelect, useAcpOptions, acpPermissionOptions])

  useEffect(() => {
    if (pendingPermission?.toolName === 'ExitPlanMode' && pendingPermission.input.planFilePath) {
      host.fs.readFile(String(pendingPermission.input.planFilePath)).then(r => {
        if (r.content) setPlanFileContent(r.content)
      }).catch(() => {})
    } else {
      setPlanFileContent(null)
    }
  }, [pendingPermission])

  const focusActivePermission = useCallback(() => {
    if (pendingPermission && permissionCardRef.current) {
      permissionCardRef.current.focus()
    }
  }, [pendingPermission])
  usePanelActiveEffect(activation, focusActivePermission)

  const permissionCustomRef = useRef<HTMLInputElement>(null)
  const customOptionIndex = useAcpOptions ? acpPermissionOptions.length : (showDontAskAgain ? 3 : 2)
  useEffect(() => {
    if (permissionFocus === customOptionIndex && permissionCustomRef.current) {
      permissionCustomRef.current.focus()
    }
  }, [permissionFocus, customOptionIndex])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (showSlashMenu && filteredSlashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashMenuIndex(prev => Math.min(prev + 1, filteredSlashCommands.length - 1))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashMenuIndex(prev => Math.max(prev - 1, 0))
        return
      }
      const enterDuringIME =
        e.key === 'Enter' && (e.nativeEvent.isComposing || isComposingRef.current || e.keyCode === 229)
      if (!enterDuringIME && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
        e.preventDefault()
        handleSlashSelect(filteredSlashCommands[slashMenuIndex])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowSlashMenu(false)
        return
      }
    }
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault()
      void handlePermissionModeCycle()
      return
    }
    if (e.key === 'Tab' && !e.shiftKey && promptSuggestion && !inputValueRef.current.trim()) {
      e.preventDefault()
      setInputValue(promptSuggestion)
      setPromptSuggestion(null)
      return
    }
    if (e.key === 'ArrowUp' && !e.shiftKey && !e.nativeEvent.isComposing) {
      const history = inputHistoryRef.current
      if (history.length === 0) return
      if (!shouldNavigateInputHistoryFromTextarea('previous', textareaRef.current, inputValueRef.current)) return
      e.preventDefault()
      if (inputHistoryIndexRef.current === -1) {
        inputDraftRef.current = inputValueRef.current
        inputHistoryIndexRef.current = history.length - 1
      } else if (inputHistoryIndexRef.current > 0) {
        inputHistoryIndexRef.current--
      }
      setInputValue(history[inputHistoryIndexRef.current])
      return
    }
    if (e.key === 'ArrowDown' && !e.shiftKey && !e.nativeEvent.isComposing) {
      if (inputHistoryIndexRef.current === -1) return
      if (!shouldNavigateInputHistoryFromTextarea('next', textareaRef.current, inputValueRef.current)) return
      e.preventDefault()
      const history = inputHistoryRef.current
      if (inputHistoryIndexRef.current < history.length - 1) {
        inputHistoryIndexRef.current++
        setInputValue(history[inputHistoryIndexRef.current])
      } else {
        inputHistoryIndexRef.current = -1
        setInputValue(inputDraftRef.current)
      }
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'PageUp') {
      e.preventDefault()
      const container = messagesContainerRef.current
      if (container) container.scrollTop -= container.clientHeight * 0.85
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'PageDown') {
      e.preventDefault()
      const container = messagesContainerRef.current
      if (container) container.scrollTop += container.clientHeight * 0.85
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Home') {
      e.preventDefault()
      const container = messagesContainerRef.current
      if (container) container.scrollTop = 0
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'End') {
      e.preventDefault()
      const container = messagesContainerRef.current
      if (container) container.scrollTop = container.scrollHeight
      return
    }
    if (
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing &&
      !isComposingRef.current &&
      e.keyCode !== 229
    ) {
      e.preventDefault()
      void handleSend()
    }
  }, [handleSend, handlePermissionModeCycle, setInputValue, showSlashMenu, filteredSlashCommands, slashMenuIndex, handleSlashSelect, promptSuggestion])

  const bindActiveKeyboard = useCallback(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
        e.preventDefault()
        setFilePickerMode('preview')
        setShowFilePicker(true)
        setFilePickerQuery('')
        setFilePickerResults([])
        setFilePickerIndex(0)
        setFilePickerLoading(false)
        setFilePickerError(null)
        setTimeout(() => filePickerInputRef.current?.focus(), 50)
        return
      }
      if (e.key === 'Escape') {
        if (filePickerPreview) { e.preventDefault(); setFilePickerPreview(null); return }
        if (showFilePicker) { e.preventDefault(); setShowFilePicker(false); return }
        if (showPromptHistory) { e.preventDefault(); setShowPromptHistory(false); return }
        if (taskModal) { e.preventDefault(); setTaskModal(null); return }
        if (contentModal) { e.preventDefault(); setContentModal(null); return }
        if (showModelList) {
          e.preventDefault()
          setShowModelList(false)
          setTimeout(() => textareaRef.current?.focus(), 0)
          return
        }
        if (showResumeList) {
          e.preventDefault()
          setShowResumeList(false)
          setResumeSessions([])
          return
        }
        if (pendingPermission) {
          e.preventDefault()
          if (useAcpOptions) {
            const denyIdx = acpPermissionOptions.findIndex(o =>
              (o.kind || '').startsWith('reject') || o.optionId === 'deny',
            )
            if (denyIdx >= 0) handlePermissionSelect(denyIdx)
            else {
              host.claude.resolvePermission(sessionId, pendingPermission.toolUseId, { behavior: 'deny', message: 'Cancelled' })
              setPendingPermission(null)
            }
          } else {
            handlePermissionSelect(showDontAskAgain ? 2 : 1)
          }
          return
        }
        const now = Date.now()
        const doubleEsc = now - lastEscRef.current < 500
        if (isStreaming || isInterrupted || doubleEsc) {
          e.preventDefault()
          if (isInterrupted || doubleEsc) handleStop()
          else handleInterrupt()
          lastEscRef.current = now
          return
        }
        lastEscRef.current = now
      }
      if (pendingPermission) {
        if (permissionFocus === customOptionIndex) {
          if (e.key === 'Enter') {
            e.preventDefault()
            handlePermissionSelect(customOptionIndex)
            return
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault()
            setPermissionFocus(Math.max(0, customOptionIndex - 1))
            return
          }
          return
        }
        const digit = Number(e.key)
        if (Number.isInteger(digit) && digit >= 1 && digit < PERMISSION_OPTION_COUNT) {
          e.preventDefault()
          handlePermissionSelect(digit - 1)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setPermissionFocus(prev => Math.max(0, prev - 1))
          return
        }
        if (e.key === 'ArrowDown' || e.key === 'Tab') {
          e.preventDefault()
          setPermissionFocus(prev => Math.min(PERMISSION_OPTION_COUNT - 1, prev + 1))
          return
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          handlePermissionSelect()
          return
        }
      }
    }
    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [
    isStreaming,
    isInterrupted,
    handleStop,
    handleInterrupt,
    pendingPermission,
    permissionFocus,
    customOptionIndex,
    PERMISSION_OPTION_COUNT,
    handlePermissionSelect,
    showDontAskAgain,
    useAcpOptions,
    acpPermissionOptions,
    sessionId,
    showResumeList,
    showModelList,
    taskModal,
    contentModal,
    showPromptHistory,
    showFilePicker,
    filePickerPreview,
  ])
  usePanelActiveEffect(activation, bindActiveKeyboard)

  const handleAskUserSubmit = useCallback(() => {
    if (!pendingQuestion) return
    const finalAnswers: Record<string, string> = {}
    for (const [key, val] of Object.entries(askAnswers)) {
      if (Array.isArray(val)) {
        if (val.length) finalAnswers[key] = val.join(', ')
      } else if (val) {
        finalAnswers[key] = val
      }
    }
    for (const [key, text] of Object.entries(askOtherText)) {
      const trimmed = text.trim()
      if (!trimmed) continue
      finalAnswers[key] = finalAnswers[key] ? `${finalAnswers[key]}, ${trimmed}` : trimmed
    }
    host.claude.resolveAskUser(sessionId, pendingQuestion.toolUseId, finalAnswers)
    setPendingQuestion(null)
    setAskAnswers({})
    setAskOtherText({})
  }, [sessionId, pendingQuestion, askAnswers, askOtherText])

  const MAX_IMAGES = 5
  const MAX_FILES = 10

  const addImageByPath = useCallback(async (filePath: string) => {
    if (attachedImages.length >= MAX_IMAGES || attachedImages.some(img => img.path === filePath)) return
    try {
      const dataUrl = await host.image.readAsDataUrl(filePath)
      setAttachedImages(prev => {
        if (prev.length >= MAX_IMAGES || prev.some(img => img.path === filePath)) return prev
        return [...prev, { path: filePath, dataUrl }]
      })
    } catch (err) {
      void host.debug.log(`[Agy:${sessionId.slice(0, 8)}] failed to read image: ${formatUnknownError(err)}`)
    }
  }, [attachedImages, sessionId])

  const addImageDataUrl = useCallback((path: string, dataUrl: string) => {
    setAttachedImages(prev => {
      if (prev.length >= MAX_IMAGES || prev.some(img => img.path === path)) return prev
      return [...prev, { path, dataUrl }]
    })
  }, [])

  const addFileByPath = useCallback((filePath: string) => {
    setAttachedFiles(prev => {
      if (prev.length >= MAX_FILES || prev.some(f => f.path === filePath)) return prev
      const name = filePath.split('/').pop() || filePath
      return [...prev, { path: filePath, name }]
    })
  }, [])

  const handlePaste = useCallback(async (e: React.ClipboardEvent) => {
    const clipboard = e.clipboardData
    if (!clipboard) return
    const files = Array.from(clipboard.files || [])
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        e.preventDefault()
        const dataUrl = await readFileAsDataUrl(file)
        addImageDataUrl(filenameForPastedImage(file), dataUrl)
        return
      }
    }
    const items = Array.from(clipboard.items || [])
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const file = item.getAsFile()
        if (file) {
          const dataUrl = await readFileAsDataUrl(file)
          addImageDataUrl(filenameForPastedImage(file), dataUrl)
          return
        }
        if (!isRemoteConnected) {
          const filePath = await host.clipboard.saveImage()
          if (filePath) await addImageByPath(filePath)
        }
        return
      }
    }
    if (!isRemoteConnected && !clipboard.getData('text/plain')) {
      e.preventDefault()
      try {
        const filePath = await host.clipboard.saveImage()
        if (filePath) await addImageByPath(filePath)
      } catch (err) {
        void host.debug.log('[clipboard] failed to attach native pasted image', formatUnknownError(err))
      }
    }
  }, [addImageByPath, addImageDataUrl, isRemoteConnected])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
    if (isTauri() && e.dataTransfer.types.includes('Files')) return
    for (const file of e.dataTransfer.files) {
      const filePath = isRemoteConnected ? null : host.shell.getPathForFile(file)
      if (!filePath) {
        if (file.type.startsWith('image/')) {
          const dataUrl = await readFileAsDataUrl(file)
          addImageDataUrl(file.name || filenameForPastedImage(file), dataUrl)
        }
        continue
      }
      if (file.type.startsWith('image/')) await addImageByPath(filePath)
      else addFileByPath(filePath)
    }
  }, [addImageByPath, addImageDataUrl, addFileByPath, isRemoteConnected])

  const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg'])
  const attachByPath = useCallback(async (filePath: string) => {
    const extensionIndex = filePath.lastIndexOf('.')
    const ext = extensionIndex >= 0 ? filePath.slice(extensionIndex).toLowerCase() : ''
    if (IMAGE_EXTENSIONS.has(ext)) await addImageByPath(filePath)
    else addFileByPath(filePath)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addImageByPath, addFileByPath])

  const remoteDropUpload = useRemoteDropUpload(attachByPath)
  const handleNativeDropPaths = useCallback(async (paths: string[]) => {
    if (isRemoteConnected) {
      remoteDropUpload.requestUpload(paths)
      return
    }
    for (const filePath of paths) await attachByPath(filePath)
  }, [attachByPath, isRemoteConnected, remoteDropUpload])

  useEffect(() => {
    return listenTauriNativeDrop((detail) => {
      if (!isTauriNativeDropInside(detail, panelRef.current)) {
        if (detail.type === 'drop' || detail.type === 'leave') setIsDragOver(false)
        return
      }
      if (detail.type === 'enter' || detail.type === 'over') {
        setIsDragOver(true)
        return
      }
      setIsDragOver(false)
      if (detail.type === 'drop') void handleNativeDropPaths(detail.paths)
    })
  }, [handleNativeDropPaths])

  const handleSelectAttachments = useCallback(() => {
    setFilePickerMode('attach')
    setShowFilePicker(true)
    setFilePickerQuery('')
    setFilePickerResults([])
    setFilePickerIndex(0)
    setFilePickerLoading(false)
    setFilePickerError(null)
    setTimeout(() => filePickerInputRef.current?.focus(), 50)
  }, [])

  const handleFilePickerSelect = useCallback(async (item: { path: string; isDirectory: boolean }) => {
    if (item.isDirectory) return
    setShowFilePicker(false)
    if (filePickerMode === 'attach') {
      await attachByPath(item.path)
      return
    }
    setFilePickerPreview(item.path)
  }, [filePickerMode, attachByPath])

  const removeImage = useCallback((filePath: string) => {
    setAttachedImages(prev => prev.filter(img => img.path !== filePath))
  }, [])
  const removeFile = useCallback((filePath: string) => {
    setAttachedFiles(prev => prev.filter(f => f.path !== filePath))
  }, [])

  const toggleTool = useCallback((id: string, isThinking?: boolean) => {
    setExpandedTools(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else {
        next.add(id)
        if (isThinking) setAutoExpandThinking(true)
      }
      return next
    })
  }, [])

  const [copiedId, setCopiedId] = useState<string | null>(null)
  const handleCopyBlock = useCallback((text: string, blockId: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(blockId)
      setTimeout(() => setCopiedId(null), 1500)
    }).catch(() => {})
  }, [])

  const renderMessage = (item: MessageItem, index: number) => {
    if (isToolCall(item) && !showToolMsg) return null
    if (!isToolCall(item)) {
      const msg = item as ClaudeMessage
      if (msg.role === 'user' && !showUserMsg) return null
      if (msg.role === 'assistant' && !showAssistantMsg) return null
    }
    if (isToolCall(item)) {
      const dotClass = item.denied ? 'dot-denied' : item.isDeferred ? 'dot-deferred' : item.status === 'running' ? 'dot-running' : item.status === 'completed' ? 'dot-success' : 'dot-error'
      const desc = toolDescription(item.input)

      if (item.toolName === 'AskUserQuestion') {
        const { content: resultText, errors: resultErrors } = getSpecialResult(item)
        const qna = buildAskUserQnA(item.input, resultText)
        const rowExpanded = expandedTools.has(item.id)
        if (qna.length > 0) {
          return (
            <div key={item.id || index} className="tl-item" data-tool-id={item.id}>
              <div className={`tl-dot ${dotClass}`} />
              <div className="tl-content">
                <AgentToolRow
                  toolName={item.toolName}
                  isDeferred={item.isDeferred}
                  desc={desc}
                  summary={toolInputSummary(item.toolName, item.input)}
                  timestamp={item.timestamp}
                  expanded={rowExpanded}
                  onToggle={() => toggleTool(item.id)}
                />
                <AgentAskUserQnA
                  entries={qna}
                  expanded={rowExpanded}
                  onCopy={handleCopyBlock}
                  copiedId={copiedId}
                  idPrefix={`qna-${item.id}`}
                />
                {resultErrors.length > 0 && (
                  <div className="claude-tool-blocks">
                    {resultErrors.map((err, i) => (
                      <div key={`err${i}`} className="claude-tool-row claude-tool-error-row">
                        <span className="claude-tool-row-label claude-error-label">{t('claude.err')}</span>
                        <span className="claude-tool-row-content">{err}</span>
                      </div>
                    ))}
                  </div>
                )}
                {item.denied && <div className="claude-tool-interrupted">{t('claude.toolInterrupted')}</div>}
              </div>
            </div>
          )
        }
      }

      const isPatch = item.toolName === 'apply_patch' || item.toolName === 'fileChange'
      const editChanges = item.toolName === 'Edit' || isPatch ? agyFileChanges(item.input) : []
      if ((item.toolName === 'Edit' && (item.input.old_string !== undefined || editChanges.length > 0)) || isPatch) {
        const filePath = String(item.input.file_path || '')
        const isDiffExpanded = expandedTools.has(`diff-${item.id}`)
        const { content: resultText, errors: resultErrors } = getSpecialResult(item)
        return (
          <div key={item.id || index} className="tl-item">
            <div className={`tl-dot ${dotClass}`} />
            <div className="tl-content">
              <div className="claude-tool-header" onClick={() => toggleTool(item.id)}>
                <span className="claude-tool-name">{isPatch ? 'apply_patch' : 'Edit'}</span>
                <span className="claude-tool-desc"><LinkedText text={filePath || desc || ''} /></span>
                {item.timestamp > 0 && <span className="claude-tool-time" title={formatFullTimestamp(item.timestamp)}>{formatTimestamp(item.timestamp)}</span>}
              </div>
              <AgentFilePreview
                input={item.input}
                variant="edit"
                expanded={isDiffExpanded}
                toggleId={`diff-${item.id}`}
                onToggle={toggleTool}
              />
              {resultErrors.length > 0 && resultErrors.map((err, i) => (
                <div key={`err${i}`} className="claude-tool-blocks"><div className="claude-tool-row claude-tool-error-row">
                  <span className="claude-tool-row-label claude-error-label">{t('claude.err')}</span>
                  <span className="claude-tool-row-content">{err}</span>
                </div></div>
              ))}
              {resultText && (
                <div className="claude-tool-blocks">
                  <div className="claude-tool-row">
                    <span className="claude-tool-row-label">{t('claude.out')}</span>
                    <span className="claude-tool-row-content"><LinkedText text={resultText} /></span>
                  </div>
                </div>
              )}
              {expandedTools.has(item.id) && (
                <div className="claude-tool-body">
                  <div className="claude-tool-input">
                    <div className="claude-tool-label">{t('claude.fullInput')}</div>
                    <AgentToolInput input={item.input} />
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      }

      if (item.toolName === 'Write' && item.input.content !== undefined) {
        const filePath = String(item.input.file_path || '')
        const isContentExpanded = expandedTools.has(`write-${item.id}`)
        const { content: resultText, errors: resultErrors } = getSpecialResult(item)
        return (
          <div key={item.id || index} className="tl-item">
            <div className={`tl-dot ${dotClass}`} />
            <div className="tl-content">
              <div className="claude-tool-header" onClick={() => toggleTool(item.id)}>
                <span className="claude-tool-name">Write</span>
                <span className="claude-tool-desc"><LinkedText text={filePath} /></span>
                {item.timestamp > 0 && <span className="claude-tool-time" title={formatFullTimestamp(item.timestamp)}>{formatTimestamp(item.timestamp)}</span>}
              </div>
              <AgentFilePreview
                input={item.input}
                variant="write"
                expanded={isContentExpanded}
                toggleId={`write-${item.id}`}
                onToggle={toggleTool}
              />
              {resultErrors.length > 0 && resultErrors.map((err, i) => (
                <div key={`err${i}`} className="claude-tool-blocks"><div className="claude-tool-row claude-tool-error-row">
                  <span className="claude-tool-row-label claude-error-label">{t('claude.err')}</span>
                  <span className="claude-tool-row-content">{err}</span>
                </div></div>
              ))}
              {resultText && (
                <div className="claude-tool-blocks">
                  <div className="claude-tool-row">
                    <span className="claude-tool-row-label">{t('claude.out')}</span>
                    <span className="claude-tool-row-content"><LinkedText text={resultText} /></span>
                  </div>
                </div>
              )}
              {expandedTools.has(item.id) && (
                <div className="claude-tool-body">
                  <div className="claude-tool-input">
                    <div className="claude-tool-label">{t('claude.fullInput')}</div>
                    <AgentToolInput input={item.input} />
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      }

      const inContent = toolInputContent(item.input)
      const shellInvocation = item.toolName === 'Bash' && item.input.command
        ? parseShellInvocation(String(item.input.command))
        : null
      const inBlockId = `in-${item.id}`
      const outBlockId = `out-${item.id}`
      const inLines = inContent.split(/\r?\n/)
      const isInLong = inLines.length > 3 || inContent.length > 220
      const isInExpanded = expandedTools.has(`in-expand-${item.id}`)
      const inPreview = inLines.length > 3
        ? inLines.slice(0, 3).join('\n')
        : truncateMiddle(inContent, 220)
      const inHiddenSummary = inLines.length > 3
        ? `+${inLines.length - 3} lines`
        : `+${Math.max(0, inContent.length - inPreview.length).toLocaleString()} chars`
      const headerSummary = desc ? '' : toolInputSummary(item.toolName, item.input)
      const hasInContent = !!inContent.trim() && inContent !== headerSummary
      const rowExpanded = expandedTools.has(item.id)
      const toolRender = item.result
        ? getOrComputeToolRender(
            toolRenderCacheRef.current,
            item.id,
            item.result,
            () => {
              const raw = clampToolOutputText(stringifyToolResult(item.result))
              const normalizedRaw = parseContentBlocks(raw)
              const split = splitSystemReminders(normalizedRaw)
              const outLineCount = countTextLines(split.content)
              return {
                outText: split.content,
                outLineCount,
                isLongOutput: outLineCount > 8 || split.content.length > 900,
                outPreviewLines: buildCollapsedOutputPreview(split.content),
                reminders: split.reminders,
                errors: split.errors,
              }
            },
          )
        : null
      const toolSearchSummary = item.toolName === 'ToolSearch' && toolRender
        ? summarizeToolSearchResult(toolRender.outText, t)
        : null
      const displayOutText = toolSearchSummary ?? toolRender?.outText ?? ''
      const toolFailed = item.status === 'error' && !item.denied
      const elapsed = formatToolElapsed(item.timestamp, item.completedAt)
      const layout = toolRowLayout({
        expanded: rowExpanded,
        hasInContent,
        outText: displayOutText,
        errorCount: toolRender?.errors.length ?? 0,
        failed: toolFailed,
      })
      const reminders = toolRender?.reminders ?? []
      return (
        <div key={item.id || index} className="tl-item" data-tool-id={item.id}>
          <div className={`tl-dot ${dotClass}`} />
          <div className="tl-content">
            <AgentToolRow
              toolName={item.toolName}
              shell={shellInvocation?.shell}
              isDeferred={item.isDeferred}
              desc={desc}
              summary={headerSummary}
              timestamp={item.timestamp}
              outSize={layout.outSize}
              outSizeTitle={displayOutText ? formatContentSize(displayOutText, toolSearchSummary === null ? toolRender?.outLineCount : undefined) : null}
              elapsed={elapsed}
              failed={toolFailed}
              expanded={rowExpanded}
              onToggle={() => toggleTool(item.id)}
            />
            {item.denyReason && <div className="claude-tool-reason">Reason: {item.denyReason}</div>}
            {(layout.showInRow || layout.showOutRow || layout.showErrorRows) && (
              <div className="claude-tool-blocks">
                {layout.showInRow && (
                  <div
                    className="claude-tool-row"
                    onClick={() => handleCopyBlock(inContent, inBlockId)}
                    title={t('claude.clickToCopy')}
                  >
                    <span className="claude-tool-row-label">{t('claude.in')}</span>
                    <span className="claude-tool-row-content">
                      <LinkedText text={isInLong && !isInExpanded ? inPreview : inContent} />
                      {isInLong && (
                        <span
                          className="claude-in-toggle"
                          onClick={(e) => { e.stopPropagation(); toggleTool(`in-expand-${item.id}`) }}
                        >
                          {isInExpanded ? ' [collapse]' : ` ... [${inHiddenSummary}]`}
                        </span>
                      )}
                    </span>
                    <span className={`claude-tool-row-copy ${copiedId === inBlockId ? 'copied' : ''}`}>
                      {copiedId === inBlockId ? '✓' : '⧉'}
                    </span>
                  </div>
                )}
                {toolRender && (() => {
                  const { outText, isLongOutput, outPreviewLines, errors } = toolRender
                  const shouldCollapse = !toolSearchSummary && isLongOutput
                  const isOutExpanded = expandedTools.has(outBlockId)
                  return (
                    <>
                      {layout.showErrorRows && errors.map((err, i) => (
                        <div key={`err${i}`} className="claude-tool-row claude-tool-error-row">
                          <span className="claude-tool-row-label claude-error-label">{t('claude.err')}</span>
                          <span className="claude-tool-row-content">{err}</span>
                        </div>
                      ))}
                      {layout.showOutRow && outText && shouldCollapse && (
                        <div
                          className={`claude-tool-row${toolFailed ? ' claude-tool-failed-row' : ''}`}
                          onClick={() => toggleTool(outBlockId)}
                        >
                          <span className="claude-tool-row-label">{t('claude.out')}</span>
                          <span className="claude-tool-row-content">
                            {isOutExpanded
                              ? <LinkedText text={outText} />
                              : (
                                <span className="claude-tool-collapsed-hint">
                                  <span className="claude-tool-collapsed-meta">{formatContentSize(outText, toolRender.outLineCount)}</span>
                                  {outPreviewLines.length > 0 && (
                                    <span className="claude-tool-collapsed-preview-lines">
                                      {outPreviewLines.map((line, i) => (
                                        <span key={i} className="claude-tool-collapsed-preview">
                                          <LinkedText text={line} />
                                        </span>
                                      ))}
                                    </span>
                                  )}
                                  <button
                                    className="claude-tool-mini-action"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setContentModal({ title: `${item.toolName} output`, content: outText })
                                    }}
                                  >
                                    open
                                  </button>
                                </span>
                              )}
                          </span>
                          <span className={`claude-tool-chevron ${isOutExpanded ? 'expanded' : ''}`}>&#9654;</span>
                        </div>
                      )}
                      {layout.showOutRow && displayOutText && !shouldCollapse && (
                        <div
                          className={`claude-tool-row${toolFailed ? ' claude-tool-failed-row' : ''}`}
                          onClick={() => handleCopyBlock(displayOutText, outBlockId)}
                          title={t('claude.clickToCopy')}
                        >
                          <span className="claude-tool-row-label">{t('claude.out')}</span>
                          <span className="claude-tool-row-content"><LinkedText text={displayOutText} /></span>
                          <span className={`claude-tool-row-copy ${copiedId === outBlockId ? 'copied' : ''}`}>
                            {copiedId === outBlockId ? '✓' : '⧉'}
                          </span>
                        </div>
                      )}
                      {layout.showOutRow && reminders.length > 0 && (
                        <div
                          className="claude-tool-row claude-system-reminder-row"
                          onClick={() => toggleTool(`reminder-${item.id}`)}
                        >
                          <span className="claude-tool-row-label claude-reminder-label">{t('claude.sys')}</span>
                          <span className="claude-tool-row-content">
                            {expandedTools.has(`reminder-${item.id}`)
                              ? reminders.join('\n\n')
                              : `system-reminder (${reminders.length})`}
                          </span>
                          <span className={`claude-tool-chevron ${expandedTools.has(`reminder-${item.id}`) ? 'expanded' : ''}`}>&#9654;</span>
                        </div>
                      )}
                    </>
                  )
                })()}
              </div>
            )}
            {item.denied && <div className="claude-tool-interrupted">{t('claude.toolInterrupted')}</div>}
            {expandedTools.has(item.id) && (
              <div className="claude-tool-body">
                <div className="claude-tool-input">
                  <div className="claude-tool-label">Full Input</div>
                  <AgentToolInput input={item.input} />
                </div>
              </div>
            )}
          </div>
        </div>
      )
    }

    const msg = item as ClaudeMessage
    if (msg.role === 'system') {
      return (
        <div key={msg.id || index} className="tl-item tl-item-system">
          <div className="tl-dot dot-system" />
          <div className="tl-content claude-message-system">
            {msg.content}
            {msg.timestamp > 0 && (
              <span className="claude-msg-time" title={formatFullTimestamp(msg.timestamp)}>{formatTimestamp(msg.timestamp)}</span>
            )}
          </div>
        </div>
      )
    }
    if (msg.role === 'user') {
      return (
        <div
          key={msg.id || index}
          className={`tl-item tl-item-user${msg.status === 'sending' ? ' msg-sending' : ''}${msg.status === 'failed' ? ' msg-failed' : ''}`}
          data-user-msg-id={msg.id}
          ref={(el) => setUserMsgRef(msg.id, el)}
        >
          <div className="tl-dot dot-user" />
          <div className="tl-content claude-message-user">
            {msg.content}
            {msg.timestamp > 0 && (
              <span className="claude-msg-time" title={formatFullTimestamp(msg.timestamp)}>{formatTimestamp(msg.timestamp)}</span>
            )}
          </div>
        </div>
      )
    }
    if (!showThinkingMsg && !msg.content) return null
    return (
      <div key={msg.id || index} className="tl-item">
        <div className="tl-dot dot-assistant" />
        <div className="tl-content claude-message-assistant">
          {msg.thinking && showThinkingMsg && (() => {
            const collapsedId = `${msg.id}-collapsed`
            const isExplicitlyCollapsed = expandedTools.has(collapsedId)
            const isExpanded = !isExplicitlyCollapsed && (expandedTools.has(msg.id) || autoExpandThinking)
            return (
              <div className="claude-thinking-block">
                <div
                  className="claude-thinking-toggle"
                  onClick={() => {
                    if (isExpanded) {
                      setExpandedTools(prev => {
                        const next = new Set(prev)
                        next.delete(msg.id)
                        next.add(collapsedId)
                        return next
                      })
                    } else {
                      setExpandedTools(prev => {
                        const next = new Set(prev)
                        next.delete(collapsedId)
                        next.add(msg.id)
                        return next
                      })
                      setAutoExpandThinking(true)
                    }
                  }}
                >
                  <span className={`claude-tool-chevron ${isExpanded ? 'expanded' : ''}`}>&#9654;</span>
                  <span className="claude-thinking-label">{t('claude.reasoningSummary')}</span>
                </div>
                {isExpanded && (
                  <ReasoningSummary text={msg.thinking} cwd={markdownCwd} />
                )}
              </div>
            )
          })()}
          {msg.content && <ChatMarkdown text={msg.content} cwd={markdownCwd} />}
          {msg.timestamp > 0 && (
            <span className="claude-msg-time" title={formatFullTimestamp(msg.timestamp)}>{formatTimestamp(msg.timestamp)}</span>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={panelRef}
      className="claude-agent-panel agy-agent-panel"
      style={{
        '--claude-font-size': `${Math.max(11, claudeFontSize - 1)}px`,
        ...(getAgentPreset(terminal?.agentPreset ?? '')?.color ? { '--agent-color': getAgentPreset(terminal?.agentPreset ?? '')!.color } : {}),
      } as React.CSSProperties}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {pinnedMessages.length > 0 && (
        <div className="claude-pinned-messages">
          {pinnedMessages.map(msg => (
            <div key={msg.id} className="claude-pinned-item" onClick={() => scrollToUserMsg(msg.id)}>
              <span className="claude-pinned-dot" />
              <span className="claude-pinned-text">{msg.content}</span>
            </div>
          ))}
        </div>
      )}
      {activeTasks.length > 0 && (
        <div
          className="claude-active-tasks"
          ref={activeTasksRef}
          onContextMenu={(e) => {
            e.preventDefault()
            setContextMenu({ x: e.clientX, y: e.clientY, kind: 'messages' })
          }}
        >
          {activeTasks.map(task => {
            const label = task.input.description
              ? String(task.input.description).slice(0, 60)
              : task.input.subagent_type
                ? String(task.input.subagent_type)
                : 'Task'
            return (
              <div
                key={task.id}
                className="claude-active-task-item"
                onClick={() => setTaskModal({ taskId: task.id, label, subagentType: task.input.subagent_type ? String(task.input.subagent_type) : undefined })}
              >
                <span className="claude-active-task-dot" />
                <span className="claude-active-task-label">{label}</span>
                {task.description && <span className="claude-active-task-progress">{task.description}</span>}
                <span className="claude-active-task-time">{formatElapsed(task.timestamp)}</span>
              </div>
            )
          })}
        </div>
      )}

      <div className="claude-messages-shell">
        <div
          className="claude-messages claude-timeline"
          ref={messagesContainerRef}
          onScroll={handleMessagesScroll}
          onWheel={handleMessagesWheel}
          onMouseDown={handleMessagesMouseDown}
          onMouseUp={handleMessagesMouseUp}
          onAuxClick={handleMessagesAuxClick}
          onContextMenu={(e) => {
            e.preventDefault()
            setContextMenu({ x: e.clientX, y: e.clientY, kind: 'messages' })
          }}
        >
          {(hasMoreArchived || isLoadingMore) && (
            <div className="claude-load-more">
              <button className="claude-load-more-btn" onClick={loadMoreArchived} disabled={isLoadingMore}>
                {isLoadingMore ? t('common.loading') : t('claude.loadOlderMessages', { count: archivedCountRef.current - loadedFromArchiveRef.current })}
              </button>
            </div>
          )}
          {hasNewerArchived && (
            <div className="claude-load-more">
              <button className="claude-load-more-btn" onClick={loadNewerArchived} disabled={isLoadingMore}>{t('claude.loadNewerMessages')}</button>
              <button className="claude-load-more-btn" onClick={loadLatestArchived} disabled={isLoadingMore}>{t('claude.backToLatestMessages')}</button>
            </div>
          )}
          {isResumingHistory && (
            <div className="claude-resume-skeleton">
              <span className="claude-resume-skeleton-spinner" />
              <span>{sessionMeta?.runtimeStatus === 'reloading' ? 'Reloading session…' : t('claude.resumingHistory')}</span>
            </div>
          )}
          {buildMessageStream(
            allMessages,
            { showToolMsg, showUserMsg, showAssistantMsg, showThinkingMsg },
            (item, i) => {
              const divider = shouldShowTimeDivider(item, allMessages[i - 1]) ? (
                <div key={`divider-${i}`} className="claude-time-divider">
                  <span>{formatTimestamp(item.timestamp || 0)}</span>
                </div>
              ) : null
              const unseen = unseenFromId && item.id === unseenFromId ? (
                <div key={`unseen-${i}`} className="claude-time-divider claude-unseen-divider">
                  <span>{t('claude.unseenDivider')}</span>
                </div>
              ) : null
              const archiveGap = hasNewerArchived && item.id === messages[0]?.id ? (
                <div className="claude-load-more">
                  <span>{t('claude.archivedGap', { count: Math.max(0, archivedCountRef.current - archiveWindowRef.current.end) })}</span>
                  <button className="claude-load-more-btn" onClick={loadNewerArchived} disabled={isLoadingMore}>{t('claude.loadNewerMessages')}</button>
                </div>
              ) : null
              return <Fragment key={item.id || `msg-${i}`}>{archiveGap}{divider}{unseen}{renderMessage(item, i)}</Fragment>
            },
          )}
          {isStreaming && !streamingText && (!streamingThinking || !showThinkingMsg) && (
            <div className="tl-item">
              <div className="tl-dot dot-thinking" />
              <div className={`tl-content claude-thinking${turnStalled ? ' claude-thinking-stalled' : ''}`}>
                <span className="claude-thinking-text">
                  {turnStalled
                    ? t('claude.turnQuiet', { quiet: turnQuietSec, elapsed: turnElapsedSec })
                    : (runtimeWaitMessage || t('claude.thinking'))}
                </span>
                {!turnStalled && <span className="claude-thinking-dots"><span>.</span><span>.</span><span>.</span></span>}
                {!turnStalled && turnElapsedSec >= 3 && (
                  <span className="claude-thinking-elapsed">{turnElapsedSec}s</span>
                )}
              </div>
            </div>
          )}
          {streamingThinking && showThinkingMsg && (
            <div className="tl-item">
              <div className="tl-dot dot-thinking" />
              <div className="tl-content claude-thinking-block">
                <div className="claude-thinking-toggle" onClick={() => setShowThinking(prev => !prev)}>
                  <span className={`claude-tool-chevron ${showThinking ? 'expanded' : ''}`}>&#9654;</span>
                  <span className="claude-thinking-label">{t('claude.reasoningSummary')}{isStreaming && streamingThinking && !streamingText ? '...' : ''}</span>
                </div>
                {showThinking && (
                  <ReasoningSummary ref={streamingThinkingRef} text={streamingThinking} cwd={markdownCwd} />
                )}
              </div>
            </div>
          )}
          {streamingText && (
            <div className="tl-item">
              <div className="tl-dot dot-assistant" />
              <div className="tl-content claude-message-assistant">
                <div className="claude-markdown"><LinkedText text={streamingText} /><span className="claude-cursor">|</span></div>
              </div>
            </div>
          )}
          {interruptedSummary && !isStreaming && (
            <InterruptedTurnCard
              summary={interruptedSummary}
              onContinue={() => { setInputValue(t('claude.interruptedContinuePrompt')); void handleSend() }}
              onDismiss={() => setInterruptedTurn(null)}
            />
          )}
          <div ref={messagesEndRef} />
        </div>
        {userScrolledUp && (
          <button
            className="scroll-to-bottom-btn"
            onPointerDown={handleScrollToBottomPointerDown}
            onMouseDown={(e) => { e.preventDefault(); e.stopPropagation() }}
            onMouseUp={(e) => { e.preventDefault(); e.stopPropagation() }}
            onClick={handleScrollToBottomClick}
            title={t('claude.scrollToBottom')}
          >
            &#x2193;
          </button>
        )}
      </div>

      {/* Permission Request Card */}
      {pendingPermission && (() => {
        const planContent = planFileContent
        const approvalDiff = pendingPermission.toolName === 'Edit'
          ? codexChangeDiffText(agyFileChanges(pendingPermission.input)) : ''
        const approvalDiffLines = approvalDiff.split(/\r?\n/)
        return (
          <div
            ref={permissionCardRef}
            tabIndex={-1}
            className={`claude-permission-card ${
              ['Bash', 'Write', 'NotebookEdit'].includes(pendingPermission.toolName) ? 'danger'
              : ['Edit', 'TaskCreate', 'TaskUpdate'].includes(pendingPermission.toolName) ? 'warning'
              : 'safe'
            }`}
          >
            <div className="claude-permission-title" dangerouslySetInnerHTML={{ __html: t('claude.allowThisCall', { toolName: pendingPermission.toolName }) }} />
            <div className="claude-permission-command">
              {toolInputSummary(pendingPermission.toolName, pendingPermission.input)}
            </div>
            {approvalDiff && (
              <div className="claude-diff-block">
                {approvalDiffLines.slice(0, 16).map((line, i) => (
                  <div key={i} className={codexDiffLineClass(line)}>
                    <span className="claude-diff-sign">{isCodexDiffChangeLine(line) ? line[0] : ' '}</span>
                    <span className="claude-diff-text">{isCodexDiffChangeLine(line) ? line.slice(1) : line}</span>
                  </div>
                ))}
                {approvalDiffLines.length > 16 && (
                  <div className="claude-diff-toggle" onClick={() => setContentModal({ title: 'Proposed file changes', content: approvalDiff })}>
                    Show all {approvalDiffLines.length} lines...
                  </div>
                )}
              </div>
            )}
            {planContent && (
              <div className="claude-plan-block">
                <pre className="claude-plan-content">{planContent.split('\n').slice(0, 3).join('\n')}{planContent.split('\n').length > 3 ? '\n...' : ''}</pre>
                <div className="claude-plan-open-btn" onClick={() => setContentModal({ title: 'Plan', content: planContent, markdown: true })}>
                  {t('claude.viewFullPlan', { count: planContent.split('\n').length })}
                </div>
              </div>
            )}
            {pendingPermission.decisionReason && !planContent && (
              <div className="claude-permission-reason">{pendingPermission.decisionReason}</div>
            )}
            {Boolean(pendingPermission.input.description) && (
              <div className="claude-permission-desc">{String(pendingPermission.input.description)}</div>
            )}
            <div className="claude-permission-options">
              {useAcpOptions ? (
                <>
                  {acpPermissionOptions.map((opt, idx) => (
                    <div
                      key={opt.optionId}
                      className={`claude-permission-option ${permissionFocus === idx ? 'focused' : ''}`}
                      onClick={() => handlePermissionSelect(idx)}
                      onMouseEnter={() => setPermissionFocus(idx)}
                    >
                      <span className="claude-permission-option-num">{idx + 1}</span>
                      <span className="claude-permission-option-label">{opt.name || opt.optionId}</span>
                    </div>
                  ))}
                  <div
                    className={`claude-permission-option custom ${permissionFocus === customOptionIndex ? 'focused' : ''}`}
                    onClick={() => { setPermissionFocus(customOptionIndex); permissionCustomRef.current?.focus() }}
                    onMouseEnter={() => setPermissionFocus(customOptionIndex)}
                  >
                    <input
                      ref={permissionCustomRef}
                      className="claude-permission-custom-input"
                      type="text"
                      placeholder={t('claude.tellAgentInstead')}
                      value={permissionCustomText}
                      onChange={e => setPermissionCustomText(e.target.value)}
                      onFocus={() => setPermissionFocus(customOptionIndex)}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div
                    className={`claude-permission-option ${permissionFocus === 0 ? 'focused' : ''}`}
                    onClick={() => handlePermissionSelect(0)}
                    onMouseEnter={() => setPermissionFocus(0)}
                  >
                    <span className="claude-permission-option-num">1</span>
                    <span className="claude-permission-option-label">{t('claude.yes')}</span>
                  </div>
                  {showDontAskAgain && (
                    <div
                      className={`claude-permission-option ${permissionFocus === 1 ? 'focused' : ''}`}
                      onClick={() => handlePermissionSelect(1)}
                      onMouseEnter={() => setPermissionFocus(1)}
                    >
                      <span className="claude-permission-option-num">2</span>
                      <span className="claude-permission-option-label">{dontAskAgainLabel}</span>
                    </div>
                  )}
                  <div
                    className={`claude-permission-option ${permissionFocus === (showDontAskAgain ? 2 : 1) ? 'focused' : ''}`}
                    onClick={() => handlePermissionSelect(showDontAskAgain ? 2 : 1)}
                    onMouseEnter={() => setPermissionFocus(showDontAskAgain ? 2 : 1)}
                  >
                    <span className="claude-permission-option-num">{showDontAskAgain ? 3 : 2}</span>
                    <span className="claude-permission-option-label">{t('claude.no')}</span>
                  </div>
                  <div
                    className={`claude-permission-option custom ${permissionFocus === customOptionIndex ? 'focused' : ''}`}
                    onClick={() => { setPermissionFocus(customOptionIndex); permissionCustomRef.current?.focus() }}
                    onMouseEnter={() => setPermissionFocus(customOptionIndex)}
                  >
                    <input
                      ref={permissionCustomRef}
                      className="claude-permission-custom-input"
                      type="text"
                      placeholder={t('claude.tellAgentInstead')}
                      value={permissionCustomText}
                      onChange={e => setPermissionCustomText(e.target.value)}
                      onFocus={() => setPermissionFocus(customOptionIndex)}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="claude-permission-hint">{t('claude.escToCancel')}</div>
          </div>
        )
      })()}

      {/* AskUserQuestion Card */}
      {pendingQuestion && (
        <div className="claude-ask-card">
          {pendingQuestion.questions.map((q, qi) => {
            const qKey = q.question || String(qi)
            const hasPreview = q.options.some(opt => opt.preview)
            const answer = askAnswers[qKey]
            const isSelected = (label: string) =>
              Array.isArray(answer) ? answer.includes(label) : answer === label
            const selectedLabel = q.multiSelect
              ? (Array.isArray(answer) && answer.length ? answer[answer.length - 1] : undefined)
              : (typeof answer === 'string' ? answer : undefined)
            const selectedPreview = selectedLabel
              ? q.options.find(opt => opt.label === selectedLabel)?.preview
              : undefined
            return (
              <div key={qi} className={`claude-ask-question ${hasPreview ? 'claude-ask-with-preview' : ''}`}>
                <div className="claude-ask-main">
                  <div className="claude-ask-header">{q.header}</div>
                  <div className="claude-ask-text">{q.question}</div>
                  {q.multiSelect && <div className="claude-ask-multi-hint">{t('claude.multiSelectHint')}</div>}
                  <div className="claude-ask-options">
                    {q.options.map((opt, oi) => (
                      <button
                        key={oi}
                        className={`claude-ask-option ${isSelected(opt.label) ? 'selected' : ''}`}
                        onClick={() => {
                          if (q.multiSelect) {
                            setAskAnswers(prev => {
                              const cur = prev[qKey]
                              const arr = Array.isArray(cur) ? cur : (typeof cur === 'string' && cur ? [cur] : [])
                              const next = arr.includes(opt.label) ? arr.filter(l => l !== opt.label) : [...arr, opt.label]
                              return { ...prev, [qKey]: next }
                            })
                          } else {
                            setAskAnswers(prev => ({ ...prev, [qKey]: opt.label }))
                            setAskOtherText(prev => { const next = { ...prev }; delete next[qKey]; return next })
                          }
                        }}
                        title={opt.description}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="claude-ask-other">
                    <input
                      type="text"
                      placeholder={t('claude.other')}
                      value={askOtherText[qKey] || ''}
                      onChange={e => {
                        setAskOtherText(prev => ({ ...prev, [qKey]: e.target.value }))
                        if (e.target.value && !q.multiSelect) {
                          setAskAnswers(prev => { const next = { ...prev }; delete next[qKey]; return next })
                        }
                      }}
                    />
                  </div>
                </div>
                {hasPreview && selectedPreview && (
                  <div className="claude-ask-preview">
                    <iframe
                      sandbox="allow-same-origin"
                      srcDoc={wrapPreviewHtml(selectedPreview)}
                      style={{ width: '100%', border: 'none', minHeight: 120, background: 'var(--bg-primary)' }}
                      title={t('claude.optionPreview')}
                    />
                  </div>
                )}
              </div>
            )
          })}
          <div className="claude-ask-actions">
            <button className="claude-permission-btn allow" onClick={handleAskUserSubmit}>{t('claude.submit')}</button>
          </div>
        </div>
      )}

      {/* Resume Session List */}
      {showResumeList && (
        <div className="claude-resume-card">
          <div className="claude-permission-title">{t('claude.resumeSession')}</div>
          {resumeLoading ? (
            <div className="claude-resume-empty">Loading sessions...</div>
          ) : resumeSessions.length === 0 ? (
            <div className="claude-resume-empty">No sessions found</div>
          ) : (
            <div className="claude-resume-list">
              {resumeSessions.map(s => {
                const fallbackPreview = s.preview && s.preview !== '(no preview)' ? s.preview : ''
                const resumeTitle = s.customTitle || s.firstPrompt || fallbackPreview
                const resumePreview = s.summary && s.summary !== resumeTitle
                  ? s.summary
                  : s.firstPrompt && s.firstPrompt !== resumeTitle
                    ? s.firstPrompt
                    : fallbackPreview && fallbackPreview !== resumeTitle
                      ? fallbackPreview
                      : ''
                return (
                  <div
                    key={s.sdkSessionId}
                    className="claude-resume-item"
                    title={resumeTitle || s.sdkSessionId}
                    onClick={() => void handleResumeSelect(s.sdkSessionId)}
                  >
                    <div className="claude-resume-item-header">
                      <span className="claude-resume-item-id">{s.sdkSessionId.slice(0, 8)}</span>
                      {s.gitBranch && <span className="claude-resume-item-branch">{s.gitBranch}</span>}
                      <span className="claude-resume-item-time">
                        {new Date(s.createdAt || s.timestamp).toLocaleString()}
                      </span>
                    </div>
                    {resumeTitle && <div className="claude-resume-item-title">{resumeTitle}</div>}
                    {resumePreview && <div className="claude-resume-item-preview">{resumePreview}</div>}
                  </div>
                )
              })}
            </div>
          )}
          <div className="claude-permission-hint">{t('claude.escToCancel')}</div>
        </div>
      )}

      {/* Model Selection List */}
      {showModelList && (
        <div className="claude-resume-card">
          <div className="claude-permission-title">Select an Antigravity model</div>
          {availableModels.length === 0 ? (
            <div className="claude-resume-empty">No models available</div>
          ) : (
            <div className="claude-resume-list">
              {availableModels.map(m => (
                <div
                  key={m.value}
                  className={`claude-model-row${m.value === currentModel ? ' active' : ''}`}
                  onClick={() => void handleModelSelect(m.value)}
                >
                  <div className="claude-model-row-main">
                    <span className="claude-model-row-label">{m.displayName || m.value}</span>
                    {m.description && <span className="claude-model-row-desc">{m.description}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="claude-permission-hint">{t('claude.escToCancel')}</div>
        </div>
      )}

      {remoteDropUpload.pendingFileNames && (
        <RemoteUploadConfirmDialog
          fileNames={remoteDropUpload.pendingFileNames}
          onConfirm={remoteDropUpload.confirmUpload}
          onCancel={remoteDropUpload.cancelUpload}
        />
      )}

      {/* Ctrl+P File Picker */}
      {showFilePicker && (
        <div className="claude-file-picker" onClick={() => setShowFilePicker(false)}>
          <div className="claude-file-picker-box" onClick={e => e.stopPropagation()}>
            <input
              ref={filePickerInputRef}
              className="claude-file-picker-input"
              type="text"
              placeholder={filePickerMode === 'attach' ? 'Search host files to attach...' : t('claude.searchFilesByName')}
              value={filePickerQuery}
              onChange={e => setFilePickerQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setFilePickerIndex(prev => filePickerResults.length > 0 ? Math.min(prev + 1, filePickerResults.length - 1) : 0)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setFilePickerIndex(prev => Math.max(prev - 1, 0))
                } else if (e.key === 'Enter' && filePickerResults.length > 0) {
                  e.preventDefault()
                  const selected = filePickerResults[filePickerIndex]
                  if (selected && !selected.isDirectory) void handleFilePickerSelect(selected)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  setShowFilePicker(false)
                }
              }}
            />
            <div className="claude-file-picker-list">
              {!filePickerQuery.trim() && (
                <div className="claude-file-picker-empty">{filePickerMode === 'attach' ? 'Type to search host files...' : t('claude.typeToSearchFiles')}</div>
              )}
              {filePickerQuery.trim() && filePickerLoading && (
                <div className="claude-file-picker-empty">{t('common.loading')}</div>
              )}
              {filePickerQuery.trim() && filePickerError && (
                <div className="claude-file-picker-empty">{filePickerError}</div>
              )}
              {filePickerQuery.trim() && !filePickerLoading && !filePickerError && filePickerResults.length === 0 && (
                <div className="claude-file-picker-empty">{t('claude.noFilesFound')}</div>
              )}
              {filePickerResults.slice(0, 20).map((item, i) => {
                const relPath = item.path.startsWith(cwd)
                  ? item.path.slice(cwd.length).replace(/^[\\/]/, '')
                  : item.path
                return (
                  <div
                    key={item.path}
                    className={`claude-file-picker-item${i === filePickerIndex ? ' selected' : ''}${item.isDirectory ? ' is-dir' : ''}`}
                    onClick={() => { if (!item.isDirectory) void handleFilePickerSelect(item) }}
                    onMouseEnter={() => setFilePickerIndex(i)}
                  >
                    <span className="claude-file-picker-name">{item.isDirectory ? '📁' : '📄'} {item.name}</span>
                    <span className="claude-file-picker-path">{relPath}</span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {filePickerPreview && (
        <FilePreviewModal filePath={filePickerPreview} onClose={() => setFilePickerPreview(null)} />
      )}

      {host.debug.isDebugMode && activePlanFile && dismissedPlanFileRef.current !== activePlanFile && (
        <div className="claude-plan-file-bar">
          <span
            className="claude-plan-file-label"
            style={{ cursor: 'pointer' }}
            onClick={() => {
              host.fs.readFile(activePlanFile).then(r => {
                if (r.content) setContentModal({ title: 'Plan', content: r.content, markdown: true })
              }).catch(() => {})
            }}
            title={activePlanFile}
          >
            <span>📋 {activePlanFile.split('/').pop()}</span>
            {planFileTitle && <span className="claude-plan-file-subtitle">{planFileTitle}</span>}
          </span>
          <div className="claude-plan-file-actions">
            <button
              className="claude-plan-file-btn"
              onClick={() => { dismissedPlanFileRef.current = activePlanFile; setActivePlanFile(null); setPlanFileShownAt(null) }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Worktree action bar */}
      {isWorktreeSession && worktreeInfo && (
        <div className="claude-worktree-bar">
          <div className="claude-worktree-identity">
            <span className="claude-worktree-label">🌳 {worktreeInfo.branchName}</span>
            {terminal?.worktreeMergedKind && terminal.worktreeMergedKind !== 'unknown' && (
              <WorktreeMergedChip kind={terminal.worktreeMergedKind} />
            )}
          </div>
          {!isStreaming && (
            <div className="claude-worktree-actions">
              <button
                className="claude-worktree-btn"
                onClick={async () => {
                  const status = await host.claude.getWorktreeStatus(sessionId) as { diff?: string } | null
                  if (status?.diff) {
                    setMessages(prev => [...prev, {
                      id: `sys-diff-${Date.now()}`,
                      sessionId,
                      role: 'system' as const,
                      content: `\`\`\`diff\n${status.diff}\n\`\`\``,
                      timestamp: Date.now(),
                    }])
                  } else {
                    setMessages(prev => [...prev, {
                      id: `sys-diff-${Date.now()}`,
                      sessionId,
                      role: 'system' as const,
                      content: 'No changes detected in worktree.',
                      timestamp: Date.now(),
                    }])
                  }
                }}
                title="View diff between worktree and source branch"
              >
                Diff
              </button>
              <button
                className="claude-worktree-btn"
                onClick={async () => {
                  if (!await host.dialog.confirm(`Merge ${worktreeInfo.branchName} into ${worktreeInfo.sourceBranch}?`)) return
                  const cmd = `Commit all current changes with a descriptive message, then use host folder (${worktreeInfo.gitRoot}) to merge worktree folder (${worktreeInfo.worktreePath}). Steps:\n1. Stage and commit all changes in the worktree folder with a meaningful commit message\n2. Switch to host folder (${worktreeInfo.gitRoot}) and merge the worktree branch (${worktreeInfo.branchName}) into ${worktreeInfo.sourceBranch}\nDo not push to remote. Do not create a PR.`
                  await sendAgyMessage(cmd)
                }}
                title={`Commit and merge ${worktreeInfo.branchName} into ${worktreeInfo.sourceBranch}`}
              >
                Merge to Host
              </button>
              <button
                className="claude-worktree-btn"
                onClick={async () => {
                  if (!await host.dialog.confirm(`Push ${worktreeInfo.branchName} directly to origin/main?`)) return
                  const cmd = `Commit all current changes with a descriptive message, then push directly to origin/main. Steps:\n1. Stage and commit all changes with a meaningful commit message\n2. Pull origin/main and resolve any conflicts if needed\n3. Push to origin/main\nDo not create a PR. Do not ask for confirmation.`
                  await sendAgyMessage(cmd)
                }}
                title="Commit, pull, resolve conflicts, and push to origin/main"
              >
                Push to Main
              </button>
              <button
                className="claude-worktree-btn"
                onClick={async () => {
                  const cmd = `Commit all current changes and create or update a pull request to origin/main. Steps:\n1. Stage and commit all changes with a meaningful commit message\n2. Push this branch to origin\n3. Check if a PR from this branch to main already exists (gh pr list --head ${worktreeInfo.branchName})\n4. If a PR exists: update it with the latest changes summary (gh pr edit)\n5. If no PR exists: create one with gh pr create, include a summary of all changes in the description\nDo not merge the PR.`
                  await sendAgyMessage(cmd)
                }}
                title="Commit, push branch, and create or update PR to main"
              >
                Create PR
              </button>
              <button
                className="claude-worktree-btn claude-worktree-btn-danger"
                onClick={() => onClose?.(sessionId)}
                title="Close this worktree tab"
              >
                Close
              </button>
            </div>
          )}
        </div>
      )}

      {/* Input area */}
      <div
        className={`claude-input-area${isDragOver ? ' drag-over' : ''}`}
        style={pendingPermission || pendingQuestion || showResumeList || showModelList ? { display: 'none' } : undefined}
      >
        {isStreaming && (
          <div className={`claude-turn-status${turnStalled ? ' stalled' : ''}`}>
            <span className="claude-turn-status-dot" />
            <span className="claude-turn-status-text">
              {turnStalled
                ? t('claude.turnQuiet', { quiet: turnQuietSec, elapsed: turnElapsedSec })
                : `${runtimeWaitMessage
                  || (streamingText
                    ? t('claude.turnResponding')
                    : streamingThinking
                      ? t('claude.thinking')
                      : t('claude.turnWorking'))} · ${turnElapsedSec}s`}
            </span>
            <span className="claude-turn-status-hint">{t('claude.turnStopHint')}</span>
          </div>
        )}
        {promptSuggestion && !isStreaming && (
          <div
            className="claude-prompt-suggestion"
            onClick={() => {
              setInputValue(promptSuggestion)
              setPromptSuggestion(null)
              textareaRef.current?.focus()
            }}
          >
            <span className="claude-prompt-suggestion-label">Suggested <kbd>Tab</kbd>:</span>
            <span className="claude-prompt-suggestion-text">{promptSuggestion}</span>
          </div>
        )}
        {showSlashMenu && filteredSlashCommands.length > 0 && (
          <div className="claude-slash-menu">
            {filteredSlashCommands.slice(0, 10).map((cmd, i) => (
              <div
                key={cmd.name}
                className={`claude-slash-item${i === slashMenuIndex ? ' selected' : ''}`}
                onClick={() => handleSlashSelect(cmd)}
                onMouseEnter={() => setSlashMenuIndex(i)}
              >
                <span className="claude-slash-name">/{cmd.name}</span>
                <span className="claude-slash-desc">{cmd.description}</span>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="claude-input"
          defaultValue=""
          onInput={handleInputChange}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => { isComposingRef.current = true }}
          onCompositionEnd={() => { setTimeout(() => { isComposingRef.current = false }, 0) }}
          onPaste={handlePaste}
          placeholder={isInterrupted
            ? 'Type to continue, Esc to stop...'
            : isStreaming
              ? 'Press Esc to pause, double-Esc to stop...'
              : isResting
                ? 'Session is resting — send a message to wake Antigravity...'
                : 'Type a message to Antigravity... (Enter to send, Shift+Tab to switch mode)'}
          disabled={false}
          rows={2}
        />
        {(attachedImages.length > 0 || attachedFiles.length > 0) && (
          <div className="claude-attachments">
            {attachedImages.map(img => (
              <div key={img.path} className="claude-attachment">
                <img src={img.dataUrl} className="claude-attachment-thumb" alt="attached" />
                <button
                  className="claude-attachment-remove"
                  onClick={() => removeImage(img.path)}
                  title={t('claude.removeImage')}
                >
                  &times;
                </button>
              </div>
            ))}
            {attachedFiles.map(file => (
              <div key={file.path} className="claude-attachment-file" title={file.path}>
                <span className="claude-attachment-file-icon">&#128196;</span>
                <span className="claude-attachment-file-name">{file.name}</span>
                <button
                  className="claude-attachment-remove"
                  onClick={() => removeFile(file.path)}
                  title={t('claude.removeFile')}
                >
                  &times;
                </button>
              </div>
            ))}
            {(attachedImages.length < MAX_IMAGES || attachedFiles.length < MAX_FILES) && (
              <button
                className="claude-add-image-btn"
                onClick={handleSelectAttachments}
                title={t('claude.addImage')}
              >
                +
              </button>
            )}
          </div>
        )}
        <div className="claude-input-footer">
          <div className="claude-input-controls">
            <button
              type="button"
              className="claude-status-btn claude-session-reload"
              disabled={reloadPending || sessionMeta?.runtimeStatus === 'reloading'}
              title="Stop the current agent and restart; preserve the conversation (/bat-reload)"
              onClick={() => void reloadSession()}
            >
              {reloadPending || sessionMeta?.runtimeStatus === 'reloading' ? 'Reloading…' : '↻ Reload'}
            </button>
            <span
              className={`claude-status-btn claude-mode-${permissionMode}`}
              onClick={() => void handlePermissionModeCycle()}
              title={`Permission: ${permissionMode} (click to cycle)`}
            >
              {permissionModeLabels[permissionMode] || permissionMode}
            </span>
            <span
              className="claude-status-btn"
              onClick={() => setShowModelList(true)}
              title={`Model: ${currentModelTitle} (click to select)`}
            >
              {'</>'} {currentModelLabel || currentModel || DEFAULT_AGY_MODEL}{currentModelContextSuffix}
            </span>
            {!effortFixed && (
            <select
              className="claude-effort-select"
              value={effortLevel}
              onChange={handleEffortChange}
              disabled={effortChangePending}
              title={t('claude.effortLevel')}
            >
              {effortOptions.map(level => (
                <option key={level} value={level}>{level}</option>
              ))}
            </select>
            )}
            {effortChangeError && <span className="claude-fast-error" role="alert">{effortChangeError}</span>}
            {(accountInfo?.tier?.displayName || accountInfo?.tier?.name || accountInfo?.subscriptionType || accountInfo?.agentInfo?.name) && (
              <span
                className="claude-status-btn claude-account-info"
                title={accountInfo.agentInfo?.name
                  ? `${accountInfo.agentInfo.name}${accountInfo.tier?.displayName ? ` (${accountInfo.tier.displayName})` : ''}`
                  : 'Antigravity'}
              >
                {accountInfo.tier?.displayName || accountInfo.tier?.name || accountInfo.subscriptionType || accountInfo.agentInfo?.name}
              </span>
            )}
          </div>
          <div className="claude-input-actions">
            <span
              className="claude-status-btn"
              onClick={handleSelectAttachments}
              title={t('claude.attachImages')}
            >
              &#128206;
            </span>
            {isStreaming ? (
              <button className="claude-send-btn claude-stop-btn" onClick={handleStop} title={t('claude.stopEsc')}>
                ■
              </button>
            ) : (
              <button className="claude-send-btn" onClick={() => void handleSend()} title={t('claude.sendMessage')}>
                ▶
              </button>
            )}
          </div>
        </div>
      </div>

      {contentModal && (
        <div className="claude-plan-overlay" onClick={() => setContentModal(null)}>
          <div className="claude-plan-modal" onClick={e => e.stopPropagation()}>
            <div className="claude-plan-modal-header">
              <span className="claude-plan-modal-title">{contentModal.title}</span>
              <button className="claude-plan-modal-close" onClick={() => setContentModal(null)}>&times;</button>
            </div>
            {contentModal.markdown ? (
              <ChatMarkdown
                text={contentModal.content}
                cwd={markdownCwd}
                className="claude-plan-modal-body claude-plan-modal-markdown claude-markdown"
              />
            ) : (
              <pre className="claude-plan-modal-body">{contentModal.content}</pre>
            )}
          </div>
        </div>
      )}

      {contextUsagePopup && (
        <div className="claude-plan-overlay" onClick={() => setContextUsagePopup(null)}>
          <div className="claude-plan-modal claude-context-usage-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="claude-plan-modal-header">
              <span className="claude-plan-modal-title">Context Usage — {contextUsagePopup.model}</span>
              <button className="claude-plan-modal-close" onClick={() => setContextUsagePopup(null)}>&times;</button>
            </div>
            <div className="claude-plan-modal-body" style={{ padding: '12px 16px', whiteSpace: 'normal', fontFamily: 'inherit' }}>
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 13 }}>
                  <span>{contextUsagePopup.totalTokens.toLocaleString()} / {contextUsagePopup.maxTokens.toLocaleString()} tokens</span>
                  <span style={{ color: contextUsagePopup.percentage >= 80 ? '#e05252' : contextUsagePopup.percentage >= 50 ? '#e6a700' : '#89ca78' }}>
                    {contextUsagePopup.percentage}%
                  </span>
                </div>
                <div style={{ height: 8, background: '#333', borderRadius: 4, overflow: 'hidden', display: 'flex' }}>
                  {contextUsagePopup.categories.filter(c => c.tokens > 0).map((cat, i) => (
                    <div
                      key={i}
                      style={{ width: `${(cat.tokens / contextUsagePopup.maxTokens) * 100}%`, background: cat.color, height: '100%' }}
                      title={`${cat.name}: ${cat.tokens.toLocaleString()}`}
                    />
                  ))}
                </div>
              </div>
              <div style={{ fontSize: 12 }}>
                {contextUsagePopup.categories.filter(c => c.tokens > 0).map((cat, i) => (
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                    <span>
                      <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: cat.color, marginRight: 6, verticalAlign: 'middle' }} />
                      {cat.name}
                    </span>
                    <span style={{ color: '#999' }}>{cat.tokens.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {taskModal && (() => {
        const taskMsgs = subagentMessagesRef.current.get(taskModal.taskId) || []
        const streamText = subagentStreamingText.get(taskModal.taskId) || ''
        const streamThink = subagentStreamingThinking.get(taskModal.taskId) || ''
        const parentTask = allMessages.find(m => isToolCall(m) && m.id === taskModal.taskId) as ClaudeToolCall | undefined
        const isRunning = parentTask?.status === 'running'
        void taskModalTick
        return (
          <div className="claude-plan-overlay" onClick={() => setTaskModal(null)}>
            <div className="claude-plan-modal claude-subagent-modal" onClick={e => e.stopPropagation()}>
              <div className="claude-plan-modal-header">
                {isRunning && <span className="claude-active-task-dot" />}
                <span className="claude-tool-name" style={{ marginRight: 4 }}>Task</span>
                {taskModal.subagentType && <span className="claude-tool-badge" style={{ marginRight: 6 }}>{taskModal.subagentType}</span>}
                <span className="claude-plan-modal-title">{taskModal.label}</span>
                <span className="claude-subagent-meta">
                  {taskMsgs.length} messages
                  {parentTask && parentTask.timestamp > 0 ? ` · ${formatElapsed(parentTask.timestamp)}` : ''}
                </span>
                <button className="claude-plan-modal-close" onClick={() => setTaskModal(null)}>&times;</button>
              </div>
              <div className="claude-subagent-body">
                <div className="claude-messages claude-timeline">
                  {taskMsgs.map((item, i) => renderMessage(item, i))}
                  {isRunning && streamThink && (
                    <div className="tl-item">
                      <div className="tl-dot dot-thinking" />
                      <div className="tl-content">
                        <ReasoningSummary text={streamThink} cwd={markdownCwd} className="claude-thinking-content claude-thinking-subagent" />
                      </div>
                    </div>
                  )}
                  {isRunning && streamText && (
                    <div className="tl-item">
                      <div className="tl-dot dot-running" />
                      <div className="tl-content">
                        <div className="claude-assistant-text"><LinkedText text={streamText} /></div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {showPromptHistory && (() => {
        const userPrompts = allMessages
          .filter(m => !isToolCall(m) && (m as ClaudeMessage).role === 'user') as ClaudeMessage[]
        return (
          <div className="claude-plan-overlay" onClick={() => setShowPromptHistory(false)}>
            <div className="claude-plan-modal claude-prompt-history-modal" onClick={e => e.stopPropagation()}>
              <div className="claude-plan-modal-header">
                <span className="claude-plan-modal-title">Prompt History ({userPrompts.length})</span>
                <button
                  className="claude-prompt-history-copy"
                  onClick={() => {
                    const text = userPrompts.map((m, i) => `--- Prompt ${i + 1} ---\n${m.content}`).join('\n\n')
                    navigator.clipboard.writeText(text)
                  }}
                  title={t('claude.copyAllPrompts')}
                >
                  copy all
                </button>
                <button className="claude-plan-modal-close" onClick={() => setShowPromptHistory(false)}>&times;</button>
              </div>
              <div className="claude-prompt-history-list">
                {userPrompts.length === 0 ? (
                  <div className="claude-prompt-history-empty">No prompts yet</div>
                ) : userPrompts.map((m, i) => (
                  <div key={m.id} className="claude-prompt-history-item">
                    <div className="claude-prompt-history-header">
                      <span className="claude-prompt-history-index">#{i + 1}</span>
                      {m.timestamp > 0 && <span className="claude-prompt-history-time">{formatFullTimestamp(m.timestamp)}</span>}
                      <button
                        className="claude-prompt-history-copy-one"
                        onClick={() => navigator.clipboard.writeText(m.content)}
                        title={t('claude.copyThisPrompt')}
                      >
                        copy
                      </button>
                    </div>
                    <pre className="claude-prompt-history-content">{m.content}</pre>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )
      })()}

      {/* Built-in Status line */}
      {(() => {
        const agyStaleSuffix = agyUsage?.stale
          ? ` (${t(agyUsage.stale.reason === 'rate_limited' ? 'usage.pausedRateLimited' : agyUsage.stale.reason === 'unauthorized' ? 'usage.pausedUnauthorized' : 'usage.pausedNetwork')})`
          : ''
        const renderAgyUsageBadgeItem = (windowKey: '5h' | '7d') => {
          if (!activeUsageGroup) return null
          const win = windowKey === '5h' ? activeUsageGroup.fiveHour : activeUsageGroup.sevenDay
          const badge = formatAgyUsageBadge(windowKey, win, activeUsageGroup.groupName)
          if (!badge) return null
          return (
            <span
              key={`usage${windowKey}`}
              className="claude-statusline-item"
              style={{ color: badge.color }}
              title={`${badge.title}${agyStaleSuffix}`}
            >
              {badge.text}
            </span>
          )
        }
        const renderAgyUsageResetItem = (windowKey: '5h' | '7d') => {
          const resetsAt = windowKey === '5h'
            ? activeUsageGroup?.fiveHour?.resetsAt
            : activeUsageGroup?.sevenDay?.resetsAt
          if (!activeUsageGroup || resetsAt == null) return null
          const resetLabel = new Date(resetsAt).toLocaleString(i18n.language, {
            weekday: 'long', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
          })
          return (
            <span
              key={`usage${windowKey}Reset`}
              className="claude-statusline-item"
              title={`${activeUsageGroup.groupName} · ${windowKey} reset: ${resetLabel}${agyStaleSuffix}`}
            >
              ↻{formatAgyResetRemaining(resetsAt, usageTickNow)}
            </span>
          )
        }
        const renderers: Record<string, () => React.ReactNode | null> = {
          sessionId: () => (
            <span
              key="sessionId"
              className="claude-statusline-item claude-statusline-clickable"
              onClick={() => setShowResumeList(true)}
              title={sessionMeta?.sdkSessionId
                ? `Antigravity Session: ${sessionMeta.sdkSessionId}\nPanel: ${sessionId}\nClick to restore`
                : `Panel: ${sessionId}\nClick to restore`}
            >
              {sessionMeta?.sdkSessionId ? sessionMeta.sdkSessionId.slice(0, 8) : sessionId.slice(0, 8)}
            </span>
          ),
          gitBranch: () => !gitBranch ? null : (
            <span key="gitBranch" className="claude-statusline-item">[{gitBranch}]</span>
          ),
          model: () => {
            const model = sessionMeta?.model || currentModel
            if (!model) return null
            return (
              <span key="model" className="claude-statusline-item" title={`model: ${model}`}>
                {displayNameForAgyModel(model)}
              </span>
            )
          },
          effort: () => {
            const effort = sessionMeta?.effort || effortLevel
            if (!effort) return null
            return <span key="effort" className="claude-statusline-item" title={`effort: ${effort}`}>{effort}</span>
          },
          tokens: () => {
            if (!sessionMeta) return null
            const visibleTokens = sessionMeta.contextTokens || (sessionMeta.inputTokens + sessionMeta.outputTokens)
            if (visibleTokens <= 0) return null
            return (
              <span
                key="tokens"
                className="claude-statusline-item claude-statusline-clickable"
                title={`context: ${visibleTokens.toLocaleString()} tok\nin: ${sessionMeta.inputTokens.toLocaleString()} / out: ${sessionMeta.outputTokens.toLocaleString()}\nclick to show context breakdown`}
                onClick={() => {
                  host.claude.getContextUsage(sessionId).then(u => {
                    if (u) setContextUsagePopup(u as typeof contextUsagePopup)
                  }).catch(() => {})
                }}
              >
                {visibleTokens.toLocaleString()} tok
              </span>
            )
          },
          turns: () => !sessionMeta || sessionMeta.numTurns <= 0 ? null : (
            <span key="turns" className="claude-statusline-item">{sessionMeta.numTurns} turns</span>
          ),
          duration: () => !sessionMeta || sessionMeta.durationMs <= 0 ? null : (
            <span key="duration" className="claude-statusline-item">{(sessionMeta.durationMs / 1000).toFixed(1)}s</span>
          ),
          contextPct: () => {
            if (!sessionMeta) return null
            const maxWindow = sessionMeta.contextWindow > 0 ? sessionMeta.contextWindow : DEFAULT_AGY_CONTEXT_WINDOW
            const ctxTokens = sessionMeta.contextTokens || (sessionMeta.inputTokens + sessionMeta.outputTokens)
            if (ctxTokens <= 0) return null
            const pct = Math.round((ctxTokens / maxWindow) * 100)
            const ctxColor = pct >= 80 ? '#e05252' : pct >= 50 ? '#e6a700' : '#89ca78'
            return (
              <span
                key="contextPct"
                className="claude-statusline-item claude-statusline-clickable"
                style={{ color: ctxColor }}
                title={`context: ${ctxTokens.toLocaleString()} / ${maxWindow.toLocaleString()} tokens\nclick to show context breakdown`}
                onClick={() => {
                  host.claude.getContextUsage(sessionId).then(u => {
                    if (u) setContextUsagePopup(u as typeof contextUsagePopup)
                  }).catch(() => {})
                }}
              >
                ctx {pct}%
              </span>
            )
          },
          workspace: () => {
            const ws = workspaceId ? workspaceStore.getState().workspaces.find(w => w.id === workspaceId) : null
            return ws ? <span key="workspace" className="claude-statusline-item">{ws.alias || ws.name}</span> : null
          },
          usage5h: () => renderAgyUsageBadgeItem('5h'),
          usage5hReset: () => renderAgyUsageResetItem('5h'),
          usage7d: () => renderAgyUsageBadgeItem('7d'),
          usage7dReset: () => renderAgyUsageResetItem('7d'),
          prompts: () => (
            <span
              key="prompts"
              className="claude-statusline-item claude-statusline-clickable"
              onClick={() => setShowPromptHistory(true)}
              title={t('claude.viewPromptHistory')}
            >
              {t('claude.prompts')}
            </span>
          ),
        }

        const renderZone = (align: 'left' | 'center' | 'right') => {
          const items = statuslineConfig.filter(c => c.visible && (c.align || 'left') === align)
          const nodes: React.ReactNode[] = []
          for (const item of items) {
            let node = renderers[item.id]?.()
            if (!node) continue
            if (item.color && item.id !== 'usage5h' && item.id !== 'usage7d' && isValidElement(node)) {
              node = cloneElement(node, { style: { ...(node.props.style || {}), color: item.color } })
            }
            nodes.push(node)
            if (item.separatorAfter) nodes.push(<span key={`sep-${item.id}`} className="claude-statusline-sep">&middot;</span>)
          }
          return nodes
        }

        const hasCenter = statuslineConfig.some(c => c.visible && c.align === 'center')
        const hasRight = statuslineConfig.some(c => c.visible && c.align === 'right')

        return (
          <div className={`claude-statusline-bar${!pendingPermission && !pendingQuestion && !showResumeList && !showModelList ? ' attached' : ''}`}>
            <div className="claude-statusline">
              <div className="claude-statusline-left">{renderZone('left')}</div>
              {hasCenter && <div className="claude-statusline-center">{renderZone('center')}</div>}
              {hasRight && <div className="claude-statusline-right">{renderZone('right')}</div>}
            </div>
          </div>
        )
      })()}

      {contextMenu && (
        <div
          className="claude-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            className="claude-context-menu-item"
            onClick={() => { setContextMenu(null); forceScrollToBottom() }}
          >
            {t('claude.scrollToBottom')}
          </button>
        </div>
      )}
    </div>
  )
})
