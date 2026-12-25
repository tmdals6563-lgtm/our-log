/* 우리, 기록 — v70 🗺️ '📍 다녀온 핀' 모듈 (pins.js) · v71 🧭 가까운 내 기록(현재 위치 거리순)
 *  · date.js 에서 분리한 신규 v70 모듈 — 지도 탭의 「📍 다녀온 핀」 목록(집계)·마크업·카카오 지도 마운트를 담당한다.
 *  · 지금까지 다녀온 기록·맛집·카페·여행 일정·숙소 중 좌표가 있는 곳을 실제 카카오맵 위에 유형별 색 핀으로 모은다.
 *  · 좌표가 없는 곳(예: 금문도)은 date.js 가 넘겨 준 dayMapResolveCoord(주소 지오코딩 → 카카오 장소 id → 키워드)와
 *    our_log_daymap_geo_v1 캐시를 그대로 재사용한다. 좌표 캐시는 localStorage 에만 저장 · DB 쓰기 0 · RPC 호출 0.
 *  · v71 🧭 가까운 순: navigator.geolocation.getCurrentPosition() 1회 조회 → 현재 위치 파란 점 + Haversine 거리순 목록.
 *    새 조회·저장·전송 0(현재 위치는 이 화면 안에서만 쓰고 어디에도 남기지 않는다). 유형 필터 칩과 연동하고,
 *    목록 항목을 누르면 핀 강조 + 상세 모달(place-view / mem-view / trip-view)을 바로 연다.
 *    위치 권한 거부·실패 시에는 친절한 한 줄 안내만 띄우고 기존 핀 보기를 그대로 유지한다.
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

  /* ═══════════ v71 — 🧭 가까운 내 기록 (현재 위치 거리순) ═══════════
     · near.status: 'idle'(꺼짐) → 'locating'(위치 확인 중) → 'ready'(거리순 켜짐) | 'error'(권한 거부·실패 → 기존 핀 보기 유지)
     · 위치 값은 이 모듈 메모리에만 잠깐 두고 localStorage·DB·외부 어디에도 남기지 않는다. */
  let near = { status: 'idle', pos: null, acc: null, err: '', seq: 0, count: 0 };
  function nearActive() { return near.status === 'locating' || near.status === 'ready'; }
  function nearbyState() { return { status: near.status, pos: near.pos ? { lat: near.pos.lat, lng: near.pos.lng, accuracy: near.acc } : null, err: near.err || '', count: near.count || 0 }; }
  function nearbyReset() {
    near = { status: 'idle', pos: null, acc: null, err: '', seq: (near.seq || 0) + 1, count: 0 };
  }
  function nearErrText(err) {
    const c = err && err.code;
    if (c === 'unsupported') return '이 브라우저에서는 위치를 쓸 수 없어요 · 핀 보기는 그대로 보여드릴게요';
    if (c === 1) return '위치 권한이 거부됐어요 · 핀 보기는 그대로 보여드릴게요';
    if (c === 3) return '위치를 찾는 데 시간이 걸려요 · 다시 눌러 보거나 핀 보기를 그대로 이용해 주세요';
    return '지금 위치를 확인할 수 없어요 · 핀 보기는 그대로 보여드릴게요';
  }
  function geoOnce() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
        const err = new Error('unsupported'); err.code = 'unsupported'; reject(err); return;
      }
      try {
        navigator.geolocation.getCurrentPosition(
          pos => {
            const c = pos && pos.coords ? pos.coords : null;
            if (!c || !validCoord(c.latitude, c.longitude)) { const e = new Error('geo'); e.code = 2; reject(e); return; }
            resolve({ lat: Number(c.latitude), lng: Number(c.longitude), accuracy: c.accuracy != null ? Number(c.accuracy) : null });
          },
          err => { const e = new Error('geo'); e.code = (err && err.code != null) ? err.code : 2; reject(e); },
          { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
        );
      } catch (e) { const err = new Error('unsupported'); err.code = 'unsupported'; reject(err); }
    });
  }
  /* 🧭 가까운 순 토글 — 켜짐이면 끄고 기본 핀 지도로 복귀, 꺼짐·오류면 현재 위치를 1회 조회한다 */
  async function nearbyToggle() {
    if (nearActive()) { nearbyReset(); HOST.rerender(); return; }
    const seq = (near.seq || 0) + 1;
    near = { status: 'locating', pos: null, acc: null, err: '', seq, count: 0 };
    HOST.rerender();
    let pos = null, err = null;
    try { pos = await geoOnce(); } catch (e) { err = e; }
    if (seq !== near.seq) return; // 그 사이 꺼졌거나 다시 눌렸으면 버린다
    if (pos) {
      near.status = 'ready'; near.pos = { lat: pos.lat, lng: pos.lng }; near.acc = pos.accuracy; near.err = ''; near.count = 0;
    } else {
      near.status = 'error'; near.pos = null; near.acc = null; near.err = nearErrText(err); near.count = 0;
    }
    HOST.rerender();
  }
  /* Haversine 거리(미터) — 두 위경도 사이 대권 거리 */
  function haversine(lat1, lng1, lat2, lng2) {
    const R = 6371000, toRad = d => d * Math.PI / 180;
    const dLat = toRad(Number(lat2) - Number(lat1)), dLng = toRad(Number(lng2) - Number(lng1));
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function fmtDist(m) {
    if (m == null || !isFinite(m)) return '';
    const r = Math.round(m);
    if (r < 1000) return Math.max(0, r) + 'm';
    const km = r / 1000;
    return (km >= 100 ? Math.round(km) : km.toFixed(1)) + 'km';
  }
  /* 좌표가 해석된 항목을 현재 위치에서 가까운 순으로 — 같은 거리면 최신 날짜 우선 */
  function nearItems(entries, pos) {
    if (!pos || !validCoord(pos.lat, pos.lng)) return [];
    const out = [];
    (entries || []).forEach(e => {
      if (!e || !e.coords || !validCoord(e.coords.lat, e.coords.lng)) return;
      out.push({ e, dist: haversine(pos.lat, pos.lng, e.coords.lat, e.coords.lng) });
    });
    out.sort((a, b) => (a.dist - b.dist) || String(b.e.date || '').localeCompare(String(a.e.date || '')) || String(a.e.title).localeCompare(String(b.e.title), 'ko') || String(a.e.id).localeCompare(String(b.e.id)));
    return out;
  }
  function nearRowHTML(it, idx) {
    const e = it.e, h = HOST.helpers, t = typeInfo(e.type);
    const today = HOST.today();
    const ds = e.date ? (e.date.slice(0, 4) === today.slice(0, 4) ? h.shortDate(e.date) : h.fullDateLabel(e.date)) : '';
    const ratingTxt = e.rating > 0 ? `<span class="d-pins-nearstar">${h.starsText(e.rating)} <b>${Number(e.rating).toFixed(1)}</b></span>` : '';
    const distTxt = fmtDist(it.dist);
    const meta = [`<b class="d-pins-neardist" id="pins-near-dist-${idx}">${esc(distTxt)}</b>`, ratingTxt, ds ? `<span class="d-pins-neardate" id="pins-near-date-${idx}">${esc(ds)}</span>` : ''].filter(Boolean).join('<span class="d-pins-nearsep" aria-hidden="true">·</span>');
    return `<button type="button" class="d-pins-nearitem" role="listitem" data-act="pins-near-open" data-kind="${esc(e.kind)}" data-id="${esc(e.id)}" data-parent-id="${esc(e.parentId || '')}" data-pin-id="${esc(e.id)}" data-dist="${Math.round(it.dist)}" data-type="${e.type}" id="pins-near-item-${idx}" aria-label="${esc(e.title)} · ${esc(distTxt)} 거리 · 상세 보기">
        <span class="d-pins-nearrank" aria-hidden="true">${idx + 1}</span>
        <span class="d-pins-nearbody">
          <span class="d-pins-neartop"><span class="d-pins-neartype" style="--pin-c:${t.color}">${esc(t.icon)} ${esc(t.label)}</span><b class="d-pins-nearname" id="pins-near-name-${idx}">${esc(e.title)}</b></span>
          <span class="d-pins-nearmeta">${meta}</span>
        </span>
        <span class="d-pins-neararr" aria-hidden="true">›</span>
      </button>`;
  }
  function nearBtnHTML() {
    const on = nearActive();
    return `<button type="button" class="d-pins-nearbtn${on ? ' on' : ''}" data-act="pins-nearby" id="pins-nearby-btn" aria-pressed="${on ? 'true' : 'false'}" aria-label="현재 위치에서 가까운 순으로 보기"><span aria-hidden="true">🧭</span> 가까운 순</button>`;
  }
  function nearMsgHTML() {
    if (near.status === 'locating') return `<div class="d-pins-nearmsg" id="pins-near-msg" role="status"><span aria-hidden="true">📍</span> 현재 위치를 확인하는 중…</div>`;
    if (near.status === 'error') return `<div class="d-pins-nearmsg err" id="pins-near-msg" role="status"><span aria-hidden="true">📵</span> ${esc(near.err || nearErrText(null))}</div>`;
    return '';
  }
  function nearPanelHTML() {
    if (!nearActive()) return '';
    const posTxt = near.status === 'ready' ? `현재 위치 기준 · ${near.count || 0}곳` : '현재 위치 확인 중…';
    return `<section class="d-pins-near" id="pins-near-panel" data-state="${near.status}" aria-label="가까운 내 기록">
        <div class="d-pins-nearhead">
          <h4 class="d-pins-neartitle" id="pins-near-title">🧭 가까운 내 기록</h4>
          <span class="d-pins-nearpos" id="pins-near-pos">${esc(posTxt)}</span>
        </div>
        <div class="d-pins-nearlist" id="pins-near-list" role="list"${near.status === 'ready' ? ' data-count=""' : ''}>${near.status === 'locating' ? '<div class="d-pins-nearempty" id="pins-near-empty">위치를 확인하고 있어요…</div>' : '<div class="d-pins-nearempty" id="pins-near-empty">가까운 기록을 정리하는 중…</div>'}</div>
      </section>`;
  }
  /* 지도가 준비된 뒤(좌표 해석 완료) 필터에 맞는 가까운 순 목록을 채운다 */
  function paintNearList(resolved) {
    if (!(near.status === 'ready' && near.pos)) return;
    const items = nearItems(resolved, near.pos);
    near.count = items.length;
    const listEl = document.getElementById('pins-near-list');
    const posEl = document.getElementById('pins-near-pos');
    if (posEl) posEl.textContent = `현재 위치 기준 · ${items.length}곳`;
    if (!listEl) return;
    listEl.dataset.count = String(items.length);
    const cur = filterOf(HOST.getFilter());
    listEl.innerHTML = items.length
      ? items.map((it, i) => nearRowHTML(it, i)).join('')
      : `<div class="d-pins-nearempty" id="pins-near-empty">${cur === 'all' ? '좌표를 찾은 가까운 기록이 없어요' : '이 유형에는 가까운 내 기록이 없어요'}</div>`;
  }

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
    return `<section class="d-pinsview" id="d-pinsview" data-filter="${esc(cur)}" data-near="${near.status}">
        <div class="d-pins-head">
          <div class="d-pins-headl"><h3 class="d-pins-title" id="pins-title">📍 다녀온 장소 핀</h3><span class="d-pins-cnt" id="pins-map-cnt">${cnt[cur] || 0}곳</span></div>
          ${nearBtnHTML()}
        </div>
        <div class="d-pins-chips" id="pins-filter-chips" role="group" aria-label="핀 유형 필터">${chips}</div>
        ${nearMsgHTML()}
        <div class="d-pins-mapwrap">
          <div class="d-pins-canvas loading" id="pins-map-canvas" role="application" aria-label="다녀온 장소 핀 지도"><div class="d-pins-loading" id="pins-loading"><span aria-hidden="true">🗺️</span> 지도를 불러오는 중…</div></div>
        </div>
        ${nearPanelHTML()}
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
  /* 핀·목록 줄 강조(.on)를 한 곳에서 칠한다 — 실 카카오맵은 화면 밖 CustomOverlay 노드를 잠시 걷어 두었다가
     다시 그리므로, 노드가 생긴 뒤에도 다시 칠할 수 있게 따로 둔다 */
  function markPinOn(id) {
    document.querySelectorAll('#pins-map-canvas .d-pins-pin').forEach(b => {
      const on = b.dataset.pinId === id;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    document.querySelectorAll('#pins-near-list .d-pins-nearitem').forEach(b => {
      const on = b.dataset.pinId === id;
      b.classList.toggle('on', on); b.setAttribute('aria-current', on ? 'true' : 'false');
    });
  }
  function select(id, pan) {
    const e = (pinsState.entries || []).find(x => x.id === id);
    if (!e) return;
    HOST.setSelected(id);
    markPinOn(id);
    const wrap = document.getElementById('pins-mini-wrap');
    if (wrap) { wrap.innerHTML = miniCardHTML(e); HOST.hydratePhotos(wrap); }
    if (pan !== false && pinsMapInst && pinsState.positions && pinsState.positions[id]) {
      try { pinsMapInst.panTo(pinsState.positions[id]); } catch (err) { }
      /* v71 — 이동이 끝난 뒤 그 핀이 화면에 들어와 그려지면 강조를 한 번 더 입힌다 */
      [280, 750].forEach(ms => setTimeout(() => { if (HOST.getSelected() === id) markPinOn(id); }, ms));
    }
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
      paintNearList(resolved); // v71 — 지도 SDK가 없어도 거리순 목록은 그대로 보여 준다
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
      const nearPos = (near.status === 'ready' && near.pos && validCoord(near.pos.lat, near.pos.lng)) ? near.pos : null;
      const km = window.kakao && window.kakao.maps;
      const canMap = !!(km && typeof km.Map === 'function' && typeof km.LatLng === 'function' && typeof km.CustomOverlay === 'function');
      if (!canMap) { noSdk(resolved); return; }
      if (!pts.length) {
        el.innerHTML = `<div class="d-pins-empty" id="pins-empty">${cur === 'all' ? '아직 핀으로 표시할 장소가 없어요 · 기록·맛집에 위치를 더하면 여기에 핀으로 찍혀요' : '이 유형에는 아직 핀으로 표시할 장소가 없어요'}</div>`;
        el.classList.remove('loading'); el.classList.add('fallback', 'empty');
        el.dataset.mode = 'empty';
        paintNearList(resolved);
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
        const selNow = HOST.getSelected();
        pts.forEach((e, i) => {
          const pos = new km.LatLng(e.coords.lat, e.coords.lng);
          positions.push(pos); pinsState.positions[e.id] = pos;
          const t = typeInfo(e.type);
          const isOn = selNow === e.id;
          const html = `<button type="button" class="d-pins-pin d-pins-pin-${e.type}${isOn ? ' on' : ''}" data-act="pins-tap" data-pin-id="${esc(e.id)}" data-type="${e.type}" style="--pin-c:${t.color}" id="pins-pin-${i}" aria-label="${esc(e.title)} · ${esc(t.label)} 핀" aria-pressed="${isOn ? 'true' : 'false'}"><span class="d-pins-pin-ico" aria-hidden="true">${esc(t.icon)}</span></button>`;
          const ov = new km.CustomOverlay({ position: pos, content: html, xAnchor: 0.5, yAnchor: 1, zIndex: 3, clickable: true });
          ov.setMap(map); pinsOverlays.push(ov);
        });
        /* v71 — 🧭 가까운 순이 켜져 있으면 현재 위치 파란 점을 찍고, 그 위치 + 핀들이 모두 보이게 맞춘 뒤 현재 위치로 이동한다 */
        const meLatLng = nearPos ? new km.LatLng(nearPos.lat, nearPos.lng) : null;
        if (nearPos) {
          positions.push(meLatLng);
          const dotHtml = `<div class="d-pins-me" id="pins-me-dot" data-lat="${nearPos.lat}" data-lng="${nearPos.lng}" role="img" aria-label="현재 위치"><span class="d-pins-me-pulse" aria-hidden="true"></span><span class="d-pins-me-core" aria-hidden="true"></span></div>`;
          const dot = new km.CustomOverlay({ position: meLatLng, content: dotHtml, xAnchor: 0.5, yAnchor: 0.5, zIndex: 6, clickable: false });
          dot.setMap(map); pinsOverlays.push(dot);
          el.dataset.me = `${nearPos.lat},${nearPos.lng}`;
        } else {
          delete el.dataset.me;
        }
        if (positions.length >= 2 && typeof km.LatLngBounds === 'function') {
          const bounds = new km.LatLngBounds(); positions.forEach(p => bounds.extend(p));
          const fit = () => { try { map.setBounds(bounds, 36, 36, 36, 36); } catch (e) { } if (meLatLng) { try { map.panTo(meLatLng); } catch (e) { } } };
          fit();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { map.relayout(); } catch (e) { } fit(); });
          setTimeout(() => { try { map.relayout(); } catch (e) { } fit(); }, 180);
        } else if (positions.length === 1) {
          try { map.setCenter(positions[0]); map.setLevel(5); } catch (e) { }
        }
        setTimeout(() => { try { map.relayout(); } catch (e) { } }, 60);
        setTimeout(() => { try { map.relayout(); } catch (e) { } }, 360); // v91 — 색칠 지도↔핀 전환 페이드(.2s)가 끝난 뒤 한 번 더 맞춘다
        const sel = HOST.getSelected();
        if (sel && pts.some(e => e.id === sel)) select(sel, false);
        paintNearList(resolved);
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

  /* v91 — 카카오맵 리사이즈/relayout 누락 방지: 창 크기·방향이 바뀌면 핀 지도도 다시 맞춘다 */
  let pinsResizeTimer = null;
  window.addEventListener('resize', () => {
    if (!pinsMapInst) return;
    clearTimeout(pinsResizeTimer);
    pinsResizeTimer = setTimeout(() => {
      try { if (pinsMapInst && HOST.isMapActive() && HOST.getMapMode() === 'pins') pinsMapInst.relayout(); } catch (e) { }
    }, 120);
  });

  window.OurLogPins = { init, TYPES: PIN_TYPES, typeInfo, filterOf, validCoord, entries: entriesAll, counts, mapModeTabsHTML, miniCardHTML, viewHTML, clear, select, mount, haversine, fmtDist, nearItems, nearbyToggle, nearbyReset, nearbyState };
})();
