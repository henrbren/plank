# Plank

**AI-arbeidsflate for FDV** – forvaltning, drift og vedlikehold av eiendom. Tenk «Cursor for FDV»: porteføljen til venstre, arbeidsflaten i midten og agentene til høyre. Agentene leser dokumentene dine, holder FDV-registeret oppdatert, registrerer avvik, spør mot BIM-modellen og bygger egne sider (artifacts) med levende data – for hver eiendom, hvert bygg, hver etasje og hvert rom.

Kjører i sin helhet på Cloudflare: Workers, D1, R2, Workers AI, Vectorize, Queues, Browser Rendering og Cron Triggers. Agentene bruker Claude-API-et, e-post sendes med Resend og betaling går via Stripe.

Samme kodebase leveres under flere merker, valgt ut fra vertsnavnet (`shared/brand.ts`):

| Merke | Adresse | Leverandør |
|---|---|---|
| **Plank** | plank.vixon.no | Vixon Systems |
| **Leie** | leie.vixon.no | Vixon Systems |
| **Næringsmappa** | mappa.laft.io | LAFT Software AS (Vixon er underleverandør) |
| **LAFT Sameie & Borettslag** | sameie.laft.io | LAFT Software AS (Vixon er underleverandør) |

---

## Innhold

| Område | Hva er på plass |
|---|---|
| **Portefølje** | Eiendom → bygg → etasje → rom, med gnr./bnr., bygningsnummer, BTA, romnummer og areal. Tre i sidepanelet, kart og bygningsdeler. |
| **Dokumenter** | Utforsker med mapper (tags på tvers av bygg), steder og typer, rutenett/liste, flervalg, dra-og-slipp til mapper og opplasting ved å slippe filer. Opplasting til R2, automatisk tekstuttrekk (Workers AI `toMarkdown` for PDF/Office/bilder, Claude som reserve), **hybridsøk** (ordsøk med SQLite FTS5 + semantisk søk med Vectorize, se under) og AI-lesing (tittel, dokumenttype, NS 3451, sammendrag, leverandør, garanti, service – og sortering i mapper). Dokumenter som ikke er lest, kan leses i bakgrunnen med ett klikk (AI-kø). Deling av dokumenter med eksterne. |
| **FDV-register** | Komponenter med NS 3451, TFM, produsent/modell, garanti, serviceintervall (neste service beregnes), tilstandsgrad (NS 3424) og IFC-GUID. |
| **Oppgaver** | Vedlikehold, avvik, kontroller og dokumentasjonsmangler – opprettet av brukere eller agenter. |
| **Agenter** | Konfigurerbare agenter: instrukser, modell (Claude Sonnet/Opus/Haiku/Fable), innsats, verktøytilganger, avgrensning til eiendom/bygg, tidsplan og e-postrapporter. Seks ferdige maler. Strømmende chat med verktøysteg, tankegang og lenker. |
| **Artifacts (sider)** | Agentene (eller du) lager HTML-sider som kjøres i en sandkasse og henter levende data via `window.plank`. Versjonshistorikk, gjenoppretting, HTML-redigering og «Be agenten rette»-knapp ved feil. |
| **BIM / IFC** | 3D-viewer i nettleseren (web-ifc + three.js), etasjefilter, egenskaper for valgt element, import av etasjer og rom til porteføljen, elementindeks som agentene kan spørre mot, og «Registrer som komponent». |
| **Utleie** | Utleiepult med saker, utleieenheter og leiekontrakter (Leie-merket). |
| **Sameie og borettslag** | Dokumentarkiv tilpasset sameier og borettslag (sameie.laft.io). |
| **Datakilder** | Boligmappa (bygg og dokumenter, kommunekø via Queues) og LAFT (bygg, arbeidsordrer og dokumentarkiv). |
| **Leverandører** | Leverandørregister og egen leverandørportal med avgrenset tilgang. |
| **QR-koder** | QR-merker på eiendommer, bygg, etasjer, rom og komponenter, med utskriftsark. Den som skanner kan se dokumenter (styrt per kode) og melde fra om feil uten å ha konto. |
| **Utsendelser** | E-postkampanjer og tilgangsforespørsler for Næringsmappa (LAFT). |
| **Innlogging og tilgang** | Magic link via Resend og Vipps Login (LAFT-merkene). Organisasjoner med roller, invitasjoner, lese-/redigeringstilgang, tidsbegrenset tilgang og avgrensning til valgte eiendommer og bygg. Egne domener per organisasjon. |
| **Abonnement** | Planer og årspriser via Stripe, AI-bruk per måned og prøveperiode. |
| **Plattformadmin** | Driftsoversikt, kunder, sikkerhet, trakt, klikk og sidevisninger, «logg inn som» (kun lesing). |
| **Juridisk** | Personvernerklæring (`/personvern`), vilkår (`/vilkar`) og databehandleravtale (`/databehandleravtale`) per merke. Leverandør og underleverandører styres fra `shared/legal.ts`. Eiere og administratorer godtar databehandleravtalen elektronisk under Innstillinger (lagres i `dpa_acceptances`). Avtalen kan skrives ut med partene utfylt. Ny `DPA_VERSION` krever ny godkjenning. Risiko- og sårbarhetsanalysen ligger i `docs/ros-analyse.md`. |
| **Annet** | Hjelpesenter, kommandopalett (⌘K), agentpanel (⌘J), aktivitetslogg, lyst/mørkt tema, mobiltilpasset, demodata med IFC-modell. |

## Arkitektur

```
 Nettleser (React + Vite)                     Cloudflare
 ┌──────────────────────────┐   /api/*   ┌──────────────────────────────────────────┐
 │ Portefølje │ Arbeidsflate│ ─────────▶ │ Worker (Hono)                            │
 │   (tre)    │ (sider, IFC)│            │  ├─ auth (magic link) ─────▶ Resend       │
 │            │  Agentpanel │ ◀── SSE ── │  ├─ agent-runtime ─────────▶ Claude API   │
 └──────────────────────────┘            │  ├─ D1  (data + FTS5-søk)                 │
   ▲ sandkasse-iframe (artifacts)        │  ├─ R2  (filer)                           │
   └─ window.plank ⇄ postMessage         │  ├─ Workers AI (toMarkdown, embeddings)   │
                                         │  ├─ Vectorize (semantisk søk)             │
                                         │  ├─ Queues (Boligmappa-import)            │
                                         │  └─ Cron hvert 15. min → agenter, opprydding│
                                         └──────────────────────────────────────────┘
```

- **Én Worker** serverer både API-et og React-appen (statiske filer via `assets`). Alt under `/api/*` går til Workeren.
- **Agent-runtime** (`worker/agent/runtime.ts`) kjører verktøyløkken mot Claude Messages API med strømming, adaptive thinking, effort-styring og prompt caching. Hele meldingshistorikken lagres i Claude-format i D1, slik at samtaler kan fortsettes.
- **Artifacts** vises i en `sandbox="allow-scripts"`-iframe (opaque origin) med streng CSP uten nettverkstilgang. All data går via `postMessage` til appen, som gjør kallene med brukerens tilgang. Endringer (f.eks. opprette oppgave) må bekreftes av brukeren.
- **IFC** parses i nettleseren. Etasjer, rom og en elementindeks sendes til API-et, slik at agentene kan spørre mot modellen uten å parse IFC på serveren.

### Dokumentsøk

Søket (`searchDocuments` i `worker/services/documents.ts`) kombinerer to metoder og fletter resultatene med *Reciprocal Rank Fusion*:

1. **Ordsøk** med SQLite FTS5 på tekstbitene. Godt på presise ord: produktnavn, NS-nummer, romnummer.
2. **Semantisk søk**: hver tekstbit blir en vektor (Workers AI `@cf/baai/bge-m3`, 1024 dimensjoner) i Vectorize-indeksen `plank-docs`. Da finner «fukt i kjelleren» også en rapport som skriver «vanninntrenging».

Slik holdes søket trygt og raskt:

- Hver organisasjon har sitt eget navnerom i Vectorize. I tillegg slås alle semantiske treff opp på nytt i D1 med samme filter som ordsøket (`org_id`, sted, type, mappe og brukerens tilgang). Et treff fra indeksen vises aldri uten at D1 godkjenner det.
- Svarer ikke Workers AI eller Vectorize innen 2,5 sekunder, brukes bare ordsøket.
- Vektorene lages når dokumentet leses inn (`indexDocumentText`). Dokumenter som fantes fra før, eller der indekseringen feilet, tas av cron (`backfillDocumentVectors`).
- Sletting av dokumenter og organisasjoner legger vektorene i køen `vector_purges`, som cron tømmer (`purgeVectors`).
- Uten `VECTORIZE`-binding (f.eks. lokalt) er søket rent ordsøk. `/api/health` viser om semantisk søk er på.

## Kom i gang lokalt

Krever Node 22+.

```bash
npm install
cp .dev.vars.example .dev.vars      # fyll inn ANTHROPIC_API_KEY (valgfritt RESEND_API_KEY)
npm run db:migrate:local
npm run dev                          # app på http://localhost:5173, API på :8787
```

- Uten `RESEND_API_KEY` og med `DEV_MODE=true` vises innloggingslenken direkte på skjermen.
- `npm run dev` kjører Workeren uten Cloudflare-tilkobling (`--local`). Workers AI (PDF/Office-uttrekk) krever `wrangler login` og `npm run dev:api:remote`. Lokalt faller Plank tilbake til Claude for PDF og bilder.
- Vil du teste uten Claude-nøkkel? `npm run mock:claude` og sett `ANTHROPIC_BASE_URL=http://localhost:8788` i `.dev.vars`.
- Etter innlogging: velg **Last inn demodata** på oversikten for to eiendommer med dokumenter, komponenter, oppgaver, en levende side og en IFC-modell.
- Andre merker lokalt: åpne f.eks. `http://mappa.localhost:5173` eller `http://leie.localhost:5173` (vertsnavnet avgjør merket).

## Tester

```bash
npm run build     # Worker-testene trenger dist/client
npm test          # alle tester (Vitest)
npm run test:watch
```

Testene krever Node 22 (som resten av prosjektet). Worker-testene kjører i workerd via `@cloudflare/vitest-plugin`, med en ekte D1-database der alle migrasjonene er kjørt. CI kjører dem på hver push.

| Fil | Hva den sikrer |
|---|---|
| `test/worker/isolation.test.ts` | Ingen kan lese, endre eller slette data i en annen organisasjon. En angriper prøver rundt 60 endepunkter med ID-er fra offerets organisasjon. Testen sjekker statuskode, at svaret ikke lekker data, og at radene er uendret. Den sjekker også at man ikke kan koble egne data til en annen organisasjons bygg eller mapper. |
| `test/worker/auth.test.ts` | Sesjoner (falske, utløpte, blokkerte brukere, utlogging), CSRF-vern, innloggingslenker (hash, engangs, utløp, rate limit), roller, lesetilgang, tidsbegrenset og avgrenset tilgang, plattformadmin og sikkerhetsheadere. |
| `test/worker/perf.test.ts` | Antall databasespørringer per side holder seg likt når datamengden vokser (fanger N+1), og holder seg under et budsjett. Alle tabeller med `org_id` har en indeks som starter med `org_id`. |
| `test/worker/search.test.ts` | Hybridsøket med falsk Workers AI og Vectorize: treff på mening, fletting med ordsøk, at treff fra andre organisasjoner og utenfor brukerens tilgang stoppes, fallback når AI feiler, backfill og sletting av vektorer. |
| `test/static/org-id.test.ts` | Leser all SQL i `worker/` og flagger spørringer mot org-tabeller uten `org_id`. Eksisterende funn ligger i `org-id-baseline.json`. Nye funn feiler testen og må enten fikses eller vurderes og legges til med `UPDATE_BASELINE=1 npx vitest run --project kode`. |

Nye endepunkter med `:id` bør legges til i `CASES` i `isolation.test.ts`, og nye sider i `PAGES` i `perf.test.ts`.

## Deploy til Cloudflare

```bash
npx wrangler login
npx wrangler d1 create plank              # kopier database_id inn i wrangler.jsonc
npx wrangler r2 bucket create plank-files
npx wrangler vectorize create plank-docs --dimensions=1024 --metric=cosine
npx wrangler queues create plank-boligmappa

# Hemmeligheter
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put RESEND_API_KEY
# ved behov: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, BOLIGMAPPA_CLIENT_SECRET, LAFT_TOKEN_KEY, BOLIGMAPPA_MS_KEY

# Juster vars i wrangler.jsonc: APP_URL, EMAIL_FROM (verifisert domene i Resend), ALLOWED_EMAIL_DOMAINS
npm run deploy                            # bygger, migrerer D1 og deployer
```

Legg deretter på eget domene under *Workers & Pages → plank → Settings → Domains & Routes*, og oppdater `APP_URL`. Leie har egen konfigurasjon (`wrangler.leie.jsonc`) og deployes med `npm run deploy:leie`.

Vectorize-indeksen må finnes før deploy. Den kan ikke endre dimensjon i etterkant, så bytte av embedding-modell krever en ny indeks. Eksisterende dokumenter indekseres automatisk av cron etter første deploy, noen om gangen.

**Automatisk deploy fra GitHub:** `.github/workflows/ci.yml` typesjekker, bygger og kjører testene på hver push/PR, og deployer fra `main` når repoet har hemmelighetene `CLOUDFLARE_API_TOKEN` (mal: *Edit Cloudflare Workers* + D1-rettigheter) og `CLOUDFLARE_ACCOUNT_ID`.

### Konfigurasjon

| Navn | Type | Beskrivelse |
|---|---|---|
| `ANTHROPIC_API_KEY` | secret | Nøkkel til Claude-API-et |
| `RESEND_API_KEY` | secret | Nøkkel til Resend (innlogging, invitasjoner, agentrapporter) |
| `APP_URL` | var | Offentlig adresse, brukes i lenker i e-post |
| `EMAIL_FROM` | var | Avsender, f.eks. `Plank <noreply@plank.no>` (domenet må være verifisert i Resend) |
| `DEFAULT_MODEL` | var | Modell for nye agenter (standard `claude-sonnet-5-5`) |
| `ALLOWED_EMAIL_DOMAINS` | var | Kommaseparert liste – begrenser hvem som kan registrere seg (inviterte kommer alltid inn) |
| `DEV_MODE` | var | `true` viser innloggingslenken uten e-post. Må være `false` i produksjon |
| `ANTHROPIC_BASE_URL` | var | Valgfri – for mock/proxy |
| `ADMIN_EMAILS` | var | Kommaseparert liste over plattformadministratorer |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | secret | Betaling. `STRIPE_PRICE_ID_*` (var) angir prisene per plan, måned og år |
| `BOLIGMAPPA_CLIENT_ID`, `BOLIGMAPPA_CLIENT_SECRET`, `BOLIGMAPPA_TOKEN_HOST`, `BOLIGMAPPA_API_BASE_URL` | secret/var | Boligmappa-integrasjonen |
| `BOLIGMAPPA_MS_URL`, `BOLIGMAPPA_MS_KEY` | var/secret | Valgfri – kommunekø og tilgangsforespørsler via boligmappa-ms |
| `LAFT_TOKEN_KEY` | secret | 32 byte base64 (`openssl rand -base64 32`) – krypterer LAFT-tokens i D1 |
| `LAFT_ID_URL` | var | Valgfri – LAFT ID (standard `https://id.laft.io`) |

Bindinger i `wrangler.jsonc`: `DB` (D1), `FILES` (R2), `AI` (Workers AI), `VECTORIZE` (Vectorize), `BROWSER` (Browser Rendering), `BOLIGMAPPA_QUEUE` (Queues) og `ASSETS`.

## Agenter

Verktøy gis per gruppe (velges i agentinnstillingene):

| Gruppe | Verktøy |
|---|---|
| Les dokumenter | `search_documents`, `read_document`, `list_documents`, `list_document_tags` |
| Klassifisere og sortere dokumenter | `update_document`, `save_document_tag`, `tag_documents` |
| Les / endre portefølje | `get_portfolio`, `get_location` / `create_location`, `update_location` |
| Les / endre FDV-register | `list_components`, `get_component` / `save_component` |
| Oppgaver og avvik | `list_tasks`, `create_task`, `update_task` |
| Lage sider | `create_artifact`, `update_artifact`, `get_artifact`, `list_artifacts` |
| BIM / IFC | `ifc_overview`, `query_ifc_elements` |
| Sende e-post | `send_email` (kun til medlemmer og agentens varslingsliste) |
| Nettsøk | Claude sitt web search-verktøy |

**Maler:** FDV-assistent, Dokumentkontrollør, Vedlikeholdsplanlegger, Avviksmottak, Sidebygger og BIM-analytiker. De tre første opprettes automatisk for nye organisasjoner.

**Tidsplaner** (`daily@07:00`, `weekdays@07:00`, `weekly:1@07:00`, `monthly:1@07:00`, Oslo-tid) kjøres av Cron Trigger hvert 15. minutt. Hver kjøring blir en egen samtale med rapport, og sendes på e-post til varslingslisten.

### Hva får agenten med seg?

Over skrivefeltet ser du hvilken visning, hvilke filtre og hvor mange rader neste melding gjelder. I en liste betyr «disse» de markerte radene. Uten markering gjelder det trefflisten i den rekkefølgen du ser den. «Denne» kan vise til en åpen oppgave eller fil. Velg **Fjern kontekst** for å koble fra visningen. **Spør agenten** på en markering kobler den til igjen.

Hver melding lagrer sitt eget utvalg, også når spørsmålet venter i kø. Modellen får en kort beskrivelse og kan hente radene med `read_view`. Verktøyet sjekker tilganger og leser oppdaterte data for de lagrede ID-ene. Det følger aldri nye treff inn i en gammel melding. Hver side har inntil 100 rader. `nextOffset` angir neste startposisjon, og `unavailable` teller rader som ikke lenger kan leses. Ved flere enn 10 000 ID-er må brukeren avgrense listen eller markere færre rader.

Nye skjermer bruker `useSetFocus` for aktivt objekt og `useFocusView` for lister i en fane. Bruk de samme parameterne og radene som tabellen. Når fanen lukkes, får den underliggende skjermen automatisk fokus igjen. Se `shared/workspace.ts`, `src/lib/rowSelection.ts` og `worker/agent/workspace.ts`.

## `window.plank` – API for artifacts

```js
const komponenter = await plank.query("components.list", { building_id, service_due_before: "2026-12-31" });
const oppgaver    = await plank.query("tasks.list", { status: "open" });
plank.setView({ kind: "tasks", filters: { status: "open" }, rowIds: oppgaver.map(t => t.id), selectedIds: [] });
await plank.action("tasks.create", { title: "Bytt filter", type: "vedlikehold" }); // brukeren bekrefter
plank.open("component", id);  // navigerer i Plank
plank.context                 // { orgName, artifactId, buildingId, propertyId, theme }
```

Ressurser: `portfolio.tree`, `properties.list`, `buildings.get`, `components.list`, `tasks.list`, `documents.list`, `documents.search`, `ifc.models`, `ifc.elements`. Full beskrivelse står i `worker/agent/prompts.ts` (det er samme tekst som agentene får).

Kall `plank.setView` hver gang en liste med `tasks`, `components` eller `documents` endres. Send ID-ene til synlige treff i rekkefølge og bare markeringer blant disse. Kall `plank.setView(null)` mens du henter nye treff eller når listen lukkes. Delingslenker ignorerer utvalget. Plank beholder selv hvilken side og versjon som er åpen.

## Sikkerhet

- Alle data er skilt per organisasjon (`org_id` på hver spørring) og krever medlemskap. Dette testes automatisk, både ved å angripe API-et og ved å lese SQL-koden (se [Tester](#tester)).
- Sesjonscookie er `HttpOnly`, `Secure` og `SameSite=Lax`. Alle muterende kall krever headeren `X-Plank` (CSRF-vern via CORS-preflight).
- Innloggingslenker lagres kun som SHA-256-hash, er engangs og utløper etter 15 minutter. Rate limit per e-post.
- Opplastede HTML/SVG/XML-filer serveres som nedlasting med `CSP: sandbox`.
- Artifacts kjører i sandkasse (opaque origin) med CSP som blokkerer `fetch`/XHR, skjemaer og popups, og endringer via broen må bekreftes. Nettlesere kan ikke hindre at en ramme navigerer seg selv bort, så en ondsinnet side kan i teorien lekke data den har lest via URL-en. Plank oppdager navigasjon, kobler fra broen og laster siden på nytt – men bare medlemmer og agenter i organisasjonen kan lage sider. Godkjenning av agent-genererte sider før bruk står på veikartet.
- Agentene får beskjed om at innhold fra dokumenter, IFC og nett er data – ikke instruksjoner. E-post kan bare sendes til medlemmer og varslingslisten.
- Opplastede filer får MIME-type fra filendelsen (ikke fra klienten). Bare PDF, bilder og ren tekst vises direkte; alt annet lastes ned.
- Systemprompt og verktøy fryses per samtale, slik at endringer i agentoppsettet ikke ødelegger pågående samtaler (gjelder fra neste samtale).

## Kjente begrensninger og veien videre

- **Lange agentkjøringer** strømmes direkte fra Workeren. Lukkes fanen midt i et svar, fullføres det i inntil ~30 sekunder i bakgrunnen. Neste steg er å flytte kjøringen til Durable Objects (evt. Cloudflare Agents SDK) for gjenopptakbare kjøringer.
- **Store filer:** opplasting går via Workeren (maks ~95 MB). For store IFC-filer bør vi bruke R2 multipart/presigned upload.
- **Søk:** semantisk søk dekker de første 200 tekstbitene per dokument. Ordsøket dekker hele dokumentet.
- **IFC-viewer** lager én mesh per element – fint opp til noen titalls tusen elementer. For større modeller: BatchedMesh eller That Open Engine (fragments).
- **Kundedata:** eksport av alle data for en organisasjon og automatisk sletting 90 dager etter oppsigelse (som lovet i personvernerklæringen) mangler fortsatt som egne funksjoner.
- Ideer: BCF-støtte, import fra FDV-systemer (f.eks. via TFM/NS 3451-eksport), SSO (Entra ID).

## Prosjektstruktur

```
worker/            Cloudflare Worker (API, agent-runtime, cron)
  agent/           runtime, verktøy, prompts, maler, tidsplan
  routes/          HTTP-ruter
  services/        forretningslogikk (deles av ruter og agentverktøy)
  lib/             Claude-klient, e-post, dokumentbehandling, vektorer, auth, betaling, integrasjoner
src/               React-app
  pages/           sider (inkl. legal.tsx: personvern, vilkår, databehandleravtale)
  features/chat/   agentpanel og samtalevisning
  features/artifacts/  sandkasse + window.plank-bro
  features/ifc/    IFC-viewer og import
shared/            delte typer, merker (brand.ts) og juridiske opplysninger (legal.ts)
migrations/        D1-skjema
test/worker/       tester som kjører i workerd mot D1
test/static/       statisk analyse av SQL
public/samples/    demo-IFC (generert med scripts/make-sample-ifc.py)
scripts/           wasm-kopiering, mock av Claude, IFC-generator
```
