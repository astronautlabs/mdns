import { describe, it, vi, afterEach } from 'vitest'
import { expect } from 'chai'

import sinon from 'sinon'

import { resetSleep, sleep } from './sleep.js'

vi.useFakeTimers()

const MINUTE = 60 * 1000

describe('sleep', function () {
  afterEach(() => sleep.removeAllListeners())

  it('should not emit `wake` while the timer fires on time', () => {
    resetSleep()

    const stub = sinon.stub()
    sleep.on('wake', stub)

    vi.advanceTimersByTime(10 * MINUTE)

    expect(stub).to.not.have.been.called
  })

  it('should emit `wake` when the timer fires late', () => {
    resetSleep()
    vi.advanceTimersByTime(MINUTE)

    const stub = sinon.stub()
    sleep.on('wake', stub)
    vi.setSystemTime(Date.now() + 30 * MINUTE)
    vi.advanceTimersByTime(MINUTE)

    expect(stub).to.have.been.calledOnce
  })

  it('should emit `wake` once when delayed intervals fire back to back', () => {
    resetSleep()

    const stub = sinon.stub()
    sleep.on('wake', stub)

    vi.advanceTimersByTime(MINUTE)

    // 30 minutes asleep, then the 30 missed intervals fire at once
    vi.setSystemTime(Date.now() + 30 * MINUTE)
    for (let i = 0; i < 30; ++i) {
      vi.advanceTimersByTime(MINUTE)
      vi.setSystemTime(Date.now() - MINUTE)
    }
    vi.setSystemTime(Date.now() + MINUTE)

    vi.advanceTimersByTime(5 * MINUTE)

    expect(stub).to.have.been.calledOnce
  })
})
