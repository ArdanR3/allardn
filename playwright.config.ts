import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://localhost:3000",
    headless: true,
    channel: process.env.CI ? undefined : process.platform === "win32" ? "msedge" : undefined,
    viewport: { width: 1440, height: 900 },
  },
  webServer: [
    {
      command: "node apps/api/dist/server.js",
      url: "http://127.0.0.1:4000/api/health",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        API_HOST: "127.0.0.1",
        API_PORT: "4000",
        CORS_ORIGIN: "http://localhost:3000",
      },
    },
    {
      command: "node scripts/start-web-standalone.mjs",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        NODE_ENV: "production",
        HOSTNAME: "127.0.0.1",
        PORT: "3000",
        NEXT_PUBLIC_API_URL: "http://localhost:4000",
      },
    },
  ],
});
