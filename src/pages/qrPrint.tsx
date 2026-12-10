import { useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { QR_TARGET_LABEL, type QrCode, type QrTargetType } from "@shared/types";
import { Button, cn, EmptyState, ErrorState, Loading, Select } from "@/components/ui";
import { QrImage, qrUrl } from "@/features/qr/QrImage";
import { api } from "@/lib/api";
import { useBrand } from "@/lib/brand";

/** Vanlige etikettark på A4. Mål i millimeter. */
const FORMATS = {
  small: { label: "Etiketter 3 × 7 (63,5 × 38,1 mm)", cols: 3, rows: 7, w: 63.5, h: 38.1, gap: 2.5, top: 15.1, left: 7.2, qr: 31 },
  large: { label: "Store etiketter 2 × 4 (99,1 × 67,7 mm)", cols: 2, rows: 4, w: 99.1, h: 67.7, gap: 2.5, top: 13.1, left: 4.65, qr: 52 },
} as const;
type FormatId = keyof typeof FORMATS;

const ORDER: QrTargetType[] = ["property", "building", "part", "floor", "room", "component"];

/** Utskrift av QR-merker. Åpnes i egen fane fra QR-modalen eller bygget. */
export function QrPrintPage() {
  const { orgId } = useParams();
  const [params] = useSearchParams();
  const brand = useBrand();
  const [format, setFormat] = useState<FormatId>((params.get("format") as FormatId) in FORMATS ? (params.get("format") as FormatId) : "small");
  const ids = params.get("ids")?.split(",").filter(Boolean) ?? null;
  const building = params.get("bygg");
  const types = params.get("typer")?.split(",").filter(Boolean) ?? null;

  const q = useQuery({
    queryKey: ["qr-print", orgId, building],
    queryFn: () => api<QrCode[]>(`/orgs/${orgId}/qr${building ? `?building_id=${encodeURIComponent(building)}` : ""}`),
  });
  const codes = useMemo(() => {
    const all = (q.data ?? []).filter((c) => (!ids || ids.includes(c.id)) && (!types || types.includes(c.target_type)));
    return all.sort((a, b) => ORDER.indexOf(a.target_type) - ORDER.indexOf(b.target_type) || (a.place ?? "").localeCompare(b.place ?? "", "nb") || a.name.localeCompare(b.name, "nb", { numeric: true }));
  }, [q.data, ids, types]);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const f = FORMATS[format];
  const perPage = f.cols * f.rows;
  const sheets: QrCode[][] = [];
  for (let i = 0; i < codes.length; i += perPage) sheets.push(codes.slice(i, i + perPage));

  return (
    <div className="min-h-dvh bg-panel-2 print:bg-white">
      <style>{`@page { size: A4; margin: 0 } @media print { html, body { background: #fff } }`}</style>
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3 print:hidden">
        <div className="min-w-0 flex-1">
          <h1 className="text-[15px] font-semibold">QR-merker</h1>
          <p className="text-[12.5px] text-muted">
            {codes.length} {codes.length === 1 ? "merke" : "merker"} på {sheets.length} {sheets.length === 1 ? "ark" : "ark"}. Skriv ut i 100 % størrelse, uten marger.
          </p>
        </div>
        <Select className="w-auto" value={format} onChange={(e) => setFormat(e.target.value as FormatId)}>
          {(Object.keys(FORMATS) as FormatId[]).map((id) => (
            <option key={id} value={id}>
              {FORMATS[id].label}
            </option>
          ))}
        </Select>
        <Button variant="primary" icon={<Printer className="size-4" />} onClick={() => window.print()} disabled={!codes.length}>
          Skriv ut
        </Button>
      </header>
      {codes.length === 0 ? (
        <div className="p-10">
          <EmptyState title="Ingen merker å skrive ut" description="Lag QR-merker fra et bygg, et rom eller en komponent." />
        </div>
      ) : (
        <div className="flex flex-col items-center gap-6 py-6 print:block print:p-0">
          {sheets.map((sheet, i) => (
            <div
              key={i}
              className="relative bg-white shadow-sm print:shadow-none"
              style={{ width: "210mm", height: "297mm", padding: `${f.top}mm 0 0 ${f.left}mm`, breakAfter: i < sheets.length - 1 ? "page" : "auto", overflow: "hidden" }}
            >
              <div style={{ display: "grid", gridTemplateColumns: `repeat(${f.cols}, ${f.w}mm)`, gridAutoRows: `${f.h}mm`, columnGap: `${f.gap}mm` }}>
                {sheet.map((c) => (
                  <Label key={c.id} code={c} format={format} brand={brand.name} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Label({ code, format, brand }: { code: QrCode; format: FormatId; brand: string }) {
  const f = FORMATS[format];
  const large = format === "large";
  return (
    <div className="flex items-center overflow-hidden text-black" style={{ width: `${f.w}mm`, height: `${f.h}mm`, padding: large ? "4mm" : "2.5mm", gap: large ? "4mm" : "2.5mm" }}>
      <QrImage value={qrUrl(code.code)} className="shrink-0" style={{ width: `${f.qr}mm`, height: `${f.qr}mm` }} title={code.name} />
      <div className="flex min-w-0 flex-1 flex-col self-stretch justify-between" style={{ fontFamily: "Inter, Helvetica, Arial, sans-serif" }}>
        <div className="min-w-0">
          <div style={{ fontSize: large ? "7pt" : "5.5pt", letterSpacing: ".06em", textTransform: "uppercase", color: "#555" }}>{QR_TARGET_LABEL[code.target_type]}</div>
          <div lang="nb" className={cn("font-semibold break-words hyphens-auto", large ? "line-clamp-3" : "line-clamp-2")} style={{ fontSize: large ? "13pt" : "8.5pt", lineHeight: 1.15, marginTop: "0.6mm" }}>
            {code.name}
          </div>
          {code.place && (
            <div className="line-clamp-2" style={{ fontSize: large ? "8pt" : "6pt", color: "#444", marginTop: "0.8mm", lineHeight: 1.2 }}>
              {code.place}
            </div>
          )}
        </div>
        <div style={{ fontSize: large ? "7.5pt" : "5.5pt", color: "#333", lineHeight: 1.25 }}>
          <div>Skann for dokumentasjon{code.allow_reports ? " og for å melde feil" : ""}</div>
          <div style={{ color: "#777", marginTop: "0.5mm" }}>
            {brand} · {code.code}
          </div>
        </div>
      </div>
    </div>
  );
}
