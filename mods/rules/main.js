// Rules: the owner's corrections turned into short rule lists, one per world, kept inside each world map
// (AGENTS.md / CLAUDE.md between herdr:rules markers). The window is one wide table per world: worlds on the
// left (sections, archive, «Показать» filters), on the right the rules split into «Срабатывают» (sessions of the
// last 30 days that hit the rule's trigger words, with a bar) and «Молчат», or grouped by section. A click on the
// text edits it in place, a click on the row shows its trigger words, the corrections it came from and the file.
// Queue items (new rules, conflicts, broken links...) sit small at the top with their answers. Every read and write
// goes through bin/herdr-rules on the machine that owns the world (this computer, or another one over hc exec,
// where it lives in ~/.local/bin/herdr-rules), so world maps and their history never leave their machine. The
// numbers come from the script's nightly pass and `herdr-rules recount`, no model.
// `herdr-rules open --world W [--machine M] [--rule R]` writes .cache/rules/open.json; an open window switches to
// that world; when none is open, the script opens one with mod.open. Props {world, machine, rule} do the same.
// It opens as a dialog (mod.json); Esc closes it, Esc inside a text field only cancels the edit.
// Keys: J/K or arrows move the selection, Enter opens the row, E edits its text, ⌘↵ saves.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { props, closeOverlay, theme, exec, appHome, machines, checking, watchFolder, readTextFile, nextCommand, settings, shared } from "herdr";

const ICON = (name) => `mods/rules/icons/${name}.svg`;
const MONO = () => settings().font_family || "JetBrains Mono";
const COLLAPSED_CHARS = 210;

function store(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function keep(key, value) {
  try { localStorage.setItem(key, value); } catch { }
}

// One command on the world's machine. Locally the script from this folder; elsewhere its copy in ~/.local/bin.
function tool(machine, args, timeout = 60000) {
  if (!machine) {
    return exec("sh", ["-c", 'exec python3 -I "$0" "$@"', `${appHome()}/bin/herdr-rules`, ...args], { timeout });
  }
  return exec("sh", ["-c", 'f="$HOME/.local/bin/herdr-rules"; [ -f "$f" ] || exit 3; exec python3 -I "$f" "$@"', "herdr-rules", ...args],
    { on: machine, timeout });
}

const keyOf = (w) => `${w.machine ?? "local"}/${w.world}`;
// Screen sharing (⌘⌥0, rail.hide): a world kept on a hidden machine, or itself hidden (shared "worlds.hidden"), isn't listed.
const hiddenWorld = (w) => { const h = new Set(shared("worlds.hidden") ?? []); return h.size > 0 && [w.machine, w.world, w.line_world].some((x) => x && h.has(x)); };
const isCommon = (w) => w.world === "common";
const worldLabel = (w) => (isCommon(w) ? `Общие · ${w.machineLabel}` : w.title);
const ddmm = (iso) => (iso ? `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}` : "");
const plural = (n, one, few, many) => {
  const m = n % 10, h = n % 100;
  return m === 1 && h !== 11 ? one : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? few : many;
};
const plain = (s) => String(s ?? "").replace(/\*\*/g, "").replace(/`/g, "");
const kb = (b) => (b / 1024).toFixed(1).replace(/\.0$/, "");

// `#rrggbb` with an alpha, for the tinted strips; other forms are returned as they are.
const tint = (hex, a) => (/^#[0-9a-f]{6}$/i.test(hex) ? hex + Math.round(a * 255).toString(16).padStart(2, "0") : hex);

// A rule's text in pieces: `code` spans and **bold** runs, the rest plain.
function segments(text) {
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: text.slice(last, m.index) });
    out.push(m[1] != null ? { t: m[1], code: true } : { t: m[2], bold: true });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ t: text.slice(last) });
  return out;
}

// Words for a flex-wrap line: a code span stays whole and keeps the punctuation glued to it.
function words(text, limit) {
  const out = [];
  let cur = [], n = 0, cut = false;
  for (const seg of segments(String(text ?? ""))) {
    if (seg.code) { cur.push(seg); n += seg.t.length; continue; }
    for (const p of seg.t.split(/(\s+)/)) {
      if (!p) continue;
      if (/^\s+$/.test(p)) { if (cur.length) out.push(cur); cur = []; n += 1; if (limit && n > limit) { cut = true; break; } continue; }
      cur.push({ t: p, bold: seg.bold });
      n += p.length;
    }
    if (cut) break;
  }
  if (cur.length) out.push(cur);
  if (cut) out.push([{ t: "…" }]);
  return out;
}

export default class Rules extends View {
  init(p, cx) {
    this.worlds = [];      // [{machine, machineLabel, world, title, sections, queue, archive, ...}]
    this.loading = true;
    this.error = null;
    this.msg = null;
    this.busy = false;
    this.sel = p?.world ? `${p.machine ?? "local"}/${p.world}` : store("world", "");
    this.sort = store("sort", "use");   // "use": Срабатывают / Молчат; "sec": by section
    this.filter = "all";                // all | often | never | fix | archive
    this.section = null;                // a section picked in the tree
    this.rsel = p?.rule ?? null;        // the selected rule id (keys move it)
    this.open = p?.rule ? { [p.rule]: true } : {};
    this.treeOpen = {};                 // world key -> expanded in the tree (the selected one always is)
    this.edit = null;                   // {kind: "rule"|"item"|"add", id, state, choice?, section?}
    this.hot = null;                    // the row or button under the pointer
    this.queueAll = false;
    this.order = [];                    // rule ids in the order shown, for J/K
    if (checking()) { this.loading = false; return; }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.cache = `${appHome()}/.cache/rules`;
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", this.cache]).catch(() => {});
      await this.takeRequest(cx);
      await this.loadAll(cx);
      this.handle.focus();
      for (;;) {
        const w = watchFolder(this.cache);
        this.watch = w;
        const changed = await w;
        if (!changed.length) return;
        if (changed.some((x) => x.endsWith("open.json") || x === this.cache)) {
          if (await this.takeRequest(cx)) cx.notify();
        }
      }
    });
    // Dev hooks (`herdr-app do rules.<command>`): look at a state without clicking. They only change the view.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const [k, ...rest] = c.split(":");
        const v = rest.join(":");
        if (k === "world") this.pickWorld(cx, v);
        else if (k === "sel") { this.rsel = v; this.reveal(v); }
        else if (k === "open") { this.rsel = v; this.open[v] = !this.open[v]; }
        else if (k === "edit") { const r = this.rule(v); if (r) { this.rsel = v; this.reveal(v); this.startEdit(cx, "rule", v, r.text); } }
        else if (k === "add") this.startAdd(cx);
        else if (k === "cancel") this.cancelEdit(cx);
        else if (k === "sort") { this.sort = v === "sec" ? "sec" : "use"; keep("sort", this.sort); }
        else if (k === "filter") { this.filter = v || "all"; this.section = null; }
        else if (k === "section") { this.section = v || null; this.filter = "all"; }
        else if (k === "queue") this.queueAll = !this.queueAll;
        else if (k === "reload") await this.loadAll(cx);
        else if (k === "focus") this.handle.focus();
        cx.notify();
      }
    });
  }

  close() {
    this.watch?.cancel?.();
    this.edit?.state?.release?.();
  }

  async takeRequest(cx) {
    try {
      const r = JSON.parse(await readTextFile(`${this.cache}/open.json`));
      if (!r?.world || r.ts <= (this.seenReq ?? 0)) return false;
      this.seenReq = r.ts;
      this.sel = `${r.machine ?? "local"}/${r.world}`;
      keep("world", this.sel);
      if (r.rule) { this.rsel = r.rule; this.open = { [r.rule]: true }; }
      this.filter = "all";
      this.section = null;
      const w = this.worlds.find((x) => keyOf(x) === this.sel);
      if (w) this.reload(cx, w);
      return true;
    } catch { return false; }
  }

  sortWorlds() {
    // Projects first (more rules first), the common rules of each machine last, this computer before others.
    this.worlds.sort((a, b) => (isCommon(a) - isCommon(b)) || (isCommon(a) ? 0 : (b.count ?? 0) - (a.count ?? 0))
      || (a.machine ? 1 : 0) - (b.machine ? 1 : 0) || String(a.title).localeCompare(String(b.title)));
  }

  // Every machine answers on its own: this computer's worlds show at once, a slow machine's when it answers.
  async loadAll(cx) {
    this.loading = true;
    cx.notify();
    const where = [null, ...machines().filter((m) => m.name && m.layout !== "unavailable").map((m) => m.name)];
    const errors = [];
    const fresh = [];
    await Promise.all(where.map(async (machine) => {
      try {
        const r = await tool(machine, ["dump"], 30000);
        if (r.code === 3) return;
        if (r.code !== 0) { if (!machine) errors.push((r.stderr || r.stdout).trim()); return; }
        const d = JSON.parse(r.stdout);
        const got = (d.worlds ?? []).map((w) => ({ ...w, machine, machineLabel: machine ?? "Mac" }));
        fresh.push(...got);
        this.worlds = [...this.worlds.filter((x) => x.machine !== machine), ...got];
        this.sortWorlds();
        cx.notify();
      } catch (e) {
        if (!machine) errors.push(String(e?.message ?? e));
      }
    }));
    this.worlds = fresh;
    this.sortWorlds();
    if (!this.worlds.some((w) => keyOf(w) === this.sel)) this.sel = this.worlds[0] ? keyOf(this.worlds[0]) : "";
    this.error = errors.join("\n") || (this.worlds.length ? null : "Нет миров: на этой машине нет ~/.herdr/rules/worlds.json");
    this.loading = false;
    cx.notify();
  }

  current() {
    const shown = this.worlds.filter((w) => !hiddenWorld(w));
    return shown.find((w) => keyOf(w) === this.sel) ?? shown[0] ?? null;
  }

  rules(w = this.current()) {
    return (w?.sections ?? []).flatMap((s) => s.rules.map((r) => ({ ...r, section: s.name })));
  }

  rule(id) {
    return this.rules().find((r) => r.id === id) ?? null;
  }

  pickWorld(cx, key) {
    if (key === this.sel) return;
    this.sel = key;
    keep("world", key);
    this.cancelEdit(cx);
    this.filter = "all";
    this.section = null;
    this.rsel = null;
    this.open = {};
    this.queueAll = false;
  }

  reload(cx, w) {
    cx.spawn(async (cx) => {
      try {
        const r = await tool(w.machine, ["dump", "--world", w.world], 30000);
        if (r.code === 0) {
          const d = JSON.parse(r.stdout).worlds?.[0];
          if (d) Object.assign(w, d);
        }
      } catch { }
      cx.notify();
    });
  }

  // Run a write on the world's machine, show its one-line answer, reload the world.
  act(cx, w, args) {
    if (this.busy) return;
    this.busy = true;
    this.msg = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await tool(w.machine, [...args, "--json"], 60000);
        if (r.code === 0) {
          const d = JSON.parse(r.stdout.trim().split("\n").pop() || "{}");
          this.msg = { text: d.detail?.msg ?? (d.undone ? `отменено: ${d.detail?.msg ?? d.undone}` : "готово") };
        } else {
          this.msg = { text: (r.stderr || r.stdout).trim().replace(/^herdr-rules: /, ""), bad: true };
        }
      } catch (e) {
        this.msg = { text: String(e?.message ?? e), bad: true };
      }
      this.busy = false;
      this.edit?.state?.release?.();
      this.edit = null;
      const r = await tool(w.machine, ["dump", "--world", w.world], 30000).catch(() => null);
      if (r?.code === 0) {
        const d = JSON.parse(r.stdout).worlds?.[0];
        if (d) Object.assign(w, d);
      }
      this.handle?.focus();
      cx.notify();
    });
  }

  startEdit(cx, kind, id, value, placeholder) {
    this.edit?.state?.release?.();
    const st = TextareaState.new({ placeholder: placeholder ?? "", value: value ?? "" });
    st.set_auto_grow(1, 8);
    st.set_soft_wrap(true);
    this.edit = { kind, id, state: st };
    st.focus();
    cx.notify();
  }

  startAdd(cx) {
    const w = this.current();
    const secs = (w?.sections ?? []).map((s) => s.name);
    this.startEdit(cx, "add", "new", "", "Текст нового правила");
    this.edit.section = this.section ?? secs[secs.length - 1] ?? null;
  }

  submitEdit(cx, w) {
    const e = this.edit;
    if (!e || !w) return;
    const text = e.state.value().replace(/\s*\n\s*/g, " ").trim();
    if (!text) return;
    if (e.kind === "rule") {
      if (text === (this.rule(e.id)?.text ?? "").trim()) return this.cancelEdit(cx);
      this.act(cx, w, ["edit", w.world, e.id, "--text", text]);
    } else if (e.kind === "add") this.act(cx, w, ["add", w.world, "--text", text, ...(e.section ? ["--section", e.section] : [])]);
    else if (e.kind === "item") this.act(cx, w, ["answer", w.world, e.id, e.choice ?? "да", "--text", text]);
  }

  cancelEdit(cx) {
    this.edit?.state?.release?.();
    this.edit = null;
    this.handle?.focus();
    cx.notify();
  }

  reveal(id) {
    const at = this.rowIndex?.[id];
    if (at != null) this.scroll?.scroll_to_item(at + 1);
  }

  // J/K, arrows, Enter, E: over the rows as shown.
  key(e, cx) {
    if (this.edit || e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
    const k = e.key;
    const ord = this.order;
    if (!ord.length) return;
    let ix = ord.indexOf(this.rsel);
    if (k === "j" || k === "о" || k === "down") ix = Math.min(ord.length - 1, ix + 1);
    else if (k === "k" || k === "л" || k === "up") ix = ix < 0 ? 0 : Math.max(0, ix - 1);
    else if (k === "enter") { if (this.rsel) { this.open[this.rsel] = !this.open[this.rsel]; cx.notify(); } return; }
    else if (k === "e" || k === "у") { const r = this.rule(this.rsel); if (r) this.startEdit(cx, "rule", r.id, r.text); return; }
    else return;
    cx.stop_propagation();
    this.rsel = ord[ix];
    this.reveal(this.rsel);
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const amber = t.blocked, red = t.ansi1;
    const stop = (_e, cx) => cx.stop_propagation();
    const hover = (key) => (on, cx) => { if (on) this.hot = key; else if (this.hot === key) this.hot = null; cx.notify(); };
    const icon = (name, size, color) => svg(ICON(name)).size(size).flex_none().text_color(color);
    // An icon button: dim, dark under the pointer (an svg doesn't take its parent's hover color).
    const ibtn = (id, name, tip, fn, size = 14) => div().id(id).flex_none().size(24).rounded(6).flex().items_center().justify_center()
      .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(tip).on_hover(hover(id))
      .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
      .child(icon(name, size, this.hot === id ? t.foreground : t.muted));
    // A small filled button (answers, «В архив», «Вернуть»).
    const vbtn = (id, label, fn, kind = "grey") => {
      const bg = kind === "amber" ? tint(amber, 0.16) : kind === "red" ? tint(red, 0.13) : kind === "solid" ? t.solid : t.selected;
      const fg = kind === "solid" ? t.solid_foreground : kind === "amber" ? amber : kind === "red" ? red : t.foreground;
      return div().id(id).flex_none().h(22).px(8).rounded(5).flex().items_center().bg(bg).text_size(12).font_medium().text_color(fg)
        .whitespace_nowrap().cursor_pointer().hover((s) => s.opacity(0.85)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(label);
    };
    const linkBtn = (id, label, fn, color = t.muted) => div().id(id).flex_none().text_size(12).text_color(color).cursor_pointer()
      .whitespace_nowrap().hover((s) => s.text_color(t.foreground)).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }).child(label);
    const sshMark = (text) => div().flex_none().h(15).px(4).rounded(4).border_1().border_color(t.border).font_family(MONO())
      .text_size(9.5).text_color(t.muted).flex().items_center().child(text);
    const chip = (text, bg) => div().flex_none().px(4).rounded(4).bg(bg ?? t.selected).font_family(MONO()).text_size(11.5).line_height("18px")
      .text_color(t.foreground).child(text);
    const rich = (text, opts = {}) => h_flex().flex_wrap().gap_x(3.6).gap_y(1).items_center().min_w(0)
      .text_size(opts.size ?? 13.5).line_height(opts.lh ?? "20px").text_color(opts.color ?? t.foreground)
      .children(words(text, opts.limit).map((ws) => ws.length === 1 && !ws[0].code
        ? div().flex_none().when(Boolean(ws[0].bold), (s) => s.font_semibold()).child(ws[0].t)
        : h_flex().flex_none().items_center().children(ws.map((p) => (p.code ? chip(p.t, opts.chipBg)
          : div().flex_none().when(Boolean(p.bold), (s) => s.font_semibold()).child(p.t))))));

    const w = this.current();
    const queue = w?.queue ?? [];

    // ---------------- left: worlds, their sections, the filters
    const worldRow = (x) => {
      const k = keyOf(x), on = k === this.sel, opened = on || this.treeOpen[k];
      const q = x.queue?.length ?? 0;
      const id = `rl-w-${k}`;
      const row = h_flex().id(id).h(26).pl(6).pr(12).gap(6).items_center().rounded(5).cursor_pointer()
        .when(on && !this.section && this.filter !== "archive", (z) => z.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { if (on) { this.section = null; this.filter = "all"; cx.notify(); return; } this.pickWorld(cx, k); cx.notify(); })
        .child(div().id(`${id}-cv`).flex_none().size(14).flex().items_center().justify_center()
          .on_click((_e, cx) => { cx.stop_propagation(); if (!on) { this.treeOpen[k] = !this.treeOpen[k]; cx.notify(); } })
          .child(icon(opened ? "chevron-down" : "chevron-right", 12, t.dim)))
        .child(div().text_size(13).font_medium().truncate().child(worldLabel(x).replace(/ · .*/, "")))
        .when(isCommon(x), (s) => s.child(div().flex_none().text_size(12.5).text_color(t.muted).child(`· ${x.machineLabel}`)))
        .when(Boolean(x.machine), (s) => s.child(sshMark("ssh")))
        .child(div().flex_1())
        .when(q > 0, (s) => s.child(div().flex_none().h(16).px(5).rounded(8).bg(tint(amber, 0.16)).text_size(11).font_medium()
          .text_color(amber).flex().items_center().child(String(q))))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(x.error ? "!" : String(x.count ?? 0)));
      const kids = [];
      if (opened && !x.error) {
        for (const s of x.sections ?? []) {
          if (!s.rules.length) continue;
          const name = s.name ?? "Без раздела";
          const sid = `${id}-s-${name}`;
          const son = on && this.section === name;
          kids.push(h_flex().id(sid).h(24).pl(26).pr(12).gap(7).items_center().rounded(5).cursor_pointer()
            .when(son, (z) => z.bg(t.selected)).hover((st) => st.bg(son ? t.selected : t.hover)).on_mouse_down("left", stop)
            .on_click((_e, cx) => { this.pickWorld(cx, k); this.section = name; this.filter = "all"; cx.notify(); })
            .child(icon("file-text", 13, t.muted))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(name))
            .child(div().flex_none().text_size(12).text_color(t.muted).child(String(s.rules.length))));
        }
        const A = x.archive?.length ?? 0;
        if (A) {
          const aon = on && this.filter === "archive";
          kids.push(h_flex().id(`${id}-arch`).h(24).pl(26).pr(12).gap(7).items_center().rounded(5).cursor_pointer()
            .when(aon, (z) => z.bg(t.selected)).hover((st) => st.bg(aon ? t.selected : t.hover)).on_mouse_down("left", stop)
            .on_click((_e, cx) => { this.pickWorld(cx, k); this.filter = "archive"; this.section = null; cx.notify(); })
            .child(icon("archive", 13, t.dim))
            .child(div().flex_1().text_size(12.5).text_color(t.muted).child("Архив"))
            .child(div().flex_none().text_size(12).text_color(t.dim).child(String(A))));
        }
      }
      return v_flex().gap(1).child(row).children(kids);
    };

    const all = w ? this.rules(w) : [];
    const maxFires = Math.max(1, ...all.map((r) => r.fires_30d ?? 0));
    const fired = (r) => (r.fires_30d ?? 0) > 0;
    const FILTERS = [
      ["all", "Все правила", "rules", () => true],
      ["often", "Срабатывают часто", "activity", (r) => (r.fires_30d ?? 0) >= Math.max(2, maxFires / 2)],
      ["never", "Молчат", "circle", (r) => !fired(r)],
      ["fix", "Из твоих поправок", "quote", (r) => (r.corrections ?? 0) > 0 || (r.quotes ?? []).length > 0],
    ];
    const filterRows = w && !w.error ? FILTERS.map(([k, label, ic, fn]) => {
      const on = this.filter === k && !this.section;
      const id = `rl-f-${k}`;
      return h_flex().id(id).h(26).px(14).gap(8).items_center().cursor_pointer()
        .when(on, (z) => z.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { this.filter = this.filter === k && !this.section ? "all" : k; this.section = null; cx.notify(); })
        .child(icon(ic, 13, k === "fix" ? red : t.muted))
        .child(div().flex_1().text_size(12.8).when(on, (s) => s.font_medium()).child(label))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(String(all.filter(fn).length)));
    }) : [];

    const left = v_flex().id("rl-left").w(272).flex_none().h_full().bg(t.chrome).border_r(1).border_color(t.border)
      .child(h_flex().h(40).flex_none().pl(14).pr(8).gap(6).items_center()
        .child(div().text_size(13.5).font_semibold().child("Rules"))
        .child(div().flex_1())
        .when(this.loading, (s) => s.child(div().text_size(11.5).text_color(t.dim).child("загрузка…")))
        .when(Boolean(w && !w.error), (s) => s.child(ibtn("rl-new", "plus", "Новое правило", (cx) => this.startAdd(cx), 15))))
      .child(v_flex().id("rl-tree").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(8).gap(2)
        .children(this.worlds.filter((w) => !hiddenWorld(w)).map(worldRow))
        .when(filterRows.length > 0, (s) => s
          .child(div().mt(10).mx(-6).border_t(1).border_color(t.border))
          .child(div().h(32).px(8).flex().items_center().text_size(12).font_medium().text_color(t.muted)
            .child(`Показать в ${w ? worldLabel(w) : ""}`))
          .child(v_flex().mx(-6).children(filterRows))))
      .child(h_flex().h(30).flex_none().px(14).items_center().border_t(1).border_color(t.border)
        .child(div().truncate().text_size(11.5).text_color(t.dim)
          .child(w && !w.error ? `${w.count} из ${w.limit} · ${kb(w.bytes)} из ${kb(w.limit_bytes)} KB · ${String(w.file ?? "").split("/").pop()}${w.machine ? ` на ${w.machineLabel}` : ""}` : "")));

    // ---------------- right: header, queue, table
    const close = ibtn("rl-close", "x", "Закрыть (Esc)", () => closeOverlay(props().overlay), 15);
    const shell = (body) => h_flex().id("rl-root").size_full().bg(t.popover).text_color(t.foreground)
      .when(Boolean(this.handle), (s) => s.track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx)))
      .child(left)
      .child(v_flex().flex_1().min_w(0).h_full().child(body));
    const note = (text, color) => v_flex().size_full()
      .child(h_flex().h(40).px(12).items_center().child(div().flex_1()).child(close))
      .child(div().px(28).text_size(12.5).text_color(color ?? t.dim).child(text));
    if (!w) return shell(note(this.loading ? "загрузка…" : (this.error ?? "миров нет"), this.error ? red : null));
    if (w.error) return shell(note(w.error, red));

    const days = Math.min(30, w.fires_days ?? 0);
    const sw = (k, label) => div().id(`rl-sort-${k}`).h(24).px(10).rounded(5).flex().items_center().text_size(12.5).cursor_pointer()
      .when(this.sort === k, (z) => z.bg(t.popover)).text_color(this.sort === k ? t.foreground : t.muted)
      .when(this.sort === k, (s) => s.shadow_sm()).hover((s) => s.text_color(t.foreground)).on_mouse_down("left", stop)
      .on_click((_e, cx) => { this.sort = k; keep("sort", k); cx.notify(); }).child(label);
    const head = h_flex().flex_none().gap(12).items_center().pt(18).px(28)
      .child(div().text_size(20).line_height("26px").font_semibold().child(`Правила ${worldLabel(w)}`))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted)
        .child(`${w.count} из ${w.limit} · ${kb(w.bytes)} из ${kb(w.limit_bytes)} KB · ${w.file}${w.machine ? ` · ${w.machineLabel}` : ""}`))
      .child(h_flex().flex_none().gap(2).p(2).rounded(7).bg(t.selected).child(sw("use", "По срабатываниям")).child(sw("sec", "По разделам")))
      .child(ibtn("rl-reload", "refresh", "Перечитать", (cx) => { cx.spawn(async (cx) => this.loadAll(cx)); }, 14))
      .child(close);

    // The queue: one small line per item with its answers; a long queue folds after three.
    const editing = (kind, id) => this.edit && this.edit.kind === kind && this.edit.id === id;
    const editor = (idp, onSave, extra) => v_flex().gap(8).w_full()
      .child(div().id(`${idp}-box`).w_full().rounded(7).border_1().border_color(t.accent).bg(t.background).px(8).py(5).cursor_text()
        .on_mouse_down("left", stop).on_click(stop)
        .on_key_down((e, cx) => {
          if (e.key === "escape") { cx.stop_propagation(); this.cancelEdit(cx); }
          else if (e.key === "enter" && (e.modifiers.platform || e.modifiers.control)) { cx.stop_propagation(); onSave(cx); }
        })
        .child(Textarea.new(this.edit.state).w_full().text_size(13.5).text_color(t.foreground)))
      .child(h_flex().gap(6).items_center()
        .child(vbtn(`${idp}-ok`, this.busy ? "Пишу…" : "Сохранить", onSave, "solid"))
        .child(linkBtn(`${idp}-no`, "Отмена", (cx) => this.cancelEdit(cx)))
        .child(div().pl(6).text_size(11.5).text_color(t.dim).child("⌘↵ сохранить · Esc отмена"))
        .when(Boolean(extra), (s) => s.child(div().flex_1()).child(extra)));
    const itemRow = (it) => {
      const id = `rl-q-${it.id}`;
      const answers = it.answers ?? ["да", "нет"];
      const needsText = (a) => a === "переписать" || a === "поправить";
      const shown = it.proposed && it.kind !== "merge" && it.kind !== "missed" ? it.proposed : it.text;
      const lastQ = (it.quotes ?? []).slice(-1)[0];
      return v_flex().id(id).gap(4).py(6).pl(12).pr(8).rounded(7).bg(tint(amber, 0.08))
        .child(h_flex().gap(10).items_start()
          .child(div().pt(2).child(icon("rules", 14, amber)))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().gap(8).items_start().min_w(0)
              .child(div().flex_none().text_size(13).line_height("18px").font_medium().text_color(amber).child(it.word ?? it.kind))
              .child(div().flex_1().min_w(0).text_size(13).line_height("18px").child(plain(shown))))
            .when(Boolean(it.proposed) && (it.kind === "missed" || it.kind === "merge"), (s) => s.child(div().text_size(12).text_color(t.muted).child(`текст: ${plain(it.proposed)}`)))
            .when(Boolean(lastQ), (s) => s.child(div().truncate().text_size(12).text_color(t.muted).child(`«${String(lastQ?.text ?? "").replace(/\s+/g, " ")}» ${ddmm(lastQ?.ts)}`))))
          .when(!editing("item", it.id), (s) => s.child(h_flex().flex_none().gap(4).items_center()
            .children(answers.map((a, i) => vbtn(`${id}-a${i}`, a, (cx) => {
              if (needsText(a)) { this.startEdit(cx, "item", it.id, it.proposed ?? "", "новый текст правила"); this.edit.choice = a; return; }
              this.act(cx, w, ["answer", w.world, it.id, a]);
            }, i === 0 ? "amber" : "grey")))
            .when(Boolean(it.proposed) && !answers.some(needsText), (s) => s.child(ibtn(`${id}-ed`, "pencil", "Изменить текст и принять", (cx) => {
              this.startEdit(cx, "item", it.id, it.proposed, "текст правила");
              this.edit.choice = "да";
            }, 13))))))
        .when(editing("item", it.id), (s) => s.child(div().pl(24).child(editor(id, (cx) => this.submitEdit(cx, w)))));
    };
    const qShown = this.queueAll ? queue : queue.slice(0, 3);
    const queueBlock = queue.length ? v_flex().flex_none().gap(4).pt(14).px(28).children(qShown.map(itemRow))
      .when(queue.length > 3, (s) => s.child(linkBtn("rl-q-more", this.queueAll ? "свернуть" : `ещё ${queue.length - 3} к проверке`,
        (cx) => { this.queueAll = !this.queueAll; cx.notify(); }))) : null;

    // Rules the queue argues about (conflict items name both): a tag under the text.
    const disputes = {};
    for (const it of queue) {
      if (it.kind !== "conflict") continue;
      const m = /^conflict:([^:]+):(.*)$/.exec(it.key ?? "");
      const a = it.rule ?? m?.[1], b = m?.[2];
      if (a) disputes[a] = b || "?";
      if (b && /^[a-z]{1,2}\d+$/.test(b)) disputes[b] = a;
    }

    // ---------------- the table
    const COLS = { id: 34, use: 150, last: 64, fix: 118, act: 84 };
    const gridRow = (el) => el.gap(14);
    const header = gridRow(h_flex().flex_none().h(28).items_center().text_size(11.5).text_color(t.dim).border_b(1).border_color(t.border))
      .child(div().w(COLS.id).flex_none())
      .child(div().flex_1().min_w(0).child("Правило"))
      .child(div().w(COLS.use).flex_none().tooltip("Сколько сессий задели слова-признаки правила (считает ночной проход)")
        .child(days >= 30 ? "Срабатывало за 30 дней" : days ? `Срабатывало за ${days} дн.` : "Срабатывания"))
      .child(div().w(COLS.last).flex_none().child("Последний"))
      .child(div().w(COLS.fix).flex_none().child("Поправки"))
      .child(div().w(COLS.act).flex_none());

    const usage = (r) => {
      if (!(r.triggers ?? []).length) return div().text_size(12.5).text_color(t.dim).child("нет триггеров");
      const n = r.fires_30d ?? 0;
      if (!days) return div().text_size(12.5).text_color(t.dim).child("не считали");
      if (!n) return div().text_size(12.5).text_color(t.dim).child("ни разу");
      const hi = n >= maxFires / 2;
      const pct = Math.max(4, Math.round((n / maxFires) * 100));
      return h_flex().h(20).gap(8).items_center()
        .child(div().flex_1().h(6).rounded(3).bg(t.selected).child(div().h_full().rounded(3).bg(t.accent).opacity(hi ? 0.9 : 0.55).w(`${pct}%`)))
        .child(div().w(24).flex_none().text_size(12.5).text_color(hi ? t.foreground : t.muted).when(hi, (s) => s.font_semibold())
          .flex().justify_end().child(String(n)));
    };
    const fixTag = (r) => {
      const n = Math.max(r.corrections ?? 0, (r.quotes ?? []).length);
      if (r.missed) return h_flex().gap(4).items_center().child(icon("quote", 12, amber)).child(div().text_size(12.5).text_color(amber).child(`не сработало ${r.missed}`));
      if (!n) return null;
      return h_flex().gap(4).items_center().child(icon("quote", 12, red))
        .child(div().text_size(12.5).text_color(red).child(`${n} ${plural(n, "поправка", "поправки", "поправок")}`));
    };
    const detail = (label, value) => h_flex().gap(10).items_start()
      .child(div().w(76).flex_none().text_size(12.5).line_height("19px").text_color(t.muted).child(label))
      .child(value);

    const ruleRow = (r) => {
      const id = `rl-r-${r.id}`;
      const opened = Boolean(this.open[r.id]);
      const ed = editing("rule", r.id);
      const sel = this.rsel === r.id;
      const hot = this.hot === id;
      const quiet = !fired(r);
      const lastQ = (r.quotes ?? []).slice(-1)[0];
      let text;
      if (ed) text = editor(id, (cx) => this.submitEdit(cx, w));
      else {
        text = v_flex().gap(3).min_w(0)
          .child(div().id(`${id}-t`).rounded(4).mx(-4).px(4).cursor_text().hover((s) => s.bg(tint(t.accent, 0.06)))
            .tooltip("Нажми, чтобы изменить").on_mouse_down("left", stop)
            .on_click((_e, cx) => { cx.stop_propagation(); this.rsel = r.id; this.startEdit(cx, "rule", r.id, r.text, "текст правила"); })
            .child(rich(r.text, { color: quiet ? t.muted : t.foreground, limit: opened ? 0 : COLLAPSED_CHARS, chipBg: sel || hot ? t.hover : null })))
          .when(Boolean(disputes[r.id]), (s) => s.child(h_flex().gap(4).items_center().child(icon("rules", 12, amber))
            .child(div().text_size(12).text_color(amber).child(`спорит с ${disputes[r.id]}`))))
          .when(!disputes[r.id] && Boolean(lastQ) && !opened, (s) => s.child(h_flex().gap(6).min_w(0).items_center()
            .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`«${String(lastQ.text ?? "").replace(/\s+/g, " ")}»`))
            .child(div().flex_none().text_size(12).text_color(t.dim).child(`${ddmm(lastQ.ts)} ${String(lastQ.ts ?? "").slice(11, 16)}`))))
          .when(opened, (s) => s.child(v_flex().pt(8).gap(6)
            .child(detail("Триггеры", (r.triggers ?? []).length
              ? h_flex().flex_wrap().gap(6).children(r.triggers.map((x) => chip(x, sel || hot ? t.hover : null)))
              : div().text_size(12.5).line_height("19px").text_color(t.dim).child("нет: Herdr не видит, когда правило нужно, и не считает его")))
            .when((r.quotes ?? []).length > 0, (s) => s.child(detail("Поправки", v_flex().flex_1().min_w(0).gap(4)
              .children(r.quotes.map((q) => h_flex().gap(10).items_start()
                .child(div().w(76).flex_none().text_size(12).line_height("19px").text_color(t.dim).child(`${ddmm(q.ts)} ${String(q.ts ?? "").slice(11, 16)}`))
                .child(div().flex_1().min_w(0).text_size(12.5).line_height("19px").child(`«${String(q.text ?? "").replace(/\s+/g, " ")}»`)))))))
            .child(detail("Состояние", div().text_size(12.5).line_height("19px").text_color(t.muted)
              .child([r.fires_7d ? `за 7 дней ${r.fires_7d}` : "", r.state, r.created ? `с ${ddmm(r.created)}` : ""].filter(Boolean).join(" · ") || "—")))
            .child(detail("Файл", div().text_size(12.5).line_height("19px").text_color(t.muted)
              .child(`${w.file}${r.section ? ` · «${r.section}»` : ""}`)))));
      }
      const actions = h_flex().w(COLS.act).flex_none().h(20).gap(2).items_center().justify_end()
        .when(!ed && (hot || sel), (s) => s
          .child(ibtn(`${id}-ed`, "pencil", "Изменить", (cx) => { this.rsel = r.id; this.startEdit(cx, "rule", r.id, r.text, "текст правила"); }, 13))
          .child(ibtn(`${id}-ar`, "archive", "В архив", (cx) => this.act(cx, w, ["archive", w.world, r.id]), 14)))
        .when(!ed && !hot && !sel && quiet && (r.triggers ?? []).length > 0 && days > 0, (s) => s
          .child(vbtn(`${id}-ar2`, "В архив", (cx) => this.act(cx, w, ["archive", w.world, r.id]))));
      return gridRow(h_flex().id(id).flex_none().items_start().py(9).border_b(1).border_color(t.border).cursor_pointer()
        .when(sel || hot, (z) => z.bg(sel ? t.selected : t.hover)).rounded(6)
        .on_hover(hover(id)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { if (ed) return; this.rsel = r.id; this.open[r.id] = !opened; this.handle?.focus(); cx.notify(); }))
        .child(div().w(COLS.id).flex_none().pl(6).font_family(MONO()).text_size(11.5).line_height("20px").text_color(t.dim).child(r.id ?? "·"))
        .child(div().flex_1().min_w(0).child(text))
        .child(div().w(COLS.use).flex_none().child(usage(r)))
        .child(div().w(COLS.last).flex_none().text_size(12.5).line_height("20px").text_color(t.muted).child(r.last_seen ? ddmm(r.last_seen) : "—"))
        .child(div().w(COLS.fix).flex_none().h(20).flex().items_center().child(fixTag(r) ?? div()))
        .child(actions);
    };
    const groupHead = (label, n, extra) => h_flex().flex_none().h(28).mt(18).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(12.5).font_semibold().child(label))
      .child(div().text_size(12.5).text_color(t.dim).child(String(n)))
      .when(Boolean(extra), (s) => s.child(div().text_size(12.5).text_color(t.muted).child(extra)));
    const archRow = (a) => {
      const id = `rl-a-${a.id}`;
      return gridRow(h_flex().id(id).flex_none().items_start().py(9).border_b(1).border_color(t.border).on_hover(hover(id)))
        .child(div().w(COLS.id).flex_none().pl(6).font_family(MONO()).text_size(11.5).line_height("20px").text_color(t.dim).child(a.id))
        .child(v_flex().flex_1().min_w(0).gap(3).child(rich(a.text, { color: t.muted, limit: COLLAPSED_CHARS }))
          .when(Boolean(a.note), (s) => s.child(div().text_size(12).text_color(t.dim).child(a.note))))
        .child(div().w(COLS.use + COLS.last + COLS.fix + 28).flex_none())
        .child(h_flex().w(COLS.act).flex_none().justify_end().child(vbtn(`${id}-back`, "Вернуть", (cx) => this.act(cx, w, ["restore", w.world, a.id]))));
    };

    // What the table shows now, flat: group heads and rows as direct children, so the keys can scroll to a row.
    const items = [];
    const rowIndex = {};
    const order = [];
    const push = (el, rid) => { if (rid) { rowIndex[rid] = items.length; order.push(rid); } items.push(el); };
    const fn = (FILTERS.find((f) => f[0] === this.filter) ?? FILTERS[0])[3];
    const list = all.filter((r) => (this.section ? (r.section ?? "Без раздела") === this.section : fn(r)));
    if (editing("add", "new")) {
      const secs = (w.sections ?? []).map((s) => s.name).filter(Boolean);
      const pick = h_flex().gap(4).items_center().children(secs.map((name) => {
        const on = this.edit.section === name;
        return div().id(`rl-add-s-${name}`).h(22).px(8).rounded(5).flex().items_center().text_size(12).cursor_pointer()
          .bg(on ? tint(t.accent, 0.12) : t.selected).text_color(on ? t.accent : t.muted).on_mouse_down("left", stop)
          .on_click((_e, cx) => { this.edit.section = name; cx.notify(); }).child(name);
      }));
      push(groupHead("Новое правило", "", secs.length ? "· раздел:" : null));
      push(gridRow(h_flex().flex_none().py(10).items_start())
        .child(div().w(COLS.id).flex_none())
        .child(div().flex_1().min_w(0).child(editor("rl-add", (cx) => this.submitEdit(cx, w), secs.length ? pick : null))));
    }
    if (this.filter === "archive") {
      const A = (w.archive ?? []).slice().reverse();
      push(groupHead("Архив", A.length, "· агенты их не видят"));
      A.forEach((a) => push(archRow(a)));
      if (!A.length) push(div().pt(16).text_size(12.5).text_color(t.dim).child("Архив пуст"));
    } else {
      if (this.sort === "use") {
        const on = list.filter(fired).sort((a, b) => (b.fires_30d ?? 0) - (a.fires_30d ?? 0));
        const off = list.filter((r) => !fired(r));
        if (on.length) { push(groupHead("Срабатывают", on.length)); on.forEach((r) => push(ruleRow(r), r.id)); }
        if (off.length) {
          push(groupHead("Молчат", off.length, days ? `· за ${days >= 30 ? 30 : days} ${plural(days >= 30 ? 30 : days, "день", "дня", "дней")} агентам ни разу не понадобились` : "· срабатывания ещё не считали"));
          off.forEach((r) => push(ruleRow(r), r.id));
        }
      } else {
        for (const s of w.sections ?? []) {
          const ids = list.filter((r) => r.section === s.name);
          if (!ids.length) continue;
          push(groupHead(s.name ?? "Без раздела", ids.length));
          ids.forEach((r) => push(ruleRow(r), r.id));
        }
      }
      if (!list.length) push(div().pt(16).text_size(12.5).text_color(t.dim).child(all.length ? "Таких правил нет" : "Правил пока нет"));
      const A = w.archive ?? [];
      if (A.length && this.filter === "all" && !this.section) {
        push(groupHead("Архив", A.length, "· агенты их не видят"));
        A.slice().reverse().forEach((a) => push(archRow(a)));
      }
      if (!editing("add", "new")) push(div().pt(10).child(linkBtn("rl-add", "+ правило", (cx) => this.startAdd(cx), t.dim)));
    }
    this.rowIndex = rowIndex;
    this.order = order;

    const chipLine = this.section || (this.filter !== "all" && this.filter !== "archive")
      ? h_flex().flex_none().gap(8).items_center().pt(12).px(28).text_size(12.5).text_color(t.muted)
        .child("Показаны только:")
        .child(h_flex().h(22).pl(8).pr(2).gap(4).rounded(5).bg(t.selected).items_center().text_color(t.foreground)
          .child(this.section ? `раздел «${this.section}»` : (FILTERS.find((f) => f[0] === this.filter)?.[1] ?? "").toLowerCase())
          .child(ibtn("rl-chip-x", "x", "Показать все", (cx) => { this.filter = "all"; this.section = null; cx.notify(); }, 11)))
      : null;

    const table = v_flex().id("rl-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(28).pt(14).pb(40)
      .child(header).children(items);

    const footer = h_flex().h(34).flex_none().px(28).gap(12).items_center().border_t(1).border_color(t.border).bg(t.chrome)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.msg?.bad ? red : t.muted)
        .child(this.busy ? "пишу…" : this.msg?.text ?? (w.last ? `последнее: ${w.last.detail?.msg ?? w.last.action} · ${String(w.last.ts ?? "").slice(5, 16).replace("T", " ")}`
          : "J/K выбрать · Enter подробнее · E изменить")))
      .when(Boolean(w.last), (s) => s.child(h_flex().id("rl-undo").flex_none().gap(5).items_center().cursor_pointer().on_hover(hover("rl-undo"))
        .on_mouse_down("left", stop).on_click((_e, cx) => this.act(cx, w, ["undo", w.world]))
        .child(icon("undo", 13, this.hot === "rl-undo" ? t.foreground : t.muted))
        .child(div().text_size(12).text_color(this.hot === "rl-undo" ? t.foreground : t.muted).child("Отменить последнее"))));

    return shell(v_flex().size_full()
      .child(head)
      .when(Boolean(queueBlock), (s) => s.child(queueBlock))
      .when(Boolean(chipLine), (s) => s.child(chipLine))
      .child(table)
      .child(footer));
  }
}
