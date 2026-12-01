import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const MOCK_ACP_SERVER_PATH = resolve(__dirname, 'mock-acp-server.mjs')

export function createMockAgyBin(options = {}) {
  const binDir = mkdtempSync(join(tmpdir(), 'bat-e2e-mock-agy-'))
  const mockHomeDir = mkdtempSync(join(tmpdir(), 'bat-e2e-mock-home-'))
  const stateFile = options.stateFile || join(binDir, 'acp-state.json')
  const envLogPath = options.envLogPath || join(binDir, 'env-log.json')

  const posixPath = join(binDir, 'agy')
  const shEscapedNode = process.execPath.replace(/'/g, "'\\''")
  const shEscapedServer = MOCK_ACP_SERVER_PATH.replace(/'/g, "'\\''")
  writeFileSync(
    posixPath,
    `#!/bin/sh\nexec '${shEscapedNode}' '${shEscapedServer}' "$@"\n`,
    'utf8',
  )
  chmodSync(posixPath, 0o755)

  const cmdPath = join(binDir, 'agy.cmd')
  if (process.platform === 'win32') {
    writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" "${MOCK_ACP_SERVER_PATH}" %*\r\n`,
      'utf8',
    )
  }

  const binPath = process.platform === 'win32' ? cmdPath : posixPath

  function envWithMock(extraEnv = {}) {
    const basePath = extraEnv.PATH ?? process.env.PATH ?? ''
    const mergedPath = basePath ? `${binDir}${delimiter}${basePath}` : binDir
    return {
      ...extraEnv,
      PATH: mergedPath,
      HOME: extraEnv.HOME ?? mockHomeDir,
      BAT_AGY_PATH: Object.prototype.hasOwnProperty.call(extraEnv, 'BAT_AGY_PATH') ? extraEnv.BAT_AGY_PATH : binPath,
      BAT_SIDECAR_AGY_BIN: Object.prototype.hasOwnProperty.call(extraEnv, 'BAT_SIDECAR_AGY_BIN') ? extraEnv.BAT_SIDECAR_AGY_BIN : undefined,
      MOCK_AGY_STATE_FILE: extraEnv.MOCK_AGY_STATE_FILE ?? stateFile,
      MOCK_AGY_ENV_LOG: extraEnv.MOCK_AGY_ENV_LOG ?? envLogPath,
    }
  }

  function cleanup() {
    rmSync(binDir, { recursive: true, force: true })
    rmSync(mockHomeDir, { recursive: true, force: true })
  }

  return {
    binDir,
    mockHomeDir,
    binPath,
    stateFile,
    envLogPath,
    envWithMock,
    cleanup,
  }
}
