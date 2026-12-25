// Окружения: where each recent task is: in the shared test branch, in main, in the last prod tag, counted over the
// services the task touches («2 из 3»). A row per task; a click opens a line per service. Data from bin/herdr-envs
// (git only, on the services' machine, after the shared fetch). Opened as a dialog from the world line («Окружения»)
// and the palette; Esc or ✕ closes it. The search line takes a key («2629» or «PROJ-2629») or a service name.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, exec, appHome, shared, readTextFile } from "herdr";

const OLD_MIN = 30;
const COLW = 118;

function tool(args, timeout = 180000) {
  return exec("sh", ["-c", 'exec python3 -I "$0" "$@"', `${appHome()}/bin/herdr-envs`, ...args], { timeout });
}

const hm = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const mmdd = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : "");
const num = (k) => Number(String(k).split("-").pop()) || 0;

// Screen sharing (⌘⌥0, rail.hide): the services belong to one world (`world` in mods/envs/config.json, herdr-envs' default
// "wb"); while shared "worlds.hidden" has it, the window doesn't open and an open one goes blank.
let WORLD = "wb";
readTextFile(`${appHome()}/mods/envs/config.json`).then((t) => { try { WORLD = JSON.parse(t).world || WORLD; } catch {} }).catch(() => {});
const hiddenNow = () => (shared("worlds.hidden") ?? []).includes(WORLD);

export default class Envs extends View {
  init(_props, cx) {
    if (hiddenNow()) { closeOverlay(props()?.overlay); return; }
    this.data = null;
    this.error = null;
    this.loading = false;
    this.open = {};          // task key -> expanded
    this.showLoose = false;
    this.copied = null;
    this.q = InputState.new({ placeholder: "ключ задачи или сервис" });
    this.q.on("change", (_e, cx) => cx.notify());
    this.q.focus();
    cx.spawn(async (cx) => {
      const r = await tool(["matrix", "--json", "--cached"], 20000).catch(() => null);
      if (r && r.code === 0 && r.stdout.trim()) { try { this.data = JSON.parse(r.stdout); } catch { } }
      cx.notify();
      this.reload(cx);
    });
  }

  reload(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await tool(["matrix", "--json"]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").slice(-2).join(" "));
        this.data = JSON.parse(r.stdout);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  // Where one task is in one service: {stage, main, prod: bool, branch: name|null}, or null when the service never saw it.
  placeOf(r, key) {
    const inn = (col) => (r.cells[col]?.all ?? []).includes(key);
    const branch = (r.branches ?? []).find((b) => b.keys.includes(key))?.name ?? null;
    const p = { stage: inn("stage"), main: inn("main"), prod: inn("prod"), branch };
    return p.stage || p.main || p.prod || branch ? p : null;
  }

  // Tasks to list: recent ones by default; with a number in the search line, every known key that holds it.
  tasks(q) {
    const repos = this.data?.repos ?? [];
    const recent = new Set();
    for (const r of repos) {
      for (const k of r.recent ?? []) recent.add(k);
      for (const c of Object.values(r.cells)) for (const k of c.keys ?? []) recent.add(k);
      for (const b of r.branches ?? []) for (const k of b.keys) recent.add(k);
    }
    const digits = q.match(/\d{2,}/)?.[0];
    let keys;
    if (digits) {
      const all = new Set(recent);
      for (const r of repos) for (const c of Object.values(r.cells)) for (const k of c.all ?? []) all.add(k);
      const exact = [...all].filter((k) => String(num(k)) === digits);
      keys = exact.length ? exact : [...all].filter((k) => String(num(k)).includes(digits));
    } else {
      keys = [...recent];
    }
    const ql = digits ? "" : q.toLowerCase();
    const out = [];
    for (const key of keys.sort((a, b) => num(b) - num(a))) {
      const lines = [];
      for (const r of repos) {
        const p = this.placeOf(r, key);
        if (p) lines.push({ r, p });
      }
      if (ql && !lines.some((x) => x.r.repo.toLowerCase().includes(ql))) continue;
      out.push({ key, lines });
    }
    return { list: out, digits };
  }

  render(cx) {
    const t = theme();
    if (hiddenNow()) return div().size_full().bg(t.background);
    const stop = (_e, cx) => cx.stop_propagation();
    const link = (id, label, fn, opts = {}) => div().id(id).flex_none().text_size(opts.size ?? 12)
      .text_color(opts.color ?? t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", stop).on_click((_e, cx) => fn(cx)).child(label);
    const chevron = (on) => div().flex_none().w(14).text_size(10).text_color(t.dim).child(on ? "⌄" : "›");

    const d = this.data;
    const age = d?.updated ? (Date.now() - new Date(d.updated).getTime()) / 60000 : null;
    const fetchOk = d?.fetch?.last_ok;
    const fetchAge = fetchOk ? (Date.now() - new Date(fetchOk).getTime()) / 60000 : null;
    const when = this.loading ? "обновляю…" : d ? `данные ${hm(d.updated)}${fetchAge != null && fetchAge > 60 ? ` · fetch ${hm(fetchOk)}` : ""}` : "";
    const header = h_flex().px(16).py(10).gap(12).items_center().border_b(1).border_color(t.border).bg(t.chrome)
      .child(div().flex_none().text_size(15).font_semibold().child("Окружения"))
      .child(div().w(260).flex_none().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
        .cursor_text().on_mouse_down("left", stop).child(Input.new(this.q).h_full().text_size(12.5).text_color(t.foreground)))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11.5).text_color(age != null && age > OLD_MIN ? t.foreground : t.dim).child(when))
      .child(link("envs-reload", "обновить", (cx) => this.reload(cx), { size: 11.5 }))
      .child(link("envs-close", "✕", () => closeOverlay(props().overlay), { size: 13 }));

    const shell = (body) => v_flex().size_full().bg(t.popover).text_color(t.foreground).child(header).child(body);
    if (!d) return shell(div().p(16).text_size(12).text_color(this.error ? t.foreground : t.dim).child(this.error ?? "загрузка…"));

    const stageName = d.stage ?? "release-stage";
    const cols = [["stage", stageName], ["main", "main"], ["prod", "prod"]];
    const body = v_flex().id("envs-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(10).gap(10);
    if (this.error) body.child(div().text_size(12).text_color(t.dim).child(`не обновилось: ${this.error}`));
    if (d.fetch?.error) body.child(div().text_size(12).text_color(t.dim).child(`fetch: ${d.fetch.error}`));

    const q = this.q.value().trim();
    const { list, digits } = this.tasks(q);
    const single = list.length === 1;

    // one count cell of a task row: how many of the touched services (that have this branch at all) hold the task
    const countCell = (lines, col) => {
      const have = lines.filter((x) => x.r.cells[col]);
      const n = have.filter((x) => x.p[col]).length;
      const m = have.length;
      const cell = div().w(COLW).flex_none().text_size(12.5);
      if (!m) return cell;
      if (!n) return cell.text_color(t.dim).child("—");
      if (n === m) return cell.text_color(t.foreground).child(`✓ ${n} из ${m}`);
      return cell.text_color(n ? t.muted : t.dim).child(`${n} из ${m}`);
    };
    // one cell of a per-service line
    const placeCell = (r, p, col) => {
      const cell = div().w(COLW).flex_none().text_size(12).truncate();
      if (!r.cells[col]) return cell.text_color(t.dim).child("нет ветки");
      if (!p[col]) return cell.text_color(t.dim).child("—");
      if (col === "prod") return cell.text_color(t.muted).child(`✓ ${r.cells.prod.ref}${r.cells.prod.date ? ` · ${mmdd(r.cells.prod.date)}` : ""}`);
      return cell.text_color(t.muted).child("✓");
    };

    const table = v_flex().gap(0)
      .child(h_flex().gap(12).pb(6).border_b(1).border_color(t.border).text_size(11.5).text_color(t.dim)
        .child(div().w(14).flex_none())
        .child(div().w(96).flex_none().child("задача"))
        .child(div().flex_1().min_w(0).child("сервисы"))
        .children(cols.map(([, name]) => div().w(COLW).flex_none().truncate().child(name))));

    for (const { key, lines } of list) {
      const on = single || Boolean(this.open[key]);
      const names = lines.map((x) => x.r.repo);
      const summary = names.length ? (names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ")) : "нигде";
      const row = v_flex().id(`env-t-${key}`).border_b(1).border_color(t.border)
        .child(h_flex().id(`env-h-${key}`).gap(12).py(7).items_center().cursor_pointer().rounded(4)
          .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
          .on_click((_e, cx) => { this.open[key] = !on; cx.notify(); })
          .child(chevron(on))
          .child(div().w(96).flex_none().text_size(13).child(key))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(summary))
          .children(cols.map(([col]) => countCell(lines, col))));
      if (on) {
        const sub = v_flex().pb(8).gap(0);
        for (const { r, p } of lines) {
          const only = !p.stage && !p.main && !p.prod;
          sub.child(h_flex().gap(12).py(3).items_center()
            .child(div().w(14).flex_none())
            .child(div().w(96).flex_none())
            .child(h_flex().flex_1().min_w(0).gap(6)
              .child(div().flex_none().text_size(12.5).child(r.repo))
              .when(Boolean(p.branch), (x) => x.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim)
                .child(only ? `ветка ${p.branch}, не влита` : `ветка ${p.branch}`))))
            .children(cols.map(([col]) => placeCell(r, p, col))));
        }
        if (!lines.length) sub.child(div().pl(26).py(3).text_size(12).text_color(t.dim).child("в git этой задачи нет: ни веток, ни коммитов за полгода"));
        sub.child(h_flex().pl(26).pt(4).child(link(`env-copy-${key}`, this.copied === key ? "скопировано" : "скопировать ключ",
          (cx) => { cx.write_to_clipboard(key); this.copied = key; cx.notify(); }, { size: 11.5 })));
        row.child(sub);
      }
      table.child(row);
    }
    if (!list.length) {
      table.child(div().py(10).text_size(12).text_color(t.dim)
        .child(digits ? `задачи с номером ${digits} в git нет: ни веток, ни коммитов за полгода` : "ничего не нашлось"));
    }
    body.child(table);

    // commits without a task key, folded
    const loose = [];
    for (const r of d.repos ?? []) {
      const s = r.cells.stage?.loose ?? [];
      const m = r.cells.main?.loose ?? [];
      if (s.length || m.length) loose.push({ r, s, m });
    }
    if (loose.length && !q) {
      const tip = (arr) => arr.slice(0, 12).map((x) => `${x.sha} ${x.author}: ${x.subject}`).join("\n") + (arr.length > 12 ? `\nи ещё ${arr.length - 12}` : "");
      body.child(v_flex().gap(2).pt(4)
        .child(h_flex().id("env-loose-h").gap(0).items_center().cursor_pointer().on_mouse_down("left", stop)
          .on_click((_e, cx) => { this.showLoose = !this.showLoose; cx.notify(); })
          .child(chevron(this.showLoose))
          .child(div().text_size(12.5).text_color(t.muted).child(`Коммиты без задачи · ${loose.length} ${loose.length === 1 ? "сервис" : loose.length < 5 ? "сервиса" : "сервисов"}`)))
        .when(this.showLoose, (x) => x.children(loose.map(({ r, s, m }) => h_flex().gap(12).py(3).pl(14).items_center()
          .child(div().w(220).flex_none().truncate().text_size(12.5).child(r.repo))
          .when(s.length > 0, (y) => y.child(div().id(`env-ls-${r.repo}`).text_size(12).text_color(t.muted).tooltip(tip(s))
            .child(`${s.length} в ${stageName}, не в main`)))
          .when(m.length > 0, (y) => y.child(div().id(`env-lm-${r.repo}`).text_size(12).text_color(t.muted).tooltip(tip(m))
            .child(`${m.length} в main, не в prod`)))))));
    }

    body.child(div().pt(2).text_size(11).text_color(t.dim)
      .child("Задачи с работой за 30 дней. «2 из 3»: задача уже есть в двух из трёх сервисов, где она встречается."));
    return shell(body);
  }
}
