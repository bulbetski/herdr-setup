// Inbox: everything that wants the owner, from every machine, each with a proposed fix and one button to apply it.
// Two parts of one mod (props.part): "side" = the filters column (Все / Отложено / Готово, by type, by world);
// "main" = the wide grouped list in the centre, where the
// selected row opens in place: what happened, Herdr's proposal with one primary button and secondary actions, the
// «Откуда:» line, and for rules the small before/after. Keys in the list: J/K or arrows move, Enter applies,
// E hides, H puts off for an hour, / filters. The side writes shared `inbox.filter`; the mod writes `inbox.count`
// and the Dock badge. Data and actions: data.js.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea, TextView, ScrollHandle } from "gpui-base";
import { props, theme, settings, shared, setShared, run, notify, nextCommand, checking, window, agents } from "herdr";
import {
  S, GROUPS, GICON, ICONS, bump, buildItems, buildAll, shownItems, publishByWorld, feedName, markOf, markSeen, hide, snooze, restore, apply, openAgent,
  loadState, gatherLines, gatherTasks, gatherAgents, publishCount, ageOf, hhmm, clip, machineName,
} from "./data.js";

const icon = (name) => `${ICONS}/${name}.svg`;
// A theme colour with an alpha (#rrggbb or #rgb in, #rrggbbaa out; an alpha already there is replaced).
function alpha(c, a) {
  let h = String(c ?? "#000000").replace(/^#/, "");
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split("").map((x) => x + x).join("");
  return `#${h.slice(0, 6)}${a}`;
}
let uid = 0;

// Colours picked 2026-12-21 (the Inbox colour board), as in Spaces: logins and rules red, tasks and agents' questions
// blue, the rest orange; the day's tails on a barely yellow row like Spaces draws them. Blue arrows only on the open row.
const ORANGE = "#e8890c";
const isDark = (t) => parseInt(String(t.background ?? "#ffffff").slice(1, 3), 16) < 128;
function typeColor(t, grp) {
  if (grp === "Входы и доступ" || grp === "Правила") return t.ansi1;
  if (grp === "Нужен ответ" || grp === "Задачи") return isDark(t) ? "#748ffc" : "#4c6ef5";
  return ORANGE;
}
const tailBg = (t) => (isDark(t) ? alpha(ORANGE, "1a") : "#fffcee");
const tailHover = (t) => (isDark(t) ? alpha(ORANGE, "29") : "#fff6d6");
// A world's dot, the colour Spaces gives it: a top folder's `color` from the folders file (a hex or an ansi name),
// else its machine's colour (shared machines.colors, which Spaces reads from ~/.config/herdr-machine-colors.json).
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const hexOf = (c) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c : MARK[c] ?? null);
function worldDot(name, machines) {
  const f = name ? S.folders.find((x) => !x.parent && x.name === name) : null;
  if (hexOf(f?.color)) return hexOf(f.color);
  const mc = shared("machines.colors") ?? {};
  for (const m of machines) if (m && hexOf(mc[m])) return hexOf(mc[m]);
  return null;
}
const dotEl = (c, size = 8) => div().size(size).flex_none().rounded_full().bg(c);

// Word diff for the rules decision: removed words struck on red, added ones on green (Markdown + highlight ranges).
function wordDiff(a, b) {
  const A = String(a ?? "").replace(/`/g, "").split(/\s+/).filter(Boolean), B = String(b ?? "").replace(/`/g, "").split(/\s+/).filter(Boolean);
  const n = A.length, m = B.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  const push = (op, w) => { const last = out[out.length - 1]; if (last?.op === op) last.words.push(w); else out.push({ op, words: [w] }); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { push("=", A[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) push("-", A[i++]);
    else push("+", B[j++]);
  }
  while (i < n) push("-", A[i++]);
  while (j < m) push("+", B[j++]);
  return out;
}
const esc = (s) => s.replace(/([\\*_~`[\]<>#|])/g, "\\$1");
function diffMarkdown(before, after) {
  let md = "";
  const ranges = [];
  for (const seg of wordDiff(before, after)) {
    const text = esc(seg.words.join(" "));
    if (md) md += " ";
    const start = md.length;
    md += seg.op === "-" ? `~~${text}~~` : text;
    if (seg.op !== "=") ranges.push([start, md.length, seg.op]);
  }
  return { md, ranges };
}

export default class Inbox extends View {
  init(p, cx) {
    this.uid = ++uid;
    this.part = (props() ?? p)?.part === "side" ? "side" : "main";
    this.rev = -1;
    this.sel = null;          // the selected item's key
    this.hot = null;          // the hovered row
    this.edit = null;         // { key, state, choice, mode }
    this.basisOpen = new Set();
    this.typing = false;      // a text field has the keyboard
    this.busy = new Set();    // items being applied
    this.size = null;
    this.h = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.search = InputState.new({ placeholder: "Фильтр: вход, r2, задача" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.search.on("focus", () => { this.typing = true; });
    this.search.on("blur", () => { this.typing = false; });
    this.search.on("submit", (_e, cx) => { this.search.blur(); this.h.focus(); cx.notify(); });
    this.lastPanel = shared("rail.panel");
    if (checking()) return;
    cx.spawn(async (cx) => { await loadState(); cx.notify(); });
    cx.timer.every(2000, (cx) => this.tick(cx));
    // The list takes the keyboard outside render (Herdr refuses focus() during one): render only asks for it.
    cx.timer.every(80, () => { if (this.wantFocus) { this.wantFocus = false; this.h?.focus(); } });
    this.tick(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand());
        try { this.command(c, cx); } catch (e) { console.log(`inbox: ${c}: ${e?.message ?? e}`); }
        cx.notify();
      }
    });
  }

  close() {
    if (S.lead.id === this.uid) S.lead = { id: null, at: 0 };
    this.edit?.state?.release?.();
    this.search?.release?.();
  }

  // One copy at a time gathers (whoever ticked last within 6 s keeps it); every copy redraws when the data moved.
  tick(cx) {
    const now = Date.now();
    if (!S.lead.id || S.lead.id === this.uid || now - S.lead.at > 6000) {
      S.lead = { id: this.uid, at: now };
      const shown = window()?.visible !== false;
      if (now - S.last.lines > (shown ? 60000 : 300000)) { S.last.lines = now; gatherLines().catch(() => null); }
      if (now - S.last.tasks > (shown ? 120000 : 600000)) { S.last.tasks = now; gatherTasks().catch(() => null); }
      const sig = agents().filter((a) => a.status === "blocked" || a.status === "done").map((a) => `${a.address}:${a.status}:${a.since}`).join(",");
      if (sig !== this.agentSig || now - S.last.agents > 30000) { this.agentSig = sig; S.last.agents = now; gatherAgents().catch(() => null); }
      if (S.loaded) {
        const open = buildAll().filter((i) => markOf(i) === "open");
        publishByWorld(open);
        publishCount(shownItems(open).length);
      }
    }
    if (S.rev !== this.rev) { this.rev = S.rev; cx.notify(); }
  }

  items() { return buildItems(); }

  filter() { const f = shared("inbox.filter") ?? "all"; return f.startsWith("s:") ? "all" : f; }
  setFilter(f) {
    if (shared("inbox.filter") !== f) setShared("inbox.filter", f);
    run("layout.select", { stack: "center", child: "center-inbox" });
  }

  // What the main list shows: open items under the filter and the search text, or the done / later log.
  view(all) {
    const f = this.filter(), q = this.search.value().trim().toLowerCase();
    if (f === "done" || f === "snoozed") {
      return { log: S.st.log.filter((l) => (f === "snoozed") === (l.how === "snooze") && (f !== "snoozed" || (S.st.snoozed[l.sig] ?? 0) > Date.now())) };
    }
    let list = all.filter((i) => markOf(i) === "open");
    const [k, v] = f.includes(":") ? [f.slice(0, f.indexOf(":")), f.slice(f.indexOf(":") + 1)] : [f, ""];
    if (k === "g") list = list.filter((i) => i.grp === v);
    if (k === "w") list = list.filter((i) => (i.world || "") === v);
    if (k === "s") list = list.filter((i) => i.feed === v);
    if (q) list = list.filter((i) => `${i.title} ${i.where} ${i.src} ${i.prop}`.toLowerCase().includes(q));
    return { list };
  }

  fname(f) {
    if (f === "all") return "Все";
    if (f === "snoozed") return "Отложено";
    if (f === "done") return "Готово";
    const [k, v] = [f.slice(0, f.indexOf(":")), f.slice(f.indexOf(":") + 1)];
    return k === "s" ? feedName(v) : v;
  }

  // ---------------------------------------------------------------- acting

  select(key, cx, { scroll = false, list } = {}) {
    if (this.sel !== key) { this.edit?.state?.release?.(); this.edit = null; }
    this.sel = key;
    const it = (list ?? []).find((i) => i.key === key);
    if (it) markSeen(it);
    if (scroll && list) {
      const idx = this.childIndex(list, key);
      if (idx >= 0) this.scroll.scroll_to_item(idx);
    }
    cx?.notify();
  }
  // The body's children: a header per group, then a block per item.
  childIndex(list, key) {
    let idx = 0;
    for (const g of GROUPS) {
      const its = list.filter((i) => i.grp === g);
      if (!its.length) continue;
      idx++;
      for (const i of its) { if (i.key === key) return idx; idx++; }
    }
    return -1;
  }
  // After an item leaves, the selection moves to the one that took its place.
  leave(it, list) {
    const ix = list.findIndex((i) => i.key === it.key);
    const rest = list.filter((i) => i.key !== it.key);
    this.sel = rest.length ? rest[Math.min(Math.max(ix, 0), rest.length - 1)].key : null;
    this.edit?.state?.release?.();
    this.edit = null;
  }
  run(it, list, opts, cx) {
    if (!it || this.busy.has(it.key)) return;
    if (it.kind === "line" && !it.cmd && !opts?.secondary) { this.hideIt(it, list, cx); return; }
    if (it.kind === "rule" && !opts?.text && !opts?.choice && it.priAnswer?.edit) { this.startEdit(it, it.priAnswer.choice, cx); return; }
    this.busy.add(it.key);
    cx.notify();
    const before = S.rev;
    cx.spawn(async (cx) => {
      await apply(it, opts);
      this.busy.delete(it.key);
      if (S.rev !== before && markOf(it) !== "open") this.leave(it, list);
      cx.notify();
    });
  }
  hideIt(it, list, cx) {
    hide(it);
    this.leave(it, list);
    notify({ title: `Скрыл: ${clip(it.title, 60)}`, body: "Herdr ничего не делал, строка лежит в «Готово»", level: "success", timeout: 5000 });
    cx.notify();
  }
  later(it, list, cx) {
    snooze(it);
    this.leave(it, list);
    notify({ title: `Отложил на час: ${clip(it.title, 60)}`, body: `Вернётся в Inbox в ${hhmm(Date.now() + 3600000)}, если дело ещё не решено`, level: "success", timeout: 5000 });
    cx.notify();
  }
  startEdit(it, choice, cx) {
    this.edit?.state?.release?.();
    const value = it.kind === "agent" ? it.reply ?? "" : it.after ?? it.before ?? "";
    const state = TextareaState.new({ value, rows: 3 });
    state.on("focus", () => { this.typing = true; });
    state.on("blur", () => { this.typing = false; });
    this.edit = { key: it.key, state, choice };
    state.focus();
    cx.notify();
  }
  submitEdit(it, list, cx) {
    const e = this.edit;
    if (!e || e.key !== it.key) return;
    const text = e.state.value().trim();
    if (!text) return;
    this.run(it, list, it.kind === "rule" ? { text, choice: e.choice } : { text }, cx);
  }
  cancelEdit(cx) {
    this.edit?.state?.release?.();
    this.edit = null;
    this.typing = false;
    this.h.focus();
    cx.notify();
  }
  secondary(it, s, list, cx) {
    if (s.id === "later") return this.later(it, list, cx);
    if (s.id === "edit") return this.startEdit(it, s.choice, cx);
    if (s.id === "answer") return this.run(it, list, { choice: s.choice }, cx);
    if (s.id === "open") {
      if (it.kind === "agent") { openAgent(it); cx.notify(); return; }
      return this.run(it, list, { secondary: "open" }, cx);
    }
  }

  command(c, cx) {
    if (c === "focus") { this.h.focus(); return; }
    if (this.part !== "main") return;
    if (c.startsWith("filter_")) { this.setFilter(c.slice(7)); return; }
    if (c === "undo") { if (S.st.log[0]) restore(S.st.log[0].sig); return; }
    const all = this.items(), { list } = this.view(all);
    if (!list) return;
    const ix = list.findIndex((i) => i.key === this.sel), cur = list[ix];
    if (c === "next" || c === "j") this.select(list[ix < 0 ? 0 : Math.min(list.length - 1, ix + 1)]?.key ?? null, cx, { scroll: true, list });
    else if (c === "prev" || c === "k") this.select(list[ix < 0 ? 0 : Math.max(0, ix - 1)]?.key ?? null, cx, { scroll: true, list });
    else if (c === "apply" && cur) this.run(cur, list, undefined, cx);
    else if (c === "hide" && cur) this.hideIt(cur, list, cx);
    else if (c === "later" && cur) this.later(cur, list, cx);
    else if (c === "edit" && cur) { const s = (cur.secs ?? []).find((x) => x.id === "edit"); if (s) this.startEdit(cur, s.choice, cx); }
    else if (c === "cancel") this.cancelEdit(cx);
    else if (c === "refresh") { S.last.lines = 0; S.last.tasks = 0; S.last.agents = 0; this.tick(cx); }
  }

  onKey(e, cx, list) {
    const m = e.modifiers ?? {};
    if (this.typing) {
      const it = list?.find((i) => i.key === this.edit?.key);
      if (this.edit && e.key === "enter" && (m.platform || m.control)) { cx.stop_propagation(); if (it) this.submitEdit(it, list, cx); return; }
      if (e.key === "escape") {
        cx.stop_propagation();
        if (this.edit) this.cancelEdit(cx);
        else { this.search.set_value(""); this.search.blur(); this.h.focus(); cx.notify(); }
      }
      return;
    }
    if (m.platform || m.control || m.alt || !list) return;
    const k = e.key;
    const ix = list.findIndex((i) => i.key === this.sel), cur = ix >= 0 ? list[ix] : null;
    if (k === "j" || k === "down") { cx.stop_propagation(); this.select(list[ix < 0 ? 0 : Math.min(list.length - 1, ix + 1)]?.key ?? null, cx, { scroll: true, list }); return; }
    if (k === "k" || k === "up") { cx.stop_propagation(); this.select(list[ix < 0 ? 0 : Math.max(0, ix - 1)]?.key ?? null, cx, { scroll: true, list }); return; }
    if (k === "/" || e.key_char === "/") { cx.stop_propagation(); this.search.focus(); cx.notify(); return; }
    if (!cur) return;
    if (k === "enter") { cx.stop_propagation(); this.run(cur, list, undefined, cx); return; }
    if (k === "e") { cx.stop_propagation(); this.hideIt(cur, list, cx); return; }
    if (k === "h") { cx.stop_propagation(); this.later(cur, list, cx); }
  }

  // ---------------------------------------------------------------- drawing helpers

  t() { return theme(); }
  border() { return alpha(this.t().border, "a6"); }
  kb(label) {
    const t = this.t();
    return div().flex_none().h(17).px(4).rounded(4).border_1().border_color(t.border).bg(t.background).text_size(11).text_color(t.muted)
      .flex().items_center().child(label);
  }
  agentIcon(p, size) {
    const t = this.t();
    if (/claude/i.test(`${p?.key ?? ""} ${p?.name ?? ""}`)) return svg(icon("claude-star")).size(size).flex_none().text_color("#d97757");
    if (!p?.icon) return svg(icon("bot")).size(size).flex_none().text_color(t.muted);
    if (p.tint && !/\/codex\.svg$/.test(p.icon)) return svg(p.icon).size(size).flex_none().text_color(t.foreground);
    return image(p.icon).size(size).flex_none();
  }
  itemIcon(it, size = 15) {
    const t = this.t();
    if (it.icon === "agent") return this.agentIcon(it.program, size);
    return svg(icon(it.icon ?? "alert")).size(size).flex_none().text_color(it.tail ? ORANGE : typeColor(t, it.grp));
  }
  btn(id, label, kind, fn, { hint, ic, small } = {}) {
    const t = this.t();
    const bg = kind === "pri" ? t.solid : kind === "sec" ? t.selected : null;
    const fg = kind === "pri" ? t.solid_foreground : kind === "sec" ? t.foreground : t.muted;
    return h_flex().id(id).flex_none().h(small ? 24 : 30).px(small ? 10 : 12).gap(small ? 6 : 8).items_center().rounded(small ? 6 : 7)
      .text_size(small ? 12.5 : 13).font_medium().text_color(fg).cursor_pointer()
      .when(Boolean(bg), (el) => el.bg(bg))
      .hover((s) => (kind === "pri" ? s.opacity(0.9) : s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
      .when(Boolean(ic), (el) => el.child(svg(icon(ic)).size(13).text_color(fg)))
      .child(label)
      .when(Boolean(hint), (el) => el.child(div().text_size(11.5).font_weight(400).text_color(kind === "pri" ? alpha(t.solid_foreground, "b3") : t.dim).child(hint)));
  }
  iconBtn(id, ic, tip, fn, shown) {
    const t = this.t();
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer().tooltip(tip)
      .when(!shown, (el) => el.invisible())
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
      .child(svg(icon(ic)).size(14).text_color(t.muted));
  }
  mono(text, { size = 12, color } = {}) {
    const t = this.t();
    return div().w_full().px(12).py(7).rounded(7).border_1().border_color(this.border()).bg(t.chrome)
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(size).line_height(`${size + 7}px`).text_color(color ?? t.foreground)
      .child(text);
  }

  // ---------------------------------------------------------------- side: filters

  renderSide(all) {
    const t = this.t(), f = this.filter();
    const open = all.filter((i) => markOf(i) === "open");
    const sn = S.st.log.filter((l) => l.how === "snooze" && (S.st.snoozed[l.sig] ?? 0) > Date.now()).length;
    const dn = S.st.log.filter((l) => l.how !== "snooze").length;
    // color: the icon's colour; dot: a world dot instead of the icon; pill: the count on a pale plate of `color`;
    // state: a source's status dot before its sub line.
    const SC = { ok: t.done, old: "#f2b705", bad: t.ansi1, none: t.dim };
    const row = (id, ic, label, n, { sub, bad, extra, color, dot, pill, state } = {}) => {
      const on = f === id, zero = !n;
      const icc = color ? (zero ? alpha(color, "80") : color) : on ? t.accent : zero ? t.dim : t.muted;
      return h_flex().id(`nf-${id}`).min_h(28).mx(8).px(8).gap(9).rounded(6).cursor_pointer()
        .when(Boolean(sub), (el) => el.items_start().py(5)).when(!sub, (el) => el.items_center())
        .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => { this.setFilter(id); cx.notify(); })
        .child(dot ? h_flex().w(14).flex_none().justify_center().child(dotEl(dot))
          : svg(icon(ic)).size(14).flex_none().when(Boolean(sub), (el) => el.mt(2)).text_color(icc))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center().min_w(0).text_size(13).when(on, (el) => el.font_medium())
            .text_color(zero && !on ? t.dim : t.foreground).child(div().truncate().child(label)).when(Boolean(extra), (el) => el.child(extra)))
          .when(Boolean(sub), (el) => el.child(h_flex().gap(5).items_center().min_w(0)
            .when(Boolean(state), (x) => x.child(dotEl(SC[state] ?? t.dim, 6)))
            .child(div().flex_1().min_w(0).text_size(11.5).line_height("15px").truncate().text_color(bad ? t.ansi1 : t.muted).child(sub)))))
        .child(pill && n && color
          ? div().flex_none().h(17).px(6).rounded(9).bg(alpha(color, "1f")).text_size(11).font_semibold().text_color(color).flex().items_center().child(String(n))
          : div().flex_none().text_size(12).text_color(t.muted).child(n ? String(n) : ""));
    };
    const head = (label) => div().h(30).flex().items_end().px(16).pb(6).mt(8).text_size(12).font_medium().text_color(t.muted).child(label);
    const worlds = [];
    for (const i of open) {
      const w = i.world || "";
      let x = worlds.find((y) => y.name === w);
      if (!x) worlds.push((x = { name: w, n: 0, machines: new Set() }));
      x.n++;
      if (i.machine) x.machines.add(i.machine);
    }
    worlds.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const ssh = (m) => h_flex().gap(4).items_center().flex_none()
      .child(div().px(4).h(15).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).flex().items_center().child("ssh"))
      .child(div().text_size(12).font_weight(400).text_color(t.muted).child(machineName(m)));
    const access = [...S.lines.values()].map((x) => x.files.access?.updated ?? 0).reduce((a, b) => Math.max(a, b), 0);
    const body = v_flex().pt(2).pb(10)
      .child(row("all", "inbox", "Все", open.length))
      .child(row("snoozed", "clock", "Отложено", sn))
      .child(row("done", "check", "Готово", dn))
      .child(head("Что"))
      .children(GROUPS.map((g) => row(`g:${g}`, GICON[g], g, open.filter((i) => i.grp === g).length, { color: typeColor(t, g), pill: true })))
      .child(head("Где"))
      .children(worlds.map((w) => row(`w:${w.name}`, "folder", w.name || "без мира", w.n,
        { extra: w.machines.size === 1 && ![...w.machines][0].includes(".") ? ssh([...w.machines][0]) : null, dot: worldDot(w.name, w.machines) })));
    return v_flex().id("inbox-side").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().h(36).flex_none().px(14).gap(6).items_center()
        .child(div().text_size(13).font_semibold().child("Inbox"))
        .child(div().text_size(13).text_color(t.muted).child(S.loaded ? String(open.length) : "")))
      .child(div().id("inbox-side-body").flex_1().min_h(0).overflow_y_scrollbar().child(body))
      .child(h_flex().h(30).flex_none().px(14).gap(6).items_center().border_t(1).border_color(this.border()).text_size(11.5).text_color(t.dim)
        .child(svg(icon("clock")).size(12).text_color(t.dim))
        .child(div().truncate().child(access ? `проверка входов: следующая около ${hhmm(access + 3600000)}` : S.linesAt ? `обновлено ${hhmm(S.linesAt)}` : "собираю…")));
  }

  // ---------------------------------------------------------------- main: the list

  stepsRow(flow) {
    const t = this.t();
    const stops = flow?.stops ?? [];
    if (!stops.length) return null;
    return h_flex().flex_wrap().gap(4).items_center().mt(8).children(stops.flatMap((x, i) => {
      const now = flow.next?.id === x.id;
      const ic = x.status === "ok" ? ["check", t.ansi2] : x.status === "failed" ? ["x", t.ansi1] : x.status === "progress" ? ["clock", t.blocked] : ["circle", t.dim];
      const chip = h_flex().h(24).px(6).gap(5).items_center().rounded(5).text_size(12.5)
        .when(now, (el) => el.bg(x.status === "failed" ? alpha(t.ansi1, "14") : alpha(t.blocked, "17")).font_medium())
        .text_color(now ? (x.status === "failed" ? t.ansi1 : t.foreground) : x.status === "none" || x.status === "na" ? t.muted : t.foreground)
        .child(svg(icon(ic[0])).size(13).text_color(ic[1])).child(x.label ?? x.id);
      return i ? [svg(icon("arrow-right")).size(12).text_color(t.dim), chip] : [chip];
    }));
  }

  // The selected row, opened in place: what happened, the proposal card, «Откуда:».
  expand(it, list) {
    const t = this.t(), editing = this.edit?.key === it.key, busy = this.busy.has(it.key);
    let px = null;
    if (editing) {
      px = div().w_full().rounded(7).border_1().border_color(t.accent).bg(t.background).px(10).py(6)
        .child(Textarea.new(this.edit.state).w_full().text_size(14).text_color(t.foreground));
    } else if (it.kind === "line" && it.fix) {
      px = h_flex().w_full().gap(8).items_center().px(12).py(8).rounded(7).border_1().border_color(this.border()).bg(t.chrome)
        .child(div().font_family(settings().font_family ?? "JetBrains Mono").text_size(13).text_color(t.dim).child(it.machine ? `${machineName(it.machine)} %` : "~ %"))
        .child(div().font_family(settings().font_family ?? "JetBrains Mono").text_size(13).child(it.fix))
        .child(div().w(7).h(16).bg(t.foreground))
        .child(div().flex_1())
        .child(div().text_size(12).text_color(t.dim).child(it.machine ? `откроется на ${machineName(it.machine)}` : "откроется здесь"));
    } else if (it.kind === "line" && it.cmd) {
      px = this.mono(it.cmd.map((c) => (c.includes("/") ? c.split("/").pop() : c)).join(" "));
    } else if (it.kind === "task") {
      px = v_flex().w_full()
        .when(Boolean(it.prompt), (el) => el.child(div().text_size(12).text_color(t.muted).mb(4).child("Исполнителю уйдёт:"))
          .child(this.mono(clip(it.prompt, 420))))
        .when(Boolean(this.stepsRow(it.flow)), (el) => el.child(this.stepsRow(it.flow)));
    } else if (it.kind === "rule") {
      const after = it.after, before = it.before;
      if (before || after) {
        const { md, ranges } = after && before ? diffMarkdown(before, after) : after ? diffMarkdown("", after) : { md: esc(String(before).replace(/`/g, "")), ranges: [] };
        let tv = TextView.markdown(`ib-diff-${it.key}`, md).raw_html(false);
        for (const [a, b, op] of ranges) tv = tv.highlight_range(a, b, op === "-" ? alpha(t.ansi1, "1f") : alpha(t.ansi2, "2e"));
        px = div().w_full().text_size(14).line_height("24px").text_color(t.foreground)
          .when(!after, (el) => el.child(div().text_size(12).text_color(t.muted).mb(2).child(`${it.rule.rule ?? "правило"} сейчас:`)))
          .child(tv);
      }
    }
    const quotes = it.kind === "rule" ? it.quotes ?? [] : [];
    const qOpen = this.basisOpen.has(it.key);
    const basis = quotes.length ? v_flex().mt(12).pt(10).border_t(1).border_color(this.border()).gap(6).text_size(12.5).text_color(t.muted)
      .child(h_flex().gap(4).items_center()
        .child(div().child(`основано на ${quotes.length} ${quotes.length === 1 ? "твоей поправке" : "твоих поправках"} ·`))
        .child(div().id(`ib-basis-${it.key}`).text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8))
          .on_click((_e, cx) => { qOpen ? this.basisOpen.delete(it.key) : this.basisOpen.add(it.key); cx.notify(); })
          .child(qOpen ? "скрыть" : "показать")))
      .children((qOpen ? quotes.slice(-3) : quotes.slice(-1)).map((q) => h_flex().gap(10).items_start()
        .child(div().w(84).flex_none().text_size(12).text_color(t.dim).child(hhmm(Date.parse(q.ts ?? "") || 0)))
        .child(div().flex_1().min_w(0).text_color(t.foreground).child(`«${clip(q.text, qOpen ? 400 : 160)}»`)))) : null;

    const buttons = editing
      ? [this.btn(`ib-save-${it.key}`, it.kind === "agent" ? "Отправить" : "Сохранить и принять", "pri", (cx) => this.submitEdit(it, list, cx), { hint: "⌘↵" }),
        this.btn(`ib-cancel-${it.key}`, "Отмена", "ghost", (cx) => this.cancelEdit(cx))]
      : [this.btn(`ib-pri-${it.key}`, busy ? "…" : it.pri, "pri", (cx) => this.run(it, list, undefined, cx), { hint: "↵" }),
        ...(it.secs ?? []).map((s, i) => this.btn(`ib-sec-${it.key}-${i}`, s.label, s.ghost ? "ghost" : "sec", (cx) => this.secondary(it, s, list, cx), { ic: s.icon }))];

    const card = v_flex().w_full().max_w(780).rounded(10).border_1().border_color(t.border).bg(t.background).px(16).pt(12).pb(14)
      .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
        .child(svg(icon("reply")).size(13).text_color(t.accent)).child("Herdr предлагает"))
      .child(div().mt(4).text_size(15).line_height("23px").font_medium().child(it.propFull ?? it.prop))
      .when(Boolean(px), (el) => el.child(div().mt(8).child(px)))
      .child(h_flex().mt(12).gap(8).items_center().flex_wrap().children(buttons))
      .when(Boolean(basis), (el) => el.child(basis));

    const ctx = it.kind === "agent" && it.tail?.length
      ? v_flex().mt(14).max_w(780).gap(6).child(div().text_size(12).font_medium().text_color(t.muted).child("Последние строки агента"))
        .child(this.mono(it.tail.map((l) => clip(l, 160)).join("\n"), { size: 12 }))
      : it.kind === "line" && it.detail
        ? v_flex().mt(14).max_w(780).gap(6).child(div().text_size(12).font_medium().text_color(t.muted).child("Что ответила проверка"))
          .child(this.mono(it.detail, { size: 12 }))
        : null;

    return v_flex().w_full().pl(80).pr(20).pb(16).bg(it.tail ? tailBg(t) : t.chrome).border_b(1).border_color(this.border())
      .child(div().max_w(780).mt(2).mb(10).text_size(13.5).line_height("21px").text_color(t.foreground).child(it.what ?? ""))
      .child(card)
      .child(h_flex().mt(9).gap(4).text_size(12).text_color(t.dim)
        .child(div().font_medium().text_color(t.muted).child("Откуда:")).child(div().min_w(0).child(it.from ?? "")))
      .when(Boolean(ctx), (el) => el.child(ctx));
  }

  row(it, list) {
    const t = this.t(), sel = this.sel === it.key, hot = this.hot === it.key, busy = this.busy.has(it.key);
    const wide = (this.size?.width ?? 1300) >= 1000, propW = (this.size?.width ?? 1300) >= 1250 ? 420 : 300;
    const unread = !S.st.seen[it.sig];
    const actW = this.actW ?? 200;
    const dot = worldDot(it.world, [it.machine, it.on]);
    const meta = [it.world && !String(it.where ?? "").split(" · ").includes(it.world) ? it.world : null, it.where, it.src].filter(Boolean).join(" · ");
    return h_flex().id(`ib-row-${it.key}`).w_full().min_h(46).py(5).pl(24).pr(20).gap(12).items_center().relative()
      .when(sel, (el) => el.bg(it.tail ? tailBg(t) : t.chrome))
      .when(!sel, (el) => el.border_b(1).border_color(this.border()).when(it.tail, (x) => x.bg(tailBg(t))).hover((s) => s.bg(it.tail ? tailHover(t) : t.selected)))
      .cursor_pointer()
      .on_hover((on, cx) => { if (on) this.hot = it.key; else if (this.hot === it.key) this.hot = null; cx.notify(); })
      .on_click((_e, cx) => { this.h.focus(); this.select(sel ? null : it.key, cx, { list }); })
      .when(unread, (el) => el.child(div().absolute().left(9).top(20).size(6).rounded(3).bg(t.accent)))
      .child(h_flex().w(18).flex_none().justify_center().child(this.itemIcon(it)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().h(19).text_size(13).font_medium().truncate().child(it.title))
        .child(h_flex().h(17).gap(5).items_center().min_w(0)
          .when(Boolean(dot), (el) => el.child(dotEl(dot, 7)))
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).truncate().child(meta))))
      .when(wide, (el) => el.child(h_flex().w(propW).flex_none().gap(6).items_start()
        .child(svg(icon("reply")).size(12).mt(3).flex_none().text_color(sel ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).max_h(36).overflow_hidden().text_size(12.5).line_height("18px").text_color(t.foreground).child(it.prop ?? ""))))
      .child(div().w(44).flex_none().text_size(11.5).text_color(t.dim).flex().justify_end().child(ageOf(it)))
      .child(h_flex().w(actW).flex_none().gap(2).items_center().justify_end()
        .child(this.iconBtn(`ib-later-${it.key}`, "clock", "Позже · H", (cx) => this.later(it, list, cx), hot || sel))
        .child(this.iconBtn(`ib-hide-${it.key}`, "check", "Скрыть · E", (cx) => this.hideIt(it, list, cx), hot || sel))
        .child(div().w(4))
        .child(this.btn(`ib-go-${it.key}`, busy ? "…" : it.pri, sel ? "pri" : "sec", (cx) => this.run(it, list, undefined, cx), { small: true })));
  }

  logRow(l) {
    const t = this.t();
    const ic = l.how === "snooze" ? ["clock", t.muted] : l.how === "hide" ? ["x", t.muted] : ["check", t.ansi2];
    return h_flex().id(`ib-log-${l.sig}`).w_full().min_h(52).py(7).pl(24).pr(20).gap(12).items_center().border_b(1).border_color(this.border())
      .child(h_flex().w(18).flex_none().justify_center().child(svg(icon(l.icon === "agent" ? "bot" : l.icon ?? "alert")).size(15).text_color(t.muted)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().h(19).text_size(13).font_medium().text_color(t.muted).truncate().child(l.title))
        .child(div().h(17).text_size(12).text_color(t.muted).truncate().child(l.where ?? "")))
      .child(h_flex().w(380).flex_none().gap(7).items_center().text_size(12.5).text_color(t.foreground)
        .child(svg(icon(ic[0])).size(13).text_color(ic[1])).child(div().truncate().child(`${l.txt} · ${hhmm(l.at)}`)))
      .child(this.btn(`ib-back-${l.sig}`, "Вернуть в Inbox", "ghost", (cx) => { restore(l.sig); this.sel = l.key; cx.notify(); }, { small: true }));
  }

  renderMain(all) {
    const t = this.t(), f = this.filter(), v = this.view(all);
    let list = v.list;
    // Spaces asks to show one world-line item: shared inbox.focus = { id, machine, at }.
    const fo = shared("inbox.focus");
    if (fo?.at && fo.at !== this.focusAt) {
      this.focusAt = fo.at;
      const m = fo.machine ?? "", hit = all.find((i) => i.kind === "line" && i.raw?.id === fo.id && (i.on ?? "") === m)
        ?? all.find((i) => i.kind === "line" && i.raw?.id === fo.id);
      if (hit) {
        if (markOf(hit) !== "open") restore(hit.sig);
        if (f !== "all" || this.search.value()) { this.search.set_value(""); if (f !== "all") setShared("inbox.filter", "all"); }
        list = all.filter((i) => markOf(i) === "open");
        this.sel = hit.key;
        markSeen(hit);
        const idx = this.childIndex(list, hit.key);
        if (idx >= 0) this.scroll.scroll_to_item(idx);
        if (!checking()) this.wantFocus = true;
      }
    }
    if (list && this.sel && !list.some((i) => i.key === this.sel)) this.sel = list[0]?.key ?? null;
    if (list && !this.sel && list.length && this.autoSel !== f) { this.autoSel = f; this.sel = list[0].key; markSeen(list[0]); }
    const n = list ? list.length : v.log.length;
    this.actW = 64 + Math.min(170, 24 + Math.max(4, ...(list ?? []).map((i) => String(i.pri ?? "").length)) * 8);
    const bar = h_flex().h(46).flex_none().px(24).gap(10).items_center().border_b(1).border_color(this.border())
      .child(div().text_size(14).font_semibold().child(this.fname(f)))
      .child(div().text_size(13).text_color(t.muted).child(S.loaded ? String(n) : ""))
      .when(f !== "all", (el) => el.child(this.btn("ib-reset", "сбросить", "ghost", () => this.setFilter("all"), { small: true, ic: "x" })))
      .child(div().flex_1())
      .child(h_flex().id("ib-search").w(290).h(28).px(9).gap(7).items_center().rounded(7).border_1().border_color(this.typing && !this.edit ? t.accent : t.border)
        .cursor_text().on_click((_e, cx) => { this.search.focus(); cx.notify(); })
        .child(svg(icon("search")).size(13).text_color(t.muted))
        .child(div().flex_1().min_w(0).child(Input.new(this.search).w_full().text_size(12.5).text_color(t.foreground)))
        .child(this.kb("/")));

    let body;
    if (!S.loaded || (!S.linesAt && !list?.length)) body = [div().mt(140).flex().justify_center().text_size(13).text_color(t.dim).child("собираю…")];
    else if (list && !list.length || v.log && !v.log.length) {
      body = [v_flex().mt(140).items_center().gap(8).text_size(13).text_color(t.dim)
        .child(svg(icon("circle-check")).size(22).text_color(t.dim))
        .child(f === "done" ? "Пока ничего не разобрано" : f === "snoozed" ? "Ничего не отложено" : "Здесь всё разобрано")];
    } else if (v.log) {
      body = [h_flex().h(30).px(24).items_center().bg(t.chrome).border_b(1).border_color(this.border()).text_size(12).font_medium().text_color(t.muted)
        .child(f === "done" ? "Что сделал Herdr или что ты скрыл" : "Вернутся сами, если дело ещё не решено"), ...v.log.map((l) => this.logRow(l))];
    } else {
      body = [];
      for (const g of GROUPS) {
        const its = list.filter((i) => i.grp === g);
        if (!its.length) continue;
        body.push(h_flex().h(30).flex_none().px(24).gap(7).items_center().bg(t.chrome).border_b(1).border_color(this.border())
          .text_size(12).font_medium().text_color(t.muted)
          .child(svg(icon(GICON[g])).size(13).text_color(typeColor(t, g))).child(g).child(div().font_medium().text_color(typeColor(t, g)).child(String(its.length))));
        for (const it of its) body.push(v_flex().w_full().child(this.row(it, list)).when(this.sel === it.key, (el) => el.child(this.expand(it, list))));
      }
    }
    const foot = h_flex().h(32).flex_none().px(24).gap(5).items_center().border_t(1).border_color(this.border()).text_size(12).text_color(t.dim)
      .child(this.kb("J")).child(this.kb("K")).child("выбрать").child(div().w(10))
      .child(this.kb("↵")).child("применить").child(div().w(10))
      .child(this.kb("E")).child("скрыть").child(div().w(10))
      .child(this.kb("H")).child("позже").child(div().w(10))
      .child(this.kb("/")).child("фильтр")
      .child(div().flex_1())
      .when(S.drafting, (el) => el.child(div().child("готовлю ответы агентам…")));
    return v_flex().id("inbox-main").size_full().bg(t.background).text_color(t.foreground)
      .track_focus(this.h).on_key_down((e, cx) => this.onKey(e, cx, list))
      .on_size_change((size, cx) => { if (size.width !== this.size?.width) { this.size = size; cx.notify(); } })
      .child(bar)
      .child(v_flex().id("ib-body").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).pb(24).children(body))
      .child(foot);
  }

  render() {
    const all = this.items();
    if (this.part === "side") return this.renderSide(all);
    // Showing the Inbox (the rail switched to it) gives the list the keyboard.
    const panel = shared("rail.panel");
    if (panel !== this.lastPanel) { this.lastPanel = panel; if (panel === "inbox" && !checking()) this.wantFocus = true; }
    return this.renderMain(all);
  }
}
