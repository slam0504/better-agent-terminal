import * as assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

let persistedSettings: string | null = null

;(globalThis as { window?: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: (async <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'settings_save') {
        persistedSettings = typeof args?.data === 'string' ? args.data : null
        return true as T
      }
      if (cmd === 'settings_load') {
        return persistedSettings as T
      }
      if (cmd === 'workspace_save') return true as T
      if (cmd === 'app_set_dock_badge') return undefined as T
      throw new Error(`unexpected invoke: ${cmd}`)
    }) satisfies TauriInvoke,
  },
  batAppAPI: {
    debug: { isDebugMode: false },
  },
  location: { search: '' },
}

async function main() {
  const { settingsStore } = await import('../renderer/src/stores/settings-store.ts')
  const { workspaceStore } = await import('../renderer/src/stores/workspace-store.ts')
  const {
    DEFAULT_PERMISSION_MODE,
    PERMISSION_MODES,
    normalizePermissionMode,
  } = await import('../renderer/src/utils/permission-modes.ts')
  const {
    AGY_EFFORT_LEVELS,
    AGY_MODELS,
    DEFAULT_AGY_CONTEXT_WINDOW,
    DEFAULT_AGY_EFFORT,
    DEFAULT_AGY_MODEL,
    displayNameForAgyModel,
    normalizeAgyEffort,
    splitAgyModelSelection,
  } = await import('../renderer/src/utils/agy-models.ts')

  // 1. Model catalog & effort normalization helpers
  assert.equal(DEFAULT_AGY_MODEL, 'gemini-4-neon')
  assert.equal(DEFAULT_AGY_EFFORT, 'high')
  assert.equal(DEFAULT_AGY_CONTEXT_WINDOW, 1_048_576)
  assert.deepEqual([...AGY_EFFORT_LEVELS], ['low', 'medium', 'high', 'xhigh'])
  assert.equal(AGY_MODELS.some(m => m.value === 'gemini-4-neon'), true)
  assert.equal(AGY_MODELS.some(m => m.value === 'gemini-3.8-flash'), true)
  assert.equal(AGY_MODELS.some(m => m.value === 'gpt-oss-120b-medium'), true)
  assert.equal(AGY_MODELS.some(m => m.value === 'gpt-oss-120b'), false)

  assert.equal(normalizeAgyEffort('max'), 'xhigh')
  assert.equal(normalizeAgyEffort('ultracode'), 'xhigh')
  assert.equal(normalizeAgyEffort('minimal'), 'low')
  assert.equal(normalizeAgyEffort('bogus'), 'high')
  assert.equal(normalizeAgyEffort('xhigh', ['low', 'medium', 'high']), 'high')
  assert.equal(normalizeAgyEffort('low', ['medium', 'high']), 'medium')
  assert.deepEqual(splitAgyModelSelection('gemini-4-neon-xhigh'), { model: 'gemini-4-neon', effort: 'xhigh' })
  assert.deepEqual(splitAgyModelSelection('gemini-4-neon-max'), { model: 'gemini-4-neon', effort: 'xhigh' })
  assert.deepEqual(splitAgyModelSelection('gpt-oss-120b-medium'), { model: 'gpt-oss-120b-medium' })
  assert.deepEqual(splitAgyModelSelection('gpt-oss-120b-medium-high'), { model: 'gpt-oss-120b-medium', effort: 'high' })
  assert.deepEqual(splitAgyModelSelection('custom-model-high', ['custom-model-high']), { model: 'custom-model-high' })
  assert.deepEqual(splitAgyModelSelection('gpt-oss-120b'), { model: 'gpt-oss-120b-medium' })
  assert.equal(displayNameForAgyModel('gemini-4-neon'), 'Gemini 4 Neon')
  assert.equal(displayNameForAgyModel('gpt-oss-120b-medium'), 'GPT-OSS 120B (agy)')
  assert.equal(displayNameForAgyModel('gpt-oss-120b'), 'GPT-OSS 120B (agy)')

  // 2. Settings persistence & sanitization
  assert.equal(settingsStore.getSettings().defaultAgyEffort, 'high')

  settingsStore.setDefaultAgyModel('gemini-3.8-flash')
  settingsStore.setDefaultAgyEffort('xhigh')
  settingsStore.setDefaultAgent('agy-agent')
  assert.equal(settingsStore.getSettings().defaultAgyModel, 'gemini-3.8-flash')
  assert.equal(settingsStore.getSettings().defaultAgyEffort, 'xhigh')

  const workspace = workspaceStore.addWorkspace('Agy defaults', 'C:/project')
  const first = workspaceStore.addTerminal(workspace.id, 'agy-agent')
  assert.equal(first.model, 'gemini-3.8-flash', 'new Agy agent should snapshot the configured default model')
  assert.equal(first.agentParams?.effortLevel, 'xhigh', 'new Agy agent should snapshot the configured default effort')

  settingsStore.setDefaultAgyModel('gemini-4-carbon')
  settingsStore.setDefaultAgyEffort('low')
  const preserved = workspaceStore.getState().terminals.find(terminal => terminal.id === first.id)
  assert.equal(preserved?.model, 'gemini-3.8-flash', 'changing defaults must not rewrite an existing Agy agent model')
  assert.equal(preserved?.agentParams?.effortLevel, 'xhigh', 'changing defaults must not rewrite an existing Agy agent effort')

  const second = workspaceStore.addTerminal(workspace.id, 'agy-agent-worktree')
  assert.equal(second.model, 'gemini-4-carbon', 'later Agy worktree agents should use the latest default model')
  assert.equal(second.agentParams?.effortLevel, 'low', 'later Agy worktree agents should use the latest default effort')

  // 3. Isolation from Claude and Codex
  const claude = workspaceStore.addTerminal(workspace.id, 'claude-code')
  assert.equal(claude.model, undefined, 'Agy defaults must not leak into Claude agents')
  assert.equal(claude.agentParams, undefined, 'Agy params must not leak into Claude agents')

  settingsStore.setDefaultCodexModel('gpt-5.4')
  settingsStore.setDefaultCodexEffort('max')
  const codex = workspaceStore.addTerminal(workspace.id, 'codex-agent')
  assert.equal(codex.model, 'gpt-5.4')
  assert.equal(codex.agentParams?.effortLevel, 'max')
  assert.equal(settingsStore.getSettings().defaultAgyModel, 'gemini-4-carbon')
  assert.equal(settingsStore.getSettings().defaultAgyEffort, 'low')

  // 4. Reload sanitization
  persistedSettings = JSON.stringify({
    defaultAgent: 'agy-agent-worktree',
    defaultAgyModel: 'custom-agy-model',
    defaultAgyEffort: 'invalid-effort',
  })
  await settingsStore.load()
  assert.equal(settingsStore.getSettings().defaultAgent, 'agy-agent-worktree')
  assert.equal(settingsStore.getSettings().defaultAgyModel, 'custom-agy-model')
  assert.equal(settingsStore.getSettings().defaultAgyModelCustom, true)
  assert.equal(settingsStore.getSettings().defaultAgyEffort, 'high', 'invalid persisted Agy effort must sanitize to high')

  persistedSettings = JSON.stringify({
    defaultAgent: 'agy-cli',
    defaultAgyModel: 'gemini-4-neon',
    defaultAgyEffort: 'medium',
  })
  await settingsStore.load()
  assert.equal(settingsStore.getSettings().defaultAgent, 'agy-cli')
  assert.equal(settingsStore.getSettings().defaultAgyModel, 'gemini-4-neon')
  assert.equal(settingsStore.getSettings().defaultAgyModelCustom, undefined)
  assert.equal(settingsStore.getSettings().defaultAgyEffort, 'medium')

  // 5. Permission mode defaults, persistence, cycle gating, and CLI safety
  assert.equal(DEFAULT_PERMISSION_MODE, 'bypassPermissions')
  assert.equal(first.permissionMode, undefined, 'fresh agy-agent terminal should leave permissionMode unset on store')
  assert.equal(second.permissionMode, undefined, 'fresh agy-agent-worktree terminal should leave permissionMode unset on store')
  assert.equal(
    normalizePermissionMode(first.permissionMode),
    'bypassPermissions',
    'fresh agy-agent terminal must normalize unset permissionMode to bypassPermissions',
  )
  assert.equal(
    normalizePermissionMode(second.permissionMode),
    'bypassPermissions',
    'fresh agy-agent-worktree terminal must normalize unset permissionMode to bypassPermissions',
  )

  workspaceStore.updateTerminalPermissionMode(first.id, 'plan')
  assert.equal(
    normalizePermissionMode(workspaceStore.getState().terminals.find(t => t.id === first.id)?.permissionMode),
    'plan',
    'saved plan mode on agy-agent must survive normalizePermissionMode verbatim',
  )
  workspaceStore.updateTerminalPermissionMode(second.id, 'default')
  assert.equal(
    normalizePermissionMode(workspaceStore.getState().terminals.find(t => t.id === second.id)?.permissionMode),
    'default',
    'saved default mode on agy-agent-worktree must survive normalizePermissionMode verbatim',
  )

  // Workspace restore preserves saved agy permission modes while keeping unset tabs undefined
  const applySerializedData = (workspaceStore as unknown as {
    applySerializedData(data: string): void
  }).applySerializedData.bind(workspaceStore)
  applySerializedData(JSON.stringify({
    workspaces: [{ id: 'ws-agy', name: 'Agy', folderPath: '/agy', createdAt: 1 }],
    activeWorkspaceId: 'ws-agy',
    activeTerminalId: 'agy-fresh',
    terminals: [
      { id: 'agy-fresh', workspaceId: 'ws-agy', type: 'terminal', agentPreset: 'agy-agent', title: 'Fresh', cwd: '/agy' },
      { id: 'agy-plan', workspaceId: 'ws-agy', type: 'terminal', agentPreset: 'agy-agent', title: 'Plan', cwd: '/agy', permissionMode: 'plan' },
      { id: 'agy-wt-default', workspaceId: 'ws-agy', type: 'terminal', agentPreset: 'agy-agent-worktree', title: 'WT', cwd: '/agy', permissionMode: 'default' },
    ],
  }))
  const findTerm = (id: string) => workspaceStore.getState().terminals.find(t => t.id === id)
  assert.equal(findTerm('agy-fresh')?.permissionMode, undefined)
  assert.equal(normalizePermissionMode(findTerm('agy-fresh')?.permissionMode), 'bypassPermissions')
  assert.equal(normalizePermissionMode(findTerm('agy-plan')?.permissionMode), 'plan')
  assert.equal(normalizePermissionMode(findTerm('agy-wt-default')?.permissionMode), 'default')

  // AgyAgentPanel uses normalizePermissionMode (not || 'default') and gates cycle on allowBypassPermissions
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const agyPanelSrc = readFileSync(resolve(repoRoot, 'renderer/src/components/AgyAgentPanel.tsx'), 'utf8')
  const agyHandlerSrc = readFileSync(resolve(repoRoot, 'node-sidecar/src/handlers/agy.mjs'), 'utf8')
  const agyAcpSrc = readFileSync(resolve(repoRoot, 'node-sidecar/src/runtimes/agy-acp.mjs'), 'utf8')

  assert.match(
    agyPanelSrc,
    /import\s+\{[^}]*\bnormalizePermissionMode\b[^}]*\}\s+from\s+'\.\.\/utils\/permission-modes'/,
    'AgyAgentPanel.tsx must import normalizePermissionMode from ../utils/permission-modes',
  )
  assert.match(
    agyPanelSrc,
    /useState<string>\(\(\)\s*=>\s*\{[\s\S]*?return\s+normalizePermissionMode\(tState\?\.permissionMode\)/,
    'AgyAgentPanel.tsx must initialize permissionMode via normalizePermissionMode(tState?.permissionMode)',
  )
  assert.equal(
    agyPanelSrc.includes("tState?.permissionMode || 'default'"),
    false,
    "AgyAgentPanel.tsx must not fall back to 'default' when permissionMode is unset",
  )
  assert.match(
    agyPanelSrc,
    /const allowBypass = settingsStore\.getSettings\(\)\.allowBypassPermissions[\s\S]*?filter\(m => m !== 'bypassPermissions' && m !== 'bypassPlan'\)/,
    'AgyAgentPanel.tsx cycle handler must respect settingsStore.getSettings().allowBypassPermissions',
  )

  // Verify cycle stepping when allowBypassPermissions is false vs true
  const cycleNext = (current: string, allowBypass: boolean) => {
    const availableModes = allowBypass
      ? PERMISSION_MODES
      : PERMISSION_MODES.filter(m => m !== 'bypassPermissions' && m !== 'bypassPlan')
    const idx = availableModes.indexOf(current as typeof PERMISSION_MODES[number])
    return availableModes[(idx + 1) % availableModes.length]
  }
  assert.equal(cycleNext('bypassPermissions', false), 'default', 'cycling from bypassPermissions when allowBypass=false must land on default')
  const visitedNoBypass: string[] = []
  let cur = 'bypassPermissions'
  for (let i = 0; i < 6; i++) {
    cur = cycleNext(cur, false)
    visitedNoBypass.push(cur)
  }
  assert.deepEqual(visitedNoBypass, ['default', 'auto', 'acceptEdits', 'dontAsk', 'plan', 'default'])
  assert.equal(visitedNoBypass.includes('bypassPermissions'), false)
  assert.equal(visitedNoBypass.includes('bypassPlan'), false)
  assert.equal(cycleNext('bypassPermissions', true), 'bypassPlan')
  assert.equal(cycleNext('bypassPlan', true), 'plan')
  assert.equal(cycleNext('plan', true), 'default')

  // Guard: never pass --dangerously-skip-permissions to agy CLI
  for (const [label, src] of [
    ['AgyAgentPanel.tsx', agyPanelSrc],
    ['agy.mjs', agyHandlerSrc],
    ['agy-acp.mjs', agyAcpSrc],
  ]) {
    assert.equal(
      src.includes('--dangerously-skip-permissions'),
      false,
      `${label} must never pass --dangerously-skip-permissions`,
    )
  }

  console.log('Agy agent defaults: passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
