const employee = Object.freeze({
  keeper: { id: "household", label: "家庭管家" },
  book: { id: "bookkeeping", label: "记账与对账员" },
  lookup: { id: "ledger", label: "账本查询员" },
  cash: { id: "cash-planning", label: "现金规划员" },
  report: { id: "reporting", label: "理财记账与报表员" },
  risk: { id: "risk-review", label: "风险巡检员" },
  market: { id: "market-observation", label: "市场观察员" },
});
const accountKeys = ["id", "name"];
const goalKeys = ["id", "name"];
const planKeys = ["id", "description"];
const moneyFields = new Set(["opening", "income", "due", "bill", "amount", "purchaseAmount", "floor"]);
const dateFields = new Set(["date", "asOf", "incomeDate", "dueDate", "billDate", "purchaseDate", "startDate", "delayedDate", "from", "to", "expiresOn", "endsOn"]);
const chineseDigits = Object.freeze({ 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 });
const cnNumber = "零〇一二两三四五六七八九十百千万亿点";
const numericAmount = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?`;
const isoDatePattern = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/gu;
const monthDayPattern = /(?:(\d{4})\s*年\s*)?(?:([0-9一二两三四五六七八九十]{1,3})\s*月\s*|(上个月|上月|这个月|本月|下个月|下月)\s*)?([0-9一二两三四五六七八九十]{1,3})\s*(?:日|号)/gu;
const relativeDatePattern = /前天|昨天|昨日|昨晚|昨夜|今早|今天|今日|今晚|刚才|后天|明天|明早|明晚/u;
const weekDatePattern = /(?:(?:上|下|本|这)(?:个星期|星期|周)|周|星期|礼拜)[一二三四五六日天]/gu;
const otherCurrency = /美元|美金|美刀|港币|港元|日元|欧元|英镑|澳元|加元|韩元|新加坡元|台币|卢布|(?<![a-z])(?:USD|HKD|JPY|EUR|GBP|AUD|CAD|KRW|SGD|TWD|RUB)(?![a-z])|[$€£₽₩]/iu;
const simulation = /(?:^|[，,。；;])\s*(?:模拟|演练)[：:，,]|(?:模拟|演练)(?:里|中)|模拟余额|游戏(?:里|中)/u;
const urgent = /照护优先|带(?:孩子|宝宝|娃)去医院|急诊|急用/u;
const sensitiveCredential = /(?:密码|口令|验证码)\s*(?:[:=]|是|为)|(?:密码|口令|验证码)\s+[\w-]{4,}/u;
const hypothetical = /如果|假如|假设|要是|预计|准备|打算|计划|想(?:买|付|花|转|存|攒)|能不能|可不可以|是否|能否|会不会|买得起|买吗|够不够|(?:未|没)(?:有|能|还|实际|再|\s)*(?:付|支付|花|买|转|存|退|收|到账|扣|交|结账|消费|支出|报销)|(?:待|等|尚未)(?:付款|支付|到账|退款|报销)|拟(?:买|付|花|转|存)|不曾|不(?:买|付|花|转)|取消/u;
const actualPayment = /补[记登]|付(?:了|款成功)|刚付|实付|付\s*(?=[\d¥零〇一二两三四五六七八九十百千])|支付(?:了|成功)|已经支付|已(?:结清|扣款|付|消费)|扣(?:了|款)|花(?:了|费)|买了|我交了|已交|现金付|交[了完]|到账|收到|收了|入账了|转(?:了|账成功|出|入)|还(?:了|清)|退(?:了|回)|(?:收入|支出|消费)\s*(?=\d|[¥￥零〇一二两三四五六七八九十百千])/u;
const confirmedPayment = /(?:已(?:经)?|刚(?:才|刚)?|实际)\s*(?:付|支出|花|转|交|收入|到账|结账|退|扣|收)|(?:付|花|交|买|退|扣|收|报销)了|(?:报销|退款|工资|利息|分红)到账/u;
const balanceQuery = /(?:查|看|核对|查询)[^，,。；;]{0,20}(?:余额|还剩多少|可用(?:金额|资金|的钱)?|还有多少钱)|(?:余额|还剩|还可以用|还有|可用(?:金额|资金)?|还能(?:动)?用|能用)\s*(?:还?有)?多少|^(?:当前|现在|我的)?余额[?。！!.]?$/u;
const transactionQuery = /(?:查|看|列|核对|核查|回顾|翻)[^，,。；;]{0,24}(?:交易|账单|账本|流水|收支|支出|收入|消费|付款记录|收款记录|退款记录)|(?:对账|交易明细|消费明细)|(?:花了|支出|收入|消费)\s*多少|^(?:我的)?(?:账本|账单|流水|收支|支出|收入)[?。！!.]?$/u;
const investmentQuery = /投资[^，,。；;]{0,10}(?:收益|表现|回报|盈亏|赚了|亏了)|(?:收益率|资金加权|时间加权|组合表现|组合收益|组合回报|投资盈亏)|(?:看|查|算)[^，,。；;]{0,16}(?:我的)?(?:理财收益|现金收益|到账收益|分红收益)|(?:理财|持仓)(?:赚了多少|收益|亏了多少)/u;
const forecastPattern = /试算|现金日历|还够|余额走势|哪天最紧|够不够|会不会不够|买得起|资金缺口|会不会影响|撑到发工资|改到|工资晚|再算/u;
const asksPurchase = /(?:想|打算|计划|如果|要是|假如|假设|准备|能不能|能否|可不可以|够不够)[^。；;!?]{0,32}(?:买|花|下单|付款)|(?:买|花|下单|付款)[^。；;!?]{0,36}(?:吗|够不够|会不会|行不行|买得起)|(?:试算|再算|算算)[^。；;!?]{0,24}(?:买|购物|下单)/u;
const actualAllocation = /已(?:经)?(?:留存|存下|留出|转入|放进去|攒下|取回|取走|把|从)|(?:留存|存下|留出|攒下|取回|取走)了/u;
const purchaseWords = /买|选购|购入|下单|购物|拟花|付款|家电/u;
const transactionAmountCue = /(?:金额(?:是|为)?|实付|付(?:了)?|买了|花了|报销到账|收入|到账|退了|收到|转(?:了|账)|交了|扣了|还了|补记|补登|记一笔)\s*(?:前天|昨天|昨晚|今天|今早|今晚|刚才)?\s*(?:-?\d|[零〇一二两三四五六七八九十百千万亿点])/u;
const readFinancial = (text) => balanceQuery.test(text) || transactionQuery.test(text) || investmentQuery.test(text);

function normalize(text) {
  if (typeof text !== "string") return "";
  return text.replace(/[^，]+/gu, (part) => part.normalize("NFKC"))
    .replace(/(?<=\d)，(?=\d{3}(?!\d))/gu, ",").replace(/−/gu, "-").trim();
}

const categoryMarker = /(^|[，, \t])分类[ \t]*:[ \t]*([^，,。；;!?！？\r\n]*)/gu;

function categoryValue(text) {
  const label = text.trim().replace(/[。.!！?？]+$/u, "").trim();
  if (!label || label.length > 80 || /[:，,；;\r\n]/u.test(label)) return null;
  return label === "未分类" || label === "清除分类" ? "" : label;
}

function takeCategory(clause) {
  const tags = [...clause.matchAll(categoryMarker)];
  if (!tags.length) return { text: clause };
  const text = clause.replace(categoryMarker, "$1").replace(/^[，,\s]+|[，,]\s*(?=[。！？!?]?$)/gu, "")
    .replace(/[，,](?:\s*[，,])+/gu, "，").trim();
  return { text, categoryId: tags.length === 1 ? categoryValue(tags[0][2]) : null };
}

function result(action, role, fields = {}, required = [], { incompatible, ambiguities = [], message, dispatch } = {}) {
  const needs = [...new Set([...required.filter((key) => fields[key] == null || fields[key] === ""), ...(incompatible ?? [])])];
  return { action, fields, needs, ambiguities, employee: employee[role],
    ...(message && { message }), ...(dispatch && { dispatch }) };
}

function clarify(message, fields = {}) {
  return result("clarify", "keeper", fields, [], { message });
}

function validDate(year, month, day) {
  if (![year, month, day].every(Number.isInteger) || year < 1900 || year > 2199 || month > 12 || month < 1 || day > 31 || day < 1) return null;
  const value = new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
  return value === `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` ? value : null;
}

function dateParts(date) {
  const match = typeof date === "string" && date.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  const parts = match && match.slice(1).map(Number);
  return parts && validDate(...parts) ? parts : null;
}

function shiftDay(parts, offset) {
  const [y, m, d] = parts;
  const date = new Date(Date.UTC(y, m - 1, d + offset));
  return validDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function shiftsInWeek(text, date) {
  const week = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
  const [y, m, d] = date;
  const dayOfWeek = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  const shift = /^下/u.test(text) ? 7 : /^上/u.test(text) ? -7 : 0;
  return shiftDay(date, shift + week[text.at(-1)] - dayOfWeek);
}

function datesIn(text, anchor, { noBareDay = false } = {}) {
  const date = dateParts(anchor);
  const candidates = [];
  const add = (match, value) => candidates.push({ index: match.index, value });
  for (const match of text.matchAll(isoDatePattern)) add(match, dateParts(match[0]) ? match[0] : null);
  if (date) {
    const offsets = { 前天: -2, 昨天: -1, 昨日: -1, 昨晚: -1, 昨夜: -1, 后天: 2, 明天: 1, 明早: 1, 明晚: 1 };
    for (const match of text.matchAll(new RegExp(relativeDatePattern.source, "gu"))) {
      add(match, shiftDay(date, offsets[match[0]] ?? 0));
    }
    for (const match of text.matchAll(weekDatePattern)) add(match, shiftsInWeek(match[0], date));
  }
  for (const match of text.matchAll(monthDayPattern)) {
    const [, fullYear, fullMonth, relativeMonth, day] = match;
    const dateNumber = (part) => /^\d+$/u.test(part) ? Number(part) : integerChinese(part);
    if (!date && (!fullYear || !fullMonth) || noBareDay && !fullMonth && !relativeMonth) {
      add(match, null);
      continue;
    }
    if (relativeMonth) {
      const offset = /^下/u.test(relativeMonth) ? 1 : /^上/u.test(relativeMonth) ? -1 : 0;
      const shifted = new Date(Date.UTC(date[0], date[1] - 1 + offset, 1));
      add(match, validDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, dateNumber(day)));
    } else add(match, validDate(fullYear ? Number(fullYear) : date[0], fullMonth ? dateNumber(fullMonth) : date[1], dateNumber(day)));
  }
  return candidates.sort((a, b) => a.index - b.index).map(({ value }) => value);
}

function findDate(text, anchor, options) {
  const values = new Set(datesIn(text, anchor, options));
  return values.size === 1 ? values.values().next().value : null;
}

function decimalString(cents) {
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > 100_000_000_000) return null;
  const magnitude = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(magnitude / 100)}${magnitude % 100 ? "." + String(magnitude % 100).padStart(2, "0") : ""}`;
}

function integerChinese(text) {
  if (!text) return null;
  if ([...text].every((character) => Object.hasOwn(chineseDigits, character))) {
    return Number([...text].map((character) => chineseDigits[character]).join(""));
  }
  const smallUnits = { 十: 10, 百: 100, 千: 1000 };
  const largeUnits = { 万: 10_000, 亿: 100_000_000 };
  let total = 0;
  let section = 0;
  let pending;
  let lastSmall = 10_000;
  let lastLarge = Infinity;
  let explicitZero = false;
  for (const character of text) {
    if (Object.hasOwn(chineseDigits, character)) {
      const digit = chineseDigits[character];
      if (pending !== undefined || (!digit && explicitZero)) return null;
      if (!digit) explicitZero = true;
      else pending = digit;
    } else if (Object.hasOwn(smallUnits, character)) {
      const unit = smallUnits[character];
      if (unit >= lastSmall || (pending === undefined && !(unit === 10 && section === 0 && !explicitZero))) return null;
      section += (pending ?? 1) * unit;
      pending = undefined;
      lastSmall = unit;
      explicitZero = false;
    } else if (Object.hasOwn(largeUnits, character)) {
      const unit = largeUnits[character];
      if (unit >= lastLarge || (!section && pending === undefined)) return null;
      if (pending !== undefined && lastSmall > 10 && section > 0 && !explicitZero) return null;
      total += (section + (pending ?? 0)) * unit;
      section = 0;
      pending = undefined;
      lastSmall = 10_000;
      lastLarge = unit;
      explicitZero = false;
    } else return null;
  }
  // “一百五”“一万二”各地存在不同读法，需要原话补一个单位或零。
  if (pending !== undefined && lastSmall > 10 && (section || total) && !explicitZero) return null;
  if (explicitZero && pending === undefined) return null;
  return total + section + (pending ?? 0);
}

function readNumber(token) {
  if (new RegExp(`^-?${numericAmount}$`, "u").test(token)) {
    const negative = token.startsWith("-");
    const [whole, minor = ""] = token.replace(/^[\-]|,/gu, "").split(".");
    return (negative ? -1 : 1) * (Number(whole) * 100 + Number(minor.padEnd(2, "0")));
  }
  const [whole, decimal, ...extra] = token.split("点");
  const integer = integerChinese(whole);
  if (integer == null || extra.length || decimal && !new RegExp(`^[${Object.keys(chineseDigits).join("")}]{1,2}$`, "u").test(decimal)) return null;
  return integer * 100 + (decimal ? Number([...decimal].map((character) => chineseDigits[character]).join("").padEnd(2, "0")) : 0);
}

function findAmount(text, { implicit = false, allowNegative = false, bareChinese = false } = {}) {
  const subject = text.replace(isoDatePattern, " ").replace(monthDayPattern, " ")
    .replace(/\b\d{1,2}:\d{2}\b|\d{1,2}月|\d+(?:\.\d+)?\s*[%％]|(?:账户?|卡)?尾号\s*[:#]?\s*[\d-]+/gu, " ");
  const prefixed = new RegExp(`(?:¥|人民币)\\s*(?:(-?${numericAmount})([万千])?(?![\\d.]|,\\d)|([${cnNumber}]+))`, "gu");
  const explicit = new RegExp(`(?<![\\d.−+-])(-?${numericAmount})([万千])?\\s*[元块]|([${cnNumber}]+)\\s*[元块](?:(\\d|[零〇一二两三四五六七八九])角)?(?:(\\d|[零〇一二两三四五六七八九])分)?`, "gu");
  const implicitPattern = new RegExp(`(?<![\\d.,+−-])(-?${numericAmount})([万千])?(?![\\d.万千]|,\\d|\\s*[:：%％年月日号天人次份件个期岁])`, "gu");
  const chineseImplicit = bareChinese ? new RegExp(`^(?:金额(?:是|为)?|就是|大概)?\\s*()()([${cnNumber}]+)[。.!！]*$`, "gu") :
    new RegExp(`(?:实付|支出|付了|买了|花了|收入|到账|退了|收到|补记|付|买)\\s*()()([${cnNumber}]*[十百千万亿点][${cnNumber}]*)`, "gu");
  function scan(pattern) {
    return [...subject.matchAll(pattern)].map((match) => {
      const [raw, number, multiplier, chinese, tenths, hundredths] = match;
      const base = readNumber(number || chinese);
      const fraction = (unit) => Object.hasOwn(chineseDigits, unit) ? chineseDigits[unit] : Number(unit ?? 0);
      const scale = multiplier === "万" ? 10_000 : multiplier === "千" ? 1000 : 1;
      const value = base == null ? null : base * scale + fraction(tenths) * 10 + fraction(hundredths);
      const valid = value != null && (allowNegative || value >= 0) ? decimalString(value) : null;
      return { index: match.index, end: match.index + raw.length, value: valid };
    });
  }
  const matches = scan(explicit);
  const addNonOverlapping = (items) => matches.push(...items.filter(({ index, end }) => !matches.some((item) => item.index < end && index < item.end)));
  addNonOverlapping(scan(prefixed));
  if (implicit) {
    addNonOverlapping(scan(implicitPattern));
    addNonOverlapping(scan(chineseImplicit));
  }
  if (matches.length !== 1 || matches[0].value == null) return { value: null, ambiguous: matches.length > 1 || matches.some((item) => item.value == null) };
  return { value: matches[0].value, ambiguous: false };
}

function entriesOf(collection, [idKey, labelKey]) {
  if (!Array.isArray(collection)) return [];
  return collection.flatMap((row) => typeof row?.[idKey] === "string" && /^[\w-]{1,120}$/u.test(row[idKey]) &&
    typeof row?.[labelKey] === "string" && normalize(row[labelKey]) ? [{ id: row[idKey], label: normalize(row[labelKey]) }] : []);
}

function named(text, entries) {
  const exact = entries.filter(({ label, id }) => text === label || text === id);
  if (exact.length) return exact;
  const matches = entries.filter(({ label }) => label.length > 1 && text.includes(label));
  return matches.filter(({ label }) => !matches.some((other) => other.label !== label && other.label.includes(label)));
}

function assignment(fields, ambiguities, key, matching) {
  if (matching.length === 1) fields[key] = matching[0].id;
  if (matching.length > 1) ambiguities.push({ field: key, options: matching });
}

function splitSentences(text) {
  return text.split(/[，。；;！？?!\n]|(?<!\d),|,(?!\d{3}(?!\d))/u).map((part) => part.trim()).filter(Boolean);
}

function segment(text, pattern) {
  return splitSentences(text).find((part) => pattern.test(part)) ?? "";
}

function period(text, date) {
  const dates = datesIn(text, date);
  if (dates.length === 2 && dates.every(Boolean) && dates[0] <= dates[1]) return { from: dates[0], to: dates[1] };
  if (dates.length === 1 && dates[0]) return { from: dates[0], to: dates[0] };
  const anchor = dateParts(date);
  if (!anchor) return {};
  const [y, m, d] = anchor;
  const recent = text.match(/(?:最近|过去|近)\s*(\d{1,3}|[一二三四五六七八九十]{1,3})\s*天/u)?.[1];
  if (recent) {
    const days = /^\d+$/u.test(recent) ? Number(recent) : integerChinese(recent);
    if (days >= 1 && days <= 365) return { from: shiftDay(anchor, 1 - days), to: date };
  }
  if (/上个月|上月/u.test(text)) {
    const start = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
    return { from: start, to: end };
  }
  if (/这个月|本月/u.test(text)) return { from: validDate(y, m, 1), to: date };
  if (/上周/u.test(text)) {
    const dayOfWeek = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
    return { from: shiftDay(anchor, -dayOfWeek - 6), to: shiftDay(anchor, -dayOfWeek) };
  }
  if (/本周|这周/u.test(text)) {
    const dayOfWeek = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
    return { from: shiftDay(anchor, 1 - dayOfWeek), to: date };
  }
  return {};
}

function clearName(input) {
  const text = normalize(input).replace(/^(?:取名|叫作|起名为|取名为|叫|为)\s*/u, "")
    .replace(/^[“”"'‘’《》]+|[“”"'‘’《》。?？]+$/gu, "").trim();
  if (!text || /^(?:一个|个|新|新的|账户|账本|愿望|目标|自己的账本)$/u.test(text)) return null;
  return text.length <= 120 ? text : null;
}

function targetGoalName(text) {
  const labeled = text.match(/(?:愿望(?:叫作|叫|是|名为|名称是)|目标(?:叫作|叫|是|名为|名称是))\s*([^，,。；;]+)/u)?.[1];
  const afterSave = text.match(/(?:想|要|准备|计划)\s*攒\s*(?:[¥￥]?\s*[\d.,]+\s*[元块]?|[零〇一二两三四五六七八九十百千万亿点]+\s*[元块]?)\s*(?:去|给)?\s*([^，,。；;]+)$/u)?.[1];
  const namedGoal = text.match(/(?:建|创建|设(?:置|立)?|新增)(?:一个|个)?(?:愿望|目标)\s*([^，,。；;]+)/u)?.[1];
  const raw = labeled ?? afterSave ?? namedGoal;
  if (!raw) return null;
  return clearName(raw.split(/(?:要攒|想攒|目标额|目标是|预算|金额|，|,|。|；|付)/u)[0]);
}

function draftOptions(text, accounts, kind) {
  const fields = {};
  const ambiguities = [];
  if (["transfer", "repayment", "reinvest"].includes(kind)) {
    const split = text.match(/(?:从|由)\s*(.+?)(?:转到|转给|转入|转出到|转去|划到|用来还|偿还|还到|转进|还了|给|到|还)\s*(.+)/u);
    if (split) {
      assignment(fields, ambiguities, "accountId", named(split[1], accounts));
      assignment(fields, ambiguities, "targetAccountId", named(split[2], accounts));
      if (fields.accountId === fields.targetAccountId) delete fields.targetAccountId;
    }
  } else assignment(fields, ambiguities, "accountId", named(text, accounts));
  return { fields, ambiguities };
}

function citationFields(text) {
  const source = /(?:来源业务编号|来源编号|来源单号|凭证号|回单号|交易号|流水号|原始编号|订单号)\s*[:#]?\s*([\w-]{2,180})(?![\w-])/iu;
  const original = /(?:原入账凭证|原交易回执|原凭证|原入账回执)(?:编号|号)?\s*[:#]?\s*([\w-]{2,120})(?![\w-])/iu;
  const evidence = /(?:凭证说明|来源说明|回单说明|凭证为)\s*[:=]?\s*([^，,。；;!?]{1,220})/u;
  const originalReceiptId = text.match(original)?.[1];
  const sourceKey = text.replace(original, " ").match(source)?.[1];
  const reference = text.match(evidence)?.[1]?.trim();
  return {
    subject: text.replace(original, " ").replace(source, " ").replace(evidence, " ").trim(),
    fields: { ...(originalReceiptId && { originalReceiptId }), ...(sourceKey && { sourceKey }), ...(reference && { reference }) },
  };
}

function forecastPurchase(text, date) {
  const clause = splitSentences(text).find((part) => purchaseWords.test(part)) ?? "";
  if (!clause) return {};
  const { subject } = citationFields(clause);
  const purchaseDate = findDate(subject, date);
  const barePrice = /(?:买|付|花|价格|预算|金额)\s*(?:(?:是|为|要|大约|约)\s*)?[\d¥]/u.test(subject);
  const purchaseAmount = findAmount(subject, { implicit: barePrice }).value;
  const phrase = subject.match(/(?:买下?|选购|购入|下单)\s*([^。；;!?]{1,100})/u)?.[1] ?? "";
  const purchaseDescription = phrase.split(/还?够不够|还?够用吗|会不会|行不行|能不能|可以买|买得起|是否|吗/u)[0]
    .replace(isoDatePattern, " ").replace(monthDayPattern, " ")
    .replace(new RegExp(`(?:人民币|¥)?\\s*(?:${numericAmount}|[${cnNumber}]+)\\s*[元块]\\s*(?:的)?`, "gu"), " ")
    .replace(/^[\s的]+|[\s的]+$/gu, "");
  return { ...(purchaseDate && { purchaseDate }),
    ...(purchaseAmount && purchaseAmount !== "0" && { plannedExpenseMinor: Math.round(Number(purchaseAmount) * 100) }),
    ...(purchaseDescription && { purchaseDescription }) };
}

function interpretSingle(first, { date, accounts = [], goals = [], plans = [] }, categoryId) {
  const cashAccounts = entriesOf(accounts, accountKeys);
  const goalEntries = entriesOf(goals, goalKeys);
  const planEntries = entriesOf(plans, planKeys);
  const dateNow = dateParts(date) ? date : null;

  if (/^(?:登录|我要登录|进入工作台|登录个人空间)[。！!]?$/u.test(first)) return result("login", "keeper", {}, ["email", "password"]);
  if (/^(?:注册|我要注册|建立个人空间|新建个人空间)[。！!]?$/u.test(first)) return result("register", "keeper", {}, ["name", "email", "password", "adult"]);
  if (/(?:新建|建立|创建|起一个|开一个)(?:个|一个|新)?(?:家庭|个人)?账本/u.test(first)) {
    const match = first.match(/(?:账本(?:名字是|名称是|取名为|叫作|叫|名为|，|,|:)?|叫作|取名为)\s*([^，,。；;]*)/u);
    const householdName = clearName(match?.[1]);
    return result("household", "keeper", householdName ? { householdName } : {}, ["householdName"]);
  }
  if (/原任务|上次.*任务|任务(?:进度|回执|编号)|(?:查|看|继续)任务/u.test(first)) {
    const id = first.match(/(?:编号|任务)\s*[:#]?\s*([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})/iu)?.[1];
    return result("task-read", "keeper", id ? { id } : {}, ["id"]);
  }
  if (/^(?:选择)?使用?已有邀请|加入(?:已有)?家庭|接受(?:家庭)?邀请/u.test(first)) {
    const code = first.match(/(?:邀请码|邀请凭证)\s*[:：]?\s*([\w-]{6,200})/iu)?.[1];
    return result("accept", "keeper", code ? { code } : {}, ["code"]);
  }
  if (/(?:创建|设(?:置|立)?|建|新增)(?:一个|个)?(?:愿望|目标)|(?:想|要)攒[^。；;]{0,35}(?:去|给)[^。；;]|(?:愿望|目标)(?:叫|是|名为)/u.test(first) && !actualAllocation.test(first)) {
    const name = targetGoalName(first);
    const wanted = findAmount(first);
    return result("goal", "keeper", { ...(name && { name }), ...(wanted.value && wanted.value !== "0" && { amount: wanted.value }) }, ["name"],
      { incompatible: wanted.ambiguous ? ["amount"] : [] });
  }
  if (/(?:(?:愿望|留存|攒下|留给|放进|取回|取走|鸡舍|目标).*(?:存|留|取|攒)|(?:存下|攒下|留出|留存|取回|取走)).{0,40}/u.test(first) &&
      (actualAllocation.test(first) || /核对(?:留存|取用)|确认(?:已)?(?:留存|取回)/u.test(first)) && !/想(?:存|攒|取)|打算|如果|准备|还(?:未|没)|(?:没|未)(?:有|已经)?(?:留存|取回|取走|存下)/u.test(first)) {
    const move = findAmount(first, { implicit: true });
    const direction = /取回|取走|取用/u.test(first) ? "out" : "in";
    const fields = { direction, ...(move.value && move.value !== "0" && { amount: move.value }) };
    const sourceRef = first.match(/(?:原分配编号|分配编号|留存凭证号|来源编号)\s*[:：]?\s*([\w-]{2,160})/iu)?.[1];
    if (sourceRef) fields.sourceRef = sourceRef;
    const ambiguities = [];
    assignment(fields, ambiguities, "goalId", named(first, goalEntries));
    assignment(fields, ambiguities, "accountId", named(first, cashAccounts));
    return result("allocation", "book", fields, ["amount", "goalId", "accountId", ...(direction === "out" ? ["sourceRef"] : [])],
      { ambiguities });
  }
  if (/孵化|再投入/u.test(first) && /已经|已核实|核对.*回执/u.test(first) && !hypothetical.test(first)) {
    const amount = findAmount(first).value;
    const receipt = first.match(/(?:再投入回执|投入回执|回执号)\s*[:：]?\s*([\w-]{3,120})/iu)?.[1];
    const fields = { ...(amount && amount !== "0" && { amount }), ...(receipt && { reinvestmentReceiptId: receipt }) };
    const ambiguities = [];
    assignment(fields, ambiguities, "goalId", named(first, goalEntries));
    return result("hatch", "report", fields, ["eggId", "goalId", "amount", "reinvestmentReceiptId"], { ambiguities });
  }

  const balanceWords = /余额|手上有|手里有|手头有|现金有|起始|还剩|还有|可用(?:资金|的钱)?|账上有/u;
  const incomeWords = /工资|薪水|下笔收入|下一笔收入|预计收入|发薪|工资到账|进账/u;
  const dueWords = /房租|房贷|水电|物业费|必付|要缴|到期|应付|还款/u;
  const setupRequested = /(?:记录|录入|登记|开始|补起步|设置|建立|新增|开|建)(?:一个|个|新|一笔)?(?:起步|初始|开局|起始|我的)?(?:资料|账户|账务起点|初始余额)/u.test(first);
  const outlookOnly = /(?:只|暂时|先)?(?:做?(?:个|一张)?)?试算|假设|不(?:写|改|存|记)账|临时算做/u.test(first) && !confirmedPayment.test(first);
  const balanceClause = segment(first, balanceWords);
  const incomeClause = segment(first, incomeWords);
  const dueClause = segment(first, dueWords);
  const hasThree = balanceClause && (incomeClause && incomeClause !== balanceClause || dueClause && dueClause !== balanceClause);
  const cashMention = balanceClause && !actualPayment.test(balanceClause) && !readFinancial(first) && !/多少|是不是|为何|为什么/u.test(balanceClause);
  if (setupRequested || hasThree && cashMention || cashMention && (cashAccounts.length === 0 || outlookOnly)) {
    const opening = findAmount(balanceClause || first, { implicit: true, allowNegative: outlookOnly }).value;
    const income = incomeClause && findAmount(incomeClause, { implicit: true }).value;
    const amountDue = dueClause && findAmount(dueClause, { implicit: true }).value;
    const incomeDate = incomeClause && findDate(incomeClause, dateNow);
    const dueDate = dueClause && findDate(dueClause, dateNow, { noBareDay: /上月|下月|下个月/u.test(incomeClause) });
    const asOf = (balanceClause && findDate(balanceClause, dateNow)) ?? dateNow;
    const cashParts = { ...(opening != null && { opening }), ...(income && { income }), ...(incomeDate && { incomeDate }) };
    const pair = incomeClause ? ["income", "incomeDate"] : [];
    if (outlookOnly) return result("temporary-forecast", "cash", { ...cashParts, ...(amountDue && amountDue !== "0" && { bill: amountDue }), ...(dueDate && { billDate: dueDate }) },
      [...pair, ...(dueClause ? ["bill", "billDate"] : [])]);
    const accountLabel = first.match(/(?:账户(?:名称|名)?(?:叫|名为|是)|(?:新增|创建|新建|开)(?:一个|个)?账户)\s*([^，,。；;]+)/u)?.[1];
    const hinted = first.match(/(?:支付宝|微信(?:零钱|钱包)?|现金|日用现金|储蓄卡|银行卡)(?:(?:的)?(?:余额|可用)|里|账户|还有|剩)/u)?.[0];
    const namedAccount = clearName(accountLabel?.split(/余额|初始|起始|，|,|。|；/u)[0]);
    const name = namedAccount ?? (hinted?.match(/支付宝|微信(?:零钱|钱包)?|日用现金|现金|储蓄卡|银行卡/u)?.[0] || "日用现金");
    const kind = /(?:投资|券商|证券)账户/u.test(first) ? "investment" : /信用卡(?:欠款|余额|账户)/u.test(first) ? "credit" : "cash";
    const dueTitle = dueClause?.match(/房租|房贷|物业费|水电费|水电|燃气费|电费|学费|还款|还信用卡/u)?.[0];
    return result("start-account", "cash", { ...cashParts, name, accountKind: kind, ...(asOf && { asOf }),
      ...(amountDue && amountDue !== "0" && { due: amountDue }), ...(dueDate && { dueDate }), ...(dueTitle && { dueTitle }) },
    ["opening", "asOf", ...pair, ...(dueClause ? ["dueTitle", "due", "dueDate"] : [])], {
      message: "我整理成起始账户、预计收入和已知必付的候选。只有确认后才会保存。" });
  }
  if (/校准|更正.*余额|更新.*余额/u.test(first) && balanceClause && !hypothetical.test(first)) {
    const ambiguities = [];
    const amount = findAmount(balanceClause, { implicit: true, allowNegative: true }).value;
    const asOf = findDate(balanceClause, dateNow) ?? dateNow;
    const fields = { ...(amount != null && { amount }), ...(asOf && { asOf }) };
    assignment(fields, ambiguities, "accountId", named(first, cashAccounts));
    return result("calibration", "book", fields, ["accountId", "asOf", "amount"], { ambiguities });
  }
  const plannedPurchase = asksPurchase.test(first) || forecastPattern.test(first) && purchaseWords.test(first);
  if (plannedPurchase || forecastPattern.test(first) || outlookOnly) {
    const payload = forecastPurchase(first, dateNow);
    const fields = { ...(dateNow && { startDate: dateNow }), days: /90\s*天|九十天/u.test(first) ? "90" : /30\s*天|三十天/u.test(first) ? "30" : "14",
      ...(payload.purchaseDate && { purchaseDate: payload.purchaseDate }),
      ...(payload.plannedExpenseMinor != null && { amount: decimalString(payload.plannedExpenseMinor) }),
      ...(payload.purchaseDescription && { purchaseDescription: payload.purchaseDescription }) };
    const ambiguities = [];
    if (/改到|延期|延后|推到/u.test(first)) {
      assignment(fields, ambiguities, "planId", named(first, planEntries));
      const delayedDate = findDate(first, dateNow);
      if (delayedDate) fields.delayedDate = delayedDate;
      delete fields.purchaseDate;
      delete fields.amount;
      delete fields.purchaseDescription;
      return result("forecast", "cash", fields, ["startDate", "planId", "delayedDate"], { ambiguities });
    }
    return result("forecast", "cash", fields, ["startDate", ...(plannedPurchase ? ["purchaseDate", "amount"] : [])],
      { dispatch: { text: first, ...payload }, message: "这是一份试算，账本不发生变化。" });
  }
  const citation = citationFields(first);
  const subject = citation.subject;
  if ((actualPayment.test(subject) || /^(?:记账|记一笔|帮我记一下|补记)/u.test(subject)) && !hypothetical.test(subject) && !readFinancial(subject) && !/(?:[?？]|了吗|没有|了没|没到)[。！!\s]*$/u.test(subject)) {
    if (categoryId === null) return clarify("请填写一个 1 到 80 字的分类，或去掉这次的分类。例如：分类：喂养耗材。");
    const refundMention = /报销|退款|商家(?:退了|退回)|退(?:了|回).*(?:款|元|块|到账)/u.test(subject);
    const refundReceived = /(?:退款|报销|退回).{0,24}(?:已经|已|刚)?到账|(?:收到|收了|退了|退回).{0,30}(?:退款|报销|款|元|块|账户)|(?:退款|报销).{0,20}(?:打回|退回|收到了)/u.test(subject);
    const awaitingRefund = /(?:申请|要求|请求|等待|等候|预计|准备|希望).{0,12}(?:退款|退回|退货|报销)|(?:退款|报销)(?:单|申请).{0,12}(?:提交|审核|审批|待处理|受理)/u.test(subject) && !/到账|入账|已收妥/u.test(subject);
    if (refundMention && (!refundReceived || awaitingRefund)) return clarify("这笔退款或报销已经到账了吗？到账后，可以核对金额、到账日和原入账凭证。");
    const quantity = findAmount(subject, { implicit: transactionAmountCue.test(subject.replace(isoDatePattern, " ").replace(monthDayPattern, " ")) });
    const transactionType = refundMention ? "refund" : /再投入|红利再投/u.test(subject) ? "reinvest" : /分红/u.test(subject) ? "dividend" : /结息|利息/u.test(subject) ? "interest" :
      /(?:还了|已还|还清).*信用卡|信用卡(?:已还|还款|还了)/u.test(subject) ? "repayment" :
      /转账|从.+转[给到入出]|转了|转入|转出/u.test(subject) ? "transfer" : /收入|工资到账|收到|收了|到账/u.test(subject) ? "income" : "expense";
    const match = draftOptions(subject, cashAccounts, transactionType);
    const transactionDay = findDate(subject, dateNow);
    const fields = { kind: transactionType, description: first.slice(0, 160), ...match.fields,
      ...(quantity.value && quantity.value !== "0" && { amount: quantity.value }), ...(transactionDay && { date: transactionDay }),
      ...(categoryId && { categoryId }), ...citation.fields };
    const transfer = ["transfer", "repayment", "reinvest"].includes(transactionType);
    const yieldCash = ["interest", "dividend"].includes(transactionType);
    return result("draft", "book", fields, ["accountId", "date", "amount", ...(transfer ? ["targetAccountId"] : []),
      ...(transactionType === "refund" ? ["originalReceiptId"] : []), ...(yieldCash ? ["sourceKey", "reference"] : [])], { ambiguities: match.ambiguities,
      message: quantity.ambiguous ? "这笔话里有多个金额或无法确定金额，请只核对这一笔的实付。" : "我先整理草稿，确认到账本是下一步。" });
  }
  if (/(?:报表|月报|周报|财务报告|收支报告|看收支|报告)/u.test(first) && !investmentQuery.test(first)) {
    const range = period(first, dateNow);
    const accountIds = named(first, cashAccounts).map(({ id }) => id);
    return result("report", "report", { ...range, ...(accountIds.length && { accountIds }) }, ["from", "to"],
      { dispatch: { text: first, ...range, ...(accountIds.length && { accountIds }) } });
  }
  if (/(?:复盘|回访)/u.test(first)) {
    const fields = {};
    const ambiguities = [];
    assignment(fields, ambiguities, "planId", named(first, planEntries));
    return result("conversation", "lookup", fields, ["planId"], { ambiguities, dispatch: { text: first, ...fields } });
  }
  if (investmentQuery.test(first) || transactionQuery.test(first) || balanceQuery.test(first)) {
    const action = investmentQuery.test(first) ? "investment-return" : transactionQuery.test(first) ? "transactions" : "balance";
    const accountIds = named(first, cashAccounts).map(({ id }) => id);
    const range = action === "balance" ? {} : period(first, dateNow);
    return result(action, action === "investment-return" ? "report" : "lookup", { ...range, ...(accountIds.length && { accountIds }) }, [],
      { dispatch: { text: first, ...(action === "balance" && { readBalance: true }), ...range, ...(accountIds.length && { accountIds }) } });
  }
  if (/邀请.*(?:家人|成员|家庭)|邀请.*@/u.test(first)) {
    const email = first.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu)?.[0];
    return result("invite", "keeper", email ? { email } : {}, ["email"]);
  }
  if (/导入(?:文件|账单)|上传账单/u.test(first)) return result("statement", "book", { format: "auto" }, ["accountId", "file"]);
  if (/导出|抹除|删除(?:账户|数据|原件|资料)|撤销导出/u.test(first)) {
    return result("data-controls", "keeper", {}, ["operation"], { message: "请选清楚数据和操作范围，确认前不会改变任何资料。" });
  }
  if (/订阅.*(?:大盘|市场|价格|指数|公告|标的)/u.test(first)) return result("market", "market", {}, ["source", "symbol", "type"]);
  if (/(?:查|看).*?(?:订单|退款)|^订单/u.test(first)) {
    const id = first.match(/(?:订单号|订单编号)\s*[:：]?\s*([\w-]{3,120})/iu)?.[1];
    return result("order-lookup", "keeper", id ? { id } : {}, ["id"]);
  }
  if (/想(?:存|攒)|计划(?:存|攒)|准备(?:存|攒)|想(?:留|取|转)/u.test(first)) {
    return clarify("这是想做的安排，还是已经留存、取回或转账？我会按你确认的实际情况继续。");
  }
  return clarify("我还不能确定要办哪一件事。你可以说‘昨晚超市付了 86.50 元’、‘看下余额’，或‘周五试算买 300 元的东西’。");
}

export function interpretDialogue(text, context = {}) {
  const input = normalize(text);
  if (!input || input.length > 2_000) return clarify("请发一段不超过 2000 字的话，可以说明想记、想查，还是想先试算。");
  if (sensitiveCredential.test(input)) return clarify("请通过登录提示输入密码。对话不接收密码或验证码。");
  const parts = input.split(/(?<=[。；;!?！？])|\n|(?:[,，]\s*)?(?:顺便|另外|随后|然后(?:再)?|接着|并(?:且|再)?|再)\s*(?:帮我)?\s*(?=查|看|算|试算|问|报表|报告|做个|记录|补记|记一笔)|[,，]\s*(?=(?:还)?(?:帮我)?(?:查|看|试算|算算|补记|记一笔))/u)
    .map((clause) => clause.replace(/^[,，\s]+|[,，;；\s]+$/gu, ""))
    .filter((clause) => /[\p{Letter}\p{Number}]/u.test(clause));
  const clauses = [];
  for (const part of parts) {
    const clause = takeCategory(part);
    const previous = clauses.at(-1);
    if (!clause.text && clause.categoryId !== undefined && previous) {
      previous.categoryId = previous.categoryId === undefined ? clause.categoryId : null;
    } else clauses.push(clause);
  }
  const subject = clauses.some(({ categoryId }) => categoryId !== undefined) ? clauses.map(({ text }) => text).join("；") : input;
  if (simulation.test(subject)) return clarify("请确认这件事发生在现实还是演练里。只有现实中的收付可以核对到账本。");
  if (clauses.some(({ text: clause }) => urgent.test(clause) && (!confirmedPayment.test(clause) || hypothetical.test(clause)))) {
    return result("care", "risk", {}, [], { message: "先处理必要照护。之后可以在这里核对已付款和已到账报销。", dispatch: { text: input } });
  }
  if (otherCurrency.test(subject)) return clarify("这段话含人民币以外的币种。请说明交易使用的原币和账户，再核对处理方式。");
  const parsed = clauses.map(({ text: clause, categoryId }) => interpretSingle(clause, context, categoryId));
  const intents = parsed.filter(({ action }) => action !== "clarify");
  if (intents.length > 3 || intents.filter(({ action }) => action === "draft").length > 1 || intents.filter(({ action }) => action === "forecast").length > 1) {
    return clarify("请先选这轮最要紧的一件事。每轮可以分别核对一笔实付和一项试算。");
  }
  if (intents.length <= 1) return intents[0] ?? parsed[0] ?? clarify("可以告诉我你想记录、查询，还是先试算什么。");
  const primary = intents[0];
  const forecasts = intents.find(({ action }) => action === "forecast");
  const { purchaseDate, plannedExpenseMinor, purchaseDescription } = forecasts?.dispatch ?? {};
  return { ...primary, intents, dispatch: { ...primary.dispatch, text: input,
    ...(intents.some(({ action }) => action === "balance") && { readBalance: true }),
    ...(purchaseDate && { purchaseDate }), ...(plannedExpenseMinor != null && { plannedExpenseMinor }),
    ...(purchaseDescription && { purchaseDescription }) } };
}

export function interpretDialogueField(text, { field, date, options = [] } = {}) {
  const input = normalize(text);
  if (!input || input.length > 2_000 || field === "password" || sensitiveCredential.test(input)) return { value: null };
  const rejectsValue = /(?:^|[,，;；])\s*(?:不是|不选|别选|不要用|不用|不能用|改天再说|取消|先不)/u.test(input);
  if (field === "categoryId") return { value: rejectsValue ? null : categoryValue(input.replace(/^分类[ \t]*:[ \t]*/u, "")) };
  if (Array.isArray(options) && options.length) {
    if (rejectsValue) return { value: null };
    const entries = options.flatMap((row) => typeof row?.value === "string" && row.value && normalize(row.label) ? [{ id: row.value, label: normalize(row.label) }] : []);
    const matching = named(input, entries);
    return matching.length === 1 ? { value: matching[0].id } : { value: null, ambiguous: matching.length > 1 };
  }
  if (moneyFields.has(field)) {
    if (rejectsValue || otherCurrency.test(input)) return { value: null };
    return findAmount(input, { implicit: true, allowNegative: field === "opening", bareChinese: true });
  }
  if (dateFields.has(field)) return { value: rejectsValue ? null : findDate(input, date) };
  const identifiers = { accountId: 120, targetAccountId: 120, goalId: 120, id: 120, planId: 120,
    sourceKey: 180, sourceRef: 160, originalReceiptId: 120, reinvestmentReceiptId: 120, eggId: 120 };
  if (Object.hasOwn(identifiers, field)) {
    const candidate = input.replace(/^(?:账户编号|编号|来源编号|交易号|回执号|原入账凭证)\s*[:#]?\s*/u, "");
    return { value: candidate.length <= identifiers[field] && /^[\w-]+$/u.test(candidate) ? candidate : null };
  }
  return { value: input.slice(0, 240) };
}
