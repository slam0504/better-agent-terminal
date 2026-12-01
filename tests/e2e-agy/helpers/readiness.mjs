import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { REPO_ROOT } from './sidecar-client.mjs'

function safeRead(relPath) {
  const full = resolve(REPO_ROOT, relPath)
  if (!existsSync(full)) return ''
  try {
    return readFileSync(full, 'utf8')
  } catch {
    return ''
  }
}

export function detectLocalAgyBinary() {
  const candidates = [
    process.env.BAT_AGY_PATH,
    '/Users/eason/.local/bin/agy',
    process.env.HOME ? `${process.env.HOME}/.local/bin/agy` : null,
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { found: true, path: candidate }
    }
  }

  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which'
    const out = execFileSync(cmd, ['agy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (out) return { found: true, path: out.split(/\r?\n/)[0] }
  } catch {
    // Not on PATH
  }

  return { found: false, path: null }
}

export function checkMilestoneReadiness() {
  const agyHandlerExists = existsSync(resolve(REPO_ROOT, 'node-sidecar/src/handlers/agy.mjs'))
  const agyAcpExists = existsSync(resolve(REPO_ROOT, 'node-sidecar/src/runtimes/agy-acp.mjs'))
  const claudeSessionSrc = safeRead('node-sidecar/src/handlers/claude-session.mjs')
  const serverSrc = safeRead('node-sidecar/src/server.mjs')
  const m1Ready = (agyHandlerExists || agyAcpExists)
    && (claudeSessionSrc.includes('agy') || serverSrc.includes('agy.mjs'))

  const agentRs = safeRead('src-tauri/src/commands/agent.rs')
  const claudeRs = safeRead('src-tauri/src/commands/claude.rs')
  const notificationRs = safeRead('src-tauri/src/commands/notification.rs')
  const m2Ready = agentRs.includes('agy-agent')
    && claudeRs.includes('agy')
    && notificationRs.includes('agy')

  const presetsTs = safeRead('renderer/src/types/agent-presets.ts')
  const workspaceStoreTs = safeRead('renderer/src/stores/workspace-store.ts')
  const agyPanelExists = existsSync(resolve(REPO_ROOT, 'renderer/src/components/AgyAgentPanel.tsx'))
  const m3Ready = presetsTs.includes('agy-agent')
    && workspaceStoreTs.includes('agy-agent')
    && agyPanelExists

  const localAgy = detectLocalAgyBinary()

  return {
    M1: { ready: m1Ready, details: `handlers/agy.mjs=${agyHandlerExists}, runtimes/agy-acp.mjs=${agyAcpExists}` },
    M2: { ready: m2Ready, details: `agent.rs=${agentRs.includes('agy-agent')}, claude.rs=${claudeRs.includes('agy')}, notification.rs=${notificationRs.includes('agy')}` },
    M3: { ready: m3Ready, details: `agent-presets.ts=${presetsTs.includes('agy-agent')}, workspace-store.ts=${workspaceStoreTs.includes('agy-agent')}, AgyAgentPanel=${agyPanelExists}` },
    localAgy,
  }
}

export function formatReadinessBanner(status = checkMilestoneReadiness()) {
  const mark = (ok) => (ok ? 'READY' : 'NOT_LANDED')
  return [
    '=== Agy E2E Milestone Readiness Preflight ===',
    `  M1 (Node Sidecar agy ACP) : ${mark(status.M1.ready)} (${status.M1.details})`,
    `  M2 (Rust Host Routing)    : ${mark(status.M2.ready)} (${status.M2.details})`,
    `  M3 (Renderer UI & Stores) : ${mark(status.M3.ready)} (${status.M3.details})`,
    `  Local agy CLI             : ${status.localAgy.found ? `FOUND (${status.localAgy.path})` : 'MISSING'}`,
    '=============================================',
  ].join('\n')
}
