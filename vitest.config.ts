import path from "node:path";
import { defineConfig } from "vitest/config";

const alias = {
  "@config": path.resolve(__dirname, "config"),
  "@": path.resolve(__dirname, "src"),
};

export default defineConfig({
  resolve: { alias },
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/generated/**", "src/**/*.tsx", "src/proxy.ts"],
      reporter: ["text-summary", "json-summary"],
    },
    projects: [
      {
        resolve: { alias },
        test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node", setupFiles: ["tests/setup/unit.ts"] },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts", "tests/security/**/*.test.ts", "tests/audit/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/setup/global-integration.ts"],
          setupFiles: ["tests/setup/integration.ts"],
          // 同一 DB / Redis を共有するためファイル単位で直列実行
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
