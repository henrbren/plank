import { useEffect, useState } from "react";
import type { Component, Document } from "@shared/types";
import { DOCUMENT_KINDS } from "@shared/types";
import { useOrgQuery, useOrgApi } from "@/lib/app";
import { Button, Field, Input, Modal, Select, Textarea } from "@/components/ui";
import { LocationPicker, type LocationValue } from "@/components/forms";

export function DocumentEditModal({ open, onClose, doc }: { open: boolean; onClose: () => void; doc: Document }) {
  const call = useOrgApi();
  const [title, setTitle] = useState(doc.title);
  const [kind, setKind] = useState<string>(doc.kind);
  const [ns, setNs] = useState(doc.ns3451 ?? "");
  const [summary, setSummary] = useState(doc.summary ?? "");
  const [componentId, setComponentId] = useState(doc.component_id ?? "");
  const [loc, setLoc] = useState<LocationValue>({ property_id: doc.property_id ?? "", building_id: doc.building_id ?? "", part_id: doc.part_id ?? "", floor_id: doc.floor_id ?? "", room_id: doc.room_id ?? "" });
  const [busy, setBusy] = useState(false);
  const comps = useOrgQuery<Component[]>(loc.building_id ? `/components?building_id=${loc.building_id}` : null);
  useEffect(() => {
    if (open) {
      setTitle(doc.title);
      setKind(doc.kind);
      setNs(doc.ns3451 ?? "");
      setSummary(doc.summary ?? "");
      setComponentId(doc.component_id ?? "");
      setLoc({ property_id: doc.property_id ?? "", building_id: doc.building_id ?? "", part_id: doc.part_id ?? "", floor_id: doc.floor_id ?? "", room_id: doc.room_id ?? "" });
    }
  }, [open, doc]);
  const save = async () => {
    setBusy(true);
    try {
      await call(`/documents/${doc.id}`, {
        method: "PATCH",
        body: {
          title,
          kind,
          ns3451: ns,
          summary,
          property_id: loc.property_id || null,
          building_id: loc.building_id || null,
          part_id: loc.part_id || null,
          floor_id: loc.floor_id || null,
          room_id: loc.room_id || null,
          component_id: componentId || null,
        },
      });
      onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Rediger dokument"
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
      <div className="flex flex-col gap-4">
        <Field label="Tittel">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Type">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(DOCUMENT_KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="NS 3451">
            <Input value={ns} onChange={(e) => setNs(e.target.value)} />
          </Field>
        </div>
        <Field label="Sammendrag">
          <Textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} />
        </Field>
        <LocationPicker value={loc} onChange={setLoc} />
        <Field label="Komponent">
          <Select value={componentId} disabled={!loc.building_id} onChange={(e) => setComponentId(e.target.value)}>
            <option value="">–</option>
            {comps.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}
