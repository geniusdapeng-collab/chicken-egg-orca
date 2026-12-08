function yuan(amount) {
  if (!Number.isSafeInteger(amount)) return "待补数据";
  const abs = Math.abs(amount);
  return (amount < 0 ? "−" : "") + "¥" + Math.floor(abs / 100) + "." + String(abs % 100).padStart(2, "0");
}

function enter(url) { wx.navigateTo({ url, fail() { wx.showToast({ title: "打开失败，请返回重试", icon: "none" }); } }); }
function auth() { return getApp().api.user; }
function errorText(error) {
  return error.status === 401 ? "登录已失效，返回首页重新登录" : (error.message || "操作暂不可用");
}

function resume(page) {
  page._activation = (page._activation || 0) + 1;
  page._hidden = false;
  page.setData({ busy: false, error: "" });
}

function conceal(page) {
  page._activation = (page._activation || 0) + 1;
  page._hidden = true;
}

function trigger(page, work) {
  if (page.data.busy) return Promise.resolve();
  const activation = page._activation;
  const isCurrent = () => !page._hidden && activation === page._activation;
  page.setData({ busy: true, error: "" });
  return Promise.resolve().then(() => work(isCurrent)).catch((error) => {
    if (isCurrent()) page.setData({ error: errorText(error) });
  }).finally(() => {
    if (isCurrent()) page.setData({ busy: false });
  });
}

module.exports = { yuan, enter, auth, errorText, resume, conceal, trigger };
