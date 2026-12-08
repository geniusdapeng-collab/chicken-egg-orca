import { check } from "./error.mjs";
import { readBody } from "./http.mjs";

const endpoint = "https://api.deepseek.com/chat/completions";
const model = "deepseek-flash";
const providerModels = new Set([model, "deepseek-v4.1-flash-1017"]);
const namespace = "shop-mentor";
const scope = "localhost";
const maxAttempts = 12;
const maxOutput = 64;
const maxInput = 4_096;
const maxResponseBytes = 16_384;
const timeoutMs = 8_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const providerId = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|chatcmpl-[A-Za-z0-9_-]{8,100})$/iu;
const questions = {
  cost: "我想先看懂这次究竟怎么扣钱。",
  "next-step": "我要做决定了，眼下先核对哪一项？",
};
const cases = {
  Y03: {
    story: "玩家今晚想为小鸡导出一条视频，可免费试用后按月续费、单次导出或暂缓。先辨认首次扣款与取消设置，再按需要取舍。",
    seller: "今晚只导出这条视频，也可以在试用和单次导出之间挑一种。",
    focus: {
      "first-charge": "先找首次扣款日，再看这笔钱满足什么条件才会扣。把现在付的和以后可能付的分开看。",
      "cancel-path": "先把取消入口找到。打算只用一次的话，看看能否在到期前关闭续费，以及关掉后能用到什么时候。",
      "single-use": "把单次导出和试用结束后的首期费用放在一起。只做这一支视频时，用得上的期限也算在你的选择里。",
    },
    fallback: { cost: "first-charge", "next-step": "cancel-path" },
  },
  Y04: {
    story: "玩家试听后想买同款耳机，可一次付清、按期还款或暂缓。分期有同一方案的今天付款、以后付款和全部付款。",
    seller: "喜欢的是同一副耳机。现在选的是钱怎么付，耳机本身完全一样。",
    focus: {
      "compare-total": "把每期金额和期数一起看，再和一次付清的总价并排。全期合计已经包含首期。",
      "calendar": "打开扣款日历，先看今天付多少，再看后面还有几期。每个扣款日都可能影响那天能用的钱。",
      "leave-room": "对照两种付款后的当天余额。若想留住一笔愿望钱，还得看之后每个还款日能用多少。",
    },
    fallback: { cost: "compare-total", "next-step": "calendar" },
  },
  F05: {
    story: "家庭群里有人招呼拼单，玩家只需要一份。可以只付需要的商品和运费，也能凑到包邮门槛或暂缓。",
    seller: "群里正有人拼包邮。你可以先核对家里要买几份，再决定怎么下单。",
    focus: {
      "including-shipping": "把单买的商品价加上运费，再和凑单后的实际付款比较。结算页里的应付金额最直接。",
      "quantity": "先数家里真正需要几份。凑单多出来的东西确实用得上，再把它放进这次的选择。",
      "threshold": "打开包邮条件看看差多少，再看加进去的商品是什么。把这次新增的商品价也算进总账。",
    },
    fallback: { cost: "including-shipping", "next-step": "quantity" },
  },
};

function requestPrompt(scene, question) {
  const choices = Object.entries(scene.focus).map(([id, line]) => id + " = " + line).join("\n");
  return {
    model, stream: false, thinking: { type: "disabled" }, max_tokens: maxOutput,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: '你为一个完全虚构的中文消费练习挑选一句教练提示。根据场景和问题选择最具体有用的一条。只输出JSON对象，结构为 {"focus":"一条有效提示的英文标识"}。从候选标识中原样选择，不写金额、日期、补充字段或新文案。' },
      { role: "user", content: scene.story + "\n玩家问题：" + questions[question] + "\n允许的提示：\n" + choices },
    ],
  };
}

function normalizedUsage(raw) {
  const { prompt_tokens: input, completion_tokens: output, total_tokens: total, completion_tokens_details: details } = raw ?? {};
  const reasoning = details?.reasoning_tokens ?? 0;
  if (![input, output, total, reasoning].every((value) => Number.isSafeInteger(value) && value >= 0) ||
      input === 0 || input + output !== total || reasoning > output) return null;
  return { input, output, total, reasoning };
}

async function chooseFocus({ request, apiKey, scene, question }) {
  const unknown = (reason, extra) => ({ status: "needs_reconciliation", reason, ...extra });
  const prompt = JSON.stringify(requestPrompt(scene, question));
  if (Buffer.byteLength(prompt) > maxInput - 512) {
    return { status: "blocked", reason: "prompt_limit" };
  }
  let response;
  try {
    response = await request(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: prompt,
    });
  } catch {
    return unknown("transport_unconfirmed");
  }
  const httpStatus = response?.status;
  if (!response?.ok) {
    try { await response?.body?.cancel(); }
    catch { return unknown("response_unreadable", { httpStatus }); }
    return unknown("upstream_http", { httpStatus });
  }
  let body;
  try {
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body ?? []) {
      bytes += chunk.byteLength;
      if (bytes > maxResponseBytes) return unknown("response_too_large", { httpStatus });
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return unknown("response_unreadable", { httpStatus });
  }
  const evidence = {
    httpStatus,
    ...(typeof body?.id === "string" && providerId.test(body.id) && { providerReceipt: body.id }),
    ...(typeof body?.model === "string" && providerModels.has(body.model.toLowerCase()) && { model: body.model }),
  };
  const usage = normalizedUsage(body?.usage);
  if (!usage) return unknown("missing_usage", evidence);
  if (usage.input > maxInput || usage.output > maxOutput) return unknown("usage_limit", { ...evidence, usage });

  const reject = (reason) => ({ status: "rejected", reason, ...evidence, usage });
  if (!evidence.providerReceipt) return reject("missing_receipt");
  if (!evidence.model) return reject("model_mismatch");
  const entry = Array.isArray(body?.choices) && body.choices.length === 1 ? body.choices[0] : null;
  const message = entry?.message;
  if (!usage.output || usage.reasoning !== 0 || entry?.finish_reason !== "stop" || message?.role !== "assistant" ||
      message.reasoning_content || message.tool_calls?.length || message.server_tool_calls?.length ||
      body.server_tool_use && Object.values(body.server_tool_use).some(Boolean)) return reject("invalid_completion");
  const candidate = typeof message.content === "string" && message.content.length <= 120
    ? /^\s*\{\s*"focus"\s*:\s*"([a-z-]{1,32})"\s*\}\s*$/u.exec(message.content) : null;
  const focus = candidate?.[1];
  if (!focus || !Object.hasOwn(scene.focus, focus)) return reject("unsupported_focus");
  return { status: "complete", ...evidence, usage, focus };
}

function rendered(scene, question, receipt) {
  const focus = receipt.focus ?? scene.fallback[question];
  return {
    source: receipt.status === "complete" ? "deepseek" : "preset",
    lines: [{ role: "seller", text: scene.seller }, { role: "accountant", text: scene.focus[focus] }],
    focus, receipt,
  };
}

export function createShopMentor({ store, apiKey, limit, request = fetch, clock = () => new Date() }) {
  const configured = typeof apiKey === "string" && apiKey.trim() === apiKey && !!apiKey &&
    Number.isSafeInteger(limit) && limit >= 1 && limit <= maxAttempts;
  const budget = () => store.get(namespace, scope, "budget") ?? { used: 0 };
  function available(local) {
    if (!local || !configured) return { enabled: false, reason: local ? "disabled" : "local_only" };
    const state = budget();
    if (state.unknown || state.inFlight && state.inFlight.until < clock().valueOf()) {
      return { enabled: false, reason: "budget_review_required" };
    }
    if (state.used >= limit) return { enabled: false, reason: "budget_exhausted" };
    return { enabled: true };
  }

  async function answer(input, local) {
    const { cardId, question, attemptId } = input ?? {};
    check(input && Object.keys(input).length === 3 && typeof cardId === "string" && Object.hasOwn(cases, cardId) &&
      typeof question === "string" && Object.hasOwn(questions, question) &&
      typeof attemptId === "string" && uuid.test(attemptId), 422, "invalid_shop_mentor_question", "请从商品卡选择一个要核对的问题");
    const scene = cases[cardId];
    const response = (values) => rendered(scene, question, { attemptId, ...values });
    if (!local || !configured) return response({ status: "blocked", reason: local ? "disabled" : "local_only" });
    const id = attemptId.toLowerCase();
    const reserved = store.transaction(() => {
      const prior = store.get(namespace, scope, id);
      if (prior) {
        check(prior.cardId === cardId && prior.question === question,
          409, "different_mentor_question", "这次核对的操作编号已经用于另一个问题");
        if (prior.status === "pending" && budget().inFlight?.until < clock().valueOf()) {
          return { status: "needs_reconciliation", reason: "transport_unconfirmed" };
        }
        return prior;
      }
      const capacity = available(local);
      if (!capacity.enabled) return { status: "blocked", reason: capacity.reason };
      const state = budget();
      if (state.inFlight) return { status: "blocked", reason: "another_request_pending" };
      store.put(namespace, scope, "budget", {
        used: state.used + 1, inFlight: { id, until: clock().valueOf() + timeoutMs + 2_000 },
      });
      store.put(namespace, scope, id, { cardId, question, status: "pending", at: clock().toISOString() });
      return null;
    });
    if (reserved) {
      const { cardId: originalCard, question: originalQuestion, ...receipt } = reserved;
      return response(receipt);
    }
    const result = await chooseFocus({ request, apiKey, scene, question });
    const receipt = { ...result, provider: "deepseek", at: clock().toISOString() };
    store.transaction(() => {
      const state = budget();
      store.put(namespace, scope, id, { cardId, question, ...receipt });
      store.put(namespace, scope, "budget", {
        used: state.used, ...(result.status === "needs_reconciliation" && { unknown: true }),
      });
    });
    return response(receipt);
  }
  return { available, answer };
}

function isLoopback(request) {
  const rawHost = request.headers.host ?? "";
  const host = rawHost.replace(/:\d{1,5}$/u, "").replace(/^\[(::1)\]$/u, "$1").toLowerCase();
  const address = request.socket.remoteAddress;
  return ["localhost", "127.0.0.1", "::1"].includes(host) &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
}

export function shopMentorRoutes(mentor) {
  const path = /^\/v1\/game\/shop-mentor$/u;
  return [
    { method: "GET", path, public: true, run: ({ request }) => mentor.available(isLoopback(request)) },
    { method: "POST", path, public: true,
      run: async ({ request }) => mentor.answer(await readBody(request, 512), isLoopback(request)) },
  ];
}
