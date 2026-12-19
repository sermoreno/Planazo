import raw from '@/data/places.json'
import type { Place } from './types'

export const PLACES = raw as unknown as Place[]
const byId = new Map(PLACES.map((p) => [p.id, p]))
export const getPlace = (id: string) => byId.get(id)
/** Sitio con precio y sesiones sin comprobar (teatros, cines...): su coste es solo una reserva para el presupuesto. */
/** Abierto este mes según su etiqueta de temporada ('temporada-6-9' = de junio a septiembre). Sin etiqueta, todo el año. */
export const inSeason = (p: Pick<Place, 'tags'>, date = new Date()) => {
  const t = p.tags.find((x) => x.startsWith('temporada-'))?.split('-')
  if (!t) return true
  const m = date.getMonth() + 1, from = Number(t[1]), to = Number(t[2])
  return from <= to ? m >= from && m <= to : m >= from || m <= to
}
export const unconfirmed = (p: Pick<Place, 'tags'>) => p.tags.includes('por-confirmar')
