#!/bin/sh
# Seeds a Salesforce Developer org (the promotion target) for the Preflight demo. Made-up data only.
#   ./seed-org.sh preflight-uat            deploy fields + permission set, insert 240 demo accounts
#   ./seed-org.sh preflight-uat --cleanup  delete the demo accounts
set -e
TARGET_ORG="${1:?usage: seed-org.sh <target-org> [--cleanup]}"
cd "$(dirname "$0")/org"
if [ "$2" = "--cleanup" ]; then
  sf apex run --file scripts/apex/cleanup.apex --target-org "$TARGET_ORG"
  exit 0
fi
sf project deploy start --source-dir force-app --target-org "$TARGET_ORG" --wait 10
sf org assign permset --name Preflight_Demo --target-org "$TARGET_ORG" || true
sf apex run --file scripts/apex/seed-accounts.apex --target-org "$TARGET_ORG"
echo "Seeded $TARGET_ORG. Check it with: agentia fieldguard scan -o $TARGET_ORG -s Account --custom-only"
