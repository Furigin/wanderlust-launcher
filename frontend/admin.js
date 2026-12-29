// Раздел «Сборка». Виден только тому, кто вошёл своим ключом.
// Тут нет ни ключа, ни решений о правах: всё проверяет сервер раздачи, а ключ хранит Rust (admin.rs).
{
const { call, on, $, esc, toast, size, plural, go, reload, log } = App;
let S = null, timer = 0, sending = false, find = "", armed = "";
const api = (method, path, body) => call("admin_api", { method, path, body });
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000), h = Math.round(m / 60); return m < 1 ? "только что" : m < 60 ? `${m} ${plural(m, "минуту", "минуты", "минут")} назад` : h < 24 ? `${h} ${plural(h, "час", "часа", "часов")} назад` : new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }) + new Date(t).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }).replace(/^/, ", "); };
const MODE = { on: "всем", optional: "по желанию", off: "выключен" };

const show = (on_) => { $("nav-build").hidden = !on_; };
const fail = (e) => { toast(e.text || e.title || "Не получилось"); if (e.kind === "conflict") load(); if (e.kind === "key") { S = null; draw(); } log(e); };
/** Выполнить действие, сервер в ответ присылает новое состояние целиком */
const act = async (p, say) => { try { const s = await p; if (s?.mods) S = s; armed = ""; draw(); if (say) toast(say); return true; } catch (e) { armed = ""; draw(); fail(e); return false; } };
const load = async () => { try { S = await api("GET", "/admin/state"); if (!busy()) draw(); } catch (e) { if (e.kind === "key") fail(e); } };
// Пока человек печатает или раскрыл мод, список под ним не перерисовываем
const busy = () => $("build").contains(document.activeElement) && /INPUT/.test(document.activeElement.tagName) && document.activeElement.value;
/** Опасные кнопки срабатывают со второго нажатия */
const twice = (id, text, run) => { if (armed === id) { armed = ""; return run(); } armed = id; draw(); clearTimeout(twice.t); twice.t = setTimeout(() => { if (armed === id) { armed = ""; draw(); } }, 5000); };
const word = (id, normal, sure = "Точно?") => armed === id ? sure : normal;

const change = (c) => {
  const t = c.kind === "config" ? `Настройки <b>${esc(c.name)}</b>, ${{ add: "новые", remove: "убраны", file: "изменены", mode: MODE[c.mode] }[c.what]}` : { add: `<b>${esc(c.name)}</b> ${esc(c.to)}, новый`, remove: `<b>${esc(c.name)}</b> ${esc(c.from)}, убран`, file: `<b>${esc(c.name)}</b> ${c.from === c.to ? `${esc(c.to)}, другой файл` : `${esc(c.from)} → ${esc(c.to)}`}`, mode: `<b>${esc(c.name)}</b> теперь ${MODE[c.mode]}`, about: `<b>${esc(c.name)}</b>, новое описание` }[c.what];
  return `<div class="set"><div><p class="big">${t}</p><p>${[c.who && `${esc(c.who)}, ${ago(c.at)}`, esc(c.note)].filter(Boolean).join(": ")}</p></div><button class="act" data-undo="${esc(c.id)}">Отменить</button></div>`;
};
const modRow = (m) => `<details class="one" data-id="${esc(m.id)}" ${draw.open.has(m.id) ? "open" : ""}><summary><b>${esc(m.name)}</b><span>${esc(m.version)}</span>${m.mode === "on" ? "" : `<em>${MODE[m.mode]}</em>`}</summary>
  <p>${m.kind === "config" ? "" : esc(m.file) + ", "}${size(m.size)}. ${m.who ? `${esc(m.who)}, ${ago(m.at)}.` : ""}</p>
  <div class="pick" role="group" aria-label="Кому ставить">${Object.entries({ on: "Всем", ...(m.kind !== "config" && { optional: "По желанию" }), off: "Выключить" }).map(([k, t]) => `<button data-mode="${k}" aria-pressed="${m.mode === k}">${t}</button>`).join("")}</div>
  ${m.mode === "optional" ? `<label class="field">Что увидит игрок<input data-field="about" maxlength="300" value="${esc(m.about)}" placeholder="Зачем этот мод"></label>` : ""}
  <label class="field">Что изменилось, для своих<input data-field="note" maxlength="200" value="${esc(m.note)}"></label>
  <button class="act" data-remove>${word("rm" + m.id, "Убрать из сборки")}</button></details>`;

const draw = () => {
  const box = $("build");
  if (!S) { box.innerHTML = `<p class="lead">Ключ не подходит: его отозвали или заменили.</p><div class="row"><button class="btn" data-do="exit">Выйти</button></div>`; bind(); return; }
  for (const d of box.querySelectorAll("details.one")) d.open ? draw.open.add(d.dataset.id) : draw.open.delete(d.dataset.id);
  const n = S.changes.length, stop = S.problems.filter((p) => p.stop), warn = S.problems.filter((p) => !p.stop), list = S.mods.slice().sort((a, b) => a.name.localeCompare(b.name, "ru")).filter((m) => m.kind !== "config" && (m.name + m.id + m.file).toLowerCase().includes(find.toLowerCase()));
  const conf = S.mods.filter((m) => m.kind === "config"), count = S.mods.length - conf.length;
  const note = $("b-note")?.value || "";
  box.innerHTML = `
    <p class="lead">${!S.mods.length ? "В сборке пока пусто. Перетащи сюда папку с модами или файлы jar." : n ? `В черновике ${n} ${plural(n, "изменение", "изменения", "изменений")}. Игроки их ещё не получили.` : S.live ? `У игроков то же самое. Опубликовал ${esc(S.live.who)}, ${ago(S.live.at)}.` : "Игрокам ещё ничего не публиковали."}</p>
    ${n ? `<label class="field">Что изменилось, для своих<input id="b-note" maxlength="300" value="${esc(note)}" placeholder="Например: новая рогатка"></label>` : ""}
    <div class="row">${n ? `<button class="btn main" data-do="publish" ${stop.length ? "disabled" : ""}>${word("publish", "Опубликовать", "Точно? Уйдёт всем игрокам")}</button>` : ""}<button class="btn ${n ? "" : "main"}" data-do="pick" ${sending ? "disabled" : ""}>Загрузить моды</button></div>
    <div id="b-up">${draw.up || ""}</div>
    ${stop.length ? `<div class="bad-list"><h2>Так не запустится</h2>${stop.map((p) => `<p>${esc(p.text)}.</p>`).join("")}<button class="act" data-do="anyway">${word("anyway", "Всё равно опубликовать", "Точно? Игра может не открыться")}</button></div>` : ""}
    ${warn.length ? `<div class="warn-list"><h2>Обрати внимание</h2>${warn.map((p) => `<p>${esc(p.text)}.</p>`).join("")}</div>` : ""}
    ${n ? `<h2>Изменения</h2>${S.changes.map(change).join("")}` : ""}
    <label class="set"><div><b>Играть на черновике</b><p>Этот компьютер поставит себе черновик, чтобы проверить до публикации.</p></div><input type="checkbox" class="flip" id="b-draft" ${App.settings().draft ? "checked" : ""}></label>
    ${S.mods.length ? `<h2>Все моды, ${count}</h2><label class="find"><svg><use href="#i-find"/></svg><input type="search" id="b-find" value="${esc(find)}" placeholder="Найти" aria-label="Найти мод в сборке"></label><div>${list.map(modRow).join("") || "<p class='lead'>Такого мода нет.</p>"}</div>` : ""}
    ${conf.length ? `<h2>Настройки модов</h2><div>${conf.map(modRow).join("")}</div>` : ""}
    ${S.history.length ? `<h2>Что публиковали</h2>${S.history.map((h, i) => `<div class="set"><div><p class="big"><b>№${h.n}</b> ${esc(h.note) || "без заметки"}</p><p>${esc(h.who)}, ${ago(h.at)}. ${h.count} ${plural(h.count, "мод", "мода", "модов")}.</p></div>${i ? `<button class="act" data-back="${h.n}">${word("back" + h.n, "Вернуть игрокам")}</button>` : `<p>сейчас у игроков</p>`}</div>`).join("")}` : ""}
    <h2>Игровой сервер</h2><div class="set"><div><b>Список модов сервера</b><p>${S.server ? `${S.server.count} ${plural(S.server.count, "мод", "мода", "модов")}, обновил ${esc(S.server.who)}, ${ago(S.server.at)}.` : "Покажи папку mods сервера, и я предупрежу, если версии разойдутся."} Сами файлы не загружаются.</p></div><button class="act" data-do="server">${S.server ? "Обновить" : "Выбрать папку"}</button></div>
    ${S.me.owner ? `<h2>Доступ</h2>${S.people.map((p) => `<div class="set"><div><b>${esc(p.name)}</b><p>${p.seen ? `Заходил: ${ago(p.seen)}.` : "Ещё не заходил."}</p></div><button class="act" data-kick="${esc(p.name)}">${word("kick" + p.name, "Забрать доступ")}</button></div>`).join("")}<form class="invite" id="b-invite"><input id="b-name" maxlength="24" placeholder="Имя" aria-label="Имя человека" autocomplete="off"><button class="btn">Дать доступ</button></form>` : ""}
    <details class="one journal" data-id="#log" ${draw.open.has("#log") ? "open" : ""}><summary><b>Кто что делал</b></summary>${S.log.map((l) => `<p>${esc(l.who)}: ${esc(l.what)}. ${ago(l.at)}</p>`).join("")}</details>
    <div class="set"><div><b>${esc(S.me.name)}</b><p>Вошёл по ключу на этом компьютере.</p></div><button class="act" data-do="exit">${word("exit", "Выйти")}</button></div>`;
  bind();
};
draw.open = new Set();

const mod = (el) => S.mods.find((m) => m.id === el.closest("[data-id]").dataset.id);
const bind = () => {
  const box = $("build"), each = (sel, f) => box.querySelectorAll(sel).forEach(f);
  const DO = {
    pick: async () => send(await call("admin_pick")),
    publish: () => twice("publish", "", () => publish(false)), anyway: () => twice("anyway", "", () => publish(true)),
    server: () => act(call("admin_server_list")),
    exit: () => twice("exit", "", async () => { await call("admin_logout"); clearInterval(timer); show(false); App.settings().draft = false; go("home"); reload(); }),
  };
  each("[data-do]", (b) => { b.onclick = DO[b.dataset.do]; });
  each("[data-undo]", (b) => { b.onclick = () => act(api("POST", "/admin/undo", { id: b.dataset.undo, seen: S.mods.find((m) => m.id === b.dataset.undo)?.stamp || "" })); });
  each("[data-mode]", (b) => { b.onclick = () => { const m = mod(b); if (m.mode !== b.dataset.mode) act(api("POST", `/admin/mods/${m.id}`, { mode: b.dataset.mode, seen: m.stamp })); }; });
  each("[data-field]", (i) => { i.onchange = () => { const m = mod(i); act(api("POST", `/admin/mods/${m.id}`, { [i.dataset.field]: i.value, seen: m.stamp })); }; });
  each("[data-remove]", (b) => { b.onclick = () => { const m = mod(b); twice("rm" + m.id, "", () => act(api("DELETE", `/admin/mods/${m.id}?seen=${encodeURIComponent(m.stamp)}`), `${m.name} убран из черновика`)); }; });
  each("[data-back]", (b) => { b.onclick = () => twice("back" + b.dataset.back, "", () => act(api("POST", "/admin/restore", { n: +b.dataset.back, live: S.live.n }), `Игроки снова получат сборку №${b.dataset.back}`).then((v) => v && reload())); });
  each("[data-kick]", (b) => { b.onclick = () => twice("kick" + b.dataset.kick, "", () => act(api("DELETE", `/admin/people/${encodeURIComponent(b.dataset.kick)}`), `${b.dataset.kick}: ключ больше не работает`)); });
  if ($("b-find")) $("b-find").oninput = (e) => { find = e.target.value; draw(); $("b-find").focus(); $("b-find").setSelectionRange(find.length, find.length); };
  if ($("b-draft")) $("b-draft").onchange = async (e) => { App.settings().draft = e.target.checked; await App.save(); toast(e.target.checked ? "На главной теперь черновик" : "На главной снова сборка игроков"); reload(); };
  if ($("b-invite")) $("b-invite").onsubmit = async (e) => {
    e.preventDefault(); const name = $("b-name").value.trim(); if (!name) return;
    try { const r = await call("admin_invite", { name }); await navigator.clipboard.writeText(r.key); S = r.state; $("b-name").value = ""; draw(); toast(`Ключ для «${name}» в буфере обмена. Передай лично: второй раз его не показать`); } catch (err) { fail(err); }
  };
};
const publish = async (anyway) => { if (await act(api("POST", "/admin/publish", { rev: S.rev, note: $("b-note")?.value || "", anyway }), "Опубликовано. Игроки получат при следующем запуске")) { if ($("b-note")) $("b-note").value = ""; reload(); } };

// ---------- Загрузка: кнопкой или перетащить файлы в окно ----------
const files = new Map();
on("admin-upload", ({ payload: f }) => {
  files.set(f.file, f);
  draw.up = [...files.values()].reverse().map((f) => `<div class="up ${f.result}"><p><b>${esc(f.name || f.file)}</b><span>${f.result === "ok" ? "в черновике" : f.result === "same" ? "такой уже есть" : f.result === "error" ? esc(f.text) : f.total ? `${size(f.done)} из ${size(f.total)}` : "читаю"}</span></p>${f.result ? "" : `<i style="--v:${f.total ? f.done / f.total : 0}"></i>`}</div>`).join("");
  if ($("b-up")) $("b-up").innerHTML = draw.up;
});
const send = async (paths) => {
  if (!paths?.length || sending || !S) return;
  sending = true; files.clear(); draw.up = ""; draw();
  try { const n = await call("admin_upload", { paths, mods: S.mods.map(({ id, sha, stamp }) => ({ id, sha, stamp })) }); toast(n ? `Загружено: ${n}. Это пока черновик` : "Нового ничего нет"); } catch (e) { fail(e); }
  sending = false; await load(); draw();
  // Удачные строки больше не нужны, ошибки оставляем на виду
  for (const [k, f] of files) if (f.result !== "error") files.delete(k);
  setTimeout(() => { if (!sending) { draw.up = files.size ? draw.up : ""; if (!files.size && $("b-up")) $("b-up").innerHTML = ""; } }, 6000);
};
const can = () => S && document.body.dataset.mode === "idle";
on("tauri://drag-enter", () => { if (can()) { if (document.body.dataset.at !== "build") go("build"); $("drop").hidden = false; } });
on("tauri://drag-leave", () => { $("drop").hidden = true; });
on("tauri://drag-drop", ({ payload }) => { $("drop").hidden = true; if (can()) send(payload.paths); });

App.admin = {
  /** Человек уже входил на этом компьютере */
  start() { show(true); load(); },
  async login(key) { const me = await call("admin_login", { key }); show(true); await load(); go("build"); toast(`Привет, ${me.name}`); },
  open() { clearInterval(timer); draw(); load(); timer = setInterval(() => { if (document.body.dataset.at !== "build") clearInterval(timer); else if (!sending && !armed && !document.hidden) load(); }, 8000); },     // чужие правки видно сразу
};
}
