import { describe, it, afterEach, vi } from 'vitest'
import { withDone } from './test-mocks.js'
import { expect } from 'chai'
import sinon from 'sinon'

import { Packet } from './Packet.js'
import { AAAARecord, ARecord, NSECRecord, SRVRecord, TXTRecord } from './ResourceRecord.js'
import { Probe } from './Probe.js'

import * as Fake from './test-mocks.js'

vi.useFakeTimers()

describe('Probe', function () {
  const intf = Fake.NetworkInterface()
  const offswitch = Fake.EventEmitter()

  afterEach(() => sinon.resetHistory())

  describe('#add()', function () {
    it('should add to this._questions & this._authorities', function () {
      const probe = new Probe(intf, offswitch)

      // single records:
      probe.add(new ARecord({ name: 'A' }))

      expect((probe as any)._questions.size).to.equal(1)
      expect((probe as any)._authorities.size).to.equal(1)

      // array of records:
      probe.add([new AAAARecord({ name: 'AAAA' })])

      expect((probe as any)._questions.size).to.equal(2)
      expect((probe as any)._authorities.size).to.equal(2)
    })
  })

  describe('#start()', function () {
    it('should queue _send() after delay', () => {
      const probe = new Probe(intf, offswitch)
      sinon.stub(probe, '_send')

      probe.start()
      vi.advanceTimersByTime(250)

      expect(probe._send).to.have.been.called
    })

    it('should do nothing if already stopped', () => {
      const probe = new Probe(intf, offswitch)
      sinon.stub(probe, '_send')

      probe.stop()
      probe.start()
      vi.advanceTimersByTime(250)

      expect(probe._send).to.not.have.been.called
    })
  })

  describe('#_restart()', function () {
    it('should restart probing process', () => {
      const probe = new Probe(intf, offswitch)
      sinon.spy(probe, '_complete')

      probe._send() // instead of probe.start() to skip initial 0-250ms delay

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(2)
      expect(probe._complete).to.not.have.been.called

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(3)
      expect(probe._complete).to.not.have.been.called

      // force a restart
      probe._restart()

      // probe restarted:
      expect(intf.send).to.have.callCount(4)
      expect(probe._complete).to.not.have.been.called

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(5)
      expect(probe._complete).to.not.have.been.called

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(6)
      expect(probe._complete).to.not.have.been.called

      vi.advanceTimersByTime(250)
      expect(intf.send).to.not.have.callCount(7)
      expect(probe._complete).to.have.been.called
    })
  })

  describe('#stop()', function () {
    it('should stop & remove listeners', function () {
      const probe = new Probe(intf, offswitch)

      probe.stop()

      expect(intf.off).to.have.been.calledThrice
      expect(offswitch.off).to.have.been.calledOnce
    })

    it('should not do anything if already stopped', function () {
      const probe = new Probe(intf, offswitch)

      probe.stop()
      probe.stop() // <-- does nothing

      expect(intf.off).to.have.been.calledThrice
      expect(offswitch.off).to.have.been.calledOnce
    })
  })

  describe('#_send()', function () {
    it('should finish after 3 probes and 750ms', () => {
      const probe = new Probe(intf, offswitch)
      sinon.spy(probe, '_complete')

      probe._send()

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(2)
      expect(probe._complete).to.not.have.been.called

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(3)
      expect(probe._complete).to.not.have.been.called

      vi.advanceTimersByTime(250)
      expect(intf.send).to.not.have.callCount(4)
      expect(probe._complete).to.have.been.called
    })
  })

  describe('#_onAnswer()', function () {
    const A = new TXTRecord({ name: 'A' })
    const B = new TXTRecord({ name: 'B' })
    const C = new TXTRecord({ name: 'C' })
    const conflict = new TXTRecord({ name: 'C', txt: { different: true } })

    it(
      'should emit conflict if conflicting records are found',
      withDone((done) => {
        const probe = new Probe(intf, offswitch)
        probe.add(C)
        probe.bridgeable([C])

        const incomingPacket = new Packet()
        incomingPacket.setAnswers([conflict])

        probe.on('conflict', done)

        probe._onAnswer(incomingPacket)
      })
    )

    it('should ignore conflicting answers from this machine (Bonjour/Avahi)', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(C)

      const incomingPacket = new Packet()
      incomingPacket.setAnswers([conflict])
      sinon.stub(incomingPacket, 'isLocal').returns(true)

      sinon.stub(probe, 'emit')
      probe._onAnswer(incomingPacket)

      expect(probe.emit).to.not.have.been.called
    })

    it('should ignore "conflicts" if packet was bridged', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(C)
      probe.bridgeable([C, conflict]) // <-- in the set, on another interface

      const incomingPacket = new Packet()
      incomingPacket.setAnswers([conflict])

      sinon.stub(probe, 'emit')
      probe._onAnswer(incomingPacket)

      expect(probe.emit).to.not.have.been.called
    })

    it('should do nothing if no conflicting records were found', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(A)
      probe.bridgeable([A])

      const incomingPacket = new Packet()
      incomingPacket.setAnswers([B])

      sinon.stub(probe, 'emit')
      probe._onAnswer(incomingPacket)

      expect(probe.emit).to.not.have.been.called
    })

    it(
      'should complete early if incoming records match ALL probes',
      withDone((done) => {
        const probe = new Probe(intf, offswitch)
        probe.add([A, B])
        probe.bridgeable([A, B])

        const incomingPacket = new Packet()
        incomingPacket.setAnswers([A, B, C])

        probe.on('complete', (isEarly) => {
          expect(isEarly).to.be.true
          done()
        })

        probe._onAnswer(incomingPacket)
      })
    )

    it('should NOT complete early if incoming does not match ALL probes', function () {
      const probe = new Probe(intf, offswitch)
      probe.add([A, B])
      probe.bridgeable([A, B])

      const incomingPacket = new Packet()
      incomingPacket.setAnswers([A, C])

      sinon.stub(probe, 'emit')
      probe._onAnswer(incomingPacket)

      expect(probe.emit).to.not.have.been.called
    })

    it('should do nothing if stopped', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(C)
      probe.bridgeable([C])
      probe.stop()

      const incomingPacket = new Packet()
      incomingPacket.setAnswers([conflict])

      sinon.stub(probe, 'emit')
      probe._onAnswer(incomingPacket)

      expect(probe.emit).to.not.have.been.called
    })
  })

  describe('#_onProbe()', function () {
    const A = new TXTRecord({ name: 'A' }) // <-- uppercase
    const a = new TXTRecord({ name: 'a' }) // <-- lowercase
    const B = new TXTRecord({ name: 'B' })
    const C = new TXTRecord({ name: 'C' })

    it('should group records by name, case insensitive', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(a)

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([A])

      sinon.stub(probe, '_recordsHaveConflict')
      probe._onProbe(incomingPacket)

      expect(probe._recordsHaveConflict).to.have.been.calledWith([a], [A])
    })

    // RFC 6762 section 8.2.1: records are sorted by class, then type, then rdata
    it('should sort by class, type and rdata before comparing records', function () {
      const probe = new Probe(intf, offswitch)
      sinon.stub(probe, '_recordsHaveConflict')

      const A1 = new ARecord({ name: 'A', address: '10.0.0.1' })
      const A2 = new ARecord({ name: 'A', address: '10.0.0.2' })
      const T = new TXTRecord({ name: 'A', txt: { data: '1' } })

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([T, A2, A1]) // <-- order

      probe.add([T, A2, A1])
      probe._onProbe(incomingPacket)

      // two records of the same type are ordered by their rdata, not by arrival
      expect(probe._recordsHaveConflict).to.have.been.calledWith([A1, A2, T], [A1, A2, T]) // <-- sorted
    })

    it('should deal with multiple groups / multiple names', function () {
      const probe = new Probe(intf, offswitch)
      probe.add([A, B])

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([A, B, C])

      sinon.stub(probe, '_recordsHaveConflict')
      probe._onProbe(incomingPacket)

      expect(probe._recordsHaveConflict)
        .to.have.been.calledTwice.calledWith([A], [A]) // <-- properly paired
        .calledWith([B], [B])
    })

    it('should do restart when a probe conflict happens', () => {
      const probe = new Probe(intf, offswitch)
      probe.add([A, B])

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([A, B, C])

      sinon.stub(probe, '_restart')
      sinon.stub(probe, '_recordsHaveConflict').returns(true)
      probe._onProbe(incomingPacket)

      vi.advanceTimersByTime(1000)
      expect(probe._restart).to.have.been.called
    })

    it('should return early if probe is stopped', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(A)
      probe.stop()

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([A])

      sinon.stub(probe, '_recordsHaveConflict')
      probe._onProbe(incomingPacket)

      expect(probe._recordsHaveConflict).to.not.have.been.called
    })

    it('should return early if probe came from this machine', function () {
      const probe = new Probe(intf, offswitch)
      probe.add(A)

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([A])
      sinon.stub(incomingPacket, 'isLocal').returns(true)

      sinon.stub(probe, '_recordsHaveConflict')
      probe._onProbe(incomingPacket)

      expect(probe._recordsHaveConflict).to.not.have.been.called
    })
  })

  describe('#_recordsHaveConflict()', function () {
    const A1 = new TXTRecord({ name: 'A', txt: { data: '1' } }) // <-- earlier
    const A2 = new TXTRecord({ name: 'A', txt: { data: '2' } }) // <-- later
    const X = new NSECRecord({ name: 'X' })

    const probe = new Probe(intf, offswitch)

    it('should be true if incoming records list runs out second', function () {
      expect(probe._recordsHaveConflict([A1], [A1, X])).to.be.true
    })

    it('should be false if incoming records list runs out first', function () {
      expect(probe._recordsHaveConflict([A1, X], [A1])).to.be.false
    })

    it('should be true if incoming record is lexico earlier', function () {
      expect(probe._recordsHaveConflict([A1], [A2])).to.be.true
    })

    it('should be false if incoming record is lexico later', function () {
      expect(probe._recordsHaveConflict([A2], [A1])).to.be.false
    })

    it('should be false if incoming record is lexico equal', function () {
      expect(probe._recordsHaveConflict([X], [X])).to.be.false
    })

    // RFC 6762 section 8.2.1: the FIRST record pair that differs decides. These
    // cases used to be decided by the last differing pair.
    describe('with several records', function () {
      const A_LOW = new ARecord({ name: 'A', address: '10.0.0.1' })
      const A_HIGH = new ARecord({ name: 'A', address: '10.0.0.2' })
      const AAAA_LOW = new AAAARecord({ name: 'A', address: '::1' })
      const AAAA_HIGH = new AAAARecord({ name: 'A', address: 'ffff::9' })

      it('should lose if the first difference is earlier, whatever the later ones say', function () {
        // A differs first and ours is earlier (lost); AAAA differs later and ours is later
        expect(probe._recordsHaveConflict([A_LOW, AAAA_HIGH], [A_HIGH, AAAA_LOW])).to.be.true
      })

      it('should win if the first difference is later, whatever the later ones say', function () {
        // A differs first and ours is later (won); AAAA differs later and ours is earlier
        expect(probe._recordsHaveConflict([A_HIGH, AAAA_LOW], [A_LOW, AAAA_HIGH])).to.be.false
      })

      // Checks every pair of non-empty record sets from a small pool against the
      // rule of RFC 6762 section 8.2.1, written down independently: sets are
      // compared as lists of ranks, the first difference decides, and the set
      // that runs out first is the earlier one. Two hosts that both followed the
      // old (last difference decides) rule would still agree with each other, so
      // what matters is agreement with the RFC, which is what other
      // implementations such as Avahi and Bonjour follow.
      it('should agree with the RFC rule for all combinations of records', function () {
        // ascending by class, type and rdata
        const pool = [
          A_LOW,
          A_HIGH,
          new TXTRecord({ name: 'A', txt: { data: '1' } }),
          AAAA_LOW,
          AAAA_HIGH
        ]
        for (let i = 0; i < pool.length - 1; i++) {
          expect(pool[i].compare(pool[i + 1]), `pool order ${i}`).to.be.below(0)
        }

        const subsets: number[][] = []
        for (let mask = 1; mask < 1 << pool.length; mask++) {
          subsets.push(pool.map((_, i) => i).filter((i) => mask & (1 << i)))
        }

        // true if `ours` is the earlier list (this host lost)
        const rfcLost = (ours: number[], theirs: number[]) => {
          for (let i = 0; i < Math.max(ours.length, theirs.length); i++) {
            if (ours[i] === undefined) return true
            if (theirs[i] === undefined) return false
            if (ours[i] !== theirs[i]) return ours[i] < theirs[i]
          }
          return false
        }

        for (const ours of subsets) {
          for (const theirs of subsets) {
            expect(
              probe._recordsHaveConflict(
                ours.map((i) => pool[i]),
                theirs.map((i) => pool[i])
              ),
              `ours [${ours}] vs theirs [${theirs}]`
            ).to.equal(rfcLost(ours, theirs))
          }
        }
      })

      it('should skip equal records and decide on the first difference', function () {
        expect(probe._recordsHaveConflict([A_LOW, AAAA_LOW], [A_LOW, AAAA_HIGH])).to.be.true
        expect(probe._recordsHaveConflict([A_LOW, AAAA_HIGH], [A_LOW, AAAA_LOW])).to.be.false
      })
    })
  })

  describe('Sanity tests', function () {
    const A = new SRVRecord({ name: 'SRV', target: 'A' })
    const B = new SRVRecord({ name: 'SRV', target: 'B' })

    it('should stop on conflicting answer packet', () => {
      const probe = new Probe(intf, offswitch)
      sinon.spy(probe, 'emit')

      const incomingPacket = new Packet()
      incomingPacket.setAnswers([B])

      probe.add(A)
      probe.bridgeable([A])

      probe._send() // instead of probe.start() to skip initial 0-250ms delay

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(2)

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(3)

      intf.emit('answer', incomingPacket)

      expect(probe.emit).to.have.been.calledWith('conflict')
    })

    it('should pause and continue with a rogue probe conflict', () => {
      const probe = new Probe(intf, offswitch)
      sinon.spy(probe, 'emit')

      const incomingPacket = new Packet()
      incomingPacket.setAuthorities([B])

      probe.add(A)
      probe.bridgeable([A])

      probe._send() // instead of probe.start() to skip initial 0-250ms delay

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(2)

      intf.emit('probe', incomingPacket)

      // waits 1s before
      vi.advanceTimersByTime(1000)
      expect(intf.send).to.have.callCount(3)

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(4)

      vi.advanceTimersByTime(250)
      expect(intf.send).to.have.callCount(5)

      vi.advanceTimersByTime(250)
      expect(intf.send).to.not.have.callCount(6)
      expect(probe.emit).to.have.been.calledWith('complete')
    })
  })
})
