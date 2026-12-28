/**
 * Marca de una detención que pide la app (el vigilante, el relevo de una espera), no la persona (F8-B518). Se añade a `session.abort`: un motor
 * que registra las detenciones cancela igual, pero no da el turno por detenido, y los trabajos en segundo plano de ese turno siguen
 * pudiendo avisar. Uno que no la conoce la ignora. El SDK está fijado a esa versión: el prefijo `$query_` pasa un parámetro que no declara.
 */
export const AUTOMATIC_ABORT = { $query_motivo: 'automatico' } as const
