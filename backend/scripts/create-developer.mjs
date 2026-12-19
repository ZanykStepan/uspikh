// Створення облікового запису розробника. Запускається лише власником проєкту на сервері.
//   npm run developer:create            новий обліковий запис
//   npm run developer:create -- --reset новий пароль і новий секрет для наявного
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { config } from "../src/config/index.js";
import { createPool } from "../src/db/pool.js";
import { hashSecret, passwordProblem } from "../src/utils/passwords.js";
import { generateSecret, otpauthUrl } from "../src/utils/totp.js";
import { MIN_PASSWORD } from "../src/services/developerService.js";

export async function createDeveloper(pool, { email, password, reset = false }) {
  const address = String(email || "")
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error("Вкажіть коректну пошту.");
  const problem = passwordProblem(password);
  if (problem || password.length < MIN_PASSWORD)
    throw new Error(`Пароль розробника: щонайменше ${MIN_PASSWORD} символів, літери та цифри.`);
  const secret = generateSecret();
  const exists = (await pool.query("SELECT developer_id FROM developers WHERE email = $1", [address])).rows[0];
  if (exists && !reset) throw new Error("Такий розробник уже є. Для нового пароля додайте --reset.");
  if (!exists && reset) throw new Error("Такого розробника немає.");
  if (exists) {
    await pool.query(
      "UPDATE developers SET password_hash = $2, totp_secret = $3, last_totp_step = 0, failed_attempts = 0, locked_until = NULL WHERE developer_id = $1",
      [exists.developer_id, await hashSecret(password), secret],
    );
    await pool.query("UPDATE developer_sessions SET revoked_at = now() WHERE developer_id = $1", [exists.developer_id]);
  } else
    await pool.query("INSERT INTO developers (email, password_hash, totp_secret) VALUES ($1,$2,$3)", [
      address,
      await hashSecret(password),
      secret,
    ]);
  return { email: address, secret, url: otpauthUrl(secret, address) };
}

// Пароль не відображається під час введення.
function ask(question, { hidden = false } = {}) {
  const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolve) => {
    reader.question(question, (answer) => {
      reader.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    if (hidden) reader._writeToOutput = () => {};
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pool = createPool(config.databaseUrl);
  try {
    if (!process.stdin.isTTY) throw new Error("Запустіть команду у звичайному терміналі.");
    const email = await ask("Пошта розробника: ");
    const password = await ask(`Пароль (від ${MIN_PASSWORD} символів): `, { hidden: true });
    if ((await ask("Повторіть пароль: ", { hidden: true })) !== password) throw new Error("Паролі не збігаються.");
    const created = await createDeveloper(pool, { email, password, reset: process.argv.includes("--reset") });
    console.log(`\nГотово: ${created.email}\n`);
    console.log("Додайте в застосунок-автентифікатор (Google Authenticator, Microsoft Authenticator тощо) ключ:");
    console.log(`  ${created.secret}`);
    console.log(`або посилання:\n  ${created.url}\n`);
    console.log("Ключ показується лише зараз. Кабінет: <адреса сайту>/#/developer");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
