// Кабінет розробника: університети, їхні адміністратори та безпека. Навчальні дані доступні лише для перегляду.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config/index.js";
import { fail } from "../utils/httpError.js";
import { verifySecret, hashSecret, generateTemporaryPassword } from "../utils/passwords.js";
import { matchTotp } from "../utils/totp.js";
import { isCorporateEmail } from "../domain/validators.js";
import { findAccount, normalizeEmail } from "./authService.js";

export const SESSION_MINUTES = 60;
export const MIN_PASSWORD = 14;
const BAD_CREDENTIALS = "Невірні дані входу.";
const dummyHash = await hashSecret(randomUUID());

export async function recordAction(db, developerId, action, target, detail, ip) {
  await db.query("INSERT INTO developer_audit (developer_id, action, target, detail, ip) VALUES ($1,$2,$3,$4,$5)", [
    developerId,
    action,
    target,
    detail,
    ip ?? null,
  ]);
}

export async function login(db, { email, password, code }, req) {
  const address = normalizeEmail(email);
  const found = (await db.query("SELECT * FROM developers WHERE email = $1", [address])).rows[0];
  let attempt = 0;
  if (found) {
    const claimed = await db.query(
      `UPDATE developers SET failed_attempts = CASE WHEN locked_until IS NULL THEN failed_attempts + 1 ELSE 1 END, locked_until = NULL
        WHERE developer_id = $1 AND (locked_until <= now() OR (locked_until IS NULL AND failed_attempts < $2))
        RETURNING failed_attempts`,
      [found.developer_id, config.maxFailedAttempts],
    );
    if (!claimed.rows[0]) fail(429, "Забагато невдалих спроб. Спробуйте пізніше.");
    attempt = claimed.rows[0].failed_attempts;
  }
  const passwordOk = await verifySecret(typeof password === "string" ? password : "", found?.password_hash || dummyHash);
  const step = found && passwordOk ? matchTotp(found.totp_secret, code) : null;
  // Кожен код одноразовий: той самий або старіший інтервал повторно не приймається.
  const fresh =
    step !== null &&
    (await db
      .query("UPDATE developers SET last_totp_step = $2 WHERE developer_id = $1 AND last_totp_step < $2", [found.developer_id, step])
      .then((result) => result.rowCount === 1));
  if (!fresh) {
    if (found && attempt >= config.maxFailedAttempts)
      await db.query(
        "UPDATE developers SET failed_attempts = 0, locked_until = now() + make_interval(mins => $2) WHERE developer_id = $1",
        [found.developer_id, config.lockMinutes],
      );
    if (found) await recordAction(db, found.developer_id, "login.failed", null, null, req.ip);
    fail(401, BAD_CREDENTIALS);
  }
  await db.query("UPDATE developers SET failed_attempts = 0, locked_until = NULL WHERE developer_id = $1", [found.developer_id]);
  const jti = randomUUID();
  await db.query("INSERT INTO developer_sessions (jti, developer_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))", [
    jti,
    found.developer_id,
    SESSION_MINUTES,
  ]);
  await recordAction(db, found.developer_id, "login", null, null, req.ip);
  const token = jwt.sign({ sub: String(found.developer_id), jti }, config.jwtSecret, {
    algorithm: "HS256",
    expiresIn: `${SESSION_MINUTES}m`,
    audience: "developer",
  });
  return { token, email: found.email, expires_in_minutes: SESSION_MINUTES };
}

export async function authenticateDeveloper(db, token) {
  let claims;
  try {
    claims = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"], audience: "developer" });
  } catch {
    return null;
  }
  const { rows } = await db.query(
    `SELECT d.developer_id, d.email, s.jti FROM developer_sessions s JOIN developers d ON d.developer_id = s.developer_id
      WHERE s.jti = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [claims.jti],
  );
  return rows[0] || null;
}

export const logout = (db, developer) => db.query("UPDATE developer_sessions SET revoked_at = now() WHERE jti = $1", [developer.jti]);

const rowsOf = async (db, sql, params = []) => (await db.query(sql, params)).rows;

export async function overview(db, bus) {
  const universities = await rowsOf(
    db,
    `SELECT v.*,
       (SELECT count(*) FROM users u WHERE u.university_id = v.university_id)::int AS users,
       (SELECT count(*) FROM groups g WHERE g.university_id = v.university_id AND g.status = 'active')::int AS groups,
       (SELECT count(*) FROM disciplines d WHERE d.university_id = v.university_id)::int AS disciplines,
       (SELECT count(*) FROM users u JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'admin'
          WHERE u.university_id = v.university_id AND u.status = 'active')::int AS admins
       FROM universities v ORDER BY v.university_id`,
  );
  const [system] = await rowsOf(
    db,
    `SELECT (SELECT count(*) FROM sessions WHERE revoked_at IS NULL AND expires_at > now())::int AS active_sessions,
            (SELECT count(*) FROM login_events WHERE NOT success AND at > now() - interval '24 hours')::int AS failed_logins_day,
            (SELECT count(*) FROM schema_migrations)::int AS migrations,
            pg_size_pretty(pg_database_size(current_database())) AS database_size`,
  );
  return { universities, system: { ...system, notifications: bus.kind, node: process.version } };
}

async function requireUniversity(db, universityId) {
  const row = (await rowsOf(db, "SELECT * FROM universities WHERE university_id = $1", [universityId]))[0];
  if (!row) fail(404, "Університет не знайдено.");
  return row;
}

export async function universityData(db, universityId) {
  const university = await requireUniversity(db, universityId);
  const own = [universityId];
  const query = (sql) => rowsOf(db, sql, own);
  return {
    university,
    faculties: await query("SELECT faculty_id, name FROM faculties WHERE university_id = $1 ORDER BY name"),
    departments: await query("SELECT department_id, faculty, name FROM departments WHERE university_id = $1 ORDER BY faculty, name"),
    users: await query(
      `SELECT u.user_id, u.full_name, u.email, u.status, u.faculty, (u.locked_until > now()) AS locked,
              (SELECT array_agg(r.role ORDER BY r.position) FROM user_roles r WHERE r.user_id = u.user_id) AS roles,
              (SELECT count(*) FROM sessions s WHERE s.user_id = u.user_id AND s.revoked_at IS NULL AND s.expires_at > now())::int AS sessions
         FROM users u WHERE u.university_id = $1 ORDER BY u.full_name`,
    ),
    groups: await query(
      `SELECT g.group_id, g.name, g.faculty, g.course, g.specialty, g.status, d.name AS department
         FROM groups g LEFT JOIN departments d ON d.department_id = g.department_id WHERE g.university_id = $1 ORDER BY g.name`,
    ),
    disciplines: await query(
      `SELECT d.discipline_id, d.name, d.credits, d.is_elective, d.status, p.name AS department
         FROM disciplines d LEFT JOIN departments p ON p.department_id = d.department_id WHERE d.university_id = $1 ORDER BY d.name`,
    ),
    grades: await query(
      `SELECT g.grade_id, u.full_name, d.name AS discipline, l.topic, l.lesson_date, g.value, l.max_score, g.updated_at
         FROM grades g JOIN lessons l ON l.lesson_id = g.lesson_id
         JOIN teaching_assignments a ON a.assignment_id = l.assignment_id
         JOIN disciplines d ON d.discipline_id = a.discipline_id JOIN users u ON u.user_id = g.student_id
        WHERE d.university_id = $1 ORDER BY g.updated_at DESC, g.grade_id DESC LIMIT 1000`,
    ),
    debts: await query(
      `SELECT b.debt_id, u.full_name, d.name AS discipline, b.reason, b.status, b.deadline
         FROM debts b JOIN users u ON u.user_id = b.student_id JOIN disciplines d ON d.discipline_id = b.discipline_id
        WHERE d.university_id = $1 ORDER BY b.debt_id DESC`,
    ),
    audit: await query(
      `SELECT a.audit_id, u.full_name, a.action, a.target, a.detail, a.faculty, a.at
         FROM audit_logs a LEFT JOIN users u ON u.user_id = a.actor_id
        WHERE a.university_id = $1 ORDER BY a.audit_id DESC LIMIT 500`,
    ),
    logins: await query(
      `SELECT e.event_id, u.full_name, e.email, e.method, e.success, e.reason, e.ip, e.at
         FROM login_events e JOIN users u ON u.user_id = e.user_id
        WHERE u.university_id = $1 ORDER BY e.event_id DESC LIMIT 500`,
    ),
  };
}

function universityValues(body, current = {}) {
  const name = String(body.name ?? current.name ?? "").trim();
  const shortName = String(body.short_name ?? current.short_name ?? "").trim();
  const raw = body.email_domains ?? current.email_domains ?? [];
  const domains = [
    ...new Set(
      (Array.isArray(raw) ? raw : String(raw).split(/[,\s;]+/))
        .map((item) => String(item).trim().toLowerCase().replace(/^@/, ""))
        .filter(Boolean),
    ),
  ];
  const status = body.status ?? current.status ?? "active";
  if (name.length < 3 || name.length > 200) fail(422, "Назва університету — 3–200 символів.");
  if (!shortName || shortName.length > 40) fail(422, "Коротка назва — 1–40 символів.");
  if (!domains.length || domains.some((domain) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)))
    fail(422, "Вкажіть хоча б один домен пошти, наприклад university.edu.ua.");
  if (!["active", "inactive"].includes(status)) fail(422, "Оберіть статус.");
  return { name, shortName, domains, status };
}

// Домен пошти належить лише одному університету: так вони не перетинаються.
async function assertDomainsFree(db, domains, universityId = 0) {
  const taken = await rowsOf(
    db,
    "SELECT d.value AS domain FROM universities v, jsonb_array_elements_text(v.email_domains) d WHERE v.university_id <> $1 AND d.value = ANY($2)",
    [universityId, domains],
  );
  if (taken.length) fail(409, `Домен ${taken[0].domain} вже належить іншому університету.`);
}

export async function createUniversity(db, body) {
  const value = universityValues(body);
  await assertDomainsFree(db, value.domains);
  const [row] = await rowsOf(db, "INSERT INTO universities (name, short_name, email_domains, status) VALUES ($1,$2,$3,$4) RETURNING *", [
    value.name,
    value.shortName,
    JSON.stringify(value.domains),
    value.status,
  ]);
  return row;
}

export async function updateUniversity(db, universityId, body) {
  const value = universityValues(body, await requireUniversity(db, universityId));
  await assertDomainsFree(db, value.domains, universityId);
  const [row] = await rowsOf(
    db,
    "UPDATE universities SET name = $2, short_name = $3, email_domains = $4, status = $5 WHERE university_id = $1 RETURNING *",
    [universityId, value.name, value.shortName, JSON.stringify(value.domains), value.status],
  );
  if (row.status === "inactive")
    await db.query(
      "UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT user_id FROM users WHERE university_id = $1)",
      [universityId],
    );
  return row;
}

async function temporaryPassword(db, userId) {
  const password = generateTemporaryPassword();
  await db.query(
    `UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = true,
       password_expires_at = now() + make_interval(hours => $3), failed_attempts = 0, locked_until = NULL WHERE user_id = $1`,
    [userId, await hashSecret(password), config.tempPasswordHours],
  );
  await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
  return { password, expires_in_hours: config.tempPasswordHours };
}

// Новий адміністратор: новий обліковий запис або роль наявному користувачу цього університету.
export async function createAdmin(db, universityId, body) {
  const university = await requireUniversity(db, universityId);
  const email = normalizeEmail(body.email);
  if (!isCorporateEmail(email, university.email_domains) || email.length > 254)
    fail(422, `Пошта має належати домену університету (@${university.email_domains.join(" або @")}).`);
  const existing = await findAccount(db, "u.email = $1", email);
  if (existing) {
    if (existing.university_id !== universityId) fail(409, "Цю адресу зареєстровано в іншому університеті.");
    return setAdmin(db, existing.user_id, true);
  }
  const fullName = String(body.full_name || "").trim();
  if (fullName.length < 3 || fullName.length > 200) fail(422, "Вкажіть ПІБ (3–200 символів).");
  const faculty =
    (await rowsOf(db, "SELECT name FROM faculties WHERE university_id = $1 ORDER BY faculty_id LIMIT 1", [universityId]))[0]?.name ?? null;
  const [{ user_id }] = await rowsOf(
    db,
    "INSERT INTO users (university_id, full_name, email, role, status, faculty) VALUES ($1,$2,$3,'admin','active',$4) RETURNING user_id",
    [universityId, fullName, email, faculty],
  );
  await db.query("INSERT INTO user_roles (user_id, role, position) VALUES ($1, 'admin', 0)", [user_id]);
  return { user_id, email, ...(await temporaryPassword(db, user_id)) };
}

export async function setAdmin(db, userId, enabled) {
  const account = await findAccount(db, "u.user_id = $1", userId);
  if (!account) fail(404, "Користувача не знайдено.");
  const isAdmin = account.roles.includes("admin");
  if (enabled) {
    if (!isAdmin) {
      await db.query(
        "INSERT INTO user_roles (user_id, role, position) SELECT $1, 'admin', COALESCE(max(position), -1) + 1 FROM user_roles WHERE user_id = $1",
        [userId],
      );
    }
    if (account.status !== "active") await db.query("UPDATE users SET status = 'active' WHERE user_id = $1", [userId]);
    return { user_id: userId, email: account.email, message: "Роль адміністратора видано." };
  }
  if (!isAdmin) fail(409, "Користувач не є адміністратором.");
  const others = await rowsOf(
    db,
    `SELECT 1 FROM users u JOIN user_roles r ON r.user_id = u.user_id AND r.role = 'admin'
      WHERE u.university_id = $1 AND u.status = 'active' AND u.user_id <> $2`,
    [account.university_id, userId],
  );
  if (!others.length) fail(409, "Це останній активний адміністратор університету. Спершу призначте іншого.");
  const rest = account.roles.filter((role) => role !== "admin");
  if (rest.length) {
    await db.query("DELETE FROM user_roles WHERE user_id = $1 AND role = 'admin'", [userId]);
    await db.query("UPDATE users SET role = $2 WHERE user_id = $1 AND role = 'admin'", [userId, rest[0]]);
  } else {
    // Інших ролей немає: обліковий запис лишається в історії, але деактивується.
    await db.query("UPDATE users SET status = 'inactive' WHERE user_id = $1", [userId]);
  }
  await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
  return {
    user_id: userId,
    email: account.email,
    message: rest.length ? "Роль адміністратора забрано." : "Інших ролей немає, тому обліковий запис деактивовано.",
  };
}

async function requireUser(db, userId) {
  const account = await findAccount(db, "u.user_id = $1", userId);
  if (!account) fail(404, "Користувача не знайдено.");
  return account;
}

export async function unlock(db, userId) {
  await requireUser(db, userId);
  await db.query("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", [userId]);
  return { message: "Блокування знято." };
}

export async function revokeSessions(db, userId) {
  await requireUser(db, userId);
  const result = await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
  return { message: `Відкликано сеансів: ${result.rowCount}.` };
}

export async function reservePassword(db, userId) {
  const account = await requireUser(db, userId);
  return { user_id: userId, email: account.email, ...(await temporaryPassword(db, userId)) };
}

export const ownAudit = (db) =>
  rowsOf(
    db,
    `SELECT a.entry_id, d.email, a.action, a.target, a.detail, a.ip, a.at FROM developer_audit a
       LEFT JOIN developers d ON d.developer_id = a.developer_id ORDER BY a.entry_id DESC LIMIT 500`,
  );
