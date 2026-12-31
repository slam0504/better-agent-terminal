import { host } from '../host-api'

// Renderer-side cache for the host-wide `agent:usage` broadcast (the Rust
// host runs ONE poller per host, keyed to the active account). Panels read
// the cached snapshot on mount and subscribe for refreshes — they never poll
// themselves, and a panel opened between poll ticks still paints immediately.

export interface HostUsageWindow {
  /** 0-1, same scale as the SDK rate_limit_event. */
  utilization: number | null
  /** 0-1 remaining fraction (provided by agy). */
  remaining?: number | null
  /** Epoch ms, or null when the endpoint omitted it. */
  resetsAt: number | null
}

export type UsageProvider = 'claude' | 'codex' | 'agy'

export type AgyQuotaGroupKey = 'gemini' | 'thirdParty'

export interface HostUsageGroup {
  name: string
  fiveHour: HostUsageWindow | null
  sevenDay: HostUsageWindow | null
}

export interface HostUsageSnapshot {
  provider: UsageProvider
  fiveHour: HostUsageWindow | null
  sevenDay: HostUsageWindow | null
  /** Agy only: per-model-family quota groups. */
  groups?: Partial<Record<AgyQuotaGroupKey, HostUsageGroup>> | null
  extraUsage: {
    isEnabled: boolean
    monthlyLimit: number | null
    usedCredits: number | null
    currency: string | null
  } | null
  /** Codex only: subscription plan reported with the rate-limit snapshot. */
  planType: string | null
  accountEmail: string | null
  fetchedAt: number
  /** Set when the host poller is backing off; the windows above are the last good read. */
  stale: { reason: UsageStaleReason; retryAt: number | null } | null
}

export type UsageStaleReason = 'rate_limited' | 'unauthorized' | 'network'

export interface HostRateLimitStateWindow {
  resetsAt: number
  utilization: number | null
  isUsingOverage: boolean
}

export type HostRateLimitState = Record<string, HostRateLimitStateWindow>

// Host snapshots are authoritative for which named windows currently exist.
// Build a fresh state object so a weekly-only Codex response cannot leave an
// older 5h/7d value visible. Per-turn overage/reset details remain compatible
// when the same window is still present.
export function rateLimitsFromHostUsage(
  snapshot: HostUsageSnapshot,
  previous: HostRateLimitState,
): HostRateLimitState {
  const next: HostRateLimitState = {}
  for (const [key, window] of [['five_hour', snapshot.fiveHour], ['seven_day', snapshot.sevenDay]] as const) {
    if (!window) continue
    next[key] = {
      resetsAt: window.resetsAt ?? previous[key]?.resetsAt ?? Date.now(),
      utilization: window.utilization,
      isUsingOverage: previous[key]?.isUsingOverage ?? false,
    }
  }
  return next
}

const lastSnapshots: Partial<Record<UsageProvider, HostUsageSnapshot>> = {}
const listeners = new Set<() => void>()
let started = false

const DEFAULT_AGY_GROUP_NAMES: Record<AgyQuotaGroupKey, string> = {
  gemini: 'Gemini Models',
  thirdParty: 'Claude and GPT models',
}

function clampFraction(value: number): number {
  return Math.min(1, Math.max(0, value))
}

// The Rust poller sends resetsAt as the endpoint's ISO string (no datetime
// dependency host-side); normalize to epoch ms here. Numbers pass through so
// the shape stays compatible if a future producer pre-parses.
function normalizeWindow(value: unknown, deriveRemaining = false): HostUsageWindow | null {
  if (!value || typeof value !== 'object') return null
  const w = value as Record<string, unknown>
  let utilization = typeof w.utilization === 'number' && Number.isFinite(w.utilization)
    ? w.utilization
    : null
  const hasRemaining = Object.prototype.hasOwnProperty.call(w, 'remaining')
  let remaining: number | null | undefined = hasRemaining
    ? (typeof w.remaining === 'number' && Number.isFinite(w.remaining) ? clampFraction(w.remaining) : null)
    : undefined

  if (remaining !== undefined && remaining !== null && utilization === null) {
    utilization = clampFraction(1 - remaining)
  } else if (deriveRemaining && utilization !== null && (remaining === undefined || remaining === null)) {
    remaining = clampFraction(1 - clampFraction(utilization))
  }

  let resetsAt: number | null = null
  if (typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt)) {
    resetsAt = w.resetsAt
  } else if (typeof w.resetsAt === 'string') {
    const parsed = Date.parse(w.resetsAt)
    if (Number.isFinite(parsed)) resetsAt = parsed
  }
  if (utilization === null && (remaining === undefined || remaining === null) && resetsAt === null) {
    return null
  }
  const normalized: HostUsageWindow = { utilization, resetsAt }
  if (remaining !== undefined) normalized.remaining = remaining
  return normalized
}

function normalizeGroups(value: unknown): Partial<Record<AgyQuotaGroupKey, HostUsageGroup>> | null | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const groups: Partial<Record<AgyQuotaGroupKey, HostUsageGroup>> = {}
  let count = 0
  for (const key of ['gemini', 'thirdParty'] as const) {
    const item = raw[key]
    if (!item || typeof item !== 'object') continue
    const g = item as Record<string, unknown>
    const fiveHour = normalizeWindow(g.fiveHour, true)
    const sevenDay = normalizeWindow(g.sevenDay, true)
    const name = typeof g.name === 'string' && g.name.trim()
      ? g.name
      : DEFAULT_AGY_GROUP_NAMES[key]
    if (!fiveHour && !sevenDay && typeof g.name !== 'string') continue
    groups[key] = { name, fiveHour, sevenDay }
    count++
  }
  return count > 0 ? groups : null
}

function resolveUsageProvider(rawProvider: unknown): UsageProvider | null {
  if (rawProvider === undefined || rawProvider === null || rawProvider === 'claude') {
    return 'claude'
  }
  if (rawProvider === 'codex' || rawProvider === 'agy') {
    return rawProvider
  }
  return null
}

function ingest(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const provider = resolveUsageProvider(p.provider)
  if (!provider) return false

  const isAgy = provider === 'agy'
  const fiveHour = normalizeWindow(p.fiveHour, isAgy)
  const sevenDay = normalizeWindow(p.sevenDay, isAgy)
  const groups = isAgy ? normalizeGroups(p.groups) : undefined
  const hasExplicitWindows = Object.prototype.hasOwnProperty.call(p, 'fiveHour')
    || Object.prototype.hasOwnProperty.call(p, 'sevenDay')
  // A full Codex/Agy read can validly contain only unsupported/absent windows.
  // Accept its explicit nulls so stale 5h/7d values are cleared.
  if (!fiveHour && !sevenDay && !groups && !((provider === 'codex' || isAgy) && hasExplicitWindows)) {
    return false
  }
  const snapshot: HostUsageSnapshot = {
    provider,
    fiveHour,
    sevenDay,
    extraUsage: (p.extraUsage && typeof p.extraUsage === 'object')
      ? p.extraUsage as HostUsageSnapshot['extraUsage']
      : null,
    planType: typeof p.planType === 'string' ? p.planType : null,
    accountEmail: typeof p.accountEmail === 'string' ? p.accountEmail : null,
    fetchedAt: typeof p.fetchedAt === 'number' && Number.isFinite(p.fetchedAt) ? p.fetchedAt : Date.now(),
    stale: normalizeStale(p.stale),
  }
  if (groups !== undefined) snapshot.groups = groups
  lastSnapshots[provider] = snapshot
  return true
}

/** Ingest a raw host usage payload into the renderer cache and notify subscribers. */
export function ingestHostUsage(payload: unknown): boolean {
  if (!ingest(payload)) return false
  listeners.forEach(listener => listener())
  return true
}

function normalizeStale(value: unknown): HostUsageSnapshot['stale'] {
  if (!value || typeof value !== 'object') return null
  const s = value as Record<string, unknown>
  const reason = s.reason === 'rate_limited' || s.reason === 'unauthorized' ? s.reason : 'network'
  const retryAt = typeof s.retryAt === 'number' && Number.isFinite(s.retryAt) ? s.retryAt : null
  return { reason, retryAt }
}

function ensureStarted(): void {
  if (started) return
  started = true
  // Pull the host's last snapshots once: the first broadcast happens ~3s
  // after Rust setup, usually before this webview subscribed.
  try {
    void host.agent.getUsageSnapshot().then((snapshots: Record<string, unknown>) => {
      if (!snapshots || typeof snapshots !== 'object') return
      let changed = false
      for (const value of Object.values(snapshots)) {
        if (ingest(value)) changed = true
      }
      if (changed) listeners.forEach(listener => listener())
    }).catch(() => {})
  } catch { /* old host without the command */ }
  try {
    host.agent.onUsage((payload: unknown) => {
      ingestHostUsage(payload)
    })
  } catch {
    // Host without the usage event surface (e.g. old host over remote):
    // panels simply keep using rate_limit_event data.
  }
}

export function getHostUsageSnapshot(provider: UsageProvider = 'claude'): HostUsageSnapshot | null {
  ensureStarted()
  return lastSnapshots[provider] ?? null
}

export function subscribeHostUsage(listener: () => void): () => void {
  ensureStarted()
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
