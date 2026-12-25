// The mode column: a narrow column at the very left of the window with one tile per mode (say Work, a
// company of your own, Personal). Picking a mode shows only that mode's things everywhere: its spaces,
// inbox, tasks, rail panels and Settings items. Modes come from ~/.config/herdr-app/modes.json (see
// modes.example.json); with no such file the column hides itself and nothing is filtered.
//
// A mode is { id, name, icon (briefcase | building | house), color, keys, panels, menu, hide_key?, default? }.
// `keys` are every code that marks a thing as this mode's: world codes (a Spaces folder's `world`, a rules
// world's `line_world`, a world-line item's `world`), machine names, task namespace ids, worklog source ids.
//
// This mod alone writes:
//   shared `mode`          the current mode's id;
//   shared `worlds.hidden` the keys of every other mode: the key every mod already filters on;
//   shared `modes.list`    the modes, for the rail (panels, menu) and others;
//   shared `mode.switch`   { mode, dir, n }: dir +1 when the new mode is later in the order, n counts switches,
//                          so panels can slide the new content in from that side;
//   shared `modes.hidden`  modes hidden by ⌘⌥0 (screen sharing): a mode with `hide_key` disappears with its tile.
// Counts on the other modes' tiles come from shared `inbox.byWorld` ({ code: open items }), summed over a mode's keys.
// Commands: modes.next, modes.prev, modes.pick-N (N-th tile shown), modes.hide.
import { View, div, svg } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme, run, window, shared, setShared, nextCommand, readTextFile, appHome, layout, spaces } from "herdr";

const FILE = () => `${appHome()}/modes.json`;
const ICONS = new Set(["briefcase", "building", "house"]);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const put = (k, v) => { if (!same(shared(k), v)) setShared(k, v); };

// The code that ties a space to a mode: its machine when a mode lists that machine, else the world of the
// folder it shows under in Spaces (shared space-folders.placed), else its machine.
function codeOf(s, modes) {
  if (s.machine && modes.some((m) => m.keys.includes(s.machine))) return s.machine;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  return g?.world ?? s.machine ?? null;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Modes extends View {
  init(_props, cx) {
    this.modes = [];
    this.hot = null;
    this.load(cx);
    // The file is edited by hand now and then: read it again every few seconds.
    cx.timer.every(4000, () => this.load(cx));
    // Focus follows the mode and the mode follows focus: a space of another mode brought to front (a
    // notification, ⌘P, Herdr's own lists) switches to that mode; each mode remembers its last space.
    this.last = {};
    cx.timer.every(250, () => this.follow());
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand()).split(".").pop();
        if (c === "next" || c === "prev") this.step(c === "next" ? 1 : -1);
        else if (/^pick-\d$/.test(c)) { const m = this.shown()[Number(c.slice(5)) - 1]; if (m) this.go(m.id); }
        else if (c === "hide") this.toggleHidden();
        cx.notify();
      }
    });
  }

  async load(cx) {
    let list = [];
    try {
      const d = JSON.parse((await readTextFile(FILE())) ?? "");
      list = (d.modes ?? []).filter((m) => m && m.id && Array.isArray(m.keys));
    } catch { list = []; }
    if (same(list, this.modes) && this.loaded) return;
    this.modes = list;
    this.loaded = true;
    // No modes: the column goes away and nothing is filtered (the setup works as it did before modes).
    const block = find(layout(), "modes");
    if (!list.length) {
      if (block && !block.hidden) run("layout.hide", { id: "modes" });
      if (shared("mode")) { put("mode", null); put("worlds.hidden", []); put("modes.list", []); }
    } else if (block?.hidden) run("layout.show", { id: "modes" });
    if (list.length) this.apply();
    cx.notify();
  }

  hiddenModes() { return new Set(shared("modes.hidden") ?? []); }
  shown() { const h = this.hiddenModes(); return this.modes.filter((m) => !h.has(m.id)); }
  current() {
    const id = shared("mode"), shown = this.shown();
    return shown.find((m) => m.id === id) ?? shown.find((m) => m.default) ?? shown[0] ?? null;
  }

  // Everything follows from the current mode and the hidden ones.
  apply() {
    const cur = this.current();
    if (!cur) return;
    put("mode", cur.id);
    const keys = new Set();
    for (const m of this.modes) if (m.id !== cur.id) for (const k of m.keys) keys.add(k);
    for (const k of cur.keys) keys.delete(k);
    put("worlds.hidden", [...keys]);
    const h = this.hiddenModes();
    put("modes.list", this.modes.map((m) => ({ id: m.id, name: m.name, icon: m.icon, color: m.color, keys: m.keys,
      panels: m.panels ?? null, menu: m.menu ?? null, hidden: h.has(m.id) })));
  }

  modeOfSpace(s) {
    const code = codeOf(s, this.modes);
    return code ? this.modes.find((m) => m.keys.includes(code)) ?? null : null;
  }

  // Reacts only to the focus moving to another space, never to the state itself: a mode with no space of its
  // own stays picked while the old space is still in front.
  follow() {
    if (!this.modes.length) return;
    const front = spaces().find((s) => s.active), cur = this.current();
    if (!front || !cur) return;
    // After a switch the focus is on its way to the new mode's space: wait for it (at most a second).
    if (this.pending) {
      if (front.id !== this.pending.id && Date.now() < this.pending.until) return;
      // It never landed (the space closed meanwhile): what is in front now stays, in the picked mode.
      if (front.id !== this.pending.id) this.front = front.id;
      this.pending = null;
    }
    const changed = front.id !== this.front;
    this.front = front.id;
    const m = this.modeOfSpace(front);
    if (!m || m.id === cur.id) { this.last[cur.id] = front.id; return; }
    // A mode hidden by ⌘⌥0 never comes back this way: the rail moves the focus out of it.
    if (!changed || this.hiddenModes().has(m.id)) return;
    this.moved(cur.id, m, false);
  }

  go(id) {
    const shown = this.shown(), from = this.current(), to = shown.find((m) => m.id === id);
    if (!to || to.id === from?.id) return;
    this.moved(from?.id, to);
  }

  // Switch from one mode to another (the order of all modes gives the side the new one comes in from).
  moved(fromId, to, focus = true) {
    const order = this.modes.map((m) => m.id);
    const dir = order.indexOf(to.id) > order.indexOf(fromId) ? 1 : -1;
    put("mode", to.id);
    this.apply();
    const n = (shared("mode.switch")?.n ?? 0) + 1;
    setShared("mode.switch", { mode: to.id, dir, n });
    // The new mode's last space comes to front (else its first one), so the terminals follow the mode.
    if (!focus) this.front = spaces().find((s) => s.active)?.id ?? this.front;
    if (focus) {
      const sp = spaces(), mine = (s) => this.modeOfSpace(s)?.id === to.id;
      const back = sp.find((s) => s.id === this.last[to.id] && mine(s)) ?? sp.find(mine);
      if (back && !back.active) { run("space.select", { id: back.id }); this.front = back.id; this.pending = { id: back.id, until: Date.now() + 1000 }; }
    }
    // The rail panel shown may not exist in the new mode (Reviews outside work): back to Spaces.
    const panel = shared("rail.panel");
    if (to.panels && panel && panel !== "spaces" && !to.panels.includes(panel)) run("rail.spaces");
  }

  step(d) {
    const shown = this.shown(), at = shown.findIndex((m) => m.id === this.current()?.id);
    const next = shown[at + d];
    if (next) this.go(next.id);
  }

  // ⌘⌥0: modes with `hide_key` disappear (tile, things, counts) or come back. Leaving a hidden mode goes to the
  // default one, and showing it again returns there if nothing else was picked meanwhile.
  toggleHidden() {
    const keyed = this.modes.filter((m) => m.hide_key).map((m) => m.id);
    if (!keyed.length) return;
    const h = this.hiddenModes(), hide = keyed.some((id) => !h.has(id));
    const cur = this.current();
    if (hide) {
      setShared("modes.hidden", [...new Set([...h, ...keyed])]);
      if (cur && keyed.includes(cur.id)) {
        this.backTo = cur.id;
        const to = this.shown().find((m) => m.default) ?? this.shown()[0];
        if (to) this.moved(cur.id, to);
      }
    } else {
      setShared("modes.hidden", [...h].filter((id) => !keyed.includes(id)));
      const back = this.backTo;
      this.backTo = null;
      if (back && shared("mode") === (this.shown().find((m) => m.default) ?? {}).id) this.go(back);
    }
    this.apply();
  }

  count(m) {
    const by = shared("inbox.byWorld") ?? {};
    return m.keys.reduce((s, k) => s + (Number(by[k]) || 0), 0);
  }

  tile(t, m, on) {
    const hot = this.hot === m.id && !on;
    const n = on ? 0 : this.count(m);
    const icon = ICONS.has(m.icon) ? m.icon : "briefcase";
    const key = this.shown().indexOf(m) + 1;
    return div().id(`mode-${m.id}`).relative().flex_none().w(48).h(44).flex().items_center().justify_center().cursor_pointer()
      .tooltip(`${m.name}${key <= 9 ? `  ⌃⌥${key}` : ""}`)
      .on_hover((h, cx) => { if (h) this.hot = m.id; else if (this.hot === m.id) this.hot = null; cx.notify(); })
      .on_click(() => this.go(m.id))
      // The marker on the left edge, as in Slack: tall for the current mode, short under the pointer.
      .when(on || hot, (el) => el.child(div().absolute().left(0).top(on ? 12 : 18).w(4).h(on ? 20 : 8)
        .rounded_r(3).bg(t.foreground)))
      .child(div().size(34).rounded(10).flex().items_center().justify_center()
        .bg(on ? m.color : `${m.color}${hot ? "33" : "1f"}`)
        .text_color(on ? "#ffffff" : m.color)
        .child(svg(`mods/modes/${icon}.svg`).size(18)))
      .when(n > 0, (el) => el.child(div().absolute().top(3).left(30).h(16).min_w(16).px(3).rounded(8)
        .border_2().border_color(t.selected).bg(t.background).text_color(m.color)
        .flex().items_center().justify_center().text_size(10).font_semibold().child(n > 99 ? "99+" : String(n))));
  }

  render() {
    const t = theme();
    const w = window();
    // On macOS the traffic lights sit over the window's top-left corner.
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen;
    const cur = this.current();
    return v_flex().size_full().bg(t.selected).items_center().pt(lights ? 40 : 6).pb(6).gap(4)
      .children(this.shown().map((m) => this.tile(t, m, m.id === cur?.id)));
  }
}
