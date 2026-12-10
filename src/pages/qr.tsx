import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarCheck,
  Camera,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  LayoutTemplate,
  LogIn,
  MapPin,
  Sparkles,
  Truck,
  Upload,
  Wrench,
  X,
} from "lucide-react";
import { DOCUMENT_KINDS, QR_TARGET_LABEL, TASK_TYPES, type QrComponentInfo, type QrDocument, type QrMemberView, type QrScan, type QrTargetType, type Task } from "@shared/types";
import { ConditionBadge, Logo, PriorityBadge, ServiceBadge } from "@/components/domain";
import { Button, ButtonLink, cn, ErrorState, Field, Input, Loading, Modal, Textarea, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { useBrand } from "@/lib/brand";
import { formatBytes, formatDate, timeAgo } from "@/lib/format";

const APP_PATH: Record<QrTargetType, string> = {
  property: "properties",
  building: "buildings",
  part: "parts",
  floor: "floors",
  room: "rooms",
  component: "components",
};

/** Det som åpnes når noen skanner et QR-merke med mobilen */
export function QrScanPage() {
  const { code = "" } = useParams();
  const scan = useQuery({
    queryKey: ["qr", code],
    queryFn: () => api<QrScan>(`/q/${encodeURIComponent(code)}`),
    retry: false,
  });

  useEffect(() => {
    if (scan.data) document.title = `${scan.data.name} · ${scan.data.orgName}`;
  }, [scan.data]);

  if (scan.isLoading) return <Loading />;
  if (scan.error || !scan.data) {
    return (
      <Shell>
        <div className="pt-10">
          <ErrorState error={scan.error ?? new Error("Fant ikke merket")} />
        </div>
      </Shell>
    );
  }
  const s = scan.data;
  return s.member ? <MemberScan scan={s} orgId={s.member.orgId} code={code} /> : <VisitorScan scan={s} code={code} />;
}

function Shell({ orgName, right, children }: { orgName?: string; right?: ReactNode; children: ReactNode }) {
  const brand = useBrand();
  return (
    <div className="min-h-dvh bg-bg">
      <header className="sticky top-0 z-10 flex h-13 items-center gap-2.5 border-b border-line bg-panel/90 px-4 backdrop-blur">
        <Logo withText={false} />
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{orgName ?? brand.name}</span>
        {right}
      </header>
      <main className="mx-auto w-full max-w-xl px-4 pt-5 pb-16">{children}</main>
      <footer className="pb-8 text-center text-[12px] text-muted">FDV-dokumentasjon med {brand.name}</footer>
    </div>
  );
}

function Hero({ type, name, place, component }: { type: QrTargetType; name: string; place: string | null; component: QrComponentInfo | null }) {
  return (
    <section>
      <div className="text-[12px] font-medium tracking-wide text-muted uppercase">{QR_TARGET_LABEL[type]}</div>
      <h1 className="mt-1 text-[26px] leading-tight font-semibold tracking-tight text-balance">{name}</h1>
      {place && (
        <p className="mt-1.5 flex items-start gap-1.5 text-[14px] text-ink-2">
          <MapPin className="mt-0.5 size-4 shrink-0 text-muted" />
          {place}
        </p>
      )}
      {component && <ComponentFacts c={component} />}
    </section>
  );
}

function ComponentFacts({ c }: { c: QrComponentInfo }) {
  const model = [c.manufacturer, c.model].filter(Boolean).join(" ");
  const facts: [string, ReactNode][] = [
    ["Neste service", <ServiceBadge next={c.next_service_at} />],
    ["Siste service", c.last_service_at ? formatDate(c.last_service_at) : "Ikke registrert"],
    ...(c.condition ? ([["Tilstand", <ConditionBadge condition={c.condition} />]] as [string, ReactNode][]) : []),
    ...(c.service_interval_months ? ([["Intervall", `Hver ${c.service_interval_months}. måned`]] as [string, ReactNode][]) : []),
    ...(model ? ([["Modell", model]] as [string, ReactNode][]) : []),
    ...(c.tfm ? ([["TFM", <span className="font-mono text-[12.5px]">{c.tfm}</span>]] as [string, ReactNode][]) : []),
  ];
  return (
    <div className="mt-4 grid grid-cols-2 gap-2">
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0 rounded-xl border border-line bg-panel px-3 py-2.5">
          <div className="text-[11.5px] text-muted">{label}</div>
          <div className="mt-0.5 truncate text-[14px] font-medium">{value}</div>
        </div>
      ))}
    </div>
  );
}

function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <h2 className="mt-8 mb-2.5 text-[15px] font-semibold">
      {children}
      {count !== undefined && <span className="ml-1.5 font-normal text-muted">{count}</span>}
    </h2>
  );
}

function DocList({ docs, href }: { docs: QrDocument[]; href: (d: QrDocument) => string }) {
  return (
    <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
      {docs.map((d) => (
        <li key={d.id} className="border-b border-line last:border-b-0">
          <a href={href(d)} target="_blank" rel="noreferrer" className="flex items-center gap-3 px-3.5 py-3 active:bg-panel-2">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-muted">
              <FileText className="size-4.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14.5px] font-medium">{d.title}</span>
              <span className="block truncate text-[12px] text-muted">
                {DOCUMENT_KINDS[d.kind] ?? d.kind} · {formatBytes(d.size)}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted" />
          </a>
        </li>
      ))}
    </ul>
  );
}

// ─── Bilder fra mobilen ──────────────────────────────────────────────────────

/** Mobilbilder er ofte 5–10 MB. Skaleres ned før opplasting, så meldingen går fort også på dårlig dekning. */
async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size < 900_000) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.82));
    if (!blob) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "bilde"}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

function PhotoPicker({ photos, setPhotos, max = 4 }: { photos: File[]; setPhotos: (f: File[]) => void; max?: number }) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const next = photos.map((p) => URL.createObjectURL(p));
    setUrls(next);
    return () => next.forEach((u) => URL.revokeObjectURL(u));
  }, [photos]);
  return (
    <div className="flex flex-wrap gap-2">
      {urls.map((u, i) => (
        <div key={u} className="relative size-20 overflow-hidden rounded-xl border border-line">
          <img src={u} alt={`Bilde ${i + 1}`} className="size-full object-cover" />
          <button
            type="button"
            aria-label="Fjern bildet"
            onClick={() => setPhotos(photos.filter((_, j) => j !== i))}
            className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-black/60 text-white"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ))}
      {photos.length < max && (
        <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-line-strong text-[12px] text-ink-2 active:bg-panel-2">
          <Camera className="size-5" />
          {photos.length ? "Flere" : "Ta bilde"}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              void Promise.all(files.map(shrinkImage)).then((shrunk) => setPhotos([...photos, ...shrunk].slice(0, max)));
            }}
          />
        </label>
      )}
    </div>
  );
}

function ReportForm({ send, askContact, onSent }: { send: (form: FormData) => Promise<void>; askContact: boolean; onSent?: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <div className="flex flex-col items-center gap-2 py-4 text-center">
        <CheckCircle2 className="size-9 text-ok" />
        <div className="text-[16px] font-semibold">Takk, meldingen er sendt</div>
        <p className="max-w-xs text-[13.5px] text-ink-2">Den er lagt inn som avvik{askContact ? ", og de som drifter bygget har fått beskjed" : ""}.</p>
        <Button variant="ghost" size="sm" onClick={() => (setSent(false), setText(""), setPhotos([]))}>
          Meld noe annet
        </Button>
      </div>
    );
  }

  const submit = async () => {
    const form = new FormData();
    form.set("text", text);
    if (askContact) {
      form.set("name", name);
      form.set("contact", contact);
    }
    for (const p of photos) form.append("photo", p);
    setBusy(true);
    try {
      await send(form);
      setSent(true);
      onSent?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Klarte ikke å sende meldingen", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Hva er galt? F.eks. «Det lekker under vasken» eller «Lyset i gangen virker ikke»." className="text-[16px]" />
      <PhotoPicker photos={photos} setPhotos={setPhotos} />
      {askContact && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Navn (valgfritt)" autoComplete="name" className="text-[16px]" />
          <Input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Telefon eller e-post (valgfritt)" autoComplete="tel" className="text-[16px]" />
        </div>
      )}
      <Button variant="primary" size="lg" loading={busy} disabled={text.trim().length < 3} onClick={() => void submit()} className="w-full">
        Send melding
      </Button>
    </div>
  );
}

// ─── Besøkende ───────────────────────────────────────────────────────────────

function VisitorScan({ scan: s, code }: { scan: QrScan; code: string }) {
  const login = `/login?next=${encodeURIComponent(`/q/${code}`)}`;
  const nothing = !s.documents && !s.allowReports && !s.supplier;
  return (
    <Shell
      orgName={s.orgName}
      right={
        !s.loggedIn && (
          <ButtonLink to={login} size="sm" variant="ghost" icon={<LogIn className="size-3.5" />}>
            Logg inn
          </ButtonLink>
        )
      }
    >
      <Hero type={s.type} name={s.name} place={s.place} component={s.component} />

      {s.supplier && (
        <div className="mt-6 rounded-2xl border border-line bg-panel p-4">
          <div className="flex items-center gap-2 text-[14px] font-semibold">
            <Truck className="size-4 text-accent" />
            Du er logget inn for {s.supplier.name}
          </div>
          <p className="mt-1 text-[13.5px] text-ink-2">Legg inn dokumentasjon for arbeidet dere har gjort her. Bare dere og {s.orgName} ser det dere legger inn.</p>
          <ButtonLink to={`/leverandor/${s.supplier.id}/${s.supplier.orgId}`} variant="primary" className="mt-3 w-full" icon={<Upload className="size-4" />}>
            Last opp dokumentasjon
          </ButtonLink>
        </div>
      )}

      {s.allowReports && (
        <div className="mt-6 rounded-2xl border border-line bg-panel p-4">
          <h2 className="text-[16px] font-semibold">Meld fra om feil</h2>
          <p className="mt-0.5 mb-3 text-[13.5px] text-ink-2">Beskriv hva som er galt, gjerne med et bilde. Det går rett til de som drifter bygget.</p>
          <ReportForm askContact send={(form) => api(`/q/${encodeURIComponent(code)}/report`, { form }).then(() => undefined)} />
        </div>
      )}

      {s.page && (
        <a href={s.page.url} className="mt-6 flex items-center gap-3 rounded-2xl border border-line bg-panel p-4 active:bg-panel-2">
          <LayoutTemplate className="size-5 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium">{s.page.title}</span>
          <ChevronRight className="size-4 text-muted" />
        </a>
      )}

      {s.documents && (
        <>
          <SectionTitle count={s.documents.length}>Dokumentasjon</SectionTitle>
          {s.documents.length ? (
            <DocList docs={s.documents} href={(d) => `/api/q/${encodeURIComponent(code)}/docs/${d.id}/file`} />
          ) : (
            <p className="text-[13.5px] text-muted">Det er ikke lagt inn dokumentasjon her ennå.</p>
          )}
        </>
      )}

      {(s.loginForDocuments || nothing) && (
        <div className="mt-6 rounded-2xl border border-line bg-panel p-5 text-center">
          <p className="text-[14px] text-ink-2">
            {s.loggedIn ? `Du har ikke tilgang til dokumentasjonen hos ${s.orgName}. Be en administrator om tilgang.` : `Logg inn for å se dokumentasjonen hos ${s.orgName}.`}
          </p>
          {!s.loggedIn && (
            <ButtonLink to={login} variant="primary" className="mt-3" icon={<LogIn className="size-4" />}>
              Logg inn
            </ButtonLink>
          )}
        </div>
      )}
    </Shell>
  );
}

// ─── Medlemmer ───────────────────────────────────────────────────────────────

function askFor(type: QrTargetType, name: string) {
  return type === "component"
    ? `Hva skal gjøres med «${name}» nå? Ta med service, åpne avvik og hva bruksanvisningen sier.`
    : `Gi meg en rask status for ${name}: åpne oppgaver og avvik, service som forfaller, og dokumentasjon som mangler.`;
}

function ActionButton({ icon, label, onClick, tone }: { icon: ReactNode; label: string; onClick: () => void; tone?: "accent" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-h-20 flex-col items-start justify-between gap-2 rounded-2xl border p-3.5 text-left text-[14px] font-semibold transition-colors active:scale-[.98]",
        tone === "accent" ? "border-accent bg-accent text-accent-ink" : "border-line bg-panel active:bg-panel-2",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function MemberScan({ scan: s, orgId, code }: { scan: QrScan; orgId: string; code: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const key = ["qr-member", orgId, code];
  const view = useQuery({ queryKey: key, queryFn: () => api<QrMemberView>(`/orgs/${orgId}/qr/scan/${encodeURIComponent(code)}`), retry: false });
  const [sheet, setSheet] = useState<null | "report" | "service">(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  if (view.isLoading) return <Loading />;
  if (view.error || !view.data) return <VisitorScan scan={{ ...s, member: null }} code={code} />;
  const v = view.data;
  const appUrl = `/o/${orgId}/${APP_PATH[v.qr.target_type]}/${v.qr.target_id}`;
  const fileUrl = (d: QrDocument) => `/api/orgs/${orgId}/documents/${d.id}/file`;

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      for (const file of files) {
        const form = new FormData();
        form.set("file", await shrinkImage(file));
        for (const [k, val] of Object.entries(v.loc)) if (val) form.set(k, val);
        await api(`/orgs/${orgId}/documents`, { form });
      }
      toast(files.length > 1 ? `${files.length} filer er lastet opp. AI-en leser dem nå.` : "Lastet opp. AI-en leser dokumentet nå.", "ok");
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Opplastingen feilet", "bad");
    } finally {
      setBusy(false);
    }
  };

  const service = async () => {
    setBusy(true);
    try {
      await api(`/orgs/${orgId}/qr/scan/${encodeURIComponent(code)}/service`, { body: { note: note.trim() || undefined } });
      toast("Service er registrert i dag, og neste service er beregnet", "ok");
      setSheet(null);
      setNote("");
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["qr", code] })]);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Klarte ikke å registrere service", "bad");
    } finally {
      setBusy(false);
    }
  };

  const done = async (t: Task) => {
    try {
      await api(`/orgs/${orgId}/tasks/${t.id}`, { method: "PATCH", body: { status: "done" } });
      toast(`«${t.title}» er markert som utført`, "ok");
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Klarte ikke å oppdatere oppgaven", "bad");
    }
  };

  const component: QrComponentInfo | null = v.component
    ? {
        manufacturer: v.component.manufacturer,
        model: v.component.model,
        tfm: v.component.tfm,
        ns3451: v.component.ns3451,
        last_service_at: v.component.last_service_at,
        next_service_at: v.component.next_service_at,
        service_interval_months: v.component.service_interval_months,
        condition: v.component.condition,
      }
    : null;

  return (
    <Shell
      orgName={s.orgName}
      right={
        <ButtonLink to={appUrl} size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />}>
          Åpne
        </ButtonLink>
      }
    >
      <Hero type={v.qr.target_type} name={v.qr.name} place={v.qr.place} component={component} />

      <div className="mt-5 grid grid-cols-2 gap-2">
        {v.canEdit && <ActionButton tone="accent" icon={<Camera className="size-5" />} label="Meld avvik" onClick={() => setSheet("report")} />}
        {v.canEdit && v.component && <ActionButton icon={<CalendarCheck className="size-5 text-accent" />} label="Service utført" onClick={() => setSheet("service")} />}
        {v.canEdit && <ActionButton icon={<Upload className="size-5 text-accent" />} label={busy ? "Laster opp …" : "Last opp"} onClick={() => fileRef.current?.click()} />}
        <Link
          to={`${appUrl}?spor=${encodeURIComponent(askFor(v.qr.target_type, v.qr.name))}`}
          className="flex min-h-20 flex-col items-start justify-between gap-2 rounded-2xl border border-line bg-panel p-3.5 text-[14px] font-semibold active:bg-panel-2"
        >
          <Sparkles className="size-5 text-accent" />
          Spør agenten
        </Link>
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void upload(files);
        }}
      />

      {s.page && (
        <Link to={s.page.url} className="mt-5 flex items-center gap-3 rounded-2xl border border-line bg-panel p-4 active:bg-panel-2">
          <LayoutTemplate className="size-5 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium">{s.page.title}</span>
          <ChevronRight className="size-4 text-muted" />
        </Link>
      )}

      <SectionTitle count={v.tasks.length}>Åpne oppgaver</SectionTitle>
      {v.tasks.length ? (
        <ul className="flex flex-col gap-2">
          {v.tasks.map((t) => (
            <li key={t.id} className="rounded-2xl border border-line bg-panel p-3.5">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px] leading-snug font-medium">{t.title}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
                    <span>{TASK_TYPES[t.type]}</span>
                    <PriorityBadge priority={t.priority} />
                    {t.due_date && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="size-3" />
                        {formatDate(t.due_date)}
                      </span>
                    )}
                    {t.component_name && v.qr.target_type !== "component" && <span>{t.component_name}</span>}
                  </div>
                </div>
                {v.canEdit && (
                  <Button size="sm" icon={<Check className="size-3.5" />} onClick={() => void done(t)}>
                    Utført
                  </Button>
                )}
              </div>
              {t.description && <p className="mt-2 line-clamp-3 text-[13px] whitespace-pre-line text-ink-2">{t.description}</p>}
              {v.photos[t.id]?.length ? (
                <div className="mt-2.5 flex gap-2 overflow-x-auto">
                  {v.photos[t.id]!.map((p) => (
                    <a key={p.id} href={fileUrl(p)} target="_blank" rel="noreferrer" className="shrink-0">
                      <img src={fileUrl(p)} alt={p.title} loading="lazy" className="size-20 rounded-xl border border-line object-cover" />
                    </a>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13.5px] text-muted">Ingen åpne oppgaver her.</p>
      )}

      {v.components.length > 0 && (
        <>
          <SectionTitle count={v.components.length}>Komponenter her</SectionTitle>
          <ul className="overflow-hidden rounded-2xl border border-line bg-panel">
            {v.components.map((c) => (
              <li key={c.id} className="border-b border-line last:border-b-0">
                <Link to={`/o/${orgId}/components/${c.id}`} className="flex items-center gap-3 px-3.5 py-3 active:bg-panel-2">
                  <Wrench className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-medium">{c.name}</span>
                    {c.tfm && <span className="block truncate font-mono text-[11.5px] text-muted">{c.tfm}</span>}
                  </span>
                  <ServiceBadge next={c.next_service_at} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}

      <SectionTitle count={v.documents.length}>Dokumentasjon</SectionTitle>
      {v.documents.length ? <DocList docs={v.documents} href={fileUrl} /> : <p className="text-[13.5px] text-muted">Ingen dokumentasjon her ennå. Last opp med knappen over.</p>}

      {v.history.length > 0 && (
        <>
          <SectionTitle>Historikk</SectionTitle>
          <ol className="relative ml-2 border-l border-line">
            {v.history.map((h) => (
              <li key={h.id} className="relative pb-3.5 pl-4 last:pb-0">
                <span className="absolute top-1.5 -left-[4.5px] size-2 rounded-full bg-line-strong" />
                <div className="text-[13.5px] leading-snug">{h.summary}</div>
                <div className="mt-0.5 text-[12px] text-muted">
                  {[h.who, timeAgo(h.at)].filter(Boolean).join(" · ")}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}

      <Modal open={sheet === "report"} onClose={() => setSheet(null)} title={`Meld avvik på ${v.qr.name}`}>
        <ReportForm
          askContact={false}
          send={(form) => api(`/orgs/${orgId}/qr/scan/${encodeURIComponent(code)}/report`, { form }).then(() => undefined)}
          onSent={() => void refresh()}
        />
      </Modal>
      <Modal
        open={sheet === "service"}
        onClose={() => setSheet(null)}
        title="Service utført"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSheet(null)}>
              Avbryt
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void service()}>
              Registrer i dag
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-[13.5px] text-ink-2">
            Siste service settes til i dag{v.component?.service_interval_months ? `, og neste service beregnes ut fra intervallet på ${v.component.service_interval_months} måneder` : ""}.
          </p>
          <Field label="Hva ble gjort (valgfritt)">
            <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="F.eks. byttet filter, sjekket reimer" className="text-[16px]" />
          </Field>
          <p className="text-[12.5px] text-muted">Har du en servicerapport? Last den opp med «Last opp», så legges den på komponenten.</p>
        </div>
      </Modal>
    </Shell>
  );
}
