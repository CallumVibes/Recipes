#!/bin/sh
# Every suite. Exits non-zero if any fails.
set -e
for suite in test.js importer.test.js pantry.test.js cooking.test.js nav.test.js vision.test.js settings.test.js install.test.js \
             worker/recipe-proxy.test.js check-app.js; do
  printf '%-28s ' "$suite"
  node "$suite" | grep -E '^(PASS|FAIL)' || { node "$suite"; exit 1; }
done
