import { defineConfig, devices } from "@playwright/test";
import { E2E_ORIGIN, LLM_STUB_PORT, SINK_HTTP_PORT, e2eEnv } from "./tests/e2e/support/env";

const env = e2eEnv();

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/support/global-setup.ts",
  use: { baseURL: E2E_ORIGIN, trace: "off", locale: "ja-JP", timezoneId: "Asia/Tokyo" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /mobile\.spec\.ts/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: [
    { command: "node --import tsx tests/e2e/support/mail-sink.ts", url: `http://127.0.0.1:${SINK_HTTP_PORT}/health`, reuseExistingServer: false, timeout: 30_000 },
    { command: "node --import tsx tests/e2e/support/llm-stub.ts", url: `http://127.0.0.1:${LLM_STUB_PORT}/health`, reuseExistingServer: false, timeout: 30_000 },
    { command: "node --import tsx tests/e2e/support/start-app.ts", url: `${E2E_ORIGIN}/api/health`, reuseExistingServer: false, timeout: 60_000, env: { ...env }, stdout: "pipe", stderr: "pipe" },
  ],
});
