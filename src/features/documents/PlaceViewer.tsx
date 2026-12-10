import { useState } from "react";
import type { DocumentRow } from "@shared/types";
import { useOrg, useOrgQuery } from "@/lib/app";
import { documentHref } from "./model";
import { DocumentViewer } from "./Viewer";

/**
 * Åpner dokumentene på et sted (eiendom, bygg, rom, komponent) over siden man står på.
 * Arkivet er et eget valg i visningen, så man ikke kastes ut av bygget.
 */
export function usePlaceViewer(query: string, title: string) {
  const [active, setActive] = useState<string | null>(null);
  return {
    open: setActive,
    viewer: active ? <PlaceViewer query={query} title={title} activeId={active} onActive={setActive} onClose={() => setActive(null)} /> : null,
  };
}

function PlaceViewer({ query, title, activeId, onActive, onClose }: { query: string; title: string; activeId: string; onActive: (id: string) => void; onClose: () => void }) {
  const { orgId } = useOrg();
  const rows = useOrgQuery<DocumentRow[]>(`/documents?view=rows&${query}`, { staleTime: 30_000 });
  const list = (rows.data ?? []).filter((r) => r.kind !== "ifc");
  const active = list.find((r) => r.id === activeId);
  return (
    <DocumentViewer
      orgId={orgId}
      rows={list}
      activeId={activeId}
      onActive={onActive}
      onClose={onClose}
      title={title}
      archiveHref={documentHref(orgId, active ?? { id: activeId })}
    />
  );
}
