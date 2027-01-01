// The longest delay setTimeout can hold; anything over it fires at once.
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/**
 * Runs `onDue` once when a set time has passed. A timer stands still while a
 * laptop sleeps, so coming back to the page checks the clock as well.
 */
export class Deadline {
  private due = 0
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly onDue: () => void, private readonly now: () => number = Date.now) {}

  /** Start waiting `ms` from now, in place of any wait already running. */
  set(ms: number): void {
    this.clear()
    this.due = this.now() + ms
    document.addEventListener('visibilitychange', this.check)
    this.arm()
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    document.removeEventListener('visibilitychange', this.check)
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(this.check, Math.min(this.due - this.now(), MAX_TIMEOUT_MS))
  }

  private readonly check = (): void => {
    if (this.now() < this.due) {
      this.arm()
      return
    }
    this.clear()
    this.onDue()
  }
}
