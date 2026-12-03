# Working in this repo

## Push straight to main

No pull requests, no feature branches. Commit to `main` and push. If a push
is rejected because the remote moved, rebase onto it and resolve the
conflicts — never force-push.

## Before every push

Run `./run-tests.sh`. All ten suites must pass. `check-app.js` is a static
audit of `index.html`; if one of its rules fails, read the comment above the
rule before changing anything — it usually records a bug that already
happened once.

Bump both `window.__BUILD` in `index.html` and `CACHE_VERSION` in `sw.js` to
the same new value, or installed tablets keep running the old shell.
Format is `YYYY-MM-DD.N`.

## What the tests are for

Pin the property, not the thing that happens to carry it, and not a design
preference. A rule asserting "this screen is read-only" passed happily while
the app grew a tick; a rule pinning `flex:1` on one element broke when the
grow correctly moved to another. Strip comments before matching, or a rule
fires on its own documentation.

`tools/preview.js` renders fixtures at real device sizes, but it pulls the
live stylesheet with hand-written markup — it can show a screen the app no
longer has. Change the fixture alongside the component.

## Reference

`claude/Architecture decisions — recipe app` in the Claude project holds the
reasoning behind the sync model, the Pantry handoff and the size budgets.
Read it before changing any of those.
