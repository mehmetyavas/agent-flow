'use client'

import { useRef, useEffect, useState, useCallback } from 'react'
import { Agent, Particle, Edge, Discovery, DepthParticle, Z } from '@/lib/agent-types'
import type { SimulationState } from '@/hooks/simulation/types'
import { groupTeams } from '@/lib/teams'
import { focusScene, FOCUS_FADE_SECONDS } from '@/lib/focus-view'
import { titleAgents, type TitleOf } from '@/lib/session-titles'
import { ghostIds } from '@/lib/finished-agents'
import { getStateColor } from '@/lib/colors'
import { CAMERA, ANIM_SPEED, PERF_OVERLAY, PERF_OVERLAY_ENABLED } from '@/lib/canvas-constants'
import { COLORS } from '@/lib/colors'
import { freeArea, type Cover } from '@/lib/framing'
import { BloomRenderer } from './bloom-renderer'
import { createDepthParticles, updateDepthParticles, drawBackground } from './background-layer'
import {
  type VisualEffect,
  drawEffects,
  drawNotices,
  drawAgents,
  drawMessageBubblesWorld,
  drawEdges, getActiveEdgeIds,
  drawTeams,
  drawParticles, buildEdgeMap,
  drawToolCalls,
  drawDiscoveries, drawDiscoveryConnections,
  drawCostLabels, drawCostSummaryPanel,
  detectStateChanges as detectStateChangesPure,
} from './canvas/index'
import { useCanvasCamera } from '@/hooks/use-canvas-camera'
import { useCanvasInteraction } from '@/hooks/use-canvas-interaction'

interface CanvasProps {
  /** Ref to simulation state — read every frame without React re-renders */
  simulationRef: React.RefObject<SimulationState>
  selectedAgentId: string | null
  hoveredAgentId: string | null
  /** The one session to show, if any */
  focusSessionId?: string | null
  titleOf: TitleOf
  showStats: boolean
  showHexGrid: boolean
  zoomToFitTrigger?: number
  pauseAutoFit?: boolean
  /** What bars and panels cover on each side */
  cover: Cover
  /** Only the agents are shown, every panel is out of the way */
  alone: boolean
  onToggleAlone: () => void
  onAgentClick: (agentId: string | null) => void
  onAgentHover: (agentId: string | null) => void
  onAgentDrag: (agentId: string, x: number, y: number) => void
  onContextMenu: (e: React.MouseEvent, type: 'agent' | 'team' | 'edge' | 'canvas', id?: string) => void
  onToolCallClick?: (toolCallId: string | null, at?: { x: number; y: number }) => void
  selectedToolCallId?: string | null
  onDiscoveryClick?: (discoveryId: string | null, at?: { x: number; y: number }) => void
  selectedDiscoveryId?: string | null
  showCostOverlay?: boolean
  /** Set to a lookup of the agent under a point of the window */
  agentAtRef?: React.RefObject<((x: number, y: number) => string | null) | null>
  /** Set to a function that brings an agent up close */
  focusOnRef?: React.RefObject<((agentId: string) => void) | null>
}

export function AgentCanvas({
  simulationRef,
  selectedAgentId, hoveredAgentId, showStats, showHexGrid, zoomToFitTrigger, pauseAutoFit, cover, alone, onToggleAlone,
  onAgentClick, onAgentHover, onAgentDrag, onContextMenu, onToolCallClick, selectedToolCallId, onDiscoveryClick, selectedDiscoveryId, showCostOverlay, focusSessionId, titleOf, agentAtRef, focusOnRef,
}: CanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mainCanvasRef = useRef<HTMLCanvasElement>(null)
  const [dimensions, setDimensions] = useState({ width: 800, height: 600 })
  const animationRef = useRef<number>(0)
  const timeRef = useRef(0)
  const simTimeRef = useRef(0)
  const bloomRef = useRef<BloomRenderer | null>(null)
  const depthParticlesRef = useRef<DepthParticle[]>([])
  const lastFrameTimeRef = useRef(0)
  const dprRef = useRef(1)

  // Effects system
  const effectsRef = useRef<VisualEffect[]>([])
  const prevAgentStatesRef = useRef<Map<string, string>>(new Map())
  const prevToolStatesRef = useRef<Map<string, string>>(new Map())

  // Rate-limited error logging for the draw loop (avoid flooding console)
  const lastDrawErrorRef = useRef(0)

  // Performance overlay state
  const perfRef = useRef({
    frames: 0,
    lastFpsUpdate: 0,
    fps: 0,
    frameTimeMs: 0,
    frameTimes: [] as number[],
    p95: 0,
  })

  // Caches for per-frame lookups — avoid rebuilding Set/Map every ~16ms
  const edgeLookupCacheRef = useRef<{
    particles: Particle[]
    edges: Edge[]
    activeEdgeIds: Set<string>
    edgeMap: Map<string, Edge>
  }>({ particles: [], edges: [], activeEdgeIds: new Set(), edgeMap: new Map() })

  // ─── Stable refs for animation loop & event handlers ────────────────────
  // Simulation data (agents, particles, etc.) is synced from simulationRef
  // at the top of each draw frame, so it's always fresh even without re-renders.
  const sim = simulationRef.current
  const viewRef = useRef({ focusSessionId, titleOf, cover })
  viewRef.current = { focusSessionId, titleOf, cover }
  /** How visible the sessions outside the focus are, and which session it was */
  const fadeRef = useRef<{ others: number; session: string | null }>({ others: 1, session: null })
  const makeDrawProps = (prev?: { isDragging: boolean }) => ({
    agents: sim.agents, toolCalls: sim.toolCalls,
    particles: sim.particles, edges: sim.edges, discoveries: sim.discoveries,
    selectedAgentId, hoveredAgentId, showStats, showHexGrid,
    showCostOverlay, selectedToolCallId, selectedDiscoveryId,
    simTime: sim.currentTime, pauseAutoFit, dimensions,
    onAgentDrag, onAgentClick, onAgentHover, onContextMenu,
    onToolCallClick, onDiscoveryClick,
    isDragging: prev?.isDragging ?? false,
  })
  const drawPropsRef = useRef(makeDrawProps())
  drawPropsRef.current = makeDrawProps(drawPropsRef.current)

  // ─── Camera ─────────────────────────────────────────────────────────────
  const {
    transformRef, userHasNavigatedRef, panVelocityRef,
    screenToCanvas, doZoomToFit, zoomBy, focusOn, updateCamera,
  } = useCanvasCamera({
    mainCanvasRef, drawPropsRef, simTimeRef, dimensions,
    agentCount: sim.agents.size, zoomToFitTrigger, selectedAgentId, cover,
  })

  // ─── Interaction ────────────────────────────────────────────────────────
  const {
    isDragging, handlers, updateDragLerp, findAgentAt,
  } = useCanvasInteraction({
    drawPropsRef, transformRef, userHasNavigatedRef, panVelocityRef,
    simTimeRef, screenToCanvas, doZoomToFit, zoomBy, focusOn, mainCanvasRef,
  })

  useEffect(() => {
    if (!agentAtRef) return
    agentAtRef.current = (x, y) => {
      const at = screenToCanvas(x, y)
      return findAgentAt(at.x, at.y)
    }
    return () => { agentAtRef.current = null }
  }, [agentAtRef, screenToCanvas, findAgentAt])

  useEffect(() => {
    if (!focusOnRef) return
    focusOnRef.current = focusOn
    return () => { focusOnRef.current = null }
  }, [focusOnRef, focusOn])

  // Keep drawPropsRef in sync with interaction state
  drawPropsRef.current.isDragging = isDragging

  // ─── Setup ──────────────────────────────────────────────────────────────

  useEffect(() => {
    bloomRef.current = new BloomRenderer(0.5)
    depthParticlesRef.current = createDepthParticles(dimensions.width, dimensions.height)
    return () => { bloomRef.current = null }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- particles created once, resized by draw loop
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const dpr = window.devicePixelRatio || 1
    dprRef.current = dpr
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width
        const h = entry.contentRect.height
        setDimensions({ width: w, height: h })
        bloomRef.current?.resize(w * dpr, h * dpr)
      }
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const lastViewRef = useRef<string | null>(null)

  // ─── Detect state changes → spawn effects ──────────────────────────────

  const detectStateChanges = useCallback(() => {
    const { agents, toolCalls } = drawPropsRef.current
    const { effects, newAgentStates, newToolStates } = detectStateChangesPure(
      agents, toolCalls,
      prevAgentStatesRef.current, prevToolStatesRef.current,
    )
    // Agents coming back into view are not new: no effects on the frame the focus changes
    const view = viewRef.current.focusSessionId ?? null
    if (view === lastViewRef.current) effectsRef.current.push(...effects)
    lastViewRef.current = view
    prevAgentStatesRef.current = newAgentStates
    prevToolStatesRef.current = newToolStates
  }, [])

  // ─── Main draw loop ────────────────────────────────────────────────────

  // Stable ref so the rAF loop always calls the latest draw without
  // re-subscribing when the callback identity changes.
  const drawRef = useRef<(timestamp: number) => void>(() => {})

  const draw = useCallback((timestamp: number) => {
    animationRef.current = requestAnimationFrame((ts) => drawRef.current(ts))

    const canvas = mainCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    try {
      // Sync simulation data from ref — always fresh, independent of React renders
      {
        const s = simulationRef.current
        const p = drawPropsRef.current
        const { focusSessionId: focus, titleOf } = viewRef.current
        const named = { agents: titleAgents(s.agents, titleOf), toolCalls: s.toolCalls, particles: s.particles, edges: s.edges, discoveries: s.discoveries }
        // Hits and the camera see only the focused session, at once
        const shown = focus ? focusScene(named, focus, 0) : named
        p.agents = shown.agents
        p.toolCalls = shown.toolCalls
        p.particles = shown.particles
        p.edges = shown.edges
        p.discoveries = shown.discoveries
        p.simTime = s.currentTime
      }

      const {
        selectedAgentId, hoveredAgentId, showStats, showHexGrid,
        showCostOverlay, selectedToolCallId, selectedDiscoveryId,
        simTime, pauseAutoFit, dimensions, onAgentDrag,
        isDragging,
      } = drawPropsRef.current
      const transform = transformRef.current

      const deltaTime = lastFrameTimeRef.current ? (timestamp - lastFrameTimeRef.current) / 1000 : ANIM_SPEED.defaultDeltaTime
      lastFrameTimeRef.current = timestamp
      timeRef.current += deltaTime
      if (simTime != null) simTimeRef.current = simTime

      // Drawing alone fades the other sessions out and back in
      const fade = fadeRef.current
      const { focusSessionId: focus, titleOf } = viewRef.current
      if (focus) fade.session = focus
      const step = Math.min(deltaTime, 0.05) / FOCUS_FADE_SECONDS
      fade.others = focus ? Math.max(0, fade.others - step) : Math.min(1, fade.others + step)
      let scene: Parameters<typeof focusScene>[0] = drawPropsRef.current
      if (fade.session && fade.others > 0 && fade.others < 1) {
        const s = simulationRef.current
        scene = focusScene({ ...s, agents: titleAgents(s.agents, titleOf) }, fade.session, fade.others)
      }
      const { agents, toolCalls, particles, edges, discoveries } = scene

      const dpr = dprRef.current
      const w = dimensions.width
      const h = dimensions.height

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr
        canvas.height = h * dpr
        ctx.scale(dpr, dpr)
      }

      // Camera physics (inertia + auto-fit)
      updateCamera(isDragging, pauseAutoFit)

      // Floaty agent drag
      updateDragLerp(drawPropsRef.current.agents, onAgentDrag)

      // Detect state changes → visual effects
      detectStateChanges()

      // Update effects (mutate in place to avoid GC pressure)
      {
        const effects = effectsRef.current
        let writeIdx = 0
        for (let i = 0; i < effects.length; i++) {
          effects[i].age += deltaTime
          if (effects[i].age < effects[i].duration) {
            if (writeIdx !== i) effects[writeIdx] = effects[i]
            writeIdx++
          }
        }
        effects.length = writeIdx
      }

      ctx.clearRect(0, 0, w, h)
      updateDepthParticles(depthParticlesRef.current, deltaTime, w, h)

      let activeAgentPos: { x: number; y: number; color: string } | undefined
      for (const [, agent] of agents) {
        if (agent.state === 'thinking' || agent.state === 'tool_calling' || agent.state === 'waiting_permission') {
          activeAgentPos = { x: agent.x, y: agent.y, color: getStateColor(agent.state) }
          break
        }
      }

      drawBackground(ctx, w, h, depthParticlesRef.current, transform, showHexGrid, timeRef.current, activeAgentPos)

      ctx.save()
      ctx.translate(transform.x, transform.y)
      ctx.scale(transform.scale, transform.scale)

      // Pre-compute shared lookup structures — cached across frames when inputs are unchanged
      const elCache = edgeLookupCacheRef.current
      let activeEdgeIds: Set<string>
      let edgeMap: Map<string, Edge>
      if (elCache.particles === particles && elCache.edges === edges) {
        activeEdgeIds = elCache.activeEdgeIds
        edgeMap = elCache.edgeMap
      } else {
        activeEdgeIds = getActiveEdgeIds(particles)
        edgeMap = buildEdgeMap(edges)
        edgeLookupCacheRef.current = { particles, edges, activeEdgeIds, edgeMap }
      }

      drawDiscoveryConnections(ctx, discoveries, agents)
      // The dead first, then everything alive on top of them
      const ghosts = ghostIds(agents)
      const teams = groupTeams(agents)
      drawTeams(ctx, teams, agents, ghosts, true)
      drawEdges(ctx, edges, agents, toolCalls, activeEdgeIds, timeRef.current, ghosts, true)
      drawAgents(ctx, agents, selectedAgentId, hoveredAgentId, showStats, timeRef.current, ghosts, true)
      drawTeams(ctx, teams, agents, ghosts, false)
      drawEdges(ctx, edges, agents, toolCalls, activeEdgeIds, timeRef.current, ghosts, false)
      drawToolCalls(ctx, toolCalls, timeRef.current, selectedToolCallId)
      drawDiscoveries(ctx, discoveries, agents, selectedDiscoveryId)
      drawAgents(ctx, agents, selectedAgentId, hoveredAgentId, showStats, timeRef.current, ghosts, false)
      drawMessageBubblesWorld(ctx, agents, simTimeRef.current, ghosts)
      if (showCostOverlay) drawCostLabels(ctx, agents, toolCalls)
      drawParticles(ctx, particles, edgeMap, agents, toolCalls, timeRef.current)
      drawEffects(ctx, effectsRef.current)
      const free = freeArea(drawPropsRef.current.dimensions, viewRef.current.cover)
      drawNotices(ctx, effectsRef.current, agents, {
        left: (free.x - transform.x) / transform.scale, right: (free.x + free.width - transform.x) / transform.scale,
      })

      ctx.restore()

      if (showCostOverlay) drawCostSummaryPanel(ctx, agents, toolCalls)
      if (bloomRef.current) bloomRef.current.apply(canvas, ctx)

      // ─── Performance overlay (enabled via ?perf or ?stress) ──────────
      if (PERF_OVERLAY_ENABLED) {
        const perf = perfRef.current
        const frameEnd = performance.now()
        const frameMs = frameEnd - (timestamp || frameEnd)
        perf.frameTimes.push(frameMs)
        if (perf.frameTimes.length > PERF_OVERLAY.maxFrameSamples) perf.frameTimes.shift()
        perf.frames++
        perf.frameTimeMs = frameMs
        if (frameEnd - perf.lastFpsUpdate >= PERF_OVERLAY.updateIntervalMs) {
          perf.fps = perf.frames
          perf.frames = 0
          perf.lastFpsUpdate = frameEnd
          const sorted = [...perf.frameTimes].sort((a, b) => a - b)
          perf.p95 = sorted[Math.floor(sorted.length * 0.95)] || 0
        }
        const po = PERF_OVERLAY
        const textX = po.x + po.padding
        let textY = po.y + po.lineHeight + 2
        ctx.save()
        ctx.fillStyle = po.bgColor
        ctx.fillRect(po.x, po.y, po.width, po.height)
        ctx.font = po.font
        ctx.fillStyle = perf.fps < po.fpsWarning ? po.fpsWarningColor : perf.fps < po.fpsCaution ? po.fpsCautionColor : po.fpsGoodColor
        ctx.fillText(`FPS: ${perf.fps}`, textX, textY); textY += po.lineHeight
        ctx.fillStyle = po.textColor
        ctx.fillText(`Frame: ${frameMs.toFixed(1)}ms  P95: ${perf.p95.toFixed(1)}ms`, textX, textY); textY += po.lineHeight
        ctx.fillText(`Agents: ${agents.size}`, textX, textY); textY += po.lineHeight
        ctx.fillText(`Tool calls: ${toolCalls.size}`, textX, textY); textY += po.lineHeight
        ctx.fillText(`Particles: ${particles.length}`, textX, textY); textY += po.lineHeight
        ctx.fillText(`Edges: ${edges.length}`, textX, textY); textY += po.lineHeight
        ctx.fillText(`Discoveries: ${discoveries.length}`, textX, textY)
        ctx.restore()
      }

    } catch (err) {
      // Log at most once every 5s to avoid flooding the console
      const now = Date.now()
      if (now - lastDrawErrorRef.current > 5000) {
        lastDrawErrorRef.current = now
        console.warn('[AgentCanvas] draw error:', err)
      }
    }
  }, [detectStateChanges, updateCamera, updateDragLerp, transformRef])

  drawRef.current = draw

  useEffect(() => {
    const loop = (timestamp: number) => drawRef.current(timestamp)
    animationRef.current = requestAnimationFrame(loop)
    return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- drawRef is stable; rAF loop set up once
  }, [])

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden" style={{ cursor: isDragging ? 'grabbing' : 'grab' }}>
      <canvas
        ref={mainCanvasRef}
        style={{ width: dimensions.width, height: dimensions.height }}
        {...handlers}
        className="w-full h-full"
      />
      <div className="canvas-tools" style={{ left: 12 + cover.left, bottom: cover.bottom, zIndex: Z.info }}>
        {([
          ['+', 'Yakınlaştır', () => zoomBy(CAMERA.buttonZoom)],
          ['−', 'Uzaklaştır', () => zoomBy(1 / CAMERA.buttonZoom)],
          ['◎', 'Hepsini sığdır', doZoomToFit],
          [alone ? '⤡' : '⤢', alone ? 'Pencereleri geri getir (Esc)' : 'Ajan ekranını büyüt (Z)', onToggleAlone],
        ] as const).map(([sign, label, action]) => (
          <button
            key={label}
            type="button"
            onClick={action}
            aria-label={label}
            title={label}
          >
            {sign}
          </button>
        ))}
      </div>
    </div>
  )
}
