/** Qué pide la persona: si quiere un video y qué debe sonar en él. Sin importaciones: también lo cargan los programas de ensayo con Node. */

// Diminutivos y faltas frecuentes («videito», «vidio») también piden un video.
const VIDEO = /\b(?:videos?|videitos?|vidios?|videoclips?|reels?|shorts|youtube short|un short|short film|mp4|motion graphics)\b/
// «Un TikTok» designa una pieza. Una cuenta, un perfil o material para una publicación son otros encargos.
const SOCIAL_CLIP =
  /\b(un|otro|a|another) tik ?tok\b(?![ -](?:account|profile|channel|shop|bio|caption|thumbnail|script|logo|clone|bot|page)\b)/g
const ANIMATION = /\b(?:animacion(?:es)?|animations?|animated clip|clip animado|anima(?:r|me)?|animate)\b/
const CREATE =
  /\b(?:haz(?:me|lo|la)?|hac(?:er(?:me|lo|la|nos)?|eme)|crea(?:me|r(?:me|lo|la)?|lo|la)?|genera(?:me|r(?:me|lo|la)?|lo|la)?|produce(?:me)?|producir|arma(?:me|r)?|prepara(?:me|r)?|monta(?:me|r)?|disena(?:me|r)?|renderiza(?:me|r|lo|la)?|exporta(?:me|r|lo|la)?|convierte(?:me|lo|la)?|pasa(?:me|lo|la)?|anima(?:me|r)?|animate|make|create|build|generate|produce|render|export|turn|convert)\b/
const WANT =
  /\b(?:quiero|necesito|me gustaria|i want|i need|i'd like) (?:que me hagas |que me crees )?(?:un[ao]? |an? )?(?:video|reel|mp4|animacion|animation|short film|animated)\b/
// «Quiero mostrar los resultados … en un video horizontal»: el video llega después de lo que se quiere contar.
const WANT_IN =
  /\b(?:quiero|necesito|me gustaria|i want|i need|i'd like) [^.?!\n]{0,90}?\b(?:en|con|as|in) (?:un[ao]? |an? )?(?:video|videito|reel|animacion|animated video)\b/
const ADVICE =
  /\b(?:como (?:puedo|se|hacer|crear|generar|renderizar|exportar|animar)|se puede|es posible|sabes (?:hacer|crear)|how (?:to|do|can|would)|can i|is it possible|expli(?:ca|came)|ensename|explain|tutorial|instrucciones|instructions|consejos|tips|ideas? (?:para|de|for|to)|guion(?:es)?|script for|script to|script para|codigo para|prompt para|prompt for|storyboard|analiza(?:me|r)?|analy[sz]e|transcrib\w*|resum(?:e|en)|summari[sz]e)\b/
const QUERY =
  /^(?:[¿\s]*(?:que|cual|cuanto|puedo|podemos|what|which|why|where|when)\b|[¿\s]*(?:puedes|can you|do you) (?:crear|hacer|generar|make|create|generate) (?:videos?|reels?)\s*\?*$)/
const WEB =
  /\b(?:reproductor(?:es)?|video players?|video games?|video calls?|video editor|editor de video|videollamada|videojuego|autoplay|playback|controles de video|video controls|embed|iframe|widget|hover|loader|spinner|boton|button|background video|video de fondo)\b|<video\b/
const WEB_TARGET = /\b(?:pagina web|sitio web|webpage|website|landing page|componente|component)\b/
const NEGATIVE =
  /\b(?:no|nunca|sin|evita|not|don't|do not|dont|never|without) (?:(?:quiero|necesito|que|me|un[ao]?|el|la|want|need|you|to|an?|the) ){0,5}(?:videos?|reels?|mp4|animacion(?:es)?|animation|crea\w*|crees|genera\w*|generes|hacer|hagas|producir|produzcas|render\w*|export\w*|mak(?:e|ing)|creat\w*|generat\w*|animat\w*)\b/

export function normalizeRequest(text: string): string {
  return text
    .slice(0, 8192)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/’/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(SOCIAL_CLIP, (match, article: string, index: number, source: string) => {
      const before = source.slice(Math.max(0, index - 48), index)
      const verb = before.match(/\b\w+ $/)?.[0] ?? ''
      const alias = article + ' video'
      return CREATE.test(verb) || WANT.test(before + alias) ? alias : match
    })
}

// Sin verbo, un pedido que empieza por el video y fija formato o duración («video horizontal de 20 s del ciclo del agua»).
const SPEC =
  /^[\s¡¿]*(?:(?:un|una|otro|a|an) )?(?:videos?|videitos?|vidios?|reels?|animacion|animated video)\b[^.?!\n]{0,60}\b(?:\d+\s*(?:s|seg|segundos?|seconds?)\b|vertical|horizontal|cuadrado|square|landscape|portrait)/

export function isProduction(plain: string): boolean {
  const target = VIDEO.exec(plain) ?? ANIMATION.exec(plain)
  if (!target || NEGATIVE.test(plain) || QUERY.test(plain) || WEB.test(plain)) return false
  // «Dame ideas para crear un video» pide consejo. «Crea un video con esta idea» pide el archivo.
  const beforeTarget = plain.slice(0, target.index)
  if (ADVICE.test(beforeTarget) || WEB_TARGET.test(beforeTarget)) return false
  if (
    !CREATE.test(plain) &&
    !WANT.test(plain) &&
    !(WANT_IN.test(plain) && !plain.includes('?')) &&
    (!SPEC.test(plain) || plain.includes('?'))
  )
    return false
  // Una animación CSS puede ser solo para la web. Hace falta una señal de entrega audiovisual.
  return VIDEO.test(plain) || /\b(?:\d+\s*(?:s|segundos?|seconds?)|fps|reels?|tiktok|renderiza\w*|export\w*)\b/.test(plain)
}

export function wantsVideo(text: string): boolean {
  return isProduction(normalizeRequest(text))
}

// ── Qué debe sonar ──────────────────────────────────────────────────────────────────────────────
// Única lectura del audio pedido: la usan las instrucciones del turno, el rechazo del render, los avisos y el evaluador de los ensayos.
const MUSIC = '(?:musica|music|musiquita|soundtrack|banda sonora|canciones|cancion|songs?)'
const VOICE =
  '(?:voces|voz|voice[ -]?overs?|voices?|locucion(?:es)?|locutor(?:a|es|as)?|narracion(?:es)?|narrador(?:a|es|as)?|narrations?|narrators?)'
const SOUND = '(?:audio|sonidos?|sounds?|som)'
const HEARD = `(?:${MUSIC}|${VOICE}|${SOUND})`
const ANY = '(?:(?:nada de|any|ninguna?|ningun|la|el|los|las|una?|de) )?'
// Una coma solo continúa la negación si la lista acaba en «ni», «o»: «sin voz, música ni sonido». En «sin música, narración en español» no.
const LIST = `(?:(?:\\s*,\\s*${HEARD})*\\s*,?\\s+(?:ni|o|or|nor)\\s+(?:sin |de )?${HEARD}\\b)*`
const NOT_IT = '(?:sin|ni|no|without|sem|cero|zero|nada de)'
const NOT_DO =
  "(?:no|don't|dont|do not) (?:(?:le|les|me|lo|la) )?(?:pongas?|agregues|anadas|incluyas|uses|usar|quiero|lleve|tenga|want|add|use|include|debe (?:llevar|tener|haber))(?: que (?:tenga|lleve|haya))?|(?:quita|saca|elimina|remove|mute)(?:le|les)?"
const DENIED = `\\b(?:${NOT_DO}|${NOT_IT}) ${ANY}${HEARD}\\b(?! (?:de fondo|ambiente|ambiental))${LIST}`
const DENIED_BACKGROUND = `\\b(?:${NOT_DO}|${NOT_IT}) ${ANY}(?:${MUSIC}|${SOUND}) (?:de fondo|ambiente|ambiental)\\b`
const QUIET = '(?:mud[oa]s?|silencios[oa]s?|en silencio)'
const NOT_MUTED = `\\bno (?:(?:lo|la|me|quiero|que|debe|puede|sea|quede|quedar|ser|dejes|dejar|vaya|este|un|una|video|reel) ){1,5}${QUIET}\\b`
// «Leer en silencio», «gente que estudia en silencio» y «cine mudo» son temas. «Debe quedar en silencio» describe el video.
const STATE = '(?:quedar|dejar|estar|ir|permanecer|mantener|salir|seguir|terminar|reproducir)'
const MUTED = [
  `(?<!\\b(?!${STATE}\\s)\\w+(?:ar|er|ir|ando|iendo|yendo)\\s)(?<!\\bque (?!(?:quede|este|vaya|sea|salga|termine|siga|se)\\s)\\w+\\s)\\ben (?:(?:completo|total|absoluto) )?silencio\\b`,
  '(?:^|[,.;:(]\\s*|\\b(?:con|y) )silencio (?:total|absoluto|completo)\\b',
  '(?<!\\b(?:cine|peliculas?|personajes?|era)\\s)\\bmud[oa]s?\\b',
  '(?<!\\b(?:lugar|lugares|ciudad|sala|casa|barrio|noche|motor|motores|autos?)\\s)\\bsilencios[oa]\\b',
  '\\bsilenci(?:ad[oa]|al[oa])\\b',
  '\\b(?:silent|muted?)\\b(?!\\s+(?:films?|movies?|night|era|cinema))',
  '\\bno (?:debe sonar|suene)\\b'
].join('|')
// «Un video sobre la voz» o «con datos sobre música» describe el tema. Solo cuenta como pedido lo que se le pone al video.
const ASKED = [
  NOT_MUTED,
  `\\b(?:con|with|pon(?:le|gas|ga|er(?:le)?|e)?|agreg\\w+|anad\\w+|incluy\\w+|add|include|lleve|lleva|tenga|quiero|solo|solamente|unicamente|only|just|ahora|now)\\s+(?:(?:algo|un poco) de\\s+)?(?:(?!(?:sin|without|no|cero|zero|ni|de|del|sobre|about|of)\\b)[\\w-]+\\s+){0,2}?${HEARD}\\b`,
  `\\b(?:${MUSIC}|${VOICE}) (?:de fondo|sea)\\b`,
  '\\bbackground music\\b',
  '\\bmusicalizad[oa]\\b',
  '\\bvoz en off\\b',
  '\\b(?:narrad[oa]s?|narrando|narrated)\\b',
  '(?<!\\b(?:idiomas?|lenguas?|lenguaje|espanol|ingles|castellano|cine)\\s)\\bhablad[oa]s?\\b',
  '\\bspoken\\b(?!\\s+(?:word|languages?))'
].join('|')
// «Un video hablando de X» suele significar «sobre X»: sugiere locución, pero no la exige.
const TALKING = '\\b(?:hablando (?:de|del|sobre|acerca de)|talking about)\\b'
const NAMED = `\\b(?:${HEARD}|hablando|narrar|narrame|narra|narrate|narrating)\\b`
const AUDIO = new RegExp(
  `(?<background>${DENIED_BACKGROUND})|(?<asked>${ASKED})|(?<refused>${DENIED})|(?<muted>${MUTED})|(?<talking>${TALKING})|(?<named>${NAMED})`,
  'g'
)
const mentions = (word: string, text: string): boolean => new RegExp(`\\b${word}\\b`).test(text)

type AudioWish = 'pedido' | 'rechazado' | 'sugerido' | 'mencionado' | undefined

/**
 * Qué dijo la persona de la música y de la voz, por separado: «narrado, sin música» pide una y rechaza la otra. La última indicación manda.
 * Pedir otro video olvida lo que se quería para el anterior, pero no lo que se rechazó.
 */
export function audioWishes(instructions: string): { music: AudioWish; voice: AudioWish } {
  const wish: { music: AudioWish; voice: AudioWish } = { music: undefined, voice: undefined }
  const kinds = ['music', 'voice'] as const
  for (const line of normalizeRequest(instructions.slice(-8192)).split('\n')) {
    if (isProduction(line)) for (const kind of kinds) if (wish[kind] !== 'rechazado') wish[kind] = undefined
    for (const { 0: found, groups = {} } of line.matchAll(AUDIO)) {
      const both = !!groups.muted || mentions(SOUND, found) || mentions(QUIET, found)
      const music = mentions(MUSIC, found) || /musicaliz/.test(found)
      const about = { music: both || music || !!groups.background, voice: !groups.background && (both || !music || mentions(VOICE, found)) }
      const to: AudioWish = groups.asked ? 'pedido' : groups.talking ? 'sugerido' : groups.named ? 'mencionado' : 'rechazado'
      for (const kind of kinds)
        if (about[kind] && (to === 'pedido' || to === 'rechazado' || !wish[kind] || wish[kind] === 'mencionado')) wish[kind] = to
    }
  }
  return wish
}

/** Pedido inequívoco de voz: sin pista de audio el render se rechaza. */
export const wantsSpokenVideo = (instructions: string): boolean => audioWishes(instructions).voice === 'pedido'

/** Pedido que puede ser hablado («hablando de…», «talking about…»): solo se sugiere la locución. */
export function suggestsSpokenVideo(instructions: string): boolean {
  const { voice } = audioWishes(instructions)
  return voice === 'pedido' || voice === 'sugerido'
}

const PROMOTIONAL = /\bpromo|\breel\b|publicitari|\banunci/
const isPromotional = (request: string): boolean => PROMOTIONAL.test(normalizeRequest(request.slice(-8192)))

export function needsMusic(request: string): boolean {
  return isPromotional(request) && audioWishes(request).music !== 'rechazado'
}

/** En cuadros, reserva los tiempos de la pista que puede llegar recién en el MP4. */
export function expectsSoundtrack(request: string): boolean {
  const { music } = audioWishes(request)
  return music ? music !== 'rechazado' : isPromotional(request)
}

/**
 * Qué pista debe llevar el MP4: `required` si se pidió música, voz o sonido; `silent` si se rechazó la música y no se habla de voz; `any`
 * si no se dijo. Solo habla de que haya pista: que exista no certifica que se oigan voz o música.
 */
export function expectedAudio(request: string): 'silent' | 'required' | 'any' {
  const { music, voice } = audioWishes(request)
  if (music === 'pedido' || voice === 'pedido') return 'required'
  return music === 'rechazado' && (!voice || voice === 'rechazado') ? 'silent' : 'any'
}
