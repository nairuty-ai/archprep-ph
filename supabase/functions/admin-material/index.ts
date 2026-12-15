/* supabase/functions/admin-material/index.ts — Admin → reviewer upload.
 *
 * GET  ?action=info&course=ID
 * POST ?action=start   { course, file, css, count } → { version }
 * POST ?action=put     { version, pages }
 * POST ?action=finish  { version }
 * POST ?action=set     { course, free?, version? }
 * POST ?action=lookup  { text }   a copy ID, or text copied from a leak
 */

import { HttpError, json, withEnvelope } from "../_shared/http.ts";
import { requireAdmin } from "../_shared/admin.ts";
import { rpc } from "../_shared/rpc.ts";
import { findHiddenMark } from "../_shared/watermark.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refuse = (reason: string) => new HttpError("validation_failed", reason, { reason });

function id(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new HttpError("validation_failed", "Pick a course first.");
  return value;
}

/** Defence in depth: the reader's sandbox and CSP block scripts anyway. */
function unsafe(html: string): boolean {
  return /<\s*(script|iframe|object|embed|form|base|meta|link)\b|\son[a-z]+\s*=|javascript:/i.test(html);
}

async function adminMaterial(req: Request): Promise<Response> {
  const uid = await requireAdmin(req);
  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "";
  if (req.method === "GET" && action === "info") {
    return json(await rpc("admin_material_info", { p_course: id(url.searchParams.get("course")) }) as Record<string, unknown>);
  }
  if (req.method !== "POST") throw new HttpError("validation_failed", "Unknown action.");
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Send a JSON body.");
  }
  switch (action) {
    case "start":
      return json(await rpc("admin_material_start", {
        p_admin: uid, p_course: id(body.course), p_file: String(body.file ?? ""),
        p_css: String(body.css ?? ""), p_count: Number(body.count),
      }) as Record<string, unknown>);
    case "put": {
      const pages = Array.isArray(body.pages) ? body.pages as Record<string, unknown>[] : [];
      if (!pages.length || pages.length > 50) throw refuse("MATERIAL_PAGES");
      for (const p of pages) {
        if (typeof p.html !== "string" || !Number.isSafeInteger(p.n) || !Number.isSafeInteger(p.w) || !Number.isSafeInteger(p.h)) throw refuse("MATERIAL_PAGES");
        if (unsafe(p.html)) throw refuse("MATERIAL_UNSAFE");
      }
      return json(await rpc("admin_material_put", { p_version: id(body.version), p_pages: pages }) as Record<string, unknown>);
    }
    case "finish":
      return json(await rpc("admin_material_finish", { p_admin: uid, p_version: id(body.version) }) as Record<string, unknown>);
    case "set":
      return json(await rpc("admin_material_set", {
        p_admin: uid, p_course: id(body.course),
        p_free: body.free == null ? null : Number.isSafeInteger(body.free) ? body.free : -1,
        p_version: body.version ? id(body.version) : null,
      }) as Record<string, unknown>);
    case "lookup": {
      const text = String(body.text ?? "");
      const copy = /AP-[0-9A-F]{4}-[0-9A-F]{4}/i.exec(text)?.[0] ?? findHiddenMark(text);
      if (!copy) throw refuse("COPY_NOT_FOUND");
      return json(await rpc("admin_copy_lookup", { p_admin: uid, p_copy: copy }) as Record<string, unknown>);
    }
    default:
      throw new HttpError("validation_failed", "Unknown action.");
  }
}

export const handler = withEnvelope(adminMaterial);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
