/**
 * La misma ruta escrita de otra forma, sin enlaces: nombre corto 8.3 en Windows (si el volumen los genera) u otra caja en discos que no la
 * distinguen (NTFS, APFS). `null` donde no existe otra forma (Linux). Reproduce en cualquier equipo el `%TEMP%` corto de Windows.
 */
import { execFileSync } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** `short: false`: solo otra caja, para tramos relativos, donde los validadores rechazan `~` a propósito. */
export function otherSpelling(path: string, opts: { short?: boolean } = {}): string | null {
  const real = realpathSync.native(path)
  const candidates = [join(dirname(real), basename(real).toUpperCase()), join(dirname(real), basename(real).toLowerCase())]
  if (process.platform === 'win32' && opts.short !== false) {
    try {
      const options = { encoding: 'utf8' as const, windowsVerbatimArguments: true }
      const short = execFileSync('cmd.exe', ['/d', '/c', `for %I in ("${real}") do @echo %~sI`], options).trim()
      candidates.unshift(short)
    } catch {
      // sin nombres cortos: queda la otra caja
    }
  }
  const same = statSync(real)
  for (const c of candidates) {
    if (!c || c === real) continue
    try {
      const st = statSync(c)
      if (st.ino === same.ino && st.dev === same.dev) return c
    } catch {
      // el disco distingue mayúsculas
    }
  }
  return null
}
