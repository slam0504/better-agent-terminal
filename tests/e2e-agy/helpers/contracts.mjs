import assert from 'node:assert/strict'

export const AGY_PRESET_IDS = ['agy-agent', 'agy-agent-worktree', 'agy-cli']

export const AGY_BASE_MODELS = [
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-4-hydrogen',
  'gemini-pro-orchestrator-neon',
  'gemini-pro-orchestrator',
  'gemini-pro-orchestrator-argon',
  'gemini-3.8-flash',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'gpt-oss-120b-medium',
]

export const AGY_CONTEXT_WINDOW = 1048576

export const SESSION_META_NUMERIC_KEYS = [
  'totalCost',
  'inputTokens',
  'outputTokens',
  'durationMs',
  'numTurns',
  'contextWindow',
  'maxOutputTokens',
  'contextTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'totalInputTokens',
  'totalOutputTokens',
]

export const SESSION_META_REQUIRED_KEYS = [
  'permissionMode',
  'model',
  'effort',
  'sdkSessionId',
  'cwd',
  ...SESSION_META_NUMERIC_KEYS,
  'isStreaming',
  'runtimeStatus',
  'runtimeMessage',
  'runtimeStatusStartedAt',
]

export function assertSessionMetaShape(meta, label = 'sessionMeta') {
  assert.ok(meta && typeof meta === 'object', `${label}: expected object meta, got ${typeof meta}`)
  for (const key of SESSION_META_REQUIRED_KEYS) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(meta, key),
      `${label}: missing required key "${key}"`,
    )
  }
  assert.equal(typeof meta.permissionMode, 'string', `${label}: permissionMode must be string`)
  assert.ok(meta.model === null || typeof meta.model === 'string', `${label}: model must be string|null`)
  assert.ok(meta.effort === null || typeof meta.effort === 'string', `${label}: effort must be string|null`)
  assert.ok(meta.sdkSessionId === null || typeof meta.sdkSessionId === 'string', `${label}: sdkSessionId must be string|null`)
  assert.ok(meta.cwd === null || typeof meta.cwd === 'string', `${label}: cwd must be string|null`)
  assert.equal(typeof meta.isStreaming, 'boolean', `${label}: isStreaming must be boolean`)

  for (const numKey of SESSION_META_NUMERIC_KEYS) {
    assert.equal(
      typeof meta[numKey],
      'number',
      `${label}: ${numKey} must be number (got ${typeof meta[numKey]}: ${meta[numKey]})`,
    )
    assert.ok(Number.isFinite(meta[numKey]), `${label}: ${numKey} must be finite`)
  }
}

export function assertClaudeEventPayload(eventName, params) {
  assert.ok(params && typeof params === 'object', `${eventName}: params must be object`)
  assert.equal(typeof params.sessionId, 'string', `${eventName}: params.sessionId must be string`)
  assert.ok(params.sessionId.length > 0, `${eventName}: params.sessionId must be non-empty`)

  switch (eventName) {
    case 'claude:message': {
      const m = params.message
      assert.ok(m && typeof m === 'object', 'claude:message: missing message object')
      assert.ok(['user', 'assistant', 'system'].includes(m.role), `claude:message: unexpected role ${m.role}`)
      assert.ok(typeof m.content === 'string' || Array.isArray(m.content), 'claude:message: content must be string or array')
      assert.equal(typeof m.id, 'string', 'claude:message: id must be string')
      assert.equal(typeof m.timestamp, 'number', 'claude:message: timestamp must be number')
      break
    }
    case 'claude:stream': {
      const d = params.data
      assert.ok(d && typeof d === 'object', 'claude:stream: missing data object')
      assert.ok(
        typeof d.text === 'string' || typeof d.thinking === 'string',
        'claude:stream: data must contain text or thinking string',
      )
      break
    }
    case 'claude:tool-use': {
      const tc = params.toolCall
      assert.ok(tc && typeof tc === 'object', 'claude:tool-use: missing toolCall object')
      assert.equal(typeof tc.id, 'string', 'claude:tool-use: toolCall.id must be string')
      assert.equal(typeof tc.toolName, 'string', 'claude:tool-use: toolCall.toolName must be string')
      assert.equal(typeof tc.status, 'string', 'claude:tool-use: toolCall.status must be string')
      break
    }
    case 'claude:tool-result': {
      const r = params.result
      assert.ok(r && typeof r === 'object', 'claude:tool-result: missing result object')
      assert.equal(typeof r.id, 'string', 'claude:tool-result: result.id must be string')
      assert.ok(['completed', 'error'].includes(r.status), `claude:tool-result: unexpected status ${r.status}`)
      break
    }
    case 'claude:status': {
      assertSessionMetaShape(params.meta, 'claude:status.meta')
      break
    }
    case 'claude:result': {
      const r = params.result
      assert.ok(r && typeof r === 'object', 'claude:result: missing result object')
      assert.equal(typeof r.subtype, 'string', 'claude:result: result.subtype must be string')
      break
    }
    case 'claude:turn-end': {
      const p = params.payload
      assert.ok(p && typeof p === 'object', 'claude:turn-end: missing payload object')
      assert.ok(
        ['completed', 'interrupted', 'aborted', 'error'].includes(p.reason),
        `claude:turn-end: unexpected reason ${p.reason}`,
      )
      break
    }
    case 'claude:permission-request': {
      const d = params.data
      assert.ok(d && typeof d === 'object', 'claude:permission-request: missing data object')
      assert.equal(typeof d.toolUseId, 'string', 'claude:permission-request: data.toolUseId must be string')
      assert.equal(typeof d.toolName, 'string', 'claude:permission-request: data.toolName must be string')
      break
    }
    case 'claude:permission-resolved': {
      assert.equal(typeof params.toolUseId, 'string', 'claude:permission-resolved: toolUseId must be string')
      break
    }
    case 'claude:history': {
      const items = Object.prototype.hasOwnProperty.call(params, 'items') ? params.items : params.payload
      assert.ok(Array.isArray(items), 'claude:history: expected items or payload array')
      break
    }
    case 'claude:resume-loading': {
      const loading = Object.prototype.hasOwnProperty.call(params, 'loading') ? params.loading : params.payload
      assert.equal(typeof loading, 'boolean', 'claude:resume-loading: expected boolean loading/payload')
      break
    }
    case 'claude:modeChange': {
      assert.equal(typeof params.mode, 'string', 'claude:modeChange: mode must be string')
      break
    }
    case 'claude:commands': {
      assert.ok(Array.isArray(params.commands), 'claude:commands: commands must be array')
      break
    }
    case 'claude:error': {
      assert.equal(typeof params.error, 'string', 'claude:error: error must be string')
      break
    }
    case 'claude:session-reset': {
      break
    }
    case 'claude:worktree-info': {
      assert.ok(params.payload === null || typeof params.payload === 'object', 'claude:worktree-info: payload must be object|null')
      break
    }
    default:
      break
  }
}

export function assertListSessionEntryShape(entry, label = 'listSessionEntry') {
  assert.ok(entry && typeof entry === 'object', `${label}: expected object`)
  assert.equal(typeof entry.sdkSessionId, 'string', `${label}: sdkSessionId must be string`)
  assert.ok(entry.sdkSessionId.length > 0, `${label}: sdkSessionId must be non-empty`)
  assert.ok(
    typeof entry.timestamp === 'number' || typeof entry.timestamp === 'string',
    `${label}: timestamp must be number|string`,
  )
  assert.equal(typeof entry.preview, 'string', `${label}: preview must be string`)
  assert.equal(typeof entry.messageCount, 'number', `${label}: messageCount must be number`)
}

export function assertPresetMetadataShape(preset, label = 'preset') {
  assert.ok(preset && typeof preset === 'object', `${label}: expected object`)
  assert.equal(typeof preset.id, 'string', `${label}: id must be string`)
  assert.equal(typeof preset.name, 'string', `${label}: name must be string`)
  assert.equal(typeof preset.icon, 'string', `${label}: icon must be string`)
  assert.equal(typeof preset.color, 'string', `${label}: color must be string`)
  if (preset.id !== 'none') {
    assert.ok(['sdk', 'channel', 'cli', 'pty'].includes(preset.backend), `${label}: invalid backend ${preset.backend}`)
  }
}
