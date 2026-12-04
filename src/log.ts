import { debuglog } from 'node:util'

/**
 * Diagnostics for a library that must not write to the host's console.
 * Enable with `NODE_DEBUG=mdns`.
 */
export const debug = debuglog('mdns')
