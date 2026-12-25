/* 우리, 기록 — v70 🎄 '우리의 2026' 연말 결산 카드 모듈 (recap.js)
 *  · date.js 에서 분리한 신규 모듈 — 연말 결산 집계(compute)·모달 마크업(modalHTML)·1080×1350 PNG 카드(canvas) 렌더를 담당한다.
 *  · DB 스키마·RPC 변경 0 · 쓰기 0: date.js 가 넘겨 준 S.data(이미 불러온 기록)만으로 브라우저 안에서 집계한다(외부 요청 0).
 *  · 카드 렌더링은 v61 공유 PNG / v48 여행 요약 포토카드와 같은 canvas 파이프라인(1080×1350 · Apple SD Gothic Neo / Noto Sans KR)을 그대로 이어받는다.
 *  · 라이트/다크 팔레트는 text/bg 대비 ≥ 4.5 를 넘도록 고른 색만 사용한다(PALETTE 를 테스트에서 대비 계산으로 검증).
 */
(function () {
  'use strict';

  const VERSION = 'v70';

  /* 카드 팔레트 — light/dark 모두 본문·숫자·라벨 텍스트 대비 ≥ 4.5 */
  const PALETTE = {
    light: {
      bg1: '#fff4ef', bg2: '#ffe4e8', bg3: '#ffd7c9',
      ink: '#1a1f28', sub: '#4a545f', brand: '#8a2440', accent: '#a82244',
      panel: '#ffffff', panelLine: '#f2d7dc', tile: '#fff1f4', tileLine: '#f6d3da',
      tileNum: '#a82244', tileLabel: '#5c4a4f', highlight: '#2b313b', divider: '#f0dfe3',
      fallback1: '#ffe0e6', fallback2: '#fff0e2', fallbackNote: '#8a2440',
      deco: 'rgba(255,92,122,.10)'
    },
    dark: {
      bg1: '#121821', bg2: '#1e1520', bg3: '#2e1a22',
      ink: '#f5f7fa', sub: '#c3cdd8', brand: '#ffb3c1', accent: '#ff9aae',
      panel: '#1b131b', panelLine: '#3a2b33', tile: '#2a1d26', tileLine: '#452f3a',
      tileNum: '#ff9aae', tileLabel: '#d7c7cd', highlight: '#e8edf3', divider: '#33262e',
      fallback1: '#33202a', fallback2: '#2a1c28', fallbackNote: '#ffb3c1',
      deco: 'rgba(255,154,174,.09)'
    }
  };

  function nfmt(n) { return Number(n || 0).toLocaleString('ko-KR'); }

  /* ── 연도 목록: 기록이 있는 해 + 올해(2026) — 내림차순 ── */
  function years(ctx) {
    const d = (ctx && ctx.data) || {};
    const set = new Set();
    const addFrom = (list) => (list || []).forEach(m => { const ds = ctx.h.memoryDate(m) || ''; if (/^\d{4}/.test(ds)) set.add(ds.slice(0, 4)); });
    addFrom(d.memories); addFrom(d.places); addFrom(d.trips); addFrom(d.subs);
    const cur = String((ctx && ctx.today) || '').slice(0, 4);
    if (cur) set.add(cur);
    return [...set].sort().reverse();
  }
  function defaultYear(ctx) {
    const ys = years(ctx);
    const cur = String((ctx && ctx.today) || '').slice(0, 4);
    return ys.includes(cur) ? cur : (ys[0] || cur);
  }
  function validYear(ctx, y) {
    const ys = years(ctx);
    const v = String(y || '');
    return ys.includes(v) ? v : defaultYear(ctx);
  }

  /* 주소/지역 문자열에서 시·군·구 추출 (여행 레코드는 sido/sigungu 컬럼이 비고 region 텍스트만 있는 경우가 있다) */
  function regionPairFromText(text, h) {
    const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return null;
    if (parts.length >= 2 && h.SIDO_SET && h.SIDO_SET.has(parts[0]) && h.ALL_SIGUNGU_KEYS && h.ALL_SIGUNGU_KEYS.has(parts[0] + '|' + parts[1])) {
      return { sido: parts[0], sigungu: parts[1], key: parts[0] + '|' + parts[1], label: parts[0] + ' ' + parts[1] };
    }
    return null;
  }

  /* ── 한 해 집계 ──
     반환: { year, ddayTotal, ddayStart, records, trips, places, photos, regions,
             cost, topRating, topRatingName, topRegionName, topRegionCount, topMonth, topMonthCount,
             photoIds, months, hasAny } */
  function compute(ctx, year) {
    const h = ctx.h;
    const data = ctx.data || {};
    const Y = String(year);
    const today = String(ctx.today || '');
    const curY = today.slice(0, 4);
    const inYear = m => (h.memoryDate(m) || '').slice(0, 4) === Y;

    /* D+ 함께한 날 — 대표 시작일(dday:main) 기준. 올해는 오늘까지, 지난해는 그 해 12/31 까지 */
    let ddayTotal = 0, ddayStart = '';
    const main = h.mainDday ? h.mainDday() : null;
    if (main && /^\d{4}-\d{2}-\d{2}$/.test(String(main.start_date || ''))) {
      ddayStart = String(main.start_date);
      if (Y === curY) { const n = h.diffDaysDs(today, ddayStart) + 1; ddayTotal = n > 0 ? n : 0; }
      else if (Y < curY) { const n = h.diffDaysDs(Y + '-12-31', ddayStart) + 1; ddayTotal = n > 0 ? n : 0; }
    }

    const memories = (data.memories || []).filter(inYear);
    const trips = (data.trips || []).filter(inYear);
    const places = (data.places || []).filter(inYear);
    const subs = (data.subs || []).filter(inYear);
    const visitedPlaces = places.filter(m => h.placeParse(m).status !== 'want');

    /* 사진(중복 id 제외) */
    const photoSet = new Set();
    const addPhotos = list => (list || []).forEach(m => (m.photos || []).forEach(ph => { const id = ph && (typeof ph === 'string' ? ph : ph.id); if (id) photoSet.add(String(id)); }));
    addPhotos(memories); addPhotos(trips); addPhotos(places); addPhotos(subs);
    const photos = photoSet.size;

    /* 다녀온 지역(시·군·구) · 최다 방문 지역 */
    const sgSet = new Set();
    const regionCount = new Map();
    const countRegion = (label, key) => { if (!label) return; regionCount.set(key, { label, count: (regionCount.get(key) || { label, count: 0 }).count + 1 }); };
    const addRegion = m => {
      const sd = String(m.sido || '').trim(), sg = String(m.sigungu || '').trim();
      if (sd && h.SIDO_SET && h.SIDO_SET.has(sd) && sg && h.ALL_SIGUNGU_KEYS && h.ALL_SIGUNGU_KEYS.has(sd + '|' + sg)) {
        sgSet.add(sd + '|' + sg);
        countRegion(sd + ' ' + sg, sd + '|' + sg);
      } else if (sd && h.SIDO_SET && h.SIDO_SET.has(sd)) {
        countRegion(sd, sd);
      } else {
        const rp = regionPairFromText(m.location || m.region || '', h);
        if (rp) { sgSet.add(rp.key); countRegion(rp.label, rp.key); }
      }
    };
    memories.forEach(addRegion);
    places.forEach(addRegion);
    /* __sub__ 세부 기록의 시·군·구는 봉투(sido·sigungu) 안에 있다 — 컬럼이 아니라 subParse 결과를 본다 */
    subs.forEach(m => { const ss = h.subParse ? h.subParse(m) : null; if (ss && ss.sido) addRegion(ss); else addRegion(m); });
    trips.forEach(m => { const t = h.tripParse(m); if (m.sido) addRegion(m); else { const rp = regionPairFromText(t.region || m.location || '', h); if (rp) { sgSet.add(rp.key); countRegion(rp.label, rp.key); } } });
    const regions = sgSet.size;
    let topRegionName = '', topRegionCount = 0;
    for (const v of regionCount.values()) { if (v.count > topRegionCount) { topRegionCount = v.count; topRegionName = v.label; } }

    /* 총 여행 경비 (입력된 경우) */
    let cost = 0;
    trips.forEach(m => { try { const c = h.tripCostTotal(m.id); cost += (c && c.total) || 0; } catch (e) { } });

    /* 최고 별점 (맛집 평가 평균 우선 · 통합 기록 별점 포함) */
    let topRating = 0, topRatingName = '';
    visitedPlaces.forEach(m => {
      let r = 0;
      try { const rs = h.placeRateSummary(m.id); r = (rs && rs.count) ? rs.avg : (Number(h.placeParse(m).rating) || 0); } catch (e) { r = 0; }
      if (r > topRating) { topRating = r; topRatingName = String(m.title || '맛집'); }
    });
    memories.forEach(m => {
      const ex = h.memExtra ? h.memExtra(m) : null;
      const r = Number(ex && ex.rating) || 0;
      if (r > topRating) { topRating = r; topRatingName = String(m.title || '기록'); }
    });

    /* 가장 많이 기록한 달 */
    const months = new Array(12).fill(0);
    memories.forEach(m => { const mm = Number((h.memoryDate(m) || '').slice(5, 7)); if (mm >= 1 && mm <= 12) months[mm - 1]++; });
    let topMonth = 0, topMonthCount = 0;
    months.forEach((n, i) => { if (n > topMonthCount) { topMonthCount = n; topMonth = i + 1; } });

    /* 대표 사진 1~4장 — 여행 대표(cover_id) 우선, 이어서 사진 있는 기록·맛집·세부 기록 최신순 */
    const photoIds = [];
    const pushId = id => { const s = id ? String(id) : ''; if (s && !photoIds.includes(s) && photoIds.length < 4) photoIds.push(s); };
    const dateOf = m => h.memoryDate(m) || '';
    const byDesc = (a, b) => String(dateOf(b)).localeCompare(String(dateOf(a))) || String(b.created_at || '').localeCompare(String(a.created_at || ''));
    const photoIdOf = ph => ph && (typeof ph === 'string' ? ph : ph.id);
    trips.slice().sort(byDesc).forEach(m => { const t = h.tripParse(m); let cid = ''; try { cid = h.tripCoverPhotoId(m, t) || ''; } catch (e) { cid = ''; } pushId(cid); });
    /* v78 — ⭐ 일반 기록·맛집 대표 사진(cover_id) 도 연말 결산 대표 콜라주에 우선 노출 */
    const recCover = m => { try { return (h.recordCoverPhotoId ? h.recordCoverPhotoId(m) : '') || ''; } catch (e) { return ''; } };
    memories.slice().sort(byDesc).forEach(m => pushId(recCover(m)));
    places.slice().sort(byDesc).forEach(m => pushId(recCover(m)));
    trips.slice().sort(byDesc).forEach(m => (m.photos || []).forEach(ph => pushId(photoIdOf(ph))));
    memories.slice().sort(byDesc).forEach(m => (m.photos || []).forEach(ph => pushId(photoIdOf(ph))));
    places.slice().sort(byDesc).forEach(m => (m.photos || []).forEach(ph => pushId(photoIdOf(ph))));
    subs.slice().sort(byDesc).forEach(m => (m.photos || []).forEach(ph => pushId(photoIdOf(ph))));

    return {
      year: Y, ddayTotal, ddayStart,
      records: memories.length, trips: trips.length, places: visitedPlaces.length, photos, regions,
      cost, topRating, topRatingName, topRegionName, topRegionCount, topMonth, topMonthCount,
      photoIds, months,
      hasAny: !!(memories.length || trips.length || places.length || subs.length),
    };
  }

  /* ── DOM 요약 칩 목록 (모달 안 · 스크린 리더/대비 검사용) ── */
  function chipsOf(s) {
    const out = [];
    if (s.ddayTotal > 0) out.push({ k: 'dday', ico: '💕', label: '함께한 날', val: `${nfmt(s.ddayTotal)}일째` });
    out.push({ k: 'records', ico: '📝', label: '그해 기록', val: `${nfmt(s.records)}건` });
    out.push({ k: 'trips', ico: '🧳', label: '여행', val: `${nfmt(s.trips)}번` });
    out.push({ k: 'places', ico: '🍽️', label: '맛집·카페', val: `${nfmt(s.places)}곳` });
    out.push({ k: 'photos', ico: '📷', label: '사진', val: `${nfmt(s.photos)}장` });
    out.push({ k: 'regions', ico: '📍', label: '다녀온 지역', val: `${nfmt(s.regions)}곳` });
    if (s.cost > 0) out.push({ k: 'cost', ico: '💸', label: '여행 경비', val: nfmt(s.cost) + '원' });
    if (s.topRating > 0) out.push({ k: 'rating', ico: '⭐', label: '최고 별점', val: `${Number(s.topRating).toFixed(1)} · ${s.topRatingName}` });
    if (s.topRegionName) out.push({ k: 'topregion', ico: '🏆', label: '최다 방문 지역', val: `${s.topRegionName} (${s.topRegionCount}개)` });
    return out;
  }

  function modalHTML(arg) {
    const year = String(arg.year), ys = arg.years || [year], s = arg.summary;
    const opts = ys.map(y => `<option value="${y}"${y === year ? ' selected' : ''}>${y}년</option>`).join('');
    const head = `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-recap-modal" id="recap-modal" role="dialog" aria-modal="true" aria-labelledby="recap-modal-title" data-year="${year}" data-records="${s.records}" data-trips="${s.trips}" data-places="${s.places}" data-photos="${s.photos}" data-regions="${s.regions}" data-cost="${s.cost}" data-rating="${s.topRating}" data-dday="${s.ddayTotal}" data-topregion="${escapeAttr(s.topRegionName)}">
      <div class="modal-head d-recap-head">
        <div class="d-recap-headtxt"><h3 class="modal-title" id="recap-modal-title">🎄 우리의 ${year} 결산</h3><p class="d-recap-sub">한 해 동안 함께 남긴 순간을 카드 한 장에 담았어요</p></div>
        <div class="d-recap-headright">
          <select class="select d-recap-year" id="recap-year-sel" data-change="recap-year" aria-label="결산 연도 선택">${opts}</select>
          <button type="button" class="icon-btn" data-act="modal-close" aria-label="결산 닫기" id="recap-close-x">✕</button>
        </div>
      </div>
      <div class="modal-body d-recap-body" id="recap-body">`;
    if (!s.hasAny) {
      return head + `<div class="d-recap-empty" id="recap-empty">${year}년에는 아직 남긴 기록이 없어요 · 기록·여행·맛집을 남기면 결산 카드가 자동으로 채워져요</div>
        <div class="modal-foot"><span class="spacer"></span><button type="button" class="btn" data-act="modal-close" id="recap-close-btn">닫기</button></div>
      </div></div></div>`;
    }
    const chips = chipsOf(s).map(c => `<span class="d-recap-chip" id="recap-chip-${c.k}"><span class="d-recap-chip-ico" aria-hidden="true">${c.ico}</span><span class="d-recap-chip-lbl">${escapeAttr(c.label)}</span><b class="d-recap-chip-val">${escapeAttr(c.val)}</b></span>`).join('');
    return head + `
        <div class="d-recap-preview"><canvas id="recap-card-canvas" width="1080" height="1350" aria-label="우리의 ${year} 결산 카드 미리보기"></canvas></div>
        <div class="d-recap-chips" id="recap-chips">${chips}</div>
        <div class="d-recap-actions">
          <button type="button" class="btn btn-primary" data-act="recap-save-png" id="recap-save-png-btn">💾 이미지 저장 (PNG)</button>
          <button type="button" class="btn" data-act="recap-share" id="recap-share-btn">📤 공유하기</button>
        </div>
        <p class="d-recap-note">🔒 기록은 이 기기 안에서만 집계돼요 · 카드에는 사진·숫자만 담겨요</p>
        <div class="modal-foot"><span class="spacer"></span><button type="button" class="btn" data-act="modal-close" id="recap-close-btn">닫기</button></div>
      </div></div></div>`;
  }
  function escapeAttr(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* ── canvas 렌더 (1080×1350) ── */
  const FONT = '"Apple SD Gothic Neo","Noto Sans KR","Noto Sans CJK KR","Malgun Gothic",sans-serif';
  function rrPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath(); ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath();
  }
  function wrapLines(ctx, text, maxW) {
    const out = []; let line = '';
    for (const ch of String(text == null ? '' : text)) {
      if (ch === '\n') { out.push(line); line = ''; continue; }
      const t = line + ch;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = ch; } else line = t;
    }
    if (line) out.push(line);
    return out;
  }
  function fitText(ctx, text, maxW) {
    const s = String(text == null ? '' : text);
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

  function drawCard(canvas, s, imgs, dark) {
    const W = 1080, H = 1350;
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    const ctx = canvas.getContext('2d');
    const P = dark ? PALETTE.dark : PALETTE.light;
    const im = (imgs || []).filter(Boolean).slice(0, 4);

    /* 배경 그라디언트 + 장식 원 */
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, P.bg1); g.addColorStop(0.55, P.bg2); g.addColorStop(1, P.bg3);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = P.deco;
    ctx.beginPath(); ctx.arc(W - 90, 60, 240, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(30, H - 30, 200, 0, Math.PI * 2); ctx.fill();
    /* 작은 눈송이 점 (결정적 배치) */
    ctx.fillStyle = P.deco;
    [[140, 60, 7], [420, 34, 5], [690, 74, 8], [900, 150, 5], [1010, 250, 6], [60, 320, 5], [1030, 1240, 6], [40, 1200, 5]].forEach(p => { ctx.beginPath(); ctx.arc(p[0], p[1], p[2], 0, Math.PI * 2); ctx.fill(); });

    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = P.brand; ctx.font = `800 30px ${FONT}`;
    ctx.fillText(`우리, 기록 · ${s.year} 결산`, 72, 84);
    ctx.fillStyle = P.ink; ctx.font = `900 80px ${FONT}`;
    ctx.fillText(fitText(ctx, `우리의 ${s.year}`, W - 144), 72, 176);
    ctx.fillStyle = P.sub; ctx.font = `700 30px ${FONT}`;
    const subTxt = s.ddayTotal > 0 ? `처음 만난 날부터 ${nfmt(s.ddayTotal)}일 · ${s.year}년 한 해` : `${s.year}년 한 해 우리의 기록`;
    ctx.fillText(fitText(ctx, subTxt, W - 144), 72, 230);

    /* 메인 패널 */
    const px = 48, py = 266, pw = W - 96, ph = 1036;
    ctx.fillStyle = P.panel; rrPath(ctx, px, py, pw, ph, 44); ctx.fill();
    ctx.strokeStyle = P.panelLine; ctx.lineWidth = 3; rrPath(ctx, px, py, pw, ph, 44); ctx.stroke();

    const cx = px + 30, cw = pw - 60;
    let cy = py + 28;
    const collH = 400;

    /* 사진 콜라주 1~4장 */
    if (!im.length) {
      const fg = ctx.createLinearGradient(cx, cy, cx + cw, cy + collH);
      fg.addColorStop(0, P.fallback1); fg.addColorStop(1, P.fallback2);
      ctx.fillStyle = fg; rrPath(ctx, cx, cy, cw, collH, 26); ctx.fill();
      ctx.fillStyle = P.fallbackNote; ctx.font = `900 110px ${FONT}`; ctx.textAlign = 'center';
      ctx.fillText(s.year, cx + cw / 2, cy + collH / 2 + 12);
      ctx.font = `700 28px ${FONT}`;
      ctx.fillText('우리의 한 해 · 함께한 순간들', cx + cw / 2, cy + collH / 2 + 72);
      ctx.textAlign = 'left';
      cy += collH + 18;
    } else if (im.length === 1) {
      coverImage(ctx, im[0], cx, cy, cw, collH, 26); cy += collH + 18;
    } else if (im.length === 2) {
      const gap = 14, w = (cw - gap) / 2;
      coverImage(ctx, im[0], cx, cy, w, collH, 24); coverImage(ctx, im[1], cx + w + gap, cy, w, collH, 24); cy += collH + 18;
    } else if (im.length === 3) {
      const gap = 14, big = Math.round(cw * 0.58), sm = cw - big - gap, h2 = (collH - gap) / 2;
      coverImage(ctx, im[0], cx, cy, big, collH, 24);
      coverImage(ctx, im[1], cx + big + gap, cy, sm, h2, 20);
      coverImage(ctx, im[2], cx + big + gap, cy + h2 + gap, sm, h2, 20);
      cy += collH + 18;
    } else {
      const gap = 14, w = (cw - gap) / 2, h = (collH - gap) / 2;
      coverImage(ctx, im[0], cx, cy, w, h, 22); coverImage(ctx, im[1], cx + w + gap, cy, w, h, 22);
      coverImage(ctx, im[2], cx, cy + h + gap, w, h, 22); coverImage(ctx, im[3], cx + w + gap, cy + h + gap, w, h, 22);
      cy += collH + 18;
    }

    /* 숫자 타일 3열 × 2행 */
    const tiles = [];
    if (s.ddayTotal > 0) tiles.push({ ico: '💕', label: '함께한 날', num: nfmt(s.ddayTotal), unit: '일째' });
    tiles.push({ ico: '📝', label: '그해 기록', num: nfmt(s.records), unit: '건' });
    tiles.push({ ico: '🧳', label: '여행', num: nfmt(s.trips), unit: '번' });
    tiles.push({ ico: '🍽️', label: '맛집·카페', num: nfmt(s.places), unit: '곳' });
    tiles.push({ ico: '📷', label: '사진', num: nfmt(s.photos), unit: '장' });
    tiles.push({ ico: '📍', label: '다녀온 지역', num: nfmt(s.regions), unit: '곳' });
    const cols = 3, tgap = 14, th = 138;
    const tw = (cw - tgap * (cols - 1)) / cols;
    tiles.slice(0, 6).forEach((t, i) => {
      const tx = cx + (i % cols) * (tw + tgap), ty = cy + Math.floor(i / cols) * (th + tgap);
      ctx.fillStyle = P.tile; rrPath(ctx, tx, ty, tw, th, 22); ctx.fill();
      ctx.strokeStyle = P.tileLine; ctx.lineWidth = 2; rrPath(ctx, tx, ty, tw, th, 22); ctx.stroke();
      ctx.fillStyle = P.tileLabel; ctx.font = `700 25px ${FONT}`;
      ctx.fillText(fitText(ctx, t.label, tw - 78), tx + 18, ty + 38);
      ctx.font = `600 30px ${FONT}`; ctx.textAlign = 'right';
      ctx.fillText(t.ico, tx + tw - 16, ty + 42); ctx.textAlign = 'left';
      ctx.fillStyle = P.tileNum; ctx.font = `900 56px ${FONT}`;
      const numTxt = fitText(ctx, t.num, tw - 80);
      ctx.fillText(numTxt, tx + 18, ty + 108);
      const nw = ctx.measureText(numTxt).width;
      ctx.fillStyle = P.tileLabel; ctx.font = `700 24px ${FONT}`;
      ctx.fillText(t.unit, tx + 18 + nw + 6, ty + 108);
    });
    cy += Math.ceil(Math.min(6, tiles.length) / cols) * (th + tgap) + 2;

    /* 하이라이트 줄 (입력된 것만) */
    const rows = [];
    if (s.cost > 0) rows.push(['💸', '올해 여행 경비', nfmt(s.cost) + '원']);
    if (s.topRating > 0) rows.push(['⭐', '최고 별점', `${Number(s.topRating).toFixed(1)} · ${s.topRatingName}`]);
    if (s.topRegionName) rows.push(['🏆', '최다 방문 지역', `${s.topRegionName} (${s.topRegionCount}개)`]);
    if (s.topMonthCount > 0) rows.push(['📅', '가장 많이 기록한 달', `${s.topMonth}월 (${s.topMonthCount}건)`]);
    const rowH = 50, maxY = py + ph - 30;
    for (const r of rows) {
      if (cy + rowH > maxY) break;
      ctx.fillStyle = P.divider; ctx.fillRect(cx, cy + 2, cw, 2);
      ctx.font = `700 27px ${FONT}`;
      ctx.fillStyle = P.sub; ctx.fillText(r[0] + ' ' + r[1], cx + 4, cy + 36);
      ctx.fillStyle = P.highlight; ctx.font = `800 28px ${FONT}`; ctx.textAlign = 'right';
      ctx.fillText(fitText(ctx, r[2], cw * 0.5), cx + cw - 4, cy + 36); ctx.textAlign = 'left';
      cy += rowH;
    }

    /* 브랜드 */
    ctx.fillStyle = P.brand; ctx.font = `800 26px ${FONT}`; ctx.textAlign = 'right';
    ctx.fillText('우리, 기록 💑', W - 56, H - 18); ctx.textAlign = 'left';
    return { width: W, height: H };
  }

  function fileName(year) { return `우리-기록-${year}-결산.png`; }

  /* WCAG 대비 계산 — 테스트·검증용 (PALETTE 색 조합이 4.5 이상인지 확인) */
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

  window.OurLogRecap = {
    VERSION, PALETTE, years, defaultYear, validYear, compute, chipsOf, modalHTML, drawCard, fileName, contrast,
  };
})();
