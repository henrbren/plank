import { lazy, Suspense } from "react";
import { useSearchParams } from "react-router";
import { viewParams } from "./model";
import { Box, Expand, FileImage, Layers3, Upload } from "lucide-react";
import type { Federation } from "@shared/ifc";
import { useFocus, useOrg, useOrgQuery } from "@/lib/app";
import { formatDate } from "@/lib/format";
import { Button, ButtonLink, EmptyState, ErrorState, Loading, Select } from "@/components/ui";
import { useLeaseModules } from "@/lib/modules";

const EmbeddedModel = lazy(() => import("./ModelPage").then((m) => ({ default: m.EmbeddedModel })));

interface ModelFile {
  id: string;
  title: string;
  size: number;
  created_at: number;
}

export function BuildingBim({ buildingId, onUpload, onPlan }: { buildingId: string; onUpload: () => void; onPlan: () => void }) {
  const { orgId, canEdit } = useOrg();
  const models = useOrgQuery<ModelFile[]>(`/ifc/models?building_id=${buildingId}`);
  const federation = useOrgQuery<Federation>(`/ifc/federation?building_id=${buildingId}`);
  const together = federation.data?.models.length ?? 0;
  const togetherLink = (
    <ButtonLink size="sm" to={`/o/${orgId}/models/samlet?bygg=${buildingId}`} icon={<Layers3 className="size-3.5" />}>
      {together > 1 ? `Alle ${together} samlet` : "Samlet visning"}
    </ButtonLink>
  );
  const { focus } = useFocus();
  const [params, setParams] = useSearchParams();
  const chosen = params.get("model");
  const setChosen = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("model", id);
    next.delete("element");
    next.delete("etasje");
    setParams(next, { replace: true });
  };
  const active = models.data?.find((m) => m.id === chosen) ?? models.data?.[0];
  if (models.isLoading) return <Loading />;
  if (models.error) return <ErrorState error={models.error} />;
  if (!active)
    return (
      <EmptyState
        icon={<Box className="size-5" />}
        title={canEdit ? "Se bygget i 3D" : "Ingen modeller i bygget"}
        description={
          canEdit
            ? "Start med en plantegning i PDF eller bildeformat, eller last opp en ferdig IFC-fil. Klikk på rom for å se oppgaver, utstyr og dokumenter."
            : "En redaktør kan legge til en IFC-fil eller lage en modell fra en plantegning."
        }
        action={
          (canEdit || together > 0) && (
            <div className="flex flex-wrap justify-center gap-2">
              {canEdit && (
                <>
                  <Button variant="primary" icon={<FileImage className="size-4" />} onClick={onPlan}>
                    Fra plantegning
                  </Button>
                  <Button icon={<Upload className="size-4" />} onClick={onUpload}>
                    Last opp IFC
                  </Button>
                </>
              )}
              {together > 0 && togetherLink}
            </div>
          )
        }
      />
    );
  const view = focus.bim?.documentId === active.id ? viewParams(focus.bim.elementId, focus.bim.storey) : "";
  const href = `/o/${orgId}/models/${active.id}${view ? "?" + view : ""}`;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(models.data?.length ?? 0) > 1 ? (
          <Select aria-label="Velg BIM-modell" className="min-w-0 flex-1 basis-48" value={active.id} onChange={(e) => setChosen(e.target.value)}>
            {models.data?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title} · {formatDate(m.created_at)}
              </option>
            ))}
          </Select>
        ) : (
          <h2 className="min-w-0 flex-1 basis-40 truncate text-[15px] font-semibold">{active.title}</h2>
        )}
        {canEdit && (
          <Button size="sm" icon={<Upload className="size-3.5" />} onClick={onUpload}>
            Last opp IFC
          </Button>
        )}
        {togetherLink}
        <ButtonLink variant="primary" size="sm" to={href} icon={<Expand className="size-3.5" />}>
          Åpne i full visning
        </ButtonLink>
      </div>
      <div className="flex h-[75dvh] min-h-[540px] flex-col overflow-hidden rounded-xl border border-line bg-panel">
        <Suspense fallback={<Loading />}>
          <EmbeddedModel id={active.id} />
        </Suspense>
      </div>
    </>
  );
}

export function ModelLink({ building, guid, storey }: { building?: string | null; guid?: string | null; storey?: string }) {
  const { orgId } = useOrg();
  const { drift } = useLeaseModules();
  const query = new URLSearchParams({ building_id: building ?? "", ...(guid ? { guid } : { storey: storey ?? "" }) });
  const match = useOrgQuery<{ document_id: string; express_id: number; storey: string } | null>(drift && building && (guid || storey) ? `/ifc/locate?${query}` : null);
  if (!match.data) return null;
  const view = viewParams(guid ? match.data.express_id : undefined, match.data.storey);
  return (
    <ButtonLink to={`/o/${orgId}/models/${match.data.document_id}?${view}`} icon={<Box className="size-4" />}>
      Vis i 3D
    </ButtonLink>
  );
}
