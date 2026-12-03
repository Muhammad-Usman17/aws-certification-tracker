import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, writeBatch, query, where, orderBy, limit, onSnapshot, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ALLOWED_DOMAIN, DEFAULT_DEADLINE } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const STATUSES = ["Not Started", "Studying", "Exam Scheduled", "Passed", "Failed", "On Hold"];
const COLORS = {
  "Not Started": "#e5e7eb", "Studying": "#dbeafe", "Exam Scheduled": "#fef3c7",
  "Passed": "#d1fae5", "Failed": "#fee2e2", "On Hold": "#ede9fe",
};
const DONE = ["Passed", "Failed"];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let user = null, isManager = false, items = [], unsub = null, histUnsub = null;

$("signin").onclick = () => {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ hd: ALLOWED_DOMAIN }); // hint only; rules enforce the domain
  signInWithPopup(auth, provider).catch((e) => ($("loginerror").textContent = e.message));
};
$("signout").onclick = () => signOut(auth);

onAuthStateChanged(auth, async (u) => {
  user = u;
  if (unsub) { unsub(); unsub = null; }
  if (histUnsub) { histUnsub(); histUnsub = null; }
  $("login").hidden = !!u;
  $("app").hidden = !u;
  $("userbox").hidden = !u;
  if (!u) return;
  const email = u.email.toLowerCase();
  if (!email.endsWith("@" + ALLOWED_DOMAIN.toLowerCase())) {
    $("loginerror").textContent = `Please sign in with a @${ALLOWED_DOMAIN} account.`;
    signOut(auth);
    return;
  }
  // Managers are documents in the `managers` collection, keyed by lowercase email.
  isManager = (await getDoc(doc(db, "managers", email)).catch(() => null))?.exists() ?? false;
  if (user !== u) return;
  $("userinfo").textContent = `${u.displayName || email} · ${isManager ? "Manager" : "Team member"}`;
  $("assignForm").hidden = !isManager;
  $("historyBtn").hidden = !isManager;
  $("history").hidden = true;
  $("listTitle").textContent = isManager ? "All certifications" : "My certifications";
  const base = collection(db, "assignments");
  const q = isManager ? base : query(base, where("assigneeEmail", "==", email));
  unsub = onSnapshot(q, (snap) => {
    items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, (e) => ($("rows").innerHTML = `<tr><td colspan="8" class="error">${esc(e.message)}</td></tr>`));
});

// ---- helpers
const me = () => user.email.toLowerCase();
// Every change is also written to the top-level `history` collection (append-only; survives deletes).
function logChange(batch, it, assignmentId, field, from, to) {
  batch.set(doc(collection(db, "history")), {
    assignmentId, cert: it.cert, assigneeEmail: it.assigneeEmail,
    field, from: String(from), to: String(to), by: me(), at: serverTimestamp(),
  });
}
const daysBetween = (iso) => {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - t) / 86400000);
};
const fmtDate = (iso) => (iso ? new Date(iso + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const daysLabel = (it) => {
  if (DONE.includes(it.status)) return "";
  const n = daysBetween(it.deadline);
  if (n === null) return "";
  return n < 0 ? `${-n} day${n === -1 ? "" : "s"} overdue` : n === 0 ? "Due today" : `${n} day${n === 1 ? "" : "s"}`;
};
const daysClass = (it) => {
  if (DONE.includes(it.status)) return "";
  const n = daysBetween(it.deadline);
  return n === null ? "" : n < 0 ? "late" : n <= 14 ? "warn" : "ok";
};

// ---- render
$("filterStatus").innerHTML += STATUSES.map((s) => `<option>${s}</option>`).join("");
$("filterStatus").onchange = render;

function render() {
  const f = $("filterStatus").value;
  const list = items
    .filter((i) => !f || i.status === f)
    .sort((a, b) => (a.deadline || "").localeCompare(b.deadline || "") || a.assigneeName.localeCompare(b.assigneeName));

  $("summary").innerHTML =
    `<div class="stat"><b>${items.length}</b><span>Total</span></div>` +
    STATUSES.map((s) => `<div class="stat"><b>${items.filter((i) => i.status === s).length}</b><span>${s}</span></div>`).join("");

  $("empty").hidden = list.length > 0;
  $("rows").innerHTML = list.map((it) => {
    const mine = user.email.toLowerCase() === it.assigneeEmail;
    const canEdit = mine || isManager;
    const dis = canEdit ? "" : "disabled";
    const examDays = it.status === "Exam Scheduled" ? daysBetween(it.examDate) : null;
    return `<tr data-id="${it.id}">
      <td>${esc(it.assigneeName)}<div class="sub">${esc(it.assigneeEmail)}</div></td>
      <td>${esc(it.cert)}</td>
      <td><select data-f="status" ${dis} style="background:${COLORS[it.status]}">${STATUSES.map((s) => `<option ${s === it.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
      <td><input type="date" data-f="examDate" value="${esc(it.examDate || "")}" ${dis} />${examDays !== null ? `<div class="sub">${examDays >= 0 ? `in ${examDays}d` : `${-examDays}d ago`}</div>` : ""}</td>
      <td>${isManager ? `<input type="date" data-f="deadline" value="${esc(it.deadline)}" />` : fmtDate(it.deadline)}</td>
      <td class="days ${daysClass(it)}">${daysLabel(it)}</td>
      <td class="notes"><input data-f="notes" value="${esc(it.notes || "")}" placeholder="Notes" ${dis} /></td>
      <td>${isManager ? `<button class="ghost danger" data-del>Delete</button>` : ""}</td>
    </tr>`;
  }).join("");
}

// ---- inline edits (members: status/examDate/notes; managers: also deadline)
$("rows").addEventListener("change", (e) => {
  const f = e.target.dataset.f;
  if (!f) return;
  const id = e.target.closest("tr").dataset.id;
  const it = items.find((i) => i.id === id);
  const to = e.target.value;
  if ((it[f] ?? "") === to) return;
  const batch = writeBatch(db);
  batch.update(doc(db, "assignments", id), { [f]: to, updatedAt: serverTimestamp(), updatedBy: me() });
  logChange(batch, it, id, f, it[f] ?? "", to);
  batch.commit().catch((err) => { alert("Update failed: " + err.message); render(); });
});
$("rows").addEventListener("click", (e) => {
  if (!e.target.matches("[data-del]")) return;
  const id = e.target.closest("tr").dataset.id;
  const it = items.find((i) => i.id === id);
  if (!confirm(`Delete "${it.cert}" for ${it.assigneeName}?`)) return;
  const batch = writeBatch(db);
  batch.delete(doc(db, "assignments", id));
  logChange(batch, it, id, "deleted", "", "");
  batch.commit().catch((err) => alert(err.message));
});

// ---- assign
const form = $("assignForm");
form.deadline.value = DEFAULT_DEADLINE;
form.onsubmit = async (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(form));
  try {
    const batch = writeBatch(db);
    const ref = doc(collection(db, "assignments"));
    batch.set(ref, {
      cert: v.cert.trim(),
      assigneeEmail: v.email.trim().toLowerCase(),
      assigneeName: v.name.trim(),
      deadline: v.deadline,
      status: "Not Started",
      examDate: "",
      notes: "",
      assignedBy: user.email.toLowerCase(),
      createdAt: serverTimestamp(),
    });
    logChange(batch, { cert: v.cert.trim(), assigneeEmail: v.email.trim().toLowerCase() }, ref.id, "assigned", "", v.deadline);
    await batch.commit();
    form.cert.value = ""; form.email.value = ""; form.name.value = "";
  } catch (err) { alert("Could not assign: " + err.message); }
};

// ---- CSV export
$("export").onclick = () => {
  const cell = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const head = ["Employee", "Email", "Certification", "Status", "Exam Date", "Deadline", "Days Left", "Notes", "Assigned By"];
  const rows = items.map((i) => {
    const n = DONE.includes(i.status) ? "" : daysBetween(i.deadline);
    return [i.assigneeName, i.assigneeEmail, i.cert, i.status, i.examDate, i.deadline, n ?? "", i.notes, i.assignedBy];
  });
  const csv = [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
  a.download = `aws-certifications-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
};

// ---- history (managers only)
$("historyBtn").onclick = () => {
  const box = $("history");
  box.hidden = !box.hidden;
  if (box.hidden || histUnsub) return;
  histUnsub = onSnapshot(query(collection(db, "history"), orderBy("at", "desc"), limit(200)), (snap) => {
    $("historyRows").innerHTML = snap.docs.map((d) => d.data()).map((h) =>
      `<tr><td>${h.at ? h.at.toDate().toLocaleString() : "…"}</td><td>${esc(h.by)}</td><td>${esc(h.assigneeEmail)}</td><td>${esc(h.cert)}</td><td>${esc(h.field)}</td><td>${esc(h.from)}</td><td>${esc(h.to)}</td></tr>`).join("");
  });
};
