/** Las áreas del diccionario inglés se piden solo al elegir ese idioma. */
import { registerMessages, type Msg } from '@shared/i18n'

const areas = import.meta.glob<Record<string, Record<string, Msg>>>('../../shared/i18n/en/!(index).ts')
let installing: Promise<void> | undefined

export function installEnglish(): Promise<void> {
  installing ??= Promise.all(Object.values(areas).map((load) => load())).then(
    (modules) => {
      for (const area of modules) for (const messages of Object.values(area)) registerMessages('en', messages)
    },
    (err: unknown) => {
      installing = undefined
      throw err
    }
  )
  return installing
}
