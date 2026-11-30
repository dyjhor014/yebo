/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/lib', '<rootDir>/components'],
  transform: { '^.+\\.[tj]s$': ['@swc/jest'] },
  // `qr` se publica solo como módulos ES: Jest lo transforma como el código propio.
  transformIgnorePatterns: ['/node_modules/(?!(\\.pnpm/qr@|qr/))'],
};
