import { useEffect, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { UserMenu } from '@/components/UserMenu'
import { useUser } from '@/lib/store'
import { cn } from '@/lib/utils'

/** Isotipo de Planazo: una P que es a la vez un pin de mapa. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <path fill="#FF6B4A" d="M16 50V24a19 19 0 1 1 15 18.57V50c0 4-4 9-7.5 12C20 59 16 54 16 50z" />
      <circle cx="35" cy="24" r="7.5" fill="#FFF8F2" />
      <circle cx="35" cy="24" r="3.2" fill="#1E2A4A" />
    </svg>
  )
}

/** compact: en móviles estrechos solo el círculo (deja sitio al nombre de quien tiene sesión). */
export function Logo({ className, light, compact }: { className?: string; light?: boolean; compact?: boolean }) {
  return (
    <Link to="/" className={cn('flex items-center gap-2 text-xl font-extrabold tracking-tight', light ? 'text-white' : 'text-noche', className)} aria-label="Planazo, inicio">
      <LogoMark className="h-8 w-8 shrink-0" />
      <span className={compact ? 'max-[419px]:sr-only' : 'max-[359px]:sr-only'}>Planazo</span>
    </Link>
  )
}

export function Header() {
  const user = useUser()
  const { pathname } = useLocation()
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40)
    on(); window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [pathname])
  const overPhoto = ['/', '/plan/nuevo', '/entrar', '/registro', '/recuperar', '/restablecer'].includes(pathname) && !scrolled
  const link = ({ isActive }: { isActive: boolean }) =>
    cn('whitespace-nowrap rounded-full px-2 py-2 text-[13px] font-semibold transition sm:px-3 sm:text-sm', overPhoto ? 'text-white/90 hover:bg-white/10 hover:text-white' : isActive ? 'bg-noche/5 text-noche' : 'text-noche-600 hover:text-noche')
  return (
    <header className={cn('sticky top-0 z-[1000] transition-colors duration-300', overPhoto ? 'bg-transparent' : 'border-b border-noche/5 bg-crema/90 backdrop-blur')}>
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <Logo light={overPhoto} compact={!!user} />
        <nav aria-label="Principal" className="flex items-center gap-0.5 sm:gap-1">
          <NavLink to="/explorar" className={link}>Explorar</NavLink>
          <NavLink to="/mis-planes" className={link}>Mis planes</NavLink>
          {/* Con sesión, en móvil Precios va en el menú de la cuenta para dejar sitio al nombre */}
          <NavLink to="/precios" className={(a) => cn(link(a), user && 'max-sm:hidden')}>Precios</NavLink>
          {user ? <div className="ml-0.5 sm:ml-1"><UserMenu user={user} light={overPhoto} /></div> : <NavLink to="/entrar" className={link}>Entrar</NavLink>}
        </nav>
      </div>
    </header>
  )
}
