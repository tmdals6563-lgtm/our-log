/* 「우리, 기록」 Service Worker — v1
 * 목적: 홈 화면에 설치한 앱(WebAPK/standalone)이 인터넷이 없어도 앱 껍데기(화면)를 열 수 있게 하고,
 *       온라인일 때는 항상 최신 배포를 받아오게 한다.
 *
 * 전략: 네트워크 우선(Network-first) + 네트워크 실패 시에만 같은 출처의 '정적 자산' 캐시 폴백
 * 원칙(개인정보 보호):
 *   - 같은 출처(예: tmdals6563-lgtm.github.io/our-log/)의 GET 정적 자산만 다룬다.
 *   - Supabase 등 외부 호스트 요청은 절대 가로채지도(respondWith) 캐시하지도 않는다 → 그대로 통과.
 *   - POST 등 비-GET 요청(RPC 조회·사진 업로드·삭제)은 그대로 통과.
 *     (v88 예외: 같은 출처·같은 앱 범위의 '/our-log/share-target' POST — PWA 공유 시트로 들어온 갤러리 사진 — 만
 *      이 기기 IndexedDB 에 임시 보관하고 ./?shared=1 로 303 리다이렉트한다. 네트워크로는 절대 올리지 않는다.)
 *   - 응답 본문이 JSON API(application/json)인 응답·no-store 응답·리다이렉트 응답은 캐시에 저장하지 않는다.
 *   - 기록·사진은 Supabase RPC(외부 호스트)로만 오가므로 이 캐시에는 절대 들어오지 않는다.
 */
const SW_VERSION = 'v29';
const CACHE_PREFIX = 'our-log-shell-';
const CACHE_NAME = CACHE_PREFIX + SW_VERSION;

// 앱 범위(예: https://…/our-log/) 와 이 스크립트 경로
const SCOPE_URL = new URL('./', self.location.href);
const SCOPE_PATH = SCOPE_URL.pathname; // '/our-log/'
const SW_PATH = new URL(self.location.href).pathname; // '/our-log/sw.js'

/* ── v88 — 📲 갤러리 공유 → 바로 사진 등록(PWA Web Share Target) ─────────────────────
 *  · manifest.webmanifest 의 share_target(action './share-target' · POST · multipart) 요청만
 *    '같은 출처 · 같은 앱 범위'에서 정확히 가로챈다. 다른 POST·외부 호스트는 절대 건드리지 않는다.
 *  · 공유된 사진은 네트워크(서버·Supabase)로 절대 올리지 않고, 이 기기 IndexedDB 에만 임시 보관한다.
 *    앱이 로그인 후 꺼내 가면 즉시 삭제한다. */
const SHARE_TARGET_PATH = SCOPE_PATH + 'share-target';
const SHARE_DB_NAME = 'our_log_share_inbox_v1';
const SHARE_DB_STORE = 'inbox';
const SHARE_DB_KEY = 'pending';
const SHARE_MAX_FILES = 30;

function shareLooksImage(f) {
  if (!f) return false;
  const type = String(f.type || '');
  const name = String(f.name || '');
  return /^image\//i.test(type) || /\.(jpe?g|png|webp|heic|heif|gif|avif)$/i.test(name);
}

function shareOpenDb() {
  return new Promise((resolve, reject) => {
    try {
      if (!self.indexedDB) { reject(new Error('no_idb')); return; }
      const req = self.indexedDB.open(SHARE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        try { if (!db.objectStoreNames.contains(SHARE_DB_STORE)) db.createObjectStore(SHARE_DB_STORE); } catch (e) { }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('idb_open'));
      req.onblocked = () => reject(new Error('idb_blocked'));
    } catch (e) { reject(e); }
  });
}

/* 기존 대기분이 있으면 사진을 이어 붙인다(연달아 공유해도 유실 없음) */
function shareSaveInbox(payload) {
  return shareOpenDb().then(db => new Promise((resolve, reject) => {
    const close = () => { try { db.close(); } catch (e) { } };
    try {
      const tx = db.transaction(SHARE_DB_STORE, 'readwrite');
      const store = tx.objectStore(SHARE_DB_STORE);
      const getReq = store.get(SHARE_DB_KEY);
      getReq.onsuccess = () => {
        const prev = getReq.result;
        let rec = payload;
        if (prev && typeof prev === 'object' && Array.isArray(prev.files) && prev.files.length) {
          rec = {
            v: 1,
            title: payload.title || prev.title || '',
            text: [prev.text, payload.text].filter(Boolean).join('\n').slice(0, 2000),
            files: prev.files.concat(payload.files).slice(0, SHARE_MAX_FILES),
            skipped: (Number(prev.skipped) || 0) + (Number(payload.skipped) || 0),
            sharedAt: payload.sharedAt || Date.now(),
          };
        }
        store.put(rec, SHARE_DB_KEY);
      };
      tx.oncomplete = () => { close(); resolve(true); };
      tx.onerror = () => { close(); reject(tx.error || new Error('idb_tx')); };
      tx.onabort = () => { close(); reject(tx.error || new Error('idb_abort')); };
    } catch (e) { close(); reject(e); }
  }));
}

/* share-target POST → 이미지 File 들만 이 기기 IndexedDB 에 임시 보관 → ./?shared=1 로 303 리다이렉트 */
async function handleShareTarget(request) {
  let redirectUrl = new URL('./?shared=1', SCOPE_URL).href;
  try {
    const fd = await request.formData();
    const titleRaw = fd.get('title');
    const textRaw = fd.get('text');
    const title = typeof titleRaw === 'string' ? titleRaw.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    const text = typeof textRaw === 'string' ? textRaw.trim().slice(0, 2000) : '';
    const got = [];
    let skipped = 0;
    let all = [];
    try { all = fd.getAll('photos'); } catch (e) { all = []; }
    for (const v of all) {
      if (!v || typeof v === 'string') { if (v) skipped++; continue; }
      if (shareLooksImage(v) && v.size > 0) got.push(v); else skipped++;
    }
    if (got.length > SHARE_MAX_FILES) { skipped += got.length - SHARE_MAX_FILES; got.length = SHARE_MAX_FILES; }
    if (got.length) await shareSaveInbox({ v: 1, title, text, files: got, skipped, sharedAt: Date.now() });
  } catch (e) {
    // 저장 실패(저장 공간 부족·IndexedDB 사용 불가 등)해도 앱으로는 안전하게 보낸다
    redirectUrl = new URL('./?shared=1&shfail=1', SCOPE_URL).href;
  }
  return Response.redirect(redirectUrl, 303);
}

// 첫 설치 때 미리 받아 두는 앱 껍데기(모두 공개 정적 파일 — 개인 데이터 아님)
const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
  './styles.css',
  './date.css',
  './config.js',
  './korea-map-data.js',
  './recap.js',
  './pins.js',
  './album.js',
  './notif.js',
  './date.js',
  // v96 — 팩 A·B·C 9개 기능 모듈 (features/*.js · pack-*.css)
  './features/pack-a.css',
  './features/pack-b.css',
  './features/pack-c.css',
  './features/weather.js',
  './features/revisit.js',
  './features/nearby.js',
  './features/packing.js',
  './features/booking.js',
  './features/receipts.js',
  './features/photomap.js',
  './features/triproute.js',
  './features/wrapped.js',
];

// 이 종류의 요청만 캐시 대상으로 삼는다(fetch() 로 만든 임의 요청·XHR 등은 건드리지 않음)
const CACHEABLE_DESTINATIONS = new Set(['document', 'style', 'script', 'image', 'font', 'manifest']);

// 캐시 항목 상한(오래된 것부터 삭제) — 정적 자산 12개 남짓이면 충분
const MAX_CACHE_ENTRIES = 40;

/* 캐시 키는 쿼리스트링(?v=25 같은 캐시 버스팅)을 뺀 '출처 + 경로'로 통일한다.
 * → date.js?v=25 와 date.js?v=26 이 같은 칸을 쓰므로 항목이 중복되지 않고,
 *   네트워크가 될 때마다 최신 응답으로 덮어써진다. */
function cacheKeyFor(url) {
  return url.origin + url.pathname;
}

function isCacheableResponse(response, url) {
  if (!response) return false;
  if (!response.ok || response.status !== 200) return false;
  if (response.type !== 'basic') return false; // 같은 출처 응답만
  if (response.redirected) return false;
  if (url.origin !== SCOPE_URL.origin || !url.pathname.startsWith(SCOPE_PATH)) return false;
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  // API JSON 응답은 매니페스트(application/manifest+json)를 빼고 절대 캐시하지 않는다
  if (ct.indexOf('application/json') === 0) return false;
  const cc = (response.headers.get('cache-control') || '').toLowerCase();
  if (cc.indexOf('no-store') !== -1) return false;
  return true;
}

async function putInCache(key, response) {
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(key, response);
    const keys = await cache.keys();
    if (keys.length > MAX_CACHE_ENTRIES) {
      for (const k of keys.slice(0, keys.length - MAX_CACHE_ENTRIES)) {
        await cache.delete(k);
      }
    }
  } catch (e) {
    /* 캐시 저장 실패(저장 공간 부족 등)는 앱 동작에 영향 없음 */
  }
}

async function networkFirst(request, url) {
  const key = cacheKeyFor(url);
  let fresh;
  try {
    // 문서(HTML)는 HTTP 캐시를 재검증해 새 배포를 바로 받는다. 나머지는 ?v= 버스팅으로 갱신됨.
    const init = request.mode === 'navigate' ? { cache: 'no-cache' } : undefined;
    fresh = init ? await fetch(request, init) : await fetch(request);
  } catch (e) {
    // 네트워크 실패(오프라인) → 캐시 폴백
    const cached = await caches.match(key, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await caches.match(cacheKeyFor(SCOPE_URL), { ignoreSearch: true });
      if (shell) return shell;
    }
    throw e; // 캐시에도 없으면 브라우저 기본 오프라인 오류로 넘김
  }

  if (isCacheableResponse(fresh, url)) {
    // 응답 본문은 한 번만 읽히므로 clone 을 캐시에 저장
    await putInCache(key, fresh.clone());
  }
  return fresh;
}

/* ── install: 앱 껍데기 미리 캐시(실패해도 설치는 계속) + 즉시 활성화 대기 ── */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      await Promise.allSettled(PRECACHE_URLS.map(async (p) => {
        const u = new URL(p, SCOPE_URL);
        const res = await fetch(new Request(u.href, { cache: 'reload', credentials: 'same-origin' }));
        if (isCacheableResponse(res, u)) await cache.put(cacheKeyFor(u), res);
      }));
    } catch (e) {
      /* 미리 받기 실패해도 설치는 계속 진행 */
    }
    await self.skipWaiting();
  })());
});

/* ── activate: 이전 버전 캐시 정리 + 열려 있는 페이지까지 바로 제어 ── */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.indexOf(CACHE_PREFIX) === 0 && n !== CACHE_NAME)
          .map((n) => caches.delete(n))
      );
    } catch (e) { }
    await self.clients.claim();
  })());
});

/* ── fetch: 같은 출처 정적 자산만 네트워크 우선으로 처리 ── */
self.addEventListener('fetch', (event) => {
  const request = event.request;
  let url;
  try { url = new URL(request.url); } catch (e) { return; }

  /* v88 — 📲 Share Target: 같은 출처 · 같은 앱 범위의 share-target POST 만 가로챈다.
     다른 POST(RPC·사진 업로드·삭제 등)·외부 호스트 POST 는 그대로 통과시킨다. */
  if (request.method === 'POST') {
    if (url.origin === SCOPE_URL.origin && url.pathname === SHARE_TARGET_PATH) {
      event.respondWith(handleShareTarget(request));
    }
    return;
  }
  if (request.method !== 'GET') return; // GET 외 요청은 그대로 통과

  // 외부 호스트(Supabase 등)는 절대 가로채지 않는다 — 브라우저가 그대로 요청
  if (url.origin !== SCOPE_URL.origin) return;
  // 앱 범위 밖 경로는 통과
  if (url.pathname.indexOf(SCOPE_PATH) !== 0) return;
  // sw.js 자체는 캐시하지 않음
  if (url.pathname === SW_PATH) return;
  // 정적 자산 성격의 요청만 처리
  if (!CACHEABLE_DESTINATIONS.has(request.destination)) return;

  event.respondWith(networkFirst(request, url));
});

/* 새 서비스 워커로 바로 전환 요청(선택) */
self.addEventListener('message', (event) => {
  const data = event.data;
  if (data === 'SKIP_WAITING' || (data && data.type === 'SKIP_WAITING')) {
    self.skipWaiting();
  }
});

/* ── v84 — 🔔 백그라운드 웹 푸시(선택) ─────────────────────────────────────
 *  · 앱이 닫혀 있어도 서버(Edge Function send-push)가 보낸 푸시를 받아 OS 알림으로 보여 준다.
 *  · 푸시 본문(JSON)은 알림 표시에만 쓰고 캐시·전송하지 않는다(기존 개인정보 보호 원칙 그대로).
 *  · 알림을 누르면 이미 열린 앱 탭을 포커스하거나 앱을 연다(같은 출처 범위 밖 URL 은 무시).
 */
self.addEventListener('push', (event) => {
  let data = null;
  try { data = event.data ? event.data.json() : null; } catch (e) { data = null; }
  if (!data || typeof data !== 'object') {
    let text = '';
    try { text = event.data ? event.data.text() : ''; } catch (e) { text = ''; }
    data = { body: text || '새 알림이 있어요' };
  }
  const title = String(data.title || '🔔 우리, 기록');
  const body = String(data.body || '새 알림이 있어요');
  const tag = (typeof data.tag === 'string' && data.tag) ? data.tag : 'our-log-notif';
  const opts = {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag,
    renotify: true,
    data: { url: (typeof data.url === 'string' && data.url) ? data.url : './' },
  };
  event.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', (event) => {
  try { event.notification.close(); } catch (e) { }
  let target = SCOPE_URL.href;
  try {
    const raw = (event.notification && event.notification.data && event.notification.data.url) || './';
    const u = new URL(raw, SCOPE_URL);
    if (u.origin === SCOPE_URL.origin && u.pathname.indexOf(SCOPE_PATH) === 0) target = u.href;
  } catch (e) { }
  event.waitUntil((async () => {
    try {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of wins) {
        if (c && c.url && c.url.indexOf(SCOPE_URL.origin + SCOPE_PATH) === 0) {
          try { await c.focus(); return; } catch (e) { }
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(target);
    } catch (e) { }
  })());
});
