// The side part of Changes: the focused space's repo (a task's worktrees, or the repo the focused terminal is in),
// its branch against main with one sync button, Push when commits aren't in origin, and four tabs: Изменения,
// Коммиты, MR, Ревью. What is picked goes to shared `changes.sel` for the main part; the repo and its MR's threads
// go to shared `changes.ctx`.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { theme, shared, setShared, run, exec, window, nextCommand } from "herdr";
import {
  ICON, READ, helper, git, errText, location, showing, loadOpenWith, openUrl, agentFor, sendTo, threadsPrompt, clean, short,
  plural, nfiles, ncommits, nthreads, when, clock, fname, fdir, alpha, MERGE_WORDS, PIPE_WORDS, chip, button, icon, fileMark, stats, mono,
} from "./lib.js";

const MR_TTL = 180000, REVIEW_TTL = 300000, STATE_TTL = 60000, STATE_TTL_HIDDEN = 300000;
const ctxKey = (l) => (l ? `${l.machine ?? ""}|${l.space}|${l.cwd}` : "");
const mrKey = (machine, r) => `${machine ?? ""}|${r.host}|${r.project}|${r.branch}`;

async function herdrTask(args) {
  const r = await exec("sh", ["-c", 'exec "$HOME/.config/herdr-app/bin/herdr-task" "$@"', "herdr-task", ...args], { timeout: 120000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop().replace(/^herdr-task: /, ""));
  return JSON.parse(r.stdout);
}

export class Side {
  constructor(cx) {
    this.states = new Map();   // ctx key -> { state, at, error, loading }
    this.mrs = new Map();      // mr key -> { mr, at, error, loading }
    this.reviews = new Map();  // machine|hosts -> { data, at, error, loading }
    this.hostsOf = {};         // machine -> hosts seen there, for Ревью in a space without a repo
    this.repoPick = {};        // ctx key -> repo name
    this.tab = shared("changes.tab") ?? "files";
    this.fold = { resolved: true };
    this.note = null; this.confirm = null; this.busy = null;
    loadOpenWith();
    cx.timer.every(20000, (cx) => this.tick(cx));
    // Keys and dev hooks (`herdr-app do changes-panel.next`), for a copy on screen: a tab, the next file or thread.
    cx.spawn(async (cx) => {
      for (;;) { const c = String(await nextCommand()).split(".").pop(); this.command(c, cx); cx.notify(); }
    });
  }

  command(c, cx) {
    if (["files", "commits", "mr", "review"].includes(c)) return this.setTab(c, cx);
    const r = this.repo(), sel = this.sel();
    if (!r) return;
    if (c === "next" || c === "prev") {
      const list = [...r.work.map((f) => ["work", f]), ...r.files.map((f) => ["branch", f])];
      const i = list.findIndex(([src, f]) => sel?.kind === "file" && sel.src === src && sel.path === f.path);
      const n = list[Math.max(0, Math.min(list.length - 1, i < 0 ? 0 : i + (c === "next" ? 1 : -1)))];
      if (n) this.pick({ kind: "file", src: n[0], path: n[1].path, untracked: n[1].st === "?" });
    }
    if (c === "thread") {
      const ths = (this.mrEntry()?.mr?.threads ?? []).filter((x) => !x.resolved);
      const i = ths.findIndex((x) => sel?.kind === "thread" && sel.thread === x.id);
      const x = ths[(i + 1) % Math.max(1, ths.length)];
      if (x) this.pick({ kind: "thread", thread: x.id, path: x.path, line: x.line });
    }
    if (c === "commit") { const x = r.commits[0]; if (x) this.pick({ kind: "commit", sha: x.sha, h: x.h, s: x.s, who: x.who, when: x.at, files: x.files }); }
    if (c === "review-item") { const x = this.reviewEntry()?.data?.review?.[0] ?? this.reviewEntry()?.data?.mine?.[0]; if (x) this.pick({ kind: "review", list: "review", item: x }); }
  }

  get loc() { return location(); }
  visible() { return showing("side", "side-changes") || shared("rail.panel") === "changes"; }

  entry() { return this.states.get(this.key); }
  repo() {
    const s = this.entry()?.state;
    const list = (s?.repos ?? []).filter((r) => !r.missing);
    return list.find((r) => r.name === this.repoPick[this.key]) ?? list[0] ?? null;
  }
  mrEntry() { const r = this.repo(); return r?.host && r.branch ? this.mrs.get(mrKey(this.machine, r)) : null; }
  reviewHosts() {
    const hs = (this.entry()?.state?.repos ?? []).filter((r) => r.host).map((r) => r.host);
    const list = [...new Set(hs.length ? hs : this.hostsOf[this.machine ?? ""] ?? [])].sort();
    return list;
  }
  reviewEntry() { const hs = this.reviewHosts(); return hs.length ? this.reviews.get(`${this.machine ?? ""}|${hs.join(",")}`) : null; }

  // Every 20 s: the shown space's repo again once its data is old (sooner while the panel is on screen), its MR
  // every 3 minutes, the review list every 5.
  tick(cx) {
    if (!this.key || window()?.visible === false) return;
    const e = this.entry(), now = Date.now(), vis = this.visible();
    if (e && !e.loading && now - e.at > (vis ? STATE_TTL : STATE_TTL_HIDDEN)) this.loadState(cx);
    else this.loadRemote(cx, false);
  }

  // A new place (another space, or the terminal moved): what was read there before shows at once, then a fresh read.
  switchTo(loc, cx) {
    this.key = ctxKey(loc); this.machine = loc?.machine ?? null; this.space = loc?.space ?? null; this.spaceName = loc?.name ?? "";
    this.note = null; this.confirm = null;
    if (loc) this.loadState(cx);
    this.publish();
  }

  loadState(cx, { fetch = false } = {}) {
    const key = this.key, loc = this.loc;
    if (!loc || ctxKey(loc) !== key) return;
    const e = this.states.get(key) ?? { state: null, at: 0 };
    if (e.loading) return;
    e.loading = true; this.states.set(key, e);
    cx.spawn(async (cx) => {
      try {
        if (fetch) {
          for (const r of (e.state?.repos ?? []).filter((x) => !x.missing)) {
            const f = await git(loc.machine, r.wt, ["fetch", "--quiet", "origin"], 180000);
            if (!f.ok) this.note = { text: `${r.name}: fetch не прошёл: ${short(f.err, 160)}`, bad: true };
          }
        }
        e.state = await helper(loc.machine, "state", { cwd: loc.cwd });
        e.error = null;
        const hosts = e.state.repos.filter((r) => r.host).map((r) => r.host);
        if (hosts.length) this.hostsOf[loc.machine ?? ""] = [...new Set([...(this.hostsOf[loc.machine ?? ""] ?? []), ...hosts])];
      } catch (err) { e.error = errText(err); }
      e.at = Date.now(); e.loading = false;
      if (this.key === key) { this.publish(); this.loadRemote(cx, fetch); }
      cx.notify();
    });
    cx.notify();
  }

  // GitLab/GitHub, read only: the branch's MR and the review list, each when old or when asked.
  loadRemote(cx, force) {
    const r = this.repo(), machine = this.machine, key = this.key;
    if (r?.host && r.branch) {
      const k = mrKey(machine, r), m = this.mrs.get(k) ?? { at: 0 };
      if (!m.loading && (force || Date.now() - m.at > MR_TTL)) {
        m.loading = true; this.mrs.set(k, m);
        cx.spawn(async (cx) => {
          try { const out = await helper(machine, "mr", { host: r.host, project: r.project, branch: r.branch }); m.mr = out.mr; m.error = null; }
          catch (err) { m.error = errText(err); }
          m.at = Date.now(); m.loading = false;
          if (this.key === key) this.publish();
          cx.notify();
        });
      }
    }
    const hs = this.reviewHosts();
    if (hs.length) {
      const k = `${machine ?? ""}|${hs.join(",")}`, v = this.reviews.get(k) ?? { at: 0 };
      if (!v.loading && (force || Date.now() - v.at > REVIEW_TTL)) {
        v.loading = true; this.reviews.set(k, v);
        cx.spawn(async (cx) => {
          try { v.data = await helper(machine, "review", { hosts: hs.map((host) => ({ host })) }); v.error = v.data.errors?.length ? v.data.errors.join("; ") : null; }
          catch (err) { v.error = errText(err); }
          v.at = Date.now(); v.loading = false; cx.notify();
        });
      }
    }
  }

  // What the main part needs: the place, the repo, its MR with threads, who to hand threads to.
  publish() {
    const s = this.entry()?.state, r = this.repo(), mr = this.mrEntry()?.mr ?? null;
    const exe = s?.executor ? (this.machine ? `${this.machine}/${s.executor}` : s.executor) : null;
    const ctx = this.key ? {
      key: this.key, space: this.space, machine: this.machine, task: s?.task ?? null, executor: exe,
      repo: r ? { name: r.name, wt: r.wt, base: r.base, branch: r.branch, mb: r.mb, host: r.host, project: r.project, provider: r.provider,
        files: r.files.map((f) => ({ path: f.path, st: f.st, a: f.a, d: f.d })), work: r.work } : null,
      mr: mr ? { ref: mr.ref, id: mr.id, url: mr.url, provider: mr.provider, title: mr.title, threads: mr.threads ?? [] } : null,
    } : null;
    const text = JSON.stringify(ctx);
    if (text !== this.published) { this.published = text; setShared("changes.ctx", ctx); }
  }

  pick(sel) {
    this.confirm = null;
    setShared("changes.sel", { ...sel, key: this.key, at: Date.now() });
    run("layout.select", { stack: "center", child: "center-changes" });
  }
  sel() { const s = shared("changes.sel"); return s?.key === this.key ? s : null; }

  setTab(tab, cx) { this.tab = tab; setShared("changes.tab", tab); cx.notify(); }

  // ---- the owner's clicks that write ----

  act(name, fn, cx) {
    if (this.busy) return;
    this.busy = name; this.note = null; cx.notify();
    cx.spawn(async (cx) => {
      try { await fn(cx); } catch (err) { this.note = { text: errText(err), bad: true }; }
      this.busy = null; cx.notify();
    });
  }

  // Pull main in: a task's executor gets the task panel's own words for it (herdr-task flow's «behind» step); a
  // plain repo gets git fetch and a rebase here, only on a second press and only with a clean working tree.
  pull(cx) {
    const s = this.entry()?.state, r = this.repo(), machine = this.machine;
    if (!r) return;
    if (s?.task?.dir && s.task.ns) {
      this.act("pull", async () => {
        let prompt = null, to = null;
        try {
          const flow = await herdrTask(["flow", "--dir", s.task.dir, "--ns", s.task.ns, "--no-record"]);
          if (flow.next?.id === "behind") prompt = flow.next.prompt;
          to = flow.executor;
        } catch { /* the plain words below */ }
        prompt ??= `Ветка задачи отстаёт от origin/${r.base} на ${ncommits(r.behind)} (${r.name}). Подтяни ${r.base} в ветку задачи так, как принято в репозитории: git fetch, потом rebase; если ветка уже запушена или по ней открыт MR, вместо rebase merge, без force-push. Разреши конфликты, прогони сборку и тесты затронутого, закоммить. Не пушь. Коротко отчитайся.`;
        const ctx = shared("changes.ctx");
        const addr = to && agentFor({ ...ctx, executor: to }) === to ? to : agentFor(ctx);
        if (!addr) throw new Error("Исполнитель задачи не запущен: запусти его в панели задачи, потом снова «Подтянуть main».");
        await sendTo(addr, prompt);
        this.note = { text: `Исполнителю отправлено: подтянуть ${r.base}. Он отчитается в своём терминале.` };
      }, cx);
      return;
    }
    if (this.confirm !== "pull") {
      this.confirm = "pull";
      this.note = { text: `Подтянуть ${r.base} в ${r.branch || "ветку"}: git fetch, потом rebase на origin/${r.base}. Нажми ещё раз.`, ask: true };
      cx.notify(); return;
    }
    this.confirm = null;
    this.act("pull", async (cx) => {
      const dirty = await git(machine, r.wt, [...READ, "status", "--porcelain", "--untracked-files=no"]);
      if (dirty.out.trim()) throw new Error("В рабочей копии есть незакоммиченное: rebase не начат. Закоммить или убери изменения.");
      const f = await git(machine, r.wt, ["fetch", "--quiet", "origin", r.base], 180000);
      if (!f.ok) throw new Error(`fetch: ${short(f.err, 200)}`);
      const rb = await git(machine, r.wt, ["rebase", `origin/${r.base}`], 180000);
      if (!rb.ok) {
        await git(machine, r.wt, ["rebase", "--abort"]);
        throw new Error(`rebase не прошёл, отменён: ${short(rb.err, 200)}`);
      }
      this.note = { text: `Ветка стоит на свежем origin/${r.base}.` };
      this.loadState(cx);
    }, cx);
  }

  // Push the branch, never forced; sets the upstream when there is none.
  push(cx) {
    const r = this.repo(), machine = this.machine;
    if (!r?.branch) return;
    this.act("push", async (cx) => {
      const up = r.upstream, slash = up ? up.indexOf("/") : -1;
      const args = up && slash > 0 ? ["push", up.slice(0, slash), `HEAD:${up.slice(slash + 1)}`] : ["push", "-u", "origin", r.branch];
      const p = await git(machine, r.wt, args, 180000);
      if (!p.ok) {
        if (/rejected|non-fast-forward|fetch first/i.test(p.err)) throw new Error("origin не принял push: там есть коммиты, которых нет здесь (или ветку переписали rebase-ом). Силой отсюда не пушу.");
        throw new Error(`push: ${short(p.err, 220)}`);
      }
      this.note = { text: `Запушено: ${ncommits(r.unpushed)} в origin/${r.branch}.` };
      this.loadState(cx);
      this.loadRemote(cx, true);
    }, cx);
  }

  retry(mr, cx) {
    const machine = this.machine;
    this.act("retry", async (cx) => {
      await helper(machine, "retry", { host: mr.host, project: mr.project, pipeline: mr.pipeline?.id, runs: mr.pipeline?.runs ?? [] });
      this.note = { text: `Пайплайн ${mr.id} перезапущен.` };
      this.loadRemote(cx, true);
    }, cx);
  }

  giveAll(mr, cx) {
    const open = (mr.threads ?? []).filter((x) => !x.resolved && !x.bot);
    const ctx = shared("changes.ctx"), to = agentFor(ctx);
    if (!to) { this.note = { text: "В этом спейсе нет агента: некому отдать треды.", bad: true }; cx.notify(); return; }
    this.act("give", async () => {
      await sendTo(to, threadsPrompt(open, mr));
      this.note = { text: `Агенту отдано: ${nthreads(open.length)} ${mr.id}. Ответы он покажет тебе.` };
    }, cx);
  }

  // ---- drawing ----

  render(cx) {
    const loc = this.loc;
    if (ctxKey(loc) !== this.key) this.switchTo(loc, cx);
    const t = theme();
    const e = this.entry(), s = e?.state, r = this.repo();
    const root = v_flex().id("cp-side").size_full().bg(t.background).text_color(t.foreground).text_size(13).overflow_hidden();
    root.child(this.header(t, e, r));
    if (!loc) return root.child(this.empty(t, "Нет открытого спейса."));
    if (!s) return root.child(this.empty(t, e?.error ? `Не прочитать репозиторий: ${e.error}` : "Читаю git…"));
    const repos = s.repos.filter((x) => !x.missing);
    if (!r) {
      root.child(this.empty(t, s.task ? "У задачи нет рабочих копий репозиториев." : `Здесь нет git-репозитория: ${s.cwd}`));
      if (this.reviewHosts().length) root.child(this.tabs(t, null, null)).child(this.body(t, this.reviewTab(t)[0]));
      return root;
    }
    if (repos.length > 1) root.child(this.repoChips(t, repos, r));
    root.child(this.branchBar(t, r)).child(this.syncCell(t, r));
    if (this.note) root.child(this.noteLine(t));
    const m = this.mrEntry();
    root.child(this.tabs(t, r, m));
    const [content, foot] = this.tab === "commits" ? this.commitsTab(t, r) : this.tab === "mr" ? this.mrTab(t, r, m) : this.tab === "review" ? this.reviewTab(t) : this.filesTab(t, r, m);
    root.child(this.body(t, content));
    if (foot) root.child(h_flex().flex_none().h(30).px(14).gap(6).items_center().border_t(1).border_color("#ebebef").text_size(11.5).text_color(t.dim).whitespace_nowrap().overflow_hidden().children(foot));
    return root;
  }

  empty(t, text) { return div().px(14).py(12).text_size(12.5).text_color(t.muted).child(text); }

  header(t, e, r) {
    const loading = e?.loading || this.mrEntry()?.loading || this.reviewEntry()?.loading;
    return h_flex().flex_none().h(36).pl(14).pr(6).gap(6).items_center()
      .child(div().font_semibold().child("Changes"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r?.name ?? this.spaceName ?? ""))
      .when(Boolean(loading), (el) => el.child(svg(ICON("spinner")).size(13).flex_none().text_color(t.dim).spin(900)))
      .child(div().id("cp-fetch").w(26).h(26).rounded(6).flex().items_center().justify_center().flex_none().cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg("#ececf0").text_color(t.foreground)).tooltip("Fetch origin и обновить")
        .on_click((_e, cx) => { this.loadState(cx, { fetch: true }); })
        .child(svg(ICON("refresh")).size(14)));
  }

  repoChips(t, repos, cur) {
    return h_flex().flex_none().px(14).pb(8).gap(6).flex_wrap().children(repos.map((x) => {
      const on = x.name === cur.name;
      return h_flex().id(`cp-repo-${x.name}`).h(22).px(8).gap(5).items_center().rounded(6).text_size(12).cursor_pointer()
        .border_1().border_color(on ? alpha(t.accent, 0.45) : t.border).bg(on ? alpha(t.accent, 0.06) : t.background)
        .text_color(on ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.repoPick[this.key] = x.name; this.publish(); this.loadRemote(cx, false); cx.notify(); })
        .child(x.name)
        .when(x.ahead > 0 || x.behind > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(`↑${x.ahead} ↓${x.behind}`)));
    }));
  }

  branchBar(t, r) {
    const showPush = r.behind > 0 && r.unpushed > 0;
    return h_flex().flex_none().h(48).pl(14).pr(12).gap(11).items_center().border_t(1).border_color("#ebebef")
      .child(svg(ICON("branch")).size(16).flex_none().text_color(t.muted))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(11.5).line_height("15px").text_color(t.muted).child(r.branch ? "Текущая ветка" : "Ветки нет (detached HEAD)"))
        .child(div().font_medium().line_height("18px").truncate().tooltip(r.branch || r.head || "").child(r.branch || r.head || "")))
      .when(r.has_base, (el) => el.child(h_flex().id("cp-ab").flex_none().gap(6).text_size(12).font_family(mono()).text_color(t.muted)
        .tooltip(`Против origin/${r.base}: впереди на ${ncommits(r.ahead)}, позади на ${ncommits(r.behind)}`)
        .child(div().text_color(r.ahead ? t.ansi2 : t.dim).child(`↑${r.ahead}`))
        .child(div().text_color(r.behind ? t.ansi1 : t.dim).child(`↓${r.behind}`))))
      .when(showPush, (el) => el.child(button(t, "cp-push-sm", `Push ↑${r.unpushed}`, (_e, cx) => this.push(cx),
        { icon: svg(ICON("push")).size(12).flex_none(), busy: this.busy === "push", tooltip: "git push без force" })));
  }

  // One sync button: pull main when the branch is behind, else Push when commits aren't in origin.
  syncCell(t, r) {
    const isTask = Boolean(this.entry()?.state?.task?.dir);
    let what = null;
    if (r.behind > 0) what = {
      id: "cp-pull", ic: "pull", title: `Подтянуть origin/${r.base}`, pill: `↓${r.behind}`, busy: this.busy === "pull",
      sub: this.confirm === "pull" ? "нажми ещё раз: fetch и rebase здесь" : isTask ? `отстаёт на ${ncommits(r.behind)} · через исполнителя`
        : `ветка отстаёт на ${ncommits(r.behind)}, впереди на ${r.ahead}`,
      go: (cx) => this.pull(cx),
    };
    else if (r.unpushed > 0 && r.branch) what = {
      id: "cp-push", ic: "push", title: "Push", pill: `↑${r.unpushed}`, busy: this.busy === "push",
      sub: r.upstream ? `${ncommits(r.unpushed)} нет в ${r.upstream}` : "ветки ещё нет в origin: push -u",
      go: (cx) => this.push(cx),
    };
    if (!what) return div();
    const ask = this.confirm === "pull" && what.id === "cp-pull";
    return h_flex().id(what.id).flex_none().h(48).pl(14).pr(12).gap(11).items_center().border_t(1).border_color("#ebebef")
      .bg(alpha(t.accent, ask ? 0.1 : 0.05)).hover((s) => s.bg(alpha(t.accent, 0.09))).cursor_pointer()
      .on_click((_e, cx) => what.go(cx))
      .child(this.busy && what.busy ? svg(ICON("spinner")).size(16).flex_none().text_color(t.accent).spin(900) : svg(ICON(what.ic)).size(16).flex_none().text_color(t.accent))
      .child(v_flex().flex_1().min_w(0)
        .child(div().font_medium().line_height("18px").truncate().child(what.title))
        .child(div().text_size(12).line_height("16px").text_color(t.muted).truncate().child(what.sub)))
      .child(div().flex_none().h(20).min_w(30).px(7).rounded(10).bg(t.accent).text_color(t.accent_foreground).text_size(11.5).font_semibold()
        .flex().items_center().justify_center().child(what.pill));
  }

  noteLine(t) {
    const n = this.note;
    return h_flex().flex_none().px(14).py(6).gap(8).items_start().border_t(1).border_color("#ebebef")
      .bg(n.bad ? alpha(t.ansi1, 0.06) : n.ask ? alpha(t.accent, 0.06) : t.background)
      .child(div().flex_1().min_w(0).text_size(12).line_height("17px").text_color(n.bad ? "#8f3030" : t.muted).child(n.text))
      .child(div().id("cp-note-x").flex_none().text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.note = null; this.confirm = null; cx.notify(); }).child("×"));
  }

  tabs(t, r, m) {
    const mr = m?.mr;
    const open = (mr?.threads ?? []).filter((x) => !x.resolved && !x.bot).length;
    const rv = this.reviewEntry()?.data;
    const T = r ? [
      ["files", "Изменения", String((r.files?.length ?? 0) + (r.work?.length ?? 0))],
      ["commits", "Коммиты", String(r.commits?.length ?? 0)],
      ["mr", mr ? mr.id : "MR", open ? String(open) : "", open > 0],
      ["review", "Ревью", rv ? String(rv.review.length) : ""],
    ] : [["review", "Ревью", rv ? String(rv.review.length) : ""]];
    const cur = r ? this.tab : "review";
    return h_flex().flex_none().h(34).px(4).border_t(1).border_b(1).border_color(t.border)
      .children(T.map(([k, label, n, red]) => {
        const on = cur === k;
        return h_flex().id(`cp-tab-${k}`).flex_auto().px(4).h_full().relative().gap(5).items_center().justify_center().cursor_pointer()
          .text_size(12.5).whitespace_nowrap().text_color(on ? t.foreground : t.muted).when(on, (e) => e.font_medium())
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.setTab(k, cx))
          .child(label)
          .when(Boolean(n), (e) => e.child(red
            ? div().px(5).rounded(8).bg(t.ansi1).text_color("#ffffff").text_size(11).font_semibold().line_height("15px").child(n)
            : div().text_size(11).text_color(t.dim).child(n)))
          .when(on, (e) => e.child(div().absolute().left(8).right(8).bottom(-1).h(2).rounded(1).bg(t.accent)));
      }));
  }

  body(t, content) {
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id("cp-side-body").absolute().inset_0().overflow_y_scroll().pb(8).children(content))
      .child(Scrollbar.vertical("cp-side-body").absolute().inset_0());
  }

  sec(t, id, label, n, right = null, onClick = null) {
    return h_flex().id(id).flex_none().h(30).px(14).gap(6).items_center().text_size(12).font_medium().text_color(t.muted).whitespace_nowrap()
      .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => onClick(cx)))
      .child(label).when(n !== null && n !== undefined, (e) => e.child(div().font_normal().text_color(t.dim).child(String(n))))
      .when(Boolean(right), (e) => e.child(div().flex_1()).child(right));
  }

  fileRow(t, f, src, threads, selPath) {
    const sel = selPath === `${src}:${f.path}`;
    const dir = fdir(f.path);
    const n = threads.filter((x) => x.path === f.path && !x.resolved).length;
    return h_flex().id(`cp-f-${src}-${f.path}`).flex_none().h(26).pl(14).pr(12).gap(8).items_center().cursor_pointer()
      .bg(sel ? t.hover : t.background).hover((s) => s.bg(sel ? t.hover : t.selected))
      .on_click((_e, cx) => { this.pick({ kind: "file", src, path: f.path, untracked: f.st === "?" }); cx.notify(); })
      .tooltip(f.path)
      .child(fileMark(t, f.st))
      .child(div().flex_none().max_w(200).min_w(0).truncate().child(fname(f.path)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(dir.length > 34 ? `…${dir.slice(-33)}` : dir))
      .when(n > 0, (e) => e.child(h_flex().flex_none().gap(3).items_center().text_size(11.5).text_color("#8f3030")
        .child(svg(ICON("msg")).size(12).text_color("#8f3030")).child(String(n))))
      .child(f.st === "?" ? div().flex_none().text_size(12).text_color(t.ansi2).child("новый") : stats(t, f.a, f.d));
  }

  filesTab(t, r, m) {
    const sel = this.sel(), selPath = sel?.kind === "file" ? `${sel.src}:${sel.path}` : sel?.kind === "thread" ? `branch:${sel.path}` : null;
    const threads = m?.mr?.threads ?? [];
    const out = [];
    if (r.work.length) {
      out.push(this.sec(t, "cp-sec-work", "Не закоммичено", r.work.length));
      out.push(...r.work.map((f) => this.fileRow(t, f, "work", [], selPath)));
    }
    const a = r.files.reduce((x, f) => x + f.a, 0), d = r.files.reduce((x, f) => x + f.d, 0);
    out.push(h_flex().flex_none().h(30).px(14).gap(6).items_center().text_size(12).text_color(t.muted).whitespace_nowrap()
      .when(r.work.length > 0, (e) => e.mt(4).border_t(1).border_color("#ebebef"))
      .child(div().font_medium().text_color(t.foreground).child(nfiles(r.files.length)))
      .child(stats(t, a, d))
      .child(div().flex_1())
      .child(div().text_color(t.dim).child(r.has_base ? `против origin/${r.base}` : "нет origin/" + r.base)));
    if (!r.files.length) out.push(div().px(14).py(4).text_size(12.5).text_color(t.dim).child(r.has_base ? `Ветка не отличается от origin/${r.base}.` : "Не с чем сравнить."));
    out.push(...r.files.map((f) => this.fileRow(t, f, "branch", threads, selPath)));
    const foot = r.work.length
      ? [div().child(`${nfiles(r.work.length)} не закоммичено`)]
      : [svg(ICON("circle-check")).size(13).flex_none().text_color(t.ansi2), div().child("Рабочая копия чистая: коммитить нечего")];
    return [out, foot];
  }

  commitsTab(t, r) {
    const sel = this.sel();
    const out = [this.sec(t, "cp-sec-ahead", `Впереди ${r.base}`, r.commits.length)];
    if (!r.commits.length) out.push(div().px(14).pb(6).text_size(12.5).text_color(t.dim).child("Своих коммитов в ветке нет."));
    out.push(...r.commits.map((c) => {
      const on = sel?.kind === "commit" && sel.sha === c.sha;
      return h_flex().id(`cp-c-${c.sha}`).flex_none().px(14).py(7).gap(9).items_start().cursor_pointer()
        .bg(on ? t.hover : t.background).hover((s) => s.bg(on ? t.hover : t.selected))
        .on_click((_e, cx) => { this.pick({ kind: "commit", sha: c.sha, h: c.h, s: c.s, who: c.who, when: c.at, files: c.files }); cx.notify(); })
        .child(div().mt(2).child(svg(ICON("commit")).size(14).text_color(t.muted)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().line_height("18px").child(c.s))
          .child(h_flex().gap(4).mt(1).text_size(12).text_color(t.muted).whitespace_nowrap()
            .child(div().font_family(mono()).text_size(11.5).child(c.h)).child(`· ${when(c.at)} · ${nfiles(c.files)}`)));
    }));
    out.push(div().h(6).flex_none());
    out.push(this.sec(t, "cp-sec-behind", `В ${r.base}, но не в ветке`, r.behind).border_t(1).border_color("#ebebef"));
    if (!r.behind) out.push(h_flex().flex_none().px(14).py(4).gap(8).items_center().text_size(12.5).text_color(t.muted)
      .child(svg(ICON("circle-check")).size(14).text_color(t.ansi2)).child(`Ветка стоит на свежем origin/${r.base}`));
    else {
      out.push(h_flex().flex_none().px(14).py(4).gap(8).items_center()
        .child(div().flex_1().text_size(12.5).text_color(t.muted).child(`${ncommits(r.behind)} в ${r.base}`))
        .child(button(t, "cp-pull2", this.confirm === "pull" ? "Ещё раз: rebase" : "Подтянуть", (_e, cx) => this.pull(cx), { busy: this.busy === "pull" })));
      out.push(...(r.behind_list ?? []).map((c) => h_flex().flex_none().px(14).py(3).gap(8).items_start().text_size(12.5).text_color(t.muted)
        .child(div().flex_none().w(62).font_family(mono()).text_size(11.5).text_color(t.dim).child(c.h))
        .child(div().flex_1().min_w(0).truncate().child(c.s))
        .child(div().flex_none().text_size(12).text_color(t.dim).child(when(c.at)))));
    }
    return [out, [div().truncate().child(`${r.branch || r.head} → ${r.base}`)]];
  }

  mrTab(t, r, m) {
    const out = [], mr = m?.mr;
    const upd = m?.at ? `обновлено ${clock(m.at)}` : "";
    if (!r.host) return [[this.empty(t, "У репозитория нет origin на GitLab или GitHub.")], null];
    if (!r.branch) return [[this.empty(t, "Ветки нет: MR не найти.")], null];
    if (!m || (!mr && m.loading)) return [[this.empty(t, "Читаю MR…")], [div().child(r.host)]];
    if (m.error && !mr) return [[this.empty(t, `Не прочитать MR: ${m.error}`)], [div().child(`${r.host} · ${upd}`)]];
    if (!mr) return [[this.empty(t, `MR для ветки ${r.branch} нет.`)], [div().child(`${r.host} · ${upd}`)]];
    const open = (mr.threads ?? []).filter((x) => !x.resolved && !x.bot);
    const bots = (mr.threads ?? []).filter((x) => !x.resolved && x.bot);
    const done = (mr.threads ?? []).filter((x) => x.resolved);
    const stateChip = mr.state === "merged" ? chip(t, "влит", "green") : mr.state === "closed" ? chip(t, "закрыт", "grey") : mr.draft ? chip(t, "черновик", "grey") : null;
    out.push(v_flex().id("cp-mr-head").flex_none().px(14).py(10).cursor_pointer().hover((s) => s.bg(t.selected)).tooltip("Открыть в браузере")
      .on_click(() => openUrl(mr.url))
      .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
        .child(svg(ICON("mr")).size(13).text_color(t.muted)).child(mr.ref).child(div().text_color(t.dim).child("·")).child(`открыт ${when(mr.created)}`)
        .when(Boolean(stateChip), (e) => e.child(stateChip)).child(div().flex_1()).child(svg(ICON("ext")).size(12).text_color(t.dim)))
      .child(div().font_medium().line_height("19px").mt(3).child(mr.title ?? ""))
      .child(div().text_size(12).text_color(t.muted).mt(3).truncate().child(`${mr.source ?? r.branch} → ${mr.target ?? r.base}`)));
    // Pipeline, approvals, can it be merged.
    const p = mr.pipeline;
    if (p) {
      const bad = p.status === "failed" || p.status === "canceled", ok = p.status === "success";
      const ic = bad ? svg(ICON("circle-x")).size(14).flex_none().text_color(t.ansi1) : ok ? svg(ICON("circle-check")).size(14).flex_none().text_color(t.ansi2)
        : ["running", "pending", "created"].includes(p.status) ? svg(ICON("spinner")).size(14).flex_none().text_color(t.working).spin(900) : svg(ICON("circle")).size(14).flex_none().text_color(t.dim);
      const sub = bad && p.failed?.length ? `упало: ${p.failed.join(", ")}` : ok ? "" : bad ? "без него не влить" : "";
      out.push(this.wRow(t, "cp-pipe", ic, PIPE_WORDS[p.status] ?? `Пайплайн: ${p.status}`, sub,
        bad && (mr.provider === "gitlab" ? p.id : p.runs?.length) ? button(t, "cp-retry", "Перезапустить", (_e, cx) => this.retry(mr, cx), { icon: svg(ICON("refresh")).size(12).flex_none(), busy: this.busy === "retry" }) : null,
        () => openUrl(p.url)));
    }
    const ap = mr.approvals;
    if (ap) {
      const by = ap.by ?? [];
      const title = ap.required ? `Одобрений ${ap.required - ap.left} из ${ap.required}` : by.length ? `Одобрено: ${by.join(", ")}` : "Не одобрен";
      const sub = mr.reviewers?.length ? `${mr.reviewers.length > 1 ? "ревьюеры" : "ревьюер"} ${mr.reviewers.join(", ")}` : "ревьюер не назначен";
      out.push(this.wRow(t, "cp-appr", svg(ICON("users")).size(14).flex_none().text_color(by.length ? t.ansi2 : t.muted), title, sub));
    }
    if (mr.state === "open") {
      const can = mr.merge_status === "mergeable";
      const why = [MERGE_WORDS[mr.merge_status] ?? mr.merge_status, open.length ? nthreads(open.length) : null, r.behind ? `отстаёт от ${r.base} на ${r.behind}` : null]
        .filter((x) => x && x !== "можно влить");
      out.push(this.wRow(t, "cp-merge", svg(ICON("lock")).size(14).flex_none().text_color(can ? t.ansi2 : t.muted), can ? "Можно влить" : "Влить нельзя", why.join(" · ")));
    }
    // Threads: people's open ones, the bots' apart, the resolved folded.
    out.push(this.sec(t, "cp-sec-thr", "Треды", `${open.length} открыто`,
      open.length ? div().id("cp-give-all").font_normal().text_size(12).text_color(t.accent).cursor_pointer().hover((s) => s.text_color("#1f5fdb"))
        .on_click((_e, cx) => this.giveAll(mr, cx)).child(this.busy === "give" ? "отдаю…" : "Отдать все агенту") : null).mt(2).border_t(1).border_color("#ebebef"));
    if (mr.threads_error) out.push(this.empty(t, `Треды не прочитаны: ${mr.threads_error}`));
    if (!open.length && !mr.threads_error) out.push(div().px(14).pb(6).text_size(12.5).text_color(t.dim).child("Открытых тредов нет."));
    out.push(...open.map((x) => this.threadRow(t, x, mr)));
    if (bots.length) {
      out.push(this.sec(t, "cp-sec-bot", "Бот", bots.length).border_t(1).border_color("#ebebef"));
      out.push(...bots.map((x) => this.threadRow(t, x, mr)));
    }
    if (done.length) {
      out.push(this.sec(t, "cp-sec-res", this.fold.resolved ? "› Решённые" : "⌄ Решённые", done.length, null,
        (cx) => { this.fold.resolved = !this.fold.resolved; cx.notify(); }).border_t(1).border_color("#ebebef"));
      if (!this.fold.resolved) out.push(...done.map((x) => this.threadRow(t, x, mr)));
    }
    return [out, [div().truncate().child(`${r.host} · ${upd}${m.loading ? " · обновляю…" : ""}`)]];
  }

  wRow(t, id, ic, title, sub, right = null, onClick = null) {
    return h_flex().id(id).flex_none().min_h(32).pl(14).pr(10).py(4).gap(9).items_center().border_t(1).border_color("#ebebef").text_size(12.5)
      .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.bg(t.selected)).on_click(() => onClick()))
      .child(ic)
      .child(v_flex().flex_1().min_w(0).child(div().child(title)).when(Boolean(sub), (e) => e.child(div().text_size(12).text_color(t.muted).child(sub))))
      .when(Boolean(right), (e) => e.child(right));
  }

  threadRow(t, x, mr) {
    const sel = this.sel(), on = sel?.kind === "thread" && sel.thread === x.id;
    const loc = x.path ? `${fname(x.path)}${x.line ? `:${x.line}` : ""}` : "MR";
    const st = x.resolved ? chip(t, "решён", "green") : x.replied ? chip(t, "ты ответил", "grey") : chip(t, "открыт", "red");
    return h_flex().id(`cp-th-${x.id}`).flex_none().pl(14).pr(12).py(6).gap(9).items_start().cursor_pointer()
      .bg(on ? t.hover : t.background).hover((s) => s.bg(on ? t.hover : t.selected))
      .on_click((_e, cx) => { this.pick({ kind: "thread", thread: x.id, path: x.path, line: x.line }); cx.notify(); })
      .child(div().mt(2).child(svg(ICON(x.bot ? "bot" : "msg")).size(14).text_color(t.muted)))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().h(18).gap(6).items_center().text_size(12).text_color(t.muted).whitespace_nowrap()
          .child(div().flex_none().child(x.bot ? "бот" : x.who)).child(div().text_color(t.dim).child("·"))
          .child(div().min_w(0).truncate().font_family(mono()).text_size(11.5).text_color(t.foreground).tooltip(x.path ?? "").child(loc))
          .child(div().flex_1()).child(st))
        .child(div().text_size(12.5).line_height("18px").max_h(36).overflow_hidden().text_color(x.resolved ? t.dim : t.foreground)
          .child(short(clean(x.notes?.[0]?.body ?? ""), 220))));
  }

  reviewTab(t) {
    const v = this.reviewEntry(), d = v?.data;
    const sel = this.sel();
    const hs = this.reviewHosts();
    if (!hs.length) return [[this.empty(t, "Здесь нет репозитория на GitLab или GitHub: не у кого спросить про ревью.")], null];
    if (!d) return [[this.empty(t, v?.error ? `Не прочитать: ${v.error}` : "Читаю MR…")], [div().child(hs.join(", "))]];
    const row = (m, kind) => {
      const on = sel?.kind === "review" && sel.item?.url === m.url;
      const st = m.conflicts || m.status === "conflict" ? chip(t, "конфликт", "red") : m.status === "mergeable" ? chip(t, "можно влить", "green")
        : m.draft ? chip(t, "черновик", "grey") : kind === "mine" ? chip(t, "открыт", "grey") : null;
      return h_flex().id(`cp-rv-${kind}-${m.url}`).flex_none().pl(14).pr(14).py(6).gap(9).items_start().cursor_pointer()
        .bg(on ? t.hover : t.background).hover((s) => s.bg(on ? t.hover : t.selected))
        .on_click((_e, cx) => { this.pick({ kind: "review", list: kind, item: m }); cx.notify(); })
        .child(div().mt(2).child(svg(ICON("mr")).size(14).text_color(t.muted)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().child(m.title ?? m.ref))
          .child(div().text_size(12).text_color(t.muted).truncate()
            .child([m.ref, kind === "review" ? m.author : null, m.notes ? `${m.notes} ${plural(m.notes, "комментарий", "комментария", "комментариев")}` : null].filter(Boolean).join(" · "))))
        .when(Boolean(st), (e) => e.child(div().mt(1).child(st)))
        .child(div().flex_none().mt(1).text_size(12).text_color(t.dim).child(when(m.created)));
    };
    const out = [this.sec(t, "cp-sec-rv", "Ждут твоего ревью", d.review.length)];
    if (!d.review.length) out.push(div().px(14).pb(6).text_size(12.5).text_color(t.dim).child("Никто не ждёт."));
    out.push(...d.review.map((m) => row(m, "review")));
    out.push(this.sec(t, "cp-sec-mine", "Твои открытые", d.mine.length).mt(6).border_t(1).border_color("#ebebef"));
    out.push(...d.mine.map((m) => row(m, "mine")));
    if (v.error) out.push(div().px(14).py(6).text_size(12).text_color("#8f3030").child(v.error));
    return [out, [div().truncate().child(`${hs.join(", ")} · обновлено ${clock(v.at)}${v.loading ? " · обновляю…" : ""}`)]];
  }
}
