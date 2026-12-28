// 1.8.9 · P2 (E6–E8): los tres cuadros de escribir (Code, Chat y Tareas) no se pisan con «Enviar» ni se salen de su caja.
// La medida real (getBoundingClientRect + elementFromPoint a 1280/900/820 px, con y sin panel) se hace en la app (scripts/shot-desktop.mjs,
// escenarios p2-*); esta prueba protege las clases que lo garantizan, porque jsdom no calcula el diseño.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string): string => readFileSync(join(__dirname, '../../../', p), 'utf8')
const controls = read('features/code/impl/ComposerControls.tsx')
const bar = read('components/composer/ComposerBar.tsx')
const boxes = {
  Code: read('features/code/impl/Composer.tsx'),
  Chat: read('features/chat/ChatComposer.tsx'),
  Overdrive: read('features/tasks/impl/TasksComposer.tsx')
}
const chatView = read('features/chat/ChatView.tsx')
const scope = read('features/tasks/impl/ScopePicker.tsx')
const approval = read('components/ApprovalModeChip.tsx')
const picker = read('components/ModelPicker.tsx')
const meter = read('components/UsageMeter.tsx')

// F8-B515: los tres modos comparten caja y fila. La medida real está en e2e/specs/compositor-simple.e2e.ts.
describe('compositor simple: una sola fila que no se pisa (E6–E8)', () => {
  it.each(Object.entries(boxes))('%s usa la fila, el «+», enviar y las medidas compartidas', (_mode, src) => {
    expect(src).toContain('<ComposerBar')
    expect(src).toContain('<ComposerPlus')
    expect(src).toContain('<ComposerSend')
    expect(src).toContain('COMPOSER_WIDTH')
    expect(src).toContain('COMPOSER_TEXT')
  })
  it('la fila es contenedor (se adapta a SU ancho, no al de la ventana) y nunca baja de renglón', () => {
    expect(bar).toContain('flex min-w-0 flex-nowrap items-center')
    expect(bar).toContain('desk:@container')
  })
  it('el permiso cede primero a su etiqueta corta y luego al escudo', () => {
    expect(controls).toContain('<ApprovalModeChip')
    expect(approval).toContain('inline desk:@max-[30rem]:sr-only')
    expect(approval).toContain('hidden desk:@max-[30rem]:inline desk:@max-[20rem]:sr-only')
  })
  it('fuera del compositor el permiso conserva su corte y su flecha', () => {
    expect(approval).toContain('inline desk:@max-[34rem]:sr-only')
    expect(approval).toContain('block desk:@max-[34rem]:hidden')
  })
  it('después ceden Planear y el esfuerzo, a la vez, y se quedan en su icono', () => {
    expect(controls.match(/collapseClass="inline desk:@max-\[24rem\]:sr-only"/g)).toHaveLength(2)
    expect(boxes.Overdrive).toContain('collapseClass="inline desk:@max-[24rem]:sr-only"')
    expect(chatView).toContain('collapseClass="inline desk:@max-[24rem]:sr-only"')
  })
  it('solo el nombre del modelo se encoge, con un mínimo legible que baja en la caja angosta', () => {
    expect(bar).toContain('[&>*]:shrink-0')
    expect(bar).toContain('[&>:has([data-model-picker])]:shrink')
    expect(picker).toContain('desk:min-w-[4rem] desk:@max-[24rem]:min-w-7')
    expect(controls).toContain('desk:min-w-0 desk:shrink')
  })
  it('el aviso de poco espacio se queda en su aro antes de que falte sitio', () => {
    expect(meter).toContain('desk:@max-[30rem]:hidden')
    expect(meter).toContain('data-usage-meter')
  })
  it('la carpeta de la cabecera de Overdrive se acorta a su icono', () => {
    expect(scope).toContain('collapseClass="inline desk:@max-[40rem]:sr-only"')
  })
  // Windows, panel lateral fijo (cuadro de ~300 px): el chip del modelo cubría «Enviar» y un clic en «Enviar» abría el menú «Modelo».
  it('«Enviar» va por encima (z-10): aunque algo se desborde, el clic llega a «Enviar» (fallo B de Windows)', () => {
    expect(bar).toContain('no-drag relative z-10 flex size-[30px] shrink-0')
  })
})
