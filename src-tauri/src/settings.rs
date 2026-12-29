// Настройки игрока, файл launcher.json. Поля старых версий лаунчера должны читаться всегда.
use crate::paths::AppPaths;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Settings {
    pub nickname: String,
    pub ram_mb: u32,
    /// Память подбирает лаунчер. None: файл от старой версии, см. fill()
    pub ram_auto: Option<bool>,
    /// id сборки -> (файл мода в паке -> включён ли)
    pub optional_mods: HashMap<String, HashMap<String, bool>>,
    /// Код закрытой сборки. Хранится тут, чтобы не вводить каждый раз; в отчёт об ошибке не попадает
    pub private_code: String,
    pub last_version: String,
    /// "" как было, "size" заданный размер, "full" весь экран
    pub window_mode: String,
    pub window_w: u32,
    pub window_h: u32,
    /// Оставлять окно лаунчера, пока идёт игра
    pub keep_open: bool,
    /// Живой остров на фоне. false: картинка
    pub live_scene: bool,
    /// Своя java.exe. Пусто: встроенная
    pub java_path: String,
    /// Куда перенесена игра. Пусто: рядом с настройками
    pub data_dir: String,
    /// Для админов: ставить себе черновик сборки вместо того, что у игроков
    pub draft: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            nickname: String::new(),
            ram_mb: 0,
            ram_auto: None,
            optional_mods: HashMap::new(),
            private_code: String::new(),
            last_version: String::new(),
            window_mode: String::new(),
            window_w: 1280,
            window_h: 720,
            keep_open: false,
            live_scene: true,
            java_path: String::new(),
            data_dir: String::new(),
            draft: false,
        }
    }
}

impl Settings {
    pub fn optional_for(&self, id: &str) -> HashMap<String, bool> {
        self.optional_mods.get(id).cloned().unwrap_or_default()
    }

    /// Старые версии всем ставили 4096, не глядя на компьютер. Такое число считаем «не выбирал» и подбираем сами.
    fn fill(mut self) -> Self {
        let auto = *self.ram_auto.get_or_insert(self.ram_mb == 0 || self.ram_mb == 4096);
        if auto || self.ram_mb < 1024 {
            self.ram_mb = crate::system::total_ram_mb().map_or(4096, crate::system::recommended_ram_mb);
        }
        self
    }
}

pub fn load(paths: &AppPaths) -> Settings {
    // Повреждённый файл не должен мешать запуску: это удобство, а не ценные данные
    read(&paths.launcher_json).unwrap_or_default().fill()
}

fn read(file: &Path) -> Option<Settings> {
    serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()
}

pub fn data_dir(file: &Path) -> Option<PathBuf> {
    read(file).map(|s| s.data_dir).filter(|d| !d.trim().is_empty()).map(PathBuf::from)
}

pub fn save(paths: &AppPaths, settings: &Settings) -> Result<()> {
    std::fs::create_dir_all(&paths.root).context("Не удалось создать папку лаунчера")?;
    write_whole(&paths.launcher_json, &serde_json::to_vec_pretty(settings)?)
}

/// Пишет файл целиком: сначала рядом, потом подменяет. Выключили свет посреди записи, остаётся прежний файл.
pub fn write_whole(file: &Path, data: &[u8]) -> Result<()> {
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, data).with_context(|| format!("Не удалось записать {}", file.display()))?;
    std::fs::rename(&tmp, file).with_context(|| format!("Не удалось записать {}", file.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_from_0_2_18_is_read() {
        let s: Settings = serde_json::from_str(r#"{"nickname":"furigin","ram_mb":7168,"optional_mods":{"a":{"mods/x.pw.toml":true}},"private_code":"","sound_enabled":true,"effects_enabled":false,"last_version":"a"}"#).unwrap();
        let s = s.fill();
        assert_eq!((s.nickname.as_str(), s.ram_mb, s.ram_auto), ("furigin", 7168, Some(false)));
        assert!(s.live_scene && !s.keep_open);
        assert_eq!(s.optional_for("a").get("mods/x.pw.toml"), Some(&true));
    }

    #[test]
    fn default_4096_means_not_chosen() {
        let s: Settings = serde_json::from_str(r#"{"ram_mb":4096}"#).unwrap();
        assert_eq!(s.fill().ram_auto, Some(true));
    }
}
