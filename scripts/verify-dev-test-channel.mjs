#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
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
  const isolatedDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bat-dtc-smoke-'))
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
