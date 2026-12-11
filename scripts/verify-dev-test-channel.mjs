#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export const RUST_SMOKE_TESTS = [
  'dev_test_channel::server::tests::health_endpoint_succeeds_with_valid_bearer_token',
  'dev_test_channel::server::tests::rejects_missing_wrong_and_malformed_authorization_with_401',
  'dev_test_channel::tests::start_with_logger_end_to_end_writes_0600_info_and_never_logs_real_token',
  'dev_test_channel::tests::start_with_logger_rejects_when_pre_init_snapshot_saw_missing_dir',
  'dev_test_channel::routes::tests::positive_routes_return_200_with_expected_payload',
]

const REQUIRED_BUNDLE_SYMBOLS = [
  'profiles_url_input',
  'add_menu_claude_agent',
  'settings_token_field',
  'claude-input',
]

const HTTP_BRIDGE_ROUNDTRIP_SCRIPT = `
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repoRoot = process.cwd()
const dataDir = process.env.BAT_TAURI_DATA_DIR
assert.ok(dataDir && fs.existsSync(dataDir), 'BAT_TAURI_DATA_DIR must exist')

const rawBridgeMod = await import(pathToFileURL(path.join(repoRoot, 'renderer/src/dev-test-bridge.ts')).href)
const bridgeMod = rawBridgeMod.initializeDevTestBridgeRuntime ? rawBridgeMod : rawBridgeMod.default
const targetsUrl = pathToFileURL(path.join(repoRoot, 'renderer/src/dev-test-targets.ts')).href

class StubEvent {
  constructor(type, init) {
    this.type = type
    this.bubbles = Boolean(init?.bubbles)
    this.cancelable = Boolean(init?.cancelable)
    this.target = null
  }
}

class StubElement {
  constructor(tagName, attrs = {}, textContent = '') {
    this.tagName = tagName.toUpperCase()
    this.textContent = textContent
    this.disabled = false
    this.hidden = false
    this.style = {}
    this.children = []
    this.parentElement = null
    this.attrs = new Map(Object.entries(attrs))
  }
  appendChild(child) {
    child.parentElement = this
    this.children.push(child)
    return child
  }
  getAttribute(name) {
    return this.attrs.get(name) ?? null
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this
    return true
  }
  matches(selector) {
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean)
    return parts.some((part) => {
      const m = /^\\[([a-zA-Z0-9_-]+)=["']?([^"'\\]]*)["']?\\]$/.exec(part)
      if (m) return this.getAttribute(m[1]) === m[2]
      if (part.startsWith('.')) {
        const cls = (this.getAttribute('class') ?? '').split(/\\s+/)
        return cls.includes(part.slice(1))
      }
      return false
    })
  }
  querySelectorAll(selector) {
    const out = []
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class StubHTMLInputElement extends StubElement {
  constructor(attrs = {}) {
    super('input', attrs)
    this._value = ''
  }
  get value() {
    return this._value
  }
  set value(next) {
    this._value = String(next)
  }
}

const body = new StubElement('body')
const root = new StubElement('div', { id: 'root' })
body.appendChild(root)

const tokenInput = new StubHTMLInputElement({
  'data-testid': 'settings-token-field',
  type: 'text',
  readonly: 'true',
})
root.appendChild(tokenInput)

const portalMenu = new StubElement('div', {
  class: 'thumbnail-add-menu',
  'data-testid': 'thumbnail-add-menu',
})
const claudePortalBtn = new StubElement(
  'button',
  { 'data-testid': 'add-menu-claude-agent', role: 'menuitem' },
  'Claude Agent',
)
portalMenu.appendChild(claudePortalBtn)
body.appendChild(portalMenu)

const doc = {
  body,
  defaultView: {
    Event: StubEvent,
    HTMLInputElement: StubHTMLInputElement,
  },
  hasFocus: () => true,
  querySelector: (selector) => body.querySelector(selector),
  querySelectorAll: (selector) => body.querySelectorAll(selector),
}

let bridgeReady = false
let requestHandler = null
const pending = new Map()

await bridgeMod.initializeDevTestBridgeRuntime({
  doc,
  loadTargets: async () => {
    await import(targetsUrl)
  },
  invoke: async (cmd, args) => {
    if (cmd === 'dev_test_channel_report') {
      if (args.id === bridgeMod.BRIDGE_READY_ID) {
        bridgeReady = Boolean(args.ok)
        return
      }
      const resolver = pending.get(args.id)
      if (resolver) {
        pending.delete(args.id)
        resolver({ ok: args.ok, payload: args.payload })
      }
    }
  },
  listen: async (event, handler) => {
    if (event === 'bat:dev-test-request') {
      requestHandler = handler
    }
  },
  getWindowLabel: () => 'main',
  log: () => {},
})

assert.equal(bridgeReady, true, 'bridge must signal ready after loading real dev-test-targets')
assert.equal(typeof requestHandler, 'function', 'bridge must register bat:dev-test-request listener')

function dispatchBridge(op, args) {
  const id = crypto.randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(\`bridge request timed out: \${op}\`))
    }, 3000)
    pending.set(id, (reply) => {
      clearTimeout(timer)
      resolve(reply)
    })
    requestHandler({ payload: { id, op, args } })
  })
}

const token = crypto.randomBytes(32).toString('hex')
const expectedAuth = Buffer.from(\`Bearer \${token}\`)

function isAuthorized(authHeader) {
  if (typeof authHeader !== 'string') return false
  const actual = Buffer.from(authHeader)
  if (actual.length !== expectedAuth.length) return false
  return crypto.timingSafeEqual(actual, expectedAuth)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const sendJson = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  if (!isAuthorized(req.headers.authorization)) {
    sendJson(401, { error: 'unauthorized' })
    return
  }

  if (req.method === 'GET' && req.url === '/v1/health') {
    sendJson(200, { ok: true, version: '1', featureGate: true, bridgeReady })
    return
  }

  if (req.method === 'POST' && (req.url === '/v1/set-value' || req.url === '/v1/get-value' || req.url === '/v1/query')) {
    const op = req.url.slice('/v1/'.length)
    const args = await readJsonBody(req)
    const reply = await dispatchBridge(op, args)
    sendJson(reply.ok ? 200 : 400, reply.payload)
    return
  }

  sendJson(404, { error: 'not_found' })
})

const infoPath = path.join(dataDir, 'dev-test-channel.json')

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object' && address.port > 0)
  const baseUrl = \`http://127.0.0.1:\${address.port}\`

  fs.writeFileSync(
    infoPath,
    JSON.stringify({ port: address.port, token, pid: process.pid }),
    { mode: 0o600 },
  )
  fs.chmodSync(infoPath, 0o600)
  const mode = fs.statSync(infoPath).mode & 0o777
  assert.equal(mode, 0o600, 'dev-test-channel.json must have 0600 permissions')

  const unauthRes = await fetch(\`\${baseUrl}/v1/health\`)
  assert.equal(unauthRes.status, 401, 'GET /v1/health without token must return 401')

  const authRes = await fetch(\`\${baseUrl}/v1/health\`, {
    headers: { Authorization: \`Bearer \${token}\` },
  })
  assert.equal(authRes.status, 200, 'GET /v1/health with valid token must return 200')
  const healthJson = await authRes.json()
  assert.equal(healthJson.ok, true)
  assert.equal(healthJson.bridgeReady, true)

  const secretValue = 'roundtrip-secret-token-xyz-987654'
  const setRes = await fetch(\`\${baseUrl}/v1/set-value\`, {
    method: 'POST',
    headers: {
      Authorization: \`Bearer \${token}\`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ target: 'settings_token_field', value: secretValue }),
  })
  assert.equal(setRes.status, 200)
  const setJson = await setRes.json()
  assert.equal(setJson.ok, true)
  assert.equal(tokenInput.value, secretValue)

  const getRes = await fetch(\`\${baseUrl}/v1/get-value\`, {
    method: 'POST',
    headers: {
      Authorization: \`Bearer \${token}\`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ target: 'settings_token_field' }),
  })
  assert.equal(getRes.status, 200)
  const getJson = await getRes.json()
  assert.equal(getJson.redacted, true)
  assert.equal(getJson.value, '***')
  assert.equal(JSON.stringify(getJson).includes(secretValue), false)

  const queryRes = await fetch(\`\${baseUrl}/v1/query\`, {
    method: 'POST',
    headers: {
      Authorization: \`Bearer \${token}\`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ target: 'add_menu_claude_agent' }),
  })
  assert.equal(queryRes.status, 200)
  const queryJson = await queryRes.json()
  assert.equal(queryJson.found, true)
  assert.equal(queryJson.count, 1)
  assert.equal(queryJson.items?.[0]?.testId, 'add-menu-claude-agent')
} finally {
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(infoPath, { force: true })
}
`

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
    name: 'http-bridge-targets-roundtrip',
    command: process.execPath,
    args: ['--import', 'tsx', '--input-type=module', '-e', HTTP_BRIDGE_ROUNDTRIP_SCRIPT],
  },
]

function runCheck(check, env) {
  const startedAt = Date.now()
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

export function runSmokeVerification() {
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
      const outcome = runCheck(check, childEnv)
      checks.push(outcome)
      if (!outcome.ok) {
        break
      }
    }
  } finally {
    fs.rmSync(isolatedDataDir, { recursive: true, force: true })
    isolatedDataDirCleaned = !fs.existsSync(isolatedDataDir)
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
  const summary = runSmokeVerification()
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  process.exitCode = summary.ok ? 0 : 1
}
