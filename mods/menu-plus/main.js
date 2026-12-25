// Modified from Herdr's built-in `menu` mod (github.com/herdrdev/herdr-app, Apache-2.0, see LICENSE here).
// Changed: the tab menu has Restart for each Claude or Codex in the tab (tabs-plus does the restart).
// Changed: space, tab and agent ("agent", from agents-plus) menus copy terminal IDs (hc addresses) and the tab ID.
// Changed: a machine's menu ("machine", from space-folders): its terminals' IDs, its address, New space, Rename (its label).
// Changed: a space shown as its folder's row (space-folders) has Folder… for the folder's menu.
// Changed: a chat space (space-folders passes adopt) has «Сделать задачей»: herdr-task adopt.
// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, notify } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

// "Copy ID <address>" for each terminal in these tabs; with several, each names its tab.
function copyIds(tabIds) {
  const here = panes().filter((p) => tabIds.includes(p.tab) && p.terminal);
  const tabName = (id) => spaces().flatMap((s) => s.tabs ?? []).find((c) => c.id === id)?.name;
  return here.map((p) => [
    here.length > 1 && tabIds.length > 1 && tabName(p.tab) ? `Copy ID ${p.terminal} \u00b7 ${tabName(p.tab)}` : `Copy ID ${p.terminal}`,
    "copy",
    { text: p.terminal },
  ]);
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(inTab
          ? [
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab": {
      // Claude and Codex in this tab: tabs-plus restarts one on the same conversation. By the
      // program too, not only the reported status: an old version that reports none needs it most.
      const kind = (p) => (p.app === "codex" || /^codex/.test(p.program?.key ?? "") ? "Codex" : p.app === "claude-code" || /^claude/.test(p.program?.key ?? "") ? "Claude" : null);
      const here = panes().filter((p) => p.tab === tg.id && p.terminal && kind(p));
      const restart = here.map((p) => [
        here.filter((q) => kind(q) === kind(p)).length > 1 ? `Restart ${kind(p)} ${p.terminal}` : `Restart ${kind(p)}`,
        `tabs-plus.restart:${p.terminal}`,
        {},
      ]);
      return [
        ...copyIds([tg.id]),
        ["Copy tab ID", "copy", { text: tg.id }],
        ...restart,
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    }
    case "agent":
      return [
        ["Copy ID", "copy", { text: tg.terminal }],
        ...(tg.tab ? [["Copy tab ID", "copy", { text: tg.tab }]] : []),
      ];
    case "machine":
      return [
        ...(tg.terminals ?? []).map((a) => [`Copy ID ${a}`, "copy", { text: a }]),
        ...(tg.host ? [[`Copy address ${tg.host}`, "copy", { text: tg.host }]] : []),
        ["New space…", `space-folders.add:${tg.machine}`, {}],
        ["Rename", `space-folders.label:${tg.machine}`, {}],
      ];
    case "space":
      return [
        ...copyIds((spaces().find((s) => s.id === tg.id)?.tabs ?? []).map((c) => c.id)),
        ["Rename", "space.rename", { id: tg.id }],
        // A chat space (space-folders says so, once herdr-task can adopt): it becomes a task.
        ...(tg.adopt ? [["Сделать задачей", `space-folders.adopt:${tg.id}`, {}]] : []),
        ...(tg.folder ? [["Folder…", `space-folders.folder:${tg.machine ?? ""}|${tg.folder}`, {}]] : []),
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

function menuIcon(command) {
  if (command.startsWith("tabs-plus.restart:")) return "mods/tabs-plus/restart.svg";
  if (command === "copy") return "mods/workspace-chrome/files.svg";
  if (command.startsWith("space-folders.label:")) return "mods/workspace-chrome/square-pen.svg";
  if (command.startsWith("space-folders.add:")) return "mods/workspace-chrome/plus.svg";
  if (command.startsWith("space-folders.folder:")) return "mods/workspace-chrome/folder.svg";
  if (command.startsWith("space-folders.adopt:")) return "mods/workspace-chrome/git-branch.svg";
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? "panel-right" : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    closeOverlay(props()?.overlay);
    if (it[1] === "copy") {
      cx.write_to_clipboard(it[2].text);
      notify({ title: `Copied ${it[2].text}`, level: "success", timeout: 2000 });
    } else if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (list[i - 1][1] === "copy" && it[1] !== "copy" || list[i - 1][1].startsWith("tabs-plus.restart:") && !it[1].startsWith("tabs-plus.restart:") || it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
