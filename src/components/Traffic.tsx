import { Car, Construction, TrainFront, TriangleAlert } from 'lucide-react'
import { openPinazo } from '@/lib/pinazo'
import { dirLabel, incidentLabel, incidentWhere, LEVEL_LABEL, planIsToday, timeOf, type Level, type PlanTrafficState } from '@/lib/traffic'
import type { Itinerary } from '@/lib/types'
import { cn } from '@/lib/utils'

const TONE: Record<Level, string> = {
  0: 'bg-[#E6F4EA] text-[#1E6B34]',
  1: 'bg-[#FFF4D6] text-[#7A5A00]',
  2: 'bg-coral-50 text-coral-700',
  3: 'bg-[#FDE2E2] text-[#9B1C1C]',
}
const DOT: Record<Level, string> = { 0: 'bg-[#2E9E4F]', 1: 'bg-[#E8A317]', 2: 'bg-coral', 3: 'bg-[#C62828]' }

/** Crédito obligatorio de las fuentes (CC BY). */
export function TrafficCredit({ kind }: { kind: 'city' | 'trip' }) {
  return kind === 'city'
    ? <a href="https://datos.madrid.es/" target="_blank" rel="noreferrer" className="text-[11px] font-medium text-noche-400 underline-offset-2 hover:underline">Tráfico: Ayuntamiento de Madrid (datos abiertos)</a>
    : <a href="https://nap.dgt.es/" target="_blank" rel="noreferrer" className="text-[11px] font-medium text-noche-400 underline-offset-2 hover:underline">Tráfico: DGT · Punto de Acceso Nacional</a>
}

/** Etiqueta en cada parada de Madrid: tráfico alrededor (solo si hay sensores cerca). */
export function StopTraffic({ t }: { t: { level: Level; n: number } | null | undefined }) {
  if (!t) return null
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold', TONE[t.level])} title={`Tráfico alrededor ahora: ${LEVEL_LABEL[t.level].toLowerCase()} (${t.n} sensores a menos de 600 m)`}>
      <Car className="h-3.5 w-3.5" aria-hidden />{LEVEL_LABEL[t.level]}
    </span>
  )
}

/** Resumen del tráfico del plan: en Madrid, el estado alrededor de las paradas; en una escapada, las incidencias del camino. */
export function PlanTraffic({ it, t }: { it: Itinerary; t: PlanTrafficState | null }) {
  if (!t || t.loading) return null
  const data = t.kind === 'trip' ? t.route : t.city
  if (!data) return null
  const at = timeOf(data.updated)
  const today = planIsToday(it)
  const head = (
    <p className="flex flex-wrap items-center gap-x-2 text-sm font-bold">
      <Car className="h-5 w-5 text-noche-600" aria-hidden />
      {t.kind === 'trip' ? `Tráfico de Madrid a ${t.trip!.short}` : 'Tráfico alrededor de tus paradas'}
      <span className="inline-flex items-center gap-1 rounded-full bg-noche/5 px-2 py-0.5 text-[11px] font-semibold text-noche-600">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#2E9E4F]" aria-hidden />Ahora{at && ` · ${at}`}
      </span>
      {data.demo && <span className="rounded-full bg-[#FFF4D6] px-2 py-0.5 text-[11px] font-semibold text-[#7A5A00]">Datos de ejemplo</span>}
    </p>
  )
  const note = !today && <p className="mt-2 text-xs text-noche-600">Es el tráfico de ahora mismo. El día del plan, ábrelo antes de salir y lo verás actualizado.</p>

  if (t.kind === 'trip') {
    const trip = t.trip!
    const inc = t.incidents
    const heavy = inc.some((i) => /queu|congest|abnormal|accident/i.test(`${i.detail} ${i.cause} ${i.kind}`))
    return (
      <section aria-label="Tráfico" className="mb-4 rounded-card bg-white p-3 shadow-soft">
        {head}
        <p className="mt-1 text-[14px] text-noche-600">En coche por {trip.roads.join(' y ')}.</p>
        {inc.length === 0
          ? <p className={cn('mt-2 flex items-center gap-2 rounded-xl px-3 py-2.5 text-[14px]', TONE[0])}><span className={cn('h-2 w-2 rounded-full', DOT[0])} />Sin incidencias de la DGT en el camino.</p>
          : (
            <ul className="mt-2 space-y-1.5">
              {inc.slice(0, 4).map((i) => {
                const work = /maint|roadwork/i.test(`${i.cause} ${i.kind}`)
                const I = work ? Construction : TriangleAlert
                return (
                  <li key={i.id} className={cn('flex items-start gap-2 rounded-xl px-3 py-2 text-[14px]', work ? TONE[1] : TONE[2])}>
                    <I className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    <span><b>{incidentLabel(i)}</b> · {incidentWhere(i)}{i.direction && <span className="opacity-80"> · sentido {dirLabel(i.direction)}</span>}</span>
                  </li>
                )
              })}
            </ul>
          )}
        {heavy && (
          <div className="mt-2 flex flex-col gap-2 rounded-xl bg-noche/5 px-3 py-2.5 text-[14px] sm:flex-row sm:items-center">
            <p className="flex min-w-0 flex-1 items-start gap-2">
              <TrainFront className="mt-0.5 h-4 w-4 shrink-0 text-coral-700" aria-hidden />
              <span>{trip.train ? <>Si vas en coche, sal antes o ve en <b>{trip.train}</b>.</> : <>Si vas en coche, sal un poco antes o ve en transporte público.</>}</span>
            </p>
            <button type="button" onClick={() => openPinazo('¿Cómo está el tráfico para ir?')} className="min-h-10 shrink-0 self-start rounded-full bg-noche px-4 text-sm font-bold text-white transition hover:bg-noche-600 active:scale-95 sm:self-auto">Pregúntale a Pinazo</button>
          </div>
        )}
        {note}
        <div className="mt-2 flex justify-end"><TrafficCredit kind="trip" /></div>
      </section>
    )
  }

  const stops = it.slots.map((s) => t.perStop[s.id]).filter(Boolean) as { level: Level }[]
  if (!stops.length) return null
  const worst = Math.max(...stops.map((s) => s.level)) as Level
  const counts = ([0, 1, 2, 3] as Level[]).map((l) => stops.filter((s) => s.level === l).length)
  return (
    <section aria-label="Tráfico" className="mb-4 rounded-card bg-white p-3 shadow-soft">
      {head}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {([0, 1, 2, 3] as Level[]).filter((l) => counts[l]).map((l) => (
          <span key={l} className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold', TONE[l])}>
            <span className={cn('h-2 w-2 rounded-full', DOT[l])} />{LEVEL_LABEL[l]}: {counts[l]} {counts[l] === 1 ? 'parada' : 'paradas'}
          </span>
        ))}
      </div>
      <p className="mt-2 text-[14px] text-noche-600">
        {worst >= 2 ? 'Hay zonas cargadas: entre paradas mejor a pie o en metro, y si vas en coche, deja tiempo para aparcar.' : 'Circulación normal. Entre paradas vas a pie o en metro, así que no te afecta.'}
      </p>
      {note}
      <div className="mt-2 flex justify-end"><TrafficCredit kind="city" /></div>
    </section>
  )
}
