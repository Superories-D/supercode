<p align="center"><img src="build-resources/relay.png" width="80" alt="Supercode"></p>

<h1 align="center">Supercode</h1>

<p align="center">让 Codex 和 Antigravity 在同一个本地工作区协作。</p>

<p align="center"><a href="README.md">English</a> · <a href="https://github.com/Superories-D/supercode/releases">下载 Windows 版</a> · <a href="CONTRIBUTING.md">参与开发</a> · <a href="SECURITY.md">报告安全问题</a></p>

把任务交给 Codex，让 Antigravity 独立检查其中一部分。你可以在同一个项目里查看两边的进度、处理审批、对照 Git 变更，并在任务中断后接着做。

![Supercode 的执行概述展示下载续传任务的当前步骤和最近操作](docs/workspace-zh.png)

*截图使用演示数据。展开执行概述可以看到模型提供的计划，以及实际记录的工具操作。*

## 第一次使用

1. 从[发布页](https://github.com/Superories-D/supercode/releases)选择 Windows x64 安装版 **Setup** 或便携版 **Portable**。预览版尚未签名，运行前请核对发布页的 SHA-256。
2. 添加一个你信任的项目，在设置里确认 CLI 路径。Codex 可通过官方登录流程连接。使用 Antigravity 时，先在本机 `agy` 登录，再到「账户与接力」连接当前 CLI。
3. 新建对话，先试一次只读检查。若想让主代理分工，输入 `/subagent on`，再发送下面的任务。

> 检查当前 Git 变更。请 Antigravity 子代理独立检查重试逻辑，对照现有测试，告诉我哪些结论还没有验证。不要修改文件。

单个平台也能使用。跨平台协作需要两边的 CLI 都已登录，并能使用指定模型。发送任务前，请确认项目允许把相关代码和提示交给相应服务处理。

## 常用操作

| 目标 | 操作 |
| --- | --- |
| 查看当前进度 | 展开「执行概述」查看最近操作、等待审批的原因及模型提供的计划。 |
| 恢复中断的任务 | 打开原项目查看会话。主任务遇到服务额度限制会暂停，检查额度后可手动继续。 |
| 设置 Codex 的速度 | 可按账户设默认值。对话中用 `/fast` 开启、`/fast off` 关闭、`/fast auto` 恢复跟随账户。可用性与用量取决于模型和套餐。 |
| 检查改动 | 结合项目文件、Git 变更、终端和会话记录核对结果。 |

## 登录和数据

Windows 数据目录为 `%APPDATA%\Supercode`。Supercode 与 Codex Relay 使用独立的应用标识和桌面数据目录，安装时不自动迁移旧资料。对话和执行记录中可能包含敏感内容。

Antigravity 由原生 CLI 管理登录，公开版不提供 Google 令牌导入。Cockpit Tools 为可选集成。共用当前 Codex 登录和同步所有工作区是两个独立功能。同步所有工作区需要另行安装兼容的本机会话组件，本仓库和安装包均不包含该组件。

## 从源码运行

准备好 Node.js 24 和 npm。Windows x64 构建还需要系统自带的 .NET Framework C# 编译器。在项目目录中执行

```sh
npm ci
npm run check
npm run dev
```

在 Windows 上使用 `npm run package:win` 生成安装版和便携版。使用 `npm run package:source` 和 `npm run verify:source` 生成并核验源码包。更多说明见[贡献指南](CONTRIBUTING.md)。

## 许可

Supercode 延续自 Codex Relay，采用 [MIT 许可证](LICENSE)。这是独立开发的客户端，第三方软件、服务和可选插件各自适用其原有条款。
