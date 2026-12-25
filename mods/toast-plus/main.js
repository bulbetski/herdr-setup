// Modified from Herdr's built-in `toast` mod (github.com/herdrdev/herdr-app, Apache-2.0, see LICENSE here).
// Changed by bulbetski: see the setup's README for what differs from the original.
// How notifications look. Anything can post one with notify({ title, body,
// level, icon, action }); replace this mod to restyle them all. Click to
// run its action (e.g. go to the agent) and dismiss it.
// Added locally (screen sharing, 2026-12-21): while ⌘⌥0 (rail.hide) hides a world (shared "worlds.hidden", a machine's
// name such as "wb"), a toast about it closes at once, unseen: its action points at that machine's space or terminal
// ("wb/…"), or its text names the machine as a word or one of its spaces. With modes also a toast whose action points at
// a space of another mode (its machine, or the world of the folder it shows under in Spaces).

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, shared, spaces, agents, terminals } from "herdr";

// A whole word (the world's words are plain letters): "wb: connected", "Chrome-WB", "gitlab.wb", not "webwbx".
const word = (w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w}($|[^\\p{L}\\p{N}])`, "iu");

// Hidden by the current mode or ⌘⌥0: the space's machine, or the world of the folder it shows under in Spaces.
const hiddenWorlds = () => new Set(shared("worlds.hidden") ?? []);
function spaceHidden(s) {
  const h = hiddenWorlds();
  if (!h.size || !s) return false;
  if (s.machine && h.has(s.machine)) return true;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  return Boolean(g?.world && h.has(g.world));
}
// The space a toast's action points at: a space id, or a terminal, pane or tab in it, anywhere in its args (or after
// the colon of a "name:value" action).
function actionSpace(p) {
  const vals = [], walk = (v) => { if (typeof v === "string") vals.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
  walk(p.action?.args);
  const name = String(p.action?.name ?? "");
  if (name.includes(":")) vals.push(name.slice(name.indexOf(":") + 1));
  if (!vals.length) return null;
  const sp = spaces(), terms = [...agents(), ...terminals()];
  for (const v of vals) {
    const s = sp.find((x) => x.id === v) ?? sp.find((x) => x.id === terms.find((a) => a.address === v || a.pane === v)?.space)
      ?? sp.find((x) => (x.tabs ?? []).some((c) => c.id === v));
    if (s) return s;
  }
  return null;
}

function aboutHidden(p) {
  const hidden = shared("worlds.hidden") ?? [];
  if (!hidden.length) return false;
  if (spaceHidden(actionSpace(p))) return true;
  const text = `${p.title ?? ""}\n${p.body ?? ""}`;
  const args = JSON.stringify(p.action?.args ?? {});
  return hidden.some((m) => {
    if (args.includes(`"${m}/`) || args.includes(`"${m}"`)) return true;
    if (word(m).test(text)) return true;
    return spaces().some((s) => s.machine === m && (s.name ?? "").length >= 4 && text.includes(s.name));
  });
}

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class Toast extends View {
  init() {
    const p = props() ?? {};
    this.dropped = aboutHidden(p);
    if (this.dropped) closeOverlay(p.overlay);
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (this.dropped) return div();
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
