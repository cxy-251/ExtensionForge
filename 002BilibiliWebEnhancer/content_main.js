(function () {
  "use strict";

  if (window.__BILI_ENHANCER_MAIN_LOADED__) return;
  window.__BILI_ENHANCER_MAIN_LOADED__ = true;

  // ---------- 默认配置与同步状态 ----------
  const DEFAULT_CONFIG = {
    enabled: true,
    sameTab: true,
    sameTabScope: "bilibili",
    removeAds: true,
    blockCheese: true,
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

  let state = Object.assign({}, DEFAULT_CONFIG);
  let lastIntentNewTabAt = 0;

  // ---------- 追踪参数列表（仅清理明确的埋点参数） ----------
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

  // ---------- 工具函数 ----------
  function applyConfig(raw) {
    if (!raw) return;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      state = Object.assign({}, DEFAULT_CONFIG, parsed);
      if (state.enabled && state.cleanUrl) {
        cleanCurrentLocation();
      }
    } catch (_) {
      // 忽略格式异常
    }
  }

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
    if (state.sameTabScope === "bilibili") {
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

  function notifyStat(type) {
    window.dispatchEvent(new CustomEvent("__bili_enhancer_stat__", { detail: type }));
  }

  function createDummyWindow() {
    return {
      closed: false,
      opener: null,
      location: window.location,
      focus: function () {},
      blur: function () {},
      close: function () {},
      postMessage: function () {}
    };
  }

  // ---------- 监听用户主动新标签页意图（Ctrl/Cmd/Shift/中键） ----------
  function markIntentIfModified(e) {
    if (
      e.button === 1 ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.altKey
    ) {
      lastIntentNewTabAt = Date.now();
    }
  }

  window.addEventListener("mousedown", markIntentIfModified, true);
  window.addEventListener("auxclick", markIntentIfModified, true);
  window.addEventListener("click", markIntentIfModified, true);
  window.addEventListener(
    "keydown",
    function (e) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        lastIntentNewTabAt = Date.now();
      }
    },
    true
  );

  // ---------- 拦截 window.open ----------
  const origWindowOpen = window.open;
  window.open = function (url, target, features) {
    if (state.enabled && state.sameTab) {
      const hasModifierIntent = Date.now() - lastIntentNewTabAt < 450;
      const isSizedPopup =
        typeof features === "string" &&
        /\b(width|height|left|top)\s*=|popup\b/i.test(features);
      const isSameFrameTarget =
        target === "_self" || target === "_top" || target === "_parent";

      if (
        !hasModifierIntent &&
        !isSizedPopup &&
        !isSameFrameTarget &&
        shouldForceSameTab(url)
      ) {
        let finalUrl = new URL(url, window.location.href).toString();
        if (state.cleanUrl) {
          finalUrl = cleanTrackingUrl(finalUrl);
        }
        notifyStat("intercepted");
        window.location.assign(finalUrl);
        return createDummyWindow();
      }
    }
    return origWindowOpen.apply(window, arguments);
  };

  // ---------- 拦截脚本动态调用 a.click() ----------
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (
      state.enabled &&
      state.sameTab &&
      !this.hasAttribute("download") &&
      Date.now() - lastIntentNewTabAt >= 450 &&
      shouldForceSameTab(this.href)
    ) {
      const target = this.getAttribute("target");
      if (target && target !== "_self" && target !== "_top" && target !== "_parent") {
        this.removeAttribute("target");
        notifyStat("intercepted");
      }
      if (state.cleanUrl && this.href) {
        const cleaned = cleanTrackingUrl(this.href);
        if (cleaned !== this.href) {
          this.href = cleaned;
        }
      }
    }
    return origAnchorClick.apply(this, arguments);
  };

  // ---------- 劫持 History API（清理追踪参数 + 通知 SPA 路由变化） ----------
  const origPushState = history.pushState;
  const origReplaceState = history.replaceState;

  function cleanCurrentLocation() {
    const cleaned = cleanTrackingUrl(window.location.href);
    if (cleaned !== window.location.href) {
      try {
        origReplaceState.call(history, history.state, "", cleaned);
      } catch (_) {
        // 忽略不可修改历史状态的场景
      }
    }
  }

  history.pushState = function (historyState, title, url) {
    let nextUrl = url;
    if (state.enabled && state.cleanUrl && typeof url === "string" && url.length > 0) {
      try {
        const resolved = new URL(url, window.location.href);
        if (resolved.origin === window.location.origin) {
          nextUrl = cleanTrackingUrl(resolved.toString());
        }
      } catch (_) {
        // 保持原 url
      }
    }
    const ret = origPushState.call(history, historyState, title, nextUrl);
    window.dispatchEvent(new CustomEvent("__bili_enhancer_url_change__"));
    return ret;
  };

  history.replaceState = function (historyState, title, url) {
    let nextUrl = url;
    if (state.enabled && state.cleanUrl && typeof url === "string" && url.length > 0) {
      try {
        const resolved = new URL(url, window.location.href);
        if (resolved.origin === window.location.origin) {
          nextUrl = cleanTrackingUrl(resolved.toString());
        }
      } catch (_) {
        // 保持原 url
      }
    }
    const ret = origReplaceState.call(history, historyState, title, nextUrl);
    window.dispatchEvent(new CustomEvent("__bili_enhancer_url_change__"));
    return ret;
  };

  // ---------- 接收 ISOLATED 世界同步的配置 ----------
  if (document.documentElement && document.documentElement.dataset.biliEnhancerConfig) {
    applyConfig(document.documentElement.dataset.biliEnhancerConfig);
  }

  window.addEventListener("__bili_enhancer_sync__", function (e) {
    applyConfig(e.detail);
  });
})();
