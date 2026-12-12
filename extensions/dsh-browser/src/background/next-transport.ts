/**
 * NEXT uses authenticated same-origin WebSocket routes. Open the socket in the
 * extension's isolated world on the signed-in local DSH tab. The page never
 * receives extension messages or the bridge bearer. Closing the tab disconnects.
 */
export interface BridgeSocket {
  readonly readyState: number
  send(data: string): void
  close(): void
  addEventListener<K extends keyof WebSocketEventMap>(type: K,
    listener: (event: WebSocketEventMap[K]) => void, options?: AddEventListenerOptions): void
}

function connectInTab(origin: string, channel: string): void {
  if (window.top !== window || location.origin !== origin) return
  const port = chrome.runtime.connect({ name: channel })
  const socket = new WebSocket(origin.replace(/^http:/, 'ws:') + '/ext/bridge')
  port.onMessage.addListener((data: unknown) => {
    if (typeof data === 'string' && socket.readyState === WebSocket.OPEN) socket.send(data)
  })
  port.onDisconnect.addListener(() => {
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
  })
  socket.onopen = () => port.postMessage({ type: 'open' })
  socket.onmessage = event => port.postMessage({ type: 'message', data: event.data })
  socket.onclose = event => {
    try { port.postMessage({ type: 'close', code: event.code }) } finally { port.disconnect() }
  }
}

export class NextSocket extends EventTarget implements BridgeSocket {
  override addEventListener<K extends keyof WebSocketEventMap>(
    type: K, listener: (event: WebSocketEventMap[K]) => void, options?: AddEventListenerOptions,
  ): void
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions): void
  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions): void {
    super.addEventListener(type, listener, options)
  }

  readyState: number = WebSocket.CONNECTING
  private port?: chrome.runtime.Port
  private cleanup?: () => void

  constructor(url: string) {
    super()
    void this.open(url).catch(() => this.close())
  }

  private async open(url: string): Promise<void> {
    const target = new URL(url)
    if (target.protocol !== 'ws:' || target.hostname !== '127.0.0.1' || !target.port ||
        target.pathname !== '/ext/bridge' || target.search || target.hash || target.username || target.password) {
      throw new Error('Expected a local NEXT bridge URL')
    }
    const origin = 'http://' + target.host
    const tab = (await chrome.tabs.query({ url: 'http://127.0.0.1/*' }))
      .find(tab => tab.id !== undefined && tab.url && new URL(tab.url).origin === origin)
    if (tab?.id === undefined || this.readyState !== WebSocket.CONNECTING) return this.close()
    const channel = 'dsh-next-' + crypto.randomUUID()
    const onConnect = (port: chrome.runtime.Port): void => {
      if (port.name !== channel || !port.sender || port.sender.tab?.id !== tab.id || port.sender.frameId !== 0 ||
          port.sender.origin !== origin || this.port || this.readyState !== WebSocket.CONNECTING) return
      this.port = port
      port.onDisconnect.addListener(() => this.close())
      port.onMessage.addListener(message => {
        if (message.type === 'open') {
          this.cleanup?.()
          this.readyState = WebSocket.OPEN
          this.dispatchEvent(new Event('open'))
        } else if (message.type === 'message') {
          this.dispatchEvent(new MessageEvent('message', { data: message.data }))
        } else if (message.type === 'close') this.close(message.code)
      })
    }
    const timer = setTimeout(() => this.close(), 8_000)
    this.cleanup = () => {
      clearTimeout(timer)
      chrome.runtime.onConnect.removeListener(onConnect)
    }
    chrome.runtime.onConnect.addListener(onConnect)
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] }, world: 'ISOLATED',
      func: connectInTab, args: [origin, channel],
    })
  }

  send(data: string): void { this.port?.postMessage(data) }

  close(code = 1006): void {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.cleanup?.()
    this.port?.disconnect()
    this.dispatchEvent(new CloseEvent('close', { code }))
  }
}
