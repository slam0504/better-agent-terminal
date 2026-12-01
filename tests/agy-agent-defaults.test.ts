import * as assert from 'node:assert/strict'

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

  console.log('Agy agent defaults: passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
