import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const template = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const password = randomBytes(24).toString("hex");
const env = template
  .replace("change-me-to-a-long-random-string", randomBytes(48).toString("hex"))
  .replaceAll("uspikh_dev", password)
  .replaceAll(":5433/", ":55433/")
  .replace(":6380", ":56380");
try {
  writeFileSync(new URL("../.env", import.meta.url), env + `DB_PORT=55433\nREDIS_PORT=56380\nDB_PASSWORD=${password}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log("Створено локальний файл .env");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Файл .env вже існує. Налаштування збережено.");
}
