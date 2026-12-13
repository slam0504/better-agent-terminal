import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const BASE_COMMIT = '3784520e5e36397d1a5e1f70408c1acbc1db4fa4'
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

const M2_TO_M7_ALLOWLIST = new Set([
  'src-tauri/Cargo.toml',
  'src-tauri/src/lib.rs',
  'src-tauri/src/dev_test_channel/mod.rs',
  'src-tauri/src/dev_test_channel/gate.rs',
  'src-tauri/src/dev_test_channel/auth.rs',
  'src-tauri/src/dev_test_channel/server.rs',
  'src-tauri/src/dev_test_channel/bridge.rs',
  'src-tauri/src/dev_test_channel/routes.rs',
  'src-tauri/src/dev_test_channel/redact.rs',
  'tests/dev-test-channel-gate.test.mjs',
  'renderer/src/dev-test-bridge.ts',
  'renderer/src/main.tsx',
  'tests/dev-test-bridge/core.test.ts',
  'package.json',
  'renderer/src/dev-test-targets.ts',
  'tests/dev-test-bridge/g5.test.ts',
  'renderer/src/components/Sidebar.tsx',
  'renderer/src/components/ProfilePanel.tsx',
  'renderer/src/components/FolderPicker.tsx',
  'renderer/src/components/SettingsPanel.tsx',
  'renderer/src/components/ThumbnailBar.tsx',
  'renderer/src/components/MainPanel.tsx',
  'renderer/src/components/ClaudeAgentPanel.tsx',
  'tests/dev-test-channel-isolation.test.mjs',
  'scripts/verify-dev-test-channel.mjs',
])

function runGit(args) {
  const res = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  assert.equal(
    res.status,
    0,
    `git ${args.join(' ')} failed (status ${res.status}): ${res.stderr}`,
  )
  return res.stdout
}

describe('bat-dev-test-channel isolation (AC-1 through AC-5)', () => {
  it('package.json and src-tauri/tauri.conf.json both have version === "0.0.1-dev"', async () => {
    const [pkgRaw, tauriConfRaw] = await Promise.all([
      readFile(join(repoRoot, 'package.json'), 'utf8'),
      readFile(join(repoRoot, 'src-tauri/tauri.conf.json'), 'utf8'),
    ])
    const pkg = JSON.parse(pkgRaw)
    const tauriConf = JSON.parse(tauriConfRaw)

    assert.equal(pkg.version, '0.0.1-dev')
    assert.equal(tauriConf.version, '0.0.1-dev')
  })

  it('dev-test-bridge.ts and dev-test-targets.ts contain zero console.log and zero direct window.batAppAPI calls', async () => {
    const targets = [
      'renderer/src/dev-test-bridge.ts',
      'renderer/src/dev-test-targets.ts',
    ]

    for (const relPath of targets) {
      const content = await readFile(join(repoRoot, relPath), 'utf8')
      assert.doesNotMatch(
        content,
        /\bconsole\.log\b/,
        `${relPath} must not contain console.log calls`,
      )
      assert.doesNotMatch(
        content,
        /\bwindow\.batAppAPI\b/,
        `${relPath} must not contain direct window.batAppAPI calls`,
      )
    }
  })

  it('src-tauri/Cargo.lock has zero diff vs base commit', () => {
    const committedOrWorkingDiff = runGit([
      'diff',
      '--stat',
      BASE_COMMIT,
      '--',
      'src-tauri/Cargo.lock',
    ])
    assert.equal(
      committedOrWorkingDiff.trim(),
      '',
      `src-tauri/Cargo.lock must have zero diff vs ${BASE_COMMIT}, got:\n${committedOrWorkingDiff}`,
    )
  })

  it('src-tauri/Cargo.toml [features] default excludes dev-test-channel and defines dev-test-channel = []', async () => {
    const cargoToml = await readFile(join(repoRoot, 'src-tauri/Cargo.toml'), 'utf8')
    const featuresMatch = cargoToml.match(/^\[features\]\s*([\s\S]*?)(?=^\[|\Z)/m)
    assert.ok(featuresMatch, 'src-tauri/Cargo.toml must define a [features] section')
    const featuresSection = featuresMatch[1]

    const defaultMatch = featuresSection.match(/^\s*default\s*=\s*\[([\s\S]*?)\]/m)
    assert.ok(defaultMatch, 'src-tauri/Cargo.toml [features] must define default')
    assert.doesNotMatch(
      defaultMatch[1],
      /dev-test-channel/,
      'src-tauri/Cargo.toml [features].default must not contain dev-test-channel',
    )

    const featureLineMatch = featuresSection.match(/^\s*dev-test-channel\s*=\s*(.+)$/m)
    assert.ok(featureLineMatch, 'src-tauri/Cargo.toml [features] must define dev-test-channel = []')
    assert.equal(
      featureLineMatch[1].trim(),
      '[]',
      'dev-test-channel feature must equal []',
    )
  })

  it('all changed and untracked files since base commit stay strictly inside M2-M7 allowlist', () => {
    const committedDiff = runGit([
      'diff',
      '--name-only',
      `${BASE_COMMIT}..HEAD`,
    ])
    const workingDiff = runGit([
      'diff',
      '--name-only',
      BASE_COMMIT,
    ])
    const untracked = runGit([
      'ls-files',
      '--others',
      '--exclude-standard',
    ])

    const allChangedFiles = new Set(
      [committedDiff, workingDiff, untracked]
        .flatMap((out) => out.split(/\r?\n/))
        .map((line) => line.trim())
        .filter(Boolean),
    )

    const unexpected = [...allChangedFiles].filter(
      (filePath) => !M2_TO_M7_ALLOWLIST.has(filePath),
    )

    assert.deepEqual(
      unexpected,
      [],
      `Found files outside M2-M7 allowlist: ${unexpected.join(', ')}`,
    )
  })

  it('feat/bat-profile-env still points to base commit', () => {
    const resolved = runGit(['rev-parse', 'feat/bat-profile-env']).trim()
    assert.equal(resolved, BASE_COMMIT)
  })

  it('bat-mailroom and .scratch/g5-auto-feas have empty diff vs base commit', () => {
    const diffStat = runGit([
      'diff',
      '--stat',
      BASE_COMMIT,
      '--',
      'bat-mailroom',
      '.scratch/g5-auto-feas',
    ])
    assert.equal(
      diffStat.trim(),
      '',
      `Expected empty diff for bat-mailroom and .scratch/g5-auto-feas, got:\n${diffStat}`,
    )
  })

  it('scripts/verify-dev-test-channel.mjs exists, is valid ESM syntax, and exports E2E smoke checks', async () => {
    const verifyScriptPath = join(repoRoot, 'scripts/verify-dev-test-channel.mjs')
    assert.equal(
      existsSync(verifyScriptPath),
      true,
      'scripts/verify-dev-test-channel.mjs must exist',
    )

    const syntaxCheck = spawnSync(
      process.execPath,
      ['--check', verifyScriptPath],
      { cwd: repoRoot, encoding: 'utf8' },
    )
    assert.equal(
      syntaxCheck.status,
      0,
      `scripts/verify-dev-test-channel.mjs must be valid ESM syntax: ${syntaxCheck.stderr}`,
    )

    const mod = await import(pathToFileURL(verifyScriptPath).href)
    assert.equal(
      typeof mod.runSmokeVerification,
      'function',
      'scripts/verify-dev-test-channel.mjs must export runSmokeVerification()',
    )
    assert.ok(
      Array.isArray(mod.SMOKE_CHECKS) && mod.SMOKE_CHECKS.length >= 3,
      'scripts/verify-dev-test-channel.mjs must export SMOKE_CHECKS array',
    )
  })

  it('dev-test-bridge.ts statically imports ./dev-test-targets without @vite-ignore or silent catch, and built bundle includes G5 targets', async () => {
    const bridgeSource = await readFile(join(repoRoot, 'renderer/src/dev-test-bridge.ts'), 'utf8')
    assert.match(
      bridgeSource,
      /await\s+import\(\s*['"]\.\/dev-test-targets['"]\s*\)/,
      'renderer/src/dev-test-bridge.ts must statically import "./dev-test-targets"',
    )
    assert.doesNotMatch(
      bridgeSource,
      /@vite-ignore/,
      'renderer/src/dev-test-bridge.ts must not use @vite-ignore',
    )
    assert.doesNotMatch(
      bridgeSource,
      /import\([^)]*dev-test-targets[^)]*\)\s*\.catch\s*\(/,
      'renderer/src/dev-test-bridge.ts must not swallow dev-test-targets import errors with .catch()',
    )

    const assetsDir = join(repoRoot, 'dist-tauri/assets')
    if (existsSync(assetsDir)) {
      const entries = await readdir(assetsDir)
      const jsFiles = entries.filter((name) => name.endsWith('.js'))
      assert.ok(jsFiles.length > 0, 'dist-tauri/assets must contain built .js chunks')

      const contents = await Promise.all(
        jsFiles.map(async (name) => ({
          name,
          text: await readFile(join(assetsDir, name), 'utf8'),
        })),
      )

      const combined = contents.map((c) => c.text).join('\n')
      for (const symbol of [
        'profiles_url_input',
        'add_menu_claude_agent',
        'settings_token_field',
        'claude-input',
      ]) {
        assert.equal(
          combined.includes(symbol),
          true,
          `Built bundle in dist-tauri/assets must contain G5 target symbol "${symbol}"`,
        )
      }

      for (const { name, text } of contents) {
        assert.doesNotMatch(
          text,
          /import\s*\(\s*["'`]\.\/dev-test-targets["'`]\s*\)/,
          `Built bundle asset ${name} must not contain unresolved import("./dev-test-targets")`,
        )
      }
    }
  })
})
