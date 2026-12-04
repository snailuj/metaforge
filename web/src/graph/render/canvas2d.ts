// The canvas layer: draws a frame on a 2D canvas and does nothing else. It never
// reads graph state, runs physics or answers clicks. Everything it draws comes
// from the frame, so the same frame always gives the same picture.
//
// Order: lines, then word marks far to near, then labels at the boxes label
// placement chose (labels.ts), so text is never under a line or a mark.

import type { DrawNode, Layer, NodeKind } from '../frame'
import { LABEL_STYLES, type MeasureText } from '../labels'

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
}

export interface CanvasLayer extends Layer {
  /** Width of a label's text in its font, CSS pixels: hand it to placeLabels. Works once mounted. */
  measure: MeasureText
}

const defaultContext = (canvas: HTMLCanvasElement) => canvas.getContext('2d')

export function createCanvasLayer(options: CanvasLayerOptions = {}): CanvasLayer {
  const getContext = options.context ?? defaultContext
  let canvas: HTMLCanvasElement | null = null
  let ctx: CanvasRenderingContext2D | null = null
  let width = 0
  let height = 0
  let pixelRatio = 1
  const widths = new Map<string, number>()

  function measure(text: string, kind: NodeKind): number {
    if (!ctx) throw new Error('canvas layer: measure called before mount')
    const font = LABEL_STYLES[kind].font
    const key = `${font}\u0000${text}`
    let w = widths.get(key)
    if (w === undefined) {
      ctx.font = font
      w = ctx.measureText(text).width
      widths.set(key, w)
    }
    return w
  }

  function drawLabel(c: CanvasRenderingContext2D, n: DrawNode): void {
    const box = n.labelBox!
    const style = LABEL_STYLES[n.kind]
    const mid = box.y + box.h / 2
    c.font = style.font
    c.textBaseline = 'middle'
    // The text sits against the box's right inner edge and the mark against its
    // left, so drawing needs no measuring and cannot disagree with placement.
    if (n.mark) {
      c.textAlign = 'left'
      c.fillStyle = n.colour
      c.fillText(n.mark, box.x + style.padX, mid)
    }
    c.textAlign = 'right'
    c.fillStyle = n.colour
    c.fillText(n.label, box.x + box.w - style.padX, mid)
  }

  return {
    measure,

    mount(host) {
      canvas = document.createElement('canvas')
      canvas.style.display = 'block'
      ctx = getContext(canvas)
      if (!ctx) throw new Error('canvas layer: this browser gave no 2D canvas context')
      host.appendChild(canvas)
    },

    resize(w, h, ratio) {
      if (!canvas) return
      width = w
      height = h
      pixelRatio = ratio
      canvas.width = Math.max(1, Math.round(w * ratio))
      canvas.height = Math.max(1, Math.round(h * ratio))
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
    },

    draw(frame) {
      const c = ctx
      if (!c) return
      c.save()
      c.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      c.clearRect(0, 0, width, height)
      for (const e of frame.edges) {
        c.globalAlpha = e.opacity
        c.strokeStyle = e.colour
        c.lineWidth = e.width
        c.beginPath()
        c.moveTo(e.x1, e.y1)
        c.lineTo(e.x2, e.y2)
        c.stroke()
      }
      for (const n of frame.nodes) {
        c.globalAlpha = n.opacity
        c.fillStyle = n.colour
        c.beginPath()
        c.arc(n.x, n.y, n.radius, 0, Math.PI * 2)
        c.fill()
      }
      c.globalAlpha = 1
      for (const n of frame.nodes) if (n.labelBox) drawLabel(c, n)
      c.restore()
    },

    destroy() {
      canvas?.remove()
      canvas = null
      ctx = null
      widths.clear()
    },
  }
}
