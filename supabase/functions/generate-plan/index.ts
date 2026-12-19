// Supabase Edge Function: generate-plan
// Llama a Claude con salida JSON estricta. El agente SOLO puede elegir lugares de la tabla `places`,
// que se le pasan filtrados por intereses, día y precio.
// Secretos necesarios: ANTHROPIC_API_KEY (supabase secrets set ANTHROPIC_API_KEY=...).
import Anthropic from 'npm:@anthropic-ai/sdk@1.8.0'
import { zodOutputFormat } from 'npm:@anthropic-ai/sdk@1.8.0/helpers/zod'
import { z } from 'npm:zod@4'
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SlotSchema = z.object({
  day: z.enum(['sat', 'sun']),
  start_time: z.string().describe('HH:MM'),
  end_time: z.string().describe('HH:MM'),
  place_id: z.string().describe('id exacto de la lista de lugares'),
  title: z.string(),
  reason: z.string().describe('Una frase: por qué encaja con lo que pidió la persona'),
  est_cost: z.number().describe('Coste estimado por persona en euros'),
  duration_min: z.number(),
  verify_note: z.string(),
})
const PlanSchema = z.object({ slots: z.array(SlotSchema), message: z.string().describe('Mensaje breve y cercano para la persona') })

type Day = 'sat' | 'sun'
interface Prefs {
  day: Day | 'both'; companions: string | null; budget: number; pace: string | null; interests: string[]; mood: string
  constraints: { cheaper?: boolean; calmer?: boolean; rain?: boolean; avoidNeighborhoods?: string[]; startTime?: string; endTime?: string; origin?: { label: string; lat: number; lng: number } }
}
interface Place {
  id: string; name: string; category: string; neighborhood: string; lat: number; lng: number; price_level: number; avg_cost_eur: number
  avg_duration_min: number; opening_hours: Partial<Record<Day, [string, string]>>; indoor: boolean; tags: string[]
}
/** Media de reseñas de un sitio (tabla place_ratings, migración 0006). */
interface Rating { n: number; avg: number; bayes: number; tag_counts: Record<string, number> }
const TAG_LABEL: Record<string, string> = {
  vistas: 'buenas vistas', ambiente: 'buen ambiente', ninos: 'ideal con niños', tranquilo: 'tranquilo', 'calidad-precio': 'buena calidad-precio',
  repetiria: 'repetiría', colas: 'colas largas', caro: 'caro para lo que es', ruido: 'mucho ruido',
}
/** «4,6 (38): buenas vistas, colas largas». Solo con 3 reseñas o más: con menos no dice nada fiable. */
function ratingNote(r: Rating | undefined) {
  if (!r || r.n < 3) return undefined
  const top = Object.entries(r.tag_counts ?? {}).filter(([, c]) => c / r.n >= 0.25).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => TAG_LABEL[t]).filter(Boolean)
  return `${Number(r.avg).toFixed(1).replace('.', ',')} de 5 (${r.n} reseñas)${top.length ? ': ' + top.join(', ') : ''}`
}

const SYSTEM = `Eres el agente de Planazo, un planificador de fines de semana en Madrid.
Reglas:
- Responde en español, con tono cercano y breve.
- Elige SOLO lugares de la lista recibida y usa su "id" exacto en place_id. Nunca inventes lugares.
- Ordena las paradas por proximidad para minimizar los traslados a pie y deja tiempo de traslado entre paradas.
- Respeta el presupuesto por persona (la suma de est_cost no lo supera) y el horario de apertura de cada lugar ese día.
- Si la franja de comida (13:30-15:00) cae dentro del plan, incluye una parada para comer.
- Nunca afirmes disponibilidad, precios ni horarios en tiempo real: son estimaciones. verify_note recuerda confirmarlos.
- No reservas ni compras nada: solo recomiendas y organizas.
- reason es una sola frase que explica por qué la parada encaja con lo que pidió la persona.
- Algunos lugares traen "resenas" (media de valoraciones de personas de Planazo). A igualdad de encaje, prefiere los mejor valorados y ten en cuenta lo que destacan (p. ej. colas, ideal con niños). No inventes valoraciones.
- Los lugares con la etiqueta "por-confirmar" tienen sesiones y precio sin comprobar: si eliges uno, dilo en "reason" (mirar la cartelera antes de ir).
- Si "Cómo quiere sentirse" pide cine, teatro, títeres, magia, bolos, escape room o atracciones, incluye un sitio de esa categoría o etiqueta si encaja en horario y presupuesto.`

function candidates(places: Place[], p: Prefs, ratings: Map<string, Rating> = new Map(), disliked: Set<string> = new Set()): Place[] {
  const days: Day[] = p.day === 'both' ? ['sat', 'sun'] : [p.day]
  const avoid = new Set(p.constraints.avoidNeighborhoods ?? [])
  const budget = p.budget * (p.constraints.cheaper ? 0.6 : 1)
  const wishes = WISHES.filter(([re]) => re.test(p.mood)).map(([, tag]) => tag) // "llévanos al cine", "algo de magia"...
  // Solo lugares cerca del punto de salida (o del centro): así un plan en Madrid no mezcla pueblos de las escapadas, y una escapada se queda en su pueblo.
  const from = p.constraints.origin ?? SOL
  return places
    .filter((x) => kmBetween(from, x) <= 14 && !disliked.has(x.id)) // lo que la persona valoró con 1-2 estrellas no se le vuelve a proponer
    .filter((x) => inSeason(x.tags) && days.some((d) => x.opening_hours?.[d]) && x.avg_cost_eur <= budget && !avoid.has(x.neighborhood))
    .filter((x) => !p.constraints.rain || x.indoor || x.category === 'restaurante' || x.category === 'bar')
    .map((x) => ({ x, s: p.interests.filter((i) => x.tags.includes(i)).length * 2 + (p.companions && x.tags.includes(p.companions) ? 1 : 0) + (FOOD.has(x.category) ? 1 : 0) + ratingBoost(ratings.get(x.id)) + (wishes.some((w) => x.tags.includes(w)) ? 4 : 0) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 30)
    .map(({ x }) => x)
}
const FOOD = new Set(['restaurante', 'bar', 'mercado', 'cafetería'])
const inSeason = (tags: string[] = []) => { // 'temporada-6-9' = de junio a septiembre
  const t = tags.find((x) => x.startsWith('temporada-'))?.split('-')
  if (!t) return true
  const m = new Date().getMonth() + 1, from = Number(t[1]), to = Number(t[2])
  return from <= to ? m >= from && m <= to : m >= from || m <= to
}
/** Deseos concretos de ocio en "cómo quiere sentirse" → etiqueta de los lugares (igual que en src/lib/planner.ts). */
const WISHES: [RegExp, string][] = [
  [/t[ií]teres|marioneta/i, 'titeres'], [/teatro|t[ií]teres|musical|espect[aá]culo|circo/i, 'espectaculo'], [/\bcine\b|peli/i, 'cine'], [/magia|mago/i, 'magia'],
  [/bolos|bolera/i, 'bolos'], [/escape|enigma/i, 'escape'], [/atracci|parque tem[aá]tico|monta[nñ]a rusa|warner/i, 'atracciones'],
  [/animal|zoo|acuario/i, 'animales'], [/niñ|peque|hij|crí?os/i, 'niños'],
]
/** Media bayesiana (prior 3,8): entre -1,5 y +1,5 puntos al elegir candidatos. */
const ratingBoost = (r: Rating | undefined) => r ? Math.max(-1.5, Math.min(1.5, (Number(r.bayes) - 3.8) * 1.5)) : 0
const SOL = { lat: 40.4169, lng: -3.7035 }
function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

/** Clave pública del proyecto: la nueva (SUPABASE_PUBLISHABLE_KEYS) si existe; si no, la antigua (SUPABASE_ANON_KEY)
 *  o la que manda el navegador en la cabecera apikey. Con las claves antiguas desactivadas, SUPABASE_ANON_KEY no sirve. */
function publicKey(req: Request): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>
    const k = keys.default ?? Object.values(keys)[0]
    if (k) return k
  } catch { /* formato inesperado: se usa la siguiente opción */ }
  return Deno.env.get('SUPABASE_ANON_KEY') || req.headers.get('apikey') || ''
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  try {
    // Solo personas con sesión: evita que cualquiera gaste la clave de la IA llamando a la función.
    const sb = createClient(Deno.env.get('SUPABASE_URL')!, publicKey(req))
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: auth, error: authError } = token ? await sb.auth.getUser(token) : { data: { user: null }, error: null }
    if (!auth.user) {
      console.warn('generate-plan: sin sesión válida', token ? authError?.message ?? 'token rechazado' : 'sin token')
      return json({ error: 'LOGIN_REQUIRED' }, 401)
    }

    const { prefs, disliked: rawDisliked } = (await req.json()) as { prefs: Prefs; disliked?: unknown }
    const disliked = new Set(Array.isArray(rawDisliked) ? rawDisliked.filter((x): x is string => typeof x === 'string').slice(0, 200) : [])
    prefs.mood = String(prefs.mood ?? '').slice(0, 500)
    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!apiKey) { console.error('generate-plan: falta el secreto ANTHROPIC_API_KEY'); return json({ error: 'NO_LLM_KEY' }, 503) }

    const { data, error } = await sb.from('places').select('id,name,category,neighborhood,lat,lng,price_level,avg_cost_eur,avg_duration_min,opening_hours,indoor,tags')
    if (error) throw error
    // Medias de reseñas: si la tabla aún no existe (sin la migración 0006), se sigue sin ellas.
    const { data: rated, error: ratingsError } = await sb.from('place_ratings').select('place_id,n,avg,bayes,tag_counts').limit(5000)
    if (ratingsError) console.warn('generate-plan: sin medias de reseñas', ratingsError.message)
    const ratings = new Map(((rated ?? []) as (Rating & { place_id: string })[]).map((r) => [r.place_id, r]))
    let list = candidates(data as Place[], prefs, ratings, disliked)
    if (list.length < 6) list = candidates(data as Place[], prefs, ratings) // si quitar lo suspendido deja muy pocos, se ignora
    const stops = prefs.constraints.calmer || prefs.pace === 'tranquilo' ? 3 : prefs.pace === 'intenso' ? 5 : 4

    const user = `Preferencias:
- Día: ${prefs.day === 'both' ? 'sábado y domingo (reparte las paradas entre los dos)' : prefs.day === 'sat' ? 'sábado' : 'domingo'}
- Compañía: ${prefs.companions ?? 'sin especificar'}
- Presupuesto por persona: ${Math.round(prefs.budget * (prefs.constraints.cheaper ? 0.6 : 1))} €
- Ritmo: ${prefs.constraints.calmer ? 'tranquilo' : prefs.pace ?? 'equilibrado'} → unas ${stops} paradas${prefs.day === 'both' ? ' por día' : ''}
- Intereses: ${prefs.interests.join(', ') || 'sorpréndeme'}
- Cómo quiere sentirse: ${prefs.mood || 'sin especificar'}
- Horario: desde ${prefs.constraints.startTime ?? '10:30'} hasta ${prefs.constraints.endTime ?? '22:00'}
${prefs.constraints.rain ? '- Puede llover: prioriza sitios a cubierto.\n' : ''}${prefs.constraints.origin ? `- Sale desde: ${prefs.constraints.origin.label} (${prefs.constraints.origin.lat.toFixed(4)}, ${prefs.constraints.origin.lng.toFixed(4)})\n` : ''}
Lugares disponibles (JSON; opening_hours por día sat/sun, coste en € por persona):
${JSON.stringify(list.map((x) => ({ id: x.id, name: x.name, cat: x.category, barrio: x.neighborhood, lat: x.lat, lng: x.lng, coste: x.avg_cost_eur, min: x.avg_duration_min, horario: x.opening_hours, cubierto: x.indoor, tags: x.tags, resenas: ratingNote(ratings.get(x.id)) })))}`

    const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 110_000 })
    const t0 = Date.now()
    const res = await client.beta.messages.parse({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: zodOutputFormat(PlanSchema) },
      system: SYSTEM,
      messages: [{ role: 'user', content: user }],
    })
    console.log(`generate-plan: ${res.model} ${res.stop_reason} en ${Date.now() - t0} ms, ${res.usage.output_tokens} tokens de salida`)
    if (res.stop_reason === 'refusal' || !res.parsed_output) {
      console.error('generate-plan: sin plan', res.stop_reason)
      return json({ error: 'NO_PLAN', stop_reason: res.stop_reason }, 502)
    }

    // Validación: solo ids de la tabla, sin repetidos.
    const ids = new Set(list.map((x) => x.id))
    const seen = new Set<string>()
    const slots = res.parsed_output.slots.filter((s) => ids.has(s.place_id) && !seen.has(s.place_id) && seen.add(s.place_id))
    if (!slots.length) {
      console.error('generate-plan: ningún place_id válido', res.parsed_output.slots.map((x) => x.place_id))
      return json({ error: 'NO_PLAN', reason: 'INVALID_PLACES' }, 502)
    }
    return json({ slots, message: res.parsed_output.message, source: 'ia' })
  } catch (e) {
    console.error('generate-plan: error', e)
    // Errores de la API de Anthropic: se devuelve solo el tipo (sin el mensaje completo) para poder diagnosticar desde la consola.
    if (e instanceof Anthropic.APIError) {
      const msg = String(e.message ?? '')
      return json({ error: 'LLM_ERROR', status: e.status ?? null, type: (e.error as { error?: { type?: string } } | undefined)?.error?.type ?? e.name, credit: /credit balance/i.test(msg) }, 502)
    }
    return json({ error: 'INTERNAL' }, 500) // el detalle queda en los logs, no se envía al navegador
  }
})
