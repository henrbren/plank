import type { PropertyMap, PropertyMapPoint } from "../../shared/types";
import type { Env } from "../env";
import { scopeSql } from "../lib/access";
import { all } from "../lib/db";
import { fillPropertyAddresses, locateBuildings, type LocateResult } from "../lib/resolvar";
import { now } from "../lib/util";

const GEO_URL = "https://ws.geonorge.no/adresser/v1/sok";
const PARCEL_URL = "https://ws.geonorge.no/eiendom/v1/geokoding";
/** Nye oppslag per forespørsel, så kartet svarer selv om porteføljen er stor. */
/** Adresser per kall. Hvert svar har alle punktene, så store porteføljer skal ikke trenge hundre kall. WALL_MS er taket. */
const LOOKUP_LIMIT = 48;
const PARALLEL = 4;
const WALL_MS = 10_000;
const CALL_MS = 6_000;
/** Bygningsnumre som slås opp hos resolvar per forespørsel. Resten tas av cron eller neste henting. */
const LOCATE_LIMIT = 24;
const LOCATE_WALL_MS = 5_000;

interface MapRow {
  id: string;
  name: string;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  building_count: number;
  geo_query: string | null;
  geo_lat: number | null;
  geo_lon: number | null;
}

interface BuildingAddress {
  property_id: string;
  address: string | null;
  postal_code: string | null;
  city: string | null;
}

interface BuildingPoint {
  property_id: string;
  lat: number;
  lon: number;
  street: string | null;
  house_number: string | null;
  house_letter: string | null;
  postal_code: string | null;
  city: string | null;
}

interface GeoHit {
  adressetekst?: string;
  postnummer?: string;
  poststed?: string;
  kommunenavn?: string;
  nummer?: number | string | null;
  bokstav?: string | null;
  representasjonspunkt?: { lat?: number; lon?: number };
}

interface AddressQuery {
  street: string;
  postal: string;
  city: string;
  key: string;
}

function norm(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ");
}

/** «Døvikveien 28 / Døvikveien 22» slås opp som den første adressen. */
function addressQuery(street: string, postal: string, city: string): AddressQuery {
  const first = street.split(" / ")[0]!.trim();
  return { street: first, postal, city, key: `${first.toLowerCase()}|${postal}|${city.toLowerCase()}` };
}

/** Adresser fra Næringsmappa er noen ganger bare matrikkelen: «1508/200/7/0/0 0». */
function parcelOf(street: string): { kommune: string; gnr: string; bnr: string; fnr: string } | null {
  const match = street.match(/^(\d{4})\/(\d+)\/(\d+)(?:\/(\d+))?/);
  if (!match) return null;
  return { kommune: match[1]!, gnr: match[2]!, bnr: match[3]!, fnr: match[4] ?? "0" };
}

/** Husnummer på slutten av adresselinjen, f.eks. «Karl Johans gate 1B». */
function houseNumber(street: string): { number: string; letter: string } | null {
  const match = street.match(/(\d+)\s*([A-Za-zÆØÅæøå])?$/);
  if (!match) return null;
  return { number: match[1]!, letter: (match[2] ?? "").toUpperCase() };
}

function inNorway(lat: number, lon: number): boolean {
  return lat >= 57 && lat <= 82 && lon >= -10 && lon <= 35;
}

/** byPlace: postnummeret stemte ikke. Da må poststedet eller kommunen være lik stedet på eiendommen. */
function pickHit(query: AddressQuery, hits: GeoHit[], byPlace = false): { lat: number; lon: number } | null {
  const wantedPostal = byPlace ? "" : query.postal.replace(/\s/g, "");
  const place = query.city.toLowerCase();
  const number = houseNumber(query.street);
  const matches = hits.filter((hit) => {
    const lat = hit.representasjonspunkt?.lat;
    const lon = hit.representasjonspunkt?.lon;
    if (typeof lat !== "number" || typeof lon !== "number" || !inNorway(lat, lon)) return false;
    if (wantedPostal && hit.postnummer && hit.postnummer.replace(/\s/g, "") !== wantedPostal) return false;
    if (byPlace && hit.poststed?.toLowerCase() !== place && hit.kommunenavn?.toLowerCase() !== place) return false;
    if (number) {
      if (hit.nummer == null || String(hit.nummer) !== number.number) return false;
      const letter = (hit.bokstav ?? "").trim().toUpperCase();
      if (number.letter && letter && letter !== number.letter) return false;
    }
    return true;
  });
  // Uten postnummer og husnummer er «Storgata 1» tvetydig. Da krever vi ett treff.
  if (!wantedPostal && !byPlace && !number && matches.length !== 1) return null;
  const hit = matches[0];
  if (!hit?.representasjonspunkt) return null;
  return { lat: hit.representasjonspunkt.lat!, lon: hit.representasjonspunkt.lon! };
}

async function lookupParcel(parcel: NonNullable<ReturnType<typeof parcelOf>>): Promise<{ lat: number; lon: number } | null> {
  const url = new URL(PARCEL_URL);
  url.searchParams.set("kommunenummer", parcel.kommune);
  url.searchParams.set("gardsnummer", parcel.gnr);
  url.searchParams.set("bruksnummer", parcel.bnr);
  url.searchParams.set("festenummer", parcel.fnr);
  url.searchParams.set("omrade", "false");
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "Plank (plank.vixon.no)" },
    signal: AbortSignal.timeout(CALL_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Geonorge eiendom ${res.status}`);
  const body = (await res.json()) as { features?: { geometry?: { coordinates?: number[] }; properties?: { "hovedområde"?: boolean } }[] };
  const features = body.features ?? [];
  const feature = features.find((f) => f.properties?.["hovedområde"]) ?? features[0];
  const [lon, lat] = feature?.geometry?.coordinates ?? [];
  return typeof lat === "number" && typeof lon === "number" && inNorway(lat, lon) ? { lat, lon } : null;
}

async function lookup(query: AddressQuery): Promise<{ lat: number; lon: number } | null> {
  const parcel = parcelOf(query.street);
  if (parcel) return lookupParcel(parcel);
  const hit = await search(query, true);
  if (hit || !query.postal || !query.city) return hit;
  // Postnummeret kan være gammelt eller en postboks («1400 SKI» for «1424 SKI»).
  return search(query, false);
}

async function search(query: AddressQuery, withPostal: boolean): Promise<{ lat: number; lon: number } | null> {
  const url = new URL(GEO_URL);
  url.searchParams.set("adressetekst", query.street);
  if (withPostal && query.postal) url.searchParams.set("postnummer", query.postal);
  url.searchParams.set("treffPerSide", withPostal ? "5" : "20");
  url.searchParams.set("fuzzy", "false");
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "Plank (plank.vixon.no)" },
    signal: AbortSignal.timeout(CALL_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Geonorge ${res.status}`);
  const body = (await res.json()) as { adresser?: GeoHit[] };
  return pickHit(query, body.adresser ?? [], !withPostal);
}

async function remember(env: Env, orgId: string, propertyId: string, query: string, point: { lat: number; lon: number } | null) {
  await env.DB.prepare(
    `INSERT INTO property_geocodes (property_id, org_id, query, lat, lon, looked_up_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(property_id) DO UPDATE SET
       query = excluded.query,
       lat = excluded.lat,
       lon = excluded.lon,
       looked_up_at = excluded.looked_up_at
     WHERE property_geocodes.org_id = excluded.org_id`,
  )
    .bind(propertyId, orgId, query, point?.lat ?? null, point?.lon ?? null, now())
    .run();
}

function lineOf(point: BuildingPoint): string | null {
  return point.street && point.house_number ? `${point.street} ${point.house_number}${point.house_letter ?? ""}` : null;
}

/**
 * Eiendommer med koordinater. Byggenes egne punkter fra bygningsnummeret brukes først.
 * Ellers slås adressen opp hos Kartverket første gang, og på nytt bare når adressen er endret.
 * Mangler eiendommen adresse, brukes adressen til det første bygget.
 */
export async function propertyMap(env: Env, orgId: string): Promise<PropertyMap> {
  const located: LocateResult = await locateBuildings(env, { orgId, limit: LOCATE_LIMIT, wallMs: LOCATE_WALL_MS }).catch((err) => {
    console.error("Oppslag av bygningsnumre feilet", err instanceof Error ? err.message : err);
    return { looked: 0, more: false, failed: true };
  });
  if (located.looked > 0) {
    await fillPropertyAddresses(env, orgId).catch((err) => console.error("Adresse fra bygningsnummer feilet", err instanceof Error ? err.message : err));
  }

  const props = scopeSql({ property: "p.id" });
  const blds = scopeSql({ building: "b.id" });
  const rows = await all<MapRow>(
    env.DB,
    `SELECT p.id, p.name, p.address, p.postal_code, p.city,
       (SELECT COUNT(*) FROM buildings b WHERE b.property_id = p.id AND ${blds.sql}) AS building_count,
       g.query AS geo_query, g.lat AS geo_lat, g.lon AS geo_lon
     FROM properties p
     LEFT JOIN property_geocodes g ON g.property_id = p.id AND g.org_id = p.org_id
     WHERE p.org_id = ? AND ${props.sql}
     ORDER BY p.name`,
    ...blds.params,
    orgId,
    ...props.params,
  );
  // Bygg har ikke egen adresse. Boligmappa-cachen har den, koblet via bygningsnummeret.
  const buildings = await all<BuildingAddress>(
    env.DB,
    `SELECT b.property_id, bm.address, bm.postal_code, bm.city
     FROM buildings b
     JOIN bm_buildings bm ON bm.org_id = b.org_id AND bm.bmn = b.boligmappa_number
     WHERE b.org_id = ? AND bm.address IS NOT NULL AND trim(bm.address) != '' AND ${blds.sql}
     ORDER BY b.name`,
    orgId,
    ...blds.params,
  );
  const buildingAddress = new Map<string, BuildingAddress>();
  for (const building of buildings) {
    if (!buildingAddress.has(building.property_id)) buildingAddress.set(building.property_id, building);
  }
  const pointRows = await all<BuildingPoint>(
    env.DB,
    `SELECT b.property_id, r.lat, r.lon, r.street, r.house_number, r.house_letter, r.postal_code, r.city
     FROM buildings b
     JOIN resolved_addresses r ON r.building_number = b.building_number
     WHERE b.org_id = ? AND r.lat IS NOT NULL AND r.lon IS NOT NULL AND ${blds.sql}
     ORDER BY b.name`,
    orgId,
    ...blds.params,
  );
  const buildingPoints = new Map<string, BuildingPoint[]>();
  for (const point of pointRows) {
    const list = buildingPoints.get(point.property_id) ?? [];
    list.push(point);
    buildingPoints.set(point.property_id, list);
  }

  const points: PropertyMapPoint[] = [];
  const todo: { id: string; query: AddressQuery }[] = [];
  for (const row of rows) {
    const ownStreet = norm(row.address);
    const placedBuildings = buildingPoints.get(row.id) ?? [];
    const resolvedFallback = ownStreet ? undefined : placedBuildings.find((p) => lineOf(p));
    const fallback = ownStreet
      ? null
      : resolvedFallback
        ? { address: lineOf(resolvedFallback), postal_code: resolvedFallback.postal_code, city: resolvedFallback.city }
        : buildingAddress.get(row.id);
    const street = ownStreet || norm(fallback?.address);
    const postal = ownStreet ? norm(row.postal_code) : norm(fallback?.postal_code);
    const city = ownStreet ? norm(row.city) : norm(fallback?.city);
    const from = street ? (ownStreet ? "property" : "building") : null;
    const base = {
      id: row.id,
      name: row.name,
      address: street || null,
      postal_code: postal || null,
      city: city || null,
      address_from: from as PropertyMapPoint["address_from"],
      building_count: row.building_count,
    };
    if (placedBuildings.length > 0) {
      const lat = placedBuildings.reduce((sum, p) => sum + p.lat, 0) / placedBuildings.length;
      const lon = placedBuildings.reduce((sum, p) => sum + p.lon, 0) / placedBuildings.length;
      points.push({ ...base, lat, lon, geo: "ok" });
      continue;
    }
    if (!street) {
      points.push({ ...base, lat: null, lon: null, geo: "none" });
      continue;
    }
    const query = addressQuery(street, postal, city);
    if (row.geo_query === query.key) {
      const placed = row.geo_lat != null && row.geo_lon != null;
      points.push({
        ...base,
        lat: placed ? row.geo_lat : null,
        lon: placed ? row.geo_lon : null,
        geo: placed ? "ok" : "miss",
      });
      continue;
    }
    points.push({ ...base, lat: null, lon: null, geo: "pending" });
    todo.push({ id: row.id, query });
  }

  const started = Date.now();
  const batch = todo.slice(0, LOOKUP_LIMIT);
  let looked = 0;
  let failed = false;
  let next = 0;
  const worker = async () => {
    while (!failed && next < batch.length && Date.now() - started < WALL_MS) {
      const item = batch[next++]!;
      try {
        const point = await lookup(item.query);
        await remember(env, orgId, item.id, item.query.key, point);
        const target = points.find((p) => p.id === item.id);
        if (target) {
          target.lat = point?.lat ?? null;
          target.lon = point?.lon ?? null;
          target.geo = point ? "ok" : "miss";
        }
        looked += 1;
      } catch (err) {
        failed = true;
        console.error("Adressesøk feilet", err instanceof Error ? err.message : err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, batch.length) }, worker));

  const pending = (!failed && todo.length > looked) || (located.more && !located.failed);
  return {
    points,
    pending,
    warning: failed ? "Adressesøket svarte ikke. Last siden på nytt for å prøve igjen." : null,
  };
}
