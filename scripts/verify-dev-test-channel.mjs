#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export const RUST_SMOKE_TESTS = [
  'dev_test_channel::server::tests::health_endpoint_succeeds_with_valid_bearer_token',
  'dev_test_channel::server::tests::rejects_missing_wrong_and_malformed_authorization_with_401',
  'dev_test_channel::tests::start_with_logger_end_to_end_writes_0600_info_and_never_logs_real_token',
  'dev_test_channel::tests::start_with_logger_rejects_when_pre_init_snapshot_saw_missing_dir',
  'dev_test_channel::routes::tests::positive_routes_return_200_with_expected_payload',
  'dev_test_channel::routes::tests::query_accepts_selector_or_target_and_rejects_empty_object',
]

const REQUIRED_BUNDLE_SYMBOLS = [
  'profiles_url_input',
  'add_menu_claude_agent',
  'settings_token_field',
  'claude-input',
]

function resolveCargoTargetDir(env) {
  return env.CARGO_TARGET_DIR
    ? path.resolve(repoRoot, env.CARGO_TARGET_DIR)
    : path.join(repoRoot, 'src-tauri', 'target')
}

function resolveDebugBinaryPath(env) {
  const targetDir = resolveCargoTargetDir(env)
  const exeName = process.platform === 'win32'
    ? 'better-agent-terminal.exe'
    : 'better-agent-terminal'
  return path.join(targetDir, 'debug', exeName)
}

function seedIsolatedSettings(dataDir) {
  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({
      codexUnifiedAccounts: false,
      codexSharedHome: path.join(dataDir, 'codex-home'),
      remoteServerAutoStart: false,
    }),
    'utf8',
  )
}

async function terminateChild(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  await new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      resolve()
    }

    child.once('exit', finish)
    child.once('close', finish)

    try {
      child.kill('SIGTERM')
    } catch {
      finish()
      return
    }

    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL')
        } catch {
          // Process may have exited between check and kill.
        }
      }
      setTimeout(finish, 250)
    }, timeoutMs)
  })
}

async function pollUntil(description, timeoutMs, intervalMs, fn) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() <= deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (err) {
      lastError = err
    }
    await delay(intervalMs)
  }
  const detail = lastError instanceof Error ? `: ${lastError.message}` : ''
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${description}${detail}`)
}

async function requestJson(baseUrl, routePath, { method = 'GET', token = null, body = undefined } = {}) {
  const headers = {}
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const response = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = { raw: text }
  }
  return { status: response.status, body: json }
}

function spawnBatInstance(binaryPath, env, trackedChildren) {
  const child = spawn(binaryPath, [], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  trackedChildren.add(child)

  let stderrTail = ''
  const appendLog = (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000)
  }
  child.stdout?.on('data', appendLog)
  child.stderr?.on('data', appendLog)
  child.once('exit', () => {
    trackedChildren.delete(child)
  })

  return {
    child,
    getLogs: () => stderrTail,
  }
}

async function runRealTauriWebviewReactE2E(baseEnv) {
  const buildResult = spawnSync(
    'cargo',
    [
      'build',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      '--features',
      'tauri/custom-protocol,dev-test-channel',
      '--bin',
      'better-agent-terminal',
    ],
    {
      cwd: repoRoot,
      env: baseEnv,
      encoding: 'utf8',
    },
  )
  if (buildResult.error) {
    throw buildResult.error
  }
  if (buildResult.status !== 0) {
    throw new Error(
      (buildResult.stderr || buildResult.stdout || `cargo build exited with ${buildResult.status}`).trim(),
    )
  }

  const binaryPath = resolveDebugBinaryPath(baseEnv)
  assert.equal(
    fs.existsSync(binaryPath),
    true,
    `Expected compiled better-agent-terminal binary at ${binaryPath}`,
  )

  const posDir = fs.mkdtempSync(path.join(repoRoot, '.tmp-dev-test-channel-smoke-pos-'))
  const negDir = fs.mkdtempSync(path.join(repoRoot, '.tmp-dev-test-channel-smoke-neg-'))
  seedIsolatedSettings(posDir)
  seedIsolatedSettings(negDir)

  const trackedChildren = new Set()

  try {
    // 1. Positive real E2E against isolated posDir
    const posEnv = {
      ...baseEnv,
      BAT_TAURI_DATA_DIR: posDir,
      BAT_SIDECAR_DATA_DIR: posDir,
      CODEX_HOME: path.join(posDir, 'codex-home'),
      BAT_DEV_TEST_CHANNEL: '1',
      BAT_REMOTE_SERVER_AUTOSTART: '0',
    }

    const posProc = spawnBatInstance(binaryPath, posEnv, trackedChildren)
    const infoPath = path.join(posDir, 'dev-test-channel.json')

    const info = await pollUntil('dev-test-channel.json', 15000, 100, () => {
      if (posProc.child.exitCode !== null) {
        throw new Error(
          `better-agent-terminal exited early (${posProc.child.exitCode}): ${posProc.getLogs()}`,
        )
      }
      if (!fs.existsSync(infoPath)) return null
      const raw = fs.readFileSync(infoPath, 'utf8').trim()
      if (!raw) return null
      return JSON.parse(raw)
    })

    if (process.platform !== 'win32') {
      const mode = fs.statSync(infoPath).mode & 0o777
      assert.equal(mode, 0o600, `Expected dev-test-channel.json mode 0600, got ${mode.toString(8)}`)
    }
    if (info.host !== undefined) {
      assert.equal(info.host, '127.0.0.1', 'dev-test-channel.json host must be 127.0.0.1')
    }
    assert.equal(
      Number.isInteger(info.port) && info.port > 0,
      true,
      `Expected positive integer port in dev-test-channel.json, got ${info.port}`,
    )
    assert.equal(
      typeof info.token === 'string' && info.token.length === 64,
      true,
      'Expected 64-char token in dev-test-channel.json',
    )

    const baseUrl = `http://127.0.0.1:${info.port}`

    const unauthHealth = await requestJson(baseUrl, '/v1/health')
    assert.equal(unauthHealth.status, 401, 'GET /v1/health without Authorization must return 401')

    await pollUntil('bridgeReady === true on /v1/health', 20000, 200, async () => {
      if (posProc.child.exitCode !== null) {
        throw new Error(
          `better-agent-terminal exited before bridgeReady (${posProc.child.exitCode}): ${posProc.getLogs()}`,
        )
      }
      const res = await requestJson(baseUrl, '/v1/health', { token: info.token })
      assert.equal(res.status, 200, `Expected 200 from /v1/health, got ${res.status}`)
      return res.body?.bridgeReady === true ? res.body : null
    })

    const statusRes = await requestJson(baseUrl, '/v1/status', { token: info.token })
    assert.equal(statusRes.status, 200, `Expected 200 from /v1/status, got ${statusRes.status}`)
    assert.equal(
      Array.isArray(statusRes.body?.windows)
        && statusRes.body.windows.some((win) => win?.label === 'main'),
      true,
      `Expected main window in /v1/status, got ${JSON.stringify(statusRes.body)}`,
    )
    assert.equal(
      Boolean(statusRes.body?.panel && typeof statusRes.body.panel === 'object'),
      true,
      `Expected panel object in /v1/status, got ${JSON.stringify(statusRes.body)}`,
    )

    await pollUntil('sidebar-settings mounted in real DOM', 5000, 150, async () => {
      const res = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { selector: "[data-testid='sidebar-settings']" },
      })
      if (res.status === 200 && res.body?.found === true) return res.body
      return null
    })

    const clickSettingsRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'sidebar_settings' },
    })
    assert.equal(clickSettingsRes.status, 200)
    assert.equal(clickSettingsRes.body?.ok, true)

    await pollUntil('click settings_tab_remote', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/click', {
        method: 'POST',
        token: info.token,
        body: { target: 'settings_tab_remote' },
      })
      return res.status === 200 && res.body?.ok === true ? res.body : null
    })

    await pollUntil('query settings_remote_port by target', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { target: 'settings_remote_port' },
      })
      return res.status === 200 && res.body?.found === true ? res.body : null
    })

    const setPortRes = await requestJson(baseUrl, '/v1/set-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'settings_remote_port', value: '19888' },
    })
    assert.equal(setPortRes.status, 200)
    assert.equal(setPortRes.body?.ok, true)

    const getPortRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'settings_remote_port' },
    })
    assert.equal(getPortRes.status, 200)
    assert.equal(getPortRes.body?.redacted, false)
    assert.equal(getPortRes.body?.value, '19888')

    const closeSettingsRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'panel_close' },
    })
    assert.equal(closeSettingsRes.status, 200)
    assert.equal(closeSettingsRes.body?.ok, true)

    await pollUntil('click sidebar_profiles', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/click', {
        method: 'POST',
        token: info.token,
        body: { target: 'sidebar_profiles' },
      })
      return res.status === 200 && res.body?.ok === true ? res.body : null
    })

    await pollUntil('click profiles_add_remote', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/click', {
        method: 'POST',
        token: info.token,
        body: { target: 'profiles_add_remote' },
      })
      return res.status === 200 && res.body?.ok === true ? res.body : null
    })

    await pollUntil('set-value profiles_name_input', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/set-value', {
        method: 'POST',
        token: info.token,
        body: { target: 'profiles_name_input', value: 'e2e-smoke-profile' },
      })
      return res.status === 200 && res.body?.ok === true ? res.body : null
    })

    const getNameRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'profiles_name_input' },
    })
    assert.equal(getNameRes.status, 200)
    assert.equal(getNameRes.body?.redacted, false)
    assert.equal(getNameRes.body?.value, 'e2e-smoke-profile')

    const smokeSecretToken = 'smoke_secret_token_999'
    const smokeConnUrl = `wss://127.0.0.1:18875/?token=${smokeSecretToken}&fp=SHA256:abcdef123456`
    const setConnUrlRes = await requestJson(baseUrl, '/v1/set-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'profiles_url_input', value: smokeConnUrl },
    })
    assert.equal(setConnUrlRes.status, 200)
    assert.equal(setConnUrlRes.body?.ok, true)

    const getHostRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'profiles_host_input' },
    })
    assert.equal(getHostRes.status, 200)
    assert.equal(getHostRes.body?.redacted, false)
    assert.equal(getHostRes.body?.value, '127.0.0.1')

    const getParsedPortRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'profiles_port_input' },
    })
    assert.equal(getParsedPortRes.status, 200)
    assert.equal(getParsedPortRes.body?.redacted, false)
    assert.equal(getParsedPortRes.body?.value, '18875')

    const getClearedUrlRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'profiles_url_input' },
    })
    assert.equal(getClearedUrlRes.status, 200)
    assert.equal(getClearedUrlRes.body?.redacted, false)
    assert.equal(getClearedUrlRes.body?.value, '')

    const getSecretRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'profiles_token_input' },
    })
    assert.equal(getSecretRes.status, 200)
    assert.equal(getSecretRes.body?.redacted, true)
    assert.equal(getSecretRes.body?.value, '***')
    assert.equal(
      JSON.stringify(getSecretRes.body).includes(smokeSecretToken),
      false,
      'get-value response must never contain sensitive plaintext',
    )

    // Close ProfilePanel, create a workspace in posDir, open a Claude Agent tab,
    // and exercise real ClaudeAgentPanel.tsx onInput -> inputValueRef -> handleSend
    // with "/ac off" ($0.00 local intercept, zero API/CLI spawn).
    const closeProfilesRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'panel_close' },
    })
    assert.equal(closeProfilesRes.status, 200)
    assert.equal(closeProfilesRes.body?.ok, true)

    const e2eWorkspaceDir = path.join(posDir, 'e2e-workspace')
    fs.mkdirSync(path.join(e2eWorkspaceDir, 'e2e-dir-marker'), { recursive: true })

    await pollUntil('click sidebar_add_workspace', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/click', {
        method: 'POST',
        token: info.token,
        body: { target: 'sidebar_add_workspace' },
      })
      return res.status === 200 && res.body?.ok === true ? res.body : null
    })

    await pollUntil('folderpicker initial loadDir complete', 5000, 100, async () => {
      const pathRes = await requestJson(baseUrl, '/v1/get-value', {
        method: 'POST',
        token: info.token,
        body: { target: 'folderpicker_path_input' },
      })
      if (pathRes.status !== 200 || typeof pathRes.body?.value !== 'string' || !pathRes.body.value) {
        return null
      }
      const goRes = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { target: 'folderpicker_go' },
      })
      return goRes.status === 200 && goRes.body?.found === true && goRes.body.items?.[0]?.enabled === true
        ? goRes.body
        : null
    })

    const setFolderPathRes = await requestJson(baseUrl, '/v1/set-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'folderpicker_path_input', value: e2eWorkspaceDir },
    })
    assert.equal(setFolderPathRes.status, 200)
    assert.equal(setFolderPathRes.body?.ok, true)

    const getFolderPathRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'folderpicker_path_input' },
    })
    assert.equal(getFolderPathRes.status, 200)
    assert.equal(getFolderPathRes.body?.value, e2eWorkspaceDir)

    const clickFolderGoRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'folderpicker_go' },
    })
    assert.equal(clickFolderGoRes.status, 200)
    assert.equal(clickFolderGoRes.body?.ok, true)

    await pollUntil('folderpicker navigated to e2eWorkspaceDir', 5000, 100, async () => {
      const listRes = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { selector: '.folder-picker-item-name' },
      })
      const hasMarker =
        listRes.status === 200 &&
        Array.isArray(listRes.body?.items) &&
        listRes.body.items.some((item) => item?.text === 'e2e-dir-marker')
      if (!hasMarker) return null

      const useBtnRes = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { target: 'folderpicker_use_current' },
      })
      return useBtnRes.status === 200 &&
        useBtnRes.body?.found === true &&
        useBtnRes.body.items?.[0]?.enabled === true
        ? useBtnRes.body
        : null
    })

    const useCurrentRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'folderpicker_use_current' },
    })
    assert.equal(useCurrentRes.status, 200)
    assert.equal(useCurrentRes.body?.ok, true)

    await pollUntil('thumbnail_add visible', 5000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { target: 'thumbnail_add' },
      })
      return res.status === 200 && res.body?.found === true && res.body.items?.[0]?.visible === true
        ? res.body
        : null
    })

    const clickThumbAddRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'thumbnail_add' },
    })
    assert.equal(clickThumbAddRes.status, 200)
    assert.equal(clickThumbAddRes.body?.ok, true)

    await pollUntil('add_menu_claude_agent visible', 5000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { target: 'add_menu_claude_agent' },
      })
      return res.status === 200 && res.body?.found === true && res.body.items?.[0]?.visible === true
        ? res.body
        : null
    })

    const clickAddClaudeRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'add_menu_claude_agent' },
    })
    assert.equal(clickAddClaudeRes.status, 200)
    assert.equal(clickAddClaudeRes.body?.ok, true)

    await pollUntil('claude-input visible', 5000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { target: 'claude-input' },
      })
      return res.status === 200 && res.body?.found === true && res.body.items?.[0]?.visible === true
        ? res.body
        : null
    })

    const setClaudeInputRes = await requestJson(baseUrl, '/v1/set-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'claude-input', value: '/ac off' },
    })
    assert.equal(setClaudeInputRes.status, 200)
    assert.equal(setClaudeInputRes.body?.ok, true)

    const getClaudeInputRes = await requestJson(baseUrl, '/v1/get-value', {
      method: 'POST',
      token: info.token,
      body: { target: 'claude-input' },
    })
    assert.equal(getClaudeInputRes.status, 200)
    assert.equal(getClaudeInputRes.body?.redacted, false)
    assert.equal(getClaudeInputRes.body?.value, '/ac off')

    const clickClaudeSendRes = await requestJson(baseUrl, '/v1/click', {
      method: 'POST',
      token: info.token,
      body: { target: 'claude-send' },
    })
    assert.equal(clickClaudeSendRes.status, 200)
    assert.equal(clickClaudeSendRes.body?.ok, true)

    await pollUntil('claude-input cleared by real handleSend', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/get-value', {
        method: 'POST',
        token: info.token,
        body: { target: 'claude-input' },
      })
      return res.status === 200 && res.body?.redacted === false && res.body?.value === ''
        ? res.body
        : null
    })

    await pollUntil('rendered system message "Auto-continue disabled."', 3000, 100, async () => {
      const res = await requestJson(baseUrl, '/v1/query', {
        method: 'POST',
        token: info.token,
        body: { selector: '.claude-message-system' },
      })
      if (res.status !== 200 || res.body?.found !== true || !Array.isArray(res.body?.items)) {
        return null
      }
      const match = res.body.items.find(
        (item) =>
          item?.visible === true &&
          typeof item?.text === 'string' &&
          item.text.includes('Auto-continue disabled.'),
      )
      return match ?? null
    })

    await terminateChild(posProc.child)

    // 2. Negative real gate check against isolated negDir (BAT_DEV_TEST_CHANNEL unset)
    const negEnv = {
      ...baseEnv,
      BAT_TAURI_DATA_DIR: negDir,
      BAT_SIDECAR_DATA_DIR: negDir,
      CODEX_HOME: path.join(negDir, 'codex-home'),
      BAT_REMOTE_SERVER_AUTOSTART: '0',
    }
    delete negEnv.BAT_DEV_TEST_CHANNEL

    const negProc = spawnBatInstance(binaryPath, negEnv, trackedChildren)
    await delay(2500)
    assert.equal(
      negProc.child.exitCode === null && negProc.child.signalCode === null,
      true,
      `Expected negative-gate process to remain alive without BAT_DEV_TEST_CHANNEL (exitCode=${negProc.child.exitCode}, signalCode=${negProc.child.signalCode}): ${negProc.getLogs()}`,
    )
    assert.equal(
      fs.existsSync(path.join(negDir, 'dev-test-channel.json')),
      false,
      'dev-test-channel.json must NOT be created when BAT_DEV_TEST_CHANNEL is unset',
    )
    await terminateChild(negProc.child)
  } finally {
    for (const child of [...trackedChildren]) {
      await terminateChild(child)
    }
    fs.rmSync(posDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    fs.rmSync(negDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    assert.equal(fs.existsSync(posDir), false, `Expected ${posDir} to be removed`)
    assert.equal(fs.existsSync(negDir), false, `Expected ${negDir} to be removed`)
  }
}

export const SMOKE_CHECKS = [
  {
    name: 'rust-dev-test-channel-e2e',
    command: 'cargo',
    args: [
      'test',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      '--features',
      'dev-test-channel',
      '--lib',
      '--',
      ...RUST_SMOKE_TESTS,
    ],
    verifyOutput(stdout) {
      for (const testName of RUST_SMOKE_TESTS) {
        if (!stdout.includes(`${testName} ... ok`)) {
          return `Missing passing result for Rust test: ${testName}`
        }
      }
      return null
    },
  },
  {
    name: 'frontend-dev-test-bridge',
    command: 'pnpm',
    args: ['run', 'test:dev-test-bridge'],
  },
  {
    name: 'compile-time-gate',
    command: process.execPath,
    args: ['tests/dev-test-channel-gate.test.mjs'],
  },
  {
    name: 'vite-bundle-contains-g5-targets',
    command: 'pnpm',
    args: ['run', 'compile'],
    verifyOutput() {
      const assetsDir = path.join(repoRoot, 'dist-tauri', 'assets')
      if (!fs.existsSync(assetsDir)) {
        return `Missing Vite assets directory: ${assetsDir}`
      }
      const jsFiles = fs.readdirSync(assetsDir).filter((name) => name.endsWith('.js'))
      if (jsFiles.length === 0) {
        return `No built .js assets found in ${assetsDir}`
      }
      const contents = jsFiles.map((name) => ({
        name,
        text: fs.readFileSync(path.join(assetsDir, name), 'utf8'),
      }))
      const combined = contents.map((c) => c.text).join('\n')
      for (const symbol of REQUIRED_BUNDLE_SYMBOLS) {
        if (!combined.includes(symbol)) {
          return `Built Vite bundle in ${assetsDir} is missing G5 symbol: ${symbol}`
        }
      }
      for (const { name, text } of contents) {
        if (/import\s*\(\s*["'`]\.\/dev-test-targets["'`]\s*\)/.test(text)) {
          return `Built asset ${name} still contains unresolved import("./dev-test-targets")`
        }
      }
      return null
    },
  },
  {
    name: 'real-tauri-webview-react-e2e',
    run: runRealTauriWebviewReactE2E,
  },
]

async function runCheck(check, env) {
  const startedAt = Date.now()
  if (typeof check.run === 'function') {
    try {
      await check.run(env)
      return {
        name: check.name,
        ok: true,
        durationMs: Date.now() - startedAt,
        exitCode: 0,
      }
    } catch (err) {
      return {
        name: check.name,
        ok: false,
        durationMs: Date.now() - startedAt,
        exitCode: 1,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const result = spawnSync(check.command, check.args, {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  })
  const durationMs = Date.now() - startedAt

  if (result.error) {
    return {
      name: check.name,
      ok: false,
      durationMs,
      exitCode: null,
      error: result.error.message,
    }
  }

  let outputError = null
  if (result.status === 0 && typeof check.verifyOutput === 'function') {
    outputError = check.verifyOutput(result.stdout ?? '')
  }

  const ok = result.status === 0 && outputError === null
  const entry = {
    name: check.name,
    ok,
    durationMs,
    exitCode: result.status,
  }

  if (!ok) {
    entry.error =
      outputError ??
      (result.stderr || result.stdout || `Exited with status ${result.status}`).trim()
  }

  return entry
}

export async function runSmokeVerification() {
  const isolatedDataDir = fs.mkdtempSync(path.join(repoRoot, '.tmp-dev-test-channel-smoke-'))
  const childEnv = {
    ...process.env,
    BAT_TAURI_DATA_DIR: isolatedDataDir,
  }
  if (process.env.CARGO_TARGET_DIR) {
    childEnv.CARGO_TARGET_DIR = process.env.CARGO_TARGET_DIR
  }

  const checks = []
  let isolatedDataDirCleaned = false

  try {
    for (const check of SMOKE_CHECKS) {
      const outcome = await runCheck(check, childEnv)
      checks.push(outcome)
      if (!outcome.ok) {
        break
      }
    }
  } finally {
    fs.rmSync(isolatedDataDir, { recursive: true, force: true })
    const leftoverSmokeDirs = fs
      .readdirSync(repoRoot)
      .filter((entry) => entry.startsWith('.tmp-dev-test-channel-smoke-'))
    isolatedDataDirCleaned = !fs.existsSync(isolatedDataDir) && leftoverSmokeDirs.length === 0
  }

  const ok =
    checks.length === SMOKE_CHECKS.length &&
    checks.every((c) => c.ok) &&
    isolatedDataDirCleaned

  return {
    ok,
    checks,
    isolatedDataDirCleaned,
  }
}

function isMainModule() {
  if (!process.argv[1]) return false
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
  } catch {
    return false
  }
}

if (isMainModule()) {
  const summary = await runSmokeVerification()
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  process.exitCode = summary.ok ? 0 : 1
}
