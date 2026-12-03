import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { REPO_ROOT } from './sidecar-client.mjs'

function resolveTsxInvocation() {
  const binName = process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
  const localBin = resolve(REPO_ROOT, 'node_modules', '.bin', binName)
  if (existsSync(localBin)) {
    return { cmd: localBin, prefixArgs: [] }
  }
  const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  return { cmd: pnpmCmd, prefixArgs: ['exec', 'tsx'] }
}

export function runTsxCheck(bodySource, options = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), 'bat-e2e-tsx-'))
  const scriptPath = join(tmpDir, 'check.ts')
  const debugMode = options.debugMode === true

  const wrapper = `
import * as assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const REPO_ROOT = ${JSON.stringify(REPO_ROOT)}
let settingsPayload: Record<string, unknown> = ${JSON.stringify(options.settingsPayload ?? {})}

;(globalThis as { window?: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string) => {
      if (cmd === 'settings_load') return JSON.stringify(settingsPayload)
      if (cmd === 'settings_save' || cmd === 'workspace_save') return true
      if (cmd === 'app_set_dock_badge') return undefined
      if (cmd === 'claude_list_sessions') return []
      return null
    },
  },
  batAppAPI: {
    debug: { isDebugMode: ${debugMode} },
  },
  location: { search: ${debugMode ? "'?BAT_DEBUG=1'" : "''"} },
}

async function importRepoModule<T = Record<string, unknown>>(relPath: string): Promise<T> {
  const mod = await import(pathToFileURL(resolve(REPO_ROOT, relPath)).href)
  return (mod.default && typeof mod.default === 'object' ? mod.default : mod) as T
}

async function run() {
${bodySource}
}

run().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err))
  process.exit(1)
})
`

  try {
    writeFileSync(scriptPath, wrapper, 'utf8')
    const { cmd, prefixArgs } = resolveTsxInvocation()
    const stdout = execFileSync(cmd, [...prefixArgs, scriptPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return stdout.trim()
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : ''
    const stdout = err?.stdout ? String(err.stdout).trim() : ''
    throw new Error(stderr || stdout || (err instanceof Error ? err.message : String(err)))
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}
