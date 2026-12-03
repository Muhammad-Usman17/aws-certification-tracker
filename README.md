# AWS Certification Tracker

A small, self-hostable app for tracking AWS certifications across a team. Managers assign certifications to team members; members update their own progress; anyone can export a CSV for leadership.

- **Managers**: assign, edit deadlines, delete, see everyone, export CSV.
- **Team members**: see only their own certifications; update status, exam date, notes.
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
4. Add managers: in the Firestore console create a collection `managers` with one document per manager, where the **document ID is their lowercase email**.
5. Share the hosting URL. Only verified accounts from `ALLOWED_DOMAIN` can sign in, and each person sees only assignments addressed to their email. If sign-in is blocked, add your Hosting domain under Authentication → Settings → Authorized domains.

Every change (assign, edit, delete) is also recorded in an append-only `history` collection that managers can view in the app.

## Local preview
`npm run serve` (generates config, then serves `public/`).

## License
MIT
