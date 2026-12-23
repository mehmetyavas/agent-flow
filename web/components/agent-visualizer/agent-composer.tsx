'use client'

import { useEffect, useState } from 'react'
import { COLORS } from '@/lib/colors'
import { imagesIn, uploadImages } from '@/lib/images'
import { api, type OwnAgent } from '@/lib/own-agents'

const ACTIVITY: Record<OwnAgent['activity'], string> = {
  starting: 'açılıyor', idle: 'boşta', busy: 'çalışıyor', waiting: 'senden cevap bekliyor', exited: 'kapandı',
}

const button = { background: COLORS.toggleInactive, border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }

/** Write to an agent, and see what is waiting in line for it */
export function AgentComposer({ agent, onChanged, onClosed }: { agent: OwnAgent; onChanged: () => void; onClosed: () => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [closing, setClosing] = useState(false)
  useEffect(() => {
    if (!closing) return
    const timer = setTimeout(() => setClosing(false), 4000)
    return () => clearTimeout(timer)
  }, [closing])

  const run = async (call: Promise<unknown>) => {
    try { await call; setError(''); onChanged(); return true } catch (e) { setError((e as Error).message); return false }
  }
  const send = async () => {
    if (text.trim() && await run(api('POST', `agents/${agent.id}/send`, { text }))) setText('')
  }
  const addImages = async (e: { preventDefault: () => void }, images: File[]) => {
    if (images.length === 0) return
    e.preventDefault()
    try {
      const paths = await uploadImages(agent.id, images)
      setText(t => [t.trimEnd(), ...paths].filter(Boolean).join(' ') + ' ')
      setError('')
    } catch (e) { setError((e as Error).message) }
  }
  const ready = agent.activity === 'idle' || agent.activity === 'busy'

  return (
    <div className="flex-shrink-0 font-mono text-[10px] space-y-1.5" onKeyDown={e => e.stopPropagation()} style={{ color: COLORS.textDim }}>
      {agent.queue.length > 0 && (
        <ol aria-label="Sıradaki işler" className="space-y-1 max-h-24 overflow-y-auto">
          {agent.queue.map((job, i) => (
            <li key={job.id} className="flex items-center gap-1.5 px-1.5 py-1 rounded" style={{ background: COLORS.holoBg03 }}>
              <span>{i + 1}.</span>
              <span className="flex-1 truncate" title={job.label} style={{ color: COLORS.textPrimary }}>{job.label}</span>
              <button type="button" aria-label={`Sıradan çıkar: ${job.label}`} onClick={() => run(api('DELETE', `agents/${agent.id}/jobs/${job.id}`))}>✕</button>
            </li>
          ))}
        </ol>
      )}
      {agent.activity !== 'exited' && (
        <textarea
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (ready) void send() }
          }}
          onPaste={e => void addImages(e, imagesIn(e.clipboardData))}
          onDragOver={e => e.preventDefault()}
          onDrop={e => void addImages(e, imagesIn(e.dataTransfer))}
          rows={2}
          aria-label={`${agent.title} ajanına yaz`}
          placeholder={ready ? 'Yaz ya da resim yapıştır, Enter ile gönder' : 'Önce Terminal sekmesinden cevap ver'}
          className="w-full resize-none rounded px-2 py-1.5 outline-none focus-visible:ring-1"
          style={{ background: COLORS.holoBg03, border: `1px solid ${COLORS.toggleBorder}`, color: COLORS.textPrimary }}
        />
      )}
      <div className="flex items-center gap-2">
        <span className="flex-1">{ACTIVITY[agent.activity]}</span>
        <button
          type="button" className="px-2 py-0.5 rounded" style={{ ...button, color: closing ? COLORS.error : COLORS.textMuted }}
          onClick={() => {
            if (!closing && agent.activity !== 'exited') setClosing(true)
            else void run(api('DELETE', `agents/${agent.id}`)).then(ok => { if (ok) onClosed() })
          }}
        >
          {agent.activity === 'exited' ? 'Kaldır' : closing ? 'Emin misin? Kapat' : 'Ajanı kapat'}
        </button>
        {agent.activity !== 'exited' && (
          <button type="button" className="px-2 py-0.5 rounded disabled:opacity-40" style={button} disabled={!ready || !text.trim()} onClick={send}>Gönder</button>
        )}
      </div>
      {error && <div role="alert" style={{ color: COLORS.error }}>{error}</div>}
    </div>
  )
}
