import { useDeferredValue, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Ban, LogIn, LogOut, ShieldCheck, Unlock, Users } from "lucide-react";
import type { AdminUser, AdminUserDetail } from "@shared/types";
import { Badge, Button, Card, ErrorState, Input, KeyValues, Loading, PageHeader, Select, useConfirm } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDate, formatDateTime } from "@/lib/format";
import { Ago, compare, Muted, ROLE_LABEL, SectionTitle, Table, Td, Th, useAdminAction, useImpersonate, useSort } from "./shared";
import { LogList } from "./log";
import { deviceLabel, METHOD_LABEL } from "./security";

type Filter = "all" | "blocked" | "no_org" | "never" | "admins";
const FILTERS: { value: Filter; label: string; test: (u: AdminUser) => boolean }[] = [
  { value: "all", label: "Alle", test: () => true },
  { value: "blocked", label: "Sperret", test: (u) => Boolean(u.blocked_at) },
  { value: "no_org", label: "Uten organisasjon", test: (u) => u.orgs === 0 },
  { value: "never", label: "Aldri logget inn", test: (u) => !u.last_login_at },
  { value: "admins", label: "Plattformadmin", test: (u) => u.platform_admin },
];

type SortKey = "name" | "orgs" | "login" | "created";
const SORT_VALUE: Record<SortKey, (u: AdminUser) => string | number | null> = {
  name: (u) => u.name ?? u.vipps_name ?? u.email,
  orgs: (u) => u.orgs,
  login: (u) => u.last_login_at,
  created: (u) => u.created_at,
};

function UserBadges({ user }: { user: AdminUser }) {
  return (
    <>
      {user.platform_admin && <Badge tone="accent">Plattformadmin</Badge>}
      {user.blocked_at && <Badge tone="bad">Sperret</Badge>}
    </>
  );
}

/** Organisasjonene brukeren er med i, eiere og administratorer først */
function UserOrgs({ user }: { user: AdminUser }) {
  const [open, setOpen] = useState(false);
  const list = user.org_list ?? [];
  if (!list.length) return <span className="text-muted">Ingen</span>;
  const shown = open ? list : list.slice(0, 3);
  return (
    <div className="flex max-w-xs flex-col gap-0.5">
      {shown.map((o) => (
        <div key={o.id} className="flex min-w-0 items-center gap-1.5 text-[13px]">
          <Link to={`/admin/orgs/${o.id}`} className="truncate hover:underline">
            {o.name}
          </Link>
          {o.role !== "member" && <span className="shrink-0 text-[11.5px] text-muted">{ROLE_LABEL[o.role]}</span>}
        </div>
      ))}
      {list.length > 3 && (
        <button type="button" onClick={() => setOpen((v) => !v)} className="self-start text-[12px] font-medium text-accent hover:underline">
          {open ? "Vis færre" : `+${list.length - 3} til`}
        </button>
      )}
    </div>
  );
}

export function AdminUsers() {
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const q = useDeferredValue(search.trim());
  const [filter, setFilter] = useState<Filter>("all");
  const { sort, toggle } = useSort<SortKey>("created");
  const data = useQuery({
    queryKey: ["admin", "users", q],
    queryFn: () => api<{ users: AdminUser[] }>(`/admin/users${q ? `?q=${encodeURIComponent(q)}` : ""}`),
    placeholderData: keepPreviousData,
  });
  const users = useMemo(() => data.data?.users ?? [], [data.data]);
  const shown = useMemo(() => {
    const test = FILTERS.find((f) => f.value === filter)?.test ?? (() => true);
    return users.filter(test).sort((a, b) => compare(SORT_VALUE[sort.key](a), SORT_VALUE[sort.key](b), sort.dir));
  }, [users, filter, sort]);
  const th = { sort, onSort: (k: string) => toggle(k as SortKey) };

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
      <PageHeader icon={<Users className="size-5" />} title="Brukere" subtitle="Alle som har en konto i Plank. Søk på e-post, navn, organisasjon eller org.nr. Viser de 300 nyeste treffene." />
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          placeholder="Søk på e-post, navn eller organisasjon"
          value={search}
          autoFocus
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set("q", e.target.value);
            else next.delete("q");
            setParams(next, { replace: true });
          }}
          className="sm:max-w-sm"
        />
        <Select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="sm:w-56">
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label} ({users.filter(f.test).length})
            </option>
          ))}
        </Select>
        <span className="text-[12.5px] text-muted sm:ml-auto">{data.isFetching ? "Søker …" : `${shown.length} brukere`}</span>
      </div>
      {data.isLoading ? (
        <Loading />
      ) : data.error ? (
        <ErrorState error={data.error} />
      ) : (
        <Table minWidth={780}>
          <thead className="border-b border-line bg-panel-2/40">
            <tr>
              <Th sortKey="name" {...th}>
                Bruker
              </Th>
              <Th sortKey="orgs" {...th}>
                Organisasjoner
              </Th>
              <Th sortKey="login" {...th}>
                Sist innlogget
              </Th>
              <Th>Økter</Th>
              <Th sortKey="created" {...th}>
                Opprettet
              </Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {shown.map((u) => (
              <tr key={u.id} className="hover:bg-panel-2/50">
                <Td>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link to={`/admin/brukere/${u.id}`} className="font-medium hover:underline">
                      {u.name ?? u.vipps_name ?? u.email}
                    </Link>
                    <UserBadges user={u} />
                  </div>
                  {(u.name ?? u.vipps_name) && <div className="text-[12px] text-muted">{u.email}</div>}
                </Td>
                <Td>
                  <UserOrgs user={u} />
                </Td>
                <Td className="whitespace-nowrap">
                  <Ago at={u.last_login_at} empty="Aldri" />
                </Td>
                <Td className="tabular-nums">{u.sessions || <span className="text-muted">0</span>}</Td>
                <Td className="whitespace-nowrap text-muted">{formatDate(u.created_at)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

export function AdminUserPage() {
  const { userId } = useParams();
  const data = useQuery({ queryKey: ["admin", "user", userId], queryFn: () => api<AdminUserDetail>(`/admin/users/${userId}`), enabled: Boolean(userId) });
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const impersonate = useImpersonate();
  const [reason, setReason] = useState("");

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return null;
  const { user, memberships, sessions, laft, log } = data.data;

  return (
    <div className="mx-auto max-w-5xl px-4 py-7 sm:px-6">
      <Link to="/admin/brukere" className="mb-4 flex w-fit items-center gap-1.5 text-[13px] text-muted hover:text-ink">
        <ArrowLeft className="size-3.5" />
        Alle brukere
      </Link>
      <PageHeader
        icon={user.platform_admin ? <ShieldCheck className="size-5" /> : <Users className="size-5" />}
        title={user.name ?? user.vipps_name ?? user.email}
        subtitle={user.email}
        actions={
          <>
            <UserBadges user={user} />
            <Button
              variant="secondary"
              icon={<LogIn className="size-3.5" />}
              disabled={user.platform_admin || Boolean(user.blocked_at)}
              loading={impersonate.busy === user.id}
              onClick={() => void impersonate.start(user)}
            >
              Logg inn som
            </Button>
            <Button
              variant="secondary"
              icon={<LogOut className="size-3.5" />}
              disabled={user.sessions === 0}
              loading={busy === "signout"}
              onClick={() => run("signout", () => api<{ sessions: number }>(`/admin/users/${user.id}/signout`, { body: {} }), (r) => `Logget ut ${r.sessions} økter`)}
            >
              Logg ut overalt
            </Button>
          </>
        }
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="p-5">
          <KeyValues
            items={[
              ["Navn", user.name ?? "–"],
              ["Navn fra Vipps", user.vipps_name ?? "–"],
              ["Opprettet", formatDateTime(user.created_at)],
              ["Sist innlogget", <Ago key="l" at={user.last_login_at} empty="Aldri" />],
              ["Aktive økter", user.sessions],
              ["Bruker-id", <code key="id" className="text-[12px]">{user.id}</code>],
            ]}
          />
        </Card>
        <Card className="p-5">
          <h3 className="mb-1 text-[13.5px] font-semibold">{user.blocked_at ? "Kontoen er sperret" : "Sperr kontoen"}</h3>
          {user.blocked_at ? (
            <>
              <p className="mb-4 text-[13px] text-muted">
                Sperret {formatDateTime(user.blocked_at)}
                {user.blocked_reason ? `: ${user.blocked_reason}` : ""}. Brukeren kommer ikke inn i noen organisasjon.
              </p>
              <Button variant="secondary" icon={<Unlock className="size-3.5" />} loading={busy === "block"} onClick={() => run("block", () => api(`/admin/users/${user.id}/block`, { body: { blocked: false } }), "Sperren er opphevet")}>
                Opphev sperren
              </Button>
            </>
          ) : (
            <>
              <p className="mb-4 text-[13px] text-muted">Logger brukeren ut overalt og stopper nye innlogginger. Medlemskapene blir stående, så alt er som før hvis du opphever sperren.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input placeholder="Grunn (vises bare for admin)" value={reason} onChange={(e) => setReason(e.target.value)} />
                <Button
                  variant="danger"
                  icon={<Ban className="size-3.5" />}
                  disabled={user.platform_admin}
                  loading={busy === "block"}
                  onClick={async () => {
                    const yes = await confirm({ title: "Sperre kontoen?", message: `${user.email} blir logget ut og kommer ikke inn igjen før du opphever sperren.`, confirm: "Sperr", danger: true });
                    if (yes) void run("block", () => api(`/admin/users/${user.id}/block`, { body: { blocked: true, reason: reason.trim() || null } }), "Kontoen er sperret");
                  }}
                >
                  Sperr
                </Button>
              </div>
              {user.platform_admin && <p className="mt-2 text-[12px] text-muted">Plattformadministratorer kan ikke sperres herfra. Fjern dem fra ADMIN_EMAILS først.</p>}
            </>
          )}
        </Card>
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Organisasjoner ({memberships.length})</SectionTitle>
          {memberships.length === 0 ? (
            <Muted>Ikke medlem av noen organisasjon.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {memberships.map((m) => (
                <li key={m.org_id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <Link to={`/admin/orgs/${m.org_id}`} className="block truncate text-[13.5px] font-medium hover:underline">
                      {m.org_name}
                    </Link>
                    <div className="text-[12px] text-muted">
                      {m.role === "member" ? [m.can_edit ? "kan endre" : "lesetilgang", m.scope === "limited" ? "utvalgte bygg" : null, m.expires_at ? `til ${formatDate(m.expires_at)}` : null].filter(Boolean).join(", ") : "full tilgang"} · siden{" "}
                      {formatDate(m.created_at)}
                    </div>
                  </div>
                  <Badge>{ROLE_LABEL[m.role]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Aktive økter ({sessions.length})</SectionTitle>
          {sessions.length === 0 ? (
            <Muted>Ikke logget inn noe sted.</Muted>
          ) : (
            <ul className="divide-y divide-line">
              {sessions.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
                  <div className="min-w-0">
                    <div className="truncate" title={s.user_agent ?? undefined}>
                      {deviceLabel(s.user_agent)}
                      {s.method && <span className="text-muted"> · {METHOD_LABEL[s.method] ?? s.method}</span>}
                      {s.current && <span className="text-ok"> · denne</span>}
                    </div>
                    <div className="text-[12px] text-muted">
                      {s.ip ? `${s.ip} · ` : ""}logget inn {formatDateTime(s.created_at)} · sist brukt <Ago at={s.last_seen_at} empty="ukjent" /> · utløper {formatDate(s.expires_at)}
                    </div>
                    {s.impersonator_email && <div className="text-[12px] text-warn">«Logg inn som» av {s.impersonator_email}</div>}
                  </div>
                  {!s.current && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === s.id}
                      onClick={() => run(s.id, () => api(`/admin/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" }), "Innloggingen er avsluttet")}
                    >
                      Avslutt
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {laft.length > 0 && (
          <Card padded={false} className="overflow-hidden">
            <SectionTitle>LAFT-kontoer</SectionTitle>
            <ul className="divide-y divide-line">
              {laft.map((a, i) => (
                <li key={i} className="px-4 py-2.5 text-[13px]">
                  <div className="font-medium">{a.area_name ?? a.server_name ?? "LAFT"}</div>
                  <div className="text-[12px] text-muted">
                    {[a.email, a.role, a.status].filter(Boolean).join(" · ")} · {formatDate(a.updated_at)}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <Card padded={false} className="overflow-hidden">
          <SectionTitle>Adminlogg</SectionTitle>
          <LogList entries={log} />
        </Card>
      </div>
      {dialog}
      {impersonate.dialog}
    </div>
  );
}