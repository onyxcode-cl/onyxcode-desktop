/** Validación conservadora y determinista, común a Word, Excel y PDF y a todos los modelos. */
import type { TranslateLangCode } from './translate-pdf'

const WORDS: Record<TranslateLangCode, Set<string>> = Object.fromEntries(
  Object.entries({
    es: 'el la los las un una unos unas de del que y en por para con sin se su sus es son al como esta este estas estos daños terceros causados cubren presente póliza cubrir gastos defensa ninguna reclamación asegurado cobertura siniestro monto nombre informe confidencial primero antes después nota importante texto cláusula contrato debe deberá será no hola',
    en: 'the a an of that and in by for with without is are as this these those its their shall will must not be been damage third parties caused covered policy cover costs defence defense claim insured coverage loss amount name report confidential first before after note important text clause contract no on to from or any all which such under each every within upon where whether has have may including following liability exclusion applies wording standard use other any',
    pt: 'o a os as um uma uns umas de do da dos das que e em por para com sem se seu sua seus suas é são ao como esta este estas estes danos terceiros causados apólice cobrir despesas defesa nenhuma reclamação segurado cobertura sinistro relatório nome contrato deverá será não',
    fr: 'le la les un une des du de que et en par pour avec sans se son ses est sont au aux comme cette ces dommages tiers causés police couvrir frais défense aucune réclamation assuré couverture sinistre rapport nom contrat doit sera ne pas',
    de: 'der die das ein eine eines einer den dem des und in von für mit ohne ist sind als diese dieser dieses schäden dritte verursacht versicherung deckung kosten verteidigung anspruch versicherte bericht name vertrag muss wird nicht',
    it: 'il lo la i gli le un uno una di del della che e in per con senza si suo suoi è sono al come questa questo queste questi danni terzi causati polizza coprire spese difesa nessuna richiesta assicurato copertura sinistro rapporto nome contratto deve sarà non'
  }).map(([k, words]) => [k, new Set(words.split(' '))])
) as Record<TranslateLangCode, Set<string>>

const TAG = /<\/?(?:[biu]|c(?:=#[0-9a-fA-F]{6})?|l(?:=\d+)?|[rg]\d+)>|\[\[|\]\]/g
const MARK = /⟦\d+⟧/g
export function translationPlain(text: string): string {
  return text.replace(TAG, '').replace(MARK, '').replace(/\s+/g, ' ').trim()
}
function words(text: string): string[] {
  return text.toLowerCase().match(/\p{L}+/gu) ?? []
}
function score(text: string, lang: TranslateLangCode, against?: TranslateLangCode): number {
  return words(text).filter((w) => WORDS[lang].has(w) && (!against || !WORDS[against].has(w))).length
}
function sourceLanguage(text: string, target: TranslateLangCode): TranslateLangCode | undefined {
  const ranked = (Object.keys(WORDS) as TranslateLangCode[]).map((lang) => ({ lang, n: score(text, lang) })).sort((a, b) => b.n - a.n)
  const best = ranked[0]
  return best.n > 0 && best.lang !== target && best.n > score(text, target) ? best.lang : undefined
}

/** Solo identidades reconocibles, direcciones, siglas o nombres cortos sin palabras de origen. */
const SPANISH_ENDING =
  /(?:dad|ción|cion|sión|sion|miento|ado|ada|ados|adas|ido|ida|ante|encia|ancia|anza|ero|era|ivo|iva|ales|ores|ones)$/iu
function invariant(text: string, source: TranslateLangCode | undefined, target?: TranslateLangCode): boolean {
  if (/^(?:https?:\/\/\S+|\S+@\S+\.\S+|(?:[A-Za-z]:)?[/\\][^\n]+)$/.test(text)) return true
  if (/^(?:(?:RUT|RUN|UF|USD|EUR|CLP|IVA|ID|N[°º.]?)\s*)?[\d\s.,+%$€£/():–-]+[kK]?$/.test(text)) return true
  if (/^(?:calle|avenida|av\.?|pasaje|camino|street|road|rue|via)\s+.{1,100}\d[\w\s.,#/-]*$/iu.test(text)) return true
  const ws = text.match(/\p{L}+/gu) ?? []
  if (!ws.length) return true
  // Nombres compuestos con partículas: «Juan de la Cruz», «Banco del Sur».
  const particles = new Set(['de', 'del', 'la', 'las', 'los', 'da', 'do', 'dos', 'das', 'di', 'van', 'von'])
  const distinctive = ws.filter((w) => !particles.has(w.toLowerCase()))
  const proper = distinctive.filter((w) => /^\p{Lu}/u.test(w) && !Object.values(WORDS).some((set) => set.has(w.toLowerCase())))
  // Un título en mayúsculas («RESPONSABILIDAD CIVIL CRUZADA», «VIGENCIA») no es un nombre: la mitad o más de sus palabras tiene
  // terminaciones de sustantivo o adjetivo del español, cosa rara en apellidos o marcas.
  const titleLike = target !== 'es' && distinctive.filter((w) => SPANISH_ENDING.test(w)).length * 2 >= distinctive.length
  if (!titleLike && ws.length <= 8 && distinctive.length >= 2 && proper.length === distinctive.length) return true
  if (source && score(text, source) > 0) return false
  if (!titleLike && ws.length <= 8 && ws.every((w) => /^\p{Lu}/u.test(w))) return true
  // Códigos (al menos una cifra), sin una frase de prosa entre ellos.
  if (!titleLike && /^[\p{Lu}\d_.:/ -]+$/u.test(text) && /\d/.test(text) && ws.length <= 3) return true
  return text.length <= 20 && ws.length <= 2 && !source && !titleLike
}

function numericValues(text: string): string[] {
  return (text.match(/[+-]?\d+(?:[.,]\d+)*(?:[ \u00a0\u202f]\d{3})*/g) ?? [])
    .map((raw) => {
      let n = raw.replace(/[ \u00a0\u202f]/g, '')
      // Separadores de miles y decimales: 50.000 = 50,000; 1.000,50 = 1,000.50.
      if (/^[+-]?\d{1,3}(?:[.,]\d{3})+$/.test(n)) n = n.replace(/[.,]/g, '')
      else {
        const last = Math.max(n.lastIndexOf(','), n.lastIndexOf('.'))
        if (last >= 0) n = n.slice(0, last).replace(/[.,]/g, '') + '.' + n.slice(last + 1)
      }
      return n.replace(/^\+/, '')
    })
    .sort()
}
function validTags(text: string): boolean {
  const stack: string[] = []
  for (const tok of text.match(TAG) ?? []) {
    if (tok === '[[') stack.push('[[')
    else if (tok === ']]') {
      if (stack.pop() !== '[[') return false
    } else if (tok.startsWith('</')) {
      if (stack.pop() !== tok.slice(2, -1)) return false
    } else stack.push(tok.slice(1, -1).split('=')[0])
  }
  return stack.length === 0
}

/** `undefined` = aceptable; el motivo concreto se devuelve al modelo al reintentar. No certifica calidad semántica. */
export function translationIssue(original: string, translated: string | undefined, target: TranslateLangCode): string | undefined {
  if (!translated?.trim())
    return invariant(translationPlain(original), sourceLanguage(translationPlain(original), target), target)
      ? undefined
      : 'Missing or empty translation: translate this text.'
  const tags = (s: string): string[] => (s.match(TAG) ?? []).sort()
  if (!validTags(translated) || JSON.stringify(tags(original)) !== JSON.stringify(tags(translated)))
    return `Formatting tags changed or missing: preserve ${tags(original).join(' ') || 'the original text without extra tags'}.`
  if (JSON.stringify(original.match(MARK) ?? []) !== JSON.stringify(translated.match(MARK) ?? []))
    return `Numbered placeholders changed or missing: preserve ${(original.match(MARK) ?? []).join(' ')} in order.`
  const structure = (s: string): string[] => s.match(/⟦\d+⟧|<\/?g\d+>/g) ?? []
  if (JSON.stringify(structure(original)) !== JSON.stringify(structure(translated)))
    return 'Numbered formatting groups or placeholders moved: preserve their original order.'
  const src = translationPlain(original)
  const dst = translationPlain(translated)
  if (!dst) return 'Empty translated text.'
  if (JSON.stringify(numericValues(src)) !== JSON.stringify(numericValues(dst)))
    return `Numbers changed: preserve the original figures ${src.match(/[+-]?\d[\d.,]*/g)?.join(', ') ?? ''}.`
  const lang = sourceLanguage(src, target)
  if (src.toLowerCase() === dst.toLowerCase()) {
    if (invariant(src, lang, target)) return undefined
    // Ya está en el idioma de destino: sin señales del origen y con palabras propias solo del destino.
    const own = words(src).filter(
      (w) => WORDS[target].has(w) && !(Object.keys(WORDS) as TranslateLangCode[]).some((l) => l !== target && WORDS[l].has(w))
    )
    if (!lang && own.length >= 1) return undefined
    // Razón social en mayúsculas, con sufijo de sociedad y a lo más una partícula del origen («COMERCIAL BRETTI Y CÍA. LTDA.»).
    const ws = src.match(/\p{L}+/gu) ?? []
    if (
      /\b(?:LTDA|SPA|S\.?A|CÍA|CIA|INC|LLC|LTD|S\.?R\.?L|GMBH|E\.?I\.?R\.?L)\b\.?/u.test(src) &&
      ws.every((w) => /^\p{Lu}+$/u.test(w)) &&
      (!lang || score(src, lang, target) <= 1)
    )
      return undefined
    return 'This text came back untranslated: translate all its words.'
  }
  if (lang && score(dst, lang, target) >= 2 && score(dst, lang, target) > score(dst, target, lang))
    return `This text is still in the source language (${lang}); translate it into ${target}.`
  if (src.length > 40 && (dst.length < src.length * 0.3 || dst.length > src.length * 3))
    return 'Suspicious length: the translation is below 30% or above 300% of the original; translate the complete text without additions.'
  return undefined
}
