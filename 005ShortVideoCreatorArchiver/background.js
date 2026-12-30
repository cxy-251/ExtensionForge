/*
 * 后台 service worker：三个平台共用的一条下载队列。
 *
 * 逻辑整体照搬 003（抖音）那份——一个任务一个 q:<序号> 键、downloadId 落盘续跑、
 * 失败换候选直链、downloaded.txt 攒批写、分批清理下载记录——区别只在于：
 *   - 每个任务带 platform 字段，保存目录 / downloaded.txt 前缀 / 去重键都按平台分开；
 *   - 登录态 Cookie 规则按平台各管各的，Rule ID 分段（快手 1xxx、抖音 2xxx、TikTok 3xxx、小红书 4xxx），
 *     requestDomains 严格限制在本平台域名内，不会把一家的 Cookie 带去另一家；
 *   - 每个平台各一条下载通道（PER_PLATFORM），不同平台同时下、互不排队；
 *   - 暂停、清空都按平台：暂停抖音不影响小红书接着下。
 *
 * 存储键：
 *   q:<序号>                    下载任务
 *   dl:<platform>:<videoId>     去重依据
 *   arc:<platform>:<author>     该作者已下的 videoId 数组（写 downloaded.txt 用）
 *   fail:<platform>:<videoId>   失败清单：这个作品里所有候选直链都试完还没下成功的文件（带直链，可重试）
 *   pausedBy / stats            pausedBy: { 平台: true } 暂停了出队的平台
 */
"use strict";

const PLATFORMS = Object.freeze({
  kuaishou: {
    label: "快手",
    saveRoot: "快手",
    archivePrefix: "kuaishou",
    origin: "https://www.kuaishou.com",
    // 002 一直没带 Cookie 也下得动，这里保持原样不加；要加就填 "kuaishou.com"
    cookieDomain: null,
    cdnDomains: ["kwaicdn.com", "yximgs.com", "kwimgs.com", "ndcimgs.com", "oskwai.com", "djvod.com"],
    selfDomain: null,
    ruleBase: 1000
  },
  douyin: {
    label: "抖音",
    saveRoot: "抖音",
    archivePrefix: "douyin",
    origin: "https://www.douyin.com",
    cookieDomain: "douyin.com",
    cdnDomains: ["douyinvod.com", "zjcdn.com", "douyinpic.com", "iesdouyin.com", "snssdk.com"],
    selfDomain: "douyin.com",
    ruleBase: 2000
  },
  tiktok: {
    label: "TikTok",
    saveRoot: "TikTok",
    archivePrefix: "tiktok",
    origin: "https://www.tiktok.com",
    cookieDomain: "tiktok.com",
    cdnDomains: [
      "tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com",
      "tiktokv.com", "tiktokv.us", "muscdn.com", "ibyteimg.com", "byteoversea.com"
    ],
    selfDomain: "tiktok.com",
    ruleBase: 3000
  },
  xiaohongshu: {
    label: "小红书",
    saveRoot: "小红书",
    archivePrefix: "xiaohongshu",
    origin: "https://www.xiaohongshu.com",
    // 原图 sns-img-bd、视频 sns-video/sns-bak 实测不带 Cookie 也能取，只补 Referer
    cookieDomain: null,
    cdnDomains: ["xhscdn.com"],
    selfDomain: null,
    ruleBase: 4000
  }
});

// 每个平台最多同时 6 路并发下载，跑满本地带宽；不同平台互不阻塞
const PER_PLATFORM = 6;
const BETWEEN_MS = 40;     // 同一批并发发起时的微间隔（毫秒），避免同毫秒扎堆
const MAX_TRIES = 2;
const COOKIE_REFRESH_TTL_MS = 60_000;

const LOG_TAG = "[短视频归档]";

let queue = [];
let pausedBy = {};              // 平台 -> true：这个平台暂停出队（正在下的照常下完）
let quietDownload = true;       // 默认关闭 Chrome 下载气泡/底栏提示，避免全屏看视频时打扰
const isPaused = (p) => !!pausedBy[p];

function applyQuietUi(quiet) {
  try {
    if (chrome.downloads && typeof chrome.downloads.setUiOptions === "function") {
      Promise.resolve(chrome.downloads.setUiOptions({ enabled: !quiet })).catch((err) => {
        console.warn(LOG_TAG, "setUiOptions 失败", err);
      });
    }
  } catch (_) {}
}
// 通道占用不单独记数（加减计数一旦漏一次，通道就永远被假占着），每次都从这两张表实际数：
//   inflight   已经拿到 downloadId、登记在下的
//   starting   已经出队、正在等 chrome.downloads.download 返回 downloadId 的
const starting = new Set();
const inflight = new Map();

// ---------- CDN 直链带上登录态 Cookie ----------
//
// 来历见 docs/踩坑记录.md「二、下载」：一部分直链（尤其挂在 douyin.com / tiktok.com 主域名下的
// /aweme/v1/play/ 兜底地址）不带真实登录态 Cookie 会被拦，Chrome 把拦截页存成 .html。
// chrome.downloads 不能自定义请求头，只能用 declarativeNetRequest 的 session 规则塞进去。
// 主域名那条规则不含 xmlhttprequest，不碰页面自己发的接口请求。

function cookieRuleIds(p) {
  return [p.ruleBase + 901, p.ruleBase + 902];
}

async function refreshCookieRule(key) {
  const p = PLATFORMS[key];
  if (!p || !p.cookieDomain) return;
  try {
    const cookies = await chrome.cookies.getAll({ domain: p.cookieDomain });
    if (!cookies || !cookies.length) return;
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const headers = [
      { header: "cookie", operation: "set", value: cookieHeader },
      { header: "referer", operation: "set", value: p.origin + "/" },
      { header: "origin", operation: "set", value: p.origin }
    ];
    const [cdnId, selfId] = cookieRuleIds(p);
    const addRules = [{
      id: cdnId,
      priority: 2,   // 高于 rules.json 里只有 referer/origin 的静态规则（priority 1）
      action: { type: "modifyHeaders", requestHeaders: headers },
      condition: { requestDomains: p.cdnDomains, resourceTypes: ["xmlhttprequest", "media", "other"] }
    }];
    if (p.selfDomain) {
      addRules.push({
        id: selfId,
        priority: 2,
        action: { type: "modifyHeaders", requestHeaders: headers },
        condition: { requestDomains: [p.selfDomain], resourceTypes: ["media", "other"] }
      });
    }
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [cdnId, selfId], addRules });
  } catch (e) {
    console.warn(LOG_TAG, "刷新", p.label, "Cookie 规则失败", e);
  }
}

function refreshAllCookieRules() {
  return Promise.all(Object.keys(PLATFORMS).map(refreshCookieRule));
}

// 去重 + 缓存节流 + 3 秒超时保险：避免每次 pump 都阻塞等 cookies.getAll
let cookieRefreshInFlight = null;
let lastCookieRefreshAt = 0;
function refreshAllCookieRulesGuarded(force = false) {
  const now = Date.now();
  if (!force && now - lastCookieRefreshAt < COOKIE_REFRESH_TTL_MS) {
    return Promise.resolve();
  }
  if (!cookieRefreshInFlight) {
    cookieRefreshInFlight = refreshAllCookieRules()
      .then(() => { lastCookieRefreshAt = Date.now(); })
      .finally(() => { cookieRefreshInFlight = null; });
  }
  return Promise.race([cookieRefreshInFlight, new Promise((r) => setTimeout(r, 3000))]);
}

// 必须用 chrome.alarms，不能用 setInterval：service worker 闲置会被系统杀掉
refreshAllCookieRules().then(() => { lastCookieRefreshAt = Date.now(); });
chrome.alarms.create("refreshCdnCookie", { periodInMinutes: 4 });
chrome.alarms.create("watchdog", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "refreshCdnCookie") refreshAllCookieRulesGuarded(true);
  else if (alarm.name === "watchdog") watchdog().catch((e) => console.warn(LOG_TAG, "看门狗出错", e));
});

// 这几个站点的埋点 Cookie 变得很勤，按平台合并一下，2 秒内只刷一次
const cookieChangeTimers = new Map();
if (chrome.cookies.onChanged) {
  chrome.cookies.onChanged.addListener((info) => {
    const domain = (info.cookie && info.cookie.domain) || "";
    for (const [key, p] of Object.entries(PLATFORMS)) {
      if (!p.cookieDomain || !domain.endsWith(p.cookieDomain)) continue;
      if (cookieChangeTimers.has(key)) continue;
      cookieChangeTimers.set(key, setTimeout(() => {
        cookieChangeTimers.delete(key);
        refreshCookieRule(key);
      }, 2000));
    }
  });
}

// ---------- 持久化队列：一个任务一个键 ----------
//
// 不要把整条队列存成一个数组（002/003 踩过：1500 条任务 21MB，每下一条重写一遍，
// Chrome 常年 25~50MB/s 写盘）。任务在真正下完之前一直在盘上，SW 被回收也不丢；
// 重新拉起时靠记下的 downloadId 问 Chrome 那一条下完没有。

const QKEY = "q:";
let qseq = 0;

function qkey(n) {
  return QKEY + String(n).padStart(10, "0");   // 补零让键按字典序 = 入队顺序
}

function saveItem(item) {
  if (item.finished) return Promise.resolve();
  return chrome.storage.local.set({ [item.qk]: item })
    .catch((err) => console.warn(LOG_TAG, "写队列项失败", item.qk, err));
}

function dropItem(item) {
  item.finished = true;
  return chrome.storage.local.remove(item.qk)
    .catch((err) => console.warn(LOG_TAG, "删队列项失败", item.qk, err));
}

function savePaused() {
  return chrome.storage.local.set({ pausedBy }).catch(() => {});
}

function usedSlots(platform) {
  let n = 0;
  for (const it of inflight.values()) if (it.platform === platform) n++;
  for (const it of starting) if (it.platform === platform) n++;
  return n;
}

function activeCount() {
  return inflight.size + starting.size;
}

async function reconcile(item) {
  let d = null;
  try { [d] = await chrome.downloads.search({ id: item.dlId }); } catch (_) {}
  if (d && d.url !== item.url) d = null;
  if (d && d.state === "complete") {
    await onItemDone(item);
    return;
  }
  if (d && d.state === "in_progress") {
    inflight.set(d.id, item);
    return;
  }
  delete item.dlId;
  queue.push(item);
  await saveItem(item);
}

async function loadQueue() {
  const allKeys = chrome.storage.local.getKeys
    ? await chrome.storage.local.getKeys()
    : Object.keys(await chrome.storage.local.get(null));
  const keys = allKeys.filter((k) => k.startsWith(QKEY)).sort();
  const got = keys.length ? await chrome.storage.local.get(keys) : {};
  const { pausedBy: pb, paused: legacy, quietDownload: qd } = await chrome.storage.local.get(["pausedBy", "paused", "quietDownload"]);
  pausedBy = Object.assign({}, pb);
  quietDownload = qd === undefined ? true : !!qd;
  applyQuietUi(quietDownload);
  // 旧版本只有一个全局 paused：当时暂停着的，升级后所有平台都保持暂停
  if (legacy !== undefined) {
    if (legacy && !pb) for (const k of Object.keys(PLATFORMS)) pausedBy[k] = true;
    await chrome.storage.local.remove("paused");
    await savePaused();
  }
  const pending = [];
  for (const k of keys) {
    const item = got[k];
    if (!item || typeof item !== "object") continue;
    item.qk = k;
    qseq = Math.max(qseq, Number(k.slice(QKEY.length)) || 0);
    if (item.dlId != null) pending.push(item);
    else queue.push(item);
  }
  for (const item of pending) await reconcile(item);
  console.log(LOG_TAG, "队列已载入", queue.length, "排队 /", activeCount(), "下载中");
}

const ready = loadQueue().catch((err) => console.warn(LOG_TAG, "载入队列失败", err));

// ---------- 统计 ----------

let statsMem = null;
let statsSaveTimer = null;

// 总数 + 按平台分开的数（stats.platforms.<平台>.done/failed/enqueued），面板只看本平台的
async function ensureStats() {
  if (!statsMem) {
    const { stats } = await chrome.storage.local.get("stats");
    statsMem = Object.assign({ done: 0, failed: 0, enqueued: 0 }, stats || {});
    statsMem.platforms = Object.assign({}, statsMem.platforms);
  }
  return statsMem;
}

async function bumpStats(patch, platform) {
  await ensureStats();
  const mine = platform ? (statsMem.platforms[platform] = statsMem.platforms[platform] || {}) : null;
  for (const k of Object.keys(patch)) {
    statsMem[k] = (statsMem[k] || 0) + patch[k];
    if (mine) mine[k] = (mine[k] || 0) + patch[k];
  }
  if (!statsSaveTimer) {
    statsSaveTimer = setTimeout(async () => {
      statsSaveTimer = null;
      if (statsMem) {
        try { await chrome.storage.local.set({ stats: statsMem }); } catch (_) {}
      }
    }, 3000);
  }
}

function countByPlatform() {
  const out = {};
  const done = (statsMem && statsMem.platforms) || {};
  for (const k of Object.keys(PLATFORMS)) {
    out[k] = { queued: 0, active: 0, done: (done[k] && done[k].done) || 0, failed: (done[k] && done[k].failed) || 0 };
  }
  for (const it of queue) if (out[it.platform]) out[it.platform].queued++;
  for (const it of inflight.values()) if (out[it.platform]) out[it.platform].active++;
  for (const it of starting) if (out[it.platform]) out[it.platform].active++;
  return out;
}

// ---------- 文件名 ----------

function safeSeg(s) {
  return String(s == null ? "" : s)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
    .replace(/\.+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "_";
}

function joinPath(parts) {
  return parts.filter(Boolean).map(safeSeg).join("/");
}

// ---------- 展开作品 -> 下载项 ----------

function expand(work, root) {
  const items = [];
  const author = work.author || "未知作者";
  // 同一句文案、同一天发好几条都很常见——videoId 编进文件名，从根上防撞名
  const stem = work.title
    ? [work.dateStr, work.title, work.videoId].filter(Boolean).join("_")
    : [work.dateStr, work.videoId].filter(Boolean).join("_");
  const authorDir = joinPath([root, author]);
  const meta = {
    platform: work.platform, workId: work.videoId, author, authorDir,
    title: work.title || "", dateStr: work.dateStr || "", pageUrl: work.pageUrl || ""
  };

  const vurls = (work.videoUrls && work.videoUrls.length ? work.videoUrls : (work.videoUrl ? [work.videoUrl] : []))
    .filter(Boolean);
  if (work.kind === "video" && vurls.length) {
    items.push({
      url: vurls[0], urls: vurls, urlIdx: 0,
      path: authorDir + "/" + safeSeg(stem) + ".mp4",
      kind: "video", tries: 0, ...meta
    });
  }

  // 每张图可以是一个地址，也可以是一组候选（小红书：原图在前，压缩图兜底），失败换下一个。
  // 扩展名先写 .jpg，真正下载时按实际类型改（见 onDeterminingFilename）
  if (work.imageUrls && work.imageUrls.length) {
    const folder = joinPath([root, author, stem || work.videoId]);
    work.imageUrls.forEach((url, i) => {
      const urls = (Array.isArray(url) ? url : [url]).filter(Boolean);
      if (!urls.length) return;
      items.push({
        url: urls[0], urls, urlIdx: 0,
        path: folder + "/" + String(i + 1).padStart(2, "0") + ".jpg",
        kind: "image", tries: 0, ...meta
      });
    });
  }

  return items;
}

// ---------- 已下载归档 + downloaded.txt ----------
//
// downloaded.txt 不能每下一条就写（下载栏刷一串提示），也不能用计时器防抖（SW 被杀就
// 永远写不出来）。靠真实事件攒批：同一作者攒够 5 条，或者整条队列跑空，才真正写一次。
// 同一路径的上一次还没落盘就再写一次，Chrome 会弹出「重名，要不要覆盖」。download()
// 返回只说明拿到了 id，所以要等这一次结束，才允许同一作者写下一次。

const arcMem = new Map();      // "<platform>:<author>" -> Set<videoId>
const txtWriting = new Set();
const txtDirty = new Set();
const txtPending = new Map();

function arcKey(platform, author) {
  return "arc:" + platform + ":" + author;
}

async function arcAdd(item) {
  const platform = item.platform;
  const author = item.author || "未知作者";
  const k = arcKey(platform, author);
  let set = arcMem.get(k);
  if (!set) {
    const got = await chrome.storage.local.get(k);
    set = new Set(Array.isArray(got[k]) ? got[k] : []);
    arcMem.set(k, set);
  }
  const isNew = !set.has(item.workId);
  if (isNew) set.add(item.workId);
  const patch = { ["dl:" + platform + ":" + item.workId]: Date.now() };
  if (isNew) patch[k] = [...set];
  await chrome.storage.local.set(patch);

  const n = (txtPending.get(k) || 0) + 1;
  const drained = queue.length === 0 && activeCount() === 0;
  if (n >= 5 || drained) {
    txtPending.set(k, 0);
    scheduleTxt(platform, author);
  } else {
    txtPending.set(k, n);
  }
}

// 队列跑空的那一刻，把所有还攒着没写的作者都补写一遍（不然最后不满 5 条的作者会漏）
function flushPendingTxt() {
  for (const [k, n] of txtPending) {
    if (!n) continue;
    txtPending.set(k, 0);
    const rest = k.slice(4);                    // 去掉 "arc:"
    const i = rest.indexOf(":");
    scheduleTxt(rest.slice(0, i), rest.slice(i + 1));
  }
}

async function scheduleTxt(platform, author) {
  const k = arcKey(platform, author);
  if (txtWriting.has(k)) { txtDirty.add(k); return; }
  txtWriting.add(k);
  try { await writeTxtViaDownload(platform, author); } catch (_) {}
  txtWriting.delete(k);
  if (txtDirty.has(k)) { txtDirty.delete(k); scheduleTxt(platform, author); }
}

async function writeTxtViaDownload(platform, author) {
  const p = PLATFORMS[platform];
  if (!p) return;
  const k = arcKey(platform, author);
  const got = await chrome.storage.local.get(k);
  const ids = Array.isArray(got[k]) ? [...new Set(got[k])] : [];
  if (!ids.length) return;
  const body = ids.sort().map((id) => p.archivePrefix + " " + id).join("\n") + "\n";
  const path = joinPath([p.saveRoot, author]) + "/downloaded.txt";
  try {
    const downloadId = await startDownload(
      "data:text/plain;charset=utf-8," + encodeURIComponent(body), path, "overwrite");
    if (downloadId != null) await waitDownloadSettled(downloadId);
  } catch (err) {
    console.warn(LOG_TAG, "写 downloaded.txt 失败", platform, author, err);
  }
}

// 同一份 downloaded.txt 两次下载叠在一起时，后一次会卡在「要不要覆盖」的保存窗口。
// 这里等到 state 离开 in_progress（写完、失败或被取消）再返回。
function waitDownloadSettled(id) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (item) => {
      if (settled) return;
      settled = true;
      try { chrome.downloads.onChanged.removeListener(onChanged); } catch (_) {}
      resolve(item || null);
    };
    function onChanged(delta) {
      if (delta.id !== id || !delta.state || delta.state.current === "in_progress") return;
      chrome.downloads.search({ id }).then((items) => finish(items[0])).catch(() => finish(null));
    }
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id }).then((items) => {
      const item = items[0];
      if (!item || item.state !== "in_progress") finish(item);
    }).catch(() => finish(null));
  });
}

// ---------- 失败清单 ----------
//
// 按「文件」记，不按作品记：图集里只要有一张下成功，作品就记进 dl:（「下载全部」以后会跳过它），
// 没下成功的那几张只能靠这里补。同一个文件以后下成功了（重试或重新采集）就从清单里删掉。

const FKEY = "fail:";
const failKey = (item) => FKEY + item.platform + ":" + item.workId;

async function recordFailure(item, reason) {
  if (!item.workId) return;
  const k = failKey(item);
  const got = await chrome.storage.local.get(k);
  const rec = got[k] || {
    platform: item.platform, workId: item.workId, author: item.author, title: item.title,
    dateStr: item.dateStr || "", pageUrl: item.pageUrl || "", files: []
  };
  rec.at = Date.now();
  const f = { path: item.path, kind: item.kind, urls: item.urls || [item.url], reason: String(reason || "").slice(0, 80) };
  const i = rec.files.findIndex((x) => x.path === f.path);
  if (i >= 0) rec.files[i] = f; else rec.files.push(f);
  await chrome.storage.local.set({ [k]: rec });
}

async function clearFailure(item) {
  if (!item.workId) return;
  const k = failKey(item);
  const got = await chrome.storage.local.get(k);
  const rec = got[k];
  if (!rec) return;
  rec.files = rec.files.filter((x) => x.path !== item.path);
  if (rec.files.length) await chrome.storage.local.set({ [k]: rec });
  else await chrome.storage.local.remove(k);
}

async function listFailures() {
  const keys = (chrome.storage.local.getKeys
    ? await chrome.storage.local.getKeys()
    : Object.keys(await chrome.storage.local.get(null))).filter((k) => k.startsWith(FKEY));
  const got = keys.length ? await chrome.storage.local.get(keys) : {};
  return Object.values(got).filter((r) => r && r.files && r.files.length).sort((a, b) => b.at - a.at);
}

// 用当时记下的直链重新入队（小红书原图不过期，多半能成；抖音/TikTok 直链几小时就失效，多半还会失败，
// 那就得回作者主页重新采集）。记录留着，真下成功了才删。
async function retryFailures(platform) {
  await ready;
  const taken = new Set(queue.map((it) => it.path));
  for (const it of inflight.values()) taken.add(it.path);
  const patch = {};
  let n = 0;
  for (const rec of await listFailures()) {
    if (platform && rec.platform !== platform) continue;
    for (const f of rec.files) {
      if (taken.has(f.path) || !f.urls || !f.urls.length) continue;
      taken.add(f.path);
      const item = {
        url: f.urls[0], urls: f.urls, urlIdx: 0, path: f.path, kind: f.kind, tries: 0,
        platform: rec.platform, workId: rec.workId, author: rec.author, title: rec.title,
        dateStr: rec.dateStr, pageUrl: rec.pageUrl
      };
      item.id = ++qseq;
      item.qk = qkey(item.id);
      patch[item.qk] = item;
      queue.push(item);
      n++;
    }
  }
  if (n) await chrome.storage.local.set(patch);
  pump();
  return n;
}

// ---------- 队列泵 ----------

let pumping = false;
let pumpBeat = 0;               // pump 最近一次有进展的时间；看门狗靠它发现 pump 卡死

async function pump() {
  await ready;
  if (pumping) return;
  pumping = true;
  pumpBeat = Date.now();
  try {
    await refreshAllCookieRulesGuarded();
    for (;;) {
      pumpBeat = Date.now();
      // 找第一个所在平台没暂停、还有空通道的任务；都没有（满了、暂停了、队列空了）就等下次再来
      const i = queue.findIndex((it) => !isPaused(it.platform) && usedSlots(it.platform) < PER_PLATFORM);
      if (i < 0) break;
      const item = queue.splice(i, 1)[0];
      starting.add(item);

      try {
        const downloadId = await startDownload(item.url, item.path, "uniquify");
        starting.delete(item);
        inflight.set(downloadId, item);
        item.dlId = downloadId;
        saveItem(item);
        scheduleWatchdog();
        // 下得特别快（小图、被识别成网页立即取消）的，结束通知可能比 downloadId 先到，先存着的现在处理
        const early = earlyEnds.get(downloadId);
        if (early) { earlyEnds.delete(downloadId); await handleEnd(downloadId, early); }
      } catch (err) {
        starting.delete(item);
        await onItemFailed(item, String(err && err.message || err), true);
      }

      await new Promise((r) => setTimeout(r, BETWEEN_MS + Math.random() * 40));
    }
  } finally {
    pumping = false;
  }
}

async function onItemDone(item) {
  // 先记 dl:（去重依据）再删队列键：中间被打断最坏是 reconcile 再收尾一次，不会漏记
  if (item && item.workId) {
    try { await arcAdd(item); } catch (_) {}
    try { await clearFailure(item); } catch (_) {}
  }
  await dropItem(item);
  await bumpStats({ done: 1 }, item.platform);
  pump();
}

const NON_RETRYABLE_REASONS = new Set(["USER_CANCELED", "SERVER_FORBIDDEN", "SERVER_UNAUTHORIZED"]);

async function onItemFailed(item, reason, fromPump) {
  delete item.dlId;
  if (item.urls && item.urlIdx + 1 < item.urls.length) {
    const expired = NON_RETRYABLE_REASONS.has(reason);
    const playIdx = expired
      ? item.urls.findIndex((u, idx) => idx > item.urlIdx && /\/aweme\/v1\/play\//.test(u))
      : -1;
    item.urlIdx = playIdx >= 0 ? playIdx : item.urlIdx + 1;
    item.url = item.urls[item.urlIdx];
    item.tries = 0;
    // 对已过期的签名 CDN 链（返回 403/HTML）优先直接切到 /aweme/v1/play/ 兜底地址并插回队头立即重放
    if (expired) queue.unshift(item);
    else queue.push(item);
    await saveItem(item);
  } else if (!NON_RETRYABLE_REASONS.has(reason) && item.tries + 1 < MAX_TRIES) {
    item.tries++;
    queue.push(item);
    await saveItem(item);
  } else {
    try { await recordFailure(item, reason); } catch (_) {}
    await dropItem(item);
    await bumpStats({ failed: 1 }, item.platform);
    console.warn(LOG_TAG, "放弃下载", item.path, reason);
  }
  if (!fromPump) pump();
}

// ---------- 看门狗 ----------
//
// 有下载在进行时每 15 秒巡检一次，结合 30 秒 alarm 兜底：结束了的补收尾；被暂停的恢复；
// 连续 STALL_CHECKS 次（约 30 秒）一个字节都没涨的取消掉，换下一个候选直链或腾出通道。
const STALL_CHECKS = 2;
const WATCHDOG_INTERVAL_MS = 15_000;
const progressMem = new Map();   // downloadId -> { bytes, still }
let watchdogTimer = null;
let lastWatchdogAt = 0;

function scheduleWatchdog() {
  if (watchdogTimer || (!inflight.size && !starting.size)) return;
  watchdogTimer = setTimeout(() => {
    watchdogTimer = null;
    watchdog().catch((e) => console.warn(LOG_TAG, "看门狗出错", e));
  }, WATCHDOG_INTERVAL_MS);
}

async function watchdog() {
  await ready;
  const now = Date.now();
  const countStall = now - lastWatchdogAt >= 10_000;
  lastWatchdogAt = now;
  // 启动下载那一步卡死（startDownload 一直不返回等）：超过 45 秒没进展就放掉，重新 pump
  if (pumping && now - pumpBeat > 45_000) {
    console.warn(LOG_TAG, "pump 卡住超过 45 秒，重置");
    pumping = false;
  }
  for (const [id, item] of [...inflight]) {
    let d = null;
    try { [d] = await chrome.downloads.search({ id }); } catch (_) {}
    if (!inflight.has(id)) continue;          // 等的这会儿 onChanged 已经处理了
    if (!d || d.state === "interrupted") {
      inflight.delete(id);
      progressMem.delete(id);
      await onItemFailed(item, d ? (d.error || "interrupted") : "下载记录不见了");
      continue;
    }
    if (d.state === "complete") {
      inflight.delete(id);
      progressMem.delete(id);
      await onItemDone(item);
      continue;
    }
    if (d.paused && d.canResume) { chrome.downloads.resume(id).catch(() => {}); continue; }
    const m = progressMem.get(id) || { bytes: -1, still: 0 };
    if (d.bytesReceived === m.bytes) {
      if (countStall) m.still++;
    } else {
      m.bytes = d.bytesReceived;
      m.still = 0;
    }
    progressMem.set(id, m);
    if (m.still >= STALL_CHECKS) {
      progressMem.delete(id);
      console.warn(LOG_TAG, "下载卡住，取消换下一个候选", item.path);
      chrome.downloads.cancel(id).catch(() => {});
    }
  }
  for (const id of progressMem.keys()) if (!inflight.has(id)) progressMem.delete(id);
  pump();
  scheduleWatchdog();
}

// ---------- 清理下载记录 ----------
//
// chrome.downloads 每个文件都在 Chrome 下载历史留一条记录，Chrome 自己从不清，攒到几十万条
// 会拖慢整个浏览器。只 erase 记录（不碰盘上文件），只挑本扩展发起的、已结束的、不在 inflight 里的。
const ERASE_EVERY = 100;
const SWEEP_PAGE = 500;
let endedSinceSweep = 0;
let sweeping = null;
let sweepAgain = false;
let sweepTimer = null;

function noteDownloadEnded() {
  if (++endedSinceSweep >= ERASE_EVERY) sweepRecords();
}

function sweepSoon() {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(sweepRecords, 10_000);
}

function sweepRecords() {
  if (sweeping) { sweepAgain = true; return sweeping; }
  endedSinceSweep = 0;
  sweeping = (async () => {
    await ready;
    let erased = 0, cursor = null;
    for (;;) {
      const q = { orderBy: ["startTime"], limit: SWEEP_PAGE };
      if (cursor) q.startedAfter = cursor;
      let page;
      try { page = await chrome.downloads.search(q); } catch (_) { break; }
      const mine = page.filter((d) => d.byExtensionId === chrome.runtime.id &&
        d.state !== "in_progress" && !inflight.has(d.id));
      await Promise.all(mine.map((d) => chrome.downloads.erase({ id: d.id }).catch(() => {})));
      erased += mine.length;
      if (page.length < SWEEP_PAGE) break;
      cursor = page[page.length - 1].startTime;
    }
    if (erased) console.log(LOG_TAG, "已清理下载记录", erased, "条");
  })().finally(() => {
    sweeping = null;
    if (sweepAgain) { sweepAgain = false; sweepRecords(); }
  });
  return sweeping;
}

chrome.runtime.onStartup.addListener(() => { ready.then(() => applyQuietUi(quietDownload)); sweepRecords(); });
chrome.runtime.onInstalled.addListener(() => { ready.then(() => applyQuietUi(quietDownload)); sweepRecords(); });

// CDN 个别边缘节点不给视频，回一个验证/拦截网页。以前这种会被存成 .html，Chrome 再当成
// 危险文件拦下来——拦下来的下载可能一直挂在"等用户确认"，不完成也不失败，白占一个并发名额。
// 在 Chrome 拿到响应头、还没开始写盘时看一眼类型：是网页就直接取消，onChanged 收到
// interrupted 后照常走 onItemFailed 换下一个候选直链。
//
// 注册了 onDeterminingFilename 之后，download() 里给的 filename 会被忽略，必须在监听里
// suggest 一次。以前按完整 URL 只存一个名字，对不上就 suggest() 放空。同一个 URL 两笔
// 叠在一起时，后一笔会丢掉名字，文件落到下载目录第一层；地址末尾没有文件名时，中文
// Chrome 的默认名是「下载.mp4」。现在按 downloadId 对；URL 只在同时只有一笔时才用。
// 对不上就等这次 download() 返回 id，id 和路径另写入 storage.session。
const pendingByUrl = new Map();   // url -> suggestion[]
const pendingById = new Map();    // downloadId -> suggestion
const filenameWaiters = new Map(); // downloadId -> (suggestion|null) => void

function rememberSuggestion(suggestion) {
  const list = pendingByUrl.get(suggestion.url) || [];
  list.push(suggestion);
  pendingByUrl.set(suggestion.url, list);
}

function forgetSuggestion(suggestion) {
  const list = pendingByUrl.get(suggestion.url);
  if (list) {
    const i = list.indexOf(suggestion);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) pendingByUrl.delete(suggestion.url);
  }
  if (suggestion.id != null) pendingById.delete(suggestion.id);
}

function takeUniqueUrl(url) {
  const list = url && pendingByUrl.get(url);
  if (!list || list.length !== 1) return null;
  const suggestion = list.pop();
  pendingByUrl.delete(url);
  if (suggestion.id != null) pendingById.delete(suggestion.id);
  return suggestion;
}

function startDownload(url, filename, conflictAction) {
  const suggestion = { url, filename, conflictAction };
  rememberSuggestion(suggestion);
  return chrome.downloads.download({ url, filename, conflictAction, saveAs: false })
    .then((id) => {
      suggestion.id = id;
      const key = "dlname:" + id;
      if (!suggestion.used) pendingById.set(id, suggestion);
      if (chrome.storage && chrome.storage.session) {
        const op = suggestion.used
          ? chrome.storage.session.remove(key)
          : chrome.storage.session.set({ [key]: { filename, conflictAction } });
        op.catch(() => {});
      }
      const waiter = filenameWaiters.get(id);
      if (waiter) {
        filenameWaiters.delete(id);
        waiter(suggestion);
      }
      return id;
    })
    .catch((err) => {
      forgetSuggestion(suggestion);
      throw err;
    });
}

// 图片的扩展名按实际类型定：小红书原图可能是 jpeg 也可能是 webp/png，统一叫 .jpg 会对不上
const IMAGE_EXT = { "image/jpeg": "jpg", "image/webp": "webp", "image/png": "png", "image/gif": "gif", "image/avif": "avif", "image/heic": "heic" };

function withImageExt(suggestion, mime) {
  if (!suggestion) return null;
  const ext = IMAGE_EXT[(mime || "").split(";")[0].trim().toLowerCase()];
  if (ext && /\.jpg$/i.test(suggestion.filename)) {
    suggestion.filename = suggestion.filename.replace(/\.jpg$/i, "." + ext);
  }
  return suggestion;
}

chrome.downloads.onDeterminingFilename.addListener((d, suggest) => {
  if (d.byExtensionId !== chrome.runtime.id) { suggest(); return; }
  const html = /^text\/html\b/i.test(d.mime || "");
  let suggestion = pendingById.get(d.id) || null;
  if (!suggestion) suggestion = takeUniqueUrl(d.url) || takeUniqueUrl(d.finalUrl);
  const finish = (s) => {
    const held = pendingById.get(d.id);
    if (held) forgetSuggestion(held);
    else if (s && s.url) forgetSuggestion(s);
    if (s) s.used = true;
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.remove("dlname:" + d.id).catch(() => {});
    }
    if (html) {
      suggest();
      chrome.downloads.cancel(d.id).catch(() => {});
      return;
    }
    s = withImageExt(s, d.mime);
    if (!s) { suggest(); return; }
    suggest({ filename: s.filename, conflictAction: s.conflictAction });
  };
  if (suggestion || html) { finish(suggestion); return; }

  let settled = false;
  const timer = setTimeout(() => once(null), 3000);
  function once(s) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    filenameWaiters.delete(d.id);
    finish(s);
  }
  filenameWaiters.set(d.id, once);
  // download() 可能在登记等待之前就返回，补看一次，避免同一 URL 的两笔都空等
  const late = pendingById.get(d.id);
  if (late) once(late);
  if (chrome.storage && chrome.storage.session) {
    const key = "dlname:" + d.id;
    chrome.storage.session.get(key).then((got) => {
      const saved = got && got[key];
      if (saved && saved.filename) once(saved);
    }).catch(() => {});
  }
  return true;
});

// downloadId 还没登记就先到的结束通知，等 pump 登记完再处理（只留最近的，免得越攒越多）
const earlyEnds = new Map();   // downloadId -> delta

async function handleEnd(id, delta) {
  const item = inflight.get(id);
  if (!item) return;
  if (delta.state.current === "complete") {
    inflight.delete(id);
    await onItemDone(item);
  } else if (delta.state.current === "interrupted") {
    inflight.delete(id);
    await onItemFailed(item, delta.error ? delta.error.current : "interrupted");
  }
  if (!queue.length && !activeCount()) {
    flushPendingTxt();
    sweepSoon();
  }
}

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state) return;
  await ready;
  const ended = delta.state.current !== "in_progress";
  if (ended) noteDownloadEnded();
  if (!inflight.has(delta.id)) {
    if (ended && starting.size) {
      earlyEnds.set(delta.id, delta);
      if (earlyEnds.size > 50) earlyEnds.delete(earlyEnds.keys().next().value);
    }
    return;
  }
  await handleEnd(delta.id, delta);
});

// 调试用：在扩展的 Service Worker 控制台里运行 svaDebug()
globalThis.svaDebug = () => {
  const by = {};
  for (const p of Object.keys(PLATFORMS)) {
    by[p] = { 排队: queue.filter((i) => i.platform === p).length, 占用通道: usedSlots(p), 暂停: isPaused(p) };
  }
  return {
    各平台: by,
    登记在下: [...inflight.entries()].map(([id, i]) => `${id} ${i.platform} …${i.path.slice(-40)}`),
    正在发起: [...starting].map((i) => `${i.platform} …${i.path.slice(-40)}`),
    pump运行中: pumping,
    pump距上次进展秒: pumping ? Math.round((Date.now() - pumpBeat) / 1000) : null
  };
};

// ---------- 消息 ----------

async function stateSnapshot() {
  await ready;
  return {
    queued: queue.length,
    active: activeCount(),
    pausedBy,
    quietDownload,
    stats: await ensureStats(),
    byPlatform: countByPlatform()
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.cmd === "enqueue") {
    (async () => {
      await ready;
      // 同一个文件已经在排队或正在下，不再重复入队，否则 uniquify 会存出 "xxx (1).mp4"
      const taken = new Set(queue.map((it) => it.path));
      for (const it of inflight.values()) taken.add(it.path);
      const patch = {};
      const perPlatform = {};
      let n = 0, dup = 0;
      for (const w of msg.works || []) {
        if (!w || !PLATFORMS[w.platform]) continue;
        for (const item of expand(w, PLATFORMS[w.platform].saveRoot)) {
          if (taken.has(item.path)) { dup++; continue; }
          taken.add(item.path);
          item.id = ++qseq;
          item.qk = qkey(item.id);
          patch[item.qk] = item;
          queue.push(item);
          n++;
          perPlatform[w.platform] = (perPlatform[w.platform] || 0) + 1;
        }
      }
      if (n) await chrome.storage.local.set(patch);
      for (const [p, k] of Object.entries(perPlatform)) await bumpStats({ enqueued: k }, p);
      pump();
      sendResponse({ ok: true, added: n, skipped: dup, queued: queue.length });
    })();
    return true;
  }

  if (msg.cmd === "getFailures") {
    listFailures().then((list) => sendResponse({ list }));
    return true;
  }
  if (msg.cmd === "recordArchived") {
    (async () => {
      await ready;
      for (const item of msg.items || []) {
        if (!item || !item.workId) continue;
        try {
          await arcAdd({
            platform: item.platform,
            author: item.author,
            workId: item.workId,
          });
        } catch (_) {}
      }
      flushPendingTxt();
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (msg.cmd === "retryFailures") {
    retryFailures(msg.platform).then((added) => sendResponse({ added }));
    return true;
  }
  if (msg.cmd === "clearFailures") {
    (async () => {
      const keys = (await listFailures()).map((r) => FKEY + r.platform + ":" + r.workId);
      if (keys.length) await chrome.storage.local.remove(keys);
      sendResponse({ cleared: keys.length });
    })();
    return true;
  }

  if (msg.cmd === "getState") {
    stateSnapshot().then(sendResponse);
    return true;
  }

  if (msg.cmd === "setQuiet") {
    (async () => {
      await ready;
      quietDownload = !!msg.quiet;
      applyQuietUi(quietDownload);
      await chrome.storage.local.set({ quietDownload }).catch(() => {});
      sendResponse(await stateSnapshot());
    })();
    return true;
  }

  // platform 不给 = 所有平台
  if (msg.cmd === "pauseQueue" || msg.cmd === "resumeQueue") {
    const on = msg.cmd === "pauseQueue";
    const targets = msg.platform && PLATFORMS[msg.platform] ? [msg.platform] : Object.keys(PLATFORMS);
    (async () => {
      await ready;                   // 先等存档读完，不然读档会把这里刚设的状态盖掉
      for (const p of targets) { if (on) pausedBy[p] = true; else delete pausedBy[p]; }
      await savePaused();
      if (!on) pump();
      sendResponse(await stateSnapshot());
    })();
    return true;
  }

  // platform 不给 = 清整条队列；给了就只清那个平台的排队项。正在下的不受影响。
  if (msg.cmd === "clearQueue") {
    (async () => {
      await ready;
      const only = msg.platform && PLATFORMS[msg.platform] ? msg.platform : null;
      const dropped = only ? queue.filter((it) => it.platform === only) : queue;
      queue = only ? queue.filter((it) => it.platform !== only) : [];
      dropped.forEach((it) => { it.finished = true; });
      if (dropped.length) await chrome.storage.local.remove(dropped.map((it) => it.qk)).catch(() => {});
      sendResponse(Object.assign({ cleared: dropped.length }, await stateSnapshot()));
    })();
    return true;
  }

});

// ---------- 续跑 ----------

ready.then(() => { if (queue.length) pump(); });
