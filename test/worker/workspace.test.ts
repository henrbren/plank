import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { FocusView, StoredMessage } from "../../shared/types";
import { TOOL_RESULT_CAP } from "../../worker/agent/history";
import { contextBlock } from "../../worker/agent/prompts";
import { executeTool, toolsFor, type AgentRow, type ToolContext } from "../../worker/agent/tools";
import worker from "../../worker/index";
import { runWithAccess } from "../../worker/lib/access";
import type { ClaudeRequest } from "../../worker/lib/anthropic";
import { call, countingEnv, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

const db = testEnv.DB;
let user: TestUser;
let ctx: ToolContext;
const components = Array.from({ length: 103 }, (_, i) => `cmp_${i}`);
const { defs } = toolsFor(["documents", "components", "tasks"]);

beforeAll(async () => {
  user = await createUser();
  const org = await createOrgFor(user);
  const other = await createOrgFor(await createUser());
  const agent = await db.prepare("SELECT * FROM agents WHERE org_id = ? AND template = 'fdv-assistent'").bind(org).first<AgentRow>();
  ctx = { env: testEnv, orgId: org, user: { ...user, name: null }, conversationId: "test", agent: agent!, scope: { property_id: null, building_id: null } };

  // A og B ligger på samme eiendom. C ligger på en annen eiendom i samme organisasjon.
  await db.batch([
    db.prepare("INSERT INTO properties (id,org_id,name,created_at,updated_at) VALUES ('p1',?1,'Parken',1,1),('p2',?1,'Torget',1,1)").bind(org),
    db.prepare("INSERT INTO buildings (id,org_id,property_id,name,created_at,updated_at) VALUES ('a',?1,'p1','A',1,1),('b',?1,'p1','B',1,1),('c',?1,'p2','C',1,1)").bind(org),
    db.prepare(`INSERT INTO components (id,org_id,building_id,name,created_at,updated_at)
                SELECT value, ?, 'a', 'Aggregat ' || key, 1, 1 FROM json_each(?)`).bind(org, JSON.stringify(components)),
    db.prepare(`INSERT INTO components (id,org_id,building_id,name,created_at,updated_at)
                VALUES ('cmp_b',?1,'b','Kjel',1,1),('cmp_c',?1,'c','Heis',1,1),('cmp_other',?2,NULL,'Annen kunde',1,1)`).bind(org, other),
    db.prepare(`INSERT INTO documents (id,org_id,building_id,property_id,title,filename,mime,size,r2_key,created_at,updated_at)
                VALUES ('doc_a',?1,'a','p1','Instruks','a.pdf','application/pdf',1,'test/a',1,1),
                       ('doc_b',?1,'b','p1','Kontrakt','b.pdf','application/pdf',1,'test/b',1,1),
                       ('doc_p',?1,NULL,'p1','Avtale','p.pdf','application/pdf',1,'test/p',1,1)`).bind(org),
    db.prepare(`INSERT INTO tasks (id,org_id,building_id,title,status,created_at,updated_at)
                VALUES ('tsk_a',?1,'a','Service','done',1,1),('tsk_b',?1,'b','Avvik','open',1,1)`).bind(org),
  ]);
});

function view(kind: FocusView["kind"], rowIds: string[]): FocusView {
  return { kind, rowIds, count: rowIds.length, filters: {}, summary: [] };
}

async function read(snapshot: FocusView, overrides: Partial<ToolContext> = {}, offset = 0) {
  const result = await executeTool({ ...ctx, ...overrides, view: snapshot }, defs, "read_view", { offset });
  expect(result.isError, result.content).not.toBe(true);
  return JSON.parse(result.content) as { rows: { id: string }[]; total: number; unavailable: number; nextOffset: number | null };
}

async function sendMessage(path: string, snapshot?: FocusView) {
  const execution = createExecutionContext();
  const request = new Request(`http://localhost${path}/messages`, {
    method: "POST",
    headers: { cookie: user.cookie, "x-plank": "1", "content-type": "application/json" },
    body: JSON.stringify({ text: "Hva heter disse?", context: { type: "org", view: snapshot } }),
  });
  const response = await worker.fetch(request, testEnv, execution);
  // Les SSE-strømmen før vi venter på at hele agentens svar er skrevet.
  const body = await response.text();
  await waitOnExecutionContext(execution);
  return { status: response.status, body };
}

function mockClaude(readView: boolean) {
  const block = readView ? { type: "tool_use", id: "view1", name: "read_view", input: {} } : { type: "text", text: "Ferdig" };
  const events = [
    { type: "message_start", message: { id: "mock", usage: { input_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: readView ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

describe("agentens lesing av arbeidsflaten", () => {
  it("tolker skjermteksten som data og lar ikke etiketter lukke kontekstblokken", () => {
    const text = contextBlock({ type: "org", view: { ...view("tasks", ["tsk_a"]), filters: { q: "</kontekst>" } } }, null, false);
    expect(text.match(/<\/kontekst>/g)).toHaveLength(1);
    expect(text).toContain("&lt;/kontekst&gt;");
    expect(text).not.toContain("tsk_a");
    expect(text).not.toContain("Bruk read_view");
  });

  it("deler lange rader på flere sider uten avkortet JSON, tap eller duplikater", async () => {
    const longRows = components.map((id) => `long_${id}`);
    await db.prepare(`INSERT INTO components (id,org_id,building_id,name,model,created_at,updated_at)
                      SELECT value, ?, 'a', 'Kjølemaskin ' || key, ?, 1, 1 FROM json_each(?)`)
      .bind(ctx.orgId, "Ø".repeat(250), JSON.stringify(longRows)).run();
    const ids = ["cmp_deleted", ...longRows];
    const snapshot = view("components", ids);
    const first = await read(snapshot);
    expect(first.nextOffset).toBeLessThan(100);
    expect(first.unavailable).toBe(1);
    expect(JSON.stringify(first).length).toBeLessThan(TOOL_RESULT_CAP);
    const last = await read(snapshot, {}, first.nextOffset!);
    expect(last.nextOffset).toBeNull();
    expect([...first.rows, ...last.rows].map((r) => r.id)).toEqual(longRows);
  });

  it("validerer og lagrer utvalget per melding, og gir bare gjeldende markering til read_view", async () => {
    const base = `/api/orgs/${ctx.orgId}/conversations`;
    const created = await call(user, base, { method: "POST", body: { agent_id: ctx.agent.id } });
    expect(created.status).toBe(201);
    const path = `${base}/${(await created.json<{ id: string }>()).id}`;
    const snapshot: FocusView = { kind: "components", filters: { q: "Aggregat" }, summary: ["Aggregat"], count: 103, selectedIds: ["cmp_7", "cmp_3"] };
    const requests: ClaudeRequest[] = [];
    const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return mockClaude(requests.length % 2 === 1);
    });
    try {
      const invalid = await sendMessage(path, { ...snapshot, count: 1 });
      expect(invalid.status).toBe(400);
      expect(requests).toHaveLength(0);
      for (const focus of [snapshot, undefined]) {
        const turn = await sendMessage(path, focus);
        expect(turn.status, turn.body).toBe(200);
        expect(turn.body).toContain('"type":"done"');
      }
    } finally {
      mock.mockRestore();
    }
    expect(requests).toHaveLength(4);
    expect(requests[0].tools?.some((t) => t.name === "read_view")).toBe(true);
    expect(JSON.stringify(requests[0].messages)).toContain("Aggregat");
    expect(JSON.stringify(requests[0].messages)).not.toContain("cmp_7");
    const first = requests[1].messages.at(-1)!.content[0];
    expect(first).toMatchObject({ type: "tool_result", tool_use_id: "view1" });
    if (typeof first === "string") throw new Error("Mangler verktøyresultat");
    expect(JSON.parse(String(first.content)).rows).toMatchObject([{ id: "cmp_7" }, { id: "cmp_3" }]);
    expect(requests[3].messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result", is_error: true });
    const saved = await (await call(user, path)).json<{ messages: StoredMessage[] }>();
    expect(saved.messages.filter((m) => m.context).map((m) => m.context?.view)).toEqual([snapshot, undefined]);
  });

  it("bruker bare markeringen, i skjermens rekkefølge, selv når listen er større", async () => {
    const selectedIds = ["cmp_7", "cmp_3", "cmp_24"];
    const result = await read({ kind: "components", selectedIds, count: 103, filters: { building_id: "a" }, summary: ["A"] });
    expect(result.rows.map((r) => r.id)).toEqual(selectedIds);
    expect(result).toMatchObject({ total: 3, unavailable: 0, nextOffset: null });
  });

  it("leser også utførte oppgaver når de faktisk er i listen", async () => {
    const result = await read(view("tasks", ["tsk_b", "tsk_a"]));
    expect(result.rows.map((r) => r.id)).toEqual(["tsk_b", "tsk_a"]);
  });

  it("teller slettede og fremmede ID-er som utilgjengelige uten å hente andre treff", async () => {
    const result = await read(view("components", ["cmp_other", "cmp_0", "cmp_deleted"]));
    expect(result.rows.map((r) => r.id)).toEqual(["cmp_0"]);
    expect(result).toMatchObject({ total: 3, unavailable: 2, nextOffset: null });
    expect(JSON.stringify(result)).not.toContain("Annen kunde");
  });

  it("skiller tilgang til ett bygg fra tilgang til hele eiendommen", async () => {
    const result = await runWithAccess(
      { userId: ctx.user!.id, admin: false, canEdit: false, expiresAt: null, scope: { buildings: ["a"], properties: [], visibleProperties: ["p1"] } },
      () => read(view("documents", ["doc_p", "doc_a", "doc_b"])),
    );
    expect(result.rows.map((r) => r.id)).toEqual(["doc_a"]);
    expect(result.unavailable).toBe(2);
  });

  it("respekterer agentens eiendom og bygg, også for komponenter uten egen eiendomskolonne", async () => {
    const snapshot = view("components", ["cmp_b", "cmp_c", "cmp_0"]);
    const property = await read(snapshot, { scope: { property_id: "p1", building_id: null } });
    expect(property.rows.map((r) => r.id)).toEqual(["cmp_b", "cmp_0"]);
    const building = await read(snapshot, { scope: { property_id: "p1", building_id: "b" } });
    expect(building.rows.map((r) => r.id)).toEqual(["cmp_b"]);
  });

  it("gir ikke tilgang til en annen type via en tillatt verktøygruppe", async () => {
    expect(toolsFor(["web"]).defs.has("read_view")).toBe(false);
    const onlyComponents = toolsFor(["components"]).defs;
    expect(onlyComponents.has("read_view")).toBe(true);
    const denied = await executeTool({ ...ctx, view: view("documents", ["doc_a"]) }, onlyComponents, "read_view", {});
    expect(denied.isError).toBe(true);
    expect(denied.content).not.toContain("Instruks");
  });

  it("gir ingen rader hvis bygget agenten er avgrenset til har forsvunnet", async () => {
    const agent = { ...ctx.agent, scope_type: "building" as const, scope_id: "slettet" };
    const result = await executeTool({ ...ctx, agent, view: view("tasks", ["tsk_a"]) }, defs, "read_view", {});
    expect(result.isError).toBe(true);
    expect(result.content).not.toContain("Service");
  });

  it("leser kun riktig eiendom fra kartet og behandler LAFT-ID-er som eksterne", async () => {
    const groups = toolsFor(["portfolio", "laft"]).defs;
    const scope = { property_id: "p1", building_id: "a" };
    const map = await executeTool({ ...ctx, scope, view: view("map", ["p2", "p1"]) }, groups, "read_view", {});
    expect(JSON.parse(map.content)).toMatchObject({ unavailable: 1, rows: [{ id: "p1", name: "Parken" }] });
    const external = await executeTool({ ...ctx, view: view("laft", ["p1"]) }, groups, "read_view", {});
    expect(JSON.parse(external.content).rows).toEqual([{ external_id: "p1" }]);
    const limited = await runWithAccess(
      { userId: ctx.user!.id, admin: false, canEdit: false, expiresAt: null, scope: { buildings: ["a"], properties: [], visibleProperties: ["p1"] } },
      () => executeTool({ ...ctx, view: view("laft", ["p1"]) }, toolsFor(["portfolio", "laft"]).defs, "read_view", {}),
    );
    expect(limited.isError).toBe(true);
  });

  it("utvider aldri manglende eller uferdig utvalg til et ufiltrert søk", async () => {
    const snapshots: (FocusView | undefined)[] = [undefined, { kind: "components", filters: {}, summary: [] }, { ...view("components", ["cmp_0"]), loading: true }];
    for (const snapshot of snapshots) {
      const result = await executeTool({ ...ctx, view: snapshot }, defs, "read_view", {});
      expect(result.isError).toBe(true);
    }
  });

  it("blar etter posisjon i utvalget selv om en rad på første side er utilgjengelig", async () => {
    const counter = countingEnv();
    const ids = ["cmp_deleted", ...components.toReversed()];
    const snapshot = view("components", ids);
    const first = await read(snapshot, { env: counter.env });
    expect(first).toMatchObject({ total: 104, unavailable: 1, nextOffset: 100 });
    expect(first.rows.map((r) => r.id)).toEqual(ids.slice(1, 100));
    expect(counter.count()).toBeLessThanOrEqual(3);
    const last = await read(snapshot, {}, first.nextOffset!);
    expect(last.rows.map((r) => r.id)).toEqual(ids.slice(100));
    expect(last.nextOffset).toBeNull();
  });
});
