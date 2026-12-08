import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { gameArt } from "../demo/art-assets.mjs";
import { ServiceError, check } from "./error.mjs";
import { getToken } from "./identity.mjs";

const mime = new Map([["html", "text/html"], ["mjs", "text/javascript"], ["css", "text/css"], ["webp", "image/webp"]]);
const mutations = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const defaultAssets = {
  "/": "./demo/ritual.html", "/market": "./demo/index.html",
  "/ritual.css": "./demo/ritual.css", "/ritual-ui.mjs": "./demo/ritual-ui.mjs",
  "/ritual-game.mjs": "./ritual-game.mjs", "/ritual-catalog.mjs": "./ritual-catalog.mjs", "/demo.css": "./demo/demo.css", "/app.mjs": "./demo/app.mjs",
  "/visuals.css": "./demo/visuals.css", "/visuals.mjs": "./demo/visuals.mjs",
  "/story.css": "./demo/story.css", "/story-content.mjs": "./demo/story-content.mjs", "/sounds.mjs": "./demo/sounds.mjs",
  "/trap-lessons.mjs": "./demo/trap-lessons.mjs",
  "/pastoral.css": "./demo/pastoral.css", "/shop-journey.mjs": "./demo/shop-journey.mjs",
  "/transfer.css": "./demo/transfer.css", "/transfer-practice.mjs": "./demo/transfer-practice.mjs",
  "/transfer-study.mjs": "./transfer-study.mjs",
  "/market-first.mjs": "./market-first.mjs", "/market-first-ui.mjs": "./demo/market-first-ui.mjs",
  "/market-first.css": "./demo/market-first.css",
  "/first-week.mjs": "./first-week.mjs",
  "/first-week-study.mjs": "./first-week-study.mjs",
  "/first-week-ui.mjs": "./demo/first-week-ui.mjs",
  "/first-week-study-ui.mjs": "./demo/first-week-study-ui.mjs",
  "/first-week.css": "./demo/first-week.css",
  "/game.mjs": "./game.mjs", "/scenarios.mjs": "./scenarios.mjs", "/game-save.mjs": "./game-save.mjs",
  "/simulation-worker.mjs": "./demo/simulation-worker.mjs",
  "/finance": "./workbench/index.html", "/finance.css": "./workbench/finance.css", "/finance.mjs": "./workbench/finance.mjs",
  "/dialogue.css": "./workbench/dialogue.css", "/dialogue-ui.mjs": "./workbench/dialogue-ui.mjs",
  "/spending-insights.css": "./workbench/spending-insights.css", "/spending-insights.mjs": "./workbench/spending-insights.mjs",
  ...gameArt,
};

export function respond(response, status, payload, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  response.end(status === 204 ? undefined : JSON.stringify(payload));
}

export function requestKey(request) {
  const value = request.headers["idempotency-key"];
  check(typeof value === "string" && /^[A-Za-z0-9:_-]{8,120}$/.test(value), 422, "invalid_idempotency_key", "请保留原操作编号后重试");
  return value;
}

export function readBody(request, limit = 1_300_000) {
  check(/^(application\/json)(?:;.*)?$/i.test(request.headers["content-type"] ?? ""),
    415, "json_required", "请发送 JSON 内容");
  check(Number(request.headers["content-length"] ?? 0) <= limit, 413, "body_too_large", "提交内容过大");
  return new Promise((resolve, reject) => {
    let size = 0;
    let exceeded = false;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (!exceeded && size > limit) {
        exceeded = true;
        reject(new ServiceError(413, "body_too_large", "提交内容过大"));
      }
      if (!exceeded) chunks.push(chunk);
    });
    request.once("aborted", () => reject(new ServiceError(400, "request_aborted", "连接提前关闭")));
    request.once("error", reject);
    request.once("end", () => {
      if (exceeded) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        check(body && typeof body === "object" && !Array.isArray(body), 400, "invalid_json", "JSON 正文需要是对象");
        resolve(body);
      } catch (error) {
        reject(error instanceof ServiceError ? error : new ServiceError(400, "invalid_json", "JSON 无法解析"));
      }
    });
  });
}

function sameSite(request, origin) {
  if (!mutations.has(request.method)) return;
  const signal = request.headers["sec-fetch-site"];
  check(!signal || signal === "same-origin" || signal === "none", 403, "cross_origin", "操作来源不受信任");
  if (!request.headers.origin) return;
  const expected = origin ?? `http://${request.headers.host}`;
  check(request.headers.origin === expected, 403, "cross_origin", "操作来源不受信任");
}

function responseHeaders(response, trace) {
  response.setHeader("X-Request-Id", trace);
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Permissions-Policy", "camera=(), geolocation=()");
  response.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; media-src 'self' blob:");
}

export function productHttp({ identity, apiRoutes, origin, assets = defaultAssets, logger = console }) {
  return createServer({ requestTimeout: 35_000, headersTimeout: 10_000 }, async (request, response) => {
    const trace = randomUUID();
    responseHeaders(response, trace);
    try {
      const url = new URL(request.url, "http://local.invalid");
      if (url.pathname.startsWith("/v1/") || url.pathname === "/healthz") {
        sameSite(request, origin);
        const route = apiRoutes.find(({ method, path }) => request.method === method && path.test(url.pathname));
        check(route, 404, "route_not_found", "接口不存在");
        const token = getToken(request.headers.cookie);
        const user = identity.session(token);
        if (!route.public) check(user, 401, "login_required", "请先进入个人空间");
        const match = route.path.exec(url.pathname);
        const result = await route.run({
          request, response, url, token, user, actor: user?.id,
          params: match.groups ?? {},
          data: () => readBody(request),
          key: () => requestKey(request),
        });
        if (!response.writableEnded) respond(response, route.status ?? 200, result);
        return;
      }
      check(["GET", "HEAD"].includes(request.method), 405, "method_not_allowed", "页面只支持读取");
      const mode = url.searchParams.get("mode");
      const assetPath = url.pathname === "/" && ["story", "market"].includes(mode) ? "/market" : url.pathname;
      const asset = Object.hasOwn(assets, assetPath) ? assets[assetPath] : null;
      check(asset, 404, "page_not_found", "页面不存在");
      const content = await readFile(new URL(asset, new URL("../", import.meta.url)));
      const format = mime.get(asset.split(".").pop()) ?? "application/octet-stream";
      response.writeHead(200, {
        "Content-Type": format.startsWith("text/") ? format + "; charset=utf-8" : format,
        "Content-Length": content.length,
        "Cache-Control": "no-cache",
      });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      if (response.headersSent) {
        if (!response.writableEnded) response.destroy();
        return;
      }
      const status = (error.status >= 400 && error.status < 600) ? error.status : 500;
      if (status === 500) logger.error({ event: "request_failed", trace, type: error.name, code: error.code });
      respond(response, status, {
        requestId: trace, code: error.code ?? "unexpected_error",
        message: status >= 500 && !error.status ? "服务暂时不可用，请保留办理编号" : error.message,
        retryable: error.retryable ?? status >= 500,
        ...(status < 500 && error.details ? { details: error.details } : {}),
      });
    }
  });
}
