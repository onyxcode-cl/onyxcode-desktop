import type { Messages } from '../index'
import type { interfazAjustes as es } from '../es/interfazAjustes'

export const interfazAjustes = {
  'interfazAjustes.resumenDegradado':
    'The model could not summarize this conversation; Lazunox saved an automatic summary with your goal and the latest steps.',
  'toolRecuperado.title': 'This step failed and was fixed on a retry.'
} as const satisfies Messages<typeof es>
