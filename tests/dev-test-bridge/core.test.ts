import { describe, it } from 'node:test'
import * as assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  BRIDGE_READY_ID,
  createDevTestBridge,
  initializeDevTestBridgeRuntime,
  registerTargetResolver,
  clearTargetResolvers,
  type BridgeDocument,
  type BridgeElement,
  type DevTestRequest,
  type ResolvedTarget,
} from '../../renderer/src/dev-test-bridge'

// --- Lightweight DOM Stub (no external jsdom dependency) ---------------------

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
    this.clickedCount += 1
    this.dispatchEvent(new StubEvent('click', { bubbles: true, cancelable: true }))
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim()
    if (trimmed.startsWith('#')) {
      return this.id === trimmed.slice(1)
    }
    const attrMatch = /^\[([a-zA-Z0-9_-]+)=["']?([^"'\]]+)["']?\]$/.exec(trimmed)
    if (attrMatch) {
      return this.getAttribute(attrMatch[1]) === attrMatch[2]
    }
    return this.tagName.toLowerCase() === trimmed.toLowerCase()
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
  nativeSetterCalls = 0

  constructor(attrs: Record<string, string> = {}) {
    super('input', attrs)
  }

  get value(): string {
    return this._rawValue
  }

  set value(next: string) {
    this.nativeSetterCalls += 1
    this._rawValue = String(next)
  }
}

class StubHTMLTextAreaElement extends StubElement {
  private _rawValue = ''
  nativeSetterCalls = 0

  constructor(attrs: Record<string, string> = {}) {
    super('textarea', attrs)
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
    },
    hasFocus: () => true,
    querySelector: (selector: string) => body.querySelector(selector),
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
  }

  return { doc, body, root }
}

// --- Tests -------------------------------------------------------------------

describe('dev-test-bridge core', () => {
  it('(a) queries portal elements mounted directly on document.body (outside #root)', async () => {
    const { doc, body, root } = createStubDocument()
    const portalMenu = new StubElement('div', { 'data-portal': 'true' })
    const portalItem = new StubElement(
      'button',
      { 'data-testid': 'add-menu-claude-agent', role: 'menuitem' },
      'Claude Agent',
    )
    portalMenu.appendChild(portalItem)
    body.appendChild(portalMenu)

    // Sanity check: #root does NOT contain the portal element
    assert.equal(root.querySelectorAll('[data-testid="add-menu-claude-agent"]').length, 0)

    const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
    const bridge = createDevTestBridge({
      doc,
      report: async (id, ok, payload) => {
        reports.push({ id, ok, payload })
      },
      log: () => {},
    })

    const req: DevTestRequest = {
      id: 'req-portal-1',
      op: 'query',
      args: { selector: '[data-testid="add-menu-claude-agent"]' },
    }
    await bridge.handleRequest(req)

    assert.equal(reports.length, 1)
    assert.equal(reports[0].id, 'req-portal-1')
    assert.equal(reports[0].ok, true)
    assert.equal(reports[0].payload.found, true)
    assert.equal(reports[0].payload.count, 1)
    const items = reports[0].payload.items as Array<Record<string, unknown>>
    assert.equal(items.length, 1)
    assert.equal(items[0].testId, 'add-menu-claude-agent')
    assert.equal(items[0].role, 'menuitem')
    assert.equal(items[0].text, 'Claude Agent')
    assert.equal(items[0].enabled, true)
    assert.equal(items[0].visible, true)
  })

  it('(b) set-value uses native prototype setter + bubbling input/change events for uncontrolled textarea and controlled input', async () => {
    const { doc, root } = createStubDocument()

    // Uncontrolled textarea (simulates claude-input with onInput updating ref)
    const textarea = new StubHTMLTextAreaElement({ 'data-testid': 'claude-input' })
    root.appendChild(textarea)
    const inputValueRef = { current: '' }
    const textareaEvents: Array<{ type: string; bubbles: boolean }> = []
    root.addEventListener('input', (ev) => {
      if (ev.target === textarea) {
        textareaEvents.push({ type: ev.type, bubbles: ev.bubbles })
        inputValueRef.current = textarea.value
      }
    })
    root.addEventListener('change', (ev) => {
      if (ev.target === textarea) {
        textareaEvents.push({ type: ev.type, bubbles: ev.bubbles })
      }
    })

    // Controlled input with shadowed instance value setter (simulates React value tracker)
    const input = new StubHTMLInputElement({ 'data-testid': 'profiles-url-input' })
    root.appendChild(input)
    let instanceShadowCalled = false
    Object.defineProperty(input, 'value', {
      configurable: true,
      get() {
        return Object.getOwnPropertyDescriptor(StubHTMLInputElement.prototype, 'value')!.get!.call(this)
      },
      set(_v: string) {
        instanceShadowCalled = true
      },
    })
    const reactControlledState = { value: '' }
    const inputEvents: Array<{ type: string; bubbles: boolean }> = []
    root.addEventListener('input', (ev) => {
      if (ev.target === input) {
        inputEvents.push({ type: ev.type, bubbles: ev.bubbles })
        reactControlledState.value = input.value
      }
    })
    root.addEventListener('change', (ev) => {
      if (ev.target === input) {
        inputEvents.push({ type: ev.type, bubbles: ev.bubbles })
      }
    })

    const targets: Record<string, ResolvedTarget> = {
      'claude-input': { element: textarea },
      profiles_url_input: { element: input },
    }
    const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
    const bridge = createDevTestBridge({
      doc,
      resolveTarget: (name) => targets[name] ?? null,
      report: async (id, ok, payload) => {
        reports.push({ id, ok, payload })
      },
      log: () => {},
    })

    await bridge.handleRequest({
      id: 'req-set-textarea',
      op: 'set-value',
      args: { target: 'claude-input', value: 'hello claude' },
    })
    assert.equal(reports[0].ok, true)
    assert.equal(textarea.nativeSetterCalls, 1)
    assert.equal(textarea.value, 'hello claude')
    assert.equal(inputValueRef.current, 'hello claude')
    assert.ok(textareaEvents.some((e) => e.type === 'input' && e.bubbles === true))
    assert.ok(textareaEvents.some((e) => e.type === 'change' && e.bubbles === true))

    await bridge.handleRequest({
      id: 'req-set-input',
      op: 'set-value',
      args: { target: 'profiles_url_input', value: 'https://example.local/profile' },
    })
    assert.equal(reports[1].ok, true)
    assert.equal(instanceShadowCalled, false, 'must bypass shadowed instance setter via prototype setter')
    assert.equal(input.nativeSetterCalls, 1)
    assert.equal(input.value, 'https://example.local/profile')
    assert.equal(reactControlledState.value, 'https://example.local/profile')
    assert.ok(inputEvents.some((e) => e.type === 'input' && e.bubbles === true))
    assert.ok(inputEvents.some((e) => e.type === 'change' && e.bubbles === true))
  })

  it('(c) get-value redacts sensitive targets and never writes plaintext to logs', async () => {
    const { doc, root } = createStubDocument()
    const secretToken = 'sk-super-secret-remote-token-998877'
    const tokenInput = new StubHTMLInputElement({ 'data-testid': 'remote-token-input', type: 'password' })
    tokenInput.value = secretToken
    root.appendChild(tokenInput)

    const logs: string[] = []
    const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
    const bridge = createDevTestBridge({
      doc,
      resolveTarget: (name) =>
        name === 'settings_remote_access_token'
          ? { element: tokenInput, sensitive: true }
          : null,
      report: async (id, ok, payload) => {
        reports.push({ id, ok, payload })
      },
      log: (...args) => {
        logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      },
    })

    await bridge.handleRequest({
      id: 'req-get-secret',
      op: 'get-value',
      args: { target: 'settings_remote_access_token' },
    })

    assert.equal(reports.length, 1)
    assert.equal(reports[0].ok, true)
    assert.deepEqual(reports[0].payload, { redacted: true, value: '***' })
    for (const line of logs) {
      assert.equal(line.includes(secretToken), false, 'logs must never contain sensitive plaintext')
    }
  })

  it('(d) unknown target returns { ok: false, error: "unknown_target" }', async () => {
    const { doc } = createStubDocument()
    const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
    const bridge = createDevTestBridge({
      doc,
      resolveTarget: () => null,
      report: async (id, ok, payload) => {
        reports.push({ id, ok, payload })
      },
      log: () => {},
    })

    for (const op of ['click', 'set-value', 'get-value'] as const) {
      await bridge.handleRequest({
        id: `req-unknown-${op}`,
        op,
        args: { target: 'non_existent_target', value: 'x' },
      })
    }

    assert.equal(reports.length, 3)
    for (const r of reports) {
      assert.equal(r.ok, false)
      assert.deepEqual(r.payload, { ok: false, error: 'unknown_target' })
    }
  })

  it('(e) handler exception still reports via report(id, false, { error }) and never leaks sensitive values', async () => {
    const { doc, root } = createStubDocument()
    const secretValue = 'TOP_SECRET_CREDENTIAL_42'
    const tokenInput = new StubHTMLInputElement({ 'data-testid': 'remote-token-input' })
    root.appendChild(tokenInput)

    const logs: string[] = []
    const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
    const bridge = createDevTestBridge({
      doc,
      resolveTarget: (name) =>
        name === 'settings_remote_access_token'
          ? {
              element: tokenInput,
              sensitive: true,
              setValue: () => {
                throw new Error(`boom while setting ${secretValue}`)
              },
            }
          : null,
      report: async (id, ok, payload) => {
        reports.push({ id, ok, payload })
      },
      log: (...args) => {
        logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      },
    })

    await bridge.handleRequest({
      id: 'req-throw-secret',
      op: 'set-value',
      args: { target: 'settings_remote_access_token', value: secretValue },
    })

    assert.equal(reports.length, 1)
    assert.equal(reports[0].id, 'req-throw-secret')
    assert.equal(reports[0].ok, false)
    assert.equal(typeof reports[0].payload.error, 'string')
    assert.equal(
      JSON.stringify(reports[0].payload).includes(secretValue),
      false,
      'reported error payload must not leak sensitive value',
    )
    for (const line of logs) {
      assert.equal(line.includes(secretValue), false, 'logs must not leak sensitive value on error')
    }
  })

  it('(f) dev-test-bridge.ts contains zero console.log calls and zero window.batAppAPI direct calls', async () => {
    const bridgePath = join(process.cwd(), 'renderer/src/dev-test-bridge.ts')
    const source = await readFile(bridgePath, 'utf8')
    assert.equal(/console\.log\b/.test(source), false, 'dev-test-bridge.ts must not use console.log')
    assert.equal(/\bwindow\.batAppAPI\b/.test(source), false, 'dev-test-bridge.ts must use host.* instead of window.batAppAPI')
  })

  it('(g) supports registerTargetResolver hook for M6 target registration without modifying bridge', async () => {
    clearTargetResolvers()
    const { doc, root } = createStubDocument()
    const btn = new StubElement('button', { 'data-testid': 'settings-open' }, 'Settings')
    root.appendChild(btn)

    const unregister = registerTargetResolver((target) => {
      if (target === 'settings_open') return { element: btn }
      return null
    })

    try {
      const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
      const bridge = createDevTestBridge({
        doc,
        report: async (id, ok, payload) => {
          reports.push({ id, ok, payload })
        },
        log: () => {},
      })

      await bridge.handleRequest({
        id: 'req-click-registered',
        op: 'click',
        args: { target: 'settings_open' },
      })

      assert.equal(reports.length, 1)
      assert.equal(reports[0].ok, true)
      assert.equal(btn.clickedCount, 1)
    } finally {
      unregister()
      clearTargetResolvers()
    }
  })

  it('(h) initializeDevTestBridgeRuntime never calls sendReady when loadTargets rejects and emits ready when it succeeds', async () => {
    const { doc } = createStubDocument()
    const invokeCalls: Array<{ cmd: string; args: Record<string, unknown> }> = []
    const listenCalls: Array<{ event: string }> = []

    await assert.rejects(
      () =>
        initializeDevTestBridgeRuntime({
          doc,
          loadTargets: async () => {
            throw new Error('failed to load dev-test-targets')
          },
          invoke: async (cmd, args) => {
            invokeCalls.push({ cmd, args })
          },
          listen: async (event) => {
            listenCalls.push({ event })
          },
          log: () => {},
        }),
      /failed to load dev-test-targets/,
    )

    assert.equal(invokeCalls.length, 0, 'sendReady must NEVER be called if loadTargets rejects')
    assert.equal(listenCalls.length, 0, 'listen must not be registered if loadTargets rejects')

    let registeredHandler: ((event: { payload: DevTestRequest }) => void) | null = null
    await initializeDevTestBridgeRuntime({
      doc,
      loadTargets: async () => {},
      invoke: async (cmd, args) => {
        invokeCalls.push({ cmd, args })
      },
      listen: async (event, handler) => {
        listenCalls.push({ event })
        registeredHandler = handler
      },
      getWindowLabel: () => 'main',
      log: () => {},
    })

    assert.equal(listenCalls.length, 1)
    assert.equal(listenCalls[0].event, 'bat:dev-test-request')
    assert.equal(invokeCalls.length, 1)
    assert.equal(invokeCalls[0].cmd, 'dev_test_channel_report')
    assert.deepEqual(invokeCalls[0].args, {
      id: BRIDGE_READY_ID,
      ok: true,
      payload: { ready: true },
    })
    assert.ok(registeredHandler)
  })

  it('(i) query walks ancestor chain for display:none, hidden, aria-hidden, .terminal-wrapper.hidden, and inactive .workspace-container', async () => {
    const { doc, root } = createStubDocument()

    // 1. Visible element under an ancestor with display: none
    const hiddenAncestor = new StubElement('div', { 'data-testid': 'ancestor-display-none' })
    hiddenAncestor.style.display = 'none'
    const childUnderHidden = new StubElement('button', { 'data-testid': 'child-under-display-none' }, 'Hidden')
    hiddenAncestor.appendChild(childUnderHidden)
    root.appendChild(hiddenAncestor)

    // 2. Visible element under .terminal-wrapper.hidden
    const hiddenWrapper = new StubElement('div', { class: 'terminal-wrapper hidden' })
    const childUnderHiddenWrapper = new StubElement('textarea', { 'data-testid': 'child-under-hidden-wrapper' })
    hiddenWrapper.appendChild(childUnderHiddenWrapper)
    root.appendChild(hiddenWrapper)

    // 3. Visible element under inactive .workspace-container
    const inactiveWorkspace = new StubElement('div', { class: 'workspace-container' })
    const childUnderInactiveWs = new StubElement('button', { 'data-testid': 'child-under-inactive-ws' }, 'Inactive')
    inactiveWorkspace.appendChild(childUnderInactiveWs)
    root.appendChild(inactiveWorkspace)

    // 4. Visible element under aria-hidden="true" ancestor
    const ariaHiddenAncestor = new StubElement('div', { 'aria-hidden': 'true' })
    const childUnderAriaHidden = new StubElement('span', { 'data-testid': 'child-under-aria-hidden' }, 'Aria')
    ariaHiddenAncestor.appendChild(childUnderAriaHidden)
    root.appendChild(ariaHiddenAncestor)

    // 5. Visible element whose entire ancestor chain is visible
    const activeWorkspace = new StubElement('div', { class: 'workspace-container active' })
    const visibleWrapper = new StubElement('div', { class: 'terminal-wrapper' })
    const visibleTarget = new StubElement('button', { 'data-testid': 'child-fully-visible' }, 'Visible')
    visibleWrapper.appendChild(visibleTarget)
    activeWorkspace.appendChild(visibleWrapper)
    root.appendChild(activeWorkspace)

    const reports: Array<{ id: string; ok: boolean; payload: Record<string, unknown> }> = []
    const bridge = createDevTestBridge({
      doc,
      report: async (id, ok, payload) => {
        reports.push({ id, ok, payload })
      },
      log: () => {},
    })

    const hiddenCases = [
      'child-under-display-none',
      'child-under-hidden-wrapper',
      'child-under-inactive-ws',
      'child-under-aria-hidden',
    ]

    for (const testId of hiddenCases) {
      await bridge.handleRequest({
        id: `req-${testId}`,
        op: 'query',
        args: { selector: `[data-testid="${testId}"]` },
      })
      const report = reports[reports.length - 1]
      assert.equal(report.ok, true)
      assert.equal(report.payload.found, true)
      const items = report.payload.items as Array<Record<string, unknown>>
      assert.equal(items.length, 1)
      assert.equal(items[0].visible, false, `Expected ${testId} to report visible: false`)
    }

    await bridge.handleRequest({
      id: 'req-child-fully-visible',
      op: 'query',
      args: { selector: '[data-testid="child-fully-visible"]' },
    })
    const visibleReport = reports[reports.length - 1]
    assert.equal(visibleReport.ok, true)
    assert.equal(visibleReport.payload.found, true)
    const visibleItems = visibleReport.payload.items as Array<Record<string, unknown>>
    assert.equal(visibleItems.length, 1)
    assert.equal(visibleItems[0].visible, true, 'Expected child-fully-visible to report visible: true')
  })
})
