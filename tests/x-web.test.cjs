const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const INJECT_SRC = fs.readFileSync(path.join(__dirname, '../x-mutual-checker/inject.js'), 'utf8');
const CONTENT_SRC = fs.readFileSync(path.join(__dirname, '../x-mutual-checker/content.js'), 'utf8');
const AGE_SRC = fs.readFileSync(path.join(__dirname, '../x-mutual-checker/follow-age.js'), 'utf8');

// ---------- 极简 DOM 模拟，用于测试 content.js / inject.js 的选择器与事件 ----------
class MockEl {
  constructor(tag, attrs = {}, text = '') {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v);
    this.children = [];
    this.parentNode = null;
    this._text = text;
    this.hidden = false;
    this.disabled = false;
    this.className = this.attrs.class || '';
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.classList = {
      toggle: () => {},
      add: () => {},
      remove: () => {},
    };
  }
  get textContent() {
    if (this._text) return this._text;
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur.tagName === 'DOCUMENT' || cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'id') this.id = String(v);
    if (k === 'href') this.href = String(v);
    if (k === 'src') this.src = String(v);
    if (k === 'class') this.className = String(v);
    if (k === 'hidden') this.hidden = true;
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k === 'hidden') this.hidden = false;
  }
  append(...kids) {
    for (const k of kids) {
      if (k && k.nodeType === 1) {
        k.parentNode = this;
        this.children.push(k);
      } else if (k != null) {
        this.children.push(String(k));
      }
    }
  }
  prepend(...kids) {
    for (const k of kids.reverse()) {
      if (k && k.nodeType === 1) {
        k.parentNode = this;
        this.children.unshift(k);
      }
    }
  }
  replaceChildren(...kids) {
    this.children = [];
    this.append(...kids);
  }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  addEventListener(ev, fn) {
    (this.listeners[ev] = this.listeners[ev] || []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click || []) fn({ target: this });
  }
  matches(selector) {
    return selector.split(',').some((s) => matchCompound(this, s.trim()));
  }
  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
    const walk = (node) => {
      for (const c of node.children) {
        if (!c || c.nodeType !== 1) continue;
        if (parts.some((p) => matchComplex(c, p, this))) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function matchSimple(el, sel) {
  if (!sel || !el || el.nodeType !== 1) return false;
  let rest = sel;
  const tagM = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagM) {
    if (el.tagName !== tagM[0].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  while (rest.length) {
    if (rest[0] === '#') {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !(el.className || '').split(/\s+/).includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = rest.match(/^\[([^=\]^$*]+)(?:([~|^$*]?=)"([^"]*)"(?:\s+i)?)?\]/);
      if (!m) return false;
      const [, attr, op, val] = m;
      const actual = el.getAttribute(attr);
      const ci = /\s+i\]$/.test(m[0]);
      if (!op) {
        if (actual == null && !(attr === 'hidden' && el.hidden)) return false;
      } else {
        if (actual == null) return false;
        const a = ci ? actual.toLowerCase() : actual;
        const v = ci ? val.toLowerCase() : val;
        if (op === '=' && a !== v) return false;
        if (op === '^=' && !a.startsWith(v)) return false;
        if (op === '*=' && !a.includes(v)) return false;
        if (op === '$=' && !a.endsWith(v)) return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchCompound(el, sel) {
  return matchSimple(el, sel);
}

function matchComplex(el, sel, root) {
  const segs = sel.split(/\s+/).filter(Boolean);
  if (!matchSimple(el, segs[segs.length - 1])) return false;
  let cur = el.parentNode;
  for (let i = segs.length - 2; i >= 0; i--) {
    let found = false;
    while (cur && cur.nodeType === 1 && cur !== root.parentNode) {
      if (matchSimple(cur, segs[i])) {
        found = true;
        cur = cur.parentNode;
        break;
      }
      cur = cur.parentNode;
    }
    if (!found) return false;
  }
  return true;
}

function makeDoc({ links = [], scripts = [], cookie = '', bodyChildren = [] } = {}) {
  const doc = new MockEl('document');
  const head = new MockEl('head');
  const body = new MockEl('body');
  for (const l of links) head.append(new MockEl('link', l));
  for (const s of scripts) head.append(new MockEl('script', s));
  for (const b of bodyChildren) body.append(b);
  doc.append(head, body);
  return {
    head,
    body,
    cookie,
    scripts: head.querySelectorAll('script'),
    documentElement: { lang: 'zh', scrollHeight: 2000 },
    scrollingElement: { scrollHeight: 2000 },
    createElement: (tag) => new MockEl(tag),
    createElementNS: (_ns, tag) => new MockEl(tag),
    createTextNode: (t) => String(t),
    querySelector: (s) => doc.querySelector(s),
    querySelectorAll: (s) => doc.querySelectorAll(s),
  };
}

function makeResponse(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const textBody = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => lower[k.toLowerCase()] || null },
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => textBody,
    clone() {
      return makeResponse(status, body, headers);
    },
  };
}

function bootInject({ fetchImpl, doc, origin = 'https://x.com', perfResources = [] }) {
  const listeners = [];
  const posted = [];
  const storage = new Map();
  class MockXHR {
    open() {}
    setRequestHeader() {}
    send() {}
    addEventListener() {}
  }
  const win = {
    location: { origin },
    document: doc,
    fetch: fetchImpl,
    XMLHttpRequest: MockXHR,
    Request: class {},
    Headers: class {
      get() {
        return null;
      }
    },
    URL,
    URLSearchParams,
    AbortController,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    performance: {
      getEntriesByType: (t) => (t === 'resource' ? perfResources.map((name) => ({ name })) : []),
    },
    scrollTo: () => {},
    scrollBy: () => {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener: (ev, fn) => ev === 'message' && listeners.push(fn),
    postMessage: (data) => posted.push(data),
  };
  win.window = win;
  const ctx = vm.createContext(win);
  const vmWin = vm.runInContext('this', ctx);
  vm.runInContext(INJECT_SRC, ctx);

  function call(type, payload) {
    return new Promise((resolve) => {
      const reqId = Math.floor(Math.random() * 1e9);
      const origPost = win.postMessage;
      win.postMessage = (data) => {
        origPost(data);
        if (data && data.source === 'xmf-page' && data.reqId === reqId) {
          win.postMessage = origPost;
          resolve(data);
        }
      };
      for (const fn of listeners) fn({ source: vmWin, data: { source: 'xmf-content', type, reqId, ...payload } });
    });
  }

  return { win, call, posted, storage };
}

function makeXWebPage(users, cursor) {
  const entries = users.map((u, idx) => ({
    entry_id: 'user-' + idx,
    content: {
      itemContent: {
        __typename: 'TimelineUser',
        user_results: {
          result: {
            __typename: 'User',
            rest_id: u.id,
            core: { screen_name: u.sn, name: u.name },
            avatar: { image_url: 'https://pbs.twimg.com/' + u.id + '.jpg' },
            verification: { is_blue_verified: !!u.blue, verified_type: u.vtype || '' },
            relationship_perspectives: { followed_by: u.followedBy },
            is_followed_by: u.followedBy,
            profile_bio: { description: u.bio || '' },
          },
        },
        ...(u.promoted ? { promotedMetadata: { impressionId: 'ad1' } } : {}),
      },
    },
  }));
  if (cursor) {
    entries.push({
      entry_id: 'cursor-bottom',
      content: { __typename: 'TimelineTimelineCursor', cursor_type: 'Bottom', value: cursor },
    });
  }
  return {
    data: {
      user_result_by_screen_name: {
        result: {
          __typename: 'User',
          rest_id: '1000',
          following_timeline: { timeline: { instructions: [{ entries }] } },
        },
      },
    },
  };
}

async function testInjectXWebFastScanAndDiscovery() {
  const doc = makeDoc({
    cookie: 'twid=u%3D1000; ct0=csrf123',
    links: [
      { rel: 'modulepreload', href: 'https://abs.twimg.com/x-web/x-web/assets/chunk-a.js' },
      { rel: 'modulepreload', href: 'https://abs.twimg.com/x-web/x-web/assets/chunk-following.js' },
    ],
  });
  const boot = bootInject({
    doc,
    fetchImpl: async (url) => {
      if (url.includes('/Following?')) return makeResponse(404, {});
      if (url.includes('chunk-a.js')) return makeResponse(200, 'export const a = 1;');
      if (url.includes('chunk-following.js')) {
        return makeResponse(200, 'params:{id:`FRESH_XWEB_QID`,metadata:{},name:`followingQuery`,operationKind:`query`}');
      }
      if (url.includes('/qbivmRwtGjxkhAtG4OzZwQ/followingQuery?')) return makeResponse(404, {});
      if (url.includes('/FRESH_XWEB_QID/followingQuery?')) {
        const vars = JSON.parse(new URL(url).searchParams.get('variables'));
        assert.strictEqual(vars.screenName, 'ProerCK');
        assert.strictEqual(vars.__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider, true);
        if (!vars.cursor) {
          return makeResponse(
            200,
            makeXWebPage(
              [
                { id: '1000', sn: 'ProerCK', name: 'Me', blue: true, followedBy: false },
                { id: '101', sn: 'alice', name: 'Alice', blue: true, followedBy: true, bio: 'hi' },
                { id: '102', sn: 'bob', name: 'Bob', blue: false, followedBy: false },
                { id: '999', sn: 'ad', name: 'Ad', blue: true, followedBy: false, promoted: true },
              ],
              'CUR_2'
            )
          );
        }
        if (vars.cursor === 'CUR_2') {
          return makeResponse(
            200,
            makeXWebPage([{ id: '103', sn: 'carol', name: 'Carol', blue: true, followedBy: false }], 'CUR_END')
          );
        }
        return makeResponse(200, makeXWebPage([], 'CUR_END'));
      }
      throw new Error('Unexpected URL: ' + url);
    },
  });

  const res = await boot.call('scan', { viewerId: '1000', screenName: 'ProerCK', allowScroll: false, expectTotal: 3 });
  assert.strictEqual(res.mode, 'fast');
  assert.strictEqual(res.endReached, true);
  assert.strictEqual(boot.storage.get('xmf_qid_following_xweb'), 'FRESH_XWEB_QID');
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(res.users.map((u) => [u.id, u.screen_name, u.blue, u.followedBy]))),
    [
      ['101', 'alice', true, true],
      ['102', 'bob', false, false],
      ['103', 'carol', true, false],
    ]
  );
}

async function testInjectXWebScrollCaptureAndProfile() {
  const doc = makeDoc({
    cookie: 'twid=u%3D1000; ct0=csrf123',
    links: [{ rel: 'modulepreload', href: 'https://abs.twimg.com/x-web/x-web/assets/chunk-profile.js' }],
  });
  const { win, call } = bootInject({
    doc,
    fetchImpl: async (url) => {
      if (url.includes('/Following?')) return makeResponse(500, {});
      if (url.includes('/followingQuery?')) {
        // 模拟页面自己调用 followingQuery 返回数据，而扩展快速扫描请求被 500 阻断以进入兜底滚动
        const vars = JSON.parse(new URL(url).searchParams.get('variables'));
        if (vars.count === 20) {
          return makeResponse(
            200,
            vars.cursor === 'END'
              ? makeXWebPage([])
              : makeXWebPage([{ id: '201', sn: 'dave', name: 'Dave', blue: true, followedBy: true }])
          );
        }
        return makeResponse(500, {});
      }
      if (url.includes('chunk-profile.js')) {
        return makeResponse(200, 'params:{id:`PROF_XWEB_QID`,metadata:{},name:`UserByScreenName`,operationKind:`query`}');
      }
      if (url.includes('/gFItwaarqCVk6mXBeVywRA/UserByScreenName?')) return makeResponse(404, {});
      if (url.includes('/PROF_XWEB_QID/UserByScreenName?')) {
        const vars = JSON.parse(new URL(url).searchParams.get('variables'));
        assert.strictEqual(vars.screenName, 'dave');
        return makeResponse(200, {
          data: {
            user_result_by_screen_name: {
              result: {
                rest_id: '201',
                core: { screen_name: 'dave', name: 'Dave' },
                verification: { is_blue_verified: true, verified_type: 'Business' },
                relationship_counts: { followers: 1234, following: 56 },
                profile_bio: { description: 'builder' },
              },
            },
          },
        });
      }
      throw new Error('Unexpected URL: ' + url);
    },
  });

  // 模拟 X 的 x-web 前端在关注页自己发出了 followingQuery（会被 window.fetch 拦截到）
  const xwebUrl =
    'https://api.x.com/graphql/LIVE_QID/followingQuery?variables=' +
    encodeURIComponent(JSON.stringify({ screenName: 'ProerCK', count: 20 }));
  await win.fetch(xwebUrl, { headers: { authorization: 'Bearer TEST_TOKEN' } });
  await new Promise((r) => setTimeout(r, 20));

  // 模拟滚动到底部时 X 返回空尾页，让 scrollScan 命中 lastPageEmpty 快速收敛
  let scrolled = 0;
  win.scrollTo = () => {
    if (++scrolled === 1) {
      const emptyUrl =
        'https://api.x.com/graphql/LIVE_QID/followingQuery?variables=' +
        encodeURIComponent(JSON.stringify({ screenName: 'ProerCK', count: 20, cursor: 'END' }));
      win.fetch(emptyUrl, { headers: { authorization: 'Bearer TEST_TOKEN' } });
    }
  };

  // 测试快速模式失败时，兜底滚动能读出已拦截到的 x-web followingQuery 列表
  const scrollRes = await call('scan', { viewerId: '1000', screenName: 'ProerCK', allowScroll: true, expectTotal: 1 });
  assert.strictEqual(scrollRes.mode, 'scroll');
  assert.strictEqual(scrollRes.users.length, 1);
  assert.strictEqual(scrollRes.users[0].id, '201');
  assert.strictEqual(scrollRes.users[0].blue, true);
  assert.strictEqual(scrollRes.users[0].followedBy, true);

  // 测试 x-web 下的 UserByScreenName 资料补查（含 queryId 过期重发现 + user_result_by_screen_name 解析）
  const prof = await call('userProfile', { screenName: 'dave' });
  assert.strictEqual(prof.ok, true);
  assert.strictEqual(prof.user.id, '201');
  assert.strictEqual(prof.user.blue, true);
  assert.strictEqual(prof.user.verifiedType, 'Business');
  assert.strictEqual(prof.user.followers, 1234);
  assert.strictEqual(prof.user.followingCount, 56);
  assert.strictEqual(prof.user.bio, 'builder');
}

async function testInjectLegacyCompatibility() {
  const doc = makeDoc({
    cookie: 'twid=u%3D1000; ct0=csrf123',
    scripts: [{ src: 'https://abs.twimg.com/responsive-web/client-web/main.abc.js' }],
  });
  const { call } = bootInject({
    doc,
    fetchImpl: async (url) => {
      if (url.includes('/ath0FIohYC_c3Hj3SsxoCg/Following?')) {
        return makeResponse(200, {
          data: {
            user: {
              result: {
                timeline: {
                  timeline: {
                    instructions: [
                      {
                        entries: [
                          {
                            content: {
                              itemContent: {
                                user_results: {
                                  result: {
                                    rest_id: '301',
                                    is_blue_verified: true,
                                    legacy: {
                                      screen_name: 'legacy_u',
                                      name: 'Legacy User',
                                      followers_count: 88,
                                      followed_by: true,
                                    },
                                  },
                                },
                              },
                            },
                          },
                          { content: { cursorType: 'Bottom', value: '0|0' } },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
        });
      }
      throw new Error('Unexpected URL: ' + url);
    },
  });

  const res = await call('scan', { viewerId: '1000', screenName: 'ProerCK', allowScroll: false, expectTotal: 1 });
  assert.strictEqual(res.mode, 'fast');
  assert.strictEqual(res.users.length, 1);
  assert.strictEqual(res.users[0].id, '301');
  assert.strictEqual(res.users[0].blue, true);
  assert.strictEqual(res.users[0].followers, 88);
  assert.strictEqual(res.users[0].followedBy, true);
}

function runContentInVm({ doc, pathname = '/home', search = '', storageInitial = {} }) {
  const store = { ...storageInitial };
  const posted = [];
  const win = {
    location: { origin: 'https://x.com', pathname, search, href: 'https://x.com' + pathname + search },
    document: doc,
    innerHeight: 900,
    innerWidth: 1200,
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    URL,
    URLSearchParams,
    Blob,
    MutationObserver: class {
      observe() {}
    },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)', display: 'block', visibility: 'visible' }),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    scrollTo: () => {},
    confirm: () => true,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener: () => {},
    postMessage: (d) => posted.push(d),
    chrome: {
      runtime: { id: 'test-ext', sendMessage: async () => ({ ok: true }) },
      storage: {
        onChanged: { addListener: () => {} },
        local: {
          get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : { ...store }),
          set: async (obj) => Object.assign(store, obj),
        },
      },
    },
  };
  win.window = win;
  win.top = win;
  const ctx = vm.createContext(win);
  vm.runInContext(AGE_SRC, ctx);
  vm.runInContext(CONTENT_SRC, ctx);
  return { win, store, posted };
}

async function testContentHandleDetectionOnXWeb() {
  // 构造真实 x-web DOM（无 AppTabBar_Profile_Link，main 里有干扰头像按钮）
  const nav = new MockEl('nav', { 'aria-label': '主要' });
  for (const href of ['/home', '/explore', '/notifications', '/i/chat', '/i/grok', '/compose/articles', '/ProerCK']) {
    nav.append(new MockEl('a', { href }));
  }
  const menuBtn = new MockEl('button', { 'aria-label': '账号菜单' });
  menuBtn.append(new MockEl('img', { alt: '@ProerCK' }));

  const main = new MockEl('main');
  const decoyBtn = new MockEl('button', { 'aria-label': 'timeline avatar' });
  decoyBtn.append(new MockEl('img', { alt: '@WrongUser' }));
  main.append(decoyBtn);

  const doc = makeDoc({
    cookie: 'twid=u%3D1000',
    bodyChildren: [nav, menuBtn, main],
  });

  const { posted } = runContentInVm({
    doc,
    pathname: '/home',
    storageInitial: {
      xmf_enabled: true,
      xmf_1000: { lastScanAt: 1700000000000, lastCount: 100, nonFollowback: [], unfollowers: {}, mutual: {}, ignored: {} },
    },
  });
  await new Promise((r) => setTimeout(r, 40));

  // 打开面板并点击「开始扫描」
  const panel = doc.querySelector('.xmf-panel');
  assert.ok(panel, 'panel should be mounted');
  panel.hidden = false;
  const scanBtn = doc.querySelector('.xmf-btn.pri');
  scanBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  const prog = doc.querySelector('.xmf-prog').textContent;
  assert.notStrictEqual(prog, '没识别到你的账号，等页面加载完再试');
  const scanMsg = posted.find((m) => m.source === 'xmf-content' && m.type === 'scan');
  assert.ok(scanMsg, 'should send scan message to inject.js');
  assert.strictEqual(scanMsg.viewerId, '1000');
  assert.strictEqual(scanMsg.screenName, 'ProerCK');
}

async function testContentAutoUnfollowOnXWeb() {
  const main = new MockEl('main');
  const subBtn = new MockEl('button', { 'aria-label': '订阅 @Manster0612' }, '订阅');
  const followBtn = new MockEl(
    'button',
    { 'aria-haspopup': 'dialog', 'aria-label': '取消关注 @Manster0612' },
    '正在关注'
  );
  main.append(subBtn, followBtn);

  const doc = makeDoc({
    cookie: 'twid=u%3D1000',
    bodyChildren: [main],
  });

  followBtn.addEventListener('click', () => {
    const dlg = new MockEl('div', { role: 'alertdialog', 'aria-modal': 'true' });
    const cancelBtn = new MockEl('button', {}, '取消');
    const confirmBtn = new MockEl('button', {}, '取消关注');
    confirmBtn.addEventListener('click', () => {
      dlg.remove();
      followBtn.removeAttribute('aria-haspopup');
      followBtn.setAttribute('aria-label', '关注 @Manster0612');
      followBtn.textContent = '关注';
    });
    dlg.append(cancelBtn, confirmBtn);
    doc.body.append(dlg);
  });

  const { store } = runContentInVm({
    doc,
    pathname: '/Manster0612',
    search: '?xmf_unfollow=555',
  });

  for (let i = 0; i < 20 && !store.xmf_tab_555; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(store.xmf_tab_555)), { ok: true });

  // 已取消关注场景：不应被“订阅”按钮误判，应识别“关注 @Manster0612”并返回本来就没关注
  const main2 = new MockEl('main');
  main2.append(
    new MockEl('button', { 'aria-label': '订阅 @Manster0612' }, '订阅'),
    new MockEl('button', { 'aria-label': '关注 @Manster0612' }, '关注')
  );
  const doc2 = makeDoc({ cookie: 'twid=u%3D1000', bodyChildren: [main2] });
  const r2 = runContentInVm({ doc: doc2, pathname: '/Manster0612', search: '?xmf_unfollow=556' });
  for (let i = 0; i < 20 && !r2.store.xmf_tab_556; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r2.store.xmf_tab_556)), { ok: true, note: '本来就没关注' });
}

let finished = false;
process.on('exit', () => {
  if (!finished) {
    console.error('x-web tests did not finish!');
    process.exitCode = 1;
  }
});

async function main() {
  await testInjectXWebFastScanAndDiscovery();
  await testInjectXWebScrollCaptureAndProfile();
  await testInjectLegacyCompatibility();
  await testContentHandleDetectionOnXWeb();
  await testContentAutoUnfollowOnXWeb();
  finished = true;
  console.log('x-web compatibility tests passed');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
