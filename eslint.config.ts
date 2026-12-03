import { defineConfig } from 'eslint/config'
import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'
import eslintPluginPrettier from 'eslint-plugin-prettier/recommended'

export default defineConfig(
  eslint.configs.recommended,
  tseslint.configs.recommended,
  eslintPluginPrettier,
  {
    rules: {
      // The code is not strict TypeScript yet; turned on once it is.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
      ]
    }
  },
  {
    files: ['src/**/*.test.ts'],
    rules: {
      // chai assertions such as `expect(x).to.be.true` are property reads.
      '@typescript-eslint/no-unused-expressions': 'off'
    }
  },
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**']
  }
)
