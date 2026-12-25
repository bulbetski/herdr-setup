// Opening a file in the centre the way the Explorer does: a file-preview viewer tab (mode "tab") per file in the
// shown space, an open one shown again. Mods import only from their own folder, so this is a copy of
// openInTab / recordViewer / requestKey from mods/file-preview/dock.js (same shared key, so both find each
// other's tabs); keep them in step.
import { panes, run, spaces, shared, setShared } from "herdr";

export const MOD = "file-preview";
export const VIEWERS_KEY = "file-preview.viewers2";  // shared: { <tab id>: { space, key } }, what each viewer tab shows

export const requestKey = (r) => [r.kind, r.on ?? "", r.kind === "file" ? r.abs : r.kind === "commit" ? `${r.cwd}@${r.hash}` : `${r.cwd}#${r.row?.key}`].join("|");

/** { kind: "file", abs, cwd, on, label } -> null (an open tab was shown) | { space, before, key } (a tab is being made). */
export function openInTab(what) {
  const space = spaces().find((s) => s.active);
  if (!space) return null;
  const key = requestKey(what), tabs = space.tabs ?? [];
  const viewerTabs = new Set(panes().filter((p) => p.mod === MOD && !p.terminal).map((p) => p.tab));
  const all = new Set(spaces().flatMap((s) => s.tabs?.map((t) => t.id) ?? []));
  const reg = shared(VIEWERS_KEY) ?? {}, kept = {};
  for (const [tab, v] of Object.entries(reg)) if (all.has(tab) && viewerTabs.has(tab)) kept[tab] = v;
  if (Object.keys(kept).length !== Object.keys(reg).length) setShared(VIEWERS_KEY, kept);
  let tab = tabs.find((t) => kept[t.id]?.key === key)?.id ?? null;
  if (!tab) {
    const named = tabs.filter((t) => viewerTabs.has(t.id) && t.name === what.label && !kept[t.id]);
    if (named.length) { tab = named[0].id; setShared(VIEWERS_KEY, { ...kept, [tab]: { space: space.id, key } }); }
  }
  if (tab) { run("tab.select", { id: tab }); return null; }
  const before = tabs.map((t) => t.id);
  run("tab.new", { space: space.id, name: what.label ?? "Explorer", mod: MOD,
    props: { mode: "tab", space: space.id, cwd: what.cwd, on: what.on ?? null, request: { ...what, key } } });
  return { space: space.id, before, key };
}

/** Records the tab openInTab made once Herdr lists it; false while it hasn't appeared yet. */
export function recordViewer(made) {
  const space = spaces().find((s) => s.id === made.space);
  const viewerTabs = new Set(panes().filter((p) => p.mod === MOD && !p.terminal).map((p) => p.tab));
  const fresh = (space?.tabs ?? []).filter((t) => !made.before.includes(t.id) && viewerTabs.has(t.id));
  if (fresh.length !== 1) return false;
  setShared(VIEWERS_KEY, { ...(shared(VIEWERS_KEY) ?? {}), [fresh[0].id]: { space: made.space, key: made.key } });
  return true;
}

/** The file the shown viewer tab has open: { on, abs }, { name } (not recorded), or null. */
export function shownFile() {
  const t = spaces().find((s) => s.active)?.tabs?.find((x) => x.active), tab = t?.id;
  const key = tab ? (shared(VIEWERS_KEY) ?? {})[tab]?.key : null;
  // A viewer tab not recorded yet (the popup closes before Herdr lists it): known by its name, the file's.
  if (!key && tab && panes().some((p) => p.tab === tab && p.mod === MOD && !p.terminal)) return { name: t.name };
  if (!key?.startsWith("file|")) return null;
  const [, on, ...abs] = key.split("|");
  return { on: on || null, abs: abs.join("|") };
}
