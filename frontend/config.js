// Что лаунчер знает о сезоне сам, без интернета. Те же поля, что в config.js сайта: меняешь там, поменяй и тут.
// Всё это можно переопределить без выпуска новой версии: блок "season" в manifest.json раздачи с теми же именами полей.
const SEASON = {
  id: "stray-souls",                // под каким id сборка сезона лежит в манифесте
  title: "Stray Souls",
  start: "XX.01.27",                // дата старта. После старта поставить ""
  discord: "https://discord.gg/VU9Jhk3jGM",
  telegram: "",                     // пустая ссылка нигде не показывается
  donate: "https://www.donationalerts.com/r/furigin",
  site: "",                         // адрес сайта сезона, когда он выйдет на постоянное место
  apply: "",                        // куда подавать заявку. Пусто: вместо кнопки «Заявки скоро откроем»
  creatorRules: [],                 // требования к контент-креаторам, по строке на пункт
  passPrice: "",                    // цена проходки, например "300 рублей за сезон"
  status: "https://wanderlust.ruslanyik8.workers.dev/api/status",   // онлайн сервера: адрес самого сервера наружу не отдаём
  news: "https://wanderlust.ruslanyik8.workers.dev/api/news",       // посты из Telegram, те же, что на сайте
};
// Ссылки, про которые точно известно, что они не работают. В старом манифесте они ещё есть
const DEAD = ["https://t.me/+nnrZgWCTl7ozMjYy"];
