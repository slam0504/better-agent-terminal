// Antigravity (`agy acp --stdio`) JSON-RPC 2.0 transport, binary discovery,
// and environment sanitization.
//
// Pure Node built-ins only (bundled into node-sidecar/dist/server.mjs via
// esbuild with zero external npm dependencies and no dynamic import(path)).

import { spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'

const STDERR_TAIL_MAX = 8192
const DEFAULT_RPC_TIMEOUT_MS = 60_000
const UNHANDLED = Symbol('agy_acp_unhandled_request')

export function cleanStderrText(text) {
  return String(text || '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Preserve HOME, XDG, and macOS Keychain context so local `agy` auth state
// (`~/.gemini/antigravity-cli/`, `~/.gemini/config/`, Keychain) works as-is,
// while stripping inherited `ANTIGRAVITY_*` parent session variables.
export function buildAgyEnv(baseEnv = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (value === undefined) continue
    if (key.startsWith('ANTIGRAVITY_')) continue
    env[key] = value
  }
  return env
}

function isExecutableFile(candidate, plat = platform()) {
  if (typeof candidate !== 'string' || !candidate) return false
  try {
    const st = statSync(candidate)
    if (!st.isFile()) return false
    accessSync(candidate, plat === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function expandPathCandidates(basePath, plat = platform()) {
  if (plat !== 'win32') return [basePath]
  if (/\.(exe|cmd|bat)$/i.test(basePath)) return [basePath]
  return [`${basePath}.exe`, `${basePath}.cmd`, basePath]
}

export function resolveAgyBinary({
  overridePath,
  env = process.env,
  homeDir = homedir(),
  plat = platform(),
} = {}) {
  const searched = []
  const seen = new Set()
  const addCandidate = (p) => {
    if (typeof p !== 'string' || !p.trim()) return
    const trimmed = p.trim()
    for (const expanded of expandPathCandidates(trimmed, plat)) {
      if (!seen.has(expanded)) {
        seen.add(expanded)
        searched.push(expanded)
      }
    }
  }

  const explicit = [
    overridePath,
    env?.BAT_SIDECAR_AGY_BIN,
    env?.BAT_AGY_PATH,
  ].find(v => typeof v === 'string' && v.trim())

  if (explicit) {
    addCandidate(explicit)
    for (const candidate of searched) {
      if (isExecutableFile(candidate, plat)) return candidate
    }
    throw new Error(
      `agy CLI binary not found or not executable at explicit override. Searched: ${searched.join(', ')}. Install Antigravity CLI (agy) or update BAT_SIDECAR_AGY_BIN / BAT_AGY_PATH.`,
    )
  }

  if (homeDir) {
    addCandidate(join(homeDir, '.local', 'bin', 'agy'))
  }

  const pathVar = env?.PATH ?? ''
  const sep = plat === 'win32' ? ';' : ':'
  for (const dir of pathVar.split(sep).filter(Boolean)) {
    addCandidate(join(dir, 'agy'))
  }

  if (plat !== 'win32') {
    addCandidate('/opt/homebrew/bin/agy')
    addCandidate('/usr/local/bin/agy')
  } else {
    const localAppData = env?.LOCALAPPDATA
    if (localAppData) {
      addCandidate(join(localAppData, 'Programs', 'agy', 'agy'))
    }
    if (homeDir) {
      addCandidate(join(homeDir, 'AppData', 'Local', 'Programs', 'agy', 'agy'))
    }
  }

  for (const candidate of searched) {
    if (isExecutableFile(candidate, plat)) return candidate
  }

  throw new Error(
    `agy CLI binary not found or not executable. Searched: ${searched.join(', ') || '(no paths)'}. Install Antigravity CLI (agy) or set BAT_SIDECAR_AGY_BIN / BAT_AGY_PATH.`,
  )
}

export class AgyAcpClient {
  constructor(options = {}) {
    this.options = options
    this.binaryPath = null
    this.child = null
    this.rl = null
    this.closed = false
    this.exited = false
    this.exitInfo = null
    this._nextId = 1
    this._pending = new Map()
    this._stderrTail = ''
    this._closePromise = null
    this._onNotification = typeof options.onNotification === 'function' ? options.onNotification : null
    this._onRequest = typeof options.onRequest === 'function' ? options.onRequest : null
    this._onExit = typeof options.onExit === 'function' ? options.onExit : null
  }

  getStderrTail() {
    return cleanStderrText(this._stderrTail)
  }

  setHandlers({ onNotification, onRequest, onExit } = {}) {
    if (onNotification !== undefined) this._onNotification = onNotification
    if (onRequest !== undefined) this._onRequest = onRequest
    if (onExit !== undefined) this._onExit = onExit
  }

  start() {
    if (this.child) return this
    const env = this.options.env ? buildAgyEnv(this.options.env) : buildAgyEnv(process.env)
    const bin = this.options.binaryPath || resolveAgyBinary({
      overridePath: this.options.overridePath,
      env: this.options.env || process.env,
    })
    this.binaryPath = bin

    const args = ['acp', '--stdio']
    if (Array.isArray(this.options.addDirs)) {
      for (const dir of this.options.addDirs) {
        if (typeof dir === 'string' && dir.trim()) {
          args.push('--add-dir', dir.trim())
        }
      }
    }
    if (typeof this.options.agent === 'string' && this.options.agent.trim()) {
      args.push('--agent', this.options.agent.trim())
    }
    if (Array.isArray(this.options.extraArgs)) {
      for (const arg of this.options.extraArgs) {
        if (typeof arg === 'string' && arg) args.push(arg)
      }
    }

    const spawnFn = typeof this.options.spawnImpl === 'function' ? this.options.spawnImpl : spawn
    const isWinCmd = platform() === 'win32' && /\.(cmd|bat)$/i.test(bin)
    const spawnOpts = {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: this.options.cwd || process.cwd(),
      env,
      windowsHide: true,
      ...(isWinCmd ? { shell: true } : {}),
    }

    const child = spawnFn(bin, args, spawnOpts)
    this.child = child
    this.closed = false
    this.exited = false

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
        if (!text) return
        const combined = this._stderrTail + text
        this._stderrTail = combined.length > STDERR_TAIL_MAX
          ? combined.slice(combined.length - STDERR_TAIL_MAX)
          : combined
      })
    }

    if (child.stdin) {
      child.stdin.on('error', () => {
        // Handled via child exit / pending RPC rejection.
      })
    }

    if (child.stdout) {
      this.rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
      this.rl.on('line', (line) => {
        const trimmed = line.trim()
        if (!trimmed) return
        let msg
        try {
          msg = JSON.parse(trimmed)
        } catch {
          return
        }
        this._handleIncoming(msg)
      })
    }

    child.on('error', (err) => {
      this._handleExit({ code: null, signal: null, error: err })
    })

    child.on('exit', (code, signal) => {
      this._handleExit({ code, signal, error: null })
    })

    return this
  }

  _writeJson(obj) {
    if (this.closed || this.exited || !this.child?.stdin || this.child.stdin.destroyed) {
      throw new Error(this._formatClosedError('write to closed agy acp stdin'))
    }
    this.child.stdin.write(JSON.stringify(obj) + '\n')
  }

  _formatClosedError(prefix) {
    const tail = this.getStderrTail()
    const exit = this.exitInfo
    const exitDetail = exit
      ? ` (code=${exit.code ?? 'null'}, signal=${exit.signal ?? 'null'}${exit.error ? `, error=${exit.error.message || exit.error}` : ''})`
      : ''
    return tail ? `${prefix}${exitDetail}\n\n${tail}` : `${prefix}${exitDetail}`
  }

  _handleExit(info) {
    if (this.exited) return
    this.exited = true
    this.closed = true
    this.exitInfo = info
    try { this.rl?.close() } catch { /* ignore */ }

    const err = new Error(this._formatClosedError('agy acp process exited'))
    for (const [, entry] of this._pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(err)
    }
    this._pending.clear()

    if (this._onExit) {
      try {
        this._onExit({
          code: info.code,
          signal: info.signal,
          error: info.error,
          stderrTail: this.getStderrTail(),
        })
      } catch { /* ignore listener errors */ }
    }
  }

  _handleIncoming(msg) {
    if (!msg || typeof msg !== 'object') return

    // Server -> Client JSON-RPC Request (note: `id` may be a string in agy acp)
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
      this._handleServerRequest(msg)
      return
    }

    // Response to our outgoing request
    if (msg.id !== undefined && msg.id !== null) {
      const pending = this._pending.get(msg.id) ?? this._pending.get(String(msg.id))
      if (!pending) return
      this._pending.delete(pending.key)
      if (pending.timer) clearTimeout(pending.timer)
      if (msg.error) {
        const err = new Error(msg.error.message || JSON.stringify(msg.error))
        err.code = msg.error.code
        err.data = msg.error.data
        pending.reject(err)
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    // Server -> Client Notification
    if (typeof msg.method === 'string' && this._onNotification) {
      try {
        this._onNotification(msg)
      } catch { /* ignore listener error */ }
    }
  }

  async _handleServerRequest(msg) {
    const id = msg.id
    if (!this._onRequest) {
      this._sendResponseError(id, -32601, `Method not found: ${msg.method}`)
      return
    }
    try {
      const result = await this._onRequest(msg, UNHANDLED)
      if (result === UNHANDLED) {
        this._sendResponseError(id, -32601, `Method not found: ${msg.method}`)
        return
      }
      if (!this.closed && !this.exited) {
        this._writeJson({ jsonrpc: '2.0', id, result: result ?? {} })
      }
    } catch (err) {
      if (!this.closed && !this.exited) {
        const code = typeof err?.code === 'number' ? err.code : -32603
        const message = err instanceof Error ? err.message : String(err)
        this._sendResponseError(id, code, message)
      }
    }
  }

  _sendResponseError(id, code, message) {
    if (this.closed || this.exited) return
    try {
      this._writeJson({ jsonrpc: '2.0', id, error: { code, message } })
    } catch { /* ignore write failure during shutdown */ }
  }

  // Send a JSON-RPC request and await its matching response.
  // Pass timeoutMs <= 0 (or null) for long-running turns like `session/prompt`.
  rpc(method, params = {}, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    if (!this.child) this.start()
    if (this.closed || this.exited) {
      return Promise.reject(new Error(this._formatClosedError(`agy acp cannot call ${method}`)))
    }
    const id = this._nextId++
    return new Promise((resolve, reject) => {
      let timer = null
      if (typeof timeoutMs === 'number' && timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => {
          this._pending.delete(id)
          reject(new Error(`agy acp RPC timeout after ${timeoutMs}ms: ${method}`))
        }, timeoutMs)
      }
      this._pending.set(id, { key: id, resolve, reject, timer, method })
      try {
        this._writeJson({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this._pending.delete(id)
        if (timer) clearTimeout(timer)
        reject(err)
      }
    })
  }

  // Send a JSON-RPC notification (omits `id`).
  // CRITICAL: `session/cancel` MUST use notify() because `agy acp` does not
  // emit a response when `id` is present.
  notify(method, params = {}) {
    if (!this.child || this.closed || this.exited) return false
    try {
      this._writeJson({ jsonrpc: '2.0', method, params })
      return true
    } catch {
      return false
    }
  }

  async close({ sessionId, graceMs = 1500 } = {}) {
    if (this._closePromise) return this._closePromise
    this._closePromise = (async () => {
      if (this.exited) return
      const child = this.child
      if (sessionId && child && !this.closed && !this.exited) {
        await this.rpc('session/close', { sessionId }, 2000).catch(() => {})
      }
      if (this.exited) return
      this.closed = true

      const err = new Error('agy acp client closed')
      for (const [, entry] of this._pending) {
        if (entry.timer) clearTimeout(entry.timer)
        entry.reject(err)
      }
      this._pending.clear()

      try { child?.stdin?.end() } catch { /* ignore */ }
      try { this.rl?.close() } catch { /* ignore */ }

      if (!child || this.exited) return

      await new Promise((resolve) => {
        let settled = false
        let killTimer = null
        let hardTimer = null
        const done = () => {
          if (settled) return
          settled = true
          if (killTimer) clearTimeout(killTimer)
          if (hardTimer) clearTimeout(hardTimer)
          child.removeListener('exit', done)
          resolve()
        }
        child.once('exit', done)
        try { child.kill('SIGTERM') } catch { done(); return }
        killTimer = setTimeout(() => {
          if (this.exited || settled) return
          try { child.kill('SIGKILL') } catch { /* ignore */ }
          hardTimer = setTimeout(done, 500)
        }, graceMs)
      })
    })()
    return this._closePromise
  }
}

// Re-export path delimiter for tests if needed.
export { delimiter }
