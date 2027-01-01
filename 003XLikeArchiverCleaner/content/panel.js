/*
 * 隔离世界（ISOLATED world）脚本：控制面板、推主去重去频管理、安全反选喜欢调度器与导出。
 *
 * 核心设计：
 * 1. 挂载于 Shadow DOM 中，完全隔离 X 网页自身 CSS 与 DOM 变动；
 * 2. 识别当前是否处于 /<用户名>/likes 点赞页；
 * 3. 接收 inject.js 传来的推文元数据：
 *    - 含有照片且无视频（isImageTweet）：记录该推主 @username（去重入库持久化到 chrome.storage.local）；
 *    - 含有视频（isVideoTweet）或纯文字（isOtherTweet）：不记录推主；
 * 4. 防封控拟真取消点赞引擎：
 *    - 在 DOM 中定位对应推文的 [data-testid="unlike"] 按钮并触发原生点击；
 *    - 每次取消间隔 2.0s ~ 3.6s 随机高斯抖动；
 *    - 每满 35 条强制进入 45s~60s 微休眠降温；
 * 5. 导出：
 *    - 一键复制 @用户名 列表（纯文本，一行一个，直供 omniHub X 下载）；
 *    - 导出 .txt 文本文件；
 *    - 推主抽屉实时预览与单个剔除。
 */
(() => {
  "use strict";
  if (window.__xLikeCleanerPanelLoaded) return;
  window.__xLikeCleanerPanelLoaded = true;

  const TAG_INJECT = "x-like-cleaner-inject";
  const TAG_CONTENT = "x-like-cleaner-content";
  const STORAGE_KEY_CREATORS = "x_like_creators_map";
  const STORAGE_KEY_STATS = "x_like_stats";

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (min, max) => Math.floor(min + Math.random() * (max - min));

  // 全局状态
  const S = {
    onLikesPage: false,
    pageOwner: "",
    running: false,
    paused: false,
    cooldownUntil: 0,
    statusText: "就绪",
    scannedTotal: 0,
    imageTweets: 0,
    videoTweets: 0,
    otherTweets: 0,
    unlikedCount: 0,
    batchCountSincePause: 0,
    creators: new Map(), // handle (@username) -> { handle, name, avatar, count, updatedAt }
    seenTweetIds: new Set(),
    collapsed: false,
    drawerOpen: false,
    idleScrollRounds: 0
  };

  function isLikesPage() {
    const path = location.pathname.toLowerCase();
    // 兼容 /i/history/likes, /i/likes, /username/likes 等所有包含 likes 的点赞历史页面
    if (path.includes("/likes")) {
      const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,30})\/likes/i);
      S.pageOwner = (m && m[1].toLowerCase() !== "i") ? m[1] : "history";
      return true;
    }
    return false;
  }

  // ---------- 持久化存储 ----------

  async function loadStorage() {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEY_CREATORS, STORAGE_KEY_STATS]);
      if (data[STORAGE_KEY_CREATORS] && typeof data[STORAGE_KEY_CREATORS] === "object") {
        for (const [handle, c] of Object.entries(data[STORAGE_KEY_CREATORS])) {
          S.creators.set(handle, c);
        }
      }
      if (data[STORAGE_KEY_STATS]) {
        S.unlikedCount = data[STORAGE_KEY_STATS].unlikedTotal || 0;
      }
    } catch (_) {}
  }

  async function saveCreators() {
    try {
      const obj = {};
      for (const [handle, c] of S.creators.entries()) {
        obj[handle] = c;
      }
      await chrome.storage.local.set({ [STORAGE_KEY_CREATORS]: obj });
    } catch (_) {}
  }

  async function saveStats() {
    try {
      await chrome.storage.local.set({
        [STORAGE_KEY_STATS]: {
          unlikedTotal: S.unlikedCount,
          lastUpdated: Date.now()
        }
      });
    } catch (_) {}
  }

  // ---------- 接收 inject 拦截的 Likes 响应 ----------

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== TAG_INJECT) return;
    if (ev.data.type === "LIKES_BATCH" && Array.isArray(ev.data.tweets)) {
      handleIncomingTweets(ev.data.tweets);
    }
  });

  function handleIncomingTweets(tweets) {
    let newCreators = 0;
    for (const t of tweets) {
      if (S.seenTweetIds.has(t.id)) continue;
      S.seenTweetIds.add(t.id);
      S.scannedTotal++;

      if (t.isImageTweet) {
        S.imageTweets++;
        if (t.handle) {
          const handle = t.handle.toLowerCase();
          const existing = S.creators.get(handle);
          if (!existing) {
            S.creators.set(handle, {
              handle,
              name: t.name || t.screenName,
              avatar: t.avatar || "",
              count: 1,
              updatedAt: Date.now()
            });
            newCreators++;
          } else {
            existing.count = (existing.count || 1) + 1;
            existing.updatedAt = Date.now();
            if (t.avatar && !existing.avatar) existing.avatar = t.avatar;
          }
        }
      } else if (t.isVideoTweet) {
        S.videoTweets++;
      } else {
        S.otherTweets++;
      }
    }

    if (newCreators > 0) {
      saveCreators();
    }
    updateUI();
  }

  const processedTargets = new WeakSet();

  function findNextTarget() {
    // 1. 优先获取页面中的推文卡片容器
    const articles = Array.from(
      document.querySelectorAll('article[data-testid="tweet"], article, [data-testid="cellInnerDiv"]')
    );

    for (const art of articles) {
      if (processedTargets.has(art)) continue;

      let btn = null;

      // a. 优先尝试标准的 unlike 标识
      btn = art.querySelector(
        '[data-testid="unlike"], button[aria-label*="Unlike"], button[aria-label*="取消喜欢"], button[aria-label*="已喜欢"]'
      );

      // b. 尝试从互动操作栏寻找
      if (!btn) {
        const group = art.querySelector('[role="group"]');
        if (group) {
          const btns = Array.from(group.querySelectorAll('button, [role="button"]'));
          for (const b of btns) {
            const tid = (b.getAttribute("data-testid") || "").toLowerCase();
            const aria = (b.getAttribute("aria-label") || "").toLowerCase();
            if (
              tid.includes("unlike") ||
              aria.includes("unlike") ||
              aria.includes("取消喜欢") ||
              aria.includes("已喜欢")
            ) {
              btn = b;
              break;
            }
            // 检查心形 SVG 颜色（粉红高亮）
            const svg = b.querySelector("svg");
            if (svg) {
              const col = window.getComputedStyle(svg).color || "";
              const fill = window.getComputedStyle(svg).fill || "";
              if (
                col.includes("249, 24, 128") ||
                fill.includes("249, 24, 128") ||
                col.includes("224, 36, 94") ||
                fill.includes("224, 36, 94")
              ) {
                btn = b;
                break;
              }
            }
          }
          // 在点赞历史页，如果未命中 unlike，第 3 个按钮（like）就是点赞状态
          if (!btn) {
            btn = group.querySelector('[data-testid="like"]');
          }
        }
      }

      // c. 保底在整个 article 内部查找 [data-testid="like"]
      if (!btn) {
        btn = art.querySelector('[data-testid="like"]');
      }

      if (btn && !processedTargets.has(btn)) {
        return { article: art, button: btn };
      }
    }

    // 2. 如果推文卡片容器选择器未命中，全局扫描所有可能的按钮
    const globalBtns = Array.from(
      document.querySelectorAll(
        '[data-testid="unlike"], button[aria-label*="Unlike"], button[aria-label*="取消喜欢"], button[aria-label*="已喜欢"], [data-testid="like"]'
      )
    );
    for (const b of globalBtns) {
      if (!processedTargets.has(b)) {
        const art = b.closest("article") || b.parentElement;
        return { article: art, button: b };
      }
    }

    return null;
  }

  // ---------- 拟真反选点赞执行器 ----------

  async function startEngine() {
    if (S.running) return;
    S.running = true;
    S.paused = false;
    S.idleScrollRounds = 0;
    S.statusText = "正在扫描与反选...";
    updateUI();

    try {
      while (S.running) {
        if (S.paused) {
          S.statusText = "已暂停";
          updateUI();
          await sleep(500);
          continue;
        }

        // 检查冷却状态
        const now = Date.now();
        if (now < S.cooldownUntil) {
          const remainSec = Math.ceil((S.cooldownUntil - now) / 1000);
          S.statusText = `防封控冷却中 (${remainSec}s)...`;
          updateUI();
          await sleep(1000);
          continue;
        }

        // 在当前视口中寻找目标推文
        const target = findNextTarget();
        if (target && target.button) {
          S.idleScrollRounds = 0;
          processedTargets.add(target.button);
          if (target.article) processedTargets.add(target.article);

          console.log("[X点赞管家] 找到点赞目标推文，开始执行反选...", target);
          await processUnlikeClick(target.button, target.article);

          // 拟真安全间隔 (2.0s ~ 3.6s 随机抖动)
          const delay = rand(2000, 3600);
          S.statusText = `已取消 ${S.unlikedCount} 条，拟真等待中 (${(delay / 1000).toFixed(1)}s)...`;
          updateUI();
          await sleep(delay);

          // 每满 35 次，触发 45s~60s 微休眠
          S.batchCountSincePause++;
          if (S.batchCountSincePause >= 35) {
            S.batchCountSincePause = 0;
            const cooldownMs = rand(45000, 60000);
            S.cooldownUntil = Date.now() + cooldownMs;
            S.statusText = `满 35 条微休眠降温中...`;
            updateUI();
            continue;
          }
        } else {
          // 当前视口中没有已赞按钮，平滑向下滚屏加载新推文
          S.idleScrollRounds++;
          S.statusText = `向下探测新推文 (第 ${S.idleScrollRounds}/25 轮)...`;
          updateUI();

          window.scrollBy({ top: Math.floor(window.innerHeight * 0.85), behavior: "smooth" });
          if (document.scrollingElement) {
            document.scrollingElement.scrollTop += Math.floor(window.innerHeight * 0.85);
          }
          try {
            window.dispatchEvent(new Event("scroll", { bubbles: true }));
            document.dispatchEvent(new Event("scroll", { bubbles: true }));
          } catch (_) {}
          await sleep(rand(1800, 2600));

          if (S.idleScrollRounds > 25) {
            // 连续多次滑动没找到任何新按钮
            S.statusText = "已滚动到底部或等待推特加载中";
            S.running = false;
            updateUI();
            break;
          }
        }
      }
    } catch (err) {
      console.error("[X点赞管家] 执行异常", err);
      S.statusText = `异常停止: ${err.message || err}`;
      S.running = false;
      updateUI();
    }
  }

  function stopEngine() {
    S.running = false;
    S.paused = false;
    S.statusText = "已停止";
    updateUI();
  }

  function pauseEngine() {
    S.paused = !S.paused;
    S.statusText = S.paused ? "已暂停" : "继续运行...";
    updateUI();
  }

  function inspectArticleTweet(target) {
    try {
      const article =
        target.closest('article[data-testid="tweet"]') ||
        target.closest("article") ||
        target.closest('[data-testid="cellInnerDiv"]');
      if (!article) return;

      // 1. 从 DOM 中提取博主 handle (@username)
      const userBlock = article.querySelector('[data-testid="User-Name"]');
      let handle = "";
      let name = "";
      if (userBlock) {
        const userLinks = Array.from(userBlock.querySelectorAll('a[href^="/"]'));
        for (const a of userLinks) {
          const href = a.getAttribute("href") || "";
          const m = href.match(/^\/([A-Za-z0-9_]{1,30})$/);
          if (m && m[1].toLowerCase() !== "home" && m[1].toLowerCase() !== "explore") {
            handle = `@${m[1].toLowerCase()}`;
            name = a.textContent.trim() || m[1];
            break;
          }
        }
      }

      // 2. 检查媒体类型：有视频则不收录；有图片且无视频才收录
      const hasVideo = !!article.querySelector('video, [data-testid="videoPlayer"], [data-testid="videoComponent"]');
      const hasPhoto = !!article.querySelector('[data-testid="tweetPhoto"], img[src*="format=jpg"], img[src*="format=png"], img[src*="format=webp"], img[src*="media"]');

      if (hasPhoto && !hasVideo && handle) {
        const existing = S.creators.get(handle);
        if (!existing) {
          S.creators.set(handle, {
            handle,
            name,
            avatar: "",
            count: 1,
            updatedAt: Date.now()
          });
          saveCreators();
          updateUI();
        } else {
          existing.count = (existing.count || 1) + 1;
          existing.updatedAt = Date.now();
        }
      }
    } catch (_) {}
  }

  async function processUnlikeClick(target, article) {
    try {
      if (article) {
        inspectArticleTweet(article);
      } else {
        inspectArticleTweet(target);
      }

      const btn = target.closest('button, [role="button"]') || target;
      btn.scrollIntoView({ behavior: "smooth", block: "center" });
      await sleep(rand(180, 320));

      const opts = { bubbles: true, cancelable: true, view: window };
      btn.dispatchEvent(new PointerEvent("pointerdown", opts));
      btn.dispatchEvent(new MouseEvent("mousedown", opts));
      btn.dispatchEvent(new PointerEvent("pointerup", opts));
      btn.dispatchEvent(new MouseEvent("mouseup", opts));
      btn.click();

      S.unlikedCount++;
      saveStats();
    } catch (e) {
      console.warn("[X点赞管家] 点击取消点赞按钮失败", e);
    }
  }

  // ---------- 导出与复制清单 ----------

  function getCleanHandleList() {
    const list = Array.from(S.creators.keys())
      .map((h) => h.trim())
      .filter((h) => h.startsWith("@") && h.length > 1);
    list.sort();
    return list;
  }

  async function copyHandlesToClipboard(btn) {
    const handles = getCleanHandleList();
    if (handles.length === 0) {
      alert("当前尚未抓取到发图推主，请先滚动扫描你的点赞页！");
      return;
    }
    const text = handles.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = `✅ 已复制 ${handles.length} 位推主！`;
      setTimeout(() => {
        btn.textContent = "📋 复制 @推主 清单 (进 omniHub)";
      }, 2500);
    } catch (_) {
      // 降级使用 textarea 复制
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      btn.textContent = `✅ 已复制 ${handles.length} 位推主！`;
      setTimeout(() => {
        btn.textContent = "📋 复制 @推主 清单 (进 omniHub)";
      }, 2500);
    }
  }

  function exportHandlesAsTxt() {
    const handles = getCleanHandleList();
    if (handles.length === 0) {
      alert("当前推主名单为空！");
      return;
    }
    const text = handles.join("\n") + "\n";
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    a.href = url;
    a.download = `x_image_creators_${date}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function clearStoredCreators() {
    if (!confirm(`确定要清空已存的 ${S.creators.size} 位推主记录吗？此操作不可逆。`)) return;
    S.creators.clear();
    saveCreators();
    updateUI();
  }

  function removeSingleCreator(handle) {
    S.creators.delete(handle);
    saveCreators();
    updateUI();
  }

  // ---------- 渲染 Shadow DOM 控制面板 ----------

  let shadowRoot = null;

  function renderPanel() {
    const onLikes = isLikesPage();
    let host = document.getElementById("x-like-cleaner-host");

    // 不在点赞页面时彻底销毁物理 DOM 节点，不留任何隐藏标签，不占用任何页面资源
    if (!onLikes) {
      if (S.running) stopEngine();
      if (host) {
        host.remove();
        shadowRoot = null;
      }
      return;
    }

    if (!host) {
      host = document.createElement("div");
      host.id = "x-like-cleaner-host";
      document.body.appendChild(host);
      shadowRoot = host.attachShadow({ mode: "open" });
    }

    const style = `
      :host {
        position: fixed;
        right: 20px;
        bottom: 20px;
        z-index: 999999;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        font-size: 13px;
        color: #e7e9ea;
        line-height: 1.4;
      }
      .card {
        width: 320px;
        background: #16181c;
        border: 1px solid #2f3336;
        border-radius: 16px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
        overflow: hidden;
        transition: all 0.2s ease;
      }
      .card.collapsed {
        width: auto;
        border-radius: 24px;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        background: #1d1f23;
        border-bottom: 1px solid #2f3336;
        user-select: none;
      }
      .title {
        font-weight: 700;
        font-size: 13px;
        color: #1d9bf0;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .header-actions {
        display: flex;
        gap: 8px;
      }
      .icon-btn {
        background: transparent;
        border: none;
        color: #71767b;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 12px;
      }
      .icon-btn:hover {
        color: #e7e9ea;
        background: #2f3336;
      }
      .body {
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .tip-warn {
        background: rgba(244, 33, 46, 0.15);
        color: #f4212e;
        padding: 8px 10px;
        border-radius: 8px;
        font-size: 12px;
        border: 1px solid rgba(244, 33, 46, 0.3);
      }
      .stats-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      .stat-box {
        background: #202327;
        padding: 8px 10px;
        border-radius: 10px;
        border: 1px solid #2f3336;
      }
      .stat-label {
        color: #71767b;
        font-size: 11px;
      }
      .stat-val {
        font-size: 16px;
        font-weight: 700;
        color: #e7e9ea;
        margin-top: 2px;
      }
      .stat-val.highlight {
        color: #00ba7c;
      }
      .stat-val.danger {
        color: #f4212e;
      }
      .status-bar {
        padding: 6px 10px;
        background: #202327;
        border-radius: 8px;
        font-size: 12px;
        color: #1d9bf0;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .action-row {
        display: flex;
        gap: 8px;
      }
      .btn {
        flex: 1;
        padding: 8px 12px;
        border-radius: 9999px;
        font-weight: 600;
        font-size: 12px;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: opacity 0.2s;
      }
      .btn:hover {
        opacity: 0.9;
      }
      .btn-primary {
        background: #1d9bf0;
        color: #fff;
      }
      .btn-danger {
        background: #f4212e;
        color: #fff;
      }
      .btn-secondary {
        background: #2f3336;
        color: #e7e9ea;
      }
      .btn-success {
        background: #00ba7c;
        color: #fff;
      }
      .drawer {
        max-height: 180px;
        overflow-y: auto;
        background: #000;
        border: 1px solid #2f3336;
        border-radius: 8px;
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .creator-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 8px;
        background: #16181c;
        border-radius: 6px;
        font-size: 11px;
      }
      .creator-name {
        color: #1d9bf0;
        font-family: monospace;
      }
      .creator-badge {
        color: #71767b;
      }
      .creator-del {
        background: none;
        border: none;
        color: #71767b;
        cursor: pointer;
        font-size: 11px;
      }
      .creator-del:hover {
        color: #f4212e;
      }
      .collapsed-pill {
        padding: 8px 14px;
        background: #1d9bf0;
        color: #fff;
        font-weight: 700;
        border-radius: 20px;
        cursor: pointer;
        box-shadow: 0 4px 12px rgba(29, 155, 240, 0.4);
      }
    `;

    if (S.collapsed) {
      shadowRoot.innerHTML = `
        <style>${style}</style>
        <div class="collapsed-pill" id="btn-expand">
          ✦ X点赞管家 (${S.creators.size}位推主 / 已消${S.unlikedCount})
        </div>
      `;
      shadowRoot.getElementById("btn-expand").onclick = () => {
        S.collapsed = false;
        renderPanel();
      };
      return;
    }

    const creatorsList = Array.from(S.creators.values()).slice(0, 100);

    shadowRoot.innerHTML = `
      <style>${style}</style>
      <div class="card">
        <div class="header">
          <div class="title">
            <span>✦</span> X点赞清理 & 发图推主归档
          </div>
          <div class="header-actions">
            <button class="icon-btn" id="btn-collapse" title="折叠面板">一</button>
          </div>
        </div>

        <div class="body">
          <div class="stats-grid">
            <div class="stat-box">
              <div class="stat-label">发图推主 (已去重)</div>
              <div class="stat-val highlight">${S.creators.size} 位</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">已反选取消赞</div>
              <div class="stat-val danger">${S.unlikedCount} 条</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">已扫图文推文</div>
              <div class="stat-val">${S.imageTweets}</div>
            </div>
            <div class="stat-box">
              <div class="stat-label">视频/其他推文</div>
              <div class="stat-val">${S.videoTweets + S.otherTweets}</div>
            </div>
          </div>

          <div class="status-bar">
            <span>状态: ${S.statusText}</span>
            <span style="font-size: 11px; color: #71767b;">已扫 ${S.scannedTotal} 条</span>
          </div>

          <!-- 主控制按钮 -->
          <div class="action-row">
            ${
              !S.running
                ? `<button class="btn btn-primary" id="btn-start">
                     ▶ 开始自动清理与收集
                   </button>`
                : `<button class="btn btn-secondary" id="btn-pause">
                     ${S.paused ? "▶ 继续运行" : "⏸ 暂停"}
                   </button>
                   <button class="btn btn-danger" id="btn-stop">
                     ⏹ 停止
                   </button>`
            }
          </div>

          <!-- omniHub 对接导出区 -->
          <div class="action-row">
            <button class="btn btn-success" id="btn-copy" title="复制纯文本 @用户名 清单，每行一个，直供 omniHub X 下载">
              📋 复制 @推主 清单 (进 omniHub)
            </button>
          </div>

          <div class="action-row">
            <button class="btn btn-secondary" id="btn-export-txt">
              💾 导出 .txt
            </button>
            <button class="btn btn-secondary" id="btn-toggle-drawer">
              ${S.drawerOpen ? "收起推主" : `查看推主 (${S.creators.size})`}
            </button>
            <button class="btn btn-secondary" id="btn-clear" title="清空已存名单" style="flex: 0.6; color: #f4212e;">
              🗑️
            </button>
          </div>

          ${
            S.drawerOpen
              ? `
              <div class="drawer">
                ${
                  creatorsList.length === 0
                    ? `<div style="text-align: center; color: #71767b; padding: 10px;">暂未抓到发图推主</div>`
                    : creatorsList
                        .map(
                          (c) => `
                        <div class="creator-item">
                          <span class="creator-name">${c.handle}</span>
                          <span class="creator-badge">${c.count}图</span>
                          <button class="creator-del" data-handle="${c.handle}" title="剔除">✕</button>
                        </div>
                      `
                        )
                        .join("")
                }
              </div>
            `
              : ""
          }
        </div>
      </div>
    `;

    // 绑定事件
    shadowRoot.getElementById("btn-collapse").onclick = () => {
      S.collapsed = true;
      renderPanel();
    };

    const startBtn = shadowRoot.getElementById("btn-start");
    if (startBtn) startBtn.onclick = startEngine;

    const pauseBtn = shadowRoot.getElementById("btn-pause");
    if (pauseBtn) pauseBtn.onclick = pauseEngine;

    const stopBtn = shadowRoot.getElementById("btn-stop");
    if (stopBtn) stopBtn.onclick = stopEngine;

    const copyBtn = shadowRoot.getElementById("btn-copy");
    if (copyBtn) copyBtn.onclick = () => copyHandlesToClipboard(copyBtn);

    const exportTxtBtn = shadowRoot.getElementById("btn-export-txt");
    if (exportTxtBtn) exportTxtBtn.onclick = exportHandlesAsTxt;

    const drawerBtn = shadowRoot.getElementById("btn-toggle-drawer");
    if (drawerBtn)
      drawerBtn.onclick = () => {
        S.drawerOpen = !S.drawerOpen;
        renderPanel();
      };

    const clearBtn = shadowRoot.getElementById("btn-clear");
    if (clearBtn) clearBtn.onclick = clearStoredCreators;

    shadowRoot.querySelectorAll(".creator-del").forEach((btn) => {
      btn.onclick = (e) => {
        const handle = e.target.getAttribute("data-handle");
        if (handle) removeSingleCreator(handle);
      };
    });
  }

  function updateUI() {
    renderPanel();
  }

  // ---------- 页面路由变化监听 ----------

  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      if (isLikesPage()) {
        init();
      } else {
        const host = document.getElementById("x-like-cleaner-host");
        if (host) {
          if (S.running) stopEngine();
          host.remove();
          shadowRoot = null;
        }
      }
    }
  }, 800);

  // ---------- 初始化启动 ----------

  async function init() {
    // 只有在点赞页面才加载数据并挂载 DOM 节点；普通页面直接退出，绝不侵入 DOM
    if (!isLikesPage()) {
      return;
    }
    await loadStorage();
    renderPanel();

    // 通知 inject.js 握手
    window.postMessage({ source: TAG_CONTENT, type: "READY" }, "*");
  }

  init();
})();
