const FPS = 30
const MAX_SAMPLES = 6
export const MAX_REVIEW_TIMES = 60

// Repartir por índice conserva los planos breves y ambos extremos incluso con duraciones desiguales.
function representativeSamples<T>(ordered: readonly T[]): T[] {
  if (ordered.length <= MAX_SAMPLES) return [...ordered]
  return Array.from({ length: MAX_SAMPLES }, (_, i) => ordered[Math.round((i * (ordered.length - 1)) / (MAX_SAMPLES - 1))]!)
}

/** Valida todos los instantes antes de muestrear. El máximo se conserva para comprobar la duración real de la composición. */
export function previewTimes(input: unknown): number[] | undefined {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_REVIEW_TIMES) return
  for (const time of input) if (!Number.isFinite(time) || time < 0 || time > 120) return
  if (input.length <= MAX_SAMPLES) return input
  return representativeSamples([...new Set<number>(input)].sort((a, b) => a - b))
}

/** Elige cuadros interiores de los intervalos indicados en segundos, sin rellenar huecos entre escenas. */
export function sceneReviewTimes(scenes: readonly { start: number; end: number }[]): number[] {
  if (!Array.isArray(scenes) || scenes.length < 1 || scenes.length > 60) throw Error('Indica entre 1 y 60 escenas para revisar.')
  let previousEnd = 0
  for (const scene of scenes) {
    if (!scene || !Number.isFinite(scene.start) || !Number.isFinite(scene.end))
      throw Error('Indica el inicio y el fin de cada escena en segundos.')
    if (scene.start < previousEnd || scene.end > 120 || scene.end - scene.start < 0.1 - 1e-12)
      throw Error('Ordena las escenas sin solaparlas entre 0 y 120 s. Cada escena debe durar al menos 0.1 s.')
    previousEnd = scene.end
  }

  const frames = representativeSamples(scenes).map(({ start, end }) => Math.round(((start + end) / 2) * FPS))

  // En tomas largas revisamos también la apertura y el cierre. Si faltan huecos reemplazan su propio punto medio.
  const opening = Math.round((scenes[0]!.start + 0.5) * FPS)
  const closing = Math.round((previousEnd - 0.5) * FPS)
  if (frames[0]! - opening >= FPS / 2) {
    if (frames.length === MAX_SAMPLES) frames.shift()
    frames.unshift(opening)
  }
  if (closing - frames.at(-1)! >= FPS / 2) {
    if (frames.length === MAX_SAMPLES) frames.pop()
    frames.push(closing)
  }
  return frames.map((frame) => frame / FPS)
}
