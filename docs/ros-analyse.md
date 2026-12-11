# Risiko- og sårbarhetsanalyse (ROS)

**Tjeneste:** Plank, med merkene Næringsmappa, LAFT Sameie & Borettslag og Leie
**Versjon:** 1.0 · 11. desember 2026
**Ansvarlig:** Vixon Systems. For Næringsmappa og LAFT Sameie & Borettslag i samarbeid med LAFT Software AS.
**Neste gjennomgang:** senest desember 2027, og ellers ved vesentlige endringer (ny underleverandør, ny type data, ny integrasjon, alvorlig hendelse).
**Gradering:** Intern. Et sammendrag (kapittel 1 og 6) kan deles med kunder, jf. databehandleravtalen punkt 5.

---

## 1. Sammendrag

Analysen dekker 24 uønskede hendelser. To er i rød sone og må tas straks. To ligger øverst i gul og bør tas samtidig:

| # | Hendelse | Risiko nå → etter tiltak | Viktigste tiltak |
|---|---|---|---|
| R18 | Feil og angrep oppdages ikke i tide | **9** (rød) → 4 | Feilovervåking med varsling |
| R19 | Avhengighet av én nøkkelperson | **9** (rød) → 6 | Driftshåndbok og en reservetilgang |
| R09 | Filer går tapt ved feil eller sletting | 8 → 4 | Sikkerhetskopi av filene og papirkurv for dokumenter |
| R03 | Plattformadministrator-konto blir overtatt | 8 → 4 | Ekstra innlogging for adminfunksjoner |

Ingen av de fire skyldes kjente feil i koden. De handler om drift, gjenoppretting og organisasjon.

Skillet mellom kunder (R01), som er den alvorligste trusselen for en tjeneste som denne, har lav sannsynlighet. Det er sikret i koden og testes automatisk før hver oppdatering.

Tiltaksplanen står i kapittel 6.

---

## 2. Formål og omfang

Analysen skal finne hva som kan gå galt med konfidensialitet, integritet og tilgjengelighet for kundenes data og tjenesten, og hva vi gjør med det. Den er grunnlaget for sikkerhetstiltakene i databehandleravtalen (vedlegg C) og oppfyller kravet til risikovurdering i personvernforordningen artikkel 32.

**Med i analysen:** applikasjonen (Worker, nettleserapp, agentene), dataene i Cloudflare (D1, R2, Vectorize, Queues), integrasjonene (Claude, Resend, Stripe, Boligmappa, LAFT, Vipps), drift og utvikling (GitHub, CI, deploy), og organisasjonen rundt.

**Ikke med:** kundenes egne rutiner og enheter, og sikkerheten hos underleverandørene ut over det vi kan styre (der bygger vi på deres sertifiseringer og avtaler).

## 3. Metode

Hver hendelse vurderes etter sannsynlighet (S) og konsekvens (K) på en skala fra 1 til 4. Risiko = S × K.

| Verdi | Sannsynlighet | Konsekvens |
|---|---|---|
| 1 | Lite sannsynlig: sjeldnere enn hvert 10. år | Ubetydelig: kort ulempe, ingen personopplysninger på avveie |
| 2 | Mindre sannsynlig: hvert 3.–10. år | Moderat: tjenesten nede i timer, eller noen få kunder berørt |
| 3 | Sannsynlig: hvert 1.–3. år | Alvorlig: personopplysninger hos én kunde på avveie, data tapt, tjenesten nede i over et døgn |
| 4 | Svært sannsynlig: flere ganger i året | Svært alvorlig: data på tvers av kunder på avveie, varig tap av data, tap av tillit |

| Risiko | Sone | Hva vi gjør |
|---|---|---|
| 1–4 | Grønn | Akseptabel. Følges opp ved neste gjennomgang. |
| 5–8 | Gul | Tiltak vurderes og planlegges. Kan aksepteres med begrunnelse. |
| 9–16 | Rød | Ikke akseptabel. Tiltak settes i gang straks. |

Vurderingen gjelder **etter** tiltakene som allerede er på plass. Kolonnen «Etter nye tiltak» viser forventet risiko når tiltaksplanen er gjennomført.

## 4. Systembeskrivelse og verdier

Plank er én Cloudflare Worker som serverer både API-et og nettleserappen. Data ligger i Cloudflare D1 (database) og R2 (filer) i regionen Øst-Europa (EEUR), søkeindeksen i Vectorize. Tekst sendes til Claude (Anthropic, USA) når agentene eller AI-lesingen brukes. Innlogging skjer med engangslenke på e-post (Resend), og på LAFT-merkene også med Vipps og LAFT ID. Betaling går via Stripe. Kode ligger på GitHub, og deploy går fra `main` via GitHub Actions etter typesjekk, bygg og tester.

| Verdi | Hvorfor den er viktig |
|---|---|
| Kundenes dokumenter og innhold | Kan inneholde personopplysninger om beboere, leietakere og håndverkere, og forretningsopplysninger |
| Brukerkontoer og økter | Gir tilgang til alt over |
| Hemmeligheter (API-nøkler, `LAFT_TOKEN_KEY`, Stripe) | Gir tilgang til tredjeparter og betaling |
| Tilgang til Cloudflare og GitHub | Gir full kontroll over tjenesten og alle data |
| Tilgjengelighet | Kundene bruker tjenesten i drift og vedlikehold |
| Tillit og omdømme | Både Vixon og LAFT selger på at data er trygge |

## 5. Uønskede hendelser

### Konfidensialitet

| # | Hendelse | Eksisterende tiltak | S | K | R | Nye tiltak | Etter nye tiltak |
|---|---|---|---|---|---|---|---|
| R01 | En kunde får se eller endre en annen kundes data (feil i tilgangskontroll) | `org_id` på alle spørringer og `requireOrg` på alle org-ruter. Angrepstester mot rundt 60 endepunkter, statisk analyse av all SQL, indeks-sjekk. Kjøres før hver deploy. | 1 | 4 | 4 | Rutine: nye endepunkter legges inn i isolasjonstesten (T8) | 4 |
| R02 | En brukerkonto overtas, f.eks. via kompromittert e-post | Engangslenker (15 min, hash, engangs), rate limit, økter med IP og innloggingsmåte, sperring av kontoer | 2 | 3 | 6 | Varsel på e-post ved innlogging fra ny enhet, og «logg ut alle økter» (T6) | 4 |
| R03 | En plattformadministrator-konto overtas: lesetilgang til alle kunder og «logg inn som» | Navngitt liste (`ADMIN_EMAILS`). Støtteøkter varer høyst 2 timer, er merket og logges i `admin_log`. Støtteøkter kan ikke godta avtaler. | 2 | 4 | 8 | Ekstra innlogging for adminfunksjoner (Cloudflare Access eller passkey) (T4) | 4 |
| R04 | Hemmeligheter lekker (API-nøkler i kode, logg eller på avveie) | Ligger som Cloudflare-secrets. `.dev.vars` er holdt utenfor git. Tokens til LAFT er kryptert med egen nøkkel (AES-GCM). | 2 | 3 | 6 | Secret scanning og push protection i GitHub, og rutine for å bytte nøkler (T9) | 3 |
| R05 | Cloudflare- eller GitHub-kontoen overtas: full kontroll over tjenesten | Deploy kun fra `main` via CI med eget API-token | 1 | 4 | 4 | Krav om tofaktor på alle kontoer, branch protection på `main`, minst mulig rettigheter på tokenet (T3) | 4 |
| R06 | En ondsinnet fil styrer agenten (prompt injection), som gjør uønskede endringer eller lekker data | Agentene har bare verktøyene de har fått, og ser bare egen organisasjon. Innhold er data, ikke instrukser. E-post bare til medlemmer og varslingslisten. Agentene kan ikke slette dokumenter. Alle endringer logges. | 2 | 3 | 6 | Bekreftelse før masseendringer, og varsel ved uvanlig mange endringer (T12) | 4 |
| R07 | En agent-generert side lekker data den har lest | Sandkasse uten nettverkstilgang og streng CSP. Navigasjon oppdages, og broen kobles fra. Bare medlemmer og agenter i organisasjonen kan lage sider. Endringer må bekreftes. | 1 | 3 | 3 | Godkjenning av sider før de brukes (veikart) | 3 |
| R08 | En opplastet fil angriper andre brukere (XSS via HTML/SVG) | Filtype fra filnavnet, ikke fra klienten. Bare PDF, bilder og tekst vises. Resten lastes ned med `CSP: sandbox` og `nosniff`. | 1 | 3 | 3 | – | 3 |
| R14 | Det semantiske søket viser treff fra en annen kunde | Eget navnerom per kunde i Vectorize. Hvert treff kontrolleres mot D1 med samme filter som resten av søket. Dekket av egne tester. | 1 | 4 | 4 | – | 4 |
| R22 | En leverandør eller den som skanner en QR-kode, ser mer enn de skal | Leverandørportal med egen tilgang. QR-deling er av som standard og styres per kode. Rate limit på nedlasting og meldinger. | 2 | 3 | 6 | Utvide isolasjonstestene til leverandørportalen og QR-sidene, og legge til utløpsdato på åpen deling (T8) | 3 |
| R24 | Kundestøtte ser kundedata uten grunn | Støtteøkter er merket og logges i `admin_log` | 1 | 3 | 3 | Vise støtteøkter i kundens egen aktivitetslogg (T4) | 2 |

### Integritet og tilgjengelighet

| # | Hendelse | Eksisterende tiltak | S | K | R | Nye tiltak | Etter nye tiltak |
|---|---|---|---|---|---|---|---|
| R09 | Filer går tapt: feil i koden, en bruker sletter ved en feil, eller ondsinnet sletting | Databasen kan gjenopprettes til et tidspunkt de siste 30 dagene (D1 Time Travel). R2 lagrer filene med redundans. **Filene har ingen egen sikkerhetskopi**, og slettede dokumenter fjernes fra R2 med en gang. | 2 | 4 | 8 | Nattlig kopi av R2 til en egen bøtte, papirkurv for dokumenter i 30 dager, og en test av gjenoppretting hvert halvår (T2) | 4 |
| R10 | Cloudflare er nede | Cloudflares globale nett og vern mot DDoS | 2 | 2 | 4 | – (akseptert) | 4 |
| R11 | Claude er nede eller svarer tregt | Det meste av tjenesten virker uten AI. Søket faller tilbake til ordsøk, og tekstuttrekk bruker Workers AI først. | 3 | 1 | 3 | – | 3 |
| R12 | Boligmappa eller LAFT er nede | Køer som prøver på nytt med pause. Det som er hentet, ligger i Plank. | 3 | 1 | 3 | – | 3 |
| R13 | Tjenesten misbrukes, overbelastes eller gir løpende AI-kostnader | Rate limit på innlogging, demo, QR og delingslenker. Tak på AI-forbruk per kunde, og pause når taket er nådd. | 2 | 2 | 4 | Rate limiting-regler i Cloudflare foran `/api/auth` og de offentlige rutene (T10) | 2 |
| R18 | Feil og angrep oppdages ikke i tide | Logger i Cloudflare (observability), driftsside for administratorer, sikkerhetsoversikt | 3 | 3 | **9** | Feilovervåking med varsling: 5xx-feil, cron som stopper, uvanlig mange innlogginger (T1) | 4 |
| R20 | En sårbar eller ondsinnet npm-pakke kommer inn | Få avhengigheter (17 + 16), låst med `package-lock.json`, typesjekk og tester i CI | 2 | 3 | 6 | Dependabot og `npm audit` i CI (T9) | 4 |
| R21 | Et feil AI-svar fører til en feil beslutning, f.eks. om brann eller el | Vilkårene sier at svar er forslag. Agentene viser kildene. | 3 | 2 | 6 | – (akseptert, kunden har ansvaret) | 6 |

### Personvern og etterlevelse

| # | Hendelse | Eksisterende tiltak | S | K | R | Nye tiltak | Etter nye tiltak |
|---|---|---|---|---|---|---|---|
| R15 | Overføring til USA blir underkjent (Schrems), eller data ligger utenfor EU | Standardavtaler (SCC) og Data Privacy Framework. Databehandleravtaler med alle underleverandører. Data i ro i regionen EEUR. | 2 | 3 | 6 | Dokumentert vurdering av overføringene (TIA). Vurdere D1 og R2 med EU-jurisdiksjon (krever ny database og bøtte og flytting av data) (T7) | 4 |
| R16 | Data lagres lenger enn lovet, eller kunden får ikke ut dataene sine | Plattformadmin kan slette en organisasjon med filer og vektorer. Personvernerklæringen lover sletting innen 90 dager og eksport. | 3 | 2 | 6 | Eksport av alle data for en organisasjon, og automatisk sletting 90 dager etter oppsigelse. Til da: manuell rutine med kalender (T5) | 2 |
| R17 | Utsendelser til bedrifter bryter markedsføringsloven eller personvernreglene (LAFT) | Bare til foretak, ikke enkeltpersonforetak. Avmelding i hver e-post, sperreliste og signerte webhooks. | 2 | 2 | 4 | Skriftlig interesseavveining (LIA) for utsendelsene (T7) | 2 |
| R23 | Et brudd meldes ikke innen fristene (48 timer til kunden, 72 timer til Datatilsynet) | Databehandleravtalen beskriver plikten | 2 | 3 | 6 | Skriftlig avviksrutine med mal for varsel og kontaktliste per kunde (T11) | 3 |

### Organisasjon

| # | Hendelse | Eksisterende tiltak | S | K | R | Nye tiltak | Etter nye tiltak |
|---|---|---|---|---|---|---|---|
| R19 | Én nøkkelperson blir borte, og ingen kan drifte eller rette feil | README og `CLAUDE.md`, automatiske tester, deploy via CI | 3 | 3 | **9** | Driftshåndbok (gjenoppretting, nøkkelbytte, avvik). Reservetilgang til Cloudflare, GitHub og hemmeligheter for én person til, avtalt med LAFT (T3) | 6 |

## 6. Tiltaksplan

| # | Tiltak | Reduserer | Prioritet | Ansvarlig | Frist |
|---|---|---|---|---|---|
| T1 | Feilovervåking med varsling (Sentry eller Cloudflare-varsler): 5xx-feil, cron og kø som stopper, uvanlig mange innlogginger | R18 | Høy | Vixon | Januar 2027 |
| T2 | Sikkerhetskopi av R2 til egen bøtte hver natt, papirkurv for dokumenter i 30 dager, test av gjenoppretting hvert halvår | R09 | Høy | Vixon | Februar 2027 |
| T3 | Tofaktor på Cloudflare, GitHub, Stripe og Resend. Branch protection på `main`. Reservetilgang og driftshåndbok. | R05, R19 | Høy | Vixon (og LAFT for reservetilgang) | Januar 2027 |
| T4 | Ekstra innlogging for adminfunksjoner. Støtteøkter vises i kundens aktivitetslogg. | R03, R24 | Høy | Vixon | Februar 2027 |
| T5 | Eksport av alle data for en organisasjon, og automatisk sletting 90 dager etter oppsigelse | R16 | Middels | Vixon | Mars 2027 |
| T6 | Varsel ved innlogging fra ny enhet, og «logg ut alle økter» | R02 | Middels | Vixon | Mars 2027 |
| T7 | Vurdering av overføringer (TIA) og interesseavveining for utsendelser (LIA). Vurdere EU-jurisdiksjon for D1 og R2. | R15, R17 | Middels | LAFT og Vixon | Mars 2027 |
| T8 | Utvide isolasjonstestene til leverandørportalen og QR-sidene. Utløpsdato på åpen QR-deling. | R01, R22 | Middels | Vixon | Februar 2027 |
| T9 | Dependabot, `npm audit` og secret scanning i GitHub. Rutine for bytte av nøkler. | R04, R20 | Middels | Vixon | Januar 2027 |
| T10 | Rate limiting-regler i Cloudflare foran innlogging og offentlige ruter | R13 | Lav | Vixon | April 2027 |
| T11 | Skriftlig avviksrutine med mal for varsel til kunder og Datatilsynet | R23 | Høy | Vixon og LAFT | Januar 2027 |
| T12 | Bekreftelse før masseendringer fra agenter, og varsel ved uvanlig aktivitet | R06 | Lav | Vixon | 2027 |

Status på tiltakene følges opp ved hver gjennomgang. Når et tiltak er gjennomført, oppdateres tabellene i kapittel 5.

## 7. Endringslogg

| Versjon | Dato | Endring |
|---|---|---|
| 1.0 | 11.12.2026 | Første versjon |
