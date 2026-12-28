import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { enlaceDeArchivo } from '../../test/platform'
import { isInsideReal, isSensitiveEither, isSensitivePath, realDirs, realpathLoose } from './path-guard'

describe('isSensitivePath', () => {
  it.each([
    '/p/.env',
    '/p/.env.local',
    '/p/.env.production',
    '/p/app/.ENV',
    '/p/server.pem',
    '/p/certs/private.key',
    '/p/store.p12',
    '/p/store.pfx',
    '/p/a.keystore',
    '/p/vault.kdbx',
    '/p/id_rsa',
    '/p/id_ed25519',
    '/p/.ssh/config',
    '/home/u/.ssh/known_hosts',
    '/home/u/.aws/credentials',
    '/home/u/.gnupg/pubring.kbx',
    '/home/u/.kube/config',
    '/home/u/.docker/config.json',
    '/p/.git/config',
    '/p/.git/hooks/pre-commit',
    '/p/.git/credentials',
    '/p/.npmrc',
    '/p/.netrc',
    '/p/.git-credentials',
    '/p/credentials.json',
    '/p/service-account-prod.json',
    '/home/u/.config/gcloud/credentials.db',
    '/home/u/.local/share/opencode/auth.json',
    '/home/u/Library/Keychains/login.keychain-db',
    '/p/terraform.tfstate',
    '/p/.envrc',
    '/p/.env-prod',
    '/p/.env_local',
    '/p/.env-example',
    '/p/prod.tfvars',
    '/p/prod.auto.tfvars',
    '/p/prod.tfvars.json',
    '/p/.vault-token',
    '/p/.vault_pass'
  ])('%s es sensible', (p) => expect(isSensitivePath(p)).toBe(true))

  it.each([
    '/p/src/a.ts',
    '/p/README.md',
    '/p/.env.example',
    '/p/.env.sample',
    '/p/id_rsa.pub',
    '/p/.gitignore',
    '/p/.git/HEAD',
    '/p/environment.ts',
    '/p/keys.md',
    '/p/.envrc.example',
    '/p/vars.tfvars.example',
    '/p/vault.md'
  ])('%s no lo es', (p) => expect(isSensitivePath(p)).toBe(false))

  it('rutas con NUL se tratan como sensibles', () => expect(isSensitivePath('/p/a\0b')).toBe(true))
})

describe('realpathLoose / enlaces', () => {
  it('resuelve enlaces, tolera rutas que no existen y rechaza enlaces rotos fuera del camino', () => {
    // `.native`: en Windows el tmp puede venir con nombres 8.3 (RUNNER~1); realpathLoose usa realpath nativo.
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lazunox-pg-')))
    try {
      mkdirSync(join(root, 'in'))
      mkdirSync(join(root, 'out'))
      writeFileSync(join(root, 'out', 'f.txt'), 'x')
      symlinkSync(join(root, 'out'), join(root, 'in', 'link'), 'junction')
      expect(realpathLoose(join(root, 'in', 'link', 'f.txt'))).toBe(join(root, 'out', 'f.txt'))
      expect(realpathLoose(join(root, 'in', 'nuevo', 'a.ts'))).toBe(join(root, 'in', 'nuevo', 'a.ts'))
      expect(isInsideReal(join(root, 'in'), realpathLoose(join(root, 'in', 'link', 'f.txt')) as string)).toBe(false)
      mkdirSync(join(root, 'in', '.ssh'))
      writeFileSync(join(root, 'in', '.ssh', 'notas.txt'), 'x')
      symlinkSync(join(root, 'in', '.ssh'), join(root, 'in', 'apuntes'), 'junction')
      const alias = join(root, 'in', 'apuntes', 'notas.txt')
      const real = realpathLoose(alias)
      expect(real).toBe(join(root, 'in', '.ssh', 'notas.txt'))
      expect(isSensitivePath(alias)).toBe(false)
      expect(isSensitiveEither(alias, real)).toBe(true)
      expect(realpathLoose('')).toBeNull()
      expect(realpathLoose('a\0b')).toBeNull()
      expect(realDirs([join(root, 'in'), join(root, 'no-existe-nunca', 'x'), 'relativa'])).toEqual([join(root, 'in')])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resuelve el destino sensible de un enlace simbólico de archivo', ({ skip }) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'lazunox-pg-')))
    try {
      const destino = join(root, '.env')
      const enlace = join(root, 'notas.txt')
      writeFileSync(destino, 'x')
      enlaceDeArchivo(() => symlinkSync(destino, enlace, 'file'), skip)
      const real = realpathLoose(enlace)
      expect(real).toBe(destino)
      expect(isSensitiveEither(enlace, real)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
