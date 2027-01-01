// The metaphor forest's state machine (docs/plans/2026-10-21-metaphor-forest-ui-states.md).
// Pure: mf-app owns one ForestState, feeds it events, and runs the effects the
// change implies (start a fetch when seq moves to a loading request, abort the
// old controller whenever seq moves). A no-op returns the same object, so
// callers can skip work with an identity check.

import type { ForestResponse } from '@/types/api'
import type { ForestAlternatives, ForestErrorKind, ForestStreamEvent } from '@/api/client'
import { normaliseWord, type ForestTarget } from '@/graph/forest'

export const DEFAULT_MAX_HOPS = 3
export const MIN_HOPS = 1
export const MAX_HOPS = 5

/** One hop of a streamed path, as the generator wrote it (node ids). */
export interface StreamHop { from: string; to: string; ground: string }

/** A path the stream has drawn. A branch `f<i>b<j>` also runs along its facet's
 *  head hop, which arrives under the facet's own id `f<i>`. */
export interface StreamPath {
  id: string
  facet: number
  hops: StreamHop[]
  status: 'pending' | 'kept' | 'rejected'
  endpoint?: string
  score?: number
}

export type ForestRequest =
  | { kind: 'idle' }
  // `stored`: reads a saved forest (/forge/forest/saved), so it can never make one.
  | { kind: 'loading'; stored?: true }
  // `snapshot` is the latest judged forest of this stream (null until the first).
  | { kind: 'streaming'; snapshot: ForestResponse | null; paths: Readonly<Record<string, StreamPath>> }
  | { kind: 'failed'; error: ForestErrorKind; retryAfterSeconds: number | null; alternatives?: ForestAlternatives | null }

export type ForestContent =
  | { kind: 'none' }
  | { kind: 'forest'; response: ForestResponse }
  | { kind: 'empty'; response: ForestResponse }

/** One-off outcomes the panel announces; cleared by the next request or word. */
export type ForestNotice = 'found' | 'empty-kept' | 'cancelled' | 'browsed' | null

export interface ForestState {
  word: string          // the committed word; forests belong to it
  seq: number           // bumped on every start, cancel and word change
  maxHops: number
  request: ForestRequest
  content: ForestContent
  onGraph: boolean
  notice: ForestNotice
  hover: ForestTarget | null
  focus: ForestTarget | null
  selection: ForestTarget | null
  // The word's saved forests at the shown forest's steps, newest first, as the
  // server last listed them; [] until listed. Browsing never generates.
  saved: readonly ForestResponse[]
  savedIndex: number | null  // the shown forest's place in `saved`; null when it is not there
}

export type ForestEvent =
  | { type: 'forge' }
  | { type: 'settled'; seq: number; response: ForestResponse }
  | { type: 'stream'; seq: number; event: ForestStreamEvent }
  | { type: 'failed'; seq: number; error: ForestErrorKind; retryAfterSeconds: number | null; alternatives?: ForestAlternatives | null }
  | { type: 'cancel' }
  | { type: 'word-committed'; word: string }
  | { type: 'set-max-hops'; maxHops: number }
  | { type: 'set-on-graph'; onGraph: boolean }
  | { type: 'hover'; target: ForestTarget | null }
  | { type: 'focus'; target: ForestTarget | null }
  | { type: 'select'; target: ForestTarget | null }
  | { type: 'saved-loaded'; word: string; maxHops: number; forests: readonly ForestResponse[] }
  | { type: 'browse'; step: 1 | -1 }

export function initialForestState(word = '', maxHops = DEFAULT_MAX_HOPS): ForestState {
  return {
    word, seq: 0, maxHops,
    request: { kind: 'idle' }, content: { kind: 'none' }, onGraph: true, notice: null,
    hover: null, focus: null, selection: null,
    saved: [], savedIndex: null,
  }
}

/** Saved forests come back through JSON, so they match the shown one by id when
 *  both carry one, else by content. */
function savedIndexOf(saved: readonly ForestResponse[], content: ForestContent): number | null {
  if (content.kind !== 'forest') return null
  const shown = content.response
  const key = JSON.stringify(shown)
  const same = (f: ForestResponse) =>
    f === shown || (f.id !== undefined && shown.id !== undefined ? f.id === shown.id : JSON.stringify(f) === key)
  const i = saved.findIndex(same)
  return i < 0 ? null : i
}

/** Whether Next or Previous would show a different forest. */
export function canBrowse(s: ForestState): boolean {
  if (inFlight(s) || s.content.kind !== 'forest' || s.saved.length === 0) return false
  // After a forge at new steps the old list lingers until the new one lands.
  if (s.saved[0].max_hops !== s.content.response.max_hops) return false
  return !(s.saved.length === 1 && s.savedIndex === 0)
}

function clampHops(n: number): number {
  return Math.min(MAX_HOPS, Math.max(MIN_HOPS, Math.round(n)))
}

const NO_HIGHLIGHT = { hover: null, focus: null, selection: null } as const

/** A request is in flight: waiting for the first event, or streaming. */
export function inFlight(s: ForestState): boolean {
  return s.request.kind === 'loading' || s.request.kind === 'streaming'
}

/** The panel is saying that no new forest can be made. Forge would only bring
 *  the same answer back, so it does nothing for as long as that message shows. */
export function forgeBlocked(s: ForestState): boolean {
  return s.request.kind === 'failed' && (s.request.error === 'not-stored' || s.request.error === 'no-new-forests')
}

/** How long a refusal holds Forge, or null when none shows or none was given. */
export function refusalSeconds(s: ForestState): number | null {
  return forgeBlocked(s) && s.request.kind === 'failed' ? s.request.retryAfterSeconds : null
}

/** After a refusal, the stored step count nearest the chosen one (fewer steps
 *  on a tie), leaving out the one on screen or, with none, the one refused. */
export function storedOffer(s: ForestState): number | null {
  const answered = s.content.kind === 'forest' ? s.content.response.max_hops : s.maxHops
  const storedHops = (s.request.kind === 'failed' && s.request.alternatives?.storedHops) || []
  const distance = (h: number) => Math.abs(h - s.maxHops)
  return storedHops.filter(h => h !== answered).sort((a, b) => distance(a) - distance(b) || a - b)[0] ?? null
}

/** The request in flight only reads a saved forest: nothing is being forged. */
export function readingStored(s: ForestState): boolean {
  return s.request.kind === 'loading' && s.request.stored === true
}

export function sameTarget(a: ForestTarget | null, b: ForestTarget | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The target that lights the graph and panel: the most transient source wins. */
export function litTarget(s: ForestState): ForestTarget | null {
  return s.hover ?? s.focus ?? s.selection
}

export function reduceForest(s: ForestState, e: ForestEvent): ForestState {
  switch (e.type) {
    case 'forge':
      if (inFlight(s)) return s
      return {
        ...s,
        seq: s.seq + 1,
        request: { kind: 'loading' },
        content: s.content.kind === 'empty' ? { kind: 'none' } : s.content,
        notice: null,
      }

    case 'settled': {
      // seq alone identifies the response: the server's normalised `source`
      // can differ from ours (Go and JS disagree on case and whitespace).
      if (!isCurrent(s, e.seq)) return s
      return settle(s, e.response)
    }

    case 'stream':
      if (!isCurrent(s, e.seq)) return s
      return reduceStream(s, e.event)

    case 'failed':
      if (!isCurrent(s, e.seq)) return s
      return { ...s, request: { kind: 'failed', error: e.error, retryAfterSeconds: e.retryAfterSeconds, alternatives: e.alternatives }, notice: null }

    case 'cancel':
      if (!inFlight(s)) return s
      return { ...s, seq: s.seq + 1, request: { kind: 'idle' }, notice: 'cancelled' }

    case 'word-committed':
      if (normaliseWord(e.word) === normaliseWord(s.word)) return s
      return { ...initialForestState(e.word, s.maxHops), seq: s.seq + 1 }

    case 'set-max-hops': {
      const maxHops = clampHops(e.maxHops)
      return maxHops === s.maxHops ? s : { ...s, maxHops }
    }

    case 'set-on-graph':
      if (s.content.kind !== 'forest' || s.onGraph === e.onGraph) return s
      return { ...s, onGraph: e.onGraph }

    case 'hover':
    case 'focus': {
      if (e.target && s.content.kind !== 'forest') return s
      return sameTarget(s[e.type], e.target) ? s : { ...s, [e.type]: e.target }
    }

    case 'select': {
      if (e.target && s.content.kind !== 'forest') return s
      const selection = sameTarget(s.selection, e.target) ? null : e.target
      return sameTarget(s.selection, selection) ? s : { ...s, selection }
    }

    case 'saved-loaded': {
      const shownHops = s.content.kind === 'forest' ? s.content.response.max_hops : null
      if (inFlight(s) || normaliseWord(e.word) !== normaliseWord(s.word) || e.maxHops !== shownHops) {
        console.debug('[forest] stale saved-forest list ignored', { word: e.word, maxHops: e.maxHops })
        return s
      }
      return { ...s, saved: e.forests, savedIndex: savedIndexOf(e.forests, s.content) }
    }

    case 'browse': {
      if (!canBrowse(s)) return s
      const n = s.saved.length
      const i = s.savedIndex === null ? (e.step > 0 ? 0 : n - 1) : (s.savedIndex + e.step + n) % n
      return {
        ...s, ...NO_HIGHLIGHT,
        request: { kind: 'idle' },
        content: { kind: 'forest', response: s.saved[i] },
        savedIndex: i,
        notice: 'browsed',
      }
    }
  }
}

/** A saved forest laid over the graph by a link: no forge, so no request and no new seq. */
export interface OpenedEvent { type: 'opened'; response: ForestResponse }
/** The panel's offer after a refusal: fetch the forest stored at these steps. */
export interface ShowStoredEvent { type: 'show-stored'; maxHops: number }
/** The wait the server gave with a refusal is over. */
export interface CeilingLiftedEvent { type: 'ceiling-lifted'; seq: number }
export type AppForestEvent = ForestEvent | OpenedEvent | ShowStoredEvent | CeilingLiftedEvent

/** reduceForest plus opened forests and refusals. A separate function so the
 *  panel's reducer, already past the complexity limit, does not grow. */
export function reduceForestApp(s: ForestState, e: AppForestEvent): ForestState {
  if (e.type === 'opened') return openForest(s, e.response)
  if (e.type === 'show-stored') return showStored(s, e.maxHops)
  if (forgeBlocked(s)) return reduceRefused(s, e)
  return e.type === 'ceiling-lifted' ? s : reduceForest(s, e)
}

/** While a refusal shows, Forge is held. The refusal was for one word at one
 *  step count until the ceiling lifts, so a search (even for the same word), a
 *  new step count or the end of the wait puts it away and frees Forge. */
function reduceRefused(s: ForestState, e: ForestEvent | CeilingLiftedEvent): ForestState {
  if (e.type === 'forge') return s
  if (e.type === 'ceiling-lifted') return e.seq === s.seq ? lifted(s) : s
  const next = reduceForest(s, e)
  return e.type === 'word-committed' || next.maxHops !== s.maxHops ? lifted(next) : next
}

function lifted(s: ForestState): ForestState {
  return { ...s, request: { kind: 'idle' } }
}

function showStored(s: ForestState, maxHops: number): ForestState {
  if (inFlight(s)) return s
  return { ...reduceForest({ ...s, maxHops: clampHops(maxHops) }, { type: 'forge' }), request: { kind: 'loading', stored: true } }
}

function openForest(s: ForestState, response: ForestResponse): ForestState {
  if (inFlight(s) || response.endpoints.length === 0) return s
  return {
    ...s, ...NO_HIGHLIGHT, maxHops: clampHops(response.max_hops), onGraph: true, notice: null,
    request: { kind: 'idle' },
    content: { kind: 'forest', response },
    saved: [], savedIndex: null, // the list follows (loadSaved) and places this forest
  }
}

function isCurrent(s: ForestState, seq: number): boolean {
  return seq === s.seq && inFlight(s)
}

/** A snapshot already shown by this stream keeps its highlights through later
 *  snapshots and the final forest: they only add paths. */
function streamedSnapshot(s: ForestState): boolean {
  return s.request.kind === 'streaming' && !!s.request.snapshot && s.content.kind === 'forest'
}

function settle(s: ForestState, response: ForestResponse): ForestState {
  const next = settleContent(s, response)
  return { ...next, savedIndex: savedIndexOf(next.saved, next.content) }
}

function settleContent(s: ForestState, response: ForestResponse): ForestState {
  if (response.endpoints.length > 0) {
    const highlight = streamedSnapshot(s) ? {} : { ...NO_HIGHLIGHT, onGraph: true }
    return { ...s, ...highlight, request: { kind: 'idle' }, content: { kind: 'forest', response }, notice: 'found' }
  }
  if (s.content.kind === 'forest') return { ...s, request: { kind: 'idle' }, notice: 'empty-kept' }
  return { ...s, request: { kind: 'idle' }, content: { kind: 'empty', response }, notice: null }
}

function reduceStream(s: ForestState, e: ForestStreamEvent): ForestState {
  if (e.type === 'done') return settle(s, e.forest)
  if (e.type === 'error') return { ...s, request: { kind: 'failed', error: e.kind, retryAfterSeconds: null }, notice: null }
  // Stages feed the activity log (progress/model.ts), not the forest.
  if (e.type === 'stage') return s

  const request = s.request.kind === 'streaming' ? s.request : { kind: 'streaming' as const, snapshot: null, paths: {} }
  const { paths } = request
  switch (e.type) {
    case 'forest': {
      const next = { ...s, request: { ...request, snapshot: e.forest } }
      if (e.forest.endpoints.length === 0) return next
      const highlight = streamedSnapshot(s) ? {} : { ...NO_HIGHLIGHT, onGraph: true }
      return { ...next, ...highlight, content: { kind: 'forest', response: e.forest } }
    }
    case 'hop': {
      const path = paths[e.pathId]
      if (path && path.status !== 'pending') {
        console.debug('[forest] hop for a path already judged, ignored', { pathId: e.pathId })
        return s
      }
      const hop = { from: e.from, to: e.to, ground: e.ground }
      const updated: StreamPath = path
        ? { ...path, hops: [...path.hops, hop] }
        : { id: e.pathId, facet: e.facet, hops: [hop], status: 'pending' }
      return { ...s, request: { ...request, paths: { ...paths, [e.pathId]: updated } } }
    }
    case 'kept':
    case 'rejected': {
      const path = paths[e.pathId]
      if (path?.status !== 'pending') {
        console.debug('[forest] verdict for a path that is not pending, ignored', { pathId: e.pathId, verdict: e.type })
        return s
      }
      const updated: StreamPath = e.type === 'kept'
        ? { ...path, status: 'kept', endpoint: e.endpoint, score: e.score }
        : { ...path, status: 'rejected' }
      return { ...s, request: { ...request, paths: { ...paths, [e.pathId]: updated } } }
    }
  }
}
