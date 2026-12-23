import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { applyMessage, forgetNews, mascotsOf, MASCOTS_MAX, takeNotices, type Mascot, type MascotWorld } from '@/lib/mascots'
import { useOwnAgents } from '@/hooks/use-own-agents'
import { loadClosed } from '@/lib/closed-agents'
import { loadShowWaiting } from '@/lib/waiting-sessions'
import { canGoTo, goTo, inApp, tell } from '@/lib/desktop'
import { loadTitles } from '@/lib/session-titles'
import { MascotCard } from './mascot-card'

const STATE_TEXT: Record<Mascot['state'], string> = {
  busy: 'çalışıyor', idle: 'boşta', asking: 'seni bekliyor olabilir', happy: 'işini bitirdi', sad: 'işi yarım kaldı',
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
      const next = mascotsOf(world.current, loadTitles(), loadClosed(), Date.now(), own.current, loadShowWaiting())
      for (const { session, title, text } of takeNotices(world.current, Date.now())) {
        const m = next.find(m => m.id === session)
        if (m && inApp()) tell('notify', { title: `${m.title} ${title}`, text, path: m.path })
      }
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

/** Over the other windows or behind them; the desktop app decides, as its tray menu can change it too */
function useBehind(): boolean {
  const read = () => (window as { __MASKOT_ARKADA__?: boolean }).__MASKOT_ARKADA__ === true
  const [behind, setBehind] = useState(read)
  useEffect(() => {
    const onLayer = () => setBehind(read())
    window.addEventListener('mascots-layer', onLayer)
    return () => window.removeEventListener('mascots-layer', onLayer)
  }, [])
  return behind
}

function Face({ state }: { state: Mascot['state'] }) {
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round' as const }
  return (
    <svg viewBox="0 0 56 56" width="28" height="28" aria-hidden="true">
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
  const [everyone, setEveryone] = useState(false)
  // Whoever has something to say or do keeps a place when there is no room for everyone
  const shown = useMemo(() => {
    if (everyone) return all
    const first = [...all].sort((a, b) => Number(a.state === 'idle') - Number(b.state === 'idle')).slice(0, MASCOTS_MAX)
    return all.filter(m => first.includes(m))
  }, [all, everyone])
  const behind = useBehind()
  // Names open to the left while the pointer is here; the faces keep their places
  const [near, setNear] = useState(false)
  const dock = useRef<HTMLDivElement>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const openMascot = shown.find(m => m.id === openId)
  const isOpen = openMascot !== undefined

  // Out of the way until a card is open: only then does the window take the keyboard
  useEffect(() => { if (inApp()) tell('focus', { on: isOpen ? '1' : '0' }) }, [isOpen])
  useEffect(() => {
    const close = () => setOpenId(null)
    window.addEventListener('mascots-shown', close)
    return () => window.removeEventListener('mascots-shown', close)
  }, [])

  // The window is only as big as what it shows: the rest of the screen stays clickable
  useLayoutEffect(() => {
    if (!inApp() || !dock.current) return
    const fit = () => {
      const box = dock.current!.getBoundingClientRect()
      tell('size', { w: String(Math.ceil(box.width)), h: String(Math.ceil(box.height)) })
    }
    const observer = new ResizeObserver(fit)
    observer.observe(dock.current)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={dock} className="mascot-dock">
      {/* Beside the faces, not among them, so that they keep their places */}
      {openMascot && <MascotCard key={openMascot.id} mascot={openMascot} onClose={() => setOpenId(null)}
        onOpen={() => { setOpenId(null); open(openMascot.path) }}
        onGoTo={canGoTo() ? () => { setOpenId(null); goTo(openMascot.id, openMascot.path) } : undefined} />}
      <ul className="mascots" style={{ maxHeight: window.screen.availHeight - 40 }} aria-label="Ajanlar" onMouseEnter={() => setNear(true)} onMouseLeave={() => setNear(false)}>
        {shown.map(m => (
          <li key={m.id} className="mascot-row">
            <button type="button" className={`mascot mascot-${m.state}`} style={{ '--hue': m.hue } as React.CSSProperties}
              onClick={() => setOpenId(id => id === m.id ? null : m.id)} aria-expanded={openId === m.id}
              aria-label={`${m.title}: ${STATE_TEXT[m.state]}${m.bubble ? `. ${m.bubble.head} ${m.bubble.text}` : ''}`}>
              {!openMascot && m.bubble && <span className="mascot-bubble"><b>{m.bubble.head}</b><span>{m.bubble.text}</span></span>}
              {!openMascot && near && !m.bubble && <span className="mascot-name">{m.title}</span>}
              <span className="mascot-body">
                <span className="mascot-ball"><Face state={m.state} /></span>
                {m.helpers > 0 && <span className="mascot-helpers">{m.helpers}</span>}
              </span>
            </button>
          </li>
        ))}
        {all.length > MASCOTS_MAX && (
          <li>
            <button type="button" className="mascot-layer mascot-more" aria-expanded={everyone} onClick={() => setEveryone(e => !e)}
              aria-label={everyone ? 'Daha az göster' : `${all.length - shown.length} ajan daha göster`}>
              {everyone ? '−' : `+${all.length - shown.length}`}
            </button>
          </li>
        )}
        {shown.length > 0 && inApp() && (
          <li className="mascot-foot">
            {near && <button type="button" className="mascot-layer" onClick={() => tell('layer', { to: behind ? 'front' : 'back' })}>
              {behind ? '↑ Öne al' : '↓ Arkaya al'}
            </button>}
          </li>
        )}
      </ul>
    </div>
  )
}
