import { isArchivedStudent, isCorporateEmail } from "../domain/validators.js";
import { buildAssignment, describeAssignment } from "./assignmentService.js";
import { createOffering } from "./electiveService.js";

export const directoryKeys = {
  users: "user_id",
  disciplines: "discipline_id",
  groups: "group_id",
  streams: "stream_id",
  semesters: "semester_id",
  faculties: "faculty_id",
  departments: "department_id",
};

export const facultyInUse = (db, name) =>
  db.departments.some((item) => item.faculty === name) ||
  db.groups.some((item) => item.faculty === name) ||
  db.users.some((item) => item.faculty === name) ||
  db.audit_logs.some((item) => item.faculty === name);
export const departmentInUse = (db, departmentId) =>
  db.groups.some((item) => item.department_id === departmentId) ||
  db.disciplines.some((item) => item.department_id === departmentId) ||
  db.elective_offerings.some((item) => item.department_ids.includes(departmentId));

export function saveDirectoryRecord(c) {
  const {
    db,
    actor,
    body,
    recordId,
    resource,
    req,
    currentDate,
    fail,
    id,
    audit,
    hasRole,
    groupFaculty,
    userFaculty,
    isDate,
    disciplineDetails,
    assignmentGroupIds,
    roles,
    client,
    effects,
    sessionChanges,
    completed,
    pendingDebts,
    ownerFaculty,
  } = c;
  if (!["admin", "dean"].includes(actor.role) || (actor.role === "dean" && ["semesters", "faculties"].includes(resource)))
    fail(403, "Недостатньо прав на довідник.");
  const university = db.universities[0];
  const knownFaculty = (name) => db.faculties.some((faculty) => faculty.name === name);
  const departmentOf = (id) => {
    if (id === null || id === undefined || id === "") return null;
    const department = db.departments.find((item) => item.department_id === Number(id));
    if (!department) fail(422, "Оберіть кафедру зі списку.");
    return department;
  };
  const key = directoryKeys[resource];
  const row = req.method === "PATCH" ? db[resource].find((x) => x[key] === recordId) : null;
  if (req.method === "PATCH" && !row) fail(404, "Запис не знайдено.");
  if (row?.status === "graduated") fail(409, "Архівний запис не редагується. Історію збережено.");
  if (actor.role === "dean" && row) {
    const inFaculty =
      resource === "users"
        ? userFaculty(row) === actor.faculty
        : resource === "groups"
          ? row.faculty === actor.faculty
          : resource === "streams"
            ? row.group_ids.every((groupId) => groupFaculty(groupId) === actor.faculty)
            : resource === "disciplines"
              ? ownerFaculty(row) === actor.faculty ||
                (db.teaching_assignments.some((assignment) => assignment.discipline_id === row.discipline_id) &&
                  db.teaching_assignments
                    .filter((assignment) => assignment.discipline_id === row.discipline_id)
                    .every((assignment) => assignmentGroupIds(assignment).every((groupId) => groupFaculty(groupId) === actor.faculty)))
              : resource === "departments"
                ? row.faculty === actor.faculty
                : false;
    if (!inFaculty) fail(403, "Запис належить іншому факультету.");
  }
  if (resource === "users" && row) {
    const holds = (role) => hasRole(row, role);
    if (actor.role === "dean" && (holds("admin") || holds("dean")))
      fail(403, "Облікові записи деканату й адміністраторів змінює лише адміністратор.");
    if (holds("admin") && row.user_id !== actor.user_id) fail(403, "Обліковими записами адміністраторів керує лише розробник.");
  }
  const allowedFields = {
    users: ["full_name", "email", "role", "roles", "group_id", "curated_group_ids", "faculty", "status"],
    disciplines: ["name", "description", "syllabus_url", "credits", "semester_number", "is_elective", "status", "department_id"],
    groups: ["name", "course", "program_years", "admission_year", "faculty", "specialty", "department_id"],
    faculties: ["name"],
    departments: ["name", "faculty"],
    streams: ["name", "group_ids"],
    semesters: ["academic_year", "term_number", "start_date", "end_date", "is_current"],
  };
  const value = { ...(row || {}) };
  for (const field of allowedFields[resource]) if (Object.hasOwn(body, field)) value[field] = body[field];
  if (resource === "users") {
    value.full_name = String(value.full_name || "").trim();
    value.email = String(value.email || "")
      .trim()
      .toLowerCase();
    if (value.full_name.length < 3 || !isCorporateEmail(value.email, university.email_domains))
      fail(422, `Вкажіть ПІБ і унікальну університетську пошту (@${university.email_domains.join(" або @")}).`);
    if (db.users.some((u) => u.email === value.email && u.user_id !== row?.user_id)) fail(409, "Цю адресу вже зареєстровано.");
    value.roles = Object.hasOwn(body, "roles")
      ? Array.isArray(body.roles)
        ? [...new Set(body.roles)]
        : []
      : Object.hasOwn(body, "role")
        ? [body.role]
        : value.roles || [value.role];
    if (
      !Array.isArray(value.roles) ||
      !value.roles.length ||
      value.roles.some((role) => !roles.includes(role)) ||
      !["active", "inactive"].includes(value.status || "active")
    )
      fail(422, "Оберіть щонайменше одну коректну роль і статус.");
    if (actor.role === "dean" && value.roles.some((role) => ["dean", "admin"].includes(role)))
      fail(403, "Призначення ролей деканату й адміністратора доступне лише адміністратору.");
    value.role = value.roles.includes(value.role) ? value.role : value.roles[0];
    value.status ||= "active";
    if (value.roles.includes("admin") !== Boolean(row && hasRole(row, "admin")))
      fail(403, "Роль адміністратора видає та забирає лише розробник.");
    if (value.full_name.length > 200 || value.email.length > 254) fail(422, "ПІБ — до 200 символів, пошта — до 254.");
    if (row && hasRole(row, "student") && !value.roles.includes("student") && db.grades.some((g) => g.student_id === row.user_id))
      fail(409, "У студента є оцінки: роль студента не знімається. Деактивуйте обліковий запис.");
    if (
      row &&
      hasRole(row, "teacher") &&
      !value.roles.includes("teacher") &&
      db.teaching_assignments.some((a) => a.teacher_id === row.user_id && !completed(a.semester_id))
    )
      fail(409, "За викладачем закріплені чинні дисципліни. Спершу передайте їх іншому викладачу.");
    if (hasRole(value, "student") && !db.groups.some((g) => g.group_id === Number(value.group_id))) fail(422, "Оберіть наявну групу.");
    if (hasRole(value, "student") && row && Number(value.group_id) !== row.group_id) {
      if (isArchivedStudent(row.student_status)) fail(409, "Випускника не можна перевести. Історія зберігається в архіві.");
      const destination = db.groups.find((group) => group.group_id === Number(value.group_id) && group.status === "active");
      if (!destination) fail(422, "Перевести студента можна лише до активної групи.");
      if (row.student_status === "repeat_pending") {
        const previous = db.groups.find((group) => group.group_id === row.group_id);
        if (
          !previous ||
          destination.course !== previous.course ||
          destination.specialty !== previous.specialty ||
          destination.faculty !== previous.faculty ||
          destination.admission_year + destination.course - 1 <= previous.admission_year + previous.course - 1
        )
          fail(422, "Для повторного курсу оберіть активну групу того самого курсу, спеціальності й факультету в новому навчальному році.");
        value.student_status = "active";
        value.repeat_of_group_id = previous.group_id;
        value.repeat_started_at = new Date().toISOString();
      }
    }
    if (hasRole(value, "curator")) {
      if (
        !Array.isArray(value.curated_group_ids) ||
        !value.curated_group_ids.length ||
        value.curated_group_ids.some((groupId) => !Number.isInteger(groupId) || !db.groups.some((g) => g.group_id === groupId))
      )
        fail(422, "Оберіть щонайменше одну групу куратора.");
      value.curated_group_ids = [...new Set(value.curated_group_ids)];
    } else value.curated_group_ids = [];
    if (row?.user_id === actor.user_id && value.status === "inactive") fail(409, "Не можна деактивувати власний профіль.");
    value.group_id = hasRole(value, "student") ? Number(value.group_id) : null;
    value.student_status = hasRole(value, "student") ? value.student_status || "active" : null;
    value.faculty = hasRole(value, "student") ? groupFaculty(value.group_id) : String(value.faculty || "").trim();
    if (!knownFaculty(value.faculty)) fail(422, "Оберіть факультет зі списку університету.");
    if (
      actor.role === "dean" &&
      (value.faculty !== actor.faculty || value.curated_group_ids.some((groupId) => groupFaculty(groupId) !== actor.faculty))
    )
      fail(403, "Обліковий запис має належати вашому факультету.");
  } else if (resource === "disciplines") {
    Object.assign(value, disciplineDetails({ description: value.description ?? "", syllabus_url: value.syllabus_url ?? "" }));
    value.name = String(value.name || "").trim();
    value.credits = Number(value.credits);
    value.semester_number = Number(value.semester_number);
    value.is_elective = Boolean(value.is_elective);
    if (
      row &&
      value.semester_number !== row.semester_number &&
      db.teaching_assignments.some((assignment) => assignment.discipline_id === row.discipline_id)
    )
      fail(409, "Номер семестру закріпленої дисципліни не змінюється. Створіть нове призначення для іншого курсу.");
    if (
      value.name.length < 3 ||
      !Number.isInteger(value.credits) ||
      value.credits < 1 ||
      value.credits > 30 ||
      !Number.isInteger(value.semester_number) ||
      value.semester_number < 1 ||
      value.semester_number > 12
    )
      fail(422, "Перевірте назву, кредити та номер семестру.");
    value.status ||= "active";
    const department = departmentOf(value.department_id);
    value.department_id = department?.department_id ?? null;
    if (actor.role === "dean" && department && Object.hasOwn(body, "department_id") && department.faculty !== actor.faculty)
      fail(403, "Кафедра належить іншому факультету.");
    if (value.name.length > 200) fail(422, "Назва дисципліни — до 200 символів.");
    if (!["active", "inactive"].includes(value.status) && value.status !== row?.status) fail(422, "Оберіть статус зі списку.");
    if (
      row &&
      value.is_elective !== row.is_elective &&
      (db.teaching_assignments.some((a) => a.discipline_id === row.discipline_id) ||
        db.elective_offerings.some((o) => o.discipline_id === row.discipline_id))
    )
      fail(409, "Тип «обов’язкова / вибіркова» не змінюється, коли в дисципліни вже є журнали. Створіть нову дисципліну.");
  } else if (resource === "groups") {
    value.name = String(value.name || "").trim();
    value.course = Number(value.course);
    value.program_years = Number(value.program_years ?? 4);
    value.admission_year = Number(value.admission_year);
    if (
      value.name.length < 2 ||
      !Number.isInteger(value.course) ||
      value.course < 1 ||
      value.course > 6 ||
      !Number.isInteger(value.admission_year)
    )
      fail(422, "Перевірте назву, курс і рік вступу.");
    value.faculty = String(value.faculty || "").trim();
    value.specialty = String(value.specialty || "").trim();
    if (value.name.length > 80 || value.specialty.length > 200) fail(422, "Назва групи — до 80 символів, спеціальність — до 200.");
    if (value.admission_year < 2000 || value.admission_year > 2100) fail(422, "Рік вступу — від 2000 до 2100.");
    if (
      row &&
      (value.admission_year !== row.admission_year || value.program_years !== row.program_years) &&
      db.teaching_assignments.some((a) => assignmentGroupIds(a).includes(row.group_id))
    )
      fail(409, "Рік вступу й тривалість програми не змінюються, коли в групи вже є журнали.");
    if (value.specialty.length < 3) fail(422, "Вкажіть спеціальність групи.");
    if (![2, 3, 4, 5, 6].includes(value.program_years)) fail(422, "Оберіть програму навчання: 2, 3, 4, 5 або 6 років.");
    if (value.course > value.program_years) fail(422, "Курс не може перевищувати тривалість програми.");
    const department = departmentOf(value.department_id);
    // Факультет групи визначається її кафедрою.
    if (department && !Object.hasOwn(body, "faculty")) value.faculty = department.faculty;
    if (!knownFaculty(value.faculty)) fail(422, "Оберіть факультет зі списку університету.");
    if (department && department.faculty !== value.faculty) fail(422, "Кафедра належить іншому факультету.");
    value.department_id = department?.department_id ?? null;
    if (actor.role === "dean" && value.faculty !== actor.faculty) fail(403, "Група належить іншому факультету.");
    if (
      db.groups.some(
        (group) =>
          group.group_id !== row?.group_id && group.status === "active" && group.faculty === value.faculty && group.name === value.name,
      )
    )
      fail(409, "Назва групи вже використовується активною групою факультету.");
    if (row && value.course !== row.course) fail(409, "Курс наявної групи змінюється через сторінку переведення.");
    value.status ||= "active";
    if (
      row &&
      db.streams.some(
        (s) =>
          s.group_ids.includes(row.group_id) &&
          s.group_ids.some((otherId) => {
            const other = db.groups.find((g) => g.group_id === otherId);
            return (
              otherId !== row.group_id &&
              (other.course !== value.course ||
                other.admission_year !== value.admission_year ||
                other.program_years !== value.program_years ||
                other.specialty !== value.specialty ||
                other.faculty !== value.faculty)
            );
          }),
      )
    )
      fail(409, "Група у потоці повинна зберігати той самий курс, рік вступу й спеціальність.");
  } else if (resource === "streams") {
    value.name = String(value.name || "").trim();
    value.group_ids = Array.isArray(value.group_ids) ? [...new Set(value.group_ids.map(Number))] : [];
    if (
      value.name.length < 3 ||
      value.name.length > 120 ||
      value.group_ids.length < 2 ||
      value.group_ids.some(
        (groupId) => !Number.isInteger(groupId) || !db.groups.some((g) => g.group_id === groupId && g.status === "active"),
      )
    )
      fail(422, "Потік має назву 3–120 символів і щонайменше дві активні групи.");
    const groups = value.group_ids.map((groupId) => db.groups.find((g) => g.group_id === groupId));
    if (
      groups.some(
        (g) =>
          g.course !== groups[0].course ||
          g.admission_year !== groups[0].admission_year ||
          g.program_years !== groups[0].program_years ||
          g.specialty !== groups[0].specialty ||
          g.faculty !== groups[0].faculty,
      )
    )
      fail(422, "У потоці можуть бути лише групи одного курсу, року вступу, спеціальності та факультету.");
    if (actor.role === "dean" && groups.some((g) => g.faculty !== actor.faculty))
      fail(403, "Потік має складатися з груп вашого факультету.");
    value.status ||= "active";
    if (row) {
      const removed = row.group_ids.filter((groupId) => !value.group_ids.includes(groupId));
      if (removed.length && db.teaching_assignments.some((a) => a.stream_id === row.stream_id))
        fail(409, "Групу не можна вилучити з потоку, який уже має призначені дисципліни. Створіть новий потік для наступного семестру.");
    }
  } else if (resource === "faculties") {
    value.name = String(value.name || "").trim();
    if (value.name.length < 3 || value.name.length > 200) fail(422, "Назва факультету — 3–200 символів.");
    if (db.faculties.some((f) => f.faculty_id !== row?.faculty_id && f.name === value.name)) fail(409, "Такий факультет уже є.");
    if (row && row.name !== value.name && facultyInUse(db, row.name))
      fail(409, "Факультет із кафедрами, групами чи користувачами не перейменовується.");
  } else if (resource === "departments") {
    value.name = String(value.name || "").trim();
    value.faculty = String(value.faculty || (actor.role === "dean" ? actor.faculty : "")).trim();
    if (value.name.length < 3 || value.name.length > 200) fail(422, "Назва кафедри — 3–200 символів.");
    if (!knownFaculty(value.faculty)) fail(422, "Оберіть факультет зі списку університету.");
    if (actor.role === "dean" && value.faculty !== actor.faculty) fail(403, "Кафедра належить іншому факультету.");
    if (db.departments.some((d) => d.department_id !== row?.department_id && d.faculty === value.faculty && d.name === value.name))
      fail(409, "Така кафедра на факультеті вже є.");
    if (row && row.faculty !== value.faculty && departmentInUse(db, row.department_id))
      fail(409, "Кафедру з групами чи дисциплінами не можна перенести на інший факультет.");
  } else {
    value.academic_year = String(value.academic_year || "").trim();
    value.term_number = Number(value.term_number);
    if (
      !/^\d{4}\/\d{4}$/.test(value.academic_year) ||
      ![1, 2].includes(value.term_number) ||
      !isDate(value.start_date) ||
      !isDate(value.end_date) ||
      value.start_date >= value.end_date
    )
      fail(422, "Перевірте навчальний рік, тип і дати семестру.");
    if (
      db.semesters.some(
        (s) => s.semester_id !== row?.semester_id && s.academic_year === value.academic_year && s.term_number === value.term_number,
      )
    )
      fail(409, "Цей семестр навчального року вже існує.");
    if (Object.hasOwn(body, "is_current") && typeof body.is_current !== "boolean")
      fail(422, "Позначка поточного семестру має бути логічним значенням.");
    value.is_current = Boolean(value.is_current) || !db.semesters.some((semester) => semester.is_current);
    const [first, second] = value.academic_year.split("/").map(Number);
    if (second !== first + 1 || first < 2000 || first > 2100) fail(422, "Навчальний рік має вигляд 2026/2027.");
    if (value.start_date < `${first}-08-01` || value.end_date > `${second}-08-31`)
      fail(422, `Дати семестру мають бути в межах навчального року: з 01-08-${first} до 31-08-${second}.`);
    if (db.semesters.some((s) => s.semester_id !== row?.semester_id && s.start_date <= value.end_date && value.start_date <= s.end_date))
      fail(409, "Дати перетинаються з іншим семестром.");
    if (row?.is_current && !value.is_current) fail(409, "Щоб змінити поточний семестр, позначте поточним інший.");
    if (row && (row.start_date !== value.start_date || row.end_date !== value.end_date)) {
      const assignments = new Set(db.teaching_assignments.filter((a) => a.semester_id === row.semester_id).map((a) => a.assignment_id));
      const outside = db.lessons.filter(
        (lesson) => assignments.has(lesson.assignment_id) && (lesson.lesson_date < value.start_date || lesson.lesson_date > value.end_date),
      ).length;
      if (outside) fail(409, `Занять поза новими межами семестру: ${outside}. Спершу виправте їхні дати.`);
      const offers = db.elective_offerings.filter((offering) => offering.semester_id === row.semester_id && offering.status === "open");
      if (offers.some((offering) => offering.enrollment_deadline >= value.start_date && offering.enrollment_deadline < row.start_date))
        fail(409, "Новий початок семестру перетинається із записом на вибіркові. Спершу змініть термін запису.");
      if (offers.some((offering) => offering.enrollment_deadline > value.end_date))
        fail(409, "Новий кінець семестру передує завершенню запису на вибіркові.");
    }
    // Зміна дати, яка створить борги, потребує окремого підтвердження.
    if (row && row.end_date !== value.end_date) {
      const before = pendingDebts().length;
      const previousEnd = row.end_date;
      row.end_date = value.end_date;
      const created = pendingDebts().length - before;
      row.end_date = previousEnd;
      if (created > 0 && body.confirm_debts !== true)
        return {
          status: 409,
          data: {
            status: 409,
            confirm_required: true,
            debts: created,
            message: `Після зміни дати семестр вважатиметься завершеним: буде створено боргів: ${created}. Підтвердьте зміну.`,
          },
          rollback: true,
        };
    }
  }
  let newAssignment = null;
  if (resource === "disciplines" && !row && !value.is_elective) newAssignment = buildAssignment(c, value, body.assignment || {});
  const streamAdded = resource === "streams" && row ? value.group_ids.filter((groupId) => !row.group_ids.includes(groupId)) : [];
  if (resource === "semesters" && value.is_current)
    db.semesters.forEach((s) => {
      s.is_current = false;
    });
  const oldGroupId = resource === "users" ? row?.group_id : null;
  const previousEmail = resource === "users" ? row?.email : null;
  const previousStatus = row?.status;
  const previousRoles = row?.roles;
  if (row) Object.assign(row, value);
  else {
    value[key] = id(resource, key);
    value.university_id = actor.university_id;
    if (resource === "disciplines" && !value.department_id && newAssignment)
      value.department_id = db.groups.find((group) => group.group_id === newAssignment.roster_group_ids[0])?.department_id ?? null;
    db[resource].push(value);
  }
  if (resource === "groups" && !row) {
    const year = value.admission_year + value.course - 1;
    for (const term of [1, 2])
      if (!db.semesters.some((semester) => semester.academic_year === `${year}/${year + 1}` && semester.term_number === term))
        db.semesters.push({
          semester_id: id("semesters", "semester_id"),
          university_id: actor.university_id,
          academic_year: `${year}/${year + 1}`,
          term_number: term,
          start_date: term === 1 ? `${year}-09-01` : `${year + 1}-02-01`,
          end_date: term === 1 ? `${year}-12-31` : `${year + 1}-06-30`,
          is_current: false,
        });
    if (!db.semesters.some((semester) => semester.is_current)) {
      const ordered = [...db.semesters].sort((a, b) => a.start_date.localeCompare(b.start_date));
      const today = currentDate();
      const current = ordered.find((term) => term.start_date <= today && today <= term.end_date)
        ?? ordered.find((term) => term.start_date > today)
        ?? ordered.at(-1);
      current.is_current = true;
    }
  }
  if (resource === "users" && !row) {
    if (hasRole(value, "student"))
      for (const assignment of db.teaching_assignments.filter(
        (a) =>
          a.roster_group_ids.includes(value.group_id) &&
          !db.disciplines.find((d) => d.discipline_id === a.discipline_id)?.is_elective &&
          !completed(a.semester_id),
      )) {
        assignment.roster_student_ids.push(value.user_id);
        assignment.student_group_ids[value.user_id] = value.group_id;
        for (const lesson of db.lessons.filter(
          (l) => l.assignment_id === assignment.assignment_id && (!l.group_id || l.group_id === value.group_id),
        ))
          db.attendance.push({
            attendance_id: id("attendance", "attendance_id"),
            student_id: value.user_id,
            lesson_id: lesson.lesson_id,
            status: "unmarked",
            reason: null,
          });
      }
  }
  if (resource === "users" && row && hasRole(value, "student") && oldGroupId && oldGroupId !== value.group_id) {
    // Незавершені журнали старої групи: студент вибуває, внесені оцінки зберігаються.
    for (const assignment of db.teaching_assignments) {
      if (completed(assignment.semester_id) || !assignment.roster_student_ids.includes(value.user_id)) continue;
      if (db.disciplines.find((d) => d.discipline_id === assignment.discipline_id)?.is_elective) continue;
      if (assignment.roster_group_ids.includes(value.group_id)) continue;
      assignment.withdrawn = { ...assignment.withdrawn, [value.user_id]: new Date().toISOString() };
    }
    for (const assignment of db.teaching_assignments.filter(
      (item) =>
        item.roster_group_ids.includes(value.group_id) &&
        !db.disciplines.find((discipline) => discipline.discipline_id === item.discipline_id)?.is_elective &&
        db.semesters.find((semester) => semester.semester_id === item.semester_id)?.end_date >= currentDate(),
    )) {
      if (!assignment.roster_student_ids.includes(value.user_id)) assignment.roster_student_ids.push(value.user_id);
      assignment.student_group_ids[value.user_id] = value.group_id;
      delete assignment.withdrawn?.[value.user_id];
      for (const lesson of db.lessons.filter(
        (item) => item.assignment_id === assignment.assignment_id && (!item.group_id || item.group_id === value.group_id),
      ))
        if (!db.attendance.some((entry) => entry.lesson_id === lesson.lesson_id && entry.student_id === value.user_id))
          db.attendance.push({
            attendance_id: id("attendance", "attendance_id"),
            student_id: value.user_id,
            lesson_id: lesson.lesson_id,
            status: "unmarked",
            reason: null,
          });
    }
  }
  if (newAssignment) {
    newAssignment.discipline_id = value.discipline_id;
    db.teaching_assignments.push(newAssignment);
    audit(actor, "assignment.create", `assignment:${newAssignment.assignment_id}`, describeAssignment(newAssignment, value.name));
  }
  if (resource === "streams" && row) {
    for (const assignment of db.teaching_assignments.filter(
      (a) => a.stream_id === value.stream_id && db.semesters.find((s) => s.semester_id === a.semester_id)?.end_date >= currentDate(),
    )) {
      for (const groupId of streamAdded) {
        if (!assignment.roster_group_ids.includes(groupId)) assignment.roster_group_ids.push(groupId);
        assignment.roster_group_names[groupId] = db.groups.find((g) => g.group_id === groupId)?.name;
      }
      for (const student of db.users.filter((u) => hasRole(u, "student") && streamAdded.includes(u.group_id) && u.status === "active")) {
        if (
          db.disciplines.find((d) => d.discipline_id === assignment.discipline_id)?.is_elective &&
          !db.elective_enrollments.some(
            (e) =>
              e.student_id === student.user_id &&
              e.discipline_id === assignment.discipline_id &&
              e.semester_id === assignment.semester_id &&
              e.status === "approved",
          )
        )
          continue;
        if (!assignment.roster_student_ids.includes(student.user_id)) assignment.roster_student_ids.push(student.user_id);
        assignment.student_group_ids[student.user_id] = student.group_id;
        for (const lesson of db.lessons.filter(
          (l) => l.assignment_id === assignment.assignment_id && (!l.group_id || l.group_id === student.group_id),
        ))
          if (!db.attendance.some((a) => a.lesson_id === lesson.lesson_id && a.student_id === student.user_id))
            db.attendance.push({
              attendance_id: id("attendance", "attendance_id"),
              student_id: student.user_id,
              lesson_id: lesson.lesson_id,
              status: "unmarked",
              reason: null,
            });
      }
    }
  }
  audit(
    actor,
    `${resource}.${row ? "update" : "create"}`,
    `${resource}:${value[key]}`,
    value.name || value.full_name || value.academic_year,
  );
  // Нову вибіркову можна одразу запропонувати на семестр.
  if (resource === "disciplines" && !row && value.is_elective && body.offering)
    createOffering(c, { ...body.offering, discipline_id: value.discipline_id });
  if (resource === "users" && row && previousEmail !== value.email) {
    // Нова пошта — нова прив’язка Google; старі сеанси відкликаються.
    effects.push(() => client.query("UPDATE users SET google_sub = NULL WHERE user_id = $1", [value.user_id]));
  }
  if (resource === "users" && row && (
    previousEmail !== value.email || previousStatus !== value.status || previousRoles.some((role) => !value.roles.includes(role))
  )) {
    effects.push(() => client.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [value.user_id]));
    sessionChanges.add(value.user_id);
  }
  if (resource === "users") {
    const { password_hash, ...publicUser } = value;
    return { status: row ? 200 : 201, data: publicUser };
  }
  return { status: row ? 200 : 201, data: value };
}
