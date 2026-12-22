import { useState, useCallback, useRef, useEffect, type MutableRefObject } from 'react'
import { Agent, ToolCallNode, Discovery, ANIM } from '@/lib/agent-types'
import { CAMERA } from '@/lib/canvas-constants'
import { findTeamAt, type Team } from '@/lib/teams'
import { ghostIds } from '@/lib/finished-agents'
import {
  findAgentAt as findAgentAtPure,
  findToolCallAt as findToolCallAtPure,
  findBubbleAgentAt as findBubbleAgentAtPure,
  findDiscoveryAt as findDiscoveryAtPure,
} from '@/components/agent-visualizer/canvas/index'
import type { Transform } from './use-canvas-camera'

interface InteractionCallbacks {
  onAgentClick: (agentId: string | null) => void
  onAgentHover: (agentId: string | null) => void
  onAgentDrag: (agentId: string, x: number, y: number) => void
  onContextMenu: (e: React.MouseEvent, type: 'agent' | 'team' | 'edge' | 'canvas', id?: string) => void
  onToolCallClick?: (toolCallId: string | null, at?: { x: number; y: number }) => void
  onDiscoveryClick?: (discoveryId: string | null, at?: { x: number; y: number }) => void
}

interface TeamDrag {
  team: Team
  /** Canvas-space point where the bubble was grabbed */
  grabX: number
  grabY: number
  /** Member positions when the drag passed the threshold; null while it is still a click */
  origins: { id: string; x: number; y: number }[] | null
  /** Offset already applied to the members' tool cards and discoveries */
  movedX: number
  movedY: number
}

interface InteractionOptions {
  drawPropsRef: MutableRefObject<{
    agents: Map<string, Agent>
    toolCalls: Map<string, ToolCallNode>
    discoveries: Discovery[]
  } & InteractionCallbacks>
  transformRef: MutableRefObject<Transform>
  userHasNavigatedRef: MutableRefObject<boolean>
  /** Zoom around a point of the canvas */
  zoomBy: (factor: number, x: number, y: number) => void
  focusOn: (agentId: string) => void
  panVelocityRef: MutableRefObject<{ vx: number; vy: number; active: boolean }>
  simTimeRef: MutableRefObject<number>
  screenToCanvas: (screenX: number, screenY: number) => { x: number; y: number }
  doZoomToFit: () => void
  mainCanvasRef: MutableRefObject<HTMLCanvasElement | null>
}

/** Pan speed (px/s) as pixels per frame, capped so a flick cannot throw the agents off the screen */
const glide = (speed: number) =>
  Math.max(-CAMERA.maxGlide, Math.min(CAMERA.maxGlide, speed * CAMERA.velocityScale))

export function useCanvasInteraction({
  drawPropsRef,
  transformRef,
  userHasNavigatedRef,
  panVelocityRef,
  simTimeRef,
  zoomBy,
  focusOn,
  screenToCanvas,
  doZoomToFit,
  mainCanvasRef,
}: InteractionOptions) {
  const [isDragging, setIsDragging] = useState(false)
  const isDraggingRef = useRef(false)
  const dragTargetRef = useRef<{ type: 'canvas' | 'agent' | 'team'; id?: string; drag?: TeamDrag; startX: number; startY: number } | null>(null)
  isDraggingRef.current = isDragging
  /** Where the button went down; a pan keeps moving its own start point */
  const downRef = useRef({ x: 0, y: 0 })
  /** Agent of the last click: opening its panel can move it from under a double click */
  const clickedRef = useRef<string | null>(null)

  // Floaty agent drag
  const dragLerpRef = useRef<{ targetX: number; targetY: number; agentId: string } | null>(null)

  // Pan tracking
  const lastPanPosRef = useRef({ x: 0, y: 0, time: 0 })
  const lastHoveredIdRef = useRef<string | null>(null)

  // ─── Hit detection wrappers ─────────────────────────────────────────────

  const findAgentAt = useCallback((x: number, y: number): string | null => {
    const { agents, toolCalls, discoveries } = drawPropsRef.current
    const id = findAgentAtPure(x, y, agents)
    if (!id) return null
    const ghosts = ghostIds(agents)
    if (!ghosts.has(id)) return id
    // Anything alive on top of a dead node takes the click instead
    if (findBubbleAgentAtPure(x, y, agents, simTimeRef.current) || findToolCallAtPure(x, y, toolCalls)
      || findDiscoveryAtPure(x, y, discoveries)) return null
    const team = findTeamAt(x, y, agents)
    const covered = team && !team.members.some(m => m.id === id) && team.members.some(m => !ghosts.has(m.id))
    return covered ? null : id
  }, [drawPropsRef, simTimeRef])

  const findToolCallAt = useCallback((x: number, y: number): string | null => {
    return findToolCallAtPure(x, y, drawPropsRef.current.toolCalls)
  }, [drawPropsRef])

  const findBubbleAgentAt = useCallback((x: number, y: number): string | null => {
    return findBubbleAgentAtPure(x, y, drawPropsRef.current.agents, simTimeRef.current)
  }, [drawPropsRef, simTimeRef])

  const findDiscoveryAt = useCallback((x: number, y: number): string | null => {
    return findDiscoveryAtPure(x, y, drawPropsRef.current.discoveries)
  }, [drawPropsRef])

  /** Team to drag from this point; anything drawn inside the bubble takes priority */
  const findDraggableTeam = useCallback((x: number, y: number): Team | null => {
    if (findBubbleAgentAt(x, y) || findToolCallAt(x, y) || findDiscoveryAt(x, y)) return null
    return findTeamAt(x, y, drawPropsRef.current.agents)
  }, [findBubbleAgentAt, findToolCallAt, findDiscoveryAt, drawPropsRef])

  /** Move every member (and what belongs to it) by the cursor's offset from the grab point */
  const moveTeam = useCallback((drag: TeamDrag, x: number, y: number) => {
    const { agents, toolCalls, discoveries, onAgentDrag } = drawPropsRef.current
    drag.origins ??= drag.team.members.flatMap(m => {
      const agent = agents.get(m.id)
      return agent ? [{ id: m.id, x: agent.x, y: agent.y }] : []
    })
    const dx = x - drag.grabX, dy = y - drag.grabY
    for (const o of drag.origins) onAgentDrag(o.id, o.x + dx, o.y + dy)

    const stepX = dx - drag.movedX, stepY = dy - drag.movedY
    const ids = new Set(drag.origins.map(o => o.id))
    for (const tool of toolCalls.values()) {
      if (ids.has(tool.agentId)) { tool.x += stepX; tool.y += stepY }
    }
    for (const disc of discoveries) {
      if (!ids.has(disc.agentId)) continue
      disc.x += stepX; disc.y += stepY
      disc.targetX += stepX; disc.targetY += stepY
    }
    drag.movedX = dx
    drag.movedY = dy
  }, [drawPropsRef])

  // ─── Mouse Handlers ─────────────────────────────────────────────────────

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    const pos = screenToCanvas(e.clientX, e.clientY)
    const agentId = findAgentAt(pos.x, pos.y)
    if (e.button === 0) {
      downRef.current = { x: e.clientX, y: e.clientY }
      panVelocityRef.current = { vx: 0, vy: 0, active: false }
      setIsDragging(true)
      if (agentId) {
        dragTargetRef.current = { type: 'agent', id: agentId, startX: e.clientX, startY: e.clientY }
      } else {
        const team = findDraggableTeam(pos.x, pos.y)
        if (team) {
          const drag = { team, grabX: pos.x, grabY: pos.y, origins: null, movedX: 0, movedY: 0 }
          dragTargetRef.current = { type: 'team', drag, startX: e.clientX, startY: e.clientY }
        } else {
          dragTargetRef.current = { type: 'canvas', startX: e.clientX, startY: e.clientY }
          lastPanPosRef.current = { x: e.clientX, y: e.clientY, time: performance.now() }
        }
      }
    }
  }, [screenToCanvas, findAgentAt, findDraggableTeam, panVelocityRef])

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    const pos = screenToCanvas(e.clientX, e.clientY)
    const hoveredId = findAgentAt(pos.x, pos.y)
    if (hoveredId !== lastHoveredIdRef.current) {
      lastHoveredIdRef.current = hoveredId
      drawPropsRef.current.onAgentHover(hoveredId)
    }
    const dragging = isDraggingRef.current
    const dragTarget = dragTargetRef.current
    if (dragging && dragTarget) {
      if (dragTarget.type === 'canvas') {
        userHasNavigatedRef.current = true
        const dx = e.clientX - dragTarget.startX
        const dy = e.clientY - dragTarget.startY
        const t = transformRef.current
        transformRef.current = { ...t, x: t.x + dx, y: t.y + dy }
        const now = performance.now()
        const elapsed = Math.max(now - lastPanPosRef.current.time, 1) / 1000
        panVelocityRef.current = {
          vx: glide((e.clientX - lastPanPosRef.current.x) / elapsed),
          vy: glide((e.clientY - lastPanPosRef.current.y) / elapsed),
          active: false,
        }
        lastPanPosRef.current = { x: e.clientX, y: e.clientY, time: now }
        dragTargetRef.current = { ...dragTarget, startX: e.clientX, startY: e.clientY }
      } else if (dragTarget.type === 'agent' && dragTarget.id) {
        const screenDist = Math.abs(e.clientX - dragTarget.startX) + Math.abs(e.clientY - dragTarget.startY)
        if (screenDist > ANIM.dragThresholdPx) {
          dragLerpRef.current = { targetX: pos.x, targetY: pos.y, agentId: dragTarget.id }
        }
      } else if (dragTarget.drag) {
        const screenDist = Math.abs(e.clientX - dragTarget.startX) + Math.abs(e.clientY - dragTarget.startY)
        if (dragTarget.drag.origins || screenDist > ANIM.dragThresholdPx) {
          // Keep auto-fit from recentering the view once the bubble is dropped
          userHasNavigatedRef.current = true
          moveTeam(dragTarget.drag, pos.x, pos.y)
        }
      }
    }
  }, [screenToCanvas, findAgentAt, moveTeam, drawPropsRef, userHasNavigatedRef, transformRef, panVelocityRef])

  const handleMouseUp = useCallback((e: React.MouseEvent) => {
    if (e.button === 2) {
      setIsDragging(false)
      dragTargetRef.current = null
      return
    }
    const dt_ = dragTargetRef.current
    if (dt_?.type === 'canvas') {
      const v = panVelocityRef.current
      const stillMoving = performance.now() - lastPanPosRef.current.time < 80
      if (stillMoving && (Math.abs(v.vx) > ANIM.inertiaThreshold || Math.abs(v.vy) > ANIM.inertiaThreshold)) {
        panVelocityRef.current.active = true
      }
    }
    const screenDist = dt_
      ? Math.abs(e.clientX - downRef.current.x) + Math.abs(e.clientY - downRef.current.y)
      : 0
    // A bubble dragged back to where it started is still a drag, not a click
    if (screenDist < ANIM.dragThresholdPx && !dt_?.drag?.origins) {
      const pos = screenToCanvas(e.clientX, e.clientY)
      const second = e.detail === 2 ? clickedRef.current : null
      const agentId = second ?? findAgentAt(pos.x, pos.y)
      if (!second) clickedRef.current = agentId
      const p = drawPropsRef.current
      if (agentId) {
        p.onAgentClick(agentId)
      } else {
        const bubbleAgentId = findBubbleAgentAt(pos.x, pos.y)
        if (bubbleAgentId) {
          p.onAgentClick(bubbleAgentId)
        } else {
          const toolId = findToolCallAt(pos.x, pos.y)
          if (toolId) {
            p.onToolCallClick?.(toolId, { x: e.clientX, y: e.clientY })
          } else {
            const discId = findDiscoveryAt(pos.x, pos.y)
            const team = discId ? null : findTeamAt(pos.x, pos.y, p.agents)
            const ghosts = team && ghostIds(p.agents)
            if (discId) {
              p.onDiscoveryClick?.(discId, { x: e.clientX, y: e.clientY })
            } else if (team && team.members.every(m => ghosts!.has(m.id))) {
              // A dead bubble opens its first member's card, which can clear the team
              p.onAgentClick(team.members[0].id)
            } else {
              p.onAgentClick(null)
              p.onToolCallClick?.(null)
              p.onDiscoveryClick?.(null)
            }
          }
        }
      }
    }
    if (dragLerpRef.current) {
      drawPropsRef.current.onAgentDrag(dragLerpRef.current.agentId, dragLerpRef.current.targetX, dragLerpRef.current.targetY)
      dragLerpRef.current = null
    }
    setIsDragging(false)
    dragTargetRef.current = null
  }, [screenToCanvas, findAgentAt, findBubbleAgentAt, findToolCallAt, findDiscoveryAt, drawPropsRef, panVelocityRef])

  // Wheel handler attached as native event (passive: false) to allow preventDefault
  const handleWheelRef = useRef<(e: WheelEvent) => void>(() => {})
  handleWheelRef.current = (e: WheelEvent) => {
    e.preventDefault()
    const pinch = e.ctrlKey || e.metaKey
    // Sideways or with Shift moves the view; dragging empty space moves it freely
    if (!pinch && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      userHasNavigatedRef.current = true
      const prev = transformRef.current
      transformRef.current = { ...prev, x: prev.x - (e.deltaX || e.deltaY) }
      return
    }
    const rect = mainCanvasRef.current?.getBoundingClientRect()
    if (!rect) return
    // A mouse may count in lines instead of pixels
    const pixels = Math.max(-200, Math.min(200, e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY))
    zoomBy(Math.exp(-pixels * (pinch ? CAMERA.pinchZoom : CAMERA.wheelZoom)), e.clientX - rect.left, e.clientY - rect.top)
  }
  useEffect(() => {
    const canvas = mainCanvasRef.current
    if (!canvas) return
    const handler = (e: WheelEvent) => handleWheelRef.current(e)
    canvas.addEventListener('wheel', handler, { passive: false })
    return () => canvas.removeEventListener('wheel', handler)
  }, [mainCanvasRef])

  /** On an agent: up close. On empty space: everything back in view */
  const handleDoubleClick = useCallback(() => {
    if (clickedRef.current) focusOn(clickedRef.current)
    else doZoomToFit()
  }, [doZoomToFit, focusOn])

  const handleContextMenuEvent = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const pos = screenToCanvas(e.clientX, e.clientY)
    const agentId = findAgentAt(pos.x, pos.y)
    const bubble = agentId ? null : findDraggableTeam(pos.x, pos.y)
    const id = agentId ?? bubble?.members[0].id
    drawPropsRef.current.onContextMenu(e, agentId ? 'agent' : bubble ? 'team' : 'canvas', id)
  }, [screenToCanvas, findAgentAt, findDraggableTeam, drawPropsRef])

  const handleMouseLeave = useCallback(() => {
    setIsDragging(false)
    dragTargetRef.current = null
    dragLerpRef.current = null
    if (lastHoveredIdRef.current !== null) {
      lastHoveredIdRef.current = null
      drawPropsRef.current.onAgentHover(null)
    }
  }, [drawPropsRef])

  /** Call from draw loop to update floaty drag lerp */
  const updateDragLerp = useCallback((agents: Map<string, Agent>, onAgentDrag: (id: string, x: number, y: number) => void) => {
    const lerp = dragLerpRef.current
    if (lerp) {
      const agent = agents.get(lerp.agentId)
      if (agent) {
        const lerpFactor = ANIM.dragLerp
        const nx = agent.x + (lerp.targetX - agent.x) * lerpFactor
        const ny = agent.y + (lerp.targetY - agent.y) * lerpFactor
        onAgentDrag(lerp.agentId, nx, ny)
      }
    }
  }, [])

  return {
    isDragging,
    dragLerpRef,
    handlers: {
      onMouseDown: handleMouseDown,
      onMouseMove: handleMouseMove,
      onMouseUp: handleMouseUp,
      onDoubleClick: handleDoubleClick,
      onContextMenu: handleContextMenuEvent,
      onMouseLeave: handleMouseLeave,
    },
    updateDragLerp,
    findAgentAt,
  }
}
