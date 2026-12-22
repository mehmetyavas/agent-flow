import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fitView, freeArea, heldFit } from './framing'

const size = { width: 1000, height: 800 }
const none = { left: 0, right: 0, top: 0, bottom: 0 }
const cover = { left: 0, right: 400, top: 50, bottom: 80 }
const box = { minX: -100, maxX: 100, minY: -50, maxY: 50 }

test('content is centred in what the panels leave free', () => {
  const v = fitView(box, size, cover, 20)
  assert.equal(v.x, 300)
  assert.equal(v.y, 50 + (800 - 130) / 2)
  assert.ok((box.maxX - box.minX) * v.scale <= 600)
})

test('a window too narrow for its panel is framed as if it were not there', () => {
  assert.equal(freeArea({ width: 390, height: 800 }, { ...none, right: 366 }).width, 390)
})

test('small changes leave the camera alone, spare room can wait, cut content cannot', () => {
  const held = fitView(box, size, cover, 40)
  const slightly = { ...box, maxX: 110 }
  assert.equal(heldFit(held, fitView(slightly, size, cover, 40), slightly, size, cover), 'good')
  const outside = { ...box, maxX: 600 }
  assert.equal(heldFit(held, fitView(outside, size, cover, 40), outside, size, cover), 'cut')
  const tiny = { minX: -10, maxX: 10, minY: -10, maxY: 10 }
  const wide = fitView({ minX: -900, maxX: 900, minY: -400, maxY: 400 }, size, none, 0)
  assert.equal(heldFit(wide, fitView(tiny, size, none, 0), tiny, size, none), 'loose')
})

test('focusing may go closer than fitting, but never past the free area', () => {
  assert.equal(fitView({ minX: -10, maxX: 10, minY: -10, maxY: 10 }, size, cover, 0, 2.6).scale, 2.6)
  const low = { ...cover, bottom: 500 }
  assert.equal(fitView(box, size, low, 0, 2.6).scale, 2.5)
})
