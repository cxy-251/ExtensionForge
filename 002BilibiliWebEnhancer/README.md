# B站网页端增强助手 (`002BilibiliWebEnhancer`)

专为 Bilibili 网页端（`*.bilibili.com`）打造的轻量自用扩展。

**设计目标很明确：把 B 站还原成专一、干净的看视频工具**——优先解决「点击视频总开新标签页」「Steam Deck / 窄屏横向滚动条」「满屏大集成入口与卖课广告」三大痛点，其余细节作为按需可调的轻量辅助。

零远程代码、零统计上报、无 `background` 常驻后台、无构建步骤，全部逻辑透明可控。

---

## 安装与更新

1. 打开 Chrome / Edge 的 `chrome://extensions`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择 `002BilibiliWebEnhancer` 目录
4. 后续代码有更新时，在扩展卡片点击「重新加载」并刷新 B 站标签页即可

---

## 功能说明（按主次划分）

### 核心功能

#### 1. 同标签页打开（默认开启）
告别首页、搜索页、动态页、UP 主空间、收藏/历史、播放页推荐列表点一个视频就弹一个新标签页：
- **DOM 级清理**：通过 `MutationObserver` 与捕获阶段 `click` 监听，自动移除站内 `<a>` / `<area>` / `<form>` 的 `target="_blank"`（关闭开关时可即时恢复）。
- **`MAIN` 世界劫持**：在页面主环境拦截 `window.open()` 与脚本动态触发的 `HTMLAnchorElement.prototype.click()`，把 JS 强制新开标签的行为转为当前页跳转。
- **保留原生多标签习惯**：
  - 按住 `Ctrl` / `Cmd` / `Shift` 点击或鼠标**中键点击**时，正常在新标签页打开；
  - `passport.bilibili.com` / `pay.bilibili.com` 及带尺寸参数的弹窗自动豁免；
  - 弹窗面板可切换作用范围：`仅 B 站站内`（默认）或 `含外链`。

---

### 重点体验改造

#### 2. 极简布局与 Steam Deck 窄屏自适应（默认开启）
- **窄屏自适应（`responsiveLayout`）**：解除 B 站首页、搜索页、播放页、动态页、个人空间的 `min-width`（`1080px–1200px`）与 `--layout-padding` 限制，消除 1280×800（如 Steam Deck）及分屏窗口下的横向滚动条；同时把「换一换」按钮固定停靠到右下角，不撑出屏幕边界。
- **极简首页布局（`minimalHomepage`）**：隐藏顶部大横幅、视频分类栏（含向下滚动时出现的吸顶固定分类条 `.header-channel`）及首屏广告轮播（`.recommended-swipe`），打开首页直接呈现在顶部搜索栏与纯视频推荐流。
- **精简顶栏大集成入口（`cleanHeader`）**：隐藏游戏中心、会员购、漫画、赛事、下载客户端、大会员促销、创作中心、投稿等非观看入口，完整保留「首页」「个人头像（个人主页）」「消息」「动态」「收藏」「历史」。

#### 3. 广告与卖课内容净化（默认开启）
- **商业广告净化（`removeAds`）**：隐藏首页信息流广告卡、搜索页推广卡、播放页右侧/弹幕栏广告、动态广告、`adblock-tips` 提示条及 `cm.bilibili.com` / `game.bilibili.com` / `mall.bilibili.com` 等推广。
- **全站屏蔽「课堂 / 卖课」（`blockCheese`）**：从首页推荐流、搜索结果（`search.bilibili.com`）与视频页侧栏推荐中移除 `/cheese/` 及「课堂 / 付费课程」卡片。
- **跳过充电专属视频（`skipCharging`）**：在列表与合集中识别「充电专属」角标及接口返回的 `is_upower_exclusive` / `is_upower_preview` 标记并隐藏对应条目；若在播放页/连播中遇到 `.bpx-player-progress-preview-charging-tip.show` 或 `playurl` 充电试看信号，自动跳到下一个非充电视频（无下一集时自动返回，并防连续死循环）。
- **隐藏首页频道推广卡（`hideFloorCards`）**：仅在首页推荐流隐藏穿插的番剧、电视剧、电影、纪录片、综艺、直播等入口卡（不影响主动访问对应频道或搜索）。
- **净化搜索框（`cleanSearchBox`）**：隐藏热搜榜单并把推广占位词替换为「搜索视频...」，保留你自己的搜索历史。

---

### 附加辅助（按需开关）

- **隐藏页脚与多余悬浮挂件（`hideFooterAndWidgets`，默认开启）**：隐藏底部页脚链接区与右下角活动推广浮窗，保留「回到顶部」。
- **隐藏客户端与催登录条（`hidePrompts`，默认开启）**：隐藏下载提示与底栏催登录条（不影响主动点击「登录」）。
- **URL 追踪参数清理（`cleanUrl`，默认开启）**：通过 `pushState`/`replaceState` 劫持及点击/右键前清理 `spm_id_from`、`vd_source`、`from_source` 等埋点参数，保留 `p`、`t`、`bvid` 等有效参数。
- **播放器辅助**：
  - **屏蔽贴片与片尾遮罩（`hidePlayerOverlays`，默认开启）**：隐藏播放中互动投票/三连浮层及片尾推荐遮罩；
  - **自动锁定最高可用画质（`autoQuality`，默认开启）**：自动切至当前账号可用的最高非大会员/免登录画质，不降级已有的更高画质、不触发付费弹窗；
  - **记忆播放倍速（`rememberSpeed`，默认开启）**：记住手动切换的倍速，新开视频自动应用；
  - **自动画面模式与关闭自动连播（默认关闭）**：可按需开启进入视频自动宽屏 / 网页全屏，以及自动关闭右侧自动连播。

---

## 性能与资源开销说明

- **不轮询、不常驻后台**：无 `background` service worker；仅在 `*.bilibili.com` 页面生效。
- **样式与渲染零负担**：所有视觉隐藏与自适应布局均由 `styles.css` 原生 CSS 规则完成，浏览器直接跳过隐藏节点的排版与绘制（同时避免加载更多无效推荐弹窗与重复标签页内存占用）。
- **增量式 DOM 观察**：`MutationObserver` 跳过播放器高频内部 DOM（弹幕、进度条、计时器），仅对新增卡片或顶栏节点做局部一次性判定。
- **一次性播放器初始化**：画质、倍速、画面模式与自动连播开关在每次进入视频时只执行一次即停止定时器，不干涉后续手动操作。

---

## 文件结构

| 文件 | 运行环境 | 职责 |
|---|---|---|
| `manifest.json` | - | Manifest V3 配置，仅申请 `storage` 最小权限 |
| `content_main.js` | `MAIN` 世界 (`document_start`) | 劫持 `window.open`、`HTMLAnchorElement.prototype.click`、`history.pushState/replaceState`，识别修饰键/中键意图 |
| `content_isolated.js` | `ISOLATED` 世界 (`document_start`) | 同步配置、清理链接 `target` 与追踪参数、识别广告/卖课卡片与顶栏入口、执行一次性播放器辅助 |
| `styles.css` | 页面样式 | 由 `html[data-bili-enhancer-*="1"]` 属性控制的零延迟净化与窄屏自适应布局样式 |
| `popup.html/css/js` | 扩展弹窗 | 中文设置面板（浅色/深色自动适配），展示本页拦截与净化计数 |
| `PRIVACY.md` | - | 中英隐私说明 |
