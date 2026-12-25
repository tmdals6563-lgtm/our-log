/* 우리, 기록 — 팩 B ① 🧳 여행 짐 싸기 공용 체크리스트 모듈 (packing.js)
 *  · 확정 신규 기능(벤치마킹 선택 a) — 여행 하나(tripId)마다 짐 목록을 둘이 함께 체크한다.
 *  · 저장: 이 기기 localStorage 전용(`our_log_packing_v1` → { v:1, trips:{ [tripId]:{ id,title,items,updatedAt } } }) · DB 쓰기 0 · 외부 요청 0.
 *  · 항목: { id, text, cat, owner, done, doneAt, createdAt } · 분류(의류·세면도구·전자기기·서류·결제·약·건강·기타) · 담당자(공통|승민|교영)
 *  · 국내/해외 기본 템플릿 · 이전 여행 목록 복사(체크는 풀어서) · 추가/삭제/체크 · 완료율 진행률 바.
 *  · date.js 와의 연결: 여행 상세 모달 안 컨테이너에 OurLogPacking.mount(el, tripId, { trips, onChange, toast }) 한 줄이면 끝.
 *  · 다른 파일( date.js·date.css·index.html·sw.js 등)은 전혀 건드리지 않는 독립 모듈 · 모든 사용자 문자열은 esc() 로 이스케이프.
 *  · 스타일: 같은 폴더 pack-b.css (클래스 접두어 pb-, 토큰 --pb-* · 라이트/다크 대비 ≥ 4.5:1).
 */
(function () {
  'use strict';

  const VERSION = 'packB-1';
  const STORE_KEY = 'our_log_packing_v1';
  const MAX_TEXT = 80;
  const MAX_ITEMS = 200;

  /* 분류 — 값은 한글 그대로 저장(내보내기 JSON 을 사람이 읽기 쉽게) */
  const CATS = [
    { v: '의류', icon: '👕' },
    { v: '세면도구', icon: '🧴' },
    { v: '전자기기', icon: '🔌' },
    { v: '서류·결제', icon: '🪪' },
    { v: '약·건강', icon: '💊' },
    { v: '기타', icon: '🎒' },
  ];
  const CAT_VALUES = CATS.map(c => c.v);
  /* 담당자 — 공통 | 승민 | 교영 */
  const OWNERS = ['공통', '승민', '교영'];
  const OWNER_KEY = { '공통': 'common', '승민': 'seungmin', '교영': 'gyoyeong' };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function normalizeCat(v) { const s = String(v == null ? '' : v).trim(); return CAT_VALUES.indexOf(s) >= 0 ? s : '기타'; }
  function normalizeOwner(v) { const s = String(v == null ? '' : v).trim(); return OWNERS.indexOf(s) >= 0 ? s : '공통'; }
  function ownerKey(owner) { return OWNER_KEY[normalizeOwner(owner)] || 'common'; }
  function catIcon(cat) { const c = CATS.find(x => x.v === normalizeCat(cat)); return c ? c.icon : '🎒'; }
  function cleanText(v) { return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, MAX_TEXT); }
  function nowISO() { try { return new Date().toISOString(); } catch (e) { return ''; } }
  function genId() { return 'pk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function tripKey(tripId) { const s = String(tripId == null ? '' : tripId).trim(); return s || 'default'; }
  function sameKey(a, b) { return cleanText(a.text).toLowerCase() === cleanText(b.text).toLowerCase() && normalizeOwner(a.owner) === normalizeOwner(b.owner); }

  /* ═══════════ 기본 템플릿 — 국내 / 해외 (둘 다 같은 모양: { text, cat, owner }) ═══════════ */
  const TEMPLATE_DOMESTIC = [
    { text: '여벌 옷', cat: '의류', owner: '공통' },
    { text: '속옷·양말', cat: '의류', owner: '승민' },
    { text: '속옷·양말', cat: '의류', owner: '교영' },
    { text: '잠옷', cat: '의류', owner: '공통' },
    { text: '겉옷·바람막이', cat: '의류', owner: '공통' },
    { text: '세면도구(칫솔·치약·세안)', cat: '세면도구', owner: '공통' },
    { text: '스킨케어·화장품', cat: '세면도구', owner: '교영' },
    { text: '빗·머리끈', cat: '세면도구', owner: '교영' },
    { text: '휴대폰 충전기', cat: '전자기기', owner: '승민' },
    { text: '보조배터리', cat: '전자기기', owner: '승민' },
    { text: '이어폰', cat: '전자기기', owner: '공통' },
    { text: '신분증·운전면허증', cat: '서류·결제', owner: '공통' },
    { text: '지갑·카드', cat: '서류·결제', owner: '공통' },
    { text: '상비약(소화제·진통제)', cat: '약·건강', owner: '교영' },
    { text: '밴드·연고', cat: '약·건강', owner: '교영' },
    { text: '우산', cat: '기타', owner: '공통' },
    { text: '물티슈·휴지', cat: '기타', owner: '공통' },
    { text: '비닐봉지', cat: '기타', owner: '공통' },
  ];
  /* 해외 = 국내 기본 + 해외 전용 추가 항목 */
  const TEMPLATE_OVERSEAS_EXTRA = [
    { text: '여권', cat: '서류·결제', owner: '승민' },
    { text: '여권', cat: '서류·결제', owner: '교영' },
    { text: '여권 사본·사진', cat: '서류·결제', owner: '공통' },
    { text: '해외결제 카드', cat: '서류·결제', owner: '공통' },
    { text: '환전(현지 통화)', cat: '서류·결제', owner: '공통' },
    { text: '여행자보험 증서', cat: '서류·결제', owner: '공통' },
    { text: '항공 e-티켓·예약확인서', cat: '서류·결제', owner: '공통' },
    { text: '숙소 바우처', cat: '서류·결제', owner: '공통' },
    { text: '110V 돼지코·멀티어댑터', cat: '전자기기', owner: '승민' },
    { text: '해외 유심·eSIM', cat: '전자기기', owner: '승민' },
    { text: '카메라·메모리카드', cat: '전자기기', owner: '승민' },
    { text: '자외선차단제', cat: '세면도구', owner: '교영' },
    { text: '선글라스', cat: '의류', owner: '공통' },
    { text: '편한 신발', cat: '의류', owner: '공통' },
    { text: '수영복(리조트·해변)', cat: '의류', owner: '공통' },
    { text: '멀미약', cat: '약·건강', owner: '교영' },
    { text: '감기약·지사제', cat: '약·건강', owner: '교영' },
    { text: '여행용 자물쇠', cat: '기타', owner: '공통' },
    { text: '캐리어 네임태그', cat: '기타', owner: '공통' },
    { text: '접이식 우산', cat: '기타', owner: '공통' },
    { text: '압축팩', cat: '기타', owner: '공통' },
  ];
  const TEMPLATE_OVERSEAS = TEMPLATE_DOMESTIC.concat(TEMPLATE_OVERSEAS_EXTRA).map(x => ({ text: x.text, cat: x.cat, owner: x.owner }));
  const TEMPLATES = {
    domestic: TEMPLATE_DOMESTIC.map(x => ({ text: x.text, cat: x.cat, owner: x.owner })),
    overseas: TEMPLATE_OVERSEAS,
  };
  const TEMPLATE_META = { domestic: { label: '국내', icon: '🚗' }, overseas: { label: '해외', icon: '✈️' } };
  function normalizeTemplateType(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (s === 'overseas' || s === '해외' || s === 'abroad' || s === 'international') return 'overseas';
    if (s === 'domestic' || s === '국내' || s === 'kr' || s === 'korea') return 'domestic';
    return '';
  }

  /* ═══════════ localStorage 저장소 ═══════════ */
  function ls() {
    try { return (typeof localStorage !== 'undefined' && localStorage) ? localStorage : null; } catch (e) { return null; }
  }
  function emptyStore() { return { v: 1, trips: {} }; }
  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const text = cleanText(raw.text);
    if (!text) return null;
    return {
      id: String(raw.id || '').trim().slice(0, 60) || genId(),
      text,
      cat: normalizeCat(raw.cat),
      owner: normalizeOwner(raw.owner),
      done: !!raw.done,
      doneAt: raw.done && raw.doneAt ? String(raw.doneAt) : '',
      createdAt: raw.createdAt ? String(raw.createdAt) : '',
      copiedFrom: raw.copiedFrom ? String(raw.copiedFrom).slice(0, 80) : '',
    };
  }
  function normalizeTripEntry(raw, key) {
    const items = [];
    const seen = new Set();
    ((raw && Array.isArray(raw.items)) ? raw.items : []).forEach(r => {
      const it = normalizeItem(r);
      if (!it || seen.has(it.id)) return;
      seen.add(it.id);
      items.push(it);
    });
    return {
      id: key,
      title: cleanText(raw && raw.title),
      items: items.slice(0, MAX_ITEMS),
      updatedAt: raw && raw.updatedAt ? String(raw.updatedAt) : '',
    };
  }
  function loadStore() {
    const s = ls();
    if (!s) return emptyStore();
    let o = null;
    try { o = JSON.parse(s.getItem(STORE_KEY) || 'null'); } catch (e) { o = null; }
    if (!o || typeof o !== 'object' || !o.trips || typeof o.trips !== 'object') return emptyStore();
    const out = emptyStore();
    Object.keys(o.trips).forEach(k => {
      const key = tripKey(k);
      out.trips[key] = normalizeTripEntry(o.trips[k], key);
    });
    return out;
  }
  function writeStore(store) {
    const s = ls();
    if (!s) return false;
    try { s.setItem(STORE_KEY, JSON.stringify(store)); return true; } catch (e) { return false; }
  }
  function getEntry(store, tripId) { return store.trips[tripKey(tripId)] || null; }
  function ensureEntry(store, tripId) {
    const key = tripKey(tripId);
    if (!store.trips[key]) store.trips[key] = { id: key, title: '', items: [], updatedAt: '' };
    return store.trips[key];
  }

  /* ═══════════ 조회 ═══════════ */
  function getItems(tripId) {
    const e = getEntry(loadStore(), tripId);
    return e ? e.items.map(x => Object.assign({}, x)) : [];
  }
  function getItem(tripId, itemId) {
    const id = String(itemId || '');
    return getItems(tripId).find(x => x.id === id) || null;
  }
  function getList(tripId) {
    const e = getEntry(loadStore(), tripId);
    return { tripId: tripKey(tripId), title: e ? e.title : '', items: e ? e.items.map(x => Object.assign({}, x)) : [] };
  }
  function progress(tripId) {
    const items = getItems(tripId);
    const total = items.length;
    const done = items.filter(x => x.done).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return { total, done, pct };
  }
  function ownerStats(tripId) {
    const items = getItems(tripId);
    const out = {};
    OWNERS.forEach(o => { out[o] = { total: 0, done: 0 }; });
    items.forEach(it => { out[normalizeOwner(it.owner)].total++; if (it.done) out[normalizeOwner(it.owner)].done++; });
    return out;
  }
  /* 이전 여행 목록 복사 후보용 — localStorage 에 목록이 있는 여행 요약(최근 수정순) */
  function listTrips() {
    const store = loadStore();
    return Object.keys(store.trips).map(k => {
      const e = store.trips[k];
      const total = e.items.length;
      const done = e.items.filter(x => x.done).length;
      return { tripId: k, title: e.title || '', count: total, done, pct: total ? Math.round((done / total) * 100) : 0, updatedAt: e.updatedAt || '' };
    }).filter(x => x.count > 0).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
  /* 여행 제목을 함께 기억(복사 선택 목록에 이름을 보여 주기 위함) */
  function setTripMeta(tripId, meta) {
    const store = loadStore();
    const e = ensureEntry(store, tripId);
    const title = cleanText(meta && meta.title);
    if (title) e.title = title;
    if (meta && meta.touch) e.updatedAt = nowISO();
    writeStore(store);
    return { tripId: e.id, title: e.title };
  }

  /* ═══════════ 변경 ═══════════ */
  function addItem(tripId, data) {
    const text = cleanText(data && (typeof data === 'string' ? data : data.text));
    if (!text) return null;
    const store = loadStore();
    const e = ensureEntry(store, tripId);
    if (e.items.length >= MAX_ITEMS) return null;
    const it = {
      id: genId(), text,
      cat: normalizeCat(data && data.cat),
      owner: normalizeOwner(data && data.owner),
      done: !!(data && data.done),
      doneAt: data && data.done ? nowISO() : '',
      createdAt: nowISO(),
      copiedFrom: data && data.copiedFrom ? String(data.copiedFrom).slice(0, 80) : '',
    };
    e.items.push(it);
    e.updatedAt = nowISO();
    if (!writeStore(store)) return null;
    return it;
  }
  function updateItem(tripId, itemId, patch) {
    const id = String(itemId || '');
    const store = loadStore();
    const e = getEntry(store, tripId);
    if (!e) return null;
    const it = e.items.find(x => x.id === id);
    if (!it) return null;
    const p = patch || {};
    if (p.text != null) { const t = cleanText(p.text); if (t) it.text = t; }
    if (p.cat != null) it.cat = normalizeCat(p.cat);
    if (p.owner != null) it.owner = normalizeOwner(p.owner);
    if (p.done != null) { it.done = !!p.done; it.doneAt = it.done ? nowISO() : ''; }
    e.updatedAt = nowISO();
    if (!writeStore(store)) return null;
    return Object.assign({}, it);
  }
  function removeItem(tripId, itemId) {
    const id = String(itemId || '');
    const store = loadStore();
    const e = getEntry(store, tripId);
    if (!e) return false;
    const idx = e.items.findIndex(x => x.id === id);
    if (idx < 0) return false;
    e.items.splice(idx, 1);
    e.updatedAt = nowISO();
    writeStore(store);
    return true;
  }
  function toggleItem(tripId, itemId) {
    const cur = getItem(tripId, itemId);
    if (!cur) return null;
    return updateItem(tripId, itemId, { done: !cur.done });
  }

  /* 기본 템플릿 넣기 — 기본은 '이미 있는 항목(내용+담당자)은 건너뛰고' 추가 · replace:true 면 통째로 교체 */
  function applyTemplate(tripId, type, opts) {
    const t = normalizeTemplateType(type);
    if (!t) return { added: 0, skipped: 0, error: 'invalid_template', items: getItems(tripId) };
    const o = opts || {};
    const store = loadStore();
    const e = ensureEntry(store, tripId);
    const tpl = TEMPLATES[t];
    let added = 0, skipped = 0;
    if (o.replace) {
      e.items = tpl.slice(0, MAX_ITEMS).map(x => ({
        id: genId(), text: cleanText(x.text), cat: normalizeCat(x.cat), owner: normalizeOwner(x.owner),
        done: false, doneAt: '', createdAt: nowISO(), copiedFrom: '',
      }));
      added = e.items.length;
    } else {
      tpl.forEach(x => {
        const cand = { text: x.text, owner: x.owner };
        if (e.items.some(it => sameKey(it, cand))) { skipped++; return; }
        if (e.items.length >= MAX_ITEMS) { skipped++; return; }
        e.items.push({ id: genId(), text: cleanText(x.text), cat: normalizeCat(x.cat), owner: normalizeOwner(x.owner), done: false, doneAt: '', createdAt: nowISO(), copiedFrom: '' });
        added++;
      });
    }
    e.updatedAt = nowISO();
    writeStore(store);
    return { added, skipped, template: t, items: getItems(tripId) };
  }

  /* 이전 여행 목록 복사 — 기본은 체크를 풀어서(새 여행 준비용) · keepDone:true 면 완료 표시까지 그대로
     · 이미 있는 항목(내용+담당자)은 건너뜀 · allowDup:true 면 중복도 허용 */
  function copyFromTrip(tripId, fromTripId, opts) {
    const o = opts || {};
    const srcKey = tripKey(fromTripId);
    const dstKey = tripKey(tripId);
    if (srcKey === dstKey) return { added: 0, skipped: 0, error: 'same_trip' };
    const store = loadStore();
    const src = getEntry(store, srcKey);
    if (!src || !src.items.length) return { added: 0, skipped: 0, error: 'source_not_found' };
    const e = ensureEntry(store, dstKey);
    if (!e.title && src.title) e.title = src.title;
    let added = 0, skipped = 0;
    src.items.forEach(s => {
      if (!o.allowDup && e.items.some(it => sameKey(it, s))) { skipped++; return; }
      if (e.items.length >= MAX_ITEMS) { skipped++; return; }
      e.items.push({
        id: genId(), text: s.text, cat: normalizeCat(s.cat), owner: normalizeOwner(s.owner),
        done: o.keepDone ? !!s.done : false,
        doneAt: o.keepDone && s.done ? (s.doneAt || nowISO()) : '',
        createdAt: nowISO(), copiedFrom: srcKey,
      });
      added++;
    });
    e.updatedAt = nowISO();
    writeStore(store);
    return { added, skipped, sourceTripId: srcKey, items: getItems(dstKey) };
  }

  /* 복사 선택 목록 — 두 번째 인자로 호스트의 여행 목록([{id,title}])을 주면 이름을 맞춰 보여 준다.
     localStorage 에 목록이 있는 여행만 후보(0개 제외) */
  function availableSources(tripId, hostTrips) {
    const cur = tripKey(tripId);
    const names = {};
    (hostTrips || []).forEach(t => {
      if (!t) return;
      if (typeof t === 'string') { names[tripKey(t)] = ''; return; }
      const id = tripKey(t.id || t.tripId);
      if (id) names[id] = cleanText(t.title);
    });
    return listTrips().filter(s => s.tripId !== cur).map(s => ({
      id: s.tripId,
      title: s.title || names[s.tripId] || '이전 여행',
      count: s.count,
      done: s.done,
      pct: s.pct,
    }));
  }

  /* ═══════════ HTML ═══════════ */
  function progressHTML(tripId) {
    const pg = progress(tripId);
    const key = esc(tripKey(tripId));
    return `<div class="pb-prog pb-pack-prog" id="pack-prog-${key}" data-total="${pg.total}" data-done="${pg.done}" data-pct="${pg.pct}">
        <div class="pb-prog-top"><b class="pb-prog-text" id="pack-prog-text">🧳 짐 싸기 ${pg.done} / ${pg.total}</b><span class="pb-prog-pct" id="pack-prog-pct">${pg.pct}%</span></div>
        <div class="pb-prog-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${pg.total}" aria-valuenow="${pg.done}" aria-label="짐 싸기 진행률 ${pg.pct}%"><i style="width:${pg.pct}%"></i></div>
      </div>`;
  }

  function itemRowHTML(it) {
    const id = esc(it.id);
    const done = !!it.done;
    const ow = ownerKey(it.owner);
    return `<li class="pb-pack-row${done ? ' is-done' : ''}" id="pack-item-${id}" data-id="${id}" data-cat="${esc(it.cat)}" data-owner="${esc(it.owner)}">
        <button type="button" class="pb-check${done ? ' on' : ''}" role="checkbox" aria-checked="${done}" data-pb-pack="toggle" data-id="${id}" id="pack-check-${id}" aria-label="${esc(it.text)} ${done ? '체크 해제' : '완료 체크'}">${done ? '✓' : ''}</button>
        <span class="pb-pack-text" id="pack-text-${id}">${esc(it.text)}</span>
        <span class="pb-owner pb-owner-${ow}">${esc(it.owner)}</span>
        <button type="button" class="pb-iconbtn pb-pack-del" data-pb-pack="del" data-id="${id}" id="pack-del-${id}" aria-label="${esc(it.text)} 삭제" title="삭제">✕</button>
      </li>`;
  }

  /* opts: { owner?: 'all'|'공통'|'승민'|'교영', trips?: [{id,title}], copySrc?: string,
             addCat?: cat, addOwner?: owner } */
  function renderHTML(tripId, opts) {
    const o = opts || {};
    const key = tripKey(tripId);
    const items = getItems(key);
    const pg = progress(key);
    const owner = (o.owner && (o.owner === 'all' || OWNERS.indexOf(o.owner) >= 0)) ? o.owner : 'all';
    const visible = items.filter(it => owner === 'all' || normalizeOwner(it.owner) === owner);
    const addCat = normalizeCat(o.addCat);
    const addOwner = normalizeOwner(o.addOwner);
    const sources = availableSources(key, o.trips);
    const copySrc = (o.copySrc && sources.some(s => s.id === o.copySrc)) ? o.copySrc : (sources[0] ? sources[0].id : '');

    const ownerCounts = { all: items.length };
    OWNERS.forEach(w => { ownerCounts[w] = items.filter(it => normalizeOwner(it.owner) === w).length; });
    const filterChips = [{ v: 'all', label: '전체', n: ownerCounts.all }].concat(OWNERS.map(w => ({ v: w, label: w, n: ownerCounts[w] })))
      .map(c => `<button type="button" class="pb-chip pb-pack-filter${owner === c.v ? ' is-on' : ''}" role="tab" aria-selected="${owner === c.v}" data-pb-pack="filter-owner" data-owner="${esc(c.v)}" id="pack-filter-${esc(c.v === 'all' ? 'all' : ownerKey(c.v))}">${esc(c.label)} <b>${c.n}</b></button>`).join('');

    const tplBtns = ['domestic', 'overseas'].map(t => {
      const meta = TEMPLATE_META[t];
      return `<button type="button" class="pb-btn pb-btn-sm pb-pack-tpl" data-pb-pack="tpl" data-type="${t}" id="pack-tpl-${t}">${meta.icon} ${esc(meta.label)} 기본 목록</button>`;
    }).join('');

    const copyPicker = sources.length
      ? `<div class="pb-pack-copy">
          <label class="pb-lbl" for="pack-copy-src">이전 여행에서 복사</label>
          <select class="pb-select" id="pack-copy-src" data-pb-pack="copy-src" name="copySrc" aria-label="이전 여행 목록 선택">
            ${sources.map(s => `<option value="${esc(s.id)}"${s.id === copySrc ? ' selected' : ''}>${esc(s.title)} (${s.count}개)</option>`).join('')}
          </select>
          <button type="button" class="pb-btn pb-btn-sm pb-btn-primary" data-pb-pack="copy" id="pack-copy-btn">복사</button>
        </div>`
      : `<p class="pb-hint pb-pack-copy-empty" id="pack-copy-empty">이전 여행에서 복사할 목록이 아직 없어요</p>`;

    let body = '';
    if (!items.length) {
      body = `<div class="pb-empty" id="pack-empty"><span class="pb-empty-ico" aria-hidden="true">🧳</span><div class="pb-empty-t">아직 짐 목록이 없어요</div><small class="pb-empty-sub">국내·해외 기본 목록을 넣거나 아래에서 직접 추가해 보세요</small></div>`;
    } else if (!visible.length) {
      body = `<div class="pb-empty" id="pack-empty"><span class="pb-empty-ico" aria-hidden="true">🧳</span><div class="pb-empty-t">${esc(owner)} 담당 항목이 없어요</div><small class="pb-empty-sub">「전체」로 돌아가 보거나 아래에서 추가해 보세요</small></div>`;
    } else {
      body = CATS.map(c => {
        const list = visible.filter(it => normalizeCat(it.cat) === c.v);
        if (!list.length) return '';
        const d = list.filter(x => x.done).length;
        return `<div class="pb-pack-cat" data-cat="${esc(c.v)}" id="pack-cat-${esc(c.v)}">
            <div class="pb-pack-cathead"><span class="pb-pack-cattitle"><span aria-hidden="true">${c.icon}</span> ${esc(c.v)}</span><small class="pb-pack-catmeta">${d} / ${list.length}</small></div>
            <ul class="pb-pack-list" role="list">${list.map(itemRowHTML).join('')}</ul>
          </div>`;
      }).join('');
    }

    const catOpts = CATS.map(c => `<option value="${esc(c.v)}"${c.v === addCat ? ' selected' : ''}>${c.icon} ${esc(c.v)}</option>`).join('');
    const ownerOpts = OWNERS.map(w => `<option value="${esc(w)}"${w === addOwner ? ' selected' : ''}>${esc(w)}</option>`).join('');

    return `<section class="pb-root pb-pack" id="pack-section" data-trip-id="${esc(key)}" data-owner-filter="${esc(owner)}" aria-label="여행 짐 싸기 공용 체크리스트">
      <div class="pb-sec-head">
        <h4 class="pb-sec-title">🧳 여행 짐 싸기</h4>
        <small class="pb-sec-sub">${pg.total ? `${pg.done} / ${pg.total} 완료` : '둘이 같이 체크해요'}</small>
      </div>
      ${progressHTML(key)}
      <div class="pb-pack-tpls" id="pack-tpls">${tplBtns}</div>
      ${copyPicker}
      <div class="pb-chips pb-pack-filters" role="tablist" aria-label="담당자 필터">${filterChips}</div>
      <div class="pb-pack-body" id="pack-body">${body}</div>
      <form class="pb-pack-add" data-pb-pack="add" id="pack-add-form" autocomplete="off">
        <input class="pb-input pb-pack-addtext" type="text" name="text" id="pack-add-text" maxlength="${MAX_TEXT}" placeholder="예: 충전기 · 세면도구" aria-label="짐 항목" required>
        <div class="pb-pack-addrow">
          <select class="pb-select" name="cat" id="pack-add-cat" aria-label="분류">${catOpts}</select>
          <select class="pb-select pb-pack-addowner" name="owner" id="pack-add-owner" aria-label="담당자">${ownerOpts}</select>
          <button type="submit" class="pb-btn pb-btn-sm pb-btn-primary pb-pack-addbtn" id="pack-add-btn">＋ 추가</button>
        </div>
      </form>
    </section>`;
  }

  /* ═══════════ 내보내기 / 가져오기 ═══════════ */
  function exportState(tripId) {
    const store = loadStore();
    if (tripId == null || tripId === '') {
      const trips = {};
      Object.keys(store.trips).forEach(k => { trips[k] = { title: store.trips[k].title, items: store.trips[k].items.map(x => Object.assign({}, x)) }; });
      return { v: 1, kind: 'ourlog_packing', exportedAt: nowISO(), trips };
    }
    const key = tripKey(tripId);
    const e = getEntry(store, key);
    return { v: 1, kind: 'ourlog_packing', tripId: key, tripTitle: e ? e.title : '', exportedAt: nowISO(), items: e ? e.items.map(x => Object.assign({}, x)) : [] };
  }
  function importState(data, opts) {
    const o = opts || {};
    let obj = data;
    if (typeof data === 'string') { try { obj = JSON.parse(data); } catch (e) { return { imported: 0, trips: [], error: 'invalid_json' }; } }
    if (!obj || typeof obj !== 'object') return { imported: 0, trips: [], error: 'invalid' };
    const merge = o.mode !== 'replace';
    const store = loadStore();
    let imported = 0;
    const touched = [];
    const put = (key, title, rawItems) => {
      if (!Array.isArray(rawItems)) return;
      const e = ensureEntry(store, key);
      if (title) e.title = cleanText(title);
      const items = [];
      rawItems.forEach(r => {
        const it = normalizeItem(r);
        if (!it || items.some(x => x.id === it.id)) return;
        items.push(it);
      });
      if (merge) {
        items.forEach(it => {
          if (e.items.some(x => x.id === it.id) || e.items.some(x => sameKey(x, it))) return;
          if (e.items.length >= MAX_ITEMS) return;
          e.items.push(Object.assign({}, it, { id: genId() }));
          imported++;
        });
      } else {
        e.items = items.slice(0, MAX_ITEMS);
        imported += e.items.length;
      }
      e.updatedAt = nowISO();
      if (touched.indexOf(key) < 0) touched.push(key);
    };
    if (obj.trips && typeof obj.trips === 'object' && !Array.isArray(obj.trips)) {
      Object.keys(obj.trips).forEach(k => { const t = obj.trips[k] || {}; put(tripKey(k), t.title, t.items); });
    } else if (Array.isArray(obj.items)) {
      put(tripKey(o.tripId != null ? o.tripId : (obj.tripId != null ? obj.tripId : 'default')), obj.tripTitle || obj.title, obj.items);
    } else {
      return { imported: 0, trips: [], error: 'invalid' };
    }
    writeStore(store);
    return { imported, trips: touched };
  }

  /* ═══════════ 화면 연결 (원하면 한 줄로) ═══════════
     el: 컨테이너 요소 · tripId: 여행 id · opts: { trips, onChange(action, payload), toast(msg, isErr) } */
  function mount(el, tripId, opts) {
    if (!el) return null;
    const o = opts || {};
    const key = tripKey(tripId);
    const state = { owner: 'all', copySrc: '', addCat: '기타', addOwner: '공통' };
    function render() {
      el.innerHTML = renderHTML(key, { owner: state.owner, copySrc: state.copySrc, trips: o.trips, addCat: state.addCat, addOwner: state.addOwner });
    }
    function notify(action, payload) { if (typeof o.onChange === 'function') { try { o.onChange(action, payload); } catch (e) { } } }
    function say(msg, isErr) { if (typeof o.toast === 'function') { try { o.toast(msg, !!isErr); } catch (e) { } } }
    function closestAct(target) {
      if (!target || typeof target.closest !== 'function') return null;
      const t = target.closest('[data-pb-pack]');
      if (!t) return null;
      if (typeof el.contains === 'function' && !el.contains(t)) return null;
      return t;
    }
    function onClick(e) {
      const t = closestAct(e && e.target);
      if (!t) return;
      const ds = t.dataset || {};
      const act = ds.pbPack;
      if (act === 'toggle') {
        const it = toggleItem(key, ds.id);
        if (!it) return;
        render(); notify('toggle', it);
      } else if (act === 'del') {
        const before = getItem(key, ds.id);
        if (!removeItem(key, ds.id)) return;
        render(); notify('remove', before || { id: ds.id });
      } else if (act === 'tpl') {
        const res = applyTemplate(key, ds.type);
        render();
        if (res.added === 0 && res.skipped > 0) say('이미 목록에 있는 항목이에요', false);
        else if (res.added > 0) say(`${res.added}개 항목을 넣었어요`, false);
        notify('template', res);
      } else if (act === 'copy') {
        const src = state.copySrc || (availableSources(key, o.trips)[0] || {}).id || '';
        if (!src) { say('복사할 이전 목록이 없어요', true); return; }
        const res = copyFromTrip(key, src);
        render();
        if (res.error) say('복사할 목록을 찾지 못했어요', true);
        else if (res.added) say(`이전 여행에서 ${res.added}개 항목을 복사했어요`, false);
        else say('이미 같은 항목이 모두 있어요', false);
        notify('copy', res);
      } else if (act === 'filter-owner') {
        const v = ds.owner;
        state.owner = (v === 'all' || OWNERS.indexOf(v) >= 0) ? v : 'all';
        render(); notify('filter', { owner: state.owner });
      }
    }
    function onChange(e) {
      const t = e && e.target;
      if (!t || !t.dataset) return;
      if (t.dataset.pbPack === 'copy-src') { state.copySrc = String(t.value || ''); return; }
      if (t.name === 'cat') state.addCat = normalizeCat(t.value);
      if (t.name === 'owner') state.addOwner = normalizeOwner(t.value);
    }
    function onSubmit(e) {
      const form = e && e.target;
      if (!form || !form.dataset || form.dataset.pbPack !== 'add') return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const els = form.elements || {};
      const get = n => (els[n] && els[n].value != null) ? String(els[n].value) : '';
      const text = get('text');
      const cat = normalizeCat(get('cat'));
      const owner = normalizeOwner(get('owner'));
      const it = addItem(key, { text, cat, owner });
      if (!it) { say('짐 항목 내용을 입력해 주세요', true); return; }
      state.addCat = cat; state.addOwner = owner;
      render();
      if (typeof el.querySelector === 'function') { try { const inp = el.querySelector('[name="text"]'); if (inp && inp.focus) inp.focus(); } catch (err) { } }
      notify('add', it);
    }
    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    el.addEventListener('submit', onSubmit);
    render();
    return {
      refresh: render,
      getState: () => Object.assign({}, state),
      destroy: () => { el.removeEventListener('click', onClick); el.removeEventListener('change', onChange); el.removeEventListener('submit', onSubmit); },
    };
  }

  window.OurLogPacking = {
    VERSION, STORE_KEY, MAX_TEXT, CATS, OWNERS, TEMPLATES, TEMPLATE_META,
    esc, normalizeCat, normalizeOwner, normalizeTemplateType, ownerKey,
    loadStore, getItems, getItem, getList, progress, ownerStats, listTrips, setTripMeta,
    addItem, updateItem, removeItem, toggleItem,
    applyTemplate, copyFromTrip, availableSources,
    progressHTML, renderHTML, mount,
    exportState, importState,
  };
})();
