# SUPPRO device testing plan: everything unreleased since Phase 0

14 December 2026. This plan covers every change not yet in the App Store or Play Store build. Nothing here deploys anything or touches production. Every backend named below is a test backend.

| Area | Source |
|---|---|
| December visual refresh: violet accents, floating surfaces, metal medals | commit `0b5ce80` |
| Phase 0: secure catalogue saves, scan limits, paywall fallback | commit `80db74e` |
| Health, Stats and AI chat redesign | commit `453b839` |
| Freemium allowances and RevenueCat (server-enforced) | earlier commits, backend partly deployed 10 Dec ([handover](freemium-release-handover.md) §10) |
| Scanner Stage A/B: one `resolve` request, NIH safeguards, 25 s deadline | uncommitted ([measurement](measurement.md)) |
| AI privacy enforcement and the privacy choices screens | uncommitted ([privacy review](privacy-release-review.md) §7) |

Measurement stays off (`AGGREGATE_MEASUREMENT_ENABLED=false`) throughout. There is nothing to see for it on a device beyond the switch itself.

## 1. Where each check runs

| Code | Build | Backend | Use it for |
|---|---|---|---|
| **D** | Expo development build (current dev client), Metro with `--clear` | Local test backend (`suppro-local-test`). Every outside service is mocked, so it's free and you can force outages | Almost everything: UI, onboarding, privacy, allowances, scanner logic, timeouts, AI flows with mocked OpenAI, Health, Stats |
| **D+** | Same development build, with `.env.local` pointed at a hosted **test** Supabase project ([handover](freemium-release-handover.md) §8) | Real NIH, Go-UPC, EAN-Search, Healthcare API, OpenAI, Azure; RevenueCat sandbox | The few checks that need real data or real purchases on iOS. **These make small paid API calls: approve each session first.** |
| **T** | TestFlight (iOS) and Play internal testing (Android), release-signed | Test project (preview environment), never production | Release-mode behaviour, upgrading over the store version, Android billing, Google sign-in signing, links from other apps, performance |

Why some checks need **T**:
- **Release-mode behaviour:** `__DEV__` is off, so there are no development diagnostics, and the release Hermes bundle runs. Performance only means something in this mode.
- **Upgrading in place:** the build must have the store version's signing and bundle ID, so it installs over the app people have now.
- **Android purchases:** Google Play Billing only works for builds installed from Play.
- **Google sign-in on Android:** it depends on the Play App Signing certificate.
- **Purchases on the local backend:** RevenueCat is blanked in `.env.local`, so purchase sheets can't open. That's expected there.

## 2. Before you start

**Bring the local test backend up to date** (local only):
1. Apply the eight new migrations to the local stack, in order:
   - `20261214131809_ai_privacy_permissions`
   - `20261214131815_phase1_aggregate_measurement`
   - `20261214170000_phase1_stage_b_resolution_measurement`
   - `20261214180000_scan_dsld_guard`
   - `20261214190000_privacy_choice_receipts`
   - `20261217100000_username_availability`
   - `20261217110000_count_recoveries_when_photos_start`
   - `20261217120000_claim_one_product_score_refresh`
2. Run `./restart-functions.sh`.
3. Add `SCAN_DSLD_LOOKUP_ENABLED=true` to `local-stack.env`. Leave `AGGREGATE_MEASUREMENT_ENABLED` unset or `false`.
4. The mocked NIH search always returns no hits, so DSLD *hits* can only be checked on **D+**.
5. `harness/integration.test.mjs` reseeds the database and wipes device-account state. Don't run it mid-session.

**Builds:**
- **D:** restart Metro with `npx expo start --clear`.
- **T:** a preview or internal build per platform, pointed at the test project. Before uploading, search the build output for the Go-UPC and EAN-Search key values ([handover](freemium-release-handover.md) blocker B7).

**Devices:**
- A physical iPhone with the Health app containing some sleep, weight, blood pressure and glucose data.
- A physical Android phone.
- A second phone or a simulator for account-switching and two-device checks.
- If possible: one small screen (iPhone SE / 5.5″ Android) and one large one.

**Accounts:**

| Account | Free / Premium | What it has |
|---|---|---|
| `device.free@suppro.test` | Free | Reset its allowance before §5 |
| `device.premium@suppro.test` | Premium | — |
| A brand-new account per onboarding run | Free | Delete it afterwards |
| On D+/T: an existing account with no recorded privacy choices | Free | — |
| On D+/T: a sandbox or licence tester | Premium | — |

**Recording:** for each check, note pass or fail, platform, build and backend. Add a screenshot or screen recording for anything visual.

---

## 3. Visual refresh, navigation and accessibility

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| V1 | Open every tab (Home, Search, the centre scanner button, Rankings, Profile) and each Profile page (Stack, Adherence, Health, Profile & Privacy) | Violet accents, floating cards, backdrop and shadows consistent. No clipped text and nothing under the notch or home indicator | D | Both |
| V2 | Rankings and product pages | Metal medals (gold, silver, bronze) and benefit icon badges render crisply. Score gauge animation unchanged | D | Both |
| V3 | Buttons, status pills and selectable cards: pressed, disabled and loading states | Pressed and dimmed states visible. Disabled buttons don't respond | D | Both |
| V4 | Small screen and largest text size (iOS Dynamic Type / Android font scale) | Onboarding, privacy screens, Settings, Health and Stats stay readable and scrollable. Buttons stay reachable | D | Both |
| V5 | VoiceOver / TalkBack through onboarding, Privacy, Settings, Health period tabs and scanner pop-ups | Each control is announced with a label and role. Privacy switches read their name and description. The Health period picker is announced as tabs | D | Both |
| V6 | Android hardware back on every screen in §4–§9 | Goes back sensibly. On the onboarding privacy step it does nothing (no way to skip) | D | Android |
| V7 | Release-mode look and feel: launch time, scrolling on Home, Rankings and Health, tap response on tab bar and scanner | No stutter. Taps respond without the delays fixed in handover §10.9 | T | Both |

## 4. Onboarding and accounts

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| O1 | Fresh install → slides → Premium offer → close it → Create account (email) | Offer can be closed and continues to Create account. No purchase is required | D | Both |
| O2 | Straight after Create account | **"Your privacy, your choice"** appears before the profile step, with a short intro and four switches, **all off**. At the default text size, every switch, description, "Allow all", "Decline all", "Save preferences" and the Privacy Policy link fit on one screen without scrolling (older small iPhones and large text scroll) | D | Both |
| O3 | Continue: age → username → photo (name first, only if the account has none) → Apple Health (iOS only) → reminders → Home | Each step works. The age wheel opens blank with Continue disabled, and offers 18–120. A free username gets a green tick shortly after typing stops; a taken or invalid one gets a message and can't be continued with. A photo can be added, changed, removed or skipped. Back keeps every answer. Nothing is saved to the account until the photo screen is finished. Android has no Apple Health step. The reminder prompt doesn't overlap the Health prompt | D | Both |
| O4 | Kill the app on the privacy step, on each profile screen and mid-slides, then reopen | Resumes at the same screen with the answers given so far (a chosen photo has to be picked again), with no loop and no step skipped | D | Both |
| O5 | Sign in with Apple, and with Google (new account and existing account) | Existing accounts enter the app. New identities on the login screen go to Create account, never straight in | D+ (iOS), T (Android Google) | Both |
| O6 | Sign out, sign back in | No onboarding steps unless something required is missing. No Home bounce and no AI summary error | D | Both |
| O7 | Delete the account in Settings → Account | Returns to a fresh start. Creating a new account shows the privacy step and Apple Health again | D | Both |
| O8 | Old deep links `/onboarding?step=rating`, `step=paywall`, `step=referral-source` | Land on a sensible step | D | Both |
| O9 | **Upgrade over the current store build** with an existing account | Data, Tracker and subscription kept. No slides. The privacy step appears **once** (no choices recorded yet), then never again. Only missing profile fields are asked for | T | Both |

## 5. Privacy choices

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| P1a | New account → **Allow all** | One tap turns on all four and continues. The Privacy screen shows all four on. Allow all (filled) and Decline all (outlined) are the same size, side by side | D | Both |
| P1 | New account → **Decline all** | Confirmation: "Your optional privacy settings are turned off. You can enable them at any time in Profile → Settings → Privacy." Continue goes on to the profile step. Profile → Settings → Privacy shows all four off | D | Both |
| P2 | New account → turn on only AI-powered label scanning → Save preferences | Onboarding continues. The Privacy screen shows only that one on | D | Both |
| P3 | New account, **airplane mode**, then Save preferences | Error with "Try again" and "Continue with everything off". Continuing works offline. Back online, every switch is off. Try again saves once back online | D | Both |
| P4 | Read the four descriptions on both screens | Plain English. OpenAI is named for chat and summaries, Microsoft Azure and OpenAI for photos. Measurement says it helps improve SUPPRO and that totals stay in SUPPRO's database at Supabase. Chat and summaries say "Part of Premium" | D | Both |
| P5 | Profile → Settings | One **Privacy** row with a shield icon and no switches inline. It opens the Privacy screen with the shared header and a working back button | D | Both |
| P6 | On the Privacy screen, turn each switch on and off | Each saves at once. Leaving and returning shows the same values | D | Both |
| P7 | Privacy screen in airplane mode: flip a switch | It flips back, with a "couldn't save" message. Nothing changes on the server | D | Both |
| P8 | "Turn off all optional features" | All four off, with the "turned off" notice. The button is disabled when nothing is on. Public profile and Stack sharing are unchanged (check Profile & Privacy) | D | Both |
| P9 | Privacy Policy link (onboarding and Privacy screen) | Opens the policy | D | Both |
| P10 | **Another device:** sign in on phone B with an account that saved or declined on phone A | No privacy step on B. Phone B's Privacy screen shows the same choices as A | D | Both |
| P11 | **Reinstall:** delete the app, reinstall, sign in to the same account | No privacy step. Choices unchanged. Nothing is on unless it was on before | D | Both |
| P12 | **Account switching:** account X has chat on, account Y has everything off. Sign out of X, sign in as Y | Y's Privacy screen shows everything off. AI Chat for Y shows the "turned off" prompt. Switch back: X still has chat on | D | Both |
| P13 | Existing account with **no** choices (O9 or a seeded account), launched twice | The step appears once. After choosing, never again, on this or any device | D / T | Both |
| P14 | Withdrawal: allow AI Chat, send a message, turn it off in Privacy, send again | The second send shows "AI Chat is currently turned off. You can enable it in your Privacy settings." with "Open Privacy Settings" / "Not now". Nothing reaches OpenAI (check `logs/requests.jsonl` on D) | D | Both |
| P15 | "Open Privacy Settings" from that prompt, turn chat on, go back, send | The message is sent. No second prompt | D | Both |
| P16 | "Not now" | Closes. No repeat prompt until the member uses the feature again | D | Both |
| P17 | Home summary with summaries off (Premium account) | Home shows the summary made on the phone, with no prompt and no error. Turn summaries on and Home updates with the AI summary | D | Both |
| P18 | Apple Health and phone permissions | Not affected by any privacy choice. Declining all keeps Health connected and camera and notification permissions as they were | D | iOS (Health), both |
| P19 | Free account with AI Chat allowed | AI Chat still requires Premium (the paywall shows first). Allowing never unlocks a paid feature | D | Both |

## 6. Label photos: privacy check before the camera

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| L1 | Photo choice **off**. Scan an unknown barcode → **Take pictures** | Prompt: "AI-powered label scanning is turned off … You can enable it in your Privacy settings." with "Open Privacy Settings" / "Not now". **The camera does not open** and the phone's camera permission is not requested. The remaining-scan count is unchanged | D | Both |
| L2 | Photo choice off. Product page → **Improve with photos** (and "Take label photos" from the no-ingredients pop-up) | Same prompt. No camera. No allowance used | D | Both |
| L3 | From L1, tap "Open Privacy Settings", turn photos on, come back, tap Take pictures again | The same not-found message is still there. The camera opens with no further prompt and no second scan | D | Both |
| L4 | Photo choice **on** | Take pictures and Improve with photos open the camera straight away, after a brief check, with no prompt | D | Both |
| L5 | Photo choice on, camera open. Turn it off on another device, then capture both photos | A prompt appears before sending. Nothing is sent or charged | D | Both |
| L6 | Airplane mode, then Take pictures | "Couldn't check your privacy settings". No camera | D | Both |
| L7 | Free account with the monthly addition limit reached | The limit explanation still comes first (unchanged) and the camera doesn't open | D | Both |
| L8 | The ordinary **barcode** camera, with the photo choice off | Opens and scans normally. No privacy prompt | D | Both |

## 7. Freemium, allowances and RevenueCat

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| F1 | Free: scan known products until the allowance runs out (3 a month) | The count goes 3 → 2 → 1 → 0. The 4th scan opens the paywall (or the in-app fallback on D) **without** a lookup | D | Both |
| F2 | Unknown barcode → Take pictures → product added | Doesn't use a standard scan. Uses one photo recovery (10 a month, never shown until the limit is reached), counted when the photos are processed. Leaving without photos uses none | D | Both |
| F3 | A failed scan: provider outage via `/__harness/scenario`, or airplane mode mid-scan, then retry | Not charged. The retry isn't charged twice | D | Both |
| F4 | Typed (manual) barcode | Metered the same way as a camera scan | D | Both |
| F5 | Two devices on one account racing for the last scan | Exactly one succeeds. The other opens the paywall | D | Both |
| F6 | Premium account | Unlimited scans and recoveries. No counts shown | D | Both |
| F7 | Free product page: dose rows and the "Dose check · Premium" pill. Tracker evidence badges | Pill opens the paywall, and closing it returns to the page. Badges show GOOD / POOR EVIDENCE | D | Both |
| F8 | Health and Adherence on Free | Behind the Premium check. Profile, Stack and Privacy stay free | D | Both |
| F9 | Stack views on Free (1 a month) | Opening another member's Stack uses the view. Refreshing within it doesn't. After closing: "No free Stack views left" | D | Both |
| F10 | Settings → Premium section: Free, active, trial and loading states, and offline launch | Correct state. An offline warning clears with "Try again" once back online | D | Both |
| F11 | RevenueCat outage or timeout (`/__harness/scenario`) | Tier checks use the cached answer or show a retry message. Never "free" by mistake | D | Both |
| F12 | Purchase from Settings, the scanner, Rankings, product evidence and the Stack-view limit | The sheet appears once. Cancel returns to the same screen. A purchase unlocks without a restart | D+ (iOS sandbox), T (Android) | Both |
| F13 | Restore on a fresh install. Trial then expiry (sandbox). Refund or revocation | Access follows the store within about 5 minutes. Free usage resumes where it was | T | Both |
| F14 | Purchase on the onboarding offer, then log in to an existing account | Follows RevenueCat's transfer rules | T | Both |
| F15 | Airplane mode during purchase | No double charge and no stuck spinner | T | Both |

## 8. Scanner (Stage A/B, NIH safeguards, deadline)

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| S1 | Catalogue product | Result in well under a second, the same product as before. One request per scan in the function logs (`resolve`) | D | Both |
| S2 | Unknown barcode (no NIH hits, providers not found) | The "not found" pop-up with Take pictures. Not charged | D | Both |
| S3 | Provider-only product (Go-UPC, EAN-Search, Healthcare API fixture) | Product shown with its ingredients and charged once. Add to Stack keeps the name, ingredients and doses. Provider doses stay unverified (scoring restrictions unchanged) | D | Both |
| S4 | **DSLD product** (a real US supplement UPC) | NIH label matched, correct strength and formulation, charged once. Doses verified | D+ | Both |
| S4a | Add to Stack from an NIH-label or photo-added product, then from a retailer or imported one. Edit an existing entry | Dose starts with the label's serving size ("2 capsules"), editable, with "Based on the label’s serving size. Adjust if needed." Blank for retailer and imported products. A typed dose and existing entries are never changed | D | Both |
| S5 | Same DSLD product scanned again | Served from the catalogue/cache. No new NIH requests (function logs) | D+ | Both |
| S6 | Slow providers: set `SCAN_RESOLVE_DEADLINE_MS=5000` locally and make the providers slow | "Checking product databases took too long. Please try again." Not charged, then or later. Retry works | D | Both |
| S7 | Per-account budgets: set `SCAN_DSLD_ACCOUNT_HOURLY_LIMIT=1` locally, scan 3 unknown barcodes | Lookups continue with the providers. Never shown as an error. The member sees the normal result or "not found" | D | Both |
| S8 | Paid-provider budget: scan more than 30 unknown barcodes in 10 minutes (script or a barcode sheet) | "You've looked up a lot of new products in a short time. Please wait a few minutes and try again." Catalogue products still scan instantly | D | Both |
| S9 | Retry after success, and airplane mode mid-scan | The same result. Never a second charge | D | Both |
| S10 | Older app against the new backend: the store build, on the test project | The old flow (begin, lookup, complete) still works | T | Both |
| S11 | Scan speed in release mode: catalogue, provider and unknown products | Catalogue under 1 s. Uncached about 2–3 s on good signal. Never over 25 s | T | Both |

## 9. AI, Health and Stats

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| A1 | AI Chat (Premium, allowed): ask a question, follow up | Answers. Suggested prompts make way while typing. The keyboard doesn't cover the input | D (mock), D+ (real) | Both |
| A2 | AI Chat offline, and when rate-limited | A friendly message. No raw error codes | D | Both |
| A3 | What AI receives | In `logs/requests.jsonl` (D), chat and summary requests hold no Health records or trends | D | Both |
| A4 | Label photos end to end: good photo, blurry photo (retake message), quota limit | The product is read and added. Retake guidance shows. Limits are explained | D (mock), D+ (real) | Both |
| H1 | Health: add a metric from the header and from the empty state | The picker opens (behind the Premium check). Adding, logging, editing and removing a value all work. "+" adds another entry with its own time. The slider changes today's latest entry. Tapping a row edits its value and note. A day's scores count as one average in the chart | D | Both |
| H2 | Metric detail screen: chart and period tabs | Scores open on D: today's readings by time, with average, highest and lowest. Tap and drag show a reading's score, time and note. Arrows change the day. Tapping a day in W, M, 6M or Y opens it. The page still scrolls from the chart. The back button returns to Health | D | Both |
| H2a | Sleep: with sleep recorded, "+" → Add a nap, then Edit sleep. With Apple Health connected, tap its sleep row too | A nap adds to the day's total. Overlapping time counts once. An edit replaces the main sleep and keeps naps. Deleting a correction brings Apple Health's figure back. Nothing changes in the Health app | D | iPhone |
| H3 | Apple Health: connect, deny, "Not now", partial permissions, empty dataset | Each reaches Home. The offer never reappears for that account. Data shows when granted | D | iOS |
| H4 | Stats / Adherence: rings, period picker, Today card | New colours and tones. Correct numbers after logging doses | D | Both |
| H5 | Reminders: allow, deny, change time in Settings | The notification arrives on time and doesn't duplicate | D | Both |

## 10. Community and sharing (regression)

| # | Check | Expected | Where | Platform |
|---|---|---|---|---|
| C1 | Private profile → turn on Public Stack | An explanation appears. Cancelling changes nothing | D | Both |
| C2 | Public profile, publish and share the Stack, open the `suppro://people/...` link from Messages or WhatsApp | Opens the profile, signed in or after signing in. Making the Stack private stops the link | D (scheme), T (from other apps) | Both |
| C3 | Declining all privacy choices | Public profile and Stack sharing unchanged | D | Both |
| C4 | Profile photo: add, change, deny camera, upload failure | Never blocks. A failure says "Photo not added" | D | Both |

## 11. Release-only and store checks (T)

- **Upgrade:** over the store build on both platforms (O9, S10).
- **Logs:** release logs contain no RevenueCat debug output, raw backend responses or development diagnostics.
- **Speed:** V7 and S11.
- **Purchases:** F12–F15.
- **Google sign-in on Android:** works with the Play App Signing certificate (O5).
- **Store disclosures:**
  - App Store privacy answers and Play Data safety match [privacy review](privacy-release-review.md) §2–3.
  - The camera, Health and notification permission texts in the release build are right.
- **Leftover keys:** the build output contains no Go-UPC or EAN-Search key values (B7).

## 12. Exit criteria

Before release:
- every **D** and **T** row passes on both platforms (iOS-only and Android-only rows on their platform);
- the **D+** rows (S4, S5, F12 on iOS, A1 and A4 with real services) have passed once;
- there are no crashes or unhandled errors in the logs.

Record failures with the row number, platform, build, backend and steps. Fix them locally, rerun `node --test scripts/lib/*.test.mjs` and `npm run test:db`, then repeat the affected rows.
