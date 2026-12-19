import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import jwt from "jsonwebtoken";
import { config } from "../src/config/index.js";
import { stream } from "../src/controllers/notificationController.js";
import { createMemoryBus, sessionChannel, signalSessionChange } from "../src/services/notificationBus.js";
import { createContext } from "../src/services/domainContext.js";
import { buildBootstrap } from "../src/services/bootstrapService.js";
import { saveDirectoryRecord } from "../src/services/directoryService.js";
import { createOffering, reviewElectiveRequest, saveSubgroups } from "../src/services/electiveService.js";
import { createLesson, saveLessonBulk, saveWeightScheme, updateAttendance, updateLesson } from "../src/services/journalService.js";
import { lessonTypes } from "../../shared/academic.mjs";
import { scoreBreakdown } from "../../shared/grading.mjs";
import { updateDebt } from "../src/services/debtService.js";
import { importStudents, parseCsv } from "../src/services/importService.js";
import { seed } from "../src/seed/data.js";

function context(db, userId, today = "2026-11-09", extra = {}) {
  const actor = db.users.find((user) => user.user_id === userId);
  return { ...createContext(db, { actor, currentDate: () => today }), req: {}, body: {}, ...extra };
}
const forbidden = (status, message) => (error) => error.status === status && message.test(error.message);

test("Межі семестру враховують дати занять, перший семестр стає поточним", () => {
  const db = seed();
  const edit = context(db, 10, undefined, {
    resource: "semesters", recordId: 1, req: { method: "PATCH" }, body: { start_date: "2026-11-01" },
  });
  assert.throws(() => saveDirectoryRecord(edit), forbidden(409, /Занять поза новими межами/));
  const empty = seed();
  empty.semesters = [];
  const term = (body) => saveDirectoryRecord(context(empty, 10, undefined, { resource: "semesters", req: { method: "POST" }, body })).data;
  assert.equal(term({ academic_year: "2026/2027", term_number: 1, start_date: "2026-09-01", end_date: "2026-12-31" }).is_current, true);
  assert.equal(term({ academic_year: "2026/2027", term_number: 2, start_date: "2027-02-01", end_date: "2027-06-30", is_current: true }).is_current, true);
  assert.deepEqual(empty.semesters.map((item) => item.is_current), [false, true]);
});

test("Пропозиція створюється на наступний семестр із записом до початку занять", () => {
  const db = seed();
  db.elective_offerings = [];
  const body = { discipline_id: 5, semester_id: 1, department_ids: [1], courses: [4], enrollment_start: "2026-11-01", enrollment_deadline: "2026-12-01" };
  assert.throws(() => createOffering(context(db, 11, undefined, { body })), forbidden(422, /наступний семестр/));
  body.semester_id = 2;
  body.enrollment_deadline = db.semesters[1].start_date;
  assert.throws(() => createOffering(context(db, 11, undefined, { body })), forbidden(422, /до початку занять/));
  body.enrollment_deadline = "2026-12-01";
  assert.equal(createOffering(context(db, 11, undefined, { body })).status, 201);
});

test("Кредити вибіркових враховують різні семестри й відхилені заявки не займають ліміт", () => {
  const db = seed();
  db.elective_enrollments = [
    { student_id: 1, discipline_id: 5, semester_id: 1, status: "approved", catalog: 2 },
    { student_id: 1, discipline_id: 5, semester_id: 2, status: "pending", catalog: 2 },
    { student_id: 1, discipline_id: 6, semester_id: 2, status: "rejected", catalog: 1 },
  ];
  assert.deepEqual(context(db, 1).electiveUsage(1), { total: 2, catalog1_credits: 0, catalog2_credits: 6 });
  assert.equal(context(db, 1).electiveUsage(1, 2).total, 1);
});

test("Підгрупи не дублюються і записи відвідуваності захищені", () => {
  const db = seed();
  db.elective_enrollments = [1, 2].map((studentId) => ({
    enrollment_id: studentId, student_id: studentId, offering_id: 1, semester_id: 2, discipline_id: 5, catalog: 2, status: "approved",
  }));
  const save = (subgroups) => saveSubgroups(context(db, 11, "2027-03-01", { recordId: 1, body: { subgroups } }));
  const groups = [{ name: "Перша", teacher_id: 7, student_ids: [1] }, { name: "Друга", teacher_id: 7, student_ids: [2] }];
  const [first, second] = save(groups).data;
  assert.throws(() => save(groups.map((item) => ({ ...item, assignment_id: first.assignment_id }))), forbidden(422, /лише один раз/));
  db.lessons.push({ lesson_id: 999, assignment_id: first.assignment_id, lesson_date: "2027-03-01", max_score: 100 });
  db.attendance.push({ lesson_id: 999, student_id: 1, status: "present" });
  assert.throws(() => save([
    { ...groups[0], assignment_id: first.assignment_id, student_ids: [2] },
    { ...groups[1], assignment_id: second.assignment_id, student_ids: [1] },
  ]), forbidden(409, /має записи/));
  assert.ok(db.attendance.some((item) => item.lesson_id === 999 && item.student_id === 1 && item.status === "present"));
});

test("Повторне погодження після формування відкриває розподіл, пізнє зарахування враховує дати", () => {
  const db = seed();
  db.elective_enrollments = [1, 2].map((studentId) => ({
    enrollment_id: studentId, student_id: studentId, offering_id: 1, semester_id: 2, discipline_id: 5, catalog: 2,
    status: studentId === 1 ? "approved" : "rejected",
  }));
  const group = { name: "Підгрупа", teacher_id: 7, student_ids: [1] };
  const save = (plan, today) => saveSubgroups(context(db, 11, today, { recordId: 1, body: { subgroups: [plan] } })).data[0];
  const { assignment_id } = save(group, "2026-12-16");
  const review = (recordId, status) => reviewElectiveRequest(context(db, 11, "2027-03-02", { recordId, body: { status } }));
  assert.throws(() => review(1, "rejected"), forbidden(409, /Після розподілу/));
  assert.equal(review(2, "approved").data.status, "approved");
  assert.ok(buildBootstrap(context(db, 11, "2027-03-02")).data.formation[1].some((row) => row.student_id === 2));
  db.lessons.push(
    { lesson_id: 998, assignment_id, lesson_date: "2027-03-01", max_score: 100 },
    { lesson_id: 999, assignment_id, lesson_date: "2027-03-03", max_score: 100 },
  );
  const assignment = save({ ...group, assignment_id, student_ids: [1, 2] }, "2027-03-02");
  assert.equal(assignment.learning_from[2], "2027-03-02");
  assert.deepEqual(db.attendance.filter((record) => record.student_id === 2 && record.lesson_id >= 998).map((record) => record.lesson_id), [999]);
  assert.deepEqual(buildBootstrap(context(db, 2, "2027-03-02")).data.lessons.filter((lesson) => lesson.assignment_id === assignment_id).map((lesson) => lesson.lesson_id), [999]);
});

test("Оцінки списком валідуються перед груповою відміткою; зміна шкали підтверджується", () => {
  const db = seed();
  const grade = db.grades[0];
  const lesson = db.lessons.find((item) => item.lesson_id === grade.lesson_id);
  const before = structuredClone(db.attendance);
  const action = (body) => context(db, 7, undefined, { recordId: lesson.lesson_id, body });
  const item = { student_id: grade.student_id, value: grade.value };
  assert.throws(() => saveLessonBulk(action({ grades: [null], attendance: "present" })), forbidden(422, /Рядок 1/));
  assert.throws(() => saveLessonBulk(action({ grades: [item, item] })), forbidden(422, /Рядок 2/));
  assert.deepEqual(db.attendance, before);
  const change = { lesson_type: lesson.lesson_type === "Лекція" ? "Семінар" : "Лекція" };
  assert.throws(() => updateLesson(action(change)), forbidden(422, /причину/));
  assert.throws(() => updateLesson(action({ ...change, reason: "Уточнили тип" })), forbidden(409, /Підтвердьте/));
  assert.equal(updateLesson(action({ ...change, reason: "Уточнили тип", confirm_scoring: true })).status, 200);
  assert.match(db.audit_logs.at(-1).detail, /Причина: Уточнили тип/);
});

test("Подія відкликання сеансу закриває потік без очікування heartbeat", async () => {
  const bus = createMemoryBus();
  let allowed = true;
  const records = [];
  const response = new EventEmitter();
  Object.assign(response, {
    set() {}, flushHeaders() {},
    write(value) { records.push(value); },
    end() { this.writableEnded = true; this.emit("close"); },
  });
  const pool = { async query() { return { rows: allowed ? [{ user_id: 1, role: "student" }] : [] }; } };
  const token = jwt.sign({ jti: "test-session" }, config.jwtSecret, { algorithm: "HS256" });
  await stream({ auth: { userId: 1, universityId: 1 }, app: { locals: { deps: { bus, pool } } }, token }, response);
  try {
    assert.match(records[0], /event: ready/);
    allowed = false;
    signalSessionChange(bus, sessionChannel(1));
    await new Promise(setImmediate);
    assert.match(records.at(-1), /event: session-ended/);
    assert.equal(response.writableEnded, true);
  } finally {
    if (!response.writableEnded) response.end();
  }
});

test("CSV зберігає фізичні номери записів із переносами та відхиляє незакриті лапки", () => {
  const input = 'ПІБ;пошта;група\r\n"Ім’я; прізвище\r\n(примітка)";demo@pnu.edu.ua;ІПЗ-41\r\nІм’я;demo2@pnu.edu.ua;"ІПЗ-41';
  const rows = parseCsv(input);
  assert.deepEqual(rows.map((row) => row.line), [2, 4]);
  assert.equal(rows[0].cells[0], "Ім’я; прізвище\n(примітка)");
  assert.match(rows[1].error, /лапки/);
  assert.deepEqual(parseCsv('"Петренко, Іван",a@pnu.edu.ua,ІПЗ-41'), [{ line: 1, cells: ["Петренко, Іван", "a@pnu.edu.ua", "ІПЗ-41"] }]);
});

test("Переведення між групами одного потоку зберігає оцінки й історичну відвідуваність", () => {
  const db = seed();
  const assignment = db.teaching_assignments.find((item) => item.stream_id);
  const grade = db.grades.find((item) => item.student_id === 1 && db.lessons.some((lesson) => lesson.assignment_id === assignment.assignment_id && lesson.lesson_id === item.lesson_id));
  const lesson = db.lessons.find((item) => item.lesson_id === grade.lesson_id);
  lesson.group_id = 1;
  const record = db.attendance.find((item) => item.student_id === 1 && item.lesson_id === lesson.lesson_id);
  record.status = "present";
  const before = scoreBreakdown(db, assignment, 1).gradedCount;
  const change = context(db, 10, undefined, {
    resource: "users", recordId: 1, req: { method: "PATCH" }, body: { group_id: 2 }, effects: [], sessionChanges: new Set(),
  });
  assert.equal(saveDirectoryRecord(change).status, 200);
  const journal = buildBootstrap(context(db, 1)).data;
  assert.ok(journal.grades.some((item) => item.grade_id === grade.grade_id));
  assert.ok(journal.attendance.some((item) => item.attendance_id === record.attendance_id && item.status === "present"));
  assert.equal(scoreBreakdown(db, assignment, 1).gradedCount, before);
  assert.throws(() => updateAttendance(context(db, 7, undefined, {
    recordId: record.attendance_id, body: { status: "absent", reason: "поважна" },
  })), forbidden(409, /чинним учасником/));
});

test("Історичні ваги й екзамен залишаються керованими деканатом після завершення семестру", () => {
  const db = seed();
  const today = "2027-01-10";
  const weights = Object.fromEntries(lessonTypes.map((type) => [type, type === "Екзамен" ? 100 : 0]));
  const body = { discipline_id: 1, semester_id: 1, course: 4, weights };
  assert.throws(() => saveWeightScheme(context(db, 7, today, { body })), forbidden(409, /Семестр завершено/));
  assert.throws(() => saveWeightScheme(context(db, 11, today, { body })), forbidden(422, /причину/));
  assert.equal(saveWeightScheme(context(db, 11, today, { body: { ...body, reason: "Відновлення налаштувань" } })).status, 200);
  const runtime = context(db, 11, today);
  runtime.reconcileDebts();
  const debt = db.debts.find((item) => item.student_id === 1 && item.discipline_id === 1);
  assert.match(debt.reason, /обов’язкового екзамену/);
  assert.throws(() => updateDebt(context(db, 11, today, { recordId: debt.debt_id, body: { status: "cancelled", reason: "Помилковий запис" } })), forbidden(422, /закрити/));
  runtime.reconcileDebts();
  assert.deepEqual(db.debts.filter((item) => item.student_id === 1 && item.discipline_id === 1).map((item) => item.status), ["open"]);
  const exam = { assignment_id: 1, lesson_type: "Екзамен", lesson_date: "2026-12-31", topic: "Підсумковий екзамен", reason: "Відновлення заняття" };
  assert.equal(createLesson(context(db, 11, today, { body: { ...exam, group_id: 1 } })).status, 201);
  assert.equal(createLesson(context(db, 11, today, { body: { ...exam, group_id: 2 } })).status, 201);
  assert.throws(() => createLesson(context(db, 11, today, { body: { ...exam, group_id: 1 } })), forbidden(409, /вже існує/));
});

test("CSV дає однакові помилки для попередньої перевірки та імпорту", () => {
  const db = seed();
  const group = db.groups[0];
  const csv = `ПІБ;пошта;група\n\nНовий студент;новий@example.org;${group.name}\nДругий студент;second@pnu.edu.ua;${group.name}`;
  const run = (dry_run) => importStudents(context(structuredClone(db), 10, undefined, { body: { csv, dry_run }, sessionChanges: new Set() }));
  const preview = run(true);
  const commit = run(false);
  assert.equal(preview.status, 200);
  assert.equal(commit.status, 422);
  assert.equal(preview.rollback, true);
  assert.equal(commit.rollback, true);
  assert.deepEqual(preview.data.rows, commit.data.rows);
  assert.deepEqual(commit.data.rows.map((row) => [row.line, row.status]), [[3, "error"], [4, "ok"]]);
});
