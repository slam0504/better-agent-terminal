import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { createMockAgyBin } from './helpers/mock-agy-bin.mjs'
import { REPO_ROOT, spawnSidecar } from './helpers/sidecar-client.mjs'
import {
  assertClaudeEventPayload,
  assertListSessionEntryShape,
  assertSessionMetaShape,
} from './helpers/contracts.mjs'
import { runTsxCheck } from './helpers/tsx-bridge.mjs'

async function withMockAgySidecar(fn, extraEnv = {}) {
  const mock = createMockAgyBin()
  const workDir = mkdtempSync(join(tmpdir(), 'bat-e2e-t2-cwd-'))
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

describe('Tier 2 — Boundary Conditions, Error Handling & Non-Regression', () => {
  describe('2A. Missing/invalid binary, stale resume, crash, RPC error & malformed stdout', () => {
    it('missing agy binary fails cleanly without crashing the sidecar', async () => {
      const emptyDir = mkdtempSync(join(tmpdir(), 'bat-e2e-no-agy-'))
      const fakeHome = mkdtempSync(join(tmpdir(), 'bat-e2e-no-home-'))
      const sidecar = spawnSidecar({
        env: {
          PATH: emptyDir,
          HOME: fakeHome,
          BAT_AGY_PATH: join(emptyDir, 'nonexistent-agy'),
        },
      })
      try {
        const cursor = sidecar.eventCursor()
        let startErr = null
        let startRes = null
        try {
          startRes = await sidecar.request('claude.startSession', {
            sessionId: 't2-missing-bin',
            options: { cwd: emptyDir, agentPreset: 'agy-agent' },
          })
        } catch (err) {
          startErr = err
        }

        const errorEv = sidecar.eventsFor('t2-missing-bin', cursor).find(e => e.name === 'claude:error')
        assert.ok(
          startErr !== null || startRes?.ok === false || Boolean(errorEv),
          'Missing agy binary must fail startSession or emit claude:error',
        )

        // Sidecar itself must remain healthy and responsive
        const pong = await sidecar.request('ping', { alive: true })
        assert.equal(pong.ok, true)
      } finally {
        await sidecar.close()
        rmSync(emptyDir, { recursive: true, force: true })
        rmSync(fakeHome, { recursive: true, force: true })
      }
    })

    it('stale resumeSession with unknown sdkSessionId returns stale=true cleanly', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const res = await sidecar.request('claude.resumeSession', {
          sessionId: 't2-stale',
          sdkSessionId: 'nonexistent-acp-session-id-999',
          options: { cwd: workDir, agentPreset: 'agy-agent' },
        })
        assert.equal(res.ok, true)
        assert.equal(res.stale, true)
        assert.equal(res.requestedSdkSessionId, 'nonexistent-acp-session-id-999')
      })
    })

    it('unsupported effort after switching to gemini-3.8-flash is handled gracefully', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-flash', workDir)
        await sidecar.request('claude.setModel', { sessionId: 't2-flash', model: 'gemini-3.8-flash' })

        // Requesting xhigh on gemini-3.8-flash either rejects cleanly or falls back safely to high
        let err = null
        try {
          await sidecar.request('claude.setEffort', { sessionId: 't2-flash', effort: 'xhigh' })
        } catch (e) {
          err = e
        }
        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't2-flash' })
        assertSessionMetaShape(meta)
        assert.equal(meta.model, 'gemini-3.8-flash')
        if (!err) {
          assert.notEqual(meta.effort, 'xhigh', 'gemini-3.8-flash should not retain unsupported xhigh effort')
        }
        // Session remains usable for next prompt
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't2-flash', prompt: 'Still works on flash' })
        const end = await sidecar.waitForTurnEnd('t2-flash', 10000, c)
        assert.equal(end.params.payload.reason, 'completed')
      })
    })

    it('mid-turn ACP JSON-RPC -32603 error emits claude:error + claude:turn-end and clears isStreaming', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-rpc-err', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't2-rpc-err',
          prompt: '[SCENARIO:rpc_error] trigger error',
        })
        const errEv = await sidecar.waitForEvent('claude:error', p => p?.sessionId === 't2-rpc-err', 10000, c)
        assertClaudeEventPayload('claude:error', errEv.params)
        const endEv = await sidecar.waitForTurnEnd('t2-rpc-err', 10000, c)
        assert.equal(endEv.params.payload.reason, 'error')

        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't2-rpc-err' })
        assert.equal(meta.isStreaming, false)
      })
    })

    it('mid-turn agy crash (exit 1) emits claude:error + claude:turn-end and resets isStreaming', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-crash', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't2-crash',
          prompt: '[SCENARIO:crash_mid_turn] crash now',
        })
        const errEv = await sidecar.waitForEvent('claude:error', p => p?.sessionId === 't2-crash', 10000, c)
        assertClaudeEventPayload('claude:error', errEv.params)
        const endEv = await sidecar.waitForTurnEnd('t2-crash', 10000, c)
        assert.ok(['error', 'aborted'].includes(endEv.params.payload.reason))

        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't2-crash' })
        assert.equal(meta.isStreaming, false)
        const pong = await sidecar.request('ping')
        assert.equal(pong.ok, true)
      })
    })

    it('malformed stdout noise lines and stderr diagnostics do not crash ACP framing', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-noise', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't2-noise',
          prompt: '[SCENARIO:malformed_stdout] noisy turn',
        })
        const endEv = await sidecar.waitForTurnEnd('t2-noise', 10000, c)
        assert.equal(endEv.params.payload.reason, 'completed')
        const msg = sidecar.eventsFor('t2-noise', c).find(
          e => e.name === 'claude:message' && e.params.message.role === 'assistant',
        )
        assert.ok(msg, 'Valid response must still arrive despite malformed stdout noise')
      })
    })
  })

  describe('2B. Concurrent prompts & ANTIGRAVITY_* env isolation', () => {
    it('overlapping sendMessage queues second turn behind active turn', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-queue', workDir)
        const c = sidecar.eventCursor()

        // First prompt starts delayed turn
        const ack1 = await sidecar.request('claude.sendMessage', {
          sessionId: 't2-queue',
          prompt: '[SCENARIO:delayed] first delayed turn',
        })
        assert.equal(ack1.ok, true)
        assert.equal(ack1.accepted, true)
        await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't2-queue', 10000, c)

        // Second prompt arrives while first is active and must queue behind turn 1
        const ack2Promise = sidecar.request('claude.sendMessage', {
          sessionId: 't2-queue',
          prompt: 'second queued turn',
        })

        const end1 = await sidecar.waitForTurnEnd('t2-queue', 10000, c)
        assert.equal(end1.params.payload.reason, 'completed')

        const ack2 = await ack2Promise
        assert.ok(
          ack2?.accepted === true && (ack2?.queued === true || ack2?.cancelled === true),
          `Expected queued turn ack2 with accepted=true and queued|cancelled, got ${JSON.stringify(ack2)}`,
        )

        if (ack2.queued === true && !ack2.cancelled) {
          const afterEnd1 = sidecar.events.indexOf(end1) + 1
          const end2 = await sidecar.waitForTurnEnd('t2-queue', 10000, afterEnd1)
          assert.equal(end2.params.payload.reason, 'completed')
          const turn2Msgs = sidecar.eventsFor('t2-queue', afterEnd1)
            .filter(e => e.name === 'claude:message' && e.params.message.role === 'assistant')
            .map(e => String(e.params.message.content))
          assert.ok(
            turn2Msgs.some(m => m.includes('second queued turn')),
            `Expected queued turn 2 assistant message after turn 1, got ${JSON.stringify(turn2Msgs)}`,
          )
        }
      })
    })

    it('interruptTurn cancels active turn and keeps queued turn from executing unexpectedly', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-qcancel', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't2-qcancel',
          prompt: '[SCENARIO:slow_cancel] active turn',
        })
        await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't2-qcancel', 10000, c)
        const p2 = sidecar.request('claude.sendMessage', {
          sessionId: 't2-qcancel',
          prompt: 'SHOULD_NOT_RUN_AFTER_INTERRUPT',
        })
        await sidecar.request('claude.interruptTurn', { sessionId: 't2-qcancel' })
        const r2 = await p2
        assert.ok(
          r2?.cancelled === true || r2?.ok === false,
          `Expected queued turn to be cancelled on interruptTurn, got ${JSON.stringify(r2)}`,
        )

        const end1 = await sidecar.waitForTurnEnd('t2-qcancel', 10000, c)
        assert.ok(
          ['interrupted', 'aborted'].includes(end1.params.payload.reason),
          `Expected turn 1 to end with interrupted/aborted, got ${JSON.stringify(end1.params.payload)}`,
        )

        const afterEnd1 = sidecar.events.indexOf(end1) + 1
        await new Promise(r => setTimeout(r, 150))

        const assistantMsgs = sidecar.eventsFor('t2-qcancel', c)
          .filter(e => e.name === 'claude:message' && e.params.message.role === 'assistant')
          .map(e => String(e.params.message.content))
        assert.equal(
          assistantMsgs.some(m => m.includes('SHOULD_NOT_RUN_AFTER_INTERRUPT')),
          false,
          'Cancelled queued turn must not produce an assistant turn',
        )
        const extraTurnEnds = sidecar.eventsFor('t2-qcancel', afterEnd1).filter(e => e.name === 'claude:turn-end')
        assert.equal(
          extraTurnEnds.length,
          0,
          `Expected no second claude:turn-end after turn 1 interrupted, got ${JSON.stringify(extraTurnEnds)}`,
        )
      })
    })

    it('strips all ANTIGRAVITY_* variables from spawned agy child env', async () => {
      await withMockAgySidecar(
        async ({ mock, workDir, sidecar }) => {
          await startAgySession(sidecar, 't2-env-strip', workDir)
          assert.ok(existsSync(mock.envLogPath), 'Mock agy must have been spawned and written env log')
          const logged = JSON.parse(readFileSync(mock.envLogPath, 'utf8'))
          const leakedKeys = Object.keys(logged.env).filter(k => k.toUpperCase().startsWith('ANTIGRAVITY_'))
          assert.deepEqual(leakedKeys, [], `Spawned agy inherited ANTIGRAVITY_* vars: ${leakedKeys.join(', ')}`)
        },
        {
          ANTIGRAVITY_AGENT: '1',
          ANTIGRAVITY_LS_ADDRESS: 'localhost:62200',
          ANTIGRAVITY_CSRF_TOKEN: 'secret-csrf',
          ANTIGRAVITY_CONVERSATION_ID: 'parent-conv',
          ANTIGRAVITY_SOURCE_METADATA: 'parent-meta',
          ANTIGRAVITY_APP_DATA_DIR: '/tmp/parent-data',
        },
      )
    })

    it('preserves HOME and PATH in spawned agy child env for local auth reuse', async () => {
      const customHome = mkdtempSync(join(tmpdir(), 'bat-e2e-home-'))
      try {
        await withMockAgySidecar(
          async ({ mock, workDir, sidecar }) => {
            await startAgySession(sidecar, 't2-env-home', workDir)
            const logged = JSON.parse(readFileSync(mock.envLogPath, 'utf8'))
            assert.equal(logged.env.HOME, customHome, 'HOME must be preserved unmodified')
            assert.ok(logged.env.PATH && logged.env.PATH.includes(mock.binDir), 'PATH must be preserved')
          },
          { HOME: customHome },
        )
      } finally {
        rmSync(customHome, { recursive: true, force: true })
      }
    })

    it('resetSession mid-stream emits claude:session-reset and clears session state', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't2-reset', workDir)
        const initialSdkId = statusEv.params.meta.sdkSessionId
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', {
          sessionId: 't2-reset',
          prompt: '[SCENARIO:slow_cancel] slow before reset',
        })
        await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't2-reset', 10000, c)

        const resetRes = await sidecar.request('claude.resetSession', { sessionId: 't2-reset' })
        assert.equal(resetRes, true)
        const resetEv = await sidecar.waitForEvent('claude:session-reset', p => p?.sessionId === 't2-reset', 10000, c)
        assertClaudeEventPayload('claude:session-reset', resetEv.params)

        const state = await sidecar.request('claude.getSessionState', { sessionId: 't2-reset' })
        if (state !== null) {
          assert.equal(state.isStreaming, false, 'resetSession must clear isStreaming')
          assert.deepEqual(state.messages, [], 'resetSession must clear messages')
          assert.equal(state.streamingText || '', '', 'resetSession must clear streamingText')
          assert.equal(state.streamingThinking || '', '', 'resetSession must clear streamingThinking')
          assert.notEqual(
            state.meta?.sdkSessionId,
            initialSdkId,
            'resetSession must rotate away from the prior ACP sdkSessionId',
          )
        }
      })
    })
  })

  describe('2C. cwd filtering in listSessions', () => {
    it('filters out sessions belonging to unrelated cwds returned by agy session/list', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't2-cwd-1', workDir)
        const ownSdkId = statusEv.params.meta.sdkSessionId
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't2-cwd-1', prompt: 'Seed turn for cwd filter' })
        await sidecar.waitForTurnEnd('t2-cwd-1', 10000, c)
        const list = await sidecar.request('claude.listSessions', { cwd: workDir, agentKind: 'agy' })
        assert.ok(list.some(s => s.sdkSessionId === ownSdkId))
        assert.equal(list.some(s => s.sdkSessionId === 'unrelated-cwd-session-001'), false)
        assert.equal(list.some(s => s.sdkSessionId === 'unrelated-cwd-session-002'), false)
      })
    })

    it('normalizes trailing slashes when matching cwd in listSessions', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't2-cwd-slash', workDir)
        const ownSdkId = statusEv.params.meta.sdkSessionId
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't2-cwd-slash', prompt: 'Seed turn for slash filter' })
        await sidecar.waitForTurnEnd('t2-cwd-slash', 10000, c)
        const withSlash = workDir.endsWith('/') ? workDir : `${workDir}/`
        const list = await sidecar.request('claude.listSessions', { cwd: withSlash, agentKind: 'agy' })
        assert.ok(list.some(s => s.sdkSessionId === ownSdkId), 'Trailing slash in cwd query should still match')
      })
    })

    it('returns empty array for empty or missing cwd without throwing', async () => {
      await withMockAgySidecar(async ({ sidecar }) => {
        const res1 = await sidecar.request('claude.listSessions', { cwd: '', agentKind: 'agy' })
        assert.deepEqual(res1, [])
        const res2 = await sidecar.request('claude.listSessions', { agentKind: 'agy' })
        assert.deepEqual(res2, [])
      })
    })

    it('isolates agy listSessions from claude listSessions', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        const { statusEv } = await startAgySession(sidecar, 't2-cwd-iso', workDir)
        const agySdkId = statusEv.params.meta.sdkSessionId
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't2-cwd-iso', prompt: 'Seed turn for agentKind isolation' })
        await sidecar.waitForTurnEnd('t2-cwd-iso', 10000, c)
        const claudeList = await sidecar.request('claude.listSessions', { cwd: workDir, agentKind: 'claude' })
        assert.equal(
          claudeList.some(s => s.sdkSessionId === agySdkId),
          false,
          'agentKind=claude must not return agy sessions',
        )
      })
    })

    it('normalizes returned entries with sdkSessionId, timestamp, preview, and messageCount', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await startAgySession(sidecar, 't2-cwd-shape', workDir)
        const c = sidecar.eventCursor()
        await sidecar.request('claude.sendMessage', { sessionId: 't2-cwd-shape', prompt: 'Normalize preview check' })
        await sidecar.waitForTurnEnd('t2-cwd-shape', 10000, c)

        const list = await sidecar.request('claude.listSessions', { cwd: workDir, agentKind: 'agy' })
        assert.ok(list.length >= 1)
        for (const entry of list) assertListSessionEntryShape(entry)
      })
    })
  })

  describe('2D. Worktree preset metadata & Rust routing contracts', () => {
    it('TS agy-agent-worktree preset requires git repo and groups into worktreeAgents', () => {
      runTsxCheck(`
        const { getAgentPreset, getVisiblePresets } = await importRepoModule<any>('renderer/src/types/agent-presets.ts')
        const { groupAgentPresetsForMenu } = await importRepoModule<any>('renderer/src/utils/agent-preset-menu.ts')
        const wt = getAgentPreset('agy-agent-worktree')
        assert.ok(wt, 'agy-agent-worktree missing')
        assert.equal(wt.backend, 'sdk')
        assert.equal(wt.needsGitRepo, true)
        const groups = groupAgentPresetsForMenu(getVisiblePresets(false))
        assert.ok(groups.worktreeAgents.some((p: any) => p.id === 'agy-agent-worktree'))
      `)
    })

    it('Rust agent.rs registers agy-agent and agy-agent-worktree and passes cargo agent unit tests', () => {
      const agentRs = readFileSync(resolve(REPO_ROOT, 'src-tauri/src/commands/agent.rs'), 'utf8')
      assert.ok(agentRs.includes('"agy-agent"'), 'agent.rs missing "agy-agent" preset')
      assert.ok(agentRs.includes('"agy-agent-worktree"'), 'agent.rs missing "agy-agent-worktree" preset')
      const out = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'commands::agent::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(out, /test result: ok/)
    })

    it('Rust claude.rs ClaudeRuntimeRouter handles agy presets and passes cargo claude unit tests', () => {
      const claudeRs = readFileSync(resolve(REPO_ROOT, 'src-tauri/src/commands/claude.rs'), 'utf8')
      assert.ok(
        claudeRs.includes('agy-agent') || claudeRs.includes('"agy"'),
        'claude.rs must handle agy presets/runtime routing',
      )
      const out = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'commands::claude::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(out, /test result: ok/)
    })

    it('Rust notification.rs maps agy presets to agent_kind "agy" and passes cargo notification unit tests', () => {
      const notifRs = readFileSync(resolve(REPO_ROOT, 'src-tauri/src/commands/notification.rs'), 'utf8')
      assert.ok(
        (notifRs.includes('agy-agent') || notifRs.includes('agy-')) && notifRs.includes('"agy"'),
        'notification.rs must map agy presets to "agy" agent_kind',
      )
      const out = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'commands::notification::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(out, /test result: ok/)
    })

    it('Rust remote_server.rs handles agy-agent presets and passes cargo remote_server unit tests', () => {
      const remoteRs = readFileSync(resolve(REPO_ROOT, 'src-tauri/src/remote_server.rs'), 'utf8')
      assert.ok(
        remoteRs.includes('agy-agent') || remoteRs.includes('"agy"') || remoteRs.includes('agy-'),
        'remote_server.rs must include agy presets in workspace summary / remote routing',
      )
      const out = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'remote_server::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(out, /test result: ok/)
    })
  })

  describe('2E. Non-regression for Claude (claude-code) and Codex (codex-agent)', () => {
    it('claude.getSupportedModels for claude-code still returns Claude models unaffected', async () => {
      await withMockAgySidecar(async ({ workDir, sidecar }) => {
        await sidecar.request('claude.startSession', {
          sessionId: 't2-nr-claude',
          options: { cwd: workDir, agentPreset: 'claude-code' },
        })
        const models = await sidecar.request('claude.getSupportedModels', {
          sessionId: 't2-nr-claude',
          agentPreset: 'claude-code',
        })
        assert.ok(Array.isArray(models) && models.length > 0)
        assert.ok(models.some(m => String(m.value).includes('claude-')), 'Expected Claude models for claude-code preset')
        assert.equal(models.some(m => String(m.value).includes('gemini-4-neon')), false, 'agy models must not leak into claude-code')
      })
    })

    it('claude-code session lifecycle does not spawn agy CLI', async () => {
      await withMockAgySidecar(async ({ mock, workDir, sidecar }) => {
        await sidecar.request('claude.startSession', {
          sessionId: 't2-nr-noagy',
          options: { cwd: workDir, agentPreset: 'claude-code', permissionMode: 'default' },
        })
        const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't2-nr-noagy' })
        assertSessionMetaShape(meta)
        assert.equal(existsSync(mock.envLogPath), false, 'claude-code session must never spawn agy')
      })
    })

    it('existing TS tests/codex-agent-defaults.test.ts continues passing', () => {
      const out = execFileSync('pnpm', ['run', 'test:codex-agent-defaults'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      assert.match(out, /passed/)
    })

    it('existing TS tests/workspace-sdk-session-owner.test.ts continues passing', () => {
      const out = execFileSync('pnpm', ['run', 'test:workspace-sdk-session-owner'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
      assert.match(out, /passed/)
    })

    it('Rust claude & notification unit tests continue passing', () => {
      const out1 = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'commands::claude::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(out1, /test result: ok/)
      const out2 = execFileSync(
        'cargo',
        ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', 'commands::notification::tests'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      )
      assert.match(out2, /test result: ok/)
    })
  })
})
