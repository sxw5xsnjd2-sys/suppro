# Deferred migrations

SQL in this directory is **not applied** by `supabase db push`,
`supabase migration up` or `supabase start`. The CLI only reads
`supabase/migrations/`. It is held back because applying it now would break
app versions that are already installed.

**Evidence enforcement is deferred, not done.** Until the migration below is
applied (Phase 3), detailed evidence, benefit rows and product rankings are
still readable through the public API by any client with the anon key. The
current app hides them from free members, and the `premium-content` Edge
Function refuses them, but the database doesn't yet enforce it.

## Contents

| File | What it does | Why deferred |
|------|--------------|--------------|
| `202611280002_protect_premium_evidence.sql` | Stops `anon` and `authenticated` reading `supplements.evidence` and `supplement_benefits`, and calling `get_product_benefit_rankings()`. Other `supplements` columns stay readable through column grants. | The app versions in the stores select those columns and tables directly. Product details, scan results, Rankings and AI chat would fail for every member, Premium included. See section 3 of `docs/freemium-release-handover.md`. |
| `tests/premium_evidence_lockdown_test.sql` | pgTAP checks for the lockdown (9 assertions). | Only passes once the migration is applied. |

The SQL file is unchanged from when it was written and tested. The release
check (`npm run check:migrations`) verifies this checksum and fails if the file
is edited, removed, or appears in `supabase/migrations/` before Phase 3:

```
c6849e2e0141e70c65417d130b5bc8b6d137823747ff83b0acbf1f203fbe655b  202611280002_protect_premium_evidence.sql
```

## Introducing it in Phase 3

Only after the new app build is the one in use, or a forced update exists
(blocker B2 in the handover):

1. Copy the file into `supabase/migrations/` **unchanged**, renamed with a
   timestamp later than every migration already in that directory *and*
   already applied remotely (check `supabase migration list`). For example:
   `cp supabase/migrations-deferred/202611280002_protect_premium_evidence.sql supabase/migrations/20270115000000_protect_premium_evidence.sql`.
   Keeping the original `202611280002` timestamp would sort it before
   migrations already applied. `db push` would then refuse it without
   `--include-all`, or apply it out of order.
2. Copy `tests/premium_evidence_lockdown_test.sql` into `supabase/tests/`.
3. Remove the originals from this directory (and the manifest line above) in
   the same change.
4. Run `npm run check:migrations:phase3`. It requires an unchanged copy of each
   deferred file, with a timestamp later than every other migration.
5. Run the database tests (`npm run test:db`), then `supabase db push --dry-run`
   on the test project. Only the renamed lockdown migration should be listed.
6. Apply it to the test project, run the phone checks, then production.

Rollback is the grant statements in the migration's own header. They reopen
the data to every client, which is the only way to restore installed builds
that break.

## Testing it before Phase 3

`npm run test:db -- --with-deferred` applies the deferred SQL after every
normal migration in the disposable test database. It also runs the tests in
`tests/` here. Plain `npm run test:db` checks the Phase 1 state.
