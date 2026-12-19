import { useState } from "react";
import { Plus } from "lucide-react";
import Modal from "./Modal";
import OfferingFields, { offeringDefaults } from "./OfferingFields";
import { Actions, Badge, Empty, Head } from "./ui";
import { formatDate, plural } from "../format";

const states = { open: "Триває запис або формування", formed: "Підгрупи сформовано", cancelled: "Не відкрито" };

function OfferingEditor({ db, offering, disciplines, busy, serverError, onClose, onAction }) {
  const [disciplineId, setDisciplineId] = useState(offering?.discipline_id || disciplines[0]?.discipline_id || "");
  const [value, setValue] = useState(offering || offeringDefaults(db));
  return (
    <Modal title={offering ? "Змінити пропозицію" : "Нова пропозиція"} onClose={onClose} busy={busy}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const path = offering ? `/elective_offerings/${offering.offering_id}` : "/elective_offerings";
          const ok = await onAction(path, offering ? "PATCH" : "POST", { ...value, discipline_id: Number(disciplineId) }, "Пропозицію збережено.");
          if (ok) onClose();
        }}
      >
        <label>
          Вибіркова дисципліна
          <select value={disciplineId} disabled={Boolean(offering)} onChange={(event) => setDisciplineId(Number(event.target.value))}>
            {disciplines.map((item) => <option key={item.discipline_id} value={item.discipline_id}>{item.name}</option>)}
          </select>
        </label>
        <OfferingFields db={db} value={value} onChange={setValue} lockSemester={Boolean(offering)} />
        <Actions busy={busy || !disciplineId || !value.semester_id} onClose={onClose} error={serverError} />
      </form>
    </Modal>
  );
}

// Формування підгруп: декан задає їхню кількість, переміщує студентів і призначає викладачів.
function Formation({ db, offering, discipline, busy, serverError, onClose, onAction }) {
  const teachers = db.users.filter((user) => user.roles?.includes("teacher") && user.status === "active");
  const students = (db.formation?.[offering.offering_id] || [])
    .filter((item) => item.status === "approved")
    .sort((a, b) => `${a.faculty} ${a.group_name} ${a.full_name}`.localeCompare(`${b.faculty} ${b.group_name} ${b.full_name}`, "uk"));
  const existing = db.teaching_assignments.filter((item) => item.offering_id === offering.offering_id);
  const blank = (number) => ({ key: `new-${number}`, name: `${discipline.name.slice(0, 100)} · ${number}`, teacher_id: teachers[0]?.user_id || "" });
  const [groups, setGroups] = useState(() =>
    existing.length
      ? existing.map((item) => ({ key: String(item.assignment_id), assignment_id: item.assignment_id, name: item.subgroup_name, teacher_id: item.teacher_id }))
      : [blank(1)],
  );
  const [placement, setPlacement] = useState(() =>
    Object.fromEntries(
      students.map((student) => {
        const current = existing.find((item) => item.roster_student_ids.includes(student.student_id));
        return [student.student_id, current ? String(current.assignment_id) : existing.length ? "" : "new-1"];
      }),
    ),
  );
  const [count, setCount] = useState(groups.length);
  const update = (key, field, value) => setGroups((current) => current.map((item) => (item.key === key ? { ...item, [field]: value } : item)));
  // Рівномірний поділ: студенти однієї групи лишаються поруч.
  const distribute = () => {
    const total = Math.max(existing.length || 1, Math.min(Math.max(1, Number(count) || 1), students.length || 1));
    const next = Array.from({ length: total }, (_, index) => groups[index] || blank(index + 1));
    const slotFor = (index) => Math.floor((index * total) / students.length);
    setGroups(next);
    setCount(total);
    setPlacement(Object.fromEntries(students.map((student, index) => [student.student_id, next[slotFor(index)].key])));
  };
  const unplaced = students.filter((student) => !groups.some((group) => group.key === placement[student.student_id])).length;
  return (
    <Modal title={`Підгрупи: ${discipline.name}`} className="wide-dialog" onClose={onClose} busy={busy}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const subgroups = groups
            .map((group) => ({
              assignment_id: group.assignment_id,
              name: group.name,
              teacher_id: Number(group.teacher_id),
              student_ids: students.filter((student) => placement[student.student_id] === group.key).map((student) => student.student_id),
            }))
            // Порожні нові підгрупи не створюються.
            .filter((group) => group.assignment_id || group.student_ids.length);
          const ok = await onAction(`/elective_offerings/${offering.offering_id}/subgroups`, "POST", { subgroups }, "Підгрупи збережено.");
          if (ok) onClose();
        }}
      >
        <p className="muted">Погоджених студентів: {students.length}. Мінімуму й максимуму немає: розмір підгруп визначаєте ви.</p>
        <div className="inline-grade-controls">
          <label>Кількість підгруп<input type="number" min="1" value={count} onChange={(event) => setCount(event.target.value)} /></label>
          <button type="button" onClick={distribute} disabled={!students.length || students.some((student) => student.placement_locked)}>Поділити порівну</button>
        </div>
        {students.some((student) => student.placement_locked) && <p className="muted">Студенти з оцінками або відміченою відвідуваністю залишаються у своїх підгрупах.</p>}
        {groups.map((group, index) => (
          <fieldset className="assignment-fieldset" key={group.key}>
            <legend>
              Підгрупа {index + 1} · {students.filter((student) => placement[student.student_id] === group.key).length} {plural(students.filter((student) => placement[student.student_id] === group.key).length, "студент", "студенти", "студентів")}
            </legend>
            <label>Назва<input required minLength={2} maxLength={120} value={group.name} onChange={(event) => update(group.key, "name", event.target.value)} /></label>
            <label>
              Викладач
              <select value={group.teacher_id} onChange={(event) => update(group.key, "teacher_id", Number(event.target.value))}>
                {teachers.map((user) => <option key={user.user_id} value={user.user_id}>{user.full_name}</option>)}
              </select>
            </label>
          </fieldset>
        ))}
        <button type="button" onClick={() => { setGroups((current) => [...current, blank(current.length + 1)]); setCount(groups.length + 1); }}>
          <Plus size={15} /> Додати підгрупу
        </button>
        <div className="table-wrap">
          <table className="mobile-stack-table">
            <thead><tr><th>Студент</th><th>Група</th><th>Факультет</th><th>Підгрупа</th></tr></thead>
            <tbody>
              {students.map((student) => (
                <tr key={student.student_id}>
                  <td data-label="Студент">{student.full_name}</td>
                  <td data-label="Група">{student.group_name}</td>
                  <td data-label="Факультет">{student.faculty}</td>
                  <td data-label="Підгрупа">
                    <select disabled={student.placement_locked} aria-label={`Підгрупа для ${student.full_name}`} value={placement[student.student_id] || ""} onChange={(event) => setPlacement((current) => ({ ...current, [student.student_id]: event.target.value }))}>
                      <option value="">Не розподілено</option>
                      {groups.map((group, index) => <option key={group.key} value={group.key}>{index + 1}. {group.name}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {unplaced > 0 && <p className="error">Не розподілено студентів: {unplaced}.</p>}
        <Actions busy={busy || !students.length || unplaced > 0} onClose={onClose} error={serverError} submit="Зберегти підгрупи" />
      </form>
    </Modal>
  );
}

export default function Subgroups({ db, busy, serverError, onAction, onOpen }) {
  const [editing, setEditing] = useState(null);
  const [forming, setForming] = useState(null);
  const dean = db.me.role === "dean";
  const ownDepartments = new Set(db.departments.filter((item) => !dean || item.faculty === db.me.faculty).map((item) => item.department_id));
  const disciplines = db.disciplines.filter((item) => item.is_elective && item.status === "active" && ownDepartments.has(item.department_id));
  const offerings = (db.elective_offerings || [])
    .map((offering) => ({ offering, discipline: db.disciplines.find((item) => item.discipline_id === offering.discipline_id), term: db.semesters.find((item) => item.semester_id === offering.semester_id) }))
    .filter(({ discipline }) => discipline && ownDepartments.has(discipline.department_id))
    .sort((a, b) => b.term.start_date.localeCompare(a.term.start_date) || a.discipline.name.localeCompare(b.discipline.name, "uk"));
  const open = (setter, value) => {
    onOpen();
    setter(value);
  };
  return (
    <>
      <Head
        eyebrow={dean ? `ДЕКАНАТ · ${db.me.faculty}` : "ВИБІРКОВІ ДИСЦИПЛІНИ"}
        title="Пропозиції та підгрупи"
        lead={dean ? "Дисципліни кафедр вашого факультету. Після завершення запису й погодження заявок сформуйте підгрупи: до них входять студенти всіх факультетів, які обрали дисципліну." : "Кому й на який семестр пропонуються вибіркові. Підгрупи формує декан факультету кафедри."}
        action={<button className="primary" disabled={!disciplines.length} onClick={() => open(setEditing, {})}><Plus size={16} /> Нова пропозиція</button>}
      />
      <section className="panel record-list">
        {offerings.map(({ offering, discipline, term }) => {
          const list = db.formation?.[offering.offering_id] || [];
          const pending = list.filter((item) => item.status === "pending").length;
          const approved = list.filter((item) => item.status === "approved").length;
          const subgroups = db.teaching_assignments.filter((item) => item.offering_id === offering.offering_id);
          const finished = term.end_date < db.today;
          const closed = offering.enrollment_deadline < db.today;
          const placed = new Set(subgroups.flatMap((item) => item.roster_student_ids));
          const waiting = list.filter((item) => item.status === "approved" && !placed.has(item.student_id)).length;
          return (
            <article className="correction-card" key={offering.offering_id}>
              <div>
                <strong>{discipline.name}</strong>
                <small>{term.term_number} семестр · {term.academic_year} · запис {formatDate(offering.enrollment_start)} — {formatDate(offering.enrollment_deadline)}</small>
                <small>Курси: {offering.courses.join(", ")} · кафедри: {offering.department_ids.map((id) => db.departments.find((item) => item.department_id === id)?.name).filter(Boolean).join(", ")}</small>
                {dean && <p>Погоджено: {approved} · очікують рішення: {pending}{waiting && offering.status === "formed" ? ` · ще не розподілено: ${waiting}` : ""}</p>}
                {subgroups.map((item) => <small key={item.assignment_id}>{item.subgroup_name}: {item.roster_student_ids.length} · {db.users.find((user) => user.user_id === item.teacher_id)?.full_name}</small>)}
                {dean && offering.status !== "cancelled" && !finished && (!closed || pending > 0) && (
                  <small>{!closed ? "Підгрупи можна формувати після завершення запису." : "Спершу декани факультетів мають розглянути всі заявки."}</small>
                )}
              </div>
              <div className="row-actions">
                <Badge value={offering.status === "cancelled" ? "rejected" : offering.status === "formed" ? "approved" : "pending"} label={states[offering.status]} />
                {offering.status === "open" && !finished && <button onClick={() => open(setEditing, offering)}>Змінити</button>}
                {dean && offering.status !== "cancelled" && !finished && (
                  <button className="primary" disabled={!closed || pending > 0 || !approved} onClick={() => open(setForming, { offering, discipline })}>
                    {offering.status === "formed" ? "Змінити підгрупи" : "Сформувати підгрупи"}
                  </button>
                )}
                {offering.status !== "cancelled" && !finished && !subgroups.some((item) => db.lessons.some((lesson) => lesson.assignment_id === item.assignment_id)) && (
                  <button className="danger outline" disabled={busy} onClick={() => window.confirm(`Не відкривати «${discipline.name}»? Заявки буде відхилено, студенти отримають сповіщення.`) && onAction(`/elective_offerings/${offering.offering_id}/cancel`, "POST", {}, "Пропозицію скасовано.")}>Не відкривати</button>
                )}
              </div>
            </article>
          );
        })}
        {!offerings.length && <Empty title="Пропозицій ще немає" text="Створіть вибіркову дисципліну кафедри та пропозицію на семестр." />}
      </section>
      {editing && <OfferingEditor db={db} offering={editing.offering_id ? editing : null} disciplines={editing.offering_id ? db.disciplines : disciplines} busy={busy} serverError={serverError} onClose={() => setEditing(null)} onAction={onAction} />}
      {forming && <Formation db={db} offering={forming.offering} discipline={forming.discipline} busy={busy} serverError={serverError} onClose={() => setForming(null)} onAction={onAction} />}
    </>
  );
}
