/**
 * Datos del titular de Planazo para las páginas legales (aviso legal, privacidad y cookies).
 * Los valores entre corchetes son MARCADORES: sustitúyelos por los datos reales antes de publicar
 * la app para el público. Mientras quede alguno, las páginas lo resaltan en amarillo.
 */
export const TITULAR = {
  nombre: '[NOMBRE Y APELLIDOS O RAZÓN SOCIAL]',
  nif: '[NIF / CIF]',
  domicilio: '[DOMICILIO COMPLETO]',
  email: '[EMAIL DE CONTACTO]',
  /** Solo si es una sociedad: datos de inscripción en el Registro Mercantil. Déjalo vacío si eres persona física. */
  registro: '[DATOS DEL REGISTRO MERCANTIL, si es una sociedad]',
  /** Región donde está alojado el proyecto de Supabase (Supabase → Project Settings → General). */
  regionSupabase: '[REGIÓN DEL PROYECTO DE SUPABASE, p. ej. UE (Fráncfort)]',
  /** Quién envía los emails de verificación y recuperación (el servicio incluido en Supabase o un SMTP propio). */
  proveedorEmail: '[PROVEEDOR DE EMAIL: el servicio incluido en Supabase o tu SMTP]',
}

export const LEGAL_UPDATED = '12 de diciembre de 2026'

export const isPlaceholder = (v: string) => /^\[.*\]$/.test(v)
