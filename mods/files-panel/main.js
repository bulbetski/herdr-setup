// Files: the rail's Files panel, laconic (GoLand-like). Two faces of one mod:
// - the side panel (layout block `files-home` in the `side-files` stack): a search field, the focused space's docs
//   (top-level Markdown, context/*), and «Вся папка», which shows the file-preview tree (`files-tree`, same stack);
// - the Search Everywhere popup (mod.open files-panel, ⌘⇧O / ⌘⇧F, or the field): tabs Всё / Файлы / Текст, file names
//   and text hits grouped by file with a preview of the lines around the hit; Enter or a click opens the file in the
//   centre (a file-preview viewer tab, Markdown rendered), Esc closes.
// Everything runs on the focused space's machine, in its folder (search.js).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, theme, settings, run, shared, setShared, closeOverlay, window, checking, nextCommand } from "herdr";
import { where, ctxKey, tilde, listDocs, listFiles, matchNames, grep, readFile, plural } from "./search.js";
import { openInTab, recordViewer, shownFile } from "./dock.js";

const ICON = (n) => `mods/files-panel/icons/${n}.svg`;
const RECENT_KEY = "files-panel.recent";   // shared: { <on|root>: [rel, ...] }, newest first
const TABS = [["all", "Всё"], ["files", "Файлы"], ["text", "Текст"]];
const FILES_TTL = 60000;                   // a folder's name list is listed again after this
const DEBOUNCE = 220;                      // text search waits for typing to pause
const ALL_NAMES = 6, TAB_NAMES = 80, MAX_HITS = 300;
const PV_BEFORE = 3, PV_LINES = 8;
const CODE = /\.(go|js|mjs|cjs|ts|tsx|jsx|py|rs|rb|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|sql|proto|lua|scala|toml|ya?ml|json|mod|sum)$/i;
// The name lists, shared by the panel and the popup (data only; host calls stay in the instances).
const CACHE = new Map();

function alpha(c, a) {
  let h = String(c ?? "#000000").replace(/^#/, "");
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split("").map((x) => x + x).join("");
  return `#${h.slice(0, 6)}${a}`;
}
const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const dir = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const fileIcon = (p) => ICON(/\.(md|markdown)$/i.test(p) ? "file-md" : CODE.test(p) ? "file-code" : "file");
const mono = () => settings().font_family ?? "JetBrains Mono";
const isTask = (root) => /\/\.herdr\/tasks\//.test(root);

async function filesOf(c, fresh = false) {
  const k = ctxKey(c), e = CACHE.get(k);
  if (e && !fresh && Date.now() - e.at < FILES_TTL) return e;
  const r = await listFiles(c);
  const v = { ...r, at: Date.now() };
  CACHE.set(k, v);
  return v;
}

/** Case-insensitive pieces of text: [[piece, isMatch], ...]. */
function pieces(text, q) {
  if (!q) return [[text, false]];
  const out = [], lt = text.toLowerCase(), lq = q.toLowerCase();
  let at = 0;
  for (;;) {
    const i = lt.indexOf(lq, at);
    if (i < 0 || !lq) break;
    if (i > at) out.push([text.slice(at, i), false]);
    out.push([text.slice(i, i + q.length), true]);
    at = i + q.length;
  }
  if (at < text.length) out.push([text.slice(at), false]);
  return out;
}

/** A hit's line without its indent, cut at the front so the match stays in view. */
function snip(line, q, max = 90) {
  let s = line.replace(/\t/g, "    ").replace(/^\s+/, "");
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  if (i > 0 && i + q.length > max - 4) s = "…" + s.slice(Math.max(0, i - 24));
  return s;
}

/** Opens a file of the folder in the centre, as the Explorer does (a viewer tab), and remembers it as recent. */
function openFile(c, rel, cx) {
  const made = openInTab({ kind: "file", abs: `${c.root}/${rel}`, cwd: c.root, on: c.on, label: base(rel) });
  run("layout.select", { stack: "center", child: "center-main" });
  const all = shared(RECENT_KEY) ?? {}, k = ctxKey(c);
  const list = [rel, ...(all[k] ?? []).filter((x) => x !== rel)].slice(0, 8);
  const keys = Object.keys(all).filter((x) => x !== k).slice(-20);
  setShared(RECENT_KEY, { ...Object.fromEntries(keys.map((x) => [x, all[x]])), [k]: list });
  if (made && cx) { let n = 0; const look = (cx) => { if (!recordViewer(made) && ++n < 20) cx.timer.after(100, look); }; cx.timer.after(50, look); }
}

export default class FilesPanel extends View {
  init(_p, cx) {
    this.overlay = props()?.overlay ?? null;
    if (this.overlay || props()?.search) this.initPopup(cx);
    else this.initSide(cx);
  }

  // ---------------------------------------------------------------- side panel

  initSide(cx) {
    this.ctx = null;        // { root, on, space } shown
    this.docs = null;       // { top, context }
    this.count = null;      // files in the folder
    this.err = null;
    this.seq = 0;
    this.ctxOpen = localStorage.getItem("files-panel.context") !== "closed";
    this.check(cx, true);
    // The focused space changes without telling us which folder it is in: look every second (no exec unless it moved),
    // and read the docs again every 30 s.
    let n = 0;
    cx.timer.every(1000, (cx) => { n++; if (window()?.visible === false) return; this.check(cx, n % 30 === 0); });
  }

  check(cx, again) {
    const c = where();
    if (ctxKey(c) === ctxKey(this.ctx) && !again) return;
    const moved = ctxKey(c) !== ctxKey(this.ctx);
    this.ctx = c;
    if (moved) { this.docs = null; this.count = null; this.err = null; cx.notify(); }
    if (!c || checking()) return;
    const s = ++this.seq;
    cx.spawn(async (cx) => {
      try {
        const [docs, files] = await Promise.all([listDocs(c), filesOf(c, again).catch(() => null)]);
        if (s !== this.seq) return;
        this.docs = docs; this.count = files?.files.length ?? null; this.err = null;
      } catch (e) {
        if (s !== this.seq) return;
        this.err = String(e?.message ?? e).split("\n")[0];
      }
      cx.notify();
    });
  }

  renderSide() {
    const t = theme(), c = this.ctx, shown = shownFile();
    const active = (rel) => Boolean(c && shown && (shown.name ? shown.name === base(rel) : (shown.on ?? null) === (c.on ?? null) && shown.abs === `${c.root}/${rel}`));
    const task = c && isTask(c.root);
    const row = (id, depth, iconEl, label, { on, right, muted, click } = {}) => h_flex().id(id).h(23).flex_none().pl(8 + depth * 14).pr(10).mx(4)
      .items_center().rounded(5).cursor_pointer().text_size(13)
      .when(Boolean(on), (el) => el.bg(t.selected)).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => click?.(cx))
      .child(iconEl)
      .child(div().flex_1().min_w(0).truncate().text_color(muted ? t.muted : t.foreground).child(label))
      .when(right != null, (el) => el.child(div().flex_none().ml(6).text_size(12).text_color(t.muted).child(right)));
    const slot = (name, color) => h_flex().w(16).h(16).flex_none().items_center().justify_center()
      .when(Boolean(name), (el) => el.child(svg(ICON(name)).size(12).text_color(color ?? t.dim)));
    const lead = (cv, ic) => h_flex().flex_none().items_center().child(slot(cv)).child(h_flex().w(16).h(16).ml(2).mr(6).items_center().justify_center()
      .when(Boolean(ic), (el) => el.child(svg(ic).size(14).text_color(t.muted))));
    const doc = (rel, depth) => row(`fp-doc-${rel}`, depth, lead(null, fileIcon(rel)), base(rel), { on: active(rel), click: (cx) => openFile(c, rel, cx) });

    let body;
    if (!c) body = [div().px(14).py(8).text_size(12.5).text_color(t.muted).child("Нет открытого пространства")];
    else if (this.err) body = [div().px(14).py(8).text_size(12.5).text_color(t.ansi1).child(`Папка недоступна: ${this.err}`)];
    else {
      const d = this.docs;
      body = [div().h(26).flex_none().flex().items_end().px(14).pb(4).mt(4).text_size(12).font_medium().text_color(t.muted).child(task ? "Доки задачи" : "Доки")];
      if (!d) body.push(div().px(14).py(4).text_size(12.5).text_color(t.dim).child("читаю папку…"));
      else {
        if (!d.top.length && !d.context.length) body.push(div().px(14).py(4).text_size(12.5).text_color(t.dim).child("Доков в папке нет"));
        body.push(...d.top.map((rel) => doc(rel, 0)));
        if (d.context.length) {
          const op = this.ctxOpen;
          body.push(row("fp-ctx", 0, lead(op ? "chevron-down" : "chevron-right", ICON(op ? "folder-open" : "folder")), "context",
            { right: op ? null : String(d.context.length), click: (cx) => { this.ctxOpen = !op; localStorage.setItem("files-panel.context", op ? "closed" : "open"); cx.notify(); } }));
          if (op) body.push(...d.context.map((rel) => doc(rel, 1)));
        }
      }
      body.push(div().h(1).flex_none().mx(14).mt(8).mb(6).bg(t.border));
      body.push(row("fp-all", 0, h_flex().flex_none().mr(4).child(slot("chevron-right")), "Вся папка",
        { muted: true, right: this.count == null ? "" : plural(this.count, "файл", "файла", "файлов"),
          click: () => run("layout.select", { stack: "side-files", child: "files-tree" }) }));
    }
    return v_flex().id("files-side").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().h(36).flex_none().px(14).gap(6).items_center()
        .child(div().flex_none().text_size(13).font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted).child(c?.space?.name ?? "")))
      .child(h_flex().id("fp-find").mx(10).mt(2).mb(4).h(30).flex_none().px(10).gap(8).items_center().rounded(7).bg(t.hover).cursor_pointer()
        .hover((s) => s.bg(t.selected))
        .on_click(() => run("mod.open", { name: "files-panel" }))
        .child(svg(ICON("search")).size(14).text_color(t.muted))
        .child(div().flex_1().text_size(13).text_color(t.dim).child(task ? "Найти в задаче" : "Найти в папке"))
        .child(div().px(4).h(16).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).flex().items_center().child("⇧⌘F")))
      .child(v_flex().id("fp-body").flex_1().min_h(0).overflow_y_scrollbar().pb(10).children(body))
      .child(h_flex().h(30).flex_none().px(14).gap(6).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim)
        .when(Boolean(c?.on), (el) => el.child(div().px(4).h(15).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).flex().items_center().child("ssh"))
          .child(div().flex_none().child(c.on)).child(div().child("·")))
        .child(div().flex_1().min_w(0).truncate().child(c ? tilde(c.root) : "")));
  }

  // ---------------------------------------------------------------- popup: Search Everywhere

  initPopup(cx) {
    this.ctx = where();
    this.tab = props()?.tab ?? "all";
    this.q = "";
    this.sel = 0;
    this.files = null;      // { files, tool }
    this.filesErr = null;
    this.docs = null;
    this.text = null;       // { q, files, total, cut, tool } of the last finished run
    this.busy = false;
    this.seq = 0;
    this.pv = new Map();    // rel -> text | null (null: can't read)
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Имя файла или текст" });
    this.input.on("change", (_e, cx) => this.query(this.input.value(), cx));
    this.input.on("submit", (_e, cx) => this.pick(this.sel, cx));
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
    // Dev hooks for a shot or a test (herdr-app do files-panel.<cmd>): "query:<text>", "tab:<all|files|text>", "down", "pick".
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = String(await nextCommand());
        if (cmd.startsWith("query:")) { this.input.set_value(cmd.slice(6)); this.query(cmd.slice(6), cx); }
        else if (cmd.startsWith("tab:")) { this.tab = cmd.slice(4); this.sel = 0; this.ensurePreview(cx); }
        else if (cmd === "down") this.move(1, cx);
        else if (cmd === "pick") this.pick(this.sel, cx);
        cx.notify();
      }
    });
    const c = this.ctx;
    if (!c || checking()) return;
    cx.spawn(async (cx) => {
      try { this.files = await filesOf(c); } catch (e) { this.filesErr = String(e?.message ?? e).split("\n")[0]; }
      this.ensurePreview(cx);
      cx.notify();
    });
    cx.spawn(async (cx) => { try { this.docs = await listDocs(c); } catch {} this.ensurePreview(cx); cx.notify(); });
  }

  query(v, cx) {
    this.q = v;
    this.sel = 0;
    const q = v.trim(), s = ++this.seq;
    if (q.length < 2 || !this.ctx) { this.busy = false; this.text = null; this.ensurePreview(cx); cx.notify(); return; }
    this.busy = true;
    this.ensurePreview(cx);
    cx.notify();
    const c = this.ctx;
    cx.timer.after(DEBOUNCE, (cx) => {
      if (s !== this.seq) return;   // typed on: a newer run follows
      cx.spawn(async (cx) => {
        let r;
        try { r = await grep(c, q); } catch (e) { r = { files: [], total: 0, error: String(e?.message ?? e).split("\n")[0] }; }
        if (s !== this.seq) return;   // stale: a newer query owns the list
        this.text = { q, ...r };
        this.busy = false;
        this.ensurePreview(cx);
        cx.notify();
      });
    });
  }

  /** What the list shows: [{ k: "g", label } | { k: "fh", rel, n } | { k: "f", rel } | { k: "h", rel, ln, text }]. */
  items() {
    const q = this.q.trim(), out = [];
    if (!q) {
      const recent = (shared(RECENT_KEY) ?? {})[ctxKey(this.ctx)] ?? [];
      if (recent.length) { out.push({ k: "g", label: "Недавние" }); recent.forEach((rel) => out.push({ k: "f", rel })); }
      const docs = this.docs ? [...this.docs.top, ...this.docs.context].filter((r) => !recent.includes(r)) : [];
      if (docs.length) { out.push({ k: "g", label: this.ctx && isTask(this.ctx.root) ? "Доки задачи" : "Доки" }); docs.forEach((rel) => out.push({ k: "f", rel })); }
      return out;
    }
    if (this.tab !== "text" && this.files) {
      const m = matchNames(this.files.files, q, this.tab === "files" ? TAB_NAMES : ALL_NAMES);
      this.nameTotal = m.total;
      if (m.names.length && this.tab === "all") out.push({ k: "g", label: "Файлы", right: m.total > m.names.length ? `ещё ${m.total - m.names.length} на вкладке Файлы` : null });
      m.names.forEach((rel) => out.push({ k: "f", rel }));
    }
    const tx = this.text && this.text.q === q ? this.text : null;
    if (this.tab !== "files" && tx?.files.length) {
      if (this.tab === "all") out.push({ k: "g", label: "Текст" });
      let n = 0;
      for (const f of tx.files) {
        if (n >= MAX_HITS) break;
        out.push({ k: "fh", rel: f.path, n: f.hits.length });
        for (const h of f.hits) { if (n++ >= MAX_HITS) break; out.push({ k: "h", rel: f.path, ln: h.ln, text: h.text }); }
      }
    }
    return out;
  }

  pickable(items = this.items()) { return items.filter((x) => x.k === "f" || x.k === "h"); }

  ensurePreview(cx) {
    const x = this.pickable()[this.sel];
    if (!x || this.pv.has(x.rel) || !this.ctx) return;
    this.pv.set(x.rel, undefined);
    const c = this.ctx;
    cx.spawn(async (cx) => {
      const text = await readFile(c, x.rel);
      this.pv.set(x.rel, text);
      if (this.pv.size > 40) this.pv.delete(this.pv.keys().next().value);
      cx.notify();
    });
  }

  move(by, cx) {
    const items = this.items(), p = this.pickable(items);
    if (!p.length) return;
    this.sel = Math.max(0, Math.min(p.length - 1, this.sel + by));
    this.scroll.scroll_to_item(items.indexOf(p[this.sel]));
    this.ensurePreview(cx);
  }

  pick(i, cx) {
    const x = this.pickable()[i];
    if (!x || !this.ctx) return;
    closeOverlay(this.overlay);
    openFile(this.ctx, x.rel, cx);
  }

  count() {
    const q = this.q.trim();
    if (!q) return "";
    const tx = this.text && this.text.q === q ? this.text : null;
    const names = this.files ? matchNames(this.files.files, q, 0).total : 0;
    const text = tx ? (tx.total ? `${plural(tx.total, "совпадение", "совпадения", "совпадений")} в ${plural(tx.files.length, "файле", "файлах", "файлах")}${tx.cut ? "+" : ""}` : "") : "";
    if (this.tab === "files") return this.files ? plural(names, "файл", "файла", "файлов") : "читаю имена…";
    if (this.busy) return "ищу…";
    if (tx?.error) return "поиск не удался";
    if (this.tab === "text") return q.length < 2 ? "от 2 букв" : text || "нет совпадений";
    return [names ? `${names} по имени` : "", tx?.total ? `${plural(tx.total, "строка", "строки", "строк")} с текстом` : ""].filter(Boolean).join(", ") || (q.length < 2 && !names ? "" : "ничего");
  }

  renderPopup() {
    const t = theme(), c = this.ctx, q = this.q.trim();
    const items = this.items(), pick = this.pickable(items);
    if (this.sel >= pick.length) this.sel = Math.max(0, pick.length - 1);
    const selected = pick[this.sel];
    const markBg = alpha(t.accent, "2e"), selBg = alpha(t.accent, "1c");
    const marked = (text, size, color) => h_flex().min_w(0).overflow_hidden().whitespace_nowrap().text_size(size).text_color(color)
      .children(pieces(text, q).map(([s, m]) => div().flex_none().child(s).when(m, (el) => el.bg(markBg).rounded(2))));
    const rows = items.map((x, i) => {
      if (x.k === "g") return h_flex().h(26).flex_none().items_end().px(16).pb(4).gap(8).text_size(11.5).font_medium().text_color(t.muted)
        .child(x.label).when(Boolean(x.right), (el) => el.child(div().font_weight(400).text_color(t.dim).child(x.right)));
      if (x.k === "fh") return h_flex().h(26).flex_none().mt(2).px(16).gap(7).items_center().text_size(12.5).whitespace_nowrap()
        .child(svg(fileIcon(x.rel)).size(14).text_color(t.muted))
        .child(div().flex_none().child(base(x.rel)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(dir(x.rel)))
        .child(div().flex_none().text_size(12).text_color(t.dim).child(String(x.n)));
      const on = x === selected, idx = pick.indexOf(x);
      const el = h_flex().id(`fx-r-${i}`).h(26).flex_none().mx(6).px(10).gap(8).items_center().rounded(6).cursor_pointer()
        .when(on, (e) => e.bg(selBg)).hover((s) => s.bg(on ? selBg : t.hover))
        .on_click((_e, cx) => { this.sel = idx; this.pick(idx, cx); });
      if (x.k === "f") return el
        .child(svg(fileIcon(x.rel)).size(14).flex_none().text_color(t.muted))
        .child(div().flex_none().child(marked(base(x.rel), 13, t.foreground)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(dir(x.rel)));
      return el.pl(24)
        .child(div().w(30).flex_none().flex().justify_end().font_family(mono()).text_size(11.5).text_color(t.dim).child(String(x.ln)))
        .child(div().flex_1().min_w(0).overflow_hidden().font_family(mono()).child(marked(snip(x.text, q), 12.5, t.foreground)));
    });
    let empty = null;
    if (!rows.length) {
      const msg = !c ? "Нет открытого пространства"
        : this.filesErr ? `Папка недоступна: ${this.filesErr}`
        : !q ? (this.docs ? "Набери имя файла или текст" : "читаю папку…")
        : this.busy || (!this.files && this.tab !== "text") ? "ищу…"
        : this.text?.error ? `Поиск не удался: ${this.text.error}`
        : this.tab === "files" ? `Нет файлов с «${q}» в имени`
        : this.tab === "text" ? (q.length < 2 ? "Текст ищется от двух букв" : `Нет «${q}» в тексте`)
        : `Нет «${q}» ни в именах файлов, ни в тексте`;
      empty = div().px(16).py(14).text_size(12.5).text_color(t.muted).child(msg);
    }

    // Preview: the lines around the hit (or the file's first lines), the hit's line tinted.
    let preview = v_flex().flex_none().h(206).border_t(1).border_color(t.border).bg(t.chrome);
    if (selected) {
      const text = this.pv.get(selected.rel), ln = selected.ln ?? 0;
      preview = preview.child(h_flex().h(28).flex_none().px(16).gap(6).items_center().border_b(1).border_color(t.border).text_size(12).text_color(t.muted).whitespace_nowrap()
        .child(div().min_w(0).truncate().child(selected.rel)).when(ln > 0, (el) => el.child(div().flex_none().child(`· строка ${ln}`))));
      if (text === undefined) preview = preview.child(div().px(16).py(8).text_size(12).text_color(t.dim).child("читаю…"));
      else if (text === null) preview = preview.child(div().px(16).py(8).text_size(12).text_color(t.dim).child("Файл не читается (большой или не текст)"));
      else {
        const lines = text.split("\n"), from = ln ? Math.max(1, ln - PV_BEFORE) : 1;
        preview = preview.child(v_flex().py(6).overflow_hidden().children(lines.slice(from - 1, from - 1 + PV_LINES).map((l, k) => {
          const n = from + k, hit = n === ln;
          return h_flex().h(20).flex_none().items_center().overflow_hidden().whitespace_nowrap().font_family(mono())
            .when(hit, (el) => el.bg(selBg))
            .child(div().w(50).flex_none().flex().justify_end().pr(16).text_size(12).text_color(hit ? t.foreground : t.dim).child(String(n)))
            .child(div().flex_1().min_w(0).overflow_hidden().child(marked(l.replace(/\t/g, "    ").slice(0, 400), 12.5, t.foreground)));
        })));
      }
    }

    const kbd = (s) => div().px(4).h(16).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).flex().items_center().child(s);
    return v_flex().id("files-search").size_full().bg(t.popover).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") { closeOverlay(this.overlay); cx.stop_propagation(); return; }
        if (k === "down") this.move(1, cx);
        else if (k === "up") this.move(-1, cx);
        else if (k === "pagedown") this.move(10, cx);
        else if (k === "pageup") this.move(-10, cx);
        else if (k === "tab") {
          const i = TABS.findIndex((x) => x[0] === this.tab);
          this.tab = TABS[(i + (e.modifiers?.shift ? 2 : 1)) % 3][0];
          this.sel = 0;
          this.ensurePreview(cx);
          this.input.focus();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(38).flex_none().pl(10).pr(14).gap(2).items_center().border_b(1).border_color(t.border)
        .children(TABS.map(([id, label]) => h_flex().id(`fx-tab-${id}`).h(24).px(10).items_center().rounded(6).cursor_pointer().text_size(12.5)
          .text_color(this.tab === id ? t.foreground : t.muted).when(this.tab === id, (el) => el.bg(t.selected).font_medium())
          .hover((s) => s.bg(this.tab === id ? t.selected : t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.tab = id; this.sel = 0; this.ensurePreview(cx); this.input.focus(); cx.notify(); })
          .child(label)))
        .child(div().flex_1())
        .when(Boolean(c?.on), (el) => el.child(div().px(4).h(15).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).flex().items_center().child("ssh"))
          .child(div().text_size(12).text_color(t.muted).child(c.on)).child(div().text_size(12).text_color(t.dim).child("·")))
        .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(c ? tilde(c.root) : "")))
      .child(h_flex().h(44).flex_none().px(16).gap(10).items_center()
        .child(svg(ICON("search")).size(15).text_color(t.muted))
        .child(Input.new(this.input).flex_1().min_w(0).h(30).text_size(14.5).text_color(t.foreground))
        .child(div().flex_none().text_size(12).text_color(t.muted).child(this.count())))
      .child(v_flex().id("fx-list").flex_1().min_h(0).border_t(1).border_color(t.border).pt(4).pb(6)
        .overflow_y_scrollbar().track_scroll(this.scroll)
        .children(empty ? [empty] : rows))
      .child(preview)
      .child(h_flex().h(30).flex_none().px(16).gap(5).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(t.muted).whitespace_nowrap()
        .child(kbd("↑")).child(kbd("↓")).child(div().mr(10).child("выбрать"))
        .child(kbd("↵")).child(div().mr(10).child("открыть"))
        .child(kbd("⇥")).child(div().mr(10).child("следующая вкладка"))
        .child(kbd("esc")).child(div().child("закрыть")));
  }

  render() {
    return this.overlay || props()?.search ? this.renderPopup() : this.renderSide();
  }
}
