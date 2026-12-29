// Интерфейс лаунчера. Всю работу (скачать, проверить, запустить) делает Rust, тут только показ и нажатия.
// Экран задают два атрибута на body:
//   data-at    где мы: home, mods, news, join, settings
//   data-mode  что происходит: load, idle, work (установка), oops (ошибка), gate (игра запускается или идёт)
{
const T = window.__TAURI__, call = T.core.invoke, on = T.event.listen, win = T.window.getCurrentWindow();
const $ = (id) => document.getElementById(id), body = document.body;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n, one, few, many) => { const a = n % 100, b = a % 10; return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many; };
const num = (n, d = 1) => n.toLocaleString("ru-RU", { maximumFractionDigits: d });
const size = (b) => b >= 2 ** 30 ? num(b / 2 ** 30) + " ГБ" : b >= 2 ** 20 ? num(b / 2 ** 20, 0) + " МБ" : num(Math.max(1, b / 1024), 0) + " КБ";
const gb = (mb) => num(mb / 1024) + " ГБ";
const log = (e) => call("frontend_log", { level: "error", message: String(e?.log || e?.text || e?.message || e) }).catch(() => {});
addEventListener("error", (e) => log(`${e.message} ${e.filename}:${e.lineno}`)); addEventListener("unhandledrejection", (e) => log(e.reason));

let SET = {}, SYS = {}, MAN = null, PACKS = [], pack = null, INFO = {}, MODS = [], running = false;
const save = () => call("save_settings", { settings: SET }).catch((e) => toast(e.text || "Настройки не сохранились"));
const mode = (m) => { body.dataset.mode = m; };
const toast = (text) => { const p = document.createElement("p"); p.textContent = text; $("toasts").replaceChildren(p); setTimeout(() => p.classList.add("bye"), 3200); setTimeout(() => p.remove(), 3600); };
const open = (url) => call("open_url", { url }).catch((e) => toast(e.text || "Не получилось открыть ссылку"));
const copy = (text, say) => navigator.clipboard.writeText(text).then(() => toast(say), () => toast("Не получилось скопировать"));

// Общее для admin.js
window.App = { call, on, $, esc, toast, size, plural, log, save, settings: () => SET, go: (at) => go(at), reload: () => load().catch(log) };

// ---------- Окно и переходы ----------
// Свернули или развернули. Спрашиваем ещё раз чуть позже: в самый момент события окно отвечает по-старому
const checkMin = async () => Scene.minimized(await win.isMinimized());
win.onResized(() => { checkMin(); setTimeout(checkMin, 250); });
win.onFocusChanged(checkMin);
$("win-min").onclick = () => win.minimize();
let sure = 0;
$("win-close").onclick = () => {
  if (body.dataset.mode === "work" && Date.now() - sure > 4000) { sure = Date.now(); return toast("Идёт установка. Нажми ещё раз, чтобы закрыть: скачанное не пропадёт"); }
  win.close();
};
const go = (at) => {
  if (body.dataset.at === at && at !== "home") at = "home";              // второе нажатие на тот же раздел закрывает его
  body.dataset.at = at;
  Scene.go(at === "home" && pack && !isSeason() ? "create" : at); body.classList.toggle("old", at === "home" && !!pack && !isSeason());
  $("panel").hidden = at === "home"; $("panel").scrollTop = 0;
  for (const v of document.querySelectorAll(".view")) v.hidden = v.dataset.view !== at;
  for (const b of document.querySelectorAll(".menu button")) b.dataset.go === at ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  if (at !== "home") document.querySelector(`[data-view=${at}] h1`).focus({ preventScroll: true });
  if (at === "settings") showSettings();
  if (at === "mods") showMods();
  if (at === "build") App.admin.open();
};
for (const b of document.querySelectorAll("[data-go]")) b.onclick = () => { if (!["work", "gate", "load"].includes(body.dataset.mode)) go(b.dataset.go); };
addEventListener("keydown", (e) => { if (e.key === "Escape" && body.dataset.at !== "home") go("home"); });
document.addEventListener("contextmenu", (e) => { if (!e.target.closest("input, pre, .path")) e.preventDefault(); });

// ---------- Ник ----------
const NICK = /^[A-Za-z0-9_]{3,16}$/, nick = $("nick");
const nickBad = (v) => !v ? "Сначала впиши ник" : /[А-Яа-яЁё]/.test(v) ? "Только английские буквы: с русскими Minecraft не пустит" : /[^A-Za-z0-9_]/.test(v) ? "Можно буквы, цифры и подчёркивание" : v.length < 3 ? "Коротко: нужно хотя бы три знака" : "";
const nickWidth = () => nick.style.setProperty("--n", Math.max(nick.value.length || 8, 3));
let nickTimer;
nick.oninput = () => {
  nickWidth();
  const bad = nickBad(nick.value); $("nick-say").textContent = nick.value.length > 2 || /[^A-Za-z0-9_]/.test(nick.value) ? bad : "";
  clearTimeout(nickTimer); if (!bad) nickTimer = setTimeout(() => { SET.nickname = nick.value; save(); }, 500);
};
nick.onkeydown = (e) => { if (e.key === "Enter") $("play").click(); };

// ---------- Сборки ----------
const isSeason = () => pack?.id === SEASON.id;
const choose = (p, first) => {
  pack = p; INFO = { state: p.status === "ready" ? "check" : "soon" }; MODS = [];
  if (!first) { SET.last_version = p.id; save(); }
  for (const b of $("packs").children) b.setAttribute("aria-pressed", b.dataset.id === p.id);
  $("nav-mods").hidden = true;
  if (!first || body.dataset.at === "home") go("home");      // обновляем сведения, а человек читает раздел: не выдёргиваем
  showPlay(); poll();
  if (p.status !== "ready") return;
  call("check_version", { versionId: p.id }).then((i) => {
    if (pack !== p) return;
    INFO = i; showPlay();
    if (i.state === "new") call("first_size", { versionId: p.id }).then((b) => { if (pack === p) { INFO.bytes = b; showPlay(); } }).catch(log);
  }).catch(() => { if (pack === p) { INFO = { state: "ready" }; showPlay(); } });
  call("get_optional_mods", { versionId: p.id }).then((m) => { if (pack === p) { MODS = m; $("nav-mods").hidden = !m.some((x) => !x.hidden); } }).catch(log);
};
const showPacks = () => {
  $("packs").hidden = PACKS.length < 2;
  $("packs").innerHTML = PACKS.map((p) => `<button data-id="${esc(p.id)}">${esc(p.title.replace(/^Wanderlust\s+/, ""))}</button>`).join("");
  for (const b of $("packs").children) b.onclick = () => { if (b.dataset.id !== pack.id) choose(PACKS.find((p) => p.id === b.dataset.id)); };
};
const showPlay = () => {
  const s = INFO.state, soon = s === "soon";
  $("who").hidden = soon;
  $("play").textContent = soon ? "Как попасть" : s === "new" ? "Установить" : s === "update" ? "Обновить" : "Играть";
  $("play").classList.toggle("wait", s === "check");
  $("note").textContent = soon ? (SEASON.start ? `Сезон начнётся ${SEASON.start}. Тогда здесь появится кнопка «Играть».` : "Сборка скоро появится.")
    : s === "new" ? `Java, Minecraft и моды лаунчер поставит сам${INFO.bytes ? `, это около ${size(INFO.bytes)}` : ""}.`
    : s === "update" ? "Вышло обновление модов. Скачаю и сразу запущу."
    : SET.draft ? "Это черновик сборки, а не то, что у игроков."
    : INFO.offline ? "Нет связи с раздачей. Запущу то, что уже установлено." : "";
};

// ---------- Кто на сервере ----------
let pollTimer;
const poll = async () => {
  clearTimeout(pollTimer);
  const p = pack, st = await call("get_server_status", { versionId: p.id, url: isSeason() ? SEASON.status : "" }).catch(() => null);
  if (p !== pack) return;
  const el = $("status"), n = st?.players_online ?? 0;
  el.classList.toggle("live", !!st?.online);
  // Если адрес сервера ещё не задан или сезон не начался, молчим: писать «выключен» тогда неправда
  el.textContent = !st || st.unknown ? "" : !st.online ? "Сервер выключен" : n ? `В игре ${n} ${plural(n, "человек", "человека", "человек")}` : "Сервер включён";
  el.title = st?.players_sample?.length ? st.players_sample.join(", ") : "";
  pollTimer = setTimeout(() => { if (!document.hidden) poll(); }, 45000);
};
document.addEventListener("visibilitychange", () => { if (!document.hidden && pack) poll(); });

// ---------- Установка и запуск ----------
let speed = { stage: "", at: 0, from: 0 };
on("progress", ({ payload: p }) => {
  if (body.dataset.mode !== "work") return;
  const v = Math.min(1, p.overall);
  $("line").style.setProperty("--v", v); $("line").setAttribute("aria-valuenow", Math.round(v * 100)); $("pct").textContent = Math.floor(v * 100) + "%";
  $("step").textContent = p.text;
  Scene.fly(v);                                                      // чем больше скачано, тем дальше камера улетела
  let d = "";
  if (p.unit === "bytes" && p.total > 0) {
    const now = performance.now();
    if (speed.stage !== p.stage || p.done < speed.from) speed = { stage: p.stage, at: now, from: p.done };
    const sec = (now - speed.at) / 1000, rate = sec > 2 ? (p.done - speed.from) / sec : 0, left = rate > 0 ? (p.total - p.done) / rate : 0;
    d = `${size(p.done)} из ${size(p.total)}` + (rate > 1e4 ? `, ${size(rate)} в секунду` : "") + (left > 90 ? `, ещё ${Math.round(left / 60)} ${plural(Math.round(left / 60), "минута", "минуты", "минут")}` : left > 20 ? ", меньше двух минут" : "");
  } else if (p.unit === "count" && p.total > 1) d = `${p.done} из ${p.total}`;
  $("detail").textContent = p.note || d;
});
on("spawned", async () => {                                           // процесс игры создан: летим в портал и ждём её окно
  running = true; $("work").hidden = true;
  await Scene.dive(); Scene.stop(); gate("wait");
});
on("game-window", () => { if (!SET.keep_open) return; gate("run"); });
on("game-exited", ({ payload: p }) => { running = false; $("gate").hidden = true; wake(); if (p) oops(p); else idle(); });

const gate = (kind) => {
  if (!running) return;
  mode("gate"); $("gate").hidden = false; $("home").hidden = true; $("gate").classList.toggle("go", kind === "wait");
  $("gate-title").textContent = kind === "run" ? "Игра идёт" : "Игра запускается";
  $("gate-text").textContent = kind === "run" ? "Лаунчер можно закрыть, игре это не помешает." : "Обычно хватает минуты. Первый раз бывает дольше.";
  $("gate-do").innerHTML = `<button class="btn glass">Закрыть игру</button>`;
  $("gate-do").firstChild.onclick = (e) => { if (e.target.dataset.sure) call("kill_game").catch(log); else { e.target.dataset.sure = 1; e.target.textContent = "Точно? Несохранённое пропадёт"; } };
};
const wake = () => { if (SET.live_scene !== false) Scene.start().then(() => Scene.surface()); };
const idle = () => { mode("idle"); $("work").hidden = $("oops").hidden = $("gate").hidden = true; $("home").hidden = false; Scene.fly(0); if (pack) choose(pack, true); };
const work = (first) => {
  go("home"); mode("work"); $("home").hidden = $("oops").hidden = true; $("work").hidden = false; speed = { stage: "" };
  $("cancel").disabled = false; $("cancel").textContent = "Остановить"; $("step").textContent = first; $("detail").textContent = ""; $("pct").textContent = "0%"; $("line").style.setProperty("--v", 0);
};
const launch = async () => {
  const bad = nickBad(nick.value);
  if (bad) { $("nick-say").textContent = bad; return nick.focus(); }
  SET.nickname = nick.value; SET.last_version = pack.id; await save();
  work("Смотрю, что нужно скачать");
  call("launch", { versionId: pack.id, nick: nick.value }).catch(oops);
};
$("play").onclick = () => INFO.state === "soon" ? go("join") : launch();
$("cancel").onclick = () => { $("cancel").disabled = true; $("cancel").textContent = "Останавливаю"; call("cancel_launch"); };

// ---------- Не получилось. Что писать и какие кнопки дать, решает Rust (trouble.rs) ----------
const DO = {
  retry: ["Попробовать ещё раз", () => launch()],
  fix: ["Проверить файлы", () => fix()],
  settings: ["Открыть настройки", () => { idle(); go("settings"); }],
  report: ["Скопировать отчёт", () => call("get_report").then((r) => copy(r, "Отчёт скопирован, отправь его команде"))],
  logs: ["Открыть журналы", () => call("open_logs_folder").catch(log)],
  back: ["Назад", () => idle()],
};
const oops = (e) => {
  if (typeof e === "string") e = { title: "Не получилось", text: e, actions: ["retry", "report"], log: "" };
  if (e.kind === "cancel") { idle(); return toast("Остановлено. Скачанное сохранилось, в следующий раз продолжу с этого места"); }
  mode("oops"); $("work").hidden = $("home").hidden = $("gate").hidden = true; $("oops").hidden = false; Scene.fly(0);
  $("oops-title").textContent = e.title; $("oops-text").textContent = e.text;
  $("oops-do").innerHTML = [...e.actions, "back"].map((k, i) => `<button class="btn ${i ? "glass" : "main"}" data-k="${k}">${DO[k][0]}</button>`).join("");
  for (const b of $("oops-do").children) b.onclick = DO[b.dataset.k][1];
  $("oops-more").hidden = !e.log; $("oops-more").open = false; $("oops-log").textContent = e.log || "";
};
const fix = () => {
  work("Проверяю файлы");
  call("verify_files", { versionId: pack.id }).then((n) => { idle(); toast(n ? `Нашёл битых файлов: ${n}. При запуске скачаю их заново` : "Все файлы целые"); }).catch(oops);
};

// ---------- Моды по желанию ----------
const chosen = () => (SET.optional_mods[pack.id] ||= {});
const isOn = (m) => chosen()[m.id] ?? m.default_value;
const showMods = () => {
  const list = MODS.filter((m) => !m.hidden).sort((a, b) => a.name.localeCompare(b.name, "ru")), q = $("mods-q").value.trim().toLowerCase();
  $("mods-find").hidden = list.length < 8;
  const show = list.filter((m) => (m.name + m.description).toLowerCase().includes(q)), name = (id) => MODS.find((x) => x.id === id && !x.hidden)?.name;
  const line = () => { const w = MODS.filter(isOn), n = w.filter((m) => !m.hidden).length, b = w.reduce((s, m) => s + (m.size_bytes || 0), 0); $("mods-line").textContent = n ? `Включено: ${n}${b ? `, это ${size(b)}` : ""}. Скачаю при следующем запуске.` : "Они не обязательны, на сервер пустит и без них."; };
  line();
  $("mods").innerHTML = show.map((m) => `<label class="mod">${m.icon_url ? `<img src="${esc(m.icon_url)}" alt="" loading="lazy">` : `<span class="no">${esc(m.name[0])}</span>`}
    <div><b>${esc(m.name)}<span>${m.size_bytes ? size(m.size_bytes) : ""}</span></b><p>${esc(m.description)}</p></div><input type="checkbox" class="flip" data-id="${esc(m.id)}" ${isOn(m) ? "checked" : ""} aria-label="${esc(m.name)}"></label>`).join("") || `<p class="lead">Такого мода здесь нет.</p>`;
  for (const i of $("mods").querySelectorAll("img")) i.onerror = () => { const s = document.createElement("span"); s.className = "no"; s.textContent = i.parentNode.querySelector("b").textContent[0]; i.replaceWith(s); };
  for (const i of $("mods").querySelectorAll(".flip")) i.onchange = () => {
    const also = setMod(MODS.find((m) => m.id === i.dataset.id), i.checked).map(name).filter(Boolean);
    if (also.length) toast((i.checked ? "Заодно включил: " : "Заодно выключил: ") + also.join(", "));
    for (const o of $("mods").querySelectorAll(".flip")) o.checked = isOn(MODS.find((m) => m.id === o.dataset.id));
    line(); save();
  };
};
$("mods-q").oninput = showMods;
// Включаем мод вместе со всем, что ему нужно. Выключаем вместе с теми, кому он нужен, и со скрытыми библиотеками, которые больше никому не нужны.
// Возвращает id модов, которые переключились заодно
const setMod = (mod, v) => {
  const sel = chosen(), by = (id) => MODS.find((m) => m.id === id), also = [];
  const set = (m) => { if (!m || isOn(m) === v) return false; sel[m.id] = v; if (m !== mod) also.push(m.id); return true; };
  sel[mod.id] = v;
  const walk = (ids, next, ok = () => true) => { for (const id of ids || []) { const m = by(id); if (m && ok(m) && set(m)) walk(m[next], next, ok); } };
  if (v) walk(mod.requires, "requires");
  else { walk(mod.needed_by, "needed_by"); for (const id of [mod.id, ...also]) walk(by(id).requires, "requires", (m) => m.hidden && !(m.needed_by || []).some((x) => by(x) && isOn(by(x)))); }
  return also;
};

// ---------- Новости и ссылки ----------
const showNews = (posts) => {
  $("nav-news").hidden = !posts.length;
  $("feed").innerHTML = posts.map((p) => `<article class="post"><time>${esc(p.date)}</time>${p.title ? `<h2>${esc(p.title)}</h2>` : ""}${p.text ? `<p>${esc(p.text)}</p>` : ""}${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : ""}${p.url ? `<button class="act" data-url="${esc(p.url)}">Открыть пост</button>` : ""}</article>`).join("");
  for (const b of $("feed").querySelectorAll("[data-url]")) b.onclick = () => open(b.dataset.url);
};
const showLinks = () => {
  const l = MAN?.links || {}, pick = (k) => [SEASON[k], l[k]].find((u) => u && !DEAD.includes(u));
  const list = [["Сайт", pick("site")], ["Discord", pick("discord")], ["Telegram", pick("telegram")], ["Поддержать", pick("donate")]].filter((x) => x[1]);
  $("links").innerHTML = list.map(([n]) => `<button>${n}</button>`).join("");
  list.forEach(([, u], i) => { $("links").children[i].onclick = () => open(u); });
  $("rules").innerHTML = SEASON.creatorRules.length ? `<ul>${SEASON.creatorRules.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "<p>Требования скоро напишем здесь.</p>";
  $("price").textContent = SEASON.passPrice ? SEASON.passPrice + "." : "Цену скоро напишем здесь.";
  $("apply").innerHTML = SEASON.apply ? `<button class="btn main">Подать заявку</button>` : "<p>Заявки скоро откроем.</p>" ;
  if (SEASON.apply) $("apply").firstChild.onclick = () => open(SEASON.apply);
};
$("code-form").onsubmit = async (e) => {
  e.preventDefault();
  const say = $("code-say"), code = $("code").value.trim(); if (!code) return;
  say.className = "say ok"; say.textContent = "Проверяю";
  try {
    // Личный ключ того, кто собирает моды. Открывает раздел «Сборка» (admin.js)
    if (/^wl_[\w-]{43}$/.test(code)) { await App.admin.login(code); say.textContent = ""; $("code").value = ""; return; }
    const list = await call("unlock_private", { code });
    if (!list.length) { say.className = "say"; say.textContent = "Такого кода нет. Проверь раскладку и большие буквы"; return; }
    SET.private_code = code; await save(); say.textContent = ""; $("code").value = "";
    merge(list); showPacks(); choose(PACKS.find((p) => p.id === list[0].id)); go("home"); toast("Сборка открыта");
  } catch (err) { say.className = "say"; say.textContent = err.text || "Нет связи с раздачей"; }
};
// Закрытая сборка встаёт на место заглушки «скоро» с тем же id
const merge = (list) => { for (const p of list) { const i = PACKS.findIndex((x) => x.id === p.id); if (i < 0) PACKS.push(p); else if (PACKS[i].status !== "ready") PACKS[i] = p; } };

// ---------- Настройки ----------
const ram = $("ram");
const showRam = () => {
  const v = +ram.value; ram.style.setProperty("--v", (v - ram.min) / (ram.max - ram.min) * 100 + "%"); $("ram-now").textContent = gb(v);
  const much = SYS.total_ram_mb && v > SYS.safe_max_ram_mb, few = v < 4096;
  $("ram-say").className = much || few ? "hint bad" : "hint";
  $("ram-say").textContent = much ? "Слишком много: системе ничего не останется, и игра будет тормозить." : few ? "Маловато для сборки с модами, игра может вылетать." : SYS.total_ram_mb ? `В компьютере ${num(SYS.total_ram_mb / 1024, 0)} ГБ. Для этой сборки хватает ${gb(SYS.recommended_ram_mb)}.` : "";
};
ram.oninput = showRam; ram.onchange = () => { SET.ram_mb = +ram.value; SET.ram_auto = false; save(); };
const showWin = () => { for (const b of $("win-mode").children) b.setAttribute("aria-pressed", b.dataset.k === (SET.window_mode || "")); $("win-size").hidden = SET.window_mode !== "size"; $("win-w").value = SET.window_w; $("win-h").value = SET.window_h; };
for (const b of $("win-mode").children) b.onclick = () => { SET.window_mode = b.dataset.k; save(); showWin(); };
for (const [id, k, min] of [["win-w", "window_w", 640], ["win-h", "window_h", 360]]) $(id).onchange = (e) => { SET[k] = Math.max(min, Math.min(7680, parseInt(e.target.value) || SET[k])); save(); showWin(); };
const showSettings = async () => {
  if (SYS.total_ram_mb) ram.max = Math.max(4096, Math.floor((SYS.total_ram_mb - 1024) / 1024) * 1024);
  ram.value = SET.ram_mb; showRam(); showWin();
  $("hide").checked = !SET.keep_open; $("live").checked = SET.live_scene !== false;
  $("live-say").textContent = Scene.reason === "slow" ? "Видеокарта не успевает, поэтому сейчас стоит картинка." : "Выключи, если компьютер слабый: останется картинка.";
  $("java-say").textContent = SET.java_path || "Встроенная, лаунчер ставит её сам."; $("java-auto").hidden = !SET.java_path;
  $("ver").textContent = "Версия " + SYS.version;
  const p = await call("get_places", { versionId: pack.id }).catch(() => null);
  if (!p) return;
  $("dir").textContent = p.dir + (p.bytes ? `, занято ${size(p.bytes)}` : "");
  for (const id of ["fix", "redo"]) $(id).disabled = !p.bytes;
  const h = Math.floor(p.played / 3600), m = Math.floor(p.played / 60) % 60;
  $("played").textContent = p.played ? `Наиграно ${h ? `${h} ${plural(h, "час", "часа", "часов")} ` : ""}${m} ${plural(m, "минута", "минуты", "минут")}.` : "";
};
$("hide").onchange = (e) => { SET.keep_open = !e.target.checked; save(); };
$("live").onchange = (e) => { SET.live_scene = e.target.checked; save(); Scene.enable(e.target.checked); };
$("java-pick").onclick = () => call("pick_java", { versionId: pack.id }).then((p) => { if (p) { SET.java_path = p; showSettings(); toast("Буду запускать на ней"); } }).catch((e) => toast(e.text));
$("java-auto").onclick = () => { SET.java_path = ""; save(); showSettings(); };
$("dir-open").onclick = () => call("open_game_folder", { versionId: pack.id }).catch((e) => toast(e.text));
$("dir-move").onclick = async () => {
  try {
    const to = await call("pick_folder"); if (!to) return;
    work("Переношу игру"); $("cancel").hidden = true;
    await call("move_data", { to }); SET = await call("get_settings"); idle(); toast("Игра теперь лежит в новой папке");
  } catch (e) { idle(); toast(e.text || "Не получилось перенести"); } finally { $("cancel").hidden = false; }
};
$("fix").onclick = fix; $("logs").onclick = DO.logs[1]; $("report").onclick = DO.report[1];
$("redo").onclick = (e) => {                                          // удаляет файлы, поэтому спрашиваем второй раз
  const b = e.target;
  if (!b.classList.contains("sure")) { b.classList.add("sure"); b.textContent = "Точно?"; return setTimeout(() => { b.classList.remove("sure"); b.textContent = "Поставить заново"; }, 4000); }
  b.classList.remove("sure"); b.textContent = "Удаляю"; b.disabled = true;
  call("reinstall_version", { versionId: pack.id }).then(() => { b.textContent = "Поставить заново"; idle(); go("home"); toast("Готово. Нажми «Установить», и сборка скачается заново"); }).catch((err) => { b.textContent = "Поставить заново"; b.disabled = false; toast(err.text); });
};
$("upd").onclick = async (e) => { e.target.disabled = true; try { if (!await call("check_for_update")) toast("Стоит последняя версия"); } catch (err) { toast(err.text); } e.target.disabled = false; };

// ---------- Обновление лаунчера ----------
on("update-started", ({ payload: v }) => { $("update").hidden = false; $("upd-text").textContent = `Скачиваю версию ${v}. Потом перезапущусь сам.`; });
on("update-progress", ({ payload: [a, b] }) => $("upd-line").parentNode.style.setProperty("--v", b ? a / b : 0));
on("update-ready", () => { $("upd-text").textContent = "Перезапускаюсь"; });
on("update-failed", ({ payload: e }) => { $("update").hidden = true; toast(e || "Обновить лаунчер не вышло. Играть можно и на этой версии"); });

// Портал для экрана запуска: одна клетка из текстур мира
const portal = async () => {
  const im = new Image(); im.src = "world/tiles.png"; await im.decode();
  const c = document.createElement("canvas"); c.width = c.height = 16;
  c.getContext("2d").drawImage(im, 0, TILES.indexOf("portal") * 16, 16, 16, 0, 0, 16, 16);
  document.documentElement.style.setProperty("--portal", `url(${c.toDataURL()})`);
};

// ---------- Начало ----------
const load = async () => {
  MAN = await call("get_manifest");
  Object.assign(SEASON, MAN.season || {});
  PACKS = MAN.versions.slice();
  // Сезон показываем всегда, даже если сборки в раздаче ещё нет
  if (!PACKS.some((p) => p.id === SEASON.id)) PACKS.unshift({ id: SEASON.id, title: SEASON.title, status: "soon" });
  PACKS.sort((a, b) => (b.id === SEASON.id) - (a.id === SEASON.id));
  if (SET.private_code) merge(await call("unlock_private", { code: SET.private_code }).catch(() => []));
  showPacks(); showLinks();
  choose(PACKS.find((p) => p.id === SET.last_version && p.status === "ready") || PACKS[0], true);
  call("get_news", { url: SEASON.news }).then(showNews).catch(() => showNews([]));
};
const init = async () => {
  const st = await call("get_state");
  SET = st.settings; SYS = st.system; SET.optional_mods ||= {};
  nick.value = SET.nickname; nickWidth();
  portal().catch(log);
  if (SET.live_scene === false) Scene.enable(false); else if (!st.running) Scene.start();
  try { await load(); } catch (e) { oops(e); $("oops-do").innerHTML = `<button class="btn main">Попробовать ещё раз</button>`; $("oops-do").firstChild.onclick = () => { $("oops").hidden = true; mode("load"); init(); }; return; }
  if (st.admin) App.admin.start();
  if (st.running) { running = true; return gate("run"); }
  if (st.last_exit) oops(st.last_exit); else { mode("idle"); if (!SET.nickname && INFO.state !== "soon") setTimeout(() => nick.focus(), 400); }
  call("check_for_update").catch(log);
};
init();
}
