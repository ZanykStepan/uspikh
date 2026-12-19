import { useCallback, useEffect, useState } from "react";
import { LogOut, Plus, Pencil, ArrowLeft, Sun, Moon } from "lucide-react";
import Modal from "./Modal";
import { Actions, Badge, Empty, Head } from "./ui";
import { roleNames } from "./Layout";
import { loginReasons } from "./Security";
import { request, UNAUTHORIZED } from "../api";
import { auditDetail, auditLabel, formatDate, formatDateTime } from "../format";

const TOKEN = "uspikh-dev-token";
const api = (path, method, body) => request(`/developer${path}`, { method, body, tokenKey: TOKEN });

function DeveloperLogin({ onLogin }) {
  const [form, setForm] = useState({ email: "", password: "", code: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <main className="login-page">
      <div className="login-brand"><img src="/brand/uspikh-desktop.svg" alt="Успіх" /><span>Кабінет розробника</span></div>
      <section className="login-card">
        <h1>Вхід розробника</h1>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError("");
            try {
              const session = await api("/login", "POST", { ...form, code: form.code.trim() });
              sessionStorage.setItem(TOKEN, session.token);
              onLogin();
            } catch (failure) {
              setError(failure.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>Пошта<input type="email" required autoComplete="username" value={form.email} onChange={set("email")} /></label>
          <label>Пароль<input type="password" required autoComplete="current-password" value={form.password} onChange={set("password")} /></label>
          <label>Код з автентифікатора<input required inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={form.code} onChange={set("code")} placeholder="6 цифр" /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary login-submit" disabled={busy}>{busy ? "Входимо…" : "Увійти"}</button>
        </form>
        <p className="login-note"><a href="#overview">Звичайний вхід</a></p>
      </section>
    </main>
  );
}

function Table({ columns, rows, empty = "Записів немає" }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase("uk");
  const shown = rows.filter((row) => !query || Object.values(row).join(" ").toLocaleLowerCase("uk").includes(query)).slice(0, 300);
  return (
    <>
      <div className="toolbar"><label className="field-inline">Пошук<input type="search" aria-label="Пошук у таблиці" value={search} onChange={(event) => setSearch(event.target.value)} /></label></div>
      <section className="panel">
        <div className="table-wrap">
          <table className="mobile-stack-table">
            <thead><tr>{columns.map(([label]) => <th key={label}>{label}</th>)}</tr></thead>
            <tbody>{shown.map((row, index) => <tr key={index}>{columns.map(([label, render]) => <td data-label={label} key={label}>{render(row)}</td>)}</tr>)}</tbody>
          </table>
        </div>
        {!shown.length && <Empty title={empty} />}
      </section>
    </>
  );
}

function UniversityForm({ record, busy, error, onClose, onSave }) {
  const [form, setForm] = useState({ name: record?.name || "", short_name: record?.short_name || "", email_domains: record?.email_domains.join(", ") || "", status: record?.status || "active" });
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <Modal title={record ? "Університет" : "Новий університет"} onClose={onClose} busy={busy}>
      <form onSubmit={(event) => { event.preventDefault(); onSave(form); }}>
        <label>Назва<input autoFocus required minLength={3} maxLength={200} value={form.name} onChange={set("name")} /></label>
        <label>Коротка назва<input required maxLength={40} value={form.short_name} onChange={set("short_name")} /></label>
        <label>Домени пошти через кому<input required value={form.email_domains} onChange={set("email_domains")} placeholder="university.edu.ua" /></label>
        {record && (
          <label>Стан<select value={form.status} onChange={set("status")}><option value="active">Активний</option><option value="inactive">Вимкнений (вхід користувачів закрито)</option></select></label>
        )}
        <Actions busy={busy} onClose={onClose} error={error} />
      </form>
    </Modal>
  );
}

function AdminForm({ university, busy, error, onClose, onSave }) {
  const [form, setForm] = useState({ full_name: "", email: "" });
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <Modal title={`Адміністратор: ${university.short_name}`} onClose={onClose} busy={busy}>
      <form onSubmit={(event) => { event.preventDefault(); onSave(form); }}>
        <p className="muted">Якщо пошта вже зареєстрована в цьому університеті, користувач отримає роль адміністратора. Інакше буде створено обліковий запис із тимчасовим паролем.</p>
        <label>ПІБ<input autoFocus maxLength={200} value={form.full_name} onChange={set("full_name")} /></label>
        <label>Пошта<input type="email" required value={form.email} onChange={set("email")} placeholder={`name@${university.email_domains[0]}`} /></label>
        <Actions busy={busy} onClose={onClose} error={error} submit="Видати роль" />
      </form>
    </Modal>
  );
}

const sections = { admins: "Адміністратори", users: "Користувачі", structure: "Структура", groups: "Групи", disciplines: "Дисципліни", grades: "Оцінки", debts: "Борги", audit: "Аудит", logins: "Входи" };

function University({ data, run, busy, onAddAdmin, onEdit, onBack }) {
  const [section, setSection] = useState("admins");
  const { university } = data;
  const confirmRun = (question, path) => window.confirm(question) && run(path);
  const userActions = (user) => (
    <div className="row-actions">
      {user.roles.includes("admin") ? (
        <button className="danger outline" disabled={busy} onClick={() => confirmRun(`Забрати роль адміністратора у «${user.full_name}»?`, `/users/${user.user_id}/revoke-admin`)}>Забрати роль адміністратора</button>
      ) : (
        <button disabled={busy} onClick={() => confirmRun(`Видати роль адміністратора користувачу «${user.full_name}»?`, `/users/${user.user_id}/grant-admin`)}>Зробити адміністратором</button>
      )}
      <button disabled={busy} onClick={() => confirmRun(`Видати тимчасовий пароль для ${user.email}? Усі його сеанси буде закрито.`, `/users/${user.user_id}/reserve-password`)}>Тимчасовий пароль</button>
      {user.sessions > 0 && <button disabled={busy} onClick={() => run(`/users/${user.user_id}/revoke-sessions`)}>Закрити сеанси ({user.sessions})</button>}
      {user.locked && <button disabled={busy} onClick={() => run(`/users/${user.user_id}/unlock`)}>Розблокувати</button>}
    </div>
  );
  const userColumns = [
    ["ПІБ", (row) => row.full_name],
    ["Пошта", (row) => row.email],
    ["Ролі", (row) => row.roles.map((role) => roleNames[role]).join(", ")],
    ["Стан", (row) => <Badge value={row.status} />],
    ["Дії", userActions],
  ];
  const text = (key) => (row) => row[key] ?? "—";
  const views = {
    admins: <Table columns={userColumns} rows={data.users.filter((user) => user.roles.includes("admin"))} empty="Адміністраторів ще немає" />,
    users: <Table columns={userColumns} rows={data.users} />,
    structure: <Table columns={[["Факультет", text("faculty")], ["Кафедра", text("name")]]} rows={data.faculties.flatMap((faculty) => { const list = data.departments.filter((item) => item.faculty === faculty.name); return list.length ? list : [{ faculty: faculty.name, name: null }]; })} empty="Факультетів ще немає: їх додає адміністратор університету" />,
    groups: <Table columns={[["Група", text("name")], ["Курс", text("course")], ["Факультет", text("faculty")], ["Кафедра", text("department")], ["Спеціальність", text("specialty")]]} rows={data.groups} />,
    disciplines: <Table columns={[["Дисципліна", text("name")], ["Кафедра", text("department")], ["Кредити", text("credits")], ["Тип", (row) => (row.is_elective ? "Вибіркова" : "Обов’язкова")]]} rows={data.disciplines} />,
    grades: <Table columns={[["Студент", text("full_name")], ["Дисципліна", text("discipline")], ["Заняття", text("topic")], ["Дата", (row) => formatDate(row.lesson_date)], ["Оцінка", (row) => `${row.value} / ${row.max_score}`]]} rows={data.grades} />,
    debts: <Table columns={[["Студент", text("full_name")], ["Дисципліна", text("discipline")], ["Причина", text("reason")], ["Стан", (row) => <Badge value={row.status} />], ["Термін", (row) => formatDate(row.deadline)]]} rows={data.debts} />,
    audit: <Table columns={[["Час", (row) => formatDateTime(row.at)], ["Хто", text("full_name")], ["Дія", (row) => auditLabel(row.action)], ["Подробиці", (row) => auditDetail(row.detail) || "—"]]} rows={data.audit} />,
    logins: <Table columns={[["Час", (row) => formatDateTime(row.at)], ["Користувач", text("full_name")], ["Пошта", text("email")], ["Результат", (row) => (row.success ? "Успішно" : loginReasons[row.reason] || "Відмова")], ["Адреса", text("ip")]]} rows={data.logins} />,
  };
  return (
    <>
      <button className="back-button" onClick={onBack}><ArrowLeft size={15} /> Усі університети</button>
      <Head
        eyebrow={university.email_domains.map((domain) => `@${domain}`).join(" · ")}
        title={university.name}
        lead="Навчальні дані доступні лише для перегляду. Змінювати можна адміністраторів і доступ користувачів."
        action={
          <div className="row-actions">
            <button onClick={onEdit}><Pencil size={15} /> Змінити</button>
            <button className="primary" onClick={onAddAdmin}><Plus size={15} /> Адміністратор</button>
          </div>
        }
      />
      <div className="subject-tabs">{Object.entries(sections).map(([key, label]) => <button key={key} className={section === key ? "active" : ""} onClick={() => setSection(key)}>{label}</button>)}</div>
      <div key={section}>{views[section]}</div>
    </>
  );
}

export default function DeveloperApp() {
  const [loggedIn, setLoggedIn] = useState(Boolean(sessionStorage.getItem(TOKEN)));
  const [theme, setTheme] = useState(localStorage.getItem("uspikh-theme-v2") || "light");
  const [overview, setOverview] = useState(null);
  const [selected, setSelected] = useState(null);
  const [data, setData] = useState(null);
  const [journal, setJournal] = useState(null);
  const [modal, setModal] = useState(null);
  const [issued, setIssued] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem("uspikh-theme-v2", theme); }, [theme]);
  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(""), 4500); return () => clearTimeout(timer); } return undefined; }, [notice]);
  const signOut = useCallback(() => { sessionStorage.removeItem(TOKEN); setLoggedIn(false); setOverview(null); setSelected(null); setData(null); setIssued(null); setModal(null); }, []);
  useEffect(() => { const fn = (event) => event.detail.tokenKey === TOKEN && signOut(); window.addEventListener(UNAUTHORIZED, fn); return () => window.removeEventListener(UNAUTHORIZED, fn); }, [signOut]);
  const load = useCallback(async () => {
    try {
      setOverview(await api("/overview"));
      setData(selected ? await api(`/universities/${selected}`) : null);
    } catch (failure) {
      setError(failure.message);
    }
  }, [selected]);
  useEffect(() => { if (loggedIn) load(); }, [loggedIn, load]);
  // Усі зміни: виконати, показати результат (зокрема тимчасовий пароль) та оновити дані.
  const run = async (path, body, method = "POST") => {
    setBusy(true);
    setError("");
    try {
      const result = await api(path, method, body);
      if (result.password) setIssued(result);
      setNotice(result.message || "Збережено.");
      await load();
      return true;
    } catch (failure) {
      setError(failure.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!loggedIn) return <DeveloperLogin onLogin={() => setLoggedIn(true)} />;
  const open = (value) => { setError(""); setModal(value); };
  return (
    <div className="developer-shell">
      <header className="topbar developer-bar">
        <strong>Успіх · кабінет розробника</strong>
        <div className="top-actions">
          <button onClick={async () => { setJournal(journal ? null : await api("/audit").catch((failure) => { setError(failure.message); return null; })); }}>{journal ? "До університетів" : "Мій журнал дій"}</button>
          <button className="icon-button" aria-label={theme === "dark" ? "Увімкнути світлу тему" : "Увімкнути темну тему"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? <Sun size={20} /> : <Moon size={20} />}</button>
          <button className="icon-button" aria-label="Вийти" onClick={async () => { await api("/logout", "POST").catch(() => {}); signOut(); }}><LogOut size={19} /></button>
        </div>
      </header>
      <main>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {issued && (
          <div className="temp-password" role="status">
            <span>Тимчасовий пароль для {issued.email} (показується один раз, діє {issued.expires_in_hours} год)</span>
            <code>{issued.password}</code>
            <button onClick={() => setIssued(null)}>Приховати</button>
          </div>
        )}
        {journal ? (
          <>
            <Head eyebrow="БЕЗПЕКА" title="Журнал дій розробника" lead="Записи не можна змінити чи видалити." />
            <Table columns={[["Час", (row) => formatDateTime(row.at)], ["Хто", (row) => row.email], ["Дія", (row) => row.action], ["Об’єкт", (row) => row.target || "—"], ["Подробиці", (row) => row.detail || "—"], ["Адреса", (row) => row.ip || "—"]]} rows={journal} />
          </>
        ) : selected && data ? (
          <University data={data} busy={busy} run={run} onBack={() => { setSelected(null); setData(null); }} onAddAdmin={() => open({ kind: "admin" })} onEdit={() => open({ kind: "university", record: data.university })} />
        ) : overview ? (
          <>
            <Head eyebrow="СИСТЕМА" title="Університети" lead="Університети повністю ізольовані один від одного." action={<button className="primary" onClick={() => open({ kind: "university" })}><Plus size={16} /> Університет</button>} />
            <div className="stats-grid">
              {[["Активні сеанси", overview.system.active_sessions], ["Невдалі входи за добу", overview.system.failed_logins_day], ["Розмір бази", overview.system.database_size], ["Сповіщення", overview.system.notifications === "redis" ? "Redis" : "Пам’ять"]].map(([label, value]) => (
                <section className="stat" key={label}><div className="stat-label">{label}</div><strong>{value}</strong></section>
              ))}
            </div>
            <section className="panel">
              {overview.universities.map((item) => (
                <button className="action-row" key={item.university_id} onClick={() => setSelected(item.university_id)}>
                  <strong>{item.name}{item.status === "inactive" ? " · вимкнений" : ""}</strong>
                  <span>Адміністраторів: {item.admins} · користувачів: {item.users} · груп: {item.groups} · дисциплін: {item.disciplines} →</span>
                </button>
              ))}
              {!overview.universities.length && <Empty title="Університетів ще немає" text="Створіть перший і видайте йому адміністратора." />}
            </section>
            <p className="conversion-note">Node.js {overview.system.node} · міграцій бази: {overview.system.migrations}</p>
          </>
        ) : (
          <div className="panel"><p className="muted">Завантаження…</p></div>
        )}
      </main>
      {notice && <div className="toast" role="status">{notice}</div>}
      {modal?.kind === "university" && <UniversityForm record={modal.record} busy={busy} error={error} onClose={() => setModal(null)} onSave={async (form) => (await run(modal.record ? `/universities/${modal.record.university_id}` : "/universities", form, modal.record ? "PATCH" : "POST")) && setModal(null)} />}
      {modal?.kind === "admin" && data && <AdminForm university={data.university} busy={busy} error={error} onClose={() => setModal(null)} onSave={async (form) => (await run(`/universities/${data.university.university_id}/admins`, form)) && setModal(null)} />}
    </div>
  );
}
