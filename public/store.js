/* Shared Supabase data layer for Best Lekompo Mixtapes */
(function (global) {
  "use strict";
  var videosCacheKey = "blm_mixtapes_cache";
  var cache = [];
  try {
    var savedCache = JSON.parse(sessionStorage.getItem(videosCacheKey) || "[]");
    if (Array.isArray(savedCache)) cache = savedCache;
  } catch (e) {}
  var votedKey = "blm_voter_key";
  function createVoterKey() { return crypto.randomUUID ? crypto.randomUUID() : "v_" + Date.now() + Math.random(); }
  function getVoterKey() {
    var stored = localStorage.getItem(votedKey);
    if (stored) return stored;
    var cookieMatch = document.cookie.match(/(?:^|; )blm_voter_key=([^;]+)/);
    var key = cookieMatch ? decodeURIComponent(cookieMatch[1]) : createVoterKey();
    localStorage.setItem(votedKey, key);
    document.cookie = "blm_voter_key=" + encodeURIComponent(key) + "; Max-Age=31536000; Path=/; SameSite=Lax";
    return key;
  }
  var voterKey = getVoterKey();
  var adminKey = "blm_admin";
  function isVotingOpen() { var day = new Date().getDay(); return day === 6 || day === 0; }
  function toEmbedUrl(url) { if (!url) return ""; var yt = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/); if (yt) return "https://www.youtube.com/embed/" + yt[1]; var vm = url.match(/vimeo\.com\/(?:video\/)?(\d+)/); if (vm) return "https://player.vimeo.com/video/" + vm[1]; return /\/embed\/|player\./.test(url) ? url : ""; }
  function getVideos() { return cache; }
  var refreshInFlight = null;
  var lastSnapshot = "";
  async function refresh() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = fetch("/api/mixtapes", { cache: "no-store", credentials: "same-origin" }).then(function (r) {
      if (!r.ok) throw new Error("load failed");
      return r.json();
    }).then(function (data) {
      var next = (data.mixtapes || []).map(function (v) { return { id:v.id, title:v.title, videoUrl:v.video_url, artwork:v.artwork, votes:v.votes || 0, createdAt:v.created_at }; });
      var snapshot = JSON.stringify(next);
      if (snapshot !== lastSnapshot) {
        cache = next;
        lastSnapshot = snapshot;
        try { sessionStorage.setItem(videosCacheKey, JSON.stringify(cache)); } catch (e) {}
        global.dispatchEvent(new Event("blm:updated"));
      }
      return cache;
    }).finally(function () { refreshInFlight = null; });
    return refreshInFlight;
  }
  async function addVideo(data) { var r = await fetch("/api/mixtapes", { method:"POST", credentials:"same-origin", headers:{"Content-Type":"application/json"}, body:JSON.stringify({title:data.title,video_url:data.videoUrl || "",artwork:data.artwork || ""}) }); if (!r.ok) throw new Error("save failed"); await refresh(); }
  async function deleteVideo(id) { var r = await fetch("/api/mixtapes?id=" + encodeURIComponent(id), { method:"DELETE", credentials:"same-origin" }); if (!r.ok) throw new Error("delete failed"); await refresh(); }
  function vote(id) {
    if (!isVotingOpen()) return Promise.resolve({ok:false,reason:"closed"});
    if (hasVotedAny()) return Promise.resolve({ok:false,reason:"already"});

    // Lock the weekly vote immediately so the interface never waits on the network.
    var week = new Date();
    week.setHours(0, 0, 0, 0);
    week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
    var weekKey = week.toISOString().slice(0, 10);
    localStorage.setItem("blm_voted_week", weekKey);
    localStorage.setItem("blm_voted_mix", id);
    global.dispatchEvent(new Event("blm:updated"));

    return fetch("/api/votes", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({mixtape_id:id,voter_key:voterKey}), keepalive:true})
      .then(function (r) {
        if (r.status === 409) return {ok:false,reason:"already"};
        if (!r.ok) return {ok:false,reason:"error"};
        refresh().catch(function () {});
        return {ok:true};
      })
      .catch(function () {
        localStorage.removeItem("blm_voted_week");
        localStorage.removeItem("blm_voted_mix");
        global.dispatchEvent(new Event("blm:updated"));
        return {ok:false,reason:"error"};
      });
  }
  function hasVotedAny() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return localStorage.getItem("blm_voted_week") === d.toISOString().slice(0, 10);
  }
  function hasVoted(id) {
    return hasVotedAny() && (!id || localStorage.getItem("blm_voted_mix") === String(id));
  }
  async function login(pw) {
    var response = await fetch("/api/admin/session", { method:"POST", credentials:"same-origin", headers:{"Content-Type":"application/json"}, body:JSON.stringify({password:pw}) });
    if (response.status === 429) {
      var data = await response.json().catch(function () { return {}; });
      var blockedError = new Error("Login temporarily blocked.");
      blockedError.code = "login_temporarily_blocked";
      blockedError.retryAfterSeconds = Number(data.retryAfterSeconds || response.headers.get("Retry-After") || 0);
      throw blockedError;
    }
    if (!response.ok) return false;
    sessionStorage.setItem(adminKey,"1");
    return true;
  }
  function loginErrorMessage(error) {
    if (error && error.code === "login_temporarily_blocked") {
      var seconds = Number(error.retryAfterSeconds || 0);
      if (seconds >= 3600) return "Too many incorrect attempts. Please wait about an hour before trying again.";
      var minutes = Math.max(1, Math.ceil(seconds / 60));
      return "Too many incorrect attempts. Please wait about " + minutes + (minutes === 1 ? " minute" : " minutes") + " before trying again.";
    }
    return "Could not sign in. Please try again.";
  }
  var loginCountdownTimers = new WeakMap();
  function startLoginCountdown(error, messageElement, countdownElement, form) {
    if (!form) return;
    var remaining = Math.max(0, Math.ceil(Number(error && error.retryAfterSeconds) || 0));
    var previousTimer = loginCountdownTimers.get(form);
    if (previousTimer) clearInterval(previousTimer);

    var passwordInput = form.querySelector('input[type="password"]');
    var submitButton = form.querySelector('button[type="submit"]');
    form.dataset.loginLocked = "true";
    if (passwordInput) {
      passwordInput.value = "";
      passwordInput.disabled = true;
    }
    if (submitButton) submitButton.disabled = true;
    if (messageElement) messageElement.textContent = "Too many incorrect attempts. Please wait for the countdown to finish.";
    if (!countdownElement) return;
    countdownElement.hidden = false;

    var timer;
    function finish() {
      if (timer) clearInterval(timer);
      loginCountdownTimers.delete(form);
      form.dataset.loginLocked = "false";
      if (passwordInput) {
        passwordInput.disabled = false;
        passwordInput.focus();
      }
      if (submitButton) submitButton.disabled = false;
      countdownElement.textContent = "00:00";
      countdownElement.hidden = true;
      if (messageElement) messageElement.textContent = "You can try again now.";
    }
    function update() {
      if (remaining <= 0) {
        finish();
        return;
      }
      var minutes = Math.floor(remaining / 60);
      var seconds = remaining % 60;
      countdownElement.textContent = "Unlocks in " + minutes + ":" + String(seconds).padStart(2, "0");
      remaining -= 1;
    }

    update();
    if (form.dataset.loginLocked === "true") {
      timer = global.setInterval(update, 1000);
      loginCountdownTimers.set(form, timer);
    }
  }
  async function checkAdminSession() {
    try {
      var response = await fetch("/api/admin/session", { cache:"no-store", credentials:"same-origin" });
      var data = await response.json();
      if (data.authenticated) sessionStorage.setItem(adminKey,"1");
      else sessionStorage.removeItem(adminKey);
      var retryAfterSeconds = Number(data.retryAfterSeconds || 0);
      if (!data.authenticated && retryAfterSeconds > 0) {
        global.dispatchEvent(new CustomEvent("blm:login-locked", {
          detail: { code: "login_temporarily_blocked", retryAfterSeconds: retryAfterSeconds }
        }));
      }
      return !!data.authenticated;
    } catch (e) {
      sessionStorage.removeItem(adminKey);
      return false;
    }
  }
  function isLoggedIn() { return sessionStorage.getItem(adminKey) === "1"; }
  var adminSessionChannel = typeof global.BroadcastChannel === "function"
    ? new global.BroadcastChannel("blm-admin-session")
    : null;
  if (adminSessionChannel) {
    adminSessionChannel.addEventListener("message", function (event) {
      if (event.data !== "logout") return;
      sessionStorage.removeItem(adminKey);
      global.dispatchEvent(new Event("blm:session-ended"));
    });
  }
  async function logout(options) {
    sessionStorage.removeItem(adminKey);
    if (adminSessionChannel) adminSessionChannel.postMessage("logout");
    await fetch("/api/admin/session", {
      method:"DELETE",
      credentials:"same-origin",
      keepalive: !!(options && options.keepalive)
    }).catch(function () {});
  }
  global.BLM = {getVideos,refresh,addVideo,deleteVideo,vote,hasVoted,hasVotedAny,isVotingOpen,toEmbedUrl,login,loginErrorMessage,startLoginCountdown,checkAdminSession,isLoggedIn,logout};
  refresh().catch(function () { global.dispatchEvent(new Event("blm:updated")); });
  // Poll only while the tab is visible, and refresh immediately when users return.
  var pollTimer;
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      if (!document.hidden) refresh().catch(function () {});
    }, 5000);
  }
  function logoutAdminOnDeparture() {
    if (!isLoggedIn()) return;
    logout({ keepalive: true });
    global.dispatchEvent(new Event("blm:session-ended"));
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      clearInterval(pollTimer);
      logoutAdminOnDeparture();
    } else {
      refresh().catch(function () {});
      startPolling();
    }
  });
  global.addEventListener("pagehide", logoutAdminOnDeparture);
  startPolling();
})(window);
