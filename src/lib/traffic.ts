/**
 * Tráfico en tiempo real con datos abiertos y gratuitos, a través de la Edge Function `traffic` (proxy con caché):
 * - Madrid ciudad: sensores del Ayuntamiento de Madrid (cada ~5 min, CC BY 4.0, hay que citar "Ayuntamiento de Madrid").
 * - Escapadas: incidencias de la DGT en carretera (Punto de Acceso Nacional, DATEX II, cada minuto, CC BY).
 * Es el tráfico de AHORA: si el plan es otro día, se dice así en la interfaz.
 * Sin la función desplegada no se muestra nada, salvo con ?trafico=demo (datos de ejemplo, marcados como tales).
 */
import { useEffect, useMemo, useState } from 'react'
import { ESCAPADAS, type Escapada } from './escapadas'
import { getPlace } from './places'
import { supabase } from './supabase'
import type { Itinerary, Place } from './types'
import { distanceKm } from './utils'
import { MADRID } from './weather'

/** 0 fluido · 1 denso · 2 retenciones · 3 atasco (nivelServicio del Ayuntamiento). */
export type Level = 0 | 1 | 2 | 3
export const LEVEL_LABEL: Record<Level, string> = { 0: 'Fluido', 1: 'Denso', 2: 'Retenciones', 3: 'Atasco' }

export interface CityTraffic { updated: string | null; points: [number, number, number, number][]; demo?: boolean }
export interface Incident { id: string; road: string | null; kind: string; cause: string | null; detail: string | null; lat: number; lng: number; town: string | null; province: string | null; km: number | null; direction: string | null; start: string | null; end: string | null }
export interface RouteTraffic { updated: string | null; incidents: Incident[]; demo?: boolean }

const DEMO = typeof window !== 'undefined' && (new URLSearchParams(window.location.search).get('trafico') === 'demo' || import.meta.env.VITE_TRAFFIC_DEMO === '1')
let unavailable = false

// ---------- petición (con memo de 2 min para compartirla entre la vista del plan y Pinazo) ----------
const memo = new Map<string, { at: number; p: Promise<unknown> }>()
function call<T>(body: Record<string, unknown>, demo: () => T): Promise<T | null> {
  const k = JSON.stringify(body)
  const m = memo.get(k)
  if (m && Date.now() - m.at < 2 * 60_000) return m.p as Promise<T | null>
  const p = (async () => {
    if (supabase && !unavailable && import.meta.env.VITE_TRAFFIC_FUNCTION !== '0') {
      try {
        const { data, error } = await supabase.functions.invoke('traffic', { body })
        if (!error && data && !data.error) return data as T
        const status = (error as { context?: { status?: number } } | null)?.context?.status
        if (status === 404) unavailable = true
      } catch { /* sin red o sin función */ }
    }
    return DEMO ? demo() : null
  })()
  memo.set(k, { at: Date.now(), p })
  return p
}

export const getCityTraffic = () => call<CityTraffic>({ src: 'madrid' }, demoCity)
export const getRouteTraffic = (e: Escapada) => call<RouteTraffic>({ src: 'dgt', from: `${MADRID.lat},${MADRID.lng}`, to: `${e.hub.lat},${e.hub.lng}` }, () => demoRoute(e))

// ---------- resumen ----------
/** Nivel alrededor de un punto: percentil 75 de los sensores a menos de `radiusKm` (o null si no hay sensores). */
export function levelNear(t: CityTraffic | null | undefined, lat: number, lng: number, radiusKm = 0.6): { level: Level; n: number } | null {
  if (!t) return null
  const near = t.points.filter(([la, ln]) => distanceKm({ lat, lng }, { lat: la, lng: ln }) <= radiusKm).map((p) => p[2]).sort((a, b) => a - b)
  if (near.length < 2) return null
  return { level: Math.round(near[Math.floor(near.length * 0.75)]) as Level, n: near.length }
}

const CAUSE: Record<string, string> = {
  roadMaintenance: 'obras', roadworks: 'obras', accident: 'accidente', vehicleObstruction: 'vehículo averiado', obstruction: 'obstáculo en la vía',
  poorEnvironment: 'meteorología adversa', environmentalObstruction: 'meteorología adversa', publicEvent: 'evento', abnormalTraffic: 'tráfico denso',
  roadOrCarriagewayOrLaneManagement: 'carril cortado', infrastructureDamageObstruction: 'daños en la vía', congestion: 'congestión', queuingTraffic: 'retención',
}
/** "Obras", "Accidente"... a partir de la causa o del tipo DATEX. */
export function incidentLabel(i: Incident) {
  const k = i.detail ?? i.cause ?? i.kind
  const t = CAUSE[k] ?? CAUSE[i.cause ?? ''] ?? CAUSE[i.kind.charAt(0).toLowerCase() + i.kind.slice(1)] ?? 'incidencia'
  return t.charAt(0).toUpperCase() + t.slice(1)
}
const DIR: Record<string, string> = { positive: 'creciente', negative: 'decreciente', both: 'ambos sentidos', northBound: 'norte', southBound: 'sur', eastBound: 'este', westBound: 'oeste', inbound: 'hacia Madrid', outbound: 'saliendo de Madrid' }
export const dirLabel = (d: string | null) => (d ? DIR[d] ?? d : null)
export const incidentWhere = (i: Incident) => [i.road, i.km != null ? `km ${Math.round(i.km)}` : null, i.town].filter(Boolean).join(' · ')

/** Incidencias que afectan de verdad al viaje: las de las carreteras de la escapada o en el pueblo. */
export function relevantIncidents(e: Escapada, r: RouteTraffic | null | undefined) {
  if (!r) return []
  return r.incidents.filter((i) => (i.road && e.roads.includes(i.road)) || distanceKm(i, e.hub) <= 8 || !i.road)
}

/** ¿Es hoy el día del plan? (si no, el tráfico es solo orientativo). */
export function planIsToday(it: Itinerary) {
  const dow = new Date().toLocaleDateString('en-US', { weekday: 'short', timeZone: 'Europe/Madrid' })
  const today = dow === 'Sat' ? 'sat' : dow === 'Sun' ? 'sun' : null
  return !!today && (it.prefs.day === today || it.prefs.day === 'both')
}
export const timeOf = (updated: string | null) => {
  if (!updated) return null
  const m = updated.match(/(\d{1,2}):(\d{2})/)
  if (m && !/T/.test(updated)) return `${m[1].padStart(2, '0')}:${m[2]}`
  const d = new Date(updated)
  return isNaN(+d) ? null : d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' })
}

export interface PlanTrafficState {
  kind: 'city' | 'trip'
  trip?: Escapada
  city?: CityTraffic | null
  route?: RouteTraffic | null
  perStop: Record<string, { level: Level; n: number } | null>
  incidents: Incident[]
  loading: boolean
}

/** Hook: tráfico del plan (sensores cerca de cada parada en Madrid o incidencias en el camino a la escapada). */
export function usePlanTraffic(it: Itinerary | null | undefined, town?: string): PlanTrafficState | null {
  const trip = town ? ESCAPADAS.find((e) => e.neighborhoods.includes(town)) : undefined
  const [city, setCity] = useState<CityTraffic | null | undefined>(undefined)
  const [route, setRoute] = useState<RouteTraffic | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    if (!it) return
    if (trip) { setRoute(undefined); getRouteTraffic(trip).then((r) => live && setRoute(r)) }
    else { setCity(undefined); getCityTraffic().then((c) => live && setCity(c)) }
    return () => { live = false }
  }, [trip?.id, !!it]) // eslint-disable-line react-hooks/exhaustive-deps
  const key = it?.slots.map((s) => s.place_id).join() ?? ''
  return useMemo(() => {
    if (!it) return null
    if (trip) return { kind: 'trip', trip, route, perStop: {}, incidents: relevantIncidents(trip, route), loading: route === undefined }
    const perStop: PlanTrafficState['perStop'] = {}
    for (const s of it.slots) { const p = getPlace(s.place_id); perStop[s.id] = p ? levelNear(city, p.lat, p.lng) : null }
    return { kind: 'city', city, perStop, incidents: [], loading: city === undefined }
  }, [key, city, route, trip?.id]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Resumen en texto para Pinazo (IA y modo básico). */
export function trafficSummary(it: Itinerary | null | undefined, t: PlanTrafficState | null): string | null {
  if (!it || !t || t.loading) return null
  const when = planIsToday(it) ? 'ahora mismo' : 'ahora mismo (el plan es otro día: solo orientativo)'
  if (t.kind === 'trip' && t.trip) {
    if (!t.route) return null
    const inc = t.incidents.slice(0, 4).map((i) => `${incidentLabel(i).toLowerCase()} en ${incidentWhere(i)}${i.direction ? ` (sentido ${dirLabel(i.direction)})` : ''}`)
    return `Tráfico ${when} de Madrid a ${t.trip.short} por ${t.trip.roads.join(' y ')}: ${inc.length ? inc.join('; ') : 'sin incidencias de la DGT'}.${t.trip.train ? ` Alternativa en tren: ${t.trip.train}.` : ''}`
  }
  if (!t.city) return null
  const parts = it.slots.map((s) => ({ p: getPlace(s.place_id) as Place, l: t.perStop[s.id] })).filter((x) => x.p && x.l && x.l.level >= 1)
  return `Tráfico ${when} en Madrid (sensores del Ayuntamiento): ${parts.length ? parts.map((x) => `${LEVEL_LABEL[x.l!.level].toLowerCase()} cerca de ${x.p.name}`).join('; ') : 'fluido cerca de todas las paradas'}. Entre paradas se va a pie o en metro, así que solo afecta si se va en coche, taxi o bus.`
}

// ---------- datos de ejemplo (solo con ?trafico=demo; la interfaz los marca como ejemplo) ----------
function demoCity(): CityTraffic {
  // Rejilla de sensores ficticios por el centro: más carga en el eje Gran Vía–Cibeles–Atocha, como un sábado por la tarde.
  const hot = [{ lat: 40.4203, lng: -3.7058, l: 2 }, { lat: 40.4193, lng: -3.6930, l: 3 }, { lat: 40.4076, lng: -3.6913, l: 2 }, { lat: 40.4250, lng: -3.6880, l: 1 }]
  const points: CityTraffic['points'] = []
  for (let i = 0; i < 26; i++) for (let j = 0; j < 26; j++) {
    const lat = 40.395 + i * 0.0022, lng = -3.735 + j * 0.0028
    const h = hot.reduce((a, x) => Math.max(a, distanceKm({ lat, lng }, x) < 0.55 ? x.l : distanceKm({ lat, lng }, x) < 0.9 ? x.l - 1 : 0), 0)
    points.push([lat, lng, Math.max(0, h), h * 30])
  }
  const now = new Date()
  return { updated: now.toISOString(), points, demo: true }
}
function demoRoute(e: Escapada): RouteTraffic {
  const road = e.roads[0]
  const mid = { lat: (MADRID.lat * 2 + e.hub.lat) / 3, lng: (MADRID.lng * 2 + e.hub.lng) / 3 }
  return {
    updated: new Date().toISOString(), demo: true,
    incidents: [
      { id: 'demo-1', road, kind: 'AbnormalTraffic', cause: 'abnormalTraffic', detail: 'queuingTraffic', lat: mid.lat, lng: mid.lng, town: null, province: 'Madrid', km: 18, direction: 'creciente', start: null, end: null },
      { id: 'demo-2', road: e.roads[1] ?? road, kind: 'Roadworks', cause: 'roadMaintenance', detail: null, lat: e.hub.lat + 0.03, lng: e.hub.lng + 0.01, town: e.short, province: 'Madrid', km: 6, direction: null, start: null, end: null },
    ],
  }
}
