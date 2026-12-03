# @signalk/mdns

[![npm](https://img.shields.io/npm/v/@signalk/mdns)](https://npmjs.com/package/@signalk/mdns)
[![CI](https://github.com/SignalK/mdns/actions/workflows/ci.yml/badge.svg)](https://github.com/SignalK/mdns/actions/workflows/ci.yml)

> **[📜 IETF RFC 6762](https://datatracker.ietf.org/doc/html/rfc6762)**  
> Multicast DNS

> **[📜 IETF RFC 6763](https://datatracker.ietf.org/doc/html/rfc6763)**  
> DNS-Based Service Discovery

Fully featured mDNS and DNS-SD implementation in TypeScript. Signal K maintains it as the mDNS library of
[signalk-server](https://github.com/SignalK/signalk-server), which uses it to announce itself on the boat's network and
to discover other Signal K servers. It has no native dependencies and works alongside OS-level
implementations such as Avahi or Bonjour, as long as the platform lets several programs listen on the mDNS port
(modern Linux, macOS and Windows do).

This package continues [`@astronautlabs/mdns`](https://github.com/astronautlabs/mdns); see [Thanks](#thanks).

Requires Node.js 22 or newer.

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

## Development

```
npm install
npm run build      # compile to dist/
npm run test:ci    # build and run the tests that need no real network
npm test           # also runs the sanity tests, which advertise and browse on your network
```

Pull requests are welcome. Their titles follow [Conventional Commits](https://www.conventionalcommits.org/)
(`fix: ...`, `feat: ...`), since release-please turns them into the release notes and the next version.

## Thanks

This library would not exist without [Astronaut Labs](https://astronautlabs.com/), who wrote and published
[`@astronautlabs/mdns`](https://github.com/astronautlabs/mdns) as part of their broadcast suite and released it under
the MIT license. Thank you to them and to everyone who contributed to it. Signal K took it over to keep developing it
for boats, and the original license and copyright stay with this code.

Their work in turn builds on [Gravity Software's `dnssd.js`](https://gitlab.com/gravitysoftware/dnssd.js) by Sterling
DeMille and Thomas Silvestre, which itself is based on [David Siegel's `mdns`](https://github.com/agnat/node_mdns).
Thanks to all of them.
