let counter = 0
const uniqueId = () => String(++counter)

type TimerArgs = [fn: () => void, delay: number] | [id: string, fn: () => void, delay: number]

// setTimeout fires after 1 ms for anything longer (about 24.8 days), so a
// record with a huge TTL from another device would expire at once
const MAX_DELAY_MS = 0x7fffffff

function withId(args: TimerArgs): [string, () => void, number] {
  const [id, fn, delay] = args.length === 3 ? args : [uniqueId(), ...args]
  return [id, fn, Math.min(delay, MAX_DELAY_MS)]
}

/**
 * TimerContainer is a convenience wrapper for setting/clearing timers
 * plus "lazy" timers that won't fire after waking from sleep.
 * @class
 *
 *  Instead of this:
 *     this.timeout = setTimeout(this.stop.bind(this));
 *     this.doSomehting = setTimeout(...);
 *     this.doThat = setTimeout(...);
 *     ... x10
 *
 *     clearTimeout(this.timeout)      <-- have to keep track of each
 *     clearTimeout(this.doSomething)
 *     clearTimeout(this.doThat)
 *
 * Do this:
 *     this.timers = new TimerContext(this);
 *     this.timers.set('timeout', this.stop, 1000);
 *     this.timers.set(fn1, 100);
 *     this.timers.set(fn2, 200);
 *     ...
 *
 *     this.timers.clear(); <-- clears all, only need to track this.timers
 *
 * Lazy timers that won't fire when walking from sleep. If a js timer
 * is set and the machine goes to sleep the timer will fire as soon as the
 * machine wakes from sleep. This behavior isn't always wanted. Lazy timers
 * won't fire if they are going off later than they are supposed to.
 *
 * Ex:
 *     timers.setLazy(doTimeSensitive, 1000)
 *     > machine sleeps for 1hr
 *     > machine wakes
 *     > doTimeSensitive doesn't fire
 *
 */
export class TimerContainer {
  /**
   * Optional context. If used timer functions will be applied with it.
   * @param {object} [context]
   */
  constructor(context?: unknown) {
    this._context = context
    this._timers = {}
    this._lazyTimers = {}
  }

  private _context: unknown
  private _timers: Record<string, NodeJS.Timeout>
  private _lazyTimers: Record<string, NodeJS.Timeout>

  has(id: string) {
    return Object.hasOwn(this._timers, id) || Object.hasOwn(this._lazyTimers, id)
  }

  count() {
    return Object.keys(this._timers).length + Object.keys(this._lazyTimers).length
  }

  /**
   * Set a normal timeout (like plain setTimeout)
   *
   * @param {string}   [id] - optional id for timer (so it can be cleared by id later)
   * @param {function} fn
   * @param {number}   delay
   */
  set(...args: TimerArgs) {
    const [id, fn, delay] = withId(args)

    // clear previous duplicates
    if (this._timers[id]) this.clear(id)

    this._timers[id] = setTimeout(() => {
      // remove timer key BERORE running the fn
      // (fn could set another timer with the same id, screwing everything up)
      delete this._timers[id]
      fn.call(this._context)
    }, delay)
  }

  /**
   * Set a 'lazy' timeout that won't call it's fn if the timer fires later
   * than expected. (Won't fire after waking from sleep.)
   *
   * @param {string}   [id] - optional id for timer (so it can be cleared by id later)
   * @param {function} fn
   * @param {number}   delay
   */
  setLazy(...args: TimerArgs) {
    const [id, fn, delay] = withId(args)

    // expect timer to fire after delay +- 5s fudge factor
    // only fire fn if the timer is firing when it was expected to (not after
    // waking from sleep)
    const finish = Date.now() + delay + 5 * 1000

    // clear previous duplicates
    if (this._lazyTimers[id]) this.clear(id)

    this._lazyTimers[id] = setTimeout(() => {
      // remove timer key BERORE running the fn
      // (fn could set another timer with the same id)
      delete this._lazyTimers[id]
      if (Date.now() < finish) fn.call(this._context)
    }, delay)
  }

  /**
   * Clear specific timer or clear all
   * @param {string} [id] - specific timer to clear
   */
  clear(id?: string) {
    if (!id) {
      Object.keys(this._timers).forEach((timer) => this.clear(timer))
      Object.keys(this._lazyTimers).forEach((timer) => this.clear(timer))
      return
    }

    if (Object.hasOwn(this._timers, id)) {
      clearTimeout(this._timers[id])
      delete this._timers[id]
    }

    if (Object.hasOwn(this._lazyTimers, id)) {
      clearTimeout(this._lazyTimers[id])
      delete this._lazyTimers[id]
    }
  }
}
