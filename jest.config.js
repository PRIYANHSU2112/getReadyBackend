/** @type {import('jest').Config} */
export default {
  testEnvironment: 'node',
  transform: {},
  roots: ['<rootDir>/tests'],
  setupFiles: ['<rootDir>/tests/env.js'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
  moduleNameMapper: {
    // cart-service ships its own copy of this Express patch; two copies both redefine Layer#handle and crash.
    '^express-async-errors$': '<rootDir>/node_modules/express-async-errors',
    '^@getready/storage$': '<rootDir>/packages/storage/src/index.js',
    '^@getready/(.*)$': '<rootDir>/packages/$1',
  },
  testMatch: ['**/*.test.js'],
  collectCoverageFrom: [
    'services/**/*.js',
    'packages/**/*.js',
    '!**/node_modules/**',
    '!**/coverage/**',
  ],
  coverageDirectory: 'coverage',
  verbose: true,
  forceExit: true,
  detectOpenHandles: true,
  testTimeout: 120000,
};
