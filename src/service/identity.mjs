import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { check, requiredText } from "./error.mjs";

const derive = promisify(scrypt);
const cookieName = "chicken_egg_orca_session";
const hours = 12;
const sessionToken = () => randomBytes(32).toString("base64url");
const tokenKey = (token) => createHash("sha256").update(token).digest("hex");

function normalizeEmail(value) {
  const email = requiredText(value, "登录邮箱", 254).toLowerCase();
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email), 422, "invalid_email", "请输入邮件地址");
  return email;
}

function passwordText(value) {
  check(typeof value === "string" && value.length >= 12 && value.length <= 256,
    422, "invalid_password", "密码需要 12–256 个字符");
  return value;
}

function sessionCookie(token, secure, clear = false) {
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${clear ? 0 : hours * 3600}${secure ? "; Secure" : ""}`;
}

export function getToken(cookie = "") {
  return cookie.split(";").map((item) => item.trim()).find((item) => item.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
}

export function createIdentity(store, { secure = false, clock = Date.now, allowRegistration = true } = {}) {
  function start(user) {
    const token = sessionToken();
    store.put("sessions", "auth", tokenKey(token), { userId: user.id, createdAt: clock(), expiresAt: clock() + hours * 3_600_000 });
    return { user: publicProfile(user), cookie: sessionCookie(token, secure) };
  }

  function publicProfile(user) {
    return { id: user.id, name: user.name, email: user.email, adult: user.adult };
  }

  return {
    async register({ name, email: rawEmail, password, adult }) {
      check(allowRegistration, 403, "registration_closed", "此环境暂停开放注册");
      check(adult === true, 422, "adults_only", "请先确认已成年");
      const email = normalizeEmail(rawEmail);
      const display = requiredText(name, "昵称", 60);
      const salt = randomBytes(16).toString("hex");
      const credential = (await derive(passwordText(password), salt, 64)).toString("hex");
      return store.transaction(() => {
        check(!store.get("login", "auth", email), 409, "account_exists", "该登录方式已有账户");
        const user = { id: randomUUID(), email, name: display, adult, salt, credential };
        store.put("users", "auth", user.id, user);
        store.put("login", "auth", email, { id: user.id });
        return start(user);
      });
    },

    async login({ email: rawEmail, password }) {
      const email = normalizeEmail(rawEmail);
      const index = store.get("login", "auth", email);
      const user = index && store.get("users", "auth", index.id);
      const computed = await derive(passwordText(password), user?.salt || "missing-account-salt", 64);
      check(timingSafeEqual(computed, Buffer.from(user?.credential || "00".repeat(64), "hex")) && user,
        401, "invalid_credentials", "账号或密码不正确");
      return start(user);
    },

    session(token) {
      if (!token || !/^[\w-]{43}$/.test(token)) return null;
      const hash = tokenKey(token);
      const record = store.get("sessions", "auth", hash);
      if (!record) return null;
      if (record.expiresAt <= clock()) {
        store.remove("sessions", "auth", hash);
        return null;
      }
      const user = store.get("users", "auth", record.userId);
      return user ? publicProfile(user) : null;
    },

    logout(token) {
      if (token && /^[\w-]{43}$/.test(token)) store.remove("sessions", "auth", tokenKey(token));
      return sessionCookie("", secure, true);
    },
  };
}
