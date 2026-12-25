/* 우리, 기록 — 팩 C ⑦ 지도 위 사진 마커 · 포토맵 (features/photomap.js)
 *  · 기록 사진을 카카오맵 CustomOverlay 라운드 썸네일 마커로 지도 위에 찍는다.
 *      - 사진 0장 → 유형 색 점(기본점, 아이콘)
 *      - 사진 1장 → 라운드 사진 썸네일 마커
 *      - 사진 2장+ → 라운드 사진 썸네일 + 우상단 숫자 배지(사진 장수)
 *      - 여러 곳이 가까워 겹치면 격자(grid) 묶기: 한 마커로 합치고 배지에 사진 수(없으면 곳 수)를 적는다.
 *  · mount(el, points, opts) / clear() · 겹침 완화는 지도 확대 단계(level)별 격자 크기(cellMetersForZoom)로 다시 묶는다.
 *  · DB 쓰기 0 · 외부 요청 0: 사진 URL 은 host 가 넘긴 photoUrl(id, true) (date.js photoUrl RPC Blob URL) 만 쓴다.
 *  · 모든 사용자 문자열은 esc() 로 이스케이프하고, 마커 색(--pm-c)도 흰 글자 대비 ≥4.5 인 색만 허용한다.
 *  · date.js 와는 mount/clear/opts 콜백으로만 연결한다(기존 파일 수정 없이 통합 가능).
 */
(function () {
  'use strict';

  const VERSION = 'packC-1';

  /* 유형별 기본 색 — 라이트 테마는 흰 글자 대비 ≥4.5, 다크 테마는 어두운 글자(#1a1016) 대비 ≥4.5 */
  const TYPE_COLORS = {
    light: { trip: '#6d28d9', food: '#be123c', cafe: '#b45309', daily: '#1d4ed8', all: '#334155' },
    dark: { trip: '#c4b5fd', food: '#ff8fa3', cafe: '#fcd34d', daily: '#93c5fd', all: '#cbd5e1' }
  };
  const TYPE_ICONS = { trip: '🧳', food: '🍽️', cafe: '☕', daily: '📸', all: '📍' };
  const DEFAULT_KIND = 'all';
  const BADGE = { light: { bg: '#a82244', fg: '#ffffff' }, dark: { bg: '#ff9aae', fg: '#1a1016' } };

  /* 확대 단계(kakao level 1=가까움 … 14=넓음)별 격자 크기(미터) — 넓게 볼수록 크게 묶는다 */
  const ZOOM_CELL_M = [15, 25, 45, 80, 140, 240, 400, 650, 1000, 1600, 2600, 4200, 6800, 11000, 18000];

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ── 색 검증: hex 만 허용 + 글자 대비 ≥4.5 만 통과 (style 속성 주입 차단) ── */
  function hexLum(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return NaN;
    const n = parseInt(m[1], 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrast(a, b) {
    const la = hexLum(a), lb = hexLum(b);
    if (!isFinite(la) || !isFinite(lb)) return 0;
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function normHex(c) {
    const s = String(c == null ? '' : c).trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    return '';
  }
  function safeColor(color, dark, kind) {
    const k = TYPE_ICONS[kind] ? kind : DEFAULT_KIND;
    const fg = dark ? '#1a1016' : '#ffffff';
    const h = normHex(color);
    if (h && contrast(h, fg) >= 4.5) return h;
    return (dark ? TYPE_COLORS.dark : TYPE_COLORS.light)[k];
  }

  function validCoord(lat, lng) {
    if (lat == null || lng == null || lat === '' || lng === '') return false;
    const a = Number(lat), b = Number(lng);
    return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
  }
  function photoIdOf(ph) { return ph ? String(typeof ph === 'string' ? ph : (ph.id || '')) : ''; }

  /* ── 입력 정리: { id, lat, lng, photos|photoId, title, date, kind, icon, color } ── */
  function normalizePoints(raw) {
    const out = [];
    (raw || []).forEach((p, i) => {
      if (!p || !validCoord(p.lat, p.lng)) return;
      const photos = [];
      const add = v => { const s = photoIdOf(v); if (s && photos.indexOf(s) < 0) photos.push(s); };
      if (Array.isArray(p.photos)) p.photos.forEach(add);
      add(p.photoId);
      const kind = TYPE_ICONS[p.kind] ? p.kind : DEFAULT_KIND;
      out.push({
        id: String(p.id != null && p.id !== '' ? p.id : ('pm-' + i)),
        lat: Number(p.lat), lng: Number(p.lng),
        photos,
        photoId: photos[0] || '',
        photoCount: photos.length,
        title: String(p.title == null ? '기록' : p.title),
        date: String(p.date || ''),
        kind,
        icon: p.icon ? String(p.icon) : '',
        color: p.color ? String(p.color) : ''
      });
    });
    return out;
  }

  function cellMetersForZoom(level) {
    const n = Number(level);
    const z = Math.max(1, Math.min(14, Math.round(isFinite(n) ? n : 8)));
    return ZOOM_CELL_M[z];
  }

  function makeCluster(items, idx, key) {
    const photos = [];
    items.forEach(p => (p.photos && p.photos.length ? p.photos : (p.photoId ? [p.photoId] : [])).forEach(id => { if (id && photos.indexOf(id) < 0) photos.push(id); }));
    let lat = 0, lng = 0;
    items.forEach(p => { lat += p.lat; lng += p.lng; });
    lat /= items.length; lng /= items.length;
    const first = items[0];
    const lead = items.find(p => p.photoId || (p.photos && p.photos.length)) || first;
    const latest = items.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0] || first;
    const places = items.length, photoCount = photos.length;
    const badgeType = photoCount >= 2 ? 'photos' : (places >= 2 ? 'places' : '');
    const badge = badgeType === 'photos' ? photoCount : (badgeType === 'places' ? places : 0);
    const kind = places > 1 ? 'cluster' : (TYPE_ICONS[lead.kind] ? lead.kind : DEFAULT_KIND);
    return {
      key: key || ('p' + idx),
      idx, lat, lng,
      points: items,
      ids: items.map(p => p.id),
      id: items.length === 1 ? first.id : ('cluster:' + items.map(p => p.id).join('|')),
      places, photoCount, photos,
      photoId: photos[0] || '',
      leadKind: TYPE_ICONS[lead.kind] ? lead.kind : DEFAULT_KIND,
      title: latest.title || first.title || '기록',
      date: latest.date || '',
      kind,
      icon: first.icon || TYPE_ICONS[lead.kind] || '📍',
      color: first.color || '',
      badge, badgeType,
      hasThumb: !!photos[0]
    };
  }

  /* ── 겹침 완화 격자 묶기 ──
     cellMeters <= 0 이면 묶지 않고 그대로. 좌표를 등장위도 기준 미터 평면으로 펴서 cell 크기 칸으로 나눈다. */
  function clusterPoints(points, cellMeters) {
    const pts = points || [];
    if (!pts.length) return [];
    const cell = Number(cellMeters) || 0;
    if (cell <= 0 || pts.length === 1) return pts.map((p, i) => makeCluster([p], i));
    let latSum = 0; pts.forEach(p => { latSum += p.lat; });
    const lat0 = latSum / pts.length;
    const mx = 111320 * Math.max(0.2, Math.cos(lat0 * Math.PI / 180));
    const my = 110540;
    const buckets = new Map(), order = [];
    pts.forEach((p, i) => {
      const key = Math.floor((p.lng * mx) / cell) + '|' + Math.floor((p.lat * my) / cell);
      let b = buckets.get(key);
      if (!b) { b = { key, items: [], first: i }; buckets.set(key, b); order.push(b); }
      b.items.push(p);
    });
    order.sort((a, b) => a.first - b.first);
    return order.map((b, i) => makeCluster(b.items, i, b.key));
  }

  /* ── 마커 HTML: 라운드 사진 썸네일(없으면 점) + 숫자 배지(사진 2장+ 또는 묶인 곳 2곳+) ── */
  function badgeOf(c) { return c && c.badge ? String(c.badge) : ''; }
  function markerHTML(c, idx, opts) {
    const dark = !!(opts && opts.dark);
    const kind = TYPE_ICONS[c.leadKind] ? c.leadKind : DEFAULT_KIND;
    const cLight = safeColor(c.color, false, kind);
    const cDark = safeColor(c.color, true, kind);
    const icon = String(c.icon || TYPE_ICONS[kind] || '📍');
    const mode = c.hasThumb ? 'photo' : 'dot';
    const title = String(c.title || '기록');
    const more = c.places > 1 ? ` 외 ${c.places - 1}곳` : '';
    const aria = `${title}${more}${c.photoCount ? ` · 사진 ${c.photoCount}장` : ''}`;
    const thumb = mode === 'photo'
      ? `<img class="d-pm-thumb" data-pm-photo="${esc(c.photoId)}" alt="" decoding="async" loading="lazy" draggable="false">`
      : `<span class="d-pm-dot" aria-hidden="true">${esc(icon)}</span>`;
    const badge = c.badge
      ? `<span class="d-pm-badge d-pm-badge-${esc(c.badgeType)}" id="photomap-badge-${idx}" aria-hidden="true">${esc(String(c.badge))}</span>`
      : '';
    return `<button type="button" class="d-pm-marker d-pm-${mode}${c.badge ? ' has-badge' : ''}${c.places > 1 ? ' is-cluster' : ''}" data-pm-idx="${idx}" data-pm-id="${esc(c.id)}" data-pm-places="${c.places}" data-pm-photos="${c.photoCount}" style="--pm-c:${cLight};--pm-cd:${cDark}" id="photomap-pin-${idx}" aria-label="${esc(aria)}" title="${esc(aria)}"><span class="d-pm-ring" aria-hidden="true">${thumb}</span>${badge}</button>`;
  }

  /* ── 썸네일 채우기: img[data-pm-photo] → host.photoUrl(id, true) (Blob URL) ── */
  function hydrateThumbs(root, photoUrl, opts) {
    const out = { requested: 0, loaded: 0, failed: 0 };
    if (!root || typeof root.querySelectorAll !== 'function' || typeof photoUrl !== 'function') return Promise.resolve(out);
    const imgs = Array.prototype.slice.call(root.querySelectorAll('img[data-pm-photo]'));
    const jobs = [];
    imgs.forEach(img => {
      const id = typeof img.getAttribute === 'function' ? img.getAttribute('data-pm-photo') : '';
      if (!id) return;
      const ds = img.dataset || (img.dataset = {});
      if (ds.pmLoaded === '1' || ds.pmLoading === '1') return;
      ds.pmLoading = '1'; out.requested++;
      jobs.push(Promise.resolve().then(() => photoUrl(id, true)).then(url => {
        if (!url) throw new Error('no-url');
        img.src = url; ds.pmLoaded = '1'; delete ds.pmLoading; delete ds.pmFailed;
        if (img.classList && typeof img.classList.add === 'function') img.classList.add('loaded');
        out.loaded++;
      }).catch(() => {
        delete ds.pmLoading; ds.pmFailed = '1';
        if (img.classList && typeof img.classList.add === 'function') img.classList.add('failed');
        out.failed++;
      }));
    });
    return Promise.all(jobs).then(() => out);
  }

  /* ═══════════ mount / clear (카카오맵 CustomOverlay) ═══════════ */
  let state = null;
  let seq = 0;

  function clear() {
    seq++;
    if (!state) return;
    const st = state;
    state = null;
    if (st.timer) { try { clearTimeout(st.timer); } catch (e) { } }
    for (const o of st.overlays) { try { o.setMap(null); } catch (e) { } }
    if (st.el && st.clickHandler && typeof st.el.removeEventListener === 'function') { try { st.el.removeEventListener('click', st.clickHandler); } catch (e) { } }
    if (st.km && st.km.event && typeof st.km.event.removeListener === 'function' && st.zoomHandler) { try { st.km.event.removeListener(st.map, 'zoom_changed', st.zoomHandler); } catch (e) { } }
    if (st.el && st.el.dataset) st.el.dataset.mode = st.el.dataset.mode === 'kakao' ? 'cleared' : st.el.dataset.mode;
  }

  function paint(st) {
    const km = st.km, doc = st.doc, el = st.el;
    for (const o of st.overlays) { try { o.setMap(null); } catch (e) { } }
    st.overlays = []; st.nodes = [];
    const cell = st.opts.cellMeters != null ? Number(st.opts.cellMeters) : cellMetersForZoom(st.level);
    const clusters = clusterPoints(st.pts, cell);
    st.clusters = clusters;
    clusters.forEach((c, i) => {
      const pos = new km.LatLng(c.lat, c.lng);
      const html = markerHTML(c, i, { dark: st.dark });
      let content = html;
      if (doc && typeof doc.createElement === 'function') {
        const wrap = doc.createElement('div');
        wrap.className = 'd-pm-ov';
        wrap.innerHTML = html;
        content = wrap;
        st.nodes.push(wrap);
      }
      const ov = new km.CustomOverlay({ position: pos, content, xAnchor: 0.5, yAnchor: 0.5, zIndex: c.places > 1 ? 5 : 4, clickable: true });
      ov.setMap(st.map); st.overlays.push(ov);
    });
    if (el.dataset) { el.dataset.clusters = String(clusters.length); el.dataset.points = String(st.pts.length); el.dataset.mode = 'kakao'; el.dataset.badges = String(clusters.filter(c => c.badge).length); }
    /* 보이는 마커가 모두 들어오게 맞춘다 */
    try {
      if (st.opts.fit !== false && typeof km.LatLngBounds === 'function' && typeof st.map.setBounds === 'function') {
        const bounds = new km.LatLngBounds();
        clusters.forEach(c => bounds.extend(new km.LatLng(c.lat, c.lng)));
        if (clusters.length >= 2) st.map.setBounds(bounds, 40, 40, 40, 40);
        else if (clusters.length === 1) { st.map.setCenter(new km.LatLng(clusters[0].lat, clusters[0].lng)); if (typeof st.map.setLevel === 'function') st.map.setLevel(st.opts.singleLevel || 5); }
      }
    } catch (e) { }
    if (typeof st.opts.photoUrl === 'function') {
      st.nodes.forEach(n => { hydrateThumbs(n, st.opts.photoUrl, st.opts).catch(() => { }); });
    }
  }

  /* mount(el, points, opts) → { ok, count, clusters } | { ok:false, reason }
     opts: { kakao?, map?, level?, cellMeters?, dark?, photoUrl(id, thumb)?, onTap(cluster, idx)?, fit?, doc? } */
  function mount(el, rawPoints, opts) {
    opts = opts || {};
    clear();
    const mySeq = ++seq;
    if (!el) return { ok: false, reason: 'no-el' };
    if (el.dataset == null) el.dataset = {};
    const km = opts.kakao || (typeof window !== 'undefined' && window.kakao && window.kakao.maps) || null;
    const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
    const pts = normalizePoints(rawPoints);
    const dark = opts.dark != null ? !!opts.dark : isDarkNow();
    const st = { el, km, doc, opts, pts, dark, seq: mySeq, clusters: [], overlays: [], nodes: [], map: null, level: Number(opts.level) || 8, timer: null, clickHandler: null, zoomHandler: null };
    state = st;

    if (!km || typeof km.Map !== 'function' || typeof km.LatLng !== 'function' || typeof km.CustomOverlay !== 'function') {
      el.dataset.mode = 'fallback'; el.dataset.points = String(pts.length); el.dataset.clusters = '0';
      el.innerHTML = `<div class="d-pm-fallback" id="photomap-fallback">🗺️ 지도를 불러오지 못했어요 · 사진 마커 ${pts.length}곳은 목록으로 확인할 수 있어요</div>` +
        (pts.length ? `<div class="d-pm-fallback-list" id="photomap-fallback-list">${pts.map(p => `<span class="d-pm-fallback-item">${esc(p.title)}${p.photos.length ? ` · 사진 ${p.photos.length}장` : ''}</span>`).join('')}</div>` : '');
      return { ok: false, reason: 'no-sdk', count: pts.length };
    }
    if (!pts.length) {
      el.dataset.mode = 'empty'; el.dataset.points = '0'; el.dataset.clusters = '0';
      el.innerHTML = `<div class="d-pm-empty" id="photomap-empty">아직 지도에 올릴 사진이 없어요 · 기록에 사진을 더하면 여기에 사진 마커로 찍혀요</div>`;
      return { ok: false, reason: 'empty', count: 0 };
    }
    try {
      let map = opts.map || null;
      if (!map) {
        const firstC = clusterPoints(pts, 0)[0];
        map = new km.Map(el, { center: new km.LatLng(firstC.lat, firstC.lng), level: st.level, draggable: true, scrollwheel: false, disableDoubleClickZoom: true, keyboardShortcuts: false });
      } else if (typeof map.getLevel === 'function') {
        const lv = Number(map.getLevel()); if (isFinite(lv) && lv > 0) st.level = lv;
      }
      st.map = map;
      paint(st);
      if (typeof el.addEventListener === 'function') {
        st.clickHandler = function (ev) {
          const t = ev && ev.target;
          const btn = t && typeof t.closest === 'function' ? t.closest('[data-pm-idx]') : null;
          if (!btn) return;
          const i = Number(typeof btn.getAttribute === 'function' ? btn.getAttribute('data-pm-idx') : NaN);
          const c = state === st && st.clusters ? st.clusters[i] : null;
          if (c && typeof opts.onTap === 'function') { try { opts.onTap(c, i); } catch (e) { } }
        };
        el.addEventListener('click', st.clickHandler);
      }
      if (km.event && typeof km.event.addListener === 'function' && typeof map.getLevel === 'function') {
        st.zoomHandler = function () {
          if (state !== st) return;
          if (st.timer) clearTimeout(st.timer);
          st.timer = setTimeout(function () {
            st.timer = null;
            if (state !== st) return;
            let lv = st.level; try { lv = Number(map.getLevel()); } catch (e) { }
            if (!isFinite(lv) || lv === st.level) return;
            st.level = lv;
            try { paint(st); } catch (e) { }
          }, 140);
        };
        km.event.addListener(map, 'zoom_changed', st.zoomHandler);
      }
      return { ok: true, count: pts.length, clusters: st.clusters.length, badges: st.clusters.filter(c => c.badge).length };
    } catch (e) {
      el.dataset.mode = 'fallback';
      el.innerHTML = `<div class="d-pm-fallback" id="photomap-fallback">지도를 그리지 못했어요 · 잠시 뒤 다시 열어 주세요</div>`;
      return { ok: false, reason: 'error', error: String(e && e.message || e) };
    }
  }

  function isDarkNow() {
    try { return typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-theme') === 'dark'; } catch (e) { return false; }
  }
  function getState() {
    if (!state) return { mounted: false, mode: 'idle', points: 0, clusters: 0, overlays: 0 };
    return {
      mounted: true,
      mode: state.el && state.el.dataset ? String(state.el.dataset.mode || '') : '',
      points: state.pts.length, clusters: state.clusters.length, overlays: state.overlays.length,
      badges: state.clusters.filter(c => c.badge).length, level: state.level
    };
  }

  window.OurLogPhotoMap = {
    VERSION, TYPE_COLORS, TYPE_ICONS, BADGE, ZOOM_CELL_M,
    esc, contrast, hexLum, safeColor, validCoord, normalizePoints,
    cellMetersForZoom, clusterPoints, markerHTML, badgeOf, hydrateThumbs,
    mount, clear, getState
  };
})();
