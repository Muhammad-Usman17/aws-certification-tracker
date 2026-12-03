// Generates public/firebase-config.js and firestore.rules from .env (templates are committed, outputs are not).
import { readFileSync, writeFileSync, existsSync } from "node:fs";

if (!existsSync(".env")) { console.error("Missing .env. Run: cp .env.example .env  and fill it in."); process.exit(1); }
const env = Object.fromEntries(
  readFileSync(".env", "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; })
);
const need = ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "FIREBASE_APP_ID", "ALLOWED_DOMAIN"];
const missing = need.filter((k) => !env[k] || /YOUR_/.test(env[k]));
if (missing.length) { console.error("Set these in .env: " + missing.join(", ")); process.exit(1); }
env.DEFAULT_DEADLINE ||= "2027-02-28";
if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(env.ALLOWED_DOMAIN)) { console.error("ALLOWED_DOMAIN must look like example.com"); process.exit(1); }
env.ALLOWED_DOMAIN_ESCAPED = env.ALLOWED_DOMAIN.replace(/\./g, "\\\\.");

const fill = (t) => t.replace(/__([A-Z_]+)__/g, (m, k) => env[k] ?? m);
writeFileSync("public/firebase-config.js", fill(readFileSync("public/firebase-config.template.js", "utf8")));
writeFileSync("firestore.rules", fill(readFileSync("firestore.rules.template", "utf8")));
console.log(`Generated public/firebase-config.js and firestore.rules for @${env.ALLOWED_DOMAIN}`);
