import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import {
  ArrowRight,
  BellRing,
  Box,
  Building2,
  CalendarClock,
  Check,
  ChevronDown,
  CircleCheck,
  ClipboardList,
  FileSearch,
  FileText,
  FolderInput,
  FolderTree,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Mail,
  MessageSquareText,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Truck,
  Upload,
  Wrench,
} from "lucide-react";
import { Logo } from "@/components/domain";
import { cn, Input, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useBrand } from "@/lib/brand";
import { formatOrgNr } from "@/lib/format";
import { KOMMUNE_FEATURES, PLANS, SELF_SERVE_PLAN_IDS } from "@shared/types";
import { SUPPLIER_PORTAL } from "@shared/features";
import type { Brand } from "@shared/brand";
import { LegalLinks } from "./legal";

/** Merkevarene som har egen forside. De andre går rett til innloggingen. */
export function hasLanding(brand: Brand): boolean {
  return brand.id === "plank" || brand.id === "naeringsmappa";
}

const CONTACT = "hei@mappa.laft.io";
const ORGNR_KEY = "plank-orgnr";
const INTENT_KEY = "plank-intent";

function remember(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    /* ignorer */
  }
}

const kr = (n: number) => `${n.toLocaleString("nb-NO")} kr`;

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  useEffect(() => {
    const q = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!q) return;
    const on = () => setReduced(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** Går gjennom stegene i en animasjon, venter litt på slutten og begynner på nytt */
function useSteps(count: number, stepMs: number, holdMs: number) {
  const reduced = usePrefersReducedMotion();
  const [step, setStep] = useState(reduced ? count : 0);
  useEffect(() => {
    if (reduced) {
      setStep(count);
      return;
    }
    const t = setTimeout(() => setStep((s) => (s >= count ? 0 : s + 1)), step >= count ? holdMs : step === 0 ? 700 : stepMs);
    return () => clearTimeout(t);
  }, [step, count, stepMs, holdMs, reduced]);
  return step;
}

export function LandingPage() {
  const brand = useBrand();
  useEffect(() => {
    document.title = brand.id === "naeringsmappa" ? "Næringsmappa – dokumentarkivet for næringseiendom" : "Plank – AI-arbeidsflaten for FDV";
    return () => {
      document.title = brand.name;
    };
  }, [brand]);
  if (!hasLanding(brand)) return <Navigate to="/login" replace />;
  return brand.id === "naeringsmappa" ? <NaeringsmappaLanding /> : <PlankLanding />;
}

// ─── Felles byggeklosser ─────────────────────────────────────────────────────

function Shell({ children, nav }: { children: ReactNode; nav: { href: string; label: string }[] }) {
  const [scrolled, setScrolled] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const on = () => setScrolled(el.scrollTop > 8);
    on();
    el.addEventListener("scroll", on, { passive: true });
    return () => el.removeEventListener("scroll", on);
  }, []);
  return (
    <div ref={scroller} className="h-full overflow-y-auto scroll-smooth bg-bg text-ink" id="landing-scroll">
      <header className={cn("sticky top-0 z-30 transition-colors", scrolled ? "border-b border-line bg-bg/85 backdrop-blur-md" : "border-b border-transparent")}>
        <div className="mx-auto flex h-16 max-w-[1180px] items-center gap-6 px-5 sm:px-8">
          <Link to="/" className="shrink-0">
            <Logo />
          </Link>
          <nav className="hidden flex-1 items-center gap-1 lg:flex">
            {nav.map((n) => (
              <a key={n.href} href={n.href} className="rounded-lg px-3 py-1.5 text-[14px] text-ink-2 hover:bg-panel-2 hover:text-ink">
                {n.label}
              </a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Link to="/login" className="rounded-lg px-3 py-1.5 text-[14px] font-medium text-ink-2 hover:text-ink">
              Logg inn
            </Link>
            <Link
              to="/login"
              className="hidden h-9 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-[14px] font-medium text-accent-ink shadow-sm hover:bg-accent-hover sm:inline-flex"
            >
              Kom i gang
              <ArrowRight className="size-3.5" />
            </Link>
          </div>
        </div>
      </header>
      <main>{children}</main>
    </div>
  );
}

function Section({ id, kicker, title, lead, children, className, center }: { id?: string; kicker?: string; title: ReactNode; lead?: ReactNode; children?: ReactNode; className?: string; center?: boolean }) {
  return (
    <section id={id} className={cn("scroll-mt-20 px-5 py-20 sm:px-8 sm:py-28", className)}>
      <div className="mx-auto max-w-[1180px]">
        <div className={cn("max-w-[720px]", center && "mx-auto text-center")}>
          {kicker && <p className="text-[13px] font-semibold tracking-[0.08em] text-accent uppercase">{kicker}</p>}
          <h2 className="mt-3 text-[32px] leading-[1.1] font-semibold tracking-[-0.03em] text-balance sm:text-[44px]">{title}</h2>
          {lead && <p className="mt-5 text-[17px] leading-relaxed text-pretty text-ink-2 sm:text-[18.5px]">{lead}</p>}
        </div>
        {children}
      </div>
    </section>
  );
}

function PrimaryLink({ to, children, onClick, className }: { to: string; children: ReactNode; onClick?: () => void; className?: string }) {
  return (
    <Link
      to={to}
      onClick={onClick}
      className={cn(
        "inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-6 text-[15.5px] font-semibold text-accent-ink shadow-[0_6px_20px_-6px_var(--accent)] transition hover:bg-accent-hover",
        className,
      )}
    >
      {children}
    </Link>
  );
}

function Pain({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="rounded-2xl border border-line bg-panel p-6">
      <div className="flex size-10 items-center justify-center rounded-xl bg-bad-soft text-bad">{icon}</div>
      <h3 className="mt-4 text-[17px] font-semibold tracking-tight">{title}</h3>
      <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{body}</p>
    </div>
  );
}

function StepCard({ n, icon, title, body }: { n: number; icon: ReactNode; title: string; body: string }) {
  return (
    <div className="relative rounded-2xl border border-line bg-panel p-6">
      <div className="flex items-center gap-3">
        <span className="flex size-8 items-center justify-center rounded-full bg-accent text-[14px] font-semibold text-accent-ink">{n}</span>
        <span className="text-accent">{icon}</span>
      </div>
      <h3 className="mt-5 text-[18px] font-semibold tracking-tight">{title}</h3>
      <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{body}</p>
    </div>
  );
}

function Feature({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="group rounded-2xl border border-line bg-panel p-6 transition hover:border-line-strong hover:shadow-card">
      <div className="flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent">{icon}</div>
      <h3 className="mt-4 text-[16.5px] font-semibold tracking-tight">{title}</h3>
      <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">{body}</p>
    </div>
  );
}

function TrustRow({ items }: { items: string[] }) {
  return (
    <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[13.5px] text-ink-2">
      {items.map((t) => (
        <li key={t} className="flex items-center gap-1.5">
          <Check className="size-4 text-ok" />
          {t}
        </li>
      ))}
    </ul>
  );
}

function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="mx-auto mt-12 max-w-[820px] divide-y divide-line rounded-2xl border border-line bg-panel">
      {items.map((item, i) => (
        <div key={item.q}>
          <button
            type="button"
            onClick={() => setOpen(open === i ? null : i)}
            className="flex w-full items-center gap-4 px-6 py-5 text-left"
            aria-expanded={open === i}
          >
            <span className="flex-1 text-[16px] font-semibold tracking-tight">{item.q}</span>
            <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform", open === i && "rotate-180")} />
          </button>
          {open === i && <div className="-mt-1 px-6 pb-6 text-[15px] leading-relaxed text-ink-2">{item.a}</div>}
        </div>
      ))}
    </div>
  );
}

function Pricing() {
  const popular = "standard";
  return (
    <div className="mt-12 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {SELF_SERVE_PLAN_IDS.map((id) => {
        const p = PLANS[id];
        const hot = id === popular;
        return (
          <div key={id} className={cn("relative flex flex-col rounded-2xl border bg-panel p-7", hot ? "border-accent shadow-[0_10px_40px_-12px_var(--accent)]" : "border-line")}>
            {hot && <span className="absolute -top-3 left-7 rounded-full bg-accent px-2.5 py-0.5 text-[12px] font-semibold text-accent-ink">Mest valgt</span>}
            <h3 className="text-[18px] font-semibold">{p.name}</h3>
            <p className="mt-1 text-[14px] text-ink-2">{p.blurb}</p>
            <div className="mt-6 flex items-baseline gap-1.5">
              <span className="text-[40px] leading-none font-semibold tracking-tight">{kr(p.priceNok)}</span>
              <span className="text-[14px] text-muted">/mnd</span>
            </div>
            <p className="mt-1.5 text-[13px] text-muted">inkl. mva. Eller {kr(Math.round(p.yearNok / 12))}/mnd betalt årlig.</p>
            <ul className="mt-6 flex-1 space-y-2.5 text-[14.5px]">
              <li className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-ok" />
                Opptil {p.buildings} bygg
              </li>
              <li className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-ok" />
                AI-bruk for {kr(p.includedAiNok)} inkludert hver måned
              </li>
              <li className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-ok" />
                {SUPPLIER_PORTAL ? "Ubegrenset med brukere og leverandører" : "Ubegrenset med brukere"}
              </li>
              <li className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-ok" />
                Alle agenter og funksjoner
              </li>
            </ul>
            <Link
              to="/login"
              className={cn(
                "mt-7 inline-flex h-11 items-center justify-center rounded-xl text-[15px] font-semibold transition",
                hot ? "bg-accent text-accent-ink hover:bg-accent-hover" : "border border-line-strong bg-panel hover:bg-panel-2",
              )}
            >
              Start gratis
            </Link>
          </div>
        );
      })}
      <KommuneCard />
      <p className="text-[14px] text-ink-2 md:col-span-2 xl:col-span-4">
        Alle starter gratis: AI-en leser de 25 første dokumentene uten at du trenger kort. Flere enn {PLANS.pro.buildings} bygg eller rammeavtale?{" "}
        <a href={`mailto:${CONTACT}`} className="font-medium text-accent underline-offset-2 hover:underline">
          Ta kontakt
        </a>
        , så finner vi en pris som passer.
      </p>
    </div>
  );
}

const KOMMUNE_MAIL = `mailto:${CONTACT}?subject=${encodeURIComponent("Kommunepakke")}&body=${encodeURIComponent("Kommune og org.nr.:\nOmtrent antall bygg:\nKontaktperson og telefon:\n")}`;

function KommuneCard() {
  const p = PLANS.kommune;
  return (
    <div className="relative flex flex-col rounded-2xl border border-ink/80 bg-ink p-7 text-panel">
      <span className="absolute -top-3 left-7 rounded-full bg-panel px-2.5 py-0.5 text-[12px] font-semibold text-ink">Offentlig sektor</span>
      <h3 className="flex items-center gap-2 text-[18px] font-semibold">
        <Landmark className="size-4.5" />
        {p.name}
      </h3>
      <p className="mt-1 text-[14px] text-panel/75">{p.blurb}</p>
      <div className="mt-6 text-[30px] leading-[40px] font-semibold tracking-tight">Pris etter avtale</div>
      <p className="mt-1.5 text-[13px] text-panel/60">Etter antall bygg og hvor mye agentene skal gjøre.</p>
      <ul className="mt-6 flex-1 space-y-2.5 text-[14.5px]">
        {KOMMUNE_FEATURES.map((f) => (
          <li key={f} className="flex gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-accent" />
            {f}
          </li>
        ))}
      </ul>
      <a
        href={KOMMUNE_MAIL}
        className="mt-7 inline-flex h-11 items-center justify-center rounded-xl bg-panel text-[15px] font-semibold text-ink transition hover:bg-panel-2"
      >
        Ta kontakt
      </a>
    </div>
  );
}

function SuppliersBand() {
  return (
    <Section
      id="leverandorer"
      kicker="Leverandører"
      title="Leverandørene legger inn dokumentasjonen selv."
      lead="Inviter rørleggeren, elektrikeren og entreprenøren. De drar filene rett inn i riktig bygg, og dokumentene havner i arkivet deres med en gang. Leverandøren ser bare byggene og det de selv har lagt inn."
    >
      <div className="mt-12 grid items-center gap-10 lg:grid-cols-[1fr_1.1fr]">
        <ul className="space-y-5">
          {[
            ["Ingen e-post med vedlegg", "Slutt på å jage samsvarserklæringer og FDV-permer etter overlevering. Leverandøren laster opp selv."],
            ["Riktig sted med en gang", "Leverandøren velger bygg, og dokumentet er merket med hvem som la det inn."],
            ["Gratis for leverandøren", "Ett firma kan jobbe for mange kunder, og kollegene deler oversikten."],
          ].map(([t, b]) => (
            <li key={t} className="flex gap-3.5">
              <CircleCheck className="mt-0.5 size-5 shrink-0 text-accent" />
              <div>
                <div className="text-[16px] font-semibold">{t}</div>
                <div className="mt-1 text-[15px] leading-relaxed text-ink-2">{b}</div>
              </div>
            </li>
          ))}
          <li>
            <Link to="/login?next=/leverandor" className="inline-flex items-center gap-1.5 text-[15px] font-medium text-accent hover:underline">
              Er du leverandør? Legg inn dokumentasjon her
              <ArrowRight className="size-4" />
            </Link>
          </li>
        </ul>
        <SupplierMock />
      </div>
    </Section>
  );
}

function SupplierMock() {
  const step = useSteps(4, 900, 2600);
  const files = [
    { name: "FDV elanlegg Blokk A.pdf", size: "4,2 MB" },
    { name: "Samsvarserklæring el.pdf", size: "310 kB" },
    { name: "Koblingsskjema hovedtavle.pdf", size: "1,1 MB" },
  ];
  return (
    <div className="rounded-2xl border border-line bg-panel p-5 shadow-card">
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <Truck className="size-4" />
        Elektro Øst AS · leverandør
      </div>
      <div className="mt-3 text-[18px] font-semibold">Storgata borettslag</div>
      <div className="mt-4 flex items-center gap-2 rounded-xl border border-line-strong px-3 py-2.5 text-[14px]">
        <Building2 className="size-4 text-accent" />
        <span className="flex-1">Blokk A · Storgata 1</span>
        <span className="rounded-md bg-panel-2 px-2 py-0.5 text-[12px] text-muted">FDV-dokumentasjon</span>
      </div>
      <div className={cn("mt-3 flex flex-col items-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors", step === 0 ? "border-accent bg-accent-soft" : "border-line")}>
        <Upload className="size-5 text-muted" />
        <div className="mt-1.5 text-[14px] font-medium">Slipp filene her</div>
      </div>
      <ul className="mt-3 space-y-1.5">
        {files.map((f, i) => {
          const done = step > i + 1;
          const sending = step === i + 1;
          if (step === 0) return null;
          return (
            <li key={f.name} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-[13px]">
              <FileText className="size-4 text-muted" />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {done ? (
                <span className="flex items-center gap-1 text-ok">
                  <Check className="size-3.5" />
                  Lagt inn
                </span>
              ) : (
                <span className="h-1.5 w-20 overflow-hidden rounded-full bg-panel-2">
                  <span className={cn("block h-full rounded-full bg-accent transition-[width] duration-700", sending ? "w-3/4" : "w-0")} />
                </span>
              )}
              <span className="w-14 text-right text-muted">{f.size}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function FinalCta({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <section className="px-5 pb-24 sm:px-8">
      <div className="mx-auto max-w-[1180px] overflow-hidden rounded-[28px] border border-line bg-panel px-6 py-16 text-center sm:px-12 sm:py-20">
        <h2 className="mx-auto max-w-[760px] text-[32px] leading-[1.1] font-semibold tracking-[-0.03em] text-balance sm:text-[46px]">{title}</h2>
        <p className="mx-auto mt-5 max-w-[620px] text-[17px] leading-relaxed text-ink-2">{lead}</p>
        <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">{children}</div>
      </div>
    </section>
  );
}

function Footer({ lines }: { lines: string[] }) {
  return (
    <footer className="border-t border-line px-5 py-10 sm:px-8">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-6 sm:flex-row sm:items-center">
        <Logo />
        <div className="text-[13px] leading-relaxed text-muted sm:ml-4">
          {lines.map((l) => (
            <div key={l}>{l}</div>
          ))}
          <LegalLinks className="mt-2" />
        </div>
        <div className="flex gap-5 text-[13.5px] text-ink-2 sm:ml-auto">
          <Link to="/login" className="hover:text-ink">
            Logg inn
          </Link>
          {SUPPLIER_PORTAL && (
            <Link to="/login?next=/leverandor" className="hover:text-ink">
              For leverandører
            </Link>
          )}
          <a href={`mailto:${CONTACT}`} className="hover:text-ink">
            Kontakt
          </a>
        </div>
      </div>
    </footer>
  );
}

// ─── Plank ───────────────────────────────────────────────────────────────────

function PlankLanding() {
  return (
    <Shell
      nav={[
        { href: "#slik", label: "Slik virker det" },
        { href: "#funksjoner", label: "Funksjoner" },
        ...(SUPPLIER_PORTAL ? [{ href: "#leverandorer", label: "Leverandører" }] : []),
        { href: "#priser", label: "Priser" },
        { href: "#sporsmal", label: "Spørsmål" },
      ]}
    >
      <section className="relative overflow-hidden px-5 pt-14 pb-16 sm:px-8 sm:pt-20 sm:pb-24">
        <div className="pointer-events-none absolute inset-x-0 top-0 -z-0 h-[560px] bg-[radial-gradient(60%_60%_at_50%_0%,var(--accent-soft),transparent)]" />
        <div className="relative mx-auto max-w-[1180px]">
          <div className="mx-auto max-w-[860px] text-center">
            <p className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1 text-[13px] font-medium text-ink-2">
              <Sparkles className="size-3.5 text-accent" />
              AI-arbeidsflaten for forvaltning, drift og vedlikehold
            </p>
            <h1 className="mt-6 text-[40px] leading-[1.04] font-semibold tracking-[-0.035em] text-balance sm:text-[64px]">
              Agenten som har lest <span className="text-accent">all FDV-dokumentasjonen</span> din.
            </h1>
            <p className="mx-auto mt-6 max-w-[680px] text-[17.5px] leading-relaxed text-pretty text-ink-2 sm:text-[19.5px]">
              Plank samler permene, PDF-ene og BIM-modellene for hver eiendom og leser alt. Spør om hva som helst og få svar med kilde. Agentene følger opp service, garantier og avvik, så
              ingenting går i glemmeboka.
            </p>
            <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <PrimaryLink to="/login">
                Kom i gang gratis
                <ArrowRight className="size-4" />
              </PrimaryLink>
              <a href="#demo" className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-line-strong bg-panel px-6 text-[15.5px] font-semibold hover:bg-panel-2">
                Prøv med demodata
              </a>
            </div>
            <div className="flex justify-center">
              <TrustRow items={["Gratis å starte, uten kort", "Inne på under ett minutt", "Henter bygg fra Boligmappa"]} />
            </div>
          </div>
          <div className="mt-14 sm:mt-16">
            <WorkspaceMock />
          </div>
        </div>
      </section>

      <Section
        kicker="Problemet"
        title="Dokumentasjonen finnes. Den er bare umulig å bruke."
        lead="Hvert bygg har hundrevis av dokumenter. Når noe skal skiftes, kontrolleres eller repareres, begynner letingen."
        className="bg-panel-2/60"
      >
        <div className="mt-12 grid gap-4 md:grid-cols-3">
          <Pain
            icon={<FolderTree className="size-5" />}
            title="Den ligger overalt"
            body="Permer i kjelleren, PDF-er i e-posten, mapper i Boligmappa, på Teams og på en gammel server. Ingen vet hva som er nyest."
          />
          <Pain
            icon={<CalendarClock className="size-5" />}
            title="Fristene glipper"
            body="Filtre byttes for sent, garantier går ut og kontrollrapporter blir liggende ulest. Det koster, og det merkes først når noe går galt."
          />
          <Pain
            icon={<FolderInput className="size-5" />}
            title="Overleveringen er kaos"
            body="Entreprenøren leverer 900 filer i en zip. Noen skal sortere dem, finne komponentene og legge inn serviceintervallene. Det blir sjelden gjort."
          />
        </div>
      </Section>

      <Section id="slik" kicker="Slik virker det" title="Fra perm til svar på tre steg." lead="Du trenger ikke rydde først. Det er det Plank er til for.">
        <div className="mt-12 grid gap-4 md:grid-cols-3">
          <StepCard
            n={1}
            icon={<Upload className="size-5" />}
            title="Hent eller slipp inn"
            body="Skriv organisasjonsnummeret, så henter vi byggene og dokumentene fra Boligmappa. Eller dra inn mapper med PDF-er, tegninger og IFC-modeller."
          />
          <StepCard
            n={2}
            icon={<FileSearch className="size-5" />}
            title="AI-en leser alt"
            body="Hvert dokument blir lest, oppsummert og sortert på bygg og type. Komponenter, leverandører, garantier og serviceintervaller havner i FDV-registeret."
          />
          <StepCard
            n={3}
            icon={<Sparkles className="size-5" />}
            title="Agentene jobber"
            body="Spør og få svar med kilde. Agentene følger opp frister, lager oppgaver og skriver rapporter på fast tid, uten at du må be om det."
          />
        </div>
      </Section>

      <CursorSection />

      <Section
        id="funksjoner"
        kicker="Funksjoner"
        title="Alt du trenger for å holde orden på byggene."
        lead="Én arbeidsflate for hele porteføljen, fra eiendom til rom."
        className="bg-panel-2/60"
      >
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Feature icon={<FileText className="size-5" />} title="Dokumentarkiv som leser selv" body="Søk i hele teksten i alle dokumenter. Hvert dokument får sammendrag, type og plassering, og havner i riktig mappe." />
          <Feature icon={<Wrench className="size-5" />} title="FDV-register" body="Komponenter, fabrikat, leverandør, garanti og serviceintervall, hentet rett fra dokumentasjonen og koblet til bygg og rom." />
          <Feature icon={<BellRing className="size-5" />} title="Agenter på timeplan" body="«Hver mandag: hva forfaller denne måneden?» Vedlikeholdsplanleggeren, dokumentkontrolløren og avviksmottaket jobber mens du gjør noe annet." />
          <Feature icon={<Box className="size-5" />} title="BIM i nettleseren" body="Åpne IFC-modellen uten ekstra programvare. Etasjer og rom hentes inn, og agenten kan svare på spørsmål om modellen." />
          <Feature icon={<LayoutDashboard className="size-5" />} title="Egne sider med levende data" body="Be agenten om en servicestatus, en garantioversikt eller en rapport til styret. Siden oppdaterer seg selv og kan deles med en lenke." />
          <Feature icon={<ClipboardList className="size-5" />} title="Oppgaver og avvik" body="Avvik blir til oppgaver med ansvarlig og frist. Agenten foreslår hva som bør gjøres, og hvilket dokument som gjelder." />
          <Feature icon={<Share2 className="size-5" />} title="Del med styret og leietakere" body="Del et dokument eller en hel mappe med en lenke. Mottakeren trenger ingen konto." />
          <Feature icon={<KeyRound className="size-5" />} title="Tilgang per bygg" body="Gi kolleger og innleide tilgang til hele porteføljen eller bare til byggene de jobber med, med lesetilgang og sluttdato." />
          <Feature icon={<ShieldCheck className="size-5" />} title="Full sporbarhet" body="Alt agentene gjør, blir logget. Du ser hva som ble endret, når og av hvem." />
        </div>
      </Section>

      {SUPPLIER_PORTAL && <SuppliersBand />}

      <DemoBand />

      <Section id="priser" kicker="Priser" title="Enkel pris per portefølje." lead="Velg etter hvor mange bygg dere har. Alle funksjoner er med i alle planer." center className="bg-panel-2/60">
        <Pricing />
      </Section>

      <Section id="sporsmal" kicker="Spørsmål" title="Det folk lurer på." center>
        <Faq
          items={[
            {
              q: "Må vi bytte ut systemene vi har?",
              a: "Nei. Plank kan stå ved siden av det dere bruker i dag. Byggene og dokumentene kan hentes fra Boligmappa, og alt annet kan dras rett inn. Mange starter med ett bygg for å se hva AI-en finner.",
            },
            {
              q: "Hvor sikre er svarene?",
              a: "Agenten svarer ut fra dokumentene deres og viser hvilke dokumenter svaret bygger på, så du kan sjekke selv. Finner den ikke svaret, sier den det i stedet for å gjette.",
            },
            {
              q: "Hva skjer med dataene våre?",
              a: "Dere eier dataene, og kan laste ned dokumentene når dere vil. Dokumentene brukes ikke til å trene AI-modeller. Tilgangen styres per eiendom og bygg, og alt som endres, blir logget.",
            },
            ...(SUPPLIER_PORTAL
              ? [
                  {
                    q: "Kan leverandører laste opp?",
                    a: "Ja. Inviter dem med e-post, eller la dem be om tilgang med organisasjonsnummeret deres. De ser bare byggene og det de selv har lagt inn, og det er gratis for dem.",
                  },
                ]
              : []),
            {
              q: "Hva koster det å prøve?",
              a: "Ingenting. AI-en leser de 25 første dokumentene gratis, og du trenger ikke legge inn kort. Når dere vil ha med alt, velger dere plan etter antall bygg.",
            },
            {
              q: "Fungerer det med BIM og IFC?",
              a: "Ja. Last opp IFC-filen, så åpnes modellen i nettleseren. Etasjer og rom hentes inn, og agenten kan spørre modellen om for eksempel areal og romtyper.",
            },
          ]}
        />
      </Section>

      <FinalCta title="Gi byggene en agent som har lest alt." lead="Start med ett bygg. Om ti minutter vet du mer om det enn du gjorde i fjor.">
        <PrimaryLink to="/login">
          Kom i gang gratis
          <ArrowRight className="size-4" />
        </PrimaryLink>
        <a href="#demo" className="inline-flex h-12 items-center justify-center rounded-xl px-5 text-[15.5px] font-semibold text-ink-2 hover:text-ink">
          eller prøv med demodata
        </a>
      </FinalCta>
      <Footer lines={[`© ${new Date().getFullYear()} Plank · Vixon`, "AI-arbeidsflaten for forvaltning, drift og vedlikehold"]} />
    </Shell>
  );
}

/** Arbeidsflaten i miniatyr: portefølje til venstre, dokument i midten, agent til høyre */
function WorkspaceMock() {
  const step = useSteps(6, 1100, 4200);
  const tools = [
    { icon: <Search className="size-3.5" />, text: "Søker i dokumenter etter «filterbytte»", meta: "3 treff" },
    { icon: <FileText className="size-3.5" />, text: "Leser Nordluft NL-4000 – FDV-instruks", meta: "s. 14" },
    { icon: <Wrench className="size-3.5" />, text: "Henter serviceloggen for aggregatet", meta: "" },
  ];
  return (
    <div className="mx-auto max-w-[1120px] overflow-hidden rounded-2xl border border-line-strong bg-panel shadow-[0_30px_80px_-30px_rgb(29_27_24/0.35)]">
      <div className="flex h-10 items-center gap-2 border-b border-line bg-panel-2 px-4">
        <span className="size-3 rounded-full bg-[#ec6a5e]" />
        <span className="size-3 rounded-full bg-[#f4bf4f]" />
        <span className="size-3 rounded-full bg-[#61c554]" />
        <span className="ml-3 truncate text-[12.5px] text-muted">Plank · Storgata eiendom · Hovedbygg</span>
      </div>
      <div className="grid min-h-[440px] md:grid-cols-[200px_1fr_330px] lg:grid-cols-[220px_1fr_360px]">
        <aside className="hidden border-r border-line bg-panel p-3 text-[13px] md:block">
          <div className="mb-2 px-2 text-[11px] font-semibold tracking-wide text-muted uppercase">Portefølje</div>
          {[
            { t: "Storgata eiendom", d: 0, icon: <Landmark className="size-3.5" /> },
            { t: "Hovedbygg", d: 1, icon: <Building2 className="size-3.5" />, active: true },
            { t: "Teknisk rom", d: 2, icon: <Wrench className="size-3.5" /> },
            { t: "1. etasje", d: 2, icon: <Box className="size-3.5" /> },
            { t: "2. etasje", d: 2, icon: <Box className="size-3.5" /> },
            { t: "Lager", d: 1, icon: <Building2 className="size-3.5" /> },
            { t: "Parkveien 4", d: 0, icon: <Landmark className="size-3.5" /> },
          ].map((r) => (
            <div key={r.t} className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 text-ink-2", r.active && "bg-panel-2 font-medium text-ink")} style={{ paddingLeft: 8 + r.d * 14 }}>
              <span className="text-muted">{r.icon}</span>
              {r.t}
            </div>
          ))}
          <div className="mt-4 mb-2 px-2 text-[11px] font-semibold tracking-wide text-muted uppercase">Agenter</div>
          {["FDV-assistent", "Vedlikeholdsplanlegger", "Dokumentkontrollør"].map((a) => (
            <div key={a} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-ink-2">
              <span className="size-1.5 rounded-full bg-ok" />
              {a}
            </div>
          ))}
        </aside>
        <div className="hidden border-r border-line bg-bg p-5 md:block">
          <div className="flex items-center gap-2 text-[12.5px] text-muted">
            <FileText className="size-3.5" />
            Nordluft NL-4000 – Drifts- og vedlikeholdsinstruks.pdf
          </div>
          <div className="mt-4 rounded-xl border border-line bg-panel p-6 shadow-sm">
            <div className="text-[11px] font-semibold tracking-wide text-muted uppercase">6 Vedlikehold</div>
            <div className="mt-2 text-[15px] font-semibold">6.3 Filter</div>
            <div className="mt-3 space-y-2">
              <div className="h-2 w-11/12 rounded bg-panel-3" />
              <div className="h-2 w-10/12 rounded bg-panel-3" />
            </div>
            <p
              className={cn(
                "mt-3 rounded-md px-1.5 py-1 text-[13px] leading-relaxed transition-colors duration-500",
                step >= 3 ? "bg-[color-mix(in_srgb,var(--warn)_22%,transparent)] text-ink" : "text-ink-2",
              )}
            >
              Filter i til- og avtrekk skal skiftes hver 6. måned, eller når trykkfallet over filteret overstiger 150 Pa.
            </p>
            <div className="mt-3 space-y-2">
              <div className="h-2 w-full rounded bg-panel-3" />
              <div className="h-2 w-9/12 rounded bg-panel-3" />
              <div className="h-2 w-10/12 rounded bg-panel-3" />
            </div>
            <div className="mt-5 text-[15px] font-semibold">6.4 Vifter og motor</div>
            <div className="mt-3 space-y-2">
              <div className="h-2 w-11/12 rounded bg-panel-3" />
              <div className="h-2 w-8/12 rounded bg-panel-3" />
            </div>
          </div>
        </div>
        <div className="flex flex-col bg-panel p-4">
          <div className="flex items-center gap-2 text-[13px] font-medium">
            <span className="flex size-6 items-center justify-center rounded-md bg-accent-soft text-accent">
              <Sparkles className="size-3.5" />
            </span>
            FDV-assistent
            <span className="ml-auto rounded-md bg-panel-2 px-1.5 py-0.5 text-[11px] text-muted">Hovedbygg</span>
          </div>
          <div className={cn("mt-4 ml-auto max-w-[90%] rounded-2xl rounded-tr-md bg-panel-2 px-3.5 py-2.5 text-[13.5px] transition-opacity duration-300", step >= 1 ? "opacity-100" : "opacity-0")}>
            Når må filteret i ventilasjonsaggregatet byttes?
          </div>
          <div className="mt-3 space-y-1.5">
            {tools.map((t, i) => (
              <div
                key={t.text}
                className={cn(
                  "flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-[12px] text-ink-2 transition-all duration-300",
                  step >= i + 2 ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0",
                )}
              >
                <span className="text-muted">{step === i + 2 ? <Spinner className="size-3.5" /> : t.icon}</span>
                <span className="min-w-0 flex-1 truncate">{t.text}</span>
                {t.meta && <span className="text-muted">{t.meta}</span>}
              </div>
            ))}
          </div>
          <div className={cn("mt-3 text-[13.5px] leading-relaxed transition-opacity duration-500", step >= 5 ? "opacity-100" : "opacity-0")}>
            Filteret skal byttes <b>hver 6. måned</b>, eller når trykkfallet passerer 150 Pa. Siste bytte var 14. mai, så det er <b className="text-bad">på overtid</b>.
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-md border border-line bg-panel-2 px-1.5 py-0.5 text-[11.5px] text-ink-2">
                <FileText className="size-3" />
                NL-4000, s. 14
              </span>
              <span className="inline-flex items-center gap-1 rounded-md border border-line bg-panel-2 px-1.5 py-0.5 text-[11.5px] text-ink-2">
                <Wrench className="size-3" />
                Servicelogg
              </span>
            </div>
          </div>
          <div
            className={cn(
              "mt-3 flex items-center gap-2 rounded-lg bg-ok-soft px-3 py-2 text-[12.5px] font-medium text-ok transition-all duration-500",
              step >= 6 ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0",
            )}
          >
            <CircleCheck className="size-4" />
            Oppgave opprettet: «Bytt filter i aggregatet, Hovedbygg»
          </div>
          <div className="mt-auto pt-4">
            <div className="flex items-center gap-2 rounded-xl border border-line bg-bg px-3 py-2.5 text-[13px] text-muted">
              <MessageSquareText className="size-4" />
              Spør om bygget …
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function CursorSection() {
  return (
    <section className="px-5 py-20 sm:px-8 sm:py-28">
      <div className="mx-auto grid max-w-[1180px] items-center gap-12 overflow-hidden rounded-[28px] bg-[#1d1b18] px-6 py-14 ring-1 ring-white/10 text-[#ece8e1] sm:px-12 lg:grid-cols-2 lg:py-20">
        <div>
          <p className="text-[13px] font-semibold tracking-[0.08em] text-[#d08a4f] uppercase">Hvorfor Plank</p>
          <h2 className="mt-3 text-[32px] leading-[1.1] font-semibold tracking-[-0.03em] text-balance sm:text-[44px]">Det utviklerne fikk med AI, får nå de som drifter bygg.</h2>
          <p className="mt-5 text-[17px] leading-relaxed text-[#c4bdb2]">
            Utviklere jobber i verktøy der AI-en kjenner hele kodebasen og gjør jobben sammen med dem. Plank er det samme for FDV: en arbeidsflate der agenten kjenner hver eiendom, hvert bygg og
            hvert dokument, og kan gjøre noe med det.
          </p>
        </div>
        <ul className="space-y-4">
          {[
            { icon: <Building2 className="size-5" />, t: "Vet hvor du står", b: "Står du i Hovedbygg, svarer agenten om Hovedbygg. Den kjenner etasjene, rommene, komponentene og dokumentene." },
            { icon: <Wrench className="size-5" />, t: "Gjør jobben, ikke bare prater", b: "Søker, leser, sorterer, oppretter oppgaver, registrerer komponenter og bygger sider. Du ser hvert steg mens det skjer." },
            { icon: <ShieldCheck className="size-5" />, t: "Du har kontrollen", b: "Agentene jobber bare der de har tilgang, og alt de endrer, blir logget." },
          ].map((x) => (
            <li key={x.t} className="flex gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#382819] text-[#d08a4f]">{x.icon}</span>
              <div>
                <div className="text-[16.5px] font-semibold">{x.t}</div>
                <div className="mt-1 text-[15px] leading-relaxed text-[#c4bdb2]">{x.b}</div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function DemoBand() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState("sending");
    setError(null);
    try {
      const res = await api<{ ok: boolean; devLink?: string }>("/auth/demo", { body: { email, self: true } });
      setDevLink(res.devLink ?? null);
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Noe gikk galt");
      setState("idle");
    }
  };

  return (
    <section id="demo" className="scroll-mt-20 px-5 pb-20 sm:px-8 sm:pb-28">
      <div className="mx-auto grid max-w-[1180px] items-center gap-8 rounded-[28px] border border-accent/30 bg-accent-soft px-6 py-12 sm:px-12 lg:grid-cols-[1.2fr_1fr]">
        <div>
          <h2 className="text-[28px] leading-[1.15] font-semibold tracking-[-0.025em] sm:text-[36px]">Vil du se det først? Få en ferdig demo.</h2>
          <p className="mt-3 text-[16.5px] leading-relaxed text-ink-2">
            Vi sender en lenke til en demoportefølje med eiendommer, FDV-dokumenter, oppgaver og en BIM-modell. Klikk rundt og spør agenten om hva du vil.
          </p>
        </div>
        {state === "sent" ? (
          <div className="rounded-2xl border border-line bg-panel p-5">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Mail className="size-5 text-accent" />
              Sjekk e-posten
            </div>
            <p className="mt-1.5 text-[14.5px] text-ink-2">
              Lenken til demoen er sendt til <b>{email}</b>. Den virker i 48 timer.
            </p>
            {devLink && (
              <a href={devLink} className="mt-2 block text-[13px] break-all text-accent underline">
                Utviklingsmodus: åpne demoen
              </a>
            )}
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-2.5 sm:flex-row">
            <Input
              type="email"
              required
              autoComplete="email"
              placeholder="navn@firma.no"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-12 flex-1 bg-panel text-[15.5px]"
              aria-label="E-post"
            />
            <button
              type="submit"
              disabled={state === "sending"}
              className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-[15.5px] font-semibold text-accent-ink transition hover:bg-accent-hover disabled:opacity-70"
            >
              {state === "sending" && <Spinner className="size-4 text-accent-ink" />}
              Send meg demoen
            </button>
            {error && <p className="text-[13.5px] text-bad sm:basis-full">{error}</p>}
          </form>
        )}
      </div>
    </section>
  );
}

// ─── Næringsmappa ────────────────────────────────────────────────────────────

type OutreachVisit = { org_nr: string; name: string | null; documents: number };

/** Fra en salgs-e-post (?ut=…): registrer besøket, fjern tokenet fra adressen og fyll inn org.nr. */
function useOutreachVisit(): OutreachVisit | null {
  const location = useLocation();
  const navigate = useNavigate();
  const [visit, setVisit] = useState<OutreachVisit | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const token = params.get("ut");
    if (!token) return;
    params.delete("ut");
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash }, { replace: true });
    api<OutreachVisit>(`/hooks/ut/l/${encodeURIComponent(token)}`, { body: {} })
      .then((v) => {
        setVisit(v);
        if (/^\d{9}$/.test(v.org_nr)) remember(ORGNR_KEY, v.org_nr);
      })
      .catch(() => {});
  }, [location.search, location.pathname, location.hash, navigate]);
  return visit;
}

function NaeringsmappaLanding() {
  const navigate = useNavigate();
  const visit = useOutreachVisit();
  const loginAs = (intent: "naeringsmappa" | "kommune") => {
    remember(INTENT_KEY, intent);
    navigate("/login");
  };
  return (
    <Shell
      nav={[
        { href: "#slik", label: "Slik virker det" },
        { href: "#funksjoner", label: "Funksjoner" },
        { href: "#kunde", label: "Er dere kunde?" },
        { href: "#kommune", label: "Kommuner" },
        { href: "#priser", label: "Priser" },
        { href: "#sporsmal", label: "Spørsmål" },
      ]}
    >
      <section className="relative overflow-hidden px-5 pt-14 pb-16 sm:px-8 sm:pt-20 sm:pb-24">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[560px] bg-[radial-gradient(60%_60%_at_30%_0%,var(--accent-soft),transparent)]" />
        <div className="relative mx-auto grid max-w-[1180px] items-center gap-12 lg:grid-cols-[1.05fr_1fr]">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1 text-[13px] font-medium text-ink-2">
              <ShieldCheck className="size-3.5 text-accent" />
              Utviklet av LAFT i samarbeid med Boligmappa
            </p>
            <h1 className="mt-6 text-[40px] leading-[1.04] font-semibold tracking-[-0.035em] text-balance sm:text-[60px]">
              Næringsbyggets dokumentasjon, <span className="text-accent">samlet og lest.</span>
            </h1>
            <p className="mt-6 max-w-[560px] text-[17.5px] leading-relaxed text-pretty text-ink-2 sm:text-[19px]">
              Skriv organisasjonsnummeret, så henter Næringsmappa byggene og dokumentene fra Boligmappa. AI-en leser alt, finner det som mangler og sier fra før fristene går ut.
            </p>
            {visit && (
              <div className="mt-6 flex max-w-[560px] items-start gap-2.5 rounded-xl border border-accent/30 bg-accent-soft px-4 py-3 text-[14.5px] text-ink">
                <FileText className="mt-0.5 size-4 shrink-0 text-accent" />
                <span>
                  {visit.documents > 0 ? (
                    <>
                      <b>{visit.documents === 1 ? "Ett dokument" : `${visit.documents.toLocaleString("nb-NO")} dokumenter`}</b> om byggene til {visit.name ?? "dere"} venter.
                    </>
                  ) : (
                    <>Dokumentene til {visit.name ?? "dere"} venter.</>
                  )}{" "}
                  Organisasjonsnummeret er fylt inn – trykk «Hent dokumentene».
                </span>
              </div>
            )}
            <OrgNrStart initial={visit?.org_nr} onStart={() => loginAs("naeringsmappa")} />
            <TrustRow items={["Gratis å starte", "Logg inn med Vipps", "Rollen sjekkes mot Brønnøysundregistrene"]} />
          </div>
          <ImportMock />
        </div>
      </section>

      <Section
        kicker="Problemet"
        title="Dokumentene finnes. De er bare ikke til å finne."
        lead="Forsikring, tilsyn, leietakere og banken spør etter dokumentasjon. Da skal den ligge klar, ikke letes fram."
        className="bg-panel-2/60"
      >
        <div className="mt-12 grid gap-4 md:grid-cols-3">
          <Pain icon={<FolderTree className="size-5" />} title="Spredt på mange steder" body="Noe ligger i Boligmappa, noe hos forvalteren, noe i permer på driftskontoret. Hver gang begynner letingen på nytt." />
          <Pain icon={<CalendarClock className="size-5" />} title="Krav med frister" body="Brannteknisk kontroll, el-kontroll, heis og ventilasjon. Fristene står i dokumentene, men ingen leser dem før det er for sent." />
          <Pain icon={<KeyRound className="size-5" />} title="Kunnskapen slutter med folk" body="Når driftslederen slutter eller forvalteren byttes, forsvinner oversikten. Dokumentasjonen må følge bygget, ikke personen." />
        </div>
      </Section>

      <Section id="slik" kicker="Slik virker det" title="Fra organisasjonsnummer til oversikt på minutter.">
        <div className="mt-12 grid gap-4 md:grid-cols-3">
          <StepCard n={1} icon={<Building2 className="size-5" />} title="Skriv org.nr" body="Logg inn med Vipps. Vi sjekker at du har en rolle i virksomheten hos Brønnøysundregistrene, så ingen andre får hentet byggene deres." />
          <StepCard n={2} icon={<FolderInput className="size-5" />} title="Vi henter fra Boligmappa" body="Byggene og dokumentene kommer inn automatisk. Har dere dokumenter andre steder, drar dere dem rett inn." />
          <StepCard n={3} icon={<Sparkles className="size-5" />} title="AI-en holder orden" body="Hvert dokument blir lest og sortert. Spør om hva som helst og få svar med kilde, og få beskjed når noe mangler eller forfaller." />
        </div>
      </Section>

      <Section
        id="funksjoner"
        kicker="Funksjoner"
        title="Et arkiv som jobber for dere."
        lead="Alt dere hadde i Næringsmappa, og en agent som har lest hvert dokument."
        className="bg-panel-2/60"
      >
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Feature icon={<FileText className="size-5" />} title="Hele arkivet, søkbart" body="Søk i teksten i alle dokumenter, på tvers av bygg. Hvert dokument får sammendrag, type og plassering." />
          <Feature icon={<MessageSquareText className="size-5" />} title="Spør dokumentene" body="«Når ble sprinkleranlegget i Lager 2 kontrollert sist?» Agenten svarer og viser hvilket dokument svaret står i." />
          <Feature icon={<BellRing className="size-5" />} title="Frister og service" body="Garantier, kontroller og serviceintervaller hentes fra dokumentene. Dere får beskjed før noe går ut." />
          {SUPPLIER_PORTAL && (
            <Feature icon={<Truck className="size-5" />} title="Leverandører laster opp selv" body="Rørlegger, elektriker og entreprenør legger dokumentasjonen rett i riktig bygg. De ser bare det de selv har lagt inn." />
          )}
          <Feature icon={<Share2 className="size-5" />} title="Del med en lenke" body="Send en mappe til forsikringsselskapet, banken eller leietakeren. Mottakeren trenger ingen konto." />
          <Feature icon={<KeyRound className="size-5" />} title="Tilgang per bygg" body="Forvalter, driftsleder og innleide får tilgang til byggene de jobber med, med lesetilgang og sluttdato." />
        </div>
      </Section>

      <section id="kunde" className="scroll-mt-20 px-5 py-20 sm:px-8 sm:py-24">
        <div className="mx-auto grid max-w-[1180px] gap-4 lg:grid-cols-2">
          <div className="rounded-[24px] border border-line bg-panel p-8 sm:p-10">
            <div className="flex size-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <KeyRound className="size-5" />
            </div>
            <h2 className="mt-5 text-[26px] leading-tight font-semibold tracking-[-0.02em]">Allerede kunde i Næringsmappa?</h2>
            <p className="mt-3 text-[16px] leading-relaxed text-ink-2">Logg inn med Næringsmappa-kontoen din som før. Byggene og dokumentene er med, og AI-en begynner å lese dem med en gang.</p>
            <button
              type="button"
              onClick={() => loginAs("naeringsmappa")}
              className="mt-6 inline-flex h-11 items-center gap-2 rounded-xl border border-line-strong bg-panel px-5 text-[15px] font-semibold hover:bg-panel-2"
            >
              Logg inn med Næringsmappa-konto
              <ArrowRight className="size-4" />
            </button>
          </div>
          <div id="kommune" className="scroll-mt-20 rounded-[24px] border border-line bg-panel p-8 sm:p-10">
            <div className="flex size-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Landmark className="size-5" />
            </div>
            <h2 className="mt-5 text-[26px] leading-tight font-semibold tracking-[-0.02em]">For kommuner</h2>
            <p className="mt-3 text-[16px] leading-relaxed text-ink-2">
              Skoler, barnehager, sykehjem og idrettshaller. Logg inn med e-post fra kommunen, så kommer dere rett inn og de kommunale byggene hentes fra Boligmappa.
            </p>
            <button
              type="button"
              onClick={() => loginAs("kommune")}
              className="mt-6 inline-flex h-11 items-center gap-2 rounded-xl border border-line-strong bg-panel px-5 text-[15px] font-semibold hover:bg-panel-2"
            >
              Kom i gang som kommune
              <ArrowRight className="size-4" />
            </button>
          </div>
        </div>
      </section>

      {SUPPLIER_PORTAL && <SuppliersBand />}

      <Section id="priser" kicker="Priser" title="Enkel pris per portefølje." lead="Velg etter hvor mange bygg dere har. Alle funksjoner er med i alle planer." center className="bg-panel-2/60">
        <Pricing />
      </Section>

      <Section id="sporsmal" kicker="Spørsmål" title="Det folk lurer på." center>
        <Faq
          items={[
            {
              q: "Hva er forskjellen på Boligmappa og Næringsmappa?",
              a: "Boligmappa er der dokumentasjonen for bygget blir registrert. Næringsmappa henter den, gjør den søkbar og holder orden på den for eieren, sammen med alt annet dere har om byggene.",
            },
            {
              q: "Må vi bruke Boligmappa?",
              a: "Nei. Uten Boligmappa legger dere inn byggene og drar dokumentene rett inn. Med Boligmappa skjer det meste av seg selv.",
            },
            {
              q: "Hvorfor må jeg logge inn med Vipps?",
              a: "Vipps bekrefter hvem du er, og så sjekker vi at du har en rolle i virksomheten hos Brønnøysundregistrene. Da kan ingen andre hente byggene og dokumentene deres. Uten Vipps kan du be LAFT om tilgang.",
            },
            {
              q: "Hva skjer med dataene våre?",
              a: "Dere eier dataene, og kan laste ned dokumentene når dere vil. Dokumentene brukes ikke til å trene AI-modeller. Tilgangen styres per bygg, og alt som endres, blir logget.",
            },
            {
              q: "Hva koster det å prøve?",
              a: "Ingenting. AI-en leser de 25 første dokumentene gratis, og du trenger ikke legge inn kort. Når dere vil ha med alt, velger dere plan etter antall bygg.",
            },
          ]}
        />
      </Section>

      <FinalCta title="Få oversikt over byggene i dag." lead="Skriv organisasjonsnummeret, så ser du hva som ligger i Boligmappa om noen minutter.">
        <button
          type="button"
          onClick={() => {
            document.getElementById("landing-scroll")?.scrollTo({ top: 0, behavior: "smooth" });
            setTimeout(() => document.getElementById("hero-orgnr")?.focus(), 400);
          }}
          className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-6 text-[15.5px] font-semibold text-accent-ink shadow-[0_6px_20px_-6px_var(--accent)] hover:bg-accent-hover"
        >
          Hent dokumentene våre
          <ArrowRight className="size-4" />
        </button>
      </FinalCta>
      <Footer lines={[`© ${new Date().getFullYear()} Næringsmappa · LAFT`, "Utviklet av LAFT i samarbeid med Boligmappa"]} />
    </Shell>
  );
}

/** Organisasjonsnummer før innlogging. Navnet slås opp i Brønnøysund, og nummeret tas med til innloggingen. */
function OrgNrStart({ onStart, initial }: { onStart: () => void; initial?: string }) {
  const [digits, setDigits] = useState("");
  useEffect(() => {
    if (initial && /^\d{9}$/.test(initial)) setDigits(initial);
  }, [initial]);
  const [company, setCompany] = useState<{ name: string; orgNr: string } | null>(null);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCompany(null);
    setError(null);
    if (digits.length !== 9) return;
    let live = true;
    setLooking(true);
    api<{ name: string; orgNr: string }>("/auth/org-name", { body: { orgNr: digits } })
      .then((c) => live && setCompany(c))
      .catch((err) => live && setError(err instanceof Error ? err.message : "Fant ikke organisasjonen"))
      .finally(() => live && setLooking(false));
    return () => {
      live = false;
    };
  }, [digits]);

  const start = (e: FormEvent) => {
    e.preventDefault();
    if (digits.length === 9) remember(ORGNR_KEY, digits);
    onStart();
  };

  return (
    <form onSubmit={start} className="mt-8 max-w-[560px]">
      <div className="flex flex-col gap-2.5 rounded-2xl border border-line-strong bg-panel p-2 shadow-card sm:flex-row">
        <div className="relative flex-1">
          <input
            id="hero-orgnr"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Organisasjonsnummer"
            aria-label="Organisasjonsnummer"
            value={digits.replace(/(\d{3})(?=\d)/g, "$1 ")}
            onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").slice(0, 9))}
            className="h-12 w-full rounded-xl bg-transparent px-4 text-[17px] tracking-[0.04em] tabular-nums placeholder:tracking-normal placeholder:text-muted focus:outline-none"
          />
          {looking && <Spinner className="absolute top-1/2 right-3 size-4 -translate-y-1/2" />}
        </div>
        <button
          type="submit"
          className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-6 text-[15.5px] font-semibold text-accent-ink transition hover:bg-accent-hover"
        >
          Hent dokumentene
          <ArrowRight className="size-4" />
        </button>
      </div>
      <div className="mt-2.5 min-h-5 px-1 text-[13.5px]">
        {company ? (
          <span className="flex items-center gap-1.5 text-ink-2">
            <CircleCheck className="size-4 text-ok" />
            <b>{company.name}</b> · {formatOrgNr(company.orgNr)}
          </span>
        ) : error ? (
          <span className="text-bad">{error}</span>
        ) : (
          <span className="text-muted">Har du ikke nummeret for hånden, kan du gå videre og skrive det inn etter innloggingen.</span>
        )}
      </div>
    </form>
  );
}

function ImportMock() {
  const buildings = [
    { name: "Kontorbygg, Tollbugata 8", docs: 86 },
    { name: "Lager 1, Sundland", docs: 41 },
    { name: "Lager 2, Sundland", docs: 37 },
    { name: "Butikklokale, Bragernes torg", docs: 50 },
  ];
  const step = useSteps(buildings.length + 2, 800, 4500);
  const shown = Math.min(step, buildings.length);
  const total = buildings.slice(0, shown).reduce((s, b) => s + b.docs, 0);
  return (
    <div className="relative">
      <div className="rounded-2xl border border-line-strong bg-panel p-5 shadow-[0_30px_80px_-30px_rgb(29_27_24/0.35)]">
        <div className="flex items-center gap-3">
          <img src="/brands/naeringsmappa.png" alt="" className="size-9 object-contain" />
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold">Eksempel Eiendom AS</div>
            <div className="text-[12.5px] text-muted">Henter fra Boligmappa</div>
          </div>
          <span className="text-[13px] font-medium text-accent tabular-nums">{total} dokumenter</span>
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-panel-2">
          <div className="h-full rounded-full bg-accent transition-[width] duration-700" style={{ width: `${(shown / buildings.length) * 100}%` }} />
        </div>
        <ul className="mt-4 space-y-1.5">
          {buildings.map((b, i) => (
            <li
              key={b.name}
              className={cn("flex items-center gap-3 rounded-xl border border-line px-3 py-2.5 text-[13.5px] transition-all duration-300", i < shown ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0")}
            >
              <Building2 className="size-4 text-muted" />
              <span className="min-w-0 flex-1 truncate">{b.name}</span>
              <span className="text-[12.5px] text-muted tabular-nums">{b.docs} dok.</span>
              <Check className="size-4 text-ok" />
            </li>
          ))}
        </ul>
      </div>
      <div
        className={cn(
          "relative -mt-6 ml-6 rounded-2xl border border-line bg-panel p-4 shadow-card transition-all duration-500 sm:ml-12",
          step > buildings.length ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
        )}
      >
        <div className="flex items-center gap-2 text-[13px] font-medium">
          <span className="flex size-6 items-center justify-center rounded-md bg-accent-soft text-accent">
            <Sparkles className="size-3.5" />
          </span>
          Gjennomgang ferdig
        </div>
        <ul className="mt-2.5 space-y-1.5 text-[13px] leading-snug text-ink-2">
          <li className="flex gap-2">
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-bad" />
            Samsvarserklæring for el-anlegget i Lager 2 mangler.
          </li>
          <li className="flex gap-2">
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warn" />
            Brannteknisk kontroll i Tollbugata 8 forfaller om 21 dager.
          </li>
          <li className="flex gap-2">
            <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ok" />
            31 komponenter med serviceintervall er lagt i FDV-registeret.
          </li>
        </ul>
      </div>
    </div>
  );
}
