// Правила доступу, академічні обмеження та надійність.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { freshClient, freshApi, pool, baseUrl, closeTests } from "./helpers.mjs";
import { parseCsv } from "../src/services/importService.js";
import { lessonTypes } from "../src/domain/academic.js";

after(closeTests);

const weights = (values) => Object.fromEntries(lessonTypes.map((type) => [type, values[type] || 0]));
const labOnly = weights({ "Лабораторна робота": 100 });
const rows = async (sql, params) => (await pool.query(sql, params)).rows;
const login = (call, n, password = "Demo2026!") => call("/auth/login", "POST", { email: `demo${n}@pnu.edu.ua`, password });
const newGroup = (extra = {}) => ({
  name: "СТ-11",
  course: 1,
  admission_year: 2026,
  specialty: "Тестова",
  faculty: "Факультет математики та інформатики",
  ...extra,
});

test("Декан не змінює адміністраторів і деканів; роль адміністратора через сайт не видається", async () => {
  const call = await freshClient();
  assert.equal((await call("/users/10", "PATCH", { roles: ["teacher"] }, 11)).status, 403);
  assert.equal((await call("/users/11", "PATCH", { full_name: "Інше ім’я" }, 11)).status, 403);
  assert.equal((await call("/users/10", "PATCH", { roles: ["teacher"] }, 10)).status, 403);
  assert.equal((await call("/users/7", "PATCH", { roles: ["teacher", "curator", "admin"] }, 10)).status, 403);
  assert.equal(
    (
      await call(
        "/users",
        "POST",
        { full_name: "Новий Адмін", email: "a2@pnu.edu.ua", roles: ["admin"], faculty: "Факультет математики та інформатики" },
        10,
      )
    ).status,
    403,
  );
  assert.equal((await call("/users/10", "PATCH", { full_name: "Головний адміністратор" }, 10)).status, 200);
});

test("Статус групи чи потоку не змінюється запитом, дисципліні дозволено лише два статуси", async () => {
  const call = await freshClient();
  assert.equal((await call("/groups/2", "PATCH", { status: "graduated" }, 11)).status, 200);
  assert.equal((await rows("SELECT status FROM groups WHERE group_id = 2"))[0].status, "active");
  assert.equal((await call("/disciplines/1", "PATCH", { status: "archived" }, 10)).status, 422);
});

test("Деактивований випускник лишається без доступу", async () => {
  const call = await freshClient({ today: "2027-07-05" });
  await call("/users/2", "PATCH", { status: "inactive" }, 10);
  const plan = (await call("/graduations/preview", "POST", { group_ids: [1, 2] }, 10)).data;
  assert.equal((await call("/graduations/apply", "POST", { group_ids: [1, 2], preview_key: plan.key }, 10)).status, 200);
  assert.deepEqual((await rows("SELECT status, student_status FROM users WHERE user_id = 2"))[0], {
    status: "inactive",
    student_status: "graduated",
  });
  assert.equal((await login(call, 2)).status, 401);
});

test("З тимчасовим паролем доступна лише зміна пароля", async () => {
  const api = await freshApi({ allowDemoHeader: false });
  const anonymous = api.client();
  const admin = api.client((await login(anonymous, 10)).data.token);
  const temporary = (await admin("/admin/users/1/reserve-password", "POST")).data.password;
  const session = api.client((await login(anonymous, 1, temporary)).data.token);
  assert.equal((await session("/bootstrap")).status, 403);
  assert.equal((await session("/auth/security")).status, 200);
  assert.equal((await session("/auth/password", "POST", { current_password: temporary, new_password: "NovyyParol2026" })).status, 200);
  assert.equal((await session("/bootstrap")).status, 200);
});

test("Паралельні невдалі спроби блокують обліковий запис", async () => {
  const api = await freshApi({ allowDemoHeader: false });
  const call = api.client();
  const results = await Promise.all(Array.from({ length: 20 }, () => login(call, 1, "wrong-password-1")));
  assert.equal(results.filter((item) => item.status === 401).length, 5);
  assert.equal(results.filter((item) => item.status === 429).length, 15);
  assert.equal((await login(call, 1)).status, 429);
});

test("Деактивація закриває всі адреси та потік сповіщень", async () => {
  const api = await freshApi({ allowDemoHeader: false });
  const anonymous = api.client();
  const student = (await login(anonymous, 3)).data.token;
  const controller = new AbortController();
  const stream = await fetch(baseUrl + "/api/notifications/stream", {
    headers: { authorization: `Bearer ${student}` },
    signal: controller.signal,
  });
  const reader = stream.body.getReader();
  await reader.read();
  const teacher = api.client((await login(anonymous, 7)).data.token);
  const admin = api.client((await login(anonymous, 10)).data.token);
  assert.equal((await admin("/users/3", "PATCH", { status: "inactive" })).status, 200);
  for (const path of ["/bootstrap", "/auth/security", "/notifications/unread"])
    assert.equal((await api.client(student)(path)).status, 401, path);
  assert.equal((await teacher("/grades", "POST", { lesson_id: 12, student_id: 3, value: 80 })).status, 422);
  let received = "";
  const timeout = setTimeout(() => controller.abort(), 3000);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    received += new TextDecoder().decode(value);
  }
  clearTimeout(timeout);
  assert.ok(received.includes("event: session-ended"));
  assert.ok(!received.includes("event: notification"));
});

test("Зміна пошти скидає прив’язку Google та сеанси", async () => {
  const api = await freshApi({ allowDemoHeader: false });
  const anonymous = api.client();
  const student = (await login(anonymous, 2)).data.token;
  await pool.query("UPDATE users SET google_sub = 'old-sub' WHERE user_id = 2");
  const admin = api.client((await login(anonymous, 10)).data.token);
  assert.equal((await admin("/users/2", "PATCH", { email: "new.mail@pnu.edu.ua" })).status, 200);
  assert.equal((await rows("SELECT google_sub FROM users WHERE user_id = 2"))[0].google_sub, null);
  assert.equal((await api.client(student)("/bootstrap")).status, 401);
});

test("Відсутні ваги завершеного семестру задає лише декан із причиною", async () => {
  const call = await freshClient({ today: "2027-01-05" });
  const body = { discipline_id: 2, semester_id: 1, course: 4, weights: labOnly };
  assert.equal((await call("/weight_schemes", "POST", body, 7)).status, 409);
  assert.equal((await call("/weight_schemes", "POST", body, 11)).status, 422);
  assert.equal((await call("/weight_schemes", "POST", { ...body, reason: "Викладач не встановив ваги" }, 11)).status, 200);
  assert.equal((await call("/weight_schemes", "POST", { ...body, reason: "Ще раз змінити" }, 11)).status, 409);
});

test("Переведений студент вибуває з журналів старої групи без боргів, оцінки зберігаються", async () => {
  let today = "2026-11-09";
  const call = await freshClient({ today: () => today });
  for (const discipline_id of [1, 2, 3, 4])
    await call("/weight_schemes", "POST", { discipline_id, semester_id: 1, course: 4, weights: labOnly }, 7);
  await pool.query("DELETE FROM grades WHERE student_id = 3 AND lesson_id <> 4");
  assert.equal((await call("/users/3", "PATCH", { group_id: 2 }, 10)).status, 200);
  const roster = await rows(
    "SELECT assignment_id, group_id, withdrawn_at IS NOT NULL AS out FROM assignment_roster WHERE student_id = 3 AND assignment_id <= 4 ORDER BY 1",
  );
  assert.deepEqual(
    roster.map((item) => [item.assignment_id, item.out]),
    [
      [1, false],
      [2, true],
      [3, true],
      [4, true],
    ],
  );
  const lesson = await call(
    "/lessons",
    "POST",
    { assignment_id: 2, lesson_date: "2026-11-09", lesson_type: "Лекція", topic: "Після переведення" },
    7,
  );
  assert.equal((await rows("SELECT 1 FROM attendance WHERE student_id = 3 AND lesson_id = $1", [lesson.data.lesson_id])).length, 0);
  assert.equal((await call("/grades", "POST", { student_id: 3, lesson_id: lesson.data.lesson_id, value: 60 }, 7)).status, 422);
  assert.ok((await call("/bootstrap", "GET", null, 3)).data.grades.some((grade) => grade.lesson_id === 4));
  today = "2027-01-05";
  await call("/bootstrap", "GET", null, 10);
  assert.deepEqual(await rows("SELECT discipline_id FROM debts WHERE student_id = 3 ORDER BY 1"), [{ discipline_id: 1 }]);
});

test("Переведення доступне лише після завершення 2-го семестру", async () => {
  const call = await freshClient();
  await pool.query("UPDATE groups SET program_years = 6");
  const plan = (await call("/progression/preview", "POST", { group_ids: [1, 2] }, 10)).data;
  assert.equal(plan.blockers.length, 1);
  assert.equal((await call("/progression/apply", "POST", { group_ids: [1, 2], preview_key: plan.key }, 10)).status, 409);
});

test("Семестри: перевірка дат, поточний семестр і підтвердження перед створенням боргів", async () => {
  const call = await freshClient({ today: "2026-11-09" });
  const semester = (extra) => ({ academic_year: "2027/2028", term_number: 1, start_date: "2027-09-01", end_date: "2027-12-31", ...extra });
  assert.equal((await call("/semesters", "POST", semester({ academic_year: "2027/2099" }), 10)).status, 422);
  assert.equal((await call("/semesters", "POST", semester({ start_date: "2027-01-01" }), 10)).status, 422);
  assert.equal((await call("/semesters/1", "PATCH", { is_current: false }, 10)).status, 409);
  assert.equal((await call("/semesters/2", "PATCH", { start_date: "2026-12-01" }, 10)).status, 409);
  await call(
    "/weight_schemes",
    "POST",
    { discipline_id: 2, semester_id: 1, course: 4, weights: weights({ "Лабораторна робота": 50, Реферат: 50 }) },
    7,
  );
  await pool.query("DELETE FROM grades WHERE student_id = 3");
  const refused = await call("/semesters/1", "PATCH", { end_date: "2026-11-01" }, 10);
  assert.equal(refused.status, 409);
  assert.equal(refused.data.confirm_required, true);
  assert.ok(refused.data.debts >= 1);
  assert.equal((await rows("SELECT 1 FROM debts")).length, 0);
  assert.equal((await call("/semesters/1", "PATCH", { end_date: "2026-11-01", confirm_debts: true }, 10)).status, 200);
  assert.equal((await rows("SELECT 1 FROM debts")).length, refused.data.debts);
});

test("Декан не може скасувати відкритий борг; деактивованим борги не створюються", async () => {
  const call = await freshClient({ today: "2027-01-05" });
  await pool.query("UPDATE users SET status = 'inactive' WHERE user_id = 2");
  await pool.query("DELETE FROM grades WHERE student_id IN (2, 3)");
  await call("/weight_schemes", "POST", { discipline_id: 2, semester_id: 1, course: 4, weights: labOnly, reason: "Відсутні ваги" }, 11);
  const debts = await rows("SELECT * FROM debts ORDER BY debt_id");
  assert.deepEqual(
    debts.map((item) => item.student_id),
    [3],
  );
  const id = debts[0].debt_id;
  assert.equal((await call(`/debts/${id}`, "PATCH", { deadline: "2027-01-02" }, 11)).status, 422);
  assert.equal((await call(`/debts/${id}`, "PATCH", { status: "cancelled" }, 11)).status, 422);
  assert.equal((await call(`/debts/${id}`, "PATCH", { status: "cancelled", reason: "Помилка в даті" }, 11)).status, 422);
  await call("/notifications/read-all", "POST", {}, 3);
  assert.deepEqual(await rows("SELECT status FROM debts"), [{ status: "open" }]);
});

test("Ролі та структура не змінюються, коли вже є журнали", async () => {
  const call = await freshClient();
  assert.equal((await call("/users/2", "PATCH", { roles: ["teacher"] }, 10)).status, 409);
  assert.equal((await call("/users/7", "PATCH", { roles: ["curator"], curated_group_ids: [1] }, 10)).status, 409);
  const toElective = { is_elective: true, catalog: 1, capacity: 25, enrollment_start: "2026-09-01", enrollment_deadline: "2026-12-01" };
  assert.equal((await call("/disciplines/2", "PATCH", toElective, 10)).status, 409);
  assert.equal((await call("/groups/1", "PATCH", { admission_year: 2020 }, 10)).status, 409);
});

test("Задовгі значення дають 422, а не 500", async () => {
  const call = await freshClient();
  const long = "А".repeat(201);
  assert.equal((await call("/users", "POST", { full_name: long, email: "x@pnu.edu.ua", roles: ["student"], group_id: 1 }, 10)).status, 422);
  assert.equal((await call("/groups", "POST", newGroup({ name: "Г".repeat(81) }), 10)).status, 422);
  assert.equal((await call("/groups", "POST", newGroup({ admission_year: 1990 }), 10)).status, 422);
  const dry = await call("/users/import", "POST", { csv: `${long};long@pnu.edu.ua;ІПЗ-41`, dry_run: true }, 10);
  assert.equal(dry.data.errors, 1);
  const lesson = { assignment_id: 1, lesson_date: "2026-11-09", lesson_type: "Лекція", topic: "Тема" };
  for (const group_id of [0, "abc"]) assert.equal((await call("/lessons", "POST", { ...lesson, group_id }, 7)).status, 422);
});

test("CSV: лапки, заголовок і справжні номери рядків", () => {
  assert.deepEqual(parseCsv('"Петренко, Іван",a@pnu.edu.ua,ІПЗ-41'), [{ line: 1, cells: ["Петренко, Іван", "a@pnu.edu.ua", "ІПЗ-41"] }]);
  assert.equal(parseCsv("Петренко Іван;bad.mail;ІПЗ-41").length, 1);
  assert.deepEqual(
    parseCsv("ПІБ;пошта;група\n\n\nСидоренко;o@pnu.edu.ua;ІПЗ-41").map((row) => row.line),
    [4],
  );
});
