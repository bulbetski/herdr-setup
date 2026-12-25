// History and Worklog in one place. Two copies in the layout: props {part: "side"} is the list in the sidebar,
// {part: "main"} the selected entry in the centre (the side writes shared `history.sel`, the main reads it).
// Side: a switch «По дням / По проектам»; on top «Сегодня» with today's worklog per world (own chats and one
// «Автоматика: …» line for script-started runs), below the entries by day, or by world → project.
// Data, all read-only: `herdr-task presets` (the worlds), `herdr-task history --json` (result cards, tasks, the
// worklog's daily summaries, notebooks, decisions, handoffs, tails), `herdr-task ls` per world (which tasks are
// closed or open) and each world's worklog skill (`worklog.py --scope <world> dash --date …` on the world's machine)
// for today and for an entry's chats, commits and MRs. «Продолжить» runs `herdr-task open` as the Tasks window does;
// an entry without a task folder continues its newest chat the way Worklog reopens one (`codex resume`,
// `claude --resume` in a new tab). Opening anything shows `center-main`, so the terminal is visible.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { props, theme, exec, home, run, spaces, knownAgents, shared, setShared, checking, window, nextCommand } from "herdr";

const ICON = (n) => `mods/history/icons/${n}.svg`;
const AGENT_ICON = { claude: "icons/claude.svg", codex: "icons/codex.svg" };
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const STATUS = {
  done: "готово", in_progress: "в работе", "в работе": "в работе", review: "на ревью", research: "разбор",
  blocked: "блок", "закрыта": "закрыта", closed: "закрыта", "ответ": "ответ",
};
const SOURCE = {
  "сводка": "сводка за день", "задача": "папка задачи", "итог": "карточка итога", "передача": "передача сессии",
  "хвосты": "хвосты дня", "тетрадь": "тетрадь", "решение": "решение", "ответ": "ответ",
};
const KEYRE = /\b([A-Z][A-Za-z]*-\d+)\b/;
const DAYS_STEP = 21;

const two = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const ddmm = (s) => (s && s.length >= 10 ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : s || "");
const wday = (s) => WEEKDAYS[parse(s).getDay()];
const mins = (m) => (m >= 60 ? `${Math.floor(m / 60)}ч${m % 60 ? ` ${m % 60}м` : ""}` : `${m || 0}м`);
const norm = (s) => String(s || "").toLowerCase().replace(/\[[^\]]*\]/g, " ").replace(/[«»"'.,:;!?()]/g, " ").replace(/\s+/g, " ").trim();
const md = (s) => String(s).replace(/[\\`*_{}\[\]()#+\-.!|<>~]/g, "\\$&");
const range = (days) => (days.length > 1 ? `${ddmm(days[0])}–${ddmm(days[days.length - 1])}` : ddmm(days[0]));

function store(key, fallback) { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } }
function keep(key, value) { try { localStorage.setItem(key, value); } catch { } }

function ht(args, timeout = 120000) {
  return exec("sh", ["-c", 'exec "$HOME/.config/herdr-app/bin/herdr-task" "$@"', "herdr-task", ...args], { timeout });
}
async function htJson(args, timeout) {
  const r = await ht(args, timeout);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop().replace(/^herdr-task: /, ""));
  return JSON.parse(r.stdout);
}

// The worklog skill lives in a different folder on each machine: the first one found runs, scope = the world's id.
const WL = 'for p in "$HOME/.claude/skills/worklog/scripts/worklog.py" "$HOME/.local/share/skills/worklog/scripts/worklog.py" '
  + '"$HOME/.codex/skills/worklog/scripts/worklog.py" "$HOME/.agents/skills/worklog/scripts/worklog.py"; '
  + 'do [ -f "$p" ] && exec python3 -I "$p" --scope "$0" "$@"; done; echo "нет скилла worklog" >&2; exit 3';
// A day's dash per world, shared by both copies (today's is read again after two minutes, an old day's after 30).
const DASH = new Map();
function dash(world, date, fresh = false) {
  const k = `${world.id}:${date}`, now = Date.now(), old = DASH.get(k);
  const ttl = date === iso(new Date()) ? 120000 : 1800000;
  if (old && !fresh && now - old.at < ttl) return old.p;
  const p = exec("sh", ["-c", WL, world.id, "dash", "--date", date], { on: world.on, timeout: 120000 }).then((r) => {
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop());
    return JSON.parse(r.stdout);
  });
  DASH.set(k, { at: now, p });
  p.catch(() => { if (DASH.get(k)?.p === p) DASH.delete(k); });
  return p;
}

// A worklog day's tasks: the agent's summary when there is one, else the raw facts (chats and commits per repo).
function dayTasks(d) {
  if (d?.summary?.tasks) return d.summary.tasks;
  return (d?.facts?.groups ?? []).filter((g) => g.sessions?.length).map((g) => ({
    key: g.key, title: g.title || g.titles?.[0] || g.repo, titles: g.titles, repos: g.repo ? [g.repo] : [], agents: g.agents,
    minutes: g.minutes, commits: g.commits, mrs: g.mrs, sessions: g.sessions, url: g.url, status: "",
  }));
}
// The day's tasks that are this entry: the same key, or the same title.
function matchDay(d, key, title) {
  const n = norm(title);
  return [...(d?.summary?.tasks ?? []), ...(d?.facts?.groups ?? [])].filter((x) => (key && x.key === key)
    || (n && [x.title, ...(x.titles ?? [])].some((s) => s && norm(s) === n)));
}

// One switch selects the centre's child; Spaces, Files and every opened chat use `center-main`.
const showCenter = (child) => run("layout.select", { stack: "center", child });

const homes = {};
async function homeOf(world) {
  if (!world.on) return home();
  if (!homes[world.id]) homes[world.id] = (await exec("sh", ["-c", "printf %s \"$HOME\""], { on: world.on })).stdout.trim();
  return homes[world.id];
}

// A chat reopens in a new tab on its machine, in its folder, with the agent people start there (as Worklog does).
async function openChat(world, x) {
  const on = world.on;
  const agents = (await knownAgents({ on }).catch(() => [])).filter((a) => a.agent && a.installed && a.run);
  // the world's own wrapper (codex-<world>, claude-<world>) carries its account and proxy
  const a = agents.find((k) => k.run[0] === `${x.agent}-${world.id}`) ?? agents.find((k) => new RegExp(x.agent, "i").test(k.run[0]));
  const base = a ? [...a.run] : [x.agent];
  const argv = x.agent === "codex" ? [base[0], "resume", x.id, ...base.slice(1)] : [...base, "--resume", x.id];
  const h = await homeOf(world);
  const abs = (p) => String(p || "").replace(/^~/, h);
  const exists = async (p) => Boolean(p) && (await exec("test", ["-d", p], { on }).then((r) => r.code === 0).catch(() => false));
  let folder = abs(x.cwd);
  if (!(await exists(folder))) {
    if (x.agent === "claude" && folder) await exec("mkdir", ["-p", folder], { on }).catch(() => {});
    else folder = (await exists(abs(x.repo_dir))) ? abs(x.repo_dir) : h;
  }
  const mine = spaces().filter((s) => (s.machine ?? null) === on);
  const space = mine.filter((s) => s.folder && folder.startsWith(s.folder)).sort((p, q) => q.folder.length - p.folder.length)[0] ?? mine[0];
  const name = (x.title || x.agent).slice(0, 40);
  if (space) run("tab.new", { space: space.id, name, folder, argv });
  else run("space.new", { folder, machine: on ?? "", tab: name, argv });
  showCenter("center-main");
}

// An entry's chats on its days (newest day first, at most a week of its days), with their MRs and commits.
async function details(sel) {
  const world = { id: sel.ns, on: sel.on };
  const days = [...(sel.days ?? [])].sort().reverse().slice(0, 7);
  const out = { sessions: [], mrs: [], commits: 0, minutes: 0, agents: [], errors: [] };
  const seen = new Set(), seenMr = new Set();
  for (const date of days) {
    let d;
    try { d = await dash(world, date); } catch (e) { out.errors.push(`${ddmm(date)}: ${String(e?.message ?? e)}`); continue; }
    for (const x of matchDay(d, sel.key, sel.title)) {
      for (const s of x.sessions ?? []) if (s?.id && !seen.has(s.id)) { seen.add(s.id); out.sessions.push({ ...s, date }); }
      for (const m of x.mrs ?? []) {
        const mr = typeof m === "string" ? { title: m, url: "" } : m;
        const k = mr.url || mr.title;
        if (k && !seenMr.has(k)) { seenMr.add(k); out.mrs.push(mr); }
      }
      out.commits += x.commits || 0;
      out.minutes += x.minutes || 0;
      for (const ag of x.agents ?? []) if (!out.agents.includes(ag)) out.agents.push(ag);
    }
  }
  out.sessions.sort((p, q) => (q.date + (q.end ?? "")).localeCompare(p.date + (p.end ?? "")));
  return out;
}

// «Продолжить»: a task folder opens again as the Tasks window does (its space shows, or comes back with the
// agents continuing their conversations); anything else continues its newest chat.
async function continueEntry(sel) {
  if (sel.task) {
    await htJson(["open", sel.task.key, "--ns", sel.ns], 600000);
    showCenter("center-main");
    return null;
  }
  const sessions = sel.sessions?.length ? sel.sessions : (await details(sel)).sessions;
  if (!sessions.length) return "чатов за эти дни не нашлось";
  await openChat({ id: sel.ns, on: sel.on }, sessions[0]);
  return null;
}

function openUrl(url, rules) {
  if (!url) return;
  const host = url.replace(/^https?:\/\//, "").split(/[/:?#]/)[0];
  const rule = (rules ?? []).find((r) => (r.domains ?? []).some((d) => host === d || host.endsWith(`.${d}`)));
  if (rule?.run) exec(rule.run.replace(/^~/, home()), [url]).catch(() => exec("open", [url]).catch(() => {}));
  else exec("open", [url]).catch(() => {});
}

const agentIcon = (agent, size, t) => (AGENT_ICON[agent]
  ? image(AGENT_ICON[agent]).size(size).flex_none()
  : svg(ICON("message")).size(size - 1).flex_none().text_color(t.muted));

export default class History extends View {
  init(_props, cx) {
    this.part = props()?.part === "main" ? "main" : "side";
    if (this.part === "main") { this.initMain(cx); return; }
    this.mode = store("mode", "days");
    this.fold = JSON.parse(store("fold", "{}") || "{}");
    this.shownDays = DAYS_STEP;
    this.hover = null;
    this.busy = {};
    this.note = null;
    this.handle = cx.focus_handle();
    this.sel = shared("history.sel")?.id ?? null;
    this.selRow = null;
    const c = JSON.parse(store("cache", "null") || "null");
    this.worlds = c?.worlds ?? [];
    this.openWith = c?.openWith ?? [];
    this.hist = c?.hist ?? null;
    this.tasks = c?.tasks ?? {};
    this.today = {};
    this.errors = {};
    this.loading = false;
    this.build();
    if (checking()) return;
    this.load(cx);
    // keys.json can send history.next / .prev / .open / .refresh / .days / .projects
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand()).split(".").pop();
        if (c === "refresh") this.load(cx);
        else if (c === "days" || c === "projects") { this.mode = c === "days" ? "days" : "proj"; keep("mode", this.mode); }
        else if (c === "next" || c === "prev" || c === "open") this.move(c, cx);
        cx.notify();
      }
    });
    cx.timer.every(300000, (cx) => { if (window()?.visible !== false) this.load(cx, true); });
  }

  // ---------- data (side) ----------

  load(cx, quiet = false) {
    if (this.loading) return;
    this.loading = !quiet || !this.hist;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const pre = await htJson(["presets"]);
        this.openWith = pre.open_with ?? [];
        this.worlds = Object.entries(pre.namespaces ?? {}).map(([id, x]) => ({
          id, label: x.label ?? id, on: x.machine || null, agent: x.roles?.impl?.agent ?? "",
        }));
        delete this.errors.presets;
      } catch (e) { this.errors.presets = String(e?.message ?? e); }
      const today = iso(new Date());
      const jobs = [
        htJson(["history", "--json", "--limit", "500"], 240000).then((h) => { this.hist = h; delete this.errors.history; })
          .catch((e) => { this.errors.history = String(e?.message ?? e); this.hist = this.hist ?? []; }),
        ...this.worlds.map((w) => htJson(["ls", "--ns", w.id]).then((l) => { this.tasks[w.id] = l.filter((m) => m.key); })
          .catch(() => {})),
        ...this.worlds.map((w) => dash(w, today, true).then((d) => { this.today[w.id] = d; delete this.errors[`wl-${w.id}`]; })
          .catch((e) => { this.errors[`wl-${w.id}`] = String(e?.message ?? e); })),
      ];
      // today's worklog is quick: draw it as soon as it comes, the rest when everything is in
      for (const j of jobs.slice(1)) j.then(() => cx.notify());
      await Promise.all(jobs);
      this.loading = false;
      this.build();
      keep("cache", JSON.stringify({ worlds: this.worlds, openWith: this.openWith, hist: this.hist, tasks: this.tasks }));
      this.republish();
      cx.notify();
    });
  }

  world(id) { return this.worlds.find((w) => w.id === id) ?? { id, label: id, on: null, agent: "" }; }

  // Screen sharing (⌘⌥0, rail.hide): shared "worlds.hidden" lists hidden worlds; a world is hidden by its id or its
  // machine. The lists below show only the rest; the data stays loaded.
  hiddenNs(ns, on = null) {
    const h = new Set(shared("worlds.hidden") ?? []);
    return h.size > 0 && (h.has(ns) || h.has(on) || h.has((this.worlds ?? []).find((w) => w.id === ns)?.on));
  }
  shownWorlds() { return this.worlds.filter((w) => !this.hiddenNs(w.id)); }
  shownItems() { return this.items.filter((x) => !this.hiddenNs(x.ns)); }

  // The task folder an entry belongs to: its path, its key, or the key or title in the task's title.
  taskOf(ns, e, key) {
    const list = this.tasks[ns] ?? [];
    const base = e.path ? String(e.path).replace(/\/+$/, "").split("/").pop() : "";
    return list.find((m) => (base && m.key === base) || (e.path && m.dir && String(e.path).startsWith(m.dir + "/")))
      ?? (key ? list.find((m) => m.key === key || (m.title ?? "").match(KEYRE)?.[1] === key) : null)
      ?? list.find((m) => norm(m.title) && norm(m.title) === norm(e.title)) ?? null;
  }

  // History lines merged into entries: one per world and task (its key, else its task folder, else its title),
  // with a record per day and source.
  build() {
    const items = new Map();
    for (const e of this.hist ?? []) {
      // a machine's tails folder holds several worlds' tails: «Хвосты дня …, <world>» names the world
      const named = e.source === "хвосты" && this.worlds.find((w) => String(e.title ?? "").endsWith(`, ${w.label}`));
      const ns = named ? named.id : e.ns ?? "";
      const key = e.key || (e.title ?? "").match(KEYRE)?.[1] || "";
      const task = this.taskOf(ns, e, key);
      const gid = `${ns}|${key || (task ? `task:${task.key}` : `t:${norm(e.title)}`)}`;
      let it = items.get(gid);
      if (!it) {
        it = { id: gid, ns, key, title: "", recs: [], projects: [], repos: [], mrs: [], url: "", task: null };
        items.set(gid, it);
      }
      if (task) it.task = task;
      const title = String(e.title ?? "").replace(/^\[[^\]]*\]\s*/, "");
      if (!it.title || (e.source === "сводка" && !it.fromSummary)) { it.title = title; it.fromSummary = e.source === "сводка"; }
      it.doc = (it.doc ?? true) && !["сводка", "задача", "итог", "передача", "ответ"].includes(e.source);
      it.recs.push({ date: e.date, source: e.source, status: e.status ?? "", text: e.text ?? "", mrs: e.mrs ?? [], path: e.path ?? "" });
      for (const p of e.projects ?? []) if (!it.projects.includes(p)) it.projects.push(p);
      for (const r of e.repos ?? []) if (!it.repos.includes(r)) it.repos.push(r);
      for (const m of e.mrs ?? []) if (m && !it.mrs.includes(m)) it.mrs.push(m);
      if (e.url && !it.url) it.url = e.url;
    }
    for (const it of items.values()) {
      if (it.task && !it.key && !it.task.keyless) it.key = it.task.key;
      it.title = it.title || it.task?.title?.replace(/^\[[^\]]*\]\s*/, "") || "(без названия)";
      it.recs.sort((p, q) => q.date.localeCompare(p.date));
      it.days = [...new Set(it.recs.map((r) => r.date))].sort();
      it.last = it.days[it.days.length - 1];
      const st = it.recs.find((r) => r.status)?.status ?? "";
      it.status = it.task?.done ? "closed" : st === "закрыта" ? "closed" : st;
    }
    this.items = [...items.values()].sort((p, q) => q.last.localeCompare(p.last));
    this.byId = new Map(this.items.map((x) => [x.id, x]));
  }

  // ---------- selection ----------

  payload(it) {
    const w = this.world(it.ns);
    const task = it.task ? { key: it.task.key, title: it.task.title, done: it.task.done ?? null, open: Boolean(it.task.open),
      space: it.task.space ?? null, keyless: Boolean(it.task.keyless) } : null;
    return {
      id: it.id, kind: it.kind ?? "entry", ns: it.ns, world: w.label, on: w.on, agent: it.agent || w.agent, key: it.key,
      title: it.title, status: it.status, days: it.days, projects: it.projects, repos: it.repos, mrs: it.mrs, url: it.url,
      recs: (it.recs ?? []).slice(0, 30).map((r) => ({ ...r, text: String(r.text ?? "").slice(0, 1500) })),
      doc: Boolean(it.doc), sessions: it.sessions ?? null, minutes: it.minutes ?? 0, commits: it.commits ?? 0, task, openWith: this.openWith,
      at: Date.now(),
    };
  }

  select(it, cx, rk) {
    this.sel = it.id;
    this.selRow = rk ?? null;
    setShared("history.sel", this.payload(it));
    showCenter("center-history");
    this.handle.focus();
    cx.notify();
  }

  // After a reload the selected entry is sent again, so the centre shows its fresh state.
  republish() {
    const cur = shared("history.sel");
    const it = cur?.id && (this.byId.get(cur.id) ?? this.todayItems().find((x) => x.id === cur.id));
    if (it) setShared("history.sel", this.payload(it));
  }

  cont(it, cx) {
    if (this.busy[it.id]) return;
    this.busy[it.id] = "Открываю…"; this.note = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const msg = await continueEntry(this.payload(it));
        if (msg) this.note = { text: msg, bad: true };
      } catch (e) { this.note = { text: String(e?.message ?? e), bad: true }; }
      delete this.busy[it.id];
      cx.notify();
    });
  }

  // Today's worklog as entries: each world's tasks (summary or facts), with their chats.
  todayItems() {
    const today = iso(new Date()), out = [];
    for (const w of this.shownWorlds()) {
      const d = this.today[w.id];
      dayTasks(d).forEach((x, i) => {
        const key = x.key || "";
        const title = x.title || x.titles?.[0] || x.repos?.[0] || "чат";
        const text = [x.did, x.result].filter(Boolean).join(" ");
        out.push({
          id: `today|${w.id}|${key || norm(title) || i}`, kind: "today", ns: w.id, key, title, days: [today], last: today,
          recs: text ? [{ date: today, source: d?.summary ? "сводка" : "факты", status: x.status ?? "", text, mrs: [] }] : [],
          projects: [], repos: x.repos ?? [], mrs: (x.mrs ?? []).map((m) => (typeof m === "string" ? m : m.title || m.url)).filter(Boolean),
          url: x.url ?? "", status: x.status ?? "", agent: x.agents?.[0] ?? "", sessions: (x.sessions ?? []).map((s) => ({ ...s, date: today })),
          minutes: x.minutes ?? 0, commits: x.commits ?? 0, task: this.taskOf(w.id, { title }, key),
        });
      });
    }
    return out;
  }

  // ---------- side ----------

  render(cx) {
    return this.part === "main" ? this.renderMain(cx) : this.renderSide(cx);
  }

  renderSide(cx) {
    const t = theme();
    const stop = (_e, cx) => cx.stop_propagation();
    this.visible = [];
    this.hlDone = false;
    const head = h_flex().flex_none().h(40).pl(14).pr(8).gap(6).items_center()
      .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child("History"))
      .child(div().id("hs-worklog-word").text_size(13.5).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(() => run("mod.open", { name: "worklog" })).child("и Worklog"))
      .child(div().flex_1())
      // The Worklog calendar (month, week, day) as its own window.
      .child(div().id("hs-worklog").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer()
        .text_color(t.muted).hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip("Worklog: день, неделя, месяц")
        .on_mouse_down("left", stop).on_click(() => run("mod.open", { name: "worklog" }))
        .child(svg(ICON("calendar-days")).size(14)))
      .child(div().id("hs-refresh").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer()
        .text_color(t.muted).hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip("Обновить")
        .on_mouse_down("left", stop).on_click((_e, cx) => this.load(cx))
        .child(this.loading ? svg(ICON("spinner")).size(14).text_color(t.working).spin(900) : svg(ICON("refresh")).size(14)));

    const seg = (m, label) => div().id(`hs-mode-${m}`).flex_1().h_full().flex().items_center().justify_center().rounded(5)
      .text_size(12.5).cursor_pointer()
      .when(this.mode === m, (x) => x.bg(t.background).shadow_xs().text_color(t.foreground).font_medium())
      .when(this.mode !== m, (x) => x.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { if (this.mode === m) return; this.mode = m; keep("mode", m); cx.notify(); })
      .child(label);
    const sw = h_flex().flex_none().mx(10).mb(6).h(28).p(2).rounded(7).bg(t.selected)
      .child(seg("days", "По дням")).child(seg("proj", "По проектам"));

    const rows = this.mode === "days" ? this.daysList(t) : this.projectsList(t);
    const body = v_flex().id("hs-list").flex_1().min_h(0).overflow_y_scrollbar().pb(8)
      .when(!this.hist && this.loading, (x) => x.child(div().px(14).py(10).text_size(12).text_color(t.dim).child("загрузка…")))
      .children(rows);

    const kb = (k) => div().flex_none().h(16).min_w(16).px(4).flex().items_center().justify_center().rounded(4).border_1()
      .border_color(t.border).text_size(10.5).text_color(t.muted).child(k);
    const foot = h_flex().flex_none().h(32).px(14).gap(4).items_center().border_t_1().border_color(t.border).text_size(11.5).text_color(t.dim)
      .when(Boolean(this.note), (x) => x.child(div().flex_1().min_w(0).truncate().text_color(this.note.bad ? t.blocked : t.muted).child(this.note.text)))
      .when(!this.note, (x) => x.child(kb("J")).child(kb("K")).child(div().mr(8).child("выбрать"))
        .child(kb("↵")).child(div().truncate().child("продолжить или открыть")));

    return v_flex().id("hs-root").size_full().bg(t.chrome).text_color(t.foreground)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(head).child(sw).child(body).child(foot);
  }

  key(e, cx) {
    const k = e.key;
    const c = k === "j" || k === "down" ? "next" : k === "k" || k === "up" ? "prev" : k === "enter" ? "open" : null;
    if (!c) return;
    cx.stop_propagation();
    this.move(c, cx);
  }

  move(c, cx) {
    // an entry shows once per day it has, so rows are told apart by their row key
    const ids = this.visible ?? [], all = new Map((this.visibleItems ?? []).map((x, i) => [ids[i], x]));
    if (!ids.length) return;
    let ix = ids.indexOf(this.selRow);
    if (ix < 0) ix = (this.visibleItems ?? []).findIndex((x) => x.id === this.sel);
    if (c === "open") {
      const it = all.get(ids[ix]);
      if (it) this.cont(it, cx);
      return;
    }
    const next = c === "next" ? Math.min(ids.length - 1, ix + 1) : Math.max(0, ix < 0 ? 0 : ix - 1);
    const it = all.get(ids[next]);
    if (it) this.select(it, cx, ids[next]);
  }

  // A list row: icon, title, a dim line under it, something on the right.
  row(t, it, sub, opts = {}) {
    const rk = `${opts.day ?? ""}|${it.id}`;
    this.visible.push(rk);
    (this.visibleItems ??= []).push(it);
    const sel = this.selRow ? this.selRow === rk : !this.hlDone && this.sel === it.id && (this.hlDone = true), hov = this.hover === rk;
    const id = `hs-r-${this.visible.length}`;
    return h_flex().id(id).flex_none().pl(14 + (opts.indent ?? 0)).pr(12).py(5).gap(10).items_start().cursor_pointer()
      .when(sel, (x) => x.bg(t.selected)).when(!sel, (x) => x.hover((s) => s.bg(t.hover)))
      .on_hover((h, cx) => { if (h) this.hover = rk; else if (this.hover === rk) this.hover = null; cx.notify(); })
      .on_click((_e, cx) => this.select(it, cx, rk))
      .child(div().flex_none().w(16).h(18).flex().items_center().justify_center()
        .child(it.doc ? svg(ICON("file-text")).size(14).text_color(t.muted) : agentIcon(it.agent || this.world(it.ns).agent, 14, t)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().h(18).text_size(13).truncate().text_color(t.foreground).child(`${it.key && !it.title.includes(it.key) ? it.key + " " : ""}${it.title}`))
        .child(div().text_size(12).line_height("16px").truncate().text_color(t.muted).child(sub)))
      .child(h_flex().flex_none().h(18).gap(6).items_center().text_size(12).text_color(t.muted).children(this.right(t, it, hov)));
  }

  chip(t, st) {
    const label = STATUS[st] ?? st;
    if (!label) return null;
    if (st === "done") return div().px(5).h(17).flex().items_center().rounded(4).bg(`${t.accent}1a`).text_color(t.accent).text_size(11.5).font_medium().child(label);
    if (st === "closed" || st === "закрыта") return div().px(5).h(17).flex().items_center().rounded(4).bg(t.selected).text_color(t.muted).text_size(11.5).child(label);
    if (st === "blocked") return div().text_color(t.blocked).child(label);
    return div().text_color(t.muted).child(label);
  }

  goBtn(t, it, label = "Продолжить") {
    const busy = this.busy[it.id];
    return h_flex().id(`hs-go-${it.id}`).h(20).px(8).gap(5).items_center().rounded(5).text_size(12).font_medium()
      .bg(`${t.accent}1a`).text_color(t.accent).cursor_pointer().hover((s) => s.bg(`${t.accent}29`))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.cont(it, cx); })
      .when(!busy, (x) => x.child(svg(ICON("play")).size(9).text_color(t.accent)))
      .child(busy ?? label);
  }

  // Right side of a row: an open space shows a fork; a closed task «Продолжить»; a finished one «Продолжить» on hover.
  right(t, it, hov) {
    if (it.kind === "today") {
      const out = [];
      if (it.minutes) out.push(div().child(`~${mins(it.minutes)}`));
      const live = this.liveOf(it);
      if (live === "working") out.push(svg(ICON("spinner")).size(12).text_color(t.working).spin(900));
      else if (live === "blocked") out.push(div().px(5).h(17).flex().items_center().rounded(4).bg(`${t.blocked}24`).text_color(t.blocked).text_size(11.5).child("ждёт"));
      return out;
    }
    if (it.task?.open) return [div().id(`hs-open-${it.id}`).tooltip("спейс открыт").child(svg(ICON("git-fork")).size(13).text_color(t.muted))];
    if (it.status === "closed") return [this.goBtn(t, it)];
    if (hov && (it.task || it.status === "done")) return [this.goBtn(t, it)];
    return [this.chip(t, it.status)].filter(Boolean);
  }

  // A today chat whose task space is open: its agents' state (spaces() is live).
  liveOf(it) {
    const sp = it.task?.space && spaces().find((s) => s.id === it.task.space || s.id.endsWith(`/${it.task.space}`));
    return sp?.status ?? null;
  }

  sub(it, extra) {
    const w = this.world(it.ns).label;
    const where = it.projects[0] || it.repos[0] || "";
    const src = it.recs.find((r) => extra?.date ? r.date === extra.date : true)?.source;
    return [w, where, src && src !== "сводка" ? SOURCE[src] ?? src : ""].filter(Boolean).join(" · ");
  }

  todayBlock(t) {
    const today = iso(new Date()), out = [];
    out.push(this.dayHead(t, "Сегодня", `${ddmm(today)}, ${wday(today)}`, true));
    const items = this.todayItems();
    const empty = [];
    for (const w of this.shownWorlds()) {
      const mine = items.filter((x) => x.ns === w.id);
      const d = this.today[w.id];
      const autos = d?.facts?.auto ?? [];
      const err = this.errors[`wl-${w.id}`];
      for (const it of mine) out.push(this.row(t, it, [w.label, it.repos[0] || "", it.status ? STATUS[it.status] ?? it.status : ""].filter(Boolean).join(" · ")));
      if (!mine.length && !autos.length && !err) { if (d) empty.push(w.label); continue; }
      if (!mine.length || autos.length || err) out.push(this.autoRow(t, w, mine.length, autos, err));
    }
    if (empty.length) out.push(div().flex_none().pl(40).pr(12).py(4).text_size(12).text_color(t.dim).child(`Сегодня пусто: ${empty.join(", ")}`));
    if (!this.worlds.length && !this.loading) out.push(div().px(14).py(4).text_size(12).text_color(t.dim).child(this.errors.presets ?? "Миров нет"));
    return out;
  }

  // A world without own chats today, or its script-started runs: one dim row with the «Автоматика: …» line.
  autoRow(t, w, ownChats, autos, err) {
    const by = new Map();
    for (const a of autos) { const k = a.label || a.agent || "запуск"; if (!by.has(k)) by.set(k, []); by.get(k).push(a.start); }
    const line = [...by].map(([k, at]) => (at.length > 1 ? `${k}: ${at.length} запуска` : `${k} в ${at[0] ?? "?"}`)).join(" · ");
    return h_flex().id(`hs-auto-${w.id}`).flex_none().pl(14).pr(12).py(5).gap(10).items_start()
      .when(autos.length > 0, (x) => x.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Предложения правил лежат в Inbox")
        .on_click(() => { run("layout.select", { stack: "side", child: "side-inbox" }); showCenter("center-inbox"); }))
      .child(div().flex_none().w(16).h(18).flex().items_center().justify_center().child(svg(ICON("bot")).size(14).text_color(t.muted)))
      .child(v_flex().flex_1().min_w(0)
        .when(!ownChats, (x) => x.child(div().h(18).text_size(13).truncate().text_color(t.muted).child(`${w.label}: своих чатов сегодня нет`)))
        .when(autos.length > 0, (x) => x.child(div().text_size(12).line_height("16px").text_color(t.foreground).child(`${ownChats ? w.label + " · " : ""}Автоматика: ${line}`)))
        .when(Boolean(err), (x) => x.child(div().text_size(11.5).line_height("16px").truncate().text_color(t.blocked).child(`worklog: ${err}`))));
  }

  dayHead(t, label, right, first) {
    return h_flex().flex_none().h(30).px(14).gap(6).items_center().text_size(12).font_medium().text_color(t.foreground)
      .when(!first, (x) => x.mt(2).border_t_1().border_color(t.border))
      .child(div().child(label)).child(div().flex_1()).child(div().font_normal().text_color(t.dim).child(right));
  }

  daysList(t) {
    this.visibleItems = [];
    const today = iso(new Date());
    const out = this.todayBlock(t);
    const shown = this.shownItems();
    const dates = [...new Set(shown.flatMap((x) => x.days))].filter((d) => d < today).sort().reverse();
    for (const d of dates.slice(0, this.shownDays)) {
      const list = shown.filter((x) => x.days.includes(d));
      out.push(this.dayHead(t, ddmm(d), wday(d)));
      for (const it of list) out.push(this.row(t, it, this.sub(it, { date: d }), { day: d }));
    }
    if (dates.length > this.shownDays) {
      out.push(div().id("hs-more").flex_none().mx(14).my(6).text_size(12).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.75))
        .on_click((_e, cx) => { this.shownDays += DAYS_STEP; cx.notify(); }).child(`Ещё дни (${dates.length - this.shownDays})`));
    }
    if (this.errors.history) out.push(div().px(14).py(6).text_size(11.5).text_color(t.blocked).child(`history: ${this.errors.history}`));
    return out;
  }

  projectsList(t) {
    this.visibleItems = [];
    const out = [];
    for (const w of this.shownWorlds()) {
      const list = this.items.filter((x) => x.ns === w.id);
      if (!list.length) continue;
      out.push(h_flex().flex_none().h(30).px(14).items_center().text_size(12).font_medium().text_color(t.muted)
        .when(out.length > 0, (x) => x.mt(2).border_t_1().border_color(t.border)).child(w.label));
      const groups = new Map();
      for (const it of list) {
        const p = it.projects[0] || "Без проекта";
        if (!groups.has(p)) groups.set(p, []);
        groups.get(p).push(it);
      }
      const names = [...groups.keys()].sort((p, q) => (p === "Без проекта") - (q === "Без проекта") || groups.get(q)[0].last.localeCompare(groups.get(p)[0].last));
      for (const p of names) {
        const fk = `${w.id}/${p}`, open = !this.fold[fk];
        out.push(h_flex().id(`hs-p-${fk}`).flex_none().h(25).pl(6).pr(12).items_center().font_medium().text_size(13).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.fold[fk] = open; keep("fold", JSON.stringify(this.fold)); cx.notify(); })
          .child(div().size(16).flex().items_center().justify_center().child(svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).text_color(t.dim)))
          .child(svg(ICON(open ? "folder-open" : "folder")).size(14).ml(2).mr(6).text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(p))
          .child(div().font_normal().text_size(12).text_color(t.dim).child(String(groups.get(p).length))));
        if (!open) continue;
        for (const it of groups.get(p)) {
          const st = STATUS[it.status] && it.status !== "done" && it.status !== "closed" ? STATUS[it.status] : "";
          out.push(this.row(t, it, [range(it.days), st].filter(Boolean).join(" · "), { indent: 22, day: "p" }));
        }
      }
    }
    if (!out.length) out.push(div().px(14).py(10).text_size(12).text_color(t.dim).child(this.hist ? "Записей нет" : "загрузка…"));
    return out;
  }

  // ---------- main ----------

  initMain(cx) {
    this.det = null;
    this.detFor = null;
    this.busy = null;
    this.note = null;
  }

  renderMain(cx) {
    const t = theme();
    const sel = shared("history.sel");
    if (!sel?.id || this.hiddenNs(sel.ns, sel.on)) {
      return v_flex().size_full().bg(t.background).items_center().justify_center().gap(6).text_color(t.dim)
        .child(svg(ICON("history")).size(28).text_color(t.dim))
        .child(div().text_size(13).child("Выбери запись в History слева"));
    }
    const want = `${sel.id}@${sel.at}`;
    if (this.detFor !== want && !checking()) {
      const same = this.detFor?.split("@")[0] === sel.id;
      this.detFor = want;
      if (!same) { this.det = null; this.note = null; }
      cx.spawn(async (cx) => {
        try {
          const d = sel.sessions ? { sessions: sel.sessions, mrs: [], commits: sel.commits, minutes: sel.minutes, agents: [], errors: [] } : await details(sel);
          if (this.detFor === want) { this.det = d; cx.notify(); }
        } catch (e) { if (this.detFor === want) { this.det = { sessions: [], mrs: [], errors: [String(e?.message ?? e)] }; cx.notify(); } }
      });
    }
    return this.entry(t, sel);
  }

  entry(t, sel) {
    const det = this.det;
    const where = sel.projects?.[0] || sel.repos?.[0] || "";
    const place = [sel.world, where].filter(Boolean).join(" · ");
    const days = sel.days ?? [];
    const latest = (sel.recs ?? []).find((r) => r.text && r.source !== "итог" && r.source !== "задача")?.text
      ?? (sel.recs ?? []).find((r) => r.text)?.text ?? "";
    const agent = det?.agents?.[0] || sel.agent;
    const crumb = h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted)
      .child(div().child(sel.kind === "today" ? "Сегодня" : "History"))
      .child(svg(ICON("chevron-right")).size(12).text_color(t.dim))
      .child(div().child(place));
    const meta = h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted)
      .child(sel.doc ? svg(ICON("file-text")).size(14).text_color(t.muted) : agentIcon(agent, 14, t)).child(div().child(place))
      .when(days.length > 0, (x) => x.child(div().text_color(t.dim).child("·")).child(div().child(range(days))))
      .when(Boolean(sel.status) && sel.status !== "in_progress" && sel.status !== "в работе", (x) => x.child(this.chip(t, sel.status)))
      .when(sel.status === "in_progress" || sel.status === "в работе", (x) => x.child(div().text_color(t.dim).child("·")).child(div().child("в работе")));
    const title = div().text_size(21).line_height("28px").font_semibold().text_color(t.foreground)
      .child(`${sel.key && !sel.title.includes(sel.key) ? sel.key + " " : ""}${sel.title}`);
    const summary = latest ? div().min_w(0).text_size(14).line_height("22px").text_color(t.foreground)
      .child(TextView.markdown("hm-sum", md(latest)).selectable(true)) : null;

    const col = v_flex().w_full().max_w(780).mx_auto().px(40).pt(32).pb(48).gap(14)
      .child(crumb).child(v_flex().gap(8).pt(8).child(meta).child(title))
      .when(Boolean(summary), (x) => x.child(summary))
      .when(!sel.doc || Boolean(sel.task), (x) => x.child(this.nextCard(t, sel, det)))
      .child(this.from(t, sel))
      .children(this.sections(t, sel, det));
    return v_flex().id("hm-root").size_full().bg(t.background).text_color(t.foreground).overflow_y_scrollbar().child(col);
  }

  // «Дальше»: what one click does now (open the space, continue the closed task, continue the newest chat).
  nextCard(t, sel, det) {
    const task = sel.task;
    const sp = task?.space && spaces().find((s) => s.id === task.space || s.id.endsWith(`/${task.space}`));
    let label, text, btn;
    if (task && (task.open || sp)) {
      const st = sp?.status;
      label = "Спейс открыт";
      text = st === "working" ? "Агент работает." : st === "blocked" ? "Агент ждёт твоего ответа." : st === "done" ? "Агент закончил, ты ещё не смотрел." : "Агенты простаивают.";
      btn = "Открыть спейс";
    } else if (task) {
      label = "Дальше";
      text = task.done
        ? `Задача закрыта ${ddmm(iso(new Date(task.done)))}. Её спейс откроется снова: рабочие копии вернутся из ветки, агенты продолжат свои разговоры.`
        : "Спейс задачи закрыт. Он откроется снова, агенты продолжат свои разговоры.";
      btn = "Продолжить";
    } else {
      label = "Дальше";
      const s = det?.sessions?.[0];
      text = !det ? "Ищу чаты этой записи…" : s
        ? `Продолжится последний чат (${ddmm(s.date)} ${s.start ?? ""}, ${s.agent}) в новой вкладке, в его папке.`
        : "Чатов за эти дни не нашлось: продолжать нечего.";
      btn = det && s ? "Продолжить" : null;
    }
    const busy = this.busy;
    const primary = btn ? h_flex().id("hm-go").h(32).px(14).gap(8).items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground)
      .text_size(13).font_medium().cursor_pointer().hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => this.mainGo(sel, cx))
      .child(busy ?? btn) : null;
    const tracker = sel.url ? h_flex().id("hm-url").h(32).px(14).items_center().rounded(7).bg(t.selected).text_size(13).font_medium()
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openUrl(sel.url, sel.openWith))
      .child(sel.key ? `Открыть ${sel.key}` : "Открыть задачу") : null;
    return v_flex().mt(6).p(16).gap(10).rounded(10).border_1().border_color(t.border)
      .child(h_flex().gap(6).items_center().text_size(12.5).text_color(t.muted)
        .child(svg(ICON(task?.open ? "git-fork" : "corner-down-right")).size(13).text_color(t.accent)).child(label))
      .child(div().text_size(14).line_height("21px").font_medium().text_color(t.foreground).child(text))
      .when(Boolean(primary || tracker), (x) => x.child(h_flex().gap(8).pt(2).when(Boolean(primary), (y) => y.child(primary)).when(Boolean(tracker), (y) => y.child(tracker))))
      .when(Boolean(this.note), (x) => x.child(div().text_size(12).text_color(this.note?.bad ? t.blocked : t.muted).child(this.note?.text ?? "")));
  }

  mainGo(sel, cx) {
    if (this.busy) return;
    this.busy = "Открываю…"; this.note = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const msg = await continueEntry(det(sel, this.det));
        if (msg) this.note = { text: msg, bad: true };
      } catch (e) { this.note = { text: String(e?.message ?? e), bad: true }; }
      this.busy = null;
      cx.notify();
    });
    function det(s, d) { return d?.sessions?.length && !s.task ? { ...s, sessions: d.sessions } : s; }
  }

  from(t, sel) {
    const srcs = [];
    for (const r of sel.recs ?? []) {
      const s = r.source === "сводка" ? "сводка агента в worklog" : SOURCE[r.source] ?? r.source;
      if (!srcs.includes(s)) srcs.push(s);
    }
    if (sel.kind === "today") srcs.unshift("worklog за сегодня");
    if (sel.task) srcs.push(`папка задачи ${sel.task.key}`);
    return h_flex().gap(4).flex_wrap().text_size(12).text_color(t.dim)
      .child(div().font_medium().text_color(t.muted).child("Откуда:"))
      .child(div().child([...new Set(srcs)].join(", ") + "."));
  }

  sections(t, sel, det) {
    const out = [];
    const head = (label, right) => h_flex().pt(18).pb(4).gap(8).items_center().text_size(12.5).font_medium().text_color(t.muted)
      .child(div().child(label)).when(Boolean(right), (x) => x.child(div().font_normal().text_color(t.dim).child(right)));
    const line = (id, icon, cells, onClick) => h_flex().id(id).min_h(28).gap(8).items_center().border_b_1().border_color(t.border).text_size(12.5)
      .when(Boolean(onClick), (x) => x.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick))
      .when(Boolean(icon), (x) => x.child(svg(ICON(icon)).size(13).flex_none().text_color(t.muted)))
      .children(cells);

    // the result card of a closed task, or its «Итог»
    const card = (sel.recs ?? []).find((r) => r.source === "итог" && r.text) ?? (sel.task?.done ? (sel.recs ?? []).find((r) => r.source === "задача" && r.text) : null);
    if (card) {
      out.push(head("Итог", ddmm(card.date)));
      out.push(div().p(12).rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(13).line_height("20px")
        .child(TextView.markdown("hm-card", md(card.text)).selectable(true)));
    }

    // what each day says (newest first)
    const recs = (sel.recs ?? []).filter((r) => r !== card && r.text);
    if (recs.length > 1 || (recs.length === 1 && recs[0].text !== ((sel.recs ?? []).find((r) => r.text)?.text))) {
      out.push(head("По дням"));
      recs.slice(0, 14).forEach((r, i) => out.push(h_flex().gap(12).items_start().py(6).border_b_1().border_color(t.border).text_size(12.5).line_height("18px")
        .child(v_flex().flex_none().w(84).child(div().text_color(t.foreground).child(ddmm(r.date)))
          .child(div().text_size(11.5).text_color(t.dim).child(SOURCE[r.source] ?? r.source)))
        .child(div().flex_1().min_w(0).child(TextView.markdown(`hm-day-${i}`, md(r.text)).selectable(true)))));
    }

    // chats: a click continues that conversation in a new tab
    const sessions = det?.sessions ?? [];
    if (sel.doc && !sessions.length) return out;
    out.push(head("Чаты", det ? (sessions.length ? `${sessions.length} · клик продолжит разговор в новой вкладке` : "") : "ищу…"));
    if (det && !sessions.length) out.push(div().text_size(12.5).text_color(t.dim).child("В worklog за эти дни чатов этой записи нет."));
    sessions.slice(0, 12).forEach((s, i) => out.push(line(`hm-chat-${i}`, null, [
      agentIcon(s.agent, 13, t),
      div().flex_none().w(110).text_color(t.muted).child(`${ddmm(s.date)} ${s.start ?? ""}–${s.end ?? ""}`),
      div().flex_1().min_w(0).truncate().child(s.title || s.id),
      svg(ICON("arrow-up-right")).size(13).flex_none().text_color(t.accent),
    ], (_e, cx) => { openChat({ id: sel.ns, on: sel.on }, s).catch((e) => { this.note = { text: String(e?.message ?? e), bad: true }; cx.notify(); }); })));
    if (sessions.length > 12) out.push(div().text_size(12).text_color(t.dim).child(`и ещё ${sessions.length - 12}`));

    // commits and MRs
    const mrs = [...(det?.mrs ?? [])];
    for (const m of sel.mrs ?? []) if (!mrs.some((x) => x.title === m || x.url === m)) mrs.push({ title: m, url: "" });
    const commits = det?.commits || sel.commits || 0;
    if (mrs.length || commits) {
      out.push(head("Коммиты и MR"));
      mrs.forEach((m, i) => out.push(line(`hm-mr-${i}`, "git-pull-request", [
        div().flex_1().min_w(0).truncate().text_color(m.url ? t.accent : t.foreground).child(m.title || m.url),
        div().flex_none().text_color(t.dim).child(m.state ?? ""),
      ], m.url ? () => openUrl(m.url, sel.openWith) : null)));
      if (commits) out.push(line("hm-commits", "git-commit", [div().child(`коммитов: ${commits}`),
        div().flex_none().text_color(t.dim).child((sel.repos ?? []).join(", "))]));
    }
    for (const e of det?.errors ?? []) out.push(div().pt(6).text_size(11.5).text_color(t.blocked).child(`worklog ${e}`));
    return out;
  }
}
