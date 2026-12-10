import { useMemo, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, FileText, FolderOpen, Search } from "lucide-react";
import type { SharedArtifact, SharedDocument, SharedFolder } from "@shared/types";
import { DocKindBadge, Logo } from "@/components/domain";
import { EmptyState, ErrorState, Input, Loading } from "@/components/ui";
import { ArtifactFrame } from "@/features/artifacts/ArtifactFrame";
import { api } from "@/lib/api";
import { formatBytes, formatDate } from "@/lib/format";

/** Delingslenke. Bare denne siden, uten resten av Plank, og uten mulighet til å endre. */
export function SharePage() {
  const { token } = useParams();
  const page = useQuery({
    queryKey: ["share", token],
    queryFn: () => api<SharedArtifact>(`/share/${encodeURIComponent(token ?? "")}`),
    enabled: Boolean(token),
    retry: false,
  });

  if (page.isLoading) return <Loading />;
  if (page.error || !page.data) {
    return (
      <div className="flex h-dvh items-center justify-center p-6">
        <ErrorState error={page.error ?? new Error("Lenken er ikke gyldig")} />
      </div>
    );
  }
  const shared = page.data;

  return (
    <div className="flex h-dvh flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-4">
        <Logo withText={false} />
        <h1 className="min-w-0 flex-1 truncate text-[14px] font-semibold">{shared.title}</h1>
        <span className="shrink-0 text-[12px] text-muted">Bare lesing</span>
      </header>
      <div className="min-h-0 flex-1">
        <ArtifactFrame
          html={shared.html}
          artifactId={shared.artifactId}
          buildingId={shared.buildingId}
          propertyId={shared.propertyId}
          orgName={shared.orgName}
          shareToken={token}
        />
      </div>
    </div>
  );
}

function useShared<T>(path: string, token: string | undefined) {
  return useQuery({
    queryKey: ["share", path, token],
    queryFn: () => api<T>(`/share/${path}/${encodeURIComponent(token ?? "")}`),
    enabled: Boolean(token),
    retry: false,
  });
}

function ShareShell({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-4">
        <Logo withText={false} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[14px] font-semibold">{title}</h1>
        </div>
        {subtitle && <span className="hidden shrink-0 text-[12px] text-muted sm:block">{subtitle}</span>}
        {actions}
      </header>
      {children}
    </div>
  );
}

function ShareError({ error }: { error: unknown }) {
  return (
    <div className="flex h-dvh items-center justify-center p-6">
      <ErrorState error={error ?? new Error("Lenken er ikke gyldig")} />
    </div>
  );
}

const linkButton = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-2.5 text-[13px] font-medium hover:bg-panel-2";

/** Ett delt dokument: forhåndsvisning og nedlasting */
export function SharedDocumentPage() {
  const { token } = useParams();
  const q = useShared<SharedDocument>("d", token);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ShareError error={q.error} />;
  const d = q.data;
  const file = `/api/share/d/${encodeURIComponent(token ?? "")}/file`;
  const isPdf = d.mime === "application/pdf";
  const isImage = d.mime.startsWith("image/") && d.inline;
  return (
    <ShareShell
      title={d.title}
      subtitle={d.orgName}
      actions={
        <a href={`${file}?download=1`} className={linkButton}>
          <Download className="size-3.5" />
          Last ned
        </a>
      }
    >
      {isPdf ? (
        <iframe src={file} title={d.title} className="min-h-0 w-full flex-1 border-0 bg-panel" />
      ) : isImage ? (
        <div className="flex flex-1 items-center justify-center p-4">
          <img src={file} alt={d.title} className="max-h-[calc(100dvh-80px)] max-w-full rounded-lg border border-line" />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 text-center">
            <FileText className="mx-auto size-8 text-muted" />
            <div className="mt-3 text-[15px] font-semibold">{d.title}</div>
            <div className="mt-1 text-[13px] text-muted">
              {d.filename} · {formatBytes(d.size)}
            </div>
            <div className="mt-4 flex justify-center gap-2">
              {d.inline && (
                <a href={file} target="_blank" rel="noreferrer" className={linkButton}>
                  <ExternalLink className="size-3.5" />
                  Åpne
                </a>
              )}
              <a href={`${file}?download=1`} className={linkButton}>
                <Download className="size-3.5" />
                Last ned
              </a>
            </div>
          </div>
        </div>
      )}
    </ShareShell>
  );
}

type FolderDoc = SharedFolder["documents"][number];

function FolderGroup({ title, docs, fileUrl }: { title: string; docs: FolderDoc[]; fileUrl: (id: string) => string }) {
  if (!docs.length) return null;
  return (
    <section className="mt-6">
      <h2 className="mb-2 text-[13px] font-semibold text-ink-2">
        {title} <span className="font-normal text-muted">({docs.length})</span>
      </h2>
      <ul className="overflow-hidden rounded-xl border border-line bg-panel">
        {docs.map((d) => (
          <li key={d.id} className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0">
            <FileText className="size-4 shrink-0 text-muted" />
            <div className="min-w-0 flex-1">
              <a href={d.inline ? fileUrl(d.id) : `${fileUrl(d.id)}?download=1`} target={d.inline ? "_blank" : undefined} rel="noreferrer" className="block truncate text-[14px] font-medium hover:underline">
                {d.title}
              </a>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
                <DocKindBadge kind={d.kind} />
                {d.place && <span>{d.place}</span>}
                <span>{formatDate(d.created_at)}</span>
                <span>{formatBytes(d.size)}</span>
              </div>
            </div>
            <a href={`${fileUrl(d.id)}?download=1`} className={linkButton} aria-label={`Last ned ${d.title}`}>
              <Download className="size-3.5" />
              <span className="hidden sm:inline">Last ned</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Mappen til en seksjon: seksjonens dokumenter og byggets fellesdokumenter */
export function SharedFolderPage() {
  const { token } = useParams();
  const q = useShared<SharedFolder>("f", token);
  const [query, setQuery] = useState("");
  const docs = useMemo(() => {
    const all = q.data?.documents ?? [];
    const s = query.trim().toLowerCase();
    return s ? all.filter((d) => `${d.title} ${d.filename} ${d.place ?? ""}`.toLowerCase().includes(s)) : all;
  }, [q.data, query]);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ShareError error={q.error} />;
  const f = q.data;
  const fileUrl = (id: string) => `/api/share/f/${encodeURIComponent(token ?? "")}/docs/${encodeURIComponent(id)}/file`;
  return (
    <ShareShell title={`${f.title} · ${f.building}`} subtitle={f.orgName}>
      <main className="mx-auto w-full max-w-3xl px-4 py-7 sm:px-6">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <FolderOpen className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="text-[20px] font-semibold tracking-tight">{f.title}</h1>
            <p className="text-[13px] text-muted">{[f.kind, f.building, f.address ?? f.property].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
        {f.documents.length > 8 && (
          <div className="relative mt-5">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Søk i dokumentene" className="pl-9" />
          </div>
        )}
        {f.documents.length === 0 ? (
          <div className="mt-8">
            <EmptyState icon={<FileText className="size-5" />} title="Ingen dokumenter ennå" description="Dokumenter som legges i mappen, dukker opp her." />
          </div>
        ) : docs.length === 0 ? (
          <p className="mt-6 text-[13.5px] text-muted">Ingen dokumenter passer søket.</p>
        ) : (
          <>
            <FolderGroup title="Seksjonens dokumenter" docs={docs.filter((d) => d.group === "section")} fileUrl={fileUrl} />
            <FolderGroup title={`Felles for ${f.building}`} docs={docs.filter((d) => d.group === "common")} fileUrl={fileUrl} />
          </>
        )}
        <p className="mt-8 text-center text-[12px] text-muted">Delt fra {f.orgName} med Plank. Bare lesing.</p>
      </main>
    </ShareShell>
  );
}
