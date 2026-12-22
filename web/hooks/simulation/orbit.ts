/** Places work around the one who gave it, at equal angles */

export interface OrbitNode {
  x: number
  y: number
  r: number
  /** Put there by the user: it stays, and its own children gather around it */
  fixed: boolean
  /** In start order */
  children: OrbitNode[]
}

/** How far a node's ring is from it, and how far everything around it reaches */
function measure(node: OrbitNode, slots: number, gap: number): { ring: number; reach: number } {
  if (node.children.length === 0) return { ring: 0, reach: node.r }
  const child = Math.max(...node.children.map(c => measure(c, c.children.length + 1, gap).reach))
  const beside = slots > 1 ? (child + gap / 2) / Math.sin(Math.PI / slots) : 0
  const ring = Math.max(node.r + child + gap, beside)
  return { ring, reach: ring + child }
}

/**
 * Where every node below `root` belongs. One child goes below, two face each
 * other, three stand 120° apart. Deeper down, the way back to the parent counts
 * as one of the places, so work always grows outward.
 */
export function orbit(root: OrbitNode, gap: number): Map<OrbitNode, { x: number; y: number }> {
  const places = new Map<OrbitNode, { x: number; y: number }>()
  const place = (node: OrbitNode, at: { x: number; y: number }, back: number | null) => {
    const slots = node.children.length + (back === null ? 0 : 1)
    const { ring } = measure(node, slots, gap)
    node.children.forEach((child, i) => {
      const angle = back === null
        ? Math.PI / 2 + i * 2 * Math.PI / slots
        : back + (i + 1) * 2 * Math.PI / slots
      const to = { x: at.x + Math.cos(angle) * ring, y: at.y + Math.sin(angle) * ring }
      places.set(child, to)
      const center = child.fixed ? child : to
      place(child, center, Math.atan2(at.y - center.y, at.x - center.x))
    })
  }
  place(root, root, null)
  return places
}
