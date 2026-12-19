// Вибіркові дисципліни: пропозиції кафедрам і курсам, автоматичні каталоги, формування підгруп.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { freshClient, pool, closeTests } from "./helpers.mjs";
import { lessonTypes } from "../src/domain/academic.js";

after(closeTests);
const FMI = "Факультет математики та інформатики";
const labOnly = Object.fromEntries(lessonTypes.map((type) => [type, type === "Лабораторна робота" ? 100 : 0]));
const rows = async (sql, params) => (await pool.query(sql, params)).rows;
const offeringOf = (data, disciplineId) => data.elective_offerings.find((item) => item.discipline_id === disciplineId);

async function apply(call, student, disciplineId) {
  return call("/elective_enrollments", "POST", { discipline_id: disciplineId, semester_id: 2 }, student);
}
const approve = (call, enrollment, dean = 11) =>
  call(`/elective_enrollments/${enrollment.data.enrollment_id}`, "PATCH", { status: "approved" }, dean);

test("Каталог визначається відносно кафедри групи, ліміти рахуються за ним", async () => {
  const call = await freshClient();
  const own = await call(
    "/disciplines",
    "POST",
    {
      name: "Профільна вибіркова",
      credits: 3,
      semester_number: 8,
      is_elective: true,
      department_id: 1,
      status: "active",
      offering: { semester_id: 2, department_ids: [1], courses: [4], enrollment_start: "2026-09-15", enrollment_deadline: "2026-12-15" },
    },
    10,
  );
  assert.equal(own.status, 201);
  const boot = (await call("/bootstrap")).data;
  assert.deepEqual(boot.my_elective_limits, { catalog1_credits: 9, catalog2_credits: 12, max_disciplines: 10, max_disciplines_per_semester: 10 });
  assert.equal(offeringOf(boot, 5).catalog, 2);
  assert.equal(offeringOf(boot, 6).catalog, 1);
  assert.equal(offeringOf(boot, own.data.discipline_id).catalog, 3);
  const limits = { group_id: 1, catalog1_credits: 2, catalog2_credits: 12, max_disciplines: 1 };
  assert.equal((await call("/elective_limits", "POST", limits, 1)).status, 403);
  assert.equal((await call("/elective_limits", "POST", { ...limits, max_disciplines: 2.5 }, 11)).status, 422);
  assert.equal((await call("/elective_limits", "POST", limits, 11)).status, 200);
  assert.equal((await apply(call, 1, 6)).status, 409, "ліміт кредитів 1 каталогу");
  const second = await apply(call, 1, 5);
  assert.equal(second.status, 201);
  assert.equal(second.data.catalog, 2);
  assert.equal((await apply(call, 1, own.data.discipline_id)).status, 409, "загальний ліміт");
  await call("/elective_limits", "POST", { ...limits, max_disciplines: 3, max_disciplines_per_semester: 1 }, 11);
  const semesterBlocked = await apply(call, 1, own.data.discipline_id);
  assert.equal(semesterBlocked.status, 409);
  assert.match(semesterBlocked.data.message, /на цей семестр/);
  const usage = (await call("/bootstrap")).data;
  assert.equal(usage.elective_usage.catalog2_credits, 3);
  assert.equal(usage.elective_semester_usage[2], 1);
});

test("Вибіркову бачать і обирають лише кафедри та курси, яким її запропоновано", async () => {
  const call = await freshClient();
  await call(
    "/groups",
    "POST",
    {
      name: "ЕК-41",
      course: 4,
      admission_year: 2023,
      specialty: "Економіка",
      department_id: 3,
    },
    10,
  );
  const student = await call(
    "/users",
    "POST",
    { full_name: "Студент Економіки", email: "econ@pnu.edu.ua", roles: ["student"], group_id: 3 },
    10,
  );
  const id = student.data.user_id;
  assert.equal((await call("/bootstrap", "GET", null, id)).data.elective_offerings.length, 0);
  assert.equal((await apply(call, id, 5)).status, 422);
  assert.equal((await call("/elective_offerings/1", "PATCH", { department_ids: [1, 3] }, 11)).status, 200);
  const seen = (await call("/bootstrap", "GET", null, id)).data;
  assert.equal(offeringOf(seen, 5).catalog, 1, "для іншого факультету дисципліна непрофільна");
  assert.equal((await apply(call, id, 5)).status, 201);
  assert.equal((await call("/elective_offerings/1", "PATCH", { courses: [3] }, 11)).status, 200);
  assert.equal((await apply(call, 1, 5)).status, 422);
  assert.equal((await call("/elective_offerings/2", "PATCH", { courses: [3] }, 11)).status, 403, "чужа кафедра");
});

test("Декан факультету дисципліни формує підгрупи зі студентів різних факультетів і курсів", async () => {
  let today = "2026-11-09";
  const call = await freshClient({ today: () => today });
  await call("/groups", "POST", { name: "ЕК-31", course: 3, admission_year: 2024, specialty: "Економіка", department_id: 3 }, 10);
  const econ = (
    await call("/users", "POST", { full_name: "Студент Економіки", email: "econ@pnu.edu.ua", roles: ["student"], group_id: 3 }, 10)
  ).data.user_id;
  const econDean = (
    await call(
      "/users",
      "POST",
      { full_name: "Декан Економіки", email: "dean.econ@pnu.edu.ua", roles: ["dean"], faculty: "Економічний факультет" },
      10,
    )
  ).data.user_id;
  await call("/elective_offerings/1", "PATCH", { department_ids: [1, 3], courses: [3, 4] }, 11);
  const mine = await apply(call, 1, 5);
  const foreign = await apply(call, econ, 5);
  const second = await apply(call, 4, 5);
  assert.equal(foreign.status, 201);
  const plan = (subgroups, dean = 11) => call("/elective_offerings/1/subgroups", "POST", { subgroups }, dean);
  const all = [
    { name: "Підгрупа 1", teacher_id: 7, student_ids: [1, econ] },
    { name: "Підгрупа 2", teacher_id: 7, student_ids: [4] },
  ];
  assert.equal((await plan(all)).status, 409, "запис ще триває");
  today = "2026-12-16";
  assert.equal((await plan(all)).status, 409, "є заявки без рішення");
  await approve(call, mine);
  await approve(call, second);
  assert.equal((await approve(call, foreign)).status, 403, "заявку чужого факультету погоджує його декан");
  assert.equal((await approve(call, foreign, econDean)).status, 200);
  assert.equal((await rows("SELECT 1 FROM teaching_assignments WHERE offering_id = 1")).length, 0);
  assert.equal((await plan(all, econDean)).status, 403);
  assert.equal((await plan(all, 10)).status, 403);
  assert.equal((await plan([all[0]])).status, 422, "не всі розподілені");
  assert.equal((await plan([all[0], { ...all[1], student_ids: [4, 1] }])).status, 422);
  const saved = await plan(all);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.length, 2);
  const [first, other] = saved.data;
  assert.deepEqual(first.roster_group_ids.sort(), [1, 3]);
  assert.equal(first.course_at_assignment, 3);
  const duplicate = await plan(all.map((item) => ({ ...item, assignment_id: first.assignment_id })));
  assert.equal(duplicate.status, 422);
  assert.match(duplicate.data.message, /лише один раз/);
  const reconsidered = await call(`/elective_enrollments/${mine.data.enrollment_id}`, "PATCH", { status: "rejected" }, 11);
  assert.equal(reconsidered.status, 409);

  today = "2027-03-01";
  const lesson = await call(
    "/lessons",
    "POST",
    { assignment_id: first.assignment_id, lesson_date: "2027-03-01", lesson_type: "Лабораторна робота", topic: "Перше заняття" },
    7,
  );
  assert.equal(lesson.status, 201);
  assert.equal((await rows("SELECT 1 FROM attendance WHERE lesson_id = $1", [lesson.data.lesson_id])).length, 2);
  assert.equal((await call("/grades", "POST", { student_id: econ, lesson_id: lesson.data.lesson_id, value: 77 }, 7)).status, 201);
  assert.equal((await call("/grades", "POST", { student_id: 4, lesson_id: lesson.data.lesson_id, value: 77 }, 7)).status, 422);
  // Ваги кожної підгрупи окремі.
  assert.equal((await call("/weight_schemes", "POST", { assignment_id: first.assignment_id, weights: labOnly }, 7)).status, 200);
  const stored = await rows("SELECT assignment_id FROM weight_schemes");
  assert.deepEqual(stored, [{ assignment_id: first.assignment_id }]);
  const teacher = (await call("/bootstrap", "GET", null, 7)).data;
  assert.ok(teacher.weight_schemes.length === 1);
  assert.deepEqual(teacher.assignment_student_ids[first.assignment_id], [1, econ]);
  assert.deepEqual(teacher.elective_enrollments, [], "викладачу доступний склад підгрупи, а не самі заявки");

  // Обидва декани бачать результати своїх студентів.
  const owner = (await call("/bootstrap", "GET", null, 11)).data;
  assert.ok(owner.grades.some((grade) => grade.student_id === econ));
  assert.equal(owner.formation[1].length, 3);
  const guest = (await call("/bootstrap", "GET", null, econDean)).data;
  assert.ok(guest.teaching_assignments.some((item) => item.assignment_id === first.assignment_id));
  assert.ok(!guest.teaching_assignments.some((item) => item.assignment_id === other.assignment_id));
  assert.ok(guest.grades.every((grade) => grade.student_id === econ));
  assert.equal((await call("/bootstrap", "GET", null, econ)).data.grades.length, 1);

  // Студента з оцінкою не перемістити; без оцінки — можна.
  const moved = await plan([
    { ...all[0], assignment_id: first.assignment_id, student_ids: [1] },
    { ...all[1], assignment_id: other.assignment_id, student_ids: [4, econ] },
  ]);
  assert.equal(moved.status, 409);
  const swapped = await plan([
    { ...all[0], assignment_id: first.assignment_id, student_ids: [econ] },
    { ...all[1], assignment_id: other.assignment_id, student_ids: [4, 1] },
  ]);
  assert.equal(swapped.status, 200);
  assert.equal((await call("/elective_offerings/1/cancel", "POST", {}, 11)).status, 409);
});

test("Невідкрита дисципліна: заявки відхиляються, студенти отримують сповіщення", async () => {
  const call = await freshClient();
  await apply(call, 1, 5);
  assert.equal((await call("/elective_offerings/1/cancel", "POST", {}, 11)).status, 200);
  assert.deepEqual(await rows("SELECT status FROM elective_enrollments"), [{ status: "rejected" }]);
  assert.ok((await rows("SELECT 1 FROM notifications WHERE user_id = 1 AND message LIKE '%не відкрито%'")).length);
  assert.equal((await apply(call, 2, 5)).status, 422);
  assert.equal((await call("/bootstrap")).data.elective_usage.total, 0);
});

test("Вибіркові на наступний навчальний рік не заважають переведенню", async () => {
  let today = "2027-04-01";
  const call = await freshClient({ today: () => today });
  await pool.query("UPDATE groups SET program_years = 6");
  const semester = await call(
    "/semesters",
    "POST",
    { academic_year: "2027/2028", term_number: 1, start_date: "2027-09-01", end_date: "2027-12-31" },
    10,
  );
  const offering = await call(
    "/elective_offerings",
    "POST",
    {
      discipline_id: 5,
      semester_id: semester.data.semester_id,
      department_ids: [1],
      courses: [5],
      enrollment_start: "2027-04-01",
      enrollment_deadline: "2027-05-01",
    },
    11,
  );
  assert.equal(offering.status, 201);
  const request = await call("/elective_enrollments", "POST", { offering_id: offering.data.offering_id }, 1);
  assert.equal(request.status, 201);
  await approve(call, request);
  today = "2027-07-05";
  const formed = await call(
    `/elective_offerings/${offering.data.offering_id}/subgroups`,
    "POST",
    { subgroups: [{ name: "Підгрупа А", teacher_id: 7, student_ids: [1] }] },
    11,
  );
  assert.equal(formed.status, 200);
  assert.equal(formed.data[0].course_at_assignment, 5);
  const plan = (await call("/progression/preview", "POST", { group_ids: [1, 2] }, 10)).data;
  assert.deepEqual(plan.blockers, []);
  assert.equal((await call("/progression/apply", "POST", { group_ids: [1, 2], preview_key: plan.key }, 10)).status, 200);
});

test("Заняття редагується й видаляється, поки це не ламає оцінки; групові дії", async () => {
  const call = await freshClient();
  const created = await call(
    "/lessons",
    "POST",
    { assignment_id: 2, lesson_date: "2026-11-02", lesson_type: "Лекція", topic: "Чернетка" },
    7,
  );
  const id = created.data.lesson_id;
  assert.equal((await call(`/lessons/${id}`, "PATCH", { topic: "Нова тема", max_score: 10 }, 7)).status, 200);
  assert.equal((await call(`/lessons/${id}`, "PATCH", { topic: "Чужа" }, 11)).status, 403);
  const bulk = (body) => call(`/lessons/${id}/bulk`, "POST", body, 7);
  assert.equal(
    (
      await bulk({
        grades: [
          { student_id: 1, value: 9 },
          { student_id: 2, value: 99 },
        ],
      })
    ).status,
    422,
  );
  assert.equal((await rows("SELECT 1 FROM grades WHERE lesson_id = $1", [id])).length, 0, "усе або нічого");
  assert.equal((await bulk({ grades: [null] })).status, 422);
  assert.equal((await bulk({ grades: [{ student_id: 1, value: 9 }, { student_id: 1, value: 8 }] })).status, 422);
  const saved = await bulk({
    attendance: "present",
    grades: [
      { student_id: 1, value: 9 },
      { student_id: 2, value: 7 },
    ],
  });
  assert.deepEqual(saved.data, { attendance: 3, grades: 2 });
  assert.equal((await bulk({ grades: [{ student_id: 1, value: 8 }] })).status, 422, "зміна без причини");
  assert.equal((await bulk({ grades: [{ student_id: 1, value: 8 }], reason: "Виправлення списком" })).status, 200);
  assert.equal((await call(`/lessons/${id}`, "PATCH", { max_score: 5 }, 7)).status, 409);
  assert.equal((await call(`/lessons/${id}`, "PATCH", { max_score: 20 }, 7)).status, 422);
  assert.equal((await call(`/lessons/${id}`, "PATCH", { max_score: 20, reason: "Зміна шкали" }, 7)).status, 409);
  assert.equal((await call(`/lessons/${id}`, "PATCH", { max_score: 20, reason: "Зміна шкали", confirm_scoring: true }, 7)).status, 200);
  assert.equal((await call(`/lessons/${id}`, "DELETE", undefined, 7)).status, 409);
  const empty = await call("/lessons", "POST", { assignment_id: 2, lesson_date: "2026-11-03", lesson_type: "Лекція", topic: "Зайве" }, 7);
  assert.equal((await call(`/lessons/${empty.data.lesson_id}`, "DELETE", undefined, 7)).status, 200);
  assert.equal((await rows("SELECT 1 FROM attendance WHERE lesson_id = $1", [empty.data.lesson_id])).length, 0);
});

test("Призначення: нове для наявної дисципліни, заміна викладача, видалення порожнього", async () => {
  const call = await freshClient();
  const teacher = (
    await call("/users", "POST", { full_name: "Другий Викладач", email: "t2@pnu.edu.ua", roles: ["teacher"], faculty: FMI }, 10)
  ).data.user_id;
  const body = { discipline_id: 2, teacher_id: teacher, semester_id: 1, target_type: "group", group_id: 2 };
  assert.equal((await call("/assignments", "POST", { ...body, group_id: 1 }, 10)).status, 409);
  assert.equal((await call("/assignments", "POST", body, 7)).status, 403);
  assert.equal((await call("/assignments", "POST", { ...body, discipline_id: 5 }, 10)).status, 409);
  const created = await call("/assignments", "POST", body, 11);
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.roster_student_ids, [4, 5]);
  assert.equal((await call("/assignments/1", "PATCH", { teacher_id: teacher }, 11)).status, 200);
  assert.equal((await rows("SELECT teacher_id FROM teaching_assignments WHERE assignment_id = 1"))[0].teacher_id, teacher);
  assert.equal((await call("/assignments/1", "DELETE", undefined, 10)).status, 409);
  assert.equal((await call(`/assignments/${created.data.assignment_id}`, "DELETE", undefined, 10)).status, 200);
});
