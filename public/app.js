import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, writeBatch, query, where, orderBy, limit, onSnapshot, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, ALLOWED_DOMAIN, ADMIN_EMAILS, DEFAULT_DEADLINE } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
// Optional Google Analytics (page views, active users). Enabled only when measurementId is configured.
if (firebaseConfig.measurementId) {
  import("https://www.gstatic.com/firebasejs/10.12.2/firebase-analytics.js")
    .then(({ getAnalytics, isSupported }) => isSupported().then((ok) => ok && getAnalytics(app)))
    .catch(() => {});
}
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
let subs = [], histUnsub = null, subUsers = [], scope = "mine";
const collapsed = new Set();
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
  $("historyBtn").hidden = !isAdmin;
  $("history").hidden = true;
  $("personForm").hidden = !canManage();
  $("reportsToLabel").hidden = !isAdmin;
  $("adminForm").hidden = !isAdmin;
  $("adminTh").hidden = !isAdmin;
  scope = isAdmin ? "all" : canManage() ? "team" : "mine";
  $("tabDash").hidden = !canManage();
  $("tabTeam").hidden = !canManage();
  $("teamTitle").textContent = isAdmin ? "Everyone" : "My team";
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
document.querySelector("#scopeBar").addEventListener("click", (e) => {
  const b = e.target.closest("[data-scope]"); if (!b) return;
  scope = b.dataset.scope; renderCerts();
});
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
// "AWS Certified Solutions Architect – Associate (SAA-C03)" -> { name: "Solutions Architect – Associate", code: "SAA-C03" }
const certParts = (c) => { const m = /^(?:AWS Certified )?(.*?)\s*\(([A-Z0-9-]+)\)$/.exec(c || ""); return m ? { name: m[1], code: m[2] } : { name: (c || "").replace(/^AWS Certified /, ""), code: "" }; };
const daysLabel = (it) => {
  if (DONE.includes(it.status)) return "";
  const n = daysBetween(it.deadline);
  if (n === null) return "";
  return n < 0 ? `${-n} day${n === -1 ? "" : "s"} overdue` : n === 0 ? "Due today" : `${n} day${n === 1 ? "" : "s"} left`;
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

// ---- search: every word typed must appear somewhere in the row (case-insensitive)
const norm = (x) => String(x ?? "").toLowerCase();
const matchQ = (q, ...fields) => { const words = norm(q).split(/\s+/).filter(Boolean); if (!words.length) return true; const hay = norm(fields.join(" ")); return words.every((w) => hay.includes(w)); };

// ---- render
$("filterStatus").innerHTML += STATUSES.map((s) => `<option>${s}</option>`).join("");
$("filterStatus").onchange = render;

function render() {
  if (!user || $("app").hidden) return;
  renderCerts();
  renderTeam();
  if (canManage()) renderDash();
}

const BAR_COLORS = { "Not Started": "#9ca3af", "Studying": "#3b82f6", "Exam Scheduled": "#f59e0b", "Passed": "#1f9d55", "Failed": "#e5484d", "On Hold": "#8b5cf6" };
const isOverdue = (i) => !DONE.includes(i.status) && daysBetween(i.deadline) < 0;
const pctN = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const pct = (a, b) => (b ? pctN(a, b) + "%" : "—");
const meter = (p, label) => `<div class="pbar"><div class="meter"><i style="width:${p}%"></i></div><span>${label ?? p + "%"}</span></div>`;

function renderDash() {
  const total = items.length, passed = items.filter((i) => i.status === "Passed").length;
  const failed = items.filter((i) => i.status === "Failed").length;
  const overdue = items.filter(isOverdue);
  const soon = items.filter((i) => !DONE.includes(i.status) && (n => n >= 0 && n <= 14)(daysBetween(i.deadline)));
  const people = new Set(items.map((i) => i.assigneeEmail)).size;
  const left = daysBetween(DEFAULT_DEADLINE);
  const kpi = (n, l, sub = "", cls = "", extra = "") => `<div class="kpi ${cls}"><b>${n}</b><span>${l}</span>${sub ? `<small>${sub}</small>` : ""}${extra}</div>`;
  $("dashKpis").innerHTML =
    kpi(total, "Certifications", `${people} ${people === 1 ? "person" : "people"}`) +
    kpi(passed, "Passed", failed ? `${failed} failed` : "") +
    kpi(pct(passed, total), "Completion", "", "", `<div class="meter"><i style="width:${pctN(passed, total)}%"></i></div>`) +
    kpi(overdue.length, "Overdue", overdue.length ? "past deadline" : "all on track", overdue.length ? "alert" : "") +
    kpi(soon.length, "Due in 14 days") +
    kpi(left === null ? "—" : left < 0 ? "Past" : left, left < 0 ? "deadline passed" : "Days to deadline", fmtDate(DEFAULT_DEADLINE));

  const cnt = (s) => items.filter((i) => i.status === s).length;
  $("dashBar").innerHTML = total ? STATUSES.map((s) => cnt(s) ? `<i title="${s}: ${cnt(s)}" style="width:${(100 * cnt(s)) / total}%;background:${BAR_COLORS[s]}"></i>` : "").join("") : "";
  $("dashLegend").innerHTML = STATUSES.map((s) => `<span style="--c:${BAR_COLORS[s]}">${s}<em>${cnt(s)}${total ? ` · ${pctN(cnt(s), total)}%` : ""}</em></span>`).join("");

  // needs attention: overdue, exam date passed but status not updated, due soon
  const attn = [
    ...overdue.map((i) => ({ k: 0, tag: "late", t: `${-daysBetween(i.deadline)}d overdue`, i })),
    ...items.filter((i) => i.status === "Exam Scheduled" && i.examDate && daysBetween(i.examDate) < 0)
      .map((i) => ({ k: 1, tag: "warn", t: "Exam date passed — update status", i })),
    ...soon.map((i) => ({ k: 2, tag: "info", t: `Due in ${daysBetween(i.deadline)}d`, i })),
  ].sort((a, b) => a.k - b.k);
  $("dashAttention").hidden = !attn.length;
  $("dashAttnList").innerHTML = attn.slice(0, 12).map(({ tag, t, i }) =>
    `<li><span class="tag ${tag}">${esc(t)}</span><span><b>${esc(i.assigneeName)}</b> · ${esc(i.cert)}</span></li>`).join("") +
    (attn.length > 12 ? `<li class="muted">…and ${attn.length - 12} more</li>` : "");

  // per manager (everything below them AND their own certs)
  const mgrs = users.filter((u) => u.isManager && (isAdmin || u.email === me || u.chain.includes(me)));
  $("dashMgrs").innerHTML = mgrs.map((m) => {
    const mine = items.filter((i) => i.visibleTo.includes(m.email));
    return { m, n: mine.length, ps: mine.filter((i) => i.status === "Passed").length, od: mine.filter(isOverdue).length,
      ppl: new Set(mine.map((i) => i.assigneeEmail)).size };
  }).sort((a, b) => b.n - a.n).map(({ m, n, ps, od, ppl }) =>
    `<tr><td class="span2 title">${esc(m.name)}</td><td class="num" data-label="People">${ppl}</td><td class="num" data-label="Certs">${n}</td><td class="span2" data-label="Progress">${meter(pctN(ps, n), n ? `${ps}/${n}` : "—")}</td><td class="num days ${od ? "late" : ""}" data-label="Overdue">${od || "0"}</td></tr>`).join("")
    || `<tr><td colspan="5" class="muted">No managers yet.</td></tr>`;

  const byCert = {};
  items.forEach((i) => { const c = (byCert[i.cert] ||= { n: 0, p: 0, w: 0 }); c.n++; if (i.status === "Passed") c.p++; else if (!DONE.includes(i.status)) c.w++; });
  $("dashCerts").innerHTML = Object.entries(byCert).sort((a, b) => b[1].n - a[1].n).map(([c, v]) =>
    `<tr><td class="span2 title" title="${esc(c)}">${esc(c)}</td><td class="num" data-label="Assigned">${v.n}</td><td class="num" data-label="In progress">${v.w}</td><td class="span2" data-label="Progress">${meter(pctN(v.p, v.n), `${v.p}/${v.n}`)}</td></tr>`).join("")
    || `<tr><td colspan="4" class="muted">No certifications yet.</td></tr>`;

  const ex = items.filter((i) => i.status === "Exam Scheduled" && i.examDate && daysBetween(i.examDate) >= 0).sort((a, b) => a.examDate.localeCompare(b.examDate));
  $("dashExamsEmpty").hidden = ex.length > 0;
  $("dashExams").innerHTML = ex.map((i) => { const d = daysBetween(i.examDate);
    return `<tr><td class="title" data-label="Exam date">${fmtDate(i.examDate)}</td><td data-label="In">${d === 0 ? "Today" : d + "d"}</td><td data-label="Employee">${esc(i.assigneeName)}</td><td class="span2" data-label="Certification">${esc(i.cert)}</td></tr>`; }).join("");
}

const inScope = (i) => scope === "all" || (scope === "mine" ? i.assigneeEmail === me : i.assigneeEmail !== me);
const SCOPE_TITLE = { mine: "My certifications", team: "My team's certifications", all: "Everyone's certifications" };

function renderCerts() {
  const f = $("filterStatus").value;
  $("scopeBar").hidden = !canManage();
  $("scopeAll").hidden = !isAdmin;   // admin: Mine | Everyone (incl. mine)
  $("scopeTeam").hidden = isAdmin;   // manager: Mine | My team (excl. mine)
  document.querySelectorAll("#scopeBar [data-scope]").forEach((b) => b.classList.toggle("on", b.dataset.scope === scope));
  $("listTitle").textContent = SCOPE_TITLE[scope];
  const scoped = items.filter(inScope);
  const list = scoped
    .filter((i) => !f || i.status === f)
    .filter((i) => matchQ($("certSearch").value, i.assigneeName, i.assigneeEmail, i.cert, certParts(i.cert).code, i.status, i.notes, i.assignedBy, i.deadline, i.examDate))
    .sort((a, b) => (a.deadline || "").localeCompare(b.deadline || "") || a.assigneeName.localeCompare(b.assigneeName));

  $("summary").innerHTML =
    `<div class="stat"><b>${scoped.length}</b><span>Total</span></div>` +
    STATUSES.map((s) => `<div class="stat"><b>${scoped.filter((i) => i.status === s).length}</b><span>${s}</span></div>`).join("");

  // assignee picker: admin → everyone; manager → self + direct reports
  const pick = (isAdmin ? users : users.filter((u) => u.email === me || u.managerEmail === me))
    .sort((a, b) => a.name.localeCompare(b.name));
  const sel = $("assignForm").assignee, cur = sel.value;
  sel.innerHTML = pick.map((u) => `<option value="${esc(u.email)}">${esc(u.name)} (${esc(u.email)})</option>`).join("");
  if (pick.some((u) => u.email === cur)) sel.value = cur;

  $("empty").hidden = list.length > 0;
  $("empty").textContent = scoped.length && !list.length ? "No certifications match your search or filter." : "Nothing here yet.";
  $("rows").innerHTML = list.map((it) => {
    const mine = it.assigneeEmail === me;
    const above = isAdmin || (!mine && it.visibleTo.includes(me)); // a manager of the assignee
    const dis = mine || above ? "" : "disabled";
    const examDays = it.status === "Exam Scheduled" ? daysBetween(it.examDate) : null;
    return `<tr data-id="${it.id}">
      <td class="span2 who"><div class="person">${esc(it.assigneeName)}</div><div class="sub email">${esc(it.assigneeEmail)}</div></td>
      <td class="span2 title" title="${esc(it.cert)}"><div class="cert-name">${esc(certParts(it.cert).name)}</div>${certParts(it.cert).code ? `<div class="sub">${esc(certParts(it.cert).code)}</div>` : ""}</td>
      <td data-label="Status"><select data-f="status" ${dis} style="background:${COLORS[it.status]}">${STATUSES.map((s) => `<option ${s === it.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
      <td data-label="Exam date"><input type="date" data-f="examDate" value="${esc(it.examDate || "")}" ${dis} />${examDays !== null ? `<div class="sub">${examDays >= 0 ? `in ${examDays}d` : `${-examDays}d ago`}</div>` : ""}</td>
      <td data-label="Deadline">${above ? `<input type="date" data-f="deadline" value="${esc(it.deadline)}" />` : fmtDate(it.deadline)}${daysLabel(it) ? `<div><span class="days-chip ${daysClass(it)}">${daysLabel(it)}</span></div>` : ""}</td>
      <td class="notes span2" data-label="Notes"><input data-f="notes" value="${esc(it.notes || "")}" placeholder="Notes" ${dis} /></td>
      <td class="span2 actions">${above ? `<button class="ghost danger" data-del>Delete</button>` : ""}</td>
    </tr>`;
  }).join("");
}

function renderTeam() {
  const byName = (a, b) => a.name.localeCompare(b.name);
  const sorted = [...users].sort(byName);
  $("exportTeam").hidden = !isAdmin;
  const have = new Set(users.map((u) => u.email));
  const kids = new Map();
  users.forEach((u) => { const k = have.has(u.managerEmail) ? u.managerEmail : ""; (kids.get(k) || kids.set(k, []).get(k)).push(u); });
  const tq = $("teamSearch").value.trim();
  const show = new Set();
  if (tq) users.filter((u) => matchQ(tq, u.name, u.email)).forEach((u) => { show.add(u.email); u.chain.forEach((a) => have.has(a) && show.add(a)); });
  const vis = (u) => !tq || show.has(u.email);
  $("teamEmpty").hidden = !!sorted.length && (!tq || show.size > 0);
  $("teamEmpty").textContent = tq && !show.size ? "No people match your search." : "No team members yet.";
  const roots = (kids.get("") || []).filter(vis).sort(byName);
  const below = (e) => (kids.get(e) || []).reduce((n, c) => n + 1 + below(c.email), 0);
  const mgrOpts = (cur, self) => `<option value="">— nobody (top level) —</option>` +
    sorted.filter((m) => m.email !== self).map((m) => `<option value="${esc(m.email)}" ${m.email === cur ? "selected" : ""}>${esc(m.name)}</option>`).join("");

  const out = [];
  const walk = (u, depth) => {
    const c = (kids.get(u.email) || []).filter(vis).sort(byName), open = tq || !collapsed.has(u.email);
    const direct = u.managerEmail === me, mine = items.filter((i) => i.assigneeEmail === u.email);
    out.push(`<tr class="depth${depth ? 1 : 0}" data-email="${esc(u.email)}">
      <td class="span2 who"><div class="tree-name" style="padding-left:${depth * 24}px">
        ${c.length ? `<button class="tog" data-toggle title="${open ? "Collapse" : "Expand"}">${open ? "▾" : "▸"}</button>` : `<span class="sp"></span>`}
        ${esc(u.name)}${u.email === me ? `<span class="badge you">You</span>` : ""}${admins.includes(u.email) ? `<span class="badge admin">Admin</span>` : ""}
      </div></td>
      <td class="span2 sub-line">${esc(u.email)}</td>
      <td data-label="Team">${c.length ? `${below(u.email)} <span class="sub">(${c.length} direct)</span>` : "—"}</td>
      <td data-label="Certs">${mine.length ? `${mine.length} <span class="sub">· ${mine.filter((i) => i.status === "Passed").length} passed</span>` : "—"}</td>
      <td class="span2" data-label="Reports to">${isAdmin ? `<select data-team="manager">${mgrOpts(u.managerEmail, u.email)}</select>` : esc(u.managerEmail && have.has(u.managerEmail) ? nameOf(u.managerEmail) : "—")}</td>
      <td class="chk" data-label="Manager"><input type="checkbox" data-team="isManager" ${u.isManager ? "checked" : ""} ${isAdmin || direct ? "" : "disabled"} /></td>
      ${isAdmin ? `<td class="chk" data-label="Admin"><input type="checkbox" data-team="admin" ${admins.includes(u.email) ? "checked" : ""} ${u.email === me ? "disabled" : ""} /></td>` : ""}
      <td class="span2 actions">${u.email !== me && (isAdmin || direct) ? `<button class="ghost danger" data-team-del>Delete</button>` : ""}</td>
    </tr>`);
    if (open) c.forEach((x) => walk(x, depth + 1));
  };
  roots.forEach((r) => walk(r, 0));
  $("teamRows").innerHTML = out.join("");
  const rt = $("personForm").managerEmail;
  if (isAdmin && rt) { const c = rt.value; rt.innerHTML = mgrOpts("", ""); rt.value = c; }
}

$("teamRows").addEventListener("click", (e) => {
  if (!e.target.matches("[data-toggle]")) return;
  const em = e.target.closest("tr").dataset.email;
  collapsed.has(em) ? collapsed.delete(em) : collapsed.add(em);
  renderTeam();
});
$("expandAll").onclick = () => { collapsed.clear(); renderTeam(); };
$("collapseAll").onclick = () => { users.forEach((u) => users.some((x) => x.managerEmail === u.email) && collapsed.add(u.email)); renderTeam(); };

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
  try { await batch.commit(); form.cert.selectedIndex = 0; } catch (err) { notify("Could not assign: " + err.message); }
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

// ---- history (admins only)
$("historyBtn").onclick = () => {
  const box = $("history");
  box.hidden = !box.hidden;
  if (box.hidden || histUnsub) return;
  const H = collection(db, "history");
  const q = query(H, orderBy("at", "desc"), limit(200));
  histUnsub = onSnapshot(q, (snap) => { histData = snap.docs.map((d) => d.data()); renderHistory(); },
    (e) => ($("historyRows").innerHTML = `<tr><td colspan="7" class="error">${esc(e.message)}</td></tr>`));
};
let histData = [];
function renderHistory() {
  const rows = histData.filter((h) => matchQ($("historySearch").value, h.by, h.assigneeEmail, h.cert, h.field, h.from, h.to));
  $("historyEmpty").hidden = rows.length > 0;
  $("historyRows").innerHTML = rows.map((h) =>
    `<tr><td class="span2 title">${h.at ? h.at.toDate().toLocaleString() : "…"}</td><td data-label="By">${esc(h.by)}</td><td data-label="Employee">${esc(h.assigneeEmail)}</td><td class="span2" data-label="Certification">${esc(h.cert)}</td><td data-label="Change">${esc(h.field)}</td><td data-label="From">${esc(h.from)}</td><td data-label="To">${esc(h.to)}</td></tr>`).join("");
}
$("historySearch").addEventListener("input", renderHistory);
$("certSearch").addEventListener("input", renderCerts);
$("teamSearch").addEventListener("input", renderTeam);

// ---- installable app: register the service worker (enables "Add to Home Screen")
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
