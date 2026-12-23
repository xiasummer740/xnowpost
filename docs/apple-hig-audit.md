# 苹果 HIG 审查判据（xnowpost 前端）

> 依据：Apple Human Interface Guidelines 官方原文，2026-12-05 抓取。
> 出处：Typography / Color / Materials / Buttons 四篇。每条后面的 `[HIG-xx]` 指该篇。
> 判定方式一律是「打开装机版量一遍」，不靠读代码。逐条打勾，未达标写实测值。

## A 排版 [HIG-Typography]

官方 macOS 内置文本样式（pt = CSS px，1:1）：

| 样式 | 字重 | 字号 | 行高 | 字距 | 本项目用途 |
|---|---|---|---|---|---|
| Large Title | Regular | 26 | 32 | +0.22 | 不用 |
| Title 1 | Regular | 22 | 26 | -0.26 | 页面大标题（现 21px） |
| Title 2 | Regular | 17 | 22 | -0.43 | 分区标题 |
| Title 3 | Regular | 15 | 20 | -0.23 | 卡片标题 |
| Headline | Bold | 13 | 16 | -0.08 | 强调行、KPI 名 |
| Body | Regular | 13 | 16 | -0.08 | **正文 / 按钮 / 输入框**（现 12.5–13.5 混） |
| Callout | Regular | 12 | 15 | 0.00 | 次要说明 |
| Subheadline | Regular | 11 | 14 | +0.06 | 标签、徽标（现 11） |
| Footnote | Regular | 10 | 13 | +0.12 | 表格辅助字 |
| Caption 1 | Regular | 10 | 13 | +0.12 | 极小字 |

- [ ] A1 正文字号 = 13px，最小值不低于 10px（macOS 官方默认 13 / 最小 10）
- [ ] A2 字号只用上表 10 档，不出现 12.5 / 13.5 / 11.5 这类半像素档
- [ ] A3 行高与字号成对，不单独写 `line-height: 1.4` 之类比例值
- [ ] A4 字重只用 Regular / Medium / Semibold / Bold，不用 Light 及以下
- [ ] A5 字距按 macOS tracking 表（13px → -0.08；11px → +0.06；22px → -0.26）
- [ ] A6 字体族不超过两套（正文 + 等宽）

## B 颜色 [HIG-Color]

官方系统色 RGB（浅色 / 深色两套，均已核对官方数值）：

| 语义 | 浅色 | 深色 |
|---|---|---|
| Blue（强调/主按钮） | `#0088FF` (0,136,255) | `#0091FF` (0,145,255) |
| Green（成功） | `#34C759` (52,199,89) | `#30D158` (48,209,88) |
| Orange（警告） | `#FF8D28` (255,141,40) | `#FF9230` (255,146,48) |
| Red（危险） | `#FF383C` (255,56,60) | `#FF4245` (255,66,69) |
| Yellow | `#FFCC00` (255,204,0) | `#FFD600` (255,214,0) |

官方灰阶（有 RGB 出处，用于中性层级）：

| 用途 | 浅色 | 深色 |
|---|---|---|
| Gray 6（窗口底） | `#F2F2F7` | `#1C1C1E` |
| Gray 5（内嵌块） | `#E5E5EA` | `#2C2C2E` |
| Gray 4（分隔/表头） | `#D1D1D6` | `#3A3A3C` |

- [ ] B1 颜色走**语义**（label / secondaryLabel / separator / systemBlue…），不写死十六进制 → 项目内 351 处硬编码归零
- [ ] B2 同一颜色不表达两种含义（品牌色不当状态色用）
- [ ] B3 浅色 / 深色两套都提供；即使用户只用一套，两套也要定义 [HIG 原文：Even if your app ships in a single appearance mode, provide both light and dark colors]
- [ ] B4 语义色的语义不被挪用（separator 不当文字色、secondaryLabel 不当背景色）
- [ ] B5 大面积着色只给主按钮，一个视图里 prominent 按钮 ≤ 2 个 [HIG-Buttons]
- [ ] B6 状态不能只靠颜色区分（配文字或图形）

## C 材质与层级 [HIG-Materials]

- [ ] C1 **Liquid Glass 只上控件层与导航层**（侧栏、工具栏、浮层）；内容层用实底 / standard material [HIG 原文：Don't use Liquid Glass in the content layer]
- [ ] C2 侧栏、弹层这类"文字多的元素"用 regular 变体（模糊 + 提亮），不用 clear
- [ ] C3 clear 变体只用于视觉丰富背景之上的控件，且需补 35% 暗化层
- [ ] C4 玻璃上色克制：只给主要动作，不给一排控件都上色
- [ ] C5 Windows 上无 vibrancy，材质用 Electron `backgroundMaterial: 'mica'` 或 CSS 模拟；macOS 才走真 vibrancy

## D 控件 [HIG-Buttons]

- [ ] D1 控件高度只允许三档：22 / 28 / 32 px，同一行内控件等高
- [ ] D2 主按钮用强调色**实底**，不用渐变（渐变是模板感来源，已确认过一次）
- [ ] D3 主按钮的 primary 角色不给可破坏动作（删除类按钮永不做 primary）
- [ ] D4 每个按钮有按压态（`:active`），无按压态判不过
- [ ] D5 主次靠**样式**区分，不靠尺寸
- [ ] D6 圆角收敛为三档：控件 6 / 卡片与浮层 10 / 大容器 13；同层级只许一种

## E 交互与可访问性

- [ ] E1 键盘可达：Tab 能走到每个可操作元素，`:focus-visible` 有 3px 可见焦点环（keyboardFocusIndicatorColor）
- [ ] E2 动效统一 `cubic-bezier(0.32, 0.72, 0, 1)`，时长 150–250ms，不超过 300ms
- [ ] E3 图标与相邻文字的字重、尺寸成对（不出现 24px 图标配 11px 字）
- [ ] E4 密集数据表走 macOS 桌面密度（一行 ≤ 32px），不用 iOS 的 44px 触控密度
- [ ] E5 文本对比度：正文 ≥ 4.5:1，次要文字 ≥ 3:1

## 判定记录（每批填一次）

| 批次 | 日期 | 通过项 | 未通过项 + 实测值 | 截图 |
|---|---|---|---|---|
| 批次 0 地基 | — | — | — | — |
| 批次 1 大页 | — | — | — | — |
| 批次 2 中页 | — | — | — | — |
| 批次 3 小页 | — | — | — | — |
