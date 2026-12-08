# 小鸡下蛋 ORCA

《小鸡下蛋》是一款家庭财务养成游戏。用同一笔工资过两次同一个月，保住你真正在意的一件事，再把自己愿意做的改动带回现实。现实鸡舍用有出处的本金和净收益展示你的进展。

首次打开可在空白账本与模拟练习之间选择。模拟分支可以重生、回看和对比，带回真实工作台预览后只能生成一项待办。另一张实付草稿由本人核对后才形成账务回执。

## 本地运行

使用 Node.js 24 和 Python 3，无需安装 npm 依赖。

```bash
git clone https://github.com/geniusdapeng-collab/chicken-egg-orca.git
cd chicken-egg-orca
node src/product-server.mjs
```

打开 [小鸡赶集](http://127.0.0.1:4280/) 或 [真实工作台](http://127.0.0.1:4280/finance)。本机可用合成邮箱建立测试账户，选择愿望、记一笔、查看日历及签发站内定期委托。账本数据保存在项目目录的 `.local-orca/`，可用 `DATA_DIR` 指向自己的测试目录。关闭浏览器不会停止产品进程中的提醒检查。

在「小鸡赶集」点「开始模拟演练」后才建立游戏存档。练习可使用 15 万游戏币，先听小鸡问「你到底在买什么」，再按对话确认领款和分账。可以逛十四张场景卡，试买、替代、延后或给愿望留钱。确认长期意愿时可进入生活预演所，排七天小实验、看三幕预演，再回原摊作决定。对话和小票可从图册回看或导出。模拟资金使用独立账本。

[旧版赶集与首周小院](http://127.0.0.1:4280/market)继续从原设备存档恢复。每轮有 ¥150 游戏币，买下或换一件可攒摊印，继续铺草窝、立木牌和读图册。[故事模式](http://127.0.0.1:4280/?mode=story)可打开原有发薪地图及田埂小集。 [原有消费场景演练](docs/CONSUMER-PRACTICE.md)

本机默认用内置小鸡短句。需要在 H5 真实验证 DeepSeek 时，由测试进程安全注入自己的 `DEEPSEEK_API_KEY`，并设置 `CHICKEN_EGG_RITUAL_MODEL_APPROVED=1` 和 `CHICKEN_EGG_RITUAL_MODEL_ATTEMPTS`（1–32）。在页面「设置与入口」同意发送本轮自由表达后才会请求。服务端只在本机入口启用模型，单次回复有字节、时间和用量上界，遇到未确认结果会停止继续请求。没有模型时仍可玩完。

游戏试玩可单独运行 `node src/demo-server.mjs`（默认 4281），命令行可运行 `node src/cli.mjs`。试玩可以完成四章，查看分支差额、养模拟小鸡和对照留蛋／孵化。可在页顶调整动效和游戏音效。测试与演示使用虚构财务数据。

本机验证运行 `node --test` 和 `python3 validation/ledger_cases.py`。

[ORCA 改造方案](docs/ORCA.md) · [微信小程序开发预览](miniprogram/README.md)

## 项目进度

| 阶段 | 交付 |
| --- | --- |
| W1–2 | 两条演练起点、固定版 Sure 契约、合成基准账例、清晰的双世界页面。 |
| W3–5 | F01 跨界四屏、真实待办与核账、记查账、14 天日历和照护直达。 |
| W6–8 | 本金、收益蛋、孵化、报告与站内回访，交付封测候选。 |
| 封测 | 两类成年家庭参与至少一个完整账期，核验真实财务行动及资金、权限与回执。 |

- [详细项目执行计划](docs/EXECUTION-PLAN.md) · [PRD 逐项交付追踪](docs/PRD-TRACEABILITY.md) · [运行和验收说明](docs/OPERATIONS.md) · [H5 插画和动效](docs/ILLUSTRATION.md)
- [产品开发索引](docs/PRODUCT.md)
- [GitHub 工单](https://github.com/geniusdapeng-collab/chicken-egg-orca/issues) · [里程碑](https://github.com/geniusdapeng-collab/chicken-egg-orca/milestones)
- [参与开发](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
