# UK supplement barcode benchmark

The benchmark has **0 verified products of 400 planned**. The labelled product set measures correct UK supplement identification. Stage A measures server catalogue and fallback outcomes separately.

| Cohort | Target | Held-out target |
|---|---:|---:|
| Supermarket and retailer own-brand | 80 | 20 |
| Pharmacy and mainstream | 70 | 18 |
| Sports nutrition | 70 | 17 |
| Specialist | 40 | 10 |
| Online-only or direct-to-consumer | 40 | 10 |
| Independently verified lookup failures | 100 | 25 |
| Total | 400 | 100 |

## Add verified products progressively

1. Build batches across the five retail categories. Include multiple retailers, brands, pack sizes, strengths and formulations. Rotate acquisition sources so one chain, brand or listing does not dominate. Write down the selection approach. This target mix is a stratified working sample. A nationwide coverage claim also needs a defensible sampling frame and weights.
2. Obtain the retail GTIN and label from the exact same UK pack. Capture the printed barcode, front panel and ingredient/serving panel in a restricted team location, or use manufacturer documentation that confirms the same GTIN and variant. Keep the durable URL or team reference and verification date. Avoid order paperwork, people or identifiers in photos.
3. Copy `example-entry.json` to a new file and fill in verified fields. Record brand and exact title, strength, pack size, flavour and form where relevant. Capture the named actives, the printed amounts and units on the declared serving basis, and any verifier-approved ingredient aliases. Omit a dose when undisclosed. Use `partially_verified` if provenance, variant or label details need checking. Arrange a second check for milestone entries.
4. Add entries using the CLI, then validate the resulting data. Equivalent GTINs are deduplicated. The CLI assigns a permanent split as the set grows. Add diverse products in mixed order so the deterministic split does not systematically favour any one source. Keep held-out products and outputs away from provider tuning and catalogue remediation. Treat milestone exports as restricted benchmark data.
5. Source challenge products from independently run catalogue tests or retail research. Verify each physical label before adding it. Keep this group separate from the representative sample. Exclude account, retry, scan and provider logs from the benchmark.

## Run and compare

```sh
npm run benchmark:uk -- status
npm run benchmark:uk -- validate
npm run benchmark:uk -- add ./verified-entry.json
npm run benchmark:uk -- run --source observations --observations ./observations.json --label routine
npm run benchmark:uk -- run --source observations --observations ./milestone.json --include-held-out --label milestone
npm run benchmark:uk -- compare ./before-result.json ./after-result.json
```

Observations are keyed by GTIN-14 (raw GTIN is also accepted). A successful observation can specify `found: true`, the returned `barcode`, `productName`, `brand`, `variant`, structured `ingredients` with name, amount and unit, `ingredientsText` and `servingSizeText`. Use `found: false` for an explicit miss and an `error` for an unavailable lookup. A missing key is unobserved. Results include the product-set fingerprint, answer counts and per-product outcomes.

The catalogue and Open Food Facts source modes query their respective services. Select the intended catalogue environment explicitly. Paid source modes `go_upc` and `ean_search` require `--allow-paid --max-paid-requests N`. The cap reserves room for a retry. Routine runs omit held-out products before any lookup, budget or limit is applied. Compare uses only observations available in both runs, within each cohort. Older result formats and different product sets require rerunning before comparison.

Identity matching is conservative. Missing or ambiguous variant information stays unconfirmed. Review these rows against the actual label before claiming a correctness rate. Active matching uses the agreed names and aliases. Usable benchmark doses require every disclosed amount to be within 5% after supported unit conversion, with the same documented serving basis. Free text can show an ingredient mention but supplies no verified dosage. Product counts and unanswered observations should accompany all headline percentages.
