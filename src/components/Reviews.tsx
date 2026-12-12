import { AnimatePresence, motion } from 'framer-motion'
import { BadgeCheck, Pencil, Star } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PinazoAvatar } from './PinazoChat'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { useUser } from '@/lib/auth'
import {
  canEdit, formatRating, loadMine, loadRatings, MAX_BODY, MAX_TAGS, myReviewOf, RATING_LABEL, ratingOf, REVIEW_TAGS, ReviewError, reviewsAvailable,
  saveReview, TAG_LABEL, useReviews, type ReviewTag,
} from '@/lib/reviews'
import type { Itinerary, Place } from '@/lib/types'
import { cn } from '@/lib/utils'

/** Carga las medias al abrir la app y mis reseñas al cambiar de cuenta (el planificador las necesita). */
export function ReviewsLoader() {
  const user = useUser()
  useEffect(() => { void loadRatings() }, [])
  useEffect(() => { void loadMine() }, [user?.id])
  return null
}

/** Nota media de un sitio como insignia: «★ 4,6 (38)». No aparece si nadie lo ha valorado. */
export function RatingBadge({ placeId, className }: { placeId: string; className?: string }) {
  useReviews()
  const r = ratingOf(placeId)
  if (!r) return null
  return (
    <Badge className={cn('bg-amber-50 text-amber-800', className)} title={`Media de ${r.n} ${r.n === 1 ? 'reseña' : 'reseñas'} de personas de Planazo${r.verified_n ? ` (${r.verified_n} con visita verificada)` : ''}`}>
      <Star className="h-3 w-3 fill-current" aria-hidden />
      <span>{formatRating(r.avg)}</span><span className="font-normal">({r.n})</span>
    </Badge>
  )
}

/** Versión en línea para listas: « · ★ 4,6». */
export function RatingText({ placeId }: { placeId: string }) {
  useReviews()
  const r = ratingOf(placeId)
  if (!r) return null
  return <span className="whitespace-nowrap" aria-label={`${formatRating(r.avg)} de 5 en ${r.n} reseñas`}> · <Star className="inline h-3 w-3 -translate-y-px fill-amber-400 text-amber-400" aria-hidden /> {formatRating(r.avg)}</span>
}

function Stars({ value, onChange, size = 'md', label }: { value: number; onChange?: (n: number) => void; size?: 'sm' | 'md'; label: string }) {
  const [hover, setHover] = useState(0)
  const shown = hover || value
  const cls = size === 'sm' ? 'h-4 w-4' : 'h-7 w-7'
  if (!onChange) {
    return (
      <span className="inline-flex" role="img" aria-label={`${value} de 5 estrellas`}>
        {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cn(cls, n <= value ? 'fill-amber-400 text-amber-400' : 'text-noche/20')} aria-hidden />)}
      </span>
    )
  }
  return (
    <span className="inline-flex" role="radiogroup" aria-label={label} onMouseLeave={() => setHover(0)}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} ${n === 1 ? 'estrella' : 'estrellas'}: ${RATING_LABEL[n]}`}
          onMouseEnter={() => setHover(n)}
          onClick={(e) => { e.stopPropagation(); onChange(n) }}
          className="grid h-11 w-10 place-items-center rounded-lg transition active:scale-90"
        >
          <Star className={cn(cls, 'transition-colors', n <= shown ? 'fill-amber-400 text-amber-400' : 'text-noche/25')} aria-hidden />
        </button>
      ))}
    </span>
  )
}

/** Valorar una parada de un plan ya vivido: estrellas en un toque, etiquetas y comentario opcionales. */
export function StopReview({ place, it }: { place: Place; it: Itinerary }) {
  useReviews()
  const my = myReviewOf(place.id)
  const [open, setOpen] = useState(false)
  const [rating, setRating] = useState(0)
  const [tags, setTags] = useState<ReviewTag[]>([])
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [thanks, setThanks] = useState<string | null>(null)

  const start = (n?: number) => {
    setRating(n ?? my?.rating ?? 0); setTags(my?.tags ?? []); setBody(my?.body ?? ''); setError(null); setThanks(null); setOpen(true)
  }
  const toggle = (t: ReviewTag) => setTags((cur) => cur.includes(t) ? cur.filter((x) => x !== t) : cur.length >= MAX_TAGS ? cur : [...cur, t])
  const submit = async () => {
    if (!rating) return setError('Elige de 1 a 5 estrellas.')
    setBusy(true); setError(null)
    try {
      const r = await saveReview({ place_id: place.id, itinerary_id: it.id, rating, tags, body }, [it])
      setOpen(false)
      setThanks(r.status === 'pending' ? 'Gracias. Tu comentario se revisará antes de publicarse.' : '¡Gracias! Pinazo lo tendrá en cuenta en tus próximos planes.')
    } catch (e) {
      setError(e instanceof ReviewError ? e.message : 'No se pudo guardar la reseña. Inténtalo de nuevo.')
    } finally { setBusy(false) }
  }

  if (!reviewsAvailable()) return null

  return (
    <div id={`valorar-${place.id}`} onClick={(e) => e.stopPropagation()} className="mt-3 scroll-mt-24 rounded-xl border-2 border-dashed border-amber-300/70 bg-amber-50/60 p-3">
      {!open && !my && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="text-sm font-bold">¿Qué tal fue {place.name}?</p>
          <Stars value={0} onChange={(n) => start(n)} label={`Valora ${place.name}`} />
        </div>
      )}

      {!open && my && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-sm font-bold">Tu valoración</span>
          <Stars value={my.rating} size="sm" label="Tu valoración" />
          {my.verified && <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700"><BadgeCheck className="h-3.5 w-3.5" aria-hidden />Visita verificada</span>}
          {my.status === 'pending' && <span className="text-xs font-semibold text-noche-600">Comentario en revisión</span>}
          {my.status === 'hidden' && <span className="text-xs font-semibold text-noche-600">Oculta por moderación</span>}
          {canEdit(my) && (
            <button onClick={() => start()} className="ml-auto inline-flex min-h-9 items-center gap-1 text-sm font-semibold underline-offset-2 hover:underline">
              <Pencil className="h-3.5 w-3.5" aria-hidden />Editar
            </button>
          )}
          {my.tags.length > 0 && <p className="w-full text-xs text-noche-600">{my.tags.map((t) => TAG_LABEL[t]).join(' · ')}</p>}
          {my.body && <p className="w-full text-sm italic text-noche-600">«{my.body}»</p>}
        </div>
      )}

      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-x-3">
              <Stars value={rating} onChange={setRating} label={`Valora ${place.name}`} />
              <span className="text-sm font-bold text-amber-800" aria-live="polite">{RATING_LABEL[rating]}</span>
            </div>
            <p className="mt-2 text-xs font-bold uppercase tracking-wide text-noche-600">¿Qué destacarías? <span className="font-semibold normal-case tracking-normal">(opcional, hasta {MAX_TAGS})</span></p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {REVIEW_TAGS.map((t) => {
                const on = tags.includes(t.id)
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(t.id)}
                    className={cn('min-h-9 rounded-full border-2 px-3 text-[13px] font-semibold transition active:scale-95',
                      on ? (t.good ? 'border-noche bg-noche text-white' : 'border-coral-700 bg-coral-700 text-white') : 'border-noche/15 bg-white hover:border-noche/40')}
                  >
                    {t.label}
                  </button>
                )
              })}
            </div>
            <label className="mt-3 block">
              <span className="text-xs font-bold uppercase tracking-wide text-noche-600">Comentario <span className="font-semibold normal-case tracking-normal">(opcional)</span></span>
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value.slice(0, MAX_BODY))}
                rows={2}
                maxLength={MAX_BODY}
                placeholder="Un consejo para quien vaya: mejor hora, qué pedir…"
                className="mt-1 w-full resize-none rounded-xl border-2 border-noche/15 bg-white px-3 py-2 text-[15px] outline-none focus:border-noche/50"
              />
              <span className="block text-right text-xs text-noche-600">{body.length}/{MAX_BODY}</span>
            </label>
            {error && <p className="mt-1 text-sm font-semibold text-coral-700" role="alert">{error}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={submit} disabled={busy || !rating}>{busy ? 'Guardando…' : my ? 'Guardar cambios' : 'Publicar valoración'}</Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancelar</Button>
            </div>
            <p className="mt-2 text-xs text-noche-600">Se publica la nota y las etiquetas de forma anónima. Puedes editarla durante 7 días.</p>
          </motion.div>
        )}
      </AnimatePresence>

      {thanks && !open && <p className="mt-2 text-sm font-semibold text-emerald-700" role="status">{thanks}</p>}
    </div>
  )
}

/** Tarjeta de Pinazo arriba del plan: «¿Qué tal fue tu plan?» con el progreso de paradas valoradas. */
export function PlanReviewPrompt({ it }: { it: Itinerary }) {
  useReviews()
  const ids = [...new Set(it.slots.map((s) => s.place_id))]
  if (!reviewsAvailable() || !ids.length) return null
  const done = ids.filter((id) => myReviewOf(id)).length
  const next = ids.find((id) => !myReviewOf(id))
  const all = done === ids.length
  const go = () => next && document.getElementById(`valorar-${next}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  return (
    <div className="flex gap-3 rounded-card bg-white p-3 shadow-soft">
      <PinazoAvatar className="h-10 w-10" />
      <div className="min-w-0 flex-1">
        <p className="font-extrabold">{all ? '¡Plan valorado, gracias!' : done ? '¡Vas genial! Te quedan unas pocas' : '¿Qué tal fue tu plan?'}</p>
        <p className="text-[14px] text-noche-600">
          {all ? 'Con tus valoraciones afino tus próximos planes y ayudas a otras personas a elegir.' : 'Valora cada parada en un toque: ayudas a otras personas y yo afino tus próximos planes.'}
        </p>
        <div className="mt-2 flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-noche/10" role="progressbar" aria-valuenow={done} aria-valuemax={ids.length} aria-label="Paradas valoradas">
            <motion.div className="h-full rounded-full bg-amber-400" initial={false} animate={{ width: `${(done / ids.length) * 100}%` }} />
          </div>
          <span className="shrink-0 text-xs font-bold">{done} de {ids.length}</span>
          {!all && <Button size="sm" variant="secondary" onClick={go}><Star className="h-4 w-4" aria-hidden />Valorar</Button>}
        </div>
      </div>
    </div>
  )
}
