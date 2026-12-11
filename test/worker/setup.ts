import { applyD1Migrations, env } from "cloudflare:test";

// Kjøres før hver testfil. applyD1Migrations hopper over migrasjoner som allerede er kjørt.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
