<div align="center">
    <a href="https://pypi.python.org/pypi/ChatBrowser">
        <img src="https://img.shields.io/pypi/v/ChatBrowser.svg" alt="PyPI version" />
    </a>
    <a href="https://github.com/ChatArch/ChatBrowser/actions/workflows/ci.yml">
        <img src="https://github.com/ChatArch/ChatBrowser/actions/workflows/ci.yml/badge.svg" alt="Tests" />
    </a>
    <a href="https://arch.gh.wzhecnu.cn/ChatBrowser/">
        <img src="https://img.shields.io/badge/docs-mkdocs-blue.svg" alt="Documentation" />
    </a>
</div>

<div align="center">

[English](README.en.md) | [简体中文](README.md)
</div>

# ChatBrowser

ChatBrowser 提供浏览器 backend 探测、profile 元数据、本机 loopback CDP 登记、session endpoint 读取和可选的 Chrome 订阅额度采集。

文档入口：<https://arch.gh.wzhecnu.cn/ChatBrowser/>

## 边界

```text
ChatUp       = setup / install / configure
ChatBrowser  = browser backend / profile metadata / session endpoint / CDP registry / subscription collector
Wechatsync   = platform adapter / auth check / draft write
ChatPost     = post/task orchestration / multi-platform publishing workflow
```

profile 目录里的浏览器状态由浏览器自己维护。`--label` 只能保存非敏感标签键值，`token`、`password`、`cookie`、`account`、`api_key`、`auth`、`login`、`session` 等敏感 key 会被拒绝。

## 快速开始

```bash
pip install ChatBrowser
chatbrowser --help
chatbrowser --tree
chatbrowser --tree-brief
chatbrowser doctor --output json
chatbrowser backend list --output json
```

注册一个已有浏览器 profile 目录：

```bash
chatbrowser profile create zhihu-test \
  --path /path/to/browser-profile \
  --backend chrome-for-testing \
  --output json

chatbrowser profile show zhihu-test --output json
chatbrowser profile path zhihu-test
```

接入一个已经运行的本机 loopback CDP endpoint（只接受不含 userinfo/path/query/fragment 的 `http://127.0.0.1:<port>` / `http://localhost:<port>` / IPv6 localhost），不接管也不关闭该浏览器：

```bash
chatbrowser connect \
  --cdp-url http://127.0.0.1:9229 \
  --as-session-name zhihu-test-existing \
  --profile zhihu-test \
  --output json

chatbrowser session endpoint zhihu-test-existing
chatbrowser disconnect zhihu-test-existing
```

## 当前 CLI

顶层树回读由 ChatStyle 共享 Click runtime 生成：`chatbrowser --tree` 默认显示参数签名，`chatbrowser --tree-brief` 保留命令节点和描述但省略参数签名。下面是简化概览。

```text
chatbrowser
├── doctor
├── backend
│   ├── list
│   ├── show <name>
│   └── resolve <name>
├── profile
│   ├── list
│   ├── create <name>
│   ├── show <name>
│   ├── path <name>
│   └── status <name>
├── session
│   ├── list
│   ├── show <session-id>
│   └── endpoint <session-id>
├── collector
│   ├── install [--apply]
│   ├── bind azure-student-credit|openai-api-credit|gemini-api-free|gemini-ultra-credit --apply
│   ├── openai
│   │   ├── check [--activate]
│   │   ├── disable
│   │   └── login
│   └── status [--output text|json]
├── connect
└── disconnect <session-id>
```

## 开发检查

```bash
pip install -e ".[dev,docs]"
python -m pytest -q
node --test tests/extension/*.mjs
python -m build
mkdocs build --strict
```

新增命令时保持 CLI 是薄封装：核心逻辑先放进可 import Python API，再让 Click 命令调用它。

## Chrome 订阅额度采集

在 macOS 或 Linux 上的长期 Python 环境安装包，先预览路径，再安装本机消息接收端。只绑定要使用的来源。每条 bind 命令都需要从管道的标准输入读取一个标识符，分别是 Azure 订阅 UUID、OpenAI 项目 ID、Google Cloud 项目 ID 或下文所述的账号摘要。切勿传入密钥或登录凭据。

```text
chatbrowser collector install
chatbrowser collector install --apply
chatbrowser collector bind azure-student-credit --apply
chatbrowser collector bind openai-api-credit --apply
chatbrowser collector bind gemini-api-free --apply
chatbrowser collector bind gemini-ultra-credit --apply
chatbrowser collector status --output json
```

在目标 Chrome 个人资料中打开扩展管理，选择「加载已解压的扩展程序」，选择安装命令输出的目录。首个连接的个人资料会与本机接收端配对。重新安装更新后的文件后，在 Chrome 重载扩展。弹窗支持单项重试和打开官网恢复登录。

Azure 由已配对的扩展直接读取余额页，Chrome 负责登录状态。后台只解析内嵌余额数据，核对订阅、金额和日期。遇到登录跳转就停止，本次请求不会打开窗口或标签。

两个扩展只在对应资料已有普通非隐身窗口时用后台标签读取网页，标签栏可能短暂显示该标签。没有合适窗口时，等下次打开该资料的普通窗口再补采。扩展不会新建窗口，也不会更新延期来源的成功时间。升级后请重载已启用的扩展。

临时故障会在首次失败后第 5、30 分钟补采该来源。每天 09:00（北京时间）重置这两次短间隔重试的次数。重启时合并已错过的补采。扩展会提示失败步骤和预计补采时间。登录失效、账号不匹配或未授权时需要人工处理。

扩展首次安装时采集一次，之后每天北京时间 09:00 运行，Chrome 启动时补采错过的最近一次。已授权的 Gemini API 免费额度还会每小时更新。若两次补采仍失败，Gemini 免费额度和 Google AI Ultra 开发者赠金每小时检查一次，后者在成功后恢复每日更新。Azure 只接受 Microsoft Sponsorships 显示的唯一学生订阅。OpenAI 在读取 Credit grants 前后均核对 API 项目。单笔有效赠金的面额须为 100 或 200 美元，余额可以为零。明确标为已用尽的赠金须为唯一一条记录，在有效期内且余额为零。只有 USD 赠金页明确显示“No credit grants found.”且没有冲突的表格或金额时，才记录 `observed_on` 和 `no_grants: true`。该结果仅表示没有赠金记录，不能推断组织的付费余额。空表或失效记录不足以判定无赠金。来源不明确时提示检查，保留上次有效余额及最近 90 个数据日期。连续 36 小时未成功时 Glance 提示检查。

Gemini 使用 [Google AI Studio 速率限制页](https://aistudio.google.com/rate-limit?timeRange=last-1-day) 地址中的项目 ID 绑定。保持选中该免费项目，在扩展弹窗点击「授权并刷新」，单独允许访问 `aistudio.google.com`。扩展核对项目 ID 的 SHA-256 摘要、免费层级和过去 1 天的时间范围，只展开模型列表。采集不需要 API 密钥，不发送生成请求，也不会切换项目或更改结算。未授权或已撤回授权时，定时任务跳过 AI Studio，保留上次观测结果，工具栏图标仍反映其他来源的状态。通过弹窗授权后立即刷新。

私有快照 `glance/private/gemini-api-free/free.browser.json` 记录各模型过去 1 天的 RPM、TPM、RPD 峰值和限额。横线表示缺少该项数据，和「无限制」分开保存。排除工具及无免费额度的模型。峰值不能用于推算当前剩余额度。临时采集失败时保留上次有效数据。若 AI Studio 跳转至地区可用性说明页，扩展会提示访问受限，保留带日期的历史读数并按临时故障的节奏重试。项目不符（`account_mismatch`）或无法确认免费层级（`not_free`）时清空额度和上次成功时间。

Google AI Ultra 的 `collector bind gemini-ultra-credit --apply` 只接收登录邮箱去掉首尾空白、转小写后的 SHA-256 摘要，格式为 64 位小写十六进制，拒绝邮箱明文。弹窗单独请求 `me.developers.google.com` 权限。跳过或撤回授权只暂停此来源，不影响 AI Studio。

扩展只读核对 [Google Developer Program 权益页](https://me.developers.google.com/benefits) 的账号按钮和当月 40 美元赠金卡，支持中文布局及中英混合的未开通结算提示。即使页面提供创建结算账号的按钮，扩展也不会点击、选择账号或应用赠金。私有文件 `glance/private/gemini-ultra-credit/ultra.browser.json` 记录赠金月份、面额、到期日、应用状态和是否有可用结算账号。该文件不含可用余额、邮箱或结算账号编号。账号不符、过期、跨月或表单无法核实时清空旧赠金。临时连接失败时保留当月有效观测并标记失败。

运行根目录默认为 `~/.chatarch`，可用 `CHATARCH_HOME` 指定。扩展、本机接收端和绑定摘要放在 `chatbrowser/collector`，Chrome 的 Native Messaging 注册文件只允许指定扩展 ID。本机将私有结果写入 `glance/private/azure-student-credit/students.browser.json` 和 `glance/private/openai-api-credit/pro.browser.json`。登录凭据与页面原文留在 Chrome。

## 用独立 Chrome 资料采集 OpenAI 赠金

已绑定 OpenAI 项目的用户可选用独立资料。先在原接收端的 Python 环境安装可选依赖，确保本机已安装 Google Chrome。

```bash
python -m pip install --upgrade 'ChatBrowser[isolated]'
chatbrowser collector openai login
```

在新开的专用 Chrome 窗口中登录 OpenAI Platform，选择包含原项目的组织，然后手动关闭该窗口。只在官方网页输入凭据。此时仍由原采集器写入。

```bash
chatbrowser collector openai check
chatbrowser collector openai check --activate
```

若看到 `profile_busy`，请完全退出专用 Chrome 实例。macOS 上只关闭窗口可能仍有进程在运行，无须退出日常浏览器。

先用 `check` 检查登录状态、项目和赠金。结果以 JSON 输出，检查失败时退出码非零。只有带 `--activate` 的检查成功后，接收端才把这项订阅交给独立资料。已在运行的旧扩展请求也不能覆盖新读数。原绑定、赠金历史和其他订阅保持不变。

后续可通过系统调度运行 `chatbrowser collector openai check`。检查通过 Playwright 无头运行本机 Chrome，使用 `$CHATARCH_HOME/chatbrowser/openai-profile` 中的独立会话，无需打开日常 Chrome 窗口。登录失效时重新执行 `login`，登录后关闭专用窗口并再次检查。要切回原采集器，执行 `chatbrowser collector openai disable`。

## Gemini 网页用量（独立 Chrome 资料）

ChatBrowser 0.2.4 起，可用一个单独的只读扩展为一个具名的 Google AI 账号采集 [Gemini 网页用量](https://gemini.google.com/usage)。原订阅扩展、配对和权限不变。只授予 Gemini 网站访问权限，没有 Cookie 读取权限。只有当前账号与预先绑定的邮箱摘要匹配并成功读取两个窗口，才会锁定该 Chrome 资料。

```text
chatbrowser collector gemini-web install
chatbrowser collector gemini-web install --apply
chatbrowser collector gemini-web bind google-ai-team --apply
chatbrowser collector gemini-web status --output json
```

把示例中的 google-ai-team 替换为 Glance 的具名来源 ID。运行 bind 时，标准输入只接收登录邮箱去掉首尾空白、转小写后按 UTF-8 计算的 SHA-256 摘要（64 个小写十六进制字符）。在目标 Chrome 资料的扩展程序管理页加载安装命令返回的已解压目录。升级时重新运行安装并重载该扩展。

首次自动采集后，在 ChatGlance 0.5.10 及以上版本的私有套餐文件 `glance/private/google-ai/<id>.json` 中设置 `account_sha256` 为同一摘要、`auto_update` 为 true。独立观测文件 `<id>.browser.json` 由本机接收端原子写入，只包含来源与身份校验、状态、时间、五小时和每周用量。账号不符或采集失败时隐藏旧用量。运行态文件放在 `$CHATARCH_HOME/chatbrowser/gemini-web/`。

对应资料已有普通窗口时，扩展每 30 分钟核对一次。若重置更早，在重置后约一分钟复查。临时故障会在 5 分钟、再过 15 分钟后补采。再次打开窗口后合并错过的检查。扩展只读取用量页，不发起模型请求。

## macOS 自动唤起已配对的资料

只有 Azure 的直读任务可请求后台启动。请在已配对资料的 Chrome 版本信息页核实个人资料目录名。`--gemini-profile` 仅为兼容原有任务保留，不会唤起该资料。

```text
chatbrowser collector wake --credits-profile "Profile 2"
chatbrowser collector wake --credits-profile "Profile 2" --apply --output json
```

默认预览。当前登录用户的 LaunchAgent 可以每分钟运行一次带 `--apply` 的命令，使用绝对路径和原有 CHATARCH_HOME。仅当 Azure 已绑定、已配对且超过原计划 30 秒仍未尝试时，可请求 Chrome 在后台启动，即使之前已经退出。命令不传网页或调试端口。返回 requested 仅表示已请求启动，需要核实新回执。没有新回执时首次等待 10 分钟，此后每小时最多再试一次。
