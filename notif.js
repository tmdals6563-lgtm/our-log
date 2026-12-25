/* 우리, 기록 — v84 🔔 알림 설정 · 백그라운드 웹 푸시 준비 모듈 (notif.js)
 *  · date.js 에서 분리한 신규 v84 모듈 — 알림 조건을 5개 그룹(전체·방식 / 활동별 10종 / 다가오는 일정 사전 알림 /
 *    리마인더·필터 / 방해금지·묶음 규칙)으로 세세하게 만들고 ⚙️ 설정 탭에서 전부 수정할 수 있게 한다.
 *  · 설정은 작성자별 localStorage(our_log_notif_prefs_v1_<seungmin|gyoyeong>)에 즉시 저장되고,
 *    알림함 목록·배지·상단 토스트·기기 알림·웹 푸시가 모두 같은 설정을 따른다.
 *  · date.js 와의 연결은 init(host) 한 곳으로만 한다(데이터·헬퍼·상태 접근은 모두 host 콜백).
 *  · DB 스키마·RPC 변경 0(로컬 저장만) · 웹 푸시는 config.js 에 VAPID 공개키가 있을 때만 RPC(ledger_push_register 등)를 부른다.
 *  · 비밀키 없음 · 외부 요청 0 · 기존 개인정보 보호 원칙 그대로(sw.js 는 같은 출처 정적 자산만 캐시).
 */
(function () {
  'use strict';

  let HOST = null;
  function init(host) {
    HOST = host;
    attachListeners();
    scheduleStatusRefresh();
  }

  const PREF_PREFIX = 'our_log_notif_prefs_v1_';   // 알림 설정(작성자별)
  const SEEN_PREFIX = 'our_log_notif_seen_v1_';   // 앱 열었을 때 새 알림 판정 기준(본 id 목록)
  const TOAST_PREFIX = 'our_log_notif_toast_v1_'; // 마지막 상단 토스트/기기 알림 시각(묶음·쿨다운)
  const MAX_SEEN = 400;

  /* ── 상대방 활동 10종 (기존 buildNotifications kind 와 1:1) ── */
  const ACT_KINDS = [
    { v: 'memory', label: '새 기록', icon: '📸' },
    { v: 'place', label: '맛집·카페', icon: '🍽️' },
    { v: 'comment', label: '코멘트', icon: '💬' },
    { v: 'heart', label: '하트', icon: '♥' },
    { v: 'rate', label: '별점·평가', icon: '⭐' },
    { v: 'wish', label: '위시리스트', icon: '★' },
    { v: 'dday', label: '기념일', icon: '🎉' },
    { v: 'schedule', label: '일정', icon: '📅' },
    { v: 'check', label: '체크리스트', icon: '📝' },
    { v: 'trip', label: '여행', icon: '🧳' },
  ];
  const ACT_SET = new Set(ACT_KINDS.map(k => k.v));
  const DDAY_ADV = [0, 1, 3, 7, 30];
  const TRIP_ADV = [0, 1, 3, 7];
  const SCHED_ADV = [0, 1, 3];
  const DDAY_ADV_LABEL = { 0: '당일', 1: 'D-1', 3: 'D-3', 7: 'D-7', 30: 'D-30' };
  const TRIP_ADV_LABEL = { 0: '당일', 1: 'D-1', 3: 'D-3', 7: 'D-7' };
  const SCHED_ADV_LABEL = { 0: '당일', 1: '1일 전', 3: '3일 전' };
  const WEEKDAYS = [
    { v: 1, label: '월' }, { v: 2, label: '화' }, { v: 3, label: '수' }, { v: 4, label: '목' },
    { v: 5, label: '금' }, { v: 6, label: '토' }, { v: 0, label: '일' },
  ];
  const REMINDER_OPTS = [
    { v: 0, label: '끔' }, { v: 2, label: '2일' }, { v: 3, label: '3일' },
    { v: 5, label: '5일' }, { v: 7, label: '7일' }, { v: 14, label: '14일' },
  ];
  const THROTTLE_OPTS = [
    { v: 'instant', label: '즉시' }, { v: '5m', label: '5분' }, { v: '30m', label: '30분' }, { v: 'daily', label: '하루 요약' },
  ];
  const BOX_FILTER_OPTS = [{ v: 'all', label: '전체' }, { v: 'unread', label: '안 읽은 것만' }];
  const SHIFT_MODE_OPTS = [
    { v: 'none', label: '끔' }, { v: 'morning', label: '출근 전' }, { v: 'evening', label: '전날 저녁' },
  ];

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad2 = n => String(n).padStart(2, '0');

  /* ═══════════════ 1. 설정 모델 (기본값 · 정규화 · 저장) ═══════════════ */
  function defaultPrefs() {
    return {
      v: 1,
      master: true,          // 전체 알림 ON/OFF
      badge: true,           // 알림함 배지 표시
      inappToast: true,      // 인앱 상단 토스트
      browserNotif: false,   // 브라우저 기기 알림(Notification API)
      webPush: false,        // 백그라운드 웹 푸시 구독
      activities: { memory: true, place: true, comment: true, heart: true, rate: true, wish: true, dday: true, schedule: true, check: true, trip: true },
      advance: { dday: [0, 1, 3, 7, 30], trip: [0, 1, 3, 7], schedule: [0, 1, 3] },
      shiftMode: 'evening',                  // 상대 근무표 알림: 'none' | 'morning'(출근 전) | 'evening'(전날 저녁)
      shiftTimes: { morning: '07:30', evening: '20:00' },
      reminderDays: 0,                       // 최근 N일간 새 기록 없을 때 리마인더 (0 = 끔)
      lastYearToday: true,                   // 작년 오늘 추억 알림
      includeKeywords: '',                   // 키워드 포함 필터(쉼표 구분 · 비우면 전체)
      excludeKeywords: '',                   // 키워드 제외 필터(쉼표 구분)
      includeOwn: false,                     // 내 활동도 알림함에 포함
      dnd: { on: false, start: '23:00', end: '08:00', days: [1, 2, 3, 4, 5, 6, 0] }, // 방해금지(요일은 시작 요일 기준)
      throttle: 'instant',                   // 연속 알림 쿨다운/묶음: 'instant' | '5m' | '30m' | 'daily'
      boxFilter: 'all',                      // 알림함 기본 필터: 'all' | 'unread'
    };
  }
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  function validTime(v, d) { const s = String(v == null ? '' : v).trim(); return TIME_RE.test(s) ? s : d; }
  function pickNums(v, allowed, fallback) {
    if (!Array.isArray(v)) return fallback.slice();
    const nums = v.map(Number);
    return allowed.filter(x => nums.indexOf(x) >= 0);
  }
  function normalizePrefs(raw) {
    const d = defaultPrefs();
    const r = (raw && typeof raw === 'object') ? raw : {};
    const p = defaultPrefs();
    ['master', 'badge', 'inappToast', 'browserNotif', 'webPush', 'lastYearToday', 'includeOwn'].forEach(k => {
      if (typeof r[k] === 'boolean') p[k] = r[k];
    });
    if (r.activities && typeof r.activities === 'object') {
      ACT_KINDS.forEach(k => { if (typeof r.activities[k.v] === 'boolean') p.activities[k.v] = r.activities[k.v]; });
    }
    const adv = (r.advance && typeof r.advance === 'object') ? r.advance : {};
    p.advance.dday = pickNums(adv.dday, DDAY_ADV, d.advance.dday);
    p.advance.trip = pickNums(adv.trip, TRIP_ADV, d.advance.trip);
    p.advance.schedule = pickNums(adv.schedule, SCHED_ADV, d.advance.schedule);
    if (r.shiftMode === 'none' || r.shiftMode === 'morning' || r.shiftMode === 'evening') p.shiftMode = r.shiftMode;
    const st = (r.shiftTimes && typeof r.shiftTimes === 'object') ? r.shiftTimes : {};
    p.shiftTimes.morning = validTime(st.morning, d.shiftTimes.morning);
    p.shiftTimes.evening = validTime(st.evening, d.shiftTimes.evening);
    const rd = Number(r.reminderDays);
    if (REMINDER_OPTS.some(o => o.v === rd)) p.reminderDays = rd;
    p.includeKeywords = String(r.includeKeywords == null ? '' : r.includeKeywords).slice(0, 200);
    p.excludeKeywords = String(r.excludeKeywords == null ? '' : r.excludeKeywords).slice(0, 200);
    const dn = (r.dnd && typeof r.dnd === 'object') ? r.dnd : {};
    if (typeof dn.on === 'boolean') p.dnd.on = dn.on;
    p.dnd.start = validTime(dn.start, d.dnd.start);
    p.dnd.end = validTime(dn.end, d.dnd.end);
    if (Array.isArray(dn.days)) {
      const ds = dn.days.map(Number);
      p.dnd.days = [0, 1, 2, 3, 4, 5, 6].filter(v => ds.indexOf(v) >= 0);
    }
    if (THROTTLE_OPTS.some(o => o.v === r.throttle)) p.throttle = r.throttle;
    if (BOX_FILTER_OPTS.some(o => o.v === r.boxFilter)) p.boxFilter = r.boxFilter;
    return p;
  }
  function prefsKey(user) { return PREF_PREFIX + (user || 'seungmin'); }
  function loadPrefs(user) {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(prefsKey(user)) || 'null'); } catch (e) { raw = null; }
    return normalizePrefs(raw);
  }
  function savePrefs(user, prefs) {
    try { localStorage.setItem(prefsKey(user), JSON.stringify(normalizePrefs(prefs))); } catch (e) { }
  }
  function resetPrefs(user) { try { localStorage.removeItem(prefsKey(user)); } catch (e) { } return defaultPrefs(); }
  function getPrefs() { return loadPrefs(HOST ? HOST.getUserKey() : 'seungmin'); }
  function badgeVisible() { const p = getPrefs(); return !!(p.master && p.badge); }
  function includeOwnEnabled() { const p = getPrefs(); return !!(p.master && p.includeOwn); }
  function defaultBoxFilter() { const p = getPrefs(); return p.boxFilter === 'unread' ? 'unread' : 'all'; }
  function exportPrefs() { return { v: 1, user: HOST ? HOST.getUserKey() : '', prefs: getPrefs() }; }

  /* ═══════════════ 2. 순수 판정 함수 (단위 테스트 가능) ═══════════════ */
  function kstParts(date) {
    const d = new Date((date instanceof Date ? date.getTime() : Date.now()) + 9 * 3600000);
    return {
      y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, da: d.getUTCDate(), w: d.getUTCDay(),
      hh: d.getUTCHours(), mm: d.getUTCMinutes(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    };
  }
  function kstDayKey(date) { return kstParts(date).y + '-' + pad2(kstParts(date).mo) + '-' + pad2(kstParts(date).da); }
  function hhmmToMin(s) {
    const m = String(s == null ? '' : s).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return -1;
    const h = Number(m[1]), mi = Number(m[2]);
    if (h > 23 || mi > 59) return -1;
    return h * 60 + mi;
  }
  /* 방해금지 판정 — 자정을 넘는 시간대(예: 23:00~08:00) 정상 처리.
     · 요일은 방해금지가 «시작되는 날» 기준(자정 이후 구간은 전날 요일로 판정)
     · 시작 = 종료면 그날 하루 종일 차단 */
  function isInDnd(dnd, date) {
    if (!dnd || !dnd.on) return false;
    const p = kstParts(date || new Date());
    const s = hhmmToMin(dnd.start), e = hhmmToMin(dnd.end);
    if (s < 0 || e < 0) return false;
    const days = Array.isArray(dnd.days) ? dnd.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
    if (s === e) return days.indexOf(p.w) >= 0;
    let w = p.w;
    if (s > e && p.minutes < e) w = (p.w + 6) % 7; // 자정을 넘긴 구간은 전날 요일 기준
    if (days.indexOf(w) < 0) return false;
    return s < e ? (p.minutes >= s && p.minutes < e) : (p.minutes >= s || p.minutes < e);
  }
  /* 연속 알림 쿨다운/묶음: 이번에 상단 토스트·기기 알림을 띄워도 되는지 */
  function canNotifyNow(throttle, lastAtMs, nowMs) {
    const last = Number(lastAtMs) || 0;
    const now = Number(nowMs) || Date.now();
    if (throttle === 'daily') {
      if (!last) return true;
      return kstDayKey(new Date(last)) !== kstDayKey(new Date(now));
    }
    const wait = throttle === '5m' ? 5 * 60000 : throttle === '30m' ? 30 * 60000 : 0;
    if (!wait) return true;
    return !last || (now - last >= wait);
  }
  function keywordsFrom(s) {
    return String(s == null ? '' : s).split(/[,，、\n]/).map(x => x.trim().toLowerCase()).filter(Boolean).slice(0, 30);
  }
  function keywordMatch(item, prefs) {
    const inc = keywordsFrom(prefs.includeKeywords);
    const exc = keywordsFrom(prefs.excludeKeywords);
    if (!inc.length && !exc.length) return true;
    const hay = (String(item.title || '') + ' ' + String(item.text || '') + ' ' + String(item.author || '')).toLowerCase();
    if (inc.length && !inc.some(k => hay.indexOf(k) >= 0)) return false;
    if (exc.length && exc.some(k => hay.indexOf(k) >= 0)) return false;
    return true;
  }
  /* 알림 목록에 설정을 적용 — 전체 OFF / 활동별 10종 / 내 활동 포함 / 키워드 포함·제외.
     · 가상(virtual) 알림(사전 알림·근무·작년 오늘·리마인더)은 각자의 전용 설정으로만 켜지므로 활동 토글과 무관 */
  function applyPrefs(list, prefs) {
    const p = normalizePrefs(prefs);
    if (!p.master) return [];
    const out = [];
    for (const n of (list || [])) {
      if (!n) continue;
      if (!n.virtual) {
        if (n.kind && ACT_SET.has(n.kind) && !p.activities[n.kind]) continue;
        if (n.own && !p.includeOwn) continue;
      }
      if (!keywordMatch(n, p)) continue;
      out.push(n);
    }
    return out;
  }

  /* ═══════════════ 3. 가상(계산형) 알림 — 다가오는 일정 · 근무 · 작년 오늘 · 리마인더 ═══════════════ */
  function ctxOf(overrides) {
    const o = overrides || {};
    const now = (o.now instanceof Date) ? o.now : (HOST && HOST.now ? HOST.now() : new Date());
    const today = o.today || (HOST && HOST.today ? HOST.today() : kstDayKey(now));
    return {
      today, now,
      nowMinutes: o.nowMinutes != null ? o.nowMinutes : kstParts(now).minutes,
      author: o.author != null ? o.author : (HOST ? HOST.getAuthor() : ''),
      partner: o.partner != null ? o.partner : (HOST ? HOST.getPartner() : ''),
      helpers: o.helpers || (HOST ? HOST.helpers : null),
    };
  }
  function computeVirtual(data, prefs, ctx) {
    const p = normalizePrefs(prefs);
    const out = [];
    if (!p.master || !ctx || !ctx.helpers) return out;
    const H = ctx.helpers, today = ctx.today;
    const dayTs = today + 'T00:00:00+09:00'; // 그날의 예정 알림 — '모두 읽음'(현재 시각)보다 항상 과거

    /* 3-1) 기념일 사전 알림 — 직접 등록한 기념일 + 대표 시작일 자동 마일스톤(기념일 탭과 같은 목록) */
    if (p.advance.dday.length) {
      let items = [];
      try { items = H.upcomingDdayItems(today) || []; } catch (e) { items = []; }
      for (const it of items) {
        if (!it || it.diff < 0 || it.diff > 30) continue;
        if (p.advance.dday.indexOf(it.diff) < 0) continue;
        const name = it.auto ? it.label : String((it.m && it.m.title) || it.label || '기념일');
        const key = it.auto ? ('auto:' + it.kind + ':' + it.label) : ('id:' + ((it.m && it.m.id) || name));
        out.push({
          id: 'vd:' + it.date + ':' + it.diff + ':' + key, kind: 'dday', icon: it.icon || '🎉', ts: dayTs, when: '오늘',
          author: '', virtual: 'dday',
          title: it.diff === 0 ? '오늘 기념일' : '기념일 사전 알림',
          text: `‘${name}’ ${it.diff === 0 ? '오늘!' : 'D-' + it.diff} · ${H.shortDate(it.date)}`,
          target: { type: 'dday', id: it.auto ? '' : String((it.m && it.m.id) || '') },
        });
      }
    }

    /* 3-2) 여행 출발 사전 알림 */
    if (p.advance.trip.length) {
      for (const tr of (data.trips || [])) {
        const tp = H.tripParse(tr);
        if (!tp || !tp.start) continue;
        if (tp.endedAt) continue; // 이미 끝낸 여행
        const diff = H.diffDaysDs(tp.start, today);
        if (diff < 0 || p.advance.trip.indexOf(diff) < 0) continue;
        const range = tp.end && tp.end !== tp.start ? `${H.shortDate(tp.start)} ~ ${H.shortDate(tp.end)}` : H.shortDate(tp.start);
        out.push({
          id: 'vt:' + tr.id + ':' + tp.start + ':' + diff, kind: 'trip', icon: '🧳', ts: dayTs, when: '오늘',
          author: '', virtual: 'trip',
          title: diff === 0 ? '오늘 출발!' : '여행 출발 사전 알림',
          text: `‘${tr.title || '여행'}’ ${diff === 0 ? '오늘 출발' : 'D-' + diff} · ${range}${tp.region ? ' · ' + tp.region : ''}`,
          target: { type: 'trip', id: tr.id },
        });
      }
    }

    /* 3-3) 약속·일정 사전 알림 */
    if (p.advance.schedule.length) {
      for (const sc of (data.schedules || [])) {
        const ds = String(sc.start_date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) continue;
        const diff = H.diffDaysDs(ds, today);
        if (diff < 0 || p.advance.schedule.indexOf(diff) < 0) continue;
        const sp = H.schedParse(sc);
        const when = diff === 0 ? '오늘' : (diff === 1 ? '내일' : diff + '일 후');
        out.push({
          id: 'vs:' + sc.id + ':' + ds + ':' + diff, kind: 'schedule', icon: '📅', ts: dayTs, when: '오늘',
          author: '', virtual: 'schedule',
          title: '일정 사전 알림',
          text: `‘${sc.title || '일정'}’ ${when}${sp && sp.time ? ' ' + sp.time : ''}${sp && sp.type ? ' · ' + sp.type : ''}`,
          target: { type: 'schedule', id: sc.id },
        });
      }
    }

    /* 3-4) 상대 근무표 알림 — 출근 전(당일 지정 시각) / 전날 저녁(전날 지정 시각) */
    if (p.shiftMode !== 'none' && ctx.partner) {
      const isMorning = p.shiftMode === 'morning';
      const targetDate = isMorning ? today : H.addDaysDs(today, 1);
      const cfgTime = isMorning ? p.shiftTimes.morning : p.shiftTimes.evening;
      const due = ctx.nowMinutes >= hhmmToMin(cfgTime);
      const dayWord = isMorning ? '오늘' : '내일';
      if (due && hhmmToMin(cfgTime) >= 0) {
        for (const sh of (data.shifts || [])) {
          if (String(sh.start_date || '') !== targetDate) continue;
          if (String(sh.author_label || '').trim() !== ctx.partner) continue;
          const inf = H.splitShiftLocation(sh.location);
          out.push({
            id: 'vk:' + p.shiftMode + ':' + targetDate + ':' + (sh.id || sh.title), kind: 'shift', icon: '🗓️', ts: dayTs, when: '오늘',
            author: '', virtual: 'shift',
            title: '근무 알림',
            text: `${ctx.partner}님 ${dayWord} 근무: ${sh.title || '근무'}${inf && inf.time ? ' (' + inf.time + ')' : ''}${inf && inf.place ? ' · ' + inf.place : ''}`,
            target: { type: 'calendar', date: targetDate },
          });
        }
      }
    }

    /* 3-5) 작년 오늘 추억 알림 */
    if (p.lastYearToday) {
      const mmdd = String(today).slice(5);
      const y0 = Number(String(today).slice(0, 4));
      for (const m of (data.memories || [])) {
        const d = String(H.memoryDate(m) || '');
        if (d.length < 10 || d.slice(5) !== mmdd) continue;
        const y = Number(d.slice(0, 4));
        if (!(y < y0)) continue;
        out.push({
          id: 'vy:' + today + ':' + m.id, kind: 'lastyear', icon: '🎂', ts: dayTs, when: '오늘',
          author: '', virtual: 'lastyear',
          title: '작년 오늘',
          text: `${y0 - y}년 전 오늘: ‘${m.title || '기록'}’`,
          target: { type: 'memory', id: m.id },
        });
      }
    }

    /* 3-6) 최근 N일간 새 기록이 없을 때 리마인더 (하루 1건 · 날짜별 id) */
    if (p.reminderDays > 0) {
      let latest = '';
      for (const m of (data.memories || [])) {
        const d = String(H.memoryDate(m) || (m.created_at ? kstDayKey(new Date(Date.parse(m.created_at))) : '') || '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > latest) latest = d;
      }
      const gap = latest ? H.diffDaysDs(today, latest) : 9999;
      if (gap >= p.reminderDays) {
        out.push({
          id: 'vr:' + today + ':' + p.reminderDays, kind: 'reminder', icon: '📝', ts: dayTs, when: '오늘',
          author: '', virtual: 'reminder',
          title: '기록 리마인더',
          text: gap >= 9999 ? `아직 기록이 없어요. 오늘의 순간을 남겨 볼까요?` : `최근 ${gap}일간 새 기록이 없어요. 오늘의 순간을 남겨 볼까요?`,
          target: { type: 'new-record' },
        });
      }
    }
    return out;
  }

  /* date.js buildNotifications() 결과 + 가상 알림을 합치고 설정 필터를 적용해 최신순으로 돌려준다 */
  function decorateList(raw) {
    const prefs = getPrefs();
    const ctx = ctxOf();
    const virt = computeVirtual(HOST ? HOST.getData() : {}, prefs, ctx);
    const all = (raw || []).concat(virt);
    const filtered = applyPrefs(all, prefs);
    filtered.sort((a, b) => ((Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0)) || String(b.id).localeCompare(String(a.id)));
    return filtered;
  }

  /* ═══════════════ 4. 기기 알림 권한 · 상단 토스트 · 웹 푸시 ═══════════════ */
  function cfg() { return (window.LEDGER_CONFIG || {}); }
  function vapidKey() { return String(cfg().PUSH_VAPID_PUBLIC_KEY || '').trim(); }
  function pushConfigured() { return !!vapidKey(); }
  function pushSupported() { return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window; }
  function notifPermission() {
    try { return (typeof Notification !== 'undefined' && Notification.permission) ? Notification.permission : 'unsupported'; } catch (e) { return 'unsupported'; }
  }
  function permLabel(p) { return p === 'granted' ? '허용' : p === 'denied' ? '차단' : p === 'unsupported' ? '지원 안 함' : '미설정'; }
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  let topToastTimer = 0;
  function hideTopToast() {
    const el = document.getElementById('notif-toptoast');
    if (el) el.remove();
    if (topToastTimer) { clearTimeout(topToastTimer); topToastTimer = 0; }
  }
  function showTopToast(items, opts) {
    hideTopToast();
    const list = items || [];
    const top = list[0] || {};
    const el = document.createElement('div');
    el.className = 'd-notif-toptoast';
    el.id = 'notif-toptoast';
    el.setAttribute('role', 'status');
    el.innerHTML = `<button type="button" class="d-notif-toptoast-btn" data-nact="open-notif" id="notif-toptoast-btn" aria-label="새 알림 ${list.length}개 — 알림함 열기"><span class="ico" aria-hidden="true">🔔</span><span class="body"><b>새 알림 ${list.length}개</b><span>${esc(String(top.title || '') + (top.text ? ' · ' + top.text : ''))}</span></span><span class="arr" aria-hidden="true">›</span></button><button type="button" class="d-notif-toptoast-x" data-nact="close-toptoast" id="notif-toptoast-x" aria-label="알림 닫기">✕</button>`;
    document.body.appendChild(el);
    topToastTimer = setTimeout(hideTopToast, (opts && opts.ms) || 4500);
  }
  function showOsNotif(items) {
    const list = items || [];
    const top = list[0] || {};
    const title = '🔔 ' + (top.title || '우리, 기록');
    const body = list.length > 1 ? `${top.text || ''} · 외 ${list.length - 1}건` : String(top.text || '새 알림이 있어요');
    const opts = { body, icon: './icon-192.png', badge: './icon-192.png', tag: 'our-log-notif', data: { url: './' } };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
        return navigator.serviceWorker.getRegistration().then(reg => {
          if (reg && reg.showNotification) return reg.showNotification(title, opts).then(() => 'sw').catch(() => osNotifFallback(title, opts));
          return osNotifFallback(title, opts);
        }).catch(() => osNotifFallback(title, opts));
      }
    } catch (e) { }
    return Promise.resolve(osNotifFallback(title, opts));
  }
  function osNotifFallback(title, opts) {
    try { new Notification(title, opts); return 'window'; } catch (e) { return 'failed'; }
  }
  function sendTestNotify() {
    const when = kstParts(new Date());
    const hhmm = pad2(when.hh) + ':' + pad2(when.mm);
    const item = { id: 'test', kind: 'test', icon: '🔔', title: '테스트 알림', text: `알림이 잘 도착해요! (${hhmm})`, author: '', when: hhmm };
    showTopToast([item], { test: true });
    const perm = notifPermission();
    let os = 'skipped';
    if (perm === 'granted') { try { showOsNotif([item]); os = 'sent'; } catch (e) { os = 'failed'; } }
    if (HOST) HOST.toast(perm === 'granted' ? '테스트 알림을 보냈어요 · 인앱 + 기기 알림' : '인앱 테스트 알림을 보냈어요 · 기기 알림은 권한 허용 후 보여요');
    return { os };
  }

  async function requestPermission() {
    if (!HOST) return;
    if (notifPermission() === 'unsupported') { HOST.toast('이 브라우저는 기기 알림을 지원하지 않아요', true); return; }
    if (notifPermission() === 'denied') { HOST.toast('브라우저 설정에서 알림 권한을 「허용」으로 바꿔 주세요', true); updatePermUI(); return; }
    let res = 'default';
    try { res = await Notification.requestPermission(); } catch (e) { res = 'default'; }
    updatePermUI();
    if (res === 'granted') {
      const user = HOST.getUserKey();
      const prefs = getPrefs(); prefs.browserNotif = true; savePrefs(user, prefs);
      HOST.toast('기기 알림 권한을 허용했어요');
      HOST.rerender();
    } else {
      HOST.toast(res === 'denied' ? '알림 권한이 차단됐어요 · 브라우저 설정에서 허용으로 바꿔 주세요' : '알림 권한 요청이 취소됐어요', true);
    }
  }
  function updatePermUI() {
    const el = document.getElementById('nset-perm-status'); if (!el) return;
    const p = notifPermission();
    el.textContent = permLabel(p);
    el.className = 'd-nset-state ' + (p === 'granted' ? 'ok' : p === 'denied' ? 'bad' : '');
  }
  async function refreshPushStatus() {
    const el = document.getElementById('nset-push-status'); if (!el) return;
    if (!pushConfigured()) { el.textContent = '서버 설정 대기 중 (VAPID 공개키 미설정)'; el.className = 'd-nset-state'; return; }
    if (!pushSupported()) { el.textContent = '이 브라우저는 웹 푸시를 지원하지 않아요'; el.className = 'd-nset-state bad'; return; }
    const prefs = getPrefs();
    let sub = null;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      sub = (reg && reg.pushManager) ? await reg.pushManager.getSubscription() : null;
    } catch (e) { sub = null; }
    if (sub && prefs.webPush) { el.textContent = '구독 중 · 이 기기로 알림이 와요'; el.className = 'd-nset-state ok'; }
    else if (sub) { el.textContent = '구독 있음 · 꺼짐 상태'; el.className = 'd-nset-state'; }
    else if (prefs.webPush) { el.textContent = '미구독 · 다시 켜 주세요'; el.className = 'd-nset-state bad'; }
    else { el.textContent = '미구독 · 켜면 이 기기를 등록해요'; el.className = 'd-nset-state'; }
  }
  async function togglePush(on) {
    if (!HOST) return;
    const user = HOST.getUserKey();
    const prefs = getPrefs();
    if (on) {
      if (!pushConfigured()) { HOST.toast('백그라운드 푸시는 서버 설정(VAPID 공개키) 후 사용할 수 있어요', true); return; }
      if (!pushSupported()) { HOST.toast('이 브라우저는 웹 푸시를 지원하지 않아요', true); return; }
      if (notifPermission() === 'default') { try { await Notification.requestPermission(); } catch (e) { } }
      if (notifPermission() !== 'granted') { HOST.toast('기기 알림 권한을 허용해야 웹 푸시를 켤 수 있어요', true); updatePermUI(); return; }
      if (!HOST.getToken()) { HOST.toast('다시 로그인한 뒤 켜 주세요', true); return; }
      try {
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidKey()) });
        const sj = (sub && typeof sub.toJSON === 'function') ? sub.toJSON() : { keys: {} };
        const keys = (sj && sj.keys) || {};
        const r = await HOST.rpc('ledger_push_register', {
          p_token: HOST.getToken(), p_user_key: user, p_prefs: prefs,
          p_subscription: { endpoint: sub.endpoint, keys: { p256dh: keys.p256dh || '', auth: keys.auth || '' } },
        });
        if (!r || !r.ok) throw new Error((r && r.error) || 'register_failed');
        prefs.webPush = true; savePrefs(user, prefs);
        HOST.toast('백그라운드 푸시를 켰어요 · 새 알림을 기기로 보내 드려요');
      } catch (e) {
        prefs.webPush = false; savePrefs(user, prefs);
        HOST.toast('웹 푸시 구독에 실패했어요', true);
      }
    } else {
      prefs.webPush = false; savePrefs(user, prefs);
      try {
        if (pushSupported()) {
          const reg = await navigator.serviceWorker.ready;
          const sub = await reg.pushManager.getSubscription();
          if (sub) {
            try { await HOST.rpc('ledger_push_unregister', { p_token: HOST.getToken(), p_endpoint: sub.endpoint }); } catch (e2) { }
            try { await sub.unsubscribe(); } catch (e3) { }
          }
        }
      } catch (e) { }
      HOST.toast('백그라운드 푸시를 껐어요');
    }
    refreshPushStatus();
    if (HOST) HOST.rerender();
  }
  function syncPushPrefs(prefs) {
    if (!HOST || !prefs || !prefs.webPush || !pushConfigured() || !HOST.getToken()) return;
    try {
      Promise.resolve(HOST.rpc('ledger_push_update_prefs', { p_token: HOST.getToken(), p_user_key: HOST.getUserKey(), p_prefs: prefs })).catch(() => { });
    } catch (e) { }
  }

  /* 앱이 열린 뒤 새 알림이 있으면 인앱 상단 토스트 + (허용 시) 기기 알림을 띄운다.
     · 첫 실행(기준선 없음)에는 과거 알림을 쏟아내지 않고 기준선만 저장한다.
     · 방해금지 시간대에는 표시하지 않고, 쿨다운/묶음 규칙(즉시·5분·30분·하루 요약)을 따른다. */
  function onDataLoaded(unread) {
    if (!HOST) return;
    const user = HOST.getUserKey();
    const list = Array.isArray(unread) ? unread : [];
    const ids = list.map(n => String(n.id)).slice(0, MAX_SEEN);
    let prevIds = null;
    try {
      const seen = JSON.parse(localStorage.getItem(SEEN_PREFIX + user) || 'null');
      if (seen && Array.isArray(seen.ids)) prevIds = seen.ids;
    } catch (e) { prevIds = null; }
    try { localStorage.setItem(SEEN_PREFIX + user, JSON.stringify({ at: new Date().toISOString(), ids })); } catch (e) { }
    if (!prevIds) return;
    const fresh = list.filter(n => prevIds.indexOf(String(n.id)) < 0);
    if (!fresh.length) return;
    const prefs = getPrefs();
    if (!prefs.master) return;
    const nowMs = Date.now();
    if (isInDnd(prefs.dnd, new Date(nowMs))) return;
    if (prefs.inappToast) {
      let last = 0;
      try { last = Number(localStorage.getItem(TOAST_PREFIX + user) || 0) || 0; } catch (e) { last = 0; }
      if (canNotifyNow(prefs.throttle, last, nowMs)) {
        try { localStorage.setItem(TOAST_PREFIX + user, String(nowMs)); } catch (e) { }
        showTopToast(fresh);
      }
    }
    if (prefs.browserNotif && notifPermission() === 'granted') showOsNotif(fresh);
  }

  /* ═══════════════ 5. ⚙️ 설정 탭 — 🔔 알림 설정 UI (5개 그룹) ═══════════════ */
  function switchHTML(key, on, label, id) {
    return `<button type="button" class="d-nset-switch${on ? ' on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}" data-nact="toggle" data-key="${esc(key)}" id="${esc(id)}"><span class="d-nset-knob" aria-hidden="true"></span></button>`;
  }
  function rowHTML(key, on, label, desc, id) {
    return `<div class="d-nset-row" data-nrow="${esc(key)}">
      <div class="d-nset-rowtxt"><b>${esc(label)}</b>${desc ? `<small>${desc}</small>` : ''}</div>
      ${switchHTML(key, on, label, id)}
    </div>`;
  }
  function chipsHTML(group, cur, allowed, labels) {
    return allowed.map(v => {
      const on = cur.indexOf(v) >= 0;
      const lbl = labels[v] || String(v);
      return `<button type="button" class="d-nset-chip${on ? ' on' : ''}" data-nact="adv" data-group="${esc(group)}" data-val="${v}" id="nset-${esc(group)}-${v}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${esc(group === 'dday' ? '기념일' : group === 'trip' ? '여행 출발' : '일정')} ${esc(lbl)} 알림 ${on ? '켜짐' : '꺼짐'}">${esc(lbl)}</button>`;
    }).join('');
  }
  function selHTML(key, cur, opts, id) {
    return `<select class="select d-nset-select" data-nchange="select" data-key="${esc(key)}" id="${esc(id)}" aria-label="${esc(id)}">${opts.map(o => `<option value="${esc(o.v)}"${String(o.v) === String(cur) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  }
  function settingsHTML() {
    const p = getPrefs();
    const perm = notifPermission();
    const onKinds = ACT_KINDS.filter(k => p.activities[k.v]).length;
    const advN = p.advance.dday.length + p.advance.trip.length + p.advance.schedule.length;
    const pushBadge = !pushConfigured() ? '서버 설정 대기 중' : (p.webPush ? '켜짐' : '꺼짐');
    return `
      <section class="card d-set-card d-nset-card" id="set-notif-main">
        <div class="d-set-head"><h3>🔔 알림 설정</h3><span class="d-set-status ${p.master ? 'on' : 'off'}" id="set-notif-badge">${p.master ? '알림 켜짐' : '알림 꺼짐'}</span></div>
        <p class="d-set-desc">알림 조건을 세세하게 정하고 언제든 바꿔요. 이 설정은 이 기기의 <b>사용자 선택</b>(승민/교영) 기준으로 따로 저장돼요.</p>
        <div class="d-nset-grouplabel">① 전체 · 알림 방식</div>
        <div class="d-nset-list">
          ${rowHTML('master', p.master, '전체 알림', '끄면 알림함·배지·토스트·기기 알림이 모두 꺼져요', 'nset-master')}
          ${rowHTML('badge', p.badge, '알림함 배지 표시', '헤더 🔔 아이콘 옆에 안 읽은 알림 수를 보여줘요', 'nset-badge')}
          ${rowHTML('inappToast', p.inappToast, '인앱 상단 토스트', '앱을 열었을 때 새 알림이 오면 화면 위쪽에 알려줘요', 'nset-inappToast')}
          ${rowHTML('browserNotif', p.browserNotif, '브라우저 기기 알림', `앱이 열려 있을 때 OS 알림으로 알려줘요 · 현재 상태: <span id="nset-perm-status" class="d-nset-state ${perm === 'granted' ? 'ok' : perm === 'denied' ? 'bad' : ''}">${esc(permLabel(perm))}</span>`, 'nset-browserNotif')}
        </div>
        <div class="d-nset-subrow">
          <button type="button" class="btn btn-sm d-nset-btn" data-nact="perm-request" id="nset-perm-request-btn">알림 권한 요청</button>
          <small class="d-nset-hint" id="nset-perm-hint">Google 세이프 브라우징 플래그가 걸린 동안에는 권한 요청·설치가 제한될 수 있어요.</small>
        </div>
        <div class="d-nset-list d-nset-list-gap">
          <div class="d-nset-row" data-nrow="webPush">
            <div class="d-nset-rowtxt"><b>백그라운드 웹 푸시</b><small id="nset-push-status" class="d-nset-state">${pushConfigured() ? (p.webPush ? '구독 중' : '미구독 · 켜면 이 기기를 등록해요') : '서버 설정 대기 중 (VAPID 공개키 미설정)'}</small></div>
            <button type="button" class="d-nset-switch${p.webPush && pushConfigured() ? ' on' : ''}" role="switch" aria-checked="${p.webPush && pushConfigured() ? 'true' : 'false'}" aria-label="백그라운드 웹 푸시" data-nact="toggle" data-key="webPush" id="nset-webPush"><span class="d-nset-knob" aria-hidden="true"></span></button>
          </div>
        </div>
        <small class="d-nset-hint">${pushConfigured() ? '앱을 닫아도 새 기록·다가오는 일정 알림을 받아요. 켜면 이 기기를 서버에 등록하고, 끄면 이 기기만 해제해요.' : '앱을 닫아도 새 기록·다가오는 일정 알림을 받아요. 서버에 VAPID 공개키와 Edge Function(send-push)을 배포하면 켤 수 있어요.'}</small>
        <div class="d-nset-btnrow">
          <button type="button" class="btn btn-sm d-nset-btn d-nset-primary" data-nact="test-notify" id="nset-test-btn">🔔 테스트 알림 보내기</button>
        </div>
      </section>

      <section class="card d-set-card d-nset-card" id="set-notif-kinds">
        <div class="d-set-head"><h3>📨 상대방 활동별 알림</h3><span class="d-set-status ${onKinds ? 'on' : 'off'}" id="set-notif-kinds-badge">${onKinds}/10 켜짐</span></div>
        <p class="d-set-desc">상대방이 남긴 활동 종류별로 알림을 켜고 끌 수 있어요. 끈 종류는 알림함 목록·배지에서 바로 빠져요.</p>
        <div class="d-nset-quick">
          <button type="button" class="btn btn-sm d-nset-btn" data-nact="all-on" id="nset-all-on">모두 켜기</button>
          <button type="button" class="btn btn-sm d-nset-btn" data-nact="all-off" id="nset-all-off">모두 끄기</button>
        </div>
        <div class="d-nset-list d-nset-kinds">
          ${ACT_KINDS.map(k => rowHTML('activities.' + k.v, p.activities[k.v], k.icon + ' ' + k.label, '', 'nset-act-' + k.v)).join('')}
        </div>
      </section>

      <section class="card d-set-card d-nset-card" id="set-notif-advance">
        <div class="d-set-head"><h3>📅 다가오는 일정 사전 알림</h3><span class="d-set-status ${advN ? 'on' : 'off'}" id="set-notif-adv-badge">${advN ? advN + '개 시점' : '사전 알림 꺼짐'}</span></div>
        <p class="d-set-desc">기념일·여행 출발·약속 일정이 다가오면 알림함에 먼저 알려 줘요. 해당 날짜가 되면 알림함에 나타나요.</p>
        <div class="d-nset-subhead"><b>🎉 기념일 사전 알림</b><small>대표 시작일 100일·주년 마일스톤 포함</small></div>
        <div class="d-nset-chips" role="group" aria-label="기념일 사전 알림">${chipsHTML('dday', p.advance.dday, DDAY_ADV, DDAY_ADV_LABEL)}</div>
        <div class="d-nset-subhead"><b>🧳 여행 출발 사전 알림</b><small>여행 시작일 기준</small></div>
        <div class="d-nset-chips" role="group" aria-label="여행 출발 사전 알림">${chipsHTML('trip', p.advance.trip, TRIP_ADV, TRIP_ADV_LABEL)}</div>
        <div class="d-nset-subhead"><b>📅 약속·일정 사전 알림</b><small>일정 시작일 기준</small></div>
        <div class="d-nset-chips" role="group" aria-label="약속 일정 사전 알림">${chipsHTML('schedule', p.advance.schedule, SCHED_ADV, SCHED_ADV_LABEL)}</div>
        <div class="d-nset-subhead"><b>🗓️ 상대 근무표 알림</b><small>상대방 근무가 있는 날에만</small></div>
        <div class="d-nset-chips" role="group" aria-label="상대 근무표 알림 방식">
          ${SHIFT_MODE_OPTS.map(o => `<button type="button" class="d-nset-chip${p.shiftMode === o.v ? ' on' : ''}" data-nact="set" data-key="shiftMode" data-val="${esc(o.v)}" id="nset-shiftMode-${esc(o.v)}" aria-pressed="${p.shiftMode === o.v ? 'true' : 'false'}" aria-label="근무표 알림 ${esc(o.label)}">${esc(o.label)}</button>`).join('')}
        </div>
        <div class="d-nset-timerow">
          <label class="d-nset-timelbl" for="nset-shift-morning"><span>출근 전 시각</span><input type="time" class="input d-nset-time" data-nchange="time" data-key="shiftTimes.morning" id="nset-shift-morning" value="${esc(p.shiftTimes.morning)}"></label>
          <label class="d-nset-timelbl" for="nset-shift-evening"><span>전날 저녁 시각</span><input type="time" class="input d-nset-time" data-nchange="time" data-key="shiftTimes.evening" id="nset-shift-evening" value="${esc(p.shiftTimes.evening)}"></label>
        </div>
        <small class="d-nset-hint">출근 전 = 근무 당일 지정 시각, 전날 저녁 = 근무 전날 지정 시각에 알려요.</small>
      </section>

      <section class="card d-set-card d-nset-card" id="set-notif-filter">
        <div class="d-set-head"><h3>🧹 리마인더 · 필터 조건</h3><span class="d-set-status ${p.reminderDays ? 'on' : 'off'}" id="set-notif-filter-badge">${p.reminderDays ? p.reminderDays + '일 리마인더' : '리마인더 끔'}</span></div>
        <p class="d-set-desc">알림함에 담을 내용을 골라요. 키워드 필터는 알림 제목·내용·작성자에 적용돼요.</p>
        <div class="d-nset-field">
          <label class="d-nset-lbl" for="nset-reminder">최근 N일간 새 기록이 없을 때 리마인더</label>
          ${selHTML('reminderDays', p.reminderDays, REMINDER_OPTS, 'nset-reminder')}
        </div>
        <div class="d-nset-list">
          ${rowHTML('lastYearToday', p.lastYearToday, '🎂 작년 오늘 추억 알림', '작년 오늘 남긴 기록이 있으면 알림함에 알려줘요', 'nset-lastYearToday')}
          ${rowHTML('includeOwn', p.includeOwn, '내 활동도 알림함에 포함', '기본은 상대방 활동만 보여요', 'nset-includeOwn')}
        </div>
        <div class="d-nset-field">
          <label class="d-nset-lbl" for="nset-include-kw">키워드 포함 필터 <small>쉼표로 구분 · 비워 두면 전체 허용</small></label>
          <input class="input d-nset-input" type="text" maxlength="200" autocomplete="off" data-nchange="kw" data-key="includeKeywords" id="nset-include-kw" value="${esc(p.includeKeywords)}" placeholder="예: 기념일, 생일">
        </div>
        <div class="d-nset-field">
          <label class="d-nset-lbl" for="nset-exclude-kw">키워드 제외 필터 <small>쉼표로 구분 · 포함된 알림은 숨겨요</small></label>
          <input class="input d-nset-input" type="text" maxlength="200" autocomplete="off" data-nchange="kw" data-key="excludeKeywords" id="nset-exclude-kw" value="${esc(p.excludeKeywords)}" placeholder="예: 하트, 체크리스트">
        </div>
      </section>

      <section class="card d-set-card d-nset-card" id="set-notif-quiet">
        <div class="d-set-head"><h3>🌙 방해금지 · 묶음 규칙</h3><span class="d-set-status ${p.dnd.on ? 'on' : 'off'}" id="set-notif-quiet-badge">${p.dnd.on ? '방해금지 켜짐' : '방해금지 꺼짐'}</span></div>
        <p class="d-set-desc">자는 시간처럼 알림을 받고 싶지 않은 시간대를 정해요. 방해금지 중에는 상단 토스트·기기 알림·웹 푸시를 보내지 않고 알림함에만 쌓여요.</p>
        <div class="d-nset-list">
          ${rowHTML('dnd.on', p.dnd.on, '방해금지 시간대', '', 'nset-dnd-on')}
        </div>
        <div class="d-nset-timerow">
          <label class="d-nset-timelbl" for="nset-dnd-start"><span>시작 시각</span><input type="time" class="input d-nset-time" data-nchange="time" data-key="dnd.start" id="nset-dnd-start" value="${esc(p.dnd.start)}"></label>
          <label class="d-nset-timelbl" for="nset-dnd-end"><span>종료 시각</span><input type="time" class="input d-nset-time" data-nchange="time" data-key="dnd.end" id="nset-dnd-end" value="${esc(p.dnd.end)}"></label>
        </div>
        <div class="d-nset-subhead"><b>방해금지 요일</b><small>시작되는 날 기준 · 자정 넘김 자동 계산</small></div>
        <div class="d-nset-chips" role="group" aria-label="방해금지 요일">
          ${WEEKDAYS.map(w => { const on = p.dnd.days.indexOf(w.v) >= 0; return `<button type="button" class="d-nset-chip d-nset-daychip${on ? ' on' : ''}" data-nact="dnd-day" data-val="${w.v}" id="nset-dnd-day-${w.v}" aria-pressed="${on ? 'true' : 'false'}" aria-label="방해금지 ${w.label}요일 ${on ? '켜짐' : '꺼짐'}">${w.label}</button>`; }).join('')}
        </div>
        <div class="d-nset-field">
          <label class="d-nset-lbl" for="nset-throttle">연속 알림 쿨다운 · 묶음</label>
          ${selHTML('throttle', p.throttle, THROTTLE_OPTS, 'nset-throttle')}
        </div>
        <div class="d-nset-field">
          <label class="d-nset-lbl" for="nset-boxfilter">알림함 기본 필터</label>
          ${selHTML('boxFilter', p.boxFilter, BOX_FILTER_OPTS, 'nset-boxfilter')}
        </div>
        <div class="d-nset-btnrow">
          <button type="button" class="btn btn-sm d-nset-btn d-nset-reset" data-nact="reset" id="nset-reset-btn">↺ 설정 초기화</button>
        </div>
      </section>`;
  }

  /* ═══════════════ 6. 동작 처리 (data-nact 클릭 · data-nchange 변경) ═══════════════ */
  function getKey(obj, path) { return String(path || '').split('.').reduce((a, k) => (a == null ? a : a[k]), obj); }
  function setKey(obj, path, v) {
    const parts = String(path || '').split('.');
    let t = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (t[parts[i]] == null || typeof t[parts[i]] !== 'object') t[parts[i]] = {};
      t = t[parts[i]];
    }
    t[parts[parts.length - 1]] = v;
  }
  function afterPrefsChanged(prefs) { syncPushPrefs(prefs); }

  function handleNact(act, el) {
    if (!HOST) return;
    const user = HOST.getUserKey();
    const prefs = getPrefs();
    const save = () => { savePrefs(user, prefs); };
    switch (act) {
      case 'open-notif': { hideTopToast(); HOST.openNotif(); break; }
      case 'close-toptoast': { hideTopToast(); break; }
      case 'toggle': {
        const key = String(el.dataset.key || '');
        if (key === 'webPush') { togglePush(!(prefs.webPush && pushConfigured())); return; }
        if (key === 'browserNotif') {
          if (prefs.browserNotif) { prefs.browserNotif = false; save(); HOST.rerender(); return; }
          if (notifPermission() === 'granted') { prefs.browserNotif = true; save(); HOST.toast('브라우저 기기 알림을 켰어요'); HOST.rerender(); return; }
          requestPermission();
          return;
        }
        setKey(prefs, key, !getKey(prefs, key));
        save(); afterPrefsChanged(prefs); HOST.rerender();
        break;
      }
      case 'set': {
        const key = String(el.dataset.key || '');
        setKey(prefs, key, String(el.dataset.val || ''));
        save(); afterPrefsChanged(prefs); HOST.rerender();
        break;
      }
      case 'adv': {
        const g = String(el.dataset.group || '');
        const val = Number(el.dataset.val);
        const allowed = g === 'dday' ? DDAY_ADV : g === 'trip' ? TRIP_ADV : g === 'schedule' ? SCHED_ADV : null;
        if (!allowed || allowed.indexOf(val) < 0) break;
        const arr = (prefs.advance[g] || []).slice();
        const i = arr.indexOf(val);
        if (i >= 0) arr.splice(i, 1); else arr.push(val);
        arr.sort((a, b) => a - b);
        prefs.advance[g] = arr;
        save(); afterPrefsChanged(prefs); HOST.rerender();
        break;
      }
      case 'dnd-day': {
        const val = Number(el.dataset.val);
        if ([0, 1, 2, 3, 4, 5, 6].indexOf(val) < 0) break;
        const arr = (prefs.dnd.days || []).slice();
        const i = arr.indexOf(val);
        if (i >= 0) arr.splice(i, 1); else arr.push(val);
        prefs.dnd.days = arr;
        save(); afterPrefsChanged(prefs); HOST.rerender();
        break;
      }
      case 'all-on': { ACT_KINDS.forEach(k => { prefs.activities[k.v] = true; }); save(); afterPrefsChanged(prefs); HOST.rerender(); break; }
      case 'all-off': { ACT_KINDS.forEach(k => { prefs.activities[k.v] = false; }); save(); afterPrefsChanged(prefs); HOST.rerender(); break; }
      case 'perm-request': { requestPermission(); break; }
      case 'test-notify': { sendTestNotify(); break; }
      case 'reset': {
        let ok = true;
        try { ok = window.confirm('알림 설정을 기본값으로 되돌릴까요?'); } catch (e) { ok = true; }
        if (!ok) return;
        const prevPush = prefs.webPush;
        resetPrefs(user);
        if (prevPush && pushConfigured()) { togglePush(false); }
        afterPrefsChanged(getPrefs());
        HOST.rerender();
        HOST.toast('알림 설정을 기본값으로 되돌렸어요');
        break;
      }
      default: break;
    }
  }
  function handleNchange(el) {
    if (!HOST) return;
    const user = HOST.getUserKey();
    const prefs = getPrefs();
    const kind = String(el.dataset.nchange || '');
    const key = String(el.dataset.key || '');
    if (kind === 'select') {
      let v = el.value;
      if (key === 'reminderDays') v = Number(v) || 0;
      setKey(prefs, key, v);
    } else if (kind === 'time') {
      const v = String(el.value || '').trim();
      if (!TIME_RE.test(v)) { el.value = String(getKey(prefs, key) || ''); return; }
      setKey(prefs, key, v);
    } else if (kind === 'kw') {
      setKey(prefs, key, String(el.value || '').slice(0, 200));
    } else return;
    savePrefs(user, prefs);
    afterPrefsChanged(prefs);
    HOST.rerender();
  }

  let listenersOn = false;
  function attachListeners() {
    if (listenersOn) return;
    listenersOn = true;
    document.addEventListener('click', ev => {
      const el = ev.target && ev.target.closest ? ev.target.closest('[data-nact]') : null;
      if (!el || el.disabled) return;
      try { handleNact(String(el.dataset.nact || ''), el); } catch (e) { try { console.warn('[notif]', e); } catch (e2) { } }
    });
    document.addEventListener('change', ev => {
      const el = ev.target && ev.target.closest ? ev.target.closest('[data-nchange]') : null;
      if (!el) return;
      try { handleNchange(el); } catch (e) { try { console.warn('[notif]', e); } catch (e2) { } }
    });
  }
  let statusTimer = 0;
  function scheduleStatusRefresh() {
    if (statusTimer) return;
    statusTimer = setTimeout(() => { statusTimer = 0; afterRender(); }, 0);
  }
  /* date.js render() 끝에서 호출 — 설정 탭이 그려졌을 때 권한·푸시 상태 문구를 실제 값으로 맞춘다 */
  function afterRender() {
    if (document.getElementById('nset-perm-status')) updatePermUI();
    if (document.getElementById('nset-push-status')) refreshPushStatus();
  }

  window.OurLogNotif = {
    init,
    // prefs
    PREF_PREFIX, SEEN_PREFIX, TOAST_PREFIX, ACT_KINDS,
    defaultPrefs, normalizePrefs, prefsKey, loadPrefs, savePrefs, resetPrefs, getPrefs, exportPrefs,
    badgeVisible, includeOwnEnabled, defaultBoxFilter,
    // pure helpers
    isInDnd, canNotifyNow, keywordsFrom, keywordMatch, applyPrefs, computeVirtual, decorateList, kstParts, hhmmToMin,
    // push / permission
    pushConfigured, pushSupported, notifPermission, permLabel, urlBase64ToUint8Array, togglePush, refreshPushStatus,
    // runtime
    showTopToast, hideTopToast, sendTestNotify, requestPermission, onDataLoaded, afterRender,
    // UI
    settingsHTML, handleNact, handleNchange,
  };

  /* v84 — 단위 검증용 읽기 전용 훅(동작·저장 없음) */
  try {
    window.__ourlogV84 = Object.assign(window.__ourlogV84 || {}, {
      defaultPrefs, normalizePrefs, prefsKey, loadPrefs, savePrefs, resetPrefs, getPrefs: () => (HOST ? getPrefs() : defaultPrefs()),
      isInDnd, canNotifyNow, keywordsFrom, keywordMatch, applyPrefs, computeVirtual, decorateList, kstParts, hhmmToMin,
      virtualNow: () => computeVirtual(HOST ? HOST.getData() : {}, getPrefs(), ctxOf()),
      helpers: () => (HOST ? HOST.helpers : null),
      pushConfigured, notifPermission, permLabel, settingsHTML: () => (HOST ? settingsHTML() : ''),
      PREF_PREFIX, SEEN_PREFIX, TOAST_PREFIX, ACT_KINDS: ACT_KINDS.map(k => k.v),
      DDAY_ADV, TRIP_ADV, SCHED_ADV,
    });
  } catch (e) { }
})();
