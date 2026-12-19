import { randomBytes } from "node:crypto";
import { config } from "../config/index.js";
import { sessionChannel, signalSessionChange } from "../services/notificationBus.js";
import { fail } from "../utils/httpError.js";
import { transactional } from "../middleware/unitOfWork.js";
import * as auth from "../services/authService.js";
import { stateDigest } from "../services/authService.js";

const FLOW_COOKIE = "uspikh_oidc";
const cookieOptions = { httpOnly: true, sameSite: "lax", secure: config.isProd, maxAge: 10 * 60 * 1000, path: "/api/auth/google" };

const EXCHANGE_COOKIE = "uspikh_exchange";
const exchangeCookieOptions = { httpOnly: true, sameSite: "lax", secure: config.isProd, path: "/api/auth" };

const readCookie = (req, name) => {
  const pair = String(req.headers.cookie || "")
    .split(/;\s*/)
    .find((item) => item.startsWith(name + "="));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
};

const db = (req) => req.app.locals.deps.pool;

export const options = async (req, res) => {
  const { oidc } = req.app.locals.deps;
  const universities = await auth.activeUniversities(db(req));
  res.json({
    google: Boolean(oidc?.enabled),
    reserve: config.reserveLoginEnabled,
    domains: [...new Set(universities.flatMap((item) => item.email_domains))],
    universities: universities.map((item) => item.name),
  });
};

export const login = async (req, res) => res.json(await auth.loginWithPassword(db(req), req.body ?? {}, req));

export async function logout(req, res) {
  if (req.auth) {
    await auth.revokeSession(db(req), req.auth.jti);
    signalSessionChange(req.app.locals.deps.bus, sessionChannel(req.auth.userId));
  }
  res.json({ message: "Вихід виконано." });
}

export async function role(req, res) {
  if (!req.auth) fail(403, "Ця роль не призначена вашому обліковому запису.");
  res.json(await auth.switchRole(db(req), req.auth, req.body?.role));
}

export async function security(req, res) {
  if (!req.auth) fail(401, "Профіль недоступний.");
  res.json(await auth.securityStatus(db(req), req.auth));
}

export async function password(req, res) {
  if (!req.auth) fail(401, "Профіль недоступний.");
  const result = await auth.changePassword(db(req), req.auth, req.body ?? {});
  signalSessionChange(req.app.locals.deps.bus, sessionChannel(req.auth.userId));
  res.json(result);
}

export function googleStart(req, res) {
  const { oidc } = req.app.locals.deps;
  if (!oidc?.enabled) fail(503, "Вхід через Google не налаштовано. Вкажіть GOOGLE_CLIENT_ID і GOOGLE_CLIENT_SECRET.");
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const codeVerifier = randomBytes(48).toString("base64url");
  res.cookie(FLOW_COOKIE, JSON.stringify({ state, nonce, codeVerifier }), cookieOptions);
  res.redirect(oidc.authorizationUrl({ state, nonce, codeChallenge: stateDigest(codeVerifier) }));
}

export async function googleCallback(req, res) {
  const { oidc } = req.app.locals.deps;
  const back = (query) => res.redirect(`${config.frontendUrl}/#/auth/callback?${new URLSearchParams(query)}`);
  res.clearCookie(FLOW_COOKIE, { path: cookieOptions.path });
  let flow;
  try {
    flow = JSON.parse(readCookie(req, FLOW_COOKIE));
  } catch {
    flow = null;
  }
  if (!oidc?.enabled || !flow || typeof req.query.code !== "string" || req.query.state !== flow.state) return back({ error: "state" });
  let profile;
  try {
    profile = await oidc.exchange({ code: req.query.code, codeVerifier: flow.codeVerifier, nonce: flow.nonce });
  } catch {
    return back({ error: "google" });
  }
  const result = await auth.loginWithGoogle(db(req), profile, req);
  if (result.error) return back({ error: result.error });
  const { code, binding, maxAge } = await auth.createExchangeCode(db(req), result.account);
  res.cookie(EXCHANGE_COOKIE, binding, { ...exchangeCookieOptions, maxAge });
  back({ code });
}

export async function exchange(req, res) {
  const session = await auth.exchangeCode(db(req), req.body?.code, readCookie(req, EXCHANGE_COOKIE));
  res.clearCookie(EXCHANGE_COOKIE, { path: exchangeCookieOptions.path });
  res.json(session);
}

const adminOnly = (c) => {
  if (c.actor.role !== "admin") fail(403, "Дія доступна лише адміністратору.");
};
export const issueReservePassword = transactional(async (c) => {
  adminOnly(c);
  const data = await auth.issueReservePassword(c.client, c.actor, c.recordId, c.audit);
  c.sessionChanges.add(c.recordId);
  return { status: 201, data };
});
export const unlockAccount = transactional(async (c) => {
  adminOnly(c);
  return { status: 200, data: await auth.unlockAccount(c.client, c.actor, c.recordId, c.audit) };
});
export const loginEvents = transactional(
  async (c) => {
    adminOnly(c);
    return { status: 200, data: await auth.listLoginEvents(c.client, c.actor.university_id, Number(c.req.query.limit) || 100) };
  },
  { write: false },
);
