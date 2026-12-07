import { describe, it, vi, beforeEach } from 'vitest'
import { expect } from 'chai'
import * as os from 'os'
import { Platform } from './Platform.js'

vi.mock('os', () => ({ networkInterfaces: vi.fn(() => ({})) }))

describe('Platform', () => {
  const lookup = vi.mocked(os.networkInterfaces)

  beforeEach(async () => {
    await Promise.resolve()
    lookup.mockClear()
  })

  describe('::getNetworkInterfaces()', () => {
    it('should look the interfaces up once for callers in the same turn', () => {
      const first = Platform.getNetworkInterfaces()
      const second = Platform.getNetworkInterfaces()

      expect(second).to.equal(first)
      expect(lookup.mock.calls.length).to.equal(1)
    })

    it('should look them up again in a later turn', async () => {
      Platform.getNetworkInterfaces()
      await Promise.resolve()
      Platform.getNetworkInterfaces()

      expect(lookup.mock.calls.length).to.equal(2)
    })
  })
})
