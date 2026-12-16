import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import config from "../playwright.config.ts";

const url = "http://127.0.0.1:4180";

export default defineConfig({
  ...config,
  testDir: "./e2e",
  use: { ...config.use, baseURL: url },
  projects: config.projects?.filter(({ name }) => name !== "e2e:real").map((project) => ({
    ...project,
    testMatch: "round5-logic.spec.ts",
  })),
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 4180 --strictPort",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    url,
    reuseExistingServer: false,
  },
});
