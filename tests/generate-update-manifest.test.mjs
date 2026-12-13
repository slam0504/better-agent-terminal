// Tests for scripts/generate-update-manifest.mjs — specifically the channel
// fan-out rules:
//   stable tag -> writes latest-stable-* AND latest-pre-* (Preview channel
//                 must also receive new stable releases)
//   pre tag    -> writes ONLY latest-pre-* (stable installs must never be
//                 offered a -pre build)
//
// Run with: node tests/generate-update-manifest.test.mjs

import * as assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { generateUpdateManifests } from '../scripts/generate-update-manifest.mjs'

function makeArtifacts(root, version) {
  // Two modes × one target each, mirroring the updater-meta sidecars the
  // build legs upload. The lightweight leg also exercises the separate
  // updater-tarball staging path.
  const a = join(root, 'updater-meta-win-all-in-one')
  mkdirSync(a, { recursive: true })
  writeFileSync(join(a, 'updater-meta.json'), JSON.stringify({
    target: 'windows-x86_64',
    mode: 'all-in-one',
    version,
    assetName: `BetterAgentTerminal.Setup.${version}.exe`,
    signature: 'sig-win-aio',
  }))

  const b = join(root, 'updater-meta-linux-lightweight')
  mkdirSync(b, { recursive: true })
  const tarball = `BetterAgentTerminal-${version}.lightweight.AppImage.tar.gz`
  writeFileSync(join(b, 'updater-meta.json'), JSON.stringify({
    target: 'linux-x86_64',
    mode: 'lightweight',
    version,
    assetName: tarball,
    signature: 'sig-linux-lw',
  }))
  writeFileSync(join(b, tarball), 'fake-tarball-bytes')
}

let failures = 0
function test(name, fn) {
  try { fn(); console.log('  ok  -', name) } catch (err) {
    failures++; console.error('  FAIL-', name, '\n   ', err.message)
  }
}

async function withEnv(overrides, fn) {
  const previous = {}
  for (const key of Object.keys(overrides)) {
    previous[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined
    if (overrides[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = overrides[key]
    }
  }
  try {
    return await fn()
  } finally {
    for (const key of Object.keys(overrides)) {
      if (previous[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = previous[key]
      }
    }
  }
}

async function run() {
  // ---- stable tag fans out to both channels (default fork repository) ----
  {
    const root = mkdtempSync(join(tmpdir(), 'bat-manifest-stable-'))
    const out = join(root, 'out')
    try {
      makeArtifacts(root, '9.9.9')
      const result = await withEnv(
        { GITHUB_REPOSITORY: undefined, BAT_RELEASE_REPO: undefined },
        () => generateUpdateManifests({
          artifactsDir: root, outDir: out, tag: 'v9.9.9', pubDate: '2026-01-01T00:00:00.000Z',
        }),
      )
      test('stable: channel detected as stable', () => assert.equal(result.channel, 'stable'))
      test('stable: writes both channels for every mode', () => {
        const files = readdirSync(out).filter(f => f.endsWith('.json')).sort()
        assert.deepEqual(files, [
          'latest-pre-all-in-one.json',
          'latest-pre-lightweight.json',
          'latest-stable-all-in-one.json',
          'latest-stable-lightweight.json',
        ])
      })
      test('stable: pre copy is byte-identical to the stable manifest', () => {
        for (const mode of ['all-in-one', 'lightweight']) {
          const stable = readFileSync(join(out, `latest-stable-${mode}.json`), 'utf8')
          const pre = readFileSync(join(out, `latest-pre-${mode}.json`), 'utf8')
          assert.equal(pre, stable)
        }
      })
      test('stable: updater tarball staged under stable fixed name with default fork repo URL', () => {
        const staged = readdirSync(out).filter(f => f.endsWith('.tar.gz'))
        assert.deepEqual(staged, ['bat-updater-stable-lightweight-linux-x86_64.AppImage.tar.gz'])
        const manifest = JSON.parse(readFileSync(join(out, 'latest-pre-lightweight.json'), 'utf8'))
        assert.equal(
          manifest.platforms['linux-x86_64'].url,
          'https://github.com/slam0504/better-agent-terminal/releases/download/manifests/bat-updater-stable-lightweight-linux-x86_64.AppImage.tar.gz',
        )
        const aioManifest = JSON.parse(readFileSync(join(out, 'latest-stable-all-in-one.json'), 'utf8'))
        assert.equal(
          aioManifest.platforms['windows-x86_64'].url,
          'https://github.com/slam0504/better-agent-terminal/releases/download/v9.9.9/BetterAgentTerminal.Setup.9.9.9.exe',
        )
        assert.doesNotMatch(aioManifest.platforms['windows-x86_64'].url, /tony1223/)
        assert.doesNotMatch(manifest.platforms['linux-x86_64'].url, /tony1223/)
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // ---- pre tag stays on the pre channel only (default fork repository) ----
  {
    const root = mkdtempSync(join(tmpdir(), 'bat-manifest-pre-'))
    const out = join(root, 'out')
    try {
      makeArtifacts(root, '9.9.10-pre.1')
      const result = await withEnv(
        { GITHUB_REPOSITORY: undefined, BAT_RELEASE_REPO: undefined },
        () => generateUpdateManifests({
          artifactsDir: root, outDir: out, tag: 'v9.9.10-pre.1', pubDate: '2026-01-01T00:00:00.000Z',
        }),
      )
      test('pre: channel detected as pre', () => assert.equal(result.channel, 'pre'))
      test('pre: never writes stable manifests', () => {
        const files = readdirSync(out).filter(f => f.endsWith('.json')).sort()
        assert.deepEqual(files, ['latest-pre-all-in-one.json', 'latest-pre-lightweight.json'])
      })
      test('pre: manifest URLs default to slam0504/better-agent-terminal', () => {
        const preAio = JSON.parse(readFileSync(join(out, 'latest-pre-all-in-one.json'), 'utf8'))
        const preLw = JSON.parse(readFileSync(join(out, 'latest-pre-lightweight.json'), 'utf8'))
        assert.equal(
          preAio.platforms['windows-x86_64'].url,
          'https://github.com/slam0504/better-agent-terminal/releases/download/v9.9.10-pre.1/BetterAgentTerminal.Setup.9.9.10-pre.1.exe',
        )
        assert.equal(
          preLw.platforms['linux-x86_64'].url,
          'https://github.com/slam0504/better-agent-terminal/releases/download/manifests/bat-updater-pre-lightweight-linux-x86_64.AppImage.tar.gz',
        )
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  // ---- repo override precedence: options.repo > BAT_RELEASE_REPO > GITHUB_REPOSITORY ----
  {
    const root = mkdtempSync(join(tmpdir(), 'bat-manifest-override-'))
    try {
      makeArtifacts(root, '9.9.11')

      const outGh = join(root, 'out-gh')
      await withEnv(
        { GITHUB_REPOSITORY: 'example-fork/bat-ci', BAT_RELEASE_REPO: undefined },
        () => generateUpdateManifests({
          artifactsDir: root, outDir: outGh, tag: 'v9.9.11', pubDate: '2026-01-01T00:00:00.000Z',
        }),
      )
      test('override: GITHUB_REPOSITORY overrides default repo', () => {
        const aio = JSON.parse(readFileSync(join(outGh, 'latest-stable-all-in-one.json'), 'utf8'))
        const lw = JSON.parse(readFileSync(join(outGh, 'latest-stable-lightweight.json'), 'utf8'))
        assert.equal(
          aio.platforms['windows-x86_64'].url,
          'https://github.com/example-fork/bat-ci/releases/download/v9.9.11/BetterAgentTerminal.Setup.9.9.11.exe',
        )
        assert.equal(
          lw.platforms['linux-x86_64'].url,
          'https://github.com/example-fork/bat-ci/releases/download/manifests/bat-updater-stable-lightweight-linux-x86_64.AppImage.tar.gz',
        )
      })

      const outBatEnv = join(root, 'out-bat-env')
      await withEnv(
        { GITHUB_REPOSITORY: 'example-fork/bat-ci', BAT_RELEASE_REPO: 'custom-org/bat-override' },
        () => generateUpdateManifests({
          artifactsDir: root, outDir: outBatEnv, tag: 'v9.9.11', pubDate: '2026-01-01T00:00:00.000Z',
        }),
      )
      test('override: BAT_RELEASE_REPO takes precedence over GITHUB_REPOSITORY', () => {
        const aio = JSON.parse(readFileSync(join(outBatEnv, 'latest-stable-all-in-one.json'), 'utf8'))
        assert.equal(
          aio.platforms['windows-x86_64'].url,
          'https://github.com/custom-org/bat-override/releases/download/v9.9.11/BetterAgentTerminal.Setup.9.9.11.exe',
        )
      })

      const outOpt = join(root, 'out-opt')
      await withEnv(
        { GITHUB_REPOSITORY: 'example-fork/bat-ci', BAT_RELEASE_REPO: 'custom-org/bat-override' },
        () => generateUpdateManifests({
          artifactsDir: root, outDir: outOpt, tag: 'v9.9.11', repo: 'explicit/bat-option', pubDate: '2026-01-01T00:00:00.000Z',
        }),
      )
      test('override: options.repo takes precedence over env vars', () => {
        const aio = JSON.parse(readFileSync(join(outOpt, 'latest-stable-all-in-one.json'), 'utf8'))
        assert.equal(
          aio.platforms['windows-x86_64'].url,
          'https://github.com/explicit/bat-option/releases/download/v9.9.11/BetterAgentTerminal.Setup.9.9.11.exe',
        )
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  console.log(failures === 0 ? '\ngenerate-update-manifest: passed' : `\n${failures} FAILED`)
  process.exit(failures === 0 ? 0 : 1)
}

run().catch(err => { console.error(err); process.exit(1) })
