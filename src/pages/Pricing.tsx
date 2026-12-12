import { PinazoAvatar, PinazoChat } from '@/components/PinazoChat'
import { openPinazo } from '@/lib/pinazo'
import { Bookmark, Check, Crown, Footprints, Map as MapIcon, Minus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { isAdmin } from '@/lib/auth'
import { FREE_LIMIT, useUser } from '@/lib/store'
import { cn } from '@/lib/utils'

// Precio provisional (pitch, diapositiva "Modelo de negocio"). Premium aún no se vende: solo se registra el interés.
const PREMIUM_PRICE = '4,99 €'

const FREE_FEATURES = [
  `Hasta ${FREE_LIMIT} planes guardados`,
  'Itinerarios de 3 a 6 paradas, dentro de tu presupuesto',
  'Mapas y recorridos a pie',
  'Previsión del tiempo',
]
const PREMIUM_FEATURES = ['Planes guardados sin límite', 'Todo lo incluido en Free', 'Planes de fin de semana completo', 'Ideas nuevas cada viernes', 'Cancela cuando quieras']

type Cell = boolean | string
const COMPARE: { label: string; free: Cell; premium: Cell }[] = [
  { label: 'Crear planes por estado de ánimo', free: true, premium: true },
  { label: 'Presupuesto, mapa y tiempo', free: true, premium: true },
  { label: 'Explorar zonas y escapadas', free: true, premium: true },
  { label: 'Compartir planes', free: true, premium: true },
  { label: 'Planes guardados', free: `Hasta ${FREE_LIMIT}`, premium: 'Ilimitados' },
  { label: 'Planes de fin de semana completo', free: false, premium: true },
  { label: 'Ideas nuevas cada viernes', free: false, premium: true },
  { label: 'Resumen de opiniones con IA', free: false, premium: true },
  { label: 'Sin permanencia', free: true, premium: true },
]

const FAQ = [
  { q: '¿Se cobra algo hoy?', a: 'No. Premium llegará pronto y el precio es provisional. Si pulsas «Quiero Premium» solo nos dices que te interesa: no pedimos tarjeta ni se cobra nada.' },
  { q: '¿Qué pasa si llego al límite de planes en Free?', a: `Con la cuenta gratuita guardas hasta ${FREE_LIMIT} planes. Puedes seguir creando planes; para guardar uno nuevo, borra otro desde Mis planes.` },
  { q: '¿Necesito cuenta para probar Planazo?', a: 'Crea una cuenta gratis con tu email para crear y guardar planes. Los planes que te comparten con un enlace se abren sin cuenta.' },
  { q: '¿Podré cancelar Premium cuando quiera?', a: 'Sí. Cuando Premium esté a la venta será una suscripción mensual sin permanencia.' },
]

function Mark({ v, dark }: { v: Cell; dark?: boolean }) {
  if (typeof v === 'string') return <span className="font-bold">{v}</span>
  return v
    ? <Check className={cn('mx-auto h-5 w-5', dark ? 'text-coral' : 'text-coral-700')} aria-label="Incluido" />
    : <Minus className="mx-auto h-5 w-5 text-noche-400" aria-label="No incluido" />
}

/** Precios y suscripciones (pública). Solo informa: no hay cobro real. */
export default function Pricing() {
  const user = useUser()
  const [asked, setAsked] = useState(false)
  const tier = user ? (user.plan_tier === 'premium' ? 'premium' : 'free') : null
  const unlimitedAdmin = user && user.plan_tier === 'free' && isAdmin(user)

  return (
    <main className="mx-auto max-w-5xl px-4 pb-16 pt-8 sm:pt-12">
      {/* Cabecera con Pinazo */}
      <section className="flex flex-col items-center text-center">
        <img src={`${import.meta.env.BASE_URL}brand/pinazo.svg`} alt="" className="h-24 w-auto sm:h-28" />
        <p className="mt-3 flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-[0.1em] text-coral-700"><Crown className="h-4 w-4" aria-hidden /> Más planazos, a tu manera</p>
        <h1 className="mt-2 max-w-2xl text-[38px] font-extrabold leading-[1.05] tracking-tight [text-wrap:balance] sm:text-6xl">Empieza gratis. Sigue sin límites.</h1>
        <p className="mt-3 max-w-xl text-noche-600 sm:text-lg">Elige cómo guardar tus planes por Madrid. Sin compromiso y con todo claro antes de pagar.</p>
      </section>

      {/* Planes */}
      <section aria-label="Planes" className="mx-auto mt-10 grid max-w-3xl gap-4 md:grid-cols-2">
        <article className="flex flex-col rounded-card border-2 border-coral/60 bg-white p-6 shadow-soft">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-xl font-extrabold"><Bookmark className="h-5 w-5 text-coral-700" aria-hidden /> Free</h2>
            {tier === 'free' && <Badge>Tu plan</Badge>}
          </div>
          <p className="mt-4 text-5xl font-extrabold tracking-tight">0 € <span className="text-sm font-semibold tracking-normal text-noche-600">para siempre</span></p>
          <p className="mt-2 text-[15px] text-noche-600">Para descubrir Madrid y guardar tus primeras escapadas.</p>
          <ul className="mt-5 flex-1 space-y-2 text-[15px]">
            {FREE_FEATURES.map((t) => <li key={t} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-coral-700" aria-hidden />{t}</li>)}
          </ul>
          {user
            ? <Button variant="outline" className="mt-6 w-full" asChild><Link to="/plan/nuevo">Crear un plan</Link></Button>
            : <Button variant="outline" className="mt-6 w-full" asChild><Link to="/registro">Crear cuenta gratis</Link></Button>}
          {unlimitedAdmin && <p className="mt-2 text-center text-xs text-noche-600">Como admin no tienes límite de planes.</p>}
        </article>

        <article className="relative flex flex-col rounded-card bg-noche p-6 text-white shadow-soft">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-xl font-extrabold"><Crown className="h-5 w-5 text-coral" aria-hidden /> Premium</h2>
            {tier === 'premium' ? <Badge>Tu plan</Badge> : <span className="rounded-full bg-coral px-2.5 py-1 text-xs font-bold text-noche">Próximamente</span>}
          </div>
          <p className="mt-4 text-5xl font-extrabold tracking-tight">{PREMIUM_PRICE} <span className="text-sm font-semibold tracking-normal text-white/75">al mes</span></p>
          <p className="mt-2 text-[15px] text-white/80">Para que ninguna buena idea se quede fuera de tu lista.</p>
          <ul className="mt-5 flex-1 space-y-2 text-[15px]">
            {PREMIUM_FEATURES.map((t) => <li key={t} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-coral" aria-hidden />{t}</li>)}
          </ul>
          {tier === 'premium'
            ? <p className="mt-6 rounded-full bg-white/10 py-3 text-center text-[15px] font-semibold">Ya tienes Premium</p>
            : <Button className="mt-6 w-full" onClick={() => setAsked(true)} disabled={asked}>{asked ? 'Te avisaremos cuando esté disponible' : 'Quiero Premium'}</Button>}
          <p className="mt-2 text-center text-xs text-white/70">Precio provisional. Sin tarjeta: hoy no se cobra nada.</p>
        </article>
      </section>

      <ul className="mx-auto mt-6 flex max-w-3xl flex-wrap justify-center gap-x-8 gap-y-2 text-[13px] font-semibold text-noche-600">
        <li className="flex items-center gap-1.5"><MapIcon className="h-4 w-4 text-coral-700" aria-hidden /> Madrid, siempre como protagonista</li>
        <li className="flex items-center gap-1.5"><Footprints className="h-4 w-4 text-coral-700" aria-hidden /> Recorridos reales a pie</li>
        <li className="flex items-center gap-1.5"><Check className="h-4 w-4 text-coral-700" aria-hidden /> Sin permanencia</li>
      </ul>

      {/* Comparativa */}
      <section aria-labelledby="comparar" className="mx-auto mt-12 max-w-3xl">
        <h2 id="comparar" className="text-2xl font-extrabold tracking-tight">Compara los planes</h2>
        <div className="mt-4 overflow-hidden rounded-card bg-white shadow-soft">
          <table className="w-full text-left text-[15px]">
            <thead>
              <tr className="border-b border-noche/5 text-sm">
                <th scope="col" className="px-4 py-3 font-bold text-noche-600"><span className="sr-only">Función</span></th>
                <th scope="col" className="w-24 px-2 py-3 text-center font-extrabold sm:w-32">Free</th>
                <th scope="col" className="w-24 bg-noche/[0.03] px-2 py-3 text-center font-extrabold sm:w-32">Premium</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map((r) => (
                <tr key={r.label} className="border-b border-noche/5 last:border-0">
                  <th scope="row" className="px-4 py-3 font-semibold">{r.label}</th>
                  <td className="px-2 py-3 text-center"><Mark v={r.free} /></td>
                  <td className="bg-noche/[0.03] px-2 py-3 text-center"><Mark v={r.premium} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Preguntas frecuentes */}
      <section aria-labelledby="faq" className="mx-auto mt-12 max-w-3xl">
        <h2 id="faq" className="text-2xl font-extrabold tracking-tight">Preguntas frecuentes</h2>
        <div className="mt-4 space-y-2">
          {FAQ.map((f) => (
            <details key={f.q} className="group rounded-card bg-white p-4 shadow-soft [&_summary::-webkit-details-marker]:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-bold">
                {f.q}
                <span aria-hidden className="text-xl leading-none text-coral-700 transition group-open:rotate-45">+</span>
              </summary>
              <p className="mt-2 text-[15px] text-noche-600">{f.a}</p>
            </details>
          ))}
        </div>
        <button onClick={() => openPinazo()} className="mt-4 inline-flex items-center gap-2 font-bold underline underline-offset-2">
          <PinazoAvatar className="h-8 w-8" />¿Otra duda? Pregúntale a Pinazo
        </button>
      </section>
      <PinazoChat chatId="precios" />
    </main>
  )
}
