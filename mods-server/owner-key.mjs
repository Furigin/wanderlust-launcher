// Включает раздачу и делает ключ хозяина. Запускает сам хозяин, у себя. Второй запуск меняет ключ, старый перестаёт работать.
//   node owner-key.mjs           настоящая раздача: выложит worker.js в Cloudflare (спросит вход, если его нет)
//   node owner-key.mjs --local   для пробной раздачи на этом компьютере (wrangler dev)
// Ключ попадает только в буфер обмена: на экран и в файлы не пишется. На раздачу уходит его sha256.
import { randomBytes, createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const key = "wl_" + randomBytes(32).toString("base64url"), hash = createHash("sha256").update(key).digest("hex");
if (process.argv.includes("--local")) writeFileSync(new URL(".dev.vars", import.meta.url), `OWNER_HASH=${hash}\n`);
else {
  const cwd = new URL(".", import.meta.url);
  execSync("npx --yes wrangler deploy", { stdio: "inherit", cwd });
  execSync("npx --yes wrangler secret put OWNER_HASH", { input: hash, stdio: ["pipe", "inherit", "inherit"], cwd });
}
execSync("clip", { input: key });
console.log("\nГотово. Ключ в буфере обмена. В лаунчере: «Как попасть», поле «Есть код от команды?», Ctrl+V.\nНикому его не отправляй и не вставляй в чат. Потеряешь, запусти это ещё раз.");
