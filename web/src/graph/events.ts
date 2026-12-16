// The graph element's events and the rules that pick which one a gesture sends.
// Both renderers use these, so the contract with the rest of the app (the six
// events and their details) has one source.

import type { GraphLink, GraphNode } from './types'
import type { ForestNodeInfo, ForestOverlay, ForestTarget } from './forest'

export type GraphEventName =
  | 'mf-node-select' | 'mf-node-navigate' | 'mf-node-copy' | 'mf-node-home'
  | 'mf-forest-hover' | 'mf-forest-select' | 'chain-selected'

/** Every event leaves the element's shadow root. */
export function emit(el: EventTarget, name: GraphEventName, detail: unknown): void {
  el.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }))
}

/** A single click on a word. A forest word is drawn as part of the forest, so it
 *  behaves as one: it selects its paths and never opens. Any other word opens. */
export function emitWordSelect(el: EventTarget, node: GraphNode, info: ForestNodeInfo | undefined): void {
  if (info) emit(el, 'mf-forest-select', { target: { kind: 'node', id: info.forestId } })
  else emit(el, 'mf-node-select', node)
}

/** The forest target a link stands for, or null for a thesaurus link. */
export function linkTarget(link: GraphLink | null | undefined): ForestTarget | null {
  const m = link?.metaphor
  return m ? { kind: 'link', source: m.forestSource, target: m.forestTarget } : null
}

/** Right click or long press: put the word on the clipboard and tell the app. A
 *  refused or missing clipboard (an insecure page has none) is logged; the event
 *  still goes, as it always has. */
export function copyWord(el: EventTarget, word: string): void {
  const clipboard = navigator.clipboard as Clipboard | undefined
  if (clipboard) clipboard.writeText(word).catch((err: unknown) => console.debug('[graph] clipboard unavailable', err))
  else console.debug('[graph] no clipboard on this page; the word was not copied', { word })
  emit(el, 'mf-node-copy', { word })
}

/**
 * Sends mf-forest-hover through a gate. A touch never sets a hover, so a tap
 * cannot leave a path lit after the finger lifts; a hover that ends sends one
 * null, and no null goes out for a hover that was never sent.
 */
export function forestHoverGate(el: EventTarget): (target: ForestTarget | null, pointerType: string) => void {
  let active = false
  return (target, pointerType) => {
    if (target && pointerType === 'touch') return
    if (!target && !active) return
    active = !!target
    emit(el, 'mf-forest-hover', { target })
  }
}

/** When to frame the whole graph after a new forest lands: once the warm-up has
 *  spread it, then again as it settles. */
export const FOREST_FRAME_AT_MS = [900, 3200] as const

/** CSS pixels kept clear round a framed forest, so the burst sits clear of the side panels. */
export const forestFramePadding = (viewportWidth: number): number => (viewportWidth > 768 ? 110 : 30)

/** A new forest snapshot has landed. A stream with no snapshot yet has nothing to
 *  frame; the first snapshot frames it. */
export function forestLanded(previous: ForestOverlay | null | undefined, next: ForestOverlay | null): boolean {
  return !!next?.forest && next.forest !== previous?.forest
}
