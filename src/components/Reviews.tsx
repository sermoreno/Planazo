import { AnimatePresence, motion } from 'framer-motion'
import { BadgeCheck, Camera, ChevronDown, ImagePlus, Route, Sparkles, Trophy, X, Compass, Crown, Flag, Flame, GlassWater, Heart, Home, Landmark, Map as MapIcon, MessageSquareText, Pencil, PenLine, Star, ThumbsUp, TrainFront, TreePine, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PinazoAvatar } from './PinazoChat'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { useUser } from '@/lib/auth'
import { diffProgress, LEVELS, POINTS, type BadgeIcon, type LevelIcon, type Progress } from '@/lib/gamification'
import {
  addReviewPhoto, basicSummary, canEdit, canReview, currentProgress, getAiSummary, getMonthlyTop, myPhotosOf, myPlanReviewOf, PLAN_BODY_MAX, photoUrls,
  removeReviewPhoto, savePlanReview, zoneRatingOf, type MyPhoto, type TopEntry, formatRating, getPlaceReviews, loadMine, loadRatings, MAX_BODY, MAX_TAGS, myReviewOf, RATING_LABEL, ratingOf, REPORT_REASONS,
  reportReview, REVIEW_TAGS, ReviewError, reviewsAvailable, saveReview, TAG_LABEL, useProgress, useReviews, voteHelpful, type PublicReview, type ReportReason, type ReviewTag,
} from '@/lib/reviews'
import { isAdmin } from '@/lib/auth'
import { escapadaOf } from '@/lib/escapadas'
import { getPlace } from '@/lib/places'
import { townOf } from '@/lib/planner'
import { zoneOf, type Zone } from '@/lib/zones'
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
  const [reward, setReward] = useState<ReturnType<typeof diffProgress> | null>(null)

  const start = (n?: number) => {
    setRating(n ?? my?.rating ?? 0); setTags(my?.tags ?? []); setBody(my?.body ?? ''); setError(null); setThanks(null); setReward(null); setOpen(true)
  }
  const toggle = (t: ReviewTag) => setTags((cur) => cur.includes(t) ? cur.filter((x) => x !== t) : cur.length >= MAX_TAGS ? cur : [...cur, t])
  const submit = async () => {
    if (!rating) return setError('Elige de 1 a 5 estrellas.')
    setBusy(true); setError(null)
    try {
      const before = currentProgress()
      const r = await saveReview({ place_id: place.id, itinerary_id: it.id, rating, tags, body }, [it])
      const d = diffProgress(before, currentProgress())
      setOpen(false)
      setThanks(r.status === 'pending' ? 'Gracias. Tu comentario se revisará antes de publicarse.' : '¡Gracias! Pinazo lo tendrá en cuenta en tus próximos planes.')
      setReward(d.gained > 0 || d.newBadges.length || d.levelUp ? d : null)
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
          <MyReviewPhotos placeId={place.id} />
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
            <p className="mt-2 text-xs text-noche-600">Se publica sin tu nombre: solo se ve tu nivel. Puedes editarla durante 7 días. Sumas puntos por valorar, sea buena o mala la nota.</p>
          </motion.div>
        )}
      </AnimatePresence>

      {thanks && !open && <p className="mt-2 text-sm font-semibold text-emerald-700" role="status">{thanks}</p>}
      {reward && !open && (
        <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="mt-2 flex flex-wrap items-center gap-1.5" role="status">
          {reward.gained > 0 && <span className="rounded-full bg-amber-400 px-2.5 py-1 text-xs font-extrabold text-noche">+{reward.gained} puntos</span>}
          {reward.newBadges.map((b) => <span key={b.id} className="inline-flex items-center gap-1 rounded-full bg-noche px-2.5 py-1 text-xs font-bold text-white"><BadgeGlyph icon={b.icon} className="h-3.5 w-3.5" />Insignia nueva: {b.name}</span>)}
          {reward.levelUp && <span className="inline-flex items-center gap-1 rounded-full bg-coral px-2.5 py-1 text-xs font-extrabold text-noche"><LevelGlyph icon={reward.levelUp.icon} className="h-3.5 w-3.5" />¡Subes a {reward.levelUp.name}!</span>}
          <Link to="/cuenta#progreso" className="text-xs font-semibold underline underline-offset-2">Ver mi progreso</Link>
        </motion.div>
      )}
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
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="font-extrabold">{all ? '¡Plan valorado, gracias!' : done ? '¡Vas genial! Te quedan unas pocas' : '¿Qué tal fue tu plan?'}</p>
          <LevelChip />
        </div>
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
        <PlanOverallReview it={it} />
      </div>
    </div>
  )
}

// ---------- Fase 2: iconos, nivel, progreso, opiniones públicas y aviso del finde ----------
const LEVEL_ICONS: Record<LevelIcon, LucideIcon> = { compass: Compass, map: MapIcon, flag: Flag, crown: Crown }
const BADGE_ICONS: Record<BadgeIcon, LucideIcon> = { star: Star, pen: PenLine, glass: GlassWater, museum: Landmark, tree: TreePine, train: TrainFront, home: Home, heart: Heart, flame: Flame, route: Route, camera: Camera }
export function LevelGlyph({ icon, className }: { icon: LevelIcon; className?: string }) { const I = LEVEL_ICONS[icon]; return <I className={className} aria-hidden /> }
export function BadgeGlyph({ icon, className }: { icon: BadgeIcon; className?: string }) { const I = BADGE_ICONS[icon]; return <I className={className} aria-hidden /> }

/** Nivel y puntos en pequeño: «Planazero · 60 pts». */
export function LevelChip({ className }: { className?: string }) {
  const p = useProgress()
  if (!reviewsAvailable()) return null
  return (
    <Link to="/cuenta#progreso" className={cn('inline-flex items-center gap-1 rounded-full bg-noche px-2.5 py-1 text-xs font-bold text-white', className)} title="Tu nivel en Planazo">
      <LevelGlyph icon={p.level.level.icon} className="h-3.5 w-3.5 text-amber-300" />{p.level.level.name} · {p.points} pts
    </Link>
  )
}

/** Pinazo con el accesorio de tu nivel. */
function PinazoLevel({ p }: { p: Progress }) {
  return (
    <span className="relative shrink-0">
      <PinazoAvatar className="h-16 w-16" />
      <span className="absolute -bottom-1 -right-1 grid h-7 w-7 place-items-center rounded-full bg-amber-400 text-noche ring-2 ring-white" title={p.level.level.perk}>
        <LevelGlyph icon={p.level.level.icon} className="h-4 w-4" />
      </span>
    </span>
  )
}

/** Tarjeta de progreso (Mi cuenta): nivel, puntos, racha de findes e insignias. */
export function ProgressCard() {
  const p = useProgress()
  if (!reviewsAvailable()) return null
  const { level, next, toNext, pct } = p.level
  return (
    <section id="progreso" className="mt-4 scroll-mt-24 rounded-card bg-white p-4 shadow-soft sm:p-5" aria-labelledby="progreso-t">
      <div className="flex items-center gap-4">
        <PinazoLevel p={p} />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-wide text-coral-700">Tu nivel</p>
          <h2 id="progreso-t" className="text-xl font-extrabold leading-tight">{level.name}</h2>
          <p className="text-sm text-noche-600"><b className="text-noche">{p.points} puntos</b>{next ? ` · te faltan ${toNext} para ${next.name}` : ' · nivel máximo'}</p>
        </div>
      </div>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-noche/10" role="progressbar" aria-valuenow={pct} aria-valuemax={100} aria-label="Progreso hasta el siguiente nivel">
        <motion.div className="h-full rounded-full bg-amber-400" initial={{ width: 0 }} animate={{ width: `${pct}%` }} />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <Stat value={p.reviews + p.plans} label={p.plans ? 'reseñas y planes' : p.reviews === 1 ? 'reseña' : 'reseñas'} />
        <Stat value={p.helpful} label="votos útiles" />
        <Stat value={p.streak} label={p.streak === 1 ? 'finde seguido' : 'findes seguidos'} icon={<Flame className={cn('h-4 w-4', p.streak ? 'text-coral' : 'text-noche/30')} aria-hidden />} />
      </div>

      <h3 className="mt-5 text-sm font-extrabold">Insignias <span className="font-semibold text-noche-600">({p.badges.filter((b) => b.earned).length} de {p.badges.length})</span></h3>
      <ul className="mt-2 grid grid-cols-3 gap-2">
        {p.badges.map((b) => (
          <li key={b.id} className={cn('flex flex-col items-center rounded-xl p-2 text-center', b.earned ? 'bg-amber-50' : 'bg-noche/[0.03]')} title={b.desc}>
            <span className={cn('grid h-10 w-10 place-items-center rounded-full', b.earned ? 'bg-amber-400 text-noche' : 'bg-noche/10 text-noche/35')}><BadgeGlyph icon={b.icon} className="h-5 w-5" /></span>
            <span className={cn('mt-1 text-[12px] font-bold leading-tight', !b.earned && 'text-noche-600')}>{b.name}</span>
            <span className="text-[11px] text-noche-600">{b.earned ? '¡Conseguida!' : `${b.have}/${b.goal}`}</span>
          </li>
        ))}
      </ul>

      <details className="mt-4 text-sm text-noche-600">
        <summary className="cursor-pointer font-semibold text-noche">Cómo se ganan puntos</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>{POINTS.review} por cada sitio que valoras y {POINTS.comment} más si dejas un consejo.</li>
          <li>{POINTS.verified} más si la visita está verificada (el sitio estaba en un plan tuyo ya pasado).</li>
          <li>{POINTS.helpful} cada vez que alguien marca tu reseña como útil.</li>
          <li>{POINTS.plan} por valorar un plan completo y {POINTS.photo} por cada foto aprobada.</li>
          <li>Da igual que la nota sea buena o mala: premiamos que ayudes, no lo que opines.</li>
        </ul>
        <p className="mt-2">Niveles: {LEVELS.map((l) => `${l.name} (${l.min})`).join(' · ')}.</p>
      </details>
    </section>
  )
}
function Stat({ value, label, icon }: { value: number; label: string; icon?: React.ReactNode }) {
  return <div className="rounded-xl bg-noche/[0.03] p-2"><p className="flex items-center justify-center gap-1 text-lg font-extrabold">{icon}{value}</p><p className="text-[11px] font-semibold text-noche-600">{label}</p></div>
}

const ago = (d: string) => {
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 864e5)
  return days < 1 ? 'hoy' : days === 1 ? 'ayer' : days < 30 ? `hace ${days} días` : new Date(d).toLocaleDateString('es-ES', { month: 'short', year: 'numeric' })
}

/** Opiniones públicas de un sitio (sin autor), con «útil» y «denunciar». */
export function PlaceReviews({ placeId }: { placeId: string }) {
  useReviews()
  const user = useUser()
  const r = ratingOf(placeId)
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<PublicReview[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [reporting, setReporting] = useState<string | null>(null)
  const version = r ? `${r.n}-${r.avg}` : ''

  useEffect(() => {
    if (!open) return
    let live = true
    getPlaceReviews(placeId).then((l) => live && setList(l)).catch((e) => live && setError(e instanceof ReviewError ? e.message : 'No se pudieron cargar las opiniones.'))
    return () => { live = false }
  }, [open, placeId, version])

  if (!r || !reviewsAvailable()) return null
  const patch = (id: string, f: (x: PublicReview) => PublicReview) => setList((l) => l?.map((x) => (x.id === id ? f(x) : x)) ?? l)
  const vote = async (x: PublicReview) => {
    setNote(null)
    if (!user) return setNote('Entra en tu cuenta para votar.')
    patch(x.id, (y) => ({ ...y, voted: !y.voted, helpful: y.helpful + (y.voted ? -1 : 1) }))
    try { await voteHelpful(x.id, !x.voted) } catch (e) { patch(x.id, () => x); setNote(e instanceof ReviewError ? e.message : 'No se pudo votar.') }
  }
  const report = async (x: PublicReview, reason: ReportReason) => {
    setReporting(null); setNote(null)
    try { await reportReview(x.id, reason); patch(x.id, (y) => ({ ...y, reported: true })); setNote('Gracias. La revisaremos.') } catch (e) { setNote(e instanceof ReviewError ? e.message : 'No se pudo enviar.') }
  }
  const withText = list?.filter((x) => x.body || x.tags.length || x.photos?.length) ?? []

  return (
    <div className="mt-2" onClick={(e) => e.stopPropagation()}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold text-noche underline-offset-2 hover:underline">
        <MessageSquareText className="h-4 w-4" aria-hidden />Opiniones ({r.n})<ChevronDown className={cn('h-4 w-4 transition', open && 'rotate-180')} aria-hidden />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <ReviewSummary placeId={placeId} />
            {error && <p className="mt-1 text-sm text-coral-700">{error}</p>}
            {!list && !error && <p className="mt-1 text-sm text-noche-600">Cargando…</p>}
            {list && !withText.length && <p className="mt-1 text-sm text-noche-600">{r.n} {r.n === 1 ? 'persona lo ha valorado' : 'personas lo han valorado'}, sin comentarios todavía.</p>}
            <ul className="mt-1 space-y-2">
              {withText.map((x) => (
                <li key={x.id} className="rounded-xl bg-noche/[0.03] p-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <Stars value={x.rating} size="sm" label="Valoración" />
                    <span className="font-bold">{x.mine ? 'Tú' : x.level}</span>
                    {x.verified && <span className="inline-flex items-center gap-0.5 font-semibold text-emerald-700"><BadgeCheck className="h-3.5 w-3.5" aria-hidden />Visita verificada</span>}
                    <span className="text-noche-600">{ago(x.created_at)}</span>
                  </div>
                  {x.tags.length > 0 && <p className="mt-1 text-xs text-noche-600">{x.tags.map((t) => TAG_LABEL[t]).join(' · ')}</p>}
                  {x.body && <p className="mt-1 text-[14px] leading-snug">{x.body}</p>}
                  {!!x.photos?.length && <PhotoStrip paths={x.photos} />}
                  {!x.mine && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs font-semibold">
                      <button onClick={() => vote(x)} aria-pressed={x.voted} className={cn('inline-flex min-h-8 items-center gap-1 rounded-full px-2.5', x.voted ? 'bg-noche text-white' : 'bg-white ring-1 ring-noche/15')}>
                        <ThumbsUp className="h-3.5 w-3.5" aria-hidden />Útil{x.helpful ? ` (${x.helpful})` : ''}
                      </button>
                      {x.reported ? <span className="text-noche-600">Denunciada</span> : reporting === x.id ? (
                        <span className="flex flex-wrap gap-1.5">
                          {REPORT_REASONS.map((rr) => <button key={rr.id} onClick={() => report(x, rr.id)} className="min-h-8 rounded-full bg-white px-2.5 ring-1 ring-coral-700/40 text-coral-700">{rr.label}</button>)}
                          <button onClick={() => setReporting(null)} className="min-h-8 px-1 text-noche-600">Cancelar</button>
                        </span>
                      ) : (
                        <button onClick={() => { if (!user) return setNote('Entra en tu cuenta para denunciar.'); setReporting(x.id) }} className="min-h-8 text-noche-600 underline-offset-2 hover:underline">Denunciar</button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {note && <p className="mt-1 text-sm font-semibold text-noche" role="status">{note}</p>}
            <p className="mt-2 text-[11px] leading-snug text-noche-600">Opiniones de personas de Planazo, sin su nombre. «Visita verificada»: el sitio estaba en un plan suyo con fecha pasada. Con 3 denuncias una opinión deja de mostrarse hasta que la revisamos.</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10)

/** Aviso de Pinazo «¿Qué tal el finde?»: planes de los últimos 10 días con paradas sin valorar. */
export function WeekendPrompt({ plans }: { plans: Itinerary[] }) {
  useReviews()
  if (!reviewsAvailable()) return null
  const limit = daysAgo(10)
  const pending = plans
    .filter((p) => canReview(p) && (p.plan_date ?? '') >= limit)
    .map((p) => ({ p, left: [...new Set(p.slots.map((s) => s.place_id))].filter((id) => !myReviewOf(id) && getPlace(id)) }))
    .filter((x) => x.left.length)
  if (!pending.length) return null
  const { p, left } = pending[0]
  const total = pending.reduce((a, x) => a + x.left.length, 0)
  return (
    <Link to={`/plan/${p.id}`} className="mt-5 flex items-center gap-3 rounded-card bg-noche p-4 text-white shadow-soft transition hover:bg-noche-600">
      <PinazoAvatar className="h-12 w-12 ring-amber-300" />
      <span className="min-w-0 flex-1">
        <span className="block text-lg font-extrabold">¿Qué tal el finde?</span>
        <span className="block text-[14px] text-white/85">
          Te {left.length === 1 ? 'queda 1 parada' : `quedan ${left.length} paradas`} por valorar en «{p.title}»{total > left.length ? ` y ${total - left.length} en otros planes` : ''}. Hasta +{left.length * (POINTS.review + POINTS.verified)} puntos.
        </span>
      </span>
      <Star className="h-6 w-6 shrink-0 fill-amber-300 text-amber-300" aria-hidden />
    </Link>
  )
}

// ---------- Fase 3 ----------
/** Zona de un plan para agrupar sus valoraciones: la escapada, o la zona de Madrid donde caen más paradas. */
function planZone(it: Pick<Itinerary, 'slots'>): string {
  const trip = escapadaOf(townOf(it.slots))
  if (trip) return trip.id
  const ids = it.slots.map((s) => getPlace(s.place_id)).filter((p): p is Place => !!p).map((p) => zoneOf(p)?.id).filter((z): z is string => !!z)
  const top = ids.sort((a, b) => ids.filter((x) => x === b).length - ids.filter((x) => x === a).length)[0]
  return top ?? 'madrid'
}

function YesNo({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-semibold" aria-hidden>{label}</span>
      {([[true, 'Sí'], [false, 'No']] as const).map(([v, l]) => (
        <button key={l} type="button" aria-pressed={value === v} onClick={() => onChange(value === v ? null : v)}
          className={cn('min-h-9 rounded-full border-2 px-3 text-[13px] font-semibold', value === v ? 'border-noche bg-noche text-white' : 'border-noche/15 bg-white hover:border-noche/40')}>{l}</button>
      ))}
    </div>
  )
}

/** «¿Y el plan en conjunto?»: nota, si encajó en presupuesto y tiempo, y un comentario corto. */
function PlanOverallReview({ it }: { it: Itinerary }) {
  useReviews()
  const my = myPlanReviewOf(it.id)
  const [open, setOpen] = useState(false)
  const [rating, setRating] = useState(0)
  const [budget, setBudget] = useState<boolean | null>(null)
  const [time, setTime] = useState<boolean | null>(null)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const start = (n?: number) => { setRating(n ?? my?.rating ?? 0); setBudget(my?.fit_budget ?? null); setTime(my?.fit_time ?? null); setBody(my?.body ?? ''); setMsg(null); setOpen(true) }
  const submit = async () => {
    if (!rating) return setMsg('Elige de 1 a 5 estrellas.')
    setBusy(true); setMsg(null)
    try {
      const before = currentProgress()
      await savePlanReview({ itinerary_id: it.id, zone: planZone(it), rating, fit_budget: budget, fit_time: time, body })
      const d = diffProgress(before, currentProgress())
      setOpen(false)
      setMsg(`¡Gracias! ${d.gained > 0 ? `+${d.gained} puntos. ` : ''}${d.newBadges.length ? `Insignia nueva: ${d.newBadges.map((b) => b.name).join(', ')}. ` : ''}${d.levelUp ? `¡Subes a ${d.levelUp.name}!` : ''}`.trim())
    } catch (e) { setMsg(e instanceof ReviewError ? e.message : 'No se pudo guardar.') } finally { setBusy(false) }
  }
  return (
    <div className="mt-3 border-t border-noche/10 pt-3" onClick={(e) => e.stopPropagation()}>
      {!open && !my && (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="text-sm font-bold">¿Y el plan en conjunto?</p>
          <Stars value={0} onChange={(n) => start(n)} label="Valora el plan completo" />
        </div>
      )}
      {!open && my && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="font-bold">Tu nota del plan</span>
          <Stars value={my.rating} size="sm" label="Tu nota del plan" />
          {my.fit_budget != null && <span className="text-noche-600">Presupuesto: {my.fit_budget ? 'encajó' : 'no encajó'}</span>}
          {my.fit_time != null && <span className="text-noche-600">Tiempo: {my.fit_time ? 'encajó' : 'no encajó'}</span>}
          <button onClick={() => start()} className="ml-auto inline-flex min-h-9 items-center gap-1 font-semibold underline-offset-2 hover:underline"><Pencil className="h-3.5 w-3.5" aria-hidden />Editar</button>
        </div>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="space-y-2 overflow-hidden">
            <div className="flex flex-wrap items-center gap-x-3">
              <Stars value={rating} onChange={setRating} label="Valora el plan completo" />
              <span className="text-sm font-bold text-amber-800">{RATING_LABEL[rating]}</span>
            </div>
            <YesNo label="¿Encajó en tu presupuesto?" value={budget} onChange={setBudget} />
            <YesNo label="¿Encajó en tu tiempo?" value={time} onChange={setTime} />
            <textarea value={body} onChange={(e) => setBody(e.target.value.slice(0, PLAN_BODY_MAX))} rows={2} maxLength={PLAN_BODY_MAX}
              placeholder="¿Algo que cambiarías del plan? (opcional)" className="w-full resize-none rounded-xl border-2 border-noche/15 bg-white px-3 py-2 text-[15px] outline-none focus:border-noche/50" />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={submit} disabled={busy || !rating}>{busy ? 'Guardando…' : my ? 'Guardar cambios' : 'Valorar el plan'}</Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>Cancelar</Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {msg && <p className="mt-1 text-sm font-semibold text-emerald-700" role="status">{msg}</p>}
    </div>
  )
}

/** Mis fotos de una reseña: miniaturas, estado y «Añadir foto» (hasta 3). */
function MyReviewPhotos({ placeId }: { placeId: string }) {
  useReviews()
  const photos = myPhotosOf(placeId)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const key = photos.map((p) => p.path.slice(-60)).join('|')
  useEffect(() => { let live = true; photoUrls(photos.map((p) => p.path)).then((u) => live && setUrls(u)); return () => { live = false } }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const pick = async (f: File | undefined) => {
    if (!f) return
    setBusy(true); setError(null)
    try { await addReviewPhoto(placeId, f) } catch (e) { setError(e instanceof ReviewError ? e.message : 'No se pudo subir la foto.') } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  const remove = async (p: MyPhoto) => { try { await removeReviewPhoto(p) } catch (e) { setError(e instanceof ReviewError ? e.message : 'No se pudo borrar.') } }
  return (
    <div className="w-full">
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {photos.map((p) => (
          <span key={p.id} className="relative">
            {urls[p.path] ? <img src={urls[p.path]} alt="Tu foto" className={cn('h-16 w-16 rounded-lg object-cover', p.status !== 'published' && 'opacity-60')} /> : <span className="block h-16 w-16 rounded-lg bg-noche/10" />}
            {p.status === 'pending' && <span className="absolute inset-x-0 bottom-0 rounded-b-lg bg-noche/80 px-1 text-center text-[10px] font-bold text-white">En revisión</span>}
            {p.status === 'hidden' && <span className="absolute inset-x-0 bottom-0 rounded-b-lg bg-coral-700 px-1 text-center text-[10px] font-bold text-white">Rechazada</span>}
            <button onClick={() => remove(p)} aria-label="Borrar foto" className="absolute -right-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-white shadow ring-1 ring-noche/15"><X className="h-3.5 w-3.5" aria-hidden /></button>
          </span>
        ))}
        {photos.length < 3 && (
          <button onClick={() => input.current?.click()} disabled={busy} className="inline-flex h-16 items-center gap-1.5 rounded-lg border-2 border-dashed border-noche/25 bg-white px-3 text-sm font-semibold hover:border-noche/50 disabled:opacity-60">
            <ImagePlus className="h-4 w-4" aria-hidden />{busy ? 'Subiendo…' : 'Añadir foto'}{!photos.length && <span className="font-normal text-noche-600"> (+{POINTS.photo} pts)</span>}
          </button>
        )}
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      {error && <p className="mt-1 text-xs font-semibold text-coral-700" role="alert">{error}</p>}
      {photos.some((p) => p.status === 'pending') && <p className="mt-1 text-[11px] text-noche-600">Las fotos se publican cuando las revisamos (sin caras reconocibles ni datos personales, por favor).</p>}
    </div>
  )
}

/** Miniaturas de fotos aprobadas; al tocar una se ve en grande. */
function PhotoStrip({ paths }: { paths: string[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [big, setBig] = useState<string | null>(null)
  const key = paths.map((p) => p.slice(-60)).join('|')
  useEffect(() => { let live = true; photoUrls(paths).then((u) => live && setUrls(u)); return () => { live = false } }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="mt-1.5 flex gap-1.5">
        {paths.map((p) => urls[p] && (
          <button key={p.slice(-60)} onClick={() => setBig(urls[p])} className="overflow-hidden rounded-lg"><img src={urls[p]} alt="Foto de la reseña" loading="lazy" className="h-16 w-16 object-cover" /></button>
        ))}
      </div>
      {big && (
        <div role="dialog" aria-label="Foto" className="fixed inset-0 z-[2000] grid place-items-center bg-black/80 p-4" onClick={() => setBig(null)}>
          <img src={big} alt="Foto de la reseña" className="max-h-[85vh] max-w-full rounded-xl" />
          <button aria-label="Cerrar" className="absolute right-4 top-4 grid h-10 w-10 place-items-center rounded-full bg-white/90"><X className="h-5 w-5" aria-hidden /></button>
        </div>
      )}
    </>
  )
}

/** «Resumen de Pinazo»: con IA para Premium (y admins); para el resto, el resumen por etiquetas y una invitación. */
function ReviewSummary({ placeId }: { placeId: string }) {
  const user = useUser()
  const premium = !!user && (user.plan_tier === 'premium' || isAdmin(user))
  const [ai, setAi] = useState<{ text: string; basedOn: number } | null | undefined>(premium ? undefined : null)
  useEffect(() => { if (!premium) return; let live = true; getAiSummary(placeId).then((r) => live && setAi(r)); return () => { live = false } }, [placeId, premium])
  const basic = basicSummary(placeId)
  if (!ai && !basic && !(!premium && (ratingOf(placeId)?.n ?? 0) >= 3)) return null
  return (
    <div className="mt-1 flex gap-2 rounded-xl bg-amber-50 p-3">
      <PinazoAvatar className="h-8 w-8" />
      <div className="min-w-0 text-[14px]">
        <p className="flex items-center gap-1 text-xs font-extrabold uppercase tracking-wide text-amber-800"><Sparkles className="h-3.5 w-3.5" aria-hidden />Resumen de Pinazo{ai && <span className="font-semibold normal-case tracking-normal text-noche-600"> · IA, {ai.basedOn} opiniones</span>}</p>
        {ai === undefined ? <p className="text-noche-600">Leyendo las opiniones…</p> : <p className="leading-snug">{ai?.text ?? basic}</p>}
        {!premium && <p className="mt-1 text-xs text-noche-600">Con <Link to="/precios" className="font-semibold underline underline-offset-2">Premium</Link>, Pinazo te resume con IA qué dicen las opiniones.</p>}
      </div>
    </div>
  )
}

/** Nota de una zona en Explorar: valoración de planes (escapadas) o media de sus sitios (Madrid). */
export function ZoneRatingLine({ zone }: { zone: Zone }) {
  useReviews()
  const z = zoneRatingOf(zone.id)
  const rs = zone.places.map((p) => ratingOf(p.id)).filter((r): r is NonNullable<typeof r> => !!r)
  const n = rs.reduce((a, r) => a + r.n, 0)
  const avg = n ? rs.reduce((a, r) => a + r.avg * r.n, 0) / n : 0
  if (!z && !n) return null
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] font-semibold text-white/95">
      {z && <span className="inline-flex items-center gap-1"><Route className="h-3.5 w-3.5" aria-hidden /><Star className="h-3.5 w-3.5 fill-amber-300 text-amber-300" aria-hidden />{formatRating(z.avg)} en {z.n} {z.n === 1 ? 'plan' : 'planes'}{z.fit_budget_pct != null && <span className="font-normal text-white/80"> · {z.fit_budget_pct}% dentro de presupuesto</span>}</span>}
      {n > 0 && <span className="inline-flex items-center gap-1"><Star className="h-3.5 w-3.5 fill-amber-300 text-amber-300" aria-hidden />{formatRating(avg)} de media en {n} {n === 1 ? 'reseña' : 'reseñas'} de sus sitios</span>}
    </p>
  )
}

/** «Lo mejor del mes» en una zona: hasta 3 sitios mejor valorados en los últimos 30 días. */
export function MonthTop({ zone, onPick }: { zone: Zone; onPick: (p: Place) => void }) {
  useReviews()
  const [top, setTop] = useState<TopEntry[] | null>(null)
  useEffect(() => { let live = true; getMonthlyTop().then((t) => live && setTop(t)); return () => { live = false } }, [])
  const ids = new Set(zone.places.map((p) => p.id))
  const best = (top ?? []).filter((t) => ids.has(t.place_id)).slice(0, 3)
  if (!best.length) return null
  return (
    <div className="mb-3 rounded-card bg-white p-3 shadow-soft">
      <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-coral-700"><Trophy className="h-4 w-4" aria-hidden />Lo mejor del mes en {zone.name}</p>
      <ol className="mt-1.5 space-y-1">
        {best.map((t, i) => {
          const p = getPlace(t.place_id)
          return p && (
            <li key={t.place_id}>
              <button onClick={() => onPick(p)} className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left hover:bg-noche/5">
                <span className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-extrabold', i === 0 ? 'bg-amber-400 text-noche' : 'bg-noche/10')}>{i + 1}</span>
                <span className="min-w-0 flex-1 truncate font-bold">{p.name}</span>
                <span className="shrink-0 text-sm font-semibold"><Star className="inline h-3.5 w-3.5 -translate-y-px fill-amber-400 text-amber-400" aria-hidden /> {formatRating(t.avg)} <span className="font-normal text-noche-600">({t.n})</span></span>
              </button>
            </li>
          )
        })}
      </ol>
      <p className="mt-1 text-[11px] text-noche-600">Según las reseñas de los últimos 30 días.</p>
    </div>
  )
}
