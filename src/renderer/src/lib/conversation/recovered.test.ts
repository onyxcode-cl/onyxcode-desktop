import { describe, expect, it } from 'vitest'
import { recoveredToolErrorIds, withoutRecovered } from './recovered'

const tool = (id: string, name: string, status: string, error?: string) => ({ id, type: 'tool', tool: name, state: { status, error } })

describe('pasos de herramienta corregidos', () => {
  it('video_cuadros rechazada por argumentos y luego aceptada: el primer paso cuenta como corregido', () => {
    const parts = [tool('a', 'video_cuadros', 'error', 'Usa de 1 a 12 cambios.'), tool('b', 'video_cuadros', 'completed')]
    expect([...recoveredToolErrorIds(parts)]).toEqual(['a'])
  })
  it('si la última llamada de esa herramienta también falló, nada se da por corregido', () => {
    const parts = [
      tool('a', 'video_cuadros', 'error', 'x'),
      tool('b', 'video_cuadros', 'completed'),
      tool('c', 'video_cuadros', 'error', 'y')
    ]
    expect([...recoveredToolErrorIds(parts)]).toEqual(['a'])
    expect(recoveredToolErrorIds([tool('a', 'video_cuadros', 'error', 'x'), tool('c', 'video_cuadros', 'error', 'y')]).size).toBe(0)
  })
  it('un error sin llamada posterior, o seguido de otra herramienta distinta, sigue siendo un error', () => {
    expect(recoveredToolErrorIds([tool('a', 'video_cuadros', 'error', 'x')]).size).toBe(0)
    expect(recoveredToolErrorIds([tool('a', 'video_cuadros', 'error', 'x'), tool('b', 'video_render', 'completed')]).size).toBe(0)
  })
  it('una llamada posterior todavía en curso no corrige nada', () => {
    expect(recoveredToolErrorIds([tool('a', 'video_cuadros', 'error', 'x'), tool('b', 'video_cuadros', 'running')]).size).toBe(0)
  })
  it('bash y las ediciones nunca se dan por corregidos (pueden haber dejado un efecto)', () => {
    expect(recoveredToolErrorIds([tool('a', 'bash', 'error', 'x'), tool('b', 'bash', 'completed')]).size).toBe(0)
    expect(recoveredToolErrorIds([tool('a', 'edit', 'error', 'x'), tool('b', 'edit', 'completed')]).size).toBe(0)
  })
  it('un permiso rechazado por la persona no es un fallo corregible', () => {
    const rejected = 'The user rejected permission to use this specific tool call.'
    expect(recoveredToolErrorIds([tool('a', 'webfetch', 'error', rejected), tool('b', 'webfetch', 'completed')]).size).toBe(0)
  })
  it('lectura, búsqueda y web sí pueden corregirse; las partes que no son herramientas se ignoran', () => {
    const parts = [
      { id: 't', type: 'text' },
      tool('a', 'read', 'error', 'ENOENT'),
      { id: 'r', type: 'reasoning' },
      tool('b', 'read', 'completed')
    ]
    expect([...recoveredToolErrorIds(parts)]).toEqual(['a'])
  })
  it('withoutRecovered solo quita errores corregidos de «atención» (un permiso pendiente se conserva)', () => {
    const attention = [tool('a', 'video_cuadros', 'error'), tool('p', 'video_cuadros', 'running'), tool('z', 'video_render', 'error')]
    expect(withoutRecovered(attention, new Set(['a', 'p'])).map((x) => x.id)).toEqual(['p', 'z'])
  })
})
