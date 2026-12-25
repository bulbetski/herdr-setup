// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.
//
// Folders (Herdr's own spaces mod, cloned): spaces dragged onto a folder's
// header go in it, dropped on a space they join its folder, dropped below the
// list they leave. A folder folds; right-click colors, edits or deletes it.
// A folder can start its new spaces in a folder, and collect the spaces
// working in folders matching its rules. A folder on this computer collects
// another machine too, with its header and spaces, when a rule matches the
// machine's name or the folder one of its spaces works in.
// Folders nest (added locally): a folder dragged onto the middle of another's
// header goes in it, onto its top or bottom edge next to it; "New subfolder…"
// in a folder's menu makes one in it. An agent dragged from agents-plus onto a
// folder's header puts its space there.
// Icons (added locally, picked by the owner): sections, folders and spaces have only their chevron; a
// space opens on its terminals: agents with their icon and conversation, plain terminals with theirs; a fork for a worktree; agents as rows under their space (a star for Claude, the
// program's own icon for the others, a robot for one without), their state as a spinner, a pause or a
// word (done, waiting, error); sub-agents under their agent on a tree line. Lucide icons in icons/ (ISC).
// Explorer with headings (added locally): this computer's top folders are small grey headings,
// everything under them a quiet tree (chevrons, small outline icons, live spaces bright with
// their agents' icons). A machine is a node like a folder, marked "ssh": its Terminal row first
// (its plain shell space), then its spaces and folders; its + starts spaces on it. A machine
// no folder takes in sits at the top; one a folder's rules name sits in that folder.

// Projects and attention (added locally, 2026-12-20): a world (a top folder here, or a machine) holds
// project folders whose rules take spaces in by where they work; a task's space (herdr-task) goes to
// the project of its first repo. Above the tree: a search line (⌘K) that filters it. Task and worktree
// spaces have a second line: ahead/behind main, MR, whose move. A folded project or world says «идёт N · ждёт N». The + of a world or project: a chat (an
// agent), a task (herdr-task start with the project's repos) or a terminal, in the project's folder.

// Variant A (added locally, 2026-12-21): the panel looks like Zed's project panel. On top the search line
// «Search… ⌘K», then «Spaces» and its buttons. Worlds and machines are group headings with a line between
// groups; projects (folder icons), spaces (a branch fork, a merge request for a task, a terminal) and their
// agents are rows of 23 px with chevrons on the left and guide lines down each open level. What a world's
// producers report (~/.herdr/state/world-line.d) shows as tinted rows under its heading: an icon, what is
// wrong, and a verb button that runs the item's action («Войти», «Разобрать», «Открыть»). «Ждут тебя» and
// the Dock badge moved to the inbox mod. A task's row opens a card on hover (its stops, ↑↓ main, MR, whose
// move, and the task panel's own «Дальше» as one button). A task key typed in the search line shows where
// that task is per service (herdr-envs). Opening a space or a terminal also shows the centre's main tab.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, Popup } from "gpui-base";
import { spaces, machines, panes, agents, terminals, run, openOverlay, closeOverlay, props, exec, hc, theme, shared, setShared, watchFolder, window, layout, pickFolder, home, nextCommand, notify, settings, knownAgents, readTextFile, appHome } from "herdr";

// A connection error for the details window (conn-details), as a toast that opens it and stays.
function reportError(machine, target, title, body) {
  setShared("conn.lastError", { machine, target, at: Date.now(), title, body });
  notify({ title, body: `${String(body).split("\n")[0]}\nClick for details.`, level: "warning", timeout: 600000, action: { name: "mod.open", args: { name: "conn-details" } } });
}

// A machine's folders live in a file in its home, so every screen showing its
// spaces shows the same folders: { list: [{ id, name, folded, parent }], of: { spaceId:
// folderId }, at }, with space ids as that machine knows them. A folder's
// `parent` is the folder it's in (none: at the top); among the folders of one
// parent, `list` order is theirs. While this runs,
// shared state holds them per machine ("" is this computer), so the sidebar, a
// folder's menu and its edit dialog see a change at once.
const FILE = "~/.config/herdr-space-folders.json";
const key = (machine) => machine ?? "";
// Screen sharing (⌘⌥0, rail.hide, 2026-12-21): shared "worlds.hidden" lists hidden worlds' codes, a machine's code being
// its name ("wb"). A hidden machine's spaces, node and problems, and any item of a hidden world, are left out.
const hiddenSet = () => new Set(shared("worlds.hidden") ?? []);
const hiddenOn = (machine) => Boolean(machine) && hiddenSet().has(machine);
const hiddenItem = (it) => hiddenOn(it.on) || hiddenOn(it.machine) || hiddenSet().has(it.world);
// Modes (2026-12-24): "worlds.hidden" also holds the worlds of the modes not shown. A folder here belongs to its top
// folder's `world` (sub-folders inherit it); hidden with it go its sub-folders, spaces, machines and problems.
function worldOf(list, id) {
  let top = byId(list, id);
  for (let x = top; x; x = byId(list, parentOf(list, x))) top = x;
  return top?.world ?? null;
}
const folderHidden = (id) => { const w = id ? worldOf(folders(null).list, id) : null; return Boolean(w) && hiddenSet().has(w); };
// A space hidden by the mode or ⌘⌥0: its machine, or the world of the group it shows under (see publish).
function spaceHidden(s, p = shared("space-folders.placed")) {
  const h = hiddenSet();
  if (!h.size || !s) return false;
  if (s.machine && h.has(s.machine)) return true;
  const g = p?.groups?.find((x) => x.id === p.of?.[s.id]);
  return Boolean(g?.world && h.has(g.world));
}
const all = () => shared("space-folders") ?? {};
const folders = (machine) => all()[key(machine)] ?? { list: [], of: {} };
const localId = (s) => (s.machine ? s.id.slice(s.machine.length + 1) : s.id);
const URGENT = ["blocked", "done", "working"];
// Left padding of a row: 8 at the top, a step of 18 per level: under a folder,
// a subfolder, a machine a folder takes in (its header a level in, what's under it two).
const STEP = 14;
const indent = (level) => 6 + level * STEP;

const byId = (list, id) => (id ? list.find((x) => x.id === id) : undefined);
// The folder a folder is in, or null: at the top when that one is gone or the
// chain loops back on itself (a file written elsewhere).
function parentOf(list, x) {
  const first = byId(list, x.parent);
  const seen = new Set([x.id]);
  for (let p = first; p; p = byId(list, p.parent)) {
    if (seen.has(p.id)) return null;
    seen.add(p.id);
  }
  return first ? first.id : null;
}
const kidsOf = (list, id) => list.filter((x) => parentOf(list, x) === id);
// Every folder inside this one, at any depth.
function below(list, id) {
  const out = [];
  const walk = (pid) => { for (const x of kidsOf(list, pid)) if (!out.includes(x.id)) { out.push(x.id); walk(x.id); } };
  walk(id);
  return out;
}
function depthOf(list, id) {
  let d = 0;
  for (let x = byId(list, id); x && (x = byId(list, parentOf(list, x))); ) d++;
  return d;
}
// Folders in the order the sidebar shows them: each followed by what's in it.
const treeOrder = (list) => below(list, null).map((id) => byId(list, id));
// An agent being dragged out of agents-plus: { space, machine, address }.
const carried = () => shared("agents.drag") ?? null;

async function readFolders(machine) {
  const r = await exec("sh", ["-c", `cat ${FILE} 2>/dev/null`], { on: machine });
  try {
    const d = JSON.parse(r.stdout);
    return { list: d.list ?? [], of: d.of ?? {}, at: d.at ?? 0 };
  } catch { return null; }
}

// A machine's home, asked once, for a start folder written with "~".
const homes = {};
async function expand(machine, path) {
  if (!path?.startsWith("~")) return path;
  homes[key(machine)] ??= (await exec("sh", ["-c", 'printf %s "$HOME"'], { on: machine })).stdout.trim();
  return homes[key(machine)] + path.slice(1);
}

// A new space for a folder, in its start folder; with no folder (id null), one
// in none, whichever space is in front. Herdr names no id back, so the sidebar
// gives the first space that appears (on that machine, for a folder) its place
// (see adopt). Added locally: the machine always goes to Herdr ("" is this
// computer), since a click with none starts it on the focused space's machine,
// in a folder that may not exist there. Only machine undefined leaves it to Herdr.
// With `agent` (one of knownAgents()), the space starts with it running, its tab named after it;
// with `message` too, that's its first message (the agent's prompt argument).
async function newSpaceIn(machine, id, agent = null, message = null) {
  setShared("space-folders.new", { machine, id, before: spaces().map((s) => s.id), until: Date.now() + 60000 });
  const list = folders(machine).list, f = byId(list, id);
  const path = f ? pathOf(list, f) : null;
  const folder = path ? await expand(machine, path).catch(() => null) : null;
  run("space.new", { ...(machine !== undefined ? { machine: machine ?? "" } : {}), ...(folder ? { folder } : {}),
    ...(agent ? { argv: message ? [...agent.run, message] : agent.run, tab: agent.name } : {}) });
  showMain();
}

// A folder's project folder: its own, else the nearest one of the folders it's in.
function pathOf(list, x) {
  for (let f = x; f; f = byId(list, parentOf(list, f))) if (f.path) return f.path;
  return null;
}

// The agents a machine can run, as new-menu-plus lists them (its cache, shared): the
// per-account wrappers from programs.json, not the bare claude and codex.
const KNOWN = "new-menu.agents";
const HIDDEN = new Set(["claude", "codex"]);

// A rule of "Collect spaces from" takes a folder and everything in it. "~" is
// any home, "*" any one folder name, and a rule starting with neither "/" nor
// "~" is a folder name at any depth ("wbso-ai").
// Each rule's pattern made once: folderOf asks every folder's rules for every space on each draw.
const RULES = new Map();
export function rule(pattern) {
  if (!RULES.has(pattern)) RULES.set(pattern, makeRule(pattern));
  return RULES.get(pattern);
}
function makeRule(pattern) {
  const p = pattern.trim().replace(/\/+$/, "");
  if (!p) return null;
  const body = p.replace(/^~/, "\u0000").split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")
    .replace("\u0000", "(?:/home/[^/]+|/Users/[^/]+|/root)");
  return new RegExp(`${/^[/~]/.test(p) ? "^" : "(?:^|/)"}${body}(?:/|$)`);
}

const collects = (f, path) => Boolean(path) && (f.match ?? "").split(",").some((p) => rule(p)?.test(path));

// How deep into the path a folder's rules reach: 0 when none match. A rule
// that takes ~/code/client wins over one that takes ~/code; a bare "*" reaches
// least (it matches the first slash) but still counts.
const reach = (f, path) => !path ? 0 : Math.max(0, ...(f.match ?? "").split(",").map((p) => {
  const m = rule(p)?.exec(path);
  return m ? 1 + m.index + m[0].replace(/\/$/, "").length : 0;
}));

// The folder whose rules reach deepest; on a tie the one nested deepest, then the first.
function deepest(list, score) {
  let best = null, most = 0;
  for (const f of list) {
    const n = score(f);
    if (n > most || (n && n === most && depthOf(list, f.id) > depthOf(list, best.id))) { best = f; most = n; }
  }
  return best?.id ?? null;
}

// Added locally: the open tasks of herdr-task (`herdr-task ls`), by their space's id as spaces() gives
// it: { key, title, branch, repos: [main checkout paths], wt (first repo's worktree), base, mr }.
// Module-wide, so every copy (menus, dialogs) sees them; the sidebar reads them again now and then.
const TASKS = new Map();
const HT = (args, timeout = 30000) => exec("sh", ["-c", 'exec "$HOME/.config/herdr-app/bin/herdr-task" "$@"', "herdr-task", ...args], { timeout });
function readTasks(list) {
  TASKS.clear();
  for (const x of list ?? []) {
    if (!x?.space || x.done) continue;
    const repos = (x.repos ?? []).filter((r) => r?.main);
    const mr = x.mr ?? x.mrs?.[0] ?? null;
    TASKS.set(x.space, { key: x.key, title: x.title ?? "", branch: x.branch ?? "", ns: x.ns, repos: repos.map((r) => r.main),
      wt: repos[0]?.wt ?? null, base: repos[0]?.base ?? null, on: x.on || null, dir: x.dir ?? "", names: repos.map((r) => r.name),
      mr: mr && typeof mr === "object" ? mr.id ?? mr.iid ?? null : mr, ball: x.ball ?? undefined, snooze: x.snooze });
  }
}
// The MRs herdr-task's flow (the task panel) last found, from its cache on the task's machine:
// ~/.cache/herdr-task/flow/<dir>.json (~/Library/Caches/... on this Mac) = { "repo@branch": { at, mr: { id: "!313", state } } }. Read only.
const flowFile = (dir, on) => `${on ? ".cache" : "Library/Caches"}/herdr-task/flow/${dir.replace(/^\/+|\/+$/g, "").replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
const MRS = new Map(); // space -> "!313"
async function readMrs() {
  const by = new Map();
  for (const [space, x] of TASKS) if (x.dir) by.set(x.on, [...(by.get(x.on) ?? []), [space, x]]);
  for (const [on, list] of by) {
    const r = await exec("sh", ["-c", 'cd && for f; do printf "\\n@@%s\\n" "$f"; cat "$f" 2>/dev/null; done', "sh", ...list.map(([, x]) => flowFile(x.dir, on))], { on, timeout: 15000 }).catch(() => null);
    if (!r || r.code !== 0) continue;
    const parts = new Map(r.stdout.split("\n@@").slice(1).map((p) => { const i = p.indexOf("\n"); return [p.slice(0, i), p.slice(i + 1)]; }));
    for (const [space, x] of list) {
      let kept = {};
      try { kept = JSON.parse(parts.get(flowFile(x.dir, on)) || "{}"); } catch {}
      const mr = Object.entries(kept).filter(([k, v]) => x.names.includes(k.split("@")[0]) && v?.mr?.id && v.mr.state !== "closed")
        .sort(([a], [b]) => x.names.indexOf(a.split("@")[0]) - x.names.indexOf(b.split("@")[0]))[0]?.[1].mr;
      if (mr) MRS.set(space, mr.state === "merged" ? `${mr.id} влит` : mr.id); else MRS.delete(space);
      // Whose move it is and what the task is put off until, when the flow wrote them (per task, at the top).
      const ball = kept.ball ?? kept.task?.ball ?? null, snooze = kept.snooze ?? kept.task?.snooze ?? null;
      if (ball || snooze) FLOW.set(space, { ball, snooze }); else FLOW.delete(space);
    }
  }
}
// space -> { ball: { who, text }, snooze: { until_event, fallback, since } | null }: from the flow cache,
// or from `herdr-task ls` when it carries them (that wins).
const FLOW = new Map();
const flowOf = (id) => {
  const x = TASKS.get(id), c = FLOW.get(id);
  return { ball: x?.ball ?? c?.ball ?? null, snooze: x?.snooze !== undefined ? x.snooze : c?.snooze ?? null };
};
const snoozed = (id) => Boolean(flowOf(id).snooze?.until_event);
const BALL = { "ты": "у тебя", "агент": "у агента", "коллега": "у коллеги", "никто": "ничей" };

// Added locally (2026-12-20, night): what herdr-task and herdr-variants can do now, looked at now and
// then (other parts are built separately and may come later): history (with --ns, --grep), start --kind reply,
// herdr-variants start and its options. Module-wide, so menus and dialogs see them.
const CAPS = { adopt: false, history: false, historyNs: false, grep: false, reply: false, variants: null };
const HV = (args, timeout = 30000) => exec("sh", ["-c", 'PATH="$HOME/.config/herdr-app/bin:$HOME/.local/bin:$PATH"; exec herdr-variants "$@"', "herdr-variants", ...args], { timeout });
async function readCaps() {
  const h = await HT(["--help"], 15000).catch(() => null);
  const subs = h?.code === 0 ? h.stdout.match(/\{([a-z,_-]+)\}/)?.[1].split(",") ?? [] : [];
  CAPS.adopt = subs.includes("adopt");
  CAPS.history = subs.includes("history");
  if (CAPS.history) {
    const hh = await HT(["history", "--help"], 15000).catch(() => null), text = hh?.stdout ?? "";
    CAPS.historyNs = /--ns\b/.test(text);
    CAPS.grep = /--grep\b/.test(text);
  } else { CAPS.historyNs = false; CAPS.grep = false; }
  const sh = await HT(["start", "--help"], 15000).catch(() => null);
  CAPS.reply = /--kind\b/.test(sh?.stdout ?? "") && /reply/.test(sh?.stdout ?? "");
  const v = await HV(["start", "--help"], 15000).catch(() => null);
  CAPS.variants = v && v.code === 0 ? v.stdout : null;
}

// Added locally: each machine's ~/.herdr/state, read by one small process per machine: pulse.json (a word
// per terminal: «тихо 9м», «по кругу») and, every other look, world-line.d/*.json (each producer's items for
// the world line). machine key ("" here) -> { terminals, at } and -> [items with `on`].
const PULSE = new Map();
const WORLD = new Map();
const STATE = 'cd && printf "@@pulse\\n"; cat .herdr/state/pulse.json 2>/dev/null; [ "$1" = 1 ] || exit 0; printf "\\n@@lines\\n"; for f in .herdr/state/world-line.d/*.json; do [ -f "$f" ] && { printf "\\n@@world\\n"; cat "$f"; }; done; exit 0';
async function readState(names, withLines) {
  let changed = false;
  for (const m of names) {
    const r = await exec("sh", ["-c", STATE, "sh", withLines ? "1" : "0"], { on: m, timeout: 15000 }).catch(() => null);
    if (!r || r.code !== 0) continue;
    const parts = r.stdout.split(/\n?@@(pulse|lines|world)\n/);
    let pulse = null;
    const items = [];
    for (let i = 1; i < parts.length; i += 2) {
      let d = null;
      try { d = JSON.parse(parts[i + 1] || "null"); } catch {}
      if (parts[i] === "pulse" && d) pulse = { terminals: d.terminals ?? {}, at: Date.parse(d.updated ?? "") || 0 };
      if (parts[i] === "world") for (const it of d?.items ?? []) if (it?.text) items.push({ ...it, on: m });
    }
    const was = JSON.stringify(PULSE.get(key(m)) ?? null);
    if (pulse) PULSE.set(key(m), pulse); else PULSE.delete(key(m));
    if (JSON.stringify(PULSE.get(key(m)) ?? null) !== was) changed = true;
    if (withLines && parts.includes("lines")) {
      const seen = new Set(), list = items.filter((it) => { const k = it.id ?? it.text; if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => (b.level === "attention") - (a.level === "attention") || Boolean(b.action?.cmd?.length) - Boolean(a.action?.cmd?.length));
      if (JSON.stringify(WORLD.get(key(m)) ?? []) !== JSON.stringify(list)) { WORLD.set(key(m), list); changed = true; }
    }
  }
  return changed;
}
// A terminal's pulse word, while the file is fresh (its writer runs every half minute or so).
function pulseOf(a) {
  const i = a.address.indexOf("/"), m = i > 0 ? a.address.slice(0, i) : "", id = i > 0 ? a.address.slice(i + 1) : a.address;
  const p = PULSE.get(m);
  if (!p || Date.now() - p.at > 5 * 60000) return null;
  return (p.terminals[id] ?? p.terminals[a.address])?.word || null;
}

// A history entry as one line: «12-16 · ABC-123 · поля в отчёте · в prod · !292».
function historyLine(e) {
  if (typeof e === "string") return e;
  const at = e.date ?? e.day ?? e.at ?? e.when ?? "";
  const day = /^\d{4}-\d\d-\d\d/.test(String(at)) ? String(at).slice(5, 10) : typeof at === "number" ? new Date(at > 1e12 ? at : at * 1000).toISOString().slice(5, 10) : String(at);
  return [day, e.key, e.title ?? e.text ?? e.summary, e.result ?? e.outcome ?? e.status, e.mr].filter(Boolean).join(" · ");
}
const historyList = (d) => (Array.isArray(d) ? d : d?.items ?? d?.entries ?? d?.history ?? []);

// An agent of a machine for a chat a mod starts: its namespace's impl role first (codex on one, claude on
// another), else the first installed. `run` is its argv.
async function pickAgent(machine, path) {
  let list = (shared(KNOWN)?.[key(machine)] ?? []).filter((a) => a.installed && !HIDDEN.has(a.key));
  if (!list.length) list = (await knownAgents({ on: machine }).catch(() => [])).filter((a) => a.installed && !HIDDEN.has(a.key));
  const role = NS?.[nsFor(machine, path)?.ns]?.roles?.impl;
  return (role && list.find((a) => a.key.includes(role))) ?? list[0] ?? null;
}

// Where a space goes: a task's to the project of its first repo that one takes in; else where
// it was dragged (or "" for out of every folder), and on into the folder in that one whose
// rules reach deeper into where it works (a space put in a world goes on to its project);
// else the folder whose rules reach deepest into the folder it works in.
function folderOf(s, { list, of }, ps) {
  const task = TASKS.get(s.id);
  for (const repo of task?.repos ?? []) {
    const id = deepest(list, (f) => reach(f, repo));
    if (id) return id;
  }
  const id = of[localId(s)];
  if (id !== undefined) {
    if (!list.some((f) => f.id === id)) return null;
    const inner = below(list, id).map((k) => byId(list, k));
    return deepest(inner, (f) => reach(f, place(s, ps))) ?? id;
  }
  return deepest(list, (f) => reach(f, place(s, ps)));
}

// The folder on this computer that takes in another machine: the first whose
// rules name it ("wb", "vm-*"), else the first whose rules match the folder one
// of its spaces works in. Not the deepest: a machine's name is no path, so its
// depth says nothing. Added locally: a rule for a whole home ("~"), the root or
// any folder ("*") takes in no machine, or a folder for the spaces in your home
// here would swallow every machine whose spaces start in theirs.
const wide = (p) => ["~", "/", "*", ""].includes(p.trim().replace(/(.)\/+$/, "$1"));
const collectsPath = (f, path) => Boolean(path) && (f.match ?? "").split(",").some((p) => !wide(p) && rule(p)?.test(path));
function machineFolder(m, rows, ps) {
  const list = folders(null).list;
  return (list.find((f) => collects(f, m)) ?? list.find((f) => rows.some((r) => collectsPath(f, place(r.w, ps)))))?.id ?? null;
}

// Added locally: herdr-task's namespaces (mods/tasks/config.json): { id: { label, machine, repos } }, read once.
// A project's task goes to the namespace of its machine (another machine) or whose clones folder holds
// the project's folder (this computer); none (Herdr, Local): no «Задача» in its +.
let NS = null;
async function readNamespaces() {
  for (const name of ["config.json", "config.example.json"]) {
    const text = await readTextFile(`${appHome()}/mods/tasks/${name}`).catch(() => null);
    if (!text) continue;
    try { NS = JSON.parse(text).namespaces ?? {}; return; } catch {}
  }
  NS = {};
}
const tilde = (p) => (p && p.startsWith(home()) ? `~${p.slice(home().length)}` : p ?? "").replace(/\/+$/, "");
// { ns, root }: root when the folder is the namespace's clones folder itself (or a machine's +).
function nsFor(machine, path) {
  for (const [id, n] of Object.entries(NS ?? {})) {
    const on = n.machine || null, root = (n.repos ?? "").replace(/\/+$/, "");
    if (on !== (machine ?? null)) continue;
    if (machine) return { ns: id, root: !path || tilde(path) === root };
    const p = tilde(path);
    if (root && p && (p === root || p.startsWith(`${root}/`))) return { ns: id, root: p === root };
  }
  return null;
}

// Added locally: the "Add a machine" dialog, for a folder here: the machine it adds or picks goes in that folder.
const addMachine = (folder = null) => openOverlay({ mod: "machine-add-plus", kind: "dialog", width: 760, props: folder ? { folder } : {} });

function saveFolders(machine, data) {
  const next = { list: data.list, of: data.of, at: Date.now() };
  setShared("space-folders", { ...all(), [key(machine)]: next });
  exec("sh", ["-c", `mkdir -p ~/.config && printf '%s\\n' "$1" > ${FILE}.tmp && mv ${FILE}.tmp ${FILE}`, "sh", JSON.stringify(next)], { on: machine })
    .catch(() => null);
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
// The centre's main tab (the terminals), where the layout has a `center` stack: whatever opens a space or a
// terminal from here shows it there too, not over the Inbox or Changes.
const showMain = () => { if (find(layout(), "center")) run("layout.select", { stack: "center", child: "center-main" }); };
const openSpace = (id) => { run("space.select", { id }); showMain(); };
const openPane = (pane) => { run("pane.focus", { pane }); showMain(); };
// The Inbox in the side column and the centre (the rail's switch), where the layout has them.
// With an item (a problem row's click), the Inbox selects and opens that item (shared `inbox.focus`).
function showInbox(it) {
  if (!find(layout(), "side-inbox")) return;
  if (it?.id) setShared("inbox.focus", { id: it.id, machine: it.on ?? null, at: Date.now() });
  run("layout.select", { stack: "side", child: "side-inbox" });
  run("layout.select", { stack: "center", child: "center-inbox" });
  setShared("rail.panel", "inbox");
}
// herdr-envs' settings (mods/envs/config.json, else its example), read once: its key prefix.
let ENVS = null;
async function envsConf() {
  if (ENVS) return ENVS;
  for (const name of ["config.json", "config.example.json"]) {
    const text = await readTextFile(`${appHome()}/mods/envs/${name}`).catch(() => null);
    try { if (text) return (ENVS = JSON.parse(text)); } catch {}
  }
  return null;
}
// A colour with an alpha (two hex digits) when it is a plain #rrggbb.
const tint = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);

// A world-line item as a problem row: its text without a verb at its end («… · Завершить»), the verb its button
// shows (none without an action), its tone and icon. A way in to renew («… login», «вход») is «Войти»; any other
// access problem doesn't let you in and is «Разобрать», like a rules review.
function problem(it) {
  let text = String(it.text ?? ""), verb = it.verb ?? null;
  const tail = text.match(/\s·\s([А-ЯЁA-Z][^·]{0,20})$/u);
  if (tail) { verb ??= tail[1].trim(); text = text.slice(0, tail.index); }
  const acts = (Array.isArray(it.action?.cmd) && it.action.cmd.length > 0) || it.kind === "rules";
  const login = /\b(login|auth)\b|вход/i.test(`${it.fix ?? ""} ${it.text ?? ""}`);
  if (!acts) verb = null;
  else verb ??= it.kind === "access" ? (login ? "Войти" : "Разобрать") : it.kind === "rules" ? "Разобрать" : "Открыть";
  // Colours picked 2026-12-21: a login or rules to review red like a refusal; the day's tails pale yellow.
  const tone = it.kind === "day-end" && !acts ? "tail" : !acts ? "grey" : it.kind === "access" || it.kind === "rules" ? "red"
    : it.kind === "day-end" ? "blue" : "amber";
  // Icons picked 2026-12-21: login lock-keyhole, a database that refuses plug-zap, rules list-checks, landed
  // check-check, a note triangle-alert (an item with another action: circle-alert).
  const icon = it.kind === "access" ? (login ? "lock-keyhole" : /\bdb\b|база|sql|postgres|mongo|redis/i.test(`${text} ${it.fix ?? ""}`) ? "plug-zap" : "circle-alert")
    : it.kind === "rules" ? "list-checks" : it.kind === "day-end" && acts ? "check-check" : acts ? "circle-alert" : "triangle-alert";
  return { text, verb, tone, icon };
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
// Added locally: a plain space on another machine: a shell Herdr named after the folder it
// started in ("root"), no agent in it. It gets no row: its machine's name in an ssh line opens it.
function plain(w, ps) {
  if (!w.machine) return false;
  const tail = (p) => (p ?? "").replace(/\/+$/, "").split("/").pop();
  if (![tail(w.folder), tail(place(w, ps)), "~"].includes(w.name)) return false;
  const tabs = new Set((w.tabs ?? []).map((c) => c.id));
  return !ps.some((p) => tabs.has(p.tab) && (p.program?.agent || p.app));
}
const rowHeight = ({ tree }) => (tree ? 24 : 26);
const RANK = { blocked: 4, done: 3, working: 2 };
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
// Added locally: the checkout whose git a space's second line tells: a task's first worktree, else where it works.
const gitKey = (s, ps) => { const wt = TASKS.get(s.id)?.wt; return wt ? JSON.stringify([s.machine ?? null, wt]) : where(s, ps); };
// One process per look (on another machine each is a round trip): status, the repo, how far the
// branch is from main (origin's if there is one) and when the last commit was.
const GIT = [
  "git --no-optional-locks -c core.fsmonitor=false status --porcelain=v2 --branch || exit $?",
  'printf "@top %s\\n" "$(git rev-parse --show-toplevel)"',
  'printf "@common %s\\n" "$(git rev-parse --path-format=absolute --git-common-dir)"',
  'for b in origin/main origin/master main master; do if git rev-parse -q --verify "$b^{commit}" >/dev/null 2>&1; then printf "@base %s %s\\n" "$b" "$(git rev-list --left-right --count HEAD...$b 2>/dev/null)"; break; fi; done',
  'printf "@time %s\\n" "$(git log -1 --format=%ct 2>/dev/null)"',
].join("\n");
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const ICONS = "mods/space-folders/icons";
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

const NEW_FOLDER = "New folder";

// Added locally: what the sidebar calls each machine, any text ("back+front"), kept on this
// computer only: { machine: label }. hc keeps its own name, so terminals' addresses
// (wb/t4) and configs that name the machine stay as they are. Shared as "machines.labels"
// for other mods (agents-plus shows it too).
const LABELS = "~/.config/herdr-machine-labels.json";
const labels = () => shared("machines.labels") ?? {};
async function readLabels() {
  const r = await exec("sh", ["-c", `cat ${LABELS} 2>/dev/null`]);
  try { return JSON.parse(r.stdout) ?? {}; } catch { return null; }
}
function saveLabel(m, text) {
  const next = { ...labels() };
  if (text && text !== m) next[m] = text;
  else delete next[m];
  setShared("machines.labels", next);
  exec("sh", ["-c", `printf '%s\\n' "$1" > ${LABELS}.tmp && mv ${LABELS}.tmp ${LABELS}`, "sh", JSON.stringify(next, null, 2)]).catch(() => null);
}
// A world's colour, shown as a dot before its name: a top folder's `color` (a hex, or a MARK name) from the
// folders file; a machine's from ~/.config/herdr-machine-colors.json ({ machine: "#hex" }), this computer only.
const MCOLORS = "~/.config/herdr-machine-colors.json";
const machineColors = () => shared("machines.colors") ?? {};
async function readMachineColors() {
  const r = await exec("sh", ["-c", `cat ${MCOLORS} 2>/dev/null`]);
  try { return JSON.parse(r.stdout) ?? {}; } catch { return null; }
}
// Problem rows (and the day's tails) share one look: pale yellow with an orange icon.
const TAIL_ICON = "#e8890c";
const worldColor = (c) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c : MARK[c] ?? null);
const IP = /^\d{1,3}(\.\d{1,3}){3}$/;

// A path's last folder name: "~/Projects/herdr/" gives "herdr"; "~" or "/" give "".
const lastPart = (p) => {
  const part = p.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return part === "~" ? "" : part;
};

// Added locally (2026-12-21, Changes ia-n3): a git repo's row has a branch chip «⑂ branch ↑N ↓N» (against
// origin/main or master). Resting on it opens a card: repo and branch, «↑N коммитов нет в origin/<base>» with Push
// (never forced, on a second press), the last commits, «N файлов +A −D» with the biggest files, the branch's MR.
// Changes' reader (mods/changes-panel/helper.py, on the space's machine) reads it when the card opens, a minute
// at most per repo (the MR three). A click on the chip shows that space's changes in the centre (changes-panel,
// told which through shared `changes.target`). A hidden world's space has no chip.
let cpText = null;
async function changesHelper(on, cmd, arg, timeout = 60000) {
  cpText ??= await readTextFile(`${appHome()}/mods/changes-panel/helper.py`);
  if (!cpText) throw new Error("нет mods/changes-panel/helper.py");
  const r = await exec("python3", ["-c", cpText, cmd, JSON.stringify(arg ?? {})], { on, timeout });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop());
  const out = JSON.parse(r.stdout);
  if (out?.error) throw new Error(out.error);
  return out;
}
const CHIPS = new Map(); // space -> { at, repo, error, busy, mr, mrAt, mrBusy, mrError, note }
const CP_ICON = (name) => `mods/changes-panel/icons/${name}.svg`;
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many}`;
}
const chipFolder = (w, ps) => TASKS.get(w.id)?.wt || place(w, ps);

export default class Spaces extends View {
  init(_props, cx) {
    // As an overlay of the sidebar: a folder's menu, or the dialog editing one.
    const { folderMenu, addMenu, edit, taskIn, machine = null, fresh = false, parent = null, overlay } = props() ?? {};
    if (folderMenu) { this.folderMenu = { id: folderMenu, machine, overlay }; return; }
    if (taskIn) { this.taskInit(taskIn, machine, overlay, cx); return; }
    const { historyOf, variantsIn } = props() ?? {};
    if (historyOf) { this.historyInit(historyOf, machine, overlay, cx); return; }
    if (variantsIn) { this.variantsInit(variantsIn, machine, overlay, cx); return; }
    if (addMenu !== undefined) {
      // A folder's or a machine's +: a terminal or an agent, in a new space in the folder's project
      // folder, on that folder's machine (a folder of this computer starts them here).
      this.adding = { id: addMenu, machine, overlay };
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.loadAgents(machine, cx);
      return;
    }
    if (edit) {
      const f = folders(machine).list.find((x) => x.id === edit) ?? { name: NEW_FOLDER };
      this.editing = { id: edit, machine, fresh, parent: fresh ? parent : f.parent ?? null, overlay };
      // Collecting from elsewhere than the project folder is rare: shown only when asked for, or already set so.
      this.more = Boolean(f.match && f.match !== f.path);
      this.name = InputState.new({ value: f.name ?? "" });
      this.path = InputState.new({ value: f.path ?? "", placeholder: "e.g. ~/Documents/github.com/owner/repo" });
      this.match = InputState.new({ value: f.match ?? "", placeholder: "e.g. wbso-ai, ~/code/client-*" });
      // The rules follow the start folder until they're given rules of their own.
      this.mirror = !f.match || f.match === f.path;
      this.path.on("change", (_e, cx) => { if (this.mirror) { this.match.set_value(this.path.value()); cx.notify(); } });
      this.match.on("change", () => { this.mirror = this.match.value() === this.path.value(); });
      // The name follows the start folder's last part while it's still the default
      // (or already that part); typing a name of its own stops that.
      const named = (n) => !n || n === NEW_FOLDER || n === lastPart(this.path.value());
      this.nameMirror = named(this.name.value());
      this.path.on("change", (_e, cx) => { this.follow(); cx.notify(); });
      this.name.on("change", () => { this.nameMirror = named(this.name.value()); });
      for (const input of [this.name, this.path, this.match]) input.on("submit", () => this.saveFolder());
      this.name.set_selected_range({ start: 0, end: this.name.value().length });
      this.name.focus();
      cx.timer.after(300, () => this.name.focus());
      return;
    }
    // Modes (2026-12-24): the mode switch already seen (a later one slides the content in, see slideIn).
    this.slideN = shared("mode.switch")?.n ?? null;
    this.overFolder = null;
    this.moving = null; // a folder being dragged: { machine, id }
    this.overMove = null; // where it would land: { id, zone: "before" | "after" | "into" }, or { id: "out" }
    this.moved = shared("space-folders.moveSpace")?.at ?? 0;
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    // The space in front at the last look and the folder it showed in, so a
    // space made from there (a key, the palette) can join it (see join).
    this.known = new Set(spaces().map((s) => s.id));
    this.front = null;
    this.coming = {}; // a new space -> { at, from: this.front then }
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.hosts = {}; // machine -> the address ssh goes to (its HostName for an alias like wb)
    this.labeling = null; // a machine's label being typed in its ssh line: { m, input }
    this.hotFolder = null; // the folder or machine row under the pointer: its + shows
    this.live = new Map(); // space -> its agents that aren't idle, most urgent first (set each render)
    this.spaceShut = new Set(JSON.parse(localStorage.getItem("spaces.folded") ?? "[]")); // spaces folded on their terminals
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    // Added locally: the search line (⌘K: "space-folders.search"), herdr-task's tasks.
    this.query = InputState.new({});
    this.query.on("change", (_e, cx) => { this.noteAlert(this.query.value().trim()); this.noteKey(this.query.value().trim()); cx.notify(); });
    this.query.on("submit", (_e, cx) => { this.searchGo(); cx.notify(); });
    this.query.on("focus", (_e, cx) => { this.searching = true; cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.searching = false; cx.notify(); });
    this.canAdopt = false;
    // Added locally (2026-12-21): problems whose verb is running, the hover card of a task's row
    // ({ id, want, leave, hot }), the flow each card read (space -> { at, data, error }), and the task key
    // typed in the search line with where herdr-envs says it is ({ text, key, at, lines, busy }).
    this.acting = new Set();
    this.card = { id: null, want: null, at: 0, leave: 0, hot: false };
    // Added locally (2026-12-21, Changes ia-n3): the branch chip's card ({ id, want, at, leave, hot }, as the task card).
    this.gcard = { id: null, want: null, at: 0, leave: 0, hot: false };
    this.flows = new Map();
    this.envKey = null;
    // Added locally (2026-12-20, night): the world lines (folded open by «ещё N»), the «Отложено N» rows
    // opened, the alert row of the search line; each machine's state files every 30 s, world lines every 60 s.
    this.worldOpen = new Set();
    this.snoozeOpen = new Set();
    this.alert = null; // { text, at, entry: the history's last match | null, busy }
    this.stateTick = 0;
    this.loadState(cx);
    cx.timer.every(30000, (cx) => this.loadState(cx));
    readNamespaces().catch(() => null);
    this.loadTasks(cx, true);
    cx.timer.every(20000, (cx) => this.loadTasks(cx, false));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Another screen may have changed them: read every machine's file again now and then.
    this.loadFolders(cx);
    cx.timer.every(15000, cx => this.loadFolders(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    // "space-folders.next" and ".prev" in keys.json: the next space down the
    // list as it shows, where Herdr's own space.next goes by its own order.
    this.seen = [];
    cx.spawn(async (cx) => {
      for (;;) {
        const name = String(await nextCommand());
        // From menu-plus: "label:<machine>" types its label in its ssh line, "add:<machine>" opens its
        // new-space menu, "folder:<machine>|<id>" the menu of a folder shown as its space's row.
        // ⌘K: the Spaces panel and the terminals come up first (the rail shows Spaces), then the search line.
        if (name === "search" || name.endsWith(".search")) {
          if (find(layout(), "side")) run("layout.select", { stack: "side", child: "side-spaces" });
          showMain();
          setShared("rail.panel", "spaces");
          const go = () => { this.query.focus(); this.query.set_selected_range({ start: 0, end: this.query.value().length }); };
          go();
          cx.timer.after(60, go);
        }
        // Dev hooks: "card:<space id>" opens that task's hover card for 15 s, "card:" closes it; "find:<text>" types in the search line.
        // "chip:<space id>" opens that row's branch-chip card for 15 s ("chip:" closes it), "changes:<space id>" is a click on the chip.
        else if (name.startsWith("chip:")) { const id = name.slice(5) || null; this.gcard = { ...this.gcard, id, want: null, hot: false, leave: id ? Date.now() + 15000 : 0 }; if (id) this.loadChipCard(id, cx); }
        else if (name.startsWith("changes:")) { const w = spaces().find((s) => s.id === name.slice(8)); if (w) this.openChanges(w, cx); }
        else if (name.startsWith("card:")) { const id = name.slice(5) || null; this.card = { ...this.card, id, want: null, hot: false, leave: id ? Date.now() + 15000 : 0 }; if (id) this.loadFlow(id, cx); }
        // "problems:<m:machine | w:folder id>" opens or closes that world's problems, like a click on «N требуют тебя».
        else if (name.startsWith("problems:")) { const id = name.slice(9); this.worldOpen.has(id) ? this.worldOpen.delete(id) : this.worldOpen.add(id); }
        else if (name.startsWith("find:")) { this.query.set_value(name.slice(5)); this.noteAlert(name.slice(5).trim()); this.noteKey(name.slice(5).trim()); }
        else if (name.startsWith("adopt:")) this.adoptChat(name.slice(6), cx);
        else if (name.startsWith("label:")) this.startLabel(name.slice(6), cx);
        else if (name.startsWith("add:")) this.addMenu(name.slice(4) || null, null);
        else if (name.startsWith("folder:")) {
          const [m, id] = name.slice(7).split("|");
          openOverlay({ mod: "space-folders", kind: "popup", width: 210, height: m ? 200 : 231, props: { folderMenu: id, machine: m || null } });
        }
        const c = name.split(".").pop();
        if (c === "next" || c === "prev") this.step(c === "next" ? 1 : -1);
        cx.notify();
      }
    });
  }

  // One space down (1) or up (-1) from the one in front, past the spaces in
  // folded folders and machines, round from the end to the top.
  step(dir) {
    const seen = this.seen, len = seen.length;
    if (!len) return;
    const at = seen.findIndex((s) => s.id === spaces().find((w) => w.active)?.id);
    const from = at >= 0 ? at : dir > 0 ? -1 : len;
    for (let n = 1; n <= len; n++) {
      const s = seen[(((from + dir * n) % len) + len) % len];
      if (s.shown) { openSpace(s.id); return; }
    }
  }

  // ---- added locally: tasks, search, problems, summaries, second lines, the task card ----

  // herdr-task's open tasks (which space is whose), and now and then whether it can adopt a chat.
  loadTasks(cx, first) {
    if (this.loadingTasks) return;
    this.loadingTasks = true;
    this.tick = (this.tick ?? 0) + 1;
    cx.spawn(async (cx) => {
      try {
        const r = await HT(["ls"]);
        if (r.code === 0) {
          const before = JSON.stringify([...TASKS]);
          readTasks(JSON.parse(r.stdout));
          if (JSON.stringify([...TASKS]) !== before) cx.notify();
        }
        if (first || this.tick % 3 === 0) {
          const before = JSON.stringify([...MRS, ...FLOW]);
          await readMrs().catch(() => null);
          if (JSON.stringify([...MRS, ...FLOW]) !== before) cx.notify();
        }
        if (first || this.tick % 6 === 0) {
          const before = JSON.stringify(CAPS);
          await readCaps().catch(() => null);
          if (CAPS.adopt !== this.canAdopt) { this.canAdopt = CAPS.adopt; setShared("space-folders.adopt", CAPS.adopt); }
          if (JSON.stringify(CAPS) !== before) cx.notify();
        }
      } catch {} finally { this.loadingTasks = false; }
    });
  }

  // «Сделать задачей» (menu-plus, on a chat space): herdr-task adopt makes the chat a task.
  adoptChat(id, cx) {
    cx.spawn(async (cx) => {
      const r = await HT(["adopt", "--space", id], 600000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (r.code === 0) { notify({ title: "Чат стал задачей", level: "success", timeout: 4000 }); this.loadTasks(cx, false); }
      else notify({ title: "Не получилось сделать задачей", body: (r.stderr || r.stdout || "").trim().split("\n").pop(), level: "warning", timeout: 15000 });
    });
  }

  // Each machine's pulse words, and every other time its world line items (see readState).
  loadState(cx, lines = this.stateTick++ % 2 === 0) {
    if (this.loadingState) return;
    this.loadingState = true;
    const names = [null, ...this.machines.filter((m) => m.state === "connected").map((m) => m.name)];
    cx.spawn(async (cx) => {
      try { if (await readState(names, lines)) cx.notify(); } catch {} finally { this.loadingState = false; }
    });
  }

  // The world line's items for a world: a top folder here takes this computer's items for its `world`
  // (its code in the folders file, "dd"); a machine takes its own items and this computer's for its name.
  worldItems(machine, world) {
    if (machine) return [...(WORLD.get(machine) ?? []), ...(WORLD.get("") ?? []).filter((it) => it.world === machine)].filter((it) => !hiddenItem(it));
    return world ? (WORLD.get("") ?? []).filter((it) => it.world === world && !hiddenItem(it)) : [];
  }

  // A world's problems as variant A shows them under its heading: a tinted row each (amber: a way in to renew or
  // something to review, red: something that doesn't let you in, grey: a note with nothing to do), its icon, what
  // is wrong, and on the right a verb that runs the item's action on the machine whose file it came from (`local`:
  // here). Three, then «ещё N». A click on the text shows the Inbox, where the item is explained.
  problemRows(t, items, id) {
    if (!items.length || this.hits) return [];
    // Items from two files (the machine's own and this computer's about it): what wants you first, then what has a verb.
    const acts = (it) => Boolean(it.action?.cmd?.length) || it.kind === "rules";
    items = [...items].sort((a, b) => (b.level === "attention") - (a.level === "attention") || acts(b) - acts(a));
    // Picked 2026-12-21: one folded line per world («3 требуют тебя ▸») at the level of its folders; a click opens
    // the rows under it and closes them again. Rows: 20 px, barely yellow, grey text, an orange icon, 4 px apart.
    const open = this.worldOpen.has(id), n = items.length;
    const line = (el) => el.h(20).flex_none().ml(indent(1) + 2).mr(8).pl(5).pr(3).gap(7).items_center().rounded(6)
      .text_size(12.5).text_color(t.muted).cursor_pointer().bg("#fffcee").hover((st) => st.bg("#fff6d6"));
    const head = line(h_flex().id(`wl-${id}-head`).mt(2))
      .on_click((_e, cx) => { open ? this.worldOpen.delete(id) : this.worldOpen.add(id); cx.notify(); })
      .child(svg(`${ICONS}/triangle-alert.svg`).size(13).flex_none().text_color(TAIL_ICON))
      .child(div().flex_1().min_w(0).truncate().child(`${n} ${n % 10 === 1 && n % 100 !== 11 ? "требует" : "требуют"} тебя`))
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10).flex_none().text_color(t.dim).mr(4));
    if (!open) return [head, div().h(2).flex_none()];
    const rows = items.map((it, i) => {
      const p = problem(it), busy = this.acting.has(it.id ?? it.text);
      const key = `${id}:${it.id ?? it.text}`, hot = this.hotProblem === key;
      return line(h_flex().id(`wl-${id}-${i}`).mt(4))
        .on_hover((on, cx) => { if (on) this.hotProblem = key; else if (this.hotProblem === key) this.hotProblem = null; cx.notify(); })
        .tooltip(it.detail ? `${p.text}\n${it.detail}` : it.fix ? `${p.text}\n${it.fix}` : p.text)
        .on_click(() => showInbox(it))
        .child(svg(`${ICONS}/${p.icon}.svg`).size(13).flex_none().text_color(TAIL_ICON))
        .child(div().flex_1().min_w(0).truncate().child(p.text))
        // «Агенту» (on hover): an agent on that machine finds out what is wrong and proposes the fix.
        .when(hot, (el) => el.child(div().id(`wl-${id}-${i}-ag`).h(18).px(6).flex_none().flex().items_center().rounded(5)
          .text_size(12).text_color(t.muted).cursor_pointer().hover((st) => st.bg(this.look.hov).text_color(t.foreground))
          .tooltip("Отдать агенту: выяснит причину и предложит, как починить")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.handToAgent(it); })
          .child("Агенту")))
        .when(Boolean(p.verb), (el) => el.child(div().id(`wl-${id}-${i}-go`).h(18).px(7).flex_none().flex().items_center().rounded(5)
          .text_size(12).font_medium().text_color(t.foreground).cursor_pointer()
          .hover((st) => st.bg("#ffe9a8"))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.runItem(it, cx); })
          .child(busy ? "…" : p.verb)));
    });
    return [head, ...rows, div().h(4).flex_none()];
  }

  // «Агенту» on a problem row: a new space on the machine the problem is about (the item's `machine`, else the
  // machine whose file it came from), with that machine's agent and a first message: find the cause, say what
  // you found and the fix; change nothing before the owner's go.
  handToAgent(it) {
    const m = it.machine || it.on || null, p = problem(it);
    pickAgent(m, null).then((agent) => {
      if (!agent) { notify({ title: "Нет агента на этой машине", level: "warning", timeout: 6000 }); return; }
      const lines = [`Проверка Herdr нашла проблему: ${p.text}.`];
      if (it.detail) lines.push(`Подробности: ${it.detail}`);
      if (it.fix) lines.push(`Команда, которой обычно чинят: ${it.fix}`);
      lines.push("Выясни причину сам (логи, конфиги, команды только на чтение), коротко скажи, что нашёл и как починить. Ничего не меняй, пока я не скажу «делай».");
      newSpaceIn(m, null, agent, lines.join("\n\n"));
    });
  }

  // A problem's verb: its action's command, on its machine (`local`: here; a rules item opens the rules window).
  // An access fix opens a terminal with the command typed, so the centre shows the terminals after it.
  runItem(it, cx) {
    const cmd = it.action?.cmd, k = it.id ?? it.text;
    if (!Array.isArray(cmd) || !cmd.length) { if (it.kind === "rules") run("mod.open", { name: "rules" }); return; }
    if (this.acting.has(k)) return;
    this.acting.add(k);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(cmd[0], cmd.slice(1), { on: it.action.local ? null : it.on ?? null, timeout: 60000 });
        if (r.code !== 0) notify({ title: "Не получилось", body: (r.stderr || r.stdout || "").trim().split("\n").pop(), level: "warning", timeout: 8000 });
        else if (it.kind === "access") showMain();
      } catch (e) { notify({ title: "Не получилось", body: String(e?.message ?? e), level: "warning", timeout: 8000 }); }
      finally { this.acting.delete(k); this.loadState(cx, true); cx.notify(); }
    });
  }

  // A pasted alert in the search line (several lines, or «alert»/«firing» in it).
  alertLike(text) {
    return Boolean(text) && (text.includes("\n") || /\b(alert|alertname|firing)\b/i.test(text));
  }

  // The project that takes alerts: the first folder marked `alerts` in a machine's folders file.
  alertHome() {
    for (const m of [null, ...this.machines.filter((k) => k.state === "connected" && !hiddenOn(k.name)).map((k) => k.name)]) {
      if (m && folderHidden(this.housing?.get(m) ?? machineFolder(m, [], panes()))) continue;
      const f = folders(m).list.find((x) => x.alerts && !(m === null && folderHidden(x.id)));
      if (f) return { machine: m, folder: f };
    }
    return null;
  }

  // What the history last said about an alert like this one: noted as it's typed, asked (by checkNew)
  // once the text has stood still for a moment.
  noteAlert(text) {
    if (!this.alertLike(text) || !this.alertHome()) { this.alert = null; return; }
    if (this.alert?.text === text) return;
    this.alert = { text, entry: null, busy: CAPS.grep, at: Date.now(), asked: !CAPS.grep };
  }

  askAlert(cx) {
    const a = this.alert;
    if (!a || a.asked || Date.now() - a.at < 600) return;
    a.asked = true;
    const text = a.text;
    const name = text.match(/alertname["'=:\s]+([\w.:-]+)/i)?.[1] ?? text.split("\n").find((l) => l.trim())?.trim().slice(0, 80) ?? text.slice(0, 80);
    cx.spawn(async (cx) => {
      const r = await HT(["history", "--grep", name, "--limit", "1", "--json"], 30000).catch(() => null);
      if (this.alert?.text !== text) return;
      let entry = null;
      try { entry = r?.code === 0 ? historyList(JSON.parse(r.stdout))[0] ?? null : null; } catch {}
      this.alert = { ...this.alert, entry, busy: false };
      cx.notify();
    });
  }

  // The search line's extra row for an alert: «в прошлый раз …» when the history knows it, else a new
  // investigation; Enter or a click opens a chat in the alerts project with the alert as its first message.
  alertRow(t) {
    const a = this.alert, home = this.alertHome();
    if (!a || !home) return [];
    const past = a.entry ? `в прошлый раз ${historyLine(a.entry)}` : a.busy ? "ищу в истории…" : `разобрать алерт · ${home.folder.name}`;
    return [h_flex().id("alert-row").h(24).flex_none().mx(8).px(8).gap(6).items_center().rounded(6).cursor_pointer()
      .bg(t.selected).text_size(12).tooltip(past)
      .on_click((_e, cx) => { this.openAlert(); cx.notify(); })
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(past))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("↵")), div().h(4).flex_none()];
  }

  openAlert() {
    const a = this.alert, home = this.alertHome();
    if (!a || !home) return;
    const { machine, folder } = home, path = pathOf(folders(machine).list, folder);
    const past = a.entry ? `\n\nВ прошлый раз (${historyLine(a.entry)}). Это прошлое: проверь, так ли сейчас, прежде чем опираться.` : "";
    const message = `Разбор алерта. Текст:\n\n${a.text}${past}\n\nНайди сервис, проверь логи и данные, назови причину и что делать. Ничего не меняй без меня.`;
    this.query.set_value("");
    this.query.blur();
    this.alert = null;
    pickAgent(machine, path).then((agent) => {
      if (!agent) { notify({ title: "Нет агента на машине", level: "warning", timeout: 6000 }); return; }
      newSpaceIn(machine, folder.id, agent, message);
    });
  }

  // Enter in the search line: the first space it found (the agent whose conversation matched,
  // if that's how), then the line clears. An alert opens its investigation instead.
  searchGo() {
    if (this.alert && this.alert.text === this.query.value().trim()) { this.openAlert(); return; }
    const first = this.seen.find((e) => e.shown && this.hits?.has(e.id));
    if (first) {
      const a = this.hitAgent?.get(first.id);
      if (a) openPane(a);
      else openSpace(first.id);
    }
    this.query.set_value("");
    this.query.blur();
  }

  // What a space is found by: its name, its agents' conversations, its terminals' titles, its
  // branch, its task, its folders' and machine's names.
  searchHits(rows, ps, q) {
    const hits = new Set(), agent = new Map();
    const has = (s) => Boolean(s) && String(s).toLowerCase().includes(q);
    for (const r of rows) {
      const w = r.w, m = w.machine ?? null, f = folders(m);
      const names = [];
      for (let x = byId(f.list, folderOf(w, f, ps)); x; x = byId(f.list, parentOf(f.list, x))) names.push(x.name);
      if (m) {
        names.push(labels()[m] ?? m);
        const local = folders(null).list;
        for (let x = byId(local, this.housing?.get(m)); x; x = byId(local, parentOf(local, x))) names.push(x.name);
      }
      const task = TASKS.get(w.id), g = this.git[gitKey(w, ps)];
      const tabs = new Set((w.tabs ?? []).map((c) => c.id));
      const titles = ps.filter((p) => tabs.has(p.tab) && p.terminal).map((p) => p.title);
      const found = (this.agentsIn.get(w.id) ?? []).find((a) => has(a.title));
      if (found) agent.set(w.id, found.pane);
      if (found || [w.name, w.branch, g?.branch, task?.key, task?.title, task?.branch, ...names, ...titles].some(has)) hits.add(w.id);
    }
    return { hits, agent };
  }

  // «идёт N · ждёт N» for a folded project, world or machine: its agents working, and waiting or done.
  summary(t, ids) {
    let going = 0, wait = 0;
    for (const id of ids) for (const a of this.agentsIn.get(id) ?? []) {
      if (a.status === "working") going++;
      else if (a.status === "blocked" || a.status === "done") wait++;
    }
    return h_flex().flex_none().ml(6).gap(4).items_center().text_size(12).font_normal()
      .when(going > 0, (el) => el.child(div().text_color(t.muted).child(`идёт ${going}`)))
      .when(going > 0 && wait > 0, (el) => el.child(div().text_color(t.dim).child("·")))
      .when(wait > 0, (el) => el.child(div().text_color(t.blocked).child(`ждёт ${wait}`)));
  }

  // How long since something changed in a space: its tabs' state, its last commit.
  age(w, g) {
    const last = Math.max(0, ...(w.tabs ?? []).map((c) => c.changed_at ?? 0), g?.time ?? 0);
    return last ? duration(Date.now() - last) : "";
  }

  // A task's or a worktree's second line, under the name (the age is on the right of the first line):
  // the branch where the name doesn't say it · ↑ahead ↓behind main · MR · whose move it is or what it's put off until.
  secondLine(w, tree, t, ps, level) {
    const task = TASKS.get(w.id), g = this.git[gitKey(w, ps)] ?? null;
    if (!task && !g?.linked) return null;
    const full = g?.branch ?? task?.branch ?? "";
    const branch = task ? "" : full;
    const behind = g && g.main && g.branch !== base(g.main) ? g : null;
    const own = task?.mr ?? MRS.get(w.id) ?? "";
    const mr = own ? (/^\d+$/.test(String(own)) ? `!${own}` : String(own)) : "";
    const dot = () => div().flex_none().text_color(t.dim).child("·");
    const parts = [];
    if (branch && branch !== w.name) parts.push(div().min_w(0).truncate().child(branch));
    if (behind && (behind.up || behind.down)) parts.push(h_flex().flex_none().gap(4)
      .when(behind.up > 0, (el) => el.child(div().text_color(t.ansi2).child(`↑${behind.up}`)))
      .when(behind.down > 0, (el) => el.child(div().text_color(t.ansi1).child(`↓${behind.down}`))));
    // Whose move it is («ты: подтянуть main», «у ревьюера») or what it's put off until («отложено до одобрения
    // !313»), when the task's flow wrote them; the MR goes when that text already names it.
    const { ball, snooze } = flowOf(w.id);
    const mine = ball?.who === "ты" && !snooze?.until_event;
    const turn = snooze?.until_event ? `отложено до ${snooze.until_event}` : ball ? (mine && ball.text ? `ты: ${ball.text}` : ball.text || BALL[ball.who] || "") : "";
    if (mr && !turn.includes(mr)) parts.push(div().flex_none().child(mr));
    if (turn) parts.push(div().min_w(0).truncate().when(mine, (el) => el.text_color(t.blocked)).child(turn));
    if (!parts.length) return null;
    return h_flex().h(16).flex_none().min_w(0).gap(5).items_center().pl(indent(level) + 40).pr(10).text_size(12).text_color(t.muted)
      .children(parts.flatMap((p, i) => (i ? [dot(), p] : [p])));
  }

  // ---- the search line's task key: where herdr-envs says that task is, per service ----

  // A task key typed in the search line (letters-digits, or digits): asked once it has stood still a moment.
  noteKey(text) {
    const m = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(text) ?? /^()(\d+)$/.exec(text);
    if (!m) { this.envKey = null; return; }
    if (this.envKey?.text === text) return;
    this.envKey = { text, prefix: m[1], num: m[2], at: Date.now(), asked: false, lines: null };
  }

  // herdr-envs where <key> --cached --json: its own reading of the matrix it keeps (~/.herdr/state/envs.json), nothing
  // recomputed; no cache, no line. A key whose letters aren't the envs' prefix (mods/envs/config.json) isn't asked.
  askKey(cx) {
    const k = this.envKey;
    if (!k || k.asked || Date.now() - k.at < 300) return;
    k.asked = true;
    cx.spawn(async (cx) => {
      const conf = await envsConf();
      const prefix = String(conf?.key_prefix ?? "");
      if (!prefix || (k.prefix && k.prefix.toLowerCase() !== prefix.toLowerCase())) { if (this.envKey === k) { this.envKey = { ...k, skip: true }; cx.notify(); } return; }
      const r = await exec("sh", ["-c", '[ -f "$HOME/.herdr/state/envs.json" ] || exit 3; exec python3 -I "$0" "$@"', `${appHome()}/bin/herdr-envs`, "where", k.num, "--cached", "--json"], { timeout: 20000 }).catch(() => null);
      if (this.envKey?.text !== k.text) return;
      let lines = null;
      try { lines = r?.code === 0 ? JSON.parse(r.stdout) : null; } catch {}
      this.envKey = { ...k, asked: true, key: `${prefix}-${k.num}`, lines: lines ?? [], skip: !lines, world: conf?.world ?? null };
      cx.notify();
    });
  }

  // The line above the results: the key, then each service and where the task is there («svc: main, не в
  // prod»), as herdr-envs words it. A click opens Deploys (the envs window).
  keyRow(t) {
    const k = this.envKey;
    if (!k || k.skip || k.text !== this.query.value().trim() || hiddenSet().has(k.world)) return [];
    const said = k.lines === null ? "ищу, где задача…" : !k.lines.length ? "нигде нет: ни в ветках, ни в main, ни в prod" : k.lines.map((x) => `${x.repo}: ${x.text}`).join(" · ");
    const tip = k.lines?.length ? `${k.lines.map((x) => `${x.repo}: ${x.text}`).join("\n")}\n\nКлик: Deploys` : "Клик: Deploys";
    return [h_flex().id("env-key").mx(8).mb(4).h(26).flex_none().px(8).gap(8).items_center().rounded(6).bg(t.selected).cursor_pointer()
      .text_size(12.5).tooltip(tip).hover((st) => st.bg(this.look.sel))
      .on_click(() => run("mod.open", { name: "envs" }))
      .child(svg(`${ICONS}/rocket.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_none().font_medium().text_color(t.foreground).child(k.key ?? k.text))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(said))];
  }

  // ---- the hover card of a task's row ----

  // The pointer on a task's row: its card after a short rest; off it (and off the card), gone a moment later.
  hoverCard(id, on) {
    const c = this.card;
    if (on) { if (c.id !== id) { c.want = id; c.at = Date.now(); } c.leave = 0; }
    else { if (c.want === id) c.want = null; if (c.id === id) c.leave = Date.now(); }
  }

  tickCard(cx) {
    const c = this.card, now = Date.now();
    // The branch chip's card (added 2026-12-21): the same rest and leave; while it's wanted or shown, the row's
    // task card stays shut.
    const g = this.gcard;
    if (g.want && now - g.at > 350) { g.id = g.want; g.want = null; g.leave = 0; g.hot = false; this.loadChipCard(g.id, cx); cx.notify(); }
    if (g.id && g.leave && !g.hot && now - g.leave > 300) { g.id = null; g.leave = 0; g.ask = false; cx.notify(); }
    const chipOn = g.want ?? g.id;
    if (chipOn && (c.want === chipOn || c.id === chipOn)) { c.want = null; if (c.id === chipOn) { c.id = null; cx.notify(); } }
    if (c.want && now - c.at > 450) { c.id = c.want; c.want = null; c.leave = 0; c.hot = false; this.loadFlow(c.id, cx); cx.notify(); }
    if (c.id && c.leave && !c.hot && now - c.leave > 300) { c.id = null; c.leave = 0; cx.notify(); }
  }

  // The task's flow as its task panel reads it (herdr-task flow, without recording), once a minute at most.
  loadFlow(id, cx) {
    const x = TASKS.get(id), f = this.flows.get(id);
    if (!x?.dir || !x.ns || f?.busy || (f?.data && Date.now() - f.at < 60000)) return;
    this.flows.set(id, { ...(f ?? {}), busy: true });
    cx.spawn(async (cx) => {
      const r = await HT(["flow", "--dir", x.dir, "--ns", x.ns, "--no-record"], 60000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      let data = null, error = null;
      if (r.code === 0) { try { data = JSON.parse(r.stdout); } catch { error = "не разобрал ответ herdr-task flow"; } }
      else error = (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop().replace(/^herdr-task: /, "");
      this.flows.set(id, { at: Date.now(), data: data ?? f?.data ?? null, error, busy: false });
      cx.notify();
    });
  }

  // The colour of a task's icon: green while an agent works there, amber when it's your move (the card, which reads
  // the flow, is red when a stop failed).
  taskTone(t, w, card = false) {
    if (card && this.flows.get(w.id)?.data?.stops?.some((s) => s.status === "failed")) return t.ansi1;
    if ((this.agentsIn.get(w.id) ?? []).some((a) => a.status === "working")) return t.working;
    if (flowOf(w.id).ball?.who === "ты") return t.blocked;
    return t.muted;
  }

  // The card's one button: the task panel's own «Дальше» (devflow.next), on the task's panel brought on screen;
  // a task without a panel just opens.
  goNext(w, cx) {
    const tabs = new Set((w.tabs ?? []).map((c) => c.id));
    const panel = panes().find((p) => p.mod === "devflow" && tabs.has(p.tab));
    this.card = { ...this.card, id: null, want: null, hot: false, leave: 0 };
    this.flows.delete(w.id);
    if (!panel) { openSpace(w.id); return; }
    openPane(panel.pane);
    cx.timer.after(700, () => run("devflow.next"));
  }

  // As variant A's card: the task, where it is on its way (the current stop and every stop's mark), whose move,
  // ↑↓ main and its MR, and the one next step.
  cardView(w, t) {
    const task = TASKS.get(w.id) ?? {}, f = this.flows.get(w.id), d = f?.data;
    // The stop it says it's at: a failed one first (the review that didn't pass), else the first not done.
    const stops = d?.stops ?? [], cur = stops.find((s) => s.status === "failed") ?? stops.find((s) => !["ok", "skip", "na"].includes(s.status));
    const title = task.key && !String(task.title ?? "").startsWith(task.key) ? `${task.key} ${task.title ?? ""}`.trim() : task.title || w.name;
    const MARK = { ok: ["✓", t.working], failed: ["✗", t.ansi1], progress: ["◐", t.blocked], stale: ["↺", t.blocked], unknown: ["?", t.dim], none: ["○", t.dim], skip: ["–", t.dim], na: ["–", t.dim] };
    const state = !d ? (f?.error ? [f.error, t.ansi1] : ["читаю…", t.dim])
      : !cur ? ["всё пройдено", t.working]
      : cur.status === "failed" ? [`${cur.label}: не прошло`, t.ansi1]
      : cur.status === "progress" ? [`${cur.label}: идёт`, t.blocked]
      : [`дальше: ${cur.label}`, t.foreground];
    const working = (this.agentsIn.get(w.id) ?? []).some((a) => a.status === "working");
    const where = task.on ? labels()[task.on] ?? task.on : "";
    const g = this.git[gitKey(w, this.panesNow)];
    const repos = Object.values(d?.repos ?? {});
    const up = repos.length ? repos.reduce((n, r) => n + (r.ahead ?? 0), 0) : g?.up ?? 0;
    const down = repos.length ? repos.reduce((n, r) => n + (r.behind ?? 0), 0) : g?.down ?? 0;
    const mr = Object.values(d?.mrs ?? {}).find((m) => m?.id && m.state !== "closed") ?? null;
    const mrText = mr ? `${mr.id} → ${mr.target ?? "main"}` : MRS.get(w.id) ?? (task.mr ? `!${task.mr}` : "");
    const { ball, snooze } = flowOf(w.id);
    const move = snooze?.until_event ? `отложено до ${snooze.until_event}` : ball ? `чей ход: ${BALL[ball.who] ?? ball.who}${ball.text ? ` · ${ball.text}` : ""}` : "";
    const desc = [cur && ["failed", "progress"].includes(cur.status) ? cur.detail : null, move].filter(Boolean);
    const n = d?.next ?? null;
    const tabs = new Set((w.tabs ?? []).map((c) => c.id)), panel = panes().some((p) => p.mod === "devflow" && tabs.has(p.tab));
    const left = (el) => el.ml(23);
    return v_flex().id(`card-${w.id}`).w(372).px(16).py(14).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .text_size(12.5).text_color(t.muted)
      .on_hover((on, cx) => { this.card.hot = on; if (!on) this.card.leave = Date.now(); cx.notify(); })
      .child(h_flex().gap(9).items_start()
        .child(div().mt(2).flex_none().child(svg(`${ICONS}/git-pull-request.svg`).size(14).text_color(this.taskTone(t, w, true))))
        .child(div().flex_1().min_w(0).text_size(13.5).font_medium().text_color(t.foreground).child(title)))
      .child(left(h_flex().mt(8).gap(6).items_center()
        .child(working ? svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900)
          : div().size(8).flex_none().rounded(4).bg(state[1]))
        .child(div().min_w(0).truncate().text_color(working ? t.foreground : state[1] === t.dim ? t.dim : t.foreground).child(working ? "агент работает" : state[0]))
        .when(Boolean(where), (el) => el.child(div().text_color(t.dim).child("·")).child(div().flex_none().child(where)))
        .when(Boolean(this.age(w, g)), (el) => el.child(div().text_color(t.dim).child("·")).child(div().flex_none().child(`${this.age(w, g)} назад`)))))
      .when(stops.length > 0, (el) => el.child(left(h_flex().mt(8).flex_wrap().gap(8).text_size(11.5).children(stops.map((s) => {
        const [mark, color] = MARK[s.status] ?? MARK.unknown;
        return h_flex().id(`card-stop-${s.id}`).flex_none().gap(3).items_center().tooltip(s.detail || s.label)
          .child(div().text_color(color).child(mark))
          .child(div().text_color(s === cur ? t.foreground : t.muted).child(s.label));
      })))))
      .when(desc.length > 0, (el) => el.child(left(v_flex().mt(8).gap(2).children(desc.map((x) => div().child(x))))))
      .when(Boolean(up || down || mrText), (el) => el.child(left(h_flex().mt(10).gap(10).items_center()
        .when(Boolean(up || down), (x) => x.child(h_flex().flex_none().px(5).gap(4).rounded(4).border_1().border_color(t.border)
          .font_family(settings().font_family || "JetBrains Mono").text_size(11.5)
          .when(up > 0, (y) => y.child(div().text_color(t.ansi2).child(`↑${up}`)))
          .when(down > 0, (y) => y.child(div().text_color(t.ansi1).child(`↓${down}`)))))
        .when(Boolean(mrText), (x) => x.child(h_flex().id(`card-mr-${w.id}`).gap(4).items_center()
          .when(Boolean(mr?.url), (y) => y.cursor_pointer().hover((st) => st.text_color(t.foreground)).on_click(() => exec("open", [mr.url]).catch(() => null)))
          .child(svg(`${ICONS}/git-pull-request.svg`).size(13).text_color(t.muted)).child(mrText)
          .when(Boolean(mr?.url), (y) => y.child(svg(`${ICONS}/arrow-up-right.svg`).size(12).text_color(t.muted))))))))
      .when(Boolean(n) || (Boolean(d) && !panel), (el) => el.child(left(h_flex().mt(12).gap(10).items_center()
        .child(h_flex().id(`card-go-${w.id}`).h(28).px(12).gap(6).flex_none().items_center().rounded(6).bg(t.solid)
          .text_color(t.solid_foreground).text_size(12.5).font_medium().cursor_pointer().hover((st) => st.opacity(0.9))
          .on_click((_e, cx) => this.goNext(w, cx))
          .when(n?.id === "behind", (x) => x.child(svg(`${ICONS}/arrow-down-to-line.svg`).size(14).text_color(t.solid_foreground)))
          .child(n && panel ? n.label : "Открыть задачу"))
        .when(Boolean(n?.confirm), (x) => x.child(div().text_size(11.5).text_color(t.dim).child(`только словом ${n.confirm} в панели`))))));
  }

  // ---- added locally (2026-12-21, Changes ia-n3): the branch chip, its card, the centre's changes ----

  // «⑂ branch ↑N ↓N» on the right of a repo's row: ↑↓ against origin/main (or master), else against its upstream.
  branchChip(w, g, t) {
    const up = g.main ? g.up : g.ahead, down = g.main ? g.down : g.behind;
    const on = this.gcard.id === w.id || (shared("changes.target")?.space === w.id && find(layout(), "center")?.active === "center-changes");
    return h_flex().id(`chip-${w.id}`).flex_none().ml(6).h(20).max_w(TASKS.has(w.id) ? 104 : 150).px(6).gap(4).items_center().rounded(5).border_1()
      .border_color(on ? "#b9cdf8" : t.border).bg(on ? "#f5f8ff" : t.background).text_size(11.5).text_color(t.foreground).cursor_pointer()
      .hover((s) => s.border_color("#b9cdf8").bg("#f5f8ff"))
      .on_hover((h, cx) => {
        const c = this.gcard;
        if (h) { if (c.id !== w.id) { c.want = w.id; c.at = Date.now(); } c.leave = 0; }
        else { if (c.want === w.id) c.want = null; if (c.id === w.id) c.leave = Date.now(); }
        cx.notify();
      })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.openChanges(w, cx); })
      .child(svg(CP_ICON("branch")).size(12).flex_none().text_color(t.muted))
      .child(div().min_w(0).truncate().child(g.branch ?? "detached"))
      .when(up > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`↑${up}`)))
      .when(down > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`↓${down}`)));
  }

  // A click on the chip: that space in front, its changes in the centre.
  openChanges(w, cx) {
    const ps = this.panesNow ?? panes();
    setShared("changes.target", { space: w.id, machine: w.machine ?? null, folder: chipFolder(w, ps), at: Date.now() });
    this.gcard = { id: null, want: null, at: 0, leave: 0, hot: false };
    if (!w.active) run("space.select", { id: w.id });
    run("layout.select", { stack: "center", child: "center-changes" });
    cx.timer.after(80, () => run("layout.select", { stack: "center", child: "center-changes" }));
    cx.notify();
  }

  // The card's data through Changes' reader, when the card opens: git a minute at most, the MR three.
  loadChipCard(id, cx, force = false) {
    const w = spaces().find((s) => s.id === id);
    if (!w) return;
    const e = CHIPS.get(id) ?? { at: 0 };
    CHIPS.set(id, e);
    const on = w.machine ?? null, folder = chipFolder(w, this.panesNow ?? panes());
    const mr = (cx) => {
      const r = e.repo;
      if (!r?.host || !r.branch || r.branch === r.base || e.mrBusy || (!force && Date.now() - (e.mrAt ?? 0) < 180000)) return;
      e.mrBusy = true;
      cx.spawn(async (cx) => {
        try { e.mr = (await changesHelper(on, "mr", { host: r.host, project: r.project, branch: r.branch })).mr ?? null; e.mrError = null; }
        catch (err) { e.mrError = String(err?.message ?? err); }
        e.mrAt = Date.now(); e.mrBusy = false; cx.notify();
      });
    };
    if (e.busy || (!force && Date.now() - e.at < 60000 && e.folder === folder)) { mr(cx); return; }
    e.busy = true;
    cx.spawn(async (cx) => {
      try {
        const s = await changesHelper(on, "state", { cwd: folder });
        const repo = (s.repos ?? []).find((r) => !r.missing) ?? null;
        if (e.repo && repo && (e.repo.branch !== repo.branch || e.repo.wt !== repo.wt)) { e.mr = undefined; e.mrAt = 0; }
        e.repo = repo; e.error = repo ? null : "здесь нет git-репозитория";
      } catch (err) { e.error = String(err?.message ?? err); }
      e.at = Date.now(); e.folder = folder; e.busy = false;
      mr(cx);
      cx.notify();
    });
  }

  // Push from the card: on a second press, never forced; the upstream set when there is none.
  chipPush(w, cx) {
    const e = CHIPS.get(w.id), r = e?.repo;
    if (!r?.branch || e.pushing) return;
    if (!this.gcard.ask) { this.gcard.ask = true; cx.notify(); return; }
    this.gcard.ask = false; e.pushing = true; e.note = null; cx.notify();
    cx.spawn(async (cx) => {
      const up = r.upstream, slash = up ? up.indexOf("/") : -1;
      // Only to a branch of its own name: an upstream of another name (origin/main) is never pushed onto.
      const args = up && slash > 0 && up.slice(slash + 1) === r.branch ? ["push", up.slice(0, slash), `HEAD:${r.branch}`] : up ? ["push", "origin", `HEAD:${r.branch}`] : ["push", "-u", "origin", r.branch];
      const p = await exec("git", args, { cwd: r.wt, on: w.machine ?? null, timeout: 180000 }).catch((err) => ({ code: 1, stderr: String(err?.message ?? err) }));
      const err = (p.stderr || p.stdout || "").trim();
      e.note = p.code === 0 ? { text: `Запушено в ${up || `origin/${r.branch}`}.` }
        : { bad: true, text: /rejected|non-fast-forward|fetch first/i.test(err) ? "origin не принял push: там есть коммиты, которых нет здесь. Силой не пушу." : `push: ${err.split("\n").pop().slice(0, 160)}` };
      e.pushing = false;
      this.loadChipCard(w.id, cx, true);
      this.refreshGit([gitKey(w, this.panesNow ?? panes())], cx);
      cx.notify();
    });
  }

  // The card (variant ia-n3): repo and branch; ↑N not in origin/<base> with Push and the last commits; files with
  // +/− and the biggest ones; the branch's MR; «Клик по чипу: весь дифф».
  chipCard(w, g, t) {
    const e = CHIPS.get(w.id), r = e?.repo;
    const mono = settings().font_family || "JetBrains Mono";
    const sect = () => v_flex().px(14).py(10).gap(4).border_t(1).border_color(t.border);
    const where = w.machine ? labels()[w.machine] ?? w.machine : "";
    const card = v_flex().id(`chip-card-${w.id}`).w(400).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .text_size(12.5).text_color(t.foreground)
      .on_hover((on, cx) => { this.gcard.hot = on; if (!on) this.gcard.leave = Date.now(); cx.notify(); })
      .child(h_flex().px(14).pt(12).pb(10).gap(8).items_center().whitespace_nowrap()
        .child(svg(`${ICONS}/git-fork.svg`).size(15).flex_none().text_color(t.muted))
        .child(div().flex_none().text_size(13.5).font_semibold().child(r?.name ?? g.name))
        .child(h_flex().min_w(0).gap(5).items_center().text_color(t.muted)
          .child(svg(CP_ICON("branch")).size(13).flex_none().text_color(t.muted)).child(div().min_w(0).truncate().child(r?.branch || g.branch || "detached")))
        .when(Boolean(where), (el) => el.child(div().flex_none().text_color(t.dim).child(`· ${where}`))));
    if (!r) return card.child(sect().child(div().text_color(e?.error ? t.ansi1 : t.muted).child(e?.error ? `Не прочитать: ${e.error}` : "Читаю git…")));
    // Commits: what origin/<base> doesn't have, Push when they aren't in origin yet.
    const base = `origin/${r.base}`;
    const ask = this.gcard.ask;
    // The same words as Changes' header: «↑A к main» / «↓B от main» against origin/<base>, «N не запушено» against the
    // branch's own remote (on the base branch itself one number, «↑N не запушено»).
    const own = r.branch && r.branch === r.base;
    const facts = [];
    if (!own && r.has_base && r.ahead > 0) facts.push([[`↑${r.ahead}`, t.ansi2], [`к ${r.base}`, null]]);
    if (r.has_base && r.behind > 0) facts.push([[`↓${r.behind}`, t.ansi1], [own ? "позади origin" : `от ${r.base}`, null]]);
    if (r.unpushed > 0) facts.push(own ? [[`↑${r.unpushed}`, t.ansi2], ["не запушено", null]] : [[`${r.unpushed} не запушено`, null]]);
    const first = facts.length ? facts.flatMap((f, i) => [...(i ? [div().text_color(t.dim).child("·")] : []), ...f.map(([x, c]) => div().when(Boolean(c), (e) => e.text_color(c)).child(x))])
      : [div().text_color(t.muted).child(r.has_base ? `Всё есть в ${base}` : `нет ${base}`)];
    const commits = sect()
      .child(h_flex().h(24).gap(5).items_center().children(first)
        .child(div().flex_1())
        .when(r.unpushed > 0 && Boolean(r.branch), (el) => el.child(h_flex().id(`chip-push-${w.id}`).flex_none().h(24).px(9).gap(5).items_center().rounded(6)
          .border_1().border_color(ask ? t.accent : "#b9cdf8").bg(ask ? t.accent : t.background).text_color(ask ? t.accent_foreground : t.accent).font_medium()
          .cursor_pointer().hover((s) => s.bg(ask ? t.accent : "#f5f8ff")).tooltip(`git push без force: ${plural(r.unpushed, "коммит", "коммита", "коммитов")}`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.chipPush(w, cx); })
          .child(e.pushing ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().spin(900) : svg(CP_ICON("push")).size(12).flex_none())
          .child(e.pushing ? "Пушу…" : ask ? "Точно? Ещё раз" : "Push"))))
      .children((r.commits ?? []).slice(0, 3).map((c) => h_flex().gap(8).whitespace_nowrap()
        .child(div().flex_none().font_family(mono).text_size(11.5).text_color(t.dim).child(c.h))
        .child(div().min_w(0).truncate().child(c.s))))
      .when((r.commits ?? []).length > 3, (el) => el.child(div().text_color(t.muted).child(`ещё ${r.commits.length - 3}`)));
    if (e.note) commits.child(div().text_size(12).text_color(e.note.bad ? t.ansi1 : t.muted).child(e.note.text));
    // Files of the branch with the working copy, the biggest first.
    const all = r.all ?? r.files ?? [];
    const a = all.reduce((x, f) => x + f.a, 0), d = all.reduce((x, f) => x + f.d, 0);
    const top = [...all].sort((x, y) => (y.a + y.d) - (x.a + x.d)).slice(0, 5);
    const mark = (st) => svg(CP_ICON(st === "D" ? "file-deleted" : st === "A" || st === "?" ? "file-added" : "file-modified")).size(13).flex_none()
      .text_color(st === "D" ? t.ansi1 : t.ansi2);
    const pm = (x, y) => h_flex().flex_none().gap(5).when(x > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${x}`))).when(y > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${y}`)));
    const files = sect()
      .child(h_flex().h(20).gap(6).items_center().child(all.length ? plural(all.length, "файл", "файла", "файлов") : "Изменений нет").child(pm(a, d)))
      .children(top.map((f) => h_flex().h(20).gap(6).items_center().whitespace_nowrap()
        .child(mark(f.st)).child(div().flex_none().child(f.path.split("/").pop()))
        .child(div().min_w(0).truncate().text_color(t.dim).child(f.path.split("/").slice(0, -1).join("/")))
        .child(div().flex_1()).child(pm(f.a, f.d))))
      .when(all.length > 5, (el) => el.child(div().text_color(t.muted).child(`ещё ${plural(all.length - 5, "файл", "файла", "файлов")}`)));
    // The branch's MR.
    const m = e.mr;
    const mrLine = !r.branch ? "Ветки нет (detached HEAD)" : r.branch === r.base ? `MR нет: ${r.base} пушится напрямую` : !r.host ? "MR нет: у репозитория нет origin на GitLab или GitHub"
      : m ? null : e.mrError && m === undefined ? `MR не прочитать: ${e.mrError}` : m === null ? "MR нет" : "MR: читаю…";
    const mrRow = sect().child(mrLine ? h_flex().gap(6).items_center().text_color(t.muted).child(svg(CP_ICON("mr")).size(14).flex_none().text_color(t.muted)).child(div().min_w(0).truncate().child(mrLine))
      : h_flex().id(`chip-mr-${w.id}`).gap(6).items_center().text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click(() => exec("open", [m.url]).catch(() => null)).tooltip("Открыть в браузере")
        .child(svg(CP_ICON("mr")).size(14).flex_none().text_color(t.muted))
        .child(div().flex_none().text_color(t.foreground).child(m.id))
        .child(div().flex_none().child(`· ${m.state === "merged" ? "влит" : m.state === "closed" ? "закрыт" : m.draft ? "черновик" : "открыт"}`))
        .child(div().min_w(0).truncate().child(`· ${m.title ?? ""}`)));
    return card.child(commits).child(files).child(mrRow)
      .child(h_flex().px(14).py(8).border_t(1).border_color(t.border).text_size(12).text_color(t.muted)
        .child("Клик по чипу: весь дифф").child(div().flex_1())
        .when(e.busy || e.mrBusy, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.dim).spin(900))));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    this.closed(sp);
    this.join(sp, now, this.adopt(sp, now));
    this.takeMove(sp, cx);
    this.askAlert(cx);
    this.askKey(cx);
    this.tickCard(cx);
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    // A task's worktree too: its space works in the task's folder, the branch is in the worktree.
    for (const s of sp) if (TASKS.get(s.id)?.wt) keys.add(gitKey(s, ps));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) {
        const s = spaceOf[p.tab];
        [...this.sameRepo(at[s.id], keys), ...this.sameRepo(gitKey(s, ps), keys)].forEach((k) => due.add(k));
      }
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      // An ssh alias (wb) shows the address it goes to, asked once.
      for (const m of this.machines) {
        const target = m.target ?? m.name;
        if (this.hosts[m.name] !== undefined) continue;
        if (IP.test(target)) { this.hosts[m.name] = target; continue; }
        this.hosts[m.name] = null;
        const g = await exec("ssh", ["-G", target]).catch(() => null);
        this.hosts[m.name] = g?.stdout.match(/^hostname (\S+)/m)?.[1] ?? target;
      }
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("sh", ["-c", GIT], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const out = (tag) => r.stdout.split("\n").find((l) => l.startsWith(`@${tag} `))?.slice(tag.length + 2).trim() ?? "";
      const repo = out("common");
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${out("top")}/.git`,
        main: null, up: 0, down: 0, time: Number(out("time")) * 1000 || null };
      const [b, a = "0", d = "0"] = out("base").split(/\s+/);
      if (b) { info.main = b; info.up = parseInt(a, 10) || 0; info.down = parseInt(d, 10) || 0; }
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w, folder = null) {
    // A popup is as tall as its items; height is only the most.
    // menu-plus: Herdr's space menu plus a Copy ID for each terminal in the space, and for a
    // folder shown as this space's row, the folder's menu.
    const tabs = new Set((w.tabs ?? []).map((c) => c.id));
    const ids = panes().filter((p) => tabs.has(p.tab) && p.terminal).length;
    // Added locally: a chat (a space with an agent that is no task) can become a task, once herdr-task can adopt.
    const chat = this.canAdopt && !TASKS.has(w.id) && (agents().some((a) => a.space === w.id));
    openOverlay({ mod: "menu-plus", kind: "popup", width: 260, height: 300 + ids * 31 + (chat ? 31 : 0),
      props: { tab: "space", target: { id: w.id, ...(folder ? { folder: folder.id, machine: w.machine ?? null } : {}), ...(chat ? { adopt: true } : {}) } } });
  }

  // An icon button's icon, dark while the pointer is on the button: an svg doesn't
  // take the color its parent's hover sets, so the button says when it's under the pointer.
  lit(el, key, icon, size, t) {
    return el
      .on_hover((on, cx) => { if (on) this.hot = key; else if (this.hot === key) this.hot = null; cx.notify(); })
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(size).text_color(this.hot === key ? t.foreground : t.dim));
  }

  // ---- folders ----

  // Each machine's file, read again; a newer copy here (a save on its way) wins.
  loadFolders(cx) {
    const names = [null, ...this.machines.filter((m) => m.state === "connected").map((m) => m.name)];
    cx.spawn(async (cx) => {
      const named = await readLabels().catch(() => null);
      if (named && JSON.stringify(named) !== JSON.stringify(labels())) setShared("machines.labels", named);
      const tints = await readMachineColors().catch(() => null);
      if (tints && JSON.stringify(tints) !== JSON.stringify(machineColors())) setShared("machines.colors", tints);
      for (const m of names) {
        const read = await readFolders(m).catch(() => null), now = all()[key(m)];
        if (read && (!now || read.at > now.at)) setShared("space-folders", { ...all(), [key(m)]: read });
      }
      cx.notify();
    });
  }

  // A new folder is only made when its dialog is saved; cancelled, nothing's left.
  newFolder(machine, parent = null) {
    const id = `f${Date.now().toString(36)}`;
    openOverlay({ mod: "space-folders", kind: "dialog", width: 460, props: { edit: id, machine, fresh: true, parent } });
  }

  // A folder dragged onto another: "into" it (its last folder, the target opens),
  // "before" or "after" it among its siblings, or "out" of the folder it's in, right after that one.
  // Never into itself or a folder of its own.
  moveFolder(machine, from, to, zone) {
    const f = folders(machine), list = [...f.list], i = list.findIndex((x) => x.id === from);
    if (i < 0) return;
    const x = list[i];
    const home = zone === "out" ? parentOf(list, x) : to;
    if (!home || home === from || below(list, from).includes(home)) return;
    list.splice(i, 1);
    const j = list.findIndex((y) => y.id === home);
    if (j < 0) return;
    if (zone === "into") {
      list[j] = { ...list[j], folded: false };
      list.push({ ...x, parent: home });
    } else {
      const parent = parentOf(list, list[j]);
      list.splice(zone === "before" ? j : j + 1, 0, { ...x, parent });
    }
    saveFolders(machine, { ...f, list });
  }

  // A space agents-plus dropped on one of its groups: { space, folder, at }, folder null for out of every folder.
  takeMove(sp, cx) {
    const m = shared("space-folders.moveSpace");
    if (!m || m.at === this.moved) return;
    this.moved = m.at;
    setShared("space-folders.moveSpace", null);
    const i = sp.findIndex((s) => s.id === m.space);
    if (i >= 0) this.drop(i, m.folder ?? null);
    cx.notify();
  }

  // One of the spaces' avatar colors, or null for grey.
  paint(machine, id, color) {
    const f = folders(machine);
    saveFolders(machine, { ...f, list: f.list.map((x) => x.id === id ? { ...x, color } : x) });
  }

  toggleFolder(machine, id) {
    const f = folders(machine);
    saveFolders(machine, { ...f, list: f.list.map((x) => x.id === id ? { ...x, folded: !x.folded } : x) });
  }

  // A space dropped into a folder (or out of one, with null): only one of its own
  // machine's. Out of a folder its rules would put it in, it stays out ("").
  drop(index, id) {
    const s = spaces()[index], machine = s?.machine ?? null, f = folders(machine);
    if (!s || (id && !f.list.some((x) => x.id === id))) return;
    const of = { ...f.of };
    if (id) of[localId(s)] = id;
    else if (folderOf(s, f, panes())) of[localId(s)] = "";
    else delete of[localId(s)];
    saveFolders(machine, { ...f, of });
  }

  // A space made from a folder (its + or its menu) goes in it: the first new space
  // on that machine, once Herdr has made it. Returns that space's id, also for
  // one made in no folder (a machine's +), so join leaves it alone.
  adopt(sp, now) {
    const want = shared("space-folders.new");
    if (!want) return null;
    // In no folder, Herdr picks the machine (the one in front): any will do.
    const on = (s) => !want.id || (s.machine ?? null) === (want.machine ?? null);
    const before = new Set(want.before), fresh = sp.find((s) => !before.has(s.id) && on(s));
    if (fresh || now > want.until) setShared("space-folders.new", null);
    if (!fresh) return null;
    const f = folders(want.machine);
    if (f.list.some((x) => x.id === want.id)) saveFolders(want.machine, { ...f, of: { ...f.of, [localId(fresh)]: want.id } });
    return fresh.id;
  }

  // A space made from the one in front (Herdr's new-space keys, the palette)
  // goes right under it (see settle): a new space that comes up in front
  // within a few seconds, on the same machine, the only one that appeared then.
  // Not one a + made (`made`), nor the spaces of a machine coming in.
  join(sp, now, made) {
    const fresh = sp.filter((s) => !this.known.has(s.id));
    for (const s of fresh) {
      this.known.add(s.id);
      if (fresh.length === 1 && s.id !== made && this.front) this.coming[s.id] = { at: now, from: this.front };
    }
    for (const [id, c] of Object.entries(this.coming)) if (now - c.at > 3000) delete this.coming[id];
    const front = sp.find((s) => s.active), c = front && this.coming[front.id];
    if (c) {
      delete this.coming[front.id];
      if ((front.machine ?? null) === c.from.machine) this.settle(sp, front, c.from);
    }
    // A space just made isn't where the next one comes from until it shows.
    if (front && !fresh.some((s) => s.id === front.id)) {
      const machine = front.machine ?? null, shown = this.seen.find((e) => e.id === front.id);
      this.front = { id: front.id, machine, folder: shown ? shown.folder : folderOf(front, folders(machine), panes()), near: this.near(front.id) };
    }
  }

  // A new space `s` under the space it was made from: in that one's folder, and
  // after it in Herdr's order, which the list keeps inside a folder (a checkout's
  // worktrees stay between them). space.move's index is where it ends up, from 1.
  settle(sp, s, from) {
    const f = folders(from.machine);
    if (from.folder && f.of[localId(s)] === undefined && f.list.some((x) => x.id === from.folder)) {
      saveFolders(from.machine, { ...f, of: { ...f.of, [localId(s)]: from.folder } });
    }
    const i = sp.findIndex((w) => w.id === from.id), j = sp.findIndex((w) => w.id === s.id);
    if (i >= 0 && j >= 0 && j !== i + 1) run("space.move", { id: s.id, index: j > i ? i + 2 : i + 1 });
  }

  // Where to go when this space closes: the space shown above it in the list,
  // else the one below. Spaces in folded folders don't count.
  near(id) {
    const list = this.seen.filter((e) => e.shown || e.id === id), i = list.findIndex((e) => e.id === id);
    return i < 0 ? null : (list[i - 1] ?? list[i + 1])?.id ?? null;
  }

  // The space in front is gone (closed): show the one above it in the list,
  // where Herdr picks by its own order, which folders don't change.
  closed(sp) {
    const was = this.front;
    if (!was?.id || sp.some((s) => s.id === was.id)) return;
    this.front = null;
    if (was.near && sp.some((s) => s.id === was.near)) run("space.select", { id: was.near });
  }

  saveFolder() {
    const { id, machine, fresh, parent, overlay } = this.editing, f = folders(machine);
    const name = this.name.value().trim(), path = this.path.value().trim() || null, match = this.match.value().trim() || null;
    // A folder deleted while its dialog was open isn't made again; a new one is made now.
    const list = fresh && !f.list.some((x) => x.id === id) ? [...f.list, { id, name: NEW_FOLDER, folded: false, parent: byId(f.list, parent) ? parent : null }] : f.list;
    saveFolders(machine, { ...f, list: list.map((x) => x.id === id ? { ...x, name: name || x.name, path, match } : x) });
    closeOverlay(overlay);
  }

  // The name, while it follows the start folder, set to that folder's last part.
  follow() {
    const part = lastPart(this.path.value());
    if (this.nameMirror && part && part !== this.name.value()) this.name.set_value(part);
  }

  // The system's folder picker, for this computer: home written as "~".
  choose(cx) {
    cx.spawn(async (cx) => {
      const picked = await pickFolder({ prompt: "Use as project folder" });
      if (!picked) return;
      this.path.set_value(picked.startsWith(home()) ? `~${picked.slice(home().length)}` : picked);
      if (this.mirror) this.match.set_value(this.path.value());
      this.follow();
      cx.notify();
    });
  }

  // A machine's folders, each with its subfolders, its spaces and the machines it
  // takes in, then the spaces in none. A worktree goes where its checkout's space goes.
  // `base` is the level the top folders start at (see indent).
  // Every space goes in `seen` in this order, folded away (`hidden`) or not,
  // for the keys that step through the list.
  foldered(rows, machine, t, collapsed, { guests = [], base = 0, hidden = false, seen = [] } = {}) {
    // While searching (this.hits), only the spaces found show, and every folder on their way is open.
    const hits = this.hits;
    const draw = (r, away) => {
      const gone = away || Boolean(hits && !hits.has(r.w.id));
      seen.push({ id: r.w.id, shown: !gone, folder: r.folder });
      return gone ? [] : collapsed ? [this.compact(r, t)] : [this.row(r, t), ...(this.spaceShut.has(r.w.id) ? [] : this.childRows(r.w, r.level + 1, t))];
    };
    const f = folders(machine), { list } = f, ps = panes();
    // Added locally: this computer's top folders are headings, what's in them one level less in;
    // on a machine every folder is a node of the tree, starting at `base`.
    const headings = machine === null && base === 0;
    const spaceLevel = (d) => (headings ? d + 1 : base + d + 1);
    let parent = null;
    const placed = rows.map((r) => {
      if (!r.tree) parent = folderOf(r.w, f, ps);
      return { ...r, folder: parent, level: parent ? spaceLevel(depthOf(list, parent)) : base };
    });
    // The spaces in a folder and the folders in it, for what it shows while folded.
    const within = (id) => {
      const ids = new Set([id, ...below(list, id)]);
      return [...placed.filter((r) => ids.has(r.folder)).map((r) => r.w.id), ...guests.filter((g) => ids.has(g.folder)).flatMap((g) => g.rows.map((r) => r.w.id))];
    };
    const tree = (x, depth, away) => {
      const ids = within(x.id), found = !hits || ids.some((id) => hits.has(id));
      const shut = away || (hits ? !found : x.folded), heading = headings && depth === 0;
      // An empty project (no spaces, no folders, no machines in it) shows folded and dim.
      const inner = new Set([x.id, ...below(list, x.id)]);
      const empty = !kidsOf(list, x.id).length && !ids.length && !guests.some((g) => inner.has(g.folder));
      // Added locally: a project's put-off tasks fold into one dim «Отложено N» row at its end, then «История».
      const mine = placed.filter((r) => r.folder === x.id);
      const asleep = hits || collapsed ? [] : mine.filter((r) => !r.tree && snoozed(r.w.id));
      const project = !collapsed && !empty && (headings ? depth === 1 : depth === 0);
      const sleepKey = `${key(machine)}|${x.id}`, sleepOpen = this.snoozeOpen.has(sleepKey);
      const shown = !shut && !away && found;
      return [
        ...(away || !found ? [] : [this.folderHead(x, machine, ids, t, collapsed, base + depth, heading, { empty, searching: Boolean(hits) })]),
        ...(heading && shown && !collapsed ? this.problemRows(t, this.worldItems(null, x.world), `w:${x.id}`) : []),
        ...kidsOf(list, x.id).flatMap((k) => tree(k, depth + 1, shut)),
        ...mine.filter((r) => !asleep.includes(r)).flatMap((r) => draw(r, shut)),
        ...guests.filter((g) => g.folder === x.id).flatMap((g) => this.machineNode(g, spaceLevel(depth), t, collapsed, { hidden: shut, seen })),
        ...(asleep.length && shown ? [this.quietRow(`sleep-${sleepKey}`, spaceLevel(depth), t,
          svg(`${ICONS}/chevron-${sleepOpen ? "down" : "right"}.svg`).size(12).text_color(t.dim), `Отложено ${asleep.length}`,
          () => { sleepOpen ? this.snoozeOpen.delete(sleepKey) : this.snoozeOpen.add(sleepKey); })] : []),
        ...asleep.flatMap((r) => draw({ ...r, level: r.level + 1 }, shut || !sleepOpen)),
        ...(project && shown && CAPS.history && !hits ? [this.quietRow(`history-${sleepKey}`, spaceLevel(depth), t,
          svg("mods/workspace-chrome/clock.svg").size(12).text_color(t.dim), "История", () => this.openHistory(machine, x))] : []),
      ];
    };
    // A top folder here whose world is hidden (by the mode or ⌘⌥0) isn't drawn at all, with all that's in it.
    return [
      ...kidsOf(list, null).filter((x) => !(machine === null && folderHidden(x.id))).flatMap((x) => tree(x, 0, hidden)),
      ...placed.filter((r) => !r.folder).flatMap((r) => draw(r, hidden)),
    ];
  }

  // Added locally: a machine as a node of the tree: chevron, "ssh", its label (red without a
  // connection, with ↻); folded, its live agents. Under it its Terminal row (its plain shell
  // space, or a new one), then its spaces and folders. Double-click renames it (a label of your
  // own), right-click is its menu, + (on hover) starts a space on it.
  machineNode(g, level, t, collapsed, { hidden = false, seen = [] } = {}) {
    const m = g.m, ps = panes();
    const k = this.machines.find((x) => x.name === m), up = k?.state === "connected";
    const searching = Boolean(this.hits), shell = this.shellOf(m, ps);
    const rows = g.rows.filter((r) => !plain(r.w, ps));
    // While searching: only a machine with spaces found shows, open, without its Terminal row.
    const found = !searching || rows.some((r) => this.hits.has(r.w.id));
    const folded = searching ? false : this.folded.has(m);
    if (hidden || collapsed || !found) return this.foldered(rows, m, t, collapsed, { base: level + 1, hidden: hidden || folded || !found, seen });
    const host = this.hosts[m] || k?.target || m, name = labels()[m] ?? m;
    const editing = this.labeling?.m === m, hot = this.hotFolder === `m:${m}`;
    const state = (k?.state ?? "asleep").replace(/_/g, " ");
    // At the top a machine is a group heading (25 px, a line above it); inside a folder, a row of the tree.
    const group = level === 0, L = this.look, first = group && this.groups++ === 0;
    const head = h_flex().relative().id(`machine-${m}`).h(group ? 28 : 23).flex_none().pl(indent(level)).pr(10).items_center().cursor_pointer()
      .text_size(13).hover((st) => st.bg(L.hov))
      // No line between top groups (2026-12-24): a line read as the end of the list; air alone separates them.
      .when(group && !first, (el) => el.mt(12))
      .when(!group, (el) => el.children(this.guides(level)))
      .tooltip(up ? host : `${host} · ${state}`)
      .on_hover((on, cx) => { const id = `m:${m}`; if (on) this.hotFolder = id; else if (this.hotFolder === id) this.hotFolder = null; cx.notify(); })
      .on_mouse_down("left", (e, cx) => { if (e.click_count === 2 && !editing) { cx.stop_propagation(); this.startLabel(m, cx); } })
      .on_mouse_down("right", () => this.machineMenu(m, shell))
      .on_click((_e, cx) => {
        if (editing) return;
        folded ? this.folded.delete(m) : this.folded.add(m);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        cx.notify();
      })
      .child(this.chev(t, !folded))
      .child(div().w(group ? 4 : 2).flex_none())
      .when(group && Boolean(worldColor(machineColors()[m])), (el) => el.child(div().size(9).mr(8).flex_none().rounded_full().bg(worldColor(machineColors()[m]))))
      .child(this.sshTag(t))
      .child(div().w(7).flex_none())
      .when(editing, (el) => el.child(div().flex_1().min_w(0).h(22).px(6).flex().items_center().rounded(5).border_1().border_color(t.accent).bg(t.background)
        .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.endLabel(false, cx); } })
        .child(Input.new(this.labeling.input).w_full().text_size(12.5).text_color(t.foreground))))
      .when(!editing, (el) => el.child(div().flex_1().min_w(0).truncate().when(group, (x) => x.font_semibold().text_size(14)).text_color(!k || up ? t.foreground : t.ansi1).child(name)))
      .when(!editing && Boolean(k) && !up, (el) => el
        .child(div().flex_none().ml(6).text_size(12).text_color(t.ansi1).child(state))
        .child(div().id(`machine-reconnect-${m}`).flex_none().px(3).rounded(4).text_color(t.foreground).hover((st) => st.bg(L.hov))
          .tooltip(this.reconnecting?.has(m) ? "Reconnecting…" : "Reconnect now")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(m, cx); })
          .child(this.reconnecting?.has(m) ? "…" : "↻")))
      .when(!editing && folded && !this.hits, (el) => el.child(this.summary(t, g.rows.map((r) => r.w.id))))
      .when(!editing && hot && (!k || up), (el) => el.child(this.plusButton(`machine-add-${m}`, "New space on this machine", t, () => this.addMenu(m, null))));
    // Its world line (what happened out there that wants you): folds away with the machine.
    const line = this.problemRows(t, this.worldItems(m), `m:${m}`);
    if (folded) { this.foldered(rows, m, t, collapsed, { base: level + 1, hidden: true, seen }); return [head]; }
    const on = Boolean(shell?.active);
    const shellRow = h_flex().relative().id(`shell-${m}`).h(23).flex_none().pl(indent(level + 1)).pr(10).items_center().cursor_pointer()
      .text_size(13).text_color(t.foreground).when(on, (el) => el.bg(L.sel)).when(!on, (el) => el.hover((st) => st.bg(L.hov)))
      .children(this.guides(level + 1))
      .on_click((_e, cx) => { if (k && !up) this.reconnect(m, cx); else if (shell) openSpace(shell.id); else newSpaceIn(m, null); })
      .on_mouse_down("right", () => (shell ? this.menu(shell) : this.machineMenu(m, null)))
      .child(this.slot())
      .child(this.iconSlot(svg(`${ICONS}/square-terminal.svg`).size(14).text_color(t.muted)))
      .child(div().flex_1().min_w(0).truncate().child("Terminal"))
      .child(div().flex_none().ml(6).text_size(12).text_color(t.muted).child("~"));
    if (shell) seen.push({ id: shell.id, shown: !searching, folder: null });
    const body = rows.length || folders(m).list.length ? this.foldered(rows, m, t, collapsed, { base: level + 1, seen })
      : this.machineLoading(m) ? [this.loadingRow(m, t, collapsed)] : [];
    if (searching) return [head, ...body];
    return [head, ...line, shellRow, ...(shell ? this.childRows(shell, level + 2, t, true) : []), ...body];
  }

  // The "ssh" mark of a machine's row.
  sshTag(t) {
    return div().flex_none().h(15).px(4).flex().items_center().rounded(4).border_1().border_color(t.border).font_family(settings().font_family || "JetBrains Mono")
      .text_size(10).font_normal().text_color(t.muted).child("ssh");
  }

  plusButton(id, tip, t, action) {
    return div().id(id).flex_none().ml(4).size(18).flex().items_center().justify_center().rounded(4).hover((st) => st.bg(this.look.sel))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(); })
      .child(svg(`${ICONS}/plus.svg`).size(13).text_color(t.muted));
  }

  // ---- added locally (2026-12-21): variant A's rows ----

  // The guide lines of the open levels above a row: one down the middle of each ancestor's chevron.
  guides(level) {
    const out = [];
    for (let d = 0; d < level; d++) out.push(div().absolute().top(0).bottom(0).left(indent(d) + 8).w(1).bg(this.look.guide));
    return out;
  }

  // A chevron in its 16 px slot; the empty slot, so names line up.
  chev(t, open) {
    return h_flex().size(16).flex_none().items_center().justify_center().rounded(4)
      .child(svg(`${ICONS}/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim));
  }
  slot() { return div().w(16).h(16).flex_none(); }
  // A row's icon in its slot: 16 px, 2 before it and 6 after.
  iconSlot(el) { return h_flex().size(16).ml(2).mr(6).flex_none().items_center().justify_center().child(el); }

  // An agent's icon: a star for Claude, its program's own icon for the others (omp's white one on a
  // dark tile), a robot for an agent without one.
  agentIcon(t, p, size = 13) {
    if (/claude/i.test(`${p?.key ?? ""} ${p?.name ?? ""}`)) return svg(`${ICONS}/claude-star.svg`).size(size).flex_none().text_color("#d97757");
    if (!p?.icon) return svg(`${ICONS}/bot.svg`).size(size).flex_none().text_color(t.muted);
    // Codex's icon is a colored tile, never a tint (tinted it's a black square).
    if (p.tint && !/\/codex\.svg$/.test(p.icon)) return svg(p.icon).size(size).flex_none().text_color(t.foreground);
    if (/\/(pi|omp)\.svg$/.test(p.icon)) return h_flex().size(size).flex_none().rounded(3).items_center().justify_center().bg("#1c1d21").child(image(p.icon).size(size - 3));
    return image(p.icon).size(size).flex_none();
  }

  // An agent's state at the end of its row: a spinner while it works, a pause while idle, a word
  // when it finished, waits for you or failed.
  stateMark(t, status) {
    const word = (text, color) => div().flex_none().h(16).px(5).rounded(4).flex().items_center().text_size(11).font_medium().text_color(color).bg(tint(color, "26")).child(text);
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900);
    if (status === "done") return word("готово", t.done);
    if (status === "blocked") return word("ждёт", t.blocked);
    if (status === "error") return word("ошибка", t.ansi1);
    return svg(`${ICONS}/pause.svg`).size(12).flex_none().text_color(t.dim);
  }

  // An agent's pulse word, quiet like the state words; «по кругу» in the waiting colour.
  pulseMark(t, word, id) {
    const color = /круг/.test(word) ? t.blocked : t.dim;
    return div().id(`pulse-${id}`).flex_none().max_w(150).h(16).px(5).rounded(4).flex().items_center().text_size(10.5).font_semibold()
      .text_color(color).bg(`${color}1f`).tooltip(word).child(div().min_w(0).truncate().child(word));
  }

  // A small mark for folded rows: the agent's icon and a dot or spinner for its state.
  agentMark(t, a) {
    const st = a.status === "working" ? svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.working).spin(900)
      : div().size(6).rounded(3).flex_none().bg(a.status === "blocked" ? t.blocked : a.status === "error" ? t.ansi1 : t.done);
    return h_flex().gap(4).items_center().flex_none().child(this.agentIcon(t, a.program)).child(st);
  }

  // A space's terminals in tab order: [{ pane, agent }] (agent: its AgentInfo, or null for a plain one).
  termsOf(w) {
    const byPane = new Map((this.agentsIn.get(w.id) ?? []).map((a) => [a.pane, a]));
    const order = (w.tabs ?? []).map((c) => c.id);
    return this.panesNow.filter((p) => p.terminal && order.includes(p.tab))
      .sort((a, b) => order.indexOf(a.tab) - order.indexOf(b.tab))
      .map((p) => ({ pane: p, agent: byPane.get(p.pane) ?? null }));
  }

  // The chevron that folds a space on its terminals; an empty slot for a space without any.
  spaceChevron(w, t) {
    if (!this.termsOf(w).length) return this.slot();
    const shut = this.spaceShut.has(w.id);
    return div().id(`space-chev-${w.id}`).flex_none().cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        shut ? this.spaceShut.delete(w.id) : this.spaceShut.add(w.id);
        localStorage.setItem("spaces.folded", JSON.stringify([...this.spaceShut]));
        cx.notify();
      })
      .child(this.chev(t, !shut));
  }

  // Added locally: what's in a space, a row each: an agent (its icon, what the conversation is about,
  // how long since its state changed, its state; its live sub-agents under it on a tree line) or a plain
  // terminal (its program's icon and name, where it is). A click shows it; right-click copies its ID.
  childRows(w, level, t, agentsOnly = false) {
    const now = Date.now(), kidsOf = this.kids, L = this.look, sel = Boolean(w.active);
    const status = (a) => (this.errored.has(a.address) ? "error" : a.status);
    const pulse = (a) => (["blocked", "done", "error"].includes(status(a)) ? null : pulseOf(a));
    // Inside the space in front every row shares its tint (the block is selected), as in variant A.
    const line = (id, h = 23) => h_flex().relative().id(id).h(h).flex_none().pl(indent(level)).pr(10).items_center().cursor_pointer().text_size(13)
      .when(sel, (el) => el.bg(L.sel)).when(!sel, (el) => el.hover((s) => s.bg(L.hov)))
      .children(this.guides(level));
    const agentRow = (a) => {
      const p = a.program, short = (p?.name ?? "").split(" · ")[0];
      const own = clean(a.title), telling = own && !/^[~/]/.test(own) && !own.includes("@") && own.toLowerCase() !== short.toLowerCase() && !/^(claude code|codex)$/i.test(own);
      const subs = kidsOf.get(a.address) ?? [];
      return [
        line(`agent-${a.address}`)
          .on_click(() => openPane(a.pane))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu-plus", kind: "popup", width: 260, height: 82, props: { tab: "agent", target: { terminal: a.address, tab: a.tab } } }); })
          .child(this.slot())
          .child(this.iconSlot(this.agentIcon(t, p, 14)))
          .child(div().flex_1().min_w(0).truncate().text_color(telling ? t.foreground : t.muted).child(telling ? own : own || short))
          // A pulse word («тихо 9м», «по кругу») stands in for the spinner and the time while the agent isn't
          // waiting, done or failed.
          .when(Boolean(a.since) && !pulse(a), (el) => el.child(div().flex_none().ml(6).text_size(12).text_color(t.muted).child(duration(now - a.since))))
          .child(div().flex_none().ml(6).child(pulse(a) ? this.pulseMark(t, pulse(a), a.address) : this.stateMark(t, status(a)))),
        ...subs.map((k, n) => h_flex().relative().id(`sub-${k.address}`).h(21).flex_none().pl(indent(level + 1)).pr(10).items_center().cursor_pointer().text_size(12)
          .when(sel, (el) => el.bg(L.sel)).when(!sel, (el) => el.hover((s) => s.bg(L.hov)))
          .children(this.guides(level))
          .on_click(() => run("terminal.peek", { terminal: k.address }))
          // The tree line: down from the agent, then across to this one.
          .child(div().self_start().w(9).h(n === subs.length - 1 ? 11 : 21).border_l(1).border_b(n === subs.length - 1 ? 1 : 0).border_color(L.guide).rounded_bl(4).flex_none())
          .child(div().w(4).flex_none())
          .child(this.agentIcon(t, k.program, 12))
          .child(div().flex_1().min_w(0).ml(6).truncate().text_color(t.muted).child(k.name || k.template || k.program?.name || k.address))
          .child(div().flex_none().ml(6).child(this.stateMark(t, k.status === "error" ? "error" : k.status === "done" ? "idle" : k.status)))),
      ];
    };
    const termRow = (p) => {
      const prog = p.program, title = clean(p.title);
      // A shell's title is its folder, often as user@host:path: the last two parts of the path.
      const raw = (p.title ?? "").replace(/^[^\s@]+@[^\s:]+:/, "");
      const where = /^[~/]/.test(raw) ? raw.replace(/\/+$/, "").split("/").slice(-2).join("/") : title;
      const name = p.name || prog?.name || "Terminal";
      const icon = prog?.icon ? (prog.tint ? svg(prog.icon).size(14).flex_none().text_color(t.muted) : image(prog.icon).size(14).flex_none()) : svg(`${ICONS}/square-terminal.svg`).size(14).flex_none().text_color(t.muted);
      return line(`term-${p.pane}`)
        .on_click(() => openPane(p.pane))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu-plus", kind: "popup", width: 260, height: 82, props: { tab: "agent", target: { terminal: p.terminal, tab: p.tab } } }); })
        .child(this.slot())
        .child(this.iconSlot(icon))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().flex_none().text_color(t.foreground).child(name))
          .when(Boolean(where) && where !== name, (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child(where))));
    };
    // Under a machine's Terminal row (agentsOnly) its shell is that row: only its agents go under it.
    return this.termsOf(w).flatMap(({ pane, agent }) => (agent ? agentRow(agent) : agentsOnly ? [] : [termRow(pane)]));
  }

  // A dim row at the end of a project («Отложено N», «История»): a mark in the chevron's slot, a label.
  quietRow(id, level, t, mark, label, action) {
    return h_flex().relative().id(id).h(23).flex_none().pl(indent(level)).pr(10).items_center().cursor_pointer()
      .text_size(12).text_color(t.dim).hover((s) => s.bg(this.look.hov).text_color(t.foreground))
      .children(this.guides(level))
      .on_click((_e, cx) => { action(); cx.notify(); })
      .child(h_flex().size(16).flex_none().items_center().justify_center().child(mark))
      .child(div().w(8).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(label));
  }

  // A project's history (herdr-task history --project <name>), in a window over the sidebar.
  openHistory(machine, f) {
    const ns = nsFor(machine, pathOf(folders(machine).list, f))?.ns ?? null;
    openOverlay({ mod: "space-folders", kind: "dialog", width: 560, height: 460, props: { historyOf: { name: f.name, ns }, machine } });
  }

  // A folded folder's or machine's live agents: the three most urgent, then "+N".
  capped(t, ids) {
    const list = ids.flatMap((id) => this.live.get(id) ?? []).sort((a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0));
    return h_flex().gap(7).items_center().flex_none().children(list.slice(0, 3).map((a) => this.agentMark(t, a)))
      .when(list.length > 3, (el) => el.child(div().text_size(11).text_color(t.dim).child(`+${list.length - 3}`)));
  }

  // Where a folder dragged over this header would land: its top edge before it,
  // its bottom edge after it (only when nothing shows under it), else into it.
  zone(e, open) {
    const h = e.bounds?.height || 30, y = e.local_position?.y ?? h / 2;
    if (y < h * 0.3) return "before";
    if (y > h * 0.7 && !open) return "after";
    return "into";
  }

  folderHead(f, machine, inside, t, collapsed, level = 0, heading = false, { empty = false, searching = false } = {}) {
    const list = folders(machine).list;
    const open = !f.folded && (kidsOf(list, f.id).length > 0 || inside.length > 0);
    // A space, or an agent's space, carried over it; only one of its own machine's goes in.
    const agent = carried(), takes = Boolean(agent) && (agent.machine ?? null) === (machine ?? null);
    const target = (this.pressed !== null || takes) && this.overFolder === f.id;
    // A folder dragged over this one: a line where it would go, or this header lit for into.
    const moving = this.moving, aim = moving && moving.id !== f.id && this.overMove?.id === f.id ? this.overMove.zone : null;
    // Added locally: a heading (a top folder here: small grey text, more air above) or a node of the
    // tree (chevron, outline folder icon), as tall as a space's row.
    // Variant A: a world is a group heading (25 px, weight 500, a line above all but the first); a project a
    // row with a folder icon, its guide lines on the left.
    const L = this.look, first = heading && !collapsed && this.groups++ === 0;
    const head = h_flex().relative().id(`folder-${f.id}`).h(heading ? 28 : 23).flex_none().when(collapsed, (el) => el.px(2))
      .when(!collapsed, (el) => el.pl(indent(level)).pr(10))
      .when(heading && !collapsed && !first, (el) => el.mt(12))
      .items_center().text_size(13).text_color(t.foreground).cursor_pointer()
      .when(!heading && !collapsed, (el) => el.children(this.guides(level)))
      .when(target || aim === "into", (el) => el.bg(t.selected).border_1().border_color(t.accent))
      .when(!target && aim !== "into", (el) => el.hover((s) => s.bg(L.hov)))
      .when(Boolean(moving) && moving.id === f.id && this.overMove?.id !== f.id, (el) => el.opacity(0.5))
      .when(aim === "before" || aim === "after", (el) => el.child(div().absolute().left(0).right(0).h(2).bg(t.accent)
        .when(aim === "after", (line) => line.bottom(0)).when(aim === "before", (line) => line.top(0))))
      .on_mouse_down("left", () => { this.moving = { machine, id: f.id }; this.overMove = { id: f.id, zone: null }; })
      .on_mouse_move((e, cx) => {
        if ((this.pressed !== null || takes) && this.overFolder !== f.id) { this.overFolder = f.id; this.over = null; cx.notify(); }
        if (!this.moving) return;
        const fits = (this.moving.machine ?? null) === (machine ?? null) && (this.moving.id === f.id || !below(list, this.moving.id).includes(f.id));
        const over = fits ? { id: f.id, zone: this.moving.id === f.id ? null : this.zone(e, open) } : null;
        if (JSON.stringify(this.overMove) !== JSON.stringify(over)) { this.overMove = over; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (agent) {
          const i = spaces().findIndex((s) => s.id === agent.space);
          if (takes && i >= 0) this.drop(i, f.id);
          setShared("agents.drag", null);
        } else if (this.pressed !== null) this.drop(this.pressed, f.id);
        else if (aim) this.moveFolder(machine, moving.id, f.id, aim);
        this.pressed = null; this.over = null; this.overFolder = null; this.moving = null; this.overMove = null;
        cx.notify();
      })
      .on_click(() => this.toggleFolder(machine, f.id))
      .on_hover((on, cx) => { if (on) this.hotFolder = f.id; else if (this.hotFolder === f.id) this.hotFolder = null; cx.notify(); })
      .on_mouse_down("right", () => openOverlay({ mod: "space-folders", kind: "popup", width: 210, height: machine === null ? 231 : 200, props: { folderMenu: f.id, machine } }));
    const hot = this.hotFolder === f.id, shut = searching ? false : f.folded || empty;
    if (collapsed) return head.justify_center().child(this.chev(t, !shut));
    return head
      .child(this.chev(t, !shut))
      .when(heading, (el) => el.child(div().w(4).flex_none()))
      .when(heading && !collapsed && Boolean(worldColor(f.color)), (el) => el.child(div().size(9).mr(8).flex_none().rounded_full().bg(worldColor(f.color))))
      .when(!heading, (el) => el.child(this.iconSlot(svg(`${ICONS}/${shut || !open ? "folder" : "folder-open"}.svg`).size(14).text_color(t.muted))))
      .child(div().flex_1().min_w(0).truncate().when(heading, (el) => el.font_semibold().text_size(14))
        .when(empty, (el) => el.text_color(t.muted)).child(f.name))
      // Folded, it says how many in it work and wait: «идёт 2 · ждёт 1».
      .when(f.folded && !empty && !searching, (el) => el.child(this.summary(t, inside)))
      // One + for everything new here (see addMenuView): a terminal, an agent, a subfolder, a machine.
      .when(hot, (el) => el.child(this.plusButton(`folder-add-${f.id}`, "New…", t, () => this.addMenu(machine, f.id))));
  }

  // The agents a machine can run, from the shared cache at once, then asked again.
  loadAgents(target, cx) {
    this.failed = false;
    this.agents = (shared(KNOWN)?.[key(target)] ?? []).filter((a) => !HIDDEN.has(a.key));
    cx.spawn(async (cx) => {
      try {
        const got = (await knownAgents({ on: target })).filter((a) => !HIDDEN.has(a.key));
        setShared(KNOWN, { ...shared(KNOWN), [key(target)]: got });
        if (this.adding?.machine === target) this.agents = got;
      } catch { if (this.adding?.machine === target) this.failed = true; }
      cx.notify();
    });
  }

  addMenu(machine, id) {
    const n = (shared(KNOWN)?.[key(machine)] ?? []).filter((a) => a.installed && !HIDDEN.has(a.key)).length;
    const list = folders(machine).list, f = byId(list, id), task = nsFor(machine, f ? pathOf(list, f) : null);
    // Padding, two headings and two lines between the parts; the agents, Задача, Терминал, then Подпапка (and Машина).
    const rows = Math.max(n, 2) + (task ? 1 : 0) + 1 + 1 + (CAPS.variants && (machine === null || /--(machine|on)\b/.test(CAPS.variants)) ? 1 : 0) + (machine === null && id ? 2 : 1);
    openOverlay({ mod: "space-folders", kind: "popup", width: 250, height: Math.min(560, 10 + 2 * 27 + 2 * 7 + rows * 31 + 6), props: { addMenu: id, machine } });
  }

  // Added locally (2026-12-20): the + of a world, project or machine. A chat (one of the agents of
  // programs.json, a new space in the project's folder), a task (herdr-task start with the project's
  // repos, in a dialog) or a terminal; then what can be added to it: a subfolder, a machine.
  addMenuView(t) {
    const { id, machine, overlay } = this.adding;
    const installed = this.agents.filter((a) => a.installed);
    // Closing the popup cancels its unfinished tasks, and newSpaceIn awaits the machine's
    // home for a "~" folder: close only once space.new has gone out.
    const go = (agent, cx) => {
      if (this.starting) return;
      this.starting = true;
      cx.spawn(async () => { try { await newSpaceIn(machine, id, agent); } finally { closeOverlay(overlay); } });
    };
    // Every row's mark in a slot of one width, so the names line up: icons and the "ssh" mark alike.
    const row = (k, icon, name, hint, action) => h_flex().id(k).h(31).px(9).gap(8).rounded(7).items_center().flex_none()
      .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.selected)).on_click((_e, cx) => action(cx))
      .child(h_flex().w(22).flex_none().items_center().child(icon)).child(div().flex_1().truncate().child(name)).child(div().text_size(11).text_color(t.dim).child(hint));
    const heading = (text, tip) => div().id(`add-head-${text}`).px(9).pt(6).pb(4).text_size(11).text_color(t.dim).truncate().when(Boolean(tip), (el) => el.tooltip(tip)).child(text);
    const line = () => div().mx(9).mt(3).mb(3).h(1).flex_none().bg(t.border);
    const list = folders(machine).list, f = byId(list, id), path = f ? pathOf(list, f) : null;
    const name = f ? f.name : machine ? labels()[machine] ?? machine : "Spaces";
    const subfolder = () => { closeOverlay(overlay); this.newFolder(machine, id ?? null); };
    const ssh = machine === null && Boolean(id) ? () => { closeOverlay(overlay); addMachine(id); } : null;
    const ns = nsFor(machine, path);
    // The namespace's own clones folder takes every clone: its task gets no repos here, the agent picks.
    // A project there whose rules name repos (its path may still be that folder) lists them.
    const rules = (f?.match ?? f?.path ?? "").split(",").map((p) => p.trim().replace(/\/+$/, ""));
    const whole = Boolean(ns?.root) && (!f || rules.includes((NS?.[ns.ns]?.repos ?? "").replace(/\/+$/, "")));
    const task = ns ? () => { closeOverlay(overlay); openOverlay({ mod: "space-folders", kind: "dialog", width: 480, props: { taskIn: { ...ns, root: whole, folder: id ?? null }, machine } }); } : null;
    // «Ответ человеку»: herdr-task's reply kind where it has one, else a chat asked for a draft (same dialog).
    const reply = () => { closeOverlay(overlay); openOverlay({ mod: "space-folders", kind: "dialog", width: 480, props: { taskIn: { ...(ns ?? {}), root: true, folder: id ?? null, kind: "reply", path }, machine } }); };
    // «Раунд вариантов»: herdr-variants start, shown only once it's there.
    const variants = CAPS.variants && (machine === null || /--(machine|on)\b/.test(CAPS.variants)) ? () => { closeOverlay(overlay); openOverlay({ mod: "space-folders", kind: "dialog", width: 480, props: { variantsIn: { folder: id ?? null, path }, machine } }); } : null;
    const where = f ? path ?? "no project folder" : machine ? `ssh ${labels()[machine] ?? machine}` : null;
    const mark = (text) => div().px(3).rounded(4).border_1().border_color(t.border).font_family(settings().font_family || "JetBrains Mono").text_size(9.5).font_medium().text_color(t.muted).child(text);
    const icon = (path) => svg(path).size(14).text_color(t.foreground);
    return v_flex().id("folder-add-menu").w_full().p(5).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const k = e.key;
        if (k === "t" || k === "е") go(null, cx);
        else if ((k === "z" || k === "я") && task) task();
        else if (k === "r" || k === "к") reply();
        else if ((k === "v" || k === "м") && variants) variants();
        else if (k === "f" || k === "а") subfolder();
        else if ((k === "s" || k === "ы") && ssh) ssh();
        else if (/^[1-9]$/.test(k) && installed[Number(k) - 1]) go(installed[Number(k) - 1], cx);
      })
      .child(heading(`Чат · ${name}`, where))
      .children(installed.map((a, i) => row(`add-${a.key}`, this.agentIcon(t, a, 14), a.name, i < 9 ? String(i + 1) : "", (cx) => go(a, cx))))
      .when(!installed.length, (el) => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Не удалось проверить агентов" : "Проверяю агентов…")))
      .child(line())
      .when(Boolean(task), (el) => el.child(row("add-task", icon("mods/workspace-chrome/git-branch.svg"), "Задача", "Z", () => task())))
      .child(row("add-reply", icon("mods/workspace-chrome/file-text.svg"), "Ответ человеку", "R", () => reply()))
      .when(Boolean(variants), (el) => el.child(row("add-variants", icon("mods/workspace-chrome/layers.svg"), "Раунд вариантов", "V", () => variants())))
      .child(row("add-terminal", icon("icons/shell.svg"), "Терминал", "T", (cx) => go(null, cx)))
      .child(line())
      .child(heading(`Добавить в ${name}`))
      .child(row("add-folder", icon("mods/workspace-chrome/folder-plus.svg"), "Подпапка", "F", subfolder))
      .when(Boolean(ssh), (el) => el.child(row("add-ssh", mark("ssh"), "Машина", "S", ssh)));
  }

  // ---- added locally: the «Задача» dialog of a project's +: what to do, its repos, herdr-task start ----

  taskInit({ ns, root, folder, kind = null, path = null }, machine, overlay, cx) {
    this.tasking = { ns, root, folder, machine, overlay, clones: null, picked: new Set(), busy: false, error: null, kind, path };
    this.title = InputState.new({});
    this.title.on("change", (_e, cx) => cx.notify());
    this.title.on("submit", (_e, cx) => this.startTask(cx));
    this.desc = TextareaState.new({ rows: 5 });
    this.desc.on("change", (_e, cx) => cx.notify());
    this.title.focus();
    cx.timer.after(300, () => this.title.focus());
    if (kind === "reply") { this.tasking.clones = []; this.desc.focus(); cx.timer.after(300, () => this.desc.focus()); return; }
    // The project's repos: the namespace's clones this folder (or one in it) takes in. A world's
    // own folder takes in every clone, so its task gets none here: herdr-task guesses from the text.
    cx.spawn(async (cx) => {
      try {
        const r = await HT(["repos", "--ns", ns]);
        const clones = r.code === 0 ? JSON.parse(r.stdout) : [];
        const list = folders(machine).list, mine = new Set(folder ? [folder, ...below(list, folder)] : []);
        this.tasking.clones = root ? [] : clones.filter((c) => mine.has(deepest(list, (f) => reach(f, c.path))));
        if (this.tasking.clones.length <= 4) for (const c of this.tasking.clones) this.tasking.picked.add(c.path);
      } catch { this.tasking.clones = []; }
      cx.notify();
    });
  }

  // «Ответ человеку»: herdr-task start --kind reply where it can, else a new chat in the project asked for a draft.
  startReply(cx) {
    const k = this.tasking, text = this.desc.value().trim(), who = this.title.value().trim();
    if (k.busy) return;
    if (!text) { k.error = "Вставь сообщение, на которое нужен ответ."; cx.notify(); return; }
    k.busy = true; k.error = null; cx.notify();
    cx.spawn(async (cx) => {
      if (CAPS.reply && k.ns) {
        const title = who || text.split("\n").find((l) => l.trim()).trim().slice(0, 60);
        const r = await HT(["start", "--ns", k.ns, "--kind", "reply", "--title", title, "--desc", text], 600000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
        if (r.code === 0) { closeOverlay(k.overlay); return; }
        k.busy = false; k.error = (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop().replace(/^herdr-task: /, ""); cx.notify();
        return;
      }
      const agent = await pickAgent(k.machine, k.path);
      if (!agent) { k.busy = false; k.error = "Нет агента на этой машине."; cx.notify(); return; }
      const message = `Нужно ответить человеку${who ? ` (${who})` : ""}. Его сообщение:\n\n${text}\n\nРазберись по коду и данным и подготовь черновик ответа на 2-6 строк в моей манере: просто, по делу, со временем данных и тем, на чём основано. Ничего никуда не отправляй, только черновик.`;
      try { await newSpaceIn(k.machine, k.folder, agent, message); } finally { closeOverlay(k.overlay); }
    });
  }

  startTask(cx) {
    if (this.tasking.kind === "reply") { this.startReply(cx); return; }
    const k = this.tasking, title = this.title.value().trim();
    if (k.busy) return;
    if (!title) { k.error = "Напиши, что сделать."; cx.notify(); return; }
    const args = ["start", "--ns", k.ns, "--title", title];
    const desc = this.desc.value().trim();
    if (desc) args.push("--desc", desc);
    const repos = (k.clones ?? []).filter((c) => k.picked.has(c.path)).map((c) => c.path);
    if (repos.length) args.push("--repos", repos.join(","));
    k.busy = true; k.error = null; cx.notify();
    cx.spawn(async (cx) => {
      const r = await HT(args, 600000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (r.code === 0) { closeOverlay(k.overlay); return; }
      k.busy = false;
      k.error = (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop().replace(/^herdr-task: /, "");
      cx.notify();
    });
  }

  taskView(t) {
    const k = this.tasking, list = folders(k.machine).list, f = byId(list, k.folder), reply = k.kind === "reply";
    const name = f ? f.name : k.machine ? labels()[k.machine] ?? k.machine : "";
    const button = (id, label, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(label);
    const hint = (text, top) => (el) => el.child(div().absolute().top(top).left(10).right(10).text_size(13).text_color(t.dim).child(text));
    const chip = (c) => {
      const on = k.picked.has(c.path);
      return div().id(`task-repo-${c.name}`).h(26).px(9).flex().items_center().rounded(6).border_1().cursor_pointer()
        .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background).text_size(12).text_color(on ? t.foreground : t.muted)
        .on_click((_e, cx) => { on ? k.picked.delete(c.path) : k.picked.add(c.path); cx.notify(); })
        .child(c.name);
    };
    return v_flex().id("task-new").w_full().p(20).gap(12).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(k.overlay); cx.stop_propagation(); } })
      .child(div().text_size(15).font_semibold().child(reply ? (name ? `Ответ человеку · ${name}` : "Ответ человеку") : name ? `Задача · ${name}` : "Задача"))
      .child(div().relative().h(34).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
        .when(!this.title.value(), hint(reply ? "Кому, коротко (необязательно)" : "Что сделать, коротко", 8))
        .child(Input.new(this.title).w_full().text_size(13).text_color(t.foreground)))
      .child(div().id("task-desc").relative().rounded(8).border_1().border_color(t.input).bg(t.background).p(8).cursor_text()
        .when(!this.desc.value(), hint(reply ? "Сообщение человека, на которое нужен ответ" : "Подробнее, как промпт агенту (необязательно)", 8))
        .child(Textarea.new(this.desc).w_full().text_size(13).text_color(t.foreground)))
      .when(k.clones === null, (el) => el.child(div().text_size(12).text_color(t.dim).child("Ищу репозитории…")))
      .when(Boolean(k.clones?.length), (el) => el.child(v_flex().gap(6)
        .child(div().text_size(12).font_medium().text_color(t.muted).child("Репозитории"))
        .child(h_flex().flex_wrap().gap(6).children(k.clones.map(chip)))))
      .when(k.clones !== null && !k.clones.length && !reply, (el) => el.child(div().text_size(12).text_color(t.dim).child("Репозитории агент подберёт по задаче")))
      .when(reply, (el) => el.child(div().text_size(12).text_color(t.dim).child(CAPS.reply && k.ns ? "Задача-ответ: агент готовит черновик, ничего не отправляет" : "Новый чат в проекте: агент готовит черновик, ничего не отправляет")))
      .when(Boolean(k.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(k.error)))
      .child(h_flex().pt(4).gap(8).justify_end()
        .child(button("task-cancel", "Отмена", false, () => closeOverlay(k.overlay)))
        .child(button("task-start", k.busy ? "Запускаю…" : "Начать", true, (cx) => this.startTask(cx))));
  }

  // ---- added locally (2026-12-20, night): a project's history, a round of variants ----

  historyInit({ name, ns }, machine, overlay, cx) {
    this.history = { name, ns, machine, overlay, list: null, error: null };
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      const args = ["history", "--project", name, "--json", ...(ns && CAPS.historyNs ? ["--ns", ns] : [])];
      const r = await HT(args, 60000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (r.code === 0) { try { this.history.list = historyList(JSON.parse(r.stdout)); } catch { this.history.error = "Не разобрал ответ herdr-task history"; } }
      else this.history.error = (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop().replace(/^herdr-task: /, "");
      cx.notify();
    });
  }

  // One line per entry, newest first as herdr-task gives them; an entry with an action runs it on a click.
  historyView(t) {
    const h = this.history;
    const entry = (e, i) => {
      const text = historyLine(e), cmd = e?.action?.cmd;
      return h_flex().id(`history-${i}`).h(26).flex_none().px(8).gap(6).items_center().rounded(6).text_size(12.5).tooltip(text)
        .when(Array.isArray(cmd), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => {
          exec(cmd[0], cmd.slice(1), { on: h.machine, timeout: 60000 }).catch(() => null);
          closeOverlay(h.overlay);
        }))
        .child(div().flex_1().min_w(0).truncate().child(text));
    };
    return v_flex().id("project-history").size_full().p(16).gap(10).bg(t.popover).text_color(t.foreground)
      .track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(h.overlay); cx.stop_propagation(); } })
      .child(div().text_size(15).font_semibold().child(`История · ${h.name}`))
      .when(h.list === null && !h.error, (el) => el.child(div().text_size(12).text_color(t.dim).child("Читаю…")))
      .when(Boolean(h.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(h.error)))
      .when(Array.isArray(h.list) && !h.list.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("Пока пусто")))
      .when(Boolean(h.list?.length), (el) => el.child(v_flex().id("project-history-list").flex_1().min_h(0).overflow_y_scrollbar()
        .children(h.list.map(entry))));
  }

  // herdr-variants start's options, read from its help: what to change (--brief), how many (--n), where
  // (--repo, the project's folder), on which machine (only this computer unless it takes one).
  variantsInit({ folder, path }, machine, overlay, cx) {
    const help = CAPS.variants ?? "", opt = (...names) => names.find((n) => new RegExp(`${n}\\b`).test(help)) ?? null;
    this.variants = { folder, path, machine, overlay, busy: false, error: null,
      text: opt("--brief", "--what", "--task", "--prompt", "--title"), count: opt("--count", "--n"),
      dir: opt("--repo", "--folder", "--dir", "--cwd"), on: opt("--machine", "--on") };
    this.what = TextareaState.new({ rows: 4 });
    this.what.on("change", (_e, cx) => cx.notify());
    this.many = InputState.new({ value: "4" });
    this.handle = cx.focus_handle();
    if (!this.variants.text) { this.startVariants(cx); return; }
    this.what.focus();
    cx.timer.after(300, () => this.what.focus());
  }

  startVariants(cx) {
    const v = this.variants;
    if (v.busy) return;
    const what = this.what.value().trim();
    if (v.text && !what) { v.error = "Напиши, что меняем."; cx.notify(); return; }
    v.busy = true; v.error = null; cx.notify();
    cx.spawn(async (cx) => {
      const args = ["start"];
      const dir = v.path ? await expand(v.machine, v.path).catch(() => null) : null;
      if (v.dir && dir) args.push(v.dir, dir);
      if (v.on && v.machine) args.push(v.on, v.machine);
      if (v.text) args.push(v.text, what);
      if (v.count && /^\d+$/.test(this.many.value().trim())) args.push(v.count, this.many.value().trim());
      const r = await HV(args, 600000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (r.code === 0) { closeOverlay(v.overlay); return; }
      v.busy = false; v.error = (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").pop();
      if (!v.text) notify({ title: "Раунд вариантов не начался", body: v.error, level: "warning", timeout: 12000 });
      cx.notify();
    });
  }

  variantsView(t) {
    const v = this.variants, f = byId(folders(v.machine).list, v.folder);
    const button = (id, label, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(label);
    return v_flex().id("variants-new").w_full().p(20).gap(12).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(v.overlay); cx.stop_propagation(); } })
      .child(div().text_size(15).font_semibold().child(f ? `Раунд вариантов · ${f.name}` : "Раунд вариантов"))
      .when(!v.text, (el) => el.child(div().text_size(12).text_color(v.error ? t.ansi1 : t.dim).child(v.error ?? "Запускаю…")))
      .when(Boolean(v.text), (el) => el
        .child(div().id("variants-what").relative().rounded(8).border_1().border_color(t.input).bg(t.background).p(8).cursor_text()
          .when(!this.what.value(), (x) => x.child(div().absolute().top(8).left(10).right(10).text_size(13).text_color(t.dim).child("Что меняем")))
          .child(Textarea.new(this.what).w_full().text_size(13).text_color(t.foreground)))
        .when(Boolean(v.count), (x) => x.child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted).child("Вариантов")
          .child(div().w(48).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.background)
            .child(Input.new(this.many).w_full().text_size(12.5).text_color(t.foreground)))))
        .when(Boolean(v.error), (x) => x.child(div().text_size(12).text_color(t.ansi1).child(v.error)))
        .child(h_flex().pt(4).gap(8).justify_end()
          .child(button("variants-cancel", "Отмена", false, () => closeOverlay(v.overlay)))
          .child(button("variants-start", v.busy ? "Запускаю…" : "Начать", true, (cx) => this.startVariants(cx)))));
  }

  folderMenuView(t) {
    const { id, machine, overlay } = this.folderMenu;
    const item = (key, label, action) => div().id(key).h(30).px(10).flex().items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => { closeOverlay(overlay); action(); }).child(label);
    const current = folders(machine).list.find((x) => x.id === id)?.color ?? null;
    const swatch = (color) => div().id(`folder-color-${color ?? "grey"}`).size(20).flex_none().rounded(10).cursor_pointer()
      .bg(color ? MARK[color] : t.dim).border_2().border_color(color === current ? t.foreground : t.popover)
      .hover((s) => s.border_color(t.muted)).on_click(() => { this.paint(machine, id, color); closeOverlay(overlay); });
    return v_flex().id("folder-menu").size_full().p(5).gap(1).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(h_flex().px(8).pt(6).pb(8).gap(6).items_center().children([null, ...Object.keys(MARK)].map(swatch)))
      // Not item(): closing first would cancel newSpaceIn while it awaits the machine's home.
      .child(div().id("folder-space").h(30).px(10).flex().items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).child("New space here")
        .on_click((_e, cx) => cx.spawn(async () => { try { await newSpaceIn(machine, id); } finally { closeOverlay(overlay); } })))
      .child(item("folder-sub", "New subfolder…", () => this.newFolder(machine, id)))
      .when(machine === null, (el) => el.child(item("folder-ssh", "Add machine here…", () => addMachine(id))))
      .child(item("folder-edit", "Edit folder…", () => openOverlay({ mod: "space-folders", kind: "dialog", width: 460, props: { edit: id, machine } })))
      // What was in it, folders and spaces, goes to the folder it was in (at the top: spaces back to the rules).
      .child(item("folder-delete", "Delete folder", () => {
        const f = folders(machine), gone = byId(f.list, id), up = gone ? parentOf(f.list, gone) : null;
        const list = f.list.filter((x) => x.id !== id).map((x) => x.parent === id ? { ...x, parent: up } : x);
        const of = Object.fromEntries(Object.entries(f.of).flatMap(([k, v]) => v !== id ? [[k, v]] : up ? [[k, up]] : []));
        saveFolders(machine, { list, of });
      }));
  }

  // A machine's label, typed in its row: Enter or a click away keeps it, Esc drops it,
  // an empty one goes back to the machine's name.
  startLabel(m, cx) {
    if (this.labeling?.m === m) return;
    const input = InputState.new({ value: labels()[m] ?? m, placeholder: m });
    this.labeling = { m, input };
    input.on("submit", (_e, cx) => this.endLabel(true, cx));
    input.on("blur", (_e, cx) => this.endLabel(true, cx));
    input.set_selected_range({ start: 0, end: input.value().length });
    input.focus();
    // Opened from a menu, the popup closing takes the keyboard back first.
    cx.timer?.after?.(150, () => { if (this.labeling?.input === input) input.focus(); });
    cx.notify();
  }

  endLabel(keep, cx) {
    const l = this.labeling;
    if (!l) return;
    this.labeling = null;
    if (keep) saveLabel(l.m, l.input.value().trim());
    cx.notify();
  }

  // A machine's right-click menu (menu-plus): its shell's terminal IDs, its address, a new
  // space there, rename.
  machineMenu(m, shell) {
    const tabs = new Set((shell?.tabs ?? []).map((c) => c.id));
    const terminals = shell ? panes().filter((p) => tabs.has(p.tab) && p.terminal).map((p) => p.terminal) : [];
    const host = this.hosts[m] || this.machines.find((k) => k.name === m)?.target || m;
    openOverlay({ mod: "menu-plus", kind: "popup", width: 260, height: 160 + terminals.length * 31, props: { tab: "machine", target: { machine: m, host, terminals } } });
  }

  // A machine's plain space (see plain): the one in front if several.
  shellOf(m, ps) {
    const all = spaces().filter((s) => s.machine === m && plain(s, ps));
    return all.find((s) => s.active) ?? all[0] ?? null;
  }

  editView(t) {
    const { machine, overlay, parent, fresh } = this.editing;
    const list = folders(machine).list, up = byId(list, parent), inherited = up ? pathOf(list, up) : null;
    const button = (key, label, primary, action) => h_flex().id(key).h(32).px(14).flex_none().items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action).child(label);
    const field = (label, input, hint, extra = null) => v_flex().gap(6)
      .child(div().text_size(12).font_medium().text_color(t.muted).child(label))
      .child(h_flex().gap(8)
        .child(div().flex_1().min_w(0).h(34).px(10).flex().items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
          .child(Input.new(input).w_full().text_size(13).text_color(t.foreground)))
        .when(Boolean(extra), (el) => el.child(extra)))
      .when(Boolean(hint), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(hint)));
    return v_flex().id("folder-edit").w_full().p(20).gap(16).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .child(div().text_size(15).font_semibold().child(fresh ? (up ? `New folder in ${up.name}` : "New folder") : "Edit folder"))
      .child(field("Name", this.name, null))
      .child(field("Project folder", this.path,
        `Its + opens a terminal or an agent here, and spaces working here go in this folder.${inherited ? ` Empty: ${inherited}, as ${up.name}.` : ""}`,
        machine ? null : button("folder-choose", "Choose…", false, (_e, cx) => this.choose(cx))))
      .when(this.more, (el) => el.child(field("Collect spaces from", this.match,
        "Spaces working in these folders go in this one, instead of the project folder. Comma-separated: a folder name like wbso-ai, a path like ~/code/client-*, or a machine's name.")))
      .when(!this.more, (el) => el.child(div().id("folder-more").text_size(11.5).text_color(t.dim).cursor_pointer()
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.more = true; cx.notify(); })
        .child("Collect spaces from other places too…")))
      .child(h_flex().pt(4).gap(8).justify_end()
        .child(button("folder-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(button("folder-save", "Save", true, () => this.saveFolder())));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    // Hidden worlds' spaces too: publish places them all; render leaves the hidden ones out (see spaceHidden).
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null })).filter((r) => this.shown.has(r.w.id));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    return out;
  }

  // Added locally: ↻ on a machine's header. Checks ssh first, so an unreachable machine says why,
  // then has hc reconnect at once instead of waiting for its next retry.
  reconnect(m, cx) {
    this.reconnecting ??= new Set();
    if (this.reconnecting.has(m)) return;
    this.reconnecting.add(m); cx.notify();
    const target = this.machines.find((k) => k.name === m)?.target ?? m;
    cx.spawn(async (cx) => {
      try {
        const probe = await exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=6", target, "true"], { timeout: 15000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
        if (probe.code !== 0) {
          const why = (probe.stderr || "").trim().split("\n").pop() || "no answer";
          reportError(m, target, `${m}: not responding`, `${(probe.stderr || "").trim() || why}\nAsleep, no network, another Wi-Fi or a new address (~/.ssh/config).`);
        } else {
          // Any command there makes hc connect now; a password or code needs a terminal for the person.
          const r = await hc(["exec", "--on", m, "true"]).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
          if (r.code === 0) notify({ title: `${m}: connected`, level: "info", timeout: 4000 });
          else if (this.machines.find((k) => k.name === m)?.state === "needs_login") run("tab.new", { space: spaces().find((s) => !s.machine)?.id, name: `login ${m}`, argv: ["hc", "machine", "login", m] });
          else reportError(m, target, `${m}: ssh works, but hc did not connect`, (r.stderr || r.stdout || "").trim());
          const ls = await hc(["machine", "ls", "--json"]).catch(() => null);
          if (ls?.code === 0) this.machines = (JSON.parse(ls.stdout).machines ?? []).filter((k) => !k.temporary);
        }
      } finally { this.reconnecting.delete(m); cx.notify(); }
    });
  }

  // Whether a machine's spaces are still coming in.
  machineLoading(m) {
    const layout = machines().find(k => k.name === m)?.layout;
    return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
      || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
  }

  loadingRow(m, t, collapsed) {
    return div().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(14).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
  }

  // Which folder each space shows under, for other mods (agents-plus groups agents by it):
  // shared "space-folders.placed" = { groups: [{ id, name, color, machine, folder, parent, depth, world }], of: { spaceId: groupId } }.
  // Every folder is a group of its own, in the sidebar's order, with the group it's in
  // (`parent`, null at the top) and how deep (`depth`, 0 at the top). A space of another machine goes to the folder here that takes that machine
  // in, else to that machine's own folder, else under the machine's name. `machine` and `folder`
  // say where a space dropped on the group goes (a space of that machine only; folder null: out
  // of its folder); a folder here that takes in another machine takes no drops for it.
  // Spaces in no folder are left out of `of`. A group's `world` (2026-12-24): a folder here its top folder's `world`;
  // a machine's group and its folders the machine's name. Every space is placed, a hidden world's too, so other
  // mods can tell where it lives; returns what it published.
  publish(rows = this.ordered()) {
    const ps = panes();
    const groups = [], of = {};
    const group = (id, name, color, machine, folder, parent = null, depth = 0, world = machine ?? null) => {
      if (!groups.some((g) => g.id === id)) groups.push({ id, name, color: color ?? null, machine: machine ?? null, folder: folder ?? null, parent, depth, world });
      return id;
    };
    const local = folders(null).list;
    for (const f of treeOrder(local)) group(f.id, f.name, f.color, null, f.id, parentOf(local, f), depthOf(local, f.id), worldOf(local, f.id));
    const place = (mine, list, host) => {
      let parent = null;
      for (const r of mine) {
        if (!r.tree) parent = folderOf(r.w, list, ps);
        const own = parent && list.list.find((f) => f.id === parent);
        const id = host ? host(own) : own ? own.id : null;
        if (id) of[r.w.id] = id;
      }
    };
    place(rows.filter((r) => !r.w.machine), folders(null), null);
    const remote = [...new Set(rows.map((r) => r.w.machine).filter(Boolean))].sort();
    for (const m of remote) {
      const mine = rows.filter((r) => r.w.machine === m);
      const housed = machineFolder(m, mine, ps);
      const theirs = folders(m).list;
      // Added locally: a machine's own folders (its projects) go under a group named after the
      // machine, as the sidebar shows them under its node.
      if (!housed && theirs.length) {
        group(`machine:${m}`, labels()[m] ?? m, null, m, null);
        for (const f of treeOrder(theirs)) {
          const up = parentOf(theirs, f);
          group(`${m}/${f.id}`, f.name, f.color, m, f.id, up ? `${m}/${up}` : `machine:${m}`, depthOf(theirs, f.id) + 1);
        }
      }
      place(mine, folders(m), (own) => housed ?? (own ? `${m}/${own.id}` : group(`machine:${m}`, labels()[m] ?? m, null, m, null)));
    }
    const next = { groups, of };
    if (JSON.stringify(next) !== JSON.stringify(shared("space-folders.placed") ?? null)) setShared("space-folders.placed", next);
    return next;
  }

  // The rows, under a header per machine once one isn't this computer. A
  // machine a folder here takes in shows in that folder instead. `seen`
  // collects the spaces in this order (see foldered). `every`: the spaces hidden ones included, for which folder
  // here takes a machine in; a machine taken in by a folder of a hidden world goes with it.
  grouped(t, collapsed, seen = [], rows = this.ordered(), every = rows) {
    const ps = panes();
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name)])].filter((m) => !hiddenOn(m)).sort();
    const guests = remote.map((m) => {
      const mine = rows.filter((r) => r.w.machine === m);
      return { m, rows: mine, folder: machineFolder(m, every.filter((r) => r.w.machine === m), ps) };
    }).filter((g) => !folderHidden(g.folder));
    const housed = guests.filter((g) => g.folder);
    const loose = guests.filter((g) => !g.folder);
    const local = rows.filter((r) => !r.w.machine);
    if (!loose.length) {
      return this.machineLoading(null) && !local.length && !housed.length ? [this.loadingRow(null, t, collapsed)] : this.foldered(local, null, t, collapsed, { guests: housed, seen });
    }
    // Added locally: the machines no folder takes in come first, each a node of the tree at the top,
    // then this computer's folders (their headings) and spaces.
    return [
      ...loose.flatMap((g) => this.machineNode(g, 0, t, collapsed, { seen })),
      ...this.foldered(local, null, t, collapsed, { guests: housed, seen }),
    ];
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex().flex_none().max_w(150).ml(6).gap(5).items_center().text_size(12).text_color(t.muted)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree, folder, level }, t) {
    const on = w.active, L = this.look, task = TASKS.get(w.id);
    // A task's or a worktree's second line (ahead/behind main, MR, whose move); its age goes right of the name.
    const second = this.secondLine(w, tree, t, this.panesNow, level);
    const icon = task ? svg(`${ICONS}/git-pull-request.svg`).size(14).text_color(this.taskTone(t, w))
      : g ? svg(`${ICONS}/git-fork.svg`).size(14).text_color(t.muted) : svg(`${ICONS}/square-terminal.svg`).size(14).text_color(t.muted);
    const age = second ? this.age(w, g) : "";
    // The branch chip (added 2026-12-21): a repo's row, a worktree's, a task's (its first worktree); never a hidden world's.
    const chipGit = hiddenOn(w.machine) ? null : this.git[gitKey(w, this.panesNow ?? panes())] ?? g ?? null;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .h(23 + (second ? 16 : 0))
      .flex_none()
      .justify_center()
      .when(on, (el) => el.bg(L.sel))
      .when(!on, (el) => el.hover((s) => s.bg(L.hov)))
      .children(this.guides(level))
      .when(this.pressed === i && this.over !== i, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === i && this.pressed !== i, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.pressed < i, line => line.bottom(0))
          .when(this.pressed > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = i;
        this.over = i;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null && this.overFolder === "out") { this.overFolder = null; cx.notify(); }
        const source = spaces()[this.pressed];
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? i : null;
        if (this.pressed !== null && (this.over !== over || this.overFolder !== null)) {
          this.over = over;
          this.overFolder = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        // Dropped on a space: it goes to that place, and into that space's folder.
        if (from !== null && over === i && from !== i) { this.drop(from, folder); run("space.move", { id: spaces()[from].id, index: i + 1 }); }
        else if (from === i) openSpace(w.id);
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      // A task's row opens its card after a short rest of the pointer (see tickCard).
      .when(Boolean(task), (el) => el.on_hover((h) => this.hoverCard(w.id, h)))
      // Variant A's row: chevron (opens it on its terminals), its icon (a merge request for a task, a fork for a
      // repo, a terminal), the name, then the age (a task) or git's ↑↓ and branch; folded, its agents' marks.
      .child(
        h_flex()
          .h(23)
          .flex_none()
          .pl(indent(level))
          .pr(10)
          .items_center()
          .text_size(13)
          .child(this.spaceChevron(w, t))
          .child(this.iconSlot(icon))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(w.name))
          .when(Boolean(age), (el) => el.child(div().flex_none().ml(6).text_size(12).text_color(t.muted).child(age)))
          .when(Boolean(chipGit), (el) => el.child(this.branchChip(w, chipGit, t)))
          .when(Boolean(g) && !second && !chipGit, (el) => el.child(this.gitTail(g, tree, w.name, t)))
          .when(this.spaceShut.has(w.id), (el) => el.child(div().flex_none().ml(6).child(this.capped(t, [w.id])))),
      )
      .when(Boolean(second), (el) => el.child(second))
      // The card, anchored at the row's right edge (the sidebar's), drawn over the centre.
      .when(Boolean(task) && this.card.id === w.id, (el) => el.child(Popup.new(`card-pop-${w.id}`, div().size(1)).absolute().top(0).right(0)
        .anchor("top_left").content(this.cardView(w, t))))
      .when(Boolean(chipGit) && this.gcard.id === w.id, (el) => el.child(Popup.new(`chip-pop-${w.id}`, div().size(1)).absolute().top(0).right(0)
        .anchor("top_left").content(this.chipCard(w, chipGit, t))));
  }

  compact({ w, i }, t) {
    return h_flex()
      .id(`space-${w.id}`)
      .h(26)
      .flex_none()
      .justify_center()
      .gap(4)
      .when(w.active, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => openSpace(w.id))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().text_color(tone(t, w.status)).child(glyph(w.status)));
  }

  // ---- modes (added 2026-12-24): the slide-in on a mode switch, the two-finger swipe between modes ----

  // The modes in their order, those hidden by ⌘⌥0 left out, and where the current one is.
  modeOrder() {
    const list = (shared("modes.list") ?? []).filter((m) => !m.hidden);
    return { list, at: list.findIndex((m) => m.id === shared("mode")) };
  }

  // A trackpad gesture over the sidebar, decided on its first events: mostly sideways (|dx| > 1.5·|dy|), the content
  // follows the fingers (at the first or last mode it gives at most 24 px) and on release goes on to the next mode
  // (swiped left) or the previous one, or eases back; anything else is the list's own scrolling, untouched. A mouse
  // wheel (no "started") is never a swipe. Without modes (shared `mode` unset) nothing happens.
  wheel(e, cx) {
    const now = Date.now(), dx = e.delta?.x ?? 0, dy = e.delta?.y ?? 0, phase = e.touch_phase;
    // The rows' wrapper and the root both hear an event the list lets through: it counts once.
    const sig = `${phase}|${dx}|${dy}|${e.position?.x}|${e.position?.y}`;
    if (this.wheelSig === sig && now - this.wheelAt < 5) return;
    this.wheelSig = sig;
    this.wheelAt = now;
    if (!shared("mode")) { this.swipe = null; return; }
    if (phase === "started") this.swipe = { dir: null, dx: 0, dy: 0, raw: 0, v: 0, peak: 0, last: now };
    const g = this.swipe;
    if (!g) {
      // The momentum tail of a swipe that has ended: swallowed while it lasts.
      if (now < (this.quietUntil ?? 0) && Math.abs(dx) > Math.abs(dy)) { this.quietUntil = now + 150; cx.stop_propagation(); }
      return;
    }
    if (phase === "ended" || phase === "cancelled") { if (g.dir === "h") cx.stop_propagation(); this.swipeEnd(cx); return; }
    g.dx += dx;
    g.dy += dy;
    if (!g.dir) {
      if (Math.abs(g.dx) + Math.abs(g.dy) < 6) return;
      g.dir = Math.abs(g.dx) > 1.5 * Math.abs(g.dy) ? "h" : "v";
      g.raw = g.dx - dx;
    }
    if (g.dir !== "h") return;
    cx.stop_propagation();
    const dt = now - g.last;
    g.last = now;
    g.raw += dx;
    if (dt > 0 && dt < 100) {
      const inst = dx / dt;
      g.v = 0.6 * inst + 0.4 * g.v;
      if (Math.sign(g.v) === Math.sign(g.raw)) g.peak = Math.max(g.peak, Math.abs(g.v));
      else if (Math.abs(g.v) > 0.3) g.peak = 0;
    }
    // The content stays put while the fingers move (2026-12-25: no sliding pages); only the distance counts.
    // Fingers that left the sidebar send no "ended" here: a gesture quiet for a while ends anyway.
    cx.timer.after(400, (cx) => { if (this.swipe === g && Date.now() - g.last >= 390) this.swipeEnd(cx); });
  }

  // The end of a sideways swipe: past 35% of the width or a fast flick, the next or previous mode (its slide-in comes
  // with mode.switch, from where the content is now); else back to its place.
  swipeEnd(cx) {
    const g = this.swipe;
    this.swipe = null;
    if (!g || g.dir !== "h") return;
    this.quietUntil = Date.now() + 200;
    const W = this.sideW || 300, { list, at } = this.modeOrder(), off = Math.max(-W, Math.min(W, g.raw));
    const dir = g.raw < 0 ? 1 : -1, nb = at >= 0 && list[at + dir];
    const flick = g.peak >= 1.2 && Math.abs(off) >= 40;
    if (nb && (Math.abs(off) > 0.35 * W || flick)) {
      const from = (this.swipeFrom = { off });
      run(dir > 0 ? "modes.next" : "modes.prev");
      // No switch came (the modes mod away): back to its place.
      cx.timer.after(800, (cx) => { if (this.swipeFrom === from) { this.swipeFrom = null; this.settle(cx); } });
      return;
    }
    this.settle(cx);
  }

  settle(cx) {
    this.slideX = 0;
    this.slideO = 1;
    this.slideMs = 120;
    cx.notify();
  }

  // A mode switch (shared `mode.switch`, n counting them): the content shows under a new element id, a little faded,
  // and fades in to full in 120 ms.
  slideIn(cx) {
    const sw = shared("mode.switch");
    if (!sw || sw.n === this.slideN) return;
    this.slideN = sw.n;
    const from = this.swipeFrom;
    this.swipeFrom = null;
    this.swipe = null;
    if (!shared("mode")) { this.slideX = 0; this.slideO = 1; this.slideMs = 0; return; }
    // No sliding (2026-12-25): the new mode's content just appears, fading in from 0.7 in 120 ms.
    this.slideX = 0;
    this.slideO = 0.7;
    this.slideMs = 0;
    cx.timer.after(16, (cx) => this.settle(cx));
  }

  render(cx) {
    const t = theme();
    if (this.folderMenu) return this.folderMenuView(t);
    if (this.adding) return this.addMenuView(t);
    if (this.tasking) return this.taskView(t);
    if (this.history) return this.historyView(t);
    if (this.variants) return this.variantsView(t);
    if (this.editing) return this.editView(t);
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    // While a space in a folder is dragged (or an agent's, from agents-plus), a place to drop
    // it out of the folder; for a folder in a folder, out of that one.
    const agent = carried();
    const dragged = this.pressed !== null ? spaces()[this.pressed] : agent ? spaces().find((s) => s.id === agent.space) : null;
    const inner = this.moving && this.overMove?.id !== this.moving.id && byId(folders(this.moving.machine).list, this.moving.id);
    const lifting = Boolean(inner && parentOf(folders(this.moving.machine).list, inner));
    const leaving = lifting || Boolean(dragged && folderOf(dragged, folders(dragged.machine ?? null), panes()));
    this.agentShown = Boolean(agent);
    const button = (id, icon, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .on_click(action).when(true, (el) => this.lit(el, id, icon, 14, t));
    this.live = new Map();
    this.agentsIn = new Map();
    this.panesNow = panes();
    const terms = terminals(), listed = new Set();
    this.errored = new Set(terms.filter((k) => k.status === "error").map((k) => k.address));
    for (const a of agents()) {
      listed.add(a.address);
      this.agentsIn.set(a.space, [...(this.agentsIn.get(a.space) ?? []), a]);
      if (!RANK[a.status]) continue;
      this.live.set(a.space, [...(this.live.get(a.space) ?? []), a].sort((x, y) => RANK[y.status] - RANK[x.status]));
    }
    // Live sub-agents that have no pane of their own, by their parent agent.
    this.kids = new Map();
    for (const k of terms) if (k.parent && k.state === "live" && !listed.has(k.address)) this.kids.set(k.parent, [...(this.kids.get(k.parent) ?? []), k]);
    // Added locally: which folder here takes in each machine (for search), what the search line finds.
    // Variant A's tints: hover and the selected block, guide lines, the line between groups.
    this.look = { hov: tint(t.hover, "80"), sel: tint(t.hover, "c0"), guide: tint(t.border, "a0"), line: tint(t.border, "80"), soft: tint(t.border, "70") };
    this.groups = 0;
    // Every space is placed (publish), then the ones of hidden worlds are left out of all the sidebar shows and finds.
    const ps = this.panesNow, every = this.ordered(), placed = this.publish(every);
    const all = every.filter((r) => !spaceHidden(r.w, placed));
    this.housing = new Map();
    for (const m of new Set(every.map((r) => r.w.machine).filter(Boolean))) this.housing.set(m, machineFolder(m, every.filter((r) => r.w.machine === m), ps));
    const typed = this.query.value(), q = collapsed ? "" : typed.trim().toLowerCase();
    const found = q ? this.searchHits(all, ps, q) : null;
    this.hits = found?.hits ?? null;
    this.hitAgent = found?.agent ?? null;
    const seen = [], rows = this.grouped(t, collapsed, seen, all, every);
    this.seen = seen;
    // Variant A's search line «Search… ⌘K» on top of the panel: it filters the tree, ⌘K brings it up.
    const search = h_flex().id("space-search").mx(6).mt(6).h(28).flex_none().px(8).gap(7).items_center().rounded(6)
      .border_1().border_color(this.searching ? t.accent : t.chrome).bg(this.searching ? t.background : t.chrome).cursor_text()
      .hover((st) => st.bg(this.searching ? t.background : this.look.sel))
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.query.set_value("");
        this.envKey = null;
        this.query.blur();
        cx.notify();
      })
      .child(svg(`${ICONS}/search.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().relative().flex_1().min_w(0).h_full()
        .when(!typed, (el) => el.child(h_flex().absolute().top(0).bottom(0).left(0).right(0).items_center()
          .child(div().text_size(13).text_color(t.dim).child("Search…"))))
        .child(Input.new(this.query).size_full().text_size(13).text_color(t.foreground)))
      .when(!typed, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child("⌘K")))
      .when(Boolean(typed), (el) => el.child(div().id("space-search-clear").flex_none().size(18).flex().items_center().justify_center().rounded(4)
        .cursor_pointer().hover((st) => st.bg(this.look.sel))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.query.set_value(""); this.envKey = null; cx.notify(); })
        .child(svg("mods/workspace-chrome/x.svg").size(11).text_color(t.dim))));
    const nothing = this.hits && !this.hits.size;
    // Modes (2026-12-24): everything below fades in on a mode switch; a sideways two-finger swipe switches modes.
    this.slideIn(cx);
    const swipe = (e, cx) => this.wheel(e, cx), motion = { duration: this.slideMs ?? 0, easing: "ease-out" };
    return v_flex().id("spaces-root").size_full().min_h(0).bg(t.background).overflow_hidden()
      .on_size_change((size) => { this.sideW = size.width; })
      .on_scroll_wheel(swipe)
      .child(v_flex().id(`mode-slide-${this.slideN ?? 0}`).relative().left(this.slideX ?? 0).opacity(this.slideO ?? 1)
      .transition("left", motion).transition("opacity", motion)
      .size_full().min_h(0).text_size(13)
      .when(!collapsed, (el) => el.child(search))
      .child(h_flex().h(36).flex_none().when(!collapsed, (el) => el.pl(14)).pr(6).gap(2).items_center().text_color(t.foreground)
        .when(collapsed, (el) => el.justify_center())
        .when(!collapsed, (el) => el.child(div().flex_1().font_semibold().child("Spaces")))
        .when(!collapsed, (el) => el.child(div().id("machine-add").h(26).px(6).flex_none().flex().items_center().rounded(6)
          .font_family(settings().font_family || "JetBrains Mono").text_size(10.5).text_color(t.muted)
          .cursor_pointer().hover((st) => st.bg(this.look.sel).text_color(t.foreground)).tooltip("Add machine")
          .on_click(() => run("mod.open", { name: "machine-add-plus" })).child("+ssh")))
        .when(!collapsed, (el) => el.child(button("folder-new", "folder-plus", () => this.newFolder(null)).tooltip("New folder")))
        .child(button("space-new", "plus", () => newSpaceIn(undefined, null)).tooltip("New space")))
      // An id, so the list keeps where it's scrolled to (without one it doesn't scroll at all).
      .child(v_flex().id("spaces-list").flex_1().min_h(0).pb(14).overflow_y_scrollbar().mode("always")
        // Released anywhere but on a space or a folder: out of its folder. A folder or an
        // agent only on the place for that (an agent dropped elsewhere stays where it is).
        .on_mouse_up("left", (_e, cx) => {
          const out = this.overFolder === "out";
          if (this.pressed !== null) this.drop(this.pressed, null);
          else if (agent) {
            const i = spaces().findIndex((s) => s.id === agent.space);
            if (out && i >= 0) this.drop(i, null);
            setShared("agents.drag", null);
          } else if (this.moving && out) this.moveFolder(this.moving.machine, this.moving.id, null, "out");
          this.pressed = null; this.over = null; this.overFolder = null; this.moving = null; this.overMove = null;
          cx.notify();
        })
        // A press here ends an agent's drag that was let go of somewhere else.
        .on_mouse_down("left", () => { if (carried()) setShared("agents.drag", null); })
        // An agent's drag from agents-plus starts or ends: draw again for the place to take it out.
        .on_mouse_move((_e, cx) => { if (Boolean(carried()) !== this.agentShown) cx.notify(); })
        // The rows in one wrapper that hears a swipe before the list's own scrolling does.
        .child(v_flex().flex_none().on_scroll_wheel(swipe)
        .when(Boolean(q), (el) => el.children(this.keyRow(t)))
        .when(Boolean(q) && this.alert?.text === typed.trim(), (el) => el.children(this.alertRow(t)))
        .children(rows)
        .when(Boolean(nothing) && this.alert?.text !== typed.trim(), (el) => el.child(div().h(26).flex_none().px(14).flex().items_center().text_size(12).text_color(t.dim).child("Ничего не нашлось")))
        .when(leaving && !collapsed, el => el.child(div().id("folder-out").mx(8).mt(6).h(34).flex_none().flex().items_center().justify_center()
          .rounded(8).border_1().border_dashed().border_color(this.overFolder === "out" ? t.accent : t.border)
          .text_size(12).text_color(this.overFolder === "out" ? t.foreground : t.dim)
          .on_mouse_move((_e, cx) => { if (this.overFolder !== "out") { this.overFolder = "out"; this.over = null; this.overMove = null; cx.notify(); } })
          .child("Drop here to take it out of its folder"))))));
  }
}
