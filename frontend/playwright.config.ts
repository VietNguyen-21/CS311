import { defineConfig } from "@playwright/test";

const real = process.argv.includes("--project=e2e:real") || process.argv.includes("e2e:real");
const mockURL = "http://127.0.0.1:4173";
const realURL = "http://127.0.0.1:4179";
const baseURL = real ? realURL : mockURL;
const mockSpecs = ["discover.spec.ts", "workbench.spec.ts", "v2.spec.ts", "round5-logic.spec.ts", "server-ai.spec.ts", "wave2.spec.ts"];

export default defineConfig({
  testDir: "./tests/e2e",
  workers: 4,
  use: { baseURL: mockURL, browserName: "chromium" },
  projects: [
    { name: "e2e:desktop", testMatch: mockSpecs, use: { viewport: { width: 1440, height: 900 } } },
    { name: "e2e:mobile", testMatch: mockSpecs, use: { viewport: { width: 390, height: 844 } } },
    { name: "e2e:real", testMatch: "real.spec.ts", fullyParallel: true, use: { baseURL: realURL } },
  ],
  webServer: [
    ...(real ? [{
      command: "uv run --offline --no-sync --no-env-file --project .. python tests/e2e/serve_real.py",
      url: "http://127.0.0.1:8000/api/health",
      reuseExistingServer: false,
    }] : []),
    {
      command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${new URL(baseURL).port} --strictPort`,
      env: {
        VERIBRIEF_OFFLINE_TEST: "1",
        VITE_SUPABASE_URL: real ? "" : "https://wave2.invalid",
        VITE_SUPABASE_ANON_KEY: real ? "" : "wave2-public-key-fixture",
      },
      url: baseURL,
      reuseExistingServer: false,
    },
  ],
});
