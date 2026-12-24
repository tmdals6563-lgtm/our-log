/* 우리, 기록 — v70 🗺️ '📍 다녀온 핀' 모듈 (pins.js)
 *  · date.js 에서 분리한 신규 v70 모듈 — 지도 탭의 「📍 다녀온 핀」 목록(집계)·마크업·카카오 지도 마운트를 담당한다.
 *  · 지금까지 다녀온 기록·맛집·카페·여행 일정·숙소 중 좌표가 있는 곳을 실제 카카오맵 위에 유형별 색 핀으로 모은다.
 *  · 좌표가 없는 곳(예: 금문도)은 date.js 가 넘겨 준 dayMapResolveCoord(주소 지오코딩 → 카카오 장소 id → 키워드)와
 *    our_log_daymap_geo_v1 캐시를 그대로 재사용한다. 좌표 캐시는 localStorage 에만 저장 · DB 쓰기 0 · RPC 호출 0.
 *  · date.js 와의 연결은 init(host) 한 곳으로만 한다(데이터·헬퍼·상태 접근은 모두 host 콜백).
 */
(function () {
  'use strict';

  let HOST = null;
  function init(host) { HOST = host; }

  const PIN_TYPES = [
    { v: 'all', label: '전체', icon: '📍', color: '#475467' },
    { v: 'trip', label: '여행', icon: '🧳', color: '#6d28d9' },
    { v: 'food', label: '맛집', icon: '🍽️', color: '#c2334f' },
    { v: 'cafe', label: '카페', icon: '☕', color: '#b45309' },
    { v: 'daily', label: '일상', icon: '📸', color: '#2563eb' },
  ];
  function typeInfo(v) { return PIN_TYPES.find(t => t.v === v) || PIN_TYPES[0]; }
  function filterOf(v) { return PIN_TYPES.some(t => t.v === v) ? v : 'all'; }
  function validCoord(lat, lng) {
    if (lat == null || lng == null || lat === '' || lng === '') return false;
    const a = Number(lat), b = Number(lng);
    return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
  }
  function photoIdOf(ph) { if (!ph) return ''; return String(typeof ph === 'string' ? ph : (ph.id || '')); }
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function entriesAll() {
    const data = HOST.getData() || {};
    const h = HOST.helpers;
    const out = [];
    /* 🍽️ 맛집·카페 (__place__) */
    (data.places || []).forEach(m => {
      const p = h.placeParse(m);
      const type = p.cat === '카페' ? 'cafe' : 'food';
      const rs = h.placeRateSummary(m.id);
      const rating = (rs && rs.count) ? rs.avg : (Number(p.rating) || 0);
      const c = validCoord(m.lat, m.lng) ? { lat: Number(m.lat), lng: Number(m.lng) } : null;
      const region = [m.sido, m.sigungu].filter(Boolean).join(' ');
      const addr = String(p.address || '').trim();
      const pid = h.placeKakaoIdOfUrl(p.url);
      const title = String(m.title || '맛집');
      const geo = c ? null : { key: 'place:' + m.id, addr, pid, kwQueries: [title + (region ? ' ' + region : ''), title, addr].filter((q, i, a) => q && a.indexOf(q) === i) };
      out.push({ id: m.id, kind: 'place', type, title, date: m.start_date || (m.created_at ? h.dateKey(m.created_at) : ''), rating, icon: h.placeCatIcon(p.cat), region, addr, photoId: photoIdOf((m.photos || [])[0]), coords: c, geo });
    });
    /* 🧩 여행 일정·숙소 (__sub__ · 가볼 후보 제외) */
    (data.subs || []).forEach(m => {
      const s = h.subParse(m);
      if (!s || h.isCandSub(s)) return;
      const sc = h.subCoords(s, m);
      const cc = validCoord(sc && sc.lat, sc && sc.lng) ? { lat: Number(sc.lat), lng: Number(sc.lng) } : null;
      const title = String(s.title || s.place || (h.isStaySub(s) ? '숙소' : '일정'));
      const place = String(s.place || '').trim();
      const region = [s.sido, s.sigungu].filter(Boolean).join(' ');
      const geo = cc ? null : { key: 'sub:' + m.id, addr: place || s.addr || '', pid: '', kwQueries: [place, title, [title, place].filter(Boolean).join(' '), place + (region ? ' ' + region : '')].filter((q, i, a) => q && a.indexOf(q) === i) };
      out.push({ id: m.id, kind: 'sub', parentId: s.parentId || '', type: 'trip', title, date: s.date || '', rating: 0, icon: h.subKindIcon2(s), region: region || place, addr: place, photoId: photoIdOf((m.photos || [])[0]), coords: cc, geo });
    });
    /* 📝 일반 기록 — 여행 기록은 🧳 여행 · 유형이 맛집/카페면 해당 유형 · 나머지는 📸 일상 */
    (data.memories || []).forEach(m => {
      const rt = h.recordTypeOf(m);
      const type = rt === '여행' ? 'trip' : rt === '맛집' ? 'food' : rt === '카페' ? 'cafe' : 'daily';
      const c = validCoord(m.lat, m.lng) ? { lat: Number(m.lat), lng: Number(m.lng) } : null;
      const loc = String(m.location || '').trim();
      const addr = /^(plc:|dday:|chk:)/i.test(loc) ? '' : loc;
      const region = [m.sido, m.sigungu].filter(Boolean).join(' ');
      const title = String(m.title || '기록');
      const ex = h.memExtra(m);
      const geo = c ? null : { key: 'mem:' + m.id, addr, pid: '', kwQueries: [title, loc, region ? title + ' ' + region : ''].filter((q, i, a) => q && a.indexOf(q) === i) };
      out.push({ id: m.id, kind: 'mem', type, title, date: h.memoryDate(m) || '', rating: Number(ex.rating) || 0, icon: type === 'food' ? '🍽️' : type === 'cafe' ? '☕' : type === 'trip' ? '🧳' : '📸', region: region || addr, addr, photoId: photoIdOf((m.photos || [])[0]), coords: c, geo });
    });
    /* 🧳 여행 레코드에 좌표가 저장돼 있으면 여행 핀으로 추가(대개는 세부 일정·숙소 핀이 여행을 대표) */
    (data.trips || []).forEach(m => {
      if (!validCoord(m.lat, m.lng)) return;
      const t = h.tripParse(m);
      out.push({ id: m.id, kind: 'trip', type: 'trip', title: String(m.title || '여행'), date: t.start || '', rating: 0, icon: '🧳', region: t.region || '', addr: '', photoId: photoIdOf((m.photos || [])[0]), coords: { lat: Number(m.lat), lng: Number(m.lng) }, geo: null });
    });
    out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.title).localeCompare(String(b.title), 'ko') || String(a.id).localeCompare(String(b.id)));
    return out;
  }
  function counts(all) {
    const c = { all: (all || []).length, trip: 0, food: 0, cafe: 0, daily: 0 };
    (all || []).forEach(e => { if (c[e.type] != null) c[e.type]++; });
    return c;
  }
  function mapModeTabsHTML(mode) {
    const m = mode === 'pins' ? 'pins' : 'color';
    return `<div class="d-mapmode d-viewtoggle" id="map-mode-tabs" role="group" aria-label="지도 보기 전환">
        <button type="button" class="${m === 'color' ? 'on' : ''}" data-act="map-mode" data-val="color" id="map-mode-color" aria-pressed="${m === 'color'}">🎨 색칠 지도</button>
        <button type="button" class="${m === 'pins' ? 'on' : ''}" data-act="map-mode" data-val="pins" id="map-mode-pins" aria-pressed="${m === 'pins'}">📍 다녀온 핀</button>
      </div>`;
  }
  function hintHTML() { return `<div class="d-pins-hint" id="pins-hint">지도 위 핀을 누르면 장소를 확인할 수 있어요</div>`; }
  function miniCardHTML(e) {
    const h = HOST.helpers;
    const t = typeInfo(e.type);
    const today = HOST.today();
    const ds = e.date ? (e.date.slice(0, 4) === today.slice(0, 4) ? h.shortDate(e.date) : h.fullDateLabel(e.date)) : '';
    const ratingTxt = e.rating > 0 ? `<span class="d-pins-mini-stars" id="pins-mini-rating">${h.starsText(e.rating)} <b>${Number(e.rating).toFixed(1)}</b></span>` : '';
    const thumb = e.photoId
      ? `<img data-photo="${esc(e.photoId)}" data-thumb="1" loading="lazy" decoding="async" alt="${esc(e.title)} 사진">`
      : `<span class="ph" aria-hidden="true">${esc(t.icon)}</span>`;
    return `<button type="button" class="d-pins-mini" data-act="pins-open" data-kind="${esc(e.kind)}" data-id="${esc(e.id)}" data-parent-id="${esc(e.parentId || '')}" id="pins-mini-card" data-pin-id="${esc(e.id)}" aria-label="${esc(e.title)} 상세 보기">
        <span class="d-pins-mini-thumb">${thumb}</span>
        <span class="d-pins-mini-body">
          <span class="d-pins-mini-top"><span class="d-pins-mini-type" style="--pin-c:${t.color}">${esc(t.icon)} ${esc(t.label)}</span>${ratingTxt}</span>
          <b class="d-pins-mini-title" id="pins-mini-title">${esc(e.title)}</b>
          <span class="d-pins-mini-sub" id="pins-mini-sub">${esc([ds, e.region].filter(Boolean).join(' · ') || '날짜·지역 정보 없음')}</span>
        </span>
        <span class="d-pins-mini-arr" aria-hidden="true">›</span>
      </button>`;
  }
  function viewHTML() {
    const all = entriesAll();
    const cnt = counts(all);
    const cur = filterOf(HOST.getFilter());
    const chips = PIN_TYPES.map(t => {
      const on = cur === t.v;
      return `<button type="button" class="chip d-pins-chip${on ? ' on' : ''}" data-act="pins-filter" data-val="${t.v}" id="pins-chip-${t.v}" aria-pressed="${on}">${t.icon} ${esc(t.label)} <b class="d-pins-chipn">${cnt[t.v] || 0}</b></button>`;
    }).join('');
    return `<section class="d-pinsview" id="d-pinsview" data-filter="${esc(cur)}">
        <div class="d-pins-head">
          <h3 class="d-pins-title" id="pins-title">📍 다녀온 장소 핀</h3>
          <span class="d-pins-cnt" id="pins-map-cnt">${cnt[cur] || 0}곳</span>
        </div>
        <div class="d-pins-chips" id="pins-filter-chips" role="group" aria-label="핀 유형 필터">${chips}</div>
        <div class="d-pins-mapwrap">
          <div class="d-pins-canvas loading" id="pins-map-canvas" role="application" aria-label="다녀온 장소 핀 지도"><div class="d-pins-loading" id="pins-loading"><span aria-hidden="true">🗺️</span> 지도를 불러오는 중…</div></div>
        </div>
        <div class="d-pins-mini-wrap" id="pins-mini-wrap">${hintHTML()}</div>
        <div class="d-pins-miss" id="pins-miss" hidden></div>
      </section>`;
  }

  let pinsSeq = 0, pinsMapInst = null, pinsOverlays = [], pinsState = { entries: [], positions: {} };
  function clear() {
    pinsSeq++;
    for (const o of pinsOverlays) { try { o.setMap(null); } catch (e) { } }
    pinsOverlays = []; pinsMapInst = null; pinsState.positions = {};
  }
  function select(id, pan) {
    const e = (pinsState.entries || []).find(x => x.id === id);
    if (!e) return;
    HOST.setSelected(id);
    document.querySelectorAll('#pins-map-canvas .d-pins-pin').forEach(b => {
      const on = b.dataset.pinId === id;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const wrap = document.getElementById('pins-mini-wrap');
    if (wrap) { wrap.innerHTML = miniCardHTML(e); HOST.hydratePhotos(wrap); }
    if (pan !== false && pinsMapInst && pinsState.positions && pinsState.positions[id]) { try { pinsMapInst.panTo(pinsState.positions[id]); } catch (err) { } }
  }
  function mount() {
    const el = document.getElementById('pins-map-canvas');
    if (!el) { clear(); return; }
    clear();
    const seq = pinsSeq;
    const alive = () => seq === pinsSeq && document.body.contains(el) && HOST.isMapActive() && HOST.getMapMode() === 'pins';
    const cur = filterOf(HOST.getFilter());
    const list = entriesAll().filter(e => cur === 'all' || e.type === cur);
    pinsState.entries = list;
    const cntEl = document.getElementById('pins-map-cnt');
    const missEl = document.getElementById('pins-miss');
    const noSdk = resolved => {
      const pts = resolved.filter(e => e.coords);
      el.classList.remove('loading'); el.classList.add('fallback', 'empty');
      el.dataset.mode = 'empty'; el.dataset.pins = String(pts.length);
      el.innerHTML = `<div class="d-pins-empty" id="pins-empty">지도를 불러오지 못했어요${pts.length ? ` · 핀 ${pts.length}곳은 아래에 이름으로 표시돼요` : ''}${pts.length ? `<span class="d-pins-empty-list" id="pins-empty-list">${pts.map(e => `<button type="button" class="d-pins-mini d-pins-mini-plain" data-act="pins-open" data-kind="${esc(e.kind)}" data-id="${esc(e.id)}" data-parent-id="${esc(e.parentId || '')}">${esc(typeInfo(e.type).icon)} ${esc(e.title)}</button>`).join('')}</span>` : ''}</div>`;
    };
    const paint = resolved => {
      if (!alive()) return;
      const pts = resolved.filter(e => e.coords);
      const missed = resolved.filter(e => !e.coords);
      pinsState.entries = resolved;
      if (cntEl) cntEl.textContent = `${pts.length}곳${missed.length ? ` · 위치 못 찾음 ${missed.length}곳` : ''}`;
      if (missEl) { if (missed.length) { missEl.hidden = false; missEl.textContent = `위치를 찾지 못한 곳: ${missed.map(e => e.title).join(', ')}`; } else { missEl.hidden = true; missEl.textContent = ''; } }
      el.dataset.nogeo = String(missed.length);
      el.dataset.pins = String(pts.length);
      const km = window.kakao && window.kakao.maps;
      const canMap = !!(km && typeof km.Map === 'function' && typeof km.LatLng === 'function' && typeof km.CustomOverlay === 'function');
      if (!canMap) { noSdk(resolved); return; }
      if (!pts.length) {
        el.innerHTML = `<div class="d-pins-empty" id="pins-empty">${cur === 'all' ? '아직 핀으로 표시할 장소가 없어요 · 기록·맛집에 위치를 더하면 여기에 핀으로 찍혀요' : '이 유형에는 아직 핀으로 표시할 장소가 없어요'}</div>`;
        el.classList.remove('loading'); el.classList.add('fallback', 'empty');
        el.dataset.mode = 'empty';
        return;
      }
      try {
        el.innerHTML = '';
        el.classList.remove('loading', 'fallback', 'empty'); el.classList.add('ready');
        el.dataset.mode = 'kakao';
        const center = new km.LatLng(pts[0].coords.lat, pts[0].coords.lng);
        const map = new km.Map(el, { center, level: pts.length > 1 ? 9 : 5, draggable: true, scrollwheel: false, disableDoubleClickZoom: true, keyboardShortcuts: false });
        pinsMapInst = map;
        const positions = [];
        pinsState.positions = {};
        pts.forEach((e, i) => {
          const pos = new km.LatLng(e.coords.lat, e.coords.lng);
          positions.push(pos); pinsState.positions[e.id] = pos;
          const t = typeInfo(e.type);
          const html = `<button type="button" class="d-pins-pin d-pins-pin-${e.type}" data-act="pins-tap" data-pin-id="${esc(e.id)}" data-type="${e.type}" style="--pin-c:${t.color}" id="pins-pin-${i}" aria-label="${esc(e.title)} · ${esc(t.label)} 핀" aria-pressed="false"><span class="d-pins-pin-ico" aria-hidden="true">${esc(t.icon)}</span></button>`;
          const ov = new km.CustomOverlay({ position: pos, content: html, xAnchor: 0.5, yAnchor: 1, zIndex: 3, clickable: true });
          ov.setMap(map); pinsOverlays.push(ov);
        });
        if (pts.length >= 2 && typeof km.LatLngBounds === 'function') {
          const bounds = new km.LatLngBounds(); positions.forEach(p => bounds.extend(p));
          const fit = () => { try { map.setBounds(bounds, 36, 36, 36, 36); } catch (e) { } };
          fit();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { map.relayout(); } catch (e) { } fit(); });
          setTimeout(() => { try { map.relayout(); } catch (e) { } fit(); }, 180);
        } else if (pts.length === 1) {
          try { map.setCenter(positions[0]); map.setLevel(5); } catch (e) { }
        }
        setTimeout(() => { try { map.relayout(); } catch (e) { } }, 60);
        const sel = HOST.getSelected();
        if (sel && pts.some(e => e.id === sel)) select(sel, false);
      } catch (e) { noSdk(resolved); }
    };
    const run = async () => {
      const needGeo = list.some(e => !e.coords);
      const sdkReady = !!(window.kakao && window.kakao.maps && typeof window.kakao.maps.Map === 'function' && (!needGeo || window.kakao.maps.services));
      const ok = sdkReady ? true : await HOST.loadKakaoMaps().catch(() => false);
      if (!alive()) return;
      if (!ok) { paint(list); return; }
      const resolved = needGeo
        ? await Promise.all(list.map(async e => {
            if (e.coords) return e;
            const c = e.geo ? await HOST.dayMapResolveCoord(e.geo) : null;
            return c ? Object.assign({}, e, { coords: c }) : e;
          }))
        : list;
      if (!alive()) return;
      paint(resolved);
    };
    run().catch(() => { try { paint(list); } catch (e) { } });
  }

  window.OurLogPins = { init, TYPES: PIN_TYPES, typeInfo, filterOf, validCoord, entries: entriesAll, counts, mapModeTabsHTML, miniCardHTML, viewHTML, clear, select, mount };
})();
