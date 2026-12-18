import { beforeAll, describe, expect, it } from "vitest";
import { toolsFor, type AgentRow, type ToolContext } from "../../worker/agent/tools";
import { modelTarget, type ModelContext } from "../../shared/ifc";
import { resolveFocus } from "../../shared/workspace";
import { connectModel, roomTone, workView, type ElementInfo } from "../../src/features/ifc/model";
import { call, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

let owner: TestUser;
let org: string;
let building: string;
let doc: string;
let data: ModelContext;
const element: ElementInfo = {
  express_id: 128,
  ifc_type: "IfcSpace",
  storey: "Kjeller (U1)",
  storeyId: 16,
  name: "U-010",
  guid: "space-128",
  hasShape: true,
};
const storeys = [{ id: 16, name: "Kjeller (U1)", guid: "floor-16", elevation: -3.2 }];
const db = testEnv.DB;
const path = (p: string) => `/api/orgs/${org}/ifc/${p}`;

beforeAll(async () => {
  owner = await createUser();
  org = await createOrgFor(owner, { demo: true });
  building = (await db.prepare("SELECT building_id FROM rooms WHERE org_id = ? AND number = 'U-010'").bind(org).first<string>("building_id"))!;
  doc = "doc_testbim";
  await db
    .prepare(
      `INSERT INTO documents (id, org_id, building_id, kind, title, filename, mime, size, r2_key, created_at, updated_at)
    VALUES (?, ?, ?, 'ifc', 'Modell', 'modell.ifc', 'application/x-step', 1, 'test/model', 1, 1)`,
    )
    .bind(doc, org, building)
    .run();
  const res = await call(owner, path("import"), { method: "POST", body: { document_id: doc, elements: [element], storeys: [], create_locations: false } });
  expect(res.status).toBe(200);
  const context = await call(owner, path(`context/${building}`));
  expect(context.status).toBe(200);
  data = await context.json<ModelContext>();
});

describe("3D-viseren", () => {
  it("henter bare registeret for valgt bygg og viser innhold fra komponenter i rommet", () => {
    expect(data.rooms.some((r) => r.number === "L-002")).toBe(false);
    expect(data.documents.some((d) => d.id === doc)).toBe(false);
    expect(data.pages.length).toBeGreaterThan(0);
    const model = connectModel([element], storeys, data);
    const room = model.items[0]!;
    expect(room.room?.number).toBe("U-010");
    const work = model.work(room);
    expect(work.components.some((c) => c.tfm === "=360.001")).toBe(true);
    expect(work.tasks.length).toBeGreaterThan(0);
    expect(work.documents.length).toBeGreaterThan(0);
    expect(model.target(work.tasks[0]!).item).toBe(room);
    expect(roomTone(room, work, "2099-01-01")).toBe("overdue");
  });

  it("bytter oppgaver når man velger et annet rom i modellen og gjenoppretter laget etter oppgavedialogen", () => {
    const first = data.rooms.find((r) => r.number === "U-010")!;
    const second = { ...first, id: "room_2", number: "U-011", ifc_guid: "space-129" };
    const rooms = [first, second];
    const tasks = rooms.map((r) => ({ ...data.tasks[0]!, id: "task_" + r.id, room_id: r.id, component_id: null }));
    const model = connectModel([element, { ...element, express_id: 129, guid: second.ifc_guid, name: second.number }], storeys, { ...data, rooms, tasks });
    const focus = (elementId: number) => {
      const item = model.byId.get(elementId)!;
      const view = workView(model.work(item), "tasks", "2026-01-01");
      return { type: "room" as const, id: item.room!.id, bim: { documentId: doc, elementId }, view };
    };
    expect(focus(128).view).toMatchObject({ kind: "tasks", filters: { status: "open" }, rowIds: ["task_" + first.id] });
    const next = focus(129);
    const task = { type: "task" as const, id: "task_room_2" };
    expect(resolveFocus([task, next])).toMatchObject({ ...task, view: { rowIds: [task.id] } });
    expect(resolveFocus([next, { type: "building", id: building }])).toMatchObject({
      type: "room", id: second.id, bim: { documentId: doc, elementId: 129 }, view: { rowIds: [task.id], count: 1 },
    });
  });

  it("bruker radene i aktivt arbeidslag, også når service forfaller i dag", () => {
    const today = "2026-01-01";
    const components = ["2025-12-31", null, today, "2026-01-02"].map((next_service_at, i) => ({ ...data.components[0]!, id: "cmp_" + i, next_service_at }));
    const work = { ...data, components };
    expect(workView(work, "all", today)).toBeUndefined();
    expect(workView(work, "service", today)).toMatchObject({ kind: "components", count: 2, rowIds: ["cmp_0", "cmp_2"] });
    expect(workView(work, "components", today)).toMatchObject({ kind: "components", rowIds: components.map((c) => c.id) });
    expect(workView(work, "documents", today)).toMatchObject({ kind: "documents", rowIds: data.documents.map((d) => d.id) });
    expect(workView(work, "pages", today)).toMatchObject({ kind: "artifacts", rowIds: data.pages.map((page) => page.id) });
  });

  it("gjetter ikke på doble romnumre, like TFM-koder eller en annen GUID", () => {
    const room = data.rooms.find((r) => r.number === "U-010")!;
    const other = { ...room, id: "second" };
    const match = (rooms: ModelContext["rooms"]) => connectModel([element], storeys, { ...data, rooms }).items[0]?.room;
    expect(match([room, other])).toBeUndefined();
    expect(match([{ ...room, ifc_guid: "different" }])).toBeUndefined();
    expect(match([room, { ...other, ifc_guid: element.guid }])?.id).toBe(other.id);
    const unit = { ...element, ifc_type: "IfcUnitaryEquipment", props: { Tag: "=360.001" } };
    expect(connectModel([unit], storeys, data).items[0]?.component?.tfm).toBe("=360.001");
    expect(connectModel([unit, { ...unit, express_id: 345 }], storeys, data).items[0]?.component).toBeUndefined();
  });

  it("finner riktig modell fra registeret og avgrenser agentsøk til én fil", async () => {
    const locate = await call(owner, path(`locate?building_id=${building}&guid=space-128`));
    expect(await locate.json()).toMatchObject({ document_id: doc, express_id: 128 });
    const agent = await db.prepare("SELECT * FROM agents WHERE org_id = ? LIMIT 1").bind(org).first<AgentRow>();
    const ctx: ToolContext = { orgId: org, env: testEnv, user: { ...owner, name: null }, agent: agent!, conversationId: "test", scope: { property_id: null, building_id: null } };
    const { defs } = toolsFor(["ifc", "portfolio"]);
    const query = defs.get("query_ifc_elements")!;
    expect(JSON.parse((await query.run(ctx, { document_id: doc, express_id: 128 })).content)).toHaveLength(1);
    expect(JSON.parse((await query.run(ctx, { document_id: "other", express_id: 128 })).content)).toEqual([]);
    const open = defs.get("open_in_app")!;
    const target = `plank://model/${doc}/128`;
    expect((await open.run(ctx, { target })).navigate).toBe(target);
    expect((await open.run(ctx, { target: target + "0" })).isError).toBe(true);
    expect(modelTarget(target + "/extra")).toBeNull();
  });

  it("avviser bygg utenfor brukerens tilgang", async () => {
    const member = await createUser();
    await db.prepare("INSERT INTO memberships (user_id, org_id, role, scope, created_at) VALUES (?, ?, 'member', 'limited', 1)").bind(member.id, org).run();
    expect((await call(member, path(`context/${building}`))).status).toBe(404);
    expect((await call(member, path(`locate?building_id=${building}&guid=space-128`))).status).toBe(404);
    expect(await (await call(member, path(`elements?document_id=${doc}`))).json()).toEqual([]);
    const other = await createOrgFor(member);
    expect((await call(member, `/api/orgs/${other}/ifc/context/${building}`)).status).toBe(404);
  });
});
