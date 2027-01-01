(function () {
  "use strict";

  var EDITION = "personal";
  var LEVEL_CLASS = { "높음": "high", "보통": "mid", "낮음": "low" };
  var COLUMNS = "id,category,title,link,source,published_at,importance,importance_level,tags,duplicate_of,summary";
  var PAGE_SIZE = 1000;
  var COOLDOWN_SECONDS = 60;
  var SENT_MESSAGE = "등록된 이메일이면 로그인 링크가 도착합니다. 메일함(스팸함 포함)을 확인하세요.";
  var EMPTY_MESSAGE = "표시할 기사가 없습니다. 기간을 늘려 보거나 로그인한 이메일이 등록되어 있는지 확인하세요.";

  var client = null;
  var userId = null;
  var groups = [];
  var loadSeq = 0;
  var loading = false;
  var failed = false;
  var cooldownTimer = null;
  var filters = { category: "", level: "", tag: "", query: "" };

  var dateFormat = new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function show(viewId) {
    ["view-boot", "view-message", "view-login", "view-news"].forEach(function (id) {
      $(id).hidden = id !== viewId;
    });
  }

  function showMessage(title, body) {
    $("message-title").textContent = title;
    $("message-body").textContent = body;
    show("view-message");
  }

  function isSecretKey(key) {
    if (key.indexOf("sb_secret_") === 0) return true;
    // 예전 방식의 service_role JWT 도 같은 이유로 거부한다.
    try {
      var payload = key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return JSON.parse(atob(payload)).role === "service_role";
    } catch (e) {
      return false;
    }
  }

  /* ---------- 로그인 ---------- */

  // 만료된 링크 등은 URL hash 에 오류가 실려 온다. 안내 후 hash 를 지운다.
  function consumeHashError() {
    var params = new URLSearchParams(window.location.hash.slice(1));
    var code = params.get("error_code") || params.get("error");
    if (!code) return;
    var text = code === "otp_expired"
      ? "로그인 링크가 만료되었거나 이미 사용되었습니다. 아래에서 새 링크를 받아 주세요."
      : "로그인 링크로 로그인하지 못했습니다. 새 링크를 받아 다시 시도해 주세요.";
    $("link-error").textContent = text;
    $("link-error").hidden = false;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }

  function setLoginStatus(text) {
    $("login-status").textContent = text;
    $("login-status").hidden = !text;
  }

  function startCooldown() {
    var until = Date.now() + COOLDOWN_SECONDS * 1000;
    var button = $("send");
    clearInterval(cooldownTimer);
    function tick() {
      var left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(cooldownTimer);
        button.disabled = false;
        button.textContent = "로그인 링크 다시 받기";
        return;
      }
      button.disabled = true;
      button.textContent = "다시 보내기 (" + left + "초)";
    }
    tick();
    cooldownTimer = setInterval(tick, 1000);
  }

  async function sendLink(event) {
    event.preventDefault();
    var button = $("send");
    var email = $("email").value.trim();
    if (button.disabled || !email) return;
    button.disabled = true;
    button.textContent = "보내는 중…";
    $("link-error").hidden = true;
    setLoginStatus("");

    var error = null;
    try {
      var result = await client.auth.signInWithOtp({
        email: email,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: window.location.origin + window.location.pathname
        }
      });
      error = result.error;
    } catch (e) {
      error = { name: "AuthRetryableFetchError" };
    }

    if (error && error.status === 429) {
      setLoginStatus("요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.");
      startCooldown();
    // 서버의 5xx 오류도 이름이 같으므로, 응답 코드가 없을 때만 연결 문제로 본다.
    } else if (error && !error.status && error.name === "AuthRetryableFetchError") {
      setLoginStatus("서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.");
      button.disabled = false;
      button.textContent = "로그인 링크 받기";
    } else if (error && error.status >= 500) {
      setLoginStatus("로그인 메일을 보내지 못했습니다. 잠시 후에도 같으면 관리자에게 알려 주세요.");
      button.disabled = false;
      button.textContent = "로그인 링크 받기";
    } else {
      // 등록 여부가 드러나지 않도록 미등록 오류도 성공과 똑같이 안내한다.
      setLoginStatus(SENT_MESSAGE);
      startCooldown();
    }
  }

  async function logout() {
    var button = $("logout");
    button.disabled = true;
    try {
      var result = await client.auth.signOut({ scope: "local" });
      if (result.error) throw result.error;
    } catch (e) {
      window.alert("로그아웃하지 못했습니다. 다시 시도해 주세요.");
    }
    button.disabled = false;
  }

  function applySession(session) {
    if (!session) {
      userId = null;
      groups = [];
      loadSeq++;
      $("list").replaceChildren();
      $("account").hidden = true;
      $("account-email").textContent = "";
      show("view-login");
      return;
    }
    $("account-email").textContent = session.user.email || "";
    $("account").hidden = false;
    show("view-news");
    // 탭 전환이나 토큰 갱신 때마다 다시 불러오지 않는다.
    if (session.user.id !== userId) {
      userId = session.user.id;
      $("link-error").hidden = true;
      setLoginStatus("");
      load();
    }
  }

  /* ---------- 데이터 ---------- */

  async function fetchRows(days) {
    var since = new Date(Date.now() - days * 86400000).toISOString();
    var rows = [];
    for (;;) {
      var result = await client.from("news_articles")
        .select(COLUMNS)
        .eq("edition", EDITION)
        .gte("published_at", since)
        .order("published_at", { ascending: false })
        .order("id", { ascending: false })
        .range(rows.length, rows.length + PAGE_SIZE - 1);
      if (result.error) throw result.error;
      // 서버의 최대 행 수가 더 작아도 빠짐없이 받도록 빈 응답에서 멈춘다.
      if (!result.data.length) return rows;
      rows = rows.concat(result.data);
    }
  }

  function time(row) { return Date.parse(row.published_at) || 0; }
  function compareId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
  function newestFirst(a, b) { return time(b) - time(a) || compareId(b, a); }
  function oldestFirst(a, b) { return time(a) - time(b) || compareId(a, b); }

  function groupRows(rows) {
    var map = new Map();
    var seen = new Set();
    rows.forEach(function (row) {
      // 페이지를 나눠 받는 중 새 기사가 들어오면 같은 행이 두 번 올 수 있다.
      if (seen.has(String(row.id))) return;
      seen.add(String(row.id));
      var key = String(row.duplicate_of === null || row.duplicate_of === undefined ? row.id : row.duplicate_of);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    });
    return Array.from(map, function (entry) {
      var members = entry[1].slice().sort(oldestFirst);
      var main = members.find(function (row) { return String(row.id) === entry[0]; }) || members[0];
      // 여러 분류에 함께 수집된 같은 기사(같은 링크)는 한 번만 센다.
      var links = new Set([main.link]);
      return {
        key: entry[0],
        main: main,
        others: members.filter(function (row) {
          if (row === main || links.has(row.link)) return false;
          links.add(row.link);
          return true;
        })
      };
    });
  }

  async function load() {
    var seq = ++loadSeq;
    loading = true;
    failed = false;
    groups = [];
    render();
    try {
      var rows = await fetchRows(Number($("period").value));
      if (seq !== loadSeq) return;
      groups = groupRows(rows);
    } catch (e) {
      if (seq !== loadSeq) return;
      console.error(e);
      failed = true;
    }
    loading = false;
    fillTags();
    render();
  }

  /* ---------- 화면 ---------- */

  function tagsOf(row) { return Array.isArray(row.tags) ? row.tags : []; }

  function fillTags() {
    var tags = new Set();
    groups.forEach(function (g) { tagsOf(g.main).forEach(function (t) { tags.add(t); }); });
    if (filters.tag && !tags.has(filters.tag)) tags.add(filters.tag);
    var select = $("tag");
    select.replaceChildren(new Option("전체", ""));
    Array.from(tags).sort(function (a, b) { return a.localeCompare(b, "ko"); }).forEach(function (t) {
      select.add(new Option(t, t));
    });
    select.value = filters.tag;
    select.closest("label").hidden = tags.size === 0;
  }

  // 분류를 제외한 조건. 분류 탭의 건수를 세는 데에도 쓴다.
  function matches(group) {
    if (filters.level && group.main.importance_level !== filters.level) return false;
    if (filters.tag && tagsOf(group.main).indexOf(filters.tag) === -1) return false;
    if (filters.query) {
      return [group.main].concat(group.others).some(function (row) {
        return ((row.title || "") + "\n" + (row.summary || "") + "\n" + (row.source || "")).toLowerCase().indexOf(filters.query) !== -1;
      });
    }
    return true;
  }

  // 분류 이름은 공개 코드에 적지 않고, 불러온 기사에서 먼저 저장된 순서로 만든다.
  function categories() {
    var first = new Map();
    groups.forEach(function (g) {
      var name = g.main.category;
      if (name && (!first.has(name) || g.main.id < first.get(name))) first.set(name, g.main.id);
    });
    var names = Array.from(first.keys()).sort(function (a, b) { return first.get(a) - first.get(b); });
    if (filters.category && names.indexOf(filters.category) === -1) names.push(filters.category);
    return names;
  }

  function renderTabs(candidates) {
    var active = document.activeElement && document.activeElement.dataset.category;
    var buttons = [""].concat(categories()).map(function (category) {
      var count = category
        ? candidates.filter(function (g) { return g.main.category === category; }).length
        : candidates.length;
      var button = el("button", "tab", category || "전체");
      button.type = "button";
      button.dataset.category = category;
      button.setAttribute("aria-pressed", String(filters.category === category));
      button.append(" ", el("span", "count", loading || failed ? "–" : String(count)));
      button.addEventListener("click", function () {
        filters.category = category;
        render();
      });
      return button;
    });
    $("tabs").replaceChildren.apply($("tabs"), buttons);
    if (typeof active === "string") {
      buttons.forEach(function (b) { if (b.dataset.category === active) b.focus(); });
    }
  }

  function safeUrl(link) {
    try {
      var url = new URL(link);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
    } catch (e) {
      return null;
    }
  }

  function titleNode(row) {
    var title = row.title || "(제목 없음)";
    var href = safeUrl(row.link);
    if (!href) return el("span", "title-text", title);
    var a = el("a", "title-text", title);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.append(el("span", "sr-only", " (새 탭에서 열림)"));
    return a;
  }

  function dateNode(row) {
    var date = new Date(row.published_at);
    if (isNaN(date)) return el("span", "", "날짜 없음");
    var node = el("time", "", dateFormat.format(date));
    node.dateTime = date.toISOString();
    return node;
  }

  function articleNode(group, index) {
    var row = group.main;
    var item = el("li", "article");

    var level = row.importance_level || "미분류";
    var badge = el("span", "level level-" + (LEVEL_CLASS[level] || "low"), level);
    badge.prepend(el("span", "sr-only", "중요도 "));

    var body = el("div", "article-body");
    var heading = el("h2", "article-title");
    heading.append(titleNode(row));

    var meta = el("p", "meta");
    meta.append(el("span", "source", row.source || "언론사 미상"), dateNode(row));
    if (!filters.category) meta.append(el("span", "", row.category || ""));
    body.append(heading);
    if (row.summary) body.append(el("p", "article-summary", row.summary));
    body.append(meta);

    var tags = tagsOf(row);
    if (tags.length) {
      var tagList = el("ul", "tags");
      tagList.setAttribute("aria-label", "태그");
      tags.forEach(function (t) { tagList.append(el("li", "", t)); });
      body.append(tagList);
    }

    if (group.others.length) {
      var button = el("button", "more");
      var list = el("ul", "duplicates");
      list.id = "dup-" + index;
      var setOpen = function (open) {
        group.open = open;
        list.hidden = !open;
        button.setAttribute("aria-expanded", String(open));
        button.textContent = "같은 소식 " + group.others.length + "건" + (open ? " 접기" : " 보기");
      };
      button.type = "button";
      button.setAttribute("aria-controls", list.id);
      button.addEventListener("click", function () { setOpen(!group.open); });
      group.others.slice().sort(newestFirst).forEach(function (other) {
        var li = el("li");
        li.append(el("span", "source", other.source || "언론사 미상"), titleNode(other));
        list.append(li);
      });
      setOpen(Boolean(group.open));
      body.append(button, list);
    }

    item.append(badge, body);
    return item;
  }

  function setState(text, retry) {
    $("state").hidden = !text;
    $("state-text").textContent = text;
    $("retry").hidden = !retry;
  }

  function render() {
    var candidates = groups.filter(matches);
    var visible = candidates.filter(function (g) {
      return !filters.category || g.main.category === filters.category;
    });
    var byLatest = $("sort").value === "latest";
    visible.sort(function (a, b) {
      var byImportance = byLatest ? 0 : (b.main.importance || 0) - (a.main.importance || 0);
      return byImportance || newestFirst(a.main, b.main);
    });

    renderTabs(candidates);
    $("list").replaceChildren.apply($("list"), visible.map(articleNode));

    var extra = visible.reduce(function (sum, g) { return sum + g.others.length; }, 0);
    $("summary").textContent = loading || failed || !visible.length
      ? ""
      : "기사 " + visible.length + "건" + (extra ? " · 같은 소식 " + extra + "건은 묶음" : "");

    if (loading) setState("기사를 불러오는 중입니다…", false);
    else if (failed) setState("기사를 불러오지 못했습니다. 연결 상태를 확인하고 다시 시도해 주세요.", true);
    else if (!groups.length) setState(EMPTY_MESSAGE, false);
    else if (!visible.length) setState("조건에 맞는 기사가 없습니다. 필터를 바꾸거나 초기화해 보세요.", false);
    else setState("", false);
  }

  function bindControls() {
    $("login-form").addEventListener("submit", sendLink);
    $("logout").addEventListener("click", logout);
    $("retry").addEventListener("click", load);
    $("period").addEventListener("change", load);
    $("sort").addEventListener("change", render);
    $("level").addEventListener("change", function () { filters.level = this.value; render(); });
    $("tag").addEventListener("change", function () { filters.tag = this.value; render(); });
    $("search").addEventListener("input", function () {
      filters.query = this.value.trim().toLowerCase();
      render();
    });
    // 기간과 정렬은 보기 설정이라 남기고, 거르는 조건만 지운다.
    $("reset").addEventListener("click", function () {
      filters = { category: "", level: "", tag: "", query: "" };
      $("search").value = "";
      $("level").value = "";
      $("tag").value = "";
      render();
    });
  }

  function start() {
    var config = window.APP_CONFIG || {};
    var url = String(config.supabaseUrl || "").trim();
    var key = String(config.publishableKey || "").trim();

    if (!url || !key) {
      showMessage("설정이 필요합니다", "config.js 에 Supabase URL 과 publishable 키를 넣어 주세요.");
      return;
    }
    if (isSecretKey(key)) {
      showMessage("실행할 수 없습니다", "config.js 에 비밀 키가 들어 있습니다. 즉시 지우고 Supabase에서 해당 키를 폐기한 뒤 publishable 키를 넣어 주세요.");
      return;
    }
    if (!window.supabase || !window.supabase.createClient) {
      showMessage("불러오지 못했습니다", "로그인에 필요한 파일을 받지 못했습니다. 연결 상태를 확인하고 새로고침해 주세요.");
      return;
    }

    consumeHashError();
    bindControls();
    try {
      client = window.supabase.createClient(url, key, {
        auth: {
          flowType: "implicit",
          detectSessionInUrl: true,
          persistSession: true,
          autoRefreshToken: true
        }
      });
    } catch (e) {
      console.error(e);
      showMessage("설정이 필요합니다", "config.js 의 Supabase URL 형식을 확인해 주세요.");
      return;
    }
    // 콜백 안에서 supabase 메서드를 기다리면 교착되므로 처리를 뒤로 미룬다.
    client.auth.onAuthStateChange(function (event, session) {
      setTimeout(function () { applySession(session); }, 0);
    });
  }

  start();
})();
