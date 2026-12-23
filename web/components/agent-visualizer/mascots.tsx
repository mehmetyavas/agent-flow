import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { applyMessage, forgetNews, mascotsOf, MASCOTS_MAX, type Mascot, type MascotWorld } from '@/lib/mascots'
import { useOwnAgents } from '@/hooks/use-own-agents'
import { loadClosed } from '@/lib/closed-agents'
import { loadTitles } from '@/lib/session-titles'
import { MascotCard } from './mascot-card'

const STATE_TEXT: Record<Mascot['state'], string> = {
  busy: 'çalışıyor', idle: 'boşta', asking: 'seni bekliyor olabilir', happy: 'işini bitirdi', sad: 'işi yarım kaldı',
}

/** The desktop app catches these addresses before anything is loaded; a plain browser just opens the page */
const inApp = () => '__AJAN_EKRANI__' in window
const waiting: string[] = []
let telling: ReturnType<typeof setTimeout> | undefined
/** One at a time: an address set right after another would replace it before the app sees it */
function tell(what: string, params: Record<string, string>) {
  waiting.push(`/__app/${what}?${new URLSearchParams(params)}`)
  const next = () => {
    const address = waiting.shift()
    telling = address ? setTimeout(next, 40) : undefined
    if (address) window.location.assign(address)
  }
  if (!telling) next()
}
const open = (path: string) => inApp() ? tell('open', { path }) : window.location.assign(path)

function useMascots(): Mascot[] {
  const world = useRef<MascotWorld>(new Map())
  const [mascots, setMascots] = useState<Mascot[]>([])
  const { agents } = useOwnAgents()
  const own = useRef(agents)
  own.current = agents
  useEffect(() => {
    const show = () => {
      const next = mascotsOf(world.current, loadTitles(), loadClosed(), Date.now(), own.current)
      setMascots(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next)
    }
    const source = new EventSource('/events')
    source.onmessage = e => {
      try { applyMessage(world.current, JSON.parse(e.data), Date.now()) } catch { /* not for us */ }
    }
    const onShown = () => { forgetNews(world.current); show() }
    window.addEventListener('mascots-shown', onShown)
    const timer = setInterval(show, 500)
    return () => { source.close(); clearInterval(timer); window.removeEventListener('mascots-shown', onShown) }
  }, [])
  return mascots
}

function Face({ state }: { state: Mascot['state'] }) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round' as const }
  return (
    <svg viewBox="0 0 56 56" width="56" height="56" aria-hidden="true">
      {state === 'idle' ? <path d="M15 27q4 3 8 0M33 27q4 3 8 0" {...line} />
        : state === 'happy' ? <path d="M15 27q4-6 8 0M33 27q4-6 8 0" {...line} />
          : <g className="mascot-eyes" fill="currentColor"><ellipse cx="19" cy="25" rx="3.4" ry="4.6" /><ellipse cx="37" cy="25" rx="3.4" ry="4.6" /></g>}
      {state === 'happy' ? <path d="M20 34q8 8 16 0" {...line} />
        : state === 'sad' ? <path d="M22 39q6-5 12 0" {...line} />
          : state === 'asking' ? <circle cx="28" cy="38" r="3" {...line} />
            : <path d="M24 37q4 3 8 0" {...line} />}
    </svg>
  )
}

export function Mascots() {
  const all = useMascots()
  // Whoever has something to say or do keeps a place when there is no room for everyone
  const shown = useMemo(() => {
    const first = [...all].sort((a, b) => Number(a.state === 'idle') - Number(b.state === 'idle')).slice(0, MASCOTS_MAX)
    return all.filter(m => first.includes(m))
  }, [all])
  const list = useRef<HTMLUListElement>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const isOpen = shown.some(m => m.id === openId)

  // Out of the way until a card is open: only then does the window take the keyboard
  useEffect(() => { if (inApp()) tell('focus', { on: isOpen ? '1' : '0' }) }, [isOpen])
  useEffect(() => {
    const close = () => setOpenId(null)
    window.addEventListener('mascots-shown', close)
    return () => window.removeEventListener('mascots-shown', close)
  }, [])

  // The window is only as big as what it shows: the rest of the screen stays clickable
  useLayoutEffect(() => {
    if (!inApp() || !list.current) return
    const fit = () => {
      const box = list.current!.getBoundingClientRect()
      tell('size', { w: String(Math.ceil(box.width)), h: String(Math.ceil(box.height)) })
    }
    const observer = new ResizeObserver(fit)
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [])

  return (
    <ul ref={list} className="mascots" aria-label="Ajanlar">
      {shown.map(m => (
        <li key={m.id}>
          {openId === m.id && <MascotCard mascot={m} onClose={() => setOpenId(null)} onOpen={() => { setOpenId(null); open(m.path) }} />}
          <button type="button" className={`mascot mascot-${m.state}`} style={{ '--hue': m.hue } as React.CSSProperties}
            onClick={() => setOpenId(id => id === m.id ? null : m.id)} aria-expanded={openId === m.id}
            aria-label={`${m.title}: ${STATE_TEXT[m.state]}${m.bubble ? `. ${m.bubble.head} ${m.bubble.text}` : ''}`}>
            {m.bubble && openId !== m.id && <span className="mascot-bubble"><b>{m.bubble.head}</b><span>{m.bubble.text}</span></span>}
            <span className="mascot-body">
              <span className="mascot-ball"><Face state={m.state} /></span>
              {m.helpers > 0 && <span className="mascot-helpers">{m.helpers}</span>}
              <span className="mascot-name">{m.title}</span>
            </span>
          </button>
        </li>
      ))}
      {shown.length < all.length && <li className="mascot-more">+{all.length - shown.length}</li>}
    </ul>
  )
}
