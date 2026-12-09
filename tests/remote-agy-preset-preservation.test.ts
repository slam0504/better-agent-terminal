import * as assert from 'node:assert/strict'

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

let loadedWorkspacePayload = ''
const savedPayloads: string[] = []

;(globalThis as { window?: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: (async <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'workspace_load') return loadedWorkspacePayload as T
      if (cmd === 'workspace_save') {
        savedPayloads.push(args?.data as string)
        return true as T
      }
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
  const { workspaceStore } = await import('../renderer/src/stores/workspace-store.ts')

  const saveInternals = workspaceStore as unknown as {
    _savePromise: Promise<void>
    _savePending: boolean
    applySerializedData(data: string, options?: { preserveActiveSelection?: boolean }): void
    serializeData(): string
  }

  const drainSaves = async () => {
    for (;;) {
      const current = saveInternals._savePromise
      await current
      if (saveInternals._savePromise === current && saveInternals._savePending === false) return
    }
  }

  // 1. Initial load -> save round-trip covering known presets, unknown preset,
  //    empty/whitespace presets, 'none', and hidden debug preset.
  loadedWorkspacePayload = JSON.stringify({
    workspaces: [
      { id: 'ws-1', name: 'Repo', folderPath: '/repo', createdAt: 1, focusedTerminalId: 'agy-1' },
    ],
    activeWorkspaceId: 'ws-1',
    activeTerminalId: 'agy-1',
    terminals: [
      { id: 'agy-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'agy-agent', title: 'Antigravity', cwd: '/repo', sdkSessionId: 'agy-sess-1' },
      { id: 'agy-wt-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'agy-agent-worktree', title: 'Antigravity (Worktree)', cwd: '/repo/.bat-worktrees/agy', worktreePath: '/repo/.bat-worktrees/agy', worktreeBranch: 'bat/agy' },
      { id: 'claude-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'claude-code', title: 'Claude Agent', cwd: '/repo' },
      { id: 'codex-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'codex-agent', title: 'Codex Agent', cwd: '/repo' },
      { id: 'none-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'none', title: 'Shell', cwd: '/repo' },
      { id: 'plain-1', workspaceId: 'ws-1', type: 'terminal', title: 'Plain Terminal', cwd: '/repo' },
      { id: 'empty-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: '', title: 'Empty Preset', cwd: '/repo' },
      { id: 'ws-preset-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: '   ', title: 'Whitespace Preset', cwd: '/repo' },
      { id: 'future-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'future-agent', title: 'Future Agent', cwd: '/repo', sdkSessionId: 'future-sess-1' },
      { id: 'debug-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'claude-channel', title: 'Claude Channel Agent', cwd: '/repo' },
    ],
  })

  await workspaceStore.load()

  const state = workspaceStore.getState()
  const byId = (id: string) => {
    const found = state.terminals.find(t => t.id === id)
    assert.ok(found, `terminal ${id} should exist after load`)
    return found
  }

  assert.equal(byId('agy-1').agentPreset, 'agy-agent')
  assert.equal(byId('agy-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('agy-wt-1').agentPreset, 'agy-agent-worktree')
  assert.equal(byId('agy-wt-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('claude-1').agentPreset, 'claude-code')
  assert.equal(byId('claude-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('codex-1').agentPreset, 'codex-agent')
  assert.equal(byId('codex-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('none-1').agentPreset, 'none')
  assert.equal(byId('none-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('plain-1').agentPreset, undefined)
  assert.equal(byId('plain-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('empty-1').agentPreset, undefined)
  assert.equal(byId('empty-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('ws-preset-1').agentPreset, undefined)
  assert.equal(byId('ws-preset-1').unsupportedAgentPreset, undefined)

  assert.equal(byId('future-1').agentPreset, undefined, 'unknown preset must leave agentPreset undefined')
  assert.equal(byId('future-1').unsupportedAgentPreset, 'future-agent', 'unknown preset must be preserved in unsupportedAgentPreset')
  assert.equal(byId('future-1').title, 'Future Agent', 'unknown preset must keep its persisted title')

  assert.equal(byId('debug-1').agentPreset, undefined, 'hidden debug preset must degrade when debug mode is false')
  assert.equal(byId('debug-1').unsupportedAgentPreset, undefined, 'hidden debug preset must NOT populate unsupportedAgentPreset')
  assert.equal(byId('debug-1').title, 'Terminal', 'hidden debug preset title must degrade to Terminal')

  // Trigger a real save via a store mutation (renameTerminal) and verify the
  // serialized workspace_save payload preserves known and unknown presets alike.
  const savesBefore = savedPayloads.length
  workspaceStore.renameTerminal('future-1', 'My Future Tab')
  await drainSaves()
  assert.equal(savedPayloads.length, savesBefore + 1, 'renameTerminal must trigger workspace_save')

  const savedAfterLoad = JSON.parse(savedPayloads[savesBefore]) as {
    terminals: Array<{ id: string; agentPreset?: string; unsupportedAgentPreset?: string; alias?: string }>
  }
  const savedById = (id: string) => {
    const found = savedAfterLoad.terminals.find(t => t.id === id)
    assert.ok(found, `saved terminal ${id} should exist`)
    return found
  }

  assert.equal(savedById('agy-1').agentPreset, 'agy-agent')
  assert.equal(savedById('agy-wt-1').agentPreset, 'agy-agent-worktree')
  assert.equal(savedById('claude-1').agentPreset, 'claude-code')
  assert.equal(savedById('codex-1').agentPreset, 'codex-agent')
  assert.equal(savedById('none-1').agentPreset, 'none')
  assert.equal(savedById('plain-1').agentPreset, undefined)
  assert.equal(savedById('empty-1').agentPreset, undefined)
  assert.equal(savedById('ws-preset-1').agentPreset, undefined)
  assert.equal(savedById('future-1').agentPreset, 'future-agent', 'unknown preset must round-trip back to agentPreset on save')
  assert.equal(savedById('future-1').alias, 'My Future Tab')
  assert.equal('unsupportedAgentPreset' in savedById('future-1'), false, 'unsupportedAgentPreset is client-internal and must not be serialized')
  assert.equal(savedById('debug-1').agentPreset, undefined, 'hidden debug preset must NOT be written back on save')

  // 2. workspace:reload (applySerializedData with preserveActiveSelection)
  const reloadPayload = JSON.stringify({
    workspaces: [
      { id: 'ws-1', name: 'Repo', folderPath: '/repo', createdAt: 1, focusedTerminalId: 'claude-1' },
    ],
    activeWorkspaceId: 'ws-1',
    activeTerminalId: 'claude-1',
    terminals: [
      { id: 'agy-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'agy-agent', title: 'Antigravity', cwd: '/repo' },
      { id: 'agy-wt-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'agy-agent-worktree', title: 'Antigravity (Worktree)', cwd: '/repo/.bat-worktrees/agy' },
      { id: 'claude-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'claude-code', title: 'Claude Agent', cwd: '/repo' },
      { id: 'future-2', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'future-agent-v2', title: 'Future V2', cwd: '/repo' },
      { id: 'debug-2', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'claude-channel', title: 'Claude Channel Agent', cwd: '/repo' },
    ],
  })

  saveInternals.applySerializedData(reloadPayload, { preserveActiveSelection: true })

  const reloadedState = workspaceStore.getState()
  assert.equal(reloadedState.focusedTerminalId, 'agy-1', 'preserveActiveSelection should keep current focus when terminal still exists')

  const reloadedAgy = reloadedState.terminals.find(t => t.id === 'agy-1')!
  const reloadedAgyWt = reloadedState.terminals.find(t => t.id === 'agy-wt-1')!
  const reloadedFuture = reloadedState.terminals.find(t => t.id === 'future-2')!
  const reloadedDebug = reloadedState.terminals.find(t => t.id === 'debug-2')!

  assert.equal(reloadedAgy.agentPreset, 'agy-agent')
  assert.equal(reloadedAgy.unsupportedAgentPreset, undefined)
  assert.equal(reloadedAgyWt.agentPreset, 'agy-agent-worktree')
  assert.equal(reloadedAgyWt.unsupportedAgentPreset, undefined)
  assert.equal(reloadedFuture.agentPreset, undefined)
  assert.equal(reloadedFuture.unsupportedAgentPreset, 'future-agent-v2')
  assert.equal(reloadedDebug.agentPreset, undefined)
  assert.equal(reloadedDebug.unsupportedAgentPreset, undefined)

  const serializedReload = JSON.parse(saveInternals.serializeData()) as {
    terminals: Array<{ id: string; agentPreset?: string }>
  }
  assert.equal(serializedReload.terminals.find(t => t.id === 'agy-1')?.agentPreset, 'agy-agent')
  assert.equal(serializedReload.terminals.find(t => t.id === 'agy-wt-1')?.agentPreset, 'agy-agent-worktree')
  assert.equal(serializedReload.terminals.find(t => t.id === 'future-2')?.agentPreset, 'future-agent-v2')
  assert.equal(serializedReload.terminals.find(t => t.id === 'debug-2')?.agentPreset, undefined)

  console.log('remote agy preset preservation: passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
