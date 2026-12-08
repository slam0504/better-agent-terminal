// Fork release & auto-update configuration consistency tests for
// slam0504/better-agent-terminal.
//
// Run with: pnpm run test:fork-release-config (or node tests/fork-release-config.test.mjs)

import * as assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const FORK_REPO = 'slam0504/better-agent-terminal'
const UPSTREAM_REPO = 'tony1223/better-agent-terminal'

let failures = 0
function test(name, fn) {
  try {
    fn()
    console.log('  ok  -', name)
  } catch (err) {
    failures++
    console.error('  FAIL-', name, '\n   ', err?.stack || err?.message || err)
  }
}

function readRepoFile(relPath) {
  return readFileSync(resolve(relPath), 'utf8')
}

function tryParseWorkflowYamlWithRuby(relPaths) {
  const probe = spawnSync('ruby', ['-e', 'puts RUBY_VERSION'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) {
    return null
  }
  const script = `
    require "yaml"
    require "json"
    out = {}
    ARGV.each do |path|
      out[path] = YAML.safe_load(File.read(path), aliases: true)
    end
    puts JSON.generate(out)
  `
  const res = spawnSync('ruby', ['-e', script, ...relPaths], { encoding: 'utf8' })
  assert.equal(
    res.status,
    0,
    `ruby YAML.safe_load failed:\n${res.stderr || res.stdout}`,
  )
  return JSON.parse(res.stdout)
}

function getSection(content, startMarker, endMarker) {
  const start = content.indexOf(startMarker)
  assert.notEqual(start, -1, `missing marker: ${startMarker}`)
  if (!endMarker) return content.slice(start)
  const end = content.indexOf(endMarker, start + startMarker.length)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return content.slice(start, end)
}

const releaseWorkflowPath = '.github/workflows/release.yml'
const dispatchWorkflowPath = '.github/workflows/release-tag-dispatch.yml'

const releaseYml = readRepoFile(releaseWorkflowPath)
const dispatchYml = readRepoFile(dispatchWorkflowPath)
const tauriConfRaw = readRepoFile('src-tauri/tauri.conf.json')
const tauriConf = JSON.parse(tauriConfRaw)
const packageJsonRaw = readRepoFile('package.json')
const packageJson = JSON.parse(packageJsonRaw)
const cargoToml = readRepoFile('src-tauri/Cargo.toml')
const updateRs = readRepoFile('src-tauri/src/commands/update.rs')
const generateManifestMjs = readRepoFile('scripts/generate-update-manifest.mjs')
const updateNotificationTsx = readRepoFile('renderer/src/components/UpdateNotification.tsx')
const aboutPanelTsx = readRepoFile('renderer/src/components/AboutPanel.tsx')
const settingsPanelTsx = readRepoFile('renderer/src/components/SettingsPanel.tsx')
const installSh = readRepoFile('install.sh')
const chocoNuspec = readRepoFile('choco/better-agent-terminal.nuspec')
const chocoInstallPs1 = readRepoFile('choco/tools/chocolateyinstall.ps1')
const setupWinRunnerPs1 = readRepoFile('scripts/setup-self-hosted-windows-runner.ps1')
const readmeMd = readRepoFile('README.md')

console.log('fork-release-config:')

// 1. YAML syntax & parsed structure (via Ruby when available, plus structural assertions)
const parsedWorkflows = tryParseWorkflowYamlWithRuby([releaseWorkflowPath, dispatchWorkflowPath])
if (parsedWorkflows) {
  test('workflows: YAML syntax valid (ruby -ryaml)', () => {
    assert.ok(parsedWorkflows[releaseWorkflowPath]?.jobs)
    assert.ok(parsedWorkflows[dispatchWorkflowPath]?.jobs)
  })

  test('release-tag-dispatch.yml (YAML AST): workflow_dispatch only, no push trigger', () => {
    const wf = parsedWorkflows[dispatchWorkflowPath]
    // Ruby YAML parses unquoted `on:` as boolean `true` under YAML 1.1
    const onBlock = wf.on ?? wf[true]
    assert.ok(onBlock && typeof onBlock === 'object', 'missing on: trigger block')
    assert.equal(onBlock.push, undefined, 'release-tag-dispatch.yml must NOT have on.push')
    assert.ok(onBlock.workflow_dispatch, 'must use workflow_dispatch')
    assert.equal(onBlock.workflow_dispatch.inputs?.release_tag?.required, true)
    assert.equal(onBlock.workflow_dispatch.inputs?.release_tag?.type, 'string')
  })

  test('release.yml (YAML AST): workflow_dispatch inputs, 9 desktop legs, 2 bat-server legs, gates', () => {
    const wf = parsedWorkflows[releaseWorkflowPath]
    const onBlock = wf.on ?? wf[true]
    assert.ok(onBlock && typeof onBlock === 'object', 'missing on: trigger block')
    assert.equal(onBlock.push, undefined, 'release.yml must NOT have on.push')
    assert.ok(onBlock.workflow_dispatch?.inputs?.release_tag, 'missing release_tag input')
    assert.equal(onBlock.workflow_dispatch?.inputs?.create_tag?.type, 'boolean')
    assert.equal(onBlock.workflow_dispatch?.inputs?.create_tag?.default, false)

    assert.equal(wf.jobs?.verify?.permissions?.contents, 'write')
    assert.equal(wf.jobs?.build?.strategy?.matrix?.include?.length, 9, 'must preserve all 9 desktop matrix legs')
    assert.equal(wf.jobs?.['bat-server-build']?.strategy?.matrix?.include?.length, 2, 'must preserve both bat-server legs')

    const chocoSteps = wf.jobs?.choco?.steps || []
    const checkoutStep = chocoSteps.find(s => s.name === 'Checkout code')
    const downloadWinStep = chocoSteps.find(s => s.name === 'Download Windows artifact')
    assert.ok(checkoutStep, 'choco Checkout code step missing')
    assert.ok(downloadWinStep, 'choco Download Windows artifact step missing')
    assert.doesNotMatch(String(checkoutStep.if || ''), /steps\.winartifact\.outcome/)
    assert.doesNotMatch(String(downloadWinStep.if || ''), /steps\.winartifact\.outcome/)
    assert.match(String(checkoutStep.if || ''), /steps\.gate\.outputs\.skip != 'true'/)
    assert.match(String(downloadWinStep.if || ''), /steps\.gate\.outputs\.skip != 'true'/)
  })
} else {
  console.log('  info- ruby unavailable; skipping ruby YAML AST check (using structural checks)')
}

// 2. release-tag-dispatch.yml structural contracts
test('release-tag-dispatch.yml: no push trigger, uses workflow_dispatch with release_tag regex validation', () => {
  assert.doesNotMatch(dispatchYml, /^\s*push\s*:/m)
  assert.match(dispatchYml, /^on:\s*\n\s+workflow_dispatch:/m)
  assert.match(dispatchYml, /release_tag:/)
  assert.match(dispatchYml, /\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\(-\[0-9A-Za-z\.-\]\+\)\?\$/)
  assert.match(dispatchYml, /gh workflow run release\.yml/)
  assert.doesNotMatch(dispatchYml, /tony1223\//)
  assert.doesNotMatch(dispatchYml, /tonyq-org\/homebrew-tap/)
})

// 3. release.yml structural contracts
test('release.yml: zero occurrences of tony1223/ or tonyq-org/homebrew-tap', () => {
  assert.doesNotMatch(releaseYml, /tony1223\//)
  assert.doesNotMatch(releaseYml, /tonyq-org\/homebrew-tap/)
})

test('release.yml: workflow_dispatch with create_tag and verify TAURI_SIGNING_PRIVATE_KEY preflight', () => {
  const onSection = getSection(releaseYml, '\non:\n', '\nenv:\n')
  assert.doesNotMatch(onSection, /^\s*push\s*:/m)
  assert.match(onSection, /^\s+workflow_dispatch:/m)
  assert.match(onSection, /create_tag:[^\n]*\n(?:[ \t]+[^\n]*\n)*?[ \t]+type:\s*boolean\s*\n[ \t]+default:\s*false/)

  const verifySection = getSection(releaseYml, '\n  verify:\n', '\n  create-release:\n')
  assert.match(verifySection, /permissions:\s*\n\s+contents:\s*write/)
  assert.match(verifySection, /TAURI_SIGNING_PRIVATE_KEY:\s*\$\{\{\s*secrets\.TAURI_SIGNING_PRIVATE_KEY\s*\}\}/)
  assert.match(verifySection, /if \[ -z "\$\{TAURI_SIGNING_PRIVATE_KEY:-\}" \]; then/)
  assert.match(verifySection, /tauri signer generate/)
  assert.match(verifySection, /docs\/release-fork-setup\.md/)
})

test('release.yml: Ensure release tag exists handles exact tag check and create_tag', () => {
  const tagStep = getSection(releaseYml, '- name: Ensure release tag exists', '- name: Validate recovery inputs')
  assert.match(tagStep, /gh api -i "repos\/\$GH_REPO\/git\/ref\/tags\/\$RELEASE_TAG"/)
  assert.match(tagStep, /"\$status" != "404"/)
  assert.match(tagStep, /jq -c --arg ref "refs\/tags\/\$RELEASE_TAG"/)
  assert.match(tagStep, /select\(\.ref == \$ref\)/)
  assert.match(tagStep, /gh api "repos\/\$GH_REPO\/git\/tags\/\$obj_sha"/)
  assert.match(tagStep, /gh api --method POST "repos\/\$GH_REPO\/git\/refs"/)
  assert.match(tagStep, /CREATE_TAG.*=.*"true"/)
})

test('release.yml: optional Apple signing and empty secret unsetting in mac/win and Linux build steps', () => {
  const macSignStep = getSection(releaseYml, '- name: Verify macOS signing secrets', '- name: Verify Apple notarization credentials')
  assert.match(macSignStep, /id:\s*mac-signing/)
  assert.match(macSignStep, /configured=false/)
  assert.match(macSignStep, /configured=true/)
  assert.match(macSignStep, /Partial Apple Developer ID configuration/)

  const notarizeStep = getSection(releaseYml, '- name: Verify Apple notarization credentials', '- name: Prepare Tauri bundle resources')
  assert.match(notarizeStep, /steps\.mac-signing\.outputs\.configured == 'true'/)

  const signResStep = getSection(releaseYml, '- name: Sign macOS resource binaries', '- name: Build Linux Tauri release bundle')
  assert.match(signResStep, /steps\.mac-signing\.outputs\.configured == 'true'/)

  const linuxBuildStep = getSection(releaseYml, '- name: Build Linux Tauri release bundle', '- name: Diagnose arm64 AppImage failure')
  assert.doesNotMatch(linuxBuildStep, /APPLE_/)
  assert.match(linuxBuildStep, /unset TAURI_SIGNING_PRIVATE_KEY_PASSWORD/)

  const macWinBuildStep = getSection(releaseYml, '- name: Build Tauri release bundle', '- name: Record built stable Rust crates')
  assert.match(macWinBuildStep, /for v in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_SIGNING_IDENTITY APPLE_PROVIDER_SHORT_NAME TAURI_SIGNING_PRIVATE_KEY_PASSWORD; do/)
  assert.match(macWinBuildStep, /unset "\$v"/)
})

test('release.yml: manifests GH_REPO and Homebrew tap gating on TAP_GITHUB_TOKEN + vars.HOMEBREW_TAP_REPOSITORY', () => {
  const ensureManifests = getSection(releaseYml, '- name: Ensure manifests release exists', '- name: Publish update manifests')
  assert.match(ensureManifests, /GH_REPO:\s*\$\{\{\s*github\.repository\s*\}\}/)

  const publishManifests = getSection(releaseYml, '- name: Publish update manifests', '- name: Check if Homebrew tap update is configured')
  assert.match(publishManifests, /GH_REPO:\s*\$\{\{\s*github\.repository\s*\}\}/)

  const tapGate = getSection(releaseYml, '- name: Check if Homebrew tap update is configured', '- name: Update Homebrew tap\n')
  assert.match(tapGate, /id:\s*homebrew-tap/)
  assert.match(tapGate, /TAP_GITHUB_TOKEN:\s*\$\{\{\s*secrets\.TAP_GITHUB_TOKEN\s*\}\}/)
  assert.match(tapGate, /HOMEBREW_TAP_REPOSITORY:\s*\$\{\{\s*vars\.HOMEBREW_TAP_REPOSITORY\s*\}\}/)
  assert.match(tapGate, /configured=true/)
  assert.match(tapGate, /configured=false/)

  const tapStable = getSection(releaseYml, '- name: Update Homebrew tap\n', '- name: Update Homebrew tap (pre-release)')
  assert.match(tapStable, /steps\.homebrew-tap\.outputs\.configured == 'true'/)
  assert.match(tapStable, /repository:\s*\$\{\{\s*vars\.HOMEBREW_TAP_REPOSITORY\s*\}\}/)

  const tapPre = getSection(releaseYml, '- name: Update Homebrew tap (pre-release)', '- name: Clear the in-progress banner')
  assert.match(tapPre, /steps\.homebrew-tap\.outputs\.configured == 'true'/)
  assert.match(tapPre, /repository:\s*\$\{\{\s*vars\.HOMEBREW_TAP_REPOSITORY\s*\}\}/)

  // GitHub Actions forbids referencing `secrets.*` directly in any job/step `if:` expression
  for (const [label, content] of [
    [releaseWorkflowPath, releaseYml],
    [dispatchWorkflowPath, dispatchYml],
  ]) {
    for (const line of content.split(/\r?\n/)) {
      if (/^\s*if\s*:/.test(line)) {
        assert.doesNotMatch(
          line,
          /\bsecrets\./,
          `${label} must not reference secrets.* inside an if: expression: ${line.trim()}`,
        )
      }
    }
  }
})

test('release.yml: choco gated on ENABLE_CHOCO_PUBLISH == true + CHOCO_API_KEY without premature winartifact check', () => {
  const chocoSection = getSection(releaseYml, '\n  choco:\n', '\n  bat-server-build:\n')
  assert.match(chocoSection, /CHOCO_API_KEY:\s*\$\{\{\s*secrets\.CHOCO_API_KEY\s*\}\}/)
  assert.match(chocoSection, /ENABLE_CHOCO_PUBLISH:\s*\$\{\{\s*vars\.ENABLE_CHOCO_PUBLISH\s*\}\}/)
  assert.match(chocoSection, /"\$\{ENABLE_CHOCO_PUBLISH:-\}" = "true".*"\$\{CHOCO_API_KEY:-\}"/)

  const checkoutStep = getSection(chocoSection, '- name: Checkout code', '- name: Download Windows artifact')
  assert.match(checkoutStep, /if:\s*steps\.gate\.outputs\.skip != 'true'/)
  assert.doesNotMatch(checkoutStep, /steps\.winartifact\.outcome == 'success'/)

  const downloadStep = getSection(chocoSection, '- name: Download Windows artifact', '- name: Skip Chocolatey without a Windows installer')
  assert.match(downloadStep, /if:\s*steps\.gate\.outputs\.skip != 'true'/)
  assert.doesNotMatch(downloadStep, /steps\.winartifact\.outcome == 'success'/)

  const packStep = getSection(chocoSection, '- name: Pack and push', null)
  assert.match(packStep, /if:\s*steps\.gate\.outputs\.skip != 'true' && steps\.winartifact\.outcome == 'success'/)
})

test('release.yml: bat-server-build explicitly passes VERSION: ${{ env.RELEASE_TAG }} in Update version metadata', () => {
  const batServerSection = getSection(releaseYml, '\n  bat-server-build:\n', '\n  bat-server-publish:\n')
  const updateVersionStep = getSection(batServerSection, '- name: Update version metadata', '- name: Prepare bundle resources')
  assert.match(updateVersionStep, /VERSION:\s*\$\{\{\s*env\.RELEASE_TAG\s*\}\}/)
})

// 4. src-tauri/tauri.conf.json, package.json, src-tauri/Cargo.toml identity & updater config
test('src-tauri/tauri.conf.json: preserves identity, valid minisign pubkey, and fork updater endpoints', () => {
  assert.equal(tauriConf.productName, 'BetterAgentTerminal')
  assert.equal(tauriConf.mainBinaryName, 'BetterAgentTerminal')
  assert.equal(tauriConf.identifier, 'org.tonyq.better-agent-terminal')
  assert.equal(tauriConf.version, '0.0.1-dev')

  const pubkey = tauriConf.plugins?.updater?.pubkey
  assert.equal(typeof pubkey, 'string')
  assert.ok(pubkey.length > 0, 'pubkey must be non-empty')
  assert.match(pubkey, /^[A-Za-z0-9+/]+={0,2}$/, 'pubkey must be valid base64')
  const decodedPubkey = Buffer.from(pubkey, 'base64').toString('utf8')
  assert.ok(
    decodedPubkey.startsWith('untrusted comment: minisign public key'),
    `decoded pubkey must start with "untrusted comment: minisign public key", got: ${JSON.stringify(decodedPubkey)}`,
  )

  const endpoints = tauriConf.plugins?.updater?.endpoints
  assert.ok(Array.isArray(endpoints) && endpoints.length > 0, 'updater.endpoints must be non-empty')
  for (const endpoint of endpoints) {
    assert.ok(endpoint.includes(FORK_REPO), `endpoint must point to ${FORK_REPO}: ${endpoint}`)
    assert.ok(!endpoint.includes('tony1223'), `endpoint must not reference tony1223: ${endpoint}`)
  }
  assert.deepEqual(endpoints, [
    `https://github.com/${FORK_REPO}/releases/download/manifests/latest-stable-all-in-one.json`,
  ])
})

test('package.json and src-tauri/Cargo.toml: preserve package identity', () => {
  assert.equal(packageJson.name, 'better-agent-terminal')
  assert.equal(packageJson.version, '0.0.1-dev')
  assert.equal(
    packageJson.scripts?.['test:fork-release-config'],
    'node tests/fork-release-config.test.mjs',
  )
  assert.match(cargoToml, /^name\s*=\s*"better-agent-terminal"/m)
  assert.match(cargoToml, /^default-run\s*=\s*"better-agent-terminal"/m)
})

// 5. SPEC Section 3.1 files point to slam0504/better-agent-terminal and not active tony1223 URLs
test('SPEC 3.1 files: all active updater/release/install/UI URLs point to slam0504/better-agent-terminal', () => {
  // src-tauri/src/commands/update.rs
  assert.match(updateRs, /const GITHUB_LATEST_RELEASE:\s*&str\s*=\s*\n?\s*"https:\/\/api\.github\.com\/repos\/slam0504\/better-agent-terminal\/releases\/latest"/)
  assert.match(updateRs, /const MANIFEST_BASE:\s*&str\s*=\s*\n?\s*"https:\/\/github\.com\/slam0504\/better-agent-terminal\/releases\/download\/manifests"/)
  assert.doesNotMatch(updateRs.replace(/#\[cfg\(test\)\][\s\S]*$/m, ''), /tony1223/)

  // scripts/generate-update-manifest.mjs
  assert.match(generateManifestMjs, /const DEFAULT_REPO = 'slam0504\/better-agent-terminal'/)
  assert.doesNotMatch(generateManifestMjs, /tony1223/)

  // renderer/src/components/UpdateNotification.tsx
  assert.ok(updateNotificationTsx.includes(`https://github.com/${FORK_REPO}/releases`))
  assert.doesNotMatch(updateNotificationTsx, /tony1223/)

  // renderer/src/components/AboutPanel.tsx
  assert.ok(aboutPanelTsx.includes(`https://github.com/${FORK_REPO}`))
  assert.ok(aboutPanelTsx.includes(`github.com/${FORK_REPO}`))
  assert.doesNotMatch(aboutPanelTsx, /tony1223/)

  // renderer/src/components/SettingsPanel.tsx
  const remoteMatches = settingsPanelTsx.match(/https:\/\/github\.com\/slam0504\/better-agent-terminal#remote-access--mobile-connect/g) || []
  assert.ok(remoteMatches.length >= 2, 'SettingsPanel.tsx should have both Remote Access & Mobile Connect links pointing to fork')
  assert.doesNotMatch(settingsPanelTsx, /tony1223/)

  // install.sh (allow historical issue #113 comment)
  assert.match(installSh, /^REPO="slam0504\/better-agent-terminal"/m)
  const installWithoutIssue113 = installSh.replace(
    /https:\/\/github\.com\/tony1223\/better-agent-terminal\/issues\/113/g,
    '',
  )
  assert.doesNotMatch(installWithoutIssue113, /tony1223/)

  // choco/better-agent-terminal.nuspec (preserve TonyQ attribution)
  assert.ok(chocoNuspec.includes(`https://github.com/${FORK_REPO}`))
  assert.ok(chocoNuspec.includes(`https://raw.githubusercontent.com/${FORK_REPO}/main/assets/icon-128.png`))
  assert.ok(chocoNuspec.includes(`https://github.com/${FORK_REPO}/releases`))
  assert.ok(chocoNuspec.includes('<authors>TonyQ CO., LTD.</authors>'))
  assert.doesNotMatch(chocoNuspec, /tony1223/)

  // choco/tools/chocolateyinstall.ps1
  assert.ok(chocoInstallPs1.includes(`https://github.com/${FORK_REPO}/releases/download/`))
  assert.doesNotMatch(chocoInstallPs1, /tony1223/)

  // scripts/setup-self-hosted-windows-runner.ps1
  assert.ok(setupWinRunnerPs1.includes(`-Repo ${FORK_REPO}`))
  assert.doesNotMatch(setupWinRunnerPs1, /tony1223/)

  // README.md (preserve TonyQ - @tony1223 author attribution, l.tonyq.org, and historical issue #117)
  assert.ok(readmeMd.includes(`https://github.com/${FORK_REPO}/releases/latest`))
  assert.ok(readmeMd.includes(`https://github.com/${FORK_REPO}.git`))
  assert.ok(readmeMd.includes(`https://raw.githubusercontent.com/${FORK_REPO}/main/install.sh`))
  assert.ok(readmeMd.includes('docs/release-fork-setup.md'))
  assert.ok(readmeMd.includes('@tony1223'))
  assert.ok(readmeMd.includes('https://github.com/tony1223/better-agent-terminal/issues/117'))
  assert.doesNotMatch(readmeMd, /tonyq-org\/tap\/better-agent-terminal/)
  const readmeWithoutAllowedRefs = readmeMd
    .replaceAll(`https://github.com/${UPSTREAM_REPO}/issues/117`, '')
    .replaceAll('https://github.com/tony1223', '')
    .replaceAll('@tony1223', '')
  assert.doesNotMatch(readmeWithoutAllowedRefs, /tony1223/)
})

// 6. docs/release-fork-setup.md
test('docs/release-fork-setup.md: exists and documents keygen, pubkey, required and optional secrets/vars', () => {
  assert.ok(existsSync(resolve('docs/release-fork-setup.md')), 'docs/release-fork-setup.md must exist')
  const setupDoc = readRepoFile('docs/release-fork-setup.md')

  const requiredTokens = [
    FORK_REPO,
    'tauri signer generate',
    'pubkey',
    'src-tauri/tauri.conf.json',
    'TAURI_SIGNING_PRIVATE_KEY',
    'APPLE_CERTIFICATE',
    'APPLE_CERTIFICATE_PASSWORD',
    'APPLE_ID',
    'APPLE_PASSWORD',
    'APPLE_TEAM_ID',
    'TAP_GITHUB_TOKEN',
    'HOMEBREW_TAP_REPOSITORY',
    'CHOCO_API_KEY',
    'ENABLE_CHOCO_PUBLISH',
    'WIN_RUNNER_LABELS',
    'workflow_dispatch',
    'create_tag',
  ]
  for (const token of requiredTokens) {
    assert.ok(setupDoc.includes(token), `docs/release-fork-setup.md missing expected token: ${token}`)
  }
})

console.log(failures === 0 ? '\nfork-release-config: passed' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
