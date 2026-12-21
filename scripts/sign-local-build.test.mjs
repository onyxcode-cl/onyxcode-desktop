import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localBaseline, localIdentity, validateStage } from './sign-local-build.mjs'

test('selecciona la identidad de desarrollo incluso si no figura como raíz de confianza', () => {
  const identity = 'a'.repeat(40)
  const line = '  1) ' + identity + ' "Lazunox Development Local" (CSSMERR_TP_NOT_TRUSTED)'
  assert.equal(localIdentity(line + '\n' + line), identity.toUpperCase())
  assert.equal(localIdentity(line.replace('Development Local', 'Local Signing')), undefined)
  assert.equal(localIdentity(line.replace('Development Local', 'Development Local copia')), undefined)
  assert.throws(() => localIdentity(line + '\n' + line.replace(identity, 'b'.repeat(40))), /más de una/)
})
test('la firma local rechaza instalaciones en uso y rutas fuera de los paquetes del proyecto', () => {
  for (const accepted of ['dist/mac-arm64/Lazunox.app', 'dist-permisos-mac/mac-x64/Lazunox.app', 'dist-test/mac-universal/Lazunox.app'])
    validateStage(accepted)
  for (const wrong of [
    '/Applications/Lazunox.app',
    'dist/../mac-arm64/Lazunox.app',
    '../dist/mac-arm64/Lazunox.app',
    'dist/mac-arm64/Otra.app',
    'dist/mac-arm64/Lazunox.app/Contents'
  ])
    assert.throws(() => validateStage(wrong))
})

const installed = '/Applications/Lazunox.app'
const pkg = { app: '/tmp/dist/mac-arm64/Lazunox.app', identifier: 'identifier "test.app"', identity: 'A'.repeat(40) }
const fake = {
  stat: () => ({}),
  realpath: (path) => path,
  run: () => 'Identifier=test.app\nTeamIdentifier=not set'
}

test('la referencia instalada se valida por certificado y llega al verificador, salvo referencia explícita', () => {
  for (const path of [installed, '/tmp/Anterior.app']) {
    const calls = []
    const options = path === installed ? [] : ['--baseline', path]
    const args = localBaseline(options, pkg, {
      ...fake,
      run: (cmd, args) => {
        calls.push([cmd, ...args])
        return fake.run()
      }
    })
    assert.deepEqual(args, ['--baseline', path])
    assert.deepEqual(calls, [
      ['/usr/bin/codesign', '-dvv', path],
      [
        '/usr/bin/codesign',
        '--verify',
        '--strict',
        '--deep',
        '-R=' + pkg.identifier + ' and certificate leaf = H"' + pkg.identity + '"',
        path
      ]
    ])
  }
})

test('primera instalación sin referencia, sin confundir un error de lectura con ausencia', () => {
  const absent = { ...fake, stat: () => undefined, run: () => assert.fail() }
  assert.deepEqual(localBaseline([], pkg, absent), [])
  assert.throws(() => localBaseline(['--migrate-adhoc'], pkg, absent), /No hay una instalación/)
  assert.throws(
    () =>
      localBaseline([], pkg, {
        ...fake,
        stat: () => {
          throw new Error('EACCES')
        }
      }),
    /EACCES/
  )
  assert.throws(() => localBaseline(['--baseline', pkg.app], pkg, fake), /distinto/)
  for (const opts of [['--baseline'], ['--baseline', ''], ['--baseline', '--migrate-adhoc'], ['--migrate-adhoc', '--baseline', installed]])
    assert.throws(() => localBaseline(opts, pkg, fake), /Uso/)
})

test('solo una app ad hoc válida permite la migración explícita y nunca se ignora otro certificado', () => {
  const migrate = ['--migrate-adhoc']
  const adhoc = { ...fake, run: () => 'Identifier=test.app\nSignature=adhoc\nTeamIdentifier=not set' }
  assert.throws(() => localBaseline([], pkg, adhoc), /--migrate-adhoc/)
  assert.deepEqual(localBaseline(migrate, pkg, adhoc), [])
  assert.throws(() => localBaseline(migrate, pkg, fake), /Solo se permite/)
  const invalid = (fixture) => ({
    ...fixture,
    run: (_, [mode]) => {
      if (mode === '--verify') throw new Error('Firma inválida')
      return fixture.run()
    }
  })
  assert.throws(() => localBaseline(migrate, pkg, invalid(adhoc)), /Firma inválida/)
  assert.throws(() => localBaseline([], pkg, invalid(fake)), /otra identidad/)
})
