// Setup map: what is set up by hand on each machine (this computer, ones added to hc over SSH), where it lives and
// whether it works, plus the accounts that go with it (logins here, passwords in the macOS Keychain). The data is one JSON file per machine in machines/ next to this file; bin/setup-map reads it
// and runs the checks (on other machines through hc exec), the same script agents use from a terminal.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, exec, appHome, writeTextFile, shared } from "herdr";

const RANK = { bad: 3, warn: 2, off: 1, ok: 0, info: 0 };
const LABEL = { ok: "работает", bad: "сломано", warn: "внимание", off: "нет связи", info: "" };

function store(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function keep(key, value) {
  try { localStorage.setItem(key, value); } catch { }
}

function tool(args, timeout = 90000) {
  const script = `${appHome()}/bin/setup-map`;
  return exec("sh", ["-c", 'exec python3 -I "$0" "$@"', script, ...args], { timeout });
}

export default class SetupMap extends View {
  init(_props, cx) {
    this.machines = null;
    this.error = null;
    this.results = {};
    this.checking = false;
    this.checkedAt = null;
    this.fixing = {};
    this.fixOut = {};
    this.copied = null;
    this.editing = {};   // "<machine>/<account>" -> InputState while a password is typed
    this.revealed = {};  // "<machine>/<account>" -> the password, shown for a short while
    this.accMsg = {};
    this.sel = store("machine", "");
    cx.spawn(async (cx) => {
      try {
        const r = await tool(["dump"], 15000);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
        this.machines = JSON.parse(r.stdout);
        if (!this.machines.some((m) => m.id === this.sel)) this.sel = this.machines[0]?.id ?? "";
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
      this.check(cx);
    });
  }

  check(cx) {
    if (this.checking || !this.machines?.length) return;
    this.checking = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await tool(["check", "--json"]);
        if (r.code === 0) { this.results = JSON.parse(r.stdout); this.checkedAt = new Date(); }
        else this.error = (r.stderr || r.stdout || `exit ${r.code}`).trim();
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.checking = false;
        cx.notify();
      }
    });
  }

  fix(cx, m, it) {
    const key = `${m.id}/${it.id}`;
    if (this.fixing[key]) return;
    this.fixing[key] = true;
    this.fixOut[key] = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await tool(["fix", m.id, it.id], 130000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      const text = (r.stdout + "\n" + r.stderr).trim();
      this.fixOut[key] = { ok: r.code === 0, text: text || (r.code === 0 ? "готово" : `exit ${r.code}`) };
      this.fixing[key] = false;
      cx.notify();
      // the result shows; the item's state follows after a fresh check
      cx.timer.after(3000, (cx) => this.check(cx));
    });
  }

  editPw(cx, m, a) {
    const key = `${m.id}/${a.id}`;
    if (this.editing[key]) return;
    const st = InputState.new({ placeholder: "пароль" });
    st.set_masked(true);
    st.on("submit", (_e, cx) => this.savePw(cx, m, a));
    this.editing[key] = st;
    this.accMsg[key] = null;
    st.focus();
    cx.notify();
  }

  cancelPw(cx, key) {
    this.editing[key]?.release();
    delete this.editing[key];
    cx.notify();
  }

  // The password goes to a file in a private folder and from there through the script into the Keychain: it never
  // shows in a process list, and the script deletes the file right after reading it.
  savePw(cx, m, a) {
    const key = `${m.id}/${a.id}`;
    const st = this.editing[key];
    const pw = st?.value() ?? "";
    if (!pw) return;
    this.accMsg[key] = { text: "сохраняю…" };
    cx.notify();
    cx.spawn(async (cx) => {
      const dir = `${appHome()}/.cache/setup-map`;
      const path = `${dir}/pw-${Date.now()}`;
      let r;
      try {
        await exec("sh", ["-c", 'umask 077; mkdir -p "$0" && chmod 700 "$0"', dir]);
        await writeTextFile(path, pw, null);
        r = await tool(["secret", "set", m.id, a.id, "--file", path], 20000);
      } catch (e) {
        r = { code: 1, stderr: String(e?.message ?? e) };
        exec("rm", ["-f", path]).catch(() => {});
      }
      if (r.code === 0) {
        a.saved = true;
        this.accMsg[key] = { text: "сохранено в Связке ключей", ok: true };
        this.cancelPw(cx, key);
      } else this.accMsg[key] = { text: (r.stderr || r.stdout || "не сохранилось").trim(), bad: true };
      cx.notify();
    });
  }

  // reveal: show it for 15 s; otherwise copy it
  getPw(cx, m, a, reveal) {
    const key = `${m.id}/${a.id}`;
    if (reveal && this.revealed[key] != null) { delete this.revealed[key]; cx.notify(); return; }
    cx.spawn(async (cx) => {
      const r = await tool(["secret", "get", m.id, a.id], 20000).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (r.code !== 0) { this.accMsg[key] = { text: (r.stderr || "не нашёлся").trim(), bad: true }; cx.notify(); return; }
      if (reveal) {
        this.revealed[key] = r.stdout;
        cx.timer.after(15000, (cx) => { delete this.revealed[key]; cx.notify(); });
      } else {
        cx.write_to_clipboard(r.stdout);
        this.accMsg[key] = { text: "пароль скопирован", ok: true };
        cx.timer.after(2000, (cx) => { if (this.accMsg[key]?.ok) { this.accMsg[key] = null; cx.notify(); } });
      }
      cx.notify();
    });
  }

  // Screen sharing (⌘⌥0, rail.hide): a machine of a hidden world (its hc name or `world`, shared "worlds.hidden") and
  // items marked with a hidden `world` (this Mac's ways into WB) aren't shown; the checks still run.
  // The texts of what stays drop the sentences (and path lines) that name a hidden world as a word ("доступ к WB").
  shownMachines() {
    const h = new Set(shared("worlds.hidden") ?? []);
    if (!h.size) return this.machines;
    const names = [...h].map((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w}($|[^\\p{L}\\p{N}])`, "iu"));
    const named = (x) => names.some((r) => r.test(String(x)));
    const clean = (text) => (typeof text === "string" ? text.split(/(?<=[.!?])\s+/).filter((x) => !named(x)).join(" ") : text);
    return this.machines.filter((m) => ![m.machine, m.id, m.world].some((x) => x && h.has(x)))
      .map((m) => ({ ...m, about: clean(m.about), items: (m.items ?? []).filter((it) => !(it.world && h.has(it.world)))
        .map((it) => ({ ...it, what: clean(it.what), notes: clean(it.notes), where: Array.isArray(it.where) ? it.where.filter((x) => !named(x)) : it.where })) }));
  }

  worst(m) {
    const res = this.results[m.id] ?? {};
    let w = null;
    for (const it of m.items ?? []) {
      const l = res[it.id]?.level;
      if (l && RANK[l] >= 2 && (!w || RANK[l] > RANK[w])) w = l;
    }
    return w;
  }

  counts(m) {
    const res = this.results[m.id] ?? {};
    const n = { bad: 0, warn: 0 };
    for (const it of m.items ?? []) { const l = res[it.id]?.level; if (l === "bad" || l === "warn") n[l]++; }
    return n;
  }

  render(cx) {
    const t = theme();
    const shade = (level) => ({ ok: t.ansi2, warn: t.ansi3, bad: t.ansi1, off: t.dim, info: t.dim }[level] ?? t.border);
    const stop = (_e, cx) => cx.stop_propagation();
    const btn = (id, label, fn, opts = {}) => div().id(id).flex_none().h(26).px(10).flex().items_center().rounded(6).text_size(12)
      .when(opts.primary, (x) => x.bg(t.solid).text_color(t.solid_foreground))
      .when(!opts.primary, (x) => x.border_1().border_color(t.border).text_color(t.muted).bg(t.popover))
      .cursor_pointer().hover((s) => s.opacity(0.85)).on_mouse_down("left", stop).on_click((_e, cx) => fn(cx)).child(label);
    const dot = (color) => div().flex_none().w(8).h(8).rounded(4).bg(color);

    const when = this.checkedAt ? `проверено ${String(this.checkedAt.getHours()).padStart(2, "0")}:${String(this.checkedAt.getMinutes()).padStart(2, "0")}` : "";
    const header = h_flex().px(14).py(10).gap(10).items_center().border_b(1).border_color(t.border).bg(t.chrome)
      .child(div().text_size(15).font_semibold().child("Setup"))
      .child(div().text_size(11.5).text_color(t.dim).child("что настроено руками на каждой машине, где лежит и работает ли"))
      .child(div().flex_1())
      .child(div().text_size(11).text_color(t.dim).child(this.checking ? "проверяю…" : when))
      .child(btn("check", this.checking ? "Проверяю…" : "↻ Проверить", (cx) => this.check(cx), { primary: true }))
      .child(btn("close", "✕", () => closeOverlay(props().overlay)));

    if (!this.machines) {
      return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(header)
        .child(div().p(14).text_size(12).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? "загрузка…"));
    }
    if (!this.machines.length) {
      return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(header)
        .child(div().p(14).text_size(12).text_color(t.dim).child(`Машин нет. Опиши их в ${appHome()}/mods/setup-map/machines/<имя>.json (пример: example.json рядом).`));
    }

    const shown = this.shownMachines();
    const side = v_flex().id("sm-side").flex_none().w(210).h_full().p(8).gap(2).border_r(1).border_color(t.border).overflow_y_scrollbar()
      .children(shown.map((m) => {
        const n = this.counts(m);
        const on = m.id === this.sel;
        const w = this.worst(m);
        return v_flex().id(`sm-m-${m.id}`).px(10).py(7).gap(1).rounded(6).cursor_pointer()
          .bg(on ? t.selected : t.popover).hover((s) => s.bg(on ? t.selected : t.hover))
          .on_click((_e, cx) => { this.sel = m.id; keep("machine", m.id); cx.notify(); })
          .child(h_flex().gap(7).items_center()
            .child(dot(this.results[m.id] ? shade(w ?? "ok") : t.border))
            .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(m.title || m.id)))
          .child(div().pl(15).text_size(11).text_color(t.dim).truncate()
            .child([m.machine || "этот компьютер", n.bad ? `сломано ${n.bad}` : "", n.warn ? `внимание ${n.warn}` : ""].filter(Boolean).join(" · ")));
      }));

    const m = shown.find((x) => x.id === this.sel) ?? shown[0];
    const res = this.results[m.id] ?? {};
    const groups = [];
    for (const it of m.items ?? []) {
      const g = groups[groups.length - 1];
      if (g && g.name === (it.group ?? "")) g.items.push(it); else groups.push({ name: it.group ?? "", items: [it] });
    }

    const pathRow = (id, p) => {
      const done = this.copied === id;
      return div().id(id).text_size(11.5).font_family("JetBrains Mono").text_color(done ? t.ansi2 : t.muted)
        .cursor_pointer().hover((s) => s.text_color(t.foreground)).tooltip("Скопировать")
        .on_click((_e, cx) => {
          cx.write_to_clipboard(p.replace(/ \(.*\)$/, "").replace(/ → .*$/, ""));
          this.copied = id;
          cx.notify();
          cx.timer.after(1200, (cx) => { if (this.copied === id) { this.copied = null; cx.notify(); } });
        })
        .child(done ? `скопировано: ${p}` : p);
    };

    const card = (it) => {
      const r = res[it.id];
      const key = `${m.id}/${it.id}`;
      const out = this.fixOut[key];
      const level = r?.level;
      const showFix = it.fix && (level === "bad" || level === "warn" || this.fixing[key]);
      return v_flex().id(`sm-i-${it.id}`).gap(5).p(10).rounded(8).border_1()
        .border_color(level === "bad" ? t.ansi1 : t.border).bg(t.background)
        .child(h_flex().gap(8).items_center()
          .child(dot(it.check ? (r ? shade(level) : this.checking ? t.working : t.border) : t.background))
          .child(div().flex_none().text_size(13).font_semibold().child(it.name))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(level && level !== "info" ? shade(level) : t.muted)
            .child(r ? r.text || LABEL[level] : ""))
          .when(Boolean(it.fix), (x) => x.when(showFix || Boolean(out), (x) => x.child(btn(`sm-fix-${it.id}`,
            this.fixing[key] ? "…" : it.fix_label || "Исправить", (cx) => this.fix(cx, m, it))))))
        .when(Boolean(r?.detail), (x) => x.child(div().text_size(11.5).text_color(level === "bad" || level === "warn" ? shade(level) : t.dim).child(r.detail)))
        .when(Boolean(it.what), (x) => x.child(div().text_size(12).text_color(t.muted).child(it.what)))
        .when((it.where ?? []).length > 0, (x) => x.child(v_flex().gap(1).pt(2).children(it.where.map((p, i) => pathRow(`sm-p-${it.id}-${i}`, p)))))
        .when(Boolean(it.notes), (x) => x.child(div().text_size(11.5).text_color(t.dim).child(it.notes)))
        .when(Boolean(out), (x) => x.child(div().p(8).rounded(6).bg(t.popover).text_size(11).font_family("JetBrains Mono")
          .text_color(out.ok ? t.muted : t.ansi1).child(out.text.split("\n").slice(-6).join("\n"))));
    };

    const account = (a) => {
      const key = `${m.id}/${a.id}`;
      const st = this.editing[key];
      const msg = this.accMsg[key];
      const field = (label, value, id) => h_flex().gap(8).items_center().text_size(12)
        .child(div().flex_none().w(64).text_color(t.dim).child(label))
        .child(pathRow(id, value));
      let pwRow;
      if (st) {
        pwRow = h_flex().gap(6).items_center()
          .child(div().flex_none().w(64).text_size(12).text_color(t.dim).child("Пароль"))
          .child(div().id(`sm-pw-in-${a.id}`).w(260).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.accent)
            .cursor_text().on_mouse_down("left", stop).child(Input.new(st).h_full().text_size(12).text_color(t.foreground)))
          .child(btn(`sm-pw-save-${a.id}`, "Сохранить", (cx) => this.savePw(cx, m, a), { primary: true }))
          .child(btn(`sm-pw-cancel-${a.id}`, "Отмена", (cx) => this.cancelPw(cx, key)));
      } else if (a.saved) {
        const shown = this.revealed[key];
        pwRow = h_flex().gap(6).items_center()
          .child(div().flex_none().w(64).text_size(12).text_color(t.dim).child("Пароль"))
          .child(div().min_w(120).text_size(11.5).font_family("JetBrains Mono").text_color(t.muted).child(shown ?? "••••••••"))
          .child(btn(`sm-pw-show-${a.id}`, shown != null ? "Скрыть" : "Показать", (cx) => this.getPw(cx, m, a, true)))
          .child(btn(`sm-pw-copy-${a.id}`, "Копировать", (cx) => this.getPw(cx, m, a, false)))
          .child(btn(`sm-pw-edit-${a.id}`, "Изменить", (cx) => this.editPw(cx, m, a)));
      } else {
        pwRow = h_flex().gap(6).items_center()
          .child(div().flex_none().w(64).text_size(12).text_color(t.dim).child("Пароль"))
          .child(div().text_size(12).text_color(t.ansi3).child("не сохранён"))
          .child(btn(`sm-pw-add-${a.id}`, "Сохранить пароль", (cx) => this.editPw(cx, m, a), { primary: true }));
      }
      return v_flex().id(`sm-a-${a.id}`).gap(6).p(10).rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(13).font_semibold().child(a.name || a.id))
          .when(Boolean(a.url), (x) => x.child(div().id(`sm-a-url-${a.id}`).min_w(0).truncate().text_size(11.5).text_color(t.accent)
            .cursor_pointer().hover((s) => s.opacity(0.8)).tooltip("Открыть в браузере")
            .on_click(() => { exec("open", [a.url]).catch(() => {}); }).child(a.url))))
        .when(Boolean(a.login), (x) => x.child(field("Логин", a.login, `sm-a-login-${a.id}`)))
        .when(Boolean(a.email), (x) => x.child(field("Почта", a.email, `sm-a-email-${a.id}`)))
        .child(pwRow)
        .when(Boolean(msg), (x) => x.child(div().text_size(11.5).text_color(msg.bad ? t.ansi1 : msg.ok ? t.ansi2 : t.dim).child(msg.text)))
        .when(Boolean(a.notes), (x) => x.child(div().text_size(11.5).text_color(t.dim).child(a.notes)));
    };
    const accounts = m.accounts ?? [];

    const body = v_flex().id("sm-body").flex_1().min_w(0).h_full().overflow_y_scrollbar().p(14).gap(14)
      .child(v_flex().gap(4)
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(16).font_semibold().child(m.title || m.id))
          .child(div().text_size(11.5).text_color(t.dim).child(m.machine ? `hc: ${m.machine}` : "этот компьютер")))
        .when(Boolean(m.about), (x) => x.child(div().text_size(12).text_color(t.muted).child(m.about)))
        .when(Boolean(this.error), (x) => x.child(div().text_size(11.5).text_color(t.ansi1).child(this.error))))
      .when(accounts.length > 0, (x) => x.child(v_flex().gap(8)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Аккаунты"))
        .children(accounts.map((a) => account(a)))))
      .children(groups.map((g, gi) => v_flex().gap(8)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(g.name))
        .children(g.items.map((it) => card(it)))));

    return v_flex().size_full().bg(t.popover).text_color(t.foreground).child(header)
      .child(h_flex().flex_1().min_h(0).items_start().child(side).child(body));
  }
}
