# SUPPRO Stage A and Stage B measurement

**Release state — disabled.** The Edge Functions require `AGGREGATE_MEASUREMENT_ENABLED=true` explicitly. Keep it unset or false pending the final assessment. Members also need to turn on **Settings → Privacy → Service measurement**. This off-by-default choice covers scanner, photo, provider and AI cost contributions across the account. AI sharing permissions are separate.

Stage A measures each lookup stage separately. Stage B adds one authoritative, server-side barcode resolution (`scan-barcode` action `resolve`), which makes end-to-end identification, genuine misses, product data quality and photo recovery measurable. Stage B changes no consent default, threshold, retention period or reporting access.

## Reading the report

The [synthetic example](measurement-sample.txt) illustrates the available results. Each rate has its own denominator and is reported independently. Results describe participating requests whose background writes completed. A blank metric can mean insufficient volume, suppression or lack of observations. It never means zero.

### Stage A items

| Report item | Observation and denominator |
|---|---|
| Admitted barcode starts | A fresh `begin` reaching the server catalogue check, including a failed check. Excludes rejected admissions, replays recognised by the server, existing recoveries, image requests, releases and completions. Stage B `resolve` requests also add one start each. |
| Catalogue match | Master catalogue matches among checks that returned a definitive result. |
| Catalogue ingredients | Matches with a positive recorded ingredient count among catalogue matches. |
| External fallback hit | Product candidates among definitive product-purpose provider cascades. Excludes image and recovery rechecks. A miss requires a responding provider and no unresolved failure or malformed response. |
| External ingredient text | Hits with non-empty label text among external product hits. |
| Provider hits | Product hits divided by hits plus definitive misses for that provider. The cascade stops at the first hit. Later providers see a selected subset. |
| Availability | Definitive answers divided by all observed attempts at that stage or provider. Evaluated independently of match rates. |
| Latency and HTTP requests | Per-provider duration bands and observed requests, including image checks, recovery checks and transport retries. Skipped adapters are excluded. These cost counters are kept even for a recognised duplicate request, because the work was genuinely done. |
| Photo extraction | Attempts returning active ingredient rows among processing attempts after admission, including processing failures. Excludes replayed responses and permission refusals. Includes improvements to known products. |
| API usage and cost | Calls, usage and estimated priced subtotals by provider and feature. Includes eligible member work and separately authorised operator catalogue jobs. Unknown billing stays unknown. |

### Stage B items (report schema 4)

One **resolution** is one fresh `resolve` request from the current app: the server admits the scan, checks SUPPRO's catalogue, then NIH DSLD (when enabled, retail codes), then the external providers (retail codes), stopping at the first source with a product. Its outcome is:

- **identified** — a source returned a product candidate;
- **not found** — every applicable step completed and answered "not found" (a genuine end-to-end miss);
- **unavailable** — the catalogue failed, or nothing was found while DSLD or any provider failed, timed out or answered with malformed data.

| Report item | Numerator | Denominator | Excluded |
|---|---|---|---|
| Barcode resolutions (volume band) | — | all resolutions | — |
| Overall identification | identified | identified + not found | unavailable; refused requests (paywall, rate limits, closed or conflicting operations, Premium-check outages) never reach resolution |
| Resolutions completed without an unresolved failure | identified + not found | all resolutions | — |
| Catalogue / NIH DSLD / External provider share | identified from that source | identified | not found, unavailable |
| Verified-record share | identified from a SUPPRO-curated, NIH (`dsld_verified`) or member-photo (`photo_verified`) record | those + unverified provider listings | identity basis unknown |
| Any ingredient data | matched actives + label text without matched actives | those + no ingredient data | quality unknown |
| Matched active ingredients | products with at least one active matched to SUPPRO's catalogue | those + products with label text only | no ingredient data, unknown |
| Quality could be read | products with a known quality class | all identified | — |
| At least one usable dose | products where SUPPRO's dose normalisation accepts at least one matched active for scoring | products with matched actives and a known dose class | products without matched actives |
| Every dose usable | products where all matched actives have usable doses | products with matched actives and a known dose class | products without matched actives |
| Ready for a dose-adjusted benefit score | products with at least one benefit row and a ranking-eligible verification status | products with a known score class | unknown |
| End-to-end lookup latency (p50, p95) | — | resolutions, by band, overall and by source/outcome | — |
| Photo: OCR read label text | attempts where OCR returned text | attempts where OCR answered (text or none) | OCR unavailable |
| Photo: OCR answered | attempts where OCR answered | all photo attempts | — |
| Photo: saved a catalogue product | attempts that saved a catalogue product | all photo attempts after admission | — |
| Photo: recovered with matched actives | saved attempts whose saved product has matched actives | all photo attempts after admission | saved attempts whose quality could not be read |
| Photo: matched actives / usable dose / score ready | as for resolutions, for the saved product | saved attempts with a known class | — |

Photo items are grouped by the catalogue context *before* the attempt: **not in catalogue** (no equivalent barcode with ingredients), **already in catalogue** (an improvement), or **unknown** (no barcode, or the read failed). The recovery rate for missing products is the "not in catalogue" group.

**Definitions that matter.**

- *Usable dose* uses SUPPRO's actual dose normalisation (`features/supplements/doseNormalization.js`): a supported unit, a verified (or legacy) dose, a supported amount basis and a parseable serving size. A number alone is not enough. Explicitly unverified retailer or OCR doses are reported as unverified and keep their scoring restriction.
- *Score readiness* uses the product ranking worker's own scoring (`supabase/functions/_shared/product-ranking-worker.js`, which imports the app's `recommendedDoseScoring.js` and `productBenefitScoring.js`). There is no second implementation; `scripts/lib/productQuality.test.mjs` checks the two agree.
- *Identified* means a product candidate was found. It is not independently verified correctness: a provider listing can be the wrong product. The [UK barcode benchmark](../benchmarks/uk-barcodes/README.md) measures correctness.
- Quality is read from the saved catalogue record after the response. When it cannot be read (no saved record, a timeout, a database failure), it is reported as unknown, never guessed.

### Counting rules and uncertainty

- Each fresh resolution is counted once, at the end of the `resolve` request. `begin`, `lookup`, `complete`, `recover` and `release` never add a Stage B outcome, and photo recovery never converts a miss into an identification: it is a separate funnel.
- A retry the server recognises (the operation already succeeded) is replayed from the stored result without provider calls, charges or measurement. A concurrent duplicate of a free scan is recognised when it is charged (`already_succeeded`): only its cost counters are kept.
- **Known over-counting.** Premium operations are not recorded (`not_recorded`), so a Premium retry with the same operation id is resolved and counted again. Two concurrent duplicate requests that both end in a miss cannot be told apart (the recovery grant is idempotent), so both are counted. There is no deduplication ledger, by design.
- **Known under-counting.** A contribution is lost when its background write times out, the worker shuts down first, or the member's preference read fails (fails closed).
- **Older app versions** keep the `begin`/`lookup`/`complete` flow and contribute Stage A counters only, never Stage B outcomes. Until most active installs run the Stage B build, Stage B describes a self-selected subset of scans.
- **Catalogue rows without ingredients** end the lookup, as in the app; the product is identified (catalogue), its ingredient class is "none", and the member is offered photos. Non-retail codes (Code 128/39/93) check the catalogue only, so their misses are genuine within that scope.
- **Photo context race.** The catalogue context is read alongside OCR. If that read is delayed past the save (seconds later), a missing product can be classified as "already in catalogue". The read is bounded at 2.5 seconds, so this is rare.
- Never add stages together or divide fallback hits by starts. There is no measurement of camera failures, country, unique people or product popularity. Keep missing-barcode rankings disabled.

### Usefulness at small scale

Measurement is off by default and members opt in, so only a fraction of scans contribute. The table assumes about 12 barcode resolutions per monthly active member per quarter (an assumption: free members have 3 successful scans a month and misses are free; Premium is unlimited), 70% identification, 5% unavailable, 10% DSLD share, 30% of misses attempting photos. Volumes are per quarter.

| Rate | Resolutions needed per quarter |
|---|---|
| Volume band only | 20 |
| Overall identification | ~106 |
| End-to-end p50 | 100 |
| Catalogue share | ~151 |
| Score readiness | ~168 |
| Matched active ingredients | ~177 |
| Every dose usable | ~236 |
| NIH DSLD share | ~301 |
| Availability, end-to-end p95 | 400 |
| Photo recovery (not in catalogue) | ~1,170 |

| Monthly active members | 10% participate | 25% participate |
|---|---|---|
| 10 (≈12 / ≈30 resolutions) | nothing | volume band only |
| 50 (≈60 / ≈150) | volume band only | identification and p50 |
| 100 (≈120 / ≈300) | identification and p50 | most product-quality rates; no availability, p95, DSLD share or photo rates |
| 500 (≈600 / ≈1,500) | all resolution rates, including availability and p95; no photo rates | all, including photo recovery |

Below roughly 100 MAU, Stage B produces almost nothing publishable in a quarter. That is the intended effect of the privacy thresholds. Use the UK benchmark for data quality and correctness until then. Lowering thresholds or changing the consent default needs explicit approval and a new privacy review.

## Collection and reporting boundaries

- The scanner sends only functional requests. Stage B *replaces* several of them (begin, the app's catalogue read, its DSLD requests to NIH, lookup and complete) with one `resolve` request. No client analytics, device-region lookup, upload queue, extra measurement request or measurement quota is used. Saving the preference writes an account ID and boolean to an operational table with own-account row security and deletion cascade.
- The Edge writer reads the member's current preference once per request (Stage B) or once per contribution (Stage A). Missing choices, failed reads and missing identities fail closed. Measurement-only reads (the product-quality reads and the photo catalogue context) run only for participating members, after or beside the functional work, bounded at 2.5 s (preference, context) and 6 s (quality). Operator-only research and trusted image jobs without a member require the global flag. A change applies to subsequent preference checks. Individual contributions cannot be retrieved or reversed.
- Counter additions run outside the functional response path with a bounded background request and no application retry. Only predefined dimensions and increments reach Supabase: the database rejects any other metric, cohort or bucket, any extra field (barcodes, product ids, account ids, timestamps) and any amount other than 1 for outcome rows. No stats go to external providers or to OpenAI.
- Private rows contain a UTC quarter start, metric, fixed group, bucket and integer amount. The service role has restricted write RPCs and a sealed report RPC. Only a trusted database operator should have access to pending counters. Protect service keys and give report readers the sealed output alone. Keep operational logs, live database changes, catalogue data, quota records and provider invoices out of reporting access.
- Daily Cron at 03:17 scheduler time seals only completed UTC calendar quarters. The seal serialises with writers, drops suppressed and released accumulators, and keeps four closed quarters. A repeated seal cannot revise an existing result. Monitor Cron because a missed job delays deletion.
- Volume starts at 20 observations in bands of 20–49, 50–99, 100–249, 250–499, 500–999 and 1000+. Each binary rate independently needs 100 observations and 20 on each side. The output provides a sample band and percentage to one decimal place. Latency reports p50 from 100 observations and p95 from 400. Above 120 seconds is an overflow band. HTTP volume requires 100 requests and rounds down in twenties. Stage B uses the same thresholds.
- API reporting requires 100 requests. A mixed known/unknown cost split needs 20 of each. Per-currency estimates require 20 priced requests. Token counts round down in thousands, units and requests in twenties and costs in whole currency units. Populate `phase1_internal.prices` with the dated provider/model rates, unit type and currency. Barcode estimates use [cost assumptions](../scripts/measurement/cost-assumptions.json). Reconcile actual spending with invoices.
- Thresholds count contributions. They cannot establish distinct contributors or legal anonymity. At low participation a full quarter may yield only a volume band or no report. Operational records (scan operations, allowances, retry protection) can temporarily associate a barcode with an account; Stage B adds no new linkage, and privileged access to them can still reveal products and timings.

## Stage B architecture

**Before (Stage A).** The app orchestrated the scan: `begin` (admission + catalogue check) → its own catalogue read → DSLD cache reads and NIH requests from the phone (sequential, no timeout) → `lookup` (providers) → a DSLD save through `persist-go-upc-product`, which fetched NIH's label again → `complete`. The server could not see DSLD results or the app's final ingredient decision, so it could only measure stages.

**After (Stage B).** One `resolve` request. The server admits the scan and resolves it (`_shared/barcode-resolution.js`) in the same order and with the same eligibility, using modules shared with the app so the product shown and the charge decision are identical:

- `features/scanner/masterScanProduct.js` — catalogue row selection and the scan product;
- `features/scanner/dsldScanProduct.js` and `_shared/dsld-scan-match.js` — the DSLD match (same ranking; on the server at most 3 NIH requests at a time, each with a 4 s timeout, behind the NIH safeguards below);
- `features/scanner/scanIngredients.js` — whether the result shows usable ingredients (the free-scan charge rule);
- `_shared/product-quality.js` — measurement-only quality, from the ranking worker's scoring.

A DSLD match is saved from the label the server already fetched (no second NIH request) and the Go-UPC image lookup is unchanged. A provider product is saved from the server's own copy, as before. Business rules are unchanged: a free scan is charged only for a result with usable ingredients (provider results: non-empty label text, as before), a confirmed miss or a provider product without label text becomes a free photo recovery, outages are retryable and never charged, and an exhausted allowance returns the paywall code before any lookup.

**Bugs fixed on the way.** `begin` charged a free scan when any equivalent barcode row had ingredients, while the app displayed the first row in candidate order, which could show "no ingredients" for a charged scan; `resolve` charges using the displayed row. App-side DSLD failures silently fell through to "not found"; they are now measured as unavailable (the user still sees the same screen). NIH requests from the phone had no timeout.

### Performance (mocked, identical workloads)

`npm run benchmark:stage-b` runs the real scanner store against the real handler with timed mocks (model: phone round trip 120 ms, Edge auth 20 ms, query 12 ms, NIH 320 ms from the phone / 260 ms from the server, provider HTTP 350 ms, internal persist 90 ms). Median / p95 from tap to a usable screen, 25 runs, measurement disabled:

| Workload | Stage A median / p95 | Stage B median / p95 | Phone requests to SUPPRO (A → B) | Phone → NIH (A → B) | DB before result (A → B) | Server → NIH (A → B) | Provider HTTP |
|---|---|---|---|---|---|---|---|
| Catalogue hit | 460 / 509 ms | 330 / 365 ms | 2 → 1 | 0 → 0 | 6 → 5 | 0 → 0 | 0 → 0 |
| DSLD hit | 4,759 / 4,899 | 1,327 / 1,508 | 6 → 1 | 8 → 0 | 15 → 7 | 1 → 8 | 1 → 1 |
| DSLD cache hit | 2,191 / 2,281 | 807 / 870 | 8 → 1 | 0 → 0 | 17 → 9 | 1 → 1 | 1 → 1 |
| Provider hit | 4,147 / 4,320 | 1,497 / 1,619 | 4 → 1 | 7 → 0 | 11 → 7 | 0 → 7 | 2 → 2 |
| Complete miss | 4,737 / 5,027 | 2,112 / 2,240 | 4 → 1 | 7 → 0 | 11 → 6 | 0 → 7 | 4 → 4 |
| Provider outage | 4,713 / 4,956 | 2,102 / 2,258 | 4 → 1 | 7 → 0 | 9 → 5 | 0 → 7 | 4 → 4 |
| Retry after success | 282 / 310 | 284 / 316 | 1 → 1 | 0 → 0 | 4 → 4 | 0 → 0 | 0 → 0 |
| Miss + photo recovery | 9,258 / 10,410 | 7,000 / 7,814 | 5 → 2 | 7 → 0 | 11 → 6 | 0 → 7 | 4 → 4 |

The DSLD figures assume `SCAN_DSLD_LOOKUP_ENABLED=true` and `EXPO_PUBLIC_ENABLE_DSLD_LOOKUP=true`. Most of the gain comes from fewer phone round trips and from running the NIH searches in parallel; the request counts are exact for the code, the times are a model. Provider HTTP requests (the paid ones) are unchanged in every workload. NIH requests fall by one per uncached DSLD match (no label re-fetch) and are sent by the server instead of the phone. With measurement enabled and the member opted in, Stage B adds at most five database operations after the response (one preference read, three product-quality reads, one counter write) and none before it; Stage A adds two per request.

## NIH safeguards and scan deadline (14 December 2026)

Stage B moves every NIH (DSLD) request from members' phones to `scan-barcode`. NIH limits each IP address to **1,000 requests per hour**, and Supabase Edge Functions share outgoing IP addresses, so one busy hour (or one abusive account) could have NIH throttle every member's lookups. These safeguards ship with Stage B. They change no business rule: provider order, ingredient checks, charging, allowances, Premium and measurement all behave as before.

**What a scan now does**

| Safeguard | Behaviour | Setting (secret on `scan-barcode`) |
|---|---|---|
| Fewer searches | Quoted searches were dropped: NIH returns identical hits in identical order for a code and its quoted form (checked live on 9 labels). Searches per uncached barcode: UPC-A 7 → 4, EAN-13 4 → 2, EAN-8 2 → 1. Every remaining candidate label is still fetched and ranked, so reformulations and different strengths are matched exactly as before; nothing stops early on a first plausible label. | — |
| At most 3 at a time | NIH requests run 3 at a time. After the first failure no new request starts and the others are cancelled. | — |
| Shared NIH budget | Postgres keeps one guard row for NIH (`external_api_guards`, locked per reservation, so every Edge instance shares it). 700 requests an hour by default, admitted in 10-minute buckets of 116, so no rolling hour can exceed 812 (< 1,000). Each lookup reserves its requests before sending them. | `SCAN_DSLD_GLOBAL_HOURLY_LIMIT` (default 700, capped at 1,000) |
| Per-account NIH budget | 30 uncached NIH lookups per account per hour (240 a day), counted once per barcode lookup, not per request. Cached DSLD labels and catalogue hits don't count. | `SCAN_DSLD_ACCOUNT_HOURLY_LIMIT` (default 30) |
| Circuit breaker | A 429 or 403 from NIH opens the circuit for NIH's `Retry-After` (seconds or HTTP date, clamped to 30 s–1 h; 10 minutes when absent). Three failed lookups in a row (timeouts, 5xx, network) open it for 2 minutes. While open, no NIH request is sent from any instance; each instance also remembers the open time so it doesn't ask the database again. A later success resets the failure count. | — |
| Same barcode at once | Identical NIH lookups in flight in one instance share one set of requests. Nothing is kept after they finish: there is **no negative barcode cache** and no missing-barcode tracking. | — |
| Paid-provider budget | Provider lookups (Go-UPC, EAN-Search, Healthcare API, and the DSLD product image) are limited to 30 per 10 minutes and 200 a day per account (quota `scan-provider-lookup`), across `resolve`, `lookup` and `recover`. Catalogue and DSLD hits don't use it. | — |
| Resolution deadline | `resolve` answers within 25 s. On expiry, outstanding NIH and provider requests are cancelled and the member gets 503 `scan_timeout` ("Checking product databases took too long. Please try again."). The charge happens only after a result is found, inside the deadline, so a timed-out scan can never be charged later by background work; retrying it is safe. The app waits up to 40 s for the server. | `SCAN_RESOLVE_DEADLINE_MS` (default 25000, 5000–45000) |

**Never a genuine miss.** When NIH is skipped (circuit open, either budget used up, guard unavailable), throttled, failing or cut off by the deadline, the resolution is measured as **unavailable**, never as a genuine miss. The member's screen is unchanged from before: if the paid providers also find nothing, they still see "not found" with the free photo recovery.

**Anti-abuse review.** The legacy flow cost two requests per scan (`begin` + `lookup`), so the existing `scan-barcode` request limit (40 a minute, 600 a day) allowed about 20 uncached lookups a minute. `resolve` is one request, which would have doubled that. The new per-account NIH and paid-provider budgets bring uncached lookups back below the old level without touching catalogue hits, retries or the free/Premium allowances. A member scanning their whole cupboard (15 new products, one every 40 s) is never limited (see below). Refusals are 429 with the server's message and `Retry-After`; nothing is charged.

**Request counts.** Per-scan (25 runs, `npm run benchmark:stage-b`, measurement off; the earlier Stage B figures are in the table above):

| Workload | Stage B before safeguards: median ms / server→NIH | After: median ms / server→NIH | Paid provider HTTP |
|---|---|---|---|
| Catalogue hit | 330 / 0 | 303 / 0 | 0 → 0 |
| DSLD hit (EAN-13) | 1,327 / 8 | 1,589 / 5 | 1 → 1 |
| Provider hit | 1,497 / 7 | 1,820 / 4 | 2 → 2 |
| Complete miss | 2,112 / 7 | 2,492 / 4 | 4 → 4 |

Uncached lookups are about 260–380 ms slower in the model: four searches at 3 at a time take two NIH round trips instead of one, and the guard adds 3–4 short database calls before the result. They remain 1.2–2.1 s faster than Stage A. The app's Stage A NIH path uses the same query list, so older-flow devices also send fewer requests (UPC-A: 7–8 → 4–5).

Bursts (`npm run benchmark:nih-safeguards`, mocked NIH, providers and database):

| Scenario | NIH requests off → on | Paid provider HTTP off → on | Outcome with safeguards |
|---|---|---|---|
| One account, 60 unknown barcodes in 10 minutes | 120 → 60 | 240 → 120 | First 30 answered as before; the rest get 429 with no charge |
| Member adding 15 new products, one every 40 s | 30 → 30 | 60 → 60 | Unaffected |
| NIH throttling (429), 20 scans | 40 → 2 | unchanged | Circuit opens on the first 429; all measured unavailable |
| NIH hanging, 10 scans | 20 → 6 | unchanged | Circuit opens after 3 failures; median 5.5 s → 1.4 s |
| 5 members, same uncached DSLD product at once | 25 → 5 | unchanged | One shared lookup; each member charged once (5 charges) |
| All providers slow, 1 scan | 2 → 2 | 4 → 2 | Answered at 25.3 s (`scan_timeout`) instead of 49.8 s; never charged |

**Known limitations.** The per-instance sharing of identical lookups doesn't span instances (the shared budget and circuit do). The budgets count requests SUPPRO sends; anything else sharing the same outgoing IP isn't visible, which is why the default leaves about 20% headroom. If NIH is unavailable and a paid provider finds the product, that provider record is saved and can be shown for the barcode instead of a later DSLD match (existing behaviour).

**NIH's downloadable database (recommendation, not implemented).** NIH publishes the full DSLD as a downloadable JSON dataset. Importing it into `dsld_products_cache` on a scheduled refresh (for example weekly, with UPCs indexed) would answer most DSLD barcodes from SUPPRO's own database, remove almost all per-scan NIH requests and the shared-IP risk, and make DSLD hits as fast as catalogue hits. Keep the live API, behind these safeguards, as the fallback for labels newer than the last import. Before building it: confirm the download's licence and attribution terms and its exact URL and format, size the table, decide how reformulated labels supersede old ones, and run it as a separate phase with its own review.

## Verification and release

Run the following locally with the synthetic input. The live CLI without `--input` requires an authorised environment and returns the same fixed snapshots on every query.

```sh
npm run report:measurement -- --input docs/measurement-sample.json --costs scripts/measurement/sample-costs.json
npm run benchmark:uk -- validate
npm run benchmark:stage-b
npm run benchmark:nih-safeguards
npm run test:measurement
npm run test:functions
node --test scripts/lib/*.test.mjs
npm run test:db -- --measurement-volume
npm run test:db:production-defaults
npm run check:migrations
npm run lint
deno check --no-lock supabase/functions/*/index.ts
node scripts/measurement/benchmark.mjs /path/to/baseline
```

`benchmark.mjs` takes a baseline directory containing the previous `supabase/functions/_shared` sources (for example `git archive HEAD supabase/functions/_shared | tar -x -C /tmp/baseline`). It runs identical synthetic lookups with mocked networking, checks the responses match, then times 2,000 calls per path. This excludes hosted database and provider latency.

### Deployment order

**Stage A and Stage B ship together**, with the NIH safeguards. Measurement stays off (`AGGREGATE_MEASUREMENT_ENABLED=false`) throughout.

1. AI permission enforcement can ship independently with `20261214131809_ai_privacy_permissions.sql`, the guarded AI and photo functions and the catalogue enrichment restrictions. Keep all of those guards in any rollback. Neither measurement stage depends on it, and it does not depend on them.
2. Apply, in order: `20261214131815_phase1_aggregate_measurement.sql` (Stage A), `20261214170000_phase1_stage_b_resolution_measurement.sql` (Stage B: replaces the counter whitelist, the seal and the report function; no table changes), `20261214180000_scan_dsld_guard.sql` (NIH guard) and `20261214190000_privacy_choice_receipts.sql` (consent receipt for the measurement choice; see the [privacy review](privacy-release-review.md)). Verify the preference policies, Cron job and a single-quarter sample in a non-production environment. **The guard migration must be applied before `scan-barcode` or `persist-go-upc-product` is deployed**: without it every NIH lookup is skipped (fail closed, measured unavailable) and members fall back to the paid providers.
3. Set the `scan-barcode` secrets: `SCAN_DSLD_LOOKUP_ENABLED=true` (every current build has `EXPO_PUBLIC_ENABLE_DSLD_LOOKUP=true`); optionally `SCAN_DSLD_GLOBAL_HOURLY_LIMIT`, `SCAN_DSLD_ACCOUNT_HOURLY_LIMIT` and `SCAN_RESOLVE_DEADLINE_MS` (defaults 700, 30 and 25000). Deploy `scan-barcode` with its shared modules (it also bundles `features/scanner/{masterScanProduct,dsldScanProduct,scanIngredients,ingredientMatching}.js` and `features/supplements/doseNormalization.js`), then `persist-go-upc-product` (its NIH re-check now goes through the same guard). Hold `scan-supplement-photos` and `ai-supplement` until the app build with the Privacy screen is live, so members can turn the AI features on. There is no scanner analytics endpoint to deploy.
4. Release the app build with the `resolve` client only after step 3. The build falls back to the Stage A flow automatically against a server without `resolve` (it treats the server's 400 "unknown action" as unsupported), so release order mistakes degrade to Stage A rather than failing.
5. Complete the [privacy release review](privacy-release-review.md). Keep the global measurement flag off until approval. To stop collection, disable the flag on all emitting functions and keep the expiry job running.

**Compatibility.** Older apps keep `begin`/`lookup`/`complete`/`recover`/`release`, unchanged on the server, and keep sending NIH requests from the phone. `resolve` enforces the same authentication, rate limits, Premium check, allowance and operation binding; it cannot bypass AI permissions (it calls no AI). Legacy partial outcomes are never counted as Stage B resolutions.

**Rollback.** The NIH guard can stay installed under any `scan-barcode` version (older versions don't call it); to remove it, follow the note at the top of `20261214180000_scan_dsld_guard.sql` after redeploying. Redeploy the previous `scan-barcode`; Stage B apps then fall back to the Stage A flow on their next scan. To roll the database back, re-run the three function definitions from `20261214131815_phase1_aggregate_measurement.sql` (create or replace) with its revoke/grant lines; Stage B counters are then rejected on write and dropped at the next seal. Sealed quarterly reports already published keep schema 4 contents. The report CLI reads schemas 3 and 4.
