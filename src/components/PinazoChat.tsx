import { AnimatePresence, motion } from 'framer-motion'
import { ArrowUp, Sparkles, Undo2, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { askPinazo, PINAZO_OPEN, STARTERS_HELP, STARTERS_PLAN, weatherSummary, welcome, type ChatMsg } from '@/lib/pinazo'
import type { Itinerary } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useForecast } from '@/lib/weather'
import { trafficSummary, usePlanTraffic } from '@/lib/traffic'
import { townOf } from '@/lib/planner'

const AVATAR = `${import.meta.env.BASE_URL}brand/pinazo-avatar.svg`

/** Avatar de Pinazo (la mascota) para el chat y los mensajes del agente. */
export function PinazoAvatar({ className }: { className?: string }) {
  return <img src={AVATAR} alt="" aria-hidden className={cn('h-8 w-8 shrink-0 rounded-full bg-coral-50 ring-2 ring-white', className)} />
}

const KEY = (id: string) => `pz_chat_${id}`
const load = (id: string): ChatMsg[] => { try { return JSON.parse(sessionStorage.getItem(KEY(id)) ?? '[]') } catch { return [] } }
const store = (id: string, m: ChatMsg[]) => { try { sessionStorage.setItem(KEY(id), JSON.stringify(m.slice(-40))) } catch { /* sin almacenamiento */ } }

interface Props {
  /** Plan abierto (si no hay, Pinazo solo resuelve dudas). */
  it?: Itinerary | null
  /** Aplica el plan que propone Pinazo (con deshacer). */
  onApply?: (next: Itinerary, change: string) => void
  onUndo?: () => void
  /** Clave para guardar la conversación en esta pestaña. */
  chatId?: string
  /** En la página del plan el botón sube por encima de la barra resumen del móvil. */
  raised?: boolean
}

/** Chat con Pinazo: botón flotante y panel (hoja inferior en móvil, panel lateral en escritorio). */
export function PinazoChat({ it, onApply, onUndo, chatId = 'ayuda', raised }: Props) {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => load(chatId))
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const forecast = useForecast()
  const traffic = usePlanTraffic(it, it ? townOf(it.slots) : undefined)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const titleId = useId()

  // La conversación va con su plan. Al copiar el plan de ejemplo a un borrador propio, la conversación sigue.
  const owner = useRef(chatId)
  useEffect(() => {
    if (owner.current === chatId) return
    const carry = owner.current === 'demo'
    owner.current = chatId
    if (carry) store(chatId, msgs)
    else { setMsgs(load(chatId)); setSuggestions([]) }
  }, [chatId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { store(owner.current, msgs) }, [msgs])
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }) }, [msgs, busy, open])
  useEffect(() => {
    if (!open) return
    setTimeout(() => inputRef.current?.focus(), 250)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  // Otros componentes pueden abrir el chat (p. ej. "Pídele cambios a Pinazo"), opcionalmente con una pregunta.
  const sendRef = useRef<(q: string) => void>(() => {})
  useEffect(() => {
    const on = (e: Event) => { setOpen(true); const q = (e as CustomEvent<string | undefined>).detail; if (q) sendRef.current(q) }
    window.addEventListener(PINAZO_OPEN, on)
    return () => window.removeEventListener(PINAZO_OPEN, on)
  }, [])

  async function send(raw: string) {
    const q = raw.trim().slice(0, 600)
    if (!q || busy) return
    const history: ChatMsg[] = [...msgs, { role: 'user', text: q, at: Date.now() }]
    setMsgs(history); setText(''); setSuggestions([]); setBusy(true)
    try {
      const r = await askPinazo(history, it ?? null, weatherSummary(it, forecast), trafficSummary(it, traffic))
      const reply: ChatMsg = { role: 'assistant', text: r.text, source: r.source, change: r.next ? r.change : undefined, at: Date.now() }
      if (r.next && onApply) onApply(r.next, r.change ?? 'Plan actualizado')
      setMsgs((m) => [...m, ...(r.notice ? [{ role: 'assistant' as const, text: r.notice, source: 'local' as const }] : []), reply])
      setSuggestions(r.suggestions)
    } catch {
      setMsgs((m) => [...m, { role: 'assistant', text: 'Uy, se me ha cruzado un cable. ¿Me lo repites?', source: 'local' }])
    } finally { setBusy(false) }
  }

  useEffect(() => { sendRef.current = (q) => void send(q) })

  const undo = () => { onUndo?.(); setMsgs((m) => [...m, { role: 'assistant', text: 'Deshecho: el plan vuelve a como estaba.', source: 'local' }]) }
  const starters = it ? STARTERS_PLAN : STARTERS_HELP
  const chips = msgs.length === 0 ? starters : suggestions

  return (
    <>
      {/* Botón flotante */}
      <AnimatePresence>
        {!open && (
          <motion.button
            initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }}
            onClick={() => setOpen(true)}
            className={cn('fixed right-4 z-[1200] flex items-center gap-2 rounded-full bg-noche p-1.5 font-bold text-white shadow-soft transition hover:bg-noche-600 active:scale-95 lg:bottom-6 lg:pr-4', raised ? 'bottom-[96px]' : 'bottom-5 pr-4')}
            aria-label="Abrir el chat con Pinazo"
          >
            <PinazoAvatar className={cn('ring-0', raised ? 'h-12 w-12 lg:h-10 lg:w-10' : 'h-10 w-10')} />
            <span className={cn('text-[15px]', raised && 'hidden lg:inline')}>{it ? 'Ajusta con Pinazo' : 'Pregunta a Pinazo'}</span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* Panel */}
      <AnimatePresence>
        {open && (
          <>
            <motion.div className="fixed inset-0 z-[1900] bg-noche/30 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)} />
            <motion.section
              role="dialog" aria-modal="false" aria-labelledby={titleId}
              initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ duration: 0.22 }}
              className="fixed inset-x-0 bottom-0 z-[2000] flex h-[82svh] flex-col overflow-hidden rounded-t-[24px] bg-crema shadow-soft lg:inset-x-auto lg:bottom-6 lg:right-6 lg:h-[min(640px,calc(100vh-7rem))] lg:w-[400px] lg:rounded-[24px] lg:border lg:border-noche/10"
            >
              {/* Cabecera */}
              <header className="flex items-center gap-3 bg-noche px-4 py-3 text-white">
                <PinazoAvatar className="h-11 w-11 ring-white/30" />
                <div className="min-w-0 flex-1">
                  <h2 id={titleId} className="text-lg font-extrabold leading-tight">Pinazo</h2>
                  <p className="text-xs font-semibold leading-snug text-white/70">{it ? 'Ajusta tu plan hablando' : 'Resuelve tus dudas sobre Planazo'}</p>
                </div>
                <button onClick={() => setOpen(false)} className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10" aria-label="Cerrar el chat"><X className="h-5 w-5" /></button>
              </header>

              {/* Mensajes */}
              <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
                <Bubble role="assistant" text={welcome(it)} />
                {msgs.map((m, i) => (
                  <Bubble key={i} {...m} onUndo={m.change && i === msgs.length - 1 && onUndo ? undo : undefined} />
                ))}
                {busy && (
                  <div className="flex items-end gap-2">
                    <PinazoAvatar />
                    <p className="flex gap-1 rounded-2xl rounded-bl-sm bg-white px-4 py-3 shadow-soft" role="status" aria-label="Pinazo está escribiendo">
                      {[0, 1, 2].map((k) => <span key={k} className="h-2 w-2 animate-bounce rounded-full bg-noche-400" style={{ animationDelay: `${k * 120}ms` }} />)}
                    </p>
                  </div>
                )}
              </div>

              {/* Respuestas rápidas */}
              {chips.length > 0 && !busy && (
                <div className="-mt-1 flex flex-wrap gap-2 px-4 pb-2">
                  {chips.map((s) => (
                    <button key={s} onClick={() => send(s)} className="min-h-9 max-w-full rounded-[18px] border-2 border-noche/15 bg-white px-3 py-1.5 text-left text-sm font-semibold leading-snug transition hover:border-noche/40 active:scale-95">{s}</button>
                  ))}
                </div>
              )}

              {/* Entrada */}
              <form onSubmit={(e) => { e.preventDefault(); void send(text) }} className="flex items-end gap-2 border-t border-noche/10 bg-white px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <label htmlFor={`${titleId}-in`} className="sr-only">Escribe a Pinazo</label>
                <textarea
                  id={`${titleId}-in`} ref={inputRef} rows={1} value={text} maxLength={600}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(text) } }}
                  placeholder={it ? 'Ej.: vamos con niños y empieza a llover' : 'Escribe tu pregunta'}
                  className="max-h-28 min-h-11 flex-1 resize-none rounded-[22px] border-2 border-noche/15 bg-white px-4 py-2.5 text-[15px] placeholder:text-noche-400 focus:border-noche focus:outline-none"
                />
                <button type="submit" disabled={!text.trim() || busy} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-coral text-noche transition hover:brightness-95 disabled:opacity-40" aria-label="Enviar">
                  <ArrowUp className="h-5 w-5" strokeWidth={2.6} />
                </button>
              </form>
            </motion.section>
          </>
        )}
      </AnimatePresence>
    </>
  )
}

function Bubble({ role, text, change, source, onUndo }: ChatMsg & { onUndo?: () => void }) {
  const me = role === 'user'
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className={cn('flex items-end gap-2', me && 'justify-end')}>
      {!me && <PinazoAvatar />}
      <div className={cn('max-w-[82%] rounded-2xl px-4 py-2.5 text-[15px] leading-snug', me ? 'rounded-br-sm bg-noche text-white' : 'rounded-bl-sm bg-white shadow-soft')}>
        <span className="sr-only">{me ? 'Tú: ' : 'Pinazo: '}</span>{text}
        {change && (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-coral-50 px-3 py-2 text-sm font-semibold text-noche">
            <span className="min-w-0 flex-1">✓ {change}</span>
            {onUndo && <button onClick={onUndo} className="inline-flex items-center gap-1 underline underline-offset-2"><Undo2 className="h-3.5 w-3.5" aria-hidden />Deshacer</button>}
          </div>
        )}
        {!me && source === 'ia' && <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-noche-600"><Sparkles className="h-3 w-3" aria-hidden />IA</p>}
      </div>
    </motion.div>
  )
}

