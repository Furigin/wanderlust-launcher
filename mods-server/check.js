// Проверка сборки: уживутся ли моды. Правила те же, по которым NeoForge решает, пускать ли игру.
//   problems(mods, { minecraft, neoforge }, server) -> [{ stop, id, text }]
// stop: true  игра не запустится, публиковать нельзя (только осознанно). false: просто предупреждение.

// ---------- Версии, как их сравнивает Maven ----------
const WORDS = { alpha: -5, a: -5, beta: -4, b: -4, milestone: -3, m: -3, rc: -2, cr: -2, snapshot: -1, "": 0, ga: 0, final: 0, release: 0, sp: 1 };
const split = (v) => String(v).toLowerCase().split("+")[0].match(/\d+|[a-z]+/g) || [];       // хвост после + на порядок не влияет
const weight = (t) => t === undefined ? [1, 0] : /^\d/.test(t) ? [1, Number(t)] : [0, WORDS[t] ?? 2];
export function compare(a, b) {
  const x = split(a), y = split(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [ka, va] = weight(x[i]), [kb, vb] = weight(y[i]);
    // слово против числа или пустоты: beta и rc раньше, остальное позже
    const p = ka === kb ? va - vb : ka ? (vb < 0 ? 1 : va ? 1 : -1) : (va < 0 ? -1 : vb ? -1 : 1);
    if (p) return Math.sign(p);
  }
  return 0;
}
// Диапазоны: [1.0,2.0)  [1.0,)  (,2.0]  [1.0]  [1,2),[3,)  Просто «1.0» значит «желательно», подходит всё
export function fits(version, range) {
  const r = String(range || "").replace(/\s/g, "");
  if (!r || r === "*" || !/[\[\(]/.test(r)) return true;
  const parts = r.match(/[\[\(][^\]\)]*[\]\)]/g) || [];
  return !parts.length || parts.some((p) => {
    const from = p[0] === "[", to = p.at(-1) === "]", [lo, hi] = p.slice(1, -1).split(",");
    if (hi === undefined) return compare(version, lo) === 0;
    const a = lo ? compare(version, lo) : 1, b = hi ? compare(version, hi) : -1;
    return (a > 0 || (from && a === 0)) && (b < 0 || (to && b === 0));
  });
}
const say = (r) => {
  const m = /^([\[\(])([^,\]\)]*)(,?)([^\]\)]*)([\]\)])$/.exec(String(r).replace(/\s/g, ""));
  if (!m) return String(r);
  const [, , lo, comma, hi] = m;
  return !comma ? `ровно ${lo}` : lo && hi ? `от ${lo} до ${hi}` : lo ? `${lo} или новее` : hi ? `до ${hi}` : "любая";
};

export function problems(mods, game, server = null) {
  const out = [], on = mods.filter((m) => m.mode !== "off"), add = (stop, m, text) => out.push({ stop, id: m.id, text: `${m.name}: ${text}` });
  // Кто что даёт. Вложенные библиотеки NeoForge разбирает сам, поэтому повторы среди них не беда
  const have = new Map();
  for (const m of on) for (const g of m.gives) {
    const was = have.get(g.id);
    if (was && was.mod !== m && !g.inner && !was.inner) add(true, m, `то же самое, что ${was.mod.name}. Оставь что-то одно`);
    if (!was || (was.inner && !g.inner) || (was.inner && g.inner && compare(g.version, was.version) > 0)) have.set(g.id, { ...g, mod: m });
  }
  const off = new Map(mods.filter((m) => m.mode === "off").flatMap((m) => m.gives.map((g) => [g.id, m])));
  for (const m of on) for (const d of m.needs) {
    if (d.side === "SERVER") continue;                                    // нужно только на сервере
    const base = { minecraft: game.minecraft, neoforge: game.neoforge }[d.id];
    if (base) { if (d.type !== "incompatible" && !fits(base, d.range)) add(true, m, `не для этой игры. Ему нужен ${d.id === "minecraft" ? "Minecraft" : "NeoForge"} ${say(d.range)}, а у нас ${base}`); continue; }
    if (["java", "forge", "fml"].includes(d.id)) continue;
    const h = have.get(d.id);
    if (d.type === "incompatible") { if (h && fits(h.version, d.range)) add(true, m, `не работает вместе с ${h.mod.name}`); continue; }
    if (d.type === "discouraged") { if (h && fits(h.version, d.range)) add(false, m, `плохо уживается с ${h.mod.name}`); continue; }
    if (!h) { if (d.type === "required") add(true, m, off.has(d.id) ? `нужен ${off.get(d.id).name}, а он выключен` : `не хватает мода ${d.id}${d.range ? ` (${say(d.range)})` : ""}`); continue; }
    if (!fits(h.version, d.range)) add(true, m, `нужен ${h.mod.name} ${say(d.range)}, а стоит ${h.version}`);
    else if (d.type === "required" && m.mode === "on" && h.mod !== m && h.mod.mode === "optional") add(true, m, `нужен ${h.mod.name}, а он по желанию. Поставь его всем`);
  }
  if (server) {
    const there = new Map(server.mods.map((s) => [s.id, s]));
    for (const m of on) { const s = there.get(m.id); if (s && s.sha !== m.sha) add(false, m, s.version === m.version ? `на сервере другой файл той же версии ${s.version}. Проверь, что это не разные сборки` : `на сервере ${s.version}, а тут ${m.version}. Пока там не обновить, игроков может не пустить`); }
  }
  return out;
}

/** Чем черновик отличается от того, что у игроков */
export function changes(now, draft) {
  const a = new Map(now.map((m) => [m.id, m])), b = new Map(draft.map((m) => [m.id, m])), out = [];
  for (const m of draft) {
    const o = a.get(m.id);
    if (!o) { if (m.mode !== "off") out.push({ id: m.id, name: m.name, what: "add", kind: m.kind, to: m.version, who: m.who, at: m.at, note: m.note }); }
    else if (o.sha !== m.sha || o.mode !== m.mode || o.about !== m.about) out.push({ id: m.id, name: m.name, kind: m.kind, what: o.sha !== m.sha ? "file" : o.mode !== m.mode ? "mode" : "about", from: o.version, to: m.version, mode: m.mode, was: o.mode, who: m.who, at: m.at, note: m.note });
  }
  for (const o of now) if (!b.has(o.id) && o.mode !== "off") out.push({ id: o.id, name: o.name, kind: o.kind, what: "remove", from: o.version });
  return out;
}
