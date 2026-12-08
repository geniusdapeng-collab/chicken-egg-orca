import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceService } from "./finance-core/index.mjs";
import { commerceRoutes } from "./service/commerce.mjs";
import { createAccountingJobs } from "./service/accounting-jobs.mjs";
import { createArtifacts } from "./service/artifacts.mjs";
import { createAssistant } from "./service/assistant.mjs";
import { productHttp } from "./service/http.mjs";
import { createHarness } from "./service/harness.mjs";
import { createExternalNotifications } from "./service/external-notifications.mjs";
import { createIdentity } from "./service/identity.mjs";
import { createDecisions } from "./service/decisions.mjs";
import { createDialogue } from "./service/dialogue-manager.mjs";
import { createSemanticIntent } from "./service/dialogue-semantic.mjs";
import { createMandates } from "./service/mandates.mjs";
import { createPilotMetrics } from "./service/pilot-metrics.mjs";
import { createPublicProductEvidence } from "./service/public-product-evidence.mjs";
import { createPrivacyLifecycle } from "./service/privacy.mjs";
import { createReminderPreferences } from "./service/reminder-preferences.mjs";
import { buildRoutes } from "./service/routes.mjs";
import { createShopMentor, shopMentorRoutes } from "./service/shop-mentor.mjs";
import { createRitualModel } from "./service/ritual-model.mjs";
import { ritualGameRoutes } from "./service/ritual-game-routes.mjs";
import { Store } from "./service/store.mjs";
import { createSure } from "./service/sure.mjs";
import { runAccountingPolling, runExternalPolling, runMandatePolling } from "./worker.mjs";

export function createProduct({ database = {}, publicOrigin, allowRegistration = false, logger = console,
  clock = () => new Date(), sureConfig = {}, accountingEnabled = false, externalNotificationConfig, assistantConfig = {}, textModelConfig = {},
  shopMentorConfig = {}, ritualModelConfig = {}, artifactConfig, pilotConfig, publicEvidenceConfig = {}, commerceFactory = commerceRoutes } = {}) {
  if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin || !publicOrigin.startsWith("https://"))) {
    throw new Error("PUBLIC_ORIGIN 必须是 HTTPS origin");
  }
  const store = new Store(database.product ?? ":memory:");
  const finance = new FinanceService({ filename: database.finance ?? ":memory:", clock });
  const artifacts = artifactConfig && createArtifacts({ ...artifactConfig, store, clock,
    authorize(actor, { accountId, purpose }) {
      try {
        if (purpose === "intake") finance.getStatementSources(actor, { accountId, sourceKeys: [] });
        else finance.listTransactions(actor, { accountIds: [accountId], purpose: "export", limit: 1 });
        return true;
      } catch (error) {
        if ([403, 404].includes(error.status)) return false;
        throw error;
      }
    },
  });
  const identity = createIdentity(store, { secure: !!publicOrigin, allowRegistration, clock: () => clock().valueOf() });
  const assistant = createAssistant(store, { ...assistantConfig, clock });
  let externalNotifications;
  const preferences = createReminderPreferences({ store, finance, clock,
    providerGate: (context) => externalNotifications?.providerGate(context) === true });
  externalNotifications = createExternalNotifications({ ...externalNotificationConfig, store, preferences, clock });
  const mandates = createMandates(store, finance, { clock, preferences });
  const semantic = createSemanticIntent({ ...textModelConfig, store, clock });
  const dialogue = createDialogue({ store, finance, mandates, assistant, semantic, clock });
  const harness = createHarness({ store, finance, assistant, mandates, clock });
  const pilot = pilotConfig && createPilotMetrics({ ...pilotConfig, store, finance, clock });
  const privacy = createPrivacyLifecycle({ store, finance, artifacts, clock });
  const publicEvidence = createPublicProductEvidence({ ...publicEvidenceConfig, clock });
  const decisions = createDecisions(store, finance, assistant, { clock });
  const sure = createSure(store, { ...sureConfig, clock: () => clock().valueOf() });
  if (accountingEnabled && (!sure || !sureConfig.writeEnabled)) {
    store.close(); finance.close();
    throw new Error("异步 Sure 核账需要已启用写入的 Sure 连接配置");
  }
  const accounting = createAccountingJobs({ store, finance, sure, enabled: accountingEnabled, clock });
  const householdOf = (actor) => {
    const { household, member } = finance.dashboard(actor, {});
    return { id: household.id, canManage: member.role === "owner" && !member.removedAt };
  };
  const commerce = commerceFactory({ store, clock, householdOf });
  const shopMentor = createShopMentor({ ...(!publicOrigin && shopMentorConfig), store, clock });
  const ritualModel = createRitualModel({ ...(!publicOrigin && ritualModelConfig), store, clock });
  const apiRoutes = [
    ...buildRoutes({ identity, store, finance, assistant, dialogue, mandates, decisions, harness, pilot, privacy, preferences,
      publicEvidence, artifacts, accounting, externalNotifications, sure, clock, commerce, logger }),
    ...shopMentorRoutes(shopMentor),
    ...ritualGameRoutes({ store, model: ritualModel, clock, secure: !!publicOrigin }),
  ];
  const server = productHttp({ identity, apiRoutes, origin: publicOrigin, logger });
  server.once("close", () => {
    store.close();
    finance.close();
  });
  return { server, worker: mandates, finance, artifacts, accounting, externalNotifications };
}

async function launch(env) {
  const port = Number(env.PORT || 4280);
  const host = env.HOST || "127.0.0.1";
  const publicOrigin = env.PUBLIC_ORIGIN || undefined;
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      (!publicOrigin && !["127.0.0.1", "::1", "localhost"].includes(host))) {
    throw new Error("开发方式只接收本机连接。公开主机请先配置 HTTPS PUBLIC_ORIGIN");
  }
  if (env.CHICKEN_EGG_PILOT_ENABLED === "1" && publicOrigin && !env.CHICKEN_EGG_PILOT_KEY) {
    throw new Error("公开试点需要设置独立的 CHICKEN_EGG_PILOT_KEY");
  }
  const dir = resolve(env.DATA_DIR || ".local-orca");
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const { server, worker, artifacts, accounting, externalNotifications } = createProduct({
    database: { product: resolve(dir, "product.sqlite"), finance: resolve(dir, "finance.sqlite") },
    publicOrigin, allowRegistration: env.CHICKEN_EGG_ALLOW_REGISTRATION === "1" || !publicOrigin,
    sureConfig: { origin: env.SURE_BASE_URL, encryptionKey: env.SURE_CREDENTIAL_KEY_BASE64,
      writeEnabled: env.SURE_WRITE_ENABLED === "1" },
    accountingEnabled: env.CHICKEN_EGG_ASYNC_SURE === "1",
    artifactConfig: env.CHICKEN_EGG_ARTIFACT_KEY_BASE64 ? { encryptionKey: Buffer.from(env.CHICKEN_EGG_ARTIFACT_KEY_BASE64, "base64") } : undefined,
    assistantConfig: { apiKey: env.DEEPSEEK_MEDIA_APPROVED === "1" ? env.DEEPSEEK_API_KEY : undefined },
    textModelConfig: env.CHICKEN_EGG_TEXT_APPROVED === "1" ? {
      apiKey: env.DEEPSEEK_API_KEY, limitPerDay: Number(env.CHICKEN_EGG_TEXT_ATTEMPTS_PER_HOUSEHOLD),
    } : undefined,
    shopMentorConfig: env.CHICKEN_EGG_SHOP_MENTOR_APPROVED === "1" ? {
      apiKey: env.DEEPSEEK_API_KEY, limit: Number(env.CHICKEN_EGG_SHOP_MENTOR_ATTEMPTS),
    } : undefined,
    ritualModelConfig: env.CHICKEN_EGG_RITUAL_MODEL_APPROVED === "1" ? {
      apiKey: env.DEEPSEEK_API_KEY, maxAttempts: Number(env.CHICKEN_EGG_RITUAL_MODEL_ATTEMPTS),
    } : undefined,
    publicEvidenceConfig: env.CHICKEN_EGG_PUBLIC_FACTS_FILE ? JSON.parse(readFileSync(env.CHICKEN_EGG_PUBLIC_FACTS_FILE, "utf8")) : {},
    pilotConfig: env.CHICKEN_EGG_PILOT_ENABLED === "1" ? {
      analystActors: (env.CHICKEN_EGG_PILOT_ANALYSTS ?? "").split(",").map((item) => item.trim()).filter(Boolean),
      pseudonymKey: env.CHICKEN_EGG_PILOT_KEY,
    } : undefined,
    commerceFactory: (ports) => commerceRoutes({
      ...ports, fixtureMode: !publicOrigin && env.COMMERCE_FIXTURE_ENABLED === "1",
      fixtureSecret: env.COMMERCE_FIXTURE_SECRET, seatSecret: env.COMMERCE_SEAT_SECRET,
      exposureSecret: env.COMMERCE_EXPOSURE_SECRET,
    }),
  });
  const inline = env.CHICKEN_EGG_INLINE_WORKER !== "0";
  const stopAccounting = inline && accounting.enabled ? runAccountingPolling(accounting) : undefined;
  const stopExternal = inline && externalNotifications.enabled ? runExternalPolling(externalNotifications) : undefined;
  if (inline) {
    const stop = runMandatePolling(worker, console, artifacts);
    server.once("close", stop);
  }
  server.listen(port, host, () => console.log(`小鸡下蛋工作台 http://${host}:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => {
    await Promise.all([stopAccounting?.(), stopExternal?.()]);
    server.close();
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await launch(process.env);
