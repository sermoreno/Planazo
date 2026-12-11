import { Link } from 'react-router-dom'
import { Button } from './ui/button'

/** Misma respuesta para una ruta que no existe y para una zona sin permiso (no se revela que existe). */
export const NotFound = () => <EmptyState title="Página no encontrada" text="Vuelve al inicio y crea tu plan." cta={{ to: '/', label: 'Ir al inicio' }} />

export function EmptyState({ title, text, cta }: { title: string; text: string; cta?: { to: string; label: string } }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center">
      {/* Pinazo, la mascota de Planazo */}
      <img src={`${import.meta.env.BASE_URL}brand/pinazo.svg`} alt="" className="h-36 w-auto" />
      <h1 className="mt-4 text-2xl font-extrabold">{title}</h1>
      <p className="mt-2 text-noche-600">{text}</p>
      {cta && <Button className="mt-6" asChild><Link to={cta.to}>{cta.label}</Link></Button>}
    </div>
  )
}
