import { useState } from "react";
import { Upload, Trash2, Plus, Pencil, Users } from "lucide-react";
import Modal from "./Modal";
import ReservePassword from "./ReservePassword";
import OfferingFields, { offeringDefaults } from "./OfferingFields";
import { Actions, Badge, Checks, Head } from "./ui";
import { roleNames } from "./Layout";
import { formatDate } from "../format";

export const directoryConfig = {
  accounts: { title: "Облікові записи", resource: "users", key: "user_id", columns: ["full_name", "email", "roles", "access_groups", "faculty", "student_status", "status"] },
  disciplines: { title: "Дисципліни", resource: "disciplines", key: "discipline_id", columns: ["name", "department_id", "credits", "semester_number", "assignment_summary", "status"] },
  groups: { title: "Навчальні групи", resource: "groups", key: "group_id", columns: ["name", "department_id", "course", "program_years", "admission_year", "specialty", "status"] },
  streams: { title: "Потоки", resource: "streams", key: "stream_id", columns: ["name", "group_summary", "status"] },
  semesters: { title: "Семестри", resource: "semesters", key: "semester_id", columns: ["academic_year", "term_number", "start_date", "end_date", "is_current"] },
};
const programNames = { 2: "2 роки (коледж, свідоцтво ПЗСО)", 3: "3 роки", 4: "4 роки", 5: "5 років", 6: "6 років" };
const labels = {
  program_years: "Програма навчання", full_name: "ПІБ", email: "Університетська пошта", roles: "Ролі", group_id: "Група",
  access_groups: "Закріплені групи", group_summary: "Склад потоку", assignment_summary: "Викладач і група / потік",
  student_status: "Навчальний стан", status: "Статус", name: "Назва", credits: "Кредити ЄКТС", semester_number: "Номер семестру",
  department_id: "Кафедра", course: "Курс", admission_year: "Рік вступу", specialty: "Спеціальність", faculty: "Факультет",
  academic_year: "Навчальний рік", term_number: "Семестр", start_date: "Початок", end_date: "Кінець", is_current: "Поточний",
};

const departmentName = (db, id) => db.departments.find((item) => item.department_id === id)?.name || "—";
const groupName = (db, id) => db.groups.find((item) => item.group_id === id)?.name;

function cell(db, row, column) {
  if (column === "roles") return (row.roles || [row.role]).map((item) => roleNames[item]).join(", ");
  if (column === "status") return <Badge value={row.status} />;
  if (column === "department_id") return departmentName(db, row.department_id);
  if (column === "student_status")
    return !row.roles?.includes("student")
      ? "—"
      : row.student_status === "graduated" ? "Випускник"
      : row.student_status === "dismissed" ? "Відрахований (завершив навчання)"
      : row.student_status === "repeat_pending" ? "Очікує повторного курсу"
      : "Навчається";
  if (column === "program_years") return programNames[row.program_years] || `${row.program_years} р.`;
  if (column === "term_number") return `${row.term_number} семестр`;
  if (column === "is_current") return row.is_current ? <Badge value="active" label="Поточний" /> : "—";
  if (["start_date", "end_date"].includes(column)) return formatDate(row[column]);
  if (column === "access_groups")
    return row.roles?.includes("curator")
      ? (row.curated_group_ids || []).map((id) => groupName(db, id)).filter(Boolean).join(", ") || "—"
      : row.roles?.includes("student") ? groupName(db, row.group_id) || "—" : "—";
  if (column === "group_summary") return (row.group_ids || []).map((id) => groupName(db, id)).filter(Boolean).join(", ");
  if (column === "assignment_summary") {
    if (row.is_elective) return "Вибіркова: підгрупи формує деканат";
    return (
      db.teaching_assignments
        .filter((item) => item.discipline_id === row.discipline_id)
        .map((item) => {
          const teacher = db.users.find((user) => user.user_id === item.teacher_id)?.full_name || "Викладач";
          const term = db.semesters.find((semester) => semester.semester_id === item.semester_id)?.academic_year || "Семестр";
          return `${teacher} · ${item.target_name_at_assignment} · ${term}`;
        })
        .join("; ") || "Не закріплено"
    );
  }
  return String(row[column] ?? "—");
}

export function AdminTable({ db, page, busy, onEdit, onImport, onDelete, onAssignments }) {
  const [search, setSearch] = useState("");
  const config = directoryConfig[page];
  const query = search.trim().toLocaleLowerCase("uk");
  const rows = db[config.resource].filter(
    (row) =>
      !query ||
      [
        row.full_name, row.email, row.name, row.specialty, row.faculty, row.academic_year,
        row.department_id && departmentName(db, row.department_id),
        ...(row.roles || []).map((role) => roleNames[role]),
        ...(row.group_ids || []).map((id) => groupName(db, id)),
        ...(row.curated_group_ids || []).map((id) => groupName(db, id)),
        row.group_id && page === "accounts" && groupName(db, row.group_id),
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("uk")
        .includes(query),
  );
  // Облікові записи адміністраторів змінює лише розробник; деканат не змінює й деканів.
  const locked = (row) => {
    if (row.status === "graduated") return "Архівний запис";
    if (page !== "accounts") return null;
    if (row.roles?.includes("admin") && row.user_id !== db.me.user_id) return "Керує розробник";
    if (db.me.role === "dean" && row.roles?.some((role) => ["dean", "admin"].includes(role))) return "Лише адміністратор";
    return null;
  };
  const lead =
    page === "disciplines" ? "Обов’язкова дисципліна закріплюється за викладачем і групою чи потоком; вибіркова пропонується кафедрам і курсам."
    : page === "accounts" ? "Студента, який очікує повторного курсу, призначте до активної групи того самого курсу в новому навчальному році."
    : "Записи з пов’язаними даними не видаляються.";
  return (
    <>
      <Head
        eyebrow={db.me.role === "dean" ? `ДОВІДНИКИ · ${db.me.faculty}` : "ДОВІДНИКИ УНІВЕРСИТЕТУ"}
        title={config.title}
        lead={lead}
        action={
          <div className="row-actions">
            {page === "accounts" && (
              <button onClick={onImport}>
                <Upload size={16} /> Імпорт з CSV
              </button>
            )}
            <button className="primary" onClick={() => onEdit(null)}>
              <Plus size={17} /> Додати
            </button>
          </div>
        }
      />
      <div className="toolbar">
        <label className="field-inline">
          Пошук
          <input type="search" aria-label={`Пошук у довіднику ${config.title}`} placeholder="Назва, ПІБ, група або факультет" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>
      <section className="panel">
        <div className="table-wrap">
          <table className="mobile-stack-table">
            <thead>
              <tr>
                {config.columns.map((column) => <th key={column}>{labels[column]}</th>)}
                <th>Дія</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row[config.key]}>
                  {config.columns.map((column) => <td data-label={labels[column]} key={column}>{cell(db, row, column)}</td>)}
                  <td data-label="Дія">
                    {locked(row) ? (
                      <span className="muted">{locked(row)}</span>
                    ) : (
                      <div className="row-actions">
                        <button onClick={() => onEdit(row)}>
                          <Pencil size={15} /> Редагувати
                        </button>
                        {page === "disciplines" && !row.is_elective && (
                          <button onClick={() => onAssignments(row)}>
                            <Users size={15} /> Призначення
                          </button>
                        )}
                        {db.me.role === "admin" && (
                          <button className="danger outline" disabled={busy} onClick={() => onDelete(row, row.full_name || row.name || `${row.term_number} семестр ${row.academic_year}`)}>
                            <Trash2 size={15} /> Видалити
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && (
          <div className="empty">
            <h3>Записів за пошуком немає</h3>
          </div>
        )}
      </section>
    </>
  );
}

function initialForm(db, page) {
  const groups = db.groups.filter((group) => group.status === "active");
  const streams = db.streams.filter((stream) => stream.status === "active");
  const semester = db.semesters.find((item) => item.is_current) || db.semesters[0];
  const calendarYear = Number(db.today.slice(0, 4));
  const year = Number(semester?.academic_year.slice(0, 4)) || calendarYear - Number(db.today.slice(5, 7) < "08");
  const faculty = db.me.role === "dean" ? db.me.faculty : db.faculties[0]?.name || "";
  const department = db.departments.find((item) => item.faculty === faculty);
  if (page === "accounts") return { full_name: "", email: "", roles: ["student"], group_id: groups[0]?.group_id || "", curated_group_ids: [], faculty, status: "active" };
  if (page === "groups") return { name: "", course: 1, program_years: 4, admission_year: year, specialty: "", faculty, department_id: department?.department_id || "" };
  if (page === "streams") return { name: "", group_ids: [] };
  if (page === "semesters") {
    const latest = [...db.semesters].sort((a, b) => b.start_date.localeCompare(a.start_date))[0];
    const term = latest?.term_number === 1 ? 2 : 1;
    const startYear = latest ? Number(latest.academic_year.slice(0, 4)) + Number(term === 1) : year;
    return {
      academic_year: `${startYear}/${startYear + 1}`,
      term_number: term,
      start_date: term === 1 ? `${startYear}-09-01` : `${startYear + 1}-02-01`,
      end_date: term === 1 ? `${startYear}-12-31` : `${startYear + 1}-06-30`,
      is_current: !db.semesters.length,
    };
  }
  return {
    name: "", description: "", syllabus_url: "", credits: 4, is_elective: false, status: "active",
    department_id: department?.department_id || db.departments[0]?.department_id || "",
    semester_number: 1,
    offering: offeringDefaults(db),
    assignment: {
      teacher_id: db.users.find((user) => user.roles?.includes("teacher") && user.status === "active")?.user_id || "",
      semester_id: semester?.semester_id || "",
      target_type: "group",
      group_id: groups[0]?.group_id || "",
      stream_id: streams[0]?.stream_id || "",
    },
  };
}

export function AdminEditor({ db, page, record, busy, serverError, onClose, onSave }) {
  const config = directoryConfig[page];
  const [form, setForm] = useState(() => record || initialForm(db, page));
  const [error, setError] = useState("");
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const setAssignment = (key, value) => setForm((current) => ({ ...current, assignment: { ...current.assignment, [key]: value } }));
  const activeGroups = db.groups.filter((group) => group.status === "active");
  const dean = db.me.role === "dean";
  const isNewDiscipline = page === "disciplines" && !record;
  const needsAssignment = isNewDiscipline && !form.is_elective;

  const targetGroup = needsAssignment
    ? form.assignment.target_type === "stream"
      ? db.groups.find((group) => group.group_id === db.streams.find((stream) => stream.stream_id === Number(form.assignment.stream_id))?.group_ids[0])
      : db.groups.find((group) => group.group_id === Number(form.assignment.group_id))
    : null;
  const eligibleSemesters = targetGroup
    ? db.semesters.filter((item) => Number(item.academic_year.slice(0, 4)) === targetGroup.admission_year + targetGroup.course - 1)
    : [];
  const teachingSemester = eligibleSemesters.find((item) => item.semester_id === Number(form.assignment?.semester_id)) || eligibleSemesters[0];
  const proposedNumber = targetGroup && teachingSemester ? targetGroup.course * 2 - (teachingSemester.term_number === 1 ? 1 : 0) : null;

  const text = (key, props = {}) => (
    <label>
      {labels[key] || props.label}
      <input value={form[key] ?? ""} onChange={(event) => set(key, event.target.value)} {...props} />
    </label>
  );
  const select = (key, options, props = {}) => (
    <label>
      {labels[key]}
      <select value={form[key] ?? ""} onChange={(event) => set(key, event.target.value === "" ? "" : Number.isNaN(Number(event.target.value)) ? event.target.value : Number(event.target.value))} {...props}>
        {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
  const departmentOptions = (faculty) => [
    ["", "Не вказано"],
    ...db.departments.filter((item) => !faculty || item.faculty === faculty).map((item) => [item.department_id, faculty ? item.name : `${item.name} · ${item.faculty}`]),
  ];
  const studentGroup = db.groups.find((group) => group.group_id === Number(form.group_id));

  const submit = async (event) => {
    event.preventDefault();
    setError("");
    if (needsAssignment && !teachingSemester) {
      setError("Для цього року вступу ще немає навчальних семестрів. Спочатку створіть групу або переведіть курс.");
      return;
    }
    let payload = form;
    if (needsAssignment) payload = { ...form, semester_number: proposedNumber, assignment: { ...form.assignment, semester_id: teachingSemester.semester_id } };
    if (isNewDiscipline && form.is_elective) payload = { ...form, assignment: undefined };
    if (page === "disciplines" && record) payload = { ...form };
    if (page === "groups") payload = { ...form, department_id: form.department_id || null };
    await onSave(payload);
  };

  return (
    <Modal title={(record ? "Редагувати: " : "Додати: ") + config.title} onClose={onClose} busy={busy}>
      <form onSubmit={submit}>
        {page === "accounts" && (
          <>
            {text("full_name", { required: true, maxLength: 200 })}
            {text("email", { type: "email", required: true, maxLength: 254, placeholder: `name@${db.university.email_domains[0]}` })}
            <Checks
              legend="Ролі облікового запису"
              options={Object.entries(roleNames).filter(([role]) => role !== "admin" && (!dean || role !== "dean"))}
              value={form.roles || []}
              onChange={(roles) => set("roles", roles)}
            />
            {form.roles?.includes("admin") && <p className="muted">Роль адміністратора видає та забирає лише розробник.</p>}
            {form.roles?.includes("student") && select("group_id", db.groups.filter((group) => group.status === "active" || group.group_id === Number(form.group_id)).map((group) => [group.group_id, group.name]))}
            {form.roles?.includes("curator") && (
              <Checks legend="Групи куратора" options={activeGroups.map((group) => [group.group_id, `${group.name} · ${group.course} курс`])} value={form.curated_group_ids || []} onChange={(ids) => set("curated_group_ids", ids)} />
            )}
            <label>
              {labels.faculty}
              <select
                value={form.roles?.includes("student") ? studentGroup?.faculty || "" : form.faculty || ""}
                disabled={form.roles?.includes("student") || dean}
                onChange={(event) => set("faculty", event.target.value)}
              >
                {db.faculties.map((item) => <option key={item.faculty_id} value={item.name}>{item.name}</option>)}
              </select>
            </label>
            {select("status", [["active", "Активний"], ["inactive", "Неактивний"]])}
          </>
        )}
        {page === "groups" && (
          <>
            {text("name", { required: true, maxLength: 80 })}
            <label>
              {labels.faculty}
              <select value={form.faculty} disabled={dean} onChange={(event) => setForm((current) => ({ ...current, faculty: event.target.value, department_id: "" }))}>
                {db.faculties.map((item) => <option key={item.faculty_id} value={item.name}>{item.name}</option>)}
              </select>
            </label>
            {select("department_id", departmentOptions(form.faculty), { required: true })}
            {!db.departments.some((item) => item.faculty === form.faculty) && <p className="muted">На факультеті ще немає кафедр: додайте їх на сторінці «Структура».</p>}
            {text("course", { type: "number", min: 1, max: 6, required: true, disabled: Boolean(record) })}
            {select("program_years", Object.entries(programNames).map(([years, label]) => [Number(years), label]))}
            {text("admission_year", { type: "number", min: 2000, max: 2100, required: true })}
            {text("specialty", { required: true, maxLength: 200 })}
          </>
        )}
        {page === "streams" && (
          <>
            {text("name", { required: true, maxLength: 120 })}
            <Checks legend="Групи потоку" options={activeGroups.map((group) => [group.group_id, `${group.name} · ${group.course} курс · ${group.specialty}`])} value={form.group_ids || []} onChange={(ids) => set("group_ids", ids)} />
          </>
        )}
        {page === "semesters" && (
          <>
            {text("academic_year", { required: true, pattern: "\\d{4}/\\d{4}", placeholder: "2026/2027" })}
            {select("term_number", [[1, "1 семестр"], [2, "2 семестр"]])}
            {text("start_date", { type: "date", required: true })}
            {text("end_date", { type: "date", required: true })}
            <label>
              {labels.is_current}
              <input type="checkbox" checked={Boolean(form.is_current)} disabled={Boolean(record?.is_current)} onChange={(event) => set("is_current", event.target.checked)} />
            </label>
          </>
        )}
        {page === "disciplines" && (
          <>
            {text("name", { required: true, maxLength: 200 })}
            {select("department_id", departmentOptions(""))}
            <label>
              Опис дисципліни
              <textarea maxLength={2000} rows={4} value={form.description || ""} onChange={(event) => set("description", event.target.value)} placeholder="Коротко про зміст і результати навчання" />
            </label>
            {text("syllabus_url", { type: "url", maxLength: 2048, placeholder: "https://...", label: "Посилання на силабус" })}
            {text("credits", { type: "number", min: 1, max: 30, required: true })}
            <label>
              Вибіркова
              <input type="checkbox" checked={Boolean(form.is_elective)} onChange={(event) => set("is_elective", event.target.checked)} />
            </label>
            {record && !form.is_elective && text("semester_number", { type: "number", min: 1, max: 12 })}
            {select("status", [["active", "Активний"], ["inactive", "Неактивний"]])}
            {isNewDiscipline && form.is_elective && (
              <fieldset className="assignment-fieldset">
                <legend>Пропозиція студентам</legend>
                <p className="muted">Каталог визначається автоматично для кожної групи. Викладачів і підгрупи декан призначає після завершення запису.</p>
                <OfferingFields db={db} value={form.offering} onChange={(offering) => set("offering", offering)} />
              </fieldset>
            )}
            {needsAssignment && (
              <fieldset className="assignment-fieldset">
                <legend>Закріплення дисципліни</legend>
                <p className="muted">За курсом і роком вступу система запропонує відповідні семестри та номер семестру.</p>
                <label>
                  Закріпити за
                  <select value={form.assignment.target_type} onChange={(event) => setAssignment("target_type", event.target.value)}>
                    <option value="group">Групою</option>
                    <option value="stream">Потоком</option>
                  </select>
                </label>
                {form.assignment.target_type === "group" ? (
                  <label>
                    Група
                    <select value={form.assignment.group_id} onChange={(event) => setAssignment("group_id", Number(event.target.value))}>
                      {activeGroups.map((group) => <option key={group.group_id} value={group.group_id}>{group.name} · {group.course} курс · вступ {group.admission_year}</option>)}
                    </select>
                  </label>
                ) : (
                  <label>
                    Потік
                    <select value={form.assignment.stream_id} onChange={(event) => setAssignment("stream_id", Number(event.target.value))}>
                      {db.streams.filter((stream) => stream.status === "active").map((stream) => <option key={stream.stream_id} value={stream.stream_id}>{stream.name}</option>)}
                    </select>
                  </label>
                )}
                <label>
                  Викладач
                  <select value={form.assignment.teacher_id} onChange={(event) => setAssignment("teacher_id", Number(event.target.value))}>
                    {db.users.filter((user) => user.roles?.includes("teacher") && user.status === "active").map((user) => <option key={user.user_id} value={user.user_id}>{user.full_name}</option>)}
                  </select>
                </label>
                <label>
                  Семестр для цієї групи
                  <select value={teachingSemester?.semester_id || ""} onChange={(event) => setAssignment("semester_id", Number(event.target.value))}>
                    {eligibleSemesters.map((item) => <option key={item.semester_id} value={item.semester_id}>{item.term_number} семестр · {item.academic_year}</option>)}
                  </select>
                </label>
                <p className="muted">Номер семестру: <strong>{proposedNumber ?? "—"}</strong>. Він визначається автоматично для {targetGroup?.course || "обраного"} курсу.</p>
              </fieldset>
            )}
          </>
        )}
        {page === "accounts" && record && db.me.role === "admin" && <ReservePassword user={record} />}
        <Actions busy={busy || (isNewDiscipline && form.is_elective && !form.offering.semester_id)} onClose={onClose} error={error || serverError} />
      </form>
    </Modal>
  );
}
