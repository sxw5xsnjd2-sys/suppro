# AGENTS.md

## Project Scope

- This file applies to the app in `suppro/`.
- Stack: Expo Router + React Native (JavaScript/JSX) + Supabase + Zustand.
- Current architecture (from recent commits): app code migrated from TS to JS, with a single TypeScript Supabase Edge Function at `supabase/functions/ai-supplement/index.ts`.

## Context Maintenance

- Codex may update this `AGENTS.md` file (add, edit, or remove lines) whenever relevant to keep project context accurate and up to date.
- Updates should be concise, factual, and consistent with the current codebase and decisions made in this repo.
- Existing guardrails in this file remain in effect unless you explicitly change them.

## Setup Commands

- Install deps: `npm install`
- Start dev server: `npm run start`
- Run iOS target: `npm run ios`
- Run Android target: `npm run android`
- Run web target: `npm run web`
- Lint: `npm run lint`
- Tests: `node --test` files in `scripts/lib/*.test.mjs` (e.g. `npm run test:reminders`); there is no `npm test` script.
- Database (pgTAP) tests: `npm run test:db:dry-run` (read-only space check: needs 5 GB left free), then `npm run test:db`. Runs `scripts/runDisposableDbTests.sh`: a pinned, disposable, network-less Postgres container with every migration applied; never a hosted project. Its header lists the stand-ins for services the migrations don't create.
- Deferred migrations: `supabase/migrations-deferred/` holds SQL that must not ship yet (the Premium evidence lockdown, Phase 3; see its README). The Supabase CLI never reads it. `npm run check:migrations` must pass before any `db push`: it fails if lockdown SQL appears in `supabase/migrations/` or the deferred file changes. Evidence enforcement at the database is deferred, not done.

## Code Style Rules

- Use JavaScript/JSX for app code (`.js` / `.jsx`) unless a file is already TypeScript (Edge Function).
- Use functional React components with hooks.
- Treat the homepage as the design reference for all screens; align new or updated UI with its visual system unless explicitly told otherwise.
- Keep imports using configured aliases when possible:
  - `@/*` for app-root paths
  - `@src/*` for `src/*`
- Follow existing style conventions:
  - double quotes
  - semicolons
  - `StyleSheet.create` with styles at file bottom
- Visual style (Dec 2026): violet accent tokens (`colors.accentInk`, `accentSoft`, `borderAccent`, `borderAccentSoft`; `shadows.card`/`floating`/`accent`), floating white pills, pale violet icon circles; highlight cards use `PrimaryCard variant="accent"` (brand gradient, as the AI summary). Page background: a window-sized diagonal lavender → pearl → peach gradient (`appTheme.backdrop.pageColors`, drawn by `AppBackdrop`) with a violet-to-rose glow; solid base `screen.background` `#F7F1F5`; violet-tinted neutrals; medals use `appTheme.metals` (champagne gold, platinum, rose bronze) via `BenefitIconBadge`. Period pickers use the shared `SegmentedControl` (white floating pill, `accentSoft` selection); trend colours come from `appTheme.tones` (positive/caution/neutral), progress rings from `appTheme.ring`, health metric group colours from `features/health/groupAccents.js`.
- Prefer theme tokens over hardcoded values:
  - `colors`, `spacing`, `radius`, `shadows`, `typography` from `theme/`
- Prefer reusing shared components before introducing screen-specific primitives.
- Extract repeated styles into shared tokens, theme values, or reusable components instead of duplicating them.
- Keep icons unchanged unless explicitly instructed to replace them.
- Preserve accessibility behavior and touch target sizing when updating UI.
- Keep date keys in local ISO format (`YYYY-MM-DD`) across stores and analytics logic.

## Framework Details

- Expo SDK 54 with `expo-router` file-based routing.
- Route groups:
  - tabs: `app/(tabs)/`
  - modals: `app/(modals)/`
- Global state:
  - `features/supplements/store.js` (persisted with AsyncStorage)
  - `features/health/store.js` (persisted with AsyncStorage)
  - `features/ai/store.js` (chat state)
- Supplement reminders: `features/reminders/` (local `expo-notifications`, wired from `app/_layout.jsx` and Settings).
  - Finite queue of one-off notifications (max 60 / 28 days, below iOS's 64 pending limit), replanned on launch, foreground and store changes; no background refill.
  - Per-account preference key `suppro.supplementReminders.enabled.v1:account:<id>` (missing = ON); one automatic OS prompt per device.
  - Branded sound `assets/sounds/suppro_reminder.wav` (bundled via the plugin's `sounds`). Android channel sounds are fixed at creation: changing the sound needs a new channel ID (current `supplement-reminders-v2`) with the old ID added to `LEGACY_SUPPLEMENT_REMINDER_CHANNEL_IDS`.
- Me tab (`app/(tabs)/profile.jsx`) is a profile homepage linking to `app/me/{stack,adherence,health,privacy}.jsx` (`ME_ROUTES` in `src/lib/routeCompatibility.js`). Profile, Stack and privacy are free; Adherence and Health keep the Premium gate. Legacy `/stats`, `/health` and `?segment=` links map to the sub-pages.
- Stacks (`features/stacks/`, phase 1): opt-in `public_profiles` and `stacks` tables (migration `202611140001`, already deployed: add new migrations instead of editing it), owner-only RLS, both visibilities default private. `profiles` stays owner-only and is never exposed.
  - The unique lowercase username is the only public identity (avatar initials come from it). `display_name` was dropped in `202611140002`; never use `profiles.name` publicly. No `public_profiles` row means "Set your username", and nothing can be public without one.
  - The public Stack mirrors today's active Tracker supplements; only `{type, id, name}` leaves the device (`buildPublicStackInput`) and the server rebuilds name/brand/image/evidence score. Never upload doses, timing, schedules, `takenTimesByDate` or adherence.
  - `publicStackSyncController` syncs on sign-in, foreground and supplement-list changes, and never publishes from another account's store. RLS refuses Stack writes while `stack_visibility` is private; making it private deletes the row server-side.
- Stacks phase 2 (Premium discovery): migrations `202611150001_add_stacks_safety.sql` and `202611150002_add_stacks_discovery.sql`, Edge Function `stacks-discovery`, screens `app/people/{index,[publicId]}.jsx`, `app/me/{blocked,community}.jsx`.
  - `public_profiles` and `stacks` stay owner-only under RLS; never add cross-user policies. Other members' data is only reachable through service-role-only SQL functions called by `stacks-discovery`, which authenticates (no anonymous users), verifies Premium with RevenueCat for `search`/`profile` (fails closed) and rate-limits (`stacks-discovery` / `stacks-moderation` quotas). Block, unblock, report and the block list need a session but not Premium.
  - A profile is discoverable only while public, Community Guidelines accepted, not held by an admin, not blocked either way and its username passes `public_profile_blocked_terms`. Private, blocked and missing profiles return the same `null`.
  - Link to profiles by `public_profiles.public_id` (random, pinned by trigger); never expose auth user ids, which are also RevenueCat app user ids.
  - Making a profile or Stack public requires `community_terms_version` (`COMMUNITY_TERMS_VERSION` must match `current_stacks_community_terms_version()`); the server sets the acceptance time.
  - Never persist other members' profiles or Stacks on device, and never show Stack update timestamps. Moderation is done in the SQL editor (`docs/stacks-moderation.md`).
- Stacks profile pictures: migration `202611160001_add_stacks_profile_pictures.sql`, Edge Function `profile-avatar` (own photo: `get`/`upload`/`remove`, any signed-in member, no Premium), client in `features/stacks/{profilePhotoPolicy,profilePhotoApi,profilePhotoPicker,ownProfilePhoto}.js`.
  - Photos live in the private `profile-pictures` bucket at `<public_id>/<uuid>.jpg` (never the auth id: signed URLs contain the path). No `storage.objects` policies: the app never touches Storage directly. The current object is in server-only `public_profile_avatars`.
  - The app sends a 512 x 512 JPEG (library only, no camera); the function re-checks it is a square JPEG of at most 1 MB and strips EXIF/XMP before storing. Replacing or removing deletes the old object unless an open report captured it.
  - Others only get a photo as a short-lived signed URL (5 minutes) from `stacks-discovery`, for rows that pass the usual discovery checks. Photos are cached in memory only (`cachePolicy="memory"`). `delete-account` removes the member's folder before deleting the profile.
  - Report reasons are picked from `ReportReasonSheet`, not an `Alert` (Android shows at most three alert buttons). `expo-image-picker` is listed explicitly in `app.config.js` (after `expo-camera`, with `microphonePermission: false`) so no new camera or microphone permissions are added.
- Username cooldown (migration `202611170001_add_username_change_cooldown.sql`): `public_profiles.username_changed_at` is set by trigger `guard_public_profile_username()` from server time on the first username and each change; members can't write it, and other settings never reset it. Member renames within 720 hours raise 23514 `username_change_cooldown`; the SQL editor (no JWT) can rename or adjust it. Members can't delete their `public_profiles` row (policy dropped, delete revoked) so the cooldown can't be reset; account deletion cascades from `profiles`. Existing rows were backfilled from `created_at`. Profile & Privacy locks the field using `getUsernameChangeAvailableAt`.
- Onboarding (`src/lib/onboarding.js` gate, `app/onboarding.jsx` steps): intro slides → dismissible Premium offer (`step=paywall&origin=onboarding`, closing goes to Create account) → Create account → missing profile fields → for new accounts only, optional Apple Health (iOS) and reminders → Home. Per-account markers only (`...:account:<id>`); "Create account" sets `newAccountSetup` (skipped if the account already finished setup). Never add device-wide completion flags: they outlive deleted accounts.
- Free "add a missing product" (migration `202612100001_add_scan_recovery.sql`): `scan-barcode` converts the held scan into an uncounted `recovery` only after confirming the miss itself; `scan-supplement-photos` counts attempts and never finalises a recovery. No client "skip allowance" flag. At the monthly limit (`SCAN_RECOVERY_MONTHLY_LIMIT`) the failed scan is released uncharged and closed (`scan_recovery_limit`); scanner copy comes from the server's `recoveries` answer via `describeProductAddition`, never assumed.
- Stack sharing requires a public profile (migration `202612100002`): turning sharing on while private is refused (23514 `stack_requires_public_profile`); going private turns sharing off. Never fix records by making profiles public.
- Home's AI summary is Premium: `PremiumAISummary` in `app/(tabs)/index.jsx` (inputs, cache, fetch and local fallback) mounts only for Premium, keyed by account; Free sees `LockedAISummaryCard` (tap → `requireSubscriptionAccess("ai_summary")`). Cached summaries carry their `accountId`. `ai-supplement` checks the RevenueCat entitlement server-side.
- Dose-adequacy assessments (`features/supplements/doseAssessmentAccess.js`) are Premium in the app; label amounts, overall scores, tracker evidence badges and safety information stay free.
- Taps: Premium buttons present the RevenueCat paywall from the status already held (no purchase re-sync first, no presentation timeout: `presentPaywall` resolves only on close). `premiumTapGate` keeps one paywall at a time, remembers one tap while the status loads (`PremiumTapGateHost` shows Checking/Try again/Cancel) and runs the tapped action after Premium is confirmed or a verified purchase; pass it with `runWithSubscriptionAccess(name, action)`. Unless RevenueCat `isReady` (and has native UI and no `configurationError`), the in-app paywall route opens instead (never a silent no-op): builds without purchases (`purchasesUnavailable`) get an immediate benefits panel with Close, failed setup or status checks get Try again (`retryConfiguration`) and Close, and members never see SDK text (`toMemberPaywallErrorMessage`). With no free scans left, camera, typed and server-refused scans open the paywall directly (one at a time, then a 4 s camera pause) and the camera stays live; the 10 free photo recoveries keep a "Photo recovery limit reached" alert (`describeProductAddition`, server limit and reset date). `useSubscriptionAccess` must not use route hooks (`useSegments`/`usePathname`/`useGlobalSearchParams`): they re-render every screen using it on each navigation. Dev-only `[tap-timing]` logs come from `src/lib/tapTiming.js`.
- Settings subscription status: `resolveSubscriptionStatusView` combines the device SDK and the `account-access` answer; RevenueCat `statusCheckError` is temporary and retried, `configurationError` is for real setup failures.
- Phase 0 security (handover section 11): catalogue scan saves go through the service-only RPC `persist_scan_catalogue_product` (migration `20261212161539`), which never overwrites a verified, curated or photo-verified master and refuses a requested product whose barcode differs. Provider and DSLD saves also link their own label ingredients to `product_active_ingredients` for Add to Stack (migration `20261213200000`; exact catalogue matches only, never AI-researched text; provider doses `unverified`, DSLD doses `verified`); the scan result offers label photos when a product has no linked rows. `persist-go-upc-product` accepts internal callers (which must pass `onBehalfOfUserId`) and signed-in members only (guests 401), re-fetches DSLD and Open Food Facts data itself and declines other app-supplied product data (`_shared/persist-product-policy.js`); `scan-barcode` saves provider products server-side and returns `persisted`. `scan-supplement-photos` saves members' photo results through the same RPC (so every app version gets a product id), records the scan with the exact body sent (identical retries), and any save failure still returns the scan. Barcode equivalence lives in `_shared/barcode-identity.js` (shared with the app). Paid AI enrichment is off unless `PERSIST_AI_ENRICHMENT_ENABLED=true`. `search-barcode-with-openai` is retired (empty result). `ai-supplement` never rewrites refusals, sends app data only inside `<tracked_data>` in a user message (`_shared/ai-prompt-context.js`) and loads the evidence catalogue server-side. User-facing errors go through `_shared/safe-error-response.js`.
- Data layer:
  - public Supabase client in `src/lib/supabase.js`
  - scoped Supabase client via `getScopedSupabase()` with `x-client-id` header
  - client identifier managed in `src/lib/clientId.js`
- AI summary backend:
  - Supabase Edge Function `ai-supplement`
  - configured in `supabase/config.toml`
  - OpenAI call is server-side only

## Build and Test Conventions

- Required local quality gate before shipping changes: `npm run lint`.
- Before redesigning remaining screens:
  - inspect the homepage implementation first
  - extract reusable homepage tokens into `theme/`
  - create and extend shared UI primitives before screen-by-screen restyling
  - preferred shared primitives include `AppHeader`, `GradientHeader`, `PrimaryCard`, `StatusPill`, `EvidenceDots`, `SectionTitle`, `AppButton`, and `EmptyStateCard`
- Since there is no automated test suite yet, run focused manual checks for changed flows:
  - home schedule/toggle taken
  - add/edit/delete supplement
  - supplement catalog search + user supplement creation
  - health metric add/log/delete
  - stats summary behavior (including fallback text)
- For web export builds, use Expo export flow (example): `npx expo export --platform web`.

## Guardrails (Do Not Change Without Explicit Approval)

- Preserve existing business logic and navigation flows when implementing UI changes.
- Do not change data models, Zustand stores, API calls, or Supabase contracts unless explicitly instructed.
- Do not break persisted store shape in AsyncStorage:
  - supplement fields (`id`, `catalogId`, `time`, `timeMinutes`, `daysOfWeek`, `startDate`, `endDate`, etc.)
  - `takenTimesByDate` keyed by `YYYY-MM-DD`
- Do not remove or bypass `getScopedSupabase()` or `getClientId()` when reading/writing `user_supplements`.
- Do not change `user-` prefixed ID semantics for user-sourced supplements.
- Do not rename route groups or modal paths used by router navigation (`/(tabs)`, `/(modals)`, `/modal/*`) without coordinated routing updates.
- Do not move OpenAI secrets to client code; `OPENAI_API_KEY` must stay server-side (Supabase function environment).
- Do not change the `ai-supplement` response contract without updating callers:
  - JSON object with `summary` and `recommendations` (array, max 4)
- Do not edit generated/runtime folders as part of feature changes:
  - `.expo/`, `dist/`, `node_modules/`, `supabase/.temp/`
