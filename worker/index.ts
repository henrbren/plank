import { Hono, type MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "./env";
import { assertFullScope, readOnlyGuard } from "./lib/access";
import { csrfGuard, requireOrg, requireUser } from "./lib/auth";
import { stripeReady } from "./lib/billing";
import { auth, me } from "./routes/auth";
import { orgs } from "./routes/orgs";
import { portfolio } from "./routes/portfolio";
import { components } from "./routes/components";
import { tasks } from "./routes/tasks";
import { documents, search } from "./routes/documents";
import { documentTags } from "./routes/documentTags";
import { drainQueuedDocuments, isDocumentAiJob, runDocumentAiJob } from "./services/documentAi";
import { artifacts } from "./routes/artifacts";
import { ifc } from "./routes/ifc";
import { agents } from "./routes/agents";
import { conversations } from "./routes/conversations";
import { runDueAgents } from "./agent/scheduler";
import { flushUsageInvoices, notifySpendLimits } from "./lib/usage";
import { admin } from "./routes/admin";
import { stripeWebhook } from "./routes/stripe";
import { boligmappa } from "./routes/boligmappa";
import { laft } from "./routes/laft";
import { keepLaftAlive } from "./lib/laft";
import { handleBoligmappaQueue, releasePaidHolds, resumeStalledDrains, runAutoImports, runBoligmappaWatches } from "./lib/boligmappa";
import { processLegacyQueue } from "./services/legacy";
import { refreshGrantedBuildings } from "./services/sameie";
import { clicks } from "./routes/clicks";
import { showcaseRoutes } from "./routes/showcase";
import { sendTrialDigests } from "./services/digest";
import { runOutreach } from "./services/outreach";
import { purgeClicks } from "./services/clicks";
import { claudeConfigured } from "./lib/anthropic";
import { emailConfigured } from "./lib/email";
import { brandOf } from "./lib/brand";
import { hooks } from "./routes/hooks";
import { syncAccessRequests } from "./services/accessRequests";
import { lockLaftCustomers } from "./services/laftCustomers";
import { help } from "./routes/help";
import { share } from "./routes/share";
import { supplier, supplierAccess } from "./routes/supplier";
import { qr, qrPublic } from "./routes/qr";
import { domains } from "./routes/domains";
import { fillPropertyAddresses, fillStreetNumbers, locateBuildings } from "./lib/resolvar";
import { maintainHelp } from "./services/help";
import { publishSupplierPages } from "./services/suppliers";
import { desk } from "./routes/desk";
import { notePulse, purgeFiles } from "./services/admin";
import { purgeVectors, vectorsEnabled } from "./lib/vectors";
import { backfillDocumentVectors } from "./lib/documents";

const app = new Hono<AppEnv>();

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  console.error(err);
  return c.json({ error: "Noe gikk galt på serveren" }, 500);
});

// Sidene får de samme overskriftene fra public/_headers
app.use("*", async (c, next) => {
  await next();
  // WebSocket-svar (101) kan ikke endres
  if (c.res.status === 101) return;
  try {
    const h = c.res.headers;
    if (!h.has("x-content-type-options")) h.set("X-Content-Type-Options", "nosniff");
    if (!h.has("x-frame-options")) h.set("X-Frame-Options", "SAMEORIGIN");
    if (!h.has("referrer-policy")) h.set("Referrer-Policy", "strict-origin-when-cross-origin");
    if (new URL(c.req.url).protocol === "https:") h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  } catch {
    // Låste overskrifter (f.eks. svar hentet videre uendret) får bare overskriftene de har
  }
});

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/stripe/webhook" || c.req.path.startsWith("/api/hooks/")) return next();
  return csrfGuard(c, next);
});

app.post("/api/stripe/webhook", stripeWebhook);
app.route("/api/hooks", hooks);

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    claude: claudeConfigured(c.env),
    email: emailConfigured(c.env),
    ai: Boolean(c.env.AI),
    semanticSearch: vectorsEnabled(c.env),
    billing: stripeReady(c.env),
    dev: c.env.DEV_MODE === "true",
  }),
);

app.get("/api/brand", (c) => c.json(brandOf(c)));

app.route("/api/auth", auth);
app.route("/api/share", share);
app.route("/api/q", qrPublic);
app.route("/api/me", me);
app.route("/api/supplier", supplier);

const platform = new Hono<AppEnv>();
platform.use("*", requireUser);
platform.route("/", admin);
app.route("/api/admin", platform);

const org = new Hono<AppEnv>();
org.use("*", requireUser, requireOrg, readOnlyGuard);
// Integrasjonene speiler hele porteføljen og er derfor ikke for brukere med begrenset tilgang
const fullScopeOnly: MiddlewareHandler<AppEnv> = async (_c, next) => {
  assertFullScope("Integrasjonen");
  await next();
};
for (const path of ["/boligmappa", "/boligmappa/*", "/laft", "/laft/*"]) org.use(path, fullScopeOnly);
org.route("/", orgs);
org.route("/portfolio", portfolio);
org.route("/components", components);
org.route("/tasks", tasks);
org.route("/desk", desk);
org.route("/documents", documents);
org.route("/document-tags", documentTags);
org.route("/search", search);
org.route("/artifacts", artifacts);
org.route("/ifc", ifc);
org.route("/agents", agents);
org.route("/conversations", conversations);
org.route("/boligmappa", boligmappa);
org.route("/laft", laft);
org.route("/help", help);
org.route("/clicks", clicks);
org.route("/showcase", showcaseRoutes);
org.route("/supplier-access", supplierAccess);
org.route("/qr", qr);
org.route("/domains", domains);
app.route("/api/orgs/:orgId", org);

app.all("/api/*", (c) => c.json({ error: "Ukjent API-endepunkt" }, 404));

const STATIC_ASSET = /\.(?:js|mjs|css|map|woff2?|png|jpe?g|gif|webp|svg|ico)$/i;

// Alt annet serveres av React-appen. En manglende skriptfil skal ikke bli index.html,
// for da prøver nettleseren å kjøre siden som modul etter en deploy.
app.all("*", async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const path = new URL(c.req.url).pathname;
  const html = (res.headers.get("content-type") ?? "").includes("text/html");
  if (STATIC_ASSET.test(path) && (res.status === 404 || html)) {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
  // Svaret fra ASSETS har låste overskrifter, og sikkerhetsoverskriftene legges på etterpå
  return new Response(res.body, res);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        await notePulse(env, "cron").catch((err) => console.error("Cron-puls feilet", err));
        await maintainHelp(env).catch((err) => console.error("Hjelpesenter feilet", err));
        await runDueAgents(env).catch((err) => console.error("Planlagte agenter feilet", err));
        await drainQueuedDocuments(env).catch((err) => console.error("AI-lesing av dokumenter feilet", err));
        await flushUsageInvoices(env);
        await notifySpendLimits(env).catch((err) => console.error("Varsel om AI-grense feilet", err));
        await keepLaftAlive(env).catch((err) => console.error("LAFT-fornyelse feilet", err));
        await syncAccessRequests(env).catch((err) => console.error("Synk av tilgangsforespørsler feilet", err));
        await lockLaftCustomers(env).catch((err) => console.error("Stenging av LAFT-kunder feilet", err));
        await runAutoImports(env, ctx).catch((err) => console.error("Automatisk Boligmappa-henting feilet", err));
        await processLegacyQueue(env, ctx).catch((err) => console.error("Flytting fra Næringsmappa feilet", err));
        await refreshGrantedBuildings(env).catch((err) => console.error("Sjekk av tilgangslistene i boligmappa-ms feilet", err));
        await runBoligmappaWatches(env, ctx).catch((err) => console.error("Sjekk etter nye Boligmappa-dokumenter feilet", err));
        await releasePaidHolds(env).catch((err) => console.error("Dokumenter som ventet på abonnement, feilet", err));
        await resumeStalledDrains(env).catch((err) => console.error("Gjenoppta dokumentlesing feilet", err));
        await fillStreetNumbers(env).catch((err) => console.error("Husnummer fra bygningsnummer feilet", err));
        await locateBuildings(env)
          .then((r) => (r.looked > 0 ? fillPropertyAddresses(env) : 0))
          .catch((err) => console.error("Koordinater fra bygningsnummer feilet", err));
        await publishSupplierPages(env).catch((err) => console.error("Leverandørside feilet", err));
        await sendTrialDigests(env).catch((err) => console.error("Ukesbrev feilet", err));
        await runOutreach(env).catch((err) => console.error("Salgs-e-post feilet", err));
        await purgeFiles(env, 20_000).catch((err) => console.error("Sletting av filer feilet", err));
        await purgeClicks(env).catch((err) => console.error("Sletting av gamle klikk feilet", err));
        await purgeVectors(env).catch((err) => console.error("Sletting av vektorer feilet", err));
      })(),
    );
    // Egen tråd, så indekseringen ikke venter på alt det andre. Etterslepet etter første deploy er stort.
    ctx.waitUntil(backfillDocumentVectors(env, 60_000).catch((err) => console.error("Vektorindeksering av dokumenter feilet", err)));
  },
  async queue(batch: MessageBatch, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(notePulse(env, "queue").catch((err) => console.error("Kø-puls feilet", err)));
    // AI-lesing av dokumenter deler kø med Boligmappa
    const rest: Message[] = [];
    for (const msg of batch.messages) {
      if (!isDocumentAiJob(msg.body)) {
        rest.push(msg);
        continue;
      }
      try {
        await runDocumentAiJob(env, msg.body);
        msg.ack();
      } catch (err) {
        console.error("AI-lesing i køen feilet", msg.body.orgId, err);
        msg.retry();
      }
    }
    if (rest.length === batch.messages.length) await handleBoligmappaQueue(batch, env, ctx);
    else if (rest.length) await handleBoligmappaQueue(Object.create(batch, { messages: { value: rest } }) as MessageBatch, env, ctx);
  },
} satisfies ExportedHandler<Env>;
