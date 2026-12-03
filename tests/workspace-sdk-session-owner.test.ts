import * as assert from 'node:assert/strict'

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

// Every workspace_save payload, so the repair case can assert that the repair
// itself triggers exactly one save and what that save wrote.
const savedPayloads: string[] = []

;(globalThis as { window?: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: (async <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'workspace_save') {
        savedPayloads.push(args?.data as string)
        return true as T
      }
      if (cmd === 'app_set_dock_badge') return undefined as T
      throw new Error(`unexpected invoke: ${cmd}`)
    }) satisfies TauriInvoke,
  },
  batAppAPI: {
    debug: { isDebugMode: true },
  },
  location: { search: '?BAT_DEBUG=1' },
}

async function main() {
  const { sdkSessionRuntimeFamily, workspaceStore } = await import('../renderer/src/stores/workspace-store.ts')

  assert.equal(sdkSessionRuntimeFamily('claude-code'), 'claude')
  assert.equal(sdkSessionRuntimeFamily('claude-code-v2'), 'claude')
  assert.equal(sdkSessionRuntimeFamily('claude-code-worktree'), 'claude')
  assert.equal(sdkSessionRuntimeFamily('codex-agent'), 'codex')
  assert.equal(sdkSessionRuntimeFamily('codex-agent-worktree'), 'codex')
  assert.equal(sdkSessionRuntimeFamily('agy-agent'), 'agy')
  assert.equal(sdkSessionRuntimeFamily('agy-agent-worktree'), 'agy')
  assert.equal(sdkSessionRuntimeFamily('agy-cli'), null)
  assert.equal(sdkSessionRuntimeFamily('claude-channel'), null)

  ;(workspaceStore as unknown as {
    applySerializedData(data: string): void
  }).applySerializedData(JSON.stringify({
    workspaces: [
      { id: 'ws-a', name: 'A', folderPath: '/a', createdAt: 1, focusedTerminalId: 'claude-2', lastSdkSessionId: 'shared' },
    ],
    activeWorkspaceId: 'ws-a',
    activeTerminalId: 'claude-2',
    terminals: [
      { id: 'claude-1', workspaceId: 'ws-a', type: 'terminal', agentPreset: 'claude-code', title: 'Claude 1', cwd: '/a', sdkSessionId: 'shared' },
      { id: 'claude-2', workspaceId: 'ws-a', type: 'terminal', agentPreset: 'claude-code-worktree', title: 'Claude 2', cwd: '/a/.bat-worktrees/shared', sdkSessionId: 'shared', claudeCliSessionId: 'cli-shared', worktreePath: '/a/.bat-worktrees/shared', worktreeBranch: 'bat/shared', historyKey: 'shared-history' },
      { id: 'codex-1', workspaceId: 'ws-a', type: 'terminal', agentPreset: 'codex-agent', title: 'Codex 1', cwd: '/a', sdkSessionId: 'shared' },
      { id: 'agy-1', workspaceId: 'ws-a', type: 'terminal', agentPreset: 'agy-agent', title: 'Antigravity', cwd: '/a', sdkSessionId: 'shared' },
      { id: 'agy-2', workspaceId: 'ws-a', type: 'terminal', agentPreset: 'agy-agent-worktree', title: 'Antigravity (Worktree)', cwd: '/a/.bat-worktrees/agy', sdkSessionId: 'shared', worktreePath: '/a/.bat-worktrees/agy', worktreeBranch: 'bat/agy' },
    ],
  }))

  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'claude-code-worktree', 'claude-2')?.id,
    'claude-1',
    'Claude SDK presets should block the same sdk session across Claude terminals',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'codex-agent-worktree', 'codex-2')?.id,
    'codex-1',
    'Codex SDK presets should block the same sdk session across Codex terminals',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'agy-agent-worktree', 'agy-2')?.id,
    'agy-1',
    'Agy SDK presets should block the same sdk session across Agy terminals',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'agy-agent', 'agy-1')?.id,
    'agy-2',
    'another Agy owner should still be found when excluding the first Agy owner',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'agy-cli', 'new-agy-cli'),
    undefined,
    'agy-cli (PTY) should not participate in sdk session ownership',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'codex-agent', 'codex-1'),
    undefined,
    'the current terminal should not block itself',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'claude-code', 'claude-1')?.id,
    'claude-2',
    'another Claude owner should still be found when excluding the first owner',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('shared', 'claude-channel', 'new-channel'),
    undefined,
    'non-SDK runtime families should not participate in sdk session ownership',
  )

  workspaceStore.applyTerminalSessionMeta('agy-1', {
    sdkSessionId: 'agy-thread', codexSandboxMode: 'read-only', effort: 'xhigh',
  })
  const agyAdopted = workspaceStore.getState().terminals.find(t => t.id === 'agy-1')!
  assert.equal(agyAdopted.sdkSessionId, 'agy-thread')
  assert.equal(agyAdopted.agentParams?.effortLevel, 'xhigh', 'Agy terminal must adopt valid Agy effort')
  assert.equal(agyAdopted.agentParams?.sandboxMode, undefined, 'Agy terminal must not adopt Codex sandboxMode')
  assert.equal(
    workspaceStore.findSdkSessionOwner('agy-thread', 'claude-code', 'claude-1'),
    undefined,
    'Agy sdkSessionId must not collide with Claude terminals',
  )
  assert.equal(
    workspaceStore.findSdkSessionOwner('agy-thread', 'codex-agent', 'codex-1'),
    undefined,
    'Agy sdkSessionId must not collide with Codex terminals',
  )
  const agyStateBeforeInvalid = workspaceStore.getState()
  workspaceStore.applyTerminalSessionMeta('agy-1', { effort: 'max' })
  assert.equal(workspaceStore.getState(), agyStateBeforeInvalid, 'non-Agy effort (max) must not overwrite Agy effortLevel')

  workspaceStore.applyTerminalSessionMeta('codex-1', {
    sdkSessionId: 'phone-thread', codexSandboxMode: 'read-only', codexApprovalPolicy: 'untrusted', effort: 'xhigh',
  })
  const adoptedState = workspaceStore.getState()
  const adopted = adoptedState.terminals.find(t => t.id === 'codex-1')!
  assert.equal(adopted.sdkSessionId, 'phone-thread')
  assert.equal(adopted.agentParams?.sandboxMode, 'read-only')
  assert.equal(adopted.agentParams?.approvalPolicy, 'untrusted')
  assert.equal(adopted.agentParams?.effortLevel, 'xhigh', 'late attachment must adopt host effort, overriding the client default')
  workspaceStore.applyTerminalSessionMeta('codex-1', {
    sdkSessionId: 'phone-thread', codexSandboxMode: 'read-only', codexApprovalPolicy: 'untrusted', effort: 'xhigh',
  })
  assert.equal(workspaceStore.getState(), adoptedState, 'duplicate host status must not resave the workspace')
  workspaceStore.applyTerminalSessionMeta('codex-1', {})
  assert.equal(workspaceStore.getState(), adoptedState, 'partial status must preserve identity and permissions')
  workspaceStore.applyTerminalSessionMeta('codex-1', { effort: 'unsupported' })
  assert.equal(workspaceStore.getState(), adoptedState, 'invalid host effort must preserve the last confirmed selection')
  workspaceStore.applyTerminalSessionMeta('claude-1', { effort: 'xhigh' })
  assert.equal(workspaceStore.getState(), adoptedState, 'Claude effort must not acquire Codex agent parameters')
  workspaceStore.applyTerminalSessionMeta('codex-1', { sdkSessionId: null })
  assert.equal(workspaceStore.getState().terminals.find(t => t.id === 'codex-1')?.sdkSessionId, undefined)
  assert.equal(workspaceStore.getState().terminals.find(t => t.id === 'codex-1')?.agentParams?.effortLevel, 'xhigh')

  // save() coalesces: while a save is queued (_savePending) a new save() call
  // returns immediately and the queued one serializes the latest state when it
  // runs. Earlier steps in this test leave such saves behind, so counting
  // workspace_save calls would not prove that repair itself saves. We therefore
  // drain every in-flight save before and after repair. This depends on the
  // private fields _savePromise/_savePending; update it if save() is refactored.
  const saveInternals = workspaceStore as unknown as { _savePromise: Promise<void>; _savePending: boolean }
  const drainSaves = async () => {
    for (;;) {
      const current = saveInternals._savePromise
      await current
      if (saveInternals._savePromise === current && saveInternals._savePending === false) return
    }
  }
  await drainSaves()
  const savesBeforeRepair = savedPayloads.length
  const stateBeforeRepair = workspaceStore.getState()
  const terminalCountBeforeRepair = stateBeforeRepair.terminals.length

  const replacementId = workspaceStore.repairTerminalIdentityCollision('claude-2')
  assert.ok(replacementId && replacementId !== 'claude-2')
  const repairedState = workspaceStore.getState()
  const repaired = repairedState.terminals.find(t => t.id === replacementId)
  assert.ok(repaired)
  assert.equal(repaired.sdkSessionId, undefined)
  assert.equal(repaired.claudeCliSessionId, undefined)
  assert.equal(repaired.worktreePath, undefined)
  assert.equal(repaired.worktreeBranch, undefined)
  assert.equal(repaired.cwd, '/a')
  assert.notEqual(repaired.historyKey, 'shared-history')
  assert.equal(repairedState.focusedTerminalId, replacementId)
  assert.equal(repairedState.activeTerminalId, replacementId)
  assert.equal(repairedState.workspaces[0].focusedTerminalId, replacementId)
  assert.equal(repairedState.workspaces[0].lastSdkSessionId, undefined)
  assert.ok(repairedState.terminals.some(t => t.id === 'claude-1'), 'the original owner must remain unchanged')
  assert.equal(repairedState.terminals.some(t => t.id === 'claude-2'), false, 'the old terminal ID must be gone')
  assert.equal(repairedState.terminals.length, terminalCountBeforeRepair, 'repair must replace, not add or drop, a terminal')
  for (const before of stateBeforeRepair.terminals) {
    if (before.id === 'claude-2') continue
    assert.equal(
      repairedState.terminals.find(t => t.id === before.id),
      before,
      `terminal ${before.id} must be the same object after repair`,
    )
  }

  await drainSaves()
  assert.equal(
    savedPayloads.length,
    savesBeforeRepair + 1,
    'repair itself must trigger exactly one workspace_save',
  )
  const savedByRepair = JSON.parse(savedPayloads[savesBeforeRepair]) as {
    terminals: Array<{ id: string; [key: string]: unknown }>
  }
  assert.equal(savedByRepair.terminals.some(t => t.id === 'claude-2'), false, 'saved data must not contain the old ID')
  assert.ok(savedByRepair.terminals.some(t => t.id === replacementId), 'saved data must contain the replacement ID')
  assert.equal(savedByRepair.terminals.length, terminalCountBeforeRepair, 'saved terminal count must match the pre-repair count')
  // serializeData() does not persist scrollbackBuffer, so drop it from the expectation.
  const { scrollbackBuffer: _scrollback, ...claude1BeforeRepair } = stateBeforeRepair.terminals.find(t => t.id === 'claude-1')!
  assert.deepEqual(
    savedByRepair.terminals.find(t => t.id === 'claude-1'),
    JSON.parse(JSON.stringify(claude1BeforeRepair)),
    'saved claude-1 must be unchanged',
  )

  // Repairing an ID that no longer exists is a no-op: no state change, no save.
  await drainSaves()
  const savesBeforeNoop = savedPayloads.length
  assert.equal(workspaceStore.repairTerminalIdentityCollision('claude-2'), undefined)
  assert.equal(workspaceStore.getState(), repairedState, 'repairing a missing ID must not change state')
  await drainSaves()
  assert.equal(savedPayloads.length, savesBeforeNoop, 'repairing a missing ID must not save')

  console.log('workspace sdk session owner: passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
