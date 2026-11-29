---
name: html-slide-studio
description: Design and build self-contained interactive 16:9 HTML slide decks with mandatory visual theme confirmation before generating HTML.
---

# HTML Slide Studio

遵循以下两阶段工作流制作交互式 HTML 演示文稿。

## 阶段一：生成前必须向用户确认视觉主题

在编写任何 HTML / CSS / JS 文件之前，**必须**调用用户提问工具（`ask_user_question` / `AskUserQuestion` / `question`），向用户展示以下 4 个预定义视觉主题选项并等待用户选择：

1. **Editorial Daylight (Recommended)** — 暖白纸面底色（`#FAF7F2`）、炭黑衬线标题与克制赤陶点缀，适合文档与高可读性阅读
2. **Midnight Blueprint** — 深蓝靛黑技术蓝图背景（`#0B1220` / `#111C33`）、细青色网格与亮白/冰青高对比排版，适合工程架构与技术发布
3. **Swiss Minimal** — 纯白高留白瑞士网格（`#FFFFFF`）、深黑无衬线排版与高饱和朱红强调卡片
4. **Forest Studio** — 深墨绿底色（`#10231C`）、暖米色正文与琥珀金强调色，适合品牌与产品叙事

可在同一次提问中附带第二个问题，询问**受众或末页备注偏好**，提供常见预设选项以及一个 `自定义 (Custom)` 选项供用户输入具体说明。

> 严禁跳过提问步骤直接默认生成页面；必须严格按照用户最终返回的选择与补充说明来执行阶段二。

## 阶段二：按用户选择的主题构建单文件 HTML Slide

1. **严格落实所选主题配色与视觉语言**：
   - 若用户选择 **Editorial Daylight**：采用暖白背景 `#FAF7F2`、深炭文字 `#1C1917`、赤陶点缀 `#C2410C`。
   - 若用户选择 **Midnight Blueprint**：采用深蓝靛黑底色 `#0B1220` 与卡片面 `#111C33`、微弱青色工程网格背景（`rgba(56, 189, 248, 0.08)`）、亮白主标题 `#F8FAFC`、冰青强调色 `#38BDF8` / `#22D3EE` 与清晰的数据可视化卡片。
   - 若用户选择 **Swiss Minimal**：采用纯白背景 `#FFFFFF`、深黑 `#111111` 粗体网格排版与朱红 `#DC2626` 点缀。
   - 若用户选择 **Forest Studio**：采用深墨绿背景 `#10231C`、暖米色文字 `#F5F0E6` 与琥珀金 `#F59E0B` 强调色。
   - 若用户补充了受众或末页备注说明，必须将其自然融入封面副标题、页脚或末页评审议题中。

2. **页面与交互规范**：
   - 输出单文件自包含 HTML，内联全部 CSS 与 JS，不依赖外部 CDN。
   - 保持 16:9 演示画布比例，每一页内容清晰聚焦、留白合理、无文字重叠或溢出裁剪。
   - 提供完整的键盘导航（`ArrowRight` / `ArrowLeft` / `Space`）、可见的上/下一页按钮、页码指示（如 `1 / 7`）与底部进度条。
   - 为性能数据、架构层次与上线时间轴使用清晰的结构化卡片、SVG 示意图或对比条形图，避免大段纯文本堆砌。
