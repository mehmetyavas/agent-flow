import type { Agent } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import { NOTICE } from '@/lib/canvas-constants'
import type { VisualEffect } from './draw-effects'
import { drawArrowHead } from './draw-teams'
import { truncateText } from './draw-misc'

/** Finish messages: a speech bubble slides along an arrow to the parent, then rests there */
export function drawNotices(ctx: CanvasRenderingContext2D, effects: VisualEffect[], agents: Map<string, Agent>) {
  const stacked = new Map<string, number>()
  for (const fx of effects) {
    if (fx.type !== 'notice' || !fx.toId || !fx.text) continue
    const to = agents.get(fx.toId)
    if (!to) continue
    // The sender fades out while its message is still showing; keep its last position
    const from = fx.fromId ? agents.get(fx.fromId) : undefined
    if (from) { fx.x = from.x; fx.y = from.y }

    const slot = stacked.get(fx.toId) ?? 0
    stacked.set(fx.toId, slot + 1)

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
    const text = truncateText(ctx, fx.text, 260)
    const w = ctx.measureText(text).width + 20
    const h = NOTICE.height
    // Beside the arrow tip, clear of the parent's own label
    const bx = x + (dx > 0 ? -w - 14 : 14)
    const by = y - h / 2 + slot * (h + NOTICE.stackGap)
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
    ctx.fillText(text, bx + 10, by + h / 2)
    ctx.restore()
  }
}
