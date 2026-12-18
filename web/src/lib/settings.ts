// Hidden settings: no UI, set by hand in the browser console, e.g.
//   localStorage.setItem('mf-hold-graph', '1')
// and read once, when the app loads.

const HOLD_GRAPH_KEY = 'mf-hold-graph'

/** A flag is on only for the stored value '1'; storage that throws leaves it off. */
function flag(stored: () => string | null, name: string): boolean {
  try {
    return stored() === '1'
  } catch (err) {
    console.warn(`[settings] could not read the ${name} setting; it stays off`, err)
    return false
  }
}

/** Hold words already on the graph still while newcomers settle. Off by default:
 *  the lookup overlay locks the graph during nearby-word lookups instead. */
export function holdGraphEnabled(stored: () => string | null = () => localStorage.getItem(HOLD_GRAPH_KEY)): boolean {
  return flag(stored, 'hold-graph')
}

const REACH_KEY = 'mf-reach'

/** How many levels of synonyms a search or click loads: 1 (the word's own), 2 (their synonyms) or 3. */
export type Reach = 1 | 2 | 3
const DEFAULT_REACH: Reach = 2

/** The stored reach; a missing or unrecognised value, or storage that throws, reads as 2. */
export function reachSetting(stored: () => string | null = () => localStorage.getItem(REACH_KEY)): Reach {
  try {
    const value = stored()
    if (value === '1') return 1
    if (value === '2') return 2
    if (value === '3') return 3
    if (value !== null) console.debug('[settings] ignoring an invalid reach; using the default', { value })
  } catch (err) {
    console.warn('[settings] could not read the reach setting; using the default', err)
  }
  return DEFAULT_REACH
}

/** Keep the reach for the next visit. A storage failure only costs that. */
export function storeReach(reach: Reach): void {
  try {
    localStorage.setItem(REACH_KEY, String(reach))
  } catch (err) {
    console.warn('[settings] could not store the reach setting; it lasts until the page closes', err)
  }
}
