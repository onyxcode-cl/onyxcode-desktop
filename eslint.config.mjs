// ESLint 9 flat config. NO bloquea: no forma parte de typecheck/build/hooks (Fase 6, D7).
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

// Solo los puntos de acoplamiento que ya se separaron. El resto de las funciones puede migrar por partes.
const publicEntries = [
  { group: ['**/tasks/impl/bridge', '**/tasks/impl/bridge.ts'], message: 'Usa features/tasks/bridge.' },
  { group: ['**/settings/impl/extras', '**/settings/impl/extras.ts'], message: 'Usa features/settings/preferences o lib/extrasApi.' }
]
const tasks = 'src/renderer/src/features/tasks/impl'
const restrict = (files, ...patterns) => ({
  files,
  rules: { 'no-restricted-imports': ['error', { patterns: [...publicEntries, ...patterns] }] }
})

export default tseslint.config(
  { ignores: ['out/**', 'dist/**', 'pwa/dist/**', 'pwa/dist-site/**', 'node_modules/**', 'resources/**', '**/*.tsbuildinfo', '**/*.d.ts'] },
  ...tseslint.configs.recommended,
  restrict(['src/renderer/**/*.{ts,tsx}', 'pwa/src/**/*.{ts,tsx}']),
  restrict([`${tasks}/store.ts`], {
    group: ['./conn-paths', './working-change', './unified'],
    message: 'Evita el ciclo con el estado. Usa path-map, task-change o unified-state.'
  }),
  restrict([`${tasks}/PermissionCardDesk.tsx`, `${tasks}/permission-model.ts`], {
    group: ['./PermissionPrompt'],
    message: 'La presentación compartida vive en permission-model.'
  }),
  restrict(['src/main/embedded-browser/downloads.ts'], {
    group: ['./surface', './session'],
    message: 'Recibe la información de las pestañas mediante DownloadsDeps en service.ts.'
  }),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'prefer-const': 'warn', // estilo, no un fallo real
      // Ruidosas en el código existente: aviso, no error (se revisan en la Fase 7).
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }]
    }
  }
)
