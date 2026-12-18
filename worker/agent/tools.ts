import { modelTarget } from "../../shared/ifc";
import { marked } from "marked";
import type { Env, SessionUser } from "../env";
import type { ClaudeTool, ServerTool } from "../lib/anthropic";
import { currentAccess, locate, scopeSql, sees, type Access } from "../lib/access";
import { activityStatement } from "../lib/activity";
import { all, first } from "../lib/db";
import { emailConfigured, emailLayout, sendEmail } from "../lib/email";
import { escapeHtml, parseJson, truncate } from "../lib/util";
import { DOCUMENT_KINDS, TAG_COLORS, type DocumentPoint, type EntityLink, type FocusView, type ToolGroup } from "../../shared/types";
import { readView, VIEW_GROUP } from "./workspace";
import { componentSchema, createComponent, getComponent, listComponents, updateComponent } from "../services/components";
import { documentPatchSchema, listDocuments, locateInDocument, readDocumentForAgent, searchDocuments, updateDocument } from "../services/documents";
import { createTag, getTag, linkDocuments, listTags, tagsByName, updateTag } from "../services/documentTags";
import {
  buildingSchema,
  createBuilding,
  createFloor,
  createPart,
  createParts,
  createProperty,
  createRoom,
  deletePlace,
  floorSchema,
  getBuilding,
  getFloor,
  getPart,
  getProperty,
  getRoom,
  getTree,
  moveBuilding,
  partListItemSchema,
  partPatchSchema,
  partSchema,
  propertySchema,
  roomSchema,
  updateBuilding,
  updateFloor,
  updatePart,
  updateProperty,
  updateRoom,
  type PortfolioKind,
} from "../services/portfolio";
import { createTask, listTasks, taskPatchSchema, taskSchema, updateTask } from "../services/tasks";
import { actOnCase, createDeskItem, deskCase, deskHome, deskCreateSchema, deskPatchSchema, removeDesk, saveDesk } from "../services/desk";
import { createArtifact, getArtifactHtml, listArtifacts, saveArtifactVersion, setArtifactPlace, setSidebar } from "../services/artifacts";
import { createPdfReport } from "../services/reports";
import { queryIfcElements } from "../routes/ifc";
import { boligmappaTree, continueBoligmappaImport, continueBoligmappaSync, importSelection, listBmDocuments, syncChunk } from "../lib/boligmappa";
import {
  commentWorkOrder,
  createWorkOrder,
  describeSchema,
  getBuildingStructure,
  getWorkOrder,
  importBuildings,
  importDocuments,
  laftStatus,
  listBuildings,
  listDocuments as listLaftDocuments,
  listWorkOrders,
  rawQuery,
  resolveLaftBuildingId,
  searchLaft,
  updateWorkOrder,
  workOrderCalendar,
  workOrderDashboard,
} from "../services/laft";
import { SIDEBAR_ICONS } from "../../shared/types";
import { isOrgModule, ORG_MODULE_LABEL, parseOrgModules } from "../../shared/modules";
import { productOfApp } from "../lib/brand";
import { hasPaidAccess } from "../lib/billing";
import { logFunnel } from "../services/funnel";
import { captureForAgent, listHelpForAgent, readHelpForAgent, saveHelpArticle } from "../services/help";

export interface AgentRow {
  id: string;
  org_id: string;
  name: string;
  instructions: string;
  model: string;
  effort: string;
  tools: string;
  scope_type: "org" | "property" | "building";
  scope_id: string | null;
  notify_emails: string;
  schedule_prompt: string | null;
  template?: string | null;
}

export interface ToolContext {
  view?: FocusView;
  env: Env;
  orgId: string;
  agent: AgentRow;
  conversationId: string;
  user: SessionUser | null;
  scope: { property_id: string | null; building_id: string | null };
}

export interface ToolOutcome {
  /** Det modellen får tilbake */
  content: string;
  /** Kort tekst for brukergrensesnittet */
  summary: string;
  link?: EntityLink;
  /** plank://-lenke som brukerens panel åpner */
  navigate?: string;
  /** Stedet i dokumentet som dokumentvisningen blar til */
  point?: DocumentPoint;
  isError?: boolean;
}

interface ToolDef {
  group: ToolGroup;
  tool: ClaudeTool;
  label: (input: any) => string;
  run: (ctx: ToolContext, input: any) => Promise<ToolOutcome>;
}

const str = { type: "string" } as const;
const int = { type: "integer" } as const;
const idProp = (what: string) => ({ type: "string", description: `ID for ${what}` });

const PLACE_WORD: Record<string, string> = { property: "eiendom", building: "bygg", part: "seksjon", floor: "etasje", room: "rom" };
const PLACE_TABLE: Record<PortfolioKind, string> = { property: "properties", building: "buildings", part: "building_parts", floor: "floors", room: "rooms" };
const ENTITY_TABLE: Record<EntityLink["type"], string> = { ...PLACE_TABLE, document: "documents", task: "tasks", component: "components", artifact: "artifacts" };
const ENTITY_NAME: Record<EntityLink["type"], string> = { property: "name", building: "name", part: "name", floor: "name", room: "name", document: "title", task: "title", component: "name", artifact: "title" };
/** Faste skjermer open_in_app kan åpne. Må finnes i APP_PAGES i src/lib/format.ts. */
const APP_SCREENS = new Set(["oversikt", "tasks", "documents", "components", "kart", "artifacts", "agents", "hjelp", "settings", "tilganger", "abonnement", "boligmappa", "laft", "utleie", "pult", "drift"]);

const json = (v: unknown) => JSON.stringify(v, null, 0);
/** Hele treet til en stor kunde er flere hundre kB per kall. */
const PORTFOLIO_LIMIT = 100;

function inDays(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function logAgent(ctx: ToolContext, action: string, entityType: string, entityId: string, summary: string) {
  try {
    await activityStatement(ctx.env, {
      orgId: ctx.orgId,
      actor: { type: "agent", id: ctx.agent.id, name: ctx.agent.name },
      action,
      entityType,
      entityId,
      summary,
    }).run();
  } catch (err) {
    console.error(err);
  }
}

// ─── Verktøydefinisjoner ─────────────────────────────────────────────────────

const TOOLS: ToolDef[] = [
  // ── Dokumenter ──
  {
    group: "documents",
    label: (i) => `Søker i dokumenter etter «${truncate(String(i.query ?? ""), 60)}»`,
    tool: {
      name: "search_documents",
      description:
        "Søk i opplastede dokumenter (FDV-dokumentasjon, produktdatablad, rapporter, avtaler m.m.). Kombinerer ordsøk og semantisk søk, så både presise ord (produktnavn, NS-nummer) og beskrivelser av et problem («fukt i kjelleren») fungerer. Returnerer treff med utdrag. Les deretter relevante dokumenter med read_document.",
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Søkeord, f.eks. «filterbytte ventilasjon»" },
          building_id: idProp("bygg som søket skal avgrenses til"),
          property_id: idProp("eiendom som søket skal avgrenses til"),
          kind: { type: "string", enum: Object.keys(DOCUMENT_KINDS) },
          tag_id: idProp("mappen søket skal avgrenses til (fra list_document_tags)"),
          limit: { ...int, description: "Maks antall dokumenter (standard 10)" },
        },
        required: ["query"],
      },
    },
    run: async (ctx, i) => {
      const hits = await searchDocuments(ctx.env, ctx.orgId, String(i.query ?? ""), {
        building_id: i.building_id ?? (i.property_id ? null : ctx.scope.building_id),
        property_id: i.property_id ?? (i.building_id ? null : ctx.scope.property_id),
        kind: i.kind,
        tag_id: i.tag_id,
        limit: i.limit ?? 10,
      });
      return {
        content: hits.length ? json(hits) : "Ingen treff. Prøv andre eller færre søkeord, eller list dokumenter med list_documents.",
        summary: `${hits.length} treff`,
      };
    },
  },
  {
    group: "documents",
    label: () => "Leser dokument",
    tool: {
      name: "read_document",
      description: "Leser uttrukket tekst (markdown) fra et dokument. Hvis teksten ikke er klar, leses filen ferdig først. Lange dokumenter leses i deler – bruk next_offset for å fortsette.",
      input_schema: {
        type: "object",
        properties: { document_id: idProp("dokumentet"), offset: { ...int, description: "Tegnposisjon å starte fra (standard 0)" } },
        required: ["document_id"],
      },
    },
    run: async (ctx, i) => {
      const r = await readDocumentForAgent(ctx.env, ctx.orgId, String(i.document_id), Number(i.offset ?? 0), 15000);
      const d = r.document;
      const header = {
        id: d.id,
        title: d.title,
        filename: d.filename,
        kind: d.kind,
        ns3451: d.ns3451,
        status: d.status,
        building: d.building_name,
        component_id: d.component_id,
        supplier: d.extracted?.supplier ?? null,
        manufacturer: d.extracted?.manufacturer ?? null,
        summary: d.summary,
        total_chars: r.total_chars,
        offset: r.offset,
        next_offset: r.next_offset,
      };
      const body = r.text || (d.status === "processing" ? "(Dokumentet behandles fortsatt – prøv igjen om litt.)" : "(Ingen tekst kunne hentes ut fra denne filen.)");
      return {
        content: `${json(header)}\n\n<dokumentinnhold>\n${body}\n</dokumentinnhold>`,
        summary: d.title,
        link: { type: "document", id: d.id, label: d.title },
      };
    },
  },
  {
    group: "documents",
    label: (i) => (i.page ? `Viser side ${i.page} i dokumentet` : "Viser stedet i dokumentet"),
    tool: {
      name: "show_in_document",
      description:
        "Flytter brukerens blikk til et sted i dokumentet de har åpent: visningen blar til riktig side og markerer utdraget. Bruk det når svaret ditt bygger på et bestemt avsnitt, en tabell eller en verdi, gjerne flere ganger i samme svar. Utdraget må være ordrett fra read_document (5–25 ord, uten markdown-tegn). Kall det før du forklarer stedet, så ser brukeren det mens de leser.",
      input_schema: {
        type: "object",
        properties: {
          document_id: idProp("dokumentet"),
          quote: { type: "string", description: "Ordrett utdrag fra dokumentteksten" },
          note: { type: "string", description: "Kort merknad som vises ved markeringen, f.eks. «Intervallet for filterbytte»" },
        },
        required: ["document_id", "quote"],
      },
    },
    run: async (ctx, i) => {
      const id = String(i.document_id ?? "");
      const quote = truncate(String(i.quote ?? "").trim(), 400);
      if (!quote) return { content: "Feil: quote mangler.", summary: "Mangler utdrag", isError: true };
      const hit = await locateInDocument(ctx.env, ctx.orgId, id, quote);
      if (!hit.found) {
        return {
          content: "Feil: Fant ikke utdraget i dokumentteksten. Kopier 5–15 ord ordrett fra read_document og prøv igjen.",
          summary: "Fant ikke utdraget",
          isError: true,
        };
      }
      const note = i.note ? truncate(String(i.note), 160) : null;
      return {
        content: json({ ok: true, page: hit.page, shown: hit.excerpt }),
        summary: hit.page ? `Side ${hit.page}` : "Markert",
        point: { document_id: id, quote: hit.excerpt ?? quote, page: hit.page, note },
      };
    },
  },
  {
    group: "documents",
    label: () => "Lister dokumenter",
    tool: {
      name: "list_documents",
      description:
        "Lister dokumenter med metadata (tittel, type, NS 3451, plassering, mapper, sammendrag). Kan filtreres på plassering, komponent, type og mappe. ai_read=false betyr at AI ikke har lest dokumentet ennå.",
      input_schema: {
        type: "object",
        properties: {
          building_id: idProp("bygget"),
          property_id: idProp("eiendommen"),
          part_id: idProp("seksjonen eller enheten"),
          floor_id: idProp("etasjen"),
          room_id: idProp("rommet"),
          component_id: idProp("komponenten"),
          kind: { type: "string", enum: Object.keys(DOCUMENT_KINDS) },
          tag_id: idProp("mappen (fra list_document_tags)"),
        },
      },
    },
    run: async (ctx, i) => {
      const hasFilter = i.building_id || i.property_id || i.part_id || i.floor_id || i.room_id || i.component_id || i.tag_id;
      const tagNames = new Map((await listTags(ctx.env, ctx.orgId)).map((t) => [t.id, t.name]));
      const docs = await listDocuments(ctx.env, ctx.orgId, {
        building_id: i.building_id ?? (hasFilter ? null : ctx.scope.building_id),
        property_id: i.property_id ?? (hasFilter ? null : ctx.scope.property_id),
        part_id: i.part_id,
        floor_id: i.floor_id,
        room_id: i.room_id,
        component_id: i.component_id,
        kind: i.kind,
        tag_id: i.tag_id,
        limit: 200,
      });
      const rows = docs.map((d) => ({
        id: d.id,
        title: d.title,
        kind: d.kind,
        ns3451: d.ns3451,
        status: d.status,
        building: d.building_name,
        building_id: d.building_id,
        part_id: d.part_id,
        component_id: d.component_id,
        component: d.extracted?.component ?? null,
        supplier: d.extracted?.supplier ?? null,
        summary: d.summary ? truncate(d.summary, 200) : null,
        folders: (d.tag_ids ?? []).map((id) => tagNames.get(id)).filter(Boolean),
        ai_read: d.ai === "done",
        uploaded: new Date(d.created_at).toISOString().slice(0, 10),
      }));
      return { content: json(rows), summary: `${rows.length} dokumenter` };
    },
  },
  {
    group: "documents_write",
    label: () => "Oppdaterer dokument",
    tool: {
      name: "update_document",
      description:
        "Endrer metadata for et dokument: tittel, type, NS 3451-kode, sammendrag, plassering (bygg/seksjon/etasje/rom) og tilknyttet komponent. Et dokument med part_id havner i seksjonsmappen og vises bare der, ikke for de andre seksjonene.",
      input_schema: {
        type: "object",
        properties: {
          document_id: idProp("dokumentet"),
          title: str,
          kind: { type: "string", enum: Object.keys(DOCUMENT_KINDS) },
          ns3451: { type: "string", description: "NS 3451-kode, f.eks. 36 eller 360" },
          summary: str,
          building_id: idProp("bygget"),
          part_id: idProp("seksjonen eller enheten"),
          floor_id: idProp("etasjen"),
          room_id: idProp("rommet"),
          component_id: idProp("komponenten"),
        },
        required: ["document_id"],
      },
    },
    run: async (ctx, i) => {
      const { document_id, ...patch } = i;
      const parsed = documentPatchSchema.parse(patch);
      const d = await updateDocument(ctx.env, ctx.orgId, String(document_id), parsed);
      await logAgent(ctx, "document.updated", "document", d.id, `Oppdaterte ${d.title}`);
      return { content: json({ ok: true, id: d.id, title: d.title, kind: d.kind, ns3451: d.ns3451 }), summary: d.title, link: { type: "document", id: d.id, label: d.title } };
    },
  },

  {
    group: "documents",
    label: () => "Henter dokumentmappene",
    tool: {
      name: "list_document_tags",
      description:
        "Lister mappene dokumentene er sortert i (etiketter – et dokument kan ligge i flere). Med id, navn, beskrivelse av hva som hører hjemme der og antall dokumenter. Bruk tag_id i list_documents og search_documents for å se innholdet.",
      input_schema: { type: "object", properties: {} },
    },
    run: async (ctx) => {
      const tags = await listTags(ctx.env, ctx.orgId);
      const rows = tags.map((t) => ({ id: t.id, name: t.name, description: t.description, documents: t.document_count, ai_sorts: t.auto }));
      return { content: rows.length ? json(rows) : "Ingen mapper ennå. Lag en med save_document_tag.", summary: `${rows.length} mapper` };
    },
  },
  {
    group: "documents_write",
    label: (i) => (i.tag_id ? "Endrer en mappe" : `Lager mappen «${truncate(String(i.name ?? ""), 40)}»`),
    tool: {
      name: "save_document_tag",
      description:
        "Oppretter eller endrer en dokumentmappe. Beskrivelsen sier hva som hører hjemme i mappen – med ai_sorts=true legger AI nye dokumenter som passer der automatisk. Uten tag_id opprettes en ny mappe.",
      input_schema: {
        type: "object",
        properties: {
          tag_id: idProp("mappen som skal endres (utelat for ny)"),
          name: { type: "string", description: "Kort navn, f.eks. «Brannsikkerhet»" },
          description: { type: "string", description: "Én setning om hva som hører hjemme i mappen" },
          color: { type: "string", enum: Object.keys(TAG_COLORS) },
          ai_sorts: { type: "boolean", description: "AI sorterer nye dokumenter hit (standard true)" },
        },
      },
    },
    run: async (ctx, i) => {
      const actor = { type: "agent" as const, id: ctx.agent.id, name: ctx.agent.name };
      const input = {
        name: typeof i.name === "string" ? i.name.trim().slice(0, 60) : undefined,
        description: typeof i.description === "string" ? i.description.slice(0, 600) : undefined,
        color: typeof i.color === "string" && i.color in TAG_COLORS ? (i.color as keyof typeof TAG_COLORS) : undefined,
        auto: typeof i.ai_sorts === "boolean" ? i.ai_sorts : undefined,
      };
      const tag = i.tag_id
        ? await updateTag(ctx.env, ctx.orgId, String(i.tag_id), input, actor)
        : input.name
          ? await createTag(ctx.env, ctx.orgId, { ...input, name: input.name }, actor)
          : null;
      if (!tag) return { content: "Oppgi name for å lage en ny mappe.", summary: "Mangler navn", isError: true };
      return { content: json({ ok: true, id: tag.id, name: tag.name }), summary: tag.name };
    },
  },
  {
    group: "documents_write",
    label: (i) => (i.remove ? "Tar dokumenter ut av en mappe" : "Legger dokumenter i en mappe"),
    tool: {
      name: "tag_documents",
      description:
        "Legger dokumenter i en mappe, eller tar dem ut med remove=true. Oppgi mappen med tag_id eller tag_name. Med tag_name opprettes mappen hvis den ikke finnes.",
      input_schema: {
        type: "object",
        properties: {
          document_ids: { type: "array", items: { type: "string" }, description: "Dokumentene (maks 500)" },
          tag_id: idProp("mappen"),
          tag_name: { type: "string", description: "Navn på mappen, hvis du ikke har id" },
          remove: { type: "boolean", description: "Ta dokumentene ut av mappen i stedet" },
        },
        required: ["document_ids"],
      },
    },
    run: async (ctx, i) => {
      const actor = { type: "agent" as const, id: ctx.agent.id, name: ctx.agent.name };
      const ids = (Array.isArray(i.document_ids) ? i.document_ids : [i.document_ids]).map(String).filter(Boolean).slice(0, 500);
      if (ids.length === 0) return { content: "Oppgi minst ett dokument.", summary: "Ingen dokumenter", isError: true };
      const tag = i.tag_id
        ? await getTag(ctx.env, ctx.orgId, String(i.tag_id))
        : i.tag_name
          ? (await tagsByName(ctx.env, ctx.orgId, [String(i.tag_name)], !i.remove, actor))[0]
          : undefined;
      if (!tag) return { content: "Oppgi tag_id eller tag_name.", summary: "Mangler mappe", isError: true };
      const res = await linkDocuments(ctx.env, ctx.orgId, tag.id, ids, { remove: Boolean(i.remove), actor });
      return {
        content: json({ ok: true, tag_id: tag.id, tag: tag.name, changed: res.changed }),
        summary: `${i.remove ? "Tok ut" : "La"} ${ids.length} ${i.remove ? "fra" : "i"} «${tag.name}»`,
        link: ids.length === 1 ? { type: "document", id: ids[0]!, label: tag.name } : undefined,
      };
    },
  },

  // ── Portefølje ──
  {
    group: "portfolio",
    label: () => "Henter porteføljen",
    tool: {
      name: "get_portfolio",
      description:
        `Henter porteføljen som tre: eiendommer → bygg → seksjoner/enheter og etasjer (med antall rom). Bruk for å finne ID-er til bygg, seksjoner, etasjer og rom. Store porteføljer kuttes ved ${PORTFOLIO_LIMIT} eiendommer; bruk query for å finne en bestemt eiendom eller et bygg, og get_location for detaljer.`,
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Søk i navn og sted på eiendommer og bygg, f.eks. «Brandengen» eller «Drammen»" },
          include_rooms: { type: "boolean", description: "Ta med alle rom (kan bli langt)" },
        },
      },
    },
    run: async (ctx, i) => {
      const tree = await getTree(ctx.env, ctx.orgId);
      const scoped = ctx.scope.property_id ? tree.filter((p) => p.id === ctx.scope.property_id) : tree;
      const needle = String(i.query ?? "").trim().toLocaleLowerCase("nb");
      const matches = needle
        ? scoped.filter((p) => [p.name, p.city ?? "", ...p.buildings.map((b) => b.name)].some((s) => s.toLocaleLowerCase("nb").includes(needle)))
        : scoped;
      const filtered = matches.slice(0, PORTFOLIO_LIMIT);
      const compact = filtered.map((p) => ({
        property: { id: p.id, name: p.name, city: p.city },
        buildings: p.buildings
          .filter((b) => !ctx.scope.building_id || b.id === ctx.scope.building_id)
          .map((b) => ({
            id: b.id,
            name: b.name,
            floors: b.floors.map((f) => (i.include_rooms ? { id: f.id, name: f.name, level: f.level, rooms: f.rooms } : { id: f.id, name: f.name, level: f.level, room_count: f.rooms.length })),
            ...(b.parts.length ? { parts: b.parts } : {}),
          })),
      }));
      if (matches.length <= PORTFOLIO_LIMIT) return { content: json(compact), summary: `${filtered.length} eiendommer` };
      return {
        content: json({
          total: matches.length,
          shown: filtered.length,
          note: `Viser de første ${filtered.length} av ${matches.length} eiendommer. Bruk query for å finne resten.`,
          portfolio: compact,
        }),
        summary: `${filtered.length} av ${matches.length} eiendommer`,
      };
    },
  },
  {
    group: "portfolio",
    label: (i) => `Henter ${PLACE_WORD[i.type] ?? "plassering"}`,
    tool: {
      name: "get_location",
      description:
        "Henter detaljer om en eiendom, et bygg (med seksjoner, etasjer og nøkkeltall), en seksjon/enhet (med underenheter og rom), en etasje (med rom) eller et rom. Eiendommen kan ha enhetsnummer fra Boligmappa.",
      input_schema: {
        type: "object",
        properties: { type: { type: "string", enum: ["property", "building", "part", "floor", "room"] }, id: str },
        required: ["type", "id"],
      },
    },
    run: async (ctx, i) => {
      const id = String(i.id);
      const map = {
        property: () => getProperty(ctx.env, ctx.orgId, id),
        building: () => getBuilding(ctx.env, ctx.orgId, id),
        part: () => getPart(ctx.env, ctx.orgId, id),
        floor: () => getFloor(ctx.env, ctx.orgId, id),
        room: () => getRoom(ctx.env, ctx.orgId, id),
      } as const;
      const fn = map[i.type as keyof typeof map];
      if (!fn) throw new Error("Ukjent type");
      const data = (await fn()) as { name: string };
      return { content: json(data), summary: data.name, link: { type: i.type, id, label: data.name } };
    },
  },
  {
    group: "portfolio_write",
    label: (i) => `Oppretter ${PLACE_WORD[i.type] ?? ""} «${i.name ?? ""}»`,
    tool: {
      name: "create_location",
      description:
        "Oppretter eiendom, bygg, seksjon/enhet, etasje eller rom. parent_id er eiendom-ID for bygg, bygg-ID for etasje, etasje-ID for rom, og bygg-ID eller overordnet seksjon-ID for seksjon (part). Etasjenivå (level): -1 = kjeller, 0 = 1. etasje, 1 = 2. etasje osv. Seksjoner og enheter er oppganger, fløyer, eierseksjoner, leiligheter, lokaler og lignende. Lag dem bare når brukeren ber om det.",
      input_schema: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["property", "building", "part", "floor", "room"] },
          parent_id: str,
          name: str,
          fields: {
            type: "object",
            description:
              "Ekstra felter. Eiendom: address, postal_code, city, municipality, gnr, bnr, description. Bygg: building_number, building_type, year_built, gross_area, description. Seksjon: kind (Seksjon, Oppgang, Fløy, Leilighet, Lokale, Enhet eller eget ord), number (seksjonsnr. eller bruksenhetsnr., f.eks. H0201), floor_id, usage, area, description. Etasje: level, elevation, gross_area. Rom: number, usage, area, part_id.",
          },
        },
        required: ["type", "name"],
      },
    },
    run: async (ctx, i) => {
      const fields = (i.fields ?? {}) as Record<string, unknown>;
      let created: { id: string; name: string };
      if (i.type === "property") created = await createProperty(ctx.env, ctx.orgId, propertySchema.parse({ ...fields, name: i.name }));
      else if (i.type === "building") created = await createBuilding(ctx.env, ctx.orgId, buildingSchema.parse({ ...fields, name: i.name, property_id: i.parent_id }));
      else if (i.type === "part") {
        const parentId = String(i.parent_id ?? "");
        const parentPart = await first<{ building_id: string }>(ctx.env.DB, `SELECT building_id FROM building_parts WHERE id = ? AND org_id = ?`, parentId, ctx.orgId);
        created = await createPart(
          ctx.env,
          ctx.orgId,
          partSchema.parse({ kind: "Seksjon", ...fields, name: i.name, building_id: parentPart?.building_id ?? parentId, parent_id: parentPart ? parentId : (fields.parent_id ?? null) }),
        );
      }
      else if (i.type === "floor") created = await createFloor(ctx.env, ctx.orgId, floorSchema.parse({ ...fields, name: i.name, building_id: i.parent_id }));
      else if (i.type === "room") created = await createRoom(ctx.env, ctx.orgId, roomSchema.parse({ ...fields, name: i.name, floor_id: i.parent_id }));
      else throw new Error("Ukjent type");
      await logAgent(ctx, `${i.type}.created`, i.type, created.id, `Opprettet ${created.name}`);
      return { content: json({ ok: true, id: created.id }), summary: created.name, link: { type: i.type, id: created.id, label: created.name } };
    },
  },
  {
    group: "portfolio_write",
    label: () => "Oppdaterer plassering",
    tool: {
      name: "update_location",
      description:
        "Endrer felter på en eiendom, et bygg, en seksjon/enhet, en etasje eller et rom (se create_location for feltnavn). Legg et rom i en seksjon med type room og fields.part_id. Flytt en seksjon under en annen med fields.parent_id. Flytt et bygg til en annen eiendom med fields.property_id; dokumenter, oppgaver og sider på bygget følger med.",
      input_schema: {
        type: "object",
        properties: { type: { type: "string", enum: ["property", "building", "part", "floor", "room"] }, id: str, fields: { type: "object" } },
        required: ["type", "id", "fields"],
      },
    },
    run: async (ctx, i) => {
      const id = String(i.id);
      const { property_id: moveTo, ...f } = (i.fields ?? {}) as Record<string, unknown>;
      let target: string | null = null;
      if (i.type === "building" && typeof moveTo === "string" && moveTo) {
        await moveBuilding(ctx.env, ctx.orgId, id, moveTo);
        target = (await first<{ name: string }>(ctx.env.DB, `SELECT name FROM properties WHERE id = ? AND org_id = ?`, moveTo, ctx.orgId))?.name ?? null;
      }
      let r: { id: string; name: string };
      if (i.type === "property") r = await updateProperty(ctx.env, ctx.orgId, id, propertySchema.partial().parse(f));
      else if (i.type === "building") r = await updateBuilding(ctx.env, ctx.orgId, id, buildingSchema.omit({ property_id: true }).partial().parse(f));
      else if (i.type === "part") r = await updatePart(ctx.env, ctx.orgId, id, partPatchSchema.parse(f));
      else if (i.type === "floor") r = await updateFloor(ctx.env, ctx.orgId, id, floorSchema.omit({ building_id: true }).partial().parse(f));
      else if (i.type === "room") r = await updateRoom(ctx.env, ctx.orgId, id, roomSchema.partial().parse(f));
      else throw new Error("Ukjent type");
      const summary = target ? `Flyttet ${r.name} til ${target}` : `Endret ${r.name}`;
      await logAgent(ctx, target ? "building.moved" : `${i.type}.updated`, i.type, id, summary);
      return { content: json({ ok: true }), summary, link: { type: i.type, id, label: r.name } };
    },
  },
  {
    group: "portfolio_write",
    label: (i) => `Sletter ${PLACE_WORD[i.type] ?? "plassering"}`,
    tool: {
      name: "delete_location",
      description:
        "Sletter en eiendom, et bygg, en seksjon/enhet, en etasje eller et rom med alt som ligger under (bygg, etasjer, rom, komponenter og oppgaver der). Kan ikke angres. Bruk bare når brukeren har bedt om å slette akkurat dette. Hent stedet med get_location først, si hva som forsvinner, og sett confirmed=true først når brukeren har bekreftet i samtalen.",
      input_schema: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["property", "building", "part", "floor", "room"] },
          id: str,
          confirmed: { type: "boolean", description: "true når brukeren har bekreftet slettingen" },
        },
        required: ["type", "id", "confirmed"],
      },
    },
    run: async (ctx, i) => {
      const kind = String(i.type) as PortfolioKind;
      const table = PLACE_TABLE[kind];
      if (!table) return { content: "Ukjent type", summary: "Ukjent type", isError: true };
      if (!ctx.user) return { content: "Sletting krever at en bruker ber om det i en samtale.", summary: "Ikke slettet", isError: true };
      if (i.confirmed !== true) return { content: "Ikke slettet. Si hva som forsvinner og be brukeren bekrefte først.", summary: "Venter på bekreftelse", isError: true };
      const id = String(i.id);
      const name = (await first<{ name: string }>(ctx.env.DB, `SELECT name FROM ${table} WHERE id = ? AND org_id = ?`, id, ctx.orgId))?.name ?? PLACE_WORD[kind];
      const keys = await deletePlace(ctx.env, ctx.orgId, kind, id);
      if (keys.length) await Promise.all(keys.map((key) => ctx.env.FILES.delete(key))).catch((err) => console.error("Sletting av bilder feilet", err));
      await logAgent(ctx, `${kind}.deleted`, kind, id, `Slettet ${name}`);
      return { content: json({ ok: true }), summary: `Slettet ${name}` };
    },
  },
  {
    group: "portfolio",
    label: () => "Viser vei",
    tool: {
      name: "open_in_app",
      description:
        "Tar brukeren til en side i Plank, f.eks. bygget dere snakker om, en seksjon, en oppgave eller Dokumenter. target er en plank://-lenke: plank://building/ID (også property, part, floor, room, document, task, component, artifact) eller plank://model/DOKUMENTID med valgfri /EXPRESS_ID for 3D, eller plank://nav/NAVN for faste skjermer (oversikt, tasks, documents, components, kart, artifacts, agents, hjelp, settings, tilganger, boligmappa, laft, utleie, drift). Bruk når brukeren ber om å se, åpne eller gå til noe, eller vil se det du nettopp laget. Ikke flytt brukeren uoppfordret.",
      input_schema: { type: "object", properties: { target: str }, required: ["target"] },
    },
    run: async (ctx, i) => {
      if (!ctx.user) return { content: "Ingen bruker ser på skjermen i denne kjøringen. Lenk i stedet.", summary: "Ingen å vise", isError: true };
      const target = String(i.target ?? "").trim();
      const model = modelTarget(target);
      if (model) {
        const doc = await first<{ title: string; building_id: string | null; property_id: string | null }>(
          ctx.env.DB, "SELECT title, building_id, property_id FROM documents WHERE id = ? AND org_id = ? AND kind = 'ifc'", model.document, ctx.orgId,
        );
        if (!doc || !sees(doc) || (model.element && !await first(ctx.env.DB,
          "SELECT 1 FROM ifc_elements WHERE org_id = ? AND document_id = ? AND express_id = ?", ctx.orgId, model.document, Number(model.element)))) {
          return { content: "Fant ikke modellen eller elementet.", summary: "Fant ikke", isError: true };
        }
        return { content: json({ ok: true }), summary: `Åpnet ${doc.title} i 3D`, navigate: target };
      }
      const screen = /^plank:\/\/(?:nav|page|side)\/([a-z-]+)$/i.exec(target)?.[1]?.toLowerCase();
      if (screen) {
        if (!APP_SCREENS.has(screen)) return { content: `Ukjent skjerm «${screen}». Bruk en av: ${[...APP_SCREENS].join(", ")}.`, summary: "Ukjent skjerm", isError: true };
        return { content: json({ ok: true }), summary: `Åpnet ${screen}`, navigate: `plank://nav/${screen}` };
      }
      const m = /^plank:\/\/(property|building|part|floor|room|document|task|component|artifact)\/([A-Za-z0-9_-]+)$/.exec(target);
      if (!m) return { content: "Ukjent mål. Bruk plank://type/ID eller plank://nav/navn.", summary: "Ukjent mål", isError: true };
      const type = m[1] as EntityLink["type"];
      const id = m[2]!;
      const place = await locate(ctx.env, ctx.orgId, type, id);
      if (!place || !sees(place)) return { content: "Fant ikke dette, eller brukeren har ikke tilgang.", summary: "Fant ikke", isError: true };
      const label = (await first<{ label: string }>(ctx.env.DB, `SELECT ${ENTITY_NAME[type]} AS label FROM ${ENTITY_TABLE[type]} WHERE id = ? AND org_id = ?`, id, ctx.orgId))?.label ?? "";
      return { content: json({ ok: true }), summary: label ? `Åpnet ${label}` : "Åpnet", navigate: `plank://${type}/${id}`, link: { type, id, label: label || type } };
    },
  },
  {
    group: "portfolio_write",
    label: (i) => `Legger inn ${Array.isArray(i.parts) ? i.parts.length : ""} seksjoner`,
    tool: {
      name: "create_parts",
      description:
        "Legger inn mange seksjoner og enheter i ett bygg på én gang, f.eks. fra en seksjonsliste fra utbygger eller forretningsfører. Bruk denne i stedet for create_location når det er flere enn noen få. Nummer som finnes fra før hoppes over, så kallet kan gjentas. parent_number legger enheten under seksjonen med det nummeret (i lista eller fra før). floor_level kobler til etasjen med det nivået (-1 = kjeller, 0 = 1. etasje). Maks 500 per kall.",
      input_schema: {
        type: "object",
        properties: {
          building_id: idProp("bygget"),
          parts: {
            type: "array",
            items: {
              type: "object",
              properties: {
                kind: { type: "string", description: "Seksjon, Oppgang, Fløy, Leilighet, Lokale, Enhet eller eget ord" },
                name: str,
                number: { type: "string", description: "Seksjonsnr. eller bruksenhetsnr., f.eks. 12 eller H0201" },
                parent_number: str,
                floor_level: { type: "number" },
                usage: str,
                area: { type: "number" },
                description: str,
              },
              required: ["kind", "name"],
            },
          },
        },
        required: ["building_id", "parts"],
      },
    },
    run: async (ctx, i) => {
      const items = (Array.isArray(i.parts) ? i.parts : []).map((p: unknown) => partListItemSchema.parse(p));
      const res = await createParts(ctx.env, ctx.orgId, String(i.building_id), items);
      if (res.created) await logAgent(ctx, "part.created", "building", String(i.building_id), `La inn ${res.created} seksjoner og enheter`);
      return { content: json(res), summary: `${res.created} lagt inn${res.skipped.length ? `, ${res.skipped.length} fantes fra før` : ""}`, link: { type: "building", id: String(i.building_id), label: "Bygget" } };
    },
  },

  // ── Komponenter ──
  {
    group: "components",
    label: () => "Søker etter komponenter",
    tool: {
      name: "list_components",
      description:
        "Lister komponenter (tekniske anlegg og utstyr) med NS 3451-kode, TFM, produsent, serviceintervall, siste/neste service og tilstandsgrad.",
      input_schema: {
        type: "object",
        properties: {
          building_id: idProp("bygget"),
          part_id: idProp("seksjonen eller enheten"),
          floor_id: idProp("etasjen"),
          room_id: idProp("rommet"),
          ns3451: { type: "string", description: "Prefiks for NS 3451-kode, f.eks. 36 for luftbehandling" },
          query: { type: "string", description: "Fritekst i navn, produsent, modell, TFM og kategori" },
          service_due_within_days: { ...int, description: "Bare komponenter med neste service innen så mange dager (inkl. forfalte)" },
        },
      },
    },
    run: async (ctx, i) => {
      const hasLoc = i.building_id || i.part_id || i.floor_id || i.room_id;
      const comps = await listComponents(ctx.env, ctx.orgId, {
        building_id: i.building_id ?? (hasLoc ? null : ctx.scope.building_id),
        property_id: hasLoc ? null : ctx.scope.property_id,
        part_id: i.part_id,
        floor_id: i.floor_id,
        room_id: i.room_id,
        ns3451: i.ns3451,
        q: i.query,
        service_due_before: i.service_due_within_days != null ? inDays(Number(i.service_due_within_days)) : null,
        limit: 300,
      });
      const rows = comps.map((c) => ({
        id: c.id,
        name: c.name,
        ns3451: c.ns3451,
        tfm: c.tfm,
        manufacturer: c.manufacturer,
        model: c.model,
        location: [c.building_name, c.floor_name, c.room_name].filter(Boolean).join(" › "),
        service_interval_months: c.service_interval_months,
        last_service_at: c.last_service_at,
        next_service_at: c.next_service_at,
        condition: c.condition,
      }));
      return { content: json(rows), summary: `${rows.length} komponenter` };
    },
  },
  {
    group: "components",
    label: () => "Henter komponent",
    tool: {
      name: "get_component",
      description: "Henter alle detaljer om en komponent, inkludert tilknyttede dokumenter og oppgaver.",
      input_schema: { type: "object", properties: { component_id: idProp("komponenten") }, required: ["component_id"] },
    },
    run: async (ctx, i) => {
      const c = await getComponent(ctx.env, ctx.orgId, String(i.component_id));
      const [docs, tasks] = await Promise.all([
        listDocuments(ctx.env, ctx.orgId, { component_id: c.id }),
        listTasks(ctx.env, ctx.orgId, { component_id: c.id, status: "all", limit: 30 }),
      ]);
      return {
        content: json({
          ...c,
          documents: docs.map((d) => ({ id: d.id, title: d.title, kind: d.kind })),
          tasks: tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, due_date: t.due_date, type: t.type })),
        }),
        summary: c.name,
        link: { type: "component", id: c.id, label: c.name },
      };
    },
  },
  {
    group: "components_write",
    label: (i) => (i.component_id ? "Oppdaterer komponent" : `Registrerer «${i.name ?? "komponent"}»`),
    tool: {
      name: "save_component",
      description:
        "Oppretter en ny komponent (uten component_id) eller oppdaterer en eksisterende (med component_id). Neste service beregnes automatisk fra siste service + intervall. Datoer på formatet ÅÅÅÅ-MM-DD.",
      input_schema: {
        type: "object",
        properties: {
          component_id: idProp("komponenten som skal oppdateres (utelat for ny)"),
          name: str,
          building_id: str,
          part_id: idProp("seksjonen eller enheten (valgfritt)"),
          floor_id: str,
          room_id: str,
          ns3451: str,
          tfm: str,
          category: str,
          manufacturer: str,
          model: str,
          serial_number: str,
          supplier: str,
          installed_at: str,
          warranty_until: str,
          service_interval_months: int,
          last_service_at: str,
          condition: { type: "string", enum: ["TG0", "TG1", "TG2", "TG3", "TGIU"] },
          ifc_guid: str,
          notes: str,
        },
      },
    },
    run: async (ctx, i) => {
      const { component_id, ...rest } = i;
      if (component_id) {
        const c = await updateComponent(ctx.env, ctx.orgId, String(component_id), componentSchema.partial().parse(rest));
        await logAgent(ctx, "component.updated", "component", c.id, `Oppdaterte ${c.name}`);
        return { content: json({ ok: true, id: c.id, next_service_at: c.next_service_at }), summary: c.name, link: { type: "component", id: c.id, label: c.name } };
      }
      const c = await createComponent(ctx.env, ctx.orgId, componentSchema.parse(rest));
      await logAgent(ctx, "component.created", "component", c.id, `Registrerte ${c.name}`);
      return { content: json({ ok: true, id: c.id, next_service_at: c.next_service_at }), summary: c.name, link: { type: "component", id: c.id, label: c.name } };
    },
  },

  // ── Oppgaver ──
  {
    group: "tasks",
    label: () => "Henter oppgaver",
    tool: {
      name: "list_tasks",
      description: "Lister oppgaver (vedlikehold, avvik, kontroller, dokumentasjon). Standard er åpne oppgaver.",
      input_schema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "done", "all"], description: "open = åpne og pågående" },
          type: { type: "string", enum: ["vedlikehold", "avvik", "kontroll", "dokumentasjon", "annet"] },
          building_id: str,
          part_id: idProp("seksjonen eller enheten"),
          component_id: str,
          due_within_days: int,
          query: str,
        },
      },
    },
    run: async (ctx, i) => {
      const tasks = await listTasks(ctx.env, ctx.orgId, {
        status: i.status ?? "open",
        type: i.type,
        building_id: i.building_id ?? (i.part_id ? null : ctx.scope.building_id),
        property_id: i.building_id || i.part_id ? null : ctx.scope.property_id,
        part_id: i.part_id,
        component_id: i.component_id,
        due_before: i.due_within_days != null ? inDays(Number(i.due_within_days)) : null,
        q: i.query,
        limit: 200,
      });
      const rows = tasks.map((t) => ({
        id: t.id,
        title: t.title,
        type: t.type,
        status: t.status,
        priority: t.priority,
        due_date: t.due_date,
        building: t.building_name,
        component: t.component_name,
        component_id: t.component_id,
        description: t.description ? truncate(t.description, 300) : null,
      }));
      return { content: json(rows), summary: `${rows.length} oppgaver` };
    },
  },
  {
    group: "tasks",
    label: (i) => `Oppretter oppgave «${truncate(String(i.title ?? ""), 50)}»`,
    tool: {
      name: "create_task",
      description:
        "Oppretter en oppgave: vedlikehold, avvik, kontroll, dokumentasjon eller annet. Knytt den til komponent og/eller plassering når det er mulig. Plassering hentes fra komponenten hvis ikke oppgitt.",
      input_schema: {
        type: "object",
        properties: {
          title: str,
          description: str,
          type: { type: "string", enum: ["vedlikehold", "avvik", "kontroll", "dokumentasjon", "annet"] },
          priority: { type: "string", enum: ["low", "normal", "high", "critical"] },
          due_date: { type: "string", description: "ÅÅÅÅ-MM-DD" },
          property_id: str,
          building_id: str,
          part_id: idProp("seksjonen eller enheten (valgfritt)"),
          floor_id: str,
          room_id: str,
          component_id: str,
          assignee: str,
        },
        required: ["title", "type"],
      },
    },
    run: async (ctx, i) => {
      const t = await createTask(ctx.env, ctx.orgId, taskSchema.parse(i), { agentId: ctx.agent.id });
      await logAgent(ctx, "task.created", "task", t.id, t.title);
      return { content: json({ ok: true, id: t.id }), summary: t.title, link: { type: "task", id: t.id, label: t.title } };
    },
  },
  {
    group: "tasks",
    label: () => "Oppdaterer oppgave",
    tool: {
      name: "update_task",
      description: "Oppdaterer en oppgave (status, prioritet, frist, tittel, beskrivelse, ansvarlig).",
      input_schema: {
        type: "object",
        properties: {
          task_id: str,
          status: { type: "string", enum: ["open", "in_progress", "done", "cancelled"] },
          priority: { type: "string", enum: ["low", "normal", "high", "critical"] },
          due_date: str,
          title: str,
          description: str,
          assignee: str,
        },
        required: ["task_id"],
      },
    },
    run: async (ctx, i) => {
      const { task_id, ...patch } = i;
      const t = await updateTask(ctx.env, ctx.orgId, String(task_id), taskPatchSchema.parse(patch));
      await logAgent(ctx, "task.updated", "task", t.id, t.title);
      return { content: json({ ok: true, id: t.id, status: t.status }), summary: t.title, link: { type: "task", id: t.id, label: t.title } };
    },
  },

  // ── Artifacts ──
  {
    group: "artifacts",
    label: (i) => `Bygger siden «${truncate(String(i.title ?? ""), 50)}»`,
    tool: {
      name: "create_artifact",
      description: "Oppretter en ny side (artifact): et komplett, selvstendig HTML-dokument som vises i Plank og henter levende data via window.plank.",
      input_schema: {
        type: "object",
        properties: {
          title: str,
          description: { type: "string", description: "Én setning om hva siden viser" },
          html: { type: "string", description: "Komplett HTML-dokument" },
          building_id: idProp("bygget siden hører til (valgfritt)"),
          property_id: idProp("eiendommen siden hører til (valgfritt)"),
          part_id: idProp("seksjonen eller enheten siden hører til (valgfritt)"),
          floor_id: idProp("etasjen siden hører til (valgfritt)"),
          room_id: idProp("rommet siden hører til (valgfritt)"),
          som_fane: { type: "boolean", description: "true hvis siden skal vises som egen fane på stedet den hører til" },
          i_sidemenyen: { type: "boolean", description: "true hvis siden skal ligge i sidemenyen til venstre" },
          sidemeny_ikon: { type: "string", enum: [...SIDEBAR_ICONS], description: "Ikon i sidemenyen" },
        },
        required: ["title", "html"],
      },
    },
    run: async (ctx, i) => {
      const a = await createArtifact(
        ctx.env,
        ctx.orgId,
        {
          title: String(i.title),
          description: i.description ?? null,
          html: String(i.html ?? ""),
          ...(i.room_id || i.floor_id || i.part_id || i.building_id || i.property_id
            ? { building_id: i.building_id, property_id: i.property_id, part_id: i.part_id, floor_id: i.floor_id, room_id: i.room_id }
            : { building_id: ctx.scope.building_id, property_id: ctx.scope.property_id }),
          place_tab: Boolean(i.som_fane),
          conversation_id: ctx.conversationId,
        },
        { agentId: ctx.agent.id },
      );
      if (i.i_sidemenyen) await setSidebar(ctx.env, ctx.orgId, a.id, { show: true, icon: i.sidemeny_ikon ?? null });
      await logAgent(ctx, "artifact.created", "artifact", a.id, a.place_label ? `${a.title} (${a.place_label})` : a.title);
      const org = await first<{ billing_status: string }>(ctx.env.DB, `SELECT billing_status FROM orgs WHERE id = ?`, ctx.orgId);
      if (!hasPaidAccess(org?.billing_status)) await logFunnel(ctx.env, ctx.orgId, "page_created", { userId: ctx.user?.id ?? null, detail: a.title });
      return {
        content: json({ ok: true, artifact_id: a.id, version: 1, sted: a.place_label ?? null, som_fane: Boolean(a.place_tab), i_sidemenyen: Boolean(i.i_sidemenyen) }),
        summary: a.title,
        link: { type: "artifact", id: a.id, label: a.title },
        // Sidebyggeren viser siden med en gang den finnes, mens brukeren ser på
        ...(ctx.user && ctx.agent.template === "sidebygger" ? { navigate: `plank://artifact/${a.id}` } : {}),
      };
    },
  },
  {
    group: "artifacts",
    label: (i) => `Lager PDF-rapporten «${truncate(String(i.title ?? ""), 50)}»`,
    tool: {
      name: "create_pdf_report",
      description:
        "Lager en PDF-rapport og lagrer den i dokumentarkivet, der den kan lastes ned, deles og finnes igjen i søk. Bruk for rapporter, notater, mangellister og oppsummeringer som skal arkiveres eller sendes videre. For oversikter som skal holde seg oppdatert, bruk create_artifact. Skriv innholdet i markdown med overskrifter, lister og tabeller. Tittel, organisasjon, sted og dato settes øverst automatisk, så ikke gjenta tittelen. Bruk bare tall og fakta du har slått opp, og lenk til kilder med plank://type/ID.",
      input_schema: {
        type: "object",
        properties: {
          title: str,
          summary: { type: "string", description: "1–2 setninger om hva rapporten viser. Vises i dokumentarkivet." },
          markdown: { type: "string", description: "Innholdet i markdown" },
          html: {
            type: "string",
            description: "Valgfritt i stedet for markdown: HTML for innholdet, med egen <style> ved behov (f.eks. inline SVG-diagrammer). Skript kjøres ikke og eksterne filer lastes ikke.",
          },
          kind: { type: "string", enum: Object.keys(DOCUMENT_KINDS), description: "Dokumenttype i arkivet. Standard er rapport." },
          building_id: idProp("bygget rapporten gjelder (valgfritt)"),
          property_id: idProp("eiendommen rapporten gjelder (valgfritt)"),
          part_id: idProp("seksjonen eller enheten rapporten gjelder (valgfritt)"),
        },
        required: ["title", "summary"],
      },
    },
    run: async (ctx, i) => {
      const r = await createPdfReport(ctx.env, ctx.orgId, {
        title: String(i.title ?? ""),
        summary: String(i.summary ?? ""),
        markdown: typeof i.markdown === "string" ? appLinks(ctx.env, ctx.orgId, i.markdown) : null,
        html: typeof i.html === "string" ? appLinks(ctx.env, ctx.orgId, i.html) : null,
        kind: typeof i.kind === "string" ? i.kind : null,
        loc:
          i.part_id || i.building_id || i.property_id
            ? { property_id: i.property_id ?? null, building_id: i.building_id ?? null, part_id: i.part_id ?? null }
            : { property_id: ctx.scope.property_id, building_id: ctx.scope.building_id },
        author: ctx.agent.name,
        userId: ctx.user?.id ?? null,
      });
      await logAgent(ctx, "document.report_created", "document", r.id, r.place ? `Lagde rapporten ${r.title} (${r.place})` : `Lagde rapporten ${r.title}`);
      return {
        content: json({ id: r.id, ok: true, filnavn: r.filename, sted: r.place, kb: Math.round(r.size / 1024) }),
        summary: r.title,
        link: { type: "document", id: r.id, label: r.title },
      };
    },
  },
  {
    group: "artifacts",
    label: () => "Oppdaterer siden",
    tool: {
      name: "update_artifact",
      description: "Lagrer en ny versjon av en eksisterende side. Send hele det oppdaterte HTML-dokumentet. Les gjeldende versjon med get_artifact først.",
      input_schema: {
        type: "object",
        properties: { artifact_id: str, html: str, change_note: { type: "string", description: "Kort beskrivelse av endringen" }, title: str },
        required: ["artifact_id", "html", "change_note"],
      },
    },
    run: async (ctx, i) => {
      const a = await saveArtifactVersion(ctx.env, ctx.orgId, String(i.artifact_id), { html: String(i.html ?? ""), note: i.change_note, title: i.title }, { agentId: ctx.agent.id });
      return { content: json({ ok: true, artifact_id: a.id, version: a.current_version }), summary: `${a.title} (v${a.current_version})`, link: { type: "artifact", id: a.id, label: a.title } };
    },
  },
  {
    group: "artifacts",
    label: () => "Leser siden",
    tool: {
      name: "get_artifact",
      description: "Henter HTML for en side. Oppgi version for å se versjonen i brukerens visning, ellers hentes den nyeste.",
      input_schema: { type: "object", properties: { artifact_id: str, version: { ...int, minimum: 1 } }, required: ["artifact_id"] },
    },
    run: async (ctx, i) => {
      const r = await getArtifactHtml(ctx.env, ctx.orgId, String(i.artifact_id), i.version);
      return {
        content: `${json({ id: r.artifact.id, title: r.artifact.title, version: r.version })}\n\n${r.html}`,
        summary: r.artifact.title,
        link: { type: "artifact", id: r.artifact.id, label: r.artifact.title },
      };
    },
  },
  {
    group: "artifacts",
    label: () => "Lister sider",
    tool: {
      name: "list_artifacts",
      description: "Lister eksisterende sider (artifacts), med stedet de er knyttet til.",
      input_schema: { type: "object", properties: { building_id: str, property_id: str, part_id: str } },
    },
    run: async (ctx, i) => {
      const list = await listArtifacts(ctx.env, ctx.orgId, { building_id: i.building_id, property_id: i.property_id, part_id: i.part_id });
      return {
        content: json(
          list.map((a) => ({
            id: a.id,
            title: a.title,
            description: a.description,
            sted: a.place_label ?? null,
            som_fane: Boolean(a.place_tab),
            version: a.current_version,
            pinned: Boolean(a.pinned),
            i_sidemenyen: a.sidebar_order != null,
            ikon: a.sidebar_icon,
          })),
        ),
        summary: `${list.length} sider`,
      };
    },
  },
  {
    group: "artifacts",
    label: (i) => (i.place_type === "none" ? "Løsner siden fra stedet" : `Knytter siden til ${PLACE_WORD[i.place_type] ?? "stedet"}`),
    tool: {
      name: "place_artifact",
      description:
        "Knytter en eksisterende side til en eiendom, et bygg, en seksjon/enhet, en etasje eller et rom, så den vises der. som_fane=true gjør den til en egen fane på stedet, ved siden av Oversikt. place_type none løsner siden.",
      input_schema: {
        type: "object",
        properties: {
          artifact_id: str,
          place_type: { type: "string", enum: ["property", "building", "part", "floor", "room", "none"] },
          place_id: idProp("stedet (utelat ved none)"),
          som_fane: { type: "boolean", description: "Vis som egen fane på stedet" },
        },
        required: ["artifact_id", "place_type"],
      },
    },
    run: async (ctx, i) => {
      const type = String(i.place_type);
      if (type !== "none" && !i.place_id) return { content: "Oppgi place_id for stedet.", summary: "Mangler sted", isError: true };
      const place = type === "none" ? null : { type: type as "property" | "building" | "part" | "floor" | "room", id: String(i.place_id) };
      const a = await setArtifactPlace(ctx.env, ctx.orgId, String(i.artifact_id), { place, tab: typeof i.som_fane === "boolean" ? i.som_fane : undefined });
      const summary = a.place_label ? `Knyttet «${a.title}» til ${a.place_label}${a.place_tab ? " som fane" : ""}` : `Løsnet «${a.title}» fra stedet`;
      await logAgent(ctx, "artifact.placed", "artifact", a.id, summary);
      return { content: json({ ok: true, artifact_id: a.id, sted: a.place_label ?? null, som_fane: Boolean(a.place_tab) }), summary, link: { type: "artifact", id: a.id, label: a.title } };
    },
  },
  {
    group: "artifacts",
    label: (i) => (i.show === false ? "Tar siden ut av sidemenyen" : "Legger siden i sidemenyen"),
    tool: {
      name: "pin_artifact_sidebar",
      description: `Legger en side i sidemenyen til venstre, eller tar den ut. Maks 12 sider. Ikoner: ${SIDEBAR_ICONS.join(", ")}.`,
      input_schema: {
        type: "object",
        properties: {
          artifact_id: str,
          show: { type: "boolean", description: "true = vis i sidemenyen, false = ta ut" },
          icon: { type: "string", enum: [...SIDEBAR_ICONS] },
        },
        required: ["artifact_id", "show"],
      },
    },
    run: async (ctx, i) => {
      const a = await setSidebar(ctx.env, ctx.orgId, String(i.artifact_id), { show: i.show !== false, icon: i.icon ?? null });
      await logAgent(ctx, a.sidebar_order != null ? "artifact.sidebar" : "artifact.sidebar_removed", "artifact", a.id, a.title);
      return { content: json({ ok: true, artifact_id: a.id, i_sidemenyen: a.sidebar_order != null, ikon: a.sidebar_icon }), summary: a.title, link: { type: "artifact", id: a.id, label: a.title } };
    },
  },

  // ── IFC ──
  {
    group: "ifc",
    label: () => "Henter BIM-modeller",
    tool: {
      name: "ifc_overview",
      description: "Lister indekserte IFC-modeller med antall elementer per IFC-type og per etasje.",
      input_schema: { type: "object", properties: { building_id: str } },
    },
    run: async (ctx, i) => {
      const buildingId = i.building_id ?? ctx.scope.building_id;
      const scope = scopeSql({ building: "d.building_id", property: "d.property_id" });
      const rows = await all<{ id: string; title: string; building_id: string | null; building_name: string | null; schema: string | null; stats: string | null; indexed_at: number | null }>(
        ctx.env.DB,
        `SELECT d.id, d.title, d.building_id, b.name AS building_name, m.schema, m.stats, m.indexed_at
         FROM documents d LEFT JOIN ifc_models m ON m.document_id = d.id LEFT JOIN buildings b ON b.id = d.building_id
         WHERE d.org_id = ? AND d.kind = 'ifc' ${buildingId ? "AND d.building_id = ?" : ""} AND ${scope.sql}`,
        ...(buildingId ? [ctx.orgId, buildingId] : [ctx.orgId]),
        ...scope.params,
      );
      const out = rows.map((r) => ({ ...r, stats: parseJson(r.stats, null), indexed: Boolean(r.indexed_at) }));
      return {
        content: out.length
          ? json(out) + (out.some((o) => !o.indexed) ? "\n\nMerk: Bruk «Koble til Plank» i 3D-viseren for å indeksere en ny modell." : "")
          : "Ingen IFC-modeller funnet.",
        summary: `${out.length} modeller`,
      };
    },
  },
  {
    group: "ifc",
    label: (i) => `Spør BIM-modellen${i.ifc_type ? ` (${i.ifc_type})` : ""}`,
    tool: {
      name: "query_ifc_elements",
      description:
        "Søker blant elementer i indekserte IFC-modeller. Filtrer på IFC-type (f.eks. IFCDOOR, IFCSPACE, IFCFLOWTERMINAL – * som jokertegn), etasjenavn og fritekst i navn/egenskaper. Returnerer GUID, type, navn, etasje og utvalgte egenskaper.",
      input_schema: {
        type: "object",
        properties: { building_id: str, document_id: str, express_id: int, ifc_type: str, storey: str, query: str, guid: str, limit: { ...int, description: "Maks 500" } },
      },
    },
    run: async (ctx, i) => {
      const rows = await queryIfcElements(ctx.env, ctx.orgId, {
        building_id: i.building_id ?? ctx.scope.building_id,
        document_id: i.document_id,
        express_id: i.express_id,
        ifc_type: i.ifc_type ? String(i.ifc_type).toUpperCase() : null,
        storey: i.storey,
        q: i.query,
        guid: i.guid,
        limit: Math.min(Number(i.limit ?? 100), 500),
      });
      return { content: json(rows), summary: `${rows.length} elementer` };
    },
  },

  // ── LAFT ──
  {
    group: "laft",
    label: () => "Sjekker LAFT-tilkoblingen",
    tool: {
      name: "laft_status",
      description: "Status for LAFT-tilkoblingen: hvem som er innlogget, hvor mange bygg og dokumenter som er hentet inn, og hvilke agenter som har tilgang.",
      input_schema: { type: "object", properties: {} },
    },
    run: async (ctx) => {
      const s = await laftStatus(ctx.env, ctx.orgId, ctx.user?.id ?? ctx.agent.id);
      return { content: json(s), summary: s.account ? s.account.areaName ?? s.account.serverName : "Ikke koblet til" };
    },
  },
  {
    group: "laft",
    label: () => "Henter bygg fra LAFT",
    tool: {
      name: "laft_buildings",
      description: "Lister alle bygg brukeren har tilgang til i LAFT, med adresse, etasjer, rom og om bygget allerede er hentet inn i Plank (plankBuildingId).",
      input_schema: { type: "object", properties: {} },
    },
    run: async (ctx) => {
      const rows = await listBuildings(ctx.env, ctx.orgId);
      return { content: json(rows), summary: `${rows.length} bygg i LAFT` };
    },
  },
  {
    group: "laft",
    label: () => "Henter etasjer og rom fra LAFT",
    tool: {
      name: "laft_building",
      description: "Etasjer og rom i ett LAFT-bygg. building_id kan være LAFT-ID eller Plank-bygg-ID.",
      input_schema: { type: "object", properties: { building_id: str }, required: ["building_id"] },
    },
    run: async (ctx, i) => {
      const id = await resolveLaftBuildingId(ctx.env, ctx.orgId, String(i.building_id));
      if (!id) return { content: "Bygget er ikke koblet til LAFT.", summary: "Ikke i LAFT", isError: true };
      const b = await getBuildingStructure(ctx.env, ctx.orgId, id);
      return { content: json(b), summary: b.name };
    },
  },
  {
    group: "laft",
    label: () => "Henter arbeidsordrer fra LAFT",
    tool: {
      name: "laft_work_orders",
      description: "Lister arbeidsordrer og rutiner i LAFT. Filtrer på bygg, status (open/closed/all), type (work_orders/routines/fire_safety_routines), past_due, deviations og fritekst.",
      input_schema: {
        type: "object",
        properties: {
          building_id: str,
          status: { type: "string", enum: ["open", "closed", "all"] },
          type: { type: "string", enum: ["work_orders", "routines", "fire_safety_routines"] },
          past_due: { type: "boolean" },
          deviations: { type: "boolean" },
          query: str,
          first: { ...int, description: "Maks 200, standard 40" },
        },
      },
    },
    run: async (ctx, i) => {
      const buildingId = i.building_id ? await resolveLaftBuildingId(ctx.env, ctx.orgId, String(i.building_id)) : null;
      const list = await listWorkOrders(ctx.env, ctx.orgId, {
        buildingId,
        status: i.status,
        type: i.type ?? null,
        pastDue: Boolean(i.past_due),
        deviationsOnly: Boolean(i.deviations),
        query: i.query ?? null,
        first: i.first,
      });
      return { content: json(list), summary: `${list.total} arbeidsordrer` };
    },
  },
  {
    group: "laft",
    label: () => "Leser arbeidsordre i LAFT",
    tool: {
      name: "laft_work_order",
      description: "Én arbeidsordre i LAFT med kommentarer og detaljer.",
      input_schema: { type: "object", properties: { work_order_id: int }, required: ["work_order_id"] },
    },
    run: async (ctx, i) => {
      const wo = await getWorkOrder(ctx.env, ctx.orgId, Number(i.work_order_id));
      return { content: json(wo), summary: String((wo as { title?: string }).title ?? i.work_order_id) };
    },
  },
  {
    group: "laft",
    label: () => "Henter LAFT-dashbord",
    tool: {
      name: "laft_dashboard",
      description: "Tall fra LAFT: forfalt, rutiner på overtid, forfall denne uken, utført denne uken, uten ansvarlig.",
      input_schema: { type: "object", properties: {} },
    },
    run: async (ctx) => {
      const d = await workOrderDashboard(ctx.env, ctx.orgId);
      return { content: json(d), summary: `${d.pastDue} forfalt` };
    },
  },
  {
    group: "laft",
    label: () => "Henter LAFT-kalender",
    tool: {
      name: "laft_calendar",
      description: "Arbeidsordrer i et datointervall (ÅÅÅÅ-MM-DD). scope: ALL, ASSIGNED_TO_ME, MY_TEAMS, OTHER_TEAMS.",
      input_schema: {
        type: "object",
        properties: { from: str, to: str, building_id: str, scope: { type: "string", enum: ["ALL", "ASSIGNED_TO_ME", "MY_TEAMS", "OTHER_TEAMS"] } },
        required: ["from", "to"],
      },
    },
    run: async (ctx, i) => {
      const buildingId = i.building_id ? await resolveLaftBuildingId(ctx.env, ctx.orgId, String(i.building_id)) : null;
      const rows = await workOrderCalendar(ctx.env, ctx.orgId, { from: String(i.from), to: String(i.to), scope: i.scope, buildingId });
      return { content: json(rows), summary: `${rows.length} treff` };
    },
  },
  {
    group: "laft",
    label: () => "Leser dokumentarkivet i LAFT",
    tool: {
      name: "laft_documents",
      description: "Mapper og filer i LAFT-dokumentarkivet for et bygg. parent_id er mappen (null = rot). building_id kan være LAFT-ID eller Plank-bygg-ID.",
      input_schema: { type: "object", properties: { building_id: str, parent_id: int }, required: ["building_id"] },
    },
    run: async (ctx, i) => {
      const id = await resolveLaftBuildingId(ctx.env, ctx.orgId, String(i.building_id));
      if (!id) return { content: "Bygget er ikke koblet til LAFT.", summary: "Ikke i LAFT", isError: true };
      const nodes = await listLaftDocuments(ctx.env, ctx.orgId, id, i.parent_id != null ? Number(i.parent_id) : null);
      return { content: json(nodes), summary: `${nodes.length} i mappen` };
    },
  },
  {
    group: "laft",
    label: (i) => `Søker i LAFT etter «${truncate(String(i.query ?? ""), 50)}»`,
    tool: {
      name: "laft_search",
      description: "Søk i dokumenter og annet innhold i LAFT. Minst to tegn. Kan avgrenses til bygg.",
      input_schema: { type: "object", properties: { query: str, building_id: str }, required: ["query"] },
    },
    run: async (ctx, i) => {
      const buildingId = i.building_id ? await resolveLaftBuildingId(ctx.env, ctx.orgId, String(i.building_id)) : null;
      const r = await searchLaft(ctx.env, ctx.orgId, String(i.query).slice(0, 200), { buildingId });
      return { content: json(r), summary: `${(r.documents?.length ?? 0) + (r.other?.length ?? 0)} treff` };
    },
  },
  {
    group: "laft",
    label: () => "Slår opp i LAFT-skjemaet",
    tool: {
      name: "laft_schema",
      description: "Introspeksjon av LAFT GraphQL. type er typenavn (standard Query). search filtrerer felt. Bruk dette før laft_query når du trenger noe de faste verktøyene ikke dekker.",
      input_schema: { type: "object", properties: { type: str, search: str } },
    },
    run: async (ctx, i) => {
      const text = await describeSchema(ctx.env, ctx.orgId, { type: i.type ?? null, search: i.search ?? null });
      return { content: text, summary: i.type ? String(i.type) : "Query" };
    },
  },
  {
    group: "laft",
    label: () => "Spør LAFT med GraphQL",
    tool: {
      name: "laft_query",
      description: "Kjører en skrivebeskyttet GraphQL-query mot LAFT. Bare query, ikke mutation. Bruk laft_schema først. Returnerer data og eventuelle delvise feil.",
      input_schema: { type: "object", properties: { query: str, variables: { type: "object" } }, required: ["query"] },
    },
    run: async (ctx, i) => {
      const r = await rawQuery(ctx.env, ctx.orgId, String(i.query), i.variables && typeof i.variables === "object" ? (i.variables as Record<string, unknown>) : undefined);
      return { content: json(r), summary: r.errors?.length ? "Delvis svar" : "LAFT-svar" };
    },
  },
  {
    group: "laft_import",
    label: (i) => `Henter ${Array.isArray(i.ids) ? i.ids.length : 0} bygg fra LAFT`,
    tool: {
      name: "laft_import_buildings",
      description: "Tar bygg, etasjer og rom fra LAFT inn i Plank. ids er LAFT-bygg-ID-er. Kall igjen med remaining til listen er tom.",
      input_schema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] },
    },
    run: async (ctx, i) => {
      const ids = (Array.isArray(i.ids) ? i.ids : []).map(String);
      const step = await importBuildings(ctx.env, ctx.orgId, { type: "agent", id: ctx.agent.id, name: ctx.agent.name }, ids);
      return { content: json(step), summary: step.message ?? `${step.createdBuildings} bygg hentet` };
    },
  },
  {
    group: "laft_import",
    label: (i) => `Henter ${Array.isArray(i.ids) ? i.ids.length : 0} dokumenter fra LAFT`,
    tool: {
      name: "laft_import_documents",
      description: "Laster ned filer fra LAFT-dokumentarkivet inn i Plank. ids er dokumentnode-ID-er (ikke mapper). building_id er Plank-bygg hvis det finnes.",
      input_schema: { type: "object", properties: { ids: { type: "array", items: int }, building_id: str }, required: ["ids"] },
    },
    run: async (ctx, i) => {
      const res = await importDocuments(ctx.env, ctx.orgId, { type: "agent", id: ctx.agent.id, name: ctx.agent.name }, (Array.isArray(i.ids) ? i.ids : []).map(Number), {
        buildingId: i.building_id ?? null,
      });
      return { content: json(res), summary: `${res.imported.length} dokumenter` };
    },
  },
  {
    group: "laft_write",
    label: () => "Oppretter arbeidsordre i LAFT",
    tool: {
      name: "laft_create_work_order",
      description: "Oppretter en arbeidsordre i LAFT. building_id er LAFT-ID eller Plank-bygg. deadline er ÅÅÅÅ-MM-DD. priority: high, medium, low.",
      input_schema: {
        type: "object",
        properties: { building_id: str, floor_id: str, room_id: str, description: str, deadline: str, priority: { type: "string", enum: ["high", "medium", "low"] } },
        required: ["building_id", "description"],
      },
    },
    run: async (ctx, i) => {
      const buildingId = await resolveLaftBuildingId(ctx.env, ctx.orgId, String(i.building_id));
      if (!buildingId) return { content: "Bygget er ikke koblet til LAFT.", summary: "Ikke i LAFT", isError: true };
      const wo = await createWorkOrder(ctx.env, ctx.orgId, { type: "agent", id: ctx.agent.id, name: ctx.agent.name }, {
        buildingId,
        floorId: i.floor_id ?? null,
        roomId: i.room_id ?? null,
        description: String(i.description),
        deadline: i.deadline ?? null,
        priority: i.priority ?? null,
      });
      return { content: json(wo), summary: `Arbeidsordre ${wo.id}` };
    },
  },
  {
    group: "laft_write",
    label: () => "Kommenterer i LAFT",
    tool: {
      name: "laft_comment_work_order",
      description: "Legger en kommentar på en arbeidsordre i LAFT.",
      input_schema: { type: "object", properties: { work_order_id: int, comment: str }, required: ["work_order_id", "comment"] },
    },
    run: async (ctx, i) => {
      const r = await commentWorkOrder(ctx.env, ctx.orgId, { type: "agent", id: ctx.agent.id, name: ctx.agent.name }, Number(i.work_order_id), String(i.comment));
      return { content: json(r), summary: `Kommentar på ${i.work_order_id}` };
    },
  },
  {
    group: "laft_write",
    label: () => "Oppdaterer arbeidsordre i LAFT",
    tool: {
      name: "laft_update_work_order",
      description: "Endrer status, frist eller prioritet på en arbeidsordre i LAFT. state_id kommer fra laft_work_orders.states.",
      input_schema: {
        type: "object",
        properties: { work_order_id: int, state_id: int, deadline: str, priority: { type: "string", enum: ["high", "medium", "low"] } },
        required: ["work_order_id"],
      },
    },
    run: async (ctx, i) => {
      const r = await updateWorkOrder(ctx.env, ctx.orgId, { type: "agent", id: ctx.agent.id, name: ctx.agent.name }, Number(i.work_order_id), {
        stateId: i.state_id,
        deadline: i.deadline ?? null,
        priority: i.priority ?? null,
      });
      return { content: json(r), summary: `Oppdatert ${i.work_order_id}` };
    },
  },

  // ── Boligmappa ──
  {
    group: "boligmappa",
    label: () => "Henter Boligmappa",
    tool: {
      name: "boligmappa_oversikt",
      description: "Viser synket tre fra Boligmappa: bygg, boenheter med enhetsnummer, dokumenttellinger og hva som allerede er hentet inn i Plank. Kall boenhetene boenhet, ikke eiendom.",
      input_schema: { type: "object", properties: {} },
    },
    run: async (ctx) => {
      const tree = await boligmappaTree(ctx.env, ctx.orgId);
      return { content: json(tree), summary: tree.orgNr ? `${tree.buildingCount} bygg` : "Ikke koblet" };
    },
  },
  {
    group: "boligmappa",
    label: () => "Synker Boligmappa",
    tool: {
      name: "boligmappa_synk",
      description:
        "Kjører ett synk-steg mot Boligmappa (bygg, enheter eller dokumentlister). Er status ikke ready, fortsetter resten i bakgrunnen. Kall bare én gang. restart=true starter på nytt.",
      input_schema: { type: "object", properties: { restart: { type: "boolean" } } },
    },
    run: async (ctx, i) => {
      const step = await syncChunk(ctx.env, ctx.orgId, Boolean(i.restart));
      const actor = { type: "agent" as const, id: ctx.agent.id, name: ctx.agent.name };
      const background = step.status !== "ready" ? await continueBoligmappaSync(ctx.env, ctx.orgId, actor, step.retryInMs) : false;
      return {
        content: json({
          status: step.status,
          phase: step.phase,
          page: step.page,
          error: step.error,
          waited: step.waited,
          retryInMs: step.retryInMs,
          background,
          note: background ? "Resten av listene hentes i bakgrunnen. Ikke kall boligmappa_synk igjen." : null,
        }),
        summary: step.status === "ready" ? "Klar" : background ? "Fortsetter i bakgrunnen" : `Synker (${step.phase})`,
      };
    },
  },
  {
    group: "boligmappa",
    label: (i) => `Henter ${Array.isArray(i.bmns) ? i.bmns.length : 0} bygg fra Boligmappa`,
    tool: {
      name: "boligmappa_import",
      description:
        "Tar valgte bygg (BMN) og et lite knippe dokumenter inn i Plank. Er det flere igjen, hentes resten i bakgrunnen. Kall bare én gang, ikke i en løkke.",
      input_schema: { type: "object", properties: { bmns: { type: "array", items: { type: "string" } } }, required: ["bmns"] },
    },
    run: async (ctx, i) => {
      const actor = { type: "agent" as const, id: ctx.agent.id, name: ctx.agent.name };
      const bmns = (Array.isArray(i.bmns) ? i.bmns : []).map(String);
      const res = await importSelection(ctx.env, ctx.orgId, actor, bmns, { waitUntil() {}, deferProcessing: true });
      const background = await continueBoligmappaImport(ctx.env, ctx.orgId, actor, bmns, res);
      return {
        content: json({
          ...res,
          background,
          note: !background
            ? null
            : res.remainingDocuments > 0
              ? "Resten hentes i bakgrunnen og dukker opp i Plank av seg selv. Ikke kall boligmappa_import igjen."
              : "Dokumentlistene sjekkes på nytt i bakgrunnen. Ikke kall boligmappa_import igjen.",
        }),
        summary: !background ? (res.done ? "Ferdig" : `${res.importedDocuments} dokumenter`) : res.remainingDocuments > 0 ? `${res.importedDocuments} inne, resten kommer` : "Sjekker om flere dokumenter finnes",
      };
    },
  },
  {
    group: "boligmappa",
    label: () => "Leser Boligmappa-dokumenter",
    tool: {
      name: "boligmappa_documents",
      description: "Lister dokumenter i Boligmappa-cachen. building er BMN for ett bygg (inkluderer boenheter). importedDocumentId er satt når filen allerede er i Plank.",
      input_schema: { type: "object", properties: { building: str } },
    },
    run: async (ctx, i) => {
      const items = await listBmDocuments(ctx.env, ctx.orgId, i.building ? String(i.building) : undefined);
      return { content: json({ count: items.length, items }), summary: `${items.length} dokumenter` };
    },
  },

  // ── Hjelp ──
  {
    group: "help",
    label: () => "Leser hjelpesenteret",
    tool: {
      name: "list_help",
      description: "Lister hjelpeartiklene. needs_rewrite=1 betyr at teksten skal sjekkes mot siden. route er stien capture_screen kan åpne.",
      input_schema: { type: "object", properties: { needs_rewrite: { type: "boolean", description: "Bare artikler som skal skrives om" } } },
    },
    run: async (ctx, i) => {
      const content = await listHelpForAgent(ctx.env, ctx.orgId, i.needs_rewrite === true);
      const count = (JSON.parse(content) as { count: number }).count;
      return { content, summary: `${count} artikler` };
    },
  },
  {
    group: "help",
    label: (i) => `Leser hjelpeartikkelen «${truncate(String(i.slug ?? ""), 40)}»`,
    tool: {
      name: "get_help",
      description: "Henter én hjelpeartikkel, inkludert seen_text fra siste skjermbilde når brukeren ser hele porteføljen.",
      input_schema: { type: "object", properties: { slug: str }, required: ["slug"] },
    },
    run: async (ctx, i) => {
      const content = await readHelpForAgent(ctx.env, ctx.orgId, String(i.slug ?? ""));
      if (!content) return { content: "Artikkelen finnes ikke. list_help viser de som finnes.", summary: "Fant ikke artikkelen", isError: true };
      return { content, summary: String(i.slug) };
    },
  },
  {
    group: "help",
    label: (i) => `Oppdaterer hjelpen «${truncate(String(i.title ?? i.slug ?? ""), 50)}»`,
    tool: {
      name: "save_help",
      description:
        "Lagrer en hjelpeartikkel og merker den som gjennomgått. Bruk eksisterende slug for å oppdatere. Ny slug (små bokstaver, tall, bindestrek) oppretter en artikkel. route er valgfri sti, for eksempel /tasks.",
      input_schema: {
        type: "object",
        properties: { slug: str, title: str, summary: str, body: { type: "string", description: "Markdown" }, category: str, route: str },
        required: ["slug", "title", "summary", "body"],
      },
    },
    run: async (ctx, i) => {
      const saved = await saveHelpArticle(
        ctx.env,
        ctx.orgId,
        {
          slug: String(i.slug ?? ""),
          title: String(i.title ?? ""),
          summary: String(i.summary ?? ""),
          body: String(i.body ?? ""),
          category: i.category ? String(i.category) : undefined,
          route: i.route ? String(i.route) : undefined,
        },
        { type: "agent", id: ctx.agent.id, name: ctx.agent.name },
      );
      if (!saved.ok) return { content: saved.message, summary: "Kunne ikke lagre", isError: true };
      return { content: json({ ok: true, slug: String(i.slug), created: saved.created }), summary: saved.created ? "Ny artikkel" : "Oppdatert" };
    },
  },
  {
    group: "help",
    label: (i) => `Tar skjermbilde av ${truncate(String(i.path ?? "siden"), 60)}`,
    tool: {
      name: "capture_screen",
      description:
        "Åpner en side i denne organisasjonen, tar skjermbilde og leser overskrifter, knapper og synlig tekst. path er route fra artikkelen, for eksempel /tasks eller /properties/id. slug knytter bildet til artikkelen. Maks fire kall per kjøring.",
      input_schema: { type: "object", properties: { path: str, slug: str }, required: ["path"] },
    },
    run: async (ctx, i) => {
      const shot = await captureForAgent(ctx.env, ctx.orgId, String(i.path ?? ""), i.slug ? String(i.slug) : undefined, ctx.user?.id ?? null);
      if (!shot.ok) return { content: shot.message, summary: shot.message, isError: true };
      return {
        content: json({ path: shot.path, title: shot.title, headings: shot.headings, controls: shot.controls, text: shot.text, stored: shot.stored }),
        summary: shot.stored ? "Skjermbilde lagret" : "Leste siden",
      };
    },
  },

  // ── Moduler (Leie skjuler FDV til dette kalles) ──
  {
    group: "portfolio",
    label: (i) => `Setter opp ${ORG_MODULE_LABEL[i.module as keyof typeof ORG_MODULE_LABEL] ?? "delen"}`,
    tool: {
      name: "update_modules",
      description:
        "Slår på en skjult del. På Leie: drift, kart, dokumenter, komponenter eller sider. På Plank: utleie. Overalt: seksjoner (seksjoner og enheter i byggene, f.eks. oppganger, eierseksjoner, leiligheter og lokaler). Kall den når brukeren ber om den delen. Ikke kall den uoppfordret.",
      input_schema: {
        type: "object",
        properties: {
          module: { type: "string", enum: ["drift", "kart", "dokumenter", "komponenter", "sider", "utleie", "seksjoner"], description: "Hvilken del som skal vises" },
        },
        required: ["module"],
      },
    },
    run: async (ctx, i) => {
      const module = String(i.module ?? "");
      if (!isOrgModule(module)) {
        return { content: "Ukjent del. Bruk drift, kart, dokumenter, komponenter, sider, utleie eller seksjoner.", summary: "Ukjent del", isError: true };
      }
      const product = productOfApp(ctx.env.APP_URL);
      const label = ORG_MODULE_LABEL[module];
      if (product === "leie" && module === "utleie") {
        return { content: json({ ok: true, already: true }), summary: "Utleie er allerede satt opp" };
      }
      if (product !== "leie" && module !== "utleie" && module !== "seksjoner") {
        return { content: `${label} vises allerede når det finnes noe der. For utleie, kall update_modules med utleie.`, summary: `${label} vises allerede` };
      }
      const row = await first<{ modules: string | null }>(ctx.env.DB, `SELECT modules FROM orgs WHERE id = ?`, ctx.orgId);
      const current = parseOrgModules(row?.modules);
      if (current.includes(module)) {
        return { content: json({ ok: true, modules: current, already: true }), summary: `${label} er allerede satt opp` };
      }
      const next = [...current, module];
      await ctx.env.DB.prepare(`UPDATE orgs SET modules = ? WHERE id = ?`).bind(JSON.stringify(next), ctx.orgId).run();
      await logAgent(ctx, "module.enabled", "org", ctx.orgId, `Satte opp ${label.toLowerCase()}`);
      return { content: json({ ok: true, modules: next, already: false }), summary: `Satte opp ${label.toLowerCase()}` };
    },
  },

  // ── Utleiepult ──
  {
    group: "portfolio",
    label: () => "Leser utleie",
    tool: {
      name: "desk_today",
      description:
        "Utleie for bolig og næring i samme kø. Returnerer de sju tallene (ledig, utløp 12 mnd, WAULT, mot marked, restanse, dager til signert, kø) og sakene sortert på frist og beløp. Ikke finn på tall som ikke står her. Kall det Utleie, ikke pult.",
      input_schema: { type: "object", properties: {} },
    },
    run: async (ctx) => {
      const home = await deskHome(ctx.env, ctx.orgId);
      return {
        content: json({
          empty: home.empty,
          kpis: home.kpis,
          rows: home.rows.map((r) => ({ id: r.id, kind: r.kind, lane: r.laneLabel, lane_id: r.lane, tall: r.tall, title: r.title, place: r.place, money: r.moneyText, when: r.when, next: r.actionLabel, why: r.why })),
        }),
        summary: home.empty ? "Utleie er tom" : `${home.rows.length} saker i utleie`,
      };
    },
  },
  {
    group: "portfolio",
    label: () => "Leser en utleiesak",
    tool: {
      name: "desk_case",
      description: "Én sak i utleie. case_id kommer fra desk_today. Inneholder fakta, brev, ledige boliger (offers) eller folk i kø (matches).",
      input_schema: { type: "object", properties: { case_id: str }, required: ["case_id"] },
    },
    run: async (ctx, i) => {
      const item = await deskCase(ctx.env, ctx.orgId, String(i.case_id ?? ""));
      return { content: json(item), summary: item.title };
    },
  },
  {
    group: "tasks",
    label: (i) => `Gjør neste på saken ${truncate(String(i.case_id ?? ""), 40)}`,
    tool: {
      name: "desk_act",
      description:
        "Utfører neste handling på en sak: skriver brevet, lager befaringen, eller gir et boligtilbud. Brevet lagres på saken og sendes ikke. For vedtak (action offer): oppgi unit_id fra offers. For ledig bolig (action match): oppgi lease_id fra matches.",
      input_schema: { type: "object", properties: { case_id: str, unit_id: str, lease_id: str }, required: ["case_id"] },
    },
    run: async (ctx, i) => {
      const res = await actOnCase(
        ctx.env,
        ctx.orgId,
        String(i.case_id ?? ""),
        { unit_id: i.unit_id ? String(i.unit_id) : undefined, lease_id: i.lease_id ? String(i.lease_id) : undefined },
        { agentId: ctx.agent.id, name: ctx.agent.name },
      );
      await logAgent(ctx, "lease.act", "lease", res.item.id, res.notice);
      return { content: json({ notice: res.notice, id: res.item.id, title: res.item.title, letters: res.item.letters.slice(0, 1), taskId: res.item.taskId }), summary: res.notice };
    },
  },
  {
    group: "portfolio",
    label: (i) => `Legger inn ${truncate(String(i.tenant_name ?? i.unit_name ?? "i utleie"), 40)}`,
    tool: {
      name: "create_lease",
      description:
        "Legger inn noe i utleie. shape ledig: et objekt uten leietaker (unit_name påkrevd). shape leie: et leieforhold (tenant_name og unit_name påkrevd). shape vedtak: en person som venter på bolig (tenant_name, kind bolig). Ikke finn på leie, markedsleie, restanse eller datoer. Utelat felt brukeren ikke har oppgitt. Beløp er hele kroner per år.",
      input_schema: {
        type: "object",
        properties: {
          shape: { type: "string", enum: ["ledig", "leie", "vedtak"] },
          kind: { type: "string", enum: ["bolig", "naering"] },
          tenant_name: str,
          unit_name: str,
          building_id: str,
          rent_year: int,
          market_rent_year: int,
          start_on: str,
          end_on: str,
          vacant_since: str,
          vedtak_on: str,
          need: str,
          household: str,
          area_sqm: { type: "number" },
          rooms: int,
          arrears_nok: int,
          arrears_days: int,
        },
        required: ["shape", "kind"],
      },
    },
    run: async (ctx, i) => {
      const parsed = deskCreateSchema.safeParse(i);
      if (!parsed.success) return { content: parsed.error.issues[0]?.message ?? "Ugyldig", summary: "Ugyldig", isError: true };
      const res = await createDeskItem(ctx.env, ctx.orgId, parsed.data, { agentId: ctx.agent.id, name: ctx.agent.name });
      return { content: json({ notice: res.notice, id: res.item?.id ?? null, title: res.item?.title ?? null }), summary: res.notice };
    },
  },
  {
    group: "portfolio",
    label: () => "Endrer leieforholdet",
    tool: {
      name: "update_lease",
      description:
        "Endrer et leieforhold eller objekt som allerede ligger i utleie. Oppgi case_id, lease_id eller unit_id. Send bare felt som skal endres. Beløp er hele kroner. Null tømmer et dato- eller tekstfelt. Ikke finn på tall.",
      input_schema: {
        type: "object",
        properties: {
          case_id: str,
          lease_id: str,
          unit_id: str,
          kind: { type: "string", enum: ["bolig", "naering"] },
          tenant_name: str,
          unit_name: str,
          building_id: str,
          address: str,
          rent_year: int,
          market_rent_year: int,
          start_on: str,
          end_on: str,
          break_on: str,
          index_on: str,
          vacant_since: str,
          vedtak_on: str,
          move_out_on: str,
          keys_on: str,
          need: str,
          household: str,
          area_sqm: { type: "number" },
          rooms: int,
          arrears_nok: int,
          arrears_days: int,
          status: { type: "string", enum: ["vacant", "make_ready", "occupied", "reserved"] },
        },
        required: [],
      },
    },
    run: async (ctx, i) => {
      const caseId = i.case_id ? String(i.case_id) : undefined;
      const leaseId = i.lease_id ? String(i.lease_id) : undefined;
      const unitId = i.unit_id ? String(i.unit_id) : undefined;
      if (!caseId && !leaseId && !unitId) return { content: "Oppgi case_id, lease_id eller unit_id.", summary: "Mangler id", isError: true };
      const parsed = deskPatchSchema.safeParse(i);
      if (!parsed.success) return { content: parsed.error.issues[0]?.message ?? "Ugyldig", summary: "Ugyldig", isError: true };
      const res = await saveDesk(ctx.env, ctx.orgId, { caseId, leaseId, unitId }, parsed.data, { agentId: ctx.agent.id, name: ctx.agent.name });
      return { content: json({ notice: res.notice, id: res.item?.id ?? null, title: res.item?.title ?? null }), summary: res.notice };
    },
  },
  {
    group: "portfolio",
    label: () => "Fjerner fra utleie",
    tool: {
      name: "delete_lease",
      description: "Fjerner et leieforhold fra utleie. Objektet fjernes hvis ingen andre leieforhold bruker det. Oppgi case_id, lease_id eller unit_id. Spør brukeren før du kaller dette.",
      input_schema: { type: "object", properties: { case_id: str, lease_id: str, unit_id: str }, required: [] },
    },
    run: async (ctx, i) => {
      const caseId = i.case_id ? String(i.case_id) : undefined;
      const leaseId = i.lease_id ? String(i.lease_id) : undefined;
      const unitId = i.unit_id ? String(i.unit_id) : undefined;
      if (!caseId && !leaseId && !unitId) return { content: "Oppgi case_id, lease_id eller unit_id.", summary: "Mangler id", isError: true };
      const res = await removeDesk(ctx.env, ctx.orgId, { caseId, leaseId, unitId }, { agentId: ctx.agent.id, name: ctx.agent.name });
      return { content: res.notice, summary: res.notice };
    },
  },

  // ── E-post ──
  {
    group: "email",
    label: (i) => `Sender e-post: «${truncate(String(i.subject ?? ""), 50)}»`,
    tool: {
      name: "send_email",
      description:
        "Sender e-post via Plank. Mottakere må være medlemmer av organisasjonen eller stå på agentens varslingsliste. Innholdet skrives i markdown; lenker på formen plank://type/id gjøres om til lenker inn i Plank.",
      input_schema: {
        type: "object",
        properties: {
          to: { type: "array", items: { type: "string" }, description: "E-postadresser" },
          subject: str,
          body_markdown: str,
        },
        required: ["to", "subject", "body_markdown"],
      },
    },
    run: async (ctx, i) => {
      if (!emailConfigured(ctx.env)) return { content: "E-post er ikke konfigurert i denne installasjonen (RESEND_API_KEY mangler).", summary: "E-post ikke konfigurert", isError: true };
      const to = (Array.isArray(i.to) ? i.to : [i.to]).map((e: unknown) => String(e).trim().toLowerCase()).filter(Boolean);
      const members = await all<{ email: string }>(ctx.env.DB, `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ?`, ctx.orgId);
      const allowed = new Set([...members.map((m) => m.email), ...parseJson<string[]>(ctx.agent.notify_emails, []).map((e) => e.toLowerCase())]);
      const rejected = to.filter((e: string) => !allowed.has(e));
      if (rejected.length) return { content: `Disse mottakerne er ikke tillatt: ${rejected.join(", ")}. Tillatt er medlemmer og agentens varslingsliste.`, summary: "Mottaker ikke tillatt", isError: true };
      if (to.length === 0 || to.length > 20) return { content: "Oppgi 1–20 mottakere.", summary: "Ugyldige mottakere", isError: true };
      const html = await renderEmailMarkdown(ctx.env, ctx.orgId, String(i.body_markdown ?? ""));
      await sendEmail(ctx.env, {
        to,
        subject: String(i.subject).slice(0, 200),
        html: emailLayout({ title: String(i.subject).slice(0, 200), bodyHtml: html, footer: `Sendt av agenten «${escapeHtml(ctx.agent.name)}» i ${productOfApp(ctx.env.APP_URL) === "leie" ? "Leie" : "Plank"}.` }),
      });
      return { content: json({ ok: true, sent_to: to }), summary: `Sendt til ${to.length} mottaker${to.length === 1 ? "" : "e"}` };
    },
  },
];

const ENTITY_PATHS: Record<string, string> = {
  property: "properties",
  building: "buildings",
  part: "parts",
  floor: "floors",
  room: "rooms",
  document: "documents",
  component: "components",
  task: "tasks",
  artifact: "artifacts",
  desk: "pult",
};

/** Markdown → trygg HTML for e-post. Rå HTML escapes, plank://-lenker gjøres absolutte. */
export async function renderEmailMarkdown(env: Env, orgId: string, md: string): Promise<string> {
  const base = env.APP_URL.replace(/\/$/, "");
  const safe = md
    .replace(/</g, "&lt;")
    .replace(/plank:\/\/(\w+)\/([A-Za-z0-9_.-]+)/g, (_m, type: string, id: string) => `${base}/o/${orgId}/${ENTITY_PATHS[type] ?? type}/${id}`);
  return marked.parse(safe, { async: false }) as string;
}

/** plank://-lenker blir lenker inn i appen, så de virker i PDF-er */
function appLinks(env: Env, orgId: string, text: string): string {
  const base = env.APP_URL.replace(/\/$/, "");
  return text.replace(/plank:\/\/(\w+)\/([A-Za-z0-9_.-]+)/g, (_m, type: string, id: string) => `${base}/o/${orgId}/${ENTITY_PATHS[type] ?? type}/${id}`);
}

// ─── Oppslag ─────────────────────────────────────────────────────────────────

/** Verktøy som endrer data – brukere med lesetilgang får dem ikke */
const WRITE_TOOLS = new Set([
  "update_document",
  "save_document_tag",
  "tag_documents",
  "create_location",
  "update_location",
  "create_parts",
  "save_component",
  "create_task",
  "update_task",
  "desk_act",
  "create_lease",
  "update_lease",
  "delete_lease",
  "update_modules",
  "create_artifact",
  "update_artifact",
  "create_pdf_report",
  "place_artifact",
  "pin_artifact_sidebar",
  "laft_import_buildings",
  "laft_import_documents",
  "laft_create_work_order",
  "laft_comment_work_order",
  "laft_update_work_order",
  "boligmappa_synk",
  "boligmappa_import",
  "save_help",
  "capture_screen",
  "send_email",
  "delete_location",
]);
/** Samme regel som HTTP-rutene: endrer hele organisasjonen eller henter inn fra integrasjonene */
const ADMIN_TOOLS = new Set(["update_modules", "boligmappa_synk", "boligmappa_import", "laft_import_buildings"]);
/** Integrasjoner og sidemenyen gjelder hele porteføljen */
const FULL_SCOPE_GROUPS = new Set<ToolGroup>(["laft", "laft_write", "laft_import", "boligmappa"]);
const FULL_SCOPE_TOOLS = new Set(["pin_artifact_sidebar"]);
const WRITE_GROUPS = new Set<ToolGroup>(["documents_write", "portfolio_write", "components_write", "laft_write", "laft_import"]);

/** Verktøygruppene brukeren kan få, gitt tilgangen sin */
export function allowedGroups(groups: ToolGroup[], access: Access = currentAccess()): ToolGroup[] {
  return groups.filter((g) => !(access.scope && FULL_SCOPE_GROUPS.has(g)) && !(!access.canEdit && WRITE_GROUPS.has(g)));
}

function toolAllowed(name: string, access: Access): boolean {
  if (!access.canEdit && WRITE_TOOLS.has(name)) return false;
  if (!access.admin && ADMIN_TOOLS.has(name)) return false;
  if (access.scope && FULL_SCOPE_TOOLS.has(name)) return false;
  return true;
}

export function toolsFor(groups: ToolGroup[], env?: Pick<Env, "BROWSER">): { tools: (ClaudeTool | ServerTool)[]; defs: Map<string, ToolDef> } {
  const access = currentAccess();
  const set = new Set(allowedGroups(groups, access));
  const defs = new Map<string, ToolDef>();
  for (const t of TOOLS) {
    if (t.tool.name === "create_pdf_report" && !env?.BROWSER) continue;
    if (set.has(t.group) && toolAllowed(t.tool.name, access)) defs.set(t.tool.name, t);
  }
  // Samme verktøydefinisjon gjennom hele samtalen. Tilgangen til den aktuelle listen sjekkes per kall.
  const group = Object.values(VIEW_GROUP).find((g) => set.has(g));
  if (group) defs.set("read_view", {
    group,
    label: () => "Leser utvalget",
    tool: {
      name: "read_view",
      description: "Henter nøyaktig de markerte radene, ellers treffene i brukerens aktive liste, i skjermens rekkefølge. Inntil 100 om gangen. Bruk nextOffset for neste side. unavailable er antall utilgjengelige rader på denne siden. Eksterne kilder gir kun external_id.",
      input_schema: { type: "object", properties: { offset: { ...int, minimum: 0 } }, additionalProperties: false },
    },
    run: (ctx, input) => readView(ctx, set, input.offset ?? 0),
  });
  // Servertverktøy først, slik at cache-breakpointet kan ligge på siste klientverktøy
  const tools: (ClaudeTool | ServerTool)[] = [];
  if (set.has("web")) tools.push({ type: "web_search_20260209", name: "web_search", max_uses: 5 });
  tools.push(...[...defs.values()].map((d) => ({ ...d.tool })));
  return { tools, defs };
}

export function toolLabel(defs: Map<string, ToolDef>, name: string, input: unknown): string {
  if (name === "web_search") return `Søker på nettet${(input as { query?: string })?.query ? ` etter «${truncate(String((input as { query?: string }).query), 60)}»` : ""}`;
  const d = defs.get(name);
  try {
    return d ? d.label(input ?? {}) : name;
  } catch {
    return name;
  }
}

export async function executeTool(ctx: ToolContext, defs: Map<string, ToolDef>, name: string, input: unknown): Promise<ToolOutcome> {
  const def = defs.get(name);
  if (!def) return { content: `Ukjent eller ikke tillatt verktøy: ${name}`, summary: "Ukjent verktøy", isError: true };
  try {
    return await def.run(ctx, (input ?? {}) as Record<string, unknown>);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const zodIssues = (err as { issues?: { path: (string | number)[]; message: string }[] }).issues;
    const detail = zodIssues ? zodIssues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : msg;
    return { content: `Feil: ${detail}`, summary: truncate(detail, 120), isError: true };
  }
}

/** Finn scope (eiendom/bygg) for agenten */
export async function resolveScope(env: Env, agent: AgentRow): Promise<{ property_id: string | null; building_id: string | null; label: string | null }> {
  if (agent.scope_type === "building" && agent.scope_id) {
    const b = await first<{ property_id: string; name: string }>(env.DB, `SELECT property_id, name FROM buildings WHERE id = ? AND org_id = ?`, agent.scope_id, agent.org_id);
    if (b) return { property_id: b.property_id, building_id: agent.scope_id, label: `bygget «${b.name}» (id ${agent.scope_id})` };
  }
  if (agent.scope_type === "property" && agent.scope_id) {
    const p = await first<{ name: string }>(env.DB, `SELECT name FROM properties WHERE id = ? AND org_id = ?`, agent.scope_id, agent.org_id);
    if (p) return { property_id: agent.scope_id, building_id: null, label: `eiendommen «${p.name}» (id ${agent.scope_id})` };
  }
  return { property_id: null, building_id: null, label: null };
}

