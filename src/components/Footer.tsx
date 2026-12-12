import { Link, useLocation } from 'react-router-dom'

/** Pie con los enlaces legales. No se muestra en las pantallas de mapa y plan, que ocupan todo el alto y tienen barras fijas. */
const HIDDEN = [/^\/explorar/, /^\/plan\//]

export function Footer() {
  const { pathname } = useLocation()
  if (HIDDEN.some((r) => r.test(pathname))) return null
  const link = 'font-semibold text-white/80 underline-offset-4 hover:text-white hover:underline'
  return (
    <footer className="relative z-10 bg-noche px-4 py-6 text-sm text-white/60">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 sm:flex-row">
        <p>© {new Date().getFullYear()} Planazo</p>
        <nav aria-label="Información legal" className="flex flex-wrap justify-center gap-x-5 gap-y-2">
          <Link to="/aviso-legal" className={link}>Aviso legal</Link>
          <Link to="/privacidad" className={link}>Privacidad</Link>
          <Link to="/cookies" className={link}>Cookies</Link>
          <Link to="/creditos" className={link}>Créditos</Link>
        </nav>
      </div>
    </footer>
  )
}
