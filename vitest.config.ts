import { resolve } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const root = (p: string) => resolve(import.meta.dirname, p);

export default defineConfig({
  test: {
    projects: [
      {
        // Workeren kjører i workerd med ekte D1 og R2 (lokalt). Hver testfil får egen lagring.
        plugins: [
          cloudflareTest(async () => ({
            main: "./worker/index.ts",
            wrangler: { configPath: "./wrangler.jsonc" },
            remoteBindings: false,
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: await readD1Migrations(root("./migrations")),
                DEV_MODE: "true",
                ADMIN_EMAILS: "admin@plank.test",
                APP_URL: "http://localhost",
                // Satt, så rutene kommer forbi sjekken av nøkkelen. Adressen svarer ikke, så ingen kall går ut.
                ANTHROPIC_API_KEY: "test",
                ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
                RESEND_API_KEY: "",
                STRIPE_SECRET_KEY: "",
              },
            },
          })),
        ],
        resolve: { alias: { "@shared": root("./shared") } },
        test: {
          name: "worker",
          include: ["test/worker/**/*.test.ts"],
          setupFiles: ["./test/worker/setup.ts"],
        },
      },
      {
        // Statiske sjekker av kildekoden. Kjører i Node.
        test: {
          name: "kode",
          include: ["test/static/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
