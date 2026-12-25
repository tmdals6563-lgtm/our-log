/* 「우리, 기록」 — 팩 A ③ 🌤️ 날씨 자동 기록 모듈 (features/weather.js)
 *  · 기록 날짜 + 좌표로 그날 날씨(맑음·비·기온)를 Open-Meteo 무료 API에서 가져와 작은 배지로 보여 준다.
 *    - 과거 날짜(오늘보다 5일 넘게 지난 날): archive-api.open-meteo.com/v1/archive
 *    - 최근·오늘·미래(오늘 -5일 ~ 오늘 +15일): api.open-meteo.com/v1/forecast
 *    - API 키 없음 · 비용 0 · 외부 계정 0.
 *  · WMO 날씨 코드(0~99) → 한국어 라벨 + 이모지 + 대분류(kind: clear|cloud|fog|rain|snow|thunder).
 *  · localStorage 캐시(our_log_wx_v1:lat_lng_날짜) + 메모리 캐시 + 동시 요청 합치기(inflight):
 *      - 지난 날: 30일 (확정 기록이라 거의 안 바뀜)
 *      - 오늘·미래(예보): 1시간
 *  · 실패·오프라인·좌표 없음·날짜 없음·미래 16일 초과 → 예외 없이 조용히 null. 기록 저장을 절대 막지 않는다.
 *  · DB 스키마·RPC 변경 0 · 쓰기 0.
 *  · 사용법:
 *      const w = await OurLogWeather.fetchWeather(lat, lng, '2026-12-24');   // { icon, label, tempMin, tempMax, code, source, date } | null
 *      el.innerHTML = OurLogWeather.badgeHTML(w);                              // 작은 칩 HTML
 *      await OurLogWeather.fill(el, lat, lng, '2026-12-24');                   // 없으면 el.hidden = true (조용히 숨김)
 *  · 테스트용 주입: fetchWeather(lat, lng, date, { fetchImpl, now, storage, timeoutMs })
 */
(function () {
  'use strict';

  const STORAGE_PREFIX = 'our_log_wx_v1:';
  const TTL_PAST_MS = 30 * 24 * 60 * 60 * 1000;   // 지난 날 확정 날씨: 30일
  const TTL_FUTURE_MS = 60 * 60 * 1000;           // 오늘·예보: 1시간
  const FORECAST_AHEAD_DAYS = 15;                 // Open-Meteo 예보 = 오늘부터 16일(오늘 + 15일까지)
  const ARCHIVE_AFTER_DAYS = 5;                   // 오늘보다 5일 넘게 지난 날짜는 archive API (archive 는 약 5일 지연)
  const FORECAST_PAST_LIMIT_DAYS = 92;            // forecast API 가 허용하는 과거 범위 (대체 조회용)
  const FETCH_TIMEOUT_MS = 6000;
  const KST_OFFSET_MS = 9 * 3600 * 1000;
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* WMO Weather interpretation codes (Open-Meteo 문서 기준) → 한국어 라벨 · 이모지 · 대분류 */
  const WMO_CODES = {
    0: { icon: '☀️', label: '맑음', kind: 'clear' },
    1: { icon: '🌤️', label: '대체로 맑음', kind: 'clear' },
    2: { icon: '⛅', label: '구름 조금', kind: 'cloud' },
    3: { icon: '☁️', label: '흐림', kind: 'cloud' },
    45: { icon: '🌫️', label: '안개', kind: 'fog' },
    48: { icon: '🌫️', label: '서리 안개', kind: 'fog' },
    51: { icon: '🌦️', label: '약한 이슬비', kind: 'rain' },
    53: { icon: '🌦️', label: '이슬비', kind: 'rain' },
    55: { icon: '🌦️', label: '진한 이슬비', kind: 'rain' },
    56: { icon: '🌧️', label: '어는 이슬비', kind: 'rain' },
    57: { icon: '🌧️', label: '진한 어는 이슬비', kind: 'rain' },
    61: { icon: '🌧️', label: '약한 비', kind: 'rain' },
    63: { icon: '🌧️', label: '비', kind: 'rain' },
    65: { icon: '🌧️', label: '센 비', kind: 'rain' },
    66: { icon: '🌧️', label: '어는 비', kind: 'rain' },
    67: { icon: '🌧️', label: '센 어는 비', kind: 'rain' },
    71: { icon: '❄️', label: '약한 눈', kind: 'snow' },
    73: { icon: '❄️', label: '눈', kind: 'snow' },
    75: { icon: '❄️', label: '센 눈', kind: 'snow' },
    77: { icon: '🌨️', label: '눈 알갱이', kind: 'snow' },
    80: { icon: '🌦️', label: '약한 소나기', kind: 'rain' },
    81: { icon: '🌦️', label: '소나기', kind: 'rain' },
    82: { icon: '⛈️', label: '센 소나기', kind: 'rain' },
    85: { icon: '🌨️', label: '약한 소낙눈', kind: 'snow' },
    86: { icon: '🌨️', label: '센 소낙눈', kind: 'snow' },
    95: { icon: '⛈️', label: '뇌우', kind: 'thunder' },
    96: { icon: '⛈️', label: '뇌우 · 우박', kind: 'thunder' },
    99: { icon: '⛈️', label: '센 뇌우 · 우박', kind: 'thunder' },
  };
  const UNKNOWN = { icon: '⛅', label: '날씨', kind: 'cloud' };

  /** WMO 코드 → { code, icon, label, kind } (알 수 없는 코드면 null 코드로 안전 반환) */
  function codeInfo(code) {
    if (code === null || code === undefined || code === '') return { code: null, icon: UNKNOWN.icon, label: UNKNOWN.label, kind: UNKNOWN.kind };
    const c = Math.round(Number(code));
    if (!isFinite(c)) return { code: null, icon: UNKNOWN.icon, label: UNKNOWN.label, kind: UNKNOWN.kind };
    const hit = WMO_CODES[c];
    if (hit) return { code: c, icon: hit.icon, label: hit.label, kind: hit.kind };
    // 근접 코드가 있으면 그 안내를 빌린다 (Open-Meteo 확장 코드 대비)
    let best = null, bd = Infinity;
    Object.keys(WMO_CODES).forEach(k => { const d = Math.abs(Number(k) - c); if (d < bd) { bd = d; best = WMO_CODES[k]; } });
    return best ? { code: c, icon: best.icon, label: best.label, kind: best.kind } : { code: c, icon: UNKNOWN.icon, label: UNKNOWN.label, kind: UNKNOWN.kind };
  }

  function validCoord(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return false;
    const a = Number(lat), b = Number(lng);
    return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
  }

  /** 'YYYY-MM-DD' · 'YYYY.MM.DD' · 'YYYY/MM/DD' · ISO → 'YYYY-MM-DD' (없거나 잘못되면 '') */
  function normalizeDate(v) {
    const m = String(v == null ? '' : v).trim().match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (!m) return '';
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return '';
    return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  function ymdUTC(ds) { const p = String(ds).split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function diffDays(a, b) { return Math.round((ymdUTC(a) - ymdUTC(b)) / 86400000); }
  /** Asia/Seoul 기준 오늘 날짜 — 기기 시간대와 무관하게 KST 로 계산 */
  function kstToday(now) {
    const ms = now instanceof Date ? now.getTime() : (now != null ? new Date(now).getTime() : Date.now());
    return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
  }
  function round1(n) { return Math.round(Number(n) * 10) / 10; }

  function defaultStorage() {
    try { if (typeof localStorage !== 'undefined' && localStorage) return localStorage; } catch (e) { }
    return null;
  }

  /* 메모리 캐시 · 동시 요청 합치기 — localStorage 가 막혀 있어도 같은 세션에서는 재요청하지 않는다 */
  const memCache = Object.create(null); // key → { ts, ttl, data }
  const inflight = Object.create(null); // key → Promise<data|null>

  function cacheKey(lat, lng, dateStr) {
    const ds = normalizeDate(dateStr);
    return `${STORAGE_PREFIX}${Number(lat).toFixed(3)}_${Number(lng).toFixed(3)}_${ds}`;
  }
  function isWeatherObj(w) {
    return !!(w && typeof w === 'object' && typeof w.icon === 'string' && typeof w.label === 'string' && w.code !== null && w.code !== undefined && isFinite(Number(w.code)));
  }
  function readCache(storage, key, nowMs) {
    const m = memCache[key];
    if (m && isWeatherObj(m.data) && (nowMs - m.ts) < m.ttl) return m.data;
    if (m && (nowMs - m.ts) >= m.ttl) delete memCache[key];
    if (storage) {
      try {
        const raw = storage.getItem(key);
        if (raw) {
          const o = JSON.parse(raw);
          if (o && isWeatherObj(o.data) && isFinite(Number(o.ts)) && isFinite(Number(o.ttl)) && (nowMs - Number(o.ts)) < Number(o.ttl)) {
            memCache[key] = { ts: Number(o.ts), ttl: Number(o.ttl), data: o.data };
            return o.data;
          }
        }
      } catch (e) { }
    }
    return null;
  }
  function writeCache(storage, key, data, ttl, nowMs) {
    memCache[key] = { ts: nowMs, ttl, data };
    if (storage) {
      try { storage.setItem(key, JSON.stringify({ ts: nowMs, ttl, data })); } catch (e) { }
    }
  }
  function clearMemoCache() { Object.keys(memCache).forEach(k => { delete memCache[k]; }); }

  function buildUrl(source, lat, lng, ds) {
    const base = source === 'archive'
      ? 'https://archive-api.open-meteo.com/v1/archive'
      : 'https://api.open-meteo.com/v1/forecast';
    const q = [
      'latitude=' + encodeURIComponent(Number(lat).toFixed(4)),
      'longitude=' + encodeURIComponent(Number(lng).toFixed(4)),
      'start_date=' + encodeURIComponent(ds),
      'end_date=' + encodeURIComponent(ds),
      'daily=weather_code,temperature_2m_max,temperature_2m_min',
      'timezone=Asia%2FSeoul',
    ].join('&');
    return base + '?' + q;
  }

  /** Open-Meteo 1회 호출 — 실패하면 null (예외는 밖에서 잡는다) */
  async function callApi(source, lat, lng, ds, o) {
    // opts.fetchImpl 을 명시적으로 null 로 주면 네트워크를 쓰지 않는다(테스트·오프라인 강제용)
    const fetchImpl = ('fetchImpl' in o) ? o.fetchImpl : (typeof fetch === 'function' ? fetch : null);
    if (typeof fetchImpl !== 'function') return null;
    const url = buildUrl(source, lat, lng, ds);
    let timer = null, ctrl = null;
    try {
      if (typeof AbortController === 'function' && o.timeoutMs !== 0) {
        ctrl = new AbortController();
        timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { } }, Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : FETCH_TIMEOUT_MS);
      }
      const init = { cache: 'no-store' };
      if (ctrl) init.signal = ctrl.signal;
      const res = await fetchImpl(url, init);
      if (!res || !res.ok) return null;
      const j = await res.json();
      const dly = j && j.daily;
      if (!dly || !Array.isArray(dly.time) || !dly.time.length) return null;
      const codes = dly.weather_code || dly.weathercode || [];
      let i = dly.time.indexOf(ds);
      if (i < 0) i = 0;
      const rawCode = codes[i];
      if (rawCode === null || rawCode === undefined || rawCode === '') return null;
      const code = Number(rawCode);
      if (!isFinite(code)) return null;
      const info = codeInfo(code);
      const tmax = Number((dly.temperature_2m_max || [])[i]);
      const tmin = Number((dly.temperature_2m_min || [])[i]);
      return {
        icon: info.icon,
        label: info.label,
        kind: info.kind,
        code: info.code,
        tempMin: isFinite(tmin) ? round1(tmin) : null,
        tempMax: isFinite(tmax) ? round1(tmax) : null,
        date: ds,
        source,
      };
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * 그날 날씨 1건 조회.
   * @param {number|string} lat
   * @param {number|string} lng
   * @param {string} dateStr 'YYYY-MM-DD'
   * @param {{fetchImpl?:Function, now?:Date|number, storage?:Storage|null, timeoutMs?:number}} [opts]
   * @returns {Promise<{icon:string,label:string,kind:string,code:number,tempMin:number|null,tempMax:number|null,date:string,source:'forecast'|'archive'}|null>}
   */
  async function fetchWeather(lat, lng, dateStr, opts) {
    try {
      const o = opts || {};
      if (!validCoord(lat, lng)) return null;
      const ds = normalizeDate(dateStr);
      if (!ds) return null;
      const nowMs = o.now != null ? (o.now instanceof Date ? o.now.getTime() : Number(o.now) || Date.now()) : Date.now();
      const today = kstToday(nowMs);
      const diff = diffDays(ds, today);
      if (diff > FORECAST_AHEAD_DAYS) return null;          // 예보 범위(오늘+15일) 밖 → 조용히 null
      if (diff < -365 * 80) return null; // 너무 먼 과거는 생략 (archive 는 1940~)
      const storage = ('storage' in o) ? o.storage : defaultStorage();
      const key = cacheKey(lat, lng, ds);
      const ttl = diff < 0 ? TTL_PAST_MS : TTL_FUTURE_MS;
      const cached = readCache(storage, key, nowMs);
      if (cached) return cached;
      if (inflight[key]) return await inflight[key];

      const p = (async () => {
        const primary = (diff < -ARCHIVE_AFTER_DAYS) ? 'archive' : 'forecast';
        const secondary = primary === 'archive' ? 'forecast' : 'archive';
        let data = await callApi(primary, lat, lng, ds, o);
        // 주 API 가 비면 날짜가 대체 조회 범위 안일 때만 한 번 더 시도한다
        if (!data) {
          const secondaryOk = secondary === 'forecast'
            ? (diff >= -FORECAST_PAST_LIMIT_DAYS)
            : (diff <= -1);
          if (secondaryOk) data = await callApi(secondary, lat, lng, ds, o);
        }
        if (data) writeCache(storage, key, data, ttl, nowMs);
        return data || null;
      })();
      inflight[key] = p;
      try { return await p; } finally { if (inflight[key] === p) delete inflight[key]; }
    } catch (e) {
      return null; // 절대 던지지 않는다
    }
  }

  function tempText(w) {
    if (!w) return '';
    const hasMin = w.tempMin !== null && w.tempMin !== undefined && isFinite(Number(w.tempMin));
    const hasMax = w.tempMax !== null && w.tempMax !== undefined && isFinite(Number(w.tempMax));
    if (hasMin && hasMax) return `${Math.round(Number(w.tempMin))}°~${Math.round(Number(w.tempMax))}°`;
    if (hasMax) return `${Math.round(Number(w.tempMax))}°`;
    if (hasMin) return `${Math.round(Number(w.tempMin))}°`;
    return '';
  }

  /** 🌤️ 날씨 배지 HTML — weatherObj 가 없으면 '' (조용히 숨김) */
  function badgeHTML(weatherObj, opts) {
    if (!weatherObj || !weatherObj.icon) return '';
    const o = opts || {};
    const label = String(weatherObj.label || '날씨');
    const tt = tempText(weatherObj);
    const cls = 'pa-wx-badge' + (weatherObj.kind ? ' is-' + String(weatherObj.kind).replace(/[^a-z]/gi, '') : '') + (o.cls ? ' ' + o.cls : '');
    const aria = `날씨: ${label}${tt ? ', ' + tt : ''}${weatherObj.date ? ' · ' + weatherObj.date : ''}`;
    const title = o.title || (weatherObj.date ? `${weatherObj.date} 날씨 · Open-Meteo` : 'Open-Meteo 날씨');
    return `<span class="${esc(cls)}" id="${esc(o.id || 'pa-wx-badge')}" data-wx-code="${esc(weatherObj.code)}" data-wx-kind="${esc(weatherObj.kind || '')}" data-wx-source="${esc(weatherObj.source || '')}"${weatherObj.date ? ` data-wx-date="${esc(weatherObj.date)}"` : ''} title="${esc(title)}" aria-label="${esc(aria)}"><span class="pa-wx-ico" aria-hidden="true">${esc(weatherObj.icon)}</span><span class="pa-wx-lbl">${esc(label)}</span>${tt ? `<b class="pa-wx-temp">${esc(tt)}</b>` : ''}</span>`;
  }

  /**
   * 컨테이너에 날씨 배지를 비동기로 채운다 — 데이터가 없으면 조용히 숨긴다(hidden).
   * @returns {Promise<object|null>}
   */
  async function fill(el, lat, lng, dateStr, opts) {
    if (!el) return null;
    try { el.hidden = true; el.innerHTML = ''; } catch (e) { }
    const w = await fetchWeather(lat, lng, dateStr, opts);
    try {
      if (el.isConnected === false) return w; // 그 사이 닫혔으면 DOM 을 건드리지 않는다
      if (!w) { el.hidden = true; el.innerHTML = ''; return null; }
      el.innerHTML = badgeHTML(w, opts);
      el.hidden = false;
      el.setAttribute('data-wx-state', 'ready');
    } catch (e) { }
    return w;
  }

  const api = {
    STORAGE_PREFIX, WMO_CODES, FORECAST_AHEAD_DAYS, ARCHIVE_AFTER_DAYS,
    codeInfo, validCoord, normalizeDate, kstToday, tempText,
    cacheKey, fetchWeather, badgeHTML, fill, clearMemoCache,
  };
  if (typeof window !== 'undefined') window.OurLogWeather = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
