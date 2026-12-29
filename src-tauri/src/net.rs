// Всё скачивание. Правила:
//   - файл сначала качается в .part рядом, хеш сверяется, и только потом файл встаёт на место;
//   - оборвалось: .part остаётся, следующая попытка (и следующий запуск) продолжает с того же байта;
//   - пока докачка движется, попытки не заканчиваются. Сдаёмся после нескольких неудач подряд.
use anyhow::{Context, Result};
use futures_util::{future::BoxFuture, StreamExt, TryStreamExt};
use sha2::Digest;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::LazyLock;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const TRIES: u32 = 5;

/// Один клиент на всю программу: соединения переиспользуются
pub static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("WanderlustLauncher/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(20)) // тишина дольше 20 секунд значит, что соединение умерло
        .build()
        .expect("HTTP-клиент")
});

/// Запрос. К черновику сборки прикладывает ключ админа (admin.rs)
fn request(method: reqwest::Method, url: &str) -> reqwest::RequestBuilder {
    let r = CLIENT.request(method, url);
    match crate::admin::key_for(url) {
        Some(key) => r.bearer_auth(key),
        None => r,
    }
}
fn get(url: &str) -> reqwest::RequestBuilder {
    request(reqwest::Method::GET, url)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Algo {
    Sha1,
    Sha256,
    Sha512,
    Md5,
}

impl Algo {
    pub fn parse(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "sha1" => Some(Self::Sha1),
            "sha256" => Some(Self::Sha256),
            "sha512" => Some(Self::Sha512),
            "md5" => Some(Self::Md5),
            _ => None,
        }
    }
}

pub enum Hasher {
    Sha1(sha1::Sha1),
    Sha256(sha2::Sha256),
    Sha512(sha2::Sha512),
    Md5(md5::Context),
}

impl Hasher {
    pub fn new(algo: Algo) -> Self {
        match algo {
            Algo::Sha1 => Self::Sha1(Default::default()),
            Algo::Sha256 => Self::Sha256(Default::default()),
            Algo::Sha512 => Self::Sha512(Default::default()),
            Algo::Md5 => Self::Md5(md5::Context::new()),
        }
    }
    pub fn update(&mut self, data: &[u8]) {
        match self {
            Self::Sha1(h) => h.update(data),
            Self::Sha256(h) => h.update(data),
            Self::Sha512(h) => h.update(data),
            Self::Md5(h) => h.consume(data),
        }
    }
    pub fn finish(self) -> String {
        match self {
            Self::Sha1(h) => hex::encode(h.finalize()),
            Self::Sha256(h) => hex::encode(h.finalize()),
            Self::Sha512(h) => hex::encode(h.finalize()),
            Self::Md5(h) => hex::encode(h.compute().0),
        }
    }
}

pub fn hash_bytes(algo: Algo, data: &[u8]) -> String {
    let mut h = Hasher::new(algo);
    h.update(data);
    h.finish()
}

pub fn hash_file(algo: Algo, path: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let (mut f, mut h, mut buf) = (std::fs::File::open(path)?, Hasher::new(algo), vec![0u8; 1 << 17]);
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            return Ok(h.finish());
        }
        h.update(&buf[..n]);
    }
}

/// Файл, который должен лежать на диске
#[derive(Debug, Clone)]
pub struct Item {
    /// Адреса по очереди: если первый не отвечает, пробуем следующий
    pub urls: Vec<String>,
    pub hash: Option<(Algo, String)>,
    pub size: Option<u64>,
    pub dest: PathBuf,
    /// Как назвать в ошибке
    pub name: String,
}

impl Item {
    pub fn new(url: impl Into<String>, algo: Algo, hash: impl Into<String>, size: Option<u64>, dest: PathBuf) -> Self {
        let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Self { urls: vec![url.into()], hash: Some((algo, hash.into())), size, dest, name }
    }

    /// Быстрая проверка при каждом запуске: файл есть и нужного размера. Хеш сверяется при скачивании и в «Проверить файлы».
    pub fn looks_ok(&self) -> bool {
        self.dest.metadata().is_ok_and(|m| m.is_file() && self.size.map_or(m.len() > 0, |s| s == m.len()))
    }

    /// Полная проверка
    pub fn is_ok(&self) -> bool {
        self.looks_ok() && self.hash.as_ref().is_none_or(|(a, h)| hash_file(*a, &self.dest).is_ok_and(|x| x.eq_ignore_ascii_case(h)))
    }
}

fn part_of(dest: &Path) -> PathBuf {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    dest.with_file_name(name)
}

/// Скачивает список файлов в несколько потоков. on(скачано, всего) в байтах; размер неизвестных файлов добавляется по ходу.
pub fn fetch_all(items: Vec<Item>, parallel: usize, on: &(dyn Fn(u64, u64) + Send + Sync)) -> BoxFuture<'_, Result<()>> {
    Box::pin(fetch_list(items, parallel, on))
}

async fn fetch_list(items: Vec<Item>, parallel: usize, on: &(dyn Fn(u64, u64) + Send + Sync)) -> Result<()> {
    let total = AtomicU64::new(items.iter().filter_map(|i| i.size).sum());
    let done = AtomicU64::new(0);
    on(0, total.load(Ordering::Relaxed));
    let (total, done) = (&total, &done);
    futures_util::stream::iter(items)
        .map(|item| async move {
            let report = |was: u64, now: u64, size: Option<u64>| {
                if let (None, Some(s)) = (item.size, size) {
                    total.fetch_add(s, Ordering::Relaxed);
                }
                // Файл могли начать заново, тогда was больше now
                let d = if now >= was { done.fetch_add(now - was, Ordering::Relaxed) + now - was } else { done.fetch_sub(was - now, Ordering::Relaxed) - (was - now) };
                on(d, total.load(Ordering::Relaxed));
            };
            fetch(&item, &report).await
        })
        .buffer_unordered(parallel)
        .try_collect::<Vec<()>>()
        .await?;
    Ok(())
}

/// report(было, стало, размер): размер приходит один раз, когда о нём сказал сервер
async fn fetch(item: &Item, report: &(dyn Fn(u64, u64, Option<u64>) + Send + Sync)) -> Result<()> {
    if let Some(dir) = item.dest.parent() {
        tokio::fs::create_dir_all(dir).await.with_context(|| format!("Не удалось создать папку {}", dir.display()))?;
    }
    let part = part_of(&item.dest);
    let (mut fails, mut round) = (0u32, 0usize);
    let mut shown = 0u64; // сколько байт этого файла уже показано на полосе
    let mut said_size = false;
    loop {
        let url = &item.urls[round % item.urls.len()];
        let start = part.metadata().map_or(0, |m| m.len());
        let result = attempt(item, url, &part, start, &mut |now, size| {
            report(shown, now, size.filter(|_| !std::mem::replace(&mut said_size, true)));
            shown = now;
        })
        .await;
        let err = match result {
            Ok(()) => {
                return put(&part, &item.dest).await.with_context(|| format!("Не удалось сохранить {}", item.dest.display()));
            }
            Err(e) => e,
        };
        // Диск, права: повторять нет смысла. Файла нет на сервере: пробуем остальные адреса и сдаёмся
        let status = err.chain().find_map(|c| c.downcast_ref::<reqwest::Error>()).and_then(|e| e.status());
        let gone = status.is_some_and(|s| s.is_client_error() && s.as_u16() != 429 && s.as_u16() != 408);
        let local = err.chain().any(|c| c.is::<std::io::Error>()) && !err.chain().any(|c| c.is::<reqwest::Error>());
        let moved = part.metadata().map_or(0, |m| m.len()) > start + (1 << 18);
        fails = if moved { 1 } else { fails + 1 };
        round += 1;
        log::warn!("{}: попытка не удалась ({fails}): {err:#}", item.name);
        if local || (gone && round >= item.urls.len()) || fails >= TRIES {
            return Err(err.context(format!("Не скачался файл {}", item.name)));
        }
        tokio::time::sleep(Duration::from_millis(700 << fails.min(4))).await;
    }
}

/// Ставит скачанное на место. Антивирус любит подержать свежий файл пару секунд, поэтому не сдаёмся сразу
async fn put(part: &Path, dest: &Path) -> std::io::Result<()> {
    for _ in 0..10 {
        match tokio::fs::rename(part, dest).await {
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32)) => tokio::time::sleep(Duration::from_millis(300)).await,
            r => return r,
        }
    }
    tokio::fs::rename(part, dest).await
}

async fn attempt(item: &Item, url: &str, part: &Path, start: u64, on: &mut (dyn FnMut(u64, Option<u64>) + Send)) -> Result<()> {
    let mut hasher = item.hash.as_ref().map(|(a, _)| Hasher::new(*a));
    let mut have = start;
    let mut request = get(url);
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut response = request.send().await?;
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        // Кусок уже целый или лишний. Проще начать заново
        have = 0;
        response = get(url).send().await?;
    }
    let response = response.error_for_status()?;
    if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        have = 0; // сервер не умеет продолжать и шлёт файл с начала
    }
    let size = response.content_length().map(|l| l + have);

    let mut file = if have > 0 {
        // Хеш считается по всему файлу, поэтому прежний кусок надо прочитать
        let mut old = tokio::fs::File::open(part).await?;
        let mut buf = vec![0u8; 1 << 17];
        loop {
            let n = old.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            if let Some(h) = hasher.as_mut() {
                h.update(&buf[..n]);
            }
        }
        tokio::fs::OpenOptions::new().append(true).open(part).await?
    } else {
        tokio::fs::File::create(part).await?
    };
    on(have, size);

    let mut stream = response.bytes_stream();
    let mut wrong = None;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                wrong = Some(e); // сначала дописываем то, что успели получить
                break;
            }
        };
        if let Some(h) = hasher.as_mut() {
            h.update(&chunk);
        }
        file.write_all(&chunk).await?;
        have += chunk.len() as u64;
        on(have, size);
    }
    file.flush().await?;
    drop(file);
    if let Some(e) = wrong {
        return Err(e.into());
    }
    if let (Some(h), Some((_, want))) = (hasher, item.hash.as_ref()) {
        let got = h.finish();
        if !got.eq_ignore_ascii_case(want) {
            let _ = tokio::fs::remove_file(part).await; // продолжать битый файл нельзя
            on(0, None);
            return Err(crate::trouble::BadFile { name: item.name.clone(), want: want.clone(), got }.into());
        }
    }
    Ok(())
}

/// Небольшой текст: манифест, pack.toml. С повторами.
pub async fn text(url: &str) -> Result<String> {
    Ok(String::from_utf8_lossy(&bytes(url, TRIES).await?).into_owned())
}

pub async fn bytes(url: &str, tries: u32) -> Result<Vec<u8>> {
    let mut n = 0;
    loop {
        n += 1;
        let r = async { get(url).timeout(Duration::from_secs(30)).send().await?.error_for_status()?.bytes().await }.await;
        match r {
            Ok(b) => return Ok(b.to_vec()),
            Err(e) if n >= tries || e.status().is_some_and(|s| s.is_client_error()) => return Err(e.into()),
            Err(e) => log::warn!("Повтор {n}: {e}"),
        }
        tokio::time::sleep(Duration::from_millis(400 << n)).await;
    }
}

/// Размер файла по заголовкам, если сервер его говорит
pub async fn size_of(url: &str) -> Option<u64> {
    let r = request(reqwest::Method::HEAD, url).timeout(Duration::from_secs(8)).send().await.ok()?.error_for_status().ok()?;
    r.headers().get(reqwest::header::CONTENT_LENGTH)?.to_str().ok()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tokio::net::TcpListener;

    /// Сервер, который первые `breaks` раз рвёт соединение на середине. Понимает Range. Возвращает адрес и список запрошенных смещений.
    async fn flaky(body: Vec<u8>, breaks: usize) -> (String, std::sync::Arc<Mutex<Vec<usize>>>) {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/f", l.local_addr().unwrap());
        let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            for n in 0.. {
                let (mut s, _) = l.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let k = s.read(&mut buf).await.unwrap();
                let head = String::from_utf8_lossy(&buf[..k]).to_lowercase();
                let from: usize = head.split("range: bytes=").nth(1).and_then(|r| r.split('-').next()).and_then(|r| r.parse().ok()).unwrap_or(0);
                log.lock().unwrap().push(from);
                let rest = &body[from..];
                let status = if from > 0 { "206 Partial Content" } else { "200 OK" };
                let _ = s.write_all(format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", rest.len()).as_bytes()).await;
                let cut = if n < breaks { rest.len() / 2 } else { rest.len() };
                let _ = s.write_all(&rest[..cut]).await;
                let _ = s.shutdown().await;
            }
        });
        (url, seen)
    }

    fn place(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wl-net-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d.join("файл с пробелом.jar")
    }

    #[tokio::test]
    async fn broken_download_continues_from_the_same_byte() {
        let body: Vec<u8> = (0..2_000_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let (url, seen) = flaky(body.clone(), 2).await;
        let dest = place("resume");
        fetch_all(vec![Item::new(url, Algo::Sha256, hash_bytes(Algo::Sha256, &body), None, dest.clone())], 4, &|_, _| {}).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        assert!(!part_of(&dest).exists());
        let seen = seen.lock().unwrap().clone();
        assert_eq!(seen[0], 0);
        assert!(seen[1] > 0 && seen[2] > seen[1], "продолжаем, а не начинаем заново: {seen:?}");
    }

    #[tokio::test]
    async fn wrong_hash_never_reaches_the_disk() {
        let (url, _) = flaky(b"not what we asked for".to_vec(), 0).await;
        let dest = place("hash");
        let mut item = Item::new(url, Algo::Sha1, "00", None, dest.clone());
        item.name = "плохой".into();
        let e = attempt(&item, &item.urls[0], &{ std::fs::create_dir_all(dest.parent().unwrap()).unwrap(); part_of(&dest) }, 0, &mut |_, _| {}).await.unwrap_err();
        assert!(e.is::<crate::trouble::BadFile>());
        assert!(!dest.exists() && !part_of(&dest).exists());
    }

    #[tokio::test]
    async fn second_address_is_used_when_first_is_dead() {
        let (url, _) = flaky(b"hello".to_vec(), 0).await;
        let dest = place("mirror");
        let mut item = Item::new("http://127.0.0.1:9/нет", Algo::Sha1, hash_bytes(Algo::Sha1, b"hello"), Some(5), dest.clone());
        item.urls.push(url);
        fetch_all(vec![item.clone()], 1, &|_, _| {}).await.unwrap();
        assert!(item.is_ok());
    }
}
