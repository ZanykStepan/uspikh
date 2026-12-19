// Вибіркові дисципліни: пропозиції, заявки студентів, ліміти та формування підгруп.
import { EnrollmentLifecycle } from "../domain/states/enrollment.js";
import { enrollmentDeadline, lessonAppliesToStudent, nextTeachingSemester } from "../../../shared/academic.mjs";
import { isArchivedStudent } from "../domain/validators.js";

const OFFERINGS = "elective_offerings";

function offeringInput(c, discipline, body, current) {
  const { db, fail, isDate } = c;
  const semester = db.semesters.find((s) => s.semester_id === Number(current?.semester_id ?? body.semester_id));
  if (!semester) fail(422, "Оберіть семестр.");
  if (c.completed(semester.semester_id)) fail(409, "Семестр завершено.");
  if (!current && semester.semester_id !== nextTeachingSemester(db.semesters, c.currentDate())?.semester_id)
    fail(422, "Нові пропозиції створюються на найближчий наступний семестр.");
  const pick = (field) => (Object.hasOwn(body, field) ? body[field] : current?.[field]);
  const departments = [...new Set((Array.isArray(pick("department_ids")) ? pick("department_ids") : []).map(Number))];
  if (!departments.length || departments.some((id) => !db.departments.some((d) => d.department_id === id)))
    fail(422, "Оберіть хоча б одну кафедру, якій пропонується дисципліна.");
  const courses = [...new Set((Array.isArray(pick("courses")) ? pick("courses") : []).map(Number))].sort();
  if (!courses.length || courses.some((course) => !Number.isInteger(course) || course < 1 || course > 6))
    fail(422, "Оберіть курси від 1 до 6.");
  const start = pick("enrollment_start");
  const deadline = pick("enrollment_deadline");
  const limit = enrollmentDeadline(semester);
  // Зберігаємо можливість редагувати стару пропозицію з уже довшим періодом запису.
  const latest = current?.enrollment_deadline > limit ? current.enrollment_deadline : limit;
  if (!isDate(start) || !isDate(deadline) || start > deadline || deadline > latest)
    fail(422, "Запис має завершитися до початку занять. Для поточної пропозиції чинний термін можна лише скоротити.");
  return {
    discipline_id: discipline.discipline_id,
    semester_id: semester.semester_id,
    enrollment_start: start,
    enrollment_deadline: deadline,
    department_ids: departments,
    courses,
  };
}

function requireManager(c, discipline) {
  const { actor, fail, ownerFaculty } = c;
  if (actor.role === "admin") return;
  if (actor.role !== "dean" || ownerFaculty(discipline) !== actor.faculty)
    fail(403, "Пропозицією керує деканат факультету, кафедра якого викладає дисципліну.");
}

export function createOffering(c, input = c.body) {
  const { db, fail, id, audit, actor } = c;
  const discipline = db.disciplines.find((d) => d.discipline_id === Number(input.discipline_id));
  if (!discipline?.is_elective || discipline.status !== "active") fail(422, "Оберіть чинну вибіркову дисципліну.");
  if (!discipline.department_id) fail(422, "Спершу вкажіть кафедру, яка викладає дисципліну.");
  requireManager(c, discipline);
  const values = offeringInput(c, discipline, input);
  if (db[OFFERINGS].some((o) => o.discipline_id === values.discipline_id && o.semester_id === values.semester_id))
    fail(409, "Пропозиція цієї дисципліни на семестр уже є.");
  const row = { offering_id: id(OFFERINGS, "offering_id"), ...values, status: "open" };
  db[OFFERINGS].push(row);
  audit(actor, "elective.offering.create", `offering:${row.offering_id}`, discipline.name);
  return { status: 201, data: row };
}

function findOffering(c) {
  const row = c.db[OFFERINGS].find((o) => o.offering_id === c.recordId);
  if (!row) c.fail(404, "Пропозицію не знайдено.");
  const discipline = c.db.disciplines.find((d) => d.discipline_id === row.discipline_id);
  return { row, discipline };
}

export function updateOffering(c) {
  const { body, fail, audit, actor } = c;
  const { row, discipline } = findOffering(c);
  requireManager(c, discipline);
  if (row.status !== "open") fail(409, "Після формування підгруп пропозиція не змінюється.");
  Object.assign(row, offeringInput(c, discipline, body, row));
  audit(actor, "elective.offering.update", `offering:${row.offering_id}`, discipline.name);
  return { status: 200, data: row };
}

export function cancelOffering(c) {
  const { db, fail, audit, actor, events } = c;
  const { row, discipline } = findOffering(c);
  requireManager(c, discipline);
  if (row.status === "cancelled") fail(409, "Пропозицію вже скасовано.");
  const subgroups = db.teaching_assignments.filter((a) => a.offering_id === row.offering_id);
  if (subgroups.some((a) => db.lessons.some((l) => l.assignment_id === a.assignment_id)))
    fail(409, "У підгрупах уже є заняття: пропозицію не скасувати.");
  db.teaching_assignments = db.teaching_assignments.filter((a) => a.offering_id !== row.offering_id);
  for (const enrollment of db.elective_enrollments.filter((e) => e.offering_id === row.offering_id && e.status !== "rejected")) {
    enrollment.status = "rejected";
    events.publish({ type: "elective.offering.cancelled", actor, enrollment, discipline });
  }
  row.status = "cancelled";
  audit(actor, "elective.offering.cancel", `offering:${row.offering_id}`, discipline.name);
  return { status: 200, data: row };
}

export function applyForElective(c) {
  const { db, actor, body, currentDate, fail, id, events, electiveLimitsFor, electiveUsage, catalogFor, courseIn } = c;
  if (actor.role !== "student") fail(403, "Заявку подає студент.");
  const group = db.groups.find((item) => item.group_id === actor.group_id);
  if (isArchivedStudent(actor.student_status) || group?.status !== "active") fail(403, "Запис доступний лише студентам активних груп.");
  const offering = db[OFFERINGS].find((o) =>
    body.offering_id != null
      ? o.offering_id === Number(body.offering_id)
      : o.discipline_id === Number(body.discipline_id) && o.semester_id === Number(body.semester_id),
  );
  const discipline = db.disciplines.find((d) => d.discipline_id === offering?.discipline_id && d.status === "active");
  const semester = db.semesters.find((s) => s.semester_id === offering?.semester_id);
  const course = semester && courseIn(group, semester);
  if (
    !discipline ||
    offering.status !== "open" ||
    !offering.department_ids.includes(group.department_id) ||
    !offering.courses.includes(course)
  )
    fail(422, "Дисципліна не пропонується вашій групі в цьому семестрі.");
  if (currentDate() < offering.enrollment_start) fail(409, "Запис на дисципліну ще не розпочався.");
  if (currentDate() > offering.enrollment_deadline) fail(409, "Термін запису завершився.");
  const previous = db.elective_enrollments.find(
    (e) => e.student_id === actor.user_id && e.discipline_id === discipline.discipline_id && e.semester_id === semester.semester_id,
  );
  if (previous && !new EnrollmentLifecycle(previous).canReapply) fail(409, "Заявку вже подано.");
  const catalog = catalogFor(discipline, group);
  const limits = electiveLimitsFor(actor.group_id);
  const usage = electiveUsage(actor.user_id);
  if (usage.total >= limits.max_disciplines) fail(409, `Досягнуто загальний ліміт вибіркових дисциплін: ${limits.max_disciplines}.`);
  if (electiveUsage(actor.user_id, semester.semester_id).total >= limits.max_disciplines_per_semester)
    fail(409, `Досягнуто ліміт вибіркових дисциплін на цей семестр: ${limits.max_disciplines_per_semester}.`);
  for (const number of [1, 2]) {
    const key = `catalog${number}_credits`;
    if (catalog === number && usage[key] + discipline.credits > limits[key])
      fail(
        409,
        `Перевищено ліміт кредитів ${number} каталогу: використано ${usage[key]} із ${limits[key]}, а дисципліна має ${discipline.credits}.`,
      );
  }
  if (previous) db.elective_enrollments = db.elective_enrollments.filter((e) => e !== previous);
  const row = {
    enrollment_id: id("elective_enrollments", "enrollment_id"),
    student_id: actor.user_id,
    discipline_id: discipline.discipline_id,
    semester_id: semester.semester_id,
    offering_id: offering.offering_id,
    catalog,
    status: "pending",
    enrolled_at: new Date().toISOString(),
  };
  db.elective_enrollments.push(row);
  events.publish({ type: "elective.applied", actor, enrollment: row, discipline });
  return { status: 201, data: row };
}

export function cancelElectiveRequest(c) {
  const { db, actor, recordId, fail, events, userFaculty } = c;
  if (isArchivedStudent(actor.student_status)) fail(403, "Архівний профіль доступний лише для перегляду.");
  const row = db.elective_enrollments.find((x) => x.enrollment_id === recordId);
  if (!row) fail(404, "Заявку не знайдено.");
  if (userFaculty(db.users.find((u) => u.user_id === row.student_id)) !== actor.faculty) fail(403, "Заявка належить іншому факультету.");
  if (row.student_id !== actor.user_id) fail(403, "Можна скасувати лише власну заявку, що очікує розгляду.");
  new EnrollmentLifecycle(row).cancel();
  db.elective_enrollments = db.elective_enrollments.filter((x) => x.enrollment_id !== recordId);
  events.publish({ type: "elective.cancelled", actor, enrollmentId: recordId });
  return { status: 200, data: { message: "Заявку скасовано." } };
}

export function hasSubgroupRecords(db, assignment, studentId) {
  const lessonIds = new Set(db.lessons.filter((lesson) => lesson.assignment_id === assignment.assignment_id).map((lesson) => lesson.lesson_id));
  return db.grades.some((grade) => grade.student_id === studentId && lessonIds.has(grade.lesson_id))
    || db.grade_correction_requests.some((request) => request.student_id === studentId && lessonIds.has(request.lesson_id))
    || db.attendance.some((record) => record.student_id === studentId && lessonIds.has(record.lesson_id) && record.status !== "unmarked");
}

// Порожні позначки можна прибрати. Заповнені записи залишаються в журналі.
function removeFromSubgroup(c, assignment, studentId) {
  const { db, fail } = c;
  if (hasSubgroupRecords(db, assignment, studentId))
    fail(409, "Студент уже має записи в журналі підгрупи: вилучити або перемістити його не можна.");
  const lessonIds = new Set(db.lessons.filter((lesson) => lesson.assignment_id === assignment.assignment_id).map((lesson) => lesson.lesson_id));
  assignment.roster_student_ids = assignment.roster_student_ids.filter((item) => item !== studentId);
  delete assignment.student_group_ids[studentId];
  if (assignment.learning_from) delete assignment.learning_from[studentId];
  db.attendance = db.attendance.filter((a) => !(a.student_id === studentId && lessonIds.has(a.lesson_id)));
}

export function reviewElectiveRequest(c) {
  const { db, actor, body, recordId, fail, events, userFaculty, electiveLimitsFor, electiveUsage } = c;
  if (actor.role !== "dean") fail(403, "Недостатньо прав.");
  const row = db.elective_enrollments.find((x) => x.enrollment_id === recordId);
  if (!row) fail(404, "Заявку не знайдено.");
  if (userFaculty(db.users.find((u) => u.user_id === row.student_id)) !== actor.faculty) fail(403, "Заявка належить іншому факультету.");
  const offering = db[OFFERINGS].find((o) => o.offering_id === row.offering_id);
  if (offering?.status === "cancelled") fail(409, "Пропозицію скасовано.");
  if (c.completed(row.semester_id)) fail(409, "Семестр завершено.");
  if (offering?.status === "formed" && row.status === "approved" && body.status === "rejected")
    fail(409, "Після розподілу погоджену заявку не можна відхилити через список заявок.");
  const wasRejected = row.status === "rejected";
  const statusChanged = new EnrollmentLifecycle(row).review(body.status);
  if (row.status === "approved" && wasRejected) {
    // Повторне погодження відхиленої заявки знову займає ліміти студента.
    const limits = electiveLimitsFor(db.users.find((u) => u.user_id === row.student_id)?.group_id);
    const usage = electiveUsage(row.student_id);
    if (
      usage.total > limits.max_disciplines ||
      electiveUsage(row.student_id, row.semester_id).total > limits.max_disciplines_per_semester ||
      usage.catalog1_credits > limits.catalog1_credits ||
      usage.catalog2_credits > limits.catalog2_credits
    )
      fail(409, "Погодження перевищить ліміти вибіркових дисциплін студента.");
  }
  if (row.status === "rejected")
    for (const assignment of db.teaching_assignments.filter(
      (a) => a.offering_id === row.offering_id && a.roster_student_ids.includes(row.student_id),
    ))
      removeFromSubgroup(c, assignment, row.student_id);
  events.publish({
    type: "elective.reviewed",
    actor,
    enrollment: row,
    statusChanged,
    discipline: db.disciplines.find((item) => item.discipline_id === row.discipline_id),
  });
  return { status: 200, data: row };
}

// Зберігає повний склад підгруп пропозиції. Виконує декан факультету, кафедра якого викладає дисципліну.
export function saveSubgroups(c) {
  const { db, actor, body, fail, id, events, audit, currentDate, completed, courseIn, hasRole, ownerFaculty } = c;
  const { row: offering, discipline } = findOffering(c);
  if (actor.role !== "dean" || ownerFaculty(discipline) !== actor.faculty)
    fail(403, "Підгрупи формує декан факультету, кафедра якого викладає дисципліну.");
  if (offering.status === "cancelled") fail(409, "Пропозицію скасовано.");
  if (completed(offering.semester_id)) fail(409, "Семестр завершено.");
  if (currentDate() <= offering.enrollment_deadline) fail(409, "Підгрупи формуються після завершення запису.");
  const applications = db.elective_enrollments.filter((e) => e.offering_id === offering.offering_id);
  const pending = applications.filter((e) => e.status === "pending").length;
  if (pending) fail(409, `Є заявки без рішення деканатів: ${pending}.`);
  const approved = new Set(applications.filter((e) => e.status === "approved").map((e) => e.student_id));
  const plan = Array.isArray(body.subgroups) ? body.subgroups : [];
  if (!plan.length) fail(422, "Додайте хоча б одну підгрупу.");
  const placed = new Map();
  const names = new Set();
  const assignmentIds = new Set();
  const existing = db.teaching_assignments.filter((a) => a.offering_id === offering.offering_id);
  const targets = plan.map((item) => {
    if (!item || typeof item !== "object") fail(422, "Некоректний запис підгрупи.");
    const name = String(item.name || "").trim();
    if (name.length < 2 || name.length > 120 || names.has(name)) fail(422, "Кожна підгрупа має власну назву (2–120 символів).");
    names.add(name);
    const teacher = db.users.find((u) => u.user_id === Number(item.teacher_id) && hasRole(u, "teacher") && u.status === "active");
    if (!teacher) fail(422, `Оберіть викладача підгрупи «${name}».`);
    const students = [...new Set((Array.isArray(item.student_ids) ? item.student_ids : []).map(Number))];
    if (!students.length) fail(422, `У підгрупі «${name}» немає студентів.`);
    for (const studentId of students) {
      const student = db.users.find((u) => u.user_id === studentId);
      if (!student || !db.groups.some((g) => g.group_id === student.group_id))
        fail(409, "Один зі студентів більше не належить до групи. Перевірте заявку.");
      if (!approved.has(studentId)) fail(422, "До підгруп входять лише студенти з погодженими заявками.");
      if (placed.has(studentId)) fail(422, "Студент може бути лише в одній підгрупі.");
      placed.set(studentId, name);
    }
    const assignment = item.assignment_id ? existing.find((a) => a.assignment_id === Number(item.assignment_id)) : null;
    if (item.assignment_id && !assignment) fail(422, "Підгрупу не знайдено.");
    if (assignment) {
      if (assignmentIds.has(assignment.assignment_id)) fail(422, "Кожну наявну підгрупу можна вказати лише один раз.");
      assignmentIds.add(assignment.assignment_id);
    }
    return { name, teacher, students, assignment };
  });
  const missing = [...approved].filter((studentId) => !placed.has(studentId)).length;
  if (missing) fail(422, `Не розподілено студентів: ${missing}.`);

  const before = new Map(existing.flatMap((a) => a.roster_student_ids.map((studentId) => [studentId, a.assignment_id])));
  // Спершу прибираємо переміщених і видалені підгрупи.
  for (const assignment of existing) {
    const target = targets.find((item) => item.assignment === assignment);
    for (const studentId of [...assignment.roster_student_ids])
      if (!target?.students.includes(studentId)) removeFromSubgroup(c, assignment, studentId);
    if (target) continue;
    if (db.lessons.some((l) => l.assignment_id === assignment.assignment_id)) fail(409, "Підгрупу з заняттями не можна видалити.");
    db.teaching_assignments = db.teaching_assignments.filter((a) => a !== assignment);
  }
  const semester = db.semesters.find((s) => s.semester_id === offering.semester_id);
  for (const target of targets) {
    let assignment = target.assignment;
    if (!assignment) {
      assignment = {
        assignment_id: id("teaching_assignments", "assignment_id"),
        discipline_id: discipline.discipline_id,
        semester_id: offering.semester_id,
        offering_id: offering.offering_id,
        group_id: null,
        stream_id: null,
        roster_student_ids: [],
        student_group_ids: {},
      };
      db.teaching_assignments.push(assignment);
    }
    const groups = target.students.map((studentId) => {
      const student = db.users.find((u) => u.user_id === studentId);
      const groupId = assignment.student_group_ids[studentId] ?? student.group_id;
      return db.groups.find((g) => g.group_id === groupId);
    });
    assignment.teacher_id = target.teacher.user_id;
    assignment.subgroup_name = target.name;
    assignment.target_name_at_assignment = target.name;
    assignment.course_at_assignment = Math.min(...groups.map((g) => Math.max(1, Math.min(6, courseIn(g, semester)))));
    assignment.roster_group_ids = [...new Set(groups.map((g) => g.group_id))];
    assignment.roster_group_names = Object.fromEntries(groups.map((g) => [g.group_id, g.name]));
    const lessons = db.lessons.filter((lesson) => lesson.assignment_id === assignment.assignment_id);
    target.students.forEach((studentId, index) => {
      if (!assignment.roster_student_ids.includes(studentId)) {
        assignment.roster_student_ids.push(studentId);
        if (currentDate() > semester.start_date) {
          assignment.learning_from ??= {};
          assignment.learning_from[studentId] = currentDate();
        }
      }
      assignment.student_group_ids[studentId] = groups[index].group_id;
      for (const lesson of lessons)
        if (lessonAppliesToStudent(assignment, lesson, studentId)
          && !db.attendance.some((a) => a.student_id === studentId && a.lesson_id === lesson.lesson_id))
          db.attendance.push({
            attendance_id: id("attendance", "attendance_id"),
            student_id: studentId,
            lesson_id: lesson.lesson_id,
            status: "unmarked",
            reason: null,
          });
      if (before.get(studentId) !== assignment.assignment_id)
        events.publish({ type: "elective.placed", actor, studentId, discipline, subgroup: target.name });
    });
  }
  offering.status = "formed";
  audit(
    actor,
    "elective.subgroups.save",
    `offering:${offering.offering_id}`,
    `${discipline.name}: ${targets.map((item) => `${item.name} — ${item.students.length}`).join("; ")}`,
  );
  return { status: 200, data: db.teaching_assignments.filter((a) => a.offering_id === offering.offering_id) };
}

export function saveElectiveLimits(c) {
  const { db, actor, body, fail, id, events } = c;
  if (!["admin", "dean"].includes(actor.role)) fail(403, "Ліміти вибіркових задає деканат або адміністратор.");
  const group = db.groups.find((item) => item.group_id === Number(body.group_id) && item.status === "active");
  if (!group) fail(422, "Оберіть активну групу.");
  if (actor.role === "dean" && group.faculty !== actor.faculty) fail(403, "Група належить іншому факультету.");
  let row = db.elective_limits.find((item) => item.group_id === group.group_id);
  const limits = {};
  for (const [field, max] of [
    ["catalog1_credits", 60],
    ["catalog2_credits", 60],
    ["max_disciplines", 30],
    ["max_disciplines_per_semester", 30],
  ]) {
    const number = field === "max_disciplines_per_semester" && body[field] === undefined
      ? row?.max_disciplines_per_semester ?? body.max_disciplines
      : body[field];
    if (!Number.isInteger(number) || number < 0 || number > max) fail(422, `Поле «${field}» має бути цілим числом від 0 до ${max}.`);
    limits[field] = number;
  }
  const stamp = { updated_by: actor.user_id, updated_at: new Date().toISOString() };
  if (row) Object.assign(row, limits, stamp);
  else {
    row = { limit_id: id("elective_limits", "limit_id"), group_id: group.group_id, ...limits, ...stamp };
    db.elective_limits.push(row);
  }
  events.publish({ type: "elective.limits.saved", actor, group, limits });
  return { status: 200, data: row };
}
