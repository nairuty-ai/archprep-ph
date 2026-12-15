/* js/admin/api.js — the admin portal's calls to the server.
 *
 * Everything an admin changes goes through an Edge Function with their login
 * token; the server checks the admins allowlist on every call and validates,
 * writes and audits in one transaction. The portal never writes to the
 * database directly, so a bug here cannot damage anything.
 *
 * The server answers with short reason codes (TITLE_INVALID, NEEDS_FILE, …).
 * MESSAGES turns each one into a sentence a non-technical admin can act on.
 */

import { supabase } from '../supabase.js';

/** Plain-language version of every reason the server can refuse a change. */
const MESSAGES = {
  // Courses
  COURSE_NOT_FOUND: 'That course no longer exists. Reload the page.',
  TYPE_INVALID: 'Choose what kind of course this is.',
  TITLE_INVALID: 'The title needs to be between 3 and 120 characters.',
  SUBJECT_INVALID: 'Choose one subject. Only the full mock board covers all subjects.',
  PRICE_INVALID: 'Enter a price of ₱1 or more (whole pesos).',
  TIME_INVALID: 'Enter how many minutes the exam runs, at least 1.',
  TEXT_TOO_LONG: 'One of the texts is too long. Shorten it and save again.',
  STATUS_INVALID: 'That status does not exist.',
  NEEDS_FILE: 'Upload the reviewer file before you publish this course.',
  NEEDS_QUESTIONS: 'Add at least one question before you publish this course.',
  CHECKOUT_NOT_READY: 'The cheat sheet can be published once online payment is ready.',
  COURSE_IS_LIVE: 'Unpublish the course first, then delete it.',
  COURSE_IN_USE: 'This course has students or orders, so it cannot be deleted. Unpublish it instead.',
  FILE_INVALID: 'That file could not be attached. Please try the upload again.',
  // Questions
  QUESTION_NOT_FOUND: 'That question no longer exists. Reload the page.',
  QUESTION_INVALID: 'The question could not be read. Please re-enter it.',
  QUESTION_TEXT: 'Write the question itself (at least 3 characters).',
  QUESTION_OPTIONS: 'Give between 2 and 6 answer choices, each one filled in.',
  QUESTION_SAME_OPTIONS: 'Two answer choices are the same. Make each one different.',
  QUESTION_ANSWER: 'Mark which choice is the correct answer.',
  QUESTION_SUBJECT: 'Choose the subject this question belongs to.',
  LAST_QUESTION: 'A published course needs at least one question. Add another one first, or unpublish the course.',
  IMPORT_EMPTY: 'No questions were found in that file.',
  IMPORT_TOO_MANY: 'That file has more than 500 questions. Split it into smaller files.',
  // Admins and passwords
  OWNER_ONLY: 'Only the head admin can do this.',
  OWNER_PROTECTED: 'The head admin cannot be changed or removed here.',
  ALREADY_ADMIN: 'This person is already an admin. Use “New temporary password” in the list.',
  ADMIN_NOT_FOUND: 'That admin no longer exists. Reload the page.',
  PASSWORD_LENGTH: 'Use between 10 and 72 characters.',
  PASSWORD_SAME: 'Choose a different password from the current one.',
  CURRENT_PASSWORD_WRONG: 'The current password is not right.',
  PASSWORD_NOT_SET: 'The password could not be saved. Try a longer or different one.',
  TOO_MANY_TRIES: 'Too many tries. Wait a few minutes and try again.',
  PASSWORD_CHANGE_REQUIRED: 'Choose your own password first. Reload the page.',
  // Reviewer files
  MATERIAL_PAGES: 'The pages of that file could not be read. Ask Claude to check the file.',
  MATERIAL_TOO_BIG: 'That file is too large. The limit is 15 MB. Use smaller pictures.',
  MATERIAL_UNSAFE: 'That file contains code that is not allowed. Ask Claude to check the file.',
  MATERIAL_INCOMPLETE: 'Some pages did not arrive. Please upload the file again.',
  MATERIAL_NOT_FOUND: 'That upload no longer exists. Please upload the file again.',
  FREE_PAGES: 'Enter a number of free pages from 0 to 50.',
  COPY_NOT_FOUND: 'No copy ID was found, or it does not belong to anyone.',
  // Coupons
  COUPON_CODE: 'The code needs 3 to 32 letters, numbers, - or _, without spaces.',
  COUPON_PERCENT: 'Enter a discount from 1 to 100 percent.',
  COUPON_LIMIT: 'Enter how many times it can be used, at least 1, or leave it empty.',
  COUPON_DATE: 'The last day has to be today or later, or leave it empty.',
  COUPON_EXISTS: 'That code already exists. Choose another one.',
  COUPON_NOT_FOUND: 'That coupon no longer exists. Reload the page.',
  COUPON_USED: 'This coupon was already used, so it is kept for the records. Switch it off instead.',
  // Settings
  SETTING_INVALID: 'That setting cannot be changed here.',
  EMAIL_INVALID: 'Enter a valid email address.',
  EXAM_DATE_INVALID: 'The exam date has to be in the future.',
  STALE_CONTENT: 'Someone else saved this page while you were editing. Reload and redo your change.',
};

export class AdminError extends Error {
  constructor(message, { reason = null, field = null } = {}) {
    super(message);
    this.reason = reason;
    this.field = field;
  }
}

function base() {
  const url = window.APP_CONFIG?.SUPABASE_URL?.replace(/\/+$/, '');
  if (!url) throw new AdminError('The site is not configured. Tell Claude: APP_CONFIG.SUPABASE_URL is missing.');
  return `${url}/functions/v1`;
}

async function token() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token ?? null;
}

/**
 * Call an admin Edge Function.
 * @param {string} path e.g. 'admin-courses?action=save'
 * @param {{ method?: string, body?: unknown }} [opts]
 */
export async function call(path, { method = 'GET', body } = {}) {
  const access = await token();
  if (!access) throw new AdminError('Your session ended. Please log in again.', { reason: 'auth_required' });

  const headers = { apikey: window.APP_CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${access}` };
  if (body !== undefined) headers['content-type'] = 'application/json';

  let res;
  try {
    res = await fetch(`${base()}/${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AdminError('You seem to be offline. Check your connection and try again.', { reason: 'network' });
  }

  let payload = null;
  try { payload = await res.json(); } catch { /* not JSON */ }

  if (res.status === 401 || payload?.code === 'auth_required') {
    throw new AdminError('Your session ended. Please log in again.', { reason: 'auth_required' });
  }
  if (!res.ok || payload?.ok === false) {
    const reason = payload?.details?.reason ?? null;
    throw new AdminError(
      MESSAGES[reason] ?? payload?.message ?? 'Something went wrong. Please try again.',
      { reason: reason ?? payload?.code ?? 'error', field: payload?.details?.field ?? null },
    );
  }
  return payload;
}

/** Why a question could not be imported, in words. */
export const importReason = (reason) => MESSAGES[reason] ?? reason;

export const adminApi = {
  // Who is here
  me: () => call('admin-team?action=me'),
  changePassword: (current, next) => call('admin-team?action=change-password', { method: 'POST', body: { current, next } }),

  // Manage admins (head admin only)
  team: () => call('admin-team?action=list'),
  addAdmin: (email, password) => call('admin-team?action=add', { method: 'POST', body: { email, password } }),
  resetAdmin: (email, password) => call('admin-team?action=reset', { method: 'POST', body: { email, password } }),
  removeAdmin: (email) => call('admin-team?action=remove', { method: 'POST', body: { email } }),

  // Coupons (head admin only)
  coupons: () => call('admin-coupons?action=list'),
  saveCoupon: (id, data) => call('admin-coupons?action=save', { method: 'POST', body: { id, data } }),
  couponActive: (id, active) => call('admin-coupons?action=active', { method: 'POST', body: { id, active } }),
  deleteCoupon: (id) => call('admin-coupons?action=delete', { method: 'POST', body: { id } }),

  // Reviewer files
  materialInfo: (course) => call(`admin-material?action=info&course=${encodeURIComponent(course)}`),
  setMaterial: (body) => call('admin-material?action=set', { method: 'POST', body }),
  findCopy: (text) => call('admin-material?action=lookup', { method: 'POST', body: { text } }),
  /** Pages go up in parts of about 1 MB; students switch only when all are in. */
  async uploadMaterial(course, name, { css, pages }, progress) {
    const post = (action, body) => call(`admin-material?action=${action}`, { method: 'POST', body });
    const { version } = await post('start', { course, file: name, css, count: pages.length });
    let part = [];
    let size = 0;
    for (const [i, p] of pages.entries()) {
      part.push(p);
      size += p.html.length;
      if (size > 1e6 || part.length >= 40 || i === pages.length - 1) {
        await post('put', { version, pages: part });
        progress?.(i + 1, pages.length);
        part = [];
        size = 0;
      }
    }
    return post('finish', { version });
  },

  // Courses
  courses: () => call('admin-courses?action=list'),
  saveCourse: (id, data) => call('admin-courses?action=save', { method: 'POST', body: { id, data } }),
  setStatus: (id, status) => call('admin-courses?action=status', { method: 'POST', body: { id, status } }),
  deleteCourse: (id) => call('admin-courses?action=delete', { method: 'POST', body: { id } }),
  reorder: (ids) => call('admin-courses?action=reorder', { method: 'POST', body: { ids } }),
  async upload(course, kind, file, pages = 0) {
    const post = (action, body) => call(`admin-courses?action=${action}`, { method: 'POST', body });
    const { url, path } = await post('upload-url', { course, kind, type: file.type, size: file.size });
    let res;
    try {
      res = await fetch(url, { method: 'PUT', headers: { 'content-type': file.type }, body: file });
    } catch {
      throw new AdminError('The upload was interrupted. Check your connection and try again.', { reason: 'network' });
    }
    if (!res.ok) throw new AdminError('The file could not be stored. Please try again.');
    return post('upload-done', { course, kind, path, pages });
  },

  // Questions
  questions: (course) => call(`admin-courses?action=questions&course=${encodeURIComponent(course)}`),
  saveQuestion: (course, id, q, status) => call('admin-courses?action=question-save', { method: 'POST', body: { course, id, q, status } }),
  removeQuestion: (course, id) => call('admin-courses?action=question-remove', { method: 'POST', body: { course, id } }),
  importQuestions: (course, rows) => call('admin-courses?action=questions-import', { method: 'POST', body: { course, rows } }),
  publishQuestions: (course) => call('admin-courses?action=questions-publish', { method: 'POST', body: { course } }),

  // Website
  setting: (key, value) => call('admin-courses?action=site-setting', { method: 'POST', body: { key, value } }),
  examDate: (date) => call('admin-courses?action=exam-date', { method: 'POST', body: { date } }),

  // Students
  students: (params) => call(`admin-users${params ? '?' + new URLSearchParams(params) : ''}`),

  // ALE guide and cheat sheet
  content: () => call('admin-content'),
  saveContent: (body) => call('admin-content?action=save', { method: 'POST', body }),
  restoreContent: (version_id) => call('admin-content?action=restore', { method: 'POST', body: { version_id } }),
  contentSettings: (body) => call('admin-content?action=settings', { method: 'POST', body }),
};
