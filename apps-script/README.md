# RAM HQ script

`Code.gs` and `Portal.gs` are the Apps Script attached to **PY28 RAM HQ**. `Code.gs` receives submissions from the admissions site (referral, interest form, application), gives each student a BRYC ID, and keeps MASTER up to date. `Portal.gs` runs the family portal: accounts, households, saved drafts, status, decision release, emails, and follow-up forms. `Staff.gs` runs the RAM Workspace, the team side of the site (see [RAM Workspace](#ram-workspace-team)). `Firebase.gs` keeps a copy of what the portal and workspace show in Firebase, so they open instantly (see [Fast loading](#fast-loading-firebase-copy)). `Texting.gs` lets the team text families through Twilio (see [Texting](#texting-twilio)). `Planning.gs` keeps the season plan the team edits on the site in step with the plan doc and slide deck (see [Season plan](#season-plan-planning)).

## What it does

1. The site sends a submission. The script saves it to the matching raw tab (REFERRALS_RAW, INQUIRIES_RAW, or APPLICATIONS_RAW) and answers right away, so families aren't kept waiting.
   The rest happens in a background job (`processPending`) that starts within about a minute of a submission (`processSoon`) and also runs every 15 minutes, in case one is missed. To run it right away, use **RAM HQ → Process new submissions now** in the sheet's menu bar.
2. It matches the student to an existing BRYC ID (same name plus the same student or guardian email or phone) or creates a new one in ID_REGISTRY. Same name and school without matching contact info is flagged as a possible duplicate instead.
3. It creates or updates the student's MASTER row. Applications outrank inquiries, and inquiries outrank referrals, when answers differ. The first recruitment source is always kept.
4. It sets Current RAM Status and Next Action. A Next Action typed by staff is never overwritten.
5. When someone changes Decision, Onboarding, or Income Verification in MASTER, it recalculates status and fills in Decision Date.

Uploaded documents go to a private Drive folder. The sheet stores a link.

The public forms can only add submissions. The portal returns data only to a signed-in family, and only for their own household: every request carries a Firebase sign-in token that the script checks with Google before doing anything.

## Install or update (about 15 minutes)

1. **Upload folder.** In BRYC's Google Drive, create a folder such as `PY28 Application Uploads`. Share it only with admissions staff. Open it and copy the ID from the address bar (the part after `/folders/`).
2. **Paste the scripts.** Open PY28 RAM HQ and go to **Extensions → Apps Script**. The project has six files: `Code.gs`, `Portal.gs`, `Staff.gs`, `Firebase.gs`, `Texting.gs`, and `Planning.gs`. For each one, replace everything in its tab with the file's contents and click **Save**. To add a file the first time, click **+ → Script** and name it `Portal`, `Staff`, `Firebase`, `Texting`, or `Planning` (Apps Script adds the `.gs`).
3. **Set the folder.** In Apps Script, open **Project Settings** (gear icon). Under **Script Properties**, add `UPLOAD_FOLDER_ID` with the folder ID from step 1.
4. **Deploy.** Click **Deploy → New deployment**, choose **Web app**, and set:
   - Execute as: **Me (forrest@thebryc.org)**
   - Who has access: **Anyone**

   Click **Deploy**, approve the permissions, and copy the **Web app URL**.
5. **Connect the site.** Put that URL in `portal-config.js` as `submitUrl`, and in `Texting.gs` as `webAppUrl`. Until then, every form stays in preview mode.

If "Anyone" isn't offered in step 4, BRYC's Google Workspace admin has to allow web apps to accept outside users.

6. **Start the background job.** In the Apps Script editor, choose `setupTriggers` from the function menu next to **Run**, click **Run**, and approve the permissions. Without it, submissions save but never get a BRYC ID or reach MASTER.

**Changing how often it runs:** near a deadline you may want faster updates. In `Code.gs`, change `processEveryMinutes` (Google allows 1, 5, 10, 15, or 30), save, and run `setupTriggers` again.

**Updating later:** paste the new code, then go to **Deploy → Manage deployments → pencil icon → Version: New version → Deploy**. The URL stays the same.

If a submission can't be processed, its BRYC ID cell says **NEEDS REVIEW**. Fix the row, clear that cell, and the next run picks it up (or use **RAM HQ → Process new submissions now**).

The old `onFormSubmit` trigger can stay. It does nothing unless a Google Form is linked to one of the raw tabs.

## Family portal

Families create an account at `#account`, enter their household once, and start an application for each student. Drafts save as they type. After submitting, they see the status in their portal and get an email at each step.

**How a student moves through it**

| Stage | What sets it | Family sees | Email |
| --- | --- | --- | --- |
| Started | Family saves a draft | Application started | None |
| Submitted | Family submits | Application received | "We received {name}'s BRYC application" |
| Under review | You set Application Status to Under review | Under review | "{name}'s application is under review" |
| Decision | You check **Decision Released** in MASTER | The decision (LISTS → Family Sees) | "A decision is ready". It never states the decision; they read it in the portal. |
| Next steps | Decision is Admitted | Onboarding, transportation, and income verification (only if Income Verification Required = Yes) | "One more step: income verification" when it's required |

**Emails go out right away.** A decision, review, or income request email sends the moment you change Decision, Decision Released, Application Status, or Income Verification Required in MASTER. (This needs the edit trigger that `setupTriggers` installs; run it once after updating the script.) Every portal form sends a confirmation the moment it's submitted, and the interest form's thank-you sends on arrival. The 15-minute background job is now only a backup. If a family already finished onboarding before the decision email went out, that email is skipped.

Emails go to the account email, the household guardian email, and the guardian email on the application (no duplicates). They're sent from your account as **BRYC Admissions** with replies going to admissions@thebryc.org. Each one is logged in **EMAIL_LOG**; **Family Notified** in MASTER records the last one sent, so nothing is sent twice. Status emails go out with the 15-minute background job.

**Follow-up forms** are switched on in `Portal.gs` under `PORTAL.tasks`. Income verification is on. Onboarding and transportation are built but set to `open: false` until their questions are final; families see "Opens soon." To open one, change it to `open: true`, save, and deploy a new version. If a family declines admission in onboarding, MASTER's Decision becomes Declined automatically.

**Income verification is once per household.** Families see "Verify household income" when **Income Verification Required** is Yes in MASTER. One request email goes to the household, one submission covers every student who needs it (listed in the **Students** column on INCOME_RAW), and a review updates every sibling in MASTER. The fee is one per household: it sits on the row of the student whose form was submitted, and siblings show Fee Status "Household fee on PY28-...." Their parent/guardian contact is prefilled to confirm. They pick a document (IRS Form 1040 is preferred) and get upload instructions for that document. Families never see a fee. Documents stay in the private income folder; nothing is deleted.

To review, open INCOME_RAW and fill in the student's row:
- **Verified AGI**, then **Verification Result** = Verified. The script fills in Verified By, Verified Date, and **Participation Fee** (under $110,000: $0; $110,000–$160,000: $250; $160,001–$210,000: $350; $210,001 and up: $500). Type a different fee in Participation Fee first to override the scale. MASTER gets Income Verification Status = Verified, Participation Fee, and **Fee Status**. A $0 family gets a "verification is complete" email. A family with a fee gets no automatic email: Fee Status is "To confirm" and Next Action is "Confirm Participation Fee." After you talk with them, change Fee Status (for example Confirmed, Paid, or Waived) and the Next Action clears.
- **Verification Result** = Needs follow-up, plus a **Note to Family**. The family gets your note by email, and the form reopens in their portal. Their new upload is saved as a new row.
**Family Notified** on INCOME_RAW records what was sent, so nothing is sent twice. These run the moment you edit (the same trigger as MASTER) and again with the 15-minute job.

**Transportation opens after onboarding.** It starts from the onboarding answers (student, grade, school, parent/guardian contact), so families confirm those and then say whether their student will ride. Riders read the rules and the Authorization to Transport (dated for their program year, e.g. August 1, 2027 – July 31, 2028), agree, and sign. The **Transportation Route (From PY27)** column on the SCHOOLS tab (Yes/No) controls which schools show "BRYC runs a route from your school." Every school can request transportation; one without a route is logged as a request. TRANSPORTATION_RAW gets the answers plus **School Has Route** and **Authorization Period**, and MASTER's **Transportation** column shows "Riding from …", "Requested route from …", or "Not riding."

**Onboarding is six short steps** (Accept, Student, Home and school, Family, Health, Sign), like the application. School district and parish come from the **SCHOOLS** tab in RAM HQ (School, School District, School Parish). Add or fix a school there and the form uses it on the next load, no code change. A school that isn't on the tab asks the family for its district and parish.

**Onboarding starts from what we already know.** When the form opens, it fills in the student, address, school, parents/guardians, language, and income range from the household and the application. Each of those sections shows as a short summary with an Edit button, so families only read and confirm it. A section opens on its own if a required answer is missing. New questions (birthday, T-shirt size, health, permissions, signature) are the only ones left blank. ONBOARDING_RAW gets every answer, plus **Changed From Application**, which lists the columns the family corrected or filled in so staff know what to update in MASTER. Missing ONBOARDING_RAW columns are added automatically the first time a family submits.

**Open program years** come from the application dates in `Portal.gs`. See [Application dates](#application-dates).

### Student-started applications

At sign-up, people choose **I'm a student** or **I'm a parent/guardian**. Parent/guardian accounts work as described above.

1. **The student fills in their part:** Student information, Academic records (with their report card), and Get to know you (the three short responses, the certification, and their signature). It saves as they go.
2. **Step 4 asks only for their parent/guardian's name and email.** **Send to my parent/guardian** uploads their documents to the upload folder and emails the parent/guardian a link ("Riley started a BRYC application and needs you to finish it"). The student can keep making changes, or resend to a different email (up to five sends in all, set by `maxInvites`), until the parent/guardian opens it.
3. **The parent/guardian opens the link and signs in or creates an account with that same email.** Opening the link proves it's their inbox, so they don't need the separate confirmation email. Without the link, they can open it from the invitation card in their portal once their email is confirmed. Signing in with a different email is refused.
4. **They add their household information, review, sign, and submit.** They can change anything except the three short responses, the certification, and the student's signature. Those stay read-only, and RAM HQ always records the student's version. The report card the student sent counts as attached.
5. **Only a parent/guardian can submit.** The family gets the usual confirmation, and the student gets an email saying it was submitted.

The application then appears in the parent/guardian's household like any other, and decisions and next steps go to the parent/guardian. The student's portal shows where it stands: Your part, Sent to parent/guardian, Parent/guardian finishing, Submitted.

**Columns added automatically:** PORTAL_DRAFTS gets **Started By** (Student or Parent/guardian), **Student Account UID/Email**, **Invite First Name/Last Name/Email**, **Invite Token** (stored only as a hash), **Invite Sent At**, **Invites Sent**, **Guardian Accepted At**, and **Saved Uploads**. Invitation cards in the portal only appear for a confirmed email, so signing up with someone else's address reveals nothing. HOUSEHOLDS gets **Email Confirmed By Invite**. Every invitation is logged in EMAIL_LOG.

### Unfinished applications

Unsubmitted applications are kept until **July 31 of the school year they are for** (a 2026–2027 application until July 31, 2027), then the background job deletes the PORTAL_DRAFTS row and moves any documents a student sent with it to the Drive trash. It checks once a day. Submitted applications are never deleted. To change the date, edit `draftsKeptUntil` in `Portal.gs`. The FAQ tells families the same thing.

### Portal setup (one time)

1. **Firebase sign-in.** In the [Firebase console](https://console.firebase.google.com/) for `bryc-recruitment`, go to **Authentication → Sign-in method**, add **Email/Password**, and turn it on (leave "Email link" off). Then go to **Authentication → Settings → Authorized domains** and make sure `thebryc.github.io` is listed.
2. **Email sender name (optional).** In **Authentication → Templates**, edit the email verification and password reset templates. Set the sender name to BRYC Admissions and the reply-to to admissions@thebryc.org.
3. **Add Portal.gs.** In Apps Script, click **+ → Script**, name it `Portal`, paste in `Portal.gs`, and save. Replace `Code.gs` with the new version too.
4. **Income documents folder (recommended).** Create a Drive folder for income documents that only you and approved staff can open. Add its ID as the script property `INCOME_FOLDER_ID`. Without it, income documents go to the regular upload folder.
5. **List the script's permissions.** In Apps Script, open **Project Settings** (gear icon) and check **Show "appsscript.json" manifest file in editor**. Open `appsscript.json` and make sure it has this `oauthScopes` list (keep the other settings as they are):

   ```json
   "oauthScopes": [
     "https://www.googleapis.com/auth/spreadsheets",
     "https://www.googleapis.com/auth/drive",
     "https://www.googleapis.com/auth/script.external_request",
     "https://www.googleapis.com/auth/script.send_mail",
     "https://www.googleapis.com/auth/script.scriptapp",
     "https://www.googleapis.com/auth/script.container.ui",
     "https://www.googleapis.com/auth/datastore",
     "https://www.googleapis.com/auth/documents",
     "https://www.googleapis.com/auth/presentations"
   ],
   ```

   Then run any function from the editor and approve every permission Google lists. Without `script.external_request`, every portal request fails with "Something went wrong on our end," and the execution log says *You do not have permission to call UrlFetchApp.fetch*.
6. **Deploy a new version.** **Deploy → Manage deployments → pencil → Version: New version → Deploy.** Google will ask you to approve two new permissions: sending email as you, and connecting to an external service (that's the sign-in check). The URL stays the same.

## RAM Workspace (team)

The RAM Workspace is the team side of the site, at **Team sign-in** in the footer (`#staff`). It reads and updates RAM HQ through `Staff.gs`. Families and students signed into their portal don't see the Team sign-in link.

**Who can sign in.** The team signs in with their `@thebryc.org` Google account. RAM HQ then checks the **TEAM** tab on every request (the tab was called STAFF before; either name works):

| Email | Name | Role | Active |
| --- | --- | --- | --- |
| forrest@thebryc.org | Forrest Middlebrook | Admin | ☑ |

- **To add someone,** add a row with their `@thebryc.org` email, their name, and a role, then check **Active**. They can sign in right away.
- **To remove access,** uncheck **Active**. They're turned away on their next click.
- **Roles:** **Team** (or Staff, the earlier name) and **Admin** can update Application Status, Next Action, RAM Notes, and a student's campus, add schools and school contacts, and log touchpoints. Only **Admins** can set a **Decision**, check **Decision Released** (because releasing a decision emails the family), and set the recruitment goals.

Google sign-in alone shows no records. An account that isn't Active on the TEAM tab sees only the sign-in screen.

**What's in it:** every student and school name opens that record.
- **Recruitment Overview:**
  - **Recruitment funnel** for this RAM HQ's year (PY28 = 2027–2028), by grade, with a switch for All campuses, Downtown, and Airline:
    - **Capacity** (seats at each campus) and **Returning** Fellows, which Admins enter with **Set goals** / **Edit goals**. They're saved on the **GOALS** tab, one row per grade. The **goal** for new students is seats minus returning Fellows.
    - **Pipeline:** Prospects (everyone referred, who asked for info, or who applied), Applied, and Admitted.
    - **Outcome:** Onboarded, **Apps needed** (goal minus applied), and **Onboarding complete** (onboarded ÷ goal).
    - A **Where we are** graph shows each stage against the goal, for all grades or the grade you click.
    - **Grades** are for the recruitment year: an application's grade for its school year, or for referrals and Get more info forms, the current grade moved ahead to 2027–2028. Students who applied for another school year aren't counted.
    - **Campus** comes from the student's school (the BRYC Campus column on SCHOOLS), unless it's set on the student's record (a **BRYC Campus** column MASTER gets the first time). Students without a campus count only under All campuses.
  - **2026–2027 (in session):** a switch above the funnel shows the school year in session, live from the **PY27 BRYC Fellowship** sheet (Master Fellow List). It shows each grade's seats, returning and new Fellows now, the new-student goal (seats minus returning) and how much of it is met, open seats, and 2026–2027 applications that came through the new site. Admins set seats with **Set seats** (saved on GOALS as PY27). Dismissed Fellows come off the Master Fellow List, so they drop off here on the next load (the sheet is read at most every two minutes). Each summer, point `STAFF.inSession` in `Staff.gs` at the new year's Fellowship sheet.
  - Live counts, where students stand (click a status to see those students), top follow-ups, and recent activity.
- **Prospects & Referrals:** students who were referred or filled out Get more info and haven't applied yet, with who referred them.
- **Applications:** everyone who has applied, including students who later became Fellows. Filter by status, decision (including "decided, not released"), grade, and school year. Check applications (or check all shown) to set their **Application Status** at once. Admins can also set a **Decision** for them (not released yet) and then **Release decisions** (only those with a decision). Each works like changing one student: Decision Date fills in, status recalculates, and families get the same emails ("under review," "a decision is ready," next steps for admitted families). Up to 500 at a time.
- **Fellows:** students who finished onboarding (Current RAM Status of Matriculating or RAM Complete), with their grade and income verification status. Filter by status, grade, and school year.
- **Sidebar shortcuts:** Overview lists the recruitment years, Applications and Fellows list each grade, and Follow-ups lists each progress. Each sets the same filter as the page.
- **Opening a student** shows contact information, their timeline, the full application (short responses and a link to their report card), the emails sent to the family, and every change made from the workspace.
- **Follow-ups:** each Next Action, plus school follow-ups from SCHOOL_TOUCHPOINTS, each marked **Needs follow-up**, **In progress**, or **Complete** (filter by progress on the page or in the sidebar). A student's progress is saved in MASTER (Follow-up Status, Follow-up For, Follow-up Updated, added the first time) and belongs to that next step: when the next step changes, the new one needs follow-up and the completed one stays listed as Complete. A next step someone typed is cleared when it's complete, so the automatic one takes over. School follow-ups save Follow-up Status on SCHOOL_TOUCHPOINTS and check Follow-up Done when complete.
- **Schools:** every school on the SCHOOLS tab, with its contacts and touchpoints.
  - **+ Add a school** adds a row to SCHOOLS with the next School ID and the same summary formulas as the other schools. The new school also appears in the school list families see on the forms, right away.
  - Add a contact (one primary per school; IDs CON-0001 and up), or log a touchpoint with an optional next step and follow-up date (IDs TP-0001 and up). These are written to SCHOOL_CONTACTS and SCHOOL_TOUCHPOINTS, so the SCHOOLS summary columns update on their own.

**Changes work like editing MASTER by hand.** Setting a decision fills in Decision Date. Current RAM Status and Next Action recalculate, and the same family emails go out. For example, releasing a decision sends "A decision is ready." Every change is logged on the **STAFF_LOG** tab (time, who, record, field, old and new value), which is created the first time it's needed. A student's log also shows in their record.

**One-time setup:** in the Firebase console, **Authentication → Sign-in method**, make sure **Google** is turned on, and keep `thebryc.github.io` under **Authorized domains**. For instant loading, also set up the [Firebase copy](#fast-loading-firebase-copy).

## Fast loading (Firebase copy)

Apps Script takes a few seconds to answer, especially the first request after a quiet stretch. So RAM HQ keeps a copy of what each screen shows in **Firestore** (Firebase project `bryc-recruitment`), and the site opens from that copy in a fraction of a second:

- **Families** see their portal (household, students, statuses, decisions, next steps) right after signing in. Opening an application waits a moment for RAM HQ, because saved answers are never copied.
- **Staff** see the whole workspace right after Google sign-in, and a student's record or a school opens instantly. The sidebar says *Copy from 3:40 PM · checking RAM HQ…* until RAM HQ answers, then *Loaded 3:41 PM*.

RAM HQ is still the record. Every save goes to RAM HQ first, and each page refreshes from RAM HQ a few seconds after it opens, so nobody works from an old copy.

**How the copy stays current**
- A family or staff change updates it the moment it's saved.
- An edit typed into MASTER, TEAM, GOALS, SCHOOLS, SCHOOL_CONTACTS, or SCHOOL_TOUCHPOINTS updates it right away (the same edit trigger that sends status emails).
- A text sent or received updates the inbox copy (`workspace/texts`) right away. The workspace follows that document, so replies appear on any page without refreshing. If it can't, the Texts page checks RAM HQ every 45 seconds instead.
- The 15-minute background job checks everything and writes only what changed. Once a day it deletes copies of anything removed from RAM HQ.
- If Firebase can't be reached, nothing breaks. Pages load straight from RAM HQ, just slower, and the next run catches up.

**Who can read it** (`firestore.rules`): each family account can read only its own portal copy. The workspace copy is readable only by a confirmed `@thebryc.org` Google account that is Active on the TEAM tab. Removing someone from TEAM (or unchecking Active) removes their access to the copy too. The list of school names is public, so the forms can show it. No browser can write or delete anything; only this script can.

**What's in it:** what the portal and workspace display. That includes household contact information, text conversations with families, student records, and submitted applications (short responses and links to uploaded files, which still require Drive access to open). Draft answers and student invitations are not copied. Firestore encrypts stored data.

### Firebase copy setup (one time, about 10 minutes)

1. **Check that Firestore is on.** In the [Firebase console](https://console.firebase.google.com/), open `bryc-recruitment` → **Build → Firestore Database**. If it shows a **Data** tab, it's on. If it shows **Create database**, click it, choose **Start in production mode**, pick a US location (for example `us-central1`), and create it.
2. **Publish the security rules.** On the same page, open the **Rules** tab, replace everything with the contents of `firestore.rules` from the repository, and click **Publish**. Do this before step 5, so nothing is ever readable without these rules.
3. **Add the script.** In Apps Script, add a file named `Firebase` (**+ → Script**) and paste in `Firebase.gs`. Paste the new `Code.gs`, `Portal.gs`, and `Staff.gs` too.
4. **Add the permission.** In `appsscript.json`, add `"https://www.googleapis.com/auth/datastore"` to `oauthScopes` (see step 5 of [Portal setup](#portal-setup-one-time)).
5. **Test the connection.** Reload RAM HQ and choose **RAM HQ → Check Firebase connection**. Approve the new permission when Google asks. It should say *Firebase is connected* and how many records it copied. If it can't connect, the message lists what to check. The usual fix is making sure `forrest@thebryc.org` is an **Owner** or **Editor** of the project (Firebase console → gear icon → **Users and permissions**).
6. **Deploy a new version.** **Deploy → Manage deployments → pencil → Version: New version → Deploy.**

The old demo collections (`ramSandbox` and the earlier `staffAccess` entries named by user ID) aren't used. The new rules block them, and they can be deleted from the **Data** tab.

The script writes as the account that owns it. If that ever can't work (for example, the owner leaves BRYC), create a service account in Google Cloud with the **Cloud Datastore User** role, download a JSON key, and paste the whole key into the script property `FIREBASE_SERVICE_ACCOUNT`. The script uses it instead.

**Free tier:** the free plan allows 50,000 reads and 20,000 writes a day. A sign-in costs one to three reads. Writes happen only when something changes, plus one full rewrite every six hours (one write per household and student). BRYC's volume stays well inside both.

## Application dates

Each school year opens and closes on its own dates, set in `PORTAL.applicationWindows` near the top of `Portal.gs`:

```js
applicationWindows: [
  { year: '2026-2027', opens: '2026-08-01', closes: '2027-01-22' },
  { year: '2027-2028', opens: '2027-02-01', closes: '2027-06-15', seniorsClose: '2027-04-30' }
],
```

- Dates are whole days in Central time. `closes` and `seniorsClose` are the last day to submit.
- `seniorsClose` is the last day for students who will be in 12th grade that year. After it, 12th grade shows as closed on the application.
- When no year is open, the Apply page says applications are closed and gives the next opening date.
- The server enforces the dates too, so an application can't be submitted after a deadline, even from a page left open.

**Each year:** add the next school year's row, update the "Key dates" on the home page and in the FAQs (`index.html`), and update the dates under the hero buttons (`data-dates` in `index.html`; each set shows through its `until` date). Then paste Portal.gs and deploy a new version.

## Get more info (interest form)

The interest form has its own page (`#inquire`) and needs no account. Students or parents can fill it out. Only the student's name, school, grade, and how they heard about BRYC are required, plus at least one phone number or email for the student or a parent or guardian. Guardian details are optional because younger students often don't know them.

When an interest form is processed (usually within a minute or so), the family gets a "Thanks for your interest in BRYC" email at the student and guardian emails they gave. It's logged in EMAIL_LOG.

**Information sheet:** in Apps Script, open **Project Settings → Script Properties** and add `INFO_SHEET_URL` with a link to the sheet. A Google Drive file shared as "Anyone with the link can view" works, and so does a page on thebryc.org. The email's button then opens the sheet. To change the sheet later, update the property; no code change or new deployment is needed. Without the property, the email points families to the application instead.

## Texting (Twilio)

The team can text a student's household from their record in the RAM Workspace. Each person gets their own text (never a group thread), and replies show on the record.

**Texts inbox.** The **Texts** page in the RAM Workspace works like a texting app: one conversation per phone number, newest first, with chat bubbles, search, and a **Needs reply** filter (a family's last text wasn't answered yet; STOP, START, and phone reactions like *Loved "…"* don't count). The pencil button starts a new conversation with anyone who agreed to texts. Each conversation links to the student's record, and each record links back to its conversations. New replies appear on their own. Sending follows the same rules as texting from a record.

**Who can be texted.** Only numbers whose family checked the optional texting box. It's on every family form that asks for a phone number: **Get more info**, the **application**, the portal's **household** form, and the **onboarding**, **income verification**, and **transportation** forms. One box per form covers the phone numbers on it. Checking it sets **Text Consent** = Yes and **Text Consent Date** on MASTER (added automatically). On the household form it covers every student in the household, opens already checked once they've agreed, and unchecking it there sets Text Consent to No. Leaving it unchecked on any other form doesn't take back consent given earlier. A referral can't opt a family in, because the family didn't give the number themselves: ask them to fill out Get more info. A number that replies **STOP** (or UNSUBSCRIBE, CANCEL, END, QUIT) can't be texted until it replies **START**. The record shows each person and why they can't be texted.

**Group texts.** Pencil → **Start a group text** makes one shared thread with a student and their parents/guardians (Twilio Conversations, sent as group messages). Everyone sees each other's number and every reply, so a group is always one family, with 2 to 9 people who agreed to texts. The same people keep one group. Replies in a group are filed in the group, never in the person's private conversation: Twilio forwards them to the same webhook, and RAM HQ checks each one against Twilio's record of the group. The background job also picks up any reply that didn't arrive. Someone who replies STOP is opted out of all BRYC texts; the group shows a note and continues with the rest. If anyone still in it loses texting consent, the group can't be texted. No Twilio settings are needed: leave **Handle Inbound Messages with Conversations** and autocreation off.

**Sending.** A text shows in the conversation the moment you click Send, marked *Sending…* until RAM HQ and Twilio answer. If the connection drops, **Try again** can't send it twice: RAM HQ recognizes the same text (`sendId`).

**Welcome text.** Each number that agrees gets one text, sent by the background job (usually within a minute or so) between 8 am and 8 pm: *"BRYC: Thanks for signing up for updates from Baton Rouge Youth Coalition. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out."* It's logged in SMS_LOG with Staff = "Automatic: opt-in confirmation" and never sent twice to the same number. The first run after setup sends it to everyone who agreed before Twilio was connected (up to 50 per run).

**Limits.** Texts go out only from 8 am to 8 pm Central, up to 480 characters (about three texts' worth), and at most 400 a day from RAM HQ. Any active team member can text.

**What's logged.** **SMS_LOG** has every text sent and received: time, student, household, who, phone, message, status, and the staff member who sent it. **SMS_OPTOUTS** has one row per number that replied STOP or START. **SMS_GROUPS** has one row per group text, and the **Group** column in SMS_LOG says which texts were in one. These tabs are created the first time they're needed.

### Texting setup (one time, about 10 minutes, after Twilio approves your registration)

1. **Twilio Messaging Service.** In the Twilio console, go to **Messaging → Services**. Use the service your 10DLC campaign created (or create one) and make sure your 225 number is in its **Sender Pool**. Copy its **Service SID** (starts with `MG`).
2. **Twilio account details.** On the Twilio console home page, copy the **Account SID** (starts with `AC`) and the **Auth Token**. Treat the Auth Token like a password: paste it only into Script Properties, never into a chat, email, or this repository.
3. **Script Properties.** In Apps Script, open **Project Settings** (gear icon). Under **Script Properties**, add:
   - `TWILIO_ACCOUNT_SID`
   - `TWILIO_AUTH_TOKEN`
   - `TWILIO_MESSAGING_SERVICE_SID`
4. **Add `Texting.gs`** (**+ → Script**, name it `Texting`) and paste in the file. Paste the new `Code.gs`, `Portal.gs`, and `Staff.gs` too.
5. **Make the reply address.** Choose `setupTexting` from the function menu, click **Run**, and open **Execution log**. It prints an address with `/exec?twilio=...` in it (never `/dev`, which Twilio can't open). It's private: anyone with it could try to post replies, so keep it out of chats and the repository.
6. **Send replies to RAM HQ.** In Twilio, open the Messaging Service → **Settings** (**Integration** in the older layout) → incoming messages → **Send a webhook**, paste that address as the **Request URL** (method **POST**), and save.
7. **Deploy a new version** (**Deploy → Manage deployments → pencil → Version: New version → Deploy**).
8. **Test.** Open your own test record in the RAM Workspace, text yourself, and reply. Your reply should appear on the record within a few seconds of refreshing it.

**HELP replies.** In Twilio, open the Messaging Service → **Opt-Out Management** and set the HELP reply to something like: *"BRYC Admissions: For help, email admissions@thebryc.org. Msg & data rates may apply. Reply STOP to opt out."*

**Privacy Policy and Texting Terms.** The texting box links to `privacy.html` and `texting-terms.html` on this site. They're drafts: have BRYC leadership review them before submitting the Twilio campaign, and keep them in step with what BRYC actually does.

**How replies are checked.** Twilio sends each reply to the private address. RAM HQ then reads that message back from Twilio with BRYC's own Account SID and Auth Token before saving it, so a forged request can't add a message. Twilio's own STOP handling (Messaging Service → **Opt-Out Management**) stays on; RAM HQ follows the same keywords.

## Season plan (Planning)

The RAM Workspace's **Planning** page is the season plan: **This week** (each person's tasks, with a box to check off, and the next checkpoint), **Weekly plan** (every week, December through June), and **Strategy** (targets, key dates, roles, school visits, contact card data, the site checklist, month by month, the weekly check-in, open decisions). **Slides** shows the slide deck itself, one slide at a time, with every piece of the plan on that slide listed beside it to edit. The deck shows for anyone signed in to their BRYC Google account who has view access to it (share the deck with the team as Viewer); Safari often blocks it, so **Open in Google Slides** is there too. Layout, colors, and new slides are changed in Google Slides. Any active team member can edit. Click any text, change it, and **Save**.

**Where edits go.** RAM HQ keeps the plan on the **PLAN** tab, one row per piece of text. Each save is also written into the **plan doc** (the same table cell or bullet) and, where the same words are on a slide, into the **slide deck**. When the slide has a shorter version than the doc (for example "100%" on the slide and "100% of goal" in the doc), the editor shows a second box, **On the slide**. Key dates, role titles, and the January 8 checklist are only on the slides, so editing them changes only the deck. Checked-off tasks are kept on **PLAN_DONE** and don't change the doc.

**Edit on the site, not in the files.** Before writing, RAM HQ checks that the doc or slide still says what the site last saw. If someone changed it by hand, the edit is saved on the site only and the workspace says so. To start over from the files, run `reimportPlanning` (this replaces PLAN; checkmarks stay).

**Adding rows.** The site edits what's already in the plan. To add a week, a bullet, or a key date, add it in the doc (or deck) and run `reimportPlanning`.

### Season plan setup (one time, about 5 minutes)

1. **Add `Planning.gs`** (**+ → Script**, name it `Planning`) and paste in the file. Paste the new `Staff.gs` too.
2. **Add the permissions.** In `appsscript.json`, add `"https://www.googleapis.com/auth/documents"` and `"https://www.googleapis.com/auth/presentations"` to `oauthScopes` (see step 5 of [Portal setup](#portal-setup-one-time)). Without them, `setupPlanning` stops with *Specified permissions are not sufficient to call DocumentApp.openById*.
3. **Add two Script Properties** (**Project Settings → Script properties**): `PLAN_DOC_ID` and `PLAN_DECK_ID`. Each is the long ID in the file's link, between `/d/` and `/edit`.
4. **Run `setupPlanning`** from the editor (pick it in the function list, then **Run**). Google asks to allow access to Docs and Slides the first time; allow it. The log says how many pieces of the plan it read and lists anything it couldn't match.
5. **Deploy a new version** (**Deploy → Manage deployments → Edit → New version**).

## Tests

`test/code.test.mjs`, `test/portal.test.mjs`, `test/student.test.mjs`, `test/staff.test.mjs`, `test/firebase.test.mjs`, `test/texting.test.mjs`, and `test/planning.test.mjs` run the scripts against an in-memory copy of RAM HQ's headers (Firestore, Twilio, and the plan doc and deck are faked too):

```
cd apps-script/test && node --test
```

`tests/e2e` runs the full family journey in a browser against the same in-memory sheets. See its README.

`tests/rules.test.mjs` checks `firestore.rules` in the Firestore emulator (needs Java): `cd tests && npm ci && npm test`.
