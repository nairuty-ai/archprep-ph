/* supabase/functions/admin-courses/index.ts — Admin → Courses, Questions, Website.
 *
 * GET  ?action=list                 courses, question counts, students
 * GET  ?action=questions&course=ID  that course's live and draft questions
 * POST ?action=save                 { id?, data }            create or edit
 * POST ?action=status               { id, status }           publish / unpublish
 * POST ?action=delete               { id }
 * POST ?action=reorder              { ids }
 * POST ?action=question-save        { course, id?, q, status? }
 * POST ?action=question-remove      { course, id }
 * POST ?action=questions-import     { course, rows }
 * POST ?action=questions-publish    { course }
 * POST ?action=site-setting         { key, value }
 * POST ?action=exam-date            { date }
 * POST ?action=upload-url           { course, kind, type, size } → signed URL
 * POST ?action=upload-done          { course, kind, path, pages? }
 *
 * Every change runs inside one SQL function (0029) that validates, writes and
 * audits in a single transaction, so this file only checks the admin gate,
 * shapes the arguments and signs uploads (files go browser → Storage directly).
 */

import { HttpError, configMissing, json, withEnvelope } from "../_shared/http.ts";
import { requireAdmin } from "../_shared/admin.ts";
import { rpc } from "../_shared/rpc.ts";

const STORAGE_TIMEOUT_MS = 15_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a cover image and a reviewer file may be. Storage enforces it too. */
const UPLOADS = {
  cover: { bucket: "thumbnails", bytes: 5 * 1024 * 1024, types: { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } },
  file: { bucket: "materials", bytes: 50 * 1024 * 1024, types: { "application/pdf": "pdf" } },
} as const;

function env(name: string): string {
  let v: string | undefined;
  try {
    // deno-lint-ignore no-explicit-any
    const raw = (globalThis as any).Deno?.env?.get(name);
    v = typeof raw === "string" && raw !== "" ? raw : undefined;
  } catch { /* unreadable environment */ }
  if (!v) throw configMissing(name);
  return v;
}

function courseId(value: unknown, field = "course"): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new HttpError("validation_failed", "Pick a course first.", { field });
  }
  return value;
}

function optionalId(value: unknown, field: string): string | null {
  if (value == null || value === "") return null;
  return courseId(value, field);
}

async function storage(path: string, init: RequestInit): Promise<Response> {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  try {
    return await fetch(`${env("SUPABASE_URL").replace(/\/+$/, "")}/storage/v1/${path}`, {
      ...init,
      headers: { apikey: key, Authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
    });
  } catch (e) {
    console.error("storage call failed", e);
    throw new HttpError("internal_error");
  }
}

function uploadKind(value: unknown) {
  const limits = UPLOADS[String(value) as keyof typeof UPLOADS];
  if (!limits) throw new HttpError("validation_failed", "Unknown upload.", { field: "kind" });
  return limits;
}

/** A one-time URL the browser sends the file to. Names are never reused, so a
 *  replaced cover shows at once instead of coming from a cache. */
async function uploadUrl(body: Record<string, unknown>): Promise<Response> {
  const course = courseId(body.course);
  const limits = uploadKind(body.kind);
  const type = String(body.type ?? "");
  const size = Number(body.size);
  if (!(type in limits.types)) {
    throw new HttpError("validation_failed",
      body.kind === "cover" ? "The cover must be a JPG, PNG or WebP image." : "The reviewer must be a PDF file.", { field: "file" });
  }
  if (!(size > 0 && size <= limits.bytes)) {
    throw new HttpError("validation_failed",
      `That file is empty or too large. The limit is ${Math.round(limits.bytes / 1024 / 1024)} MB.`, { field: "file" });
  }
  const path = `${course}/${body.kind}-${Date.now()}.${(limits.types as Record<string, string>)[type]}`;
  const res = await storage(`object/upload/sign/${limits.bucket}/${path}`, { method: "POST" });
  const signed = await res.json().catch(() => null) as { url?: string } | null;
  if (!res.ok || !signed?.url) {
    console.error("sign upload returned", res.status);
    throw new HttpError("internal_error", "The upload could not start. Please try again.");
  }
  return json({ path, url: `${env("SUPABASE_URL").replace(/\/+$/, "")}/storage/v1${signed.url}` });
}

/** The browser finished: check the file really arrived, then attach it. */
async function uploadDone(uid: string, body: Record<string, unknown>): Promise<Response> {
  const course = courseId(body.course);
  const limits = uploadKind(body.kind);
  const path = String(body.path ?? "");
  const name = path.slice(course.length + 1);
  if (!path.startsWith(`${course}/`) || !/^(cover|file)-\d+\.(pdf|jpg|png|webp)$/.test(name) || !name.startsWith(`${body.kind}-`)) {
    throw new HttpError("validation_failed", "FILE_INVALID", { reason: "FILE_INVALID" });
  }
  const res = await storage(`object/info/${limits.bucket}/${path}`, { method: "GET" });
  await res.body?.cancel();
  if (!res.ok) throw new HttpError("validation_failed", "FILE_INVALID", { reason: "FILE_INVALID" });
  const pages = Number(body.pages);
  await rpc("admin_course_media", {
    p_admin: uid, p_id: course, p_kind: body.kind, p_path: path,
    p_pages: Number.isSafeInteger(pages) && pages > 0 && pages < 5000 ? pages : 0,
  });
  return json({ path });
}

async function adminCourses(req: Request): Promise<Response> {
  const uid = await requireAdmin(req);
  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "";

  if (req.method === "GET") {
    if (action === "questions") {
      return json({ questions: await rpc("admin_questions_list", { p_course: courseId(url.searchParams.get("course")) }) });
    }
    if (action === "" || action === "list") return json(await rpc("admin_courses_list", {}) as Record<string, unknown>);
    throw new HttpError("validation_failed", `Unknown action: "${action}".`);
  }
  if (req.method !== "POST") throw new HttpError("validation_failed", "Use GET or POST.");

  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; } catch {
    throw new HttpError("validation_failed", "Send a JSON body.");
  }

  switch (action) {
    case "save":
      return json(await rpc("admin_course_save", {
        p_admin: uid, p_id: optionalId(body.id, "id"), p_data: body.data ?? {},
      }) as Record<string, unknown>);

    case "status":
      return json(await rpc("admin_course_set_status", {
        p_admin: uid, p_id: courseId(body.id, "id"), p_status: body.status,
      }) as Record<string, unknown>);

    case "delete":
      return json(await rpc("admin_course_delete", { p_admin: uid, p_id: courseId(body.id, "id") }) as Record<string, unknown>);

    case "reorder": {
      const ids = Array.isArray(body.ids) ? body.ids.map((v) => courseId(v, "ids")) : null;
      if (!ids?.length) throw new HttpError("validation_failed", "Nothing to reorder.", { field: "ids" });
      return json(await rpc("admin_courses_reorder", { p_admin: uid, p_ids: ids }) as Record<string, unknown>);
    }

    case "question-save":
      return json(await rpc("admin_question_save", {
        p_admin: uid, p_course: courseId(body.course), p_id: optionalId(body.id, "id"),
        p_q: body.q ?? {}, p_status: body.status ?? null,
      }) as Record<string, unknown>);

    case "question-remove":
      return json(await rpc("admin_question_remove", {
        p_admin: uid, p_course: courseId(body.course), p_id: courseId(body.id, "id"),
      }) as Record<string, unknown>);

    case "questions-import": {
      if (!Array.isArray(body.rows) || body.rows.length === 0) {
        throw new HttpError("validation_failed", "There were no questions to import.", { field: "rows" });
      }
      return json(await rpc("admin_questions_import", {
        p_admin: uid, p_course: courseId(body.course), p_rows: body.rows,
      }) as Record<string, unknown>);
    }

    case "questions-publish":
      return json(await rpc("admin_questions_publish", { p_admin: uid, p_course: courseId(body.course) }) as Record<string, unknown>);

    case "site-setting":
      return json(await rpc("admin_site_setting", {
        p_admin: uid, p_key: body.key, p_value: body.value,
      }) as Record<string, unknown>);

    case "exam-date": {
      const date = String(body.date ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new HttpError("validation_failed", "Pick a date.", { field: "date" });
      }
      return json(await rpc("set_exam_date", { p_admin: uid, p_date: date }) as Record<string, unknown>);
    }

    case "upload-url": return await uploadUrl(body);
    case "upload-done": return await uploadDone(uid, body);

    default:
      throw new HttpError("validation_failed", `Unknown action: "${action}".`);
  }
}

export const handler = withEnvelope(adminCourses);
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve?.(handler);
