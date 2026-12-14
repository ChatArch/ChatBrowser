import { alarm, timestamp } from "./schedule.js";
import { azure } from "./azure.js";
import { openai } from "./openai.js";
import { gemini } from "./gemini.js";

const providers = [azure, openai, gemini];
const labels = new Map([
  ["ok", ["已同步", "ok"]],
  ["running", ["采集中", "busy"]],
  ["auth_required", ["需要登录", "warn", "请打开官方页面完成登录，然后刷新。"]],
  ["account_mismatch", ["账号不符", "warn", "请核对当前登录的账号及所选订阅或项目。"]],
  ["invalid_data", ["无法核对", "warn", "请打开官方余额页，检查额度和有效期。"]],
  ["network_error", ["连接失败", "warn", "请检查网络连接后再刷新。"]],
  ["timeout", ["采集超时", "warn", "请确认官方页面可以访问，然后刷新。"]],
  ["permission", ["需要授权", "warn", "点击授权，允许扩展读取 Google AI Studio 的项目速率限制。"]],
  ["quota_invalid", ["无法核对", "warn", "请检查官方速率限制页是否显示免费层级和过去 1 天的用量。"]],
  ["not_free", ["未确认免费层级", "warn", "请在 Google AI Studio 检查已绑定项目的层级。"]],
  ["browser_error", ["采集失败", "warn", "请检查浏览器是否允许扩展访问官方页面。"]],
  ["host_error", ["同步失败", "warn", "请检查本机 ChatBrowser 连接。"]],
]);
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
      announce("未授权 Google AI Studio，其他来源仍可正常采集。");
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
  const link = source === gemini ? "官方速率限制" : "官方余额";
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
  const next = document.querySelector("#next");
  next.textContent = scheduled?.periodInMinutes === 1440
    ? "每日采集 · 下次 " + timestamp(scheduled.scheduledTime) + " 北京时间"
    : "每日计划未运行，请刷新任一来源恢复";
  const {results = {}, enabled = [], error} = await chrome.storage.local.get(["results", "enabled", "error"]);
  const wrongProfile = error === "wrong_profile";
  announce(wrongProfile ? "当前 Chrome 个人资料未配对，请切换到已配对的个人资料。" :
    error ? "无法连接本机 ChatBrowser，暂时无法同步。" : "");
  const active = providers.filter(source => enabled.includes(source.id));
  empty.hidden = active.length > 0 || Boolean(error);
  empty.textContent = "尚未配置采集来源。";
  const needsAccess = active.includes(gemini) && !await gemini.canRead();
  blocked = wrongProfile || (!error && active.some(source =>
    !(source === gemini && needsAccess) && results[source.id]?.status === "running"));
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
    if (source === gemini && status === "invalid_data") status = "quota_invalid";
    if (source === gemini && needsAccess) status = "permission";
    const [label, state, hint] = labels.get(status) ??
      (result.status ? ["待检查", "warn"] : ["待采集", "idle"]);
    card.dataset.state = state;
    card.querySelector(".badge").textContent = label;
    const detail = card.querySelector(".hint");
    detail.hidden = !hint || Boolean(error);
    detail.textContent = hint ?? "";
    card.querySelector(".attempt").textContent = timestamp(result.attempted_at);
    card.querySelector(".success").textContent = timestamp(result.last_success_at);
    card.querySelector("button").disabled = blocked;
    const action = status === "permission" ? "授权并刷新" : state === "busy" ? "采集中" : "刷新";
    card.querySelector("button span").textContent = action;
    card.querySelector("button").setAttribute("aria-label", action + " " + source.title);
  }
}

function update() {
  render().catch(() => announce("无法读取本机采集状态，请重新打开扩展。"));
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ["results", "enabled", "error"].some(key => key in changes)) update();
});
update();
