import * as assert from 'node:assert/strict'

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
type TauriEventHandler = (event: { event: string; id: number; payload: unknown }) => void

let loadedWorkspacePayload = ''
const savedPayloads: string[] = []
let nextCallbackId = 1
const callbacks = new Map<number, TauriEventHandler>()
const eventListeners = new Map<string, Map<number, number>>()

function emitTauriEvent(event: string, payload: unknown): void {
  const listeners = eventListeners.get(event)
  if (!listeners) return
  for (const [eventId, callbackId] of listeners.entries()) {
    const handler = callbacks.get(callbackId)
    handler?.({ event, id: eventId, payload })
  }
}

;(globalThis as { window?: unknown }).window = {
  __TAURI_INTERNALS__: {
    transformCallback: (callback: TauriEventHandler) => {
      const id = nextCallbackId++
      callbacks.set(id, callback)
      return id
    },
    invoke: (async <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'workspace_load') return loadedWorkspacePayload as T
      if (cmd === 'workspace_save') {
        savedPayloads.push(args?.data as string)
        return true as T
      }
      if (cmd === 'app_set_dock_badge') return undefined as T
      if (cmd === 'plugin:event|listen') {
        const event = args?.event as string
        const handlerId = args?.handler as number
        const eventId = nextCallbackId++
        let map = eventListeners.get(event)
        if (!map) {
          map = new Map()
          eventListeners.set(event, map)
        }
        map.set(eventId, handlerId)
        return eventId as T
      }
      if (cmd === 'plugin:event|unlisten') {
        const event = args?.event as string
        const eventId = args?.eventId as number
        eventListeners.get(event)?.delete(eventId)
        return undefined as T
      }
      throw new Error(`unexpected invoke: ${cmd}`)
    }) satisfies TauriInvoke,
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: {
    unregisterListener: (_event: string, _eventId: number) => {},
  },
  batAppAPI: {
    debug: { isDebugMode: false },
  },
  location: { search: '' },
}

async function main() {
  const { workspaceStore } = await import('../renderer/src/stores/workspace-store.ts')
  const {
    isSdkPanelKind,
    resolvePanelKind,
    shouldSkipPtyCreation,
  } = await import('../renderer/src/utils/agent-panel-kind.ts')

  const saveInternals = workspaceStore as unknown as {
    _savePromise: Promise<void>
    _savePending: boolean
  }

  const drainSaves = async () => {
    for (;;) {
      const current = saveInternals._savePromise
      await current
      if (saveInternals._savePromise === current && saveInternals._savePending === false) return
    }
  }

  const waitForReloadListener = async () => {
    for (let i = 0; i < 20; i++) {
      if ((eventListeners.get('workspace:reload')?.size ?? 0) > 0) return
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('workspace:reload listener was not registered')
  }

  const remoteProfileId = 'remote-host-profile-1'
  const remoteOrigin = '127.0.0.1:9876'
  workspaceStore.setViewedRemoteProfileId(remoteProfileId)
  workspaceStore.setViewedRemoteOrigin(remoteOrigin)
  const unlistenReload = workspaceStore.listenForReload()
  await waitForReloadListener()

  try {
    // 1. Simulate Host workspace_load returning agy-agent, agy-agent-worktree,
    //    control presets (terminal, claude-code, codex-agent), and an unknown preset.
    loadedWorkspacePayload = JSON.stringify({
      workspaces: [
        { id: 'ws-remote-1', name: 'RemoteRepo', folderPath: '/remote/repo', createdAt: 1, focusedTerminalId: 'agy-1' },
      ],
      activeWorkspaceId: 'ws-remote-1',
      activeTerminalId: 'agy-1',
      terminals: [
        {
          id: 'agy-1',
          workspaceId: 'ws-remote-1',
          type: 'terminal',
          agentPreset: 'agy-agent',
          title: 'Antigravity',
          cwd: '/remote/repo',
          sdkSessionId: 'agy-sess-1',
        },
        {
          id: 'agy-wt-1',
          workspaceId: 'ws-remote-1',
          type: 'terminal',
          agentPreset: 'agy-agent-worktree',
          title: 'Antigravity (Worktree)',
          cwd: '/remote/repo/.bat-worktrees/agy',
          worktreePath: '/remote/repo/.bat-worktrees/agy',
          worktreeBranch: 'bat/agy',
          sdkSessionId: 'agy-wt-sess-1',
        },
        {
          id: 'claude-1',
          workspaceId: 'ws-remote-1',
          type: 'terminal',
          agentPreset: 'claude-code',
          title: 'Claude Agent',
          cwd: '/remote/repo',
          sdkSessionId: 'claude-sess-1',
        },
        {
          id: 'codex-1',
          workspaceId: 'ws-remote-1',
          type: 'terminal',
          agentPreset: 'codex-agent',
          title: 'Codex Agent',
          cwd: '/remote/repo',
          sdkSessionId: 'codex-sess-1',
        },
        {
          id: 'term-1',
          workspaceId: 'ws-remote-1',
          type: 'terminal',
          title: 'Plain Terminal',
          cwd: '/remote/repo',
        },
        {
          id: 'future-1',
          workspaceId: 'ws-remote-1',
          type: 'terminal',
          agentPreset: 'future-agy-agent',
          title: 'Future Agy Agent',
          cwd: '/remote/repo',
          sdkSessionId: 'future-sess-1',
        },
      ],
    })

    // 2. Load via workspaceStore in remote mode.
    await workspaceStore.load()

    const state = workspaceStore.getState()
    const getTerminal = (id: string) => {
      const found = state.terminals.find(t => t.id === id)
      assert.ok(found, `terminal ${id} should exist in store`)
      return found
    }

    // 3. Verify real resolvePanelKind + shouldSkipPtyCreation behavior.
    const agyTab = getTerminal('agy-1')
    assert.equal(agyTab.agentPreset, 'agy-agent')
    assert.equal(agyTab.unsupportedAgentPreset, undefined)
    assert.equal(resolvePanelKind(agyTab), 'agy', 'agy-agent must resolve to agy panel kind, not terminal')
    assert.equal(shouldSkipPtyCreation(agyTab), true, 'agy-agent must skip generic PTY creation')
    assert.equal(isSdkPanelKind(resolvePanelKind(agyTab)), true)

    const agyWorktreeTab = getTerminal('agy-wt-1')
    assert.equal(agyWorktreeTab.agentPreset, 'agy-agent-worktree')
    assert.equal(agyWorktreeTab.unsupportedAgentPreset, undefined)
    assert.equal(resolvePanelKind(agyWorktreeTab), 'agy', 'agy-agent-worktree must resolve to agy panel kind, not terminal')
    assert.equal(shouldSkipPtyCreation(agyWorktreeTab), true, 'agy-agent-worktree must skip generic PTY creation')
    assert.equal(isSdkPanelKind(resolvePanelKind(agyWorktreeTab)), true)

    const claudeTab = getTerminal('claude-1')
    assert.equal(resolvePanelKind(claudeTab), 'claude-sdk')
    assert.equal(shouldSkipPtyCreation(claudeTab), true)

    const codexTab = getTerminal('codex-1')
    assert.equal(resolvePanelKind(codexTab), 'codex')
    assert.equal(shouldSkipPtyCreation(codexTab), true)

    const plainTerminalTab = getTerminal('term-1')
    assert.equal(plainTerminalTab.agentPreset, undefined)
    assert.equal(resolvePanelKind(plainTerminalTab), 'terminal')
    assert.equal(shouldSkipPtyCreation(plainTerminalTab), false)

    // 5a. Unknown preset behavior on initial load.
    const futureTab = getTerminal('future-1')
    assert.equal(futureTab.agentPreset, undefined, 'unknown preset must leave agentPreset undefined')
    assert.equal(futureTab.unsupportedAgentPreset, 'future-agy-agent', 'unknown preset must be stored in unsupportedAgentPreset')
    assert.equal(resolvePanelKind(futureTab), 'unsupported', 'unknown preset must resolve to unsupported panel kind, not terminal')
    assert.equal(shouldSkipPtyCreation(futureTab), true, 'unknown preset must not create a generic PTY')

    // 4 & 5b. Trigger workspace_save and verify payload preserves agy-agent, agy-agent-worktree, and unknown preset.
    const savesBeforeFirstSave = savedPayloads.length
    workspaceStore.renameTerminal('agy-1', 'Remote Agy Tab')
    await workspaceStore.save()
    await drainSaves()
    assert.equal(savedPayloads.length, savesBeforeFirstSave + 1, 'store mutation + save() must emit workspace_save')

    const firstSaved = JSON.parse(savedPayloads[savesBeforeFirstSave]) as {
      terminals: Array<{ id: string; agentPreset?: string; unsupportedAgentPreset?: string; alias?: string }>
    }
    const firstSavedById = (id: string) => {
      const found = firstSaved.terminals.find(t => t.id === id)
      assert.ok(found, `saved terminal ${id} should exist in workspace_save payload`)
      return found
    }

    assert.equal(firstSavedById('agy-1').agentPreset, 'agy-agent')
    assert.equal(firstSavedById('agy-1').alias, 'Remote Agy Tab')
    assert.equal(firstSavedById('agy-wt-1').agentPreset, 'agy-agent-worktree')
    assert.equal(firstSavedById('claude-1').agentPreset, 'claude-code')
    assert.equal(firstSavedById('codex-1').agentPreset, 'codex-agent')
    assert.equal(firstSavedById('term-1').agentPreset, undefined)
    assert.equal(firstSavedById('future-1').agentPreset, 'future-agy-agent', 'unknown preset must round-trip back to agentPreset')
    assert.equal('unsupportedAgentPreset' in firstSavedById('future-1'), false)

    // 6. Remote reload flow via workspace:reload event (matching profileId & remoteOrigin).
    const reloadPayload = JSON.stringify({
      workspaces: [
        { id: 'ws-remote-1', name: 'RemoteRepo', folderPath: '/remote/repo', createdAt: 1, focusedTerminalId: 'codex-1' },
      ],
      activeWorkspaceId: 'ws-remote-1',
      activeTerminalId: 'codex-1',
      terminals: [
        { id: 'agy-1', workspaceId: 'ws-remote-1', type: 'terminal', agentPreset: 'agy-agent', title: 'Antigravity', cwd: '/remote/repo', sdkSessionId: 'agy-sess-1' },
        { id: 'agy-wt-1', workspaceId: 'ws-remote-1', type: 'terminal', agentPreset: 'agy-agent-worktree', title: 'Antigravity (Worktree)', cwd: '/remote/repo/.bat-worktrees/agy', worktreePath: '/remote/repo/.bat-worktrees/agy', worktreeBranch: 'bat/agy' },
        { id: 'claude-1', workspaceId: 'ws-remote-1', type: 'terminal', agentPreset: 'claude-code', title: 'Claude Agent', cwd: '/remote/repo' },
        { id: 'codex-1', workspaceId: 'ws-remote-1', type: 'terminal', agentPreset: 'codex-agent', title: 'Codex Agent', cwd: '/remote/repo' },
        { id: 'term-1', workspaceId: 'ws-remote-1', type: 'terminal', title: 'Plain Terminal', cwd: '/remote/repo' },
        { id: 'future-2', workspaceId: 'ws-remote-1', type: 'terminal', agentPreset: 'future-agy-agent-v2', title: 'Future Agy V2', cwd: '/remote/repo' },
      ],
    })

    // Mismatched origin must be ignored in remote mode.
    emitTauriEvent('workspace:reload', {
      remoteOrigin: '10.0.0.2:9876',
      profileId: remoteProfileId,
      data: JSON.stringify({ workspaces: [], activeWorkspaceId: null, activeTerminalId: null, terminals: [] }),
    })
    assert.equal(workspaceStore.getState().terminals.length, 6, 'mismatched remoteOrigin reload must be ignored')

    // Matching remote reload applies updated workspace while preserving local active selection.
    emitTauriEvent('workspace:reload', {
      remoteOrigin,
      profileId: remoteProfileId,
      data: reloadPayload,
    })

    const reloadedState = workspaceStore.getState()
    assert.equal(reloadedState.focusedTerminalId, 'agy-1', 'remote reload should preserve existing active focus when terminal remains')

    const reloadedAgy = reloadedState.terminals.find(t => t.id === 'agy-1')!
    const reloadedAgyWt = reloadedState.terminals.find(t => t.id === 'agy-wt-1')!
    const reloadedFuture = reloadedState.terminals.find(t => t.id === 'future-2')!

    assert.equal(reloadedAgy.agentPreset, 'agy-agent')
    assert.equal(resolvePanelKind(reloadedAgy), 'agy')
    assert.equal(shouldSkipPtyCreation(reloadedAgy), true)

    assert.equal(reloadedAgyWt.agentPreset, 'agy-agent-worktree')
    assert.equal(resolvePanelKind(reloadedAgyWt), 'agy')
    assert.equal(shouldSkipPtyCreation(reloadedAgyWt), true)

    assert.equal(reloadedFuture.agentPreset, undefined)
    assert.equal(reloadedFuture.unsupportedAgentPreset, 'future-agy-agent-v2')
    assert.equal(resolvePanelKind(reloadedFuture), 'unsupported')
    assert.equal(shouldSkipPtyCreation(reloadedFuture), true)

    // Save after remote reload and verify agy presets + unknown preset remain intact.
    const savesBeforeSecondSave = savedPayloads.length
    workspaceStore.setFocusedTerminal('agy-wt-1')
    await workspaceStore.save()
    await drainSaves()
    assert.equal(savedPayloads.length, savesBeforeSecondSave + 1, 'post-reload mutation + save() must emit workspace_save')

    const secondSaved = JSON.parse(savedPayloads[savesBeforeSecondSave]) as {
      terminals: Array<{ id: string; agentPreset?: string }>
    }
    assert.equal(secondSaved.terminals.find(t => t.id === 'agy-1')?.agentPreset, 'agy-agent')
    assert.equal(secondSaved.terminals.find(t => t.id === 'agy-wt-1')?.agentPreset, 'agy-agent-worktree')
    assert.equal(secondSaved.terminals.find(t => t.id === 'claude-1')?.agentPreset, 'claude-code')
    assert.equal(secondSaved.terminals.find(t => t.id === 'codex-1')?.agentPreset, 'codex-agent')
    assert.equal(secondSaved.terminals.find(t => t.id === 'term-1')?.agentPreset, undefined)
    assert.equal(secondSaved.terminals.find(t => t.id === 'future-2')?.agentPreset, 'future-agy-agent-v2')

    // Re-attach / preserveActiveSelection load() path.
    loadedWorkspacePayload = reloadPayload
    await workspaceStore.load({ preserveActiveSelection: true })
    const reattachedState = workspaceStore.getState()
    assert.equal(reattachedState.focusedTerminalId, 'agy-wt-1')
    assert.equal(resolvePanelKind(reattachedState.terminals.find(t => t.id === 'agy-1')!), 'agy')
    assert.equal(resolvePanelKind(reattachedState.terminals.find(t => t.id === 'agy-wt-1')!), 'agy')
    assert.equal(resolvePanelKind(reattachedState.terminals.find(t => t.id === 'future-2')!), 'unsupported')

    console.log('remote agy tab regression: passed')
  } finally {
    unlistenReload()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
