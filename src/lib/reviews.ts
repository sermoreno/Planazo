/**
 * Reseñas de sitios (Fase 1).
 * Con Supabase: cada persona escribe las suyas en `reviews` (RLS) y todos leen las medias de `place_ratings`.
 * En modo demo: todo se guarda en este navegador, con la misma fórmula de media.
 * Las medias se cargan una vez por visita y se consultan de forma síncrona (el planificador las usa al puntuar).
 */
import { useEffect, useSyncExternalStore } from 'react'
import { currentUser, useUser } from './auth'
import { supabase } from './supabase'
import { progressOf } from './gamification'
import type { Itinerary, Place, Preferences } from './types'

export type ReviewTag = 'vistas' | 'ambiente' | 'ninos' | 'tranquilo' | 'calidad-precio' | 'repetiria' | 'colas' | 'caro' | 'ruido'
/** Los mismos valores que admite la base de datos (0006_reviews.sql). */
export const REVIEW_TAGS: { id: ReviewTag; label: string; good: boolean }[] = [
  { id: 'vistas', label: 'Buenas vistas', good: true },
  { id: 'ambiente', label: 'Buen ambiente', good: true },
  { id: 'ninos', label: 'Ideal con niños', good: true },
  { id: 'tranquilo', label: 'Tranquilo', good: true },
  { id: 'calidad-precio', label: 'Buena calidad-precio', good: true },
  { id: 'repetiria', label: 'Repetiría', good: true },
  { id: 'colas', label: 'Colas largas', good: false },
  { id: 'caro', label: 'Caro para lo que es', good: false },
  { id: 'ruido', label: 'Mucho ruido', good: false },
]
export const TAG_LABEL = Object.fromEntries(REVIEW_TAGS.map((t) => [t.id, t.label])) as Record<ReviewTag, string>
export const RATING_LABEL = ['', 'Muy flojo', 'Flojo', 'Normal', 'Muy bien', '¡Un planazo!']
export const MAX_TAGS = 5
export const MAX_BODY = 500

export interface PlaceRating { n: number; avg: number; bayes: number; verified_n: number; tags: Partial<Record<ReviewTag, number>> }
export interface MyReview {
  place_id: string
  itinerary_id: string | null
  rating: number
  tags: ReviewTag[]
  body: string
  verified: boolean
  status: 'published' | 'pending' | 'hidden'
  created_at: string
}
export interface ReviewInput { place_id: string; itinerary_id: string | null; rating: number; tags: ReviewTag[]; body: string }

// Media bayesiana: 5 votos "previos" de 3,8 (igual que en la base de datos).
const PRIOR_N = 5, PRIOR = 3.8
export const EDIT_DAYS = 7

// ---------- estado compartido ----------
let ratings = new Map<string, PlaceRating>()
let mine = new Map<string, MyReview>()
let mineFor: string | null = null
/** Votos «útil» que han recibido mis reseñas (Fase 2). */
let helpfulReceived = 0
let ratingsLoaded = false
/** false si la base de datos todavía no tiene la migración 0006. */
let available = true
let version = 0
const listeners = new Set<() => void>()
const emit = () => { version++; listeners.forEach((l) => l()) }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }

/** Media pública de un sitio (o undefined si nadie lo ha valorado). */
export const ratingOf = (placeId: string) => ratings.get(placeId)
/** Mi reseña de un sitio. */
export const myReviewOf = (placeId: string) => mine.get(placeId)
/** Sitios que he valorado con 1 o 2 estrellas: no se me vuelven a proponer. */
export const dislikedPlaceIds = () => [...mine.values()].filter((r) => r.rating <= 2).map((r) => r.place_id)
export const reviewsAvailable = () => available
/** Todas mis reseñas (también las pendientes u ocultas). */
export const myReviews = () => [...mine.values()]

// ---------- modo demo (localStorage) ----------
const DEMO_KEY = 'pz_reviews'
type DemoAll = Record<string, MyReview[]>
const readDemo = (): DemoAll => { try { return JSON.parse(localStorage.getItem(DEMO_KEY) ?? '{}') as DemoAll } catch { return {} } }
const writeDemo = (v: DemoAll) => { try { localStorage.setItem(DEMO_KEY, JSON.stringify(v)) } catch { /* modo privado */ } }

const VOTES_KEY = 'pz_review_votes'
type DemoVotes = Record<string, string[]> // id de reseña (usuario|sitio) → quienes votaron «útil»
const readVotes = (): DemoVotes => { try { return JSON.parse(localStorage.getItem(VOTES_KEY) ?? '{}') as DemoVotes } catch { return {} } }
const writeVotes = (v: DemoVotes) => { try { localStorage.setItem(VOTES_KEY, JSON.stringify(v)) } catch { /* modo privado */ } }
const demoId = (userId: string, placeId: string) => `${userId}|${placeId}`
const demoHelpful = (userId: string) => {
  const votes = readVotes()
  return (readDemo()[userId] ?? []).filter((r) => r.status === 'published').reduce((a, r) => a + (votes[demoId(userId, r.place_id)]?.length ?? 0), 0)
}

function aggregate(list: MyReview[]): Map<string, PlaceRating> {
  const by = new Map<string, MyReview[]>()
  for (const r of list) if (r.status === 'published') by.set(r.place_id, [...(by.get(r.place_id) ?? []), r])
  const out = new Map<string, PlaceRating>()
  for (const [id, rs] of by) {
    const sum = rs.reduce((a, r) => a + r.rating, 0)
    const tags: PlaceRating['tags'] = {}
    rs.forEach((r) => r.tags.forEach((t) => { tags[t] = (tags[t] ?? 0) + 1 }))
    out.set(id, { n: rs.length, avg: round2(sum / rs.length), bayes: round2((PRIOR_N * PRIOR + sum) / (PRIOR_N + rs.length)), verified_n: rs.filter((r) => r.verified).length, tags })
  }
  return out
}
const round2 = (n: number) => Math.round(n * 100) / 100

/** Fecha de hoy en Madrid (AAAA-MM-DD). */
export const todayMadrid = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date())

// ---------- carga ----------
const missingTable = (e: { code?: string; message?: string } | null) => !!e && (/PGRST205|42P01/.test(e.code ?? '') || /place_ratings|reviews/.test(e.message ?? '') && /does not exist|schema cache/.test(e.message ?? ''))

export async function loadRatings(force = false) {
  if (ratingsLoaded && !force) return
  ratingsLoaded = true
  if (!supabase) { ratings = aggregate(Object.values(readDemo()).flat()); return emit() }
  const { data, error } = await supabase.from('place_ratings').select('place_id,n,avg,bayes,verified_n,tag_counts').limit(5000)
  if (error) { if (missingTable(error)) available = false; console.warn('[Planazo] Sin medias de reseñas', error.message); return emit() }
  ratings = new Map((data ?? []).map((r) => [r.place_id as string, { n: r.n, avg: Number(r.avg), bayes: Number(r.bayes), verified_n: r.verified_n, tags: r.tag_counts ?? {} }]))
  emit()
}

export async function loadMine(force = false) {
  const me = currentUser()
  const key = me?.id ?? null
  if (key === mineFor && !force) return
  mineFor = key
  if (!me) { mine = new Map(); return emit() }
  if (!supabase) { mine = new Map((readDemo()[me.id] ?? []).map((r) => [r.place_id, r])); helpfulReceived = demoHelpful(me.id); return emit() }
  const [{ data, error }, prog] = await Promise.all([
    supabase.from('reviews').select('place_id,itinerary_id,rating,tags,body,verified,status,created_at').eq('user_id', me.id).limit(2000),
    supabase.rpc('get_my_progress'),
  ])
  if (error) { if (missingTable(error)) available = false; return emit() }
  mine = new Map((data ?? []).map((r) => [r.place_id as string, { ...r, body: r.body ?? '' } as MyReview]))
  helpfulReceived = prog.error ? 0 : Number((prog.data as { helpful_received?: number } | null)?.helpful_received ?? 0) // sin la 0007, 0
  emit()
}

/** Mi progreso (puntos, nivel, insignias, racha). Se recalcula al cambiar mis reseñas. */
export function useProgress() {
  useReviews()
  return progressOf(myReviews(), helpfulReceived)
}
export const currentProgress = () => progressOf(myReviews(), helpfulReceived)

/** Medias y reseñas propias, cargadas al usarse por primera vez y al cambiar de cuenta. */
export function useReviews() {
  const user = useUser()
  useEffect(() => { void loadRatings() }, [])
  useEffect(() => { void loadMine() }, [user?.id])
  useSyncExternalStore(subscribe, () => version)
  return { ratingOf, myReviewOf, available }
}

// ---------- escribir ----------
export class ReviewError extends Error {}
const ERRORS: [RegExp, string][] = [
  [/EMAIL_NOT_CONFIRMED/, 'Verifica tu email para poder valorar.'],
  [/REVIEW_RATE_LIMIT/, 'Has llegado al máximo de 20 reseñas por día. ¡Vuelve mañana!'],
  [/REVIEW_LOCKED/, `Las reseñas solo se pueden editar durante ${EDIT_DAYS} días.`],
  [/reviews_tags_valid/, `Elige como mucho ${MAX_TAGS} etiquetas.`],
  [/reviews_body_len/, `El comentario puede tener hasta ${MAX_BODY} caracteres.`],
  [/foreign key|reviews_place_id_fkey/, 'Este sitio todavía no está en la base de datos. Vuelve a cargar el catálogo (seed.sql).'],
]
const friendly = (e: { code?: string; message?: string }) => {
  if (missingTable(e)) { available = false; return 'Las reseñas aún no están activadas en el servidor.' }
  return ERRORS.find(([re]) => re.test(`${e.message} ${(e as { hint?: string }).hint ?? ''}`))?.[1] ?? 'No se pudo guardar la reseña. Inténtalo de nuevo.'
}

/** Guarda (o actualiza) mi reseña de un sitio. Devuelve la reseña tal como queda en el servidor. */
export async function saveReview(input: ReviewInput, plans: Pick<Itinerary, 'slots' | 'status' | 'plan_date'>[] = []): Promise<MyReview> {
  const me = currentUser()
  if (!me) throw new ReviewError('Entra en tu cuenta para valorar.')
  const clean: ReviewInput = { ...input, rating: Math.min(5, Math.max(1, Math.round(input.rating))), tags: [...new Set(input.tags)].slice(0, MAX_TAGS), body: input.body.trim().slice(0, MAX_BODY) }
  let saved: MyReview
  if (!supabase) {
    const all = readDemo()
    const prev = (all[me.id] ?? []).find((r) => r.place_id === clean.place_id)
    const today = todayMadrid()
    saved = {
      ...clean, created_at: prev?.created_at ?? new Date().toISOString(), status: 'published',
      verified: plans.some((p) => p.status === 'saved' && !!p.plan_date && p.plan_date <= today && p.slots.some((s) => s.place_id === clean.place_id)),
    }
    all[me.id] = [saved, ...(all[me.id] ?? []).filter((r) => r.place_id !== clean.place_id)]
    writeDemo(all)
    ratings = aggregate(Object.values(all).flat())
  } else {
    const row = { place_id: clean.place_id, itinerary_id: clean.itinerary_id, rating: clean.rating, tags: clean.tags, body: clean.body || null }
    const exists = mine.has(clean.place_id)
    const q = exists
      ? supabase.from('reviews').update({ itinerary_id: row.itinerary_id, rating: row.rating, tags: row.tags, body: row.body }).eq('user_id', me.id).eq('place_id', row.place_id)
      : supabase.from('reviews').insert(row)
    const { data, error } = await q.select('place_id,itinerary_id,rating,tags,body,verified,status,created_at').single()
    if (error) throw new ReviewError(friendly(error))
    saved = { ...(data as MyReview), body: data.body ?? '' }
    void loadRatings(true)
  }
  mine = new Map(mine).set(saved.place_id, saved)
  emit()
  return saved
}

export async function deleteReview(placeId: string) {
  const me = currentUser()
  if (!me) return
  if (!supabase) {
    const all = readDemo()
    all[me.id] = (all[me.id] ?? []).filter((r) => r.place_id !== placeId)
    writeDemo(all)
    ratings = aggregate(Object.values(all).flat())
  } else {
    const { error } = await supabase.from('reviews').delete().eq('user_id', me.id).eq('place_id', placeId)
    if (error) throw new ReviewError(friendly(error))
    void loadRatings(true)
  }
  const next = new Map(mine); next.delete(placeId); mine = next
  emit()
}

/** Se puede valorar un plan guardado desde el día del plan (o antes, con ?resenas=ya para probar en local). */
export function canReview(it: Pick<Itinerary, 'status' | 'plan_date'>) {
  if (it.status !== 'saved') return false
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('resenas') === 'ya') return true
  return !!it.plan_date && it.plan_date <= todayMadrid()
}

export const canEdit = (r: MyReview) => Date.now() - new Date(r.created_at).getTime() < EDIT_DAYS * 864e5

// ---------- planificador ----------
/**
 * Ajuste de puntuación por reseñas: sube los sitios bien valorados y los que tienen etiquetas que encajan
 * con lo que pide la persona; baja mucho los que ella misma suspendió. Sin reseñas, no cambia nada.
 */
export function ratingBonus(p: Place, prefs: Preferences, clock?: number): number {
  let s = 0
  const my = mine.get(p.id)
  if (my && my.rating <= 2) s -= 8
  else if (my && my.rating >= 4) s += my.tags.includes('repetiria') ? 1 : 0.5
  const r = ratings.get(p.id)
  if (!r) return s
  s += Math.max(-4, Math.min(3, (r.bayes - PRIOR) * 2.5))
  const share = (t: ReviewTag) => (r.tags[t] ?? 0) / r.n
  if (prefs.companions === 'familia') s += 2 * share('ninos')
  if (prefs.constraints.calmer || prefs.pace === 'tranquilo') s += 1.5 * share('tranquilo') - 1.5 * share('ruido')
  if (prefs.constraints.cheaper || prefs.budget <= 30) s += 1.5 * share('calidad-precio') - 1.5 * share('caro')
  if (prefs.companions === 'amigos' || prefs.interests.includes('nocturno')) s += 1 * share('ambiente')
  if (clock != null && clock >= 18 * 60) s += 1 * share('vistas')
  s -= 1 * share('colas')
  return s
}

/** Resumen corto para la IA (y para mostrar): «4,6★ (38) · destacan: buenas vistas, colas largas». */
export function ratingSummary(r: PlaceRating, max = 2) {
  const top = (Object.entries(r.tags) as [ReviewTag, number][]).filter(([, n]) => n / r.n >= 0.25).sort((a, b) => b[1] - a[1]).slice(0, max).map(([t]) => TAG_LABEL[t].toLowerCase())
  return `${formatRating(r.avg)}★ (${r.n})${top.length ? ` · destacan: ${top.join(', ')}` : ''}`
}
export const formatRating = (n: number) => n.toFixed(1).replace('.', ',')

// ---------- reseñas públicas (Fase 2): sin autor, solo su nivel ----------
export interface PublicReview {
  id: string; rating: number; tags: ReviewTag[]; body: string | null; verified: boolean; created_at: string
  level: string; helpful: number; voted: boolean; reported: boolean; mine: boolean
}
export type ReportReason = 'spam' | 'ofensivo' | 'falso' | 'otro'
export const REPORT_REASONS: { id: ReportReason; label: string }[] = [
  { id: 'spam', label: 'Spam o publicidad' }, { id: 'ofensivo', label: 'Ofensiva' }, { id: 'falso', label: 'No parece real' }, { id: 'otro', label: 'Otro motivo' },
]

export async function getPlaceReviews(placeId: string): Promise<PublicReview[]> {
  if (!supabase) {
    const me = currentUser()?.id ?? ''
    const all = readDemo(), votes = readVotes()
    return Object.entries(all).flatMap(([uid, rs]) => rs.filter((r) => r.place_id === placeId && r.status === 'published').map((r) => {
      const id = demoId(uid, r.place_id), v = votes[id] ?? []
      return { id, rating: r.rating, tags: r.tags, body: r.body || null, verified: r.verified, created_at: r.created_at,
        level: progressOf(all[uid] ?? [], demoHelpful(uid)).level.level.name, helpful: v.length, voted: v.includes(me), reported: false, mine: uid === me }
    })).sort((a, b) => b.helpful - a.helpful || Number(b.verified) - Number(a.verified) || b.created_at.localeCompare(a.created_at))
  }
  const { data, error } = await supabase.rpc('get_place_reviews', { p_place: placeId, p_limit: 20 })
  if (error) throw new ReviewError(/PGRST202|get_place_reviews/.test(`${error.code} ${error.message}`) ? 'Las opiniones aún no están activadas en el servidor.' : 'No se pudieron cargar las opiniones.')
  return (data ?? []) as PublicReview[]
}

const REACT_ERRORS: [RegExp, string][] = [
  [/OWN_REVIEW/, 'No puedes votar ni denunciar tus propias reseñas.'],
  [/EMAIL_NOT_CONFIRMED/, 'Verifica tu email para participar.'],
  [/REVIEW_RATE_LIMIT/, 'Has llegado al máximo por hoy. ¡Vuelve mañana!'],
  [/duplicate key/, 'Ya lo habías hecho.'],
  [/NOT_FOUND/, 'Esa reseña ya no está publicada.'],
]
const reactError = (e: { message?: string }) => new ReviewError(REACT_ERRORS.find(([re]) => re.test(e.message ?? ''))?.[1] ?? 'No se pudo completar. Inténtalo de nuevo.')

/** Marca (o desmarca) una reseña ajena como útil. */
export async function voteHelpful(reviewId: string, on: boolean) {
  const me = currentUser()
  if (!me) throw new ReviewError('Entra en tu cuenta para votar.')
  if (!supabase) {
    if (reviewId.startsWith(me.id + '|')) throw new ReviewError('No puedes votar tus propias reseñas.')
    const v = readVotes(), cur = new Set(v[reviewId] ?? [])
    if (on) cur.add(me.id); else cur.delete(me.id)
    v[reviewId] = [...cur]; writeVotes(v); return
  }
  const { error } = on
    ? await supabase.from('review_votes').insert({ review_id: reviewId })
    : await supabase.from('review_votes').delete().eq('review_id', reviewId).eq('user_id', me.id)
  if (error) throw reactError(error)
}

export async function reportReview(reviewId: string, reason: ReportReason) {
  const me = currentUser()
  if (!me) throw new ReviewError('Entra en tu cuenta para denunciar.')
  if (!supabase) return
  const { error } = await supabase.from('review_reports').insert({ review_id: reviewId, reason })
  if (error) throw reactError(error)
}

// ---------- moderación (admins) ----------
export interface QueueItem {
  id: string; place_id: string; rating: number; tags: ReviewTag[]; body: string | null; status: 'published' | 'pending' | 'hidden'
  verified: boolean; created_at: string; reports: number; reasons: ReportReason[]
}
export async function adminReviewQueue(): Promise<QueueItem[]> {
  if (!supabase) return []
  const { data, error } = await supabase.rpc('admin_review_queue')
  if (error) throw new ReviewError(/PGRST202|admin_review_queue/.test(`${error.code} ${error.message}`) ? 'Falta ejecutar 0007_reviews_community.sql en Supabase.' : 'No se pudo cargar la cola de moderación.')
  return (data ?? []) as QueueItem[]
}
export async function adminSetReviewStatus(id: string, status: 'published' | 'hidden') {
  if (!supabase) return
  const { error } = await supabase.rpc('admin_set_review_status', { p_review: id, p_status: status })
  if (error) throw new ReviewError('No se pudo cambiar el estado.')
  void loadRatings(true)
}
