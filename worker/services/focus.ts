import type { Env } from "../env";
import { brregProfile } from "../lib/brreg";
import { all, first } from "../lib/db";
import { now, parseJson } from "../lib/util";
import { FOCUSES, FOCUS_LABEL, isFocus, type Focus } from "../../shared/focus";

/** Gjetningen regnes ut på nytt etter dette. Arkivet vokser raskt den første timen. */
const RECHECK_MS = 30 * 60 * 1000;

interface FocusRow {
  name: string;
  brand: string | null;
  org_nr: string | null;
  focus: string | null;
  focus_auto: string | null;
  focus_reasons: string | null;
  focus_checked_at: number | null;
  nace: string | null;
}

export interface FocusState {
  focus: Focus;
  chosen: boolean;
  auto: Focus;
  reasons: string[];
}

type Scores = Record<Focus, number>;

/** Næringskode «68.200 Utleie …». Slås opp én gang og lagres. Tom streng betyr slått opp uten treff. */
async function naceOf(env: Env, orgId: string, row: FocusRow): Promise<{ code: string; text: string; form: string | null } | null> {
  if (row.nace === "" || !row.org_nr) return null;
  if (row.nace) {
    const [code = "", form = "", ...rest] = row.nace.split("|");
    return { code, form: form || null, text: rest.join("|") };
  }
  const profile = await brregProfile(row.org_nr);
  if (!profile) return null;
  const stored = profile.nace ? `${profile.nace}|${profile.orgFormKode ?? ""}|${profile.naceText ?? ""}` : "";
  await env.DB.prepare(`UPDATE orgs SET nace = ? WHERE id = ?`).bind(stored, orgId).run();
  return profile.nace ? { code: profile.nace, form: profile.orgFormKode, text: profile.naceText ?? "" } : null;
}

const pct = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

/** Poeng per bruksområde, med en lesbar grunn for hvert tegn som teller */
export async function detectFocus(env: Env, orgId: string, row: FocusRow): Promise<{ auto: Focus; reasons: string[] }> {
  const scores: Scores = { compliance: 0, fdv: 0.5, utleie: 0, styre: 0 };
  const reasons: Record<Focus, string[]> = { compliance: [], fdv: [], utleie: [], styre: [] };
  const add = (focus: Focus, points: number, why: string) => {
    scores[focus] += points;
    reasons[focus].push(why);
  };

  const nace = await naceOf(env, orgId, row);
  if (nace) {
    const { code, text, form } = nace;
    const label = `Næringskode ${code}${text ? ` ${text.toLowerCase()}` : ""}`;
    if (code.startsWith("97.0") || code === "68.202" || code === "68.203") add("styre", 4, label);
    else if (code.startsWith("68.2")) add("utleie", 4, label);
    else if (code.startsWith("68.3")) {
      add("fdv", 2, label);
      add("utleie", 1.5, label);
    } else if (code.startsWith("68.1") || /^4[1-3]\./.test(code) || code.startsWith("71.1") || code.startsWith("84.")) {
      add("compliance", 2.5, label);
    } else if (/^(85|86|87|93|94)\./.test(code)) {
      add("fdv", 1.5, label);
      add("compliance", 1, label);
    }
    if (form === "BRL" || form === "ESEK" || form === "BBL") add("styre", 3, form === "BRL" ? "Registrert som borettslag" : form === "ESEK" ? "Registrert som eierseksjonssameie" : "Registrert som boligbyggelag");
    if (form === "KOMM" || form === "FYLK" || form === "KF" || form === "IKS") add("compliance", 3, "Offentlig virksomhet");
  }
  if (row.brand === "sameie") add("styre", 2, "Kom inn via LAFT Sameie & Borettslag");
  if (/\b(sameie|borettslag|brl)\b/i.test(row.name)) add("styre", 2, `Navnet «${row.name}»`);
  else if (/utleie|eiendom/i.test(row.name)) add("utleie", 1, `Navnet «${row.name}»`);

  const [kinds, leases, asked] = await Promise.all([
    all<{ kind: string; n: number }>(env.DB, `SELECT kind, COUNT(*) AS n FROM documents WHERE org_id = ? GROUP BY kind`, orgId),
    first<{ units: number; leases: number }>(
      env.DB,
      `SELECT (SELECT COUNT(*) FROM lease_units WHERE org_id = ?1) AS units, (SELECT COUNT(*) FROM leases WHERE org_id = ?1) AS leases`,
      orgId,
    ),
    all<{ text: string }>(
      env.DB,
      `SELECT lower(m.content) AS text FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE m.org_id = ? AND m.role = 'user' AND c.source = 'chat' AND m.content LIKE '[{"type":"text"%' ORDER BY m.created_at DESC LIMIT 30`,
      orgId,
    ),
  ]);

  // «annet» og bilder sier ingenting om bruken, og skal ikke vanne ut resten
  const total = kinds.filter((k) => k.kind !== "annet" && k.kind !== "bilde").reduce((sum, k) => sum + k.n, 0);
  const count = (...names: string[]) => kinds.filter((k) => names.includes(k.kind)).reduce((sum, k) => sum + k.n, 0);
  const control = count("kontroll", "sertifikat");
  const product = count("fdv", "produktdatablad", "brukermanual");
  if (total >= 5) {
    if (pct(control, total) >= 0.4) add("compliance", pct(control, total) >= 0.6 ? 3 : 2, `${control} av ${total} dokumenter er kontrollrapporter og sertifikater`);
    if (pct(product, total) >= 0.35) add("fdv", pct(product, total) >= 0.55 ? 2.5 : 1.5, `${product} av ${total} dokumenter er FDV, produktdatablad og bruksanvisninger`);
    if (count("avtale") >= 3) add("utleie", 1, `${count("avtale")} avtaler og kontrakter i arkivet`);
  }
  if ((leases?.units ?? 0) > 0 || (leases?.leases ?? 0) > 0) add("utleie", 5, "Dere har lagt inn utleieenheter");

  const words: [Focus, RegExp, string][] = [
    ["utleie", /leietaker|husleie|leiekontrakt|utleie/, "Dere har spurt agenten om utleie"],
    ["compliance", /kontroll|tilsyn|samsvar|sertifikat|brannvern|el-kontroll|avvik/, "Dere har spurt agenten om kontroll og samsvar"],
    ["fdv", /service|vedlikehold|komponent|leverandør/, "Dere har spurt agenten om drift og vedlikehold"],
    ["styre", /styret|styremøte|årsmøte|generalforsamling|beboer|seksjonseier/, "Dere har spurt agenten om styrearbeid"],
  ];
  for (const [focus, re, why] of words) {
    const hits = asked.filter((a) => re.test(a.text)).length;
    if (hits > 0) add(focus, Math.min(3, hits), why);
  }

  const auto = [...FOCUSES].sort((a, b) => scores[b] - scores[a])[0]!;
  const why = reasons[auto].length ? reasons[auto] : [`Ingen tydelige tegn ennå, så vi starter med ${FOCUS_LABEL.fdv.toLowerCase()}`];
  return { auto, reasons: why.slice(0, 3) };
}

/** Valgt bruksområde, ellers en gjetning som lagres og friskes opp når den er gammel */
export async function orgFocus(env: Env, orgId: string): Promise<FocusState> {
  const row = await first<FocusRow>(
    env.DB,
    `SELECT name, brand, org_nr, focus, focus_auto, focus_reasons, focus_checked_at, nace FROM orgs WHERE id = ?`,
    orgId,
  );
  if (!row) return { focus: "fdv", chosen: false, auto: "fdv", reasons: [] };
  let auto = isFocus(row.focus_auto) ? row.focus_auto : null;
  let reasons = parseJson<string[]>(row.focus_reasons, []);
  if (!auto || !row.focus_checked_at || now() - row.focus_checked_at > RECHECK_MS) {
    const guess = await detectFocus(env, orgId, row);
    auto = guess.auto;
    reasons = guess.reasons;
    await env.DB.prepare(`UPDATE orgs SET focus_auto = ?, focus_reasons = ?, focus_checked_at = ? WHERE id = ?`)
      .bind(auto, JSON.stringify(reasons), now(), orgId)
      .run();
  }
  const chosen = isFocus(row.focus) ? row.focus : null;
  return { focus: chosen ?? auto, chosen: Boolean(chosen), auto, reasons };
}
