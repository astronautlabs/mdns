import * as misc from './misc.js'
import * as validate from './validate.js'
import { ServiceType } from './ServiceType.js'
import { EventEmitter } from 'node:events'
import {
  AAAARecord,
  ARecord,
  NSECRecord,
  PTRRecord,
  ResourceRecord,
  SRVRecord,
  TXTRecord
} from './ResourceRecord.js'
import { QueryRecord } from './QueryRecord.js'
import { Packet } from './Packet.js'
import { sleep } from './sleep.js'

import { Responder } from './Responder.js'
import { NetworkInterface } from './NetworkInterface.js'

import { RType } from './constants.js'
import { Address } from './Address.js'
import { Platform } from './Platform.js'
import { debug } from './log.js'
import { networkWatcher } from './NetworkWatcher.js'

const STATE = { STOPPED: 'stopped', STARTED: 'started' } as const

const DEFAULT_ROUTE_TIMEOUT_MS = 500
const DEFAULT_ROUTE_RETRY_MIN_MS = 1000
const DEFAULT_ROUTE_RETRY_MAX_MS = 30 * 1000

/** Rejects a start that was superseded by stop() or a restart; never reported. */
class Cancelled extends Error {}

/**
 * Options for the Advertisement constructor.
 */
export interface AdvertisementOptions {
  /**
   * The instance name to use. In a fully qualified domain, this is `Instance` in
   * `Instance._service._protocol.local`. If the instance name is already in use on the
   * local network, it will be automatically renamed (for instance "MyInstance" might become
   * "MyInstance (1)" or "MyInstance (2)").
   */
  name?: string

  /**
   * The hostname to use for the advertisement. When not provided, this is the OS' hostname.
   * Only its first label is used, so `boat`, `boat.local` and `boat.example.com` all
   * advertise `boat.local`. Your service will be advertised on this hostname via a
   * SRV record, and the hostname resolution record itself will be automatically advertised
   * based on the network interface in use (A/AAAA).
   */
  host?: string

  /**
   * Optional TXT record key/value pairs to include with the service advertisement. These can
   * be used to provide short metadata values that other clients can read and act on.
   */
  txt?: misc.TXTData

  /**
   * Define zero or more subtypes for this advertisement. Subtypes are used to differentiate the
   * "role" of a specific service when the service name itself is too generic. For instance, if
   * you are advertising an HTTP server, you can certainly advertise MyServer._http._tcp, but if
   * that HTTP server is the administration interface of a printer, you may wish to advertise it
   * with a subtype of "_printer", so that browsers can look for printer-specific HTTP services.
   *
   * Browsers can then use "_printer._sub._http._tcp" to find your service.
   */
  subtypes?: string[]

  /**
   * Which network interface you wish to advertise on. When left blank, the advertisement runs
   * on every interface with an IPv4 address, each answering with its own addresses.
   */
  interface?: string

  /**
   * Time To Live (TTL) to use for the hostname record (A/AAAA). Defaults to 120 seconds.
   */
  hostTTL?: number

  /**
   * Time to Live (TTL) to use for the service record(s) (NSEC/SRV/TXT). Defaults to 120 seconds.
   */
  serviceTTL?: number
}

/**
 * Provides the ability to advertise a service over mDNS/DNS-SD for discovery by other devices.
 * - Use `start()` to advertise the service. Browsers will interpret this as `serviceUp`.
 * - Use `stop()` to end the advertisement. Browsers will interpret this as `serviceDown`.
 * - Listen for the `active` event to know when the service is visible to other clients.
 * - Listen for the `instanceRenamed` event to know when a conflict occurs which will cause the
 *   mDNS name of your advertised service to change to solve the conflict.
 * - Listen for the `stopped` event to know when this advertisement has been stopped.
 * - Listen for errors with the `error` event.
 */
export class Advertisement extends EventEmitter {
  /**
   * Creates a new Advertisement. You can then start the advertisement with `start()`.
   *
   * @param type type of service to advertise
   * @param port The port to advertise. This should be the port that your service is available
   *             on the local host.
   * @param options The options to use for the advertisement. Of particular note is the the `interface`
   *                option which should be used if your service is not listening on all interfaces.
   */
  constructor(
    type: ConstructorParameters<typeof ServiceType>[0] | ServiceType,
    port: number,
    options: AdvertisementOptions = {}
  ) {
    super()

    // convert argument ServiceType to validate it (might throw)
    const serviceType = !(type instanceof ServiceType) ? new ServiceType(type) : type

    // validate other inputs (throws on invalid)
    validate.port(port)

    if (options.txt) validate.txt(options.txt)
    if (options.name) validate.label(options.name, 'Instance')
    if (options.host) validate.label(options.host, 'Hostname')

    this._type = serviceType
    this._options = options
    this.serviceName = serviceType.name
    this.protocol = serviceType.protocol
    this.subtypes = options.subtypes ? options.subtypes : serviceType.subtypes
    this.port = port
    this._instanceName = options.name || misc.hostname()
    this._hostname = options.host ? misc.hostLabel(options.host) : misc.hostname()
    this._txt = options.txt || {}

    this._tld = 'local'

    this._id = misc.fqdn(this._instanceName, this.serviceName, this.protocol, 'local')
    //console.log(`[debug]: Creating new advertisement for "${this._id}" on ${port}`);

    this._state = STATE.STOPPED
    this._interface = this.resolveNetworkInterface(options.interface)
    this._hostTTL = options.hostTTL || this._hostTTL
    this._serviceTTL = options.serviceTTL || this._serviceTTL
  }

  get id() {
    return this._id
  }

  /**
   * Retrieve the TXT record's key/value pairs. Use updateTxt() to change these.
   */
  get txt() {
    return Object.assign(this._txt)
  }

  /**
   * Retrieve the current instance name for this advertisement. This may differ from
   * what was requested when the Advertisement was constructed if there were conflicts
   * with other advertisements on the network.
   */
  get instanceName() {
    return this._instanceName
  }

  /**
   * The hostname which this service advertisement points to. This value may differ
   * from the hostname requested when the Advertisement was constructed if there was
   * a conflict with another device on the network.
   */
  get hostname() {
    return this._hostname
  }

  /**
   * The top level domain for this advertisement. Generally this is always "local".
   */
  get tld() {
    return this._tld
  }

  /**
   * The state of this advertisement. Is "started" if the advertisement is ongoing,
   * is "stopped" if the advertisement has been stopped, and is undefined if the
   * advertisement has never been started or stopped.
   */
  get state() {
    return this._state
  }

  /**
   * The Time To Live (TTL) for the automatically advertised hostname record.
   * Defaults to 120 seconds. Can be changed when the Advertisement is constructed.
   */
  get hostTTL() {
    return this._hostTTL
  }

  /**
   * The Time To Live (TTL) for the service records (NSEC/SRV/TXT).
   * Defaults to 120 seconds. Can be changed when the Advertisement is constructed.
   */
  get serviceTTL() {
    return this._serviceTTL
  }

  /**
   * The service name for this advertisement. For example, this could be "_http" to
   * advertise as an HTTP server using the conventional service name, or perhaps "_googlecast"
   * when implementing a Google Cast compatible device.
   */
  readonly serviceName: string

  /**
   * The protocol for this advertisement. Typically this is "_tcp" or "_udp", but it could
   * be something else.
   */
  readonly protocol: string

  /**
   * The subtypes being advertised. Subtypes allow browsers to differentiate between servers that
   * offer a particular kind of service based on what the service is for. For instance you might advertise
   * a printer's administration panel web server with the "_printer" subtype. Browsers can then find
   * printer-specific web page services in the domain "_printer._sub._http._tcp".
   */
  readonly subtypes: string[]

  /**
   * The port that the advertised service is running on.
   */
  readonly port: number

  private _type: ServiceType
  private _options: AdvertisementOptions
  private _instanceName: string
  private _hostname: string
  private _tld: string
  private _state: 'started' | 'stopped'
  private _hostTTL = 120
  private _serviceTTL = 120
  private _txt: misc.TXTData
  private _id: string
  private _interface: NetworkInterface
  private _hostnameResponder: Responder | null = null
  private _serviceResponder: Responder | null = null
  private _defaultAddresses: Address[] = []
  private _fannedOut = false
  private _usingInterface = false
  private _active = false
  private _networkChangeHandler?: () => void
  private _children: Advertisement[] = []

  /**
   * Starts advertisement
   *
   * In order:
   *   - bind interface to multicast port
   *   - make records and advertise this.hostname
   *   - make records and advertise service
   *
   * If the given hostname is already taken by someone else (not including
   * bonjour/avahi on the same machine), the hostname is automatically renamed
   * following the pattern:
   * host -> host-2
   *
   * Services aren't advertised until the hostname has been properly advertised
   * because a service needs a host. Service instance names (this.instanceName)
   * have to be unique and get renamed automatically the same way.
   *
   * @param {Function} [callback]
   * @return {this}
   */
  start(callback?: (err: Error | undefined, state: 'started' | 'stopped') => void) {
    if (this._state === STATE.STARTED) {
      //console.log(`[debug]: Advertisement already started!`);
      return this
    }

    //console.log(`[debug]: Starting advertisement "${this._id}"`);
    this._state = STATE.STARTED

    if (this.perInterface()) {
      this._startOn(callback)
      return this
    }

    // restart probing process when waking from sleep
    sleep.on('wake', (this._restartHandler = () => this._restart()))

    this._usingInterface = true

    // announce the new addresses when the interface's addresses change
    this._interface.on('networkChange', (this._networkChangeHandler = () => this._restart()))

    // treat interface errors as fatal
    this._interface.once('error', (this._onErrorHandler = (err) => this._onError(err)))

    this._interface
      .bind()
      .then(() => this._waitForDefaultID())
      .then(() => this._advertiseHostname())
      .then(() => this._advertiseService())
      .catch((err) => (err instanceof Cancelled ? undefined : this._onError(err)))
      .then((err) => {
        if (callback) {
          return callback(err || undefined, this._state)
        }
      })

    return this
  }

  /**
   * Stops advertisement
   *
   * Advertisement can do either a clean stop or a forced stop. A clean stop will
   * send goodbye records out so others will know the service is going down. This
   * takes ~1s. Forced goodbyes shut everything down immediately w/o goodbyes.
   *
   * `this._shutdown()` will deregister the advertisement. If the advertisement was
   * the only thing using the interface it will shut down too.
   *
   * @emits 'stopped'
   *
   * @param forceImmediate When true, ends the advertisement immediately without sending a Goodbye message.
   *                       This may cause the advertisement to remain active on browsers longer than desired,
   *                       but will cause all network activity to cease immediately.
   * @param callback       Called when the stop is completed.
   */
  stop(forceImmediate = false, callback?: () => void) {
    //console.log(`[debug]: Stopping advertisement "${this._id}"...`);
    this._state = STATE.STOPPED

    if (this._fannedOut) {
      this._stopChildren(forceImmediate, callback)
      return
    }
    this._run++
    this._cancelRetry()

    const shutdown = () => {
      this._hostnameResponder = null
      this._serviceResponder = null

      if (this._queryHandler) this._interface.off('query', this._queryHandler)
      if (this._onErrorHandler) this._interface.off('error', this._onErrorHandler)
      if (this._restartHandler) sleep.off('wake', this._restartHandler)
      if (this._networkChangeHandler)
        this._interface.off('networkChange', this._networkChangeHandler)

      // A second stop must not release the shared interface for its other users.
      if (this._usingInterface) this._interface.stopUsing()
      this._usingInterface = false
      //console.log(`[debug]: Stopped.`);

      callback?.()
      this.emit('stopped')
    }

    // If doing a clean stop, responders need to send goodbyes before turning off
    // the interface. Depending on when the advertisment was stopped, it could
    // have one, two, or no active responders that need to send goodbyes
    let numResponders = 0
    if (this._serviceResponder) numResponders++
    if (this._hostnameResponder) numResponders++

    const done = misc.after_n(shutdown, numResponders)

    // immediate shutdown (forced or if there aren't any active responders)
    // or wait for goodbyes on a clean shutdown
    if (forceImmediate || !numResponders) {
      this._serviceResponder?.stop()
      this._hostnameResponder?.stop()
      shutdown()
    } else {
      this._serviceResponder?.goodbye(done)
      this._hostnameResponder?.goodbye(done)
    }
  }

  /**
   * Replaces the advertisement's TXT record with the given key/pair values.
   * @param values The key/value pairs to use
   */
  updateTXT(values: misc.TXTData) {
    // validates txt first, will throw validation errors on bad input
    validate.txt(values)

    if (this._fannedOut) {
      this._txt = values
      this._children.forEach((child) => child.updateTXT(values))
      return
    }

    if (this._serviceResponder == null) {
      //console.log(`[debug] ServiceResponder not ready`);
      return
    }

    this._txt = values

    // make sure responder handles network requests in event loop before updating
    // (otherwise could have unintended record conflicts)
    setImmediate(() => {
      this._serviceResponder?.updateEach(RType.TXT, (record) => {
        ;(<TXTRecord>record).txtRaw = misc.makeRawTXT(values)
        ;(<TXTRecord>record).txt = misc.makeReadableTXT(values)
      })
    })
  }

  /**
   * Runs one advertisement per interface, so each network hears it from its
   * own interface with that interface's addresses, and follows interfaces
   * that come and go. Renames and the first `active` are passed on; an error
   * stops only its interface, and the advertisement fails only once every
   * interface has. Without any network it waits for one.
   */
  private _startOn(callback?: (err: Error | undefined, state: 'started' | 'stopped') => void) {
    const names = this.interfaceNames()
    const failures: Error[] = []

    this._fannedOut = true
    this._active = false
    this._children = []
    networkWatcher.subscribe(this._interfacesHandler)

    const finished = misc.after_n(() => {
      const failed = names.length > 0 && failures.length === names.length
      callback?.(failed ? failures[0] : undefined, this._state)
    }, names.length)

    if (!names.length) finished()

    names.forEach((name) =>
      this._addChild(name, (err) => {
        if (err) failures.push(err)
        finished()
      })
    )
  }

  private _interfacesHandler = () => this._onInterfacesChange()

  private _onInterfacesChange() {
    if (!this._fannedOut) return

    const names = this.interfaceNames()
    const gone = this._children.filter((child) => !names.includes(child._interface.id))
    const running = this._children.map((child) => child._interface.id)

    this._children = this._children.filter((child) => !gone.includes(child))
    // its interface is gone, so goodbyes could not go out on it anyway
    gone.forEach((child) => child.stop(true))

    names.filter((name) => !running.includes(name)).forEach((name) => this._addChild(name))
  }

  private _addChild(
    name: string,
    onStarted?: (err: Error | undefined, state: 'started' | 'stopped') => void
  ) {
    const child = this.createChild(name)
    const current = () => this._children.includes(child)

    child.on('active', () => {
      if (!current() || this._active) return
      this._active = true
      this.emit('active')
    })

    child.on('instanceRenamed', (instance: string) => {
      if (!current()) return
      this._instanceName = instance
      this._id = misc.fqdn(instance, this.serviceName, this.protocol, this._tld)
      this.emit('instanceRenamed', instance)
    })

    child.on('hostRenamed', (target: string) => {
      if (!current()) return
      this._hostname = child.hostname
      this.emit('hostRenamed', target)
    })

    child.on('error', (err: Error) => {
      if (!current()) return
      this._children = this._children.filter((c) => c !== child)
      debug(`Advertising "${this._id}" on ${name} failed: ${String(err)}`)

      if (!this._children.length) {
        this._state = STATE.STOPPED
        this._fannedOut = false
        networkWatcher.unsubscribe(this._interfacesHandler)
        this.emit('stopped')
        this.emit('error', err)
      }
    })

    this._children.push(child)
    child.start(onStarted)
  }

  private _stopChildren(forceImmediate: boolean, callback?: () => void) {
    const children = this._children
    this._children = []
    this._fannedOut = false
    networkWatcher.unsubscribe(this._interfacesHandler)

    const done = misc.after_n(() => {
      callback?.()
      this.emit('stopped')
    }, children.length)

    if (!children.length) done()
    children.forEach((child) => child.stop(forceImmediate, done))
  }

  /** Whether this advertisement runs on every interface, not on a given one. */
  protected perInterface() {
    return !this._options.interface
  }

  /**
   * The interfaces an advertisement without a given interface runs on: those
   * with an external IPv4 address or a routable IPv6 one. Link-local IPv6
   * alone does not count, as every virtual interface of containers has it.
   */
  protected interfaceNames() {
    const interfaces = Platform.getNetworkInterfaces()

    return Object.keys(interfaces).filter((name) =>
      interfaces[name]?.some(
        ({ family, address, internal }) =>
          !internal && (family === 'IPv4' || !address.toLowerCase().startsWith('fe80:'))
      )
    )
  }

  /** The advertisement for one interface. Overridden in tests. */
  protected createChild(name: string): Advertisement {
    return new Advertisement(this._type, this.port, { ...this._options, interface: name })
  }

  private _onErrorHandler?: (err: Error) => void

  /**
   * Error handler. Does immediate shutdown without goodbyes.
   * @emits 'error'
   */
  private _onError(err: Error) {
    //console.log(`Error on "${this._id}", shutting down. Got: \n${err}`);
    //console.log(`[debug]: Error on "${this._id}", shutting down. Got: \n${err}`);

    this.stop(true) // stop immediately
    this.emit('error', err)
    return err
  }

  private _restartHandler?: () => void
  private _restart() {
    if (this._state !== STATE.STARTED) {
      //console.log(`[debug]: Not yet started, skipping`);
      return
    }

    //console.log(`[debug]: Waking from sleep, restarting "${this._id}"`);

    // stop responders if they exist
    this._serviceResponder?.stop()
    this._hostnameResponder?.stop()

    this._hostnameResponder = null
    this._serviceResponder = null

    // need to check if active interface has changed
    this._cancelRetry()
    this._waitForDefaultID()
      .then(() => this._advertiseHostname())
      .then(() => this._advertiseService())
      .catch((err) => (err instanceof Cancelled ? undefined : this._onError(err)))
  }

  private _getDefaultID() {
    //console.log(`[debug]: Trying to find the default route (${this._id})`);

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this._interface.off('query', handler)
        reject(new Error(`Timed out getting default route (${this._id})`))
      }, DEFAULT_ROUTE_TIMEOUT_MS)

      const question = new QueryRecord({ name: misc.fqdn(this._hostname, this._tld) })
      const queryPacket = new Packet()
      queryPacket.setQuestions([question])

      // try to listen for our own query
      let handler: (packet: Packet) => void

      this._interface.on(
        'query',
        (this._queryHandler = handler =
          (packet: Packet) => {
            //console.log(`[debug]: While finding default route: Received query`);

            if (packet.isLocal() && packet.equals(queryPacket)) {
              const defaultAddresses = Object.values(Platform.getNetworkInterfaces()).find((intf) =>
                intf?.some(({ address }) => address === packet.origin.address.split('%')[0])
              )

              if (defaultAddresses) {
                this._defaultAddresses = defaultAddresses
                this._interface.off('query', handler)
                //console.log(`[debug]: Found default route`);
                resolve()
                clearTimeout(timeout)
              }
            }
          })
      )

      this._interface.send(queryPacket)
    })
  }

  private _queryHandler?: (packet: Packet) => void

  /**
   * Keeps looking for the default route until there is one: without a network
   * (boot before the router, cable out) the first attempts time out.
   */
  private async _waitForDefaultID() {
    const run = ++this._run

    for (let delay = DEFAULT_ROUTE_RETRY_MIN_MS; ;) {
      try {
        await this._getDefaultID()
        if (run !== this._run) throw new Cancelled()
        return
      } catch (err) {
        if (err instanceof Cancelled) throw err
        debug(`${String(err)}, retrying in ${delay} ms`)
      }

      await new Promise<void>((resolve, reject) => {
        if (run !== this._run) {
          reject(new Cancelled())
          return
        }
        const timer = setTimeout(() => {
          this._cancelRetry = () => {}
          resolve()
        }, delay)
        this._cancelRetry = () => {
          clearTimeout(timer)
          this._cancelRetry = () => {}
          reject(new Cancelled())
        }
      })

      delay = Math.min(delay * 2, DEFAULT_ROUTE_RETRY_MAX_MS)
    }
  }

  private _cancelRetry: () => void = () => {}

  /** Bumped by every start, restart and stop, so an older attempt can tell it was superseded. */
  private _run = 0

  /**
   * Advertise the same hostname
   *
   * A new responder is created for this task. A responder is a state machine
   * that will talk to the network to do advertising. Its responsible for a
   * single record set from `_makeAddressRecords` and automatically renames
   * them if conflicts are found.
   *
   * Returns a promise that resolves when a hostname has been authoritatively
   * advertised. Rejects on fatal errors only.
   *
   * @return {Promise}
   */
  private _advertiseHostname() {
    const interfaces = Object.values(Platform.getNetworkInterfaces())
    const records = this._makeAddressRecords(this._defaultAddresses)
    const bridgeable = interfaces.flatMap((i) => this._makeAddressRecords(i ?? []))

    //console.log(`Advertising hostname...`);
    return new Promise<void>((resolve, reject) => {
      const responder = this.createResponder(records, bridgeable)
      this._hostnameResponder = responder

      responder.on('rename', this._onHostRename.bind(this))
      responder.once('probingComplete', () => {
        //console.log(`Finished advertising hostname.`);
        resolve()
      })
      responder.once('error', reject)

      responder.start()
    })
  }

  /**
   * Utility method to create a Responder instance. This can be overridden in subclasses.
   * Currently only used in tests.
   */
  protected createResponder(records: ResourceRecord[], bridgeable?: ResourceRecord[]) {
    return new Responder(this._interface, records, bridgeable)
  }

  /**
   * Handles rename events from the interface hostname responder.
   *
   * If a conflict was been found with a proposed hostname, the responder will
   * rename and probe again. This event fires *after* the rename but *before*
   * probing, so the name here isn't guaranteed yet.
   *
   * The hostname responder will update its A/AAAA record set with the new name
   * when it does the renaming. The service responder will need to update the
   * hostname in its SRV record.
   *
   * @emits 'hostRenamed'
   *
   * @param {String} hostname - the new current hostname
   */
  private _onHostRename(hostname: string) {
    //console.log(`[debug]: Hostname renamed to "${hostname}" on interface records`);

    const target = misc.fqdn(hostname, this._tld)
    this._hostname = hostname

    if (this._serviceResponder) {
      this._serviceResponder.updateEach(RType.SRV, (record) => {
        ;(<SRVRecord>record).target = target
      })
    }

    this.emit('hostRenamed', target)
  }

  /**
   * Advertises the service
   *
   * A new responder is created for this task also. The responder will manage
   * the record set from `_makeServiceRecords` and automatically rename them
   * if conflicts are found.
   *
   * The responder will keeps advertising/responding until `advertisement.stop()`
   * tells it to stop.
   *
   * @emits 'instanceRenamed' when the service instance is renamed
   */
  private _advertiseService() {
    if (!this._hostnameResponder) throw new Error(`Hostname of "${this._id}" is not advertised`)

    const records = this._makeServiceRecords(this._hostnameResponder)
    //console.log(`Advertising service:`);
    //console.dir(records);

    const responder = this.createResponder(records)
    this._serviceResponder = responder

    responder.on('rename', (instance) => {
      //console.log(`[debug]: Service instance had to be renamed to "${instance}"`);
      this._id = misc.fqdn(instance, this.serviceName, this.protocol, 'local')
      this._instanceName = instance
      this.emit('instanceRenamed', instance)
    })

    responder.once('probingComplete', () => {
      //console.log(`[debug]: Probed successfully, "${this._id}" now active`);
      this.emit('active')
    })

    responder.once('error', (err) => {
      //console.error(`[debug]: Error while advertising service:`);
      //console.error(err);
      this._onError(err)
    })
    responder.start()
  }

  /**
   * Make the A/AAAA records that will be used on an interface.
   *
   * Each interface will have its own A/AAAA records generated because the
   * IPv4/IPv6 addresses will be different on each interface.
   *
   * NSEC records are created to show which records are available with this name.
   * This lets others know if an AAAA doesn't exist, for example.
   * (See 8.2.4 Negative Responses or whatever)
   *
   * @param  {NetworkInterface} addresses
   * @return {ResourceRecords[]}
   */
  private _makeAddressRecords(addresses: Address[]) {
    const name = misc.fqdn(this._hostname, this._tld)

    const As = addresses
      .filter(({ family }) => family === 'IPv4')
      .map(({ address }) => new ARecord({ name, address, ttl: this._hostTTL }))

    const AAAAs = addresses
      .filter(
        ({ family, address, internal }) => family === 'IPv6' && !internal && address !== '::1'
      )
      .map(({ address }) => new AAAARecord({ name, address, ttl: this._hostTTL }))

    const types: number[] = []
    if (As.length) types.push(RType.A)
    if (AAAAs.length) types.push(RType.AAAA)

    const NSEC = new NSECRecord({
      name: name,
      ttl: this._hostTTL,
      existing: types
    })

    As.forEach((A) => {
      A.additionals = AAAAs.length ? [...AAAAs, NSEC] : [NSEC]
    })

    AAAAs.forEach((AAAA) => {
      AAAA.additionals = As.length ? [...As, NSEC] : [NSEC]
    })

    return [...As, ...AAAAs, NSEC]
  }

  /**
   * Make the SRV/TXT/PTR records that will be used on an interface.
   *
   * Each interface will have its own SRV/TXT/PTR records generated because
   * these records are dependent on the A/AAAA hostname records, which are
   * different for each hostname.
   *
   * NSEC records are created to show which records are available with this name.
   *
   * @return {ResourceRecords[]}
   */
  private _makeServiceRecords(hostnameResponder: Responder) {
    const records = []
    const interfaceRecords = hostnameResponder.getRecords()

    // enumerator  : "_services._dns-sd._udp.local."
    // registration: "_http._tcp.local."
    // serviceName : "A web page._http._tcp.local."
    const enumerator = misc.fqdn('_services._dns-sd._udp', this._tld)
    const registration = misc.fqdn(this.serviceName, this.protocol, this._tld)
    const serviceName = misc.fqdn(this._instanceName, registration)

    const NSEC = new NSECRecord({
      name: serviceName,
      existing: [RType.SRV, RType.TXT],
      ttl: this._hostTTL
    })

    const SRV = new SRVRecord({
      name: serviceName,
      target: misc.fqdn(this._hostname, this._tld),
      port: this.port,
      additionals: [NSEC, ...interfaceRecords],
      ttl: this._serviceTTL
    })

    const TXT = new TXTRecord({
      name: serviceName,
      additionals: [NSEC],
      txt: this._txt,
      ttl: this._serviceTTL
    })

    records.push(SRV)
    records.push(TXT)
    records.push(NSEC)

    records.push(
      new PTRRecord({
        name: registration,
        PTRDName: serviceName,
        additionals: [SRV, TXT, NSEC, ...interfaceRecords],
        ttl: this._serviceTTL
      })
    )

    records.push(
      new PTRRecord({
        name: enumerator,
        PTRDName: registration,
        ttl: this._serviceTTL
      })
    )

    // ex: "_printer.sub._http._tcp.local."
    this.subtypes.forEach((subType) => {
      records.push(
        new PTRRecord({
          name: misc.fqdn(subType, '_sub', registration),
          PTRDName: serviceName,
          additionals: [SRV, TXT, NSEC, ...interfaceRecords],
          ttl: this._serviceTTL
        })
      )
    })

    return records
  }

  /**
   * Acquire a NetworkInterface object for the given interface name (or the default network interface if none is
   * provided). This is primarily used for testing.
   * @param name The name of the interface to acquire
   * @returns
   */
  protected resolveNetworkInterface(name?: string) {
    return NetworkInterface.get(name)
  }
}
