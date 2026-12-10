import type { Env, SessionUser } from "../env";
import { nextRunAt } from "../agent/schedule";
import { AGENT_TEMPLATES } from "../agent/templates";
import { activityStatement } from "../lib/activity";
import { hasPaidAccess } from "../lib/billing";
import { first, insert } from "../lib/db";
import { badRequest, notFound } from "../lib/http";
import { newId, now, parseJson } from "../lib/util";
import { parseOrgModules } from "../../shared/modules";
import { FOCUS_LABEL, type Focus } from "../../shared/focus";
import type { Findings, Showcase, ShowcaseIdea } from "../../shared/types";
import { orgFindings } from "./findings";
import { orgFocus } from "./focus";
import { logFunnel } from "./funnel";

/** Det første bygget uten abonnement er gratis opp til denne kostnaden hos Anthropic, i øre */
export const GIFT_COST_ORE = 1000;
/** Kjøringen stoppes her selv om siden ikke er ferdig, så en løpsk kjøring ikke blir dyr */
const GIFT_HARD_STOP_ORE = 1500;

const PAGE_RULES =
  "Hent alt med plank.query, så siden holder seg oppdatert. Ikke finn på navn, datoer eller tall. Vis en kort setning når noe mangler. Følg stilen under «Sider». Legg siden i sidemenyen.";

const page = (key: string, title: string, pitch: string, order: string): ShowcaseIdea => ({ key, title, pitch, prompt: `${order} ${PAGE_RULES}`, kind: "page" });

export const n = (count: number, one: string, many: string) => `${count.toLocaleString("nb-NO")} ${count === 1 ? one : many}`;

/** NS 3451-gruppen midt i en setning. Forkortelser beholder store bokstaver. */
export const system = (label: string) => (label === label.toUpperCase() ? label : label.toLowerCase());

/** Forslagene i studioet, med kundens egne tall og navn */
export function ideasFor(focus: Focus, f: Findings, utleie: boolean): ShowcaseIdea[] {
  const building = f.sample.building ? `«${f.sample.building}»` : "hvert bygg";
  const suppliers: ShowcaseIdea = {
    key: "leverandorer",
    title: "Leverandører",
    pitch: f.supplierCount > 0 ? `${n(f.supplierCount, "firma", "firma")} fra dokumentene, med kontaktinfo og hva de har levert` : "Firmaene i dokumentene, med hva de har levert",
    prompt: null,
    kind: "instant",
  };
  const gaps = page(
    "mangler",
    "Hva mangler i dokumentasjonen",
    f.missing.length ? `Ingen dokumenter for ${f.missing.slice(0, 2).map(system).join(" og ")} ennå. Se hele bildet per bygg.` : "Dokumentasjonen per bygg mot NS 3451, med hullene øverst",
    "Lag en side som viser FDV-dokumentasjonen per bygg mot NS 3451 hovedgruppene (2 Bygning, 3 VVS, 4 Elkraft, 5 Tele og automatisering, 6 Andre installasjoner). Hent documents.list og bruk ns3451 og kind. Vis hver gruppe som dekket eller mangler, med de mest alvorlige hullene øverst (brann, el, heis).",
  );
  const service = page(
    "serviceplan",
    "Serviceplan for 12 måneder",
    f.serviceIntervals > 0 ? `${n(f.serviceIntervals, "dokument", "dokumenter")} har serviceintervall. Se hva som skal gjøres måned for måned.` : "Hva som skal gjøres måned for måned, fra komponentene og dokumentene",
    "Lag en servicekalender for de neste 12 månedene. Hent components.list (next_service_at, service_interval_months, last_service_at) og documents.list (extracted.service_interval_months, extracted.component). Grupper per måned, med forfalt øverst. Klikk på en rad åpner komponenten eller dokumentet.",
  );

  if (focus === "compliance") {
    return [
      page(
        "kontrollregister",
        "Kontrollregister",
        `${n(f.kinds.filter((k) => k.kind === "kontroll" || k.kind === "sertifikat").reduce((s, k) => s + k.documents, 0), "kontroll og sertifikat", "kontroller og sertifikater")} samlet per bygg og anlegg`,
        "Lag et kontrollregister: alle dokumenter av typen kontroll og sertifikat, gruppert per bygg og anlegg (NS 3451). Hent documents.list med kind kontroll og sertifikat. Vis dato, hva som er kontrollert og hovedfunnet fra summary. Nyeste først innen hvert anlegg.",
      ),
      page(
        "avvik",
        "Avvik fra kontrollene",
        "Funnene i kontrollrapportene, gjort om til oppgaver du kan lukke",
        "Lag en side som finner avvik og anmerkninger i kontrollrapportene. Hent documents.list med kind kontroll og bruk summary og extracted. List hvert funn med bygg, anlegg og dokument. Hver rad har en knapp «Lag oppgave» som kaller plank.action('tasks.create', {title, description, type: 'avvik', building_id}). Vis åpne avvik (tasks.list type avvik) øverst.",
      ),
      gaps,
      page(
        "kontrollkalender",
        "Kontrollkalender",
        "Når brann, el, heis og sprinkler skal kontrolleres neste gang",
        "Lag en kontrollkalender. Hent documents.list med kind kontroll og sertifikat og components.list. Finn siste kontrolldato per anlegg (brannalarm, sprinkler, nødlys, el-anlegg, heis, ventilasjon) og regn ut neste ut fra lovpålagt eller oppgitt intervall. Skriv hvor intervallet kommer fra. Forfalt øverst.",
      ),
      page(
        "tilsynsmappe",
        "Tilsynsmappe",
        "Én side du kan vise tilsynet: anlegg, siste kontroll og dokumentasjonen",
        "Lag en tilsynsmappe som kan skrives ut: per bygg, hvert sikkerhetsanlegg (brann, el, heis, sprinkler, nødlys) med siste kontroll, sertifikater og lenke til dokumentet. Øverst en kort status. Legg inn en utskriftsknapp og en utskriftsvennlig CSS.",
      ),
      { key: "agent", title: "Ukentlig kontroll av dokumentasjonen", pitch: "Agenten går gjennom nye dokumenter hver mandag og sender deg det som mangler", prompt: null, kind: "agent" },
    ];
  }

  if (focus === "utleie") {
    return [
      page(
        "byggkort",
        "Byggkort",
        `Én side for ${building} med dokumenter, kontroller og åpne saker, klar til å dele`,
        "Lag et byggkort: velg bygg øverst (portfolio.tree). For valgt bygg: nøkkeltall, dokumenter gruppert på type (documents.list building_id), siste kontroller, åpne oppgaver (tasks.list building_id) og service som forfaller (components.list building_id). Siden skal kunne deles med leietaker eller megler, så unngå interne notater når plank.context.shared er true.",
      ),
      page(
        "feilmelding",
        "Feilmeldingsskjema",
        "Leietakere melder feil, og det blir en oppgave på riktig bygg",
        "Lag et feilmeldingsskjema: velg bygg (portfolio.tree), beskriv feilen, hvor, og hvor alvorlig. Ved innsending kalles plank.action('tasks.create', {title, description, type: 'avvik', priority, building_id}). Under skjemaet: åpne feilmeldinger (tasks.list type avvik status open) for valgt bygg.",
      ),
      utleie
        ? { key: "pult", title: "Utleiepulten", pitch: "Leieforhold, restanser og hva som må gjøres i dag", prompt: null, kind: "instant" }
        : { key: "utleie", title: "Slå på utleie", pitch: "Enheter, leieforhold og en pult med det som haster i dag", prompt: null, kind: "instant" },
      service,
      suppliers,
      { key: "agent", title: "Månedlig vedlikeholdsrapport", pitch: "Agenten sjekker service som forfaller og sender deg en oppsummering", prompt: null, kind: "agent" },
    ];
  }

  if (focus === "styre") {
    return [
      page(
        "styrerapport",
        "Rapport til styremøtet",
        "Status for bygget på én side: saker, service, kontroller og nye dokumenter",
        "Lag en rapport til styremøtet som kan skrives ut: nøkkeltall, åpne saker (tasks.list), service som forfaller og er på overtid (components.list), siste kontroller (documents.list kind kontroll) og dokumenter som er kommet inn siste 30 dager. Øverst tre punkter styret bør ta stilling til, utledet fra dataene. Legg inn en utskriftsknapp.",
      ),
      page(
        "vedlikeholdsplan",
        "Vedlikeholdsplan for fem år",
        "Hva som må gjøres når, ut fra komponentene, tilstanden og dokumentene",
        "Lag en vedlikeholdsplan for de neste fem årene: hent components.list (condition, next_service_at, service_interval_months, installed_at) og documents.list (kind rapport, fdv). Grupper per år og bygningsdel. Marker TG2 og TG3. Skriv hvilket dokument hvert tiltak bygger på. Ikke finn på kostnader.",
      ),
      page(
        "overlevering",
        "Overlevering til nytt styre",
        "Alt det neste styret må vite: dokumenter, leverandører, frister og åpne saker",
        "Lag en overleveringsside for nytt styre: byggene, viktige dokumenter per type, leverandører (fra documents.list extracted.supplier), kontroller med neste frist, åpne oppgaver og service som forfaller. Kort og oversiktlig, med lenker til dokumentene.",
      ),
      page(
        "beboerinfo",
        "Beboerinformasjon",
        "Bruksanvisninger og serviceinfo beboerne kan slå opp selv",
        "Lag en side for beboerne: bruks- og vedlikeholdsanvisninger (documents.list kind brukermanual og fdv) gruppert etter rom og anlegg, med en kort forklaring per dokument fra summary. Siden skal tåle deling, så vis ikke interne oppgaver når plank.context.shared er true.",
      ),
      suppliers,
      { key: "agent", title: "Månedlig rapport til styret", pitch: "Agenten sjekker service og frister og sender styret en kort rapport", prompt: null, kind: "agent" },
    ];
  }

  return [
    service,
    page(
      "garantier",
      "Garantier og serviceavtaler",
      f.warranties.active > 0 ? `${n(f.warranties.active, "garanti gjelder", "garantier gjelder")}, ${n(f.warranties.expiring, "løper", "løper")} ut innen ett år` : "Hva som har garanti, hvor lenge, og hvem som leverte",
      "Lag en garantioversikt: hent documents.list og bruk extracted.warranty_until, extracted.component, extracted.supplier og extracted.installed_at, og components.list (warranty_until). Sorter etter utløp, med det som løper ut innen ett år øverst. Klikk åpner dokumentet.",
    ),
    suppliers,
    page(
      "komponentregister",
      "Komponentregister",
      f.components > 0 ? `${n(f.components, "komponent", "komponenter")} fra dokumentene, per bygg og system` : "Anlegg og produkter fra dokumentene, per bygg og system",
      "Lag et komponentregister: hent documents.list og components.list. Vis komponenter (extracted.component, manufacturer, model, supplier) gruppert per bygg og NS 3451 hovedgruppe, med lenke til dokumentasjonen. Marker komponenter uten bruks- og vedlikeholdsanvisning.",
    ),
    gaps,
    { key: "agent", title: "Månedlig vedlikeholdsrapport", pitch: "Agenten finner service som forfaller, lager oppgaver og sender deg en oppsummering", prompt: null, kind: "agent" },
  ];
}

/** Startspørsmål i agentpanelet, med det agentene fant */
export function promptsFor(focus: Focus, f: Findings): string[] {
  const building = f.sample.building;
  if (focus === "compliance") {
    return [
      "Hvilke kontroller er gjort, og hva fant de?",
      f.missing.length ? `Vi har ingen dokumenter for ${system(f.missing[0]!)}. Hva bør vi ha?` : "Hva mangler vi før et branntilsyn?",
      "Hvilke kontroller forfaller det neste halvåret?",
    ];
  }
  if (focus === "utleie") {
    return [
      building ? `Hva bør jeg vite om ${building} som utleier?` : "Hva bør jeg vite om byggene som utleier?",
      "Hvilke kontroller må være i orden når jeg leier ut?",
      "Hva bør fikses før neste leietaker flytter inn?",
    ];
  }
  if (focus === "styre") {
    return ["Hva bør styret ta opp på neste styremøte?", "Lag et utkast til vedlikeholdsplan for de neste fem årene", "Hva må et nytt styre vite om bygget?"];
  }
  return [
    f.sample.component ? `Når skal «${f.sample.component}» ha service, og hva skal gjøres?` : "Hvilke komponenter har service på overtid?",
    f.sample.supplier ? `Hva har ${f.sample.supplier} levert, og hvilke dokumenter har vi fra dem?` : "Hvilke leverandører går igjen i dokumentene?",
    "Hva bør jeg prioritere i vedlikeholdet denne måneden?",
  ];
}

interface OrgBilling {
  billing_status: string;
  gift_conversation_id: string | null;
  modules: string | null;
}

export async function showcase(env: Env, orgId: string): Promise<Showcase> {
  const focus = await orgFocus(env, orgId);
  const [findings, org, builder, pages] = await Promise.all([
    orgFindings(env, orgId, focus.focus),
    first<OrgBilling>(env.DB, `SELECT billing_status, gift_conversation_id, modules FROM orgs WHERE id = ?`, orgId),
    first<{ id: string }>(env.DB, `SELECT id FROM agents WHERE org_id = ? AND template = 'sidebygger' AND archived = 0 ORDER BY created_at LIMIT 1`, orgId),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM artifacts WHERE org_id = ?`, orgId),
  ]);
  const trial = !hasPaidAccess(org?.billing_status);
  const utleie = parseOrgModules(org?.modules).includes("utleie");
  return {
    ...focus,
    findings,
    ideas: ideasFor(focus.focus, findings, utleie),
    prompts: promptsFor(focus.focus, findings),
    trial,
    gift: { available: trial && !org?.gift_conversation_id, conversationId: org?.gift_conversation_id ?? null },
    builderAgentId: builder?.id ?? null,
    pages: pages?.n ?? 0,
    utleie,
  };
}

/** Sidebyggeren finnes ikke i nye organisasjoner. Den lages første gang noen bygger noe. */
async function builderAgent(env: Env, orgId: string, userId: string): Promise<string> {
  const existing = await first<{ id: string }>(env.DB, `SELECT id FROM agents WHERE org_id = ? AND template = 'sidebygger' AND archived = 0 ORDER BY created_at LIMIT 1`, orgId);
  if (existing) return existing.id;
  const tpl = AGENT_TEMPLATES.find((t) => t.key === "sidebygger")!;
  const id = newId("agt");
  const t = now();
  await insert(env.DB, "agents", {
    id,
    org_id: orgId,
    name: tpl.name,
    icon: tpl.icon,
    color: tpl.color,
    description: tpl.description,
    instructions: tpl.instructions,
    model: env.DEFAULT_MODEL || "claude-sonnet-5-5",
    effort: tpl.effort,
    tools: tpl.tools,
    scope_type: "org",
    notify_emails: [],
    template: tpl.key,
    created_by: userId,
    created_at: t,
    updated_at: t,
  }).run();
  return id;
}

/** Starter en bygging i en ny samtale. Den første uten abonnement er gratis. */
export async function startBuild(env: Env, orgId: string, user: SessionUser, opts: { key: string | null; detail: string }): Promise<{ conversationId: string; agentId: string; gift: boolean }> {
  const agentId = await builderAgent(env, orgId, user.id);
  const agent = await first<{ model: string }>(env.DB, `SELECT model FROM agents WHERE id = ?`, agentId);
  const id = newId("cnv");
  const t = now();
  await env.DB.prepare(`INSERT INTO conversations (id, org_id, agent_id, user_id, title, model, source, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, 'chat', ?, ?)`)
    .bind(id, orgId, agentId, user.id, agent?.model ?? "claude-sonnet-5-5", t, t)
    .run();
  const org = await first<{ billing_status: string }>(env.DB, `SELECT billing_status FROM orgs WHERE id = ?`, orgId);
  let gift = false;
  if (!hasPaidAccess(org?.billing_status)) {
    const claim = await env.DB.prepare(`UPDATE orgs SET gift_conversation_id = ? WHERE id = ? AND gift_conversation_id IS NULL`).bind(id, orgId).run();
    gift = Boolean(claim.meta.changes);
    // Gaven bygger med Sonnet, så taket holder
    if (gift && !/sonnet/i.test(agent?.model ?? "")) await env.DB.prepare(`UPDATE conversations SET model = 'claude-sonnet-5-5' WHERE id = ?`).bind(id).run();
  }
  await logFunnel(env, orgId, "build_started", { userId: user.id, detail: `${opts.key ?? "egen"}${gift ? " (gratis)" : ""}: ${opts.detail}` });
  return { conversationId: id, agentId, gift };
}

/** Kostnad som gjenstår i gaven for denne samtalen, i øre. null når turen ikke er gratis. */
export async function giftBudget(env: Env, orgId: string, conversationId: string): Promise<number | null> {
  const org = await first<{ billing_status: string; gift_conversation_id: string | null }>(env.DB, `SELECT billing_status, gift_conversation_id FROM orgs WHERE id = ?`, orgId);
  if (!org || hasPaidAccess(org.billing_status) || org.gift_conversation_id !== conversationId) return null;
  const used = await first<{ cost: number }>(env.DB, `SELECT COALESCE(SUM(cost_ore), 0) AS cost FROM usage_ledger WHERE org_id = ? AND source = 'gift'`, orgId);
  const spent = used?.cost ?? 0;
  if (spent >= GIFT_COST_ORE) return null;
  return GIFT_HARD_STOP_ORE - spent;
}

/** Slår på den planlagte agenten som passer bruksområdet, med brukeren på varslingslisten */
export async function enableFocusAgent(env: Env, orgId: string, user: SessionUser): Promise<{ agentId: string; name: string }> {
  const focus = (await orgFocus(env, orgId)).focus;
  const key = focus === "compliance" ? "dokumentkontroll" : "vedlikeholdsplan";
  const tpl = AGENT_TEMPLATES.find((t) => t.key === key)!;
  const schedule = focus === "compliance" ? (tpl.schedule ?? "weekly:1@07:00") : (tpl.schedule ?? "monthly:1@07:00");
  const prompt =
    focus === "styre"
      ? "Finn service og kontroller som forfaller de neste 60 dagene eller er på overtid, og nye dokumenter siste måned. Opprett vedlikeholdsoppgaver der det mangler, og send en kort rapport til styret på e-post til varslingsmottakerne: tre ting styret bør ta stilling til, deretter detaljene."
      : (tpl.schedule_prompt ?? null);
  let agent = await first<{ id: string; name: string; notify_emails: string | null }>(
    env.DB,
    `SELECT id, name, notify_emails FROM agents WHERE org_id = ? AND template = ? AND archived = 0 ORDER BY created_at LIMIT 1`,
    orgId,
    key,
  );
  const t = now();
  if (!agent) {
    const id = newId("agt");
    await insert(env.DB, "agents", {
      id,
      org_id: orgId,
      name: tpl.name,
      icon: tpl.icon,
      color: tpl.color,
      description: tpl.description,
      instructions: tpl.instructions,
      model: env.DEFAULT_MODEL || "claude-sonnet-5-5",
      effort: tpl.effort,
      tools: [...new Set([...tpl.tools, "email" as const])],
      scope_type: "org",
      notify_emails: [],
      template: tpl.key,
      created_by: user.id,
      created_at: t,
      updated_at: t,
    }).run();
    agent = { id, name: tpl.name, notify_emails: "[]" };
  }
  const emails = [...new Set([...parseJson<string[]>(agent.notify_emails, []), user.email.toLowerCase()])];
  const tools = parseJson<string[]>((await first<{ tools: string }>(env.DB, `SELECT tools FROM agents WHERE id = ?`, agent.id))?.tools ?? "[]", []);
  await env.DB.batch([
    env.DB.prepare(`UPDATE agents SET schedule = ?, schedule_prompt = ?, notify_emails = ?, tools = ?, next_run_at = ?, updated_at = ? WHERE id = ? AND org_id = ?`).bind(
      schedule,
      prompt,
      JSON.stringify(emails),
      JSON.stringify([...new Set([...tools, "email"])]),
      nextRunAt(schedule, t),
      t,
      agent.id,
      orgId,
    ),
    activityStatement(env, {
      orgId,
      actor: { type: "user", id: user.id, name: user.name ?? user.email },
      action: "agent.scheduled",
      entityType: "agent",
      entityId: agent.id,
      summary: `Satte «${agent.name}» til å jobbe av seg selv`,
    }),
  ]);
  return { agentId: agent.id, name: agent.name };
}

export async function setFocus(env: Env, orgId: string, user: SessionUser, focus: Focus): Promise<void> {
  const org = await first<{ modules: string | null }>(env.DB, `SELECT modules FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Organisasjonen");
  const stmts = [env.DB.prepare(`UPDATE orgs SET focus = ? WHERE id = ?`).bind(focus, orgId)];
  // Den som sier utleie, skal se utleie i menyen
  const modules = parseOrgModules(org.modules);
  if (focus === "utleie" && !modules.includes("utleie")) stmts.push(env.DB.prepare(`UPDATE orgs SET modules = ? WHERE id = ?`).bind(JSON.stringify([...modules, "utleie"]), orgId));
  stmts.push(
    activityStatement(env, {
      orgId,
      actor: { type: "user", id: user.id, name: user.name ?? user.email },
      action: "org.focus",
      entityType: "org",
      entityId: orgId,
      summary: `Valgte bruksområde: ${FOCUS_LABEL[focus].toLowerCase()}`,
    }),
  );
  await env.DB.batch(stmts);
  await logFunnel(env, orgId, "focus_set", { userId: user.id, detail: focus });
}

export async function enableUtleie(env: Env, orgId: string): Promise<void> {
  const org = await first<{ modules: string | null }>(env.DB, `SELECT modules FROM orgs WHERE id = ?`, orgId);
  if (!org) throw badRequest("Fant ikke organisasjonen");
  const modules = parseOrgModules(org.modules);
  if (!modules.includes("utleie")) await env.DB.prepare(`UPDATE orgs SET modules = ? WHERE id = ?`).bind(JSON.stringify([...modules, "utleie"]), orgId).run();
}
