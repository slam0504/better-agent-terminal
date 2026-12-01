import type { AgyEffortLevel } from '../types'
import { AGY_EFFORT_LEVELS as AGY_EFFORT_LEVELS_SOURCE } from '../types'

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
