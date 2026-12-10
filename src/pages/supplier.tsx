import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, Outlet, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Building2, Check, ChevronRight, FileText, Home, LogOut, MapPin, Pencil, Search, Trash2, Truck, Upload, UserPlus, X } from "lucide-react";
import { Logo } from "@/components/domain";
import { Badge, Button, Card, EmptyState, Field, Input, Loading, Modal, Select, Spinner, Textarea, useConfirm, useToast } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/app";
import { formatBytes, formatDate, formatOrgNr, timeAgo } from "@/lib/format";
import { DOCUMENT_KINDS, type SupplierDetail, type SupplierDocument, type SupplierHome, type SupplierPlace, type SupplierRole } from "@shared/types";

const LAST_SUPPLIER = "plank-last-supplier";
const errorText = (err: unknown) => (err instanceof Error ? err.message : "Noe gikk galt");

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignorer */
  }
}

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Opplasting med fremdrift. fetch gir ikke fremdrift for opplasting. */
function uploadWithProgress<T>(path: string, form: FormData, onProgress: (share: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api${path}`);
    xhr.setRequestHeader("x-plank", "1");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ikke JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(xhr.status, (data as { error?: string } | null)?.error ?? `Feil ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error("Nettverksfeil. Sjekk tilkoblingen og prøv igjen."));
    xhr.send(form);
  });
}

// ─── Ramme ───────────────────────────────────────────────────────────────────

export function SupplierLayout() {
  const me = useMe();
  const navigate = useNavigate();
  const qc = useQueryClient();
  if (me.isLoading) return <Loading />;
  if (me.error || !me.data) return <Navigate to={`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`} replace />;

  const logout = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => null);
    qc.clear();
    navigate("/login");
  };

  return (
    <div className="min-h-full bg-bg text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1100px] items-center gap-3 px-4 sm:px-6">
          <Link to="/leverandor" className="flex items-center gap-2">
            <Logo />
          </Link>
          <span className="hidden rounded-full border border-line px-2 py-0.5 text-[11.5px] font-medium text-muted sm:inline">Leverandør</span>
          <div className="flex-1" />
          {me.data.orgs.length > 0 && (
            <Link to="/" className="hidden items-center gap-1.5 text-[13px] text-muted hover:text-ink sm:flex">
              <Home className="size-3.5" />
              Til arbeidsflaten
            </Link>
          )}
          <span className="hidden max-w-[220px] truncate text-[13px] text-muted md:inline">{me.data.user.email}</span>
          <Button variant="ghost" size="sm" icon={<LogOut className="size-3.5" />} onClick={() => void logout()}>
            Logg ut
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-[1100px] px-4 py-6 sm:px-6 sm:py-8">
        <Outlet />
      </main>
    </div>
  );
}

function useSupplierHome() {
  return useQuery({ queryKey: ["supplier"], queryFn: () => api<SupplierHome>("/supplier") });
}

// ─── Start: invitasjoner, registrering, eller rett til firmaet ───────────────

export function SupplierIndex() {
  const home = useSupplierHome();
  const [params] = useSearchParams();
  const invitation = params.get("invitasjon");
  if (home.isLoading) return <Loading />;
  if (home.error || !home.data) return <p className="text-bad">{errorText(home.error)}</p>;
  const { suppliers, invites } = home.data;

  if (suppliers.length && !invites.length) {
    const last = recall(LAST_SUPPLIER);
    const pick = suppliers.find((s) => s.id === last) ?? suppliers[0]!;
    return <Navigate to={`/leverandor/${pick.id}`} replace />;
  }

  return (
    <div className="mx-auto max-w-[640px]">
      {invites.length > 0 && <Invites home={home.data} highlight={invitation} />}
      {suppliers.length === 0 ? (
        <RegisterSupplier hasInvites={invites.length > 0} />
      ) : (
        <div className="mt-6 flex flex-col gap-2">
          {suppliers.map((s) => (
            <Link key={s.id} to={`/leverandor/${s.id}`} className="flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3 hover:bg-panel-2">
              <Truck className="size-4 text-muted" />
              <span className="flex-1 font-medium">{s.name}</span>
              <ChevronRight className="size-4 text-muted" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Invites({ home, highlight }: { home: SupplierHome; highlight: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const accept = async (inviteId: string) => {
    const supplierId = choice[inviteId] ?? home.suppliers[0]?.id;
    if (!supplierId) return;
    setBusy(inviteId);
    try {
      const res = await api<{ orgId: string; orgName: string }>(`/supplier/invites/${inviteId}/accept`, { body: { supplierId } });
      await qc.invalidateQueries({ queryKey: ["supplier"] });
      toast(`Dere kan nå legge inn dokumentasjon hos ${res.orgName}`, "ok");
      navigate(`/leverandor/${supplierId}/${res.orgId}`);
    } catch (err) {
      toast(errorText(err), "bad");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-[26px] font-semibold tracking-tight">{home.invites.length === 1 ? "Du er invitert" : "Invitasjoner"}</h1>
      {home.invites.map((inv) => (
        <Card key={inv.id} className={inv.id === highlight ? "border-accent" : undefined}>
          <div className="text-[15px] font-medium">{inv.org_name}</div>
          <p className="mt-1 text-[13.5px] text-ink-2">
            {inv.invited_by_name ?? "Kunden"} ber {inv.company ? <b>{inv.company}</b> : "dere"} om å legge inn FDV-dokumentasjon. Dere ser bare byggene og det dere selv legger inn.
          </p>
          {home.suppliers.length === 0 ? (
            <p className="mt-3 text-[13px] text-muted">Registrer firmaet ditt under for å ta imot invitasjonen.</p>
          ) : (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              {home.suppliers.length > 1 && (
                <Select value={choice[inv.id] ?? home.suppliers[0]!.id} onChange={(e) => setChoice((c) => ({ ...c, [inv.id]: e.target.value }))} className="sm:w-64">
                  {home.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      Som {s.name}
                    </option>
                  ))}
                </Select>
              )}
              <Button variant="primary" loading={busy === inv.id} onClick={() => void accept(inv.id)} icon={<Check className="size-4" />}>
                Ta imot{home.suppliers.length === 1 ? ` som ${home.suppliers[0]!.name}` : ""}
              </Button>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

function RegisterSupplier({ hasInvites }: { hasInvites: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [digits, setDigits] = useState("");
  const [company, setCompany] = useState<{ name: string; orgForm: string | null; orgNr: string } | null>(null);
  const [looking, setLooking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCompany(null);
    setError(null);
    if (digits.length !== 9) return;
    let live = true;
    setLooking(true);
    api<{ name: string; orgForm: string | null; orgNr: string }>("/me/org-lookup", { body: { orgNr: digits } })
      .then((c) => live && setCompany(c))
      .catch((err) => live && setError(errorText(err)))
      .finally(() => live && setLooking(false));
    return () => {
      live = false;
    };
  }, [digits]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/supplier", { body: { orgNr: digits } });
      await Promise.all([qc.invalidateQueries({ queryKey: ["supplier"] }), qc.invalidateQueries({ queryKey: ["me"] })]);
      toast("Firmaet er registrert", "ok");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={hasInvites ? "mt-8" : undefined}>
      <p className="text-[12.5px] font-semibold tracking-wide text-accent uppercase">For leverandører</p>
      <h2 className="mt-2 text-[28px] leading-tight font-semibold tracking-tight">Hvilket firma jobber du i?</h2>
      <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
        Legg inn FDV-dokumentasjon hos alle kundene deres på ett sted. Kolleger kan legges til, og dere ser bare det dere selv har lagt inn.
      </p>
      <Field label="Organisasjonsnummer" className="mt-6" error={error}>
        <div className="relative">
          <Input
            autoFocus
            inputMode="numeric"
            placeholder="123 456 789"
            className="h-12 text-[18px] tracking-[0.06em] tabular-nums"
            value={digits.replace(/(\d{3})(?=\d)/g, "$1 ")}
            onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").slice(0, 9))}
          />
          {looking && <Spinner className="absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted" />}
        </div>
      </Field>
      {company && (
        <div className="mt-3 rounded-xl border border-line bg-panel px-4 py-3">
          <div className="font-medium">{company.name}</div>
          <div className="text-[13px] text-muted">
            {company.orgForm ?? "Organisasjon"} · {formatOrgNr(company.orgNr)}
          </div>
        </div>
      )}
      <Button variant="primary" size="lg" className="mt-5 w-full" disabled={!company} loading={busy} onClick={() => void submit()}>
        Registrer firmaet
        <ArrowRight className="size-4" />
      </Button>
    </div>
  );
}

// ─── Firmaet: kunder og kolleger ─────────────────────────────────────────────

function useSupplier(sid: string) {
  return useQuery({ queryKey: ["supplier", sid], queryFn: () => api<SupplierDetail>(`/supplier/${sid}`) });
}

export function SupplierPage() {
  const { sid = "" } = useParams();
  const detail = useSupplier(sid);
  const home = useSupplierHome();
  useEffect(() => remember(LAST_SUPPLIER, sid), [sid]);
  if (detail.isLoading) return <Loading />;
  if (detail.error || !detail.data) return <Navigate to="/leverandor" replace />;
  const { supplier, areas, members } = detail.data;
  const active = areas.filter((a) => a.status === "active");
  const pending = areas.filter((a) => a.status === "requested");
  const others = (home.data?.suppliers ?? []).filter((s) => s.id !== sid);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[13px] text-muted">{supplier.org_nr ? `Org.nr ${formatOrgNr(supplier.org_nr)}` : "Leverandør"}</div>
          <h1 className="text-[26px] font-semibold tracking-tight">{supplier.name}</h1>
        </div>
        {others.length > 0 && (
          <Select
            value=""
            onChange={(e) => {
              if (e.target.value) window.location.assign(`/leverandor/${e.target.value}`);
            }}
            className="w-56"
          >
            <option value="">Bytt firma …</option>
            {others.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
      </div>

      {(home.data?.invites.length ?? 0) > 0 && <Invites home={home.data!} highlight={null} />}

      <section>
        <h2 className="mb-2 text-[15px] font-semibold">Kunder</h2>
        {active.length === 0 ? (
          <Card>
            <EmptyState
              icon={<Building2 className="size-5" />}
              title="Ingen kunder ennå"
              description="Kunden kan invitere dere fra Plank, eller dere kan be om tilgang med organisasjonsnummeret deres under."
            />
          </Card>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {active.map((a) => (
              <Link key={a.org_id} to={`/leverandor/${sid}/${a.org_id}`} className="group flex items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3.5 hover:border-line-strong hover:bg-panel-2">
                <div className="flex size-9 items-center justify-center rounded-lg bg-panel-2 text-ink-2">
                  <Building2 className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{a.org_name}</div>
                  <div className="text-[12.5px] text-muted">
                    {a.documents === 0 ? "Ingen dokumenter ennå" : `${a.documents} dokument${a.documents === 1 ? "" : "er"}`}
                    {a.last_upload_at ? ` · sist ${timeAgo(a.last_upload_at)}` : ""}
                  </div>
                </div>
                <span className="hidden items-center gap-1 text-[13px] font-medium text-accent group-hover:flex">
                  <Upload className="size-3.5" />
                  Legg inn
                </span>
              </Link>
            ))}
          </div>
        )}
        {pending.length > 0 && (
          <div className="mt-3 flex flex-col gap-1.5">
            {pending.map((a) => (
              <div key={a.org_id} className="flex items-center gap-2 rounded-lg border border-dashed border-line px-3 py-2 text-[13px]">
                <span className="flex-1">{a.org_name}</span>
                <Badge tone="warn">Venter på svar</Badge>
              </div>
            ))}
          </div>
        )}
      </section>

      <RequestAccess sid={sid} />
      <Colleagues sid={sid} role={supplier.role} members={members} />
    </div>
  );
}

function RequestAccess({ sid }: { sid: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [orgNr, setOrgNr] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await api<{ status: string; orgName: string }>(`/supplier/${sid}/requests`, { body: { orgNr, message: message.trim() || undefined } });
      await qc.invalidateQueries({ queryKey: ["supplier", sid] });
      toast(res.status === "active" ? `Dere har allerede tilgang til ${res.orgName}` : `Forespørselen er sendt til ${res.orgName}`, "ok");
      setOrgNr("");
      setMessage("");
      setOpen(false);
    } catch (err) {
      toast(errorText(err), "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold">Ny kunde</h3>
          <p className="text-[13px] text-muted">Be om å få legge inn dokumentasjon. Kunden godkjenner.</p>
        </div>
        {!open && (
          <Button onClick={() => setOpen(true)} icon={<Search className="size-3.5" />}>
            Be om tilgang
          </Button>
        )}
      </div>
      {open && (
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label="Kundens organisasjonsnummer">
            <Input autoFocus inputMode="numeric" placeholder="123 456 789" value={orgNr} onChange={(e) => setOrgNr(e.target.value)} className="sm:max-w-xs" />
          </Field>
          <Field label="Melding til kunden" hint="Valgfritt. F.eks. hvilket prosjekt eller hvilken leveranse det gjelder.">
            <Textarea rows={2} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" loading={busy} disabled={orgNr.replace(/\D/g, "").length !== 9}>
              Send forespørsel
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Avbryt
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function Colleagues({ sid, role, members }: { sid: string; role: SupplierRole; members: SupplierDetail["members"] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const { confirm, dialog } = useConfirm();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const admin = role === "admin";
  const soleAdmin = admin && members.filter((m) => m.role === "admin").length === 1;

  const run = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["supplier", sid] });
      toast(ok, "ok");
      return true;
    } catch (err) {
      toast(errorText(err), "bad");
      return false;
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="border-b border-line px-5 py-4">
        <h3 className="text-[14px] font-semibold">Kolleger</h3>
        <p className="text-[13px] text-muted">Alle i firmaet ser kundene og det firmaet har lagt inn.</p>
        {admin && (
          <form
            className="mt-3 flex flex-col gap-2 sm:flex-row"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run("add", () => api(`/supplier/${sid}/members`, { body: { email } }), `${email.trim()} er lagt til og får en e-post`)) setEmail("");
            }}
          >
            <Input type="email" required placeholder="kollega@firma.no" value={email} onChange={(e) => setEmail(e.target.value)} className="sm:max-w-xs" />
            <Button type="submit" icon={<UserPlus className="size-3.5" />} loading={busy === "add"} disabled={!email.trim()}>
              Legg til
            </Button>
          </form>
        )}
      </div>
      <ul className="divide-y divide-line">
        {members.map((m) => {
          const self = m.user_id === me.data?.user.id;
          return (
            <li key={m.user_id} className="flex flex-wrap items-center gap-2 px-5 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] font-medium">
                  {m.name ?? m.email}
                  {self ? " (deg)" : ""}
                </div>
                <div className="truncate text-[12px] text-muted">{m.email}</div>
              </div>
              {admin && !self ? (
                <Select
                  value={m.role}
                  disabled={busy === m.user_id}
                  onChange={(e) => void run(m.user_id, () => api(`/supplier/${sid}/members/${m.user_id}`, { method: "PATCH", body: { role: e.target.value } }), "Rollen er endret")}
                  className="w-36"
                >
                  <option value="member">Medlem</option>
                  <option value="admin">Administrator</option>
                </Select>
              ) : (
                <Badge>{m.role === "admin" ? "Administrator" : "Medlem"}</Badge>
              )}
              {(admin || self) && !(self && soleAdmin) && (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<X className="size-3.5" />}
                  loading={busy === `rm:${m.user_id}`}
                  onClick={async () => {
                    const yes = await confirm({
                      title: self ? "Forlate firmaet?" : "Fjerne kollegaen?",
                      message: self ? "Du mister tilgangen til kundene og dokumentene firmaet har lagt inn." : `${m.email} mister tilgangen til firmaet i Plank.`,
                      confirm: self ? "Forlat" : "Fjern",
                      danger: true,
                    });
                    if (!yes) return;
                    const ok = await run(`rm:${m.user_id}`, () => api(`/supplier/${sid}/members/${m.user_id}`, { method: "DELETE" }), self ? "Du har forlatt firmaet" : "Fjernet");
                    if (ok && self) {
                      await qc.invalidateQueries({ queryKey: ["me"] });
                      window.location.assign("/");
                    }
                  }}
                >
                  {self ? "Forlat" : "Fjern"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {dialog}
    </Card>
  );
}

// ─── Hos en kunde: legg inn og administrer ───────────────────────────────────

interface AreaData {
  area: { id: string; name: string };
  documents: SupplierDocument[];
}

type Job = { key: string; file: File; share: number; state: "waiting" | "sending" | "done" | "error"; error?: string };

const placeLabel = (p: { property_name: string | null; building_name: string | null }) =>
  [p.property_name, p.building_name].filter(Boolean).join(" › ") || "Uten plassering";

export function SupplierAreaPage() {
  const { sid = "", orgId = "" } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["supplier", sid, "area", orgId];
  const data = useQuery({ queryKey: key, queryFn: () => api<AreaData>(`/supplier/${sid}/areas/${orgId}`) });
  const placeKey = `plank-supplier-place:${sid}:${orgId}`;
  const [place, setPlace] = useState<SupplierPlace | null>(() => {
    const raw = recall(placeKey);
    try {
      return raw ? (JSON.parse(raw) as SupplierPlace) : null;
    } catch {
      return null;
    }
  });
  const [kind, setKind] = useState("fdv");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [drag, setDrag] = useState(false);
  const [filter, setFilter] = useState("");
  const [editing, setEditing] = useState<SupplierDocument | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { confirm, dialog } = useConfirm();
  const running = jobs.some((j) => j.state === "waiting" || j.state === "sending");

  useEffect(() => {
    if (place) remember(placeKey, JSON.stringify(place));
  }, [place, placeKey]);

  // Advarsel hvis noen lukker fanen midt i en opplasting
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const patchJob = (k: string, patch: Partial<Job>) => setJobs((all) => all.map((j) => (j.key === k ? { ...j, ...patch } : j)));

  const start = async (files: File[]) => {
    if (!files.length) return;
    if (!place) {
      toast("Velg hvor dokumentene skal ligge først", "bad");
      return;
    }
    const target = place;
    const batch: Job[] = files.map((file, i) => ({ key: `${Date.now()}-${i}-${file.name}`, file, share: 0, state: "waiting" }));
    setJobs((all) => [...batch, ...all.filter((j) => j.state !== "done")]);
    const queue = [...batch];
    let failed = 0;
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        patchJob(job.key, { state: "sending" });
        const form = new FormData();
        form.set("file", job.file);
        form.set("kind", kind);
        if (target.building_id) form.set("building_id", target.building_id);
        else form.set("property_id", target.property_id);
        try {
          await uploadWithProgress(`/supplier/${sid}/areas/${orgId}/documents`, form, (share) => patchJob(job!.key, { share }));
          patchJob(job.key, { state: "done", share: 1 });
        } catch (err) {
          failed++;
          patchJob(job.key, { state: "error", error: errorText(err) });
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await qc.invalidateQueries({ queryKey: key });
    const ok = batch.length - failed;
    if (ok) toast(`${ok} dokument${ok === 1 ? "" : "er"} lagt inn hos ${data.data?.area.name ?? "kunden"}`, "ok");
  };

  const docs = useMemo(() => {
    const list = data.data?.documents ?? [];
    const q = filter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((d) => `${d.title} ${d.filename} ${d.property_name ?? ""} ${d.building_name ?? ""}`.toLowerCase().includes(q));
  }, [data.data, filter]);

  if (data.isLoading) return <Loading />;
  if (data.error || !data.data) {
    return (
      <Card>
        <EmptyState title="Fant ikke kunden" description="Tilgangen kan være avsluttet. Gå tilbake til oversikten." action={<Link to={`/leverandor/${sid}`}>Til oversikten</Link>} />
      </Card>
    );
  }

  const remove = async (d: SupplierDocument) => {
    const yes = await confirm({ title: "Slette dokumentet?", message: `«${d.title}» fjernes hos ${data.data!.area.name}. Det kan ikke angres.`, confirm: "Slett", danger: true });
    if (!yes) return;
    try {
      await api(`/supplier/${sid}/areas/${orgId}/documents/${d.id}`, { method: "DELETE" });
      await qc.invalidateQueries({ queryKey: key });
      toast("Dokumentet er slettet", "ok");
    } catch (err) {
      toast(errorText(err), "bad");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to={`/leverandor/${sid}`} className="text-[13px] text-muted hover:text-ink">
          ← Alle kunder
        </Link>
        <h1 className="mt-1 text-[26px] font-semibold tracking-tight">{data.data.area.name}</h1>
      </div>

      <Card>
        <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
          <Field label="Hvor skal dokumentene ligge?">
            <PlacePicker sid={sid} orgId={orgId} value={place} onChange={setPlace} />
          </Field>
          <Field label="Type">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(DOCUMENT_KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void start(Array.from(e.dataTransfer.files));
          }}
          onClick={() => (place ? inputRef.current?.click() : toast("Velg hvor dokumentene skal ligge først", "bad"))}
          className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors ${drag ? "border-accent bg-accent-soft" : place ? "border-line-strong hover:bg-panel-2" : "border-line opacity-70"}`}
        >
          <Upload className="mb-2 size-6 text-muted" />
          <div className="text-[15px] font-medium">{place ? `Slipp filene her for ${placeLabel(place)}` : "Velg sted først, og slipp så filene her"}</div>
          <div className="mt-1 text-[12.5px] text-muted">Mange filer om gangen · PDF, Word, Excel, bilder og IFC · maks 95 MB per fil</div>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void start(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>
        {jobs.length > 0 && (
          <ul className="mt-3 divide-y divide-line rounded-xl border border-line">
            {jobs.map((j) => (
              <li key={j.key} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{j.file.name}</span>
                {j.state === "error" ? (
                  <span className="truncate text-bad" title={j.error}>
                    {j.error}
                  </span>
                ) : j.state === "done" ? (
                  <span className="flex items-center gap-1 text-ok">
                    <Check className="size-3.5" />
                    Lagt inn
                  </span>
                ) : (
                  <span className="flex w-40 items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-panel-2">
                      <span className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(j.share * 100)}%` }} />
                    </span>
                    <span className="w-9 text-right text-muted tabular-nums">{j.state === "waiting" ? "…" : `${Math.round(j.share * 100)}%`}</span>
                  </span>
                )}
                <span className="w-16 text-right text-muted">{formatBytes(j.file.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold">Lagt inn av dere ({data.data.documents.length})</h2>
          {data.data.documents.length > 8 && <Input placeholder="Søk i dokumentene …" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-60" />}
        </div>
        {docs.length === 0 ? (
          <Card>
            <EmptyState icon={<FileText className="size-5" />} title={filter ? "Ingen treff" : "Ingenting lagt inn ennå"} description={filter ? undefined : "Dokumentene dere legger inn, vises her. Bare firmaet ditt ser listen."} />
          </Card>
        ) : (
          <Card padded={false} className="overflow-hidden">
            <ul className="divide-y divide-line">
              {docs.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <FileText className="size-4 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <a href={`/api/supplier/${sid}/areas/${orgId}/documents/${d.id}/file`} target="_blank" rel="noreferrer" className="block truncate text-[13.5px] font-medium hover:underline">
                      {d.title}
                    </a>
                    <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
                      <MapPin className="size-3" />
                      <span>{placeLabel(d)}</span>
                      <span>·</span>
                      <span>{DOCUMENT_KINDS[d.kind] ?? d.kind}</span>
                      <span>·</span>
                      <span>
                        {d.uploaded_by_name ?? "Ukjent"}, {formatDate(d.created_at)}
                      </span>
                    </div>
                  </div>
                  {d.status === "processing" && <Badge>Leses</Badge>}
                  {d.status === "error" && <Badge tone="bad">Kunne ikke leses</Badge>}
                  <Button variant="ghost" size="sm" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(d)}>
                    Endre
                  </Button>
                  <Button variant="ghost" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => void remove(d)}>
                    Slett
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>
      {editing && <EditDocument sid={sid} orgId={orgId} doc={editing} onClose={() => setEditing(null)} onSaved={() => void qc.invalidateQueries({ queryKey: key })} />}
      {dialog}
    </div>
  );
}

function PlacePicker({ sid, orgId, value, onChange }: { sid: string; orgId: string; value: SupplierPlace | null; onChange: (p: SupplierPlace) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(!value);
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(t);
  }, [q]);
  const places = useQuery({
    queryKey: ["supplier", sid, "area", orgId, "places", debounced],
    queryFn: () => api<SupplierPlace[]>(`/supplier/${sid}/areas/${orgId}/places${debounced ? `?q=${encodeURIComponent(debounced)}` : ""}`),
    enabled: open,
    staleTime: 60_000,
  });

  if (!open && value) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="flex h-10 w-full items-center gap-2 rounded-lg border border-line-strong bg-panel px-3 text-left text-[14px] hover:bg-panel-2">
        <MapPin className="size-4 text-accent" />
        <span className="min-w-0 flex-1 truncate">
          {placeLabel(value)}
          {value.address ? <span className="text-muted"> · {value.address}</span> : null}
        </span>
        <span className="text-[12.5px] text-muted">Bytt</span>
      </button>
    );
  }

  const list = places.data ?? [];
  return (
    <div className="rounded-lg border border-line-strong bg-panel">
      <div className="relative">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
        <input
          autoFocus
          placeholder="Søk på eiendom, bygg eller adresse"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-10 w-full rounded-t-lg bg-transparent pr-3 pl-9 text-[14px] focus:outline-none"
        />
      </div>
      <ul className="max-h-64 overflow-y-auto border-t border-line">
        {places.isLoading && (
          <li className="flex items-center gap-2 px-3 py-2 text-[13px] text-muted">
            <Spinner className="size-3.5" /> Henter …
          </li>
        )}
        {!places.isLoading && list.length === 0 && <li className="px-3 py-2 text-[13px] text-muted">Ingen treff</li>}
        {list.map((p) => (
          <li key={`${p.property_id}:${p.building_id ?? ""}`}>
            <button
              type="button"
              onClick={() => {
                onChange(p);
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13.5px] hover:bg-panel-2"
            >
              {p.building_id ? <Building2 className="size-3.5 text-muted" /> : <MapPin className="size-3.5 text-muted" />}
              <span className="min-w-0 flex-1 truncate">{placeLabel(p)}</span>
              {p.address && <span className="truncate text-[12px] text-muted">{p.address}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EditDocument({ sid, orgId, doc, onClose, onSaved }: { sid: string; orgId: string; doc: SupplierDocument; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(doc.title);
  const [kind, setKind] = useState<string>(doc.kind);
  const [place, setPlace] = useState<SupplierPlace | null>(
    doc.property_id ? { property_id: doc.property_id, property_name: doc.property_name ?? "", building_id: doc.building_id, building_name: doc.building_name, address: null, city: null } : null,
  );
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      const moved = place && (place.property_id !== doc.property_id || place.building_id !== doc.building_id);
      await api(`/supplier/${sid}/areas/${orgId}/documents/${doc.id}`, {
        method: "PATCH",
        body: { title, kind, ...(moved ? { property_id: place!.property_id, building_id: place!.building_id } : {}) },
      });
      toast("Lagret", "ok");
      onSaved();
      onClose();
    } catch (err) {
      toast(errorText(err), "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Endre dokumentet"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" loading={busy} disabled={!title.trim()} onClick={() => void save()}>
            Lagre
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Tittel">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </Field>
        <Field label="Type">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(DOCUMENT_KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Plassering">
          <PlacePicker sid={sid} orgId={orgId} value={place} onChange={setPlace} />
        </Field>
      </div>
    </Modal>
  );
}
