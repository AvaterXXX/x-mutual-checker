// 运行在页面主环境（MAIN world）：
// 1. 快速模式：直接调用 X 网页版的 Following 接口翻页读取（每页 50 人，约 0.4 秒）
//    接口编号从 X 自己的代码里自动查找，X 更新后也能跟上
// 2. 兜底模式：快速模式不可用时，在关注页自动滚动，读取 X 自己加载的数据
// 3. 调用 X 的取关接口
(() => {
  if (window.__xmfInjected) return;
  window.__xmfInjected = true;

  const SRC_IN = 'xmf-content';
  const SRC_OUT = 'xmf-page';
  // X 网页版公开的 Bearer（所有登录用户通用）；优先使用从页面请求里捕获到的
  const FALLBACK_BEARER =
    'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
  const FALLBACK_QID = 'ath0FIohYC_c3Hj3SsxoCg'; // 旧版 client-web Following 接口编号，找不到新的时才用
  const XWEB_FALLBACK_QID = 'qbivmRwtGjxkhAtG4OzZwQ'; // 新版 x-web followingQuery 接口编号
  const XWEB_PROFILE_FALLBACK_QID = 'gFItwaarqCVk6mXBeVywRA'; // 新版 x-web UserByScreenName 接口编号
  const QID_KEY = 'xmf_qid_following';
  const XWEB_QID_KEY = 'xmf_qid_following_xweb';
  const PROFILE_QID_KEY = 'xmf_qid_userbyscreenname';
  const XWEB_PROFILE_QID_KEY = 'xmf_qid_userbyscreenname_xweb';
  const FOLLOWING_RE = /\/graphql\/([^/]+)\/Following(?:\?|$)/;
  const XWEB_FOLLOWING_RE = /\/graphql\/([^/]+)\/followingQuery(?:\?|$)/;
  const PROFILE_RE = /\/graphql\/([^/]+)\/UserByScreenName(?:\?|$)/;
  const XWEB_FOLLOWING_PV = {
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
    __relay_internal__pv__xclientsfeaturestweetcomponentssupplementaryframeenabledrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestranslationgroktranslatedpostenabledrelayprovider: false,
    __relay_internal__pv__replydownvoteenabledrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestweetcomponentspostctapostctafetchenabledrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestweetcomponentsgrokanalyzepostrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestranslationnoteautotranslationenabledrelayprovider: false,
    __relay_internal__pv__brandpartnerlabelenabledrelayprovider: false,
    __relay_internal__pv__brandpartnerreviewenabledrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestweetcomponentsmediavideochaptersfetchenabledrelayprovider: false,
    __relay_internal__pv__brandpartnertaggingenabledrelayprovider: false,
    __relay_internal__pv__composerv2enabledrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestweetliveeventpostcontextliveeventpostcontextenabledrelayprovider: false,
    __relay_internal__pv__xclientsfeaturestweetsportspostcontextenabledrelayprovider: false,
    __relay_internal__pv__timelineuserbioautotranslationrelayprovider: false,
  };
  const XWEB_PROFILE_PV = {
    __relay_internal__pv__xclientsfeaturesappviewercansendmoneyrelayprovider: false,
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
  };

  let bearer = null;
  let pageTpl = null; // 旧版 client-web Following 请求模板
  let xwebTpl = null; // 新版 x-web followingQuery 请求模板
  let profileTpl = null; // UserByScreenName 请求模板
  const lists = new Map(); // 列表主人 key (userId 或 sn:<handle>) -> Map(用户id -> 用户)，兜底模式用
  const lastPageEmpty = {};
  let respSeq = 0;
  let rateLimitedUntil = 0;
  let scanning = false;
  let stopFlag = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 扫描里用的等待：点“停止”后 0.1 秒内就能退出
  async function nap(ms) {
    const end = Date.now() + ms;
    while (!stopFlag && Date.now() < end) await sleep(Math.min(100, end - Date.now()));
  }
  const post = (type, data = {}) => window.postMessage({ source: SRC_OUT, type, ...data }, location.origin);
  const getCookie = (k) => (document.cookie.match(new RegExp('(?:^|;\\s*)' + k + '=([^;]+)')) || [])[1];

  // ---------- 捕获 X 自己的请求（只读，不改） ----------
  function readAuth(h) {
    if (!h) return;
    let v;
    if (h instanceof Headers) v = h.get('authorization');
    else if (Array.isArray(h)) v = (h.find(([k]) => String(k).toLowerCase() === 'authorization') || [])[1];
    else for (const k in h) if (k.toLowerCase() === 'authorization') v = h[k];
    if (v && /^Bearer /i.test(v)) bearer = v;
  }

  function noteCapturedUrl(url) {
    if (!url) return false;
    const mLegacy = url.match(FOLLOWING_RE);
    if (mLegacy) {
      pageTpl = url;
      try {
        localStorage.setItem(QID_KEY, mLegacy[1]);
      } catch {}
      return true;
    }
    const mXweb = url.match(XWEB_FOLLOWING_RE);
    if (mXweb) {
      xwebTpl = url;
      try {
        localStorage.setItem(XWEB_QID_KEY, mXweb[1]);
      } catch {}
      return true;
    }
    const mProf = url.match(PROFILE_RE);
    if (mProf) {
      profileTpl = url;
      try {
        const v = varsOf(url);
        const isXwebProf = v.screenName != null || /\/\/api\.x\.com\//i.test(url);
        localStorage.setItem(isXwebProf ? XWEB_PROFILE_QID_KEY : PROFILE_QID_KEY, mProf[1]);
      } catch {}
    }
    return false;
  }

  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    let url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || String(input);
      readAuth(init && init.headers);
      if (input instanceof Request) readAuth(input.headers);
    } catch {}
    const res = await origFetch.apply(this, arguments);
    try {
      if (noteCapturedUrl(url)) {
        if (res.status === 429) markRateLimited(res.headers.get('x-rate-limit-reset'));
        else res.clone().json().then((d) => handlePage(url, d)).catch(() => {});
      }
    } catch {}
    return res;
  };

  const XO = XMLHttpRequest.prototype.open;
  const XH = XMLHttpRequest.prototype.setRequestHeader;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__xmfUrl = String(u);
    return XO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (String(k).toLowerCase() === 'authorization' && /^Bearer /i.test(v)) bearer = v;
    return XH.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const url = this.__xmfUrl;
    if (url && noteCapturedUrl(url)) {
      this.addEventListener('load', () => {
        try {
          if (this.status === 429) return markRateLimited(this.getResponseHeader('x-rate-limit-reset'));
          const d = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
          if (d) handlePage(url, d);
        } catch {}
      });
    }
    return XS.apply(this, arguments);
  };

  function markRateLimited(reset) {
    const t = Number(reset) * 1000;
    rateLimitedUntil = t > Date.now() ? Math.min(t, Date.now() + 15 * 60e3) : Date.now() + 60e3;
  }

  // ---------- 解析 ----------
  function varsOf(url) {
    try {
      return JSON.parse(new URL(url, location.origin).searchParams.get('variables') || '{}');
    } catch {
      return {};
    }
  }

  function collectUsers(o, out) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) {
      for (const x of o) collectUsers(x, out);
      return;
    }
    if (o.promotedMetadata || o.promoted_metadata) return;
    if (o.user_results && o.user_results.result) {
      out.push(o.user_results.result);
      return;
    }
    for (const k in o) collectUsers(o[k], out);
  }

  function bottomCursor(o) {
    if (!o || typeof o !== 'object') return null;
    if (Array.isArray(o)) {
      for (const x of o) {
        const c = bottomCursor(x);
        if (c) return c;
      }
      return null;
    }
    const ct = o.cursorType || o.cursor_type;
    if (ct && String(ct).toLowerCase() === 'bottom' && o.value) return o.value;
    for (const k in o) {
      const c = bottomCursor(o[k]);
      if (c) return c;
    }
    return null;
  }

  function norm(r) {
    if (r && r.__typename === 'UserWithVisibilityResults' && r.user) r = r.user;
    if (!r || !r.rest_id) return null;
    const L = r.legacy || {};
    const C = r.core || {};
    const RP = r.relationship_perspectives || {};
    const RC = r.relationship_counts || {};
    const V = r.verification || {};
    let fb =
      RP.followed_by !== undefined
        ? RP.followed_by
        : r.is_followed_by !== undefined
          ? r.is_followed_by
          : L.followed_by;
    // 老版本数据结构里，X 只在“对方关注了你”时才返回 followed_by
    if (fb === undefined && (r.legacy || r.relationship_perspectives || r.is_followed_by !== undefined)) fb = false;
    const followers = typeof RC.followers === 'number' ? RC.followers : typeof L.followers_count === 'number' ? L.followers_count : null;
    const followingCount = typeof RC.following === 'number' ? RC.following : typeof L.friends_count === 'number' ? L.friends_count : null;
    return {
      id: String(r.rest_id),
      screen_name: C.screen_name || L.screen_name || '',
      name: C.name || L.name || '',
      avatar: (r.avatar && r.avatar.image_url) || L.profile_image_url_https || '',
      blue: !!(r.is_blue_verified || V.is_blue_verified),
      verifiedType: V.verified_type || L.verified_type || '',
      followers,
      followedBy: fb === undefined || fb === null ? null : !!fb,
      // 账号状态：X 给受限账号打的标记（主页会显示「此账号暂时受限」），以及对方当前关注了多少人
      interstitial: (r.profile_metadata && r.profile_metadata.profile_interstitial_type) || L.profile_interstitial_type || '',
      followingCount,
      // 个人简介：悬停卡片里显示，截短一点省存储
      bio: String((r.profile_bio && r.profile_bio.description) || L.description || '').slice(0, 200),
    };
  }

  function mergeUser(prev, u) {
    if (!prev) return u;
    return {
      ...prev,
      ...u,
      avatar: u.avatar || prev.avatar,
      blue: !!(prev.blue || u.blue),
      verifiedType: u.verifiedType || prev.verifiedType,
      followers: u.followers != null ? u.followers : prev.followers,
      followingCount: u.followingCount != null ? u.followingCount : prev.followingCount,
      followedBy: u.followedBy != null ? (prev.followedBy === true ? true : u.followedBy) : prev.followedBy,
      interstitial: u.interstitial || prev.interstitial,
      bio: u.bio || prev.bio,
    };
  }

  function addUsers(map, ownerId, ownerSn, data) {
    const raw = [];
    collectUsers(data, raw);
    const snLower = ownerSn ? String(ownerSn).toLowerCase() : '';
    let added = 0;
    for (const r of raw) {
      const u = norm(r);
      if (!u) continue;
      if (ownerId && u.id === ownerId) continue;
      if (snLower && u.screen_name && u.screen_name.toLowerCase() === snLower) continue;
      const prev = map.get(u.id);
      if (!prev) added++;
      map.set(u.id, mergeUser(prev, u));
    }
    return { raw: raw.length, added };
  }

  // X 页面自己加载的数据（兜底模式用，兼容旧版 Following 与新版 x-web followingQuery）
  function handlePage(url, data) {
    const vars = varsOf(url);
    const ownerId =
      (vars.userId && String(vars.userId)) ||
      (data &&
        data.data &&
        data.data.user_result_by_screen_name &&
        data.data.user_result_by_screen_name.result &&
        data.data.user_result_by_screen_name.result.rest_id &&
        String(data.data.user_result_by_screen_name.result.rest_id)) ||
      '';
    const ownerSn = vars.screenName ? String(vars.screenName).toLowerCase() : '';
    const keys = [ownerId, ownerSn ? 'sn:' + ownerSn : ''].filter(Boolean);
    if (!keys.length) return;
    for (const key of keys) {
      if (!lists.has(key)) lists.set(key, new Map());
      const { raw } = addUsers(lists.get(key), ownerId, ownerSn, data);
      lastPageEmpty[key] = raw === 0;
    }
    respSeq++;
  }

  // ---------- 找接口编号：兼容旧版 client-web（queryId:"...",operationName:"..."）与新版 x-web（params:{id:`...`,name:`...`}） ----------
  function isXWeb() {
    if (xwebTpl) return true;
    try {
      return !!document.querySelector('link[href*="/x-web/"], script[src*="/x-web/"]');
    } catch {
      return false;
    }
  }

  function extractQid(text, op, mode = 'any') {
    const esc = op.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mid = '(?:[^{}]|\\{[^{}]*\\}){0,200}';
    if (mode !== 'legacy') {
      const m1 = text.match(new RegExp('params:\\{id:[`"\']([^`"\']+)[`"\']' + mid + 'name:[`"\']' + esc + '[`"\']'));
      if (m1) return m1[1];
      const m2 = text.match(new RegExp('params:\\{' + mid + 'name:[`"\']' + esc + '[`"\']' + mid + 'id:[`"\']([^`"\']+)[`"\']'));
      if (m2) return m2[1];
    }
    if (mode !== 'xweb') {
      const m3 = text.match(new RegExp('queryId:[`"\']([^`"\']+)[`"\']\\s*,\\s*operationName:[`"\']' + esc + '[`"\']'));
      if (m3) return m3[1];
      const m4 = text.match(new RegExp('operationName:[`"\']' + esc + '[`"\']\\s*,\\s*queryId:[`"\']([^`"\']+)[`"\']'));
      if (m4) return m4[1];
    }
    return null;
  }

  function collectBundleUrls(mode = 'any') {
    const out = new Set();
    const pushIf = (u, re) => {
      if (u && re.test(u)) out.add(u);
    };
    if (mode !== 'xweb') {
      for (const s of document.scripts) pushIf(s.src, /client-web/);
    }
    if (mode !== 'legacy') {
      const xwebRe = /\/x-web\/.*\.js(?:\?|$)/;
      for (const s of document.scripts) pushIf(s.src, xwebRe);
      for (const l of document.querySelectorAll('link[rel="modulepreload"][href], link[as="script"][href]')) {
        pushIf(l.href, xwebRe);
      }
      try {
        if (typeof performance !== 'undefined' && performance.getEntriesByType) {
          for (const e of performance.getEntriesByType('resource')) pushIf(e.name, xwebRe);
        }
      } catch {}
    }
    return [...out];
  }

  async function discoverQid(op = 'Following', mode = 'any') {
    const urls = collectBundleUrls(mode);
    const BATCH = 8;
    for (let i = 0; i < urls.length; i += BATCH) {
      const slice = urls.slice(i, i + BATCH);
      const found = await Promise.all(
        slice.map(async (src) => {
          try {
            const res = await origFetch(src);
            if (!res.ok) return null;
            const t = await res.text();
            return extractQid(t, op, mode);
          } catch {
            return null;
          }
        })
      );
      const hit = found.find(Boolean);
      if (hit) return hit;
    }
    return null;
  }

  async function getQid(fresh) {
    if (!fresh) {
      if (pageTpl) return (pageTpl.match(FOLLOWING_RE) || [])[1];
      try {
        const c = localStorage.getItem(QID_KEY);
        if (c) return c;
      } catch {}
    }
    const q = await discoverQid('Following', 'legacy');
    if (q)
      try {
        localStorage.setItem(QID_KEY, q);
      } catch {}
    return q || FALLBACK_QID;
  }

  async function getXWebQid(fresh) {
    if (!fresh) {
      if (xwebTpl) return (xwebTpl.match(XWEB_FOLLOWING_RE) || [])[1];
      try {
        const c = localStorage.getItem(XWEB_QID_KEY);
        if (c) return c;
      } catch {}
    }
    const q = await discoverQid('followingQuery', 'xweb');
    if (q)
      try {
        localStorage.setItem(XWEB_QID_KEY, q);
      } catch {}
    return q || XWEB_FALLBACK_QID;
  }

  function apiHeaders() {
    return {
      authorization: bearer || FALLBACK_BEARER,
      'x-csrf-token': getCookie('ct0') || '',
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-active-user': 'yes',
      'x-twitter-client-language': document.documentElement.lang || 'en',
    };
  }

  async function fetchWithAbort(url, opts) {
    const ac = new AbortController();
    const t0 = Date.now();
    const watch = setInterval(() => (stopFlag || Date.now() - t0 > 20000) && ac.abort(), 100);
    try {
      return await origFetch(url, { credentials: 'include', ...opts, signal: ac.signal });
    } catch {
      return null;
    } finally {
      clearInterval(watch);
    }
  }

  // ---------- 快速模式（旧版 Following 接口：字段最全，带粉丝数与受限标记） ----------
  async function fastScanLegacy(viewerId, screenName, map, expectTotal) {
    let qid = await getQid(false);
    let rediscovered = false;
    let features = {};
    if (pageTpl) {
      try {
        features = JSON.parse(new URL(pageTpl, location.origin).searchParams.get('features') || '{}');
      } catch {}
    }
    let cursor = null;
    let errors = 0;
    while (!stopFlag) {
      if (Date.now() < rateLimitedUntil) {
        const s = Math.ceil((rateLimitedUntil - Date.now()) / 1000);
        post('progress', { count: map.size, total: expectTotal, note: `被 X 限流，${s} 秒后自动继续…` });
        await nap(2000);
        continue;
      }
      const vars = { userId: viewerId, count: 100, includePromotedContent: false };
      if (cursor) vars.cursor = cursor;
      const url =
        `${location.origin}/i/api/graphql/${qid}/Following?variables=${encodeURIComponent(JSON.stringify(vars))}` +
        `&features=${encodeURIComponent(JSON.stringify(features))}`;
      const res = await fetchWithAbort(url, { headers: apiHeaders() });
      if (stopFlag) break;
      if (!res) {
        if (++errors >= 3) return { ok: false, err: '网络请求失败' };
        await nap(1500);
        continue;
      }
      if (res.status === 429) {
        markRateLimited(res.headers.get('x-rate-limit-reset'));
        continue;
      }
      let data = null;
      try {
        data = await res.json();
      } catch {}
      if (!res.ok || !data || !data.data) {
        // 接口编号过期（X 更新了）：重新找一次
        if ((res.status === 404 || res.status === 400) && !rediscovered) {
          rediscovered = true;
          const fresh = await getQid(true);
          if (fresh && fresh !== qid) {
            qid = fresh;
            continue;
          }
        }
        // 缺少参数：按 X 的提示补上再试
        const msg = (data && data.errors && data.errors[0] && data.errors[0].message) || '';
        const miss = msg.match(/cannot be null:\s*(.+)$/);
        if (miss && errors < 3) {
          errors++;
          miss[1].split(',').forEach((k) => k.trim() && (features[k.trim()] = true));
          continue;
        }
        return { ok: false, err: 'HTTP ' + res.status + (msg ? ' ' + msg.slice(0, 60) : '') };
      }
      errors = 0;
      const { raw, added } = addUsers(map, viewerId, screenName, data);
      post('progress', { count: map.size, total: expectTotal, note: '快速读取中…' });
      const next = bottomCursor(data);
      if (!raw || !next || next === cursor || !added) return { ok: true, end: true };
      cursor = next;
    }
    return { ok: true, end: false };
  }

  // ---------- 快速模式（新版 x-web followingQuery 接口） ----------
  async function fastScanXWeb(viewerId, screenName, map, expectTotal) {
    let qid = await getXWebQid(false);
    let rediscovered = false;
    let baseVars = { ...XWEB_FOLLOWING_PV };
    const bases = ['https://api.x.com/graphql', location.origin + '/i/api/graphql'];
    if (xwebTpl) {
      try {
        const u = new URL(xwebTpl, location.origin);
        const tplBase = u.origin + u.pathname.replace(/\/[^/]+\/followingQuery$/, '');
        if (tplBase && !bases.includes(tplBase)) bases.unshift(tplBase);
        else if (tplBase && bases[0] !== tplBase) {
          bases.splice(bases.indexOf(tplBase), 1);
          bases.unshift(tplBase);
        }
        const tv = JSON.parse(u.searchParams.get('variables') || '{}');
        delete tv.cursor;
        baseVars = { ...baseVars, ...tv };
      } catch {}
    }
    let baseIdx = 0;
    let pageSize = 100;
    let cursor = null;
    let errors = 0;
    while (!stopFlag) {
      if (Date.now() < rateLimitedUntil) {
        const s = Math.ceil((rateLimitedUntil - Date.now()) / 1000);
        post('progress', { count: map.size, total: expectTotal, note: `被 X 限流，${s} 秒后自动继续…` });
        await nap(2000);
        continue;
      }
      const vars = { ...baseVars, screenName, count: pageSize };
      if (cursor) vars.cursor = cursor;
      else delete vars.cursor;
      const url = `${bases[baseIdx]}/${qid}/followingQuery?variables=${encodeURIComponent(JSON.stringify(vars))}`;
      const res = await fetchWithAbort(url, { headers: apiHeaders() });
      if (stopFlag) break;
      if (!res) {
        if (baseIdx + 1 < bases.length && map.size === 0) {
          baseIdx++;
          continue;
        }
        if (++errors >= 3) return { ok: false, err: '网络请求失败' };
        await nap(1500);
        continue;
      }
      if (res.status === 429) {
        markRateLimited(res.headers.get('x-rate-limit-reset'));
        continue;
      }
      let data = null;
      try {
        data = await res.json();
      } catch {}
      if (!res.ok || !data || !data.data) {
        if ((res.status === 401 || res.status === 403) && baseIdx + 1 < bases.length && map.size === 0) {
          baseIdx++;
          continue;
        }
        if ((res.status === 404 || res.status === 400) && !rediscovered) {
          rediscovered = true;
          const fresh = await getXWebQid(true);
          if (fresh && fresh !== qid) {
            qid = fresh;
            continue;
          }
        }
        if (res.status === 400 && pageSize > 20 && map.size === 0) {
          pageSize = 20;
          continue;
        }
        const msg = (data && data.errors && data.errors[0] && data.errors[0].message) || '';
        return { ok: false, err: 'HTTP ' + res.status + (msg ? ' ' + msg.slice(0, 60) : '') };
      }
      errors = 0;
      const { raw, added } = addUsers(map, viewerId, screenName, data);
      post('progress', { count: map.size, total: expectTotal, note: '快速读取中…' });
      const next = bottomCursor(data);
      if (!raw || !next || next === cursor || !added) return { ok: true, end: true };
      cursor = next;
    }
    return { ok: true, end: false };
  }

  // ---------- 兜底模式：在关注页自动滚动 ----------
  function collectScrollLists(viewerId, screenName) {
    const keys = [viewerId, screenName ? 'sn:' + screenName.toLowerCase() : ''].filter(Boolean);
    const out = new Map();
    let empty = false;
    for (const k of keys) {
      if (lastPageEmpty[k]) empty = true;
      const m = lists.get(k);
      if (m) for (const [id, u] of m) out.set(id, mergeUser(out.get(id), u));
    }
    return { map: out, empty };
  }

  async function scrollScan(viewerId, screenName, expectTotal) {
    const keys = [viewerId, screenName ? 'sn:' + screenName.toLowerCase() : ''].filter(Boolean);
    for (const k of keys) {
      if (!lists.has(k)) lists.set(k, new Map());
      lastPageEmpty[k] = false;
    }
    let last = -1;
    let idle = 0;
    while (!stopFlag) {
      if (Date.now() < rateLimitedUntil) {
        const cur = collectScrollLists(viewerId, screenName).map;
        post('progress', { count: cur.size, total: expectTotal, note: '被 X 限流，稍后自动继续…' });
        await nap(2000);
        idle = 0;
        continue;
      }
      if (idle > 0 && idle % 3 === 0) {
        window.scrollBy(0, -1200);
        await nap(300);
      }
      const seq = respSeq;
      const se = document.scrollingElement || document.documentElement;
      window.scrollTo(0, se.scrollHeight);
      const end = Date.now() + 2500;
      while (!stopFlag && respSeq === seq && Date.now() < end) await sleep(100);
      await nap(200);
      const { map, empty } = collectScrollLists(viewerId, screenName);
      const n = map.size;
      post('progress', { count: n, total: expectTotal, note: '滚动读取中…' });
      if (n !== last) {
        last = n;
        idle = 0;
      } else idle++;
      if (empty && idle >= 2) break;
      if (idle >= 5) break;
    }
    return collectScrollLists(viewerId, screenName);
  }

  async function scan({ viewerId, screenName, reqId, allowScroll, expectTotal }) {
    if (scanning) return post('scanDone', { reqId, error: '已在扫描中' });
    scanning = true;
    stopFlag = false;
    const sn = String(screenName || '').trim();
    const map = new Map();
    let mode = 'fast';
    let fastErr = null;
    let endReached = false;

    let r = viewerId ? await fastScanLegacy(viewerId, sn, map, expectTotal) : { ok: false, err: '缺少账号 ID' };
    if (r.ok) {
      endReached = r.end;
    } else if (!stopFlag && sn) {
      const legacyErr = r.err;
      const xwebMap = new Map();
      const rx = await fastScanXWeb(viewerId, sn, xwebMap, expectTotal);
      if (rx.ok) {
        for (const [id, u] of xwebMap) map.set(id, mergeUser(map.get(id), u));
        endReached = rx.end;
        r = rx;
      } else {
        for (const [id, u] of xwebMap) map.set(id, mergeUser(map.get(id), u));
        fastErr = `${legacyErr || '旧接口失败'} / x-web: ${rx.err || '未知错误'}`;
      }
    } else {
      fastErr = r.err;
    }

    if (!r.ok) {
      if (!allowScroll || stopFlag) {
        scanning = false;
        return post('scanDone', { reqId, needScroll: !stopFlag, fastErr, users: [...map.values()], aborted: stopFlag });
      }
      mode = 'scroll';
      post('progress', { count: map.size, total: expectTotal, note: '快速模式不可用，改为滚动读取…' });
      const { map: sm, empty } = await scrollScan(viewerId, sn, expectTotal);
      for (const [id, u] of sm) map.set(id, mergeUser(map.get(id), u));
      endReached = !!empty;
    }
    scanning = false;
    post('scanDone', { reqId, users: [...map.values()], mode, fastErr, endReached, aborted: stopFlag });
  }

  async function fetchApi11(path, opts) {
    const urls = [location.origin + '/i/api' + path, 'https://api.x.com' + path];
    let lastRes = null;
    for (let i = 0; i < urls.length; i++) {
      try {
        const res = await origFetch(urls[i], { credentials: 'include', ...opts });
        if (res.ok || (res.status !== 404 && res.status !== 403)) return res;
        lastRes = res;
      } catch (e) {
        if (i === urls.length - 1) throw e;
      }
    }
    return lastRes;
  }

  // ---------- 取关 ----------
  async function unfollow(id) {
    const ct0 = getCookie('ct0');
    if (!ct0) return { ok: false, error: '未登录（缺少 ct0）' };
    try {
      const res = await fetchApi11('/1.1/friendships/destroy.json', {
        method: 'POST',
        headers: { ...apiHeaders(), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ user_id: id }).toString(),
      });
      let body = null;
      try {
        body = await res.json();
      } catch {}
      if (res.ok && body && (body.id_str === id || body.screen_name)) return { ok: true };
      const msg = body && body.errors && body.errors[0] && body.errors[0].message;
      return { ok: false, status: res.status, error: msg || 'HTTP ' + res.status };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  // ---------- 悬停卡片：没存简介的账号，读一次他的资料（和打开 X 个人主页时用同一个接口） ----------
  async function profileQid(mode, fresh) {
    const isX = mode === 'xweb';
    const key = isX ? XWEB_PROFILE_QID_KEY : PROFILE_QID_KEY;
    if (!fresh) {
      if (profileTpl) {
        const m = profileTpl.match(PROFILE_RE);
        const tplIsX = varsOf(profileTpl).screenName != null || /\/\/api\.x\.com\//i.test(profileTpl);
        if (m && tplIsX === isX) return m[1];
      }
      try {
        const c = localStorage.getItem(key);
        if (c) return c;
      } catch {}
    }
    const q = await discoverQid('UserByScreenName', mode);
    if (q)
      try {
        localStorage.setItem(key, q);
      } catch {}
    return q || (isX ? XWEB_PROFILE_FALLBACK_QID : null);
  }

  async function fetchUserProfileByMode(screenName, mode) {
    const isX = mode === 'xweb';
    const xBases = ['https://api.x.com/graphql', location.origin + '/i/api/graphql'];
    for (let attempt = 0; attempt < 2; attempt++) {
      const qid = await profileQid(mode, attempt > 0);
      if (!qid) return { ok: false, retryOther: true, error: '找不到资料接口' };
      const urls = isX
        ? xBases.map(
            (b) =>
              b +
              '/' +
              qid +
              '/UserByScreenName?variables=' +
              encodeURIComponent(JSON.stringify({ ...XWEB_PROFILE_PV, screenName, withIdentity: false }))
          )
        : [
            location.origin +
              '/i/api/graphql/' +
              qid +
              '/UserByScreenName?variables=' +
              encodeURIComponent(JSON.stringify({ screen_name: screenName })) +
              '&features=%7B%7D',
          ];
      let res = null;
      for (let i = 0; i < urls.length; i++) {
        try {
          res = await origFetch(urls[i], { credentials: 'include', headers: apiHeaders() });
          if (res.ok || (res.status !== 401 && res.status !== 403)) break;
        } catch {
          res = null;
        }
      }
      if (!res) return { ok: false, retryOther: true, error: '网络请求失败' };
      if (res.status === 400 || res.status === 404) continue; // 接口编号过期，重新找一次
      if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
      const j = await res.json();
      const raw =
        (j && j.data && j.data.user_result_by_screen_name && j.data.user_result_by_screen_name.result) ||
        (j && j.data && j.data.user && j.data.user.result);
      const u = norm(raw);
      return u ? { ok: true, user: u } : { ok: false, error: '没有资料' };
    }
    return { ok: false, retryOther: true, error: '资料接口不可用' };
  }

  async function userProfile(screenName) {
    try {
      const order = isXWeb() ? ['xweb', 'legacy'] : ['legacy', 'xweb'];
      let last = { ok: false, error: '资料接口不可用' };
      for (const mode of order) {
        try {
          last = await fetchUserProfileByMode(screenName, mode);
          if (last.ok || !last.retryOther) return last;
        } catch (e) {
          last = { ok: false, error: String(e) };
        }
      }
      return last;
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  // ---------- 悬停卡片：你关注的人里有谁关注了他（和 X 自己的悬停卡片用同一个接口） ----------
  async function knownFollowers(id) {
    try {
      const qs = new URLSearchParams({ include_ext_is_blue_verified: 1, skip_status: 1, cursor: -1, user_id: id, count: 3, with_total_count: true });
      const res = await fetchApi11('/1.1/friends/following/list.json?' + qs, {
        headers: apiHeaders(),
      });
      if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
      const j = await res.json();
      return {
        ok: true,
        total: typeof j.total_count === 'number' ? j.total_count : (j.users || []).length,
        users: (j.users || []).slice(0, 3).map((u) => ({ name: u.name, screen_name: u.screen_name, avatar: u.profile_image_url_https })),
      };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== SRC_IN) return;
    const d = e.data;
    if (d.type === 'scan') scan({ ...d, viewerId: d.viewerId ? String(d.viewerId) : '' });
    else if (d.type === 'stopScan') stopFlag = true;
    else if (d.type === 'unfollow') unfollow(String(d.id)).then((r) => post('unfollowResult', { reqId: d.reqId, ...r }));
    else if (d.type === 'userProfile') userProfile(String(d.screenName)).then((r) => post('userProfileResult', { reqId: d.reqId, ...r }));
    else if (d.type === 'knownFollowers') knownFollowers(String(d.id)).then((r) => post('knownFollowersResult', { reqId: d.reqId, ...r }));
  });
})();
