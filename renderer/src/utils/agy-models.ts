import type { AgyEffortLevel } from '../types'
import { AGY_EFFORT_LEVELS as AGY_EFFORT_LEVELS_SOURCE } from '../types'
import type { AgyQuotaGroupKey, HostUsageSnapshot, HostUsageWindow } from './claude-usage-cache'

export type AgyModelInfo = {
  value: string
  displayName: string
  description: string
}

export const AGY_EFFORT_LEVELS: readonly AgyEffortLevel[] = AGY_EFFORT_LEVELS_SOURCE

export const DEFAULT_AGY_MODEL = 'gemini-4-neon'
export const DEFAULT_AGY_EFFORT: AgyEffortLevel = 'high'
export const DEFAULT_AGY_CONTEXT_WINDOW = 1_048_576

export const AGY_MODELS: AgyModelInfo[] = [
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

const VALID_AGY_EFFORTS = new Set<string>(AGY_EFFORT_LEVELS)
const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max)$/i
const CONTEXT_SUFFIX_RE = /:(\d+)k$/i
const KNOWN_AGY_MODEL_VALUES = new Set<string>(AGY_MODELS.map(m => m.value))
const LEGACY_AGY_MODEL_ALIASES: Record<string, string> = {
  'gpt-oss-120b': 'gpt-oss-120b-medium',
}

export function splitAgyModelSelection(
  selection: string,
  knownModels?: readonly string[],
): { model: string; effort?: AgyEffortLevel } {
  const trimmed = selection.trim().replace(CONTEXT_SUFFIX_RE, '')
  const known = knownModels && knownModels.length > 0
    ? new Set<string>([...KNOWN_AGY_MODEL_VALUES, ...knownModels])
    : KNOWN_AGY_MODEL_VALUES
  if (known.has(trimmed)) return { model: trimmed }
  const match = EFFORT_SUFFIX_RE.exec(trimmed)
  if (!match) return { model: LEGACY_AGY_MODEL_ALIASES[trimmed] ?? trimmed }
  const model = match[1]
  const rawSuffix = match[2].toLowerCase()
  const effort: AgyEffortLevel = rawSuffix === 'max' ? 'xhigh' : rawSuffix as AgyEffortLevel
  return { model: LEGACY_AGY_MODEL_ALIASES[model] ?? model, effort }
}

export function normalizeAgyEffort(value: unknown, supported?: readonly string[] | null): AgyEffortLevel {
  let mapped = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (mapped === 'max' || mapped === 'ultracode') mapped = 'xhigh'
  else if (mapped === 'minimal') mapped = 'low'
  if (!VALID_AGY_EFFORTS.has(mapped)) mapped = DEFAULT_AGY_EFFORT

  const allowed = Array.isArray(supported) && supported.length > 0
    ? supported.filter((level): level is AgyEffortLevel => VALID_AGY_EFFORTS.has(level))
    : null
  if (!allowed || allowed.length === 0 || allowed.includes(mapped as AgyEffortLevel)) {
    return mapped as AgyEffortLevel
  }
  const targetIdx = AGY_EFFORT_LEVELS.indexOf(mapped as AgyEffortLevel)
  for (let i = targetIdx; i >= 0; i--) {
    if (allowed.includes(AGY_EFFORT_LEVELS[i])) return AGY_EFFORT_LEVELS[i]
  }
  for (let i = targetIdx + 1; i < AGY_EFFORT_LEVELS.length; i++) {
    if (allowed.includes(AGY_EFFORT_LEVELS[i])) return AGY_EFFORT_LEVELS[i]
  }
  return allowed[0]
}

export function displayNameForAgyModel(model?: string): string {
  if (!model) return ''
  const found = AGY_MODELS.find(m => m.value === model)
  if (found) return found.displayName
  const { model: base } = splitAgyModelSelection(model)
  const baseFound = AGY_MODELS.find(m => m.value === base)
  return baseFound?.displayName || model
}

const DEFAULT_AGY_GROUP_NAMES: Record<AgyQuotaGroupKey, string> = {
  gemini: 'Gemini Models',
  thirdParty: 'Claude and GPT models',
}

export interface ResolvedAgyUsageGroup {
  groupKey: AgyQuotaGroupKey
  groupName: string
  fiveHour: HostUsageWindow | null
  sevenDay: HostUsageWindow | null
}

export interface AgyUsageBadge {
  text: string
  color: string
  title: string
  remainingPct: number
}

/** Map an Agy model ID to its corresponding Antigravity quota group. */
export function agyQuotaGroupForModel(modelId?: string | null): AgyQuotaGroupKey {
  const normalized = typeof modelId === 'string' ? modelId.trim() : ''
  if (!normalized) return 'gemini'
  if (/^claude-/i.test(normalized) || /^gpt-/i.test(normalized) || /\bclaude\b/i.test(normalized) || /\bgpt\b/i.test(normalized)) {
    return 'thirdParty'
  }
  return 'gemini'
}

/** Resolve the active quota group from an Agy usage snapshot with graceful fallback. */
export function resolveAgyUsageGroup(
  snapshot: HostUsageSnapshot | null,
  modelId?: string | null,
): ResolvedAgyUsageGroup | null {
  if (!snapshot) return null
  const desiredKey = agyQuotaGroupForModel(modelId)
  const fallbackKey: AgyQuotaGroupKey = desiredKey === 'gemini' ? 'thirdParty' : 'gemini'
  const desiredGroup = snapshot.groups?.[desiredKey]
  if (desiredGroup) {
    return {
      groupKey: desiredKey,
      groupName: desiredGroup.name || DEFAULT_AGY_GROUP_NAMES[desiredKey],
      fiveHour: desiredGroup.fiveHour ?? null,
      sevenDay: desiredGroup.sevenDay ?? null,
    }
  }
  const fallbackGroup = snapshot.groups?.[fallbackKey]
  if (fallbackGroup) {
    return {
      groupKey: fallbackKey,
      groupName: fallbackGroup.name || DEFAULT_AGY_GROUP_NAMES[fallbackKey],
      fiveHour: fallbackGroup.fiveHour ?? null,
      sevenDay: fallbackGroup.sevenDay ?? null,
    }
  }
  if (snapshot.fiveHour || snapshot.sevenDay) {
    return {
      groupKey: desiredKey,
      groupName: DEFAULT_AGY_GROUP_NAMES[desiredKey],
      fiveHour: snapshot.fiveHour ?? null,
      sevenDay: snapshot.sevenDay ?? null,
    }
  }
  return null
}

/** Compute clamped unrounded remaining fraction [0, 1] from a usage window. */
export function agyRemainingFraction(window: HostUsageWindow | null | undefined): number | null {
  if (!window) return null
  let frac: number | null = null
  if (typeof window.remaining === 'number' && Number.isFinite(window.remaining)) {
    frac = window.remaining
  } else if (typeof window.utilization === 'number' && Number.isFinite(window.utilization)) {
    frac = 1 - window.utilization
  }
  if (frac === null) return null
  return Math.min(1, Math.max(0, frac))
}

/** Compute rounded remaining percentage [0, 100] from a usage window. */
export function agyRemainingPercent(window: HostUsageWindow | null | undefined): number | null {
  const frac = agyRemainingFraction(window)
  if (frac === null) return null
  return Math.min(100, Math.max(0, Math.round(frac * 100)))
}

/** Color threshold for unrounded remaining quota percentage: <=20 red, <=50 yellow, >50 green. */
export function agyRemainingColor(remainingPct: number): string {
  if (remainingPct <= 20) return '#e05252'
  if (remainingPct <= 50) return '#e6a700'
  return '#89ca78'
}

/** Format remaining duration until reset matching Claude/Codex statusline style. */
export function formatAgyResetRemaining(resetsAt: number, now: number = Date.now()): string {
  const ms = resetsAt - now
  if (!Number.isFinite(ms) || ms <= 0) return 'now'
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  if (h > 24) return `${Math.floor(h / 24)}d${h % 24}h`
  if (h > 0) return `${h}h${m}m`
  return `${m}m`
}

/** Format a single Agy quota window badge (`5h:89%`) with color and tooltip. */
export function formatAgyUsageBadge(
  windowKey: '5h' | '7d',
  window: HostUsageWindow | null | undefined,
  groupName: string,
): AgyUsageBadge | null {
  const frac = agyRemainingFraction(window)
  if (frac === null) return null
  const exactPct = frac * 100
  const displayPct = Math.round(exactPct)
  return {
    text: `${windowKey}:${displayPct}%`,
    color: agyRemainingColor(exactPct),
    title: `${groupName} · ${windowKey} remaining: ${displayPct}%`,
    remainingPct: displayPct,
  }
}
