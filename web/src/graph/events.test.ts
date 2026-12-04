import { describe, it, expect, vi, afterEach } from 'vitest'
import type { GraphLink, GraphNode } from './types'
import type { ForestNodeInfo, ForestOverlay } from './forest'
import { copyWord, emitWordSelect, forestHoverGate, forestLanded, forestFramePadding, linkTarget } from './events'

const word: GraphNode = { id: 'blaze', word: 'blaze', relationType: 'synonym', val: 4, order: 1 }
const info: ForestNodeInfo = { role: 'endpoint', forestId: 'f:glacier', depth: 1, pathKeys: [], live: false }

function listen(el: EventTarget, name: string) {
  const seen: Array<{ detail: unknown; bubbles: boolean; composed: boolean }> = []
  el.addEventListener(name, e => seen.push({ detail: (e as CustomEvent).detail, bubbles: e.bubbles, composed: e.composed }))
  return seen
}

afterEach(() => vi.unstubAllGlobals())

// Rule: a single click on a forest word selects its paths and never opens it;
// on any other word it opens the word. Every event leaves the shadow root.
describe('emitWordSelect', () => {
  it('opens a thesaurus word with the word itself as the detail', () => {
    const el = document.createElement('div')
    const select = listen(el, 'mf-node-select')
    const forest = listen(el, 'mf-forest-select')
    emitWordSelect(el, word, undefined)
    expect(select).toEqual([{ detail: word, bubbles: true, composed: true }])
    expect(forest).toEqual([])
  })

  it('selects a forest word by its forest id, and does not open it', () => {
    const el = document.createElement('div')
    const select = listen(el, 'mf-node-select')
    const forest = listen(el, 'mf-forest-select')
    emitWordSelect(el, word, info)
    expect(forest).toEqual([{ detail: { target: { kind: 'node', id: 'f:glacier' } }, bubbles: true, composed: true }])
    expect(select).toEqual([])
  })
})

describe('linkTarget', () => {
  it('names a forest link by its forest ends, and gives null for a thesaurus link or none', () => {
    const forestLink = {
      source: 'a', target: 'b', relationType: 'synonym', order: 1,
      metaphor: { grounds: [], pathKeys: [], forestSource: 'f:a', forestTarget: 'f:b' },
    } as GraphLink
    expect(linkTarget(forestLink)).toEqual({ kind: 'link', source: 'f:a', target: 'f:b' })
    expect(linkTarget({ ...forestLink, metaphor: undefined })).toBeNull()
    expect(linkTarget(null)).toBeNull()
  })
})

// Rule: right click and long press put the word on the clipboard and tell the app.
describe('copyWord', () => {
  it('writes the word to the clipboard and sends mf-node-copy, even if the clipboard refuses', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const el = document.createElement('div')
    const copies = listen(el, 'mf-node-copy')
    copyWord(el, 'blaze')
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledWith('blaze')
    expect(copies).toEqual([{ detail: { word: 'blaze' }, bubbles: true, composed: true }])
  })

  it('logs, rather than throws, where there is no clipboard (an insecure page), and still sends mf-node-copy', () => {
    vi.stubGlobal('navigator', {})
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const el = document.createElement('div')
    const copies = listen(el, 'mf-node-copy')
    expect(() => copyWord(el, 'blaze')).not.toThrow()
    expect(debug).toHaveBeenCalled()
    expect(copies).toEqual([{ detail: { word: 'blaze' }, bubbles: true, composed: true }])
    debug.mockRestore()
  })
})

// Rule: touch never sets a forest hover, and a hover that ends sends one null,
// never a null for a hover that was never sent.
describe('forestHoverGate', () => {
  it('sends a hover, then one null when it ends', () => {
    const el = document.createElement('div')
    const hovers = listen(el, 'mf-forest-hover')
    const hover = forestHoverGate(el)
    hover(null, 'mouse')
    hover({ kind: 'node', id: 'f:a' }, 'mouse')
    hover(null, 'mouse')
    hover(null, 'mouse')
    expect(hovers.map(h => h.detail)).toEqual([{ target: { kind: 'node', id: 'f:a' } }, { target: null }])
  })

  it('ignores a hover from touch', () => {
    const el = document.createElement('div')
    const hovers = listen(el, 'mf-forest-hover')
    const hover = forestHoverGate(el)
    hover({ kind: 'node', id: 'f:a' }, 'touch')
    hover(null, 'touch')
    expect(hovers).toEqual([])
  })
})

// Rule: the camera frames a forest when a new snapshot lands, not when a stream
// with no snapshot is drawn or the same forest is recomposed.
describe('forestLanded', () => {
  const forest = {} as ForestOverlay['forest']
  const overlay = (f: ForestOverlay['forest']): ForestOverlay => ({ byNodeId: new Map(), nodeIdByForestId: new Map(), forest: f })
  it('is true only for a snapshot that differs from the one before', () => {
    expect(forestLanded(undefined, overlay(forest))).toBe(true)
    expect(forestLanded(overlay(null), overlay(forest))).toBe(true)
    expect(forestLanded(overlay(forest), overlay(forest))).toBe(false)
    expect(forestLanded(overlay(forest), overlay(null))).toBe(false)
    expect(forestLanded(overlay(forest), null)).toBe(false)
  })

  it('pads the frame more on a wide screen, where side panels cover the edges', () => {
    expect(forestFramePadding(1200)).toBe(110)
    expect(forestFramePadding(768)).toBe(30)
  })
})
