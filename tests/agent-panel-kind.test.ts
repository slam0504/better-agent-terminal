import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { AGENT_PRESETS } from '../renderer/src/types/agent-presets.ts'
import {
  isSdkPanelKind,
  resolvePanelKind,
  shouldSkipPtyCreation,
  type AgentPanelKind,
} from '../renderer/src/utils/agent-panel-kind.ts'

// Expected behavior derived from pre-refactor MainPanel.tsx and WorkspaceView.tsx
// across every preset declared in AGENT_PRESETS.
const EXPECTED_BY_PRESET: Record<string, { kind: AgentPanelKind; skipPty: boolean }> = {
  'claude-code': { kind: 'claude-sdk', skipPty: true },
  'claude-code-v2': { kind: 'claude-sdk', skipPty: true },
  'claude-code-worktree': { kind: 'claude-sdk', skipPty: true },
  'codex-agent': { kind: 'codex', skipPty: true },
  'codex-agent-worktree': { kind: 'codex', skipPty: true },
  'codex-fugu': { kind: 'codex', skipPty: false },
  'agy-agent': { kind: 'agy', skipPty: true },
  'agy-agent-worktree': { kind: 'agy', skipPty: true },
  'claude-cli': { kind: 'claude-cli', skipPty: true },
  'claude-cli-worktree': { kind: 'claude-cli', skipPty: true },
  'claude-channel': { kind: 'terminal', skipPty: true },
  'claude-cli-agent': { kind: 'terminal', skipPty: true },
  'codex-cli': { kind: 'terminal', skipPty: false },
  'agy-cli': { kind: 'terminal', skipPty: false },
  'none': { kind: 'terminal', skipPty: false },
}

async function main() {
  // 1. Explicit Agy, Codex, and Claude preset checks
  assert.equal(resolvePanelKind({ agentPreset: 'agy-agent' }), 'agy')
  assert.equal(resolvePanelKind({ agentPreset: 'agy-agent-worktree' }), 'agy')

  assert.equal(resolvePanelKind({ agentPreset: 'codex-agent' }), 'codex')
  assert.equal(resolvePanelKind({ agentPreset: 'codex-agent-worktree' }), 'codex')
  assert.equal(resolvePanelKind({ agentPreset: 'codex-fugu' }), 'codex')
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'codex-agent' }), true)
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'codex-agent-worktree' }), true)
  assert.equal(
    shouldSkipPtyCreation({ agentPreset: 'codex-fugu' }),
    false,
    'codex-fugu maps to codex panel kind like codex-agent, but preserves pre-refactor shouldSkipPtyCreation = false',
  )

  assert.equal(resolvePanelKind({ agentPreset: 'claude-code' }), 'claude-sdk')
  assert.equal(resolvePanelKind({ agentPreset: 'claude-code-v2' }), 'claude-sdk')
  assert.equal(resolvePanelKind({ agentPreset: 'claude-code-worktree' }), 'claude-sdk')
  assert.equal(resolvePanelKind({ agentPreset: 'claude-cli' }), 'claude-cli')
  assert.equal(resolvePanelKind({ agentPreset: 'claude-cli-worktree' }), 'claude-cli')

  // 2. Exhaustively check all AGENT_PRESETS against pre-refactor expectations
  for (const preset of AGENT_PRESETS) {
    const expected = EXPECTED_BY_PRESET[preset.id]
    assert.ok(expected, `missing expected mapping for AGENT_PRESETS entry "${preset.id}"`)
    assert.equal(
      resolvePanelKind({ agentPreset: preset.id }),
      expected.kind,
      `resolvePanelKind mismatch for preset "${preset.id}"`,
    )
    assert.equal(
      shouldSkipPtyCreation({ agentPreset: preset.id }),
      expected.skipPty,
      `shouldSkipPtyCreation mismatch for preset "${preset.id}"`,
    )
    if (preset.backend === 'sdk') {
      assert.equal(
        shouldSkipPtyCreation({ agentPreset: preset.id }),
        preset.id !== 'codex-fugu',
        preset.id === 'codex-fugu'
          ? 'codex-fugu preserves pre-refactor shouldSkipPtyCreation = false'
          : `SDK preset "${preset.id}" must skip PTY creation`,
      )
      assert.equal(
        isSdkPanelKind(resolvePanelKind({ agentPreset: preset.id })),
        true,
        `SDK preset "${preset.id}" must map to an SDK panel kind`,
      )
    }
  }
  assert.equal(
    Object.keys(EXPECTED_BY_PRESET).length,
    AGENT_PRESETS.length,
    'EXPECTED_BY_PRESET must stay in sync with AGENT_PRESETS',
  )

  // 3. Unsupported future-host preset
  assert.equal(
    resolvePanelKind({ agentPreset: undefined, unsupportedAgentPreset: 'future-agent' }),
    'unsupported',
  )
  assert.equal(
    shouldSkipPtyCreation({ agentPreset: undefined, unsupportedAgentPreset: 'future-agent' }),
    true,
  )
  // Empty / whitespace unsupportedAgentPreset must not trigger unsupported panel
  assert.equal(resolvePanelKind({ agentPreset: undefined, unsupportedAgentPreset: '' }), 'terminal')
  assert.equal(resolvePanelKind({ agentPreset: undefined, unsupportedAgentPreset: '   ' }), 'terminal')
  assert.equal(shouldSkipPtyCreation({ agentPreset: undefined, unsupportedAgentPreset: '' }), false)

  // 4. Plain terminals (`none` / `undefined`)
  assert.equal(resolvePanelKind({ agentPreset: 'none' }), 'terminal')
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'none' }), false)
  assert.equal(resolvePanelKind({}), 'terminal')
  assert.equal(shouldSkipPtyCreation({}), false)

  // 5. CLI / PTY / Worker edge cases for shouldSkipPtyCreation
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'agy-cli' }), false, 'agy-cli uses generic PTY')
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'codex-cli' }), false, 'codex-cli uses generic PTY')
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'claude-cli' }), true, 'claude-cli owns its PTY')
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'claude-cli-worktree' }), true)
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'claude-cli-agent' }), true)
  assert.equal(shouldSkipPtyCreation({ agentPreset: 'claude-channel' }), true)
  assert.equal(shouldSkipPtyCreation({ procfilePath: '/repo/Procfile' }), true, 'worker procfile skips shell PTY')
  assert.equal(
    shouldSkipPtyCreation({ procfilePath: '/repo/Procfile', agentPreset: 'codex-fugu' }),
    true,
    'worker procfile takes precedence over codex-fugu in shouldSkipPtyCreation',
  )
  assert.equal(
    resolvePanelKind({ procfilePath: '/repo/Procfile', unsupportedAgentPreset: 'future-agent' }),
    'terminal',
    'procfile worker takes precedence over unsupportedAgentPreset in resolvePanelKind',
  )
  assert.equal(
    shouldSkipPtyCreation({ procfilePath: '/repo/Procfile', unsupportedAgentPreset: 'future-agent' }),
    true,
  )

  // 6. isSdkPanelKind coverage
  assert.equal(isSdkPanelKind('codex'), true)
  assert.equal(isSdkPanelKind('agy'), true)
  assert.equal(isSdkPanelKind('claude-sdk'), true)
  assert.equal(isSdkPanelKind('claude-cli'), false)
  assert.equal(isSdkPanelKind('unsupported'), false)
  assert.equal(isSdkPanelKind('terminal'), false)

  // 7. Locale coverage for unsupported tab placeholder
  for (const locale of ['en', 'zh-TW', 'zh-CN', 'ja']) {
    const raw = await readFile(`renderer/src/locales/${locale}.json`, 'utf8')
    const json = JSON.parse(raw) as { terminal?: Record<string, string> }
    assert.ok(json.terminal?.unsupportedPresetNotice, `${locale}.json missing terminal.unsupportedPresetNotice`)
    assert.ok(json.terminal?.unsupportedPresetDetail, `${locale}.json missing terminal.unsupportedPresetDetail`)
  }
  const zhTw = JSON.parse(await readFile('renderer/src/locales/zh-TW.json', 'utf8')) as {
    terminal?: Record<string, string>
  }
  assert.equal(zhTw.terminal?.unsupportedPresetNotice, '此分頁由較新版 Host 建立，請升級 BAT')

  // 8. Wiring check in MainPanel.tsx and WorkspaceView.tsx
  const mainPanelSource = await readFile('renderer/src/components/MainPanel.tsx', 'utf8')
  assert.match(mainPanelSource, /resolvePanelKind\(terminal\)/)
  assert.match(mainPanelSource, /panelKind === 'unsupported'/)
  assert.match(mainPanelSource, /terminal\.unsupportedPresetNotice/)

  const workspaceViewSource = await readFile('renderer/src/components/WorkspaceView.tsx', 'utf8')
  assert.match(workspaceViewSource, /shouldSkipPtyCreation\(terminal\)/)
  assert.match(workspaceViewSource, /shouldSkipPtyCreation\(agentTerminal\)/)
  assert.match(workspaceViewSource, /resolvePanelKind\(terminal\)/)
  assert.match(workspaceViewSource, /isSdkPanelKind\(panelKind\)\s*&&\s*terminal\?\.agentPreset\s*!==\s*'codex-fugu'/)
  assert.match(workspaceViewSource, /isSdkPanelKind\(panelKind\)\s*&&\s*terminal\.agentPreset\s*!==\s*'codex-fugu'/)

  console.log('agent panel kind: passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
