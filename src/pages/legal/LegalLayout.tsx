import { AlertTriangle } from 'lucide-react'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { LEGAL_UPDATED, isPlaceholder } from '@/lib/legal'
import { cn } from '@/lib/utils'

/** Un dato del titular: si todavía es un marcador, se resalta para que no pase desapercibido. */
export function Dato({ v }: { v: string }) {
  return isPlaceholder(v) ? <mark className="rounded bg-amber-200 px-1 font-semibold text-noche">{v}</mark> : <>{v}</>
}

export function H2({ id, children }: { id?: string; children: React.ReactNode }) {
  return <h2 id={id} className="mt-10 scroll-mt-20 text-xl font-extrabold tracking-tight sm:text-2xl">{children}</h2>
}

const pages = [
  { to: '/aviso-legal', label: 'Aviso legal' },
  { to: '/privacidad', label: 'Privacidad' },
  { to: '/cookies', label: 'Cookies' },
]

export function LegalLayout({ title, intro, current, children }: { title: string; intro: React.ReactNode; current: string; children: React.ReactNode }) {
  useEffect(() => { window.scrollTo(0, 0) }, [current])
  return (
    <main className="mx-auto max-w-3xl px-4 pb-16 pt-8 sm:pt-12">
      <nav aria-label="Páginas legales" className="flex flex-wrap gap-2">
        {pages.map((p) => (
          <Link key={p.to} to={p.to} aria-current={p.to === current ? 'page' : undefined}
            className={cn('rounded-full px-3.5 py-1.5 text-sm font-bold transition', p.to === current ? 'bg-noche text-white' : 'bg-white text-noche shadow-soft hover:ring-2 hover:ring-noche/20')}>{p.label}</Link>
        ))}
      </nav>
      <h1 className="mt-6 text-[34px] font-extrabold leading-[1.05] tracking-tight sm:text-5xl">{title}</h1>
      <p className="mt-2 text-sm text-noche-600">Última actualización: {LEGAL_UPDATED}</p>
      <div role="note" className="mt-5 flex gap-3 rounded-card border-2 border-amber-300 bg-amber-50 p-4 text-[15px]">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden />
        <p><b>Borrador.</b> Este texto describe cómo funciona Planazo hoy, pero no es asesoramiento jurídico: conviene que lo revise un profesional antes de abrir la app al público. Los datos resaltados en amarillo están pendientes de completar.</p>
      </div>
      <p className="mt-6 text-[17px] leading-relaxed">{intro}</p>
      <div className="legal mt-2 text-[16px] leading-relaxed text-noche [&_a]:font-semibold [&_a]:underline [&_a]:underline-offset-2 [&_li]:mt-1.5 [&_p]:mt-3 [&_table]:mt-4 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-6">
        {children}
      </div>
    </main>
  )
}
