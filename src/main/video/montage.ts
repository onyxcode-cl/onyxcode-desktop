import type { PhotoInput } from './project-input'

export const montageSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 12,
  description:
    'Montaje fotográfico editable con movimiento de cámara y tipografía. Cada foto debe ser un destino de fotos. Sin html, archivos ni composicion. Duración total hasta 120 s. Foco normalizado desde arriba a la izquierda. Omite texto si no se pide.',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['foto', 'duracion'],
    properties: {
      foto: { type: 'string' },
      duracion: { type: 'number', minimum: 1, maximum: 120 },
      titulo: { type: 'string', maxLength: 58 },
      detalle: { type: 'string', maxLength: 84 },
      focoX: { type: 'number', minimum: 0, maximum: 1 },
      focoY: { type: 'number', minimum: 0, maximum: 1 }
    }
  }
} as const

function label(value: unknown, max: number): string {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f]/u.test(value))
    throw Error(`Usa un texto breve de hasta ${max} caracteres por campo.`)
  return value.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function focus(value: unknown): number {
  if (value === undefined) return 50
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw Error('focoX y focoY van de 0 a 1.')
  return Math.round(value * 100)
}

/** Las fotos ya pasan por photoInputs y la autoridad de cada modo. Solo se emiten rutas locales y texto escapado. */
export function photoMontage(
  raw: unknown,
  photos: PhotoInput[],
  [width, height]: readonly [number, number]
): { html: string; duration: number } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 12) throw Error('montaje requiere de 1 a 12 planos con sus fotos.')
  let frames = 0
  const shots = raw
    .map((shot) => {
      if (
        !shot ||
        typeof shot !== 'object' ||
        Array.isArray(shot) ||
        Object.keys(shot).some((key) => !Object.hasOwn(montageSchema.items.properties, key))
      )
        throw Error('Plano de montaje no válido.')
      const { foto, duracion, titulo, detalle, focoX, focoY } = shot
      if (typeof foto !== 'string' || !photos.some((p) => p.destino === foto))
        throw Error('Cada foto del montaje debe coincidir con un destino de fotos, por ejemplo assets/lago.jpg.')
      if (
        typeof duracion !== 'number' ||
        !Number.isFinite(duracion) ||
        duracion < 1 ||
        Math.abs(duracion * 30 - Math.round(duracion * 30)) > 1e-6
      )
        throw Error('Cada plano debe durar al menos un segundo en pasos de 1/30 s.')
      const start = frames / 30
      frames += Math.round(duracion * 30)
      if (frames > 3600) throw Error('La duración del montaje supera 120 s.')
      const focusPoint = focus(focoX) + '% ' + focus(focoY) + '%'
      const heading = label(titulo, 58),
        kicker = label(detalle, 84)
      const path = foto.split('/').map(encodeURIComponent).join('/')
      return `<section data-at="${start}" data-length="${duracion}"><img src="${path}" alt="" style="object-position:${focusPoint};transform-origin:${focusPoint}"></section>
      <header>${kicker ? `<p>${kicker}</p>` : ''}${heading ? `<h1>${heading}</h1>` : ''}</header>`
    })
    .join('\n')
  const duration = frames / 30
  const vertical = width < height
  const title = width > height ? 150 : 121
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0}
  body,main{background:#0a0b12;color:white;overflow:hidden}
  main{position:relative;width:${width}px;height:${height}px}
  section,img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  section{overflow:hidden} section:not(:first-child),header{opacity:0}
  header{position:absolute;z-index:2;left:${vertical ? 10 : 7}%;bottom:${vertical ? 31 : 11}%;width:${vertical ? 80 : 85}%;text-shadow:0 3px 24px #04081580;overflow-wrap:anywhere}
  p{font:700 ${vertical ? 48 : 40}px/1.32 Inter,Arial,sans-serif;letter-spacing:.095em;margin-bottom:26px}
  h1{font:500 ${title}px/1.08 "EB Garamond",Georgia,serif;letter-spacing:-.036em;text-wrap:balance}
  main:after{content:"";position:absolute;inset:0;background:linear-gradient(0deg,#030818e6 0%,#03081890 40%,transparent 78%),linear-gradient(55deg,#07162c45,transparent 63%);opacity:var(--shade,0)}
  </style></head><body>
  <main data-composition-id="main" data-start="0" data-width="${width}" data-height="${height}" data-duration="${duration}" data-fps="30">${shots}</main>
  <script src="assets/vendor/gsap.min.js"></script><script>
  (()=>{
    const main=document.querySelector('main')
    const shots=Array.from(main.querySelectorAll('section'))
    const ease=n=>{n=Math.min(1,Math.max(0,n));return n*n*(3-2*n)}
    const tl=gsap.timeline({paused:true})
    tl.to({}, {duration:${duration}, ease:'none'},0)
    window.__timelines={main:tl}
    let fitted=false
    window.lazunoxFrame=t=>{
      let shade=0
      shots.forEach((scene,i)=>{
        const photo=scene.firstElementChild,copy=scene.nextElementSibling
        if(!fitted){
          if(!photo.naturalWidth)throw Error('Foto no disponible en el plano '+(i+1))
          const heading=copy.querySelector('h1')
          if(heading)for(let px=${title};px>58 && copy.offsetHeight>${height * 0.42};px-=4)heading.style.fontSize=(px-4)+'px'
        }
        const u=t-Number(scene.dataset.at),d=Number(scene.dataset.length)
        const visible=u>=-.26&&u<=d+.26
        scene.style.visibility=visible?'visible':'hidden'
        copy.style.visibility=scene.style.visibility
        if(!visible)return
        const p=Math.max(0,Math.min(1,(u+.26)/(d+.52)))
        const travel=.35*p+.65*ease(p)
        const scale=1.025+.135*(i%2?1-travel:travel)
        photo.style.transform='scale('+scale+')'
        scene.style.opacity=i?ease((u+.26)/.52):1
        const a=i?ease(u/Math.min(.52,d*.38)):1
        const b=i===shots.length-1?1:ease((d-u)/Math.min(.4,d*.32))
        copy.style.opacity=a*b
        copy.style.transform='translateY('+(30*(1-a)-18*(1-b))+'px)'
        if(copy.childElementCount)shade=Math.max(shade,a*b)
      })
      main.style.setProperty('--shade',String(shade))
      fitted=true
    }
  })()
  </script></body></html>`
  return { html, duration }
}
