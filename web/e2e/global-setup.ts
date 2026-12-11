import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Where `npm run build:wasm` puts the compiled physics module. */
export const WASM_PATH = fileURLToPath(new URL('../src/perf/wasm/physics.wasm', import.meta.url))

/** Stops the run with the fix named, because without the module every graph spec
 *  only times out waiting for a canvas. */
export function requireWasm(path: string = WASM_PATH): void {
  if (!existsSync(path)) {
    throw new Error(`run npm run build:wasm first: the physics module is missing (${path})`)
  }
}

export default function globalSetup(): void {
  requireWasm()
}
