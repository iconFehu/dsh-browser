import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { BridgeServer } from '../src/server.ts'
import { CAPABILITIES, registerCapabilities } from '../src/capabilities.ts'

function harness() {
  const tools = new Map<string, ToolDefinition>()
  const ctx = { tools: { register(tool: ToolDefinition) {
    tools.set(tool.name, tool)
    return () => tools.delete(tool.name)
  } } } as unknown as Context
  const requestTool = vi.fn(async () => ({ text: 'ok' }))
  const bridge = { requestTool } as unknown as BridgeServer
  const exec = { agent: { id: 'chat-1' }, signal: new AbortController().signal } as ToolRunContext
  const disposers = registerCapabilities(ctx, bridge, {
    toolTimeoutMs: 5000, snapshotMaxChars: 32000, maxInteractiveItems: 60,
  })
  return { tools, disposers, requestTool, exec,
    invoke: (name: string, input: unknown) => tools.get(name)!.execute(input, exec) }
}

describe('capability adapter', () => {
  it('exposes only the eight capability names and releases all registrations', () => {
    const { tools, disposers } = harness()
    expect([...tools.keys()]).toEqual(CAPABILITIES)
    expect(tools.size).toBe(8)
    for (const dispose of disposers.values()) dispose()
    expect(tools.size).toBe(0)
  })

  it.each([
    ['pageAssets', 'snapshot', { query: { text: 'Send' } }, 'browser_snapshot'],
    ['pageAssets', 'getText', { frame: 2 }, 'browser_get_text'],
    ['management', 'clipboard', { action: 'paste', text: 'hello' }, 'browser_clipboard'],
    ['management', 'upload', { selector: '#files', frame: 2, paths: ['/tmp/file'] }, 'browser_upload'],
    ['management', 'activate', { tabId: 42, activate: true }, 'browser_follow_tab'],
    ['management', 'group', { tabIds: [42, 43] }, 'management.tabs.group'],
    ['cdp', 'call', { method: 'Performance.getMetrics' }, 'cdp.call'],
  ] as const)('forwards %s.%s with the original agent, abort signal and budget', async (name, method, args, wire) => {
    const { invoke, requestTool, exec } = harness()
    await invoke(name, { ...(name === 'management' ? { namespace: 'tabs' } : {}), method, args })
    expect(requestTool).toHaveBeenCalledWith(wire, args, exec.signal, 5000, 'chat-1')
  })

  it('translates single-tab close and rejects multi-tab close before any action', async () => {
    const { requestTool, invoke } = harness()
    const close = (tabIds: number[]) => invoke('management', { namespace: 'tabs', method: 'close', args: { tabIds } })
    await expect(close([2, 3])).rejects.toThrow('one tab')
    expect(requestTool).not.toHaveBeenCalled()
    await close([2])
    expect(requestTool).toHaveBeenCalledWith('browser_close_tab', { tabId: 2 }, expect.anything(), 5000, 'chat-1')
  })

  it('keeps internal picker bindings and unknown methods out of model dispatch', async () => {
    const { invoke, requestTool } = harness()
    await expect(invoke('management', { namespace: 'tabs', method: 'bind' })).rejects.toThrow()
    await expect(invoke('management', { namespace: 'constructor', method: 'list' })).rejects.toThrow()
    await expect(invoke('pageAssets', { method: 'unknown' })).rejects.toThrow()
    expect(requestTool).not.toHaveBeenCalled()
  })
})
