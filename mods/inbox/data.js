// Inbox data: what wants the owner, gathered read-only from this computer and every machine connected via hc, on
// a timer. Four sources:
//   - agents: Herdr's agents() that are blocked or done (finished while nobody looked); their question is the last
//     message on the terminal screen (`hc read`). A reply is drafted once per question by a cheap model
//     (`claude -p --model haiku`), cached in .cache/inbox/drafts.json, and only sent when the owner clicks.
//   - world-line items: ~/.herdr/state/world-line.d/*.json on each machine (access checks with their `fix`, day-end
//     tails, servers, ...). Applying runs the item's action.cmd there (`local`: here), as the Spaces world line does.
//   - task moves: `herdr-task ls` (the ball: whose move it is, the snooze) and `herdr-task flow KEY` (the next step).
//     Applying does what the task panel's «Дальше» does for a prompt step (hc send to the executor), else opens the task.
//   - rules questions: `herdr-rules dump` per machine (the review queue); applying is `herdr-rules answer`.
// Module-wide (shared by the side and the main copy): one copy at a time gathers, both redraw when S.rev moves.
// Hidden, later and done marks persist in .cache/inbox/state.json.
import { agents, spaces, exec, hc, run, notify, setShared, shared, setBadge, appHome, home, readTextFile, checking } from "herdr";

export const GROUPS = ["Нужен ответ", "Задачи", "Входы и доступ", "Правила", "Прочее"];
// Group icons as the problem rows in Spaces draw them (picked 2026-12-21): lock for logins, list-checks for rules,
// triangle for the rest.
export const GICON = { "Нужен ответ": "msg", "Задачи": "mr", "Входы и доступ": "lock-keyhole", "Правила": "list-checks", "Прочее": "triangle-alert" };
export const ICONS = "mods/inbox/icons";

export const S = {
  rev: 0,
  machines: [],                 // names of connected machines
  lines: new Map(),             // machine key ("" here) -> { at, files: { name: { updated, items, menu } } }
  rules: new Map(),             // machine key -> { at, worlds } | { at, error }
  folders: [], labels: {},
  tasks: null, tasksAt: 0, tasksError: null,
  flows: new Map(),             // task key -> { at, flow }
  screens: new Map(),           // agent address -> { since, at, text }
  agentsAt: 0,
  drafts: {},                   // `${address}|${hash}` -> { question, reply, at } (busy: in progress, off: no model)
  draftQueue: [], drafting: false, noModel: false,
  st: { hidden: {}, snoozed: {}, applied: {}, seen: {}, log: [] },
  loaded: false, loading: false,
  lead: { id: null, at: 0 },
  busy: { lines: false, tasks: false, agents: false },
  last: { lines: 0, tasks: 0, flows: 0, agents: 0 },
  count: null, badge: undefined, linesAt: 0,
};
export const bump = () => { S.rev++; };

// ---------------------------------------------------------------- small helpers

const cache = () => `${appHome()}/.cache/inbox`;
const PATHS = 'PATH="$HOME/.config/herdr-app/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"';
const HT = (args, timeout = 30000) => exec("sh", ["-c", 'exec "$HOME/.config/herdr-app/bin/herdr-task" "$@"', "herdr-task", ...args], { timeout });
// herdr-rules on a machine: here the script in bin/, elsewhere its copy in ~/.local/bin (as mods/rules does).
export function rulesTool(machine, args, timeout = 60000) {
  if (!machine) return exec("sh", ["-c", 'exec python3 -I "$0" "$@"', `${appHome()}/bin/herdr-rules`, ...args], { timeout });
  return exec("sh", ["-c", 'f="$HOME/.local/bin/herdr-rules"; [ -f "$f" ] || exit 3; exec python3 -I "$f" "$@"', "herdr-rules", ...args], { on: machine, timeout });
}
const mkey = (m) => m ?? "";
const lastLine = (r) => String(r?.stderr || r?.stdout || "").trim().split("\n").pop() || `exit ${r?.code}`;
export const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
const toMs = (v) => (typeof v === "number" ? (v > 1e12 ? v : v * 1000) : Date.parse(v ?? "") || 0);
const pad = (n) => String(n).padStart(2, "0");
export function hhmm(ms) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date();
  const same = d.toDateString() === now.toDateString();
  return same ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function dur(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "сейчас";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
// The age column: how long an agent waits; for the rest, when it was seen (today's time, or the day).
export function ageOf(it) {
  if (!it.at) return "";
  if (it.kind === "agent") return dur(it.at);
  const d = new Date(it.at), now = new Date();
  return d.toDateString() === now.toDateString() ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
}

// ---------------------------------------------------------------- names: worlds and machines

export const machineName = (m) => (m ? S.labels[m] ?? m : "этот Mac");
const tilde = (p) => (p?.startsWith("~") ? home() + p.slice(1) : p ?? "");
// A world code (a short code from the folders file, or a machine name) as the owner sees it: a top folder of the sidebar that carries it, else a
// rules world with that id, else the machine's label.
export function worldTitle(code) {
  if (!code) return "";
  const f = S.folders.find((x) => !x.parent && x.world === code);
  if (f) return f.name;
  for (const [, r] of S.rules) for (const w of r.worlds ?? []) if (w.world === code && w.title) return w.title;
  return S.labels[code] ?? code;
}
// Where a space lives: its machine's world, or the top folder here whose path holds its folder.
function spaceWorld(s) {
  if (!s) return "";
  if (s.machine) return worldTitle(s.machine);
  const folder = tilde(s.folder || "~");
  let best = null;
  for (const f of S.folders) {
    if (f.parent || !f.path) continue;
    const p = tilde(f.path).replace(/\/+$/, "");
    if ((folder === p || folder.startsWith(`${p}/`)) && (!best || p.length > best.p.length)) best = { p, name: f.name };
  }
  return best?.name ?? "";
}
// A space's world code: the world of the folder it shows under in Spaces (space-folders.placed), else its machine, else
// the code of the top folder here whose path holds its folder.
function spaceCode(s) {
  if (!s) return null;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  if (g?.world) return g.world;
  if (s.machine) return s.machine;
  const folder = tilde(s.folder || "~");
  let best = null;
  for (const f of S.folders) {
    if (f.parent || !f.path || !f.world) continue;
    const q = tilde(f.path).replace(/\/+$/, "");
    if ((folder === q || folder.startsWith(`${q}/`)) && (!best || q.length > best.q.length)) best = { q, world: f.world };
  }
  return best?.world ?? null;
}
// Hidden by the current mode or ⌘⌥0: the space's machine, or the world of the folder it shows under in Spaces.
const hiddenWorlds = () => new Set(shared("worlds.hidden") ?? []);
function spaceHidden(s) {
  const h = hiddenWorlds();
  if (!h.size || !s) return false;
  if (s.machine && h.has(s.machine)) return true;
  const p = shared("space-folders.placed"), g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  return Boolean(g?.world && h.has(g.world));
}

// ---------------------------------------------------------------- persisted marks

export async function loadState() {
  if (S.loaded || S.loading || checking()) return;
  S.loading = true;
  try {
    const st = JSON.parse((await readTextFile(`${cache()}/state.json`).catch(() => null)) || "null");
    if (st) S.st = { hidden: st.hidden ?? {}, snoozed: st.snoozed ?? {}, applied: st.applied ?? {}, seen: st.seen ?? {}, log: st.log ?? [] };
  } catch {}
  try { S.drafts = JSON.parse((await readTextFile(`${cache()}/drafts.json`).catch(() => null)) || "{}") ?? {}; } catch {}
  for (const k of Object.keys(S.drafts)) if (S.drafts[k]?.busy) delete S.drafts[k];
  S.loaded = true;
  bump();
}
function writeJson(name, data) {
  exec("sh", ["-c", 'mkdir -p "$0" && printf "%s\\n" "$1" > "$0/$2.tmp" && mv "$0/$2.tmp" "$0/$2"', cache(), JSON.stringify(data), name]).catch(() => null);
}
function saveState() {
  const week = Date.now() - 7 * 86400000, st = S.st;
  for (const m of [st.hidden, st.applied, st.seen]) for (const k of Object.keys(m)) if (m[k] < week) delete m[k];
  for (const k of Object.keys(st.snoozed)) if (st.snoozed[k] < Date.now() - 86400000) delete st.snoozed[k];
  st.log = st.log.slice(0, 60);
  writeJson("state.json", st);
}
function saveDrafts() {
  const keys = Object.keys(S.drafts).filter((k) => !S.drafts[k].busy).sort((a, b) => (S.drafts[b].at ?? 0) - (S.drafts[a].at ?? 0));
  writeJson("drafts.json", Object.fromEntries(keys.slice(0, 120).map((k) => [k, S.drafts[k]])));
}

// open | hidden | snoozed | applied (applied stays away until its source says something newer).
export function markOf(it) {
  const st = S.st;
  if (st.hidden[it.sig]) return "hidden";
  if ((st.snoozed[it.sig] ?? 0) > Date.now()) return "snoozed";
  const ap = st.applied[it.sig];
  if (ap && !(it.stamp > ap)) return "applied";
  return "open";
}
export function markSeen(it) {
  if (!it || S.st.seen[it.sig]) return;
  S.st.seen[it.sig] = Date.now();
  saveState();
}
function logIt(it, how, txt) {
  S.st.log = [{ sig: it.sig, key: it.key, title: it.title, where: it.where, icon: it.icon, tone: it.tone, how, txt, at: Date.now() },
    ...S.st.log.filter((l) => l.sig !== it.sig)];
}
export function hide(it) { S.st.hidden[it.sig] = Date.now(); logIt(it, "hide", "скрыто, Herdr ничего не делал"); saveState(); bump(); }
export function snooze(it, ms = 3600000) {
  S.st.snoozed[it.sig] = Date.now() + ms;
  logIt(it, "snooze", `отложено до ${hhmm(Date.now() + ms)}`);
  saveState(); bump();
}
function applied(it, txt) { S.st.applied[it.sig] = Date.now(); logIt(it, "apply", txt); saveState(); bump(); }
export function restore(sig) {
  delete S.st.hidden[sig]; delete S.st.snoozed[sig]; delete S.st.applied[sig];
  S.st.log = S.st.log.filter((l) => l.sig !== sig);
  saveState(); bump();
}

// ---------------------------------------------------------------- gathering

// Each machine's world-line files and its rules dump, in one small process; here also the sidebar's folders and the
// machine labels (for names).
const READ = 'cd || exit 0; for f in .herdr/state/world-line.d/*.json; do [ -f "$f" ] && { printf "\\n@@file %s\\n" "${f##*/}"; cat "$f"; }; done; printf "\\n@@rules\\n"; f="${1:-$HOME/.local/bin/herdr-rules}"; [ -f "$f" ] && python3 -I "$f" dump 2>/dev/null; [ "$2" = 1 ] || exit 0; printf "\\n@@folders\\n"; cat .config/herdr-space-folders.json 2>/dev/null; printf "\\n@@labels\\n"; cat .config/herdr-machine-labels.json 2>/dev/null; exit 0';
async function readMachine(m) {
  const here = !m;
  const r = await exec("sh", ["-c", READ, "sh", here ? `${appHome()}/bin/herdr-rules` : "", here ? "1" : "0"], { on: m, timeout: 20000 }).catch(() => null);
  if (!r || r.code !== 0) return false;
  const parts = `\n${r.stdout}`.split(/\n@@(file [^\n]+|rules|folders|labels)\n/);
  const files = {};
  let rules = null, rulesRaw = "";
  for (let i = 1; i < parts.length; i += 2) {
    const tag = parts[i], body = parts[i + 1] ?? "";
    let d = null;
    try { d = JSON.parse(body.trim() || "null"); } catch {}
    if (tag.startsWith("file ")) {
      const name = tag.slice(5).replace(/\.json$/, "");
      if (d) files[name] = { updated: toMs(d.updated), items: Array.isArray(d.items) ? d.items : [] };
    } else if (tag === "rules") { rules = d?.worlds ? d : null; rulesRaw = body.trim(); }
    else if (tag === "folders" && d) S.folders = d.list ?? [];
    else if (tag === "labels" && d) S.labels = d;
  }
  S.lines.set(mkey(m), { at: Date.now(), files });
  // No output: herdr-rules is not installed there (a bare server), which is not a failure.
  S.rules.set(mkey(m), rules ? { at: Date.now(), worlds: rules.worlds } : rulesRaw ? { at: Date.now(), error: true } : { at: Date.now(), absent: true });
  return true;
}
export async function gatherLines(only) {
  if (S.busy.lines) return;
  S.busy.lines = true;
  try {
    const r = await hc(["machine", "ls", "--json"]).catch(() => null);
    try { if (r?.code === 0) S.machines = (JSON.parse(r.stdout).machines ?? []).filter((x) => !x.temporary && x.state === "connected").map((x) => x.name); } catch {}
    const names = only !== undefined ? [only] : [null, ...S.machines];
    await Promise.all(names.map((m) => readMachine(m)));
    for (const k of [...S.lines.keys()]) if (k && !S.machines.includes(k)) { S.lines.delete(k); S.rules.delete(k); }
    S.linesAt = Date.now();
    bump();
  } finally { S.busy.lines = false; }
}

// The open tasks whose move is the owner's, and their next step (the task panel's conveyor).
export async function gatherTasks() {
  if (S.busy.tasks) return;
  S.busy.tasks = true;
  try {
    const r = await HT(["ls"], 30000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
    if (r.code === 0) {
      try { S.tasks = JSON.parse(r.stdout); S.tasksError = null; } catch { S.tasksError = "не разобрал ответ herdr-task ls"; }
    } else S.tasksError = lastLine(r).replace(/^herdr-task: /, "");
    S.tasksAt = Date.now();
    bump();
    for (const t of mine()) {
      const f = S.flows.get(t.key);
      if (f && Date.now() - f.at < 110000 && f.since === t.ball?.since) continue;
      const fr = await HT(["flow", t.key], 45000).catch(() => null);
      try { if (fr?.code === 0) S.flows.set(t.key, { at: Date.now(), since: t.ball?.since, flow: JSON.parse(fr.stdout) }); } catch {}
      bump();
    }
  } finally { S.busy.tasks = false; }
}
const mine = () => (Array.isArray(S.tasks) ? S.tasks : []).filter((t) => !t.done && t.ball?.who === "ты" && !t.snooze?.until_event);

// Agents waiting or done: their screens, read again when their state moves (and every half minute while blocked).
export async function gatherAgents() {
  if (S.busy.agents) return;
  S.busy.agents = true;
  try {
    for (const a of agents()) {
      if (a.status !== "blocked" && a.status !== "done") continue;
      const was = S.screens.get(a.address);
      if (was && was.since === a.since && (a.status !== "blocked" || Date.now() - was.at < 30000)) continue;
      const r = await hc(["read", a.address]).catch(() => null);
      if (r?.code !== 0) continue;
      S.screens.set(a.address, { since: a.since, at: Date.now(), text: r.stdout });
      const sc = parseScreen(r.stdout);
      const k = draftKey(a.address, sc);
      if (!(a.status === "blocked" && sc.menu) && sc.block && !S.drafts[k] && !S.draftQueue.some((q) => q.k === k)) S.draftQueue.push({ k, text: sc.context.join("\n") });
      bump();
    }
    const live = new Set(agents().map((a) => a.address));
    for (const k of [...S.screens.keys()]) if (!live.has(k)) S.screens.delete(k);
    S.last.agents = Date.now();
  } finally { S.busy.agents = false; }
  drain();
}

// ---------------------------------------------------------------- the agent's question and a drafted reply

// The screen without the input box, status lines, spinners and recaps: the last message block, a few lines of
// context, and whether it is a menu (a permission question: the owner picks there, nothing is drafted).
export function parseScreen(text) {
  let L = String(text ?? "").replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  const seps = [];
  L.forEach((l, i) => { if (/^[─━]{20,}$/.test(l.trim())) seps.push(i); });
  if (seps.length >= 2 && seps[seps.length - 2] >= L.length - 16) L = L.slice(0, seps[seps.length - 2]);
  else if (seps.length && seps[seps.length - 1] >= L.length - 10) L = L.slice(0, seps[seps.length - 1]);
  for (let i = L.length - 1; i >= Math.max(0, L.length - 8); i--) if (/^\s*›(\s|$)/.test(L[i])) { L = L.slice(0, i); break; }
  const out = [];
  for (let i = 0; i < L.length; i++) {
    const l = L[i];
    if (/^\s*※/.test(l)) { while (i + 1 < L.length && /^\s{2,}\S/.test(L[i + 1])) i++; continue; }
    if (/^\s*[✻✳✽✶✢·*]\s+\S+(ing|ed)\b.*(…|for \d|·)/.test(l) || /^\s*[✻✳✽✶✢]\s/.test(l)) continue;
    if (/Background command .* is still running/.test(l)) continue;
    out.push(l);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  const nonEmpty = out.filter((l) => l.trim());
  let start = -1;
  for (let i = out.length - 1; i >= 0; i--) if (/^\s*(⏺|•|●)\s/.test(out[i])) { start = i; break; }
  const block = start < 0 ? "" : out.slice(start).map((l) => l.trim()).join(" ").replace(/^(⏺|•|●)\s*/, "").replace(/\s+/g, " ").trim();
  const tail = nonEmpty.slice(-12);
  const menu = tail.filter((l) => /^\s*(❯\s*)?\d\.\s+\S/.test(l)).length >= 2;
  return { block, context: nonEmpty.slice(-40), tail: nonEmpty.slice(-8), menu };
}
const draftKey = (address, sc) => `${address}|${hash(sc.block || sc.tail.join("\n"))}`;
function guessQuestion(block) {
  const parts = String(block ?? "").split(/(?<=[.?!])\s+/).filter(Boolean);
  return clip(parts.filter((p) => p.includes("?")).pop() ?? parts.pop() ?? "", 110);
}

const PROMPT = `Ниже последние строки терминала, где работает агент (Claude Code или Codex). Его владелец на него не смотрел.
Ответь строго одним JSON-объектом без пояснений и без markdown: {"question": "...", "reply": "..."}
question: что агент спрашивает или ждёт от владельца, одной короткой фразой по-русски (до 70 знаков). Если он ничего не спрашивает и просто закончил, одной фразой, что он сделал.
reply: короткий ответ агенту от лица владельца, который скорее всего подойдёт (до 15 слов, по-русски, просто, со строчной буквы, без вежливостей). Если ответ угадать нельзя или агент ничего не спрашивает, пустая строка.
Терминал:
<<<
`;
// One draft at a time, in the background; a failure leaves the item with «Открыть агента» only.
async function drain() {
  if (S.drafting || S.noModel || checking()) return;
  const job = S.draftQueue.shift();
  if (!job) return;
  S.drafting = true;
  S.drafts[job.k] = { busy: true, at: Date.now() };
  bump();
  try {
    const r = await exec("sh", ["-c", `${PATHS}; command -v claude >/dev/null || exit 127; printf "%s" "$1" | claude -p --model haiku --no-session-persistence --tools "" 2>/dev/null`, "sh", `${PROMPT}${job.text}\n>>>`],
      { cwd: home(), timeout: 120000 }).catch(() => null);
    if (r?.code === 127) { S.noModel = true; delete S.drafts[job.k]; }
    else {
      const out = r?.stdout ?? "", i = out.indexOf("{"), j = out.lastIndexOf("}");
      let d = null;
      try { d = i >= 0 && j > i ? JSON.parse(out.slice(i, j + 1)) : null; } catch {}
      S.drafts[job.k] = d ? { question: clip(d.question, 120), reply: clip(d.reply, 200), at: Date.now() } : { question: "", reply: "", at: Date.now(), failed: true };
      saveDrafts();
    }
  } finally {
    S.drafting = false;
    bump();
  }
  drain();
}

// ---------------------------------------------------------------- items

// An item: { key, sig, kind, grp, icon, tone, title, where, src, at, stamp, world, machine, feed, prop, propFull,
//   pri, secs: [{ id, label, ghost }], what, from, cmd, detail, ... }. Built from what was gathered, every render.
export const FEEDS = {
  agents: ["Агенты", "вопросы из терминалов"],
  tasks: ["Путь задач", "чей ход в задачах"],
  rules: ["Разбор правил", "каждую ночь"],
  access: ["Проверка входов", "раз в час"],
  tasks_line: ["Хвосты дня", "вечером"],
  server: ["Серверы", "проверка серверов"],
  env: ["Окружения", "main и стенды"],
  away: ["Пока тебя не было", "что сменилось"],
  variants: ["Раунды вариантов", "варианты дизайна"],
};
const FROM = {
  access: "проверка входов (herdr-access), раз в час",
  tasks: "хвосты дня (herdr-task tails)",
  server: "проверка серверов (herdr-servers)",
  env: "окружения (herdr-envs)",
  away: "пульс терминалов (herdr-pulse)",
  variants: "раунды вариантов (herdr-variants)",
};
const lineFeed = (file) => (file === "tasks" ? "tasks_line" : file);
export const feedName = (f) => FEEDS[f]?.[0] ?? f;

function agentItems() {
  const out = [], sp = spaces();
  for (const a of agents()) {
    if (a.status !== "blocked" && a.status !== "done") continue;
    const scr = S.screens.get(a.address);
    const sc = scr ? parseScreen(scr.text) : { block: "", context: [], tail: [], menu: false };
    const k = draftKey(a.address, sc), d = S.drafts[k];
    const s = sp.find((x) => x.id === a.space);
    const world = spaceWorld(s), name = a.program?.name ?? a.app ?? "Агент";
    const blocked = a.status === "blocked";
    sc.menu = blocked && sc.menu;
    const question = d?.question || guessQuestion(sc.block) || clip(a.title, 110) || (blocked ? "ждёт ответа" : "закончил");
    const reply = !sc.menu && d?.reply ? d.reply : "";
    const at = a.since ?? scr?.at ?? Date.now();
    const it = {
      key: `agent:${k}`, kind: "agent", grp: "Нужен ответ", icon: "agent", program: a.program, address: a.address, space: a.space,
      title: question, where: [world, a.space_name].filter(Boolean).join(" · "), src: blocked ? "ждёт ответа" : "закончил",
      world, code: spaceCode(s), spaceObj: s ?? null, machine: s?.machine ?? null, feed: "agents", at, stamp: at, reply, menu: sc.menu, tail: sc.tail,
      drafting: Boolean(d?.busy) || (!d && !sc.menu && Boolean(sc.block) && !S.noModel),
      what: `${name} в «${a.space_name}» ${blocked ? `${sc.menu ? "ждёт выбора в меню" : "ждёт ответа"} ${dur(at) === "сейчас" ? "с этой минуты" : dur(at)}` : `закончил ${dur(at) === "сейчас" ? "только что" : `${dur(at)} назад`}, пока ты смотрел в другое место`}.`,
      from: `${blocked ? "последнее сообщение агента; Herdr видит, что он ждёт ответа" : "последнее сообщение агента; он закончил, а ты на него не смотрел"}${reply ? ". Ответ набросала быстрая модель, отправишь его ты" : ""}.`,
    };
    if (reply) Object.assign(it, { prop: `Ответить: «${reply}»`, propFull: `Ответить агенту: «${reply}»`, pri: "Ответить",
      secs: [{ id: "open", label: "Открыть агента" }, { id: "edit", label: "Изменить", icon: "pen" }, { id: "later", label: "Позже", ghost: true }] });
    else Object.assign(it, { prop: it.drafting ? "Готовлю ответ…" : sc.menu ? "Открыть агента и выбрать" : "Открыть агента",
      propFull: sc.menu ? "Открыть агента: он ждёт выбора в меню, ответ там" : it.drafting ? "Открыть агента (ответ ещё готовится)" : "Открыть агента и посмотреть самому",
      pri: "Открыть агента", secs: [{ id: "later", label: "Позже", ghost: true }] });
    out.push(it);
  }
  return out;
}

function lineItems() {
  const out = [];
  const rulesOk = (m) => Boolean(S.rules.get(m)?.worlds);
  const arrivedWorlds = new Set();
  for (const [m, x] of S.lines) {
    for (const [file, f] of Object.entries(x.files)) {
      for (const it of f.items) {
        if (!it?.text) continue;
        if (it.kind === "rules" && rulesOk(m)) continue;          // listed one by one from the rules queue
        if (it.until && toMs(it.until) < Date.now()) continue;
        if (String(it.id ?? "").endsWith(":arrived")) arrivedWorlds.add(it.world);
        const on = m || null, machine = it.machine ? it.machine : on;
        const cmd = Array.isArray(it.action?.cmd) && it.action.cmd.length ? it.action.cmd : null;
        const parts = String(it.text).split(" · "), verb = cmd && parts.length > 1 && parts[parts.length - 1].length <= 24 ? parts.pop() : null;
        const title = parts.join(" · ");
        const access = it.kind === "access" || file === "access";
        const grp = access ? (cmd ? "Входы и доступ" : "Прочее") : it.kind === "day-end" || file === "tasks" ? (cmd ? "Задачи" : "Прочее") : "Прочее";
        const world = worldTitle(it.world || machine), feed = lineFeed(file);
        const at = toMs(it.at) || f.updated;
        // Icons as Spaces draws the same line: a login lock-keyhole, a database that refuses plug-zap, a note triangle-alert.
        const login = /\b(login|auth)\b|вход/i.test(`${it.fix ?? ""} ${it.text ?? ""}`);
        const db = /\bdb\b|база|sql|postgres|mongo|redis/i.test(`${it.text ?? ""} ${it.fix ?? ""}`);
        const item = {
          key: `line:${m}:${it.id ?? it.text}`, kind: "line", grp, feed, world, code: it.world || machine || null, machine, on, cmd, local: Boolean(it.action?.local), raw: it,
          icon: access ? (login ? "lock-keyhole" : db ? "plug-zap" : "circle-alert") : it.kind === "server" ? "activity" : cmd ? "circle-alert" : "triangle-alert",
          tail: !cmd && (it.kind === "day-end" || file === "tasks"),
          tone: it.level === "attention" ? (it.kind === "access" && /не пускает|failed/i.test(it.text) ? "rd" : "am") : null,
          title, where: [world, machineName(machine)].filter(Boolean).join(" · "), src: feedName(feed).toLowerCase(), at, stamp: f.updated,
          detail: it.detail && !String(it.detail).trim().startsWith("{") ? String(it.detail).trim().split("\n").slice(0, 6).join("\n") : "",
          from: `${FROM[file] ?? `${file}.json`}, последняя ${hhmm(f.updated)}${on ? `, на ${machineName(on)}` : ""}.`,
        };
        if (access && it.fix && cmd) Object.assign(item, {
          fix: it.fix, pri: /login|auth/i.test(it.fix) ? "Войти" : "Открыть терминал",
          prop: `Терминал с ${it.fix}, останется Enter`, propFull: "Открыть терминал с набранной командой, тебе останется нажать Enter",
          what: `Проверка входов ${machine ? `на ${machineName(machine)}` : "на этом Mac"}: ${title}.`, secs: [{ id: "later", label: "Позже" }],
        });
        else if (cmd) Object.assign(item, {
          pri: verb ?? "Сделать", prop: verb ? `${verb}: ${clip(title, 60)}` : `Запустить ${cmd.map((c) => c.split("/").pop()).slice(0, 4).join(" ")}`,
          propFull: verb ? `${verb}, одной командой` : "Запустить команду, которую предлагает проверка",
          what: `${feedName(feed)} в ${world || machineName(machine)}: ${title}.`, secs: [{ id: "later", label: "Позже" }],
        });
        else {
          const tail = it.kind === "day-end" || file === "tasks";
          Object.assign(item, {
            pri: "Скрыть", prop: tail ? "Напоминание на вечер: скрыть" : "Ничего не делать: Herdr проверит снова сам",
            propFull: tail ? "Это только напоминание: разберёшь, когда дойдут руки, а строку можно скрыть" : "Ничего не делать: Herdr сам проверит это снова",
            what: `${cap(title)}.`, secs: [],
          });
        }
        out.push(item);
      }
    }
  }
  return { out, arrivedWorlds };
}

function taskItems(arrivedWorlds) {
  const out = [], live = new Set(agents().map((a) => a.address));
  for (const t of mine()) {
    if (/^доехал/.test(t.ball.text ?? "") && arrivedWorlds.has(t.ns)) continue;   // the day-end line closes them in one go
    const flow = S.flows.get(t.key)?.flow ?? null, next = flow?.next ?? null;
    const name = t.keyless ? clip(t.title, 40) : t.key;
    const step = (next?.label ?? "").replace(/^Дальше: /, "");
    const send = next?.action === "prompt" && next.prompt && flow.executor && live.has(flow.executor);
    const verb = cap(String(t.ball.text ?? step).split(" · ").pop());
    const world = worldTitle(t.ns);
    out.push({
      key: `task:${t.key}`, kind: "task", grp: "Задачи", icon: "mr", tone: flow?.stops?.some((x) => x.status === "failed") ? "rd" : "am",
      title: `${name}: ${t.ball.text}`, where: [world, clip(t.title, 60)].filter(Boolean).join(" · "), src: "путь задачи", world,
      code: t.on || t.ns || null, machine: t.on ?? null, feed: "tasks", at: t.ball.since ?? t.created, stamp: t.ball.since ?? 0, task: t, flow, send,
      prop: send ? `${verb}: отдать исполнителю` : step ? `Открыть задачу: ${step}` : "Открыть задачу и сделать ход",
      propFull: send ? `${cap(step || t.ball.text)}: отдать шаг исполнителю` : `Открыть задачу: ${step || t.ball.text} в панели задачи`,
      pri: send ? verb : "Открыть задачу", prompt: send ? next.prompt : null,
      secs: send ? [{ id: "open", label: "Открыть задачу" }, { id: "later", label: "Позже", ghost: true }] : [{ id: "later", label: "Позже", ghost: true }],
      what: `${t.title}. Ход за тобой с ${hhmm(t.ball.since)}: ${t.ball.text}.`,
      from: `путь задачи (herdr-task flow)${flow ? `, проверено ${hhmm(S.flows.get(t.key).at)}` : ""}.`,
    });
  }
  return out;
}

const NEEDS_TEXT = new Set(["переписать", "поправить"]);
function ruleItems() {
  const out = [];
  for (const [m, x] of S.rules) {
    for (const w of x.worlds ?? []) {
      const wname = w.world === "common" ? `Общие · ${machineName(m || null)}` : w.title ?? w.world;
      for (const it of w.queue ?? []) {
        const answers = it.answers ?? ["да", "нет"];
        let before = null;
        if (it.rule) for (const sec of w.sections ?? []) for (const r of sec.rules ?? []) if (r.id === it.rule) before = r.text;
        const head = String(it.text ?? "").split(":")[0];
        const title = it.kind === "new" ? `Новое правило: ${clip(it.proposed || it.text, 80)}`
          : it.kind === "conflict" && head.length < 50 ? head : `${it.rule ? `${it.rule} ` : ""}${it.word ?? it.kind}: ${clip(it.text, 70)}`;
        const base = { key: `rule:${m}:${w.world}:${it.id}:${hash(it.key ?? it.text ?? "")}`, kind: "rule", grp: "Правила", icon: "list-checks",
          tone: it.kind === "conflict" ? "am" : null, title, where: ["Rules", wname, it.section].filter(Boolean).join(" · "), src: "разбор правил",
          world: worldTitle(w.line_world) || wname, code: w.line_world || m || null, machine: m || null, feed: "rules", at: toMs(it.created), stamp: toMs(it.created),
          rule: it, wid: w.world, wname, before, after: it.proposed || null, quotes: it.quotes ?? [],
          from: `${it.source === "nightly" || !it.source ? "ночной разбор правил" : it.source} (herdr-rules), ${hhmm(toMs(it.created))} · ${w.file ?? ""}`.trim() };
        let pri, secs;
        if (it.kind === "new") {
          pri = { label: "Принять", choice: "да" };
          secs = [{ id: "edit", label: "Изменить", icon: "pen", choice: "да" }, { id: "answer", label: "Не добавлять", choice: "нет", ghost: true }];
          Object.assign(base, { prop: `Добавить в раздел «${it.section ?? "Правила"}»`, propFull: `Добавить правило в раздел «${it.section ?? "Правила"}»`,
            what: "Ночной разбор предлагает правило, выросшее из твоих поправок." });
        } else if (it.kind === "conflict") {
          const rw = answers.find((a) => NEEDS_TEXT.has(a));
          if (it.proposed && rw) { pri = { label: cap(rw), choice: rw, text: it.proposed }; secs = [{ id: "edit", label: "Изменить", icon: "pen", choice: rw }]; }
          else { pri = { label: cap(answers.find((a) => !NEEDS_TEXT.has(a)) ?? "да"), choice: answers.find((a) => !NEEDS_TEXT.has(a)) ?? "да" }; secs = rw ? [{ id: "edit", label: cap(rw), icon: "pen", choice: rw }] : []; }
          for (const a of answers) if (a !== pri.choice && !NEEDS_TEXT.has(a)) secs.push({ id: "answer", label: cap(a), choice: a, ghost: true });
          Object.assign(base, { prop: it.proposed ? `Переписать ${it.rule}` : `${pri.label} ${it.rule ?? ""}`.trim(),
            propFull: it.proposed ? `Переписать ${it.rule}` : `${pri.label} ${it.rule ?? "правило"} как есть${rw ? " или переписать" : ""}`, what: it.text });
        } else {
          const first = answers[0];
          pri = NEEDS_TEXT.has(first) ? null : { label: cap(first), choice: first, text: it.proposed && it.kind === "missed" ? it.proposed : undefined };
          secs = answers.slice(pri ? 1 : 0).map((a) => (NEEDS_TEXT.has(a) ? { id: "edit", label: cap(a), icon: "pen", choice: a } : { id: "answer", label: cap(a), choice: a, ghost: a === "нет" }));
          if (!pri) { pri = { label: cap(first), choice: first, edit: true }; secs = secs.filter((s) => s.choice !== first); }
          Object.assign(base, { prop: `${pri.label}: ${it.rule ?? ""}`.trim(), propFull: `${pri.label}${it.rule ? ` ${it.rule}` : ""}`, what: it.text });
        }
        base.pri = pri.label; base.priAnswer = pri; base.secs = [...secs, { id: "later", label: "Позже", ghost: true }];
        out.push(base);
      }
    }
  }
  return out;
}

// Screen sharing (⌘⌥0) and modes: shared "worlds.hidden" lists hidden codes (world codes, machine names, task
// namespaces). An item of a hidden world, machine or namespace, or an agent in a hidden space, is left out, so the count,
// the rail badge and the Dock badge skip it too.
function hiddenItem(it, h) {
  if (!h.size) return false;
  if (it.kind === "agent" && spaceHidden(it.spaceObj)) return true;
  return [it.code, it.machine, it.on, it.raw?.world, it.raw?.machine, it.task?.ns, it.task?.on].some((x) => x && h.has(x));
}

// Every item, hidden ones too (the modes column counts what waits in the other modes).
export function buildAll() {
  const { out: lines, arrivedWorlds } = lineItems();
  const all = [...agentItems(), ...taskItems(arrivedWorlds), ...lines, ...ruleItems()];
  for (const it of all) it.sig = `${it.key}|${it.title}`;
  const g = (it) => GROUPS.indexOf(it.grp);
  return all.sort((a, b) => g(a) - g(b) || (b.tone === "rd") - (a.tone === "rd") || (b.at ?? 0) - (a.at ?? 0));
}
export const shownItems = (all) => { const h = hiddenWorlds(); return all.filter((it) => !hiddenItem(it, h)); };
export const buildItems = () => shownItems(buildAll());

// Inbox count for the rail and the Dock badge (this mod owns the badge).
export function publishCount(n) {
  if (!S.linesAt || !S.tasksAt) return;   // not before every source has answered once
  if (shared("inbox.count") !== n) setShared("inbox.count", n);
  if (S.badge !== n) { S.badge = n; setBadge(n ? String(n) : null); }
}
// Open items per mode code, hidden ones too: shared inbox.byWorld = { code: n }, each item under its one most specific
// code (its world, else its machine, else its task namespace). The modes column sums it over each mode's keys.
export function publishByWorld(open) {
  if (!S.linesAt || !S.tasksAt) return;
  const by = {};
  for (const it of open) if (it.code) by[it.code] = (by[it.code] ?? 0) + 1;
  const sig = JSON.stringify(Object.entries(by).sort(([a], [b]) => a.localeCompare(b)));
  if (S.byWorldSig === sig) return;
  S.byWorldSig = sig;
  setShared("inbox.byWorld", by);
}

// ---------------------------------------------------------------- acting

const centerMain = () => run("layout.select", { stack: "center", child: "center-main" });
const say = (title, body, level = "success") => notify({ title, body, level, timeout: level === "success" ? 6000 : 12000 });

export function openAgent(it) {
  run("agent.focus", { terminal: it.address });
  centerMain();
}
async function openTask(it) {
  const t = it.task;
  if (t.space && spaces().some((s) => s.id === t.space)) { run("space.select", { id: t.space }); centerMain(); return true; }
  const r = await HT(["open", t.key], 60000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
  if (r.code !== 0) { say(`Не открыл задачу ${t.key}`, lastLine(r).replace(/^herdr-task: /, ""), "warning"); return false; }
  centerMain();
  return true;
}

// The primary action (Enter). `text`: an edited reply or rule text; `choice`: a rules answer other than the primary.
export async function apply(it, { text, choice, secondary } = {}) {
  try {
    if (it.kind === "agent") {
      const msg = (text ?? it.reply ?? "").trim();
      if (secondary === "open" || !msg) {
        openAgent(it);
        applied(it, "открыт агент");
        say(`Открыл агента: ${clip(it.where, 60)}`, it.menu ? "Он ждёт выбора в меню" : "Ответ за тобой");
        return;
      }
      const r = await hc(["send", it.address, msg]);
      if (r.code !== 0) throw new Error(lastLine(r));
      applied(it, `ответил «${clip(msg, 60)}»`);
      say(`Ответил ${clip(it.where.split(" · ").pop(), 40)}: «${clip(msg, 60)}»`, "Агент снова работает");
      return;
    }
    if (it.kind === "line") {
      if (!it.cmd) { hide(it); say(`Скрыл: ${clip(it.title, 60)}`, "Herdr проверит это сам; если не пройдёт, строка вернётся"); return; }
      const where = it.local ? null : it.on;
      const r = await exec("sh", ["-c", `${PATHS}; exec "$@"`, "sh", ...it.cmd], { on: where, timeout: 60000 });
      if (r.code !== 0) throw new Error(lastLine(r));
      applied(it, it.fix ? `открыт терминал: ${it.fix}` : `${it.pri.toLowerCase()}: сделано`);
      if (it.fix) { centerMain(); say(`Открыл терминал: команда ${it.fix} набрана`, "Осталось нажать Enter"); }
      else say(`${it.pri}: ${clip(it.title, 70)}`, (r.stdout || "").trim().split("\n").pop() || "Готово");
      return;
    }
    if (it.kind === "task") {
      if (secondary === "open" || !it.send) {
        if (await openTask(it)) { applied(it, "открыта задача"); say(`Открыл задачу ${it.task.key}`, `Шаг «${it.flow?.next?.label?.replace(/^Дальше: /, "") ?? it.task.ball.text}» в панели задачи`); }
        return;
      }
      const r = await hc(["send", it.flow.executor, it.prompt]);
      if (r.code !== 0) throw new Error(lastLine(r));
      applied(it, `отдано исполнителю: ${it.task.ball.text}`);
      say(`${it.task.key}: отдал исполнителю «${it.task.ball.text}»`, "Ход за агентом, строка ушла из Inbox");
      return;
    }
    if (it.kind === "rule") {
      const p = choice ? { choice } : it.priAnswer;
      const body = text ?? p.text;
      const r = await rulesTool(it.machine, ["answer", it.wid, it.rule.id, p.choice, ...(body ? ["--text", body] : []), "--json"]);
      if (r.code !== 0) throw new Error(lastLine(r).replace(/^herdr-rules: /, ""));
      let msg = "готово";
      try { msg = JSON.parse(r.stdout.trim().split("\n").pop() || "{}").detail?.msg ?? msg; } catch {}
      applied(it, `правила: ${msg}`);
      say(`Правила ${it.wname}: ${msg}`, p.choice === "нет" ? "Ночной разбор запомнит отказ" : "Агенты увидят это в следующей сессии");
      gatherLines(it.machine);
    }
  } catch (e) {
    say(`Не получилось: ${clip(it.title, 60)}`, String(e?.message ?? e), "warning");
  }
}
