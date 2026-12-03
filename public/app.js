import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, writeBatch, query, where, orderBy, limit, onSnapshot, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ALLOWED_DOMAIN, ADMIN_EMAILS, DEFAULT_DEADLINE } from "./firebase-config.js";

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

// ---- dialogs (replace the browser's alert/confirm)
const dlg = $("dialog");
function showDialog(message, { confirmText = null, title = "" } = {}) {
  return new Promise((resolve) => {
    $("dialogTitle").textContent = title || (confirmText ? "Are you sure?" : "Notice");
    $("dialogMsg").textContent = message;
    $("dialogCancel").hidden = !confirmText;
    $("dialogOk").textContent = confirmText || "OK";
    $("dialogOk").className = confirmText ? "danger-solid" : "";
    dlg.onclose = () => resolve(dlg.returnValue === "ok");
    dlg.returnValue = "";
    dlg.showModal();
  });
}
const notify = (message) => showDialog(message);
const ask = (message, confirmText) => showDialog(message, { confirmText });

// ---- state
let user = null, me = "", isAdmin = false, myDoc = null;
let items = [], users = [], admins = [];
let subs = [], histUnsub = null, subUsers = [];
const canManage = () => isAdmin || myDoc?.isManager === true;
const nameOf = (e) => users.find((u) => u.email === e)?.name || e;

// ---- auth
$("signin").onclick = () => {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ hd: ALLOWED_DOMAIN }); // hint only; rules enforce the domain
  signInWithPopup(auth, provider).catch((e) => ($("loginerror").textContent = e.message));
};
$("signout").onclick = () => signOut(auth);

function cleanup() {
  subs.forEach((u) => u()); subs = [];
  if (histUnsub) { histUnsub(); histUnsub = null; }
  items = []; users = []; admins = []; subUsers = []; myDoc = null; isAdmin = false;
}

onAuthStateChanged(auth, async (u) => {
  user = u;
  cleanup();
  $("login").hidden = !!u;
  $("userbox").hidden = !u;
  $("app").hidden = true;
  $("notregistered").hidden = true;
  if (!u) return;

  me = u.email.toLowerCase();
  if (!me.endsWith("@" + ALLOWED_DOMAIN.toLowerCase())) {
    $("loginerror").textContent = `Please sign in with a @${ALLOWED_DOMAIN} account.`;
    signOut(auth);
    return;
  }
  isAdmin = (await getDoc(doc(db, "admins", me)).catch(() => null))?.exists() ?? false;
  if (!isAdmin && ADMIN_EMAILS.includes(me)) { // first-admin bootstrap (rules only allow listed emails)
    isAdmin = await setDoc(doc(db, "admins", me), { by: "bootstrap" }).then(() => true, () => false);
  }
  const mine = await getDoc(doc(db, "users", me)).catch(() => null);
  myDoc = mine?.exists() ? mine.data() : null;
  if (isAdmin && !myDoc) { // admins are also people: put them on the team (top level, manager) so others can report to them
    const d = { name: u.displayName || me, email: me, managerEmail: "", chain: [], isManager: true };
    myDoc = await setDoc(doc(db, "users", me), d).then(() => d, () => null);
  }
  if (user !== u) return;

  $("userinfo").textContent = `${u.displayName || me} · ${isAdmin ? "Admin" : myDoc?.isManager ? "Manager" : "Team member"}`;
  if (!isAdmin && !myDoc) { $("whoami").textContent = me; $("notregistered").hidden = false; return; }
  $("app").hidden = false;

  $("assignForm").hidden = !canManage();
  $("historyBtn").hidden = !canManage();
  $("history").hidden = true;
  $("personForm").hidden = !canManage();
  $("reportsToLabel").hidden = !isAdmin;
  $("adminForm").hidden = !isAdmin;
  $("adminTh").hidden = !isAdmin;
  $("listTitle").textContent = isAdmin ? "All certifications" : canManage() ? "My team's certifications" : "My certifications";
  $("tabDash").hidden = !canManage();
  showTab(canManage() ? "dash" : "certs");

  const err = (e) => ($("rows").innerHTML = `<tr><td colspan="8" class="error">${esc(e.message)}</td></tr>`);
  const A = collection(db, "assignments"), U = collection(db, "users");
  subs.push(onSnapshot(isAdmin ? A : query(A, where("visibleTo", "array-contains", me)),
    (s) => { items = s.docs.map((d) => ({ id: d.id, ...d.data() })); render(); }, err));
  if (isAdmin) {
    subs.push(onSnapshot(U, (s) => { users = s.docs.map((d) => d.data()); render(); }, err));
    subs.push(onSnapshot(collection(db, "admins"), (s) => { admins = s.docs.map((d) => d.id); render(); }, err));
  } else {
    // my own doc + everyone below me
    const merge = () => { users = [...(myDoc ? [myDoc] : []), ...subUsers]; render(); };
    subs.push(onSnapshot(doc(db, "users", me), (d) => { myDoc = d.exists() ? d.data() : null; merge(); }, err));
    subs.push(onSnapshot(query(U, where("chain", "array-contains", me)), (s) => { subUsers = s.docs.map((d) => d.data()); merge(); }, err));
  }
});

// ---- tabs
function showTab(t) {
  $("dashView").hidden = t !== "dash";
  $("tabDash").classList.toggle("active", t === "dash");
  $("certsView").hidden = t !== "certs";
  $("teamView").hidden = t !== "team";
  $("tabCerts").classList.toggle("active", t === "certs");
  $("tabTeam").classList.toggle("active", t === "team");
}
$("tabDash").onclick = () => showTab("dash");
$("tabCerts").onclick = () => showTab("certs");
$("tabTeam").onclick = () => showTab("team");

// ---- helpers
function logChange(batch, it, assignmentId, field, from, to) {
  batch.set(doc(collection(db, "history")), {
    assignmentId, cert: it.cert, assigneeEmail: it.assigneeEmail, visibleTo: it.visibleTo,
    field, from: String(from), to: String(to), by: me, at: serverTimestamp(),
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
const download = (name, rows) => {
  const cell = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
};

// ---- render
$("filterStatus").innerHTML += STATUSES.map((s) => `<option>${s}</option>`).join("");
$("filterStatus").onchange = render;

function render() {
  if (!user || $("app").hidden) return;
  renderCerts();
  renderTeam();
  if (canManage()) renderDash();
}

const BAR_COLORS = { "Not Started": "#9ca3af", "Studying": "#60a5fa", "Exam Scheduled": "#fbbf24", "Passed": "#34d399", "Failed": "#f87171", "On Hold": "#a78bfa" };
const isOverdue = (i) => !DONE.includes(i.status) && daysBetween(i.deadline) < 0;
const pct = (a, b) => (b ? Math.round((100 * a) / b) + "%" : "—");

function renderDash() {
  const total = items.length, passed = items.filter((i) => i.status === "Passed").length;
  const overdue = items.filter(isOverdue).length;
  const soon = items.filter((i) => !DONE.includes(i.status) && (n => n >= 0 && n <= 14)(daysBetween(i.deadline))).length;
  const people = new Set(items.map((i) => i.assigneeEmail)).size;
  const kpi = (n, l, c = "") => `<div class="stat ${c}"><b>${n}</b><span>${l}</span></div>`;
  $("dashKpis").innerHTML = kpi(people, "People assigned") + kpi(total, "Certifications") + kpi(passed, "Passed") +
    kpi(pct(passed, total), "Completion") + kpi(overdue, "Overdue", overdue ? "warn" : "") + kpi(soon, "Due in 14 days");

  $("dashBar").innerHTML = STATUSES.map((s) => { const n = items.filter((i) => i.status === s).length;
    return n ? `<i title="${s}: ${n}" style="width:${(100 * n) / total}%;background:${BAR_COLORS[s]}"></i>` : ""; }).join("");
  $("dashLegend").innerHTML = STATUSES.map((s) => `<span style="--c:${BAR_COLORS[s]}">${s} · ${items.filter((i) => i.status === s).length}</span>`).join("");

  // roll-up per manager: everything below them (their own certs excluded)
  const mgrs = users.filter((u) => u.isManager && (isAdmin || u.email === me || u.chain.includes(me)));
  $("dashMgrs").innerHTML = mgrs.map((m) => {
    const mine = items.filter((i) => i.assigneeEmail !== m.email && i.visibleTo.includes(m.email));
    const ps = mine.filter((i) => i.status === "Passed").length;
    return { m, n: mine.length, ps, od: mine.filter(isOverdue).length, ppl: new Set(mine.map((i) => i.assigneeEmail)).size };
  }).sort((a, b) => b.n - a.n).map(({ m, n, ps, od, ppl }) =>
    `<tr><td>${esc(m.name)}</td><td>${ppl}</td><td>${n}</td><td>${ps}</td><td>${pct(ps, n)}</td><td class="days ${od ? "late" : ""}">${od || ""}</td></tr>`).join("")
    || `<tr><td colspan="6" class="muted">No managers yet.</td></tr>`;

  const byCert = {};
  items.forEach((i) => { const c = (byCert[i.cert] ||= { n: 0, p: 0, w: 0 }); c.n++; if (i.status === "Passed") c.p++; else if (!DONE.includes(i.status)) c.w++; });
  $("dashCerts").innerHTML = Object.entries(byCert).sort((a, b) => b[1].n - a[1].n).map(([c, v]) =>
    `<tr><td>${esc(c)}</td><td>${v.n}</td><td>${v.p}</td><td>${v.w}</td></tr>`).join("") || `<tr><td colspan="4" class="muted">No certifications yet.</td></tr>`;

  const ex = items.filter((i) => i.status === "Exam Scheduled" && i.examDate).sort((a, b) => a.examDate.localeCompare(b.examDate));
  $("dashExamsEmpty").hidden = ex.length > 0;
  $("dashExams").innerHTML = ex.map((i) => { const d = daysBetween(i.examDate);
    return `<tr><td>${fmtDate(i.examDate)}</td><td>${d >= 0 ? d + "d" : -d + "d ago"}</td><td>${esc(i.assigneeName)}</td><td>${esc(i.cert)}</td></tr>`; }).join("");
}

function renderCerts() {
  const f = $("filterStatus").value;
  const list = items
    .filter((i) => !f || i.status === f)
    .sort((a, b) => (a.deadline || "").localeCompare(b.deadline || "") || a.assigneeName.localeCompare(b.assigneeName));

  $("summary").innerHTML =
    `<div class="stat"><b>${items.length}</b><span>Total</span></div>` +
    STATUSES.map((s) => `<div class="stat"><b>${items.filter((i) => i.status === s).length}</b><span>${s}</span></div>`).join("");

  // assignee picker: admin → everyone; manager → self + direct reports
  const pick = (isAdmin ? users : users.filter((u) => u.email === me || u.managerEmail === me))
    .sort((a, b) => a.name.localeCompare(b.name));
  const sel = $("assignForm").assignee, cur = sel.value;
  sel.innerHTML = pick.map((u) => `<option value="${esc(u.email)}">${esc(u.name)} (${esc(u.email)})</option>`).join("");
  if (pick.some((u) => u.email === cur)) sel.value = cur;

  $("empty").hidden = list.length > 0;
  $("rows").innerHTML = list.map((it) => {
    const mine = it.assigneeEmail === me;
    const above = isAdmin || (!mine && it.visibleTo.includes(me)); // a manager of the assignee
    const dis = mine || above ? "" : "disabled";
    const examDays = it.status === "Exam Scheduled" ? daysBetween(it.examDate) : null;
    return `<tr data-id="${it.id}">
      <td>${esc(it.assigneeName)}<div class="sub">${esc(it.assigneeEmail)}</div></td>
      <td>${esc(it.cert)}</td>
      <td><select data-f="status" ${dis} style="background:${COLORS[it.status]}">${STATUSES.map((s) => `<option ${s === it.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
      <td><input type="date" data-f="examDate" value="${esc(it.examDate || "")}" ${dis} />${examDays !== null ? `<div class="sub">${examDays >= 0 ? `in ${examDays}d` : `${-examDays}d ago`}</div>` : ""}</td>
      <td>${above ? `<input type="date" data-f="deadline" value="${esc(it.deadline)}" />` : fmtDate(it.deadline)}</td>
      <td class="days ${daysClass(it)}">${daysLabel(it)}</td>
      <td class="notes"><input data-f="notes" value="${esc(it.notes || "")}" placeholder="Notes" ${dis} /></td>
      <td>${above ? `<button class="ghost danger" data-del>Delete</button>` : ""}</td>
    </tr>`;
  }).join("");
}

function renderTeam() {
  const sorted = [...users].sort((a, b) => a.name.localeCompare(b.name));
  $("teamEmpty").hidden = sorted.length > 0;
  $("exportTeam").hidden = !isAdmin;
  const mgrOpts = (cur) => `<option value="">— nobody (top level) —</option>` +
    sorted.map((m) => `<option value="${esc(m.email)}" ${m.email === cur ? "selected" : ""}>${esc(m.name)}</option>`).join("");
  $("teamRows").innerHTML = sorted.map((u) => {
    const direct = u.managerEmail === me;
    return `<tr data-email="${esc(u.email)}">
      <td>${esc(u.name)}</td><td>${esc(u.email)}</td>
      <td>${isAdmin ? `<select data-team="manager">${mgrOpts(u.managerEmail)}</select>` : esc(u.managerEmail ? nameOf(u.managerEmail) : "—")}</td>
      <td><input type="checkbox" data-team="isManager" ${u.isManager ? "checked" : ""} ${isAdmin || direct ? "" : "disabled"} /></td>
      ${isAdmin ? `<td><input type="checkbox" data-team="admin" ${admins.includes(u.email) ? "checked" : ""} ${u.email === me ? "disabled" : ""} /></td>` : ""}
      <td>${u.email !== me && (isAdmin || direct) ? `<button class="ghost danger" data-team-del>Delete</button>` : ""}</td>
    </tr>`;
  }).join("");
  const rt = $("personForm").managerEmail;
  if (isAdmin && rt) { const c = rt.value; rt.innerHTML = mgrOpts(""); rt.value = c; }
}

// ---- inline cert edits
$("rows").addEventListener("change", (e) => {
  const f = e.target.dataset.f;
  if (!f) return;
  const id = e.target.closest("tr").dataset.id;
  const it = items.find((i) => i.id === id);
  const to = e.target.value;
  if ((it[f] ?? "") === to) return;
  const batch = writeBatch(db);
  batch.update(doc(db, "assignments", id), { [f]: to, updatedAt: serverTimestamp(), updatedBy: me });
  logChange(batch, it, id, f, it[f] ?? "", to);
  batch.commit().catch((err) => { notify("Update failed: " + err.message); render(); });
});
$("rows").addEventListener("click", async (e) => {
  if (!e.target.matches("[data-del]")) return;
  const id = e.target.closest("tr").dataset.id;
  const it = items.find((i) => i.id === id);
  if (!(await ask(`Delete "${it.cert}" for ${it.assigneeName}?`, "Delete certification"))) return;
  const batch = writeBatch(db);
  batch.delete(doc(db, "assignments", id));
  logChange(batch, it, id, "deleted", "", "");
  batch.commit().catch((err) => notify(err.message));
});

// ---- assign
const form = $("assignForm");
form.deadline.value = DEFAULT_DEADLINE;
form.onsubmit = async (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(form));
  const a = users.find((u) => u.email === v.assignee);
  if (!a) return notify("Pick an assignee.");
  const batch = writeBatch(db);
  const ref = doc(collection(db, "assignments"));
  const data = {
    cert: v.cert.trim(),
    assigneeEmail: a.email,
    assigneeName: a.name,
    visibleTo: [a.email, ...a.chain], // the assignee and everyone above them
    deadline: v.deadline,
    status: "Not Started",
    examDate: "",
    notes: "",
    assignedBy: me,
    createdAt: serverTimestamp(),
  };
  batch.set(ref, data);
  logChange(batch, data, ref.id, "assigned", "", v.deadline);
  try { await batch.commit(); form.cert.value = ""; } catch (err) { notify("Could not assign: " + err.message); }
};

// ---- team: add person
$("personForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, email = f.email.value.trim().toLowerCase();
  if (!email.endsWith("@" + ALLOWED_DOMAIN.toLowerCase())) return notify(`Email must be @${ALLOWED_DOMAIN}`);
  if (users.some((u) => u.email === email)) return notify("That person is already on the team.");
  const managerEmail = isAdmin ? f.managerEmail.value : me;
  const mgr = managerEmail ? users.find((u) => u.email === managerEmail) : null;
  if (managerEmail && !mgr) return notify("Pick a valid manager.");
  const chain = managerEmail ? [managerEmail, ...mgr.chain] : [];
  try {
    await writeBatch(db)
      .set(doc(db, "users", email), { name: f.name.value.trim(), email, managerEmail, chain, isManager: f.isManager.checked })
      .commit();
    f.reset();
  } catch (err) { notify("Could not add: " + err.message); }
};

// ---- team: toggles, change manager, admins
$("teamRows").addEventListener("change", async (e) => {
  const kind = e.target.dataset.team;
  if (!kind) return;
  const email = e.target.closest("tr").dataset.email;
  try {
    if (kind === "isManager") await writeBatch(db).update(doc(db, "users", email), { isManager: e.target.checked }).commit();
    else if (kind === "admin") {
      const b = writeBatch(db), r = doc(db, "admins", email);
      if (e.target.checked) b.set(r, { by: me }); else b.delete(r);
      await b.commit();
    } else if (kind === "manager") await changeManager(email, e.target.value);
  } catch (err) { notify(err.message); render(); }
});
$("teamRows").addEventListener("click", async (e) => {
  if (!e.target.matches("[data-team-del]")) return;
  const email = e.target.closest("tr").dataset.email;
  const p = users.find((u) => u.email === email);
  if (users.some((u) => u.chain.includes(email))) {
    return notify(`${p.name} still has people reporting to them. Move or delete those people first.`);
  }
  const theirs = items.filter((i) => i.assigneeEmail === email);
  if (!(await ask(`Delete ${p.name} (${email})${theirs.length ? ` and their ${theirs.length} certification${theirs.length === 1 ? "" : "s"}` : ""}? This can't be undone.`, "Delete person"))) return;
  try {
    const ops = [...theirs.flatMap((i) => [
      (b) => b.delete(doc(db, "assignments", i.id)),
      (b) => logChange(b, i, i.id, "deleted", "", ""),
    ]), (b) => b.delete(doc(db, "users", email))];
    for (let i = 0; i < ops.length; i += 400) {
      const b = writeBatch(db);
      ops.slice(i, i + 400).forEach((op) => op(b));
      await b.commit();
    }
  } catch (err) { notify("Could not delete: " + err.message); }
});
$("adminForm").onsubmit = async (e) => {
  e.preventDefault();
  const email = e.target.email.value.trim().toLowerCase();
  if (!email.endsWith("@" + ALLOWED_DOMAIN.toLowerCase())) return notify(`Email must be @${ALLOWED_DOMAIN}`);
  try { await writeBatch(db).set(doc(db, "admins", email), { by: me }).commit(); e.target.reset(); } catch (err) { notify(err.message); }
};

// Re-parent a person (admin only): rewrites chains of them and everyone below, and visibleTo of their assignments.
async function changeManager(email, newMgr) {
  const mgr = newMgr ? users.find((u) => u.email === newMgr) : null;
  if (newMgr && (!mgr || newMgr === email || mgr.chain.includes(email))) { render(); return notify("That would create a loop in the org tree."); }
  const newChain = mgr ? [mgr.email, ...mgr.chain] : [];
  const chainOf = new Map([[email, newChain]]);
  for (const d of users.filter((x) => x.chain.includes(email))) {
    chainOf.set(d.email, [...d.chain.slice(0, d.chain.indexOf(email) + 1), ...newChain]);
  }
  const snap = await getDocs(query(collection(db, "assignments"), where("visibleTo", "array-contains", email)));
  const ops = [];
  for (const [e, chain] of chainOf) {
    ops.push((b) => b.update(doc(db, "users", e), e === email ? { managerEmail: newMgr, chain } : { chain }));
  }
  snap.docs.forEach((d) => {
    const a = d.data().assigneeEmail;
    ops.push((b) => b.update(d.ref, { visibleTo: [a, ...(chainOf.get(a) || [])] }));
  });
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach((op) => op(b));
    await b.commit();
  }
}

// ---- CSV exports (contain whatever the signed-in person can see; for an admin that's everyone)
$("export").onclick = () => {
  const head = ["Employee", "Email", "Reports To", "Certification", "Status", "Exam Date", "Deadline", "Days Left", "Notes", "Assigned By"];
  const rows = [...items].sort((a, b) => a.assigneeName.localeCompare(b.assigneeName) || a.cert.localeCompare(b.cert)).map((i) => {
    const n = DONE.includes(i.status) ? "" : daysBetween(i.deadline);
    const mgr = users.find((u) => u.email === i.assigneeEmail)?.managerEmail;
    return [i.assigneeName, i.assigneeEmail, mgr ? nameOf(mgr) : "", i.cert, i.status, i.examDate, i.deadline, n ?? "", i.notes, i.assignedBy];
  });
  download("aws-certifications", [head, ...rows]);
};
$("exportTeam").onclick = () => {
  const head = ["Name", "Email", "Reports To", "Manager", "Admin", "Certifications Assigned", "Passed"];
  const rows = [...users].sort((a, b) => a.name.localeCompare(b.name)).map((u) => {
    const mine = items.filter((i) => i.assigneeEmail === u.email);
    return [u.name, u.email, u.managerEmail ? nameOf(u.managerEmail) : "", u.isManager ? "Yes" : "No",
      admins.includes(u.email) ? "Yes" : "No", mine.length, mine.filter((i) => i.status === "Passed").length];
  });
  download("aws-team", [head, ...rows]);
};

// ---- history (admin: everyone; managers: their subtree)
$("historyBtn").onclick = () => {
  const box = $("history");
  box.hidden = !box.hidden;
  if (box.hidden || histUnsub) return;
  const H = collection(db, "history");
  const q = isAdmin ? query(H, orderBy("at", "desc"), limit(200))
    : query(H, where("visibleTo", "array-contains", me), orderBy("at", "desc"), limit(200));
  histUnsub = onSnapshot(q, (snap) => {
    $("historyRows").innerHTML = snap.docs.map((d) => d.data()).map((h) =>
      `<tr><td>${h.at ? h.at.toDate().toLocaleString() : "…"}</td><td>${esc(h.by)}</td><td>${esc(h.assigneeEmail)}</td><td>${esc(h.cert)}</td><td>${esc(h.field)}</td><td>${esc(h.from)}</td><td>${esc(h.to)}</td></tr>`).join("");
  }, (e) => ($("historyRows").innerHTML = `<tr><td colspan="7" class="error">${esc(e.message)}</td></tr>`));
};
