# xnowpost — XNOW 桌面引擎（Electron）

> 本文件由 dsh-brain/gen.mjs 从台账生成，勿手改；要改就改 dsh-brain/projects/xnowpost.json 后重新 gen。

## 身份
- 台账类型：自研
- 路径：`F:/summer/vs-code/xnowpost`
- 技术栈：electron, vite, typescript
- 生产域名：（无）

## 端口
- 本地开发段：`21000-21099`
- 生产端口（登记勿动）：（无）

## 部署
- 主机：（无）
- 进程管理：（无）
- 目录：（无）

## 关联
- 上游 depends_on：（无）
- 下游 who_uses：（无）

## 凭据
- 只记指针，不存值：.env（含 DEEPSEEK_BASE_URL / SILICONFLOW / TG_BOT / CDP_ENDPOINT 键）

## 边界（禁碰清单）
- 外接 LLM/TG 凭据只存 .env，不进 git

## 自证（改完必须跑）
- 命令：`npm test`
- 判据：退出码 0、`ℹ fail 0`、`ℹ tests` 和 `ℹ pass` 都不低于动前基线（**三个数都要记**，只记 fail 会漏掉「删测试」）

**改完必须跑，把三个数原样贴出来（复跑块）；红即停手，不许说做完。没跑 = 没做。**
- 这条命令是本项目自己在 `dsh-brain/registry/verify.tsv` 登记的；**要换命令就改那张表那一行，不用改 brain 的代码**。
- 细则见 `dsh-brain/WORKFLOW.md` 16.0。

## 前端验收（动了界面就必须做）
- 形态：Electron + Vite + TypeScript；前端入口 `src/ + electron/`
- 本机启动：`npm run dev`
- 验收地址：以实际启动日志 / PROGRESS.md 为准

**硬规则（不许跳）**：
0. 验收只打本机实例（`127.0.0.1` / `localhost`）。项目若有生产环境，**禁止**把生产域名填进验收剧本——剧本会真的点名、填表、点按钮，等于直接操作线上。工具本身不校验目标地址，这条只能靠你守。
1. 改完任何前端 → 跑 `npm test`，全过才算完成。本项目**不用** `e2e.mjs`（2026-12-24 已删；桌面应用，没有 http 验收地址）。
2. 只动后端没动前端 → 至少贴运行日志或界面截图，并说明贴的是**哪一次运行**（带时间戳）。
3. 回复里出现 `http` / `netfail` 条目，必须贴 URL + 状态码，不许只写「已验证」。
