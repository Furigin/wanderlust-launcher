<img src=".github/cover.png" width="100%" alt="Wanderlust Launcher: a window says 169 mods need to be installed by hand, next to it the launcher">

A Minecraft launcher in Rust and Tauri. One button downloads Java, NeoForge and every mod, verifies the checksums and starts the game. The code is public so that every player can check what the launcher does.

---

# Лаунчер Wanderlust

Ставит и запускает сборки сервера Wanderlust: скачивает Java, Minecraft, NeoForge и моды, обновляет их и обновляется сам.
Игроку нужно ввести ник и нажать «Играть». Windows 10 или 11, 64 бита.

Код открыт, чтобы каждый мог проверить, что внутри нет слежки и скрытых действий.

- Список сборок берётся с одного адреса (`manifest_source` в `src-tauri/src/lib.rs`). Файлы качаются с серверов Mojang, NeoForge, раздачи Wanderlust, Modrinth, CurseForge и Adoptium.
- Файлы игры, Java и моды сверяются по контрольной сумме, и только потом встают на место.
- Лаунчер ничего не отправляет о тебе и твоём компьютере. Отчёт об ошибке копируется в буфер, отправляешь его ты сам.
- Чужое не удаляет: моды, которые ты положил сам, миры и скриншоты остаются.
- Всё лежит в `%APPDATA%\Wanderlust` или в папке, куда ты перенёс игру.

## Где что
| Файл | Что внутри |
|---|---|
| `frontend/config.js` | дата старта, ссылки, заявки, цена проходки |
| `frontend/index.html`, `style.css`, `app.js` | интерфейс |
| `frontend/scene.js`, `world/` | живой остров на фоне |
| `src-tauri/src/lib.rs` | команды для интерфейса и жизнь окна |
| `src-tauri/src/install.rs` | порядок установки |
| `src-tauri/src/files.rs`, `java.rs`, `pack.rs`, `net.rs` | игра, Java, моды, скачивание |
| `src-tauri/src/trouble.rs` | все сообщения об ошибках и причины вылетов |
| `mods-server/` | сервер, через который моды загружают в сборку прямо из лаунчера |
| `DESIGN.md` | правила оформления |

## Команды
- Посмотреть интерфейс в браузере, без сборки: `python dev/preview.py`. Состояния: `?new`, `?soon`, `?crash`, `?net` и другие, список в `dev/mock.js`
- Собрать exe: `cd src-tauri`, потом `cargo build --release`. Получится `target/release/app.exe`
- Тесты: `cd src-tauri`, потом `cargo test --lib`
- Проверить на поддельной раздаче и отдельной папке данных: `python dev/shop.py <папка с модами>`, подробности в начале файла
- Выпустить: `python scripts/release-launcher.py` в репозитории раздачи. **Новая версия сразу прилетает всем игрокам**

## Моды в сборку
У тех, кто собирает моды, есть личный ключ. С ним в лаунчере появляется раздел «Сборка»: перетащил jar, проверил на черновике, опубликовал, при беде вернул прошлую сборку.
Как включить и раздать ключи: `mods-server/README.md`. Как пользоваться: `mods-server/ПОМОЩНИКУ.md`.

## Что можно менять без выпуска новой версии
Новые поля в `manifest.json` раздачи. Старые лаунчеры их не замечают.
- `season`: любые поля из `frontend/config.js`, например `{ "start": "24.01.27", "apply": "https://t.me/..." }`
- `mirrors`: запасные адреса загрузок, `{ "https://maven.neoforged.net/releases/": "https://свой-адрес/" }`. Пригодится, если у игроков не открывается NeoForge
- `news_feed`: свои новости. Посты из Telegram лаунчер берёт с сайта сезона сам
- Сборка с id `stray-souls` и `status: "ready"` включает кнопку «Играть» на главной. Пока её нет, там «Как попасть»

## Лицензия
[MIT](LICENSE)
