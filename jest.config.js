module.exports = {
  testEnvironment: "node",
  testMatch: [
    "<rootDir>/services/**/*.test.js",
    "<rootDir>/shared/**/*.test.js",
    "<rootDir>/test/**/*.test.js",
  ],
  collectCoverageFrom: [
    "<rootDir>/services/**/src/**/*.js",
    "<rootDir>/shared/*.js",
  ],
  coverageDirectory: "coverage",
  coverageReporters: ["lcov", "text"],
};
