// Shared bits of the Changes panel: the reader on the space's machine (helper.py), git, links, words, small UI parts.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, hc, spaces, panes, focused, agents, readTextFile, appHome, home, layout, settings } from "herdr";

export const ICON = (name) => `mods/changes-panel/icons/${name}.svg`;
export const mono = () => settings().font_family || "JetBrains Mono";

// Reads write nothing under .git (no index refresh, no lock, no fsmonitor cookie).
export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotepath=false"];

let helperText = null;
async function helperSource() {
  helperText ??= await readTextFile(`${appHome()}/mods/changes-panel/helper.py`);
  if (!helperText) throw new Error("helper.py не найден");
  return helperText;
}

// One command of helper.py on a machine (null: this computer): its JSON, or an Error with what went wrong.
export async function helper(on, cmd, arg, timeout = 90000) {
  const r = await exec("python3", ["-c", await helperSource(), cmd, JSON.stringify(arg ?? {})], { on, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop());
  const out = JSON.parse(r.stdout);
  if (out?.error) throw new Error(out.error);
  return out;
}

export async function git(on, wt, args, timeout = 60000) {
  const r = await exec("git", args, { cwd: wt, on, timeout });
  return { ok: r.code === 0, out: r.stdout, err: (r.stderr || r.stdout || "").trim() };
}

export const errText = (e) => String(e?.message ?? e).replace(/^Error: /, "");

// Where the person works now: the shown space, its focused terminal's folder, its machine.
export function location() {
  const space = spaces().find((s) => s.active), f = focused();
  if (!space) return null;
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const cwd = pane?.cwd || (pane ? null : f?.cwd) || space.folder || "";
  return { space: space.id, name: space.name, machine: space.machine ?? null, cwd };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) { const x = find(c, id); if (x) return x; }
  return null;
}
// Is a stack showing this child (the rail switches them)?
export const showing = (stack, child) => find(layout(), stack)?.active === child;

// Links: work domains open through the program config names (mods/tasks/config.json open_with, e.g. ssh-browser),
// the rest in the default browser; the same rule the Tasks window uses.
let openWith = null;
export async function loadOpenWith() {
  if (openWith) return;
  try { openWith = JSON.parse((await readTextFile(`${appHome()}/mods/tasks/config.json`)) || "{}").open_with ?? []; }
  catch { openWith = []; }
}
export function openUrl(url) {
  if (!url) return;
  const host = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[\/:?#]/)[0].toLowerCase();
  const rule = (openWith ?? []).find((r) => (r.domains ?? []).some((d) => host === d || host.endsWith(`.${d}`)));
  if (rule?.run) exec(rule.run.replace(/^~/, home()), [url]).catch(() => exec("open", [url]).catch(() => {}));
  else exec("open", [url]).catch(() => exec("xdg-open", [url]).catch(() => {}));
}

// The agent a thread goes to: the task's executor (team.json impl) when it runs, else the space's agent
// (the focused one first).
export function agentFor(ctx) {
  if (!ctx) return null;
  const all = agents();
  if (ctx.executor && all.some((a) => a.address === ctx.executor)) return ctx.executor;
  const here = all.filter((a) => a.space === ctx.space);
  return (here.find((a) => a.focused) ?? here[0])?.address ?? null;
}
export async function sendTo(address, text) {
  const r = await hc(["send", address, text]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "hc send failed");
}

// A review thread as a message to the agent: where it is, what was said, what to do with it. Nothing goes to the
// MR by itself: the agent shows the owner what it did and what to answer.
export function threadPrompt(th, mr) {
  const where = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : "MR в целом";
  const site = mr?.provider === "github" ? "GitHub" : "GitLab";
  const [first, ...rest] = th.notes ?? [];
  const lines = [`Тред ревью в ${mr?.ref ?? "MR"} (${mr?.url ?? ""}), ${where}, автор ${first?.who ?? th.who}:`, `«${clean(first?.body ?? "")}»`];
  for (const n of rest) lines.push(`${n.who}: «${clean(n.body)}»`);
  lines.push(`Разберись с замечанием: если оно по делу, поправь код и закоммить (не пушь); если нет, подготовь короткий ответ ревьюеру. В ${site} сам не отвечай и тред не закрывай: покажи мне, что сделал и что ответить.`);
  return lines.join("\n");
}
export function threadsPrompt(list, mr) {
  const site = mr?.provider === "github" ? "GitHub" : "GitLab";
  const lines = [`Открытые треды ревью в ${mr?.ref ?? "MR"} (${mr?.url ?? ""}):`];
  list.forEach((th, i) => {
    const where = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : "MR в целом";
    lines.push(`${i + 1}. ${where}, ${th.notes?.[0]?.who ?? th.who}: «${clean(th.notes?.[0]?.body ?? "")}»`);
  });
  lines.push(`Разбери каждое: что по делу, поправь и закоммить (не пушь); на остальное подготовь короткие ответы. В ${site} сам не отвечай и треды не закрывай: покажи мне по каждому, что сделал и что ответить.`);
  return lines.join("\n");
}

// Markdown a reviewer or a bot writes, as plain text for a card.
export const clean = (s) => String(s ?? "").replace(/\*\*|__/g, "").replace(/^[\s⚠️❗❌✅🔴🟡]+/u, "").replace(/\r/g, "").trim();
export const short = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// The link to a thread in the browser.
export function threadUrl(th, mr) {
  if (th.url) return th.url;
  if (!mr?.url) return null;
  return th.note ? `${mr.url}#note_${th.note}` : mr.url;
}

export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
export const nfiles = (n) => `${n} ${plural(n, "файл", "файла", "файлов")}`;
export const ncommits = (n) => `${n} ${plural(n, "коммит", "коммита", "коммитов")}`;
export const nthreads = (n) => `${n} ${plural(n, "открытый тред", "открытых треда", "открытых тредов")}`;

const pad = (n) => String(n).padStart(2, "0");
// 15.12, or 19:54 for today; a date from ISO text or ms.
export function when(x) {
  if (!x) return "";
  const d = new Date(typeof x === "number" ? x : Date.parse(x));
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}${d.getFullYear() !== now.getFullYear() ? `.${String(d.getFullYear()).slice(2)}` : ""}`;
}
export const clock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export const fname = (p) => String(p ?? "").split("/").pop();
export const fdir = (p) => String(p ?? "").split("/").slice(0, -1).join("/");

// #rrggbb with an alpha, for tints of theme colors.
export const alpha = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c + Math.round(a * 255).toString(16).padStart(2, "0") : c);

// GitLab's words for why an MR can't be merged, in the panel's language.
export const MERGE_WORDS = {
  mergeable: "можно влить", ci_must_pass: "ждёт зелёный пайплайн", ci_still_running: "пайплайн ещё идёт",
  not_approved: "нет одобрения", discussions_not_resolved: "есть открытые треды", conflict: "конфликт с целевой веткой",
  need_rebase: "нужен rebase", draft_status: "черновик", blocked_status: "ждёт другой MR", requested_changes: "просят изменения",
  not_open: "закрыт", checking: "GitLab проверяет", unchecked: "не проверялся", jira_association_missing: "нет ключа задачи",
  approvals_syncing: "одобрения обновляются", commits_status: "проблема с коммитами", security_policy_violations: "политика безопасности",
};
export const PIPE_WORDS = { failed: "Пайплайн упал", canceled: "Пайплайн отменён", success: "Пайплайн прошёл", running: "Пайплайн идёт",
  pending: "Пайплайн ждёт", created: "Пайплайн создан", manual: "Пайплайн ждёт ручной шаг", skipped: "Пайплайн пропущен" };

// A small status chip: red, green, blue or grey.
export function chip(t, text, tone = "grey") {
  const c = { red: ["#8f3030", alpha(t.ansi1, 0.1)], green: ["#2f6b40", alpha(t.ansi2, 0.13)], blue: ["#1d5bd0", alpha(t.accent, 0.11)], grey: [t.muted, t.selected] }[tone];
  return div().flex_none().h(16).px(5).rounded(4).text_size(11).line_height("16px").font_medium().whitespace_nowrap().text_color(c[0]).bg(c[1]).child(text);
}

// Buttons: primary (accent), secondary (grey), ghost; sm is the 24 px one.
export function button(t, id, label, onClick, { kind = "sec", sm = true, icon = null, busy = false, disabled = false, tooltip = null } = {}) {
  const bg = kind === "pri" ? t.accent : kind === "sec" ? t.selected : "transparent";
  const fg = kind === "pri" ? t.accent_foreground : kind === "sec" ? t.foreground : t.muted;
  return h_flex().id(id).flex_none().h(sm ? 24 : 30).px(sm ? 10 : 12).gap(6).items_center().rounded(sm ? 6 : 7).bg(bg)
    .text_size(sm ? 12.5 : 13).font_medium().text_color(fg).whitespace_nowrap()
    .when(disabled || busy, (e) => e.opacity(0.55))
    .when(!disabled && !busy, (e) => e.cursor_pointer().hover((s) => s.bg(kind === "pri" ? "#1f5fdb" : kind === "sec" ? "#e6e6ea" : t.selected).text_color(kind === "pri" ? t.accent_foreground : t.foreground))
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .when(Boolean(icon) || busy, (e) => e.child(busy ? svg(ICON("spinner")).size(12).flex_none().spin(900) : icon))
    .child(label);
}

export const icon = (name, size, color) => svg(ICON(name)).size(size).flex_none().text_color(color);

// The file's mark in a list: added, deleted, modified (green square like GitHub Desktop; red for a deleted one).
export function fileMark(t, st) {
  const n = st === "A" || st === "?" ? "file-added" : st === "D" ? "file-deleted" : "file-modified";
  const c = st === "D" ? t.ansi1 : st === "U" ? t.blocked : st === "?" || st === "A" ? t.ansi2 : t.ansi2;
  return icon(n, 14, c);
}

// +a −d in green and red, tabular.
export function stats(t, a, d, size = 12) {
  return h_flex().flex_none().gap(5).text_size(size)
    .when(a > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${a}`)))
    .when(d > 0, (e) => e.child(div().text_color(t.ansi1).child(`−${d}`)));
}
