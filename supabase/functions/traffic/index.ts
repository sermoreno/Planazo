// Supabase Edge Function: traffic
// Proxy de tráfico en tiempo real con datos abiertos y gratuitos (sin clave):
// - src=madrid → sensores del Ayuntamiento de Madrid (informo.madrid.es/informo/tmadrid/pm.xml, cada ~5 min, CC BY 4.0).
//   Devuelve [lat, lng, nivelServicio, carga] por sensor válido. nivelServicio: 0 fluido, 1 lento, 2 retenciones, 3 congestión.
// - src=dgt → incidencias de la DGT en DATEX II v3.7 (nap.dgt.es, cada minuto, CC BY). Filtra las que caen en el
//   corredor entre `from` y `to` (p. ej. Sol → Chinchón) y alrededor del destino.
// Se hace en el servidor porque las fuentes no están pensadas para pedirse desde el navegador (CORS) y el XML de la
// DGT pesa varios MB: aquí se reduce a unos pocos KB. Caché en memoria para no repetir descargas.
// No necesita secretos ni sesión: solo reenvía datos públicos.
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const MADRID_URL = Deno.env.get('TRAFFIC_MADRID_URL') ?? 'https://informo.madrid.es/informo/tmadrid/pm.xml'
const DGT_URL = Deno.env.get('TRAFFIC_DGT_URL') ?? 'https://nap.dgt.es/datex2/v3/dgt/SituationPublication/datex2_v37.xml'

const json = (b: unknown, status = 200, maxAge = 0) => new Response(JSON.stringify(b), {
  status, headers: { ...cors, 'content-type': 'application/json', ...(maxAge ? { 'cache-control': `public, max-age=${maxAge}` } : {}) },
})

// ---------- caché ----------
const cache = new Map<string, { at: number; data: unknown }>()
async function cached<T>(k: string, ttl: number, f: () => Promise<T>): Promise<T> {
  const c = cache.get(k)
  if (c && Date.now() - c.at < ttl) return c.data as T
  try { const data = await f(); cache.set(k, { at: Date.now(), data }); return data } catch (e) { if (c) return c.data as T; throw e }
}
async function getText(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Planazo/1.0 (datos abiertos de trafico)' } })
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${url}`)
  return await r.text()
}

// ---------- XML mínimo (sin dependencias): etiquetas con o sin prefijo de espacio de nombres ----------
const tag = (xml: string, name: string) => { const m = xml.match(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`)); return m ? m[1].trim() : undefined }
const blocks = (xml: string, name: string) => xml.match(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>[\\s\\S]*?</(?:\\w+:)?${name}>`, 'g')) ?? []
const num = (s: string | undefined) => (s == null || s === '' ? NaN : Number(s.replace(',', '.')))

// ---------- UTM (ETRS89, huso 30N) → WGS84 ----------
function utmToLatLng(x: number, y: number, zone = 30): [number, number] {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2)
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2))
  const M = y / k0, mu = M / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256))
  const p = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
  const C = ep2 * Math.cos(p) ** 2, T = Math.tan(p) ** 2, N = a / Math.sqrt(1 - e2 * Math.sin(p) ** 2)
  const R = a * (1 - e2) / (1 - e2 * Math.sin(p) ** 2) ** 1.5, D = (x - 500000) / (N * k0)
  const lat = p - (N * Math.tan(p) / R) * (D ** 2 / 2 - (5 + 3 * T + 10 * C - 4 * C ** 2 - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T + 298 * C + 45 * T ** 2 - 252 * ep2 - 3 * C ** 2) * D ** 6 / 720)
  const lng = (D - (1 + 2 * T + C) * D ** 3 / 6 + (5 - 2 * C + 28 * T - 3 * C ** 2 + 8 * ep2 + 24 * T ** 2) * D ** 5 / 120) / Math.cos(p)
  return [+(lat * 180 / Math.PI).toFixed(5), +((zone * 6 - 183) + lng * 180 / Math.PI).toFixed(5)]
}

// ---------- Madrid: sensores ----------
type Point = [number, number, number, number]
async function madrid() {
  const xml = await getText(MADRID_URL)
  const points: Point[] = []
  for (const b of blocks(xml, 'pm')) {
    if ((tag(b, 'error') ?? 'N') !== 'N') continue
    const nivel = num(tag(b, 'nivelServicio')), carga = num(tag(b, 'carga')), x = num(tag(b, 'st_x')), y = num(tag(b, 'st_y'))
    if (!(nivel >= 0) || !(x > 0) || !(y > 0)) continue
    const [lat, lng] = utmToLatLng(x, y)
    points.push([lat, lng, Math.min(3, nivel), carga >= 0 ? carga : -1])
  }
  return { updated: tag(xml, 'fecha_hora') ?? null, source: 'Ayuntamiento de Madrid', points }
}

// ---------- DGT: incidencias DATEX II v3 ----------
export interface Incident { id: string; road: string | null; kind: string; cause: string | null; detail: string | null; lat: number; lng: number; town: string | null; province: string | null; km: number | null; direction: string | null; start: string | null; end: string | null; severity: string | null }
async function dgtAll(): Promise<{ updated: string | null; incidents: Incident[] }> {
  const xml = await getText(DGT_URL)
  const incidents: Incident[] = []
  for (const r of blocks(xml, 'situationRecord')) {
    // Algunos campos de DATEX v3 son textos multilingües (<com:values><com:value lang="es">A-3</com:value>…): se quita el marcado.
    const t = (n: string) => { const v = tag(r, n)?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); return v || undefined }
    if ((t('validityStatus') ?? 'active') === 'suspended') continue
    const coords = blocks(r, 'pointCoordinates')[0]
    const lat = num(coords && tag(coords, 'latitude')), lng = num(coords && tag(coords, 'longitude'))
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const type = r.match(/xsi:type="(?:\w+:)?(\w+)"/)?.[1] ?? 'SituationRecord'
    const detailed = tag(r, 'detailedCauseType')
    incidents.push({
      id: r.match(/\bid="([^"]+)"/)?.[1] ?? `${lat},${lng}`,
      road: t('roadName') ?? null, kind: type, cause: t('causeType') ?? null,
      detail: detailed ? (detailed.match(/>([^<]+)</)?.[1] ?? null) : null,
      lat, lng, town: t('municipality') ?? null, province: t('province') ?? null,
      km: Number.isFinite(num(t('kilometerPoint'))) ? num(t('kilometerPoint')) : null,
      direction: t('tpegDirectionRoad') ?? t('tpegDirection') ?? null,
      start: t('overallStartTime') ?? null, end: t('overallEndTime') ?? null, severity: t('severity') ?? t('overallSeverity') ?? null,
    })
  }
  return { updated: tag(xml, 'publicationTime') ?? null, incidents }
}

// Distancia (km) de un punto al segmento a-b, en proyección equirectangular local (sobra para corredores de < 100 km).
function distToSegmentKm(p: { lat: number; lng: number }, a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const kx = 111.32 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), ky = 110.57
  const P = [(p.lng - a.lng) * kx, (p.lat - a.lat) * ky], B = [(b.lng - a.lng) * kx, (b.lat - a.lat) * ky]
  const t = Math.max(0, Math.min(1, (P[0] * B[0] + P[1] * B[1]) / ((B[0] ** 2 + B[1] ** 2) || 1)))
  return Math.hypot(P[0] - t * B[0], P[1] - t * B[1])
}
const parsePt = (s: unknown) => { const [lat, lng] = String(s ?? '').split(',').map(Number); return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat - 40.4) < 1.5 && Math.abs(lng + 3.7) < 1.5 ? { lat, lng } : null }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const u = new URL(req.url)
    const q: Record<string, unknown> = Object.fromEntries(u.searchParams)
    if (req.method === 'POST') Object.assign(q, await req.json().catch(() => ({})))
    if (q.src === 'madrid') return json(await cached('madrid', 4 * 60_000, madrid), 200, 120)
    if (q.src === 'dgt') {
      const from = parsePt(q.from), to = parsePt(q.to)
      if (!from || !to) return json({ error: 'BAD_POINTS' }, 400)
      const all = await cached('dgt', 2 * 60_000, dgtAll)
      const near = all.incidents
        .map((i) => ({ i, d: distToSegmentKm(i, from, to) }))
        .filter(({ i, d }) => d <= 6 || distToSegmentKm(i, to, to) <= 10)
        .sort((x, y) => x.d - y.d).slice(0, 15).map(({ i }) => i)
      return json({ updated: all.updated, source: 'DGT', incidents: near }, 200, 60)
    }
    return json({ error: 'BAD_SRC' }, 400)
  } catch (e) {
    console.error('traffic: error', e)
    return json({ error: 'UPSTREAM' }, 502)
  }
})
