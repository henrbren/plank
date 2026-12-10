import { Navigate, useParams } from "react-router";
import type { Document } from "@shared/types";
import { useOrg, useOrgQuery } from "@/lib/app";
import { ErrorState, Loading } from "@/components/ui";
import { DocumentExplorer } from "@/features/documents/Explorer";
import { documentHref } from "@/features/documents/model";

/** Dokumentarkivet: mapper, steder og typer til venstre, filene i midten og detaljer til høyre. */
export function DocumentsPage() {
  return <DocumentExplorer />;
}

/** Gamle lenker til ett dokument (fra agenten, e-post og lister) åpnes i arkivet. */
export function DocumentPage() {
  const { id } = useParams();
  const { orgId } = useOrg();
  const doc = useOrgQuery<Document>(`/documents/${id}`);
  if (doc.error) return <ErrorState error={doc.error} />;
  if (!doc.data) return <Loading />;
  return <Navigate to={documentHref(orgId, doc.data)} replace />;
}
