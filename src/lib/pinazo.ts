/**
 * Pinazo, el asistente conversacional de Planazo.
 * - Con sesión y la Edge Function `pinazo-chat` desplegada: responde Claude (la clave vive en el servidor).
 * - Si no (modo demo, sin sesión, sin cupo o la IA falla): asistente básico local que entiende
 *   las peticiones más comunes ("llueve", "más barato", "con niños", "quita el museo"...) con el planificador local.
 */
import { slotsFromRaw } from './agent'
import { getPlace, inSeason, PLACES, unconfirmed } from './places'
import { adjustGlobal, alternativesFor, generateLocal, removeSlot, replaceSlot, retime, titleFor, totalCost, townOf, type GlobalAdjust } from './planner'
import { supabase } from './supabase'
import type { Companions, Day, Itinerary, Pace, Preferences } from './types'
import { DAY_LABEL, distanceKm, euros } from './utils'
import { dateFor, dayWx, wxLabel, type Forecast } from './weather'

export interface ChatMsg { role: 'user' | 'assistant'; text: string; change?: string; source?: 'ia' | 'local'; at?: number }
export interface PinazoReply { text: string; next?: Itinerary; change?: string; suggestions: string[]; source: 'ia' | 'local'; notice?: string }

export const PINAZO_OPEN = 'pinazo:open'
/** Abre el chat de Pinazo desde cualquier sitio, opcionalmente con una pregunta. */
export const openPinazo = (q?: string) => window.dispatchEvent(new CustomEvent(PINAZO_OPEN, { detail: q }))

export const STARTERS_PLAN = ['Empieza a llover', 'Hazlo más barato', 'Vamos con niños', '¿Qué incluye Premium?']
export const STARTERS_HELP = ['¿Qué incluye Premium?', '¿Cómo guardo un plan?', '¿Cómo comparto un plan?']

export function welcome(it?: Itinerary | null) {
  return it
    ? '¡Hola! Soy Pinazo 📍 Cuéntame qué quieres cambiar de tu plan (que llueve, que vais con niños, otro presupuesto, quitar una parada...) y lo reajusto. También resuelvo dudas de la app.'
    : '¡Hola! Soy Pinazo 📍 Pregúntame lo que quieras sobre Planazo o Premium. Y si quieres un plan, dale a «Crear plan» y te lo preparo.'
}

/** Resumen del tiempo de los días del plan, para que Pinazo lo tenga en cuenta. */
export function weatherSummary(it: Itinerary | null | undefined, f: Forecast | null | undefined): string | null {
  if (!f) return null
  const days: Day[] = !it ? ['sat', 'sun'] : it.prefs.day === 'both' ? ['sat', 'sun'] : [it.prefs.day]
  const parts = days.map((d) => {
    const w = dayWx(f, dateFor(d))
    return w ? `${DAY_LABEL[d].toLowerCase()} ${wxLabel(w.code).toLowerCase()}, ${Math.round(w.min)}-${Math.round(w.max)} °C, lluvia ${w.rainProb ?? 0}%` : null
  }).filter(Boolean)
  return parts.length ? parts.join('; ') : null
}

/** Si la IA no está disponible en esta visita (sin desplegar o sin clave), no se vuelve a intentar. */
let aiUnavailable = false
const TIMEOUT_MS = 45_000

interface AIResponse {
  reply: string; change: 'none' | 'update_plan'
  slots: { day: Day; start_time: string; end_time: string; place_id: string; reason: string; est_cost: number; duration_min: number }[]
  prefs: { budget: number | null; companions: Companions | null; pace: Pace | null; rain: boolean | null; start_time: string | null; end_time: string | null }
  suggestions: string[]; remaining: number | null
}

export async function askPinazo(history: ChatMsg[], it: Itinerary | null, weather: string | null, traffic: string | null = null): Promise<PinazoReply> {
  const text = history[history.length - 1]?.text ?? ''
  let notice: string | undefined
  if (supabase && import.meta.env.VITE_AI_FUNCTION !== '0' && !aiUnavailable) {
    const { data: { session } } = await supabase.auth.getSession()
    if (session) {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
      try {
        const body = {
          messages: history.slice(-12).map((m) => ({ role: m.role, content: m.text })),
          plan: it ? { title: it.title, prefs: it.prefs, slots: it.slots.map((s) => ({ day: s.day, start_time: s.start_time, end_time: s.end_time, place_id: s.place_id, est_cost: s.est_cost })) } : null,
          weather,
          traffic,
          today: new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' }),
        }
        const { data, error } = await supabase.functions.invoke('pinazo-chat', { body, signal: ctrl.signal } as never)
        if (!error && data?.reply) return fromAI(data as AIResponse, it)
        const status = (error as { context?: { status?: number } } | null)?.context?.status
        if (status === 404 || status === 503) aiUnavailable = true
        if (status === 429) notice = 'Has usado todos los mensajes con IA de hoy. Sigo ayudándote en modo básico hasta mañana.'
        console.warn('[Pinazo] IA no disponible, uso el asistente básico', status ?? '', error ?? data)
      } catch (e) {
        console.warn('[Pinazo] IA no disponible, uso el asistente básico', e)
      } finally {
        clearTimeout(t)
      }
    }
  }
  await new Promise((r) => setTimeout(r, 450)) // que se vea que Pinazo "escribe"
  return { ...localReply(text, it, weather, traffic), notice }
}

function fromAI(d: AIResponse, it: Itinerary | null): PinazoReply {
  const base = { text: d.reply, suggestions: d.suggestions ?? [], source: 'ia' as const }
  if (!it) return base
  const prefs = patchPrefs(it.prefs, d.prefs)
  if (d.change !== 'update_plan' || !d.slots?.length) {
    // Solo cambian preferencias (p. ej. presupuesto) sin tocar paradas: se guardan igualmente.
    return JSON.stringify(prefs) === JSON.stringify(it.prefs) ? base : { ...base, next: { ...it, prefs }, change: 'Preferencias actualizadas' }
  }
  const slots = slotsFromRaw(d.slots.map((s) => ({ ...s, title: '', verify_note: 'Estimación: confirma horario y precio antes de ir.' })))
  if (!slots.length) return base
  const days = [...new Set(slots.map((s) => s.day))]
  const nextPrefs: Preferences = { ...prefs, day: days.length > 1 ? 'both' : days[0] }
  const next = retime({ ...it, prefs: nextPrefs, slots, title: titleFor(nextPrefs, townOf(slots)), source: 'ia' })
  return { ...base, next, change: describeChange(it, next) }
}

function patchPrefs(p: Preferences, x: AIResponse['prefs'] | undefined): Preferences {
  if (!x) return p
  return {
    ...p,
    budget: x.budget ?? p.budget,
    companions: x.companions ?? p.companions,
    pace: x.pace ?? p.pace,
    constraints: {
      ...p.constraints,
      ...(x.rain != null ? { rain: x.rain } : {}),
      ...(x.start_time ? { startTime: x.start_time } : {}),
      ...(x.end_time ? { endTime: x.end_time } : {}),
    },
  }
}

/** "Museo del Prado → Mercado de San Miguel", "Quitada: ...", "Añadida: ..." o un resumen de coste. */
export function describeChange(a: Itinerary, b: Itinerary): string {
  const before = a.slots.map((s) => s.place_id), after = b.slots.map((s) => s.place_id)
  const out = before.filter((x) => !after.includes(x)).map((x) => getPlace(x)?.name ?? '')
  const inn = after.filter((x) => !before.includes(x)).map((x) => getPlace(x)?.name ?? '')
  const cost = totalCost(a) !== totalCost(b) ? ` · ${euros(totalCost(a))} → ${euros(totalCost(b))}` : ''
  if (out.length === 1 && inn.length === 1) return `${out[0]} → ${inn[0]}${cost}`
  if (out.length === 0 && inn.length === 1) return `Añadida: ${inn[0]}${cost}`
  if (out.length === 1 && inn.length === 0) return `Quitada: ${out[0]}${cost}`
  if (!out.length && !inn.length) return before.join() === after.join() ? `Horario ajustado${cost}` : `Orden ajustado${cost}`
  return `${inn.length} paradas nuevas${cost}`
}

// ---------------------------------------------------------------------------------------------
// Asistente básico (sin IA)
// ---------------------------------------------------------------------------------------------
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
const GENERIC = new Set(['museo', 'parque', 'mercado', 'jardin', 'jardines', 'plaza', 'palacio', 'real', 'nacional', 'casa', 'madrid', 'del', 'de', 'la', 'las', 'los', 'el', 'tour', 'estadio', 'cafe', 'bodega', 'taberna', 'mirador', 'lago', 'templo'])
const ORDINALS: [RegExp, (n: number) => number][] = [
  [/primer[ao]?\b/, () => 0], [/segund[ao]\b/, () => 1], [/tercer[ao]?\b/, () => 2], [/cuart[ao]\b/, () => 3], [/quint[ao]\b/, () => 4], [/ultim[ao]\b/, (n) => n - 1],
]

/** Parada a la que se refiere el texto: por nombre ("el Prado", "san miguel") o por posición ("la segunda"). */
function findSlot(t: string, it: Itinerary) {
  const scored = it.slots.map((s) => {
    const words = norm(getPlace(s.place_id)?.name ?? '').split(/[^a-z0-9ñ]+/).filter((w) => w.length > 2 && !GENERIC.has(w))
    return { s, hits: words.filter((w) => new RegExp(`\\b${w}\\b`).test(t)).length }
  }).filter((x) => x.hits > 0).sort((a, b) => b.hits - a.hits)
  if (scored[0]) return scored[0].s
  for (const [re, idx] of ORDINALS) if (re.test(t)) return it.slots[idx(it.slots.length)]
  // Por categoría: "el museo", "el restaurante", "la comida"
  const cat = /museo/.test(t) ? 'museo' : /restaurante|comida|comer/.test(t) ? 'restaurante' : /mercado/.test(t) ? 'mercado' : /parque/.test(t) ? 'parque' : /teatro|titere/.test(t) ? 'teatro' : /\bcine\b/.test(t) ? 'cine' : /bolera|bolos/.test(t) ? 'bolera' : null
  return cat ? it.slots.find((s) => norm(getPlace(s.place_id)?.category ?? '').includes(cat)) : undefined
}

function adjust(it: Itinerary, k: GlobalAdjust): Itinerary | null {
  const tries = k === 'cheaper' ? [0, 1, 2, 3, 4, 5].map((i) => adjustGlobal(it, k, Date.now() + i * 101)) : [adjustGlobal(it, k)]
  const next = tries.filter((x) => x.slots.length).sort((a, b) => totalCost(a) - totalCost(b))[0]
  if (!next) return null
  if (k === 'cheaper' && totalCost(next) >= totalCost(it)) return null
  return next
}
const regen = (it: Itinerary, prefs: Preferences): Itinerary | null => {
  const n = generateLocal(prefs)
  return n.slots.length ? { ...it, prefs, slots: n.slots, title: n.title, source: 'local' } : null
}

const SOL = { lat: 40.4169, lng: -3.7035 }
const WISHES: [RegExp, string, string][] = [
  [/\bcine\b|\bcines\b|peli/, 'una sesión de cine', 'cine'],
  [/titere|marioneta/, 'un teatro de títeres', 'titeres'],
  [/teatro|musical|circo/, 'un teatro', 'espectaculo'],
  [/magia|mago/, 'un espectáculo de magia', 'magia'],
  [/bolos|bolera/, 'una bolera', 'bolos'],
  [/escape room|\bescape\b/, 'un escape room', 'escape'],
  [/atraccion|parque tematico|montana rusa|warner/, 'un parque de atracciones', 'atracciones'],
  [/acuatico|tobogan|piscina de olas/, 'un parque acuático', 'agua'],
  [/\bzoo\b|acuario|safari|animales/, 'un sitio con animales', 'animales'],
]

const FAQ: [RegExp, string, string[]][] = [
  [/premium|suscrip|pagar|precio de la app|cuanto cuesta|de pago|tarifa/, 'Premium costará 4,99 €/mes (precio provisional) e incluye planes guardados ilimitados, planes de fin de semana completo e ideas nuevas cada viernes, sin permanencia. Aún no se cobra: en Precios puedes pulsar «Quiero Premium» para apuntarte, sin tarjeta.', ['¿Qué incluye Gratis?', '¿Cómo guardo un plan?']],
  [/cancel|permanencia|darme de baja|baja\b/, 'Sí: Premium será una suscripción mensual sin permanencia, así que podrás cancelar cuando quieras. Y ahora mismo no se cobra nada.', ['¿Qué incluye Premium?']],
  [/cuenta|registr|contrasena|iniciar sesion|entrar\b/, 'Crea tu cuenta gratis con email y contraseña en «Entrar». Con ella guardas planes y los ves desde cualquier dispositivo. Si olvidas la contraseña, puedes recuperarla desde la misma pantalla.', ['¿Cómo guardo un plan?']],
  [/como funciona|que es planazo|que haces|para que sirves|quien eres/, 'Me dices cómo quieres sentirte este finde, con quién vas y cuánto quieres gastar, y te propongo un plan con paradas cercanas, horarios, mapa y tiempo. Luego lo ajustamos hablando.', ['¿Qué incluye Premium?']],
  [/(plan|version|modo) (gratis|free)|incluye gratis|es gratis|gratuit/, 'Con Gratis puedes crear planes, ver mapa y tiempo, explorar zonas y escapadas, compartir y guardar hasta 3 planes.', ['¿Qué incluye Premium?']],
  [/guard/, 'Pulsa «Guardar» arriba del plan y lo tendrás en Mis planes. En Gratis puedes guardar hasta 3.', ['¿Cómo comparto un plan?']],
  [/compart|enlace|whatsapp|envi/, 'Pulsa «Compartir»: crea un enlace de solo lectura que puedes mandar por WhatsApp o copiar. Quien lo abra no necesita cuenta.', ['¿Cómo guardo un plan?']],
  [/reserv|entradas|comprar/, 'No reservo ni compro nada: te propongo y organizo el plan. Los precios y horarios son estimaciones, confírmalos en la web de cada sitio antes de ir.', []],
  [/deshac|volver atras|como estaba/, 'Arriba del plan tienes el botón «Deshacer» para volver al paso anterior. También aparece debajo de cada cambio que hago aquí.', []],
]

export function localReply(raw: string, it: Itinerary | null, weather: string | null = null, traffic: string | null = null): Omit<PinazoReply, 'notice'> {
  const t = norm(raw)
  const ok = (text: string, next: Itinerary | null, fail: string, suggestions: string[] = []): Omit<PinazoReply, 'notice'> =>
    next && it ? { text, next, change: describeChange(it, next), suggestions, source: 'local' } : { text: fail, suggestions, source: 'local' }

  for (const [re, answer, sug] of FAQ) if (re.test(t) && !(it && /\b(quita|cambia|pon|anade)\b/.test(t))) return { text: answer, suggestions: sug, source: 'local' }
  if (/^(hola|buenas|hey|que tal|ey)\b/.test(t)) return { text: welcome(it), suggestions: it ? STARTERS_PLAN.slice(0, 3) : STARTERS_HELP, source: 'local' }
  if (/gracias|genial|perfecto|me encanta|guay/.test(t)) return { text: '¡A disfrutar! Si quieres afinar algo más, aquí estoy. 🧡', suggestions: [], source: 'local' }

  // Sin plan: si pide algo concreto (atracciones, cine, zoo...), le digo qué sitios hay
  const want = WISHES.find(([re]) => re.test(t))
  if (!it && want) {
    const names = PLACES.filter((p) => inSeason(p) && (p.opening_hours.sat || p.opening_hours.sun) && p.tags.includes(want[2])).sort((a, b) => distanceKm(SOL, a) - distanceKm(SOL, b)).slice(0, 4).map((p) => p.name)
    if (names.length) return { text: `¡Buena idea! Tienes ${names.slice(0, -1).join(', ')}${names.length > 1 ? ' y ' : ''}${names.at(-1)}. Crea un plan con «Crear plan» y luego dime «quiero ${want[1]}» y lo meto.`, suggestions: [], source: 'local' }
  }
  if (!it) return { text: 'Eso no lo sé responder en modo básico. Puedo ayudarte con Premium, guardar o compartir planes y tu cuenta. Y si quieres un plan, dale a «Crear plan» y luego me pides los cambios que quieras.', suggestions: STARTERS_HELP, source: 'local' }

  if (/trafico|atasco|retencion|carretera|coche|conducir|aparcar|\b(a|m)-?\d/.test(t))
    return { text: traffic ? `${traffic} ${/escapada|sentido|DGT|en tren/i.test(traffic) && /retenci|congesti|tráfico denso|accidente/.test(traffic) ? 'Mi consejo: sal antes o ve en transporte público.' : 'Lo tienes también en el itinerario y se actualiza cada pocos minutos.'}` : 'Ahora mismo no tengo datos de tráfico. Para Madrid uso los sensores del Ayuntamiento y para las escapadas las incidencias de la DGT; vuelve a preguntarme en un rato.', suggestions: ['Empieza a llover', 'Hazlo más barato'], source: 'local' }
  if (/tiempo|clima|calor|frio|temperatura|previsi/.test(t) && !/llov|lluvi|llueve/.test(t))
    return { text: weather ? `Según Open-Meteo: ${weather}. Tienes el detalle por parada en el itinerario. Si se tuerce, dime «empieza a llover» y busco sitios a cubierto.` : 'Tienes el tiempo de cada parada en el itinerario (viene de Open-Meteo). Si se tuerce, dime «empieza a llover» y busco sitios a cubierto.', suggestions: ['Empieza a llover'], source: 'local' }
  if (/llov|lluvi|llueve|mojar|paraguas|chubasc|tormenta/.test(t))
    return ok('¡Paraguas fuera! Te he cambiado el plan a sitios a cubierto (y los de comer, que ya lo son).', adjust(it, 'rain'), 'Tu plan ya está a cubierto casi entero, no encuentro mejores alternativas.', ['Hazlo más barato', 'Más tranquilo'])

  const budget = t.match(/(\d{1,3})\s*(€|euros?|eur)\b/)
  if (budget && /presupuesto|gastar|maximo|como mucho|tenemos|tengo|hasta|euros|€/.test(t)) {
    const b = Math.min(500, Number(budget[1]))
    return ok(`Hecho: ajusto el plan a ${b} € por persona.`, regen(it, { ...it.prefs, budget: b, constraints: { ...it.prefs.constraints, cheaper: false } }), `Con ${b} € no encuentro un plan que encaje. Prueba con un poco más.`, ['Más tranquilo', 'Otra zona'])
  }
  if (/barat|ahorr|caro|econom|menos dinero|pasta|low cost|gratis/.test(t)) {
    const next = adjust(it, 'cheaper')
    return ok(`Listo, más barato: de ${euros(totalCost(it))} a ${next ? euros(totalCost(next)) : ''} por persona.`, next, 'Tu plan ya es de lo más económico que encuentro. 💸', ['Otra zona'])
  }
  // Deseos concretos de ocio: cine, teatro, títeres, magia, bolos, escape room, atracciones (y si vais con niños, plan en familia)
  const wish = WISHES.find(([re]) => re.test(t))
  if (wish) {
    const kids = /\bnin[oa]s?\b|peque|hij|famil|crio|crias|chaval|carrito/.test(t)
    const prefs = { ...it.prefs, mood: `${it.prefs.mood} ${raw}`.trim(), companions: kids ? 'familia' as const : it.prefs.companions }
    const next = regen(it, prefs)
    const hit = next?.slots.map((s) => getPlace(s.place_id)).find((p) => p?.tags.includes(wish[2]))
    const got = !!hit
    return ok(`¡Hecho! He metido ${wish[1]} en el plan${kids ? ' pensando en los peques' : ''}: ${hit?.name}.${hit && unconfirmed(hit) ? ' Sus sesiones y precio están por confirmar: mira la cartelera antes de ir.' : ''}`, got ? next : null, `No encuentro ${wish[1]} que encaje con este plan. Prueba con otro horario o presupuesto.`, ['Vamos con niños', 'Hazlo más barato'])
  }
  if (/niñ|peque|hij|famil|crio|crias|chaval|carrito/.test(t))
    return ok('¡Plan en familia! He buscado sitios pensados para peques y a un ritmo más cómodo.', regen(it, { ...it.prefs, companions: 'familia', interests: it.prefs.interests }), 'No encuentro un plan familiar con estas condiciones. Prueba a subir un poco el presupuesto.', ['Empieza a llover', 'Más tranquilo'])
  if (/pareja|romant|cita/.test(t))
    return ok('Modo pareja activado 💛: sitios con encanto y buen rollo para dos.', regen(it, { ...it.prefs, companions: 'pareja' }), 'No encuentro un plan en pareja con estas condiciones.', [])
  if (/amig|colegas|grupo/.test(t))
    return ok('¡Con amigos! Te propongo sitios para compartir y algo más de marcha.', regen(it, { ...it.prefs, companions: 'amigos' }), 'No encuentro un plan con amigos con estas condiciones.', [])

  const at = t.match(/(?:empez\w*|salir|salimos|desde)\s+(?:a\s+)?las\s+(\d{1,2})(?:[:.](\d{2}))?/)
  if (at) {
    const h = Math.min(20, Math.max(7, Number(at[1]))), m = at[2] ?? '00'
    const startTime = `${String(h).padStart(2, '0')}:${m}`
    return ok(`Perfecto, empezamos a las ${startTime}.`, regen(it, { ...it.prefs, constraints: { ...it.prefs.constraints, startTime } }), 'No encuentro un plan que empiece a esa hora.', [])
  }
  const until = t.match(/(?:acabar|terminar|volver|hasta)\s+(?:a\s+|antes de\s+)?las\s+(\d{1,2})(?:[:.](\d{2}))?/)
  if (until) {
    const h = Math.min(23, Math.max(12, Number(until[1]))), endTime = `${String(h).padStart(2, '0')}:${until[2] ?? '00'}`
    return ok(`Hecho: terminamos antes de las ${endTime}.`, regen(it, { ...it.prefs, constraints: { ...it.prefs.constraints, endTime } }), 'No encuentro un plan que acabe a esa hora.', [])
  }

  const slot = findSlot(t, it)
  if (slot && /quita|elimina|borra|sin\b|fuera|no quiero|sobra/.test(t)) {
    const name = getPlace(slot.place_id)!.name
    return ok(`Fuera ${name}. He reajustado las horas del resto.`, removeSlot(it, slot.id), '', ['Añade algo para comer'])
  }
  if (slot && /cambi|otro|otra|sustitu|no me (gusta|apetece|convence)|alternativ|en vez/.test(t)) {
    const alt = alternativesFor(it, slot.id)[0]
    const name = getPlace(slot.place_id)!.name
    return ok(alt ? `Cambio ${name} por ${alt.name}, que queda cerca y encaja en tu presupuesto.` : '', alt ? replaceSlot(it, slot.id, alt.id) : null, `No encuentro una alternativa cerca para ${name} a esa hora. ¿La quito?`, alt ? ['Otra opción', 'Deshazlo'] : [`Quita ${name}`])
  }
  if (!slot && /quita|elimina|borra|cambi|sustitu/.test(t)) {
    const named = PLACES.find((p) => { const w = norm(p.name).split(/[^a-z0-9ñ]+/).filter((x) => x.length > 3 && !GENERIC.has(x)); return w.length > 0 && w.every((x) => t.includes(x)) })
    if (named) return { text: `${named.name} no está en tu plan ahora mismo. Estas son tus paradas: ${it.slots.map((s) => getPlace(s.place_id)?.name).join(', ')}.`, suggestions: [], source: 'local' }
  }
  if (/otra zona|otro barrio|otra parte|lejos|distinto barrio/.test(t))
    return ok('Te propongo otros barrios para variar.', adjust(it, 'zone'), 'No encuentro otra zona con estas condiciones.', [])
  if (/tranquil|cansad|relaj|sin prisa|menos paradas|despacio|agobi/.test(t))
    return ok('Bajamos el ritmo: menos paradas y más tiempo en cada una.', adjust(it, 'calmer'), 'Tu plan ya va a un ritmo tranquilo.', [])
  if (/mas paradas|intens|aprovechar|mas cosas/.test(t))
    return ok('¡A tope! Más paradas para aprovechar el día.', regen(it, { ...it.prefs, pace: 'intenso', constraints: { ...it.prefs.constraints, calmer: false } }), 'No encuentro más paradas que encajen.', [])
  if (/comer|comida|hambre|almorz|tapas|cenar|cena/.test(t) && !it.slots.some((s) => ['restaurante', 'bar', 'mercado'].includes(getPlace(s.place_id)?.category ?? '')))
    return ok('Añado una parada para comer.', regen(it, { ...it.prefs, interests: [...new Set([...it.prefs.interests, 'gastronomia' as const])] }), 'No encuentro dónde comer que encaje.', [])
  if (/otra opcion|otro plan|sorprend|diferente|cambialo todo|nuevo plan/.test(t))
    return ok('¡Ahí va otra propuesta con tus mismas preferencias!', regen(it, it.prefs), 'No encuentro otra propuesta distinta.', [])

  return {
    text: 'Ahora mismo estoy en modo básico y entiendo cosas como «empieza a llover», «hazlo más barato», «vamos con niños», «quita el Prado», «cambia la comida» o «empezamos a las 11». ¿Probamos?',
    suggestions: STARTERS_PLAN.slice(0, 3),
    source: 'local',
  }
}
