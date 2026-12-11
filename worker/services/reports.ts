import puppeteer, { type Browser } from "@cloudflare/puppeteer";
import { marked } from "marked";
import type { Env } from "../env";
import { first, insert } from "../lib/db";
import { indexDocumentText } from "../lib/documents";
import { ApiError, badRequest } from "../lib/http";
import { escapeHtml, newId, now } from "../lib/util";
import { DOCUMENT_KINDS } from "../../shared/types";
import { describeLocation, resolveWritableLocation, type Location } from "./portfolio";

const MAX_BODY = 400_000;

export interface ReportInput {
  title: string;
  summary: string;
  markdown?: string | null;
  html?: string | null;
  kind?: string | null;
  loc: Partial<Location>;
  author: string;
  userId: string | null;
}

export interface ReportResult {
  id: string;
  title: string;
  filename: string;
  size: number;
  place: string | null;
}

/** Lager en PDF-rapport og lagrer den i dokumentarkivet. Teksten indekseres med en gang, så den ikke må leses av AI. */
export async function createPdfReport(env: Env, orgId: string, input: ReportInput): Promise<ReportResult> {
  if (!env.BROWSER) throw new ApiError(503, "PDF-rapporter er ikke slått på");
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!title) throw badRequest("Rapporten mangler tittel");
  const markdown = input.markdown?.trim() ? input.markdown : null;
  const body = input.html?.trim() ? input.html : markdown ? (marked.parse(markdown, { async: false }) as string) : "";
  if (!body.trim()) throw badRequest("Rapporten mangler innhold");
  if (body.length > MAX_BODY) throw badRequest("Rapporten er for lang");

  const loc = await resolveWritableLocation(env, orgId, input.loc);
  const hasPlace = Boolean(loc.property_id || loc.building_id);
  const [org, place] = await Promise.all([
    first<{ name: string }>(env.DB, `SELECT name FROM orgs WHERE id = ?`, orgId),
    hasPlace ? describeLocation(env, orgId, loc) : Promise.resolve(""),
  ]);
  const orgName = org?.name ?? "";
  const date = new Date();
  const pdf = await renderPdf(env, reportHtml({ title, body, orgName, place, author: input.author, date }), footerHtml(orgName, title));

  const kind = input.kind && input.kind in DOCUMENT_KINDS ? input.kind : "rapport";
  const filename = `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").slice(0, 150)} ${isoDate(date)}.pdf`;
  const id = newId("doc");
  const key = `orgs/${orgId}/documents/${id}/${filename}`;
  await env.FILES.put(key, pdf, { httpMetadata: { contentType: "application/pdf" } });
  const summary = input.summary.trim().slice(0, 1000) || null;
  const t = now();
  // «stored» og ikke «ready»: egne rapporter skal ikke spise av gratiskvoten for leste dokumenter
  await insert(env.DB, "documents", {
    id,
    org_id: orgId,
    ...loc,
    component_id: null,
    title,
    filename,
    mime: "application/pdf",
    size: pdf.byteLength,
    r2_key: key,
    kind,
    ns3451: null,
    summary,
    status: "stored",
    uploaded_by: input.userId,
    created_at: t,
    updated_at: t,
  }).run();
  const text = [title, summary, markdown ?? htmlToText(body)].filter(Boolean).join("\n\n");
  const chars = await indexDocumentText(env, { id, org_id: orgId, title }, text);
  await env.DB.prepare(`UPDATE documents SET text_chars = ? WHERE id = ?`).bind(chars, id).run();
  return { id, title, filename, size: pdf.byteLength, place: place || null };
}

async function renderPdf(env: Env, html: string, footer: string): Promise<Uint8Array> {
  let browser: Browser | undefined;
  try {
    browser = await puppeteer.launch(env.BROWSER!);
    const page = await browser.newPage();
    // Agenten skriver innholdet selv: ingen nettverk, så rapporten kan ikke hente eller sende noe
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      if (/^(data|about):/.test(req.url())) req.continue().catch(() => undefined);
      else req.abort().catch(() => undefined);
    });
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: footer,
      margin: { top: "16mm", bottom: "18mm", left: "16mm", right: "16mm" },
    });
    return new Uint8Array(pdf);
  } catch (err) {
    console.error("PDF-rapporten kunne ikke lages", err);
    throw new ApiError(502, "Klarte ikke å lage PDF-en. Prøv igjen om litt.");
  } finally {
    await browser?.close().catch((err) => console.error("Nettleseren lot seg ikke lukke", err));
  }
}

function reportHtml(r: { title: string; body: string; orgName: string; place: string; author: string; date: Date }): string {
  const meta = [r.place, formatDate(r.date), `Laget av ${r.author}`].filter(Boolean).map((m) => `<span>${escapeHtml(m)}</span>`).join("");
  return `<!doctype html>
<html lang="nb">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(r.title)}</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<header class="report-head">
${r.orgName ? `<div class="report-org">${escapeHtml(r.orgName)}</div>` : ""}
<h1 class="report-title">${escapeHtml(r.title)}</h1>
<div class="report-meta">${meta}</div>
</header>
<main class="report-body">
${r.body}
</main>
</body>
</html>`;
}

function footerHtml(orgName: string, title: string): string {
  const left = escapeHtml([orgName, title].filter(Boolean).join(" · "));
  return `<div style="width:100%;padding:0 16mm;font-family:Helvetica,Arial,sans-serif;font-size:7.5px;color:#7a7f87;display:flex;justify-content:space-between;gap:12px"><span style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis">${left}</span><span style="white-space:nowrap">Side <span class="pageNumber"></span> av <span class="totalPages"></span></span></div>`;
}

const REPORT_CSS = `
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;font-family:"Inter","Helvetica Neue",Helvetica,Arial,"Liberation Sans","DejaVu Sans",sans-serif;font-size:10.5pt;line-height:1.5;color:#1d2024}
.report-head{border-bottom:2px solid #1d2024;padding-bottom:10px;margin-bottom:22px}
.report-org{font-size:8.5pt;letter-spacing:.08em;text-transform:uppercase;color:#6b7078}
.report-title{font-size:22pt;line-height:1.15;margin:6px 0 8px;letter-spacing:-.01em}
.report-meta{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:9pt;color:#555a62}
.report-body h1{font-size:17pt;margin:26px 0 8px}
.report-body h2{font-size:14pt;margin:24px 0 8px}
.report-body h3{font-size:11.5pt;margin:18px 0 6px}
.report-body h1,.report-body h2,.report-body h3,.report-body h4{break-after:avoid;line-height:1.25}
.report-body p,.report-body ul,.report-body ol{margin:0 0 10px}
.report-body li{margin:2px 0}
.report-body table{width:100%;border-collapse:collapse;margin:10px 0 16px;font-size:9.5pt}
.report-body thead{display:table-header-group}
.report-body th{text-align:left;font-weight:600;background:#f1f2f4;border-bottom:1px solid #c9ccd1}
.report-body th,.report-body td{padding:6px 8px;border-bottom:1px solid #e3e5e8;vertical-align:top}
.report-body tr{break-inside:avoid}
.report-body blockquote{margin:12px 0;padding:4px 14px;border-left:3px solid #c9ccd1;color:#41464d}
.report-body code{font-family:Menlo,"DejaVu Sans Mono",monospace;font-size:9pt;background:#f1f2f4;padding:1px 4px;border-radius:3px}
.report-body pre{background:#f1f2f4;padding:10px;border-radius:4px;white-space:pre-wrap}
.report-body pre code{background:none;padding:0}
.report-body hr{border:0;border-top:1px solid #e3e5e8;margin:18px 0}
.report-body img,.report-body svg{max-width:100%}
.report-body a{color:inherit}
`;

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/h\d|\/li|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

function isoDate(d: Date): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Oslo" }).format(d);
}

function formatDate(d: Date): string {
  return new Intl.DateTimeFormat("nb-NO", { dateStyle: "long", timeZone: "Europe/Oslo" }).format(d);
}
