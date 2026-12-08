# 参与《小鸡下蛋》

1. 从[执行计划](docs/EXECUTION-PLAN.md)和 [Issues](https://github.com/geniusdapeng-collab/chicken-egg/issues)选择工单。在工单中认领范围并核对前置工作。
2. 在独立分支提交描述清楚的小改动，关联工单并列出测试回执。保持演练金额、真实账本和共享权限的单向边界。
3. 提交前运行 `node --test` 并用 `python3 validation/ledger_cases.py` 复算账例。改页面请同时走窄屏、桌面、键盘和低动效场景。
4. 账务、身份和资金归属改动在 PR 说明来源、权限、幂等、冲正与回退。变更合入后用提交号和测试回执关闭工单。
5. 公共提交和 Issue 使用合成数据。许可证和第三方素材的来源、许可或 attribution 随变更提交。

安全问题请通过[仓库安全页面](https://github.com/geniusdapeng-collab/chicken-egg/security)的私密报告入口提交。
