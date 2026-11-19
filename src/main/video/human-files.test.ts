import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { humanFileText } from './human-files'
import { posixOnly } from '../../test/platform'
it('lee solo texto de archivos enumerados por la persona, sin barrer archivos de la composición', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lzx-video-human-'))
  try {
    await writeFile(join(root, 'horarios.txt'), 'Lunes a viernes, 8 a 20 h')
    await writeFile(join(root, 'inventado.html'), 'Todos los días')
    const request = 'Promo\n\nArchivos adjuntos (ya copiados en la carpeta de la tarea):\n- horarios.txt\n- ../fuera.txt'
    expect(await humanFileText(root, request)).toBe('Lunes a viernes, 8 a 20 h')
    expect(await humanFileText(root, 'Lee horarios.txt')).toBe('')
    await mkdir(join(root, 'archivos'))
    await writeFile(join(root, 'archivos', 'datos.txt'), 'Todos los días')
    expect(await humanFileText(root, request.replace('horarios.txt', String.raw`archivos\datos.txt`))).toBe('Todos los días')
    if (posixOnly) {
      await symlink(join(root, 'horarios.txt'), join(root, 'enlace.txt'))
      expect(await humanFileText(root, request.replace('horarios.txt', 'enlace.txt'))).toBe('')
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
