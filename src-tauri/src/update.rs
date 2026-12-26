// Самообновление лаунчера. Windows не даёт перезаписать запущенный exe
// напрямую, но позволяет его переименовать — стандартный паттерн:
// переименовать себя в сторону, записать новую версию на исходное место,
// запустить её, выйти. Осиротевший *.old.exe подчищаем при следующем старте
// (пока текущий процесс жив, файл всё ещё залочен и удалить его нельзя).
use crate::net::{self, Algo, Item};
use crate::manifest::Manifest;
use anyhow::{bail, Context, Result};

const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Обновляемся только если в манифесте версия СТРОГО НОВЕЕ текущей.
///
/// Раньше здесь стояло простое `!=`, и это давало откат назад: стоило
/// манифесту указывать версию старее собранной (например, во время выпуска
/// новой сборки или при откате манифеста), и лаунчер «обновлялся» вниз,
/// перезапускаясь в старую версию. Поймано на живом прогоне: 0.2.1
/// понизил себя до 0.2.0.
pub fn is_update_available(manifest: &Manifest) -> bool {
    let remote = manifest.launcher.version.trim();
    if remote.is_empty() {
        return false;
    }
    is_newer(remote, CURRENT_VERSION)
}

/// Сравнение версий по числовым частям (1.2.10 новее 1.2.9, что строковое
/// сравнение перепутало бы). Нечисловые хвосты вроде "-beta" отбрасываются:
/// для наших нужд важен только порядок номеров.
fn is_newer(remote: &str, current: &str) -> bool {
    parse_version(remote) > parse_version(current)
}

fn parse_version(v: &str) -> Vec<u64> {
    v.split(['.', '-', '+'])
        .map(|part| {
            let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u64>().unwrap_or(0)
        })
        .collect()
}

/// Скачивает новую версию, сверяет sha256, подменяет свой exe и запускает его.
/// После успеха вызывающий должен сразу закрыть программу.
pub async fn download_and_apply(
    manifest: &Manifest,
    on_progress: impl Fn(u64, u64) + Send + Sync,
) -> Result<()> {
    if manifest.launcher.url.is_empty() || manifest.launcher.sha256.is_empty() {
        bail!("В манифесте не указаны url/sha256 новой версии лаунчера");
    }

    let current_exe = std::env::current_exe().context("Не удалось определить путь к своему exe")?;
    let download_path = current_exe.with_extension("new.exe");

    let item = Item::new(&manifest.launcher.url, Algo::Sha256, &manifest.launcher.sha256, None, download_path.clone());
    net::fetch_all(vec![item], 1, &on_progress).await?;

    let old = current_exe.with_extension("old.exe");
    let _ = std::fs::remove_file(&old);
    std::fs::rename(&current_exe, &old)?;
    // Новый не встал или не запустился: возвращаем прежний, иначе игрок останется совсем без лаунчера
    let back = |e: std::io::Error| {
        let _ = std::fs::rename(&old, &current_exe);
        anyhow::Error::from(e)
    };
    std::fs::rename(&download_path, &current_exe).map_err(back)?;
    std::process::Command::new(&current_exe).spawn().map_err(back)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_newer;

    #[test]
    fn updates_only_forward() {
        assert!(is_newer("0.2.1", "0.2.0"), "новее — обновляемся");
        assert!(is_newer("0.3.0", "0.2.9"));
        assert!(is_newer("1.0.0", "0.9.9"));
        // Ровно тот случай, что поймали живым прогоном: откат назад запрещён.
        assert!(!is_newer("0.2.0", "0.2.1"), "старее — НЕ откатываемся");
        assert!(!is_newer("0.2.0", "0.2.0"), "та же версия — ничего не делаем");
    }

    #[test]
    fn compares_numerically_not_alphabetically() {
        // Строковое сравнение решило бы, что "0.2.9" > "0.2.10".
        assert!(is_newer("0.2.10", "0.2.9"));
        assert!(!is_newer("0.2.9", "0.2.10"));
    }

    #[test]
    fn tolerates_suffixes_and_short_versions() {
        assert!(is_newer("0.3.0-beta", "0.2.0"));
        assert!(!is_newer("0.2.0-beta", "0.3.0"));
        assert!(is_newer("1.1", "1.0.5"));
    }
}

/// Первое, что делает новая версия. Если рядом лежит .old.exe, нас только что поставила прошлая, и она ещё закрывается.
/// Ждём её: пока она жива, занято и окно WebView2, и место «второй копии» (single instance), и новая бы сразу закрылась.
pub fn wait_for_old() {
    let Ok(exe) = std::env::current_exe() else { return };
    let old = exe.with_extension("old.exe");
    // Удалить файл запущенной программы Windows не даёт, поэтому удалился значит закрылась
    for _ in 0..40 {
        if !old.is_file() || std::fs::remove_file(&old).is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}
