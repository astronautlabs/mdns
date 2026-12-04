import { describe, it, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import sinon from 'sinon'

import { networkWatcher } from './NetworkWatcher.js'
import { Platform } from './Platform.js'

vi.useFakeTimers()

const ETHERNET = {
  eth0: [{ address: '192.168.1.5', netmask: '255.255.255.0', family: 'IPv4', internal: false }]
}
const BOTH = {
  ...ETHERNET,
  wlan0: [{ address: '10.0.0.7', netmask: '255.0.0.0', family: 'IPv4', internal: false }]
}

describe('networkWatcher', () => {
  afterEach(() => {
    networkWatcher
      .listeners('change')
      .forEach((listener) => networkWatcher.unsubscribe(listener as () => void))
    sinon.restore()
  })

  it('should emit `change` when an address appears', () => {
    const interfaces = sinon.stub(Platform, 'getNetworkInterfaces').returns(<any>ETHERNET)
    const change = sinon.spy()
    networkWatcher.subscribe(change)

    vi.advanceTimersByTime(5000)
    expect(change).to.not.have.been.called

    interfaces.returns(<any>BOTH)
    vi.advanceTimersByTime(5000)
    expect(change).to.have.been.calledOnce

    vi.advanceTimersByTime(5000)
    expect(change).to.have.been.calledOnce
  })

  it('should stop polling once nobody listens', () => {
    const interfaces = sinon.stub(Platform, 'getNetworkInterfaces').returns(<any>ETHERNET)
    const change = sinon.spy()
    networkWatcher.subscribe(change)
    networkWatcher.unsubscribe(change)
    interfaces.resetHistory()

    vi.advanceTimersByTime(60000)

    expect(interfaces).to.not.have.been.called
  })
})
