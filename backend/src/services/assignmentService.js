// Закріплення обов’язкових дисциплін за викладачами та групами чи потоками.
export function buildAssignment(c, discipline, input = {}) {
  const { db, actor, fail, id, hasRole, userFaculty } = c;
  const teacher = db.users.find((u) => u.user_id === Number(input.teacher_id) && hasRole(u, "teacher") && u.status === "active");
  const semester = db.semesters.find((s) => s.semester_id === Number(input.semester_id));
  const type = input.target_type;
  const group = type === "group" ? db.groups.find((g) => g.group_id === Number(input.group_id) && g.status === "active") : null;
  const stream = type === "stream" ? db.streams.find((s) => s.stream_id === Number(input.stream_id) && s.status === "active") : null;
  if (!teacher || !semester || (!group && !stream)) fail(422, "Оберіть викладача, семестр та активну групу або потік.");
  const target = group || db.groups.find((g) => g.group_id === stream.group_ids[0]);
  if (actor.role === "dean" && (target.faculty !== actor.faculty || userFaculty(teacher) !== actor.faculty))
    fail(403, "Призначення має належати вашому факультету.");
  if (discipline.semester_number !== target.course * 2 - (semester.term_number === 1 ? 1 : 0))
    fail(422, "Номер семестру дисципліни не відповідає курсу групи або потоку.");
  if (Number(semester.academic_year.slice(0, 4)) !== target.admission_year + target.course - 1)
    fail(422, "Навчальний рік не відповідає курсу та року вступу групи.");
  const groups = group ? [group.group_id] : [...stream.group_ids];
  const students = db.users.filter((u) => hasRole(u, "student") && u.status === "active" && groups.includes(u.group_id));
  return {
    assignment_id: id("teaching_assignments", "assignment_id"),
    teacher_id: teacher.user_id,
    discipline_id: discipline.discipline_id,
    group_id: group?.group_id || null,
    stream_id: stream?.stream_id || null,
    offering_id: null,
    semester_id: semester.semester_id,
    course_at_assignment: target.course,
    roster_group_ids: groups,
    roster_student_ids: students.map((u) => u.user_id),
    student_group_ids: Object.fromEntries(students.map((u) => [u.user_id, u.group_id])),
    roster_group_names: Object.fromEntries(groups.map((groupId) => [groupId, db.groups.find((g) => g.group_id === groupId)?.name])),
    target_name_at_assignment: group?.name || stream?.name,
  };
}

export const describeAssignment = (assignment, name) =>
  `${name}; викладач ${assignment.teacher_id}; ${assignment.group_id ? "група " + assignment.group_id : "потік " + assignment.stream_id}`;

function requireStaff(c) {
  if (!["admin", "dean"].includes(c.actor.role)) c.fail(403, "Призначеннями керує адміністратор або деканат.");
}

function findAssignment(c) {
  const { db, actor, fail, recordId, ownsAssignment, completed } = c;
  const row = db.teaching_assignments.find((a) => a.assignment_id === recordId);
  if (!row) fail(404, "Призначення не знайдено.");
  if (actor.role === "dean" && !ownsAssignment(row, actor.faculty)) fail(403, "Призначення належить іншому факультету.");
  if (completed(row.semester_id)) fail(409, "Семестр завершено: призначення зберігається в історії.");
  return row;
}

export function createAssignment(c) {
  requireStaff(c);
  const { db, body, fail, audit, actor, completed } = c;
  const discipline = db.disciplines.find((d) => d.discipline_id === Number(body.discipline_id) && d.status === "active");
  if (!discipline) fail(422, "Оберіть чинну дисципліну.");
  if (discipline.is_elective) fail(409, "Вибіркові дисципліни закріплюються через формування підгруп.");
  const row = buildAssignment(c, discipline, body);
  if (completed(row.semester_id)) fail(409, "Семестр завершено.");
  if (
    db.teaching_assignments.some(
      (a) =>
        a.discipline_id === row.discipline_id &&
        a.semester_id === row.semester_id &&
        a.roster_group_ids.some((groupId) => row.roster_group_ids.includes(groupId)),
    )
  )
    fail(409, "Ця дисципліна вже закріплена за групою в обраному семестрі.");
  db.teaching_assignments.push(row);
  audit(actor, "assignment.create", `assignment:${row.assignment_id}`, describeAssignment(row, discipline.name));
  return { status: 201, data: row };
}

export function updateAssignment(c) {
  requireStaff(c);
  const { db, body, fail, audit, actor, hasRole, userFaculty } = c;
  const row = findAssignment(c);
  const teacher = db.users.find((u) => u.user_id === Number(body.teacher_id) && hasRole(u, "teacher") && u.status === "active");
  if (!teacher) fail(422, "Оберіть чинного викладача.");
  if (actor.role === "dean" && !row.offering_id && userFaculty(teacher) !== actor.faculty)
    fail(403, "Викладач належить іншому факультету.");
  const previous = db.users.find((u) => u.user_id === row.teacher_id)?.full_name;
  row.teacher_id = teacher.user_id;
  const discipline = db.disciplines.find((d) => d.discipline_id === row.discipline_id);
  audit(actor, "assignment.update", `assignment:${row.assignment_id}`, `${discipline.name}: ${previous} → ${teacher.full_name}`);
  return { status: 200, data: row };
}

export function deleteAssignment(c) {
  requireStaff(c);
  const { db, fail, audit, actor } = c;
  const row = findAssignment(c);
  if (row.offering_id) fail(409, "Підгрупи змінюються у формуванні вибіркових.");
  if (db.lessons.some((l) => l.assignment_id === row.assignment_id)) fail(409, "У журналі вже є заняття: призначення не видаляється.");
  const discipline = db.disciplines.find((d) => d.discipline_id === row.discipline_id);
  audit(actor, "assignment.delete", `assignment:${row.assignment_id}`, describeAssignment(row, discipline.name));
  db.teaching_assignments = db.teaching_assignments.filter((a) => a !== row);
  return { status: 200, data: { message: "Призначення видалено." } };
}
