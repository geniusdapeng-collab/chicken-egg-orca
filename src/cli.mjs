import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { amount, cards, choose, compareRuns, rewind, startRun } from "./game.mjs";

const input = createInterface({ input: stdin, output: stdout });
const lines = input[Symbol.asyncIterator]();

async function select(entries, prompt) {
  for (const [index, entry] of entries.entries()) {
    console.log(`  ${index + 1}. ${entry.label}`);
  }
  for (;;) {
    stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done) return null;
    const result = value.trim();
    const index = Number(result) - 1;
    if (Number.isInteger(index) && entries[index]) return entries[index].id;
    console.log("请输入上面的选项编号。");
  }
}

function show(run) {
  for (const entry of run.timeline) {
    const why = entry.outcome === "shortfall" ? "（未扣款）" : "";
    const delta = entry.deltaMinor > 0 ? `+${amount(entry.deltaMinor)}` : amount(entry.deltaMinor);
    console.log(`  ${entry.day}  ${entry.choiceLabel ?? entry.label}  ${delta}  余 ${amount(entry.balanceMinor)}${why}`);
  }
  if (run.shortfall) {
    console.log(`${run.shortfall.day}应付 ${amount(run.shortfall.dueMinor)}，缺 ${amount(run.shortfall.missingMinor)}。`);
  }
}

try {
  console.log("小鸡下蛋｜平行世界试玩");
  const cardId = await select(cards.map(({ id, title, audience }) => ({ id, label: `${title} · ${audience}` })), "选择关卡：");
  let run = cardId ? startRun(cardId) : null;
  let original = null;
  let branchNumber = 1;
  while (run) {
    while (run.nextChoice) {
      const { day, id, label, options } = run.nextChoice;
      console.log(`\n平行世界 · 第 ${branchNumber} 局 · ${day} · 手里还有 ${amount(run.balanceMinor)}`);
      console.log(label);
      const decision = await select(options, "你的决定：");
      if (!decision) break;
      run = choose(run, id, decision);
    }
    if (run.nextChoice) break;
    const title = run.status === "shortfall" ? "到期缺口" : run.balanceMinor ? "还有结余" : "月光结局";
    console.log(`\n平行世界 · 第 ${branchNumber} 局 · ${title}  ${amount(run.balanceMinor)}`);
    show(run);
    if (original) {
      const { differenceMinor, changes } = compareRuns(original, run);
      console.log(`相对第 1 局的结余变化 ${amount(differenceMinor)}`);
      for (const change of changes) console.log(`  ${change.label}  ${amount(change.differenceMinor)}`);
    }
    original ??= run;
    console.log("\n回到一个决定之前，可从同一组外部事件再过一遍。");
    const where = await select([
      ...run.timeline.filter((entry) => entry.choiceId).map((entry) => ({ id: entry.id, label: `回到${entry.day}的决定：“${entry.label}”` })),
      { id: "quit", label: "结束试玩" },
    ], "接下来：");
    if (!where || where === "quit") break;
    run = rewind(run, where);
    branchNumber += 1;
  }
} finally {
  input.close();
}
