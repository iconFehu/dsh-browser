import type { DebuggerBroker, DebuggerLease } from '../debugger-broker.ts'
import { adaptChromeDebugger, CdpManager } from './manager.ts'

/** Keep flattened child-session events, while sharing the physical attachment with native input. */
export function createCapabilityDebugger(broker: DebuggerBroker): CdpManager {
  const { adapter, available } = adaptChromeDebugger()
  const leases = new Map<number, DebuggerLease>()
  return new CdpManager({
    async attach({ tabId }) {
      leases.set(tabId, await broker.acquire(tabId, 'capability'))
    },
    async detach({ tabId }) {
      const lease = leases.get(tabId)
      leases.delete(tabId)
      await lease?.release({ immediate: true })
    },
    async sendCommand(target, method, params) {
      const lease = leases.get(target.tabId)
      if (!lease?.session.isAttached || !adapter) throw new Error('Debugger detached')
      return target.sessionId === undefined
        ? lease.session.send(method, params)
        : adapter.sendCommand(target, method, params)
    },
    addEventListener: (listener) => adapter?.addEventListener(listener),
    removeEventListener: (listener) => adapter?.removeEventListener(listener),
    addDetachListener: (listener) => adapter?.addDetachListener?.((target) => {
      leases.delete(target.tabId)
      listener(target)
    }),
  }, available)
}
