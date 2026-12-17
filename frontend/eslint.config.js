import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'
import vueTsEslintConfig from '@vue/eslint-config-typescript'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'

export default [
  { ignores: ['dist/', '.grid-bench/'] },
  ...pluginVue.configs['flat/essential'],
  ...vueTsEslintConfig(),
  skipFormatting,
  {
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    files: ['**/*.vue'],
    rules: {
      // KeepAlive has no per-key eviction: without a :key that changes
      // with the cached set, closed tabs linger in the cache holding
      // their rows and history (see WorkspaceView's cacheKey).
      'vue/no-restricted-syntax': [
        'error',
        {
          selector:
            "VElement[rawName='KeepAlive'] > VStartTag:not(:has(VAttribute[directive=true][key.name.name='bind'][key.argument.name='key']))",
          message:
            'KeepAlive must bind a :key that changes when the cached set changes — a static cache leaks the state of everything the user closed.',
        },
      ],
    },
  },
  {
    // Grid is the engine component's sanctioned single-word name
    // (ARCHITECTURE-FRONTEND.md §1.2); no native <grid> element exists,
    // so the collision this rule guards against cannot occur.
    files: ['src/components/grid/Grid.vue'],
    rules: {
      'vue/multi-word-component-names': 'off',
    },
  },
  {
    // The layering rules (ARCHITECTURE-FRONTEND.md §1.1) as a machine
    // gate: components never import features.
    files: ['src/components/**/*.{ts,vue}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/features', '**/features/**'],
              message: 'components must not import features (ARCHITECTURE-FRONTEND.md §1.1).',
            },
          ],
        },
      ],
    },
  },
  {
    // The grid capability packages must not import each other
    // (ARCHITECTURE-FRONTEND.md §1.2); shared shapes live at grid root.
    files: ['src/components/grid/interaction/**/*.{ts,vue}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/grid/draft/**'],
              message:
                'the capability packages must not import each other; shared shapes live at grid root.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/components/grid/draft/**/*.{ts,vue}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/grid/interaction/**'],
              message:
                'the capability packages must not import each other; shared shapes live at grid root.',
            },
          ],
        },
      ],
    },
  },
]
