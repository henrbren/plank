import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { Logo } from "@/components/domain";
import { Button, cn } from "@/components/ui";
import { api } from "@/lib/api";
import { useBrand } from "@/lib/brand";
import { DPA_VERSION, entityLine, LEGAL_UPDATED, legalProfile, type LegalProfile } from "@shared/legal";
import type { Brand } from "@shared/brand";
import type { DpaStatus } from "@shared/types";

/** Personvernerklæring, vilkår og databehandleravtale. Teksten følger merket (hosten). */

export const LEGAL_LINKS = [
  { to: "/personvern", label: "Personvern" },
  { to: "/vilkar", label: "Vilkår" },
  { to: "/databehandleravtale", label: "Databehandleravtale" },
] as const;

const longDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("nb-NO", { day: "numeric", month: "long", year: "numeric" });

function LegalShell({ title, updated = LEGAL_UPDATED, label = "Sist oppdatert", actions, children }: { title: string; updated?: string; label?: string; actions?: ReactNode; children: ReactNode }) {
  const brand = useBrand();
  useEffect(() => {
    document.title = `${title} – ${brand.name}`;
    return () => {
      document.title = brand.name;
    };
  }, [title, brand]);
  return (
    <div className="h-full overflow-y-auto bg-bg text-ink print:h-auto print:overflow-visible print:bg-white print:text-black">
      <header className="border-b border-line print:hidden">
        <div className="mx-auto flex h-16 max-w-[860px] items-center gap-4 px-5 sm:px-8">
          <Link to="/" className="shrink-0">
            <Logo />
          </Link>
          <nav className="ml-auto flex gap-1 overflow-x-auto text-[13.5px]">
            {LEGAL_LINKS.map((l) => (
              <NavLink
                key={l.to}
                to={l.to}
                className={({ isActive }) => cn("rounded-lg px-2.5 py-1.5 whitespace-nowrap", isActive ? "bg-panel-2 text-ink" : "text-ink-2 hover:text-ink")}
              >
                {l.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-[860px] px-5 py-10 sm:px-8 sm:py-14 print:max-w-none print:p-0">
        <div className="flex flex-wrap items-start gap-3">
          <h1 className="mr-auto text-[30px] leading-tight font-semibold tracking-[-0.02em] sm:text-[36px] print:text-[26px]">{title}</h1>
          {actions && <div className="flex gap-2 print:hidden">{actions}</div>}
        </div>
        <p className="mt-2 text-[13.5px] text-muted">
          {brand.name} · {label} {longDate(updated)}
        </p>
        <div className="mt-8 space-y-4 text-[15px] leading-relaxed text-ink-2 print:text-[11pt] print:text-black [&_a]:text-accent [&_a]:underline-offset-2 hover:[&_a]:underline [&_strong]:font-semibold [&_strong]:text-ink print:[&_strong]:text-black">
          {children}
        </div>
      </main>
      <footer className="border-t border-line px-5 py-8 text-[13px] text-muted sm:px-8 print:hidden">
        <div className="mx-auto max-w-[860px]">© {new Date().getFullYear()} {brand.copyright}</div>
      </footer>
    </div>
  );
}

function H2({ id, children, pageBreak }: { id?: string; children: ReactNode; pageBreak?: boolean }) {
  return (
    <h2 id={id} className={cn("scroll-mt-6 pt-6 text-[19px] font-semibold tracking-[-0.01em] text-ink print:break-after-avoid print:text-black", pageBreak && "print:break-before-page")}>
      {children}
    </h2>
  );
}

function H3({ children }: { children: ReactNode }) {
  return <h3 className="pt-2 text-[15.5px] font-semibold text-ink print:break-after-avoid print:text-black">{children}</h3>;
}

function List({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-5 marker:text-muted">{children}</ul>;
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-left text-[14px]">
        <thead className="bg-panel-2 text-[13px] text-ink">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line align-top">
              {r.map((c, j) => (
                <td key={j} className="px-3 py-2">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Mail({ to }: { to: string }) {
  return <a href={`mailto:${to}`}>{to}</a>;
}

function useLegal(): { brand: Brand; profile: LegalProfile } {
  const brand = useBrand();
  return { brand, profile: legalProfile(brand.id) };
}

function Subprocessors({ profile }: { profile: LegalProfile }) {
  return <Table head={["Underleverandør", "Hva de gjør", "Hvor"]} rows={profile.subprocessors.map((s) => [<strong key="n">{s.name}</strong>, s.purpose, s.location])} />;
}

const TRANSFER =
  "Når opplysninger behandles utenfor EU/EØS, skjer det på grunnlag av EU-kommisjonens standardavtaler (SCC) og, der leverandøren er sertifisert, EU–US Data Privacy Framework. Trafikken er kryptert, og underleverandørene er bundet av databehandleravtaler.";

// ─── Personvernerklæring ─────────────────────────────────────────────────────

export function PrivacyPage() {
  const { brand, profile } = useLegal();
  const { provider, operator } = profile;
  return (
    <LegalShell title="Personvernerklæring">
      <p>
        Her står det hvilke personopplysninger {brand.name} behandler, hvorfor, hvor lenge de lagres og hvilke rettigheter du har. Vi samler bare inn det vi trenger for å levere tjenesten.
      </p>

      <H2>1. Hvem som er ansvarlig</H2>
      <p>
        <strong>{entityLine(provider)}</strong> leverer {brand.name} og er behandlingsansvarlig for brukerkontoer, fakturering, kundestøtte{profile.outreach ? " og egne utsendelser til bedrifter" : ""}.
      </p>
      <p>
        Innholdet som en virksomhet legger inn eller henter inn i {brand.name}, som dokumenter, bygg, komponenter, oppgaver og samtaler med agentene, behandler vi <strong>på vegne av virksomheten</strong>. Da er virksomheten behandlingsansvarlig, og vi er databehandler etter{" "}
        <Link to="/databehandleravtale">databehandleravtalen</Link>. Spørsmål om slikt innhold bør gå til virksomheten først.
      </p>
      {operator && (
        <p>
          {operator.name} utvikler og drifter løsningen for {provider.name}, og behandler opplysningene bare etter instruks fra {provider.name}.
        </p>
      )}
      <p>
        Kontakt oss om personvern på <Mail to={provider.email} />.
      </p>

      <H2>2. Hvilke opplysninger vi behandler</H2>
      <List>
        <li>
          <strong>Konto:</strong> navn og e-postadresse{profile.vipps ? ", og navn og e-post fra Vipps eller LAFT-kontoen når du logger inn med dem" : ""}. Hvilke organisasjoner du er medlem av og hvilken rolle du har.
        </li>
        <li>
          <strong>Virksomheten:</strong> navn, organisasjonsnummer, adresser til eiendommer og bygg, og hvem som er invitert.
        </li>
        <li>
          <strong>Innhold:</strong> filer dere laster opp eller henter fra Boligmappa, tekst som hentes ut av dem, FDV-register, oppgaver, sider og samtaler med agentene. Innholdet kan inneholde personopplysninger, for eksempel navn på håndverkere, leverandører eller beboere.
        </li>
        <li>
          <strong>Innlogging og sikkerhet:</strong> tidspunkt for innlogging, innloggingsmåte og IP-adresse per økt, og forsøk på innlogging (for å stoppe misbruk).
        </li>
        <li>
          <strong>Bruk:</strong> en aktivitetslogg over endringer i organisasjonen, hvilke sider som åpnes (uten id-er) og hvor på siden det klikkes. Vi lagrer aldri hva du skriver i felt. Vi måler også forbruket av AI, slik at det kan faktureres.
        </li>
        <li>
          <strong>Betaling:</strong> fakturaadresse og abonnement. Kortopplysninger håndteres av Stripe og lagres aldri hos oss.
        </li>
      </List>

      <H2>3. Hvorfor, og med hvilket grunnlag</H2>
      <Table
        head={["Formål", "Grunnlag (GDPR art. 6)"]}
        rows={[
          ["Levere tjenesten, logge deg inn og gi tilgang til riktig organisasjon", "Avtale (b)"],
          ["Fakturering og regnskap", "Rettslig plikt (c), bokføringsloven"],
          ["Sikkerhet: oppdage misbruk og stoppe innbrudd", "Berettiget interesse (f)"],
          ["Kundestøtte og feilretting", "Avtale (b) og berettiget interesse (f)"],
          ["Forbedre tjenesten ut fra hvordan sidene brukes", "Berettiget interesse (f)"],
          ["Varsler og rapporter du eller agentene har satt opp", "Avtale (b)"],
          ...(profile.outreach ? [["E-post til bedrifter om dokumenter som ligger klare til dem", "Berettiget interesse (f)"]] : []),
        ]}
      />

      <H2>4. Kunstig intelligens</H2>
      <p>
        Når du bruker agentene eller lar AI lese et dokument, sendes den aktuelle teksten til AI-modellen (Claude fra Anthropic) for å lage svaret. Tekstuttrekk og søkeindeks lages med Cloudflare Workers AI. Leverandørene bruker ikke disse dataene til å trene
        modellene sine.
      </p>
      <p>
        Agentene ser bare data i organisasjonen du jobber i, og bare med verktøyene de har fått. Endringer agentene gjør, logges i aktivitetsloggen. AI kan ta feil, så kontroller viktige opplysninger før dere handler på dem.
      </p>

      <H2>5. Hvem vi deler opplysninger med</H2>
      <p>Vi selger aldri personopplysninger. Vi bruker disse underleverandørene for å drifte tjenesten:</p>
      <Subprocessors profile={profile} />
      <p>{TRANSFER}</p>
      <p>
        Når dere kobler til Boligmappa, henter vi bygg og dokumenter derfra på vegne av virksomheten. Vi slår også opp organisasjonsnummer i Brønnøysundregistrene og adresser i Kartverkets registre. Kartet henter kartfliser fra Kartverket.
      </p>
      <p>
        Kundestøtte kan, når det trengs for å hjelpe dere, logge inn og se løsningen slik en bruker ser den. Slike økter er merket og logget. Vi utleverer ellers bare opplysninger når loven krever det.
      </p>

      {profile.outreach && (
        <>
          <H2>6. Når vi kontakter bedrifter</H2>
          <p>
            Når en bedrift har dokumenter om byggene sine i Boligmappa, kan vi sende én e-post med noen påminnelser om at dokumentene ligger klare. Vi henter bedriftens navn og organisasjonsnummer fra Brønnøysundregistrene, og e-postadressen fra Brønnøysundregistrene,
            Boligmappa eller vårt kunderegister. Vi sender ikke til enkeltpersonforetak.
          </p>
          <p>
            Hver e-post har en lenke for å melde seg av, og da får adressen aldri mer salgs-e-post fra oss. Vi registrerer om e-posten ble levert, åpnet og om lenken ble brukt. Du kan også be oss slette adressen ved å skrive til <Mail to={provider.email} />.
          </p>
        </>
      )}

      <H2>{profile.outreach ? "7" : "6"}. Hvor lenge vi lagrer</H2>
      <List>
        <li>Konto og innhold: så lenge virksomheten har avtale med oss. Etter at avtalen er sagt opp, slettes innholdet innen 90 dager.</li>
        <li>Brukere som fjernes fra en organisasjon, mister tilgangen med en gang. Selve kontoen slettes når du ber om det.</li>
        <li>Innloggingslenker: gyldige i 15 minutter. Økter: utløper etter 30 dager.</li>
        <li>Sidevisninger og klikk: slettes etter 30 dager.</li>
        <li>Fakturagrunnlag: 5 år, som bokføringsloven krever.</li>
        <li>Sikkerhetskopier av databasen overskrives løpende og er borte etter 30 dager.</li>
      </List>

      <H2>{profile.outreach ? "8" : "7"}. Informasjonskapsler</H2>
      <p>
        Vi bruker én nødvendig informasjonskapsel for å holde deg innlogget (<code>plank_session</code>). Den inneholder en tilfeldig nøkkel, kan ikke leses av skript og sendes bare til oss over kryptert forbindelse. I nettleseren lagrer vi også valg som tema, bredden på agentpanelet og sist brukte organisasjon. Vi
        bruker ingen reklame- eller analysekapsler fra andre.
      </p>

      <H2>{profile.outreach ? "9" : "8"}. Sikkerhet</H2>
      <p>
        Data er skilt per organisasjon, og hver forespørsel sjekker at du er medlem. All trafikk er kryptert, og data er kryptert når de lagres. Innloggingslenker lagres bare som hash og kan brukes én gang. Sider som agentene lager, kjøres i en sandkasse uten
        nettverkstilgang. Mer om tiltakene står i <Link to="/databehandleravtale#sikkerhet">databehandleravtalen</Link>.
      </p>

      <H2>{profile.outreach ? "10" : "9"}. Rettighetene dine</H2>
      <p>Du kan be om å</p>
      <List>
        <li>få vite hvilke opplysninger vi har om deg, og få en kopi (innsyn og dataportabilitet)</li>
        <li>rette opplysninger som er feil</li>
        <li>slette opplysninger, når vi ikke må beholde dem</li>
        <li>begrense behandlingen, eller protestere mot behandling som bygger på berettiget interesse</li>
      </List>
      <p>
        Skriv til <Mail to={provider.email} />. Vi svarer innen 30 dager. Gjelder det innhold en virksomhet har lagt inn, sender vi henvendelsen videre til virksomheten. Mener du at vi bryter personvernreglene, kan du klage til{" "}
        <a href="https://www.datatilsynet.no" target="_blank" rel="noreferrer">
          Datatilsynet
        </a>
        .
      </p>

      <H2>{profile.outreach ? "11" : "10"}. Endringer</H2>
      <p>Vi oppdaterer erklæringen når tjenesten endrer seg. Ved vesentlige endringer varsler vi kundene på e-post før endringen gjelder.</p>
    </LegalShell>
  );
}

// ─── Vilkår ──────────────────────────────────────────────────────────────────

export function TermsPage() {
  const { brand, profile } = useLegal();
  const { provider } = profile;
  return (
    <LegalShell title="Vilkår for bruk">
      <p>
        Vilkårene gjelder bruk av {brand.name}, levert av <strong>{entityLine(provider)}</strong> («vi»). Avtalen inngås med virksomheten som oppretter organisasjonen i {brand.name} («kunden»). Den som registrerer seg, bekrefter at hen kan inngå avtalen på
        vegne av virksomheten.
      </p>

      <H2>1. Tjenesten</H2>
      <p>
        {brand.name} er en nettbasert tjeneste for dokumentasjon, forvaltning, drift og vedlikehold av bygg, med AI-agenter som kan lese, sortere og følge opp innholdet. Vi videreutvikler tjenesten løpende og kan endre, legge til eller fjerne funksjoner. Fjerner vi
        noe kunden betaler for, varsler vi i god tid.
      </p>

      <H2>2. Kontoer og tilgang</H2>
      <List>
        <li>Kunden bestemmer hvem som får tilgang, og med hvilken rolle (eier, administrator eller medlem).</li>
        <li>Hver bruker skal ha sin egen konto. Innloggingslenker og kontoer skal ikke deles.</li>
        <li>Kunden skal si fra til oss med en gang ved mistanke om at noen uvedkommende har fått tilgang.</li>
      </List>

      <H2>3. Kundens data</H2>
      <p>
        Kunden eier dataene sine. Vi bruker dem bare for å levere tjenesten til kunden, slik det står i <Link to="/databehandleravtale">databehandleravtalen</Link>. Kunden er ansvarlig for at innholdet er lovlig, og for at kunden har rett til å legge det inn eller
        hente det fra andre kilder, som Boligmappa.
      </p>
      <p>Kunden kan når som helst be om en kopi av dataene sine. Vi leverer filene og registrene i vanlige formater (originalfiler, CSV eller JSON).</p>

      <H2>4. AI og agenter</H2>
      <p>
        Svar, sammendrag, klassifisering og sider som agentene lager, er forslag. De kan være feil eller ufullstendige. Kunden må selv kontrollere opplysninger før de brukes i beslutninger, særlig om sikkerhet, brann, el-anlegg, garantier og frister. Agentene gjør
        bare det verktøyene de har fått tilgang til tillater, og alle endringer logges.
      </p>

      <H2>5. Akseptabel bruk</H2>
      <p>Det er ikke lov å</p>
      <List>
        <li>bruke tjenesten til noe ulovlig, eller laste opp innhold man ikke har rett til</li>
        <li>forsøke å få tilgang til andres data, teste sikkerheten uten avtale, eller omgå begrensninger i tjenesten</li>
        <li>belaste tjenesten unormalt, for eksempel med automatiserte kall som ikke går via løsningen</li>
        <li>videreselge tjenesten uten skriftlig avtale med oss</li>
      </List>
      <p>Vi kan stenge tilgangen ved alvorlig eller gjentatt brudd. Er det mulig, varsler vi først.</p>

      <H2>6. Priser og betaling</H2>
      <List>
        <li>Prisene står på abonnementssiden i løsningen og er oppgitt med merverdiavgift.</li>
        <li>Abonnementet betales forskuddsvis per måned eller år via Stripe. AI-forbruk utover det som er inkludert, faktureres etterskuddsvis etter bruk. Kunden kan sette et tak for forbruket per måned.</li>
        <li>Prøven er gratis og går ikke automatisk over i et betalt abonnement.</li>
        <li>Vi varsler prisendringer minst 30 dager før de gjelder. Endringen gjelder fra neste betalingsperiode.</li>
      </List>

      <H2>7. Oppsigelse</H2>
      <p>
        Kunden kan si opp når som helst under Abonnement. Abonnementet løper ut perioden som er betalt, og vi refunderer ikke påbegynte perioder. Etter oppsigelse kan kunden be om en kopi av dataene i 30 dager. Innholdet slettes innen 90 dager.
      </p>

      <H2>8. Drift og tilgjengelighet</H2>
      <p>
        Vi gjør vårt beste for at tjenesten er tilgjengelig og rask hele døgnet, men gir ingen garanti for oppetid uten egen avtale. Planlagt vedlikehold gjøres helst utenom arbeidstid. Tjenester fra tredjeparter, som Boligmappa og AI-modellen, kan være ute av drift
        uten at vi kan gjøre noe med det.
      </p>

      <H2>9. Ansvar</H2>
      <p>
        Vi er ikke ansvarlige for indirekte tap, som tapt fortjeneste, eller for tap som skyldes feil i svar fra AI som kunden ikke har kontrollert. Vårt samlede ansvar er begrenset til det kunden har betalt de siste 12 månedene. Begrensningene gjelder ikke ved grov
        uaktsomhet eller forsett.
      </p>

      <H2>10. Personvern</H2>
      <p>
        <Link to="/personvern">Personvernerklæringen</Link> forklarer hvordan vi behandler personopplysninger. <Link to="/databehandleravtale">Databehandleravtalen</Link> er en del av disse vilkårene og gjelder innhold vi behandler på vegne av kunden.
      </p>

      <H2>11. Endringer i vilkårene</H2>
      <p>Vesentlige endringer varsles på e-post minst 30 dager før de gjelder. Fortsetter kunden å bruke tjenesten etter det, gjelder de nye vilkårene.</p>

      <H2>12. Lovvalg og tvister</H2>
      <p>Avtalen følger norsk rett. Tvister skal først forsøkes løst i minnelighet. Lykkes ikke det, er Oslo tingrett verneting.</p>

      <p className="pt-4">
        Spørsmål om vilkårene? Skriv til <Mail to={provider.email} />.
      </p>
    </LegalShell>
  );
}

// ─── Databehandleravtale ─────────────────────────────────────────────────────

const dateTime = (ms: number) => new Date(ms).toLocaleString("nb-NO", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const orgNr = (nr: string | null) => (nr ? nr.replace(/^(\d{3})(\d{3})(\d{3})$/, "$1 $2 $3") : null);

function Blank({ label }: { label: string }) {
  return (
    <span className="mt-4 block border-b border-ink-3 pb-1 text-[12.5px] text-muted print:border-black">
      {label}
    </span>
  );
}

/** Med ?org=<id> fylles kunden inn, og godkjenningen vises. Uten er partene tomme, så avtalen kan skrives ut og signeres. */
export function DpaPage() {
  const { brand, profile } = useLegal();
  const { provider, operator } = profile;
  const [params] = useSearchParams();
  const orgId = params.get("org");
  const status = useQuery({ queryKey: ["org", orgId, "/dpa"], queryFn: () => api<DpaStatus>(`/orgs/${orgId}/dpa`), enabled: !!orgId, retry: false });
  const s = status.data;
  const accepted = s?.current ?? null;

  return (
    <LegalShell
      title="Databehandleravtale"
      updated={DPA_VERSION}
      label="Versjon"
      actions={
        <Button variant="secondary" size="sm" icon={<Printer className="size-3.5" />} onClick={() => window.print()}>
          Skriv ut eller lagre som PDF
        </Button>
      }
    >
      <p>
        Avtalen regulerer behandlingen av personopplysninger når kunden bruker {brand.name}. Den oppfyller kravene i personvernforordningen (GDPR) artikkel 28 og er en del av <Link to="/vilkar">vilkårene</Link>. Kunden kan godta avtalen elektronisk under{" "}
        <strong>Innstillinger</strong> i {brand.name}, eller signere en utskrift og sende den til <Mail to={provider.email} />.
      </p>

      <H2>Parter</H2>
      <Table
        head={["Rolle", "Virksomhet"]}
        rows={[
          [
            <strong key="k">Behandlingsansvarlig («kunden»)</strong>,
            s ? (
              <span key="o">
                {s.org.name}
                {s.org.org_nr ? `, org.nr ${orgNr(s.org.org_nr)}` : ""}
              </span>
            ) : (
              <span key="o" className="block min-w-[260px]">
                <Blank label="Virksomhet" />
                <Blank label="Organisasjonsnummer" />
              </span>
            ),
          ],
          [<strong key="d">Databehandler («vi»)</strong>, entityLine(provider)],
        ]}
      />
      {operator && (
        <p>
          {entityLine(operator)} utvikler og drifter løsningen for {provider.name} og er underleverandør etter punkt 8.
        </p>
      )}

      <H2>1. Bakgrunn og formål</H2>
      <p>
        Kunden bruker {brand.name} til dokumentasjon, forvaltning, drift og vedlikehold av bygg. Da behandler vi personopplysninger på vegne av kunden. Avtalen sier hvordan vi skal gjøre det. Ved motstrid går denne avtalen foran vilkårene i spørsmål om
        personopplysninger.
      </p>

      <H2>2. Behandlingen</H2>
      <p>
        Formål, hvilke registrerte og opplysninger det gjelder, hva vi gjør med dem og hvor de lagres, står i <a href="#vedlegg-a">vedlegg A</a>. Vi bruker ikke opplysningene til egne formål, og vi selger eller deler dem aldri med andre enn
        underleverandørene i <a href="#vedlegg-b">vedlegg B</a>.
      </p>

      <H2>3. Kundens instrukser</H2>
      <List>
        <li>Vi behandler opplysningene bare etter kundens dokumenterte instrukser. Denne avtalen, vilkårene og innstillingene kunden gjør i løsningen, er instruksene. Det gjelder også overføring til land utenfor EU/EØS.</li>
        <li>Pålegger loven oss å behandle opplysningene på en annen måte, sier vi fra til kunden først, med mindre loven forbyr det.</li>
        <li>Mener vi at en instruks er i strid med personvernreglene, sier vi straks fra.</li>
        <li>Kunden er ansvarlig for at det er lovlig grunnlag for behandlingen, og for å informere de registrerte.</li>
      </List>

      <H2>4. Taushetsplikt</H2>
      <p>Alle hos oss og hos underleverandørene som har tilgang til opplysningene, har taushetsplikt. Plikten gjelder også etter at avtalen er avsluttet. Tilgangen er begrenset til dem som trenger den for å levere tjenesten.</p>

      <H2 id="sikkerhet">5. Sikkerhet</H2>
      <p>
        Vi gjennomfører tekniske og organisatoriske tiltak som gir et sikkerhetsnivå tilpasset risikoen, slik artikkel 32 krever. Tiltakene står i <a href="#vedlegg-c">vedlegg C</a>. De bygger på en risiko- og sårbarhetsanalyse (ROS) som vi oppdaterer minst én
        gang i året og ved vesentlige endringer. Kunden kan få et sammendrag av analysen.
      </p>

      <H2>6. Brudd på personopplysningssikkerheten</H2>
      <List>
        <li>
          Vi varsler kunden <strong>uten ugrunnet opphold, og senest innen 48 timer</strong>, etter at vi er blitt kjent med et brudd. Varselet går til eierne og administratorene i organisasjonen og til kontakten i vedlegg D.
        </li>
        <li>Varselet sier, så langt vi vet: hva som har skjedd, hvilke typer opplysninger og omtrent hvor mange registrerte det gjelder, sannsynlige konsekvenser og hva vi har gjort og vil gjøre. Det vi ikke vet ennå, ettersender vi.</li>
        <li>Vi hjelper kunden med å melde bruddet til Datatilsynet og, når det trengs, å varsle de registrerte. Kunden har ansvaret for selve meldingen.</li>
        <li>Vi dokumenterer alle brudd, også dem som ikke må meldes.</li>
      </List>

      <H2>7. Hjelp til kunden</H2>
      <List>
        <li>De registrertes rettigheter: vi hjelper kunden med innsyn, retting, sletting, begrensning, dataportabilitet og protester. Mye kan kunden gjøre selv i løsningen. Resten gjør vi på forespørsel.</li>
        <li>Vi hjelper kunden med vurderinger av personvernkonsekvenser (DPIA) og forhåndsdrøftinger med Datatilsynet, med opplysningene vi har.</li>
        <li>Hjelpen er inkludert i abonnementet, så lenge omfanget er rimelig. Større oppdrag avtaler vi pris for på forhånd.</li>
      </List>

      <H2>8. Underleverandører</H2>
      <List>
        <li>Kunden godkjenner underleverandørene i <a href="#vedlegg-b">vedlegg B</a>.</li>
        <li>Vi varsler kunden på e-post minst 30 dager før vi tar i bruk en ny eller bytter en underleverandør. Kunden kan protestere. Finner vi ingen løsning, kan kunden si opp avtalen uten kostnad før endringen gjelder.</li>
        <li>Underleverandørene har skriftlige avtaler med oss som gir minst samme vern som denne avtalen. Vi er ansvarlige overfor kunden for det underleverandørene gjør.</li>
      </List>

      <H2>9. Overføring utenfor EU/EØS</H2>
      <p>{TRANSFER}</p>

      <H2>10. Henvendelser fra andre</H2>
      <p>
        Henvender en registrert seg direkte til oss om innhold kunden har lagt inn, sender vi henvendelsen videre til kunden uten ugrunnet opphold, og svarer ikke selv uten avtale med kunden. Krever en myndighet å få utlevert opplysninger, varsler vi kunden
        først, med mindre loven forbyr det, og gir ikke ut mer enn vi må.
      </p>

      <H2>11. Dokumentasjon og revisjon</H2>
      <List>
        <li>Vi fører protokoll over behandlingen vi gjør for kunden (artikkel 30 nr. 2).</li>
        <li>Kunden får informasjonen som trengs for å vise at avtalen følges.</li>
        <li>
          Kunden, eller en uavhengig revisor med taushetsplikt, kan revidere oss én gang i året med 30 dagers varsel, og ellers etter et brudd. Revisjonen skal ikke gi tilgang til andre kunders data. Kunden dekker egne kostnader. Rapporter og sertifiseringer fra
          underleverandørene (for eksempel ISO 27001 og SOC 2 for Cloudflare) kan brukes i stedet for revisjon hos dem.
        </li>
      </List>

      <H2>12. Varighet, tilbakelevering og sletting</H2>
      <List>
        <li>Avtalen gjelder så lenge vi behandler personopplysninger for kunden.</li>
        <li>Når kundeforholdet avsluttes, kan kunden i 30 dager be om å få dataene levert: originalfilene og registrene i vanlige formater (CSV eller JSON).</li>
        <li>Deretter sletter vi kundens personopplysninger, senest 90 dager etter at avtalen er avsluttet. Sikkerhetskopier overskrives innen 30 dager etter det. Opplysninger vi må beholde etter loven, som fakturagrunnlag, slettes når plikten opphører.</li>
        <li>Kunden får skriftlig bekreftelse når slettingen er gjort, hvis kunden ber om det.</li>
      </List>

      <H2>13. Ansvar</H2>
      <p>Ansvaret følger personvernforordningen artikkel 82. Ellers gjelder ansvarsreglene i vilkårene.</p>

      <H2>14. Endringer</H2>
      <p>
        Endres avtalen, får den nytt versjonsnummer, og vi varsler kunden på e-post minst 30 dager før den gjelder. Vesentlige endringer må godtas av kunden. Endringer som lov eller Datatilsynet krever, gjelder uten godkjenning.
      </p>

      <H2>15. Lovvalg og verneting</H2>
      <p>Avtalen følger norsk rett, med Oslo tingrett som verneting.</p>

      <H2>16. Inngåelse</H2>
      {accepted ? (
        <div className="rounded-xl border border-line bg-panel-2 p-4 print:border-black print:bg-white">
          <p>
            Godtatt elektronisk for <strong>{accepted.org_name}</strong>
            {accepted.org_nr ? ` (org.nr ${orgNr(accepted.org_nr)})` : ""} av <strong>{accepted.signer_name}</strong>
            {accepted.signer_title ? `, ${accepted.signer_title}` : ""}, {accepted.signer_email}, {dateTime(accepted.created_at)}. Databehandler: {accepted.provider}. Versjon {accepted.version}.
          </p>
        </div>
      ) : (
        <>
          <p>
            Avtalen inngås ved at en eier eller administrator i kundens organisasjon godtar den i {brand.name}, eller ved at begge parter signerer. Den som godtar eller signerer, bekrefter at hen kan forplikte virksomheten.
          </p>
          {s?.previous && (
            <p className="print:hidden">
              Kunden godtok versjon {s.previous.version} {dateTime(s.previous.created_at)}. Denne versjonen er ikke godtatt ennå.
            </p>
          )}
          <div className="grid gap-8 pt-2 sm:grid-cols-2 print:grid-cols-2">
            {["For behandlingsansvarlig", `For ${provider.name}`].map((who) => (
              <div key={who}>
                <strong>{who}</strong>
                <Blank label="Sted og dato" />
                <span className="block h-10" />
                <Blank label="Signatur" />
                <Blank label="Navn og stilling" />
              </div>
            ))}
          </div>
        </>
      )}

      <H2 id="vedlegg-a" pageBreak>
        Vedlegg A – Behandlingen
      </H2>
      <Table
        head={["Hva", "Beskrivelse"]}
        rows={[
          [
            <strong key="f">Formål</strong>,
            `Levere ${brand.name} til kunden: lagre og dele dokumenter, hente ut tekst og gjøre den søkbar, la AI lese, oppsummere og sortere innhold, holde portefølje, FDV-register og oppgaver, kjøre agentene kunden har satt opp, og sende innloggingslenker, varsler og rapporter.`,
          ],
          [
            <strong key="r">Registrerte</strong>,
            "Kundens brukere og ansatte, leverandører og håndverkere, beboere, leietakere, styremedlemmer og andre som er nevnt i kundens innhold, og personer som melder fra om feil via QR-koder.",
          ],
          [
            <strong key="o">Opplysninger</strong>,
            "Navn, e-post, telefon, adresse, rolle og firmatilknytning. Det som står i dokumenter, bilder, oppgaver, avviksmeldinger og samtaler med agentene. Innloggingsdata (tidspunkt, innloggingsmåte, IP-adresse) og aktivitetslogg.",
          ],
          [
            <strong key="s">Særlige kategorier</strong>,
            "Tjenesten er ikke laget for opplysninger etter artikkel 9 og 10 (for eksempel helse eller straffedommer), og kunden skal ikke legge inn slike med vilje. Havner det slike opplysninger i et dokument, behandles de med de samme tiltakene.",
          ],
          [<strong key="b">Behandling</strong>, "Lagring, tekstuttrekk, indeksering for søk (ord og mening), AI-lesing og -oppsummering, visning, deling og utsending som kunden starter, sikkerhetskopi og sletting."],
          [
            <strong key="l">Lagringssted</strong>,
            "Database og filer ligger hos Cloudflare, i regionen Øst-Europa (EEUR). Trafikk og beregning skjer i Cloudflares nærmeste datasenter. Tekst som sendes til AI-modellen, behandles hos Anthropic i USA (se vedlegg B).",
          ],
          [<strong key="v">Varighet</strong>, "Løpende, så lenge kundeforholdet varer, og deretter til opplysningene er slettet etter punkt 12."],
        ]}
      />

      <H2 id="vedlegg-b">Vedlegg B – Underleverandører</H2>
      <Subprocessors profile={profile} />
      <p>Brønnøysundregistrene og Kartverket brukes til å slå opp offentlige opplysninger om virksomheter, adresser og kart. De får ikke kundens innhold, og er ikke underleverandører.</p>

      <H2 id="vedlegg-c" pageBreak>
        Vedlegg C – Sikkerhetstiltak
      </H2>
      <H3>Tilgang</H3>
      <List>
        <li>Innlogging uten passord: engangslenke på e-post som utløper etter 15 minutter og bare lagres som hash{profile.vipps ? ", eller Vipps og LAFT ID" : ""}. Antall forsøk er begrenset.</li>
        <li>Økter utløper etter 30 dager. Innloggingsmåte, tidspunkt og IP-adresse registreres per økt, og kontoer kan sperres.</li>
        <li>Roller (eier, administrator, medlem), lesetilgang, sluttdato og avgrensning til utvalgte eiendommer og bygg.</li>
        <li>Kundestøtte er en navngitt liste med personer. Når kundestøtte logger inn som en bruker, er økten merket, logget og varer i høyst to timer.</li>
      </List>
      <H3>Skille mellom kunder</H3>
      <List>
        <li>Alle data er merket med organisasjonen, og hver forespørsel og databasespørring sjekker den og at brukeren er medlem.</li>
        <li>Søkeindeksen har et eget område per organisasjon, og hvert treff kontrolleres mot databasen før det vises.</li>
        <li>Automatiske tester prøver å nå andre kunders data gjennom alle endepunkter, og leser koden etter spørringer som mangler skillet. Testene kjøres før hver oppdatering.</li>
      </List>
      <H3>Kryptering</H3>
      <List>
        <li>All trafikk går over TLS (HTTPS med HSTS).</li>
        <li>Database og filer er kryptert når de lagres (AES-256 hos Cloudflare).</li>
        <li>Tilgangsnøkler til tredjeparter er i tillegg kryptert med egen nøkkel (AES-GCM).</li>
        <li>Varsler fra Stripe og Resend godtas bare med gyldig signatur.</li>
      </List>
      <H3>Applikasjonen</H3>
      <List>
        <li>Øktkapselen kan ikke leses av skript (HttpOnly, Secure, SameSite). Alle endringer krever en egen header som vern mot CSRF.</li>
        <li>Opplastede filer får filtype fra filnavnet. Bare PDF, bilder og ren tekst vises i nettleseren. Alt annet lastes ned, i en sandkasse.</li>
        <li>Sider som agentene lager, kjøres i en sandkasse uten nettverkstilgang, og endringer de foreslår, må bekreftes av brukeren.</li>
      </List>
      <H3>Kunstig intelligens</H3>
      <List>
        <li>Agentene ser bare data i organisasjonen, og bare med verktøyene kunden har gitt dem. Alle endringer de gjør, logges.</li>
        <li>Innhold fra dokumenter, filer og nettet behandles som data, ikke som instrukser. Agentene kan bare sende e-post til medlemmer og varslingslisten.</li>
        <li>AI-leverandørene bruker ikke dataene til å trene modellene sine.</li>
        <li>Kunden kan sette et tak for AI-forbruket per måned.</li>
      </List>
      <H3>Logging, drift og gjenoppretting</H3>
      <List>
        <li>Endringer i organisasjonen logges i aktivitetsloggen. Feil og driftshendelser logges hos Cloudflare.</li>
        <li>Tjenesten kjører i Cloudflares globale nett med vern mot tjenestenektangrep (DDoS).</li>
        <li>Databasen kan gjenopprettes til et hvilket som helst tidspunkt de siste 30 dagene. Filene lagres med redundans hos Cloudflare.</li>
      </List>
      <H3>Organisatorisk</H3>
      <List>
        <li>Alle med tilgang har taushetsplikt. Tilgang til produksjon er begrenset til navngitte personer, og kontoene har tofaktorinnlogging.</li>
        <li>Risiko- og sårbarhetsanalyse minst én gang i året og ved vesentlige endringer.</li>
        <li>Skriftlig rutine for å håndtere og varsle brudd (punkt 6).</li>
      </List>

      <H2 id="vedlegg-d">Vedlegg D – Kontakt</H2>
      <Table
        head={["", "Kontakt"]}
        rows={[
          [<strong key="k">Kunden</strong>, accepted ? `${accepted.signer_name}, ${accepted.signer_email}, og eierne og administratorene i organisasjonen` : "Eierne og administratorene i organisasjonen i løsningen"],
          [<strong key="d">Databehandler</strong>, <Mail key="m" to={provider.email} />],
        ]}
      />
    </LegalShell>
  );
}

/** Lenkene i bunnen av offentlige sider */
export function LegalLinks({ className }: { className?: string }) {
  return (
    <span className={cn("flex flex-wrap gap-x-4 gap-y-1", className)}>
      {LEGAL_LINKS.map((l) => (
        <Link key={l.to} to={l.to} className="hover:text-ink">
          {l.label}
        </Link>
      ))}
    </span>
  );
}
