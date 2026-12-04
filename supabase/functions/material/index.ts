/* supabase/functions/material/index.ts — read a reviewer, one page at a time.
 *
 * POST ?action=open    { slug }          → title, contents, access, copy ID
 * POST ?action=accept  { product }       the copyright notice
 * POST ?action=page    { product, n }    → { doc, w, h, title, notes }
 *
 * The caller is their verified token. Access, notice and speed limit are
 * checked in SQL (0032) on every page; the clean page never leaves the server.
 */

import { HttpError, json, withEnvelope } from "../_shared/http.ts";
import { requireUser } from "../_shared/auth.ts";
import { rpc } from "../_shared/rpc.ts";
import { pageDocument } from "../_shared/watermark.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function material(req: Request): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Use POST.");
  const uid = await requireUser(req);
  const action = new URL(req.url).searchParams.get("action") ?? "";
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Body must be JSON.");
  }

  if (action === "open") {
    return json(await rpc("material_open", { p_uid: uid, p_slug: String(body?.slug ?? "").slice(0, 200) }) as Record<string, unknown>);
  }
  const product = String(body?.product ?? "");
  if (!UUID.test(product)) throw new HttpError("not_found", "MATERIAL_NOT_FOUND", { reason: "MATERIAL_NOT_FOUND" });
  if (action === "accept") {
    return json(await rpc("material_accept", { p_uid: uid, p_product_id: product }) as Record<string, unknown>);
  }
  if (action === "page") {
    const n = Number(body.n);
    if (!Number.isSafeInteger(n) || n < 1 || n > 1000) throw new HttpError("not_found", "PAGE_NOT_FOUND", { reason: "PAGE_NOT_FOUND" });
    // deno-lint-ignore no-explicit-any
    const p = await rpc<any>("material_page", { p_uid: uid, p_product_id: product, p_n: n });
    if (p.limited) throw new HttpError("validation_failed", "TOO_FAST", { reason: "TOO_FAST" });
    return json({ n: p.n, w: p.w, h: p.h, title: p.title, notes: p.notes, doc: pageDocument(p) });
  }
  throw new HttpError("validation_failed", "Unknown action.");
}

export const handler = withEnvelope(material);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
