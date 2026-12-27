#!/bin/sh
# Every suite. Exits non-zero if any fails.
set -e

# First, because a page that cannot boot makes every suite below it a lie:
# ten green suites and 270 static rules once passed on a build that died on
# an unresolved import.
printf '%-28s ' 'import graph'
node tools/check-imports.mjs | tail -1 | sed 's/^PASS.*/PASS/;s/^FAIL.*/FAIL/' \
  || { node tools/check-imports.mjs; exit 1; }

# The vendored copy of Pantry's CRDT has to stay byte-identical to Pantry's.
if [ -z "$SKIP_DRIFT" ]; then
  printf '%-28s ' 'pantry drift'
  # Needs Pantry's source. CI fetches it; locally, point PANTRY_SRC at a
  # checkout or this is skipped rather than silently passing.
  if [ -n "$PANTRY_SRC" ] && [ -f "$PANTRY_SRC" ]; then
    node tools/check-pantry-drift.mjs "$PANTRY_SRC" >/tmp/drift.log 2>&1 \
      && echo PASS || { echo FAIL; tail -25 /tmp/drift.log; exit 1; }
  else
    echo 'SKIP (set PANTRY_SRC)'
  fi
fi
# Last, because it is the slowest by a wide margin and needs a real browser:
# it drives Chrome over the DevTools protocol against a local server that can
# be cut off mid-request. SKIP_BROWSER=1 where there is no Chrome.
run_browser() {
  if [ -n "$SKIP_BROWSER" ]; then
    printf '%-28s ' 'browser offline'; echo 'SKIP (SKIP_BROWSER)'; return 0
  fi
  if [ ! -x /usr/bin/google-chrome ] && ! command -v google-chrome >/dev/null 2>&1; then
    printf '%-28s ' 'browser offline'; echo 'SKIP (no chrome)'; return 0
  fi
  printf '%-28s ' 'browser offline'
  if node tests/browser-offline.mjs >/tmp/browser-offline.log 2>&1; then
    echo PASS
  else
    echo FAIL; tail -30 /tmp/browser-offline.log; exit 1
  fi
}

for suite in test.js importer.test.js pantry.test.js cooking.test.js nav.test.js store.test.js vision.test.js settings.test.js install.test.js \
             worker/recipe-proxy.test.js check-app.js; do
  printf '%-28s ' "$suite"
  node "$suite" | grep -E '^(PASS|FAIL)' || { node "$suite"; exit 1; }
done

run_browser
