// Запуск игры и присмотр за ней: собрать команду, дождаться окна, узнать, чем кончилось.
use crate::auth::offline_auth;
use crate::files::classpath;
use crate::paths::PackPaths;
use crate::settings::Settings;
use crate::version::{expand_args, MergedVersion};
use anyhow::{Context, Result};
use std::collections::HashMap;
use std::path::Path;

/// server: "адрес:порт", чтобы сразу зайти на сервер. None: откроется главное меню.
pub fn start(paths: &PackPaths, java: &Path, version: &MergedVersion, nick: &str, set: &Settings, server: Option<&str>) -> Result<std::process::Child> {
    let game = &paths.game_dir;
    let natives = game.join("versions").join(&version.id).join("natives");
    std::fs::create_dir_all(&natives)?;
    // Первый запуск: сразу по-русски. Дальше язык выбирает игрок
    let options = game.join("options.txt");
    if !options.exists() {
        let _ = std::fs::write(&options, "lang:ru_ru\n");
    }

    let auth = offline_auth(nick);
    let show = |p: &Path| p.display().to_string();
    let cp = classpath(game, version).iter().map(|p| show(p)).collect::<Vec<_>>().join(";");
    let values: HashMap<&str, String> = HashMap::from([
        ("auth_player_name", nick.into()),
        ("version_name", version.id.clone()),
        ("game_directory", show(game)),
        ("assets_root", show(&game.join("assets"))),
        ("assets_index_name", version.asset_index.id.clone()),
        ("auth_uuid", auth.uuid.to_string()),
        ("auth_access_token", auth.access_token),
        ("user_type", auth.user_type),
        ("clientid", "0".into()),
        ("auth_xuid", "0".into()),
        ("version_type", "release".into()),
        ("classpath", cp),
        ("natives_directory", show(&natives)),
        ("library_directory", show(&game.join("libraries"))),
        ("launcher_name", "Wanderlust".into()),
        ("launcher_version", env!("CARGO_PKG_VERSION").into()),
        ("classpath_separator", ";".into()),
    ]);
    let mut jvm: Vec<String> = expand_args(&version.jvm_args).iter().map(|a| substitute(a, &values)).collect();
    patch_ignore_list(&mut jvm, &version.vanilla_id);
    let mut args: Vec<String> = expand_args(&version.game_args).iter().map(|a| substitute(a, &values)).collect();
    if let Some(address) = server {
        args.extend(["--quickPlayMultiplayer".into(), address.into()]);
    }
    match set.window_mode.as_str() {
        "size" => args.extend(["--width".into(), set.window_w.to_string(), "--height".into(), set.window_h.to_string()]),
        "full" => args.push("--fullscreen".into()),
        _ => {}
    }

    // Вывод игры идёт прямо в файл. Лаунчер можно закрыть, игре это не помешает
    let log = std::fs::File::create(&paths.app.game_log).context("Не удалось создать game.log")?;
    crate::quiet_std(java)
        .arg(format!("-Xmx{}M", set.ram_mb))
        .arg("-Xms512M") // остальное Java возьмёт сама, когда понадобится
        .args(&jvm)
        .arg(&version.main_class)
        .args(&args)
        .current_dir(game)
        .stdout(log.try_clone()?)
        .stderr(log)
        .spawn()
        .context("Не запустилась Java")
}

/// Открыла ли программа своё окно
#[cfg(windows)]
pub fn has_window(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible};
    struct Look {
        pid: u32,
        found: bool,
    }
    unsafe extern "system" fn each(hwnd: HWND, l: LPARAM) -> i32 {
        // SAFETY: l это указатель на Look, который живёт, пока идёт EnumWindows
        let look = unsafe { &mut *(l as *mut Look) };
        let (mut pid, mut r) = (0, RECT { left: 0, top: 0, right: 0, bottom: 0 });
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == look.pid && IsWindowVisible(hwnd) != 0 && GetWindowRect(hwnd, &mut r) != 0 && r.right - r.left > 200 {
                look.found = true;
                return 0;
            }
        }
        1
    }
    let mut look = Look { pid, found: false };
    // SAFETY: функция вызывается только внутри EnumWindows
    unsafe { EnumWindows(Some(each), &mut look as *mut Look as LPARAM) };
    look.found
}

/// NeoForge передаёт -DignoreList: файлы, которые нельзя превращать в модули. Имени ванильного jar там нет, и игра 1.21
/// падает ещё до окна («package exported from two modules»). Дописываем сами.
fn patch_ignore_list(args: &mut [String], vanilla_id: &str) {
    const PREFIX: &str = "-DignoreList=";
    let entry = format!("{vanilla_id}.jar");
    for arg in args.iter_mut() {
        let Some(list) = arg.strip_prefix(PREFIX) else { continue };
        if !list.split(',').any(|item| item.trim() == entry) {
            *arg = format!("{PREFIX}{list},{entry}");
        }
        return;
    }
}

fn substitute(template: &str, values: &HashMap<&str, String>) -> String {
    let mut result = template.to_string();
    for (key, value) in values {
        result = result.replace(&format!("${{{key}}}"), value);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::patch_ignore_list;

    #[test]
    fn vanilla_jar_is_added_once() {
        let mut a = vec!["-p".to_string(), "-DignoreList=client-extra,neoforge-21.1.243.jar".to_string()];
        patch_ignore_list(&mut a, "1.21.1");
        patch_ignore_list(&mut a, "1.21.1");
        assert_eq!(a[1], "-DignoreList=client-extra,neoforge-21.1.243.jar,1.21.1.jar");
        let mut none = vec!["-cp".to_string()];
        patch_ignore_list(&mut none, "1.21.1");
        assert_eq!(none, ["-cp"]);
    }
}
