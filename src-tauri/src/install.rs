// Порядок установки: что нужно, сколько это весит, что за чем качать. Каждый этап лежит в своём файле.
use crate::manifest::VersionInfo;
use crate::paths::PackPaths;
use crate::progress::Progress;
use crate::settings::Settings;
use crate::trouble::Trouble;
use crate::version::{load_merged_version, MergedVersion};
use crate::{files, java, net, pack, system};
use anyhow::Result;
use std::path::PathBuf;

// Примерный вес в мегабайтах, пока точного не знаем. По нему делится полоса.
const JAVA: f64 = 50.0;
const NEOFORGE: f64 = 45.0; // установщик и библиотеки NeoForge
const BUILD: f64 = 30.0; // сборка NeoForge ничего не качает, это её время в тех же «мегабайтах»

/// Вес Minecraft в мегабайтах: (игра с библиотеками, звуки). Не узнали: берём похожее на правду
async fn game_weight(paths: &PackPaths, ver: &VersionInfo, mirrors: &files::Mirrors) -> (f64, f64) {
    match files::weigh(&paths.game_dir, &ver.minecraft.version, mirrors).await {
        Ok((game, sounds)) => (game as f64 / 1e6 + NEOFORGE, sounds as f64 / 1e6),
        Err(e) => {
            log::warn!("Не узнал размер игры: {e:#}");
            (130.0, 500.0)
        }
    }
}

pub fn is_installed(paths: &PackPaths, ver: &VersionInfo) -> bool {
    pack::is_installed(&paths.game_dir) && files::neoforge_ready(&paths.game_dir, &ver.neoforge.version)
}

/// Сколько скачается при первой установке, в байтах
pub async fn first_size(paths: &PackPaths, ver: &VersionInfo, set: &Settings, mirrors: &files::Mirrors) -> Result<u64> {
    let plan = pack::plan(&paths.game_dir, &ver.pack.packwiz_url, &set.optional_for(&ver.id), &Progress::silent()).await?;
    let java = if java::is_ready(paths) { 0.0 } else { JAVA };
    let game = if files::neoforge_ready(&paths.game_dir, &ver.neoforge.version) {
        0.0
    } else {
        let (game, sounds) = game_weight(paths, ver, mirrors).await;
        game + sounds
    };
    Ok(plan.bytes() + ((java + game) * 1e6) as u64)
}

/// Раздачи не видно. Отказ по ключу (401) это не «нет связи», о нём надо сказать
fn is_network(e: &anyhow::Error) -> bool {
    e.chain().filter_map(|c| c.downcast_ref::<reqwest::Error>()).any(|r| r.status().is_none_or(|s| s.as_u16() != 401))
}

pub async fn install(paths: &PackPaths, ver: &VersionInfo, set: &Settings, mirrors: &files::Mirrors, progress: &Progress) -> Result<(PathBuf, MergedVersion)> {
    let game = &paths.game_dir;
    progress.stage("plan", "Смотрю, что нужно скачать", 0.02);
    paths.app.ensure_dirs()?;

    let own_java = (!set.java_path.is_empty()).then(|| PathBuf::from(&set.java_path));
    if let Some(exe) = &own_java {
        java::check_own(exe, ver.java.major).await?;
    }

    // Нет связи, но всё уже стоит: играем на том, что есть
    let plan = match pack::plan(game, &ver.pack.packwiz_url, &set.optional_for(&ver.id), progress).await {
        Ok(p) => Some(p),
        Err(e) if is_network(&e) && is_installed(paths, ver) => {
            log::warn!("Раздача недоступна, запускаю без обновления: {e:#}");
            None
        }
        Err(e) => return Err(e),
    };

    let new_java = own_java.is_none() && !java::is_ready(paths);
    let new_game = !files::neoforge_ready(game, &ver.neoforge.version);
    let mods = plan.as_ref().map_or(0.0, |p| p.bytes() as f64 / 1e6);
    let (game_mb, sounds_mb) = if new_game { game_weight(paths, ver, mirrors).await } else { (1.0, 2.0) };
    let weights = [if new_java { JAVA } else { 0.0 }, game_mb, if new_game { BUILD } else { 0.0 }, sounds_mb, mods + 2.0, 2.0];
    let all: f64 = weights.iter().sum();
    let mut sum = 0.0;
    let to = weights.map(|w| {
        sum += w;
        0.02 + 0.98 * sum / all
    });

    // Место: всё, что скачаем, плюс распакованное и собранное
    let need = ((weights[0] * 3.0 + weights[1] * 2.0 + weights[3] + mods) * 1e6) as u64 + (300 << 20);
    if let Some(free) = system::free_space(&paths.app.data) {
        if free < need {
            return Err(Trouble::no_space(need, free, &paths.app.data).into());
        }
    }

    if new_java {
        progress.stage("java", "Скачиваю Java, на ней работает игра", to[0]);
    }
    let java = match own_java {
        Some(j) => j,
        None => java::ensure(paths, &ver.java, progress).await?,
    };

    progress.stage("game", if new_game { format!("Скачиваю Minecraft {}", ver.minecraft.version) } else { "Проверяю файлы игры".into() }, to[1]);
    if new_game {
        files::install_neoforge(paths, &java, &ver.minecraft.version, &ver.neoforge.version, mirrors, progress, to[2]).await?;
    }
    let merged = load_merged_version(game, &format!("neoforge-{}", ver.neoforge.version))?;
    let lost = files::missing(files::game_items(game, &merged));
    if !lost.is_empty() {
        let p = progress.clone();
        net::fetch_all(lost, files::PARALLEL, &move |a, b| p.bytes(a, b)).await?;
    }

    progress.stage("assets", if new_game { "Скачиваю звуки, музыку и языки" } else { "Проверяю звуки и языки" }, to[3]);
    let sounds = files::missing(files::asset_items(game, &merged, mirrors).await?);
    if !sounds.is_empty() {
        let p = progress.clone();
        net::fetch_all(sounds, files::PARALLEL * 2, &move |a, b| p.bytes(a, b)).await?; // их тысячи, и все мелкие
    }

    if let Some(plan) = plan {
        progress.stage("mods", if plan.items.is_empty() { "Моды на месте" } else { "Скачиваю моды" }, to[4]);
        pack::apply(plan, progress).await?;
    }
    progress.stage("start", "Запускаю игру", 1.0);
    Ok((java, merged))
}
