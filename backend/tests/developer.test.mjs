// Кабінет розробника та ізоляція університетів.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { freshApi, pool, closeTests, clientFor } from "./helpers.mjs";
import { createDeveloper } from "../scripts/create-developer.mjs";
import { totpCode, matchTotp, base32Encode, STEP_SECONDS } from "../src/utils/totp.js";

after(closeTests);
const PASSWORD = "Rozrobnyk-2026-parol";
const step = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

async function developerClient() {
  const api = await freshApi({ allowDemoHeader: false });
  await pool.query("TRUNCATE developers, developer_sessions RESTART IDENTITY CASCADE");
  const created = await createDeveloper(pool, { email: "owner@example.com", password: PASSWORD });
  const entered = await api.client()("/developer/login", "POST", {
    email: "owner@example.com",
    password: PASSWORD,
    code: totpCode(created.secret, step()),
  });
  assert.equal(entered.status, 200);
  return { api, secret: created.secret, call: api.client(entered.data.token), token: entered.data.token };
}

test("TOTP відповідає еталонному значенню RFC 6238", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(totpCode(secret, 1), "287082");
  assert.equal(matchTotp(secret, "287082", 59_000), 1);
  assert.equal(matchTotp(secret, "000000", 59_000), null);
});

test("Вхід розробника потребує пароля й одноразового коду; токени двох кабінетів не взаємозамінні", async () => {
  const { api, secret, call, token } = await developerClient();
  const anonymous = api.client();
  const attempt = (password, code) => anonymous("/developer/login", "POST", { email: "owner@example.com", password, code });
  assert.equal((await attempt(PASSWORD, totpCode(secret, step()))).status, 401, "код одноразовий");
  assert.equal((await attempt("wrong-password-123", totpCode(secret, step() + 1))).status, 401);
  assert.equal((await attempt(PASSWORD, "000000")).status, 401);
  assert.equal((await api.client(token)("/bootstrap")).status, 401);
  const admin = (await anonymous("/auth/login", "POST", { email: "demo10@pnu.edu.ua", password: "Demo2026!" })).data.token;
  assert.equal((await api.client(admin)("/developer/overview")).status, 401);
  assert.equal((await anonymous("/developer/overview")).status, 401);
  assert.equal((await call("/developer/overview")).status, 200);
  await assert.rejects(pool.query("DELETE FROM developer_audit"), /не змінюється/);
  await assert.rejects(createDeveloper(pool, { email: "b@example.com", password: "short1" }), /щонайменше/);
  assert.equal((await call("/developer/logout", "POST")).status, 200);
  assert.equal((await call("/developer/overview")).status, 401);
});

test("Новий університет ізольований: свій адміністратор бачить лише власні дані", async () => {
  const { api, call } = await developerClient();
  const bad = await call("/developer/universities", "POST", { name: "Інший університет", short_name: "ІУ", email_domains: "pnu.edu.ua" });
  assert.equal(bad.status, 409);
  const created = await call("/developer/universities", "POST", {
    name: "Інший університет",
    short_name: "ІУ",
    email_domains: "other.edu.ua",
  });
  assert.equal(created.status, 201);
  const universityId = created.data.university_id;
  const admin = await call(`/developer/universities/${universityId}/admins`, "POST", {
    full_name: "Адмін Іншого",
    email: "admin@other.edu.ua",
  });
  assert.equal(admin.status, 201);
  const anonymous = api.client();
  const entered = await anonymous("/auth/login", "POST", { email: "admin@other.edu.ua", password: admin.data.password });
  assert.equal(entered.status, 200);
  const session = api.client(entered.data.token);
  await session("/auth/password", "POST", { current_password: admin.data.password, new_password: "VlasnyiParol2026" });
  const view = (await session("/bootstrap")).data;
  assert.equal(view.university.name, "Інший університет");
  assert.deepEqual(
    view.users.map((user) => user.email),
    ["admin@other.edu.ua"],
  );
  for (const key of ["groups", "disciplines", "semesters", "grades", "lessons", "faculties", "departments", "audit_logs", "debts"])
    assert.equal(view[key].length, 0, key);
  // Чужі записи недосяжні навіть за відомим ідентифікатором.
  assert.equal((await session("/groups/1", "PATCH", { name: "Захоплено" })).status, 404);
  assert.equal((await session("/users/1", "PATCH", { full_name: "Захоплено" })).status, 404);
  assert.equal((await session("/users/1", "DELETE")).status, 404);
  assert.equal((await session("/admin/users/1/reserve-password", "POST")).status, 404);
  assert.deepEqual(
    (await session("/admin/login-events")).data.map((event) => event.email).filter((email) => email.endsWith("pnu.edu.ua")),
    [],
  );
  // Структура створюється в межах свого університету, ідентифікатори не перетинаються.
  const faculty = await session("/faculties", "POST", { name: "Факультет інформатики" });
  assert.equal(faculty.status, 201);
  const department = await session("/departments", "POST", { name: "Кафедра програмування", faculty: "Факультет інформатики" });
  assert.equal(department.status, 201);
  const group = await session("/groups", "POST", {
    name: "ІПЗ-41",
    course: 4,
    admission_year: 2023,
    specialty: "Програмна інженерія",
    department_id: department.data.department_id,
  });
  assert.equal(group.status, 201);
  assert.equal(group.data.faculty, "Факультет інформатики");
  assert.ok(group.data.group_id > 2);
  assert.equal(
    (
      await session("/users", "POST", {
        full_name: "Сторонній домен",
        email: "x@pnu.edu.ua",
        roles: ["teacher"],
        faculty: "Факультет інформатики",
      })
    ).status,
    422,
  );
  const demo = api.client((await anonymous("/auth/login", "POST", { email: "demo10@pnu.edu.ua", password: "Demo2026!" })).data.token);
  const own = (await demo("/bootstrap")).data;
  assert.equal(own.groups.length, 2);
  assert.ok(!own.users.some((user) => user.email.endsWith("other.edu.ua")));
  // Вимкнення університету закриває доступ його користувачам.
  assert.equal((await call(`/developer/universities/${universityId}`, "PATCH", { status: "inactive" })).status, 200);
  assert.equal((await session("/bootstrap")).status, 401);
  assert.equal((await anonymous("/auth/login", "POST", { email: "admin@other.edu.ua", password: "VlasnyiParol2026" })).status, 401);
});

test("Роль адміністратора видає та забирає розробник; останнього забрати не можна", async () => {
  const { call } = await developerClient();
  assert.equal((await call("/developer/users/10/revoke-admin", "POST")).status, 409);
  assert.equal((await call("/developer/users/7/grant-admin", "POST")).status, 200);
  assert.equal((await call("/developer/users/10/revoke-admin", "POST")).status, 200);
  assert.deepEqual((await pool.query("SELECT status FROM users WHERE user_id = 10")).rows, [{ status: "inactive" }]);
  const data = await call("/developer/universities/1");
  assert.equal(data.status, 200);
  assert.ok(data.data.grades.length > 0 && data.data.logins.length >= 0);
  assert.ok(!JSON.stringify(data.data).includes("password_hash"));
  const audit = await call("/developer/audit");
  assert.ok(audit.data.some((entry) => entry.action === "admin.revoke"));
  assert.ok(clientFor);
});
