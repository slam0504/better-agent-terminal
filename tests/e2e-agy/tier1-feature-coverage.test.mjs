import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { createMockAgyBin } from './helpers/mock-agy-bin.mjs'
import { REPO_ROOT, spawnSidecar } from './helpers/sidecar-client.mjs'
import {
  AGY_CONTEXT_WINDOW,
  AGY_PRESET_IDS,
  assertClaudeEventPayload,
  assertListSessionEntryShape,
  assertPresetMetadataShape,
  assertSessionMetaShape,
} from './helpers/contracts.mjs'
import { runTsxCheck } from './helpers/tsx-bridge.mjs'

async function withMockAgySidecar(fn, extraEnv = {}) {
  const mock = createMockAgyBin()
  const workDir = mkdtempSync(join(tmpdir(), 'bat-e2e-t1-cwd-'))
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
  assert.equal(res?.ok, true, `startSession(${sessionId}) should return { ok: true }`)
  const statusEv = await sidecar.waitForEvent(
    'claude:status',
    p => p?.sessionId === sessionId && Boolean(p?.meta?.sdkSessionId),
    8000,
    cursor,
  )
  assertClaudeEventPayload('claude:status', statusEv.params)
  return { res, statusEv, cursor }
}

describe('Tier 1 — Feature Coverage', () => {
  describe('1A. Preset registration & visibility parity FE/BE', () => {
    it('TS AGENT_PRESETS registers agy-agent, agy-agent-worktree, and agy-cli with valid metadata', () => {
      const json = runTsxCheck(`
        const { AGENT_PRESETS, getAgentPreset } = await importRepoModule<any>('renderer/src/types/agent-presets.ts')
        const found = ['agy-agent', 'agy-agent-worktree', 'agy-cli'].map(id => getAgentPreset(id))
        for (const [idx, id] of ['agy-agent', 'agy-agent-worktree', 'agy-cli'].entries()) {
          assert.ok(found[idx], 'Missing preset in AGENT_PRESETS: ' + id)
        }
        assert.equal(found[0].backend, 'sdk')
        assert.equal(found[0].needsGitRepo ?? false, false)
        assert.equal(found[0].debug ?? false, false)
        assert.equal(found[1].backend, 'sdk')
        assert.equal(found[1].needsGitRepo, true)
        assert.equal(found[1].debug ?? false, false)
        assert.equal(found[2].backend, 'pty')
        assert.equal(found[2].needsGitRepo ?? false, false)
        assert.equal(found[2].debug ?? false, false)
        console.log(JSON.stringify(found))
      `)
      const presets = JSON.parse(json)
      assert.equal(presets.length, 3)
      for (const preset of presets) assertPresetMetadataShape(preset)
    })

    it('TS getVisiblePresets(false) exposes all three agy presets when debug mode is disabled', () => {
      runTsxCheck(`
        const { getVisiblePresets } = await importRepoModule<any>('renderer/src/types/agent-presets.ts')
        const visibleIds = new Set(getVisiblePresets(false).map((p: any) => p.id))
        for (const id of ${JSON.stringify(AGY_PRESET_IDS)}) {
          assert.ok(visibleIds.has(id), 'Expected visible non-debug preset: ' + id)
        }
      `, { debugMode: false })
    })

    it('TS groupAgentPresetsForMenu places agy presets in the right menu sections', () => {
      runTsxCheck(`
        const { getVisiblePresets } = await importRepoModule<any>('renderer/src/types/agent-presets.ts')
        const { groupAgentPresetsForMenu } = await importRepoModule<any>('renderer/src/utils/agent-preset-menu.ts')
        const groups = groupAgentPresetsForMenu(getVisiblePresets(false))
        assert.ok(groups.standardAgents.some((p: any) => p.id === 'agy-agent'), 'agy-agent must be in standardAgents')
        assert.ok(groups.worktreeAgents.some((p: any) => p.id === 'agy-agent-worktree'), 'agy-agent-worktree must be in worktreeAgents')
        assert.ok(groups.standardCli.some((p: any) => p.id === 'agy-cli'), 'agy-cli must be in standardCli')
      `)
    })

    it('TS settingsStore & workspaceStore accept agy-agent defaultAgent and isolate defaults from Claude/Codex', () => {
      runTsxCheck(`
        const { settingsStore } = await importRepoModule<any>('renderer/src/stores/settings-store.ts')
        const { workspaceStore } = await importRepoModule<any>('renderer/src/stores/workspace-store.ts')
        await settingsStore.load()
        assert.equal(settingsStore.getSettings().defaultAgent, 'agy-agent', 'settingsStore should accept defaultAgent=agy-agent')
        const ws = workspaceStore.addWorkspace('Agy WS', '/tmp/agy-ws')
        const agyTerm = workspaceStore.addTerminal(ws.id, 'agy-agent')
        assert.equal(agyTerm.agentPreset, 'agy-agent')
        const claudeTerm = workspaceStore.addTerminal(ws.id, 'claude-code')
        assert.equal(claudeTerm.agentPreset, 'claude-code')
        const codexTerm = workspaceStore.addTerminal(ws.id, 'codex-agent')
        assert.equal(codexTerm.agentPreset, 'codex-agent')
      `, { settingsPayload: { defaultAgent: 'agy-agent' } })
    })

    it('TS workspaceStore sdkSessionRuntimeFamily maps agy-agent* to "agy" and enforces intra-family ownership', () => {
      runTsxCheck(`
        const { sdkSessionRuntimeFamily, workspaceStore } = await importRepoModule<any>('renderer/src/stores/workspace-store.ts')
        assert.equal(sdkSessionRuntimeFamily('agy-agent'), 'agy')
        assert.equal(sdkSessionRuntimeFamily('agy-agent-worktree'), 'agy')
        assert.equal(sdkSessionRuntimeFamily('agy-cli'), null)
        workspaceStore.applySerializedData(JSON.stringify({
          workspaces: [{ id: 'ws-1', name: 'W', folderPath: '/w', createdAt: 1 }],
          activeWorkspaceId: 'ws-1',
          terminals: [
            { id: 'agy-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'agy-agent', title: 'Agy 1', cwd: '/w', sdkSessionId: 'shared-sid' },
            { id: 'claude-1', workspaceId: 'ws-1', type: 'terminal', agentPreset: 'claude-code', title: 'Claude 1', cwd: '/w', sdkSessionId: 'shared-sid' },
          ],
        }))
        assert.equal(workspaceStore.findSdkSessionOwner('shared-sid', 'agy-agent-worktree', 'agy-2')?.id, 'agy-1')
        assert.equal(workspaceStore.findSdkSessionOwner('shared-sid', 'agy-agent', 'agy-1'), undefined)
        assert.equal(workspaceStore.findSdkSessionOwner('shared-sid', 'codex-agent', 'codex-1'), undefined)
      `)
    })

    it('Rust agent.rs registers agy presets matching TS and cargo agent unit tests pass', () => {
      const agentRs = readFileSync(resolve(REPO_ROOT, 'src-tauri/src/commands/agent.rs'), 'utf8')
      for (const id of AGY_PRESET_IDS) {
        assert.ok(agentRs.includes(`"${id}"`), `src-tauri/src/commands/agent.rs missing preset "${id}"`)
      }
      const cargoOut = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'commands::agent::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(cargoOut, /test result: ok/)
    })
  })

  describe('1B. Sidecar JSON-RPC session lifecycle with agy-agent', () => {
    it('claude.startSession returns { ok: true, sessionId } and emits claude:status with full buildSessionMeta', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't1-s1', workDir)
        const meta = statusEv.params.meta
        assertSessionMetaShape(meta, 'agy startSession meta')
        assert.ok(meta.sdkSessionId, 'sdkSessionId must be populated after startSession')
        assert.equal(meta.contextWindow, AGY_CONTEXT_WINDOW)
        assert.equal(meta.isStreaming, false)
      })
    })

    it('claude.startSession emits claude:commands from ACP available_commands_update', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const cursor = sidecar.eventCursor()
        await startAgySession(sidecar, 't1-cmds', workDir)
        const cmdsEv = await sidecar.waitForEvent(
          'claude:commands',
          p => p?.sessionId === 't1-cmds' && Array.isArray(p?.commands) && p.commands.length > 0,
          10000,
          cursor,
        )
        assertClaudeEventPayload('claude:commands', cmdsEv.params)
        assert.ok(cmdsEv.params.commands.some(c => (c.name || c) === 'goal' || c.name === 'plan'))
      })
    })

    it('claude.sendMessage acknowledges immediately and echoes user claude:message', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-ack', workDir)
        const cursor = sidecar.eventCursor()
        const ack = await sidecar.request('claude.sendMessage', {
          sessionId: 't1-ack',
          prompt: '[SCENARIO:slow_cancel] Ping agy turn',
        })
        assert.equal(ack.ok, true)
        assert.equal(ack.accepted, true)
        assert.equal(
          sidecar.eventsFor('t1-ack', cursor).some(e => e.name === 'claude:turn-end'),
          false,
          'claude.sendMessage must acknowledge immediately before claude:turn-end is emitted',
        )
        const userMsgEv = await sidecar.waitForEvent(
          'claude:message',
          p => p?.sessionId === 't1-ack' && p?.message?.role === 'user',
          10000,
          cursor,
        )
        assertClaudeEventPayload('claude:message', userMsgEv.params)
        await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't1-ack', 10000, cursor)
        await sidecar.request('claude.interruptTurn', { sessionId: 't1-ack' })
        const endEv = await sidecar.waitForTurnEnd('t1-ack', 10000, cursor)
        assert.ok(['interrupted', 'aborted'].includes(endEv.params.payload.reason))
      })
    })

    it('claude.sendMessage reuses the same ACP sdkSessionId across multiple turns', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't1-multi', workDir)
        const initialSdkId = statusEv.params.meta.sdkSessionId

        const c1 = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-multi', prompt: 'Turn one' })
        await sidecar.waitForTurnEnd('t1-multi', 10000, c1)

        const c2 = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-multi', prompt: 'Turn two' })
        const end2 = await sidecar.waitForTurnEnd('t1-multi', 10000, c2)
        assert.equal(end2.params.payload.reason, 'completed')

        const metaAfter = await sidecar.request('claude.getSessionMeta', { sessionId: 't1-multi' })
        assertSessionMetaShape(metaAfter)
        assert.equal(metaAfter.sdkSessionId, initialSdkId)

        const msgs = sidecar.eventsFor('t1-multi', c2).filter(e => e.name === 'claude:message' && e.params.message.role === 'assistant')
        assert.ok(msgs.some(m => String(m.params.message.content).includes('turn=2') || String(m.params.message.content).includes('Turn two')))
      })
    })

    it('claude.stopSession cleanly closes the session and clears session state', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-stop', workDir)
        const stop1 = await sidecar.request('claude.stopSession', { sessionId: 't1-stop' })
        assert.equal(stop1.ok, true)
        assert.equal(stop1.existed, true)
        const stateAfter = await sidecar.request('claude.getSessionState', { sessionId: 't1-stop' })
        assert.equal(stateAfter, null)
        const stop2 = await sidecar.request('claude.stopSession', { sessionId: 't1-stop' })
        assert.equal(stop2.ok, true)
        assert.equal(stop2.existed, false)
      })
    })
  })

  describe('1C. Models, efforts, and permission modes', () => {
    it('claude.getSupportedModels returns agy model catalog for agy-agent', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-models', workDir)
        const models = await sidecar.request('claude.getSupportedModels', {
          sessionId: 't1-models',
          agentPreset: 'agy-agent',
        })
        assert.ok(Array.isArray(models) && models.length > 0, 'getSupportedModels must return non-empty array')
        const ids = models.map(m => m.value || m.id || m.modelId)
        assert.ok(ids.some(id => String(id).includes('gemini-4-neon')), `Expected gemini-4-neon in ${JSON.stringify(ids)}`)
        assert.ok(ids.some(id => String(id).includes('gemini-3.8-flash')), `Expected gemini-3.8-flash in ${JSON.stringify(ids)}`)
      })
    })

    it('claude.getSupportedEfforts returns agy effort levels', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-efforts', workDir)
        const efforts = await sidecar.request('claude.getSupportedEfforts', {
          sessionId: 't1-efforts',
          agentPreset: 'agy-agent',
        })
        assert.ok(Array.isArray(efforts) && efforts.length >= 3, 'getSupportedEfforts must return >= 3 levels')
        const vals = efforts.map(e => (typeof e === 'string' ? e : e.value || e.id))
        assert.ok(vals.includes('low') && vals.includes('medium') && vals.includes('high'))
      })
    })

    it('claude.setModel updates session meta model and emits claude:status', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-setmodel', workDir)
        const cursor = sidecar.eventCursor()
        const ok = await sidecar.request('claude.setModel', {
          sessionId: 't1-setmodel',
          model: 'gemini-4-carbon',
        })
        assert.equal(ok, true)
        const statusEv = await sidecar.waitForEvent(
          'claude:status',
          p => p?.sessionId === 't1-setmodel' && p?.meta?.model === 'gemini-4-carbon',
          10000,
          cursor,
        )
        assertSessionMetaShape(statusEv.params.meta)
        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't1-setmodel' })
        assert.equal(meta.model, 'gemini-4-carbon')
      })
    })

    it('claude.setEffort updates session effort (including max -> xhigh mapping)', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-seteffort', workDir)
        const ok = await sidecar.request('claude.setEffort', {
          sessionId: 't1-seteffort',
          effort: 'max',
        })
        assert.equal(ok, true)

        const cursor = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-seteffort', prompt: 'Check effort' })
        await sidecar.waitForTurnEnd('t1-seteffort', 10000, cursor)

        const msgEv = sidecar.eventsFor('t1-seteffort', cursor).find(
          e => e.name === 'claude:message' && e.params.message.role === 'assistant',
        )
        assert.ok(msgEv)
        assert.match(String(msgEv.params.message.content), /effort=xhigh/)
      })
    })

    it('claude.setPermissionMode maps BAT modes to ACP modes and emits claude:modeChange', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-mode', workDir)
        for (const [batMode, expectedAcpMode] of [
          ['plan', 'plan'],
          ['acceptEdits', 'accept-edits'],
          ['auto', 'auto'],
          ['default', 'default'],
        ]) {
          const cursor = sidecar.eventCursor()
          const ok = await sidecar.request('claude.setPermissionMode', {
            sessionId: 't1-mode',
            mode: batMode,
          })
          assert.equal(ok, true)
          const modeEv = await sidecar.waitForEvent(
            'claude:modeChange',
            p => p?.sessionId === 't1-mode' && p?.mode === batMode,
            10000,
            cursor,
          )
          assertClaudeEventPayload('claude:modeChange', modeEv.params)

          const turnCursor = sidecar.eventCursor()
          await sidecar.request('claude.sendMessage', { sessionId: 't1-mode', prompt: `mode ${batMode}` })
          await sidecar.waitForTurnEnd('t1-mode', 10000, turnCursor)
          const msgEv = sidecar.eventsFor('t1-mode', turnCursor).find(
            e => e.name === 'claude:message' && e.params.message.role === 'assistant',
          )
          assert.ok(msgEv)
          assert.ok(
            String(msgEv.params.message.content).includes(`mode=${expectedAcpMode}`),
            `Expected mode=${expectedAcpMode} in "${msgEv.params.message.content}"`,
          )
        }
      })
    })
  })

  describe('1D. Sessions discovery, resume, clientResume, and account info', () => {
    it('claude.listSessions returns normalized entries for matching cwd', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't1-list-1', workDir)
        const sdkId = statusEv.params.meta.sdkSessionId
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-list-1', prompt: 'Listable topic alpha' })
        await sidecar.waitForTurnEnd('t1-list-1', 10000, c)

        const sessions = await sidecar.request('claude.listSessions', { cwd: workDir, agentKind: 'agy' })
        assert.ok(Array.isArray(sessions))
        assert.ok(sessions.some(s => s.sdkSessionId === sdkId), 'Created session must appear in listSessions')
        for (const entry of sessions) assertListSessionEntryShape(entry)
      })
    })

    it('claude.resumeSession emits claude:resume-loading and claude:history from replayed chunks', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't1-res-orig', workDir)
        const sdkId = statusEv.params.meta.sdkSessionId
        const c1 = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-res-orig', prompt: 'Remember secret token 9981' })
        await sidecar.waitForTurnEnd('t1-res-orig', 10000, c1)
        await sidecar.request('claude.stopSession', { sessionId: 't1-res-orig' })

        const c2 = sidecar.eventCursor()
        const resumed = await sidecar.request('claude.resumeSession', {
          sessionId: 't1-res-new',
          sdkSessionId: sdkId,
          options: { cwd: workDir, agentPreset: 'agy-agent' },
        })
        assert.equal(resumed.ok, true)
        assert.equal(resumed.sdkSessionId, sdkId)

        const loadStart = await sidecar.waitForEvent(
          'claude:resume-loading',
          p => p?.sessionId === 't1-res-new' && (p.loading === true || p.payload === true),
          10000,
          c2,
        )
        assertClaudeEventPayload('claude:resume-loading', loadStart.params)
        const historyEv = await sidecar.waitForEvent(
          'claude:history',
          p => p?.sessionId === 't1-res-new',
          10000,
          c2,
        )
        assertClaudeEventPayload('claude:history', historyEv.params)
        const items = historyEv.params.items ?? historyEv.params.payload
        assert.ok(items.length >= 2, 'Expected replayed user + assistant history items')
        assert.ok(
          items.some(i => JSON.stringify(i).includes('9981')),
          'Replayed history must reconstruct chunked user message text',
        )
        await sidecar.waitForEvent(
          'claude:resume-loading',
          p => p?.sessionId === 't1-res-new' && (p.loading === false || p.payload === false),
          10000,
          c2,
        )
      })
    })

    it('claude.clientResume reattaches non-destructively and emits claude:history', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't1-creatt', workDir)
        const sdkId = statusEv.params.meta.sdkSessionId
        const c1 = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-creatt', prompt: 'Client resume check' })
        await sidecar.waitForTurnEnd('t1-creatt', 10000, c1)

        const c2 = sidecar.eventCursor()
        const res = await sidecar.request('claude.clientResume', {
          sessionId: 't1-creatt',
          sdkSessionId: sdkId,
          options: { cwd: workDir, agentPreset: 'agy-agent' },
        })
        assert.equal(res.sessionId, 't1-creatt')
        assert.equal(res.sdkSessionId, sdkId)
        const historyEv = await sidecar.waitForEvent(
          'claude:history',
          p => p?.sessionId === 't1-creatt',
          10000,
          c2,
        )
        assertClaudeEventPayload('claude:history', historyEv.params)
      })
    })

    it('claude.getAccountInfo returns local agy tier metadata without exposing credentials', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-acct', workDir)
        const info = await sidecar.request('claude.getAccountInfo', {
          sessionId: 't1-acct',
          agentPreset: 'agy-agent',
        })
        assert.ok(info && typeof info === 'object', 'getAccountInfo must return object for agy')
        const serialized = JSON.stringify(info)
        assert.ok(
          serialized.includes('Google AI Pro') || serialized.includes('g1-pro-tier') || serialized.includes('oauth'),
          `Expected Antigravity tier/auth metadata, got ${serialized}`,
        )
        const secretLeakRe = /("?(?:[a-z_]*(?:csrf|secret|password|api_?key|access_?token|refresh_?token|oauth_?token|private_?key|bearer)[a-z_]*)"?\s*:)|ya29\.[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]+/i
        assert.equal(secretLeakRe.test(serialized), false, `Must not expose secrets in getAccountInfo: ${serialized}`)
      })
    })

    it('claude.getSessionMeta and claude.getContextUsage reflect live usage and 1048576 window', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-usage', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-usage', prompt: 'Usage check' })
        await sidecar.waitForTurnEnd('t1-usage', 10000, c)

        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't1-usage' })
        assertSessionMetaShape(meta)
        assert.equal(meta.contextWindow, AGY_CONTEXT_WINDOW)
        assert.ok(meta.inputTokens > 0 || meta.contextTokens > 0, 'Expected usage tokens updated after turn')

        const ctx = await sidecar.request('claude.getContextUsage', { sessionId: 't1-usage' })
        assert.ok(ctx && typeof ctx === 'object', 'getContextUsage must return object after turn')
        assert.equal(ctx.maxTokens, AGY_CONTEXT_WINDOW)
        assert.ok(ctx.totalTokens > 0)
      })
    })
  })

  describe('1E. Streaming, tool calls, permissions, and abort/cancel', () => {
    it('streams thinking and text chunks before claude:result and claude:turn-end', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-stream', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't1-stream', prompt: 'Stream hello' })
        const endEv = await sidecar.waitForTurnEnd('t1-stream', 10000, c)
        assertClaudeEventPayload('claude:turn-end', endEv.params)
        assert.equal(endEv.params.payload.reason, 'completed')

        const events = sidecar.eventsFor('t1-stream', c)
        const thinkingEv = events.find(e => e.name === 'claude:stream' && typeof e.params?.data?.thinking === 'string')
        const textEv = events.find(e => e.name === 'claude:stream' && typeof e.params?.data?.text === 'string')
        const resultEv = events.find(e => e.name === 'claude:result')
        assert.ok(thinkingEv, 'Expected claude:stream with thinking')
        assert.ok(textEv, 'Expected claude:stream with text')
        assert.ok(resultEv, 'Expected claude:result')
        assertClaudeEventPayload('claude:stream', thinkingEv.params)
        assertClaudeEventPayload('claude:stream', textEv.params)
        assertClaudeEventPayload('claude:result', resultEv.params)
      })
    })

    it('emits claude:tool-use and claude:tool-result with valid contracts', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-tools', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't1-tools',
          prompt: '[SCENARIO:tool_permission] inspect and run',
        })
        const permEv = await sidecar.waitForEvent(
          'claude:permission-request',
          p => p?.sessionId === 't1-tools',
          10000,
          c,
        )
        assertClaudeEventPayload('claude:permission-request', permEv.params)
        await sidecar.request('claude.resolvePermission', {
          sessionId: 't1-tools',
          toolUseId: permEv.params.data.toolUseId,
          result: { behavior: 'allow', updatedInput: permEv.params.data.input || {} },
        })
        await sidecar.waitForTurnEnd('t1-tools', 10000, c)

        const events = sidecar.eventsFor('t1-tools', c)
        const toolUses = events.filter(e => e.name === 'claude:tool-use')
        const toolResults = events.filter(e => e.name === 'claude:tool-result')
        assert.ok(toolUses.length >= 2)
        assert.ok(toolResults.length >= 2)
        for (const u of toolUses) assertClaudeEventPayload('claude:tool-use', u.params)
        for (const r of toolResults) assertClaudeEventPayload('claude:tool-result', r.params)
      })
    })

    it('permission request resolvePermission(allow) emits claude:permission-resolved and completes tool', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-perm-allow', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't1-perm-allow',
          prompt: '[SCENARIO:tool_permission] allow test',
        })
        const permEv = await sidecar.waitForEvent(
          'claude:permission-request',
          p => p?.sessionId === 't1-perm-allow',
          10000,
          c,
        )
        const resolved = await sidecar.request('claude.resolvePermission', {
          sessionId: 't1-perm-allow',
          toolUseId: permEv.params.data.toolUseId,
          result: { behavior: 'allow', updatedInput: permEv.params.data.input || {} },
        })
        assert.equal(resolved, true)
        const permResolvedEv = await sidecar.waitForEvent(
          'claude:permission-resolved',
          p => p?.sessionId === 't1-perm-allow' && p?.toolUseId === permEv.params.data.toolUseId,
          10000,
          c,
        )
        assertClaudeEventPayload('claude:permission-resolved', permResolvedEv.params)
        await sidecar.waitForTurnEnd('t1-perm-allow', 10000, c)
        const msgEv = sidecar.eventsFor('t1-perm-allow', c).find(
          e => e.name === 'claude:message' && e.params.message.role === 'assistant',
        )
        assert.match(String(msgEv?.params?.message?.content), /Permission allowed/)
      })
    })

    it('permission request resolvePermission(deny) emits claude:permission-resolved and marks tool error', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-perm-deny', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't1-perm-deny',
          prompt: '[SCENARIO:tool_permission] deny test',
        })
        const permEv = await sidecar.waitForEvent(
          'claude:permission-request',
          p => p?.sessionId === 't1-perm-deny',
          10000,
          c,
        )
        const resolved = await sidecar.request('claude.resolvePermission', {
          sessionId: 't1-perm-deny',
          toolUseId: permEv.params.data.toolUseId,
          result: { behavior: 'deny', message: 'User denied' },
        })
        assert.equal(resolved, true)
        await sidecar.waitForTurnEnd('t1-perm-deny', 10000, c)

        const events = sidecar.eventsFor('t1-perm-deny', c)
        const failedTool = events.find(
          e => e.name === 'claude:tool-result' && e.params.result.status === 'error',
        )
        assert.ok(failedTool, 'Denied permission must produce tool-result status=error')
      })
    })

    it('interruptTurn and abortSession cancel slow ACP turns and clear streaming state', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't1-cancel', workDir)
        const c1 = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't1-cancel',
          prompt: '[SCENARIO:slow_cancel] slow 1',
        })
        await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't1-cancel', 10000, c1)
        const intRes = await sidecar.request('claude.interruptTurn', { sessionId: 't1-cancel' })
        assert.equal(intRes.ok, true)
        const end1 = await sidecar.waitForTurnEnd('t1-cancel', 10000, c1)
        assert.ok(['interrupted', 'aborted'].includes(end1.params.payload.reason))

        const c2 = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't1-cancel',
          prompt: '[SCENARIO:slow_cancel] slow 2',
        })
        await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't1-cancel', 10000, c2)
        const abortRes = await sidecar.request('claude.abortSession', { sessionId: 't1-cancel' })
        assert.equal(abortRes.ok, true)
        const end2 = await sidecar.waitForTurnEnd('t1-cancel', 10000, c2)
        assert.ok(['aborted', 'interrupted'].includes(end2.params.payload.reason))

        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't1-cancel' })
        assert.equal(meta.isStreaming, false)
      })
    })
  })
})
