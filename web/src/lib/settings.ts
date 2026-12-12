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
