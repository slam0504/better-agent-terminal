import {
  registerPanelStateProvider,
  registerTargetResolver,
  type BridgeDocument,
  type BridgeElement,
  type ResolvedTarget,
} from './dev-test-bridge'

export interface G5PanelState {
  activePanel: 'folder-picker' | 'profiles' | 'settings' | 'claude' | 'terminal' | 'workspace' | null
  settingsOpen: boolean
  settingsTab: string | null
  profilesOpen: boolean
  folderPickerOpen: boolean
  addMenuOpen: boolean
  claudeInputVisible: boolean
  activeProfileName: string | null
  streaming: boolean
}

interface SelectorTargetSpec {
  selectors: string[]
  sensitive?: boolean
  multi?: boolean
  sessionScoped?: boolean
}

const SELECTOR_TARGETS: Record<string, SelectorTargetSpec> = {
  // Sidebar
  sidebar_profiles: { selectors: ['[data-testid="sidebar-profiles"]'] },
  sidebar_settings: { selectors: ['[data-testid="sidebar-settings"]'] },
  settings_open: { selectors: ['[data-testid="sidebar-settings"]'] },
  sidebar_add_workspace: { selectors: ['[data-testid="sidebar-add-workspace"]', '.add-workspace-btn'] },
  sidebar_profile_badge: { selectors: ['[data-testid="sidebar-profile-badge"]', '.sidebar-profile-badge'] },

  // ProfilePanel
  profiles_save_current: { selectors: ['[data-testid="profiles-save-current"]'] },
  profiles_add_local: { selectors: ['[data-testid="profiles-add-local"]'] },
  profiles_add_remote: { selectors: ['[data-testid="profiles-add-remote"]'] },
  profiles_name_input: { selectors: ['[data-testid="profiles-name-input"]'] },
  profiles_url_input: { selectors: ['[data-testid="profiles-url-input"]'] },
  profiles_host_input: { selectors: ['[data-testid="profiles-host-input"]'] },
  profiles_port_input: { selectors: ['[data-testid="profiles-port-input"]'] },
  profiles_token_input: { selectors: ['[data-testid="profiles-token-input"]'], sensitive: true },
  profiles_fingerprint_input: { selectors: ['[data-testid="profiles-fingerprint-input"]'] },
  profiles_ssh_target_input: { selectors: ['[data-testid="profiles-ssh-target-input"]'] },
  profiles_fetch: { selectors: ['[data-testid="profiles-fetch"]'] },
  profiles_remote_select: { selectors: ['[data-testid="profiles-remote-select"]'] },
  profiles_create: { selectors: ['[data-testid="profiles-create-btn"]'] },
  common_create: { selectors: ['[data-testid="profiles-create-btn"]', '[data-testid="folderpicker-create-btn"]'] },
  profile_row_text: { selectors: ['.profile-item'], multi: true },
  panel_close: { selectors: ['[data-testid="panel-close"]', '.settings-close', '.close-btn'] },

  // FolderPicker
  folderpicker_path_input: { selectors: ['[data-testid="folderpicker-path-input"]'] },
  folderpicker_go: { selectors: ['[data-testid="folderpicker-go"]'] },
  folderpicker_use_current: { selectors: ['[data-testid="folderpicker-use-current"]'] },
  folderpicker_create: { selectors: ['[data-testid="folderpicker-create-btn"]'] },

  // SettingsPanel & Remote Access
  settings_tab_general: { selectors: ['[data-testid="settings-tab-general"]'] },
  settings_tab_agent: { selectors: ['[data-testid="settings-tab-agent"]'] },
  settings_tab_remote: { selectors: ['[data-testid="settings-tab-remote"]'] },
  settings_tab_accounts: { selectors: ['[data-testid="settings-tab-accounts"]'] },
  settings_tab_runtime: { selectors: ['[data-testid="settings-tab-runtime"]'] },
  settings_tab_advanced: { selectors: ['[data-testid="settings-tab-advanced"]'] },
  settings_remote_autostart: { selectors: ['[data-testid="settings-remote-autostart"]'] },
  settings_remote_access_autostart: { selectors: ['[data-testid="settings-remote-autostart"]'] },
  settings_remote_port: { selectors: ['[data-testid="settings-remote-port"]'] },
  settings_remote_access_port: { selectors: ['[data-testid="settings-remote-port"]'] },
  settings_remote_bind: { selectors: ['[data-testid="settings-remote-bind"]'] },
  settings_remote_access_bind: { selectors: ['[data-testid="settings-remote-bind"]'] },
  settings_remote_start: { selectors: ['[data-testid="settings-remote-start"]'] },
  settings_remote_access_start: { selectors: ['[data-testid="settings-remote-start"]'] },
  settings_remote_stop: { selectors: ['[data-testid="settings-remote-stop"]'] },
  settings_remote_access_stop: { selectors: ['[data-testid="settings-remote-stop"]'] },
  settings_connection_url: { selectors: ['[data-testid="settings-connection-url"]'], sensitive: true },
  settings_remote_connection_url: { selectors: ['[data-testid="settings-connection-url"]'], sensitive: true },
  settings_remote_access_connection_url: { selectors: ['[data-testid="settings-connection-url"]'], sensitive: true },
  settings_token_field: { selectors: ['[data-testid="settings-token-field"]'], sensitive: true },
  settings_remote_access_token: { selectors: ['[data-testid="settings-token-field"]'], sensitive: true },
  settings_remote_token: { selectors: ['[data-testid="settings-token-field"]'], sensitive: true },
  settings_rotate_token: { selectors: ['[data-testid="settings-rotate-token"]'] },
  settings_remote_access_rotate_token: { selectors: ['[data-testid="settings-rotate-token"]'] },
  settings_fingerprint_field: { selectors: ['[data-testid="settings-fingerprint-field"]'] },
  settings_remote_fingerprint: { selectors: ['[data-testid="settings-fingerprint-field"]'] },
  settings_remote_access_fingerprint: { selectors: ['[data-testid="settings-fingerprint-field"]'] },
  settings_fugu_api_key: { selectors: ['[data-testid="settings-fugu-api-key"]'], sensitive: true },

  // ThumbnailBar
  thumbnail_add: { selectors: ['[data-testid="thumbnail-add"]', '.thumbnail-add-btn'] },

  // MainPanel
  terminal_restart: { selectors: ['[data-testid="terminal-restart"]'], sessionScoped: true },

  // ClaudeAgentPanel
  claude_prompt_input: { selectors: ['[data-testid="claude-input"]', 'textarea.claude-input'], sessionScoped: true },
  'claude-input': { selectors: ['[data-testid="claude-input"]', 'textarea.claude-input'], sessionScoped: true },
  'claude-prompt-input': { selectors: ['[data-testid="claude-input"]', 'textarea.claude-input'], sessionScoped: true },
  claude_send: { selectors: ['[data-testid="claude-send"]', '.claude-send-btn:not(.claude-stop-btn)'], sessionScoped: true },
  'claude-send': { selectors: ['[data-testid="claude-send"]', '.claude-send-btn:not(.claude-stop-btn)'], sessionScoped: true },
  claude_stop: { selectors: ['[data-testid="claude-stop"]', '.claude-stop-btn'], sessionScoped: true },
  'claude-stop': { selectors: ['[data-testid="claude-stop"]', '.claude-stop-btn'], sessionScoped: true },
  claude_reload: { selectors: ['[data-testid="claude-reload"]', '.claude-session-reload'], sessionScoped: true },
}

function queryFirst(doc: BridgeDocument, selectors: string[]): BridgeElement | null {
  for (const selector of selectors) {
    const el = doc.querySelector(selector)
    if (el) return el
  }
  return null
}

function queryAllFirst(doc: BridgeDocument, selectors: string[]): BridgeElement[] {
  for (const selector of selectors) {
    const matches = Array.from(doc.querySelectorAll(selector))
    if (matches.length > 0) return matches
  }
  return []
}

function isReloadingElement(el: BridgeElement): boolean {
  if (el.disabled === true || el.getAttribute('disabled') !== null) return true
  return (el.textContent ?? '').includes('Reloading')
}

type ChainBridgeElement = BridgeElement & {
  parentElement?: ChainBridgeElement | null
}

function isElementChainVisible(el: BridgeElement | null, doc: BridgeDocument): boolean {
  if (!el) return false
  const getComputed = doc.defaultView?.getComputedStyle
  const visited = new Set<ChainBridgeElement>()
  let node: ChainBridgeElement | null | undefined = el as ChainBridgeElement

  while (node && !visited.has(node)) {
    visited.add(node)
    if (
      node.hidden === true ||
      node.getAttribute('hidden') !== null ||
      node.getAttribute('aria-hidden') === 'true'
    ) {
      return false
    }
    if (node.style?.display === 'none' || node.style?.visibility === 'hidden') {
      return false
    }
    if (typeof getComputed === 'function') {
      try {
        const computed = getComputed(node as unknown as Element)
        if (computed?.display === 'none' || computed?.visibility === 'hidden') {
          return false
        }
      } catch {
        // Ignore non-DOM stub elements when getComputedStyle rejects them.
      }
    }
    const classTokens = (node.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean)
    if (classTokens.includes('terminal-wrapper') && classTokens.includes('hidden')) {
      return false
    }
    if (classTokens.includes('workspace-container') && !classTokens.includes('active')) {
      return false
    }
    node = node.parentElement
  }

  return true
}

function queryFirstVisible(doc: BridgeDocument, selectors: string[]): BridgeElement | null {
  for (const selector of selectors) {
    const matches = Array.from(doc.querySelectorAll(selector))
    for (const el of matches) {
      if (isElementChainVisible(el, doc)) return el
    }
  }
  return null
}

function queryVisibleUnique(doc: BridgeDocument, selectors: string[]): ResolvedTarget | null {
  const seen = new Set<BridgeElement>()
  const visible: BridgeElement[] = []
  for (const selector of selectors) {
    const matches = Array.from(doc.querySelectorAll(selector))
    for (const el of matches) {
      if (seen.has(el)) continue
      seen.add(el)
      if (isElementChainVisible(el, doc)) {
        visible.push(el)
      }
    }
  }

  if (visible.length === 0) return null
  if (visible.length === 1) return { element: visible[0] }

  const ambiguousError = (): never => {
    throw new Error('ambiguous_target: multiple visible session elements match')
  }
  return {
    elements: visible,
    click: ambiguousError,
    setValue: ambiguousError,
    getValue: ambiguousError,
  }
}

function isVisibleElement(el: BridgeElement | null, doc: BridgeDocument): boolean {
  return isElementChainVisible(el, doc)
}

function detectActiveSettingsTab(doc: BridgeDocument): string | null {
  const activeTab = queryFirst(doc, ['button.settings-tab-btn.active', '.settings-tab-btn.active'])
  if (!activeTab) return null
  const testId = activeTab.getAttribute('data-testid')
  if (testId && testId.startsWith('settings-tab-')) {
    return testId.slice('settings-tab-'.length)
  }
  const text = (activeTab.textContent ?? '').trim().toLowerCase()
  return text || null
}

export function getG5PanelState(doc: BridgeDocument): G5PanelState {
  const folderPickerEl = queryFirst(doc, ['[data-testid="folder-picker"]', '.folder-picker'])
  const profilePanelEl = queryFirst(doc, ['[data-testid="profile-panel"]'])
  const settingsPanelEl = queryFirst(doc, ['[data-testid="settings-panel"]'])
  const addMenuEl = queryFirst(doc, ['[data-testid="thumbnail-add-menu"]', '.thumbnail-add-menu'])
  const claudeInputEl = queryFirstVisible(doc, ['[data-testid="claude-input"]', 'textarea.claude-input'])
  const stopBtnEl = queryFirstVisible(doc, ['[data-testid="claude-stop"]', '.claude-stop-btn'])
  const terminalEl = queryFirstVisible(doc, ['[data-testid="terminal-restart"]', '.main-panel'])
  const sidebarEl = queryFirst(doc, ['[data-testid="sidebar-profiles"]', '.sidebar'])
  const badgeEl = queryFirst(doc, ['[data-testid="sidebar-profile-badge"]', '.sidebar-profile-badge'])

  const folderPickerOpen = isVisibleElement(folderPickerEl, doc)
  const profilesOpen = isVisibleElement(profilePanelEl, doc)
  const settingsOpen = isVisibleElement(settingsPanelEl, doc)
  const addMenuOpen = isVisibleElement(addMenuEl, doc)
  const claudeInputVisible = isVisibleElement(claudeInputEl, doc)
  const streaming = isVisibleElement(stopBtnEl, doc)

  let activePanel: G5PanelState['activePanel'] = null
  if (folderPickerOpen) {
    activePanel = 'folder-picker'
  } else if (profilesOpen) {
    activePanel = 'profiles'
  } else if (settingsOpen) {
    activePanel = 'settings'
  } else if (claudeInputVisible) {
    activePanel = 'claude'
  } else if (isVisibleElement(terminalEl, doc)) {
    activePanel = 'terminal'
  } else if (isVisibleElement(sidebarEl, doc)) {
    activePanel = 'workspace'
  }

  const badgeText = (badgeEl?.textContent ?? '').trim()

  return {
    activePanel,
    settingsOpen,
    settingsTab: settingsOpen ? detectActiveSettingsTab(doc) : null,
    profilesOpen,
    folderPickerOpen,
    addMenuOpen,
    claudeInputVisible,
    activeProfileName: badgeText || null,
    streaming,
  }
}

export function resolveG5Target(target: string, doc: BridgeDocument): ResolvedTarget | null {
  if (target === 'panel_state') {
    return {
      element: null,
      getValue: () => getG5PanelState(doc),
    }
  }

  if (target === 'add_menu_claude_agent') {
    const direct = doc.querySelector('[data-testid="add-menu-claude-agent"]')
    if (direct) return { element: direct }
    const candidates = Array.from(doc.querySelectorAll('.thumbnail-add-menu .thumbnail-add-menu-item')).filter(
      (el) => (el.textContent ?? '').trim() === 'Claude Agent',
    )
    const fallback = candidates.length > 0 ? candidates[candidates.length - 1] : null
    return { element: fallback }
  }

  if (target === 'profiles_remote_option') {
    const select = queryFirst(doc, ['[data-testid="profiles-remote-select"]'])
    if (!select) return { element: null, elements: [] }
    const options = Array.from(doc.querySelectorAll('[data-testid="profiles-remote-select"] option'))
    return { element: options[0] ?? null, elements: options }
  }

  if (target === 'claude_reloading') {
    const unique = queryVisibleUnique(doc, ['[data-testid="claude-reload"]', '.claude-session-reload'])
    if (!unique) return { element: null }
    if (unique.elements) return unique
    return {
      element: unique.element && isReloadingElement(unique.element) ? unique.element : null,
    }
  }

  const spec = SELECTOR_TARGETS[target]
  if (!spec) return null

  if (spec.sessionScoped) {
    const unique = queryVisibleUnique(doc, spec.selectors)
    if (!unique) {
      return { element: null, sensitive: spec.sensitive }
    }
    return {
      ...unique,
      sensitive: spec.sensitive,
    }
  }

  if (spec.multi) {
    const matches = queryAllFirst(doc, spec.selectors)
    return {
      element: matches[0] ?? null,
      elements: matches,
      sensitive: spec.sensitive,
    }
  }

  return {
    element: queryFirst(doc, spec.selectors),
    sensitive: spec.sensitive,
  }
}

let unregisterActive: (() => void) | null = null

export function registerG5Targets(): () => void {
  if (unregisterActive) {
    unregisterActive()
    unregisterActive = null
  }
  const unsubTarget = registerTargetResolver(resolveG5Target)
  const unsubPanel = registerPanelStateProvider(getG5PanelState)
  const cleanup = () => {
    unsubTarget()
    unsubPanel()
    if (unregisterActive === cleanup) {
      unregisterActive = null
    }
  }
  unregisterActive = cleanup
  return cleanup
}

registerG5Targets()
