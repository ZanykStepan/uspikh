import { lessonAppliesToStudent } from "../shared/academic.mjs";
import { useState, useEffect, useCallback, useRef } from "react";
import { formatDate, formatDateTime, formatScore, plural, auditLabel, auditDetail } from "./format";
import { BookOpen, Plus, Check, History, Download, CalendarCheck, TriangleAlert, Users, Layers, Bell, BarChart3 } from "lucide-react";
import Layout, { allowedPage } from "./components/Layout";
import StudentJournal from "./components/StudentJournal";
import DisciplineInfo, { DisciplineDetailsEditor } from "./components/DisciplineInfo";
import TeacherLessonCard from "./components/TeacherLessonCard";
import Login from "./components/Login";
import PasswordModal from "./components/PasswordModal";
import ImportStudents from "./components/ImportStudents";
import SemesterScores from "./components/SemesterScores";
import Progression from "./components/Progression";
import StudentRecordCard from "./components/StudentRecordCard";
import DeanRecords from "./components/DeanRecords";
import DebtManagement from "./components/DebtManagement";
import Corrections from "./components/Corrections";
import Cohorts from "./components/Cohorts";
import Graduations from "./components/Graduations";
import Electives from "./components/Electives";
import ElectiveLimits from "./components/ElectiveLimits";
import Subgroups from "./components/Subgroups";
import Structure from "./components/Structure";
import Security from "./components/Security";
import Assignments from "./components/Assignments";
import { AdminTable, AdminEditor, directoryConfig } from "./components/Directory";
import Modal from "./components/Modal";
import { Badge, Empty, Head } from "./components/ui";
import { WeightEditor, WeightSummary } from "./components/Weights";
import { request, UNAUTHORIZED } from "./api";
import { listenNotifications } from "./notifications";
import { visibleSemesters } from "./semesterOptions";
import { setToday, assignmentGroupIds, lessonTypes, scoreBreakdown, semesterLessons, weightScheme, normalizedGrade, gradeScales, defaultScale, todayKyiv } from "./domain";

const shortDate = (value) => formatDate(value);
function Metric({ label, value, note, Icon = BarChart3 }) { return <section className="stat"><div className="stat-label">{label}<Icon size={18}/></div><strong>{value}</strong><small>{note}</small></section>; }
function gradeFor(db, studentId, lessonId) { return db.grades.find((g) => g.student_id === studentId && g.lesson_id === lessonId); }
function assignmentName(db, a) { return (db.disciplines.find((d) => d.discipline_id === a.discipline_id)?.name || "Дисципліна") + " · " + (a.target_name_at_assignment || (a.stream_id ? db.streams.find((s) => s.stream_id === a.stream_id)?.name || "Потік" : db.groups.find((g) => g.group_id === a.group_id)?.name || "Група")); }
function saveCSV(name, rows) {
  const cell = (v) => { let text = String(v ?? ""); if (/^[=+\-@\t\r]/.test(text)) text = "'" + text; return '"' + text.replaceAll('"', '""') + '"'; };
  const csv = "\ufeff" + rows.map((row) => row.map(cell).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

const loginErrors = { domain: "Дозволено лише університетські облікові записи.", not_registered: "Цей обліковий запис не зареєстровано адміністратором.", state: "Сеанс входу завершився. Спробуйте ще раз.", google: "Google не підтвердив вхід. Спробуйте ще раз." };
const SESSION_KEYS = ["uspikh-token", "uspikh-user-id", "uspikh-semester"];
function saveSession({ token, user }) {
  sessionStorage.setItem("uspikh-token", token);
  sessionStorage.setItem("uspikh-user-id", String(user.user_id));
}
// Повернення після Google: одноразовий код обмінюється на сеанс, а з адреси одразу прибирається.
const pendingLogin = (() => {
  if (!location.hash.startsWith("#/auth/callback")) return null;
  const params = new URLSearchParams(location.hash.split("?")[1] || "");
  const code = params.get("code");
  history.replaceState(null, "", location.pathname + "#overview");
  const failed = (message) => { sessionStorage.setItem("uspikh-login-error", message); return null; };
  if (!code) return failed(loginErrors[params.get("error")] || "Не вдалося увійти.");
  return request("/auth/exchange", { method: "POST", body: { code } }).then((session) => { saveSession(session); return session; }, (error) => failed(error.message));
})();

export default function App() {
  const [page, setPage] = useState(location.hash.slice(1) || "overview");
  const [theme, setTheme] = useState(localStorage.getItem("uspikh-theme-v2") || "light");
  const [userId, setUserId] = useState(Number(sessionStorage.getItem("uspikh-user-id") || 0));
  const [loggedIn, setLoggedIn] = useState(Boolean(sessionStorage.getItem("uspikh-token")));
  const [semester, setSemester] = useState(Number(sessionStorage.getItem("uspikh-semester") || 0));
  const [db, setDb] = useState(null);
  const reloadVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [passwordModal, setPasswordModal] = useState(null);
  const [mustChange, setMustChange] = useState(false);
  const [exchanging, setExchanging] = useState(Boolean(pendingLogin));
  const [version, setVersion] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [assignmentId, setAssignmentId] = useState(null);
  const [teacherGroupId, setTeacherGroupId] = useState(0);
  const [selectionSearch, setSelectionSearch] = useState("");
  const [teacherStudentSearch, setTeacherStudentSearch] = useState("");
  const [disciplineId, setDisciplineId] = useState(null);
  const [studentDisciplineSearch,setStudentDisciplineSearch]=useState("");
  const [studentDisciplineOpen,setStudentDisciplineOpen]=useState(false);
  const [lessonId, setLessonId] = useState(null);
  const [studentId, setStudentId] = useState(null);
  const [journalView, setJournalView] = useState("lessons");
  const [curatorGroupId, setCuratorGroupId] = useState(null);
  const [curatorSearch, setCuratorSearch] = useState("");
  const [curatorGroupSearch, setCuratorGroupSearch] = useState("");
  const [modal, setModal] = useState(null);
  const go = (next) => { location.hash = next; setPage(next); setError(""); };
  // Кожне нове вікно відкривається без помилок попередніх дій.
  const openModal = (value) => { setError(""); setModal(value); };
  const clearError = useCallback(() => setError(""), []);
  const signOut = useCallback((message) => {
    reloadVersion.current += 1;
    for (const key of SESSION_KEYS) sessionStorage.removeItem(key);
    if (message) sessionStorage.setItem("uspikh-login-error", message);
    setLoggedIn(false); setUserId(0); setSemester(0); setDb(null); setModal(null); setImportOpen(false); setPasswordModal(null); setMustChange(false); setError(""); setNotice("");
    location.hash = "overview"; setPage("overview");
  }, []);
  useEffect(() => { const fn = (event) => { if (event.detail.tokenKey === "uspikh-token") signOut("Сеанс завершено. Увійдіть знову."); }; window.addEventListener(UNAUTHORIZED, fn); return () => window.removeEventListener(UNAUTHORIZED, fn); }, [signOut]);
  useEffect(() => { pendingLogin?.then((session) => { if (session) { setUserId(session.user.user_id); setLoggedIn(true); } setExchanging(false); }); }, []);
  useEffect(() => { const fn = () => setPage(location.hash.slice(1) || "overview"); window.addEventListener("hashchange", fn); return () => window.removeEventListener("hashchange", fn); }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0e1413" : "#f4f7f4"); localStorage.setItem("uspikh-theme-v2", theme); }, [theme]);
  useEffect(() => {
    if (!loggedIn) { setDb(null); setLoading(false); return; }
    reloadVersion.current += 1;
    const ctrl = new AbortController(); setDb(null); setLoading(true); setError("");
    request("/bootstrap", { signal: ctrl.signal }).then((data) => { setToday(data.today); setDb(data); }).catch((e) => {
      if (e.name === "AbortError") return;
      if (e.status === 403 && e.message === "Спершу змініть тимчасовий пароль.") setMustChange(true);
      else setError(e.message);
    }).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    return () => ctrl.abort();
  }, [loggedIn, userId, version]);
  useEffect(() => { if (notice) { const t = setTimeout(() => setNotice(""), 4500); return () => clearTimeout(t); } }, [notice]);
  useEffect(() => { if (db) { const options = visibleSemesters(db); if (!options.some((item) => item.semester_id === semester)) setSemester(options.find((item) => item.is_current)?.semester_id || options[0]?.semester_id || 0); } }, [db,semester]);
  useEffect(() => { if (semester) sessionStorage.setItem("uspikh-semester",String(semester)); }, [semester]);
  const reload = useCallback(async () => {
    const version = ++reloadVersion.current;
    const token = sessionStorage.getItem("uspikh-token");
    const data = await request("/bootstrap");
    if (version !== reloadVersion.current || sessionStorage.getItem("uspikh-token") !== token) return;
    setToday(data.today);
    setDb(data);
  }, []);
  useEffect(() => {
    if (!loggedIn || mustChange) return undefined;
    return listenNotifications((item) => { setNotice(`Нове сповіщення: ${item.message}`); reload().catch(() => {}); });
  }, [loggedIn, mustChange, reload]);
  async function act(path, method, body, message) {
    setBusy(true); setError("");
    try {
      try { await request(path, { method, body }); }
      catch (e) {
        // Небезпечна зміна (дата семестру створить борги) виконується лише після підтвердження.
        if (!e.data?.confirm_required || !window.confirm(e.message)) throw e;
        await request(path, { method, body: { ...body, confirm_debts: true } });
      }
      await reload(); setNotice(message); return true;
    }
    catch (e) { setError(e.message); return false; }
    finally { setBusy(false); }
  }
  const role = db?.me?.role;
  useEffect(() => { if (db && !allowedPage(db.me.role, page)) go("overview"); }, [db, page]);
  const assignments = db?.teaching_assignments.filter((a) => a.semester_id === semester) || [];
  const currentAssignment = assignments.find((a) => a.assignment_id === assignmentId) || assignments[0];
  const currentTeacherDiscipline = db?.disciplines.find((item)=>item.discipline_id===currentAssignment?.discipline_id);
  const assignmentLocked = currentAssignment && db.semesters.find((item)=>item.semester_id===currentAssignment.semester_id)?.end_date < todayKyiv();
  const subjectLessons = db?.lessons.filter((l) => l.assignment_id === currentAssignment?.assignment_id && (!teacherGroupId || !l.group_id || l.group_id===teacherGroupId)).sort((a,b) => b.lesson_date.localeCompare(a.lesson_date) || b.lesson_id-a.lesson_id) || [];
  const currentLesson = subjectLessons.find((l) => l.lesson_id === lessonId) || subjectLessons[0];
  const groupStudents = db?.users.filter((u) => u.roles?.includes("student") && currentAssignment?.roster_student_ids?.includes(u.user_id) && (!teacherGroupId || Number(currentAssignment.student_group_ids?.[u.user_id])===teacherGroupId) && u.status !== "inactive" && (!db.assignment_student_ids || db.assignment_student_ids[currentAssignment?.assignment_id]?.includes(u.user_id))) || [];
  const studentsForLesson = (lesson) => groupStudents.filter((student)=>lessonAppliesToStudent(currentAssignment,lesson,student.user_id));
  const visibleGroupStudents = groupStudents.filter((student)=>student.full_name.toLocaleLowerCase("uk").includes(teacherStudentSearch.trim().toLocaleLowerCase("uk")));
  const currentStudent = visibleGroupStudents.find((u) => u.user_id === studentId) || visibleGroupStudents[0];
  const semLessons = db ? semesterLessons(db, semester) : [];
  const semIds = new Set(semLessons.map((l) => l.lesson_id));
  const semGrades = db?.grades.filter((g) => semIds.has(g.lesson_id)) || [];
  const semAttendance = db?.attendance.filter((a) => semIds.has(a.lesson_id) && a.status !== "unmarked") || [];
  const semDebts = db?.debts.filter((d) => d.semester_id === semester) || [];
  const subjects = assignments.map((a) => ({ assignment: a, discipline: db.disciplines.find((d) => d.discipline_id === a.discipline_id) }));
  const studentSubject = subjects.find((s) => s.discipline?.discipline_id === disciplineId) || subjects[0];
  const studentSubjectMatches = subjects.filter((subject) => subject.discipline?.name.toLocaleLowerCase("uk").includes(studentDisciplineSearch.trim().toLocaleLowerCase("uk")));
  const calculatedScores = subjects.map((subject) => scoreBreakdown(db,subject.assignment,userId)).filter((result) => result.scheme).length;
  // «Нижче 50» має сенс лише коли є хоча б одна оцінка, а студент не вибув із журналу.
  const atRisk = (assignment, student) => { if (assignment.withdrawn?.[student]) return false; const result = scoreBreakdown(db, assignment, student); return Boolean(result.scheme) && result.gradedCount > 0 && result.semesterScore < 50; };
  const studentAtRisk = role === "student" ? subjects.filter((subject) => atRisk(subject.assignment, userId)) : [];
  const studentWithoutWeights = role === "student" ? subjects.filter((subject) => !weightScheme(db,subject.assignment)) : [];
  const curatorGroups = db && role === "curator" ? db.groups.filter((g) => db.me.curated_group_ids?.includes(g.group_id)) : [];
  const selectedCuratorGroup = curatorGroups.find((g) => g.group_id === curatorGroupId) || curatorGroups[0];
  const curatorStudents = db && selectedCuratorGroup ? db.users.filter((u) => u.roles?.includes("student") && u.group_id === selectedCuratorGroup.group_id) : [];
  const curatorIds = new Set(curatorStudents.map((u) => u.user_id));
  const curatorAssignmentIds = new Set(assignments.filter((a) => assignmentGroupIds(db,a).includes(selectedCuratorGroup?.group_id)).map((a) => a.assignment_id));
  const curatorLessonIds = new Set(db?.lessons.filter((l) => curatorAssignmentIds.has(l.assignment_id)).map((l) => l.lesson_id) || []);
  const curatorGrades = semGrades.filter((g) => curatorIds.has(g.student_id) && curatorLessonIds.has(g.lesson_id));
  const curatorAttendance = semAttendance.filter((a) => curatorIds.has(a.student_id) && curatorLessonIds.has(a.lesson_id));
  const curatorDebts = (db?.debts||[]).filter((d) => curatorIds.has(d.student_id));
  const curatorAtRisk = role === "curator" ? curatorStudents.filter((student)=>assignments.some((assignment)=>assignment.roster_student_ids?.includes(student.user_id)&&Number(assignment.student_group_ids?.[student.user_id])===selectedCuratorGroup?.group_id&&atRisk(assignment,student.user_id))) : [];
  const curatorPicker = <><label className="field-inline">Пошук групи<input type="search" aria-label="Пошук групи куратора" placeholder="Назва групи" value={curatorGroupSearch} onChange={(e)=>setCuratorGroupSearch(e.target.value)}/></label><label className="field-inline">Група<select aria-label="Група куратора" value={selectedCuratorGroup?.group_id || ""} onChange={(e)=>setCuratorGroupId(Number(e.target.value))}>{curatorGroups.filter((g)=>g.group_id===selectedCuratorGroup?.group_id||g.name.toLocaleLowerCase("uk").includes(curatorGroupSearch.trim().toLocaleLowerCase("uk"))).map((g)=><option key={g.group_id} value={g.group_id}>{g.name}</option>)}</select></label></>;
  const absent = semAttendance.filter((a) => a.status === "absent").length;
  const attendancePercent = semAttendance.length ? Math.round((semAttendance.length - absent) / semAttendance.length * 100) : null;
  const teacherDisciplineAssignments = assignments.filter((assignment) => assignment.discipline_id===currentAssignment?.discipline_id);
  const targetOptions = teacherDisciplineAssignments.flatMap((assignment) => assignment.offering_id
    ? [{assignment,groupId:0,label:assignment.subgroup_name}]
    : assignment.stream_id
      ? [{assignment,groupId:0,label:assignment.target_name_at_assignment || db.streams.find((stream)=>stream.stream_id===assignment.stream_id)?.name || "Потік"}, ...(assignment.roster_group_ids||[]).map((groupId)=>({assignment,groupId,label:assignment.roster_group_names?.[groupId] || db.groups.find((group)=>group.group_id===groupId)?.name || "Група"}))]
      : [{assignment,groupId:assignment.group_id,label:assignment.target_name_at_assignment || db.groups.find((group)=>group.group_id===assignment.group_id)?.name || "Група"}]);
  const searchText=selectionSearch.trim().toLocaleLowerCase("uk");
  const disciplineOptions=[...new Set(assignments.map((assignment)=>assignment.discipline_id))].filter((id)=>id===currentAssignment?.discipline_id||db.disciplines.find((discipline)=>discipline.discipline_id===id)?.name.toLocaleLowerCase("uk").includes(searchText));
  const shownTargets=targetOptions.filter((option)=>option.assignment.assignment_id===currentAssignment?.assignment_id&&option.groupId===(teacherGroupId||(currentAssignment?.stream_id?0:currentAssignment?.group_id||0))||option.label.toLocaleLowerCase("uk").includes(searchText));
  const selection = <><label className="field-inline">Пошук дисципліни / групи<input type="search" aria-label="Пошук дисципліни або групи викладача" placeholder="Назва дисципліни, групи або потоку" value={selectionSearch} onChange={(event)=>setSelectionSearch(event.target.value)}/></label><label className="field-inline">Дисципліна<select aria-label="Дисципліна викладача" value={currentAssignment?.discipline_id || ""} onChange={(e) => {const next=assignments.find((assignment)=>assignment.discipline_id===Number(e.target.value));setAssignmentId(next?.assignment_id||null);setTeacherGroupId(0);setLessonId(null);setStudentId(null);}}>{disciplineOptions.map((id)=><option key={id} value={id}>{db.disciplines.find((discipline)=>discipline.discipline_id===id)?.name}</option>)}</select></label><label className="field-inline">Група або потік<select aria-label="Група або потік викладача" value={`${currentAssignment?.assignment_id || ""}:${teacherGroupId || (currentAssignment?.stream_id ? 0 : currentAssignment?.group_id || 0)}`} onChange={(e)=>{const [nextId,nextGroup]=e.target.value.split(":").map(Number);setAssignmentId(nextId);setTeacherGroupId(nextGroup);setLessonId(null);setStudentId(null);}}>{shownTargets.map((option)=><option key={`${option.assignment.assignment_id}:${option.groupId}`} value={`${option.assignment.assignment_id}:${option.groupId}`}>{option.label}</option>)}</select></label></>;
  const teacherRows = currentAssignment ? groupStudents.map((u) => {
    const vals = subjectLessons.map((l) => normalizedGrade(gradeFor(db,u.user_id,l.lesson_id),l)).filter((v) => v !== null);
    const abs = db.attendance.filter((a) => a.student_id === u.user_id && subjectLessons.some((l) => l.lesson_id === a.lesson_id) && a.status === "absent").length;
    return { ...u, semesterScore: scoreBreakdown(db,currentAssignment,u.user_id).semesterScore, count: vals.length, abs };
  }) : [];
  // Рахуються лише чинні учасники журналу: деактивованих і вибулих викладач не бачить.
  const memberIds = (assignment) => (db.assignment_student_ids?.[assignment.assignment_id] || []).filter((id) => db.users.some((user) => user.user_id === id && user.status !== "inactive"));
  const teacherPendingLessons = role === "teacher" ? semLessons.filter((lesson)=>{const assignment=assignments.find((item)=>item.assignment_id===lesson.assignment_id);return assignment && memberIds(assignment).some((studentId)=>lessonAppliesToStudent(assignment,lesson,studentId)&&!db.grades.some((grade)=>grade.student_id===studentId&&grade.lesson_id===lesson.lesson_id));}) : [];
  const teacherUnmarked = role === "teacher" && db ? db.attendance.filter((item)=>{ if (!semIds.has(item.lesson_id)||item.status!=="unmarked") return false; const lesson=db.lessons.find((l)=>l.lesson_id===item.lesson_id); const assignment=assignments.find((a)=>a.assignment_id===lesson?.assignment_id); return assignment && memberIds(assignment).includes(item.student_id); }) : [];
  const assignmentsWithoutWeights = assignments.filter((assignment)=>!weightScheme(db,assignment));
  function exportSubject() {
    if (!currentAssignment) return;
    saveCSV("uspikh-" + currentAssignment.assignment_id + ".csv", [["Дисципліна", "Група", "Студент", "Дата", "Заняття", "Оцінка", "Максимум"], ...subjectLessons.flatMap((l) => studentsForLesson(l).map((u) => [db.disciplines.find((d)=>d.discipline_id===currentAssignment.discipline_id)?.name, currentAssignment.roster_group_names?.[currentAssignment.student_group_ids?.[u.user_id]], u.full_name, formatDate(l.lesson_date), l.topic, gradeFor(db,u.user_id,l.lesson_id)?.value ?? "", l.max_score || 100]))]);
  }
  const notifications = <><Head eyebrow="СПОВІЩЕННЯ" title="Сповіщення" lead="Події з журналу, які стосуються вас."/><section className="panel">{db?.notifications.some((n)=>!n.is_read)&&!(role==="student"&&db?.me?.student_status==="graduated")&&<div className="notification-tools"><button disabled={busy} onClick={()=>act("/notifications/read-all","POST",{},"Усі сповіщення позначено прочитаними.")}><Check size={16}/> Позначити всі прочитаними</button></div>}{db?.notifications.map((n) => <div className="notification-row" key={n.notification_id}><Bell size={18}/><div><strong>{n.message}</strong><small>{n.is_read ? "Прочитано" : "Нове сповіщення"}</small></div>{!n.is_read && !(role==="student"&&db?.me?.student_status==="graduated") && <button disabled={busy} onClick={()=>act("/notifications/"+n.notification_id,"PATCH",{},"Сповіщення прочитано.")}><Check size={16}/> Прочитано</button>}</div>)}{!db?.notifications.length && <Empty title="Сповіщень немає" text="Нові сповіщення з’являться тут."/>}</section></>;
  if (exchanging) return <main className="login-page"><p className="muted">Завершуємо вхід…</p></main>;
  if (!loggedIn) return <Login theme={theme} setTheme={setTheme} onLogin={(session)=>{saveSession(session);setUserId(session.user.user_id);setLoggedIn(true);go("overview");}}/>;
  const logout = async () => { try { await request("/auth/logout", { method:"POST" }); } catch {} signOut(); };
  if (mustChange) return <main className="login-page"><p className="muted">Щоб продовжити, змініть тимчасовий пароль.</p><PasswordModal forced onDone={()=>{setMustChange(false);setVersion((value)=>value+1);}} onLogout={logout}/></main>;
  const changeRole = async (nextRole) => { try { await request("/auth/role",{method:"POST",body:{role:nextRole}});setAssignmentId(null);setTeacherGroupId(0);setSelectionSearch("");setTeacherStudentSearch("");setCuratorGroupId(null);setCuratorSearch("");setStudentId(null);go("overview");await reload(); } catch(e) { setError(e.message); } };
  return <Layout onPassword={()=>setPasswordModal("manual")} page={page} go={go} theme={theme} setTheme={setTheme} onLogout={logout} onRoleChange={changeRole} userId={userId} semester={semester} setSemester={setSemester} db={db}>
    {loading ? <div className="panel"><p>Завантаження…</p></div> : !db ? <div className="panel error"><p>{error || "Не вдалося завантажити дані."}</p><button onClick={()=>setVersion((value)=>value+1)}>Спробувати ще раз</button></div> : <>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {role==="student"&&db.me.student_status==="dismissed"&&<div className="archive-banner" role="status">Навчання завершено, вас відраховано у зв’язку із закінченням програми. Журнал і результати доступні лише для перегляду.</div>}
      {role==="student"&&db.me.student_status==="graduated"&&<div className="archive-banner" role="status">Ви випускник. Журнал і семестрові результати доступні лише для перегляду.</div>}
      {role==="student"&&db.me.student_status==="repeat_pending"&&<div className="archive-banner" role="status">Випуск призупинено через незакриту заборгованість. Після рішення деканату вас можна призначити до нової групи для повторного курсу.</div>}
      {page === "overview" && role === "student" && <>
        <Head eyebrow="ОСОБИСТИЙ КАБІНЕТ" title="Огляд успішності" lead="Попередні бали, відвідуваність і найближчі дії в одному місці."/>
        <div className="stats-grid"><Metric label="Семестровий бал < 50" value={studentAtRisk.length} note="Дисципліни в поточному семестрі, що мають семестровий бал менше 50" Icon={TriangleAlert}/><Metric label="Відвідуваність" value={attendancePercent == null ? "—" : attendancePercent + "%"} note={absent + " " + plural(absent,"пропуск","пропуски","пропусків")} Icon={CalendarCheck}/><Metric label="Заборгованість" value={db.debts.filter((debt)=>debt.status==="open").length} note="Дисципліни з наявною академічною заборгованістю." Icon={TriangleAlert}/></div>
        <section className="panel action-panel"><div className="panel-head"><div><h2>Потрібна увага</h2><p>Предмети з попереднім балом нижче прохідних 50.</p></div><button onClick={()=>go("journal")}>Журнал занять →</button></div>{studentAtRisk.map((subject)=>{const score=scoreBreakdown(db,subject.assignment,userId).semesterScore;return <button className="action-row" key={subject.assignment.assignment_id} onClick={()=>{setDisciplineId(subject.discipline.discipline_id);go("journal")}}><strong>{subject.discipline.name}</strong><span>{formatScore(score)} / 100 · відкрити заняття →</span></button>})}{!studentAtRisk.length&&<p className="muted action-empty">Дисциплін із розрахованим балом нижче 50 немає.</p>}</section>
        <section className="panel action-panel"><div className="panel-head"><h2>Інші дії</h2></div>{studentWithoutWeights.length>0&&<div className="action-row"><strong>Ваги ще не встановлено</strong><span>{studentWithoutWeights.map((subject)=>subject.discipline.name).join(", ")}</span></div>}{db.elective_offerings?.filter((offering)=>offering.status!=="cancelled"&&offering.enrollment_deadline>=todayKyiv()).slice(0,3).map((offering)=>{const discipline=db.disciplines.find((item)=>item.discipline_id===offering.discipline_id);const term=db.semesters.find((item)=>item.semester_id===offering.semester_id);return <button className="action-row" key={`${offering.discipline_id}:${offering.semester_id}`} onClick={()=>go("electives")}><strong>{discipline?.name}</strong><span>Вибіркова · {term?.term_number} семестр · запис до {formatDate(offering.enrollment_deadline)} →</span></button>})}<button className="action-row" onClick={()=>go("debts")}><strong>Мої заборгованості</strong><span>{db.debts.filter((debt)=>debt.status==="open").length} відкритих записів →</span></button></section>
      </>}
      {page === "overview" && role === "teacher" && <>
        <Head eyebrow="КАБІНЕТ ВИКЛАДАЧА" title="Робота із заняттями" lead="Знайдіть заняття з незаповненими оцінками або відвідуваністю та відкрийте його в журналі."/>
        <div className="stats-grid"><Metric label="Без усіх оцінок" value={teacherPendingLessons.length} note="Заняття цього семестру" Icon={BookOpen}/><Metric label="Непозначена присутність" value={teacherUnmarked.length} note="Записи студентів" Icon={CalendarCheck}/><Metric label="Без ваг" value={assignmentsWithoutWeights.length} note="Призначення дисциплін" Icon={TriangleAlert}/></div>
        <section className="panel action-panel"><div className="panel-head"><h2>Заняття для завершення</h2><button onClick={()=>go("journal")}>Відкрити журнал →</button></div>{teacherPendingLessons.slice(0,6).map((lesson)=>{const assignment=assignments.find((item)=>item.assignment_id===lesson.assignment_id);return <button className="action-row" key={lesson.lesson_id} onClick={()=>{setAssignmentId(lesson.assignment_id);setTeacherGroupId(lesson.group_id||0);setLessonId(lesson.lesson_id);go("journal")}}><strong>{lesson.topic}</strong><span>{db.disciplines.find((discipline)=>discipline.discipline_id===assignment?.discipline_id)?.name} · {shortDate(lesson.lesson_date)} →</span></button>})}{!teacherPendingLessons.length&&<p className="muted action-empty">Усі створені заняття мають оцінки для доступних студентів.</p>}</section>
        <section className="panel action-panel"><div className="panel-head"><h2>Налаштування оцінювання</h2></div>{assignmentsWithoutWeights.map((assignment)=><button className="action-row" key={assignment.assignment_id} onClick={()=>{setAssignmentId(assignment.assignment_id);go("journal")}}><strong>{db.disciplines.find((discipline)=>discipline.discipline_id===assignment.discipline_id)?.name}</strong><span>Ваги не встановлено →</span></button>)}{!assignmentsWithoutWeights.length&&<p className="muted action-empty">Ваги встановлено для всіх ваших дисциплін цього семестру.</p>}</section>
      </>}
      {page === "overview" && role === "curator" && <>
        <Head eyebrow="КАБІНЕТ КУРАТОРА" title="Стан моїх груп" lead="Оберіть групу й перегляньте студентів, яким потрібна увага."/>
        <div className="toolbar">{curatorPicker}</div>
        <div className="stats-grid"><Metric label="Студенти" value={curatorStudents.length} note={selectedCuratorGroup?.name || "Група"} Icon={Users}/><Metric label="Бал нижче 50" value={curatorAtRisk.length} note="Попередній сигнал" Icon={TriangleAlert}/><Metric label="Пропуски" value={curatorAttendance.filter((item)=>item.status==="absent").length} note="У цьому семестрі" Icon={CalendarCheck}/><Metric label="Відкриті борги" value={curatorDebts.filter((debt)=>debt.status==="open").length} note="Після завершення семестру" Icon={TriangleAlert}/></div>
        <section className="panel action-panel"><div className="panel-head"><h2>Студенти, які потребують уваги</h2><button onClick={()=>go("group")}>Усі студенти →</button></div>{curatorAtRisk.map((student)=><button className="action-row" key={student.user_id} onClick={()=>{setCuratorSearch(student.full_name);go("group")}}><strong>{student.full_name}</strong><span>Переглянути дисципліни →</span></button>)}{!curatorAtRisk.length&&<p className="muted action-empty">У вибраній групі немає студентів із розрахованим балом нижче 50.</p>}</section>
      </>}
      {page === "overview" && role === "dean" && <>
        <Head eyebrow="КАБІНЕТ ДЕКАНАТУ" title="Робота факультету" lead="Заявки, академічні борги та справи, що потребують рішення."/>
        <div className="stats-grid"><Metric label="Очікують рішення" value={db.elective_enrollments.filter((entry)=>entry.status==="pending").length} note="Заявки на вибіркові" Icon={Layers}/><Metric label="Відкриті борги" value={db.debts.filter((debt)=>debt.status==="open").length} note="Студенти факультету" Icon={TriangleAlert}/><Metric label="Без ваг" value={assignmentsWithoutWeights.length} note="Дисципліни цього семестру" Icon={BookOpen}/></div>
        <div className="quick-links"><button onClick={()=>go("applications")}>Розглянути заявки →</button><button onClick={()=>go("subgroups")}>Вибіркові підгрупи →</button><button onClick={()=>go("debts")}>Керувати боргами →</button><button onClick={()=>go("corrections")}>Виправлення оцінок →</button><button onClick={()=>go("records")}>Оцінки студентів →</button><button onClick={()=>go("semester_scores")}>Семестрові бали →</button><button onClick={()=>go("cohorts")}>Курси за роком вступу →</button></div>
        <section className="panel action-panel"><div className="panel-head"><h2>Заявки без рішення</h2></div>{db.elective_enrollments.filter((entry)=>entry.status==="pending").slice(0,5).map((entry)=><button className="action-row" key={entry.enrollment_id} onClick={()=>{setSemester(entry.semester_id);go("applications")}}><strong>{db.users.find((user)=>user.user_id===entry.student_id)?.full_name}</strong><span>{db.disciplines.find((discipline)=>discipline.discipline_id===entry.discipline_id)?.name} →</span></button>)}{!db.elective_enrollments.some((entry)=>entry.status==="pending")&&<p className="muted action-empty">Усі заявки розглянуті.</p>}</section>
      </>}
      {page === "overview" && role === "admin" && <>
        <Head eyebrow="АДМІНІСТРУВАННЯ" title="Стан системи" lead="Незавершені призначення, ваги та останні зміни в одному місці."/>
        <div className="stats-grid"><Metric label="Без викладацького призначення" value={db.disciplines.filter((discipline)=>discipline.status==="active"&&!discipline.is_elective&&!db.teaching_assignments.some((assignment)=>assignment.discipline_id===discipline.discipline_id)).length} note="Активні дисципліни" Icon={TriangleAlert}/><Metric label="Без ваг" value={assignmentsWithoutWeights.length} note="Призначення цього семестру" Icon={BookOpen}/><Metric label="Події аудиту" value={db.audit_logs.length} note="Історія змін" Icon={History}/></div>
        <div className="quick-links">{[["accounts","Облікові записи"],["structure","Структура"],["disciplines","Дисципліни"],["subgroups","Вибіркові"],["groups","Групи"],["streams","Потоки"],["cohorts","Курси за роком вступу"],["security","Входи в систему"],["audit","Аудит"]].map(([id,label])=><button key={id} onClick={()=>go(id)}>{label} →</button>)}</div>
        <section className="panel action-panel"><div className="panel-head"><h2>Останні зміни</h2><button onClick={()=>go("audit")}>Увесь аудит →</button></div>{[...db.audit_logs].reverse().slice(0,5).map((entry)=><div className="action-row" key={entry.audit_id}><strong>{auditLabel(entry.action)}</strong><span>{auditDetail(entry.detail)||entry.target} · {formatDateTime(entry.at)}</span></div>)}{!db.audit_logs.length&&<p className="muted action-empty">Записів аудиту поки немає.</p>}</section>
      </>}
      {page === "semester_scores" && <SemesterScores db={db} role={role} selectedGroupId={selectedCuratorGroup?.group_id}/>}
      {page === "journal" && role === "student" && <>
        <Head eyebrow="МОЇ ОЦІНКИ" title="Журнал успішності" lead="Оберіть предмет. Порожній бал означає, що оцінку ще не внесено."/>
        <div className="student-subject-picker" onBlur={(event)=>{if(!event.currentTarget.contains(event.relatedTarget))setStudentDisciplineOpen(false);}}><label className="field-inline">Пошук дисципліни<input type="search" aria-label="Пошук дисципліни студента" placeholder="Введіть назву дисципліни" value={studentDisciplineSearch} onChange={(event)=>{setStudentDisciplineSearch(event.target.value);setStudentDisciplineOpen(Boolean(event.target.value.trim()));}} onKeyDown={(event)=>{if(event.key==="Escape")setStudentDisciplineOpen(false);if(event.key==="Enter"&&studentDisciplineSearch.trim()&&studentSubjectMatches.length){event.preventDefault();setDisciplineId(studentSubjectMatches[0].discipline.discipline_id);setStudentDisciplineSearch("");setStudentDisciplineOpen(false);}}}/></label>{studentDisciplineOpen&&studentDisciplineSearch.trim()&&<div className="subject-suggestions" role="group" aria-label="Знайдені дисципліни">{studentSubjectMatches.map((subject)=><button aria-pressed={studentSubject?.assignment.assignment_id===subject.assignment.assignment_id} key={subject.assignment.assignment_id} onClick={()=>{setDisciplineId(subject.discipline.discipline_id);setStudentDisciplineSearch("");setStudentDisciplineOpen(false);}}>{subject.discipline.name}</button>)}{!studentSubjectMatches.length&&<p>За цим запитом дисциплін немає.</p>}</div>}</div>
        <div className="subject-tabs student-subject-tabs">{subjects.map((subject)=><button key={subject.assignment.assignment_id} className={studentSubject?.assignment.assignment_id===subject.assignment.assignment_id?"active":""} onClick={()=>{setDisciplineId(subject.discipline.discipline_id);setStudentDisciplineSearch("");setStudentDisciplineOpen(false);}}>{subject.discipline.name}</button>)}</div>
        {subjects.length>0&&<label className="field-inline student-subject-mobile-select">Дисципліна<select aria-label="Обрати дисципліну студента" value={studentSubject?.assignment.assignment_id||""} onChange={(event)=>{const subject=subjects.find((item)=>item.assignment.assignment_id===Number(event.target.value));if(subject){setDisciplineId(subject.discipline.discipline_id);setStudentDisciplineSearch("");setStudentDisciplineOpen(false);}}}>{subjects.map((subject)=><option key={subject.assignment.assignment_id} value={subject.assignment.assignment_id}>{subject.discipline.name}</option>)}</select></label>}
        {studentSubject ? <StudentJournal key={studentSubject.assignment.assignment_id} db={db} assignment={studentSubject.assignment} studentId={userId} discipline={studentSubject.discipline}/> : <Empty title="Дисциплін у семестрі немає" text="Оберіть інший семестр у верхній панелі."/>}
      </>}
      {page === "journal" && role === "teacher" && <>
        <Head eyebrow="ЖУРНАЛ ВИКЛАДАЧА" title="Оцінки та відвідуваність" lead="Оберіть дисципліну та переглядайте заняття за типами." action={<button className="primary" disabled={!currentAssignment||assignmentLocked} onClick={()=>openModal({kind:"lesson"})}><Plus size={17}/> Створити заняття</button>}/>
        {assignments.length ? <>
          {assignmentLocked&&<p className="muted">Семестр завершено. Оцінки заблоковано; для виправлення подайте запит на погодження деканату.</p>}<div className="toolbar">{selection}<label className="field-inline">Пошук студента<input type="search" aria-label="Пошук студента викладача" placeholder="ПІБ студента" value={teacherStudentSearch} onChange={(event)=>setTeacherStudentSearch(event.target.value)}/></label><div className="segmented"><button className={journalView==="lessons"?"active":""} onClick={()=>setJournalView("lessons")}>За заняттями</button><button className={journalView==="students"?"active":""} onClick={()=>setJournalView("students")}>За студентами</button></div><button onClick={exportSubject}><Download size={17}/> CSV</button></div>
          <WeightSummary db={db} assignment={currentAssignment} onEdit={assignmentLocked?undefined:()=>openModal({kind:"weights"})}/>
          <DisciplineInfo discipline={currentTeacherDiscipline} onEdit={()=>openModal({kind:"discipline_details",discipline:currentTeacherDiscipline})}/>
          {journalView === "lessons" ? <>
            {lessonTypes.filter((type)=>subjectLessons.some((lesson)=>lesson.lesson_type===type)).map((type)=><section className="type-group" key={type}><div className="type-group-heading"><h2>{type}</h2><span>{weightScheme(db,currentAssignment)?.method==="average"?"Простий середній бал":<>Вага: {weightScheme(db,currentAssignment)?.weights[type] ?? "не встановлена"}{weightScheme(db,currentAssignment)?"%":""}</>}</span></div><div className="lesson-cards">{subjectLessons.filter((lesson)=>lesson.lesson_type===type).map((lesson)=><TeacherLessonCard key={lesson.lesson_id} db={db} assignment={currentAssignment} lesson={lesson} students={studentsForLesson(lesson).filter((student)=>student.full_name.toLocaleLowerCase("uk").includes(teacherStudentSearch.trim().toLocaleLowerCase("uk")))} busy={busy} serverError={error} onOpen={clearError} onAction={act} defaultOpen={lessonId===lesson.lesson_id}/>)}</div></section>)}
            {!subjectLessons.length&&<Empty title="Створіть перше заняття" text="Натисніть «Створити заняття»."/>}
          </> : <>
            <div className="student-tabs">{visibleGroupStudents.map((student)=><button key={student.user_id} className={currentStudent?.user_id===student.user_id?"active":""} onClick={()=>setStudentId(student.user_id)}>{student.full_name}</button>)}</div>
            {currentStudent && <><section className="panel"><div className="panel-head"><div><p className="eyebrow">{assignmentName(db,currentAssignment)}</p><h2>{currentStudent.full_name}</h2></div><span className="badge neutral">{currentAssignment.roster_group_names?.[currentAssignment.student_group_ids?.[currentStudent.user_id]]}</span></div>{lessonTypes.filter((type)=>subjectLessons.some((lesson)=>lesson.lesson_type===type&&lessonAppliesToStudent(currentAssignment,lesson,currentStudent.user_id))).map((type)=><div className="student-type-block" key={type}><h3>{type}{weightScheme(db,currentAssignment)?.method==="average"?"":<> · вага {weightScheme(db,currentAssignment)?.weights[type] ?? "не встановлена"}{weightScheme(db,currentAssignment)?"%":""}</>}</h3><div className="lesson-cards">{subjectLessons.filter((lesson)=>lesson.lesson_type===type&&lessonAppliesToStudent(currentAssignment,lesson,currentStudent.user_id)).map((lesson)=><TeacherLessonCard key={lesson.lesson_id} db={db} assignment={currentAssignment} lesson={lesson} students={[currentStudent]} busy={busy} onAction={act} tools={false}/>)}</div></div>)}{!subjectLessons.length && <Empty title="Створіть перше заняття" text="Натисніть «Створити заняття»."/>}</section><WeightSummary db={db} assignment={currentAssignment} studentId={currentStudent.user_id}/></>}
          </>}
        </> : <Empty title="Немає призначених дисциплін" text="Дисципліни призначає адміністратор або деканат."/>}
      </>}
      {page==="stats" && role==="student" && <><Head eyebrow="АНАЛІТИКА" title="Мій прогрес" lead="Лише бали, розраховані за вагами викладача. До встановлення ваг результат не обчислюється."/><section className="panel"><h2>За дисциплінами</h2>{subjects.map((s)=>{const result=scoreBreakdown(db,s.assignment,userId);return <button className="progress-row progress-link" key={s.assignment.assignment_id} onClick={()=>{setDisciplineId(s.discipline.discipline_id);go("journal")}}><strong>{s.discipline.name}</strong><span>{result.scheme&&result.gradedCount?formatScore(result.semesterScore)+" / 100":"Бал не розраховано"}</span><small>{!result.scheme?"Ваги ще не встановлені":result.gradedCount?"Попередній семестровий бал · переглянути ваги":"Оцінок ще немає"}</small><div className="progress-track"><i style={{width:(result.semesterScore||0)+"%"}}/></div></button>})}{!subjects.length&&<Empty/>}</section></>}
      {page==="stats" && role==="teacher" && <><Head eyebrow="АНАЛІТИКА ВИКЛАДАЧА" title="Підсумок" lead="Бали студентів за формулою вибраної дисципліни та групи або потоку."/><div className="toolbar">{selection}</div>{currentAssignment ? <><div className="stats-grid"><Metric label="Студенти" value={teacherRows.length} note="У вибраній групі або потоці" Icon={Users}/><Metric label="Оцінювання" value={!weightScheme(db,currentAssignment)?"Не задано":weightScheme(db,currentAssignment).method==="average"?"Середнє":"Ваги"} note="Метод семестрового бала"/><Metric label="Заняття" value={subjectLessons.length} note="У дисципліні" Icon={CalendarCheck}/></div><section className="panel"><div className="table-wrap"><table className="mobile-stack-table"><thead><tr><th>Студент</th><th>Група</th><th>Бал за формулою</th><th>Оцінок</th><th>Пропусків</th></tr></thead><tbody>{teacherRows.map((r)=><tr key={r.user_id}><td data-label="Студент">{r.full_name}</td><td data-label="Група">{currentAssignment.roster_group_names?.[currentAssignment.student_group_ids?.[r.user_id]] || db.groups.find((g)=>g.group_id===r.group_id)?.name}</td><td data-label="Бал за формулою"><strong>{r.semesterScore==null?"Ваги не встановлено":formatScore(r.semesterScore)+" / 100"}</strong></td><td data-label="Оцінок">{r.count}</td><td data-label="Пропусків">{r.abs}</td></tr>)}</tbody></table></div></section><WeightSummary db={db} assignment={currentAssignment} onEdit={assignmentLocked?undefined:()=>openModal({kind:"weights"})}/></> : <Empty title="Оберіть дисципліну" text="Виберіть предмет зі списку."/>}</>}
      {page==="debts" && ["student","curator"].includes(role) && <><Head eyebrow="АКАДЕМІЧНІ ЗАБОРГОВАНОСТІ" title={role==="student"?"Мої заборгованості":"Заборгованості групи"} lead="Борг виникає лише після завершення семестру: підсумковий бал нижче 50 або немає оцінки обов’язкового екзамену. Під час навчання низький бал є попередженням."/>{role==="curator"&&<div className="toolbar">{curatorPicker}</div>}<section className="panel">{(role==="curator"?curatorDebts:db.debts).map((d)=>{const u=db.users.find((x)=>x.user_id===d.student_id);const subject=db.disciplines.find((x)=>x.discipline_id===d.discipline_id);return <div className="notification-row" key={d.debt_id}><TriangleAlert size={18}/><div><strong>{role==="curator"?u?.full_name+" · ":""}{subject?.name}</strong><small>{db.semesters.find((item)=>item.semester_id===d.semester_id)?.academic_year} · {db.semesters.find((item)=>item.semester_id===d.semester_id)?.term_number} семестр</small><small>{d.reason}</small><small>Термін ліквідації: {d.deadline?formatDate(d.deadline):"ще не встановлений деканатом"}</small></div><Badge value={d.status}/></div>})}{!(role==="curator"?curatorDebts:db.debts).length&&<Empty title="Заборгованостей немає" text="Борги з’являються після завершення семестру."/>}</section></>}
      {page==="group" && role==="curator" && <>
        <Head eyebrow="ЗВЕДЕННЯ ГРУПИ" title={"Успішність " +(selectedCuratorGroup?.name||"групи")} lead="Розгорніть кількох студентів одночасно, а потім потрібні дисципліни й заняття."/>
        <div className="toolbar">{curatorPicker}<label className="field-inline">Пошук студента<input type="search" aria-label="Пошук студента куратора" placeholder="ПІБ студента" value={curatorSearch} onChange={(event)=>setCuratorSearch(event.target.value)}/></label></div>
        <section className="panel record-list">{curatorStudents.filter((student)=>student.full_name.toLocaleLowerCase("uk").includes(curatorSearch.trim().toLocaleLowerCase("uk"))).map((student)=><StudentRecordCard key={student.user_id} db={db} student={student} groupId={selectedCuratorGroup.group_id}/>)}{!curatorStudents.length&&<Empty title="У групі немає студентів" text="Студентів додає адміністратор або деканат."/>}</section>
      </>}
      {page==="records" && role==="dean" && <DeanRecords db={db}/>}
      {page==="debts" && role==="dean" && <DebtManagement db={db} busy={busy} onAction={act}/>}
      {page==="corrections" && ["teacher","dean"].includes(role) && <Corrections db={db} role={role} busy={busy} serverError={error} onOpen={clearError} onAction={act}/>}
      {page==="electives" && role==="student" && <Electives db={db} busy={busy} onAction={act}/>}
      {page==="subgroups" && ["admin","dean"].includes(role) && <Subgroups db={db} busy={busy} serverError={error} onOpen={clearError} onAction={act}/>}
      {page==="structure" && ["admin","dean"].includes(role) && <Structure db={db} busy={busy} serverError={error} onOpen={clearError} onAction={act}/>}
      {page==="security" && role==="admin" && <Security busy={busy} onAction={act}/>}
      {page==="applications" && role==="dean" && <>
        <Head eyebrow="ДЕКАНАТ" title="Заявки на вибіркові" lead="Затвердження списків студентів за дисциплінами."/>
        <section className="panel">
          {db.elective_enrollments.filter((entry)=>entry.semester_id===semester).map((entry)=>{
            const student=db.users.find((user)=>user.user_id===entry.student_id);
            const discipline=db.disciplines.find((item)=>item.discipline_id===entry.discipline_id);
            const offering=db.elective_offerings.find((item)=>item.offering_id===entry.offering_id);
            const term=db.semesters.find((item)=>item.semester_id===entry.semester_id);
            const mayReview=term?.end_date>=db.today && offering?.status!=="cancelled";
            const mayApprove=mayReview && entry.status!=="approved";
            const mayReject=mayReview && (entry.status==="pending" || (entry.status==="approved" && offering?.status!=="formed"));
            const review=(status,message)=>act("/elective_enrollments/"+entry.enrollment_id,"PATCH",{status},message);
            return <div className="notification-row" key={entry.enrollment_id}>
              <div><strong>{student?.full_name}</strong><small>{discipline?.name} · {db.groups.find((group)=>group.group_id===student?.group_id)?.name}</small></div>
              <Badge value={entry.status}/>
              {(mayApprove || mayReject) && <div className="row-actions">
                {mayApprove && <button disabled={busy} onClick={()=>review("approved",offering?.status==="formed"?"Заявку погоджено. Студент очікує розподілу.":"Заявку погоджено.")}>{entry.status==="rejected"?"Погодити повторно":"Підтвердити"}</button>}
                {mayReject && <button disabled={busy} onClick={()=>review("rejected","Заявку відхилено.")}>Відхилити</button>}
              </div>}
            </div>;
          })}
          {!db.elective_enrollments.some((entry)=>entry.semester_id===semester)&&<Empty title="Заявок на цей семестр немає" text="Оберіть інший семестр у верхній панелі."/>}
        </section>
      </>}
      {(["accounts","disciplines","groups","streams"].includes(page) && ["admin","dean"].includes(role) || page==="semesters" && role==="admin") && <AdminTable key={page} db={db} page={page} busy={busy} onEdit={(record)=>openModal({kind:"admin",page,record})} onAssignments={(record)=>openModal({kind:"assignments",discipline:record})} onImport={()=>{setError("");setImportOpen(true);}} onDelete={async(record,label)=>{if(window.confirm(`Видалити «${label}»? Дію не можна скасувати.`))await act(`/${directoryConfig[page].resource}/${record[directoryConfig[page].key]}`,"DELETE",undefined,"Запис видалено.");}}/>}
      {page==="elective_limits" && ["admin","dean"].includes(role) && <ElectiveLimits db={db} busy={busy} onAction={act}/>}
      {page==="cohorts" && ["admin","dean"].includes(role) && <Cohorts db={db} role={role} go={go}/>}
      {page==="progression" && ["admin","dean"].includes(role) && <Progression db={db} busy={busy} onApply={async (body,plan)=>{const ok=await act("/progression/apply","POST",body,"Групи переведено на наступний курс.");if(ok){const existing=db.semesters.find((s)=>s.academic_year===plan.next_academic_year&&s.term_number===1);setSemester(existing?.semester_id||Math.max(...db.semesters.map((s)=>s.semester_id))+1);}return ok;}}/>}
      {page==="graduations" && ["admin","dean"].includes(role) && <Graduations db={db} busy={busy} go={go} onApply={(body)=>act("/graduations/apply","POST",body,"Випуск підтверджено. Історію перенесено до архіву.")}/>}
      {page==="audit" && ["admin","dean"].includes(role) && <><Head eyebrow={role==="dean"?`КОНТРОЛЬ ДАНИХ · ${db.me.faculty}`:"КОНТРОЛЬ ДАНИХ"} title={role==="dean"?"Журнал дій факультету":"Журнал аудиту"} lead="Хто, коли та що змінив у навчальній базі."/><section className="panel">{[...db.audit_logs].reverse().map((a)=><div className="notification-row" key={a.audit_id}><History size={18}/><div><strong>{auditLabel(a.action)}</strong><small>{db.users.find((u)=>u.user_id===a.actor_id)?.full_name} · {formatDateTime(a.at)}</small><small>{auditDetail(a.detail)}</small></div></div>)}{!db.audit_logs.length&&<Empty title="Подій поки немає" text="Зміни оцінок і довідників з’являться тут."/>}</section></>}
      {page==="notifications" && notifications}
    </>}
    {notice&&<div className="toast" role="status"><Check size={18}/>{notice}</div>}
    {modal?.kind==="lesson" && currentAssignment && <LessonEditor serverError={error} assignment={currentAssignment} groupId={teacherGroupId||currentAssignment.group_id||null} semester={db.semesters.find((s)=>s.semester_id===semester)} busy={busy} onClose={()=>setModal(null)} onSave={async(body)=>{const ok=await act("/lessons","POST",body,"Заняття створено. Можна вносити оцінки.");if(ok){setModal(null);setLessonId(null);}return ok;}}/>}
    {modal?.kind==="weights" && currentAssignment && <WeightEditor serverError={error} db={db} assignment={currentAssignment} busy={busy} onClose={()=>setModal(null)} onSave={async(body)=>{const ok=await act("/weight_schemes","POST",body,"Ваги збережено. Попередні бали перераховано.");if(ok)setModal(null);return ok;}}/>}
    {modal?.kind==="discipline_details" && <DisciplineDetailsEditor serverError={error} discipline={modal.discipline} busy={busy} onClose={()=>setModal(null)} onSave={async(body)=>{const ok=await act(`/disciplines/${modal.discipline.discipline_id}/details`,"PATCH",body,"Опис дисципліни збережено.");if(ok)setModal(null);return ok;}}/>}
    {importOpen&&<ImportStudents onClose={()=>setImportOpen(false)} onDone={async(message)=>{setImportOpen(false);await reload();setNotice(message);}}/>}
    {passwordModal&&<PasswordModal onClose={()=>setPasswordModal(null)}/>}
    {modal?.kind==="admin" && <AdminEditor serverError={error} db={db} page={modal.page} record={modal.record} busy={busy} onClose={()=>setModal(null)} onSave={async(body)=>{const cfg=directoryConfig[modal.page];const ok=await act("/"+cfg.resource+(modal.record?"/"+modal.record[cfg.key]:""),modal.record?"PATCH":"POST",body,"Довідник оновлено.");if(ok)setModal(null);return ok;}}/>}
    {modal?.kind==="assignments" && <Assignments db={db} discipline={modal.discipline} busy={busy} serverError={error} onClose={()=>setModal(null)} onAction={act}/>}
  </Layout>;
}

function LessonEditor({ assignment, groupId, semester, busy, serverError, onClose, onSave }) {
  const today=todayKyiv();
  const defaultDate=today<semester.start_date?semester.start_date:today>semester.end_date?semester.end_date:today;
  const [topic,setTopic]=useState(""); const [date,setDate]=useState(defaultDate); const [type,setType]=useState("Лабораторна робота"); const [scaleChoice,setScaleChoice]=useState("100"); const [maximum,setMaximum]=useState("100"); const [error,setError]=useState("");
  return <Modal title="Створити заняття" onClose={onClose} busy={busy}><form onSubmit={async(e)=>{e.preventDefault();if(topic.trim().length<3){setError("Вкажіть тему заняття від 3 символів.");return;}if(date<semester.start_date||date>semester.end_date){setError("Дата має належати обраному семестру.");return;}if(!Number.isInteger(Number(maximum))||Number(maximum)<1||Number(maximum)>100){setError("Максимум має бути цілим числом від 1 до 100.");return;}await onSave({assignment_id:assignment.assignment_id,group_id:groupId,topic:topic.trim(),lesson_date:date,lesson_type:type,max_score:Number(maximum)});}}><p className="muted">Заняття буде створено {assignment.offering_id?"для вашої підгрупи":groupId?"для вибраної групи":"для всіх груп потоку"}. У відповідних студентів з’являться порожні оцінки та позначки відвідуваності.</p><label>Тема<input autoFocus value={topic} maxLength={160} onChange={(e)=>setTopic(e.target.value)} placeholder="Наприклад, Практична робота 4"/></label><label>Дата<input type="date" value={date} min={semester.start_date} max={semester.end_date} onChange={(e)=>setDate(e.target.value)}/></label><label>Тип<select value={type} onChange={(e)=>{setType(e.target.value);const suggested=String(defaultScale(e.target.value));setScaleChoice(suggested);setMaximum(suggested);}}>{lessonTypes.map((t)=><option key={t}>{t}</option>)}</select></label><label>Максимум балів за заняття<select value={scaleChoice} onChange={(e)=>{setScaleChoice(e.target.value);setMaximum(e.target.value==="custom"?"":e.target.value);}}>{gradeScales.map((scale)=><option key={scale} value={scale}>{scale} балів</option>)}<option value="custom">Ввести власне значення</option></select></label>{scaleChoice==="custom"&&<label>Власний максимум<input type="number" min="1" max="100" step="1" value={maximum} onChange={(e)=>setMaximum(e.target.value)} placeholder="Наприклад, 17"/></label>}{(error||serverError)&&<p className="error" role="alert">{error||serverError}</p>}<div className="modal-actions"><button type="button" onClick={onClose}>Скасувати</button><button className="primary" disabled={busy}>{busy?"Створення…":"Створити"}</button></div></form></Modal>;
}
