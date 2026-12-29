// Что за мод лежит в jar: id, версия, что ему нужно и что он несёт внутри себя. Для раздела «Сборка» (admin.rs).
use crate::trouble::Trouble;
use anyhow::{Context, Result};
use serde::Serialize;
use std::io::{Cursor, Read};
use zip::ZipArchive;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Gives {
    pub id: String,
    pub version: String,
    /// Вложен в другой мод. Из повторов NeoForge сам выберет новейший
    pub inner: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Needs {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub range: String,
    pub side: String,
}

#[derive(Serialize, Debug, Clone)]
pub struct Mod {
    pub id: String,
    pub name: String,
    pub version: String,
    pub file: String,
    pub sha: String,
    pub gives: Vec<Gives>,
    pub needs: Vec<Needs>,
}

fn wrong(text: &str) -> anyhow::Error {
    Trouble::new("jar", "Это не подойдёт", text, &[]).into()
}

fn read(zip: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Option<Vec<u8>> {
    let mut f = zip.by_name(name).ok()?;
    let mut out = Vec::new();
    f.by_ref().take(64 << 20).read_to_end(&mut out).ok()?;
    Some(out)
}

fn text(v: &toml::Value, key: &str) -> String {
    v.get(key).and_then(|x| x.as_str()).unwrap_or_default().trim().to_string()
}

pub fn inspect(file: &str, data: &[u8]) -> Result<Mod> {
    let mut zip = ZipArchive::new(Cursor::new(data)).map_err(|_| wrong("Файл испорчен или это не jar"))?;
    let Some((list, toml)) = mods(&mut zip)? else {
        return Err(wrong(if zip.by_name("fabric.mod.json").is_ok() {
            "Это мод для Fabric, а сервер на NeoForge"
        } else if zip.by_name("META-INF/mods.toml").is_ok() {
            "Это мод для старого Forge, а сервер на NeoForge"
        } else {
            "Внутри нет описания мода NeoForge"
        }));
    };
    let (id, name, version) = list.first().cloned().ok_or_else(|| wrong("В описании мода не указан ни один мод"))?;
    let mut gives: Vec<Gives> = list.iter().map(|(id, _, v)| Gives { id: id.clone(), version: v.clone(), inner: false }).collect();
    nested(&mut zip, &mut gives, 0);

    let mut needs = Vec::new();
    let own: Vec<&String> = list.iter().map(|m| &m.0).collect();
    if let Some(deps) = toml.get("dependencies").and_then(|d| d.as_table()) {
        for (who, items) in deps {
            if !own.contains(&who) {
                continue; // описание зависимостей чужого мода игра тоже пропускает
            }
            for d in items.as_array().into_iter().flatten() {
                let id = text(d, "modId");
                if id.is_empty() || own.contains(&&id) {
                    continue;
                }
                let kind = match text(d, "type").to_lowercase() {
                    k if !k.is_empty() => k,
                    _ if d.get("mandatory").and_then(toml::Value::as_bool) == Some(false) => "optional".into(),
                    _ => "required".into(),
                };
                let side = text(d, "side").to_uppercase();
                needs.push(Needs { id, kind, range: text(d, "versionRange"), side: if side.is_empty() { "BOTH".into() } else { side } });
            }
        }
    }
    Ok(Mod { id, name, version, file: file.to_string(), sha: crate::net::hash_bytes(crate::net::Algo::Sha256, data), gives, needs })
}

type Found = (Vec<(String, String, String)>, toml::Value);

/// Моды из описания: (id, имя, версия)
fn mods(zip: &mut ZipArchive<Cursor<&[u8]>>) -> Result<Option<Found>> {
    let Some(raw) = read(zip, "META-INF/neoforge.mods.toml") else { return Ok(None) };
    let raw = String::from_utf8_lossy(&raw);
    let toml: toml::Value = toml::from_str(raw.trim_start_matches('\u{feff}')).context("Описание мода не читается").map_err(|e| wrong(&format!("{e:#}").chars().take(160).collect::<String>()))?;
    let jar_version = read(zip, "META-INF/MANIFEST.MF").and_then(|m| String::from_utf8_lossy(&m).lines().find_map(|l| l.strip_prefix("Implementation-Version:").map(|v| v.trim().to_string()))).unwrap_or_default();
    let list = toml.get("mods").and_then(|m| m.as_array()).into_iter().flatten().filter_map(|m| {
        let id = text(m, "modId");
        let version = match text(m, "version") {
            v if v.contains("${") || v.is_empty() => if jar_version.is_empty() { "0.0".into() } else { jar_version.clone() },
            v => v,
        };
        let name = text(m, "displayName");
        (!id.is_empty()).then(|| (id.clone(), if name.is_empty() { id } else { name }, version))
    });
    let list: Vec<_> = list.collect();
    Ok(Some((list, toml)))
}

/// Моды, вложенные внутрь (jar in jar)
fn nested(zip: &mut ZipArchive<Cursor<&[u8]>>, gives: &mut Vec<Gives>, depth: u8) {
    let Some(meta) = read(zip, "META-INF/jarjar/metadata.json").and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) else { return };
    for path in meta["jars"].as_array().into_iter().flatten().filter_map(|j| j["path"].as_str()) {
        let Some(data) = read(zip, path) else { continue };
        let Ok(mut inner) = ZipArchive::new(Cursor::new(data.as_slice())) else { continue };
        if let Ok(Some((list, _))) = mods(&mut inner) {
            gives.extend(list.into_iter().map(|(id, _, version)| Gives { id, version, inner: true }));
        }
        if depth < 3 {
            nested(&mut inner, gives, depth + 1);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    pub fn jar(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in files {
            z.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(data).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn reads_mod_with_dependencies_and_inner_library() {
        let lib = jar(&[("META-INF/neoforge.mods.toml", b"[[mods]]\nmodId=\"lib\"\nversion=\"3.1\"")]);
        let data = jar(&[
            ("META-INF/neoforge.mods.toml", "[[mods]]\nmodId=\"rogatka\"\nversion=\"${file.jarVersion}\"\ndisplayName=\"Рогатка\"\n[[dependencies.rogatka]]\nmodId=\"minecraft\"\nversionRange=\"[26.2]\"\n[[dependencies.rogatka]]\nmodId=\"jei\"\ntype=\"optional\"\nside=\"client\"".as_bytes()),
            ("META-INF/MANIFEST.MF", b"Manifest-Version: 1.0\r\nImplementation-Version: 1.4.2\r\n"),
            ("META-INF/jarjar/metadata.json", br#"{"jars":[{"path":"META-INF/jarjar/lib.jar"}]}"#),
            ("META-INF/jarjar/lib.jar", &lib),
        ]);
        let m = inspect("rogatka.jar", &data).unwrap();
        assert_eq!((m.id.as_str(), m.name.as_str(), m.version.as_str()), ("rogatka", "Рогатка", "1.4.2"));
        assert_eq!(m.gives[1], Gives { id: "lib".into(), version: "3.1".into(), inner: true });
        assert_eq!((m.needs[0].kind.as_str(), m.needs[0].range.as_str()), ("required", "[26.2]"));
        assert_eq!((m.needs[1].kind.as_str(), m.needs[1].side.as_str()), ("optional", "CLIENT"));
    }

    #[test]
    fn strangers_are_named() {
        let say = |d: &[u8]| inspect("x.jar", d).unwrap_err().to_string();
        assert!(say(&jar(&[("fabric.mod.json", b"{}")])).contains("Fabric"));
        assert!(say(&jar(&[("META-INF/mods.toml", b"")])).contains("старого Forge"));
        assert!(say(b"not a jar").contains("испорчен"));
    }

    /// Прогон по настоящему набору: WL_JARS=папка cargo test --lib real_set -- --ignored --nocapture
    #[test]
    #[ignore = "нужна папка с модами"]
    fn real_set() {
        let dir = std::env::var("WL_JARS").unwrap();
        let mut list = Vec::new();
        for e in std::fs::read_dir(dir).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "jar")) {
            let name = e.file_name().to_string_lossy().into_owned();
            match inspect(&name, &std::fs::read(e.path()).unwrap()) {
                Ok(m) => list.push(m),
                Err(e) => println!("НЕ ПРИНЯТ {name}: {e}"),
            }
        }
        std::fs::write(std::env::var("WL_OUT").unwrap(), serde_json::to_vec(&list).unwrap()).unwrap();
        println!("принято {}", list.len());
    }
}
