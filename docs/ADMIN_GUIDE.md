# ArkiPrep admin guide

How to run the shop from the admin portal: add courses, upload reviewers, add
questions, and look after students.

## Opening the portal

Go to `/admin` on the website and log in with your admin email and password.
The first time, you log in with a temporary password and must choose your own.
If you forget it, use **Forgot your password?** on the login screen, or ask the head
admin for a new temporary password.

The **Home** screen shows how many courses are live, a **To finish** list of
courses that still need something, and shortcuts to everything below.

## Courses

There are four kinds of course:

| Kind | What students get | Usual price |
|---|---|---|
| **Reviewer** | An HTML reviewer they read online | ₱49 |
| **Quiz pack** | Practice questions for one subject | ₱19 |
| **Full mock board** | One timed exam across all subjects | ₱49 |
| **Free quiz** | Free questions so people can try the site | free |

### Adding a course

1. **Home → Add a …** (choose the kind).
2. Fill in the title, subject, price, description and "What students will be
   able to do". **Save and continue**. The course is now a private draft.
3. Add the content: upload the reviewer file, or add the questions (see below).
4. Add a **cover picture** (optional). Any photo works; it is cropped to fit.
5. Press **Put on the website**. It shows on the site straight away.

To take a course down, press **Hide from website**. Nothing is deleted and
students who bought it keep access. A course that has orders cannot be deleted.

A new price applies to new orders only. **Courses** lists everything in the
order students see it; the first four also appear on the home page.

## Uploading a reviewer

Open the course → **Reviewer file → Choose an HTML file**.

- **One `.html` file, up to 30 MB.** PDF and PowerPoint files are not accepted;
  convert them to HTML first.
- **Pictures must be inside the file** (embedded as `data:` images). Links to
  outside pictures, scripts, videos and forms are removed for safety.
- **Pages are found automatically**, in this order: elements with the class
  `page`, `slide` or `sl`; then `<section>` elements; otherwise the file is
  split at each `<h1>` (or `<h2>`) heading. A file with none of these becomes
  one long page.
- Google Fonts links are kept. Other styles must be in `<style>` tags in the file.

After choosing the file you see every page with a sample watermark. Check them,
then confirm the upload. If the course is live, students see the new file at once.

**Free pages** sets how many pages a logged-in visitor can read before buying.

Older uploads stay under **Older files**; **Use this one again** switches back.

### How reviewers are protected

Students read reviewers online only; there is no download. Every page carries
the reader's name, email and a copy ID (like `AP-1A2B-3C4D`) in light text,
and text copied from the page carries the copy ID invisibly. If you find a
leaked page, open **Students → Find who shared a page** and paste the copy ID
or the copied text to see whose account it came from.

## Questions

Open a quiz course → **Questions**.

- **Add one:** type the question, four choices, click the circle beside the
  correct answer, add an explanation (students see it after submitting) and
  optionally a topic.
- **Add many:** **Paste from a spreadsheet**. Download the template, fill one
  question per row (Answer column: A, B, C or D), copy everything from the
  sheet and paste it, or choose a CSV file. Each row is checked before saving.
  A starter file is in [`docs/templates/quiz-import-template.csv`](templates/quiz-import-template.csv).
- Imported questions arrive as **Waiting for your check**. Press **Approve**
  (or approve all) before students see them.

On a live course, question changes apply to the next attempt a student starts.

## Website

**Website** changes the announcement bar, the exam date and the contact email.
Changing the exam date also moves the access end date of active reviewer
purchases.

**Online payment** (head admin only) opens or closes buying on the website.
While it is closed, buy buttons say "Opening soon" and only admins can pay,
to test. Admins see **Admin: test checkout** under the button on a course
page. While the PayMongo key is a test key, students cannot pay even when
it is open; no real money moves in test mode. Setting up and going live:
[SETUP.md Part 6](SETUP.md#part-6--paymongo-payments).

Payments show up as orders. If the amount paid ever does not match the
order, the course is not unlocked: the order gets the status `on_hold` and
an incident is logged. The admin portal has no screen for these yet: look in
Supabase → Table Editor → `orders` (status `on_hold`) and `payment_incidents`, then
give access by hand if the buyer really paid.

**ALE guide** edits the free guide and cheat sheet pages and turns them on or off.

## Students

Search by full email address to see an account. **Find who shared a page**
traces a leaked reviewer page (see above).

## Head admin only

- **Coupons:** discount codes in percent (100% makes a course free). Set a use
  limit, a last day, or a list of allowed emails, because anyone who gets the
  code can use it. **Make a hard-to-guess code** creates a random one.
  Switch a coupon off at any time.
- **Manage admins:** add or remove admins and give someone a new temporary
  password. Admins can do everything except Coupons and this page.

## Good habits

- Keep your admin password to yourself and change it from **Change password**
  if you think someone saw it.
- Check a course on the website (**See it on the website ↗**) after publishing.
- Keep the original reviewer files somewhere safe outside this repository.
  The repository is public, so paid files must never be committed.
