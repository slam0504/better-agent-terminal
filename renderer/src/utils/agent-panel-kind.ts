import { isAgyAgentPreset, isSdkAgentPreset } from '../types/agent-presets'

export type AgentPanelKind = 'codex' | 'agy' | 'claude-sdk' | 'claude-cli' | 'unsupported' | 'terminal'

export interface AgentPanelKindInput {
  agentPreset?: string
  unsupportedAgentPreset?: string
  procfilePath?: string
}

/** Return true when `id` uses the Codex SDK runtime (including experimental Fugu). */
export function isCodexAgentPreset(id?: string | null): boolean {
  return id === 'codex-agent' || id === 'codex-agent-worktree' || id === 'codex-fugu'
}

/** Return true when `kind` is managed by an SDK agent session (Codex / Agy / Claude SDK). */
export function isSdkPanelKind(kind: AgentPanelKind): boolean {
  return kind === 'codex' || kind === 'agy' || kind === 'claude-sdk'
}

/**
 * Resolve which MainPanel renderer category owns a terminal tab, preserving the
 * original precedence of Worker -> unsupported future-host preset -> Codex ->
 * Agy -> Claude SDK -> Claude CLI -> generic Terminal.
 */
export function resolvePanelKind(t: AgentPanelKindInput): AgentPanelKind {
  if (t.procfilePath) return 'terminal'
  if (!t.agentPreset && t.unsupportedAgentPreset && t.unsupportedAgentPreset.trim().length > 0) {
    return 'unsupported'
  }
  const preset = t.agentPreset
  if (isCodexAgentPreset(preset)) return 'codex'
  if (isAgyAgentPreset(preset)) return 'agy'
  if (isSdkAgentPreset(preset)) return 'claude-sdk'
  if (preset === 'claude-cli' || preset === 'claude-cli-worktree') return 'claude-cli'
  return 'terminal'
}

/**
 * Return true when WorkspaceView must skip creating a generic shell PTY for `t`.
 * Matches pre-refactor restore/default-creation behavior (Worker, SDK except
 * `codex-fugu`, Channel, and Claude CLI presets) while also skipping PTY
 * creation for `'unsupported'`.
 */
export function shouldSkipPtyCreation(t: AgentPanelKindInput): boolean {
  if (t.procfilePath) return true
  // Preserve WorkspaceView's original PTY lifecycle decision: `codex-fugu`
  // renders CodexAgentPanel in MainPanel, but was excluded from WorkspaceView's
  // skip-PTY union.
  if (t.agentPreset === 'codex-fugu') return false
  const kind = resolvePanelKind(t)
  if (kind !== 'terminal') return true
  return t.agentPreset === 'claude-channel' || t.agentPreset === 'claude-cli-agent'
}
