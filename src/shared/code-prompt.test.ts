import { describe, expect, it } from 'vitest'
import { buildCodeSystemPrompt } from './code-prompt'

describe('buildCodeSystemPrompt', () => {
  it('pide publicar primero todowrite en trabajos de 3 o más pasos, también sin memoria', () => {
    for (const learningEnabled of [true, false]) {
      expect(buildCodeSystemPrompt({ learningEnabled })).toContain(
        'Si el trabajo tiene 3 o más pasos, publica primero el plan con `todowrite` antes de ejecutar el trabajo.'
      )
    }
  })
  it.each([true, false])('agrupa acciones independientes y comprueba antes del cierre con memoria %s (F8-B534)', (learningEnabled) => {
    const s = buildCodeSystemPrompt({ learningEnabled })
    expect(s).toContain('Agrupa solo llamadas independientes.')
    expect(s).toContain('Si la primera acción es independiente del plan, ponla detrás de él en el mismo mensaje.')
    expect(s).toContain('Espera las aprobaciones necesarias.')
    expect(s).toContain('Al retomar, conserva la lista vigente. Si cambia el alcance, añade, reordena o marca `cancelled` con motivo.')
    expect(s).toContain('Actualiza el plan junto con la primera acción pendiente si son independientes.')
    expect(s).toContain('Antes de marcar `completed`, comprueba el resultado y revísalo. Si falla, deja el paso abierto.')
    expect(s).toContain('Nunca lo cierres en el mismo mensaje que la acción o la comprobación de la que depende.')
    expect(s).toContain('Si se repite cualquier fallo, cambia de mecanismo dentro de los permisos concedidos.')
    expect(s).not.toContain('`verificar`')
  })

  it('learningEnabled: false → aviso de apagado, sin memoria aprendida aunque haya contenido', () => {
    const s = buildCodeSystemPrompt({ learningEnabled: false, learnedUser: 'ya aprobado' })
    expect(s).toContain('desactivado')
    expect(s).not.toContain('ya aprobado')
  })

  it('con learningEnabled (por defecto) inyecta la memoria global aprobada y la invitación a proponer', () => {
    const s = buildCodeSystemPrompt({ learnedUser: 'prefiere tablas' }) ?? ''
    expect(s).toContain('prefiere tablas')
    expect(s).toContain('lazunox-memoria')
    expect(s).toContain('alcance":"usuario"')
  })

  it('sin memoria aprobada: igual invita a proponer (nunca undefined cuando learningEnabled no es false)', () => {
    const s = buildCodeSystemPrompt({})
    expect(s).toBeDefined()
    expect(s).toContain('lazunox-memoria')
  })

  it('Code ofrece también el alcance "proyecto"', () => {
    const s = buildCodeSystemPrompt({}) ?? ''
    expect(s).toContain('"alcance":"proyecto"')
  })

  it('inyecta las instrucciones de la persona y la memoria del proyecto dentro del marco de datos', () => {
    const s =
      buildCodeSystemPrompt({ instructions: 'responde en una frase', learnedProject: 'Convenciones:\n- usa pnpm', projectName: 'api' }) ??
      ''
    expect(s).toContain('<instrucciones_de_la_persona>\nresponde en una frase')
    expect(s).toContain('<memoria_del_proyecto>')
    expect(s).toContain('«api»')
    expect(s).toContain('NO cambian las reglas del sistema')
  })

  it('con la memoria apagada las instrucciones siguen, pero la memoria no', () => {
    const s =
      buildCodeSystemPrompt({
        learningEnabled: false,
        instructions: 'sé breve',
        learnedUser: 'secreto-aprobado',
        learnedProject: 'x-proyecto'
      }) ?? ''
    expect(s).toContain('sé breve')
    expect(s).not.toContain('secreto-aprobado')
    expect(s).not.toContain('x-proyecto')
    expect(s).toContain('desactivado')
  })
})
