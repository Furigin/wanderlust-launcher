// Проверка сервера на этом же компьютере: node test.mjs. Настоящую раздачу не трогает, данные лежат во временной папке.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { compare, fits, problems, changes } from "./check.js";

let bad = 0;
const ok = (name, v, extra = "") => { if (!v) bad++; console.log((v ? "  да   " : "  НЕТ  ") + name + (v ? "" : "  " + JSON.stringify(extra))); };
const sha = (b) => createHash("sha256").update(b).digest("hex"), newKey = () => "wl_" + randomBytes(32).toString("base64url");

console.log("Версии и совместимость");
for (const [a, b, r] of [["1.0", "1.0.0", 0], ["1.10", "1.9", 1], ["2.0-beta.1", "2.0", -1], ["26.2.0.75", "26.2.0.8-beta", 1], ["1.0-rc1", "1.0-beta2", 1], ["0.6.27c", "0.6.27b", 1], ["2.6.21+26.2", "2.6.21", 0]]) ok(`${a} и ${b}`, compare(a, b) === r, compare(a, b));
for (const [v, r, want] of [["26.2", "[26.2]", true], ["26.2", "[26.2,26.3)", true], ["26.2", "[1.21.1,1.21.2)", false], ["26.2.0.75", "[26.2.0.8-beta,)", true], ["1.5", "(,1.5)", false], ["3", "[1,2),[3,)", true], ["1", "*", true], ["9", "1.0", true]]) ok(`${v} в ${r}`, fits(v, r) === want);
const M = (id, version, x = {}) => ({ id, name: id, version, sha: id + version, mode: "on", gives: [{ id, version }], needs: [], ...x }), G = { minecraft: "26.2", neoforge: "26.2.0.75" };
const need = (id, range = "", type = "required", side = "BOTH") => ({ id, range, type, side });
const P = (mods, srv) => problems(mods, G, srv).map((p) => (p.stop ? "стоп " : "предупр ") + p.text);
ok("всё хорошо", !P([M("a", "1", { needs: [need("b", "[1,)"), need("minecraft", "[26.2]")] }), M("b", "2")]).length);
ok("не хватает зависимости", P([M("a", "1", { needs: [need("b")] })])[0]?.includes("не хватает мода b"));
ok("зависимость старая", P([M("a", "1", { needs: [need("b", "[3,)")] }), M("b", "2")])[0]?.includes("3 или новее"));
ok("зависимость выключена", P([M("a", "1", { needs: [need("b")] }), M("b", "2", { mode: "off" })])[0]?.includes("выключен"));
ok("чужая версия игры", P([M("a", "1", { needs: [need("minecraft", "[1.21.1]")] })])[0]?.startsWith("стоп"));
ok("один мод дважды", P([M("a", "1"), M("x", "1", { gives: [{ id: "x", version: "1" }, { id: "a", version: "2" }] })])[0]?.includes("то же самое"));
ok("вложенная библиотека не считается повтором", !P([M("a", "1", { gives: [{ id: "a", version: "1" }, { id: "lib", version: "1", inner: true }] }), M("b", "1", { gives: [{ id: "b", version: "1" }, { id: "lib", version: "2", inner: true }] })]).length);
ok("нужное только серверу не требуем", !P([M("a", "1", { needs: [need("srv", "", "required", "SERVER")] })]).length);
ok("на сервере другая версия: предупреждение", P([M("a", "2")], { mods: [{ id: "a", version: "1", sha: "z" }] })[0]?.startsWith("предупр"));

// ---------- Живой сервер ----------
const owner = newKey(), dir = mkdtempSync(tmpdir() + "/wl-mods-"), port = 8790 + Math.floor(Math.random() * 100) + 100, BASE = `http://127.0.0.1:${port}`;
const srv = spawn("npx", ["wrangler", "dev", "--port", port, "--ip", "127.0.0.1", "--persist-to", dir, "--var", `OWNER_HASH:${sha(owner)}`, "--show-interactive-dev-session=false"], { shell: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
let out = ""; for (const s of [srv.stdout, srv.stderr]) s.on("data", (d) => { out += d; });
const stop = () => { try { process.platform === "win32" ? spawn("taskkill", ["/F", "/T", "/PID", srv.pid], { stdio: "ignore" }) : srv.kill(); } catch {} };
const call = async (key, method, path, body, raw) => { const r = await fetch(BASE + path, { method, headers: { ...(key && { authorization: "Bearer " + key }) }, body: raw ?? (body && JSON.stringify(body)) }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j, h: r.headers }; };
try {
  for (let i = 0; i < 120; i++) { if (await fetch(BASE + "/").catch(() => null)) break; await new Promise((r) => setTimeout(r, 250)); }
  const jar = (n, size) => { const b = randomBytes(size); b.write(n); return b; };
  const send = async (key, data, { from = 0, size = data.length, hash = sha(data) } = {}) => { for (let i = from; i * (1 << 20) < data.length; i++) { const r = await call(key, "PUT", `/admin/files/${hash}/${i}?size=${size}`, null, data.subarray(i << 20, (i + 1) << 20)); if (r.s !== 200) return r; } return call(key, "PUT", `/admin/files/${hash}/done`); };
  const mod = (id, version, data, x = {}) => ({ id, name: id, version, file: `${id}-${version}.jar`, sha: sha(data), gives: [{ id, version }], needs: [], ...x });
  const stamp = async (key, id) => (await call(key, "GET", "/admin/state")).j.mods.find((m) => m.id === id)?.stamp ?? "";

  console.log("Права");
  const tries = [["GET", "/admin/state"], ["GET", "/admin/me"], ["PUT", `/admin/files/${"0".repeat(64)}/0?size=1`], ["POST", "/admin/mods"], ["DELETE", "/admin/mods/a"], ["POST", "/admin/publish"], ["POST", "/admin/restore"], ["POST", "/admin/people"], ["POST", "/admin/server"], ["GET", "/draft/pack.toml"], ["GET", `/draft/files/${"0".repeat(64)}/x.jar`]];
  const closed = async (key) => (await Promise.all(tries.map(async ([m, p]) => (await call(key, m, p, m === "POST" ? {} : null)).s))).every((s) => s === 401);
  ok("без ключа закрыто всё", await closed(null)); ok("с неверным ключом тоже", await closed(newKey())); ok("с мусором тоже", await closed("wl_' OR 1=1 --"));
  ok("хозяин вошёл", (await call(owner, "GET", "/admin/me")).j.owner === true);
  const ilya = newKey();
  ok("хозяин добавил помощника", (await call(owner, "POST", "/admin/people", { name: "Помощник", hash: sha(ilya) })).s === 200);
  ok("помощник вошёл", (await call(ilya, "GET", "/admin/me")).j.name === "Помощник");
  ok("помощник не может добавлять людей", (await call(ilya, "POST", "/admin/people", { name: "Кто-то", hash: sha(newKey()) })).s === 403 && (await call(ilya, "DELETE", "/admin/people/Помощник")).s === 403);
  ok("помощнику список людей не виден", (await call(ilya, "GET", "/admin/state")).j.people === undefined);

  console.log("Файлы");
  const a1 = jar("a1", 2_500_000), a2 = jar("a2", 900_000), b1 = jar("b1", 1 << 20), evil = jar("evil", 5000);
  ok("файл загрузился кусками", (await send(owner, a1)).j.done === true);
  await call(ilya, "PUT", `/admin/files/${sha(a2)}/0?size=${a2.length}`, null, a2);
  ok("оборванную загрузку видно", (await call(ilya, "GET", `/admin/files/${sha(a2)}`)).j.done === false && (await call(ilya, "PUT", `/admin/files/${sha(a2)}/done`)).j.done);
  ok("подменённый файл не принят", (await send(ilya, evil, { hash: sha(Buffer.from("другое")) })).s === 400);
  const over = await call(ilya, "PUT", `/admin/files/${sha(a1)}/0?size=5`, null, Buffer.from("взлом"));
  ok("готовый файл не перезаписать", over.j.done === true);
  await send(ilya, b1);

  console.log("Черновик и публикация");
  ok("до загрузки мод не добавить", (await call(owner, "POST", "/admin/mods", { mod: mod("z", "1", Buffer.from("нет такого")), seen: "" })).s === 400);
  ok("имя с путём не пройдёт", (await call(owner, "POST", "/admin/mods", { mod: { ...mod("aa", "1", a1), file: "../../x.jar" }, seen: "" })).s === 400);
  ok("хозяин добавил a", (await call(owner, "POST", "/admin/mods", { mod: mod("aa", "1", a1), seen: "" })).s === 200);
  ok("игрокам черновик не виден", !String((await call(null, "GET", "/pack/index.toml")).j).includes("aa.pw.toml") && (await call(null, "GET", `/files/${sha(a1)}/a.jar`)).s === 404);
  ok("в черновике он есть", String((await call(ilya, "GET", "/draft/index.toml")).j).includes("aa.pw.toml") && (await call(ilya, "GET", `/draft/files/${sha(a1)}/a.jar`)).s === 200);
  let st = (await call(owner, "GET", "/admin/state")).j;
  const p1 = await call(owner, "POST", "/admin/publish", { rev: st.rev, note: "первая" });
  ok("опубликовано №1", p1.s === 200 && p1.j.live.n === 1 && p1.j.live.who === "Furigin" && !p1.j.changes.length, p1.j);
  const got = await fetch(`${BASE}/files/${sha(a1)}/a-1.jar`), data = Buffer.from(await got.arrayBuffer());
  ok("игрок скачал тот же файл", sha(data) === sha(a1));
  const tail = await fetch(`${BASE}/files/${sha(a1)}/a-1.jar`, { headers: { range: "bytes=1500000-" } });
  ok("докачка с середины", tail.status === 206 && Buffer.compare(Buffer.from(await tail.arrayBuffer()), a1.subarray(1500000)) === 0);
  const pack = String((await call(null, "GET", "/pack/pack.toml")).j), index = String((await call(null, "GET", "/pack/index.toml")).j), toml = String((await call(null, "GET", "/pack/mods/aa.pw.toml")).j);
  ok("суммы в паке сходятся", pack.includes(sha(index)) && index.includes(sha(toml)) && toml.includes(sha(a1)));

  console.log("Двое сразу");
  const old = await stamp(owner, "aa");
  const both = await Promise.all([call(owner, "POST", "/admin/mods", { mod: mod("aa", "2", a2), seen: old }), call(ilya, "POST", "/admin/mods/aa", { mode: "off", seen: old })]);
  ok("правят один мод: прошла одна правка, вторая узнала о первой", both.map((r) => r.s).sort().join() === "200,409", both.map((r) => r.j.error));
  const s2 = await stamp(owner, "aa"); await call(owner, "POST", "/admin/mods", { mod: mod("aa", "2", a2, { note: "быстрее" }), seen: s2 }); await call(owner, "POST", "/admin/mods/aa", { mode: "on", seen: await stamp(owner, "aa") });
  st = (await call(owner, "GET", "/admin/state")).j;
  ok("помощник добавил другой мод: сошлось", (await call(ilya, "POST", "/admin/mods", { mod: mod("bb", "1", b1, { needs: [{ id: "cc", type: "required", range: "[1,)", side: "BOTH" }] }), seen: "" })).s === 200);
  const late = await call(owner, "POST", "/admin/publish", { rev: st.rev, note: "" });
  ok("публикация вслепую не прошла", late.s === 409, late.j);
  st = (await call(owner, "GET", "/admin/state")).j;
  ok("видно, кто что сделал", st.changes.find((c) => c.id === "bb").who === "Помощник" && st.changes.find((c) => c.id === "aa").note === "быстрее" && st.log.some((l) => l.who === "Помощник"));
  const no = await call(owner, "POST", "/admin/publish", { rev: st.rev });
  ok("без зависимости не публикуется", no.s === 422 && no.j.error.includes("не хватает мода cc"), no.j);
  await call(ilya, "POST", "/admin/mods", { mod: mod("bb", "1", b1), seen: await stamp(ilya, "bb") }); await call(ilya, "POST", "/admin/mods/bb", { mode: "optional", about: 'Удобная "штука"', seen: await stamp(ilya, "bb") });
  st = (await call(ilya, "GET", "/admin/state")).j;
  const p2 = await call(ilya, "POST", "/admin/publish", { rev: st.rev, note: "вторая" });
  ok("помощник опубликовал №2", p2.s === 200 && p2.j.live.n === 2 && p2.j.live.who === "Помощник", p2.j);
  ok("мод по желанию помечен", String((await call(null, "GET", "/pack/mods/bb.pw.toml")).j).includes("optional = true"));

  console.log("Файлы настроек");
  const conf = Buffer.from("showLoadWarnings = false\n"), cfg = (file, data = conf) => call(owner, "POST", "/admin/mods", { mod: { kind: "config", file, sha: sha(data) }, seen: "" });
  await send(owner, conf);
  ok("настройки добавились", (await cfg("config/neoforge-client.toml")).s === 200);
  const odd = ["config/../options.txt", "options.txt", "config/x.jar", "config/x.exe", "/config/x.toml", "config\\x.toml", "config/a/../../x.toml", "config/.hidden.toml", "mods/x.toml", "config/a./x.toml"];
  ok("чужие пути и программы не проходят", (await Promise.all(odd.map((f) => cfg(f)))).every((r) => r.s === 400));
  ok("игрокам ещё не видно", (await call(null, "GET", "/pack/config/neoforge-client.toml")).s === 404 && (await call(ilya, "GET", "/draft/config/neoforge-client.toml")).s === 200);
  ok("по желанию не сделать", (await call(owner, "POST", "/admin/mods/config.neoforge-client.toml", { mode: "optional", seen: await stamp(owner, "config.neoforge-client.toml") })).s === 400);
  const dIndex = String((await call(ilya, "GET", "/draft/index.toml")).j);
  ok("в паке обычный файл с верной суммой", dIndex.includes(`file = "config/neoforge-client.toml"\nhash = "${sha(conf)}"\n`) && !dIndex.includes("config.neoforge-client.toml.pw"));
  await call(owner, "DELETE", `/admin/mods/config.neoforge-client.toml?seen=${await stamp(owner, "config.neoforge-client.toml")}`);

  console.log("Откат и отзыв");
  const back = await call(owner, "POST", "/admin/restore", { n: 1, live: 2 });
  ok("вернул №1 одной кнопкой", back.s === 200 && back.j.live.n === 3 && String((await call(null, "GET", "/pack/mods/aa.pw.toml")).j).includes(sha(a1)), back.j);
  ok("черновик при этом цел", back.j.changes.length === 2);
  ok("второй такой же откат вслепую не пройдёт", (await call(ilya, "POST", "/admin/restore", { n: 1, live: 2 })).s === 409);
  ok("список сервера: предупреждение", (await call(owner, "POST", "/admin/server", { mods: [{ id: "aa", version: "1", sha: sha(a1) }] })).j.problems.some((p) => !p.stop && p.id === "aa"));
  await call(owner, "DELETE", "/admin/people/" + encodeURIComponent("Помощник"));
  ok("отозванный ключ помощника закрыт везде", await closed(ilya)); ok("ключ хозяина работает", (await call(owner, "GET", "/admin/me")).s === 200);
  const ilya2 = newKey(); await call(owner, "POST", "/admin/people", { name: "Помощник", hash: sha(ilya2) });
  ok("новый ключ помощнику выдаётся", (await call(ilya2, "GET", "/admin/me")).s === 200 && await closed(ilya));
  const all = JSON.stringify((await call(owner, "GET", "/admin/state")).j);
  ok("ключей и их хешей нет ни в ответах, ни в журнале", ![owner, ilya, ilya2].some((k) => all.includes(k) || all.includes(sha(k)) || out.includes(k)));
} catch (e) { bad++; console.log(e, out.slice(-1500)); }
stop(); await new Promise((r) => setTimeout(r, 800)); try { rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(bad ? `\nНе прошло: ${bad}` : "\nВсё прошло"); process.exit(bad ? 1 : 0);
