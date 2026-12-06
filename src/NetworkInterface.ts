import * as dgram from 'dgram'
import type * as os from 'os'

import { Packet } from './Packet.js'
import { EventEmitter } from 'node:events'
import { ExpiringRecordCollection } from './ExpiringRecordCollection.js'
import { Mutex } from './Mutex.js'

import * as misc from './misc.js'
import { Platform } from './Platform.js'
import { debug } from './log.js'
import { NetworkPort } from './NetworkPort.js'
import { networkWatcher } from './NetworkWatcher.js'
import { ResourceRecord } from './ResourceRecord.js'

const MDNS_PORT = 5353
const MDNS_ADDRESS = { IPv4: '224.0.0.251', IPv6: 'FF02::FB' }

// Send failures that only mean the network is down or not reachable right now
// (cable out, WiFi lost, no route yet). Queries and responses repeat on their
// own, so these must not shut the interface down.
const TRANSIENT_SEND_ERRORS = new Set([
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'EHOSTDOWN',
  'EADDRNOTAVAIL',
  'ENOBUFS',
  'EPERM'
])

/**
 * Whether a unicast response may go to this address (RFC 6762, section 11):
 * loopback, link-local, the private ranges, or any address on a network one of
 * the host's interfaces is directly attached to, whatever its range.
 *
 * ::1, fe80::/10, fc00::/7
 * 127.0.0.0/8, 169.254.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
 */
function isLocal(ip: string) {
  // IPv6
  if (~ip.indexOf(':')) {
    return (
      /^::1$/.test(ip) ||
      /^fe80/i.test(ip) ||
      /^fc[0-9a-f]{2}/i.test(ip) ||
      /^fd[0-9a-f]{2}/i.test(ip) ||
      isOnLinkIPv6(ip)
    )
  }

  // IPv4
  const parts = ip.split('.').map((n) => parseInt(n, 10))

  return (
    parts[0] === 10 ||
    parts[0] === 127 ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    inSubnet(ipv4ToInt(ip), LINK_LOCAL) ||
    isOnLinkIPv4(ip)
  )
}

/** The addresses of every interface of the host in one family. */
function hostAddresses(family: 'IPv4' | 'IPv6') {
  return Object.values(Platform.getNetworkInterfaces())
    .flatMap((addrs) => addrs ?? [])
    .filter((addr) => addr.family === family && addr.netmask)
}

/** Whether an IPv4 address is on a network the host is directly attached to. */
function isOnLinkIPv4(ip: string) {
  const target = ipv4ToInt(ip)

  return hostAddresses('IPv4').some(({ address, netmask }) =>
    inSubnet(target, { network: ipv4ToInt(address), mask: ipv4ToInt(netmask) })
  )
}

/** Whether an IPv6 address is on a network the host is directly attached to. */
function isOnLinkIPv6(ip: string) {
  const target = ipv6ToBigInt(ip)

  return hostAddresses('IPv6').some(({ address, netmask }) => {
    const mask = ipv6ToBigInt(netmask)
    return (target & mask) === (ipv6ToBigInt(address) & mask)
  })
}

function isIPv4(ip: string) {
  return /(?:[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$)/.test(ip)
}

function ipv4ToInt(ip: string) {
  return ip.split('.').reduce((n, part) => ((n << 8) | parseInt(part, 10)) >>> 0, 0)
}

/** An IPv4 network as its address and netmask, both as unsigned 32-bit integers. */
interface Subnet {
  network: number
  mask: number
}

// Link-local hosts (no DHCP, direct cable) can sit on any interface.
const LINK_LOCAL: Subnet = { network: ipv4ToInt('169.254.0.0'), mask: ipv4ToInt('255.255.0.0') }

function inSubnet(ip: number, { network, mask }: Subnet) {
  return (ip & mask) >>> 0 === (network & mask) >>> 0
}

function ipv6ToBigInt(ip: string) {
  const [head = '', tail] = ip.split('%')[0]!.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]

  return groups.reduce((n, group) => (n << 16n) | BigInt(parseInt(group || '0', 16)), 0n)
}

/** An IPv6 network as its address and netmask. */
interface Subnet6 {
  network: bigint
  mask: bigint
}

/** The zone of a scoped IPv6 address ("fe80::1%eth0" -> "eth0"). */
function zoneOf(address: string) {
  return address.split('%')[1]
}

/** How an interface is named in an IPv6 scope: its name, on Windows its index. */
function scopeOf(name: string, addr: os.NetworkInterfaceInfo) {
  return process.platform === 'win32' && addr.family === 'IPv6' ? String(addr.scopeid) : name
}

function isExternalIPv6({ family, internal }: os.NetworkInterfaceInfo) {
  return family === 'IPv6' && !internal
}

function findInterfaceName(address: string) {
  const interfaces = Platform.getNetworkInterfaces()

  return Object.keys(interfaces).find((name) =>
    interfaces[name]?.some((addr) => addr.address === address)
  )
}

export class NetworkInterface extends EventEmitter {
  /**
   * Maps interface names to a previously created NetworkInterfaces
   */
  private static active: Record<string, NetworkInterface> = {}

  constructor(name?: string, address?: string) {
    super()

    // One interface is shared by every advertisement, browser, query and
    // response on it, so its listener count grows with the host's services.
    this.setMaxListeners(0)

    // [debug]: Creating new NetworkInterface on '${this._id}'

    this._id = name || 'INADDR_ANY'
    this._named = !!name
    this._multicastAddr = address

    // incoming / outgoing records
    this.cache = new ExpiringRecordCollection([], `${this._id}'s cache`)
    this._history = new ExpiringRecordCollection([], `${this._id}'s history`)

    this._buffers = []
  }

  get id() {
    return this._id
  }
  protected _id: string
  private _usingMe: number = 0
  protected _isBound = false
  protected _sockets: dgram.Socket[] = []
  private _mutex = new Mutex()
  private _named: boolean
  private _multicastAddr?: string
  private _subnets: Subnet[] = []
  private _subnets6: Subnet6[] = []
  private _addressSnapshot = ''
  private _networkHandler = () => this._onNetworkChange()
  cache: ExpiringRecordCollection
  private _history: ExpiringRecordCollection

  /**
   * outgoing packet buffers (debugging)
   */
  private _buffers: never[] = []

  /**
   * Creates/returns NetworkInterfaces from a name or address of interface.
   * Active interfaces get reused.
   *
   * @static
   *
   * Ex:
   * > const interfaces = NetworkInterface.get('eth0');
   * > const interfaces = NetworkInterface.get('111.222.333.444');
   *
   * @param  {string} arg
   * @return {NetworkInterface}
   */
  static get(specific = '') {
    // doesn't set a specific multicast send address
    if (!specific) {
      if (!NetworkInterface.active.any) {
        NetworkInterface.active.any = new NetworkInterface()
      }

      return NetworkInterface.active.any
    }

    // sets multicast send address
    let name: string | undefined
    let address: string | undefined

    // arg is an IP address
    if (isIPv4(specific)) {
      name = findInterfaceName(specific)
      address = specific
      // arg is the name of an interface
    } else {
      if (!Platform.getNetworkInterfaces()[specific]) {
        throw new Error(`Can't find an interface named '${specific}'`)
      }

      name = specific
      const addresses = Platform.getNetworkInterfaces()[name] ?? []
      address = addresses.find((a) => a.family === 'IPv4')?.address

      if (!address && !addresses.some(isExternalIPv6)) {
        throw new Error(`Interface matching '${specific}' not found`)
      }
    }

    if (!name) {
      throw new Error(`Interface matching '${specific}' not found`)
    }

    if (!NetworkInterface.active[name]) {
      NetworkInterface.active[name] = new NetworkInterface(name, address)
    }

    return NetworkInterface.active[name]
  }

  /**
   * Returns the name of the loopback interface (if there is one)
   * @static
   */
  static getLoopback() {
    const interfaces = Platform.getNetworkInterfaces()

    return Object.keys(interfaces).find((name) => {
      const addresses = interfaces[name]
      return addresses?.every((address) => address.internal)
    })
  }

  /**
   * Binds each address the interface uses to the multicast address/port
   * Increments `this._usingMe` to keep track of how many browsers/advertisements
   * are using it.
   */
  bind() {
    return new Promise<void>((resolve, reject) => {
      this._usingMe++

      // prevent concurrent binds:
      this._mutex.lock((unlock) => {
        if (this._isBound) {
          unlock()
          resolve()
          return
        }

        // create & bind socket
        this._bindSocket()
          .then(() => {
            // [debug]: Interface ${this._id} now bound;
            this._isBound = true
            this._addressSnapshot = this._ownAddresses()
            networkWatcher.subscribe(this._networkHandler)
            unlock()
            resolve()
          })
          .catch((err) => {
            this._usingMe--
            // console.error(`NetworkInterface: Failure when binding socket:`);
            // console.error(err);
            reject(err)
            unlock()
          })
      })
    })
  }

  protected createSocket(type: dgram.SocketType) {
    //console.log(`Creating socket...`);
    // IPv6-only, so IPv4 group traffic is not received twice as mapped addresses
    return dgram.createSocket({ type, reuseAddr: true, ipv6Only: type === 'udp6' })
  }

  protected _bindSocket() {
    let isPending = true

    const promise = new Promise<void>((resolve, reject) => {
      const socket = this.createSocket('udp4')

      socket.on('error', (err) => {
        if (isPending) reject(err)
        else this._onError(err)
      })

      socket.on('close', () => {
        this._onError(new Error('Socket closed unexpectedly'))
      })

      socket.on('message', (msg, rinfo) => {
        this._onMessage(msg, rinfo)
      })

      socket.on('listening', () => {
        // Make sure loopback is set to ensure we can communicate with any other
        // responders on the same machine. IP_MULTICAST_LOOP might default to
        // true so this may be redundant on some platforms.
        socket.setMulticastLoopback(true)
        socket.setTTL(255)

        this._followAddress()
        this._joinGroup(socket)

        this._sockets.push(socket)
        resolve()
      })

      socket.bind({ address: '0.0.0.0', port: MDNS_PORT })
    })

    return promise
      .then(() => {
        isPending = false
      })
      .then(() => this._bindSocket6())
  }

  /**
   * Adds an IPv6 socket on ff02::fb beside the IPv4 one. Hosts and containers
   * without IPv6 are common, so if it cannot be opened the interface runs on
   * IPv4 alone, and an error on it later closes only this socket.
   */
  protected _bindSocket6() {
    return new Promise<void>((resolve) => {
      let socket: dgram.Socket
      let isPending = true

      const unavailable = (err: unknown) => {
        isPending = false
        debug(`${this._id}: no IPv6 socket: ${String(err)}`)
        resolve()
      }

      try {
        socket = this.createSocket('udp6')
      } catch (err) {
        unavailable(err)
        return
      }

      const close = () => {
        socket.removeAllListeners()
        try {
          socket.close()
        } catch {
          // already closed
        }
      }

      socket.on('error', (err) => {
        if (isPending) {
          close()
          unavailable(err)
          return
        }
        debug(`${this._id}: IPv6 socket closed: ${String(err)}`)
        this._sockets = this._sockets.filter((s) => s !== socket)
        close()
      })

      socket.on('close', () => {
        this._sockets = this._sockets.filter((s) => s !== socket)
      })

      socket.on('message', (msg, rinfo) => this._onMessage(msg, rinfo))

      socket.on('listening', () => {
        isPending = false
        socket.setMulticastLoopback(true)
        socket.setMulticastTTL(255)

        this._joinGroup(socket)
        this._sockets.push(socket)
        resolve()
      })

      try {
        socket.bind({ address: '::', port: MDNS_PORT })
      } catch (err) {
        close()
        unavailable(err)
      }
    })
  }

  /**
   * A named interface keeps its address while the interface has it, and takes
   * the interface's new IPv4 address when it changed (new DHCP lease, a
   * reconnect). Instances are kept per name, so this also refreshes an
   * interface that was stopped and bound again.
   */
  private _followAddress() {
    if (!this._named) return

    const ipv4 = (Platform.getNetworkInterfaces()[this._id] ?? []).filter(
      (addr) => addr.family === 'IPv4'
    )

    if (!ipv4.some((addr) => addr.address === this._multicastAddr)) {
      this._multicastAddr = ipv4[0]?.address
    }
  }

  /**
   * Sends multicast out of a named interface and joins the mDNS group: a named
   * interface on its own address, the shared one on every IPv4 address of the
   * host. Joining again is harmless, so this also runs when addresses change.
   */
  private _joinGroup(socket: dgram.Socket) {
    this._subnets6 = this._ownSubnets6()

    if (socket.address().family === 'IPv6') {
      this._joinGroup6(socket)
      return
    }

    if (this._multicastAddr) {
      try {
        socket.setMulticastInterface(this._multicastAddr)
      } catch (err) {
        debug(`Could not send from ${this._multicastAddr}: ${String(err)}`)
      }
    }

    const own = this._multicastAddr ? [this._multicastAddr] : []
    const addresses = this._named
      ? own
      : Object.values(Platform.getNetworkInterfaces())
          .flatMap((addrs) => addrs ?? [])
          .filter((addr) => addr.family === 'IPv4')
          .map((addr) => addr.address)

    this._subnets = this._ownSubnets()

    ;[...new Set(addresses)].forEach((address) => {
      try {
        socket.addMembership(MDNS_ADDRESS.IPv4, address)
      } catch (err) {
        // EADDRINUSE: the group is already joined on this interface
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          debug(`Could not add membership on ${address}: ${String(err)}`)
        }
      }
    })
  }

  /**
   * The IPv6 counterpart: a named interface sends from and joins on its own
   * scope, the shared one joins on every interface with an external IPv6
   * address.
   */
  private _joinGroup6(socket: dgram.Socket) {
    const interfaces = Platform.getNetworkInterfaces()
    const names = this._named ? [this._id] : Object.keys(interfaces)

    const scopes = names.flatMap((name) => {
      const addr = (interfaces[name] ?? []).find(isExternalIPv6)
      return addr ? [scopeOf(name, addr)] : []
    })

    if (this._named && scopes[0]) {
      try {
        socket.setMulticastInterface(`::%${scopes[0]}`)
      } catch (err) {
        debug(`Could not send IPv6 from ${this._id}: ${String(err)}`)
      }
    }

    scopes.forEach((scope) => {
      try {
        socket.addMembership(MDNS_ADDRESS.IPv6, `::%${scope}`)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          debug(`Could not add IPv6 membership on ${scope}: ${String(err)}`)
        }
      }
    })
  }

  /** The addresses this interface answers for, compared to notice a change. */
  private _ownAddresses() {
    const interfaces = Platform.getNetworkInterfaces()
    const own = this._named ? { [this._id]: interfaces[this._id] } : interfaces

    return JSON.stringify(own)
  }

  /**
   * Follows the host's network: joins the group on new addresses and, when
   * this interface's addresses changed, emits `networkChange` so its users
   * announce and ask again.
   *
   * @emits 'networkChange'
   */
  private _onNetworkChange() {
    if (!this._isBound) return

    this._followAddress()
    this._sockets.forEach((socket) => this._joinGroup(socket))

    const addresses = this._ownAddresses()
    if (addresses === this._addressSnapshot) return

    this._addressSnapshot = addresses
    this.emit('networkChange')
  }

  /**
   * The IPv4 networks of a named interface, from its addresses and netmasks.
   * Empty for the shared interface, which takes packets from every network.
   */
  private _ownSubnets(): Subnet[] {
    if (!this._named) return []

    const own = (Platform.getNetworkInterfaces()[this._id] ?? [])
      .filter((addr) => addr.family === 'IPv4')
      .map((addr) => ({
        network: ipv4ToInt(addr.address),
        mask: ipv4ToInt(addr.netmask || '255.255.255.255')
      }))

    return own.length ? [...own, LINK_LOCAL] : []
  }

  /**
   * Whether a packet from this address belongs to this interface. Sockets on
   * the mDNS port receive the group's packets from every interface of the
   * host, so a named interface keeps only those from its own networks.
   */
  private _isFromOwnNetwork(address: string) {
    if (!this._named) return true

    if (isIPv4(address)) {
      const ip = ipv4ToInt(address)
      return this._subnets.some((subnet) => inSubnet(ip, subnet))
    }

    // a link-local origin names the interface it arrived on
    const zone = zoneOf(address)
    if (zone !== undefined) return this._isOwnZone(zone)

    const ip = ipv6ToBigInt(address)
    return this._subnets6.some(({ network, mask }) => (ip & mask) === (network & mask))
  }

  private _isOwnZone(zone: string) {
    const own = Platform.getNetworkInterfaces()[this._id] ?? []
    return zone === this._id || own.some((addr) => String(addr.scopeid) === zone)
  }

  /** The IPv6 networks of a named interface, for origins that carry no zone. */
  private _ownSubnets6(): Subnet6[] {
    if (!this._named) return []

    return (Platform.getNetworkInterfaces()[this._id] ?? [])
      .filter((addr) => addr.family === 'IPv6' && addr.netmask)
      .map((addr) => ({
        network: ipv6ToBigInt(addr.address),
        mask: ipv6ToBigInt(addr.netmask)
      }))
  }

  /**
   * Handles incoming messages.
   *
   * @emtis 'answer' w/ answer packet
   * @emtis 'probe' w/ probe packet
   * @emtis 'query' w/ query packet
   *
   * @param  {Buffer} msg
   * @param  {object} origin
   */
  _onMessage(msg: Buffer, origin: dgram.RemoteInfo) {
    // if (debug.verbose.isEnabled) {
    //     // [debug.verbose]: Incoming message on interface ${this._id} from ${origin.address}:${origin.port} \n\n${hex.view(msg)}\n\n
    // }

    if (!this._isFromOwnNetwork(origin.address)) return

    const packet = this.createPacket(msg, origin)

    // if (debug.isEnabled) {
    //     const index = this._buffers.findIndex(buf => msg.equals(buf));
    //     const { address, port } = origin;

    //     if (index !== -1) {
    //         this._buffers.splice(index, 1); // remove buf @index
    //         // [debug]: ${address}:${port} -> ${this._id} *** Ours: \n\n<-- ${packet}\n\n;
    //     } else {
    //         // [debug]: ${address}:${port} -> ${this._id} \n\n<-- ${packet}\n\n;
    //     }
    // }

    if (!packet.isValid()) return // [debug]: Bad packet, ignoring;

    // must silently ignore responses where source UDP port is not 5353
    if (packet.isAnswer() && origin.port === 5353) {
      this._addToCache(packet)
      this.emit('answer', packet)
    }

    if (packet.isProbe() && origin.port === 5353) {
      this.emit('probe', packet)
    }

    if (packet.isQuery()) {
      this.emit('query', packet)
    }
  }

  protected createPacket(msg: Buffer, origin: dgram.RemoteInfo) {
    return new Packet(msg, origin)
  }

  /**
   * Adds records from incoming packet to interface cache. Also flushes records
   * (sets them to expire in 1s) if the cache flush bit is set.
   */
  _addToCache(packet: Packet) {
    // [debug]: Adding records to interface (${this._id}) cache

    const incomingRecords = [...packet.answers, ...packet.additionals]

    incomingRecords.forEach((record) => {
      if (record.isUnique) this.cache.flushRelated(record)
      this.cache.add(record)
    })
  }

  hasRecentlySent(record: ResourceRecord, range = 1) {
    return this._history.hasAddedWithin(record, range)
  }

  /**
   * Send the packet on each socket for this interface.
   * If no unicast destination address/port is given the packet is sent to the
   * multicast address/port.
   */
  send(packet: Packet, destination?: NetworkPort, callback?: () => void) {
    if (!this._isBound) {
      //console.error(`[debug]: Interface not bound yet, can't send;`);
      callback?.()
      return
    }

    if (packet.isEmpty()) {
      //console.error(`[debug]: Packet is empty, not sending`);
      callback?.()
      return
    }

    if (destination && !isLocal(destination.address)) {
      //console.error(`[debug]: Destination ${destination.address} not on a local network, not sending`);
      callback?.()
      return
    }

    if (packet.isAnswer() && !destination) {
      //console.error(`[debug.verbose]: Adding outgoing multicast records to history`);
      this._history.addEach([...packet.answers, ...packet.additionals])
    }

    const done = callback && misc.after_n(callback, this._sockets.length)
    const buf = packet.toBuffer()

    // send packet on each socket
    this._sockets.forEach((socket) => {
      const family = socket.address().family
      const port = destination ? destination.port : MDNS_PORT
      const address = destination ? destination.address : MDNS_ADDRESS[<'IPv4' | 'IPv6'>family]

      // don't try to send to IPv4 on an IPv6 & vice versa
      if (
        (destination && family === 'IPv4' && !isIPv4(address)) ||
        (destination && family === 'IPv6' && isIPv4(address))
      ) {
        //console.error(`[debug]: Mismatched sockets, (${family} to ${destination.address}), skipping`);
        return
      }

      // the outgoing list _should_ only have a few at any given time
      // but just in case, make sure it doesn't grow indefinitely
      //if (debug.isEnabled && this._buffers.length < 10) this._buffers.push(buf);

      // [debug]: ${this._id} (${family}) -> ${address}:${port}\n\n--> ${packet}\n\n

      socket.send(buf, 0, buf.length, port, address, (err) => {
        if (!err) {
          done?.()
          return
        }

        const code = (err as NodeJS.ErrnoException).code ?? ''

        if (TRANSIENT_SEND_ERRORS.has(code)) {
          debug(`${this._id}: could not send to ${address}: ${code}`)
          done?.()
          return
        }

        // any other error goes to the handler:
        if (code !== 'EMSGSIZE') {
          this._onError(err)
          return
        }

        // split big packets up and resend:
        // [debug]: Packet too big to send, splitting;

        packet.split().forEach((half) => {
          this.send(half, destination, callback)
        })
      })
    })
  }

  /**
   * Browsers/Advertisements use this instead of using stop()
   */
  stopUsing() {
    this._usingMe--
    if (this._usingMe <= 0) this.stop()
  }

  stop() {
    // [debug]: Shutting down ${this._id}...;

    networkWatcher.unsubscribe(this._networkHandler)

    this._sockets.forEach((socket) => {
      socket.removeAllListeners() // do first to prevent close events
      try {
        //console.log(`Closing socket...`);
        socket.close()
      } catch (e) {
        // console.error(`Error closing socket:`);
        // console.error(e);
        /**/
      }
    })

    this.cache.clear()
    this._history.clear()

    this._usingMe = 0
    this._isBound = false
    this._sockets = []
    this._buffers = []

    // [debug]: Done.;
  }

  protected _onError(err: Error) {
    // [debug]: ${this._id} had an error: ${err}\n${err.stack};

    this.stop()
    this.emit('error', err)
  }
}
