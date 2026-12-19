import { lessonAppliesToStudent } from "../../../shared/academic.mjs";
import { CorrectionRequestLifecycle } from "../domain/states/correctionRequest.js";
import { gradingMethods } from "../../../shared/grading.mjs";
import { lessonTypes, defaultScale } from "../domain/academic.js";

export function updateDisciplineDetails(c) {
  const { db, actor, body, recordId, fail, audit, disciplineDetails } = c;
  if (actor.role !== "teacher") fail(403, "Опис дисципліни редагує призначений викладач.");
  const discipline = db.disciplines.find((item) => item.discipline_id === recordId);
  if (!discipline) fail(404, "Дисципліну не знайдено.");
  if (!db.teaching_assignments.some((assignment) => assignment.discipline_id === recordId && assignment.teacher_id === actor.user_id))
    fail(403, "Дисципліна не закріплена за вами.");
  Object.assign(discipline, disciplineDetails(body));
  audit(actor, "discipline.details.update", `discipline:${recordId}`, "Оновлено опис або посилання на силабус");
  return { status: 200, data: discipline };
}

export function saveWeightScheme(c) {
  const { db, actor, body, fail, id, audit, completed, ownsAssignment } = c;
  if (!["teacher", "dean"].includes(actor.role)) fail(403, "Ваги встановлює викладач.");
  const owns = (a) => (actor.role === "teacher" ? a.teacher_id === actor.user_id : ownsAssignment(a, actor.faculty));
  // Підгрупа вибіркової задається своїм призначенням, решта — дисципліною, курсом і семестром.
  const subgroup =
    body.assignment_id != null
      ? db.teaching_assignments.find((a) => a.assignment_id === Number(body.assignment_id) && a.offering_id)
      : null;
  const disciplineId = Number(subgroup?.discipline_id ?? body.discipline_id),
    semesterId = Number(subgroup?.semester_id ?? body.semester_id),
    course = Number(subgroup?.course_at_assignment ?? body.course);
  const allowed = subgroup
    ? owns(subgroup)
    : body.assignment_id == null &&
      Number.isInteger(course) &&
      db.teaching_assignments.some(
        (a) =>
          !a.offering_id &&
          owns(a) &&
          a.discipline_id === disciplineId &&
          a.semester_id === semesterId &&
          a.course_at_assignment === course,
      );
  if (!allowed)
    fail(403, actor.role === "teacher" ? "Дисципліна й курс не закріплені за викладачем." : "Дисципліна належить іншому факультету.");
  const existing = db.weight_schemes.find((w) =>
    subgroup
      ? w.assignment_id === subgroup.assignment_id
      : !w.assignment_id && w.discipline_id === disciplineId && w.course === course && w.semester_id === semesterId,
  );
  let reason = "";
  if (actor.role === "dean") {
    // Деканат задає лише відсутні ваги завершеного семестру та пояснює причину.
    if (!completed(semesterId)) fail(403, "Поки семестр триває, ваги встановлює викладач.");
    if (existing) fail(409, "Ваги вже встановлені. Деканат задає лише відсутні.");
    reason = String(body.reason || "").trim();
    if (reason.length < 5 || reason.length > 255) fail(422, "Поясніть причину (5–255 символів).");
  } else if (completed(semesterId)) fail(409, "Семестр завершено. Відсутні ваги може задати деканат.");
  const method = body.method ?? "weighted";
  if (!gradingMethods.includes(method)) fail(422, "Оберіть метод розрахунку: за вагами або простий середній бал.");
  const weights = {};
  for (const type of lessonTypes) {
    const value = method === "weighted" ? body.weights?.[type] : 0;
    if (!Number.isInteger(value) || value < 0 || value > 100) fail(422, "Введіть цілі ваги від 0 до 100 для кожного типу занять.");
    weights[type] = value;
  }
  if (method === "weighted" && Object.values(weights).reduce((sum, value) => sum + value, 0) !== 100)
    fail(422, "Сума ваг має дорівнювати 100%.");
  let row = existing;
  if (row) Object.assign(row, { weights, method, updated_by: actor.user_id, updated_at: new Date().toISOString() });
  else {
    row = {
      scheme_id: id("weight_schemes", "scheme_id"),
      discipline_id: disciplineId,
      course,
      semester_id: semesterId,
      assignment_id: subgroup?.assignment_id ?? null,
      weights,
      method,
      updated_by: actor.user_id,
      updated_at: new Date().toISOString(),
    };
    db.weight_schemes.push(row);
  }
  const summary =
    method === "average"
      ? "Простий середній бал"
      : Object.entries(weights)
          .filter(([, value]) => value > 0)
          .map(([type, value]) => `${type} ${value}%`)
          .join(", ");
  audit(
    actor,
    "weights.save",
    `discipline:${disciplineId};course:${course};semester:${semesterId}`,
    reason ? `${summary}; причина: ${reason}` : summary,
  );
  return { status: 200, data: row };
}

export function createLesson(c) {
  const { db, actor, body, fail, id, audit, hasRole, isDate, completed, activeInAssignment, ownsAssignment } = c;
  if (!["teacher", "dean"].includes(actor.role)) fail(403, "Заняття створює викладач; історичний екзамен відновлює деканат.");
  const assignment = db.teaching_assignments.find(
    (a) =>
      a.assignment_id === Number(body.assignment_id) &&
      (actor.role === "teacher" ? a.teacher_id === actor.user_id : ownsAssignment(a, actor.faculty)),
  );
  if (!assignment) fail(403, "Дисципліна не належить до вашої сфери доступу.");
  const historicExam = completed(assignment.semester_id) && actor.role === "dean" && body.lesson_type === "Екзамен";
  if (completed(assignment.semester_id) && !historicExam) fail(409, "Семестр завершено. Історичний екзамен може відновити лише деканат.");
  if (!completed(assignment.semester_id) && actor.role !== "teacher") fail(403, "Поточні заняття створює викладач.");
  const semester = db.semesters.find((s) => s.semester_id === assignment.semester_id);
  const topic = String(body.topic || "").trim();
  if (topic.length < 3 || topic.length > 160) fail(422, "Вкажіть тему заняття (3–160 символів).");
  if (!lessonTypes.includes(body.lesson_type)) fail(422, "Оберіть тип заняття.");
  const maxScore = Number(body.max_score ?? defaultScale(body.lesson_type));
  if (!Number.isInteger(maxScore) || maxScore < 1 || maxScore > 100) fail(422, "Максимум заняття має бути цілим числом від 1 до 100.");
  const lessonGroupId = body.group_id == null ? null : Number(body.group_id);
  if (lessonGroupId !== null && !assignment.roster_group_ids.includes(lessonGroupId)) fail(422, "Група не належить до цього призначення.");
  if (historicExam) {
    const reason = String(body.reason || "").trim();
    if (reason.length < 5 || reason.length > 255) fail(422, "Поясніть причину відновлення історичного екзамену (5–255 символів).");
    if (
      db.lessons.some(
        (item) =>
          item.assignment_id === assignment.assignment_id &&
          item.lesson_type === "Екзамен" &&
          (!item.group_id || !lessonGroupId || item.group_id === lessonGroupId),
      )
    )
      fail(409, "Для вибраної групи вже існує екзаменаційне заняття.");
  }
  if (!isDate(body.lesson_date) || body.lesson_date < semester.start_date || body.lesson_date > semester.end_date)
    fail(422, "Дата має належати семестру.");
  const row = {
    lesson_id: id("lessons", "lesson_id"),
    assignment_id: assignment.assignment_id,
    group_id: lessonGroupId,
    lesson_date: body.lesson_date,
    lesson_type: body.lesson_type,
    max_score: maxScore,
    topic,
    ...(historicExam ? { approved_by: actor.user_id, retroactive_reason: String(body.reason).trim() } : {}),
  };
  db.lessons.push(row);
  db.users
    .filter(
      (u) =>
        hasRole(u, "student") &&
        activeInAssignment(assignment, u.user_id) &&
        lessonAppliesToStudent(assignment, row, u.user_id) &&
        u.status === "active",
    )
    .forEach((u) =>
      db.attendance.push({
        attendance_id: id("attendance", "attendance_id"),
        student_id: u.user_id,
        lesson_id: row.lesson_id,
        status: "unmarked",
        reason: null,
      }),
    );
  audit(
    actor,
    historicExam ? "lesson.retroactive_exam" : "lesson.create",
    `lesson:${row.lesson_id}`,
    historicExam ? `${topic}; ${row.retroactive_reason}` : topic,
  );
  return { status: 201, data: row };
}

export function saveGrade(c) {
  const { db, actor, body, recordId, req, fail, id, events, hasRole, completed, activeInAssignment, canLesson } = c;
  const previous = req.method === "PATCH" ? db.grades.find((x) => x.grade_id === recordId) : null;
  if (req.method === "PATCH" && !previous) fail(404, "Оцінку не знайдено.");
  const lessonId = previous?.lesson_id ?? Number(body.lesson_id),
    studentId = previous?.student_id ?? Number(body.student_id);
  if (!canLesson(lessonId)) fail(403, "Немає права редагувати це заняття.");
  const lesson = db.lessons.find((l) => l.lesson_id === lessonId),
    assignment = db.teaching_assignments.find((a) => a.assignment_id === lesson.assignment_id);
  if (completed(assignment.semester_id)) fail(409, "Семестр завершено. Подайте запит на виправлення оцінки до деканату.");
  if (
    !db.users.some(
      (u) =>
        u.user_id === studentId &&
        hasRole(u, "student") &&
        activeInAssignment(assignment, u.user_id) &&
        lessonAppliesToStudent(assignment, lesson, u.user_id),
    )
  )
    fail(422, "Студент не належить до групи заняття.");
  if (typeof body.value !== "number" || !Number.isInteger(body.value) || body.value < 0 || body.value > (lesson.max_score || 100))
    fail(422, `Введіть ціле число від 0 до ${lesson.max_score || 100}.`);
  if (previous && (!(typeof body.reason === "string") || body.reason.trim().length < 5 || body.reason.trim().length > 255))
    fail(422, "Причина виправлення має містити від 5 до 255 символів.");
  if (!previous && db.grades.some((g) => g.student_id === studentId && g.lesson_id === lessonId))
    fail(409, "Оцінка вже існує. Відредагуйте наявний запис.");
  const now = new Date().toISOString();
  let grade = previous;
  if (previous) {
    db.grade_history.push({
      history_id: id("grade_history", "history_id"),
      grade_id: previous.grade_id,
      old_value: previous.value,
      new_value: body.value,
      changed_by: actor.user_id,
      changed_at: now,
      reason: body.reason.trim(),
    });
  }
  const previousState = previous ? { value: previous.value } : null;
  if (previous) {
    previous.value = body.value;
    previous.updated_at = now;
  } else {
    grade = {
      grade_id: id("grades", "grade_id"),
      student_id: studentId,
      lesson_id: lessonId,
      value: body.value,
      recorded_by: actor.user_id,
      given_at: now,
      updated_at: now,
    };
    db.grades.push(grade);
  }
  events.publish({
    type: "grade.saved",
    at: now,
    actor,
    gradeId: grade.grade_id,
    studentId,
    lessonId,
    value: body.value,
    previous: previousState,
    reason: previous ? body.reason.trim() : null,
  });
  return { status: previous ? 200 : 201, data: { message: "Оцінку збережено." } };
}

export function requestGradeCorrection(c) {
  const { db, actor, body, fail, id, events, completed, activeInAssignment } = c;
  if (actor.role !== "teacher") fail(403, "Запит на виправлення подає викладач.");
  const lesson = db.lessons.find((item) => item.lesson_id === Number(body.lesson_id));
  const assignment = db.teaching_assignments.find(
    (item) => item.assignment_id === lesson?.assignment_id && item.teacher_id === actor.user_id,
  );
  const studentId = Number(body.student_id);
  if (
    !assignment ||
    !activeInAssignment(assignment, studentId) ||
    !lessonAppliesToStudent(assignment, lesson, studentId)
  )
    fail(403, "Це заняття не закріплене за викладачем і студентом.");
  if (!completed(assignment.semester_id)) fail(409, "Поки семестр триває, оцінку можна змінити без запиту до деканату.");
  if (!Number.isInteger(body.proposed_value) || body.proposed_value < 0 || body.proposed_value > (lesson.max_score || 100))
    fail(422, `Введіть ціле число від 0 до ${lesson.max_score || 100}.`);
  const reason = String(body.reason || "").trim();
  if (reason.length < 5 || reason.length > 255) fail(422, "Поясніть причину виправлення (5–255 символів).");
  const existing = db.grades.find((grade) => grade.lesson_id === lesson.lesson_id && grade.student_id === studentId);
  if (existing?.value === body.proposed_value) fail(409, "Запропонований бал збігається з наявним.");
  if (
    db.grade_correction_requests.some(
      (request) => request.lesson_id === lesson.lesson_id && request.student_id === studentId && request.status === "pending",
    )
  )
    fail(409, "Для цього заняття й студента вже є запит на розгляді.");
  const row = {
    request_id: id("grade_correction_requests", "request_id"),
    lesson_id: lesson.lesson_id,
    student_id: studentId,
    proposed_value: body.proposed_value,
    previous_value: existing?.value ?? null,
    reason,
    requested_by: actor.user_id,
    requested_at: new Date().toISOString(),
    status: "pending",
  };
  db.grade_correction_requests.push(row);
  events.publish({ type: "correction.requested", actor, request: row });
  return { status: 201, data: row };
}

export function reviewGradeCorrection(c) {
  const { db, actor, body, recordId, fail, id, events, userFaculty, reconcileDebts } = c;
  if (actor.role !== "dean") fail(403, "Запит розглядає деканат.");
  const row = db.grade_correction_requests.find((request) => request.request_id === recordId);
  if (!row) fail(404, "Запит не знайдено.");
  if (userFaculty(db.users.find((user) => user.user_id === row.student_id)) !== actor.faculty)
    fail(403, "Студент належить іншому факультету.");
  const lifecycle = new CorrectionRequestLifecycle(row);
  lifecycle.review(body.status);
  if (body.status === "approved") {
    const lesson = db.lessons.find((item) => item.lesson_id === row.lesson_id);
    if (!lesson || row.proposed_value > lesson.max_score) fail(409, "Шкалу заняття змінено. Потрібен новий запит.");
    const existing = db.grades.find((grade) => grade.lesson_id === row.lesson_id && grade.student_id === row.student_id);
    if ((existing?.value ?? null) !== row.previous_value) fail(409, "Оцінка змінилася після подання запиту. Потрібен новий запит.");
    const now = new Date().toISOString();
    if (existing) {
      db.grade_history.push({
        history_id: id("grade_history", "history_id"),
        grade_id: existing.grade_id,
        old_value: existing.value,
        new_value: row.proposed_value,
        changed_by: actor.user_id,
        requested_by: row.requested_by,
        changed_at: now,
        reason: row.reason,
      });
      existing.value = row.proposed_value;
      existing.updated_at = now;
    } else
      db.grades.push({
        grade_id: id("grades", "grade_id"),
        student_id: row.student_id,
        lesson_id: row.lesson_id,
        value: row.proposed_value,
        recorded_by: row.requested_by,
        approved_by: actor.user_id,
        given_at: now,
        updated_at: now,
      });
  }
  row.reviewed_by = actor.user_id;
  row.reviewed_at = new Date().toISOString();
  events.publish({ type: "correction.reviewed", actor, request: row });
  reconcileDebts();
  return { status: 200, data: row };
}

export function updateAttendance(c) {
  const { db, actor, body, recordId, fail, events, completed, canLesson, activeInAssignment } = c;
  const row = db.attendance.find((x) => x.attendance_id === recordId);
  if (!row) fail(404, "Запис не знайдено.");
  if (!canLesson(row.lesson_id)) fail(403, "Немає права редагувати відвідуваність.");
  const lesson = db.lessons.find((item) => item.lesson_id === row.lesson_id);
  const assignment = db.teaching_assignments.find((item) => item.assignment_id === lesson.assignment_id);
  if (completed(assignment?.semester_id)) fail(409, "Семестр завершено. Відвідуваність заблокована.");
  if (!activeInAssignment(assignment, row.student_id) || !lessonAppliesToStudent(assignment, lesson, row.student_id))
    fail(409, "Студент більше не є чинним учасником цього заняття.");
  if (!["present", "absent"].includes(body.status)) fail(422, "Оберіть присутність або пропуск.");
  if (body.status === "absent" && !["поважна", "неповажна"].includes(body.reason)) fail(422, "Оберіть причину пропуску.");
  const changed = row.status !== body.status || row.reason !== (body.status === "present" ? null : body.reason);
  Object.assign(row, {
    status: body.status,
    reason: body.status === "present" ? null : body.reason,
  });
  events.publish({ type: "attendance.marked", actor, record: row, changed });
  return { status: 200, data: row };
}

export function markAllNotificationsRead(c) {
  const { db, actor } = c;
  let updated = 0;
  for (const item of db.notifications) {
    if (item.user_id === actor.user_id && !item.is_read) {
      item.is_read = true;
      updated += 1;
    }
  }
  return { status: 200, data: { updated } };
}

export function markNotificationRead(c) {
  const { db, actor, recordId, fail } = c;
  const row = db.notifications.find((x) => x.notification_id === recordId && x.user_id === actor.user_id);
  if (!row) fail(404, "Сповіщення не знайдено.");
  row.is_read = true;
  return { status: 200, data: row };
}

function ownLesson(c) {
  const { db, actor, recordId, fail, completed, canLesson } = c;
  const lesson = db.lessons.find((item) => item.lesson_id === recordId);
  if (!lesson) fail(404, "Заняття не знайдено.");
  if (actor.role !== "teacher" || !canLesson(lesson.lesson_id)) fail(403, "Заняття змінює викладач дисципліни.");
  const assignment = db.teaching_assignments.find((item) => item.assignment_id === lesson.assignment_id);
  if (completed(assignment.semester_id)) fail(409, "Семестр завершено. Заняття заблоковані.");
  return { lesson, assignment };
}

export function updateLesson(c) {
  const { db, actor, body, fail, audit, isDate, id, activeInAssignment } = c;
  const { lesson, assignment } = ownLesson(c);
  const semester = db.semesters.find((s) => s.semester_id === assignment.semester_id);
  const value = { ...lesson };
  for (const field of ["topic", "lesson_date", "lesson_type", "max_score"]) if (Object.hasOwn(body, field)) value[field] = body[field];
  value.topic = String(value.topic || "").trim();
  value.max_score = Number(value.max_score);
  if (value.topic.length < 3 || value.topic.length > 160) fail(422, "Вкажіть тему заняття (3–160 символів).");
  if (!lessonTypes.includes(value.lesson_type)) fail(422, "Оберіть тип заняття.");
  if (!Number.isInteger(value.max_score) || value.max_score < 1 || value.max_score > 100)
    fail(422, "Максимум заняття має бути цілим числом від 1 до 100.");
  const grades = db.grades.filter((g) => g.lesson_id === lesson.lesson_id);
  const highest = grades.reduce((max, grade) => Math.max(max, grade.value), 0);
  if (value.max_score < highest) fail(409, `Уже є оцінка ${highest}: максимум не може бути меншим.`);
  if (!isDate(value.lesson_date) || value.lesson_date < semester.start_date || value.lesson_date > semester.end_date)
    fail(422, "Дата має належати семестру.");
  if (lesson.lesson_date !== value.lesson_date && assignment.learning_from) {
    const attendanceRows = new Map(db.attendance.filter((a) => a.lesson_id === lesson.lesson_id).map((a) => [a.student_id, a]));
    for (const studentId of assignment.roster_student_ids) {
      if (!assignment.learning_from[studentId]) continue;
      const record = attendanceRows.get(studentId);
      if (!lessonAppliesToStudent(assignment, value, studentId)) {
        if ((record && record.status !== "unmarked") || grades.some((grade) => grade.student_id === studentId))
          fail(409, "Дата заняття передуватиме зарахуванню студента, для якого вже є записи.");
        if (record) db.attendance = db.attendance.filter((item) => item !== record);
      } else if (!record && activeInAssignment(assignment, studentId)) {
        db.attendance.push({
          attendance_id: id("attendance", "attendance_id"),
          student_id: studentId,
          lesson_id: lesson.lesson_id,
          status: "unmarked",
          reason: null,
        });
      }
    }
  }
  const changesScoring = lesson.lesson_type !== value.lesson_type || lesson.max_score !== value.max_score;
  let detail = `${value.topic}; ${value.lesson_type}; максимум ${value.max_score}`;
  if (grades.length && changesScoring) {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 255) fail(422, "Вкажіть причину зміни оцінювання (5–255 символів).");
    if (body.confirm_scoring !== true) fail(409, "Підтвердьте перерахунок семестрових балів.");
    detail = `${value.topic}; ${lesson.lesson_type} → ${value.lesson_type}; максимум ${lesson.max_score} → ${value.max_score}. Причина: ${reason}`;
  }
  Object.assign(lesson, value);
  audit(actor, "lesson.update", `lesson:${lesson.lesson_id}`, detail);
  return { status: 200, data: lesson };
}

export function deleteLesson(c) {
  const { db, actor, fail, audit } = c;
  const { lesson } = ownLesson(c);
  if (db.grades.some((g) => g.lesson_id === lesson.lesson_id) || db.grade_correction_requests.some((r) => r.lesson_id === lesson.lesson_id))
    fail(409, "У занятті вже є оцінки: його не можна видалити.");
  audit(actor, "lesson.delete", `lesson:${lesson.lesson_id}`, lesson.topic);
  db.attendance = db.attendance.filter((a) => a.lesson_id !== lesson.lesson_id);
  db.lessons = db.lessons.filter((item) => item !== lesson);
  return { status: 200, data: { message: "Заняття видалено." } };
}

// Групові дії: «усі присутні» та оцінки списком. Усе зберігається разом або не зберігається нічого.
export function saveLessonBulk(c) {
  const { db, actor, body, fail, events, activeInAssignment, req } = c;
  const { lesson, assignment } = ownLesson(c);
  const list = body.grades === undefined ? [] : body.grades;
  if (!Array.isArray(list) || list.length > 500) fail(422, "Передайте до 500 оцінок списком.");
  const studentIds = new Set();
  for (const [index, item] of list.entries()) {
    const studentId = item?.student_id;
    const value = item?.value;
    if (!Number.isSafeInteger(studentId) || studentId < 1 || !Number.isInteger(value) || value < 0 || value > lesson.max_score)
      fail(422, `Рядок ${index + 1}: потрібні ідентифікатор студента та цілий бал від 0 до ${lesson.max_score}.`);
    if (studentIds.has(studentId)) fail(422, `Рядок ${index + 1}: студент уже є в списку.`);
    studentIds.add(studentId);
  }
  let attendance = 0;
  if (body.attendance !== undefined) {
    if (body.attendance !== "present") fail(422, "Списком можна позначити лише присутність.");
    for (const record of db.attendance.filter((a) => a.lesson_id === lesson.lesson_id && a.status === "unmarked")) {
      if (!activeInAssignment(assignment, record.student_id) || !lessonAppliesToStudent(assignment, lesson, record.student_id)) continue;
      record.status = "present";
      events.publish({ type: "attendance.marked", actor, record, changed: true });
      attendance += 1;
    }
  }
  let grades = 0;
  for (const item of list) {
    const studentId = item.student_id;
    const previous = db.grades.find((g) => g.lesson_id === lesson.lesson_id && g.student_id === studentId);
    if (previous?.value === item.value) continue;
    const name = db.users.find((u) => u.user_id === studentId)?.full_name || `Студент ${studentId}`;
    try {
      saveGrade({
        ...c,
        req: { ...req, method: previous ? "PATCH" : "POST" },
        recordId: previous?.grade_id,
        body: { lesson_id: lesson.lesson_id, student_id: studentId, value: item.value, reason: body.reason },
      });
    } catch (error) {
      if (error.status) error.message = `${name}: ${error.message}`;
      throw error;
    }
    grades += 1;
  }
  return { status: 200, data: { attendance, grades } };
}
