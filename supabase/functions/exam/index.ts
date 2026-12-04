/* supabase/functions/exam/index.ts — the exam page's server calls.
 *
 * POST ?action=info    { quiz }               before starting
 * POST ?action=start   { quiz }               uses an attempt (or resumes the open one)
 * POST ?action=load    { attempt }            questions without answers + saved answers
 * POST ?action=save    { attempt, answers }   autosave [{question_id, choice, flagged}]
 * POST ?action=submit  { attempt }            grade (idempotent)
 * POST ?action=review  { attempt }            result + items, after submitting only
 *
 * The caller is their verified token; every rule is in SQL (0021, 0033).
 */

import { HttpError, json, withEnvelope } from "../_shared/http.ts";
import { requireUser } from "../_shared/auth.ts";
import { rpc } from "../_shared/rpc.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown, what: string) => {
  if (typeof v !== "string" || !UUID.test(v)) throw new HttpError("not_found", `${what}_NOT_FOUND`, { reason: `${what}_NOT_FOUND` });
  return v;
};

async function exam(req: Request): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Use POST.");
  const uid = await requireUser(req);
  const action = new URL(req.url).searchParams.get("action") ?? "";
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Body must be JSON.");
  }
  const out = (v: unknown) => json(v as Record<string, unknown>);
  switch (action) {
    case "info": return out(await rpc("exam_info", { p_uid: uid, p_quiz: id(body.quiz, "QUIZ") }));
    case "start": return out(await rpc("start_attempt", { p_uid: uid, p_quiz_id: id(body.quiz, "QUIZ") }));
    case "load": return out(await rpc("exam_load", { p_uid: uid, p_attempt: id(body.attempt, "ATTEMPT") }));
    case "save": {
      const answers = Array.isArray(body.answers) ? body.answers.slice(0, 500) : null;
      if (!answers) throw new HttpError("validation_failed", "ANSWERS_INVALID", { reason: "ANSWERS_INVALID" });
      const clean = answers.map((a) => {
        const r = a as Record<string, unknown>;
        return { question_id: id(r?.question_id, "QUESTION"),
                 choice: Number.isSafeInteger(r?.choice) && (r.choice as number) >= 0 && (r.choice as number) < 10 ? r.choice : null,
                 flagged: r?.flagged === true };
      });
      return out(await rpc("save_answers", { p_uid: uid, p_attempt_id: id(body.attempt, "ATTEMPT"), p_answers: clean }));
    }
    case "submit": return out(await rpc("submit_attempt", { p_attempt_id: id(body.attempt, "ATTEMPT"), p_uid: uid, p_auto: false }));
    case "review": return out(await rpc("exam_review", { p_uid: uid, p_attempt: id(body.attempt, "ATTEMPT") }));
    default: throw new HttpError("validation_failed", "Unknown action.");
  }
}

export const handler = withEnvelope(exam);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
