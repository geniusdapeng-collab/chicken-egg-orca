import { createHash, randomUUID } from "node:crypto";
import { check, businessDate, requiredText, ServiceError, localDay } from "./error.mjs";
import { readBody, respond } from "./http.mjs";
import { matchStatementLedger, statementEnvelopeLimit, statementPreview, statementText } from "./statements.mjs";
import { registerPilotMetricsRoutes } from "./pilot-metrics.mjs";
import { registerGameRoutes, validateGameBridge } from "./game-routes.mjs";
import { validateSave } from "../game-save.mjs";

const id = "[A-Za-z0-9_-]{1,120}";
const resource = (name) => `(?<${name}>${id})`;
const dateOptions = ({ searchParams: params }) => {
  const scopes = params.getAll("accountId");
  return {
    ...(scopes.length ? { accountIds: scopes } : {}),
    ...(params.has("from") ? { from: params.get("from") } : {}),
    ...(params.has("to") ? { to: params.get("to") } : {}),
    ...(params.has("cursor") ? { cursor: params.get("cursor") } : {}),
  };
};

function normalizedDraft(fields) {
  if (["interest", "dividend"].includes(fields.kind)) {
    return { ...fields, kind: "yield", yieldComponent: fields.kind };
  }
  return fields;
}

function requireWorkspace(finance, actor) {
  try {
    return finance.dashboard(actor, {});
  } catch (error) {
    if (![401, 403, 404].includes(error.status)) throw error;
    return { accounts: [], plans: [], goals: [], balances: null, needsHousehold: true };
  }
}

function tryBridgeId(input) {
  check(typeof input === "string" && /^[\w:.-]{8,180}$/.test(input), 422, "missing_transfer_origin", "需要来自演练结算的事项标记");
  return input;
}

export function buildRoutes({ identity, store, finance, assistant, dialogue, mandates, decisions, harness, pilot, privacy, preferences, publicEvidence, artifacts, accounting, externalNotifications, sure, clock = () => new Date(), commerce = [], logger = console }) {
  const routes = [];
  const route = (method, path, run, { status, public: open } = {}) =>
    routes.push({ method, path: new RegExp(`^${path}$`), run, status, public: open });
  const guardSure = () => {
    check(sure, 503, "sure_not_available", "本机模式尚未配置 Sure");
    return sure;
  };
  const limits = new Map();
  function authLimit(request) {
    const ip = request.socket.remoteAddress ?? "local";
    const point = clock().valueOf();
    const now = Math.floor(point / 600_000);
    for (const [key, entry] of limits) if (entry.window < now) limits.delete(key);
    const count = limits.get(ip)?.count ?? 0;
    check(count < 25, 429, "auth_throttle", "请求过多，请稍后再试");
    if (limits.size < 2_000 || limits.has(ip)) limits.set(ip, { window: now, count: count + 1 });
    else throw new ServiceError(429, "auth_throttle", "请求过多，请稍后再试");
  }

  function observePilot(operation) {
    if (!pilot) return;
    try { operation(pilot); }
    catch (error) { logger.error({ event: "pilot_observation", code: error.code ?? error.name }); }
  }

  route("GET", "/healthz", () => ({ status: "ok" }), { public: true });
  route("GET", "/v1/auth/session", ({ user }) => ({ user }));
  route("POST", "/v1/auth/register", async ({ request, data, response }) => {
    authLimit(request);
    const value = await identity.register(await data());
    response.setHeader("Set-Cookie", value.cookie);
    return { user: value.user };
  }, { status: 201, public: true });
  route("POST", "/v1/auth/login", async ({ request, response, data }) => {
    authLimit(request);
    const value = await identity.login(await data());
    response.setHeader("Set-Cookie", value.cookie);
    return { user: value.user };
  }, { public: true });
  route("POST", "/v1/auth/logout", ({ token, response }) => {
    response.setHeader("Set-Cookie", identity.logout(token));
    return { signedOut: true };
  }, { public: true });

  route("GET", "/v1/home", ({ actor }) => ({ world: "real", ...requireWorkspace(finance, actor) }));
  route("POST", "/v1/households", async ({ user, data }) => {
    const body = await data();
    return finance.bootstrap({ userId: user.id, name: user.name,
      householdName: requiredText(body.householdName, "家庭账本名", 60) });
  }, { status: 201 });
  route("GET", "/v1/balances", ({ actor, url }) => finance.getBalances(actor, { ...dateOptions(url), on: url.searchParams.get("on") || undefined }));
  route("POST", "/v1/accounts", async ({ actor, data, key }) => {
    const body = await data();
    check(!body.source || ["self-reported", "statement"].includes(body.source), 422, "source_not_permitted", "请从专用连接验证外部账户");
    check(!body.externalAccountId, 422, "external_account_forbidden", "请从专用连接验证外部账户编号");
    return finance.createAccount(actor, { ...body, key: key() });
  }, { status: 201 });
  route("GET", `/v1/accounts/${resource("id")}/balance-calibrations`, ({ actor, params }) =>
    finance.listCalibrations(actor, { accountId: params.id }));
  route("POST", `/v1/accounts/${resource("id")}/balance-calibrations`, async ({ actor, params, data, key }) => {
    const body = await data();
    const fields = ["balanceMinor", "asOf", "effectiveAt", "coveredReceiptIds", "version"];
    check(Object.keys(body).every((name) => fields.includes(name)), 422, "invalid_calibration_source", "从实际来源核对后填写本人余额");
    return finance.calibrateBalance(actor, { ...body, accountId: params.id, source: "self-reported", key: key() });
  }, { status: 201 });
  route("GET", "/v1/members", ({ actor }) => finance.listMembers(actor));
  route("DELETE", `/v1/members/${resource("id")}`, ({ actor, params }) => finance.removeMember(actor, { userId: params.id }));
  route("POST", "/v1/invitations", async ({ actor, data, key }) => {
    const fields = await data();
    const email = requiredText(fields.email, "受邀人邮箱", 254).toLowerCase();
    check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 422, "invalid_email", "请输入受邀人邮箱");
    return store.once(actor, "invitation:" + key(), { email, expiresAt: fields.expiresAt }, () => {
      const invitation = finance.createInvitation(actor, { expiresAt: fields.expiresAt });
      store.put("invitation-targets", "targets", createHash("sha256").update(invitation.token).digest("hex"),
        { id: invitation.id, email, expiresAt: invitation.expiresAt });
      return invitation;
    });
  }, { status: 201 });
  function inviteClaim(user, input) {
    const token = requiredText(input.token ?? input.code, "邀请口令", 120);
    const record = store.get("invitation-targets", "targets", createHash("sha256").update(token).digest("hex"));
    check(record?.email === user.email && new Date(record.expiresAt) > clock(), 404,
      "invitation_not_found", "当前登录邮箱没有这项有效邀请");
    return token;
  }
  route("POST", "/v1/invitations/inspect", async ({ user, data }) => {
    const token = inviteClaim(user, await data());
    return finance.getInvitation(user.id, { token });
  });
  route("POST", "/v1/invitations/accept", async ({ user, data }) => {
    const token = inviteClaim(user, await data());
    return finance.acceptInvitation(user.id, { token, name: user.name });
  }, { status: 201 });
  route("GET", "/v1/account-grants", ({ actor }) => finance.listGrants(actor, {}));
  route("PUT", "/v1/account-grants", async ({ actor, data, key }) => finance.grantAccount(actor, { ...await data(), key: key() }));
  route("DELETE", "/v1/account-grants", async ({ actor, data, key }) => finance.revokeAccount(actor, { ...await data(), key: key() }));

  route("GET", "/v1/drafts", ({ actor, url }) => finance.listDrafts(actor, dateOptions(url)));
  route("GET", `/v1/drafts/${resource("id")}`, ({ actor, params }) => finance.getDraft(actor, { draftId: params.id }));
  route("POST", "/v1/drafts", async ({ actor, data, key }) => {
    const fields = normalizedDraft(await data());
    return finance.createDraft(actor, { ...fields, key: key() });
  }, { status: 201 });
  route("PATCH", `/v1/drafts/${resource("id")}`, async ({ actor, data, key, params }) => {
    const fields = await data();
    return finance.updateDraft(actor, { ...fields, changes: normalizedDraft(fields.changes ?? {}), draftId: params.id, key: key() });
  });
  route("GET", `/v1/drafts/${resource("id")}/accounting-task`, ({ actor, params }) =>
    ({ task: accounting.forDraft(actor, params.id) }));
  route("POST", `/v1/drafts/${resource("id")}/confirm`, async ({ actor, data, key, params, response }) => {
    const input = { ...await data(), draftId: params.id, key: key() };
    check(Number.isSafeInteger(input.version) && input.version >= 1 && /^[a-f0-9]{64}$/.test(input.confirmDigest ?? ""),
      422, "confirmation_required", "须核对并提交该草稿的版本与确认摘要");
    const previous = accounting.forDraft(actor, input.draftId);
    const replay = accounting.hasRequest(actor, input.key);
    if (accounting.enabled && (previous || replay || finance.confirmationSource(actor, input) === "sure")) {
      const result = accounting.submit(actor, input);
      return respond(response, result.state === "posted" ? 200 : 202, result,
        { "Location": result.status_url });
    }
    if (previous || replay) {
      const result = replay ? accounting.readRequest(actor, input) : accounting.readDraftConfirmation(actor, input);
      return respond(response, result.state === "posted" ? 200 : 202, result, { "Location": result.status_url });
    }
    const prepared = finance.prepareConfirmation(actor, input);
    if (prepared.account.source === "sure") {
      const currentGrant = () => finance.listGrants(actor).grants.find((row) => row.accountId === prepared.account.id && row.userId === actor);
      const originalGrant = currentGrant();
      const beforeDispatch = () => {
        finance.confirmationSource(actor, input);
        const grant = currentGrant();
        check(grant?.id === originalGrant?.id && grant?.version === originalGrant?.version,
          403, "accounting_authorization_changed", "原确认的账户授权已变化");
      };
      const receipt = await guardSure().writeConfirmed(actor, { ...prepared.fields, id: prepared.draftId,
        sourceKey: prepared.sourceKey,
      }, { beforeRead: beforeDispatch, beforeWrite: beforeDispatch, expectedRemoteAccountId: prepared.account.externalAccountId });
      return { ...finance.confirmDraft(actor, { ...input, remoteReceipt: receipt }), upstreamReceipt: receipt.id };
    }
    return finance.confirmDraft(actor, input);
  });
  route("GET", "/v1/transactions", ({ actor, url }) => finance.listTransactions(actor, dateOptions(url)));
  route("GET", `/v1/transactions/${resource("id")}`, ({ actor, params }) => finance.getTransaction(actor, { transactionId: params.id }));
  route("GET", "/v1/insights", ({ actor, url }) => finance.getSpendingInsights(actor, {
    period: url.searchParams.get("period") ?? undefined,
    accountIds: dateOptions(url).accountIds,
  }));
  route("GET", "/v1/insights/transactions", ({ actor, url }) => {
    const params = url.searchParams;
    return finance.listSpendingInsightTransactions(actor, {
      ...dateOptions(url), period: params.get("period") ?? undefined, currency: params.get("currency"),
      flow: params.get("flow") ?? undefined, categoryId: params.has("categoryId") ? params.get("categoryId") || null : undefined,
    });
  });
  const guardArtifacts = () => {
    check(artifacts, 503, "private_artifacts_unavailable", "当前服务未开启原件留存");
    return artifacts;
  };
  route("GET", "/v1/artifacts", ({ actor }) => ({ enabled: Boolean(artifacts), items: artifacts?.list(actor) ?? [] }));
  route("POST", "/v1/artifacts", async ({ actor, request, key }) =>
    guardArtifacts().create(actor, await readBody(request, statementEnvelopeLimit), key()), { status: 201 });
  route("GET", `/v1/artifacts/${resource("id")}`, ({ actor, params }) => guardArtifacts().metadata(actor, params.id));
  route("DELETE", `/v1/artifacts/${resource("id")}`, ({ actor, params }) => guardArtifacts().erase(actor, params.id));
  route("POST", `/v1/artifacts/${resource("id")}/download-token`, ({ actor, params }) => guardArtifacts().issueDownload(actor, params.id));
  route("GET", `/v1/artifacts/${resource("id")}/download`, ({ actor, params, request, response }) => {
    const { artifact, filename, bytes } = guardArtifacts().download(actor, params.id, request.headers["x-artifact-token"]);
    response.writeHead(200, { "Content-Type": artifact.mime, "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store", "Content-Length": bytes.length });
    response.end(bytes);
  });

  function statementFor(actor, id) {
    const item = store.get("statements", actor, id);
    check(item, 404, "statement_not_found", "找不到当前人的入账预览");
    const { draftByRow = {}, draftBatches = {}, ...stored } = item;
    const sourceKeys = stored.rows.flatMap(({ sourceKey, originalSourceKey }) => [sourceKey, originalSourceKey]).filter(Boolean);
    const preview = matchStatementLedger(stored, finance.getStatementSources(actor, { accountId: item.accountId, sourceKeys }));
    const currentDrafts = finance.listDrafts(actor, { accountId: item.accountId }).drafts;
    const byDraftId = new Map(currentDrafts.map((draft) => [draft.id, draft]));
    const drafts = new Map();
    for (const [rowId, draftId] of Object.entries(draftByRow)) {
      if (byDraftId.has(draftId)) drafts.set(rowId, byDraftId.get(draftId));
    }
    // Drafts created before a statement kept row mappings can still be found by the same original and row reference.
    const artifactId = item.artifactId ?? item.id;
    for (const draft of currentDrafts) {
      if (draft.fields.artifactId !== artifactId) continue;
      const line = /^账单第 ([1-9]\d*) 行$/u.exec(draft.fields.reference)?.[1];
      if (line && !drafts.has("line-" + line)) drafts.set("line-" + line, draft);
    }
    const rows = preview.rows.map((row) => drafts.has(row.id) ? { ...row, draftId: drafts.get(row.id).id } : row);
    return { item, draftByRow, draftBatches, drafts, preview: { ...preview, rows } };
  }

  route("POST", "/v1/intakes", async ({ actor, request, key }) => {
    const body = await readBody(request, statementEnvelopeLimit);
    const { text, type, format, accountId, artifactId } = body;
    if (type !== "statement") return assistant.interpret(text);
    const runKey = key();
    let sourceText;
    if (artifactId) {
      const { artifact, bytes } = guardArtifacts().readForIntake(actor, artifactId);
      check(text === undefined && body.content === undefined && artifact.kind === "statement" && (!artifact.accountId || artifact.accountId === accountId),
        422, "artifact_scope", "请选择同一账户的一份账单原件");
      sourceText = bytes.toString("utf8");
    } else sourceText = statementText(body);
    const preview = statementPreview(sourceText, format);
    finance.getStatementSources(actor, { accountId, sourceKeys: [] });
    const id = store.once(actor, "statement:" + runKey, { format: preview.format, accountId, artifactId, fingerprint: preview.fingerprint }, () => {
      const row = { id: randomUUID(), createdAt: clock().toISOString(), accountId, ...(artifactId ? { artifactId } : {}), ...preview };
      store.put("statements", actor, row.id, row);
      return row.id;
    });
    check(store.get("statements", actor, id), 404, "statement_removed", "原账单预览已清除");
    return statementFor(actor, id).preview;
  }, { status: 201 });
  route("GET", `/v1/intakes/${resource("id")}`, ({ actor, params }) => statementFor(actor, params.id).preview);
  route("POST", `/v1/intakes/${resource("id")}/drafts`, async ({ actor, data, params, key }) => {
    const input = await data();
    const request = createHash("sha256").update(key()).digest("hex");
    check(Array.isArray(input.ids) && input.ids.length > 0 && input.ids.length <= 100,
      422, "choose_statement_rows", "每次请选择 1–100 行可核对记录");
    const rowIds = [...new Set(input.ids)];
    return store.transaction(() => {
      const { item, preview, draftByRow, draftBatches, drafts } = statementFor(actor, params.id);
      const { accountId } = item;
      check(!input.accountId || input.accountId === accountId, 422, "statement_account_changed", "修改账户后请重新预览账单");
      const selection = createHash("sha256").update(JSON.stringify(rowIds.toSorted())).digest("hex");
      const prior = draftBatches[request];
      check(!prior || prior === selection, 409, "different_request", "同一批次编号对应的账单行已变化");
      const byRow = new Map(preview.rows.map((row) => [row.id, row]));
      const requested = rowIds.map((id) => byRow.get(id));
      check(requested.every(Boolean) && (prior || requested.some(({ id, state }) => state === "ready" || drafts.has(id))),
        422, "row_not_ready", "有记录待更正、疑似重复或已排除");
      const results = requested.map((row) => {
        const info = { id: row.id, line: row.line };
        const existing = drafts.get(row.id);
        if (existing) {
          draftByRow[row.id] = existing.id;
          return { ...info, draft: existing };
        }
        if (row.state === "matched") return { ...info, state: "matched", receiptId: row.receiptId };
        if (row.state !== "ready") return { ...info, error: "row_not_ready", message: row.reason ?? "请刷新原账单核对此行" };
        try {
          const fields = normalizedDraft({ accountId, kind: row.kind, amountMinor: row.amountMinor, date: row.date,
            description: row.description, sourceKey: row.sourceKey, occurredAt: row.occurredAt, originalReceiptId: row.originalReceiptId, categoryId: row.categoryId,
            reference: `账单第 ${row.line} 行`, artifactId: item.artifactId ?? item.id });
          const draft = finance.createDraft(actor, { ...fields, key: `statement-row:${item.id}:${row.id}` });
          draftByRow[row.id] = draft.id;
          return { ...info, draft };
        } catch (error) {
          return { ...info, error: error.code ?? "draft_failed", message: error.status ? error.message : "请保留原编号后重试" };
        }
      });
      draftBatches[request] = selection;
      store.put("statements", actor, item.id, { ...item, draftByRow, draftBatches });
      return { drafts: results };
    });
  }, { status: 201 });
  route("POST", "/v1/intakes/media", async ({ actor, request, key }) => {
    const body = await readBody(request, 14_100_000);
    if (!body.artifactId) return assistant.recognize(actor, body, key());
    check(body.content === undefined && body.shareWithProvider === true, 403, "recognition_consent_required", "识别原件需要本次单独同意");
    const { artifact, bytes } = guardArtifacts().readForIntake(actor, body.artifactId);
    check(["image", "audio"].includes(artifact.kind), 422, "artifact_kind", "请选择截图或录音原件");
    return assistant.recognize(actor, { kind: artifact.kind, mime: artifact.mime, content: bytes.toString("base64"),
      shareWithProvider: true }, key());
  }, { status: 201 });

  route("GET", "/v1/plans", ({ actor, url }) => finance.listPlans(actor, dateOptions(url)));
  route("GET", `/v1/plans/${resource("id")}`, ({ actor, params }) => finance.getPlan(actor, { planId: params.id }));
  route("POST", "/v1/plans", async ({ actor, data, key }) => finance.createPlan(actor, { ...await data(), key: key() }), { status: 201 });
  route("PATCH", `/v1/plans/${resource("id")}`, async ({ actor, data, key, params }) =>
    finance.updatePlan(actor, { ...await data(), planId: params.id, key: key() }));
  route("POST", `/v1/plans/${resource("id")}/reviews`, async ({ actor, data, key, params }) => {
    const result = finance.reviewPlan(actor, { ...await data(), planId: params.id, key: key() });
    observePilot((p) => {
      p.recordTrusted(actor, { name: "decision_reviewed", eventId: "review:" + result.review.id, objectId: params.id });
      p.observeDecision(actor, params.id);
    });
    return result;
  }, { status: 201 });
  route("POST", "/v1/scenarios", async ({ actor, data }) => {
    const result = finance.forecast(actor, await data());
    observePilot((p) => p.observeCalendar(actor, result));
    return result;
  });
  route("GET", "/v1/public-product-evidence/options", () => ({ products: publicEvidence.list() }));
  route("POST", "/v1/public-product-evidence/lookup", async ({ data }) => publicEvidence.lookup(await data()));
  route("POST", "/v1/decision-cards", async ({ actor, data, key }) => decisions.consider(actor, await data(), key()), { status: 201 });
  route("GET", `/v1/decision-cards/${resource("id")}`, ({ actor, params }) => decisions.get(actor, params.id));
  route("POST", `/v1/decision-cards/${resource("id")}/choice`, async ({ actor, data, params, key }) =>
    decisions.choose(actor, params.id, await data(), key()));
  route("PUT", "/v1/progress/title", async ({ actor, data }) => finance.setTitle(actor, await data()));
  route("POST", "/v1/teams", async ({ actor, data, key }) => finance.createTeam(actor, { ...await data(), key: key() }), { status: 201 });
  route("POST", `/v1/teams/${resource("id")}/invites`, ({ actor, params }) => finance.createTeamInvite(actor, { teamId: params.id }), { status: 201 });
  route("PUT", `/v1/teams/${resource("id")}/participation`, async ({ actor, data, params }) =>
    finance.joinTeam(actor, { ...await data(), teamId: params.id }));
  route("DELETE", `/v1/teams/${resource("id")}/participation`, ({ actor, params }) => finance.leaveTeam(actor, { teamId: params.id }));
  route("GET", `/v1/teams/${resource("id")}/weekly`, ({ actor, params, url }) =>
    finance.getTeamWeekly(actor, { teamId: params.id, weekOf: url.searchParams.get("weekOf") || undefined }));

  route("POST", "/v1/bridge-previews", async ({ actor, data, key }) => {
    const input = await data();
    const sourceKey = tryBridgeId(input.sourceKey);
    validateGameBridge({ store, finance, actor, sourceKey });
    const preview = finance.createBridgePreview(actor, {
      transferIntentId: sourceKey, item: requiredText(input.title, "计划事项"),
      amountMinor: input.amountMinor, dueOn: businessDate(input.dueDate ?? localDay(clock())),
      accountId: input.accountId, source: "simulation", key: key(),
    });
    store.put("bridge-origins", actor, preview.id, { id: preview.id, sourceKey });
    return preview;
  }, { status: 201 });
  route("POST", `/v1/bridge-previews/${resource("id")}/confirm`, async ({ actor, data, params, key }) => {
    const fields = await data();
    const origin = store.get("bridge-origins", actor, params.id);
    check(origin, 404, "bridge_origin_missing", "无法核对原演练预览，请重新带回");
    validateGameBridge({ store, finance, actor, sourceKey: origin.sourceKey });
    check(Number.isSafeInteger(fields.version) && Number.isSafeInteger(fields.realSnapshotVersion) &&
      /^[a-f0-9]{64}$/.test(fields.confirmDigest ?? ""), 422, "preview_confirmation_required", "请先阅读最新的预览页");
    const result = finance.confirmBridgePreview(actor, { ...fields, previewId: params.id, key: key() });
    observePilot((p) => p.recordTrusted(actor, { name: "bridge_confirmed", eventId: "bridge:" + result.planId, objectId: result.planId }));
    return result;
  }, { status: 201 });

  route("GET", "/v1/goals", ({ actor }) => finance.listGoals(actor, {}));
  route("POST", "/v1/goals", async ({ actor, data, key }) => finance.createGoal(actor, { ...await data(), key: key() }), { status: 201 });
  route("GET", `/v1/goals/${resource("id")}`, ({ actor, params }) => finance.getGoal(actor, { goalId: params.id }));
  route("POST", `/v1/goals/${resource("id")}/allocations`, async ({ actor, data, params, key }) =>
    finance.allocateGoal(actor, { ...await data(), goalId: params.id, key: key() }), { status: 201 });
  route("POST", `/v1/goals/${resource("id")}/allocation-movements`, async ({ actor, data, params, key }) =>
    finance.moveAllocation(actor, { ...await data(), goalId: params.id, key: key() }), { status: 201 });
  route("GET", "/v1/goal-shares", ({ actor }) => finance.listGoalShares(actor));
  route("POST", `/v1/goals/${resource("id")}/shares`, async ({ actor, data, params, key }) =>
    finance.offerGoalShare(actor, { ...await data(), goalId: params.id, key: key() }), { status: 201 });
  route("POST", `/v1/goal-shares/${resource("id")}/accept`, async ({ actor, data, params, key }) =>
    finance.acceptGoalShare(actor, { ...await data(), shareId: params.id, key: key() }));
  route("POST", `/v1/goal-shares/${resource("id")}/revoke`, async ({ actor, data, params, key }) =>
    finance.revokeGoalShare(actor, { ...await data(), shareId: params.id, key: key() }));
  route("GET", `/v1/goals/${resource("id")}/eggs`, ({ actor, url, params }) => finance.listEggs(actor, { ...dateOptions(url), goalId: params.id }));
  route("POST", `/v1/eggs/${resource("id")}/collect`, async ({ actor, data, params, key }) =>
    finance.collectEgg(actor, { ...await data(), eggId: params.id, key: key() }));
  route("GET", "/v1/eggs", ({ actor, url }) => finance.listEggs(actor, dateOptions(url)));
  route("POST", `/v1/eggs/${resource("id")}/hatches`, async ({ actor, data, params, key }) =>
    finance.hatchEgg(actor, { ...await data(), eggId: params.id, key: key() }), { status: 201 });
  route("GET", "/v1/portfolio/returns", ({ actor, url }) => finance.getReturns(actor, {
    ...dateOptions(url), accountId: url.searchParams.get("accountId"),
  }));
  route("POST", "/v1/portfolio/valuations", async ({ actor, data, key }) =>
    finance.recordValuation(actor, { ...await data(), key: key() }), { status: 201 });
  route("GET", "/v1/portfolio/performance", ({ actor, url }) => finance.getPortfolioPerformance(actor, {
    ...dateOptions(url), currency: url.searchParams.get("currency") || undefined, basis: url.searchParams.get("basis") || undefined,
  }));
  route("POST", "/v1/portfolio/flows", async ({ actor, data, key }) => finance.recordPortfolioFlow(actor,{...await data(), key:key()}), {status:201});
  route("POST", "/v1/portfolio/fx", async ({ actor, data, key }) => finance.recordFxRate(actor,{...await data(), key:key()}), {status:201});
  route("GET", "/v1/semesters/report", ({ actor, url }) => finance.getSemesterReport(actor, dateOptions(url)));
  route("POST", "/v1/education/packages", async ({ actor, data, key }) => finance.createEducationPackage(actor,{...await data(), key:key()}), {status:201});
  route("POST", `/v1/education/packages/${resource("id")}/attendance`, async ({ actor, data, key, params }) =>
    finance.recordPackageAttendance(actor,{...await data(), packageId:params.id, key:key()}), {status:201});
  route("GET", "/v1/progress", ({ actor }) => finance.listRewards(actor));

  route("POST", "/v1/tasks/dispatch", async ({ actor, data, key }) => harness.submit(actor, await data(), key()), { status: 201 });
  route("GET", `/v1/tasks/${resource("id")}`, ({ actor, params }) =>
    accounting.has(actor, params.id) ? accounting.read(actor, params.id) :
      (dialogue.findTask(actor, params.id) ?? harness.task(actor, params.id)));
  route("GET", `/v1/tasks/${resource("id")}/events`, ({ actor, params, url }) => {
    const cursor = { after: url.searchParams.get("after") };
    return accounting.has(actor, params.id) ? accounting.events(actor, params.id, cursor) :
      (dialogue.taskEvents(actor, params.id, cursor.after) ?? harness.events(actor, params.id, cursor));
  });
  route("GET", "/v1/assistant/preferences", ({ actor }) => ({ ...assistant.info(), ...assistant.preferences(actor),
    textModel: dialogue.textModelEnabled }));
  route("PUT", "/v1/assistant/preferences", async ({ actor, data }) => assistant.update(actor, await data()));
  route("GET", "/v1/memories", ({ actor }) => ({ items: assistant.memory(actor) }));
  route("POST", "/v1/memories", async ({ actor, data, key }) => assistant.remember(actor, await data(), key()), { status: 201 });
  route("GET", `/v1/memories/${resource("id")}`, ({ actor, params }) => assistant.readMemory(actor, params.id));
  route("PATCH", `/v1/memories/${resource("id")}`, async ({ actor, params, data, key }) =>
    assistant.updateMemory(actor, params.id, await data(), key()));
  route("DELETE", `/v1/memories/${resource("id")}`, ({ actor, params }) => assistant.forget(actor, params.id));
  const currentConversation = (actor, row) => ({ ...row, turns: row.turns.map((turn) => ({
    ...turn, result: turn.result.intent !== "read" ? turn.result : { intent: "read", facts: finance.getBalances(actor, {}) },
  })) });
  route("GET", "/v1/conversations/active", ({ actor }) => dialogue.active(actor));
  route("POST", "/v1/conversations", async ({ actor, key, request, data }) => {
    const body = request.headers["content-type"] ? await data() : {};
    if (body.mode === "dialogue") return dialogue.create(actor, body, key());
    return store.once(actor, "new-conversation:" + key(), {}, () => {
      const conversation = { id: randomUUID(), version: 0, turns: [] };
      return store.put("conversations", actor, conversation.id, conversation);
    });
  }, { status: 201 });
  route("GET", `/v1/conversations/${resource("id")}/turns`, ({ actor, params, url }) => {
    if (dialogue.handles(actor, params.id)) return dialogue.read(actor, params.id, url.searchParams.get("after"));
    const row = store.get("conversations", actor, params.id);
    check(row, 404, "conversation_missing", "无法读取当前人的对话");
    return currentConversation(actor, row);
  });
  route("POST", `/v1/conversations/${resource("id")}/turns`, async ({ actor, params, data, key, response }) => {
    const body = await data();
    if (dialogue.handles(actor, params.id)) {
      key();
      return respond(response, 200, await dialogue.submit(actor, params.id, body));
    }
    const { text, world, expectedVersion } = body;
    check(world === "real", 409, "world_mismatch", "请先切到真实工作台");
    store.once(actor, "conversation:" + params.id + ":" + key(), { text, expectedVersion }, () => {
      const row = store.get("conversations", actor, params.id);
      check(row, 404, "conversation_missing", "无法读取当前人的对话");
      check(row.version === expectedVersion, 409, "stale_conversation", "对话已更新，请查看最近一轮");
      const interpreted = assistant.interpret(text);
      const turn = { id: randomUUID(), raw: requiredText(text, "对话", 2_000), result: interpreted };
      row.version += 1;
      row.turns = [...row.turns.slice(-49), turn];
      store.put("conversations", actor, row.id, row);
      return { conversationId: row.id, turnId: turn.id };
    });
    const row = store.get("conversations", actor, params.id);
    check(row, 404, "conversation_missing", "无法读取已清除会话");
    return currentConversation(actor, row);
  }, { status: 201 });

  route("GET", "/v1/reminder-preferences", ({ actor }) => preferences.get(actor));
  route("PUT", "/v1/reminder-preferences", async ({ actor, data }) => preferences.update(actor, await data()));
  route("POST", "/v1/mandates", async ({ actor, data, key }) => mandates.create(actor, await data(), key()), { status: 201 });
  route("GET", "/v1/mandates", ({ actor }) => ({ mandates: mandates.list(actor) }));
  route("GET", `/v1/mandates/${resource("id")}`, ({ actor, params }) => mandates.get(actor, params.id));
  route("PATCH", `/v1/mandates/${resource("id")}`, async ({ actor, data, params }) => mandates.update(actor, params.id, await data()));
  route("DELETE", `/v1/mandates/${resource("id")}`, async ({ actor, data, params }) => mandates.revoke(actor, params.id, await data()));
  route("GET", "/v1/inbox", ({ actor }) => ({ items: mandates.inbox(actor) }));
  const notificationId = "(?<id>[A-Za-z0-9:_-]{1,260})";
  route("GET", `/v1/notifications/${notificationId}`, ({ actor, params }) => ({
    ...mandates.details(actor, params.id), external: externalNotifications.status(actor, params.id),
  }));
  route("GET", `/v1/notifications/${notificationId}/external`, ({ actor, params }) => ({
    delivery: externalNotifications.status(actor, params.id),
  }));
  route("POST", `/v1/notifications/${notificationId}/actions`, async ({ actor, params, data }) => {
    const { action } = await data();
    return mandates.acknowledge(actor, params.id, action);
  });
  function readReport(actor, id) {
    const row = store.get("reports", actor, id);
    check(row, 404, "report_not_found", "未找到本人的报告");
    const result = mandates.report(actor, row.scope);
    check(result.visibleAccounts.length === row.scope.accountIds.length, 404, "report_scope_changed", "原报告范围已变化，请按当前授权重做");
    return { ...result, id, generatedAt: row.generatedAt, asOf: clock().toISOString() };
  }
  route("POST", "/v1/reports", async ({ actor, data, key }) => {
    const { accountIds, from, to } = await data();
    const scope = { accountIds, from, to };
    const result = mandates.report(actor, scope);
    check(result.visibleAccounts.length === accountIds.length, 404, "report_scope_changed", "请选择有报告明细授权的账户");
    const id = store.once(actor, "report:" + key(), scope, () => {
      const row = { id: randomUUID(), scope, generatedAt: clock().toISOString() };
      return store.put("reports", actor, row.id, row).id;
    });
    return readReport(actor, id);
  });
  route("GET", `/v1/reports/${resource("id")}`, ({ actor, params }) => readReport(actor, params.id));
  route("POST", "/v1/exports", async ({ actor, data, key }) => privacy.createExport(actor, await data(), key()), { status: 201 });
  route("GET", `/v1/exports/${resource("id")}`, ({ actor, params }) => privacy.readExport(actor, params.id));
  route("GET", `/v1/exports/${resource("id")}/download`, ({ actor, params, response }) =>
    respond(response, 200, privacy.downloadExport(actor, params.id), {
      "Content-Disposition": 'attachment; filename="chicken-egg-export.json"',
    }));
  route("POST", "/v1/privacy/erasure-requests", async ({ actor, data, key }) => privacy.requestErasure(actor, await data(), key()), { status: 201 });
  route("GET", `/v1/privacy/erasure-requests/${resource("id")}`, ({ actor, params }) => privacy.readErasure(actor, params.id));

  route("GET", "/v1/connections/sure", ({ actor }) => sure?.status(actor) ?? { available: false, connected: false, writeEnabled: false });
  route("POST", "/v1/connections/sure", async ({ actor, data }) => guardSure().connect(actor, await data()));
  route("DELETE", "/v1/connections/sure", ({ actor }) => guardSure().disconnect(actor));
  route("GET", "/v1/connections/sure/accounts", ({ actor }) => guardSure().accounts(actor));
  route("POST", "/v1/connections/sure/accounts", async ({ actor, data, key }) => {
    const input = await data();
    const fields = { sureAccountId: requiredText(input.sureAccountId, "Sure 账户编号", 110) };
    const choices = await guardSure().accounts(actor);
    const selected = choices.find(({ id: itemId }) => itemId === fields.sureAccountId);
    check(selected, 404, "sure_account_missing", "当前 Sure 凭证看不到该账户");
    const account = finance.createAccount(actor, {
      name: selected.name, openingMinor: selected.cashMinor, asOf: selected.asOf?.slice(0, 10) || localDay(clock()),
      source: "sure", externalAccountId: selected.id, kind: "cash", key: key(),
    });
    await guardSure().bindAccount(actor, { localAccountId: account.id, sureAccountId: selected.id });
    return account;
  }, { status: 201 });

  route("GET", `/v1/simulation-saves/${resource("id")}`, ({ actor, params }) =>
    store.get("simulation-saves", actor, params.id) ?? { version: 0, save: null });
  route("PUT", `/v1/simulation-saves/${resource("id")}`, async ({ actor, params, data }) => {
    const { expectedVersion, save } = await data();
    try { validateSave(save); } catch (error) {
      if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      throw new ServiceError(422, "unsupported_game_save", "只能同步由平行世界产生的有效存档");
    }
    return store.transaction(() => {
      check(!store.get("deleted-simulation-saves", actor, params.id), 410, "save_erased", "这个存档已清除，请用新编号开始");
      const old = store.get("simulation-saves", actor, params.id);
      check(Number.isSafeInteger(expectedVersion) && expectedVersion === (old?.version ?? 0),
        409, "newer_save", "另一台设备有更新的存档");
      check(old || store.list("simulation-saves", actor).length < 8, 422, "save_limit", "云端存档已达上限");
      return store.put("simulation-saves", actor, params.id, { id: params.id, version: expectedVersion + 1, save });
    });
  });
  registerGameRoutes({ route, resource, store, check, finance, clock });
  if (pilot) registerPilotMetricsRoutes({ route, pilot });
  return [...routes, ...commerce];
}
