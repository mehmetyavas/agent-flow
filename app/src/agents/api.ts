/**
 * HTTP side of the agents this app starts. Anyone who can call it can run
 * commands on this computer, so every call needs the key that only the page
 * served by this process has, and must not come from another site.
 */
import { randomBytes, timingSafeEqual } from 'crypto'
import * as http from 'http'
import { isLoopbackHost } from '../../../extension/src/request-guard'
import { listFolders, readConfig } from './config'
import { bringToFront } from './front'
import { MAX_IMAGE, saveImage } from './images'
import { readTasks } from './tasks'
import { Terminals } from './terminals'

const MAX_BODY = 256 * 1024
export const KEY_HEADER = 'x-agent-flow-key'

export function isAllowed(headers: http.IncomingHttpHeaders, key: string): boolean {
  if (!isLoopbackHost(headers.host)) return false
  if (headers.origin !== undefined && headers.origin !== `http://${headers.host}`) return false
  const given = Buffer.from(String(headers[KEY_HEADER] ?? ''))
  const expected = Buffer.from(key)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

async function readBytes(req: http.IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new Error('İstek çok büyük')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const body = JSON.parse((await readBytes(req, MAX_BODY)).toString('utf8') || '{}')
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('İstek geçersiz')
  return body
}

const text = (body: Record<string, unknown>, field: string): string => {
  const value = body[field]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} gerekli`)
  return value
}

export function createAgentsApi(terminals = new Terminals(), key = randomBytes(32).toString('hex')) {
  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
      res.end(JSON.stringify(body))
    }
    if (!isAllowed(req.headers, key)) return reply(403, { error: 'Yetkisiz' })
    const [, , resource, id, action, item] = (req.url ?? '').split('?')[0].split('/').map(decodeURIComponent)
    const route = `${req.method} ${resource}${id ? '/:id' : ''}${action ? `/${action}` : ''}${item ? '/:item' : ''}`
    try {
      switch (route) {
        case 'GET agents': return reply(200, terminals.list())
        case 'GET tasks': return reply(200, readTasks(readConfig()))
        case 'GET folders': {
          const config = readConfig()
          return reply(200, { folders: listFolders(config), projects: config.projectFolders })
        }
        case 'POST agents': {
          const body = await readBody(req)
          return reply(201, { id: terminals.start({
            cwd: text(body, 'cwd'), title: text(body, 'title'),
            cols: typeof body.cols === 'number' ? body.cols : undefined,
            model: typeof body.model === 'string' && body.model ? body.model : undefined,
          }) })
        }
        case 'DELETE agents/:id': terminals.close(id); return reply(200, {})
        case 'POST agents/:id/send': {
          const body = await readBody(req)
          terminals.send(id, text(body, 'text'), typeof body.pasted === 'string' ? body.pasted : undefined)
          return reply(200, {})
        }
        case 'POST agents/:id/jobs': {
          const body = await readBody(req)
          const taskId = typeof body.taskId === 'string' ? body.taskId : undefined
          return reply(200, { result: terminals.give(id, { label: text(body, 'label'), text: text(body, 'text'), taskId }) })
        }
        case 'DELETE agents/:id/jobs/:item': return reply(terminals.unqueue(id, item) ? 200 : 404, {})
        case 'POST agents/:id/input': {
          const { data } = await readBody(req)
          if (typeof data !== 'string') throw new Error('data gerekli')
          terminals.input(id, data)
          return reply(200, {})
        }
        case 'POST agents/:id/images': {
          if (!terminals.list().some(a => a.id === id && a.activity !== 'exited')) return reply(404, { error: 'Ajan bulunamadı' })
          return reply(201, { path: saveImage(await readBytes(req, MAX_IMAGE)) })
        }
        case 'POST agents/:id/size': {
          const { cols, rows } = await readBody(req)
          terminals.resize(id, Number(cols), Number(rows))
          return reply(200, {})
        }
        case 'POST sessions/:id/front': await bringToFront(id); return reply(200, {})
        case 'GET agents/:id/output': {
          if (!terminals.list().some(a => a.id === id)) return reply(404, { error: 'Ajan bulunamadı' })
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
          res.flushHeaders()
          req.on('close', terminals.read(id, chunk => { res.write(chunk) }))
          return
        }
        default: return reply(404, { error: 'Bulunamadı' })
      }
    } catch (error) {
      if (!res.headersSent) reply(400, { error: error instanceof Error ? error.message : 'Hata' })
    }
  }
  return { key, handle, dispose: () => terminals.dispose() }
}
