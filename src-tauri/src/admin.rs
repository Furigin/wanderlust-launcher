// Раздел «Сборка» для тех, кто собирает моды: вход по личному ключу, загрузка модов, все действия с черновиком.
// Права проверяет сервер раздачи (mods-server/worker.js). Тут ключ только хранится и прикладывается к запросам:
//   - в окно (app.js), журнал и отчёт он не попадает;
//   - на диске лежит зашифрованным средствами Windows (DPAPI): скопируют файл на другой компьютер, прочитать не смогут;
//   - уходит только на тот адрес, для которого введён, и только по https.
use crate::jar;
use crate::net;
use crate::trouble::Trouble;
use anyhow::{Context, Result};
use futures_util::{StreamExt, TryStreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const PIECE: usize = 1 << 20; // как в worker.js
const BIGGEST: u64 = 200 << 20;

#[derive(Clone)]
struct Pass {
    base: String,
    key: String,
}
static PASS: Mutex<Option<Pass>> = Mutex::new(None);

/// Для загрузки: 1 МБ на медленной сети может уходить долго, поэтому терпим дольше, чем обычно
static SLOW: LazyLock<reqwest::Client> = LazyLock::new(|| reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(180)).build().expect("HTTP-клиент"));

fn file(root: &Path) -> PathBuf {
    root.join("admin.key")
}

pub fn is_key(text: &str) -> bool {
    text.trim().strip_prefix("wl_").is_some_and(|k| k.len() == 43 && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

/// Адрес, которому можно доверить ключ
fn trusted(base: &str) -> bool {
    base.starts_with("https://") || base.starts_with("http://127.0.0.1:")
}

/// При старте программы
pub fn restore(root: &Path) {
    let pass = std::fs::read(file(root)).ok().and_then(|b| unseal(&b)).and_then(|t| {
        let (base, key) = t.split_once('\n')?;
        (trusted(base) && is_key(key)).then(|| Pass { base: base.into(), key: key.into() })
    });
    *PASS.lock().unwrap() = pass;
}

pub fn base() -> Option<String> {
    PASS.lock().unwrap().as_ref().map(|p| p.base.clone())
}

/// Сам ключ, только чтобы вырезать его из отчёта
pub fn secret() -> String {
    PASS.lock().unwrap().as_ref().map(|p| p.key.clone()).unwrap_or_default()
}

/// Ключ для этой ссылки: только черновик и только на своём адресе
pub fn key_for(url: &str) -> Option<String> {
    let p = PASS.lock().unwrap().clone()?;
    url.strip_prefix(&p.base)?.starts_with("/draft/").then_some(p.key)
}

pub async fn login(root: &Path, base: &str, key: &str) -> Result<Value> {
    let base = base.trim_end_matches('/');
    if !trusted(base) {
        return Err(Trouble::new("admin", "Адрес раздачи не защищён", "Ключ отправляется только по https.", &[]).into());
    }
    let pass = Pass { base: base.into(), key: key.trim().into() };
    let me = send(&pass, reqwest::Method::GET, "/admin/me", None).await?;
    crate::settings::write_whole(&file(root), &seal(&format!("{}\n{}", pass.base, pass.key)).context("Windows не зашифровала ключ")?)?;
    *PASS.lock().unwrap() = Some(pass);
    log::info!("Вход в сборку: {}", me["name"].as_str().unwrap_or("?"));
    Ok(me)
}

pub fn logout(root: &Path) {
    *PASS.lock().unwrap() = None;
    let _ = std::fs::remove_file(file(root));
}

/// Любое действие с черновиком. path начинается с /admin/
pub async fn api(method: &str, path: &str, body: Option<Value>) -> Result<Value> {
    let pass = PASS.lock().unwrap().clone().ok_or_else(|| Trouble::new("key", "Нужен ключ", "Введи свой ключ в разделе «Как попасть».", &[]))?;
    if !path.starts_with("/admin/") || path.contains("..") {
        return Err(Trouble::new("admin", "Нет такого действия", "", &[]).into());
    }
    send(&pass, method.parse()?, path, body.map(|b| b.to_string().into_bytes())).await
}

async fn send(pass: &Pass, method: reqwest::Method, path: &str, body: Option<Vec<u8>>) -> Result<Value> {
    let mut n = 0;
    let response = loop {
        n += 1;
        let mut r = SLOW.request(method.clone(), format!("{}{path}", pass.base)).bearer_auth(&pass.key);
        if let Some(b) = &body {
            r = r.body(b.clone());
        }
        // Повторяем только то, что можно безопасно повторить: чтение и куски файлов
        let again = matches!(method, reqwest::Method::GET | reqwest::Method::PUT) && n < 5;
        match r.send().await {
            Ok(r) if r.status().is_server_error() && r.status().as_u16() != 507 && again => {}
            Ok(r) => break r,
            Err(e) if !again => return Err(e.into()),
            Err(_) => {}
        }
        tokio::time::sleep(Duration::from_millis(500 << n)).await;
    };
    let status = response.status();
    let text = response.text().await?;
    if status.is_success() {
        return serde_json::from_str(&text).context("Раздача ответила непонятно");
    }
    let j: Value = serde_json::from_str(&text).unwrap_or_default();
    let say = j["error"].as_str().map_or_else(|| format!("Раздача вернула ошибку {}", status.as_u16()), String::from);
    Err(match status.as_u16() {
        401 => Trouble::new("key", "Ключ не подходит", "Его отозвали или он введён с ошибкой.", &[]),
        409 => Trouble::new("conflict", "Сборка изменилась", say, &[]),
        422 => Trouble::new("problems", "Сборка не запустится", say, &[]),
        _ => Trouble::new("admin", "Не получилось", say, &[]),
    }
    .into())
}

/// Новый ключ для человека: (ключ, его хеш). На сервер уходит только хеш
pub fn new_key() -> Result<(String, String)> {
    let mut raw = [0u8; 32];
    random(&mut raw).context("Windows не дала случайных чисел")?;
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut key = String::from("wl_");
    for c in raw.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..=c.len() {
            key.push(ABC[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    let hash = net::hash_bytes(net::Algo::Sha256, key.as_bytes());
    Ok((key, hash))
}

// ---------- Загрузка ----------

/// Что вышло с одним файлом
#[derive(Serialize, Clone, Default)]
pub struct Sent {
    pub file: String,
    pub name: String,
    pub done: u64,
    pub total: u64,
    /// "" ещё идёт, "ok", "same" уже был в черновике, "error"
    pub result: &'static str,
    pub text: String,
}

/// Что загружать: сам файл и, если это настройки, путь в папке игры (config/...)
pub type Pick = (PathBuf, Option<String>);

/// Собирает jar и папку config из выбранного. Серверные папки пропускаем: игрокам их файлы не нужны
pub fn collect(paths: &[PathBuf]) -> Vec<Pick> {
    let mut out = Vec::new();
    for p in paths {
        if p.is_dir() {
            let name = p.file_name().unwrap_or_default().to_string_lossy().to_uppercase().replace(['_', ' '], "-");
            if name.contains("ТОЛЬКО-НА-СЕРВЕР") {
                continue;
            }
            if name == "CONFIG" {
                crate::files::walk(p, &mut |f, _| {
                    if let Ok(rel) = f.strip_prefix(p) {
                        out.push((f.to_path_buf(), Some(format!("config/{}", rel.to_string_lossy().replace('\\', "/")))));
                    }
                });
                continue;
            }
            let mut inside: Vec<PathBuf> = std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()).collect();
            inside.sort();
            out.extend(collect(&inside));
        } else if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jar")) {
            out.push((p.clone(), None));
        }
    }
    out
}

/// Загружает файлы в черновик по одному. mods: моды черновика, какими их видит человек (чтобы не затереть чужую правку)
pub async fn upload(files: Vec<Pick>, mods: &[Value], tell: &(dyn Fn(&Sent) + Send + Sync)) -> usize {
    let mut good = 0;
    for (path, config) in files {
        let mut s = Sent { file: config.clone().unwrap_or_else(|| path.file_name().unwrap_or_default().to_string_lossy().into_owned()), ..Default::default() };
        tell(&s);
        match upload_one(&path, config.is_some(), mods, &mut s, tell).await {
            Ok(result) => {
                s.result = result;
                good += usize::from(result == "ok");
            }
            Err(e) => {
                log::warn!("{} не загрузился: {e:#}", s.file);
                let t = Trouble::from(e);
                (s.result, s.text) = ("error", if t.text.is_empty() { t.title } else { t.text });
            }
        }
        tell(&s);
    }
    good
}

async fn upload_one(path: &Path, config: bool, mods: &[Value], s: &mut Sent, tell: &(dyn Fn(&Sent) + Send + Sync)) -> Result<&'static str> {
    if path.metadata()?.len() > BIGGEST {
        return Err(Trouble::new("jar", "Слишком большой", "Файл больше 200 МБ.", &[]).into());
    }
    let (p, name) = (path.to_path_buf(), s.file.clone());
    let (m, data) = tokio::task::spawn_blocking(move || {
        let data = std::fs::read(&p)?;
        let m = if config { json!({ "kind": "config", "id": name.to_lowercase().replace('/', "."), "name": name, "version": "", "file": name, "sha": net::hash_bytes(net::Algo::Sha256, &data) }) } else { serde_json::to_value(jar::inspect(&name, &data)?)? };
        Ok::<_, anyhow::Error>((m, bytes::Bytes::from(data)))
    })
    .await??;
    let word = |k: &str| m[k].as_str().unwrap_or_default();
    (s.name, s.total) = (format!("{} {}", word("name"), word("version")).trim().to_string(), data.len() as u64);
    tell(s);
    let was = mods.iter().find(|x| x["id"] == m["id"]);
    if was.is_some_and(|w| w["sha"] == m["sha"]) {
        return Ok("same");
    }

    let at = format!("/admin/files/{}", word("sha"));
    let have = api("GET", &at, None).await?;
    if have["done"] != true {
        let got: Vec<u64> = have["have"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
        let pieces = data.len().div_ceil(PIECE) as u64;
        s.done = got.len() as u64 * PIECE as u64;
        let pass = PASS.lock().unwrap().clone().context("Ключ забыт посреди загрузки")?;
        let left: Vec<u64> = (0..pieces).filter(|i| !got.contains(i)).collect();
        let mut stream = futures_util::stream::iter(left.into_iter().map(|i| {
            let (pass, at, data) = (pass.clone(), at.clone(), data.clone());
            async move {
                let from = i as usize * PIECE;
                let piece = data.slice(from..(from + PIECE).min(data.len()));
                send(&pass, reqwest::Method::PUT, &format!("{at}/{i}?size={}", data.len()), Some(piece.to_vec())).await.map(|_| piece.len() as u64)
            }
        }))
        .buffer_unordered(3);
        while let Some(n) = stream.try_next().await? {
            s.done = (s.done + n).min(s.total);
            tell(s);
        }
        drop(stream);
        send(&pass, reqwest::Method::PUT, &format!("{at}/done"), Some(Vec::new())).await?;
    }
    s.done = s.total;
    let seen = was.map_or("", |w| w["stamp"].as_str().unwrap_or(""));
    api("POST", "/admin/mods", Some(json!({ "mod": m, "seen": seen }))).await?;
    Ok("ok")
}

/// Список модов игрового сервера: только id, версии и суммы, сами файлы не уходят
pub fn server_list(paths: &[PathBuf]) -> Vec<Value> {
    fn all(p: &Path, out: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path()) {
            if e.is_dir() { all(&e, out) } else if e.extension().is_some_and(|x| x == "jar") { out.push(e) }
        }
    }
    let mut files = Vec::new();
    for p in paths {
        all(p, &mut files);
    }
    files.iter().filter_map(|f| jar::inspect(&f.file_name()?.to_string_lossy(), &std::fs::read(f).ok()?).ok()).map(|m| json!({ "id": m.id, "version": m.version, "sha": m.sha })).collect()
}

// ---------- Windows ----------

#[cfg(windows)]
fn crypt(data: &[u8], lock: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr().cast_mut() };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let (n, flags) = (std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN);
    // SAFETY: input смотрит на живой срез, out заполняет Windows, память под него мы копируем и освобождаем
    unsafe {
        let ok = if lock { CryptProtectData(&input, n, n.cast(), n.cast(), n.cast(), flags, &mut out) } else { CryptUnprotectData(&input, std::ptr::null_mut(), n.cast(), n.cast(), n.cast(), flags, &mut out) };
        if ok == 0 || out.pbData.is_null() {
            return None;
        }
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Some(v)
    }
}
fn seal(text: &str) -> Option<Vec<u8>> {
    crypt(text.as_bytes(), true)
}
fn unseal(data: &[u8]) -> Option<String> {
    String::from_utf8(crypt(data, false)?).ok()
}

#[cfg(windows)]
fn random(out: &mut [u8]) -> Option<()> {
    use windows_sys::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
    // SAFETY: длина буфера передана верная
    (unsafe { BCryptGenRandom(std::ptr::null_mut(), out.as_mut_ptr(), out.len() as u32, BCRYPT_USE_SYSTEM_PREFERRED_RNG) } == 0).then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_long_random_and_recognised() {
        let (a, hash) = new_key().unwrap();
        let (b, _) = new_key().unwrap();
        assert!(is_key(&a) && is_key(&format!(" {b}\n")) && a != b);
        assert_eq!(hash.len(), 64);
        assert!(!is_key("wl_короткий") && !is_key("обычный код"));
    }

    #[test]
    fn key_on_disk_is_sealed_and_goes_only_home() {
        let dir = std::env::temp_dir().join(format!("wl-admin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (key, _) = new_key().unwrap();
        let sealed = seal(&format!("https://mods.example\n{key}")).unwrap();
        assert!(!sealed.windows(12).any(|w| w == &key.as_bytes()[..12]), "ключа не должно быть видно в файле");
        std::fs::write(file(&dir), sealed).unwrap();
        restore(&dir);
        assert_eq!(key_for("https://mods.example/draft/pack.toml"), Some(key));
        for other in ["https://mods.example/pack/pack.toml", "https://mods.example.evil.com/draft/x", "http://mods.example/draft/x", "https://evil.com/draft/x"] {
            assert_eq!(key_for(other), None, "{other}");
        }
        logout(&dir);
        assert!(base().is_none() && !file(&dir).exists());
        assert!(!trusted("http://mods.example"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn server_only_folders_are_skipped() {
        let dir = std::env::temp_dir().join(format!("wl-collect-{}", std::process::id()));
        for f in ["mods/a.jar", "config/sub/x.toml", "ТОЛЬКО-НА-СЕРВЕР/b.jar", "только на сервер (сценарии)/c.jar", "mods/readme.txt"] {
            let p = dir.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        assert_eq!(collect(&[dir.clone()]), [(dir.join("config/sub/x.toml"), Some("config/sub/x.toml".into())), (dir.join("mods/a.jar"), None)]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
