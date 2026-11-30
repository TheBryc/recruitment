# BRYC Admissions

The BRYC admissions site at [thebryc.github.io/recruitment](https://thebryc.github.io/recruitment/):

- **Public site** (`index.html`, `styles.css`, `script.js`): home page, FAQs, Get more info, Refer a student, and the application.
- **Family portal** (`portal.js`): household accounts, applications (started by a parent/guardian or by a student), status, decisions, and follow-up forms.
- **RAM Workspace** (`firebase-integration.js`, `ram-workspace.js`, at `#staff`): the staff view of RAM HQ. It covers students, applications, decisions, follow-ups, and school partnerships.

Everything is stored in **PY28 RAM HQ** (a Google Sheet) through its Apps Script web app. The scripts, and how to install and update them, are in [`apps-script/`](apps-script/README.md). `portal-config.js` holds the web app URL.

Sign-in uses Firebase Authentication: email and password for families, and Google (`@thebryc.org`) for staff. Staff access is managed on the STAFF tab in RAM HQ. Firestore is no longer used. `firestore*.rules`, `SECURITY_TEST_PLAN.md`, and `tests/rules.test.mjs` are left from the earlier demo workspace and aren't used by the site.

## Tests

- Apps Script: `cd apps-script/test && node --test`
- Browser: see [`tests/e2e/README.md`](tests/e2e/README.md)
