#!/usr/bin/env bash
# Runs SUPPRO's pgTAP database tests against a disposable local Postgres.
#
#   bash scripts/runDisposableDbTests.sh --dry-run    # read-only space check
#   bash scripts/runDisposableDbTests.sh              # all supabase/tests/*.sql
#   bash scripts/runDisposableDbTests.sh supabase/tests/monthly_allowances_test.sql
#   bash scripts/runDisposableDbTests.sh --keep-image # keep the image afterwards
#   bash scripts/runDisposableDbTests.sh --with-deferred  # also Phase 3 SQL
#   bash scripts/runDisposableDbTests.sh --production-defaults  # hosted grants
#   bash scripts/runDisposableDbTests.sh --print-diagnostics  # show pgTAP diag()
#   bash scripts/runDisposableDbTests.sh --measurement-volume --print-diagnostics
#
# What it does
#   1. Checks Docker and free disk space. At least 5 GB must remain free after
#      the image download, its extraction and the database (--dry-run stops
#      here and changes nothing).
#   2. Starts one uniquely named, labelled Postgres container from the pinned
#      Supabase image, with no network (--network none) and no published
#      ports. Nothing in it can reach a hosted project; nothing outside it is
#      connected to. Host PG* variables, .env files and the Supabase CLI link
#      are never used.
#   3. Adds the four disposable-only stand-ins (below), applies every file in
#      supabase/migrations in order (each in one transaction, stopping at the
#      first error), runs the pgTAP files and a two-session race for the last
#      free scan. By default this is the Phase 1 state. --with-deferred then
#      applies supabase/migrations-deferred/*.sql (the evidence lockdown, not
#      yet released) and also runs supabase/migrations-deferred/tests/*.sql.
#      --production-defaults first gives the postgres role the hosted
#      project's default privileges in public (ALL on new tables and
#      sequences, EXECUTE on new functions, for anon, authenticated and
#      service_role), so migrations that forget an explicit revoke fail their
#      privilege tests here. The pinned image's own defaults are narrower.
#   4. Removes the container and its anonymous volume, and the image if this
#      run downloaded it. Other containers, volumes and images are untouched.
#
# Exit codes: 0 all passed; 1 a migration, test or the race check failed;
#             2 usage or environment problem; 3 not enough free disk space.
#
# The four stand-ins (supplied on a hosted project by services or settings
# outside this repo's migrations; here they exist only inside the container):
#   1. Vault secrets for the two scheduling migrations
#      (202607230001_schedule_product_score_refresh,
#      202607240002_schedule_product_image_refresh). Values are placeholders
#      pointing at 127.0.0.1:9; the container has no network anyway.
#   2. storage.buckets, normally created by the Storage service. Only the
#      columns the profile-pictures migration and test use, plus the usual
#      postgres/service_role grants. No storage.objects and no Storage API.
#   3. Auth service definitions: auth.users.is_anonymous and the current
#      auth.uid(), auth.role() and auth.jwt(), which read request.jwt.claims.
#      The image's legacy auth.uid() only reads request.jwt.claim.sub.
#   4. The postgres role's grant on storage.buckets (part of 2), matching a
#      hosted project, so migrations run as postgres as they do there.
#
# Other differences from production
#   * No Auth, Storage, Realtime, PostgREST or Edge Functions: tests call SQL
#     directly with SET ROLE and request.jwt.claims, as the pgTAP files do.
#   * No real data; tests create and roll back their own fixtures. The race
#     check commits two fixture rows into this throwaway database only.
#   * pg_cron jobs from the scheduling migrations exist but can't reach
#     anything (no network) and the container is removed within minutes.
#   * Migrations run with psql, not the Supabase CLI migration runner, so
#     supabase_migrations.schema_migrations is not populated.

set -u
set -o pipefail

# Pinned to the image the database suites last passed on (multi-arch index).
readonly IMAGE_REPOSITORY="public.ecr.aws/supabase/postgres"
readonly IMAGE_TAG="17.6.1.143"
readonly IMAGE_DIGEST="sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453"
readonly IMAGE_REF="${IMAGE_REPOSITORY}:${IMAGE_TAG}@${IMAGE_DIGEST}"

readonly MIN_FREE_AFTER_KB=$((5 * 1024 * 1024))      # 5 GB must stay free
readonly DATABASE_ESTIMATE_KB=$((768 * 1024))         # data dir, WAL, container layer
# Measured for the pinned digest on arm64 (November 2026): a 367 MB download
# that Docker reported as 1.76 GB once extracted. Other architectures are
# scaled by their registry download size. The download is also counted on
# top of the extracted size, as a safety margin.
readonly PINNED_DOWNLOAD_KB=358229          # registry layer total for the arm64 manifest
readonly PINNED_EXTRACTED_KB=1718750      # 1.76 GB as reported by docker images
readonly LABEL_KEY="suppro.dbtest.run"
readonly CONTAINER_WORKDIR="/tmp/suppro-dbtest"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MIGRATIONS_DIR="${REPO_ROOT}/supabase/migrations"
TESTS_DIR="${REPO_ROOT}/supabase/tests"
DEFERRED_DIR="${REPO_ROOT}/supabase/migrations-deferred"
DEFERRED_TESTS_DIR="${DEFERRED_DIR}/tests"

DRY_RUN=0
KEEP_IMAGE=0
WITH_DEFERRED=0
PRODUCTION_DEFAULTS=0
PRINT_DIAGNOSTICS=0
MEASUREMENT_VOLUME=0
TEST_FILES=()
DEFERRED_TEST_FILES=()

RUN_ID="$(date +%Y%m%d%H%M%S)-$$-${RANDOM}"
CONTAINER_NAME="suppro-dbtest-${RUN_ID}"
PULLED_IMAGE=0
CONTAINER_STARTED=0
FAILURES=0

log() { printf '%s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; FAILURES=$((FAILURES + 1)); }
die() { printf 'ERROR: %s\n' "$2" >&2; exit "$1"; }

usage() {
  sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --keep-image) KEEP_IMAGE=1 ;;
    --with-deferred) WITH_DEFERRED=1 ;;
    --production-defaults) PRODUCTION_DEFAULTS=1 ;;
    --print-diagnostics) PRINT_DIAGNOSTICS=1 ;;
    --measurement-volume) MEASUREMENT_VOLUME=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; die 2 "Unknown option: $1" ;;
    *) TEST_FILES+=("$1") ;;
  esac
  shift
done

# Nothing below may read production connection settings.
unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE DATABASE_URL SUPABASE_DB_URL

# --- Space checks -------------------------------------------------------------

format_gb() {
  awk -v kb="$1" 'BEGIN { printf "%.1f GiB", kb / 1024 / 1024 }'
}

docker_data_path() {
  if [ "$(uname -s)" = "Darwin" ] && [ -d "${HOME}/Library/Containers/com.docker.docker" ]; then
    printf '%s\n' "${HOME}/Library/Containers/com.docker.docker"
    return
  fi
  local root
  root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
  if [ -n "$root" ] && [ -d "$root" ]; then
    printf '%s\n' "$root"
  else
    printf '%s\n' "$HOME"
  fi
}

free_kb() {
  df -Pk "$1" | awk 'NR == 2 { print $4 }'
}

image_present() {
  docker image inspect "$IMAGE_REF" >/dev/null 2>&1
}

platform_arch() {
  case "$(uname -m)" in
    arm64|aarch64) printf 'arm64\n' ;;
    x86_64|amd64) printf 'amd64\n' ;;
    *) uname -m ;;
  esac
}

# Compressed size of the image for this machine, in KB, from the registry
# (read-only HTTP; no layers are downloaded). Empty if it can't be determined.
registry_compressed_kb() {
  command -v curl >/dev/null 2>&1 || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  local repo_path token index platform_digest manifest
  repo_path="${IMAGE_REPOSITORY#public.ecr.aws/}"
  token="$(curl -fsS --max-time 15 https://public.ecr.aws/token/ 2>/dev/null \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' 2>/dev/null)" || return 0
  [ -n "$token" ] || return 0
  index="$(curl -fsS --max-time 15 -H "Authorization: Bearer ${token}" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "https://public.ecr.aws/v2/${repo_path}/manifests/${IMAGE_DIGEST}" 2>/dev/null)" || return 0
  platform_digest="$(printf '%s' "$index" | ARCH="$(platform_arch)" python3 -c '
import json, os, sys
data = json.load(sys.stdin)
for entry in data.get("manifests", []):
    if entry.get("platform", {}).get("architecture") == os.environ["ARCH"]:
        print(entry["digest"]); break
' 2>/dev/null)" || return 0
  [ -n "$platform_digest" ] || return 0
  manifest="$(curl -fsS --max-time 15 -H "Authorization: Bearer ${token}" \
    -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
    "https://public.ecr.aws/v2/${repo_path}/manifests/${platform_digest}" 2>/dev/null)" || return 0
  printf '%s' "$manifest" | python3 -c '
import json, sys
layers = json.load(sys.stdin).get("layers", [])
print(sum(layer.get("size", 0) for layer in layers) // 1024)
' 2>/dev/null || true
}

# Prints the plan and returns 0 if it fits, 3 if not.
check_space() {
  local path free compressed source extracted required_now after
  path="$(docker_data_path)"
  free="$(free_kb "$path")"
  if [ -z "$free" ]; then
    die 2 "Couldn't read free space for ${path}."
  fi

  if image_present; then
    compressed=0
    extracted=0
    source="already present locally"
  else
    compressed="$(registry_compressed_kb)"
    if [ -n "$compressed" ] && [ "$compressed" -gt 0 ] 2>/dev/null; then
      source="needs download; size from the registry manifest ($(platform_arch))"
    else
      compressed=$PINNED_DOWNLOAD_KB
      source="needs download; registry unreachable, using the measured arm64 size"
    fi
    extracted=$((PINNED_EXTRACTED_KB * compressed / PINNED_DOWNLOAD_KB))
  fi

  required_now=$((compressed + extracted + DATABASE_ESTIMATE_KB))
  after=$((free - required_now))

  log "Image:           ${IMAGE_REF}"
  log "Image status:    ${source}"
  log "Disk checked:    ${path}"
  log "Free now:        $(format_gb "$free")"
  log "Download:        $(format_gb "$compressed")"
  log "Extraction:      $(format_gb "$extracted") (download counted again as margin)"
  log "Database:        $(format_gb "$DATABASE_ESTIMATE_KB")"
  log "Free afterwards: $(format_gb "$after") (minimum $(format_gb "$MIN_FREE_AFTER_KB"))"

  if [ "$after" -lt "$MIN_FREE_AFTER_KB" ]; then
    log "Not enough space: free at least $(format_gb $((MIN_FREE_AFTER_KB - after))) more first."
    return 3
  fi
  log "Space check:     OK"
  return 0
}

# --- Database run -------------------------------------------------------------

cleanup() {
  local status=$?
  if [ "$CONTAINER_STARTED" -eq 1 ]; then
    # Only the container carrying this run's label is removed (-v also removes
    # its anonymous data volume).
    local ids
    ids="$(docker ps -aq --filter "label=${LABEL_KEY}=${RUN_ID}" 2>/dev/null || true)"
    if [ -n "$ids" ]; then
      docker rm -f -v $ids >/dev/null 2>&1 || log "Warning: couldn't remove container ${CONTAINER_NAME}."
    fi
  fi
  if [ "$PULLED_IMAGE" -eq 1 ] && [ "$KEEP_IMAGE" -eq 0 ]; then
    docker rmi "$IMAGE_REF" >/dev/null 2>&1 || log "Warning: couldn't remove ${IMAGE_REF}."
  fi
  exit "$status"
}

# SQL from this script's stdin (heredocs). -i attaches stdin to psql.
psql_stdin() {
  local role="$1"
  shift
  docker exec -i "$CONTAINER_NAME" psql -X -U "$role" -d postgres -v ON_ERROR_STOP=1 -f - "$@"
}

# A SQL file already copied into the container. No -i, so psql never reads
# (or consumes) the terminal's input.
psql_file() {
  local role="$1" path="$2"
  shift 2
  docker exec "$CONTAINER_NAME" psql -X -U "$role" -d postgres -v ON_ERROR_STOP=1 -f "$path" "$@"
}

pull_image_with_guard() {
  local path pull_pid free
  path="$(docker_data_path)"
  log "Pulling ${IMAGE_REF}..."
  docker pull "$IMAGE_REF" >/dev/null &
  pull_pid=$!
  PULLED_IMAGE=1
  while kill -0 "$pull_pid" 2>/dev/null; do
    free="$(free_kb "$path")"
    if [ -n "$free" ] && [ "$free" -lt "$MIN_FREE_AFTER_KB" ]; then
      kill "$pull_pid" 2>/dev/null
      wait "$pull_pid" 2>/dev/null
      die 3 "Free space fell below $(format_gb "$MIN_FREE_AFTER_KB") during the download; stopped."
    fi
    sleep 5
  done
  wait "$pull_pid" || die 2 "Image download failed."
}

write_prerequisites_sql() {
  cat <<'SQL'
-- Disposable test database only (see scripts/runDisposableDbTests.sh).
-- 1. Placeholder Vault secrets for the scheduling migrations.
select vault.create_secret('http://127.0.0.1:9/disposable', 'suppro_refresh_product_scores_url');
select vault.create_secret('disposable-placeholder', 'suppro_refresh_product_scores_server_credential');
select vault.create_secret('http://127.0.0.1:9/disposable', 'suppro_refresh_product_images_url');
select vault.create_secret('disposable-placeholder', 'suppro_refresh_product_images_server_credential');

-- 2 and 4. The Storage service's buckets table and postgres's grant on it.
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
grant usage on schema storage to postgres, anon, authenticated, service_role;
grant all on table storage.buckets to postgres, service_role;

-- 3. What the Auth service's migrations add.
alter table auth.users add column if not exists is_anonymous boolean not null default false;

create or replace function auth.uid() returns uuid
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create or replace function auth.role() returns text
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

create or replace function auth.jwt() returns jsonb
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;
SQL
}

start_database() {
  local password i
  password="$(LC_ALL=C tr -dc 'a-z0-9' </dev/urandom | head -c 24)"
  log "Starting disposable container ${CONTAINER_NAME} (no network)..."
  docker run -d \
    --name "$CONTAINER_NAME" \
    --label "${LABEL_KEY}=${RUN_ID}" \
    --network none \
    -e POSTGRES_PASSWORD="$password" \
    "$IMAGE_REF" >/dev/null || die 2 "Couldn't start the container."
  CONTAINER_STARTED=1

  for i in $(seq 1 60); do
    if docker exec "$CONTAINER_NAME" pg_isready -U postgres -h localhost >/dev/null 2>&1; then
      # The image runs its own init scripts after the first readiness.
      sleep 5
      docker exec "$CONTAINER_NAME" pg_isready -U postgres -h localhost >/dev/null 2>&1 && return 0
    fi
    sleep 2
  done
  die 2 "Postgres didn't become ready."
}

apply_migrations() {
  local file count=0 output
  docker exec "$CONTAINER_NAME" mkdir -p "${CONTAINER_WORKDIR}/migrations" "${CONTAINER_WORKDIR}/tests" \
    || die 2 "Couldn't prepare the container."
  docker cp "${MIGRATIONS_DIR}/." "${CONTAINER_NAME}:${CONTAINER_WORKDIR}/migrations/" >/dev/null \
    || die 2 "Couldn't copy migrations."
  docker cp "${TESTS_DIR}/." "${CONTAINER_NAME}:${CONTAINER_WORKDIR}/tests/" >/dev/null \
    || die 2 "Couldn't copy tests."

  log "Adding disposable stand-ins..."
  if ! output="$(write_prerequisites_sql | psql_stdin supabase_admin -q 2>&1)"; then
    printf '%s\n' "$output" | grep -v NOTICE >&2
    fail "Disposable stand-ins couldn't be created."
    return 1
  fi

  if [ "$PRODUCTION_DEFAULTS" -eq 1 ]; then
    log "Applying the hosted project's default privileges..."
    if ! output="$(psql_stdin supabase_admin -q 2>&1 <<'SQL'
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres grant execute on functions to public;
SQL
)"; then
      printf '%s\n' "$output" | grep -v NOTICE >&2
      fail "Production default privileges couldn't be applied."
      return 1
    fi
  fi

  log "Applying migrations..."
  for file in $(ls "$MIGRATIONS_DIR"/*.sql | sort); do
    if ! output="$(psql_file postgres \
      "${CONTAINER_WORKDIR}/migrations/$(basename "$file")" -q --single-transaction 2>&1)"; then
      printf '%s\n' "$output" | grep -v NOTICE >&2
      fail "Migration $(basename "$file") failed."
      return 1
    fi
    count=$((count + 1))
  done
  log "Applied ${count} migrations."

  if [ "$WITH_DEFERRED" -eq 1 ]; then
    count=0
    docker exec "$CONTAINER_NAME" mkdir -p "${CONTAINER_WORKDIR}/deferred" \
      || die 2 "Couldn't prepare the container."
    docker cp "${DEFERRED_DIR}/." "${CONTAINER_NAME}:${CONTAINER_WORKDIR}/deferred/" >/dev/null \
      || die 2 "Couldn't copy deferred migrations."
    log "Applying deferred (Phase 3) migrations..."
    for file in $(ls "$DEFERRED_DIR"/*.sql 2>/dev/null | sort); do
      if ! output="$(psql_file postgres \
        "${CONTAINER_WORKDIR}/deferred/$(basename "$file")" -q --single-transaction 2>&1)"; then
        printf '%s\n' "$output" | grep -v NOTICE >&2
        fail "Deferred migration $(basename "$file") failed."
        return 1
      fi
      count=$((count + 1))
    done
    log "Applied ${count} deferred migration(s)."
  fi
}

# Passes when psql succeeds, a plan was printed, every planned test reported
# "ok", nothing reported "not ok" and pgTAP printed no diagnostics about the plan.
run_test_file() {
  local file="$1" container_dir="${2:-tests}" name output planned ok not_ok
  name="$(basename "$file")"
  output="$(psql_file postgres "${CONTAINER_WORKDIR}/${container_dir}/${name}" -A -t -q 2>&1)"
  local status=$?
  planned="$(printf '%s\n' "$output" | sed -n 's/^1\.\.\([0-9][0-9]*\)$/\1/p' | head -1)"
  ok="$(printf '%s\n' "$output" | grep -c '^ok ' || true)"
  not_ok="$(printf '%s\n' "$output" | grep -c '^not ok ' || true)"

  if [ "$status" -ne 0 ] || [ -z "$planned" ] || [ "$not_ok" -gt 0 ] \
    || [ "$ok" -ne "$planned" ] || printf '%s\n' "$output" | grep -q '^# Looks like'; then
    fail "${name}: ${ok}/${planned:-?} passed"
    printf '%s\n' "$output" | grep -E '^not ok|^#|ERROR' | head -20 >&2
    return 1
  fi
  log "PASS ${name}: ${ok}/${planned}"
  if [ "$PRINT_DIAGNOSTICS" -eq 1 ]; then
    printf '%s\n' "$output" | grep -E '^# ' | grep -v '^# Looks like' || true
  fi
}

# Two sessions race for one member's last free scan: the first holds its
# admission open for three seconds; the second must wait for it and then be
# refused. Uses fixture rows committed into this disposable database only.
run_race_check() {
  local user="f1000000-0000-4000-8000-0000000000f1" a_out b_out started ended
  psql_stdin supabase_admin -q >/dev/null 2>&1 <<SQL || { fail "Race check fixtures couldn't be created."; return 1; }
insert into auth.users (id, email) values ('${user}', 'race@example.test');
insert into public.monthly_usage_operations
  (user_id, operation_id, feature, resource_key, period_start, status, expires_at, finalized_at)
select '${user}', gen_random_uuid(), 'scan', 'barcode:race-' || n,
       public.monthly_usage_period_start(now()), 'succeeded', now() + interval '15 minutes', now()
from generate_series(1, 2) as n;
SQL

  local a_file
  a_file="$(mktemp "${TMPDIR:-/tmp}/suppro-dbtest-race.XXXXXX")" || { fail "Couldn't create a temporary file."; return 1; }

  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres -A -t -q -v ON_ERROR_STOP=1 \
    >"$a_file" 2>&1 <<SQL &
set role service_role;
begin;
select 'A:' || (public.admit_monthly_usage('${user}', 'scan',
  'aaaaaaaa-0000-4000-8000-0000000000a1', 'barcode:race-a', false, 3) ->> 'status');
select pg_sleep(3);
commit;
SQL
  local a_pid=$!
  sleep 1
  started="$(date +%s)"
  b_out="$(psql_stdin postgres -A -t -q 2>&1 <<SQL
set role service_role;
select 'B:' || (public.admit_monthly_usage('${user}', 'scan',
  'bbbbbbbb-0000-4000-8000-0000000000b2', 'barcode:race-b', false, 3) ->> 'status');
SQL
)"
  ended="$(date +%s)"
  wait "$a_pid"
  a_out="$(cat "$a_file" 2>/dev/null)"
  rm -f "$a_file"

  if printf '%s\n' "$a_out" | grep -q '^A:reserved$' \
    && printf '%s\n' "$b_out" | grep -q '^B:quota_exceeded$' \
    && [ $((ended - started)) -ge 1 ]; then
    log "PASS race for the last free scan: A reserved, B waited $((ended - started))s and was refused"
    return 0
  fi
  fail "Race check: expected A:reserved and B:quota_exceeded after waiting; got '${a_out}' / '${b_out}'"
  return 1
}

# Hold the final quota slot and a new catalogue row in one transaction.
# Independent sessions must observe the committed winners, even across UPC forms.
run_catalogue_quota_race() {
  local first second job
  first="$(mktemp "${TMPDIR:-/tmp}/suppro-catalogue-race.XXXXXX")" || return 1
  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 >"$first" 2>&1 <<'SQL' &
set role service_role;
begin;
select allowed from public.enforce_edge_function_quota('00000000-0000-4000-8000-000000000001','test_global_race',600,5,1);
select public.persist_scan_catalogue_product('712345678905','dsld','Verified fixture','{"activeIngredients":[{"name":"Mineral"}]}')->>'createdProduct';
select pg_sleep(2);
commit;
SQL
  job=$!
  # Poll the test session's advisory lock so session B always starts second.
  local ready=0
  for _ in {1..50}; do
    if psql_stdin postgres -Atq <<'SQL' | grep -qx t; then
select exists(select 1 from pg_locks where locktype='advisory' and granted and
  ((classid::bigint << 32) | objid::bigint) = hashtextextended('test_global_race:00000000-0000-4000-8000-000000000001',0));
SQL
      ready=1
      break
    fi
    sleep 0.05
  done
  second="$(psql_stdin postgres -Atq <<'SQL'
set role service_role;
select allowed from public.enforce_edge_function_quota('00000000-0000-4000-8000-000000000001','test_global_race',600,5,1);
select public.persist_scan_catalogue_product('0712345678905','go_upc','Other fixture','{}')->'master'->>'display_name';
select count(*) from public.off_products where barcode in ('712345678905','0712345678905');
SQL
)"
  if wait "$job" && [ "$ready" -eq 1 ] && grep -qx 'true' "$first" && grep -qx t "$first" &&
     [ "$second" = $'f\nVerified fixture\n1' ]; then
    log "PASS concurrent global quota and UPC/EAN catalogue writes"
  else
    fail "Concurrent quota/catalogue results differed from the expected winners: $second"
  fi
  rm -f "$first"
}

# Two aggregate writers race on the same private quarterly counter.
run_scan_report_race() {
  local first second final
  first="$(mktemp "${TMPDIR:-/tmp}/suppro-scan-race.XXXXXX")" || return 1
  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 >"$first" 2>&1 <<'SQL' &
set role service_role;
begin;
select public.add_measurement_counters('[{"metric":"fallback","cohort":"all","bucket":"not_found","amount":1}]');
select pg_sleep(2);
commit;
SQL
  local job=$!
  sleep 1
  if ! second="$(psql_stdin postgres -Atq 2>&1 <<'SQL'
set role service_role;
select public.add_measurement_counters('[{"metric":"fallback","cohort":"all","bucket":"not_found","amount":1}]');
SQL
)"; then fail "Second aggregate write failed: ${second}"; fi
  if ! wait "$job"; then fail "First aggregate write failed: $(cat "$first")"; fi
  final="$(psql_stdin postgres -Atq <<'SQL'
select amount from phase1_internal.counters where metric='fallback' and cohort='all' and bucket='not_found';
SQL
)"
  if [ "$final" = "2" ]; then
    log "PASS concurrent aggregate writes: both contributions counted in one private row"
  else
    fail "Concurrent aggregate writes: expected 2, received '${final}'"
  fi
  rm -f "$first"
}

# Two Edge Function instances reserve NIH requests at once while the shared
# bucket has room for only one of them: the row lock makes the second wait,
# then see the first's reservation and be refused.
run_dsld_guard_race() {
  local first second final
  first="$(mktemp "${TMPDIR:-/tmp}/suppro-dsld-race.XXXXXX")" || return 1
  psql_stdin postgres -q >/dev/null 2>&1 <<'SQL' || { fail "NIH guard race fixtures couldn't be reset."; return 1; }
delete from public.external_api_guards;
SQL
  docker exec -i "$CONTAINER_NAME" psql -X -U postgres -d postgres -Atq -v ON_ERROR_STOP=1 >"$first" 2>&1 <<'SQL' &
set role service_role;
begin;
select allowed from public.reserve_external_api_requests('nih_dsld', 7, 600, 10);
select pg_sleep(2);
commit;
SQL
  local job=$!
  sleep 1
  if ! second="$(psql_stdin postgres -Atq 2>&1 <<'SQL'
set role service_role;
select allowed::text || ':' || reason from public.reserve_external_api_requests('nih_dsld', 7, 600, 10);
SQL
)"; then fail "Second NIH reservation failed: ${second}"; fi
  if ! wait "$job"; then fail "First NIH reservation failed: $(cat "$first")"; fi
  final="$(psql_stdin postgres -Atq <<'SQL'
select bucket_requests from public.external_api_guards where api = 'nih_dsld';
delete from public.external_api_guards;
SQL
)"
  if grep -qx t "$first" && [ "$second" = "false:budget_exhausted" ] && [ "$final" = "7" ]; then
    log "PASS concurrent NIH reservations: one admitted, the other refused, never over budget"
  else
    fail "Concurrent NIH reservations: expected t / false:budget_exhausted / 7, received '$(cat "$first")' / '${second}' / '${final}'"
  fi
  rm -f "$first"
}

# --- Main ---------------------------------------------------------------------

command -v docker >/dev/null 2>&1 || die 2 "Docker isn't installed."
docker info >/dev/null 2>&1 || die 2 "Docker isn't running."
[ -d "$MIGRATIONS_DIR" ] || die 2 "No migrations at ${MIGRATIONS_DIR}."

if [ ${#TEST_FILES[@]} -eq 0 ]; then
  for file in "$TESTS_DIR"/*.sql; do
    [ -e "$file" ] && TEST_FILES+=("$file")
  done
fi
[ ${#TEST_FILES[@]} -gt 0 ] || die 2 "No pgTAP test files found."
if [ "$WITH_DEFERRED" -eq 1 ]; then
  for file in "$DEFERRED_TESTS_DIR"/*.sql; do
    [ -e "$file" ] && DEFERRED_TEST_FILES+=("$file")
  done
fi
for file in "${TEST_FILES[@]}"; do
  [ -f "$file" ] || die 2 "Test file not found: ${file}"
  case "$(cd "$(dirname "$file")" && pwd)" in
    "$TESTS_DIR") ;;
    *) die 2 "Test files must live in supabase/tests: ${file}" ;;
  esac
done

if [ "$DRY_RUN" -eq 1 ]; then
  log "Dry run: nothing will be downloaded, started or changed."
  check_space
  status=$?
  if [ "$WITH_DEFERRED" -eq 1 ]; then
    log "Would run: $(ls "$MIGRATIONS_DIR"/*.sql | wc -l | tr -d ' ') migrations + $(ls "$DEFERRED_DIR"/*.sql 2>/dev/null | wc -l | tr -d ' ') deferred, $((${#TEST_FILES[@]} + ${#DEFERRED_TEST_FILES[@]})) test file(s), the race checks."
  else
    log "Would run: $(ls "$MIGRATIONS_DIR"/*.sql | wc -l | tr -d ' ') migrations (Phase 1; deferred SQL not applied), ${#TEST_FILES[@]} test file(s), the race checks."
  fi
  log "Container name would be ${CONTAINER_NAME} (label ${LABEL_KEY}=${RUN_ID}, --network none)."
  exit "$status"
fi

check_space || exit 3
trap cleanup EXIT
trap 'exit 130' INT TERM

if ! image_present; then
  pull_image_with_guard
fi
start_database

if apply_migrations; then
  for file in "${TEST_FILES[@]}"; do
    run_test_file "$file"
  done
  if [ ${#DEFERRED_TEST_FILES[@]} -gt 0 ]; then
    for file in "${DEFERRED_TEST_FILES[@]}"; do
      run_test_file "$file" "deferred/tests"
    done
  fi
  if [ "$MEASUREMENT_VOLUME" -eq 1 ]; then
    docker cp "${SCRIPT_DIR}/measurement/volume.sql" "${CONTAINER_NAME}:${CONTAINER_WORKDIR}/tests/volume.sql" >/dev/null \
      || die 2 "Couldn't copy the synthetic measurement fixture."
    run_test_file "volume.sql"
  fi
  run_race_check
  run_catalogue_quota_race
  run_scan_report_race
  run_dsld_guard_race
fi

if [ "$FAILURES" -gt 0 ]; then
  log "${FAILURES} failure(s)."
  exit 1
fi
log "All database checks passed."
exit 0
