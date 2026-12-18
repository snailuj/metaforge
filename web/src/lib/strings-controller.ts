import type { ReactiveController, ReactiveControllerHost } from 'lit'
import { onStringsLoaded } from './strings'

/** Re-renders its host when the strings file loads, so getString ids give way to text. */
export class StringsController implements ReactiveController {
  private unsubscribe: (() => void) | null = null

  constructor(private readonly host: ReactiveControllerHost) {
    host.addController(this)
  }

  hostConnected(): void {
    this.unsubscribe = onStringsLoaded(() => this.host.requestUpdate())
  }

  hostDisconnected(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }
}
