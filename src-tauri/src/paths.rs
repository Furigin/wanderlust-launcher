// Где что лежит.
//   корень   %APPDATA%/Wanderlust: настройки, журналы, наигранное время. Место не меняется никогда.
//   данные   там же, если игрок не перенёс игру на другой диск: instances (сборки), runtime (Java), tools (установщики).
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

// Имя папки менять нельзя: у игроков всё скачается заново
pub const PROJECT_DIR_NAME: &str = "Wanderlust";

/// Папки, которые переезжают вместе с игрой
pub const DATA_DIRS: [&str; 3] = ["instances", "runtime", "tools"];

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub root: PathBuf,
    pub data: PathBuf,
    pub runtime_dir: PathBuf,
    pub tools_dir: PathBuf,
    pub launcher_json: PathBuf,
    pub manifest_cache: PathBuf,
    /// Вывод самой игры, отдельно от launcher.log
    pub game_log: PathBuf,
}

/// Одна сборка: своя папка игры и своя Java
#[derive(Debug, Clone)]
pub struct PackPaths {
    pub app: AppPaths,
    pub game_dir: PathBuf,
    pub jre_dir: PathBuf,
}

/// Корень. WANDERLUST_HOME подменяет его для проверок, чтобы не трогать рабочую папку.
pub fn root() -> Result<PathBuf> {
    if let Some(home) = std::env::var_os("WANDERLUST_HOME").filter(|h| !h.is_empty()) {
        return Ok(PathBuf::from(home));
    }
    let appdata = std::env::var_os("APPDATA").context("Windows не сказала, где лежит папка AppData")?;
    Ok(PathBuf::from(appdata).join(PROJECT_DIR_NAME))
}

impl AppPaths {
    pub fn new() -> Result<Self> {
        let root = root()?;
        let chosen = crate::settings::data_dir(&root.join("launcher.json"));
        Ok(Self::at(root.clone(), chosen.unwrap_or(root)))
    }

    pub fn at(root: PathBuf, data: PathBuf) -> Self {
        Self {
            runtime_dir: data.join("runtime"),
            tools_dir: data.join("tools"),
            launcher_json: root.join("launcher.json"),
            manifest_cache: root.join("manifest-cache.json"),
            game_log: root.join("game.log"),
            data,
            root,
        }
    }

    pub fn pack(&self, id: &str, java_major: u32) -> PackPaths {
        PackPaths {
            app: self.clone(),
            game_dir: self.data.join("instances").join(id),
            jre_dir: self.runtime_dir.join(format!("jre-{java_major}")),
        }
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        for dir in [&self.root, &self.runtime_dir, &self.tools_dir, &self.data.join("instances")] {
            std::fs::create_dir_all(dir).with_context(|| format!("Не удалось создать папку {}", dir.display()))?;
        }
        Ok(())
    }

    /// Те же пути, но понятные Java. Она читает командную строку в старой кодировке Windows, и папка вроде
    /// «C:\Users\Гога» на английской системе превращается в вопросики. Тогда берём короткое имя (C:\Users\7A3F~1).
    pub fn java_safe(self) -> Result<Self> {
        let Some(data) = java_safe_path(&self.data) else {
            return Err(crate::trouble::Trouble::path(&self.data).into());
        };
        Ok(Self::at(self.root, data))
    }
}

#[cfg(windows)]
fn fits_ansi(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Globalization::{WideCharToMultiByte, CP_ACP, WC_NO_BEST_FIT_CHARS};
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.is_empty() || wide.iter().all(|c| *c < 128) {
        return true;
    }
    let mut lost = 0;
    let mut buf = vec![0u8; wide.len() * 4];
    // SAFETY: длины буферов переданы верные, lost живёт дольше вызова
    let n = unsafe {
        WideCharToMultiByte(CP_ACP, WC_NO_BEST_FIT_CHARS, wide.as_ptr(), wide.len() as i32, buf.as_mut_ptr(), buf.len() as i32, std::ptr::null(), &mut lost)
    };
    n > 0 && lost == 0
}

#[cfg(windows)]
fn java_safe_path(path: &Path) -> Option<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    if fits_ansi(path) {
        return Some(path.to_path_buf());
    }
    std::fs::create_dir_all(path).ok()?;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut buf = vec![0u16; 1024];
    // SAFETY: строка кончается нулём, размер буфера передан
    let n = unsafe { windows_sys::Win32::Storage::FileSystem::GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() {
        return None;
    }
    let short = PathBuf::from(std::ffi::OsString::from_wide(&buf[..n]));
    fits_ansi(&short).then_some(short)
}

#[cfg(not(windows))]
fn java_safe_path(path: &Path) -> Option<PathBuf> {
    Some(path.to_path_buf())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn plain_paths_stay_as_they_are() {
        let p = Path::new(r"C:\Games\Wanderlust");
        assert_eq!(java_safe_path(p).unwrap(), p);
    }

    #[test]
    fn foreign_letters_become_short_name_or_refusal() {
        // Грузинских букв нет ни в русской, ни в английской кодировке Windows
        let dir = std::env::temp_dir().join("wl-თამაში тест");
        match java_safe_path(&dir) {
            Some(p) => assert!(fits_ansi(&p) && p.is_dir()),
            None => {} // короткие имена на диске выключены: лаунчер попросит другую папку
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
