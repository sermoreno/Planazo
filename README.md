# Planazo · prototipo (Madrid)

Web app mobile-first: "Dime cómo quieres sentirte este fin de semana y Planazo te propone qué hacer, dónde ir y cómo encajarlo en tu tiempo y presupuesto."

## Arrancar en local
```bash
npm install
npm run dev        # http://localhost:5173
```
Sin credenciales funciona en **modo demo** (datos en el navegador y planificador local).

## Supabase
1. Crea un proyecto en supabase.com.
2. Pega `supabase/setup.sql` entero en el SQL Editor y pulsa Run (esquema, permisos y lugares). Para actualizar solo los lugares, vuelve a ejecutar `supabase/seed.sql` (es repetible).
   En Authentication → URL Configuration, añade la URL publicada a Site URL y Redirect URLs.
   La web publicada en GitHub Pages ya usa el proyecto configurado en `.github/workflows/deploy.yml`.
3. Si el proyecto ya existía, ejecuta también `supabase/migrations/0003_auth.sql` (cuentas con contraseña: perfil protegido, borrar cuenta, límite gratuito corregido). Es repetible.
4. Y después `supabase/migrations/0004_roles_security.sql` (roles, panel de admin y revisión de seguridad). Es repetible y no borra datos.
5. Para las reseñas, `supabase/migrations/0006_reviews.sql` (después de la 0005). Es repetible y no borra datos.
6. Para la comunidad de reseñas (votos «útil», denuncias, niveles), `supabase/migrations/0007_reviews_community.sql` (después de la 0006). Es repetible y no borra datos.
7. Para valorar planes, las fotos y el resumen de opiniones, `supabase/migrations/0008_reviews_plans_photos.sql` (después de la 0007). Crea el bucket privado `review-photos`. Es repetible y no borra datos.

### Roles y administrador principal
- Roles: `user` (por defecto), `admin` y `owner` (admin principal, solo puede haber uno). Se guardan en `profiles.role` y nadie puede cambiarse el rol ni el plan desde la app.
- El admin principal se elige por email, **fuera del repositorio** (para no publicar el email). En el SQL Editor:
```sql
insert into private.settings (key, value) values ('principal_admin_email', 'tu-email@ejemplo.com')
  on conflict (key) do update set value = excluded.value;
select private.apply_principal_admin();
```
  Solo funciona si la cuenta ya existe con el email verificado (si no, créala en Authentication → Users → Add user con "Auto Confirm User" y vuelve a ejecutarlo). Nunca se asigna sola al registrarse.
  Una vez asignado, nadie puede quitárselo desde la app ni volver a ejecutarlo para otra cuenta. Para traspasarlo a propósito: `update public.profiles set role = 'user' where role = 'owner';`, cambia el email en `private.settings` y ejecuta de nuevo `select private.apply_principal_admin();`.
- Panel `/admin` (solo admins; para el resto la ruta responde "Página no encontrada"): lista de cuentas con email, plan y número de planes (sin ver su contenido), cambio Gratis/Premium y registro de acciones. Solo el admin principal nombra o quita admins. El admin principal no puede borrar su cuenta desde la app.

### Seguridad de datos (RLS)
- Cada persona solo ve y modifica sus perfiles, preferencias, planes y paradas. Sin sesión solo se lee el catálogo de sitios.
- Los planes compartidos solo se abren con su enlace (`get_shared_plan`): ya no se pueden listar ni se expone quién los creó.
- Permisos mínimos por tabla y por función, límites en servidor (3 planes en Gratis, topes anti-abuso, tamaño de textos) y la caché de direcciones solo admite coordenadas de la Comunidad de Madrid.

### Cuentas y acceso
- Email y contraseña (mín. 8 caracteres con letras y números), verificación por email, recuperación de contraseña, enlace mágico opcional, sesión persistente y cierre de sesión (`src/lib/auth.ts`).
- Rutas públicas: portada, `/entrar`, `/registro`, `/recuperar`, `/restablecer`, `/creditos` y planes compartidos `/p/:slug`. El resto pide sesión (`RequireAuth`) y, tras entrar, vuelve a la página pedida.
- En Supabase → Authentication: deja activado "Confirm email" y sube la longitud mínima de contraseña a 8. El correo incluido de Supabase solo envía a miembros del equipo del proyecto y con pocos envíos por hora: para usuarios reales configura un SMTP propio (Authentication → Emails → SMTP).
3. Crea `.env.local` con:
```
VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=eyJ...
```

## Reseñas de sitios (Fase 1)
- En un plan guardado, desde el día del plan aparece «¿Qué tal fue tu plan?» (Pinazo) y cada parada se valora en un toque: estrellas 1-5, hasta 5 etiquetas («Buenas vistas», «Colas largas»…) y un comentario opcional de 500 caracteres. Se puede editar durante 7 días.
- Para probarlo antes del día del plan, añade `?resenas=ya` a la URL del plan.
- La nota media (★ 4,6 (38)) sale en las paradas, en las alternativas y en Explorar.
- Servidor (`0006_reviews.sql`): una reseña por persona y sitio, solo con el email verificado, máximo 20 al día. «Visita verificada» la calcula la base de datos (el sitio estaba en un plan guardado suyo con fecha pasada). Los textos con enlaces, teléfonos o insultos quedan pendientes y no cuentan. Nadie lee reseñas ajenas con su autor: todos ven solo las medias (`place_ratings`, media bayesiana con 5 votos previos de 3,8). Los admins pueden ocultar o publicar con `admin_set_review_status`, que queda en el registro de acciones.
- Planificador: los sitios bien valorados suben y las etiquetas cuentan según el plan (con niños, tranquilo, barato…). Lo que valoraste con 1-2 estrellas no se te vuelve a proponer. El agente de IA (`generate-plan`) recibe la media y lo que destacan los sitios con 3 reseñas o más.
- En modo demo las reseñas se guardan en el navegador.

## Reseñas: comunidad y gamificación (Fase 2)
- **Opiniones públicas sin autor:** en cada parada, «Opiniones (n)» muestra las reseñas con su nota, etiquetas, comentario y el **nivel** de quien la escribió (nunca su nombre). Se puede marcar «Útil» o «Denunciar» (spam, ofensiva, no parece real, otro). Con 3 denuncias de personas distintas la reseña queda pendiente y deja de contar.
- **Puntos** (`src/lib/gamification.ts` y `private.user_points()`): 10 por reseña, +10 con un consejo de 20 caracteres o más, +10 con visita verificada, +2 por cada «útil» recibido. Una reseña de 1★ suma lo mismo que una de 5★: se premia contribuir, no opinar bien.
- **Niveles:** Explorador/a (0), Planazero (50), Guía de barrio (150) y Leyenda de Madrid (400). Pinazo lleva un accesorio por nivel.
- **Insignias:** Primera reseña, Buena pluma, Ruta del vermut, Cultureta, Pulmón verde, Escapador/a, Vecino/a de barrio, Útil para la comunidad y Racha de 3 findes.
- Al valorar se ven los puntos ganados, las insignias nuevas y la subida de nivel. El progreso completo está en Mi cuenta. En Mis planes, Pinazo avisa «¿Qué tal el finde?» si un plan de los últimos 10 días tiene paradas sin valorar.
- **Moderación:** en `/admin`, «Reseñas por revisar» lista las pendientes y las publicadas con denuncias, sin mostrar quién las escribió. Publicar borra sus denuncias; cada acción queda en el registro.
- «Descargar mis datos» incluye también tus reseñas.

## Reseñas: planes, zonas, fotos e IA (Fase 3)
- **Valorar el plan entero:** al terminar un plan vivido (fecha pasada) se puede puntuar el conjunto (1 a 5), decir si encajó con el presupuesto y con el tiempo, y dejar un consejo corto. Suma 10 puntos y cuenta para la insignia «Crítico/a de planes».
- **Zonas y escapadas:** en Explorar, la cabecera de cada zona muestra la nota media de los planes hechos allí (y el % dentro de presupuesto) y la media de las reseñas de sus sitios. Arriba de la lista aparece «Lo mejor del mes»: los 3 sitios mejor valorados de la zona en los últimos 30 días (`get_monthly_top`, media bayesiana).
- **Fotos:** hasta 3 por reseña, que se reducen en el móvil a WebP de 1280 px antes de subir (bucket privado `review-photos`, máximo 1,5 MB). Ninguna foto se ve en público hasta que un admin la publica en `/admin` → «Fotos por revisar». Cada foto publicada suma 5 puntos (insignia «Ojo de fotógrafo/a»).
- **Resumen de opiniones:** con 3 o más reseñas con texto, Premium (y admins) ven un resumen escrito por la IA (Edge Function `review-summary`, se guarda en caché y solo se rehace con 3 reseñas nuevas o cada 14 días). En Gratis se ve un resumen básico a partir de las etiquetas.
- **Pinazo usa las notas:** al replanificar conoce la nota y el número de reseñas de cada sitio y prefiere los bien valorados.
- `review-summary` se despliega con el mismo workflow. A mano: `supabase functions deploy review-summary --no-verify-jwt`.

## Ocio en familia: teatros, cines, boleras y más
- `scripts/places.ocio.mjs` añade 28 sitios reales: teatros con programación familiar, teatro infantil y títeres del Retiro, magia, cines, boleras, un escape room, Parque Warner, SnowZone, Atlantis Aquarium y Parque Europa. Se regeneran `places.json` y `seed.sql` con `node scripts/gen-seed.mjs`.
- Los sitios con la etiqueta `por-confirmar` no tienen precio ni sesiones comprobados: la app muestra «Precio por confirmar» y pide mirar la cartelera. Su coste solo reserva presupuesto.
- El planificador y Pinazo entienden «vamos al cine», «títeres», «magia», «bolos», «escape room» o «atracciones» (también junto a «con niños»), y esperan a la hora de apertura de un sitio (p. ej. títeres a las 12:00).
- Para tenerlos en Supabase hay que volver a ejecutar `supabase/seed.sql` (es repetible).
- 27 cines de Madrid capital con cartelera (estrenos, versión original, salas de autor y el Autocine), con precio y sesiones «por confirmar».
- Parques de la Comunidad (Warner, Warner Beach, Aquópolis, Safari Madrid, El Bosque Encantado, Aventura Amazonia, De Pino a Pino, Xanadú y Parque Europa) salen en Explorar como escapadas. La etiqueta `temporada-M-N` (meses) los oculta fuera de temporada: los acuáticos solo de junio a septiembre; Warner y el Parque de Atracciones de marzo a diciembre.

## Tiempo (Open-Meteo)
- Previsión de 16 días por horas de [Open-Meteo](https://open-meteo.com), gratis y sin clave; se pide desde el navegador con caché de 1 hora (`src/lib/weather.ts`).
- Al crear un plan se ve el tiempo del sábado y del domingo; si se espera lluvia el día elegido, se activa "Puede llover" (sitios a cubierto), que se puede desactivar.
- En el itinerario: resumen del día, tiempo a la hora de cada parada y avisos de lluvia (con botón "Adaptar a la lluvia"), calor (≥ 32 °C) o frío (≤ 5 °C). En la portada, la previsión del finde.
- Licencia: datos CC BY 4.0, se cita "Open-Meteo.com" junto al tiempo y en Créditos. La API gratuita es solo para uso no comercial (menos de 10.000 llamadas al día); si Planazo pasa a cobrar, contrata su API comercial y pon su URL en `VITE_WEATHER_URL`.

## Tráfico en tiempo real (datos abiertos, gratis)
- **Madrid ciudad:** sensores del Ayuntamiento de Madrid ([pm.xml](https://informo.madrid.es/informo/tmadrid/pm.xml), cada ~5 min, CC BY 4.0). En el plan se ve el estado alrededor de cada parada (fluido, denso, retenciones, atasco) y un resumen.
- **Escapadas:** incidencias de la DGT en el [Punto de Acceso Nacional](https://nap.dgt.es/) (DATEX II v3.7, cada minuto, CC BY), filtradas al camino de Madrid al pueblo y a sus carreteras (`roads` en `src/lib/escapadas.ts`). Si hay retenciones, se sugiere salir antes o ir en tren/bus.
- Pinazo recibe el resumen del tráfico y lo usa al responder («la A-3 está cargada, sal antes o ve en tren»), también en modo básico.
- Va por la Edge Function `traffic` (proxy con caché, sin secretos), porque las fuentes no están pensadas para el navegador y el XML de la DGT pesa varios MB. Se despliega sola con el workflow «Publicar el agente de IA (Supabase)» al llegar a `main` (o a mano: `supabase functions deploy traffic --no-verify-jwt`). Sin la función, el bloque de tráfico no aparece; con `?trafico=demo` en la URL se ven datos de ejemplo (marcados como tales).
- Es el tráfico de **ahora**: si el plan es otro día, la app lo dice.

## Explorar y escapadas por la Comunidad de Madrid
- `/explorar` tiene dos pestañas: **Madrid ciudad** (19 zonas por barrios) y **Escapadas** (9 pueblos: San Lorenzo de El Escorial, Aranjuez, Alcalá de Henares, Chinchón, Manzanares el Real y La Pedriza, Cercedilla, Rascafría y El Paular, Buitrago del Lozoya y Patones de Arriba). La lista muestra los nombres completos y se pliega en el móvil al elegir una zona.
- Cada escapada (`src/lib/escapadas.ts`) tiene un punto de llegada y una línea de "Cómo llegar" en transporte público. Son estimaciones: se recomienda confirmar en crtm.es o renfe.com.
- "Crear un plan desde aquí" usa ese punto como salida, así que el plan se queda en el pueblo; el título y el aviso de cómo llegar lo indican. Un plan normal (sin salida) sigue siendo solo de Madrid ciudad.
- Al añadir lugares nuevos hay que volver a ejecutar `supabase/seed.sql` en Supabase; si no, guardar un plan con esos lugares falla.

## Agente de IA (Claude)
La web publicada usa el agente de IA por defecto (`VITE_AI_FUNCTION`, pon la variable del repositorio a `0` para apagarlo). La clave de Anthropic **nunca** va en el cliente: vive como secreto en la Edge Function `generate-plan` de Supabase.

Para publicarla (una vez; después se vuelve a desplegar sola cuando cambia `supabase/functions/` en `main`):
1. En GitHub → Settings → Secrets and variables → Actions → *New repository secret*, crea `SUPABASE_ACCESS_TOKEN` (supabase.com/dashboard/account/tokens) y `ANTHROPIC_API_KEY` (platform.claude.com → API keys).
2. El workflow **"Publicar el agente de IA (Supabase)"** se ejecuta al llegar a `main`; también se puede lanzar a mano en Actions (*Run workflow*).

O a mano con la CLI:
```bash
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase functions deploy generate-plan --no-verify-jwt
```
La función solo atiende a personas con sesión iniciada (así nadie gasta la clave desde fuera), solo ofrece a la IA lugares a menos de 14 km del punto de salida (o de Sol), usa el modelo `claude-opus-5-5` con salida JSON estricta y solo puede elegir lugares de la tabla `places`. Tiene activado el respaldo automático del servidor (`fallbacks: "default"`) por si el modelo rechaza una petición.

**Respaldo:** sin sesión, si la función no está desplegada, no tiene clave, falla o tarda más de 60 s, la app usa el planificador local y el plan lo indica ("Planificador local" en vez de "Generado con IA"). Si la función no existe o no tiene clave, la app deja de intentarlo en esa visita para no hacer esperar.

## Pinazo, el asistente conversacional
En la página de cada plan hay un botón con Pinazo (la mascota) que abre un chat para **replanificar hablando**: «empieza a llover», «vamos con niños», «tenemos 30 € por persona», «quita la segunda parada», «cambia la comida», «empezamos a las 11»... Pinazo cambia el plan, dice qué ha cambiado y cada cambio se puede deshacer. También resuelve dudas de la app y de Premium (también en `/precios`).

- **Con IA:** Edge Function `pinazo-chat` (`supabase/functions/pinazo-chat`), con la misma clave `ANTHROPIC_API_KEY` en el servidor y el modelo `claude-opus-5-5` con salida JSON estricta. Recibe la conversación (últimos 12 mensajes), el plan, el tiempo de Open-Meteo y una lista de lugares cercanos de la tabla `places`; solo puede devolver lugares de esa lista, y la app vuelve a validarlos.
- **Límite por persona:** 30 mensajes al día en Gratis y 150 en Premium (`consume_ai_quota`, migración `0005_pinazo_chat.sql`; ejecútala en el SQL Editor, es repetible). Al agotarlo, Pinazo sigue en modo básico hasta el día siguiente.
- **Respaldo:** sin sesión, sin la función desplegada, sin cupo o si la IA falla o tarda más de 45 s, responde el asistente básico (`src/lib/pinazo.ts`), que entiende las peticiones más comunes y usa el planificador local. Los mensajes con IA llevan la etiqueta «IA».
- Se despliega con el mismo workflow que `generate-plan`. A mano: `supabase functions deploy pinazo-chat --no-verify-jwt`.

## Estructura
- `scripts/places.src.mjs` (40 lugares iniciales), `scripts/places.family.mjs` (ocio en familia y restaurantes de todo Madrid) y `scripts/places.escapadas.mjs` (31 sitios de las escapadas; los sitios para comer son zonas con varios restaurantes) → `node scripts/gen-seed.mjs` regenera `src/data/places.json`, `supabase/seed.sql` y `supabase/setup.sql`.
- `src/lib/planner.ts` → planificador local (fallback de la IA): proximidad, presupuesto y horario.
- `src/lib/routing.ts` → rutas a pie OSRM (línea recta si falla). `src/lib/geocode.ts` → Nominatim con caché.
- `src/components/ItineraryView.tsx` + `MapView.tsx` → Feature 2 (itinerario + mapa Leaflet con teselas estándar de OpenStreetMap, sin clave; se cambian en `src/lib/tiles.ts` o con `VITE_TILES_URL`).

Horarios y precios del seed son estimaciones (`is_verified = false`).
