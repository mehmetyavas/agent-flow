import type { Agent } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import { NOTICE } from '@/lib/canvas-constants'
import type { VisualEffect } from './draw-effects'
import { drawArrowHead } from './draw-teams'
import { truncateText } from './draw-misc'

/** Break text into at most `max` lines; the last one says when there is more */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const lines: string[] = []
  let line = ''
  const words = text.split(' ')
  for (const [i, word] of words.entries()) {
    const longer = line ? `${line} ${word}` : word
    if (!line || ctx.measureText(longer).width <= width) { line = longer; continue }
    if (lines.length === max - 1) return [...lines, truncateText(ctx, [line, ...words.slice(i)].join(' '), width)]
    lines.push(truncateText(ctx, line, width))
    line = word
  }
  return line ? [...lines, truncateText(ctx, line, width)] : lines
}

/** Finish messages: a speech bubble slides along an arrow to the parent, then rests there */
export function drawNotices(ctx: CanvasRenderingContext2D, effects: VisualEffect[], agents: Map<string, Agent>, view: { left: number; right: number }) {
  /** Height already taken beside each parent */
  const stacked = new Map<string, number>()
  for (const fx of effects) {
    if (fx.type !== 'notice' || !fx.toId || !fx.text) continue
    const to = agents.get(fx.toId)
    if (!to) continue
    // The sender fades out while its message is still showing; keep its last position
    const from = fx.fromId ? agents.get(fx.fromId) : undefined
    if (from) { fx.x = from.x; fx.y = from.y }


    const dx = to.x - fx.x, dy = to.y - fx.y
    const dist = Math.hypot(dx, dy) || 1
    const endX = to.x - dx / dist * NOTICE.parentGap
    const endY = to.y - dy / dist * NOTICE.parentGap
    const linear = Math.min(1, fx.age / NOTICE.travelS)
    const t = 1 - (1 - linear) ** 3
    const x = fx.x + (endX - fx.x) * t
    const y = fx.y + (endY - fx.y) * t

    ctx.save()
    ctx.globalAlpha = Math.max(0, Math.min(1, (fx.duration - fx.age) / NOTICE.fadeS))

    ctx.beginPath()
    ctx.moveTo(fx.x, fx.y)
    ctx.lineTo(x, y)
    ctx.strokeStyle = fx.color
    ctx.lineWidth = 2
    ctx.setLineDash([6, 5])
    ctx.stroke()
    ctx.setLineDash([])
    drawArrowHead(ctx, x, y, Math.atan2(dy, dx), fx.color)

    ctx.font = 'bold 12px monospace'
    const text = truncateText(ctx, fx.text, NOTICE.maxWidth)
    const headWidth = ctx.measureText(text).width
    ctx.font = '11px monospace'
    const lines = fx.lines ??= wrap(ctx, fx.detail ?? '', NOTICE.maxWidth, NOTICE.maxLines)
    const w = Math.max(headWidth, ...lines.map(l => ctx.measureText(l).width)) + 20
    const h = NOTICE.headHeight + (lines.length ? lines.length * NOTICE.lineHeight + 6 : 0)
    const above = stacked.get(fx.toId) ?? 0
    stacked.set(fx.toId, above + h + NOTICE.stackGap)
    // Beside the arrow tip, clear of the parent's own label
    const beside = x + (dx > 0 ? -w - 14 : 14)
    // Never under a panel or off the screen
    const bx = Math.max(view.left + 8, Math.min(beside, view.right - w - 8))
    const by = y - NOTICE.headHeight / 2 + above
    ctx.beginPath()
    ctx.roundRect(bx, by, w, h, 6)
    ctx.fillStyle = COLORS.cardBgDark
    ctx.fill()
    ctx.strokeStyle = fx.color
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.fillStyle = fx.color
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.font = 'bold 12px monospace'
    ctx.fillText(text, bx + 10, by + NOTICE.headHeight / 2)
    ctx.font = '11px monospace'
    ctx.fillStyle = COLORS.textPrimary
    lines.forEach((l, i) => ctx.fillText(l, bx + 10, by + NOTICE.headHeight + NOTICE.lineHeight * (i + 0.5)))
    ctx.restore()
  }
}
