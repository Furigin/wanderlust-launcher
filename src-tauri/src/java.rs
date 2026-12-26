// Java для игры. Своя у каждой нужной версии, лежит в runtime/jre-<версия>. Системную не трогаем и не ищем:
// если она старая, игра падает раньше, чем успевает что-то сказать.
use crate::manifest::JavaInfo;
use crate::net::{self, Algo, Item};
use crate::paths::PackPaths;
use crate::progress::Progress;
use crate::trouble::Trouble;
use anyhow::{bail, Context, Result};
use std::path::{Path, PathBuf};

/// Папка с Java целая. Одного java.exe мало: распаковку могли оборвать на середине
fn is_whole(jre: &Path) -> bool {
    ["bin/java.exe", "bin/server/jvm.dll", "lib/modules"].iter().all(|f| jre.join(f).metadata().is_ok_and(|m| m.len() > 0))
}

pub fn is_ready(paths: &PackPaths) -> bool {
    is_whole(&paths.jre_dir)
}

pub async fn ensure(paths: &PackPaths, java: &JavaInfo, progress: &Progress) -> Result<PathBuf> {
    let exe = paths.jre_dir.join("bin").join("java.exe");
    if is_ready(paths) {
        return Ok(exe);
    }
    let file = &java.windows_x64;
    if file.url.is_empty() {
        bail!("В манифесте нет ссылки на Java {}", java.major);
    }
    let zip = paths.app.runtime_dir.join(format!("java-{}.zip", java.major));
    let item = Item::new(&file.url, Algo::Sha256, &file.sha256, None, zip.clone());
    if !item.is_ok() {
        let p = progress.clone();
        net::fetch_all(vec![item], 1, &move |a, b| p.bytes(a, b)).await?;
    }
    progress.say("Распаковываю Java", "");
    let (dir, z) = (paths.jre_dir.clone(), zip.clone());
    tokio::task::spawn_blocking(move || unpack(&z, &dir)).await??;
    let _ = std::fs::remove_file(&zip);
    if !is_ready(paths) {
        bail!("В архиве Java нет нужных файлов");
    }
    Ok(exe)
}

/// Распаковывает в соседнюю папку и подменяет целиком: наполовину распакованной Java не бывает.
/// В архиве всё лежит в одной папке вроде jdk-25.0.3+9-jre, её имя отбрасываем.
fn unpack(zip: &Path, dir: &Path) -> Result<()> {
    let tmp = dir.with_extension(format!("new{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip)?).context("Архив Java испорчен")?;
    for i in 0..archive.len() {
        if crate::cancel::requested() {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err(Trouble::cancel().into());
        }
        let mut entry = archive.by_index(i)?;
        let Some(name) = entry.enclosed_name() else { continue }; // путь вида ../.. из архива не пускаем
        let inner: PathBuf = name.components().skip(1).collect();
        if inner.as_os_str().is_empty() {
            continue;
        }
        let out = tmp.join(inner);
        if entry.is_dir() {
            std::fs::create_dir_all(&out)?;
        } else {
            std::fs::create_dir_all(out.parent().unwrap_or(&tmp))?;
            std::io::copy(&mut entry, &mut std::fs::File::create(&out)?)?;
        }
    }
    if dir.exists() {
        std::fs::remove_dir_all(dir)?;
    }
    // Антивирус любит подержать свежие exe, поэтому пробуем несколько раз
    let mut n = 0;
    while let Err(e) = std::fs::rename(&tmp, dir) {
        n += 1;
        if n > 10 {
            return Err(e.into());
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
    Ok(())
}

/// Проверяет java.exe, которую выбрал игрок: запускается ли и подходит ли версия
pub async fn check_own(exe: &Path, need: u32) -> Result<()> {
    let wrong = |text: String| anyhow::Error::from(Trouble::new("java", "Эта Java не подойдёт", text, &["settings"]));
    let run = crate::quiet(exe).arg("-version").kill_on_drop(true).output();
    let out = match tokio::time::timeout(std::time::Duration::from_secs(10), run).await {
        Ok(Ok(o)) => o,
        _ => return Err(wrong(format!("Она не запускается: {}. Верни встроенную в настройках.", exe.display()))),
    };
    let text = String::from_utf8_lossy(&out.stderr).into_owned() + &String::from_utf8_lossy(&out.stdout);
    match major(&text) {
        Some(m) if m == need => Ok(()),
        Some(m) => Err(wrong(format!("Для этой сборки нужна Java {need}, а это {m}."))),
        None => Err(wrong("Не понял, какая это версия.".into())),
    }
}

/// openjdk version "25.0.3" 2026-01-20 -> 25, старое "1.8.0_402" -> 8
fn major(text: &str) -> Option<u32> {
    let v = text.split('"').nth(1)?;
    let mut parts = v.split(['.', '-', '_', '+']);
    match parts.next()?.parse().ok()? {
        1 => parts.next()?.parse().ok(),
        n => Some(n),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn versions() {
        assert_eq!(super::major("openjdk version \"25.0.3\" 2026-01-20"), Some(25));
        assert_eq!(super::major("java version \"1.8.0_402\""), Some(8));
        assert_eq!(super::major("openjdk version \"26-ea\""), Some(26));
        assert_eq!(super::major("что-то ещё"), None);
    }
}
