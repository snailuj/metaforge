// The canvas layer: draws a frame on a 2D canvas and does nothing else. It never
// reads graph state, runs physics or answers clicks. Everything it draws comes
// from the frame, so the same frame always gives the same picture.
//
// Order: lines (lit ones last), then word marks far to near, then labels at the
// boxes label placement chose (labels.ts), so text is never under a line or a mark.
// The grounds of lit lines go first among the labels.
// Every drawn word paints its mark, a pill word too (the pill covers it).
//
// Extent: a mark paints inside its word's radius, strokes and rings included, so
// the circle pick hits (pick.ts) holds everything the mark paints. The selection
// and pressed rings sit at the edge and the mark shrinks inside them. The frame
// sets the least radius (MIN_MARK_RADIUS), so pick sees it too.
//
// Labels: a label is drawn at its word's labelScale (near words larger, far
// ones smaller) by scaling the canvas about the box's corner, so one font per
// kind serves every size, and at labelOpacity times labelFade, so a label eases
// in and out (labels.ts, Labels-Hold-Their-Place).
//
// Home: the central word wears a small crown over its pill, the sign of the
// word the graph is built around.
//
// Loading: a word whose own words are being fetched (DrawNode.loading) gets a
// ring that turns round its mark, with a pulse spreading from it; under reduced
// motion a still dashed ring. It is drawn under the labels and outside the
// word's radius: decoration, not part of what a click hits. A pill word gets a
// running dashed outline round its pill instead.
//
// Depth: far marks and lines fade toward DEPTH_FADE of their opacity, measured
// across the frame's own nearest and farthest words. Labels do not fade with
// depth, so text keeps its contrast; lit and central words do not either.
//
// Line width is not scaled by perspective. The frame's widths are flat CSS
// pixels and stay so: a canvas line has one width along its length, and a line
// cut at the near plane would take its scale from a point at the viewer's eye.
// Thin flat lines are also the mockup's look. Depth reads from the fade instead.

import type { DrawEdge, DrawNode, Frame, GlowMethod, LabelBox, Layer, NodeKind } from '../frame'
import { GROUND, LABEL_STYLES, SELECT_RING, type LabelKind, type MeasureText } from '../labels'
import { FOREST_COLOURS, NODE_COLOURS, LABEL_HALO, labelColour, withAlpha } from '../colours'

/** An offscreen surface for a pre-drawn glow. */
export interface SpriteTarget {
  canvas: CanvasImageSource
  ctx: CanvasRenderingContext2D
}

export interface CanvasLayerOptions {
  /** The 2D context of the layer's canvas. Tests pass a recording stub. */
  context?: (canvas: HTMLCanvasElement) => CanvasRenderingContext2D | null
  /** Builds an offscreen surface for a glow sprite, in device pixels. Tests pass a stub. */
  makeCanvas?: (widthPx: number, heightPx: number) => SpriteTarget
  /** Fires `loadingdone` when web fonts arrive, so widths are measured again. Defaults to document.fonts. */
  fonts?: EventTarget | null
  /** Called after a late web font has made the measured widths stale, so the owner can place labels again. Never called after destroy. */
  onMeasureChange?: () => void
}

export interface CanvasLayer extends Layer {
  /** Width of a label's text in its font, CSS pixels: hand it to placeLabels. Works once mounted. */
  measure: MeasureText
}

// Mirrors of tokens in styles/tokens.css; a canvas cannot read CSS custom properties.
const INK = {
  onGold: '#1a1a2e', // --colour-bg-primary
  text: '#e8e0d4', // --colour-text-primary
  plate: 'rgba(8, 18, 30, 0.94)', // --colour-forest-label-bg-strong
  halo: withAlpha(LABEL_HALO.colour, LABEL_HALO.alpha), // --colour-forest-label-bg
  branchDim: 'rgba(92, 200, 224, 0.4)', // --colour-forest-branch-dim
  ground: '#9fd9e6', // --colour-forest-ground
} as const

/** Opacity left on the farthest mark and line, as a share of their own. */
const DEPTH_FADE = 0.45
/** Width of the selection and pressed rings round a mark, CSS pixels; thinner on a small mark. */
const RING = 2
/** Clear space between a ring and what it encloses. */
const RING_GAP = 1
/** How far a pressed pill's outline sits inside the pill, and its width. */
const PRESS_INSET = 2.5
const PRESS_WIDTH = 1.5
/** Corner radius of the box the grounds sit in, CSS pixels. */
const GROUND_RADIUS = 3
/** Shortest arrowhead drawn, CSS pixels: the frame's 3.5 is too small to read flat. */
const MIN_ARROW = 6
/** Where along a line its arrowhead sits, as the old renderer placed it. */
const ARROW_AT = 0.92
const SPARK_RADIUS = 1.5
/** Sparks are brighter than the line they run along. */
const SPARK_BOOST = 1.6
const HALO_WIDTH = 4
/** The loading ring: how far outside the mark it sits, its least radius, width and one turn's time, CSS pixels and ms. */
const LOADING = { gap: 5, minRadius: 10, width: 2, turnMs: 1100, pulseMs: 1300, pulseReach: 14, arc: Math.PI * 0.6 } as const
/** The home crown: width and height over the pill, and the space between them, CSS pixels. */
const CROWN = { width: 17, height: 9, gap: 3 } as const

// Glow, as the speed test drew it (perf/draw.ts): 'full' is the canvas's live
// blur, 'sprite' a halo painted once per pill size and stamped, 'off' none.
// Lines glow only under live blur; a stamped halo fits a pill, not a line.
interface Glow {
  /** Tells glows apart in a sprite's key. */
  id: number
  /** CSS pixels. */
  blur: number
  /** A hex colour; the halo's own stops set its transparency. */
  colour: string
  /** The colour live blur casts. */
  shadow: string
}
const GLOW = {
  centre: { id: 0, blur: 18, colour: NODE_COLOURS.central, shadow: withAlpha(NODE_COLOURS.central, 0.5) },
  lit: { id: 1, blur: 12, colour: FOREST_COLOURS.branch, shadow: withAlpha(FOREST_COLOURS.branch, 0.55) },
  line: { id: 2, blur: 10, colour: FOREST_COLOURS.branch, shadow: withAlpha(FOREST_COLOURS.branch, 0.55) },
} as const satisfies Record<string, Glow>
/** Pill widths share a sprite per step of this many CSS pixels; each stamp is stretched to its own pill. */
const SPRITE_STEP = 16
/** Sprites kept at once. One per glow, pill height and width step: far fewer than this on any screen. */
const MAX_SPRITES = 64

const TAU = Math.PI * 2
const isCentre = (kind: NodeKind) => kind === 'central' || kind === 'forest-source'

/** A box with rounded corners; a pill by default. */
function roundedBox(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius = Math.min(h, w) / 2): void {
  const r = Math.min(radius, h / 2, w / 2)
  c.beginPath()
  c.moveTo(x + r, y)
  c.arcTo(x + w, y, x + w, y + h, r)
  c.arcTo(x + w, y + h, x, y + h, r)
  c.arcTo(x, y + h, x, y, r)
  c.arcTo(x, y, x + w, y, r)
  c.closePath()
}

/** A ring whose outer edge is at radius r, so its stroke stays inside r. Returns the radius left inside it. */
function ring(c: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string): number {
  const lw = Math.min(RING, r / 2)
  c.lineWidth = lw
  c.strokeStyle = colour
  c.beginPath()
  c.arc(x, y, r - lw / 2, 0, TAU)
  c.stroke()
  return r - lw - RING_GAP
}

/** The word's shape, with its outer edge at radius r. */
function drawShape(c: CanvasRenderingContext2D, n: DrawNode, r: number): void {
  c.fillStyle = n.colour
  c.strokeStyle = n.colour
  c.beginPath()
  switch (n.kind) {
    case 'unusual':
      c.moveTo(n.x, n.y - r)
      c.lineTo(n.x + r, n.y)
      c.lineTo(n.x, n.y + r)
      c.lineTo(n.x - r, n.y)
      c.closePath()
      c.fill()
      return
    case 'rare': {
      const lw = Math.min(r / 2, Math.max(1, r * 0.4))
      c.lineWidth = lw
      c.arc(n.x, n.y, r - lw / 2, 0, TAU)
      c.stroke()
      c.beginPath()
      c.arc(n.x, n.y, Math.min(r - lw, Math.max(0.8, r * 0.35)), 0, TAU)
      c.fill()
      return
    }
    case 'forest-hop': {
      // Corners on the circle.
      const h = r / Math.SQRT2
      c.rect(n.x - h, n.y - h, 2 * h, 2 * h)
      c.fill()
      return
    }
    case 'forest-endpoint': {
      // Seen when its pill gave way: a ring where the pill would be.
      const lw = Math.min(1.4, r / 2)
      c.lineWidth = lw
      c.arc(n.x, n.y, r - lw / 2, 0, TAU)
      c.stroke()
      return
    }
    default:
      c.arc(n.x, n.y, r, 0, TAU)
      c.fill()
  }
}

/** The mark, with its selection ring outermost, then the pressed ring, then the shape inside both. */
function drawMark(c: CanvasRenderingContext2D, n: DrawNode, alpha: number): void {
  let r = n.radius
  if (n.selected || n.pressed) {
    c.globalAlpha = 1
    if (n.selected) r = ring(c, n.x, n.y, r, FOREST_COLOURS.live)
    if (n.pressed && r > 0) r = ring(c, n.x, n.y, r, INK.text)
  }
  if (!(r > 0)) return
  c.globalAlpha = alpha
  drawShape(c, n, r)
}

function drawText(c: CanvasRenderingContext2D, n: DrawNode, x: number, y: number, w: number, h: number, colour: string, halo: boolean): void {
  const style = LABEL_STYLES[n.kind]
  const mid = y + h / 2
  c.font = style.font
  c.textBaseline = 'middle'
  if (halo) {
    c.lineWidth = HALO_WIDTH
    c.lineJoin = 'round'
    c.strokeStyle = INK.halo
  }
  // The text sits against the box's right inner edge and the mark against its
  // left, so drawing needs no measuring and cannot disagree with placement.
  if (n.mark) {
    c.textAlign = 'left'
    if (halo) c.strokeText(n.mark, x + style.padX, mid)
    c.fillStyle = FOREST_COLOURS.live
    c.fillText(n.mark, x + style.padX, mid)
  }
  c.textAlign = 'right'
  if (halo) c.strokeText(n.label, x + w - style.padX, mid)
  c.fillStyle = colour
  c.fillText(n.label, x + w - style.padX, mid)
}

/** The home crown, centred on `cx` with its base at `baseY`: three points on a band. */
function drawCrown(c: CanvasRenderingContext2D, cx: number, baseY: number, colour: string): void {
  const half = CROWN.width / 2
  const top = baseY - CROWN.height
  c.beginPath()
  c.moveTo(cx - half, baseY)
  c.lineTo(cx - half, top + 2)
  c.lineTo(cx - half / 2, top + 5.5)
  c.lineTo(cx, top)
  c.lineTo(cx + half / 2, top + 5.5)
  c.lineTo(cx + half, top + 2)
  c.lineTo(cx + half, baseY)
  c.closePath()
  // A dark edge keeps the crown's shape against a bright word passing behind it.
  c.lineJoin = 'round'
  c.lineWidth = 2.5
  c.strokeStyle = INK.onGold
  c.stroke()
  c.fillStyle = colour
  c.fill()
}

/** The loading ring round a word's mark: two arcs that turn and a pulse that spreads, or a still dashed ring. */
function drawLoadingRing(c: CanvasRenderingContext2D, n: DrawNode, time: number, still: boolean): void {
  const r = Math.max(n.radius + LOADING.gap, LOADING.minRadius)
  c.strokeStyle = NODE_COLOURS.central
  c.lineWidth = LOADING.width
  c.lineCap = 'round'
  if (still) {
    c.globalAlpha = 0.95
    c.setLineDash([4, 4])
    c.beginPath()
    c.arc(n.x, n.y, r, 0, TAU)
    c.stroke()
    c.setLineDash([])
    c.lineCap = 'butt'
    return
  }
  c.globalAlpha = 0.28
  c.beginPath()
  c.arc(n.x, n.y, r, 0, TAU)
  c.stroke()
  const turn = ((time % LOADING.turnMs) / LOADING.turnMs) * TAU
  c.globalAlpha = 0.95
  for (let k = 0; k < 2; k++) {
    c.beginPath()
    c.arc(n.x, n.y, r, turn + k * Math.PI, turn + k * Math.PI + LOADING.arc)
    c.stroke()
  }
  const pulse = (time % LOADING.pulseMs) / LOADING.pulseMs
  c.globalAlpha = 0.5 * (1 - pulse)
  c.lineWidth = 1.5
  c.beginPath()
  c.arc(n.x, n.y, r + LOADING.pulseReach * pulse, 0, TAU)
  c.stroke()
  c.lineCap = 'butt'
}

/** The sparks the flicker threw, each a dot at the share of the line it has run. */
function drawSparks(c: CanvasRenderingContext2D, e: DrawEdge, alpha: number): void {
  c.globalAlpha = alpha
  c.fillStyle = FOREST_COLOURS.spark
  c.beginPath()
  for (const t of e.sparks!) {
    const px = e.x1 + (e.x2 - e.x1) * t
    const py = e.y1 + (e.y2 - e.y1) * t
    c.moveTo(px + SPARK_RADIUS, py)
    c.arc(px, py, SPARK_RADIUS, 0, TAU)
  }
  c.fill()
}

/** A lit line's grounds, as the old renderer's .mf-ground-label: a dark plate with a branch bar down its start edge, a centred row per ground. The bar sits at the box's inline start, as the old label's border-inline-start did. */
function drawGrounds(c: CanvasRenderingContext2D, box: LabelBox, rows: readonly string[], rtl: boolean): void {
  c.globalAlpha = 1
  roundedBox(c, box.x, box.y, box.w, box.h, GROUND_RADIUS)
  c.fillStyle = INK.plate
  c.fill()
  c.save()
  c.clip()
  c.fillStyle = FOREST_COLOURS.branch
  c.fillRect(rtl ? box.x + box.w - GROUND.bar : box.x, box.y, GROUND.bar, box.h)
  c.restore()
  c.font = GROUND.font
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillStyle = INK.ground
  const mid = (rtl ? box.x : box.x + GROUND.bar) + (box.w - GROUND.bar) / 2
  for (let k = 0; k < rows.length; k++) c.fillText(rows[k], mid, box.y + GROUND.padTop + (k + 0.5) * GROUND.row)
}

const defaultContext = (canvas: HTMLCanvasElement) => canvas.getContext('2d')

function defaultMakeCanvas(widthPx: number, heightPx: number): SpriteTarget {
  const canvas = document.createElement('canvas')
  canvas.width = widthPx
  canvas.height = heightPx
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas layer: no 2D context for a glow sprite')
  return { canvas, ctx }
}

export function createCanvasLayer(options: CanvasLayerOptions = {}): CanvasLayer {
  const getContext = options.context ?? defaultContext
  const makeCanvas = options.makeCanvas ?? defaultMakeCanvas
  const sprites = new Map<number, SpriteTarget>()
  const widths = new Map<LabelKind, Map<string, number>>()
  const fonts = options.fonts !== undefined ? options.fonts : (globalThis.document?.fonts ?? null)
  // A width measured in a fallback font is wrong once the web font arrives.
  const forgetWidths = () => {
    widths.clear()
    options.onMeasureChange?.()
  }
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  let width = 0
  let height = 0
  let pixelRatio = 1
  /** Whether the canvas sits on a right-to-left page, read at each resize. */
  let rtl = false
  // The depth range of the frame being drawn, set at the start of each draw.
  let nearest = 0
  let depthSpan = 0

  /** Share of its opacity a mark or line keeps at this depth: 1 at the nearest word, DEPTH_FADE at the farthest. */
  const fade = (depth: number) => (depthSpan > 0 ? 1 - (1 - DEPTH_FADE) * ((depth - nearest) / depthSpan) : 1)
  // A missing end is behind the viewer, so nearer than any drawn word.
  const endFade = (nodes: readonly DrawNode[], i: number) => (i >= 0 ? fade(nodes[i].depth) : 1)

  function measure(text: string, kind: LabelKind): number {
    if (!ctx) throw new Error('canvas layer: measure called before mount')
    let byText = widths.get(kind)
    if (!byText) {
      byText = new Map()
      widths.set(kind, byText)
    }
    let w = byText.get(text)
    if (w === undefined) {
      ctx.font = kind === 'ground' ? GROUND.font : LABEL_STYLES[kind].font
      w = ctx.measureText(text).width
      byText.set(text, w)
    }
    return w
  }

  /**
   * A pill's halo, painted once at this pixel ratio for its glow, height and
   * width step: a radial gradient stretched to the pill's shape. The caller
   * stretches it the last few pixels to the pill's own width.
   */
  function sprite(w: number, h: number, glow: Glow): CanvasImageSource {
    const margin = glow.blur * 2
    const step = Math.max(1, Math.ceil(w / SPRITE_STEP))
    const height = Math.ceil(h)
    const key = (step * 1024 + height) * 4 + glow.id
    let target = sprites.get(key)
    if (!target) {
      // The oldest goes first, so a screen with fewer sizes than the cap never rebuilds one.
      if (sprites.size >= MAX_SPRITES) sprites.delete(sprites.keys().next().value!)
      const cssW = step * SPRITE_STEP + 2 * margin
      const cssH = height + 2 * margin
      target = makeCanvas(Math.ceil(cssW * pixelRatio), Math.ceil(cssH * pixelRatio))
      const g = target.ctx
      g.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      g.translate(cssW / 2, cssH / 2)
      g.scale(cssW / 2, cssH / 2)
      const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1)
      grad.addColorStop(0, withAlpha(glow.colour, 0.7))
      grad.addColorStop(Math.min(0.9, (height / cssH) * 0.9), withAlpha(glow.colour, 0.5))
      grad.addColorStop(1, withAlpha(glow.colour, 0))
      g.fillStyle = grad
      g.fillRect(-1, -1, 2, 2)
      sprites.set(key, target)
    }
    return target.canvas
  }

  /** Fill the current path with the pill's glow behind it, by the frame's method. */
  function fillGlowing(c: CanvasRenderingContext2D, method: GlowMethod, glow: Glow | null, x: number, y: number, w: number, h: number): void {
    if (glow && method === 'sprite') {
      const margin = glow.blur * 2
      c.drawImage(sprite(w, h, glow), x - margin, y - margin, w + 2 * margin, h + 2 * margin)
    } else if (glow && method === 'full') {
      // Live blur ignores the canvas transform, so it is given in device pixels.
      c.shadowBlur = glow.blur * pixelRatio
      c.shadowColor = glow.shadow
    }
    c.fill()
    if (glow && method === 'full') c.shadowBlur = 0
  }

  /** `alpha` is the line's strength now; `steady` is it without the flicker, which sparks ignore, as the old renderer's did. */
  function drawEdge(c: CanvasRenderingContext2D, e: DrawEdge, alpha: number, steady: number, method: GlowMethod): void {
    c.globalAlpha = alpha
    c.strokeStyle = e.colour
    c.lineWidth = e.width
    c.beginPath()
    c.moveTo(e.x1, e.y1)
    c.lineTo(e.x2, e.y2)
    const blur = e.lit && method === 'full'
    if (blur) {
      c.shadowBlur = GLOW.line.blur * pixelRatio
      c.shadowColor = GLOW.line.shadow
    }
    c.stroke()
    if (blur) c.shadowBlur = 0
    const dx = e.x2 - e.x1
    const dy = e.y2 - e.y1
    const length = Math.hypot(dx, dy)
    // An arrow points at word b; with b behind the viewer there is nothing to point at.
    if (e.arrow > 0 && e.b >= 0 && length > 0) {
      const l = Math.max(e.arrow, MIN_ARROW)
      const ux = dx / length, uy = dy / length
      const tx = e.x1 + dx * ARROW_AT, ty = e.y1 + dy * ARROW_AT
      const bx = tx - ux * l, by = ty - uy * l
      const half = l * 0.4
      c.fillStyle = e.colour
      c.beginPath()
      c.moveTo(tx, ty)
      c.lineTo(bx - uy * half, by + ux * half)
      c.lineTo(bx + uy * half, by - ux * half)
      c.closePath()
      c.fill()
    }
    if (e.particles > 0) {
      c.globalAlpha = Math.min(1, alpha * SPARK_BOOST)
      c.fillStyle = FOREST_COLOURS.spark
      c.beginPath()
      // The frame says where the dots have run to; the layer adds no motion of its own.
      const run = e.particleAt ?? 0
      for (let k = 0; k < e.particles; k++) {
        const t0 = (k + 0.5) / e.particles + run
        const t = t0 - Math.floor(t0)
        const px = e.x1 + dx * t, py = e.y1 + dy * t
        c.moveTo(px + SPARK_RADIUS, py)
        c.arc(px, py, SPARK_RADIUS, 0, TAU)
      }
      c.fill()
    }
    if (e.sparks && e.sparks.length > 0) drawSparks(c, e, Math.min(1, steady * SPARK_BOOST))
  }

  /** Two passes, unlit then lit, so lit lines sit over the rest. */
  function drawLines(c: CanvasRenderingContext2D, frame: Frame): void {
    const nodes = frame.nodes
    for (let pass = 0; pass < 2; pass++) {
      const lit = pass === 1
      for (const e of frame.edges) {
        if (e.lit !== lit) continue
        const steady = e.opacity * (lit ? 1 : Math.min(endFade(nodes, e.a), endFade(nodes, e.b)))
        const alpha = steady * (e.flicker ?? 1)
        if (alpha > 0) drawEdge(c, e, alpha, steady, frame.glow)
      }
    }
  }

  /** The label's own shape and text, in a box of its style's size: a gold pill, a dark plate, or haloed text. */
  function drawLabelBody(c: CanvasRenderingContext2D, n: DrawNode, method: GlowMethod, x: number, y: number, w: number, h: number): void {
    if (isCentre(n.kind)) {
      roundedBox(c, x, y, w, h)
      c.fillStyle = n.colour
      fillGlowing(c, method, GLOW.centre, x, y, w, h)
      drawText(c, n, x, y, w, h, INK.onGold, false)
    } else if (n.kind === 'forest-endpoint') {
      roundedBox(c, x, y, w, h)
      c.fillStyle = INK.plate
      fillGlowing(c, method, n.lit ? GLOW.lit : null, x, y, w, h)
      c.lineWidth = n.lit ? 1.8 : 1.1
      c.strokeStyle = n.lit ? FOREST_COLOURS.spark : INK.branchDim
      c.stroke()
      drawText(c, n, x, y, w, h, n.colour, false)
    } else {
      drawText(c, n, x, y, w, h, labelColour(n.kind, n.colour, n.lit), true)
    }
  }

  /** What a pill shows of its word's state: the pressed outline inside it, and the running dashes of a word that is loading. */
  function drawPillState(c: CanvasRenderingContext2D, n: DrawNode, frame: Frame, x: number, y: number, w: number, h: number): void {
    if (n.pressed) {
      // Dark on the gold pill, light on the dark plate: either way unlike the gold selection ring.
      c.lineWidth = PRESS_WIDTH
      c.strokeStyle = isCentre(n.kind) ? INK.onGold : INK.text
      roundedBox(c, x + PRESS_INSET, y + PRESS_INSET, w - 2 * PRESS_INSET, h - 2 * PRESS_INSET)
      c.stroke()
    }
    if (n.loading) {
      // The pill covers the mark and its ring, so the pill's own outline runs instead.
      c.lineWidth = LOADING.width
      c.strokeStyle = NODE_COLOURS.central
      c.setLineDash([9, 7])
      c.lineDashOffset = frame.reducedMotion ? 0 : -(frame.time % 1600) / 100
      roundedBox(c, x - 4, y - 4, w + 8, h + 8)
      c.stroke()
      c.setLineDash([])
      c.lineDashOffset = 0
    }
  }

  function drawLabel(c: CanvasRenderingContext2D, n: DrawNode, frame: Frame): void {
    const placed = n.labelBox!
    // Hand-built frames in older tests carry no scale or fade.
    const scale = n.labelScale > 0 ? n.labelScale : 1
    const alpha = n.labelOpacity * (n.labelFade ?? 1)
    if (!(alpha > 0)) return
    // Scaled about the box's corner: inside, the label is drawn at its style's own size.
    const scaled = scale !== 1
    if (scaled) c.setTransform(pixelRatio * scale, 0, 0, pixelRatio * scale, pixelRatio * placed.x, pixelRatio * placed.y)
    const bx = scaled ? 0 : placed.x, by = scaled ? 0 : placed.y, bw = placed.w / scale, bh = placed.h / scale
    const inset = n.selected ? SELECT_RING : 0
    const x = bx + inset, y = by + inset, w = bw - 2 * inset, h = bh - 2 * inset
    // The frame gives a hovered ghost's label 1 and a lit ghost its own fade, as the old renderer did.
    c.globalAlpha = alpha
    drawLabelBody(c, n, frame.glow, x, y, w, h)
    if (LABEL_STYLES[n.kind].pill) drawPillState(c, n, frame, x, y, w, h)
    // Over the box, clear of the selection ring.
    if (n.home) drawCrown(c, bx + bw / 2, by - CROWN.gap, NODE_COLOURS.central)
    if (n.selected) {
      c.globalAlpha = 1
      c.lineWidth = 2
      c.strokeStyle = FOREST_COLOURS.live
      roundedBox(c, bx + 1, by + 1, bw - 2, bh - 2)
      c.stroke()
    }
    if (scaled) c.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  }

  /** Everything over the marks: loading rings, then the grounds of lit lines, then word labels. */
  function drawOverMarks(c: CanvasRenderingContext2D, frame: Frame): void {
    const nodes = frame.nodes
    // A pill covers its mark, so a loading pill word shows it on the pill instead (drawPillState).
    for (const n of nodes) if (n.loading && n.opacity > 0 && !(n.labelBox && LABEL_STYLES[n.kind].pill)) drawLoadingRing(c, n, frame.time, frame.reducedMotion ?? false)
    // Grounds before word labels: the old renderer kept lit words above them.
    for (const e of frame.edges) if (e.labelBox && e.labelRows) drawGrounds(c, e.labelBox, e.labelRows, rtl)
    for (const n of nodes) if (n.labelBox && n.opacity > 0) drawLabel(c, n, frame)
  }

  return {
    measure,

    mount(host) {
      canvas = document.createElement('canvas')
      canvas.style.display = 'block'
      ctx = getContext(canvas)
      if (!ctx) throw new Error('canvas layer: this browser gave no 2D canvas context')
      host.appendChild(canvas)
      fonts?.addEventListener('loadingdone', forgetWidths)
    },

    resize(w, h, ratio) {
      if (!canvas) {
        console.warn('canvas layer: ignored a resize before mount; size it again once mounted')
        return
      }
      const valid = (v: number) => v > 0 && Number.isFinite(v)
      if (!(valid(w) && valid(h) && valid(ratio))) {
        console.warn('canvas layer: ignored a resize to', w, h, 'at pixel ratio', ratio)
        return
      }
      // Sprites are painted at one sharpness; a new ratio needs them painted again.
      if (ratio !== pixelRatio) sprites.clear()
      width = w
      height = h
      pixelRatio = ratio
      canvas.width = Math.max(1, Math.round(w * ratio))
      canvas.height = Math.max(1, Math.round(h * ratio))
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
      // Read here, not per frame: a style read each frame would force style work.
      rtl = globalThis.getComputedStyle?.(canvas).direction === 'rtl'
    },

    draw(frame) {
      const c = ctx
      if (!c) return
      const nodes = frame.nodes
      let far = -Infinity
      nearest = Infinity
      for (const n of nodes) {
        if (n.depth < nearest) nearest = n.depth
        if (n.depth > far) far = n.depth
      }
      depthSpan = far - nearest

      c.save()
      c.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      c.clearRect(0, 0, width, height)
      drawLines(c, frame)
      // A word at zero opacity is not drawn at all, rings and label included, as pick.ts skips it.
      for (const n of nodes) if (n.opacity > 0) drawMark(c, n, n.opacity * (n.lit || isCentre(n.kind) ? 1 : fade(n.depth)))
      drawOverMarks(c, frame)
      c.restore()
    },

    destroy() {
      fonts?.removeEventListener('loadingdone', forgetWidths)
      canvas?.remove()
      canvas = null
      ctx = null
      widths.clear()
      sprites.clear()
    },
  }
}
