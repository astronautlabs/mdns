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
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
      ]
    }
  },
  {
    files: ['src/**/*.test.ts', 'src/test-mocks.ts'],
    rules: {
      // chai assertions such as `expect(x).to.be.true` are property reads.
      '@typescript-eslint/no-unused-expressions': 'off',
      // tests feed invalid input on purpose and reach into sinon stubs
      '@typescript-eslint/no-explicit-any': 'off'
    }
  },
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**']
  }
)
