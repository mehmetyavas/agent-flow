import { useRef, useEffect, useCallback, type MutableRefObject } from 'react'
import { CAMERA } from '@/lib/canvas-constants'
import { fitView, freeArea, heldFit, type Bounds, type Cover } from '@/lib/framing'
import { cameraScope } from '@/lib/finished-agents'
import { Agent, ToolCallNode, Discovery, ANIM, NODE } from '@/lib/agent-types'
import { BUBBLE_HOLD, BUBBLE_FADE_OUT, BUBBLE_MAX_W, TOOL_CARD_W, TOOL_CARD_H, DISC_BOUNDS_HALF_W, DISC_BOUNDS_HALF_H } from '@/lib/canvas-constants'

/** Extra padding added to agent node radii for auto-fit bounding box */
const AUTOFIT_AGENT_PADDING = 22
/** The name, context bar and folder written below a node */
const AUTOFIT_LABEL_H = 56
const FOCUS_SCALE = 2.6
/** Room above a node for its model name */
const FOCUS_TOP = 34
/** Spare room has to last this long before the camera moves closer */
const LOOSE_MS = 5000

export interface Transform {
  x: number
  y: number
  scale: number
}

interface CameraOptions {
  mainCanvasRef: MutableRefObject<HTMLCanvasElement | null>
  drawPropsRef: MutableRefObject<{
    agents: Map<string, Agent>
    toolCalls: Map<string, ToolCallNode>
    discoveries: Discovery[]
    dimensions: { width: number; height: number }
    selectedAgentId: string | null
    pauseAutoFit?: boolean
    isDragging: boolean
  }>
  simTimeRef: MutableRefObject<number>
  dimensions: { width: number; height: number }
  agentCount: number
  zoomToFitTrigger?: number
  selectedAgentId: string | null
  /** What bars and panels cover on each side */
  cover: Cover
}

function focusView(agent: Agent, size: { width: number; height: number }, cover: Cover): Transform {
  const r = agent.isMain ? NODE.radiusMain : NODE.radiusSub
  return fitView({
    minX: agent.x - r * 2, maxX: agent.x + r * 2, minY: agent.y - r - FOCUS_TOP, maxY: agent.y + r + AUTOFIT_LABEL_H,
  }, size, cover, 12, FOCUS_SCALE)
}

export function useCanvasCamera({
  mainCanvasRef,
  drawPropsRef,
  simTimeRef,
  dimensions,
  agentCount,
  zoomToFitTrigger,
  selectedAgentId,
  cover,
}: CameraOptions) {
  const transformRef = useRef<Transform>({ x: 0, y: 0, scale: 1 })
  const userHasNavigatedRef = useRef(false)
  const targetTransformRef = useRef<Transform | null>(null)
  const coverRef = useRef(cover)
  coverRef.current = cover
  /** Agent the camera stays on until the user moves it */
  const followRef = useRef<string | null>(null)
  /** The view last settled on, and for how many agents */
  const heldRef = useRef<{ view: Transform; agents: number; looseSince: number } | null>(null)
  const panVelocityRef = useRef({ vx: 0, vy: 0, active: false })

  // Cache for computeFitTransform — avoids O(n) iteration every frame.
  // Invalidates on collection reference change (React creates new Map/array on state updates).
  const fitCacheRef = useRef<{
    agents: Map<string, Agent> | null
    toolCalls: Map<string, ToolCallNode> | null
    discoveries: Discovery[] | null
    selectedAgentId: string | null
    result: Transform | null
  }>({ agents: null, toolCalls: null, discoveries: null, selectedAgentId: null, result: null })

  // Initialize transform centered on first agents
  useEffect(() => {
    if (agentCount > 0 && transformRef.current.x === 0 && transformRef.current.y === 0) {
      transformRef.current = { x: dimensions.width / 2, y: dimensions.height / 2, scale: 1 }
    }
  }, [agentCount, dimensions])

  // Collect an agent and all its descendants (BFS)
  const getDescendantIds = useCallback((agents: Map<string, Agent>, rootId: string): Set<string> => {
    const ids = new Set<string>([rootId])
    const queue = [rootId]
    while (queue.length > 0) {
      const parentId = queue.shift()!
      for (const [id, agent] of agents) {
        if (agent.parentId === parentId && !ids.has(id)) {
          ids.add(id)
          queue.push(id)
        }
      }
    }
    return ids
  }, [])

  const computeFitTransform = useCallback((): Transform | null => {
    const { agents, toolCalls, discoveries, dimensions, selectedAgentId } = drawPropsRef.current
    if (agents.size === 0) return null

    // Return cached result if inputs haven't changed (reference equality —
    // React creates new Map/array objects on state updates, so same ref = same data)
    const cache = fitCacheRef.current
    if (cache.agents === agents
      && cache.toolCalls === toolCalls
      && cache.discoveries === discoveries
      && cache.selectedAgentId === selectedAgentId) {
      return cache.result
    }

    // Determine focus scope: if a non-main agent is selected, focus on it + descendants
    let focusScope: Set<string> | null = null
    if (selectedAgentId) {
      const selected = agents.get(selectedAgentId)
      if (selected && !selected.isMain) {
        focusScope = getDescendantIds(agents, selectedAgentId)
      }
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    const live = cameraScope(agents)
    const framed = (id: string) => focusScope ? focusScope.has(id) : live(id)
    for (const [id, agent] of agents) {
      if (!framed(id)) continue
      const r = (agent.isMain ? NODE.radiusMain : NODE.radiusSub) + AUTOFIT_AGENT_PADDING
      minX = Math.min(minX, agent.x - r)
      maxX = Math.max(maxX, agent.x + r)
      minY = Math.min(minY, agent.y - r)
      maxY = Math.max(maxY, agent.y + r + AUTOFIT_LABEL_H - AUTOFIT_AGENT_PADDING)
      if (agent.messageBubbles.length > 0) {
        const visibleCount = agent.messageBubbles.filter(b => {
          const age = (simTimeRef.current ?? 0) - b.time
          return age <= BUBBLE_HOLD + BUBBLE_FADE_OUT
        }).length
        if (visibleCount > 0) {
          maxX = Math.max(maxX, agent.x + r + 14 + BUBBLE_MAX_W * 0.4)
          minX = Math.min(minX, agent.x - r - BUBBLE_MAX_W * 0.2)
          const stackH = visibleCount * 46
          minY = Math.min(minY, agent.y - 20)
          maxY = Math.max(maxY, agent.y - 20 + stackH)
        }
      }
    }
    for (const [, tool] of toolCalls) {
      if (tool.opacity > 0.1 && framed(tool.agentId)) {
        const halfW = TOOL_CARD_W / 2
        const halfH = TOOL_CARD_H / 2
        minX = Math.min(minX, tool.x - halfW)
        maxX = Math.max(maxX, tool.x + halfW)
        minY = Math.min(minY, tool.y - halfH)
        maxY = Math.max(maxY, tool.y + halfH)
      }
    }
    for (const disc of discoveries) {
      if (disc.opacity > 0.1 && framed(disc.agentId)) {
        minX = Math.min(minX, disc.x - DISC_BOUNDS_HALF_W)
        maxX = Math.max(maxX, disc.x + DISC_BOUNDS_HALF_W)
        minY = Math.min(minY, disc.y - DISC_BOUNDS_HALF_H)
        maxY = Math.max(maxY, disc.y + DISC_BOUNDS_HALF_H)
      }
    }
    if (minX === Infinity) {
      fitCacheRef.current = { agents, toolCalls, discoveries, selectedAgentId, result: null }
      return null
    }
    const bounds: Bounds = { minX, maxX, minY, maxY }
    const fit = fitView(bounds, dimensions, coverRef.current, ANIM.viewportPadding)
    const held = heldRef.current
    const how = held && held.agents === agents.size ? heldFit(held.view, fit, bounds, dimensions, coverRef.current) : 'cut'
    const now = performance.now()
    const looseSince = how === 'loose' ? held!.looseSince || now : 0
    const keep = how === 'good' || (how === 'loose' && now - looseSince < LOOSE_MS)
    const result = keep ? held!.view : fit
    heldRef.current = { view: result, agents: agents.size, looseSince: keep ? looseSince : 0 }
    // While waiting, look again next frame even if nothing changed
    fitCacheRef.current = { agents: looseSince && keep ? null : agents, toolCalls, discoveries, selectedAgentId, result }
    return result
  }, [getDescendantIds, drawPropsRef, simTimeRef])

  const doZoomToFit = useCallback(() => {
    userHasNavigatedRef.current = false
    followRef.current = null
    heldRef.current = null
    fitCacheRef.current.agents = null
    const target = computeFitTransform()
    if (target) targetTransformRef.current = target
  }, [computeFitTransform])

  useEffect(() => {
    if (zoomToFitTrigger && zoomToFitTrigger > 0) doZoomToFit()
  }, [zoomToFitTrigger, doZoomToFit])

  // Re-engage auto-fit when selection changes
  useEffect(() => {
    userHasNavigatedRef.current = false
    targetTransformRef.current = null
    followRef.current = null
    heldRef.current = null
  }, [selectedAgentId])

  useEffect(() => {
    fitCacheRef.current.agents = null
    heldRef.current = null
  }, [cover.left, cover.right, cover.top, cover.bottom, dimensions])

  /** Bring one agent up close and stay on it */
  const focusOn = useCallback((agentId: string) => {
    userHasNavigatedRef.current = false
    panVelocityRef.current.active = false
    followRef.current = agentId
  }, [])

  /** Without a point, zooms around the middle of the free area */
  const zoomBy = useCallback((factor: number, atX?: number, atY?: number) => {
    const area = freeArea(drawPropsRef.current.dimensions, coverRef.current)
    const x = atX ?? area.x + area.width / 2
    const y = atY ?? area.y + area.height / 2
    userHasNavigatedRef.current = true
    const prev = transformRef.current
    const scale = Math.max(Math.min(CAMERA.minZoom, prev.scale), Math.min(CAMERA.maxZoom, prev.scale * factor))
    const ratio = scale / prev.scale
    transformRef.current = { scale, x: x - (x - prev.x) * ratio, y: y - (y - prev.y) * ratio }
  }, [drawPropsRef])

  const screenToCanvas = useCallback((screenX: number, screenY: number) => {
    const canvas = mainCanvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    const rect = canvas.getBoundingClientRect()
    const t = transformRef.current
    return {
      x: (screenX - rect.left - t.x) / t.scale,
      y: (screenY - rect.top - t.y) / t.scale,
    }
  }, [mainCanvasRef])

  /** Call from draw loop to update inertia and auto-fit lerp */
  const updateCamera = useCallback((isDragging: boolean, pauseAutoFit?: boolean) => {
    const transform = transformRef.current

    // Pan inertia
    const inertia = panVelocityRef.current
    if (inertia.active) {
      transformRef.current = { ...transform, x: transform.x + inertia.vx, y: transform.y + inertia.vy }
      inertia.vx *= ANIM.inertiaDecay
      inertia.vy *= ANIM.inertiaDecay
      if (Math.abs(inertia.vx) < 0.1 && Math.abs(inertia.vy) < 0.1) {
        inertia.active = false
      }
    }

    // Auto-fit
    if (!userHasNavigatedRef.current && !isDragging && !pauseAutoFit) {
      const { agents, dimensions } = drawPropsRef.current
      const followed = followRef.current ? agents.get(followRef.current) : undefined
      const fit = followed ? focusView(followed, dimensions, coverRef.current) : computeFitTransform()
      if (fit) targetTransformRef.current = fit
    }

    // The user's own view wins over an unfinished move
    if (userHasNavigatedRef.current) {
      targetTransformRef.current = null
      followRef.current = null
      heldRef.current = null
    }

    // Smooth lerp toward target
    const target = targetTransformRef.current
    if (target) {
      const lerpSpeed = ANIM.autoFitLerp
      const t = transformRef.current
      const nx = t.x + (target.x - t.x) * lerpSpeed
      const ny = t.y + (target.y - t.y) * lerpSpeed
      const ns = t.scale + (target.scale - t.scale) * lerpSpeed
      if (Math.abs(target.x - nx) < 0.5 && Math.abs(target.y - ny) < 0.5 && Math.abs(target.scale - ns) < 0.001) {
        targetTransformRef.current = null
        transformRef.current = { x: target.x, y: target.y, scale: target.scale }
      } else {
        transformRef.current = { x: nx, y: ny, scale: ns }
      }
    }
  }, [computeFitTransform, drawPropsRef])

  return {
    transformRef,
    userHasNavigatedRef,
    panVelocityRef,
    screenToCanvas,
    doZoomToFit,
    zoomBy,
    focusOn,
    updateCamera,
  }
}
