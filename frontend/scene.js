// Включает и выключает живой остров (world/engine.js). Правила простые:
//   - пока мир грузится и если видеокарта не тянет, видна готовая картинка из img/
//   - окно свёрнуто, скрыто или идёт игра: мир не рисуется, при запуске игры выключается совсем и отдаёт память
//   - окно не в фокусе: рисуем вдвое реже
const Scene = (() => {
  const box = document.getElementById("scene-box"), still = document.getElementById("still");
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let on = false, dead = "", at = "home", busy = false;

  // На острове то же время суток, что за окном
  const h = new Date().getHours();
  const hour = h >= 5 && h < 11 ? "dawn" : h < 19 && h >= 11 ? "sunset" : h >= 19 && h < 22 ? "dusk" : "night";
  World.hour = hour;
  const picture = () => { still.style.backgroundImage = `url(img/scene-${at === "home" ? "home-" + hour : at}.webp)`; };
  picture();

  const rate = () => { World.cap = document.hasFocus() ? 60 : 30; };
  addEventListener("focus", rate); addEventListener("blur", rate);
  const give = (why) => { dead = why; api.stop(); api.onGive(why); };       // сдаёмся: остаётся картинка
  World.onSlow = () => give("slow");

  const api = {
    hour, onGive() {},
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
