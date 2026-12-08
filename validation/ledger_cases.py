"""Run the PRD reference arithmetic. No dependencies, service, network, or real accounts."""
from copy import deepcopy
from dataclasses import dataclass, field


@dataclass
class Ledger:
    cash: int
    posted: dict = field(default_factory=dict)

    def book(self, receipt, delta):
        if receipt in self.posted:
            if self.posted[receipt] != delta:
                raise ValueError("same receipt has different facts")
            return
        self.posted[receipt] = delta
        self.cash += delta


def balances(opening, movements):
    days = []
    remaining = opening
    for value in movements:
        remaining += value
        days.append(remaining)
    return days


def simulation_payment(known_cash, due, necessary):
    if known_cash is None:
        return "资料待补", None
    if known_cash >= due:
        return "已付", known_cash - due
    if necessary:
        return "分支终止", due - known_cash
    return "可跳过", known_cash


def interval_gain(opening, closing, external_inflows, external_outflows):
    return closing - opening - (sum(external_inflows) - sum(external_outflows))


@dataclass
class Egg:
    net_received: int
    allocations: dict = field(default_factory=dict)
    reversed_at_source: bool = False

    def hatch(self, posting, value):
        if self.reversed_at_source or value <= 0:
            raise ValueError("inactive source or invalid allocation")
        if posting in self.allocations:
            if self.allocations[posting] != value:
                raise ValueError("allocation conflict")
            return
        if value > self.available():
            raise ValueError("allocation exceeds available earnings")
        self.allocations[posting] = value

    def invested(self):
        return 0 if self.reversed_at_source else sum(self.allocations.values())

    def available(self):
        return 0 if self.reversed_at_source else self.net_received - self.invested()


def verified_eggs(events):
    eligible = {"净利息", "净现金分红"}
    by_source = {}
    for receipt, day, kind, state, amount in events:
        if kind in eligible and state == "已到账" and amount > 0:
            by_source[receipt] = (day, amount)
    return by_source


def fmt(values):
    return "／".join("未知" if v is None else str(v) for v in values)


def run():
    rows = []

    def verify(title, setup, labels, expected, actual):
        case_id = f"B{len(rows) + 1:02}"
        if actual != expected:
            raise AssertionError(f"{case_id} {title}: expected {expected!r}, got {actual!r}")
        if len(labels.split("／")) != len(actual):
            raise AssertionError(f"{case_id} table headers disagree with measured fields")
        rows.append((case_id, f"**{title}**　{setup}", labels, fmt(expected), fmt(actual)))

    # B01 – source ID, amount conflict, and same-price transactions.
    ledger = Ledger(100_000)
    draft_cash = ledger.cash
    ledger.book("菜场-A", -8_650)
    ledger.book("菜场-A", -8_650)
    after_retry = ledger.cash
    try:
        ledger.book("菜场-A", -8_600)
    except ValueError:
        conflict = "拒绝"
    else:
        conflict = "接受"
    ledger.book("菜场-B", -8_650)
    verify("同源重导与同额两笔", "初始 1,000 元，草稿不扣。确认 86.50 元后重复导入，复用原号改成 86 元，再导入另一张独立同额收据。",
           "草稿时余额／重导后余额／冲突／最终余额／笔数", (100_000, 91_350, "拒绝", 82_700, 2),
           (draft_cash, after_retry, conflict, ledger.cash, len(ledger.posted)))

    # B02 – card purchases affect expense and liability. Repayment affects cash and liability.
    bank, liability, expense = 200_000, 0, 0
    card_purchase = 30_000
    liability += card_purchase
    expense += card_purchase
    repayment = 20_000
    bank -= repayment
    liability -= repayment
    verify("刷卡和部分还款", "银行有 2,000 元，信用卡买 300 元，再用银行还 200 元。",
           "消费／银行现金／剩余欠款", (30_000, 180_000, 10_000), (expense, bank, liability))

    accounts = {"共享日用": 100_000, "共享目标": 0, "仅本人": 70_000}
    accounts["共享日用"] -= 30_000
    accounts["共享目标"] += 30_000
    visible_cash = sum(accounts[k] for k in ("共享日用", "共享目标"))
    verify("范围内转账与私账", "共享日用 1,000 元向共享目标转 300 元，另有 700 元私账。分别计算共享合计和获准的本人总额。",
           "共享日用／共享目标／共享合计／本人总额", (70_000, 30_000, 100_000, 170_000),
           (accounts["共享日用"], accounts["共享目标"], visible_cash, sum(accounts.values())))

    before_salary = balances(820_000, [-500_000, -250_000, -50_000])[-1]
    early = before_salary - 150_000
    late_purchase = balances(before_salary, [600_000, -150_000])[-1]
    funded_status, after_skip = simulation_payment(before_salary, 150_000, necessary=False)
    verify("购前试算与可选购买", "8,200 元先付房租 5,000、还卡 2,500、生活费估计 500。比较 9 日买 1,500、工资 6,000 到后 11 日买、工资晚到及模拟中钱不足选择跳过。",
           "9日基线／9日买预计／到账后买预计／工资迟到11日买预计／可选分支／跳过后余",
           (20_000, -130_000, 470_000, -130_000, "可跳过", 20_000),
           (before_salary, early, late_purchase, balances(before_salary, [-150_000, 600_000])[0], funded_status, after_skip))

    early_debit = balances(10_000, [-30_000, 50_000])
    early_credit = balances(10_000, [50_000, -30_000])
    missing, gap = simulation_payment(None, 30_000, necessary=True)
    verify("同日时序与余额未知", "期初 100 元，同日入 500、必付 300；分别先扣和先入，再删去期初余额。最低点含期初。",
           "先扣最低／先入最低／两路日末／缺资料状态／可判缺口",
           (-20_000, 10_000, 30_000, "资料待补", None),
           (min([10_000] + early_debit), min([10_000] + early_credit), early_debit[-1] if early_debit[-1] == early_credit[-1] else None, missing, gap))

    fixed = 240_000 + 150_000 + 48_000
    original = 600_000 - fixed - 15 * 2_000 - 42_000 - 90_000
    new_plan = 600_000 - fixed - 6 * 2_000 - 14_000
    verify("重生与反事实归因", "6,000 元发薪月，保留房租、生活费和演出。原路买外套、只放回外套、回月初再改加点与凑单。",
           "原余额／只改外套／三项调整／少加点／少凑单／未买外套",
           (0, 90_000, 136_000, 18_000, 28_000, 90_000),
           (original, original + 90_000, new_plan, (15 - 6) * 2_000, 42_000 - 14_000, 90_000))

    def course_route(price):
        return balances(420_000, [-price, -280_000, -60_000])
    full, one, skip = (course_route(price) for price in (96_000, 10_000, 0))
    result, required_gap = simulation_payment(full[1], 60_000, necessary=True)
    verify("课包与必付缺口", "周一余 4,200 元；整包 960、体验 100 或不报；周五付租 2,800、周六必付 600，整包只有 8 次能去。",
           "整包每可到课次／周五余／周六状态／周六缺／体验余／不报余",
           (12_000, 44_000, "分支终止", 16_000, 70_000, 80_000),
           (96_000 // 8, full[1], result, required_gap, one[-1], skip[-1]))

    real = Ledger(420_000)
    for _ in range(10):
        branch = deepcopy(real)
        branch.book("模拟体验", -10_000)
        if branch.cash != 410_000:
            raise AssertionError("branch replay did not start from the same snapshot")
    plans = set()
    preview = ("计划体验", 10_000)
    after_replay, count_preview = real.cash, len(plans)
    for _ in range(2):
        plans.add(("本人", preview, "同一移交键"))
    after_plan = real.cash
    real.book("真实收据-1", -10_000)
    real.book("真实收据-1", -10_000)
    verify("十次复活与桥接", "以 4,200 元真账副本重玩 10 次，关预览，再双次确认同一计划，真实支付 100 元并重导同收据。",
           "重玩后真余／预览待办数／确认待办数／计划后真余／入账后真余／真实笔数",
           (420_000, 0, 1, 420_000, 410_000, 1),
           (after_replay, count_preview, len(plans), after_plan, real.cash, len(real.posted)))

    def care(near_days):
        far_days = 3 - near_days
        return 8_000 * near_days + 5_000 * far_days, 20 * near_days + 60 * far_days
    far, mixed, near = (care(days) for days in (0, 1, 3))
    verify("照护时间和现金", "三天预算 300 元；远点每天 50 元／60 分钟，近点 80 元／20 分钟。分别排三天近及一天近。",
           "全近花费／比全远多花／少走分钟／混合花费／混合分钟／全近余",
           (24_000, 9_000, 120, 18_000, 140, 6_000),
           (near[0], near[0] - far[0], far[1] - near[1], mixed[0], mixed[1], 30_000 - near[0]))

    reserve = Ledger(50_000)
    reserve.book("照护支出", -26_000)
    at_visit = reserve.cash
    pending = reserve.cash
    reserve.book("报销到账", 12_000)
    medical_eggs = verified_eggs([("报销", 8, "报销", "已到账", 12_000)])
    verify("照护支出与到账报销", "500 元预留中实际付 260；120 元报销待到不计，到账后关联原支出。",
           "付后余／报销待到时余／到账后余／净自付／蛋数",
           (24_000, 24_000, 36_000, 14_000, 0),
           (at_visit, pending, reserve.cash, 50_000 - reserve.cash, len(medical_eggs)))

    # The same verified money can change where it is kept without a second allocation.
    goal = Ledger(0)
    goal.book("留存份额20", 2_000)
    goal.book("留存份额20", 2_000)
    goal.book("其他核实份额280", 28_000)
    before_withdrawal = goal.cash
    goal.book("取回100", -10_000)
    verify("同源留存与取回", "先单留 20 元，后凭同一份额转入专户；另留 280 元，再取回 100 元。目标 1,200 元。",
           "取回前本金／取回后本金／距目标差额", (30_000, 20_000, 100_000),
           (before_withdrawal, goal.cash, 120_000 - goal.cash))

    event_list = [
        ("I1", 3, "净利息", "已到账", 150), ("I2", 3, "净现金分红", "已到账", 50),
        ("I1", 3, "净利息", "已到账", 150), ("W", 5, "工资", "已到账", 500_000),
        ("R", 6, "退款", "已到账", 500), ("F", 7, "浮盈", "估值", 1_000),
        ("P", 9, "还本", "已到账", 100_000), ("E", 10, "净利息", "待收", 200)]
    eggs = verified_eggs(event_list)
    verify("收益蛋的来源", "同日净息 1.50 元和净分红 0.50 元，重导第一笔；再给工资、退款、浮盈、还本和待收利息。",
           "蛋数／下蛋日数／蛋总额／下周新增枚数", (2, 1, 200, 0),
           (len(eggs), len({day for day, _ in eggs.values()}), sum(v for _, v in eggs.values()),
            len(verified_eggs([e for e in event_list if e[1] > 7]))))

    egg = Egg(200)
    egg.hatch("分次A", 60)
    egg.hatch("分次A", 60)
    first_left = egg.available()
    try:
        egg.hatch("超额", 141)
    except ValueError:
        excess = "拒绝"
    else:
        excess = "接受"
    egg.hatch("分次B", 140)
    automatic = Egg(200)
    automatic.hatch("自动结转", 200)
    automatic.hatch("自动结转", 200)
    verify("部分与自动孵化", "本金 300 元，净息 2 元。先孵 0.60 并重试，超额多孵 0.01，再孵剩余；另测同一自动结转重导。",
           "首孵后可用／超额处理／累计孵／待分配／总额／自动结转次数",
           (140, "拒绝", 200, 0, 30_200, 1),
           (first_left, excess, egg.invested(), egg.available(), 30_000 + egg.invested() + egg.available(), len(automatic.allocations)))

    disputed = Egg(200)
    disputed.hatch("原分配", 200)
    recent_postings = Ledger(0)
    recent_postings.book("独立实际投入", -200)
    disputed.reversed_at_source = True
    verify("孵化后的利息冲正", "2 元利息全孵后来源冲正。独立实际投入回执仍在，等待重新确认来源。",
           "有效孵入／可分配／独立投入笔数／保留投入现金变动", (0, 0, 1, -200),
           (disputed.invested(), disputed.available(), len(recent_postings.posted), recent_postings.cash))

    verify("净入金与期间收益", "期初 20,000 元、入金 5,000、期末 25,600；另测同期另有范围外分红 200。再算 2,000 加 500 后月末 2,540 或 2,450。",
           "无流出收益／有分红流出收益／小额盈／小额亏",
           (60_000, 80_000, 4_000, -5_000),
           (interval_gain(2_000_000, 2_560_000, [500_000], []), interval_gain(2_000_000, 2_560_000, [500_000], [20_000]),
            interval_gain(200_000, 254_000, [50_000], []), interval_gain(200_000, 245_000, [50_000], [])))

    ends = [100_000 + 4_000 - fee for fee in (500, 1_500)]
    gains = [interval_gain(100_000, end, [], []) for end in ends]
    verify("已扣费用", "期初 1,000 元，毛收益 40，两张月结单已分别扣费 5／15 元。用期末资产算净收益。",
           "甲期末／乙期末／甲净收益／乙净收益／相差", (103_500, 102_500, 3_500, 2_500, 1_000),
           (*ends, *gains, gains[0] - gains[1]))

    def two_rounds(reinvest, second_rate_pct):
        initial = 100_000
        first_gain = initial // 100
        capital = initial + (first_gain if reinvest else 0)
        basket = 0 if reinvest else first_gain
        return capital + basket + capital * second_rate_pct // 100
    verify("模拟复利与下跌", "模拟本金 1,000 元，第一轮 +1%；甲留蛋、乙再投。第二轮分别改为 +1% 或 −1%。",
           "上涨甲／上涨乙／下跌甲／下跌乙", (102_000, 102_010, 100_000, 99_990),
           tuple(two_rounds(reinvest, rate) for rate in (1, -1) for reinvest in (False, True)))

    def ticket(cash, locked, day):
        liquid = cash + (locked if day >= 90 else 0)
        return liquid, max(0, 60_000 - liquid)
    first_cash, first_gap = ticket(40_000, 60_000, 30)
    second_cash, second_gap = ticket(60_000, 40_000, 30)
    mature, _ = ticket(40_000, 60_000, 90)
    verify("总额与可支用", "模拟 1,000 元，第 30 天买 600 元车票；锁 600 或 400 到第 90 天，不可提前取。",
           "首案可用／首案缺口／次案缺口／次案付后可用／首案到期可用",
           (40_000, 20_000, 0, 0, 100_000), (first_cash, first_gap, second_gap, second_cash - 60_000, mature))

    awarded, processed, today = {"保存": 10, "复盘": 15}, set(), {1: 45, 2: 0}
    def award(day, decision, stage, world="真实"):
        key = (decision, stage)
        if world != "真实" or key in processed:
            return 0
        amount = min(awarded[stage], 50 - today[day])
        today[day] += amount
        processed.add(key)
        return amount
    increments = (award(1, "a", "复盘"), award(1, "b", "复盘"), award(2, "b", "复盘"),
                  award(2, "c", "保存", "模拟"), award(2, "照买", "保存") + award(2, "照买", "复盘"),
                  award(2, "延后", "保存") + award(2, "延后", "复盘"))
    verify("积分上限与公平", "当日已有 45 分，先后核两次不同决定，次日重试第二件。再跑模拟保存、真实照买与延期两阶段。",
           "首发分／次发分／跨日补领分／模拟分／照买分／延期分",
           (5, 0, 0, 0, 25, 25), increments)

    stock, week_use, pack = 6, 18, 24
    one_cost, bulk_cost = 6_000, 14_400
    purchase_records = [("报价", one_cost), ("报价", bulk_cost), ("用量", week_use)]
    retained_for_goal = sum(value for kind, value in purchase_records if kind == "已核实留款")
    verify("报价便宜与实际占款", "已有 6 片、本周用 18、每箱 24；一箱 60 元或三箱 144 元。本周无退货、无实际留款。",
           "一箱期末片数／三箱期末片数／多占现金／每箱报价少／已核实留款",
           (12, 60, 8_400, 1_200, 0),
           (stock + pack - week_use, stock + 3 * pack - week_use, bulk_cost - one_cost, one_cost - bulk_cost // 3, retained_for_goal))

    if len(rows) != 20:
        raise AssertionError("expected exactly 20 cases")
    print("### 二十条基准账例（B01–B20）")
    print()
    print("以 MRD V2.2 和配套游戏策划案为口径，用纯 Python 独立复算。**预期与实算两列中的金额均为人民币分**，笔数、枚数、分钟、片数和积分在指标栏单列。预期为固定业务断言，实算值由整数分运算或本地状态回放产生。")
    print()
    print("| 编号 | 前置与操作 | 指标顺序 | 预期 | 本次实算 |")
    print("| --- | --- | --- | --- | --- |")
    for row in rows:
        print("| " + " | ".join(row) + " |")
    print()
    print("结果〔B，设计机检〕：20／20 通过。入账、去重、跨世界隔离和冲正均在独立内存模型中回放；生产端点、持久化、权限对抗、真正并发、真实入账与外部通知仍待端到端验收。")

if __name__ == "__main__":
    run()
