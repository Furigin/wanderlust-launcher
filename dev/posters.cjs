// Переснимает картинки острова frontend/img/scene-*.webp. Они видны, пока грузится живой мир, и вместо него на слабых компьютерах.
// Запускать после правок мира, камеры или света. Сначала python dev/preview.py, потом (как на сайте):
//   node dev/posters.cjs <папка playwright-core> <путь к chrome.exe>
const [, , lib, exe] = process.argv, { chromium } = require(lib), path = require("path"), fs = require("fs");
const PLACES = Object.fromEntries([...["sunset", "dawn", "dusk", "night"].map((h) => [`home-${h}`, `World.scene('home');World.hour='${h}'`]), ...["mods", "settings", "news", "join", "create"].map((p) => [p, `World.scene('${p}')`])]);
(async () => {
  const b = await chromium.launch({ executablePath: exe, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"] });
  const p = await b.newPage({ viewport: { width: 1600, height: 950 }, reducedMotion: "reduce" });
  await p.goto("http://127.0.0.1:8795/"); await p.waitForFunction("World.ready"); await p.evaluate("World.pause(true)");
  for (const [name, js] of Object.entries(PLACES)) {
    const url = await p.evaluate(js + ";World.quality(0);World.finish();World.draw(0);World.draw(0);document.querySelector('#scene-box canvas').toDataURL('image/webp',.84)");
    const file = path.join(__dirname, `../frontend/img/scene-${name}.webp`); fs.writeFileSync(file, Buffer.from(url.split(",")[1], "base64")); console.log(name, fs.statSync(file).size >> 10, "КБ");
  }
  await b.close();
})();
