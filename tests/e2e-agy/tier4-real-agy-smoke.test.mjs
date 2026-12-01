import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnSidecar } from './helpers/sidecar-client.mjs'
import { detectLocalAgyBinary, checkMilestoneReadiness } from './helpers/readiness.mjs'
import {
  assertClaudeEventPayload,
  assertListSessionEntryShape,
  assertSessionMetaShape,
} from './helpers/contracts.mjs'

function annotateRealAgyFailure(err, sidecar) {
  const readiness = checkMilestoneReadiness()
  const stderr = sidecar ? sidecar.stderr : ''
  const rawMsg = err instanceof Error ? err.message : String(err)
  const hints = []
  if (!readiness.M1.ready) {
    hints.push('M1 (Node Sidecar agy ACP runtime) is NOT LANDED yet.')
  }
  if (
    rawMsg.includes('installation_id')
    || rawMsg.includes('operation not permitted')
    || stderr.includes('installation_id')
    || stderr.includes('operation not permitted')
  ) {
    hints.push('Seatbelt sandbox appears to block ~/.gemini/antigravity-cli/installation_id (run outside sandbox for live agy tests).')
  }
  if (hints.length === 0) return err
  return new Error(`${rawMsg}\n[Diagnostic Hint] ${hints.join(' ')}`)
}

async function withLiveSidecar(fn) {
  const localAgy = detectLocalAgyBinary()
  assert.ok(localAgy.found, `Local agy CLI not found at /Users/eason/.local/bin/agy or PATH`)
  const workDir = mkdtempSync(join(tmpdir(), 'bat-e2e-t4-live-'))
  // Preserve unmodified HOME for local auth reuse (~/.gemini/antigravity-cli & Keychain)
  const sidecar = spawnSidecar({
    env: {
      HOME: process.env.HOME,
      PATH: `${process.env.PATH || ''}:/Users/eason/.local/bin`,
      BAT_AGY_PATH: undefined,
      BAT_SIDECAR_AGY_BIN: undefined,
    },
  })
  try {
    return await fn({ localAgy, workDir, sidecar })
  } catch (err) {
    throw annotateRealAgyFailure(err, sidecar)
  } finally {
    await sidecar.close()
    rmSync(workDir, { recursive: true, force: true })
  }
}

async function startLiveSession(sidecar, sessionId, cwd, overrides = {}) {
  const cursor = sidecar.eventCursor()
  const res = await sidecar.request('claude.startSession', {
    sessionId,
    options: {
      cwd,
      agentPreset: 'agy-agent',
      permissionMode: 'default',
      ...overrides,
    },
  }, 60000)
  assert.equal(res?.ok, true)
  const statusEv = await sidecar.waitForEvent(
    'claude:status',
    p => p?.sessionId === sessionId && Boolean(p?.meta?.sdkSessionId),
    10000,
    cursor,
  )
  return { res, statusEv, cursor }
}

describe('Tier 4 — Real Local agy CLI Smoke Suite', () => {
  it('1. Live discovery & local auth reuse (getAccountInfo, getSupportedModels, getSupportedEfforts)', async () => {
    await withLiveSidecar(async ({ workDir, sidecar }) => {
      await startLiveSession(sidecar, 't4-live-disc', workDir)

      const account = await sidecar.request('claude.getAccountInfo', {
        sessionId: 't4-live-disc',
        agentPreset: 'agy-agent',
      }, 30000)
      assert.ok(account && typeof account === 'object', 'Expected live Antigravity account/tier info without login prompt')

      const models = await sidecar.request('claude.getSupportedModels', {
        sessionId: 't4-live-disc',
        agentPreset: 'agy-agent',
      }, 30000)
      assert.ok(Array.isArray(models) && models.length > 0, 'Expected live agy supported models')

      const efforts = await sidecar.request('claude.getSupportedEfforts', {
        sessionId: 't4-live-disc',
        agentPreset: 'agy-agent',
      }, 30000)
      assert.ok(Array.isArray(efforts) && efforts.length >= 3, 'Expected live agy supported efforts')

      await sidecar.request('claude.stopSession', { sessionId: 't4-live-disc' })
    })
  })

  it('2. Live multi-turn conversation retaining context + tool-use on temp token file', async () => {
    await withLiveSidecar(async ({ workDir, sidecar }) => {
      const token = 'BAT-AGY-E2E-TOKEN-7391'
      writeFileSync(join(workDir, 'probe.txt'), `${token}\n`, 'utf8')

      const { statusEv } = await startLiveSession(sidecar, 't4-live-multi', workDir, {
        permissionMode: 'acceptEdits',
      })
      assertSessionMetaShape(statusEv.params.meta)

      const c1 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't4-live-multi',
        prompt: 'Read probe.txt in the current directory and reply with ONLY the exact token inside it.',
      }, 60000)
      const end1 = await sidecar.waitForTurnEnd('t4-live-multi', 90000, c1)
      assert.equal(end1.params.payload.reason, 'completed')

      const ev1 = sidecar.eventsFor('t4-live-multi', c1)
      const toolUse = ev1.find(e => e.name === 'claude:tool-use')
      assert.ok(toolUse, 'Expected at least one claude:tool-use while reading probe.txt')
      assertClaudeEventPayload('claude:tool-use', toolUse.params)
      const reply1 = ev1
        .filter(e => e.name === 'claude:message' && e.params.message.role === 'assistant')
        .map(e => String(e.params.message.content))
        .join('\n')
      assert.ok(reply1.includes(token), `Expected token ${token} in live turn 1 reply, got: ${reply1}`)

      const c2 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't4-live-multi',
        prompt: 'What exact token was in probe.txt? Reply with ONLY the token.',
      }, 60000)
      const end2 = await sidecar.waitForTurnEnd('t4-live-multi', 90000, c2)
      assert.equal(end2.params.payload.reason, 'completed')
      const reply2 = sidecar.eventsFor('t4-live-multi', c2)
        .filter(e => e.name === 'claude:message' && e.params.message.role === 'assistant')
        .map(e => String(e.params.message.content))
        .join('\n')
      assert.ok(reply2.includes(token), `Expected context recall of ${token} in turn 2, got: ${reply2}`)

      await sidecar.request('claude.stopSession', { sessionId: 't4-live-multi' })
    })
  })

  it('3. Live model / effort / permission mode switch', async () => {
    await withLiveSidecar(async ({ workDir, sidecar }) => {
      const { statusEv } = await startLiveSession(sidecar, 't4-live-switch', workDir)
      const initialModel = statusEv.params.meta.model

      const models = await sidecar.request('claude.getSupportedModels', {
        sessionId: 't4-live-switch',
        agentPreset: 'agy-agent',
      }, 30000)
      assert.ok(Array.isArray(models) && models.length > 0, 'Expected live agy supported models')
      const targetModelObj =
        models.find(m => m.value !== initialModel && !String(m.value).startsWith('gpt-oss-'))
        || models.find(m => m.value !== initialModel)
        || models[0]
      const targetModel = targetModelObj.value

      assert.equal(
        await sidecar.request('claude.setModel', { sessionId: 't4-live-switch', model: targetModel }, 30000),
        true,
      )
      const efforts = await sidecar.request('claude.getSupportedEfforts', {
        sessionId: 't4-live-switch',
        agentPreset: 'agy-agent',
      }, 30000)
      let targetEffort = null
      if (Array.isArray(efforts) && efforts.length > 0) {
        targetEffort = efforts.includes('low') ? 'low' : efforts[0]
        assert.equal(
          await sidecar.request('claude.setEffort', { sessionId: 't4-live-switch', effort: targetEffort }, 30000),
          true,
        )
      }
      assert.equal(
        await sidecar.request('claude.setPermissionMode', { sessionId: 't4-live-switch', mode: 'plan' }, 30000),
        true,
      )

      const meta = await sidecar.request('claude.getSessionMeta', { sessionId: 't4-live-switch' })
      assertSessionMetaShape(meta)
      assert.equal(meta.model, targetModel)
      if (targetEffort) {
        assert.equal(meta.effort, targetEffort)
      }
      assert.equal(meta.permissionMode, 'plan')

      await sidecar.request('claude.stopSession', { sessionId: 't4-live-switch' })
    })
  })

  it('4. Live listSessions (cwd filter) + resumeSession + continuation', async () => {
    await withLiveSidecar(async ({ workDir, sidecar }) => {
      const { statusEv } = await startLiveSession(sidecar, 't4-live-res1', workDir)
      const sdkId = statusEv.params.meta.sdkSessionId

      const c1 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't4-live-res1',
        prompt: 'Remember codeword LIVE-PINEAPPLE-42 and reply ONLY with OK.',
      }, 60000)
      await sidecar.waitForTurnEnd('t4-live-res1', 90000, c1)
      await sidecar.request('claude.stopSession', { sessionId: 't4-live-res1' })

      const listed = await sidecar.request('claude.listSessions', { cwd: workDir, agentKind: 'agy' }, 30000)
      assert.ok(Array.isArray(listed))
      assert.ok(listed.some(s => s.sdkSessionId === sdkId), 'Created live session must appear in cwd-filtered listSessions')
      for (const entry of listed) assertListSessionEntryShape(entry)

      const c2 = sidecar.eventCursor()
      const resumed = await sidecar.request('claude.resumeSession', {
        sessionId: 't4-live-res2',
        sdkSessionId: sdkId,
        options: { cwd: workDir, agentPreset: 'agy-agent' },
      }, 60000)
      assert.equal(resumed.ok, true)
      await sidecar.waitForEvent('claude:history', p => p?.sessionId === 't4-live-res2', 60000, c2)

      const c3 = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't4-live-res2',
        prompt: 'What was the codeword? Reply with ONLY the codeword.',
      }, 60000)
      await sidecar.waitForTurnEnd('t4-live-res2', 90000, c3)
      const reply3 = sidecar.eventsFor('t4-live-res2', c3)
        .filter(e => e.name === 'claude:message' && e.params.message.role === 'assistant')
        .map(e => String(e.params.message.content))
        .join('\n')
      assert.ok(reply3.includes('LIVE-PINEAPPLE-42'), `Expected resumed codeword in reply: ${reply3}`)

      await sidecar.request('claude.stopSession', { sessionId: 't4-live-res2' })
    })
  })

  it('5. Live clean interruptTurn / stopSession and Claude/Codex routing unaffected', async () => {
    await withLiveSidecar(async ({ workDir, sidecar }) => {
      await startLiveSession(sidecar, 't4-live-int', workDir)
      const c = sidecar.eventCursor()
      await sidecar.request('claude.sendMessage', {
        sessionId: 't4-live-int',
        prompt: 'Write a 400-word essay on distributed systems reliability.',
      }, 60000)
      await sidecar.waitForEvent('claude:stream', p => p?.sessionId === 't4-live-int', 60000, c)

      const intRes = await sidecar.request('claude.interruptTurn', { sessionId: 't4-live-int' }, 30000)
      assert.equal(intRes.ok, true)
      const endEv = await sidecar.waitForTurnEnd('t4-live-int', 30000, c)
      assert.ok(['interrupted', 'aborted', 'completed'].includes(endEv.params.payload.reason))

      const stopRes = await sidecar.request('claude.stopSession', { sessionId: 't4-live-int' }, 30000)
      assert.equal(stopRes.ok, true)

      // Verify Claude routing unaffected in the same sidecar
      const claudeModels = await sidecar.request('claude.getSupportedModels', {
        sessionId: 't4-live-claude-check',
        agentPreset: 'claude-code',
      })
      assert.ok(Array.isArray(claudeModels) && claudeModels.some(m => String(m.value).includes('claude-')))
      assert.equal(claudeModels.some(m => String(m.value).includes('gemini-4-neon')), false)
    })
  })
})
