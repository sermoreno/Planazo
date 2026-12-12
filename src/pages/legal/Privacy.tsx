import { Link } from 'react-router-dom'
import { TITULAR } from '@/lib/legal'
import { Dato, H2, LegalLayout } from './LegalLayout'

const th = 'border-b border-noche/10 px-3 py-2 text-left align-top text-sm font-extrabold'
const td = 'border-b border-noche/10 px-3 py-2 align-top text-[15px]'

export default function Privacy() {
  const t = TITULAR
  return (
    <LegalLayout current="/privacidad" title="Política de privacidad"
      intro="Aquí te contamos, en claro, qué datos tuyos usa Planazo, para qué, con quién se comparten y cómo ejercer tus derechos, conforme al Reglamento General de Protección de Datos (RGPD) y la Ley Orgánica 3/2018 (LOPDGDD).">

      <H2>1. Responsable</H2>
      <ul>
        <li><b>Responsable del tratamiento:</b> <Dato v={t.nombre} /></li>
        <li><b>NIF:</b> <Dato v={t.nif} /></li>
        <li><b>Domicilio:</b> <Dato v={t.domicilio} /></li>
        <li><b>Contacto para privacidad:</b> <Dato v={t.email} /></li>
      </ul>

      <H2>2. Qué datos tratamos y para qué</H2>
      <div className="overflow-x-auto rounded-card bg-white shadow-soft">
        <table className="w-full min-w-[560px] border-collapse">
          <thead><tr><th className={th}>Datos</th><th className={th}>Para qué</th><th className={th}>Base legal</th></tr></thead>
          <tbody>
            <tr><td className={td}><b>Cuenta:</b> email, contraseña (guardada cifrada, nunca en claro) y el nombre que elijas (opcional). Fecha de alta, último acceso y si has verificado el email.</td>
              <td className={td}>Crear y mantener tu cuenta, verificar tu email, recuperar la contraseña y avisarte de cosas del servicio.</td>
              <td className={td}>Ejecución del contrato (las condiciones de uso que aceptas al registrarte).</td></tr>
            <tr><td className={td}><b>Planes y preferencias:</b> los planes que guardas (paradas, horarios, costes estimados), lo que pides para cada plan (cómo quieres sentirte, con quién vas, presupuesto, ritmo, intereses, días y horas) y, si la indicas, la dirección de salida.</td>
              <td className={td}>Proponerte planes, guardarlos y, si quieres, compartirlos por enlace.</td>
              <td className={td}>Ejecución del contrato.</td></tr>
            <tr><td className={td}><b>Mensajes al asistente Pinazo</b> y peticiones de plan con IA.</td>
              <td className={td}>Generar o ajustar tu plan con inteligencia artificial y responder a tus dudas (ver apartado 4).</td>
              <td className={td}>Ejecución del contrato.</td></tr>
            <tr><td className={td}><b>Cupo de uso de la IA:</b> cuántos mensajes has enviado a Pinazo cada día.</td>
              <td className={td}>Aplicar el límite diario de tu plan (Gratis o Premium) y evitar abusos.</td>
              <td className={td}>Ejecución del contrato e interés legítimo en proteger el servicio.</td></tr>
            <tr><td className={td}><b>Datos técnicos:</b> dirección IP, navegador y registros de acceso que generan los servidores al usar la web.</td>
              <td className={td}>Que la web funcione, sea segura y podamos detectar fallos o abusos.</td>
              <td className={td}>Interés legítimo.</td></tr>
          </tbody>
        </table>
      </div>
      <p>No te pedimos datos de categorías especiales ni los usamos para publicidad. No hacemos perfiles comerciales ni tomamos decisiones automatizadas con efectos jurídicos sobre ti: la IA solo te propone planes, que tú decides si usar. Te recomendamos no escribir datos personales sensibles en lo que pides ni en el chat.</p>
      <p>Si eres administrador de Planazo, además se guarda un registro de las acciones que haces en el panel de administración.</p>

      <H2>3. Cuánto tiempo los guardamos</H2>
      <ul>
        <li><b>Cuenta, planes y preferencias:</b> mientras tengas la cuenta. Al borrarla desde <Link to="/cuenta">Cuenta</Link> se eliminan tu perfil, tus planes, tus preferencias y tus contadores de uso. Los enlaces de planes compartidos dejan de funcionar.</li>
        <li><b>Contadores diarios de uso de la IA:</b> solo hacen falta para el día en curso; los antiguos se eliminan periódicamente.</li>
        <li><b>Conversaciones con Pinazo:</b> Planazo no las guarda en sus servidores. Se quedan en tu navegador mientras la pestaña está abierta (ver la <Link to="/cookies">Política de cookies</Link>).</li>
        <li>Los datos podrán conservarse bloqueados el tiempo necesario para atender posibles responsabilidades legales.</li>
      </ul>

      <H2>4. La inteligencia artificial (Claude, de Anthropic)</H2>
      <p>Cuando pides un plan con IA o escribes a Pinazo, enviamos a Anthropic, desde nuestro servidor, lo necesario para responderte: tus preferencias para ese plan (cómo quieres sentirte, compañía, presupuesto, ritmo, intereses, horario y, si la diste, la dirección de salida), el plan actual, la previsión del tiempo y los últimos mensajes de la conversación. <b>No enviamos tu email, tu nombre ni tu contraseña.</b></p>
      <p>Anthropic actúa como encargado del tratamiento con sus condiciones comerciales para la API. Según su documentación, los datos enviados por la API no se usan para entrenar sus modelos y se conservan solo durante un periodo limitado (consulta <a href="https://privacy.claude.com/" target="_blank" rel="noreferrer">privacy.claude.com</a>). Anthropic tiene sede en Estados Unidos, por lo que hay una transferencia internacional de datos (ver apartado 6).</p>

      <H2>5. Con quién compartimos los datos</H2>
      <p>No vendemos ni cedemos tus datos. Para dar el servicio usamos estos proveedores, que solo los tratan siguiendo nuestras instrucciones o, en el caso de los servicios abiertos de mapas y tiempo, reciben solo lo imprescindible para responder a tu navegador:</p>
      <ul>
        <li><b>Supabase</b> (Supabase, Inc.): base de datos, cuentas, inicio de sesión y funciones del servidor. Proyecto alojado en <Dato v={t.regionSupabase} />.</li>
        <li><b>Anthropic</b> (Anthropic, PBC, EE. UU.): genera los planes con IA y las respuestas de Pinazo (apartado 4).</li>
        <li><b>Envío de emails</b> de verificación y recuperación: <Dato v={t.proveedorEmail} />.</li>
        <li><b>GitHub Pages</b> (GitHub, Inc., EE. UU.): aloja los archivos de la web; como cualquier servidor, recibe tu dirección IP al cargarla.</li>
        <li><b>OpenStreetMap</b> (OpenStreetMap Foundation): teselas del mapa y búsqueda de la dirección de salida (Nominatim). Reciben tu IP, la zona del mapa que miras y, si la escribes, la dirección de salida.</li>
        <li><b>OSRM</b> (servidor de demostración router.project-osrm.org): calcula las rutas a pie entre paradas. Recibe tu IP y las coordenadas de las paradas.</li>
        <li><b>Open-Meteo</b> (open-meteo.com): previsión del tiempo. Recibe tu IP y las coordenadas de la zona del plan.</li>
      </ul>
      <p>Ninguno de los servicios de mapas, rutas y tiempo recibe tu email, tu nombre ni el contenido de tus planes. Si compartes un plan por WhatsApp, se abre WhatsApp con el enlace y se aplica su propia política.</p>

      <H2>6. Transferencias internacionales</H2>
      <p>Algunos proveedores (Anthropic, GitHub y, según su configuración, Supabase) están en Estados Unidos o pueden acceder a los datos desde allí. Estas transferencias se amparan en el Marco de Privacidad de Datos UE-EE. UU. cuando el proveedor está adherido o, en su defecto, en las cláusulas contractuales tipo aprobadas por la Comisión Europea incluidas en sus acuerdos de tratamiento de datos.</p>

      <H2>7. Tus derechos</H2>
      <p>Puedes pedir en cualquier momento <b>acceso</b> a tus datos, su <b>rectificación</b> o <b>supresión</b>, la <b>limitación</b> u <b>oposición</b> a su tratamiento y su <b>portabilidad</b>. Escribe a <Dato v={t.email} /> indicando qué derecho quieres ejercer; si hace falta, te pediremos que acredites tu identidad. Respondemos en el plazo de un mes.</p>
      <p>Puedes borrar tu cuenta y todos tus planes tú mismo desde <Link to="/cuenta">Cuenta</Link>, sin tener que escribirnos.</p>
      <p>Si crees que no hemos tratado bien tus datos, puedes reclamar ante la <a href="https://www.aepd.es/" target="_blank" rel="noreferrer">Agencia Española de Protección de Datos</a> (aepd.es).</p>

      <H2>8. Seguridad y menores</H2>
      <p>Las conexiones van cifradas (HTTPS), las contraseñas se guardan cifradas y la base de datos aplica reglas de acceso por fila: cada persona solo puede ver y cambiar sus propios planes. Los planes compartidos solo se abren con su enlace.</p>
      <p>Planazo no está dirigido a menores de 14 años, que no deben crear una cuenta.</p>

      <H2>9. Cambios</H2>
      <p>Si cambiamos esta política de forma importante, te lo indicaremos en la web o por email antes de que el cambio se aplique.</p>
    </LegalLayout>
  )
}
