/* ============================================================================
 * config.js — PUBLIC front-end configuration for ArkiPrep (Platform v2)
 * ----------------------------------------------------------------------------
 * This file is served to every visitor. It holds the Supabase project URL and
 * the Supabase anon key and nothing else (Requirement 28.2).
 *
 * The anon key is a public identifier, not a secret: it carries no privilege
 * of its own. Every read it permits is bounded by Row-Level Security, and
 * every privileged action goes through an Edge Function. The service-role key,
 * the HitPay API key, the webhook salt, and the SMTP credentials live only in
 * Edge Function environment variables (see .env.example).
 *
 * DO NOT add any other key here. Brand name, contact email, banner, hero copy,
 * and the referral amount, reward type, payout threshold, and reward scope are
 * all read at runtime from the `settings` table (display-safe keys only), so
 * they are edited in the admin portal rather than in this file.
 *
 * HOW TO FILL IN (see SETUP.md):
 *   Supabase Dashboard → Project Settings → API
 *     Project URL  → SUPABASE_URL
 *     anon public  → SUPABASE_ANON_KEY
 * ==========================================================================*/

window.APP_CONFIG = {
  SUPABASE_URL: "https://iyqzrmdcplbmopruaaah.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_s-MIj3v5ccAv_V99_-A-OQ_btGAFfSV",
};
