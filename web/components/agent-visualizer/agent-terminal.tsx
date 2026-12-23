'use client'

import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { COLORS } from '@/lib/colors'
import { imagesIn, uploadImages } from '@/lib/images'
import { api } from '@/lib/own-agents'

/** The agent's real terminal: shows what it prints and passes on every key */
export function AgentTerminal({ agentId }: { agentId: string }) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current!
    const terminal = new Terminal({
      fontFamily: "'SF Mono', Menlo, Consolas, monospace", fontSize: 12, scrollback: 5000,
      theme: { background: '#080a16', foreground: '#cfe6f5' },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host)
    const stop = new AbortController()
    const path = `agents/${agentId}`

    // Keys go one after the other, or fast typing would arrive out of order
    let sending = Promise.resolve()
    terminal.onData(data => {
      sending = sending.then(() => api('POST', `${path}/input`, { data }).then(() => {}, () => {}))
    })
    // Left to the browser, which then pastes; the terminal would send it as a control character
    terminal.attachCustomKeyEventHandler(e => !(e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'v'))

    // A pasted path to a picture is how the agent takes a picture
    const giveImages = (event: Event, images: File[]) => {
      if (images.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      uploadImages(agentId, images)
        .then(paths => { for (const p of paths) terminal.input(`\u001b[200~${p}\u001b[201~`) })
        .catch(e => terminal.write(`\r\n[resim gönderilemedi: ${(e as Error).message}]\r\n`))
      terminal.focus()
    }
    const onPaste = (e: ClipboardEvent) => giveImages(e, imagesIn(e.clipboardData))
    const onDrop = (e: DragEvent) => { e.preventDefault(); giveImages(e, imagesIn(e.dataTransfer)) }
    const onDragOver = (e: DragEvent) => e.preventDefault()
    host.addEventListener('paste', onPaste, true)
    host.addEventListener('drop', onDrop, true)
    host.addEventListener('dragover', onDragOver)
    terminal.onResize(({ cols, rows }) => { api('POST', `${path}/size`, { cols, rows }).catch(() => {}) })
    const observer = new ResizeObserver(() => { if (host.clientWidth > 0) fit.fit() })
    observer.observe(host)

    void (async () => {
      try {
        const reader = (await api('GET', `${path}/output`, undefined, stop.signal)).body!.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          terminal.write(value)
        }
      } catch { /* closed */ }
      if (!stop.signal.aborted) terminal.write('\r\n[bağlantı kesildi]\r\n')
    })()

    return () => {
      stop.abort()
      observer.disconnect()
      host.removeEventListener('paste', onPaste, true)
      host.removeEventListener('drop', onDrop, true)
      host.removeEventListener('dragover', onDragOver)
      terminal.dispose()
    }
  }, [agentId])

  return (
    <div
      ref={hostRef}
      // Canvas shortcuts must not react to what is typed here
      onKeyDown={e => e.stopPropagation()}
      className="flex-1 min-h-0 overflow-hidden rounded mb-2"
      style={{ minHeight: 220, background: '#080a16', border: `1px solid ${COLORS.toggleBorder}` }}
    />
  )
}
