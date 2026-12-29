// Что сказать игроку, когда не получилось. Технический текст остаётся в log, на экран идёт простой: что случилось и что делать.
// actions это кнопки: retry, fix, settings, report, logs. Их названия и действия лежат в app.js (DO).
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct Trouble {
    pub kind: &'static str,
    pub title: String,
    pub text: String,
    pub actions: Vec<&'static str>,
    pub log: String,
}

impl std::fmt::Display for Trouble {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}. {}", self.title, self.text)
    }
}
impl std::error::Error for Trouble {}

/// Скачалось не то, что обещала раздача
#[derive(Debug)]
pub struct BadFile {
    pub name: String,
    pub want: String,
    pub got: String,
}
impl std::fmt::Display for BadFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: контрольная сумма {} вместо {}", self.name, self.got, self.want)
    }
}
impl std::error::Error for BadFile {}

impl Trouble {
    pub fn new(kind: &'static str, title: &str, text: impl Into<String>, actions: &[&'static str]) -> Self {
        Self { kind, title: title.into(), text: text.into(), actions: actions.to_vec(), log: String::new() }
    }

    pub fn cancel() -> Self {
        Self::new("cancel", "Остановлено", "", &[])
    }

    pub fn path(dir: &Path) -> Self {
        Self::new("path", "Java не понимает эту папку", format!("В пути {} есть буквы, которые она не читает. Перенеси игру в папку с простым именем, например C:\\Wanderlust.", dir.display()), &["settings"])
    }

    pub fn no_space(need: u64, free: u64, dir: &Path) -> Self {
        let gb = |b: u64| format!("{:.1}", b as f64 / f64::from(1 << 30)).replace('.', ",");
        let disk = dir.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned()).unwrap_or_default();
        Self::new("disk", "Не хватит места на диске", format!("Нужно {} ГБ, а на диске {disk} свободно {} ГБ. Освободи место или перенеси игру на другой диск в настройках.", gb(need), gb(free)), &["retry", "settings"])
    }
}

/// Любая ошибка превращается в понятную
impl From<anyhow::Error> for Trouble {
    fn from(e: anyhow::Error) -> Self {
        let log = format!("{e:#}");
        let mut t = explain(&e);
        if t.log.is_empty() && t.kind != "cancel" {
            t.log = log;
        }
        t
    }
}

fn explain(e: &anyhow::Error) -> Trouble {
    if let Some(t) = e.chain().find_map(|c| c.downcast_ref::<Trouble>()) {
        return t.clone();
    }
    fn new(kind: &'static str, title: &str, text: impl Into<String>, actions: &[&'static str]) -> Trouble {
        Trouble::new(kind, title, text, actions)
    }
    if let Some(b) = e.chain().find_map(|c| c.downcast_ref::<BadFile>()) {
        return new("hash", "Файл приходит битым", format!("{} пять раз скачался с ошибкой. Чаще всего это значит, что сборку прямо сейчас обновляют: подожди пару минут и попробуй снова. Если не поможет, отправь отчёт команде.", b.name), &["retry", "report"]);
    }
    if let Some(r) = e.chain().find_map(|c| c.downcast_ref::<reqwest::Error>()) {
        if let Some(code) = r.status() {
            return match code.as_u16() {
                401 => new("key", "Ключ не подходит", "Черновик сборки открывается только с ключом, а твой заменили или отозвали. Введи новый или нажми «Выйти» в разделе «Сборка», тогда поставлю обычную сборку.", &["retry"]),
                403 | 451 => new("net", "Сервер не пускает", "Он отказал твоему адресу. Если включён VPN, выключи его, если выключен, включи.", &["retry", "report"]),
                404 | 410 => new("net", "Файла нет на раздаче", "Скорее всего, сборку прямо сейчас обновляют. Попробуй через пару минут.", &["retry", "report"]),
                _ => new("net", "Раздача не отвечает как надо", format!("Она вернула ошибку {}. Обычно это проходит само за несколько минут.", code.as_u16()), &["retry", "report"]),
            };
        }
        return if r.is_connect() || r.is_request() {
            new("net", "Нет связи", "Проверь интернет. Скачанное сохранилось, продолжу с того же места. Если сайты открываются, а лаунчер нет, помогает VPN или другая сеть, например раздача с телефона.", &["retry", "report"])
        } else {
            new("net", "Связь оборвалась", "Скачанное сохранилось. Нажми кнопку, и я продолжу с того же места.", &["retry", "report"])
        };
    }
    if let Some(io) = e.chain().find_map(|c| c.downcast_ref::<std::io::Error>()) {
        return match io.raw_os_error() {
            Some(112 | 39) => new("disk", "Кончилось место на диске", "Освободи несколько гигабайт или перенеси игру на другой диск в настройках.", &["retry", "settings"]),
            Some(32 | 33) => new("busy", "Файл занят другой программой", "Скорее всего, игра ещё открыта. Закрой её (проверь диспетчер задач, там она называется Java) и попробуй снова.", &["retry", "report"]),
            Some(5 | 19) => new("access", "Windows не даёт записать файл", "Так бывает из-за антивируса или папки, куда нельзя писать. Добавь папку игры в исключения антивируса или перенеси её в настройках.", &["retry", "settings", "report"]),
            Some(225 | 226) => new("access", "Файл забрал антивирус", "Добавь папку игры в его исключения и попробуй снова.", &["retry", "report"]),
            _ => new("disk", "Не получилось записать файл", "Попробуй ещё раз. Если не поможет, отправь отчёт команде.", &["retry", "report"]),
        };
    }
    new("other", "Не получилось", "Такой ошибки лаунчер не знает. Попробуй ещё раз, а если повторится, отправь отчёт команде.", &["retry", "fix", "report"])
}

/// Почему упала игра. text это её вывод и отчёт о вылете, own_mods это моды, которые игрок положил сам.
pub fn crash(code: i32, text: &str, own_mods: &[String], own_java: bool) -> Trouble {
    let has = |s: &str| text.contains(s);
    let own = if own_mods.is_empty() {
        String::new()
    } else {
        format!("\nВ папке mods лежат твои моды: {}. Попробуй убрать их.", short_list(own_mods))
    };
    let (text_, actions): (String, &[&'static str]) = if has("OutOfMemoryError") {
        ("Игре не хватило памяти. Добавь её в настройках лаунчера.".into(), &["settings", "retry", "report"])
    } else if has("Could not reserve enough space") || has("insufficient memory for the Java Runtime") || has("os::commit_memory") {
        ("Столько памяти, сколько просит игра, у компьютера сейчас нет. Закрой браузер и другие программы или убавь память в настройках.".into(), &["settings", "retry", "report"])
    } else if own_java && (has("UnsupportedClassVersionError") || has("Unrecognized option") || has("Could not create the Java Virtual Machine")) {
        ("Выбранная тобой Java не подходит. Верни встроенную в настройках.".into(), &["settings", "report"])
    } else if has("does not appear to support OpenGL") || has("GLFW error 65542") || has("GLFW error 65543") || has("WGL_ARB_create_context") {
        ("Видеокарта не смогла открыть игру. Обнови драйвер с сайта NVIDIA, AMD или Intel и перезагрузи компьютер.".into(), &["retry", "report"])
    } else if has("ZipException") || has("Invalid or corrupt jarfile") || has("END header not found") || has("Could not find or load main class") {
        ("Какой-то файл игры испорчен. Проверка найдёт его и скачает заново.".into(), &["fix", "report"])
    } else if has("Missing or unsupported mandatory dependencies") || has("ModLoadingException") || has("ModSortingException") {
        (format!("Моды не уживаются друг с другом.{}", if own.is_empty() { "\nПроверь файлы, а если не поможет, отправь отчёт команде." } else { &own }), &["fix", "report"])
    } else if code == -1073741819 || code == -1073740791 {
        (format!("Упал драйвер или сама Java. Обнови драйвер видеокарты. Если включены шейдеры, попробуй без них.{own}"), &["retry", "report"])
    } else {
        (format!("Причину сам не узнал. Попробуй запустить ещё раз. Если повторится, скопируй отчёт и отправь команде: там всё, что нужно.{own}"), &["retry", "fix", "report"])
    };
    let mut t = Trouble::new("crash", "Игра закрылась с ошибкой", text_, actions);
    t.log = format!("Код выхода {code}\n{}", tail(text, 60));
    t
}

fn short_list(names: &[String]) -> String {
    let mut s = names.iter().take(4).cloned().collect::<Vec<_>>().join(", ");
    if names.len() > 4 {
        s += &format!(" и ещё {}", names.len() - 4);
    }
    s
}

pub fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_and_cancel_are_recognised_through_context() {
        let e = anyhow::Error::from(std::io::Error::from_raw_os_error(112)).context("Не скачался файл x.jar");
        let t = Trouble::from(e);
        assert_eq!((t.kind, t.log.contains("x.jar")), ("disk", true));
        let t = Trouble::from(anyhow::Error::from(Trouble::cancel()).context("снаружи"));
        assert_eq!((t.kind, t.log.as_str()), ("cancel", ""));
    }

    #[test]
    fn crash_reasons() {
        assert_eq!(crash(1, "java.lang.OutOfMemoryError: Java heap space", &[], false).actions[0], "settings");
        assert_eq!(crash(1, "java.util.zip.ZipException: zip END header not found", &[], false).actions[0], "fix");
        let t = crash(1, "что-то странное", &["wurst.jar".into()], false);
        assert!(t.text.contains("wurst.jar"));
        // Встроенная Java понимает все ключи игры, и советовать «верни встроенную» было бы нелепо
        assert!(!crash(1, "Unrecognized option: --x", &[], false).text.contains("Верни встроенную"));
    }
}
