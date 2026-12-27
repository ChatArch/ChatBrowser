import { alarm, hourlyTime, timestamp } from "./schedule.js";
import { providers, canRead } from "./providers.js";

const labels = new Map([
  ["ok", ["已同步", "ok"]],
  ["deferred", ["等待窗口", "idle", "此资料打开普通窗口后自动补采。"]],
  ["running", ["采集中", "busy"]],
  ["auth_required", ["需要登录", "warn", "请打开官方页面完成登录，然后刷新。"]],
  ["account_mismatch", ["账号不符", "warn", "请核对当前登录的账号及所选订阅或项目。"]],
  ["invalid_data", ["无法核对", "warn", "请打开官方余额页，检查额度和有效期。"]],
  ["network_error", ["连接失败", "warn", "请检查网络连接后再刷新。"]],
  ["timeout", ["采集超时", "warn", "请确认官方页面可以访问，然后刷新。"]],
  ["permission", ["需要授权", "warn"]],
  ["availability_redirect", ["访问受限", "warn", "AI Studio 跳转到了地区可用性说明页。请核对官方访问条件，恢复后刷新。"]],
  ["not_free", ["未确认免费层级", "warn", "请在 Google AI Studio 检查已绑定项目的层级。"]],
  ["browser_error", ["采集失败", "warn", "请检查浏览器是否允许扩展访问官方页面。"]],
  ["host_error", ["同步失败", "warn", "请检查本机 ChatBrowser 连接。"]],
]);
const phases = new Map([
  ["address","核对限额页地址"], ["project","核对项目参数"], ["period","确认过去一天"],
  ["rows","查找模型表行"], ["width","检查表头列数"], ["duplicate","识别唯一模型表"],
  ["category","识别类别列"], ["rpm","识别 RPM 列"], ["tpm","识别 TPM 列"],
  ["rpd","识别 RPD 列"], ["chart","识别图表列"], ["header","识别模型表头"], ["switch","定位全部模型开关"], ["modal","检查弹窗遮挡"],
  ["state","读取开关状态"], ["columns","核对模型列数"], ["metric","解析峰值和上限"],
  ["name","核验模型名称"], ["empty","查找免费模型"],
  ["verify_before", "读取前核对项目"], ["read", "读取官方页面"],
  ["verify_after", "读取后核对项目"], ["record", "校验并保存结果"],
]);
function retryNote(state) {
  const when = state?.retry_at;
  return Number.isFinite(when) && when > Date.now() ? "预计补采 " + timestamp(when) + " 北京时间。" : "";
}
const main = document.querySelector("main");
const notice = document.querySelector("#notice");
const empty = document.querySelector("#empty");
const template = document.querySelector("#source");
const cards = new Map();
let blocked = false;
function announce(text) {
  notice.textContent = text;
  notice.hidden = !text;
}

async function refresh(source, button) {
  button.disabled = true;
  announce("");
  try {
    // The request must originate in the click handler, never from an alarm.
    if (source.permission && !await chrome.permissions.request(source.permission)) {
      announce("未授权 " + source.site + "，其他来源仍可正常采集。");
      return;
    }
    const reply = await chrome.runtime.sendMessage({op: "refresh", id: source.id});
    if (!reply?.ok) announce("已有采集任务在运行，请稍后再试。");
  } catch {
    announce("无法启动采集，请重新打开扩展。");
  } finally {
    button.disabled = blocked;
  }
}

function cardFor(source) {
  if (cards.has(source.id)) return cards.get(source.id);
  const card = template.content.firstElementChild.cloneNode(true);
  card.querySelector("h2").textContent = source.title;
  card.querySelector("a").href = source.url;
  const link = source.link ?? "官方余额";
  card.querySelector("a span").textContent = link;
  card.querySelector("a").setAttribute("aria-label", source.title + " " + link);
  const button = card.querySelector("button");
  button.addEventListener("click", () => refresh(source, button));
  cards.set(source.id, card);
  main.append(card);
  return card;
}

async function render() {
  const scheduled = await chrome.alarms.get(alarm);
  let plan = scheduled?.periodInMinutes === 1440
    ? "每日采集 · 下次 " + timestamp(scheduled.scheduledTime) + " 北京时间"
    : "每日计划未运行，请刷新任一来源恢复";
  const {results = {}, enabled = [], error, hostFailure, waitingForWindow = []} =
    await chrome.storage.local.get(["results", "enabled", "error", "hostFailure", "waitingForWindow"]);
  const wrongProfile = error === "wrong_profile";
  const now = Date.now();
  announce(wrongProfile ? "当前 Chrome 个人资料未配对，请切换到已配对的个人资料。" :
    error ? "无法连接本机 ChatBrowser，暂时无法同步。" + retryNote(hostFailure) : "");
  const active = providers.filter(source => enabled.includes(source.id));
  empty.hidden = active.length > 0 || Boolean(error);
  empty.textContent = "尚未配置采集来源。";
  const needsAccess = new Set();
  for (const source of active) {
    if (!await canRead(source)) needsAccess.add(source);
  }
  blocked = wrongProfile || (!error && active.some(source =>
    !needsAccess.has(source) && results[source.id]?.status === "running"));
  for (const [id, card] of cards) {
    if (!enabled.includes(id)) {
      card.remove();
      cards.delete(id);
    }
  }
  for (const source of active) {
    const card = cardFor(source);
    const result = results[source.id] ?? {};
    let status = error && result.status === "running" ? "host_error" : result.status;
    if (!error && status !== "running" && waitingForWindow.includes(source.id)) status = "deferred";
    if (needsAccess.has(source)) status = "permission";
    const [label, state, defaultHint] = labels.get(status) ??
      (result.status ? ["待检查", "warn"] : ["待采集", "idle"]);
    const text = status === "permission" ? source.permissionHint :
      status === "invalid_data" ? source.invalidHint ?? defaultHint : defaultHint;
    const phase = state === "warn" && status !== "permission" ? phases.get(result.stage) : null;
    const when = !error && status !== "permission" ? hourlyTime(result, now, source.id) : null;
    let retry = state === "warn" && status !== "permission" ? retryNote(result) : "";
    if (when !== null && state === "warn") {
      retry = "每小时补采，" + (when <= now ? "等待本次更新。" : "预计下次 " + timestamp(when) + " 北京时间。");
    }
    if (source.id === "gemini-api-free" && status === "ok" && !error && scheduled?.periodInMinutes === 1440) {
      const planned = when ?? scheduled.scheduledTime;
      plan += "。Gemini API 每小时更新，" +
        (planned <= now ? "等待本次更新。" : "预计下次 " + timestamp(planned) + "。");
    }
    const hint = [text, phase ? "失败步骤为“" + phase + "”。" : "", retry].filter(Boolean).join(" ");
    card.dataset.state = state;
    card.querySelector(".badge").textContent = label;
    const detail = card.querySelector(".hint");
    detail.hidden = !hint || wrongProfile;
    detail.textContent = hint ?? "";
    card.querySelector(".attempt").textContent = timestamp(result.attempted_at);
    card.querySelector(".success").textContent = timestamp(result.last_success_at);
    card.querySelector("button").disabled = blocked;
    const action = status === "permission" ? "授权并刷新" : state === "busy" ? "采集中" : "刷新";
    card.querySelector("button span").textContent = action;
    card.querySelector("button").setAttribute("aria-label", action + " " + source.title);
  }
  document.querySelector("#next").textContent = plan;
}

function update() {
  render().catch(() => announce("无法读取本机采集状态，请重新打开扩展。"));
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ["results", "enabled", "error", "waitingForWindow"].some(key => key in changes)) update();
});
update();
