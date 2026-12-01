#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkMilestoneReadiness, formatReadinessBanner } from './helpers/readiness.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

const TIER_FILES = new Map([
  [1, resolve(__dirname, 'tier1-feature-coverage.test.mjs')],
  [2, resolve(__dirname, 'tier2-boundary-and-regression.test.mjs')],
  [3, resolve(__dirname, 'tier3-cross-feature.test.mjs')],
  [4, resolve(__dirname, 'tier4-real-agy-smoke.test.mjs')],
])

const HARNESS_SELF_TEST = resolve(__dirname, 'helpers', 'harness.test.mjs')

function parseArgs(argv) {
  let tiers = [1, 2, 3, 4]
  let explicitTier = false
  let selfTest = false
  let onlyReady = false
  let realAgy = process.env.BAT_E2E_REAL_AGY === '1'

  for (const arg of argv) {
    if (arg === '--self-test') {
      selfTest = true
    } else if (arg === '--only-ready') {
      onlyReady = true
    } else if (arg === '--real-agy') {
      realAgy = true
    } else if (arg.startsWith('--tier=')) {
      explicitTier = true
      const raw = arg.slice('--tier='.length)
      tiers = raw
        .split(',')
        .map(s => Number(s.trim()))
        .filter(n => [1, 2, 3, 4].includes(n))
    } else if (arg === '--help' || arg === '-h') {
      console.log([
        'Usage: node tests/e2e-agy/run.mjs [options]',
        '',
        'Options:',
        '  --tier=1,2,3,4   Select specific tiers to run (default: 1,2,3,4)',
        '  --real-agy       Enable real local agy CLI smoke tests (also enabled if tier 4 selected or BAT_E2E_REAL_AGY=1)',
        '  --self-test      Run harness self-tests only (mock ACP, mock bin, sidecar client, contracts)',
        '  --only-ready     Skip tiers whose M1/M2/M3 prerequisites have not landed yet (default: strict mode)',
      ].join('\n'))
      process.exit(0)
    } else {
      console.error(`Unknown argument: ${arg}`)
      process.exit(2)
    }
  }

  if (tiers.includes(4)) {
    realAgy = true
  }
  if (explicitTier && tiers.length === 0) {
    console.error('No valid tiers specified in --tier=...')
    process.exit(2)
  }

  return { tiers, selfTest, onlyReady, realAgy }
}

function tierPrerequisitesMet(tier, readiness) {
  if (tier === 1) return readiness.M1.ready && readiness.M2.ready && readiness.M3.ready
  if (tier === 2) return readiness.M1.ready && readiness.M2.ready && readiness.M3.ready
  if (tier === 3) return readiness.M1.ready && readiness.M2.ready && readiness.M3.ready
  if (tier === 4) return readiness.M1.ready && readiness.localAgy.found
  return false
}

function runNodeTestFiles(files, extraEnv = {}) {
  const res = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=spec', ...files],
    {
      stdio: 'inherit',
      env: { ...process.env, ...extraEnv },
    },
  )
  return res.status ?? 1
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const readiness = checkMilestoneReadiness()
  console.log(formatReadinessBanner(readiness))

  if (opts.selfTest) {
    console.log('\nRunning harness self-tests...')
    const code = runNodeTestFiles([HARNESS_SELF_TEST])
    process.exit(code)
  }

  const selectedFiles = []
  for (const tier of opts.tiers) {
    if (opts.onlyReady && !tierPrerequisitesMet(tier, readiness)) {
      console.log(`[--only-ready] Skipping Tier ${tier} (prerequisites not yet landed).`)
      continue
    }
    selectedFiles.push(TIER_FILES.get(tier))
  }

  if (selectedFiles.length === 0) {
    console.log('No tiers selected to run after --only-ready filtering.')
    process.exit(0)
  }

  const extraEnv = {}
  if (opts.realAgy) {
    extraEnv.BAT_E2E_REAL_AGY = '1'
  }

  console.log(`\nRunning E2E tiers: ${opts.tiers.join(', ')} (mode=${opts.onlyReady ? 'only-ready' : 'strict'})`)
  const code = runNodeTestFiles(selectedFiles, extraEnv)
  process.exit(code)
}

main()
