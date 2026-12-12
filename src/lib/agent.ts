/** Agente conversacional: preguntas que faltan, generación (IA vía Edge Function o planificador local). */
import { getPlace, PLACES } from './places'
import { dislikedPlaceIds } from './reviews'
import { generateLocal, titleFor, townOf } from './planner'
import { supabase } from './supabase'
import type { Companions, Interest, Itinerary, Pace, Preferences, Slot } from './types'
import { distanceKm, toMin, uid, walkMinutes } from './utils'

export interface Question { key: 'companions' | 'pace' | 'interests'; text: string; options: { label: string; value: string }[] }

export const COMPANIONS: { label: string; value: Companions }[] = [
  { label: 'Solo', value: 'solo' }, { label: 'En pareja', value: 'pareja' }, { label: 'Con amigos', value: 'amigos' }, { label: 'En familia', value: 'familia' },
]
export const PACES: { label: string; value: Pace }[] = [
  { label: 'Tranquilo', value: 'tranquilo' }, { label: 'Equilibrado', value: 'equilibrado' }, { label: 'Intenso', value: 'intenso' },
]
export const INTERESTS: { label: string; value: Interest }[] = [
  { label: 'Cultura', value: 'cultura' }, { label: 'Naturaleza', value: 'naturaleza' }, { label: 'Gastronomía', value: 'gastronomia' },
  { label: 'Nocturno', value: 'nocturno' }, { label: 'Deporte', value: 'deporte' }, { label: 'Mercadillos', value: 'mercadillos' },
]

/** El agente pregunta solo lo que falta, como máximo 2 preguntas. */
export function missingQuestions(p: Preferences): Question[] {
  const q: Question[] = []
  if (!p.companions) q.push({ key: 'companions', text: '¿Con quién vas a hacer el plan?', options: COMPANIONS })
  if (p.interests.length === 0 && !p.mood.trim()) q.push({ key: 'interests', text: '¿Qué te apetece más este finde?', options: INTERESTS })
  if (!p.pace) q.push({ key: 'pace', text: '¿Qué ritmo te va mejor?', options: PACES.map((x) => ({ ...x, label: { tranquilo: 'Tranquilo, sin prisas', equilibrado: 'Equilibrado', intenso: 'Intenso, aprovechar al máximo' }[x.value] })) })
  return q.slice(0, 2)
}

export function greeting(p: Preferences) {
  const mood = p.mood.trim()
  return mood ? `¡Genial! Me apunto lo de "${mood.length > 60 ? mood.slice(0, 60) + '…' : mood}". Solo un par de cosas para afinar.` : '¡Vamos a por ese planazo! Un par de preguntas rápidas.'
}

const pick = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)]
export function surprise(base: Preferences): Preferences {
  const interests = [...INTERESTS].sort(() => Math.random() - 0.5).slice(0, 2).map((x) => x.value)
  return {
    ...base, companions: base.companions ?? pick(COMPANIONS).value, pace: base.pace ?? 'equilibrado', interests: base.interests.length ? base.interests : interests,
    mood: base.mood || pick(['Quiero descubrir algo nuevo', 'Me apetece desconectar', 'Quiero un día con energía', 'Me apetece inspirarme']),
  }
}

export interface GenResult { it: Itinerary; message: string }

/** Si la función no está desplegada o no tiene clave, se deja de intentar en esta visita (sin esperas extra). */
let aiUnavailable = false
const AI_TIMEOUT_MS = 60_000

/** Genera el plan con IA (Edge Function generate-plan, la clave vive en el servidor); si falla, planificador local. */
export async function generatePlan(prefs: Preferences): Promise<GenResult> {
  // Activa por defecto; VITE_AI_FUNCTION=0 la apaga. La función solo atiende a personas con sesión.
  if (supabase && import.meta.env.VITE_AI_FUNCTION !== '0' && !aiUnavailable) {
    const { data: { session } } = await supabase.auth.getSession()
    if (session) {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS)
      try {
        const { data, error } = await supabase.functions.invoke('generate-plan', { body: { prefs, disliked: dislikedPlaceIds().slice(0, 200) }, signal: ctrl.signal } as never)
        if (!error && data?.slots?.length) {
          const it = fromAI(prefs, data.slots)
          if (it.slots.length) return { it, message: data.message ?? '¡Aquí tienes tu plan!' }
        }
        const status = (error as { context?: { status?: number } } | null)?.context?.status
        if (status === 404 || status === 503) aiUnavailable = true // sin desplegar o sin ANTHROPIC_API_KEY
        if (error) {
          // El cuerpo trae el motivo (p. ej. {"error":"LLM_ERROR","status":400,"type":"invalid_request_error"}): ayuda a diagnosticar.
          const body = await (error as { context?: Response }).context?.text?.().catch(() => '')
          console.warn('[Planazo] IA no disponible, uso el planificador local', status ?? '', body || String(error))
        } else if (data) console.warn('[Planazo] IA sin paradas válidas, uso el planificador local', data)
      } catch (e) {
        console.warn('[Planazo] IA no disponible, uso el planificador local', e)
      } finally {
        clearTimeout(t)
      }
    }
  }
  await new Promise((r) => setTimeout(r, 900)) // da tiempo a ver el skeleton
  const it = generateLocal(prefs)
  const n = it.slots.length
  return { it, message: n ? `Te he preparado ${n} paradas cerca unas de otras, dentro de tu presupuesto. Revisa horarios y precios antes de salir.` : 'No he encontrado lugares abiertos con esas condiciones. Prueba a subir el presupuesto o cambiar el día.' }
}

/** Convierte paradas que vienen de la IA (solo lugares conocidos) en slots con traslados a pie. */
export function slotsFromRaw(raw: Omit<Slot, 'id' | 'travel_min_from_prev'>[]): Slot[] {
  const valid = raw.filter((s) => getPlace(s.place_id))
  return valid.map((s, i) => {
    const prev = valid[i - 1]
    const p = getPlace(s.place_id)!
    const travel = prev && prev.day === s.day ? walkMinutes(distanceKm(getPlace(prev.place_id)!, p)) : null
    return { ...s, id: uid(), title: p.name, duration_min: s.duration_min || toMin(s.end_time) - toMin(s.start_time), travel_min_from_prev: travel }
  })
}

function fromAI(prefs: Preferences, raw: Omit<Slot, 'id' | 'travel_min_from_prev'>[]): Itinerary {
  const slots = slotsFromRaw(raw)
  return { id: uid(), title: titleFor(prefs, townOf(slots)), prefs, slots, created_at: new Date().toISOString(), status: 'draft', share_slug: null, is_public: false, source: 'ia' }
}

export const placesCount = PLACES.length
