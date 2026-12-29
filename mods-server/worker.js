// Раздача сборки. Игрокам отдаёт опубликованное, админам даёт черновик.
//
// Всё лежит в одном объекте Pack (Durable Object со своей базой SQLite). Он один на всех и делает дела строго по очереди,
// поэтому двое админов не могут затереть друг друга: правка мода проходит, только если он видел его последнюю версию.
//
//   Игрокам:   /pack/pack.toml, index.toml, mods/*.pw.toml (формат packwiz)   /files/<sha256>/<имя>
//   Админам:   /admin/...  и черновик /draft/...  с заголовком Authorization: Bearer <ключ>
//
// Права проверяются только тут. Сами ключи нигде не хранятся, только их sha256: у хозяина в секрете OWNER_HASH,
// у остальных в базе. Удалил человека, и его ключ в ту же секунду не работает.
import { DurableObject } from "cloudflare:workers";
import { changes, problems } from "./check.js";

const KEEP = 10;                                    // сколько прошлых сборок хранить для отката
const PIECE = 1 << 20;                              // файл лежит кусками по 1 МБ
const ROOM = 900 * PIECE, BIGGEST = 200 * PIECE;    // на бесплатном тарифе у объекта 1 ГБ
const HEX = /^[0-9a-f]{64}$/, KEY = /^wl_[A-Za-z0-9_-]{43}$/, ID = /^[a-z][a-z0-9_.-]{1,63}$/;

// Настройки модов: только обычные текстовые файлы и только внутри config
const CONFIG = /^config(\/[A-Za-z0-9а-яА-ЯёЁ_+][A-Za-z0-9а-яА-ЯёЁ _.+-]{0,80}){1,6}\.(toml|json|json5|cfg|properties|txt|snbt)$/;

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const sha = async (data) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data))].map((b) => b.toString(16).padStart(2, "0")).join("");
class Refuse extends Error { constructor(status, text, more) { super(text); this.status = status; this.more = more; } }
const cut = (s, n) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
const quote = (s) => JSON.stringify(String(s));     // строки TOML в кавычках устроены так же, как в JSON

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url), secret = pathname.startsWith("/admin/") || pathname.startsWith("/draft/");
    if (!secret && !/^\/(pack|files)\//.test(pathname)) return json({ error: "Тут только файлы для лаунчера" }, 404);
    // Мусор вместо ключа до базы не доходит
    if (secret && !KEY.test((request.headers.get("authorization") || "").replace(/^Bearer /, ""))) return json({ error: "Ключ не подходит" }, 401);
    return env.PACK.get(env.PACK.idFromName("season")).fetch(request);
  },
};

export class Pack extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS doc (name TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS snap (n INTEGER PRIMARY KEY, at INTEGER, who TEXT, note TEXT, mods TEXT);
      CREATE TABLE IF NOT EXISTS file (sha TEXT PRIMARY KEY, size INTEGER, done INTEGER DEFAULT 0, at INTEGER);
      CREATE TABLE IF NOT EXISTS piece (sha TEXT, i INTEGER, data BLOB, PRIMARY KEY (sha, i));
      CREATE TABLE IF NOT EXISTS people (hash TEXT PRIMARY KEY, name TEXT UNIQUE, at INTEGER, seen INTEGER);
      CREATE TABLE IF NOT EXISTS log (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, who TEXT, what TEXT);`);
  }

  // ---------- База ----------
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  doc(name, or) { const r = this.one("SELECT body FROM doc WHERE name = ?", name); return r ? JSON.parse(r.body) : or; }
  put(name, body) { this.sql.exec("INSERT INTO doc VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body", name, JSON.stringify(body)); }
  log(who, what) { this.sql.exec("INSERT INTO log (at, who, what) VALUES (?, ?, ?)", Date.now(), who, what); this.sql.exec("DELETE FROM log WHERE n <= (SELECT MAX(n) FROM log) - 300"); }
  draft() { return this.doc("draft", { rev: 0, mods: [] }); }
  live() { const r = this.one("SELECT * FROM snap ORDER BY n DESC LIMIT 1"); return r ? { ...r, mods: JSON.parse(r.mods) } : { n: 0, mods: [] }; }
  snaps() { return this.sql.exec("SELECT * FROM snap ORDER BY n DESC").toArray().map((r) => ({ ...r, mods: JSON.parse(r.mods) })); }
  game() { return { minecraft: this.env.MINECRAFT, neoforge: this.env.NEOFORGE }; }

  async fetch(request) {
    try {
      const url = new URL(request.url), path = decodeURIComponent(url.pathname).split("/").slice(1), read = request.method === "GET" || request.method === "HEAD";
      if (path[0] === "pack" && read) return await this.pack(url, path.slice(1), this.live().mods, "/files", request);
      if (path[0] === "files" && read) {
        // Игрок мог начать качать прошлую сборку, поэтому файлы всех сохранённых сборок открыты. Черновик нет
        if (!this.snaps().some((s) => s.mods.some((m) => m.sha === path[1] && m.mode !== "off"))) throw new Refuse(404, "Нет такого файла");
        return this.file(request, path[1]);
      }
      const me = await this.who(request);
      if (path[0] === "draft" && read) return path[1] === "files" ? this.file(request, path[2]) : await this.pack(url, path.slice(1), this.draft().mods, "/draft/files", request);
      if (path[0] === "admin") return json(await this.admin(request, me, path[1], path.slice(2), url.searchParams));
      throw new Refuse(404, "Нет такого адреса");
    } catch (e) {
      if (e instanceof Refuse) return json({ error: e.message, ...e.more }, e.status);
      if (e instanceof URIError || e instanceof SyntaxError) return json({ error: "Запрос не читается" }, 400);
      console.error(e.stack);                       // текст ошибки, без заголовков и ключей
      return json({ error: "Раздача сломалась на этом запросе" }, 500);
    }
  }

  /** Чей это ключ */
  async who(request) {
    const hash = await sha(request.headers.get("authorization").replace(/^Bearer /, ""));
    if (HEX.test(this.env.OWNER_HASH || "") && hash === this.env.OWNER_HASH) return { name: this.env.OWNER_NAME, owner: true };
    const p = this.one("SELECT name, seen FROM people WHERE hash = ?", hash);
    if (!p) throw new Refuse(401, "Ключ не подходит");
    if (Date.now() - (p.seen || 0) > 60000) this.sql.exec("UPDATE people SET seen = ? WHERE hash = ?", Date.now(), hash);
    return { name: p.name, owner: false };
  }

  // ---------- Пак для лаунчера ----------
  async pack(url, path, mods, files, request) {
    // Файл настроек лежит в паке как есть, под своим путём
    const conf = mods.filter((m) => m.kind === "config" && m.mode !== "off").sort((a, b) => a.id < b.id ? -1 : 1);
    if (path[0] === "config") return this.file(request, conf.find((c) => c.file === path.join("/"))?.sha);
    const list = mods.filter((m) => m.kind !== "config" && m.mode !== "off").sort((a, b) => a.id < b.id ? -1 : 1);
    const toml = (m) => `name = ${quote(m.name)}\nfilename = ${quote(m.file)}\nside = "both"\n` + (m.mode === "optional" ? `\n[option]\noptional = true\ndefault = false\ndescription = ${quote(m.about || "")}\n` : "")
      + `\n[download]\nurl = ${quote(`${url.origin}${files}/${m.sha}/${encodeURIComponent(m.file)}`)}\nhash-format = "sha256"\nhash = "${m.sha}"\nsize = ${m.size}\n`;
    const index = async () => 'hash-format = "sha256"\n' + (await Promise.all(list.map(async (m) => `\n[[files]]\nfile = "mods/${m.id}.pw.toml"\nhash = "${await sha(toml(m))}"\nmetafile = true\n`))).join("")
      + conf.map((c) => `\n[[files]]\nfile = ${quote(c.file)}\nhash = "${c.sha}"\n`).join("");
    const one = path[0] === "mods" && list.find((m) => `${m.id}.pw.toml` === path[1]);
    const text = one ? toml(one)
      : path[0] === "index.toml" ? await index()
      : path[0] === "pack.toml" ? `name = ${quote(this.env.PACK_TITLE)}\npack-format = "packwiz:1.1.0"\n\n[index]\nfile = "index.toml"\nhash-format = "sha256"\nhash = "${await sha(await index())}"\n\n[versions]\nminecraft = "${this.env.MINECRAFT}"\nneoforge = "${this.env.NEOFORGE}"\n` : null;
    if (text === null) throw new Refuse(404, "Нет такого файла");
    return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }

  file(request, hash) {
    const f = HEX.test(hash || "") && this.one("SELECT * FROM file WHERE sha = ? AND done = 1", hash);
    if (!f) throw new Refuse(404, "Нет такого файла");
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.get("range") || "")?.[1] || 0);       // докачка с места обрыва
    if (from >= f.size && from) return new Response(null, { status: 416, headers: { "content-range": `bytes */${f.size}` } });
    const headers = { "content-type": "application/java-archive", "content-length": String(f.size - from), "accept-ranges": "bytes", "cache-control": "public, max-age=31536000, immutable" };
    if (from) headers["content-range"] = `bytes ${from}-${f.size - 1}/${f.size}`;
    if (request.method === "HEAD") return new Response(null, { headers });
    let i = Math.floor(from / PIECE), skip = from % PIECE;
    const body = new ReadableStream({ pull: (c) => {
      const p = this.one("SELECT data FROM piece WHERE sha = ? AND i = ?", hash, i++);
      if (!p) return i * PIECE < f.size ? c.error(Error("нет куска")) : c.close();
      c.enqueue(new Uint8Array(p.data).subarray(skip)); skip = 0;
      if (i * PIECE >= f.size) c.close();
    } }, { highWaterMark: 1 });
    return new Response(body.pipeThrough(new FixedLengthStream(f.size - from)), { status: from ? 206 : 200, headers });
  }

  // ---------- Админам ----------
  async admin(request, me, what, rest, q) {
    const M = request.method, body = M === "POST" ? await request.json() : null;
    if (what === "me" && M === "GET") return me;
    if (what === "state" && M === "GET") return this.state(me);
    if (what === "files") return this.upload(request, me, rest, q);
    if (what === "mods" && M === "POST") return rest[0] ? this.edit(me, rest[0], body) : this.add(me, body);
    if (what === "mods" && M === "DELETE") return this.remove(me, rest[0], q.get("seen"));
    if (what === "undo" && M === "POST") return this.undo(me, body);
    if (what === "publish" && M === "POST") return this.publish(me, body);
    if (what === "restore" && M === "POST") return this.restore(me, body);
    if (what === "server" && M === "POST") return this.server(me, body);
    if (what === "people") return this.people(me, M, rest, body);
    throw new Refuse(404, "Нет такого действия");
  }

  state(me) {
    const draft = this.draft(), live = this.live(), server = this.doc("server", null);
    return { me, rev: draft.rev, mods: draft.mods, game: this.game(), changes: changes(live.mods, draft.mods), problems: problems(draft.mods, this.game(), server),
      live: live.n ? { n: live.n, at: live.at, who: live.who, note: live.note } : null,
      history: this.snaps().map(({ mods, ...s }) => ({ ...s, count: mods.filter((m) => m.kind !== "config" && m.mode !== "off").length })),
      server: server && { at: server.at, who: server.who, count: server.mods.length },
      log: this.sql.exec("SELECT at, who, what FROM log ORDER BY n DESC LIMIT 40").toArray(),
      people: me.owner ? this.sql.exec("SELECT name, at, seen FROM people ORDER BY at").toArray() : undefined };
  }

  /** Меняет один мод в черновике. seen: какую версию мода видел человек. Успел другой, значит отказ, а не затирание */
  change(me, id, seen, make, say) {
    const d = this.draft(), i = d.mods.findIndex((m) => m.id === id), was = d.mods[i], stamp = was ? was.stamp : "";
    if ((seen ?? "") !== stamp) throw new Refuse(409, was ? `${was.name} только что изменил ${was.who}. Посмотри, что там, и реши ещё раз` : "Этот мод уже удалили", { conflict: id });
    const now = make(was);
    if (now) { Object.assign(now, { who: me.name, at: Date.now(), stamp: crypto.randomUUID() }); if (i < 0) d.mods.push(now); else d.mods[i] = now; } else if (i >= 0) d.mods.splice(i, 1);
    d.rev++; this.put("draft", d); this.log(me.name, say(was, now));
    return this.state(me);
  }

  add(me, { mod, seen }) {
    const f = HEX.test(mod?.sha || "") && this.one("SELECT size FROM file WHERE sha = ? AND done = 1", mod.sha);
    if (!f) throw new Refuse(400, "Сначала загрузи сам файл");
    if (mod.kind === "config") return this.addConfig(me, mod, f.size, seen);
    if (!ID.test(mod.id || "") || mod.id.includes(".")) throw new Refuse(400, "У мода странный id");
    const file = String(mod.file || "");
    if (!/^[^\\/:*?"<>|\u0000-\u001f]{1,150}\.jar$/i.test(file) || file.startsWith(".")) throw new Refuse(400, "Плохое имя файла");
    const list = (v, map) => (Array.isArray(v) ? v : []).slice(0, 300).map(map);
    const clean = { id: mod.id, name: cut(mod.name, 80) || mod.id, version: cut(mod.version, 60) || "?", file, sha: mod.sha, size: f.size, note: cut(mod.note, 200),
      gives: list(mod.gives, (g) => ({ id: cut(g.id, 64), version: cut(g.version, 60), ...(g.inner && { inner: true }) })),
      needs: list(mod.needs, (n) => ({ id: cut(n.id, 64), type: cut(n.type, 20).toLowerCase(), range: cut(n.range, 80), side: cut(n.side, 10).toUpperCase() })) };
    // Два мода с одинаковым именем файла легли бы игроку друг на друга
    const twin = this.draft().mods.find((m) => m.id !== clean.id && m.file.toLowerCase() === file.toLowerCase());
    if (twin) throw new Refuse(400, `Файл с таким именем уже есть, это ${twin.name}`);
    return this.change(me, clean.id, seen, (was) => ({ mode: "on", about: "", ...was, ...clean }), (was, now) => was ? `${now.name}: ${was.version} → ${now.version}` : `добавил ${now.name} ${now.version}`);
  }
  /** Файл настроек. id делаем из пути: у модов точек в id не бывает, поэтому они не пересекутся */
  addConfig(me, { file, sha, note }, size, seen) {
    if (!CONFIG.test(file || "") || /\.\.|[ .]\//.test(file)) throw new Refuse(400, "Такой файл настроек положить нельзя");
    if (size > PIECE) throw new Refuse(400, "Файл настроек больше 1 МБ");
    const id = file.toLowerCase().replaceAll("/", ".");
    return this.change(me, id, seen, (was) => ({ mode: "on", about: "", ...was, kind: "config", id, name: file, version: "", file, sha, size, note: cut(note, 200), gives: [], needs: [] }), (was) => `${was ? "обновил" : "добавил"} настройки ${file}`);
  }
  edit(me, id, { seen, mode, about, note }) {
    if (mode !== undefined && !["on", "optional", "off"].includes(mode)) throw new Refuse(400, "Нет такого режима");
    return this.change(me, id, seen, (was) => { if (!was) throw new Refuse(404, "Этот мод уже удалили"); if (was.kind === "config" && mode === "optional") throw new Refuse(400, "Настройки по желанию не бывают"); return { ...was, ...(mode && { mode }), ...(about !== undefined && { about: cut(about, 300) }), ...(note !== undefined && { note: cut(note, 200) }) }; },
      (was, now) => mode && mode !== was.mode ? `${now.name}: ${{ on: "всем", optional: "по желанию", off: "выключен" }[mode]}` : `${now.name}: поправил описание`);
  }
  remove(me, id, seen) { return this.change(me, id, seen, () => null, (was) => `убрал ${was?.name} ${was?.version}`); }
  /** Вернуть мод в черновике к тому, что у игроков */
  undo(me, { id, seen }) { const old = this.live().mods.find((m) => m.id === id); return this.change(me, id, seen, () => old ? { ...old } : null, (was, now) => `отменил правку: ${(now || was).name}`); }

  publish(me, { rev, note, anyway }) {
    const d = this.draft(), live = this.live(), diff = changes(live.mods, d.mods);
    if (rev !== d.rev) throw new Refuse(409, "Пока ты смотрел, черновик изменился. Проверь список ещё раз", { conflict: "draft" });
    if (!diff.length) throw new Refuse(400, "Публиковать нечего: у игроков уже то же самое");
    if (!d.mods.some((m) => m.mode !== "off")) throw new Refuse(400, "В сборке не осталось ни одного мода");
    const bad = problems(d.mods, this.game(), null).filter((p) => p.stop);
    if (bad.length && !anyway) throw new Refuse(422, bad[0].text, { problems: bad });
    return this.release(me, d.mods, cut(note, 300), `опубликовал №${live.n + 1}, изменений: ${diff.length}${bad.length ? ", несмотря на предупреждения" : ""}`);
  }
  restore(me, { n, live }) {
    const now = this.live(), s = this.snaps().find((s) => s.n === n);
    if (live !== now.n) throw new Refuse(409, "Сборку только что сменили. Посмотри историю ещё раз", { conflict: "live" });
    if (!s || s.n === now.n) throw new Refuse(404, "К этой сборке вернуться нельзя");
    return this.release(me, s.mods, `Возврат к №${n}`, `вернул игрокам сборку №${n}`);
  }
  release(me, mods, note, say) {
    for (const m of mods) if (m.mode !== "off" && !this.one("SELECT 1 AS ok FROM file WHERE sha = ? AND done = 1", m.sha)) throw new Refuse(500, `Файла ${m.file} нет на раздаче`);
    this.sql.exec("INSERT INTO snap (n, at, who, note, mods) VALUES (?, ?, ?, ?, ?)", this.live().n + 1, Date.now(), me.name, note, JSON.stringify(mods));
    this.sql.exec("DELETE FROM snap WHERE n <= (SELECT MAX(n) FROM snap) - ?", KEEP);
    this.log(me.name, say); this.sweep();
    return this.state(me);
  }

  /** Список модов на игровом сервере. Сами файлы не загружаются, нужен только для предупреждений */
  server(me, { mods }) {
    if (!Array.isArray(mods) || !mods.length || mods.length > 500) throw new Refuse(400, "Список пустой или слишком длинный");
    this.put("server", { at: Date.now(), who: me.name, mods: mods.map((m) => ({ id: cut(m.id, 64), version: cut(m.version, 60), sha: cut(m.sha, 64) })) });
    this.log(me.name, `обновил список модов сервера: ${mods.length}`);
    return this.state(me);
  }

  // ---------- Файлы: приходят кусками, оборвалось, досылаем только недостающие ----------
  async upload(request, me, [hash, part], q) {
    if (!HEX.test(hash || "")) throw new Refuse(400, "Плохой хеш");
    const f = this.one("SELECT * FROM file WHERE sha = ?", hash);
    if (request.method === "GET") return { done: !!f?.done, have: f ? this.sql.exec("SELECT i FROM piece WHERE sha = ?", hash).toArray().map((p) => p.i) : [], piece: PIECE };
    if (request.method !== "PUT") throw new Refuse(404, "Нет такого действия");
    if (f?.done) return { done: true };               // готовый файл не перезаписать: на него могут ссылаться живые сборки
    if (part === "done") {
      const got = f && this.one("SELECT COUNT(*) AS n, SUM(LENGTH(data)) AS size FROM piece WHERE sha = ?", hash);
      if (!got || got.size !== f.size) throw new Refuse(400, "Дошли не все куски");
      const digest = new crypto.DigestStream("SHA-256"), w = digest.getWriter();
      for (let i = 0; i < got.n; i++) await w.write(this.one("SELECT data FROM piece WHERE sha = ? AND i = ?", hash, i).data);
      await w.close();
      const real = [...new Uint8Array(await digest.digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (real !== hash) { this.drop(hash); throw new Refuse(400, "Файл дошёл с ошибкой, загрузи ещё раз"); }
      this.sql.exec("UPDATE file SET done = 1, at = ? WHERE sha = ?", Date.now(), hash);
      return { done: true };
    }
    const size = Number(q.get("size")), i = Number(part), data = await request.arrayBuffer();
    if (!Number.isInteger(size) || size < 1 || size > BIGGEST) throw new Refuse(400, "Файл слишком большой");
    if (!Number.isInteger(i) || i < 0 || i * PIECE >= size || data.byteLength !== Math.min(PIECE, size - i * PIECE)) throw new Refuse(400, "Кусок не того размера");
    if (!this.one("SELECT 1 AS ok FROM file WHERE sha = ?", hash)) {
      if (this.used() + size > ROOM) this.sweep();
      if (this.used() + size > ROOM) throw new Refuse(507, "На раздаче кончилось место");
      this.sql.exec("INSERT INTO file (sha, size, at) VALUES (?, ?, ?)", hash, size, Date.now());
    }
    this.sql.exec("INSERT OR REPLACE INTO piece VALUES (?, ?, ?)", hash, i, data);
    return { ok: true };
  }
  used() { return this.one("SELECT COALESCE(SUM(size), 0) AS s FROM file").s; }
  drop(hash) { this.sql.exec("DELETE FROM piece WHERE sha = ?", hash); this.sql.exec("DELETE FROM file WHERE sha = ?", hash); }
  /** Убирает файлы, которых нет ни в черновике, ни в сохранённых сборках. Свежие не трогает: их могли загрузить секунду назад */
  sweep() {
    const need = new Set([this.draft(), ...this.snaps()].flatMap((s) => s.mods.map((m) => m.sha)));
    for (const f of this.sql.exec("SELECT sha FROM file WHERE at < ?", Date.now() - 3600e3).toArray()) if (!need.has(f.sha)) this.drop(f.sha);
  }

  // ---------- Люди. Только для хозяина ----------
  people(me, method, [name], body) {
    if (!me.owner) throw new Refuse(403, "Людей добавляет и убирает только " + this.env.OWNER_NAME);
    if (method === "POST") {
      const who = cut(body.name, 24);
      if (!who || !HEX.test(body.hash || "")) throw new Refuse(400, "Нужны имя и ключ");
      if (who === this.env.OWNER_NAME || this.one("SELECT 1 AS ok FROM people WHERE name = ?", who)) throw new Refuse(400, "Такое имя уже есть. Сначала убери прежний ключ");
      this.sql.exec("INSERT INTO people (hash, name, at) VALUES (?, ?, ?)", body.hash, who, Date.now());
      this.log(me.name, `дал доступ: ${who}`);
    } else if (method === "DELETE") {
      if (!this.one("SELECT 1 AS ok FROM people WHERE name = ?", name || "")) throw new Refuse(404, "Такого человека нет");
      this.sql.exec("DELETE FROM people WHERE name = ?", name);
      this.log(me.name, `забрал доступ: ${name}`);
    } else throw new Refuse(404, "Нет такого действия");
    return this.state(me);
  }
}
