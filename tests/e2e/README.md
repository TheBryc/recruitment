# Family portal browser test

Runs the whole family journey in Chromium: sign up, household, autosaved
application, submit, decision release, income verification, onboarding
decline, sign out and back in.

Nothing real is contacted. Firebase is replaced by `fake-*.js`, and RAM HQ is
replaced by `mock-exec.mjs`, which runs the real `Code.gs`, `Portal.gs`, `Staff.gs`,
and `Firebase.gs` against the in-memory sheets from `apps-script/test/harness.mjs`.
`fake-firestore.js` reads the copy `Firebase.gs` writes, and `mock-exec.mjs` applies
the same access rules as `firestore.rules`.

From the repository root:

```
python3 -m http.server 8766 &
node tests/e2e/mock-exec.mjs &
node tests/e2e/portal.e2e.cjs
node tests/e2e/student.e2e.cjs   # restart mock-exec.mjs first
node tests/e2e/staff.e2e.cjs     # RAM Workspace; restart mock-exec.mjs first
node tests/e2e/fast.e2e.cjs      # opening from the Firebase copy; restart mock-exec.mjs first
node tests/e2e/section-menu.e2e.cjs
node tests/e2e/swipe.e2e.cjs
```

Requires Playwright with Chromium. Set `SHOTS=/some/folder` to save screenshots elsewhere.
Restart `mock-exec.mjs` between runs; it keeps its sheets in memory.
