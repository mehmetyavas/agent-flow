/** How the camera frames the agents inside the part of the window no panel covers */
export interface Cover { left: number; right: number; top: number; bottom: number }
export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }
export interface View { x: number; y: number; scale: number }
type Size = { width: number; height: number }

const MAX_SCALE = 2
/** Growing content may shrink the free view this far before the camera follows */
const LOOSE = 1.15
/** How far, in parts of the view, content may sit from the middle */
const OFF_CENTER = 0.04

/** The uncovered rectangle; an axis with less than a quarter left is treated as uncovered */
export function freeArea(size: Size, cover: Cover) {
  const axis = (total: number, before: number, after: number) => {
    const left = total - before - after
    return left >= total / 4 ? { start: before, length: left } : { start: 0, length: total }
  }
  const h = axis(size.width, cover.left, cover.right)
  const v = axis(size.height, cover.top, cover.bottom)
  return { x: h.start, y: v.start, width: h.length, height: v.length }
}

export function fitView(b: Bounds, size: Size, cover: Cover, padding: number, maxScale = MAX_SCALE): View {
  const area = freeArea(size, cover)
  const scale = Math.min(area.width / (b.maxX - b.minX + padding * 2), area.height / (b.maxY - b.minY + padding * 2), maxScale)
  return {
    x: area.x + area.width / 2 - (b.minX + b.maxX) / 2 * scale,
    y: area.y + area.height / 2 - (b.minY + b.maxY) / 2 * scale,
    scale,
  }
}

/** How well `held` still shows the content. 'cut' needs a new view now; 'loose' only
 *  wastes room, so it can wait: cards and bubbles come and go all the time */
export function heldFit(held: View, next: View, b: Bounds, size: Size, cover: Cover): 'good' | 'loose' | 'cut' {
  const area = freeArea(size, cover)
  const left = b.minX * held.scale + held.x, right = b.maxX * held.scale + held.x
  const top = b.minY * held.scale + held.y, bottom = b.maxY * held.scale + held.y
  if (left < area.x || right > area.x + area.width || top < area.y || bottom > area.y + area.height) return 'cut'
  const centred = Math.abs((left + right) / 2 - (area.x + area.width / 2)) <= area.width * OFF_CENTER
    && Math.abs((top + bottom) / 2 - (area.y + area.height / 2)) <= area.height * OFF_CENTER
  return centred && next.scale <= held.scale * LOOSE ? 'good' : 'loose'
}
