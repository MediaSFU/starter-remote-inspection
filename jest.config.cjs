module.exports = {
  cache: false,
  cacheDirectory: '<rootDir>/.cache/jest',
  testEnvironment: 'jsdom', testMatch: ['**/src/**/*.test.js'],
  setupFilesAfterEnv: ['@testing-library/jest-dom'],
  transform: { '^.+\\.[jt]sx?$': ['babel-jest', { presets: [['@babel/preset-env', {targets:{node:'current'}}], ['@babel/preset-react',{runtime:'automatic'}], '@babel/preset-typescript'] }] },
  moduleNameMapper: { '\\.(css)$': '<rootDir>/tests/style-mock.cjs' },
};
