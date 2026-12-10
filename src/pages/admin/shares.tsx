import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Share2 } from "lucide-react";
import type { AdminShare, AdminShareKind } from "@shared/types";
import { Badge, Button, EmptyState, ErrorState, Input, Loading, PageHeader, Select, useConfirm } from "@/components/ui";
import { api } from "@/lib/api";
import { Ago, Table, Td, Th, useAdminAction } from "./shared";

const KIND_LABEL: Record<AdminShareKind, string> = { document: "Dokument", folder: "Seksjonsmappe", artifact: "Side" };

function itemHref(s: AdminShare): string {
  if (s.kind === "document") return `/o/${s.org_id}/documents?dok=${s.id}`;
  if (s.kind === "folder") return `/o/${s.org_id}/parts/${s.id}`;
  return `/o/${s.org_id}/artifacts/${s.id}`;
}

type Filter = "all" | "link" | "login" | AdminShareKind;

export function AdminSharesPage() {
  const data = useQuery({ queryKey: ["admin", "shares"], queryFn: () => api<{ shares: AdminShare[] }>("/admin/shares") });
  const { run, busy } = useAdminAction();
  const { confirm, dialog } = useConfirm();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const all = useMemo(() => data.data?.shares ?? [], [data.data]);
  const shown = useMemo(() => {
    const term = q.trim().toLocaleLowerCase("nb");
    return all.filter(
      (s) =>
        (filter === "all" || s.mode === filter || s.kind === filter) &&
        (!term || [s.title, s.org_name, s.place].some((v) => v?.toLocaleLowerCase("nb").includes(term))),
    );
  }, [all, q, filter]);

  if (data.isLoading) return <Loading />;
  if (data.error) return <ErrorState error={data.error} />;

  const stop = async (s: AdminShare) => {
    const yes = await confirm({
      title: `Slutte å dele «${s.title}»?`,
      message: `Lenken slutter å virke med en gang for alle som har den. ${s.org_name} kan dele på nytt, og får da en ny lenke. Handlingen står i aktivitetsloggen til kunden.`,
      confirm: "Slutt å dele",
      danger: true,
    });
    if (yes) await run(`${s.kind}:${s.id}`, () => api(`/admin/shares/${s.kind}/${s.id}`, { method: "DELETE" }), "Delingen er stoppet");
  };

  const open = all.filter((s) => s.mode === "link").length;

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<Share2 className="size-5" />}
        title="Delinger"
        subtitle={`Dokumenter, seksjonsmapper og sider kundene deler med lenke. ${open} kan åpnes av alle som har lenken, ${all.length - open} krever innlogging.`}
      />
      {all.length === 0 ? (
        <EmptyState title="Ingenting er delt" description="Når en kunde deler et dokument, en mappe eller en side, dukker det opp her." />
      ) : (
        <>
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Input placeholder="Søk på tittel, kunde eller sted" value={q} onChange={(e) => setQ(e.target.value)} className="sm:max-w-xs" />
            <Select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="sm:w-56">
              <option value="all">Alle ({all.length})</option>
              <option value="link">Åpen lenke ({open})</option>
              <option value="login">Krever innlogging ({all.length - open})</option>
              {(Object.keys(KIND_LABEL) as AdminShareKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]} ({all.filter((s) => s.kind === k).length})
                </option>
              ))}
            </Select>
            <span className="text-[12.5px] text-muted sm:ml-auto">
              Viser {shown.length} av {all.length}
            </span>
          </div>
          <Table minWidth={860}>
            <thead className="border-b border-line bg-panel-2/40">
              <tr>
                <Th>Delt</Th>
                <Th>Kunde</Th>
                <Th>Tilgang</Th>
                <Th>Endret</Th>
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((s) => (
                <tr key={`${s.kind}:${s.id}`} className="hover:bg-panel-2/50">
                  <Td>
                    <Link to={itemHref(s)} className="font-medium hover:underline">
                      {s.title}
                    </Link>
                    <div className="text-[12px] text-muted">
                      {KIND_LABEL[s.kind]}
                      {s.place ? ` · ${s.place}` : ""}
                    </div>
                  </Td>
                  <Td>
                    <Link to={`/admin/orgs/${s.org_id}`} className="hover:underline">
                      {s.org_name}
                    </Link>
                  </Td>
                  <Td>{s.mode === "link" ? <Badge tone="warn">Alle med lenken</Badge> : <Badge tone="info">Innloggede</Badge>}</Td>
                  <Td className="whitespace-nowrap">
                    <Ago at={s.updated_at} />
                  </Td>
                  <Td className="text-right">
                    <Button size="sm" variant="ghost" disabled={busy === `${s.kind}:${s.id}`} onClick={() => stop(s)}>
                      Slutt å dele
                    </Button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
      {dialog}
    </div>
  );
}
