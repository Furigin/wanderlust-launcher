// Моды и настройки сборки. Раздача лежит в формате packwiz: pack.toml -> index.toml -> по файлу .pw.toml на мод.
//
// Главное правило: трогаем только то, что сами положили. Что положили, записано в wl-pack.json в папке игры.
// Мод, который игрок добавил руками, туда не попадает, поэтому ни обновление, ни «поставить заново» его не удалит.
//
// Раньше это делал packwiz-installer на Java. Он ставил все моды по желанию, даже выключенные, не умел продолжать
// оборванный файл и не замечал испорченных. Папки, которые он вёл (packwiz.json), подхватываем без перекачки.
use crate::net::{self, hash_bytes, Algo, Item};
use crate::progress::Progress;
use anyhow::{bail, Context, Result};
use futures_util::{future::BoxFuture, StreamExt, TryStreamExt};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

const STATE: &str = "wl-pack.json";
const OLD_STATE: &str = "packwiz.json";

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct State {
    /// Хеш index.toml, до которого всё доведено
    index: String,
    files: BTreeMap<String, Entry>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct Entry {
    /// Хеш записи в index.toml. Поменялся, значит файл или его описание новые
    hash: String,
    /// Куда положить, от папки игры, через /
    dest: String,
    urls: Vec<String>,
    algo: String,
    file_hash: String,
    /// true: мод из .pw.toml. false: обычный файл пака (настройки), его игрок может менять
    is_mod: bool,
    #[serde(default)]
    optional: bool,
    #[serde(default)]
    default_on: bool,
    /// Файл ставится один раз и больше не обновляется
    #[serde(default)]
    preserve: bool,
    #[serde(default)]
    server_only: bool,
    /// Лежит на диске, положили мы
    #[serde(default)]
    installed: bool,
    /// Размер на диске после установки
    #[serde(default)]
    size: Option<u64>,
    /// Размер, который обещала раздача
    #[serde(default)]
    told: Option<u64>,
}

#[derive(Deserialize)]
struct PackToml {
    index: IndexRef,
}
#[derive(Deserialize)]
struct IndexRef {
    file: String,
    #[serde(rename = "hash-format")]
    hash_format: String,
    hash: String,
}
#[derive(Deserialize)]
struct IndexToml {
    #[serde(rename = "hash-format")]
    hash_format: String,
    #[serde(default)]
    files: Vec<IndexFile>,
}
#[derive(Deserialize)]
struct IndexFile {
    file: String,
    hash: String,
    #[serde(rename = "hash-format")]
    hash_format: Option<String>,
    #[serde(default)]
    metafile: bool,
    #[serde(default)]
    preserve: bool,
}
#[derive(Deserialize)]
struct ModToml {
    filename: String,
    #[serde(default)]
    side: String,
    download: Download,
    #[serde(default)]
    option: ModOption,
    update: Option<toml::Value>,
}
#[derive(Deserialize)]
struct Download {
    url: Option<String>,
    #[serde(rename = "hash-format")]
    hash_format: String,
    hash: String,
    #[serde(default)]
    mode: String,
    /// Размер в байтах. Есть у сборок с нашей раздачи (mods-server), у чистого packwiz его нет
    size: Option<u64>,
}
#[derive(Deserialize, Default)]
struct ModOption {
    #[serde(default)]
    optional: bool,
    #[serde(default)]
    default: bool,
}

/// Что надо сделать, чтобы папка игры совпала с раздачей
pub struct Plan {
    game: PathBuf,
    state: State,
    pub items: Vec<Item>,
    keys: Vec<String>,
    remove: Vec<String>,
}

impl Plan {
    pub fn bytes(&self) -> u64 {
        self.items.iter().filter_map(|i| i.size).sum()
    }
}

fn load_state(game: &Path) -> State {
    if let Some(s) = std::fs::read(game.join(STATE)).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
        return s;
    }
    old_state(game).unwrap_or_default()
}

/// Папка от старого лаунчера: берём из packwiz.json, что и куда он положил
fn old_state(game: &Path) -> Option<State> {
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(game.join(OLD_STATE)).ok()?).ok()?;
    let mut s = State::default();
    for (key, v) in json.get("cachedFiles")?.as_object()? {
        let Some(dest) = v.get("cachedLocation").and_then(|x| x.as_str()) else { continue };
        let hash = v.pointer("/hash/value").and_then(|x| x.as_str()).unwrap_or_default();
        let dest = dest.replace('\\', "/").trim_start_matches("./").to_string();
        s.files.insert(key.clone(), Entry { hash: hash.into(), dest, is_mod: key.ends_with(".pw.toml"), installed: true, ..Default::default() });
    }
    Some(s)
}

/// Пути из пака не должны вести за пределы папки игры
fn safe(rel: &str) -> Result<String> {
    let rel = rel.replace('\\', "/");
    let ok = !rel.is_empty() && !rel.contains(':') && Path::new(&rel).components().all(|c| matches!(c, Component::Normal(_)));
    if !ok {
        bail!("В сборке странный путь: {rel}");
    }
    Ok(rel)
}

/// Адрес соседнего файла. Имена с пробелами, решётками и скобками кодируются как надо.
fn beside(base: &Url, rel: &str) -> Result<Url> {
    let mut url = base.clone();
    url.set_query(None);
    url.path_segments_mut().map_err(|()| anyhow::anyhow!("Плохая ссылка на сборку"))?.pop().extend(rel.split('/').filter(|s| !s.is_empty()));
    Ok(url)
}

async fn fetch_checked(url: Url, format: &str, hash: &str, name: &str) -> Result<String> {
    let mut got = String::new();
    for n in 0..3 {
        let body = net::bytes(url.as_str(), 5).await?;
        got = hash_bytes(Algo::parse(format).with_context(|| format!("Незнакомый вид суммы {format}"))?, &body);
        if got.eq_ignore_ascii_case(hash) {
            return Ok(String::from_utf8(body)?);
        }
        // Раздача обновляется не одним мигом: новый индекс уже виден, а файл ещё старый
        tokio::time::sleep(std::time::Duration::from_secs(1 + 2 * n)).await;
    }
    Err(crate::trouble::BadFile { name: name.into(), want: hash.into(), got }.into())
}

async fn read_pack(url: &str) -> Result<(Url, PackToml)> {
    let url = Url::parse(url).context("Плохая ссылка на сборку")?;
    // Две попытки: если раздачи не видно, лучше быстро запустить то, что стоит
    let text = String::from_utf8(net::bytes(url.as_str(), 2).await?)?;
    let pack = toml::from_str(&text).context("pack.toml не читается")?;
    Ok((url, pack))
}

/// Есть ли в раздаче что-то новее. None: сборка ещё не ставилась.
pub async fn has_update(game: &Path, url: &str) -> Result<Option<bool>> {
    let state = load_state(game);
    if state.files.is_empty() {
        return Ok(None);
    }
    Ok(Some(state.index != read_pack(url).await?.1.index.hash))
}

pub fn is_installed(game: &Path) -> bool {
    !load_state(game).files.is_empty()
}

/// Сверяет раздачу с тем, что лежит на диске. chosen: выбор модов по желанию.
pub fn plan<'a>(game: &'a Path, url: &'a str, chosen: &'a HashMap<String, bool>, progress: &'a Progress) -> BoxFuture<'a, Result<Plan>> {
    Box::pin(make_plan(game, url, chosen, progress))
}

async fn make_plan(game: &Path, url: &str, chosen: &HashMap<String, bool>, progress: &Progress) -> Result<Plan> {
    let old = load_state(game);
    let (pack_url, pack) = read_pack(url).await?;
    let mut files = BTreeMap::new();

    if old.index == pack.index.hash {
        files = old.files.clone();
    } else {
        let index_url = beside(&pack_url, &pack.index.file)?;
        let index: IndexToml = toml::from_str(&fetch_checked(index_url.clone(), &pack.index.hash_format, &pack.index.hash, "index.toml").await?).context("index.toml не читается")?;
        let (index_url, default_format, old) = (&index_url, &index.hash_format.clone(), &old);
        let (all, seen) = (index.files.len() as u64, &std::sync::atomic::AtomicU64::new(0));
        let list: Vec<(String, Entry)> = futures_util::stream::iter(index.files)
            .map(|f| async move {
                // Описание не менялось: второй раз не скачиваем
                if let Some(e) = old.files.get(&f.file).filter(|e| e.hash == f.hash && !e.urls.is_empty()) {
                    return Ok::<_, anyhow::Error>((f.file.clone(), e.clone()));
                }
                let url = beside(index_url, &f.file)?;
                let format = f.hash_format.as_ref().unwrap_or(default_format);
                let mut e = if f.metafile {
                    let m: ModToml = toml::from_str(&fetch_checked(url, format, &f.hash, &f.file).await?).with_context(|| format!("{} не читается", f.file))?;
                    mod_entry(&f.file, m)?
                } else {
                    Entry { dest: safe(&f.file)?, urls: vec![url.into()], algo: format.clone(), file_hash: f.hash.clone(), ..Default::default() }
                };
                e.hash = f.hash.clone();
                e.preserve = f.preserve;
                progress.count(seen.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1, all);
                Ok((f.file.clone(), e))
            })
            .buffer_unordered(32)
            .try_collect()
            .await?;
        files.extend(list);
    }

    let on = |key: &str, e: &Entry| !e.server_only && (!e.optional || *chosen.get(key).unwrap_or(&e.default_on));
    let wanted: HashSet<String> = files.iter().filter(|(k, e)| on(k, e)).map(|(_, e)| e.dest.to_lowercase()).collect();
    let remove = old.files.values().filter(|e| e.installed && !wanted.contains(&e.dest.to_lowercase())).map(|e| e.dest.clone()).collect();

    // Что скачать. Проверка хешей читает с диска, поэтому в отдельном потоке
    let dir = game.to_path_buf();
    let chosen = chosen.clone();
    let mut plan = tokio::task::spawn_blocking(move || {
        let (mut items, mut keys) = (Vec::new(), Vec::new());
        for (key, e) in &mut files {
            if e.server_only || (e.optional && !*chosen.get(key).unwrap_or(&e.default_on)) {
                e.installed = false;
                continue;
            }
            let algo = Algo::parse(&e.algo).with_context(|| format!("{key}: незнакомый вид суммы {}", e.algo))?;
            let mut item = Item::new("", algo, &e.file_hash, e.size, dir.join(&e.dest));
            item.urls = e.urls.clone();
            let told = e.told;
            let have = item.dest.is_file();
            // Описание файла то же, что в прошлый раз. Настройки игрок мог поменять под себя, их не сверяем
            let same = old.files.get(key).is_some_and(|o| o.installed && o.hash == e.hash);
            let ok = have && if e.is_mod { if same && e.size.is_some() { item.looks_ok() } else { item.is_ok() } } else { same || e.preserve || item.is_ok() };
            e.installed = ok;
            if ok {
                e.size = item.dest.metadata().ok().map(|m| m.len());
            } else {
                item.size = told;
                items.push(item);
                keys.push(key.clone());
            }
        }
        Ok::<_, anyhow::Error>(Plan { game: dir, state: State { index: pack.index.hash, files }, items, keys, remove })
    })
    .await??;

    // Размеры нужны для честных процентов
    let sizes: Vec<(usize, Option<u64>)> = futures_util::stream::iter(plan.items.iter().enumerate().filter(|(_, it)| it.size.is_none()).map(|(i, it)| (i, it.urls[0].clone())).collect::<Vec<_>>()).map(|(i, url)| async move { (i, net::size_of(&url).await) }).buffer_unordered(16).collect().await;
    for (i, s) in sizes {
        plan.items[i].size = s;
    }
    Ok(plan)
}

fn mod_entry(key: &str, m: ModToml) -> Result<Entry> {
    let folder = key.rsplit_once('/').map_or("", |(d, _)| d);
    let urls = match (&m.download.url, m.download.mode.as_str()) {
        (Some(u), _) => vec![u.clone()],
        (None, "metadata:curseforge") => {
            let id = m.update.as_ref().and_then(|u| u.get("curseforge")).and_then(|c| c.get("file-id")).and_then(|v| v.as_integer()).with_context(|| format!("{key}: нет номера файла CurseForge"))?;
            ["https://mediafilez.forgecdn.net/", "https://edge.forgecdn.net/"].iter().map(|h| Ok(beside(&Url::parse(h)?, &format!("files/{}/{}/{}", id / 1000, id % 1000, m.filename))?.into())).collect::<Result<_>>()?
        }
        _ => bail!("{key}: непонятно, откуда качать"),
    };
    Ok(Entry {
        dest: safe(&format!("{folder}/{}", m.filename).trim_start_matches('/').to_string())?,
        urls,
        algo: m.download.hash_format,
        file_hash: m.download.hash,
        told: m.download.size,
        is_mod: true,
        optional: m.option.optional,
        default_on: m.option.default,
        server_only: m.side == "server",
        ..Default::default()
    })
}

/// Скачивает новое, потом убирает лишнее и записывает, что получилось
pub async fn apply(mut plan: Plan, progress: &Progress) -> Result<()> {
    let p = progress.clone();
    net::fetch_all(std::mem::take(&mut plan.items), 8, &move |a, b| p.bytes(a, b)).await?;
    for key in &plan.keys {
        if let Some(e) = plan.state.files.get_mut(key) {
            e.installed = true;
            e.size = plan.game.join(&e.dest).metadata().ok().map(|m| m.len());
        }
    }
    for rel in &plan.remove {
        let Ok(rel) = safe(rel) else { continue };
        let file = plan.game.join(&rel);
        if file.is_file() {
            log::info!("Убираю {rel}: в сборке его больше нет");
            std::fs::remove_file(&file).with_context(|| format!("Не удалось удалить {}", file.display()))?;
        }
    }
    crate::settings::write_whole(&plan.game.join(STATE), &serde_json::to_vec_pretty(&plan.state)?)?;
    let _ = std::fs::remove_file(plan.game.join(OLD_STATE));
    Ok(())
}

/// Моды сборки для полной проверки
pub fn mod_items(game: &Path) -> Vec<Item> {
    load_state(game)
        .files
        .values()
        .filter(|e| e.is_mod && e.installed && !e.file_hash.is_empty())
        .filter_map(|e| Some(Item::new("", Algo::parse(&e.algo)?, &e.file_hash, None, game.join(&e.dest))))
        .collect()
}

/// Моды, которые игрок положил сам
pub fn own_mods(game: &Path) -> Vec<String> {
    let ours: HashSet<String> = load_state(game).files.values().filter(|e| e.installed).map(|e| e.dest.to_lowercase()).collect();
    let Ok(list) = std::fs::read_dir(game.join("mods")) else { return Vec::new() };
    let mut names: Vec<String> = list
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.to_lowercase().ends_with(".jar") && !ours.contains(&format!("mods/{}", n.to_lowercase())))
        .collect();
    names.sort();
    names
}

/// Удаляет сборку, оставляя всё, что принадлежит игроку: миры, скриншоты, настройки управления, его моды, шейдеры.
pub fn wipe(game: &Path) -> Result<()> {
    if !game.is_dir() {
        return Ok(());
    }
    for e in load_state(game).files.values().filter(|e| e.installed) {
        if let Ok(rel) = safe(&e.dest) {
            let file = game.join(rel);
            if file.is_file() {
                std::fs::remove_file(&file).with_context(|| format!("Не удалось удалить {}", file.display()))?;
            }
        }
    }
    for dir in ["config", "defaultconfigs", "kubejs", "fancymenu_data", "versions", "libraries", "assets"] {
        let dir = game.join(dir);
        if dir.is_dir() {
            std::fs::remove_dir_all(&dir).with_context(|| format!("Не удалось удалить {}", dir.display()))?;
        }
    }
    for f in [STATE, OLD_STATE, "launcher_profiles.json"] {
        let _ = std::fs::remove_file(game.join(f));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// Раздача в памяти: путь -> содержимое. Считает, что у неё просили.
    struct Shop {
        url: String,
        files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
        asked: Arc<Mutex<Vec<String>>>,
    }

    async fn shop() -> Shop {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        let files: Arc<Mutex<HashMap<String, Vec<u8>>>> = Default::default();
        let asked: Arc<Mutex<Vec<String>>> = Default::default();
        let (f, a) = (files.clone(), asked.clone());
        tokio::spawn(async move {
            loop {
                let (mut s, _) = l.accept().await.unwrap();
                let (f, a) = (f.clone(), a.clone());
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let head = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let mut w = head.split_whitespace();
                    let (method, path) = (w.next().unwrap_or("").to_string(), w.next().unwrap_or("").to_string());
                    if method == "GET" {
                        a.lock().unwrap().push(path.clone());
                    }
                    let body = f.lock().unwrap().get(&path).cloned();
                    let (code, body) = body.map_or(("404 Not Found", vec![]), |b| ("200 OK", b));
                    let _ = s.write_all(format!("HTTP/1.1 {code}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).as_bytes()).await;
                    if method == "GET" {
                        let _ = s.write_all(&body).await;
                    }
                    let _ = s.shutdown().await;
                });
            }
        });
        Shop { url, files, asked }
    }

    impl Shop {
        /// mods: имя, содержимое, хвост toml. configs: путь, содержимое
        fn stock(&self, mods: &[(&str, &str, &str)], configs: &[(&str, &str)]) {
            let sha = |b: &[u8]| hash_bytes(Algo::Sha256, b);
            let mut f = HashMap::new();
            let mut index = "hash-format = \"sha256\"\n".to_string();
            for (name, body, extra) in mods {
                let toml = format!("name = \"{name}\"\nfilename = \"{name}.jar\"\n{extra}\n[download]\nurl = \"{}/files/{name}.jar\"\nhash-format = \"sha256\"\nhash = \"{}\"\n", self.url, sha(body.as_bytes()));
                index += &format!("[[files]]\nfile = \"mods/{name}.pw.toml\"\nhash = \"{}\"\nmetafile = true\n", sha(toml.as_bytes()));
                f.insert(format!("/mods/{name}.pw.toml"), toml.into_bytes());
                f.insert(format!("/files/{name}.jar"), body.as_bytes().to_vec());
            }
            for (path, body) in configs {
                index += &format!("[[files]]\nfile = \"{path}\"\nhash = \"{}\"\n", sha(body.as_bytes()));
                f.insert(format!("/{path}"), body.as_bytes().to_vec());
            }
            f.insert("/pack.toml".into(), format!("name = \"t\"\n[index]\nfile = \"index.toml\"\nhash-format = \"sha256\"\nhash = \"{}\"\n", sha(index.as_bytes())).into_bytes());
            f.insert("/index.toml".into(), index.into_bytes());
            *self.files.lock().unwrap() = f;
        }
        async fn sync(&self, game: &Path, chosen: &[(&str, bool)]) {
            let chosen = chosen.iter().map(|(k, v)| (format!("mods/{k}.pw.toml"), *v)).collect();
            let plan = plan(game, &format!("{}/pack.toml", self.url), &chosen, &Progress::silent()).await.unwrap();
            apply(plan, &Progress::silent()).await.unwrap();
        }
    }

    fn folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wl-pack-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("mods")).unwrap();
        d
    }
    fn mods(game: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(game.join("mods")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }

    #[tokio::test]
    async fn installs_updates_and_never_touches_own_files() {
        let (s, g) = (shop().await, folder("life"));
        std::fs::write(g.join("mods/мой мод.jar"), "свой").unwrap();
        s.stock(&[("a", "1", ""), ("b", "1", ""), ("srv", "1", "side = \"server\"")], &[("config/x.json", "{}")]);
        s.sync(&g, &[]).await;
        assert_eq!(mods(&g), ["a.jar", "b.jar", "мой мод.jar"]);

        // Игрок поправил настройку: пока она в паке та же, не затираем. Мод b убрали, a обновили
        std::fs::write(g.join("config/x.json"), "моё").unwrap();
        s.stock(&[("a", "2", "")], &[("config/x.json", "{}")]);
        s.sync(&g, &[]).await;
        assert_eq!(mods(&g), ["a.jar", "мой мод.jar"]);
        assert_eq!(std::fs::read_to_string(g.join("mods/a.jar")).unwrap(), "2");
        assert_eq!(std::fs::read_to_string(g.join("config/x.json")).unwrap(), "моё");
        assert_eq!(own_mods(&g), ["мой мод.jar"]);

        // Всё на месте: качать нечего, кроме pack.toml
        s.asked.lock().unwrap().clear();
        s.sync(&g, &[]).await;
        assert_eq!(*s.asked.lock().unwrap(), ["/pack.toml"]);

        // Файл обрезался: замечаем сразу
        std::fs::write(g.join("mods/a.jar"), "").unwrap();
        s.sync(&g, &[]).await;
        assert_eq!(std::fs::read_to_string(g.join("mods/a.jar")).unwrap(), "2");

        wipe(&g).unwrap();
        assert_eq!(mods(&g), ["мой мод.jar"]);
    }

    #[tokio::test]
    async fn optional_mods_follow_the_choice() {
        let (s, g) = (shop().await, folder("opt"));
        let opt = "[option]\noptional = true\ndefault = false";
        s.stock(&[("a", "1", ""), ("iris", "1", opt)], &[]);
        s.sync(&g, &[]).await;
        assert_eq!(mods(&g), ["a.jar"], "по умолчанию выключен, значит не ставим");
        s.sync(&g, &[("iris", true)]).await;
        assert_eq!(mods(&g), ["a.jar", "iris.jar"]);
        s.sync(&g, &[("iris", false)]).await;
        assert_eq!(mods(&g), ["a.jar"]);
    }

    #[tokio::test]
    async fn folder_from_old_launcher_is_picked_up() {
        let (s, g) = (shop().await, folder("old"));
        s.stock(&[("a", "1", "")], &[("config/x.json", "{}")]);
        let index = String::from_utf8(s.files.lock().unwrap()["/index.toml"].clone()).unwrap();
        let hash = |file: &str| index.split(&format!("file = \"{file}\"\nhash = \"")).nth(1).unwrap()[..64].to_string();
        std::fs::create_dir_all(g.join("config")).unwrap();
        std::fs::write(g.join("config/x.json"), "моё").unwrap();
        std::fs::write(g.join("mods/a.jar"), "1").unwrap();
        std::fs::write(g.join("mods/gone.jar"), "1").unwrap();
        std::fs::write(
            g.join(OLD_STATE),
            serde_json::json!({"cachedFiles": {
                "mods/a.pw.toml": {"hash": {"value": hash("mods/a.pw.toml")}, "cachedLocation": "mods\\a.jar"},
                "mods/gone.pw.toml": {"hash": {"value": "0"}, "cachedLocation": "./mods/gone.jar"},
                "config/x.json": {"hash": {"value": hash("config/x.json")}, "cachedLocation": "config/x.json"}}})
            .to_string(),
        )
        .unwrap();
        s.sync(&g, &[]).await;
        assert_eq!(mods(&g), ["a.jar"]);
        assert!(!s.asked.lock().unwrap().iter().any(|p| p.starts_with("/files/")), "целый мод не качаем второй раз");
        assert_eq!(std::fs::read_to_string(g.join("config/x.json")).unwrap(), "моё");
        assert!(!g.join(OLD_STATE).exists());
    }

    #[test]
    fn paths_cannot_escape() {
        for bad in ["../x", "a/../../x", "C:/x", "/etc/x", ""] {
            assert!(safe(bad).is_err(), "{bad}");
        }
        assert_eq!(safe("mods\\a b.jar").unwrap(), "mods/a b.jar");
    }

    #[test]
    fn curseforge_address() {
        let m: ModToml = toml::from_str("filename = \"sable 1+2.jar\"\nside = \"both\"\n[download]\nhash-format = \"sha1\"\nhash = \"0\"\nmode = \"metadata:curseforge\"\n[update.curseforge]\nfile-id = 8263584\nproject-id = 1").unwrap();
        assert_eq!(mod_entry("mods/sable.pw.toml", m).unwrap().urls[0], "https://mediafilez.forgecdn.net/files/8263/584/sable%201+2.jar");
    }
}
