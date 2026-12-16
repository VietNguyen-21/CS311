import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./tests/e2e",
  use: { baseURL, browserName: "chromium" },
  projects: [
    { name: "e2e:desktop", testMatch: "workbench.spec.ts", use: { viewport: { width: 1440, height: 900 } } },
    { name: "e2e:mobile", testMatch: "workbench.spec.ts", use: { viewport: { width: 390, height: 844 } } },
    { name: "e2e:real", testMatch: "real.spec.ts", use: { viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: "npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort",
    url: baseURL,
    reuseExistingServer: false,
  },
});
