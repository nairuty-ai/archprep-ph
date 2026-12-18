/* supabase/functions/request-payout/index.ts — a student cashes out their
 * referral balance to GCash.
 *
 * POST {}  →  { payout_id, amount }
 *
 * The caller is their verified token. Everything else is SQL request_payout
 * (0022), in one transaction: the whole balance is paid to the mobile number
 * on the profile, a negative ledger row locks the amount, and the student
 * gets a confirmation email (E11). Refusals: MOBILE_REQUIRED, PAYOUT_PENDING, BELOW_THRESHOLD.
 */

import { HttpError, json, withEnvelope } from "../_shared/http.ts";
import { requireUser } from "../_shared/auth.ts";
import { rpc } from "../_shared/rpc.ts";

async function requestPayout(req: Request): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Use POST.");
  const uid = await requireUser(req);
  const result = await rpc<Record<string, unknown>>("request_payout", { p_uid: uid });
  return json({ payout_id: result.payout_id, amount: result.amount });
}

export const handler = withEnvelope(requestPayout);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
