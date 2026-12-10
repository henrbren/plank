import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Copy, Pause, Play, Plus, Rocket, Send, Square, Trash2, Trophy, X } from "lucide-react";
import type {
  OutreachAudiencePreview,
  OutreachCampaignDetail,
  OutreachCampaignInput,
  OutreachOverview,
  OutreachSource,
  OutreachStage,
  OutreachVariant,
} from "@shared/types";
import { mergeOutreach, OUTREACH_FIELDS, type OutreachMergeData } from "@shared/outreach";
import { Badge, Button, Card, Checkbox, cn, ErrorState, Field, Input, KeyValues, Loading, PageHeader, Select, Stat, Textarea, useConfirm, useToast, type Tone } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber, formatOrgNr } from "@/lib/format";
import { Ago, errorText, Muted, SectionTitle, Table, Td, Th, useAdminAction } from "./shared";
import { CAMPAIGN_STATUS, pct } from "./outreach";

export function AdminCampaign() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({
    queryKey: ["admin", "outreach", "campaign", id],
    queryFn: () => api<OutreachCampaignDetail>(`/admin/outreach/campaigns/${id}`),
    refetchInterval: (query) => (query.state.data?.status === "running" ? 30_000 : false),
  });
  const overview = useQuery({ queryKey: ["admin", "outreach"], queryFn: () => api<OutreachOverview>("/admin/outreach") });
  if (q.isLoading || overview.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorState error={q.error} />;
  if (overview.error || !overview.data) return <ErrorState error={overview.error} />;
  return q.data.status === "draft" ? <Editor key={q.data.id} d={q.data} overview={overview.data} /> : <Results d={q.data} />;
}

const crumbs = (name: string) => [{ label: "Utsendelser", to: "/admin/utsendelser" }, { label: name || "Kampanje" }];

// ─── Redigering (utkast) ─────────────────────────────────────────────────────

function toInput(d: OutreachCampaignDetail): OutreachCampaignInput {
  const { name, brand, from_name, from_email, reply_to, sender_info, audience, max_recipients, test_share, decide_after_hours, metric, daily_cap, weekdays_only, variants } = d;
  return { name, brand, from_name, from_email, reply_to, sender_info, audience, max_recipients, test_share, decide_after_hours, metric, daily_cap, weekdays_only, variants };
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const SOURCES: { value: OutreachSource; label: string }[] = [
  { value: "CRM", label: "CRM" },
  { value: "Commercial", label: "Kommersielle kilder" },
  { value: "Brønnøysund", label: "Brønnøysundregistrene" },
];

const LABELS = ["A", "B", "C"];

/** Samme regel som i Worker: minst 10 per variant, ellers andelen */
function testSize(total: number, variants: number, share: number): number {
  return variants > 1 ? Math.min(total, Math.max(variants * 10, Math.round((total * share) / 100))) : total;
}

function Editor({ d, overview }: { d: OutreachCampaignDetail; overview: OutreachOverview }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const saved = useMemo(() => JSON.stringify(toInput(d)), [d]);
  const [c, setC] = useState<OutreachCampaignInput>(() => toInput(d));
  const [sel, setSel] = useState({ step: 0, label: "A" });
  const [sampleIdx, setSampleIdx] = useState(0);
  const dirty = JSON.stringify(c) !== saved;
  const set = (patch: Partial<OutreachCampaignInput>) => setC((x) => ({ ...x, ...patch }));
  const setAudience = (patch: Partial<OutreachCampaignInput["audience"]>) => setC((x) => ({ ...x, audience: { ...x.audience, ...patch } }));

  const audienceKey = useDebounced(JSON.stringify({ audience: c.audience, max_recipients: c.max_recipients }), 400);
  const preview = useQuery({
    queryKey: ["admin", "outreach", "audience", audienceKey],
    queryFn: () => api<OutreachAudiencePreview>("/admin/outreach/audience", { body: JSON.parse(audienceKey) }),
    placeholderData: (prev) => prev,
  });

  const first = c.variants.filter((v) => v.step === 0);
  const followUps = c.variants.filter((v) => v.step > 0).sort((a, b) => a.step - b.step);
  const ab = first.length > 1;
  const current = c.variants.find((v) => v.step === sel.step && v.label === sel.label) ?? first[0];

  const updateVariant = (v: OutreachVariant, patch: Partial<OutreachVariant>) => setC((x) => ({ ...x, variants: x.variants.map((y) => (y === v ? { ...y, ...patch } : y)) }));
  const addVariant = () => {
    const label = LABELS.find((l) => !first.some((v) => v.label === l));
    if (!label) return;
    const base = first[0];
    setC((x) => ({ ...x, variants: [...x.variants, { ...base, label, subject: "", body: base.body }] }));
    setSel({ step: 0, label });
  };
  const removeVariant = (v: OutreachVariant) => {
    setC((x) => {
      let variants = x.variants.filter((y) => y !== v);
      // Oppfølgingene må komme i rekkefølge: 0, 1, 2
      if (v.step > 0) variants = variants.map((y) => (y.step > v.step ? { ...y, step: y.step - 1 } : y));
      return { ...x, variants };
    });
    setSel({ step: 0, label: "A" });
  };
  const addFollowUp = () => {
    const step = followUps.length + 1;
    setC((x) => ({
      ...x,
      variants: [
        ...x.variants,
        { step, label: "A", delay_days: 5, subject: "Kort påminnelse: dokumentene til {navn}", body: "Hei {kontakt},\n\nBare en påminnelse om at {dokumenter} om byggene til {navn} fortsatt ligger klare.", cta: "Hent dokumentene" },
      ],
    }));
    setSel({ step, label: "A" });
  };

  const save = () => run("save", () => api(`/admin/outreach/campaigns/${d.id}`, { method: "PUT", body: c }), "Lagret");

  const sendTest = () =>
    run("test", () => api<{ to: string }>("/admin/outreach/test", { body: { campaign: c, step: current.step, label: current.label } }), (r) => `Testen er sendt til ${r.to}`);

  const start = async () => {
    const n = preview.data?.count ?? 0;
    if (!n) return toast("Ingen mottakere i utvalget", "bad");
    const testN = testSize(n, first.length, c.test_share);
    const yes = await confirm({
      title: `Starte «${c.name || "kampanjen"}»?`,
      message: (
        <div className="space-y-2">
          <p>
            {formatNumber(n)} mottakere.{" "}
            {ab
              ? `${formatNumber(testN)} får variant ${first.map((v) => v.label).join(" eller ")} først. Etter ${c.decide_after_hours} timer får resten den som fikk flest ${c.metric === "click" ? "klikk" : "åpninger"}.`
              : "Alle får samme e-post."}
          </p>
          <p>
            Det sendes høyst {formatNumber(c.daily_cap)} per døgn{c.weekdays_only ? ", bare hverdager mellom 08 og 16" : ""}. Du kan pause når som helst.
          </p>
        </div>
      ),
      confirm: "Start utsendelsen",
    });
    if (!yes) return;
    await run(
      "start",
      async () => {
        if (dirty) await api(`/admin/outreach/campaigns/${d.id}`, { method: "PUT", body: c });
        return api<{ recipients: number; test: number }>(`/admin/outreach/campaigns/${d.id}/start`, { body: {} });
      },
      (r) => `Startet med ${formatNumber(r.recipients)} mottakere`,
    );
  };

  const remove = async () => {
    const yes = await confirm({ title: "Slette utkastet?", message: "Kampanjen og tekstene blir borte.", confirm: "Slett", danger: true });
    if (!yes) return;
    const r = await run("delete", () => api(`/admin/outreach/campaigns/${d.id}`, { method: "DELETE" }), "Slettet");
    if (r) navigate("/admin/utsendelser");
  };

  const samples = preview.data?.sample ?? [];
  const s = samples[Math.min(sampleIdx, samples.length - 1)];
  const sample: OutreachMergeData = s
    ? { name: s.name, contact: s.contact, documents: s.documents, buildings: s.buildings, suppliers: s.suppliers }
    : { name: "Eksempel Eiendom AS", contact: "Kari Nordmann", documents: 128, buildings: 3, suppliers: ["Rørlegger AS", "Elektro AS"] };
  const segments = overview.leads.segments;

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      {dialog}
      <PageHeader
        crumbs={crumbs(c.name)}
        title={c.name || "Ny kampanje"}
        subtitle={<Badge>Utkast</Badge>}
        actions={
          <>
            <Button variant="ghost" icon={<Trash2 className="size-4" />} loading={busy === "delete"} onClick={remove}>
              Slett
            </Button>
            <Button loading={busy === "save"} disabled={!dirty} onClick={save}>
              {dirty ? "Lagre" : "Lagret"}
            </Button>
            <Button variant="primary" icon={<Rocket className="size-4" />} loading={busy === "start"} onClick={start} disabled={!overview.sender.email}>
              Start utsendelsen
            </Button>
          </>
        }
      />
      <div className="grid gap-5 @5xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="space-y-5">
          <Section n={1} title="Hvem får e-posten">
            <Field label="Navn på kampanjen">
              <Input value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder="F.eks. Borettslag med mange dokumenter" />
            </Field>
            {segments.length > 0 && (
              <div>
                <div className="mb-1.5 text-[13px] font-medium text-ink-2">Segmenter</div>
                <div className="flex flex-wrap gap-1.5">
                  <Chip active={!c.audience.segments.length} onClick={() => setAudience({ segments: [] })}>
                    Alle
                  </Chip>
                  {segments.map((sg) => {
                    const on = c.audience.segments.includes(sg.segment);
                    return (
                      <Chip key={sg.segment} active={on} onClick={() => setAudience({ segments: on ? c.audience.segments.filter((x) => x !== sg.segment) : [...c.audience.segments, sg.segment] })}>
                        {sg.segment} <span className="text-muted">{formatNumber(sg.with_email)}</span>
                      </Chip>
                    );
                  })}
                </div>
              </div>
            )}
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-ink-2">Hvor e-postadressen kommer fra</div>
              <div className="flex flex-wrap gap-1.5">
                <Chip active={!c.audience.sources.length} onClick={() => setAudience({ sources: [] })}>
                  Alle kilder
                </Chip>
                {SOURCES.map((src) => {
                  const on = c.audience.sources.includes(src.value);
                  return (
                    <Chip key={src.value} active={on} onClick={() => setAudience({ sources: on ? c.audience.sources.filter((x) => x !== src.value) : [...c.audience.sources, src.value] })}>
                      {src.label}
                    </Chip>
                  );
                })}
              </div>
            </div>
            <div className="grid gap-3 @2xl:grid-cols-2">
              <Field label="Minst antall dokumenter">
                <Input type="number" min={0} value={c.audience.minDocuments} onChange={(e) => setAudience({ minDocuments: Math.max(0, Number(e.target.value) || 0) })} />
              </Field>
              <Field label="Maks mottakere" hint="Tomt betyr alle i utvalget">
                <Input
                  type="number"
                  min={1}
                  value={c.max_recipients ?? ""}
                  onChange={(e) => set({ max_recipients: e.target.value ? Math.max(1, Number(e.target.value) || 1) : null })}
                  placeholder="Alle"
                />
              </Field>
            </div>
            <div className="-mx-2">
              <Checkbox
                checked={c.audience.skipShared}
                onChange={(v) => setAudience({ skipShared: v })}
                label="Hopp over adresser som står på flere virksomheter"
                description="Typisk regnskapsførere og forvaltere. De får ellers e-post om andres bygg."
              />
              <Checkbox checked={c.audience.onlyWithSuppliers} onChange={(v) => setAudience({ onlyWithSuppliers: v })} label="Bare virksomheter der vi vet hvem som har levert dokumentene" description="Gir mer personlige e-poster med {leverandører}." />
            </div>
          </Section>

          <Section
            n={2}
            title="E-postene"
            action={
              <div className="flex gap-1.5">
                {first.length < 3 && (
                  <Button size="sm" icon={<Plus className="size-3.5" />} onClick={addVariant}>
                    {ab ? "Variant" : "A/B-test"}
                  </Button>
                )}
                {followUps.length < 2 && (
                  <Button size="sm" icon={<Plus className="size-3.5" />} onClick={addFollowUp}>
                    Oppfølging
                  </Button>
                )}
              </div>
            }
          >
            <div className="flex flex-wrap gap-1.5">
              {first.map((v) => (
                <Chip key={`0${v.label}`} active={current === v} onClick={() => setSel({ step: 0, label: v.label })}>
                  {ab ? `Første e-post · ${v.label}` : "Første e-post"}
                </Chip>
              ))}
              {followUps.map((v) => (
                <Chip key={`${v.step}`} active={current === v} onClick={() => setSel({ step: v.step, label: "A" })}>
                  Oppfølging {v.step} · etter {v.delay_days} d
                </Chip>
              ))}
            </div>
            {current && (
              <div className="space-y-3 rounded-xl border border-line bg-panel-2/40 p-3">
                {current.step > 0 && (
                  <Field label="Dager etter forrige e-post" hint="Sendes bare til de som ikke har klikket eller meldt seg av.">
                    <Input type="number" min={2} max={60} value={current.delay_days} onChange={(e) => updateVariant(current, { delay_days: Math.max(0, Number(e.target.value) || 0) })} />
                  </Field>
                )}
                <Field label="Emne">
                  <Input value={current.subject} onChange={(e) => updateVariant(current, { subject: e.target.value })} />
                </Field>
                <Field label="Tekst" hint="Tom linje gir nytt avsnitt.">
                  <Textarea className="min-h-48" value={current.body} onChange={(e) => updateVariant(current, { body: e.target.value })} />
                </Field>
                <Field label="Knapp">
                  <Input value={current.cta} onChange={(e) => updateVariant(current, { cta: e.target.value })} />
                </Field>
                <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                  Flettefelt:
                  {OUTREACH_FIELDS.map((f) => (
                    <code key={f.key} title={f.hint} className="rounded bg-panel px-1.5 py-0.5 text-ink-2">
                      {f.key}
                    </code>
                  ))}
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <Button size="sm" variant="ghost" icon={<Send className="size-3.5" />} loading={busy === "test"} onClick={sendTest} disabled={!overview.sender.email}>
                    Send test til meg
                  </Button>
                  {(current.step > 0 || (ab && current.label !== "A")) && (
                    <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={() => removeVariant(current)}>
                      Fjern {current.step > 0 ? "oppfølgingen" : `variant ${current.label}`}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </Section>

          {ab && (
            <Section n={3} title="A/B-test">
              <p className="text-[13px] text-muted">
                En del av mottakerne får variantene fordelt likt. Når tiden er ute, får resten automatisk den som gjorde det best. Du kan også kåre vinneren selv.
              </p>
              <div className="grid gap-3 @2xl:grid-cols-3">
                <Field label="Andel i testen" hint={preview.data ? `${formatNumber(testSize(preview.data.count, first.length, c.test_share))} mottakere, minst 10 per variant` : undefined}>
                  <Select value={c.test_share} onChange={(e) => set({ test_share: Number(e.target.value) })}>
                    {[10, 20, 30, 50, 100].map((n) => (
                      <option key={n} value={n}>
                        {n === 100 ? "Alle (ingen vinner)" : `${n} %`}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Avgjør etter">
                  <Select value={c.decide_after_hours} onChange={(e) => set({ decide_after_hours: Number(e.target.value) })}>
                    {[24, 48, 72, 120].map((n) => (
                      <option key={n} value={n}>
                        {n} timer
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Vinner er den med flest">
                  <Select value={c.metric} onChange={(e) => set({ metric: e.target.value as "click" | "open" })}>
                    <option value="click">Klikk (anbefalt)</option>
                    <option value="open">Åpninger</option>
                  </Select>
                </Field>
              </div>
            </Section>
          )}

          <Section n={ab ? 4 : 3} title="Avsender og tempo">
            <div className="grid gap-3 @2xl:grid-cols-2">
              <Field label="Fra (navn)">
                <Input value={c.from_name} onChange={(e) => set({ from_name: e.target.value })} />
              </Field>
              <Field label="Fra (adresse)" hint={overview.sender.shared_with_login ? "Samme domene som innloggingen – bør endres" : undefined}>
                <Input value={c.from_email} onChange={(e) => set({ from_email: e.target.value })} />
              </Field>
              <Field label="Svar går til" hint="Svarene havner her, ikke i avsenderadressen.">
                <Input type="email" value={c.reply_to ?? ""} onChange={(e) => set({ reply_to: e.target.value.trim() || null })} placeholder="Ingen" />
              </Field>
              <Field label="Avsender i bunnteksten" hint="Påkrevd: hvem som sender.">
                <Input value={c.sender_info} onChange={(e) => set({ sender_info: e.target.value })} />
              </Field>
              <Field label="Maks per døgn" hint={`Alle kampanjer har til sammen et tak på ${formatNumber(overview.daily_limit)} nå.`}>
                <Input type="number" min={1} max={1000} value={c.daily_cap} onChange={(e) => set({ daily_cap: Math.min(1000, Math.max(1, Number(e.target.value) || 1)) })} />
              </Field>
              <div className="-mx-2 self-end">
                <Checkbox checked={c.weekdays_only} onChange={(v) => set({ weekdays_only: v })} label="Bare hverdager 08–16" description="Gir flere åpninger og færre spamklager." />
              </div>
            </div>
          </Section>
        </div>

        <div className="space-y-5 @5xl:sticky @5xl:top-4 @5xl:self-start">
          <Card padded={false} className="overflow-hidden">
            <SectionTitle action={preview.isFetching ? <span className="text-[12px] text-muted">Oppdaterer …</span> : undefined}>Mottakere</SectionTitle>
            {preview.data ? (
              <div className="p-4">
                <div className="text-[28px] leading-none font-semibold tabular-nums">{formatNumber(preview.data.count)}</div>
                <div className="mt-1 text-[12.5px] text-muted">virksomheter får e-post, én adresse per virksomhet</div>
                <SkipList p={preview.data} />
                {samples.length > 0 && (
                  <div className="mt-3 border-t border-line pt-3">
                    <div className="mb-1.5 text-[12px] font-medium tracking-wide text-muted uppercase">Eksempler</div>
                    {samples.map((x, i) => (
                      <button
                        key={x.org_nr}
                        onClick={() => setSampleIdx(i)}
                        className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[12.5px] hover:bg-panel-2", i === sampleIdx && "bg-panel-2")}
                      >
                        <span className="truncate">{x.name ?? formatOrgNr(x.org_nr)}</span>
                        <span className="shrink-0 text-muted tabular-nums">{formatNumber(x.documents)} dok.</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : preview.error ? (
              <Muted>{errorText(preview.error)}</Muted>
            ) : (
              <Loading />
            )}
          </Card>
          {current && <MailPreview c={c} v={current} sample={sample} to={s?.email ?? "kari@eksempel.no"} />}
        </div>
      </div>
    </div>
  );
}

function Section({ n, title, action, children }: { n: number; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[14.5px] font-semibold">
          <span className="flex size-6 items-center justify-center rounded-full bg-panel-2 text-[12px] text-ink-2">{n}</span>
          {title}
        </h2>
        {action}
      </div>
      <div className="space-y-4">{children}</div>
    </Card>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn("inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition-colors", active ? "border-ink bg-ink text-bg" : "border-line-strong bg-panel text-ink-2 hover:bg-panel-2")}
    >
      {children}
    </button>
  );
}

function SkipList({ p }: { p: OutreachAudiencePreview }) {
  const rows: [string, number][] = (
    [
      ["Er allerede kunder", p.skipped.customers],
      ["Står på sperrelisten", p.skipped.suppressed],
      ["Delt adresse (hoppes over)", p.skipped.shared],
      ["Enkeltpersonforetak", p.skipped.persons],
      ["Kontaktet siste 30 dager", p.skipped.recent],
      ["Står i en annen kampanje", p.skipped.other],
      ["Ikke sjekket i Brønnøysund ennå", p.skipped.unchecked],
    ] as [string, number][]
  ).filter(([, n]) => n > 0);
  if (!rows.length) return null;
  return (
    <div className="mt-3 space-y-0.5 text-[12.5px] text-muted">
      <div className="font-medium text-ink-2">Holdes utenfor</div>
      {rows.map(([label, n]) => (
        <div key={label} className="flex justify-between gap-3">
          <span>{label}</span>
          <span className="tabular-nums">{formatNumber(n)}</span>
        </div>
      ))}
    </div>
  );
}

function MailPreview({ c, v, sample, to }: { c: OutreachCampaignInput; v: OutreachVariant; sample: OutreachMergeData; to: string }) {
  const subject = mergeOutreach(v.subject, sample);
  const paragraphs = mergeOutreach(v.body, sample)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return (
    <Card padded={false} className="overflow-hidden">
      <SectionTitle>Forhåndsvisning</SectionTitle>
      <div className="space-y-0.5 border-b border-line px-4 py-3 text-[12.5px]">
        <div>
          <span className="text-muted">Fra:</span> {c.from_name} &lt;{c.from_email}&gt;
        </div>
        <div>
          <span className="text-muted">Til:</span> {to}
        </div>
        <div className="font-semibold">{subject || <span className="text-muted">Mangler emne</span>}</div>
      </div>
      <div className="bg-panel-2/60 p-4">
        <div className="rounded-lg bg-white p-5 text-[13.5px] leading-relaxed text-[#1f1d1a] shadow-sm">
          {paragraphs.map((p, i) => (
            <p key={i} className="mb-3 whitespace-pre-line">
              {p}
            </p>
          ))}
          <span className="mt-1 inline-block rounded-lg bg-[#1f1d1a] px-4 py-2.5 text-[13.5px] font-semibold text-white">{mergeOutreach(v.cta, sample) || "Knapp"}</span>
          <p className="mt-5 border-t border-[#eee] pt-3 text-[11.5px] text-[#7a7368]">
            {c.sender_info || "Avsender mangler"}. Du får denne e-posten fordi {sample.name?.trim() || "virksomheten"} har dokumenter som venter i Næringsmappa. <u>Meld deg av</u>.
          </p>
        </div>
      </div>
    </Card>
  );
}

// ─── Resultater (startet) ────────────────────────────────────────────────────

const STAGE: Record<OutreachStage, { label: string; tone: Tone }> = {
  waiting: { label: "Venter på testen", tone: "neutral" },
  queued: { label: "I kø", tone: "neutral" },
  stopped: { label: "Stoppet", tone: "neutral" },
  sent: { label: "Sendt", tone: "neutral" },
  delivered: { label: "Levert", tone: "neutral" },
  opened: { label: "Åpnet", tone: "info" },
  clicked: { label: "Klikket", tone: "accent" },
  landed: { label: "Kom til siden", tone: "accent" },
  signed_up: { label: "Registrerte seg", tone: "ok" },
  requested: { label: "Ba om tilgang", tone: "ok" },
  org: { label: "Opprettet konto", tone: "ok" },
  documents: { label: "Hentet dokumenter", tone: "ok" },
  paid: { label: "Betaler", tone: "ok" },
  unsubscribed: { label: "Meldt av", tone: "warn" },
  bounced: { label: "Feilet", tone: "bad" },
};

function Results({ d }: { d: OutreachCampaignDetail }) {
  const navigate = useNavigate();
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const [stage, setStage] = useState<OutreachStage | "all">("all");
  const [cap, setCap] = useState(d.daily_cap);
  const f = d.funnel;
  const s = CAMPAIGN_STATUS[d.status];
  const first = d.variants.filter((v) => v.step === 0);
  const ab = first.length > 1;

  const status = (action: "pause" | "resume" | "stop") => run(action, () => api(`/admin/outreach/campaigns/${d.id}/status`, { body: { action } }), action === "pause" ? "Pauset" : action === "resume" ? "Sender igjen" : "Stoppet");
  const stop = async () => {
    const yes = await confirm({ title: "Stoppe kampanjen?", message: "Ingen flere e-poster blir sendt, heller ikke oppfølginger. Dette kan ikke angres, men du kan kopiere kampanjen.", confirm: "Stopp", danger: true });
    if (yes) await status("stop");
  };
  const copy = async () => {
    const r = await run("copy", () => api<{ id: string }>(`/admin/outreach/campaigns/${d.id}/copy`, { body: {} }), "Kopiert til nytt utkast");
    if (r) navigate(`/admin/utsendelser/${r.id}`);
  };
  const pickWinner = async (label: string) => {
    const yes = await confirm({ title: `Velge variant ${label}?`, message: `De ${formatNumber(d.waiting)} som venter, får variant ${label}.`, confirm: `Send variant ${label}` });
    if (yes) await run("winner", () => api(`/admin/outreach/campaigns/${d.id}/winner`, { body: { label } }), `Variant ${label} sendes til resten`);
  };

  const shown = stage === "all" ? d.recipients : d.recipients.filter((r) => r.stage === stage);

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      {dialog}
      <PageHeader
        crumbs={crumbs(d.name)}
        title={d.name || "Kampanje"}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={s.tone} dot={d.status === "running"}>
              {s.label}
            </Badge>
            {d.started_at && <span>Startet {formatDateTime(d.started_at)}</span>}
            {d.queued > 0 && d.status === "running" && <span>· {formatNumber(d.queued)} i kø</span>}
          </span>
        }
        actions={
          <>
            <Button icon={<Copy className="size-4" />} loading={busy === "copy"} onClick={copy}>
              Kopier
            </Button>
            {d.status === "running" && (
              <Button icon={<Pause className="size-4" />} loading={busy === "pause"} onClick={() => status("pause")}>
                Pause
              </Button>
            )}
            {d.status === "paused" && (
              <Button variant="primary" icon={<Play className="size-4" />} loading={busy === "resume"} onClick={() => status("resume")}>
                Fortsett
              </Button>
            )}
            {(d.status === "running" || d.status === "paused") && (
              <Button variant="ghost" icon={<Square className="size-4" />} loading={busy === "stop"} onClick={stop}>
                Stopp
              </Button>
            )}
          </>
        }
      />
      <div className="mb-5 grid grid-cols-2 gap-3 @3xl:grid-cols-5">
        <Stat label="Mottakere" value={formatNumber(f.recipients)} hint={`${formatNumber(f.sent)} har fått e-post`} />
        <Stat label="Åpnet" value={pct(f.opened, f.sent)} hint={`${formatNumber(f.opened)} virksomheter`} />
        <Stat label="Klikket" value={pct(f.clicked, f.sent)} hint={`${formatNumber(f.clicked)} virksomheter`} />
        <Stat label="Ba om tilgang" value={formatNumber(f.requested)} hint={`${formatNumber(f.org)} har fått konto · ${formatNumber(f.documents)} har hentet dokumenter`} />
        <Stat label="Meldt av / feilet" value={`${formatNumber(f.unsubscribed)} / ${formatNumber(f.bounced)}`} tone={f.sent && (f.unsubscribed + f.bounced) / f.sent > 0.05 ? "warn" : undefined} hint={pct(f.unsubscribed + f.bounced, f.sent)} />
      </div>

      <div className="mb-5 grid gap-5 @4xl:grid-cols-2">
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Hvor de faller av</SectionTitle>
          <Funnel d={d} />
        </Card>
        <div className="space-y-5">
          {ab && (
            <Card padded={false} className="overflow-hidden">
              <SectionTitle action={d.winner ? <Badge tone="accent">Vinner: {d.winner}</Badge> : undefined}>A/B-test (testgruppen)</SectionTitle>
              <table className="w-full text-[13px]">
                <thead className="border-b border-line">
                  <tr>
                    <Th>Variant</Th>
                    <Th className="text-right">Sendt</Th>
                    <Th className="text-right">Åpnet</Th>
                    <Th className="text-right">Klikket</Th>
                    <Th className="text-right">Ba om tilgang</Th>
                    <Th className="text-right">Konto</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {d.variant_stats.map((v) => (
                    <tr key={v.label} className="border-b border-line last:border-0">
                      <Td>
                        <div className="flex items-center gap-1.5 font-medium">
                          {v.label}
                          {d.winner === v.label && <Trophy className="size-3.5 text-accent" />}
                        </div>
                        <div className="max-w-52 truncate text-[12px] text-muted">{first.find((x) => x.label === v.label)?.subject}</div>
                      </Td>
                      <Td className="text-right tabular-nums">{formatNumber(v.sent)}</Td>
                      <Td className="text-right tabular-nums">{pct(v.opened, v.sent)}</Td>
                      <Td className="text-right tabular-nums">{pct(v.clicked, v.sent)}</Td>
                      <Td className="text-right tabular-nums">{formatNumber(v.requested)}</Td>
                      <Td className="text-right tabular-nums">{formatNumber(v.org)}</Td>
                      <Td className="text-right">
                        {!d.winner && d.waiting > 0 && d.status !== "done" && (
                          <Button size="sm" variant="ghost" loading={busy === "winner"} onClick={() => pickWinner(v.label)}>
                            Velg
                          </Button>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!d.winner && d.waiting > 0 && (
                <div className="border-t border-line px-4 py-2.5 text-[12.5px] text-muted">
                  {formatNumber(d.waiting)} venter. Vinneren kåres etter {d.metric === "click" ? "klikk" : "åpninger"} {d.decide_after_hours} timer etter at siste testmottaker fikk e-posten, eller når du velger selv.
                </div>
              )}
            </Card>
          )}
          <Card>
            <div className="mb-3 text-[13.5px] font-semibold">Tempo og innstillinger</div>
            <KeyValues
              items={[
                ["Fra", `${d.from_name} <${d.from_email}>`],
                ["Svar til", d.reply_to ?? "–"],
                ["Når", d.weekdays_only ? "Hverdager 08–16" : "Hele døgnet"],
                ["Oppfølginger", d.variants.filter((v) => v.step > 0).map((v) => `etter ${v.delay_days} d`).join(", ") || "Ingen"],
                ["Siste døgn", `${formatNumber(d.sent_24h)} sendt`],
              ]}
            />
            {d.status !== "done" && (
              <div className="mt-3 flex items-end gap-2">
                <Field label="Maks per døgn" className="w-36">
                  <Input type="number" min={1} max={1000} value={cap} onChange={(e) => setCap(Math.min(1000, Math.max(1, Number(e.target.value) || 1)))} />
                </Field>
                <Button
                  disabled={cap === d.daily_cap}
                  loading={busy === "pace"}
                  onClick={() => run("pace", () => api(`/admin/outreach/campaigns/${d.id}/pace`, { body: { daily_cap: cap, weekdays_only: d.weekdays_only } }), "Tempoet er endret")}
                >
                  Lagre
                </Button>
              </div>
            )}
          </Card>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[14.5px] font-semibold">Mottakere</h2>
        <Select className="w-52" value={stage} onChange={(e) => setStage(e.target.value as OutreachStage | "all")}>
          <option value="all">Alle ({formatNumber(d.recipients.length)})</option>
          {(Object.keys(STAGE) as OutreachStage[]).map((k) => {
            const n = d.recipients.filter((r) => r.stage === k).length;
            return n ? (
              <option key={k} value={k}>
                {STAGE[k].label} ({formatNumber(n)})
              </option>
            ) : null;
          })}
        </Select>
      </div>
      <Table minWidth={900}>
        <thead className="border-b border-line">
          <tr>
            <Th>Virksomhet</Th>
            <Th>E-post</Th>
            {ab && <Th>Variant</Th>}
            <Th>Status</Th>
            <Th>Sendt</Th>
            <Th>Åpnet</Th>
            <Th>Klikket</Th>
          </tr>
        </thead>
        <tbody>
          {shown.slice(0, 500).map((r) => (
            <tr key={r.id} className="border-b border-line last:border-0">
              <Td>
                <div className="font-medium">{r.org_name ?? "Ukjent navn"}</div>
                <div className="text-[12px] text-muted">{formatOrgNr(r.org_nr)}</div>
              </Td>
              <Td className="text-[12.5px]">
                {r.email}
                {r.contact && <div className="text-muted">{r.contact}</div>}
              </Td>
              {ab && <Td>{r.variant ?? <span className="text-muted">–</span>}</Td>}
              <Td>
                {r.org_id ? (
                  <Link to={`/admin/orgs/${r.org_id}`}>
                    <Badge tone={STAGE[r.stage].tone}>{STAGE[r.stage].label}</Badge>
                  </Link>
                ) : (
                  <Badge tone={STAGE[r.stage].tone}>{STAGE[r.stage].label}</Badge>
                )}
                {r.stop_reason && <div className="mt-0.5 text-[12px] text-muted">{r.stop_reason}</div>}
                {r.messages > 1 && <div className="mt-0.5 text-[12px] text-muted">{r.messages} e-poster</div>}
              </Td>
              <Td className="text-[12.5px]">
                <Ago at={r.last_sent_at} empty={r.next_at && r.stage === "queued" ? `Fra ${formatDateTime(r.next_at)}` : "–"} />
              </Td>
              <Td className="text-[12.5px]">
                <Ago at={r.opened_at} />
              </Td>
              <Td className="text-[12.5px]">
                <Ago at={r.clicked_at} />
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {shown.length > 500 && <div className="mt-2 text-[12.5px] text-muted">Viser 500 av {formatNumber(shown.length)}.</div>}
    </div>
  );
}

function Funnel({ d }: { d: OutreachCampaignDetail }) {
  const f = d.funnel;
  const steps: [string, number][] = [
    ["Sendt", f.sent],
    // Uten leveringsdata fra Resend-webhooken er «Levert» bare de som har åpnet, og ser ut som et stort frafall
    ...(f.delivered > f.opened ? ([["Levert", f.delivered]] as [string, number][]) : []),
    ["Åpnet", f.opened],
    ["Klikket", f.clicked],
    ["Kom til siden", f.landed],
    ["Registrerte seg", f.signed_up],
    ["Ba om tilgang", f.requested],
    ["Opprettet konto", f.org],
    ["Hentet dokumenter", f.documents],
    ["Betaler", f.paid],
  ];
  const top = Math.max(1, f.sent);
  return (
    <div className="space-y-2 p-4">
      {steps.map(([label, n], i) => {
        const prev = i ? steps[i - 1][1] : null;
        return (
          <div key={label}>
            <div className="mb-1 flex justify-between gap-2 text-[12.5px]">
              <span>{label}</span>
              <span className="text-muted tabular-nums">
                {formatNumber(n)}
                {prev != null && prev > 0 && <span className="ml-2">{pct(n, prev)} av forrige</span>}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-panel-2">
              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(n ? 1.5 : 0, (n / top) * 100)}%` }} />
            </div>
          </div>
        );
      })}
      <p className="pt-1 text-[12px] text-muted">Åpninger er usikre: mange e-postprogrammer blokkerer bilder, og noen åpner alt automatisk. Klikk og kontoer er sikrere tall. Kommuner og virksomheter uten Vipps ber om tilgang og venter på LAFT. Den som får konto direkte med Vipps, telles også som «Ba om tilgang». Registreringer telles på org.nr, også når personen bruker en annen e-postadresse enn den vi sendte til.</p>
    </div>
  );
}
