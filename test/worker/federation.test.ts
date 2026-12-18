import { beforeAll, describe, expect, it } from "vitest";
import type { Federation } from "../../shared/ifc";
import { newId, now } from "../../worker/lib/util";
import { call, createOrgFor, createUser, testEnv, type TestUser } from "./helpers";

let owner: TestUser;
let reader: TestUser;
let outsider: TestUser;
let org: string;
let property: string;
let building: string;
let neighbour: string;
const db = testEnv.DB;
const docs = { arkitekt: "doc_fed_ark", vvs: "doc_fed_vvs", nabo: "doc_fed_nabo" };
const path = (p: string) => `/api/orgs/${org}/ifc/${p}`;

async function addDoc(id: string, propertyId: string, buildingId: string | null, title: string) {
  await db
    .prepare(
      `INSERT INTO documents (id, org_id, property_id, building_id, kind, title, filename, mime, size, r2_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ifc', ?, 'modell.ifc', 'application/x-step', 1000, ?, 1, 1)`,
    )
    .bind(id, org, propertyId, buildingId, title, `orgs/${org}/documents/${id}/modell.ifc`)
    .run();
}

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const putPart = (user: TestUser, doc: string, part: number, upload: string, data: Uint8Array) =>
  call(user, path(`views/${doc}/${part}?upload=${upload}`), { method: "PUT", raw: data, headers: { "content-type": "application/octet-stream" } });

beforeAll(async () => {
  owner = await createUser();
  org = await createOrgFor(owner, { demo: true });
  property = newId("prp");
  building = newId("bld");
  neighbour = newId("bld");
  await db.batch([
    db.prepare(`INSERT INTO properties (id, org_id, name, created_at, updated_at) VALUES (?, ?, 'Allergotskogen', ?, ?)`).bind(property, org, now(), now()),
    db.prepare(`INSERT INTO buildings (id, org_id, property_id, name, created_at, updated_at) VALUES (?, ?, ?, 'Hus 1', ?, ?)`).bind(building, org, property, now(), now()),
    db.prepare(`INSERT INTO buildings (id, org_id, property_id, name, created_at, updated_at) VALUES (?, ?, ?, 'Nabobygg', ?, ?)`).bind(neighbour, org, property, now(), now()),
  ]);
  await addDoc(docs.arkitekt, property, building, "Arkitekt");
  await addDoc(docs.vvs, property, null, "VVS – hele eiendommen");
  await addDoc(docs.nabo, property, neighbour, "Arkitekt nabobygg");
  reader = await createUser();
  await db.prepare(`INSERT INTO memberships (org_id, user_id, role, can_edit, scope, created_at) VALUES (?, ?, 'member', 0, 'all', ?)`).bind(org, reader.id, now()).run();
  outsider = await createUser();
  await createOrgFor(outsider);
});

describe("Samlet BIM-visning", () => {
  it("tar med byggets modeller og eiendommens felles modeller, men ikke nabobyggets", async () => {
    const res = await call(owner, path(`federation?building_id=${building}`));
    expect(res.status).toBe(200);
    const fed = await res.json<Federation>();
    expect(fed.models.map((m) => m.id).sort()).toEqual([docs.arkitekt, docs.vvs].sort());
    expect(fed.property_id).toBe(property);
    // Felles modeller først
    expect(fed.models[0]!.id).toBe(docs.vvs);
  });

  it("tar med alle modellene på eiendommen", async () => {
    const fed = await (await call(owner, path(`federation?property_id=${property}`))).json<Federation>();
    expect(fed.models.map((m) => m.id).sort()).toEqual(Object.values(docs).sort());
    expect(fed.models.find((m) => m.id === docs.nabo)?.building_name).toBe("Nabobygg");
  });

  it("viser ingenting fra en annen organisasjon", async () => {
    expect((await call(outsider, path(`federation?building_id=${building}`))).status).toBe(403);
    const own = await db.prepare(`SELECT org_id FROM memberships WHERE user_id = ?`).bind(outsider.id).first<string>("org_id");
    const res = await call(outsider, `/api/orgs/${own}/ifc/federation?building_id=${building}`);
    expect(res.status).toBe(404);
    expect((await call(outsider, `/api/orgs/${own}/ifc/views/${docs.arkitekt}/0`)).status).toBe(404);
  });

  it("lagrer visningsfilen i deler og leverer den tilbake", async () => {
    expect((await call(owner, path(`views/${docs.vvs}/0`))).status).toBe(404);
    expect((await putPart(owner, docs.vvs, 0, "forsteopplast", bytes(1500, 7))).status).toBe(200);
    // Mangler del 1
    expect((await call(owner, path(`views/${docs.vvs}`), { method: "POST", body: { version: 1, upload: "forsteopplast", parts: 2 } })).status).toBe(400);
    expect((await putPart(owner, docs.vvs, 1, "forsteopplast", bytes(500, 9))).status).toBe(200);
    const commit = await call(owner, path(`views/${docs.vvs}`), { method: "POST", body: { version: 1, upload: "forsteopplast", parts: 2 } });
    expect(commit.status).toBe(200);
    expect(await commit.json()).toMatchObject({ version: 1, parts: 2, bytes: 2000 });

    const fed = await (await call(reader, path(`federation?building_id=${building}`))).json<Federation>();
    expect(fed.models.find((m) => m.id === docs.vvs)?.view).toMatchObject({ version: 1, parts: 2, bytes: 2000 });
    const part = await call(reader, path(`views/${docs.vvs}/1`));
    expect(part.status).toBe(200);
    expect(part.headers.get("cache-control")).toContain("private");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes(500, 9));
    expect((await call(reader, path(`views/${docs.vvs}/2`))).status).toBe(404);
  });

  it("erstatter forrige opplasting og fjerner de gamle delene", async () => {
    expect((await putPart(owner, docs.vvs, 0, "andreopplast", bytes(300, 3))).status).toBe(200);
    expect((await call(owner, path(`views/${docs.vvs}`), { method: "POST", body: { version: 1, upload: "andreopplast", parts: 1 } })).status).toBe(200);
    expect(new Uint8Array(await (await call(owner, path(`views/${docs.vvs}/0`))).arrayBuffer())).toEqual(bytes(300, 3));
    expect(await testEnv.FILES.head(`orgs/${org}/ifc-views/${docs.vvs}/forsteopplast/0`)).toBeNull();
    expect(await testEnv.FILES.head(`orgs/${org}/ifc-views/${docs.vvs}/forsteopplast/1`)).toBeNull();
  });

  it("lar ikke lesere eller ugyldige forespørsler skrive", async () => {
    expect((await putPart(reader, docs.arkitekt, 0, "leserforsok", bytes(10, 1))).status).toBe(403);
    expect((await call(reader, path(`views/${docs.arkitekt}`), { method: "POST", body: { version: 1, upload: "leserforsok", parts: 1 } })).status).toBe(403);
    expect((await putPart(owner, docs.arkitekt, 0, "../../annen", bytes(10, 1))).status).toBe(400);
    expect((await putPart(owner, docs.arkitekt, 99, "gyldigopplast", bytes(10, 1))).status).toBe(400);
    expect((await putPart(owner, "doc_finnes_ikke", 0, "gyldigopplast", bytes(10, 1))).status).toBe(404);
  });

  it("sletter visningsfilene sammen med modellen", async () => {
    const res = await call(owner, `/api/orgs/${org}/documents/${docs.vvs}`, { method: "DELETE" });
    expect(res.status).toBeLessThan(300);
    expect(await db.prepare(`SELECT 1 FROM ifc_views WHERE document_id = ?`).bind(docs.vvs).first()).toBeNull();
    expect(await db.prepare(`SELECT 1 FROM file_purges WHERE prefix = ?`).bind(`orgs/${org}/ifc-views/${docs.vvs}/`).first()).not.toBeNull();
  });
});
