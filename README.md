# 360+ — Gohit 360 construction implementation

Three apps on one free Supabase backend:

| Part | Folder | Who uses it | Runs on |
| --- | --- | --- | --- |
| Admin dashboard + Client portal | `apps/web` | Gohit 360 Admins, clients | Cloudflare Pages (free) |
| Vendor app | `apps/mobile` | Vendors, contractors, subcontractors | Android + iPhone (Expo) |
| Database, logins, files, rules | `supabase` | everything | Supabase free plan |

## What's built

**Admin (web)**
- Passwordless sign-in (6-digit email code).
- Create a project only with a work-order approval date; site QR code and client access code are generated automatically.
- A client is identified by its representative's email: create more projects with the same email and they are grouped under that client, and the representative sees all of them in the client portal.
- Admins can delete a project that has no active contractors or vendors. Deleting one that does needs the Super Admin, who approves the request on the Projects page.
- Download the QR site sign as a print-ready A4 PDF; replace the code if a sign is lost.
- Invite vendors per project (invite email via Resend), review their documents, approve or return the profile.
- Upload contract packs, approve or return BOQs, issue mobilization plans.
- Admin-only site activity: every check-in/out with time, GPS and delivery log, plus site photos.
- Weekly reports per vendor; compile progress or completion reports for the client; approve payment after the JCF.
- Super Admin **Team** page: make someone an Admin and tick which panels they can use (projects, vendors, client reports, payments).

**Vendor (mobile)**
- Sign in with the invited email (this verifies the email).
- Setup steps: SMS-verified mobile number, trade certification, two government IDs, a utility bill matching the IDs on projects valued at 900,000+ (USD or NGN), then submit for approval.
- After approval: open contract documents, submit BOQ, sign the contract on screen, receive the mobilization plan.
- From the first sign-in, even before setup is finished: scan the site QR on any assigned project to check in (GPS recorded; must be within 500 m when site coordinates are set) and to check out with a delivery log and compressed photos.
- Weekly progress report, due Friday 7 pm in the client's time zone.
- Document expiry reminders at 30, 14, 7 and 0 days; once the profile is approved, check-in is blocked while a required document is expired or rejected.

**Gohit staff (web)**
- Admins create a personal access code per staff member on the **Staff codes** page (shown once, copy button). Codes look like `GH-7K2M-Q9XD-4HTP`, have 60 random bits and are stored only as a hash.
- Staff sign in with the code alone ("Gohit staff? Sign in with your staff code"), no email needed, then on any active project: submit initial site inspection and site reports with photos, scan the site QR sign to check in and out, record inventory and upload receipts.
- Admins can issue a new code or revoke one; revoking signs the person out at once. 8 wrong codes from one address locks it out for 15 minutes.
- Admins see staff check-ins, reports (photo grid), inventory and receipts on each project page.
- Needs the `staff-login` edge function: `supabase functions deploy staff-login --no-verify-jwt`.

**Client (web)**
- Sign in, enter the project access code, view shared reports and contractors.
- Sign the Job Completion Form on screen. That closes the project, deactivates the QR code and starts payment approval.
- Access lasts 30 days after closing; then the project is archived for Admin only.

All rules (who can see what, stage order, expiry blocks, the 30-day window) are enforced in the database with row-level security and server functions, not just in the apps. `supabase/tests` runs the whole flow against Postgres.

## Setup (about an hour, $0)

### 1. Supabase
1. Create a free project at supabase.com. Note the **Project URL**, **anon key** and **service role key** (Settings → API).
2. Install the Supabase CLI, then from this folder:
   ```
   supabase link --project-ref YOUR-PROJECT-REF
   supabase db push
   ```
   (Or paste `supabase/migrations/20261208000000_init.sql` into the SQL editor.)
3. **Auth → Providers → Email**: enable, and set the email OTP length to 6. In **Auth → Email Templates → Magic Link**, include `{{ .Token }}` so emails show the 6-digit code.
4. **Auth → SMTP**: use Resend's SMTP details so sign-in emails aren't limited by Supabase's default sender.
5. **Auth → Providers → Phone**: enable and connect an SMS provider (Twilio, MessageBird, Vonage or Textlocal). Each SMS is paid per message; this is the only usage cost. Only the one-time phone check uses SMS.
6. **Database → Extensions**: enable `pg_cron` and `pg_net`. Edit the two placeholders in `supabase/cron.sql`, then run it in the SQL editor.
7. Deploy the functions and set their secrets:
   ```
   supabase functions deploy dispatch-notifications --no-verify-jwt
   supabase functions deploy send-invite
   supabase secrets set RESEND_API_KEY=re_xxx EMAIL_FROM="Gohit 360 <noreply@yourdomain.com>" APP_ANDROID_URL=... APP_IOS_URL=...
   ```
8. **Make the Super Admin**: sign in once on the web app, then run in the SQL editor:
   ```sql
   update public.profiles set role = 'admin', is_super_admin = true where email = 'you@gohit360.com';
   ```
   Other Admins sign in once, then the Super Admin adds them on the Team page.

### 2. Web app → Cloudflare Pages
```
cd apps/web
cp .env.example .env      # fill in URL and anon key
npm install
npm run dev               # http://localhost:5173
```
Deploy: in Cloudflare Pages, connect the GitHub repo, set root directory `apps/web`, build command `npm run build`, output `dist`, and add the two `VITE_` variables. `public/_redirects` handles page routing.

### 3. Vendor app → Expo
```
cd apps/mobile
npm install               # .npmrc sets legacy-peer-deps (Expo's optional react-dom peer conflicts otherwise)
# put your Supabase URL and anon key in app.json → expo.extra
npx expo start            # scan with Expo Go on a phone to try it
```
For push notifications and store builds: `npm i -g eas-cli`, `eas init` (fills `extra.eas.projectId`), then `eas build -p android`. Android needs the $25 Google Play account; iPhone needs the $99/year Apple Developer Program.

## Testing the database locally
With Postgres 16 installed:
```
cd supabase/tests
createdb t360 && psql -v ON_ERROR_STOP=1 -d t360 -f stub.sql -f ../migrations/20261208000000_init.sql -f ../migrations/20261209000000_harden_functions.sql -f ../migrations/20261210000000_approval_and_balance_payment.sql -f ../migrations/20261210020000_api_role_grants.sql -f ../migrations/20261210030000_admin_invites.sql -f ../migrations/20261211000000_security_hardening.sql -f ../migrations/20261211010000_vendor_web_portal.sql -f test.sql
```
It ends with `ALL TESTS PASSED`.

## Free-tier watch list
- Supabase: 500 MB database, 1 GB files (photos are compressed to about 250 KB each on the phone), paused after 1 week with no activity.
- Resend: 100 emails a day. Only important notices are emailed; the rest go by push.
- Expo EAS: 30 builds a month on the free plan.

## Before going live
- Test the full flow on a real Supabase project with two phones.
- Add your logo and app icons in `apps/mobile/assets`.
- Write store privacy policies (the app collects location, photos and ID documents).
- Decide how long ID documents and photos are kept after a project is archived; nothing is deleted automatically yet.
