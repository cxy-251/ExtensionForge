(function () {
  "use strict";

  // ---------- 默认配置 ----------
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

  const CHECKBOX_KEYS = [
    "enabled",
    "sameTab",
    "removeAds",
    "blockCheese",
    "skipCharging",
    "hideFloorCards",
    "cleanHeader",
    "minimalHomepage",
    "hideFooterAndWidgets",
    "cleanSearchBox",
    "hidePrompts",
    "cleanUrl",
    "responsiveLayout",
    "hidePlayerOverlays",
    "autoQuality",
    "rememberSpeed",
    "disableAutoNext"
  ];
  const SELECT_KEYS = ["sameTabScope", "playerMode"];

  let currentConfig = Object.assign({}, DEFAULT_CONFIG);

  // ---------- DOM 引用 ----------
  const controlsContainer = document.getElementById("controlsContainer");
  const scopeRow = document.getElementById("scopeRow");
  const statIntercepted = document.getElementById("statIntercepted");
  const statAds = document.getElementById("statAds");
  const statusHint = document.getElementById("statusHint");
  const resetBtn = document.getElementById("resetBtn");

  // ---------- 渲染与保存 ----------
  function renderUI(cfg) {
    for (const key of CHECKBOX_KEYS) {
      const el = document.getElementById(key);
      if (el) el.checked = Boolean(cfg[key]);
    }
    for (const key of SELECT_KEYS) {
      const el = document.getElementById(key);
      if (el) el.value = cfg[key];
    }

    controlsContainer.classList.toggle("disabled", !cfg.enabled);
    scopeRow.classList.toggle("hidden", !cfg.sameTab);
  }

  function saveConfig(nextConfig) {
    currentConfig = Object.assign({}, DEFAULT_CONFIG, nextConfig);
    renderUI(currentConfig);
    chrome.storage.local.set({ [STORAGE_KEY]: currentConfig }, function () {
      statusHint.textContent = "已保存并同步到 B 站页面";
    });
  }

  // ---------- 查询当前标签页实时统计 ----------
  function queryActiveTabStats() {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const tab = tabs && tabs[0];
      if (!tab || typeof tab.id !== "number") return;

      chrome.tabs.sendMessage(tab.id, { type: "GET_STATUS" }, function (resp) {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          statIntercepted.textContent = "-";
          statAds.textContent = "-";
          statusHint.textContent = "当前非 B 站标签页，配置将在 B 站生效";
          return;
        }
        statIntercepted.textContent = String(resp.stats.interceptedCount || 0);
        statAds.textContent = String(resp.stats.hiddenAdsCount || 0);
      });
    });
  }

  // ---------- 事件绑定 ----------
  for (const key of CHECKBOX_KEYS) {
    const el = document.getElementById(key);
    if (!el) continue;
    el.addEventListener("change", function () {
      saveConfig(Object.assign({}, currentConfig, { [key]: el.checked }));
    });
  }

  for (const key of SELECT_KEYS) {
    const el = document.getElementById(key);
    if (!el) continue;
    el.addEventListener("change", function () {
      saveConfig(Object.assign({}, currentConfig, { [key]: el.value }));
    });
  }

  resetBtn.addEventListener("click", function () {
    saveConfig(DEFAULT_CONFIG);
    statusHint.textContent = "已恢复默认设置";
  });

  // ---------- 初始化 ----------
  chrome.storage.local.get(STORAGE_KEY, function (res) {
    if (res && res[STORAGE_KEY]) {
      currentConfig = Object.assign({}, DEFAULT_CONFIG, res[STORAGE_KEY]);
    }
    renderUI(currentConfig);
    queryActiveTabStats();
  });
})();
