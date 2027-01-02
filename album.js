/* 우리, 기록 — v73 🖼️ 사진 앨범(격자 모아보기) 모듈 (album.js)
 *  · date.js 에서 분리한 신규 v73 모듈 — 모든 기록·맛집·카페·여행·세부 일정의 사진을
 *    중복 photo id 없이 최신 날짜순(3열 정사각형 격자)으로 모아 본다.
 *  · 유형 필터(전체 · 일상 · 맛집 · 카페 · 여행) + 연도/월 선택 · 사진 탭 → 사진 상세(라이트박스) → 「이 기록 보기」.
 *  · DB 스키마·RPC 변경 0 · 쓰기 0 · 외부 요청 0: date.js 가 넘겨 준 S.data(이미 불러온 기록)만으로 브라우저 안에서 만든다.
 *  · 사진 자체는 기존 data-photo / hydratePhotos(ledger_date_photo_get · 480px 썸네일) 파이프라인을 그대로 쓴다.
 *  · date.js 와의 연결은 init(host) 한 곳으로만 한다(데이터·헬퍼·상태 접근은 모두 host 콜백).
 */
(function () {
  'use strict';

  let HOST = null;
  function init(host) { HOST = host; }

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

  /* 상단 필터 칩 — 전체 / 일상 / 맛집 / 카페 / 여행 */
  const ALBUM_TYPES = [
    { v: 'all', label: '전체', icon: '', key: 'all' },
    { v: '일상', label: '일상', icon: '📸', key: 'daily' },
    { v: '맛집', label: '맛집', icon: '🍽️', key: 'food' },
    { v: '카페', label: '카페', icon: '☕', key: 'cafe' },
    { v: '여행', label: '여행', icon: '🧳', key: 'trip' },
  ];
  const TYPE_ICON = { '일상': '📸', '맛집': '🍽️', '카페': '☕', '여행': '🧳' };
  function albumTypeOf(v) { return (v === '맛집' || v === '카페' || v === '여행') ? v : '일상'; }

  /* 화면 필터 상태(세션 메모리 · localStorage 저장 0) */
  const state = { type: 'all', year: 'all', month: 'all' };
  function setType(v) { state.type = (v === 'all' || v === '일상' || v === '맛집' || v === '카페' || v === '여행') ? v : 'all'; }
  function setYear(v) { state.year = (v === 'all' || /^\d{4}$/.test(String(v || ''))) ? v : 'all'; }
  function setMonth(v) {
    const s = String(v || '');
    state.month = (s === 'all' || /^(0[1-9]|1[0-2])$/.test(s)) ? s : 'all';
  }
  function resetFilters() { state.type = 'all'; state.year = 'all'; state.month = 'all'; }
  function getState() { return { type: state.type, year: state.year, month: state.month }; }

  function photoIdsOf(m) {
    const list = ((m && Array.isArray(m.photos)) ? m.photos : [])
      .map(ph => (ph && typeof ph === 'object') ? String(ph.id || '') : String(ph || ''))
      .filter(Boolean);
    /* v78 — ⭐ 대표 사진(cover_id)이 있으면 그 기록 사진 중 맨 앞에 우선 노출 */
    try {
      const cid = (HOST && typeof HOST.recordCoverId === 'function') ? HOST.recordCoverId(m) : '';
      if (cid && list.length > 1 && list[0] !== cid && list.includes(cid)) return [cid].concat(list.filter(x => x !== cid));
    } catch (e) { }
    return list;
  }

  /* 모든 사진을 최신 날짜순으로 한 번씩만 — 같은 photo id 는 먼저 만난(소유) 기록 한 곳에만 담는다.
     반환 항목: { photoId, kind:'mem'|'place'|'trip', id, title, date:'YYYY-MM-DD', type:'일상'|'맛집'|'카페'|'여행' } */
  function entries() {
    if (!HOST) return [];
    const d = HOST.getData() || {};
    const seen = new Set();
    const out = [];
    let seq = 0;
    const push = (photoId, kind, id, title, date, type) => {
      const pid = String(photoId || '');
      if (!pid || seen.has(pid)) return;
      seen.add(pid);
      const ds = YMD_RE.test(String(date || '')) ? String(date) : '';
      const tp = albumTypeOf(type);
      out.push({ photoId: pid, kind, id: String(id || ''), title: String(title || '').trim() || '기록', date: ds, type: tp, icon: TYPE_ICON[tp], seq: seq++ });
    };

    /* 1) 일반 기록(여행 기록 포함) — 소유 사진 */
    for (const m of (d.memories || [])) {
      const tp = albumTypeOf(HOST.recordTypeOf(m));
      const dt = HOST.memoryDate(m);
      for (const pid of photoIdsOf(m)) push(pid, 'mem', m.id, m.title, dt, tp);
    }
    /* 1-b) v116 — 합쳐져 숨은 기록(merged)의 사진은 기준 기록의 사진으로 모아 담는다(중복 id 는 push 가 자동 제외) */
    for (const mm of (d.merged || [])) {
      let baseId = '';
      try { baseId = (HOST && typeof HOST.mergeBaseId === 'function') ? HOST.mergeBaseId(mm) : ''; } catch (e) { baseId = ''; }
      const base = baseId ? (d.memories || []).find(x => x.id === baseId) : null;
      if (!base) continue;
      const tp = albumTypeOf(HOST.recordTypeOf(base));
      const dt = HOST.memoryDate(base);
      for (const pid of photoIdsOf(mm)) push(pid, 'mem', base.id, base.title, dt, tp);
    }
    /* 1-c) v117 — 댓글 사진은 게시글(기준 기록) 사진으로 모아 담는다(댓글 삭제 시 자동 제외 · 중복 id 는 push 가 제외) */
    const mergedBaseOf = pid => {
      const mr = (d.merged || []).find(x => x && x.id === pid);
      if (!mr) return null;
      let bid = '';
      try { bid = (HOST && typeof HOST.mergeBaseId === 'function') ? HOST.mergeBaseId(mr) : ''; } catch (e) { bid = ''; }
      return bid ? ((d.memories || []).find(x => x.id === bid) || null) : null;
    };
    for (const c of (d.comments || [])) {
      const raw = (c && Array.isArray(c.photos)) ? c.photos : [];
      const pids = raw.map(ph => (ph && typeof ph === 'object') ? String(ph.id || '') : String(ph || '')).filter(Boolean);
      if (!pids.length) continue;
      const pid0 = String(c.location || '');
      const base = (d.memories || []).find(x => x.id === pid0) || mergedBaseOf(pid0);
      if (!base) continue;
      const tp = albumTypeOf(HOST.recordTypeOf(base));
      const dt = HOST.memoryDate(base);
      for (const pid of pids) push(pid, 'mem', base.id, base.title, dt, tp);
    }
    /* 2) 맛집·카페(__place__) — 소유 사진 */
    for (const m of (d.places || [])) {
      const tp = albumTypeOf(HOST.recordTypeOf(m));
      const dt = HOST.memoryDate(m);
      for (const pid of photoIdsOf(m)) push(pid, 'place', m.id, m.title, dt, tp);
    }
    /* 3) 여행(__trip__) 자체 사진 — 여행 시작일 기준 */
    const tripMap = new Map();
    for (const m of (d.trips || [])) {
      const t = HOST.tripParse(m);
      tripMap.set(m.id, { m, t });
      const dt = t.start || HOST.memoryDate(m);
      /* v81 — 여행 자체 사진 + 세부 일정에서 여행 전체로 돌린 사진(released_photos) */
      let ownIds = [];
      try { ownIds = (typeof HOST.tripOwnPhotoIds === 'function') ? HOST.tripOwnPhotoIds(m, t) : photoIdsOf(m); } catch (e) { ownIds = photoIdsOf(m); }
      for (const pid of ownIds) push(pid, 'trip', m.id, m.title || '여행', dt, '여행');
    }
    /* 4) 세부 일정(__sub__) — 소유 사진 + 여행 사진 참조(photo_ids). 부모(여행/기록) 상세를 연다 */
    for (const m of (d.subs || [])) {
      const s = HOST.subParse(m);
      const phs = HOST.subPhotosOf(m, s);
      if (!phs.length) continue;
      const pt = tripMap.get(s.parentId);
      const pm = pt ? null : ((d.memories || []).find(x => x.id === s.parentId) || null);
      if (pt) {
        for (const ph of phs) push(ph && ph.id, 'trip', pt.m.id, pt.m.title || '여행', s.date || pt.t.start || HOST.memoryDate(pt.m), '여행');
      } else if (pm) {
        const tp = albumTypeOf(HOST.recordTypeOf(pm));
        for (const ph of phs) push(ph && ph.id, 'mem', pm.id, pm.title || '기록', s.date || HOST.memoryDate(pm), tp);
      }
      /* 부모가 없으면(휴지통 등) 소유 기록을 열 수 없으므로 건너뛴다 */
    }
    /* 5) 여행 ↔ 연결 맛집·기록 참조 사진(photo_links) — 이미 담은 사진은 자동 제외 */
    for (const m of (d.trips || [])) {
      const t = HOST.tripParse(m);
      const dt = t.start || HOST.memoryDate(m);
      const links = t.photoLinks || {};
      for (const rid of Object.keys(links)) {
        for (const pid of (links[rid] || [])) push(pid, 'trip', m.id, m.title || '여행', dt, '여행');
      }
    }

    /* 최신 날짜순 — 날짜 없는 사진은 맨 뒤 · 같은 날짜는 원래 순서 유지 */
    out.sort((a, b) => {
      const ad = a.date || '', bd = b.date || '';
      if (ad !== bd) { if (!ad) return 1; if (!bd) return -1; return bd.localeCompare(ad); }
      return a.seq - b.seq;
    });
    return out;
  }

  function yearsOf(list) {
    return [...new Set((list || []).map(e => (e.date || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort().reverse();
  }

  function filtered() {
    const all = entries();
    const ys = yearsOf(all);
    if (state.year !== 'all' && !ys.includes(state.year)) state.year = 'all';
    return all.filter(e => {
      if (state.type !== 'all' && e.type !== state.type) return false;
      if (state.year !== 'all' && e.date.slice(0, 4) !== state.year) return false;
      if (state.month !== 'all' && e.date.slice(5, 7) !== state.month) return false;
      return true;
    });
  }

  function dateBadge(e) {
    if (!e.date) return '';
    const today = HOST.today();
    if (e.date.slice(0, 4) === today.slice(0, 4)) return `${Number(e.date.slice(5, 7))}/${Number(e.date.slice(8, 10))}`;
    return `${e.date.slice(2, 4)}.${Number(e.date.slice(5, 7))}.${Number(e.date.slice(8, 10))}`;
  }
  function dateFull(e) {
    if (!e.date) return '';
    const today = HOST.today();
    return e.date.slice(0, 4) === today.slice(0, 4) ? HOST.shortDate(e.date) : HOST.fullDateLabel(e.date);
  }

  /* 🖼️ 사진 앨범 화면 (타임라인 칩 · 설정 · 통합 검색에서 진입) */
  function viewHTML() {
    if (!HOST) return '';
    const all = entries();
    const list = filtered();
    const yrs = yearsOf(all);
    const placeCount = new Set(all.map(e => e.kind + '|' + e.id)).size;
    const chips = ALBUM_TYPES.map(t => `<button type="button" class="d-typechip d-typechip-album-filter${state.type === t.v ? ' on' : ''}" data-act="album-type" data-val="${esc(t.v)}" id="album-type-${esc(t.key)}" aria-pressed="${state.type === t.v}">${t.icon ? `<span class="ico" aria-hidden="true">${t.icon}</span>` : ''}${esc(t.label)}</button>`).join('');
    const yearOpts = `<option value="all"${state.year === 'all' ? ' selected' : ''}>전체 연도</option>` + yrs.map(y => `<option value="${esc(y)}"${state.year === y ? ' selected' : ''}>${esc(y)}년</option>`).join('');
    const monthOpts = `<option value="all"${state.month === 'all' ? ' selected' : ''}>전체 월</option>` + Array.from({ length: 12 }, (_, i) => {
      const mm = String(i + 1).padStart(2, '0');
      return `<option value="${mm}"${state.month === mm ? ' selected' : ''}>${i + 1}월</option>`;
    }).join('');
    const subTxt = `사진 ${list.length}장${list.length !== all.length ? ` / 전체 ${all.length}장` : ''} · ${placeCount}곳`;
    const grid = list.length
      ? list.map((e, i) => {
          const db = dateBadge(e);
          return `<button type="button" class="d-album-cell" role="listitem" data-act="album-photo" data-idx="${i}" id="album-photo-${i}" aria-label="${esc(e.title)} ${esc(e.type)} 사진 ${i + 1}${e.date ? ' · ' + esc(e.date) : ''} 크게 보기">
              <img data-photo="${esc(e.photoId)}" data-thumb="1" alt="${esc(e.title)} 사진 ${i + 1}" loading="lazy" decoding="async">
              ${db ? `<span class="d-album-cell-date" aria-hidden="true">${esc(db)}</span>` : ''}
            </button>`;
        }).join('')
      : `<div class="d-album-empty" id="album-empty"><span class="big" aria-hidden="true">🖼️</span>${all.length ? '조건에 맞는 사진이 없어요' : '아직 모은 사진이 없어요'}<div>${all.length ? '유형·연도·월을 바꿔 보세요' : '기록·맛집·여행에 사진을 더하면 여기에 모여요'}</div></div>`;
    return `<div class="d-albumview" id="d-albumview">
        <div class="d-album-head">
          <div class="d-album-headtxt"><h2 id="album-title">🖼️ 사진 앨범</h2><small id="album-sub">${esc(subTxt)}</small></div>
          <button type="button" class="d-places-back" data-act="album-back" id="album-back-btn" aria-label="타임라인으로 돌아가기">← 타임라인</button>
        </div>
        <div class="d-album-filters">
          <div class="d-typechips d-album-typechips" id="album-type-chips" role="group" aria-label="앨범 유형 필터">${chips}</div>
          <div class="d-album-selects">
            <select class="select" data-change="album-year" id="album-year-sel" aria-label="앨범 연도 선택">${yearOpts}</select>
            <select class="select" data-change="album-month" id="album-month-sel" aria-label="앨범 월 선택">${monthOpts}</select>
          </div>
        </div>
        <div class="d-album-grid" id="album-grid" role="list" data-count="${list.length}">${grid}</div>
      </div>`;
  }

  /* 사진 상세(라이트박스) — 「이 기록 보기」로 해당 mem-view/place-view/trip-view 를 바로 연다 */
  function photoModalHTML(idx) {
    if (!HOST) return '';
    const list = filtered();
    if (!list.length) return '';
    const i = Math.max(0, Math.min(Number(idx) || 0, list.length - 1));
    const e = list[i];
    const canOpen = !!(e.kind && e.id);
    const cap = `${e.icon} ${e.type} · ${e.title}${e.date ? ' · ' + dateFull(e) : ''}`;
    return `<div class="d-lightbox d-album-lightbox" id="album-lightbox" data-act="album-lightbox-close" role="dialog" aria-modal="true" aria-label="사진 크게 보기">
        <button class="lb-close" data-act="album-lightbox-close" aria-label="크게 보기 닫기">✕</button>
        <div class="lb-stage" data-act="noop"><img data-photo="${esc(e.photoId)}" alt="${esc(e.title)} 사진 ${i + 1} 크게 보기" id="lightbox-img" decoding="async"></div>
        ${list.length > 1 ? `<button class="lb-nav prev" data-act="album-prev" aria-label="이전 사진">‹</button><button class="lb-nav next" data-act="album-next" aria-label="다음 사진">›</button>` : ''}
        <span class="lb-counter" id="album-lb-counter">${i + 1} / ${list.length}</span>
        <span class="d-album-lb-cap" id="album-lb-cap">${esc(cap)}</span>
        <div class="lb-tools" data-act="noop">
          ${canOpen ? `<button type="button" class="lb-tool lb-tool-save" data-act="album-open-record" data-kind="${esc(e.kind)}" data-id="${esc(e.id)}" id="album-open-record-btn" aria-label="${esc(e.title)} 기록 보기">이 기록 보기</button>` : ''}
          <button type="button" class="lb-tool" data-act="album-save" data-photo-id="${esc(e.photoId)}" data-idx="${i}" id="album-save-btn" aria-label="이 사진 기기에 저장">💾 저장</button>
        </div>
      </div>`;
  }

  function currentEntry(idx) {
    const list = filtered();
    if (!list.length) return null;
    return list[Math.max(0, Math.min(Number(idx) || 0, list.length - 1))];
  }

  window.OurLogAlbum = { init, entries, filtered, viewHTML, photoModalHTML, currentEntry, setType, setYear, setMonth, resetFilters, getState };
})();
