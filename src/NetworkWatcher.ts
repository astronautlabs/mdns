import { EventEmitter } from 'node:events'
import { Platform } from './Platform.js'

const POLL_MS = 5 * 1000

/** The interfaces' names and addresses, in a form that compares as a string. */
function snapshot() {
  const interfaces = Platform.getNetworkInterfaces()

  return JSON.stringify(
    Object.keys(interfaces)
      .sort()
      .map((name) => [
        name,
        (interfaces[name] ?? []).map(({ address, netmask }) => `${address}/${netmask}`).sort()
      ])
  )
}

/**
 * Emits `change` when an interface or address appears or goes away (cable,
 * WiFi, DHCP). Node has no event for that, so the interfaces are polled while
 * anyone listens.
 */
class NetworkWatcher extends EventEmitter {
  private _timer?: NodeJS.Timeout
  private _last = ''

  constructor() {
    super()
    this.setMaxListeners(0)
  }

  subscribe(listener: () => void) {
    this.on('change', listener)

    if (!this._timer) {
      this._last = snapshot()
      this._timer = setInterval(() => this.check(), POLL_MS)
      this._timer.unref()
    }
  }

  unsubscribe(listener: () => void) {
    this.off('change', listener)

    if (this._timer && !this.listenerCount('change')) {
      clearInterval(this._timer)
      this._timer = undefined
    }
  }

  check() {
    const current = snapshot()
    if (current === this._last) return

    this._last = current
    this.emit('change')
  }
}

export const networkWatcher = new NetworkWatcher()
