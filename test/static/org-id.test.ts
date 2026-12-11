/**
 * Statisk sjekk: SQL mot tabeller med org_id skal filtrere på org_id.
 *
 * Mange unntak er riktige (cron og plattformadmin går på tvers av kunder, og noen spørringer går via en id
 * som allerede er sjekket mot organisasjonen). De ligger i org-id-baseline.json. Testen feiler bare når
 * det kommer en ny spørring uten org_id, eller når en spørring i baselinen er borte.
 *
 * Oppdater baselinen etter å ha sjekket hver ny spørring: UPDATE_BASELINE=1 npm test
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const BASELINE = resolve(import.meta.dirname, "org-id-baseline.json");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** Tabeller som har org_id, ut fra migrasjonene */
export function orgTables(): Set<string> {
  const tables = new Set<string>();
  const dir = join(ROOT, "migrations");
  for (const f of readdirSync(dir).sort()) {
    const sql = readFileSync(join(dir, f), "utf8");
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*?)\n\);/gi)) {
      if (/^\s*org_id\s/im.test(m[2]!)) tables.add(m[1]!.toLowerCase());
    }
    for (const m of sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN org_id\b/gi)) tables.add(m[1]!.toLowerCase());
  }
  return tables;
}

/** SQL-strenger i én fil: `…` og "…" som begynner med SELECT, UPDATE eller DELETE */
function sqlLiterals(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/`([^`]*)`|"((?:[^"\\\n]|\\.)*)"/g)) {
    const s = (m[1] ?? m[2] ?? "").trim();
    if (/^(WITH\b[\s\S]*?\)\s*)?(SELECT|UPDATE|DELETE)\b/i.test(s)) out.push(s);
  }
  return out;
}

function tablesIn(sql: string): string[] {
  const names: string[] = [];
  for (const m of sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)/gi)) names.push(m[1]!.toLowerCase());
  return names;
}

const normalize = (sql: string) => sql.replace(/\$\{[^}]*\}/g, "?").replace(/\s+/g, " ").slice(0, 160);

export function findUnscoped(): string[] {
  const tables = orgTables();
  const found = new Set<string>();
  for (const file of walk(join(ROOT, "worker"))) {
    const rel = relative(ROOT, file);
    for (const sql of sqlLiterals(readFileSync(file, "utf8"))) {
      if (/\borg_id\b/i.test(sql)) continue;
      if (!tablesIn(sql).some((t) => tables.has(t))) continue;
      found.add(`${rel}: ${normalize(sql)}`);
    }
  }
  return [...found].sort();
}

describe("org_id i SQL", () => {
  it("fant tabellene med org_id", () => {
    const t = orgTables();
    for (const name of ["documents", "buildings", "tasks", "components", "agents", "messages"]) expect(t.has(name)).toBe(true);
  });

  it("ingen nye spørringer uten org_id", () => {
    const now = findUnscoped();
    if (process.env.UPDATE_BASELINE) {
      writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    const baseline = new Set<string>(JSON.parse(readFileSync(BASELINE, "utf8")) as string[]);
    const added = now.filter((k) => !baseline.has(k));
    const gone = [...baseline].filter((k) => !now.includes(k));
    expect(
      added,
      "Nye spørringer mot tabeller med org_id, uten org_id. Legg til org_id, eller sjekk at spørringen er trygg og oppdater baselinen (UPDATE_BASELINE=1 npm test).",
    ).toEqual([]);
    expect(gone, "Spørringer i baselinen finnes ikke lenger. Oppdater baselinen (UPDATE_BASELINE=1 npm test).").toEqual([]);
  });
});
