/* supabase/functions/admin-users/index.ts — who is here (read-only).
 *
 * GET ?action=me   — { is_admin: true } for an admin, 403 for anyone else
 * GET /            — list profiles (paged), each with is_admin
 * GET /?email=...  — find a profile by email (case-insensitive)
 *
 * Admins come from the server-side `admins` allowlist (0015). There is no
 * grant or revoke here: the allowlist is changed in the database.
 */

import { HttpError, configMissing, json, withEnvelope } from "../_shared/http.ts";
import { requireAdmin } from "../_shared/admin.ts";

const TIMEOUT_MS = 10_000;
const PAGE_SIZE = 50;
const PROFILE_COLUMNS = "id,email,display_name,ref_code,created_at";

function env(name: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const v = (globalThis as any).Deno?.env?.get(name);
    return typeof v === "string" && v !== "" ? v : undefined;
  } catch { return undefined; }
}

function serviceContext() {
  const supabaseUrl = env("SUPABASE_URL"); if (!supabaseUrl) throw configMissing("SUPABASE_URL");
  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY"); if (!serviceRoleKey) throw configMissing("SUPABASE_SERVICE_ROLE_KEY");
  return { supabaseUrl, serviceRoleKey };
}

function serviceHeaders(key: string, extra: Record<string, string> = {}): Record<string, string> {
  return { apikey: key, Authorization: `Bearer ${key}`, accept: "application/json", ...extra };
}

function restBase(url: string) { return `${url.replace(/\/+$/, "")}/rest/v1`; }

async function pgFetch(url: string, opts: RequestInit): Promise<{ status: number; body: unknown; headers: Headers }> {
  let res: Response;
  try {
    res = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    console.error("admin-users fetch failed", e);
    throw new HttpError("internal_error");
  }
  let body: unknown = null;
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json") && res.status !== 204) {
    try { body = await res.json(); } catch { body = null; }
  } else {
    await res.body?.cancel();
  }
  return { status: res.status, body, headers: res.headers };
}

function parseTotalCount(contentRange: string | null): number {
  if (!contentRange) return 0;
  const m = contentRange.match(/\/(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
}

// ── Actions ──────────────────────────────────────────────────────────────────

async function listProfiles(searchParams: URLSearchParams, supabaseUrl: string, serviceRoleKey: string): Promise<Response> {
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10));
  const offset = (page - 1) * PAGE_SIZE;
  const email = searchParams.get("email");

  const q = new URLSearchParams({
    select: PROFILE_COLUMNS,
    order: "created_at.desc",
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  // Case-insensitive email filter using PostgREST ilike
  if (email) q.set("email", `ilike.${email.trim().replace(/[\\%_*]/g, "\\$&")}`);

  const { status, body, headers } = await pgFetch(`${restBase(supabaseUrl)}/profiles?${q}`, {
    method: "GET",
    headers: { ...serviceHeaders(serviceRoleKey), prefer: "count=exact" },
  });
  if (status >= 300) throw new HttpError("internal_error", `PostgREST returned ${status}`);
  const { status: aStatus, body: admins } = await pgFetch(`${restBase(supabaseUrl)}/admins?select=email`, {
    method: "GET",
    headers: serviceHeaders(serviceRoleKey),
  });
  if (aStatus >= 300) throw new HttpError("internal_error", `PostgREST returned ${aStatus}`);
  const emails = new Set((admins as Array<{ email: string }>).map((a) => a.email));
  const items = (body as Array<{ email: string | null }>)
    .map((p) => ({ ...p, is_admin: emails.has((p.email ?? "").trim().toLowerCase()) }));
  return json({ items, page, page_size: PAGE_SIZE, total_count: parseTotalCount(headers.get("content-range")) });
}

// ── Main handler ─────────────────────────────────────────────────────────────

async function adminUsers(req: Request): Promise<Response> {
  await requireAdmin(req);
  const { supabaseUrl, serviceRoleKey } = serviceContext();
  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "";

  if (req.method !== "GET") throw new HttpError("validation_failed", "Use GET.");
  if (action === "me") return json({ is_admin: true });
  return await listProfiles(url.searchParams, supabaseUrl, serviceRoleKey);
}

export const handler = withEnvelope(adminUsers);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
