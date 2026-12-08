import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FinanceService } from "./finance-core/index.mjs";
import { createAccountingJobs } from "./service/accounting-jobs.mjs";
import { createArtifacts } from "./service/artifacts.mjs";
import { createExternalNotifications } from "./service/external-notifications.mjs";
import { createMandates } from "./service/mandates.mjs";
import { createReminderPreferences } from "./service/reminder-preferences.mjs";
import { Store } from "./service/store.mjs";
import { createSure } from "./service/sure.mjs";

export function runMandatePolling(worker, logger = console, artifacts) {
  function tick() {
    if (artifacts) {
      try { artifacts.sweepExpired(); }
      catch (error) { logger.error({ event: "artifact_retention_tick_failed", code: error.code ?? error.name }); }
    }
    try {
      const { failures } = worker.tick();
      if (failures.length) logger.error({ event: "reminder_worker", failures });
    } catch (error) {
      logger.error({ event: "reminder_tick_failed", code: error.code ?? error.name });
    }
  }
  tick();
  const timer = setInterval(tick, 30_000);
  return () => clearInterval(timer);
}

export function runAccountingPolling(accounting, logger = console) {
  let active;
  function tick() {
    if (active) return;
    active = accounting.tick({ limit: 5 }).then(({ unresolved }) => {
      for (const result of unresolved.filter(({ state }) => state === "needs_review")) {
        logger.error({ event: "accounting_needs_review", taskId: result.id, code: result.reason });
      }
    }).catch((error) => logger.error({ event: "accounting_worker_tick_failed", code: error.code ?? error.name }))
      .finally(() => { active = undefined; });
  }
  tick();
  const timer = setInterval(tick, 2_000);
  return async () => { clearInterval(timer); await active; };
}

export function runExternalPolling(external, logger = console) {
  let active;
  function tick() {
    if (active) return;
    active = external.tick({ limit: 5 }).catch((error) => {
      logger.error({ event: "external_notification_tick_failed", code: error.code ?? error.name });
    }).finally(() => { active = undefined; });
  }
  tick();
  const timer = setInterval(tick, 30_000);
  return async () => { clearInterval(timer); await active; };
}

export function createReminderWorker(directory, clock = () => new Date(), { artifactKey, sureConfig, accountingEnabled = false, externalNotificationConfig } = {}) {
  const store = new Store(resolve(directory, "product.sqlite"));
  let finance;
  try {
    finance = new FinanceService({ filename: resolve(directory, "finance.sqlite"), clock });
    const artifacts = artifactKey && createArtifacts({ store, clock, encryptionKey: artifactKey });
    const sure = accountingEnabled ? createSure(store, { ...sureConfig, clock: () => clock().valueOf() }) : undefined;
    if (accountingEnabled && (!sure || !sureConfig?.writeEnabled)) throw new Error("异步 Sure 核账需要已启用写入的 Sure 连接配置");
    const accounting = createAccountingJobs({ store, finance, sure, enabled: accountingEnabled, clock });
    let externalNotifications;
    const preferences = createReminderPreferences({ store, finance, clock,
      providerGate: (context) => externalNotifications?.providerGate(context) === true });
    externalNotifications = createExternalNotifications({ ...externalNotificationConfig, store, preferences, clock });
    return {
      worker: createMandates(store, finance, { clock, preferences }), artifacts, accounting, externalNotifications,
      close() { finance.close(); store.close(); },
    };
  } catch (error) {
    finance?.close();
    store.close();
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const configured = process.env.CHICKEN_EGG_ARTIFACT_KEY_BASE64;
  const instance = createReminderWorker(process.env.DATA_DIR || ".local-orca", undefined, {
    artifactKey: configured ? Buffer.from(configured, "base64") : undefined,
    accountingEnabled: process.env.CHICKEN_EGG_ASYNC_SURE === "1",
    sureConfig: { origin: process.env.SURE_BASE_URL, encryptionKey: process.env.SURE_CREDENTIAL_KEY_BASE64,
      writeEnabled: process.env.SURE_WRITE_ENABLED === "1" },
  });
  const stop = runMandatePolling(instance.worker, console, instance.artifacts);
  const stopAccounting = instance.accounting.enabled ? runAccountingPolling(instance.accounting) : undefined;
  const stopExternal = instance.externalNotifications.enabled ? runExternalPolling(instance.externalNotifications) : undefined;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, async () => { stop(); await Promise.all([stopAccounting?.(), stopExternal?.()]); instance.close(); });
  }
  console.log("家庭服务 Worker 已启动");
}
