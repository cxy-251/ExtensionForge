(function () {
  "use strict";

  if (window.__BILI_ENHANCER_ISOLATED_LOADED__) return;
  window.__BILI_ENHANCER_ISOLATED_LOADED__ = true;

  // ---------- 配置与状态 ----------
  const STORAGE_KEY = "biliEnhancerConfig";
  const DEFAULT_CONFIG = {
    enabled: true,
    sameTab: true,
    sameTabScope: "bilibili",
    removeAds: true,
    blockCheese: true,
    skipCharging: true,
    hideFloorCards: true,
    cleanHeader: true,
    minimalHomepage: true,
    hideFooterAndWidgets: true,
    cleanSearchBox: true,
    hidePrompts: true,
    cleanUrl: true,
    responsiveLayout: true,
    hidePlayerOverlays: true,
    autoQuality: true,
    rememberSpeed: true,
    savedSpeed: 1,
    playerMode: "none",
    disableAutoNext: false
  };

  let config = Object.assign({}, DEFAULT_CONFIG);
  const stats = {
    interceptedCount: 0,
    hiddenAdsCount: 0
  };

  // ---------- 追踪参数与域名规则 ----------
  const TRACKING_PARAMS = new Set([
    "spm_id_from",
    "from_source",
    "from_spmid",
    "vd_source",
    "share_source",
    "share_medium",
    "share_plat",
    "share_session_id",
    "share_tag",
    "share_from",
    "bbid",
    "ts",
    "buvid",
    "is_story_h5",
    "p_from",
    "unique_k",
    "seid",
    "search_source",
    "csource",
    "launch_id",
    "hotRank",
    "visit_id",
    "live_from",
    "broadcast_type"
  ]);

  const EXCLUDED_HOSTS = new Set([
    "passport.bilibili.com",
    "pay.bilibili.com"
  ]);

  function isBilibiliHost(hostname) {
    return (
      hostname === "bilibili.com" ||
      hostname.endsWith(".bilibili.com") ||
      hostname === "b23.tv"
    );
  }

  function shouldForceSameTab(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith("#")) return false;
    if (/^(about:blank|javascript:|blob:|data:|mailto:|tel:)/i.test(trimmed)) {
      return false;
    }

    let url;
    try {
      url = new URL(trimmed, window.location.href);
    } catch (_) {
      return false;
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    if (EXCLUDED_HOSTS.has(url.hostname)) {
      return false;
    }
    if (config.sameTabScope === "bilibili") {
      return isBilibiliHost(url.hostname);
    }
    return true;
  }

  function cleanTrackingUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
    let url;
    try {
      url = new URL(rawUrl, window.location.href);
    } catch (_) {
      return rawUrl;
    }
    if (!isBilibiliHost(url.hostname)) return rawUrl;

    let changed = false;
    for (const key of Array.from(url.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    return changed ? url.toString() : rawUrl;
  }

  // ---------- 同步配置到 DOM 与 MAIN 世界 ----------
  function applyRootFlags() {
    const root = document.documentElement;
    if (!root) return;

    if (config.enabled && config.removeAds) {
      root.setAttribute("data-bili-enhancer-ads", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-ads");
    }

    if (config.enabled && config.hideFloorCards) {
      root.setAttribute("data-bili-enhancer-floors", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-floors");
    }

    if (config.enabled && config.blockCheese) {
      root.setAttribute("data-bili-enhancer-cheese", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-cheese");
    }

    if (config.enabled && config.skipCharging) {
      root.setAttribute("data-bili-enhancer-skip-charging", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-skip-charging");
    }

    if (config.enabled && config.cleanHeader) {
      root.setAttribute("data-bili-enhancer-header", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-header");
    }

    if (config.enabled && config.minimalHomepage) {
      root.setAttribute("data-bili-enhancer-minimal", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-minimal");
    }

    if (config.enabled && config.cleanSearchBox) {
      root.setAttribute("data-bili-enhancer-search", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-search");
    }

    if (config.enabled && config.hideFooterAndWidgets) {
      root.setAttribute("data-bili-enhancer-clean-chrome", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-clean-chrome");
    }

    if (config.enabled && config.hidePlayerOverlays) {
      root.setAttribute("data-bili-enhancer-overlays", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-overlays");
    }

    if (config.enabled && config.hidePrompts) {
      root.setAttribute("data-bili-enhancer-prompts", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-prompts");
    }

    if (config.enabled && config.responsiveLayout) {
      root.setAttribute("data-bili-enhancer-responsive", "1");
    } else {
      root.removeAttribute("data-bili-enhancer-responsive");
    }
  }

  function syncToMain() {
    const json = JSON.stringify(config);
    if (document.documentElement) {
      document.documentElement.dataset.biliEnhancerConfig = json;
    }
    window.dispatchEvent(new CustomEvent("__bili_enhancer_sync__", { detail: json }));
  }

  // ---------- 链接 target 清理（禁止总是新开标签页） ----------
  function isBlankTarget(target) {
    return Boolean(
      target &&
        target !== "_self" &&
        target !== "_top" &&
        target !== "_parent"
    );
  }

  function processElementTarget(el) {
    if (!config.enabled || !config.sameTab) return;
    if (!el || el.nodeType !== 1) return;

    const tag = el.tagName;
    if (tag === "A" || tag === "AREA") {
      if (el.hasAttribute("download")) return;
      const target = el.getAttribute("target");
      if (isBlankTarget(target) && shouldForceSameTab(el.href)) {
        el.removeAttribute("target");
        el.dataset.biliWasBlank = "1";
      }
    } else if (tag === "FORM") {
      const target = el.getAttribute("target");
      const action = el.getAttribute("action") || window.location.href;
      if (isBlankTarget(target) && shouldForceSameTab(action)) {
        el.removeAttribute("target");
      }
    }
  }

  function scanLinks(root) {
    if (!config.enabled || !config.sameTab || !root || root.nodeType !== 1) return;
    processElementTarget(root);
    const list = root.querySelectorAll("a[target], area[target], form[target]");
    for (let i = 0; i < list.length; i++) {
      processElementTarget(list[i]);
    }
  }

  function restoreLinksIfNeeded() {
    if (!document.documentElement) return;
    if (config.enabled && config.sameTab) return;
    const list = document.querySelectorAll('[data-bili-was-blank="1"]');
    for (let i = 0; i < list.length; i++) {
      list[i].setAttribute("target", "_blank");
    }
  }

  // ---------- 广告与推广卡片精准识别 ----------
  const GRID_CARD_SELECTOR =
    ".feed-card, .bili-feed-card, .floor-single-card, .bili-live-card, .bili-dyn-list__item, .video-list-item, .col_3, .col_4";
  const VIDEO_OR_GRID_CARD_SELECTOR =
    ".feed-card, .bili-feed-card, .floor-single-card, .bili-live-card, .bili-video-card, .bili-dyn-list__item, .video-list-item, .col_3, .col_4, .video-page-card-small, .video-page-operator-card, .cheese-card, .video-pod__item";

  const chargingBvids = new Set();

  function extractBvidFromHref(href) {
    if (!href || typeof href !== "string") return "";
    const m = href.match(/\/video\/(BV[\w]+)/);
    return m ? m[1] : "";
  }

  function getCardBvid(card) {
    if (!card || card.nodeType !== 1) return "";
    const key = card.getAttribute("data-key");
    if (key && key.startsWith("BV")) return key;
    const links = card.querySelectorAll('a[href*="/video/BV"]');
    for (let i = 0; i < links.length; i++) {
      const bv = extractBvidFromHref(links[i].href);
      if (bv) return bv;
    }
    return "";
  }

  const AD_MARKER_SELECTOR = [
    ".bili-video-card__info--ad",
    ".bili-video-card__info--ad-text",
    ".bili-video-card__info--ad-img",
    ".bili-video-card__info--creative-ad",
    ".bili-video-card__info--ad-icon",
    ".bili-video-card__stats--ad",
    ".ad-report",
    ".ad-card",
    ".ad-floor-exp",
    ".ad-feedback-entry",
    ".brand-ad-list",
    ".activity-game-list",
    ".activity-card",
    ".bili-dyn-ads",
    "#slide_ad",
    ".slide-ad-exp",
    ".video-card-ad-small",
    ".pop-live-small-mode",
    ".eva-extension-area",
    ".activity-m-v1",
    ".vcd",
    'a[href*="cm.bilibili.com"]',
    'a[href*="ad.bilibili.com"]',
    '[data-target-url*="cm.bilibili.com"]'
  ].join(", ");

  const AD_BADGE_TEXTS = new Set([
    "广告",
    "创作推广",
    "商业推广",
    "精选广告",
    "广告推广",
    "品牌广告",
    "赞助"
  ]);

  const FLOOR_BADGE_TEXTS = new Set([
    "番剧",
    "国创",
    "电视剧",
    "电影",
    "纪录片",
    "综艺",
    "课堂",
    "漫画",
    "直播",
    "赛事"
  ]);

  const CHEESE_BADGE_TEXTS = new Set([
    "课堂",
    "付费",
    "付费课程",
    "精品课"
  ]);

  const CHARGING_BADGE_TEXTS = new Set([
    "充电专属",
    "充电"
  ]);

  function getOuterCard(el) {
    if (!el || el.nodeType !== 1) return el;
    return (
      el.closest(GRID_CARD_SELECTOR) ||
      el.closest(".bili-video-card, .video-page-card-small, .video-page-operator-card, .video-pod__item") ||
      el
    );
  }

  function markHiddenCard(container, attrName) {
    if (!container || container.nodeType !== 1) return;
    if (container.getAttribute(attrName) !== "1") {
      container.setAttribute(attrName, "1");
    }
    if (container.dataset.biliHiddenCounted !== "1") {
      container.dataset.biliHiddenCounted = "1";
      stats.hiddenAdsCount += 1;
    }
  }

  function isHomepage() {
    return window.location.pathname === "/";
  }

  function checkCardAsAd(card) {
    if (!card || card.nodeType !== 1) return false;

    if (card.matches(AD_MARKER_SELECTOR) || card.querySelector(AD_MARKER_SELECTOR)) {
      return true;
    }

    // 检查角标/底部信息区的纯文本广告标识（不检查视频标题，防止误伤）
    const metaNodes = card.querySelectorAll(
      ".bili-video-card__info--bottom, .bili-video-card__info--bottom *, .bili-video-card__info--icon-text, .bili-video-card__stats *, .bili-video-card__mask *"
    );
    for (let i = 0; i < metaNodes.length; i++) {
      const txt = (metaNodes[i].textContent || "").trim();
      if (AD_BADGE_TEXTS.has(txt)) {
        return true;
      }
    }

    // 检查广告 SVG 图标引用
    const svgUses = card.querySelectorAll(
      ".bili-video-card__info--bottom svg use, .bili-video-card__info--icon-text svg use"
    );
    for (let i = 0; i < svgUses.length; i++) {
      const ref =
        svgUses[i].getAttribute("href") ||
        svgUses[i].getAttribute("xlink:href") ||
        "";
      if (/(?:^|[#_-])ad(?:$|[#_-])|widget-ad|icon-ad/i.test(ref)) {
        return true;
      }
    }

    // 首页信息流中的游戏/会员购推广链接
    if (isHomepage()) {
      const links = card.querySelectorAll("a[href]");
      for (let i = 0; i < links.length; i++) {
        const href = links[i].href || "";
        if (
          href.includes("game.bilibili.com") ||
          href.includes("mall.bilibili.com") ||
          href.includes("show.bilibili.com")
        ) {
          return true;
        }
      }
    }

    return false;
  }

  function checkCardAsFloorPromo(card) {
    if (!isHomepage() || !card || card.nodeType !== 1) return false;
    if (card.classList.contains("recommended-swipe")) return false;

    if (
      card.matches(".floor-single-card, .bili-live-card") ||
      card.querySelector(".floor-single-card, .bili-live-card")
    ) {
      return true;
    }

    // 检查首页混入的番剧/电视剧/课堂/直播链接卡片
    const links = card.querySelectorAll("a[href]");
    for (let i = 0; i < links.length; i++) {
      const href = links[i].href || "";
      if (
        href.includes("/bangumi/play/") ||
        href.includes("/bangumi/media/") ||
        href.includes("/cheese/play/") ||
        href.includes("live.bilibili.com/")
      ) {
        return true;
      }
    }

    const badges = card.querySelectorAll(
      ".floor-title, .badge, .bili-video-card__info--icon-text, .bili-live-card__info--living"
    );
    for (let i = 0; i < badges.length; i++) {
      const txt = (badges[i].textContent || "").trim();
      if (FLOOR_BADGE_TEXTS.has(txt)) {
        return true;
      }
    }

    return false;
  }

  function checkCardAsCheese(card) {
    if (!card || card.nodeType !== 1) return false;
    if (card.classList.contains("recommended-swipe")) return false;

    if (
      card.matches(".cheese-card, .search-page-cheese") ||
      card.querySelector(".bili-video-card__info--cheese, .cheese-card, .search-page-cheese")
    ) {
      return true;
    }

    const links = card.querySelectorAll("a[href]");
    for (let i = 0; i < links.length; i++) {
      const href = links[i].href || "";
      if (href.includes("/cheese/") || href.includes("cheese.bilibili.com")) {
        return true;
      }
    }

    const badges = card.querySelectorAll(
      ".floor-title, .badge, .bili-video-card__info--icon-text, .bili-video-card__cover span, .bili-video-card__info--bottom span"
    );
    for (let i = 0; i < badges.length; i++) {
      const txt = (badges[i].textContent || "").trim();
      if (CHEESE_BADGE_TEXTS.has(txt)) {
        return true;
      }
    }

    return false;
  }

  function checkCardAsCharging(card) {
    if (!card || card.nodeType !== 1) return false;
    if (card.classList.contains("recommended-swipe")) return false;

    const bv = getCardBvid(card);
    if (bv && chargingBvids.has(bv)) {
      return true;
    }

    const badges = card.querySelectorAll(
      ".badge, .bili-video-card__info--icon-text, .bili-video-card__info--rcmd-label, .bili-video-card__cover span, .bili-video-card__info--bottom > span, .charge-tag, [class*='upower'], [class*='charging']"
    );
    for (let i = 0; i < badges.length; i++) {
      const txt = (badges[i].textContent || "").trim();
      if (CHARGING_BADGE_TEXTS.has(txt) || txt.includes("充电专属")) {
        return true;
      }
    }

    return false;
  }

  const HEADER_BLOAT_TEXTS = [
    "游戏中心",
    "会员购",
    "漫画",
    "赛事",
    "下载客户端",
    "课堂",
    "大会员"
  ];

  const MINIMAL_HEADER_EXTRA_TEXTS = [
    "番剧",
    "直播"
  ];

  function matchesAnyKeyword(text, keywords) {
    if (!text) return false;
    for (let i = 0; i < keywords.length; i++) {
      if (text.includes(keywords[i])) return true;
    }
    return false;
  }

  function cleanHeaderItems(root) {
    if (!config.enabled || !root || root.nodeType !== 1) return;
    if (!config.cleanHeader && !config.minimalHomepage) return;

    let header = null;
    if (root.matches && root.matches(".bili-header, .mini-header")) {
      header = root;
    } else if (root.closest && root.closest(".bili-header, .mini-header")) {
      header = root.closest(".bili-header, .mini-header");
    } else if (root === document.documentElement || root.querySelector) {
      header = root.querySelector(".bili-header, .mini-header");
    }
    if (!header) return;

    // 左侧导航入口：兼容新版 .left-entry__item (div) 与旧版 li
    const leftItems = header.querySelectorAll(".left-entry .left-entry__item, .left-entry > li");
    for (let i = 0; i < leftItems.length; i++) {
      const item = leftItems[i];
      if (
        item.classList.contains("home-page-entry") ||
        item.classList.contains("home-page-panel-entry")
      ) {
        item.removeAttribute("data-bili-enhancer-header-item");
        item.removeAttribute("data-bili-enhancer-minimal-item");
        continue;
      }

      // 只读取触发器本身的文字与链接，不读取弹层内容
      const triggerEl =
        item.querySelector(":scope > .left-entry__item-trigger, :scope > .entry-title, :scope > .default-entry, :scope > a") ||
        item.querySelector(".left-entry__item-trigger, .entry-title, .default-entry");
      const txt = triggerEl ? (triggerEl.textContent || "").replace(/\s+/g, "").trim() : "";
      if (txt === "首页" || txt === "主站") continue;

      const triggerLinks = Array.from(
        item.querySelectorAll(":scope > a.left-entry__item-trigger, :scope > a.entry-title, :scope > a.default-entry, :scope > a[href], :scope > .game-entry-popover-wrap > a[href]")
      ).map((a) => a.href || "");

      const isBloatHref = triggerLinks.some(
        (h) =>
          h.includes("game.bilibili.com") ||
          h.includes("show.bilibili.com") ||
          h.includes("mall.bilibili.com") ||
          h.includes("manga.bilibili.com") ||
          h.includes("app.bilibili.com") ||
          h.includes("/match") ||
          h.includes("/cheese")
      );

      if (
        config.cleanHeader &&
        (isBloatHref ||
          matchesAnyKeyword(txt, HEADER_BLOAT_TEXTS) ||
          item.classList.contains("game-download-notify-entry-wrap") ||
          Boolean(item.querySelector(".download-client-trigger")))
      ) {
        item.setAttribute("data-bili-enhancer-header-item", "1");
      } else if (
        config.minimalHomepage &&
        (matchesAnyKeyword(txt, MINIMAL_HEADER_EXTRA_TEXTS) ||
          triggerLinks.some((h) => h.includes("/anime") || h.includes("live.bilibili.com")))
      ) {
        item.setAttribute("data-bili-enhancer-minimal-item", "1");
      }
    }

    // 右侧入口：只检查每个独立入口项 (.right-entry__item / .right-entry-item / .right-entry > li) 的触发器，绝不误伤个人主页/动态/收藏/历史/消息
    if (config.cleanHeader) {
      const rightItems = header.querySelectorAll(
        ".right-entry .right-entry__item, .right-entry .right-entry-item, .right-entry > li, .right-entry .vip-wrap, .right-entry .download-entry"
      );
      for (let i = 0; i < rightItems.length; i++) {
        const item = rightItems[i];
        // 绝不隐藏头像/个人中心
        if (
          item.classList.contains("header-avatar-wrap") ||
          item.querySelector(".header-avatar-wrap, .bili-avatar")
        ) {
          continue;
        }

        const triggerEl = item.querySelector(
          ".right-entry__item-trigger, .right-entry__outside, .header-upload-entry, .trigger-text, .right-entry-text"
        );
        const triggerText = triggerEl
          ? (triggerEl.textContent || "").replace(/\s+/g, "").trim()
          : "";
        const triggerLink = item.querySelector(
          "a.right-entry__item-trigger, a.right-entry__outside, a.header-upload-entry, :scope > a[href]"
        );
        const triggerHref = (triggerLink && triggerLink.getAttribute("href")) || "";

        const isBloatRightItem =
          item.classList.contains("vip-wrap") ||
          item.classList.contains("right-entry-item--vip") ||
          item.classList.contains("download-entry") ||
          item.classList.contains("right-upload-entry") ||
          item.classList.contains("header-upload-entry") ||
          triggerText === "大会员" ||
          triggerText === "下载客户端" ||
          triggerText === "创作中心" ||
          triggerText === "投稿" ||
          triggerHref.includes("big.bilibili.com") ||
          triggerHref.includes("account.bilibili.com/account/big") ||
          triggerHref.includes("app.bilibili.com") ||
          triggerHref.includes("member.bilibili.com");

        if (isBloatRightItem) {
          item.setAttribute("data-bili-enhancer-header-item", "1");
        }
      }
    }
  }

  function cleanSearchInputs(root) {
    if (!config.enabled || !config.cleanSearchBox || !root || root.nodeType !== 1) return;
    const inputs = [];
    if (root.matches && root.matches("input.nav-search-input, input.search-input-el")) {
      inputs.push(root);
    }
    const found = root.querySelectorAll("input.nav-search-input, input.search-input-el");
    for (let i = 0; i < found.length; i++) {
      inputs.push(found[i]);
    }
    for (let i = 0; i < inputs.length; i++) {
      const inp = inputs[i];
      if (inp.placeholder && inp.placeholder !== "搜索视频...") {
        inp.placeholder = "搜索视频...";
      }
      if (inp.title) {
        inp.removeAttribute("title");
      }
    }
  }

  function scanAdsAndFloors(root) {
    if (!config.enabled || !root || root.nodeType !== 1) return;
    if (!config.removeAds && !config.hideFloorCards && !config.blockCheese && !config.skipCharging) return;

    // 1. 独立广告条/侧栏元素（非网格视频卡）
    if (config.removeAds) {
      if (root.matches && root.matches(AD_MARKER_SELECTOR)) {
        markHiddenCard(getOuterCard(root), "data-bili-enhancer-ad");
      }
      const markers = root.querySelectorAll(AD_MARKER_SELECTOR);
      for (let i = 0; i < markers.length; i++) {
        markHiddenCard(getOuterCard(markers[i]), "data-bili-enhancer-ad");
      }
    }

    // 2. 卡片级检测（信息流视频卡 / 搜索结果卡 / 播放页侧栏卡 / 动态卡 / 楼层卡）
    const cards = [];
    const closestCard = root.closest && root.closest(VIDEO_OR_GRID_CARD_SELECTOR);
    if (closestCard) {
      cards.push(closestCard);
    }
    const innerCards = root.querySelectorAll(VIDEO_OR_GRID_CARD_SELECTOR);
    for (let i = 0; i < innerCards.length; i++) {
      cards.push(innerCards[i]);
    }

    for (let i = 0; i < cards.length; i++) {
      const outer = getOuterCard(cards[i]);
      if (
        outer.getAttribute("data-bili-enhancer-ad") === "1" ||
        outer.getAttribute("data-bili-enhancer-cheese-card") === "1" ||
        outer.getAttribute("data-bili-enhancer-floor") === "1" ||
        outer.getAttribute("data-bili-enhancer-charging-card") === "1"
      ) {
        continue;
      }
      if (config.removeAds && checkCardAsAd(outer)) {
        markHiddenCard(outer, "data-bili-enhancer-ad");
        continue;
      }
      if (config.blockCheese && checkCardAsCheese(outer)) {
        markHiddenCard(outer, "data-bili-enhancer-cheese-card");
        continue;
      }
      if (config.skipCharging && checkCardAsCharging(outer)) {
        markHiddenCard(outer, "data-bili-enhancer-charging-card");
        continue;
      }
      if (config.hideFloorCards && checkCardAsFloorPromo(outer)) {
        markHiddenCard(outer, "data-bili-enhancer-floor");
      }
    }
  }

  function hideKnownChargingElements() {
    if (!config.enabled || !config.skipCharging || chargingBvids.size === 0 || !document.documentElement) {
      return;
    }
    const candidates = document.querySelectorAll(
      '.video-pod__item[data-key^="BV"], .feed-card, .bili-feed-card, .bili-video-card, .video-page-card-small, .col_3, .col_4'
    );
    for (let i = 0; i < candidates.length; i++) {
      const outer = getOuterCard(candidates[i]);
      if (outer.getAttribute("data-bili-enhancer-charging-card") === "1") continue;
      const bv = getCardBvid(outer);
      if (bv && chargingBvids.has(bv)) {
        markHiddenCard(outer, "data-bili-enhancer-charging-card");
      }
    }
  }

  function clearHiddenMarksIfDisabled() {
    if (!document.documentElement) return;
    if (!config.enabled || !config.removeAds) {
      const list = document.querySelectorAll('[data-bili-enhancer-ad="1"]');
      for (let i = 0; i < list.length; i++) {
        list[i].removeAttribute("data-bili-enhancer-ad");
      }
    }
    if (!config.enabled || !config.blockCheese) {
      const list = document.querySelectorAll('[data-bili-enhancer-cheese-card="1"]');
      for (let i = 0; i < list.length; i++) {
        list[i].removeAttribute("data-bili-enhancer-cheese-card");
      }
    }
    if (!config.enabled || !config.skipCharging) {
      const list = document.querySelectorAll('[data-bili-enhancer-charging-card="1"]');
      for (let i = 0; i < list.length; i++) {
        list[i].removeAttribute("data-bili-enhancer-charging-card");
      }
    }
    if (!config.enabled || !config.hideFloorCards) {
      const list = document.querySelectorAll('[data-bili-enhancer-floor="1"]');
      for (let i = 0; i < list.length; i++) {
        list[i].removeAttribute("data-bili-enhancer-floor");
      }
    }
    if (!config.enabled || !config.cleanHeader) {
      const list = document.querySelectorAll('[data-bili-enhancer-header-item="1"]');
      for (let i = 0; i < list.length; i++) {
        list[i].removeAttribute("data-bili-enhancer-header-item");
      }
    }
    if (!config.enabled || !config.minimalHomepage) {
      const list = document.querySelectorAll('[data-bili-enhancer-minimal-item="1"]');
      for (let i = 0; i < list.length; i++) {
        list[i].removeAttribute("data-bili-enhancer-minimal-item");
      }
    }
  }

  // ---------- 捕获阶段事件监听（优先于页面自身监听执行） ----------
  window.addEventListener(
    "click",
    function (e) {
      if (!config.enabled) return;
      const targetEl = e.target;
      if (!targetEl || !targetEl.closest) return;

      // 拦截已知充电专属视频的点击（合集条 / 卡片链接）
      if (config.skipCharging && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        const podOrLink = targetEl.closest('.video-pod__item[data-key^="BV"], a[href*="/video/BV"]');
        if (podOrLink) {
          const bv = podOrLink.getAttribute("data-key") || extractBvidFromHref(podOrLink.href);
          if (bv && chargingBvids.has(bv)) {
            e.preventDefault();
            e.stopPropagation();
            markHiddenCard(getOuterCard(podOrLink), "data-bili-enhancer-charging-card");
            showToast("已跳过充电专属视频");
            return;
          }
        }
      }

      const anchor = targetEl.closest("a[href], area[href]");
      if (!anchor) return;

      if (config.cleanUrl && anchor.href) {
        const cleaned = cleanTrackingUrl(anchor.href);
        if (cleaned !== anchor.href) {
          anchor.href = cleaned;
        }
      }

      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        return;
      }
      if (!config.sameTab || anchor.hasAttribute("download")) return;
      if (!shouldForceSameTab(anchor.href)) return;

      const targetAttr = anchor.getAttribute("target");
      if (isBlankTarget(targetAttr)) {
        anchor.removeAttribute("target");
        anchor.dataset.biliWasBlank = "1";
        stats.interceptedCount += 1;
      } else if (anchor.dataset.biliWasBlank === "1") {
        stats.interceptedCount += 1;
      }
    },
    true
  );

  function cleanAnchorOnHoverOrPress(e) {
    if (!config.enabled || !config.cleanUrl) return;
    const targetEl = e.target;
    if (!targetEl || !targetEl.closest) return;
    const anchor = targetEl.closest("a[href]");
    if (!anchor) return;
    const cleaned = cleanTrackingUrl(anchor.href);
    if (cleaned !== anchor.href) {
      anchor.href = cleaned;
    }
  }

  window.addEventListener("mousedown", cleanAnchorOnHoverOrPress, true);
  window.addEventListener("contextmenu", cleanAnchorOnHoverOrPress, true);

  window.addEventListener("__bili_enhancer_stat__", function (e) {
    if (e.detail === "intercepted") {
      stats.interceptedCount += 1;
    }
  });

  // ---------- 播放器辅助（自动宽屏 / 网页全屏 / 关闭自动连播 / 自动最高画质 / 记忆倍速） ----------
  let lastPlayerKey = "";
  let lastAutoNextKey = "";
  let lastQualityKey = "";
  let lastSpeedKey = "";
  let lastSkippedChargingKey = "";
  let consecutiveSkipCount = 0;
  let lastSkipAt = 0;
  let toastTimer = null;
  let playerTimer = null;

  function showToast(text) {
    if (!document.body) return;
    let el = document.getElementById("bili-enhancer-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "bili-enhancer-toast";
      el.className = "bili-enhancer-toast";
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = "1";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (el) el.style.opacity = "0";
    }, 2400);
  }

  function handleChargingVideoDetected(watchKey) {
    if (!config.enabled || !config.skipCharging || !isWatchPage()) return false;
    if (lastSkippedChargingKey === watchKey) return true;

    const now = Date.now();
    if (now - lastSkipAt > 15000) {
      consecutiveSkipCount = 0;
    }
    if (consecutiveSkipCount >= 8) {
      lastSkippedChargingKey = watchKey;
      showToast("连续多集均为充电专属，已停止自动跳过");
      return true;
    }

    lastSkippedChargingKey = watchKey;
    consecutiveSkipCount += 1;
    lastSkipAt = now;

    const curMatch = window.location.pathname.match(/BV[\w]+/);
    const curBvid = curMatch ? curMatch[0] : "";
    if (curBvid) {
      chargingBvids.add(curBvid);
      hideKnownChargingElements();
    }

    // 1. 优先在合集列表里找下一个非充电视频，一步跨过连续充电集
    const podItems = Array.from(document.querySelectorAll(".video-pod__item"));
    if (podItems.length > 0) {
      let activeIdx = -1;
      for (let i = 0; i < podItems.length; i++) {
        const it = podItems[i];
        const key = it.getAttribute("data-key") || "";
        if (
          it.classList.contains("active") ||
          (curBvid && key === curBvid) ||
          Boolean(it.querySelector(".simple-base-item.active"))
        ) {
          activeIdx = i;
          break;
        }
      }
      if (activeIdx >= 0) {
        for (let j = activeIdx + 1; j < podItems.length; j++) {
          const nextItem = podItems[j];
          const nextKey = nextItem.getAttribute("data-key") || "";
          if (
            nextItem.getAttribute("data-bili-enhancer-charging-card") === "1" ||
            (nextKey && chargingBvids.has(nextKey))
          ) {
            continue;
          }
          const clickTarget = nextItem.querySelector(".simple-base-item") || nextItem;
          clickTarget.click();
          showToast("已自动跳过充电专属视频");
          return true;
        }
      }
    }

    // 2. 兜底点击播放器“下一集”按钮
    const nextBtn = document.querySelector(".bpx-player-ctrl-next");
    if (nextBtn && nextBtn.offsetParent !== null) {
      nextBtn.click();
      showToast("已自动跳过充电专属视频");
      return true;
    }

    // 3. 独立单视频误入（无下一集）：暂停试看并自动返回上一页
    const video = document.querySelector(".bpx-player-video-wrap video");
    if (video) {
      video.pause();
    }
    if (window.history.length > 1 && document.referrer.includes("bilibili.com")) {
      showToast("检测到充电专属视频，正在返回");
      setTimeout(function () {
        window.history.back();
      }, 280);
    } else {
      showToast("当前为充电专属视频");
    }
    return true;
  }

  function trySkipChargingOverlay(watchKey) {
    if (!config.skipCharging) return false;
    const tip = document.querySelector(".bpx-player-progress-preview-charging-tip.show");
    if (tip) {
      return handleChargingVideoDetected(watchKey);
    }
    return false;
  }

  function isWatchPage() {
    const p = window.location.pathname;
    return (
      p.startsWith("/video/") ||
      p.startsWith("/list/") ||
      p.startsWith("/bangumi/play/") ||
      p.startsWith("/cheese/play/")
    );
  }

  function getWatchKey() {
    const url = new URL(window.location.href);
    const p = url.searchParams.get("p") || "1";
    return url.pathname + "::p=" + p;
  }

  // 监听用户手动点击倍速菜单，记忆倍速
  window.addEventListener(
    "click",
    function (e) {
      if (!config.enabled || !config.rememberSpeed || !isWatchPage()) return;
      const targetEl = e.target;
      if (!targetEl || !targetEl.closest) return;
      const rateItem = targetEl.closest(".bpx-player-ctrl-playbackrate-menu-item");
      if (!rateItem) return;
      const val = parseFloat(rateItem.getAttribute("data-value") || "");
      if (!Number.isFinite(val) || val <= 0) return;
      lastSpeedKey = getWatchKey();
      if (config.savedSpeed !== val) {
        config.savedSpeed = val;
        chrome.storage.local.set({ [STORAGE_KEY]: config });
      }
    },
    true
  );

  function tryApplyAutoQuality(watchKey) {
    if (!config.autoQuality || lastQualityKey === watchKey) return true;
    const items = document.querySelectorAll(
      ".bpx-player-ctrl-quality .bpx-player-ctrl-quality-menu-item"
    );
    if (!items || items.length === 0) return false;

    let activeVal = -1;
    let bestFreeVal = -1;
    let bestFreeItem = null;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const val = parseInt(item.getAttribute("data-value") || "-1", 10);
      if (item.classList.contains("bpx-state-active")) {
        activeVal = val;
      }

      const txt = (item.textContent || "").trim();
      const needsVipOrLogin =
        item.classList.contains("bpx-state-vip") ||
        Boolean(
          item.querySelector(
            ".bpx-player-ctrl-quality-badge-bigvip, .bpx-player-ctrl-quality-badge-login"
          )
        ) ||
        txt.includes("大会员") ||
        txt.includes("登录");

      if (!needsVipOrLogin && val > bestFreeVal) {
        bestFreeVal = val;
        bestFreeItem = item;
      }
    }

    if (!bestFreeItem) return false;
    if (activeVal < bestFreeVal) {
      bestFreeItem.click();
    }
    lastQualityKey = watchKey;
    return true;
  }

  function tryApplySavedSpeed(watchKey) {
    if (!config.rememberSpeed || lastSpeedKey === watchKey) return true;
    const targetSpeed = Number(config.savedSpeed) || 1;
    if (targetSpeed === 1) {
      lastSpeedKey = watchKey;
      return true;
    }

    const items = document.querySelectorAll(
      ".bpx-player-ctrl-playbackrate .bpx-player-ctrl-playbackrate-menu-item"
    );
    if (!items || items.length === 0) return false;

    for (let i = 0; i < items.length; i++) {
      const val = parseFloat(items[i].getAttribute("data-value") || "");
      if (Math.abs(val - targetSpeed) < 0.01) {
        if (!items[i].classList.contains("bpx-state-active")) {
          items[i].click();
        }
        lastSpeedKey = watchKey;
        return true;
      }
    }

    const video = document.querySelector(".bpx-player-video-wrap video");
    if (video) {
      video.playbackRate = targetSpeed;
      lastSpeedKey = watchKey;
      return true;
    }
    return false;
  }

  function tryApplyPlayerEnhancements() {
    if (!config.enabled || !isWatchPage()) return true;

    const watchKey = getWatchKey();
    if (trySkipChargingOverlay(watchKey)) {
      return true;
    }
    let playerDone = config.playerMode === "none" || lastPlayerKey === watchKey;
    let autoNextDone = !config.disableAutoNext || lastAutoNextKey === watchKey;
    const qualityDone = tryApplyAutoQuality(watchKey);
    const speedDone = tryApplySavedSpeed(watchKey);

    if (!playerDone) {
      const container = document.querySelector(".bpx-player-container");
      if (container) {
        const screen = container.getAttribute("data-screen") || "normal";
        if (config.playerMode === "wide") {
          if (screen === "normal") {
            const btn = document.querySelector(
              ".bpx-player-ctrl-wide, .bilibili-player-video-btn-widescreen"
            );
            if (btn) {
              btn.click();
              lastPlayerKey = watchKey;
              playerDone = true;
            }
          } else {
            lastPlayerKey = watchKey;
            playerDone = true;
          }
        } else if (config.playerMode === "webfull") {
          if (screen === "normal" || screen === "wide") {
            const btn = document.querySelector(
              ".bpx-player-ctrl-web, .bilibili-player-video-web-fullscreen"
            );
            if (btn) {
              btn.click();
              lastPlayerKey = watchKey;
              playerDone = true;
            }
          } else {
            lastPlayerKey = watchKey;
            playerDone = true;
          }
        }
      }
    }

    if (!autoNextDone) {
      const switchBtn = document.querySelector(
        ".next-play .switch-button, .video-pod__header .switch-button, .rec-title .switch-button, .base-video-sections-v1 .switch-button"
      );
      if (switchBtn) {
        if (switchBtn.classList.contains("on")) {
          switchBtn.click();
        }
        lastAutoNextKey = watchKey;
        autoNextDone = true;
      }
    }

    return playerDone && autoNextDone && qualityDone && speedDone;
  }

  function schedulePlayerEnhancements() {
    if (playerTimer) {
      clearInterval(playerTimer);
      playerTimer = null;
    }
    if (!config.enabled || !isWatchPage()) return;
    if (
      config.playerMode === "none" &&
      !config.disableAutoNext &&
      !config.autoQuality &&
      !config.rememberSpeed &&
      !config.skipCharging
    ) {
      return;
    }

    let attempts = 0;
    if (tryApplyPlayerEnhancements()) return;

    playerTimer = setInterval(function () {
      attempts += 1;
      if (tryApplyPlayerEnhancements() || attempts >= 24) {
        clearInterval(playerTimer);
        playerTimer = null;
      }
    }, 450);
  }

  function onUrlChange() {
    schedulePlayerEnhancements();
    scheduleFullRescan();
  }

  window.addEventListener("popstate", onUrlChange);
  window.addEventListener("__bili_enhancer_url_change__", onUrlChange);

  // ---------- DOM 变动监听（仅处理局部增量节点，跳过播放器高频内部变动） ----------
  let rescanTimer = null;
  function scheduleFullRescan() {
    if (rescanTimer) return;
    rescanTimer = setTimeout(function () {
      rescanTimer = null;
      if (document.documentElement) {
        scanLinks(document.documentElement);
        scanAdsAndFloors(document.documentElement);
        cleanHeaderItems(document.documentElement);
        cleanSearchInputs(document.documentElement);
      }
    }, 150);
  }

  function isInsidePlayer(el) {
    return Boolean(el && el.closest && el.closest(".bpx-player-container"));
  }

  const observer = new MutationObserver(function (mutations) {
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      const mTarget = m.target;

      if (m.type === "attributes") {
        if (m.attributeName === "target") {
          processElementTarget(mTarget);
        } else if (m.attributeName === "placeholder") {
          cleanSearchInputs(mTarget);
        } else if (mTarget && mTarget.nodeType === 1 && !isInsidePlayer(mTarget)) {
          const card = mTarget.closest && mTarget.closest(VIDEO_OR_GRID_CARD_SELECTOR);
          if (card) {
            scanAdsAndFloors(card);
          } else if (mTarget.closest && mTarget.closest(".bili-header, .mini-header")) {
            cleanHeaderItems(mTarget);
          }
        }
        continue;
      }

      if (m.type === "childList" && m.addedNodes.length > 0) {
        if (mTarget && mTarget.nodeType === 1 && isInsidePlayer(mTarget)) {
          continue;
        }
        for (let j = 0; j < m.addedNodes.length; j++) {
          const node = m.addedNodes[j];
          if (node.nodeType === 1) {
            scanLinks(node);
            scanAdsAndFloors(node);
            cleanHeaderItems(node);
            cleanSearchInputs(node);
          } else if (node.nodeType === 3 && mTarget && mTarget.nodeType === 1) {
            const card = mTarget.closest && mTarget.closest(VIDEO_OR_GRID_CARD_SELECTOR);
            if (card) {
              scanAdsAndFloors(card);
            } else if (mTarget.closest && mTarget.closest(".bili-header, .mini-header")) {
              cleanHeaderItems(mTarget);
            }
          }
        }
      }
    }
  });

  function startObserving() {
    const target = document.documentElement || document;
    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["target", "class", "href", "placeholder"]
    });
    if (document.documentElement) {
      scanLinks(document.documentElement);
      scanAdsAndFloors(document.documentElement);
      cleanHeaderItems(document.documentElement);
      cleanSearchInputs(document.documentElement);
    }
  }

  // ---------- 初始化与存储同步 ----------
  function refreshAll() {
    applyRootFlags();
    syncToMain();
    clearHiddenMarksIfDisabled();
    if (document.documentElement) {
      if (config.enabled && config.sameTab) {
        scanLinks(document.documentElement);
      } else {
        restoreLinksIfNeeded();
      }
      scanAdsAndFloors(document.documentElement);
      cleanHeaderItems(document.documentElement);
      cleanSearchInputs(document.documentElement);
    }
    schedulePlayerEnhancements();
  }

  chrome.storage.local.get(STORAGE_KEY, function (res) {
    if (res && res[STORAGE_KEY]) {
      config = Object.assign({}, DEFAULT_CONFIG, res[STORAGE_KEY]);
    }
    refreshAll();
  });

  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== "local" || !changes[STORAGE_KEY]) return;
    config = Object.assign({}, DEFAULT_CONFIG, changes[STORAGE_KEY].newValue || {});
    refreshAll();
  });

  chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
    if (msg && msg.type === "GET_STATUS") {
      sendResponse({
        ok: true,
        stats: stats
      });
    }
  });

  window.addEventListener("__bili_enhancer_charging_bvids__", function (e) {
    if (!e.detail) return;
    try {
      const arr = JSON.parse(e.detail);
      if (Array.isArray(arr)) {
        for (let i = 0; i < arr.length; i++) {
          chargingBvids.add(arr[i]);
        }
        hideKnownChargingElements();
      }
    } catch (_) {}
  });

  window.addEventListener("__bili_enhancer_charging_current__", function (e) {
    if (!config.enabled || !config.skipCharging || !isWatchPage()) return;
    const bv = e.detail;
    if (bv && window.location.pathname.includes(bv)) {
      handleChargingVideoDetected(getWatchKey());
    }
  });

  window.dispatchEvent(new CustomEvent("__bili_enhancer_charging_ready__"));

  applyRootFlags();
  syncToMain();
  startObserving();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      scanLinks(document.documentElement);
      scanAdsAndFloors(document.documentElement);
      cleanHeaderItems(document.documentElement);
      cleanSearchInputs(document.documentElement);
      schedulePlayerEnhancements();
    });
  }
})();
