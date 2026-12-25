/* 「우리, 기록」 — 팩 A ⑥ 🔁 같은 맛집 방문 횟수 · 이전 별점/한줄평 변화 묶어 보기 모듈 (features/revisit.js)
 *  · 같은 가게를 여러 번 기록했을 때 "3번째 방문 · 첫 방문 2026.05.12 · ★4→5"처럼 묶어서 보여 준다.
 *  · 묶는 기준: 장소명 정규화(공백·괄호 지점명·'○○점/본점/지점' 접미사 제거) + 좌표 근접(기본 ≤ 80m).
 *      - 이름이 같아도 80m 넘게 떨어져 있으면 다른 지점으로 따로 묶는다 (스타벅스 교대점 ↔ 강남점).
 *      - 이름이 조금 달라도(한쪽이 다른 쪽을 포함) 80m 안이면 같은 곳으로 묶는다.
 *      - 좌표가 없는 기록은 이름이 같을 때만 묶는다.
 *  · 입력으로 DB 원본 레코드(__place__ · _plc 봉투 · _mem 봉투 · plc: location · __place_rate__ rates)와
 *    이미 정리된 평범한 객체({ id, title, date, rating, memo, author, lat, lng }) 둘 다 받는다.
 *  · DB 스키마·RPC 변경 0 · 쓰기 0 · 외부 요청 0. XSS 방지 esc() 전부 적용.
 *  · 사용법:
 *      const s = OurLogRevisit.visitSummary(placeId, places);   // 현재 보고 있는 기록의 방문 요약 | null
 *      el.innerHTML = OurLogRevisit.badgeHTML(s) + OurLogRevisit.historyCardHTML(s, { currentId: placeId });
 *      OurLogRevisit.bindHistory(el, id => openPlaceDetail(id));   // 이력 행 탭 → 그 방문 기록 열기
 */
(function () {
  'use strict';

  const SAME_RADIUS_M = 80;
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const round1 = n => Math.round(Number(n) * 10) / 10;
  const HANGUL = '\uAC00-\uD7A3';

  function validCoord(lat, lng) {
    if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return false;
    const a = Number(lat), b = Number(lng);
    return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
  }
  function haversineM(lat1, lng1, lat2, lng2) {
    const R = 6371000, toRad = d => d * Math.PI / 180;
    const dLat = toRad(Number(lat2) - Number(lat1)), dLng = toRad(Number(lng2) - Number(lng1));
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  /** 장소명 정규화 키 — 공백·괄호 안(지점명 등)·문장부호 제거, 끝의 지점 표기 제거, 소문자 */
  function normalizeName(name) {
    let s = String(name == null ? '' : name);
    try { if (s.normalize) s = s.normalize('NFKC'); } catch (e) { }
    s = s.replace(/[\(\（\[\【][^\)\）\]\】]*[\)\）\]\】]/g, ' ');     // 괄호 안: 지점명·별칭·설명
    s = s.replace(/\s+/g, ' ').trim();
    // 끝의 지점 표기 (앞에 공백이 있는 경우): "금문도 강화점" · "스타벅스 2호점" · "○○ 본점" · "○○ 지점"
    s = s.replace(new RegExp('\\s+(?:본점|지점|호점|[' + HANGUL + 'A-Za-z0-9]{1,10}점)$'), '');
    // 공백 없이 붙은 본점·지점·호점 표기만 안전하게 제거 (이름이 2자 이상 남을 때만)
    s = s.replace(new RegExp('(?:본점|지점|호점)$'), m => (s.length - m.length >= 2 ? '' : m));
    s = s.replace(/[\s\-_·.,'"~!?]+/g, '');
    s = s.toLowerCase();
    return s;
  }

  function ymdOf(v) {
    const m = String(v == null ? '' : v).trim().match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (!m) return '';
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  function toRating(v) {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return 0;
    return round1(Math.max(0, Math.min(5, n)));
  }
  function toCoord(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return isFinite(n) ? n : null;
  }

  /** plc:cat=맛집;rating=4;status=visited;revisit=yes → { cat, rating } */
  function parsePlaceLoc(loc) {
    const out = { cat: '', rating: 0 };
    const s = String(loc == null ? '' : loc);
    if (s.indexOf('plc:') !== 0) return out;
    s.slice(4).split(';').forEach(seg => {
      const i = seg.indexOf('='); if (i < 0) return;
      const k = seg.slice(0, i).trim(), v = seg.slice(i + 1).trim();
      if (k === 'cat') out.cat = v;
      else if (k === 'rating') out.rating = toRating(v);
    });
    return out;
  }
  function parseEnvelope(raw) {
    if (typeof raw !== 'string') return null;
    const t = raw.trim();
    if (t.charAt(0) !== '{') return null;
    try {
      const o = JSON.parse(t);
      if (o && typeof o === 'object' && (o._plc === 1 || o._mem === 1)) return o;
    } catch (e) { }
    return null;
  }

  /**
   * 레코드 1개 정리 — DB 원본(__place__·일반 기록)과 이미 정리된 평범한 객체 모두 허용.
   * 반환: { id, title, key, date, rating, memo, author, cat, lat, lng, valid, seq }
   */
  function normalizePlace(rec, opts) {
    if (!rec || typeof rec !== 'object') return null;
    const env = parseEnvelope(rec.memo);
    const loc = parsePlaceLoc(rec.location);
    const title = String(rec.place || rec.title || rec.name || '').trim().slice(0, 120);
    const coords = rec.coords && typeof rec.coords === 'object' ? rec.coords : null;
    const rawLat = rec.lat != null ? rec.lat : (rec.latitude != null ? rec.latitude : (coords ? coords.lat : null));
    const rawLng = rec.lng != null ? rec.lng : (rec.longitude != null ? rec.longitude : (coords ? coords.lng : null));
    const okCoord = validCoord(rawLat, rawLng);
    const lat = okCoord ? Number(rawLat) : null;
    const lng = okCoord ? Number(rawLng) : null;

    let cat = String(rec.cat || '').trim();
    if (!cat && env && env._mem && env.cat) cat = String(env.cat).trim();
    if (!cat && loc.cat) cat = loc.cat;

    let rating = toRating(rec.rating);
    if (!rating && rec.rateAvg != null) rating = toRating(rec.rateAvg);
    if (!rating && loc.rating) rating = loc.rating;
    if (!rating && env && env._plc !== 1 && env.rating != null) rating = toRating(env.rating);

    let memo = '';
    if (rec.review != null && String(rec.review).trim()) memo = String(rec.review).trim();
    else if (env) memo = String(env.review != null && String(env.review).trim() ? env.review : (env.memo || '')).trim();
    else if (rec.memo != null) memo = String(rec.memo).trim();
    if (memo.length > 300) memo = memo.slice(0, 300);

    const date = ymdOf(rec.date || rec.dateStr || rec.start_date || rec.created_at || (rec.createdAt || ''));
    const id = String(rec.id != null ? rec.id : (rec.placeId != null ? rec.placeId : ''));
    return {
      id,
      title,
      key: normalizeName(title),
      date,
      rating,
      memo,
      author: String(rec.author || rec.author_label || '').trim(),
      cat,
      lat, lng,
      valid: okCoord,
    };
  }

  /** __place_rate__ 레코드들 → { placeId: { avg, count } } (1인 1레코드 · 별점 있는 것만 평균) */
  function rateAvgByPlace(rates) {
    const acc = Object.create(null);
    (Array.isArray(rates) ? rates : []).forEach(r => {
      if (!r || typeof r !== 'object') return;
      const pid = String(r.location || r.placeId || '');
      if (!pid) return;
      let rating = 0;
      try {
        const o = JSON.parse(String(r.memo || '').trim());
        if (o && typeof o === 'object') rating = toRating(o.r != null ? o.r : o.rating);
      } catch (e) { }
      if (!acc[pid]) acc[pid] = { sum: 0, count: 0 };
      if (rating > 0) { acc[pid].sum += rating; acc[pid].count += 1; }
    });
    const out = Object.create(null);
    Object.keys(acc).forEach(pid => { if (acc[pid].count > 0) out[pid] = { avg: round1(acc[pid].sum / acc[pid].count), count: acc[pid].count }; });
    return out;
  }

  /**
   * 입력 배열 정리. 입력은 배열 또는 { places, rates } (rates = __place_rate__ 레코드 배열).
   * 각 레코드에 자체 별점이 있으면 그 값을 쓰고, 없을 때만 __place_rate__ 평균을 빌린다.
   */
  function normalizePlaces(input, opts) {
    let places = input, rates = (opts && opts.rates) || null;
    if (input && !Array.isArray(input) && typeof input === 'object') {
      places = input.places || input.records || [];
      rates = input.rates || rates;
    }
    if (!Array.isArray(places)) return [];
    const rateMap = rates && Array.isArray(rates) ? rateAvgByPlace(rates) : null;
    const out = [];
    for (let i = 0; i < places.length; i++) {
      const n = normalizePlace(places[i], opts);
      if (!n) continue;
      n.seq = i;
      if (!n.rating && rateMap && n.id && rateMap[n.id]) { n.rating = rateMap[n.id].avg; n.rateCount = rateMap[n.id].count; }
      out.push(n);
    }
    return out;
  }

  function cmpChrono(a, b) {
    const ad = a.date || '', bd = b.date || '';
    if (ad && bd && ad !== bd) return ad < bd ? -1 : 1;
    if (ad && !bd) return -1;
    if (!ad && bd) return 1;
    return (a.seq - b.seq) || String(a.id).localeCompare(String(b.id));
  }

  function matchGroup(v, g, radius) {
    let dist = null;
    if (v.valid && g.coords.length) {
      dist = Infinity;
      for (const c of g.coords) { const d = haversineM(v.lat, v.lng, c.lat, c.lng); if (d < dist) dist = d; }
    }
    const sameName = !!(v.key && g.keys.has(v.key));
    if (sameName) {
      if (dist === null || dist <= radius) return { dist: dist === null ? radius : dist, how: 'name' };
      return null; // 이름은 같지만 멀리 떨어짐 → 다른 지점
    }
    let loose = false;
    if (v.key) {
      for (const k of g.keys) {
        if (v.key.length >= 2 && k.length >= 2 && (v.key.indexOf(k) >= 0 || k.indexOf(v.key) >= 0)) { loose = true; break; }
      }
    }
    if (loose && dist !== null && dist <= radius) return { dist, how: 'name+near' };
    if (!v.key && !g.keys.size && dist !== null && dist <= radius) return { dist, how: 'near' };
    return null; // 이름이 다르면 아무리 가까워도 다른 가게 (옆 가게 오합침 방지)
  }

  function buildGroup(g) {
    const visits = g.members.map((v, i) => ({
      id: v.id, title: v.title, date: v.date, rating: v.rating, memo: v.memo, author: v.author, cat: v.cat,
      lat: v.lat, lng: v.lng, visitIndex: i + 1,
    }));
    const first = visits[0] || null;
    const latest = visits[visits.length - 1] || null;
    let firstDate = '', latestDate = '';
    visits.forEach(v => { if (v.date) { if (!firstDate) firstDate = v.date; latestDate = v.date; } });
    const firstRating = first && first.rating > 0 ? first.rating : 0;
    const latestRating = latest && latest.rating > 0 ? latest.rating : 0;
    const overallDelta = (firstRating > 0 && latestRating > 0) ? round1(latestRating - firstRating) : null;
    return {
      key: g.key,
      name: (visits.find(v => v.title) || {}).title || g.name || '장소',
      count: visits.length,
      placeIds: visits.map(v => v.id),
      visits,
      history: visits,
      firstDate, latestDate, firstRating, latestRating, overallDelta,
    };
  }

  function buildGroups(normList, radius) {
    const sorted = normList.slice().sort(cmpChrono);
    const groups = [];
    for (const v of sorted) {
      let pick = null, pickDist = Infinity;
      for (const g of groups) {
        const m = matchGroup(v, g, radius);
        if (m && m.dist < pickDist) { pick = g; pickDist = m.dist; }
      }
      if (!pick) {
        pick = { key: v.key || ('g' + groups.length), name: v.title, keys: new Set(), members: [], coords: [] };
        groups.push(pick);
      }
      pick.members.push(v);
      if (v.key) pick.keys.add(v.key);
      if (v.valid) pick.coords.push({ lat: v.lat, lng: v.lng });
      if (!pick.name && v.title) pick.name = v.title;
    }
    return groups.map(buildGroup).sort((a, b) => {
      const ad = a.latestDate || '', bd = b.latestDate || '';
      if (ad && bd && ad !== bd) return ad < bd ? 1 : -1;
      if (ad && !bd) return -1;
      if (!ad && bd) return 1;
      return (b.count - a.count) || String(a.name).localeCompare(String(b.name), 'ko') || String(a.key).localeCompare(String(b.key));
    });
  }

  /**
   * 같은 맛집 방문 이력 묶기 — 최근 방문순(같은 날짜면 방문 횟수 많은 순).
   * @returns {Array<{key,name,count,placeIds,visits,history,firstDate,latestDate,firstRating,latestRating,overallDelta}>}
   */
  function groupVisits(places, opts) {
    const radius = (opts && isFinite(Number(opts.sameRadiusM)) && Number(opts.sameRadiusM) >= 0) ? Number(opts.sameRadiusM) : SAME_RADIUS_M;
    return buildGroups(normalizePlaces(places, opts), radius);
  }

  /**
   * 현재 기록(placeId)의 방문 요약.
   * @returns {null | {found, placeId, groupKey, name, count, visitIndex, date, rating, memo, author,
   *   prevId, prevDate, prevRating, prevMemo, ratingDelta, overallDelta, memoChanged,
   *   firstDate, latestDate, firstRating, latestRating, history}}
   */
  function visitSummary(placeId, allPlaces, opts) {
    const pid = String(placeId == null ? '' : placeId);
    if (!pid) return null;
    const radius = (opts && isFinite(Number(opts.sameRadiusM)) && Number(opts.sameRadiusM) >= 0) ? Number(opts.sameRadiusM) : SAME_RADIUS_M;
    const list = normalizePlaces(allPlaces, opts);
    const groups = buildGroups(list, radius);
    const g = groups.find(x => x.visits.some(v => v.id === pid));
    if (!g) return null;
    const idx = g.visits.findIndex(v => v.id === pid);
    const cur = g.visits[idx];
    const prev = idx > 0 ? g.visits[idx - 1] : null;
    const ratingDelta = (prev && prev.rating > 0 && cur.rating > 0) ? round1(cur.rating - prev.rating) : null;
    const memoChanged = !!(prev && prev.memo && cur.memo && prev.memo !== cur.memo);
    return {
      found: true,
      placeId: cur.id,
      groupKey: g.key,
      name: g.name,
      count: g.count,
      visitIndex: idx + 1,
      id: cur.id,
      title: cur.title,
      date: cur.date,
      rating: cur.rating,
      memo: cur.memo,
      author: cur.author,
      prevId: prev ? prev.id : '',
      prevDate: prev ? prev.date : '',
      prevRating: prev ? prev.rating : 0,
      prevMemo: prev ? prev.memo : '',
      ratingDelta,
      overallDelta: g.overallDelta,
      memoChanged,
      firstDate: g.firstDate,
      latestDate: g.latestDate,
      firstRating: g.firstRating,
      latestRating: g.latestRating,
      history: g.visits.map(v => ({
        id: v.id, title: v.title, date: v.date, rating: v.rating, memo: v.memo, author: v.author,
        visitIndex: v.visitIndex, isCurrent: v.id === cur.id,
      })),
    };
  }

  function fmtDate(ds) {
    const s = String(ds == null ? '' : ds).trim();
    const m = s.match(/^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (!m) return s;
    return `${m[1]}.${String(m[2]).padStart(2, '0')}.${String(m[3]).padStart(2, '0')}`;
  }
  function fmtRating(n) {
    const v = Number(n);
    if (!isFinite(v)) return '';
    return Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1);
  }
  function starsText(n) {
    const k = Math.max(0, Math.min(5, Math.round(Number(n) || 0)));
    return '★'.repeat(k) + '☆'.repeat(5 - k);
  }
  function deltaDir(d) {
    if (d === null || d === undefined) return '';
    const n = Number(d);
    if (!isFinite(n)) return '';
    return n > 0 ? 'up' : (n < 0 ? 'down' : 'same');
  }

  /** 🔁 방문 배지 — 첫 방문(1회)은 '', opts.showFirst 면 '첫 방문' 배지 */
  function badgeHTML(summary, opts) {
    if (!summary || !summary.found) return '';
    const o = opts || {};
    const n = Number(summary.count) || 0;
    if (n < 2 && !o.showFirst) return '';
    const idx = Number(summary.visitIndex) || n;
    const dir = deltaDir(summary.ratingDelta);
    const hasDelta = summary.ratingDelta !== null && summary.ratingDelta !== undefined && isFinite(Number(summary.ratingDelta));
    let deltaTxt = '';
    if (hasDelta) {
      deltaTxt = Number(summary.ratingDelta) === 0
        ? `★${fmtRating(summary.rating)} 유지`
        : `★${fmtRating(summary.prevRating)}→${fmtRating(summary.rating)}`;
    }
    const baseTxt = n < 2 ? '첫 방문' : `${idx}번째 방문`;
    const cls = 'pa-rv-badge' + (dir === 'up' ? ' is-up' : dir === 'down' ? ' is-down' : dir === 'same' ? ' is-same' : '');
    const aria = `${baseTxt}${deltaTxt ? ', 별점 ' + deltaTxt : ''} · 총 ${n}번 방문`;
    const title = `첫 방문 ${fmtDate(summary.firstDate) || '—'} · 최근 ${fmtDate(summary.latestDate) || '—'} · 총 ${n}번`;
    return `<span class="${cls}" id="${esc(o.id || 'pa-rv-badge')}" data-rv-count="${n}" data-rv-index="${idx}" data-rv-delta="${hasDelta ? Number(summary.ratingDelta) : ''}" data-rv-dir="${dir}" title="${esc(title)}" aria-label="${esc(aria)}"><span class="pa-rv-ico" aria-hidden="true">🔁</span><span class="pa-rv-txt">${esc(baseTxt)}</span>${deltaTxt ? `<span class="pa-rv-delta">${esc(deltaTxt)}</span>` : ''}</span>`;
  }

  /** 🗂️ 방문 이력 카드 — 상세 모달에 붙이는 타임라인(오래된 방문 → 최신). 행마다 data-rv-id */
  function historyCardHTML(summary, opts) {
    if (!summary || !summary.found || !Array.isArray(summary.history) || !summary.history.length) return '';
    const o = opts || {};
    const clickable = o.clickable !== false;
    const curId = String(o.currentId != null ? o.currentId : ((summary.history.find(h => h.isCurrent) || {}).id || ''));
    const n = Number(summary.count) || summary.history.length;
    const hasOverall = summary.overallDelta !== null && summary.overallDelta !== undefined && isFinite(Number(summary.overallDelta));
    let trend = '';
    if (hasOverall && n >= 2) {
      const od = Number(summary.overallDelta);
      if (od === 0) trend = `<span class="pa-rv-trend is-same">★${fmtRating(summary.latestRating)} 그대로</span>`;
      else trend = `<span class="pa-rv-trend ${od > 0 ? 'is-up' : 'is-down'}">★${fmtRating(summary.firstRating)} → ★${fmtRating(summary.latestRating)} ${od > 0 ? '▲' : '▼'}${fmtRating(Math.abs(od))}</span>`;
    }
    const rows = summary.history.map((v, i) => {
      const isCur = String(v.id) === curId;
      const prev = i > 0 ? summary.history[i - 1] : null;
      let chg = '';
      if (prev && prev.rating > 0 && v.rating > 0) {
        const d = round1(v.rating - prev.rating);
        if (d !== 0) chg = `<span class="pa-rv-rowchg ${d > 0 ? 'is-up' : 'is-down'}">${d > 0 ? '▲' : '▼'} ${fmtRating(Math.abs(d))}</span>`;
      }
      const stars = v.rating > 0
        ? `<span class="pa-rv-stars" aria-label="별점 ${fmtRating(v.rating)}점">${starsText(v.rating)} <b>${esc(fmtRating(v.rating))}</b></span>`
        : `<span class="pa-rv-stars is-none">별점 없음</span>`;
      const memo = v.memo
        ? `<span class="pa-rv-memo">${esc(v.memo)}</span>`
        : `<span class="pa-rv-memo is-none">한 줄 평 없음</span>`;
      const author = v.author ? `<span class="pa-rv-author">${esc(v.author)}</span>` : '';
      const inner = `<span class="pa-rv-idx" aria-hidden="true">${i + 1}</span>
          <span class="pa-rv-rbody">
            <span class="pa-rv-rtop"><span class="pa-rv-date">${esc(fmtDate(v.date) || '날짜 없음')}</span>${stars}${chg}${isCur ? '<span class="pa-rv-now">이번</span>' : ''}</span>
            ${memo}
            ${author ? `<span class="pa-rv-rmeta">${author}</span>` : ''}
          </span>
          <span class="pa-rv-arr" aria-hidden="true">›</span>`;
      const rowCls = 'pa-rv-row' + (isCur ? ' on' : '');
      const attrs = `data-rv-id="${esc(v.id)}" data-rv-idx="${i}" data-rv-visit="${i + 1}"${isCur ? ' aria-current="true"' : ''}`;
      const label = `${i + 1}번째 방문 · ${fmtDate(v.date) || '날짜 없음'}${v.rating > 0 ? ' · 별점 ' + fmtRating(v.rating) + '점' : ''}${isCur ? ' · 이번 기록' : ''}${clickable ? ' — 이 기록 보기' : ''}`;
      return clickable
        ? `<li class="pa-rv-li"><button type="button" class="${rowCls}" ${attrs} id="${esc(o.idPrefix || 'pa-rv-row')}-${i}" aria-label="${esc(label)}">${inner}</button></li>`
        : `<li class="pa-rv-li"><div class="${rowCls}" ${attrs}>${inner}</div></li>`;
    }).join('');
    const subBits = [`첫 방문 ${esc(fmtDate(summary.firstDate) || '—')}`];
    if (summary.latestDate && summary.latestDate !== summary.firstDate) subBits.push(`최근 ${esc(fmtDate(summary.latestDate))}`);
    return `<section class="pa-rv-card" id="${esc(o.id || 'pa-rv-card')}" data-rv-count="${n}" aria-labelledby="${esc(o.id || 'pa-rv-card')}-title">
        <div class="pa-rv-head">
          <h4 class="pa-rv-title" id="${esc(o.id || 'pa-rv-card')}-title">🔁 방문 이력</h4>
          <span class="pa-rv-count" id="${esc(o.id || 'pa-rv-card')}-count">총 ${n}번</span>
        </div>
        <p class="pa-rv-sub" id="${esc(o.id || 'pa-rv-card')}-sub">${subBits.join(' · ')}${trend ? ' ' + trend : ''}</p>
        <ol class="pa-rv-list" id="${esc(o.id || 'pa-rv-card')}-list">${rows}</ol>
      </section>`;
  }

  /** 이력 카드 클릭 연결 — root 안의 [data-rv-id] 를 누르면 onOpen(id, { id, idx }) */
  function bindHistory(rootEl, onOpen) {
    if (!rootEl || typeof rootEl.addEventListener !== 'function' || typeof onOpen !== 'function') return function () { };
    const handler = ev => {
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-rv-id]') : null;
      if (!t || (rootEl.contains && !rootEl.contains(t))) return;
      const id = t.getAttribute('data-rv-id') || '';
      if (!id) return;
      if (ev.preventDefault) ev.preventDefault();
      onOpen(id, { id, idx: Number(t.getAttribute('data-rv-idx')) || 0 });
    };
    rootEl.addEventListener('click', handler);
    return function () { try { rootEl.removeEventListener('click', handler); } catch (e) { } };
  }

  /** 컨테이너에 [배지 + 방문 이력 카드] 한 번에 채우기 — summary 없거나 첫 방문이면 배지/카드는 조용히 빈 문자열 */
  function fillInto(el, summary, opts) {
    if (!el) return '';
    const html = badgeHTML(summary, opts) + historyCardHTML(summary, opts);
    try { el.innerHTML = html; } catch (e) { }
    return html;
  }

  const api = {
    SAME_RADIUS_M, normalizeName, normalizePlace, normalizePlaces, groupVisits, visitSummary,
    badgeHTML, historyCardHTML, bindHistory, fillInto, fmtDate, fmtRating, starsText, haversineM, validCoord,
  };
  if (typeof window !== 'undefined') window.OurLogRevisit = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
