import { Fragment, useState } from "react";
import { Pencil, Trash2, UserCheck, ListChecks } from "lucide-react";
import { formatDate } from "../format";
import { validateGrade, lessonTypes } from "../domain";
import Modal from "./Modal";
import { Actions } from "./ui";

function InlineGradeEditor({ grade, lesson, student, busy, locked, onSave, onClose }) {
  const [value, setValue] = useState(grade?.value ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const maximum = lesson.max_score || 100;
  const range = `Введіть ціле число від 0 до ${maximum}.`;
  return (
    <form
      className="inline-grade-editor"
      onSubmit={async (event) => {
        event.preventDefault();
        const message = validateGrade(value, reason, !!grade || locked, maximum);
        if (message) {
          setError(message);
          return;
        }
        const ok = await onSave(
          locked ? "/grade_corrections" : grade ? `/grades/${grade.grade_id}` : "/grades",
          locked ? "POST" : grade ? "PATCH" : "POST",
          locked ? { student_id: student.user_id, lesson_id: lesson.lesson_id, proposed_value: Number(value), reason } : { student_id: student.user_id, lesson_id: lesson.lesson_id, value: Number(value), reason },
        );
        if (ok) onClose();
        else setError("Оцінку не збережено. Перевірте повідомлення вище.");
      }}
    >
      <strong>{student.full_name} · {lesson.topic}</strong>
      <div className="inline-grade-controls">
        <label>
          Бал 0–{maximum}
          <input
            autoFocus type="text" inputMode="numeric" pattern="[0-9]*" value={value}
            onChange={(event) => {
              const next = event.target.value;
              if (next === "" || /^\d{1,3}$/.test(next)) {
                setValue(next);
                setError(next !== "" && Number(next) > maximum ? range : "");
              } else setError(range);
            }}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text").trim();
              if (!/^\d+$/.test(pasted) || Number(pasted) > maximum) {
                event.preventDefault();
                setError(range);
              }
            }}
          />
        </label>
        {(grade || locked) && <label>Причина виправлення<input value={reason} maxLength={255} onChange={(event) => setReason(event.target.value)} placeholder="Причина (мінімум 5 символів)" /></label>}
        <button className="primary" disabled={busy}>{locked ? "Надіслати запит" : "Зберегти"}</button>
        <button type="button" onClick={onClose}>Скасувати</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

// Оцінки всієї групи однією формою; зміна наявної оцінки потребує причини.
function BulkGrades({ db, lesson, students, busy, serverError, onClose, onAction }) {
  const maximum = lesson.max_score || 100;
  const existing = Object.fromEntries(students.map((student) => [student.user_id, db.grades.find((item) => item.student_id === student.user_id && item.lesson_id === lesson.lesson_id)?.value]));
  const [values, setValues] = useState(() => Object.fromEntries(students.map((student) => [student.user_id, existing[student.user_id] ?? ""])));
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const changed = students.filter((student) => values[student.user_id] !== "" && Number(values[student.user_id]) !== existing[student.user_id]);
  const edits = changed.some((student) => existing[student.user_id] !== undefined);
  return (
    <Modal title={`Оцінки списком: ${lesson.topic}`} onClose={onClose} busy={busy}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const invalid = changed.find((student) => !/^\d+$/.test(String(values[student.user_id])) || Number(values[student.user_id]) > maximum);
          if (invalid) {
            setError(`${invalid.full_name}: введіть ціле число від 0 до ${maximum}.`);
            return;
          }
          if (edits && reason.trim().length < 5) {
            setError("Ви змінюєте наявні оцінки: вкажіть причину (щонайменше 5 символів).");
            return;
          }
          setError("");
          const ok = await onAction(`/lessons/${lesson.lesson_id}/bulk`, "POST", { grades: changed.map((student) => ({ student_id: student.user_id, value: Number(values[student.user_id]) })), reason: reason.trim() || undefined }, "Оцінки збережено.");
          if (ok) onClose();
        }}
      >
        <p className="muted">Порожнє поле не змінює оцінку. Максимум — {maximum}. Усі зміни зберігаються разом.</p>
        {students.map((student, index) => (
          <label className="bulk-row" key={student.user_id}>
            <span>{student.full_name}</span>
            <input autoFocus={index === 0} inputMode="numeric" aria-label={`Оцінка ${student.full_name}`} value={values[student.user_id]} onChange={(event) => /^\d{0,3}$/.test(event.target.value) && setValues((current) => ({ ...current, [student.user_id]: event.target.value }))} />
          </label>
        ))}
        {edits && <label>Причина виправлення<input maxLength={255} value={reason} onChange={(event) => setReason(event.target.value)} /></label>}
        <Actions busy={busy || !changed.length} onClose={onClose} error={error || serverError} submit={`Зберегти (${changed.length})`} />
      </form>
    </Modal>
  );
}

function LessonSettings({ db, assignment, lesson, busy, serverError, onClose, onAction }) {
  const semester = db.semesters.find((item) => item.semester_id === assignment.semester_id);
  const [form, setForm] = useState({ topic: lesson.topic, lesson_date: lesson.lesson_date, lesson_type: lesson.lesson_type, max_score: lesson.max_score || 100 });
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const affectsGrades = db.grades.some((grade) => grade.lesson_id === lesson.lesson_id)
    && (form.lesson_type !== lesson.lesson_type || Number(form.max_score) !== (lesson.max_score || 100));
  const set = (key, value) => {
    if (key === "lesson_type" || key === "max_score") setConfirmed(false);
    setForm((current) => ({ ...current, [key]: value }));
  };
  return (
    <Modal title="Редагувати заняття" onClose={onClose} busy={busy}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (affectsGrades && (!confirmed || reason.trim().length < 5)) return;
          const body = { ...form, max_score: Number(form.max_score) };
          if (affectsGrades) Object.assign(body, { reason: reason.trim(), confirm_scoring: confirmed });
          const ok = await onAction(`/lessons/${lesson.lesson_id}`, "PATCH", body, "Заняття оновлено.");
          if (ok) onClose();
        }}
      >
        <label>Тема<input autoFocus required minLength={3} maxLength={160} value={form.topic} onChange={(event) => set("topic", event.target.value)} /></label>
        <label>Дата<input type="date" required min={semester.start_date} max={semester.end_date} value={form.lesson_date} onChange={(event) => set("lesson_date", event.target.value)} /></label>
        <label>Тип<select value={form.lesson_type} onChange={(event) => set("lesson_type", event.target.value)}>{lessonTypes.map((type) => <option key={type}>{type}</option>)}</select></label>
        <label>Максимум балів<input type="number" required min="1" max="100" value={form.max_score} onChange={(event) => set("max_score", event.target.value)} /></label>
        {affectsGrades && (
          <fieldset className="assignment-fieldset">
            <legend>Перерахунок балів</legend>
            <label>Причина зміни<textarea required minLength={5} maxLength={255} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <label className="check-choice"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> Підтверджую перерахунок семестрових балів</label>
          </fieldset>
        )}
        <Actions busy={busy || (affectsGrades && (!confirmed || reason.trim().length < 5))} onClose={onClose} error={serverError} />
      </form>
    </Modal>
  );
}

export default function TeacherLessonCard({ db, assignment, lesson, students, busy, serverError, onAction, onOpen, defaultOpen = false, tools = true }) {
  const [open, setOpen] = useState(defaultOpen);
  const [editing, setEditing] = useState(null);
  const [dialog, setDialog] = useState(null);
  const locked = db.semesters.find((term) => term.semester_id === assignment.semester_id)?.end_date < db.today;
  const gradeOf = (student) => db.grades.find((grade) => grade.student_id === student.user_id && grade.lesson_id === lesson.lesson_id);
  const attendanceOf = (student) => db.attendance.find((item) => item.student_id === student.user_id && item.lesson_id === lesson.lesson_id);
  const graded = students.filter(gradeOf).length;
  const unmarked = students.filter((student) => attendanceOf(student)?.status === "unmarked").length;
  const groupName = lesson.group_id ? assignment.roster_group_names?.[lesson.group_id] : assignment.target_name_at_assignment || "Увесь потік";
  const hasGrades = db.grades.some((grade) => grade.lesson_id === lesson.lesson_id);
  const openDialog = (name) => {
    onOpen?.();
    setDialog(name);
  };
  return (
    <div className="lesson-accordion">
      <button className={`lesson-card ${open ? "selected" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="lesson-date">{formatDate(lesson.lesson_date)}</span>
        <strong>{lesson.topic}</strong>
        <small>{groupName} · оцінено {graded}/{students.length} {open ? "▲" : "▼"}</small>
      </button>
      {open && (
        <div className="lesson-accordion-body">
          {tools && !locked && (
            <div className="lesson-tools">
              <button disabled={busy || !unmarked} onClick={() => onAction(`/lessons/${lesson.lesson_id}/bulk`, "POST", { attendance: "present" }, "Непозначених студентів відмічено присутніми.")}><UserCheck size={15} /> Усі присутні</button>
              <button disabled={busy || !students.length} onClick={() => openDialog("grades")}><ListChecks size={15} /> Оцінки списком</button>
              <button onClick={() => openDialog("settings")}><Pencil size={15} /> Редагувати</button>
              {!hasGrades && <button className="danger outline" disabled={busy} onClick={() => window.confirm(`Видалити заняття «${lesson.topic}»? Позначки відвідуваності теж зникнуть.`) && onAction(`/lessons/${lesson.lesson_id}`, "DELETE", undefined, "Заняття видалено.")}><Trash2 size={15} /> Видалити</button>}
            </div>
          )}
          <div className="table-wrap">
            <table className="unified-table mobile-stack-table">
              <thead><tr><th>Студент</th><th>Група</th><th>Оцінка</th><th>Відвідуваність</th></tr></thead>
              <tbody>
                {students.map((student) => {
                  const grade = gradeOf(student);
                  const attendance = attendanceOf(student);
                  const status = attendance?.status === "present" ? "present" : attendance?.status === "absent" ? `absent:${attendance.reason}` : "unmarked";
                  return (
                    <Fragment key={student.user_id}>
                      <tr>
                        <td data-label="Студент"><strong>{student.full_name}</strong></td>
                        <td data-label="Група">{assignment.roster_group_names?.[assignment.student_group_ids?.[student.user_id]]}</td>
                        <td data-label="Оцінка"><button className={`grade-cell ${grade ? "filled" : "empty-cell"}`} onClick={() => setEditing(editing === student.user_id ? null : student.user_id)}>{grade ? `${grade.value} / ${lesson.max_score || 100}` : "Оцінити"}</button></td>
                        <td data-label="Відвідуваність">
                          <select aria-label={`Відвідуваність ${student.full_name}, ${lesson.topic}`} value={status} disabled={busy || locked || !attendance}
                            onChange={(event) => {
                              const [next, reason] = event.target.value.split(":");
                              if (next !== "unmarked") onAction(`/attendance/${attendance.attendance_id}`, "PATCH", { status: next, reason: reason || undefined }, "Відвідуваність збережено.");
                            }}>
                            <option value="unmarked" disabled>Не позначено</option>
                            <option value="present">Присутній</option>
                            <option value="absent:поважна">Пропуск · поважна</option>
                            <option value="absent:неповажна">Пропуск · неповажна</option>
                          </select>
                        </td>
                      </tr>
                      {editing === student.user_id && (
                        <tr className="inline-editor-row"><td colSpan={4}>
                          <InlineGradeEditor grade={grade} lesson={lesson} student={student} busy={busy} locked={locked} onClose={() => setEditing(null)} onSave={(path, method, body) => onAction(path, method, body, locked ? "Запит на виправлення подано деканату." : "Оцінку збережено.")} />
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!students.length && <div className="empty"><h3>Студентів для заняття немає</h3></div>}
        </div>
      )}
      {dialog === "grades" && <BulkGrades db={db} lesson={lesson} students={students} busy={busy} serverError={serverError} onClose={() => setDialog(null)} onAction={onAction} />}
      {dialog === "settings" && <LessonSettings db={db} assignment={assignment} lesson={lesson} busy={busy} serverError={serverError} onClose={() => setDialog(null)} onAction={onAction} />}
    </div>
  );
}
