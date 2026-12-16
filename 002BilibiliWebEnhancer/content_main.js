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

  // ---------- 旁路识别充电专属视频（零额外请求） ----------
  const CHARGING_API_PATTERNS = [
    "/x/web-interface/wbi/index/top/feed/rcmd",
    "/x/web-interface/wbi/search/",
    "/x/web-interface/search/",
    "/x/web-interface/wbi/view",
    "/x/web-interface/view",
    "/x/web-interface/archive/related",
    "/x/polymer/web-space/seasons_archives_list",
    "/x/space/wbi/arc/search",
    "/x/v3/fav/resource/list",
    "/x/player/wbi/playurl",
    "/x/player/playurl"
  ];

  const bufferedChargingBvids = new Set();
  let bufferedCurrentChargingBvid = "";

  function isChargingApiUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    for (let i = 0; i < CHARGING_API_PATTERNS.length; i++) {
      if (rawUrl.includes(CHARGING_API_PATTERNS[i])) return true;
    }
    return false;
  }

  function collectChargingFromObject(obj, outSet, depth) {
    if (!obj || typeof obj !== "object" || depth > 7) return;
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        collectChargingFromObject(obj[i], outSet, depth + 1);
      }
      return;
    }

    const bvid = typeof obj.bvid === "string" && obj.bvid.startsWith("BV") ? obj.bvid : "";
    if (bvid) {
      const isCharging =
        obj.is_upower_exclusive === true ||
        obj.is_upower_preview === true ||
        (obj.arc && (obj.arc.is_upower_exclusive === true || obj.arc.is_upower_preview === true));
      if (isCharging) {
        outSet.add(bvid);
      }
    }

    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        const val = obj[key];
        if (val && typeof val === "object") {
          collectChargingFromObject(val, outSet, depth + 1);
        }
      }
    }
  }

  function emitChargingResults(bvidsSet, currentBvid) {
    if (bvidsSet.size > 0) {
      const added = [];
      bvidsSet.forEach(function (bv) {
        if (!bufferedChargingBvids.has(bv)) {
          bufferedChargingBvids.add(bv);
          added.push(bv);
        }
      });
      if (added.length > 0) {
        window.dispatchEvent(
          new CustomEvent("__bili_enhancer_charging_bvids__", { detail: JSON.stringify(added) })
        );
      }
    }
    if (currentBvid) {
      bufferedCurrentChargingBvid = currentBvid;
      window.dispatchEvent(
        new CustomEvent("__bili_enhancer_charging_current__", { detail: currentBvid })
      );
    }
  }

  function inspectChargingJson(urlStr, json) {
    if (!state.enabled || !state.skipCharging || !json || typeof json !== "object") return;
    const data = json.data;
    if (!data || typeof data !== "object") return;

    const found = new Set();
    let currentBvid = "";

    // playurl 试看检测
    if (urlStr.includes("/playurl")) {
      const toast = typeof data.preview_toast === "string" ? data.preview_toast : "";
      if (data.is_preview === 1 && toast.includes("充电")) {
        const urlMatch = urlStr.match(/[?&]bvid=(BV[\w]+)/);
        const pageMatch = window.location.pathname.match(/BV[\w]+/);
        currentBvid = (urlMatch && urlMatch[1]) || (pageMatch && pageMatch[0]) || "";
        if (currentBvid) found.add(currentBvid);
      }
    } else {
      collectChargingFromObject(data, found, 0);
      // 当前页 view/detail 接口直接命中充电专属
      const viewData = data.View || data;
      if (
        viewData &&
        typeof viewData.bvid === "string" &&
        (viewData.is_upower_exclusive === true || viewData.is_upower_preview === true)
      ) {
        const pageMatch = window.location.pathname.match(/BV[\w]+/);
        if (pageMatch && pageMatch[0] === viewData.bvid) {
          currentBvid = viewData.bvid;
        }
      }
    }

    emitChargingResults(found, currentBvid);
  }

  // 挂钩 fetch（仅过滤极少数列表/详情 JSON 接口）
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (input) {
      const urlStr = typeof input === "string" ? input : (input && input.url) || "";
      const p = origFetch.apply(this, arguments);
      if (state.enabled && state.skipCharging && isChargingApiUrl(urlStr)) {
        p.then(function (resp) {
          if (!resp || !resp.ok) return;
          const ct = (resp.headers && resp.headers.get("content-type")) || "";
          if (!ct.includes("json")) return;
          return resp.clone().json().then(function (json) {
            inspectChargingJson(urlStr, json);
          });
        }).catch(function () {});
      }
      return p;
    };
  }

  // 挂钩 XHR（仅过滤列表/详情 JSON 接口）
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (_method, url) {
    this.__biliEnhancerUrl = typeof url === "string" ? url : "";
    return origXhrOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const urlStr = this.__biliEnhancerUrl || "";
    if (state.enabled && state.skipCharging && isChargingApiUrl(urlStr)) {
      this.addEventListener(
        "load",
        function () {
          try {
            if (this.status >= 200 && this.status < 300 && this.responseText) {
              inspectChargingJson(urlStr, JSON.parse(this.responseText));
            }
          } catch (_) {}
        },
        { once: true }
      );
    }
    return origXhrSend.apply(this, arguments);
  };

  function inspectInitialStateCharging() {
    if (!state.enabled || !state.skipCharging) return;
    const initState = window.__INITIAL_STATE__;
    if (!initState || typeof initState !== "object") return;
    const found = new Set();
    collectChargingFromObject(initState, found, 0);
    let currentBvid = "";
    const vd = initState.videoData;
    if (vd && typeof vd.bvid === "string" && (vd.is_upower_exclusive === true || vd.is_upower_preview === true)) {
      const pageMatch = window.location.pathname.match(/BV[\w]+/);
      if (pageMatch && pageMatch[0] === vd.bvid) {
        currentBvid = vd.bvid;
      }
    }
    emitChargingResults(found, currentBvid);
  }

  window.addEventListener("__bili_enhancer_charging_ready__", function () {
    inspectInitialStateCharging();
    if (bufferedChargingBvids.size > 0) {
      window.dispatchEvent(
        new CustomEvent("__bili_enhancer_charging_bvids__", {
          detail: JSON.stringify(Array.from(bufferedChargingBvids))
        })
      );
    }
    if (bufferedCurrentChargingBvid) {
      window.dispatchEvent(
        new CustomEvent("__bili_enhancer_charging_current__", { detail: bufferedCurrentChargingBvid })
      );
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", inspectInitialStateCharging);
  } else {
    inspectInitialStateCharging();
  }

  // ---------- 接收 ISOLATED 世界同步的配置 ----------
  if (document.documentElement && document.documentElement.dataset.biliEnhancerConfig) {
    applyConfig(document.documentElement.dataset.biliEnhancerConfig);
  }

  window.addEventListener("__bili_enhancer_sync__", function (e) {
    applyConfig(e.detail);
  });
})();
