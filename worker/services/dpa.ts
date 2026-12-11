import { z } from "zod";
import type { Env, SessionUser } from "../env";
import { activityStatement } from "../lib/activity";
import { all, first } from "../lib/db";
import { forbidden, notFound } from "../lib/http";
import { newId, now } from "../lib/util";
import { DPA_VERSION, legalProfile } from "../../shared/legal";
import type { Brand } from "../../shared/brand";
import type { DpaAcceptance, DpaStatus } from "../../shared/types";

const COLUMNS = `id, version, provider, signer_name, signer_title, signer_email, org_name, org_nr, created_at`;

export const dpaAcceptSchema = z.object({
  signer_name: z.string().trim().min(2, "Skriv navnet til den som godtar avtalen").max(120),
  signer_title: z.string().trim().max(120).optional(),
  confirm: z.literal(true, { error: "Bekreft at du kan godta avtalen på vegne av virksomheten" }),
});

export async function dpaStatus(env: Env, orgId: string): Promise<DpaStatus> {
  const org = await first<{ name: string; org_nr: string | null }>(env.DB, `SELECT name, org_nr FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Fant ikke organisasjonen");
  const rows = await all<DpaAcceptance>(env.DB, `SELECT ${COLUMNS} FROM dpa_acceptances WHERE org_id = ? ORDER BY created_at DESC LIMIT 20`, orgId);
  const current = rows.find((r) => r.version === DPA_VERSION) ?? null;
  return { version: DPA_VERSION, current, previous: current ? null : (rows[0] ?? null), org };
}

export async function acceptDpa(
  env: Env,
  orgId: string,
  user: SessionUser,
  brand: Brand,
  input: z.infer<typeof dpaAcceptSchema>,
  ip: string | null,
): Promise<DpaStatus> {
  // Kundestøtte som er logget inn som en bruker, kan ikke inngå avtaler på kundens vegne
  if (user.impersonator) throw forbidden("Avtalen må godtas av kunden selv, ikke i en støtteøkt");
  const org = await first<{ name: string; org_nr: string | null }>(env.DB, `SELECT name, org_nr FROM orgs WHERE id = ?`, orgId);
  if (!org) throw notFound("Fant ikke organisasjonen");
  const provider = legalProfile(brand.id).provider.name;
  const id = newId("dpa");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO dpa_acceptances (id, org_id, version, brand, provider, user_id, signer_name, signer_title, signer_email, org_name, org_nr, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, orgId, DPA_VERSION, brand.id, provider, user.id, input.signer_name, input.signer_title || null, user.email, org.name, org.org_nr, ip, now()),
    activityStatement(env, {
      orgId,
      actor: { type: "user", id: user.id, name: user.name ?? user.email },
      action: "dpa.accepted",
      entityType: "dpa",
      entityId: id,
      summary: `Godtok databehandleravtalen med ${provider} (versjon ${DPA_VERSION})`,
    }),
  ]);
  return dpaStatus(env, orgId);
}
