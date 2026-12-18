import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ExternalLink, LayoutDashboard, PanelTop, Sparkles } from "lucide-react";
import { partLabel, type Artifact, type ArtifactPlaceType, type TreeProperty } from "@shared/types";
import { useAgentPanel, useOrg, useOrgApi, useOrgQuery, useSetFocus } from "@/lib/app";
import { useLeaseModules } from "@/lib/modules";
import { ENTITY_PATHS } from "@/lib/format";
import { Badge, Button, Checkbox, EmptyState, Field, Loading, Modal, Select, Tabs, useToast } from "@/components/ui";
import { ArtifactFrame } from "@/features/artifacts/ArtifactFrame";

export type Place = { type: ArtifactPlaceType; id: string };

/** Det mest presise stedet siden er knyttet til */
export function placeOf(a: Artifact): Place | null {
  if (a.room_id) return { type: "room", id: a.room_id };
  if (a.floor_id) return { type: "floor", id: a.floor_id };
  if (a.part_id) return { type: "part", id: a.part_id };
  if (a.building_id) return { type: "building", id: a.building_id };
  if (a.property_id) return { type: "property", id: a.property_id };
  return null;
}

export function placePath(orgId: string, place: Place) {
  return `/o/${orgId}/${ENTITY_PATHS[place.type]}/${place.id}`;
}

/** Sider på stedet og under det. «tabs» er sidene som står direkte her og skal vises som egen fane. */
export function usePlacePages(place: Place) {
  const mods = useLeaseModules();
  const list = useOrgQuery<Artifact[]>(mods.sider ? `/artifacts?${place.type}_id=${place.id}` : null);
  const pages = list.data ?? [];
  const here = (a: Artifact) => {
    const p = placeOf(a);
    return p?.type === place.type && p.id === place.id;
  };
  const tabs = pages.filter((a) => a.place_tab && here(a));
  return { pages, tabs, here, isLoading: list.isLoading, enabled: mods.sider };
}

/** Valgt sidefane fra ?side=, hvis den finnes blant fanene */
export function usePageTab(tabs: Artifact[]) {
  const [params, setParams] = useSearchParams();
  const active = tabs.find((a) => a.id === params.get("side")) ?? null;
  const open = (id: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set("side", id);
        else next.delete("side");
        next.delete("tab");
        return next;
      },
      { replace: true },
    );
  return { active, open };
}

type ViewedArtifact = Pick<Artifact, "title" | "id" | "current_version" | "building_id" | "property_id" | "part_id" | "floor_id" | "room_id" | "place_label">;

/** Samme side og sted enten siden åpnes alene, som fane på et sted eller i en modell. */
export function useArtifactFocus(page: ViewedArtifact | undefined, version: number | null, loading: boolean) {
  useSetFocus("artifact", page?.id, page?.title, undefined, {
    kind: "artifacts",
    filters: {
      ...(version && { version: String(version) }),
      ...(page?.property_id && { property_id: page.property_id }),
      ...(page?.building_id && { building_id: page.building_id }),
      ...(page?.part_id && { part_id: page.part_id }),
      ...(page?.floor_id && { floor_id: page.floor_id }),
      ...(page?.room_id && { room_id: page.room_id }),
    },
    summary: [
      ...(page?.place_label ? [page.place_label] : []),
      ...(version ? [version === page?.current_version ? `Versjon ${version}` : `Eldre versjon ${version} av ${page?.current_version}`] : []),
    ],
    loading,
  });
}

/** En side vist inne i stedet, som fane */
export function PlacePageView({ artifact }: { artifact: ViewedArtifact }) {
  const { orgId, org } = useOrg();
  const html = useOrgQuery<{ html: string; version: number }>(`/artifacts/${artifact.id}/html?version=${artifact.current_version}`);
  useArtifactFocus(artifact, artifact.current_version, html.isLoading);
  return (
    <div>
      <div className="mb-2 flex items-center justify-end gap-3 text-[12.5px] text-muted">
        <Link to={`/o/${orgId}/artifacts/${artifact.id}`} className="flex items-center gap-1 hover:text-ink">
          <ExternalLink className="size-3.5" />
          Åpne som egen side
        </Link>
      </div>
      <div className="h-[calc(100dvh-230px)] min-h-[480px] overflow-hidden rounded-xl border border-line bg-panel">
        {html.data ? (
          <ArtifactFrame
            key={`${artifact.id}-${html.data.version}`}
            html={html.data.html}
            artifactId={artifact.id}
            buildingId={artifact.building_id}
            propertyId={artifact.property_id}
            partId={artifact.part_id}
            floorId={artifact.floor_id}
            roomId={artifact.room_id}
            orgName={org.name}
            orgId={orgId}
          />
        ) : (
          <Loading />
        )}
      </div>
    </div>
  );
}

/** Faner for steder som ellers ikke har faner: «Oversikt» pluss én per side */
export function PlaceTabs({ place, children }: { place: Place; children: ReactNode }) {
  const { tabs } = usePlacePages(place);
  const { active, open } = usePageTab(tabs);
  if (!tabs.length) return <>{children}</>;
  return (
    <>
      <Tabs
        value={active?.id ?? ""}
        onChange={(v) => open(v || null)}
        tabs={[{ value: "", label: "Oversikt" }, ...tabs.map((a) => ({ value: a.id, label: a.title }))]}
      />
      {active ? <PlacePageView key={active.id} artifact={active} /> : children}
    </>
  );
}

/** Kort for sidene knyttet til stedet */
export function PlacePagesList({
  place,
  name,
  title = "Sider",
  showEmpty,
  className = "mt-8",
}: {
  place: Place;
  name: string;
  title?: string;
  showEmpty?: boolean;
  className?: string;
}) {
  const { orgId } = useOrg();
  const panel = useAgentPanel();
  const agents = useOrgQuery<{ id: string; template: string | null }[]>("/agents");
  const { pages, here, enabled, isLoading } = usePlacePages(place);
  const builder = agents.data?.find((a) => a.template === "sidebygger")?.id;
  if (!enabled || (!showEmpty && !pages.length)) return null;
  const word = { property: "eiendommen", building: "bygget", part: "seksjonen", floor: "etasjen", room: "rommet" }[place.type];
  const ask = () =>
    panel.ask(`Lag en side (artifact) for ${word} «${name}» (plank://${place.type}/${place.id}) og knytt den til ${word} som egen fane. Foreslå først hva den bør vise.`, {
      agentId: builder,
      newConversation: true,
    });
  return (
    <section className={className}>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">{title}</h2>
        <Button size="sm" icon={<Sparkles className="size-3.5" />} onClick={ask}>
          Lag side med agent
        </Button>
      </div>
      {isLoading ? (
        <Loading />
      ) : pages.length ? (
        <div className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {pages.map((a) => (
            <Link key={a.id} to={`/o/${orgId}/artifacts/${a.id}`} className="rounded-xl border border-line bg-panel p-4 hover:border-line-strong">
              <div className="mb-2 flex items-center gap-2">
                <LayoutDashboard className="size-5 text-accent" />
                {a.place_tab && here(a) ? (
                  <Badge className="ml-auto">
                    <PanelTop className="size-3" />
                    Fane
                  </Badge>
                ) : null}
              </div>
              <div className="font-semibold">{a.title}</div>
              <div className="mt-0.5 line-clamp-2 text-[12.5px] text-muted">{a.description}</div>
              {!here(a) && a.place_label && <div className="mt-2 truncate text-[12px] text-muted">{a.place_label}</div>}
            </Link>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<LayoutDashboard className="size-5" />}
          title="Ingen sider her ennå"
          description="Be en agent lage et dashboard, en rapport eller en sjekkliste med levende data. Den kan vises som egen fane her."
        />
      )}
    </section>
  );
}

// ─── Knytt side til sted ─────────────────────────────────────────────────────

type PlaceOption = { value: string; label: string };

function placeOptions(tree: TreeProperty[]): PlaceOption[] {
  const out: PlaceOption[] = [];
  const pad = (n: number) => "\u2003".repeat(n);
  for (const p of tree) {
    out.push({ value: `property:${p.id}`, label: p.name });
    for (const b of p.buildings) {
      out.push({ value: `building:${b.id}`, label: `${pad(1)}${b.name}` });
      const walk = (parent: string | null, depth: number) => {
        for (const part of b.parts.filter((x) => x.parent_id === parent)) {
          const name = partLabel(part);
          const kind = name.toLocaleLowerCase("nb").includes(part.kind.toLocaleLowerCase("nb")) ? "" : `${part.kind}: `;
          out.push({ value: `part:${part.id}`, label: `${pad(depth)}${kind}${name}` });
          if (depth < 8) walk(part.id, depth + 1);
        }
      };
      walk(null, 2);
      for (const f of b.floors) out.push({ value: `floor:${f.id}`, label: `${pad(2)}${f.name}` });
    }
  }
  return out;
}

export function PlacePickerModal({ artifact, open, onClose }: { artifact: Artifact; open: boolean; onClose: () => void }) {
  const call = useOrgApi();
  const toast = useToast();
  const tree = useOrgQuery<TreeProperty[]>(open ? "/portfolio/tree" : null);
  const current = placeOf(artifact);
  const [value, setValue] = useState("");
  const [tab, setTab] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setValue(current ? `${current.type}:${current.id}` : "");
      setTab(Boolean(artifact.place_tab));
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = placeOptions(tree.data ?? []);
  const known = !value || options.some((o) => o.value === value);
  const save = async () => {
    setBusy(true);
    try {
      const [type, id] = value.split(":");
      await call(`/artifacts/${artifact.id}`, { method: "PATCH", body: { place: value ? { type, id } : null, place_tab: Boolean(value) && tab } });
      toast(value ? "Siden er knyttet til stedet" : "Siden er løsnet", "ok");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Kunne ikke lagre", "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="Knytt siden til et sted"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" loading={busy} onClick={save}>
            Lagre
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Sted" hint="Siden får stedet som kontekst, og vises på stedets side.">
          <Select value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="">Ikke knyttet til noe sted</option>
            {!known && current && <option value={value}>{artifact.place_label ?? "Nåværende sted"}</option>}
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Checkbox checked={tab && Boolean(value)} disabled={!value} onChange={setTab} label="Vis som egen fane" description="Siden får en fane ved siden av «Oversikt» på stedet." />
      </div>
    </Modal>
  );
}
