import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { body } from "../lib/http";
import {
  createTag,
  deleteTag,
  getTag,
  linkDocuments,
  listTags,
  suggestDocumentsForTag,
  suggestTags,
  tagLinkSchema,
  tagPatchSchema,
  tagSchema,
  updateTag,
} from "../services/documentTags";

/** Mapper for dokumenter: /api/orgs/:orgId/document-tags */
export const documentTags = new Hono<AppEnv>();

const actor = (c: Context<AppEnv>) => {
  const u = c.get("user");
  return { type: "user" as const, id: u.id, name: u.name ?? u.email };
};

documentTags.get("/", async (c) => c.json(await listTags(c.env, c.get("orgId"))));

documentTags.post("/", async (c) => c.json(await createTag(c.env, c.get("orgId"), await body(c, tagSchema), actor(c)), 201));

/** AI foreslår nye mapper ut fra dokumentene. Ingenting lagres. */
documentTags.post("/suggest", async (c) => c.json(await suggestTags(c.env, c.get("orgId"))));

documentTags.get("/:id", async (c) => c.json(await getTag(c.env, c.get("orgId"), c.req.param("id"))));

documentTags.patch("/:id", async (c) => c.json(await updateTag(c.env, c.get("orgId"), c.req.param("id"), await body(c, tagPatchSchema), actor(c))));

documentTags.delete("/:id", async (c) => {
  await deleteTag(c.env, c.get("orgId"), c.req.param("id"), actor(c));
  return c.json({ ok: true });
});

/** Legger dokumenter i mappen, eller tar dem ut med remove: true */
documentTags.post("/:id/documents", async (c) => {
  const input = await body(c, tagLinkSchema);
  const res = await linkDocuments(c.env, c.get("orgId"), c.req.param("id"), input.document_ids, { remove: input.remove, actor: actor(c) });
  return c.json({ ok: true, changed: res.changed });
});

/** AI foreslår dokumenter som hører hjemme i mappen. Ingenting lagres. */
documentTags.post("/:id/suggest", async (c) => c.json(await suggestDocumentsForTag(c.env, c.get("orgId"), c.req.param("id"))));
