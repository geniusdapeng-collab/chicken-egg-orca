const { developmentOrigin, approvedOrigin } = require("../config");
const cookieKey = "chicken_egg_orca_session";

function platformOrigin(isRelease) {
  const value = isRelease ? approvedOrigin : (approvedOrigin || developmentOrigin);
  if (!value) return "";
  if (/^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(value)) return value;
  if (!isRelease && /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(value)) return value;
  throw new Error("接口地址必须是获准的 HTTPS 来源");
}

function cookieFrom(response) {
  const cookies = Array.isArray(response.cookies) ? [...response.cookies] : [];
  for (const [key, value] of Object.entries(response.header || {})) {
    if (key.toLowerCase() === "set-cookie") cookies.push(...(Array.isArray(value) ? value : [value]));
  }
  for (const value of cookies) {
    if (typeof value !== "string") continue;
    const match = /(?:^|[,;]\s*)chicken_egg_orca_session=([\w-]{43})(?=;|,|$)/.exec(value);
    if (match) return cookieKey + "=" + match[1];
  }
  return "";
}

function createApi(appWx, origin) {
  let cookie = "";
  let user = null;
  let count = 0;

  const newKey = () => "wx-" + Date.now().toString(36) + "-" + (++count).toString(36) + "-" +
    Math.random().toString(36).slice(2, 11);
  const clear = () => { cookie = ""; user = null; };

  function request(path, options = {}) {
    if (!origin) return Promise.reject(new Error("此版本尚未设置获准的服务地址"));
    if (!/^\/(?:v1\/[A-Za-z0-9_/?%=&.:-]+|healthz)$/.test(path)) {
      return Promise.reject(new Error("此接口地址无法使用"));
    }
    const method = options.method || "GET";
    const header = { ...(options.data ? { "content-type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.key ? { "Idempotency-Key": options.key } : {}) };
    return new Promise((resolve, reject) => {
      appWx.request({
        url: origin + path, method, header, ...(options.data ? { data: options.data } : {}), timeout: 15000,
        success(response) {
          const status = response.statusCode;
          if (status >= 200 && status < 300) {
            resolve({ data: response.data, session: cookieFrom(response) });
          } else {
            if (status === 401 && !path.startsWith("/v1/auth/")) clear();
            const error = new Error(response.data?.message || "服务请求失败");
            error.status = status;
            error.code = response.data?.code;
            reject(error);
          }
        },
        fail() { reject(new Error("连接中断，请检查服务后用原操作重试")); },
      });
    });
  }

  return {
    get origin() { return origin; },
    get user() { return user; },
    newKey,
    async get(path) { return (await request(path)).data; },
    async post(path, data, key) { return (await request(path, { method: "POST", data, key })).data; },
    async put(path, data, key) { return (await request(path, { method: "PUT", data, key })).data; },
    async login(form, isNew) {
      const { data, session } = await request(isNew ? "/v1/auth/register" : "/v1/auth/login", {
        method: "POST", data: form,
      });
      if (!session || !data?.user) throw new Error("服务没有返回可用于本端的会话凭据");
      cookie = session;
      user = data.user;
      return user;
    },
    async logout() {
      if (cookie) await request("/v1/auth/logout", { method: "POST" });
      clear();
    },
  };
}

module.exports = { platformOrigin, cookieFrom, createApi };
