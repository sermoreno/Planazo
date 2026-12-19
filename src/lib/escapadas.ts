/**
 * Escapadas de un día por la Comunidad de Madrid. Sin dependencias de mapas para poder usarlo en cualquier página.
 * "Cómo llegar" son estimaciones de líneas y tiempos: hay que confirmarlas en crtm.es o renfe.com.
 * El `neighborhood` de cada lugar del seed (scripts/places.escapadas.mjs) debe coincidir con uno de `neighborhoods`.
 */
export interface Escapada {
  id: string
  name: string
  blurb: string
  access: string
  hub: { label: string; lat: number; lng: number }
  neighborhoods: string[]
  /** Nombre corto y lado de la etiqueta en el mapa de escapadas (para que no se pisen). */
  short: string
  side: 'left' | 'right' | 'top' | 'bottom'
  /** Carreteras principales para ir en coche desde Madrid (para el aviso de tráfico). */
  roads: string[]
  /** Si hay tren de Cercanías, la alternativa cuando la carretera está cargada. */
  train?: string
}

export const ESCAPADAS: Escapada[] = [
  {
    id: 'escorial', roads: ['A-6', 'M-505'], train: 'Cercanías C-3', short: 'El Escorial', side: 'left', name: 'San Lorenzo de El Escorial', blurb: 'El monasterio de Felipe II y la Silla del rey entre robles y castaños.',
    access: 'Autobuses 661 y 664 desde Moncloa (~1 h) o Cercanías C-3 hasta El Escorial.',
    hub: { label: 'Centro de San Lorenzo', lat: 40.5936, lng: -4.1428 }, neighborhoods: ['San Lorenzo de El Escorial', 'El Escorial'],
  },
  {
    id: 'aranjuez', roads: ['A-4'], train: 'Cercanías C-3', short: 'Aranjuez', side: 'right', name: 'Aranjuez', blurb: 'Palacio real, jardines junto al Tajo y fresones en temporada.',
    access: 'Cercanías C-3 desde Atocha o Sol (~45 min).',
    hub: { label: 'Estación de Aranjuez', lat: 40.035, lng: -3.6191 }, neighborhoods: ['Aranjuez'],
  },
  {
    id: 'alcala', roads: ['A-2'], train: 'Cercanías C-2 o C-7', short: 'Alcalá', side: 'right', name: 'Alcalá de Henares', blurb: 'Universidad renacentista, la casa de Cervantes y tapa con cada caña.',
    access: 'Cercanías C-2 y C-7 desde Atocha (~35 min).',
    hub: { label: 'Estación de Alcalá de Henares', lat: 40.4889, lng: -3.3663 }, neighborhoods: ['Alcalá de Henares'],
  },
  {
    id: 'chinchon', roads: ['A-3', 'M-311'], short: 'Chinchón', side: 'right', name: 'Chinchón', blurb: 'Una plaza mayor de balcones de madera, mesones y anís.',
    access: 'Autobús 337 desde Conde de Casal (~50 min).',
    hub: { label: 'Plaza Mayor de Chinchón', lat: 40.1401, lng: -3.4225 }, neighborhoods: ['Chinchón'],
  },
  {
    id: 'manzanares', roads: ['M-607', 'M-608'], short: 'Manzanares', side: 'right', name: 'Manzanares el Real y La Pedriza', blurb: 'Un castillo de cuento a los pies de La Pedriza y el embalse de Santillana.',
    access: 'Autobús 724 desde Plaza de Castilla (~50 min).',
    hub: { label: 'Centro de Manzanares el Real', lat: 40.7266, lng: -3.8616 }, neighborhoods: ['Manzanares el Real'],
  },
  {
    id: 'cercedilla', roads: ['A-6', 'M-622'], train: 'Cercanías C-8', short: 'Cercedilla', side: 'left', name: 'Cercedilla y la Fuenfría', blurb: 'Pinares de la sierra, merenderos y una calzada romana.',
    access: 'Cercanías C-8 hasta Cercedilla (~1 h desde Chamartín).',
    hub: { label: 'Centro de Cercedilla', lat: 40.7375, lng: -4.0631 }, neighborhoods: ['Cercedilla'],
  },
  {
    id: 'paular', roads: ['A-1', 'M-604'], short: 'Rascafría', side: 'left', name: 'Rascafría y El Paular', blurb: 'El valle del Lozoya: monasterio, arboreto y río.',
    access: 'Mejor en coche (~1 h 15). En autobús, línea 194 desde Plaza de Castilla, con pocos servicios.',
    hub: { label: 'Centro de Rascafría', lat: 40.9047, lng: -3.8794 }, neighborhoods: ['Rascafría'],
  },
  {
    id: 'buitrago', roads: ['A-1'], short: 'Buitrago', side: 'right', name: 'Buitrago del Lozoya', blurb: 'Villa amurallada en un meandro del río y un museo con obra de Picasso.',
    access: 'Autobús 191 desde Plaza de Castilla (~1 h 15).',
    hub: { label: 'Centro de Buitrago', lat: 40.9925, lng: -3.6375 }, neighborhoods: ['Buitrago del Lozoya'],
  },
  {
    id: 'patones', roads: ['A-1', 'M-102'], short: 'Patones', side: 'right', name: 'Patones de Arriba', blurb: 'Arquitectura negra de pizarra y restaurantes en casas de piedra.',
    access: 'Mejor en coche (~1 h por la A-1); el coche se deja a la entrada del pueblo.',
    hub: { label: 'Entrada de Patones de Arriba', lat: 40.865, lng: -3.4915 }, neighborhoods: ['Patones'],
  },
  // Parques de ocio (scripts/places.ocio.mjs). Ubicación de los recintos aproximada.
  {
    id: 'warner', roads: ['A-4'], short: 'Parque Warner', side: 'right', name: 'Parque Warner (San Martín de la Vega)', blurb: 'Montañas rusas, personajes de Warner y, en verano, su parque acuático.',
    access: 'En coche por la A-4 (salida 22, ~30 min). Hay autobuses interurbanos: consulta líneas y horarios en crtm.es.',
    hub: { label: 'Parque Warner', lat: 40.2317, lng: -3.5943 }, neighborhoods: ['San Martín de la Vega'],
  },
  {
    id: 'xanadu', roads: ['A-5'], short: 'Xanadú', side: 'left', name: 'Xanadú (Arroyomolinos)', blurb: 'Nieve todo el año en SnowZone y el acuario Atlantis, bajo el mismo techo.',
    access: 'En coche por la A-5 (~30 min). También hay autobuses interurbanos: consulta en crtm.es.',
    hub: { label: 'Madrid Xanadú', lat: 40.2992, lng: -3.9275 }, neighborhoods: ['Arroyomolinos'],
  },
  {
    id: 'torrejon', roads: ['A-2'], train: 'Cercanías C-2 o C-7', short: 'Parque Europa', side: 'bottom', name: 'Parque Europa (Torrejón de Ardoz)', blurb: 'Réplicas de monumentos europeos, lago y zonas infantiles.',
    access: 'Cercanías C-2 o C-7 hasta Torrejón de Ardoz y autobús urbano, o en coche por la A-2 (~25 min).',
    hub: { label: 'Parque Europa', lat: 40.4469, lng: -3.4528 }, neighborhoods: ['Torrejón de Ardoz'],
  },
  {
    id: 'safari', roads: ['A-5', 'M-507'], short: 'Safari', side: 'left', name: 'Safari Madrid (Aldea del Fresno)', blurb: 'Leones, jirafas y elefantes desde tu coche.',
    access: 'Mejor en coche (~50 min por la A-5 y la M-507).',
    hub: { label: 'Centro de Aldea del Fresno', lat: 40.3239, lng: -4.2031 }, neighborhoods: ['Aldea del Fresno'],
  },
  {
    id: 'aquopolis', roads: ['A-6', 'M-503'], short: 'Aquópolis', side: 'left', name: 'Aquópolis (Villanueva de la Cañada)', blurb: 'Toboganes y piscina de olas, solo en verano.',
    access: 'En coche (~35 min por la M-503). También hay autobuses interurbanos: consulta en crtm.es.',
    hub: { label: 'Centro de Villanueva de la Cañada', lat: 40.4467, lng: -4.005 }, neighborhoods: ['Villanueva de la Cañada'],
  },
  {
    id: 'bosque', roads: ['A-5', 'M-501'], short: 'Bosque Encantado', side: 'left', name: 'El Bosque Encantado (San Martín de Valdeiglesias)', blurb: 'Figuras vegetales gigantes y dinosaurios a tamaño real.',
    access: 'Mejor en coche (~1 h por la M-501).',
    hub: { label: 'Centro de San Martín de Valdeiglesias', lat: 40.3625, lng: -4.4081 }, neighborhoods: ['San Martín de Valdeiglesias'],
  },
  {
    id: 'navacerrada', roads: ['A-6', 'M-601'], short: 'Navacerrada', side: 'top', name: 'Navacerrada', blurb: 'Circuitos de aventura entre pinos en el valle de la Barranca.',
    access: 'En coche por la A-6 y la M-601 (~50 min). También hay autobús interurbano desde Moncloa: consulta en crtm.es.',
    hub: { label: 'Centro de Navacerrada', lat: 40.73, lng: -4.0153 }, neighborhoods: ['Navacerrada'],
  },
]

export const ACCESS_NOTE = 'Confirma horarios en crtm.es o renfe.com.'

/** Escapada a la que pertenece un lugar (por su `neighborhood`), o undefined si está en Madrid ciudad. */
export const escapadaOf = (neighborhood: string | undefined) => (neighborhood ? ESCAPADAS.find((e) => e.neighborhoods.includes(neighborhood)) : undefined)
