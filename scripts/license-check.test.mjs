import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkLicenseCoherence, checkMotorNotice, detectLicense } from './license-check.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MIT = 'MIT License\n\nCopyright (c) 2026 x\n\nPermission is hereby granted, free of charge, to any person'
const OK = '**Licencia de Lazunox: MIT.** El código propio se distribuye bajo la licencia del fichero `LICENSE`.'

test('el repositorio real es coherente (LICENSE y THIRD_PARTY_NOTICES.md)', () => {
  const errs = checkLicenseCoherence(
    readFileSync(resolve(root, 'LICENSE'), 'utf8'),
    readFileSync(resolve(root, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  )
  assert.deepEqual(errs, [])
})

test('detecta la licencia y las contradicciones', () => {
  assert.equal(detectLicense(MIT), 'MIT')
  assert.equal(detectLicense('Apache License\n Version 2.0, January 2004'), 'Apache-2.0')
  assert.equal(detectLicense('propia'), null)
  assert.deepEqual(checkLicenseCoherence(MIT, OK), [])
  assert.match(checkLicenseCoherence(MIT, '**LICENCIA PROPIA DE LAZUNOX: PENDIENTE.** x')[0], /PENDIENTE/)
  assert.ok(checkLicenseCoherence(MIT, OK.replace('MIT', 'Apache-2.0')).some((e) => /declara «Apache-2.0» pero LICENSE es MIT/.test(e)))
  assert.ok(checkLicenseCoherence(MIT, 'sin declaración').some((e) => /no declara/.test(e)))
  assert.ok(checkLicenseCoherence(MIT, OK.replace('`LICENSE`', 'el archivo')).some((e) => /remitir/.test(e)))
  assert.ok(checkLicenseCoherence('LICENCIA PENDIENTE', OK).length >= 1)
})

test('el aviso del motor coincide con la procedencia y la versión fijada', () => {
  const pin = JSON.parse(readFileSync(resolve(root, 'resources/opencode-bin/pin.json'), 'utf8'))
  const notices = readFileSync(resolve(root, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  assert.deepEqual(checkMotorNotice(notices, pin), [])
  assert.match(notices, /Lazunox Motor\.app\/Contents\/MacOS\/opencode/)
  assert.match(notices, /resources\/opencode\/opencode\.exe/)
  const local = { assets: { demo: { url: 'https://github.com/onyxcode-cl/lazunox-motor/releases/download/v1.2.3-lazunox.9/demo.zip' } } }
  const aviso = (extra) => 'Versión modificada de OpenCode. https://github.com/onyxcode-cl/lazunox-motor.\n' + extra
  assert.deepEqual(checkMotorNotice(aviso('Motor v1.2.3-lazunox.9'), local), [])
  assert.equal(checkMotorNotice('Motor sin atribución', local).length, 1)
  assert.deepEqual(checkMotorNotice(aviso('No es el binario oficial de OpenCode.'), local), [])
  const next = { ...pin, version: '999.0.0' }
  assert.match(checkMotorNotice(notices, next).join(' '), /versión base/)
  assert.match(checkMotorNotice(aviso('https://github.com/anomalyco/opencode/releases/tag/v1.2.3'), next).join(' '), /versión base/)
  assert.equal(checkMotorNotice(aviso('Motor v1.2.3-lazunox.8'), local).length, 1)
  assert.equal(
    checkMotorNotice(
      aviso('El binario incluido en Lazunox es el publicado oficialmente por OpenCode, **sin\n modificar** por Lazunox.'),
      local
    ).length,
    1
  )
  assert.deepEqual(checkMotorNotice(aviso('ripgrep se incluye **sin modificar**'), local), [])
})
