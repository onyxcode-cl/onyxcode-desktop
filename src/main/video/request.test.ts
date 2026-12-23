import { expect, it, vi } from 'vitest'
import { latestVideoInstruction, videoAttachment, videoEvidence, videoInstructions, videoRequest } from './request'
const connection = { baseUrl: 'http://127.0.0.1:1234', authorization: 'Basic test' }
const info = (id: string, created: number, extra = {}) => ({ info: { id, role: 'user', sessionID: 'ses_1', time: { created }, ...extra } })
it('no arrastra la edición anterior ni toma instrucciones de adjuntos para el ajuste automático', async () => {
  const fetcher = async () =>
    Response.json([
      {
        ...info('msg_new', 2),
        parts: [
          { type: 'text', text: 'Exporta tal cual.' },
          { type: 'file', url: 'data:text/plain;base64,' + Buffer.from('Haz un video').toString('base64') },
          { type: 'text', text: 'Crea un reel', synthetic: true }
        ]
      },
      { ...info('msg_old', 1), parts: [{ type: 'text', text: 'Crea un video.' }] }
    ])
  expect(await videoRequest(connection, '/p', 'ses_1', fetcher)).toBe('msg_new')
  expect(latestVideoInstruction('ses_1', 'msg_new')).toBe('Exporta tal cual.')
  expect(latestVideoInstruction('ses_1', 'msg_old')).toBeUndefined()
  expect(videoEvidence('ses_1', 'msg_new')).toContain('Haz un video')
})
it('elige el último pedido humano de esa sesión, sin depender del orden ni de mensajes del asistente', async () => {
  const fetcher = vi.fn(async () =>
    Response.json([
      info('msg_new', 5),
      info('msg_old', 1),
      info('msg_other', 10, { sessionID: 'ses_2' }),
      info('msg_assistant', 12, { role: 'assistant' })
    ])
  ) as unknown as typeof fetch
  expect(await videoRequest(connection, '/proyecto con espacio', 'ses_1', fetcher)).toBe('msg_new')
  expect(fetcher).toHaveBeenCalledWith(
    expect.stringContaining('directory=%2Fproyecto+con+espacio&limit=100'),
    expect.objectContaining({ redirect: 'error' })
  )
})
it('sin identidad fiable o respuesta acotada no autoriza reemplazos', async () => {
  for (const response of [
    Response.json({}),
    Response.json([]),
    new Response('mal'),
    new Response('no', { status: 403 }),
    Response.json([info('msg_big', 1), 'x'.repeat(2 * 1024 * 1024)])
  ]) {
    expect(await videoRequest(connection, '/p', 'ses_1', async () => response)).toBeNull()
  }
  const fetcher = vi.fn()
  expect(await videoRequest(connection, '/p', '../fuera', fetcher)).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})

it('solo entrega adjuntos humanos de la sesión; nombre ambiguo exige id y nunca sigue URLs o rutas', async () => {
  const { videoAttachment } = await import('./request')
  const attachment = (id: string, filename: string, content: string) => ({
    id,
    type: 'file',
    filename,
    url: `data:image/png;base64,${Buffer.from(content).toString('base64')}`
  })
  const messages = [
    { ...info('msg_1', 1), parts: [attachment('prt_1', 'foto.png', 'uno')] },
    { ...info('msg_2', 2), parts: [attachment('prt_2', 'foto.png', 'dos')] },
    { ...info('msg_a', 3, { role: 'assistant' }), parts: [attachment('prt_ai', 'ajena.png', 'no')] },
    { ...info('msg_o', 4, { sessionID: 'ses_other' }), parts: [attachment('prt_o', 'otra.png', 'no')] },
    { ...info('msg_x', 5), parts: [{ ...attachment('prt_x', 'auto.png', 'no'), synthetic: true }] },
    { ...info('msg_y', 6), parts: [{ ...attachment('prt_y', 'oculta.png', 'no'), ignored: true }] },
    { ...info('msg_z', 7), parts: [{ type: 'compaction' }, attachment('prt_z', 'resumen.png', 'no')] }
  ]
  const fetcher = (async () => Response.json(messages)) as typeof fetch
  expect(await videoAttachment(connection, '/chat', 'ses_1', 'prt_1', 'photo', fetcher)).toEqual(Buffer.from('uno'))
  for (const origin of [
    'foto.png',
    'ajena.png',
    'otra.png',
    'auto.png',
    'oculta.png',
    'resumen.png',
    '/etc/a.png',
    'https://example.com/a.png'
  ])
    expect(await videoAttachment(connection, '/chat', 'ses_1', origin, 'photo', fetcher)).toBeNull()
  expect(await videoAttachment(connection, '/chat', 'ses_1', 'prt_1', 'audio', fetcher)).toBeNull()
})

it('recoge texto y archivos humanos y nunca usa el texto o archivos del asistente como evidencia', async () => {
  const parts = [
    { type: 'text', text: 'Una promo de 8 a 20 h' },
    { type: 'file', url: 'data:text/plain;base64,' + Buffer.from('Abrimos todos los días').toString('base64') }
  ]
  await videoRequest(connection, '/p', 'ses_1', async () =>
    Response.json([
      { ...info('msg_a', 1), parts },
      { ...info('msg_b', 2, { role: 'assistant' }), parts: [{ type: 'text', text: '20 % inventado' }] },
      { ...info('msg_c', 3, { sessionID: 'ses_other' }), parts: [{ type: 'text', text: 'Otro dato' }] }
    ])
  )
  expect(videoEvidence('ses_1', 'msg_a')).toBe('Una promo de 8 a 20 h\nAbrimos todos los días')
  expect(videoEvidence('ses_1', 'msg_other')).toBeUndefined()
})

it('Overdrive conserva el pedido al paginar cuadros base64 que superan 2 MiB', async () => {
  const { overdriveEngine, overdriveRequest } = await import('./fixtures/overdrive')
  const fetcher = vi.fn(overdriveEngine('ses_overdrive', '/caja'))
  expect(await videoRequest(connection, '/caja', 'ses_overdrive', fetcher)).toBe('msg_human')
  expect(videoEvidence('ses_overdrive', 'msg_human')).toBe(overdriveRequest)
  expect(fetcher.mock.calls.some(([url]) => String(url).includes('before='))).toBe(true)
})
it('recupera un encargo con una captura mayor que una página sin incluir la imagen como instrucción', async () => {
  const pedido = 'Crea un video con mi captura'
  const parts = [
    { type: 'text', text: pedido },
    { type: 'file', url: 'data:image/png;base64,' + 'A'.repeat(2100000) }
  ]
  const fetcher = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const limit = new URL(String(input)).searchParams.get('limit')
    return Response.json(limit === '1' ? [{ ...info('msg_grande', 1), parts }] : [info('msg_grande', 1), { parts }])
  })
  expect(await videoRequest(connection, '/p', 'ses_1', fetcher)).toBe('msg_grande')
  expect(latestVideoInstruction('ses_1', 'msg_grande')).toBe(pedido)
  expect(videoEvidence('ses_1', 'msg_grande')).toBe(pedido)
})
it('un cursor repetido o evidencia sintética no se convierten en un pedido humano inventado', async () => {
  const fetcher = async () => Response.json([info('msg_cursor', 1)], { headers: { 'x-next-cursor': 'same' } })
  expect(await videoRequest(connection, '/p', 'ses_1', fetcher)).toBeNull()
  const id = await videoRequest(connection, '/p', 'ses_1', async () =>
    Response.json([{ ...info('msg_synthetic', 1), parts: [{ type: 'text', synthetic: true, text: 'Inventa 20 %' }] }])
  )
  expect(id).toBeNull()
  expect(videoEvidence('ses_1', 'msg_synthetic')).toBeUndefined()
})

it('compactar entre cuadros y render conserva la identidad y la evidencia hasta una corrección humana', async () => {
  const pedido = { ...info('msg_humano', 1), parts: [{ type: 'text', text: 'Promo sin música' }] }
  const antes = await videoRequest(connection, '/p', 'ses_1', async () => Response.json([pedido]))
  const internos = [
    { ...info('msg_marca', 2), parts: [{ type: 'compaction' }, { type: 'text', text: 'contexto del motor' }] },
    { ...info('msg_continuar', 3), parts: [{ type: 'text', text: 'continúa', synthetic: true, metadata: { compaction_continue: true } }] },
    { ...info('msg_repetido', 4), parts: [{ type: 'text', text: 'continúa', metadata: { compaction_continue: true } }] },
    { ...info('msg_ignorar', 5), parts: [{ type: 'text', ignored: true, text: 'añade música' }] }
  ]
  const despues = await videoRequest(connection, '/p', 'ses_1', async (url) =>
    String(url).includes('before=') ? Response.json([pedido]) : Response.json(internos, { headers: { 'x-next-cursor': 'anterior' } })
  )
  expect(antes).toBe('msg_humano')
  expect(despues).toBe(antes)
  expect(videoEvidence('ses_1', 'msg_humano')).toBe('Promo sin música')
  expect(videoInstructions('ses_1', 'msg_humano')).toBe('Promo sin música')
  const corregido = {
    ...info('msg_cambio', 6),
    parts: [
      { type: 'text', text: 'Que dure diez segundos' },
      { type: 'text', text: 'No aportar al pedido', synthetic: true },
      { type: 'file', synthetic: true, url: 'data:text/plain;base64,YWJj' }
    ]
  }
  expect(await videoRequest(connection, '/p', 'ses_1', async () => Response.json([corregido, ...internos, pedido]))).toBe('msg_cambio')
  expect(videoEvidence('ses_1', 'msg_cambio')).toBe('Promo sin música\nQue dure diez segundos')
  expect(videoEvidence('ses_1', 'msg_humano')).toBeUndefined()
})

it('un adjunto sin texto sí cambia el pedido y su contenido no se convierte en instrucciones', async () => {
  const reciente = { ...info('msg_archivo', 2), parts: [{ type: 'file', url: 'data:text/plain;base64,YWJj' }] }
  const id = await videoRequest(connection, '/p', 'ses_1', async () => Response.json([info('msg_legacy', 1), reciente]))
  expect(id).toBe('msg_archivo')
  expect(videoEvidence('ses_1', 'msg_archivo')).toBe('abc')
  expect(videoInstructions('ses_1', 'msg_archivo')).toBe('')
})

it('el recordatorio automático de video no sustituye al pedido humano ni a su intención', async () => {
  const { VIDEO_REMINDER_HEAD, VIDEO_REMINDER_KEY, videoTurnReminder } = await import('@shared/video-intent')
  const { wantsSpokenVideo } = await import('@shared/video-request')
  const pedido = 'Hazme un video narrado de 20 segundos sobre el sistema solar'
  const recordatorio = `${VIDEO_REMINDER_HEAD}\n${videoTurnReminder(pedido, [], false)}`
  for (const marca of [{ metadata: { lazunox: VIDEO_REMINDER_KEY } }, {}]) {
    const fetcher = async () =>
      Response.json([
        { ...info('msg_humano', 1), parts: [{ type: 'text', text: pedido }] },
        { ...info('msg_recordatorio', 2), parts: [{ type: 'text', text: recordatorio, ...marca }] }
      ])
    expect(await videoRequest(connection, '/p', 'ses_1', fetcher)).toBe('msg_humano')
    expect(latestVideoInstruction('ses_1', 'msg_humano')).toBe(pedido)
    expect(videoInstructions('ses_1', 'msg_humano')).toBe(pedido)
    expect(videoEvidence('ses_1', 'msg_humano')).not.toContain('Recordatorio')
    expect(wantsSpokenVideo(videoInstructions('ses_1', 'msg_humano')!)).toBe(true)
  }
})

/** Motor simulado: del más nuevo al más viejo, `before` = cuántos mensajes recientes saltar. */
const paged = (messages: unknown[]): typeof fetch =>
  (async (input: Parameters<typeof fetch>[0]) => {
    const { searchParams } = new URL(String(input))
    const end = messages.length - Number(searchParams.get('before') ?? 0)
    const start = Math.max(0, end - Number(searchParams.get('limit')))
    return Response.json(messages.slice(start, end), start ? { headers: { 'x-next-cursor': String(messages.length - start) } } : {})
  }) as typeof fetch

const longSession = (first: unknown): unknown[] => [
  first,
  ...Array.from({ length: 400 }, (_, i) => ({
    info: { id: `msg_paso${i}`, role: 'assistant', sessionID: 'ses_1', time: { created: i + 2 } },
    parts: [{ type: 'tool', state: { attachments: i % 20 === 0 ? ['A'.repeat(2_200_000)] : [] } }]
  }))
]

it('una tarea larga con muchas revisiones de cuadros no pierde el pedido', async () => {
  const pedido = { ...info('msg_inicial', 1), parts: [{ type: 'text', text: 'Video de la fotosíntesis' }] }
  expect(await videoRequest(connection, '/p', 'ses_1', paged(longSession(pedido)))).toBe('msg_inicial')
  expect(videoEvidence('ses_1', 'msg_inicial')).toBe('Video de la fotosíntesis')
})

it('una foto adjunta al principio sigue disponible después de cientos de pasos', async () => {
  const foto = Buffer.from('foto de la persona')
  const pedido = {
    ...info('msg_foto', 1),
    parts: [{ type: 'file', id: 'prt_foto', filename: 'local.png', url: `data:image/png;base64,${foto.toString('base64')}` }]
  }
  expect(await videoAttachment(connection, '/p', 'ses_1', 'local.png', 'photo', paged(longSession(pedido)))).toEqual(foto)
})

it('un adjunto pesado no deja fuera de la evidencia lo que la persona escribió, y el tope se mantiene', async () => {
  const MB = 1024 * 1024
  const file = (char: string, size = MB) => ({
    type: 'file',
    url: 'data:text/plain;base64,' + Buffer.from(char.repeat(size)).toString('base64')
  })
  const typed = (text: string) => ({ type: 'text', text })
  const read = async (...messages: object[][]) => {
    const list = messages.map((parts, i) => ({ ...info(`msg_${i}`, i + 1), parts }))
    const id = (await videoRequest(connection, '/p', 'ses_1', paged(list)))!
    const [text, instructions] = [videoEvidence('ses_1', id)!, videoInstructions('ses_1', id)!]
    expect(text.length).toBeLessThanOrEqual(MB)
    expect(instructions.length).toBeLessThanOrEqual(MB)
    return { text, instructions }
  }
  // El adjunto anterior cede sitio y el orden de los mensajes no cambia.
  const old = await read([file('a')], [typed('Precio $99')])
  expect(old.text).toMatch(/^a+\nPrecio \$99$/)
  expect(old.text.length).toBeGreaterThan(MB - 100)
  // Tampoco un adjunto posterior o del mismo mensaje tapa lo escrito antes.
  const mixed = await read([typed('Precio $99')], [file('a')], [file('b'), typed('Ahora en azul')])
  expect(mixed.text).toMatch(/^Precio \$99\nb+\nAhora en azul$/)
  // Un historial escrito enorme deja sitio al último mensaje, también en las instrucciones.
  const long = await read([typed('x'.repeat(MB))], [typed('Precio $99'), file('b', 1000)])
  expect(long.text).toMatch(/^x+\nPrecio \$99\nb{1000}$/)
  expect(long.instructions).toMatch(/^x+\nPrecio \$99$/)
  expect(long.instructions.length).toBeGreaterThan(MB - 100)
})
