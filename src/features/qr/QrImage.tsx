import { useMemo, type CSSProperties } from "react";
import { encode } from "uqr";

/** Lenken et QR-merke peker på. Bruker domenet brukeren er på, så Næringsmappa-merker går til mappa.laft.io. */
export function qrUrl(code: string) {
  return `${window.location.origin}/q/${code}`;
}

/** Én sti for alle mørke moduler, så merket blir skarpt både på skjerm og papir */
function qrPath(value: string): { size: number; d: string } {
  const qr = encode(value, { ecc: "M", border: 2 });
  let d = "";
  qr.data.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      d += `M${start} ${y}h${x - start}v1h${start - x}z`;
    }
  });
  return { size: qr.size, d };
}

export function QrImage({ value, className, style, title }: { value: string; className?: string; style?: CSSProperties; title?: string }) {
  const { size, d } = useMemo(() => qrPath(value), [value]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className={className} style={style} role="img" aria-label={title ?? "QR-kode"} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** SVG-fil til nedlasting, f.eks. for skiltleverandøren */
export function qrSvgFile(value: string): Blob {
  const { size, d } = qrPath(value);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * 10}" height="${size * 10}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  return new Blob([svg], { type: "image/svg+xml" });
}
