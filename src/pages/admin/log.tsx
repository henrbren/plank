import { useState } from "react";
import { Link } from "react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import type { AdminLogEntry } from "@shared/types";
import { Button, Card, ErrorState, Input, Loading, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { Muted } from "./shared";

const PAGE = 200;

export function LogList({ entries, compact }: { entries: AdminLogEntry[]; compact?: boolean }) {
  if (entries.length === 0) return <Muted>Ingenting logget ennå.</Muted>;
  return (
    <ul className="divide-y divide-line">
      {entries.map((e) => (
        <li key={e.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
          <div className="min-w-0">
            <div className="text-ink">{e.summary}</div>
            <div className="text-[12px] text-muted">
              {e.admin_email}
              {!compact && e.org_id && e.org_name && (
                <>
                  {" · "}
                  <Link to={`/admin/orgs/${e.org_id}`} className="hover:underline">
                    {e.org_name}
                  </Link>
                </>
              )}
              {!compact && e.target_type === "user" && e.target_id && (
                <>
                  {" · "}
                  <Link to={`/admin/brukere/${e.target_id}`} className="hover:underline">
                    bruker
                  </Link>
                </>
              )}
            </div>
          </div>
          <span className="shrink-0 text-[12px] whitespace-nowrap text-muted">{formatDateTime(e.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}

export function AdminLog() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const log = useInfiniteQuery({
    queryKey: ["admin", "log", q],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (pageParam) params.set("before", String(pageParam));
      return api<{ entries: AdminLogEntry[] }>(`/admin/log?${params}`);
    },
    getNextPageParam: (last) => (last.entries.length >= PAGE ? last.entries[last.entries.length - 1].created_at : undefined),
  });
  const entries = log.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <div className="mx-auto max-w-4xl px-4 py-7 sm:px-6">
      <PageHeader
        icon={<ScrollText className="size-5" />}
        title="Adminlogg"
        subtitle="Alt plattformadministratorer gjør: endringer på kunder og brukere, kreditter, stenging, sletting, flytting og når noen ser en kunde med lesetilgang."
      />
      <form
        className="mb-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(search.trim());
        }}
      >
        <Input placeholder="Søk i loggen (kunde, e-post, handling)" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm" />
        <Button type="submit" variant="secondary">
          Søk
        </Button>
      </form>
      {log.isLoading ? (
        <Loading />
      ) : log.error ? (
        <ErrorState error={log.error} />
      ) : (
        <Card padded={false} className="overflow-hidden">
          <LogList entries={entries} />
          {log.hasNextPage && (
            <div className="border-t border-line p-3 text-center">
              <Button variant="ghost" size="sm" loading={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>
                Vis eldre
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
