# SeniorSetu
Plain HTML/CSS/JS + Supabase. No build step.

## 1. Supabase
**Already done:** the `seniorsetu` project (ap-south-1) has its database set up and `config.js` is filled in. Do NOT run the SQL files again. The SQL steps below are only for a new project.
1. Create a new project. In the SQL Editor run `supabase/schema.sql` in full (new projects only; do not run any older schema). Then run `supabase/features.sql`, then `supabase/more.sql`.
2. Authentication > Sign In / Providers: keep Email and "Confirm email" ON.
3. Copy the URL and anon/publishable key from Project Settings > API into `config.js`. NEVER the `service_role` / secret key.
4. Also set SUPPORT_EMAIL in `config.js`.

**Pricing update (₹50 contact fee, ₹30 senior payout):** on the existing project run `supabase/update_pricing.sql` once in the SQL Editor. Without it, requests will fail because the database still expects ₹10.

**UTR rules:** run `supabase/utr_rules.sql` once (a reused UTR is cancelled and logged in the admin page).

**Speed:** also run `supabase/speed_indexes.sql` once (safe to repeat). It adds database indexes so lists and dashboards load faster.

## 2. GitHub and Vercel
1. Extract the ZIP. Upload the files INSIDE the `seniorsetu` folder to a GitHub repo (not the ZIP itself). `index.html` must be at the repo root.
2. Vercel > Add New > Project > import the repo. Framework Preset: Other. Leave the build command empty. Deploy.
3. In Supabase > Authentication > URL Configuration, add your Vercel link as Site URL and Redirect URL (needed for email confirmation and password reset).

## 3. Admin
Sign up on the website with the admin email as a normal user and confirm the email. Then in the Supabase SQL Editor run:

    update public.user_profiles set role = 'admin'
    where id = (select id from auth.users where email = 'YOUR_EMAIL');

Admin page: `/#/admin`. Never write the password anywhere in the code.

## 4. Payments
OFF at the start. Before turning them on, check that your UPI account may accept business payments, the rules/tax position, and 18+ or guardian checks.
A UTR is not proof: only press Verify after matching the UTR, amount and money received in your own bank/UPI history.
The 48-hour expiry is applied when an admin opens the dashboard. You send refunds and withdrawals manually.

## Before launch
- [ ] Run the full flow with two or three test accounts
- [ ] Have Terms / Privacy / Refund drafts reviewed by a professional
- [ ] Review Supabase Auth rate limits and CAPTCHA

## Account deletion
On request, the senior profile is hidden. An admin removes the data and Storage files from Supabase manually
(settle any pending refund / withdrawal first). "Remove photo" does not delete the file from Storage.

## Not built yet
Payment gateway (Razorpay), webhooks and automatic refunds; Next.js/TypeScript; email notifications; inviting other admins;
OTP; seed/demo data. Set login rate limits and CAPTCHA in Supabase settings (the site only limits requests and reports).
Explore filters and pagination run in the browser; with very many profiles you will need server-side pagination.
`config.js` is used instead of `.env`. There is no preview before a photo upload.

## Testing
The flow from signup to withdrawal, block, re-login and deletion request was run in a browser against a local PostgreSQL.
Supabase auth, API and storage were stand-ins in testing. Every filter except search, password reset, email confirmation,
real file upload/viewing, the UPI link and Vercel were NOT tested.
