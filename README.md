# AWS Certification Tracker

A small, self-hostable app for tracking AWS certifications across a team. Managers assign certifications to team members; members update their own progress; anyone can export a CSV for leadership.

- **Admins**: see everyone's certifications, manage the org tree and other admins, export the full CSV (certifications and team).
- **Managers**: add or delete their own direct reports, assign certifications to themselves or direct reports, and see/edit everything below them (reports of reports included).
- **Team members**: see only their own certifications; update status, exam date, notes.
- Visibility follows the org tree stored in Firestore (`users` collection, with a precomputed `chain` of managers above each person), enforced by the security rules.
- **Statuses**: Not Started, Studying, Exam Scheduled, Passed, Failed, On Hold. Days left to the deadline are shown and colour-coded.
- **Shared data**: everything lives in Firestore with live sync, so all users see the same data. Edits write single fields, so concurrent edits to different fields never overwrite each other.

Stack: static HTML/JS + Firebase Auth (Google), Firestore, Hosting. No build step.

## Use it with your own Firebase project
1. Create a Firebase project. Enable **Authentication → Google** and create a **Firestore** database. Add a **Web app** and copy its config.
2. Configure through environment variables:
   ```
   cp .env.example .env
   # edit .env: Firebase config, ALLOWED_DOMAIN (your company email domain), DEFAULT_DEADLINE
   ```
   `npm run configure` generates `public/firebase-config.js` and `firestore.rules` from `.env` and the committed templates. Generated files and `.env` are git-ignored.
3. Deploy (runs configure, then hosting + Firestore rules):
   ```
   npx firebase-tools login
   npx firebase-tools use --add     # pick your project
   npm run deploy
   ```
4. The first admins are the comma-separated `ADMIN_EMAILS` in `.env`: each one's admin record is created automatically the first time they sign in. Admins can then add more admins and the org tree from the **Team** tab.
5. Share the hosting URL. Only verified accounts from `ALLOWED_DOMAIN` can sign in, and each person sees only assignments addressed to their email. If sign-in is blocked, add your Hosting domain under Authentication → Settings → Authorized domains.

Optional: set `FIREBASE_MEASUREMENT_ID` in `.env` to send page views and active-user stats to Google Analytics (leave empty to disable).

Every change (assign, edit, delete) is also recorded in an append-only `history` collection. Only admins can view it (History button on the Certifications tab).

## Local preview
`npm run serve` (generates config, then serves `public/`).

## License
MIT
