# SUPPRO freemium release: handover

Status on 28 November 2026: implemented and tested locally. **Nothing has been
deployed, committed or pushed.** No store build has been touched. Production
was only inspected (section 4.1). This document is based on the code in this
working tree.

Update 10 December 2026: the allowance migration and the ten Phase 1 functions
are now deployed. Fixes from testing the development build are local only;
section 10 lists them, the cause of the subscription-status warning, and what
needs deploying.

**Evidence enforcement is deferred, not completed.** The lockdown migration
would break every app version currently installed, so it now lives in
`supabase/migrations-deferred/` until Phase 3. Until then, detailed evidence,
benefit rows and product rankings remain readable through the public API.
Read section 1 before deploying anything.

The 14 December measurement release has its own [Phase 1 handover](measurement.md), including local verification, deployment order and rollback. Section 12 summarises the NIH safeguards and the privacy choices screen added locally on 14 December: **Stage A and Stage B can ship together**, with the NIH safeguards.

---

## 1. Release blockers

| # | Blocker | What to do |
|---|---------|------------|
| B1 | ~~`supabase db push` would apply the evidence lockdown in Phase 1.~~ **Mitigated.** The lockdown is now `supabase/migrations-deferred/202611280002_protect_premium_evidence.sql`, unchanged (sha256 `c6849e2e…655b`). The CLI never reads that directory. `npm run check:migrations` fails if the file, a copy of it, or any SQL with the same effect appears in `supabase/migrations/`, or if the deferred file is edited. | Run `npm run check:migrations` before every Phase 1 push (section 4). Phase 3 reintroduction: `supabase/migrations-deferred/README.md`. |
| B2 | The app has no minimum-version or forced-update check, and no `expo-updates`. Installed builds can't be told to update. | Decide when phase 3 happens, accepting that older builds break then. Optionally ship a minimum-version check in this release so phase 3 can force updates. Until phase 3, Premium evidence and rankings are still readable by anyone holding the public anon key, which ships in every app. |
| B3 | Phone and store checks haven't been done (section 7). | Run them against the test backend (section 8) before production. |
| B4 | Healthcare API is wired to its published OpenAPI spec (0.2.1) but has never been called live. The trial key isn't set anywhere, and the trial allowance is unknown. | Set the key on the test backend only and make one controlled lookup (section 8.4). |
| B5 | ~~Deployment state of the earlier Stacks work unknown.~~ **Resolved for production (section 4.1).** All six Stacks migrations are recorded and their objects exist. `profile-avatar` and `delete-account` were deployed after their last local change. The live `stacks-discovery` (v2) predates this release's changes, so it is redeployed in Phase 1. The test backend still needs everything (section 8). | None for the database; the function redeploys are in Phase 1. |
| B6 | The whole change set (this release and the earlier Stacks work) is uncommitted. Function rollback needs a known previous source. | Commit on a release branch and tag what is deployed before phase 1. |
| B7 | A production-like bundle hasn't been inspected for leftover provider keys. The local `.env` (and possibly EAS environment variables) still contain `EXPO_PUBLIC_GO_UPC_API_KEY` and `EXPO_PUBLIC_EAN_SEARCH_TOKEN`. No app code reads them now, so Expo shouldn't inline them. | Remove both from `.env` and EAS environment variables. Build once and search the bundle for the key values before submitting. |
| B8 | The Go-UPC and EAN-Search keys shipped inside installed builds, so they must be treated as public. | Rotate both in phase 3 (rotating earlier breaks lookups in old builds; rotate at once if you see abuse). Set the new values only as server secrets. |

---

## 2. What changed

### Product rules (as implemented)

| Area | Free | Premium |
|------|------|---------|
| Scans (barcode and photo share one allowance) | 3 successful scans per calendar month, resetting 00:00 UTC on the 1st. Failed scans aren't counted. Adding a product the server confirmed is missing (photo-assisted) is free (section 10.2). | No monthly limit |
| Product details | Identity, label ingredients and amounts, overall score, red-to-green rating, safety information | Plus benefit scores, study summaries, references, and dose-adequacy assessments ("Meets target dose", "Underdosed", ...) |
| Tracker evidence badges ("Good evidence", "Poor evidence") | Shown (from the free overall score) | Shown |
| Rankings (ingredient, product, by benefit) | Locked entry that opens the paywall; no ranking data is requested | Full |
| Own Stack (the Tracker): add, edit, delete, mark taken, share | Free, no limit | Free |
| Discover People: search by username, previews | Free | Free |
| Opening another member's full Stack | 1 per month. Refreshing within one viewing (up to 15 minutes, until the screen is closed) is free; reopening is a new view. Own, empty, private and failed opens are never counted. | No monthly limit |
| AI chat, AI summary, adherence, health metrics, favourites | Unchanged: Premium | Unchanged |

### Decisions taken during implementation (please confirm)

1. **Tracker free.** Adding, editing and ticking supplements was Premium. The
   shareable Stack *is* the Tracker, so "own stacks free" required this.
2. **Ingredient overall scores stay visible.** An ingredient's
   `evidence_score` is that ingredient's free overall score on its own page, so
   it stays readable everywhere. Benefit scores and evidence text are locked.
3. **One Stack per member.** The existing model (one public Stack mirroring the
   Tracker) was kept; there are no multiple named Stacks, so no create, rename
   or delete of separate Stacks.
4. **Paywall offering.** In-app upgrades show the RevenueCat **current**
   offering, or the **lapsed** offering for members who previously had the
   entitlement. Previously the in-app paywall always used the lapsed offering.
   Prices and trials come from RevenueCat.

### Database (1 new migration, 1 deferred)

| File | Effect | Safe for installed apps? |
|------|--------|--------------------------|
| `202611280001_add_monthly_allowances.sql` | Server-only tables `account_entitlement_cache` and `monthly_usage_operations`. Service-role-only functions `admit_monthly_usage`, `finalize_monthly_usage`, `release_monthly_usage`, `get_monthly_usage`, `open_stack_view` and `end_stack_view`. Widens the `supplement_products_master` verification check (`NOT VALID`) to allow `healthcare_api_unverified` and `open_food_facts_unverified`. | Yes (additive) |
| `migrations-deferred/202611280002_protect_premium_evidence.sql` (**deferred, not applied, not in `supabase/migrations/`**) | Stops `anon` and `authenticated` reading `supplements.evidence` and `supplement_benefits`, and calling `get_product_benefit_rankings()`. Other `supplements` columns stay readable through column grants. | **No**: Phase 3 only (section 3) |

### Edge Functions

| Function | Change | Needs |
|----------|--------|-------|
| `account-access` | **New.** Tier, capabilities and monthly allowances for the app. | 202611280001 |
| `scan-barcode` | **New.** Scan admission plus Healthcare API, Go-UPC, EAN-Search and Open Food Facts, all server-side. | 202611280001 |
| `premium-content` | **New.** Evidence and rankings for verified Premium members (service role). | none (works before or after 202611280002) |
| `scan-supplement-photos` | Free members can photo scan within the allowance. Requests without a scan id are accepted only from Premium members (older app builds). | 202611280001 |
| `stacks-discovery` | Search free. New `preview`, `view_stack` and `end_view` actions. The legacy `profile` action stays Premium-only. | 202611280001 and the Stacks migrations |
| `search-supplement-products`, `resolve-supplement-product`, `enrich-product-image`, `queue-missing-active-ingredients` | Premium requirement removed; signed-in members with existing rate limits. | none |
| `persist-go-upc-product` | Accepts the provisional `healthcare_api` source. | 202611280001 (verification check) |
| `profile-avatar`, `delete-account` | From the earlier Stacks work (deployment state unknown, B5). | Stacks migrations |

New rate-limit keys (in `_shared/quota-policy.js`, no migration needed):
`account_access`, `scan_barcode`, `premium_content`.

### App (store build required)

- **Short onboarding:**
  - Welcome, "Stacks add up", "Safety first", the four evidence slides and the educational notice, then sign-up.
  - After sign-in, a profile step asks only for missing fields: name, age (18–120), username, and an optional photo.
  - On iOS, a one-time optional Apple Health offer; then the free home screen.
  - The questionnaire, rating, referral, book-offer, paywall and loading steps are gone from first run. "Retake questionnaire" was removed from Settings on 17 December 2026 (section 22).
- **Existing accounts** skip onboarding and are asked only for missing profile fields (usually a username). Sign-up no longer overwrites existing profile fields with blanks.
- **Scanner:** "N of 3 free scans remaining this month"; the paywall is offered before any lookup when none are left.
- **Product pages** are free, with a "Research evidence" lock. **Rankings** show a locked entry.
- **Discover People:** search and previews are free. A member's Stack opens only from an explicit "View Stack" button, so tapping a search result never spends the monthly view.
- **"Share my Stack"** shares only a link: `suppro://people/<public_id>` until the website is set up, then an https link ([shared Stack links](stack-links.md)).
- **Settings** leads with a SUPPRO Premium section (upgrade or manage, plus restore). The paywall opens over the current screen; "Not now" goes back.
- **Provider keys are no longer in the app:** `app.config.js` and `src/lib/runtimeConfig.js` no longer carry the Go-UPC or EAN-Search keys, and the client helpers that used them were deleted.

---

## 3. Compatibility with installed app versions

Checked against the committed app code (`git HEAD`, 3ddbf0c), the closest
available stand-in for the build in the stores.

| Backend change | Effect on installed builds |
|----------------|----------------------------|
| `202611280001` | None. |
| Deferred `202611280002` (evidence lockdown) | **Breaks them for every user, Premium included.** The installed app selects `evidence` and `supplement_benefits(*)` in `getSupplement.js`. That one query feeds product details, scan-result hydration, onboarding provisioning and tracked evidence scores, and it fails outright with "permission denied". The Rankings tab, benefit ranking screen, AI chat and the product-detail benefit ranks also read `supplement_benefits` directly, and product rankings call `get_product_benefit_rankings()` directly. |
| `scan-supplement-photos` | Installed builds don't send a scan id. Premium members are unaffected; free members couldn't reach photo scanning in those builds anyway. During a RevenueCat outage with no cached answer it now returns 503 instead of 502. |
| `stacks-discovery` | The legacy `profile` action behaves as before (Premium-only). The committed app has no Discover People screens. |
| Search, resolve, image enrichment, ingredient queue | Looser (no Premium requirement): no breakage. |
| Rotating the Go-UPC and EAN-Search keys | Installed builds call those providers directly with the embedded keys. After rotation their lookups fail, and scanning falls back to Open Food Facts and then "not found". |

The new app works with the backend **before and after** `202611280002` (it
never reads the protected data directly). Free members on the new app get
`premium_required` from `premium-content`, so the app's locks are enforced
server-side even before phase 3.

---

## 4. Rollout order

Do all of this on the **test backend first** (section 8), then repeat on
production.

### 4.1 Production deployment state (verified 28 November 2026)

**How it was checked:**
- GET requests to the production REST and Functions endpoints with the public
  anon key, asking for zero rows.
- Postgres reports a missing column even without access to its table, so "does
  not exist" means missing and "permission denied" means present. Control
  requests for names that can't exist confirmed each error code.
- `supabase functions list` (Management API, read-only).
- One `SELECT` on `supabase_migrations.schema_migrations` via
  `supabase db query --linked`.

That last command printed "Initialising login role...": the CLI sets up a
temporary login role for `--linked` database commands. That is a small change
on production, made outside the deployment steps here. No other `--linked`
command was run.

| Migration | Recorded in production history | Objects present | Evidence |
|-----------|--------------------------------|-----------------|----------|
| `202611140001_add_public_profiles_and_stacks` | yes | yes | `public_profiles` and `stacks` tables; `preview_public_stack_items()` |
| `202611140002_remove_public_profile_display_name` | yes | yes | `public_profiles.display_name` does not exist |
| `202611150001_add_stacks_safety` | yes | yes | terms columns; `public_profile_blocks`, `public_profile_reports` and `public_profile_moderation` tables; `current_stacks_community_terms_version()` |
| `202611150002_add_stacks_discovery` | yes | yes | `search_stacks_profiles()`, `get_stacks_profile()` |
| `202611160001_add_stacks_profile_pictures` | yes | yes | `public_profile_avatars` table; `public_profile_reports.reported_avatar_path` column; `stacks_profile_avatar_state()` |
| `202611170001_add_username_change_cooldown` | yes | yes | `public_profiles.username_changed_at` |
| `202611280001_add_monthly_allowances` | **no** | **no** | `account_entitlement_cache` and `monthly_usage_operations` not found |
| deferred `202611280002_protect_premium_evidence` | no | **no** (still readable) | `anon` can read `supplements.evidence` and `supplement_benefits` |

Production history has **30** migrations, the latest `202611170001`. That
matches the 30 local files up to that version, by count and latest version.
Function bodies (for example `get_stacks_profile` returning `avatar_path`) and
the full version list weren't compared. `supabase db push --dry-run` in Phase 1
confirms the set.

| Edge Function | Deployed | Version and date (UTC) | Phase 1 action |
|---------------|----------|------------------------|----------------|
| `profile-avatar` | yes | v1, 15 Nov 15:00 (local unchanged since 15 Nov 14:17) | none needed |
| `delete-account` | yes | v15, 15 Nov 15:01 (local unchanged since 15 Nov 14:18; includes photo cleanup) | none needed |
| `stacks-discovery` | yes | v2, 15 Nov 15:01 | **redeploy** (free search, preview, metered viewing) |
| `scan-supplement-photos` | yes | v66, 6 Oct | **redeploy** |
| `search-supplement-products`, `resolve-supplement-product` | yes | v1, 23 Jul | **redeploy** |
| `enrich-product-image`, `queue-missing-active-ingredients`, `persist-go-upc-product` | yes | v25, v18, v13 | **redeploy** |
| `account-access`, `scan-barcode`, `premium-content` | **no** | none | **deploy** |

### 4.2 Prerequisites of the new onboarding

| Needed by | Prerequisite | Production |
|-----------|--------------|------------|
| Profile step: save name and age | `profiles` (baseline) | present |
| Profile step: claim username (`createPublicProfile` selects `user_id, public_id, username, username_changed_at, profile_visibility, stack_visibility, community_terms_accepted_at`) | `202611140001`, `202611140002`, `202611150001` (terms columns, username filter), `202611170001` (`username_changed_at`, cooldown trigger) | present |
| Profile step: optional photo | `profile-avatar` function, `202611160001` (bucket, `public_profile_avatars`, `set_stacks_profile_avatar`) | present |
| Gate: missing profile fields | `profiles.name`, `profiles.age`, `public_profiles.username` | present |
| Account deletion after the profile step | `delete-account` (photo cleanup) and `stacks_profile_avatar_state()` from `202611160001` | present |
| Apple Health step | none on the backend | n/a |

**Nothing the onboarding itself needs is missing in production.** Everything
straight after onboarding is, though, so Phase 1 must finish before the new
build ships:
- **Scanner:** `scan-barcode` and `202611280001`.
- **Allowance labels and Settings:** `account-access`.
- **Evidence for Premium members:** `premium-content`.
- **Free search, photo scans and Discover People:** the redeployed functions.
  The live versions still require Premium or lack the new actions.

**Ordering rules:**
- Apply `202611280001` before deploying `account-access`, `scan-barcode`,
  `scan-supplement-photos` or `stacks-discovery`. They call its functions.
- On any backend where `202611160001` isn't applied (a new test project),
  apply it before deploying `delete-account`. Otherwise account deletion fails
  on the missing `stacks_profile_avatar_state()`.

### Phase 0: prepare
1. Commit to a release branch and tag it (B6).
2. `npm run check:migrations` must pass. It confirms the evidence lockdown is
   still only in `supabase/migrations-deferred/`, unchanged.

### Phase 1: backend (safe for installed apps)

**Exact Phase 1 migration list for production: one file,
`202611280001_add_monthly_allowances.sql`.** On a new test backend: all 31
files in `supabase/migrations/`.

1. Check, then inspect:
   ```sh
   npm run check:migrations
   supabase link --project-ref <project-ref>
   supabase migration list
   supabase db push --dry-run
   ```
   For production the dry run must list exactly
   `202611280001_add_monthly_allowances.sql`. Stop if it lists anything else
   (for example a Stacks migration, which would mean history drift) or anything
   named `protect_premium_evidence`.
2. Set secrets (section 5), then apply:
   ```sh
   supabase db push
   ```
3. Deploy functions, after the migration (they call the new SQL):
   ```sh
   supabase functions deploy account-access
   supabase functions deploy scan-barcode
   supabase functions deploy premium-content
   supabase functions deploy scan-supplement-photos
   supabase functions deploy stacks-discovery
   supabase functions deploy search-supplement-products
   supabase functions deploy resolve-supplement-product
   supabase functions deploy enrich-product-image
   supabase functions deploy queue-missing-active-ingredients
   supabase functions deploy persist-go-upc-product
   ```
   `profile-avatar` and `delete-account` are already current in production;
   deploy them only on a test backend. `verify_jwt = true` for the three new
   functions is already in `supabase/config.toml`.
4. Smoke-check with an installed (old) build: open a product, scan a known
   barcode, open Rankings as a Premium member.
5. Verify (read-only): `account-access`, `scan-barcode` and `premium-content`
   appear in `supabase functions list`, and `anon` can still read
   `supplements.evidence` (expected until Phase 3).

### Phase 2: app release
1. Native rebuilds are required for both iOS and Android (no OTA updates; `app.config.js` changed):
   `eas build --platform all --profile production`.
2. Inspect the build for provider key values (B7).
3. Submit with the App Store phased release and a Google Play staged rollout,
   so a bad build can be halted.

### Phase 3: lock the data boundary and rotate keys (breaks older builds)
1. Once enough members are on the new build (or after a forced update exists),
   follow `supabase/migrations-deferred/README.md`:
   - Copy the lockdown into `supabase/migrations/` unchanged, renamed with a
     timestamp later than every applied migration
     (e.g. `20270115000000_protect_premium_evidence.sql`).
   - Move its test into `supabase/tests/`.
   - Then:
   ```sh
   npm run check:migrations:phase3   # unchanged copy, sorts after everything
   npm run test:db
   supabase db push --dry-run        # only the renamed lockdown listed
   supabase db push
   ```
   Keeping the original `202611280002` timestamp would sort it before
   already-applied migrations, so `db push` would refuse it without
   `--include-all`.
2. Rotate the Go-UPC and EAN-Search keys with the providers, then update the
   server secrets:
   ```sh
   supabase secrets set GO_UPC_API_KEY=<new value>
   supabase secrets set EAN_SEARCH_TOKEN=<new value>
   ```

---

## 5. Secrets and configuration (names only)

Set with `supabase secrets set NAME=<value>`. Never put these in the app,
`EXPO_PUBLIC_*`, Expo `extra`, committed files or tickets.

| Name | New? | Used by | Notes |
|------|------|---------|-------|
| `HEALTHCARE_API_KEY` | New | `scan-barcode` | Without it Healthcare API is skipped and the other providers answer as before. Set the trial key on the test backend first. |
| `HEALTHCARE_API_ENABLED` | New, optional | `scan-barcode` | `false`/`0`/`off` disables Healthcare API without a release (e.g. an exhausted trial). Default: enabled when the key is set. |
| `HEALTHCARE_API_RETAILERS` | New, optional | `scan-barcode` | Comma list from `hb`, `sd`, `tesco`, asked in order until one has the product. Default `hb,sd`; each retailer asked costs one request. |
| `HEALTHCARE_API_BASE_URL` | New, optional | `scan-barcode` | Default `https://api.healthcare-api.com`. |
| `BARCODE_PROVIDER_ORDER` | New, optional | `scan-barcode` | Default `healthcare_api,go_upc,ean_search,open_food_facts`. |
| `GO_UPC_API_KEY` | Existing name | `scan-barcode`, existing search/resolve | Already read by federated search; confirm it's set. Rotate in phase 3. |
| `EAN_SEARCH_TOKEN` | Existing name | `scan-barcode`, existing search | As above. |
| `REVENUECAT_SECRET_API_KEY` | Existing | all tier checks | Required. If missing or unreachable, tier checks use the cached answer (up to 24 h old) or return 503, never "free". |
| `EXPO_PUBLIC_REVENUECAT_ENTITLEMENT_ID` | Existing (server copy) | tier checks | Defaults to `Suppro Premium`. |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_VISION_MODEL`, `OPENAI_ORGANIZATION_ID`, `OPENAI_PROJECT_ID`, `AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT`, `AZURE_DOCUMENT_INTELLIGENCE_KEY` | Existing | photo scanning | Unchanged. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` / `INTERNAL_SERVICE_ROLE_KEY` | Platform-provided | all | Unchanged. |
| `EDGE_FUNCTION_DEBUG_LOGS` | Existing, optional | logging | Leave off in production. |
| `SCAN_DSLD_LOOKUP_ENABLED` | New (Stage B) | `scan-barcode` | Set `true`: every current build has `EXPO_PUBLIC_ENABLE_DSLD_LOOKUP=true`. Default off. |
| `SCAN_DSLD_GLOBAL_HOURLY_LIMIT` | New, optional | `scan-barcode`, `persist-go-upc-product` | NIH requests per hour across all instances. Default 700, capped at 1,000 (NIH's per-IP limit). |
| `SCAN_DSLD_ACCOUNT_HOURLY_LIMIT` | New, optional | `scan-barcode` | Uncached NIH lookups per account per hour. Default 30. |
| `SCAN_RESOLVE_DEADLINE_MS` | New, optional | `scan-barcode` | Overall `resolve` deadline. Default 25000 (range 5000–45000). |
| `AGGREGATE_MEASUREMENT_ENABLED` | Existing | measurement | Keep `false`. |

Built-in constants (code, not configuration):
- 3 scans and 1 Stack view per month; 15-minute scan holds and viewing sessions (`_shared/access-policy.js`).
- RevenueCat answers cached for 5 minutes, or up to 24 hours while RevenueCat is unreachable.

App variables: unchanged. Only `EXPO_PUBLIC_SUPABASE_URL`,
`EXPO_PUBLIC_SUPABASE_ANON_KEY`, the RevenueCat public SDK keys and the
existing flags remain. `EXPO_PUBLIC_GO_UPC_API_KEY` and
`EXPO_PUBLIC_EAN_SEARCH_TOKEN` are no longer read; remove them (B7).

---

## 6. Rollback

| What | How | Notes |
|------|-----|-------|
| Healthcare API misbehaving | `supabase secrets set HEALTHCARE_API_ENABLED=false` | Takes effect on the next request; no redeploy. |
| A changed function | Redeploy that function from the previous tag (B6). | Rolling `scan-supplement-photos` or `stacks-discovery` back while the new app is live removes free photo scanning or Stack viewing from it. |
| A new function | Leave it deployed (installed apps don't call it), or `supabase functions delete <name>` if the new app is also withdrawn. | |
| The deferred lockdown (Phase 3) breaks something | Run the grant statements in the migration header from the SQL editor: grant `select` on `supplements` and `supplement_benefits` to `anon, authenticated`, and `execute` on `get_product_benefit_rankings(...)`. | This reopens Premium evidence to every client; it's the only way to restore old builds. |
| `202611280001` | Drop the functions, then the two tables (see the migration header). | Only together with withdrawing the new app, which depends on it. Allowance history is lost. |
| New app build | Halt the phased release or staged rollout; ship a fixed build. | Installed copies can't be recalled. |

There is no "undo" for rotated provider keys; old builds stay without direct
lookups.

---

## 7. Tests

### Completed (28 November 2026, local machine)

| Check | Result |
|-------|--------|
| Lint (`npm run lint`) | 0 problems |
| All Node suites (`node --test scripts/lib/*.test.mjs`) | 879 of 881 pass (2 pre-existing failures, below) |
| `npm run test:functions` | 520 / 520 (includes the new provider, allowance, Premium-content, feature-access, onboarding-gate, scanner and migration-phase tests) |
| `npm run check:migrations` | Passes: 31 migrations, 1 deferred, no lockdown statements in `supabase/migrations/`, deferred checksum matches. Its 7 unit tests cover the original name, a renamed copy, rewritten SQL, an edited or removed deferred file, and Phase 3 ordering. No false positives on the existing ranking migrations, which revoke and re-grant. |
| `npm run test:stacks` | 113 / 113 |
| `npm run test:photo-capture`, `npm run test:reminders` | 20 / 20, 25 / 25 |
| `deno check` on all ten Phase 1 functions | **0 errors** in each: `account-access`, `scan-barcode`, `premium-content`, `scan-supplement-photos`, `stacks-discovery`, `search-supplement-products`, `resolve-supplement-product`, `enrich-product-image`, `queue-missing-active-ingredients`, `persist-go-upc-product`. The nine pre-existing errors in `search-supplement-products` (2), `enrich-product-image` (2) and `queue-missing-active-ingredients` (5) were fixed. These files are checked without strict null checks, so `if (!result.ok)` didn't narrow the auth and quota result unions. Each check is now `result.ok === false`, the form the other functions already use; behaviour and contracts are unchanged. `deno lint` on those three files reports 10 findings: inline import specifiers and one unused helper. All 10 are identical in the committed versions and are not part of the project's lint gate. |
| pgTAP on a disposable local Postgres (pinned `supabase/postgres:17.6.1.143`) with all 32 migrations applied, lockdown included (before it was deferred) | 61 / 61 for allowances, idempotency, release and expiry, month boundary, Stack views, and the evidence and ranking lockdown for `anon` and `authenticated`. Existing suites: `public_stacks_rls` 30/30, `stacks_discovery` 36/36, `stacks_profile_pictures` 29/29, `stacks_username_cooldown` 25/25, `photo_improvement_persistence` 30/30. Those 61 assertions are now split, unchanged: `supabase/tests/monthly_allowances_test.sql` (52, Phase 1) and `supabase/migrations-deferred/tests/premium_evidence_lockdown_test.sql` (9, Phase 3). Plan counts match assertion counts; the split files haven't been rerun yet. Rerun with `npm run test:db` (Phase 1 state) and `npm run test:db -- --with-deferred` (Phase 3 state). |
| Two-session race for the last free scan | Pass: the second session waited for the first and was refused |
| `scripts/runDisposableDbTests.sh` | Syntax (bash 3.2), read-only dry run, and stubbed-Docker runs for pass, failed migration, failed test, plan mismatch and lost race (exit codes and cleanup). Not yet run for real; the pgTAP results above came from the same steps run by hand. Run with `npm run test:db:dry-run`, then `npm run test:db`. |
| Healthcare API adapter | Fixtures shaped like the OpenAPI 0.2.1 `ProductDetail`; no live call. |

The disposable database used four stand-ins that production gets from other
services (Vault secrets, `storage.buckets`, current `auth.*` helpers, the
`postgres` grant on buckets). They are listed in the script header.

### The two pre-existing failures

Neither involves code changed for this release.

1. `scripts/lib/mobileSearchPolicy.test.mjs`, "canonical Search selections
   always hand off with the catalogue product identity". It expects
   `params: { id: item.id, name: item.name }` in
   `features/search/components/SupplementSearchContent.jsx`, which the
   committed version doesn't contain either.
2. `scripts/lib/navigationHandoff.test.mjs`, "visible tabs preserve the centered
   scanner contract and feature order". It expects the Me tab title "Me". An
   uncommitted change made before this work renamed it to "Profile" in
   `app/(tabs)/_layout.jsx`.

### Outstanding: phone checks (iOS and Android, against the test backend)

**Onboarding**
- Fresh install: slides, educational notice, sign-up (Apple, Google, email), profile step, home. No purchase is requested at any point.
- Username taken (try the same name from two accounts): a clear message; the second account can pick another.
- Age outside 18–120 is refused; name and age are kept when the username fails.
- Kill the app mid-slides and mid-profile: it resumes safely with no loop.
- An existing account upgrading from the store build: data, Tracker and subscription kept; only missing fields (usually the username) requested; no slides, no second Apple Health prompt.
- Old deep links (`/onboarding?step=rating`, `step=paywall`, `step=referral-source`) land on the right step.
- Sign out, account deletion and restore stay reachable.

**Apple Health (iOS only)**
- Connect, deny and "Not now" all reach home, and the offer never reappears for that account.
- An empty Health dataset and partial permissions behave sensibly.
- No Apple Health step on Android.
- The reminder permission prompt doesn't overlap the Health prompt.

**Photos**
- Add, change, cancel and deny the profile photo in onboarding: never blocks.
- An upload failure shows "Photo not added" and continues.
- The photo appears in Discover People for another member.

**Scanning**
- Barcode, then photo, then barcode as a free member: the label goes 3 → 2 → 1 → 0.
- A 4th scan opens the paywall with no lookup.
- A not-found barcode followed by photo rescue counts as one scan.
- A failed scan isn't counted.
- Manual barcode entry is metered.
- Retry after airplane mode mid-scan isn't charged twice.
- Two devices on one account racing for the last scan.
- A Premium member is unlimited.
- A Healthcare API product appears with source "healthcare_api".
- The score animation, gradient and OCR ingredient verification are unchanged.

**Sharing and Stacks**
- Free member: own Stack can be published, shared and edited after all allowances are used.
- Opening another member's Stack uses the view; refreshing within it doesn't.
- After closing, reopening shows "No free Stack views left".
- A `suppro://people/...` link from Messages/WhatsApp opens the profile (signed in, and signed out then signing in).
- Making the Stack private stops the link working.

**Purchase and restore**
- Upgrade from Settings, the scanner, Rankings, product evidence and the Stack-view limit: the sheet appears once, cancel returns to the same screen, and a purchase unlocks without an app restart.
- Restore on a fresh install.
- Sandbox trial, then expiry: access reverts within about 5 minutes and free usage resumes from where it was.
- Refund or revocation.
- Airplane mode during a purchase.
- The Settings Premium section shows the correct state when free, active, in a trial or loading.

**Bundle**
- Search the production build output for the Go-UPC and EAN-Search key values (B7).

---

## 8. Running the checks on a separate test backend

1. **Test project.** Create a separate Supabase project (it can be a paid
   branch). Never point test builds at production.
   ```sh
   supabase link --project-ref <test-project-ref>
   supabase db push --dry-run && supabase db push   # phase 1 set only (B1)
   ```
   Deploy the functions from section 4 and set the section 5 secrets on this
   project, including `HEALTHCARE_API_KEY` (the trial key) and the existing
   provider keys.
2. **Catalogue data.** A new project's catalogue is empty, so scanning and
   search need product data. Copy only the catalogue tables (`supplements`,
   `supplement_aliases`, `supplement_benefits`, `off_products`,
   `supplement_products_master`, `product_active_ingredients` and the related
   lookup tables) with `pg_dump --data-only --table=...`. Never copy
   `auth.users`, `profiles`, `public_profiles`, `stacks`, `user_*` tables or
   usage records.
3. **Test builds.** Add `"environment": "preview"` to the `preview` profile in
   `eas.json` and set `EXPO_PUBLIC_SUPABASE_URL` and
   `EXPO_PUBLIC_SUPABASE_ANON_KEY` for that environment to the test project
   (`eas env:create --environment preview`). Build with
   `eas build --platform all --profile preview` for internal distribution, or
   use TestFlight and Play internal testing.
4. **Healthcare API.** Check the trial allowance in the Healthcare API
   dashboard first. Then make one lookup through the app on the test build with
   a UK barcode stocked by Holland & Barrett. Confirm in the `scan-barcode`
   function logs which provider answered, and that the mapped label text
   (nutritionals plus ingredients) gives sensible ingredients. Don't repeat
   lookups to exhaust the trial.
5. **Purchases.** Use Apple sandbox testers and Google Play license testers
   with the existing RevenueCat project and offerings. The server sees sandbox
   entitlements through `REVENUECAT_SECRET_API_KEY`.
6. **Apple Health** needs a physical iPhone with the Health app; use a test
   Apple ID rather than a personal one where possible.
7. **Database tests**, at any time: `npm run test:db:dry-run`, then
   `npm run test:db` (Phase 1) and `npm run test:db -- --with-deferred`
   (Phase 3). This uses a disposable, network-less local Postgres and never
   connects to any project.
8. A new test project needs **all 31** migrations in `supabase/migrations/`,
   and all twelve functions, `profile-avatar` and `delete-account` included.
   Apply the migrations before deploying the functions.

---

## 9. Incomplete requirements and known limitations

- **Evidence enforcement is deferred, not completed (B2):** until the deferred lockdown is applied in Phase 3, Premium evidence, benefit rows and product rankings stay readable through the public API. The 28 November production check confirmed this.
- **Catalogue reads aren't metered:** SUPPRO's own catalogue stays readable for free search and Stack building. A modified client could look products up by barcode without spending a scan. Paid provider lookups and photo scans are fully enforced server-side.
- **Client-confirmed completion:** DSLD lookups remain in the app (keyless), and a scan completed through DSLD is recorded by the app's confirmation call, not by the server.
- **Cost exposure:** `persist-go-upc-product` (which can call OpenAI) was already callable by any signed-in member and still is. `enrich-product-image` and `queue-missing-active-ingredients` are now open to free members with their existing rate limits.
- **Share links:**
  - They use the custom `suppro://` scheme only (no universal or app links). Some messaging apps won't make them tappable, and they do nothing without the app installed.
  - A signed-out member opening a link is sent to sign in, and the link isn't resumed afterwards.
  - There is no signed-out preview.
- **Resuming after purchase is partial:** the Stack profile and locked screens refresh into their Premium state, but a blocked scan isn't retried automatically; the member scans again.
- **Entitlement freshness:** after an expiry or refund, server-side Premium can last up to 5 minutes (up to 24 hours during a RevenueCat outage) from the cache. A purchase or restore refreshes it immediately.
- **Onboarding copy:** the evidence slides showcase evidence scores, benefit rankings and studies, which are now partly Premium. Review the wording before release.
- **No retention job:** `monthly_usage_operations` keeps one small row per scan or view, with nothing yet purging old months.
- **Healthcare API terms:** retailer product data found through Healthcare API is persisted into the shared catalogue, like Go-UPC data. Confirm the provider's terms allow storing it. Their docs don't cover caching or storage.
- **Not built:** multiple named Stacks; a signed-out share preview; universal links; a forced-update mechanism.

---

## 10. Development-build feedback (10 December 2026)

All of this is local. Nothing has been deployed, committed or pushed. The
evidence lockdown is still deferred (`npm run check:migrations` passes), and
the Healthcare API is still disabled (no key set, no provider config changed).

### 10.1 What changed

| # | Feedback | Change |
|---|----------|--------|
| 1 | "Your profile" layout | The form now has the same 24-point side padding as the title, 28 points below the subtitle and 20 between fields. It scrolls with the keyboard (dismissed by dragging), and Next/Done move through the fields. Existing accounts are still asked only for missing fields, and saved values are never overwritten. |
| 2 | Onboarding order | Intro slides → Premium offer (has a close button; purchasing is optional) → Create account → Your profile → Apple Health (iOS, optional) → reminders (optional) → Home. Closing the offer, or "Continue without Premium" if it can't load, goes to Create account. Contextual paywalls elsewhere are unchanged and return to the screen underneath. |
| 2 | Purchases before sign-up | They belong to RevenueCat's anonymous customer until the account exists. `logIn()` merges them into the new account; if it doesn't, the app syncs the receipt. The first server check now waits (up to 10 seconds) for RevenueCat on the device to switch to the new account, so the server isn't asked about an empty account first. |
| 2 | Apple Health missing after delete and recreate | **Cause:** the Apple Health step set a device-wide flag (`suppro.onboarding.appleHealthCompleted.v1`). The gate treated it as "already offered" for every later account, and account deletion didn't remove it. A second device-wide flag ("connect requested") would also have auto-connected Apple Health for any later account. **Fix:** both are per account, and deletion removes them along with the deleted account's other markers. If this iPhone has already answered the Health permission sheet, iOS doesn't ask again; the step says so and connects using the existing permissions. Connecting now also syncs Apple Health into the new account straight away. |
| 2 | Returning members | The Apple Health and reminder steps belong to new accounts only. Create account marks the account (unless it had already finished setup, e.g. "Continue with Apple" for an existing account). The mark is cleared when setup finishes. Logging in never repeats onboarding. |
| 3 | Free "Add product" | See 10.2. |
| 4 | Dose assessments | "Meets target dose", "Effective, slightly below target", "Underdosed", "Severely underdosed" and "Above target range" are Premium. Free members see a "Dose check · Premium" pill that opens the paywall. The label amount, neutral states ("Dose target unavailable"), the overall score and safety information stay free. |
| 5 | Subscription warning | See 10.3. |
| 6 | Tracker evidence badges | They were loaded only for Premium members. They come from the same free overall score as product pages, so they now show for everyone. Dose assessments and research stay separately gated. |
| 7 | Reminders after sign-up | A new optional step. "Turn on reminders" asks iOS/Android. Already allowed: the step is skipped. Denied: "Open Settings" or "Not now". Either way it counts as the one automatic prompt, so Home doesn't ask again. The per-account reminder preference and scheduling are unchanged. |
| 8 | Profile privacy and Stack sharing | See 10.4. |

### 10.2 Adding a missing product doesn't use a free scan

The server, not the app, decides when a scan's held allowance unit becomes a
free **recovery**:

- **When.** After `scan-barcode` confirms the miss itself: its own catalogue
  has no product with label text, and the providers return nothing (or a
  product without label text). This happens inside `lookup`, or in the new
  `recover` action for paths that never reached the providers (for example a
  catalogue product without ingredients). An outage can't confirm a miss.
- **What it is.** The reservation is converted to a `recovery` operation that
  the allowance never counts (migration `202612100001_add_scan_recovery.sql`).
  The photo-assisted addition continues the same operation. `scan-supplement-photos`
  counts an attempt before any OCR or model work and never finalises a
  recovery as a scan.
- **What the app can and can't do.** The app can only ask. There is no "skip
  allowance" flag; extra request fields are ignored.
- **Limits.**
  - A recovery is bound to its barcode and lasts an hour.
  - Each recovery allows 5 photo attempts.
  - A member can have 10 recoveries a month. One is used when the first photos
    for a product are processed, not when the barcode isn't found. Leaving
    without photos uses none, and retrying the same product doesn't use
    another (migration `20261217110000_count_recoveries_when_photos_start.sql`,
    section 14).
  - Past either limit nothing is charged.
  - **At the monthly limit:**
    - The failed scan's held unit is released, so the scan allowance is
      exactly as it was before that scan.
    - The scan is closed, so photos can't be added to it or charged to it.
      `scan-supplement-photos` refuses with `scan_recovery_limit` (429), not
      a paywall code, and older builds get the same refusal.
    - Every answer carries the server's allowance (`recoveries`: limit, used,
      remaining, reset date).
    - The scanner's message is built from that answer
      (`describeProductAddition`), never assumed.
    - **The limit stays hidden in normal use.** There is no counter or
      "additions remaining" message anywhere. "Adding it won't use one of
      your free scans" (with no number) appears only after the server has
      granted the free addition.
    - Past the limit, the not-found pop-up looks normal. Only when the member
      taps "Take pictures" does an alert explain the limit: they've already
      added 10 products this month, this scan didn't use a free scan, and
      when they can add more (or with Premium). The product page's "improve
      with photos" behaves the same way.
    - The three-scans counter is unchanged.
  - Rate limits, product verification and operation-id retry protection are
    unchanged.
- **Ordinary scans are unaffected.** Standalone successful barcode and photo
  scans still share the 3-a-month allowance.
- **Installed builds benefit too.** The grant happens during the server's
  lookup, which they already call.

### 10.3 Subscription warning: cause and fix

The Settings message "We couldn't check your subscription right now…" was
driven only by RevenueCat's SDK on the device (`configurationError`). Three
problems in the code combined so that a Free account could see it for the
whole session:

1. **Slow offerings counted as a failed check.** The first status check after
   launch fetched customer info *and* offerings (the paywall's App Store
   products) under one 12-second timeout. Offerings are often slow, or fail,
   in development and sandbox builds. When they did, the whole check failed
   and was recorded as a configuration error.
2. **The error never cleared.** A later successful check didn't reset it, and
   "Try again" couldn't clear it either.
3. **The server's answer was ignored.** `account-access` checks RevenueCat's
   REST API with the server key and had a verified answer ("Free"), but the
   Settings card never used it.

Points 1 and 2 are the most likely cause of what you saw. I couldn't read the
phone's logs to confirm the exact error. Development builds now log
`[revenuecat] Subscription status check failed` with the error name, code and
message to the Metro console, so the next occurrence will show it.

The other areas you asked about checked out. Authentication requires a
signed-in, non-anonymous session. The RevenueCat app user id is the Supabase
user id on both sides. New customers without a subscription are handled
correctly: RevenueCat returns an empty customer, which the server reads as
Free.

**Fix:**

- Offerings have their own timeout and can't fail the status check.
- A failed first check is recorded as a temporary `statusCheckError`. It is
  retried after 4 seconds and whenever the app returns to the foreground, and
  it clears on any later success.
- Settings uses both answers (`resolveSubscriptionStatusView`). Either check
  confirming an active entitlement shows Premium, and a successful check
  without one shows Free.
- The warning shows only when neither check has succeeded. Its "Try again"
  re-asks RevenueCat on the device and forces the server to re-check.
- A failed request is never read as Free, and Premium is never assumed.
- Previously verified access is preserved: the SDK's cached customer info is
  used, and the server keeps its 24-hour stale cache during an outage.

### 10.4 Profile privacy and Stack sharing

- **Search.** Discover People still searches public profiles only.
- **Turning sharing on.** Stack sharing can't be turned on while the profile
  is private. Profile & Privacy explains that the profile must be public and
  asks before making it public. On My Stack, the publish confirmation for a
  private profile reads "Make public and publish".
- **Going private.** Making the profile private asks for confirmation and turns
  Stack sharing off in the same change. A public profile can still keep its
  Stack private.
- **Server enforcement**
  (`202612100002_require_public_profile_for_shared_stack.sql`):
  - A trigger refuses turning sharing on for a private profile (23514
    `stack_requires_public_profile`).
  - Going private turns sharing off and deletes the published copy.
  - Stack writes need both settings public.
  - Shared links and open viewing sessions lose access immediately, because
    every view and refresh re-reads the live settings.
- **Allowance.** Own-Stack access stays free and unlimited. Refused, private
  and empty Stack requests don't spend the viewing allowance. One viewing a
  month: reopening is another viewing, refreshing within one isn't. All of
  this is covered by the new database tests.
- **Existing inconsistent records.** These are profiles that are private but
  still have sharing on. `202612100003_disable_stacks_on_private_profiles.sql`
  turns their sharing off and never makes a profile public. I didn't query
  production. To see how many there are before applying it (read-only):
  `select count(*) from public.public_profiles where profile_visibility = 'private' and stack_visibility = 'public';`.
  These Stacks were never visible to anyone, because viewing already required
  a public profile.

### 10.5 What needs deploying (not done)

| Order | Item | Why |
|-------|------|-----|
| 1 | Migration `202612100001_add_scan_recovery.sql` | Adds the `recovery` status and its two functions. It must be applied before the functions below, which call them. |
| 2 | Migration `202612100002_require_public_profile_for_shared_stack.sql` | The privacy rule. |
| 3 | Migration `202612100003_disable_stacks_on_private_profiles.sql` | One-off data correction. Run the read-only count above first. |
| 4 | Edge Function `scan-barcode` | `recover` action; recovery granted after a confirmed miss. |
| 5 | Edge Function `scan-supplement-photos` | Free photo addition for recoveries, with attempt counting. |
| 6 | App build (Phase 2) | Every client change in 10.1. |

`account-access`, `premium-content` and `stacks-discovery` import the changed
shared files (`_shared/access.ts`, `_shared/access-policy.js`). The additions
don't change their behaviour, so redeploying them is optional. No secrets
change.

**Installed builds** (with 1–5 deployed):

- They get the free recovery for not-found products automatically.
- If an older build tries to turn on Stack sharing for a private profile, the
  database now refuses it. That older build shows its generic "That username
  isn't available." message.
- Making a profile private in an older build now also turns sharing off,
  which is the intended rule.

### 10.6 Tests (10 December 2026, local machine)

| Check | Result |
|-------|--------|
| `npm run lint` | 0 problems |
| All Node suites (`node --test scripts/lib/*.test.mjs`) | 916 of 918 pass; the 2 failures are the pre-existing ones above |
| `npm run test:functions` | 567/567 |
| `npm run test:db` (disposable Postgres, 34 migrations) | All 7 files pass: allowances 52/52, new `scan_recovery_and_stack_privacy_test.sql` 45/45 (rerun after the recovery-limit change), Stacks RLS 30/30, discovery 36/36, profile pictures 29/29, username cooldown 25/25, photo persistence 30/30, plus the last-free-scan race check. The container and image were removed afterwards. |
| `deno check` (run from `supabase/functions`) on the ten Phase 1 functions | 0 errors each |
| `npm run check:migrations` | Passes (34 migrations, lockdown still deferred) |
| `deno lint` (not the project gate) | Unchanged in `scan-barcode` and `scan-supplement-photos`; two new `no-explicit-any` in `_shared/access.ts`, matching its existing helpers |

New regression tests:

- **Free add-product exception:** the server decides; there's no client flag;
  retries, reopening and saving don't charge; recoveries can't be finalised;
  limits; Premium and outages.
- **Subscription status:** a checked account is Free with no warning; a failed
  request is never Free or Premium; the retry; the provider recovers.
- **Privacy enforcement:** in the database and the app helpers.
- **Onboarding:** the order; the deleted-account Apple Health regression;
  returning members; dose and tracker gating.

Existing database tests that created a "public Stack on a private profile"
were updated, because that state is no longer allowed.

### 10.7 Limitations

- **Dose assessments are gated in the app only.** The dose targets they're
  computed from (`supplements.recommended_dose_json` and
  `dose_scoring_profile_json`) are still readable through the public API, like
  the evidence covered by the deferred lockdown. Enforcing it means adding
  those columns to the Phase 3 lockdown and serving assessments from
  `premium-content`. The deferred file is checksum-pinned, so this would be a
  new deferred migration, not an edit.
- **Recovery abuse.** A made-up barcode can still yield up to 10 free photo
  analyses a month (5 attempts each). DSLD is checked only in the app, so a
  modified app could ask for a recovery for a product DSLD knows.
- **Apple Health permission state.** HealthKit doesn't reveal read
  permissions, only whether the sheet has been answered.
- **Earlier Apple Health connections.** Members who connected under the old
  device-wide flag aren't auto-reconnected when they next sign in. They
  connect once from Connections.
- **Reminders.** "Not now" uses up the one automatic reminder prompt.
  Reminders can still be turned on later in Settings.
- **Purchase transfer.** A purchase made on the onboarding paywall before
  *logging in* to an existing account (rather than creating one) follows
  RevenueCat's transfer rules.

### 10.8 Phone checks to repeat (development build, test backend)

1. **New account, iPhone (delete any existing account first):**
   - Go through the slides and the Premium offer, close it, then Create
     account.
   - "Your profile": nothing touches the screen edges, fields are spaced, and
     the keyboard doesn't hide the field you're typing in.
   - Apple Health appears: connect, or "Not now".
   - The reminders step appears: allow, or "Not now".
   - Home opens, with no second notification prompt on Home.
2. **Delete that account and create another:** Apple Health appears again.
   If iOS had already granted it, the step says so and doesn't show the
   system sheet.
3. **Sign out and log back in to an existing account:** no profile,
   Apple Health or reminder steps unless a required field is missing.
4. **Purchase from the onboarding offer (sandbox), then create the account:**
   Settings shows Premium, and Premium content unlocks.
5. **Settings on a Free account:** "Free plan", no warning, including after
   turning on airplane mode, launching, then turning it off again. The warning
   may show while offline; "Try again" once online should clear it.
6. **Scan a barcode SUPPRO doesn't know (Free account, note the remaining
   scans):**
   - "Take pictures" and add the product: the remaining count doesn't drop.
   - Retake photos once, and open the product afterwards: still no drop.
   - Then scan a known product: the count drops by one.
   - To check the monthly limit, temporarily lower `SCAN_RECOVERY_MONTHLY_LIMIT`
     on the test backend, or add products past it. Scanning another unknown
     barcode should show the normal pop-up. Tapping "Take pictures" should
     explain the limit and not open the camera, and the remaining scans
     shouldn't change. Below the limit, no addition count appears anywhere.
7. **Product page on Free:** dose rows show the amount and "Dose check ·
   Premium". Tapping the pill opens the paywall; closing it returns to the
   page. Premium shows the assessments.
8. **Tracker on Free:** supplements show "GOOD/POOR EVIDENCE" badges.
9. **Profile & Privacy:**
   - With a private profile, turn on Public Stack: an explanation appears;
     cancel and nothing changes.
   - Make the profile public, publish the Stack and share the link.
   - On a second account (Free), open the link: one viewing is used.
   - Make the first profile private (confirm): Public Stack turns off.
   - Refresh the second account's open view: it becomes unavailable, and no
     extra viewing is used.
   - Make the profile public again: the Stack stays private.

### 10.9 Tap delays (10 December 2026)

App-only change; it ships with the Phase 2 build. Nothing to deploy.

- **Premium buttons open the paywall straight away.** Before, every Premium
  button first re-synced the App Store purchases with RevenueCat and re-read
  the subscription status over the network, which took several seconds. The
  paywall now opens from the status already held. That status is the device's
  RevenueCat customer info, kept current by its listener, and the server's
  `account-access` answer. It waits only if a sign-in or sign-out is still
  switching RevenueCat's account. A member whose subscription isn't on this
  account yet uses Restore on the paywall. Purchase and restore still re-check
  before unlocking.
- **Navigation no longer re-renders every screen.** `useSubscriptionAccess`
  read the current route, so each navigation re-rendered every mounted screen
  using it before the next page could open. It no longer reads the route.
  The fallback paywall route sets its own flag instead
  (`setSubscriptionPaywallRouteActive`).
- **Timing logs (development builds only):** `src/lib/tapTiming.js` logs
  `[tap-timing]` lines. For a temporary comparison, set
  `TAP_TIMING_BEFORE_FIX` to `ENABLED && true` to restore the old behaviour.
  Delete that switch once the comparison is done.

**Paywall sessions (12 December 2026).** RevenueCat's `presentPaywall`
(react-native-purchases-ui 10.0.1) resolves once, when the paywall closes:
`PURCHASED`, `RESTORED`, or `CANCELLED` by default. It sends nothing when the
paywall appears.

- The 15-second timeout around it is gone, so a customer can stay on the
  paywall as long as they like.
- `premiumTapGate` (`features/subscriptions/premiumTapGate.js`) keeps one
  paywall at a time until it closes or fails.
- After a verified purchase or restore, the feature that was tapped opens
  once, on the same screen and account. The listener's customer info counts
  as verification if the status check after the paywall fails. Dismissing
  returns to the same screen.
- If iOS has no window to present on, RevenueCat never resolves and Premium
  buttons stay blocked until the app restarts. This shouldn't happen while
  the app is in the foreground.

**Taps while the status loads (12 December 2026).**

- A Premium tap while the subscription status is still loading shows
  "Checking SUPPRO Premium…" with Cancel. This is `PremiumTapGateHost`, shown
  above native modals.
- The tap is remembered; only one is kept, and the latest wins. Premium then
  opens the feature, and Free gets the paywall.
- A failed check, or one taking more than 12 seconds, offers "Try again" or
  Cancel.
- Leaving the screen, or a change of account, drops the tap.
- When the status is already known, Premium opens the feature at once and
  Free gets the paywall at once.
- Buttons reachable on Free hand over what to open later
  (`runWithSubscriptionAccess`, or `requireSubscriptionAccess(name,
  { onAccess })`): AI chat, Rankings, Me's Adherence and Health, and the
  product page's favourites and rankings.

## 11. Phase 0 security (12 December 2026)

Local changes only; nothing is deployed. **Two database migrations are
required**, in order and before the functions that use them:
`20261212161539_phase0_catalogue_persistence.sql` and
`20261213200000_link_scan_catalogue_ingredients.sql`.

### 11.1 What changed

**Catalogue writes: one service-only RPC.** `persist_scan_catalogue_product`
(execute granted to `service_role` only) decides identity and quality of
every scan save in one locked transaction:
- Equivalent UPC-A / EAN-13 / GTIN-14 spellings resolve to one product
  (14-digit padded match). Explicit Code 128/39/93 values and GTIN-14s with a
  non-zero packaging indicator stay separate.
- A master that is `verified`, `dsld_verified`, `photo_verified` or has no
  status (curated/legacy) is **protected**: later provider or photo data never
  overwrites it. Only new products and `*_unverified` provider records are
  written.
- A photo save naming a product (`requestedProductId`) whose barcode differs
  returns `product_identity_mismatch` and writes nothing.

**Provider and DSLD saves link their label ingredients (13 December 2026,
migration `20261213200000`).** Add to Stack for a catalogue product reads
`product_active_ingredients`, which only photo saves used to write, so a
product saved from Go-UPC, Open Food Facts, EAN-Search or DSLD showed its
ingredients but failed with "does not have linked active ingredients yet".
This affected the released app too (it saved Go-UPC products itself) and any
later scan or search of such a product. The RPC now links the ingredients the
same save stored:
- only when `persist-go-upc-product` marks them as label data
  (`linkLabelIngredients`); AI-researched text is never linked;
- only names matching exactly one catalogue supplement (name or alias,
  ignoring "(as ...)" forms); unknown or ambiguous names stay unlinked;
- doses as stated: DSLD doses `verified` and `per_serving`; provider listing
  doses `unverified` (shown, excluded from benefit scoring);
- never on protected records, never replacing rows from photos or research,
  and without duplicates on retries.
Existing records are not backfilled: their ingredient lists may have come from
AI research and can't be told apart from label data. For a scanned product
with no linked rows the app now offers label photos instead of the error
(`features/scanner/addToStackReadiness.js`).

**`persist-go-upc-product`**
- Callers: internal (service-role or internal key) and signed-in members.
  Guests and the anon key get `401`. An internal call must name the member it
  acts for (`onBehalfOfUserId`), whose quota applies; without it, `403`.
- A member's product data is never trusted: DSLD labels are re-fetched from
  NIH by `dsldId` and saved only if the label's barcode matches; Open Food
  Facts products are re-fetched; Go-UPC, EAN-Search and Healthcare API
  submissions are declined with `200 {persisted:false, code:"unverified_source"}`.
- Quotas: per member 20 per 10 minutes and 80 a day; across everyone 500 a day
  (`PERSIST_PRODUCT_GLOBAL_DAILY_LIMIT`). Auth or quota outages save nothing.
- Paid AI ingredient research is off unless `PERSIST_AI_ENRICHMENT_ENABLED=true`.
  When on: retail barcode types only, 5 per 10 minutes and 20 a day per
  member, 100 a day in total (`PERSIST_AI_ENRICHMENT_GLOBAL_DAILY_LIMIT`), and
  one durable claim per product (`claim_scan_ingredient_research`), so a retry
  or equivalent barcode spelling can't bill twice.
- Images are kept only from `go-upc.s3.amazonaws.com` and Open Food Facts.

**`scan-barcode`**: after a provider finds a product, the server saves its own
copy through `persist-go-upc-product` (internal call for the member, up to
3.5 s) and returns it as `persisted`. A failed or slow save never affects the
scan. The current app uses that record instead of sending the product back.

**`resolve-supplement-product`**: saves only what the server fetched itself
(the DSLD label, or Go-UPC data whose barcode matches), for the member.

**`scan-supplement-photos`**
- Signed-in members only (guests `401`), as before.
- After a usable extraction, the product is saved through the RPC above, from
  the server's own reading of the photos, so every app version gets a product
  id it can add to the Stack (owner decision, 12 December 2026). Any failure,
  mismatch or protected record still returns the extracted ingredients; the
  scan succeeds and counts once.
- The scan is recorded as successful **with the exact body sent**, after the
  save: a retry after a dropped response returns the same answer (same product
  id) with no OCR, model or catalogue work.
- Classification, naming, score refresh and review follow-ups are best-effort
  after a successful write. Errors are generic, with a request ID.

**`process-photo-rescue-reviews` / `queue-missing-active-ingredients`**: scans
only queue review candidates; paid supplement research is never started from
a scan (`research-pending-supplements` is an operator job). Queued names must
come from the product's own master row.

**`search-barcode-with-openai`**: retired. Returns its former empty result
with no AI call and no writes; stays deployed for June-August 2026 builds.

**`ai-supplement`**: refusals stay refusals (no keyword rescue). App data is
cleaned and sent only inside `<tracked_data>` in a user message; only system
messages hold instructions. The evidence catalogue is loaded on the server
(public data only, cached 10 minutes). RevenueCat timeouts give "try again"
(503), never "not Premium". Errors and logs carry no model output, prompts,
health data or secrets.

**App (JavaScript only, no native change)**: uses `scan-barcode`'s `persisted`
record; DSLD saves wait up to 6 s (the server re-reads NIH); barcode
equivalence uses `_shared/barcode-identity.js`.

### 11.2 Trade-offs and known limitations

- **Released builds, Go-UPC/EAN-Search products**: those builds look these up
  on the device and ask the server to save them; that is now declined. The
  product still shows, but it has no catalogue id, so Add to Stack asks the
  member to pick a catalogue item. The new build gets server-saved records.
- **Photo saves**: a signed-in member could still deliberately attach wrong
  photos to a barcode that has no protected record (as before Phase 0),
  limited by the photo quota (4 per 10 minutes, 30 a day) and scan
  allowances. The first photo save marks it `photo_verified`, after which
  photos can't change it; correct bad records in the SQL editor.
- **Guests**: guest scans show results but aren't saved.
- **AI chat**: a genuine question the model wrongly refuses now stays refused.
  Not measured against the live model (no paid calls in review); watch
  feedback.
- **AI enrichment off / no automatic research**: some provider products arrive
  without ingredients; members get the label-photo option instead.
- **Global save cap**: an abuser with several accounts could use the 500 a day
  shared cap, pausing catalogue saves (not scanning) until the next day.

### 11.3 Outstanding risk: provider keys in released apps

The October build calls Go-UPC and EAN-Search directly, so their keys can be
extracted. Rotating them now would break those lookups for that build, so
rotation waits until the new release has enough adoption. Until then: watch
Go-UPC usage weekly (fixed monthly allowance), check EAN-Search for a plan cap
or alerts, and set an OpenAI project budget. Then rotate both keys and remove
`EXPO_PUBLIC_GO_UPC_API_KEY` and `EXPO_PUBLIC_EAN_SEARCH_TOKEN` from `.env`.

### 11.4 Deployment order

1. Check: `npm run check:migrations`, `npm run test:db` and
   `npm run test:db:production-defaults` (both pass, including the two race
   checks), `supabase migration list` (only `20261212161539` and
   `20261213200000` pending).
2. Migrations: `supabase db push` (applies both, in order).
3. Optional secrets (defaults are safe): `PERSIST_PRODUCT_GLOBAL_DAILY_LIMIT`,
   `PERSIST_AI_ENRICHMENT_GLOBAL_DAILY_LIMIT`; leave
   `PERSIST_AI_ENRICHMENT_ENABLED` unset.
4. `persist-go-upc-product` **and** `resolve-supplement-product` together
   (the deployed resolver doesn't name the member, so its saves are refused
   by the new persist function until it is updated).
5. `scan-barcode`, `scan-supplement-photos`, `search-barcode-with-openai`,
   `ai-supplement`, `process-photo-rescue-reviews`,
   `queue-missing-active-ingredients`.
6. Not needed now: functions that only share changed modules (`account-access`,
   `premium-content`, `stacks-discovery`, `profile-avatar`,
   `enrich-product-image`, `lookup-apple-account`, `search-supplement-products`)
   keep their deployed bundles. The changes are compatible, so their next
   routine deploy picks them up.
7. The app build, after step 5.

**Privileges under production's defaults (checked 14 December 2026).** On
the hosted project, tables and functions the `postgres` role creates in
`public` get ALL / EXECUTE for `anon`, `authenticated` and `service_role`, and
PostgreSQL gives `PUBLIC` EXECUTE on new functions (read-only check of
production). Both migrations replace those defaults explicitly:
`persist_scan_catalogue_product`, `claim_scan_ingredient_research` and
`scan_catalogue_link_key` are executable by their owner and `service_role`
only (no `PUBLIC`, `anon` or `authenticated`); all three are security invoker
with an empty `search_path`. `scan_ingredient_research_claims` has RLS on, no
policies, nothing for `PUBLIC`, `anon` or `authenticated`, and only SELECT
and INSERT for `service_role` (its revoke now includes `service_role`, so the
hosted default ALL doesn't leave it UPDATE, DELETE or TRUNCATE). It has no
sequence. `supabase/tests/phase0_privileges_test.sql` checks this, and
`--production-defaults` runs the suite with the hosted defaults in the
disposable database. Calls as `anon` and `authenticated` are refused (42501).

### 11.5 Rollback

Prefer a forward fix: rolling back reintroduces the original weaknesses (open
catalogue writes, trusted app data, keyword refusal rewriting, AI barcode
search, internal error details). Roll back only the function that misbehaves.

| Function | Production source | Notes |
|----------|-------------------|-------|
| `persist-go-upc-product` | `f7f92e4` | Roll back `scan-barcode` and `resolve-supplement-product` with it. Reopens unverified saves. |
| `scan-barcode` | `f7f92e4` | Old `scan-barcode` doesn't save; the new app then gets no `persisted` record (no product id for provider finds). |
| `scan-supplement-photos` | `f7f92e4` | Writes without protected-record checks; returns internal error text. |
| `ai-supplement` | `09f81be` | Brings back keyword refusal rewriting and app data in system prompts. |
| `search-barcode-with-openai` | `09f81be` | Re-enables paid AI lookups and catalogue writes from old builds; prefer leaving it retired. |
| `resolve-supplement-product`, `process-photo-rescue-reviews`, `queue-missing-active-ingredients` | `f7f92e4` | Verified 14 December 2026 (read-only): the live source matches `f7f92e4` and each is still at its verified deployed version. Recheck if any is deployed again before Phase 0. |

Deploy from a separate worktree at the reference, so the function's own
`_shared` files come with it (`ai-supplement` needs `09f81be`'s RevenueCat,
auth and quota modules). The migrations can stay: older functions don't use
them. To undo only the ingredient linking, follow the rollback note at the top
of `20261213200000_link_scan_catalogue_ingredients.sql` (recreate the function
with `create or replace` from the `20261212161539` body plus its revoke and
grant lines; a plain re-run of that file fails because the function exists). Leftover secrets are
harmless.

---

## 12. NIH safeguards and privacy choices (14 December 2026)

Implemented and tested locally. **Nothing has been deployed, committed or pushed**, and measurement stays off. The two change sets are independent and can be reviewed separately.

### 12.1 Ship Stage A and Stage B together

Stage A and Stage B can ship together, with the NIH safeguards. Stage B sends every NIH (DSLD) lookup from Supabase's shared IP addresses, so the safeguards are required before the Stage B app goes live. Details, request counts and the NIH bulk-download recommendation: [measurement handover](measurement.md#nih-safeguards-and-scan-deadline-14-december-2026).

Migration order: `20261214131809_ai_privacy_permissions` → `20261214131815_phase1_aggregate_measurement` (Stage A) → `20261214170000_phase1_stage_b_resolution_measurement` (Stage B) → `20261214180000_scan_dsld_guard` → `20261214190000_privacy_choice_receipts`. Apply the guard migration before deploying `scan-barcode` or `persist-go-upc-product`. Set the secrets in section 5, deploy `scan-barcode` then `persist-go-upc-product`, then release the app. Hold `scan-supplement-photos` and `ai-supplement` until the app build with the Privacy screen is live.

**NIH safeguards change set:** `supabase/functions/_shared/{dsld-scan-match.js, dsld-guard.js (new), barcode-providers.js, barcode-resolution.js, scan-barcode-handler.js, quota-policy.js, quota.ts}`, `supabase/functions/{scan-barcode, persist-go-upc-product}/index.ts`, `src/data/scanBarcodeApi.js`, `supabase/migrations/20261214180000_scan_dsld_guard.sql`, `supabase/tests/scan_dsld_guard_test.sql`, `scripts/runDisposableDbTests.sh` (NIH race check), `scripts/lib/{nihSafeguards (new), scanResolution, phase0EdgeCompatibility}.test.mjs`, `scripts/measurement/{fakeGuardDatabase.mjs (new), nihSafeguardsComparison.mjs (new), stageBComparison.mjs}`, `package.json` (test list, `benchmark:nih-safeguards`).

### 12.2 Privacy choices screen

One "Your privacy, your choice" step after Create account, a Privacy screen behind one row in Profile → Settings, and a "turned off" notice when a member opens a feature they haven't allowed. Full description, consent records and the UK GDPR / PECR / Apple / Google check: [privacy review, section 7](privacy-release-review.md#7-privacy-choices-ux-14-december-2026).

**Privacy UX change set:** `features/privacy/{privacyChoices.js (new), PrivacyChoiceList.jsx (new), PrivacySettingsScreen.jsx (new), aiPermissions.js}`, `features/privacy/PrivacySettings.jsx` (removed; replaced by the Privacy screen), `app/privacy-settings.jsx` (new), `app/_layout.jsx`, `app/onboarding.jsx`, `app/(modals)/modal/{settings.jsx, ai-chat.jsx, supplement-info.jsx}`, `app/scanner/{index.jsx, photo-rescue.jsx}` (the photo choice is checked before the label-photo camera opens), `src/features/onboarding/OnboardingPrivacyScreen.jsx` (new), `src/lib/onboarding.js`, `supabase/functions/_shared/ai-privacy.js` (refusal wording only), `supabase/migrations/20261214190000_privacy_choice_receipts.sql`, `supabase/tests/privacy_choice_receipts_test.sql`, `scripts/lib/{privacyChoices (new), onboardingGateState, privacyRelease, featureAccess}.test.mjs`, `package.json` (test list).

### 12.3 Checks run (local machine, 14 December 2026)

`node --test scripts/lib/*.test.mjs` (all pass), `npm run test:db` and `npm run test:db:production-defaults` (15 files and 4 race checks, all pass), `npm run check:migrations`, `npm run lint`, `deno check --no-lock supabase/functions/*/index.ts`, `npx expo export` for iOS and Android. Phone checks: [device testing plan](device-testing-plan.md) (covers everything unreleased since Phase 0) and [privacy review, section 7](privacy-release-review.md#still-to-check-on-phones-ios-and-android-development-build-test-backend), plus a scan of a DSLD-only product, a provider-only product and an unknown barcode on each platform.

## 13. Profile screens and username check (17 December 2026)

Implemented and tested locally. **Not deployed, committed or pushed.**

The single profile screen in onboarding is now one question per screen: age, username, optional photo (and name first, only for accounts without one). The required fields, the 18–120 age rule, the username rules, the private visibility defaults and the order of the other onboarding steps are unchanged.

- **Saving:** nothing is written until the last screen, so answers can be changed freely (a saved username locks for 30 days). Until then they are kept on the device, per account, and removed when the profile is saved, on sign-out and on account deletion.
- **New migration `20261217100000_username_availability`:** adds `public.is_username_available(text)`. A signed-in, non-anonymous member gets true, false, or null past 30 checks a minute or 300 a day. It returns nothing about the owner and reserves nothing; the unique constraint still decides. It confirms that a name is in use even when its owner's profile is private, as a failed claim already does.
- **Deployment order:** either way round. Without the function the app shows no green tick and everything else works. Rollback: `drop function public.is_username_available(text);`.
- **Files:** `src/features/onboarding/{OnboardingProfileScreen.jsx, v6Primitives.jsx, OnboardingPrivacyScreen.jsx (progress value only)}`, `src/features/onboarding/profile/` (new), `features/stacks/{useUsernameAvailability.js (new), publicProfileApi.js, ownProfilePhoto.js}`, `src/lib/{onboarding.js, account.js}`, `supabase/tests/username_availability_test.sql`, `scripts/lib/onboardingProfile.test.mjs` (new) and the tests that described the old screen.
- **Still to run:** `npm run test:db` with the new SQL test (it passed against the local test database).

## 14. Photo recoveries and returning from Privacy Settings (17 December 2026)

Found in the phone test. Local and uncommitted; nothing is deployed.

- **A recovery was used before any photo.** The server counted a photo recovery as soon as a scan confirmed a missing product. A member who then tapped Not now had still used 1 of 10. Now the first photo attempt uses it: `scan-supplement-photos` records that attempt after sign-in, rate limit, image and privacy checks, and before any OCR or AI work.
  - Retries for the same product don't use another. A started recovery still counts after it's closed, so the limit can't be reset.
  - Several missing products can now be open without using any, so the limit is also checked at the first attempt, under the member's lock. Past it the function answers `scan_recovery_limit` (429), processes nothing and charges nothing. The photo screen already handles that answer.
  - A processed photo that can't be read still counts, because processing began.
  - Scans are charged as before: a missing product never uses one.
- **New migration `20261217110000_count_recoveries_when_photos_start`:** adds `started_scan_recoveries`, updates `grant_scan_recovery` and replaces `record_scan_recovery_attempt` with a version that takes the monthly limit. All three are for `service_role` only. No rows change, and recoveries opened earlier without photos stop counting.
- **Deploy order:** the migration first, then `scan-supplement-photos`. The function already deployed keeps working with the new migration, with the same limit of 10. The new function needs the migration.
- **The scanner lost the product.** It starts a fresh scan whenever it comes back into view, which also closed the recovery on the server. Now, when Privacy Settings is opened from a missing product's "turned off" notice, the scanner keeps that product for the return. Take pictures continues the same scan with no new lookup. Every other return to the scanner still starts fresh. This needs an app build.
- **Files:** `app/scanner/index.jsx`, `features/privacy/aiPermissions.js`, `supabase/functions/_shared/{access.ts, access-policy.js}`, `supabase/functions/scan-supplement-photos/index.ts` (comment only).
- **Tests:** `scripts/lib/scannerPrivacyReturn.test.mjs` (5, rendered with the real scanner store), `supabase/tests/scan_recovery_counting_test.sql` (30), and 2 more in `scripts/lib/scanAllowancePolicy.test.mjs`.

## 15. Dose starts from the label's serving size (17 December 2026)

Requested in the phone test. Local and uncommitted; nothing is deployed.

- **Why Dose was blank:** the Add to Stack form was given only a product's name, ID and type. The serving size was saved but never passed on.
- **Now:** a new Stack entry starts with the product's serving size ("2 Capsule(s)" becomes "2 capsules"), editable, with "Based on the label’s serving size. Adjust if needed." underneath. The form reads it from the catalogue record itself, so scans, search, history and product pages all behave the same.
- **Which serving sizes are used:** only ones read from a label.
  - NIH label: `dsld_verified` with `name_source` `dsld`.
  - Label photos: `photo_verified` with `name_source` `photo_rescue_ai`.
  - Plain `verified` is not enough. It's the column's default value, and catalogue imports (`name_source` `ai` or `raw`) have it with a serving size that a model extracted from Open Food Facts text. Those products stay blank, as do all retailer listings.
- **Ambiguous wording stays blank:** ranges, alternatives, directions ("2 capsules daily"), strengths ("500 mg"), pack sizes and wording the app doesn't recognise. Nothing about frequency or recommended dose is worked out.
- **The member's dose always wins:** a typed, edited or cleared dose is never replaced, and existing Stack entries are never prefilled.
- **Server fix:** for an NIH label with a range or several servings, only the first amount was being saved. `dsldServingSizeText` in `_shared/persist-product-policy.js` now keeps the whole wording ("1 to 2 Capsule(s)"). NIH amounts are stored per serving, so scores don't change. Records already saved from such a label keep the shorter text until they're saved again.
- **To release:** an app build, plus `scan-barcode` and `persist-go-upc-product` for the server fix. No migration. The app change works without the server fix.
- **Files:** `features/supplements/{servingSizeDose.js, useDoseField.js}` and `src/data/getProductLabelServingDose.js` (new), `app/(modals)/modal/supplement.jsx`, `supabase/functions/_shared/persist-product-policy.js`.
- **Tests:** `scripts/lib/servingSizeDose.test.mjs` (12, including the rendered form).

## 16. Ingredient breakdown left out an ingredient (17 December 2026)

Found in the phone test with barcode F. Local and uncommitted; needs an app build only.

- **Symptom:** the product page listed Vitamin C and Zinc, but "Ingredient breakdown" described only Vitamin C.
- **Cause:** `buildSectionBody` in `src/data/buildLinkedSupplementPayload.js` removed repeats by comparing the description text alone, so a second ingredient with the same text lost its whole entry. The code dates from the first scanning release. The local catalogue gives every ingredient the same description, which is why it showed up there.
- **Reach:** any product whose ingredients share wording, in Ingredient breakdown, Ingredient guidance, Potential benefits and **Risks & Interactions**, on Free and Premium. Saved data, linked ingredients, doses and scores were never affected.
- **Fix:** a repeat is now the same ingredient with the same text. Ingredients without details still have no entry.
- **Tests:** two in `scripts/lib/buildLinkedSupplementPayload.test.mjs`, and `scripts/lib/productIngredientBreakdown.test.mjs`, which renders the real product page on Free and Premium.

## 17. Stack previews said "Not rated" (17 December 2026)

Found in the phone test. Local and uncommitted; needs an app build only.

- **Symptom:** every product in Profile → My Stack said "Not rated", though Home and the product page showed its score.
- **Cause:** Home and the product page work the score out from the product's ingredients. The Stack preview, and the Stack other members see, read a stored copy (`supplement_products_master.overall_evidence_score`). Only the nightly `refresh-product-scores` job fills that in, at 03:00 UTC and 25 products a run, so a new product has none until then, or longer if more than 25 are waiting. The local test stack never runs the job.
- **Not the cause:** product IDs. They reach the server intact, and it returns the right product for each.
- **Reach:** private and public previews and other members' Stacks, on Free and Premium. Ingredients tracked on their own were never affected.
- **Fix:** `features/stacks/stackEvidenceScores.js` works out the missing scores with the calculation Home uses. Stored scores are kept, products that can't be scored stay "Not rated", and a lookup that fails or takes over 5 seconds shows the Stack without them.
- **Unchanged:** scoring rules, the Stack-view allowance, and what is shared (no doses or schedules). Only the free overall score is used; no Premium evidence is requested.
- **Search:** it works scores out itself, but only for products whose doses can all be compared with a target. For the rest it falls back to the stored score, so a new one could say "Not rated" there too. Section 18 fixes that.
- **Files:** `features/stacks/{stackEvidenceScores.js (new), discoveryApi.js}`, `app/me/stack.jsx`.
- **Tests:** `scripts/lib/stackPreviewScores.test.mjs` (7), which renders both real screens on Free and Premium.

## 18. Products are scored when they're saved (17 December 2026)

Requested after section 17. Local and uncommitted; nothing is deployed.

- **Now:** when a scan, a search selection or label photos save a product or change its ingredients, the server answers as before and then scores that product in the background. Until now it waited for the nightly job.
- **Same rules:** it uses the nightly job's own queue, scoring and commit, for one product. Products that can't be scored are stored without a score and stay "Not rated". Scoring doesn't change a product's verification status, and protected records aren't rewritten or rescored.
- **Rankings:** still only `verified`, `photo_verified` and `dsld_verified` products. An eligible new product now appears straight away instead of after the nightly run.
- **Fallback:** the save itself queues the product in the database, in the same transaction. If scoring fails, is cut off or isn't deployed yet, the product stays queued for the unchanged nightly job. If the product is saved again while it's being scored, it's scored again.
- **Still left to the nightly job:** changes that don't go through a member's save, such as `research-pending-supplements`, the operator scripts and edits in SQL. It scores 25 products a run. Products scored on save no longer use those places.
- **New migration `20261217120000_claim_one_product_score_refresh`:** adds `claim_product_score_refresh(uuid, text, text)`, for `service_role` only. No table or row changes.
- **Deploy order:** the migration, then `persist-go-upc-product` and `scan-supplement-photos`. No app build. Functions deployed without the migration leave products queued, as today. Older app builds benefit too.
- **Speed (local, 57 saves each):** the median save took 9 to 17 ms before and 8 to 10 ms after, because queueing moved out of the request too. Scores were stored a median 11 ms after the save, 160 ms at most. Hosted timings will be slower and haven't been measured. Search code isn't touched.
- **Files:** `supabase/functions/_shared/product-score-refresh.ts`, `supabase/functions/{persist-go-upc-product, scan-supplement-photos}/index.ts`.
- **Tests:** `scripts/lib/productScoreOnSave.test.mjs` (6), one more each in `phase0EdgeCompatibility` and `photoRescuePersistence` (both answer while scoring is stuck), and `supabase/tests/product_score_on_save_test.sql` (24, run against the local test database and rolled back).
- **Still to run:** `npm run test:db`, which needs 5 GB of free disk.

## 19. Health entries can be edited (17 December 2026)

Local and uncommitted. App code only: no migration, function or app build change.

- **Cause:** every slider release and every save in the entry sheet added a new entry. Nothing could update one, and the sheet's "Update today" button added another entry too.
- **"+" always adds a new entry**, for every metric, with an empty note and the usual starting value. The sheet's button says "Save".
- **Sliders** change today's most recent entry and keep its note and time, or create today's first entry (`setLatestScore`).
- **Editing:** tapping a row on the metric screen opens the sheet with its value and note and "Save changes" (`updateEntry`; the date and time can't be changed). "Show older entries" reaches rows beyond the last five. Deleting still asks first.
- **Times:** rows show "17 Dec, 14:05". New entries store a local `time`. Older ones get it from their id (`getEntryTime`). The onboarding weight has none.
- **Calculations (`getCalculationEntries`):** each day of a subjective score counts once, as its average, in the chart, the average, the Health cards' small charts and the trends on Home and Stats. "Over N entries" in Stats still counts entries. Weight, blood pressure, glucose, training and other measurements count every reading. A day of sleep is its total (section 20).
- **Existing entries** are never merged, changed or removed.
- **Apple Health rows** are read-only and labelled. The bin was removed from them, because a sync could bring the value back. A member's own entry still replaces the Apple value for that date, and deleting it brings the Apple value back.
- **Premium:** opening an entry uses the existing `health_metric_entry` check. The slider now uses the current check instead of the one from its first render.
- **Also fixed:** a screen left open past midnight writes to the new day. A severity score of 0 no longer shows as 5 on the metric screen. An Apple Health sync no longer resets a half-filled sheet. The onboarding weight stays edited or deleted at the next launch.
- **Stored data:** additions to `health-store` only: `time` on new entries, `editedAt` on edited ones, and `dismissedEntryIds`. The store version is unchanged.
- **Tests:** `scripts/lib/healthEntryEditing.test.mjs` (19), with `meSegments.test.mjs` and `metricTrends.test.mjs` updated.

## 20. Day view for health metrics (17 December 2026)

Local and uncommitted. App code only, JavaScript only: no migration, function or new native module.

- **Day view ("D"):** one calendar day, with arrows to step between days. The left arrow always works, and an empty day says "No entries for this day". The right arrow is off only on today. Scores, blood pressure, glucose and weight (`isIntradayMetric`) get a line chart by time of day, with the average, highest and lowest. Training shows the day's sessions as bars. It's the default for scores; other metrics still open on the week.
- **Only recorded readings:** a tap or drag selects the nearest one and shows its score, time and note, with a selection haptic when it changes. The curve is monotone, so it can't rise above or dip below the readings on either side. A reading without a known time counts in the average and is mentioned under the chart, not plotted.
- **Time axis** fits the day's readings. A single reading gets the full 24 hours.
- **Longer charts** are unchanged, except that tapping a day opens it. On an earlier day, the list below shows that day's entries, ready to edit. Logging goes back to today.
- **Sleep:** a day is the total of its entries (`getCalculationEntries`), on charts, the Health card and trends. Entries saved before `time` existed were corrections of each other, so only the last of those counts.
- **Apple Health import fixes (`appleHealth.js`):**
  - Overlapping sleep records count once.
  - A night counts towards the day it ended. Sleep less than 2 hours apart is one session.
  - The sync reads whole days, and the evening before for sleep. Until now an afternoon sync deleted the previous day's sleep and morning measurements and didn't read them again.
  - Weight, blood pressure and glucose keep the time they were measured. There's still one value a day, the latest.
  - The last 180 days are re-read once (`appleHealthImportVersion`) to repair history. That pass only replaces values. It never removes a day Apple Health returns nothing for.
- **Naps and corrections:** section 21.
- **Also fixed:** cardio and endurance bars ran off the top of the chart above 12 minutes. "7h 60m" can't appear any more.
- **Files:** `features/health/dayReadings.js`, `features/health/components/DayReadingsChart.jsx`, `app/health/[metric].jsx`.
- **Tests:** `scripts/lib/healthDayView.test.mjs` (15), `scripts/lib/appleHealthImport.test.mjs` (3).
- **Fixed after the first phone test:** the left arrow stopped at the first day with an entry, so it did nothing when everything was logged today. Its touch area was also 36 points instead of 44.
- **On the phone:** all Day view checks passed. Still to test: a real Apple Health sync.

## 21. Add a nap and Edit sleep (17 December 2026)

Local and uncommitted. JavaScript only: no migration, function or new native module.

- **Sleep has its own sheet (`SleepEntryModal`).** When sleep is recorded for the day, "+" offers "Add a nap" and "Edit sleep". Otherwise it offers "Log sleep" and "Add a nap". It works on the day shown in the Day view, so earlier days can be corrected too. Sleep is entered in hours and minutes.
- **A nap** has start and end times and adds to the day's total. It no longer hides Apple Health's night.
- **Edit sleep** replaces the day's main sleep and leaves added naps in place. Tapping an Apple Health sleep row opens it directly. The correction is a separate entry: Apple Health's record stays stored as it was, and deleting the correction brings it back. The app has no permission to write to Apple Health.
- **Overlaps:** each minute counts once across Apple Health's sleep and the member's naps. The form shows how much is already recorded, and won't add a nap that is fully covered. The sum is in one place, `summarizeSleepDay` in `features/health/sleep.js`, used by the form, charts, averages, trends and the Health card.
- **Stored data:** naps have `kind: "nap"`, `start` and `end`. Corrections have `replacesAppleHealth` and `replacedPeriods`. Apple Health sleep entries gain `periods`, the times asleep. The import version is now 3, so recent history is re-read once.
- **Limits:**
  - Sleep the member logs or corrects is a duration without times. A nap can be checked against the Apple Health periods it replaced, but not against sleep logged by hand.
  - A correction covers Apple Health's whole figure for the day, including sleep it records later that day.
  - A nap can't cross midnight.
- **Shared sheet:** the frame and styles moved from `HealthEntryModal` to `EntrySheet`, unchanged except for a height limit so tall forms scroll on small phones.
- **Tests:** `scripts/lib/sleepEntries.test.mjs` (9).
- **Not tested on a phone yet.**

## 22. Fixes after the iPhone testing session (17 December 2026)

Implemented and tested locally. **Not deployed, committed or pushed.** Measurement stays off.

### 22.1 What changed

| Area | Change |
|---|---|
| Account deletion | All database rows go in one transaction, so a failure leaves the account whole and a retry finishes it. A repeat after success also succeeds. The app clears the phone's data and returns to the welcome screen. Errors are in plain words |
| Reminders | The switch changes on the first tap and goes back only if saving fails. Development builds log what iOS has scheduled. A dose due in less than 60 seconds is skipped until the next day |
| Stack links | Sharing and copying give only a link. Website and store setup: [shared Stack links](stack-links.md) |
| Text size | One shared text component lets text grow until 36 points (always at least 1.35 times). Rows stack and limits on lines are lifted above 1.35 times. The tab bar keeps its height, as iOS's own do: pressing and holding a tab shows its name enlarged |
| Privacy checks | Answer within 6 seconds offline. A choice that can't be confirmed is treated as off, and the server still checks every request |
| Privacy screen | The error is above the options, and only the switch being changed moves |
| Old questionnaire | Removed from Settings; old links go to the home screen. Its screens remain in the code, unreachable, and can be deleted later |
| Sleep charts | Naps are stacked in amber, with a legend. The small chart on the Health page counted a day twice and could show only the nap: fixed |
| Rankings | Loading, failed, empty and loaded are separate, and "Try again" asks the server again |
| Wording | One rule for singular and plural ("1 day") |
| Search | Ingredients first, then products. Coverage below |

### 22.2 Search coverage

| Source | Searched by name? | Ingredients and doses in results? | Cost and limits | State |
|---|---|---|---|---|
| `supplement_products_master` (our products) | Yes | Yes | Free | **Fixed.** It returned at most 12, in no set order, and only exact phrases in the name. Now name, brand and ingredient, any word order, ranked, with more pages. Products without a photo, dose or verification are included and keep their restrictions |
| `supplements` and aliases (active ingredients) | Yes | Evidence and dose guidance | Free | Shown first |
| `user_custom_supplements` | Yes, the member's own only | As entered | Free | Unchanged |
| `dsld_products_cache` (saved NIH labels) | Yes | Yes | Free | **Fixed:** brand is searched too |
| NIH DSLD, live | Yes, from 3 characters, up to 8 results | When the product is opened | Free. 1,000 requests an hour for each server address. Cached 15 minutes | Unchanged. Searches aren't counted by the scanner's hourly NIH guard |
| EAN-Search | Yes, when its token is set, up to 12 results | No | Paid for each request. Cached 15 minutes | Unchanged |
| Go-UPC | No, barcode only | When scanned | Paid | Unchanged |
| Healthcare API (Holland & Barrett, Superdrug, Tesco) | No, barcode only as built | When scanned | Paid | Unchanged |
| Open Food Facts, live | No, barcode only | When scanned | Free, with a fair-use limit | Gap |
| `off_products` (our Open Food Facts import) | Only products already moved into our products table | Raw text until processed | Free | Gap |
| `retail_supplement_product_staging` | No | Raw shop data, not processed | Free | Gap |
| `barcode_product_seed` | No, not used by the app | No | Free | Gap |

A member can search 30 times a minute and 500 times a day; "Show more" counts. The gaps hold unprocessed records: showing them would put products without checked ingredients or doses in the results. How many there are in production is not known here.

### 22.3 Deployment order

1. Apply `20261217130000_atomic_account_deletion`, then deploy `delete-account`.
2. Apply `20261217140000_catalogue_product_search`, then deploy `search-supplement-products`.
3. Release the app.

Each function needs its migration first. Installed apps keep working with both.

### 22.4 Checks run

| Check | Result |
|---|---|
| `node --test scripts/lib/*.test.mjs` | 1,336 of 1,336 |
| `test:functions`, `test:stacks`, `test:photo-capture`, `test:measurement`, `test:reminders` | All passed |
| Lint, `check:migrations`, `deno check` on all functions | No errors |
| `expo export`, iOS and Android | Both built |
| Database tests | 20 files, 574 checks, and 4 race checks, all passed in an empty copy on the local server |
| `npm run test:db` and `test:db:production-defaults` | **Not run:** too little disk space (1.8 GiB free; they keep 5 GiB free). Run both before deploying. Account deletion depends on default permissions, so the second matters most |

### 22.5 Still to do

- Deleting an account doesn't remove the customer records at RevenueCat or PostHog.
- The chart's axis labels don't grow with the text size. The same values are listed as text below it.
- Reminders, text size, deletion and the other retests on the iPhone: `DEVICE-TEST-RUN.md`, finding 24.
