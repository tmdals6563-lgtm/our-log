/* 우리, 기록 — 팩 B ② 🏨 예약 정보 전용 카드 모듈 (booking.js)
 *  · 확정 신규 기능(벤치마킹 선택 b) — 여행 하나(tripId)마다 숙소·항공·렌트·식당·티켓·기타 예약을 카드로 모은다.
 *  · 카드: 유형 배지 · 예약 이름 · 예약처 · 예약번호(1클릭 복사) · 이용일 · 취소 마감일 D-Day 배지(임박 강조) · 금액 · 예약 링크 · 메모.
 *  · 인라인 추가/수정(카드 안에서 바로) · 삭제(두 번 눌러 확인) · 저장은 이 기기 localStorage(`our_log_booking_v1`) 전용 · DB 쓰기 0 · 외부 요청 0.
 *  · date.js 와의 연결: 여행 상세 모달 안 컨테이너에 OurLogBooking.mount(el, tripId, { today, onChange, toast }) 한 줄이면 끝.
 *  · 다른 파일( date.js·date.css·index.html·sw.js 등)은 전혀 건드리지 않는 독립 모듈 · 모든 사용자 문자열은 esc() 로 이스케이프.
 *  · 스타일: 같은 폴더 pack-b.css (클래스 접두어 pb-, 토큰 --pb-* · 라이트/다크 대비 ≥ 4.5:1).
 */
(function () {
  'use strict';

  const VERSION = 'packB-1';
  const STORE_KEY = 'our_log_booking_v1';
  const MAX_ITEMS = 100;

  const TYPES = [
    { v: 'stay', label: '숙소', icon: '🏨' },
    { v: 'flight', label: '항공', icon: '✈️' },
    { v: 'car', label: '렌트', icon: '🚗' },
    { v: 'dining', label: '식당', icon: '🍽️' },
    { v: 'ticket', label: '티켓', icon: '🎫' },
    { v: 'other', label: '기타', icon: '📌' },
  ];
  const TYPE_VALUES = TYPES.map(t => t.v);

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function normalizeType(v) { const s = String(v == null ? '' : v).trim().toLowerCase(); return TYPE_VALUES.indexOf(s) >= 0 ? s : 'other'; }
  function typeInfo(v) { const t = normalizeType(v); return TYPES.find(x => x.v === t) || TYPES[TYPES.length - 1]; }
  function cleanText(v, max) {
    const s = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    const m = max || 80;
    return s.slice(0, m);
  }
  function genId() { return 'bk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function tripKey(tripId) { const s = String(tripId == null ? '' : tripId).trim(); return s || 'default'; }
  function nowISO() { try { return new Date().toISOString(); } catch (e) { return ''; } }

  /* ═══════════ 날짜 도우미 (KST 'YYYY-MM-DD' 문자열 기준 · 시간대 영향 없음) ═══════════ */
  function parseYMD(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v).trim());
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const ms = Date.UTC(y, mo - 1, d);
    const dt = new Date(ms);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return { y, m: mo, d, ms, ymd: `${m[1]}-${m[2]}-${m[3]}` };
  }
  function dateOnly(v) { const p = parseYMD(v); return p ? p.ymd : ''; }
  function todayKST() { try { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); } catch (e) { return ''; } }
  function diffDays(fromYmd, toYmd) {
    const a = parseYMD(fromYmd), b = parseYMD(toYmd);
    if (!a || !b) return null;
    return Math.round((b.ms - a.ms) / 86400000);
  }
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  function fmtDate(v, withYear) {
    const p = parseYMD(v);
    if (!p) return '';
    const wd = WD[new Date(p.ms).getUTCDay()];
    return (withYear ? `${p.y}.` : '') + `${p.m}.${p.d}(${wd})`;
  }
  function fmtWon(n) { const v = Number(n); return (isFinite(v) && v > 0) ? Math.round(v).toLocaleString('ko-KR') + '원' : ''; }
  function safeUrl(v) {
    let s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s.slice(0, 500);
    if (/^\/\//.test(s)) return ('https:' + s).slice(0, 500);
    /* 도메인처럼 보이면 https:// 를 붙인다 (javascript: 등 다른 스킴은 거부) */
    if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(s)) return ('https://' + s).slice(0, 500);
    return '';
  }

  /* ═══════════ 취소 마감 D-Day ═══════════
     days: 오늘 기준 남은 일수(음수 = 지남) · level: urgent(≤3일·오늘) | soon(4~7일) | normal(8일+) | past(지남) */
  function ddayOf(cancelBy, today) {
    const c = parseYMD(cancelBy);
    if (!c) return null;
    const t = dateOnly(today) || todayKST();
    if (!t) return null;
    const days = diffDays(t, c.ymd);
    if (days == null) return null;
    if (days < 0) return { days, label: '마감 지남', level: 'past', urgent: false, text: '⏰ 취소 마감 지남' };
    if (days === 0) return { days, label: '오늘 마감', level: 'urgent', urgent: true, text: '⏰ 오늘 취소 마감' };
    if (days <= 3) return { days, label: `D-${days}`, level: 'urgent', urgent: true, text: `⏰ 취소 마감 D-${days}` };
    if (days <= 7) return { days, label: `D-${days}`, level: 'soon', urgent: false, text: `⏰ 취소 마감 D-${days}` };
    return { days, label: `D-${days}`, level: 'normal', urgent: false, text: `⏰ 취소 마감 D-${days}` };
  }
  function badgeHTML(cancelBy, today) {
    const dd = ddayOf(cancelBy, today);
    if (!dd) return '';
    return `<span class="pb-dday pb-dday-${dd.level}" data-level="${dd.level}" data-days="${dd.days}" aria-label="취소 마감 ${esc(dd.label)}"><b class="pb-dday-txt">${esc(dd.text)}</b></span>`;
  }

  /* ═══════════ localStorage 저장소 ═══════════ */
  function ls() { try { return (typeof localStorage !== 'undefined' && localStorage) ? localStorage : null; } catch (e) { return null; } }
  function emptyStore() { return { v: 1, trips: {} }; }
  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = normalizeType(raw.type);
    const bookingNo = cleanText(raw.bookingNo, 60);
    let title = cleanText(raw.title, 80);
    if (!title) title = bookingNo || typeInfo(type).label;
    const amountNum = Number(raw.amount);
    return {
      id: String(raw.id || '').trim().slice(0, 60) || genId(),
      type,
      title,
      vendor: cleanText(raw.vendor, 60),
      bookingNo,
      startDate: dateOnly(raw.startDate),
      endDate: dateOnly(raw.endDate),
      cancelBy: dateOnly(raw.cancelBy),
      url: safeUrl(raw.url),
      amount: (isFinite(amountNum) && amountNum > 0) ? Math.min(999999999, Math.round(amountNum)) : 0,
      memo: cleanText(raw.memo, 200),
      createdAt: raw.createdAt ? String(raw.createdAt) : '',
      updatedAt: raw.updatedAt ? String(raw.updatedAt) : '',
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
    return { id: key, title: cleanText(raw && raw.title, 80), items: items.slice(0, MAX_ITEMS), updatedAt: raw && raw.updatedAt ? String(raw.updatedAt) : '' };
  }
  function loadStore() {
    const s = ls();
    if (!s) return emptyStore();
    let o = null;
    try { o = JSON.parse(s.getItem(STORE_KEY) || 'null'); } catch (e) { o = null; }
    if (!o || typeof o !== 'object' || !o.trips || typeof o.trips !== 'object') return emptyStore();
    const out = emptyStore();
    Object.keys(o.trips).forEach(k => { const key = tripKey(k); out.trips[key] = normalizeTripEntry(o.trips[key], key); });
    return out;
  }
  function writeStore(store) {
    const s = ls();
    if (!s) return false;
    try { s.setItem(STORE_KEY, JSON.stringify(store)); return true; } catch (e) { return false; }
  }
  function ensureEntry(store, tripId) {
    const key = tripKey(tripId);
    if (!store.trips[key]) store.trips[key] = { id: key, title: '', items: [], updatedAt: '' };
    return store.trips[key];
  }

  /* ═══════════ 조회 (취소 마감 임박 → 이용일 → 등록순) ═══════════ */
  function sortItems(items, today) {
    const t = dateOnly(today) || todayKST();
    const rank = it => {
      if (it.cancelBy) return 0;
      if (it.startDate) return 1;
      return 2;
    };
    const dayNum = (d) => { const p = parseYMD(d); return p ? p.ms : Number.MAX_SAFE_INTEGER; };
    return items.map((it, i) => ({ it, i })).sort((A, B) => {
      const a = A.it, b = B.it;
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 0) {
        const da = diffDays(t, a.cancelBy), db = diffDays(t, b.cancelBy);
        /* 취소 마감이 남아 있는 것 먼저(곧 마감 순), 지난 것은 뒤로 */
        const pa = (da != null && da < 0) ? 1 : 0, pb = (db != null && db < 0) ? 1 : 0;
        if (pa !== pb) return pa - pb;
        if (da !== db) return da - db;
      }
      if (ra <= 1) {
        const sa = dayNum(a.startDate), sb = dayNum(b.startDate);
        if (sa !== sb) return sa - sb;
      }
      return A.i - B.i;
    }).map(x => x.it);
  }
  function getItems(tripId, today) {
    const store = loadStore();
    const e = store.trips[tripKey(tripId)];
    if (!e) return [];
    return sortItems(e.items.map(x => Object.assign({}, x)), today);
  }
  function getItem(tripId, itemId) {
    const id = String(itemId || '');
    const store = loadStore();
    const e = store.trips[tripKey(tripId)];
    const it = e ? e.items.find(x => x.id === id) : null;
    return it ? Object.assign({}, it) : null;
  }
  /* 취소 마감이 임박(≤3일·오늘)한 예약 — 알림/배지 연결용 */
  function urgentItems(tripId, today) {
    const t = dateOnly(today) || todayKST();
    return getItems(tripId, t).map(it => ({ item: it, dday: ddayOf(it.cancelBy, t) })).filter(x => x.dday && x.dday.urgent);
  }

  /* ═══════════ 변경 ═══════════ */
  function addItem(tripId, data) {
    if (!data || typeof data !== 'object') return null;
    if (!cleanText(data.title, 80) && !cleanText(data.bookingNo, 60) && !cleanText(data.type, 20)) return null;
    const d = data;
    const store = loadStore();
    const e = ensureEntry(store, tripId);
    if (e.items.length >= MAX_ITEMS) return null;
    const now = nowISO();
    const it = normalizeItem({
      id: genId(), type: d.type, title: d.title, vendor: d.vendor, bookingNo: d.bookingNo,
      startDate: d.startDate, endDate: d.endDate, cancelBy: d.cancelBy, url: d.url, amount: d.amount, memo: d.memo,
      createdAt: now, updatedAt: now,
    });
    if (!it) return null;
    e.items.push(it);
    e.updatedAt = now;
    if (!writeStore(store)) return null;
    return Object.assign({}, it);
  }
  function updateItem(tripId, itemId, patch) {
    const id = String(itemId || '');
    const store = loadStore();
    const e = store.trips[tripKey(tripId)];
    if (!e) return null;
    const idx = e.items.findIndex(x => x.id === id);
    if (idx < 0) return null;
    const cur = e.items[idx];
    const p = patch || {};
    const merged = Object.assign({}, cur);
    ['type', 'title', 'vendor', 'bookingNo', 'startDate', 'endDate', 'cancelBy', 'url', 'amount', 'memo'].forEach(k => {
      if (p[k] !== undefined && p[k] !== null) merged[k] = p[k];
    });
    merged.id = cur.id; merged.createdAt = cur.createdAt; merged.updatedAt = nowISO();
    const next = normalizeItem(merged);
    if (!next) return null;
    /* 제목을 비우면 예전 제목 유지 */
    if (!cleanText(p.title, 80) && cleanText(cur.title, 80) && p.title !== undefined) next.title = cur.title;
    e.items[idx] = next;
    e.updatedAt = merged.updatedAt;
    writeStore(store);
    return Object.assign({}, next);
  }
  function removeItem(tripId, itemId) {
    const id = String(itemId || '');
    const store = loadStore();
    const e = store.trips[tripKey(tripId)];
    if (!e) return false;
    const idx = e.items.findIndex(x => x.id === id);
    if (idx < 0) return false;
    e.items.splice(idx, 1);
    e.updatedAt = nowISO();
    writeStore(store);
    return true;
  }

  /* 기존 숙소·예약(__sub__ kind:'stay' 등)을 예약 카드 입력값으로 옮기는 도우미
     stay = { title, place, stayType, checkIn, checkOut, bookingNo, url, bookingUrl, amount, memo, cancelBy } → addItem(data) */
  function fromLegacyStay(stay) {
    const s = stay || {};
    const amt = Number(s.amount);
    return {
      type: 'stay',
      title: cleanText(s.title || s.place, 80),
      vendor: cleanText(s.stayType || s.vendor, 60),
      bookingNo: cleanText(s.bookingNo, 60),
      startDate: dateOnly(s.checkIn), endDate: dateOnly(s.checkOut), cancelBy: dateOnly(s.cancelBy),
      url: safeUrl(s.url || s.bookingUrl),
      amount: (isFinite(amt) && amt > 0) ? Math.min(999999999, Math.round(amt)) : 0,
      memo: cleanText(s.memo, 200),
    };
  }

  /* 예약번호 1클릭 복사 — navigator.clipboard 우선, 실패하면 textarea+execCommand 폴백 · 없으면 false */
  function copyText(text) {
    const s = String(text == null ? '' : text);
    if (!s) return Promise.resolve(false);
    const fallback = () => {
      try {
        if (typeof document === 'undefined' || !document.createElement || !document.body) return false;
        const ta = document.createElement('textarea');
        ta.value = s; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return !!ok;
      } catch (e) { return false; }
    };
    return new Promise(resolve => {
      try {
        const nav = (typeof navigator !== 'undefined') ? navigator : null;
        if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
          nav.clipboard.writeText(s).then(() => resolve(true), () => resolve(fallback()));
          return;
        }
      } catch (e) { }
      resolve(fallback());
    });
  }

  /* ═══════════ HTML ═══════════ */
  function typeOptionsHTML(selected) {
    return TYPES.map(t => `<option value="${t.v}"${t.v === normalizeType(selected) ? ' selected' : ''}>${t.icon} ${esc(t.label)}</option>`).join('');
  }
  function formHTML(item, isNew, opts) {
    const o = opts || {};
    const v = item || {};
    const err = o.formError ? `<p class="pb-form-err" role="alert" id="book-form-err">${esc(o.formError)}</p>` : '';
    const act = isNew ? 'add-form' : 'edit-form';
    return `<form class="pb-book-form" data-pb-book="${act}" data-id="${esc(isNew ? '' : (v.id || ''))}" id="book-${isNew ? 'add' : 'edit'}-form" autocomplete="off" novalidate>
        ${err}
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-type">유형</label>
          <select class="pb-select" name="type" id="book-f-type">${typeOptionsHTML(v.type || 'stay')}</select>
        </div>
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-title">예약 이름 <span class="pb-req">*</span></label>
          <input class="pb-input" type="text" name="title" id="book-f-title" maxlength="80" placeholder="예: 강화 877 스테이 · KE123 · 금문도" value="${esc(v.title || '')}" required>
        </div>
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-vendor">예약처 · 업체 <small>(선택)</small></label>
          <input class="pb-input" type="text" name="vendor" id="book-f-vendor" maxlength="60" placeholder="예: 야놀자 · 대한항공" value="${esc(v.vendor || '')}">
        </div>
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-no">예약번호 <small>(선택)</small></label>
          <input class="pb-input" type="text" name="bookingNo" id="book-f-no" maxlength="60" placeholder="예: 12345678" value="${esc(v.bookingNo || '')}" autocapitalize="characters" spellcheck="false">
        </div>
        <div class="pb-form-grid3">
          <div class="pb-form-row">
            <label class="pb-lbl" for="book-f-start">시작일 <small>(체크인·출발)</small></label>
            <input class="pb-input" type="date" name="startDate" id="book-f-start" value="${esc(v.startDate || '')}">
          </div>
          <div class="pb-form-row">
            <label class="pb-lbl" for="book-f-end">종료일 <small>(체크아웃·복귀)</small></label>
            <input class="pb-input" type="date" name="endDate" id="book-f-end" value="${esc(v.endDate || '')}">
          </div>
          <div class="pb-form-row">
            <label class="pb-lbl" for="book-f-cancel">취소 마감일</label>
            <input class="pb-input" type="date" name="cancelBy" id="book-f-cancel" value="${esc(v.cancelBy || '')}">
          </div>
        </div>
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-url">예약 링크 <small>(선택)</small></label>
          <input class="pb-input" type="text" inputmode="url" name="url" id="book-f-url" maxlength="500" placeholder="https://…" value="${esc(v.url || '')}" spellcheck="false">
        </div>
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-amount">금액 <small>(선택)</small></label>
          <input class="pb-input" type="number" inputmode="numeric" name="amount" id="book-f-amount" min="0" step="1000" placeholder="예: 120000" value="${v.amount ? esc(v.amount) : ''}">
        </div>
        <div class="pb-form-row">
          <label class="pb-lbl" for="book-f-memo">메모 <small>(선택)</small></label>
          <input class="pb-input" type="text" name="memo" id="book-f-memo" maxlength="200" placeholder="예: 바비큐 그릴 포함 · 2시 이전 체크인" value="${esc(v.memo || '')}">
        </div>
        <div class="pb-form-actions">
          <button type="submit" class="pb-btn pb-btn-sm pb-btn-primary" id="book-save-btn">${isNew ? '추가' : '저장'}</button>
          <button type="button" class="pb-btn pb-btn-sm" data-pb-book="cancel" id="book-cancel-btn">취소</button>
        </div>
      </form>`;
  }

  function cardHTML(it, opts) {
    const o = opts || {};
    const today = o.today;
    const id = esc(it.id);
    const ti = typeInfo(it.type);
    const dd = ddayOf(it.cancelBy, today);
    const cls = ['pb-book-card', 'pb-book-' + ti.v];
    if (dd && dd.urgent) cls.push('is-urgent');
    if (dd && dd.level === 'past') cls.push('is-past');
    if (o.delId && o.delId === it.id) cls.push('is-confirming');

    const dateBits = [];
    if (it.startDate || it.endDate) {
      const s = it.startDate ? fmtDate(it.startDate, false) : '';
      const e = it.endDate ? fmtDate(it.endDate, false) : '';
      let nights = '';
      if (it.startDate && it.endDate) { const n = diffDays(it.startDate, it.endDate); if (n != null && n > 0) nights = ` · ${n}박 ${n + 1}일`; }
      dateBits.push(`🗓️ ${esc(s || '?')}${e ? ' ~ ' + esc(e) : ''}${esc(nights)}`);
    }
    if (it.vendor) dateBits.push(`🏷️ ${esc(it.vendor)}`);
    const amountTxt = it.amount ? `<span class="pb-book-amt" id="book-amt-${id}">💸 ${esc(fmtWon(it.amount))}</span>` : '';
    const urlHtml = it.url ? `<a class="pb-book-link" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" id="book-link-${id}">예약 링크 열기 ↗</a>` : '';
    const noHtml = it.bookingNo
      ? `<div class="pb-book-no" id="book-norow-${id}">
          <span class="pb-book-nolbl">예약번호</span>
          <code class="pb-book-nocode" id="book-no-${id}">${esc(it.bookingNo)}</code>
          <button type="button" class="pb-copybtn" data-pb-book="copy" data-id="${id}" data-copy="${esc(it.bookingNo)}" id="book-copy-${id}" aria-label="예약번호 ${esc(it.bookingNo)} 복사">복사</button>
        </div>`
      : '';
    const memoHtml = it.memo ? `<p class="pb-book-memo" id="book-memo-${id}">${esc(it.memo)}</p>` : '';
    const confirmHtml = (o.delId && o.delId === it.id)
      ? `<div class="pb-book-confirm" role="alertdialog" aria-label="예약 삭제 확인">
          <span class="pb-book-confirmtxt">이 예약을 삭제할까요?</span>
          <button type="button" class="pb-btn pb-btn-sm pb-btn-danger" data-pb-book="del-confirm" data-id="${id}" id="book-del-confirm-${id}">삭제</button>
          <button type="button" class="pb-btn pb-btn-sm" data-pb-book="del-cancel" data-id="${id}" id="book-del-cancel-${id}">취소</button>
        </div>`
      : '';

    return `<article class="${cls.join(' ')}" id="book-card-${id}" data-id="${id}" data-type="${ti.v}" data-cancel-level="${dd ? dd.level : ''}">
        <div class="pb-book-top">
          <span class="pb-book-type"><span aria-hidden="true">${ti.icon}</span> ${esc(ti.label)}</span>
          ${badgeHTML(it.cancelBy, today)}
          <span class="pb-spacer" aria-hidden="true"></span>
          <button type="button" class="pb-iconbtn" data-pb-book="edit" data-id="${id}" id="book-edit-${id}" aria-label="${esc(it.title)} 예약 수정" title="수정">✏️</button>
          <button type="button" class="pb-iconbtn" data-pb-book="del" data-id="${id}" id="book-del-${id}" aria-label="${esc(it.title)} 예약 삭제" title="삭제">🗑️</button>
        </div>
        <div class="pb-book-title" id="book-title-${id}">${esc(it.title)}</div>
        ${dateBits.length ? `<div class="pb-book-meta" id="book-meta-${id}">${dateBits.map(x => `<span>${x}</span>`).join('')}${amountTxt}</div>` : (amountTxt ? `<div class="pb-book-meta">${amountTxt}</div>` : '')}
        ${noHtml}
        ${memoHtml}
        ${urlHtml ? `<div class="pb-book-links">${urlHtml}</div>` : ''}
        ${confirmHtml}
      </article>`;
  }

  /* opts: { today?: 'YYYY-MM-DD', editingId?: string, adding?: boolean, delId?: string,
             formError?: string, draft?: {…추가 폼 기본값} } */
  function renderHTML(tripId, opts) {
    const o = opts || {};
    const key = tripKey(tripId);
    const today = dateOnly(o.today) || todayKST();
    const items = getItems(key, today);
    const editingId = String(o.editingId || '');
    const adding = !!o.adding;
    const delId = String(o.delId || '');
    const draft = (o.draft && typeof o.draft === 'object') ? o.draft : {};

    const addForm = adding ? `<div class="pb-book-addwrap" id="book-add-wrap">${formHTML(Object.assign({ type: 'stay' }, draft), true, { formError: o.formError })}</div>` : '';
    const addBtn = adding ? '' : `<button type="button" class="pb-btn pb-btn-sm pb-btn-primary pb-book-addbtn" data-pb-book="add-open" id="book-add-open">＋ 예약 추가</button>`;

    let body;
    if (!items.length && !adding) {
      body = `<div class="pb-empty" id="book-empty"><span class="pb-empty-ico" aria-hidden="true">🏨</span><div class="pb-empty-t">아직 등록한 예약이 없어요</div><small class="pb-empty-sub">숙소·항공·렌트·식당·티켓의 예약번호와 취소 마감일을 한곳에 모아 두세요</small></div>`;
    } else {
      body = items.map(it => (editingId && editingId === it.id)
        ? `<article class="pb-book-card pb-book-${typeInfo(it.type).v} is-editing" id="book-card-${esc(it.id)}" data-id="${esc(it.id)}" data-type="${it.type}"><div class="pb-book-editwrap">${formHTML(it, false, { formError: o.formError })}</div></article>`
        : cardHTML(it, { today, delId })).join('');
    }

    return `<section class="pb-root pb-book" id="book-section" data-trip-id="${esc(key)}" data-today="${esc(today)}" aria-label="예약 정보 전용 카드">
      <div class="pb-sec-head">
        <h4 class="pb-sec-title">🏨 예약 정보</h4>
        <small class="pb-sec-sub">${items.length ? `${items.length}개 예약 · 취소 마감 임박순` : '예약번호 · 취소 마감일을 한곳에'}</small>
      </div>
      ${addForm}
      <div class="pb-book-list" id="book-list">${body}</div>
      <div class="pb-book-foot">${addBtn}</div>
    </section>`;
  }

  /* ═══════════ 내보내기 / 가져오기 ═══════════ */
  function exportState(tripId) {
    const store = loadStore();
    if (tripId == null || tripId === '') {
      const trips = {};
      Object.keys(store.trips).forEach(k => { trips[k] = { title: store.trips[k].title, items: store.trips[k].items.map(x => Object.assign({}, x)) }; });
      return { v: 1, kind: 'ourlog_booking', exportedAt: nowISO(), trips };
    }
    const key = tripKey(tripId);
    const e = store.trips[key];
    return { v: 1, kind: 'ourlog_booking', tripId: key, tripTitle: e ? e.title : '', exportedAt: nowISO(), items: e ? e.items.map(x => Object.assign({}, x)) : [] };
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
      if (title) e.title = cleanText(title, 80);
      const items = [];
      rawItems.forEach(r => {
        const it = normalizeItem(r);
        if (!it || items.some(x => x.id === it.id)) return;
        items.push(it);
      });
      if (merge) {
        items.forEach(it => {
          if (e.items.some(x => x.id === it.id)) return;
          if (e.items.length >= MAX_ITEMS) return;
          if (e.items.some(x => x.type === it.type && x.title === it.title && x.bookingNo && it.bookingNo && x.bookingNo === it.bookingNo)) return;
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
     el: 컨테이너 · tripId: 여행 id · opts: { today, onChange(action, payload), toast(msg, isErr), onCopy(ok, text) } */
  function mount(el, tripId, opts) {
    if (!el) return null;
    const o = opts || {};
    const key = tripKey(tripId);
    const state = { adding: false, editingId: '', delId: '', formError: '', draft: null };
    function today() { return dateOnly(o.today) || todayKST(); }
    function render() {
      el.innerHTML = renderHTML(key, {
        today: today(), adding: state.adding, editingId: state.editingId, delId: state.delId,
        formError: state.formError, draft: state.draft || undefined,
      });
    }
    function notify(action, payload) { if (typeof o.onChange === 'function') { try { o.onChange(action, payload); } catch (e) { } } }
    function say(msg, isErr) { if (typeof o.toast === 'function') { try { o.toast(msg, !!isErr); } catch (e) { } } }
    function closestAct(target) {
      if (!target || typeof target.closest !== 'function') return null;
      const t = target.closest('[data-pb-book]');
      if (!t) return null;
      if (typeof el.contains === 'function' && !el.contains(t)) return null;
      return t;
    }
    function readForm(form) {
      const els = (form && form.elements) || {};
      const get = n => (els[n] && els[n].value != null) ? String(els[n].value) : '';
      return {
        type: normalizeType(get('type')), title: get('title'), vendor: get('vendor'), bookingNo: get('bookingNo'),
        startDate: get('startDate'), endDate: get('endDate'), cancelBy: get('cancelBy'), url: get('url'),
        amount: get('amount'), memo: get('memo'),
      };
    }
    function onClick(e) {
      const t = closestAct(e && e.target);
      if (!t) return;
      const ds = t.dataset || {};
      const act = ds.pbBook;
      if (act === 'add-open') {
        state.adding = true; state.editingId = ''; state.delId = ''; state.formError = ''; state.draft = null;
        render(); notify('add-open', {});
      } else if (act === 'edit') {
        state.adding = false; state.editingId = String(ds.id || ''); state.delId = ''; state.formError = '';
        render(); notify('edit-open', { id: state.editingId });
      } else if (act === 'cancel') {
        state.adding = false; state.editingId = ''; state.formError = ''; state.draft = null;
        render();
      } else if (act === 'del') {
        state.delId = String(ds.id || ''); state.formError = ''; render();
      } else if (act === 'del-cancel') {
        state.delId = ''; render();
      } else if (act === 'del-confirm') {
        const id = String(ds.id || '');
        const before = getItem(key, id);
        if (removeItem(key, id)) { state.delId = ''; render(); say('예약을 삭제했어요', false); notify('remove', before); }
      } else if (act === 'copy') {
        const item = getItem(key, ds.id);
        const text = item && item.bookingNo ? item.bookingNo : String(ds.copy || '');
        if (!text) return;
        copyText(text).then(ok => {
          if (t && t.classList) { t.classList.toggle('is-copied', !!ok); }
          if (t) t.textContent = ok ? '복사됨 ✓' : '복사 실패';
          say(ok ? '예약번호를 복사했어요' : '예약번호를 복사하지 못했어요', !ok);
          if (typeof o.onCopy === 'function') { try { o.onCopy(!!ok, text); } catch (err) { } }
          notify('copy', { id: ds.id, ok: !!ok, text });
        });
      }
    }
    function onSubmit(e) {
      const form = e && e.target;
      if (!form || !form.dataset) return;
      const kind = form.dataset.pbBook;
      if (kind !== 'add-form' && kind !== 'edit-form') return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const vals = readForm(form);
      if (!cleanText(vals.title, 80)) {
        state.formError = '예약 이름을 입력해 주세요'; state.draft = vals; if (kind === 'edit-form') state.editingId = String(form.dataset.id || ''); else state.adding = true;
        render(); say('예약 이름을 입력해 주세요', true);
        if (typeof el.querySelector === 'function') { try { const inp = el.querySelector('[name="title"]'); if (inp && inp.focus) inp.focus(); } catch (err) { } }
        return;
      }
      if (kind === 'add-form') {
        const it = addItem(key, vals);
        if (!it) { state.formError = '예약을 저장하지 못했어요'; state.draft = vals; render(); return; }
        state.adding = false; state.draft = null; state.formError = '';
        render(); say('예약을 추가했어요', false); notify('add', it);
      } else {
        const id = String(form.dataset.id || '');
        const it = updateItem(key, id, vals);
        if (!it) { state.formError = '예약을 저장하지 못했어요'; render(); return; }
        state.editingId = ''; state.formError = '';
        render(); say('예약을 저장했어요', false); notify('update', it);
      }
    }
    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    render();
    return {
      refresh: render,
      getState: () => Object.assign({}, state),
      destroy: () => { el.removeEventListener('click', onClick); el.removeEventListener('submit', onSubmit); },
    };
  }

  window.OurLogBooking = {
    VERSION, STORE_KEY, MAX_ITEMS, TYPES,
    esc, normalizeType, typeInfo, parseYMD, dateOnly, todayKST, diffDays, fmtDate, fmtWon, safeUrl,
    ddayOf, badgeHTML, loadStore, getItems, getItem, urgentItems, fromLegacyStay,
    addItem, updateItem, removeItem, copyText,
    renderHTML, mount, exportState, importState,
  };
})();
