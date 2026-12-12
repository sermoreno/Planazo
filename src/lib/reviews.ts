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
  /** Id en el servidor (no existe en modo demo). */
  id?: string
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
/** Fase 3: mis valoraciones de planes completos, mis fotos y las medias por zona. */
let myPlans = new Map<string, PlanReview>()
let myPhotos: MyPhoto[] = []
let zoneRatings = new Map<string, ZoneRating>()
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
  if (!supabase) { ratings = aggregate(Object.values(readDemo()).flat()); zoneRatings = aggregateZones(Object.values(readJson<Record<string, PlanReview[]>>(PLANS_KEY, {})).flat()); return emit() }
  void supabase.from('zone_ratings').select('zone,n,avg,bayes,fit_budget_pct,fit_time_pct').limit(500).then(({ data: z }) => {
    zoneRatings = new Map(((z ?? []) as ZoneRating[]).map((r) => [r.zone, { ...r, avg: Number(r.avg), bayes: Number(r.bayes) }])); emit()
  })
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
  if (!supabase) {
    mine = new Map((readDemo()[me.id] ?? []).map((r) => [r.place_id, r])); helpfulReceived = demoHelpful(me.id)
    myPlans = new Map((readJson<Record<string, PlanReview[]>>(PLANS_KEY, {})[me.id] ?? []).map((r) => [r.itinerary_id!, r]))
    myPhotos = readJson<Record<string, MyPhoto[]>>(PHOTOS_KEY, {})[me.id] ?? []
    return emit()
  }
  const [{ data, error }, prog] = await Promise.all([
    supabase.from('reviews').select('id,place_id,itinerary_id,rating,tags,body,verified,status,created_at').eq('user_id', me.id).limit(2000),
    supabase.rpc('get_my_progress'),
  ])
  // Fase 3 (0008): si las tablas no existen, se sigue sin ellas.
  const [plansRes, photosRes] = await Promise.all([
    supabase.from('plan_reviews').select('itinerary_id,zone,rating,fit_budget,fit_time,body,status,created_at').eq('user_id', me.id).limit(500),
    supabase.from('review_photos').select('id,review_id,path,status,created_at').eq('user_id', me.id).limit(500),
  ])
  myPlans = new Map(((plansRes.data ?? []) as PlanReview[]).filter((r) => r.itinerary_id).map((r) => [r.itinerary_id!, { ...r, body: r.body ?? '' }]))
  myPhotos = (photosRes.data ?? []) as MyPhoto[]
  if (error) { if (missingTable(error)) available = false; return emit() }
  mine = new Map((data ?? []).map((r) => [r.place_id as string, { ...r, body: r.body ?? '' } as MyReview]))
  helpfulReceived = prog.error ? 0 : Number((prog.data as { helpful_received?: number } | null)?.helpful_received ?? 0) // sin la 0007, 0
  emit()
}

/** Mi progreso (puntos, nivel, insignias, racha). Se recalcula al cambiar mis reseñas. */
export function useProgress() {
  useReviews()
  return currentProgress()
}
export const currentProgress = () => progressOf(myReviews(), helpfulReceived, { plans: [...myPlans.values()].filter((p) => p.status === 'published'), photos: myPhotos.filter((p) => p.status === 'published').length })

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
  /** Rutas de fotos aprobadas (en modo demo, la propia imagen). Se convierten en URLs con photoUrls(). */
  photos?: string[]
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
        level: progressOf(all[uid] ?? [], demoHelpful(uid)).level.level.name, helpful: v.length, voted: v.includes(me), reported: false, mine: uid === me,
        photos: (readJson<Record<string, MyPhoto[]>>(PHOTOS_KEY, {})[uid] ?? []).filter((ph) => ph.place_id === placeId && ph.status === 'published').map((ph) => ph.path) }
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

// ---------- Fase 3: plan completo, zonas, top del mes, fotos y resumen con IA ----------
const readJson = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d } catch { return d } }
const writeJson = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { throw new ReviewError('No queda espacio en este navegador (modo demo).') } }
const PLANS_KEY = 'pz_plan_reviews', PHOTOS_KEY = 'pz_review_photos'

export interface PlanReview {
  itinerary_id: string | null; zone: string; rating: number; fit_budget: boolean | null; fit_time: boolean | null
  body: string; status: 'published' | 'pending' | 'hidden'; created_at: string
}
export interface ZoneRating { zone: string; n: number; avg: number; bayes: number; fit_budget_pct: number | null; fit_time_pct: number | null }
export interface MyPhoto { id: string; review_id?: string; place_id?: string; path: string; status: 'pending' | 'published' | 'hidden'; created_at: string }
export const PLAN_BODY_MAX = 300

export const myPlanReviewOf = (itineraryId: string) => myPlans.get(itineraryId)
export const zoneRatingOf = (zone: string) => zoneRatings.get(zone)
/** Mis fotos de un sitio (las pendientes también, para que veas que están en revisión). */
export const myPhotosOf = (placeId: string) => {
  const r = mine.get(placeId)
  return myPhotos.filter((p) => (p.place_id ? p.place_id === placeId : !!r?.id && p.review_id === r.id))
}

function aggregateZones(list: PlanReview[]) {
  const by = new Map<string, PlanReview[]>()
  list.filter((r) => r.status === 'published').forEach((r) => by.set(r.zone, [...(by.get(r.zone) ?? []), r]))
  const pct = (rs: PlanReview[], k: 'fit_budget' | 'fit_time') => { const a = rs.filter((r) => r[k] != null); return a.length ? Math.round((100 * a.filter((r) => r[k]).length) / a.length) : null }
  return new Map([...by].map(([zone, rs]) => {
    const sum = rs.reduce((a, r) => a + r.rating, 0)
    return [zone, { zone, n: rs.length, avg: round2(sum / rs.length), bayes: round2((PRIOR_N * PRIOR + sum) / (PRIOR_N + rs.length)), fit_budget_pct: pct(rs, 'fit_budget'), fit_time_pct: pct(rs, 'fit_time') }]
  }))
}

/** Valora el plan completo (o actualiza la valoración). */
export async function savePlanReview(input: { itinerary_id: string; zone: string; rating: number; fit_budget: boolean | null; fit_time: boolean | null; body: string }): Promise<PlanReview> {
  const me = currentUser()
  if (!me) throw new ReviewError('Entra en tu cuenta para valorar.')
  const row = { ...input, rating: Math.min(5, Math.max(1, Math.round(input.rating))), body: input.body.trim().slice(0, PLAN_BODY_MAX) }
  let saved: PlanReview
  if (!supabase) {
    const all = readJson<Record<string, PlanReview[]>>(PLANS_KEY, {})
    const prev = (all[me.id] ?? []).find((r) => r.itinerary_id === row.itinerary_id)
    saved = { ...row, status: 'published', created_at: prev?.created_at ?? new Date().toISOString() }
    all[me.id] = [saved, ...(all[me.id] ?? []).filter((r) => r.itinerary_id !== row.itinerary_id)]
    writeJson(PLANS_KEY, all)
    zoneRatings = aggregateZones(Object.values(all).flat())
  } else {
    const exists = myPlans.has(row.itinerary_id)
    const values = { zone: row.zone, rating: row.rating, fit_budget: row.fit_budget, fit_time: row.fit_time, body: row.body || null }
    const q = exists
      ? supabase.from('plan_reviews').update(values).eq('user_id', me.id).eq('itinerary_id', row.itinerary_id)
      : supabase.from('plan_reviews').insert({ ...values, itinerary_id: row.itinerary_id })
    const { data, error } = await q.select('itinerary_id,zone,rating,fit_budget,fit_time,body,status,created_at').single()
    if (error) {
      const m = `${error.message} ${(error as { hint?: string }).hint ?? ''}`
      throw new ReviewError(/PLAN_NOT_DONE/.test(m) ? 'Solo se pueden valorar planes guardados desde el día del plan.' : /REVIEW_LOCKED/.test(m) ? `Solo se puede editar durante ${EDIT_DAYS} días.` : missingTable(error) ? 'Falta ejecutar 0008_reviews_plans_photos.sql en Supabase.' : friendly(error))
    }
    saved = { ...(data as PlanReview), body: data.body ?? '' }
    void loadRatings(true)
  }
  myPlans = new Map(myPlans).set(row.itinerary_id, saved)
  emit()
  return saved
}

// Top del mes (se pide una vez por visita).
export interface TopEntry { place_id: string; n: number; avg: number; score: number }
let topCache: Promise<TopEntry[]> | null = null
export function getMonthlyTop(): Promise<TopEntry[]> {
  if (topCache) return topCache
  topCache = (async () => {
    if (!supabase) {
      const since = Date.now() - 30 * 864e5
      const recent = Object.values(readDemo()).flat().filter((r) => r.status === 'published' && new Date(r.created_at).getTime() > since)
      const by = new Map<string, number[]>()
      recent.forEach((r) => by.set(r.place_id, [...(by.get(r.place_id) ?? []), r.rating]))
      return [...by].map(([place_id, rs]) => { const sum = rs.reduce((a, b) => a + b, 0); return { place_id, n: rs.length, avg: round2(sum / rs.length), score: (2 * PRIOR + sum) / (2 + rs.length) } }).sort((a, b) => b.score - a.score)
    }
    const { data, error } = await supabase.rpc('get_monthly_top', { p_days: 30, p_limit: 120 })
    if (error) return []
    return ((data ?? []) as TopEntry[]).map((t) => ({ ...t, avg: Number(t.avg), score: Number(t.score) }))
  })()
  return topCache
}

// ---------- fotos ----------
const BUCKET = 'review-photos'
/** Reduce la foto en el navegador (lado mayor 1280 px, WebP) antes de subirla: menos datos y sin metadatos EXIF. */
async function shrink(file: File, max = 1280, quality = 0.8): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) throw new ReviewError('Elige una foto (JPG, PNG o WebP).')
  if (file.size > 15 * 1024 * 1024) throw new ReviewError('La foto es demasiado grande (máximo 15 MB).')
  const bmp = await createImageBitmap(file).catch(() => { throw new ReviewError('No se pudo leer la foto.') })
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bmp.width * k); canvas.height = Math.round(bmp.height * k)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', quality))
  if (!blob) throw new ReviewError('No se pudo preparar la foto.')
  return blob
}
const toDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(b) })

/** Añade una foto a mi reseña de un sitio. Queda pendiente hasta que un admin la aprueba (en modo demo, publicada). */
export async function addReviewPhoto(placeId: string, file: File): Promise<MyPhoto> {
  const me = currentUser()
  if (!me) throw new ReviewError('Entra en tu cuenta para subir fotos.')
  const review = mine.get(placeId)
  if (!review) throw new ReviewError('Primero valora el sitio.')
  if (myPhotosOf(placeId).length >= 3) throw new ReviewError('Máximo 3 fotos por reseña.')
  const blob = await shrink(file, supabase ? 1280 : 960, supabase ? 0.8 : 0.7)
  let photo: MyPhoto
  if (!supabase) {
    photo = { id: crypto.randomUUID(), place_id: placeId, path: await toDataUrl(blob), status: 'published', created_at: new Date().toISOString() }
    const all = readJson<Record<string, MyPhoto[]>>(PHOTOS_KEY, {})
    all[me.id] = [...(all[me.id] ?? []), photo]
    writeJson(PHOTOS_KEY, all)
  } else {
    if (!review.id) throw new ReviewError('Vuelve a cargar la página e inténtalo de nuevo.')
    const path = `${me.id}/${crypto.randomUUID()}.webp`
    const up = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/webp', upsert: false })
    if (up.error) throw new ReviewError(/bucket|not found/i.test(up.error.message) ? 'Falta ejecutar 0008_reviews_plans_photos.sql en Supabase.' : 'No se pudo subir la foto.')
    const { data, error } = await supabase.from('review_photos').insert({ review_id: review.id, path }).select('id,review_id,path,status,created_at').single()
    if (error) {
      await supabase.storage.from(BUCKET).remove([path])
      throw new ReviewError(/PHOTO_LIMIT/.test(error.message) ? 'Máximo 3 fotos por reseña.' : /REVIEW_RATE_LIMIT/.test(error.message) ? 'Has subido muchas fotos hoy. ¡Vuelve mañana!' : 'No se pudo guardar la foto.')
    }
    photo = data as MyPhoto
  }
  myPhotos = [...myPhotos, photo]
  emit()
  return photo
}

export async function removeReviewPhoto(photo: MyPhoto) {
  const me = currentUser()
  if (!me) return
  if (!supabase) {
    const all = readJson<Record<string, MyPhoto[]>>(PHOTOS_KEY, {})
    all[me.id] = (all[me.id] ?? []).filter((p) => p.id !== photo.id)
    writeJson(PHOTOS_KEY, all)
  } else {
    const { error } = await supabase.from('review_photos').delete().eq('id', photo.id)
    if (error) throw new ReviewError('No se pudo borrar la foto.')
    await supabase.storage.from(BUCKET).remove([photo.path])
  }
  myPhotos = myPhotos.filter((p) => p.id !== photo.id)
  emit()
}

/** URLs para mostrar fotos (el bucket es privado: enlaces firmados de 1 hora). En modo demo la ruta ya es la imagen. */
const urlCache = new Map<string, string>()
export async function photoUrls(paths: string[]): Promise<Record<string, string>> {
  if (!supabase) return Object.fromEntries(paths.map((p) => [p, p]))
  const missing = paths.filter((p) => !urlCache.has(p))
  if (missing.length) {
    const { data } = await supabase.storage.from(BUCKET).createSignedUrls(missing, 3600)
    ;(data ?? []).forEach((d) => { if (d.signedUrl && d.path) urlCache.set(d.path, d.signedUrl) })
  }
  return Object.fromEntries(paths.filter((p) => urlCache.has(p)).map((p) => [p, urlCache.get(p)!]))
}

// ---------- moderación de fotos (admins) ----------
export interface PhotoQueueItem { id: string; path: string; created_at: string; place_id: string; rating: number; body: string | null }
export async function adminPhotoQueue(): Promise<PhotoQueueItem[]> {
  if (!supabase) return []
  const { data, error } = await supabase.rpc('admin_photo_queue')
  if (error) throw new ReviewError(/PGRST202|admin_photo_queue/.test(`${error.code} ${error.message}`) ? 'Falta ejecutar 0008_reviews_plans_photos.sql en Supabase.' : 'No se pudo cargar la cola de fotos.')
  return (data ?? []) as PhotoQueueItem[]
}
export async function adminSetPhotoStatus(id: string, status: 'published' | 'hidden') {
  if (!supabase) return
  const { error } = await supabase.rpc('admin_set_photo_status', { p_photo: id, p_status: status })
  if (error) throw new ReviewError('No se pudo cambiar el estado de la foto.')
}

// ---------- resumen de opiniones ----------
/** Resumen sin IA: lo que más se repite en las etiquetas. También es el respaldo si la IA no está disponible. */
export function basicSummary(placeId: string): string | null {
  const r = ratings.get(placeId)
  if (!r || r.n < 2) return null
  const top = (Object.entries(r.tags) as [ReviewTag, number][]).sort((a, b) => b[1] - a[1]).slice(0, 3)
  if (!top.length) return null
  return `Lo que más se repite: ${top.map(([t, n]) => `${TAG_LABEL[t].toLowerCase()} (${n})`).join(', ')}.`
}

const summaryCache = new Map<string, Promise<{ text: string; basedOn: number } | null>>()
/** «Resumen de Pinazo» con IA (solo Premium y admins: la función lo comprueba). null si no hay o no está disponible. */
export function getAiSummary(placeId: string): Promise<{ text: string; basedOn: number } | null> {
  if (!supabase || import.meta.env.VITE_AI_FUNCTION === '0') return Promise.resolve(null)
  let p = summaryCache.get(placeId)
  if (!p) {
    p = supabase.functions.invoke('review-summary', { body: { place_id: placeId } })
      .then(({ data, error }) => (!error && data?.summary ? { text: String(data.summary), basedOn: Number(data.based_on ?? 0) } : null))
      .catch(() => null)
    summaryCache.set(placeId, p)
  }
  return p
}
