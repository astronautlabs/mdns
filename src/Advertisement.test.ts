import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { withDone } from './test-mocks.js'
import * as os from 'os'
import { EventEmitter } from 'node:events'
import { expect } from 'chai'
import sinon from 'sinon'

import { ServiceType } from './ServiceType.js'
import {
  AAAARecord,
  ARecord,
  NSECRecord,
  PTRRecord,
  ResourceRecord,
  SRVRecord,
  TXTRecord
} from './ResourceRecord.js'
import { Packet } from './Packet.js'
import { AdvertisementOptions, Advertisement as RealAdvertisement } from './Advertisement.js'

import * as Fake from './test-mocks.js'
import { NetworkInterface } from './NetworkInterface.js'
import { Responder } from './Responder.js'
import { sleep } from './sleep.js'
import { Platform } from './Platform.js'
import { networkWatcher } from './NetworkWatcher.js'

const INTERFACES: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
  Ethernet: [
    {
      address: 'fe80::73b6:73b6:73b6:73b6',
      family: 'IPv6',
      cidr: 'fdd3:7382:7990:15c:c561:3467:40f:9e8e/128',
      mac: '34:60:f9:38:0f:7b',
      netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      scopeid: 0,
      internal: false
    },
    {
      address: '169.254.100.175',
      family: 'IPv4',
      cidr: '192.168.86.32/24',
      mac: '34:60:f9:38:0f:7b',
      netmask: '255.255.255.0',
      internal: false
    }
  ],
  'Wi-Fi': [
    {
      address: 'fe80::7b30:7b30:7b30:7b30',
      family: 'IPv6',
      cidr: 'fdd3:7382:7990:15c:c561:3467:40f:9e8e/128',
      mac: '34:60:f9:38:0f:7b',
      netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      scopeid: 0,
      internal: false
    },
    {
      address: '192.168.1.5',
      family: 'IPv4',
      cidr: '192.168.86.32/24',
      mac: '34:60:f9:38:0f:7b',
      netmask: '255.255.255.0',
      internal: false
    }
  ],
  Loopback: [
    {
      address: '::1',
      family: 'IPv6',
      cidr: 'fdd3:7382:7990:15c:c561:3467:40f:9e8e/128',
      mac: '34:60:f9:38:0f:7b',
      netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      scopeid: 0,
      internal: true
    },
    {
      address: '127.0.0.1',
      family: 'IPv4',
      cidr: '192.168.86.32/24',
      mac: '34:60:f9:38:0f:7b',
      netmask: '255.255.255.0',
      internal: true
    }
  ]
}

describe('Advertisement', () => {
  beforeEach(() => {
    sinon.stub(Platform, 'getNetworkInterfaces').returns(INTERFACES)
  })
  afterEach(() => {
    sinon.restore()
    sleep.removeAllListeners()
  })

  function harness(type: any, port: number, options?: AdvertisementOptions) {
    // interface addresses, same form as os.networkInterfaces() output
    const networkInterface = Fake.NetworkInterface()
    const responder = Fake.Responder()

    class Advertisement extends RealAdvertisement {
      protected resolveNetworkInterface(_name?: string): NetworkInterface {
        return networkInterface
      }

      protected perInterface(): boolean {
        return false
      }

      protected createResponder(
        _records: ResourceRecord[],
        _bridgeable: ResourceRecord[]
      ): Responder {
        return <any>responder
      }
    }

    return {
      networkInterface,
      responder,
      ad: new Advertisement(type, port, options)
    }
  }

  describe('#constructor()', () => {
    it('should accept service param as a ServiceType (no throw)', () => {
      harness(new ServiceType('_http._tcp'), 1234)
    })

    it('should accept service param as an object (no throw)', () => {
      harness({ name: '_http', protocol: '_tcp' }, 1234)
    })

    it('should accept service param as a string (no throw)', () => {
      harness('_http._tcp', 1234)
    })

    it('should accept service param as an array (no throw)', () => {
      harness(['_http', '_tcp'], 1234)
    })

    it('should throw on invalid service types', () => {
      expect(() => harness('gunna throw', 1234)).to.throw(Error)
    })

    it('should throw on missing/invalid ports', () => {
      expect(() => harness('_http._tcp', undefined as any)).to.throw(Error)
      expect(() => harness('_http._tcp', 'Port 1000000' as any)).to.throw(Error)
    })

    it('should throw on invalid TXT data', () => {
      expect(() => harness('_http._tcp', 1234, { txt: <any>'invalid' })).to.throw(Error)
    })

    it('should throw on invalid instance names', () => {
      expect(() => harness('_http._tcp', 1234, { name: <any>123 })).to.throw(Error)
    })

    it('should throw on invalid hostnames', () => {
      expect(() => harness('_http._tcp', 1234, { host: <any>123 })).to.throw(Error)
    })
  })

  describe('#start()', () => {
    it(
      'should bind interfaces & start advertising',
      withDone((done) => {
        const { ad, networkInterface } = harness('_http._tcp', 1234)

        sinon.stub(ad as any, '_getDefaultID').returns(Promise.resolve())
        sinon.stub(ad as any, '_advertiseHostname').returns(Promise.resolve())

        sinon.stub(ad as any, '_advertiseService').callsFake(() => {
          expect(networkInterface.bind).to.have.been.called
          done()
        })

        ad.start()
      })
    )

    it(
      'should return early if already started',
      withDone((done) => {
        const { ad } = harness('_http._tcp', 1234)

        sinon.stub(ad as any, '_getDefaultID')
        sinon.stub(ad as any, '_advertiseHostname')
        sinon.stub(ad as any, '_advertiseService')

        ad.start()
        ad.start() // <-- does nothing

        // wait for promises
        setTimeout(() => {
          expect((ad as any)._getDefaultID).to.have.been.calledOnce
          done()
        }, 10)
      })
    )

    it(
      'should run _onError if something breaks in the chain',
      withDone((done) => {
        const { ad } = harness('_http._tcp', 1234)

        sinon.stub(ad as any, '_getDefaultID').returns(Promise.resolve())
        sinon.stub(ad as any, '_advertiseHostname').returns(Promise.reject(new Error('broken')))

        ad.on('error', () => done())
        ad.start()
      })
    )
  })

  describe('on a network change', () => {
    it('should advertise again with the new addresses', () => {
      const { ad, networkInterface } = harness('_http._tcp', 1234)
      const restart = sinon.stub(ad as any, '_restart')

      ad.start()
      networkInterface.emit('networkChange')

      expect(restart).to.have.been.calledOnce
    })
  })

  describe('#stop()', () => {
    it(
      'should remove interface listeners and deregister',
      withDone((done) => {
        const { ad, networkInterface } = harness('_http._tcp', 1234)

        ad.on('stopped', () => {
          //expect(networkInterface.removeListenersCreatedBy).to.have.been.calledWith(ad);
          expect(networkInterface.stopUsing).to.have.been.called
          done()
        })

        ad.start()
        ad.stop()
      })
    )

    it('should stop listening for network changes', () => {
      const { ad, networkInterface } = harness('_http._tcp', 1234)

      ad.start()
      ad.stop()

      expect(networkInterface.off).to.have.been.calledWith('networkChange')
    })

    it('should release the interface only once', () => {
      const { ad, networkInterface } = harness('_http._tcp', 1234)

      ad.start()
      ad.stop()
      ad.stop()

      expect(networkInterface.stopUsing).to.have.been.calledOnce
    })

    it('should not release an interface it never used', () => {
      const { ad, networkInterface } = harness('_http._tcp', 1234)

      ad.stop()

      expect(networkInterface.stopUsing).to.not.have.been.called
    })

    it(
      'should allow both responders to goodbye on clean stops',
      withDone((done) => {
        const { ad, responder } = harness('_http._tcp', 1234)

        ;(ad as any)._hostnameResponder = responder
        ;(ad as any)._serviceResponder = responder

        ad.on('stopped', () => {
          expect(responder.goodbye).to.have.been.calledTwice
          done()
        })

        ad.stop()
      })
    )

    it(
      'should allow one responder to goodbye (if ad only has 1)',
      withDone((done) => {
        const { ad, responder } = harness('_http._tcp', 1234)

        ;(ad as any)._hostnameResponder = responder
        ;(ad as any)._serviceResponder = null

        ad.on('stopped', () => {
          expect(responder.goodbye).to.have.been.called
          done()
        })

        ad.stop()
      })
    )

    it(
      'should stop immediately with stop(true)',
      withDone((done) => {
        const { ad, responder } = harness('_http._tcp', 1234)

        ;(ad as any)._hostnameResponder = responder
        ;(ad as any)._serviceResponder = responder

        ad.on('stopped', () => {
          expect(responder.stop).to.have.been.calledTwice
          done()
        })

        ad.stop(true)
      })
    )
  })

  describe('#updateTXT()', () => {
    it('should validate TXTs before updating', () => {
      const { ad, responder } = harness('_http._tcp', 1234)

      ;(ad as any)._serviceResponder = responder

      expect(() => ad.updateTXT('Not a valid TXT object' as any)).to.throw(Error)
      expect(() => ad.updateTXT({ a: 'valid TXT object' })).to.not.throw(Error)
    })

    it(
      "should update record's txt and txtRaw ",
      withDone((done) => {
        const { ad } = harness('_http._tcp', 1234)

        const TXT = new TXTRecord({ name: 'TXT', txt: {} })

        ;(ad as any)._serviceResponder = Fake.Responder()
        ;(ad as any)._serviceResponder.updateEach.yields(TXT)

        ad.updateTXT({ a: 'valid TXT object' })

        setImmediate(() => {
          expect(TXT.txtRaw).to.not.be.empty
          expect(TXT.txt).to.not.be.empty
          done()
        })
      })
    )
  })

  describe('#_restart()', () => {
    it(
      'should stop/recreate responders when waking from sleep',
      withDone((done) => {
        const { ad, responder } = harness('_http._tcp', 1234)

        // one call of _advertiseService for start, another for the restart
        let count = 0
        const advertised = () => {
          if (++count === 1) {
            ;(ad as any)._serviceResponder = responder
            ;(ad as any)._hostnameResponder = responder
            sleep.emit('wake')
            expect(responder.stop).to.have.been.calledTwice
          } else {
            done()
          }
        }

        sinon.stub(ad as any, '_getDefaultID').returns(Promise.resolve())
        sinon.stub(ad as any, '_advertiseHostname').returns(Promise.resolve())
        sinon.stub(ad as any, '_advertiseService').callsFake(advertised)

        ad.start()
      })
    )
  })

  describe('#_waitForDefaultID()', () => {
    afterEach(() => vi.useRealTimers())

    it('should retry until the default route is found', async () => {
      vi.useFakeTimers()
      const { ad } = harness('_http._tcp', 1234)
      const getDefaultID = sinon.stub(ad as any, '_getDefaultID')
      getDefaultID.onFirstCall().rejects(new Error('no network'))
      getDefaultID.onSecondCall().rejects(new Error('no network'))
      getDefaultID.onThirdCall().resolves()

      const waiting = (ad as any)._waitForDefaultID()
      await vi.advanceTimersByTimeAsync(1000 + 2000)
      await waiting

      expect(getDefaultID).to.have.been.calledThrice
    })

    it('should start without an error once a network appears', async () => {
      vi.useFakeTimers()
      const { ad } = harness('_http._tcp', 1234)
      const getDefaultID = sinon.stub(ad as any, '_getDefaultID')
      getDefaultID.onFirstCall().rejects(new Error('no network'))
      getDefaultID.resolves()
      const advertiseHostname = sinon.stub(ad as any, '_advertiseHostname').resolves()
      sinon.stub(ad as any, '_advertiseService')
      const onError = sinon.spy()
      ad.on('error', onError)

      ad.start()
      await vi.advanceTimersByTimeAsync(1000)

      expect(advertiseHostname).to.have.been.calledOnce
      expect(onError).to.not.have.been.called
    })

    it('should stop retrying, without an error, when stopped', async () => {
      vi.useFakeTimers()
      const { ad } = harness('_http._tcp', 1234)
      const getDefaultID = sinon.stub(ad as any, '_getDefaultID').rejects(new Error('no network'))
      const onError = sinon.spy()
      ad.on('error', onError)

      ad.start()
      await vi.advanceTimersByTimeAsync(0)
      ad.stop()
      await vi.advanceTimersByTimeAsync(60 * 1000)

      expect(getDefaultID).to.have.been.calledOnce
      expect(onError).to.not.have.been.called
    })
  })

  describe('#_getDefaultID()', () => {
    it(
      'should set the default interface addresses based on answer',
      withDone((done) => {
        const { ad, networkInterface } = harness('_http._tcp', 1234)

        const packet = new Packet()
        packet.origin.address = '169.254.100.175'

        sinon.stub(packet, 'isLocal').returns(true)
        sinon.stub(packet, 'equals').returns(true)

        ;(ad as any)._getDefaultID().then(() => {
          expect((ad as any)._defaultAddresses).to.equal(INTERFACES['Ethernet'])
          done()
        })

        networkInterface.emit('query', packet)
      })
    )

    it(
      'should err out after 500ms with no answer',
      withDone((done) => {
        const { ad, networkInterface } = harness('_http._tcp', 1234)

        const packet_1 = new Packet()
        sinon.stub(packet_1, 'isLocal').returns(false)
        sinon.stub(packet_1, 'equals').returns(false)

        const packet_2 = new Packet()
        packet_2.origin.address = 'somehing.wrong'

        sinon.stub(packet_2, 'isLocal').returns(true)
        sinon.stub(packet_2, 'equals').returns(true)

        ;(ad as any)._getDefaultID().catch(() => done())

        networkInterface.emit('query', packet_1)
        networkInterface.emit('query', packet_2)
      })
    )
  })

  describe('#_advertiseHostname()', () => {
    it(
      'should start a Responder w/ the right records & interfaces',
      withDone((done) => {
        const { ad, responder } = harness('_http._tcp', 1234)

        const createResponder = sinon.mock().returns(responder)
        ;(ad as any).createResponder = createResponder

        ;(ad as any)._defaultAddresses = []

        const A = new ARecord({ name: 'A' })
        const AAAA = new AAAARecord({ name: 'AAAA', address: 'FE80::' })

        const makeRecords = sinon.stub(ad as any, '_makeAddressRecords')
        makeRecords.returns([AAAA])
        makeRecords.withArgs((ad as any)._defaultAddresses).returns([A])

        ;(ad as any)._advertiseHostname().then(() => done())

        const expected = [AAAA, AAAA, AAAA] // one per interfacae

        expect(createResponder).to.have.been.calledWith([A], expected)

        responder.emit('probingComplete') // <-- gets created with ^
      })
    )

    it('should handle rename events with _onHostRename', () => {
      const { ad, responder } = harness('_http._tcp', 1234)

      sinon.stub(ad as any, '_makeAddressRecords')
      sinon.stub(ad as any, '_onHostRename')

      ;(ad as any)._advertiseHostname()
      responder.emit('rename')

      expect((ad as any)._onHostRename).to.have.been.called
    })
  })

  describe('#_onHostRename()', () => {
    it('should update ad.hostname and emit the new target', () => {
      const { ad } = harness('_http._tcp', 1234, { host: 'Host' })
      const hostRenamed = sinon.spy()
      ad.on('hostRenamed', hostRenamed)

      ;(ad as any)._onHostRename('Host-2')

      expect(hostRenamed).to.have.been.calledOnceWith('Host-2.local.')
      expect(ad.hostname).to.equal('Host-2')
    })

    it('should advertise only the first label of a fully qualified host name', () => {
      const { ad } = harness('_http._tcp', 1234, { host: 'boat.example.com' })

      expect(ad.hostname).to.equal('boat')
    })

    it('should update the service responders SRV targets', () => {
      const { ad } = harness('_http._tcp', 1234, { host: 'Host' })

      const SRV = new SRVRecord({ name: 'SRV', target: 'Host' })

      const serviceResponder = Fake.Responder()
      serviceResponder.updateEach.yields(SRV)
      ;(ad as any)._serviceResponder = <any>serviceResponder
      ;(ad as any)._onHostRename('Host-2')

      expect(SRV.target).to.be.equal('Host-2.local.')
    })
  })

  describe('#_advertiseService()', () => {
    it('should start a Responder w/ the right records & interfaces', () => {
      const { ad, responder } = harness('_http._tcp', 1234)

      const createResponder = sinon.mock().returns(responder)
      ;(ad as any).createResponder = createResponder

      const SRV = new SRVRecord({ name: 'SRV' })
      ;(ad as any)._hostnameResponder = Fake.Responder()
      sinon.stub(ad as any, '_makeServiceRecords').returns([SRV])

      ;(ad as any)._advertiseService()

      expect(createResponder).to.have.been.calledWith([SRV])
    })

    it(
      'should listen to responder probingComplete event',
      withDone((done) => {
        const { ad, responder } = harness('_http._tcp', 1234)

        const createResponder = sinon.mock().returns(responder)
        ;(ad as any).createResponder = createResponder

        ;(ad as any)._hostnameResponder = Fake.Responder()
        sinon.stub(ad as any, '_makeServiceRecords').returns([])

        ad.on('active', done)

        ;(ad as any)._advertiseService()

        expect(createResponder).to.have.been.calledWith([])
        responder.emit('probingComplete') // <-- gets created with ^
      })
    )

    it('should listen to responder rename event', () => {
      const { ad, responder } = harness('_http._tcp', 1234, { name: 'Instance' })

      ;(ad as any)._hostnameResponder = Fake.Responder()
      sinon.stub(ad as any, '_makeServiceRecords').returns([])

      ad.on('instanceRenamed', function (instance) {
        expect(instance).to.equal('Instance (2)')
        expect(ad.instanceName).to.equal('Instance (2)')
      })

      ;(ad as any)._advertiseService()

      responder.emit('rename', 'Instance (2)')
    })
  })

  describe('#_makeAddressRecords()', () => {
    const IPv4s = [{ family: 'IPv4' as const, address: '123.123.123.123' }]
    const IPv6s = [
      { family: 'IPv6' as const, address: '::1' },
      { family: 'IPv6' as const, address: 'FE80::TEST' }
    ]

    it('should return A/NSEC with IPv4 only interfaces', () => {
      const { ad } = harness('_http._tcp', 1234)
      const records = (ad as any)._makeAddressRecords(IPv4s)

      expect(records).to.have.lengthOf(2)
      expect(records[0]).to.be.instanceOf(ARecord)
      expect(records[1]).to.be.instanceOf(NSECRecord)
      expect((records[1] as NSECRecord).existing).to.eql([1])
    })

    it('should return AAAA/NSEC with IPv6 only interfaces', () => {
      const { ad } = harness('_http._tcp', 1234)
      const records = (ad as any)._makeAddressRecords(IPv6s)

      expect(records).to.have.lengthOf(2)
      expect(records[0]).to.be.instanceOf(AAAARecord) // <-- only one
      expect(records[1]).to.be.instanceOf(NSECRecord)
      expect((records[1] as NSECRecord).existing).to.eql([28])
    })

    it('should return AAAA records for unique local and global addresses', () => {
      const { ad } = harness('_http._tcp', 1234)
      const records = (ad as any)._makeAddressRecords([
        ...IPv6s,
        { family: 'IPv6' as const, address: 'fd12:3456:789a::1' },
        { family: 'IPv6' as const, address: '2001:db8::1' },
        { family: 'IPv6' as const, address: 'fd00::99', internal: true }
      ])

      expect(records.map((r: AAAARecord) => r.address)).to.deep.equal([
        'FE80::TEST',
        'fd12:3456:789a::1',
        '2001:db8::1',
        undefined
      ])
    })

    it('should return A/AAAA/NSEC with IPv4/IPv6 interfaces', () => {
      const { ad } = harness('_http._tcp', 1234)
      const both = [...IPv4s, ...IPv6s]
      const records = (ad as any)._makeAddressRecords(both)

      expect(records).to.have.lengthOf(3)
      expect(records[0]).to.be.instanceOf(ARecord)
      expect(records[1]).to.be.instanceOf(AAAARecord) // <-- only one
      expect(records[2]).to.be.instanceOf(NSECRecord)
      expect((records[2] as NSECRecord).existing).to.eql([1, 28])
    })
  })

  describe('#_makeServiceRecords()', () => {
    it('should make SRV/TXT/PTR records', () => {
      const { ad } = harness('_http._tcp', 1234, { name: 'Instance', subtypes: ['_printer'] })

      const hostnameResponder = Fake.Responder()
      hostnameResponder.getRecords.returns([])

      const records = (ad as any)._makeServiceRecords(hostnameResponder)

      expect(records).to.have.lengthOf(6)

      expect(records[0]).to.be.instanceOf(SRVRecord)
      expect(records[0].name).to.equal('Instance._http._tcp.local.')

      expect(records[1]).to.be.instanceOf(TXTRecord)
      expect(records[1].name).to.equal('Instance._http._tcp.local.')

      expect(records[2]).to.be.instanceOf(NSECRecord)
      expect(records[2].name).to.equal('Instance._http._tcp.local.')

      expect(records[3]).to.be.instanceOf(PTRRecord)
      expect(records[3].name).to.equal('_http._tcp.local.')

      expect(records[4]).to.be.instanceOf(PTRRecord)
      expect(records[4].name).to.equal('_services._dns-sd._udp.local.')

      expect(records[5]).to.be.instanceOf(PTRRecord)
      expect(records[5].name).to.equal('_printer._sub._http._tcp.local.')
    })
  })

  describe('on every interface', () => {
    type StartCallback = (err: Error | undefined, state: 'started' | 'stopped') => void

    class FakeChild extends EventEmitter {
      hostname = 'host'
      started?: StartCallback
      start = sinon.spy((callback: StartCallback) => {
        this.started = callback
      })
      stop = sinon.spy((_force: boolean, callback?: () => void) => callback?.())
      updateTXT = sinon.spy()
      _interface: { id: string }

      constructor(public name: string) {
        super()
        this._interface = { id: name }
      }
    }

    function fanOut(options: AdvertisementOptions = {}) {
      const children: FakeChild[] = []
      const created: string[] = []

      class Advertisement extends RealAdvertisement {
        protected resolveNetworkInterface(_name?: string): NetworkInterface {
          return Fake.NetworkInterface()
        }

        protected createChild(name: string): RealAdvertisement {
          created.push(name)
          const child = new FakeChild(name)
          children.push(child)
          return <any>child
        }
      }

      return { ad: new Advertisement('_http._tcp', 1234, options), children, created }
    }

    it('should advertise on each interface with an external IPv4 address', () => {
      const { ad, created } = fanOut({ name: 'Boat' })

      ad.start()

      expect(created).to.deep.equal(['Ethernet', 'Wi-Fi'])
    })

    it('should advertise on interfaces with only a routable IPv6 address', () => {
      ;(Platform.getNetworkInterfaces as sinon.SinonStub).returns({
        ...INTERFACES,
        tun0: [{ ...INTERFACES['Ethernet']![0]!, address: '2001:db8::5' }],
        veth1: [{ ...INTERFACES['Ethernet']![0]!, address: 'fe80::1' }]
      })
      const { ad, created } = fanOut()

      ad.start()

      expect(created).to.deep.equal(['Ethernet', 'Wi-Fi', 'tun0'])
      ad.stop(true)
    })

    it('should use only the given interface', () => {
      const { ad, created } = fanOut({ interface: 'Wi-Fi' })

      ad.start()

      expect(created).to.be.empty
    })

    it('should call back once every interface has started', () => {
      const { ad, children } = fanOut()
      const callback = sinon.spy()

      ad.start(callback)
      children[0]!.started!(undefined, 'started')
      expect(callback).to.not.have.been.called

      children[1]!.started!(new Error('one interface failed'), 'stopped')
      expect(callback).to.have.been.calledOnceWith(undefined, 'started')
    })

    it('should emit active once', () => {
      const { ad, children } = fanOut()
      const active = sinon.spy()
      ad.on('active', active)

      ad.start()
      children.forEach((child) => child.emit('active'))

      expect(active).to.have.been.calledOnce
    })

    it('should take renames from its interfaces', () => {
      const { ad, children } = fanOut({ name: 'Boat' })
      const renamed = sinon.spy()
      ad.on('instanceRenamed', renamed)

      ad.start()
      children[1]!.emit('instanceRenamed', 'Boat (2)')
      children[1]!.hostname = 'host-2'
      children[1]!.emit('hostRenamed', 'host-2.local.')

      expect(renamed).to.have.been.calledWith('Boat (2)')
      expect(ad.instanceName).to.equal('Boat (2)')
      expect(ad.id).to.equal('Boat (2)._http._tcp.local.')
      expect(ad.hostname).to.equal('host-2')
    })

    it('should keep running while one interface has failed', () => {
      const { ad, children } = fanOut()
      const error = sinon.spy()
      ad.on('error', error)

      ad.start()
      children[0]!.emit('error', new Error('gone'))

      expect(error).to.not.have.been.called
      expect(ad.state).to.equal('started')
    })

    it('should fail once every interface has failed', () => {
      const { ad, children } = fanOut()
      const error = sinon.spy()
      const stopped = sinon.spy()
      ad.on('error', error)
      ad.on('stopped', stopped)

      ad.start()
      children.forEach((child) => child.emit('error', new Error('gone')))

      expect(error).to.have.been.calledOnce
      expect(stopped).to.have.been.calledOnce
      expect(ad.state).to.equal('stopped')
    })

    it('should pass TXT updates to each interface', () => {
      const { ad, children } = fanOut()

      ad.start()
      ad.updateTXT({ key: 'value' })

      children.forEach((child) => expect(child.updateTXT).to.have.been.calledWith({ key: 'value' }))
      expect(ad.txt).to.deep.equal({ key: 'value' })
    })

    it('should stop every interface, then emit stopped', () => {
      const { ad, children } = fanOut()
      const stopped = sinon.spy()
      const callback = sinon.spy()
      ad.on('stopped', stopped)

      ad.start()
      ad.stop(false, callback)

      children.forEach((child) => expect(child.stop).to.have.been.calledWith(false))
      expect(callback).to.have.been.calledOnce
      expect(stopped).to.have.been.calledOnce
      expect(ad.state).to.equal('stopped')
    })

    it('should wait for a network when there is none', () => {
      const interfaces = Platform.getNetworkInterfaces as sinon.SinonStub
      interfaces.returns({ Loopback: INTERFACES['Loopback'] })
      const { ad, children } = fanOut()
      const callback = sinon.spy()

      ad.start(callback)
      networkWatcher.check()
      expect(children).to.be.empty
      expect(callback).to.have.been.calledOnceWith(undefined, 'started')

      interfaces.returns(INTERFACES)
      networkWatcher.check()

      expect(children.map((child) => child.name)).to.deep.equal(['Ethernet', 'Wi-Fi'])
      ad.stop(true)
    })

    it('should follow interfaces that come and go', () => {
      const interfaces = Platform.getNetworkInterfaces as sinon.SinonStub
      const { ad, children } = fanOut()

      ad.start()
      networkWatcher.check()

      interfaces.returns({ Ethernet: INTERFACES['Ethernet'], Loopback: INTERFACES['Loopback'] })
      networkWatcher.check()
      expect(children[1]!.stop).to.have.been.calledWith(true)

      interfaces.returns(INTERFACES)
      networkWatcher.check()
      expect(children.map((child) => child.name)).to.deep.equal(['Ethernet', 'Wi-Fi', 'Wi-Fi'])
      expect(children[2]!.start).to.have.been.calledOnce
      expect(children[0]!.stop).to.not.have.been.called

      ad.stop(true)
    })

    it('should stop following interfaces once stopped', () => {
      const interfaces = Platform.getNetworkInterfaces as sinon.SinonStub
      interfaces.returns({ Loopback: INTERFACES['Loopback'] })
      const { ad, children } = fanOut()

      ad.start()
      ad.stop(true)
      interfaces.returns(INTERFACES)
      networkWatcher.check()

      expect(children).to.be.empty
    })

    it('should ignore its interfaces after a stop', () => {
      const { ad, children } = fanOut()
      const listener = sinon.spy()
      ad.on('active', listener)
      ad.on('error', listener)

      ad.start()
      ad.stop(true)
      children[0]!.emit('active')
      children[0]!.emit('error', new Error('late'))

      expect(listener).to.not.have.been.called
    })
  })
})
