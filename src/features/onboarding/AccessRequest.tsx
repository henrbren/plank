import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, BadgeCheck, Mail, TriangleAlert } from "lucide-react";
import { Button, Checkbox, Field, Input, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { formatOrgNr } from "@/lib/format";
import { useBrand } from "@/lib/brand";
import { startVippsLogin } from "@/lib/vipps";
import { accessConsentText } from "@shared/access";
import { isOpenMail, onDomain } from "@shared/email";
import { BmNotifyChoice } from "./BmNotify";

/** Organisasjonsnummeret onboardingen fortsetter med etter Vipps */
export const ORGNR_KEY = "plank-orgnr";

interface Company {
  orgNr: string;
  name: string;
  orgForm: string | null;
  municipal: boolean;
  /** Kommuner: e-post på disse domenene gir tilgang uten godkjenning */
  emailDomains?: string[];
  /** Allerede kunde hos LAFT: teksten som forklarer hvor de skal logge inn i stedet */
  laftCustomer?: string;
}

/** Kunde hos LAFT fra før: kommer ikke inn her, men i LAFT Kommune */
export function LaftCustomerNote({ message, municipal }: { message: string; municipal: boolean }) {
  return (
    <div className="rounded-xl border border-line bg-panel-2 px-3.5 py-3 text-[13.5px] leading-relaxed">
      <p>{message}</p>
      {municipal && (
        <a
          href="https://kommune.laft.io"
          className="mt-3 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-ink px-3 text-[13.5px] font-medium text-panel hover:opacity-90"
        >
          Gå til LAFT Kommune
          <ArrowRight className="size-4" />
        </a>
      )}
    </div>
  );
}

export interface AccessRequestResult {
  /** «login»: e-posten er på kommunens domene, så vi sendte innloggingslenke i stedet for forespørsel */
  kind: "org" | "kommune" | "login";
  email: string;
  orgName: string;
  orgNr: string;
  devLink?: string;
}

/** Hint og advarsel om e-postadressen når det er en kommune. Brukes både før og etter innlogging. */
export function MunicipalEmailNote({ email, domains, privateMail }: { email: string; domains: string[]; privateMail: boolean }) {
  const example = domains[0] ? `navn@${domains[0]}` : null;
  if (email.includes("@") && onDomain(email, domains)) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-accent/40 bg-accent-soft px-3.5 py-3 text-[13.5px] leading-relaxed">
        <BadgeCheck className="mt-0.5 size-4 shrink-0 text-accent" />
        <p>Adressen er på kommunens domene. Du trenger ingen godkjenning, vi sender deg en innloggingslenke.</p>
      </div>
    );
  }
  if (!privateMail) return null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-warn bg-warn-soft px-3.5 py-3 text-[13.5px] leading-relaxed">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />
      <p>
        <b>{email.split("@")[1]}</b> er en privat adresse. Da må vi sjekke manuelt at du jobber i kommunen, og det tar tid. Med e-posten din i kommunen
        {example ? (
          <>
            {" "}
            (<b>{example}</b>)
          </>
        ) : null}{" "}
        kommer du rett inn.
      </p>
    </div>
  );
}

/** Tilgang uten Vipps: virksomhet, navn, e-post og samtykke. LAFT godkjenner i boligmappa-ms. */
export function AccessRequestForm({
  user,
  initialOrgNr,
  initialNotify = true,
  onDone,
}: {
  user?: { email: string; name: string | null } | null;
  initialOrgNr?: string;
  initialNotify?: boolean;
  onDone: (result: AccessRequestResult) => void;
}) {
  const [orgNr, setOrgNr] = useState(initialOrgNr ?? "");
  const [company, setCompany] = useState<Company | null>(null);
  const [looking, setLooking] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [consent, setConsent] = useState(false);
  const [notifyDocs, setNotifyDocs] = useState(initialNotify);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [vipps, setVipps] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const looked = useRef<string | null>(null);

  useEffect(() => {
    setRole(null);
    const trimmed = name.trim();
    if (!company || company.municipal || trimmed.length < 5 || !trimmed.includes(" ")) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api<{ role: string | null }>("/auth/role-check", { body: { orgNr: company.orgNr, name: trimmed } })
        .then((res) => !cancelled && setRole(res.role))
        .catch(() => {});
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [company, name]);

  const continueWithVipps = () => {
    if (!company) return;
    setVipps({ busy: true });
    try {
      sessionStorage.setItem(ORGNR_KEY, company.orgNr);
    } catch {
      /* ignorer */
    }
    startVippsLogin("/onboarding").catch((err) => setVipps({ busy: false, error: err instanceof Error ? err.message : "Vipps er ikke tilgjengelig" }));
  };

  const lookup = async (raw: string) => {
    const digits = raw.replace(/\D/g, "");
    if (digits.length !== 9) return;
    looked.current = digits;
    setLooking(true);
    setLookupError(null);
    setCompany(null);
    setConsent(false);
    try {
      const res = await api<Company>("/auth/org-name", { body: { orgNr: digits } });
      if (looked.current === digits) setCompany(res);
    } catch (err) {
      if (looked.current === digits) setLookupError(err instanceof Error ? err.message : "Kunne ikke slå opp organisasjonen");
    } finally {
      if (looked.current === digits) setLooking(false);
    }
  };

  useEffect(() => {
    if (initialOrgNr) void lookup(initialOrgNr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!company || !consent) return;
    setBusy(true);
    setError(null);
    try {
      onDone(
        await api<AccessRequestResult>("/auth/access-request", {
          body: { orgNr: company.orgNr, name, email, consent, ...(company.municipal ? {} : { bmNotify: notifyDocs }) },
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Noe gikk galt");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Organisasjonsnummer" hint="9 siffer" error={lookupError}>
        <div className="relative">
          <Input
            inputMode="numeric"
            autoFocus={!initialOrgNr}
            placeholder="123 456 789"
            value={orgNr}
            onChange={(e) => {
              setOrgNr(e.target.value);
              setCompany(null);
              setConsent(false);
              looked.current = null;
              if (e.target.value.replace(/\D/g, "").length === 9) void lookup(e.target.value);
            }}
          />
          {looking && <Spinner className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted" />}
        </div>
      </Field>
      {company && (
        <div className="rounded-xl border border-line bg-panel-2 px-3.5 py-3 text-[13.5px]">
          <div className="font-medium">{company.name}</div>
          <div className="text-muted">
            {company.orgForm || "Organisasjon"} · {formatOrgNr(company.orgNr)}
          </div>
        </div>
      )}
      {company?.laftCustomer ? (
        <LaftCustomerNote message={company.laftCustomer} municipal={company.municipal} />
      ) : (
        <>
          <Field label="Fullt navn">
            <Input required autoComplete="name" placeholder="Kari Nordmann" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {role && company && (
            <div className="rounded-xl border border-accent/40 bg-accent-soft px-3.5 py-3 text-[13.5px]">
              <div className="flex items-start gap-2">
                <BadgeCheck className="mt-0.5 size-4 shrink-0 text-accent" />
                <p className="leading-relaxed">
                  <b>{name.trim()}</b> står som {role.toLowerCase()} i {company.name}. Bekreft med Vipps, så får du tilgang med en gang, uten å vente på LAFT.
                </p>
              </div>
              <Button type="button" size="lg" className="mt-3 w-full !bg-[#FF5B24] !text-white hover:!bg-[#e04e1c]" loading={vipps.busy} onClick={continueWithVipps}>
                Bekreft med Vipps
              </Button>
              {vipps.error && <p className="mt-2 text-center text-[13px] text-bad">{vipps.error}</p>}
              <p className="mt-2 text-center text-[12px] text-muted">Uten Vipps kan du fortsatt sende forespørselen under.</p>
            </div>
          )}
          <Field
            label={company?.municipal ? "E-post i kommunen" : "E-post"}
            hint={
              user
                ? "Fra kontoen du er logget inn med."
                : company?.municipal
                  ? "Bruk jobbadressen din, ikke privat e-post. Er den på kommunens domene, kommer du rett inn."
                  : "Hit sender vi lenken når tilgangen er godkjent."
            }
          >
            <Input
              type="email"
              required
              autoComplete="email"
              placeholder={company?.municipal && company.emailDomains?.[0] ? `navn@${company.emailDomains[0]}` : "navn@firma.no"}
              readOnly={Boolean(user)}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          {company?.municipal && !user && <MunicipalEmailNote email={email} domains={company.emailDomains ?? []} privateMail={isOpenMail(email)} />}
          {company && !company.municipal && (
            <div className="-mx-2 rounded-2xl border border-line bg-panel">
              <BmNotifyChoice checked={notifyDocs} onChange={setNotifyDocs} />
            </div>
          )}
          <div className="-mx-2">
            <Checkbox
              checked={consent}
              onChange={setConsent}
              disabled={!company}
              label={company ? accessConsentText(company.name, company.orgNr) : "Jeg har lov til å hente bygg og dokumenter fra Boligmappa for virksomheten."}
              description={company ? undefined : "Skriv organisasjonsnummeret først."}
            />
          </div>
          {error && <p className="text-[13px] text-bad">{error}</p>}
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!company || !consent}>
            {company?.municipal && !user && onDomain(email, company.emailDomains ?? []) ? "Send innloggingslenke" : "Send forespørsel"}
            <ArrowRight className="size-4" />
          </Button>
        </>
      )}
    </form>
  );
}

export function AccessRequestSent({ result, onBack }: { result: AccessRequestResult; onBack?: () => void }) {
  const brand = useBrand();
  if (result.kind === "login") {
    return (
      <div>
        <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Mail className="size-5" />
        </div>
        <h1 className="text-[22px] font-semibold tracking-tight">Sjekk e-posten din</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
          Du har e-post på kommunens domene, så du trenger ingen godkjenning. Vi har sendt en innloggingslenke til <b>{result.email}</b>. Den virker i 15
          minutter og tar deg rett videre til <b>{result.orgName}</b>.
        </p>
        {result.devLink && (
          <div className="mt-6 rounded-xl border border-dashed border-line-strong p-3 text-[13px]">
            <div className="mb-1 font-medium">Utviklingsmodus</div>
            <a className="break-all text-accent underline" href={result.devLink}>
              Åpne innloggingslenken
            </a>
          </div>
        )}
        {onBack && (
          <Button variant="ghost" className="mt-6 -ml-3" onClick={onBack}>
            Tilbake
          </Button>
        )}
      </div>
    );
  }
  return (
    <div>
      <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <Mail className="size-5" />
      </div>
      <h1 className="text-[22px] font-semibold tracking-tight">Forespørselen er sendt</h1>
      <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
        {result.kind === "kommune" ? "Vi" : "LAFT"} går gjennom forespørselen for <b>{result.orgName}</b>. Når den er godkjent, får du en e-post til{" "}
        <b>{result.email}</b> med lenke rett inn i {brand.name}. Byggene og dokumentene fra Boligmappa hentes automatisk.
      </p>
      {onBack && (
        <Button variant="ghost" className="mt-6 -ml-3" onClick={onBack}>
          Tilbake
        </Button>
      )}
    </div>
  );
}
