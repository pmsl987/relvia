import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'
import vueTsEslintConfig from '@vue/eslint-config-typescript'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'

export default [
  { ignores: ['dist/'] },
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
]
