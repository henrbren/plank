// Delte typer mellom Worker (API) og React-appen.

import type { OrgModule } from "./modules";
import type { Focus } from "./focus";

export type { OrgModule };

export type Role = "owner" | "admin" | "member";

/** Flytting fra Næringsmappa (lite.laft.io) */
export type LegacyStatus = "new" | "queued" | "creating" | "created" | "existing" | "skipped" | "error";

export interface LegacyCustomer {
  orgNr: string;
  name: string | null;
  orgForm: string | null;
  /** Bygg koblet i Næringsmappa, ifølge boligmappa-ms */
  linkedBuildings: number;
  /** Dokumenter boligmappa-ms har overført til LAFT */
  laftDocuments: number;
  contactEmail: string | null;
  contactName: string | null;
  status: LegacyStatus;
  orgId: string | null;
  error: string | null;
  updatedAt: number;
  claimed: boolean;
  members: number;
  buildings: number;
  documents: number;
  importStatus: string | null;
}

/** Sameier og borettslag (merkevaren sameie) i plattformadmin */
export interface AdminSameie {
  orgId: string;
  name: string;
  orgNr: string | null;
  createdAt: number;
  fromNaeringsmappa: boolean;
  claimed: boolean;
  members: number;
  buildings: number;
  /** Bygg med bygningsnummer som ennå ikke har Boligmappa-nummer */
  waiting: number;
  /** Bygg Plank kjenner fra Boligmappa og tilgangslistene */
  boligmappaBuildings: number;
  documents: number;
  importStatus: string | null;
  grantsCheckedAt: number | null;
}

export interface SameieSetupBuilding {
  number: string;
  address: string | null;
  boligmappaNumber: string | null;
  status: "created" | "existing" | "skipped";
  note: string | null;
}

export interface SameieSetupResult {
  orgId: string;
  name: string;
  created: boolean;
  buildings: SameieSetupBuilding[];
  boligmappa: "started" | "refreshed" | "off";
}

// ─── Plattformadmin ──────────────────────────────────────────────────────────

export interface AdminOrg {
  id: string;
  name: string;
  created_at: number;
  org_nr: string | null;
  brand: string | null;
  legacy_source: string | null;
  claimed_at: number | null;
  suspended_at: number | null;
  suspended_reason: string | null;
  billing_status: BillingStatus;
  plan: PlanId;
  building_limit: number;
  effective_limit: number;
  billing_note: string | null;
  stripe_subscription_id: string | null;
  spend_limit_ore: number | null;
  /** Kommune, fylke eller statlig (fra Brønnøysund). null før det er slått opp. */
  public_sector: number | null;
  quote_requested_at: number | null;
  included_ore: number;
  members: number;
  owners: number;
  properties: number;
  buildings: number;
  documents: number;
  owner_email: string | null;
  owner_name: string | null;
  last_activity_at: number | null;
  last_login_at: number | null;
  month_cost_ore: number;
  month_billed_ore: number;
  month_trial_ore: number;
  credit_ore: number;
  credit_drawn_ore: number;
}

export interface AdminTotals {
  orgs: number;
  users: number;
  buildings: number;
  properties: number;
  paying: number;
  cost_ore: number;
  billed_ore: number;
}

export interface AdminMember {
  user_id: string;
  email: string;
  name: string | null;
  role: Role;
  created_at: number;
  last_login_at: number | null;
  blocked_at: number | null;
}

export interface AdminCreditGrant {
  id: string;
  pack_id: string;
  credit_ore: number;
  remaining_ore: number;
  price_ore: number;
  purchased_at: number;
  expires_at: number;
}

export interface AdminActivity {
  id: string;
  actor_name: string | null;
  actor_type: string;
  action: string;
  summary: string | null;
  created_at: number;
}

export interface AdminOrgDetail {
  org: AdminOrg;
  members: AdminMember[];
  properties: { id: string; name: string; city: string | null; address: string | null; buildings: number }[];
  buildings: { id: string; name: string; building_type: string | null; gross_area: number | null; year_built: number | null; property_name: string; city: string | null }[];
  documents: { status: string; n: number }[];
  boligmappa: { status: string; phase: string | null; auto_import: boolean; error: string | null; updated_at: number | null } | null;
  credits: AdminCreditGrant[];
  activity: AdminActivity[];
  log: AdminLogEntry[];
  /** Medlemmene hentes fra denne, og disse henter medlemmer herfra */
  link: { from: { id: string; name: string } | null; to: { id: string; name: string }[] };
}

export interface AdminUser {
  id: string;
  email: string;
  name: string | null;
  vipps_name: string | null;
  created_at: number;
  blocked_at: number | null;
  blocked_reason: string | null;
  last_login_at: number | null;
  sessions: number;
  orgs: number;
  /** Organisasjonene (i listen over brukere) */
  org_list?: { id: string; name: string; role: Role }[];
  platform_admin: boolean;
}

export interface AdminUserDetail {
  user: AdminUser;
  memberships: { org_id: string; org_name: string; role: Role; can_edit: boolean; scope: string; expires_at: number | null; created_at: number }[];
  sessions: AdminSession[];
  laft: { server_name: string | null; email: string | null; role: string | null; area_name: string | null; status: string; updated_at: number }[];
  log: AdminLogEntry[];
}

export interface AdminLogEntry {
  id: string;
  admin_email: string;
  action: string;
  org_id: string | null;
  org_name: string | null;
  target_type: string | null;
  target_id: string | null;
  summary: string;
  created_at: number;
}

/** Hvordan økten ble startet. Eldre økter har ingen metode. */
export type SessionMethod = "lenke" | "demo" | "laft" | "vipps" | "admin" | "hjelp";

export interface AdminSession {
  id: string;
  user_id: string;
  user_email: string;
  user_name: string | null;
  platform_admin: boolean;
  method: SessionMethod | null;
  ip: string | null;
  user_agent: string | null;
  created_at: number;
  last_seen_at: number | null;
  expires_at: number;
  impersonator_email: string | null;
  /** Økten du selv bruker nå */
  current: boolean;
}

export interface AdminSecurity {
  stats: {
    sessions: number;
    users: number;
    logins_24h: number;
    impersonations: number;
    blocked_users: number;
    suspended_orgs: number;
    throttled_24h: number;
    public_shares: number;
  };
  sessions: AdminSession[];
  /** Grenser for forsøk (innlogging, oppslag, delte lenker) siste døgn, mest brukt først */
  throttles: { kind: string; subject: string; n: number; last_at: number }[];
  /** E-poster som har bedt om mange innloggingslenker siste døgn */
  link_requests: { email: string; n: number; used: number; last_at: number }[];
  admins: { email: string; user_id: string | null; name: string | null; last_login_at: number | null; sessions: number }[];
  blocked: { id: string; email: string; name: string | null; blocked_at: number; blocked_reason: string | null }[];
  suspended: { id: string; name: string; suspended_at: number; suspended_reason: string | null }[];
}

export type AdminShareKind = "document" | "folder" | "artifact";

export interface AdminShare {
  kind: AdminShareKind;
  id: string;
  title: string;
  mode: Exclude<ShareMode, "off">;
  org_id: string;
  org_name: string;
  place: string | null;
  updated_at: number | null;
}

export interface AdminAccessRequest {
  id: string;
  kind: "org" | "kommune";
  org_nr: string;
  org_name: string | null;
  brand: string;
  email: string;
  name: string;
  user_id: string | null;
  ip: string | null;
  status: "pending" | "approving" | "approved" | "rejected";
  ms_error: string | null;
  decision_note: string | null;
  decided_by: string | null;
  decided_at: number | null;
  org_id: string | null;
  created_at: number;
  /** Siste kampanje virksomheten fikk e-post fra før forespørselen */
  campaign_id: string | null;
  campaign_name: string | null;
  campaign_clicked: number | null;
  /** Privat (gmail o.l.), på virksomhetens eget domene, eller et annet firmadomene */
  email_kind: "privat" | "virksomhet" | "annet";
  work_email_asked_at: number | null;
  /** Står på «Kunder fra før» (LAFT-kunde) */
  laft_customer: boolean;
  /** Treff i salgskontaktene: e-posten (kilde), eller navnet blant kontaktene for org.nr-et */
  crm: { match: "email" | "name"; source: string; name: string | null } | null;
  /** Brukere i organisasjonen med samme org.nr hos oss nå */
  org_members: number;
}

export interface AdminOps {
  pulses: { cron: number | null; queue: number | null };
  imports: { org_id: string; org_name: string; status: string; phase: string | null; auto_import: boolean; fail_count: number; error: string | null; updated_at: number | null }[];
  documents: { processing: number; oldest_processing_at: number | null; stuck: number; errors: number; errors_week: number };
  processing_by_org: { org_id: string; org_name: string; n: number; oldest: number }[];
  document_errors: { id: string; org_id: string; org_name: string; title: string; error: string | null; updated_at: number }[];
  download_errors: { error: string; n: number }[];
  agents: { done: number; error: number; running: number; stuck: number };
  agent_errors: { id: string; org_id: string; org_name: string; agent_name: string; error: string | null; started_at: number }[];
  invoice_errors: { id: string; org_id: string; org_name: string; status: string; error: string | null; billed_ore: number; created_at: number }[];
  legacy: Record<string, number>;
  file_purges: number;
}

export interface AdminUsage {
  days: number;
  since: number;
  totals: { cost_ore: number; billed_ore: number; billable_ore: number; calls: number };
  daily: { day: string; cost_ore: number; billed_ore: number; calls: number }[];
  models: { model: string; cost_ore: number; calls: number; input_tokens: number; output_tokens: number }[];
  sources: { source: string; cost_ore: number; calls: number }[];
  orgs: { org_id: string; org_name: string; cost_ore: number; billed_ore: number; billable_ore: number; calls: number }[];
}

export interface User {
  id: string;
  email: string;
  name: string | null;
}

export interface OrgSummary {
  id: string;
  name: string;
  role: Role;
  /** false = lesetilgang */
  can_edit: boolean;
  /** true = bare utvalgte eiendommer/bygg */
  limited: boolean;
  /** Siste dag med tilgang (YYYY-MM-DD), eller null */
  expires_on: string | null;
  /** E-post når Boligmappa senere får nye dokumenter */
  bm_notify: boolean;
  /** Plattformadmin ser arbeidsflaten med lesetilgang uten å være medlem */
  support?: boolean;
  /** Kontoen er stengt av Plank */
  suspended?: boolean;
  /** Stengt fordi kunden allerede er kunde hos LAFT (bruker LAFT Kommune) */
  laft_customer?: boolean;
}

export interface Me {
  user: User;
  orgs: OrgSummary[];
  /** Leverandørfirmaene brukeren jobber for */
  suppliers?: { id: string; name: string }[];
  platformAdmin?: boolean;
  /** Plattformadmin som er logget inn som brukeren («logg inn som») */
  impersonator?: { email: string; name: string | null } | null;
  /** Organisasjoner brukeren kan bli med i via e-postdomenet sitt */
  joinable?: JoinableOrg[];
  /** E-postdomenet er godkjent et sted, men adressen er ikke bekreftet med en innloggingslenke ennå */
  joinNeedsVerifiedEmail?: boolean;
}

export type BillingStatus = "none" | "demo" | "active" | "past_due" | "canceled";

export type PlanId = "basis" | "standard" | "pro" | "kommune";

export type BillingInterval = "month" | "year";

/** Beløp er i kroner inkl. mva. includedAiNok er AI-bruken som følger med hver måned, også med årlig betaling. */
export interface Plan {
  id: PlanId;
  name: string;
  priceNok: number;
  /** Pris for ett år betalt på forskudd */
  yearNok: number;
  includedAiNok: number;
  buildings: number;
  blurb: string;
  /** Pris etter avtale. Kan ikke kjøpes i appen, plattformadmin slår den på. Prisfeltene er 0. */
  byAgreement?: true;
}

/** Rekkefølgen er rang: lavere indeks er en mindre pakke. Nye organisasjoner starter på standard. */
export const PLANS: Record<PlanId, Plan> = {
  basis: { id: "basis", name: "Basis", priceNok: 290, yearNok: 2988, includedAiNok: 50, buildings: 3, blurb: "For den som starter med noen få bygg." },
  standard: { id: "standard", name: "Standard", priceNok: 990, yearNok: 10188, includedAiNok: 300, buildings: 10, blurb: "For forvaltere som vil i gang med noen få bygg." },
  pro: { id: "pro", name: "Pro", priceNok: 3000, yearNok: 31080, includedAiNok: 1200, buildings: 50, blurb: "For porteføljer der agentene jobber hver dag." },
  kommune: {
    id: "kommune",
    name: "Kommune",
    priceNok: 0,
    yearNok: 0,
    includedAiNok: 5000,
    buildings: 10000,
    blurb: "For kommuner, fylker og kommunale foretak med hele bygningsmassen.",
    byAgreement: true,
  },
};

export const PLAN_IDS = Object.keys(PLANS) as PlanId[];
/** Planene som kan kjøpes i appen med kort eller faktura */
export const SELF_SERVE_PLAN_IDS = PLAN_IDS.filter((id) => !PLANS[id].byAgreement);
export type SelfServePlanId = Exclude<PlanId, "kommune">;

/** Kommunepakken: det kunden får, vist på forsiden og under Abonnement */
export const KOMMUNE_FEATURES = [
  "Alle kommunens bygg og eiendommer",
  "Overføring av byggene og dokumentene fra Boligmappa",
  "Faktura med 30 dagers frist og deres referanse",
  "Ansatte logger inn med kommunens e-postadresse",
  "Databehandleravtale og sammendrag av ROS-analysen",
  "Oppstart og opplæring for driftsavdelingen",
];

export function planOf(id: string | null | undefined): Plan {
  return PLANS[id as PlanId] ?? PLANS.standard;
}

/** Det årlig betaling tilsvarer per måned */
export const yearMonthlyNok = (plan: Plan) => Math.round(plan.yearNok / 12);
/** Kroner spart i året med årlig betaling */
export const yearSavingNok = (plan: Plan) => plan.priceNok * 12 - plan.yearNok;
/** Laveste besparelse i hele prosent, så «spar X %» stemmer for alle planene */
export const YEAR_SAVING_PCT = Math.min(...SELF_SERVE_PLAN_IDS.map((id) => PLANS[id]).map((p) => Math.round((yearSavingNok(p) / (p.priceNok * 12)) * 100)));

export interface BillingInfo {
  status: BillingStatus;
  plan: PlanId;
  /** Abonnementet er gitt uten Stripe (avtalt med LAFT). AI-bruk faktureres ikke. */
  managed: boolean;
  /** Kunden finnes i Stripe, så betalingsportalen kan åpnes */
  portal: boolean;
  /** Effektiv byggkvote: planens bygg, eller høyere hvis den er avtalt */
  building_limit: number;
  building_count: number;
  stripe_ready: boolean;
  /** Planer som har pris i Stripe og kan velges */
  plans_available: PlanId[];
  /** Planer som også kan betales årlig */
  yearly_available: PlanId[];
  interval: BillingInterval;
  /** Betales med faktura (30 dager) i stedet for kort */
  invoiced: boolean;
  /** Kommuner og andre offentlige virksomheter kan velge faktura */
  invoice_allowed: boolean;
  /** Når noen i organisasjonen ba om tilbud på kommunepakken */
  quote_requested_at: number | null;
  note: string | null;
  /** Øvre grense for ekstra bruk per måned, i øre inkl. mva. null = ubegrenset. */
  spend_limit_ore: number | null;
  /** Når inkludert bruk nullstilles (starten av neste måned) */
  resets_at: number;
  usage: UsageMonth;
  /** Prøve uten abonnement. null når organisasjonen betaler, har avtale eller er demo. */
  free: FreeAllowance | null;
}

/** Ett klikk fra nettleseren. Punktene er andeler (0–1) av elementet og vinduet. */
export interface ClickInput {
  path: string;
  selector: string | null;
  label: string | null;
  rx: number | null;
  ry: number | null;
  vx: number;
  vy: number;
}

/** Klikkart for plattformadmin: klikk på én side de siste 30 dagene */
export interface ClickMap {
  path: string;
  since: number;
  total: number;
  spots: { selector: string | null; label: string | null; n: number; rx: number | null; ry: number | null; vx: number; vy: number }[];
  pages: { path: string; n: number }[];
  users: { id: string; email: string; n: number }[];
}

/** Én sidevisning fra nettleseren. at er nettleserens klokke i ms. */
export interface PageViewInput {
  path: string;
  session: string;
  at: number;
}

/** Ett steg i stitreet: hvor mange økter som kom hit, og hvor mange som sluttet her */
export interface FlowNode {
  path: string;
  n: number;
  exits: number;
  /** De vanligste neste sidene. Resten er samlet i other. */
  children: FlowNode[];
  other: number;
}

/** Adferdsanalyse for plattformadmin */
export interface AdminBehavior {
  since: number;
  days: number;
  orgId: string | null;
  totals: { sessions: number; users: number; views: number; orgs: number };
  daily: { day: string; sessions: number; users: number }[];
  /** Startsidene, med stiene videre (inntil 6 steg) */
  flow: FlowNode[];
  pages: { path: string; views: number; sessions: number; entrances: number; exits: number; avg_ms: number | null }[];
  clicks: { path: string; label: string; n: number }[];
  orgs: { id: string; name: string; sessions: number; users: number }[];
  /** Salgstrakten: organisasjoner som har nådd hvert steg i perioden */
  funnel: { step: FunnelStep; orgs: number }[];
  /** Organisasjoner per bruksområde, valgt eller gjettet */
  focus: { focus: string; orgs: number; chosen: number }[];
}

/** Det som er gratis før abonnementet er startet. AI-bruken er totalt, ikke per måned. */
export interface FreeAllowance {
  /** Agenter og chat, i øre inkl. mva */
  ai_used_ore: number;
  ai_limit_ore: number;
  /** Dokumenter AI har lest, opptil grensen */
  documents_read: number;
  documents_limit: number;
  /** Lagret, men AI leser dem først når abonnementet er startet */
  documents_waiting: number;
  /** Flyttet fra Næringsmappa og ikke overtatt ennå. Da leses ingen dokumenter. */
  unclaimed: boolean;
}

/** AI-bruk per dag denne måneden, i øre inkl. mva, fordelt på hva som brukte den */
export interface UsageDay {
  day: string;
  chat: number;
  schedule: number;
  document: number;
}

/** Forhåndskjøpte AI-kreditter. creditNok er bruken man får, priceNok er det man betaler. Begge inkl. mva. */
export interface CreditPack {
  id: string;
  creditNok: number;
  priceNok: number;
}

export const CREDIT_PACKS: CreditPack[] = [
  { id: "1000", creditNok: 1000, priceNok: 1000 },
  { id: "3000", creditNok: 3000, priceNok: 2700 },
  { id: "10000", creditNok: 10000, priceNok: 8500 },
];

export function creditPack(id: string): CreditPack | undefined {
  return CREDIT_PACKS.find((p) => p.id === id);
}

/**
 * AI-bruk denne måneden. billedOre er målt bruk inkl. mva. invoiceOre er det som går over inkludert
 * bruk og kreditter, begrenset av månedsgrensen. paused betyr at grensen er nådd og AI er stoppet.
 */
export interface UsageMonth {
  costOre: number;
  billedOre: number;
  includedOre: number;
  invoiceOre: number;
  /** Bruk utover inkludert og kreditter, før grensen. Det er dette grensen måles mot. */
  extraOre: number;
  /** Trukket fra kredittene denne måneden */
  creditUsedOre: number;
  limitOre: number | null;
  paused: boolean;
  pendingOre: number;
  trialOre: number;
  markupPercent: number;
  /** Ubrukte kreditter som fortsatt er gyldige. */
  creditOre: number;
  /** Tidligste utløp blant kredittene som er igjen. */
  creditExpiresAt: number | null;
}

/** Lett status for «neste steg». Holder onboarding i gang til portefølje, spørsmål og betaling er gjort. */
export interface Activation {
  properties: number;
  /** Første eiendom, brukes når byggene mangler og neste steg er å legge inn et bygg der. */
  firstPropertyId: string | null;
  buildings: number;
  documents: number;
  talked: boolean;
  serviceOverdue: number;
  /** Eldste komponent med service på overtid. Brukes når det bare er én. */
  serviceComponentId: string | null;
  billing: BillingStatus;
  stripeReady: boolean;
  /** Prøvebruk denne måneden, inkl. mva. Faktureres ikke. */
  monthUsageOre: number;
  /** Beløp inkl. mva som ligger til neste faktura. Prøvebruk er ikke med. */
  monthInvoiceOre: number;
  boligmappa: {
    configured: boolean;
    connected: boolean;
    status: string;
    cachedBuildings: number;
    pendingImport: number;
  };
}

// ─── Portefølje ───────────────────────────────────────────────────────────────

export interface Property {
  id: string;
  name: string;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  municipality: string | null;
  gnr: string | null;
  bnr: string | null;
  description: string | null;
  has_image: boolean;
  created_at: number;
  updated_at: number;
}

/** Ett punkt på eiendomskartet. lat/lon er null til adressen er funnet. */
export interface PropertyMapPoint {
  id: string;
  name: string;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  /** Adressen er hentet fra et bygg fordi eiendommen selv ikke har noen. */
  address_from: "property" | "building" | null;
  building_count: number;
  lat: number | null;
  lon: number | null;
  /** ok = treff, miss = ikke i matrikkelen, none = ingen adresse, pending = ikke slått opp ennå */
  geo: "ok" | "miss" | "none" | "pending";
}

export interface PropertyMap {
  points: PropertyMapPoint[];
  /** Flere adresser venter. Klienten kan hente på nytt. */
  pending: boolean;
  warning: string | null;
}

export interface Building {
  id: string;
  property_id: string;
  name: string;
  building_number: string | null;
  boligmappa_number?: string | null;
  building_type: string | null;
  year_built: number | null;
  gross_area: number | null;
  description: string | null;
  ifc_guid: string | null;
  has_image: boolean;
  /** «vert:id» når bygget er hentet fra LAFT */
  laft_ref?: string | null;
  created_at: number;
  updated_at: number;
}

export interface Floor {
  id: string;
  building_id: string;
  name: string;
  level: number;
  elevation: number | null;
  gross_area: number | null;
  ifc_guid: string | null;
}

export interface Room {
  id: string;
  building_id: string;
  floor_id: string;
  /** Seksjonen eller enheten rommet hører til */
  part_id: string | null;
  name: string;
  number: string | null;
  usage: string | null;
  area: number | null;
  ifc_guid: string | null;
}

/** Forslag til type. Feltet er fritekst, så organisasjonen kan bruke egne ord. */
export const PART_KINDS = ["Seksjon", "Oppgang", "Fløy", "Leilighet", "Lokale", "Enhet"] as const;

/** «H0201 Leilighet» eller bare navnet */
export function partLabel(p: { name: string; number: string | null }): string {
  return p.number && !p.name.includes(p.number) ? `${p.number} ${p.name}` : p.name;
}

/** Seksjon eller enhet i et bygg. Kan ligge under en annen (leiligheter i en oppgang). */
export interface BuildingPart {
  id: string;
  building_id: string;
  parent_id: string | null;
  floor_id: string | null;
  kind: string;
  name: string;
  number: string | null;
  usage: string | null;
  area: number | null;
  description: string | null;
  /** Delingslenke til seksjonsmappen */
  share_mode: ShareMode;
  share_token: string | null;
  created_at: number;
  updated_at: number;
}

/** Kompakt tre for sidepanelet */
export interface TreeRoom {
  id: string;
  name: string;
  number: string | null;
}
export interface TreeFloor {
  id: string;
  name: string;
  level: number;
  rooms: TreeRoom[];
}
export interface TreePart {
  id: string;
  parent_id: string | null;
  floor_id: string | null;
  kind: string;
  name: string;
  number: string | null;
}
export interface TreeBuilding {
  id: string;
  name: string;
  has_image: boolean;
  updated_at: number;
  floors: TreeFloor[];
  parts: TreePart[];
}
export interface TreeProperty {
  id: string;
  name: string;
  city: string | null;
  has_image: boolean;
  updated_at: number;
  buildings: TreeBuilding[];
}

// ─── Komponenter ─────────────────────────────────────────────────────────────

export interface Component {
  id: string;
  building_id: string | null;
  part_id: string | null;
  floor_id: string | null;
  room_id: string | null;
  name: string;
  ns3451: string | null;
  tfm: string | null;
  category: string | null;
  manufacturer: string | null;
  model: string | null;
  serial_number: string | null;
  supplier: string | null;
  installed_at: string | null;
  warranty_until: string | null;
  service_interval_months: number | null;
  last_service_at: string | null;
  next_service_at: string | null;
  condition: string | null;
  ifc_guid: string | null;
  notes: string | null;
  created_at: number;
  updated_at: number;
  // utvidet ved listing
  building_name?: string | null;
  floor_name?: string | null;
  room_name?: string | null;
}

// ─── Dokumenter ──────────────────────────────────────────────────────────────

export const DOCUMENT_KINDS = {
  fdv: "FDV-dokumentasjon",
  produktdatablad: "Produktdatablad",
  brukermanual: "Bruks- og vedlikeholdsanvisning",
  tegning: "Tegning",
  ifc: "IFC-modell (BIM)",
  sertifikat: "Sertifikat / samsvarserklæring",
  rapport: "Rapport / tilstandsanalyse",
  kontroll: "Kontroll / servicerapport",
  avtale: "Avtale / kontrakt",
  bilde: "Bilde",
  annet: "Annet",
} as const;
export type DocumentKind = keyof typeof DOCUMENT_KINDS;

export type DocumentStatus = "processing" | "ready" | "error" | "stored";

/** Det vi leser ut av et FDV-dokument. Brukes til å fylle registeret, uten å skrive over felt noen har satt selv. */
export interface DocumentParty {
  role: "leverandør" | "produsent" | "entreprenør" | "service";
  name: string;
  org_nr: string | null;
}

export interface DocumentExtract {
  title: string | null;
  kind: DocumentKind | null;
  ns3451: string | null;
  summary: string | null;
  component: string | null;
  component_id: string | null;
  manufacturer: string | null;
  model: string | null;
  serial_number: string | null;
  tfm: string | null;
  supplier: string | null;
  supplier_org_nr: string | null;
  installed_at: string | null;
  warranty_until: string | null;
  last_service_at: string | null;
  service_interval_months: number | null;
  parties: DocumentParty[];
}

/** Kort rad til dokumentlisten under et bygg eller en eiendom. */
export interface DocumentBrief {
  id: string;
  property_id: string | null;
  building_id: string | null;
  title: string;
  filename: string;
  mime: string;
  kind: DocumentKind;
  status: DocumentStatus;
  created_at: number;
  building_name: string | null;
  /** Listet fra Boligmappa, men filen er ikke kopiert inn ennå */
  incoming?: boolean;
}

/** Eiendom eller bygg i dokumentoversikten, med antall dokumenter. */
export interface DocumentPlace {
  kind: "property" | "building" | "loose";
  id: string;
  property_id: string | null;
  name: string;
  address: string | null;
  /** Boligmappa-nummer, bygningsnummer eller gnr/bnr */
  number: string | null;
  /** Enhetsnummer fra Boligmappa, for eksempel H0301. Tom når nummeret ikke er hentet inn. */
  unit_numbers?: string[];
  document_count: number;
  /** False mens Boligmappa-listen fortsatt hentes og ingen filer er inne ennå */
  files_ready: boolean;
}

export interface Document {
  id: string;
  property_id: string | null;
  building_id: string | null;
  part_id: string | null;
  floor_id: string | null;
  room_id: string | null;
  component_id: string | null;
  title: string;
  filename: string;
  mime: string;
  size: number;
  kind: DocumentKind;
  ns3451: string | null;
  status: DocumentStatus;
  error: string | null;
  /** Lagret uten AI-lesing fordi den gratis kvoten er brukt. Leses når abonnementet er startet. */
  held_at?: number | null;
  summary: string | null;
  extracted: DocumentExtract | null;
  text_chars: number | null;
  uploaded_by: string | null;
  /** Leverandøren som la inn dokumentet */
  supplier_id?: string | null;
  supplier_name?: string | null;
  share_mode: ShareMode;
  share_token: string | null;
  created_at: number;
  updated_at: number;
  analyzed_at?: number | null;
  ai_queued_at?: number | null;
  /** Mappene dokumentet ligger i */
  tag_ids?: string[];
  /** Hva AI har gjort med dokumentet */
  ai?: DocumentAiState;
  // utvidet ved listing
  building_name?: string | null;
  property_name?: string | null;
}

/**
 * Hvor langt AI har kommet med et dokument.
 * done: lest og klassifisert · todo: kan leses, men er ikke lest · queued: står i kø · processing: leses nå
 * error: feilet · unreadable: filtypen kan ikke leses · model: IFC-modell (vises i BIM-viseren)
 */
export type DocumentAiState = "done" | "todo" | "queued" | "processing" | "error" | "unreadable" | "model" | "held";

/** Rad i dokumentutforskeren. Lett nok til å hente tusenvis på én gang. */
export interface DocumentRow {
  id: string;
  property_id: string | null;
  building_id: string | null;
  floor_id: string | null;
  room_id: string | null;
  component_id: string | null;
  title: string;
  filename: string;
  mime: string;
  size: number;
  kind: DocumentKind;
  ns3451: string | null;
  status: DocumentStatus;
  error: string | null;
  summary: string | null;
  text_chars: number | null;
  created_at: number;
  updated_at: number;
  analyzed_at: number | null;
  building_name: string | null;
  property_name: string | null;
  uploaded_by_name: string | null;
  /** Leverandøren som la inn dokumentet via leverandørsiden */
  supplier_id: string | null;
  supplier_name: string | null;
  ai: DocumentAiState;
  tag_ids: string[];
  /** Fra AI-uttrekket */
  supplier: string | null;
  component: string | null;
  manufacturer: string | null;
  warranty_until: string | null;
  last_service_at: string | null;
  service_interval_months: number | null;
}

export const TAG_COLORS = {
  stone: { label: "Grå", hex: "#8a8175" },
  red: { label: "Rød", hex: "#d1493a" },
  orange: { label: "Oransje", hex: "#e07b2e" },
  amber: { label: "Gul", hex: "#d4a017" },
  green: { label: "Grønn", hex: "#3f9a5c" },
  teal: { label: "Turkis", hex: "#2b9a96" },
  blue: { label: "Blå", hex: "#3b7dd8" },
  violet: { label: "Lilla", hex: "#7c5cd6" },
  pink: { label: "Rosa", hex: "#d0569a" },
} as const;
export type TagColor = keyof typeof TAG_COLORS;

/** Mappe (etikett) for dokumenter */
export interface DocumentTag {
  id: string;
  name: string;
  color: TagColor;
  /** Hva som hører hjemme her. AI sorterer etter teksten. */
  description: string | null;
  /** AI legger nye dokumenter som passer, i mappen */
  auto: boolean;
  document_count: number;
  created_at: number;
  updated_at: number;
}

/** AI foreslår en ny mappe med dokumentene som hører hjemme der */
export interface TagSuggestion {
  name: string;
  description: string;
  color: TagColor;
  document_ids: string[];
}

/** AI mener dokumentet hører hjemme i mappen */
export interface TagDocumentSuggestion {
  document_id: string;
  reason: string | null;
}

/** AI-køen for dokumentene i organisasjonen */
export interface DocumentAiStatus {
  /** Claude er satt opp på serveren */
  configured: boolean;
  queued: number;
  processing: number;
  /** Melding når AI-bruken er satt på pause, ellers null */
  paused: string | null;
}

export interface SearchHit {
  document_id: string;
  title: string;
  kind: DocumentKind;
  snippet: string;
  building_id: string | null;
  building_name: string | null;
}

// ─── Oppgaver ────────────────────────────────────────────────────────────────

export type TaskType = "vedlikehold" | "avvik" | "kontroll" | "dokumentasjon" | "annet";
export type TaskStatus = "open" | "in_progress" | "done" | "cancelled";
export type TaskPriority = "low" | "normal" | "high" | "critical";

export const TASK_TYPES: Record<TaskType, string> = {
  vedlikehold: "Vedlikehold",
  avvik: "Avvik",
  kontroll: "Kontroll",
  dokumentasjon: "Dokumentasjon",
  annet: "Annet",
};
export const TASK_STATUSES: Record<TaskStatus, string> = {
  open: "Åpen",
  in_progress: "Pågår",
  done: "Utført",
  cancelled: "Avbrutt",
};
export const TASK_PRIORITIES: Record<TaskPriority, string> = {
  low: "Lav",
  normal: "Normal",
  high: "Høy",
  critical: "Kritisk",
};

export interface Task {
  id: string;
  property_id: string | null;
  building_id: string | null;
  part_id: string | null;
  floor_id: string | null;
  room_id: string | null;
  component_id: string | null;
  title: string;
  description: string | null;
  type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  assignee: string | null;
  created_by_user: string | null;
  created_by_agent: string | null;
  completed_at: number | null;
  created_at: number;
  updated_at: number;
  building_name?: string | null;
  component_name?: string | null;
  agent_name?: string | null;
}

// ─── Agenter ─────────────────────────────────────────────────────────────────

export type ToolGroup =
  | "documents"
  | "documents_write"
  | "portfolio"
  | "portfolio_write"
  | "components"
  | "components_write"
  | "tasks"
  | "artifacts"
  | "ifc"
  | "email"
  | "web"
  | "laft"
  | "laft_import"
  | "laft_write"
  | "boligmappa"
  | "help";

export const TOOL_GROUPS: Record<ToolGroup, { label: string; description: string; write?: boolean }> = {
  documents: { label: "Les dokumenter", description: "Søke i og lese opplastede dokumenter" },
  documents_write: { label: "Klassifisere dokumenter", description: "Endre tittel, type, NS 3451-kode og plassering på dokumenter, og sortere dem i mapper", write: true },
  portfolio: { label: "Les portefølje", description: "Se eiendommer, bygg, etasjer og rom" },
  portfolio_write: { label: "Endre portefølje", description: "Opprette og endre bygg, etasjer og rom", write: true },
  components: { label: "Les komponenter", description: "Se komponenter, serviceintervaller og tilstand" },
  components_write: { label: "Endre komponenter", description: "Opprette og oppdatere komponenter", write: true },
  tasks: { label: "Oppgaver og avvik", description: "Se, opprette og oppdatere oppgaver, avvik og kontroller", write: true },
  artifacts: { label: "Lage sider (artifacts)", description: "Bygge interaktive sider og dashboards, og feste dem i sidemenyen", write: true },
  ifc: { label: "BIM / IFC", description: "Spørre mot elementer i IFC-modeller" },
  email: { label: "Sende e-post", description: "Sende e-post til medlemmer og varslingsmottakere", write: true },
  web: { label: "Nettsøk", description: "Søke på nettet etter produktinfo, forskrifter m.m." },
  laft: { label: "Les LAFT", description: "Bygg, arbeidsordrer, rutiner, dokumentarkiv og alt annet i LAFT – med tilgangen til den som koblet til" },
  laft_import: { label: "Hente fra LAFT", description: "Ta bygg, etasjer, rom og dokumenter fra LAFT inn i Plank", write: true },
  laft_write: { label: "Endre i LAFT", description: "Opprette, kommentere og oppdatere arbeidsordrer i LAFT", write: true },
  boligmappa: { label: "Boligmappa", description: "Søke i Boligmappa og hente bygg og dokumenter inn i Plank", write: true },
  help: { label: "Hjelpesenter", description: "Lese og oppdatere hjelpen, og ta skjermbilder av sidene", write: true },
};

/** Grupper som bare gir mening når organisasjonen har koblet til tjenesten */
export const LAFT_TOOL_GROUPS: ToolGroup[] = ["laft", "laft_import", "laft_write"];

export const MODELS = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", hint: "Balansert – anbefalt" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", hint: "Kraftigst for krevende analyser" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", hint: "Raskest og billigst" },
  { id: "claude-fable-5-1", label: "Claude Fable 5.1", hint: "Dyp resonnering – dyrest" },
] as const;

export type Effort = "low" | "medium" | "high";

export interface Agent {
  id: string;
  name: string;
  icon: string;
  color: string;
  description: string | null;
  instructions: string;
  model: string;
  effort: Effort;
  tools: ToolGroup[];
  scope_type: "org" | "property" | "building";
  scope_id: string | null;
  schedule: string | null;
  schedule_prompt: string | null;
  notify_emails: string[];
  next_run_at: number | null;
  last_run_at: number | null;
  template: string | null;
  created_at: number;
  updated_at: number;
}

export interface AgentTemplate {
  key: string;
  name: string;
  icon: string;
  color: string;
  description: string;
  instructions: string;
  tools: ToolGroup[];
  effort: Effort;
  schedule?: string;
  schedule_prompt?: string;
}

export interface HelpArticle {
  slug: string;
  title: string;
  summary: string;
  category: string;
  route: string;
  sort: number;
  has_shot: boolean;
  updated_at: number;
}

export interface HelpIndex {
  agent_id: string | null;
  /** Begrenset tilgang ser ikke skjermbilder, de kan vise andre eiendommer. */
  can_view_shots: boolean;
  articles: HelpArticle[];
}

export interface HelpDetail {
  agent_id: string | null;
  can_view_shots: boolean;
  article: HelpArticle & { body: string };
}

export interface AgentRun {
  id: string;
  agent_id: string;
  conversation_id: string | null;
  trigger: "schedule" | "manual";
  status: "running" | "done" | "error";
  summary: string | null;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

// ─── Samtaler ────────────────────────────────────────────────────────────────

export const VIEW_LABELS = {
  components: "Komponenter", tasks: "Oppgaver", documents: "Dokumenter",
  portfolio: "Portefølje", map: "Kart", desk: "Utleie", artifacts: "Sider", bim: "BIM",
  boligmappa: "Boligmappa", laft: "LAFT", help: "Hjelp",
} as const;

/** Et øyeblikksbilde av listen, ikke et nytt søk i hele porteføljen. */
export interface FocusView {
  kind: keyof typeof VIEW_LABELS;
  filters: Record<string, string>;
  /** Lesbare betegnelser, f.eks. navnet på valgt mappe i stedet for ID. */
  summary: string[];
  /** Antall treff i visningen, også før alle er tegnet. */
  count?: number;
  /** Markerte rader prioriteres. Ellers brukes radene i visningsrekkefølge. */
  selectedIds?: string[];
  rowIds?: string[];
  /** Utvalget er for stort til at vi kan sende nøyaktige ID-er. */
  overflow?: number;
  loading?: boolean;
}

/** Hva brukeren ser på i arbeidsflaten – sendes med hver melding */
export interface FocusContext {
  view?: FocusView;
  /** Åpent BIM-utsnitt, også når fokus er et rom eller en komponent i registeret. */
  bim?: { documentId: string; elementId?: number; storey?: string };
  type: "org" | "property" | "building" | "part" | "floor" | "room" | "document" | "component" | "task" | "artifact";
  id?: string;
  label?: string;
}

export interface Conversation {
  id: string;
  agent_id: string;
  title: string | null;
  model: string;
  source: "chat" | "schedule";
  created_at: number;
  updated_at: number;
  agent_name?: string;
  agent_icon?: string;
  agent_color?: string;
}

/** Claude API content blocks (forenklet) */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string }
  | { type: "redacted_thinking"; data: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: unknown; is_error?: boolean }
  | { type: "server_tool_use"; id: string; name: string; input: unknown }
  | { type: string; [key: string]: unknown };

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: ContentBlock[];
  context: FocusContext | null;
  created_at: number;
}

/** Et sted agenten peker på i et dokument (show_in_document). Dokumentvisningen blar dit og markerer det. */
export interface DocumentPoint {
  document_id: string;
  /** Ordrett utdrag fra dokumentteksten */
  quote: string;
  /** Siden i PDF-en, når teksten har sidemarkører */
  page: number | null;
  /** Kort forklaring som vises ved markeringen */
  note: string | null;
}

/** Hendelser som strømmes fra /messages (SSE) */
export type ChatEvent =
  | { type: "message_start"; message_id: string }
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_start"; id: string; name: string; label: string }
  | { type: "tool_input"; id: string; input: unknown }
  /** navigate er en plank://-lenke. Panelet åpner den med en gang, men bare mens svaret strømmer. */
  | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string; link?: EntityLink; navigate?: string; point?: DocumentPoint }
  | { type: "message_done"; message_id: string }
  | { type: "title"; title: string }
  | { type: "error"; error: string }
  | { type: "done" };

export interface EntityLink {
  type: "document" | "task" | "component" | "artifact" | "building" | "property" | "part" | "floor" | "room";
  id: string;
  label: string;
}

// ─── Utleiepult ──────────────────────────────────────────────────────────────

export type LeaseKind = "bolig" | "naering";

/** Tallene på pulten. Hvert tall er et filter på den samme køen. */
export type DeskTall = "ledig" | "utlop" | "wault" | "gap" | "restanse" | "fart" | "ko";

export interface DeskKpi {
  id: DeskTall;
  label: string;
  value: string;
  hint: string;
  tone?: "bad" | "warn";
}

export interface DeskRow {
  id: string;
  kind: LeaseKind;
  lane: string;
  laneLabel: string;
  tall: DeskTall[];
  title: string;
  place: string;
  moneyText: string;
  when: string;
  actionLabel: string;
  action: "letter" | "task" | "offer" | "match";
  dueSoon: boolean;
  why: string;
  buildingId: string | null;
}

export interface DeskHome {
  today: string;
  empty: boolean;
  /** Utleieeksempelet eller demoporteføljen ligger inne og kan fjernes. */
  sample: boolean;
  kpis: DeskKpi[];
  rows: DeskRow[];
  /** Leieforhold uten frist. De er ikke i køen, men kan redigeres. */
  aside: DeskPlace[];
}

/** Tall og datoer slik de er lagret. Null betyr ikke oppgitt. 0 i leie er heller ikke oppgitt. */
export interface DeskRecord {
  leaseId: string | null;
  unitId: string | null;
  kind: LeaseKind;
  unitName: string | null;
  address: string | null;
  buildingId: string | null;
  areaSqm: number | null;
  rooms: number | null;
  marketRentYear: number | null;
  vacantSince: string | null;
  status: "vacant" | "make_ready" | "occupied" | "reserved" | null;
  tenantName: string | null;
  stage: "vedtak" | "offer" | "contract" | "move_in" | "active" | "move_out" | "ended" | null;
  rentYear: number | null;
  startOn: string | null;
  endOn: string | null;
  breakOn: string | null;
  indexOn: string | null;
  arrearsNok: number | null;
  arrearsDays: number | null;
  moveOutOn: string | null;
  keysOn: string | null;
  vedtakOn: string | null;
  need: string | null;
  household: string | null;
}

export interface DeskEditor {
  title: string;
  caseId: string | null;
  record: DeskRecord;
}

export interface DeskSaved {
  item: DeskCase | null;
  notice: string;
}

/** En rad i registeret: på bygget, eller under køen når ingenting haster. */
export interface DeskPlace {
  unitId: string | null;
  leaseId: string | null;
  caseId: string | null;
  kind: LeaseKind;
  title: string;
  place: string;
  line: string;
}

export interface DeskLetter {
  id: string;
  title: string;
  body: string;
  created_at: number;
}

export interface DeskOffer {
  unitId: string;
  name: string;
  place: string;
  rentText: string;
  fit: boolean;
}

export interface DeskMatch {
  leaseId: string;
  name: string;
  need: string | null;
  waited: string;
  fit: boolean;
}

export interface DeskFact {
  label: string;
  value: string;
}

export interface DeskCase extends DeskRow {
  facts: DeskFact[];
  letters: DeskLetter[];
  offers: DeskOffer[];
  matches: DeskMatch[];
  taskId: string | null;
  record: DeskRecord;
}

export interface DeskAct {
  item: DeskCase;
  notice: string;
}

// ─── Artifacts ───────────────────────────────────────────────────────────────

/** off = bare i organisasjonen. login = innloggede med lenken. link = alle med lenken. */
export type ShareMode = "off" | "login" | "link";
export type ArtifactShareMode = ShareMode;

// ─── QR-merker ───────────────────────────────────────────────────────────────

export type QrTargetType = "property" | "building" | "part" | "floor" | "room" | "component";

export const QR_TARGET_LABEL: Record<QrTargetType, string> = {
  property: "Eiendom",
  building: "Bygg",
  part: "Seksjon",
  floor: "Etasje",
  room: "Rom",
  component: "Komponent",
};

export interface QrCode {
  id: string;
  code: string;
  target_type: QrTargetType;
  target_id: string;
  share_mode: ShareMode;
  allow_reports: boolean;
  artifact_id: string | null;
  artifact_title: string | null;
  scans: number;
  last_scanned_at: number | null;
  created_at: number;
  /** Navnet på stedet eller komponenten */
  name: string;
  /** Hvor det ligger, f.eks. «Sagbruket › Hovedbygg › 2. etasje» */
  place: string | null;
  /** Merket over (bygget, etasjen …) deler mer åpent, og det gjelder også her */
  inherited?: { mode: ShareMode; from: QrTargetType } | null;
}

export interface QrDocument {
  id: string;
  title: string;
  filename: string;
  mime: string;
  kind: DocumentKind;
  size: number;
  inline: boolean;
  created_at: number;
}

export interface QrComponentInfo {
  manufacturer: string | null;
  model: string | null;
  tfm: string | null;
  ns3451: string | null;
  last_service_at: string | null;
  next_service_at: string | null;
  service_interval_months: number | null;
  condition: string | null;
}

/** Det alle som skanner får. Medlemmer henter i tillegg QrMemberView. */
export interface QrScan {
  code: string;
  orgName: string;
  type: QrTargetType;
  name: string;
  place: string | null;
  component: QrComponentInfo | null;
  loggedIn: boolean;
  /** Innlogget medlem som ser stedet */
  member: { orgId: string } | null;
  /** Innlogget leverandør koblet til organisasjonen */
  supplier: { id: string; name: string; orgId: string } | null;
  /** null = dokumentene er ikke delt med deg */
  documents: QrDocument[] | null;
  /** Logg inn for å se dokumentene */
  loginForDocuments: boolean;
  page: { title: string; url: string } | null;
  allowReports: boolean;
}

export interface QrHistoryItem {
  id: string;
  at: number;
  who: string | null;
  summary: string;
}

/** Skannesiden for medlemmer */
export interface QrMemberView {
  qr: QrCode;
  canEdit: boolean;
  loc: { property_id: string | null; building_id: string | null; part_id: string | null; floor_id: string | null; room_id: string | null; component_id: string | null };
  component: Component | null;
  components: Pick<Component, "id" | "name" | "tfm" | "next_service_at" | "condition">[];
  documents: QrDocument[];
  tasks: Task[];
  photos: Record<string, QrDocument[]>;
  history: QrHistoryItem[];
}

/** Et dokument delt med lenke */
export interface SharedDocument {
  title: string;
  filename: string;
  mime: string;
  size: number;
  kind: DocumentKind;
  /** Kan vises i nettleseren (PDF, bilde, tekst) */
  inline: boolean;
  orgName: string;
  place: string | null;
  created_at: number;
  mode: Exclude<ShareMode, "off">;
}

/** En seksjonsmappe delt med lenke: seksjonens dokumenter og byggets fellesdokumenter */
export interface SharedFolder {
  orgName: string;
  title: string;
  kind: string;
  building: string;
  property: string;
  address: string | null;
  mode: Exclude<ShareMode, "off">;
  documents: {
    id: string;
    title: string;
    filename: string;
    kind: DocumentKind;
    size: number;
    inline: boolean;
    created_at: number;
    /** «section» = seksjonen selv eller enheter under den, «common» = felles for bygget/eiendommen */
    group: "section" | "common";
    /** Hvor i bygget dokumentet hører til, når det ikke er seksjonen selv */
    place: string | null;
  }[];
}

/** Stedet en side er knyttet til. Det mest spesifikke nivået gjelder. */
export type ArtifactPlaceType = "property" | "building" | "part" | "floor" | "room";

export interface Artifact {
  id: string;
  title: string;
  description: string | null;
  property_id: string | null;
  building_id: string | null;
  part_id: string | null;
  floor_id: string | null;
  room_id: string | null;
  /** 1 = vises som egen fane på stedet */
  place_tab: number;
  current_version: number;
  pinned: number;
  sidebar_order: number | null;
  sidebar_icon: string | null;
  share_mode: ArtifactShareMode;
  /** Bare med når den som ser siden kan endre delingen. Ellers null. */
  share_token: string | null;
  created_by_user: string | null;
  created_by_agent: string | null;
  conversation_id: string | null;
  created_at: number;
  updated_at: number;
  building_name?: string | null;
  /** Lesbart sted, f.eks. «Hovedbygg › Oppgang A». Med ved listing. */
  place_label?: string | null;
}

/** Det en delingslenke viser. Ingen tilgang til resten av organisasjonen. */
export interface SharedArtifact {
  title: string;
  html: string;
  orgName: string;
  artifactId: string;
  buildingId: string | null;
  propertyId: string | null;
  mode: Exclude<ArtifactShareMode, "off">;
}

export interface ArtifactVersion {
  version: number;
  note: string | null;
  created_by: string | null;
  created_at: number;
}

/** Ikoner sider kan ha i sidemenyen */
export const SIDEBAR_ICONS = [
  "dashboard",
  "chart",
  "calendar",
  "checklist",
  "wrench",
  "flame",
  "shield",
  "building",
  "map",
  "file",
  "gauge",
  "bell",
  "zap",
  "droplet",
  "thermometer",
  "leaf",
  "users",
  "table",
  "star",
  "clipboard",
] as const;
export type SidebarIcon = (typeof SIDEBAR_ICONS)[number];

export interface SidebarPage {
  id: string;
  title: string;
  sidebar_icon: string | null;
  sidebar_order: number;
}

// ─── LAFT ────────────────────────────────────────────────────────────────────

export interface LaftInstanceOption {
  name: string;
  url: string;
  host: string;
  mfa: boolean;
  test: boolean;
}

export interface LaftAccountInfo {
  id: string;
  serverName: string;
  serverUrl: string;
  host: string;
  name: string | null;
  email: string;
  role: string | null;
  areaName: string | null;
  status: "ok" | "expired";
  error: string | null;
  refreshedAt: number | null;
}

export interface LaftStatus {
  configured: boolean;
  account: (LaftAccountInfo & { connectedBy: string | null; mine: boolean }) | null;
  /** LAFT-kontoer brukeren har logget inn med, som kan kobles til denne organisasjonen */
  available: LaftAccountInfo[];
  agents: { total: number; read: number; write: number };
  imported: { buildings: number; documents: number };
}

export interface LaftBuilding {
  id: string;
  name: string;
  address: string | null;
  zip: string | null;
  city: string | null;
  type: string | null;
  lat: number | null;
  lon: number | null;
  floors: number;
  rooms: number;
  imageUrl: string | null;
  plankBuildingId: string | null;
}

export interface LaftWorkOrder {
  id: number;
  title: string;
  location: string | null;
  deadline: string | null;
  pastDue: string | null;
  isRoutine: boolean;
  isPastDueRoutine: boolean;
  createdAt: string | null;
  state: { id: number; name: string } | null;
  priority: number | null;
  building: { id: string; name: string } | null;
  place: string | null;
  responsible: string[];
  createdBy: string | null;
  comments: number;
  hasImages: boolean;
  hasDocuments: boolean;
  url: string;
}

export interface LaftWorkOrderList {
  total: number;
  hasMore: boolean;
  cursor: string | null;
  items: LaftWorkOrder[];
}

export interface LaftDocumentNode {
  id: number;
  name: string;
  isFolder: boolean;
  childrenCount: number;
  fileCount: number;
  contentType: string | null;
  size: string | null;
  createdAt: string | null;
  plankDocumentId: string | null;
}

export interface LaftDashboard {
  pastDue: number;
  pastDueRoutines: number;
  dueThisWeek: number;
  performedThisWeek: number;
  unassigned: number;
}

export interface BmUnit {
  bmn: string;
  name: string;
  /** Enhetsnummer fra Boligmappa, for eksempel H0301. */
  unitNumber: string | null;
  address: string | null;
  documentCount: number;
}

export interface BmBuilding {
  bmn: string;
  name: string;
  buildingNumber: string | null;
  buildingType: string | null;
  area: number | null;
  yearBuilt: number | null;
  documentCount: number;
  importedBuildingId: string | null;
  /** Satt når raden selv er en boenhet som ikke ligger under et bygg. */
  unitNumber: string | null;
  units: BmUnit[];
}

export interface BmEstate {
  key: string;
  name: string;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  municipality: string | null;
  gnr: string | null;
  bnr: string | null;
  importedPropertyId: string | null;
  buildings: BmBuilding[];
  documents: number;
}

export interface BmTree {
  configured: boolean;
  orgNr: string | null;
  status: string;
  phase: string;
  page: number;
  buildingCount: number;
  unitCount: number;
  documentCount: number;
  error: string | null;
  updatedAt: number | null;
  estates: BmEstate[];
  agents: { total: number; withTool: number };
  imported: { properties: number; buildings: number; documents: number };
}

export interface BmDocument {
  remoteId: string;
  title: string;
  filename: string | null;
  category: string | null;
  ownerKind: string;
  ownerBmn: string;
  ownerName: string | null;
  importedDocumentId: string | null;
  error: string | null;
}

/**
 * Status for oppstartsoverføringen. Klienten bare leser. Selve hentingen går i køen,
 * så nettleseren kan lukkes.
 */
export interface TransferStatus {
  configured: boolean;
  /** true mens serveren fortsatt jobber, inkludert når den venter på neste forsøk */
  active: boolean;
  stage: "off" | "buildings" | "import" | "documents" | "done" | "error";
  phase: string;
  buildingCount: number;
  importedBuildings: number;
  documentCount: number;
  importedDocuments: number;
  remainingDocuments: number;
  failedDocuments: number;
  /** Dokumentlister (bygg og boenheter) som er gått gjennom. Bare satt mens listene gås gjennom. */
  listsChecked: number;
  listsTotal: number;
  message: string | null;
  retryInMs: number | null;
  mailed: boolean;
  agentsWithTool: number;
  agentsTotal: number;
}

/**
 * Boligmappa-status for ett bygg i porteføljen. Teller både byggets egne dokumenter og boenhetene i det.
 * - listing: vi venter på dokumentlisten fra Boligmappa
 * - copying: listen er hentet, filene kopieres inn
 * - waiting: Boligmappa svarer tregt eller feiler, og vi prøver igjen selv
 * - empty: Boligmappa viser ingen dokumenter på bygget
 * - missing: Boligmappa kjenner ikke bygget eller ga feil på listen
 * - done: alt Boligmappa har vist oss, er inne
 */
export interface BmBuildingStatus {
  linked: boolean;
  bmn: string | null;
  state: "off" | "listing" | "copying" | "waiting" | "empty" | "missing" | "done";
  /** Dokumenter Boligmappa har listet for bygget */
  listed: number;
  /** Dokumenter fra Boligmappa som ligger i arkivet */
  imported: number;
  pending: number;
  failed: number;
  checkedAt: number | null;
  nextCheckAt: number | null;
  retryInMs: number | null;
  /** Feilen fra Boligmappa, når den finnes */
  problem: string | null;
}

/** Ett steg i automatisk henting fra Boligmappa (trakten for nye Næringsmappa-kunder) */
export interface AutoImportStep {
  stage: "off" | "sync" | "import" | "error" | "done";
  phase: string;
  buildingCount: number;
  documentCount: number;
  importedBuildings: number;
  importedDocuments: number;
  remainingDocuments: number | null;
  message: string | null;
  waited: boolean;
  /** Når Boligmappa har feilet: hvor lenge det er til neste forsøk */
  retryInMs: number | null;
}

export interface LaftImportStep {
  processed: number;
  createdProperties: number;
  createdBuildings: number;
  updatedBuildings: number;
  createdFloors: number;
  createdRooms: number;
  remaining: string[];
  message: string | null;
}

// ─── IFC ─────────────────────────────────────────────────────────────────────

export interface IfcImportPayload {
  document_id: string;
  schema: string;
  storeys: { guid: string; name: string; elevation: number | null; spaces: { guid: string; name: string; long_name: string | null; area: number | null }[] }[];
  elements: { express_id: number; guid: string | null; ifc_type: string; name: string | null; storey: string | null; props?: Record<string, unknown> }[];
  create_locations: boolean;
}

export interface IfcSummary {
  document_id: string;
  schema: string | null;
  stats: { by_type: Record<string, number>; by_storey: Record<string, number> } | null;
  indexed_at: number;
}

// ─── Databehandleravtale ─────────────────────────────────────────────────────

export interface DpaAcceptance {
  id: string;
  version: string;
  provider: string;
  signer_name: string;
  signer_title: string | null;
  signer_email: string;
  org_name: string;
  org_nr: string | null;
  created_at: number;
}

export interface DpaStatus {
  /** Gjeldende versjon av avtalen */
  version: string;
  /** Siste godkjenning av gjeldende versjon */
  current: DpaAcceptance | null;
  /** Siste godkjenning av en eldre versjon, når gjeldende ikke er godtatt */
  previous: DpaAcceptance | null;
  org: { name: string; org_nr: string | null };
}

// ─── Aktivitet / oversikt ────────────────────────────────────────────────────

export interface ActivityItem {
  id: string;
  actor_type: "user" | "agent" | "system";
  actor_name: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  summary: string | null;
  created_at: number;
}

/** Det som har skjedd siden brukeren sist så oversikten. */
export interface SinceLast {
  /** Starten på vinduet. Null når vi viser siste uke eller de siste hendelsene. */
  at: number | null;
  /** visit = siden forrige besøk, week = første besøk, recent = eldre treff når uken er tom */
  mode: "visit" | "week" | "recent";
  total: number;
  documents: number;
  tasks: number;
  components: number;
  pages: number;
  runs: number;
  imports: number;
  items: ActivityItem[];
}

export interface OrgOverview {
  counts: {
    properties: number;
    buildings: number;
    documents: number;
    components: number;
    /** Alle oppgaver, uansett status. Sidemenyen og oversikten bruker dette for å vise Oppgaver. */
    tasks: number;
    open_tasks: number;
    agents: number;
    artifacts: number;
  };
  upcoming_tasks: Task[];
  service_due: Component[];
  recent_documents: Document[];
  activity: ActivityItem[];
  since: SinceLast;
  /** Slått på via agenten. Leie skjuler drift, kart, dokumenter, komponenter og sider til de står her. */
  modules: OrgModule[];
}

export interface MemberPlace {
  type: "property" | "building";
  id: string;
  name: string;
  /** For bygg: eiendommen bygget ligger på */
  property_name: string | null;
}

export interface Member {
  user_id: string;
  email: string;
  name: string | null;
  role: Role;
  created_at: number;
  can_edit: boolean;
  scope: "all" | "limited";
  /** Eiendommer og bygg ved begrenset tilgang (bare synlig for administratorer) */
  places: MemberPlace[];
  /** Siste dag med tilgang (YYYY-MM-DD) */
  expires_on: string | null;
  expired: boolean;
  invited_by: string | null;
  /** Domenet personen kom inn via, når hen ikke ble invitert */
  joined_domain?: string | null;
}

/** off: av · request: administrator godkjenner · auto: rett inn */
export type DomainJoinMode = "off" | "request" | "auto";

export interface OrgDomain {
  id: string;
  domain: string;
  verified: boolean;
  verified_at: number | null;
  verified_via: "dns" | "plattform" | null;
  /** TXT-posten som beviser at dere eier domenet */
  txt_value: string;
  join_mode: DomainJoinMode;
  can_edit: boolean;
  scope: "all" | "limited";
  places: MemberPlace[];
  members: number;
  pending: number;
  created_at: number;
}

export interface DomainJoinRequest {
  user_id: string;
  email: string;
  name: string | null;
  domain: string;
  created_at: number;
}

/** Organisasjon brukeren kan bli med i fordi e-postdomenet er godkjent */
export interface JoinableOrg {
  org_id: string;
  org_name: string;
  domain: string;
  mode: "request" | "auto";
  pending: boolean;
  can_edit: boolean;
  limited: boolean;
}

export interface MemberAccessInput {
  role: Role;
  can_edit: boolean;
  scope: "all" | "limited";
  property_ids: string[];
  building_ids: string[];
  expires_on: string | null;
}

// ─── Studio og avsløring ──────────────────────────────────────────────────────

/** Det agentene fant i dokumentene. Regnes ut fra det som alt er lest, uten ny AI-bruk. */
export interface Findings {
  /** I arkivet totalt */
  documents: number;
  /** Lest av AI */
  read: number;
  /** Lagret, men venter på abonnement før AI leser dem */
  waiting: number;
  buildings: number;
  /** Ulike komponenter (anlegg og produkter) nevnt i dokumentene */
  components: number;
  suppliers: { name: string; documents: number }[];
  supplierCount: number;
  manufacturers: number;
  /** Dokumenter med serviceintervall */
  serviceIntervals: number;
  /** Garantier som gjelder, og hvor mange som løper ut innen ett år */
  warranties: { active: number; expiring: number };
  kinds: { kind: DocumentKind; documents: number }[];
  /** NS 3451 hovedgrupper med dokumenter */
  systems: { code: string; label: string; documents: number }[];
  /** Hovedgrupper uten et eneste dokument */
  missing: string[];
  /** Ekte dokumenter med sammendrag, til å vise hva agentene leser */
  highlights: { document_id: string; title: string; summary: string; kind: DocumentKind; building_name: string | null }[];
  /** Anslag for hele arkivet når bare en del er lest */
  projection: { components: number; suppliers: number } | null;
  serviceOverdue: number;
  serviceSoon: number;
  openTasks: number;
  /** Navn til personlige forslag */
  sample: { building: string | null; component: string | null; supplier: string | null };
}

export interface ShowcaseIdea {
  key: string;
  title: string;
  pitch: string;
  /** Bestillingen til Sidebyggeren. null for det som lages uten AI. */
  prompt: string | null;
  kind: "page" | "agent" | "instant";
}

export interface Showcase {
  focus: Focus;
  /** Brukeren har valgt selv */
  chosen: boolean;
  auto: Focus;
  reasons: string[];
  findings: Findings;
  ideas: ShowcaseIdea[];
  prompts: string[];
  trial: boolean;
  /** Første bygg er gratis uten abonnement */
  gift: { available: boolean; conversationId: string | null };
  builderAgentId: string | null;
  pages: number;
  utleie: boolean;
}

export type FunnelStep =
  | "reveal_seen"
  | "focus_set"
  | "build_started"
  | "page_created"
  | "paywall_seen"
  | "checkout_started"
  | "paid"
  | "digest_sent"
  | "digest_opened";

// ─── Leverandører ────────────────────────────────────────────────────────────

export type SupplierRole = "admin" | "member";
export type SupplierLinkStatus = "requested" | "active" | "rejected" | "revoked";

export interface SupplierSummary {
  id: string;
  name: string;
  org_nr: string | null;
  role: SupplierRole;
}

/** En invitasjon fra et område til personen som er logget inn */
export interface SupplierInvite {
  id: string;
  org_id: string;
  org_name: string;
  company: string | null;
  invited_by_name: string | null;
  created_at: number;
}

export interface SupplierHome {
  suppliers: SupplierSummary[];
  invites: SupplierInvite[];
}

/** Et område leverandøren er koblet til, sett fra leverandøren */
export interface SupplierArea {
  org_id: string;
  org_name: string;
  status: SupplierLinkStatus;
  documents: number;
  last_upload_at: number | null;
  created_at: number;
}

export interface SupplierMember {
  user_id: string;
  email: string;
  name: string | null;
  role: SupplierRole;
  created_at: number;
}

export interface SupplierDetail {
  supplier: SupplierSummary;
  members: SupplierMember[];
  areas: SupplierArea[];
}

/** Et sted leverandøren kan legge dokumenter: en eiendom, eller et bygg på eiendommen */
export interface SupplierPlace {
  property_id: string;
  property_name: string;
  building_id: string | null;
  building_name: string | null;
  address: string | null;
  city: string | null;
}

export interface SupplierDocument {
  id: string;
  title: string;
  filename: string;
  kind: DocumentKind;
  status: DocumentStatus;
  size: number;
  property_id: string | null;
  building_id: string | null;
  property_name: string | null;
  building_name: string | null;
  uploaded_by_name: string | null;
  created_at: number;
  updated_at: number;
}

/** Leverandørene til et område, sett fra området */
export interface AreaSupplier {
  supplier_id: string;
  name: string;
  org_nr: string | null;
  status: SupplierLinkStatus;
  message: string | null;
  requested_by_email: string | null;
  documents: number;
  last_upload_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface AreaSupplierInvite {
  id: string;
  email: string;
  company: string | null;
  invited_by_name: string | null;
  created_at: number;
}

export interface AreaSuppliers {
  suppliers: AreaSupplier[];
  invites: AreaSupplierInvite[];
}

// ─── Salgsverktøy (utsendelser i admin) ──────────────────────────────────────

export type OutreachSource = "CRM" | "Commercial" | "Brønnøysund";
export type OutreachStatus = "draft" | "running" | "paused" | "done";
export type OutreachMetric = "click" | "open";

export interface OutreachAudience {
  /** Tom liste betyr alle segmenter */
  segments: string[];
  minDocuments: number;
  /** Tom liste betyr alle kilder */
  sources: OutreachSource[];
  /** Hopp over adresser som står på flere organisasjoner (regnskapsførere, forvaltere) */
  skipShared: boolean;
  onlyWithSuppliers: boolean;
}

export interface OutreachVariant {
  /** 0 er første e-post, 1 og 2 er oppfølginger */
  step: number;
  label: string;
  delay_days: number;
  subject: string;
  body: string;
  cta: string;
}

export interface OutreachCampaignInput {
  name: string;
  brand: string;
  from_name: string;
  from_email: string;
  reply_to: string | null;
  sender_info: string;
  audience: OutreachAudience;
  max_recipients: number | null;
  test_share: number;
  decide_after_hours: number;
  metric: OutreachMetric;
  daily_cap: number;
  weekdays_only: boolean;
  variants: OutreachVariant[];
}

/** Hvor langt mottakerne har kommet. Hvert tall teller mottakere, ikke e-poster. */
export interface OutreachFunnel {
  recipients: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  landed: number;
  signed_up: number;
  /** Ba om tilgang (kommuner og virksomheter uten Vipps). Den som fikk konto direkte, telles også her. */
  requested: number;
  org: number;
  documents: number;
  paid: number;
  unsubscribed: number;
  bounced: number;
}

export interface OutreachCampaign extends OutreachCampaignInput {
  id: string;
  status: OutreachStatus;
  winner: string | null;
  decided_at: number | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  funnel: OutreachFunnel;
  /** Venter på at testen skal kåre en vinner */
  waiting: number;
  queued: number;
  sent_24h: number;
}

export interface OutreachVariantStats {
  label: string;
  sent: number;
  opened: number;
  clicked: number;
  landed: number;
  requested: number;
  org: number;
}

export type OutreachStage =
  | "waiting"
  | "queued"
  | "stopped"
  | "sent"
  | "delivered"
  | "opened"
  | "clicked"
  | "landed"
  | "signed_up"
  | "requested"
  | "org"
  | "documents"
  | "paid"
  | "unsubscribed"
  | "bounced";

export interface OutreachRecipient {
  id: string;
  org_nr: string;
  org_name: string | null;
  email: string;
  contact: string | null;
  test: boolean;
  variant: string | null;
  step: number;
  status: string;
  stop_reason: string | null;
  next_at: number | null;
  messages: number;
  first_sent_at: number | null;
  last_sent_at: number | null;
  opened_at: number | null;
  clicked_at: number | null;
  landed_at: number | null;
  org_id: string | null;
  stage: OutreachStage;
}

export interface OutreachCampaignDetail extends OutreachCampaign {
  variant_stats: OutreachVariantStats[];
  recipients: OutreachRecipient[];
}

export interface OutreachOverview {
  leads: {
    total: number;
    with_email: number;
    eligible: number;
    brreg_pending: number;
    last_sync: number | null;
    history: number;
    segments: { segment: string; leads: number; with_email: number }[];
  };
  suppressions: number;
  /** Kunder fra før, f.eks. hos LAFT, som aldri får salgs-e-post */
  excluded_orgs: number;
  sent_24h: number;
  /** Tak per døgn for alle kampanjer samlet. Øker gradvis de første dagene. */
  daily_limit: number;
  sender: { from_email: string; shared_with_login: boolean; webhook: boolean; email: boolean };
  campaigns: OutreachCampaign[];
}

export interface OutreachAudiencePreview {
  count: number;
  segments: { segment: string; count: number }[];
  sample: { org_nr: string; name: string | null; email: string; contact: string | null; source: string; documents: number; buildings: number; suppliers: string[] }[];
  skipped: { customers: number; suppressed: number; shared: number; persons: number; unchecked: number; recent: number; other: number };
}

export interface OutreachLead {
  org_nr: string;
  name: string | null;
  org_form: string | null;
  segment: string | null;
  documents: number;
  buildings: number;
  suppliers: string[];
  emails: { email: string; source: string }[];
  registered: boolean;
  customer_org_id: string | null;
  /** Årsaken når virksomheten står på listen over kunder fra før */
  excluded: string | null;
  last_contacted_at: number | null;
  opened: boolean;
  clicked: boolean;
}

export interface OutreachExcludedOrg {
  org_nr: string;
  name: string | null;
  reason: string;
  created_by: string | null;
  created_at: number;
}

export interface OutreachSuppression {
  email: string;
  reason: "unsubscribed" | "bounced" | "complained" | "manual";
  detail: string | null;
  created_at: number;
}
