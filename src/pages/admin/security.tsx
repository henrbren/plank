import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import type { AdminSecurity, AdminSession, SessionMethod } from "@shared/types";
import { Badge, Button, Card, ErrorState, Input, Loading, Modal, PageHeader, Select, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { Ago, Muted, SectionTitle, Table, Td, Th, useAdminAction } from "./shared";

export const METHOD_LABEL: Record<SessionMethod, string> = {
  lenke: "E-postlenke",
  demo: "Demolenke",
  laft: "LAFT",
  vipps: "Vipps",
  admin: "Logg inn som",
  hjelp: "Skjermbilder (hjelp)",
};

const THROTTLE_LABEL: Record<string, string> = {
  "laft-lookup": "LAFT-oppslag fra IP",
  "laft-login": "LAFT-innlogging for e-post",
  "laft-login-ip": "LAFT-innlogging fra IP",
  "resend-ip": "Ny innloggingslenke fra IP",
  "login-ip": "Innloggingslenke fra IP",
  "demo-ip": "Demolenke fra IP",
  vipps: "Vipps-innlogging fra IP",
  "org-name": "Navneoppslag fra IP",
  "role-check": "Rollesjekk fra IP",
  "access-request-ip": "Tilgangsforespørsel fra IP",
  "access-request": "Tilgangsforespørsel for e-post",
  "org-lookup": "Org-oppslag for bruker",
  sharef: "Nedlastinger fra delt lenke",
  shareq: "Oppslag fra delt side",
};

/** «Chrome på macOS» ut fra user-agent. Godt nok til å kjenne igjen en enhet. */
export function deviceLabel(ua: string | null): string {
  if (!ua) return "Ukjent enhet";
  if (ua === "Plank hjelp") return "Plank (skjermbilder)";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl|node|python|bot/i.test(ua) ? "Skript" : "Nettleser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  return os ? `${browser} på ${os}` : browser;
}

type SessionFilter = "all" | "admin" | "impersonation" | "stale";

const SESSION_FILTERS: { value: SessionFilter; label: string; test: (s: AdminSession) => boolean }[] = [
  { value: "all", label: "Alle aktive", test: () => true },
  { value: "admin", label: "Plattformadmins", test: (s) => s.platform_admin },
  { value: "impersonation", label: "Logg inn som", test: (s) => Boolean(s.impersonator_email) },
  { value: "stale", label: "Ikke brukt på 14 dager", test: (s) => (s.last_seen_at ?? s.created_at) < Date.now() - 14 * 24 * 60 * 60 * 1000 },
];

export function SessionTable({ sessions, showUser = true }: { sessions: AdminSession[]; showUser?: boolean }) {
  const { run, busy } = useAdminAction();
  if (sessions.length === 0) return <Muted>Ingen aktive innlogginger.</Muted>;
  return (
    <Table minWidth={showUser ? 900 : 680}>
      <thead className="border-b border-line bg-panel-2/40">
        <tr>
          {showUser && <Th>Bruker</Th>}
          <Th>Enhet</Th>
          <Th>Metode</Th>
          <Th>IP</Th>
          <Th>Startet</Th>
          <Th>Sist brukt</Th>
          <Th />
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {sessions.map((s) => (
          <tr key={s.id} className="hover:bg-panel-2/50">
            {showUser && (
              <Td>
                <Link to={`/admin/brukere/${s.user_id}`} className="font-medium hover:underline">
                  {s.user_name || s.user_email}
                </Link>
                <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                  {s.user_name && <span>{s.user_email}</span>}
                  {s.platform_admin && <Badge tone="info">Plattformadmin</Badge>}
                </div>
              </Td>
            )}
            <Td className="text-ink-2">
              <span title={s.user_agent ?? undefined}>{deviceLabel(s.user_agent)}</span>
              {s.current && (
                <Badge tone="ok" className="ml-1.5">
                  Denne
                </Badge>
              )}
            </Td>
            <Td>
              {s.method ? METHOD_LABEL[s.method] ?? s.method : <span className="text-muted">Ukjent</span>}
              {s.impersonator_email && <div className="text-[12px] text-warn">av {s.impersonator_email}</div>}
            </Td>
            <Td className="font-mono text-[12px] text-ink-2">{s.ip ?? <span className="text-muted">–</span>}</Td>
            <Td className="whitespace-nowrap">
              <Ago at={s.created_at} />
            </Td>
            <Td className="whitespace-nowrap">
              <Ago at={s.last_seen_at} empty="Ikke registrert" />
            </Td>
            <Td className="text-right">
              {!s.current && (
                <Button size="sm" variant="ghost" disabled={busy === s.id} onClick={() => run(s.id, () => api(`/admin/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" }), "Innloggingen er avsluttet")}>
                  Avslutt
                </Button>
              )}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function EndAllModal({ onClose }: { onClose: () => void }) {
  const { run, busy } = useAdminAction();
  const [confirm, setConfirm] = useState("");
  const submit = async () => {
    const r = await run("all", () => api<{ sessions: number }>("/admin/sessions/end-all", { body: { confirm } }), (r) => `Logget ut ${formatNumber(r.sessions)} innlogginger`);
    if (r) onClose();
  };
  return (
    <Modal open onClose={onClose} title="Logg ut alle brukere">
      <div className="space-y-3 text-[13.5px]">
        <p>
          Alle innlogginger avsluttes, også andre plattformadmins og «logg inn som». Ubrukte innloggingslenker og invitasjoner slutter å virke. Brukerne må logge inn på nytt. Bare økten du bruker
          nå beholdes.
        </p>
        <p className="text-muted">Bruk dette hvis noe tyder på at innlogginger eller lenker er kommet på avveie.</p>
        <Input placeholder="Skriv LOGG UT ALLE" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoFocus />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="danger" disabled={confirm.trim().toUpperCase() !== "LOGG UT ALLE" || busy === "all"} onClick={submit}>
            Logg ut alle
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function AdminSecurityPage() {
  const data = useQuery({ queryKey: ["admin", "security"], queryFn: () => api<AdminSecurity>("/admin/security"), refetchInterval: 60_000 });
  const [filter, setFilter] = useState<SessionFilter>("all");
  const [q, setQ] = useState("");
  const [endAll, setEndAll] = useState(false);

  const sessions = useMemo(() => {
    const test = SESSION_FILTERS.find((f) => f.value === filter)?.test ?? (() => true);
    const term = q.trim().toLowerCase();
    return (data.data?.sessions ?? []).filter((s) => test(s) && (!term || [s.user_email, s.user_name, s.ip].some((v) => v?.toLowerCase().includes(term))));
  }, [data.data, filter, q]);

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return null;
  const d = data.data;

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<ShieldCheck className="size-5" />}
        title="Innlogginger og sikkerhet"
        subtitle="Hvem som er logget inn, hvordan og hvorfra. Avslutt enkeltinnlogginger, eller alle på en gang hvis noe er kommet på avveie."
        actions={
          <Button variant="danger" onClick={() => setEndAll(true)}>
            Logg ut alle
          </Button>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 @xl:grid-cols-4 @4xl:grid-cols-8">
        <Stat label="Aktive innlogginger" value={formatNumber(d.stats.sessions)} hint={`${formatNumber(d.stats.users)} brukere`} />
        <Stat label="Innlogginger 24 t" value={formatNumber(d.stats.logins_24h)} />
        <Stat label="Logg inn som" value={d.stats.impersonations} hint="Aktive nå" tone={d.stats.impersonations ? "warn" : undefined} />
        <Stat label="Grenseforsøk 24 t" value={formatNumber(d.stats.throttled_24h)} hint="Telles mot grensene" />
        <Stat label="Sperrede brukere" value={d.stats.blocked_users} />
        <Stat label="Stengte kunder" value={d.stats.suspended_orgs} />
        <Stat label="Delte lenker" value={formatNumber(d.stats.public_shares)} to="/admin/delinger" />
        <Stat label="Plattformadmins" value={d.admins.length} />
      </div>

      <Card padded={false} className="mb-5 overflow-hidden">
        <SectionTitle
          action={
            <div className="flex items-center gap-2">
              <Input placeholder="Søk på e-post, navn eller IP" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-56" />
              <Select value={filter} onChange={(e) => setFilter(e.target.value as SessionFilter)} className="h-8 w-52">
                {SESSION_FILTERS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </Select>
            </div>
          }
        >
          Aktive innlogginger ({sessions.length}
          {d.sessions.length < d.stats.sessions ? ` av de ${d.sessions.length} sist brukte` : ""})
        </SectionTitle>
        <SessionTable sessions={sessions} />
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Forsøk som teller mot grensene, siste døgn</SectionTitle>
          {d.throttles.length === 0 ? (
            <Muted>Ingen har vært i nærheten av grensene.</Muted>
          ) : (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto">
              {d.throttles.map((t, i) => (
                <li key={`${t.kind}:${t.subject}:${i}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <div className="min-w-0">
                    <div>{THROTTLE_LABEL[t.kind] ?? t.kind}</div>
                    {t.subject && <div className="truncate font-mono text-[12px] text-muted">{t.subject}</div>}
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="tabular-nums">{formatNumber(t.n)}</div>
                    <div className="text-[12px] text-muted">
                      <Ago at={t.last_at} />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Mange innloggingslenker siste døgn</SectionTitle>
          {d.link_requests.length === 0 ? (
            <Muted>Ingen har bedt om mer enn to lenker.</Muted>
          ) : (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto">
              {d.link_requests.map((r) => (
                <li key={r.email} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <span className="min-w-0 truncate">{r.email}</span>
                  <span className="shrink-0 text-muted tabular-nums">
                    {r.n} bestilt · {r.used} brukt · <Ago at={r.last_at} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Plattformadmins</SectionTitle>
          <p className="border-b border-line px-4 py-2.5 text-[12.5px] text-muted">Styres av ADMIN_EMAILS i Worker-oppsettet. Endres med en ny deploy.</p>
          <ul className="divide-y divide-line">
            {d.admins.map((a) => (
              <li key={a.email} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                <div className="min-w-0">
                  {a.user_id ? (
                    <Link to={`/admin/brukere/${a.user_id}`} className="font-medium hover:underline">
                      {a.name || a.email}
                    </Link>
                  ) : (
                    <span className="font-medium">{a.email}</span>
                  )}
                  {a.name && <div className="text-[12px] text-muted">{a.email}</div>}
                </div>
                <span className="shrink-0 text-[12.5px] text-muted">
                  {a.user_id ? (
                    <>
                      {a.sessions} {a.sessions === 1 ? "innlogging" : "innlogginger"} · sist <Ago at={a.last_login_at} empty="aldri" />
                    </>
                  ) : (
                    "Har ikke logget inn"
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Sperret og stengt</SectionTitle>
          {d.blocked.length === 0 && d.suspended.length === 0 ? (
            <Muted>Ingen brukere er sperret og ingen kunder er stengt.</Muted>
          ) : (
            <ul className="max-h-96 divide-y divide-line overflow-y-auto">
              {d.blocked.map((u) => (
                <li key={u.id} className="px-4 py-2.5 text-[13px]">
                  <div className="flex items-center justify-between gap-3">
                    <Link to={`/admin/brukere/${u.id}`} className="font-medium hover:underline">
                      {u.name || u.email}
                    </Link>
                    <Badge tone="bad">Sperret bruker</Badge>
                  </div>
                  <div className="text-[12px] text-muted">
                    {formatDateTime(u.blocked_at)}
                    {u.blocked_reason ? ` · ${u.blocked_reason}` : ""}
                  </div>
                </li>
              ))}
              {d.suspended.map((o) => (
                <li key={o.id} className="px-4 py-2.5 text-[13px]">
                  <div className="flex items-center justify-between gap-3">
                    <Link to={`/admin/orgs/${o.id}`} className="font-medium hover:underline">
                      {o.name}
                    </Link>
                    <Badge tone="warn">Stengt kunde</Badge>
                  </div>
                  <div className="text-[12px] text-muted">
                    {formatDateTime(o.suspended_at)}
                    {o.suspended_reason ? ` · ${o.suspended_reason}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {endAll && <EndAllModal onClose={() => setEndAll(false)} />}
    </div>
  );
}
