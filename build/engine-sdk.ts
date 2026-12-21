import type { Plugin } from 'vite'

// El SDK trae un error fijo que identifica a cualquier servidor como el producto de origen.
// Solo se cambia esa cadena del cliente empaquetado. Se mantienen intactos la API y los errores del servidor.
export function engineSdkMessage(): Plugin {
  return {
    name: 'lazunox-engine-sdk-message',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').endsWith('/@opencode-ai/sdk/dist/v2/client.js')) return null
      const original = 'Request is not supported by this version of OpenCode Server (Server responded with text/html)'
      if (!code.includes(original)) return null
      return { code: code.replace(original, 'The engine returned HTML instead of an API response. Check the engine version.'), map: null }
    }
  }
}
