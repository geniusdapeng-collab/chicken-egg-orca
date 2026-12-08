import { businessDate, check, ServiceError } from "./error.mjs";

const topics = Object.freeze({
  warranty: "保修条款",
  returns: "退换条款",
  maintenance: "清洁维护",
  compatibility: "规格兼容",
  "manufacturer-specs": "官方规格",
  "promotion-terms": "促销适用条件",
});
const sourceTypes = ["manufacturer", "regulator", "public-case"];
const dayMs = 86_400_000;
const identifier = /^[a-z][a-z0-9-]{0,63}$/;
const localePattern = /^[a-z]{2,3}-[A-Z]{2}$/;
const publicPath = /^\/[A-Za-z0-9._/-]+$/;
const factFields = ["id", "productId", "locale", "topic", "sourceId", "title", "url", "publishedOn", "accessedAt", "claim", "conditions", "comparison"];
const byPriority = (left, right) =>
  Number(left.grade === "public-case") - Number(right.grade === "public-case") ||
  right.accessedAt.localeCompare(left.accessedAt) || left.id.localeCompare(right.id);

function record(value, fields) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every((key) => fields.includes(key));
}

function publicText(value, maximum) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function cleanPath(path) {
  return publicPath.test(path) && !path.includes("//") && !path.split("/").some((part) => part === "." || part === "..");
}

function publicOrigin(origin) {
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && origin === parsed.origin &&
    /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(parsed.host) &&
    !/\.(?:localhost|local|internal|lan)$/u.test(parsed.host);
}

function approvedUrl(origin, prefixes, raw) {
  if (typeof raw !== "string" || raw.length > 512 || !raw.startsWith(origin + "/")) return false;
  const path = raw.slice(origin.length);
  return cleanPath(path) && prefixes.some((prefix) => path.startsWith(prefix));
}

function sourceMap(rows) {
  const sources = new Map();
  for (const row of rows) {
    check(record(row, ["id", "publisher", "type", "origin", "pathPrefixes"]) && typeof row.id === "string" &&
      identifier.test(row.id) && publicText(row.publisher, 100) && sourceTypes.includes(row.type) &&
      publicOrigin(row.origin) && Array.isArray(row.pathPrefixes) && row.pathPrefixes.length > 0 &&
      row.pathPrefixes.every((path) => typeof path === "string" && cleanPath(path) && path.endsWith("/")) && !sources.has(row.id),
    422, "invalid_public_source", "公开资料来源需要明确的发布主体、HTTPS 域名和已批准的路径");
    sources.set(row.id, { ...row, pathPrefixes: [...row.pathPrefixes] });
  }
  return sources;
}

function productMap(rows) {
  const products = new Map();
  for (const row of rows) {
    check(record(row, ["id", "product", "model", "locales", "topics"]) && typeof row.id === "string" && identifier.test(row.id) &&
      publicText(row.product, 80) && publicText(row.model, 64) && Array.isArray(row.locales) && row.locales.length > 0 &&
      row.locales.every((locale) => typeof locale === "string" && localePattern.test(locale)) &&
      Array.isArray(row.topics) && row.topics.length > 0 && row.topics.every((topic) => Object.hasOwn(topics, topic)) && !products.has(row.id),
    422, "invalid_public_product", "公开型号目录需要独立编号、标准型号、适用地区和查证主题");
    products.set(row.id, { ...row, locales: [...new Set(row.locales)], topics: [...new Set(row.topics)] });
  }
  return products;
}

function reviewedInstant(value) {
  check(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value),
    422, "invalid_evidence_accessed_at", "请保留公开资料的查阅时点");
  const day = businessDate(value.slice(0, 10));
  const date = new Date(value);
  check(Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day &&
    date.toISOString().slice(11, 19) === value.slice(11, 19),
  422, "invalid_evidence_accessed_at", "查阅时点无法校验");
  return date.toISOString();
}

function publicFact(row, products, sources) {
  check(record(row, factFields) && typeof row.id === "string" && identifier.test(row.id) &&
    publicText(row.title, 160) && publicText(row.claim, 320) && (row.conditions == null || publicText(row.conditions, 240)),
  422, "invalid_public_fact", "公开资料需要题名、具体说法及适用前提");
  const product = products.get(row.productId);
  const source = sources.get(row.sourceId);
  check(product?.topics.includes(row.topic) && product.locales.includes(row.locale) && source && approvedUrl(source.origin, source.pathPrefixes, row.url),
    422, "invalid_public_fact_scope", "公开资料须对应目录型号、地区和主题，原文地址须在批准的域及路径内");
  const accessedAt = reviewedInstant(row.accessedAt);
  const publishedOn = row.publishedOn == null ? null : businessDate(row.publishedOn);
  check(publishedOn === null || publishedOn <= accessedAt.slice(0, 10), 422, "invalid_public_fact_dates", "发布时间应不晚于查阅时间");
  if (row.comparison != null) {
    check(record(row.comparison, ["key", "value"]) && typeof row.comparison.key === "string" &&
      identifier.test(row.comparison.key) && publicText(row.comparison.value, 100) && publicText(row.conditions, 240),
    422, "invalid_public_fact_comparison", "用于对照的公开资料需要明确的值和适用前提");
  }
  return { id: row.id, productId: product.id, product: product.product, model: product.model,
    locale: row.locale, topic: row.topic, sourceId: source.id, publisher: source.publisher, grade: source.type,
    title: row.title.trim(), url: row.url, publishedOn, accessedAt, claim: row.claim.trim(),
    conditions: row.conditions?.trim() ?? null, comparison: row.comparison ? { key: row.comparison.key, value: row.comparison.value.trim() } : null,
    use: source.type === "public-case" ? "question-only" : "exact-model",
  };
}

function selectEvidence(items) {
  const seen = new Set();
  const found = items.sort(byPriority).filter(({ url }) => {
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  });
  if (found.length < 2) return found;
  const [first, second] = found;
  const compare = (item) => first.comparison && item.comparison?.key === first.comparison.key &&
    item.comparison.value !== first.comparison.value;
  const comparison = found.slice(1).find((item) => item.sourceId !== first.sourceId && compare(item));
  return [first, comparison ?? found.slice(1).find((item) => item.sourceId !== first.sourceId) ?? second];
}

function comparisonOf(evidence) {
  const [first, next] = evidence;
  if (!first?.comparison || !next?.comparison || first.comparison.key !== next.comparison.key ||
      first.comparison.value === next.comparison.value) return null;
  const conditionsDiffer = first.conditions !== next.conditions || evidence.some(({ use }) => use === "question-only");
  return {
    status: conditionsDiffer ? "different-conditions" : "conflicting-sources",
    message: conditionsDiffer ? "原文适用前提不同，请按你的型号与地区逐项核实。" : "同一前提下来源说法有差异，请核对原文。",
  };
}

function unavailable(reason) {
  return { status: "unavailable", reason, evidence: [], comparison: null, message: "未找到适用的公开资料。你可以继续查看现金试算。" };
}

async function within(timeoutMs, work) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("public evidence deadline"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => work(controller.signal)), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createPublicProductEvidence({ products: productRows = [], sources: sourceRows = [], facts: factRows = [],
  provider, verifyLink, clock = () => new Date(), timeoutMs = 2200, maxAgeDays = 90 } = {}) {
  check([productRows, sourceRows, factRows].every(Array.isArray) && Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 10_000 &&
    Number.isInteger(maxAgeDays) && maxAgeDays >= 1 && maxAgeDays <= 365 &&
    ((provider === undefined && verifyLink === undefined) || (typeof provider === "function" && typeof verifyLink === "function")),
  422, "invalid_public_evidence_config", "外部公开查证需要独立的来源验证器和期限");
  const products = productMap(productRows);
  const sources = sourceMap(sourceRows);
  const facts = factRows.map((row) => publicFact(row, products, sources));

  return {
    list() {
      return [...products.values()].map(({ id, product, model, locales, topics: choices }) => ({
        id, product, model, locales: [...locales], topics: choices.map((id) => ({ id, label: topics[id] })),
      }));
    },

    async lookup(input) {
      check(record(input, ["productId", "topic", "locale"]) && Object.keys(input).length === 3 &&
        typeof input.productId === "string" && identifier.test(input.productId) && typeof input.topic === "string" &&
        Object.hasOwn(topics, input.topic) && typeof input.locale === "string" && localePattern.test(input.locale),
      422, "invalid_public_query", "请选择目录中的标准型号、查证主题和地区");
      const { productId, topic, locale } = input;
      const product = products.get(productId);
      if (!product?.topics.includes(topic) || !product.locales.includes(locale)) return unavailable("not-catalogued");
      const now = clock().valueOf();
      const inScope = (item) => item.productId === productId && item.topic === topic && item.locale === locale &&
        Date.parse(item.accessedAt) <= now && Date.parse(item.accessedAt) >= now - maxAgeDays * dayMs;
      const local = facts.filter(inScope);
      let supplied = [];
      let providerFailed = false;

      if (provider) {
        const request = Object.freeze({ product: product.product, model: product.model, topic, locale });
        try {
          supplied = await within(timeoutMs, async (signal) => {
            const rows = await provider(request, { signal });
            signal.throwIfAborted();
            check(Array.isArray(rows) && rows.length <= 20, 422, "invalid_public_provider_result", "公开查证结果超出可核对范围");
            const candidates = [];
            for (const row of rows) {
              try {
                const candidate = publicFact(row, products, sources);
                if (inScope(candidate) && !local.some(({ url }) => url === candidate.url) &&
                    !candidates.some(({ url }) => url === candidate.url)) candidates.push(candidate);
              } catch (error) {
                if (!(error instanceof ServiceError)) throw error;
              }
            }
            const verified = await Promise.all(candidates.sort(byPriority).slice(0, 4).map(async (candidate) => {
              try {
                // The approved verifier must reject redirects and read the public original.
                const link = await verifyLink(candidate.url, { signal });
                return record(link, ["url", "accessible"]) && link.url === candidate.url && link.accessible === true ? candidate : null;
              } catch {
                return null;
              }
            }));
            return verified.filter(Boolean);
          });
        } catch {
          providerFailed = true;
        }
      }

      const evidence = selectEvidence([...local, ...supplied]);
      if (!evidence.length) return unavailable(providerFailed ? "source-unavailable" : "not-applicable");
      return { status: "ready", evidence, comparison: comparisonOf(evidence), checkedAt: new Date(now).toISOString() };
    },
  };
}
