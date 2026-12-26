// Сведения о железе игрока — нужны, чтобы не заставлять его угадывать размер
// памяти для игры. Раньше всем ставилось 4 ГБ независимо от машины: на 8 ГБ
// это впритык, а на 32 ГБ — необоснованно мало для сборки с сотней модов.
//
// Отдельная беда — игроки, которые выкручивают ползунок на максимум «чтобы
// быстрее». Java резервирует эту память сразу, и если её нет физически,
// система уходит в своп: игра не падает, а просто дико тормозит, и виноватым
// оказывается сервер. Поэтому здесь же считается безопасный потолок.

/// Сколько всего оперативной памяти в машине, в мегабайтах.
/// `None` — определить не удалось (не Windows или отказал системный вызов).
pub fn total_ram_mb() -> Option<u32> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{
            GlobalMemoryStatusEx, MEMORYSTATUSEX,
        };

        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..unsafe { std::mem::zeroed() }
        };

        // SAFETY: структура заполнена по контракту WinAPI — dwLength выставлен,
        // остальное обнулено. Функция только пишет в неё.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 {
            return None;
        }
        Some((status.ullTotalPhys / 1024 / 1024) as u32)
    }

    #[cfg(not(windows))]
    {
        None
    }
}

/// Сколько памяти дать игре. Три восьмых от всей: 8 ГБ -> 3, 16 -> 6, 32 -> 8. Больше восьми сборке не нужно,
/// только паузы на уборку мусора становятся длиннее. Округляем до половины гигабайта.
pub fn recommended_ram_mb(total_mb: u32) -> u32 {
    let part = (total_mb * 3 / 8 + 256) / 512 * 512;
    part.clamp(3072, 8192)
}

/// Потолок, выше которого выделять память опасно: системе и всему остальному
/// нужно оставить хотя бы 2 ГБ, иначе машина уйдёт в своп.
pub fn safe_max_ram_mb(total_mb: u32) -> u32 {
    total_mb.saturating_sub(2048).max(2048)
}

/// Свободное место на диске, где лежит папка
pub fn free_space(dir: &std::path::Path) -> Option<u64> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        // Самой папки может ещё не быть, тогда спрашиваем про ближайшую существующую
        let dir = dir.ancestors().find(|d| d.is_dir())?;
        let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0u64;
        // SAFETY: строка кончается нулём, указатель на free живёт дольше вызова
        let ok = unsafe { windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
        (ok != 0).then_some(free)
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recommendation() {
        for (total, want) in [(4000, 3072), (8000, 3072), (12100, 4608), (16121, 6144), (32600, 8192), (65000, 8192)] {
            assert_eq!(recommended_ram_mb(total), want, "{total}");
        }
    }

    #[test]
    fn safe_max_leaves_room_for_system() {
        assert_eq!(safe_max_ram_mb(16384), 14336);
        // На совсем слабой машине не уходим в ноль и не паникуем.
        assert_eq!(safe_max_ram_mb(2048), 2048);
        assert_eq!(safe_max_ram_mb(1024), 2048);
    }
}
