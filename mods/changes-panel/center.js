// The main part of Changes (variant ia-n3, picked 2026-12-21): one space's repo in the centre, full width.
// Which space: the one whose branch chip was clicked in Spaces (shared `changes.target` = { space, machine, folder }),
// while that space is the one shown; else the shown space's repo (its focused terminal's folder).
// Header: repo, branch, «↑N не запушено», «N файлов +A −D», the branch's MR («!313 · title» or «MR нет»), Push (never
// forced, on a second press), ✕ back to the terminals. Left: the changed files as a nested, foldable tree like
// GitLab's MR «Changes» (per-folder and per-file +/−). Right: the picked file's diff with the MR's open threads under
// their lines, and a selector «Все N коммитов и рабочая копия» / one commit. A hidden world's space (shared
// `worlds.hidden`) shows nothing.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, Popup } from "gpui-base";
import { theme, shared, run, spaces, window, nextCommand, readTextFile } from "herdr";
import {
  ICON, READ, helper, git, errText, location, showing, loadOpenWith, openUrl, agentFor, sendTo, threadPrompt, threadUrl, clean, short,
  nthreads, nfiles, ncommits, when, fname, fdir, alpha, chip, button, fileMark, stats, mono,
} from "./lib.js";

const MAX_ROWS = 4000;
const STATE_TTL = 60000, MR_TTL = 180000;
const untab = (s) => s.replace(/[^\t]*\t/g, (x) => x.slice(0, -1).padEnd((x.length - 1) - ((x.length - 1) % 4) + 4));
const cut = (s) => (s.length > 600 ? `${s.slice(0, 600)}…` : s);
const placeKey = (p) => (p ? `${p.machine ?? ""}|${p.space}|${p.cwd}` : "");
const mrKey = (machine, r) => `${machine ?? ""}|${r.host}|${r.project}|${r.branch}`;
// Hidden by the current mode or ⌘⌥0: the space's machine, or the world of the folder it shows under in Spaces.
const hiddenWorlds = () => new Set(shared("worlds.hidden") ?? []);
function spaceHidden(s) {
  const h = hiddenWorlds();
  if (!h.size || !s) return false;
  if (s.machine && h.has(s.machine)) return true;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  return Boolean(g?.world && h.has(g.world));
}
// The shown place is hidden: its machine, or its space (by machine or the world of its folder in Spaces).
const hidden = (machine, space) => (Boolean(machine) && hiddenWorlds().has(machine)) || spaceHidden(spaces().find((s) => s.id === space));

// A unified diff (one file or many) as files with numbered rows.
function parseDiff(text) {
  const files = [];
  let f = null, o = 0, n = 0;
  const start = () => { f = { path: null, old: null, rows: [], a: 0, d: 0, bin: false, added: false, deleted: false }; files.push(f); };
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) { start(); continue; }
    if (!f) start();
    if (!f.rows.length) {
      if (line.startsWith("+++ ")) { const p = line.slice(4); if (p === "/dev/null") f.deleted = true; else f.path = p.replace(/^b\//, ""); continue; }
      if (line.startsWith("--- ")) { const p = line.slice(4); if (p === "/dev/null") f.added = true; else f.old = p.replace(/^a\//, ""); continue; }
      if (line.startsWith("Binary files")) { f.bin = true; continue; }
      if (line.startsWith("new file")) { f.added = true; continue; }
      if (line.startsWith("deleted file")) { f.deleted = true; continue; }
    }
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) { o = +m[1]; n = +m[2]; f.rows.push({ k: "h", text: line }); continue; }
    if (!f.rows.length) continue;
    const c = line[0], body = cut(untab(line.slice(1)));
    if (c === "+") { f.rows.push({ k: "+", n: n++, text: body }); f.a++; }
    else if (c === "-") { f.rows.push({ k: "-", o: o++, text: body }); f.d++; }
    else if (c === " ") { f.rows.push({ k: " ", o: o++, n: n++, text: body }); }
  }
  for (const x of files) x.path ??= x.old;
  return files.filter((x) => x.path);
}

// `git … --numstat -z` and `--name-status -z` as files { path, st, a, d, bin }.
function fileList(numstat, names) {
  const kinds = {}, parts = names.replace(/^\s+/, "").split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) kinds[parts[i + 1]] = parts[i][0];
  const out = [];
  for (const e of numstat.replace(/^\s+/, "").split("\0")) {
    const p = e.split("\t");
    if (p.length < 3) continue;
    const path = p.slice(2).join("\t");
    out.push({ path, st: kinds[path] ?? "M", a: +p[0] || 0, d: +p[1] || 0, bin: p[0] === "-" });
  }
  return out.sort((x, y) => (x.path < y.path ? -1 : 1));
}

// The files as GitLab's tree: folders with their +/− sums, a folder holding only one folder and no files shown as one
// row («mods/rail»). Files first, then folders, each by name (as the picked mock has it).
function buildTree(files) {
  const root = { name: "", path: "", dirs: new Map(), files: [], a: 0, d: 0, n: 0 };
  for (const f of files) {
    const parts = f.path.split("/");
    let node = root;
    root.a += f.a; root.d += f.d; root.n++;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("/");
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path, dirs: new Map(), files: [], a: 0, d: 0, n: 0 });
      node = node.dirs.get(parts[i]);
      node.a += f.a; node.d += f.d; node.n++;
    }
    node.files.push(f);
  }
  const squash = (node) => {
    for (const [k, c] of node.dirs) {
      let x = c;
      while (!x.files.length && x.dirs.size === 1) { const only = [...x.dirs.values()][0]; x = { ...only, name: `${x.name}/${only.name}` }; }
      node.dirs.set(k, x);
      squash(x);
    }
  };
  squash(root);
  return root;
}

// The tree as rows, folded folders closed; and the files in that order (for ↑/↓ and the first pick).
function treeRows(root, folded) {
  const rows = [], order = [];
  const walk = (node, depth) => {
    for (const f of [...node.files].sort((x, y) => (fname(x.path) < fname(y.path) ? -1 : 1))) { rows.push({ t: "f", f, depth }); order.push(f); }
    for (const d of [...node.dirs.values()].sort((x, y) => (x.name < y.name ? -1 : 1))) {
      const shut = folded.has(d.path);
      rows.push({ t: "d", d, depth, shut });
      if (!shut) walk(d, depth + 1);
      else collect(d);
    }
  };
  const collect = (node) => { order.push(...node.files); for (const d of node.dirs.values()) collect(d); };
  walk(root, 0);
  return { rows, order };
}

export class Center {
  constructor(cx) {
    this.scroll = ScrollHandle.new();
    this.treeScroll = ScrollHandle.new();
    this.states = new Map();   // place key -> { state, at, error, loading }
    this.mrs = new Map();      // mr key -> { mr, at, error, loading }
    this.commitFiles = new Map(); // machine|wt|sha -> { files, error }
    this.repoPick = {};        // place key -> repo name
    this.view = {};            // place key|repo -> { src: "all" | sha, path, folded: Set }
    this.doc = null; this.docKey = null;
    this.sent = {}; this.note = null; this.busy = null; this.confirm = null;
    this.menu = false; this.menuShut = 0;
    loadOpenWith();
    cx.timer.every(20000, (cx) => this.tick(cx));
    // Dev hooks (`herdr-app do changes-panel.next`): the next or previous file, the next commit in the selector
    // («commit»), all of them again («all»), fold or open the first folder («fold»).
    cx.spawn(async (cx) => {
      for (;;) { const c = String(await nextCommand()).split(".").pop(); this.command(c, cx); cx.notify(); }
    });
  }

  command(c, cx) {
    const r = this.repo(), v = this.v();
    if (!r || !v) return;
    if (c === "next" || c === "prev") this.step(c === "next" ? 1 : -1);
    if (c === "all") this.setSrc("all");
    if (c === "commit") { const i = r.commits.findIndex((x) => x.sha === v.src); const x = r.commits[(i + 1) % Math.max(1, r.commits.length)]; if (x) this.setSrc(x.sha, cx); }
    if (c === "fold") { const d = this.lastTree?.rows.find((x) => x.t === "d"); if (d) this.toggle(d.d.path); }
  }

  // ---- where and what ----

  // The clicked chip's space while it is the one shown, else the shown space where its focused terminal is.
  place() {
    const tg = shared("changes.target"), active = spaces().find((s) => s.active);
    if (!active) return null;
    if (tg?.space === active.id && tg.folder) return { space: active.id, name: active.name, machine: tg.machine ?? active.machine ?? null, cwd: tg.folder };
    return location();
  }

  entry() { return this.states.get(this.key); }
  repo() {
    const list = (this.entry()?.state?.repos ?? []).filter((r) => !r.missing);
    return list.find((r) => r.name === this.repoPick[this.key]) ?? list[0] ?? null;
  }
  mrEntry() { const r = this.repo(); return r?.host && r.branch && r.branch !== r.base ? this.mrs.get(mrKey(this.machine, r)) : null; }
  v() {
    const r = this.repo();
    if (!r) return null;
    const k = `${this.key}|${r.name}`;
    this.view[k] ??= { src: "all", path: null, folded: new Set() };
    return this.view[k];
  }

  visible() { return showing("center", "center-changes"); }

  tick(cx) {
    if (!this.key || window()?.visible === false || !this.visible()) return;
    const e = this.entry();
    if (e && !e.loading && Date.now() - e.at > STATE_TTL) this.loadState(cx);
    else this.loadMr(cx, false);
  }

  switchTo(p, cx) {
    this.key = placeKey(p); this.machine = p?.machine ?? null; this.space = p?.space ?? null; this.spaceName = p?.name ?? "";
    this.note = null; this.confirm = null; this.menu = false;
    const e = this.entry();
    if (p && !hidden(this.machine, this.space) && (!e || Date.now() - e.at > 5000)) this.loadState(cx);
  }

  loadState(cx, { fetch = false } = {}) {
    const key = this.key, p = this.place();
    if (!p || placeKey(p) !== key) return;
    const e = this.states.get(key) ?? { state: null, at: 0 };
    if (e.loading) return;
    e.loading = true; this.states.set(key, e);
    cx.spawn(async (cx) => {
      try {
        if (fetch) for (const r of (e.state?.repos ?? []).filter((x) => !x.missing)) {
          const f = await git(p.machine, r.wt, ["fetch", "--quiet", "origin"], 180000);
          if (!f.ok) this.note = { text: `${r.name}: fetch не прошёл: ${short(f.err, 160)}`, bad: true };
        }
        e.state = await helper(p.machine, "state", { cwd: p.cwd });
        e.error = null;
      } catch (err) { e.error = errText(err); }
      e.at = Date.now(); e.loading = false;
      if (this.key === key) this.loadMr(cx, fetch);
      cx.notify();
    });
    cx.notify();
  }

  // The branch's MR, read only, every 3 minutes at most (a branch that is its base has none).
  loadMr(cx, force) {
    const r = this.repo(), machine = this.machine;
    if (!r?.host || !r.branch || r.branch === r.base) return;
    const k = mrKey(machine, r), m = this.mrs.get(k) ?? { at: 0 };
    if (m.loading || (!force && Date.now() - m.at < MR_TTL)) return;
    m.loading = true; this.mrs.set(k, m);
    cx.spawn(async (cx) => {
      try { const out = await helper(machine, "mr", { host: r.host, project: r.project, branch: r.branch }); m.mr = out.mr; m.error = null; }
      catch (err) { m.error = errText(err); }
      m.at = Date.now(); m.loading = false; cx.notify();
    });
  }

  // The files the selector shows: all the branch's commits with the working copy, or one commit's.
  files(r, v, cx) {
    if (v.src === "all") return { files: r.all ?? r.files ?? [] };
    const k = `${this.machine ?? ""}|${r.wt}|${v.src}`, c = this.commitFiles.get(k);
    if (c) return c;
    const e = { files: null, error: null };
    this.commitFiles.set(k, e);
    const on = this.machine;
    cx.spawn(async (cx) => {
      const a = await git(on, r.wt, [...READ, "show", "--format=", "--numstat", "-z", "--no-renames", v.src]);
      const b = await git(on, r.wt, [...READ, "show", "--format=", "--name-status", "-z", "--no-renames", v.src]);
      if (a.ok && b.ok) e.files = fileList(a.out, b.out); else { e.error = a.err || b.err; e.files = []; }
      cx.notify();
    });
    return e;
  }

  setSrc(src, cx) { const v = this.v(); if (!v) return; v.src = src; v.path = null; this.menu = false; this.scroll.scroll_to_item(0); cx?.notify(); }
  toggle(path) { const v = this.v(); if (!v) return; v.folded.has(path) ? v.folded.delete(path) : v.folded.add(path); }
  step(k) {
    const order = this.lastTree?.order ?? [], v = this.v();
    if (!order.length || !v) return;
    const i = order.findIndex((f) => f.path === v.path);
    const n = order[Math.max(0, Math.min(order.length - 1, i + k))];
    if (n) { v.path = n.path; this.revealIn(v, n.path); }
  }
  // A picked file's folders open.
  revealIn(v, path) { for (const d of [...v.folded]) if (path.startsWith(`${d}/`)) v.folded.delete(d); }

  // ---- the diff of the picked file ----

  loadDoc(r, v, f, cx) {
    const on = this.machine, src = v.src;
    const doc = { path: f.path, src, f, loading: true, files: [] };
    this.doc = doc;
    cx.spawn(async (cx) => {
      try {
        let text;
        if (src !== "all") {
          const g = await git(on, r.wt, [...READ, "show", "--format=", "--no-color", "--no-ext-diff", "--no-renames", src, "--", f.path]);
          if (!g.ok) throw new Error(g.err);
          text = g.out;
        } else if (f.st === "?") {
          const body = await readTextFile(`${r.wt}/${f.path}`, { on });
          if (body === null) throw new Error("файл не прочитать (двоичный или больше 1 МБ)");
          if (body.includes("\0")) { doc.files = [{ path: f.path, rows: [], a: 0, d: 0, bin: true, added: true }]; text = null; }
          else { const ls = body.replace(/\n$/, "").split("\n"); text = `--- /dev/null\n+++ b/${f.path}\n@@ -0,0 +1,${ls.length} @@\n${ls.map((l) => `+${l}`).join("\n")}`; }
        } else {
          const from = r.mb || "HEAD";
          const g = await git(on, r.wt, [...READ, "diff", "--no-color", "--no-ext-diff", "--no-renames", from, "--", f.path]);
          if (!g.ok) throw new Error(g.err);
          text = g.out;
        }
        if (text !== null) doc.files = parseDiff(text);
        if (!doc.files.length) doc.files = [{ path: f.path, rows: [], a: 0, d: 0, empty: true }];
      } catch (e) { doc.error = errText(e); }
      doc.loading = false;
      if (this.doc === doc) { this.layoutDoc(doc, r); cx.notify(); }
    });
  }

  // Threads under their lines: in the branch's whole diff only, and only for a file the working copy doesn't change
  // (a commit's numbers, or uncommitted edits, are other lines than the MR's).
  layoutDoc(doc, r) {
    const mr = this.mrEntry()?.mr;
    const dirty = (r.work ?? []).some((w) => w.path === doc.path);
    const threads = doc.src === "all" && !dirty ? (mr?.threads ?? []) : [];
    const items = []; let rows = 0;
    for (const f of doc.files) {
      const mine = threads.filter((x) => x.path === f.path);
      const placed = new Set(), at = new Map();
      for (const x of mine) {
        const i = f.rows.findIndex((row) => (x.line != null ? row.n === x.line && row.k !== "-" : x.old_line != null && row.o === x.old_line && row.k === "-"));
        if (i >= 0) { at.set(i, [...(at.get(i) ?? []), x]); placed.add(x.id); }
      }
      for (const x of mine.filter((y) => !placed.has(y.id) && !y.resolved)) items.push({ t: "th", th: x, away: true });
      if (f.bin) items.push({ t: "msg", text: "Двоичный файл: текста для сравнения нет." });
      else if (f.empty) items.push({ t: "msg", text: "Текстовых отличий нет." });
      f.rows.forEach((row, i) => {
        if (rows >= MAX_ROWS) return;
        rows++;
        items.push({ t: "row", row, hot: at.has(i) });
        for (const x of at.get(i) ?? []) items.push({ t: "th", th: x });
      });
      if (rows >= MAX_ROWS) { items.push({ t: "msg", text: "Дальше дифф не показан: он слишком длинный." }); break; }
    }
    doc.items = items;
    doc.threadsText = JSON.stringify(mr?.threads ?? null);
    const big = Math.max(0, ...doc.files.flatMap((f) => f.rows.map((row) => Math.max(row.o ?? 0, row.n ?? 0))));
    doc.numW = Math.max(46, String(big).length * 7.6 + 14);
    doc.threads = threads.filter((x) => x.path === doc.path);
  }

  // ---- the owner's clicks that write ----

  act(name, fn, cx) {
    if (this.busy) return;
    this.busy = name; this.note = null; cx.notify();
    cx.spawn(async (cx) => {
      try { await fn(cx); } catch (err) { this.note = { text: errText(err), bad: true }; }
      this.busy = null; cx.notify();
    });
  }

  // Push the branch on a second press, never forced; sets the upstream when there is none.
  push(r, cx) {
    if (!r?.branch) return;
    if (this.confirm !== "push") { this.confirm = "push"; cx.notify(); return; }
    this.confirm = null;
    const machine = this.machine;
    this.act("push", async (cx) => {
      const up = r.upstream, slash = up ? up.indexOf("/") : -1;
      // Only to a branch of its own name: an upstream of another name (origin/main) is never pushed onto.
      const args = up && slash > 0 && up.slice(slash + 1) === r.branch ? ["push", up.slice(0, slash), `HEAD:${r.branch}`] : up ? ["push", "origin", `HEAD:${r.branch}`] : ["push", "-u", "origin", r.branch];
      const p = await git(machine, r.wt, args, 180000);
      if (!p.ok) {
        if (/rejected|non-fast-forward|fetch first/i.test(p.err)) throw new Error("origin не принял push: там есть коммиты, которых нет здесь (или ветку переписали rebase-ом). Силой отсюда не пушу.");
        throw new Error(`push: ${short(p.err, 220)}`);
      }
      this.note = { text: `Запушено: ${ncommits(r.unpushed)} в ${up || `origin/${r.branch}`}.` };
      this.loadState(cx);
    }, cx);
  }

  give(th, cx) {
    const s = this.entry()?.state;
    const ctx = { space: this.space, executor: s?.executor ? (this.machine ? `${this.machine}/${s.executor}` : s.executor) : null };
    const to = agentFor(ctx), mr = this.mrEntry()?.mr;
    if (!to) { this.note = { text: "В этом спейсе нет агента: некому отдать тред.", bad: true }; cx.notify(); return; }
    this.busy = th.id; cx.notify();
    cx.spawn(async (cx) => {
      try { await sendTo(to, threadPrompt(th, mr)); this.sent[th.id] = true; this.note = { text: `Тред отдан агенту (${to}). Что сделал и что ответить, он покажет в своём терминале.` }; }
      catch (e) { this.note = { text: `Не отправить: ${errText(e)}`, bad: true }; }
      this.busy = null; cx.notify();
    });
  }

  // ---- drawing ----

  render(cx) {
    const p = this.place();
    if (placeKey(p) !== this.key) this.switchTo(p, cx);
    const t = theme();
    const root = v_flex().id("cp-main").size_full().bg(t.background).text_color(t.foreground).text_size(13).overflow_hidden();
    if (!p || hidden(this.machine, this.space)) return root.child(this.header(t, null)).child(this.empty(t, "Changes показывает репозиторий спейса, который открыт."));
    const e = this.entry(), s = e?.state, r = this.repo();
    root.child(this.header(t, r));
    if (this.note) root.child(this.noteLine(t));
    if (!s) return root.child(this.empty(t, e?.error ? `Не прочитать репозиторий: ${e.error}` : "Читаю git…"));
    if (!r) return root.child(this.empty(t, s.task ? "У задачи нет рабочих копий репозиториев." : `Здесь нет git-репозитория: ${s.cwd}`));
    const v = this.v(), list = this.files(r, v, cx);
    if (!list.files) return root.child(this.empty(t, "Читаю коммит…"));
    const tree = treeRows(buildTree(list.files), v.folded);
    this.lastTree = tree;
    if (!tree.order.some((f) => f.path === v.path)) v.path = tree.order[0]?.path ?? null;
    const f = tree.order.find((x) => x.path === v.path) ?? null;
    // The diff again when the file, the source or its numbers changed; threads again when GitLab's changed.
    const dk = f ? `${this.key}|${r.name}|${v.src}|${f.path}|${r.head}|${f.a}|${f.d}` : null;
    if (dk !== this.docKey) { this.docKey = dk; this.doc = null; if (f) { this.loadDoc(r, v, f, cx); this.scroll.scroll_to_item(0); } }
    const mr = this.mrEntry()?.mr;
    if (this.doc?.items && JSON.stringify(mr?.threads ?? null) !== this.doc.threadsText) this.layoutDoc(this.doc, r);
    return root.child(h_flex().flex_1().min_h(0)
      .child(this.treeView(t, r, v, tree, list))
      .child(this.diffView(t, r, v, f, tree)));
  }

  empty(t, text) { return div().px(24).py(18).text_size(13).text_color(t.muted).child(text); }

  noteLine(t) {
    const n = this.note;
    return h_flex().flex_none().px(24).py(6).gap(8).items_start().border_b(1).border_color(t.border)
      .bg(n.bad ? alpha(t.ansi1, 0.06) : alpha(t.accent, 0.05))
      .child(div().flex_1().min_w(0).text_size(12.5).line_height("18px").text_color(n.bad ? "#8f3030" : t.muted).child(n.text))
      .child(div().id("cp-note-x").flex_none().text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.note = null; cx.notify(); }).child("×"));
  }

  // repo · ⑂ branch · ↑N не запушено · N файлов +A −D · MR …        [Push] ✕
  header(t, r) {
    const dot = () => div().flex_none().text_color(t.dim).child("·");
    const e = this.entry(), m = this.mrEntry(), mr = m?.mr;
    const loading = e?.loading || m?.loading;
    const bar = h_flex().flex_none().h(52).pl(24).pr(14).gap(10).items_center().border_b(1).border_color(t.border).whitespace_nowrap().text_size(13);
    if (!r) return bar.child(div().text_size(15).font_semibold().child("Changes")).child(div().flex_1()).child(this.closeBtn(t));
    const repos = (e?.state?.repos ?? []).filter((x) => !x.missing);
    const all = r.all ?? r.files ?? [];
    const a = all.reduce((x, f) => x + f.a, 0), d = all.reduce((x, f) => x + f.d, 0);
    bar.child(div().flex_none().text_size(15).font_semibold().child(r.name));
    if (repos.length > 1) bar.child(h_flex().flex_none().gap(4).children(repos.filter((x) => x.name !== r.name).map((x) =>
      div().id(`cp-repo-${x.name}`).h(22).px(7).rounded(5).border_1().border_color(t.border).text_size(12).line_height("20px").text_color(t.muted)
        .cursor_pointer().hover((s) => s.text_color(t.foreground).bg(t.selected)).tooltip("Показать этот репозиторий задачи")
        .on_click((_e, cx) => { this.repoPick[this.key] = x.name; this.docKey = null; this.loadMr(cx, false); cx.notify(); }).child(x.name))));
    bar.child(h_flex().flex_none().gap(5).items_center().text_color(t.muted)
      .child(svg(ICON("branch")).size(14).flex_none().text_color(t.muted)).child(div().max_w(260).truncate().child(r.branch || r.head || "")));
    // «↑A к main» / «↓B от main»: against origin/<base>; «N не запушено»: against the branch's own remote (on the base
    // branch itself one number, «↑N не запушено»). The same words as the chip's card in Spaces.
    const own = r.branch && r.branch === r.base;
    const facts = [];
    if (!own && r.has_base && r.ahead > 0) facts.push([[`↑${r.ahead}`, t.ansi2], [`к ${r.base}`, null]]);
    if (r.has_base && r.behind > 0) facts.push([[`↓${r.behind}`, t.ansi1], [own ? "позади origin" : `от ${r.base}`, null]]);
    if (r.unpushed > 0) facts.push(own ? [[`↑${r.unpushed}`, t.ansi2], ["не запушено", null]] : [[`${r.unpushed} не запушено`, null]]);
    for (const f of facts) bar.child(dot()).child(h_flex().flex_none().gap(4).children(f.map(([x, c]) => div().when(Boolean(c), (e) => e.text_color(c)).child(x))));
    bar.child(dot()).child(h_flex().flex_none().gap(5).child(nfiles(all.length)).child(stats(t, a, d, 13)));
    // The MR: «!313 · title» (a click opens it), «MR нет», or nothing while it's being read.
    if (r.branch && r.branch !== r.base && r.host) {
      if (mr) {
        const open = (mr.threads ?? []).filter((x) => !x.resolved && !x.bot).length;
        const st = mr.state === "merged" ? chip(t, "влит", "green") : mr.state === "closed" ? chip(t, "закрыт", "grey") : mr.draft ? chip(t, "черновик", "grey") : null;
        bar.child(dot()).child(h_flex().id("cp-mr").flex_1().min_w(0).gap(5).items_center().text_color(t.muted).cursor_pointer()
          .hover((s) => s.text_color(t.foreground)).tooltip(`Открыть ${mr.ref} в браузере`).on_click(() => openUrl(mr.url))
          .child(svg(ICON("mr")).size(14).flex_none().text_color(t.muted))
          .child(div().flex_none().child(mr.id)).when(Boolean(st), (x) => x.child(st))
          .when(open > 0, (x) => x.child(div().flex_none().text_color("#8f3030").child(`· ${nthreads(open)}`)))
          .child(div().min_w(0).truncate().child(`· ${mr.title ?? ""}`)));
      } else if (m && !m.loading) bar.child(dot()).child(h_flex().flex_1().min_w(0).gap(5).items_center().text_color(t.muted)
        .child(svg(ICON("mr")).size(14).flex_none().text_color(t.muted)).child(div().truncate().child(m.error ? `MR не прочитать: ${m.error}` : "MR нет")));
      else bar.child(div().flex_1());
    } else if (r.branch && r.branch === r.base) {
      bar.child(dot()).child(h_flex().flex_1().min_w(0).gap(5).items_center().text_color(t.muted)
        .child(svg(ICON("mr")).size(14).flex_none().text_color(t.muted)).child("MR нет"));
    } else bar.child(div().flex_1());
    if (loading) bar.child(svg(ICON("spinner")).size(14).flex_none().text_color(t.dim).spin(900));
    bar.child(div().id("cp-refresh").w(28).h(28).flex_none().rounded(6).flex().items_center().justify_center().cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip("Fetch origin и обновить")
      .on_click((_e, cx) => { this.commitFiles.clear(); this.docKey = null; this.loadState(cx, { fetch: true }); })
      .child(svg(ICON("refresh")).size(14)));
    if (r.unpushed > 0 && r.branch) {
      const ask = this.confirm === "push";
      bar.child(button(t, "cp-push", ask ? `Push в ${r.upstream || `origin/${r.branch}`}? Ещё раз` : "Push", (_e, cx) => this.push(r, cx),
        { kind: ask ? "pri" : "sec", sm: false, icon: svg(ICON("push")).size(13).flex_none(), busy: this.busy === "push", tooltip: "git push без force" }));
    }
    return bar.child(this.closeBtn(t));
  }

  closeBtn(t) {
    return div().id("cp-close").w(28).h(28).flex_none().rounded(6).flex().items_center().justify_center().cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip("Назад к терминалам")
      .on_click(() => run("layout.select", { stack: "center", child: "center-main" }))
      .child(svg("mods/workspace-chrome/x.svg").size(15));
  }

  // GitLab's file tree: folders with a chevron, their name and +/−; files with their status mark, threads and +/−.
  treeView(t, r, v, tree, list) {
    const threads = v.src === "all" ? (this.mrEntry()?.mr?.threads ?? []) : [];
    const out = [];
    if (list.error) out.push(div().px(14).py(8).text_size(12.5).text_color("#8f3030").child(list.error));
    if (!tree.order.length) out.push(div().px(14).py(8).text_size(12.5).text_color(t.dim)
      .child(v.src !== "all" ? "В коммите нет файлов." : r.has_base ? `Ветка и рабочая копия не отличаются от origin/${r.base}.` : "Рабочая копия чистая."));
    for (const row of tree.rows) {
      const pad = 10 + row.depth * 16;
      if (row.t === "d") {
        const d = row.d;
        out.push(h_flex().id(`cp-d-${d.path}`).flex_none().h(26).pl(pad).pr(12).gap(5).items_center().cursor_pointer()
          .text_size(12.5).text_color(t.muted).whitespace_nowrap().hover((s) => s.bg(t.selected))
          .on_click((_e, cx) => { this.toggle(d.path); cx.notify(); })
          .child(svg(ICON(row.shut ? "chevron-right" : "chevron-down")).size(12).flex_none().text_color(t.dim))
          .child(svg(ICON(row.shut ? "folder" : "folder-open")).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().child(d.name))
          .when(row.shut, (x) => x.child(div().flex_none().text_size(11.5).text_color(t.dim).child(String(d.n))))
          .child(stats(t, d.a, d.d)));
        continue;
      }
      const f = row.f, on = f.path === v.path;
      const n = threads.filter((x) => x.path === f.path && !x.resolved).length;
      out.push(h_flex().id(`cp-f-${f.path}`).flex_none().h(26).pl(pad + 17).pr(12).gap(7).items_center().cursor_pointer()
        .bg(on ? t.hover : "#fcfcfd").hover((s) => s.bg(on ? t.hover : t.selected)).tooltip(f.path)
        .on_click((_e, cx) => { v.path = f.path; cx.notify(); })
        .child(fileMark(t, f.st))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(fname(f.path)))
        .when(n > 0, (x) => x.child(h_flex().flex_none().gap(3).items_center().text_size(11.5).text_color("#8f3030")
          .child(svg(ICON("msg")).size(12).text_color("#8f3030")).child(String(n))))
        .child(f.bin ? div().flex_none().text_size(12).text_color(t.dim).child("bin") : stats(t, f.a, f.d)));
    }
    return div().w(330).flex_none().h_full().relative().border_r(1).border_color(t.border).bg("#fcfcfd")
      .child(v_flex().id("cp-tree").absolute().inset_0().overflow_y_scroll().track_scroll(this.treeScroll).py(8).children(out))
      .child(Scrollbar.vertical("cp-tree").absolute().inset_0());
  }

  // The selector: «Все N коммитов и рабочая копия», or one commit of the branch.
  allLabel(r) {
    const n = r.commits?.length ?? 0, w = (r.work ?? []).length;
    return n && w ? `Все ${ncommits(n)} и рабочая копия` : n ? `Все ${ncommits(n)}` : "Рабочая копия";
  }

  selector(t, r, v) {
    const c = v.src === "all" ? null : r.commits.find((x) => x.sha === v.src);
    const label = c ? c.s : this.allLabel(r);
    const trigger = h_flex().id("cp-sel").flex_none().max_w(420).h(28).px(10).gap(7).items_center().rounded(7).border_1().border_color(t.border)
      .bg(t.background).text_size(12.5).cursor_pointer().hover((s) => s.bg(t.selected))
      .on_click((_e, cx) => { if (Date.now() - this.menuShut > 200) this.menu = !this.menu; cx.notify(); })
      .child(svg(ICON("commit")).size(14).flex_none().text_color(t.muted))
      .when(Boolean(c), (x) => x.child(div().flex_none().font_family(mono()).text_size(11.5).text_color(t.dim).child(c.h)))
      .child(div().min_w(0).truncate().child(label))
      .child(svg(ICON("chevron-down")).size(13).flex_none().text_color(t.muted));
    const opt = (id, on, kids, go) => h_flex().id(id).flex_none().h(30).px(14).gap(10).items_center().cursor_pointer().whitespace_nowrap()
      .bg(on ? t.hover : t.popover ?? t.background).hover((s) => s.bg(t.selected)).on_click((_e, cx) => go(cx)).children(kids);
    const menu = v_flex().id("cp-sel-menu").w(540).max_h(420).py(6).rounded(10).border_1().border_color(t.border).bg(t.popover ?? t.background).shadow_lg()
      .overflow_y_scroll().text_size(12.5)
      .on_mouse_down_out((_e, cx) => { this.menu = false; this.menuShut = Date.now(); cx.notify(); })
      .child(opt("cp-sel-all", v.src === "all", [svg(ICON("file-modified")).size(14).flex_none().text_color(t.muted), div().min_w(0).truncate().child(this.allLabel(r))], (cx) => this.setSrc("all", cx)))
      .children(r.commits.map((x) => opt(`cp-sel-${x.sha}`, v.src === x.sha, [
        div().flex_none().w(64).font_family(mono()).text_size(11.5).text_color(t.dim).child(x.h),
        div().flex_1().min_w(0).truncate().child(x.s),
        div().flex_none().text_size(12).text_color(t.dim).child(when(x.at)),
      ], (cx) => this.setSrc(x.sha, cx))));
    return div().flex_none().relative().child(trigger)
      .child(Popup.new("cp-sel-pop", div().size(1)).absolute().bottom(-4).right(0).anchor("top_right").when(this.menu, (x) => x.content(menu)));
  }

  diffView(t, r, v, f, tree) {
    const d = this.doc;
    const ix = f ? tree.order.indexOf(f) : -1;
    const nav = (id, name, k, tip) => div().id(id).w(26).h(26).flex_none().rounded(6).flex().items_center().justify_center().text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => { this.step(k); cx.notify(); })
      .child(svg(ICON(name)).size(13));
    const open = (d?.threads ?? []).filter((x) => !x.resolved).length;
    const dirty = f && v.src === "all" && (r.work ?? []).some((w) => w.path === f.path);
    const head = h_flex().flex_none().h(44).pl(16).pr(14).gap(9).items_center().border_b(1).border_color(t.border).whitespace_nowrap().text_size(12.5)
      .when(Boolean(f), (x) => x.child(fileMark(t, f.st))
        .child(h_flex().flex_1().min_w(0).font_family(mono()).text_size(12.5)
          .child(div().min_w(0).truncate().text_color(t.muted).child(fdir(f.path) ? `${fdir(f.path)}/` : ""))
          .child(div().flex_none().child(fname(f.path))))
        .child(stats(t, f.a, f.d, 12.5))
        .when(Boolean(dirty), (y) => y.child(chip(t, "есть незакоммиченное", "blue")))
        .when(open > 0, (y) => y.child(div().flex_none().text_color("#8f3030").child(nthreads(open))))
        .when(ix >= 0 && tree.order.length > 1, (y) => y.child(div().flex_none().text_color(t.muted).child(`${ix + 1} из ${tree.order.length}`))
          .child(nav("cp-prev", "chevron-up", -1, "Предыдущий файл")).child(nav("cp-next", "chevron-down", 1, "Следующий файл"))))
      .when(!f, (x) => x.child(div().flex_1()))
      .child(this.selector(t, r, v));
    const body = !f ? div().p(20).text_color(t.dim).child("Файлов нет.")
      : !d || d.loading ? div().p(20).text_color(t.muted).child("Читаю дифф…")
      : d.error ? div().p(20).text_color("#8f3030").child(`Не прочитать дифф: ${d.error}`)
      : div().flex_1().min_h(0).relative()
        .child(v_flex().id("cp-diff").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).py(6).pb(40)
          .children((d.items ?? []).map((it) => this.item(t, it))))
        .child(Scrollbar.vertical("cp-diff").absolute().inset_0());
    return v_flex().flex_1().min_w(0).h_full().child(head).child(body);
  }

  item(t, it) {
    if (it.t === "row") return this.row(t, it.row, it.hot);
    if (it.t === "th") return this.card(t, it.th, it.away);
    return div().flex_none().px(20).py(10).text_size(12.5).text_color(t.muted).child(it.text);
  }

  row(t, row, hot) {
    const add = row.k === "+", del = row.k === "-", head = row.k === "h";
    const bg = add ? alpha(t.ansi2, 0.09) : del ? alpha(t.ansi1, 0.07) : head ? "#f3f5fa" : t.background;
    const nbg = add ? alpha(t.ansi2, 0.14) : del ? alpha(t.ansi1, 0.11) : null;
    const ncol = add ? "#5c8a68" : del ? "#a46262" : head ? "#b6bccb" : "#a3a6ae";
    const num = (v, strong) => div().w(this.doc?.numW ?? 46).flex_none().h_full().pr(9).text_right().text_size(11.5).text_color(strong ? "#8f3030" : ncol)
      .when(Boolean(nbg), (e) => e.bg(nbg)).when(strong, (e) => e.font_medium()).child(v == null ? "" : String(v));
    return h_flex().flex_none().h(20).w_full().bg(bg).font_family(mono()).text_size(12.5).line_height("20px").whitespace_nowrap()
      .child(num(head ? "⋯" : row.o, false)).child(num(head ? "⋯" : row.n, hot))
      .child(div().flex_1().min_w(0).pl(6).pr(20).truncate().text_color(head ? "#6f7a95" : t.foreground)
        .child(head ? row.text : `${add ? "+" : del ? "−" : " "} ${row.text}`));
  }

  // A thread as a card: who, when, where, its notes; «Ответить» opens it in the browser, «Отдать агенту» hands it on.
  card(t, th, away = false) {
    const mr = this.mrEntry()?.mr;
    const [first, ...rest] = th.notes ?? [];
    if (th.resolved) return h_flex().id(`cp-tc-${th.id}`).flex_none().ml(98).mr(22).my(6).px(12).py(7).gap(7).items_center().rounded(9)
      .border_1().border_color(t.border).bg("#fafafb").text_size(12.5).text_color(t.muted)
      .child(svg(ICON("circle-check")).size(13).flex_none().text_color(t.ansi2))
      .child(div().flex_1().min_w(0).truncate().child(`Решён · ${th.bot ? "бот" : th.who}: ${short(clean(first?.body ?? ""), 120)}`))
      .child(div().id(`cp-tc-open-${th.id}`).flex_none().text_color(t.accent).cursor_pointer().on_click(() => openUrl(threadUrl(th, mr))).child("открыть"));
    const sent = this.sent[th.id];
    const state = sent ? chip(t, "у агента", "blue") : th.replied ? chip(t, "ты ответил", "grey") : chip(t, "открыт", "red");
    const where = away ? (th.line ? `строка ${th.line}, её нет в этом диффе` : "весь файл") : th.line ? `строка ${th.line}` : "весь файл";
    return v_flex().id(`cp-tc-${th.id}`).flex_none().ml(98).mr(22).mt(6).mb(10).rounded(9).border_1()
      .border_color(t.border).bg(t.background).text_size(13).line_height("19px")
      .child(h_flex().px(12).pt(9).gap(7).items_center().text_size(12.5).text_color(t.muted)
        .child(svg(ICON(th.bot ? "bot" : "msg")).size(14).flex_none().text_color(t.muted))
        .child(div().font_medium().text_color(t.foreground).child(th.bot ? "бот ревью" : th.who))
        .child(div().child(when(first?.at))).child(div().text_color(t.dim).child("·")).child(div().min_w(0).truncate().child(where))
        .child(div().flex_1()).child(state))
      .child(div().pl(33).pr(12).pt(4).text_color(t.foreground).child(clean(first?.body ?? "")))
      .children(rest.map((n) => v_flex().ml(33).mr(12).mt(8).px(10).py(7).rounded(7).bg("#f6f6f8").text_size(12.5)
        .child(div().text_size(12).text_color(t.muted).child(`${n.who} · ${when(n.at)}`)).child(div().child(clean(n.body)))))
      .child(h_flex().pl(33).pr(12).pt(10).pb(10).gap(6).flex_wrap()
        .child(button(t, `cp-reply-${th.id}`, "Ответить", () => openUrl(threadUrl(th, mr)), { tooltip: "Откроет тред в браузере" }))
        .child(button(t, `cp-give-${th.id}`, sent ? "Отдано агенту" : "Отдать агенту", (_e, cx) => this.give(th, cx),
          { icon: svg(ICON("bot")).size(13).flex_none(), busy: this.busy === th.id, tooltip: "Отправит тред исполнителю задачи: он поправит код или подготовит ответ и покажет тебе" })));
  }
}
