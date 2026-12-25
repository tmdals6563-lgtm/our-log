/* 우리, 기록 — 팩 C ① 올해의 우리 · 월간 결산 카드 (features/wrapped.js)
 *  · 1080×1920 인스타 스토리 규격 Canvas PNG — 라이트/다크 2테마 · 연간(올해의 우리) / 월간(YYYY년 M월) 2기간
 *  · computeStats(input, opts) 로 기간별 통계를 내고, drawStory(canvas, stats, imgs, dark) 로 카드를 그린다.
 *  · modalHTML(arg) 미리보기 모달 — 기간 탭·연/월 선택·테마 전환·`💾 PNG 저장`·`📤 공유하기`(navigator.share, 안 되면 PNG 저장으로 대체).
 *  · CORS 오염(taint) 안전: 사진은 Blob/같은 출처 URL 만 그린다. 교차 출처는 fetch(mode:'cors') → Blob URL 로 바꿔 그리고,
 *    실패하면 그리지 않는다. canvas.toBlob 이 SecurityError 를 내면 저장하지 않고 이유를 돌려준다(throw 없음).
 *  · 통계는 이 기기에서 이미 불러온 데이터(input)만으로 계산한다 — DB 쓰기 0 · RPC 0 · 사진 외 외부 요청 0.
 *  · PALETTE 의 모든 글자/배경 조합은 대비 ≥4.5 (테스트에서 contrast() 로 검증).
 */
(function () {
  'use strict';

  const VERSION = 'packC-1';
  const STORY_W = 1080, STORY_H = 1920;
  const FONT = '"Apple SD Gothic Neo","Noto Sans KR","Noto Sans CJK KR","Malgun Gothic",sans-serif';

  /* 카드 팔레트 — light/dark 모두 본문·숫자·라벨 텍스트 대비 ≥4.5 */
  const PALETTE = {
    light: {
      bg1: '#fff5f1', bg2: '#ffe6ea', bg3: '#ffd9cc',
      ink: '#1a1f28', sub: '#4a545f', brand: '#8a2440', accent: '#a82244',
      panel: '#ffffff', panelLine: '#f2d7dc', tile: '#fff1f4', tileLine: '#f6d3da',
      tileNum: '#a82244', tileLabel: '#54444a', highlight: '#232a35', divider: '#f0dfe3',
      fallback1: '#ffe0e6', fallback2: '#fff0e2', fallbackNote: '#8a2440',
      deco: 'rgba(255,92,122,.10)', chart: '#a82244', chartDim: '#f3c2cb',
      badgeBg: '#a82244', badgeText: '#ffffff', footer: '#8a2440'
    },
    dark: {
      bg1: '#121821', bg2: '#1e1520', bg3: '#2e1a22',
      ink: '#f5f7fa', sub: '#c3cdd8', brand: '#ffb3c1', accent: '#ff9aae',
      panel: '#1b131b', panelLine: '#3a2b33', tile: '#2a1d26', tileLine: '#452f3a',
      tileNum: '#ff9aae', tileLabel: '#d7c7cd', highlight: '#e8edf3', divider: '#33262e',
      fallback1: '#33202a', fallback2: '#2a1c28', fallbackNote: '#ffb3c1',
      deco: 'rgba(255,154,174,.09)', chart: '#ff9aae', chartDim: '#4a2c38',
      badgeBg: '#ff9aae', badgeText: '#1a1016', footer: '#ffb3c1'
    }
  };

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nfmt = n => Number(n || 0).toLocaleString('ko-KR');

  /* ── 대비 계산 ── */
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

  /* ── 날짜·레코드 헬퍼 ── */
  function pad2(n) { return String(n).padStart(2, '0'); }
  function todayLocal() { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function dateKeyOf(r) {
    const d = r && (r.date || r.start_date || r.startDate || r.created_at || r.createdAt) || '';
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(d));
    return m ? m[1] : '';
  }
  function diffDays(a, b) {
    const ma = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(a || '')), mb = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(b || ''));
    if (!ma || !mb) return NaN;
    const ta = Date.UTC(+ma[1], +ma[2] - 1, +ma[3]), tb = Date.UTC(+mb[1], +mb[2] - 1, +mb[3]);
    return Math.round((ta - tb) / 86400000);
  }
  function monthEndDs(y, m) { return `${y}-${pad2(m)}-${pad2(new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate())}`; }
  function monthLength(y, m) { return new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate(); }
  function fmtDateLabel(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));
    return m ? `${Number(m[2])}월 ${Number(m[3])}일` : String(date || '');
  }
  function photoIdOf(ph) { return ph ? String(typeof ph === 'string' ? ph : (ph.id || '')) : ''; }
  function photosOf(r) {
    const out = [];
    (Array.isArray(r && r.photos) ? r.photos : []).forEach(ph => { const id = photoIdOf(ph); if (id && out.indexOf(id) < 0) out.push(id); });
    return out;
  }
  function isWant(r) {
    if (!r) return false;
    if (r.want === true || r.status === 'want') return true;
    if (r.place && (r.place.status === 'want' || r.place.want === true)) return true;
    return false;
  }
  function regionOf(r) {
    if (!r) return null;
    const sd = String(r.sido || '').trim(), sg = String(r.sigungu || '').trim();
    if (sd && sg) return { key: sd + '|' + sg, label: sd + ' ' + sg };
    if (sd) return { key: sd, label: sd };
    const txt = String(r.region || '').trim();
    if (!txt || /^(plc:|dday:|chk:|sub:|trip:)/i.test(txt)) return null;
    const parts = txt.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return { key: parts[0] + '|' + parts[1], label: parts[0] + ' ' + parts[1] };
    return parts.length ? { key: parts[0], label: parts[0] } : null;
  }

  /* ═══════════ 통계 집계 ═══════════
     input: { memories?, trips?, places?, subs?, today?, ddayStart? } — 각 레코드는 { date|start_date|created_at, title, photos, rating?, sido?, sigungu?, region?, cost?, coverId?, want? }
     opts : { period: 'year'|'month', year, month (1-12), today, ddayStart } */
  function computeStats(input, opts) {
    input = input || {}; opts = opts || {};
    const today = String(opts.today || input.today || todayLocal()).slice(0, 10);
    const period = opts.period === 'month' ? 'month' : 'year';
    const curYear = today.slice(0, 4), curYM = today.slice(0, 7);
    const year = String(opts.year || curYear);
    const monthRaw = Number(opts.month);
    const month = period === 'month' ? Math.max(1, Math.min(12, isFinite(monthRaw) && monthRaw >= 1 ? Math.round(monthRaw) : (Number(today.slice(5, 7)) || 1))) : 0;
    const prefix = period === 'month' ? `${year}-${pad2(month)}` : year;
    const inPeriod = ds => !!ds && (period === 'month' ? ds.slice(0, 7) === prefix : ds.slice(0, 4) === year);

    const memories = (input.memories || []).filter(r => inPeriod(dateKeyOf(r)));
    const trips = (input.trips || []).filter(r => inPeriod(dateKeyOf(r)));
    const places = (input.places || []).filter(r => inPeriod(dateKeyOf(r)) && !isWant(r));
    const subs = (input.subs || []).filter(r => inPeriod(dateKeyOf(r)));

    /* 함께한 날 (D+ 일째) — 기간 마지막 날까지 */
    const ddayStart = String(opts.ddayStart || input.ddayStart || '').slice(0, 10);
    let ddayTotal = 0;
    if (/^\d{4}-\d{2}-\d{2}$/.test(ddayStart)) {
      let end = '';
      if (period === 'year') end = year === curYear ? today : (year < curYear ? `${year}-12-31` : '');
      else end = prefix === curYM ? today : (prefix < curYM ? monthEndDs(year, month) : '');
      if (end) { const n = diffDays(end, ddayStart) + 1; ddayTotal = n > 0 ? n : 0; }
    }

    /* 사진(중복 id 제외) */
    const photoSet = new Set();
    const addPhotos = list => list.forEach(r => photosOf(r).forEach(id => photoSet.add(id)));
    addPhotos(memories); addPhotos(trips); addPhotos(places); addPhotos(subs);
    const photos = photoSet.size;

    /* 지역(시·군·구) */
    const regionSet = new Set();
    const regionCount = new Map();
    const addRegion = r => {
      const rp = regionOf(r);
      if (!rp) return;
      regionSet.add(rp.key);
      const cur = regionCount.get(rp.key) || { label: rp.label, count: 0 };
      cur.count++; regionCount.set(rp.key, cur);
    };
    memories.forEach(addRegion); places.forEach(addRegion); trips.forEach(addRegion);
    subs.forEach(r => addRegion(r.super || r));
    let topRegionName = '', topRegionCount = 0;
    for (const v of regionCount.values()) { if (v.count > topRegionCount) { topRegionCount = v.count; topRegionName = v.label; } }

    /* 여행 경비 */
    let cost = 0;
    trips.forEach(r => { const c = Number(r.costTotal != null ? r.costTotal : (r.cost != null ? r.cost : 0)); if (isFinite(c) && c > 0) cost += c; });

    /* 최고 별점 */
    let topRating = 0, topRatingName = '';
    const consider = (r) => {
      const rt = Number(r && r.rating); if (isFinite(rt) && rt > topRating) { topRating = rt; topRatingName = String(r.title || (r.place && r.place.name) || '기록'); }
    };
    places.forEach(consider); memories.forEach(consider);

    /* 월별·날짜별 분포 + 가장 많이 기록한 날 */
    const months = new Array(12).fill(0);
    const dayCounts = new Map();
    const countDate = ds => { if (!ds) return; const m = Number(ds.slice(5, 7)); if (m >= 1 && m <= 12) months[m - 1]++; dayCounts.set(ds, (dayCounts.get(ds) || 0) + 1); };
    memories.forEach(r => countDate(dateKeyOf(r)));
    places.forEach(r => countDate(dateKeyOf(r)));
    trips.forEach(r => countDate(dateKeyOf(r)));
    subs.forEach(r => countDate(dateKeyOf(r)));

    let topMonth = 0, topMonthCount = 0;
    months.forEach((n, i) => { if (n > topMonthCount) { topMonthCount = n; topMonth = i + 1; } });
    let busiestDate = '', busiestCount = 0;
    Array.from(dayCounts.keys()).sort().forEach(ds => { const n = dayCounts.get(ds); if (n > busiestCount) { busiestCount = n; busiestDate = ds; } });
    const busiestDay = busiestDate ? Number(busiestDate.slice(8, 10)) : 0;

    let days = [];
    if (period === 'month') {
      const L = monthLength(year, month);
      days = new Array(L).fill(0);
      dayCounts.forEach((n, ds) => { const d = Number(ds.slice(8, 10)); if (d >= 1 && d <= L) days[d - 1] = n; });
    }

    /* 대표 사진 1~4장 — 여행 대표 → 최신 기록 → 맛집 → 세부 기록 순 */
    const photoIds = [];
    const pushId = id => { const s = String(id || ''); if (s && photoIds.indexOf(s) < 0 && photoIds.length < 4) photoIds.push(s); };
    const dateOf = r => dateKeyOf(r) || '';
    const byDesc = (a, b) => dateOf(b).localeCompare(dateOf(a)) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
    const coverOf = r => photoIdOf(r && (r.coverId || r.cover_id));
    trips.slice().sort(byDesc).forEach(r => { pushId(coverOf(r)); photosOf(r).forEach(pushId); });
    memories.slice().sort(byDesc).forEach(r => { pushId(coverOf(r)); photosOf(r).forEach(pushId); });
    places.slice().sort(byDesc).forEach(r => { pushId(coverOf(r)); photosOf(r).forEach(pushId); });
    subs.slice().sort(byDesc).forEach(r => photosOf(r).forEach(pushId));

    const dates = Array.from(dayCounts.keys()).sort();
    const items = memories.length + trips.length + places.length + subs.length;
    const isCurrent = period === 'year' ? year === curYear : prefix === curYM;

    return {
      period, year, month, prefix, today,
      isCurrent,
      label: period === 'month' ? `${year}년 ${month}월` : `${year}년`,
      title: period === 'month' ? `${month}월의 우리` : (isCurrent ? '올해의 우리' : `${year}년의 우리`),
      ddayTotal, ddayStart,
      records: memories.length, trips: trips.length, places: places.length, subs: subs.length,
      photos, regions: regionSet.size,
      cost, topRating, topRatingName, topRegionName, topRegionCount,
      topMonth, topMonthCount, months, days,
      busiestDate, busiestDay, busiestCount,
      daysWithRecords: dayCounts.size, firstDate: dates[0] || '', lastDate: dates[dates.length - 1] || '',
      photoIds, hasAny: items > 0
    };
  }

  function titleOf(s) {
    if (!s) return '우리, 기록 결산';
    if (s.period === 'month') return `${s.year}년 ${s.month}월 결산`;
    return s.isCurrent ? '올해의 우리' : `${s.year}년의 우리`;
  }
  function fileName(s, dark) {
    const base = s && s.period === 'month'
      ? `우리-기록-${s.year}-${pad2(s.month)}-월간결산`
      : `우리-기록-${s && s.year ? s.year : ''}-올해의우리`;
    return base + (dark ? '-다크' : '') + '.png';
  }
  function shareText(s) {
    const bits = [];
    if (s.ddayTotal > 0) bits.push(`함께한 날 ${nfmt(s.ddayTotal)}일째`);
    bits.push(`기록 ${nfmt(s.records)}건`, `사진 ${nfmt(s.photos)}장`, `다녀온 지역 ${nfmt(s.regions)}곳`);
    if (s.trips > 0) bits.push(`여행 ${nfmt(s.trips)}번`);
    return `${titleOf(s)} · ${bits.join(' · ')} · 우리, 기록`;
  }

  function chipsOf(s) {
    const out = [];
    if (!s) return out;
    const mLbl = s.period === 'month';
    if (s.ddayTotal > 0) out.push({ k: 'dday', ico: '💕', label: '함께한 날', val: `${nfmt(s.ddayTotal)}일째` });
    out.push({ k: 'records', ico: '📝', label: mLbl ? '이번 달 기록' : '그해 기록', val: `${nfmt(s.records)}건` });
    out.push({ k: 'trips', ico: '🧳', label: '여행', val: `${nfmt(s.trips)}번` });
    out.push({ k: 'places', ico: '🍽️', label: '맛집·카페', val: `${nfmt(s.places)}곳` });
    out.push({ k: 'photos', ico: '📷', label: '사진', val: `${nfmt(s.photos)}장` });
    out.push({ k: 'regions', ico: '📍', label: '다녀온 지역', val: `${nfmt(s.regions)}곳` });
    out.push({ k: 'days', ico: '📅', label: '기록한 날', val: `${nfmt(s.daysWithRecords)}일` });
    if (s.cost > 0) out.push({ k: 'cost', ico: '💸', label: mLbl ? '이번 달 여행 경비' : '올해 여행 경비', val: nfmt(s.cost) + '원' });
    if (s.topRating > 0) out.push({ k: 'rating', ico: '⭐', label: '최고 별점', val: `${Number(s.topRating).toFixed(1)} · ${s.topRatingName}` });
    if (s.topRegionName) out.push({ k: 'topregion', ico: '🏆', label: '최다 방문 지역', val: `${s.topRegionName} (${s.topRegionCount}개)` });
    if (s.busiestCount > 1 && s.busiestDate) out.push({ k: 'busiest', ico: '🔥', label: '가장 많이 기록한 날', val: `${s.period === 'month' ? s.busiestDay + '일' : fmtDateLabel(s.busiestDate)} (${s.busiestCount}건)` });
    return out;
  }

  /* ═══════════ 미리보기 모달 HTML ═══════════
     arg: { stats, period: 'year'|'month', year, month, years?, dark? } */
  function modalHTML(arg) {
    arg = arg || {};
    const s = arg.stats || {};
    const period = arg.period === 'month' ? 'month' : 'year';
    const year = String(arg.year || s.year || '');
    const month = Number(arg.month || s.month || 0) || Number(String(s.today || '').slice(5, 7)) || 1;
    const years = (arg.years && arg.years.length ? arg.years : [year]).map(String).filter(Boolean);
    if (years.indexOf(year) < 0) years.unshift(year);
    const dark = arg.dark != null ? !!arg.dark : arg.theme === 'dark';
    const yearOpts = years.map(y => `<option value="${esc(y)}"${y === year ? ' selected' : ''}>${esc(y)}년</option>`).join('');
    const monthOpts = Array.from({ length: 12 }, (_, i) => i + 1).map(m => `<option value="${m}"${m === month ? ' selected' : ''}>${m}월</option>`).join('');
    const titleTxt = period === 'month' ? `${year}년 ${month}월 결산 카드` : (s.period !== 'month' && s.isCurrent ? '올해의 우리 결산 카드' : `${year}년 올해의 우리 결산 카드`);
    const canvasAria = period === 'month' ? `${year}년 ${month}월 결산 카드 미리보기` : `${year}년 올해의 우리 결산 카드 미리보기`;
    const chips = s.hasAny ? chipsOf(s).map(c => `<span class="d-wrapped-chip" id="wrapped-chip-${esc(c.k)}"><span class="d-wrapped-chip-ico" aria-hidden="true">${esc(c.ico)}</span><span class="d-wrapped-chip-lbl">${esc(c.label)}</span><b class="d-wrapped-chip-val">${esc(c.val)}</b></span>`).join('') : '';
    const body = !s.hasAny
      ? `<div class="d-wrapped-empty" id="wrapped-empty">${esc(period === 'month' ? `${year}년 ${month}월` : `${year}년`)}에는 아직 남긴 기록이 없어요 · 기록·여행·맛집을 남기면 결산 카드가 자동으로 채워져요</div>`
      : `<div class="d-wrapped-preview"><canvas id="wrapped-canvas" width="${STORY_W}" height="${STORY_H}" aria-label="${esc(canvasAria)}"></canvas></div>
        <div class="d-wrapped-chips" id="wrapped-chips">${chips}</div>
        <div class="d-wrapped-actions">
          <button type="button" class="btn btn-primary" data-act="wrapped-save" id="wrapped-save-btn">💾 PNG 저장</button>
          <button type="button" class="btn" data-act="wrapped-share" id="wrapped-share-btn">📤 공유하기</button>
        </div>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-wrapped-modal" id="wrapped-modal" role="dialog" aria-modal="true" aria-labelledby="wrapped-modal-title" data-period="${period}" data-year="${esc(year)}" data-month="${period === 'month' ? month : ''}" data-theme="${dark ? 'dark' : 'light'}" data-has-any="${s.hasAny ? '1' : '0'}">
      <div class="modal-head d-wrapped-head">
        <div class="d-wrapped-headtxt"><h3 class="modal-title" id="wrapped-modal-title">🎁 ${esc(titleTxt)}</h3><p class="d-wrapped-sub" id="wrapped-sub">인스타 스토리 1080×1920 · 라이트/다크 2테마</p></div>
        <div class="d-wrapped-headright">
          <button type="button" class="icon-btn d-wrapped-themebtn" data-act="wrapped-theme" id="wrapped-theme-btn" aria-pressed="${dark ? 'true' : 'false'}" aria-label="카드 테마 바꾸기">${dark ? '☀️ 라이트' : '🌙 다크'}</button>
          <button type="button" class="icon-btn" data-act="modal-close" id="wrapped-close-x" aria-label="결산 닫기">✕</button>
        </div>
      </div>
      <div class="modal-body d-wrapped-body" id="wrapped-body">
        <div class="d-wrapped-controls" id="wrapped-controls" role="group" aria-label="결산 기간 선택">
          <div class="d-wrapped-tabs d-viewtoggle" id="wrapped-period-tabs">
            <button type="button" class="${period === 'year' ? 'on' : ''}" data-act="wrapped-period" data-val="year" id="wrapped-tab-year" aria-pressed="${period === 'year'}">📅 올해의 우리</button>
            <button type="button" class="${period === 'month' ? 'on' : ''}" data-act="wrapped-period" data-val="month" id="wrapped-tab-month" aria-pressed="${period === 'month'}">🗓️ 월간 결산</button>
          </div>
          <select class="select d-wrapped-year" id="wrapped-year-sel" data-change="wrapped-year" aria-label="결산 연도 선택">${yearOpts}</select>
          <select class="select d-wrapped-month" id="wrapped-month-sel" data-change="wrapped-month" aria-label="결산 월 선택"${period === 'month' ? '' : ' hidden'}>${monthOpts}</select>
        </div>
        ${body}
        <p class="d-wrapped-note" id="wrapped-note">🔒 기록은 이 기기 안에서만 집계돼요 · 사진은 같은 출처(Blob)일 때만 카드에 그려요</p>
        <div class="modal-foot"><span class="spacer"></span><button type="button" class="btn" data-act="modal-close" id="wrapped-close-btn">닫기</button></div>
      </div></div></div>`;
  }

  /* ═══════════ Canvas 그리기 (1080×1920) ═══════════ */
  function rrPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath(); ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath();
  }
  function fitText(ctx, text, maxW) {
    const s = String(text == null ? '' : text);
    if (typeof ctx.measureText !== 'function') return s;
    if (ctx.measureText(s).width <= maxW) return s;
    let t = s;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }
  function coverImage(ctx, img, x, y, w, h, r) {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    if (!iw || !ih) return false;
    ctx.save(); rrPath(ctx, x, y, w, h, r); ctx.clip();
    const sc = Math.max(w / iw, h / ih), dw = iw * sc, dh = ih * sc;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    ctx.restore(); return true;
  }

  function drawStory(canvas, s, imgs, dark) {
    const W = STORY_W, H = STORY_H;
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { width: W, height: H, drew: 0 };
    const P = dark ? PALETTE.dark : PALETTE.light;
    const im = (imgs || []).filter(Boolean).slice(0, 4);
    const period = s.period === 'month' ? 'month' : 'year';
    let drew = 0;

    /* 배경 + 장식 원 */
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, P.bg1); g.addColorStop(0.5, P.bg2); g.addColorStop(1, P.bg3);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = P.deco;
    ctx.beginPath(); ctx.arc(W - 110, 110, 300, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(40, H - 60, 260, 0, Math.PI * 2); ctx.fill();

    const M = 64;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    const kicker = period === 'month' ? `우리, 기록 · ${s.year}년 ${s.month}월 결산` : `우리, 기록 · ${s.year} ${s.isCurrent ? '올해의 우리' : '우리의 한 해'}`;
    ctx.fillStyle = P.brand; ctx.font = `800 34px ${FONT}`;
    ctx.fillText(fitText(ctx, kicker, W - M * 2), M, 196);

    const bigTitle = period === 'month' ? `${s.year}년 ${s.month}월` : (s.isCurrent ? '올해의 우리' : `${s.year}년의 우리`);
    ctx.fillStyle = P.ink; ctx.font = `900 96px ${FONT}`;
    ctx.fillText(fitText(ctx, bigTitle, W - M * 2), M, 312);

    const subLine = s.ddayTotal > 0
      ? (period === 'month' ? `함께한 지 ${nfmt(s.ddayTotal)}일째 · ${s.month}월 한 달` : `처음 만난 날부터 ${nfmt(s.ddayTotal)}일 · ${s.year}년 한 해`)
      : (period === 'month' ? `${s.year}년 ${s.month}월 우리의 기록` : `${s.year}년 한 해 우리의 기록`);
    ctx.fillStyle = P.sub; ctx.font = `700 36px ${FONT}`;
    ctx.fillText(fitText(ctx, subLine, W - M * 2), M, 376);

    /* 메인 패널 */
    const px = 48, py = 420, pw = W - 96, ph = 1216;
    ctx.fillStyle = P.panel; rrPath(ctx, px, py, pw, ph, 48); ctx.fill();
    ctx.strokeStyle = P.panelLine; ctx.lineWidth = 3; rrPath(ctx, px, py, pw, ph, 48); ctx.stroke();
    const cx = px + 34, cw = pw - 68;
    let cy = py + 34;

    /* 사진 콜라주 (1~4장) */
    const collH = 520;
    if (!im.length) {
      const fg = ctx.createLinearGradient(cx, cy, cx + cw, cy + collH);
      fg.addColorStop(0, P.fallback1); fg.addColorStop(1, P.fallback2);
      ctx.fillStyle = fg; rrPath(ctx, cx, cy, cw, collH, 30); ctx.fill();
      ctx.fillStyle = P.fallbackNote; ctx.font = `900 150px ${FONT}`; ctx.textAlign = 'center';
      ctx.fillText(fitText(ctx, period === 'month' ? `${s.month}월` : String(s.year), cw - 40), cx + cw / 2, cy + collH / 2 + 20);
      ctx.font = `800 38px ${FONT}`;
      ctx.fillText('우리의 순간들', cx + cw / 2, cy + collH / 2 + 100);
      ctx.textAlign = 'left';
    } else if (im.length === 1) {
      if (coverImage(ctx, im[0], cx, cy, cw, collH, 30)) drew++;
    } else if (im.length === 2) {
      const gap = 16, w = (cw - gap) / 2;
      if (coverImage(ctx, im[0], cx, cy, w, collH, 26)) drew++;
      if (coverImage(ctx, im[1], cx + w + gap, cy, w, collH, 26)) drew++;
    } else if (im.length === 3) {
      const gap = 16, big = Math.round(cw * 0.58), sm = cw - big - gap, h2 = (collH - gap) / 2;
      if (coverImage(ctx, im[0], cx, cy, big, collH, 26)) drew++;
      if (coverImage(ctx, im[1], cx + big + gap, cy, sm, h2, 22)) drew++;
      if (coverImage(ctx, im[2], cx + big + gap, cy + h2 + gap, sm, h2, 22)) drew++;
    } else {
      const gap = 16, w = (cw - gap) / 2, h = (collH - gap) / 2;
      if (coverImage(ctx, im[0], cx, cy, w, h, 24)) drew++;
      if (coverImage(ctx, im[1], cx + w + gap, cy, w, h, 24)) drew++;
      if (coverImage(ctx, im[2], cx, cy + h + gap, w, h, 24)) drew++;
      if (coverImage(ctx, im[3], cx + w + gap, cy + h + gap, w, h, 24)) drew++;
    }
    cy += collH + 20;

    /* 숫자 타일 3열 × 최대 2행 */
    const tiles = [];
    if (s.ddayTotal > 0) tiles.push({ ico: '💕', label: '함께한 날', num: nfmt(s.ddayTotal), unit: '일째' });
    tiles.push({ ico: '📝', label: period === 'month' ? '이번 달 기록' : '그해 기록', num: nfmt(s.records), unit: '건' });
    if (period !== 'month' || s.trips > 0) tiles.push({ ico: '🧳', label: '여행', num: nfmt(s.trips), unit: '번' });
    tiles.push({ ico: '🍽️', label: '맛집·카페', num: nfmt(s.places), unit: '곳' });
    tiles.push({ ico: '📷', label: '사진', num: nfmt(s.photos), unit: '장' });
    tiles.push({ ico: '📍', label: '다녀온 지역', num: nfmt(s.regions), unit: '곳' });
    tiles.push({ ico: '📅', label: '기록한 날', num: nfmt(s.daysWithRecords), unit: '일' });
    const cols = 3, tgap = 16, th = 146;
    const tw = (cw - tgap * (cols - 1)) / cols;
    const showTiles = tiles.slice(0, 6);
    showTiles.forEach((t, i) => {
      const tx = cx + (i % cols) * (tw + tgap), ty = cy + Math.floor(i / cols) * (th + tgap);
      ctx.fillStyle = P.tile; rrPath(ctx, tx, ty, tw, th, 24); ctx.fill();
      ctx.strokeStyle = P.tileLine; ctx.lineWidth = 2; rrPath(ctx, tx, ty, tw, th, 24); ctx.stroke();
      ctx.fillStyle = P.tileLabel; ctx.font = `700 27px ${FONT}`;
      ctx.fillText(fitText(ctx, t.label, tw - 86), tx + 18, ty + 42);
      ctx.font = `600 32px ${FONT}`; ctx.textAlign = 'right';
      ctx.fillText(t.ico, tx + tw - 16, ty + 46); ctx.textAlign = 'left';
      ctx.fillStyle = P.tileNum; ctx.font = `900 62px ${FONT}`;
      const numTxt = fitText(ctx, t.num, tw - 92);
      ctx.fillText(numTxt, tx + 18, ty + 112);
      const nw = ctx.measureText(numTxt).width;
      ctx.fillStyle = P.tileLabel; ctx.font = `700 26px ${FONT}`;
      ctx.fillText(t.unit, tx + 18 + nw + 6, ty + 112);
    });
    cy += Math.ceil(showTiles.length / cols) * (th + tgap) + 2;

    /* 미니 막대 그래프 — 연간: 12개월 / 월간: 그 달 날짜 */
    const chartVals = period === 'month' ? (s.days || []) : (s.months || []);
    if (chartVals.length) {
      ctx.fillStyle = P.sub; ctx.font = `700 28px ${FONT}`; ctx.textAlign = 'left';
      ctx.fillText(period === 'month' ? '날짜별 기록' : '월별 기록', cx + 4, cy + 28);
      let maxV = 0; chartVals.forEach(v => { if (v > maxV) maxV = v; });
      if (maxV < 1) maxV = 1;
      const chH = 84, baseY = cy + 46 + chH;
      const n = chartVals.length, gap = period === 'month' ? 4 : 10;
      const bw = (cw - gap * (n - 1)) / n;
      chartVals.forEach((v, i) => {
        const bx = cx + i * (bw + gap);
        const bh = v > 0 ? Math.max(6, Math.round((v / maxV) * chH)) : 3;
        ctx.fillStyle = v > 0 ? P.chart : P.chartDim;
        rrPath(ctx, bx, baseY - bh, bw, bh, Math.min(6, bw / 2)); ctx.fill();
        const isPeak = v > 0 && v === maxV;
        const showLbl = period === 'month' ? (i === 0 || (i + 1) % 5 === 0 || isPeak) : (i % 2 === 0 || isPeak);
        if (showLbl) {
          ctx.fillStyle = isPeak ? P.tileNum : P.sub; ctx.font = `700 22px ${FONT}`; ctx.textAlign = 'center';
          ctx.fillText(String(i + 1), bx + bw / 2, baseY + 26);
        }
      });
      ctx.textAlign = 'left';
      cy += 168;
    }

    /* 하이라이트 줄 (들어가는 만큼) */
    const rows = [];
    if (s.cost > 0) rows.push(['💸', period === 'month' ? '이번 달 여행 경비' : '올해 여행 경비', nfmt(s.cost) + '원']);
    if (s.topRating > 0) rows.push(['⭐', '최고 별점', `${Number(s.topRating).toFixed(1)} · ${s.topRatingName}`]);
    if (s.topRegionName) rows.push(['🏆', '최다 방문 지역', `${s.topRegionName} (${s.topRegionCount}개)`]);
    if (s.busiestCount > 1 && s.busiestDate) rows.push(['🔥', '가장 많이 기록한 날', `${period === 'month' ? s.busiestDay + '일' : fmtDateLabel(s.busiestDate)} (${s.busiestCount}건)`]);
    const rowH = 52, maxY = py + ph - 24;
    for (const r of rows) {
      if (cy + rowH > maxY) break;
      ctx.fillStyle = P.divider; ctx.fillRect(cx, cy, cw, 2);
      ctx.font = `700 29px ${FONT}`; ctx.fillStyle = P.sub; ctx.textAlign = 'left';
      ctx.fillText(r[0] + ' ' + r[1], cx + 4, cy + 36);
      ctx.fillStyle = P.highlight; ctx.font = `800 30px ${FONT}`; ctx.textAlign = 'right';
      ctx.fillText(fitText(ctx, r[2], cw * 0.52), cx + cw - 4, cy + 36); ctx.textAlign = 'left';
      cy += rowH;
    }

    /* 하단 브랜드 (인스타 스토리 하단 UI 피해 안 가게 H-210) */
    ctx.font = `800 30px ${FONT}`; ctx.fillStyle = P.footer; ctx.textAlign = 'right';
    ctx.fillText('우리, 기록 💑', W - 56, H - 210);
    ctx.textAlign = 'left'; ctx.font = `700 26px ${FONT}`; ctx.fillStyle = P.sub;
    ctx.fillText(fitText(ctx, period === 'month' ? `${s.year}.${pad2(s.month)} · 월간 결산` : `${s.year} · 올해의 우리`, 520), 56, H - 210);
    ctx.textAlign = 'left';

    return { width: W, height: H, drew };
  }

  /* ═══════════ CORS taint 안전 이미지 ═══════════ */
  function isSafeImageUrl(url, origin) {
    const s = String(url || '').trim();
    if (!s) return false;
    if (/^blob:/i.test(s)) return true;
    if (/^data:image\//i.test(s)) return true;
    if (/^data:/i.test(s)) return false;
    const o = origin != null ? String(origin) : (typeof location !== 'undefined' && location.origin ? location.origin : '');
    if (/^https?:\/\//i.test(s)) {
      if (!o || o === 'null') return false;
      try { return new URL(s, o).origin === o; } catch (e) { return false; }
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return false; /* javascript:, file: 등 */
    return true; /* 상대 경로 = 같은 출처 */
  }

  /* 같은 출처·Blob·data:image 는 그대로, 교차 출처는 CORS fetch → Blob URL 로만 그린다. 실패하면 null(그리지 않음) */
  function loadImageSafe(url, opts) {
    opts = opts || {};
    const ImageCtor = opts.ImageCtor || (typeof Image !== 'undefined' ? Image : null);
    if (!ImageCtor) return Promise.resolve(null);
    const s = String(url || '').trim();
    if (!s) return Promise.resolve(null);

    const loadSrc = src => new Promise(resolve => {
      let done = false;
      const img = new ImageCtor();
      const finish = ok => { if (done) return; done = true; resolve(ok ? img : null); };
      try {
        if (/^https?:\/\//i.test(String(src))) img.crossOrigin = 'anonymous';
        img.onload = () => finish(true);
        img.onerror = () => finish(false);
        img.src = src;
        if (img.complete && img.naturalWidth > 0) finish(true);
        if (opts.timeoutMs > 0 && typeof setTimeout === 'function') setTimeout(() => finish(false), opts.timeoutMs);
      } catch (e) { finish(false); }
    });

    if (isSafeImageUrl(s, opts.origin)) return loadSrc(s);

    if (typeof fetch !== 'function' || opts.allowCorsFetch === false) return Promise.resolve(null);
    return Promise.resolve()
      .then(() => fetch(s, { mode: 'cors', credentials: 'omit' }))
      .then(res => { if (!res || !res.ok) throw new Error('cors'); return res.blob(); })
      .then(blob => {
        const UrlObj = opts.URL || (typeof URL !== 'undefined' ? URL : null);
        if (!blob || !UrlObj || typeof UrlObj.createObjectURL !== 'function') return null;
        const obj = UrlObj.createObjectURL(blob);
        if (Array.isArray(opts.revokeUrls)) opts.revokeUrls.push(obj);
        return loadSrc(obj);
      })
      .catch(() => null);
  }

  /* photoIds → [img] (같은 출처/Blob 만) · 실패한 사진은 건너뛴다 */
  function prepareImages(photoIds, photoUrl, opts) {
    opts = opts || {};
    const ids = (photoIds || []).slice(0, opts.limit || 4);
    const out = { imgs: [], urls: [], skipped: [] };
    let chain = Promise.resolve();
    ids.forEach(id => {
      chain = chain.then(() => Promise.resolve()
        .then(() => (typeof photoUrl === 'function' ? photoUrl(id, false) : id))
        .then(url => {
          if (!url) { out.skipped.push(String(id)); return; }
          return loadImageSafe(url, opts).then(img => { if (img) { out.imgs.push(img); out.urls.push(url); } else out.skipped.push(String(id)); });
        })
        .catch(() => { out.skipped.push(String(id)); }));
    });
    return chain.then(() => out);
  }

  /* ═══════════ PNG 저장 · 공유 ═══════════ */
  function canvasToBlob(canvas) {
    return new Promise(resolve => {
      if (!canvas || typeof canvas.toBlob !== 'function') { resolve({ ok: false, reason: 'no-canvas' }); return; }
      let settled = false;
      const done = r => { if (!settled) { settled = true; resolve(r); } };
      try {
        canvas.toBlob(blob => {
          if (blob) done({ ok: true, blob });
          else done({ ok: false, reason: 'tainted-or-empty' });
        }, 'image/png');
      } catch (e) {
        const msg = String((e && e.name) || '') + ' ' + String((e && e.message) || '');
        done({ ok: false, reason: /taint|security|insecure/i.test(msg) ? 'tainted' : 'toBlob-failed', error: String((e && e.message) || e) });
      }
    });
  }

  function savePNG(canvas, name, opts) {
    opts = opts || {};
    return canvasToBlob(canvas).then(r => {
      if (!r.ok) {
        return { ok: false, reason: r.reason, message: r.reason === 'tainted' ? '사진 보안 제한으로 PNG를 만들지 못했어요 · 다른 사진으로 다시 시도해 주세요' : '이미지를 저장하지 못했어요' };
      }
      const bytes = r.blob.size || 0;
      if (opts.download === false) return { ok: true, blob: r.blob, fileName: name, bytes };
      try {
        const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
        const UrlObj = opts.URL || (typeof URL !== 'undefined' ? URL : null);
        if (!doc || !UrlObj) return { ok: false, reason: 'no-dom', message: 'PNG 저장을 시작하지 못했어요' };
        const url = UrlObj.createObjectURL(r.blob);
        const a = doc.createElement('a');
        a.href = url; a.download = name; a.rel = 'noopener';
        if (a.style) a.style.display = 'none';
        if (doc.body && typeof doc.body.appendChild === 'function') doc.body.appendChild(a);
        if (typeof a.click === 'function') a.click();
        if (doc.body && typeof doc.body.removeChild === 'function') doc.body.removeChild(a);
        if (typeof setTimeout === 'function') setTimeout(() => { try { UrlObj.revokeObjectURL(url); } catch (e) { } }, 4000);
        return { ok: true, fileName: name, bytes, url };
      } catch (e) {
        return { ok: false, reason: 'download-failed', message: 'PNG 저장을 시작하지 못했어요 · 길게 눌러 이미지를 저장해 보세요' };
      }
    });
  }

  /* navigator.share(files) 우선 → 불가/실패 시 PNG 저장으로 대체. 취소(AbortError)는 조용히 취소로 보고 */
  function shareCard(canvas, stats, opts) {
    opts = opts || {};
    const name = fileName(stats, opts.dark);
    const nav = opts.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    return canvasToBlob(canvas).then(r => {
      if (!r.ok) {
        return { ok: false, mode: 'none', reason: r.reason, message: r.reason === 'tainted' ? '사진 보안 제한으로 공유할 이미지를 만들지 못했어요' : '공유할 이미지를 만들지 못했어요' };
      }
      const FileCtor = opts.FileCtor || (typeof File !== 'undefined' ? File : null);
      let file = null;
      try { if (FileCtor) file = new FileCtor([r.blob], name, { type: 'image/png' }); } catch (e) { file = null; }
      let canShare = false;
      if (nav && typeof nav.share === 'function' && file) {
        try { canShare = typeof nav.canShare === 'function' ? !!nav.canShare({ files: [file] }) : true; } catch (e) { canShare = false; }
      }
      const fallback = () => savePNG(canvas, name, Object.assign({}, opts, { _blob: r.blob })).then(saved => {
        if (saved.ok) return { ok: true, mode: 'download', fileName: name, bytes: saved.bytes };
        return { ok: false, mode: 'none', reason: saved.reason || 'share-unavailable', message: '이 브라우저에서는 공유를 쓸 수 없어요 · PNG 저장을 눌러 이미지로 저장해 주세요' };
      });
      if (!canShare) return fallback();
      return Promise.resolve()
        .then(() => nav.share({ files: [file], title: titleOf(stats), text: shareText(stats) }))
        .then(() => ({ ok: true, mode: 'share', fileName: name }))
        .catch(e => {
          if (e && e.name === 'AbortError') return { ok: false, mode: 'aborted', message: '공유를 취소했어요' };
          return fallback();
        });
    });
  }

  window.OurLogWrapped = {
    VERSION, STORY_W, STORY_H, PALETTE,
    esc, contrast, hexLum, computeStats, chipsOf, titleOf, fileName, shareText,
    modalHTML, drawStory, prepareImages, isSafeImageUrl, loadImageSafe,
    canvasToBlob, savePNG, shareCard,
    monthLength, diffDays, fmtDateLabel
  };
})();
