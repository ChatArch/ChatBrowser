# CLI 树

ChatBrowser 提供浏览器 backend 探测、profile 元数据、本机 loopback CDP 登记、session endpoint 读取和可选的 Chrome 订阅额度采集。

Python 接口映射见 [接口树](interface-tree.md)。能力边界见 [能力地图](capability-map.md)。

## 顶层

```text
chatbrowser                  # ChatBrowser 命令行入口
├── --help                   # 显示 CLI 帮助和已注册命令
├── --version                # 输出当前包版本
├── --tree                   # 输出真实已注册 CLI 树（默认包含参数签名）
├── --tree-brief             # 输出命令节点和描述（省略参数签名）
├── doctor                   # 只读检查 ChatBrowser 与依赖状态
├── backend                  # 探测本机 browser backend
├── profile                  # 管理隔离 browser profile 元数据
├── session                  # 读取已登记 browser session
├── collector                # 安装、绑定并查看本机 Chrome 采集状态
├── connect                  # 登记已有本机 loopback CDP endpoint，不接管浏览器
└── disconnect               # 删除本地 session 记录，不关闭外部浏览器
```

顶层选项使用 ChatStyle 共享 Click tree runtime。运行 `chatbrowser --tree` 可回读包含参数签名的真实注册树；运行 `chatbrowser --tree-brief` 可保留命令节点和描述并省略参数签名。两种输出的根节点都是 `chatbrowser`。文档中的命令树不得写入未实现的启动或 extension 子命令。

## doctor

```bash
chatbrowser doctor --output text|json
```

`doctor` 是只读命令；它报告包版本、ChatBrowser metadata home、`chatstyle` / `chatenv` 依赖版本、可选的 ChatUp 检测结果，以及 `installs_dependencies=false`，明确 ChatBrowser 不承担安装职责。ChatUp 不再是硬依赖，因为其当前发布版本要求 ChatStyle `<0.2.0`。

## backend

```text
chatbrowser backend list --output text|json
chatbrowser backend show <name> --output text|json
chatbrowser backend resolve <name> --output text|json
```

当前识别的 backend 名称：

- `chrome-for-testing`
- `chromium`
- `chrome`
- `edge`

这些命令只做 `PATH` 探测，不安装浏览器。缺少 backend 时应交给 ChatUp 或人工 setup 解决。

## profile

```text
chatbrowser profile list --output text|json
chatbrowser profile create <name> \
  [--path <profile-dir>] \
  [--backend chrome-for-testing] \
  [--label key=value] \
  [--output text|json]
chatbrowser profile show <name> --output text|json
chatbrowser profile path <name> [--kind root|downloads|logs|run]
chatbrowser profile status <name> --output text|json
```

profile 是浏览器状态容器的别名和路径登记，不等于某个平台账号。ChatBrowser 只保存非敏感元数据：名称、路径、默认 backend、非敏感 labels 和时间戳；敏感 label key 会被拒绝。

## connect / disconnect

```text
chatbrowser connect \
  --cdp-url http://127.0.0.1:9229 \
  --as-session-name <session-id> \
  [--profile <profile-name>] \
  [--output text|json]

chatbrowser disconnect <session-id> --output text|json
```

`connect` 只登记已有本机 loopback CDP endpoint（`http://127.0.0.1:<port>` / `http://localhost:<port>` / IPv6 localhost；不允许 userinfo、path、query 或 fragment），`owned=false`；`disconnect` 只删除 ChatBrowser 本地 session 记录，不关闭外部浏览器。

## session

```text
chatbrowser session list --output text|json
chatbrowser session show <session-id> --output text|json
chatbrowser session endpoint <session-id> --output text|json
```

`session endpoint` 是 ChatPost / Wechatsync 这类上层工具最常消费的入口。

## 状态约定

| 状态 | 含义 |
| --- | --- |
| 已实现 | 命令、Python 函数和测试已经存在 |
| 已验证 | 通过本地测试、CLI smoke、CI 或真实服务实践 |
| 规划 | 只保留边界说明；实现前不要写操作教程 |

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
