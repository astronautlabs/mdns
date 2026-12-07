import * as os from 'os'

export class Platform {
  private static _interfaces?: ReturnType<typeof os.networkInterfaces>

  /**
   * Every listener of a packet asks for the interfaces, and the system call
   * blocks the event loop. The answer is shared until the current turn ends,
   * so it cannot go stale.
   */
  static getNetworkInterfaces() {
    if (!Platform._interfaces) {
      Platform._interfaces = os.networkInterfaces()
      queueMicrotask(() => (Platform._interfaces = undefined))
    }
    return Platform._interfaces
  }
}
