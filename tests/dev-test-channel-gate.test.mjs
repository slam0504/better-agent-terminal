import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const cargoTomlPath = new URL('../src-tauri/Cargo.toml', import.meta.url)
const libRsPath = new URL('../src-tauri/src/lib.rs', import.meta.url)

const [cargoToml, libRs] = await Promise.all([
  readFile(cargoTomlPath, 'utf8'),
  readFile(libRsPath, 'utf8'),
])

// 1. Cargo.toml [features] gate
const featuresMatch = cargoToml.match(/^\[features\]\s*([\s\S]*?)(?=^\[|\Z)/m)
assert.ok(featuresMatch, 'src-tauri/Cargo.toml must have a [features] table')
const featuresSection = featuresMatch[1]

const devFeatureLineMatch = featuresSection.match(/^\s*dev-test-channel\s*=\s*(.+)$/m)
assert.ok(
  devFeatureLineMatch,
  'src-tauri/Cargo.toml [features] must define dev-test-channel = []',
)
assert.equal(
  devFeatureLineMatch[1].trim(),
  '[]',
  'dev-test-channel feature must be empty ([]) with no dep: entries',
)
assert.doesNotMatch(
  devFeatureLineMatch[1],
  /\bdep:/,
  'dev-test-channel feature must not pull in any optional dependency (dep:)',
)

const defaultFeatureMatch = featuresSection.match(/^\s*default\s*=\s*\[([\s\S]*?)\]/m)
assert.ok(defaultFeatureMatch, 'src-tauri/Cargo.toml [features] must define default')
assert.doesNotMatch(
  defaultFeatureMatch[1],
  /dev-test-channel/,
  'default feature must not include dev-test-channel',
)

// 2. lib.rs compile-time cfg(all(feature = "desktop", feature = "dev-test-channel")) gate
const CFG_GATE = /#\[cfg\(all\(feature\s*=\s*"desktop",\s*feature\s*=\s*"dev-test-channel"\)\)\]/

// Module declaration
assert.match(
  libRs,
  /#\[cfg\(all\(feature\s*=\s*"desktop",\s*feature\s*=\s*"dev-test-channel"\)\)\]\s*(?:pub\s+)?mod\s+dev_test_channel\s*;/,
  'lib.rs must gate mod dev_test_channel behind #[cfg(all(feature = "desktop", feature = "dev-test-channel"))]',
)

// State management (.manage)
assert.match(
  libRs,
  /#\[cfg\(all\(feature\s*=\s*"desktop",\s*feature\s*=\s*"dev-test-channel"\)\)\][\s\S]{0,160}dev_test_channel::DevTestChannelState::new\(\)/,
  'lib.rs must gate DevTestChannelState management behind #[cfg(all(feature = "desktop", feature = "dev-test-channel"))]',
)

// Setup hook (dev_test_channel::start)
assert.match(
  libRs,
  /#\[cfg\(all\(feature\s*=\s*"desktop",\s*feature\s*=\s*"dev-test-channel"\)\)\][\s\S]{0,160}dev_test_channel::start\(/,
  'lib.rs must gate dev_test_channel::start(...) behind #[cfg(all(feature = "desktop", feature = "dev-test-channel"))]',
)

// Pre-init gate snapshot before scope_desktop_instance
assert.match(
  libRs,
  /#\[cfg\(all\(feature\s*=\s*"desktop",\s*feature\s*=\s*"dev-test-channel"\)\)\][\s\S]{0,160}dev_test_channel::gate::capture_pre_init_gate_snapshot\(\)/,
  'lib.rs must gate dev_test_channel::gate::capture_pre_init_gate_snapshot() behind #[cfg(all(feature = "desktop", feature = "dev-test-channel"))]',
)
const snapshotIdx = libRs.indexOf('dev_test_channel::gate::capture_pre_init_gate_snapshot()')
const scopeIdx = libRs.indexOf('app_data::scope_desktop_instance(')
assert.ok(
  snapshotIdx !== -1 && scopeIdx !== -1 && snapshotIdx < scopeIdx,
  'dev_test_channel::gate::capture_pre_init_gate_snapshot() must run before app_data::scope_desktop_instance()',
)

// Command registration (dev_test_channel::dev_test_channel_report)
const reportIdx = libRs.indexOf('dev_test_channel::dev_test_channel_report')
assert.ok(
  reportIdx !== -1,
  'lib.rs must register dev_test_channel::dev_test_channel_report in invoke handler',
)
// Verify the enclosing handler helper or block is gated by cfg(all(feature = "desktop", feature = "dev-test-channel"))
const beforeReport = libRs.slice(Math.max(0, reportIdx - 600), reportIdx)
assert.match(
  beforeReport,
  CFG_GATE,
  'dev_test_channel::dev_test_channel_report registration must be inside #[cfg(all(feature = "desktop", feature = "dev-test-channel"))]',
)

// Verify no unguarded references to dev_test_channel exist outside cfg-gated blocks
const lines = libRs.split('\n')
for (let i = 0; i < lines.length; i++) {
  const line = lines[i]
  if (line.trim().startsWith('//')) continue
  if (!line.includes('dev_test_channel')) continue
  // Must have the cfg gate within the enclosing attribute/block (up to 15 lines above, or enclosing fn)
  const lookback = lines.slice(Math.max(0, i - 15), i + 1).join('\n')
  assert.match(
    lookback,
    CFG_GATE,
    `lib.rs line ${i + 1} references dev_test_channel without #[cfg(all(feature = "desktop", feature = "dev-test-channel"))]: ${line.trim()}`,
  )
}

// 3. lib.rs safety invariants
assert.doesNotMatch(
  libRs,
  /generate_context!\(\)/,
  'lib.rs must not contain generate_context!()',
)
assert.doesNotMatch(
  libRs,
  /println!\([^\n]*\{token\}/,
  'lib.rs must not print {token} with println!',
)

// 4. Cargo.lock must remain untouched
const lockDiff = spawnSync('git', ['diff', '--stat', '--', 'src-tauri/Cargo.lock'], {
  cwd: repoRoot,
  encoding: 'utf8',
})
assert.equal(lockDiff.status, 0, `git diff Cargo.lock failed: ${lockDiff.stderr}`)
assert.equal(
  lockDiff.stdout.trim(),
  '',
  `src-tauri/Cargo.lock must remain untouched, got diff:\n${lockDiff.stdout}`,
)

console.log('dev-test-channel compile-time gate: passed')
