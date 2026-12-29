// Включает и выключает живой остров (world/engine.js). Правила простые:
//   - пока мир грузится и если видеокарта не тянет, видна готовая картинка из img/
//   - окно свёрнуто, скрыто или идёт игра: мир не рисуется, при запуске игры выключается совсем и отдаёт память
//   - окно не в фокусе: рисуем вдвое реже, потом замираем
const Scene = (() => {
  const box = document.getElementById("scene-box"), still = document.getElementById("still");
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let on = false, dead = "", at = "home", busy = false;

  // На острове то же время суток, что за окном
  const h = new Date().getHours();
  const hour = h >= 5 && h < 11 ? "dawn" : h < 19 && h >= 11 ? "sunset" : h >= 19 && h < 22 ? "dusk" : "night";
  World.hour = hour;
  const picture = () => { still.style.backgroundImage = `url(img/scene-${at === "home" ? "home-" + hour : at === "build" ? "create" : at}.webp)`; };
  picture();

  // В фокусе 60 кадров. Нет: 30, а через полминуты картинка замирает (во время установки камера летит дальше, но реже)
  let small = false, idle = 0;
  const rate = () => {
    clearTimeout(idle);
    const front = document.hasFocus();
    World.cap = front ? 60 : 30; World.pause(small);
    if (!front) idle = setTimeout(() => { if (document.body.dataset.mode === "work") World.cap = 15; else World.pause(true); }, 30000);
  };
  addEventListener("focus", rate); addEventListener("blur", rate);
  const give = (why) => { dead = why; api.stop(); api.onGive(why); };       // сдаёмся: остаётся картинка
  World.onSlow = () => give("slow");

  const api = {
    hour, onGive() {},
    // Окно свернули или развернули. Сам WebView2 этого не замечает и рисует дальше, поэтому говорит app.js
    minimized(v) { small = v; rate(); },
    get live() { return on; }, get reason() { return dead; },
    async start() {
      if (on || busy || dead) return;
      busy = true;
      const cv = document.createElement("canvas"); box.replaceChildren(cv);
      if (at !== "home") World.wantScene = at;
      try {
        if (await World.start(cv) && !dead) { on = true; rate(); World.scene(at); requestAnimationFrame(() => cv.classList.add("on")); }
        else { box.replaceChildren(); dead ||= "slow"; api.onGive(dead); }
      } catch (e) { box.replaceChildren(); dead = "slow"; console.error("мир не запустился: " + e.message); api.onGive(dead); }
      busy = false;
    },
    // Выключить совсем: видеопамять освобождается сразу
    stop() { if (on) World.stop(); on = false; box.replaceChildren(); },
    enable(v) { if (v) { dead = ""; api.start(); } else { api.stop(); dead = "off"; } },
    go(name) { if (name === at) return; at = name; picture(); if (on) World.scene(name); },
    fly(v) { if (on) World.path(v, v === 0); },                     // пролёт над островом: 0 бухта, 1 портал
    shade(v) { if (on) World.shade(v); },
    // Камера ныряет в портал. Промис кончается, когда экран стал фиолетовым
    dive() { if (!on || calm) return Promise.resolve(); World.dive(2.6); return new Promise((r) => setTimeout(r, 2600)); },
    surface() { if (on) { World.surface(); World.path(0, true); } },
  };
  return api;
})();
