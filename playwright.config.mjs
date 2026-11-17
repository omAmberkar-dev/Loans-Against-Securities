import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 90000,
  expect: { timeout: 10000 },
  workers: 2,
  reporter: [["list"], ["html", { open: "never", outputFolder: "test-results/browser-report" }], ["json", { outputFile: "test-results/browser-results.json" }]],
  outputDir: "test-results/browser",
  use: {
    baseURL: "http://127.0.0.1:3026",
    reducedMotion: "reduce",
    actionTimeout: 10000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node node_modules/vite/bin/vite.js --port 3026",
    url: "http://127.0.0.1:3026",
    reuseExistingServer: !process.env.CI,
  },
});
