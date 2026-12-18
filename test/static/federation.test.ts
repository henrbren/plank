import { describe, expect, it } from "vitest";
import { categoryOf, isRoof, mergeLevels, systemGroup } from "../../src/features/ifc/federation/categories";
import { externalIds } from "../../src/features/ifc/federation/convert";
import { decodeView, encodeView, gunzip, gzip, VIEW_VERSION, type ViewModel } from "../../src/features/ifc/federation/format";

describe("kategorier i samlet BIM-visning", () => {
  it("bruker typeobjektet for generiske IFC2x3-klasser", () => {
    expect(categoryOf({ type: "IFCFLOWSEGMENT", kind: "IFCPIPESEGMENTTYPE" })).toBe("ror");
    expect(categoryOf({ type: "IFCFLOWSEGMENT", kind: "IFCDUCTSEGMENTTYPE" })).toBe("ventilasjon");
    expect(categoryOf({ type: "IFCFLOWTERMINAL", kind: "IFCAIRTERMINALTYPE" })).toBe("ventilasjon");
    expect(categoryOf({ type: "IFCFLOWCONTROLLER", kind: "IFCVALVETYPE" })).toBe("vvs");
    expect(categoryOf({ type: "IFCFLOWTERMINAL", kind: "IFCELECTRICAPPLIANCETYPE" })).toBe("elektro");
    expect(categoryOf({ type: "IFCFLOWSEGMENT" })).toBe("ror");
  });

  it("skiller isolasjon, utsparinger og bygningsdeler", () => {
    expect(categoryOf({ type: "IFCCOVERING", predefined: "INSULATION" })).toBe("isolasjon");
    expect(categoryOf({ type: "IFCCOVERING", predefined: "CEILING" })).toBe("kledning");
    expect(categoryOf({ type: "IFCBUILDINGELEMENTPROXY", object: "ProvisionForVoid", name: "Round Horizontal" })).toBe("utsparinger");
    expect(categoryOf({ type: "IFCBUILDINGELEMENTPROXY", name: "Energimåler" })).toBe("annet");
    expect(categoryOf({ type: "IFCBUILDINGELEMENTPART", host: "IFCCURTAINWALL" })).toBe("vegger");
    expect(categoryOf({ type: "IFCWALLSTANDARDCASE" })).toBe("vegger");
    expect(isRoof({ type: "IFCSLAB", predefined: "ROOF" })).toBe(true);
    expect(isRoof({ type: "IFCSLAB", predefined: "FLOOR" })).toBe(false);
  });

  it("slår sammen nummererte systemer", () => {
    expect(systemGroup("320.001.01 Varme  Tur 60° 94 (2) (2) (1)")).toBe("320.001.01 Varme Tur 60°");
    expect(systemGroup("360.001.05 Avtrekk: 14")).toBe("360.001.05 Avtrekk");
    expect(systemGroup("317.001.01 Spillvann 2")).toBe("317.001.01 Spillvann");
  });

  it("slår sammen etasjer fra arkitekt og VVS etter kote", () => {
    const levels = mergeLevels([
      { key: "a:1", name: "01", elevation: 214.2 },
      { key: "v:1", name: "1. Etasje Hus 1", elevation: 214.2 },
      { key: "v:2", name: "1. Etasje Hus 2", elevation: 214.0 },
      { key: "a:2", name: "02", elevation: 216.97 },
      { key: "v:3", name: "Mellomhus 2", elevation: 216.77 },
      { key: "x:1", name: "Tak", elevation: null },
    ]);
    expect(levels.map((l) => l.keys.length)).toEqual([2, 3, 1]);
    expect(levels[1]!.label).toBe("01 / 1. Etasje");
    expect(levels[0]!.label).toBe("02 / Mellomhus 2");
    expect(levels[2]!.label).toBe("Tak");
  });
});

describe("visningsformatet", () => {
  it("leser IsExternal fra elementer og typer uten å slå opp hver egenskap", () => {
    const step = `
#10=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#11=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#12=IFCPROPERTYSINGLEVALUE('LoadBearing',$,IFCBOOLEAN(.T.),$);
#20=IFCPROPERTYSET('g1',#2,'Pset_WallCommon',$,(#10,#12));
#21=IFCPROPERTYSET('g2',#2,'Pset_WallCommon',$,(#11));
#30=IFCRELDEFINESBYPROPERTIES('g3',#2,$,$,(#100,#101),#20);
#31=IFCRELDEFINESBYPROPERTIES('g4',#2,$,$,(#102),#21);
#40=IFCWINDOWSTYLE('g5',#2,'Vindu',$,$,(#20),$,$,.NOTDEFINED.,.NOTDEFINED.,.F.,.F.);
`;
    const ids = externalIds(new TextEncoder().encode(step));
    expect(ids.has(100) && ids.has(101) && ids.has(40)).toBe(true);
    expect(ids.has(102)).toBe(false);
  });

  it("pakker og pakker ut uten å miste noe", async () => {
    const view: ViewModel = {
      meta: {
        version: VIEW_VERSION,
        schema: "IFC2X3",
        coordination: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -10, -2, 5, 1],
        types: ["IFCWALL"],
        storeys: [{ id: 5, name: "01", guid: "g", elevation: 3.2 }],
        systems: [],
        elements: { id: [7], type: [0], kind: [-1], storey: [0], system: [-1], external: [1], predefined: [null], object: [null], host: [-1], name: ["Vegg"], guid: ["x"], tag: [null] },
        colors: [1, 1, 1, 1],
      },
      buffers: {
        geomVertex: new Uint32Array([0, 3]),
        geomIndex: new Uint32Array([0, 3]),
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        instGeom: new Uint32Array([0]),
        instElement: new Uint32Array([0]),
        instColor: new Uint32Array([0]),
        instMatrix: new Float32Array([1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0]),
      },
    };
    const packed = await gzip(encodeView(view));
    const back = decodeView(await gunzip(new Blob([packed as BlobPart]).stream()));
    expect(back.meta).toEqual(view.meta);
    expect([...back.buffers.positions]).toEqual([...view.buffers.positions]);
    expect([...back.buffers.instMatrix]).toEqual([...view.buffers.instMatrix]);
  });
});
