/**
 * Gamificación de las reseñas (Fase 2): puntos, niveles, insignias y racha de findes.
 * Se premia contribuir (valorar, comentar, ir de verdad, ayudar a otros), nunca opinar bien:
 * una reseña de 1★ da los mismos puntos que una de 5★.
 * La fórmula de puntos es la misma que private.user_points() en 0007_reviews_community.sql.
 */
import { ESCAPADAS } from './escapadas'
import { getPlace } from './places'
import type { MyReview } from './reviews'

export const POINTS = { review: 10, comment: 10, verified: 10, helpful: 2, plan: 10, photo: 5 } as const
export const COMMENT_MIN = 20

export type LevelIcon = 'compass' | 'map' | 'flag' | 'crown'
export interface Level { name: string; min: number; icon: LevelIcon; perk: string }
/** Los mismos umbrales que private.level_name(). Pinazo cambia de accesorio en cada nivel. */
export const LEVELS: Level[] = [
  { name: 'Explorador/a', min: 0, icon: 'compass', perk: 'Pinazo con su brújula' },
  { name: 'Planazero', min: 50, icon: 'map', perk: 'Pinazo saca el mapa' },
  { name: 'Guía de barrio', min: 150, icon: 'flag', perk: 'Pinazo con banderín de guía' },
  { name: 'Leyenda de Madrid', min: 400, icon: 'crown', perk: 'Pinazo con corona' },
]

export const pointsOf = (r: Pick<MyReview, 'body' | 'verified' | 'status'>) =>
  r.status !== 'published' ? 0 : POINTS.review + (r.body.trim().length >= COMMENT_MIN ? POINTS.comment : 0) + (r.verified ? POINTS.verified : 0)

export function levelFor(points: number) {
  const i = LEVELS.reduce((acc, l, idx) => (points >= l.min ? idx : acc), 0)
  const level = LEVELS[i], next = LEVELS[i + 1] ?? null
  return { level, next, index: i, toNext: next ? next.min - points : 0, pct: next ? Math.round(((points - level.min) / (next.min - level.min)) * 100) : 100 }
}

// ---------- racha de findes ----------
/** Lunes (AAAA-MM-DD, hora de Madrid) de la semana de una fecha. */
function weekKey(d: Date) {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(d)
  const day = new Date(s + 'T12:00:00Z')
  const dow = (day.getUTCDay() + 6) % 7 // lunes = 0
  day.setUTCDate(day.getUTCDate() - dow)
  return day.toISOString().slice(0, 10)
}
/** Findes seguidos (semanas consecutivas) con al menos una reseña, contando esta semana o la anterior. */
export function weekendStreak(reviews: Pick<MyReview, 'created_at'>[], now = new Date()) {
  const weeks = new Set(reviews.map((r) => weekKey(new Date(r.created_at))))
  const cur = new Date(weekKey(now) + 'T12:00:00Z')
  if (!weeks.has(cur.toISOString().slice(0, 10))) cur.setUTCDate(cur.getUTCDate() - 7)
  let n = 0
  while (weeks.has(cur.toISOString().slice(0, 10))) { n++; cur.setUTCDate(cur.getUTCDate() - 7) }
  return n
}

// ---------- insignias ----------
export type BadgeIcon = 'star' | 'pen' | 'glass' | 'museum' | 'tree' | 'train' | 'home' | 'heart' | 'flame' | 'route' | 'camera'
export interface BadgeDef { id: string; name: string; desc: string; icon: BadgeIcon; goal: number; count: (c: Ctx) => number }
interface Ctx { reviews: MyReview[]; helpful: number; streak: number; plans: number; photos: number }

const ESCAPADA_OF = new Map(ESCAPADAS.flatMap((e) => e.neighborhoods.map((n) => [n, e.id] as const)))
const places = (c: Ctx) => c.reviews.map((r) => getPlace(r.place_id)).filter((p): p is NonNullable<typeof p> => !!p)
const ofCategory = (c: Ctx, cats: string[]) => places(c).filter((p) => cats.includes(p.category)).length
const bestBarrio = (c: Ctx) => {
  const by = new Map<string, number>()
  places(c).filter((p) => !ESCAPADA_OF.has(p.neighborhood)).forEach((p) => by.set(p.neighborhood, (by.get(p.neighborhood) ?? 0) + 1))
  return [...by.entries()].sort((a, b) => b[1] - a[1])[0] ?? null
}

export const BADGES: BadgeDef[] = [
  { id: 'primera', name: 'Primera reseña', desc: 'Valora tu primer sitio.', icon: 'star', goal: 1, count: (c) => c.reviews.length },
  { id: 'pluma', name: 'Buena pluma', desc: 'Escribe 5 comentarios con algún consejo.', icon: 'pen', goal: 5, count: (c) => c.reviews.filter((r) => r.body.trim().length >= COMMENT_MIN).length },
  { id: 'vermut', name: 'Ruta del vermut', desc: 'Valora 5 bares, mercados o restaurantes.', icon: 'glass', goal: 5, count: (c) => ofCategory(c, ['bar', 'mercado', 'restaurante', 'cafetería']) },
  { id: 'cultureta', name: 'Cultureta', desc: 'Valora 5 museos o centros culturales.', icon: 'museum', goal: 5, count: (c) => ofCategory(c, ['museo', 'centro cultural']) },
  { id: 'verde', name: 'Pulmón verde', desc: 'Valora 5 parques, paseos o miradores.', icon: 'tree', goal: 5, count: (c) => ofCategory(c, ['parque', 'paseo', 'mirador']) },
  { id: 'escapador', name: 'Escapador/a', desc: 'Valora sitios de 3 escapadas distintas.', icon: 'train', goal: 3, count: (c) => new Set(places(c).map((p) => ESCAPADA_OF.get(p.neighborhood)).filter(Boolean)).size },
  { id: 'vecino', name: 'Vecino/a de barrio', desc: 'Valora 4 sitios del mismo barrio de Madrid.', icon: 'home', goal: 4, count: (c) => bestBarrio(c)?.[1] ?? 0 },
  { id: 'util', name: 'Útil para la comunidad', desc: 'Recibe 10 votos de «útil».', icon: 'heart', goal: 10, count: (c) => c.helpful },
  { id: 'racha', name: 'Racha de 3 findes', desc: 'Valora algo 3 fines de semana seguidos.', icon: 'flame', goal: 3, count: (c) => c.streak },
  { id: 'planes', name: 'Crítico/a de planes', desc: 'Valora 3 planes completos.', icon: 'route', goal: 3, count: (c) => c.plans },
  { id: 'foto', name: 'Ojo de fotógrafo/a', desc: 'Consigue 3 fotos aprobadas.', icon: 'camera', goal: 3, count: (c) => c.photos },
]

export interface Progress {
  points: number
  level: ReturnType<typeof levelFor>
  badges: (BadgeDef & { have: number; earned: boolean })[]
  streak: number
  helpful: number
  reviews: number
  plans: number
  photos: number
  barrio: string | null
}

/** Progreso a partir de mis reseñas publicadas, los votos «útil» recibidos, mis planes valorados y mis fotos aprobadas. */
export function progressOf(all: MyReview[], helpful: number, extra: { plans?: { created_at: string }[]; photos?: number } = {}, now = new Date()): Progress {
  const reviews = all.filter((r) => r.status === 'published')
  const planList = extra.plans ?? [], photos = extra.photos ?? 0
  const streak = weekendStreak([...reviews, ...planList], now)
  const ctx: Ctx = { reviews, helpful, streak, plans: planList.length, photos }
  const points = reviews.reduce((a, r) => a + pointsOf(r), 0) + helpful * POINTS.helpful + planList.length * POINTS.plan + photos * POINTS.photo
  return {
    points, level: levelFor(points), streak, helpful, reviews: reviews.length, plans: planList.length, photos, barrio: bestBarrio(ctx)?.[0] ?? null,
    badges: BADGES.map((b) => { const have = Math.min(b.goal, b.count(ctx)); return { ...b, have, earned: have >= b.goal } }),
  }
}

/** Qué ha cambiado tras guardar una reseña: puntos ganados, insignias nuevas y si se sube de nivel. */
export function diffProgress(before: Progress, after: Progress) {
  const had = new Set(before.badges.filter((b) => b.earned).map((b) => b.id))
  return {
    gained: after.points - before.points,
    newBadges: after.badges.filter((b) => b.earned && !had.has(b.id)),
    levelUp: after.level.index > before.level.index ? after.level.level : null,
  }
}
