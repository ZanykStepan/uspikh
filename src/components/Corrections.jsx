import { useState } from "react";
import { formatDate, formatDateTime } from "../format";
import { weightScheme, todayKyiv } from "../domain";
import { WeightEditor } from "./Weights";

const termOf = (db, assignment) => db.semesters.find((item) => item.semester_id === assignment.semester_id);
const subjectName = (db, id) => db.disciplines.find((item) => item.discipline_id === id)?.name;
// Чи керує деканат цим журналом (чужі підгрупи вибіркових доступні лише для перегляду).
const managed = (db, assignment) => {
  if (!assignment.offering_id) return true;
  const discipline = db.disciplines.find((item) => item.discipline_id === assignment.discipline_id);
  return db.departments.find((item) => item.department_id === discipline?.department_id)?.faculty === db.me.faculty;
};

// Журнали завершених семестрів, для яких викладач так і не встановив ваги.
function MissingWeights({ db, busy, serverError, onAction, onOpen }) {
  const [editing, setEditing] = useState(null);
  const rows = db.teaching_assignments.filter((assignment) => {
    const term = termOf(db, assignment);
    return term && term.end_date < todayKyiv() && managed(db, assignment) && !weightScheme(db, assignment);
  });
  return (
    <section className="panel historic-exam">
      <h2>Відсутні ваги завершених семестрів</h2>
      <p className="muted">Без ваг семестровий бал не обчислюється. Деканат може задати лише відсутні ваги та має пояснити причину.</p>
      {rows.map((assignment) => (
        <div className="structure-row" key={assignment.assignment_id}>
          <div>
            <strong>{subjectName(db, assignment.discipline_id)} · {assignment.target_name_at_assignment}</strong>
            <small className="muted">{termOf(db, assignment).academic_year}, {termOf(db, assignment).term_number} семестр</small>
          </div>
          <button onClick={() => { onOpen(); setEditing(assignment); }}>Задати ваги</button>
        </div>
      ))}
      {!rows.length && <p className="muted">Усі завершені журнали мають ваги.</p>}
      {editing && (
        <WeightEditor
          db={db}
          assignment={editing}
          busy={busy}
          serverError={serverError}
          needsReason
          onClose={() => setEditing(null)}
          onSave={async (body) => {
            const ok = await onAction("/weight_schemes", "POST", body, "Ваги збережено. Бали перераховано.");
            if (ok) setEditing(null);
            return ok;
          }}
        />
      )}
    </section>
  );
}

function MissingExam({ db, busy, onAction }) {
  const choices = db.teaching_assignments.flatMap((assignment) => {
    const term = termOf(db, assignment);
    if (!term || term.end_date >= todayKyiv() || !managed(db, assignment) || (weightScheme(db, assignment)?.weights?.["Екзамен"] || 0) === 0) return [];
    const exams = db.lessons.filter((lesson) => lesson.assignment_id === assignment.assignment_id && lesson.lesson_type === "Екзамен");
    // Підгрупа вибіркової — єдине ціле; в інших журналах екзамен відновлюється для кожної групи.
    if (assignment.offering_id)
      return exams.length ? [] : [{ key: `${assignment.assignment_id}:0`, assignment, groupId: null, label: assignment.subgroup_name, term }];
    return (assignment.roster_group_ids || [])
      .filter((groupId) => !exams.some((lesson) => !lesson.group_id || lesson.group_id === groupId))
      .map((groupId) => ({ key: `${assignment.assignment_id}:${groupId}`, assignment, groupId, label: db.groups.find((item) => item.group_id === groupId)?.name, term }));
  });
  const [selected, setSelected] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  // Якщо вибраний варіант уже відновлено, береться наступний.
  const chosen = choices.find((choice) => choice.key === selected) || choices[0];
  return (
    <section className="panel historic-exam">
      <h2>Відновити пропущений екзамен</h2>
      <p className="muted">Якщо обов’язкове екзаменаційне заняття не було створене до закриття семестру, деканат додає його з причиною. Викладач подає запити на оцінки для погодження.</p>
      {chosen ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (reason.trim().length < 5) {
              setError("Поясніть причину щонайменше п’ятьма символами.");
              return;
            }
            const ok = await onAction(
              "/lessons",
              "POST",
              { assignment_id: chosen.assignment.assignment_id, group_id: chosen.groupId, lesson_type: "Екзамен", lesson_date: chosen.term.end_date, topic: "Підсумковий екзамен", max_score: 100, reason: reason.trim() },
              "Екзаменаційне заняття відновлено.",
            );
            if (ok) {
              setSelected("");
              setReason("");
              setError("");
            }
          }}
        >
          <label>
            Дисципліна й група
            <select value={chosen.key} onChange={(event) => setSelected(event.target.value)}>
              {choices.map((choice) => (
                <option key={choice.key} value={choice.key}>
                  {subjectName(db, choice.assignment.discipline_id)} · {choice.label} · {choice.term.academic_year}, {choice.term.term_number} семестр
                </option>
              ))}
            </select>
          </label>
          <label>Причина відновлення<textarea value={reason} maxLength={255} onChange={(event) => setReason(event.target.value)} placeholder="Екзамен не внесено до журналу вчасно" /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>Відновити екзамен</button>
        </form>
      ) : (
        <p className="muted">Пропущених екзаменаційних занять немає.</p>
      )}
    </section>
  );
}

export default function Corrections({ db, role, busy, serverError, onAction, onOpen }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase("uk");
  const details = (request) => {
    const lesson = db.lessons.find((item) => item.lesson_id === request.lesson_id);
    const assignment = db.teaching_assignments.find((item) => item.assignment_id === lesson?.assignment_id);
    return { lesson, subject: subjectName(db, assignment?.discipline_id), student: db.users.find((item) => item.user_id === request.student_id) };
  };
  const rows = [...(db.grade_correction_requests || [])].reverse().filter((request) => {
    const { lesson, subject, student } = details(request);
    return !query || `${student?.full_name || ""} ${subject || ""} ${lesson?.topic || ""}`.toLocaleLowerCase("uk").includes(query);
  });
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">ІСТОРИЧНІ ОЦІНКИ</p>
          <h1>{role === "dean" ? "Погодження виправлень" : "Мої запити на виправлення"}</h1>
          <p className="muted">Після завершення семестру оцінка змінюється лише за запитом викладача та рішенням деканату. Усі дії записуються в історію.</p>
        </div>
      </div>
      {role === "dean" && <MissingWeights db={db} busy={busy} serverError={serverError} onAction={onAction} onOpen={onOpen} />}
      {role === "dean" && <MissingExam db={db} busy={busy} onAction={onAction} />}
      <div className="toolbar"><label className="field-inline">Пошук<input type="search" aria-label="Пошук запиту на виправлення" placeholder="Студент, дисципліна або заняття" value={search} onChange={(event) => setSearch(event.target.value)} /></label></div>
      <section className="panel correction-list">
        {rows.map((request) => {
          const { lesson, subject, student } = details(request);
          return (
            <article className="correction-card" key={request.request_id}>
              <div>
                <strong>{student?.full_name} · {subject}</strong>
                <small>{lesson?.topic} · {formatDate(lesson?.lesson_date)}</small>
                <p>{request.previous_value ?? "Немає оцінки"} → {request.proposed_value} / {lesson?.max_score || 100} · {request.reason}</p>
                <small>Подав {db.users.find((item) => item.user_id === request.requested_by)?.full_name} · {formatDateTime(request.requested_at)}</small>
              </div>
              <div className="row-actions">
                <span className={`badge status-${request.status}`}>{request.status === "pending" ? "Очікує" : request.status === "approved" ? "Погоджено" : "Відхилено"}</span>
                {role === "dean" && request.status === "pending" && (
                  <>
                    <button className="primary" disabled={busy} onClick={() => onAction(`/grade_corrections/${request.request_id}`, "PATCH", { status: "approved" }, "Виправлення погоджено.")}>Погодити</button>
                    <button disabled={busy} onClick={() => onAction(`/grade_corrections/${request.request_id}`, "PATCH", { status: "rejected" }, "Запит відхилено.")}>Відхилити</button>
                  </>
                )}
              </div>
            </article>
          );
        })}
        {!rows.length && <div className="empty"><h3>Запитів поки немає</h3></div>}
      </section>
    </>
  );
}
