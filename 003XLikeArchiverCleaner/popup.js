(() => {
  "use strict";

  const STORAGE_KEY_CREATORS = "x_like_creators_map";
  const STORAGE_KEY_STATS = "x_like_stats";

  let creatorsMap = {};

  async function refresh() {
    try {
      const data = await chrome.storage.local.get([STORAGE_KEY_CREATORS, STORAGE_KEY_STATS]);
      creatorsMap = (data && data[STORAGE_KEY_CREATORS]) || {};
      const stats = (data && data[STORAGE_KEY_STATS]) || {};

      const count = Object.keys(creatorsMap).length;
      document.getElementById("creators-count").textContent = `${count} 位`;
      document.getElementById("unliked-count").textContent = `${stats.unlikedTotal || 0} 条`;
    } catch (_) {}
  }

  function getCleanHandleList() {
    const list = Object.keys(creatorsMap)
      .map((h) => h.trim())
      .filter((h) => h.startsWith("@") && h.length > 1);
    list.sort();
    return list;
  }

  document.getElementById("btn-copy").onclick = async () => {
    const handles = getCleanHandleList();
    if (handles.length === 0) {
      alert("当前尚未抓取到发图推主，请先进入 X 的点赞页扫描！");
      return;
    }
    const text = handles.join("\n");
    const btn = document.getElementById("btn-copy");
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = `✅ 已复制 ${handles.length} 位推主！`;
      setTimeout(() => {
        btn.textContent = "📋 复制 @推主 清单 (进 omniHub)";
      }, 2000);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      btn.textContent = `✅ 已复制 ${handles.length} 位推主！`;
      setTimeout(() => {
        btn.textContent = "📋 复制 @推主 清单 (进 omniHub)";
      }, 2000);
    }
  };

  document.getElementById("btn-export").onclick = () => {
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
  };

  document.getElementById("btn-open-x").onclick = () => {
    chrome.tabs.create({ url: "https://x.com" });
  };

  document.getElementById("btn-clear").onclick = async () => {
    const count = Object.keys(creatorsMap).length;
    if (!confirm(`确定要清空已存的 ${count} 位推主记录吗？`)) return;
    await chrome.storage.local.remove(STORAGE_KEY_CREATORS);
    creatorsMap = {};
    refresh();
  };

  refresh();
})();
