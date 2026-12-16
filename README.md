# BRYC Admissions

The BRYC admissions site at [thebryc.github.io/recruitment](https://thebryc.github.io/recruitment/):

- **Public site** (`index.html`, `styles.css`, `script.js`): home page, FAQs, Get more info, Refer a student, and the application.
- **Family portal** (`portal.js`): household accounts, applications (started by a parent/guardian or by a student), status, decisions, and follow-up forms.
- **RAM Workspace** (`firebase-integration.js`, `ram-workspace.js`, at `#staff`): the team's view of RAM HQ. It covers recruitment goals, prospects and referrals, applications, decisions, Fellows, follow-ups, and school partnerships. Staff can also text a student's household through Twilio ([setup](apps-script/README.md#texting-twilio)) and edit the season plan on the Planning page, which keeps the plan doc and slides up to date ([setup](apps-script/README.md#season-plan-planning)).

Everything is stored in **PY28 RAM HQ** (a Google Sheet) through its Apps Script web app. The scripts, and how to install and update them, are in [`apps-script/`](apps-script/README.md). `portal-config.js` holds the web app URL.

Sign-in uses Firebase Authentication: email and password for families, and Google (`@thebryc.org`) for the team. Team access is managed on the TEAM tab in RAM HQ.

To open instantly, the portal and workspace first show a copy that RAM HQ keeps in Firestore, then refresh from RAM HQ. `firestore.rules` lets a family read only its own copy and only active staff read the workspace; no browser can write. Setup is in [`apps-script/README.md`](apps-script/README.md#fast-loading-firebase-copy).

## Tests

- Apps Script: `cd apps-script/test && node --test`
- Browser: see [`tests/e2e/README.md`](tests/e2e/README.md)
- Firestore rules (emulator, needs Java): `cd tests && npm ci && npm test`
