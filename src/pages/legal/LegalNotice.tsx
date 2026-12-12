import { Link } from 'react-router-dom'
import { TITULAR } from '@/lib/legal'
import { Dato, H2, LegalLayout } from './LegalLayout'

export default function LegalNotice() {
  const t = TITULAR
  return (
    <LegalLayout current="/aviso-legal" title="Aviso legal"
      intro="En cumplimiento de la Ley 34/2002, de servicios de la sociedad de la información y de comercio electrónico (LSSI-CE), estos son los datos de quien está detrás de Planazo y las condiciones de uso de la web.">
      <H2>1. Titular</H2>
      <ul>
        <li><b>Titular:</b> <Dato v={t.nombre} /></li>
        <li><b>NIF:</b> <Dato v={t.nif} /></li>
        <li><b>Domicilio:</b> <Dato v={t.domicilio} /></li>
        <li><b>Email de contacto:</b> <Dato v={t.email} /></li>
        {t.registro && <li><b>Datos registrales:</b> <Dato v={t.registro} /></li>}
      </ul>

      <H2>2. Qué es Planazo</H2>
      <p>Planazo es una web que propone planes de fin de semana en Madrid y su Comunidad según cómo quieres sentirte, tu tiempo y tu presupuesto. Algunas propuestas y respuestas las genera una inteligencia artificial (Claude, de Anthropic) y se indican como tales.</p>
      <p>Planazo <b>recomienda y organiza, pero no reserva ni vende</b> entradas, mesas ni transporte. Horarios, precios, tiempos de desplazamiento y la previsión del tiempo son <b>estimaciones orientativas</b>: confírmalos con cada lugar o servicio antes de ir.</p>
      <p>Hoy Planazo es gratuito. La página de precios muestra el plan Premium previsto, que todavía no se cobra.</p>

      <H2>3. Uso de la web</H2>
      <p>Al usar Planazo te comprometes a hacerlo de forma lícita, a no intentar acceder a cuentas o datos de otras personas, a no saturar o dañar el servicio (incluido el uso automatizado del asistente Pinazo) y a no publicar contenidos ilícitos en los planes que compartas. Podemos suspender cuentas que incumplan estas normas.</p>
      <p>Para crear una cuenta debes tener al menos 14 años. Puedes borrarla en cualquier momento desde <Link to="/cuenta">Cuenta</Link>.</p>

      <H2>4. Propiedad intelectual</H2>
      <p>La marca Planazo, el logotipo, la mascota Pinazo, los textos y el diseño de la web pertenecen a su titular o se usan con permiso. No puedes copiarlos ni reutilizarlos sin autorización.</p>
      <p>Las fotos de lugares proceden de Wikimedia Commons y se usan según su licencia libre (ver <Link to="/creditos">Créditos</Link>). Los mapas son © colaboradores de OpenStreetMap y la previsión del tiempo procede de Open-Meteo.com (CC BY 4.0).</p>
      <p>Los planes que creas son tuyos. Si compartes uno por enlace, cualquiera que tenga el enlace podrá verlo.</p>

      <H2>5. Responsabilidad</H2>
      <p>Hacemos lo posible por que la información sea correcta y el servicio funcione, pero no podemos garantizar que esté siempre disponible ni que los datos de terceros (horarios, precios, tiempo, rutas) sean exactos. Las sugerencias de la IA pueden contener errores. La decisión de ir a un sitio, y lo que ocurra allí, es responsabilidad de cada persona y del propio establecimiento.</p>
      <p>Los enlaces a webs de terceros se ofrecen por comodidad; no controlamos su contenido.</p>

      <H2>6. Datos personales y cookies</H2>
      <p>Cómo tratamos tus datos se explica en la <Link to="/privacidad">Política de privacidad</Link>, y lo que guardamos en tu navegador, en la <Link to="/cookies">Política de cookies</Link>.</p>

      <H2>7. Ley aplicable</H2>
      <p>Estas condiciones se rigen por la ley española. Si eres consumidor, podrás acudir a los juzgados de tu domicilio.</p>
    </LegalLayout>
  )
}
