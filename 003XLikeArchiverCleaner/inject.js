/*
 * 页面主世界（MAIN world）脚本，document_start 注入，先于推特自身脚本运行。
 *
 * 核心任务：
 * 拦截 X (Twitter) 原生加载点赞列表的 GraphQL 接口（/graphql/.../Likes），
 * 从 JSON 响应中提取推文与媒体类型（区分发图 / 视频 / 纯文字）以及推主 screen_name，
 * 并通过 postMessage 安全派发给隔离世界的 content 脚本。
 *
 * 不修改任何请求体或请求头，纯旁路解析，不触发额外网络请求，不碰鉴权签名。
 */
(() => {
  "use strict";
  if (window.__xLikeCleanerInjected) return;
  window.__xLikeCleanerInjected = true;

  const TAG_INJECT = "x-like-cleaner-inject";
  const TAG_CONTENT = "x-like-cleaner-content";

  const BUFFER_LIMIT = 500;
  const buffer = [];
  let contentReady = false;

  const log = (...args) => {
    try {
      console.debug("[X点赞管家·inject]", ...args);
    } catch (_) {}
  };

  function sendToContent(payload) {
    payload.source = TAG_INJECT;
    if (!contentReady) {
      if (buffer.length < BUFFER_LIMIT) buffer.push(payload);
      return;
    }
    window.postMessage(payload, "*");
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== TAG_CONTENT) return;
    if (ev.data.type === "READY") {
      contentReady = true;
      if (buffer.length > 0) {
        log(`content 握手完成，补发缓冲批次: ${buffer.length}`);
        while (buffer.length > 0) {
          window.postMessage(buffer.shift(), "*");
        }
      }
    }
  });

  // ---------- GraphQL 响应结构解析 ----------

  function parseTweetObject(tweet) {
    if (!tweet) return null;
    if (tweet.__typename === "TweetWithVisibilityResults" && tweet.tweet) {
      tweet = tweet.tweet;
    }
    const id = tweet.rest_id;
    if (!id) return null;

    let user = tweet.core?.user_results?.result;
    if (user && user.__typename === "UserWithVisibilityResults" && user.user) {
      user = user.user;
    }
    const screenName = user?.legacy?.screen_name || "";
    const name = user?.legacy?.name || screenName;
    const avatar = user?.legacy?.profile_image_url_https || "";

    const mediaList =
      tweet.legacy?.extended_entities?.media ||
      tweet.legacy?.entities?.media ||
      [];

    let hasVideo = false;
    let hasPhoto = false;
    const photoUrls = [];

    for (const m of mediaList) {
      const type = (m.type || "").toLowerCase();
      if (type === "video" || type === "animated_gif") {
        hasVideo = true;
      } else if (type === "photo") {
        hasPhoto = true;
        if (m.media_url_https) photoUrls.push(m.media_url_https);
      }
    }

    const isImageTweet = hasPhoto && !hasVideo;
    const isVideoTweet = hasVideo;
    const isOtherTweet = !hasPhoto && !hasVideo;

    return {
      id,
      screenName,
      handle: screenName ? `@${screenName.toLowerCase()}` : "",
      name,
      avatar,
      hasVideo,
      hasPhoto,
      isImageTweet,
      isVideoTweet,
      isOtherTweet,
      photoCount: photoUrls.length,
      fullText: (tweet.legacy?.full_text || "").replace(/\s+/g, " ").trim().slice(0, 120),
      favorited: tweet.legacy?.favorited !== false
    };
  }

  function extractTweetsFromData(data) {
    if (!data || typeof data !== "object") return [];
    const found = [];

    // 递归查找所有的 tweet_results 对象
    function walk(obj) {
      if (!obj || typeof obj !== "object") return;
      if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) walk(obj[i]);
        return;
      }

      if (obj.tweet_results && obj.tweet_results.result) {
        const item = parseTweetObject(obj.tweet_results.result);
        if (item) found.push(item);
      }

      for (const k of Object.keys(obj)) {
        if (k !== "tweet_results" && typeof obj[k] === "object") {
          walk(obj[k]);
        }
      }
    }

    walk(data);
    return found;
  }

  function handlePossibleLikesResponse(url, json) {
    try {
      const path = (location.pathname || "").toLowerCase();
      // 必须真正处于点赞页面时才解析转发，在首页、通知等普通页面绝对静默
      if (!path.includes("likes")) return;
      if (!url.includes("/graphql/")) return;

      const tweets = extractTweetsFromData(json);
      if (tweets.length > 0) {
        log(`拦截到 Likes 时间线数据，识别出推文: ${tweets.length} 条`);
        sendToContent({
          type: "LIKES_BATCH",
          tweets,
          timestamp: Date.now()
        });
      }
    } catch (e) {
      log("解析 Likes 响应失败", e);
    }
  }

  // ---------- 劫持 window.fetch ----------

  const rawFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await rawFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      if (url && (url.includes("/graphql/") || /likes/i.test(url))) {
        const clone = res.clone();
        clone
          .json()
          .then((data) => handlePossibleLikesResponse(url, data))
          .catch(() => {});
      }
    } catch (_) {}
    return res;
  };

  // ---------- 劫持 XMLHttpRequest ----------

  const rawOpen = XMLHttpRequest.prototype.open;
  const rawSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xUrl = url;
    return rawOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", () => {
      try {
        const url = this.__xUrl || "";
        if (url && (url.includes("/graphql/") || /likes/i.test(url))) {
          const text = this.responseText;
          if (text && text.charCodeAt(0) === 123 /* '{' */) {
            const data = JSON.parse(text);
            handlePossibleLikesResponse(url, data);
          }
        }
      } catch (_) {}
    });
    return rawSend.apply(this, args);
  };

  log("旁路监听已挂载");
})();
