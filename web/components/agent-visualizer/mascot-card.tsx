import { useEffect, useRef, useState } from 'react'
import { useAgentPrompt } from '@/hooks/use-agent-prompt'
import { formatDuration } from '@/lib/job-history'
import type { Mascot } from '@/lib/mascots'
import { api } from '@/lib/own-agents'

/** A question that has just appeared must be seen before a click can answer it */
const ARM_MS = 700

/** The choice that is a text field in the terminal */
const OWN_WORDS = /^type something/i
const KEY_GAP_MS = 250
const pause = () => new Promise(done => setTimeout(done, KEY_GAP_MS))

const JOB_STATUS = { running: 'çalışıyor', done: 'bitti', stopped: 'durduruldu', error: 'hata' }

/** What an agent is at, and a way to answer it, without opening the app */
export function MascotCard({ mascot, onClose, onOpen, onGoTo }: {
  mascot: Mascot; onClose: () => void; onOpen: () => void
  /** Brings up the window it runs in, where the desktop app can do that */
  onGoTo?: () => void
}) {
  const { own, last, step } = mascot
  const waiting = own?.activity === 'waiting'
  const prompt = useAgentPrompt(waiting ? own.id : null, own?.cols ?? 80, own?.rows ?? 30)
  const [text, setText] = useState('')
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null)
  const [armed, setArmed] = useState(false)
  const [, tick] = useState(0)
  const card = useRef<HTMLElement>(null)

  useEffect(() => { card.current?.focus() }, [])
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 1000); return () => clearInterval(t) }, [])
  useEffect(() => {
    setArmed(false)
    if (prompt) setNote(null)
    const timer = setTimeout(() => setArmed(true), ARM_MS)
    return () => clearTimeout(timer)
  }, [prompt])

  const run = async (call: Promise<unknown>, done: string) => {
    try { await call; setNote({ text: done }); return true } catch (e) { setNote({ text: (e as Error).message, bad: true }); return false }
  }
  const press = (data: string, done: string) => { setArmed(false); void run(api('POST', `agents/${own!.id}/input`, { data }), done) }
  const ownWords = prompt?.options.find(o => OWN_WORDS.test(o.label))
  const answer = async () => {
    // eslint-disable-next-line no-control-regex
    const words = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
    if (!ownWords || !words || !armed) return
    setArmed(false)
    const type = async () => {
      for (const data of [ownWords.key, words, '\r']) { await api('POST', `agents/${own!.id}/input`, { data }); await pause() }
    }
    if (await run(type(), 'Gönderildi')) setText('')
  }
  const send = async () => {
    if (text.trim() && await run(api('POST', `agents/${own!.id}/send`, { text }), 'Gönderildi')) setText('')
  }

  return (
    <section ref={card} tabIndex={-1} className="mascot-card" aria-label={mascot.title} onKeyDown={e => { if (e.key === 'Escape') onClose() }}>
      <header><b>{mascot.title}</b><button type="button" aria-label="Kapat" onClick={onClose}>✕</button></header>

      {waiting ? (
        prompt ? (
          <>
            <pre>{prompt.question}</pre>
            <div className="mascot-choices">
              {prompt.options.filter(o => o !== ownWords).map(o => (
                <button key={o.key} type="button" disabled={!armed} onClick={() => press(o.key, `Seçildi: ${o.label}`)}>{o.label}</button>
              ))}
              <button type="button" disabled={!armed} onClick={() => press('\u001b', 'Vazgeçildi')}>Vazgeç</button>
            </div>
            {ownWords && (
              <form onSubmit={e => { e.preventDefault(); void answer() }}>
                <input value={text} onChange={e => setText(e.target.value)} aria-label="Kendi cevabın" placeholder="Ya da kendi cevabını yaz" />
                <button type="submit" disabled={!armed || !text.trim()}>Gönder</button>
              </form>
            )}
          </>
        ) : <p>Sorusu okunuyor. Burada görünmezse uygulamayı açıp terminalinden cevap ver.</p>
      ) : (
        <>
          {last && <p className="mascot-task"><small>Son iş · {JOB_STATUS[last.status]}</small>{last.task}</p>}
          {step && <p className="mascot-step"><small>Şu adımda · {formatDuration(Date.now() - step.at)}</small>{step.text}</p>}
          {last?.summary && <p className="mascot-said"><small>{last.status === 'running' ? 'Son söylediği' : 'Sonuç'}</small>{last.summary}</p>}
          {!last && !step && <p>Henüz bir iş verilmedi.</p>}
        </>
      )}

      {own && !waiting && own.activity !== 'starting' && (
        <form onSubmit={e => { e.preventDefault(); void send() }}>
          <input value={text} onChange={e => setText(e.target.value)} aria-label={`${mascot.title} ajanına yaz`} placeholder="Yaz, Enter ile gönder" />
          <button type="submit" disabled={!text.trim()}>Gönder</button>
        </form>
      )}
      {!own && <p className="mascot-hint">Bu oturum başka bir programda açık. Cevap oradan veriliyor.</p>}
      {note && <p role="status" className={note.bad ? 'mascot-bad' : 'mascot-good'}>{note.text}</p>}
      <footer>
        {!own && <button type="button" onClick={onGoTo ?? (() => void run(api('POST', `sessions/${encodeURIComponent(mascot.id)}/front`), 'Program öne getirildi'))}>Programına git</button>}
        <button type="button" onClick={onOpen}>Ekranda aç</button>
      </footer>
    </section>
  )
}
