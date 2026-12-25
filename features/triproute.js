/* 우리, 기록 — 팩 C ② 여행 동선 지도 & 이동 거리 (features/triproute.js)
 *  · 여행 스팟 목록(DAY·순서·좌표)을 DAY 별로 묶어 구간 직선거리(Haversine)와 도보/차 추정 시간을 계산한다.
 *  · computeDayRoutes(spots) → { days:[{ day, label, date, spots, segments, totalDistM, totalWalkMin, totalDriveMin, … }], … }
 *  · cardHTML(routes)  : 동선 요약 카드 HTML (DAY 헤더 · 곳/km/시간 · 구간별 거리·도보·차)
 *  · mount(el, routes|spots) : 카카오맵 Polyline(DAY 색) + 번호 마커 CustomOverlay · clear()
 *  · 추정 기준: 도보 4km/h(67m/분) · 차 30km/h(500m/분) + 구간마다 정차 2분 · 15m 미만은 이동 없음(0분).
 *    직선거리 기준이므로 실제 도로 거리·시간과는 다르다(카드 하단 안내 문구에 명시).
 *  · DB 쓰기 0 · 외부 요청 0 · 모든 문자열 esc() · DAY 색은 흰 글자/어두운 글자 대비 ≥4.5.
 */
(function () {
  'use strict';

  const VERSION = 'packC-1';

  /* DAY 색 — light 는 흰 글자 대비 ≥4.5, dark 는 #1a1016 글자 대비 ≥4.5 (6일마다 반복) */
  const DAY_COLORS = {
    light: ['#be123c', '#1d4ed8', '#047857', '#b45309', '#6d28d9', '#0e7490'],
    dark: ['#ff8fa3', '#93c5fd', '#6ee7b7', '#fcd34d', '#c4b5fd', '#67e8f9']
  };
  const SPEED = { walkMpm: 67, driveMpm: 500, driveBaseMin: 2, minMoveM: 15 };
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

  function validCoord(lat, lng) {
    if (lat == null || lng == null || lat === '' || lng === '') return false;
    const a = Number(lat), b = Number(lng);
    return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
  }

  /* 두 위경도 사이 대권 거리(미터) */
  function haversine(lat1, lng1, lat2, lng2) {
    const a1 = Number(lat1), o1 = Number(lng1), a2 = Number(lat2), o2 = Number(lng2);
    if (![a1, o1, a2, o2].every(isFinite)) return 0;
    const dLat = toRad(a2 - a1), dLng = toRad(o2 - o1);
    const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function fmtDist(m) {
    if (m == null || !isFinite(m)) return '';
    const r = Math.round(Number(m));
    if (r < 1000) return Math.max(0, r) + 'm';
    const km = r / 1000;
    return (km >= 100 ? Math.round(km) : km.toFixed(1)) + 'km';
  }
  function fmtDuration(min) {
    const m = Math.max(0, Math.round(Number(min) || 0));
    if (m < 60) return m + '분';
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${h}시간 ${r}분` : `${h}시간`;
  }
  function fmtDateLabel(date) {
    const s = String(date || '');
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (!m) return s;
    return `${Number(m[2])}월 ${Number(m[3])}일`;
  }

  /* 구간 이동 추정 — 직선거리 기준 */
  function segTimes(distM) {
    const d = Math.max(0, Number(distM) || 0);
    if (d < SPEED.minMoveM) return { walkMin: 0, driveMin: 0 };
    const walkMin = Math.max(1, Math.round(d / SPEED.walkMpm));
    const driveMin = Math.round(d / SPEED.driveMpm) + SPEED.driveBaseMin;
    return { walkMin, driveMin };
  }

  function parseDayNo(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number' && isFinite(v)) return Math.max(0, Math.round(v));
    const s = String(v).trim();
    let m = /^day\s*0*(\d+)$/i.exec(s);
    if (m) return Number(m[1]);
    if (/^\d+$/.test(s)) return Number(s);
    return null;
  }

  /* ── DAY 별 구간 거리·시간 계산 ──
     spots: [{ id?, day?|dayNum?, date?, order?|ord?, title, lat, lng, time? }] */
  function computeDayRoutes(spots) {
    const list = (Array.isArray(spots) ? spots : []).map((s, i) => {
      const raw = s || {};
      const hasCoord = validCoord(raw.lat, raw.lng);
      const dayNo = parseDayNo(raw.day != null ? raw.day : raw.dayNum);
      const date = String(raw.date || '').slice(0, 10);
      const orderN = Number(raw.order != null ? raw.order : raw.ord);
      return {
        id: String(raw.id != null ? raw.id : ('spot-' + i)),
        title: String(raw.title != null ? raw.title : (raw.place != null ? raw.place : '장소')),
        time: raw.time ? String(raw.time) : (raw.startTime ? String(raw.startTime) : ''),
        dayNo, date,
        order: isFinite(orderN) ? orderN : i,
        orig: i,
        lat: hasCoord ? Number(raw.lat) : null,
        lng: hasCoord ? Number(raw.lng) : null,
        hasCoord
      };
    });

    const groups = new Map();
    list.forEach(s => {
      const key = s.dayNo != null ? ('d' + s.dayNo) : (s.date ? ('date:' + s.date) : 'all');
      let g = groups.get(key);
      if (!g) { g = { key, dayNo: s.dayNo, date: s.date, items: [] }; groups.set(key, g); }
      if (!g.date && s.date) g.date = s.date;
      g.items.push(s);
    });

    const ordered = Array.from(groups.values()).sort((a, b) => {
      if (a.dayNo != null && b.dayNo != null && a.dayNo !== b.dayNo) return a.dayNo - b.dayNo;
      if (a.date && b.date && a.date !== b.date) return a.date.localeCompare(b.date);
      return a.key.localeCompare(b.key);
    });

    const days = ordered.map((g, di) => {
      const items = g.items.slice().sort((a, b) => (a.order - b.order) || (a.orig - b.orig));
      const day = {
        key: g.key,
        day: g.dayNo,
        label: g.dayNo != null ? ('DAY ' + g.dayNo) : (g.date ? fmtDateLabel(g.date) : '전체'),
        date: g.date || '',
        color: DAY_COLORS.light[di % DAY_COLORS.light.length],
        colorDark: DAY_COLORS.dark[di % DAY_COLORS.dark.length],
        spots: [], segments: [], missing: [],
        numSpots: items.length, numCoords: 0,
        totalDistM: 0, totalWalkMin: 0, totalDriveMin: 0
      };
      items.forEach((s, i) => {
        const spot = { id: s.id, no: i + 1, title: s.title, time: s.time, lat: s.lat, lng: s.lng, hasCoord: s.hasCoord };
        day.spots.push(spot);
        if (s.hasCoord) day.numCoords++; else day.missing.push({ no: spot.no, title: spot.title });
      });
      for (let i = 0; i < day.spots.length - 1; i++) {
        const a = day.spots[i], b = day.spots[i + 1];
        if (!a.hasCoord || !b.hasCoord) continue;
        const distM = haversine(a.lat, a.lng, b.lat, b.lng);
        const t = segTimes(distM);
        const seg = {
          fromNo: a.no, toNo: b.no, fromTitle: a.title, toTitle: b.title,
          distM, walkMin: t.walkMin, driveMin: t.driveMin
        };
        day.segments.push(seg);
        day.totalDistM += distM; day.totalWalkMin += t.walkMin; day.totalDriveMin += t.driveMin;
      }
      return day;
    });

    const totals = days.reduce((acc, d) => {
      acc.spotCount += d.numSpots; acc.coordCount += d.numCoords;
      acc.totalDistM += d.totalDistM; acc.totalWalkMin += d.totalWalkMin; acc.totalDriveMin += d.totalDriveMin;
      acc.segmentCount += d.segments.length;
      return acc;
    }, { spotCount: 0, coordCount: 0, totalDistM: 0, totalWalkMin: 0, totalDriveMin: 0, segmentCount: 0 });

    return {
      days, dayCount: days.length,
      spotCount: totals.spotCount, coordCount: totals.coordCount, segmentCount: totals.segmentCount,
      totalDistM: totals.totalDistM, totalWalkMin: totals.totalWalkMin, totalDriveMin: totals.totalDriveMin,
      hasAny: totals.spotCount > 0, hasCoords: totals.coordCount > 0
    };
  }

  function asRoutes(input) { return input && Array.isArray(input.days) ? input : computeDayRoutes(input || []); }

  /* ── 동선 요약 카드 HTML ── */
  function cardHTML(input, opts) {
    opts = opts || {};
    const r = asRoutes(input);
    if (!r.spotCount) {
      return `<section class="d-tr-card d-tr-card-empty" id="triproute-card" data-days="0" data-spots="0" data-dist="0"><div class="d-tr-empty" id="triproute-empty">아직 동선을 만들 스팟이 없어요 · 장소를 추가하면 날짜별 이동 거리와 시간을 정리해 드려요</div></section>`;
    }
    const headMeta = `${r.dayCount > 1 ? r.dayCount + '일 · ' : ''}${r.spotCount}곳 · 총 ${fmtDist(r.totalDistM) || '0m'}`;
    const head = `<div class="d-tr-card-head"><h4 class="d-tr-card-title" id="triproute-card-title">🧭 ${esc(opts.title || '동선 요약')}</h4><span class="d-tr-card-total" id="triproute-total">${esc(headMeta)}</span></div>`;
    const daysHTML = r.days.map((d, di) => {
      const metaBits = [`${d.numSpots}곳`];
      if (d.segments.length) metaBits.push(`이동 ${fmtDist(d.totalDistM)}`, `🚶 ${fmtDuration(d.totalWalkMin)}`, `🚗 ${fmtDuration(d.totalDriveMin)}`);
      const segByNo = {};
      d.segments.forEach(s => { segByNo[s.fromNo] = s; });
      const steps = [];
      d.spots.forEach(s => {
        steps.push(`<li class="d-tr-spot${s.hasCoord ? '' : ' nocoord'}" data-no="${s.no}" id="triproute-spot-${di}-${s.no}"><span class="d-tr-stepno" style="--tr-c:${d.color};--tr-cd:${d.colorDark}" aria-hidden="true">${s.no}</span><span class="d-tr-steptitle">${esc(s.title)}${s.time ? ` <span class="d-tr-steptime">${esc(s.time)}</span>` : ''}${s.hasCoord ? '' : ' <span class="d-tr-nocoordmark">위치 없음</span>'}</span></li>`);
        const seg = segByNo[s.no];
        if (seg) {
          steps.push(`<li class="d-tr-seg" data-from="${seg.fromNo}" data-to="${seg.toNo}" data-dist="${Math.round(seg.distM)}" id="triproute-seg-${di}-${seg.fromNo}"><span class="d-tr-segline" aria-hidden="true">↳</span><span class="d-tr-segdist">${esc(fmtDist(seg.distM))}</span><span class="d-tr-segtime">🚶 ${esc(fmtDuration(seg.walkMin))} · 🚗 ${esc(fmtDuration(seg.driveMin))}</span></li>`);
        }
      });
      return `<section class="d-tr-day" data-day="${esc(String(d.day != null ? d.day : (d.date || di + 1)))}" data-spots="${d.numSpots}" data-dist="${Math.round(d.totalDistM)}" id="triproute-day-${di}">
        <div class="d-tr-dayhead"><span class="d-tr-daybadge" style="--tr-c:${d.color};--tr-cd:${d.colorDark}">${esc(d.label)}</span>${d.date ? `<span class="d-tr-daydate">${esc(fmtDateLabel(d.date))}</span>` : ''}<span class="d-tr-daymeta">${esc(metaBits.join(' · '))}</span></div>
        <ol class="d-tr-steps">${steps.join('')}</ol>
        ${d.missing.length ? `<div class="d-tr-missing" id="triproute-missing-${di}">위치가 없어 거리에서 빠진 곳: ${d.missing.map(m => esc(m.title)).join(', ')}</div>` : ''}
      </section>`;
    }).join('');
    const note = opts.showNote === false ? '' : `<p class="d-tr-note" id="triproute-note">거리·시간은 직선거리 기준 추정이에요 (도보 4km/h · 차 30km/h + 구간마다 2분)</p>`;
    return `<section class="d-tr-card" id="triproute-card" data-days="${r.dayCount}" data-spots="${r.spotCount}" data-coords="${r.coordCount}" data-dist="${Math.round(r.totalDistM)}">${head}${daysHTML}${note}</section>`;
  }

  /* ── 번호 마커 HTML ── */
  function pinHTML(day, spot, di) {
    return `<button type="button" class="d-tr-pin" data-tr-day="${di}" data-tr-no="${spot.no}" style="--tr-c:${day.color};--tr-cd:${day.colorDark}" id="triproute-pin-${di}-${spot.no}" aria-label="${esc(day.label)} ${spot.no}번 ${esc(spot.title)}">${spot.no}</button>`;
  }

  /* ═══════════ 카카오맵 Polyline + 번호 마커 ═══════════ */
  let state = null;
  let seq = 0;

  function clear() {
    seq++;
    if (!state) return;
    const st = state;
    state = null;
    for (const o of st.overlays) { try { o.setMap(null); } catch (e) { } }
    for (const l of st.polylines) { try { l.setMap(null); } catch (e) { } }
    if (st.el && st.clickHandler && typeof st.el.removeEventListener === 'function') { try { st.el.removeEventListener('click', st.clickHandler); } catch (e) { } }
    if (st.el && st.el.dataset) st.el.dataset.mode = st.el.dataset.mode === 'kakao' ? 'cleared' : st.el.dataset.mode;
  }

  /* mount(el, routes|spots, opts) → { ok, pins, lines, routes } | { ok:false, reason, routes }
     opts: { kakao?, level?, scrollwheel?, onTap({day, dayIdx, spot, no})?, doc? } */
  function mount(el, input, opts) {
    opts = opts || {};
    clear();
    const mySeq = ++seq;
    if (!el) return { ok: false, reason: 'no-el' };
    if (el.dataset == null) el.dataset = {};
    const r = asRoutes(input);
    const km = opts.kakao || (typeof window !== 'undefined' && window.kakao && window.kakao.maps) || null;
    const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
    const st = { el, routes: r, map: null, overlays: [], polylines: [], opts, seq: mySeq, km, clickHandler: null };
    state = st;

    if (!km || typeof km.Map !== 'function' || typeof km.LatLng !== 'function') {
      el.dataset.mode = 'fallback'; el.dataset.pins = '0'; el.dataset.lines = '0';
      el.innerHTML = `<div class="d-tr-fallback" id="triproute-fallback">🗺️ 지도를 불러오지 못했어요 · 아래 동선 요약으로 확인해 주세요</div>`;
      return { ok: false, reason: 'no-sdk', routes: r };
    }
    const coords = [];
    r.days.forEach(d => d.spots.forEach(s => { if (s.hasCoord) coords.push(s); }));
    if (!coords.length) {
      el.dataset.mode = 'empty'; el.dataset.pins = '0'; el.dataset.lines = '0';
      el.innerHTML = `<div class="d-tr-empty-map" id="triproute-empty-map">좌표가 있는 스팟이 아직 없어요 · 장소 검색으로 위치를 채우면 여기에 동선이 그려져요</div>`;
      return { ok: false, reason: 'no-coords', routes: r };
    }
    try {
      const first = new km.LatLng(coords[0].lat, coords[0].lng);
      const map = new km.Map(el, { center: first, level: Number(opts.level) || 7, draggable: true, scrollwheel: opts.scrollwheel !== false, disableDoubleClickZoom: false });
      st.map = map;
      const allPos = [];
      r.days.forEach((d, di) => {
        const dayPos = [];
        d.spots.forEach(s => {
          if (!s.hasCoord) return;
          const pos = new km.LatLng(s.lat, s.lng);
          dayPos.push(pos); allPos.push(pos);
          const html = pinHTML(d, s, di);
          let content = html;
          if (doc && typeof doc.createElement === 'function') { const w = doc.createElement('div'); w.className = 'd-tr-ov'; w.innerHTML = html; content = w; }
          if (typeof km.CustomOverlay === 'function') {
            const ov = new km.CustomOverlay({ position: pos, content, xAnchor: 0.5, yAnchor: 0.5, zIndex: 3, clickable: true });
            ov.setMap(map); st.overlays.push(ov);
          } else if (typeof km.Marker === 'function') {
            const mk = new km.Marker({ position: pos, map });
            st.overlays.push({ setMap: m => { try { mk.setMap(m); } catch (e) { } } });
          }
        });
        if (dayPos.length >= 2 && typeof km.Polyline === 'function') {
          const ln = new km.Polyline({ map, path: dayPos, strokeWeight: 4, strokeColor: d.color, strokeOpacity: 0.85, strokeStyle: 'solid' });
          st.polylines.push(ln);
        }
      });
      if (typeof km.LatLngBounds === 'function' && allPos.length >= 2) {
        const bounds = new km.LatLngBounds();
        allPos.forEach(p => bounds.extend(p));
        try { map.setBounds(bounds, 36, 36, 36, 36); } catch (e) { try { map.setBounds(bounds); } catch (e2) { } }
      }
      el.dataset.mode = 'kakao';
      el.dataset.days = String(r.dayCount);
      el.dataset.pins = String(coords.length);
      el.dataset.lines = String(st.polylines.length);
      el.dataset.polyline = st.polylines.length ? '1' : '0';
      el.dataset.crossday = '0';
      if (typeof el.addEventListener === 'function') {
        st.clickHandler = function (ev) {
          const t = ev && ev.target;
          const btn = t && typeof t.closest === 'function' ? t.closest('[data-tr-day]') : null;
          if (!btn || state !== st) return;
          const di = Number(typeof btn.getAttribute === 'function' ? btn.getAttribute('data-tr-day') : NaN);
          const no = Number(typeof btn.getAttribute === 'function' ? btn.getAttribute('data-tr-no') : NaN);
          const day = st.routes.days[di];
          const spot = day ? day.spots.find(s => s.no === no) : null;
          if (day && spot && typeof opts.onTap === 'function') { try { opts.onTap({ day, dayIdx: di, spot, no }); } catch (e) { } }
        };
        el.addEventListener('click', st.clickHandler);
      }
      return { ok: true, routes: r, pins: coords.length, lines: st.polylines.length };
    } catch (e) {
      el.dataset.mode = 'fallback'; el.dataset.pins = '0'; el.dataset.lines = '0';
      el.innerHTML = `<div class="d-tr-fallback" id="triproute-fallback">지도를 그리지 못했어요 · 아래 동선 요약으로 확인해 주세요</div>`;
      return { ok: false, reason: 'error', error: String(e && e.message || e) };
    }
  }

  function getState() {
    if (!state) return { mounted: false, mode: 'idle', pins: 0, lines: 0 };
    return { mounted: true, mode: state.el && state.el.dataset ? String(state.el.dataset.mode || '') : '', pins: state.overlays.length, lines: state.polylines.length, days: state.routes.dayCount };
  }

  window.OurLogTripRoute = {
    VERSION, DAY_COLORS, SPEED,
    esc, contrast, validCoord, haversine, segTimes,
    computeDayRoutes, cardHTML, pinHTML, mount, clear, getState,
    fmtDist, fmtDuration, fmtDateLabel
  };
})();
