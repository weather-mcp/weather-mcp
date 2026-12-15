#!/usr/bin/env bash
# One scheduled check of the weather sources: build on the history the base step picked, check the products that
# are due, record the report, and write report.md. Run it from the repository root.
#
# Environment:
#   BASE          found | first | fresh (from `sources:schedule -- base`)
#   BASE_DIR      the downloaded artifact; read only when BASE is found, and only its history.json
#   OUT_DIR       new or empty; receives history.json, check-report.json (when a check ran) and report.md
#   PRODUCTS      optional; product IDs to check whatever their age
#   BASE_RUN      optional; set when the run rolls back to that run's history. Such a run always uploads
#   GITHUB_RUN_ID, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY  from the runner
#
# The last thing it does is append upload=true or upload=false to GITHUB_OUTPUT. A failure before that line
# leaves no upload value, so nothing is uploaded. A failure is a fault in the runner, not in a source.
set -euo pipefail

step='setup'

on_exit() {
  local status=$?
  if ((status != 0)); then
    local sentence="The scheduled run failed in the runner at the ${step} step, so it says nothing about the weather sources."
    printf '%s\n' "$sentence" >&2
    if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
      printf '%s\n' "$sentence" >>"$GITHUB_STEP_SUMMARY" || true
    fi
  fi
}
trap on_exit EXIT

die() {
  printf '%s\n' "$1" >&2
  exit 1
}

BASE="${BASE:-}"
BASE_DIR="${BASE_DIR:-}"
OUT_DIR="${OUT_DIR:-}"
PRODUCTS="${PRODUCTS:-}"
BASE_RUN="${BASE_RUN:-}"
RUN_ID="${GITHUB_RUN_ID:-}"
OUTPUT_FILE="${GITHUB_OUTPUT:-}"
SUMMARY_FILE="${GITHUB_STEP_SUMMARY:-}"

case "$BASE" in
  found | first | fresh) ;;
  *) die 'BASE must be found, first or fresh.' ;;
esac
[[ $RUN_ID =~ ^[1-9][0-9]{0,19}$ ]] || die 'GITHUB_RUN_ID must be a run number.'
[[ -z $BASE_RUN || $BASE_RUN =~ ^[1-9][0-9]{0,19}$ ]] || die 'BASE_RUN must be empty or a run number.'
[[ -n $OUTPUT_FILE && -n $SUMMARY_FILE ]] || die 'GITHUB_OUTPUT and GITHUB_STEP_SUMMARY must be set.'
[[ -n $OUT_DIR ]] || die 'OUT_DIR must be set.'

# 1. The history to build on.
step='base'
if [[ -e $OUT_DIR || -L $OUT_DIR ]]; then
  [[ -d $OUT_DIR && ! -L $OUT_DIR ]] || die 'OUT_DIR is not a folder.'
  [[ -z $(ls -A -- "$OUT_DIR") ]] || die 'OUT_DIR is not empty.'
else
  mkdir -p -- "$OUT_DIR"
fi
store="$OUT_DIR/history.json"
if [[ $BASE == found ]]; then
  [[ -n $BASE_DIR ]] || die 'BASE_DIR must be set when BASE is found.'
  base_store="$BASE_DIR/history.json"
  [[ -f $base_store && ! -L $base_store ]] || die 'The downloaded artifact has no history.json.'
  # Only the history: an old check report must never be uploaded again.
  cp -- "$base_store" "$store"
else
  npm run --silent sources:history -- init --store "$store"
fi

# 2. The products that are due. A plain assignment, so a failed command stops the script.
step='due'
due_args=(due --store "$store")
if [[ -n $PRODUCTS ]]; then
  due_args+=(--products "$PRODUCTS")
fi
due=$(npm run --silent sources:schedule -- "${due_args[@]}")
ids=()
if [[ -n $due ]]; then
  mapfile -t ids <<<"$due"
fi
for id in "${ids[@]}"; do
  [[ $id =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] || die 'The due list holds a line that is not a product ID.'
done

# 3-5. Check them and record the report. Nothing due skips both.
if ((${#ids[@]} > 0)); then
  step='check'
  report="$OUT_DIR/check-report.json"
  check_args=()
  for id in "${ids[@]}"; do
    check_args+=(--product "$id")
  done
  code=0
  # Exit 1 means some product is not healthy, and the report is still written. `-e` is on, hence `|| code=$?`.
  npm run --silent sources:check -- "${check_args[@]}" --format json >"$report" || code=$?
  ((code == 0 || code == 1)) || die "The check exited with code ${code}."
  [[ -s $report ]] || die 'The check wrote no report.'

  step='record'
  recorded=$(npm run --silent sources:history -- record --store "$store" --report "$report" \
    --runner github-actions --run-id "$RUN_ID")
  printf '%s\n' "$recorded"
  # Equal bytes to the base mean this run ID was already recorded, whatever record printed.
  already=0
  if [[ $BASE == found ]]; then
    same=0
    cmp -s -- "$base_store" "$store" || same=$?
    case "$same" in
      0) already=1 ;;
      1) ;;
      *) die 'The history could not be compared with the base.' ;;
    esac
  fi
  if ((${#ids[@]} == 1)); then
    status_line="This run checked 1 product: ${ids[0]}."
  else
    joined=$(printf '%s, ' "${ids[@]}")
    status_line="This run checked ${#ids[@]} products: ${joined%, }."
  fi
  if ((already == 1)); then
    status_line="${status_line} This run ID is already in the history, so the new results are not recorded. The report below is the earlier history."
  fi
else
  status_line='No product was due, so this run checked no source.'
fi

# 6. report.md, appended to the summary.
step='report'
missed=$(npm run --silent sources:schedule -- missed --store "$store")
history_md=$(npm run --silent sources:history -- report --store "$store")
case "$BASE" in
  first) base_line='This is the first run. The history starts with it.' ;;
  fresh) base_line='This run starts a new history. Earlier history is not carried over.' ;;
  *)
    if [[ -n $BASE_RUN ]]; then
      base_line="This run builds on the history of run ${BASE_RUN}, not on the newest history."
    else
      base_line=''
    fi
    ;;
esac
{
  printf '%s\n\n' "$status_line"
  if [[ -n $base_line ]]; then
    printf '%s\n\n' "$base_line"
  fi
  printf '%s\n\n%s\n' "$missed" "$history_md"
} >"$OUT_DIR/report.md"
cat -- "$OUT_DIR/report.md" >>"$SUMMARY_FILE"

# 7. Last: whether to upload.
step='upload'
upload=true
if [[ $BASE == found && -z $BASE_RUN ]]; then
  same=0
  cmp -s -- "$base_store" "$store" || same=$?
  case "$same" in
    0) upload=false ;;
    1) upload=true ;;
    *) die 'The history could not be compared with the base.' ;;
  esac
fi
printf 'upload=%s\n' "$upload" >>"$OUTPUT_FILE"
