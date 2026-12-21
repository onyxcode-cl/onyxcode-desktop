import { artSource } from './graphics/art'
import { dataSource } from './graphics/data'
import { ribbonSource } from './graphics/ribbon'
import { parseGraphics } from './graphics/score'
import { stageSource } from './graphics/stage'

export { graphicsSchema } from './graphics/score'

/** La composición viaja con el usuario. El contenido del modelo siempre es JSON, nunca código ejecutable. */
export function motionGraphics(raw: unknown, [width, height]: readonly [number, number]) {
  const score = parseGraphics(raw)
  const data = JSON.stringify(score).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  const layers = score.scenes.flatMap((s) => s.layers)
  const library = [
    layers.some((l) => l.tipo !== 'filamentos') ? artSource : '',
    layers.some((l) => l.tipo === 'filamentos') ? ribbonSource : ''
  ].join('\n')
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0}
  html,body,main{width:${width}px;height:${height}px;overflow:hidden}
  main{position:relative;font:500 38px/1.2 Inter,Arial,sans-serif}
  canvas,section,aside{position:absolute}canvas{inset:0}
  section{transform:translateY(-50%);overflow-wrap:anywhere;text-wrap:balance}
  h1{line-height:1.08}em{font-family:"EB Garamond",Georgia,serif;font-weight:500;letter-spacing:-.035em}
  p{line-height:1.24;font-weight:500;letter-spacing:-.021em;text-wrap:pretty}
  aside{letter-spacing:-.035em;font-weight:700}
  </style></head><body>
  <main data-composition-id="main" data-start="0" data-width="${width}" data-height="${height}" data-duration="${score.duration}" data-fps="30">
  <canvas width="${width}" height="${height}"></canvas></main>
  <script src="assets/vendor/gsap.min.js"></script><script src="assets/graphics.js"></script><script>
  (()=>{
  const score=${data}
  ${stageSource}
  ${dataSource}
  })()
  </script></body></html>`
  return { duration: score.duration, html, library }
}
