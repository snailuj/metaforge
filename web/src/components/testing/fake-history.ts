// Test support: a browser-like Back and Forward for happy-dom. Not imported by the app.
import { vi } from 'vitest'

/**
 * happy-dom's history.back()/forward() do nothing, so replay the entries the
 * app pushes and fire popstate the way a browser would.
 */
export function installFakeHistory() {
  const realPush = history.pushState.bind(history)
  const realReplace = history.replaceState.bind(history)
  const entries: { state: unknown; url: string }[] = [{ state: history.state, url: location.hash || '#' }]
  let index = 0
  const go = (delta: number) => {
    const next = index + delta
    if (next < 0 || next >= entries.length) return
    index = next
    const { state, url } = entries[index]
    const hashBefore = location.hash
    realReplace(state, '', url)
    window.dispatchEvent(new PopStateEvent('popstate', { state }))
    if (location.hash !== hashBefore) window.dispatchEvent(new HashChangeEvent('hashchange'))
  }
  const spies = [
    vi.spyOn(history, 'pushState').mockImplementation((state, _t, url) => {
      entries.splice(index + 1)
      entries.push({ state, url: String(url) })
      index++
      realPush(state, '', url)
    }),
    vi.spyOn(history, 'replaceState').mockImplementation((state, _t, url) => {
      entries[index] = { state, url: url === undefined || url === null ? entries[index].url : String(url) }
      realReplace(state, '', url)
    }),
    vi.spyOn(history, 'back').mockImplementation(() => go(-1)),
    vi.spyOn(history, 'forward').mockImplementation(() => go(1)),
  ]
  return { entries, get index() { return index }, restore: () => spies.forEach(sp => sp.mockRestore()) }
}
