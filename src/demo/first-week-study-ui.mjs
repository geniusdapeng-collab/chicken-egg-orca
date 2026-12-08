export function studyPanel(study, { onConsent, onExpose, onAnswer } = {}) {
  const shell = document.createElement("details");
  shell.className = "week-study";
  shell.dataset.weekStudy = "";
  const summary = document.createElement("summary");
  summary.textContent = "自愿参加试玩观察";
  const content = document.createElement("div");
  function text(copy) {
    const element = document.createElement("p");
    element.textContent = copy;
    return element;
  }
  const control = (copy, operation) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = copy;
    button.addEventListener("click", operation);
    return button;
  };
  const result = text("");
  result.setAttribute("role", "status");
  shell.append(summary, content, result);
  function draw() {
    const data = study.read();
    content.replaceChildren(text("这台设备可自愿记录试玩阶段和操作类别。记录保存在本机，你决定是否导出和交给测试人员。"));
    if (!data) {
      content.append(control("同意在本机记录", () => {
        if (!study.enable()) { result.textContent = "本机暂时无法保存试点记录。"; return; }
        draw();
        result.textContent = "已同意记录本次之后的操作。";
        onConsent?.();
      }));
      return;
    }
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(control("导出匿名试玩记录", () => {
      const data = study.read();
      if (!data) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const download = document.createElement("a");
      download.href = url;
      download.download = "小鸡下蛋-匿名首周试玩.json";
      download.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }), control("退出并清除记录", () => {
      if (study.revoke()) {
        draw();
        result.textContent = "已清除本机试玩记录。";
      } else result.textContent = "本机无法清除，请重试。";
    }));
    content.append(actions);
  }
  function concept() {
    const pane = document.createElement("details");
    pane.className = "week-concept";
    pane.dataset.weekConcept = "";
    const title = document.createElement("summary");
    title.textContent = "试想一下 · 相框和额外故事";
    const group = document.createElement("div");
    group.className = "actions";
    pane.append(title, text("这是一道意愿题。假设可以自愿用 15 秒视频换一个备用相框，你会怎么选？也可以表达对额外故事的兴趣。"), group);
    const report = text("");
    report.setAttribute("role", "status");
    pane.append(report);
    const refresh = () => {
      const answered = study.answered();
      group.hidden = answered || !study.read();
      report.textContent = answered ? "今天的选择已记录。" : !study.read() ? "开启自愿试玩记录后即可作答。" : "";
      if (pane.open && !group.hidden) onExpose?.();
    };
    for (const [id, label] of [["video", "愿意看视频换相框"], ["decline", "跳过，照常玩"], ["stories", "想先了解额外故事"]]) {
      group.append(control(label, () => { if (!study.answered() && study.read()) onAnswer?.(id); refresh(); }));
    }
    pane.addEventListener("toggle", refresh);
    refresh();
    return pane;
  }
  draw();
  return { panel: shell, concept, draw };
}
