import * as assert from 'node:assert/strict'
import { createRequire } from 'node:module'

// Stub CSS imports (e.g. highlight.js / xterm stylesheets) under Node/tsx
const nodeRequire = createRequire(import.meta.url)
nodeRequire.extensions['.css'] = () => {}

// Enable React 18 act() environment before importing React / react-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ---------------------------------------------------------------------------
// Minimal zero-dependency in-memory DOM shim for React 18 createRoot mounting
// ---------------------------------------------------------------------------

type ListenerEntry = {
  listener: EventListenerOrEventListenerObject
  capture: boolean
}

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  defaultPrevented = false
  cancelBubble = false
  immediatePropagationStopped = false
  target: unknown = null
  currentTarget: unknown = null
  eventPhase = 0
  readonly timeStamp = Date.now()

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
    this.type = type
    this.bubbles = Boolean(init?.bubbles)
    this.cancelable = Boolean(init?.cancelable)
  }

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true
  }

  stopPropagation(): void {
    this.cancelBubble = true
  }

  stopImmediatePropagation(): void {
    this.cancelBubble = true
    this.immediatePropagationStopped = true
  }
}

class MiniCustomEvent<T = unknown> extends MiniEvent {
  readonly detail: T

  constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; detail?: T }) {
    super(type, init)
    this.detail = init?.detail as T
  }
}

class MiniEventTarget {
  private _listeners = new Map<string, ListenerEntry[]>()

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (!listener) return
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this._listeners.get(type) ?? []
    if (!list.some(item => item.listener === listener && item.capture === capture)) {
      list.push({ listener, capture })
      this._listeners.set(type, list)
    }
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    if (!listener) return
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this._listeners.get(type)
    if (!list) return
    this._listeners.set(
      type,
      list.filter(item => !(item.listener === listener && item.capture === capture)),
    )
  }

  dispatchEvent(event: MiniEvent): boolean {
    if (!event.target) event.target = this
    event.currentTarget = this
    const list = [...(this._listeners.get(event.type) ?? [])]
    for (const entry of list) {
      if (event.immediatePropagationStopped) break
      if (typeof entry.listener === 'function') {
        entry.listener.call(this, event as unknown as Event)
      } else if (typeof entry.listener.handleEvent === 'function') {
        entry.listener.handleEvent(event as unknown as Event)
      }
    }
    return !event.defaultPrevented
  }
}

function toKebabCase(prop: string): string {
  if (prop.startsWith('--')) return prop
  return prop.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, '&quot;')
}

class MiniStyleStore {
  readonly props = new Map<string, string>()

  get cssText(): string {
    return Array.from(this.props.entries())
      .map(([k, v]) => `${k}:${v}`)
      .join(';')
  }

  set cssText(value: string) {
    this.props.clear()
    if (!value) return
    for (const part of value.split(';')) {
      const idx = part.indexOf(':')
      if (idx === -1) continue
      const k = part.slice(0, idx).trim()
      const v = part.slice(idx + 1).trim()
      if (k && v) this.props.set(k.startsWith('--') ? k : k.toLowerCase(), v)
    }
  }

  setProperty(name: string, value: string | null | undefined): void {
    const key = name.startsWith('--') ? name : name.toLowerCase()
    if (value == null || value === '') {
      this.props.delete(key)
    } else {
      this.props.set(key, String(value).trim())
    }
  }

  getPropertyValue(name: string): string {
    const key = name.startsWith('--') ? name : name.toLowerCase()
    return this.props.get(key) ?? ''
  }

  removeProperty(name: string): string {
    const key = name.startsWith('--') ? name : name.toLowerCase()
    const prev = this.props.get(key) ?? ''
    this.props.delete(key)
    return prev
  }
}

type MiniCSSStyleDeclaration = MiniStyleStore & Record<string, unknown>

function createStyleDeclaration(): MiniCSSStyleDeclaration {
  const store = new MiniStyleStore()
  return new Proxy(store as MiniCSSStyleDeclaration, {
    get(target, prop, receiver) {
      if (typeof prop !== 'string') return Reflect.get(target, prop, receiver)
      if (prop in target) {
        const val = Reflect.get(target, prop, target)
        return typeof val === 'function' ? val.bind(target) : val
      }
      return target.props.get(toKebabCase(prop)) ?? ''
    },
    set(target, prop, value) {
      if (typeof prop !== 'string') return false
      if (prop === 'cssText') {
        target.cssText = String(value ?? '')
        return true
      }
      const key = toKebabCase(prop)
      if (value == null || value === '') {
        target.props.delete(key)
      } else {
        target.props.set(key, String(value).trim())
      }
      return true
    },
  })
}

class MiniNode extends MiniEventTarget {
  static readonly ELEMENT_NODE = 1
  static readonly TEXT_NODE = 3
  static readonly COMMENT_NODE = 8
  static readonly DOCUMENT_NODE = 9
  static readonly DOCUMENT_FRAGMENT_NODE = 11

  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  readonly childNodes: MiniNode[] = []

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    super()
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? this.parentNode.childNodes[idx - 1] : null
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]
      : null
  }

  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null
  }

  get isConnected(): boolean {
    let cur: MiniNode | null = this
    while (cur) {
      if (cur.nodeType === MiniNode.DOCUMENT_NODE) return true
      cur = cur.parentNode
    }
    return false
  }

  contains(other: MiniNode | null | undefined): boolean {
    let cur: MiniNode | null = other ?? null
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  appendChild<T extends MiniNode>(child: T): T {
    return this.insertBefore(child, null)
  }

  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (child.nodeType === MiniNode.DOCUMENT_FRAGMENT_NODE) {
      const moved = [...child.childNodes]
      for (const item of moved) {
        this.insertBefore(item, refNode)
      }
      return child
    }
    if (child.parentNode) {
      child.parentNode.removeChild(child)
    }
    const idx = refNode ? this.childNodes.indexOf(refNode) : -1
    if (idx === -1) {
      this.childNodes.push(child)
    } else {
      this.childNodes.splice(idx, 0, child)
    }
    child.parentNode = this
    return child
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  replaceChild<T extends MiniNode>(newChild: MiniNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild)
    return this.removeChild(oldChild)
  }

  get textContent(): string {
    return this.childNodes.map(c => c.textContent).join('')
  }

  set textContent(value: string | null) {
    for (const child of this.childNodes) {
      child.parentNode = null
    }
    this.childNodes.length = 0
    if (value != null && value !== '') {
      const doc = this.nodeType === MiniNode.DOCUMENT_NODE
        ? (this as unknown as MiniDocument)
        : this.ownerDocument
      this.appendChild(new MiniText(String(value), doc))
    }
  }

  get nodeValue(): string | null {
    return null
  }

  set nodeValue(_value: string | null) {
    // no-op on non-character nodes
  }
}

class MiniText extends MiniNode {
  data: string

  constructor(data: string, ownerDocument: MiniDocument | null) {
    super(MiniNode.TEXT_NODE, '#text', ownerDocument)
    this.data = String(data)
  }

  override get nodeValue(): string {
    return this.data
  }

  override set nodeValue(value: string | null) {
    this.data = value == null ? '' : String(value)
  }

  override get textContent(): string {
    return this.data
  }

  override set textContent(value: string | null) {
    this.data = value == null ? '' : String(value)
  }
}

class MiniComment extends MiniNode {
  data: string

  constructor(data: string, ownerDocument: MiniDocument | null) {
    super(MiniNode.COMMENT_NODE, '#comment', ownerDocument)
    this.data = String(data)
  }

  override get nodeValue(): string {
    return this.data
  }

  override set nodeValue(value: string | null) {
    this.data = value == null ? '' : String(value)
  }

  override get textContent(): string {
    return this.data
  }

  override set textContent(value: string | null) {
    this.data = value == null ? '' : String(value)
  }
}

class MiniDocumentFragment extends MiniNode {
  constructor(ownerDocument: MiniDocument | null) {
    super(MiniNode.DOCUMENT_FRAGMENT_NODE, '#document-fragment', ownerDocument)
  }
}

function matchesSimpleSelector(el: MiniElement, selector: string): boolean {
  let rest = selector.trim()
  if (!rest || rest === '*') return true

  // Attribute selectors: [attr] or [attr="val"]
  const attrRegex = /\[([^\]]+)\]/g
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrRegex.exec(rest)) !== null) {
    const expr = attrMatch[1].trim()
    const eqIdx = expr.indexOf('=')
    if (eqIdx === -1) {
      if (!el.hasAttribute(expr)) return false
    } else {
      const name = expr.slice(0, eqIdx).trim()
      const rawVal = expr.slice(eqIdx + 1).trim()
      const expected = rawVal.replace(/^['"]|['"]$/g, '')
      if (el.getAttribute(name) !== expected) return false
    }
  }
  rest = rest.replace(/\[[^\]]+\]/g, '')

  // ID selector
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/)
  if (idMatch) {
    if (el.id !== idMatch[1]) return false
    rest = rest.replace(/#[A-Za-z0-9_-]+/g, '')
  }

  // Class selectors
  const classes = rest.match(/\.[A-Za-z0-9_-]+/g)
  if (classes) {
    const elClasses = el.className.split(/\s+/).filter(Boolean)
    for (const cls of classes) {
      if (!elClasses.includes(cls.slice(1))) return false
    }
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '')
  }

  // Tag name
  if (rest && el.localName !== rest.toLowerCase()) {
    return false
  }
  return true
}

function matchesSelector(el: MiniElement, selector: string): boolean {
  for (const branch of selector.split(',')) {
    const parts = branch.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) continue
    if (!matchesSimpleSelector(el, parts[parts.length - 1])) continue
    let idx = parts.length - 2
    let ancestor = el.parentElement
    while (idx >= 0 && ancestor) {
      if (matchesSimpleSelector(ancestor, parts[idx])) {
        idx--
      }
      ancestor = ancestor.parentElement
    }
    if (idx < 0) return true
  }
  return false
}

function serializeNode(node: MiniNode): string {
  if (node instanceof MiniText) return escapeHtmlText(node.data)
  if (node instanceof MiniComment) return `<!--${node.data}-->`
  if (node instanceof MiniElement) {
    const attrs: string[] = []
    for (const [k, v] of node.attributesMap.entries()) {
      if (k === 'style') continue
      attrs.push(`${k}="${escapeHtmlAttr(v)}"`)
    }
    const styleText = node.style.cssText
    if (styleText) {
      attrs.push(`style="${escapeHtmlAttr(styleText)}"`)
    }
    const attrStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : ''
    const inner = node.childNodes.map(serializeNode).join('')
    return `<${node.localName}${attrStr}>${inner}</${node.localName}>`
  }
  return node.childNodes.map(serializeNode).join('')
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly localName: string
  readonly namespaceURI: string
  readonly attributesMap = new Map<string, string>()
  readonly style: MiniCSSStyleDeclaration = createStyleDeclaration()

  // Form/interactive fields used by React 18
  private _value = ''
  defaultValue = ''
  checked = false
  defaultChecked = false
  selected = false
  multiple = false
  disabled = false
  readOnly = false
  tabIndex = -1
  selectionStart: number | null = 0
  selectionEnd: number | null = 0

  // Layout stubs
  scrollTop = 0
  scrollLeft = 0
  scrollHeight = 0
  scrollWidth = 0
  clientHeight = 0
  clientWidth = 0
  offsetHeight = 0
  offsetWidth = 0
  offsetTop = 0
  offsetLeft = 0

  constructor(tagName: string, ownerDocument: MiniDocument | null, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    const local = tagName.toLowerCase()
    const upper = namespaceURI === 'http://www.w3.org/1999/xhtml' ? local.toUpperCase() : tagName
    super(MiniNode.ELEMENT_NODE, upper, ownerDocument)
    this.tagName = upper
    this.localName = local
    this.namespaceURI = namespaceURI
  }

  get value(): string {
    return this._value
  }

  set value(v: string) {
    this._value = v == null ? '' : String(v)
  }

  get options(): MiniElement[] {
    return this.querySelectorAll('option')
  }

  get id(): string {
    return this.getAttribute('id') ?? ''
  }

  set id(v: string) {
    this.setAttribute('id', v)
  }

  get title(): string {
    return this.getAttribute('title') ?? ''
  }

  set title(v: string) {
    if (v === '') this.removeAttribute('title')
    else this.setAttribute('title', v)
  }

  get type(): string {
    return this.getAttribute('type') ?? ''
  }

  set type(v: string) {
    this.setAttribute('type', v)
  }

  get name(): string {
    return this.getAttribute('name') ?? ''
  }

  set name(v: string) {
    this.setAttribute('name', v)
  }

  get placeholder(): string {
    return this.getAttribute('placeholder') ?? ''
  }

  set placeholder(v: string) {
    this.setAttribute('placeholder', v)
  }

  get href(): string {
    return this.getAttribute('href') ?? ''
  }

  set href(v: string) {
    this.setAttribute('href', v)
  }

  get src(): string {
    return this.getAttribute('src') ?? ''
  }

  set src(v: string) {
    this.setAttribute('src', v)
  }

  get htmlFor(): string {
    return this.getAttribute('for') ?? ''
  }

  set htmlFor(v: string) {
    this.setAttribute('for', v)
  }

  get className(): string {
    return this.getAttribute('class') ?? ''
  }

  set className(v: string) {
    if (v === '') this.removeAttribute('class')
    else this.setAttribute('class', String(v))
  }

  get classList() {
    const el = this
    const list = () => el.className.split(/\s+/).filter(Boolean)
    return {
      contains: (cls: string) => list().includes(cls),
      add: (...tokens: string[]) => {
        const set = new Set(list())
        for (const t of tokens) if (t) set.add(t)
        el.className = Array.from(set).join(' ')
      },
      remove: (...tokens: string[]) => {
        const drop = new Set(tokens)
        el.className = list().filter(t => !drop.has(t)).join(' ')
      },
      toggle: (token: string, force?: boolean) => {
        const present = list().includes(token)
        const shouldAdd = force !== undefined ? force : !present
        if (shouldAdd && !present) el.className = [...list(), token].join(' ')
        else if (!shouldAdd && present) el.className = list().filter(t => t !== token).join(' ')
        return shouldAdd
      },
    }
  }

  get dataset(): Record<string, string | undefined> {
    const el = this
    return new Proxy({} as Record<string, string | undefined>, {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined
        return el.getAttribute(`data-${toKebabCase(prop)}`) ?? undefined
      },
      set(_target, prop, value) {
        if (typeof prop !== 'string') return false
        if (value === undefined) el.removeAttribute(`data-${toKebabCase(prop)}`)
        else el.setAttribute(`data-${toKebabCase(prop)}`, String(value))
        return true
      },
    })
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase()
    const str = String(value)
    if (key === 'style') {
      this.style.cssText = str
      return
    }
    this.attributesMap.set(key, str)
    if (key === 'value') this._value = str
    if (key === 'disabled') this.disabled = true
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value)
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase()
    if (key === 'style') return this.style.cssText || null
    return this.attributesMap.has(key) ? this.attributesMap.get(key)! : null
  }

  removeAttribute(name: string): void {
    const key = name.toLowerCase()
    if (key === 'style') {
      this.style.cssText = ''
      return
    }
    this.attributesMap.delete(key)
    if (key === 'disabled') this.disabled = false
  }

  removeAttributeNS(_ns: string | null, name: string): void {
    this.removeAttribute(name)
  }

  hasAttribute(name: string): boolean {
    const key = name.toLowerCase()
    if (key === 'style') return this.style.cssText.length > 0
    return this.attributesMap.has(key)
  }

  get children(): MiniElement[] {
    return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement)
  }

  get firstElementChild(): MiniElement | null {
    return this.children[0] ?? null
  }

  get lastElementChild(): MiniElement | null {
    const kids = this.children
    return kids[kids.length - 1] ?? null
  }

  get innerHTML(): string {
    return this.childNodes.map(serializeNode).join('')
  }

  set innerHTML(value: string) {
    for (const child of this.childNodes) {
      child.parentNode = null
    }
    this.childNodes.length = 0
    if (value) {
      this.appendChild(new MiniText(String(value), this.ownerDocument))
    }
  }

  get outerHTML(): string {
    return serializeNode(this)
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector)
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll(selector: string): MiniElement[] {
    const results: MiniElement[] = []
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (matchesSelector(child, selector)) results.push(child)
          walk(child)
        }
      }
    }
    walk(this)
    return results
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  getElementsByTagName(tagName: string): MiniElement[] {
    const lower = tagName.toLowerCase()
    return this.querySelectorAll(lower === '*' ? '*' : lower)
  }

  focus(): void {
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }

  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body
    }
  }

  click(): void {
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }

  scrollIntoView(): void {}
  scrollTo(): void {}
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start
    this.selectionEnd = end
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}

  getBoundingClientRect() {
    return {
      top: 0,
      left: 0,
      bottom: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }
  }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  defaultView: unknown = null
  activeElement: MiniElement | null = null
  hidden = false
  visibilityState: 'visible' | 'hidden' = 'visible'
  readyState = 'complete'

  constructor() {
    super(MiniNode.DOCUMENT_NODE, '#document', null)
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }

  hasFocus(): boolean {
    return true
  }

  createElement(tagName: string): MiniElement {
    return new MiniElement(tagName, this)
  }

  createElementNS(ns: string, tagName: string): MiniElement {
    return new MiniElement(tagName, this, ns)
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this)
  }

  createComment(text: string): MiniComment {
    return new MiniComment(text, this)
  }

  createDocumentFragment(): MiniDocumentFragment {
    return new MiniDocumentFragment(this)
  }

  getElementById(id: string): MiniElement | null {
    return this.documentElement.querySelector(`#${id}`)
  }

  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector)
  }

  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector)
  }

  getElementsByTagName(tagName: string): MiniElement[] {
    return this.documentElement.getElementsByTagName(tagName)
  }

  execCommand(): boolean {
    return false
  }
}

class StubObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): unknown[] { return [] }
}

// Tracked unref'd timers so mounted component background intervals/timeouts never hang Node
let nextMockTimerId = 1
const activeTimeouts = new Map<number, ReturnType<typeof setTimeout>>()
const activeIntervals = new Map<number, ReturnType<typeof setInterval>>()

function mockSetTimeout(fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]): number {
  const id = nextMockTimerId++
  const handle = setTimeout(() => {
    activeTimeouts.delete(id)
    fn(...args)
  }, ms)
  if (typeof handle.unref === 'function') handle.unref()
  activeTimeouts.set(id, handle)
  return id
}

function mockClearTimeout(id: number | undefined): void {
  if (id == null) return
  const handle = activeTimeouts.get(id)
  if (handle) {
    clearTimeout(handle)
    activeTimeouts.delete(id)
  }
}

function mockSetInterval(fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]): number {
  const id = nextMockTimerId++
  const handle = setInterval(() => fn(...args), ms)
  if (typeof handle.unref === 'function') handle.unref()
  activeIntervals.set(id, handle)
  return id
}

function mockClearInterval(id: number | undefined): void {
  if (id == null) return
  const handle = activeIntervals.get(id)
  if (handle) {
    clearInterval(handle)
    activeIntervals.delete(id)
  }
}

function clearAllMockTimers(): void {
  for (const handle of activeTimeouts.values()) clearTimeout(handle)
  activeTimeouts.clear()
  for (const handle of activeIntervals.values()) clearInterval(handle)
  activeIntervals.clear()
}

// Tauri event bus mock supporting listen, unlisten, and live event dispatch
type TauriEventCallback = (event: { event: string; id: number; payload: unknown }) => void
const tauriCallbacks = new Map<number, TauriEventCallback>()
const tauriEventListeners = new Map<string, Array<{ id: number; cb: TauriEventCallback }>>()
let nextTauriCallbackId = 1

function unregisterTauriListener(eventName: string, eventId: number): void {
  const list = tauriEventListeners.get(eventName)
  if (list) {
    tauriEventListeners.set(eventName, list.filter(item => item.id !== eventId))
  }
  tauriCallbacks.delete(eventId)
}

function emitTauriEvent(eventName: string, payload: unknown): number {
  const list = [...(tauriEventListeners.get(eventName) ?? [])]
  for (const entry of list) {
    entry.cb({ event: eventName, id: entry.id, payload })
  }
  return list.length
}

const storageMap = new Map<string, string>()
const mockStorage = {
  getItem: (key: string) => storageMap.get(key) ?? null,
  setItem: (key: string, value: string) => { storageMap.set(key, value) },
  removeItem: (key: string) => { storageMap.delete(key) },
}
// Keep ThumbnailBar collapsed to keep mounted WorkspaceView lightweight
mockStorage.setItem('better-terminal-thumbnail-settings', JSON.stringify({ height: 220, collapsed: true }))

const miniDocument = new MiniDocument()
const windowEvents = new MiniEventTarget()

const mockWindow: Record<string, unknown> = {
  document: miniDocument,
  localStorage: mockStorage,
  location: { search: '', href: 'http://localhost/', pathname: '/', origin: 'http://localhost' },
  navigator: {
    userAgent: 'node-test',
    platform: 'MacIntel',
    clipboard: { writeText: async () => {}, readText: async () => '' },
  },
  devicePixelRatio: 1,
  innerWidth: 1280,
  innerHeight: 800,
  setTimeout: mockSetTimeout,
  clearTimeout: mockClearTimeout,
  setInterval: mockSetInterval,
  clearInterval: mockClearInterval,
  requestAnimationFrame: (cb: (ts: number) => void) => mockSetTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: number) => mockClearTimeout(id),
  addEventListener: windowEvents.addEventListener.bind(windowEvents),
  removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
  dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
  matchMedia: () => ({
    matches: false,
    media: '',
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  alert: () => {},
  Node: MiniNode,
  Element: MiniElement,
  HTMLElement: MiniElement,
  SVGElement: MiniElement,
  HTMLIFrameElement: MiniElement,
  Text: MiniText,
  Comment: MiniComment,
  DocumentFragment: MiniDocumentFragment,
  Event: MiniEvent,
  CustomEvent: MiniCustomEvent,
  ResizeObserver: StubObserver,
  MutationObserver: StubObserver,
  IntersectionObserver: StubObserver,
  __TAURI_EVENT_PLUGIN_INTERNALS__: {
    unregisterListener: unregisterTauriListener,
  },
  __TAURI_INTERNALS__: {
    invoke: async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
      if (cmd === 'agent_usage_snapshot') {
        return {} as T
      }
      if (cmd === 'plugin:event|listen') {
        const eventName = typeof args?.event === 'string' ? args.event : ''
        const handlerId = typeof args?.handler === 'number' ? args.handler : 0
        const cb = tauriCallbacks.get(handlerId)
        if (eventName && cb) {
          const list = tauriEventListeners.get(eventName) ?? []
          list.push({ id: handlerId, cb })
          tauriEventListeners.set(eventName, list)
        }
        return handlerId as T
      }
      if (cmd === 'plugin:event|unlisten') {
        const eventName = typeof args?.event === 'string' ? args.event : ''
        const eventId = typeof args?.eventId === 'number' ? args.eventId : 0
        unregisterTauriListener(eventName, eventId)
        return undefined as T
      }
      if (cmd === 'debug_is_debug_mode' || cmd === 'debug_is_pty_input_trace') {
        return false as T
      }
      if (cmd === 'debug_log') {
        return undefined as T
      }
      if (cmd === 'app_get_system_version') {
        return '' as T
      }
      if (cmd === 'app_get_window_id') {
        return null as T
      }
      if (cmd === 'fs_readdir') {
        return [] as T
      }
      if (cmd === 'git_get_github_url' || cmd === 'git_get_root' || cmd === 'git_get_branch') {
        return null as T
      }
      if (cmd === 'agent_get_supported_session_types' || cmd === 'agent_list_presets') {
        return ['claude-code', 'codex-agent', 'agy-agent'] as T
      }
      if (cmd === 'claude_get_supported_models' || cmd === 'claude_get_supported_efforts' || cmd === 'claude_list_sessions' || cmd === 'claude_get_supported_commands') {
        return [] as T
      }
      if (cmd === 'claude_is_resting') {
        return false as T
      }
      if (cmd === 'claude_start_session') {
        return { ok: true } as T
      }
      return null as T
    },
    transformCallback: (cb: TauriEventCallback) => {
      const id = nextTauriCallbackId++
      tauriCallbacks.set(id, cb)
      return id
    },
  },
  batAppAPI: {
    debug: { isDebugMode: false },
  },
}
Object.setPrototypeOf(mockWindow, globalThis)
mockWindow.window = mockWindow
mockWindow.self = mockWindow
miniDocument.defaultView = mockWindow

function defineGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  })
}

defineGlobal('window', mockWindow)
defineGlobal('self', mockWindow)
defineGlobal('document', miniDocument)
defineGlobal('localStorage', mockStorage)
defineGlobal('navigator', mockWindow.navigator)
defineGlobal('Node', MiniNode)
defineGlobal('Element', MiniElement)
defineGlobal('HTMLElement', MiniElement)
defineGlobal('SVGElement', MiniElement)
defineGlobal('HTMLIFrameElement', MiniElement)
defineGlobal('Text', MiniText)
defineGlobal('Comment', MiniComment)
defineGlobal('DocumentFragment', MiniDocumentFragment)
defineGlobal('Event', MiniEvent)
defineGlobal('CustomEvent', MiniCustomEvent)
defineGlobal('requestAnimationFrame', mockWindow.requestAnimationFrame)
defineGlobal('cancelAnimationFrame', mockWindow.cancelAnimationFrame)
defineGlobal('ResizeObserver', StubObserver)
defineGlobal('MutationObserver', StubObserver)
defineGlobal('IntersectionObserver', StubObserver)
defineGlobal('getComputedStyle', mockWindow.getComputedStyle)
defineGlobal('matchMedia', mockWindow.matchMedia)

async function waitForListener(eventName: string, minCount = 1): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((tauriEventListeners.get(eventName)?.length ?? 0) >= minCount) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for Tauri listener '${eventName}' (expected >= ${minCount}, got ${tauriEventListeners.get(eventName)?.length ?? 0})`)
}

async function main() {
  // Load React + react-dom/client + react-i18next AFTER installing DOM globals,
  // via createRequire so they share the exact same CJS module instances as renderer TSX.
  const { createElement, act } = nodeRequire('react') as typeof import('react')
  const { createRoot } = nodeRequire('react-dom/client') as typeof import('react-dom/client')
  const { I18nextProvider } = nodeRequire('react-i18next') as typeof import('react-i18next')
  const i18nextMod = nodeRequire('i18next') as typeof import('i18next')
  const i18next = i18nextMod.default ?? i18nextMod

  const {
    getHostUsageSnapshot,
    ingestHostUsage,
    subscribeHostUsage,
  } = await import('../renderer/src/utils/claude-usage-cache.ts')
  const {
    AGY_MODELS,
    agyQuotaGroupForModel,
    agyRemainingColor,
    agyRemainingFraction,
    agyRemainingPercent,
    formatAgyResetRemaining,
    formatAgyUsageBadge,
    resolveAgyUsageGroup,
  } = await import('../renderer/src/utils/agy-models.ts')
  const { workspaceStore } = await import('../renderer/src/stores/workspace-store.ts')
  const { settingsStore } = await import('../renderer/src/stores/settings-store.ts')
  const { AgyAgentPanel } = await import('../renderer/src/components/AgyAgentPanel.tsx')
  const { WorkspaceView } = await import('../renderer/src/components/WorkspaceView.tsx')

  // -------------------------------------------------------------------------
  // 1. Live mounted React component lifecycle tests (B3)
  //    Mount REAL AgyAgentPanel + REAL WorkspaceView BEFORE any agent:usage
  //    event arrives so useEffect hooks & subscribeHostUsage subscriptions
  //    are exercised on the SAME mounted component instances.
  // -------------------------------------------------------------------------
  assert.equal(getHostUsageSnapshot('claude'), null)
  assert.equal(getHostUsageSnapshot('codex'), null)
  assert.equal(getHostUsageSnapshot('agy'), null)

  // Verify default statusline keeps all 4 usage items visible
  const statuslineItems = settingsStore.getStatuslineItems()
  for (const id of ['usage5h', 'usage5hReset', 'usage7d', 'usage7dReset']) {
    assert.equal(
      statuslineItems.some(item => item.id === id && item.visible),
      true,
      `statusline item ${id} must be visible by default`,
    )
  }

  const i18n = i18next.createInstance()
  await i18n.init({
    lng: 'en',
    resources: {
      en: {
        translation: {
          usage: {
            pausedRateLimited: 'Usage paused (rate limited)',
            pausedUnauthorized: 'Usage paused (unauthorized)',
            pausedNetwork: 'Usage paused (network)',
          },
          workspace: {
            terminal: 'Terminal',
            files: 'Files',
            git: 'Git',
            github: 'GitHub',
            accountLogin: 'Log in',
            accountAdd: 'Add account',
            usageRemainDays: 'in {{days}}d {{hours}}h',
            usageRemainHours: 'in {{hours}}h {{minutes}}m',
            usageRemainMinutes: 'in {{minutes}}m',
          },
          claude: {
            prompts: 'Prompts',
            viewPromptHistory: 'View prompt history',
            effortLevel: 'Effort level',
            attachImages: 'Attach',
            sendMessage: 'Send',
            stopEsc: 'Stop',
            scrollToBottom: 'Scroll to bottom',
          },
          terminal: {
            workspaceSessions: 'Workspace Sessions',
          },
        },
      },
    },
  })

  // Seed separate agy-agent sessions for mounted AgyAgentPanel and WorkspaceView
  const panelWs = workspaceStore.addWorkspace('Agy Panel Test Workspace', '/tmp/agy-panel-test')
  const agyTerminal = workspaceStore.addTerminal(panelWs.id, 'agy-agent')
  workspaceStore.updateTerminalModel(agyTerminal.id, 'gemini-4-neon')

  const viewWs = workspaceStore.addWorkspace('Agy View Test Workspace', '/tmp/agy-view-test')
  const viewAgyTerminal = workspaceStore.addTerminal(viewWs.id, 'agy-agent')
  workspaceStore.updateTerminalModel(viewAgyTerminal.id, 'gemini-4-neon')

  const agyContainer = miniDocument.createElement('div')
  const wsContainer = miniDocument.createElement('div')
  miniDocument.body.appendChild(agyContainer)
  miniDocument.body.appendChild(wsContainer)

  const agyRoot = createRoot(agyContainer as unknown as Element)
  const wsRoot = createRoot(wsContainer as unknown as Element)

  try {
    const viewState = workspaceStore.getState()
    const currentViewWs = viewState.workspaces.find(w => w.id === viewWs.id)!
    const viewWsTerminals = viewState.terminals.filter(t => t.workspaceId === viewWs.id)

    await act(async () => {
      agyRoot.render(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(AgyAgentPanel, {
            sessionId: agyTerminal.id,
            cwd: agyTerminal.cwd,
            workspaceId: panelWs.id,
            isActive: true,
          }),
        ),
      )
      wsRoot.render(
        createElement(
          I18nextProvider,
          { i18n },
          createElement(WorkspaceView, {
            workspace: currentViewWs,
            terminals: viewWsTerminals,
            focusedTerminalId: viewAgyTerminal.id,
            isActive: true,
            defaultAccountMenuOpen: true,
          }),
        ),
      )
    })

    // Ensure real Tauri listeners registered by useEffect are active
    await waitForListener('agent:usage', 1)
    await waitForListener('claude:status', 1)

    const getAgyStatuslineItems = () => agyContainer.querySelectorAll('.claude-statusline-item')
    const getAccountMenu = () => {
      const menu = wsContainer.querySelector('.workspace-account-menu')
      assert.ok(menu, 'WorkspaceView must render the open .workspace-account-menu')
      return menu
    }

    // 1a. Initial mount with NO agy snapshot renders NO 5h/7d items and NO agy usage rows
    const initialPanelItems = getAgyStatuslineItems()
    assert.equal(
      initialPanelItems.some(el => /^(5h|7d):\d+%$/.test(el.textContent)),
      false,
      'AgyAgentPanel initial mount must not render 5h:/7d: items before agent:usage arrives',
    )
    assert.equal(
      initialPanelItems.some(el => el.textContent.startsWith('↻')),
      false,
      'AgyAgentPanel initial mount must not render reset countdowns before agent:usage arrives',
    )
    const initialMenu = getAccountMenu()
    assert.equal(
      initialMenu.querySelectorAll('.workspace-account-menu-usage-row').length,
      0,
      'WorkspaceView initial mount must not render usage rows before agent:usage arrives',
    )
    assert.equal(
      initialMenu.querySelectorAll('.workspace-account-menu-usage-pct').length,
      0,
      'WorkspaceView initial mount must not render usage percentages before agent:usage arrives',
    )

    // 1b. Post-mount `agent:usage` broadcast fires real subscribeHostUsage listeners
    //     in BOTH mounted components and updates BOTH live DOM trees.
    const nowMs = Date.now()
    const future5hIso = new Date(nowMs + (2 * 60 + 15) * 60_000).toISOString()
    const future7dIso = new Date(nowMs + (26 * 60 + 30) * 60_000).toISOString()
    const dualGroupBroadcast = {
      provider: 'agy',
      fiveHour: { utilization: 0.796, remaining: 0.204, resetsAt: future5hIso },
      sevenDay: { utilization: 0.496, remaining: 0.504, resetsAt: future7dIso },
      groups: {
        gemini: {
          name: 'Gemini Models',
          fiveHour: { utilization: 0.796, remaining: 0.204, resetsAt: future5hIso },
          sevenDay: { utilization: 0.496, remaining: 0.504, resetsAt: future7dIso },
        },
        thirdParty: {
          name: 'Claude and GPT models',
          fiveHour: { utilization: 0.85, remaining: 0.15, resetsAt: future5hIso },
          sevenDay: { utilization: 0.0, remaining: 1.0, resetsAt: null },
        },
      },
      planType: null,
      accountEmail: null,
      fetchedAt: nowMs,
      stale: null,
    }

    await act(async () => {
      const delivered = emitTauriEvent('agent:usage', { payload: dualGroupBroadcast })
      assert.ok(delivered > 0, 'agent:usage broadcast must hit at least one registered listener')
    })

    // Provider isolation during live broadcast
    assert.equal(getHostUsageSnapshot('claude'), null)
    assert.equal(getHostUsageSnapshot('codex'), null)

    // Mounted AgyAgentPanel DOM updated in place for Gemini Models
    const geminiItems = getAgyStatuslineItems()
    const gemini5h = geminiItems.find(el => el.textContent === '5h:20%')
    assert.ok(gemini5h, 'Mounted AgyAgentPanel must update in place with 5h:20%')
    assert.equal(gemini5h.style.color, '#e6a700', '20.4% remaining must be yellow (#e6a700), not red (#e05252)')
    assert.equal(gemini5h.getAttribute('title'), 'Gemini Models · 5h remaining: 20%')

    const gemini7d = geminiItems.find(el => el.textContent === '7d:50%')
    assert.ok(gemini7d, 'Mounted AgyAgentPanel must update in place with 7d:50%')
    assert.equal(gemini7d.style.color, '#89ca78', '50.4% remaining must be green (#89ca78)')
    assert.equal(gemini7d.getAttribute('title'), 'Gemini Models · 7d remaining: 50%')

    const geminiResets = geminiItems.filter(el => el.textContent.startsWith('↻'))
    assert.equal(geminiResets.length, 2, 'Mounted AgyAgentPanel must render 2 reset countdowns for Gemini group')
    assert.ok(geminiResets.some(el => (el.getAttribute('title') ?? '').includes('Gemini Models · 5h reset:')))
    assert.ok(geminiResets.some(el => (el.getAttribute('title') ?? '').includes('Gemini Models · 7d reset:')))

    // Mounted WorkspaceView DOM updated in place with BOTH quota groups
    const menuAfterBroadcast = getAccountMenu()
    const groupPaths = menuAfterBroadcast.querySelectorAll('.workspace-account-menu-path').map(el => el.textContent)
    assert.ok(groupPaths.includes('Gemini Models'), 'Mounted WorkspaceView must render Gemini Models group')
    assert.ok(groupPaths.includes('Claude and GPT models'), 'Mounted WorkspaceView must render Claude and GPT models group')

    const usageRows = menuAfterBroadcast.querySelectorAll('.workspace-account-menu-usage-row')
    const findUsageRow = (titlePrefix: string) =>
      usageRows.find(row => (row.getAttribute('title') ?? '').startsWith(titlePrefix))

    const wsGemini5h = findUsageRow('Gemini Models · 5h remaining: 20%')
    assert.ok(wsGemini5h, 'WorkspaceView must render Gemini 5h row')
    assert.equal(wsGemini5h.querySelector('.workspace-account-menu-usage-pct')?.textContent, '20%')
    assert.equal(wsGemini5h.querySelector('.workspace-account-menu-usage-pct')?.style.color, '#e6a700')
    assert.match(wsGemini5h.textContent, /↻ in /)

    const wsGemini7d = findUsageRow('Gemini Models · 7d remaining: 50%')
    assert.ok(wsGemini7d, 'WorkspaceView must render Gemini 7d row')
    assert.equal(wsGemini7d.querySelector('.workspace-account-menu-usage-pct')?.textContent, '50%')
    assert.equal(wsGemini7d.querySelector('.workspace-account-menu-usage-pct')?.style.color, '#89ca78')
    assert.match(wsGemini7d.textContent, /↻ in /)

    const wsThird5h = findUsageRow('Claude and GPT models · 5h remaining: 15%')
    assert.ok(wsThird5h, 'WorkspaceView must render Claude and GPT models 5h row')
    assert.equal(wsThird5h.querySelector('.workspace-account-menu-usage-pct')?.textContent, '15%')
    assert.equal(wsThird5h.querySelector('.workspace-account-menu-usage-pct')?.style.color, '#e05252')
    assert.match(wsThird5h.textContent, /↻ in /)

    const wsThird7d = findUsageRow('Claude and GPT models · 7d remaining: 100%')
    assert.ok(wsThird7d, 'WorkspaceView must render Claude and GPT models 7d row')
    assert.equal(wsThird7d.getAttribute('title'), 'Claude and GPT models · 7d remaining: 100%')
    assert.equal(wsThird7d.querySelector('.workspace-account-menu-usage-pct')?.textContent, '100%')
    assert.equal(wsThird7d.querySelector('.workspace-account-menu-usage-pct')?.style.color, '#89ca78')
    assert.doesNotMatch(wsThird7d.textContent, /↻/, 'Null resetsAt must not render reset countdown')

    // 1c. On the SAME mounted AgyAgentPanel instance, switch model via live `claude:status`
    //     and confirm the mounted DOM updates from Gemini Models to Claude and GPT models.
    await act(async () => {
      const delivered = emitTauriEvent('claude:status', {
        sessionId: agyTerminal.id,
        meta: {
          model: 'claude-opus-5-5',
          totalCost: 0,
          inputTokens: 0,
          outputTokens: 0,
          durationMs: 0,
          numTurns: 0,
          contextWindow: 1_000_000,
          isStreaming: false,
        },
      })
      assert.ok(delivered > 0, 'claude:status broadcast must hit registered AgyAgentPanel listener')
    })

    const thirdPartyItems = getAgyStatuslineItems()
    const third5h = thirdPartyItems.find(el => el.textContent === '5h:15%')
    assert.ok(third5h, 'SAME mounted AgyAgentPanel must switch in place to 5h:15%')
    assert.equal(third5h.style.color, '#e05252')
    assert.equal(third5h.getAttribute('title'), 'Claude and GPT models · 5h remaining: 15%')

    const third7d = thirdPartyItems.find(el => el.textContent === '7d:100%')
    assert.ok(third7d, 'SAME mounted AgyAgentPanel must switch in place to 7d:100%')
    assert.equal(third7d.style.color, '#89ca78')
    assert.equal(third7d.getAttribute('title'), 'Claude and GPT models · 7d remaining: 100%')

    assert.equal(
      thirdPartyItems.some(el => (el.getAttribute('title') ?? '').includes('Gemini Models')),
      false,
      'SAME mounted AgyAgentPanel should no longer show Gemini Models after switching to claude-opus-5-5',
    )
    const thirdResets = thirdPartyItems.filter(el => el.textContent.startsWith('↻'))
    assert.equal(thirdResets.length, 1, 'Mounted AgyAgentPanel must render only 1 reset countdown when 7d resetsAt is null')
    assert.match(thirdResets[0].getAttribute('title') ?? '', /Claude and GPT models · 5h reset:/)

    // 1d. On the SAME mounted instances, broadcast a stale `agent:usage` update and
    //     verify BOTH mounted DOMs update with stale indicators.
    await act(async () => {
      emitTauriEvent('agent:usage', {
        payload: {
          ...dualGroupBroadcast,
          stale: { reason: 'rate_limited', retryAt: Date.now() + 120_000 },
        },
      })
    })

    const stale5h = getAgyStatuslineItems().find(el => el.textContent === '5h:15%')
    assert.ok(stale5h, 'Stale update must keep last known 5h:15% badge visible')
    assert.equal(
      stale5h.getAttribute('title'),
      'Claude and GPT models · 5h remaining: 15% (Usage paused (rate limited))',
      'Mounted AgyAgentPanel tooltip must reflect stale reason when degraded',
    )

    const staleRow = getAccountMenu().querySelector('.workspace-account-menu-usage-row.workspace-account-menu-usage-stale')
    assert.ok(staleRow, 'Mounted WorkspaceView must render stale row when degraded')
    assert.match(staleRow.textContent, /⏸ Usage paused \(rate limited\)/)
    assert.match(staleRow.textContent, /↻ in /)

    // 1e. On the SAME mounted instances, broadcast an empty/unavailable agy snapshot
    //     and confirm both DOMs degrade cleanly without affecting Claude/Codex.
    await act(async () => {
      emitTauriEvent('agent:usage', {
        payload: {
          provider: 'agy',
          fiveHour: null,
          sevenDay: null,
          groups: null,
          fetchedAt: Date.now() + 1000,
          stale: null,
        },
      })
    })

    const clearedPanelItems = getAgyStatuslineItems()
    assert.equal(clearedPanelItems.some(el => /^(5h|7d):\d+%$/.test(el.textContent)), false)
    assert.equal(getAccountMenu().querySelectorAll('.workspace-account-menu-usage-pct').length, 0)
    assert.equal(getAccountMenu().querySelectorAll('.workspace-account-menu-usage-stale').length, 0)
    assert.equal(getHostUsageSnapshot('claude'), null)
    assert.equal(getHostUsageSnapshot('codex'), null)
  } finally {
    await act(async () => {
      agyRoot.unmount()
      wsRoot.unmount()
    })
    miniDocument.body.removeChild(agyContainer)
    miniDocument.body.removeChild(wsContainer)
    clearAllMockTimers()
  }

  // -------------------------------------------------------------------------
  // 2. Cache provider isolation & subscriber notification unit tests
  // -------------------------------------------------------------------------
  let notifications = 0
  const unsubscribe = subscribeHostUsage(() => {
    notifications++
  })

  const claudePayload = {
    provider: 'claude',
    fiveHour: { utilization: 0.25, resetsAt: '2026-12-31T08:00:00Z' },
    sevenDay: { utilization: 0.1, resetsAt: '2027-01-05T00:00:00Z' },
    planType: null,
    accountEmail: 'claude@example.com',
    fetchedAt: 1798700000000,
    stale: null,
  }
  assert.equal(ingestHostUsage(claudePayload), true)
  assert.equal(notifications, 1)
  const claudeBefore = getHostUsageSnapshot('claude')
  assert.ok(claudeBefore)
  assert.equal(claudeBefore.provider, 'claude')
  assert.equal(claudeBefore.fiveHour?.utilization, 0.25)
  assert.equal(claudeBefore.fiveHour?.remaining, undefined)

  const agyPayload = {
    provider: 'agy',
    fiveHour: { utilization: 0.1115184, remaining: 0.8884816, resetsAt: '2026-12-31T07:38:35Z' },
    sevenDay: { utilization: 0.2051182, remaining: 0.7948818, resetsAt: '2026-12-31T13:52:00Z' },
    groups: {
      gemini: {
        name: 'Gemini Models',
        fiveHour: { utilization: 0.1115184, remaining: 0.8884816, resetsAt: '2026-12-31T07:38:35Z' },
        sevenDay: { utilization: 0.2051182, remaining: 0.7948818, resetsAt: '2026-12-31T13:52:00Z' },
      },
      thirdParty: {
        name: 'Claude and GPT models',
        fiveHour: { utilization: 0.0, remaining: 1.0, resetsAt: null },
        sevenDay: { utilization: 0.55, remaining: 0.45, resetsAt: '2027-01-02T12:00:00Z' },
      },
    },
    planType: null,
    accountEmail: null,
    fetchedAt: 1798700000000,
    stale: null,
  }
  assert.equal(ingestHostUsage(agyPayload), true)
  assert.equal(notifications, 2)

  const agySnap = getHostUsageSnapshot('agy')
  assert.ok(agySnap)
  assert.equal(agySnap.provider, 'agy')
  assert.equal(agySnap.fiveHour?.remaining, 0.8884816)
  assert.equal(agySnap.fiveHour?.resetsAt, Date.parse('2026-12-31T07:38:35Z'))
  assert.equal(agySnap.groups?.gemini?.name, 'Gemini Models')
  assert.equal(agySnap.groups?.thirdParty?.name, 'Claude and GPT models')
  assert.equal(agySnap.groups?.thirdParty?.fiveHour?.remaining, 1)
  assert.equal(agySnap.groups?.thirdParty?.fiveHour?.resetsAt, null)

  // Claude and Codex snapshots must remain completely untouched
  assert.equal(getHostUsageSnapshot('claude'), claudeBefore)
  assert.equal(getHostUsageSnapshot('claude')?.fiveHour?.utilization, 0.25)
  assert.equal(getHostUsageSnapshot('codex'), null)

  // Unknown string providers must be ignored without polluting claude
  assert.equal(
    ingestHostUsage({
      provider: 'unknown-provider',
      fiveHour: { utilization: 0.99, resetsAt: '2026-12-31T09:00:00Z' },
    }),
    false,
  )
  assert.equal(notifications, 2)
  assert.equal(getHostUsageSnapshot('claude'), claudeBefore)

  // Legacy absent provider keeps backward compatibility with claude
  assert.equal(
    ingestHostUsage({
      fiveHour: { utilization: 0.35, resetsAt: '2026-12-31T10:00:00Z' },
    }),
    true,
  )
  assert.equal(getHostUsageSnapshot('claude')?.fiveHour?.utilization, 0.35)
  assert.equal(getHostUsageSnapshot('agy')?.fiveHour?.remaining, 0.8884816)
  assert.equal(notifications, 3)

  // Window normalization derives missing utilization/remaining when appropriate
  assert.equal(
    ingestHostUsage({
      provider: 'agy',
      fiveHour: { utilization: null, remaining: 0.72, resetsAt: null },
      sevenDay: { utilization: 0.4, resetsAt: null },
      fetchedAt: 1798700001000,
    }),
    true,
  )
  const derivedSnap = getHostUsageSnapshot('agy')
  assert.ok(derivedSnap?.fiveHour?.utilization !== null && derivedSnap?.fiveHour?.utilization !== undefined)
  assert.ok(Math.abs(derivedSnap.fiveHour.utilization - 0.28) < 1e-9)
  assert.ok(derivedSnap?.sevenDay?.remaining !== null && derivedSnap?.sevenDay?.remaining !== undefined)
  assert.ok(Math.abs(derivedSnap.sevenDay.remaining - 0.6) < 1e-9)

  // Restore dual-group snapshot for helper tests
  ingestHostUsage(agyPayload)
  const activeAgy = getHostUsageSnapshot('agy')
  assert.ok(activeAgy)
  unsubscribe()

  // -------------------------------------------------------------------------
  // 3. Model -> Quota Group mapping across AGY_MODELS + unknowns
  // -------------------------------------------------------------------------
  assert.equal(agyQuotaGroupForModel('gemini-4-neon'), 'gemini')
  assert.equal(agyQuotaGroupForModel('gemini-pro-orchestrator-neon'), 'gemini')
  assert.equal(agyQuotaGroupForModel('claude-opus-5-5'), 'thirdParty')
  assert.equal(agyQuotaGroupForModel('claude-sonnet-5-5'), 'thirdParty')
  assert.equal(agyQuotaGroupForModel('gpt-oss-120b-medium'), 'thirdParty')
  assert.equal(agyQuotaGroupForModel(''), 'gemini')
  assert.equal(agyQuotaGroupForModel(null), 'gemini')
  assert.equal(agyQuotaGroupForModel(undefined), 'gemini')
  assert.equal(agyQuotaGroupForModel('some-unknown-model'), 'gemini')

  for (const model of AGY_MODELS) {
    const expected = /^(claude-|gpt-)/i.test(model.value) ? 'thirdParty' : 'gemini'
    assert.equal(
      agyQuotaGroupForModel(model.value),
      expected,
      `unexpected group for ${model.value}`,
    )
  }

  // -------------------------------------------------------------------------
  // 4. resolveAgyUsageGroup switching + graceful fallback
  // -------------------------------------------------------------------------
  const geminiGroup = resolveAgyUsageGroup(activeAgy, 'gemini-4-neon')
  assert.ok(geminiGroup)
  assert.equal(geminiGroup.groupKey, 'gemini')
  assert.equal(geminiGroup.groupName, 'Gemini Models')
  assert.equal(geminiGroup.fiveHour?.remaining, 0.8884816)

  const thirdPartyGroup = resolveAgyUsageGroup(activeAgy, 'claude-opus-5-5')
  assert.ok(thirdPartyGroup)
  assert.equal(thirdPartyGroup.groupKey, 'thirdParty')
  assert.equal(thirdPartyGroup.groupName, 'Claude and GPT models')
  assert.equal(thirdPartyGroup.fiveHour?.remaining, 1)

  const onlyGeminiSnap = {
    ...activeAgy,
    groups: { gemini: activeAgy.groups!.gemini },
  }
  const fallbackToOther = resolveAgyUsageGroup(onlyGeminiSnap, 'gpt-oss-120b-medium')
  assert.ok(fallbackToOther)
  assert.equal(fallbackToOther.groupKey, 'gemini')
  assert.equal(fallbackToOther.groupName, 'Gemini Models')

  const topLevelOnlySnap = {
    ...activeAgy,
    groups: null,
  }
  const fallbackToTop = resolveAgyUsageGroup(topLevelOnlySnap, 'claude-sonnet-5-5')
  assert.ok(fallbackToTop)
  assert.equal(fallbackToTop.groupKey, 'thirdParty')
  assert.equal(fallbackToTop.fiveHour?.remaining, 0.8884816)
  assert.equal(resolveAgyUsageGroup(null, 'gemini-4-neon'), null)

  // -------------------------------------------------------------------------
  // 5. Remaining fraction, rounded %, clamping, and unrounded threshold colors
  // -------------------------------------------------------------------------
  assert.equal(agyRemainingFraction({ utilization: 0.796, remaining: 0.204, resetsAt: null }), 0.204)
  assert.equal(agyRemainingFraction({ utilization: 0.496, remaining: 0.504, resetsAt: null }), 0.504)
  assert.ok(Math.abs((agyRemainingFraction({ utilization: 0.796, resetsAt: null }) ?? 0) - 0.204) < 1e-9)
  assert.equal(agyRemainingFraction({ utilization: null, remaining: 1.4, resetsAt: null }), 1)
  assert.equal(agyRemainingFraction({ utilization: null, remaining: -0.2, resetsAt: null }), 0)
  assert.equal(agyRemainingFraction({ utilization: null, remaining: null, resetsAt: null }), null)
  assert.equal(agyRemainingFraction(null), null)

  assert.equal(agyRemainingPercent({ utilization: 0.1115184, remaining: 0.8884816, resetsAt: null }), 89)
  assert.equal(agyRemainingPercent({ utilization: 0.2051182, remaining: 0.7948818, resetsAt: null }), 79)
  assert.equal(agyRemainingPercent({ utilization: 0.796, remaining: 0.204, resetsAt: null }), 20)
  assert.equal(agyRemainingPercent({ utilization: 0.496, remaining: 0.504, resetsAt: null }), 50)
  assert.equal(agyRemainingPercent({ utilization: 0.25, resetsAt: null }), 75)
  assert.equal(agyRemainingPercent({ utilization: 1, remaining: 0, resetsAt: null }), 0)
  assert.equal(agyRemainingPercent({ utilization: 0, remaining: 1, resetsAt: null }), 100)
  assert.equal(agyRemainingPercent({ utilization: null, remaining: 1.4, resetsAt: null }), 100)
  assert.equal(agyRemainingPercent({ utilization: null, remaining: -0.2, resetsAt: null }), 0)
  assert.equal(agyRemainingPercent({ utilization: null, remaining: null, resetsAt: null }), null)
  assert.equal(agyRemainingPercent(null), null)

  // Color thresholds on unrounded float percentages
  assert.equal(agyRemainingColor(0), '#e05252')
  assert.equal(agyRemainingColor(19.6), '#e05252')
  assert.equal(agyRemainingColor(20), '#e05252')
  assert.equal(agyRemainingColor(20.4), '#e6a700')
  assert.equal(agyRemainingColor(21), '#e6a700')
  assert.equal(agyRemainingColor(49.6), '#e6a700')
  assert.equal(agyRemainingColor(50), '#e6a700')
  assert.equal(agyRemainingColor(50.4), '#89ca78')
  assert.equal(agyRemainingColor(51), '#89ca78')
  assert.equal(agyRemainingColor(100), '#89ca78')

  // Badge formatting uses rounded display text AND unrounded color threshold
  assert.deepEqual(
    formatAgyUsageBadge('5h', { utilization: 0.796, remaining: 0.204, resetsAt: null }, 'Gemini Models'),
    {
      text: '5h:20%',
      color: '#e6a700',
      title: 'Gemini Models · 5h remaining: 20%',
      remainingPct: 20,
    },
  )
  assert.deepEqual(
    formatAgyUsageBadge('7d', { utilization: 0.496, remaining: 0.504, resetsAt: null }, 'Gemini Models'),
    {
      text: '7d:50%',
      color: '#89ca78',
      title: 'Gemini Models · 7d remaining: 50%',
      remainingPct: 50,
    },
  )
  assert.deepEqual(
    formatAgyUsageBadge('5h', { utilization: 0.8, remaining: 0.2, resetsAt: null }, 'Gemini Models'),
    {
      text: '5h:20%',
      color: '#e05252',
      title: 'Gemini Models · 5h remaining: 20%',
      remainingPct: 20,
    },
  )
  assert.deepEqual(
    formatAgyUsageBadge('7d', { utilization: 0.5, remaining: 0.5, resetsAt: null }, 'Gemini Models'),
    {
      text: '7d:50%',
      color: '#e6a700',
      title: 'Gemini Models · 7d remaining: 50%',
      remainingPct: 50,
    },
  )
  assert.equal(formatAgyUsageBadge('5h', null, 'Gemini Models'), null)

  // Reset countdown formatting
  const baseNow = 1_700_000_000_000
  assert.equal(formatAgyResetRemaining(baseNow, baseNow), 'now')
  assert.equal(formatAgyResetRemaining(baseNow - 5_000, baseNow), 'now')
  assert.equal(formatAgyResetRemaining(baseNow + 45 * 60_000, baseNow), '45m')
  assert.equal(formatAgyResetRemaining(baseNow + (1 * 60 + 11) * 60_000, baseNow), '1h11m')
  assert.equal(formatAgyResetRemaining(baseNow + (7 * 60 + 24) * 60_000, baseNow), '7h24m')
  assert.equal(formatAgyResetRemaining(baseNow + (2 * 24 + 3) * 3_600_000, baseNow), '2d3h')

  console.log('Agy usage helpers & live mounted React components: passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exit(1)
})
