import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(__dirname, '..', '..', '..')
export const SIDECAR_SERVER_PATH = resolve(REPO_ROOT, 'node-sidecar', 'src', 'server.mjs')

export class SidecarClient {
  constructor(options = {}) {
    this.ownedDataDir = !options.dataDir
    this.dataDir = options.dataDir || mkdtempSync(join(tmpdir(), 'bat-e2e-sidecar-'))
    this.env = { ...process.env }

    if (options.env && typeof options.env === 'object') {
      for (const [key, val] of Object.entries(options.env)) {
        if (val === undefined || val === null) delete this.env[key]
        else this.env[key] = String(val)
      }
    }

    this.env.BAT_SIDECAR_DATA_DIR = this.dataDir
    if (options.disableSdk !== false) {
      this.env.BAT_SIDECAR_DISABLE_SDK = this.env.BAT_SIDECAR_DISABLE_SDK ?? '1'
    }

    this.child = spawn(process.execPath, [SIDECAR_SERVER_PATH], {
      cwd: options.cwd || REPO_ROOT,
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.nextId = 1
    this.pending = new Map()
    this.events = []
    this.eventWaiters = new Set()
    this.stderrChunks = []
    this.closed = false
    this.exitInfo = null

    this.child.stderr.on('data', (chunk) => {
      this.stderrChunks.push(String(chunk))
    })

    this.rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    this.rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try {
        msg = JSON.parse(trimmed)
      } catch {
        this.stderrChunks.push(`[sidecar-client] non-JSON stdout line: ${trimmed}\n`)
        return
      }

      if (msg.id !== undefined && msg.id !== null) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) {
          const err = new Error(msg.error.message || 'Sidecar JSON-RPC error')
          err.code = msg.error.code
          err.rpcError = msg.error
          entry.reject(err)
        } else {
          entry.resolve(msg.result)
        }
        return
      }

      if (typeof msg.method === 'string' && msg.method.startsWith('event:')) {
        const eventRecord = {
          name: msg.method.slice('event:'.length),
          params: msg.params,
          timestamp: Date.now(),
        }
        this.events.push(eventRecord)
        for (const waiter of [...this.eventWaiters]) {
          waiter.check()
        }
      }
    })

    this.exitPromise = new Promise((resolveExit) => {
      this.child.on('exit', (code, signal) => {
        this.closed = true
        this.exitInfo = { code, signal }
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer)
          entry.reject(new Error(`Sidecar exited prematurely (code=${code}, signal=${signal}) while waiting for ${entry.method} (id=${id}). stderr:\n${this.stderr}`))
        }
        this.pending.clear()
        for (const waiter of [...this.eventWaiters]) {
          waiter.fail(new Error(`Sidecar exited prematurely (code=${code}, signal=${signal}) while waiting for event ${waiter.eventName}. stderr:\n${this.stderr}`))
        }
        resolveExit(this.exitInfo)
      })
    })
  }

  get stderr() {
    return this.stderrChunks.join('')
  }

  eventCursor() {
    return this.events.length
  }

  async request(method, params = {}, timeoutMs = 15000) {
    if (this.closed) {
      throw new Error(`Cannot send ${method}: sidecar already exited (${JSON.stringify(this.exitInfo)})`)
    }
    const id = this.nextId++
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectReq(new Error(`RPC timeout (${timeoutMs}ms) for ${method} (id=${id}). stderr:\n${this.stderr}`))
      }, timeoutMs)
      this.pending.set(id, { method, resolve: resolveReq, reject: rejectReq, timer })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  waitForEvent(eventName, predicate = () => true, timeoutMs = 15000, fromIndex = 0) {
    for (let i = fromIndex; i < this.events.length; i++) {
      const ev = this.events[i]
      if (ev.name === eventName && predicate(ev.params, ev)) {
        return Promise.resolve(ev)
      }
    }

    if (this.closed) {
      return Promise.reject(
        new Error(`Sidecar already closed before event ${eventName} arrived. stderr:\n${this.stderr}`),
      )
    }

    return new Promise((resolveEv, rejectEv) => {
      let nextCheckIndex = fromIndex
      const waiter = {
        eventName,
        check: () => {
          while (nextCheckIndex < this.events.length) {
            const ev = this.events[nextCheckIndex++]
            if (ev.name === eventName && predicate(ev.params, ev)) {
              cleanup()
              resolveEv(ev)
              return
            }
          }
        },
        fail: (err) => {
          cleanup()
          rejectEv(err)
        },
      }
      const timer = setTimeout(() => {
        cleanup()
        const recent = this.events.slice(Math.max(0, fromIndex)).map(e => `${e.name}:${JSON.stringify(e.params)}`).slice(-10)
        rejectEv(new Error(
          `Timed out after ${timeoutMs}ms waiting for event "${eventName}". Recent events:\n${recent.join('\n')}\nstderr:\n${this.stderr}`,
        ))
      }, timeoutMs)

      const cleanup = () => {
        clearTimeout(timer)
        this.eventWaiters.delete(waiter)
      }

      this.eventWaiters.add(waiter)
    })
  }

  waitForTurnEnd(sessionId, timeoutMs = 15000, fromIndex = 0) {
    return this.waitForEvent(
      'claude:turn-end',
      p => p?.sessionId === sessionId,
      timeoutMs,
      fromIndex,
    )
  }

  eventsFor(sessionId, fromIndex = 0) {
    return this.events.slice(fromIndex).filter(e => e.params?.sessionId === sessionId)
  }

  async close() {
    try {
      if (!this.closed) {
        try {
          this.child.stdin.end()
        } catch {
          // Ignore stdin close errors
        }
        await Promise.race([
          this.exitPromise,
          new Promise((resolveWait) => setTimeout(resolveWait, 2000)),
        ])
        if (!this.closed) {
          this.child.kill('SIGTERM')
          await Promise.race([
            this.exitPromise,
            new Promise((resolveWait) => setTimeout(resolveWait, 1000)),
          ])
        }
        if (!this.closed) {
          this.child.kill('SIGKILL')
          await this.exitPromise
        }
      }
    } finally {
      try { this.rl.close() } catch { /* ignore */ }
      if (this.ownedDataDir) {
        rmSync(this.dataDir, { recursive: true, force: true })
      }
    }
  }
}

export function spawnSidecar(options = {}) {
  return new SidecarClient(options)
}
