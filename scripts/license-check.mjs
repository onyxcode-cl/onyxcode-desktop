// Coherencia entre `LICENSE` y `THIRD_PARTY_NOTICES.md` (lo usa verify-release.mjs). No decide ninguna licencia: solo detecta contradicciones.
/** Nombre SPDX de la licencia de un `LICENSE`, o null si no se reconoce. */
export function detectLicense(text) {
  if (/^\s*MIT License\b/i.test(text) && /Permission is hereby granted, free of charge/i.test(text)) return 'MIT'
  if (/Apache License\s*\n?\s*Version 2\.0/i.test(text)) return 'Apache-2.0'
  return null
}

/** Devuelve la lista de contradicciones (vacía si todo cuadra). */
export function checkLicenseCoherence(license, notices) {
  const errors = []
  if (/LICENCIA PENDIENTE/i.test(license)) errors.push('LICENSE contiene «LICENCIA PENDIENTE»')
  if (/LICENCIA PROPIA DE LAZUNOX:\s*\**\s*PENDIENTE/i.test(notices))
    errors.push('THIRD_PARTY_NOTICES.md dice que la licencia propia está PENDIENTE pero existe LICENSE: alinea el texto')
  const kind = detectLicense(license)
  if (!kind) errors.push('No se reconoce la licencia de LICENSE (se esperaba MIT o Apache-2.0): revísala')
  const line = /^\*\*Licencia de Lazunox:?\s*([^*\n]*)\.?\*\*[^\n]*$/m.exec(notices)
  if (!line) errors.push('THIRD_PARTY_NOTICES.md no declara la licencia de Lazunox (línea «**Licencia de Lazunox: …**»)')
  else if (kind && line[1].trim().replace(/\.$/, '') !== kind)
    errors.push(`THIRD_PARTY_NOTICES.md declara «${line[1].trim().replace(/\.$/, '')}» pero LICENSE es ${kind}`)
  else if (!/`LICENSE`/.test(line[0])) errors.push('La declaración de licencia de THIRD_PARTY_NOTICES.md debe remitir al fichero `LICENSE`')
  return errors
}

/** Detecta avisos heredados que contradicen la procedencia de los archivos del motor. */
export function checkMotorNotice(notices, pin) {
  const errors = []
  const urls = Object.values(pin?.assets ?? {}).map((asset) => asset?.url)
  const root = 'https://github.com/onyxcode-cl/lazunox-motor/releases/download/'
  const ours = urls.filter((url) => typeof url === 'string' && url.startsWith(root))
  if (!ours.length) return errors
  const tags = new Set(ours.map((url) => url.slice(root.length).split('/')[0]))
  const relevant = notices
    .split(/^## /m)
    .filter((part) => /OpenCode|Lazunox Motor/i.test(part))
    .join(' ')
  const text = relevant
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
  if (!/versión modificada de OpenCode|copia modificada de OpenCode/i.test(text) || !text.includes('github.com/onyxcode-cl/lazunox-motor'))
    errors.push('THIRD_PARTY_NOTICES.md debe identificar el motor modificado y su repositorio')
  const versions = Array.from(text.matchAll(/(?:\bOpenCode\s+|anomalyco\/opencode\/releases\/tag\/v)(\d+\.\d+\.\d+)\b/gi), (m) => m[1])
  if (pin.version && versions.some((version) => version !== pin.version))
    errors.push('La versión base del motor en THIRD_PARTY_NOTICES.md no coincide con pin.json')
  if (/(?:^|[.!?] )El (?:binario|ejecutable)[^.!?]{0,100} es el publicado oficialmente por OpenCode,? sin modificar/i.test(text))
    errors.push('THIRD_PARTY_NOTICES.md presenta el motor de Lazunox como el binario original sin modificar')
  for (const tag of new Set(text.match(/\bv\d+\.\d+\.\d+-lazunox\.\d+\b/g) ?? [])) {
    if (!tags.has(tag)) errors.push('THIRD_PARTY_NOTICES.md cita una versión del motor que no coincide con pin.json (' + tag + ')')
  }
  return errors
}
