/** Respuesta del motor: mensajes ordenados por página, herramientas con imágenes y cursor opaco. */
export const overdriveRequest = 'un video para anunciar una cafetería nueva en Av. Siempre Viva 742, de 8 a 20, con fotos'
export function overdriveEngine(session: string, directory: string): typeof fetch {
  const messages = [
    {
      info: { id: 'msg_human', role: 'user', sessionID: session, time: { created: 1 } },
      parts: [{ type: 'text', text: overdriveRequest }]
    },
    ...Array.from({ length: 6 }, (_, i) => ({
      info: { id: `msg_tool${i}`, role: 'assistant', sessionID: session, time: { created: i + 2 } },
      parts: [{ type: 'tool', state: { output: 'cuadros', attachments: [{ type: 'image', data: 'A'.repeat(450 * 1024) }] } }]
    }))
  ]
  return async (input) => {
    const url = new URL(String(input))
    if (url.searchParams.get('directory') !== directory) return new Response('', { status: 404 })
    if (url.pathname === '/session/status') return Response.json({ [session]: { type: 'busy' } })
    if (url.pathname !== `/session/${session}/message`) return new Response('', { status: 404 })
    const end = Number(url.searchParams.get('before') ?? messages.length)
    const start = Math.max(0, end - Number(url.searchParams.get('limit')))
    return Response.json(messages.slice(start, end), { headers: start ? { 'x-next-cursor': String(start) } : {} })
  }
}
