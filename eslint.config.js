'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    // src/public/vendor holds third-party libraries served as-is (ADR-0009).
    ignores: ['node_modules/**', 'coverage/**', 'data/**', 'docs/**', 'demo/**', 'src/public/vendor/**'],
  },
  js.configs.recommended,
  {
    files: ['src/**/*.js', 'test/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
      eqeqeq: ['error', 'always'],
      curly: ['error', 'multi-line'],
      'no-var': 'error',
      'prefer-const': 'error',
      strict: ['error', 'global'],
      complexity: ['warn', 10],
      'max-depth': ['warn', 3],
    },
  },
  {
    files: ['src/public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
];
