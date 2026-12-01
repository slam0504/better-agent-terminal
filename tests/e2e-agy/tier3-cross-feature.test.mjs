import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { createMockAgyBin } from './helpers/mock-agy-bin.mjs'
import { REPO_ROOT, spawnSidecar } from './helpers/sidecar-client.mjs'
import {
  AGY_CONTEXT_WINDOW,
  assertClaudeEventPayload,
  assertSessionMetaShape,
} from './helpers/contracts.mjs'
import { runTsxCheck } from './helpers/tsx-bridge.mjs'

async function withMockAgySidecar(fn, extraEnv = {}) {
  const mock = createMockAgyBin()
  const workDir = join(tmpdir(), `bat-e2e-t3-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(workDir, { recursive: true })
  const sidecar = spawnSidecar({
    env: mock.envWithMock({
      ANTIGRAVITY_AGENT: undefined,
      ANTIGRAVITY_LS_ADDRESS: undefined,
      ...extraEnv,
    }),
  })
  try {
    return await fn({ mock, workDir, sidecar })
  } finally {
    await sidecar.close()
    mock.cleanup()
    rmSync(workDir, { recursive: true, force: true })
  }
}

async function startAgySession(sidecar, sessionId, cwd, overrides = {}) {
  const cursor = sidecar.eventCursor()
  const res = await sidecar.request('claude.startSession', {
    sessionId,
    options: {
      cwd,
      agentPreset: 'agy-agent',
      permissionMode: 'default',
      ...overrides,
    },
  })
  assert.equal(res?.ok, true)
  const statusEv = await sidecar.waitForEvent(
    'claude:status',
    p => p?.sessionId === sessionId && Boolean(p?.meta?.sdkSessionId),
    8000,
    cursor,
  )
  return { res, statusEv, cursor }
}

describe('Tier 3 — Cross-Feature Pairwise E2E Scenarios', () => {
  it('1. setModel (incl. gemini-3.8-flash narrowing thought_level) + setEffort + sendMessage', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      await startAgySession(sidecar, 't3-c1', workDir)

      // Start on xhigh-capable model (gemini-4-hydrogen, matching real agy 1.5.20) with max -> xhigh effort
      await sidecar.request('claude.setModel', { sessionId: 't3-c1', model: 'gemini-4-hydrogen' })
      await sidecar.request('claude.setEffort', { sessionId: 't3-c1', effort: 'max' })

      const c1 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c1', prompt: 'turn on hydrogen' })
      await sidecar.waitForTurnEnd('t3-c1', 10000, c1)
      const msg1 = sidecar.eventsFor('t3-c1', c1).find(
        e => e.name === 'claude:message' && e.params.message.role === 'assistant',
      )
      assert.match(String(msg1?.params?.message?.content), /model=gemini-4-hydrogen;effort=xhigh/)

      // Switch to gemini-3.8-flash (narrows thought_level options to drop xhigh) and set medium
      await sidecar.request('claude.setModel', { sessionId: 't3-c1', model: 'gemini-3.8-flash' })
      const flashEfforts = await sidecar.request('claude.getSupportedEfforts', {
        sessionId: 't3-c1',
        agentPreset: 'agy-agent',
      })
      const flashEffortVals = (flashEfforts || []).map(e => (typeof e === 'string' ? e : e.value || e.id))
      assert.equal(
        flashEffortVals.includes('xhigh'),
        false,
        `gemini-3.8-flash must narrow thought_level to exclude xhigh, got ${JSON.stringify(flashEffortVals)}`,
      )
      await sidecar.request('claude.setEffort', { sessionId: 't3-c1', effort: 'medium' })

      const c2 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c1', prompt: 'turn on flash' })
      await sidecar.waitForTurnEnd('t3-c1', 10000, c2)
      const msg2 = sidecar.eventsFor('t3-c1', c2).find(
        e => e.name === 'claude:message' && e.params.message.role === 'assistant',
      )
      assert.match(String(msg2?.params?.message?.content), /model=gemini-3\.8-flash;effort=medium/)
    })
  })

  it('2. setPermissionMode + tool_call + claude:permission-request + resolvePermission (allow & deny)', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      await startAgySession(sidecar, 't3-c2', workDir)
      await sidecar.request('claude.setPermissionMode', { sessionId: 't3-c2', mode: 'acceptEdits' })

      // Turn 1: allow
      const c1 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't3-c2',
        prompt: '[SCENARIO:tool_permission] run allow',
      })
      const perm1 = await sidecar.waitForEvent('claude:permission-request', p => p?.sessionId === 't3-c2', 10000, c1)
      await sidecar.request('claude.resolvePermission', {
        sessionId: 't3-c2',
        toolUseId: perm1.params.data.toolUseId,
        result: { behavior: 'allow', updatedInput: perm1.params.data.input || {} },
      })
      await sidecar.waitForTurnEnd('t3-c2', 10000, c1)
      const toolOk = sidecar.eventsFor('t3-c2', c1).filter(e => e.name === 'claude:tool-result')
      assert.ok(toolOk.every(e => e.params.result.status === 'completed'))

      // Switch mode to default and deny on Turn 2
      await sidecar.request('claude.setPermissionMode', { sessionId: 't3-c2', mode: 'default' })
      const c2 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't3-c2',
        prompt: '[SCENARIO:tool_permission] run deny',
      })
      const perm2 = await sidecar.waitForEvent('claude:permission-request', p => p?.sessionId === 't3-c2', 10000, c2)
      await sidecar.request('claude.resolvePermission', {
        sessionId: 't3-c2',
        toolUseId: perm2.params.data.toolUseId,
        result: { behavior: 'deny', message: 'Not allowed' },
      })
      await sidecar.waitForTurnEnd('t3-c2', 10000, c2)
      const toolDenied = sidecar.eventsFor('t3-c2', c2).find(
        e => e.name === 'claude:tool-result' && e.params.result.status === 'error',
      )
      assert.ok(toolDenied, 'Denied permission must produce error tool-result')
    })
  })

  it('3. startSession + multi-turn + interruptTurn/abortSession + listSessions + resumeSession + next turn', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      const { statusEv } = await startAgySession(sidecar, 't3-c3-a', workDir)
      const sdkId = statusEv.params.meta.sdkSessionId

      const c1 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c3-a', prompt: 'Context anchor XYZ-303' })
      await sidecar.waitForTurnEnd('t3-c3-a', 10000, c1)

      // Start slow turn and interrupt it
      const c2 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c3-a', prompt: '[SCENARIO:slow_cancel] slow' })
      await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't3-c3-a', 10000, c2)
      await sidecar.request('claude.interruptTurn', { sessionId: 't3-c3-a' })
      await sidecar.waitForTurnEnd('t3-c3-a', 10000, c2)

      await sidecar.request('claude.stopSession', { sessionId: 't3-c3-a' })

      const listed = await sidecar.request('claude.listSessions', { cwd: workDir, agentKind: 'agy' })
      assert.ok(listed.some(s => s.sdkSessionId === sdkId))

      const c3 = sidecar.eventCursor()
      const resumed = await sidecar.request('claude.resumeSession', {
        sessionId: 't3-c3-b',
        sdkSessionId: sdkId,
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(resumed.ok, true)
      const hist = await sidecar.waitForEvent('claude:history', p => p?.sessionId === 't3-c3-b', 10000, c3)
      const items = hist.params.items ?? hist.params.payload
      assert.ok(items.some(i => JSON.stringify(i).includes('XYZ-303')))

      // Next turn continues cleanly on resumed session
      const c4 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c3-b', prompt: 'Follow-up after resume' })
      const end4 = await sidecar.waitForTurnEnd('t3-c3-b', 10000, c4)
      assert.equal(end4.params.payload.reason, 'completed')
    })
  })

  it('4. agy-agent-worktree in real temp git repo + worktree-info + notification agentKind + cleanupWorktree', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      const repoDir = join(workDir, 'repo')
      mkdirSync(repoDir, { recursive: true })
      execFileSync('git', ['init'], { cwd: repoDir })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir })
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir })
      writeFileSync(join(repoDir, 'README.md'), 'hello\n', 'utf8')
      execFileSync('git', ['add', 'README.md'], { cwd: repoDir })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir })

      const branch = 'bat/worktree-t3c4'
      const wtPath = join(repoDir, '.bat-worktrees', 't3c4')
      mkdirSync(join(repoDir, '.bat-worktrees'), { recursive: true })
      execFileSync('git', ['worktree', 'add', '-b', branch, wtPath], { cwd: repoDir })

      const cursor = sidecar.eventCursor()
      await startAgySession(sidecar, 't3-c4', repoDir, {
        agentPreset: 'agy-agent-worktree',
        useWorktree: true,
        worktreePath: wtPath,
        worktreeBranch: branch,
      })

      const wtEv = await sidecar.waitForEvent('claude:worktree-info', p => p?.sessionId === 't3-c4', 10000, cursor)
      assertClaudeEventPayload('claude:worktree-info', wtEv.params)
      assert.equal(wtEv.params.payload.branchName, branch)

      const wtStatus = await sidecar.request('claude.getWorktreeStatus', { sessionId: 't3-c4' })
      assert.ok(wtStatus, 'getWorktreeStatus must return status for active agy-agent-worktree session')

      // Verify notification.rs recognizes agy presets -> Some("agy")
      const notifRs = readFileSync(resolve(REPO_ROOT, 'src-tauri/src/commands/notification.rs'), 'utf8')
      assert.ok(
        notifRs.includes('agy-agent') || notifRs.includes('agy-'),
        'notification.rs must map agy-agent presets',
      )
      assert.ok(notifRs.includes('"agy"'), 'notification.rs must map agy presets to "agy"')

      const cleaned = await sidecar.request('claude.cleanupWorktree', { sessionId: 't3-c4', deleteBranch: true })
      assert.equal(cleaned, true)
      assert.equal(existsSync(wtPath), false, 'Worktree directory should be removed by cleanupWorktree')

      const metaAfter = await sidecar.request('claude.getSessionMeta', { sessionId: 't3-c4' })
      assert.equal(metaAfter.cwd, repoDir, 'cleanupWorktree must restore cwd back to original repoDir')
    })
  })

  it('5. Claude + Codex + Agy presets/sessions coexist without sdkSessionId or event crosstalk', async () => {
    // 1) TS workspaceStore cross-family isolation
    runTsxCheck(`
      const { sdkSessionRuntimeFamily, workspaceStore } = await importRepoModule<any>('renderer/src/stores/workspace-store.ts')
      assert.equal(sdkSessionRuntimeFamily('claude-code'), 'claude')
      assert.equal(sdkSessionRuntimeFamily('codex-agent'), 'codex')
      assert.equal(sdkSessionRuntimeFamily('agy-agent'), 'agy')
      workspaceStore.applySerializedData(JSON.stringify({
        workspaces: [{ id: 'ws', name: 'Mix', folderPath: '/mix', createdAt: 1 }],
        activeWorkspaceId: 'ws',
        terminals: [
          { id: 'c1', workspaceId: 'ws', type: 'terminal', agentPreset: 'claude-code', title: 'C', cwd: '/mix', sdkSessionId: 'same-id' },
          { id: 'x1', workspaceId: 'ws', type: 'terminal', agentPreset: 'codex-agent', title: 'X', cwd: '/mix', sdkSessionId: 'same-id' },
          { id: 'a1', workspaceId: 'ws', type: 'terminal', agentPreset: 'agy-agent', title: 'A', cwd: '/mix', sdkSessionId: 'same-id' },
        ],
      }))
      assert.equal(workspaceStore.findSdkSessionOwner('same-id', 'agy-agent', 'a2')?.id, 'a1')
      assert.equal(workspaceStore.findSdkSessionOwner('same-id', 'claude-code', 'c2')?.id, 'c1')
      assert.equal(workspaceStore.findSdkSessionOwner('same-id', 'codex-agent', 'x2')?.id, 'x1')
    `)

    // 2) Concurrent Claude + Agy sessions in one sidecar process have zero event crosstalk
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      await sidecar.request('claude.startSession', {
        sessionId: 'mix-claude',
        options: { cwd: workDir, agentPreset: 'claude-code', permissionMode: 'default' },
      })
      await startAgySession(sidecar, 'mix-agy', workDir)

      const c = sidecar.eventCursor()
      await sidecar.request('claude.setPermissionMode', { sessionId: 'mix-claude', mode: 'plan' })
      await sidecar.request('claude.sendMessage', { sessionId: 'mix-agy', prompt: 'Isolated agy turn' })
      await sidecar.waitForTurnEnd('mix-agy', 10000, c)

      const claudeEvents = sidecar.eventsFor('mix-claude', c)
      const agyEvents = sidecar.eventsFor('mix-agy', c)
      assert.ok(claudeEvents.some(e => e.name === 'claude:modeChange' && e.params.mode === 'plan'))
      assert.equal(claudeEvents.some(e => e.name === 'claude:turn-end'), false, 'Agy turn-end must not leak to Claude session')
      assert.equal(agyEvents.some(e => e.name === 'claude:modeChange'), false, 'Claude modeChange must not leak to Agy session')
    })
  })

  it('6. restSession / wakeSession + config preservation + sendMessage', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      await startAgySession(sidecar, 't3-c6', workDir)
      await sidecar.request('claude.setModel', { sessionId: 't3-c6', model: 'gemini-4-argon' })
      await sidecar.request('claude.setEffort', { sessionId: 't3-c6', effort: 'medium' })
      await sidecar.request('claude.setPermissionMode', { sessionId: 't3-c6', mode: 'acceptEdits' })

      const rested = await sidecar.request('claude.restSession', { sessionId: 't3-c6' })
      assert.equal(rested, true)
      assert.equal(await sidecar.request('claude.isResting', { sessionId: 't3-c6' }), true)

      const woke = await sidecar.request('claude.wakeSession', { sessionId: 't3-c6' })
      assert.equal(woke, true)
      assert.equal(await sidecar.request('claude.isResting', { sessionId: 't3-c6' }), false)

      const c = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c6', prompt: 'After rest/wake' })
      await sidecar.waitForTurnEnd('t3-c6', 10000, c)

      const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't3-c6' })
      assertSessionMetaShape(meta)
      assert.equal(meta.model, 'gemini-4-argon')
      assert.equal(meta.effort, 'medium')
      assert.equal(meta.permissionMode, 'acceptEdits')
    })
  })

  it('7. clientResume + getSessionMeta / getContextUsage + getAccountInfo', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      const { statusEv } = await startAgySession(sidecar, 't3-c7', workDir)
      const sdkId = statusEv.params.meta.sdkSessionId

      const c1 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', { sessionId: 't3-c7', prompt: 'Populate context usage 777' })
      await sidecar.waitForTurnEnd('t3-c7', 10000, c1)

      const c2 = sidecar.eventCursor()
      const attached = await sidecar.request('claude.clientResume', {
        sessionId: 't3-c7',
        sdkSessionId: sdkId,
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      })
      assert.equal(attached.sdkSessionId, sdkId)
      await sidecar.waitForEvent('claude:history', p => p?.sessionId === 't3-c7', 10000, c2)

      const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't3-c7' })
      assertSessionMetaShape(meta)
      assert.equal(meta.contextWindow, AGY_CONTEXT_WINDOW)

      const usage = await sidecar.request('claude.getContextUsage', { sessionId: 't3-c7' })
      assert.ok(usage && usage.maxTokens === AGY_CONTEXT_WINDOW)

      const account = await sidecar.request('claude.getAccountInfo', { sessionId: 't3-c7', agentPreset: 'agy-agent' })
      assert.ok(account && typeof account === 'object')
    })
  })

  it('8. pending permission inspection via getSessionState + resolvePermission + stopSession', async () => {
    await withMockAgySidecar(async ({ workDir, sidecar }) => {
      await startAgySession(sidecar, 't3-c8', workDir)
      const c = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't3-c8',
        prompt: '[SCENARIO:tool_permission] inspect pending',
      })
      const permEv = await sidecar.waitForEvent('claude:permission-request', p => p?.sessionId === 't3-c8', 10000, c)

      const stateWhileBlocked = await sidecar.request('claude.getSessionState', { sessionId: 't3-c8' })
      assert.ok(stateWhileBlocked, 'getSessionState must return state while blocked on permission')
      assert.ok(stateWhileBlocked.pendingPermission, 'pendingPermission must be surfaced for late-mounting panels')
      assert.equal(stateWhileBlocked.pendingPermission.toolUseId, permEv.params.data.toolUseId)

      await sidecar.request('claude.resolvePermission', {
        sessionId: 't3-c8',
        toolUseId: permEv.params.data.toolUseId,
        result: { behavior: 'allow', updatedInput: permEv.params.data.input || {} },
      })
      await sidecar.waitForTurnEnd('t3-c8', 10000, c)

      const stateAfter = await sidecar.request('claude.getSessionState', { sessionId: 't3-c8' })
      assert.equal(stateAfter.pendingPermission, null)

      const stopped = await sidecar.request('claude.stopSession', { sessionId: 't3-c8' })
      assert.equal(stopped.ok, true)
    })
  })
})
