import { add, advance, businessDate } from "./common.mjs";

export function byMonday(day) {
  const date = businessDate(day);
  const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
  return advance(day, -((dayOfWeek + 6) % 7));
}

export function evaluateProgress(state, actor, day, canViewEgg) {
  const rewards = state.rewards.filter((row) => row.actor === actor);
  const active = rewards.filter((row) => !row.reversalReason);
  const planStages = new Map();
  for (const row of active) {
    if (!planStages.has(row.planId)) planStages.set(row.planId, new Set());
    planStages.get(row.planId).add(row.stage);
  }
  const days = new Set(active.filter((row) => row.stage === "reviewed").map((row) => row.date));
  const weeks = new Map();
  for (const day of days) {
    const week = byMonday(day);
    weeks.set(week, (weeks.get(week) ?? 0) + 1);
  }
  const awards = new Set();
  const titles = [null];
  if ([...planStages.values()].some((stages) => stages.has("saved") && stages.has("reviewed"))) {
    awards.add("一笔明白账");
    titles.push("护窝新手");
  }
  if (weeks.size >= 4) {
    awards.add("四周有数");
    titles.push("鸡舍大管家");
  }
  const layingDays = new Set(state.eggs
    .filter((row) => row.netMinor > row.correctedMinor && canViewEgg(row))
    .map(({ date }) => date));
  if (layingDays.size) awards.add("第一片蛋壳");
  let maxStreak = 0;
  let run = 0;
  let previous = null;
  for (const date of [...layingDays].toSorted()) {
    run = previous && advance(previous, 1) === date ? run + 1 : 1;
    maxStreak = Math.max(maxStreak, run);
    previous = date;
  }
  return {
    rewards, balancePoints: add(...rewards.map((row) => row.points - row.reversed)),
    todayPoints: add(...rewards.filter((row) => row.date === day).map((row) => row.points - row.reversed)),
    reviewDayCount: days.size, reviewWeekCount: weeks.size,
    currentWeekReviewDays: weeks.get(byMonday(day)) ?? 0,
    bestWeekReviewDays: Math.max(0, ...weeks.values()), badges: [...awards], medals: [...awards],
    eligibleTitles: titles, layingDays: [...layingDays].toSorted(), bestLayingStreakDays: maxStreak,
  };
}

export function weeklyScore(state, actor, monday) {
  const sunday = advance(monday, 6);
  const days = new Set(state.rewards.filter((row) => row.actor === actor && row.stage === "reviewed" &&
    !row.reversalReason && row.date >= monday && row.date <= sunday).map((row) => row.date));
  return Math.min(3, days.size);
}
