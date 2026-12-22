import type { Agent } from '@/lib/agent-types'
import { BEAM, NODE } from '@/lib/agent-types'
import { COLORS } from '@/lib/colors'
import { TEAM, MIN_VISIBLE_OPACITY, GHOST } from '@/lib/canvas-constants'
import { ghostFade } from '@/lib/finished-agents'
import { isHandoff, teamBubble, teamTitle, type Team } from '@/lib/teams'
import { alphaHex } from '@/lib/utils'
import { computeControlPoints, drawTaperedBezier } from './draw-edges'
import { truncateText } from './draw-misc'

export function drawArrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, color: string) {
  const s = TEAM.arrowSize
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - s * Math.cos(angle - 0.45), y - s * Math.sin(angle - 0.45))
  ctx.lineTo(x - s * Math.cos(angle + 0.45), y - s * Math.sin(angle + 0.45))
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
}

/** One bubble per team: a single beam from the parent, thin links between members */
export function drawTeams(
  ctx: CanvasRenderingContext2D, teams: Team[], agents: Map<string, Agent>,
  ghosts: Set<string>, dead: boolean,
) {
  for (const team of teams) {
    if (team.members.every(m => ghosts.has(m.id)) !== dead) continue
    const bubble = teamBubble(team)
    if (!bubble) continue
    const { x, y, r } = bubble
    const active = team.members.filter(m => m.state !== 'complete').length
    const color = dead ? GHOST.color : active > 0 ? COLORS.holoBase : COLORS.complete

    ctx.save()
    ctx.globalAlpha = dead ? GHOST.bubbleAlpha * Math.max(...team.members.map(ghostFade)) : bubble.opacity

    const parent = agents.get(team.parentId)
    const dist = parent ? Math.hypot(x - parent.x, y - parent.y) : 0
    if (parent && dist > r) {
      const toX = x - (x - parent.x) / dist * r, toY = y - (y - parent.y) / dist * r
      const cp = computeControlPoints(parent.x, parent.y, toX, toY)
      if (cp) {
        drawTaperedBezier(ctx, parent.x, parent.y, cp.cp1x, cp.cp1y, cp.cp2x, cp.cp2y, toX, toY,
          BEAM.parentChild.startW, BEAM.parentChild.endW, color, dead ? GHOST.edgeAlpha : active > 0 ? BEAM.activeAlpha : BEAM.idleAlpha)
        drawArrowHead(ctx, toX, toY, Math.atan2(toY - cp.cp2y, toX - cp.cp2x), color + alphaHex(0.8))
      }
    }

    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = color + alphaHex(TEAM.fillAlpha)
    ctx.fill()
    ctx.strokeStyle = color + alphaHex(active > 0 ? TEAM.activeStrokeAlpha : TEAM.idleStrokeAlpha)
    ctx.lineWidth = 1.5
    ctx.stroke()

    const visible = team.members.filter(m => m.opacity >= MIN_VISIBLE_OPACITY)
    for (let i = 1; i < visible.length; i++) {
      const a = visible[i - 1], b = visible[i]
      const angle = Math.atan2(b.y - a.y, b.x - a.x)
      const gap = NODE.radiusSub + 8
      const endX = b.x - Math.cos(angle) * gap, endY = b.y - Math.sin(angle) * gap
      ctx.beginPath()
      ctx.moveTo(a.x + Math.cos(angle) * gap, a.y + Math.sin(angle) * gap)
      ctx.lineTo(endX, endY)
      ctx.strokeStyle = color + alphaHex(TEAM.linkAlpha)
      ctx.lineWidth = 1
      ctx.stroke()
      if (isHandoff(a, b)) drawArrowHead(ctx, endX, endY, angle, color + alphaHex(0.8))
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.font = 'bold 14px monospace'
    ctx.fillStyle = dead ? GHOST.color : COLORS.textPrimary
    ctx.fillText(truncateText(ctx, teamTitle(team), Math.max(r * 2, TEAM.titleMinWidth)), x, y - r - TEAM.titleGap)
    ctx.restore()
  }
}
