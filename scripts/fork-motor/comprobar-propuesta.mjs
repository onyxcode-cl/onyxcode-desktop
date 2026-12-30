// Solo lectura. La propuesta se comprueba en memoria y no se instala ni se registra como aprobación.
import { readFileSync } from 'node:fs'
import { pinProblems } from '../verificar-pin-motor.mjs'
import { verifyMotor } from './verificar-motor.mjs'

const [dir, tag, commit, releaseSha256] = process.argv.slice(2)
try {
  if (!/^[0-9a-f]{64}$/.test(releaseSha256 ?? '') || !/^[0-9a-f]{40}$/.test(commit ?? '')) throw Error('Falta la referencia de origen.')
  const app = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  const pin = await verifyMotor({ tag, dir, sha256: releaseSha256 })
  const problems = pinProblems({
    appVersion: app.version,
    pin,
    aprobado: { commit, tag, releaseSha256 },
    releaseSha: releaseSha256,
    distribucion: true
  })
  if (problems.length) throw Error(problems.join('\n'))
  console.log('Propuesta compatible con el escritorio. No acredita aprobación ni publicación.')
} catch (error) {
  console.error('[comprobar-propuesta] ' + error.message)
  process.exitCode = 1
}
