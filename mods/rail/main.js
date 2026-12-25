// The left rail: Inbox, Spaces, Tasks, Reviews, Worklog, and Settings at the bottom. Tasks is the tasks mod in the centre
// (started tasks, the finished ones with «Продолжить», a new task) next to the Spaces sidebar.
// A click shows that panel in the sidebar's `side` stack and its main part in the `center` stack
// (Spaces keeps the terminals in the centre), and writes shared `rail.panel`. Reviews is the devflow mod as a panel (filters
// in the sidebar, MRs in the centre; its count is shared `devflow.waiting`, MRs waiting on the owner), Worklog the
// calendar of what was done (whose work and the month in the sidebar, the week in the centre). A space's changes open
// from the branch chip on its row in Spaces (`center-changes`), not from here. Files is the column toggled by the
// button at the start of the tab bar (tabs-plus), ⌘E or ⌘⌥3.
// Keys send `rail.<panel>` (keys.json). Settings opens a small menu (this mod as a popup, props.menu).
// Modes (2026-12-24): the `modes` mod (the column left of this rail) picks the current mode and writes shared
// `worlds.hidden` = the codes of every other mode; ⌘⌥0 (modes.hide) hides the work mode for screen sharing. This rail
// shows only the current mode's panels and Settings items (`panels`, `menu` in shared `modes.list`), shows them
// on a switch with a short fade (shared `mode.switch`), and keeps the focused space out of hidden worlds (a key, the
// palette or a click on Herdr's own lists could land there): it goes back to the last space shown. ⌘] / ⌘[ and
// ⌃1…9 go through the rail (`rail.agent-next`, `rail.space-N`) and skip hidden spaces.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, shared, setShared, layout, updates, openOverlay, closeOverlay, nextCommand, spaces, agents, readTextFile, appHome } from "herdr";

const ICON = (name) => `mods/rail/${name}.svg`;
const PANELS = [
  { id: "inbox", label: "Inbox", side: "side-inbox", center: "center-inbox" },
  { id: "spaces", label: "Spaces", side: "side-spaces", center: "center-main" },
  { id: "tasks", label: "Tasks", side: "side-spaces", center: "center-tasks" },
  { id: "reviews", label: "Reviews", side: "side-reviews", center: "center-reviews", count: "devflow.waiting" },
  { id: "worklog", label: "Worklog", side: "side-worklog", center: "center-worklog" },
];
const MENU = [
  ["menu-settings", "Настройки Herdr", () => run("app.settings")],
  ["menu-setup", "Машины и настройка", () => run("mod.open", { name: "setup-map" })],
  ["menu-rules", "Rules", () => run("mod.open", { name: "rules" })],
  ["menu-deploys", "Deploys", () => run("mod.open", { name: "envs" })],
];

// The current mode from the modes mod (null without modes.json: every panel and item, as before modes).
const modeNow = () => (shared("modes.list") ?? []).find((m) => m.id === shared("mode")) ?? null;
const MENU_ID = { settings: "menu-settings", setup: "menu-setup", rules: "menu-rules", deploys: "menu-deploys" };
const hidden = () => new Set(shared("worlds.hidden") ?? []);
// Hidden by the current mode or ⌘⌥0: the space's machine, or the world of the folder it shows under in Spaces.
function away(s) {
  const h = hidden();
  if (!h.size || !s) return false;
  if (s.machine && h.has(s.machine)) return true;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  return Boolean(g?.world && h.has(g.world));
}
// A space in a mode hidden by ⌘⌥0 (or, without modes, any hidden space): the one case the rail moves focus away.
function shareHidden(s) {
  const list = shared("modes.list") ?? [];
  if (!list.length) return true;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  const codes = [s.machine, g?.world].filter(Boolean);
  return list.some((m) => m.hidden && codes.some((c) => m.keys.includes(c)));
}
// Settings items of the current mode (all of them without modes); Deploys never while its world is hidden.
const menuItems = () => {
  const m = modeNow(), allow = m?.menu ? new Set(m.menu.map((k) => MENU_ID[k] ?? k)) : null;
  return MENU.filter(([id]) => (!allow || allow.has(id)) && (id !== "menu-deploys" || !hidden().has("wb")));
};

// Agents in Herdr's order, without the hidden ones; ⌘] / ⌘[ go round them as agent.next / .prev do.
function stepAgent(dir) {
  if (!hidden().size) { run(dir > 0 ? "agent.next" : "agent.prev"); return; }
  const sp = new Map(spaces().map((s) => [s.id, s]));
  const list = agents().filter((a) => !away(sp.get(a.space)));
  if (!list.length) return;
  const at = list.findIndex((a) => a.focused);
  const next = list[(((at < 0 ? (dir > 0 ? -1 : 0) : at) + dir) % list.length + list.length) % list.length];
  run("agent.focus", { terminal: next.address });
}

// ⌃N: the N-th space in Herdr's order, counting only the ones shown.
function pickSpace(n) {
  const s = spaces().filter((x) => !away(x))[n - 1];
  if (s) run("space.select", { id: s.id });
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Which panel the sidebar shows now: the `side` stack decides, so a mod that selects it directly counts too.
// Tasks shares the sidebar with Spaces, so the centre tells them apart; any other centre (a space's changes) is Spaces.
const current = () => {
  const l = layout(), side = find(l, "side")?.active, center = find(l, "center")?.active;
  return (PANELS.find((p) => p.side === side && p.center === center) ?? PANELS.find((p) => p.side === side))?.id ?? shared("rail.panel") ?? "spaces";
};

function select(id) {
  const p = PANELS.find((x) => x.id === id);
  if (!p) return;
  if (find(layout(), "sidebar")?.hidden) run("layout.show", { id: "sidebar" });
  run("layout.select", { stack: "side", child: p.side });
  run("layout.select", { stack: "center", child: p.center });
  if (shared("rail.panel") !== id) setShared("rail.panel", id);
}

export default class Rail extends View {
  init(_props, cx) {
    if (props()?.menu) return;
    this.cx = cx;
    this.seen = shared("mode.switch")?.n ?? 0;
    // Reviews only when devflow is installed, Worklog only with the worklog mod (neither is in the public repo).
    this.installed = new Set(["inbox", "spaces", "tasks"]);
    for (const [id, mod] of [["reviews", "devflow"], ["worklog", "worklog"]])
      readTextFile(`${appHome()}/mods/${mod}/mod.json`).then(() => { this.installed.add(id); cx.notify(); }, () => {});
    // The window opens on Spaces with the terminals in the centre, whatever was shown when it closed.
    if (window()) select("spaces");
    // While a world is hidden, the focused space never stays in it.
    cx.timer.every(250, () => this.guard());
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand()).split(".").pop();
        if (c === "hide") run("modes.hide");
        else if (c === "agent-next" || c === "agent-prev") stepAgent(c === "agent-next" ? 1 : -1);
        else if (/^space-\d$/.test(c)) pickSpace(Number(c.slice(6)));
        else if (c === "search") {
          // ⌘K: the search line lives in Spaces; a command reaches only a mod on screen, so show Spaces first.
          const shown = current() === "spaces";
          select("spaces");
          if (shown) run("space-folders.search");
          else cx.timer.after(120, () => run("space-folders.search"));
        } else select(c);
        cx.notify();
      }
    });
  }

  // The focused space in a world hidden by ⌘⌥0 (screen sharing): back to the last one shown, else the first shown.
  // A space of another mode that isn't hidden that way is the modes mod's business: it switches the mode.
  guard() {
    const sp = spaces(), front = sp.find((s) => s.active);
    if (!front) return;
    if (!away(front) || !shareHidden(front)) { if (!away(front)) this.lastShown = front.id; return; }
    const back = sp.find((s) => s.id === this.lastShown && !away(s)) ?? sp.find((s) => !away(s));
    if (back) run("space.select", { id: back.id });
  }

  menu(t) {
    const overlay = props().overlay;
    const ready = Boolean(updates().app.ready);
    const items = ready ? [...menuItems(), ["menu-update", "Перезапустить с обновлением", () => run("app.update")]] : menuItems();
    return v_flex().id("rail-menu").size_full().p(5).gap(1).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .children(items.map(([id, label, action]) => div().id(id).h(30).px(10).flex().items_center().rounded(6).cursor_pointer()
        .text_color(id === "menu-update" ? t.accent : t.foreground)
        .hover((s) => s.bg(t.hover)).on_click(() => { closeOverlay(overlay); action(); }).child(label)));
  }

  item(t, id, label, on, badge, dot, action) {
    const stop = (e, cx) => { this.pressAt = e.position; cx.stop_propagation(); };
    const hot = this.hot === id && !on;
    return v_flex().id(`rail-${id}`).relative().flex_none().w(58).h(50).gap(3).items_center().justify_center().cursor_pointer()
      .text_color(on ? t.accent : hot ? t.foreground : t.muted)
      .on_hover((h, cx) => { if (h) this.hot = id; else if (this.hot === id) this.hot = null; cx.notify(); })
      .on_mouse_down("left", stop).on_click(action)
      .child(div().w(36).h(26).rounded(7).flex().items_center().justify_center()
        .when(on, (el) => el.bg(`${t.accent}1a`)).when(hot, (el) => el.bg(t.selected))
        .child(svg(ICON(id)).size(17)))
      .child(div().h(13).text_size(10.5).whitespace_nowrap().text_color(on || hot ? t.foreground : t.muted)
        .when(on, (el) => el.font_medium())
        .child(label))
      .when(Boolean(badge), (el) => el.child(div().absolute().top(0).left(33).h(20).min_w(20).px(2).rounded(10)
        .border_2().border_color(t.background).bg(t.accent).text_color(t.accent_foreground)
        .flex().items_center().justify_center().text_size(10).font_semibold().child(String(badge))))
      .when(dot, (el) => el.child(div().absolute().top(4).left(40).size(7).rounded_full().bg(t.accent)));
  }

  render() {
    const t = theme();
    if (props()?.menu) return this.menu(t);
    const w = window();
    // On macOS the traffic lights sit over the rail's top.
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen;
    const on = current();
    const badge = (p) => {
      const n = Number(shared(p.id === "inbox" ? "inbox.count" : p.count ?? "") ?? 0);
      return n > 0 ? (n > 99 ? "99+" : n) : null;
    };
    const mode = modeNow(), allow = mode?.panels ? new Set(mode.panels) : null;
    const items = PANELS.filter((p) => this.installed?.has(p.id) && (!allow || allow.has(p.id)))
      .map((p) => this.item(t, p.id, p.label, p.id === on, badge(p), false, () => select(p.id)));
    // A mode switch: the panels just change, fading in from 0.7 in 120 ms (no sliding, 2026-12-25).
    const sw = shared("mode.switch");
    if (sw && sw.n !== this.seen) {
      this.seen = sw.n;
      this.slide = { n: sw.n, dir: sw.dir || 1, start: true };
      this.cx?.timer.after(16, () => { if (this.slide?.n === sw.n) { this.slide.start = false; this.cx.notify(); } });
    }
    const s = this.slide, go = { duration: 120, easing: "ease-out" };
    const panels = v_flex().id(`rail-slide-${s?.n ?? 0}`).relative().w_full().items_center().gap(1)
      .opacity(s?.start ? 0.7 : 1).transition("opacity", go)
      .child(items[0])
      .child(div().flex_none().w(24).h(1).my(3).bg(t.hover))
      .children(items.slice(1));
    return v_flex().size_full().bg(t.background).items_center().pt(lights ? 40 : 6).pb(6).gap(1)
      .child(panels)
      .child(div().flex_1())
      .child(this.item(t, "settings", "Settings", false, null, Boolean(updates().app.ready), () => {
        // Beside the rail, its bottom at the pressed point: the menu grows upwards from Settings.
        const height = 10 + (menuItems().length + (updates().app.ready ? 1 : 0)) * 31, y = this.pressAt?.y;
        openOverlay({ mod: "rail", kind: "popup", width: 230, height, at: y == null ? "pointer" : { x: 66, y: Math.max(8, y - height + 16) }, props: { menu: true } });
      }));
  }
}
