// Файлы самой игры: Minecraft, библиотеки, NeoForge, звуки и языки.
//
// NeoForge ставит его же официальный установщик. Но качает он молча, без докачки и повторов, поэтому всё, что ему понадобится,
// мы скачиваем сами заранее (список лежит внутри установщика), а он находит готовые файлы и только собирает из них игру.
use crate::net::{self, hash_bytes, Algo, Item};
use crate::paths::PackPaths;
use crate::progress::Progress;
use crate::version::{read_version_json, rules_allow, MergedVersion, RawLibrary, RawVersion};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const MAVEN: &str = "https://maven.neoforged.net/releases/";
const MOJANG: &str = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const SOUNDS: &str = "https://resources.download.minecraft.net/";
/// Сколько файлов качать одновременно
pub const PARALLEL: usize = 12;

/// Запасные адреса: начало ссылки -> на что заменить. Приходят из манифеста (mirrors).
pub type Mirrors = BTreeMap<String, String>;

fn with_mirrors(mut item: Item, mirrors: &Mirrors) -> Item {
    for (from, to) in mirrors {
        if let Some(rest) = item.urls[0].strip_prefix(from.as_str()) {
            item.urls.push(format!("{to}{rest}"));
        }
    }
    item
}

// ---------- NeoForge ----------

fn neo_id(version: &str) -> String {
    format!("neoforge-{version}")
}

/// Что собрал установщик (их нет ни в одном списке загрузок): путь -> размер. Появляется последним, поэтому
/// это и знак, что установка дошла до конца.
#[derive(Serialize, Deserialize, Default)]
struct Built(BTreeMap<String, u64>);

fn built_file(game: &Path, version: &str) -> PathBuf {
    game.join("versions").join(neo_id(version)).join("wanderlust-built.json")
}

pub fn neoforge_ready(game: &Path, version: &str) -> bool {
    let json = game.join("versions").join(neo_id(version)).join(format!("{}.json", neo_id(version)));
    if !json.is_file() {
        return false;
    }
    match std::fs::read(built_file(game, version)).ok().and_then(|b| serde_json::from_slice::<Built>(&b).ok()) {
        Some(b) => b.0.iter().all(|(p, size)| game.join("libraries").join(p).metadata().is_ok_and(|m| m.len() == *size)),
        // Поставлено старым лаунчером: он писал packwiz.json только после того, как NeoForge встал целиком
        None => game.join("packwiz.json").is_file(),
    }
}

#[derive(Deserialize)]
struct Profile {
    #[serde(default)]
    libraries: Vec<RawLibrary>,
}

pub async fn install_neoforge(paths: &PackPaths, java: &Path, mc: &str, version: &str, mirrors: &Mirrors, progress: &Progress, after: f64) -> Result<()> {
    let game = &paths.game_dir;
    std::fs::create_dir_all(game)?;
    let profiles = game.join("launcher_profiles.json");
    if !profiles.is_file() {
        // Без этого файла установщик говорит «no minecraft launcher profile» и ничего не делает
        std::fs::write(&profiles, r#"{"profiles":{},"settings":{},"version":3}"#)?;
    }

    // Сам установщик
    let url = format!("{MAVEN}net/neoforged/neoforge/{version}/neoforge-{version}-installer.jar");
    let jar = paths.app.tools_dir.join(format!("neoforge-{version}-installer.jar"));
    let mut item = with_mirrors(Item::new(&url, Algo::Sha1, "", None, jar.clone()), mirrors);
    let mut sum = Err(anyhow::anyhow!("нет адресов"));
    for u in &item.urls {
        sum = net::text(&format!("{u}.sha1")).await;
        if sum.is_ok() {
            break;
        }
    }
    let sum = sum.context("Не ответил сервер NeoForge")?.trim().to_string();
    if sum.len() != 40 {
        bail!("Сервер NeoForge вернул не контрольную сумму: {sum:.60}");
    }
    item.hash = Some((Algo::Sha1, sum));
    if !item.is_ok() {
        net::fetch_all(vec![item], 1, &|_, _| {}).await?;
    }

    // Сама игра и все библиотеки одним списком
    let vanilla = vanilla_version(game, mc, mirrors).await?;
    let (profile, forge) = {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&jar)?)?;
        let profile: Profile = serde_json::from_reader(zip.by_name("install_profile.json")?)?;
        let forge: RawVersion = serde_json::from_reader(zip.by_name("version.json")?)?;
        (profile, forge)
    };
    let client = vanilla.downloads.as_ref().context("В версии Minecraft нет ссылки на игру")?.client.clone();
    let mut list: HashMap<PathBuf, Item> = HashMap::new();
    let jar_path = game.join("versions").join(mc).join(format!("{mc}.jar"));
    list.insert(jar_path.clone(), Item::new(client.url, Algo::Sha1, client.sha1, Some(client.size), jar_path));
    for lib in vanilla.libraries.iter().chain(&forge.libraries).chain(&profile.libraries).filter(|l| rules_allow(&l.rules)) {
        if let Some(i) = library(game, lib) {
            list.insert(i.dest.clone(), i);
        }
    }
    let declared: Vec<PathBuf> = list.keys().cloned().collect();
    let missing: Vec<Item> = list.into_values().filter(|i| !i.looks_ok()).map(|i| with_mirrors(i, mirrors)).collect();
    let p = progress.clone();
    net::fetch_all(missing, PARALLEL, &move |a, b| p.bytes(a, b)).await?;

    // Сборка. Установщик не говорит, сколько осталось, поэтому полоса ползёт по времени
    progress.stage("neoforge", "Собираю игру с NeoForge", after);
    run_installer(java, &jar, game, progress).await?;

    // Запоминаем, что он сделал
    let libs = game.join("libraries");
    let mut built = Built::default();
    walk(&libs, &mut |f, size| {
        if !declared.contains(&f.to_path_buf()) {
            if let Ok(rel) = f.strip_prefix(&libs) {
                built.0.insert(rel.to_string_lossy().replace('\\', "/"), size);
            }
        }
    });
    if !game.join("versions").join(neo_id(version)).join(format!("{}.json", neo_id(version))).is_file() {
        bail!("Установщик NeoForge отработал, но версия не появилась");
    }
    crate::settings::write_whole(&built_file(game, version), &serde_json::to_vec_pretty(&built)?)
}

/// Сколько весит Minecraft до установки: (игра и библиотеки, звуки и языки), в байтах
pub async fn weigh(game: &Path, mc: &str, mirrors: &Mirrors) -> Result<(u64, u64)> {
    let v = vanilla_version(game, mc, mirrors).await?;
    let libs: u64 = v.libraries.iter().filter(|l| rules_allow(&l.rules)).filter_map(|l| library(game, l)?.size).sum();
    Ok((libs + v.downloads.map_or(0, |d| d.client.size), v.asset_index.map_or(0, |a| a.total_size)))
}

async fn vanilla_version(game: &Path, mc: &str, mirrors: &Mirrors) -> Result<RawVersion> {
    #[derive(Deserialize)]
    struct List {
        versions: Vec<Entry>,
    }
    #[derive(Deserialize)]
    struct Entry {
        id: String,
        url: String,
        sha1: String,
    }
    if let Ok(v) = read_version_json(game, mc) {
        if v.downloads.is_some() {
            return Ok(v);
        }
    }
    let list: List = serde_json::from_str(&net::text(MOJANG).await?).context("Список версий Minecraft не читается")?;
    let e = list.versions.into_iter().find(|v| v.id == mc).with_context(|| format!("У Mojang нет версии {mc}"))?;
    let dest = game.join("versions").join(mc).join(format!("{mc}.json"));
    net::fetch_all(vec![with_mirrors(Item::new(e.url, Algo::Sha1, e.sha1, None, dest), mirrors)], 1, &|_, _| {}).await?;
    read_version_json(game, mc)
}

async fn run_installer(java: &Path, jar: &Path, game: &Path, progress: &Progress) -> Result<()> {
    let log = jar.with_extension("log.txt");
    let out = std::fs::File::create(&log)?;
    let mut child = crate::quiet(java)
        .arg("-jar")
        .arg(jar)
        .arg("--install-client")
        .arg(game)
        .current_dir(jar.parent().unwrap_or(game)) // свой журнал установщик пишет в текущую папку
        .stdout(out.try_clone()?)
        .stderr(out)
        .kill_on_drop(true)
        .spawn()
        .context("Не запустилась Java")?;
    let start = Instant::now();
    loop {
        tokio::select! {
            r = child.wait() => {
                if r?.success() { return Ok(()); }
                let text = std::fs::read(&log).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
                bail!("Установщик NeoForge не справился:\n{}", crate::trouble::tail(&text, 25));
            }
            _ = tokio::time::sleep(Duration::from_millis(300)) => {
                let t = start.elapsed().as_secs_f64();
                progress.creep(1.0 - (-t / 25.0).exp());
            }
        }
    }
}

// ---------- Библиотеки, звуки и языки ----------

fn library(game: &Path, lib: &RawLibrary) -> Option<Item> {
    let a = lib.downloads.as_ref()?.artifact.as_ref()?;
    // Пустая ссылка у того, что собирает сам установщик
    (!a.url.is_empty()).then(|| Item::new(&a.url, Algo::Sha1, &a.sha1, Some(a.size), game.join("libraries").join(&a.path)))
}

/// Всё, что должно лежать на диске для запуска, кроме собранного установщиком
pub fn game_items(game: &Path, v: &MergedVersion) -> Vec<Item> {
    let jar = game.join("versions").join(&v.vanilla_id).join(format!("{}.jar", v.vanilla_id));
    let mut list: Vec<Item> = v.libraries.iter().filter(|l| rules_allow(&l.rules)).filter_map(|l| library(game, l)).collect();
    list.push(Item::new(&v.client.url, Algo::Sha1, &v.client.sha1, Some(v.client.size), jar));
    list
}

/// Список звуков, языков и музыки. Скачивает сам список, если его нет.
pub async fn asset_items(game: &Path, v: &MergedVersion, mirrors: &Mirrors) -> Result<Vec<Item>> {
    #[derive(Deserialize)]
    struct Index {
        objects: HashMap<String, Object>,
    }
    #[derive(Deserialize)]
    struct Object {
        hash: String,
        size: u64,
    }
    let file = game.join("assets").join("indexes").join(format!("{}.json", v.asset_index.id));
    let item = Item::new(&v.asset_index.url, Algo::Sha1, &v.asset_index.sha1, None, file.clone());
    if !item.is_ok() {
        net::fetch_all(vec![with_mirrors(item, mirrors)], 1, &|_, _| {}).await?;
    }
    let index: Index = serde_json::from_slice(&std::fs::read(&file)?).context("Список звуков не читается")?;
    let objects = game.join("assets").join("objects");
    // Один и тот же файл встречается в списке под разными именами
    let unique: HashMap<String, u64> = index.objects.into_values().map(|o| (o.hash, o.size)).collect();
    Ok(unique
        .into_iter()
        .filter(|(h, _)| h.len() == 40)
        .map(|(h, size)| with_mirrors(Item::new(format!("{SOUNDS}{}/{h}", &h[..2]), Algo::Sha1, &h, Some(size), objects.join(&h[..2]).join(&h)), mirrors))
        .collect())
}

pub fn missing(items: Vec<Item>) -> Vec<Item> {
    items.into_iter().filter(|i| !i.looks_ok()).collect()
}

/// Полная проверка файлов игры. Битые удаляет, при запуске они скачаются заново. Возвращает, сколько нашёл.
pub fn verify(paths: &PackPaths, neoforge: &str, progress: &Progress) -> Result<usize> {
    let game = &paths.game_dir;
    let Ok(v) = crate::version::load_merged_version(game, &neo_id(neoforge)) else {
        return Ok(0); // игра ещё не ставилась
    };
    let mut items = game_items(game, &v);
    let index = game.join("assets").join("indexes").join(format!("{}.json", v.asset_index.id));
    if let Ok(b) = std::fs::read(&index) {
        if hash_bytes(Algo::Sha1, &b) != v.asset_index.sha1 {
            std::fs::remove_file(&index)?;
        }
    }
    // Имя файла звука это и есть его хеш
    walk(&game.join("assets").join("objects"), &mut |f, _| {
        let name = f.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if name.len() == 40 {
            items.push(Item::new("", Algo::Sha1, name, None, f.to_path_buf()));
        }
    });
    let bad = remove_bad(&items, progress)?;

    // То, что собрал установщик: это jar, а в нём у каждого файла своя сумма
    let mut broken = false;
    if let Some(b) = std::fs::read(built_file(game, neoforge)).ok().and_then(|b| serde_json::from_slice::<Built>(&b).ok()) {
        broken = b.0.keys().filter(|p| p.ends_with(".jar")).any(|p| !zip_is_whole(&game.join("libraries").join(p)));
    }
    if broken {
        std::fs::remove_dir_all(game.join("versions").join(neo_id(neoforge)))?; // соберётся заново
    }
    Ok(bad + usize::from(broken))
}

/// Проверяет хеши в несколько потоков, битые удаляет
pub fn remove_bad(items: &[Item], progress: &Progress) -> Result<usize> {
    use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
    let (next, done, bad) = (AtomicUsize::new(0), AtomicUsize::new(0), AtomicUsize::new(0));
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                while let Some(i) = items.get(next.fetch_add(1, Relaxed)) {
                    if crate::cancel::requested() {
                        return;
                    }
                    if i.dest.is_file() && !i.is_ok() {
                        log::warn!("Битый файл: {}", i.dest.display());
                        bad.fetch_add(1, Relaxed);
                        let _ = std::fs::remove_file(&i.dest);
                    }
                    progress.count(done.fetch_add(1, Relaxed) as u64 + 1, items.len() as u64);
                }
            });
        }
    });
    Ok(bad.into_inner())
}

pub fn zip_is_whole(path: &Path) -> bool {
    let Ok(f) = std::fs::File::open(path) else { return false };
    let Ok(mut z) = zip::ZipArchive::new(std::io::BufReader::new(f)) else { return false };
    (0..z.len()).all(|i| z.by_index(i).is_ok_and(|mut e| std::io::copy(&mut e, &mut std::io::sink()).is_ok()))
}

pub fn walk(dir: &Path, on: &mut dyn FnMut(&Path, u64)) {
    let Ok(list) = std::fs::read_dir(dir) else { return };
    for e in list.flatten() {
        match e.file_type() {
            Ok(t) if t.is_dir() => walk(&e.path(), on),
            Ok(t) if t.is_file() => on(&e.path(), e.metadata().map_or(0, |m| m.len())),
            _ => {} // ссылки на другие папки не обходим, можно ходить по кругу
        }
    }
}

/// Пути для запуска: библиотеки по порядку, в конце сама игра. Исправленную игру NeoForge находит сам.
pub fn classpath(game: &Path, v: &MergedVersion) -> Vec<PathBuf> {
    let mut list: Vec<PathBuf> = v
        .libraries
        .iter()
        .filter(|l| rules_allow(&l.rules))
        .filter_map(|l| Some(game.join("libraries").join(&l.downloads.as_ref()?.artifact.as_ref()?.path)))
        .collect();
    list.push(game.join("versions").join(&v.vanilla_id).join(format!("{}.jar", v.vanilla_id)));
    list
}
