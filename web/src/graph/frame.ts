import type { GraphLink, GraphNode, Rarity, RelationType } from './types'
import { projector, type Camera, type Projected } from './camera'
import { resolveEndpoint } from './transform'
import { NODE_COLOURS, RARITY_COLOURS, DEFAULT_NODE_COLOUR } from './colours'

export type GlowMethod = 'full' | 'sprite' | 'off'

/** What a word is, which decides how a layer draws it. */
export type NodeKind = 'central' | Rarity | 'forest-source' | 'forest-endpoint' | 'forest-hop'

export interface DrawNode {
  id: string
  /** Where the word sits in the layout's position array. */
  index: number
  /** CSS pixels from the viewport's top left. */
  x: number
  y: number
  /** Distance along the view direction; larger is farther. */
  depth: number
  /** CSS pixels, after perspective. */
  radius: number
  kind: NodeKind
  label: string
  /** A hex colour; the transparency is in `opacity`. */
  colour: string
  opacity: number
  lit: boolean
}

export interface DrawEdge {
  /** Indexes into `Frame.nodes`. */
  a: number
  b: number
  colour: string
  opacity: number
  width: number
}

export interface Frame {
  time: number
  /** Far to near, so a layer paints them in order. */
  nodes: DrawNode[]
  edges: DrawEdge[]
  glow: GlowMethod
}

/** Draws a frame and nothing else: it never reads graph state, runs physics or answers clicks. */
export interface Layer {
  mount(host: HTMLElement): void
  resize(width: number, height: number, pixelRatio: number): void
  draw(frame: Frame): void
  destroy(): void
}

/** The part of the layout a frame reads (see layout.ts). */
export interface LayoutView {
  positions(): Float32Array
  indexOf(id: string): number
  readonly size: number
}

export interface FrameFilters {
  hiddenRarities: ReadonlySet<Rarity>
  hiddenRelations: ReadonlySet<RelationType>
  /** What the source reaches through shown relations; null means everything. */
  reach: ReadonlySet<string> | null
}

export interface FrameInput {
  nodes: readonly GraphNode[]
  links: readonly GraphLink[]
  layout: LayoutView
  filters: FrameFilters
  camera: Camera
  time: number
  glow?: GlowMethod
}

/** The old renderer's nodeRelSize: a word of value `val` is a sphere of radius 0.5 * cbrt(val). */
const NODE_REL_SIZE = 0.5

function isVisible(node: GraphNode, filters: FrameFilters): boolean {
  if (node.relationType === 'metaphor') return false
  if (node.relationType === 'central') return true
  if (filters.reach && !filters.reach.has(node.id)) return false
  return !filters.hiddenRarities.has(node.rarity ?? 'unusual')
}

export function buildFrame(input: FrameInput): Frame {
  const { nodes, links, layout, filters, camera, time } = input
  const project = projector(camera)
  const pos = layout.positions()
  const scratch: Projected = { x: 0, y: 0, depth: 0, radius: 0 }
  const drawn: DrawNode[] = []
  for (const node of nodes) {
    if (!isVisible(node, filters)) continue
    const i = layout.indexOf(node.id)
    if (i < 0) continue
    if (!project(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], NODE_REL_SIZE * Math.cbrt(node.val), scratch)) continue
    drawn.push({
      id: node.id,
      index: i,
      x: scratch.x,
      y: scratch.y,
      depth: scratch.depth,
      radius: scratch.radius,
      kind: node.relationType === 'central' ? 'central' : node.rarity ?? 'unusual',
      label: node.word,
      colour: node.relationType === 'central' ? NODE_COLOURS.central : RARITY_COLOURS[node.rarity ?? 'unusual'] ?? DEFAULT_NODE_COLOUR,
      opacity: 1,
      lit: false,
    })
  }
  drawn.sort((p, q) => q.depth - p.depth)

  // Layout index to frame index, so a line finds its two words without a map lookup by name.
  const slot = new Int32Array(layout.size).fill(-1)
  for (let k = 0; k < drawn.length; k++) slot[drawn[k].index] = k
  const edges: DrawEdge[] = []
  for (const link of links) {
    if (link.metaphor || filters.hiddenRelations.has(link.relationType)) continue
    const a = layout.indexOf(resolveEndpoint(link.source))
    const b = layout.indexOf(resolveEndpoint(link.target))
    if (a < 0 || b < 0 || slot[a] < 0 || slot[b] < 0) continue
    edges.push({ a: slot[a], b: slot[b], colour: DEFAULT_NODE_COLOUR, opacity: 0.09, width: 1 })
  }
  return { time, nodes: drawn, edges, glow: input.glow ?? 'full' }
}
