import { useState } from "react";
import { IFC_INDEX_LIMIT } from "@shared/ifc";
import type { Document, IfcSummary, TreeProperty } from "@shared/types";
import { useOrgApi, useOrgQuery } from "@/lib/app";
import { formatDateTime, formatNumber } from "@/lib/format";
import { Button, Checkbox, Field, Modal, Select, useToast } from "@/components/ui";
import type { IfcViewer } from "./viewer";
import type { Model } from "./model";

interface IfcImportResult {
  elements: number;
  floors_matched: number;
  floors_created: number;
  floors_merged: number;
  rooms_created: number;
  rooms_updated: number;
  rooms_removed: number;
  parts_linked: number;
}

function importSummary(r: IfcImportResult): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const bits = [
    r.floors_matched > 0 && `${plural(r.floors_matched, "etasje", "etasjer")} kjent igjen`,
    r.floors_created > 0 && `${plural(r.floors_created, "ny etasje", "nye etasjer")}`,
    r.floors_merged > 0 && `${plural(r.floors_merged, "dobbel etasje", "doble etasjer")} slått sammen`,
    r.parts_linked > 0 && `${plural(r.parts_linked, "seksjon", "seksjoner")} koblet`,
    r.rooms_created > 0 && `${plural(r.rooms_created, "nytt rom", "nye rom")}`,
    r.rooms_removed > 0 && `${plural(r.rooms_removed, "overflødig rom", "overflødige rom")} fjernet`,
  ].filter(Boolean);
  return `Indekserte ${r.elements} elementer${bits.length ? ` · ${bits.join(" · ")}` : ""}`;
}

export function ConnectModel({ doc, viewer, model, summary, onClose }: { doc: Document; viewer: IfcViewer; model: Model; summary?: IfcSummary | null; onClose: () => void }) {
  const call = useOrgApi();
  const toast = useToast();
  const tree = useOrgQuery<TreeProperty[]>(doc.building_id ? null : "/portfolio/tree");
  const [building, setBuilding] = useState(doc.building_id ?? "");
  const [create, setCreate] = useState(!summary);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const spaces = model.items.filter((i) => i.space);
  const place = !!building && model.byStorey.size > 0;
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const storeys = place && create ? await viewer.getStoreys() : [];
      if (!doc.building_id && building) {
        await call(`/documents/${doc.id}`, { method: "PATCH", body: { building_id: building } });
      }
      const result = await call<IfcImportResult>("/ifc/import", {
        body: {
          document_id: doc.id,
          schema: viewer.schema,
          storeys,
          elements: model.items.slice(0, IFC_INDEX_LIMIT).map(({ express_id, guid, ifc_type, name, storey, props }) => ({
            express_id,
            guid,
            ifc_type,
            name: name?.slice(0, 300) ?? null,
            storey: storey?.slice(0, 200) ?? null,
            props,
          })),
          create_locations: place && create,
        },
      });
      toast(importSummary(result), "ok");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Kunne ikke koble til modellen.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title="Koble til Plank"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="primary" disabled={!model.items.length} loading={busy} onClick={save}>
            {place && create ? "Koble til og importer" : summary ? "Oppdater indeks" : "Gjør søkbar"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-[13px] leading-relaxed text-ink-2">
        <div>
          <div className="font-medium text-ink">{doc.title}</div>
          {model.byStorey.size} etasjer · {spaces.length} rom og soner · {formatNumber(model.items.length)} elementer
          {summary && <div className="text-muted">Sist indeksert {formatDateTime(summary.indexed_at)}</div>}
        </div>
        <p>Agentene kan søke etter rom og utstyr i modellen og lenke direkte til dem i 3D.</p>
        {model.items.length > IFC_INDEX_LIMIT && (
          <p className="text-warn">Bare de første {formatNumber(IFC_INDEX_LIMIT)} elementene blir søkbare for agentene. Du kan fortsatt se hele modellen her.</p>
        )}
        {!doc.building_id && (
          <Field label="Bygg" hint="Velg et bygg for å se oppgaver, sider og dokumenter i modellen.">
            <Select value={building} disabled={busy} onChange={(e) => setBuilding(e.target.value)}>
              <option value="">Bare gjør modellen søkbar</option>
              {tree.data?.map((p) => (
                <optgroup key={p.id} label={p.name}>
                  {p.buildings.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Field>
        )}
        {place && (
          <div className="rounded-lg bg-panel-2 p-2">
            <Checkbox
              checked={create}
              disabled={busy}
              onChange={setCreate}
              label={`Importer etasjer og rom${doc.building_name ? ` i ${doc.building_name}` : ""}`}
              description="Plank kobler til eksisterende steder, oppdaterer rom og oppretter det som mangler. Doble etasjer kan slås sammen og ubrukte arealsoner fjernes."
            />
          </div>
        )}
        {error && (
          <p role="alert" className="text-bad">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
