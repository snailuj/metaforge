#!/usr/bin/env bash
# Creates a NZD 5 monthly budget alert on the metaforge project. Run it once,
# as a user with billing rights; re-running finds the budget and does nothing.
# The billing account must be billed in NZD for the amount to be accepted.
#
#   deploy/cloudrun/budget.sh --billing-account ACCOUNT_ID --project PROJECT
set -euo pipefail

account="" project="" name="metaforge-monthly"
while (( $# )); do
    case "$1" in
        --billing-account) account="$2"; shift 2 ;;
        --project) project="$2"; shift 2 ;;
        *) echo "unknown argument: $1" >&2; exit 2 ;;
    esac
done
[[ -n "$account" && -n "$project" ]] || { echo "--billing-account and --project are required" >&2; exit 2; }

existing="$(gcloud billing budgets list --billing-account "$account" \
    --filter "displayName=$name" --format 'value(name)')"
if [[ -n "$existing" ]]; then
    echo "budget $name already exists: $existing"
    exit 0
fi
gcloud billing budgets create --billing-account "$account" \
    --display-name="$name" \
    --budget-amount=5NZD \
    --filter-projects="projects/$project" \
    --threshold-rule=percent=0.5 \
    --threshold-rule=percent=1.0 \
    --threshold-rule=percent=1.0,basis=forecasted-spend
echo "created budget $name"
