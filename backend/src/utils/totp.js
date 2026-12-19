// Одноразові коди за RFC 6238 (SHA-1, 6 цифр, 30 с) — їх показують застосунки-автентифікатори.
import { createHmac, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_SECONDS = 30;

export function base32Encode(buffer) {
  const bits = [...buffer].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  return (bits.match(/.{1,5}/g) || []).map((chunk) => ALPHABET[parseInt(chunk.padEnd(5, "0"), 2)]).join("");
}

export function base32Decode(text) {
  const bits = [
    ...String(text)
      .toUpperCase()
      .replace(/[^A-Z2-7]/g, ""),
  ]
    .map((char) => ALPHABET.indexOf(char).toString(2).padStart(5, "0"))
    .join("");
  return Buffer.from((bits.match(/.{8}/g) || []).map((chunk) => parseInt(chunk, 2)));
}

export const generateSecret = () => base32Encode(randomBytes(20));

export function totpCode(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

// Повертає номер інтервалу, якому відповідає код (допускається зсув годинника на один інтервал), або null.
export function matchTotp(secret, code, now = Date.now()) {
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  return [current, current - 1, current + 1].find((step) => totpCode(secret, step) === String(code)) ?? null;
}

export const otpauthUrl = (secret, email) =>
  `otpauth://totp/${encodeURIComponent(`Успіх:${email}`)}?secret=${secret}&issuer=${encodeURIComponent("Успіх")}`;
