import { host, isTauri } from './host-api'

export type DevTestOp =
  | 'health'
  | 'status'
  | 'query'
  | 'click'
  | 'set-value'
  | 'get-value'

export interface DevTestRequest {
  id: string
  window?: string
  op: DevTestOp | string
  args?: Record<string, unknown>
}

export interface BridgeElement {
  readonly tagName: string
  textContent: string | null
  value?: string
  selected?: boolean
  disabled?: boolean
  hidden?: boolean
  style?: { display?: string; visibility?: string }
  parentElement?: BridgeElement | null
  getAttribute(name: string): string | null
  click?: () => void
  dispatchEvent(event: Event): boolean
}

export interface BridgeWindowView {
  Event?: typeof Event
  MouseEvent?: typeof MouseEvent
  HTMLInputElement?: typeof HTMLInputElement
  HTMLTextAreaElement?: typeof HTMLTextAreaElement
  HTMLSelectElement?: typeof HTMLSelectElement
  getComputedStyle?: (el: Element) => { display?: string; visibility?: string }
}

export interface BridgeDocument {
  body?: BridgeElement | null
  defaultView?: BridgeWindowView | null
  hasFocus?: () => boolean
  querySelector(selector: string): BridgeElement | null
  querySelectorAll(selector: string): ArrayLike<BridgeElement>
}

export interface ResolvedTarget {
  element?: BridgeElement | null
  elements?: BridgeElement[]
  sensitive?: boolean
  click?: (element: BridgeElement | null) => void | Promise<void>
  setValue?: (element: BridgeElement | null, value: string) => void | Promise<void>
  getValue?: (element: BridgeElement | null) => unknown | Promise<unknown>
}

export type TargetResolver = (
  target: string,
  doc: BridgeDocument,
) => ResolvedTarget | null | undefined

export type PanelStateProvider = (doc: BridgeDocument) => unknown | Promise<unknown>

export type BridgeReportFn = (
  id: string,
  ok: boolean,
  payload: Record<string, unknown>,
) => void | Promise<void>

export type BridgeLogFn = (...args: unknown[]) => void

export interface DevTestBridgeOptions {
  doc: BridgeDocument
  resolveTarget?: TargetResolver
  getPanelState?: PanelStateProvider
  getWindowLabel?: () => string | Promise<string>
  report: BridgeReportFn
  log?: BridgeLogFn
}

export interface DevTestBridge {
  handleRequest(request: DevTestRequest): Promise<void>
}

export interface QueryItem {
  testId: string | null
  role: string | null
  text: string
  enabled: boolean
  visible: boolean
}

export const BRIDGE_READY_ID = '__bridge_ready__'

const registeredResolvers: TargetResolver[] = []
const registeredPanelStateProviders: PanelStateProvider[] = []

export function registerTargetResolver(resolver: TargetResolver): () => void {
  registeredResolvers.push(resolver)
  return () => {
    const idx = registeredResolvers.indexOf(resolver)
    if (idx >= 0) registeredResolvers.splice(idx, 1)
  }
}

export function clearTargetResolvers(): void {
  registeredResolvers.length = 0
}

export function registerPanelStateProvider(provider: PanelStateProvider): () => void {
  registeredPanelStateProviders.push(provider)
  return () => {
    const idx = registeredPanelStateProviders.indexOf(provider)
    if (idx >= 0) registeredPanelStateProviders.splice(idx, 1)
  }
}

export function clearPanelStateProviders(): void {
  registeredPanelStateProviders.length = 0
}

function resolveWithRegistry(
  target: string,
  doc: BridgeDocument,
  localResolver?: TargetResolver,
): ResolvedTarget | null {
  if (localResolver) {
    const localHit = localResolver(target, doc)
    if (localHit) return localHit
  }
  for (let i = registeredResolvers.length - 1; i >= 0; i -= 1) {
    const hit = registeredResolvers[i](target, doc)
    if (hit) return hit
  }
  return null
}

function isElementSensitive(el: BridgeElement, targetSensitive?: boolean): boolean {
  if (targetSensitive === true) return true
  if (el.getAttribute('data-sensitive') === 'true') return true
  if (el.getAttribute('type')?.toLowerCase() === 'password') return true
  return false
}

function isElementEnabled(el: BridgeElement): boolean {
  if (el.disabled === true) return false
  if (el.getAttribute('disabled') !== null) return false
  if (el.getAttribute('aria-disabled') === 'true') return false
  return true
}

function isElementVisible(el: BridgeElement, doc: BridgeDocument): boolean {
  const getComputed = doc.defaultView?.getComputedStyle
  const visited = new Set<BridgeElement>()
  let cur: BridgeElement | null | undefined = el

  while (cur && !visited.has(cur)) {
    visited.add(cur)
    if (
      cur.hidden === true ||
      cur.getAttribute('hidden') !== null ||
      cur.getAttribute('aria-hidden') === 'true'
    ) {
      return false
    }
    if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden') {
      return false
    }
    if (typeof getComputed === 'function') {
      try {
        const computed = getComputed(cur as unknown as Element)
        if (computed?.display === 'none' || computed?.visibility === 'hidden') {
          return false
        }
      } catch {
        // Non-standard element in test stub; fall back to inline style checks above.
      }
    }
    const classTokens = (cur.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean)
    if (classTokens.includes('terminal-wrapper') && classTokens.includes('hidden')) {
      return false
    }
    if (classTokens.includes('workspace-container') && !classTokens.includes('active')) {
      return false
    }
    cur = cur.parentElement
  }

  return true
}

function serializeQueryItem(
  el: BridgeElement,
  doc: BridgeDocument,
  sensitive?: boolean,
): QueryItem {
  const redacted = isElementSensitive(el, sensitive)
  return {
    testId: el.getAttribute('data-testid'),
    role: el.getAttribute('role'),
    text: redacted ? '***' : (el.textContent ?? '').trim(),
    enabled: isElementEnabled(el),
    visible: isElementVisible(el, doc),
  }
}

function getNativeValueSetter(
  el: BridgeElement,
  doc: BridgeDocument,
): ((value: string) => void) | null {
  const tag = el.tagName?.toUpperCase()
  const view = doc.defaultView
  const TextAreaCtor =
    view?.HTMLTextAreaElement ??
    (globalThis as unknown as { HTMLTextAreaElement?: typeof HTMLTextAreaElement }).HTMLTextAreaElement
  const InputCtor =
    view?.HTMLInputElement ??
    (globalThis as unknown as { HTMLInputElement?: typeof HTMLInputElement }).HTMLInputElement

  if (tag === 'TEXTAREA' && TextAreaCtor?.prototype) {
    const desc = Object.getOwnPropertyDescriptor(TextAreaCtor.prototype, 'value')
    if (typeof desc?.set === 'function') return desc.set
  }
  if (tag === 'INPUT' && InputCtor?.prototype) {
    const desc = Object.getOwnPropertyDescriptor(InputCtor.prototype, 'value')
    if (typeof desc?.set === 'function') return desc.set
  }
  return null
}

function setElementValueWithEvents(
  el: BridgeElement,
  value: string,
  doc: BridgeDocument,
): void {
  const nativeSetter = getNativeValueSetter(el, doc)
  if (nativeSetter) {
    nativeSetter.call(el, value)
  } else {
    el.value = value
  }

  const EventCtor = doc.defaultView?.Event ?? globalThis.Event
  if (typeof EventCtor === 'function') {
    el.dispatchEvent(new EventCtor('input', { bubbles: true, cancelable: true }))
    el.dispatchEvent(new EventCtor('change', { bubbles: true, cancelable: true }))
  }
}

function findClosestSelect(el: BridgeElement): BridgeElement | null {
  let cur: BridgeElement | null | undefined = el.parentElement
  while (cur) {
    if (cur.tagName?.toUpperCase() === 'SELECT') {
      return cur
    }
    cur = cur.parentElement
  }
  return null
}

function selectOptionElement(
  option: BridgeElement,
  selectEl: BridgeElement,
  doc: BridgeDocument,
): void {
  const optionValue =
    typeof option.value === 'string'
      ? option.value
      : (option.getAttribute('value') ?? option.textContent ?? '')

  const SelectCtor =
    doc.defaultView?.HTMLSelectElement ??
    (globalThis as unknown as { HTMLSelectElement?: typeof HTMLSelectElement }).HTMLSelectElement
  const desc = SelectCtor?.prototype
    ? Object.getOwnPropertyDescriptor(SelectCtor.prototype, 'value')
    : undefined
  if (typeof desc?.set === 'function') {
    desc.set.call(selectEl, optionValue)
  } else {
    selectEl.value = optionValue
  }
  option.selected = true

  const EventCtor = doc.defaultView?.Event ?? globalThis.Event
  if (typeof EventCtor === 'function') {
    selectEl.dispatchEvent(new EventCtor('input', { bubbles: true, cancelable: true }))
    selectEl.dispatchEvent(new EventCtor('change', { bubbles: true, cancelable: true }))
  }
}

function sanitizeErrorMessage(
  err: unknown,
  isSensitive: boolean,
  secrets: string[],
): string {
  if (isSensitive) return 'handler_error'
  let message = err instanceof Error ? err.message : String(err)
  for (const secret of secrets) {
    if (secret.length > 0 && message.includes(secret)) {
      message = message.split(secret).join('***')
    }
  }
  return message || 'handler_error'
}

export function createDevTestBridge(options: DevTestBridgeOptions): DevTestBridge {
  const { doc, resolveTarget, getPanelState, getWindowLabel, report } = options
  const log: BridgeLogFn = options.log ?? (() => {})

  const safeReport = async (
    id: string,
    ok: boolean,
    payload: Record<string, unknown>,
  ): Promise<void> => {
    try {
      await report(id, ok, payload)
    } catch {
      log(`[dev-test-bridge] report failed id=${id}`)
    }
  }

  const resolvePanel = async (): Promise<unknown> => {
    if (getPanelState) return getPanelState(doc)
    for (let i = registeredPanelStateProviders.length - 1; i >= 0; i -= 1) {
      const state = await registeredPanelStateProviders[i](doc)
      if (state !== undefined) return state
    }
    const panelTarget = resolveWithRegistry('panel_state', doc, resolveTarget)
    if (panelTarget?.getValue) {
      return panelTarget.getValue(panelTarget.element ?? null)
    }
    return { activePanel: null }
  }

  return {
    async handleRequest(request: DevTestRequest): Promise<void> {
      if (typeof request?.window === 'string' && request.window.length > 0 && getWindowLabel) {
        const myLabel = await getWindowLabel()
        if (myLabel && request.window !== myLabel) {
          return
        }
      }
      const id = typeof request?.id === 'string' ? request.id : ''
      const op = typeof request?.op === 'string' ? request.op : ''
      const args = (request?.args && typeof request.args === 'object' ? request.args : {}) as Record<
        string,
        unknown
      >
      const targetName = typeof args.target === 'string' ? args.target : ''
      const secretCandidates: string[] = []
      if (typeof args.value === 'string' && args.value.length > 0) {
        secretCandidates.push(args.value)
      }
      let targetIsSensitive = false

      log(`[dev-test-bridge] handle id=${id} op=${op}${targetName ? ` target=${targetName}` : ''}`)

      try {
        switch (op) {
          case 'health': {
            await safeReport(id, true, {
              ok: true,
              version: '1',
              featureGate: true,
              bridgeReady: true,
            })
            return
          }

          case 'status': {
            const label = getWindowLabel ? await getWindowLabel() : 'main'
            const focused = typeof doc.hasFocus === 'function' ? Boolean(doc.hasFocus()) : false
            const panel = await resolvePanel()
            await safeReport(id, true, {
              windows: [{ label, focused }],
              panel,
            })
            return
          }

          case 'query': {
            const selector = typeof args.selector === 'string' ? args.selector.trim() : ''
            if (selector) {
              const matched = Array.from(doc.querySelectorAll(selector))
              const items = matched.map((el) => serializeQueryItem(el, doc))
              await safeReport(id, true, {
                found: items.length > 0,
                count: items.length,
                items,
              })
              return
            }
            if (targetName) {
              const resolved = resolveWithRegistry(targetName, doc, resolveTarget)
              if (!resolved) {
                await safeReport(id, false, { ok: false, error: 'unknown_target' })
                return
              }
              targetIsSensitive = resolved.sensitive === true
              const matched = resolved.elements
                ? resolved.elements
                : resolved.element
                  ? [resolved.element]
                  : []
              const items = matched.map((el) => serializeQueryItem(el, doc, resolved.sensitive))
              await safeReport(id, true, {
                found: items.length > 0,
                count: items.length,
                items,
              })
              return
            }
            await safeReport(id, false, { ok: false, error: 'invalid_args' })
            return
          }

          case 'click': {
            const selector = typeof args.selector === 'string' ? args.selector.trim() : ''
            const trimmedTarget = targetName.trim()
            if (!trimmedTarget && !selector) {
              await safeReport(id, false, {
                ok: false,
                error: 'bad_request',
                message: 'missing target or selector',
              })
              return
            }

            let hasText = false
            let textFilter = ''
            if (args.text !== undefined) {
              if (typeof args.text !== 'string' || args.text.length === 0) {
                await safeReport(id, false, {
                  ok: false,
                  error: 'bad_request',
                  message: 'invalid text argument',
                })
                return
              }
              hasText = true
              textFilter = args.text
            }

            let nthIndex: number | undefined
            if (args.nth !== undefined) {
              if (typeof args.nth !== 'number' || !Number.isInteger(args.nth) || args.nth < 0) {
                await safeReport(id, false, {
                  ok: false,
                  error: 'bad_request',
                  message: 'invalid nth argument',
                })
                return
              }
              nthIndex = args.nth
            }

            let rawCandidates: BridgeElement[] = []
            if (trimmedTarget) {
              const resolved = resolveWithRegistry(trimmedTarget, doc, resolveTarget)
              if (!resolved) {
                await safeReport(id, false, { ok: false, error: 'unknown_target' })
                return
              }
              targetIsSensitive = resolved.sensitive === true
              if (resolved.click && !hasText && nthIndex === undefined) {
                try {
                  await resolved.click(resolved.element ?? null)
                  await safeReport(id, true, { ok: true })
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err)
                  if (msg.startsWith('ambiguous_target')) {
                    await safeReport(id, false, { ok: false, error: 'ambiguous', message: msg })
                  } else {
                    throw err
                  }
                }
                return
              }
              rawCandidates = resolved.elements
                ? resolved.elements
                : resolved.element
                  ? [resolved.element]
                  : []
            } else {
              rawCandidates = Array.from(doc.querySelectorAll(selector))
            }

            let candidates = rawCandidates.filter((el) => isElementVisible(el, doc))
            if (hasText) {
              candidates = candidates.filter((el) => (el.textContent ?? '').includes(textFilter))
            }

            if (candidates.length === 0) {
              await safeReport(id, false, {
                ok: false,
                error: 'not_found',
                message: 'no matching visible element found',
              })
              return
            }

            let chosen: BridgeElement
            if (nthIndex !== undefined) {
              if (nthIndex < 0 || nthIndex >= candidates.length) {
                await safeReport(id, false, {
                  ok: false,
                  error: 'not_found',
                  message: `nth index ${nthIndex} out of range (${candidates.length} candidates)`,
                })
                return
              }
              chosen = candidates[nthIndex]
            } else if (candidates.length > 1) {
              await safeReport(id, false, {
                ok: false,
                error: 'ambiguous',
                message: `multiple (${candidates.length}) matching visible elements found`,
              })
              return
            } else {
              chosen = candidates[0]
            }

            if (chosen.tagName?.toUpperCase() === 'OPTION') {
              const selectEl = findClosestSelect(chosen)
              if (selectEl) {
                selectOptionElement(chosen, selectEl, doc)
                await safeReport(id, true, { ok: true })
                return
              }
            }

            if (typeof chosen.click === 'function') {
              chosen.click()
            } else {
              const EventCtor = doc.defaultView?.MouseEvent ?? doc.defaultView?.Event ?? globalThis.Event
              if (typeof EventCtor === 'function') {
                chosen.dispatchEvent(new EventCtor('click', { bubbles: true, cancelable: true }))
              }
            }
            await safeReport(id, true, { ok: true })
            return
          }

          case 'set-value': {
            if (!targetName || typeof args.value !== 'string') {
              await safeReport(id, false, { ok: false, error: 'invalid_args' })
              return
            }
            const resolved = resolveWithRegistry(targetName, doc, resolveTarget)
            if (!resolved) {
              await safeReport(id, false, { ok: false, error: 'unknown_target' })
              return
            }
            targetIsSensitive = resolved.sensitive === true

            if (resolved.setValue) {
              await resolved.setValue(resolved.element ?? null, args.value)
              await safeReport(id, true, { ok: true })
              return
            }
            const el = resolved.element ?? resolved.elements?.[0] ?? null
            if (!el) {
              await safeReport(id, false, { ok: false, error: 'element_not_found' })
              return
            }
            setElementValueWithEvents(el, args.value, doc)
            await safeReport(id, true, { ok: true })
            return
          }

          case 'get-value': {
            if (!targetName) {
              await safeReport(id, false, { ok: false, error: 'invalid_args' })
              return
            }
            const resolved = resolveWithRegistry(targetName, doc, resolveTarget)
            if (!resolved) {
              await safeReport(id, false, { ok: false, error: 'unknown_target' })
              return
            }
            targetIsSensitive = resolved.sensitive === true

            const el = resolved.element ?? resolved.elements?.[0] ?? null
            if (!el && !resolved.getValue) {
              await safeReport(id, false, { ok: false, error: 'element_not_found' })
              return
            }
            if (resolved.sensitive === true || (el && isElementSensitive(el, resolved.sensitive))) {
              await safeReport(id, true, { redacted: true, value: '***' })
              return
            }
            const rawVal = resolved.getValue
              ? await resolved.getValue(el)
              : el?.value !== undefined
                ? el.value
                : (el?.textContent ?? '')
            await safeReport(id, true, {
              redacted: false,
              value: typeof rawVal === 'string' ? rawVal : String(rawVal ?? ''),
            })
            return
          }

          default: {
            await safeReport(id, false, { ok: false, error: 'unknown_op' })
            return
          }
        }
      } catch (err) {
        const safeError = sanitizeErrorMessage(err, targetIsSensitive, secretCandidates)
        log(
          `[dev-test-bridge] error id=${id} op=${op}${targetName ? ` target=${targetName}` : ''} error=${safeError}`,
        )
        await safeReport(id, false, { ok: false, error: safeError })
      }
    },
  }
}

export interface DevTestBridgeRuntimeDeps {
  doc: BridgeDocument
  loadTargets: () => Promise<unknown>
  invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>
  listen: (
    event: string,
    handler: (event: { payload: DevTestRequest }) => void,
  ) => Promise<unknown>
  getWindowLabel?: () => string | Promise<string>
  log?: BridgeLogFn
}

export async function initializeDevTestBridgeRuntime(
  deps: DevTestBridgeRuntimeDeps,
): Promise<DevTestBridge> {
  // Load target registry before wiring listener or signaling ready so any
  // module load failure aborts initialization and never emits ready.
  await deps.loadTargets()

  const bridge = createDevTestBridge({
    doc: deps.doc,
    getWindowLabel: deps.getWindowLabel,
    report: async (id, ok, payload) => {
      await deps.invoke('dev_test_channel_report', { id, ok, payload })
    },
    log: deps.log,
  })

  await deps.listen('bat:dev-test-request', (event) => {
    void bridge.handleRequest(event.payload)
  })

  await deps.invoke('dev_test_channel_report', {
    id: BRIDGE_READY_ID,
    ok: true,
    payload: { ready: true },
  })

  return bridge
}

let bridgeInitPromise: Promise<void> | null = null
let bridgeReady = false

export async function initDevTestBridge(): Promise<void> {
  if (!isTauri()) return

  const sendReady = async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('dev_test_channel_report', {
      id: BRIDGE_READY_ID,
      ok: true,
      payload: { ready: true },
    })
  }

  if (bridgeReady) {
    await sendReady().catch(() => {})
    return
  }

  if (bridgeInitPromise) {
    await bridgeInitPromise
    return
  }

  bridgeInitPromise = (async () => {
    const dlog: BridgeLogFn = (...args) => {
      try {
        void host.debug.log(...args)
      } catch {
        // Best-effort logging only.
      }
    }

    const [{ invoke }, { getCurrentWebviewWindow }] = await Promise.all([
      import('@tauri-apps/api/core'),
      import('@tauri-apps/api/webviewWindow'),
    ])
    const currentWin = getCurrentWebviewWindow()

    await initializeDevTestBridgeRuntime({
      doc: document as unknown as BridgeDocument,
      loadTargets: async () => {
        await import('./dev-test-targets')
      },
      invoke: (cmd, args) => invoke(cmd, args),
      listen: (event, handler) => currentWin.listen<DevTestRequest>(event, handler),
      getWindowLabel: () => Promise.resolve(currentWin.label),
      log: dlog,
    })

    bridgeReady = true
    dlog('[dev-test-bridge] initialized and ready')
  })().catch((err) => {
    bridgeInitPromise = null
    const msg = err instanceof Error ? err.message : String(err)
    try {
      void host.debug.log(`[dev-test-bridge] init failed: ${msg}`)
    } catch {
      // Best-effort logging only.
    }
    throw err
  })

  await bridgeInitPromise
}
