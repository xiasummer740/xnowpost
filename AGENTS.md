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

## 前端验收（动了界面就必须做）
- 形态：Electron + Vite + TypeScript；前端入口 `src/ + electron/`
- 本机启动：`npm run dev`
- 验收地址：以实际启动日志 / PROGRESS.md 为准

**硬规则（不许跳）**：
0. 验收只打本机实例（`127.0.0.1` / `localhost`）。项目若有生产环境，**禁止**把生产域名填进 `ab.e2e.json` 或传给 `ab check`——剧本会真的点名、填表、点按钮，等于直接操作线上。ab 本身不校验目标地址，这条只能靠你守。
1. 改完任何前端（页面 / 组件 / 样式 / 交互）→ 在项目根跑 `ab e2e`，`ok:true` 才算完成。
2. 剧本是项目根的 `ab.e2e.json`；模板在 `F:/summer/vs-code/_ai-browser/e2e/_template.e2e.json`。改了页面结构或新增接口，同步更新剧本步骤。
3. 只动后端没动前端 → 至少 `ab check <验收地址>`，确认 `blocking=0`。
4. 回复里出现 `http` / `netfail` 条目，必须贴 URL + 状态码，不许只写「已验证」。
5. 浏览器：`node F:/summer/vs-code/_ai-browser/cdp/ab.mjs start`（或 `_ai-browser/ab.cmd start`）。**不要走桌面「AI浏览器」快捷方式 / `启动AI浏览器.cmd`**：那条链是 lnk → cmd /c start，无人值守时会弹「打开文件 - 安全警告 / 无法验证发布者」，没人点「运行」就干等超时（2026-11-18 实测）。CDP 端口随机，从 `_ai-browser/cdp/.lastcdp` 读，别写死 9222。命令表见 `_ai-browser/README.md`。
