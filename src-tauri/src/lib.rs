// Связка окна (frontend/) и работы. Тут команды, которые зовёт app.js, и жизнь окна: пока идёт игра, окно закрыто
// совсем и ничего не занимает, а сам лаунчер (около 10 МБ) ждёт её конца, чтобы вернуться.
//
//   install.rs   порядок установки            files.rs  Minecraft, NeoForge, звуки     pack.rs   моды и настройки сборки
//   java.rs      своя Java                    net.rs    всё скачивание                 launch.rs запуск игры
//   admin.rs, jar.rs  раздел «Сборка» для тех, кто собирает моды (сервер к нему в mods-server/)
//   trouble.rs   ошибки понятными словами     update.rs обновление самого лаунчера
pub mod admin;
pub mod auth;
pub mod cancel;
pub mod cheats;
pub mod files;
pub mod install;
pub mod jar;
pub mod java;
pub mod launch;
pub mod manifest;
pub mod net;
pub mod news;
pub mod pack;
pub mod packwiz_meta;
pub mod paths;
pub mod playtime;
pub mod private_access;
pub mod progress;
pub mod server_status;
pub mod settings;
pub mod system;
pub mod trouble;
pub mod update;
pub mod version;

use manifest::{Manifest, VersionInfo};
use paths::{AppPaths, PackPaths};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindowBuilder};
use trouble::Trouble;

type Answer<T> = Result<T, Trouble>;

/// Откуда читать манифест. WANDERLUST_MANIFEST подменяет адрес для проверок (ссылка или путь к файлу).
pub fn manifest_source() -> String {
    std::env::var("WANDERLUST_MANIFEST").unwrap_or_else(|_| "https://wanderlust-launcher.ruslanyik8.workers.dev/manifest.json".into())
}

/// Раздача, через которую в сборку загружают моды (mods-server/). В манифесте её можно заменить полем mods_server
const MODS_SERVER: &str = "https://wanderlust-mods.ruslanyik8.workers.dev";

/// Сборка сезона для тех, кто проверяет черновик, пока в манифесте её ещё нет. Потом всё берётся из манифеста
const SEASON: &str = r#"{"id":"stray-souls","title":"Wanderlust Stray Souls","status":"soon","minecraft":{"version":"26.2"},"neoforge":{"version":"26.2.0.75"},
"java":{"major":25,"windows-x64":{"url":"https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.3%2B9/OpenJDK25U-jre_x64_windows_hotspot_25.0.3_9.zip","sha256":"a183e7280220ad5f6fe94ecbf025a5f10fc5797a0b18c600ed8f813c8158c530"}}}"#;

/// Запуск программы без чёрного окна консоли и без чужих настроек Java, которые ломают игру
pub fn quiet_std(exe: &Path) -> std::process::Command {
    let mut c = std::process::Command::new(exe);
    for k in ["_JAVA_OPTIONS", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "CLASSPATH"] {
        c.env_remove(k);
    }
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000); // CREATE_NO_WINDOW
    c
}
pub fn quiet(exe: &Path) -> tokio::process::Command {
    quiet_std(exe).into()
}

// ---------- Что сейчас происходит ----------

struct Game {
    pid: u32,
    /// Закрыли кнопкой в лаунчере: это не вылет
    killed: bool,
}
static GAME: Mutex<Option<Game>> = Mutex::new(None);
/// Чем кончилась игра, если окна в этот момент не было
static LAST_EXIT: Mutex<Option<Trouble>> = Mutex::new(None);
/// Окно спрятали мы сами, а не закрыл игрок
static HIDDEN: Mutex<bool> = Mutex::new(false);

fn app_paths() -> anyhow::Result<AppPaths> {
    AppPaths::new()
}

/// Сборка по id: сначала в общем манифесте, потом в закрытом, если игрок вводил код
async fn find(id: &str) -> anyhow::Result<(Manifest, VersionInfo, PackPaths)> {
    let app = app_paths()?;
    let man = load_manifest(&app).await?;
    let open = man.version(id).filter(|v| v.status == "ready").cloned();
    let ver = match open {
        Some(v) => Some(v),
        None => {
            let code = settings::load(&app).private_code;
            if code.trim().is_empty() { None } else { private_versions(&app, &code).await?.into_iter().find(|v| v.id == id) }
        }
    };
    let ver = ver.ok_or_else(|| Trouble::new("other", "Этой сборки пока нет", "Она ещё не открыта или её убрали с раздачи.", &["retry"]))?;
    let paths = app.pack(&ver.id, ver.java.major);
    Ok((man, ver, paths))
}

/// Манифест. Админу, который включил черновик, сборка с нашей раздачи подменяется черновиком, даже если у игроков она ещё «скоро»
async fn load_manifest(app: &AppPaths) -> anyhow::Result<Manifest> {
    let mut man = manifest::load(app).await?.0;
    if let Some(base) = admin::base().filter(|_| settings::load(app).draft) {
        let season: VersionInfo = serde_json::from_str(SEASON)?;
        // Закрытая сборка по коду не должна встать на место черновика, поэтому он всегда есть в общем списке
        if man.version(&season.id).is_none_or(|v| v.minecraft.version.is_empty() || v.java.windows_x64.url.is_empty()) {
            man.versions.retain(|v| v.id != season.id);
            man.versions.insert(0, season.clone());
        }
        for v in man.versions.iter_mut().filter(|v| v.id == season.id) {
            v.pack.packwiz_url = format!("{base}/draft/pack.toml");
            v.status = "ready".into();
        }
    }
    Ok(man)
}

/// Закрытые сборки. Без связи берём сохранённые, чтобы можно было играть
async fn private_versions(app: &AppPaths, code: &str) -> anyhow::Result<Vec<VersionInfo>> {
    let cache = app.root.join("private-cache.json");
    match private_access::fetch_private_manifest(&manifest_source(), code).await {
        Ok(Some(m)) => {
            let _ = std::fs::write(&cache, serde_json::to_vec(&m)?);
            Ok(m.versions)
        }
        Ok(None) => Ok(Vec::new()),
        Err(e) => match std::fs::read(&cache).ok().and_then(|b| serde_json::from_slice::<Manifest>(&b).ok()) {
            Some(m) => Ok(m.versions),
            None => Err(e),
        },
    }
}

// ---------- Команды: сведения ----------

#[tauri::command]
fn get_state() -> Answer<serde_json::Value> {
    let set = settings::load(&app_paths()?);
    let total = system::total_ram_mb();
    Ok(json!({
        "settings": set,
        "system": {
            "version": env!("CARGO_PKG_VERSION"),
            "total_ram_mb": total,
            "recommended_ram_mb": total.map(system::recommended_ram_mb),
            "safe_max_ram_mb": total.map(system::safe_max_ram_mb),
        },
        "running": GAME.lock().unwrap().is_some(),
        "last_exit": LAST_EXIT.lock().unwrap().take(),
        "admin": admin::base().is_some(),
    }))
}

#[tauri::command]
fn get_settings() -> Answer<settings::Settings> {
    Ok(settings::load(&app_paths()?))
}

#[tauri::command]
fn save_settings(settings: settings::Settings) -> Answer<()> {
    let app = app_paths()?;
    // Папку игры меняет только перенос, окно её не трогает
    let settings = settings::Settings { data_dir: settings::load(&app).data_dir, ..settings };
    Ok(settings::save(&app, &settings)?)
}

#[tauri::command]
async fn get_manifest() -> Answer<Manifest> {
    Ok(load_manifest(&app_paths()?).await?)
}

#[tauri::command]
async fn unlock_private(code: String) -> Answer<Vec<VersionInfo>> {
    Ok(private_versions(&app_paths()?, &code).await?)
}

/// Что написать на главной кнопке: new, update или ready
#[tauri::command]
async fn check_version(version_id: String) -> Answer<serde_json::Value> {
    let (_, ver, paths) = find(&version_id).await?;
    if !install::is_installed(&paths, &ver) {
        // Поставлена старая версия NeoForge: для игрока это обновление, а не установка с нуля
        return Ok(json!({ "state": if pack::is_installed(&paths.game_dir) { "update" } else { "new" } }));
    }
    Ok(match pack::has_update(&paths.game_dir, &ver.pack.packwiz_url).await {
        Ok(Some(true)) => json!({ "state": "update" }),
        Ok(_) => json!({ "state": "ready" }),
        Err(_) => json!({ "state": "ready", "offline": true }),
    })
}

/// Сколько скачается при первой установке
#[tauri::command]
async fn first_size(version_id: String) -> Answer<u64> {
    let (man, ver, paths) = find(&version_id).await?;
    Ok(install::first_size(&paths, &ver, &settings::load(&paths.app), &man.mirrors).await?)
}

#[tauri::command]
async fn get_optional_mods(version_id: String) -> Answer<Vec<packwiz_meta::OptionalMod>> {
    let (_, ver, _) = find(&version_id).await?;
    Ok(packwiz_meta::list_optional_mods(&ver.pack.packwiz_url).await?)
}

#[tauri::command]
async fn get_server_status(version_id: String, url: String) -> Answer<serde_json::Value> {
    if let Ok((_, ver, _)) = find(&version_id).await {
        if !ver.server.host.trim().is_empty() {
            return Ok(json!(server_status::ping(&ver.server.host, ver.server.port).await));
        }
    }
    // Адреса сезонного сервера в лаунчере нет, спрашиваем сайт
    let unknown = json!({ "unknown": true });
    if url.is_empty() {
        return Ok(unknown);
    }
    let Ok(body) = net::bytes(&url, 1).await else { return Ok(unknown) };
    let s: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    if s["setup"] == true || s["online"].is_null() {
        return Ok(unknown);
    }
    Ok(json!({ "online": s["online"], "players_online": s["players"].as_u64().unwrap_or(0) }))
}

#[tauri::command]
async fn get_news(url: String) -> Answer<Vec<news::Post>> {
    let (man, _) = manifest::load(&app_paths()?).await?;
    Ok(news::load(&url, &man.news_feed).await)
}

#[tauri::command]
async fn get_places(version_id: String) -> Answer<serde_json::Value> {
    let app = app_paths()?;
    let game = app.data.join("instances").join(&version_id);
    let bytes = tokio::task::spawn_blocking(move || {
        let mut sum = 0;
        files::walk(&game, &mut |_, size| sum += size);
        sum
    })
    .await
    .unwrap_or(0);
    Ok(json!({ "dir": app.data, "bytes": bytes, "played": playtime::load(&app).seconds_for(&version_id) }))
}

// ---------- Команды: папки, Java, перенос ----------

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Answer<()> {
    use tauri_plugin_opener::OpenerExt;
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err(Trouble::new("other", "Плохая ссылка", "Эта ссылка не открывается.", &[]));
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| anyhow::Error::from(e).into())
}

fn open_dir(app: &AppHandle, dir: &Path) -> Answer<()> {
    use tauri_plugin_opener::OpenerExt;
    std::fs::create_dir_all(dir).map_err(anyhow::Error::from)?;
    app.opener().open_path(dir.display().to_string(), None::<&str>).map_err(|e| anyhow::Error::from(e).into())
}

#[tauri::command]
fn open_game_folder(app: AppHandle, version_id: String) -> Answer<()> {
    open_dir(&app, &app_paths()?.data.join("instances").join(version_id))
}

#[tauri::command]
fn open_logs_folder(app: AppHandle) -> Answer<()> {
    open_dir(&app, &app_paths()?.root)
}

#[tauri::command]
async fn pick_folder() -> Option<PathBuf> {
    rfd::AsyncFileDialog::new().set_title("Куда перенести игру").pick_folder().await.map(|f| f.path().to_path_buf())
}

#[tauri::command]
async fn pick_java(version_id: String) -> Answer<Option<PathBuf>> {
    let (_, ver, paths) = find(&version_id).await?;
    let title = format!("Выбери java.exe версии {}", ver.java.major);
    let Some(f) = rfd::AsyncFileDialog::new().set_title(title).add_filter("Java", &["exe"]).pick_file().await else { return Ok(None) };
    java::check_own(f.path(), ver.java.major).await?;
    let mut set = settings::load(&paths.app);
    set.java_path = f.path().display().to_string();
    settings::save(&paths.app, &set)?;
    Ok(Some(f.path().to_path_buf()))
}

/// Переносит сборки и Java в другую папку. Старое удаляется, только когда всё скопировано и настройка сохранена.
#[tauri::command]
async fn move_data(app: AppHandle, to: PathBuf) -> Answer<()> {
    let progress = progress_for(&app);
    Ok(tokio::task::spawn_blocking(move || move_all(&app_paths()?, to, &progress)).await.map_err(anyhow::Error::from)??)
}

fn move_all(now: &AppPaths, mut to: PathBuf, progress: &progress::Progress) -> anyhow::Result<()> {
    let stay = |text: &str| anyhow::Error::from(Trouble::new("path", "Туда перенести нельзя", text, &[]));
    if GAME.lock().unwrap().is_some() {
        return Err(stay("Сначала закрой игру."));
    }
    // В чужую непустую папку не высыпаемся, заводим свою
    if to.read_dir().is_ok_and(|mut d| d.next().is_some()) && to != now.root {
        to = to.join(paths::PROJECT_DIR_NAME);
    }
    if to == now.data {
        return Err(stay("Игра уже лежит здесь."));
    }
    if to.starts_with(&now.data) && paths::DATA_DIRS.iter().any(|d| to.starts_with(now.data.join(d))) {
        return Err(stay("Эта папка внутри самой игры."));
    }
    if paths::DATA_DIRS.iter().any(|d| to.join(d).exists()) {
        return Err(stay("Там уже лежит какая-то игра Wanderlust."));
    }
    if !paths::java_reads(&to) {
        return Err(Trouble::path(&to).into());
    }
    if std::fs::create_dir_all(&to).is_err() {
        return Err(stay("Такой папки нет или в неё нельзя писать."));
    }

    let mut list = Vec::new();
    for d in paths::DATA_DIRS {
        files::walk(&now.data.join(d), &mut |f, size| list.push((f.to_path_buf(), size)));
    }
    let total: u64 = list.iter().map(|f| f.1).sum();
    if let Some(free) = system::free_space(&to) {
        if free < total + (200 << 20) {
            return Err(Trouble::no_space(total + (200 << 20), free, &to).into());
        }
    }
    progress.stage("move", "Переношу игру", 1.0);
    let copy = || -> anyhow::Result<()> {
        let mut done = 0;
        for (file, size) in &list {
            let dest = to.join(file.strip_prefix(&now.data)?);
            std::fs::create_dir_all(dest.parent().unwrap_or(&to))?;
            std::fs::copy(file, &dest)?;
            done += size;
            progress.bytes(done, total);
        }
        let mut set = settings::load(now);
        // В корне игра лежит и без настройки. Но если корень Java не читает, он тут и не окажется
        set.data_dir = if to == now.root { String::new() } else { to.display().to_string() };
        settings::save(now, &set)
    };
    let (gone, result) = match copy() {
        Ok(()) => (&now.data, Ok(())),
        Err(e) => (&to, Err(e)), // не вышло: убираем недокопированное, игра остаётся на старом месте
    };
    for d in paths::DATA_DIRS {
        let _ = std::fs::remove_dir_all(gone.join(d));
    }
    result
}

// ---------- Команды: проверка, переустановка, отчёт ----------

#[tauri::command]
async fn verify_files(app: AppHandle, version_id: String) -> Answer<usize> {
    let (_, ver, paths) = find(&version_id).await?;
    let progress = progress_for(&app);
    let work = async {
        tokio::task::spawn_blocking(move || {
            progress.stage("verify", "Сверяю файлы игры", 0.8);
            let game = files::verify(&paths, &ver.neoforge.version, &progress)?;
            progress.stage("verify", "Сверяю моды", 1.0);
            Ok(game + files::remove_bad(&pack::mod_items(&paths.game_dir), &progress)?)
        })
        .await?
    };
    Ok(cancel::unless_stopped(work).await?)
}

#[tauri::command]
async fn reinstall_version(version_id: String) -> Answer<()> {
    let game = app_paths()?.data.join("instances").join(version_id);
    Ok(tokio::task::spawn_blocking(move || pack::wipe(&game)).await.map_err(anyhow::Error::from)??)
}

/// Отчёт для команды. Без ника, кода доступа, имени пользователя Windows и адресов
#[tauri::command]
fn get_report() -> Answer<String> {
    let app = app_paths()?;
    let set = settings::load(&app);
    let read = |p: &Path, n| std::fs::read(p).map(|b| trouble::tail(&String::from_utf8_lossy(&b), n)).unwrap_or_else(|_| "нет".into());
    let game = app.data.join("instances").join(&set.last_version);
    let mut mods: Vec<String> = std::fs::read_dir(game.join("mods")).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    mods.sort();
    let text = format!(
        "Wanderlust {}, сборка {}\nПамять: {} из {} МБ. Java: {}. Свободно на диске: {} ГБ\nСвои моды: {}\nВсе моды ({}): {}\n\n--- launcher.log ---\n{}\n\n--- game.log ---\n{}\n\n--- отчёт о вылете ---\n{}",
        env!("CARGO_PKG_VERSION"), set.last_version, set.ram_mb, system::total_ram_mb().unwrap_or(0),
        if set.java_path.is_empty() { "встроенная" } else { "своя" },
        system::free_space(&app.data).unwrap_or(0) >> 30,
        pack::own_mods(&game).join(", "), mods.len(), mods.join(", "),
        read(&app.root.join("launcher.log"), 60), read(&app.game_log, 120),
        crash_report(&game, None).map(|t| t.lines().take(80).collect::<Vec<_>>().join("\n")).unwrap_or_else(|| "нет".into()),
    );
    Ok(hide_private(&text, &[&set.nickname, &set.private_code, &admin::secret()]))
}

/// Последний отчёт о вылете, если он новее since
fn crash_report(game: &Path, since: Option<std::time::SystemTime>) -> Option<String> {
    let files = std::fs::read_dir(game.join("crash-reports")).ok()?.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())));
    let (at, path) = files.max_by_key(|f| f.0)?;
    (since.is_none_or(|s| at >= s)).then(|| std::fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default())
}

fn hide_private(text: &str, secrets: &[&str]) -> String {
    let mut out = text.to_string();
    if let Some(home) = std::env::var_os("USERPROFILE").and_then(|h| h.into_string().ok()).filter(|h| h.len() > 3) {
        out = out.replace(&home, "%USERPROFILE%").replace(&home.replace('\\', "/"), "%USERPROFILE%");
    }
    for s in secrets.iter().filter(|s| s.len() > 2) {
        out = out.replace(*s, "***");
    }
    // Адреса вида 1.2.3.4. Версии вроде 26.2.0.75 тоже из четырёх чисел, их узнаём по приставке
    let ip = |w: &str| w.split('.').count() == 4 && w.split('.').all(|p| !p.is_empty() && p.len() < 4 && p.chars().all(|c| c.is_ascii_digit()));
    out.lines()
        .map(|line| {
            let lower = line.to_lowercase();
            if !["connecting", "quickplay", "server", "адрес", "ping"].iter().any(|k| lower.contains(k)) {
                return line.to_string();
            }
            let mut res = String::new();
            let mut word = String::new();
            for c in line.chars().chain(['\n']) {
                if c.is_ascii_digit() || c == '.' {
                    word.push(c);
                } else {
                    res.push_str(if ip(word.trim_end_matches('.')) { "<адрес>" } else { &word });
                    word.clear();
                    res.push(c);
                }
            }
            res.trim_end_matches('\n').to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[tauri::command]
fn frontend_log(level: String, message: String) {
    if level == "error" { log::error!("[окно] {message}") } else { log::info!("[окно] {message}") }
}

// ---------- Раздел «Сборка» ----------

#[tauri::command]
async fn admin_login(key: String) -> Answer<serde_json::Value> {
    let app = app_paths()?;
    // Манифест мог и не открыться, ключ от этого не зависит
    let base = manifest::load(&app).await.map(|m| m.0.mods_server).unwrap_or_default();
    Ok(admin::login(&app.root, if base.is_empty() { MODS_SERVER } else { &base }, &key).await?)
}

#[tauri::command]
fn admin_logout() -> Answer<()> {
    let app = app_paths()?;
    admin::logout(&app.root);
    let mut set = settings::load(&app);
    set.draft = false;
    Ok(settings::save(&app, &set)?)
}

#[tauri::command]
async fn admin_api(method: String, path: String, body: Option<serde_json::Value>) -> Answer<serde_json::Value> {
    Ok(admin::api(&method, &path, body).await?)
}

/// Загружает jar и папки в черновик. mods: моды черновика, какими их сейчас видит человек
#[tauri::command]
async fn admin_upload(app: AppHandle, paths: Vec<PathBuf>, mods: Vec<serde_json::Value>) -> Answer<usize> {
    let files = admin::collect(&paths);
    if files.is_empty() {
        return Err(Trouble::new("jar", "Нечего загружать", "Нужны файлы .jar или папка с ними.", &[]));
    }
    Ok(admin::upload(files, &mods, &move |s| { let _ = app.emit("admin-upload", s); }).await)
}

#[tauri::command]
async fn admin_pick() -> Vec<PathBuf> {
    rfd::AsyncFileDialog::new().set_title("Какие моды загрузить").add_filter("Моды", &["jar"]).pick_files().await.unwrap_or_default().iter().map(|f| f.path().to_path_buf()).collect()
}

/// Список модов с игрового сервера: выбираешь папку mods, на раздачу уходят только названия и версии
#[tauri::command]
async fn admin_server_list() -> Answer<Option<serde_json::Value>> {
    let Some(dir) = rfd::AsyncFileDialog::new().set_title("Папка mods с игрового сервера").pick_folder().await else { return Ok(None) };
    let dir = dir.path().to_path_buf();
    let mods = tokio::task::spawn_blocking(move || admin::server_list(&[dir])).await.map_err(anyhow::Error::from)?;
    if mods.is_empty() {
        return Err(Trouble::new("jar", "Модов не нашёл", "В этой папке нет jar с модами NeoForge.", &[]));
    }
    Ok(Some(admin::api("POST", "/admin/server", Some(json!({ "mods": mods }))).await?))
}

/// Даёт человеку доступ. Ключ возвращается один раз, чтобы окно положило его в буфер обмена
#[tauri::command]
async fn admin_invite(name: String) -> Answer<serde_json::Value> {
    let (key, hash) = admin::new_key()?;
    let state = admin::api("POST", "/admin/people", Some(json!({ "name": name, "hash": hash }))).await?;
    Ok(json!({ "key": key, "state": state }))
}

// ---------- Обновление лаунчера ----------

#[tauri::command]
async fn check_for_update(app: AppHandle) -> Answer<bool> {
    let (man, saved) = manifest::load(&app_paths()?).await?;
    if saved || !update::is_update_available(&man) {
        return Ok(false);
    }
    log::info!("Есть версия {}, обновляюсь", man.launcher.version);
    let _ = app.emit("update-started", &man.launcher.version);
    let a = app.clone();
    match update::download_and_apply(&man, move |x, y| { let _ = a.emit("update-progress", (x, y)); }).await {
        Ok(()) => {
            let _ = app.emit("update-ready", ());
            tokio::time::sleep(Duration::from_millis(400)).await;
            app.exit(0);
            Ok(true)
        }
        Err(e) => {
            // Не повод не пустить играть: остаёмся на текущей версии
            log::warn!("Обновление не встало: {e:#}");
            let t = Trouble::from(e);
            let text = if t.kind == "access" { "Лаунчер не может обновиться в этой папке. Перенеси его, например, на рабочий стол".to_string() } else { format!("Обновить лаунчер не вышло: {}. Играть можно и так", t.title.to_lowercase()) };
            let _ = app.emit("update-failed", text);
            Ok(false)
        }
    }
}

// ---------- Установка и запуск ----------

fn progress_for(app: &AppHandle) -> progress::Progress {
    let app = app.clone();
    progress::Progress::new(move |e| { let _ = app.emit("progress", e); })
}

#[tauri::command]
fn cancel_launch() {
    cancel::request();
}

#[tauri::command]
async fn launch(app: AppHandle, version_id: String, nick: String) -> Answer<()> {
    let r = cancel::unless_stopped(prepare_and_start(&app, &version_id, &nick)).await;
    Ok(r.inspect_err(|e| log::warn!("Запуск не состоялся: {e:#}"))?)
}

async fn prepare_and_start(app: &AppHandle, id: &str, nick: &str) -> anyhow::Result<()> {
    if GAME.lock().unwrap().is_some() {
        return Err(Trouble::new("busy", "Игра уже идёт", "Закрой её и попробуй снова.", &["retry"]).into());
    }
    let (man, ver, paths) = find(id).await?;
    if !paths::java_reads(&paths.app.data) {
        return Err(Trouble::path(&paths.app.data).into());
    }

    // До всех загрузок: незачем качать гигабайт, чтобы узнать, что не пустят. Подробности только в журнал
    let found = cheats::scan(&paths.game_dir, &man.anticheat.blocklist);
    if !found.is_empty() {
        log::warn!("Запуск закрыт: {}", found.iter().map(|d| d.file.as_str()).collect::<Vec<_>>().join(", "));
        return Err(Trouble::new("blocked", "Игра не запустилась", cheats::block_message(&man.anticheat.contact), &["retry"]).into());
    }

    let set = settings::load(&paths.app);
    let (java, version) = install::install(&paths, &ver, &set, &man.mirrors, &progress_for(app)).await?;
    let server = (!ver.server.host.trim().is_empty()).then(|| format!("{}:{}", ver.server.host, ver.server.port));
    let child = launch::start(&paths, &java, &version, nick, &set, server.as_deref())?;
    log::info!("Игра запущена, процесс {}", child.id());
    *GAME.lock().unwrap() = Some(Game { pid: child.id(), killed: false });
    let _ = app.emit("spawned", ());
    let (app, id, nick) = (app.clone(), ver.id, nick.to_string());
    std::thread::spawn(move || watch(&app, child, &paths, &id, &nick, &set));
    Ok(())
}

/// Ждёт окно игры, убирает лаунчер, ждёт конца игры, возвращает лаунчер
fn watch(app: &AppHandle, mut child: std::process::Child, paths: &PackPaths, id: &str, nick: &str, set: &settings::Settings) {
    let (start, unix, clock) = (Instant::now(), playtime::now_unix(), std::time::SystemTime::now());
    let mut shown = false;
    let code = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s.code().unwrap_or(-1),
            Ok(None) => {}
            Err(_) => break -1,
        }
        // Три секунды камера летит в портал, раньше не дёргаемся
        if !shown && start.elapsed() > Duration::from_millis(3500) && launch::has_window(child.id()) {
            shown = true;
            let _ = app.emit("game-window", ());
            if !set.keep_open {
                std::thread::sleep(Duration::from_millis(1200)); // окно игры уже на месте, тогда уходим
                if let Some(w) = app.get_webview_window("main") {
                    *HIDDEN.lock().unwrap() = true;
                    let _ = w.destroy();
                }
            }
        }
        std::thread::sleep(Duration::from_millis(if shown { 1000 } else { 300 }));
    };
    let killed = GAME.lock().unwrap().take().is_some_and(|g| g.killed);
    let seconds = start.elapsed().as_secs();
    log::info!("Игра закрылась: код {code}, {seconds} с{}", if killed { ", закрыли из лаунчера" } else { "" });
    if let Err(e) = playtime::record_session(&paths.app, id, nick, unix, seconds) {
        log::warn!("Время не записалось: {e:#}");
    }
    let crash = (code != 0 && !killed).then(|| {
        let mut text = std::fs::read(&paths.app.game_log).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        if let Some(r) = crash_report(&paths.game_dir, Some(clock)) {
            text = r + "\n\n--- game.log ---\n" + &text;
        }
        let mut t = trouble::crash(code, &text, &pack::own_mods(&paths.game_dir), !set.java_path.is_empty());
        t.log = hide_private(&t.log, &[&set.private_code]);
        t
    });
    let hidden = std::mem::take(&mut *HIDDEN.lock().unwrap());
    if app.get_webview_window("main").is_some() {
        let _ = app.emit("game-exited", &crash);
        show_window(app);
    } else if hidden || crash.is_some() {
        *LAST_EXIT.lock().unwrap() = crash;
        show_window(app);
    } else {
        app.exit(0); // игрок сам закрыл лаунчер, пока играл
    }
}

#[tauri::command]
fn kill_game() {
    if let Some(g) = GAME.lock().unwrap().as_mut() {
        g.killed = true;
        let _ = quiet_std(Path::new("taskkill")).args(["/F", "/T", "/PID", &g.pid.to_string()]).status();
    }
}

// ---------- Окно ----------

/// Показывает окно лаунчера, а если его нет, создаёт
fn show_window(app: &AppHandle) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let window = a.get_webview_window("main").or_else(|| {
            let conf = a.config().app.windows.first()?.clone();
            // Создавать окно прямо отсюда нельзя: WebView2 ждёт этот же поток
            let a = a.clone();
            std::thread::spawn(move || match WebviewWindowBuilder::from_config(&a, &conf).and_then(|b| b.build()) {
                Ok(w) => { let _ = w.set_focus(); }
                Err(e) => log::error!("Окно не открылось: {e}"),
            });
            None
        });
        if let Some(w) = window {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    });
}

pub fn run() {
    update::wait_for_old();
    let testing = std::env::var_os("WANDERLUST_HOME").is_some();
    let mut builder = tauri::Builder::default();
    if !testing {
        // Второй запуск показывает уже открытый лаунчер
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)));
    }
    builder
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            use tauri_plugin_log::{Builder, RotationStrategy, Target, TargetKind};
            let mut log = Builder::new().clear_targets().level(log::LevelFilter::Info).max_file_size(1_000_000).rotation_strategy(RotationStrategy::KeepOne).timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal);
            if let Ok(root) = paths::root() {
                let _ = std::fs::create_dir_all(&root);
                admin::restore(&root);
                log = log.target(Target::new(TargetKind::Folder { path: root, file_name: Some("launcher".into()) }));
            }
            app.handle().plugin(log.build())?;
            log::info!("Лаунчер {} запущен", env!("CARGO_PKG_VERSION"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_state, get_settings, save_settings, get_manifest, unlock_private, check_version, first_size, get_optional_mods, get_server_status, get_news, get_places,
            open_url, open_game_folder, open_logs_folder, pick_folder, pick_java, move_data, verify_files, reinstall_version, get_report, frontend_log,
            check_for_update, cancel_launch, launch, kill_game,
            admin_login, admin_logout, admin_api, admin_upload, admin_pick, admin_server_list, admin_invite,
        ])
        .build(tauri::generate_context!())
        .expect("лаунчер не запустился")
        .run(|_, event| {
            // Окно закрыто, но игра идёт: остаёмся ждать её конца
            if let tauri::RunEvent::ExitRequested { api, code: None, .. } = event {
                if GAME.lock().unwrap().is_some() {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_has_no_private_data() {
        let t = hide_private("Connecting to 213.10.20.30, 25565\nneoforge 26.2.0.75\nник Fox_1", &["Fox_1", ""]);
        assert_eq!(t, "Connecting to <адрес>, 25565\nneoforge 26.2.0.75\nник ***");
    }

    #[test]
    fn move_keeps_everything_and_cleans_up() {
        let base = std::env::temp_dir().join(format!("wl-move-{} пробел", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (root, to) = (base.join("root"), base.join("новая"));
        std::fs::create_dir_all(root.join("instances/a/saves")).unwrap();
        std::fs::write(root.join("instances/a/saves/мир.dat"), "мир").unwrap();
        std::fs::create_dir_all(&to).unwrap();
        std::fs::write(to.join("чужое.txt"), "x").unwrap();
        let app = AppPaths::at(root.clone(), root.clone());
        move_all(&app, to.clone(), &progress::Progress::silent()).unwrap();
        let now = to.join("Wanderlust");
        assert_eq!(std::fs::read_to_string(now.join("instances/a/saves/мир.dat")).unwrap(), "мир");
        assert!(!root.join("instances").exists() && to.join("чужое.txt").exists());
        assert_eq!(settings::data_dir(&app.launcher_json), Some(now.clone()));
        // И обратно, в корень
        move_all(&AppPaths::at(root.clone(), now), root.clone(), &progress::Progress::silent()).unwrap();
        assert!(root.join("instances/a/saves/мир.dat").exists());
        assert_eq!(settings::data_dir(&app.launcher_json), None);
        let _ = std::fs::remove_dir_all(&base);
    }
}
