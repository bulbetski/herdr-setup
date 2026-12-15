// Modified from Herdr's built-in `tabs` mod (github.com/herdrdev/herdr-app, Apache-2.0, see LICENSE here).
// Changed by bulbetski: see the setup's README for what differs from the original.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, run, openOverlay, theme, window, shared, layout, settings, keys, readTextFile, appHome, exec, notify, nextCommand } from "herdr";

// Claude or Codex in a pane: by the reported app, else by the program (an old version reports nothing).
const agentKind = (p) => (p.app === "codex" || /^codex/.test(p.program?.key ?? "") ? "Codex" : p.app === "claude-code" || /^claude/.test(p.program?.key ?? "") ? "Claude" : null);

// Explorer: file-preview (github.com/bborrero14/herdr-file-preview) as the layout's left column "explorer".
const EXPLORER = "explorer";
// Buttons that open a mod as a window: shown only when that mod is installed in mods/.
const OPENERS = [["redline", "MRs", "mods/changes/changes.svg"], ["tasks", "Tasks", null], ["worklog", "Worklog", null], ["setup-map", "Setup", null]];

// A keys.json combo as Herdr's status bar writes it: "cmd-shift-e" is ⌘⇧E on macOS, Ctrl+Shift+E elsewhere.
function shortcut(combo, mac) {
  const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
  const parts = combo.endsWith("--") ? [...combo.slice(0, -2).split("-"), "-"] : combo.split("-");
  return parts.map(p => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
}

function explorerTip(mac) {
  const k = keys().find(b => b.section === "global" && b.action === `layout.toggle:${EXPLORER}`);
  return "Show or hide the Explorer" + (k ? ` (${shortcut(k.keys, mac)})` : "");
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.installed = new Set();
    cx.spawn(async (cx) => {
      for (const [name] of OPENERS)
        if (await readTextFile(`${appHome()}/mods/${name}/mod.json`).then(() => true, () => false)) this.installed.add(name);
      cx.notify();
    });
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    this.restarting = new Set();
    // "restart:<terminal>" from the tab menu (menu-plus), "restart-now:<terminal>" from the confirm dialog.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c.startsWith("restart:")) this.restart(c.slice(8), false, cx);
        else if (c.startsWith("restart-now:")) this.restart(c.slice(12), true, cx);
      }
    });
  }

  // bin/agent-restart stops the agent and starts it again on the same conversation. A busy one asks first.
  restart(address, force, cx) {
    if (this.restarting.has(address)) return;
    const a = agents().find((x) => x.address === address);
    const term = terminals().find((x) => x.address === address);
    const name = a ? a.space_name || a.tab_name || address : term?.name || term?.labels?.where || address;
    this.restarting.add(address);
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(`${appHome()}/bin/agent-restart`, [address, ...(force ? ["--force"] : [])], { timeout: 60000 })
        .catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      this.restarting.delete(address);
      cx.notify();
      let res = null;
      try { res = JSON.parse(r.stdout.trim().split("\n").pop()); } catch {}
      if (r.code === 3 && res?.busy) {
        openOverlay({
          mod: "confirm", kind: "dialog", width: 380, height: 170,
          props: {
            title: `Restart ${name}?`,
            detail: `It is ${res.busy === "blocked" ? "waiting for you" : "working"}: the current turn stops. The conversation stays.`,
            command: { name: `tabs-plus.restart-now:${address}` },
          },
        });
      } else if (res?.ok) {
        notify({ title: `Restarted ${name}`, body: "Same conversation, new process.", level: "success", timeout: 4000 });
      } else {
        notify({ title: `Couldn't restart ${name}`, body: res?.error ?? (r.stderr || r.stdout || "agent-restart failed").trim(), level: "error" });
      }
    });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = (space?.tabs ?? []).filter(tab => !tab.settled || tab.active); // put-away tabs leave the bar
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu-plus", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const here = panes().filter((p) => p.tab === selected && p.terminal && agentKind(p));
    const restartable = here.find((p) => p.focused) ?? here[0] ?? null;
    const explorer = find(root, EXPLORER), explorerOn = Boolean(explorer && !explorer.hidden);
    const panelButton = (id, label, icon, tip) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).when(Boolean(tip), el => el.tooltip(tip))
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      // Restart the Claude or Codex of this tab (the focused pane's first) on the same conversation.
      .when(Boolean(restartable), el => el.child(button("tab-restart",
        this.restarting.has(restartable.terminal)
          ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.dim).spin(900)
          : svg("mods/tabs-plus/restart.svg").size(13),
        (_e, cx) => this.restart(restartable.terminal, false, cx)).tooltip(`Restart ${agentKind(restartable)}, keep the conversation`)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu-plus", kind: "popup", width: 250, height: 512 })))
      // Files and Changes (gitview) are gone: the Explorer column has the tree, history and changes.
      .when(Boolean(explorer), el => el.child(h_flex().id("toggle-explorer").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(explorerOn ? t.selected : t.chrome).text_color(explorerOn ? t.foreground : t.muted).tooltip(explorerTip(w?.platform === "macos"))
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => run("layout.toggle", { id: EXPLORER }))
        .child(svg("mods/files/file.svg").size(14)).child("Explorer")))
      .children(OPENERS.filter(([name]) => this.installed.has(name)).map(([name, label, icon]) =>
        h_flex().id(`open-${name}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
          .text_size(12).bg(t.chrome).text_color(t.muted).hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
          .on_click(() => run("mod.open", { name }))
          .when(Boolean(icon), el => el.child(svg(icon).size(14))).child(label)))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-plus/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-plus/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-plus/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
