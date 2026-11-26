module.exports = {
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/**/*.test.js"],
  setupFiles: ["<rootDir>/tests/setupEnv.cjs"],
  transform: {},
  maxWorkers: 1,
  testTimeout: 30000,
  verbose: true,
};
