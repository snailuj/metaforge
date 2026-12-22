#!/usr/bin/env bash
# Stage 1: rebuild the July liveness-judge kappa and the 19 Dec AUC from saved files
# only. Stage 2: score the saved calls as SPEC2.md defines, writing data/*.json*.
# Stage 3: replay the same calls through the Inspect port and compare every row.
# Stage 4: build the SPEC4 feature families and score them against the 19 Dec model.
# No model calls: kappa replays read saved responses and block sockets. The only
# network use is git fetch (missing commits), pip (a missing environment or the
# Stage 4 packages) and one download of the WordNet 3.0 data.
#
# Environment:
#   REMOTE             git remote to fetch from (default: origin)
#   JUDGE_SCORE_VENV   keep and reuse the Python environment at this path
#   JUDGE_CACHE_EXTRA  one more saved-response JSONL to try for the July runs
#   JUDGE_SAMPLES_DIR  keep the Inspect sample files here (for a live run)
#   NLTK_DATA          use the WordNet 3.0 data here instead of downloading it
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(git -C "$HERE" rev-parse --show-toplevel)
REMOTE=${REMOTE:-origin}

JUDGE=metaphor-graph/judge-harness
JUNE_CODE=8f350c210f3789c01c2f651abf3b87fcbb432145    # harness of the June runs
JULY_CODE=b353bce4419e907599e1c60a2b1296878758f333    # harness of the July report
SAVED=6b9992b26ae2289d32ae650602e61b377661089d        # saved responses and harvest
COMPLETION=16c29be88c48a64933d0986cd622617d4acbdf75   # cascade features
PAN=7669ae56595e6f00126737ceb6234d0e2d085d02          # corrected-sense chains
GOLD_PRE=b180c4c5262cf0cfbad287060d3290d8f1d8ff88     # old senses, old verdicts
GOLD_CUT=2771e30051cfecf074d7b5c651f229ec5e1af471     # corrected senses, old verdicts
GOLD_REGRADE=cd50ec003341b2a6f622b26a9b23d7435a095a7c # corrected senses and verdicts
GOLD_AUC=76fe3eb36434752ecb2afdcc6ccd3028738666e7     # gold for the 19 Dec AUC
LEXICON=203607d084def6fdca17cf93f7da0d4698b6b116      # baseline lexicon for Stage 4
WORDNET_URL=https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/wordnet.zip
WORDNET_SHA256=cbda5ea6eef7f36a97a43d4a75f85e07fccbb4f23657d27b4ccbc93e2646ab59

WORK=$(mktemp -d "${TMPDIR:-/tmp}/judge-score.XXXXXX")
TREES=()

cleanup() {
    local tree
    for tree in ${TREES[@]+"${TREES[@]}"}; do
        chmod -R u+w "$tree" || echo "warning: could not unlock $tree" >&2
        git -C "$REPO" worktree remove --force "$tree" \
            || echo "warning: could not remove worktree $tree" >&2
    done
    rm -rf "$WORK"
}
trap cleanup EXIT

have_commit() { git -C "$REPO" cat-file -e "$1^{commit}" 2>/dev/null; }

# checkout NAME SHA BRANCH PATH...  -- read-only worktree holding only PATH...
checkout() {
    local name=$1 sha=$2 branch=$3
    shift 3
    if ! have_commit "$sha"; then
        echo "fetching $branch from $REMOTE"
        git -C "$REPO" fetch -q "$REMOTE" "$branch" \
            || echo "warning: fetch of $branch failed" >&2
    fi
    if ! have_commit "$sha"; then
        git -C "$REPO" fetch -q "$REMOTE" "$sha"
    fi
    git -C "$REPO" worktree add -q --detach --no-checkout "$WORK/$name" "$sha"
    TREES+=("$WORK/$name")
    git -C "$WORK/$name" checkout -q "$sha" -- "$@"
    chmod -R a-w "$WORK/$name"
}

CODE=(data-pipeline/scripts data-pipeline/grading_sidecar)
checkout june-code "$JUNE_CODE" $JUDGE "${CODE[@]}"
checkout july-code "$JULY_CODE" $JUDGE "${CODE[@]}" \
    data-pipeline/grading/gold_sense_suspect.jsonl
checkout saved "$SAVED" $JUDGE "${CODE[@]}" \
    data-pipeline/output/liveness_resnap data-pipeline/output/edge_harvest
checkout completion "$COMPLETION" metaphor-graph/completion-harness \
    data-pipeline/output/cascade_features.jsonl \
    data-pipeline/output/edge_harvest/features_r1b.jsonl
checkout pan "$PAN" metaphor-graph/phrase-as-node data-pipeline/output/pan_migration
checkout gold-pre "$GOLD_PRE" grading-data data-pipeline/grading
checkout gold-cut "$GOLD_CUT" grading-data data-pipeline/grading
checkout gold-regrade "$GOLD_REGRADE" grading-data data-pipeline/grading
checkout gold-auc "$GOLD_AUC" grading-data data-pipeline/grading

VENV=${JUDGE_SCORE_VENV:-$WORK/venv}
if [ ! -x "$VENV/bin/python" ]; then
    python3 -c 'import sys; sys.exit(sys.version_info < (3, 12))' \
        || { echo "error: Python 3.12 or newer is needed for the locked versions" >&2; exit 1; }
    python3 -m venv "$VENV"
    "$VENV/bin/pip" install -q --disable-pip-version-check -r "$HERE/requirements.lock.txt"
fi

unset ANTHROPIC_API_KEY OPENROUTER_API_KEY
export PYTHONDONTWRITEBYTECODE=1
PY="$VENV/bin/python"
OUT="$WORK/results.log"

# Harness logs go to a file; it is printed only if the step fails.
step() {
    local title=$1
    shift
    echo "== $title"
    "$@" 2>"$WORK/step.err" | tee -a "$OUT" \
        || { cat "$WORK/step.err" >&2; echo "error: step failed: $title" >&2; exit 1; }
}

JULY="$WORK/july-code/data-pipeline/scripts"
QUARANTINE="$WORK/july-code/data-pipeline/grading/gold_sense_suspect.jsonl"
SNAP="$WORK/saved/data-pipeline/output"
HARVEST_CACHE="$SNAP/edge_harvest/harvest_r1_cache.jsonl"
JUNE_CACHE="$SNAP/liveness_resnap/judge_cache.jsonl"
EXTRA=()
if [ -n "${JUDGE_CACHE_EXTRA:-}" ]; then
    EXTRA=(--cache "$JUDGE_CACHE_EXTRA")
fi

FROZEN="$WORK/gold-auc/data-pipeline/grading/guided_walk_provisional.jsonl"

step "tests" "$PY" -m pytest -q -p no:cacheprovider "$HERE"
step "June runs, replayed (control)" "$PY" "$HERE/kappa_replay.py" june \
    --scripts "$WORK/june-code/data-pipeline/scripts" --cache "$JUNE_CACHE" \
    --data-dir "$SNAP/liveness_resnap" \
    --export "$HERE/data/june_calls.jsonl" --frozen "$FROZEN"
step "July prompt rebuild (control)" "$PY" "$HERE/kappa_replay.py" harvest \
    --scripts "$JULY" --cache "$HARVEST_CACHE" \
    --grading-dir "$WORK/gold-pre/data-pipeline/grading" \
    --corpus-dir "$WORK/pan/data-pipeline/output/pan_migration" \
    --edges "$SNAP/edge_harvest/edges_r1.jsonl" --quarantine "$QUARANTINE"
step "July runs, replayed" "$PY" "$HERE/kappa_replay.py" july \
    --scripts "$JULY" --cache "$JUNE_CACHE" --cache "$HARVEST_CACHE" \
    ${EXTRA[@]+"${EXTRA[@]}"} --quarantine "$QUARANTINE" \
    --variant "pre-cutover=$WORK/gold-pre/data-pipeline/grading" \
    --variant "post-cutover=$WORK/gold-cut/data-pipeline/grading" \
    --variant "post-regrade=$WORK/gold-regrade/data-pipeline/grading"
step "fallback kappa" "$PY" "$HERE/fallback_kappa.py" \
    --scripts "$JULY" --edges "$SNAP/edge_harvest/edges_r1.jsonl" \
    --quarantine "$QUARANTINE" \
    --fewshot-grading-dir "$WORK/gold-pre/data-pipeline/grading" \
    --gold-grading-dir "$WORK/gold-auc/data-pipeline/grading"
step "19 Dec AUC" "$PY" -W ignore::FutureWarning \
    "$HERE/2026-12-19-judge-trained-model-vs-gold.py" \
    "$WORK/gold-auc/data-pipeline/grading/judgements_provisional.jsonl" \
    "$HERE/data/2026-12-19-gold_features.jsonl" \
    "$WORK/saved" "$WORK/completion" "$HERE/data/auc_scores.jsonl" "$FROZEN"
step "Stage 2 scoring" "$PY" "$HERE/stage2_scoring.py"

PORT="$HERE/inspect_port"
SAMPLES=${JUDGE_SAMPLES_DIR:-$WORK/samples}
step "Stage 3 June samples" "$PY" "$PORT/export_samples.py" june \
    --scripts "$WORK/june-code/data-pipeline/scripts" \
    --data-dir "$SNAP/liveness_resnap" --frozen "$FROZEN" --out "$SAMPLES"
step "Stage 3 harvest samples" "$PY" "$PORT/export_samples.py" harvest \
    --scripts "$JULY" --grading-dir "$WORK/gold-pre/data-pipeline/grading" \
    --corpus-dir "$WORK/pan/data-pipeline/output/pan_migration" \
    --edges "$SNAP/edge_harvest/edges_r1.jsonl" --quarantine "$QUARANTINE" \
    --gold-grading-dir "$WORK/gold-auc/data-pipeline/grading" \
    --frozen "$FROZEN" --out "$SAMPLES"
step "Stage 3 Inspect port against the old harness" "$PY" "$PORT/compare.py" \
    --samples-dir "$SAMPLES" --june-calls "$HERE/data/june_calls.jsonl" \
    --june-results "$SNAP/liveness_resnap" \
    --edges "$SNAP/edge_harvest/edges_r1.jsonl" \
    --june-cache "$JUNE_CACHE" --harvest-cache "$HARVEST_CACHE" \
    --log-dir "$WORK/inspect-logs" --summary "$HERE/data/inspect_port_summary.json"

# Stage 4: better features (SPEC4.md). Build the feature files, then score them.
S4="$HERE/stage4"
"$VENV/bin/pip" install -q --disable-pip-version-check -r "$S4/requirements.lock.txt"
checkout stage4-train "$COMPLETION" metaphor-graph/completion-harness \
    data-pipeline/output/edge_harvest/verdicts_r1b.jsonl
checkout stage4-lexicon "$LEXICON" claude/project-thread-jh6fcx \
    data-pipeline/output/baseline_lexicon.sql.gz
if [ -z "${NLTK_DATA:-}" ]; then
    export NLTK_DATA="$WORK/nltk_data"
    mkdir -p "$NLTK_DATA/corpora"
    curl -sSfL -o "$NLTK_DATA/corpora/wordnet.zip" "$WORDNET_URL"
    echo "$WORDNET_SHA256  $NLTK_DATA/corpora/wordnet.zip" | sha256sum --check --quiet
fi
step "Stage 4 feature files" "$PY" "$S4/build.py" \
    --scripts "$JULY" \
    --gold "$WORK/gold-auc/data-pipeline/grading/judgements_provisional.jsonl" \
    --harvest "$WORK/completion/data-pipeline/output/edge_harvest/features_r1b.jsonl" \
    --verdicts "$WORK/stage4-train/data-pipeline/output/edge_harvest/verdicts_r1b.jsonl" \
    --cascade "$WORK/completion/data-pipeline/output/cascade_features.jsonl" \
    --gold-features "$HERE/data/2026-12-19-gold_features.jsonl" \
    --geometry "$WORK/gold-auc/data-pipeline/grading/chain_geometry_provisional.jsonl" \
    --chains-dir "$WORK/gold-auc/data-pipeline/grading" \
    --lexicon "$WORK/stage4-lexicon/data-pipeline/output/baseline_lexicon.sql.gz"
step "Stage 4 scoring" "$PY" -W ignore::FutureWarning "$S4/score.py" \
    --saved "$HERE/data/auc_scores.jsonl"

echo
echo "===== RESULT"
grep -E '^(FIGURE|CHECK|FALLBACK|STAGE2|STAGE4|PASSMARK|PORT)|^gold with features|^judge-trained, gold topics removed' "$OUT"
