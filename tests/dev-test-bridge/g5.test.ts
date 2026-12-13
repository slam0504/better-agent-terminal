import { describe, it, beforeEach, afterEach } from 'node:test'
import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  createDevTestBridge,
  clearTargetResolvers,
  clearPanelStateProviders,
  type BridgeDocument,
  type BridgeElement,
  type DevTestRequest,
} from '../../renderer/src/dev-test-bridge'
import {
  registerG5Targets,
  resolveG5Target,
  getG5PanelState,
} from '../../renderer/src/dev-test-targets'
import { parseConnectionUrl } from '../../renderer/src/utils/connection-url'

// --- Lightweight DOM Stub (supports tag, #id, .class, [attr=val], descendants) ---

class StubEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  target: StubElement | null = null

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
    this.type = type
    this.bubbles = init?.bubbles ?? false
    this.cancelable = init?.cancelable ?? false
  }
}

type EventListenerFn = (event: StubEvent) => void

function matchesSingleSegment(el: StubElement, segment: string): boolean {
  let rest = segment.trim()
  if (!rest) return false

  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest)
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }

  while (rest.length > 0) {
    if (rest.startsWith('#')) {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest)
      if (!m || el.id !== m[1]) return false
      rest = rest.slice(m[0].length)
    } else if (rest.startsWith('.')) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest)
      if (!m) return false
      const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
      if (!classes.includes(m[1])) return false
      rest = rest.slice(m[0].length)
    } else if (rest.startsWith('[')) {
      const eqMatch = /^\[([a-zA-Z0-9_-]+)=["']?([^"'\]]*)["']?\]/.exec(rest)
      if (eqMatch) {
        if (el.getAttribute(eqMatch[1]) !== eqMatch[2]) return false
        rest = rest.slice(eqMatch[0].length)
      } else {
        const hasMatch = /^\[([a-zA-Z0-9_-]+)\]/.exec(rest)
        if (!hasMatch || el.getAttribute(hasMatch[1]) === null) return false
        rest = rest.slice(hasMatch[0].length)
      }
    } else if (rest.startsWith(':not(')) {
      const closeIdx = rest.indexOf(')')
      if (closeIdx < 0) return false
      const inner = rest.slice(5, closeIdx)
      if (matchesSingleSegment(el, inner)) return false
      rest = rest.slice(closeIdx + 1)
    } else {
      return false
    }
  }
  return true
}

function matchesSelectorChain(el: StubElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return false
  if (!matchesSingleSegment(el, parts[parts.length - 1])) return false
  let cursor: StubElement | null = el.parentElement
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    while (cursor && !matchesSingleSegment(cursor, parts[i])) {
      cursor = cursor.parentElement
    }
    if (!cursor) return false
    cursor = cursor.parentElement
  }
  return true
}

class StubElement implements BridgeElement {
  readonly tagName: string
  id: string
  textContent: string
  disabled = false
  hidden = false
  style: { display?: string; visibility?: string } = {}
  parentElement: StubElement | null = null
  children: StubElement[] = []
  clickedCount = 0
  private attrs = new Map<string, string>()
  private listeners = new Map<string, EventListenerFn[]>()

  constructor(tagName: string, attrs: Record<string, string> = {}, textContent = '') {
    this.tagName = tagName.toUpperCase()
    this.id = attrs.id ?? ''
    this.textContent = textContent
    for (const [k, v] of Object.entries(attrs)) {
      this.attrs.set(k, v)
    }
    if (attrs.disabled !== undefined) {
      this.disabled = true
    }
  }

  appendChild(child: StubElement): StubElement {
    child.parentElement = this
    this.children.push(child)
    return child
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
    if (name === 'id') this.id = value
    if (name === 'disabled') this.disabled = true
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
    if (name === 'disabled') this.disabled = false
  }

  addEventListener(type: string, listener: EventListenerFn): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  dispatchEvent(event: StubEvent): boolean {
    if (!event.target) event.target = this
    let current: StubElement | null = this
    while (current) {
      const list = current.listeners.get(event.type) ?? []
      for (const fn of list) fn(event)
      if (!event.bubbles) break
      current = current.parentElement
    }
    return true
  }

  click(): void {
    if (this.disabled) return
    this.clickedCount += 1
    this.dispatchEvent(new StubEvent('click', { bubbles: true, cancelable: true }))
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((part) => matchesSelectorChain(this, part))
  }

  querySelectorAll(selector: string): StubElement[] {
    const results: StubElement[] = []
    const walk = (node: StubElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) results.push(child)
        walk(child)
      }
    }
    walk(this)
    return results
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class StubHTMLInputElement extends StubElement {
  private _rawValue = ''

  constructor(attrs: Record<string, string> = {}) {
    super('input', attrs)
  }

  get value(): string {
    return this._rawValue
  }

  set value(next: string) {
    this._rawValue = String(next)
  }
}

class StubHTMLTextAreaElement extends StubElement {
  private _rawValue = ''

  constructor(attrs: Record<string, string> = {}) {
    super('textarea', attrs)
  }

  get value(): string {
    return this._rawValue
  }

  set value(next: string) {
    this._rawValue = String(next)
  }
}

class StubHTMLSelectElement extends StubElement {
  private _rawValue = ''
  nativeSetterCalls = 0

  constructor(attrs: Record<string, string> = {}) {
    super('select', attrs)
  }

  get value(): string {
    return this._rawValue
  }

  set value(next: string) {
    this.nativeSetterCalls += 1
    this._rawValue = String(next)
  }
}

function createStubDocument(): {
  doc: BridgeDocument
  body: StubElement
  root: StubElement
} {
  const body = new StubElement('body')
  const root = new StubElement('div', { id: 'root' })
  body.appendChild(root)

  const doc: BridgeDocument = {
    body,
    defaultView: {
      Event: StubEvent as unknown as typeof Event,
      HTMLInputElement: StubHTMLInputElement as unknown as typeof HTMLInputElement,
      HTMLTextAreaElement: StubHTMLTextAreaElement as unknown as typeof HTMLTextAreaElement,
      HTMLSelectElement: StubHTMLSelectElement as unknown as typeof HTMLSelectElement,
    },
    hasFocus: () => true,
    querySelector: (selector: string) => body.querySelector(selector),
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
  }

  return { doc, body, root }
}

interface CapturedReport {
  id: string
  ok: boolean
  payload: Record<string, unknown>
}

function createTestBridge(doc: BridgeDocument) {
  const reports: CapturedReport[] = []
  const logs: string[] = []
  const bridge = createDevTestBridge({
    doc,
    getWindowLabel: () => 'main',
    report: async (id, ok, payload) => {
      reports.push({ id, ok, payload })
    },
    log: (...args) => {
      logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
    },
  })
  return { bridge, reports, logs }
}

// --- M6 G5 Target Tests ------------------------------------------------------

describe('M6 G5 dev-test-targets', () => {
  let cleanup: (() => void) | null = null

  beforeEach(() => {
    clearTargetResolvers()
    clearPanelStateProviders()
    cleanup = registerG5Targets()
  })

  afterEach(() => {
    cleanup?.()
    cleanup = null
    clearTargetResolvers()
    clearPanelStateProviders()
  })

  it('profiles_url_input: set-value parses connection URL, self-clears, and read-back tolerates self-clear', async () => {
    const { doc, root } = createStubDocument()
    const panel = new StubElement('div', { class: 'settings-panel', 'data-testid': 'profile-panel' })
    const nameInput = new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-name-input' })
    const urlInput = new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-url-input' })
    const hostInput = new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-host-input' })
    const portInput = new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-port-input' })
    const tokenInput = new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-token-input' })
    const fpInput = new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-fingerprint-input' })
    const fetchBtn = new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'profiles-fetch', disabled: 'true' }, 'Fetch Profiles')

    const syncFetchDisabled = () => {
      if (hostInput.value.trim() && tokenInput.value.trim() && fpInput.value.trim()) {
        fetchBtn.removeAttribute('disabled')
      } else {
        fetchBtn.setAttribute('disabled', 'true')
      }
    }

    // Mirror ProfilePanel.tsx:456-466 onChange parsing + self-clear
    urlInput.addEventListener('input', () => {
      const parsed = parseConnectionUrl(urlInput.value)
      if (!parsed) return
      hostInput.value = parsed.host
      portInput.value = String(parsed.port)
      tokenInput.value = parsed.token
      fpInput.value = parsed.fingerprint
      urlInput.value = ''
      syncFetchDisabled()
    })

    panel.appendChild(nameInput)
    panel.appendChild(urlInput)
    panel.appendChild(hostInput)
    panel.appendChild(portInput)
    panel.appendChild(tokenInput)
    panel.appendChild(fpInput)
    panel.appendChild(fetchBtn)
    root.appendChild(panel)

    const { bridge, reports, logs } = createTestBridge(doc)
    const connToken = 'tok_secret_profile_9911'
    const connUrl = `wss://192.168.1.50:9876?token=${connToken}&fp=sha256_deadbeef`

    await bridge.handleRequest({
      id: 'req-url-set',
      op: 'set-value',
      args: { target: 'profiles_url_input', value: connUrl },
    })
    assert.equal(reports[0].ok, true)

    // Read-back tolerates self-clear (value becomes '' after successful parse)
    await bridge.handleRequest({
      id: 'req-url-get',
      op: 'get-value',
      args: { target: 'profiles_url_input' },
    })
    assert.equal(reports[1].ok, true)
    assert.equal(reports[1].payload.redacted, false)
    assert.ok(
      reports[1].payload.value === '' || reports[1].payload.value === connUrl,
      'get-value must tolerate self-clear on valid URL',
    )
    assert.equal(reports[1].payload.value, '')

    // Parsed fields were populated and fetch button enabled
    await bridge.handleRequest({
      id: 'req-host-get',
      op: 'get-value',
      args: { target: 'profiles_host_input' },
    })
    assert.equal(reports[2].payload.value, '192.168.1.50')

    await bridge.handleRequest({
      id: 'req-fp-get',
      op: 'get-value',
      args: { target: 'profiles_fingerprint_input' },
    })
    assert.equal(reports[3].payload.value, 'sha256_deadbeef')

    // profiles_token_input must be sensitive (redacted on get-value)
    await bridge.handleRequest({
      id: 'req-token-get',
      op: 'get-value',
      args: { target: 'profiles_token_input' },
    })
    assert.deepEqual(reports[4].payload, { redacted: true, value: '***' })

    // Fetch button should now be enabled
    await bridge.handleRequest({
      id: 'req-fetch-query',
      op: 'query',
      args: { target: 'profiles_fetch' },
    })
    const fetchItems = reports[5].payload.items as Array<Record<string, unknown>>
    assert.equal(fetchItems[0].enabled, true)

    // Invalid/partial URL is NOT cleared and reads back as entered
    await bridge.handleRequest({
      id: 'req-url-partial-set',
      op: 'set-value',
      args: { target: 'profiles_url_input', value: 'wss://partial-host' },
    })
    await bridge.handleRequest({
      id: 'req-url-partial-get',
      op: 'get-value',
      args: { target: 'profiles_url_input' },
    })
    assert.equal(reports[7].payload.value, 'wss://partial-host')

    for (const line of logs) {
      assert.equal(line.includes(connToken), false, 'logs must not contain connection token')
    }
  })

  it('add_menu_claude_agent: portal element mounted on document.body can be queried and clicked', async () => {
    const { doc, body, root } = createStubDocument()
    const addBtn = new StubElement('button', {
      class: 'thumbnail-add-btn',
      'data-testid': 'thumbnail-add',
      title: 'Add Terminal or Agent',
    }, '+')
    root.appendChild(addBtn)

    // Portal mounted directly under document.body (outside #root)
    const portalMenu = new StubElement('div', {
      class: 'thumbnail-add-menu',
      'data-testid': 'thumbnail-add-menu',
    })
    const terminalItem = new StubElement('div', { class: 'thumbnail-add-menu-item' }, 'Terminal')
    let spawnedAgent = ''
    const claudeItem = new StubElement('div', {
      class: 'thumbnail-add-menu-item',
      'data-testid': 'add-menu-claude-agent',
    }, 'Claude Agent')
    claudeItem.addEventListener('click', () => {
      spawnedAgent = 'claude-code'
    })
    portalMenu.appendChild(terminalItem)
    portalMenu.appendChild(claudeItem)
    body.appendChild(portalMenu)

    assert.equal(root.querySelector('[data-testid="add-menu-claude-agent"]'), null)

    const { bridge, reports } = createTestBridge(doc)
    await bridge.handleRequest({
      id: 'req-query-portal',
      op: 'query',
      args: { target: 'add_menu_claude_agent' },
    })
    assert.equal(reports[0].ok, true)
    assert.equal(reports[0].payload.found, true)
    assert.equal(reports[0].payload.count, 1)
    const items = reports[0].payload.items as Array<Record<string, unknown>>
    assert.equal(items[0].testId, 'add-menu-claude-agent')
    assert.equal(items[0].text, 'Claude Agent')

    await bridge.handleRequest({
      id: 'req-click-portal',
      op: 'click',
      args: { target: 'add_menu_claude_agent' },
    })
    assert.equal(reports[1].ok, true)
    assert.equal(claudeItem.clickedCount, 1)
    assert.equal(spawnedAgent, 'claude-code')
  })

  it('Settings -> Remote Access fields read/write with token redacted and zero plaintext in logs', async () => {
    const { doc, root } = createStubDocument()
    const settingsPanel = new StubElement('div', { class: 'settings-panel', 'data-testid': 'settings-panel' })
    const remoteTabBtn = new StubElement('button', {
      class: 'settings-tab-btn active',
      'data-testid': 'settings-tab-remote',
    }, 'Remote')
    const portInput = new StubHTMLInputElement({ 'data-testid': 'settings-remote-port', type: 'number' })
    portInput.value = '9876'
    const bindSelect = new StubHTMLSelectElement({ 'data-testid': 'settings-remote-bind' })
    bindSelect.value = 'localhost'

    const secretToken = 'bat-remote-token-super-secret-xyz789'
    const fullConnUrl = `wss://10.0.0.5:9876?token=${secretToken}&fp=SHA256:AABBCC`

    const connUrlInput = new StubHTMLInputElement({
      'data-testid': 'settings-connection-url',
      type: 'text',
      readonly: 'true',
    })
    connUrlInput.value = fullConnUrl

    const tokenField = new StubHTMLInputElement({
      'data-testid': 'settings-token-field',
      type: 'text',
      readonly: 'true',
    })
    tokenField.value = secretToken

    const fpField = new StubHTMLInputElement({
      'data-testid': 'settings-fingerprint-field',
      type: 'text',
      readonly: 'true',
    })
    fpField.value = 'SHA256:AABBCC'

    settingsPanel.appendChild(remoteTabBtn)
    settingsPanel.appendChild(portInput)
    settingsPanel.appendChild(bindSelect)
    settingsPanel.appendChild(connUrlInput)
    settingsPanel.appendChild(tokenField)
    settingsPanel.appendChild(fpField)
    root.appendChild(settingsPanel)

    const { bridge, reports, logs } = createTestBridge(doc)

    // Write & read back non-sensitive Remote Access fields
    await bridge.handleRequest({
      id: 'req-port-set',
      op: 'set-value',
      args: { target: 'settings_remote_port', value: '9944' },
    })
    await bridge.handleRequest({
      id: 'req-port-get',
      op: 'get-value',
      args: { target: 'settings_remote_port' },
    })
    assert.equal(reports[0].ok, true)
    assert.equal(reports[1].ok, true)
    assert.deepEqual(reports[1].payload, { redacted: false, value: '9944' })

    await bridge.handleRequest({
      id: 'req-bind-set',
      op: 'set-value',
      args: { target: 'settings_remote_bind', value: 'tailscale' },
    })
    await bridge.handleRequest({
      id: 'req-bind-get',
      op: 'get-value',
      args: { target: 'settings_remote_bind' },
    })
    assert.deepEqual(reports[3].payload, { redacted: false, value: 'tailscale' })

    await bridge.handleRequest({
      id: 'req-fp-get',
      op: 'get-value',
      args: { target: 'settings_fingerprint_field' },
    })
    assert.deepEqual(reports[4].payload, { redacted: false, value: 'SHA256:AABBCC' })

    // Token field MUST be sensitive:true -> redacted on get-value and never in logs
    const resolvedToken = resolveG5Target('settings_token_field', doc)
    assert.equal(resolvedToken?.sensitive, true)
    await bridge.handleRequest({
      id: 'req-token-read',
      op: 'get-value',
      args: { target: 'settings_token_field' },
    })
    assert.deepEqual(reports[5].payload, { redacted: true, value: '***' })

    // Connection URL embeds token -> MUST also be sensitive:true
    const resolvedConnUrl = resolveG5Target('settings_connection_url', doc)
    assert.equal(resolvedConnUrl?.sensitive, true)
    await bridge.handleRequest({
      id: 'req-url-read',
      op: 'get-value',
      args: { target: 'settings_connection_url' },
    })
    assert.deepEqual(reports[6].payload, { redacted: true, value: '***' })

    // Ensure zero plaintext secret in any report or log line
    assert.equal(JSON.stringify(reports).includes(secretToken), false)
    for (const line of logs) {
      assert.equal(line.includes(secretToken), false, 'logs must never contain plaintext token')
    }
  })

  it('claude-input and claude-send: set-value syncs inputValueRef via onInput and click triggers stub send handler', async () => {
    const { doc, root } = createStubDocument()
    const textarea = new StubHTMLTextAreaElement({
      class: 'claude-input',
      'data-testid': 'claude-input',
      placeholder: 'Type a message... (Enter to send, Shift+Tab to switch mode)',
    })
    const sendBtn = new StubElement('button', {
      class: 'claude-send-btn',
      'data-testid': 'claude-send',
      title: 'Send message',
    }, '▶')
    root.appendChild(textarea)
    root.appendChild(sendBtn)

    // Uncontrolled ref pattern from ClaudeAgentPanel.tsx (zero real API/IPC calls)
    const inputValueRef = { current: '' }
    const sentPrompts: string[] = []
    textarea.addEventListener('input', () => {
      inputValueRef.current = textarea.value
    })
    sendBtn.addEventListener('click', () => {
      const trimmed = inputValueRef.current.trim()
      if (!trimmed) return
      sentPrompts.push(trimmed)
      textarea.value = ''
      inputValueRef.current = ''
    })

    const { bridge, reports } = createTestBridge(doc)

    await bridge.handleRequest({
      id: 'req-claude-set',
      op: 'set-value',
      args: { target: 'claude-input', value: 'Summarize M6 status' },
    })
    assert.equal(reports[0].ok, true)
    assert.equal(textarea.value, 'Summarize M6 status')
    assert.equal(inputValueRef.current, 'Summarize M6 status')

    await bridge.handleRequest({
      id: 'req-claude-send',
      op: 'click',
      args: { target: 'claude-send' },
    })
    assert.equal(reports[1].ok, true)
    assert.deepEqual(sentPrompts, ['Summarize M6 status'])
    assert.equal(inputValueRef.current, '')
    assert.equal(textarea.value, '')

    // Underscore aliases claude_prompt_input / claude_send also resolve
    await bridge.handleRequest({
      id: 'req-claude-alias-set',
      op: 'set-value',
      args: { target: 'claude_prompt_input', value: 'Alias prompt check' },
    })
    await bridge.handleRequest({
      id: 'req-claude-alias-send',
      op: 'click',
      args: { target: 'claude_send' },
    })
    assert.equal(reports[2].ok, true)
    assert.equal(reports[3].ok, true)
    assert.deepEqual(sentPrompts, ['Summarize M6 status', 'Alias prompt check'])
  })

  it('session-scoped targets ignore hidden inactive session and target only active visible session', async () => {
    const { doc, root } = createStubDocument()

    // 1st mounted session: inactive workspace + hidden terminal-wrapper
    const inactiveWs = new StubElement('div', { class: 'workspace-container' })
    const inactiveWrapper = new StubElement('div', { class: 'terminal-wrapper hidden' })
    inactiveWrapper.style.display = 'none'
    const inactiveInput = new StubHTMLTextAreaElement({
      class: 'claude-input',
      'data-testid': 'claude-input',
    })
    const inactiveSend = new StubElement('button', {
      class: 'claude-send-btn',
      'data-testid': 'claude-send',
    }, '▶')
    inactiveWrapper.appendChild(inactiveInput)
    inactiveWrapper.appendChild(inactiveSend)
    inactiveWs.appendChild(inactiveWrapper)
    root.appendChild(inactiveWs)

    // 2nd mounted session: active workspace + visible terminal-wrapper
    const activeWs = new StubElement('div', { class: 'workspace-container active' })
    const activeWrapper = new StubElement('div', { class: 'terminal-wrapper active' })
    const activeInput = new StubHTMLTextAreaElement({
      class: 'claude-input',
      'data-testid': 'claude-input',
    })
    const activeSend = new StubElement('button', {
      class: 'claude-send-btn',
      'data-testid': 'claude-send',
    }, '▶')
    let activeInputSynced = ''
    activeInput.addEventListener('input', () => {
      activeInputSynced = activeInput.value
    })
    activeWrapper.appendChild(activeInput)
    activeWrapper.appendChild(activeSend)
    activeWs.appendChild(activeWrapper)
    root.appendChild(activeWs)

    const { bridge, reports } = createTestBridge(doc)

    await bridge.handleRequest({
      id: 'req-multi-set',
      op: 'set-value',
      args: { target: 'claude-input', value: 'hello active' },
    })
    assert.equal(reports[0].ok, true)
    assert.equal(inactiveInput.value, '')
    assert.equal(activeInput.value, 'hello active')
    assert.equal(activeInputSynced, 'hello active')

    await bridge.handleRequest({
      id: 'req-multi-send',
      op: 'click',
      args: { target: 'claude-send' },
    })
    assert.equal(reports[1].ok, true)
    assert.equal(inactiveSend.clickedCount, 0)
    assert.equal(activeSend.clickedCount, 1)

    const panelState = getG5PanelState(doc)
    assert.equal(panelState.claudeInputVisible, true)
    assert.equal(panelState.activePanel, 'claude')
  })

  it('session-scoped targets reject ambiguous multiple visible sessions without mutating either', async () => {
    const { doc, root } = createStubDocument()

    const ws1 = new StubElement('div', { class: 'workspace-container active' })
    const input1 = new StubHTMLTextAreaElement({
      class: 'claude-input',
      'data-testid': 'claude-input',
    })
    const send1 = new StubElement('button', {
      class: 'claude-send-btn',
      'data-testid': 'claude-send',
    }, '▶')
    ws1.appendChild(input1)
    ws1.appendChild(send1)
    root.appendChild(ws1)

    const ws2 = new StubElement('div', { class: 'workspace-container active' })
    const input2 = new StubHTMLTextAreaElement({
      class: 'claude-input',
      'data-testid': 'claude-input',
    })
    const send2 = new StubElement('button', {
      class: 'claude-send-btn',
      'data-testid': 'claude-send',
    }, '▶')
    ws2.appendChild(input2)
    ws2.appendChild(send2)
    root.appendChild(ws2)

    const { bridge, reports } = createTestBridge(doc)

    await bridge.handleRequest({
      id: 'req-ambig-set',
      op: 'set-value',
      args: { target: 'claude-input', value: 'should not land' },
    })
    assert.equal(reports[0].ok, false)
    assert.match(String(reports[0].payload.error ?? ''), /ambiguous_target/)
    assert.equal(input1.value, '')
    assert.equal(input2.value, '')

    await bridge.handleRequest({
      id: 'req-ambig-click',
      op: 'click',
      args: { target: 'claude-send' },
    })
    assert.equal(reports[1].ok, false)
    assert.equal(reports[1].payload.error, 'ambiguous')
    assert.match(String(reports[1].payload.message ?? ''), /ambiguous_target/)
    assert.equal(send1.clickedCount, 0)
    assert.equal(send2.clickedCount, 0)

    // With nth / text filtering, session-scoped target selects the requested visible candidate
    await bridge.handleRequest({
      id: 'req-session-nth-0',
      op: 'click',
      args: { target: 'claude-send', nth: 0 },
    })
    assert.equal(reports[2].ok, true)
    assert.equal(send1.clickedCount, 1)
    assert.equal(send2.clickedCount, 0)

    await bridge.handleRequest({
      id: 'req-session-text-nth-1',
      op: 'click',
      args: { target: 'claude-send', text: '▶', nth: 1 },
    })
    assert.equal(reports[3].ok, true)
    assert.equal(send1.clickedCount, 1)
    assert.equal(send2.clickedCount, 1)

    // General non-multi target (panel_close) with two visible candidates must also honor ambiguous + nth
    const close1 = new StubElement('button', { class: 'close-btn' }, 'Close 1')
    const close2 = new StubElement('button', { class: 'close-btn' }, 'Close 2')
    root.appendChild(close1)
    root.appendChild(close2)

    await bridge.handleRequest({
      id: 'req-panel-close-ambig',
      op: 'click',
      args: { target: 'panel_close' },
    })
    assert.equal(reports[4].ok, false)
    assert.equal(reports[4].payload.error, 'ambiguous')
    assert.equal(close1.clickedCount, 0)
    assert.equal(close2.clickedCount, 0)

    await bridge.handleRequest({
      id: 'req-panel-close-nth-1',
      op: 'click',
      args: { target: 'panel_close', nth: 1 },
    })
    assert.equal(reports[5].ok, true)
    assert.equal(close1.clickedCount, 0)
    assert.equal(close2.clickedCount, 1)
  })

  it('panel_state provider reports active panel/view state cleanly across overlays and main views', async () => {
    const { doc, body, root } = createStubDocument()
    const sidebar = new StubElement('aside', { class: 'sidebar' })
    const badge = new StubElement('span', { class: 'sidebar-profile-badge', 'data-testid': 'sidebar-profile-badge' }, 'Default:1')
    sidebar.appendChild(badge)
    root.appendChild(sidebar)

    const textarea = new StubHTMLTextAreaElement({ class: 'claude-input', 'data-testid': 'claude-input' })
    root.appendChild(textarea)

    const { bridge, reports } = createTestBridge(doc)

    // 1. Main view with Claude panel active
    await bridge.handleRequest({ id: 'status-1', op: 'status' })
    assert.equal(reports[0].ok, true)
    assert.deepEqual(reports[0].payload.panel, {
      activePanel: 'claude',
      settingsOpen: false,
      settingsTab: null,
      profilesOpen: false,
      folderPickerOpen: false,
      addMenuOpen: false,
      claudeInputVisible: true,
      activeProfileName: 'Default:1',
      streaming: false,
    })

    // 2. Settings panel open on remote tab + portal add menu open
    const settingsPanel = new StubElement('div', { class: 'settings-panel', 'data-testid': 'settings-panel' })
    const remoteTab = new StubElement('button', { class: 'settings-tab-btn active', 'data-testid': 'settings-tab-remote' }, 'Remote')
    settingsPanel.appendChild(remoteTab)
    root.appendChild(settingsPanel)

    const addMenu = new StubElement('div', { class: 'thumbnail-add-menu', 'data-testid': 'thumbnail-add-menu' })
    body.appendChild(addMenu)

    await bridge.handleRequest({ id: 'status-2', op: 'status' })
    assert.equal(reports[1].ok, true)
    const panel2 = reports[1].payload.panel as Record<string, unknown>
    assert.equal(panel2.activePanel, 'settings')
    assert.equal(panel2.settingsOpen, true)
    assert.equal(panel2.settingsTab, 'remote')
    assert.equal(panel2.addMenuOpen, true)

    // 3. Direct getG5PanelState sanity when ProfilePanel is open
    const { doc: doc2, root: root2 } = createStubDocument()
    const profilePanel = new StubElement('div', { class: 'settings-panel', 'data-testid': 'profile-panel' })
    root2.appendChild(profilePanel)
    const state3 = getG5PanelState(doc2) as Record<string, unknown>
    assert.equal(state3.activePanel, 'profiles')
    assert.equal(state3.profilesOpen, true)
    assert.equal(state3.settingsOpen, false)
  })

  it('resolves all remaining G5 targets from ax-locators.json cleanly', async () => {
    const { doc, root } = createStubDocument()
    root.appendChild(new StubElement('button', { class: 'settings-btn', 'data-testid': 'sidebar-profiles' }, 'Profiles'))
    root.appendChild(new StubElement('button', { class: 'settings-btn', 'data-testid': 'sidebar-settings' }, 'Settings'))
    root.appendChild(new StubElement('button', { class: 'add-workspace-btn', 'data-testid': 'sidebar-add-workspace' }, '+ Add Workspace'))
    root.appendChild(new StubElement('span', { class: 'sidebar-profile-badge', 'data-testid': 'sidebar-profile-badge' }, 'Default:1'))
    root.appendChild(new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'profiles-save-current' }, 'Save Current'))
    root.appendChild(new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'profiles-add-local' }, '+ Local'))
    root.appendChild(new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'profiles-add-remote' }, '+ Remote'))
    root.appendChild(new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'profiles-name-input' }))
    const remoteSelect = new StubHTMLSelectElement({ class: 'profile-name-input', 'data-testid': 'profiles-remote-select' })
    remoteSelect.appendChild(new StubElement('option', { value: 'p1' }, 'Profile B'))
    root.appendChild(remoteSelect)
    root.appendChild(new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'profiles-create-btn' }, 'Create'))
    root.appendChild(new StubElement('div', { class: 'profile-item' }, 'Default'))
    root.appendChild(new StubElement('button', { class: 'settings-close', 'data-testid': 'panel-close' }, '×'))
    root.appendChild(new StubHTMLInputElement({ class: 'profile-name-input', 'data-testid': 'folderpicker-path-input' }))
    root.appendChild(new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'folderpicker-go' }, 'Go'))
    root.appendChild(new StubElement('button', { class: 'profile-action-btn', 'data-testid': 'folderpicker-use-current' }, 'Use Current Folder'))
    root.appendChild(new StubElement('button', { class: 'action-btn', 'data-testid': 'terminal-restart' }, '⟳'))
    root.appendChild(new StubElement('button', { class: 'claude-status-btn claude-session-reload', 'data-testid': 'claude-reload' }, '↻ Reload'))

    const expectedTargets = [
      'sidebar_profiles',
      'sidebar_settings',
      'sidebar_add_workspace',
      'sidebar_profile_badge',
      'profiles_save_current',
      'profiles_add_local',
      'profiles_add_remote',
      'profiles_name_input',
      'profiles_remote_select',
      'profiles_remote_option',
      'common_create',
      'profile_row_text',
      'panel_close',
      'folderpicker_path_input',
      'folderpicker_go',
      'folderpicker_use_current',
      'terminal_restart',
      'claude_reload',
      'panel_state',
    ]

    for (const key of expectedTargets) {
      const resolved = resolveG5Target(key, doc)
      assert.ok(resolved, `expected target ${key} to resolve`)
    }
  })

  it('dev-test-targets.ts contains zero console.log or window.batAppAPI and component testids exist in source', async () => {
    const targetsPath = join(process.cwd(), 'renderer/src/dev-test-targets.ts')
    const targetsSource = await readFile(targetsPath, 'utf8')
    assert.equal(/console\.log\b/.test(targetsSource), false, 'dev-test-targets.ts must not call console.log')
    assert.equal(/\bwindow\.batAppAPI\b/.test(targetsSource), false, 'dev-test-targets.ts must not call window.batAppAPI directly')

    const componentExpectations: Array<[string, string[]]> = [
      ['renderer/src/components/Sidebar.tsx', ['sidebar-profiles', 'sidebar-settings', 'sidebar-add-workspace', 'sidebar-profile-badge']],
      ['renderer/src/components/ProfilePanel.tsx', ['profile-panel', 'profiles-save-current', 'profiles-add-local', 'profiles-add-remote', 'profiles-name-input', 'profiles-url-input', 'profiles-host-input', 'profiles-port-input', 'profiles-token-input', 'profiles-fingerprint-input', 'profiles-fetch', 'profiles-remote-select', 'profiles-create-btn', 'panel-close']],
      ['renderer/src/components/FolderPicker.tsx', ['folderpicker-path-input', 'folderpicker-go', 'folderpicker-use-current', 'panel-close']],
      ['renderer/src/components/SettingsPanel.tsx', ['settings-panel', 'settings-tab-', 'settings-remote-port', 'settings-remote-bind', 'settings-connection-url', 'settings-token-field', 'settings-fingerprint-field', 'panel-close']],
      ['renderer/src/components/ThumbnailBar.tsx', ['thumbnail-add', 'thumbnail-add-menu', 'add-menu-claude-agent']],
      ['renderer/src/components/MainPanel.tsx', ['terminal-restart']],
      ['renderer/src/components/ClaudeAgentPanel.tsx', ['claude-input', 'claude-send', 'claude-reload']],
    ]

    for (const [relPath, markers] of componentExpectations) {
      const src = await readFile(join(process.cwd(), relPath), 'utf8')
      for (const marker of markers) {
        assert.equal(src.includes(marker), true, `${relPath} must include ${marker}`)
      }
    }

    // Dynamic component-alignment check: every [data-testid="..."] referenced
    // in dev-test-targets.ts must exist in the real TSX component sources.
    const componentSources = await Promise.all(
      componentExpectations.map(async ([relPath]) => ({
        relPath,
        src: await readFile(join(process.cwd(), relPath), 'utf8'),
      })),
    )

    const definedTestIds = new Set<string>()
    for (const { relPath, src } of componentSources) {
      for (const match of src.matchAll(/data-testid=["']([^"']+)["']/g)) {
        definedTestIds.add(match[1])
      }
      if (relPath.endsWith('SettingsPanel.tsx') && src.includes('data-testid={`settings-tab-${tab.id}`}')) {
        const tabsBlock = /const\s+tabs[\s\S]*?=\s*\[([\s\S]*?)\]/.exec(src)?.[1] ?? ''
        for (const tabMatch of tabsBlock.matchAll(/id:\s*['"]([a-z0-9-]+)['"]/g)) {
          definedTestIds.add(`settings-tab-${tabMatch[1]}`)
        }
      }
      if (
        relPath.endsWith('ThumbnailBar.tsx') &&
        src.includes("preset.id === 'claude-code' ? 'add-menu-claude-agent'")
      ) {
        definedTestIds.add('add-menu-claude-agent')
      }
    }

    const referencedTestIds = new Set<string>()
    for (const match of targetsSource.matchAll(/\[data-testid=["']([^"']+)["']\]/g)) {
      referencedTestIds.add(match[1])
    }
    assert.ok(referencedTestIds.size > 0, 'dev-test-targets.ts must reference at least one data-testid')

    const missingInComponents = [...referencedTestIds].filter((id) => !definedTestIds.has(id))
    assert.deepEqual(
      missingInComponents,
      [],
      `Every [data-testid="..."] in dev-test-targets.ts must exist in component TSX files; missing: ${missingInComponents.join(', ')}`,
    )
  })

  it('supports stable milestones contract aliases settings_open and settings_remote_access_*', async () => {
    const { doc, root } = createStubDocument()
    let settingsClicked = 0
    const settingsBtn = new StubElement('button', { 'data-testid': 'sidebar-settings' })
    settingsBtn.addEventListener('click', () => {
      settingsClicked += 1
    })
    const remotePort = new StubHTMLInputElement({ 'data-testid': 'settings-remote-port' })
    remotePort.value = '19886'
    const remoteToken = new StubHTMLInputElement({ 'data-testid': 'settings-token-field' })
    remoteToken.value = 'super-secret-token'
    root.appendChild(settingsBtn)
    root.appendChild(remotePort)
    root.appendChild(remoteToken)

    const { bridge, reports } = createTestBridge(doc)

    await bridge.handleRequest({ id: 'alias-1', op: 'click', args: { target: 'settings_open' } })
    await bridge.handleRequest({ id: 'alias-2', op: 'get-value', args: { target: 'settings_remote_access_port' } })
    await bridge.handleRequest({ id: 'alias-3', op: 'get-value', args: { target: 'settings_remote_access_token' } })

    assert.equal(settingsClicked, 1)
    assert.equal(reports[0]?.ok, true)
    assert.equal(reports[1]?.ok, true)
    assert.equal(reports[1]?.payload.value, '19886')
    assert.equal(reports[1]?.payload.redacted, false)
    assert.equal(reports[2]?.ok, true)
    assert.equal(reports[2]?.payload.redacted, true)
    assert.equal(reports[2]?.payload.value, '***')
  })

  it('click supports text + nth filtering, ambiguous/not_found errors, selector click, and target precedence', async () => {
    const { doc, root } = createStubDocument()

    const hiddenItem = new StubElement('div', { class: 'profile-item' }, 'Alpha')
    hiddenItem.style.display = 'none'
    const itemA = new StubElement('div', { class: 'profile-item' }, 'Alpha')
    const itemB = new StubElement('div', { class: 'profile-item' }, 'Alpha')
    const itemC = new StubElement('div', { class: 'profile-item' }, 'Beta Remote')
    const thumb1 = new StubElement('div', { 'data-thumbnail-id': 't-1' }, 'Session 1')
    const settingsBtn = new StubElement('button', { 'data-testid': 'sidebar-settings' }, 'Settings')

    root.appendChild(hiddenItem)
    root.appendChild(itemA)
    root.appendChild(itemB)
    root.appendChild(itemC)
    root.appendChild(thumb1)
    root.appendChild(settingsBtn)

    const { bridge, reports } = createTestBridge(doc)

    // 1. Multiple visible matches without nth -> ambiguous
    await bridge.handleRequest({
      id: 'click-ambig',
      op: 'click',
      args: { target: 'profile_row_text', text: 'Alpha' },
    })
    assert.equal(reports[0].ok, false)
    assert.equal(reports[0].payload.error, 'ambiguous')
    assert.equal(hiddenItem.clickedCount, 0)
    assert.equal(itemA.clickedCount, 0)
    assert.equal(itemB.clickedCount, 0)

    // 2. text + nth=1 skips hidden match and clicks second visible match (itemB)
    await bridge.handleRequest({
      id: 'click-nth',
      op: 'click',
      args: { target: 'profile_row_text', text: 'Alpha', nth: 1 },
    })
    assert.equal(reports[1].ok, true)
    assert.equal(itemA.clickedCount, 0)
    assert.equal(itemB.clickedCount, 1)

    // 3. Out-of-range nth -> not_found
    await bridge.handleRequest({
      id: 'click-nth-oob',
      op: 'click',
      args: { target: 'profile_row_text', text: 'Alpha', nth: 2 },
    })
    assert.equal(reports[2].ok, false)
    assert.equal(reports[2].payload.error, 'not_found')

    // 4. Non-matching text -> not_found
    await bridge.handleRequest({
      id: 'click-no-text',
      op: 'click',
      args: { target: 'profile_row_text', text: 'DoesNotExist' },
    })
    assert.equal(reports[3].ok, false)
    assert.equal(reports[3].payload.error, 'not_found')

    // 5. Direct selector click ([data-thumbnail-id="t-1"])
    await bridge.handleRequest({
      id: 'click-thumb',
      op: 'click',
      args: { selector: '[data-thumbnail-id="t-1"]' },
    })
    assert.equal(reports[4].ok, true)
    assert.equal(thumb1.clickedCount, 1)

    // 6. Both target and selector provided -> target takes precedence
    await bridge.handleRequest({
      id: 'click-precedence',
      op: 'click',
      args: { target: 'settings_open', selector: '[data-thumbnail-id="t-1"]' },
    })
    assert.equal(reports[5].ok, true)
    assert.equal(settingsBtn.clickedCount, 1)
    assert.equal(thumb1.clickedCount, 1)
  })

  it('click on <select><option> uses native HTMLSelectElement.prototype.value setter and fires input/change events', async () => {
    const { doc, root } = createStubDocument()
    const select = new StubHTMLSelectElement({
      class: 'profile-name-input',
      'data-testid': 'profiles-remote-select',
    })
    const optDefault = new StubElement('option', { value: '' }, 'Select remote profile')
    const optA = new StubElement('option', { value: 'p1' }, 'Alpha Host')
    const optB = new StubElement('option', { value: 'p2' }, 'Beta Host')
    select.appendChild(optDefault)
    select.appendChild(optA)
    select.appendChild(optB)
    root.appendChild(select)

    // Shadow instance value setter like React's value tracker does
    let instanceShadowCalled = false
    Object.defineProperty(select, 'value', {
      configurable: true,
      get() {
        return Object.getOwnPropertyDescriptor(StubHTMLSelectElement.prototype, 'value')!.get!.call(this)
      },
      set(_v: string) {
        instanceShadowCalled = true
      },
    })

    let selectedRemoteProfileId = ''
    const seenEvents: Array<{ type: string; bubbles: boolean }> = []
    root.addEventListener('input', (ev) => {
      if (ev.target === select) {
        seenEvents.push({ type: ev.type, bubbles: ev.bubbles })
      }
    })
    root.addEventListener('change', (ev) => {
      if (ev.target === select) {
        seenEvents.push({ type: ev.type, bubbles: ev.bubbles })
        selectedRemoteProfileId = select.value
      }
    })

    const { bridge, reports } = createTestBridge(doc)

    await bridge.handleRequest({
      id: 'click-select-option',
      op: 'click',
      args: { target: 'profiles_remote_option', text: 'Beta Host' },
    })

    assert.equal(reports[0].ok, true)
    assert.equal(instanceShadowCalled, false, 'must use HTMLSelectElement.prototype.value setter')
    assert.equal(select.nativeSetterCalls, 1)
    assert.equal(select.value, 'p2')
    assert.equal((optB as unknown as { selected?: boolean }).selected, true)
    assert.equal(selectedRemoteProfileId, 'p2')
    assert.deepEqual(seenEvents, [
      { type: 'input', bubbles: true },
      { type: 'change', bubbles: true },
    ])
  })
})
