import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowUpRight, ChevronLeft, Copy, Link2, LocateFixed, Plus, Sparkles, TriangleAlert, Upload } from "lucide-react";
import type { ModelContext } from "@shared/ifc";
import type { Document } from "@shared/types";
import { useOrg, useAgentPanel, useOrgApi } from "@/lib/app";
import { useLeaseModules } from "@/lib/modules";
import { entityPath, formatArea } from "@/lib/format";
import { Badge, Button, Field, IconButton, Modal, Select, useToast } from "@/components/ui";
import { ComponentFormModal, TaskFormModal, UploadModal } from "@/components/forms";
import type { IfcViewer, SelectedElement } from "./viewer";
import { typeLabel, type Item, type Site } from "./model";

export function placeOfSelection({ component, room, part, floor }: Site, item?: Item) {
  if (component) return { type: "component", id: component.id, label: component.name } as const;
  if (room) return { type: "room", id: room.id, label: [room.number, room.name].filter(Boolean).join(" ") } as const;
  if (part) return { type: "part", id: part.id, label: [part.number, part.name].filter(Boolean).join(" ") } as const;
  if (!item && floor) return { type: "floor", id: floor.id, label: floor.name } as const;
}

export function ModelActions({ doc, site, item, context, onConnect }: { doc: Document; context?: ModelContext; site: Site; item?: Item; onConnect: () => void }) {
  const { orgId, canEdit } = useOrg();
  const mods = useLeaseModules();
  const agent = useAgentPanel();
  const [form, setForm] = useState<"task" | "component" | "upload" | "link">();
  const { floor, component, room, part } = site;
  const target = placeOfSelection(site, item);
  const loc = {
    property_id: doc.property_id ?? undefined,
    building_id: doc.building_id ?? undefined,
    floor_id: component?.floor_id ?? room?.floor_id ?? part?.floor_id ?? floor?.id,
    room_id: component?.room_id ?? room?.id,
    part_id: component?.part_id ?? room?.part_id ?? part?.id,
    component_id: component?.id,
  };
  const close = () => setForm(undefined);
  const canRegister = item && !item.space && !component && mods.komponenter && !!item.guid;
  const canLink = item && !item.space && !component?.ifc_guid && mods.komponenter && item.guid && context?.components.some((c) => !c.ifc_guid);
  const unlinked = item?.space && !target;
  const subject = item ? `«${item.label}»${item.storey ? ` i ${item.storey}` : ""}` : target ? `«${target.label}»` : "bygget";
  const ask = () =>
    agent.ask(`Hva bør jeg følge opp for ${subject} i 3D-modellen «${doc.title}»? Se på åpne oppgaver, service, sider og dokumentasjon i Plank. Lenk til det du finner.`);
  return (
    <div className="space-y-2">
      {target && (
        <Link to={entityPath(orgId, target.type, target.id)} className="flex items-center gap-1 text-[12px] font-medium text-accent hover:underline">
          <span className="truncate">Åpne {target.label} i Plank</span>
          <ArrowUpRight className="size-3.5 shrink-0" />
        </Link>
      )}
      {item && target && (room ?? component)?.ifc_guid === null && (
        <p className="text-[11.5px] text-muted">Gjenkjent på {room ? "romnummer og etasje" : "TFM-kode"}. Kontroller plasseringen før du lagrer.</p>
      )}
      {unlinked && (
        <p className="text-[12px] text-muted">
          Rommet er ikke koblet til registeret.{" "}
          {canEdit && (
            <button onClick={onConnect} className="text-accent hover:underline">
              Importer rom
            </button>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} onClick={ask}>
          Hva bør følges opp?
        </Button>
        {canEdit && doc.building_id && (
          <>
            {!unlinked && (
              <Button size="sm" icon={<TriangleAlert className="size-3.5" />} onClick={() => setForm("task")}>
                Meld avvik
              </Button>
            )}
            {canLink && (
              <Button size="sm" icon={<Link2 className="size-3.5" />} onClick={() => setForm("link")}>
                {component ? "Bekreft kobling" : "Koble til komponent"}
              </Button>
            )}
            {canRegister && (
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setForm("component")}>
                Registrer som komponent
              </Button>
            )}
            {mods.dokumenter && (!item || target) && (
              <Button size="sm" variant="ghost" icon={<Upload className="size-3.5" />} onClick={() => setForm("upload")}>
                Last opp
              </Button>
            )}
          </>
        )}
      </div>
      {form === "link" && item && context && <LinkComponent context={context} item={item} onClose={close} />}
      {form === "component" && <ComponentFormModal open onClose={close} defaults={{ ...loc, ifc_guid: item?.guid ?? undefined, name: item?.label }} />}
      {form === "task" && (
        <TaskFormModal
          open
          onClose={close}
          defaults={{
            ...loc,
            type: "avvik",
            description: item ? `${item.label} · ${doc.title}\n${window.location.origin}/o/${orgId}/models/${doc.id}?element=${item.express_id}` : undefined,
          }}
        />
      )}
      {form === "upload" && <UploadModal open onClose={close} defaults={loc} />}
    </div>
  );
}

export function Selection({ item, viewer, viewerDocument, onBack }: { viewerDocument: string; item: Item; viewer: IfcViewer; onBack: () => void }) {
  const toast = useToast();
  const { orgId } = useOrg();
  const [details, setDetails] = useState<SelectedElement>();
  const id = item.express_id;
  useEffect(() => {
    let active = true;
    void viewer
      .describe(id)
      .then((d) => {
        if (active) setDetails(d);
      })
      .catch(() => {
        if (active) toast("Kunne ikke hente egenskaper.", "bad");
      });
    return () => {
      active = false;
    };
  }, [viewer, id, toast]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}/o/${orgId}/models/${viewerDocument}?element=${id}`);
      toast("Lenken til elementet er kopiert", "ok");
    } catch {
      toast("Kunne ikke kopiere lenken", "bad");
    }
  };
  const values = (pairs: [string, string][]) => (
    <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-x-2 gap-y-1 py-1.5 text-[12px] [overflow-wrap:anywhere]">
      {pairs.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
  const area = item.room?.area ?? (item.space ? item.part?.area : null);
  return (
    <>
      <div className="mb-2 flex items-center">
        <Button size="sm" className="-ml-3 mr-auto" variant="ghost" onClick={onBack} icon={<ChevronLeft className="size-4" />}>
          Tilbake
        </Button>
        <IconButton label="Kopier lenke til elementet" size="sm" onClick={copy}>
          <Copy className="size-3.5" />
        </IconButton>
        <IconButton label="Zoom til elementet" size="sm" disabled={!item.hasShape} onClick={() => viewer.fit(id)}>
          <LocateFixed className="size-4" />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
        <Badge tone="info">{typeLabel(item.ifc_type)}</Badge>
        {item.storey}
        {area != null && ` · ${formatArea(area)}`}
      </div>
      <h2 className="mt-1 text-[16px] font-semibold [overflow-wrap:anywhere]">{item.label}</h2>
      {!item.hasShape && <p className="mt-1 text-[12px] text-muted">Dette elementet har ingen egen geometri i filen.</p>}
      <details className="my-2 text-[12px]">
        <summary className="cursor-pointer font-medium text-ink-2">IFC-egenskaper</summary>
        {values([["Type", item.ifc_type], ["ID", `#${id}`], ["GUID", item.guid ?? "–"], ...(details?.attributes ?? [])])}
        {details?.psets.map((p, index) => (
          <details key={index} className="border-t border-line py-1.5">
            <summary className="cursor-pointer break-all">{p.name}</summary>
            {values(p.values)}
          </details>
        ))}
      </details>
    </>
  );
}

function LinkComponent({ context, item, onClose }: { context: ModelContext; item: Item; onClose: () => void }) {
  const call = useOrgApi();
  const toast = useToast();
  const [id, setId] = useState(item.component?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rooms = new Map(context.rooms.map((r) => [r.id, r]));
  const floors = new Map(context.floors.map((f) => [f.id, f]));
  const available = context.components.filter((c) => !c.ifc_guid);
  const selected = available.find((c) => c.id === id);
  const save = async () => {
    if (!selected || !item.guid) return;
    setBusy(true);
    try {
      await call(`/components/${selected.id}`, { method: "PATCH", body: { ifc_guid: item.guid } });
      toast(`Koblet til ${selected.name}`, "ok");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Kunne ikke koble til komponenten.");
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title="Koble til komponent"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" loading={busy} disabled={!selected} onClick={save}>
            Lagre kobling
          </Button>
        </>
      }
    >
      <p className="mb-3 text-[13px] text-ink-2">Velg hvilken komponent «{item.label}» er i Plank. Bare komponenter i dette bygget uten IFC-kobling vises.</p>
      <Field label="Komponent">
        <Select value={id} disabled={busy} onChange={(e) => setId(e.target.value)}>
          <option value="">Velg komponent</option>
          {available.map((c) => {
            const room = rooms.get(c.room_id ?? "");
            const floor = floors.get(c.floor_id ?? "");
            return (
              <option key={c.id} value={c.id}>
                {[c.name, c.tfm, floor?.name, room?.number ?? room?.name].filter(Boolean).join(" · ")}
              </option>
            );
          })}
        </Select>
      </Field>
      {selected?.floor_id && item.floor && selected.floor_id !== item.floor.id && (
        <p className="mt-2 text-[12px] text-warn">Komponenten er registrert i en annen etasje. Koblingen endrer ikke plasseringen i registeret.</p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-bad">
          {error}
        </p>
      )}
    </Modal>
  );
}
