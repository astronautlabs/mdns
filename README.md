# @signalk/mdns

[![npm](https://img.shields.io/npm/v/@signalk/mdns)](https://npmjs.com/package/@signalk/mdns)
[![CI](https://github.com/SignalK/mdns/actions/workflows/ci.yml/badge.svg)](https://github.com/SignalK/mdns/actions/workflows/ci.yml)

> **[📜 IETF RFC 6762](https://datatracker.ietf.org/doc/html/rfc6762)**  
> Multicast DNS

> **[📜 IETF RFC 6763](https://datatracker.ietf.org/doc/html/rfc6763)**  
> DNS-Based Service Discovery

Fully featured mDNS and DNS-SD implementation in TypeScript, maintained by Signal K as the mDNS library of
[signalk-server](https://github.com/SignalK/signalk-server). It continues
[`@astronautlabs/mdns`](https://github.com/astronautlabs/mdns). No native dependencies, works alongside OS-level
implementations such as Avahi or Bonjour as long as multiple UDP socket listeners are supported on your platform
(supported in modern macOS, Windows, Linux).

```
npm install @signalk/mdns
```

## Usage

Advertise an HTTP server on port 4321:

```ts
import { Advertisement } from '@signalk/mdns';

const ad = new Advertisement('_http._tcp', 4321)
  .start();
```

Find all Google Cast compatible devices:

```ts
import { Browser } from '@signalk/mdns';

new Browser('_googlecast._tcp')
  .on('serviceUp', service => console.log("Device up: ", service))
  .on('serviceDown', service => console.log("Device down: ", service))
  .start();
```

You can also use this library to query multicast DNS as you would unicast DNS using the `MulticastDNS` class.

```ts
import { MulticastDNS } from '@signalk/mdns';
let ipAddress: string = await MulticastDNS.A('myService._http._tcp');
```

You can also use `MulticastDNS.query()` to retrieve the records themselves.

```ts
import { MulticastDNS, SRVRecord } from '@signalk/mdns';

let { answer, related } = await MulticastDNS.query<SRVRecord>('myService._http._tcp', 'SRV');
// answer: SRVRecord, related: ResourceRecord[]
```

## Validation

Service type names and TXT records have some specific restrictions.

Service names:
* must start with an underscore _
* less than 16 chars including the leading _
* must start with a letter or digit
* only letters / digits / hyphens (but not consecutively: --)

TXT records:
* Keys <= 9 chars
* Keys must be ascii and can't use '='
* Values must be a string, buffer, number, or boolean
* Each key/value pair must be < 255 bytes
* Total TXT object is < 1300 bytes

# Credits

This package continues [Astronaut Labs' `@astronautlabs/mdns`](https://github.com/astronautlabs/mdns), which is based on [Gravity Software's `dnssd.js` package](https://gitlab.com/gravitysoftware/dnssd.js), which itself is based on [David Siegel's `mdns` package](https://github.com/agnat/node_mdns).