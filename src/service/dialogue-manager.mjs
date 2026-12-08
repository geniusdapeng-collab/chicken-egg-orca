import { createHash, randomUUID } from "node:crypto";
import { interpretDialogue, interpretDialogueField } from "./dialogue.mjs";
import { check, localDay, requiredText, ServiceError } from "./error.mjs";
import { householdTools, readDraft } from "./dialogue-tools.mjs";

const world = "real";
const namespace = "conversations";
const maxTurns = 50;
const maxToolCalls = 6;
const officeOperations = new Set(["start-account", "temporary-forecast", "task-read", "goal", "allocation", "hatch",
  "calibration", "invite", "statement", "data-controls", "market", "order-lookup"]);
const suggestedReads = Object.freeze({
  balance: "查看可用余额",
  transactions: "查询账本流水",
  forecast: "打开现金试算",
  report: "查看收支报告",
  "investment-return": "核对投资收益",
});
const fieldLabels = {
  accountId: "先核实这笔钱实际从哪个账户扣，或进了哪个账户。",
  targetAccountId: "这笔钱实际转到哪个账户？",
  amount: "这个实际金额是多少？",
  date: "这笔实际发生在什么时候？",
  categoryId: "请回复分类名称，例如「喂养耗材」。也可以回复「未分类」。",
  purchaseAmount: "这件要买的东西预计多少钱？",
  purchaseDate: "你打算哪天买？",
  delayedDate: "想把这笔计划改到哪天？",
  planId: "你指的是哪一笔待办？",
  reference: "可以用什么已核对的材料说明实际到账？",
  sourceKey: "可以核对到哪个来源编号？",
  from: "要从哪天开始看？",
  to: "算到哪个日期为止？",
};

function namedFields(field, workspace) {
  if (["accountId", "targetAccountId"].includes(field)) return workspace.accounts.filter(({ analysisOnly }) => !analysisOnly)
    .map(({ id, name }) => ({ value: id, label: name }));
  if (field === "planId") return workspace.plans.map(({ id, description, date }) => ({ value: id, label: description + " · " + date }));
  return [];
}

function taskKey(conversation, client) {
  return createHash("sha256").update(conversation + ":" + client).digest("hex").slice(0, 32);
}

function replyShape(reply) {
  if (reply == null) return null;
  check(typeof reply === "object" && !Array.isArray(reply), 422, "invalid_dialogue_reply", "请选择要接着办理的对话卡。");
  const { turnId, cardId, value } = reply;
  return { turnId: requiredText(turnId, "原轮次", 120), cardId: requiredText(cardId, "原卡", 120),
    value: value == null ? null : requiredText(value, "选择", 160) };
}

function attachmentsOf(value) {
  check(value == null || Array.isArray(value) && value.length <= 3, 422, "invalid_dialogue_attachments", "一轮最多加三份图片或录音。");
  return (value ?? []).map((input) => {
    check(input && ["image", "audio", "statement"].includes(input.kind), 422, "invalid_dialogue_attachment", "请选择图片、短录音或账单。");
    const state = ["attached", "recognized", "unavailable"].includes(input.state) ? input.state : "attached";
    const label = requiredText(input.label ?? (input.kind === "audio" ? "语音" : "图片"), "附件名称", 120);
    const transcript = typeof input.transcript === "string" ? input.transcript.trim() : "";
    check(transcript.length <= 2_000, 422, "dialogue_transcript_limit", "请先核对并截取需要的识别内容。");
    const receiptId = input.receiptId == null ? null : requiredText(input.receiptId, "识别回执", 120);
    return { kind: input.kind, label, state, ...(transcript && { transcript }), ...(receiptId && { receiptId }) };
  });
}

function verifyText(text) {
  if (!text) return;
  check(!/(?:密码|口令|验证码|API\s*(?:key|密钥))\s*[:：=]|(?:我的密码是|密码为|验证码是|口令是)|验证码\s*\d{4,10}/iu.test(text),
    422, "sensitive_credentials", "密码、验证码和密钥请在专用的安全提示里输入。");
}

function workspaceId(workspace) {
  return workspace.household.id + (workspace.member?.removedAt ? ":personal" : "");
}

function visibleScope(actor, finance, record) {
  if (!(record.scope?.length)) return true;
  try {
    if (record.auth === "draft") finance.getDraft(actor, { draftId: record.draftId });
    else if (record.auth === "transactions" || record.auth === "report") {
      finance.listTransactions(actor, { accountIds: record.scope, limit: 1,
        ...(record.auth === "report" ? { purpose: "report" } : {}) });
    } else finance.getBalances(actor, { accountIds: record.scope });
    return true;
  } catch (error) {
    if ([403, 404].includes(error.status)) return false;
    throw error;
  }
}

function projectCard(actor, finance, record, workspace) {
  if (!visibleScope(actor, finance, record)) return { id: record.card.id, kind: "message", title: "资料范围已变化",
    text: "旧卡现在只能显示这条状态。可以按当前权限重新查询。" };
  if (record.auth === "draft") {
    try {
      const refreshed = readDraft({ finance, actor, workspace, id: record.draftId });
      const evidence = record.card.rows?.find(({ label }) => label === "输入来源");
      return { ...refreshed.card, id: record.card.id, employee: record.card.employee,
        tool: record.card.tool, ...(evidence && { rows: [...refreshed.card.rows, evidence] }) };
    } catch (error) {
      if (![403, 404].includes(error.status)) throw error;
      return { id: record.card.id, kind: "message", title: "账务资料范围已变化", text: "可以按当前权限重新查询。" };
    }
  }
  if (record.card.kind === "question") {
    return { ...record.card, options: [...namedFields(record.card.field, workspace).slice(0, 32),
      { value: "cancel", label: "先不办这件" }] };
  }
  return record.card;
}

function pickIntents(text, attachments, date, workspace) {
  const context = { date, accounts: workspace.accounts, goals: workspace.goals, plans: workspace.plans };
  const interpret = (words) => interpretDialogue(words, context);
  const main = interpret(text);
  const transcripts = attachments.filter(({ transcript }) => transcript).map(({ transcript }) => transcript);
  if (!transcripts.length || main.action === "care") return main;
  if (main.action === "clarify" && /演练|游戏里|模拟|没(?:有)?付|并未|未支付|准备购买|外币|美元|欧元|港元|日元|USD|EUR|JPY/iu.test(text)) return main;
  const evidence = transcripts.map(interpret).filter(({ action }) => action === "draft");
  if (evidence.length === 0) return main;
  const intents = main.intents?.length ? main.intents : [main];
  if (intents.length === 1 && main.action === "clarify") {
    return { ...reconcileEvidence(evidence[0], evidence),
      ...(!hasDifferent(evidence, "amount") && { message: "我从识别文字整理了一笔候选，请核对图片或语音和实际扣款信息。" }) };
  }
  const updated = intents.map((item) => item.action === "draft" ? reconcileEvidence(item, evidence) : item);
  return main.intents?.length ? { ...main, intents: updated } : updated[0];
}

function hasDifferent(intents, field) {
  return new Set(intents.map(({ fields }) => fields[field]).filter(Boolean)).size > 1;
}

function reconcileEvidence(intent, evidence) {
  const fields = { ...intent.fields };
  const needs = new Set(intent.needs);
  let message = intent.message;
  for (const field of ["amount", "date", "sourceKey"]) {
    if (hasDifferent([intent, ...evidence], field)) {
      delete fields[field];
      needs.add(field);
      if (field === "amount") message = "文字和附件有不同金额。请告诉我实际支付的那一个。";
    } else if (!fields[field]) {
      const found = evidence.find(({ fields: candidate }) => candidate[field])?.fields[field];
      if (found) { fields[field] = found; needs.delete(field); }
    }
  }
  return { ...intent, fields, needs: [...needs], message };
}

function questionFor(step, index, field, workspace, detail) {
  const lookup = field === "amount" && step.action === "forecast" ? "purchaseAmount" : field;
  return { kind: "question", title: "还需要补一项", text: detail ?? fieldLabels[lookup] ?? ("请补充" + field + "。"),
    field, step: index, options: namedFields(field, workspace).slice(0, 32) };
}

function fieldIsSet(value) { return value !== undefined && value !== "" && value !== null; }

function answerField(reply, text, wait, task, workspace) {
  const options = namedFields(wait.field, workspace);
  const selected = reply?.value;
  if (selected && options.some(({ value }) => value === selected)) return selected;
  if (!text && !options.length) return null;
  return interpretDialogueField(text, { field: wait.field, date: task.businessDay, options })?.value ?? null;
}

function planTasks(intent) {
  const intents = intent.intents?.length ? intent.intents : [intent];
  return intents.slice(0, 3).map(({ action, fields, needs, message }) => ({
    action, fields: fields ?? {}, needs: needs ?? [], ...(message && { message }),
  }));
}

function suggestedStep(action, date) {
  const fields = action === "forecast" ? { startDate: date, days: "14" } : {};
  const needs = ["report", "investment-return"].includes(action) ? ["from", "to"] : [];
  return { action, fields, needs };
}

function semanticCard(assessment) {
  if (!assessment) return null;
  const selected = assessment.candidate?.action;
  const label = Object.hasOwn(suggestedReads, selected) ? suggestedReads[selected] : null;
  if (!label) return { card: { kind: "message", title: "请再说明想查什么",
    text: assessment.state === "complete" ? "这句话还需要一个明确的目标。可以说查余额、查流水或做个试算。" :
      "本轮文字理解没有返回可用候选。可以直接说查余额、查流水或做个试算。",
    rows: assessment.receiptId ? [{ label: "文字理解回执", value: assessment.receiptId }] : [] } };
  return { card: { kind: "suggestion", title: "你是想" + label + "吗？",
    text: "请选一下，我会用账务工具按当前权限查询。",
    rows: [{ label: "理解依据", value: assessment.candidate.evidence }, { label: "文字理解回执", value: assessment.receiptId }],
    options: [{ value: selected, label }],
  } };
}

export function createDialogue({ store, finance, mandates, assistant, semantic, clock = () => new Date() }) {
  function get(actor, id, workspace) {
    const conversation = store.get(namespace, actor, id);
    check(conversation?.mode === "dialogue" && conversation.workspaceId === workspaceId(workspace),
      404, "conversation_missing", "无法读取当前空间的对话。");
    return conversation;
  }

  function render(actor, conversation, workspace, after) {
    const index = after ? conversation.turns.findIndex(({ id }) => id === after) : -1;
    check(!after || index !== -1, 409, "dialogue_cursor_changed", "请重新读取当前会话。");
    const newestDraftCards = new Map();
    for (const turn of conversation.turns) {
      for (const { draftId, card } of turn.cards) if (draftId) newestDraftCards.set(draftId, card.id);
    }
    return { id: conversation.id, version: conversation.version, world,
      cursor: conversation.turns.at(-1)?.id ?? null,
      turns: conversation.turns.slice(index + 1).map(({ cards, ...turn }) => ({
        ...turn, cards: cards.filter(({ draftId, card }) => !draftId || newestDraftCards.get(draftId) === card.id)
          .map((record) => projectCard(actor, finance, record, workspace)),
      })),
    };
  }

  function findTask(actor, id) {
    const row = store.list(namespace, actor).find(({ mode, tasks }) => mode === "dialogue" && Object.hasOwn(tasks, id));
    if (!row) return null;
    const workspace = finance.dashboard(actor);
    return row.workspaceId === workspaceId(workspace) ? { row, task: row.tasks[id], workspace } : null;
  }

  function execute(actor, workspace, task, cursor, { recalculating = false } = {}) {
    const records = [];
    let pending = null;
    let calls = 0;
    let preview;
    if (task.draft) preview = readDraft({ finance, actor, workspace, id: task.draft.id }).result;
    for (const [index, step] of task.steps.entries()) {
      const shouldRecompute = recalculating && step.action === "forecast";
      if (step.done && !shouldRecompute) continue;
      const tool = Object.hasOwn(householdTools, step.action) ? householdTools[step.action] : null;
      if (!tool) {
        if (officeOperations.has(step.action)) {
          records.push({ card: { kind: "operation", title: "继续这一项", text: step.message || "我会接着核对这项业务，只问还缺的资料。",
            operation: { id: step.action, fields: step.fields } } });
        } else records.push({ card: { kind: "message", title: "请再说具体一点", text: step.message || "可以说想记账、查账、试算或继续上次的事。" } });
        step.done = true;
        continue;
      }
      if (step.action === "draft" && !step.fields.accountId) {
        const own = workspace.accounts.filter(({ isOwner, analysisOnly }) => isOwner && !analysisOnly);
        if (own.length === 1 && workspace.accounts.length === 1) step.fields.accountId = own[0].id;
      }
      const need = step.needs.find((field) => !fieldIsSet(step.fields[field]));
      if (need) {
        pending ??= questionFor(step, index, need, workspace, step.message?.includes("不同金额") ? step.message : undefined);
        continue;
      }
      if (calls >= maxToolCalls) {
        pending ??= { kind: "message", title: "这次先到这里", text: "已办的结果仍可回读。可以另开一轮继续其余事项。" };
        break;
      }
      try {
        const result = tool.run({ finance, mandates, actor, workspace, fields: step.fields,
          previous: step.action === "draft" ? task.draft : null, draft: preview, compareDraft: calls < maxToolCalls - 1,
          key: "dialogue:" + cursor + ":" + index });
        calls += result.calls ?? 1;
        const { card, scope, auth, draft, draftId } = result;
        records.push({ scope, auth, draftId, card: { ...card,
          ...(assistant.preferences(actor).roleVoices ? { employee: tool.employee } : {}),
          tool: { name: tool.name, version: tool.version },
          ...(step.action === "draft" && task.evidence?.length && {
            rows: [...card.rows, { label: "输入来源", value: task.evidence.join("、") }],
          }),
        } });
        step.done = true;
        if (draft) { task.draft = draft; preview = result.result; }
      } catch (error) {
        if (!error.status || error.status >= 500) throw error;
        if (step.action === "draft" && [403, 404].includes(error.status)) {
          delete step.fields.accountId;
          pending ??= questionFor(step, index, "accountId", workspace, "这个账户当前不可用于核账。请选择可用账户。");
        } else {
          records.push({ card: { kind: "message", title: "这一步需要再核对", text: error.message } });
          step.done = true;
        }
      }
    }
    if (pending) records.push({ card: pending });
    return records;
  }

  function resume(actor, workspace, task, record, input, cursor) {
    const card = record.card;
    if (card.kind === "suggestion") {
      const picked = input.replyTo?.value;
      check(Object.hasOwn(suggestedReads, picked) && card.options.some(({ value }) => value === picked) &&
        !task.suggestionUsed, 409, "dialogue_card_stale", "请从当前的对话确认想看的内容。");
      task.suggestionUsed = true;
      task.steps = [suggestedStep(picked, task.businessDay)];
      return execute(actor, workspace, task, cursor);
    }
    if (card.kind === "question") {
      const step = task.steps[card.step];
      check(step && !step.done && !fieldIsSet(step.fields[card.field]), 409, "dialogue_card_stale", "这张澄清卡已经更新。");
      if (input.replyTo?.value === "cancel" || /^(?:停止|结束|取消)(?:这件事|这件|这项|这轮)?[。！!]?$/u.test(input.text)) {
        task.steps.forEach((item) => { item.done = true; });
        return [{ card: { kind: "message", title: "已结束这项交办", text: "你可以随时发起另一件事。" } }];
      }
      const value = answerField(input.replyTo, input.text, card, task, workspace);
      if (value == null) return [{ card: questionFor(step, card.step, card.field, workspace, card.text) }];
      step.fields[card.field] = value;
      if (card.field === "categoryId") step.needs = step.needs.filter((field) => field !== "categoryId");
      return execute(actor, workspace, task, cursor);
    }
    if (record.auth === "draft" && ["confirmation", "receipt"].includes(card.kind)) {
      const visible = readDraft({ actor, finance, workspace, id: record.draftId });
      const option = input.replyTo?.value;
      if (visible.result.status === "draft" && option?.startsWith("edit:") && visible.card.options.some(({ value }) => value === option)) {
        const index = task.steps.findIndex(({ action }) => action === "draft");
        const step = task.steps[index];
        const field = option.slice(5);
        check(step && task.draft?.id === record.draftId, 409, "dialogue_card_stale", "请打开最新的草稿继续。");
        task.draft.version = visible.result.version;
        if (field !== "categoryId") step.fields.categoryId = visible.result.fields.categoryId;
        delete step.fields[field];
        if (!step.needs.includes(field)) step.needs.unshift(field);
        step.done = false;
        return [{ card: questionFor(step, index, field, workspace) }];
      }
      check(option === "refresh", 409, "dialogue_card_stale", "请从最新的确认卡继续。");
      if (task.evidence?.length) visible.card.rows.push({ label: "输入来源", value: task.evidence.join("、") });
      visible.card.tool = record.card.tool;
      visible.card.employee = record.card.employee;
      return [visible, ...(visible.result.receiptId ? execute(actor, workspace, task, cursor, { recalculating: true }) : [])];
    }
    throw new ServiceError(409, "dialogue_card_stale", "这张卡没有待办动作。");
  }

  return {
    textModelEnabled: semantic.enabled,
    handles(actor, id) { return store.get(namespace, actor, id)?.mode === "dialogue"; },
    findTask(actor, id) {
      const found = findTask(actor, id);
      if (!found) return null;
      const { row, task, workspace } = found;
      const turns = render(actor, row, workspace).turns.filter(({ taskId }) => taskId === id);
      const last = turns.at(-1);
      return { id, conversationId: row.id, createdAt: task.createdAt, workflowVersion: 1,
        coordinator: { role: "统筹编排经理", version: 1 },
        routing: { version: 1, intents: task.steps.map(({ action }) => action) },
        status: last.cards.some(({ kind }) => kind === "question") ? "needs_review" :
          last.cards.some(({ kind }) => kind === "confirmation") ? "awaiting_confirmation" : "complete",
        steps: last.cards.filter(({ tool }) => tool).map(({ id: cardId, employee, tool, kind }) => ({ id: cardId, employee, tool, kind })),
        turns, cursor: last.id };
    },
    taskEvents(actor, id, after) {
      const task = this.findTask(actor, id);
      if (!task) return null;
      const offset = after ? task.turns.findIndex(({ id: current }) => current === after) : -1;
      check(!after || offset !== -1, 422, "invalid_task_cursor", "从原任务取得最新游标。");
      const events = task.turns.slice(offset + 1).map(({ id: cursor, createdAt: date, cards }) =>
        ({ cursor, date, status: cards.some(({ kind }) => kind === "question") ? "needs_review" : "responded", cards }));
      return { id, events, cursor: events.at(-1)?.cursor ?? after ?? null, hasMore: false };
    },
    active(actor) {
      const workspace = finance.dashboard(actor);
      const local = store.list(namespace, actor).filter(({ mode, workspaceId: id }) => mode === "dialogue" && id === workspaceId(workspace));
      const recent = local.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
      return recent ? render(actor, recent, workspace) : null;
    },
    create(actor, input, key) {
      check(input.world === world, 409, "world_mismatch", "请先切到真实工作台。");
      const workspace = finance.dashboard(actor);
      const space = workspaceId(workspace);
      const id = store.once(actor, "dialogue-new:" + key, { world, space }, () => {
        const stamp = clock().toISOString();
        const recent = store.list(namespace, actor).find(({ mode, workspaceId: id }) => mode === "dialogue" && id === space);
        if (recent) return recent.id;
        const conversation = { id: randomUUID(), version: 0, mode: "dialogue", workspaceId: space, world,
          updatedAt: stamp, turns: [], tasks: {} };
        store.put(namespace, actor, conversation.id, conversation);
        return conversation.id;
      });
      return render(actor, get(actor, id, workspace), workspace);
    },
    read(actor, id, after) {
      const workspace = finance.dashboard(actor);
      return render(actor, get(actor, id, workspace), workspace, after);
    },
    async submit(actor, id, source) {
      const { world: proposedWorld, expectedVersion, clientTurnId } = source;
      check(proposedWorld === world, 409, "world_mismatch", "请先切到真实工作台。");
      check(typeof clientTurnId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(clientTurnId),
        422, "invalid_dialogue_id", "请保留本轮编号再重试。");
      check(Number.isSafeInteger(expectedVersion) && expectedVersion >= 0, 422, "invalid_dialogue_version", "请从原会话继续。");
      const text = source.text == null || source.text === "" ? "" : requiredText(source.text, "对话", 2_000);
      verifyText(text);
      const attachments = attachmentsOf(source.attachments);
      attachments.forEach(({ transcript }) => verifyText(transcript));
      const replyTo = replyShape(source.replyTo);
      const allowModel = source.allowModel === true;
      check(text || attachments.length || replyTo, 422, "empty_dialogue_turn", "先写一句话，或添加图片、账单或录音。");
      let workspace = finance.dashboard(actor);
      const identity = taskKey(id, clientTurnId);
      const requestKey = "dialogue-turn:" + identity;
      let assessment;
      if (semantic.enabled && allowModel && text && !attachments.length && !replyTo && !store.get("requests", actor, requestKey)) {
        const current = get(actor, id, workspace);
        check(current.version === expectedVersion, 409, "stale_conversation", "会话已更新，读取最新状态后再继续。");
        if (!current.turns.at(-1)?.cards.some(({ card }) => card.kind === "question") &&
            pickIntents(text, [], localDay(clock()), workspace).action === "clarify" &&
            !/演练|模拟|游戏里|密码|验证码|汇款|转账|交易|记账|入账|投资建议/u.test(text)) {
          assessment = await semantic.candidate(actor, { householdId: workspace.household.id, attemptId: identity, text, consent: true });
          check(assessment.state !== "pending", 409, "dialogue_model_pending", "文字理解已在处理。请稍后用原消息重试。");
          workspace = finance.dashboard(actor);
        }
      }
      const turnId = store.once(actor, requestKey, { expectedVersion, text, attachments, replyTo, allowModel }, () => {
        const row = get(actor, id, workspace);
        check(row.version === expectedVersion, 409, "stale_conversation", "会话已更新，读取最新状态后再继续。");
        const stamp = clock();
        const day = localDay(stamp);
        let task, records;
        const previous = replyTo ? row.turns.find(({ id }) => id === replyTo.turnId) : row.turns.at(-1);
        const record = replyTo ? previous?.cards.find(({ card }) => card.id === replyTo.cardId)
          : previous?.cards.findLast(({ card }) => card.kind === "question");
        if (replyTo) check(previous && record, 409, "dialogue_card_stale", "请重新查看当前对话卡。");
        if (record && previous && row.tasks[previous.taskId] && (replyTo || text)) {
          task = row.tasks[previous.taskId];
          records = resume(actor, workspace, task, record, { text, replyTo }, identity);
        } else {
          const intent = pickIntents(text, attachments, day, workspace);
          const evidence = [...new Set([...(text ? ["文字"] : []), ...attachments.map(({ kind }) =>
            ({ audio: "录音", image: "图片", statement: "账单" }[kind]))])];
          task = { id: identity, businessDay: day, steps: planTasks(intent), evidence, createdAt: stamp.toISOString() };
          const hasEvidence = attachments.some(({ transcript }) => transcript);
          records = assessment ? [semanticCard(assessment)] : !text && !hasEvidence
            ? [{ card: { kind: "message", title: "材料已加到这轮", text: "你可以在这里补一句材料上的实付、日期或要查什么。" } }]
            : execute(actor, workspace, task, identity);
        }
        const newTurn = { id: identity, taskId: task.id, userText: text, createdAt: stamp.toISOString(),
          attachments: attachments.map(({ transcript, ...attachment }) => attachment),
          cards: records.map(({ card, scope, auth, draftId }, index) =>
            ({ card: { ...card, id: identity + "-" + (index + 1) }, scope, auth, draftId })),
        };
        row.turns = [...row.turns.slice(-(maxTurns - 1)), newTurn];
        const used = new Set(row.turns.map(({ taskId }) => taskId));
        row.tasks = Object.fromEntries(Object.entries({ ...row.tasks, [task.id]: task }).filter(([key]) => used.has(key)));
        row.version += 1;
        row.updatedAt = stamp.toISOString();
        store.put(namespace, actor, row.id, row);
        return identity;
      });
      const conversation = get(actor, id, workspace);
      return { ...render(actor, conversation, workspace), turnId };
    },
  };
}
