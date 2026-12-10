#!/bin/sh
# Seeds a Salesforce Developer org (the promotion target) for the Preflight demo. Made-up data only.
#   ./seed-org.sh preflight-uat            deploy fields + permission set, insert 240 demo accounts
#   ./seed-org.sh preflight-uat --cleanup  delete the demo accounts
set -e
TARGET_ORG="${1:?usage: seed-org.sh <target-org> [--cleanup]}"
# An sf alias or username: letters, digits and . _ @ + - only, so it can never be read as another option.
case "$TARGET_ORG" in
  -*|*[!A-Za-z0-9._@+-]*) echo "seed-org.sh: '$TARGET_ORG' is not a valid org alias or username" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/org"
if [ "$2" = "--cleanup" ]; then
  sf apex run --file scripts/apex/cleanup.apex --target-org "$TARGET_ORG"
  exit 0
fi
sf project deploy start --source-dir force-app --target-org "$TARGET_ORG" --wait 10
# Already-assigned is fine on a re-run; any other failure stops the script.
if ! assign_out=$(sf org assign permset --name Preflight_Demo --target-org "$TARGET_ORG" 2>&1); then
  case "$assign_out" in
    *"Duplicate PermissionSetAssignment"*|*"already assigned"*) ;;
    *) echo "$assign_out" >&2; echo "seed-org.sh: permission set assignment failed" >&2; exit 1 ;;
  esac
fi
sf apex run --file scripts/apex/seed-accounts.apex --target-org "$TARGET_ORG"
echo "Seeded $TARGET_ORG. Check it with: agentia fieldguard scan -o $TARGET_ORG -s Account --custom-only"
