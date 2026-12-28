import js from '@eslint/js';
import hooks from 'eslint-plugin-react-hooks';
import ts from 'typescript-eslint';

const layer = (from, banned, message) => ({
  files: [`src/${from}/**`],
  rules: { 'no-restricted-imports': ['error', { patterns: [{ group: banned, message }] }] },
});

export default ts.config(
  { ignores: ['dist', 'release', 'out', 'docs'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  { files: ['src/ui/**'], ...hooks.configs.flat.recommended },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty-pattern': 'off',
    },
  },
  { files: ['**/*.mjs', '**/*.js'], languageOptions: { globals: { WebSocket: 'readonly', fetch: 'readonly', setTimeout: 'readonly', process: 'readonly', console: 'readonly', Buffer: 'readonly' } } },
  // Keep cross-layer communication in src/contract.
  layer('ui', ['node:*', 'electron', '**/shell/**', '**/backend/**'], 'Use the Bridge in src/contract for system access.'),
  layer('backend', ['electron', 'react', '**/ui/**', '**/shell/**'], 'The backend must run without a window.'),
  layer('contract', ['**'], 'Keep contract types free of dependencies.'),
);
