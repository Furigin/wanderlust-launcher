// Схема манифеста v2: единственный URL зашит в лаунчер, всё остальное сервер
// отдаёт отсюда. Ключевое отличие от v1 — вместо одного пака список версий
// (`versions`), у каждой свой Minecraft/NeoForge/Java/сервер/packwiz-пак, тема
// оформления и статус. Так лаунчер показывает экран выбора (см. фронт), а
// разные версии Minecraft не делят одну game-папку (см. paths.rs).
// Serialize нужен, чтобы отдавать манифест на фронт через Tauri-команду.
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct Manifest {
    pub schema: u32,
    pub launcher: LauncherInfo,
    #[serde(default)]
    pub links: LinksInfo,
    /// Лента новостей проекта, общая для всех сборок. Пустая — блок новостей
    /// на главном экране просто не показывается.
    #[serde(default)]
    pub news_feed: Vec<NewsItem>,
    /// Правила поиска запрещённых модов. Живут в манифесте, а не в коде,
    /// чтобы пополнять список без выпуска новой версии лаунчера.
    #[serde(default)]
    pub anticheat: AntiCheatInfo,
    pub versions: Vec<VersionInfo>,
    /// Сведения о сезоне: любые поля из config.js лаунчера. Так можно открыть заявки или назвать дату без новой версии.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub season: Option<serde_json::Value>,
    /// Запасные адреса загрузок: начало ссылки -> на что заменить. Помогает, когда провайдер режет maven.neoforged.net
    #[serde(default)]
    pub mirrors: std::collections::BTreeMap<String, String>,
    /// Адрес раздачи модов (mods-server). Через неё в сборку загружают моды прямо из лаунчера
    #[serde(default)]
    pub mods_server: String,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct AntiCheatInfo {
    /// Куда игроку писать, если его не пустили — подставляется в текст
    /// блокировки. Пусто — лаунчер напишет обезличенное «напиши администратору».
    #[serde(default)]
    pub contact: String,
    /// Подстроки для поиска в именах файлов. Регистр и разделители не важны:
    /// "xray" ловит и "X-Ray_Ultimate.zip", и "x ray.jar" (см. cheats.rs).
    /// Пустой список полностью выключает проверку.
    #[serde(default)]
    pub blocklist: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct NewsItem {
    #[serde(default)]
    pub date: String,
    pub title: String,
    #[serde(default)]
    pub text: String,
    /// Необязательная ссылка «подробнее» — открывается во внешнем браузере.
    #[serde(default)]
    pub url: String,
}

impl Manifest {
    /// Ищет версию по её `id` (ключ из манифеста, он же имя game-папки).
    pub fn version(&self, id: &str) -> Option<&VersionInfo> {
        self.versions.iter().find(|v| v.id == id)
    }
}

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct LauncherInfo {
    pub version: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub sha256: String,
}

/// Одна версия/сборка в списке выбора. Поля, нужные только для запуска
/// (minecraft/neoforge/java/server/pack), помечены `#[serde(default)]` —
/// у карточки со `status = "soon"` их можно вообще не заполнять, запуск такой
/// версии всё равно заблокирован (см. lib.rs::run_launch_pipeline).
#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct VersionInfo {
    /// Стабильный идентификатор: имя game-папки и ключ выбора. Не меняй его
    /// после релиза — иначе у игроков сборка переустановится с нуля.
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    /// Тема карточки на фронте: "orange" | "purple" | "default".
    #[serde(default = "default_theme")]
    pub theme: String,
    /// "ready" — играбельна, "soon" — карточка «Скоро», клик заблокирован.
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub news: String,
    #[serde(default)]
    pub minecraft: MinecraftInfo,
    #[serde(default)]
    pub neoforge: NeoforgeInfo,
    #[serde(default)]
    pub java: JavaInfo,
    #[serde(default)]
    pub server: ServerInfo,
    #[serde(default)]
    pub pack: PackInfo,
}

fn default_theme() -> String {
    "default".to_string()
}

fn default_status() -> String {
    "ready".to_string()
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct MinecraftInfo {
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct NeoforgeInfo {
    #[serde(default)]
    pub version: String,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct JavaInfo {
    #[serde(default)]
    pub major: u32,
    #[serde(rename = "windows-x64", default)]
    pub windows_x64: JavaBinary,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct JavaBinary {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub sha256: String,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct ServerInfo {
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct LinksInfo {
    #[serde(default)]
    pub donate: String,
    #[serde(default)]
    pub discord: String,
    #[serde(default)]
    pub telegram: String,
    /// Номер карты для перевода без комиссии. Пустая строка — блок реквизитов
    /// в лаунчере не показывается. Поле обязано быть в структуре: манифест
    /// отдаётся фронту через эту схему, и неизвестные поля JSON отбрасываются.
    #[serde(default)]
    pub card: String,
    /// Подпись над номером карты (по умолчанию фронт подставит свою).
    #[serde(default)]
    pub card_note: String,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
pub struct PackInfo {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub packwiz_url: String,
}

/// Манифест с раздачи. Если её не видно, берём сохранённый в прошлый раз: тогда второе значение true.
/// Полминуты помним ответ: окно при старте спрашивает о сборке сразу с нескольких сторон.
pub async fn load(paths: &crate::paths::AppPaths) -> Result<(Manifest, bool)> {
    static LAST: tokio::sync::Mutex<Option<(std::time::Instant, Manifest, bool)>> = tokio::sync::Mutex::const_new(None);
    let mut last = LAST.lock().await;
    if let Some((at, man, saved)) = &*last {
        if at.elapsed().as_secs() < if *saved { 5 } else { 30 } {
            return Ok((man.clone(), *saved));
        }
    }
    let (man, saved) = read(paths).await?;
    *last = Some((std::time::Instant::now(), man.clone(), saved));
    Ok((man, saved))
}

async fn read(paths: &crate::paths::AppPaths) -> Result<(Manifest, bool)> {
    let source = crate::manifest_source();
    let fresh = if source.starts_with("http") {
        crate::net::bytes(&source, 2).await.map(|b| String::from_utf8_lossy(&b).into_owned())
    } else {
        std::fs::read_to_string(&source).with_context(|| format!("Нет файла {source}"))
    };
    let parsed = fresh.and_then(|t| Ok((serde_json::from_str::<Manifest>(t.trim_start_matches('\u{feff}')).context("Манифест не читается")?, t)));
    match parsed {
        Ok((m, text)) => {
            let _ = std::fs::write(&paths.manifest_cache, text);
            Ok((m, false))
        }
        Err(e) => {
            let saved = std::fs::read(&paths.manifest_cache).ok().and_then(|b| serde_json::from_slice(&b).ok());
            log::warn!("Раздача недоступна ({e:#}), {}", if saved.is_some() { "беру сохранённый манифест" } else { "сохранённого манифеста нет" });
            saved.map(|m| (m, true)).ok_or(e)
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn live_manifest_shape_is_read() {
        // Поля, которых мы не знаем, не мешают; без новых полей тоже всё читается
        let m: super::Manifest = serde_json::from_str(r#"{"schema":2,"launcher":{"version":"0.2.18"},"что-то новое":1,
            "versions":[{"id":"a","title":"A","status":"soon"}],"season":{"start":"01.02.27"}}"#).unwrap();
        assert_eq!(m.season.unwrap()["start"], "01.02.27");
        assert!(m.mirrors.is_empty() && m.versions[0].neoforge.version.is_empty());
    }
}
