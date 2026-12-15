# ArkiPrep — ALE review platform

ArkiPrep sells review materials, practice quizzes and mock exams to people
preparing for the Philippine **Architect Licensure Examination (ALE)**.
Students sign in by email, buy a course, and read or take it on the site.

## How it is built

| Part | Technology | Where |
|---|---|---|
| Website | Plain HTML, CSS and JavaScript modules, no build step | [`web/`](web/) |
| Guide pages | A Cloudflare Worker that server-renders `/ale-guide` | [`worker/`](worker/) |
| Database, auth, storage | Supabase (Postgres with row-level security) | [`supabase/migrations/`](supabase/migrations/) |
| Server logic | Supabase Edge Functions (Deno) | [`supabase/functions/`](supabase/functions/) |
| Hosting | Cloudflare Workers, serving `web/` as static assets | [`wrangler.jsonc`](wrangler.jsonc) |

The server decides prices, grades quizzes and controls access. The browser never
receives correct answers, reviewer files or secret keys.

## Repository layout

```
web/                  the public website: the only folder Cloudflare serves
  *.html              pages (home, catalog, product, exam, viewer, admin, …)
  js/app/             shared site code and one module per page
  js/admin/           the admin portal
  css/  assets/       styles, images, icons
  config.js           public Supabase URL and anon key (no secrets)
worker/               renders the ALE guide and cheat sheet from the database
content/              source JSON for the ALE guide and cheat sheet
supabase/
  migrations/         numbered SQL migrations (never edit an applied one)
  functions/          Edge Functions
  scripts/            build_all.sh and SQL helpers for the SQL Editor
  tests/              Docker database tests
tests/                unit tests (node --test)
docs/                 setup, admin guide, specs, templates
```

## Working on it

```sh
npm test                          # unit tests
bash supabase/tests/run.sh        # database tests (needs Docker)
bash supabase/scripts/build_all.sh  # after changing any migration
```

To view the site locally, serve the `web/` folder, for example
`python3 -m http.server 8080 --directory web`, then open http://localhost:8080.
The guide pages need the Worker; `node tests/helpers/content-preview-server.mjs`
serves them with sample data.

## Deploying

- **Website and Worker:** Cloudflare builds and deploys automatically on every push
  to `main`. Only `web/` and `worker/` are published.
- **Database:** apply new migrations in the Supabase SQL Editor, in number order.
- **Edge Functions:** `supabase functions deploy <name>`.

Full setup from scratch: [`docs/SETUP.md`](docs/SETUP.md).
Running the shop day to day: [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md).
