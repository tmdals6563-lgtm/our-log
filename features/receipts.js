/* 우리, 기록 — 팩 B ③ ⑩ 영수증 · 티켓 · 바우처 사진 자동 분류 모듈 (receipts.js)
 *  · 확정 신규 기능(벤치마킹 선택 ⑩) — 공유/업로드한 사진의 파일명·제목·메모·태그에 한·영 키워드로
 *    '영수증 · 티켓 · 바우처' 를 자동 분류하고, 사용자가 눌러서 분류를 직접 바꿀 수 있다(수동 토글).
 *  · 저장: 이 기기 localStorage(`our_log_receipts_v1` → { v:1, overrides:{ [photoId]: 'receipt'|'ticket'|'voucher'|'none' } }) · DB 쓰기 0 · 외부 요청 0.
 *  · 사진 파일·원본은 읽지 않는다(파일 이름·제목·메모·태그 문자열만).
 *  · date.js 와의 연결: 사진 목록 컨테이너에 OurLogReceipts.mount(el, photos, { tab, thumb, onOpen, onToggle }) 한 줄.
 *    photos 항목: { id, filename, title, memo, tags, date } (id 는 기존 사진 파이프라인의 photo id — 썸네일은 data-photo 로 채운다).
 *  · 다른 파일( date.js·date.css·index.html·sw.js 등)은 전혀 건드리지 않는 독립 모듈 · 모든 사용자 문자열은 esc() 로 이스케이프.
 *  · 스타일: 같은 폴더 pack-b.css (클래스 접두어 pb-, 토큰 --pb-* · 라이트/다크 대비 ≥ 4.5:1).
 */
(function () {
  'use strict';

  const VERSION = 'packB-1';
  const STORE_KEY = 'our_log_receipts_v1';
  const VALID = ['receipt', 'ticket', 'voucher'];
  const OVERRIDE_VALUES = ['receipt', 'ticket', 'voucher', 'none'];

  const CATS = [
    { v: 'receipt', label: '영수증', icon: '🧾' },
    { v: 'ticket', label: '티켓', icon: '🎫' },
    { v: 'voucher', label: '바우처', icon: '🎟️' },
  ];
  const NO_CAT = { v: '', label: '분류 없음', icon: '📄' };
  const TABS = [
    { v: 'all', label: '전체', icon: '🗂️' },
    { v: 'receipt', label: '영수증', icon: '🧾' },
    { v: 'ticket', label: '티켓', icon: '🎫' },
    { v: 'voucher', label: '바우처', icon: '🎟️' },
  ];
  function catInfo(cat) { return CATS.find(c => c.v === cat) || NO_CAT; }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function nowISO() { try { return new Date().toISOString(); } catch (e) { return ''; } }

  /* ═══════════ 키워드 사전 (한·영) — w: 강한 단어 3 · 보통 2 · 약함 1 ═══════════ */
  const KEYWORDS = {
    receipt: [
      { kw: '영수증', w: 3 }, { kw: '계산서', w: 3 }, { kw: '세금계산서', w: 3 }, { kw: '현금영수증', w: 3 },
      { kw: '매출전표', w: 2 }, { kw: '카드전표', w: 2 }, { kw: '결제내역', w: 2 }, { kw: '거래명세서', w: 2 }, { kw: '결제완료', w: 2 },
      { kw: '승인내역', w: 1 }, { kw: '결제', w: 1 }, { kw: '구매내역', w: 1 }, { kw: '구입내역', w: 1 }, { kw: '소득공제', w: 1 },
      { kw: 'receipt', w: 3 }, { kw: 'invoice', w: 3 }, { kw: 'tax invoice', w: 3 },
      { kw: 'bill', w: 2 }, { kw: 'payment', w: 2 }, { kw: 'purchase', w: 2 },
      { kw: 'paid', w: 1 }, { kw: 'transaction', w: 1 }, { kw: 'expense', w: 1 },
    ],
    ticket: [
      { kw: '티켓', w: 3 }, { kw: '전자티켓', w: 3 }, { kw: '승차권', w: 3 }, { kw: '탑승권', w: 3 }, { kw: '항공권', w: 3 },
      { kw: '보딩패스', w: 3 }, { kw: '영화표', w: 3 }, { kw: '입장권', w: 3 }, { kw: '예매확인', w: 3 }, { kw: '예매번호', w: 3 },
      { kw: 'e-티켓', w: 3 }, { kw: '이티켓', w: 3 },
      { kw: '예매', w: 2 }, { kw: '관람권', w: 2 }, { kw: '좌석', w: 2 }, { kw: '상영', w: 2 }, { kw: '발권', w: 2 }, { kw: '탑승', w: 2 },
      { kw: '열차', w: 2 }, { kw: '기차', w: 2 }, { kw: '고속버스', w: 2 }, { kw: '시외버스', w: 2 }, { kw: '공연', w: 2 }, { kw: '영화', w: 2 },
      { kw: 'ktx', w: 2 }, { kw: 'srt', w: 2 },
      { kw: '입장', w: 1 }, { kw: '놀이공원', w: 1 },
      { kw: 'ticket', w: 3 }, { kw: 'e-ticket', w: 3 }, { kw: 'eticket', w: 3 }, { kw: 'boarding pass', w: 3 }, { kw: 'admission', w: 3 },
      { kw: 'boarding', w: 2 }, { kw: 'cinema', w: 2 }, { kw: 'movie', w: 2 }, { kw: 'concert', w: 2 }, { kw: 'show', w: 2 },
      { kw: 'flight', w: 2 }, { kw: 'airline', w: 2 }, { kw: 'train', w: 2 }, { kw: 'rail', w: 2 },
      { kw: 'seat', w: 1 },
    ],
    voucher: [
      { kw: '바우처', w: 3 }, { kw: '이용권', w: 3 }, { kw: '교환권', w: 3 }, { kw: '상품권', w: 3 }, { kw: '숙박권', w: 3 },
      { kw: '호텔', w: 3 }, { kw: '리조트', w: 3 }, { kw: '펜션', w: 3 }, { kw: '숙박예약', w: 3 },
      { kw: '숙소', w: 2 }, { kw: '체크인', w: 2 }, { kw: '체크아웃', w: 2 }, { kw: '조식', w: 2 }, { kw: '게스트하우스', w: 2 }, { kw: '객실', w: 2 }, { kw: '예약확인서', w: 2 },
      { kw: '모텔', w: 1 }, { kw: '풀빌라', w: 1 }, { kw: '글램핑', w: 1 }, { kw: '캠핑장', w: 1 }, { kw: '이용안내', w: 1 },
      { kw: 'voucher', w: 3 }, { kw: 'coupon', w: 3 }, { kw: 'gift card', w: 3 }, { kw: 'gift certificate', w: 3 },
      { kw: 'hotel', w: 3 }, { kw: 'resort', w: 3 }, { kw: 'airbnb', w: 3 },
      { kw: 'booking', w: 2 }, { kw: 'reservation', w: 2 }, { kw: 'accommodation', w: 2 }, { kw: 'guesthouse', w: 2 }, { kw: 'pension', w: 2 }, { kw: 'spa', w: 2 },
      { kw: 'stay', w: 1 }, { kw: 'room', w: 1 }, { kw: 'check-in', w: 1 }, { kw: 'checkin', w: 1 }, { kw: 'check-out', w: 1 }, { kw: 'checkout', w: 1 },
    ],
  };

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[_\-.,()[\]{}#:/\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function isAsciiKw(kw) { return /^[a-z0-9][a-z0-9 ]*$/.test(kw); }
  function compile() {
    const out = {};
    VALID.forEach(cat => {
      out[cat] = KEYWORDS[cat].map(k => {
        const nk = norm(k.kw);
        const ascii = isAsciiKw(nk);
        let re = null;
        if (ascii) {
          const body = nk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          re = new RegExp('(?:^|[^a-z0-9])' + body + '(?:$|[^a-z0-9])');
        }
        return { raw: k.kw, kw: nk, w: k.w, ascii, re };
      });
    });
    return out;
  }
  const COMPILED = compile();

  function basename(filename) {
    const s = String(filename == null ? '' : filename).split(/[\\/]/).pop();
    return s.replace(/\.[a-z0-9]{1,6}$/i, '');
  }
  function tagsText(tags) {
    if (Array.isArray(tags)) return tags.map(x => String(x == null ? '' : x)).join(' ');
    return String(tags == null ? '' : tags);
  }
  function buildSegments(p) {
    const segs = [];
    const fn = norm(basename(p && p.filename));
    if (fn) segs.push({ kind: 'filename', text: fn, mult: 2 });
    const tg = norm(tagsText(p && p.tags));
    if (tg) segs.push({ kind: 'tags', text: tg, mult: 2 });
    const ti = norm(p && p.title);
    if (ti) segs.push({ kind: 'title', text: ti, mult: 2 });
    const me = norm(p && p.memo);
    if (me) segs.push({ kind: 'memo', text: me, mult: 1 });
    return segs;
  }
  function segHas(text, k) { return k.ascii ? k.re.test(text) : text.indexOf(k.kw) >= 0; }

  /* ═══════════ 자동 분류 ═══════════
     classifyPhoto({ filename, title, memo, tags })
     → { cat: 'receipt'|'ticket'|'voucher'|'', label, icon, score, scores:{receipt,ticket,voucher}, maxWeight, matched[], matchedByCat }
     · 파일명·태그·제목 ×2, 메모 ×1 가중 · 한글은 부분 일치, 영문은 단어 경계 일치 · 동점이면 영수증 → 티켓 → 바우처 순 */
  function classifyPhoto(input) {
    const p = (input && typeof input === 'object') ? input : {};
    const segs = buildSegments(p);
    const scores = { receipt: 0, ticket: 0, voucher: 0 };
    const maxWeight = { receipt: 0, ticket: 0, voucher: 0 };
    const matchedByCat = { receipt: [], ticket: [], voucher: [] };
    const matched = [];
    if (segs.length) {
      VALID.forEach(cat => {
        COMPILED[cat].forEach(k => {
          let mult = 0;
          for (let i = 0; i < segs.length; i++) {
            if (segs[i].mult > mult && segHas(segs[i].text, k)) mult = segs[i].mult;
          }
          if (!mult) return;
          scores[cat] += k.w * mult;
          if (k.w > maxWeight[cat]) maxWeight[cat] = k.w;
          matchedByCat[cat].push(k.raw);
          matched.push(k.raw);
        });
      });
    }
    let best = '', bestScore = 0, bestW = 0;
    VALID.forEach(cat => {
      if (scores[cat] <= 0) return;
      if (scores[cat] > bestScore || (scores[cat] === bestScore && maxWeight[cat] > bestW)) {
        best = cat; bestScore = scores[cat]; bestW = maxWeight[cat];
      }
    });
    const info = catInfo(best);
    return { cat: best, label: info.label, icon: info.icon, score: bestScore, scores, maxWeight, matched, matchedByCat };
  }

  /* ═══════════ 수동 토글 저장소 (localStorage) ═══════════ */
  function ls() { try { return (typeof localStorage !== 'undefined' && localStorage) ? localStorage : null; } catch (e) { return null; } }
  function emptyState() { return { v: 1, overrides: {} }; }
  function loadState() {
    const s = ls();
    if (!s) return emptyState();
    let o = null;
    try { o = JSON.parse(s.getItem(STORE_KEY) || 'null'); } catch (e) { o = null; }
    const st = emptyState();
    if (o && typeof o === 'object' && o.overrides && typeof o.overrides === 'object') {
      Object.keys(o.overrides).forEach(k => {
        const v = String(o.overrides[k] || '');
        if (k && k.length <= 120 && OVERRIDE_VALUES.indexOf(v) >= 0) st.overrides[k] = v;
      });
    }
    return st;
  }
  function writeState(st) {
    const s = ls();
    if (!s) return false;
    try { s.setItem(STORE_KEY, JSON.stringify(st)); return true; } catch (e) { return false; }
  }
  function photoIdOf(photo) {
    if (photo == null) return '';
    if (typeof photo === 'string') return String(photo).trim().slice(0, 120);
    const id = photo.id != null ? photo.id : (photo.photoId != null ? photo.photoId : photo.photo_id);
    return id == null ? '' : String(id).trim().slice(0, 120);
  }
  function getOverride(photoId) {
    const id = photoIdOf(photoId);
    if (!id) return '';
    return loadState().overrides[id] || '';
  }
  function setOverride(photoId, cat) {
    const id = photoIdOf(photoId);
    const v = String(cat == null ? '' : cat).trim();
    if (!id || OVERRIDE_VALUES.indexOf(v) < 0) return false;
    const st = loadState();
    st.overrides[id] = v;
    return writeState(st);
  }
  function clearOverride(photoId) {
    const id = photoIdOf(photoId);
    if (!id) return false;
    const st = loadState();
    if (!(id in st.overrides)) return false;
    delete st.overrides[id];
    writeState(st);
    return true;
  }
  function effectiveCat(photo) {
    const id = photoIdOf(photo);
    const ov = getOverride(id);
    if (ov) return ov === 'none' ? '' : ov;
    return classifyPhoto(photo).cat;
  }
  /* effective(photo) → { id, cat, auto, override, overridden, manual } */
  function effective(photo) {
    const id = photoIdOf(photo);
    const auto = classifyPhoto(photo).cat;
    const ov = getOverride(id);
    const overridden = !!ov;
    const cat = overridden ? (ov === 'none' ? '' : ov) : auto;
    return { id, cat, auto, override: ov, overridden, manual: overridden };
  }
  /* 수동 토글 — '', 영수증 → 티켓 → 바우처 → '' (분류 안 함) 순환 · id 없는 사진은 저장할 수 없어 '' 반환 */
  function cycleNext(cur) {
    const idx = ['', 'receipt', 'ticket', 'voucher'].indexOf(cur);
    return idx < 0 ? 'receipt' : ['', 'receipt', 'ticket', 'voucher'][(idx + 1) % 4];
  }
  function toggleCategory(photo) {
    const id = photoIdOf(photo);
    if (!id) return '';
    const cur = effectiveCat(photo);
    const next = cycleNext(cur);
    setOverride(id, next === '' ? 'none' : next);
    return next;
  }
  function resetOverride(photo) { return clearOverride(photoIdOf(photo)); }

  /* ═══════════ 필터 · 집계 ═══════════ */
  function normTab(tab) { const s = String(tab == null ? '' : tab); return (s === 'all' || VALID.indexOf(s) >= 0) ? s : 'all'; }
  function filterPhotos(photos, tab) {
    const list = Array.isArray(photos) ? photos : [];
    const t = normTab(tab);
    if (t === 'all') return list.slice();
    return list.filter(p => effectiveCat(p) === t);
  }
  function counts(photos) {
    const list = Array.isArray(photos) ? photos : [];
    const out = { all: list.length, receipt: 0, ticket: 0, voucher: 0 };
    list.forEach(p => { const c = effectiveCat(p); if (VALID.indexOf(c) >= 0) out[c]++; });
    return out;
  }
  function manualCount(photos) {
    return (Array.isArray(photos) ? photos : []).filter(p => !!getOverride(photoIdOf(p))).length;
  }

  /* ═══════════ HTML ═══════════ */
  function tabsHTML(active, c) {
    const t = normTab(active);
    const cnt = c || { all: 0, receipt: 0, ticket: 0, voucher: 0 };
    return `<div class="pb-rcpt-tabs" role="tablist" aria-label="영수증·티켓·바우처 필터" id="rcpt-tabs">${TABS.map(x => {
      const on = x.v === t;
      const n = Number(cnt[x.v] || 0) || 0;
      return `<button type="button" role="tab" class="pb-rcpt-tab${on ? ' is-on' : ''}" aria-selected="${on}" data-pb-rcpt="tab" data-tab="${x.v}" id="rcpt-tab-${x.v}"><span aria-hidden="true">${x.icon}</span> ${esc(x.label)} <b>${n}</b></button>`;
    }).join('')}</div>`;
  }
  function safeThumb(u) {
    const s = String(u == null ? '' : u).trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s.slice(0, 1000);
    if (/^blob:/i.test(s)) return s.slice(0, 1000);
    if (/^data:image\//i.test(s)) return s.slice(0, 1000);
    if (/^\.{0,2}\//.test(s) && !/^\/\//.test(s)) return s.slice(0, 1000);
    return '';
  }
  function domId(id) { return String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'x'; }
  function photoName(p) {
    const t = String((p && (p.title || p.filename)) || '').trim();
    return t || '사진';
  }
  function photoMeta(p) {
    const bits = [];
    const ds = String((p && p.date) || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(ds)) bits.push(ds.replace(/-/g, '.'));
    if (p && p.memo) { const m = String(p.memo).replace(/\s+/g, ' ').trim(); if (m) bits.push(m.length > 28 ? m.slice(0, 27) + '…' : m); }
    if (p && p.filename && p.title) { const f = String(p.filename).trim(); if (f && f !== p.title) bits.push(f.length > 28 ? f.slice(0, 27) + '…' : f); }
    return bits.join(' · ');
  }

  /* opts: { tab?: 'all'|'receipt'|'ticket'|'voucher', thumb?: (photo) => url } */
  function renderHTML(photos, opts) {
    const o = opts || {};
    const list = Array.isArray(photos) ? photos : [];
    const tab = normTab(o.tab);
    const cnt = counts(list);
    const filtered = filterPhotos(list, tab);
    const tabLabel = (TABS.find(x => x.v === tab) || TABS[0]).label;
    const manualN = manualCount(list);

    let grid;
    if (!list.length) {
      grid = `<div class="pb-empty" id="rcpt-empty"><span class="pb-empty-ico" aria-hidden="true">🧾</span><div class="pb-empty-t">아직 사진이 없어요</div><small class="pb-empty-sub">영수증·티켓·바우처 사진이 생기면 파일 이름과 메모로 자동 분류해 드려요</small></div>`;
    } else if (!filtered.length) {
      grid = `<div class="pb-empty" id="rcpt-empty-filter"><span class="pb-empty-ico" aria-hidden="true">🔎</span><div class="pb-empty-t">「${esc(tabLabel)}」 분류에 해당하는 사진이 없어요</div><small class="pb-empty-sub">다른 탭을 보거나 사진의 「분류 바꾸기」로 직접 지정해 보세요</small></div>`;
    } else {
      grid = `<ul class="pb-rcpt-grid" id="rcpt-grid" role="list">${filtered.map((p, i) => {
        const rawId = photoIdOf(p);
        const id = esc(domId(rawId || ('idx' + i)));
        const eff = effective(p);
        const info = catInfo(eff.cat);
        const name = photoName(p);
        const meta = photoMeta(p);
        let thumbUrl = '';
        try { thumbUrl = safeThumb(typeof o.thumb === 'function' ? o.thumb(p) : (typeof o.thumb === 'string' ? o.thumb : '')); } catch (e) { thumbUrl = ''; }
        let thumbHtml;
        if (thumbUrl) thumbHtml = `<img class="pb-rcpt-img" src="${esc(thumbUrl)}" alt="${esc(name)} 사진" loading="lazy" decoding="async">`;
        else if (rawId) thumbHtml = `<img class="pb-rcpt-img" data-photo="${esc(rawId)}" data-thumb="1" alt="${esc(name)} 사진" loading="lazy" decoding="async">`;
        else thumbHtml = `<span class="pb-rcpt-noimg" aria-hidden="true">${info.icon}</span>`;
        return `<li class="pb-rcpt-card" id="rcpt-card-${id}" data-id="${esc(rawId)}" data-idx="${i}" data-cat="${esc(eff.cat || 'none')}" data-override="${esc(eff.override || '')}">
            <button type="button" class="pb-rcpt-thumb" data-pb-rcpt="open" data-id="${esc(rawId)}" data-idx="${i}" id="rcpt-thumb-${id}" aria-label="${esc(name)} 크게 보기">${thumbHtml}</button>
            <div class="pb-rcpt-info">
              <span class="pb-rcpt-badge pb-rcpt-badge-${esc(eff.cat || 'none')}" id="rcpt-badge-${id}"><span aria-hidden="true">${info.icon}</span> ${esc(info.label)}${eff.overridden ? '<i class="pb-rcpt-manual">직접</i>' : ''}</span>
              <b class="pb-rcpt-name" id="rcpt-name-${id}">${esc(name)}</b>
              ${meta ? `<span class="pb-rcpt-meta" id="rcpt-meta-${id}">${esc(meta)}</span>` : ''}
              <div class="pb-rcpt-acts">
                <button type="button" class="pb-rcpt-toggle" data-pb-rcpt="toggle" data-id="${esc(rawId)}" data-idx="${i}" id="rcpt-toggle-${id}" aria-label="${esc(name)} 분류 바꾸기 (지금 ${esc(info.label)})">분류 바꾸기 ↻</button>
                ${eff.overridden ? `<button type="button" class="pb-rcpt-reset" data-pb-rcpt="reset" data-id="${esc(rawId)}" data-idx="${i}" id="rcpt-reset-${id}" aria-label="${esc(name)} 자동 분류로 되돌리기">자동</button>` : ''}
              </div>
            </div>
          </li>`;
      }).join('')}</ul>`;
    }

    return `<section class="pb-root pb-rcpt" id="rcpt-section" data-tab="${esc(tab)}" aria-label="영수증·티켓·바우처 사진 자동 분류">
      <div class="pb-sec-head">
        <h4 class="pb-sec-title">🧾 영수증 · 티켓 · 바우처</h4>
        <small class="pb-sec-sub" id="rcpt-summary">${list.length ? `전체 ${cnt.all}장 · 직접 지정 ${manualN}장` : '사진 이름·제목·메모로 자동 분류'}</small>
      </div>
      ${tabsHTML(tab, cnt)}
      <div class="pb-rcpt-body" id="rcpt-body">${grid}</div>
    </section>`;
  }

  /* ═══════════ 내보내기 / 가져오기 (수동 지정만 저장·이동) ═══════════ */
  function exportState() {
    const st = loadState();
    const overrides = {};
    Object.keys(st.overrides).forEach(k => { overrides[k] = st.overrides[k]; });
    return { v: 1, kind: 'ourlog_receipts', exportedAt: nowISO(), overrides };
  }
  function importState(data, opts) {
    const o = opts || {};
    let obj = data;
    if (typeof data === 'string') { try { obj = JSON.parse(data); } catch (e) { return { imported: 0, rejected: 0, error: 'invalid_json' }; } }
    if (!obj || typeof obj !== 'object' || !obj.overrides || typeof obj.overrides !== 'object') return { imported: 0, rejected: 0, error: 'invalid' };
    const st = o.mode === 'replace' ? emptyState() : loadState();
    let imported = 0, rejected = 0;
    Object.keys(obj.overrides).forEach(k => {
      const id = String(k || '').trim().slice(0, 120);
      const v = String(obj.overrides[k] == null ? '' : obj.overrides[k]);
      if (!id || OVERRIDE_VALUES.indexOf(v) < 0) { rejected++; return; }
      st.overrides[id] = v;
      imported++;
    });
    writeState(st);
    return { imported, rejected };
  }

  /* ═══════════ 화면 연결 (원하면 한 줄로) ═══════════
     el: 컨테이너 · photos: [{ id, filename, title, memo, tags, date }]
     opts: { tab, thumb(photo)→url, onTab(tab), onToggle(photo, cat), onOpen(photo), onReset(photo) } */
  function mount(el, photos, opts) {
    if (!el) return null;
    const o = opts || {};
    const state = { tab: normTab(o.tab), photos: Array.isArray(photos) ? photos.slice() : [] };
    function render() { el.innerHTML = renderHTML(state.photos, { tab: state.tab, thumb: o.thumb }); }
    function notify(name, payload) { if (typeof o[name] === 'function') { try { o[name](payload); } catch (e) { } } }
    function pick(ds) {
      const list = filterPhotos(state.photos, state.tab);
      const idx = Number(ds && ds.idx);
      if (isFinite(idx) && idx >= 0 && idx < list.length) return list[idx];
      const id = String((ds && ds.id) || '');
      if (id) return state.photos.find(p => photoIdOf(p) === id) || null;
      return null;
    }
    function onClick(e) {
      const target = e && e.target;
      if (!target || typeof target.closest !== 'function') return;
      const t = target.closest('[data-pb-rcpt]');
      if (!t) return;
      if (typeof el.contains === 'function' && !el.contains(t)) return;
      const ds = t.dataset || {};
      const act = ds.pbRcpt;
      if (act === 'tab') { state.tab = normTab(ds.tab); render(); notify('onTab', state.tab); return; }
      const ph = pick(ds);
      if (!ph) return;
      if (act === 'toggle') {
        const next = toggleCategory(ph);
        render(); notify('onToggle', { photo: ph, cat: next });
      } else if (act === 'reset') {
        resetOverride(ph);
        render(); notify('onReset', ph); notify('onToggle', { photo: ph, cat: effectiveCat(ph) });
      } else if (act === 'open') {
        notify('onOpen', ph);
      }
    }
    el.addEventListener('click', onClick);
    render();
    return {
      refresh: render,
      setPhotos: (next) => { state.photos = Array.isArray(next) ? next.slice() : []; render(); },
      setTab: (tab) => { state.tab = normTab(tab); render(); },
      getState: () => ({ tab: state.tab, count: state.photos.length }),
      destroy: () => { el.removeEventListener('click', onClick); },
    };
  }

  window.OurLogReceipts = {
    VERSION, STORE_KEY, CATS, TABS, KEYWORDS,
    esc, norm, classifyPhoto, photoIdOf,
    loadState, getOverride, setOverride, clearOverride, effective, effectiveCat,
    cycleNext, toggleCategory, resetOverride,
    normTab, filterPhotos, counts, manualCount,
    tabsHTML, renderHTML, mount, exportState, importState,
  };
})();
