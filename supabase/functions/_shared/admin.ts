/* supabase/functions/_shared/admin.ts — the admin gate.
 *
 *   const uid = await requireAdmin(req);   // Requirement 26 criteria 4 to 7
 *
 * Every `admin-*` function starts with this line and performs no privileged work
 * before it returns. Two properties make it worth its own module:
 *
 * 1. The `admins` allowlist is re-read on EVERY call, with the service role,
 *    and nothing is cached — not per process, not per request. Revoking an
 *    admin is a `delete` of one row, and it has to take effect on the very next
 *    request rather than whenever a warm function instance happens to recycle.
 *
 * 2. An `is_admin` claim inside the token is never consulted. Requirement 26
 *    criterion 7 forbids trusting an admin flag from a request body or header,
 *    and a JWT claim is no different in kind: it is minted at sign-in and would
 *    keep asserting privilege for the life of the token after the flag was
 *    turned off. The only authority is the row.
 *
 * Like `requireUser`, the signature takes a `Request` and no identity: the uid
 * checked is the one `requireUser` derived from the verified bearer token, so
 * there is no parameter through which a caller could nominate whose admin flag
 * gets read.
 */

import { HttpError, configMissing } from "./http.ts";
import { verifyRequest } from "./auth.ts";
import { adminCheckRequest, adminState, signedInWithPassword } from "./postgrest.mjs";

/** Ceiling on the profile read, so a stalled database cannot hang the gate. */
const ADMIN_READ_TIMEOUT_MS = 10_000;

function env(name: string): string | undefined {
  try {
    // deno-lint-ignore no-explicit-any
    const value = (globalThis as any).Deno?.env?.get(name);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Ask `public.admin_gate` about one verified uid, with the service role.
 *
 * The service role is required rather than incidental: `admins`
 * and `admin_gate()` are out of reach of client roles. Requirement 26 criterion 6 names the same role for the writes
 * that follow.
 *
 * Not exported. The uid it takes is always the output of `requireUser`, and
 * exporting it would create the identity-shaped parameter this design does not
 * want to exist.
 */
async function readAdminState(uid: string) {
  const supabaseUrl = env("SUPABASE_URL");
  if (!supabaseUrl) throw configMissing("SUPABASE_URL");

  const serviceRoleKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRoleKey) throw configMissing("SUPABASE_SERVICE_ROLE_KEY");

  let response: Response;
  try {
    const check = adminCheckRequest(supabaseUrl, uid);
    response = await fetch(check.url, {
      method: "POST",
      body: check.body,
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        accept: "application/json",
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(ADMIN_READ_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("admin flag read failed", error);
    throw new HttpError("internal_error");
  }

  if (!response.ok) {
    // A failed read is not a denial: reporting it as `not_admin` would tell the
    // owner they had lost access when the database merely hiccupped.
    console.error("admin flag read returned", response.status);
    await response.body?.cancel();
    throw new HttpError("internal_error");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    console.error("admin flag read returned an unreadable body", error);
    throw new HttpError("internal_error");
  }

  return adminState(body);
}

/**
 * The verified user id of an admin caller.
 *
 * Throws `auth_required` (HTTP 401) for every token `requireUser` refuses, and
 * `not_admin` (HTTP 403) when the caller's email is not
 * on the `admins` allowlist — Requirement 26 criterion 5, with zero writes performed on the
 * way out because the gate runs before the handler's first write.
 *
 * ```ts
 * Deno.serve(withEnvelope(async (req) => {
 *   const uid = await requireAdmin(req);
 *   const { email } = await req.json();      // the target, never the caller
 *   return json({ granted: await grantAdmin(email, uid) });
 * }));
 * ```
 */
export async function requireAdmin(req: Request): Promise<string> {
  return (await requireAdminAccount(req)).uid;
}

export interface AdminAccount {
  readonly uid: string;
  readonly email: string;
  readonly role: "owner" | "admin";
  readonly mustChange: boolean;
  readonly sessionId: string | null;
}

/**
 * Like requireAdmin, with the role. Also refuses a session that did not sign in
 * with a password, and — unless `allowTemporary` — one still on the temporary
 * password the head admin gave out.
 */
export async function requireAdminAccount(
  req: Request, { allowTemporary = false }: { allowTemporary?: boolean } = {},
): Promise<AdminAccount> {
  const { uid, claims } = await verifyRequest(req);

  // Re-read on every call. No cache, by design — see note 1 at the top.
  const state = await readAdminState(uid);
  if (!state || !signedInWithPassword(claims)) {
    console.warn("admin denied", { uid });
    throw new HttpError("not_admin");
  }
  if (state.mustChange && !allowTemporary) {
    throw new HttpError("not_admin", "Choose your own password first.", { reason: "PASSWORD_CHANGE_REQUIRED" });
  }
  const sid = claims.session_id;
  return { uid, ...state, sessionId: typeof sid === "string" ? sid : null };
}
