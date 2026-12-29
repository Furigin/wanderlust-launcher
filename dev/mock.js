// Поддельный Rust, чтобы смотреть интерфейс в обычном браузере: python dev/preview.py
// Состояния через адрес: ?soon  ?new  ?update  ?ready  ?crash  ?net  ?running  ?nonick  ?admin  ?admin&bad  ?admin&same
{
const q = new URLSearchParams(location.search), has = (k) => q.has(k), wait = (ms) => new Promise((r) => setTimeout(r, ms)), ears = {};
const emit = (n, payload) => (ears[n] || []).forEach((f) => f({ payload }));
window.mockEmit = emit;            // чтобы слать события руками из консоли
let stop = false;
const mods = [["Iris", "Шейдеры: вода, тени и мягкий свет. На слабой видеокарте лучше не включать.", 2751198, ["s"], []], ["Sodium", "Поднимает FPS. Включай первым.", 1128681, [], ["i"], "s"], ["Xaero's Minimap", "Карта в углу экрана.", 2170951, [], []], ["Better Clouds", "Объёмные облака вместо плоских.", 1432123, ["l"], []], ["AppleSkin", "Показывает, насколько еда насытит.", 80690, [], []], ["AmbientSounds", "Звуки природы: ветер, птицы, прибой.", 84813650, [], []], ["Punchy", "Живее анимация удара.", 2048989, [], []], ["Wakes", "След на воде за лодкой.", 196129, [], []], ["Chat Heads", "Голова игрока рядом с сообщением в чате.", 97481, [], []]]
  .map(([name, description, size_bytes, requires, needed_by, id]) => ({ id: id || name[0].toLowerCase() + name.length, name, description, size_bytes, requires, needed_by, default_value: false, hidden: false }));
const CRASH = { kind: "crash", title: "Игра закрылась с ошибкой", text: "Не хватило памяти. Добавь её в настройках лаунчера, хотя бы до 6 ГБ.", actions: ["settings", "fix", "report"], log: "java.lang.OutOfMemoryError: Java heap space\n\tat net.minecraft.client.main.Main.main(Main.java:218)" };
const NET = { kind: "net", title: "Пропал интернет", text: "Скачано 612 МБ, они никуда не денутся. Проверь связь и нажми кнопку, продолжу с этого места.", actions: ["retry", "report"], log: "error sending request for url" };
const now = Date.now(), M = (id, name, version, x = {}) => ({ id, name, version, file: `${id}-${version}.jar`, size: 1.1e6, sha: id + version, stamp: id, mode: "on", about: "", note: "", who: "Furigin", at: now - 3 * 864e5, ...x });
const ADMIN = { me: { name: "Furigin", owner: true }, rev: 7, mods: [M("labtech", "Лабораторная техника", "2.0.3", { who: "Помощник", at: now - 6e5, note: "починил гермодверь" }), M("slingshot", "Рогатка", "1.2.0", { at: now - 72e5 }), M("fxparticles", "FX Particles", "1.2.2"), M("iris", "Iris", "1.11.2", { mode: "optional", about: "Шейдеры" }), M("piezite", "Пьезит", "1.4.1"), M("spark", "spark", "1.10", { mode: "off" })],
  changes: [{ id: "labtech", name: "Лабораторная техника", what: "file", from: "2.0.2", to: "2.0.3", who: "Помощник", at: now - 6e5, note: "починил гермодверь" }, { id: "slingshot", name: "Рогатка", what: "add", to: "1.2.0", who: "Furigin", at: now - 72e5, note: "" }, { id: "arrival", name: "Arrival", what: "remove", from: "1.1.0" }],
  problems: has("bad") ? [{ stop: true, id: "x", text: "Рогатка: не хватает мода geckolib (4.7 или новее)" }] : [{ stop: false, id: "labtech", text: "Лабораторная техника: на сервере 2.0.2, а тут 2.0.3. Пока там не обновить, игроков может не пустить" }],
  live: { n: 4, at: now - 864e5, who: "Furigin", note: "новые дверцы" }, history: [{ n: 4, at: now - 864e5, who: "Furigin", note: "новые дверцы", count: 40 }, { n: 3, at: now - 3 * 864e5, who: "Помощник", note: "рогатка быстрее", count: 40 }, { n: 2, at: now - 5 * 864e5, who: "Furigin", note: "", count: 38 }],
  server: { at: now - 864e5, who: "Furigin", count: 50 }, log: [{ at: now - 6e5, who: "Помощник", what: "Лабораторная техника: 2.0.2 → 2.0.3" }, { at: now - 72e5, who: "Furigin", what: "добавил Рогатка 1.2.0" }], people: [{ name: "Помощник", at: now - 9 * 864e5, seen: now - 6e5 }] };
if (has("same")) Object.assign(ADMIN, { changes: [], problems: [] });
const state = has("soon") ? "soon" : has("new") ? "new" : has("update") ? "update" : "ready";
const api = {
  get_state: () => ({ settings: { nickname: has("nonick") ? "" : "Stray_Fox", ram_mb: 6144, optional_mods: {}, window_mode: "", window_w: 1280, window_h: 720 }, system: { total_ram_mb: 16121, recommended_ram_mb: 6144, safe_max_ram_mb: 12288, version: "1.0.0" }, running: has("running"), admin: has("admin"), last_exit: has("crash") ? CRASH : null }),
  get_settings: () => ({}), get_manifest: () => ({ links: { discord: "https://discord.gg/x", donate: "https://x" }, versions: [{ id: "stray-souls", title: "Wanderlust Stray Souls", status: has("soon") ? "soon" : "ready" }, { id: "wanderlust-create", title: "Wanderlust Create", status: "ready" }] }),
  check_version: () => ({ state }), first_size: () => 1.21e9, get_optional_mods: () => mods, get_news: () => has("news") ? [{ date: "24 декабря", title: "", text: "Проверяем рогатку. Динамит тоже летает, постройки целы, стойкам для брони не повезло.", url: "https://t.me/x" }, { date: "20 декабря", text: "Радио заработало: записываешь свою песню на пластинку и ставишь в эфир.", url: "https://t.me/x" }] : [],
  get_server_status: ({ versionId }) => has("soon") ? { unknown: true } : { online: true, players_online: versionId === "stray-souls" ? 7 : 0, players_sample: [] },
  get_places: () => ({ dir: "C:\\Users\\Игрок\\AppData\\Roaming\\Wanderlust", bytes: 3.4e9, played: 45300 }),
  unlock_private: ({ code }) => code === "1" ? [{ id: "stray-souls", title: "Wanderlust Stray Souls", status: "ready" }] : [], check_for_update: () => false, get_report: () => "отчёт", save_settings: () => {},
  admin_api: () => ADMIN, admin_login: () => ADMIN.me, admin_logout: () => {}, admin_pick: () => [], admin_invite: () => ({ key: "проба", state: ADMIN }), admin_server_list: () => ADMIN,
  cancel_launch: () => { stop = true; }, verify_files: () => wait(1200).then(() => 0),
  async launch() {
    stop = false;
    const steps = has("new") ? [["java", "Скачиваю Java, на ней работает игра", 48e6, .05], ["game", "Скачиваю Minecraft 26.2", 96e6, .25], ["neoforge", "Ставлю NeoForge", 0, .35], ["assets", "Скачиваю звуки и языки игры", 430e6, .6], ["mods", "Скачиваю моды", 310e6, .97], ["start", "Запускаю", 0, 1]] : [["mods", "Проверяю моды", 0, 1]];
    let from = 0;
    for (const [stage, text, total, to] of steps) for (let i = 0; i <= 20; i++) {
      if (stop) throw { kind: "cancel" }; if (has("net") && stage === "assets" && i > 9) throw NET;
      emit("progress", { stage, text, done: total * i / 20, total, unit: total ? "bytes" : "", overall: from + (to - from) * i / 20 }); await wait(+(q.get("ms") || 60)); if (i === 20) from = to;
    }
    emit("spawned"); await wait(7000); emit("game-exited", null);
  },
};
window.__TAURI__ = { core: { invoke: async (n, a = {}) => { await wait(20); return api[n] ? api[n](a) : null; } }, event: { listen: (n, f) => { (ears[n] ||= []).push(f); } }, window: { getCurrentWindow: () => ({ minimize() {}, close() {}, onResized() {}, onFocusChanged() {}, isMinimized: async () => false }) } };
}
