# 本地运行、集成和上线核对

## 运行机制

本地默认在回环地址启动应用。产品会话、通知与商业记录进入 `product.sqlite`，家庭账本领域进入 `finance.sqlite`，交易与确认使用 SQLite 事务。模拟的离线资源只包含可公开的卡包及代码。浏览器断网时遮蔽工作台，不保存当前真实账务的页面副本。同步实际数据衍生的试玩在服务器逐次校验账户授权。

| 环境变量 | 行为 |
| --- | --- |
| `DATA_DIR`、`PORT`、`HOST` | 默认 `.local-orca/`、4280、127.0.0.1。开发数据目录单独放置。 |
| `PUBLIC_ORIGIN` | HTTPS 公开来源。设置后会话使用 Secure cookie。反向代理负责 TLS 与受信任来源，默认禁止公开注册。 |
| `CHICKEN_EGG_INLINE_WORKER` | 本地默认随产品服务启动站内检查。设为 0 时使用独立的 `node src/worker.mjs`，两者指向同一 `DATA_DIR`。 |
| `CHICKEN_EGG_PILOT_ENABLED`、`CHICKEN_EGG_PILOT_KEY`、`CHICKEN_EGG_PILOT_ANALYSTS` | 试点默认关闭。开启后仍需参与者明确同意。公开来源配置独立随机密钥，分析员以受控的本人账号 ID 逗号分隔。按批次保管并保持密钥稳定。 |
| `CHICKEN_EGG_ALLOW_REGISTRATION` | 设为 1 可允许注册。实际运营先落实成人核验、服务说明、账户恢复、注册入口安全和审计。 |
| `SURE_BASE_URL`、`SURE_CREDENTIAL_KEY_BASE64` | 固定的已授权 Sure origin 和 32 字节密码学随机加密密钥，逐成员连接。设置后仍需在设置里核实本人凭证。 |
| `SURE_WRITE_ENABLED` | 默认为关闭。隔离实例上验证实际认证、账户权限、幂等回读、并发、余额水位后，才为该实例开启。 |
| `CHICKEN_EGG_ASYNC_SURE` | 设为 1 使用后台确认。须同时配置已批准的 Sure 连接和写入权限。原任务在关闭派发后仍可读。 |
| `CHICKEN_EGG_ARTIFACT_KEY_BASE64` | 独立 32 字节随机密钥。配置后开放本人同意的原件暂存，服务和独立 Worker 使用同一密钥。下载需当前会话及短时凭证。 |
| `CHICKEN_EGG_PUBLIC_FACTS_FILE` | 可选的经人工复核 JSON 目录，包含 `products`、`sources`、`facts`。未配置时无公开型号可查，现金试算可用。接入外部查询还须通过实例显式注入批准的查询端与原文验证端。 |
| `DEEPSEEK_MEDIA_APPROVED`、`DEEPSEEK_API_KEY` | 默认由本人在对话中核对附件文字。服务启用识别后，仍须本人对单份材料授权并核对识别结果。默认每名成员每天 6 次尝试，保留结果未知的原编号。 |
| `CHICKEN_EGG_TEXT_APPROVED`、`CHICKEN_EGG_TEXT_ATTEMPTS_PER_HOUSEHOLD`、`DEEPSEEK_API_KEY` | 默认为关闭。已批准供应商、费用和数据处理后，设 `CHICKEN_EGG_TEXT_APPROVED=1` 并配置家庭每日最多尝试次数。用户逐轮同意后，低置信的单条原话才可发给模型。额度独立于媒体识别，按上海业务日计算。候选只建议读什么，由本人选择后交给现有账务工具。 |
| `CHICKEN_EGG_SHOP_MENTOR_APPROVED`、`CHICKEN_EGG_SHOP_MENTOR_ATTEMPTS`、`DEEPSEEK_API_KEY` | 田埂小集的角色解读默认关闭。获准的回环测试实例可以设为 1，并设置 1 至 12 次试验额度。每个数据目录单独计数，手动发问才启动单次请求。来自关卡的合成问题只用于选择已核对的对白。密钥仅注入进程环境。 |
| `COMMERCE_FIXTURE_ENABLED`、`COMMERCE_FIXTURE_SECRET` | 合成商业闭环。只能在本机演练配置启用。测试不使用支付网络与真实资金。 |

默认启动脚本不启用付款、外部通知、市场事件源、机构合作或公开应用入驻。 站外提醒还需要获准的发送端、可信的本人订阅绑定和撤回入口。产品服务与独立 Worker 支持注入外部通知配置。默认服务没有外发权限。同一事项可分别显示站内处理和站外受理状态。商业代码接受由运行环境提供的批准方案、版本化报价和提供方签名契约。每个真实渠道须完成对应凭证和契约验收后，在应用组装时用受控配置传入。

## 关键接口与失效状态

| 操作 | 接口 | 成功证据与恢复 |
| --- | --- | --- |
| 本人进入和选择账户 | `/v1/auth/session`、`/v1/home`、`/v1/account-grants` | 可见范围按当前成员和账户授予判定。撤回后旧预览、游戏衍生数据、导出和报告接口重新校验。 |
| 家庭管家对话 | `/v1/conversations/active` 与 `/v1/conversations/:id/turns` | 原轮次支持按客户端编号重试或游标续读。一个任务可交给多个岗位，针对缺项继续同一件事，历史账卡回读时校验当前授权。真实入账仍由冻结草稿及本人点击确认。 |
| 演练带回 | `/v1/bridge-previews` 与同资源确认 | 记录预览号和来源。旧金额或授权变化要求重新预览，同一意图幂等确认。 |
| 集市角色解读 | `GET /v1/game/shop-mentor` 与同路径 `POST` | 本机返回能力状态。发问包含关卡、固定问题及操作编号。成功响应保存模型、供应商回执和 token 用量。未启用、预算用完或连接失败时可读预置对白，未知用量冻结此目录后续真实调用。 |
| 核实入账 | `/v1/drafts/:id/confirm` | 本地确认返回回执。启用异步 Sure 时先回原任务和 202，经账户授权、原地址、租约及逐笔详情核验才形成回执。原账交易已核和余额已校准分别显示。 |
| 站内提醒 | `/v1/mandates`、`/v1/inbox`、`/v1/reminder-preferences` | 同一到期或回访事项合并授权。晚到的已读回执不能覆盖办结。偏好按本人、用途和上海时区生效。 |
| 站外回执 | `/v1/notifications/:id/external` | 渠道待派发、受理、拒绝和结果未知分别回读。重复工作进程不重发，响应未知后保留原编号。 |
| 账单和余额 | `/v1/intakes`、`/v1/accounts/:id/balance-calibrations` | 支持 CSV、TSV 和已结算 JSON，单份 25 MB、最多 2,500 行。已结算 JSON 可带 `category_id`。预览及匹配不写正式账。所选流水按每批最多 100 行生成草稿，同一预览可以继续核对。余额依据保留测量日、时刻及已覆盖凭证。 |
| 账单分析 | `GET /v1/insights`、`GET /v1/insights/transactions` | 读取本人获准用于报告的已核实流水，呈现收支趋势、收支分类和近期流水。选分类、收支方向或时段后，按相同权限读取当期匹配的流水，每页最多 20 笔，账本变化后可重新读取。 |
| 原件暂存 | `/v1/artifacts`、`/v1/artifacts/:id/download-token`、`/v1/artifacts/:id/download` | 选留原件时加密保存。下载带 `X-Artifact-Token`，签发和下载两次校验权限。删除与过期保留最小状态，不清除已核实账务。 |
| 购前查证 | `/v1/public-product-evidence/options`、`/v1/public-product-evidence/lookup` | 只接明确的型号编号、适用地区和主题。查证不受理用户账务说明、金额、账户或链接。 |
| 报告与隐私 | `/v1/reports/:id`、`/v1/exports/:id/download`、`/v1/privacy/erasure-requests/:id` | 报告与 10 分钟导出重新核对授权，删除回执分开列出当前数据与历史备份。 |
| 受控岗位 | `/v1/tasks/dispatch`、`/v1/tasks/:id/events?after=` | 冻结相对日期，按当前范围读取，输出待核对或已完成步骤。读写权限仍由真实工作台控制。 |
| 订阅与机构 | `/v1/offers`、`/v1/orders`、`/v1/entitlements` | 订单状态由签名回调核对。报价版本、金额和退款上限不一致时拒绝处理。 |

## 本机容量与恢复

有获准的 Sure 实例时，连接由成员验证凭证，绑定取得账户现金余额快照。启用确认写入后，适配器逐笔写入并读回上游回执，余额校准另行核对。工作台的账单分析、现金日历和投资收益由《小鸡下蛋》按本地账本计算。现有适配范围为账户和逐笔交易，Sure 原生报表、历史流水和持仓同步未接入。

```bash
node --test
python3 validation/ledger_cases.py
node scripts/synthetic-load.mjs --households=1000 --sessions=20 --rate=10 --seconds=10
node scripts/data-snapshot.mjs backup /absolute/source /absolute/new-backup --source-stopped
node scripts/data-snapshot.mjs restore /absolute/new-backup /absolute/new-restore
```

备份前停止共用源目录的产品服务和工人。脚本把通过完整性检查和散列验证的两库组合写到独立的新目录。先启动恢复副本核对会话、余额和同一付款回执；生产还须对齐删除义务、两库与下游账本的对账状态。本机容量演练使用合成工作负载，真实云端延迟和月度指标仍按生产观测。

## 封测候选核对顺序

1. 逐项运行 [PRD 追踪表](PRD-TRACEABILITY.md) 的合成测试和浏览器。保留候选 SHA、测试环境、构建和回执。
2. 在单独的获准 Sure 实例逐笔核对正式读写、超时恢复、共享撤回、原件范围和历史余额，核对运营主体的数据处理和服务说明。
3. 回执关联到一份独立数据备份，执行恢复、重启和至少实际 48 小时站内提醒演练，测准入阈值并单独列出观测窗口。
4. 由招募及授权人员建立 20–30 户封测，观察完整账期。记录达到截止、分母、放弃或暂停的真实结果。
5. 付费、发布应用、外部推送、公开行情和金融伙伴逐个开通与验收，保留渠道批准、签名回执、撤回和停止入口。依赖生产权限的步骤在本地点测的结果标作合成。

Sure 适配依据[固定快照的官方交易 API 文档](https://github.com/we-promise/sure/blob/89caf7317398ebf1cc21b75649dcacfdeeb5c857/docs/api/transactions.md)。本机持久层使用 [Node.js SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)。外部媒体识别采用 [DeepSeek OCR](https://api-docs.deepseek.com/api/ocr/) 和 [ASR](https://api-docs.deepseek.com/api/asr/)。文字候选依据 [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) 和 [JSON Output](https://api-docs.deepseek.com/guides/json_mode/)。

首次访问首页只读进度。模拟开局使用 `POST /v1/game/ritual`，同一回合重试需沿用同一个 UUID v4 格式的 `Idempotency-Key`。
