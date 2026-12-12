// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CdpManager, type DebuggerLike } from '../src/background/cdp/manager.ts'
import { resolveFrameContext, resolveMarkedNode } from '../src/background/cdp/frame-targets.ts'
import type { TabFrame } from '../src/background/frames.ts'

type SentCommand = { method: string; params?: Record<string, unknown>; sessionId?: string; tabId: number }
type Responder = (method: string, params: Record<string, unknown> | undefined, sessionId?: string) => unknown

function fakeDebugger(respond?: Responder): {
  adapter: DebuggerLike
  sent: SentCommand[]
  emit: (source: { tabId: number; sessionId?: string }, method: string, params?: unknown) => void
} {
  let listener: ((source: { tabId: number; sessionId?: string }, method: string, params: unknown) => void) | null = null
  const sent: SentCommand[] = []
  const adapter: DebuggerLike = {
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (target, method, params) => {
      sent.push({ method, params, sessionId: target.sessionId, tabId: target.tabId })
      return respond?.(method, params, target.sessionId) ?? {}
    },
    addEventListener: (handler) => { listener = handler },
    removeEventListener: () => { listener = null },
  }
  return {
    adapter,
    sent,
    emit: (source, method, params) => listener?.(
      { tabId: source.tabId, ...(source.sessionId === undefined ? {} : { sessionId: source.sessionId }) },
      method,
      params,
    ),
  }
}

function frameManager(respond?: Responder): { cdp: CdpManager; fake: ReturnType<typeof fakeDebugger> } {
  const fake = fakeDebugger(respond)
  const cdp = new CdpManager(fake.adapter, true)
  cdp.setDeveloperMode(true)
  cdp.setPanelActive(true)
  return { cdp, fake }
}

function emitFrameContexts(fake: ReturnType<typeof fakeDebugger>): void {
  fake.emit({ tabId: 7 }, 'Runtime.executionContextCreated', {
    context: { id: 11, uniqueId: 'u-top', origin: 'https://a.test', auxData: { frameId: 'F0', isDefault: true } },
  })
  fake.emit({ tabId: 7 }, 'Target.attachedToTarget', { sessionId: 's1' })
  fake.emit({ tabId: 7, sessionId: 's1' }, 'Runtime.executionContextCreated', {
    context: { id: 22, uniqueId: 'u-child', origin: 'https://b.test', auxData: { frameId: 'F8', isDefault: true } },
  })
}

const childFrame: TabFrame = { frameId: 8, parentFrameId: 0, documentId: 'doc-8', url: 'https://b.test/' }

describe('CdpManager frame contexts', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('collects top-page and flatten child-session contexts, routing sends per session', async () => {
    const { cdp, fake } = frameManager()
    await cdp.attach(7)
    await cdp.frameExecutionContexts(7)
    emitFrameContexts(fake)

    const contexts = await cdp.frameExecutionContexts(7)
    expect(contexts.map((context) => context.frameId)).toEqual(['F0', 'F8'])
    // Child session arms Runtime and recurses so nested OOP frames attach too.
    expect(fake.sent).toContainEqual(expect.objectContaining({ method: 'Runtime.enable', sessionId: 's1' }))
    expect(fake.sent).toContainEqual(expect.objectContaining({ method: 'Target.setAutoAttach', sessionId: 's1' }))
    // Observation contexts stay page-session scoped.
    expect(cdp.executionContexts(7).map((context) => context.frameId)).toEqual(['F0'])
    // Frame contexts send through their owning session.
    await contexts[1]!.send('Runtime.evaluate', { expression: '1' })
    expect(fake.sent.at(-1)).toMatchObject({ method: 'Runtime.evaluate', sessionId: 's1' })
  })

  it('drops child contexts when the child session detaches', async () => {
    const { cdp, fake } = frameManager()
    await cdp.attach(7)
    await cdp.frameExecutionContexts(7)
    emitFrameContexts(fake)
    await cdp.frameExecutionContexts(7)

    fake.emit({ tabId: 7 }, 'Target.detachedFromTarget', { sessionId: 's1' })
    expect((await cdp.frameExecutionContexts(7)).map((context) => context.frameId)).toEqual(['F0'])
  })
})

describe('resolveFrameContext', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stubChrome(documentId: string | undefined): { executeScript: ReturnType<typeof vi.fn> } {
    const executeScript = vi.fn(async () => [])
    vi.stubGlobal('chrome', {
      scripting: { executeScript },
      webNavigation: { getFrame: vi.fn(async () => documentId === undefined ? undefined : { documentId }) },
    })
    return { executeScript }
  }

  it('returns the context whose document carries the one-shot marker and clears it', async () => {
    const { executeScript } = stubChrome('doc-8')
    const { cdp, fake } = frameManager((method, params) => {
      if (method === 'Runtime.evaluate' && typeof params?.expression === 'string' && params.expression.includes('hasAttribute')) {
        return { result: { value: params.contextId === 22 } }
      }
      return {}
    })
    await cdp.attach(7)
    await cdp.frameExecutionContexts(7)
    emitFrameContexts(fake)

    const context = await resolveFrameContext(cdp, 7, childFrame)
    expect(context.frameId).toBe('F8')
    expect(executeScript).toHaveBeenCalledTimes(2) // set then clear
  })

  it('fails closed when the frame navigated during resolution', async () => {
    stubChrome('doc-9')
    const { cdp, fake } = frameManager((method, params) => {
      if (method === 'Runtime.evaluate' && typeof params?.expression === 'string' && params.expression.includes('hasAttribute')) {
        return { result: { value: params.contextId === 22 } }
      }
      return {}
    })
    await cdp.attach(7)
    await cdp.frameExecutionContexts(7)
    emitFrameContexts(fake)

    await expect(resolveFrameContext(cdp, 7, childFrame)).rejects.toThrow(/navigated/)
  })

  it('fails when no debugger context matches the frame document', async () => {
    stubChrome('doc-8')
    const { cdp, fake } = frameManager(() => ({ result: { value: false } }))
    await cdp.attach(7)
    await cdp.frameExecutionContexts(7)
    emitFrameContexts(fake)

    await expect(resolveFrameContext(cdp, 7, childFrame)).rejects.toThrow(/no matching debugger context/)
  })
})

describe('resolveMarkedNode', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('finds the marked element, requests its DOM node, and releases the probe object', async () => {
    const { cdp, fake } = frameManager((method, params) => {
      if (method === 'Runtime.evaluate' && typeof params?.expression === 'string' && params.expression.includes('querySelector')) {
        return params.contextId === 22 ? { result: { objectId: 'obj-1' } } : { result: {} }
      }
      if (method === 'DOM.requestNode') return { nodeId: 42 }
      return {}
    })
    await cdp.attach(7)
    await cdp.frameExecutionContexts(7)
    emitFrameContexts(fake)

    const found = await resolveMarkedNode(cdp, 'marker-1')
    expect(found.nodeId).toBe(42)
    expect(found.context.frameId).toBe('F8')
    expect(fake.sent).toContainEqual(expect.objectContaining({ method: 'DOM.enable', sessionId: 's1' }))
    expect(fake.sent).toContainEqual(expect.objectContaining({ method: 'Runtime.releaseObject', sessionId: 's1', params: { objectId: 'obj-1' } }))
  })
})
