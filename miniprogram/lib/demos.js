module.exports = {
  Y01: {
    title: "外套券", intro: "发薪 6,000 元。同一场演出照去，试试改掉一个消费决定。",
    outcomes: [
      { id: "original", title: "原局：接下 900 元外套券", amountMinor: 0, note: "房租和生活费都照付，演出如期，月底月光。" },
      { id: "coat", title: "只改外套：把券放回去", amountMinor: 90000, note: "原局花在外套上的 900 元留在模拟钱包里。" },
      { id: "three", title: "再换加点和凑单", amountMinor: 136000, note: "三处差额是 180、280、900 元，演出仍保留。" },
    ],
  },
  F01: {
    title: "接龙课包", intro: "周一有 4,200 元，12 次包课实际能到 8 次。周五交房租，周六留生活费。",
    outcomes: [
      { id: "pack", title: "报整包 960 元", amountMinor: 44000, note: "周六应付 600 元缺 160。账单保留未付，未从 440 元扣款。" },
      { id: "trial", title: "先体验一次 100 元", amountMinor: 70000, note: "房租和周六基本生活费都能按计划付出。" },
      { id: "wait", title: "本周先不报", amountMinor: 80000, note: "房租和周六基本生活费都能按计划付出。" },
    ],
  },
};
