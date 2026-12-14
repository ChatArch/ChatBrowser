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
│   ├── bind azure-student-credit|openai-api-credit --apply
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

在 macOS 或 Linux 上的长期 Python 环境安装包，先预览路径，再安装本机消息接收端。只绑定要使用的来源。每条 bind 命令都需要从管道的标准输入读取一个标识符，分别是 Azure 订阅 UUID 和 OpenAI 项目 ID。切勿传入密钥或登录凭据。

```text
chatbrowser collector install
chatbrowser collector install --apply
chatbrowser collector bind azure-student-credit --apply
chatbrowser collector bind openai-api-credit --apply
chatbrowser collector status --output json
```

在目标 Chrome 个人资料中打开扩展管理，选择「加载已解压的扩展程序」，选择安装命令输出的目录。首个连接的个人资料会与本机接收端配对。重新安装更新后的文件后，在 Chrome 重载扩展。弹窗支持单项重试和打开官网恢复登录。

扩展首次安装时采集一次，之后每天北京时间 09:00 运行，Chrome 启动时补采错过的最近一次。Azure 只接受 Microsoft Sponsorships 显示的唯一学生订阅。OpenAI 在读取 Credit grants 前后均核对 API 项目，只接受唯一的 200 美元有效赠金，不以月费推断余额。来源不明确时提示检查，保留上次有效余额及最近 90 个数据日期。连续 36 小时未成功时 Glance 提示检查。

运行根目录默认为 `~/.chatarch`，可用 `CHATARCH_HOME` 指定。扩展、本机接收端和绑定摘要放在 `chatbrowser/collector`，Chrome 的 Native Messaging 注册文件只允许指定扩展 ID。本机将私有结果写入 `glance/private/azure-student-credit/students.browser.json` 和 `glance/private/openai-api-credit/pro.browser.json`。登录凭据与页面原文留在 Chrome。
