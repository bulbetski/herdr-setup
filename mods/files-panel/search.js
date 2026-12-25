// What the Files panel reads from the focused space's folder, on its machine (exec { on }): the docs at its
// top (and in context/), every file name (git ls-files, else find), and text (rg --json, else git grep, else grep).
// Each helper is one `sh -c` run there; the folder and the query go in as arguments, never into the script text.
import { exec, spaces, focused, readTextFile } from "herdr";

export const SKIP = new Set(["node_modules", ".git", "vendor"]);
export const MAX_FILES = 50000;     // names kept per folder
export const MAX_LINES = 2000;      // text hits read per search
export const MAX_COL = 300;         // a hit's line is cut to this many characters

/** The focused space's folder and machine: { root, on, space } or null. */
export function where() {
  const s = spaces().find((x) => x.active);
  if (!s) return null;
  const root = (s.folder || focused()?.cwd || "").replace(/\/+$/, "");
  if (!root) return null;
  return { root, on: s.machine ?? null, space: s };
}

export const ctxKey = (c) => (c ? `${c.on ?? ""}|${c.root}` : "");

/** /home/<user>/x and /Users/<user>/x as ~/x, for showing. */
export const tilde = (p) => String(p ?? "").replace(/^\/(home|Users)\/[^/]+(?=\/|$)/, "~");

const run = (script, args, on, timeout = 20000) => exec("sh", ["-c", script, "sh", ...args], { on: on ?? null, timeout });

// Top-level Markdown files (a link to another one is left out) and the files of context/ (two levels).
const DOCS = `cd "$1" || exit 1
for f in *.md *.MD *.markdown; do
  [ -f "$f" ] || continue
  if [ -L "$f" ]; then printf 'L\\t%s\\t%s\\n' "$f" "$(readlink "$f")"; else printf 'F\\t%s\\n' "$f"; fi
done
if [ -d context ]; then
  find context -maxdepth 2 \\( -type f -o -type l \\) \\( -name '*.md' -o -name '*.markdown' -o -name '*.txt' -o -name '*.yaml' -o -name '*.yml' \\) 2>/dev/null | sort | head -n 60 | while IFS= read -r f; do printf 'C\\t%s\\n' "$f"; done
fi`;

/** The folder's docs: { top: [rel], context: [rel] }, task docs first (TASK.md, *-qa.md, AGENTS.md). */
export async function listDocs(c) {
  const r = await run(DOCS, [c.root], c.on, 15000);
  if (r.code !== 0 && !r.stdout) throw new Error((r.stderr || "no folder").trim());
  const files = [], links = [], context = [];
  for (const line of r.stdout.split("\n")) {
    const [k, a, b] = line.split("\t");
    if (k === "F") files.push(a);
    else if (k === "L") links.push([a, b]);
    else if (k === "C" && a) context.push(a);
  }
  // A link to a file already listed (CLAUDE.md -> AGENTS.md) is the same doc.
  for (const [a, b] of links) if (!files.includes(String(b ?? "").replace(/^\.\//, ""))) files.push(a);
  const rank = (f) => (/^task\.md$/i.test(f) ? 0 : /-qa\.md$/i.test(f) ? 1 : /^agents\.md$/i.test(f) ? 2 : /^readme/i.test(f) ? 3 : 4);
  files.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
  const md = (f) => (/\.(md|markdown)$/i.test(f) ? 0 : 1);
  context.sort((x, y) => md(x) - md(y) || x.split("/").length - y.split("/").length || x.localeCompare(y));
  return { top: files, context };
}

const LIST = `cd "$1" || exit 1
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo '#git'; git ls-files --cached --others --exclude-standard 2>/dev/null
else
  echo '#find'; find . \\( -name node_modules -o -name .git -o -name vendor \\) -prune -o -type f -print 2>/dev/null | sed 's|^\\./||'
fi | head -n ${MAX_FILES + 1}`;

/** Every file name under the folder, relative: { files, tool }. */
export async function listFiles(c) {
  const r = await run(LIST, [c.root], c.on, 30000);
  const lines = r.stdout.split("\n").filter(Boolean);
  const tool = lines[0]?.startsWith("#") ? lines.shift().slice(1) : "find";
  const files = lines.filter((p) => !p.split("/").some((s) => SKIP.has(s)));
  if (!files.length && r.code !== 0) throw new Error((r.stderr || "no folder").trim());
  return { files, tool };
}

/** File names matching q: the name first (its start, then anywhere), then the path. */
export function matchNames(files, q, max) {
  const lq = q.toLowerCase(), out = [[], [], []];
  for (const p of files) {
    const name = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
    const k = name.startsWith(lq) ? 0 : name.includes(lq) ? 1 : p.toLowerCase().includes(lq) ? 2 : -1;
    if (k >= 0) out[k].push(p);
  }
  const all = out.flatMap((b) => b.sort((x, y) => x.length - y.length || x.localeCompare(y)));
  return { names: all.slice(0, max), total: all.length };
}

// rg when it is there; else git grep in a repo; else grep -r. A fixed string, case-insensitive while q is lowercase.
const GREP = `cd "$1" || exit 1
q="$2"; ic="$3"
if command -v rg >/dev/null 2>&1; then
  echo '#rg'; rg --json -F $ic --max-count 50 --max-columns ${MAX_COL * 2} -g '!node_modules' -g '!vendor' -g '!.git' -e "$q" . 2>/dev/null
elif git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo '#git'; git grep -n -I -F $ic --untracked -e "$q" -- . ':!vendor' ':!node_modules' 2>/dev/null
else
  echo '#grep'; grep -rnI -F $ic -m 50 --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=vendor -e "$q" . 2>/dev/null
fi | head -n ${MAX_LINES + 1}`;

/** Text hits: { files: [{ path, hits: [{ ln, text }] }], total, cut, tool }. */
export async function grep(c, q) {
  const ic = q === q.toLowerCase() ? "-i" : "";
  const r = await run(GREP, [c.root, q, ic], c.on, 30000);
  const lines = r.stdout.split("\n");
  const tool = lines[0]?.startsWith("#") ? lines.shift().slice(1) : "grep";
  const by = new Map();
  let total = 0;
  const add = (path, ln, text) => {
    path = path.replace(/^\.\//, "");
    if (path.split("/").some((s) => SKIP.has(s))) return;
    let f = by.get(path);
    if (!f) by.set(path, (f = { path, hits: [] }));
    f.hits.push({ ln, text: text.replace(/\r?\n$/, "").slice(0, MAX_COL) });
    total++;
  };
  for (const line of lines) {
    if (!line) continue;
    if (tool === "rg") {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.type !== "match") continue;
      const d = m.data, text = d.lines?.text ?? "";
      if (d.path?.text) add(d.path.text, d.line_number, text);
    } else {
      const m = /^(.*?):(\d+):(.*)$/.exec(line);
      if (m) add(m[1], Number(m[2]), m[3]);
    }
  }
  // Code before notes, hidden folders last; inside, by path.
  const files = [...by.values()].sort((a, b) => (a.path.startsWith(".") - b.path.startsWith(".")) || a.path.localeCompare(b.path));
  return { files, total, cut: lines.length > MAX_LINES, tool };
}

/** A file's text for the preview (null when it can't be read). */
export async function readFile(c, rel) {
  try { return await readTextFile(`${c.root}/${rel}`, { on: c.on }); } catch { return null; }
}

/** Russian plural: 1 файл, 2 файла, 5 файлов. */
export function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  return `${n} ${a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many}`;
}
