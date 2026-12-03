/* supabase/functions/admin-team/index.ts — who may use the admin portal.
 *
 * GET  ?action=me               any admin: { email, role, must_change }
 * POST ?action=change-password  any admin: { current, next }
 * GET  ?action=list             head admin only
 * POST ?action=add              head admin only: { email, password }
 * POST ?action=reset            head admin only: { email, password }
 * POST ?action=remove           head admin only: { email }
 *
 * Passwords go straight to Supabase Auth, which stores a hash. They are never
 * logged, stored or returned here. Roles are checked again in SQL (0030).
 */

import { HttpError, configMissing, json, withEnvelope } from "../_shared/http.ts";
import { requireAdminAccount } from "../_shared/admin.ts";
import { rpc } from "../_shared/rpc.ts";

const TIMEOUT_MS = 10_000;

function env(name: string): string {
  // deno-lint-ignore no-explicit-any
  const v = (globalThis as any).Deno?.env?.get(name);
  if (typeof v !== "string" || v === "") throw configMissing(name);
  return v;
}

async function authApi(path: string, method: string, body: unknown, key: string): Promise<Response> {
  try {
    return await fetch(`${env("SUPABASE_URL").replace(/\/+$/, "")}/auth/v1/${path}`, {
      method,
      headers: { apikey: key, Authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError("internal_error");
  }
}

const refuse = (reason: string) => new HttpError("validation_failed", reason, { reason });

function password(value: unknown): string {
  // bcrypt reads at most 72 bytes.
  if (typeof value !== "string" || value.length < 10 || new TextEncoder().encode(value).length > 72) throw refuse("PASSWORD_LENGTH");
  return value;
}

/** Create or update the Auth user behind an admin row, with this password. */
async function setPassword(uid: string, prepared: { email: string; uid: string | null }, pass: string) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const res = prepared.uid
    ? await authApi(`admin/users/${prepared.uid}`, "PUT", { password: pass, email_confirm: true }, key)
    : await authApi("admin/users", "POST", { email: prepared.email, password: pass, email_confirm: true }, key);
  await res.body?.cancel();
  if (!res.ok) {
    console.error("admin password not set", res.status);
    throw refuse("PASSWORD_NOT_SET");
  }
  await rpc("admin_team_activate", { p_admin: uid, p_email: prepared.email });
}

async function adminTeam(req: Request): Promise<Response> {
  const action = new URL(req.url).searchParams.get("action") ?? "";
  // A temporary password opens only these two.
  const early = action === "me" || action === "change-password";
  const account = await requireAdminAccount(req, { allowTemporary: early });

  if (req.method === "GET") {
    if (action === "me") return json({ email: account.email, role: account.role, must_change: account.mustChange });
    if (action === "list") return json({ admins: await rpc("admin_team_list", { p_admin: account.uid }) });
    throw new HttpError("validation_failed", "Unknown action.");
  }
  if (req.method !== "POST") throw new HttpError("validation_failed", "Use GET or POST.");
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Send a JSON body.");
  }

  switch (action) {
    case "change-password": {
      const next = password(body.next);
      const check = await authApi("token?grant_type=password", "POST",
        { email: account.email, password: String(body.current ?? "") }, env("SUPABASE_ANON_KEY"));
      await check.body?.cancel();
      if (check.status === 429) throw refuse("TOO_MANY_TRIES");
      if (!check.ok) throw refuse("CURRENT_PASSWORD_WRONG");
      if (next === body.current) throw refuse("PASSWORD_SAME");
      const res = await authApi(`admin/users/${account.uid}`, "PUT", { password: next }, env("SUPABASE_SERVICE_ROLE_KEY"));
      await res.body?.cancel();
      if (!res.ok) throw refuse("PASSWORD_NOT_SET");
      return json(await rpc("admin_password_changed", { p_uid: account.uid, p_session: account.sessionId }) as Record<string, unknown>);
    }
    case "add":
    case "reset": {
      const pass = password(body.password);
      const prepared = await rpc<{ email: string; uid: string | null }>("admin_team_prepare", {
        p_admin: account.uid, p_email: body.email, p_new: action === "add",
      });
      await setPassword(account.uid, prepared, pass);
      return json({ email: prepared.email });
    }
    case "remove":
      return json(await rpc("admin_team_remove", { p_admin: account.uid, p_email: body.email }) as Record<string, unknown>);
    default:
      throw new HttpError("validation_failed", "Unknown action.");
  }
}

export const handler = withEnvelope(adminTeam);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
