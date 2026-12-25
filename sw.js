/* 「우리, 기록」 Service Worker — v1
 * 목적: 홈 화면에 설치한 앱(WebAPK/standalone)이 인터넷이 없어도 앱 껍데기(화면)를 열 수 있게 하고,
 *       온라인일 때는 항상 최신 배포를 받아오게 한다.
 *
 * 전략: 네트워크 우선(Network-first) + 네트워크 실패 시에만 같은 출처의 '정적 자산' 캐시 폴백
 * 원칙(개인정보 보호):
 *   - 같은 출처(예: tmdals6563-lgtm.github.io/our-log/)의 GET 정적 자산만 다룬다.
 *   - Supabase 등 외부 호스트 요청은 절대 가로채지도(respondWith) 캐시하지도 않는다 → 그대로 통과.
 *   - POST 등 비-GET 요청(RPC 조회·사진 업로드·삭제)은 그대로 통과.
 *   - 응답 본문이 JSON API(application/json)인 응답·no-store 응답·리다이렉트 응답은 캐시에 저장하지 않는다.
 *   - 기록·사진은 Supabase RPC(외부 호스트)로만 오가므로 이 캐시에는 절대 들어오지 않는다.
 */
const SW_VERSION = 'v16';
const CACHE_PREFIX = 'our-log-shell-';
const CACHE_NAME = CACHE_PREFIX + SW_VERSION;

// 앱 범위(예: https://…/our-log/) 와 이 스크립트 경로
const SCOPE_URL = new URL('./', self.location.href);
const SCOPE_PATH = SCOPE_URL.pathname; // '/our-log/'
const SW_PATH = new URL(self.location.href).pathname; // '/our-log/sw.js'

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
  if (request.method !== 'GET') return; // RPC(POST)·사진 업로드 등은 그대로 통과

  let url;
  try { url = new URL(request.url); } catch (e) { return; }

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
