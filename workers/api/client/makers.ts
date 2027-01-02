/**
 * Maker surfaces that read the existing API (all signed-in, credentials
 * included):
 *   [data-ga-dashboard]  /dashboard/   overview: projects, render tokens,
 *                                      datasets, models, notifications
 *   [data-ga-workspace]  /workspace/   the pipeline: training runs, renders,
 *                                      models, datasets, repositories
 *   [data-ga-admin]      /admin/stats/ GET /v1/internal/stats (admin only)
 * Sections the API cannot serve yet are rendered by the page as
 * unavailable, never filled with sample rows.
 */
import { readKept, clearKept, tabStore } from "./lib/sandboxKeep";

const $ = <T extends Element = HTMLElement>(s: string, el: ParentNode = document) => el.querySelector<T>(s);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const api = () => (document.body.dataset.gaApiBase || "").trim();
const n = (v: number) => v.toLocaleString("en-US");
const when = (t: number) => { const ms = t > 1e12 ? t : t * 1000, d = (Date.now() - ms) / 1000; return d < 3600 ? Math.max(1, Math.round(d / 60)) + " min ago" : d < 86400 ? Math.round(d / 3600) + " h ago" : new Date(ms).toISOString().slice(0, 10); };

type Res<T> = { ok: true; data: T } | { ok: false; status: number };
async function get<T>(path: string): Promise<Res<T>> {
  try {
    const r = await fetch(api() + path, { credentials: "include" });
    if (!r.ok) return { ok: false, status: r.status };
    return { ok: true, data: (await r.json()) as T };
  } catch { return { ok: false, status: 0 }; }
}
function fill(root: ParentNode, key: string, html: string) { const el = $(`[data-fill="${key}"]`, root); if (el) el.innerHTML = html; }
function fail(status: number) { return `<p class="ga-meta">${status === 0 ? "The API could not be reached." : "Could not load (HTTP " + status + ")."}</p>`; }
function signedOut(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>("[data-auth]").forEach((el) => (el.hidden = true));
  const so = $("[data-signed-out]", root); if (so) so.hidden = false;
}

interface Project { id: number; title: string; engine: string; status: string; repo_full: string | null; frozen_cid: string | null; updated_at: number }
interface Dataset { slug: string; title: string; item_count: number; updated_at: number }
interface Model { slug: string; title: string; kind: string; status?: string; price_tokens?: number }
interface Notif { id: number; kind: string; created_at: number; read_at: number | null; actor?: { handle: string } | null }
interface Job { id: number; status: string; price_tokens: number; created_at: number; output_kind?: string }
interface TJob { id: number; status: string; base_model: string; training_method: string; price_tokens: number; created_at: number; dataset_id: number }

const pill = (s: string) => `<span class="ga-pill${/failed|error/.test(s) ? " mk-bad" : /succeeded|ready|done|active|published/.test(s) ? " mk-ok" : ""}">${esc(s)}</span>`;

async function dashboard(root: HTMLElement) {
  const me = await get<{ user: { handle: string } }>("/v1/me");
  if (!me.ok) { signedOut(root); return; }
  fill(root, "handle", "@" + esc(me.data.user.handle));
  const [projects, account, datasets, models, notifs] = await Promise.all([
    get<{ projects: Project[] }>("/v1/projects/mine"),
    get<{ balance: number; lifetime_earned: number }>("/v1/tokens/account"),
    get<{ datasets: Dataset[] }>("/v1/datasets/mine"),
    get<{ models: Model[] }>("/v1/models/mine"),
    get<{ notifications: Notif[]; unread: number }>("/v1/notifications?limit=6"),
  ]);
  fill(root, "t-projects", projects.ok ? n(projects.data.projects.length) : "—");
  fill(root, "t-balance", account.ok ? n(account.data.balance) : "—");
  fill(root, "t-earned", account.ok ? n(account.data.lifetime_earned) : "—");
  fill(root, "t-datasets", datasets.ok ? n(datasets.data.datasets.length) : "—");
  fill(root, "t-models", models.ok ? n(models.data.models.length) : "—");
  fill(root, "t-unread", notifs.ok ? n(notifs.data.unread) : "—");
  fill(root, "projects", !projects.ok ? fail(projects.status) : projects.data.projects.length
    ? projects.data.projects.slice(0, 8).map((p) => `<a class="mk-row" href="/p/?id=${p.id}"><span><b>${esc(p.title)}</b><span class="ga-meta"> · ${esc(p.engine)}${p.repo_full ? " · " + esc(p.repo_full) : ""}</span></span><span class="ga-meta">${p.frozen_cid ? "frozen" : "not frozen"} · ${when(p.updated_at)}</span>${pill(p.status)}</a>`).join("")
    : `<p class="ga-meta">No projects yet. <a href="/sandbox/">Start in the sandbox</a> or open the <a href="/dashboard/projects/">projects pipeline</a> to create one.</p>`);
  fill(root, "notifs", !notifs.ok ? fail(notifs.status) : notifs.data.notifications.length
    ? notifs.data.notifications.map((x) => `<div class="mk-row"><span>${esc(x.kind.replace(/_/g, " "))}${x.actor ? " · @" + esc(x.actor.handle) : ""}</span><span class="ga-meta">${when(x.created_at)}</span>${x.read_at ? "" : '<span class="ga-pill">new</span>'}</div>`).join("")
    : `<p class="ga-meta">Nothing yet. Follow artists from their profiles and their activity arrives here.</p>`);
}

async function workspace(root: HTMLElement) {
  const me = await get<{ user: { handle: string } }>("/v1/me");
  if (!me.ok) { signedOut(root); return; }
  const [training, jobs, models, datasets, projects] = await Promise.all([
    get<{ jobs: TJob[] }>("/v1/training"),
    get<{ jobs: Job[] }>("/v1/jobs?limit=10"),
    get<{ models: Model[] }>("/v1/models/mine"),
    get<{ datasets: Dataset[] }>("/v1/datasets/mine"),
    get<{ projects: Project[] }>("/v1/projects/mine"),
  ]);
  fill(root, "training", !training.ok ? fail(training.status) : training.data.jobs.length
    ? training.data.jobs.slice(0, 8).map((j) => `<a class="mk-row" href="/datasets/"><span><b>Run #${j.id}</b><span class="ga-meta"> · ${esc(j.base_model)} · ${esc(j.training_method)}</span></span><span class="ga-meta">${n(j.price_tokens)} tokens · ${when(j.created_at)}</span>${pill(j.status)}</a>`).join("")
    : `<p class="ga-meta">No training runs. Train from a dataset with at least five items.</p>`);
  fill(root, "renders", !jobs.ok ? fail(jobs.status) : jobs.data.jobs.length
    ? jobs.data.jobs.map((j) => `<div class="mk-row"><span><b>Render #${j.id}</b><span class="ga-meta"> · ${esc(j.output_kind || "")}</span></span><span class="ga-meta">${n(j.price_tokens)} tokens · ${when(j.created_at)}</span>${pill(j.status)}</div>`).join("")
    : `<p class="ga-meta">No renders yet. Run a system from its page in <a href="/models/">Artist Systems</a>.</p>`);
  fill(root, "models", !models.ok ? fail(models.status) : models.data.models.length
    ? models.data.models.map((m) => `<a class="mk-row" href="/models/detail/?slug=${encodeURIComponent(m.slug)}"><span><b>${esc(m.title)}</b><span class="ga-meta"> · ${esc(m.kind)}</span></span><span></span>${pill(m.status || "published")}</a>`).join("")
    : `<p class="ga-meta">No systems. <a href="/models/new/">Start one</a>.</p>`);
  fill(root, "datasets", !datasets.ok ? fail(datasets.status) : datasets.data.datasets.length
    ? datasets.data.datasets.map((d) => `<a class="mk-row" href="/datasets/detail/?slug=${encodeURIComponent(d.slug)}"><span><b>${esc(d.title)}</b></span><span class="ga-meta">${n(d.item_count)} items · ${when(d.updated_at)}</span><span class="ga-pill">private</span></a>`).join("")
    : `<p class="ga-meta">No datasets. <a href="/datasets/">Create one</a> — they stay private.</p>`);
  fill(root, "repos", !projects.ok ? fail(projects.status) : projects.data.projects.filter((p) => p.repo_full).length
    ? projects.data.projects.filter((p) => p.repo_full).map((p) => `<a class="mk-row" href="https://github.com/${esc(p.repo_full)}" rel="noopener"><span><b>${esc(p.repo_full)}</b></span><span class="ga-meta">${esc(p.title)}</span><span class="ga-pill">connected</span></a>`).join("")
    : `<p class="ga-meta">No repositories connected yet. Each project gets one when it is created.</p>`);
  const active = training.ok ? training.data.jobs.filter((j) => /queued|running|training/.test(j.status)).length : 0;
  fill(root, "t-active", String(active));
  fill(root, "t-renders", jobs.ok ? String(jobs.data.jobs.length) : "—");
  fill(root, "t-models", models.ok ? String(models.data.models.length) : "—");
}

interface Stats { stats: { window_min: number; commits_per_hour: number; mints_per_hour: number; freezes_per_hour: number; request_count_1h: number; error_count_1h: number; error_rate: number; p50_ms: number; p95_ms: number; by_route: { route: string; requests: number; errors: number; error_rate: number; p50_ms: number; p95_ms: number }[]; rate_limit_buckets_now?: number }; env: Record<string, unknown> }
async function admin(root: HTMLElement) {
  const r = await get<Stats>("/v1/internal/stats");
  if (!r.ok) {
    root.querySelectorAll<HTMLElement>("[data-auth]").forEach((el) => (el.hidden = true));
    const msg = $("[data-admin-msg]", root)!;
    msg.hidden = false;
    msg.querySelector("p")!.textContent = r.status === 401 ? "Sign in with an admin wallet to see operations." : r.status === 403 ? "This account is not on the admin list. Operations are visible to admins only." : r.status === 0 ? "The API could not be reached." : "Stats could not be loaded (HTTP " + r.status + ").";
    return;
  }
  const s = r.data.stats;
  const k = (key: string, v: string) => fill(root, key, v);
  k("k-req", n(s.request_count_1h)); k("k-err", (s.error_rate * 100).toFixed(2) + "%"); k("k-p50", n(s.p50_ms) + " ms"); k("k-p95", n(s.p95_ms) + " ms");
  k("k-commits", n(s.commits_per_hour)); k("k-mints", n(s.mints_per_hour)); k("k-freezes", n(s.freezes_per_hour)); k("k-rl", s.rate_limit_buckets_now != null ? n(s.rate_limit_buckets_now) : "—");
  fill(root, "routes", s.by_route.length ? `<table class="ga-table"><thead><tr><th>route</th><th>requests</th><th>errors</th><th>p50</th><th>p95</th></tr></thead><tbody>${s.by_route.map((x) => `<tr><td class="ga-mono">${esc(x.route)}</td><td>${n(x.requests)}</td><td${x.errors ? ' class="mk-bad"' : ""}>${n(x.errors)} · ${(x.error_rate * 100).toFixed(1)}%</td><td>${n(x.p50_ms)} ms</td><td>${n(x.p95_ms)} ms</td></tr>`).join("")}</tbody></table>` : `<p class="ga-meta">No traffic recorded in the last ${s.window_min} minutes.</p>`);
  fill(root, "env", Object.entries(r.data.env).map(([key, v]) => `<span>${esc(key.replace(/_/g, " "))}</span><span>${v === true ? "yes" : v === false ? "no" : esc(v ?? "—")}</span>`).join(""));
  k("refreshed", "refreshed " + new Date().toTimeString().slice(0, 8) + " · window " + s.window_min + " min");
}

const d = $("[data-ga-dashboard]"); if (d) void dashboard(d);
const w = $("[data-ga-workspace]"); if (w) void workspace(w);
const a = $("[data-ga-admin]"); if (a) { void admin(a); setInterval(() => void admin(a), 30000); }

// ── /studio/new/ : start from a prompt ─────────────────────────────────────
// POST /v1/projects → POST /v1/projects/:id/ai/generate → preview in the
// sandboxed runtime → on "Keep it", GET the file sha and commit the code.
async function send<T>(path: string, method: string, body: unknown): Promise<Res<T> & { body?: unknown }> {
  try {
    const r = await fetch(api() + path, { method, credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    return r.ok ? { ok: true, data: j as T } : { ok: false, status: r.status, body: j };
  } catch { return { ok: false, status: 0 }; }
}
/**
 * Create a p5 project and commit `content` as its first version. A retry
 * after a failed commit reuses the project already created.
 */
async function createFromCode(title: string, content: string, existingId = 0): Promise<{ ok: true; id: number } | { ok: false; id: number; msg: string }> {
  let id = existingId;
  if (!id) {
    const p = await send<{ project: { id: number } }>("/v1/projects", "POST", { title, engine: "p5" });
    if (!p.ok) return { ok: false, id: 0, msg: "Could not create the project (" + (p.status || "network") + "). The sketch is still kept in this tab." };
    id = p.data.project.id;
  }
  const f = await get<{ file: { sha: string } } & { sha?: string }>(`/v1/projects/${id}/file`);
  const sha = f.ok ? (f.data.file?.sha ?? f.data.sha) : undefined;
  const c = await send(`/v1/projects/${id}/commit`, "POST", { content, sha, message: "From the sandbox" });
  if (!c.ok) return { ok: false, id, msg: "The project exists but the sketch was not saved (" + (c.status || "network") + "). Try again: it will go into the same project." };
  return { ok: true, id };
}

async function promptStart(root: HTMLElement) {
  const kept = new URLSearchParams(location.search).get("from") === "sandbox" ? readKept(tabStore()) : null;
  const me = await get<{ user: { handle: string } }>("/v1/me");
  if (!me.ok) {
    const note = $("[data-kept-note]", root); if (note && kept) note.hidden = false;
    signedOut(root); return;
  }
  const form = $<HTMLFormElement>("form[data-prompt-form]", root)!, status = $("[data-status]", root)!, codeEl = $("[data-code]", root)!;
  const frame = $<HTMLIFrameElement>("iframe[data-preview]", root)!, keep = $<HTMLButtonElement>("[data-keep]", root)!;
  const seedEl = $("[data-seed]", root)!;
  let projectId = 0, code = "", seed = 4821, ready = false;
  frame.addEventListener("load", () => { ready = true; });
  const run = () => { if (ready && code) frame.contentWindow?.postMessage({ type: "studio:setSrc", code, seed }, "*"); seedEl.textContent = String(seed); };
  const say = (t: string, tone = "") => { status.textContent = t; status.className = "ga-meta " + tone; };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form), title = String(fd.get("title") || "").trim(), prompt = String(fd.get("prompt") || "").trim();
    if (!title || !prompt) return;
    form.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled = true;
    if (!projectId) {
      say("creating the project…");
      const p = await send<{ project: { id: number } }>("/v1/projects", "POST", { title, engine: "p5" });
      if (!p.ok) { say("Could not create the project (" + (p.status || "network") + ").", "mk-bad"); form.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled = false; return; }
      projectId = p.data.project.id;
    }
    say("thinking… code arrives when it is complete; no partial renders");
    const g = await send<{ result: string; price_tokens: number }>(`/v1/projects/${projectId}/ai/generate`, "POST", { prompt });
    form.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled = false;
    if (!g.ok) {
      const err = (g.body as { error?: string; shortfall?: number } | undefined) || {};
      say(g.status === 402 ? `Not enough render tokens for this run${err.shortfall ? " — " + err.shortfall + " short" : ""}. Nothing was charged. Top up in the wallet.` : "Generation failed (" + (err.error || g.status || "network") + "). Nothing was charged.", "mk-bad");
      return;
    }
    code = g.data.result.replace(/^```\w*\n?|```\s*$/g, "");
    codeEl.textContent = code;
    say(`complete · ${code.split("\n").length} lines · ${g.data.price_tokens} tokens`, "mk-ok");
    keep.disabled = false; run();
  });
  if (kept) {
    // Sandbox → Studio handoff (REL-601, #95).
    const box = $("[data-from-sandbox]", root)!, kform = $<HTMLFormElement>("form[data-keep-form]", root)!, kstatus = $("[data-keep-status]", root)!;
    code = kept.code; seed = kept.seed; codeEl.textContent = code;
    $("[data-kept-seed]", root)!.textContent = String(seed);
    box.hidden = false;
    frame.addEventListener("load", () => run());
    run();
    $<HTMLElement>("#ga-kept-h", root)?.focus();
    let createdId = 0;
    kform.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = String(new FormData(kform).get("title") || "").trim();
      if (!title) return;
      const btn = kform.querySelector<HTMLButtonElement>("button[type=submit]")!;
      btn.disabled = true; kstatus.className = "ga-meta"; kstatus.textContent = "creating the project and saving the sketch…";
      const r = await createFromCode(title, kept.code, createdId);
      if (!r.ok) { createdId = r.id; kstatus.className = "ga-meta mk-bad"; kstatus.textContent = r.msg; btn.disabled = false; return; }
      clearKept(tabStore());
      location.href = "/studio/?project=" + r.id;
    });
    $("[data-discard]", root)!.addEventListener("click", () => {
      clearKept(tabStore());
      box.hidden = true; code = ""; codeEl.textContent = "no partial renders — the code appears when it is complete";
      $<HTMLInputElement>("input[name=title]", form)?.focus();
    });
  }
  $("[data-reseed]", root)!.addEventListener("click", () => run());
  $("[data-newseed]", root)!.addEventListener("click", () => { seed = Math.floor(Math.random() * 1e6); run(); });
  keep.addEventListener("click", async () => {
    keep.disabled = true; say("saving to the project's repository…");
    const f = await get<{ file: { sha: string } } & { sha?: string }>(`/v1/projects/${projectId}/file`);
    const sha = f.ok ? (f.data.file?.sha ?? f.data.sha) : undefined;
    const c = await send(`/v1/projects/${projectId}/commit`, "POST", { content: code, sha, message: "Start from a prompt" });
    if (!c.ok) { say("Could not save (" + (c.status || "network") + ").", "mk-bad"); keep.disabled = false; return; }
    location.href = "/studio/?project=" + projectId;
  });
}
const ps = $("[data-ga-prompt]"); if (ps) void promptStart(ps);
