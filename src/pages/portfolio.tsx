import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { Federation } from "@shared/ifc";
import { Blocks, Box, Building2, DoorOpen, Ellipsis, FileText, Layers, MapPin, Pencil, Plus, Printer, QrCode, Share2, Sparkles, Trash2, Upload } from "lucide-react";
import { DOCUMENT_KINDS, partLabel, type Building, type BuildingPart, type Component, type Document, type DocumentBrief, type Floor, type Property, type Room, type Task } from "@shared/types";
import { useAgentPanel, useFocusView, useOrg, useOrgApi, useOrgQuery, useSetFocus } from "@/lib/app";
import { useLeaseModules } from "@/lib/modules";
import { useListSelection, usePlaceTables, useRowSelection } from "@/lib/rowSelection";
import { BuildingLeases } from "@/features/desk/edit";
import { boenhetLabel, formatArea, formatDate } from "@/lib/format";
import { Button, ButtonLink, Card, CardHeader, cn, EmptyState, ErrorState, IconButton, Input, KeyValues, Loading, Menu, MenuItem, PageHeader, Stat, Tabs, useConfirm } from "@/components/ui";
import { BuildingFormModal, ComponentFormModal, FloorFormModal, PartFormModal, PropertyFormModal, RoomFormModal, TaskFormModal, UploadModal } from "@/components/forms";
import { PlacePagesList, PlacePageView, PlaceTabs, usePageTab, usePlacePages } from "@/features/places/PlacePages";
import { BuildingBim, ModelLink } from "@/features/ifc/BuildingBim";
import { FloorplanModal } from "@/features/floorplan/FloorplanModal";
import { PlaceCover, PlaceFrame } from "@/features/places/PlacePhoto";
import { FloorStack, stackLayout } from "@/features/places/FloorStack";
import { ComponentTable, DocumentTable, SelectionBar, SelectionCheckbox, TableShell, TaskTable } from "@/components/lists";
import { PartShareModal, PartsShareAllModal } from "@/features/share/DocumentShare";
import { QrBulkModal, QrModal } from "@/features/qr/QrModal";
import { BoligmappaBuildingStatus } from "@/features/boligmappa/BuildingStatus";
import { usePlaceViewer } from "@/features/documents/PlaceViewer";

function useDelete(path: string, label: string, after: string, message = "Dette kan ikke angres. Underliggende etasjer og rom slettes også.") {
  const call = useOrgApi();
  const navigate = useNavigate();
  const { confirm, dialog } = useConfirm();
  const run = async () => {
    const ok = await confirm({ title: `Slette ${label}?`, message, confirm: "Slett", danger: true });
    if (!ok) return;
    await call(path, { method: "DELETE" });
    navigate(after);
  };
  return { run, dialog };
}

type PlaceUnit = { bmn: string; name: string; unit_number: string | null; address: string | null };

function UnitList({ units }: { units: PlaceUnit[] | undefined }) {
  if (!units?.length) return null;
  const shown = units.slice(0, 40);
  return (
    <div className="mb-8">
      <h2 className="mb-3 text-[15px] font-semibold">Boenheter</h2>
      <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
        {shown.map((unit) => (
          <li key={unit.bmn} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-[13.5px]">
            <span className="font-medium">{boenhetLabel(unit.unit_number, unit.name)}</span>
            {unit.address && unit.address !== unit.name ? <span className="truncate text-[12.5px] text-muted">{unit.address}</span> : null}
          </li>
        ))}
      </ul>
      {units.length > shown.length && <p className="mt-2 text-[13px] text-muted">og {units.length - shown.length} boenheter til</p>}
    </div>
  );
}

export function PropertyPage() {
  const { id } = useParams();
  const { orgId, canEdit } = useOrg();
  const mods = useLeaseModules();
  const q = useOrgQuery<Property & { document_count: number; units: PlaceUnit[]; buildings: (Building & { floor_count: number; open_tasks: number; document_count: number })[] }>(`/portfolio/properties/${id}`);
  const tasks = useOrgQuery<Task[]>(`/tasks?property_id=${id}`);
  const federation = useOrgQuery<Federation>(mods.drift ? `/ifc/federation?property_id=${id}` : null);
  const models = federation.data?.models.length ?? 0;
  const tables = usePlaceTables("property", id, q.data?.name);
  const panel = useAgentPanel();
  const [edit, setEdit] = useState(false);
  const [newBuilding, setNewBuilding] = useState(false);
  const [openTask, setOpenTask] = useState<Task | null>(null);
  const del = useDelete(`/portfolio/properties/${id}`, "eiendommen", `/o/${orgId}`, "Dette kan ikke angres. Etasjer, rom og leieobjekter på stedet slettes også. Vedtak i køen blir liggende.");
  const [qr, setQr] = useState(false);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const p = q.data!;
  const units = p.units ?? [];
  const unitNumbers = units.map((unit) => unit.unit_number).filter((number): number is string => Boolean(number));
  const unitBit = units.length === 1 ? (unitNumbers[0] ? `Boenhet ${unitNumbers[0]}` : "Boenhet") : units.length > 1 ? `${units.length} boenheter` : null;
  return (
    <div className="mx-auto max-w-6xl px-5 py-7 sm:px-8">
      <PageHeader
        icon={<MapPin className="size-5" />}
        title={p.name}
        subtitle={[unitBit, p.address, [p.postal_code, p.city].filter(Boolean).join(" "), p.gnr && `gnr. ${p.gnr}/bnr. ${p.bnr ?? "–"}`].filter(Boolean).join(" · ") || "Eiendom"}
        actions={
          <>
            <Button icon={<Sparkles className="size-4" />} onClick={() => panel.ask(`Gi meg en kort statusoversikt for eiendommen «${p.name}»: bygg, åpne oppgaver, service som forfaller og viktige mangler.`)}>
              Statusoversikt
            </Button>
            {models > 0 && (
              <ButtonLink to={`/o/${orgId}/models/samlet?eiendom=${p.id}`} icon={<Box className="size-4" />}>
                {models > 1 ? `3D-modell (${models} filer)` : "3D-modell"}
              </ButtonLink>
            )}
            {canEdit && (
              <>
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setNewBuilding(true)}>
                  Nytt bygg
                </Button>
                <Menu trigger={() => <IconButton label="Mer"><Ellipsis className="size-4" /></IconButton>}>
                  {(close) => (
                    <>
                      <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setEdit(true))}>
                        Rediger
                      </MenuItem>
                      <MenuItem icon={<QrCode className="size-4" />} onClick={() => (close(), setQr(true))}>
                        QR-merke
                      </MenuItem>
                      <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), del.run())}>
                        Slett eiendom
                      </MenuItem>
                    </>
                  )}
                </Menu>
              </>
            )}
          </>
        }
      />
      <PlaceTabs place={{ type: "property", id: p.id }}>
      {mods.dokumenter && p.document_count > 0 && <PlaceDocumentsLead orgId={orgId} title="Dokumenter på eiendommen" name={p.name} count={p.document_count} query={`property_id=${p.id}`} archive={`property:${p.id}`} />}
      <PlaceCover kind="properties" id={p.id} name={p.name} hasImage={p.has_image} updatedAt={p.updated_at} />
      {p.description && <p className="-mt-2 mb-6 max-w-3xl text-[14px] text-ink-2">{p.description}</p>}
      <UnitList units={p.units} />

      <h2 className="mb-3 text-[15px] font-semibold">Bygg</h2>
      {p.buildings.length === 0 ? (
        <EmptyState icon={<Building2 className="size-5" />} title="Ingen bygg ennå" description="Legg til byggene på eiendommen for å registrere etasjer, rom og komponenter." action={canEdit ? <Button variant="primary" onClick={() => setNewBuilding(true)}>Nytt bygg</Button> : undefined} />
      ) : (
        <div className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
          {p.buildings.map((b) => (
            <Link key={b.id} to={`/o/${orgId}/buildings/${b.id}`} className="group overflow-hidden rounded-xl border border-line bg-panel transition-colors hover:border-line-strong">
              <PlaceFrame kind="buildings" id={b.id} hasImage={b.has_image} updatedAt={b.updated_at} />
              <div className="p-4">
              <div className="min-w-0">
                <div className="truncate font-semibold">{b.name}</div>
                <div className="text-[12.5px] text-muted">{[b.building_type, b.year_built, b.gross_area && formatArea(b.gross_area)].filter(Boolean).join(" · ") || "Bygg"}</div>
              </div>
              <div className="mt-3 flex gap-4 text-[12.5px] text-ink-2">
                <span>{b.floor_count} etasjer</span>
                {mods.dokumenter && <span>{b.document_count} dokumenter</span>}
                <span className={b.open_tasks > 0 ? "text-warn" : ""}>{b.open_tasks} åpne oppgaver</span>
              </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      {tasks.data && tasks.data.length > 0 && (
        <>
          <h2 className="mt-8 mb-3 text-[15px] font-semibold">Åpne oppgaver</h2>
          <TaskTable tasks={tasks.data} group={tables} onOpen={setOpenTask} />
        </>
      )}
      <PlacePagesList place={{ type: "property", id: p.id }} name={p.name} />
      </PlaceTabs>
      <PropertyFormModal open={edit} onClose={() => setEdit(false)} property={p} />
      <BuildingFormModal open={newBuilding} onClose={() => setNewBuilding(false)} propertyId={p.id} />
      <TaskFormModal open={!!openTask} onClose={() => setOpenTask(null)} task={openTask ?? undefined} />
      {qr && <QrModal type="property" id={id!} onClose={() => setQr(false)} />}
      {del.dialog}
    </div>
  );
}

// ─── Bygg ────────────────────────────────────────────────────────────────────

type PartRow = BuildingPart & { floor_name: string | null; room_count: number; child_count: number; open_tasks: number };

type BuildingDetail = Building & {
  property_name: string;
  floors: (Floor & { room_count: number; room_area: number | null })[];
  parts: PartRow[];
  units: PlaceUnit[];
  stats: { documents: number; components: number; open_tasks: number; artifacts: number; ifc_models: number } | null;
};

type Tab = "overview" | "documents" | "components" | "tasks" | "bim" | "artifacts";

export function BuildingPage() {
  const navigate = useNavigate();
  const { id } = useParams();
  const { orgId, canEdit } = useOrg();
  const mods = useLeaseModules();
  const [params, setParams] = useSearchParams();
  const q = useOrgQuery<BuildingDetail>(`/portfolio/buildings/${id}`);
  const explicit = params.get("tab");
  const allowed: Tab[] = [
    ...(mods.dokumenter ? ["documents" as const] : []),
    "overview",
    ...(mods.komponenter ? ["components" as const] : []),
    "tasks",
    ...(mods.drift ? ["bim" as const] : []),
    ...(mods.sider ? ["artifacts" as const] : []),
  ];
  const tab: Tab = allowed.includes(explicit as Tab) ? (explicit as Tab) : "overview";
  const setTab = (t: Tab) => setParams({ tab: t }, { replace: true });
  const pages = usePlacePages({ type: "building", id: id! });
  const pageTab = usePageTab(pages.tabs);
  const view = pageTab.active ? null : tab;
  // Dokumenter, komponenter, oppgaver og åpnet modell registrerer eget utsnitt i den aktive fanen.
  useSetFocus("building", id, q.data?.name, undefined, id && view === "artifacts" ? {
    kind: "artifacts",
    filters: { building_id: id },
    summary: [],
    count: pages.isLoading ? undefined : pages.pages.length,
    rowIds: pages.isLoading ? undefined : pages.pages.map((a) => a.id),
    loading: pages.isLoading,
  } : id && (view === "overview" || view === "bim") ? {
    kind: view === "bim" ? "bim" : "portfolio",
    filters: { building_id: id, tab: view },
    summary: view === "overview" ? ["Oversikt"] : [],
    loading: q.isLoading,
  } : undefined);
  const panel = useAgentPanel();
  const [modal, setModal] = useState<null | "edit" | "floor" | "plan" | "upload" | "ifc" | "component" | "task" | "part">(null);
  const [openTask, setOpenTask] = useState<Task | null>(null);
  const del = useDelete(`/portfolio/buildings/${id}`, "bygget", `/o/${orgId}/properties/${q.data?.property_id ?? ""}`, "Dette kan ikke angres. Etasjer, rom og leieobjekter i bygget slettes også. Vedtak i køen blir liggende.");
  const [qr, setQr] = useState(false);
  const [qrBulk, setQrBulk] = useState(false);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const b = q.data!;
  const s = b.stats;
  const nextLevel = b.floors.length ? Math.max(...b.floors.map((f) => f.level)) + 1 : 0;
  const showParts = mods.seksjoner || b.parts.length > 0;
  const stackFloors = b.floors.map((f) => ({ id: f.id, name: f.name, level: f.level, rooms: f.room_count }));
  const stacked = stackLayout(stackFloors, b.parts) !== null;

  return (
    <div className="mx-auto max-w-6xl px-5 py-7 sm:px-8">
      <PageHeader
        crumbs={[{ label: b.property_name, to: `/o/${orgId}/properties/${b.property_id}` }]}
        icon={<Building2 className="size-5" />}
        title={b.name}
        subtitle={[b.building_type, b.year_built && `bygget ${b.year_built}`, b.gross_area && `BTA ${formatArea(b.gross_area)}`, b.building_number && `bygningsnr. ${b.building_number}`].filter(Boolean).join(" · ") || "Bygg"}
        actions={
          <>
            {canEdit && mods.dokumenter && (
              <Button icon={<Upload className="size-4" />} onClick={() => setModal("upload")}>
                Last opp
              </Button>
            )}
            <Button variant="primary" icon={<Sparkles className="size-4" />} onClick={() => panel.ask(`Oppsummer status for bygget «${b.name}»: åpne oppgaver og avvik, service som forfaller, tilstand og dokumentasjonsmangler.`)}>
              Oppsummer
            </Button>
            {canEdit && (
              <Menu trigger={() => <IconButton label="Mer"><Ellipsis className="size-4" /></IconButton>}>
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setModal("edit"))}>
                      Rediger bygg
                    </MenuItem>
                    {showParts && (
                      <MenuItem icon={<Blocks className="size-4" />} onClick={() => (close(), setModal("part"))}>
                        Ny seksjon eller enhet
                      </MenuItem>
                    )}
                    <MenuItem icon={<QrCode className="size-4" />} onClick={() => (close(), setQr(true))}>
                      QR-merke
                    </MenuItem>
                    <MenuItem icon={<Printer className="size-4" />} onClick={() => (close(), setQrBulk(true))}>
                      QR-merker for hele bygget
                    </MenuItem>
                    <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), del.run())}>
                      Slett bygg
                    </MenuItem>
                  </>
                )}
              </Menu>
            )}
          </>
        }
      />
      <Tabs<string>
        value={pageTab.active ? `side:${pageTab.active.id}` : tab}
        onChange={(v) => (v.startsWith("side:") ? pageTab.open(v.slice(5)) : setTab(v as Tab))}
        tabs={[
          ...allowed.map((value) => {
            const count = value === "documents" ? s?.documents : value === "components" ? s?.components : value === "tasks" ? s?.open_tasks : value === "bim" ? s?.ifc_models : value === "artifacts" ? s?.artifacts : undefined;
            const label = value === "documents" ? "Dokumenter" : value === "overview" ? "Oversikt" : value === "components" ? "Komponenter" : value === "tasks" ? "Oppgaver" : value === "bim" ? "BIM" : "Sider";
            return { value: value as string, label, count };
          }),
          ...pages.tabs.map((a) => ({ value: `side:${a.id}`, label: a.title })),
        ]}
      />

      {pageTab.active && <PlacePageView key={pageTab.active.id} artifact={pageTab.active} />}

      {view === "overview" && (
        <>
        {mods.utleie && <BuildingLeases buildingId={b.id} showEmpty />}
        <PlaceCover kind="buildings" id={b.id} name={b.name} hasImage={b.has_image} updatedAt={b.updated_at} />
        {mods.dokumenter && (
          <BuildingDocuments buildingId={b.id} buildingName={b.name} propertyId={b.property_id} propertyName={b.property_name} count={s?.documents ?? 0} fromBoligmappa={Boolean(b.boligmappa_number)} />
        )}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 @4xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div>
            {showParts && !stacked && <BuildingParts building={b} parts={b.parts} onNew={() => setModal("part")} />}
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">Etasjer</h2>
              <div className={cn("flex gap-2", !canEdit && "hidden")}>
                <Button size="sm" icon={<Upload className="size-3.5" />} onClick={() => setModal("plan")}>
                  Fra plantegning
                </Button>
                <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setModal("floor")}>
                  Ny etasje
                </Button>
              </div>
            </div>
            {b.floors.length === 0 ? (
              <EmptyState
                icon={<Layers className="size-5" />}
                title="Ingen etasjer"
                description={canEdit ? "Last opp en plantegning, så leser vi etasjer og rom og kan lage en BIM-modell. Du kan også legge dem inn selv, eller hente dem fra en IFC-modell." : "Det er ikke registrert etasjer i bygget ennå."}
                action={
                  canEdit && <div className="flex flex-wrap gap-2">
                    <Button variant="primary" onClick={() => setModal("plan")}>Fra plantegning</Button>
                    <Button onClick={() => setModal("floor")}>Ny etasje</Button>
                    {mods.drift && (
                      <Button variant="ghost" onClick={() => setTab("bim")}>
                        Importer fra IFC
                      </Button>
                    )}
                  </div>
                }
              />
            ) : stacked ? (
              <div className="mb-6">
                <FloorStack floors={stackFloors} parts={b.parts} />
              </div>
            ) : (
              <TableShell
                head={
                  <tr className="text-[11.5px] tracking-wide text-muted uppercase">
                    <th className="px-3 py-2 text-left font-semibold">Etasje</th>
                    <th className="px-3 py-2 text-left font-semibold">Nivå</th>
                    <th className="px-3 py-2 text-left font-semibold">Rom</th>
                    <th className="px-3 py-2 text-left font-semibold">Romareal</th>
                  </tr>
                }
              >
                {[...b.floors]
                  .sort((x, y) => y.level - x.level)
                  .map((f) => (
                    <tr key={f.id} className="hover:bg-panel-2/50">
                      <td className="px-3 py-2.5">
                        <Link to={`/o/${orgId}/floors/${f.id}`} className="flex items-center gap-2 font-medium hover:underline">
                          <Layers className="size-4 text-muted" />
                          {f.name}
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 text-ink-2 tabular-nums">{f.level}</td>
                      <td className="px-3 py-2.5 text-ink-2 tabular-nums">{f.room_count}</td>
                      <td className="px-3 py-2.5 text-ink-2 tabular-nums">{formatArea(f.room_area)}</td>
                    </tr>
                  ))}
              </TableShell>
            )}
            {showParts && stacked && <BuildingParts building={b} parts={b.parts} onNew={() => setModal("part")} />}
          </div>
          <div className="flex flex-col gap-4">
            <div className={cn("grid gap-3", mods.komponenter ? "grid-cols-2" : "grid-cols-1")}>
              <Stat label="Åpne oppgaver" value={s?.open_tasks ?? 0} />
              {mods.komponenter && <Stat label="Komponenter" value={s?.components ?? 0} />}
            </div>
            <Card>
              <CardHeader title="Om bygget" />
              <KeyValues
                items={[
                  ["Eiendom", <Link className="hover:underline" to={`/o/${orgId}/properties/${b.property_id}`}>{b.property_name}</Link>],
                  ["Formål", b.building_type],
                  ["Byggeår", b.year_built],
                  ["BTA", formatArea(b.gross_area)],
                  ["Bygningsnr.", b.building_number],
                  ["Registrert", formatDate(b.created_at)],
                ]}
              />
              {b.description && <p className="mt-3 border-t border-line pt-3 text-[13.5px] text-ink-2">{b.description}</p>}
            </Card>
          </div>
        </div>
        <UnitList units={b.units} />
        </>
      )}

      {view === "documents" && (
        <PlaceDocumentsLead
          key={b.id}
          orgId={orgId}
          all
          name={b.name}
          count={s?.documents ?? 0}
          query={`building_id=${b.id}&include_property=1`}
          archive={`building:${b.id}`}
          showBuilding={false}
          empty={canEdit && <Button onClick={() => setModal("upload")}>Last opp</Button>}
        />
      )}
      {view === "components" && <BuildingComponents building={b} onNew={() => setModal("component")} />}
      {view === "tasks" && <BuildingTasks building={b} onNew={() => setModal("task")} onOpen={setOpenTask} />}
      {view === "bim" && <BuildingBim key={b.id} buildingId={b.id} onUpload={() => setModal("ifc")} onPlan={() => setModal("plan")} />}
      {view === "artifacts" && <PlacePagesList place={{ type: "building", id: b.id }} name={b.name} showEmpty className="" />}

      <BuildingFormModal open={modal === "edit"} onClose={() => setModal(null)} building={b} />
      <PartFormModal open={modal === "part"} onClose={() => setModal(null)} buildingId={b.id} />
      <FloorFormModal open={modal === "floor"} onClose={() => setModal(null)} buildingId={b.id} nextLevel={nextLevel} />
      <FloorplanModal
        open={modal === "plan"}
        onClose={() => setModal(null)}
        buildingId={b.id}
        onCreated={(result) => {
          if (result.modelId && mods.drift) navigate(`/o/${orgId}/models/${result.modelId}`);
        }}
      />
      <UploadModal
        open={modal === "upload" || modal === "ifc"} onClose={() => setModal(null)}
        defaults={{ property_id: b.property_id, building_id: b.id }}
        ifcOnly={modal === "ifc"}
        onModel={mods.drift ? (id) => navigate(`/o/${orgId}/models/${id}`) : undefined}
      />
      <ComponentFormModal open={modal === "component"} onClose={() => setModal(null)} defaults={{ property_id: b.property_id, building_id: b.id }} />
      <TaskFormModal open={modal === "task" || !!openTask} onClose={() => (setModal(null), setOpenTask(null))} task={openTask ?? undefined} defaults={{ property_id: b.property_id, building_id: b.id }} />
      {qr && <QrModal type="building" id={id!} onClose={() => setQr(false)} />}
      {qrBulk && <QrBulkModal buildingId={id!} buildingName={b.name} onClose={() => setQrBulk(false)} />}
      {del.dialog}
    </div>
  );
}

/** De siste dokumentene på stedet, eller alle (`all`) med søk. Dokumentene åpnes over siden; arkivet er et eget valg. */
function PlaceDocumentsLead({
  orgId,
  title,
  name,
  count,
  query,
  archive,
  empty,
  showBuilding = true,
  all = false,
  moreTo,
}: {
  orgId: string;
  title?: string;
  name: string;
  count: number;
  query: string;
  archive: string;
  empty?: React.ReactNode;
  showBuilding?: boolean;
  all?: boolean;
  moreTo?: string;
}) {
  const docs = useOrgQuery<DocumentBrief[]>(count > 0 ? `/documents?brief=1&limit=${all ? 2000 : 8}&${query}` : null, {
    refetchInterval: (q) => {
      const busy = ((q.state.data as DocumentBrief[] | undefined) ?? []).filter((d) => d.status === "processing");
      if (busy.length === 0) return false;
      // Boligmappa-filer kan vente i dagevis. Egne opplastinger leses på sekunder.
      return busy.some((d) => !d.incoming) ? 3000 : 10_000;
    },
  });
  const viewer = usePlaceViewer(query, name);
  const [search, setSearch] = useState("");
  const archiveUrl = `/o/${orgId}/documents?vis=${archive}`;
  const needle = search.trim().toLowerCase();
  const loaded = count > 0 ? docs.data ?? [] : [];
  const rows = needle ? loaded.filter((d) => `${d.title} ${d.filename} ${DOCUMENT_KINDS[d.kind] ?? ""}`.toLowerCase().includes(needle)) : loaded;
  // Boligmappa viser også rader før selve dokumentet finnes i Plank. Disse har ingen Plank-ID ennå.
  const available = all ? rows.filter((d) => !d.incoming) : [];
  const incoming = rows.length - available.length;
  const selection = useRowSelection(`documents?${query}&q=${search.trim()}`, docs.isError ? undefined : available);
  const selectable = selection.rowIds.length > 0;
  useFocusView(all ? {
    kind: "documents",
    filters: { ...Object.fromEntries(new URLSearchParams(query)), ...(needle && { q: search.trim() }) },
    summary: [
      ...(needle ? [`«${search.trim()}»`] : []),
      ...(incoming ? [`${incoming} hentes fra Boligmappa`] : []),
      ...(loaded.length && loaded.length < count ? [`Søker i ${loaded.length} av ${count} dokumenter`] : []),
    ],
    count: docs.isLoading || docs.isError ? undefined : available.length,
    ...(selection.selectedIds.length ? { selectedIds: selection.selectedIds } : { rowIds: docs.isLoading || docs.isError ? undefined : selection.rowIds }),
    loading: docs.isLoading,
  } : undefined);
  if (count === 0) {
    return <EmptyState title="Ingen dokumenter" description="Last opp FDV-dokumentasjon, produktdatablad, tegninger og rapporter." action={empty} />;
  }
  const more = !all && count > rows.length;
  return (
    <section className={title ? "mb-8" : undefined}>
      {all && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Søk i dokumentene" className="max-w-xs" />
          <span className="text-[13px] text-muted">{needle ? `${rows.length} av ${loaded.length}` : count === 1 ? "Ett dokument" : `${count} dokumenter`}</span>
          <ButtonLink to={archiveUrl} size="sm" className="ml-auto">
            Åpne i arkivet
          </ButtonLink>
        </div>
      )}
      {title && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[18px] font-semibold">{title}</h2>
            <p className="text-[13px] text-muted">{count === 1 ? "Ett dokument" : `${count} dokumenter`}</p>
          </div>
          <ButtonLink to={archiveUrl} variant="primary" size="sm">Åpne arkivet</ButtonLink>
        </div>
      )}
      {selection.selectedIds.length > 0 && <SelectionBar selection={selection} />}
      {docs.isLoading && !rows.length ? (
        <p className="text-[13.5px] text-muted">Henter dokumenter …</p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          {selectable && (
            <div className="flex items-center border-b border-line bg-panel-2/40 text-[13px] text-muted">
              <SelectionCheckbox selection={selection} label="Merk alle tilgjengelige dokumenter" showLabel />
            </div>
          )}
          {rows.map((doc) => {
            const date = formatDate(doc.created_at);
            const when = doc.incoming ? "Hentes fra Boligmappa" : [showBuilding ? doc.building_name : null, date !== "–" ? date : null].filter(Boolean).join(" · ");
            const link = (
              <Link
                key={doc.id}
                to={doc.incoming ? archiveUrl : doc.kind === "ifc" ? `/o/${orgId}/models/${doc.id}` : `${archiveUrl}&dok=${doc.id}`}
                onClick={(e) => {
                  if (doc.incoming || doc.kind === "ifc" || e.metaKey || e.ctrlKey) return;
                  e.preventDefault();
                  viewer.open(doc.id);
                }}
                className={cn("flex items-center gap-3 py-3", selectable ? "min-w-0 flex-1 pr-4" : "border-b border-line px-4 last:border-b-0 hover:bg-panel-2")}
              >
                <FileText className="size-4 shrink-0 text-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14.5px] font-semibold">{doc.title}</span>
                  {when && <span className="block truncate text-[12.5px] text-muted">{when}</span>}
                </span>
              </Link>
            );
            if (!selectable) return link;
            return (
              <div key={doc.id} className={cn("flex items-center border-b border-line last:border-b-0", selection.has(doc.id) ? "bg-accent-soft" : "hover:bg-panel-2")}>
                {doc.incoming ? <span className="w-10 shrink-0" /> : <SelectionCheckbox selection={selection} id={doc.id} label={`Merk ${doc.title}`} />}
                {link}
              </div>
            );
          })}
          {all && needle && !rows.length && <p className="px-4 py-3 text-[13.5px] text-muted">Ingen dokumenter passer «{search.trim()}».</p>}
          {more && (
            <Link to={moreTo ?? archiveUrl} className="block px-4 py-3 text-[13.5px] font-medium text-ink hover:bg-panel-2">
              Se alle {count} dokumenter
            </Link>
          )}
        </div>
      )}
      {viewer.viewer}
    </section>
  );
}

function SectionHead({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {action}
    </div>
  );
}

function BuildingDocuments({
  buildingId,
  buildingName,
  propertyId,
  propertyName,
  count,
  fromBoligmappa,
}: {
  buildingId: string;
  buildingName: string;
  propertyId: string;
  propertyName: string;
  count: number;
  fromBoligmappa: boolean;
}) {
  const { orgId } = useOrg();
  const onProperty = useOrgQuery<DocumentBrief[]>(`/documents?brief=1&property_id=${propertyId}&limit=500`);
  const elsewhere = (onProperty.data ?? []).filter((d) => d.building_id && d.building_id !== buildingId && !d.incoming).length;
  if (count === 0 && !fromBoligmappa) return null;
  const lead = (
    <PlaceDocumentsLead
      orgId={orgId}
      name={buildingName}
      count={count}
      query={`building_id=${buildingId}&include_property=1`}
      archive={`building:${buildingId}`}
      showBuilding={false}
      moreTo="?tab=documents"
    />
  );
  return (
    <section className="mb-8">
      <SectionHead
        title="Dokumenter"
        action={
          count > 0 && (
            <ButtonLink to={`/o/${orgId}/documents?vis=building:${buildingId}`} variant="primary" size="sm">
              Åpne arkivet
            </ButtonLink>
          )
        }
      />
      {fromBoligmappa && <BoligmappaBuildingStatus buildingId={buildingId} fallback={count === 0 ? lead : null} />}
      {elsewhere > 0 && (
        <p className="mb-3 rounded-xl bg-panel-2 px-4 py-3 text-[13.5px] text-ink-2">
          {elsewhere === 1 ? "Ett dokument ligger" : `${elsewhere} dokumenter ligger`} på eiendommen {propertyName}, og vises ikke i denne listen.{" "}
          <Link to={`/o/${orgId}/documents?vis=property:${propertyId}`} className="font-medium text-ink underline">
            Se eiendommens dokumenter
          </Link>
        </p>
      )}
      {count > 0 && lead}
    </section>
  );
}

function BuildingComponents({ building, onNew }: { building: Building; onNew: () => void }) {
  const { canEdit } = useOrg();
  const params = new URLSearchParams({ building_id: building.id });
  const comps = useOrgQuery<Component[]>(`/components?${params}`);
  const selection = useListSelection("components", params, comps, building, []);
  if (comps.isLoading) return <Loading />;
  return (
    <>
      <SectionHead title="Komponenter" action={canEdit && <Button size="sm" icon={<Plus className="size-3.5" />} onClick={onNew}>Ny komponent</Button>} />
      {comps.data?.length ? <ComponentTable components={comps.data} selection={selection} /> : <EmptyState title="Ingen komponenter" description="Registrer tekniske anlegg og utstyr – eller be Vedlikeholdsplanleggeren hente dem fra dokumentasjonen." action={canEdit ? <Button onClick={onNew}>Ny komponent</Button> : undefined} />}
    </>
  );
}

function BuildingTasks({ building, onNew, onOpen }: { building: Building; onNew: () => void; onOpen: (t: Task) => void }) {
  const { canEdit } = useOrg();
  const [status, setStatus] = useState("open");
  const params = new URLSearchParams({ building_id: building.id, status });
  const tasks = useOrgQuery<Task[]>(`/tasks?${params}`);
  const selection = useListSelection("tasks", params, tasks, building, [status === "open" ? "Åpne" : status === "done" ? "Utførte" : "Alle"]);
  return (
    <>
      <SectionHead
        title="Oppgaver"
        action={
          <div className="flex gap-2">
            <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-7 rounded-md border border-line-strong bg-panel px-2 text-[13px]">
              <option value="open">Åpne</option>
              <option value="done">Utførte</option>
              <option value="all">Alle</option>
            </select>
            {canEdit && (
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={onNew}>
                Ny oppgave
              </Button>
            )}
          </div>
        }
      />
      {tasks.isLoading ? <Loading /> : tasks.data?.length ? <TaskTable tasks={tasks.data} onOpen={onOpen} showBuilding={false} selection={selection} /> : <EmptyState title="Ingen oppgaver" />}
    </>
  );
}

// ─── Seksjoner og enheter ────────────────────────────────────────────────────

/** Seksjonene i treorden: hver seksjon fulgt av enhetene under den */
function partTree(parts: PartRow[], root: string | null = null) {
  const rows: { part: PartRow; depth: number }[] = [];
  const ids = new Set(parts.map((p) => p.id));
  const walk = (parent: string | null, depth: number) => {
    for (const part of parts.filter((p) => (p.parent_id && ids.has(p.parent_id) ? p.parent_id : root) === parent && p.id !== parent)) {
      rows.push({ part, depth });
      if (depth < 6) walk(part.id, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

function PartsTable({ parts, showFloor = true }: { parts: PartRow[]; showFloor?: boolean }) {
  const { orgId } = useOrg();
  return (
    <TableShell
      head={
        <tr className="text-[11.5px] tracking-wide text-muted uppercase">
          <th className="px-3 py-2 text-left font-semibold">Navn</th>
          <th className="px-3 py-2 text-left font-semibold">Type</th>
          {showFloor && <th className="px-3 py-2 text-left font-semibold">Etasje</th>}
          <th className="px-3 py-2 text-left font-semibold">Rom</th>
          <th className="px-3 py-2 text-left font-semibold" title="Åpne oppgaver">Oppg.</th>
        </tr>
      }
    >
      {partTree(parts).map(({ part, depth }) => (
        <tr key={part.id} className="hover:bg-panel-2/50">
          <td className="px-3 py-2.5">
            <Link to={`/o/${orgId}/parts/${part.id}`} className="flex items-center gap-2 font-medium hover:underline" style={{ paddingLeft: depth * 18 }}>
              <Blocks className="size-4 shrink-0 text-muted" />
              <span className="truncate">{partLabel(part)}</span>
            </Link>
          </td>
          <td className="px-3 py-2.5 text-ink-2">{part.kind}</td>
          {showFloor && <td className="px-3 py-2.5 text-ink-2">{part.floor_name ?? "–"}</td>}
          <td className="px-3 py-2.5 text-ink-2 tabular-nums">{part.room_count}</td>
          <td className={cn("px-3 py-2.5 tabular-nums", part.open_tasks > 0 ? "text-warn" : "text-ink-2")}>{part.open_tasks}</td>
        </tr>
      ))}
    </TableShell>
  );
}

function BuildingParts({ building, parts, onNew }: { building: { id: string; name: string }; parts: PartRow[]; onNew: () => void }) {
  const { canEdit } = useOrg();
  const mods = useLeaseModules();
  const [shareAll, setShareAll] = useState(false);
  return (
    <div className="mb-6">
      <SectionHead
        title="Seksjoner og enheter"
        action={
          canEdit && (
            <div className="flex gap-2">
              {mods.dokumenter && parts.length > 0 && (
                <Button size="sm" variant="ghost" icon={<Share2 className="size-3.5" />} onClick={() => setShareAll(true)}>
                  Del mappene
                </Button>
              )}
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={onNew}>
                Ny
              </Button>
            </div>
          )
        }
      />
      {shareAll && <PartsShareAllModal building={building} count={parts.length} onClose={() => setShareAll(false)} />}
      {parts.length ? (
        <PartsTable parts={parts} />
      ) : (
        <EmptyState
          icon={<Blocks className="size-5" />}
          title="Ingen seksjoner ennå"
          description="Del bygget i seksjoner, oppganger eller fløyer, og legg leiligheter og lokaler under dem. Rom, komponenter, oppgaver og dokumenter kan knyttes til dem."
          action={canEdit ? <Button onClick={onNew}>Ny seksjon</Button> : undefined}
        />
      )}
    </div>
  );
}

type PartDetail = PartRow & {
  building_name: string;
  property_id: string;
  property_name: string;
  parent_name: string | null;
  parent_number: string | null;
  children: PartRow[];
  rooms: (Room & { floor_name: string; floor_level: number })[];
};

export function PartPage() {
  const { id } = useParams();
  const { orgId, canEdit } = useOrg();
  const mods = useLeaseModules();
  const q = useOrgQuery<PartDetail>(`/portfolio/parts/${id}`);
  const tasks = useOrgQuery<Task[]>(`/tasks?part_id=${id}&status=open`);
  const comps = useOrgQuery<Component[]>(mods.komponenter ? `/components?part_id=${id}` : null);
  const docs = useOrgQuery<Document[]>(mods.dokumenter ? `/documents?part_id=${id}` : null);
  const tables = usePlaceTables("part", id, q.data ? `${q.data.building_name} › ${partLabel(q.data)}` : undefined);
  const panel = useAgentPanel();
  const [modal, setModal] = useState<null | "edit" | "child" | "component" | "task" | "upload" | "share">(null);
  const [openTask, setOpenTask] = useState<Task | null>(null);
  const del = useDelete(
    `/portfolio/parts/${id}`,
    q.data ? `«${partLabel(q.data)}»` : "seksjonen",
    q.data?.parent_id ? `/o/${orgId}/parts/${q.data.parent_id}` : `/o/${orgId}/buildings/${q.data?.building_id ?? ""}`,
    "Dette kan ikke angres. Enheter under slettes også. Rom, komponenter, oppgaver og dokumenter blir liggende i bygget.",
  );
  const [qr, setQr] = useState(false);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const p = q.data!;
  const label = partLabel(p);
  const loc = { property_id: p.property_id, building_id: p.building_id, part_id: p.id, floor_id: p.floor_id ?? "" };
  const crumbs = [
    { label: p.property_name, to: `/o/${orgId}/properties/${p.property_id}` },
    { label: p.building_name, to: `/o/${orgId}/buildings/${p.building_id}` },
    ...(p.parent_id && p.parent_name ? [{ label: partLabel({ name: p.parent_name, number: p.parent_number }), to: `/o/${orgId}/parts/${p.parent_id}` }] : []),
  ];
  const roomArea = p.rooms.reduce((a, r) => a + (r.area ?? 0), 0);
  return (
    <div className="mx-auto max-w-6xl px-5 py-7 sm:px-8">
      <PageHeader
        crumbs={crumbs}
        icon={<Blocks className="size-5" />}
        title={label}
        subtitle={[p.kind, p.usage, p.floor_name, p.area ? formatArea(p.area) : roomArea ? `${formatArea(roomArea)} romareal` : null].filter(Boolean).join(" · ")}
        actions={
          <>
            {canEdit && (
              <Button icon={<Plus className="size-4" />} onClick={() => setModal("task")}>
                Meld avvik
              </Button>
            )}
            {canEdit && mods.dokumenter && (
              <Button icon={<Share2 className="size-4" />} onClick={() => setModal("share")}>
                {p.share_mode && p.share_mode !== "off" ? "Mappen er delt" : "Del mappen"}
              </Button>
            )}
            <Button
              variant="primary"
              icon={<Sparkles className="size-4" />}
              onClick={() => panel.ask(`Oppsummer status for ${p.kind.toLowerCase()} «${label}» i ${p.building_name}: åpne oppgaver og avvik, komponenter, service som forfaller og dokumentasjon.`)}
            >
              Oppsummer
            </Button>
            {canEdit && (
              <Menu trigger={() => <IconButton label="Mer"><Ellipsis className="size-4" /></IconButton>}>
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setModal("edit"))}>
                      Rediger
                    </MenuItem>
                    <MenuItem icon={<Blocks className="size-4" />} onClick={() => (close(), setModal("child"))}>
                      Ny enhet under
                    </MenuItem>
                    {mods.dokumenter && (
                      <MenuItem icon={<Upload className="size-4" />} onClick={() => (close(), setModal("upload"))}>
                        Last opp dokumenter
                      </MenuItem>
                    )}
                    <MenuItem icon={<QrCode className="size-4" />} onClick={() => (close(), setQr(true))}>
                      QR-merke
                    </MenuItem>
                    <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), del.run())}>
                      Slett
                    </MenuItem>
                  </>
                )}
              </Menu>
            )}
          </>
        }
      />
      <PlaceTabs place={{ type: "part", id: p.id }}>
        {p.description && <p className="-mt-2 mb-6 max-w-3xl text-[14px] text-ink-2">{p.description}</p>}
        {p.children.length > 0 && (
          <div className="mb-8">
            <SectionHead
              title="Enheter"
              action={
                canEdit && (
                  <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setModal("child")}>
                    Ny enhet
                  </Button>
                )
              }
            />
            <PartsTable parts={p.children} />
          </div>
        )}
        <SectionHead title="Rom" />
        {p.rooms.length ? (
          <TableShell
            head={
              <tr className="text-[11.5px] tracking-wide text-muted uppercase">
                <th className="px-3 py-2 text-left font-semibold">Nr.</th>
                <th className="px-3 py-2 text-left font-semibold">Rom</th>
                <th className="px-3 py-2 text-left font-semibold">Etasje</th>
                <th className="px-3 py-2 text-left font-semibold">Areal</th>
              </tr>
            }
          >
            {p.rooms.map((r) => (
              <tr key={r.id} className="hover:bg-panel-2/50">
                <td className="px-3 py-2.5 font-mono text-[12.5px] text-ink-2">{r.number ?? "–"}</td>
                <td className="px-3 py-2.5">
                  <Link to={`/o/${orgId}/rooms/${r.id}`} className="font-medium hover:underline">
                    {r.name}
                  </Link>
                </td>
                <td className="px-3 py-2.5 text-ink-2">{r.floor_name}</td>
                <td className="px-3 py-2.5 text-ink-2 tabular-nums">{formatArea(r.area)}</td>
              </tr>
            ))}
          </TableShell>
        ) : (
          <p className="text-[13px] text-muted">Ingen rom er knyttet hit. Velg seksjonen når du redigerer et rom.</p>
        )}

        {tasks.data && tasks.data.length > 0 && (
          <>
            <h2 className="mt-8 mb-3 text-[15px] font-semibold">Åpne oppgaver</h2>
            <TaskTable tasks={tasks.data} group={tables} onOpen={setOpenTask} showBuilding={false} />
          </>
        )}
        {mods.komponenter && (
          <>
            <div className="mt-8 mb-3 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">Komponenter</h2>
              {canEdit && (
                <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setModal("component")}>
                  Ny komponent
                </Button>
              )}
            </div>
            {comps.data?.length ? <ComponentTable components={comps.data} group={tables} /> : <div className="text-[13px] text-muted">Ingen komponenter registrert.</div>}
          </>
        )}
        {mods.dokumenter && docs.data && docs.data.length > 0 && (
          <>
            <h2 className="mt-8 mb-3 text-[15px] font-semibold">Dokumenter</h2>
            <DocumentTable documents={docs.data} group={tables} showLocation={false} place={{ query: `part_id=${p.id}`, name: label }} />
          </>
        )}
        <PlacePagesList place={{ type: "part", id: p.id }} name={label} showEmpty={canEdit} />
      </PlaceTabs>

      <PartFormModal open={modal === "edit"} onClose={() => setModal(null)} buildingId={p.building_id} part={p} />
      <PartFormModal open={modal === "child"} onClose={() => setModal(null)} buildingId={p.building_id} parentId={p.id} />
      <ComponentFormModal open={modal === "component"} onClose={() => setModal(null)} defaults={loc} />
      <UploadModal open={modal === "upload"} onClose={() => setModal(null)} defaults={loc} />
      {modal === "share" && <PartShareModal part={p} label={label} onClose={() => setModal(null)} />}
      <TaskFormModal open={modal === "task" || !!openTask} onClose={() => (setModal(null), setOpenTask(null))} task={openTask ?? undefined} defaults={{ ...loc, type: openTask ? undefined : "avvik" }} />
      {qr && <QrModal type="part" id={id!} onClose={() => setQr(false)} />}
      {del.dialog}
    </div>
  );
}

// ─── Etasje ──────────────────────────────────────────────────────────────────

export function FloorPage() {
  const { id } = useParams();
  const { orgId, canEdit } = useOrg();
  const mods = useLeaseModules();
  const q = useOrgQuery<
    Floor & {
      building_name: string;
      property_id: string;
      property_name: string;
      rooms: (Room & { component_count: number; part_name: string | null; part_number: string | null })[];
      parts: (PartRow & { parent_name: string | null })[];
    }
  >(`/portfolio/floors/${id}`);
  const comps = useOrgQuery<Component[]>(`/components?floor_id=${id}`);
  const tables = usePlaceTables("floor", id, q.data ? `${q.data.building_name} › ${q.data.name}` : undefined);
  const [modal, setModal] = useState<null | "edit" | "room" | "component">(null);
  const [editRoom, setEditRoom] = useState<Room | null>(null);
  const del = useDelete(`/portfolio/floors/${id}`, "etasjen", `/o/${orgId}/buildings/${q.data?.building_id ?? ""}`);
  const [qr, setQr] = useState(false);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const f = q.data!;
  const totalArea = f.rooms.reduce((a, r) => a + (r.area ?? 0), 0);
  const roomParts = f.rooms.some((r) => r.part_id);
  return (
    <div className="mx-auto max-w-6xl px-5 py-7 sm:px-8">
      <PageHeader
        crumbs={[
          { label: f.property_name, to: `/o/${orgId}/properties/${f.property_id}` },
          { label: f.building_name, to: `/o/${orgId}/buildings/${f.building_id}` },
        ]}
        icon={<Layers className="size-5" />}
        title={f.name}
        subtitle={[
          f.parts.length > 0 && `${f.parts.length} ${f.parts.length === 1 ? "seksjon eller enhet" : "seksjoner og enheter"}`,
          `${f.rooms.length} rom`,
          totalArea > 0 && `${formatArea(totalArea)} romareal`,
          `nivå ${f.level}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            <ModelLink building={f.building_id} storey={f.name} />
            {canEdit && <>
              <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setModal("room")}>
                Nytt rom
              </Button>
              <Menu trigger={() => <IconButton label="Mer"><Ellipsis className="size-4" /></IconButton>}>
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setModal("edit"))}>
                      Rediger etasje
                    </MenuItem>
                    <MenuItem icon={<QrCode className="size-4" />} onClick={() => (close(), setQr(true))}>
                      QR-merke
                    </MenuItem>
                    <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), del.run())}>
                      Slett etasje
                    </MenuItem>
                  </>
                )}
              </Menu>
            </>}
          </>
        }
      />
      <PlaceTabs place={{ type: "floor", id: f.id }}>
      {f.parts.length > 0 && <FloorParts parts={f.parts} />}
      <h2 className="mb-3 text-[15px] font-semibold">Rom</h2>
      {f.rooms.length === 0 && f.parts.length > 0 ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-line px-4 py-3 text-[13px] text-muted">
          Ingen rom registrert i etasjen.
          {canEdit && (
            <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setModal("room")}>
              Nytt rom
            </Button>
          )}
        </div>
      ) : f.rooms.length === 0 ? (
        <EmptyState icon={<DoorOpen className="size-5" />} title="Ingen rom" action={canEdit ? <Button onClick={() => setModal("room")}>Nytt rom</Button> : undefined} />
      ) : (
        <TableShell
          head={
            <tr className="text-[11.5px] tracking-wide text-muted uppercase">
              <th className="px-3 py-2 text-left font-semibold">Nr.</th>
              <th className="px-3 py-2 text-left font-semibold">Rom</th>
              <th className="px-3 py-2 text-left font-semibold">Funksjon</th>
              {roomParts && <th className="px-3 py-2 text-left font-semibold">Seksjon</th>}
              <th className="px-3 py-2 text-left font-semibold">Areal</th>
              {mods.komponenter && <th className="px-3 py-2 text-left font-semibold">Komponenter</th>}
              <th className="w-10" />
            </tr>
          }
        >
          {f.rooms.map((r) => (
            <tr key={r.id} className="hover:bg-panel-2/50">
              <td className="px-3 py-2.5 font-mono text-[12.5px] text-ink-2">{r.number ?? "–"}</td>
              <td className="px-3 py-2.5">
                <Link to={`/o/${orgId}/rooms/${r.id}`} className="font-medium hover:underline">
                  {r.name}
                </Link>
              </td>
              <td className="px-3 py-2.5 text-ink-2">{r.usage ?? "–"}</td>
              {roomParts && (
                <td className="px-3 py-2.5 text-ink-2">
                  {r.part_id && r.part_name ? (
                    <Link to={`/o/${orgId}/parts/${r.part_id}`} className="hover:underline">
                      {partLabel({ name: r.part_name, number: r.part_number })}
                    </Link>
                  ) : (
                    "–"
                  )}
                </td>
              )}
              <td className="px-3 py-2.5 text-ink-2 tabular-nums">{formatArea(r.area)}</td>
              {mods.komponenter && <td className="px-3 py-2.5 text-ink-2 tabular-nums">{r.component_count}</td>}
              <td className="px-2">
                {canEdit && (
                  <IconButton label="Rediger" size="sm" onClick={() => setEditRoom(r)}>
                    <Pencil className="size-3.5" />
                  </IconButton>
                )}
              </td>
            </tr>
          ))}
        </TableShell>
      )}
      {mods.komponenter && (
        <>
          <div className="mt-8 mb-3 flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">Komponenter i etasjen</h2>
            {canEdit && (
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setModal("component")}>
                Ny komponent
              </Button>
            )}
          </div>
          {comps.data?.length ? <ComponentTable components={comps.data} group={tables} /> : <div className="text-[13px] text-muted">Ingen komponenter registrert.</div>}
        </>
      )}
      <PlacePagesList place={{ type: "floor", id: f.id }} name={`${f.building_name} › ${f.name}`} />
      </PlaceTabs>
      <FloorFormModal open={modal === "edit"} onClose={() => setModal(null)} floor={f} />
      <RoomFormModal open={modal === "room" || !!editRoom} onClose={() => (setModal(null), setEditRoom(null))} floorId={f.id} room={editRoom ?? undefined} />
      <ComponentFormModal open={modal === "component"} onClose={() => setModal(null)} defaults={{ property_id: f.property_id, building_id: f.building_id, floor_id: f.id }} />
      {qr && <QrModal type="floor" id={id!} onClose={() => setQr(false)} />}
      {del.dialog}
    </div>
  );
}

/** Seksjonene og enhetene i etasjen, gruppert etter oppgangen de hører til */
function FloorParts({ parts }: { parts: (PartRow & { parent_name: string | null })[] }) {
  const { orgId } = useOrg();
  const groups = new Map<string, { name: string | null; parts: typeof parts }>();
  for (const part of parts) {
    const key = part.parent_id ?? "";
    const group = groups.get(key) ?? { name: part.parent_id ? part.parent_name : null, parts: [] };
    group.parts.push(part);
    groups.set(key, group);
  }
  const titled = groups.size > 1 || [...groups.values()].some((g) => g.name);
  return (
    <div className="mb-8">
      <h2 className="mb-3 text-[15px] font-semibold">Seksjoner og enheter</h2>
      <div className="flex flex-col gap-4">
        {[...groups.entries()].map(([key, group]) => (
          <div key={key}>
            {titled && (
              <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2">
                {group.name && key ? (
                  <Link to={`/o/${orgId}/parts/${key}`} className="flex items-center gap-1.5 hover:underline">
                    <Blocks className="size-3.5 text-muted" />
                    {group.name}
                  </Link>
                ) : (
                  "Rett under bygget"
                )}
                <span className="font-normal text-muted">· {group.parts.length}</span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
              {group.parts.map((part) => {
                const meta = [part.kind, part.usage, part.area && formatArea(part.area)].filter(Boolean).join(" · ");
                return (
                  <Link
                    key={part.id}
                    to={`/o/${orgId}/parts/${part.id}`}
                    className="group flex min-w-0 items-center gap-3 rounded-xl border border-line bg-panel px-3 py-2.5 transition-colors hover:border-line-strong hover:bg-panel-2"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-panel-2 text-muted group-hover:text-ink">
                      <Blocks className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{partLabel(part)}</span>
                      {meta && <span className="block truncate text-[12px] text-muted">{meta}</span>}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5 text-[11.5px] text-muted tabular-nums">
                      {part.room_count > 0 && <span>{part.room_count} rom</span>}
                      {part.child_count > 0 && <span>{part.child_count} enheter</span>}
                      {part.open_tasks > 0 && <span className="text-warn">{part.open_tasks} oppg.</span>}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Rom ─────────────────────────────────────────────────────────────────────

export function RoomPage() {
  const { id } = useParams();
  const { orgId, canEdit } = useOrg();
  const mods = useLeaseModules();
  const q = useOrgQuery<Room & { floor_name: string; building_name: string; property_id: string; part_name: string | null; part_number: string | null }>(`/portfolio/rooms/${id}`);
  const comps = useOrgQuery<Component[]>(`/components?room_id=${id}`);
  const docs = useOrgQuery<Document[]>(`/documents?room_id=${id}`);
  const tables = usePlaceTables("room", id, q.data ? `${q.data.number ? q.data.number + " " : ""}${q.data.name}` : undefined);
  const panel = useAgentPanel();
  const [modal, setModal] = useState<null | "edit" | "component" | "task">(null);
  const del = useDelete(`/portfolio/rooms/${id}`, "rommet", `/o/${orgId}/floors/${q.data?.floor_id ?? ""}`);
  const [qr, setQr] = useState(false);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const r = q.data!;
  const loc = { property_id: r.property_id, building_id: r.building_id, part_id: r.part_id ?? "", floor_id: r.floor_id, room_id: r.id };
  const partName = r.part_id && r.part_name ? partLabel({ name: r.part_name, number: r.part_number }) : null;
  return (
    <div className="mx-auto max-w-6xl px-5 py-7 sm:px-8">
      <PageHeader
        crumbs={[
          { label: r.building_name, to: `/o/${orgId}/buildings/${r.building_id}` },
          ...(partName ? [{ label: partName, to: `/o/${orgId}/parts/${r.part_id}` }] : []),
          { label: r.floor_name, to: `/o/${orgId}/floors/${r.floor_id}` },
        ]}
        icon={<DoorOpen className="size-5" />}
        title={`${r.number ? r.number + " " : ""}${r.name}`}
        subtitle={[r.usage, formatArea(r.area)].filter((x) => x && x !== "–").join(" · ") || "Rom"}
        actions={
          <>
            <ModelLink building={r.building_id} guid={r.ifc_guid} />
            {canEdit && (
              <Button icon={<Plus className="size-4" />} onClick={() => setModal("task")}>
                Meld avvik
              </Button>
            )}
            <Button variant="primary" icon={<Sparkles className="size-4" />} onClick={() => panel.ask(`Hva finnes av tekniske komponenter, dokumentasjon og åpne oppgaver i rommet ${r.number ?? ""} ${r.name}?`)}>
              Spør om rommet
            </Button>
            {canEdit && (
              <Menu trigger={() => <IconButton label="Mer"><Ellipsis className="size-4" /></IconButton>}>
                {(close) => (
                  <>
                    <MenuItem icon={<Pencil className="size-4" />} onClick={() => (close(), setModal("edit"))}>
                      Rediger rom
                    </MenuItem>
                    <MenuItem icon={<QrCode className="size-4" />} onClick={() => (close(), setQr(true))}>
                      QR-merke
                    </MenuItem>
                    <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => (close(), del.run())}>
                      Slett rom
                    </MenuItem>
                  </>
                )}
              </Menu>
            )}
          </>
        }
      />
      <PlaceTabs place={{ type: "room", id: r.id }}>
      {mods.komponenter && (
        <>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">Komponenter</h2>
            {canEdit && (
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setModal("component")}>
                Ny komponent
              </Button>
            )}
          </div>
          {comps.data?.length ? <ComponentTable components={comps.data} group={tables} showLocation={false} /> : <div className="text-[13px] text-muted">Ingen komponenter i rommet.</div>}
        </>
      )}
      {mods.dokumenter && docs.data && docs.data.length > 0 && (
        <>
          <h2 className="mt-8 mb-3 text-[15px] font-semibold">Dokumenter</h2>
          <DocumentTable documents={docs.data} group={tables} showLocation={false} place={{ query: `room_id=${r.id}`, name: `${r.number ? r.number + " " : ""}${r.name}` }} />
        </>
      )}
      <PlacePagesList place={{ type: "room", id: r.id }} name={`${r.number ? r.number + " " : ""}${r.name}`} />
      </PlaceTabs>
      <RoomFormModal open={modal === "edit"} onClose={() => setModal(null)} room={r} />
      <ComponentFormModal open={modal === "component"} onClose={() => setModal(null)} defaults={loc} />
      <TaskFormModal open={modal === "task"} onClose={() => setModal(null)} defaults={{ ...loc, type: "avvik" }} />
      {qr && <QrModal type="room" id={id!} onClose={() => setQr(false)} />}
      {del.dialog}
    </div>
  );
}
