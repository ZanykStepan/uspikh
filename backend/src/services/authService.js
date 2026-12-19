import { randomUUID, randomBytes, createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config/index.js";
import { fail } from "../utils/httpError.js";
import { isCorporateEmail } from "../domain/validators.js";
import { hashSecret, verifySecret, passwordProblem, generateTemporaryPassword } from "../utils/passwords.js";

const BAD_CREDENTIALS = "Невірна університетська пошта або пароль.";
const TOO_MANY = "Забагато невдалих спроб. Обліковий запис тимчасово заблоковано, спробуйте пізніше.";
const dummyHash = await hashSecret(randomBytes(8).toString("hex"));

export const normalizeEmail = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase();

const publicUser = (row) => ({ user_id: row.user_id, full_name: row.full_name, role: row.role, roles: row.roles, email: row.email });

export async function findAccount(db, where, value) {
  const { rows } = await db.query(
    `SELECT u.*, v.email_domains, v.status AS university_status,
            COALESCE((SELECT array_agg(r.role ORDER BY r.position) FROM user_roles r WHERE r.user_id = u.user_id), ARRAY[u.role]) AS roles
       FROM users u JOIN universities v ON v.university_id = u.university_id WHERE ${where}`,
    [value],
  );
  return rows[0] || null;
}

const loginAllowed = (account) => account && account.university_status === "active" && ["active", "graduated"].includes(account.status);
// Пошта має належати домену того університету, де зареєстровано обліковий запис.
const domainAllowed = (account, email) => account && isCorporateEmail(email, account.email_domains);

export async function activeUniversities(db) {
  const { rows } = await db.query(
    "SELECT name, short_name, email_domains FROM universities WHERE status = 'active' ORDER BY university_id",
  );
  return rows;
}

export async function logEvent(db, { userId = null, email = null, method, success, reason = null, req }) {
  await db.query("INSERT INTO login_events (user_id, email, method, success, reason, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
    userId,
    email?.slice(0, 254) ?? null,
    method,
    success,
    reason,
    req?.ip ?? null,
    String(req?.headers?.["user-agent"] || "").slice(0, 300) || null,
  ]);
}

export async function issueSession(db, account, { method, role = account.role }) {
  const jti = randomUUID();
  const expiresAt = new Date(Date.now() + config.jwtTtlHours * 3600_000);
  await db.query("INSERT INTO sessions (jti, user_id, role, method, expires_at) VALUES ($1,$2,$3,$4,$5)", [
    jti,
    account.user_id,
    role,
    method,
    expiresAt,
  ]);
  const token = jwt.sign({ sub: String(account.user_id), jti }, config.jwtSecret, {
    algorithm: "HS256",
    expiresIn: `${config.jwtTtlHours}h`,
  });
  return { token, user: publicUser({ ...account, role }) };
}

// Спроба резервується одним запитом ще до перевірки пароля, тому паралельні запити не обходять ліміт.
async function claimAttempt(db, userId) {
  const { rows } = await db.query(
    `UPDATE users SET failed_attempts = CASE WHEN locked_until IS NULL THEN failed_attempts + 1 ELSE 1 END, locked_until = NULL
      WHERE user_id = $1 AND (locked_until <= now() OR (locked_until IS NULL AND failed_attempts < $2))
      RETURNING failed_attempts`,
    [userId, config.maxFailedAttempts],
  );
  return rows[0]?.failed_attempts ?? null;
}

async function lockAccount(db, userId) {
  await db.query("UPDATE users SET failed_attempts = 0, locked_until = now() + make_interval(mins => $2) WHERE user_id = $1", [
    userId,
    config.lockMinutes,
  ]);
}

export async function loginWithPassword(db, { email, password }, req) {
  if (!config.reserveLoginEnabled) fail(403, "Резервний вхід вимкнено. Скористайтеся входом через Google.");
  const address = normalizeEmail(email);
  const found = await findAccount(db, "u.email = $1", address);
  const account = domainAllowed(found, address) ? found : null;
  const attempt = account ? await claimAttempt(db, account.user_id) : 0;
  if (attempt === null) {
    await logEvent(db, { userId: account.user_id, email: address, method: "password", success: false, reason: "locked", req });
    fail(429, TOO_MANY);
  }
  const valid = await verifySecret(typeof password === "string" ? password : "", account?.password_hash || dummyHash);
  if (!account || !loginAllowed(account) || !account.password_hash || !valid) {
    if (attempt >= config.maxFailedAttempts) await lockAccount(db, account.user_id);
    await logEvent(db, {
      userId: account?.user_id ?? null,
      email: address,
      method: "password",
      success: false,
      reason: account ? "bad_password" : "unknown_user",
      req,
    });
    fail(401, BAD_CREDENTIALS);
  }
  await db.query("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", [account.user_id]);
  if (account.must_change_password && account.password_expires_at && new Date(account.password_expires_at) < new Date()) {
    await logEvent(db, { userId: account.user_id, email: address, method: "password", success: false, reason: "temporary_expired", req });
    fail(401, "Строк дії тимчасового пароля минув. Зверніться до адміністратора по новий.");
  }
  await logEvent(db, { userId: account.user_id, email: address, method: "password", success: true, req });
  return { ...(await issueSession(db, account, { method: "password" })), must_change_password: account.must_change_password };
}

export async function authenticateToken(db, token) {
  let claims;
  try {
    claims = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
  const { rows } = await db.query(
    `SELECT s.user_id, s.role, s.method, s.jti, u.must_change_password, u.university_id
       FROM sessions s JOIN users u ON u.user_id = s.user_id
       JOIN universities v ON v.university_id = u.university_id AND v.status = 'active'
      WHERE s.jti = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND (u.status = 'active' OR (u.status = 'graduated' AND s.role = 'student'))
        AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.user_id AND r.role = s.role)`,
    [claims.jti],
  );
  const row = rows[0];
  return row
    ? { userId: row.user_id, role: row.role, method: row.method, jti: row.jti, mustChangePassword: row.must_change_password, universityId: row.university_id }
    : null;
}

export async function revokeSession(db, jti) {
  await db.query("UPDATE sessions SET revoked_at = now() WHERE jti = $1", [jti]);
}

export async function switchRole(db, auth, selected) {
  const account = await findAccount(db, "u.user_id = $1", auth.userId);
  if (
    !account ||
    typeof selected !== "string" ||
    !account.roles.includes(selected) ||
    (account.status === "graduated" && selected !== "student")
  ) {
    fail(403, "Ця роль не призначена вашому обліковому запису.");
  }
  await db.query("UPDATE sessions SET role = $2 WHERE jti = $1", [auth.jti, selected]);
  return { role: selected, roles: account.roles };
}

export async function changePassword(db, auth, { current_password, new_password }) {
  const problem = passwordProblem(new_password);
  if (problem) fail(422, problem);
  const account = await findAccount(db, "u.user_id = $1", auth.userId);
  if (!account) fail(401, "Профіль недоступний.");
  if (account.password_hash && !(await verifySecret(typeof current_password === "string" ? current_password : "", account.password_hash))) {
    fail(403, "Поточний пароль введено неправильно.");
  }
  if (account.password_hash && (await verifySecret(new_password, account.password_hash)))
    fail(422, "Новий пароль має відрізнятися від поточного.");
  await db.query(
    "UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = false, password_expires_at = NULL WHERE user_id = $1",
    [account.user_id, await hashSecret(new_password)],
  );
  await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND jti <> $2 AND revoked_at IS NULL", [
    account.user_id,
    auth.jti,
  ]);
  return { message: "Резервний пароль збережено." };
}

export async function securityStatus(db, auth) {
  const account = await findAccount(db, "u.user_id = $1", auth.userId);
  return {
    has_password: Boolean(account?.password_hash),
    must_change_password: Boolean(account?.must_change_password),
    method: auth.method,
  };
}

export async function issueReservePassword(db, actor, userId, audit) {
  const account = await findAccount(db, "u.user_id = $1", userId);
  if (!account || account.university_id !== actor.university_id) fail(404, "Користувача не знайдено.");
  if (account.roles.includes("admin") && account.user_id !== actor.user_id)
    fail(403, "Обліковими записами адміністраторів керує лише розробник.");
  const password = generateTemporaryPassword();
  await db.query(
    "UPDATE users SET password_hash = $2, password_changed_at = now(), must_change_password = true, password_expires_at = now() + make_interval(hours => $3), failed_attempts = 0, locked_until = NULL WHERE user_id = $1",
    [userId, await hashSecret(password), config.tempPasswordHours],
  );
  await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
  audit(actor, "security.reserve_password", `user:${userId}`, "Видано тимчасовий резервний пароль");
  return {
    user_id: userId,
    email: account.email,
    password,
    expires_in_hours: config.tempPasswordHours,
    message: `Передайте пароль користувачу. Повторно він не показується; діє ${config.tempPasswordHours} год і при першому вході його потрібно змінити.`,
  };
}

export async function unlockAccount(db, actor, userId, audit) {
  const account = await findAccount(db, "u.user_id = $1", userId);
  if (!account || account.university_id !== actor.university_id) fail(404, "Користувача не знайдено.");
  await db.query("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1", [userId]);
  audit(actor, "security.unlock", `user:${userId}`, "Блокування знято");
  return { message: "Обліковий запис розблоковано." };
}

export async function listLoginEvents(db, universityId, limit = 100) {
  const { rows } = await db.query(
    `SELECT e.event_id, e.user_id, u.full_name, e.email, e.method, e.success, e.reason, e.ip, e.at,
            (u.locked_until > now()) AS locked
       FROM login_events e JOIN users u ON u.user_id = e.user_id AND u.university_id = $1
      ORDER BY e.event_id DESC LIMIT $2`,
    [universityId, Math.min(Math.max(limit, 1), 500)],
  );
  return rows;
}

export const stateDigest = (value) => createHash("sha256").update(value).digest("base64url");

export async function loginWithGoogle(db, profile, req) {
  const address = normalizeEmail(profile.email);
  const domains = (await activeUniversities(db)).flatMap((university) => university.email_domains);
  const domainOk = isCorporateEmail(address, domains) && (!profile.hd || domains.includes(String(profile.hd).toLowerCase()));
  if (!profile.email_verified || !domainOk) {
    await logEvent(db, { email: address, method: "google", success: false, reason: "domain_denied", req });
    return { error: "domain" };
  }
  const account = await findAccount(db, "u.email = $1", address);
  if (!loginAllowed(account) || !domainAllowed(account, address)) {
    await logEvent(db, {
      userId: account?.user_id ?? null,
      email: address,
      method: "google",
      success: false,
      reason: "not_registered",
      req,
    });
    return { error: "not_registered" };
  }
  if (account.google_sub && account.google_sub !== profile.sub) {
    await logEvent(db, { userId: account.user_id, email: address, method: "google", success: false, reason: "sub_mismatch", req });
    return { error: "not_registered" };
  }
  if (!account.google_sub) await db.query("UPDATE users SET google_sub = $2 WHERE user_id = $1", [account.user_id, profile.sub]);
  await logEvent(db, { userId: account.user_id, email: address, method: "google", success: true, req });
  return { account };
}

const EXCHANGE_SECONDS = 60;

// Після Google браузер отримує не токен, а одноразовий код, який діє лише разом із cookie того самого браузера.
export async function createExchangeCode(db, account) {
  const code = randomBytes(32).toString("base64url");
  const binding = randomBytes(32).toString("base64url");
  await db.query("DELETE FROM auth_codes WHERE expires_at < now()");
  await db.query(
    "INSERT INTO auth_codes (code_hash, binding_hash, user_id, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))",
    [stateDigest(code), stateDigest(binding), account.user_id, EXCHANGE_SECONDS],
  );
  return { code, binding, maxAge: EXCHANGE_SECONDS * 1000 };
}

export async function exchangeCode(db, code, binding) {
  const invalid = () => fail(401, "Сеанс входу завершився. Спробуйте ще раз.");
  if (typeof code !== "string" || !binding) invalid();
  const { rows } = await db.query(
    "DELETE FROM auth_codes WHERE code_hash = $1 AND binding_hash = $2 AND expires_at > now() RETURNING user_id",
    [stateDigest(code), stateDigest(binding)],
  );
  const account = rows[0] && (await findAccount(db, "u.user_id = $1", rows[0].user_id));
  if (!loginAllowed(account)) invalid();
  return issueSession(db, account, { method: "google" });
}
