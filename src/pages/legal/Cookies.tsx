import { Link } from 'react-router-dom'
import { TITULAR } from '@/lib/legal'
import { Dato, H2, LegalLayout } from './LegalLayout'

const th = 'border-b border-noche/10 px-3 py-2 text-left align-top text-sm font-extrabold'
const td = 'border-b border-noche/10 px-3 py-2 align-top text-[15px]'

const rows: [string, string, string, string][] = [
  ['sb-…-auth-token', 'localStorage', 'Mantiene tu sesión iniciada (Supabase).', 'Hasta que cierras sesión'],
  ['pz_drafts', 'localStorage', 'Guarda los borradores de plan que aún no has guardado en tu cuenta.', 'Hasta que borras los datos del navegador'],
  ['pz_pending', 'localStorage y sessionStorage', 'Recuerda qué plan ibas a guardar o compartir mientras inicias sesión.', 'Se borra al completar la acción'],
  ['pz_chat_…', 'sessionStorage', 'Conserva tu conversación con Pinazo mientras la pestaña está abierta.', 'Al cerrar la pestaña'],
  ['pz_wx', 'localStorage', 'Caché de la previsión del tiempo, para no pedirla de nuevo.', 'Se renueva cada hora'],
  ['pz_geocode', 'localStorage', 'Caché de las direcciones de salida que ya has buscado.', 'Hasta que borras los datos del navegador'],
]

export default function Cookies() {
  return (
    <LegalLayout current="/cookies" title="Política de cookies"
      intro="Planazo no usa cookies de publicidad, de analítica ni de redes sociales. Solo guarda en tu navegador lo imprescindible para que la app funcione.">

      <H2>1. Qué guardamos en tu navegador</H2>
      <p>Planazo no instala cookies propias. En su lugar usa el <b>almacenamiento local</b> del navegador (localStorage y sessionStorage), que la ley trata igual que las cookies. Todo lo que guardamos es <b>técnico y necesario</b> para darte el servicio que pides:</p>
      <div className="overflow-x-auto rounded-card bg-white shadow-soft">
        <table className="w-full min-w-[560px] border-collapse">
          <thead><tr><th className={th}>Nombre</th><th className={th}>Dónde</th><th className={th}>Para qué</th><th className={th}>Duración</th></tr></thead>
          <tbody>
            {rows.map(([n, w, f, d]) => <tr key={n}><td className={td}><code className="text-[14px] font-semibold">{n}</code></td><td className={td}>{w}</td><td className={td}>{f}</td><td className={td}>{d}</td></tr>)}
          </tbody>
        </table>
      </div>

      <H2>2. Por qué no te pedimos consentimiento</H2>
      <p>El artículo 22.2 de la LSSI-CE y la guía de la Agencia Española de Protección de Datos eximen del consentimiento al almacenamiento estrictamente necesario para prestar un servicio que el usuario ha pedido (mantener la sesión, recordar lo que estás haciendo). Por eso Planazo no muestra un banner de cookies. Si algún día añadimos analítica o publicidad, te pediremos permiso antes y actualizaremos esta página.</p>

      <H2>3. Servicios de terceros</H2>
      <p>Para mostrar el mapa, calcular rutas y consultar el tiempo, tu navegador se conecta a OpenStreetMap, OSRM y Open-Meteo. Planazo no les pide instalar cookies; lo que reciben se explica en la <Link to="/privacidad">Política de privacidad</Link>. Si compartes un plan por WhatsApp, se aplica la política de WhatsApp.</p>

      <H2>4. Cómo borrarlo</H2>
      <p>Puedes borrar estos datos cuando quieras desde los ajustes de tu navegador (opción «Borrar datos de sitios» o similar). Si lo haces, se cerrará tu sesión y perderás los borradores que no hayas guardado en tu cuenta; los planes guardados siguen en tu cuenta.</p>
      <p>¿Dudas? Escríbenos a <Dato v={TITULAR.email} />.</p>
    </LegalLayout>
  )
}
