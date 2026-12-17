# SETUP.md — ArkiPrep v2 Deployment Guide

Complete first-time setup: Supabase database, Edge Functions, PayMongo payments, and Cloudflare Workers.
Follow every step in order. You can stop and come back anytime.

**Owner accounts bootstrapped as admins:**
- `rehinaneel@gmail.com`
- `nairutya.84@gmail.com`
- `nairutya.iitp@gmail.com`

---

## Overview

| Layer | Technology | Cost |
|---|---|---|
| Database + Auth | Supabase (free tier) | Free |
| Backend functions | Supabase Edge Functions (Deno) | Free |
| File storage | Supabase Storage | Free (1 GB) |
| Website hosting | Cloudflare Workers (static assets) | Free |
| Payments | PayMongo (GCash, Maya, QR Ph) | Fee per payment (see PayMongo pricing) |

---

## Part 1 — Supabase project

### 1.1 Create the project

1. Go to [supabase.com](https://supabase.com) and sign up / log in.
2. Click **New project**.
3. Set:
   - **Name**: `archprep-ph`
   - **Database password**: generate a strong one and save it somewhere safe
   - **Region**: Southeast Asia (Singapore) — closest to Philippines
4. Wait ~2 minutes for provisioning.

### 1.2 Copy your project credentials

In your project, go to **Project Settings → API**. You need:

| Value | Where to find it |
|---|---|
| **Project URL** | "Project URL" field — looks like `https://XXXX.supabase.co` |
| **anon/public key** | Under "Project API keys" → `anon` `public` |
| **service_role key** | Under "Project API keys" → `service_role` **Keep this secret — never put in frontend code** |

Keep this tab open.

---

## Part 2 — Database migrations

Open **SQL Editor** in your Supabase dashboard. Each step below is one file:
open it in the editor here, copy everything, paste into a **New query**, click **Run**.

| Step | File | What it does |
|---|---|---|
| 1 | `supabase/scripts/00_status.sql` | Read-only: shows which of the 12 migrations are applied |
| 2 | `supabase/scripts/01_reset.sql` | **Wipes** all ArkiPrep tables (test data only!) — skip on a brand-new project |
| 3 | `supabase/scripts/02_all_migrations.sql` | All migrations (0001–0022) in one transaction — any error rolls everything back |
| 4 | `supabase/verify-schema.sql` | Read-only: 130 security/schema checks, summary row should say `ALL CHECKS PASSED` |

`02_all_migrations.sql` is generated from `supabase/migrations/` (all files) —
after changing a migration, regenerate it with `bash supabase/scripts/build_all.sh`.

### 2.1 Admin accounts

Nothing to do by hand. Emails listed in `admin_bootstrap_emails` (migration 0001)
become admins automatically on first sign-in, and step 3 backfills profiles for
accounts that already signed in.

---

## Part 3 — Storage buckets

In your Supabase dashboard, go to **Storage** (left sidebar).

### 3.1 Create two buckets

Click **New bucket** for each:

| Bucket name | Public? | Use |
|---|---|---|
| `thumbnails` | **Yes** (public) | Course cover pictures |
| `materials` | **No** (private) | Kept for older PDF materials only |

Reviewers themselves are not files in Storage: since migration 0032 they are
uploaded as HTML in the admin portal and stored page by page in the database,
where students can only read them through the watermarking reader.

### 3.2 Storage policies

The RLS migrations already added policies for the `materials` bucket.
For the `thumbnails` bucket (public), no extra policy is needed.

---

## Part 4 — Email (SMTP for OTP codes)

By default, Supabase sends OTP emails through their shared SMTP.
For production, configure a custom SMTP so emails land in inboxes reliably.

### 4.1 Option A — Resend (recommended, free 3000 emails/month)

1. Sign up at [resend.com](https://resend.com).
2. Add your domain or use the free `@resend.dev` address for testing.
3. Create an API key.
4. In Supabase: **Project Settings → Auth → SMTP Settings**.
5. Toggle **Enable custom SMTP** on.
6. Fill in:
   - **Host**: `smtp.resend.com`
   - **Port**: `465`
   - **User**: `resend`
   - **Password**: your Resend API key
   - **Sender email**: `noreply@yourdomain.com` (or your Resend test address)
   - **Sender name**: `ArkiPrep`

### 4.2 OTP email template (optional customization)

In Supabase: **Authentication → Email Templates → Magic Link / OTP**.
You can customise the subject and body. Default template works fine.

---

## Part 5 — Edge Functions

### 5.1 Install the Supabase CLI

```bash
npm install -g supabase
supabase login
```

### 5.2 Link your project

In the project root directory (where `supabase/` folder is):

```bash
supabase link --project-ref YOUR-PROJECT-REF
```

Replace `YOUR-PROJECT-REF` with the ref from your project URL
(e.g. if URL is `https://abcdefgh.supabase.co`, the ref is `abcdefgh`).

### 5.3 Set Edge Function secrets

Run each of these (replace the placeholder values):

```bash
# Your Supabase service-role key (from Part 1.2)
supabase secrets set SUPABASE_SERVICE_ROLE_KEY="eyJhbGci..."

# PayMongo secret key (PayMongo dashboard → Developers → API Keys), see Part 6
supabase secrets set PAYMONGO_SECRET_KEY="sk_test_..."

# PayMongo webhook secret (shown when you create the webhook in Part 6.3)
supabase secrets set PAYMONGO_WEBHOOK_SECRET="whsk_..."

# Where PayMongo sends buyers back after paying
supabase secrets set SITE_BASE_URL="https://your-domain"   # the live site address, no trailing slash

# Supabase JWT secret (from Project Settings → API → JWT Settings → JWT Secret)
supabase secrets set SUPABASE_JWT_SECRET="your-jwt-secret"
```

> **Important:** The `SUPABASE_URL` and `SUPABASE_ANON_KEY` are automatically
> injected into Edge Functions by Supabase — you do **not** need to set them.

### 5.4 Deploy all Edge Functions

```bash
supabase functions deploy
```

This deploys all functions defined in `supabase/functions/` at once.
It reads the JWT settings from `supabase/config.toml` automatically.

Verify deployment: in your Supabase dashboard, go to **Edge Functions** — you should
see 24 functions listed, all with a green "Active" status.

---

## Part 6 — PayMongo payments

Buyers pay on PayMongo's own page with **GCash, Maya or QR Ph**. The website
never sees their wallet or card details. A course unlocks only when PayMongo's
signed webhook says the payment is paid; coming back to the site unlocks
nothing by itself.

How it fits together:

- `create-payment` (Edge Function) creates the order in the database, then a
  PayMongo checkout session for exactly that total and that one method.
- `paymongo-webhook` (Edge Function) checks the `Paymongo-Signature`, records
  the event once (`claim_payment_event`, migration 0035), then unlocks the
  course (`apply_payment_paid`). A payment that does not match the order total
  is put **on hold** (status `on_hold`, plus a row in `payment_incidents`) instead of
  unlocking.
- `enrolled.html` waits for the webhook and then says "You're in!".

### 6.1 Keys

PayMongo dashboard → **Developers → API Keys**. There are two pairs:

| Key | Starts with | Use |
|---|---|---|
| Test secret key | `sk_test_` | Testing. No real money moves. |
| Live secret key | `sk_live_` | Real payments. Only after PayMongo approves the business. |

Only the **secret** key is used (on the server). The public key is not needed.
Never put a secret key in `web/`, in git, or in a chat.

### 6.2 Test mode

Put the test key in Supabase (Edge Functions → Secrets, or the CLI):

```bash
supabase secrets set PAYMONGO_SECRET_KEY="sk_test_..."
supabase functions deploy create-payment paymongo-webhook
```

While a **test** key is installed, only admins (people under Admin → Admins)
can start a payment, whatever the website switch says. That matters because
on PayMongo's test page anybody could press "Authorize" and get a course
without paying.

To test, log in with an admin account, open a paid course and press
**Admin: test checkout** (or go to `checkout.html?product=SLUG`). On
PayMongo's page:

- GCash / Maya: a test page opens. **Authorize** = paid, **Fail** = failed.
- QR Ph: in test mode PayMongo shows a **real** QR code. **Do not scan it.**
  Test GCash or Maya instead.

### 6.3 Webhook

PayMongo dashboard → **Developers → Webhooks → Create webhook**:

- **URL**: `https://YOUR-PROJECT-REF.supabase.co/functions/v1/paymongo-webhook`
- **Event**: `checkout_session.payment.paid`

Copy the webhook's secret (`whsk_...`) into Supabase:

```bash
supabase secrets set PAYMONGO_WEBHOOK_SECRET="whsk_..."
```

Test and live mode have **separate** webhooks with separate secrets. When you
go live, create the webhook again in live mode and set its secret.

### 6.4 Going live

1. Wait until PayMongo approves the business account.
2. In live mode, create the webhook again (6.3) and copy its new secret.
3. Set the live secrets and redeploy:
   ```bash
   supabase secrets set PAYMONGO_SECRET_KEY="sk_live_..."
   supabase secrets set PAYMONGO_WEBHOOK_SECRET="whsk_..."   # the live one
   supabase functions deploy create-payment paymongo-webhook
   ```
4. As head admin, buy one cheap course yourself with real money and check it
   unlocks.
5. Admin → **Website → Online payment → Open online payment**. Buy buttons on
   the site switch from "Opening soon" to "Buy now".

To stop sales at any time, press **Close online payment**.

---

## Part 7 — Website (Cloudflare Workers)

### 7.1 Update web/config.js

Open `web/config.js`. Replace the placeholder values with your real credentials:

```js
window.APP_CONFIG = {
  SUPABASE_URL:      'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGci...',  // anon/public key from Part 1.2
};
```

Put the same two values under `vars` in `wrangler.jsonc`; the Worker uses them
to render the ALE guide.

> **Never** put the `service_role` key in `config.js` or `wrangler.jsonc`: both are public.

### 7.2 Deploy to Cloudflare

1. In the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**,
   and pick this GitHub repository.
2. Production branch: `main`. Build command: *(leave empty)*. Deploy command:
   `npx wrangler deploy`.
3. Save. Every push to `main` now deploys. `wrangler.jsonc` publishes only the
   `web/` folder plus the Worker in `worker/`.

### 7.3 Add your custom domain

In Cloudflare: your Worker → **Settings → Domains & Routes → Add → Custom domain**.
Then update the URLs in `web/sitemap.xml` and `web/robots.txt` to the new domain.

### 7.4 Add the site URL to Supabase Auth

In Supabase: **Authentication → URL Configuration**:
- **Site URL**: `https://your-domain.com` (or your `.workers.dev` URL)
- **Redirect URLs**: add `https://your-domain.com/*`

This is required for OTP email links to work correctly.

---

## Part 8 — First-run checklist

Work through this after everything is deployed:

- [ ] **Sign in** at your live URL — you should receive a 6-digit OTP email
- [ ] **Admin access** — sign in as `rehinaneel@gmail.com`, visit `/admin.html` — you should see the admin portal
- [ ] **Create a product** — in admin portal → Products → add one test product, set price, upload a thumbnail, publish it
- [ ] **Test checkout** — with the PayMongo test key, as an admin: product → Admin: test checkout → GCash → Authorize → "You're in!" → My Learning
- [ ] **Verify webhook** — PayMongo → Developers → Webhooks shows the delivery with status 200; Supabase `orders` shows the order as `paid`
- [ ] **Verify enrollment** — the test product should appear in My Learning immediately after payment
- [ ] **Test quiz** (if you have a quiz product) — take a quiz, submit, verify score + explanations appear
- [ ] **Test material download** — open a material from My Learning, verify the signed URL works
- [ ] **Test referral** — visit `/?ref=TESTCODE`, sign in, buy something, check that a referral row appears
- [ ] **Go live** (Part 6.4) when all tests pass

---

## Part 9 — Ongoing admin tasks

See [ADMIN_GUIDE.md](ADMIN_GUIDE.md) for:
- Adding and publishing products
- Managing quizzes and questions
- Granting free access to students
- Processing referral payouts
- Monitoring payment incidents

---

## Troubleshooting

**OTP email not arriving**
→ Check spam/promotions. If consistently missing, configure custom SMTP (Part 4).

**Edge Function returns 401**
→ The JWT secret in secrets may not match the project's JWT secret. Re-run:
`supabase secrets set SUPABASE_JWT_SECRET="..."` and redeploy.

**Payment made but the course did not unlock**
→ PayMongo dashboard → Developers → Webhooks → open the webhook and look at its
deliveries. A 401 means `PAYMONGO_WEBHOOK_SECRET` does not match that webhook
(test and live webhooks have different secrets). A 500 is retried by PayMongo;
look at the Edge Function logs. Orders whose amount did not match are in
Supabase → Table Editor → `orders` with status `on_hold`.

**"Online payment is still being tested" for a student**
→ The installed key is `sk_test_`. Students can only pay with a live key.

**Products not showing on catalog**
→ Make sure the product is set to `published = true` in the admin portal.

**Materials signed URL fails**
→ Check that the `materials` bucket exists and the `material_path` on the product
was set when uploading (admin portal → Products → upload material).
