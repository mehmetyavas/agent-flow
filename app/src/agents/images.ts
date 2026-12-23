/** Pictures pasted or dropped on the page, kept as files because an agent takes a picture by its path */
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export const MAX_IMAGE = 20 * 1024 * 1024

/** Told by its first bytes, not by what the sender calls it */
export function imageType(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg'
  if (/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return 'gif'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return undefined
}

export function saveImage(data: Buffer, dir = path.join(os.tmpdir(), 'agent-flow-images')): string {
  const type = imageType(data)
  if (!type) throw new Error('Yalnız PNG, JPEG, GIF ve WebP gönderilebilir')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, `${randomUUID()}.${type}`)
  fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' })
  return file
}
