/* 「우리, 기록」 — 팩 A 📍 "여기 근처에 갔던 곳!" 반경 500m 추억 찾기 모듈 (features/nearby.js)
 *  · 현재 위치(또는 지도·기록의 좌표) 반경 500m 안에 다녀온 기록·맛집·카페·여행 일정을 거리순으로 찾아
 *    상단 배너(bannerHTML) 또는 바텀시트 모달(renderModal / showModal)로 보여 준다.
 *  · Haversine 대권 거리(미터) · 좌표 없는 기록·(0,0) 좌표는 조용히 제외 · 반경 밖 제외 · 거리순 정렬.
 *  · 항목이 없으면 배너는 '', 모달은 "반경 500m 안에 아직 기록이 없어요" 안내.
 *  · 위치 값은 이 화면 안에서만 쓰고 localStorage·DB·외부 어디에도 저장하지 않는다.
 *  · DB 스키마·RPC 변경 0 · 쓰기 0 · XSS 방지 esc() 전부 적용 · 라이트/다크 대비 ≥4.5:1(pack-a.css).
 *  · 사용법:
 *      const res = await OurLogNearby.nearbyAtCurrentPosition(records);   // { ok, pos, items, radiusM, error }
 *      if (res.items.length) bannerSlot.innerHTML = OurLogNearby.bannerHTML(res.items);
 *      OurLogNearby.showModal(res.items, item => openRecord(item));        // body 에 바텀시트 · item.raw = 원래 레코드
 *    · 배너를 document 에 꽂아 두면 배너 탭 → (onClick 이 없으면) 마지막 openHandler 로 모달이 열린다.
 */
(function () {
  'use strict';

  const DEFAULT_RADIUS_M = 500;
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const round1 = n => Math.round(Number(n) * 10) / 10;

  const TYPE_META = {
    food: { label: '맛집', icon: '🍽️' },
    cafe: { label: '카페', icon: '☕' },
    trip: { label: '여행', icon: '🧳' },
    stay: { label: '숙소', icon: '🏨' },
    daily: { label: '일상', icon: '📸' },
    other: { label: '기록', icon: '📍' },
  };
  const TYPE_ALIAS = {
    '맛집': 'food', '카페': 'cafe', '여행': 'trip', '숙소': 'stay', '일상': 'daily', '기타': 'other',
    food: 'food', cafe: 'cafe', trip: 'trip', stay: 'stay', daily: 'daily', other: 'other',
    place: 'food', mem: 'daily', sub: 'trip',
  };

  function validCoord(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return false;
    const a = Number(lat), b = Number(lng);
    return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
  }
  /** Haversine 대권 거리(미터) */
  function distanceMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000, toRad = d => d * Math.PI / 180;
    const dLat = toRad(Number(lat2) - Number(lat1)), dLng = toRad(Number(lng2) - Number(lng1));
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  const haversine = distanceMeters;

  /** 120m · 450m · 1.2km */
  function fmtDist(m) {
    if (m === null || m === undefined || !isFinite(Number(m))) return '';
    const r = Math.round(Number(m));
    if (r < 1000) return Math.max(0, r) + 'm';
    const km = r / 1000;
    return (km >= 100 ? Math.round(km) : km.toFixed(1)) + 'km';
  }
  function fmtRadius(m) {
    const n = Number(m);
    if (!isFinite(n) || n <= 0) return fmtDist(DEFAULT_RADIUS_M);
    return fmtDist(n);
  }
  function normalizeDate(v) {
    const s = String(v == null ? '' : v).trim();
    const m = s.match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (!m) return '';
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  function fmtDotDate(ds) {
    const s = normalizeDate(ds);
    return s ? s.replace(/-/g, '.') : '';
  }
  function fmtRating(n) {
    const v = Number(n);
    if (!isFinite(v) || v <= 0) return '';
    return Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1);
  }
  function truncate(s, max) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    const n = max || 90;
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }
  function memoText(rec) {
    if (!rec) return '';
    if (rec.review != null && String(rec.review).trim()) return String(rec.review).trim();
    const raw = String(rec.memo == null ? '' : rec.memo).trim();
    if (raw.charAt(0) === '{') {
      try {
        const o = JSON.parse(raw);
        if (o && typeof o === 'object') {
          const a = (o.review != null && String(o.review).trim()) ? String(o.review) : String(o.memo || '');
          return a;
        }
      } catch (e) { }
    }
    return raw;
  }
  function typeOf(rec) {
    const t = String(rec.type || rec.cat || rec.kind || '').trim();
    if (t && TYPE_ALIAS[t]) return TYPE_ALIAS[t];
    if (t && TYPE_ALIAS[t.toLowerCase()]) return TYPE_ALIAS[t.toLowerCase()];
    const tag = String(rec.tag || '').trim();
    if (tag.indexOf('__place__') === 0) return rec.cat === '카페' ? 'cafe' : 'food';
    if (tag === '__sub__' || tag === '__trip__') return 'trip';
    return 'daily';
  }

  /**
   * 레코드 1개 정리 — 좌표가 없거나 (0,0) 이면 null.
   * 반환: { id, title, type, typeLabel, icon, date, rating, memo, author, lat, lng, kind, raw }
   */
  function normalizeRecord(rec) {
    if (!rec || typeof rec !== 'object') return null;
    const c = rec.coords && typeof rec.coords === 'object' ? rec.coords : null;
    const rawLat = rec.lat != null ? rec.lat : (rec.latitude != null ? rec.latitude : (c ? c.lat : null));
    const rawLng = rec.lng != null ? rec.lng : (rec.longitude != null ? rec.longitude : (c ? c.lng : null));
    if (!validCoord(rawLat, rawLng)) return null;
    const type = typeOf(rec);
    const meta = TYPE_META[type] || TYPE_META.other;
    let rating = Number(rec.rating);
    if (!isFinite(rating) || rating < 0 || rating > 5) rating = 0;
    const title = String(rec.title || rec.name || rec.place || '').trim().slice(0, 120) || (meta.label + ' 기록');
    return {
      id: String(rec.id != null ? rec.id : (rec.placeId != null ? rec.placeId : '')),
      title,
      type,
      typeLabel: meta.label,
      icon: meta.icon,
      date: normalizeDate(rec.date || rec.start_date || rec.created_at || ''),
      rating: round1(rating),
      memo: truncate(memoText(rec), 160),
      author: String(rec.author || rec.author_label || '').trim(),
      lat: Number(rawLat),
      lng: Number(rawLng),
      kind: String(rec.kind || ''),
      raw: rec,
    };
  }

  /**
   * 반경 내 기록 찾기 — 거리순 정렬(같은 거리면 최신 날짜·이름순).
   * @param {number} lat 기준 위도
   * @param {number} lng 기준 경도
   * @param {Array} records 기록 배열 (좌표 있는 것만 결과에 포함)
   * @param {number} [radiusM=500]
   * @param {{excludeId?:string, limit?:number}} [opts]
   * @returns {Array} items — normalizeRecord 필드 + { distM, distLabel, radiusM }
   */
  function findNearby(lat, lng, records, radiusM, opts) {
    if (!validCoord(lat, lng)) return [];
    const o = opts || {};
    let r = (radiusM === null || radiusM === undefined) ? DEFAULT_RADIUS_M : Number(radiusM);
    if (!isFinite(r) || r <= 0) r = DEFAULT_RADIUS_M;
    const excludeId = o.excludeId != null ? String(o.excludeId) : '';
    const out = [];
    (Array.isArray(records) ? records : []).forEach(rec => {
      const n = normalizeRecord(rec);
      if (!n) return;
      if (excludeId && n.id === excludeId) return;
      const d = distanceMeters(lat, lng, n.lat, n.lng);
      if (!(d <= r)) return;
      out.push(Object.assign({}, n, { distM: round1(d), distLabel: fmtDist(d), radiusM: r }));
    });
    out.sort((a, b) => (a.distM - b.distM) || String(b.date || '').localeCompare(String(a.date || '')) || String(a.title).localeCompare(String(b.title), 'ko') || String(a.id).localeCompare(String(b.id)));
    if (Number(o.limit) > 0) return out.slice(0, Number(o.limit));
    return out;
  }

  /* ═══════════ 렌더링 ═══════════ */
  let bannerHandler = null;     // bannerHTML(items, onClick) 로 넘긴 콜백
  let openHandler = null;       // renderModal(items, onOpen) · showModal(items, onOpen) 로 넘긴 콜백
  let lastBannerItems = [];
  let lastModalItems = [];
  let docBound = false;

  function itemView(it, i) {
    if (!it || typeof it !== 'object') {
      it = { id: '', title: '기록', type: 'other', typeLabel: TYPE_META.other.label, icon: TYPE_META.other.icon };
    }
    const tm = TYPE_META[it.type] || TYPE_META.other;
    const distLabel = it.distLabel || (it.distM != null && isFinite(Number(it.distM)) ? fmtDist(it.distM) : '');
    const metaBits = [
      it.typeLabel || tm.label,
      fmtDotDate(it.date || ''),
      Number(it.rating) > 0 ? '★' + fmtRating(it.rating) : '',
    ].filter(Boolean).join(' · ');
    return {
      id: String(it.id != null ? it.id : ''),
      title: String(it.title || it.name || '기록'),
      typeLabel: it.typeLabel || tm.label,
      icon: it.icon || tm.icon,
      date: it.date || '',
      rating: Number(it.rating) || 0,
      memo: memoText(it),
      distM: it.distM != null ? Number(it.distM) : null,
      distLabel,
      metaBits,
      raw: it.raw || it,
    };
  }

  /** 📍 근처 추억 배너 — 항목이 없으면 '' (조용히 숨김). onClick 을 주면 탭 때 그 콜백(없으면 마지막 openHandler) */
  function bannerHTML(items, onClick, opts) {
    const list = Array.isArray(items) ? items : [];
    if (typeof onClick === 'function') bannerHandler = onClick;
    lastBannerItems = list.slice();
    if (!list.length) return '';
    const o = opts || {};
    const first = itemView(list[0], 0);
    const countTxt = `이 근처에 갔던 곳 ${list.length}곳`;
    const subTxt = `가장 가까운 곳 ${first.title}${first.distLabel ? ' · ' + first.distLabel : ''}`;
    return `<button type="button" class="pa-nb-banner" id="${esc(o.id || 'pa-nb-banner')}" data-nb-open="1" data-nb-count="${list.length}" aria-label="${esc(countTxt + ', ' + subTxt + ' — 반경 안 추억 보기')}"><span class="pa-nb-banner-ico" aria-hidden="true">📍</span><span class="pa-nb-banner-txt"><b class="pa-nb-banner-title">${esc(countTxt)}</b><span class="pa-nb-banner-sub">${esc(subTxt)}</span></span><span class="pa-nb-banner-arr" aria-hidden="true">›</span></button>`;
  }

  /** 바텀시트 모달 HTML — items 가 비면 "반경 500m 안에 아직 기록이 없어요" 안내. onOpen(item, idx) */
  function renderModal(items, onOpen, opts) {
    const list = Array.isArray(items) ? items : [];
    if (typeof onOpen === 'function') openHandler = onOpen;
    lastModalItems = list.slice();
    const o = opts || {};
    let radiusM = (o.radiusM === null || o.radiusM === undefined) ? DEFAULT_RADIUS_M : Number(o.radiusM);
    if (!isFinite(radiusM) || radiusM <= 0) radiusM = DEFAULT_RADIUS_M;
    const radiusTxt = fmtRadius(radiusM);
    const title = o.title || '📍 여기 근처에 갔던 곳';
    const sub = list.length ? `반경 ${radiusTxt} 안에 ${list.length}곳` : `반경 ${radiusTxt} 안에 아직 기록이 없어요`;
    const rows = list.map((it, i) => {
      const v = itemView(it, i);
      const memo = v.memo ? `<span class="pa-nb-memo">${esc(truncate(v.memo, 90))}</span>` : '';
      const aria = `${v.title}${v.distLabel ? ' · ' + v.distLabel : ''}${v.metaBits ? ' · ' + v.metaBits : ''} — 상세 보기`;
      return `<li class="pa-nb-li"><button type="button" class="pa-nb-item" id="pa-nb-item-${i}" data-nb-id="${esc(v.id)}" data-nb-idx="${i}" data-nb-dist="${v.distM != null ? Math.round(v.distM) : ''}" aria-label="${esc(aria)}">
          <span class="pa-nb-ico" aria-hidden="true">${esc(v.icon)}</span>
          <span class="pa-nb-body">
            <span class="pa-nb-top"><b class="pa-nb-name">${esc(v.title)}</b>${v.distLabel ? `<span class="pa-nb-dist">${esc(v.distLabel)}</span>` : ''}</span>
            ${v.metaBits ? `<span class="pa-nb-meta">${esc(v.metaBits)}</span>` : ''}
            ${memo}
          </span>
          <span class="pa-nb-arr" aria-hidden="true">›</span>
        </button></li>`;
    }).join('');
    const empty = `<div class="pa-nb-empty" id="pa-nb-empty" role="status"><span class="pa-nb-empty-ico" aria-hidden="true">🧭</span><b class="pa-nb-empty-title">반경 ${esc(radiusTxt)} 안에 아직 기록이 없어요</b><span class="pa-nb-empty-sub">이 근처에 다녀온 곳이 생기면 다시 찾아보세요</span></div>`;
    return `<div class="pa-nb-ov" id="pa-nb-modal" role="dialog" aria-modal="true" aria-labelledby="pa-nb-title" data-nb-count="${list.length}">
      <div class="pa-nb-sheet" role="document">
        <div class="pa-nb-head">
          <div class="pa-nb-headtxt">
            <h3 class="pa-nb-title" id="pa-nb-title">${esc(title)}</h3>
            <p class="pa-nb-sub" id="pa-nb-sub">${esc(sub)}</p>
          </div>
          <button type="button" class="pa-nb-close" id="pa-nb-close" data-nb-close="1" aria-label="닫기">✕</button>
        </div>
        ${list.length ? `<ul class="pa-nb-list" id="pa-nb-list" role="list">${rows}</ul>` : empty}
      </div>
    </div>`;
  }

  /* ═══════════ DOM 동작(브라우저 전용 · Node 단위 테스트에서는 조용히 넘어감) ═══════════ */
  function closeModal() {
    if (typeof document === 'undefined') return;
    const m = document.getElementById('pa-nb-modal');
    if (m && m.parentNode) m.parentNode.removeChild(m);
    try { document.documentElement.classList.remove('pa-nb-open'); } catch (e) { }
  }
  function showModal(items, onOpen, opts) {
    if (typeof document === 'undefined') return null;
    const o = opts || {};
    const prev = document.getElementById('pa-nb-modal');
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
    // body 에 직접 붙인다 — date.js 의 renderModal() 이 #modal-root.innerHTML 을 비워도 사라지지 않게
    const root = o.container || document.body;
    if (!root) return null;
    const holder = document.createElement('div');
    holder.innerHTML = renderModal(items, onOpen, o);
    const ov = holder.firstElementChild;
    if (!ov) return null;
    root.appendChild(ov);
    try { document.documentElement.classList.add('pa-nb-open'); } catch (e) { }
    bindDocument();
    const closeBtn = ov.querySelector('.pa-nb-close');
    if (closeBtn && typeof closeBtn.focus === 'function') { try { closeBtn.focus({ preventScroll: true }); } catch (e) { } }
    return ov;
  }

  function onDocClick(ev) {
    const t = ev.target;
    if (!t || typeof t.closest !== 'function') return;
    const banner = t.closest('.pa-nb-banner');
    if (banner) {
      if (typeof bannerHandler === 'function') { try { bannerHandler(lastBannerItems.slice(), ev); } catch (e) { } return; }
      if (typeof openHandler === 'function') { showModal(lastBannerItems.slice(), openHandler); return; }
      return; // 콜백이 없으면 date.js 등의 자체 data-act 처리에 맡긴다
    }
    const item = t.closest('.pa-nb-item');
    if (item) {
      const ov = item.closest('#pa-nb-modal');
      if (!ov) return;
      const idx = Number(item.getAttribute('data-nb-idx')) || 0;
      const id = item.getAttribute('data-nb-id') || '';
      const list = lastModalItems || [];
      let picked = null;
      for (let i = 0; i < list.length; i++) { const v = itemView(list[i], i); if (id && v.id === id) { picked = list[i]; break; } }
      if (!picked && list[idx]) picked = list[idx];
      const fn = openHandler;
      closeModal();
      if (typeof fn === 'function' && picked) { try { fn(picked, idx); } catch (e) { } }
      return;
    }
    const close = t.closest('.pa-nb-close');
    if (close && close.closest('#pa-nb-modal')) { closeModal(); return; }
    const ov = t.closest('.pa-nb-ov');
    if (ov && t === ov) closeModal();
  }
  function onDocKey(ev) {
    if (ev && (ev.key === 'Escape' || ev.key === 'Esc')) {
      if (typeof document !== 'undefined' && document.getElementById('pa-nb-modal')) closeModal();
    }
  }
  function bindDocument() {
    if (typeof document === 'undefined' || docBound) return;
    docBound = true;
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKey);
  }
  if (typeof document !== 'undefined') bindDocument();

  /* ═══════════ 현재 위치 ═══════════ */
  /** v112 — 현재 위치 1회 조회(상세) — 성공 { ok:true, pos } / 실패 { ok:false, pos:null, error:'unsupported'|'denied'|'timeout'|'unavailable' }
   *  · 권한 거부·실패 이유를 호출한 쪽이 안내할 수 있게 코드로 돌려준다. 위치는 어디에도 저장하지 않는다. */
  function currentPositionDetail(opts) {
    const o = opts || {};
    const okPos = p => (p && validCoord(p.lat, p.lng) ? { lat: Number(p.lat), lng: Number(p.lng), accuracy: p.accuracy != null ? Number(p.accuracy) : null } : null);
    if (typeof o.positionFn === 'function') {
      try {
        return Promise.resolve(o.positionFn()).then(p => { const pos = okPos(p); return pos ? { ok: true, pos, error: '' } : { ok: false, pos: null, error: 'unavailable' }; }).catch(() => ({ ok: false, pos: null, error: 'unavailable' }));
      } catch (e) { return Promise.resolve({ ok: false, pos: null, error: 'unavailable' }); }
    }
    return new Promise(resolve => {
      const geo = (typeof navigator !== 'undefined' && navigator && navigator.geolocation) ? navigator.geolocation : null;
      if (!geo || typeof geo.getCurrentPosition !== 'function') { resolve({ ok: false, pos: null, error: 'unsupported' }); return; }
      try {
        geo.getCurrentPosition(
          pos => {
            const c = pos && pos.coords;
            if (c && validCoord(c.latitude, c.longitude)) resolve({ ok: true, pos: { lat: Number(c.latitude), lng: Number(c.longitude), accuracy: c.accuracy != null ? Number(c.accuracy) : null }, error: '' });
            else resolve({ ok: false, pos: null, error: 'unavailable' });
          },
          err => { const code = err && err.code; resolve({ ok: false, pos: null, error: code === 1 ? 'denied' : code === 3 ? 'timeout' : 'unavailable' }); },
          { enableHighAccuracy: true, timeout: (o.timeoutMs != null && Number(o.timeoutMs) > 0) ? Number(o.timeoutMs) : 12000, maximumAge: 60000 }
        );
      } catch (e) { resolve({ ok: false, pos: null, error: 'unsupported' }); }
    });
  }
  /** 현재 위치 1회 조회 — 권한 거부·실패·미지원이면 null (위치는 어디에도 저장하지 않는다) */
  function currentPosition(opts) {
    return currentPositionDetail(opts).then(r => (r && r.ok ? r.pos : null));
  }

  /** 현재 위치 → 반경 N m 추억 찾기 한 번에. { ok, pos, items, radiusM, error } */
  async function nearbyAtCurrentPosition(records, opts) {
    const o = opts || {};
    let radiusM = (o.radiusM === null || o.radiusM === undefined) ? DEFAULT_RADIUS_M : Number(o.radiusM);
    if (!isFinite(radiusM) || radiusM <= 0) radiusM = DEFAULT_RADIUS_M;
    let pos = o.pos && validCoord(o.pos.lat, o.pos.lng) ? { lat: Number(o.pos.lat), lng: Number(o.pos.lng) } : null;
    if (!pos) pos = await currentPosition(o);
    if (!pos) return { ok: false, pos: null, items: [], radiusM, error: '현재 위치를 확인할 수 없어요' };
    const items = findNearby(pos.lat, pos.lng, records, radiusM, o);
    return { ok: true, pos, items, radiusM, error: '' };
  }

  const api = {
    DEFAULT_RADIUS_M, TYPE_META,
    validCoord, distanceMeters, haversine, fmtDist, normalizeRecord, findNearby,
    bannerHTML, renderModal, showModal, closeModal, bindDocument,
    currentPosition, currentPositionDetail, nearbyAtCurrentPosition,
    lastItems: () => ({ banner: lastBannerItems.slice(), modal: lastModalItems.slice() }),
  };
  if (typeof window !== 'undefined') window.OurLogNearby = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
