/* eslint-disable */
module.exports = {
  // Spread rather than `preset`: jest concatenates a preset's modulePathIgnorePatterns,
  // and the preset's <rootDir>/dist/ entry would hide this package's sources.
  ...require('../../jest.preset.js'),
  modulePathIgnorePatterns: [],
  displayName: 'zone-js',
  globals: {},
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]sx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx'],
  coverageDirectory: '../../coverage/packages/zone-js',
};
