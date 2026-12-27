const labels = new Map([
  ["ok", ["已同步"]],
  ["running", ["采集中"]],
  ["auth_error", ["需要登录", "请在当前资料中登录 Gemini，再刷新用量。"]],
  ["account_mismatch", ["账号不符", "请核对 Gemini 当前登录的 Google 账号。"]],
  ["invalid_data", ["无法核验", "请检查官方页面是否显示两个用量周期。"]],
  ["network_error", ["采集未完成", "请确认能打开官方用量页，稍后将自动重试。"]],
  ["wrong_profile", ["已暂停", "此 Chrome 资料未配对，请使用已配对的资料。"]],
  ["host_error", ["同步失败", "请检查本机 ChatBrowser 连接和用量绑定。"]],
]);
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone:"Asia/Shanghai", year:"numeric", month:"2-digit", day:"2-digit",
  hour:"2-digit", minute:"2-digit", hourCycle:"h23",
});
function stamp(value) {
  const time = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(time) ? clock.format(time) : "暂无记录";
}
const button = document.querySelector("#refresh");
const status = document.querySelector("#status");
const note = document.querySelector("#note");
function notify(text) {
  note.textContent = text;
  note.hidden = !text;
}

async function render() {
  try {
    const {state = {}, waitingForWindow} = await chrome.storage.local.get(["state","waitingForWindow"]);
    const scheduled = await chrome.alarms.get("gemini-web-update");
    const busy = !waitingForWindow && state.status === "running";
    const [label, hint] = labels.get(state.status) ?? ["待采集"];
    status.textContent = waitingForWindow ? "等待窗口" : label;
    status.dataset.state = hint ? "warn" : state.status;
    notify(waitingForWindow ? "此资料打开普通窗口后自动补采。" : hint || "");
    document.querySelector("#attempt").textContent = stamp(state.attempted_at);
    document.querySelector("#success").textContent = stamp(state.last_success_at);
    document.querySelector("#next").textContent = busy ? "采集中" :
      waitingForWindow ? "打开普通窗口后" : scheduled ? stamp(scheduled.scheduledTime) : "已暂停";
    button.disabled = busy || state.status === "wrong_profile";
    button.textContent = busy ? "正在刷新…" : "立即刷新";
  } catch {
    notify("无法读取采集计划，请重新打开扩展。");
    button.disabled = false;
  }
}
button.addEventListener("click", async () => {
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({op:"refresh"});
    if (!response?.ok) await render();
  } catch {
    notify("无法启动采集，请重新打开扩展。");
    button.disabled = false;
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.state || changes.waitingForWindow)) render();
});
render();
