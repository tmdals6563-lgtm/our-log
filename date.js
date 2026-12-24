/* 우리, 기록 — 둘만의 순간 기록 · 전국 색칠 지도 전용 페이지 (vanilla JS, Supabase RPC 전용)
 *  - date 스코프 PIN 로그인(ledger_date_login)만 사용
 *  - 순수 기록·지도 앱 (가계부·계좌·거래 기능 없음)
 *  - 기록 타임라인 + 대한민국 시·도 / 시·군·구 색칠 지도(로컬 SVG 번들·외부 요청 0) + 해외 모아보기
 */
(function () {
  'use strict';

  const CFG = window.LEDGER_CONFIG;
  const DATE_TOKEN_KEY = 'ledger.date_token.v1';
  const AUTHOR_KEY = 'ledger.date_author.v1';
  const USER_CACHE_KEY = 'ledger.date_user.v1';       // 로그인 세션 사용자 캐시 { user_key, user_name }
  const ACTIVE_USER_KEY = 'ledger.date_active_user.v1'; // 이 기기에서 선택한 사용자('seungmin'|'gyoyeong')
  const NOTIF_KEY_PREFIX = 'ledger.date_notif.v1.';  // 사용자별 알림 읽음 상태(마지막 읽음 시각 + 읽은 ID)
  const USER_NAMES = { seungmin: '승민', gyoyeong: '교영' };
  const MAX_W = 1200, THUMB_W = 480, Q_FULL = 0.82, Q_THUMB = 0.72;


  /* ═══════════════ util ═══════════════ */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sum = arr => arr.reduce((a, b) => a + (Number(b) || 0), 0);

  function kstDate(iso) { return new Date(new Date(iso ?? Date.now()).getTime() + 9 * 3600 * 1000); }
  function todayKST() { return kstDate().toISOString().slice(0, 10); }
  function dateKey(iso) { return kstDate(iso).toISOString().slice(0, 10); }
  function monthLabel(m) { const [y, mo] = String(m).split('-').map(Number); return `${y}년 ${mo}월`; }
  function dowKR(ds) { return ['일', '월', '화', '수', '목', '금', '토'][new Date(ds + 'T12:00:00+09:00').getUTCDay()]; }
  function fullDateLabel(ds) { const p = ds.split('-'); return `${Number(p[0])}년 ${Number(p[1])}월 ${Number(p[2])}일 (${dowKR(ds)})`; }
  function shortDate(ds) { const p = ds.split('-'); return `${Number(p[1])}월 ${Number(p[2])}일 (${dowKR(ds)})`; }
  function lockedMsg(until) {
    const ms = Date.parse(until) - Date.now();
    const mins = Math.max(1, Math.ceil((isFinite(ms) ? ms : 0) / 60000));
    return `5회 연속 틀려서 약 ${mins}분 뒤 다시 시도할 수 있어요`;
  }

  /* ═══════════════ 🌙 v48 — 화면 테마 (라이트 · 다크 · 시스템 설정 따름) ═══════════════
     · localStorage: ledger.date_theme.v1 = 'light' | 'dark' | 'auto'
     · index.html 인라인 스크립트가 첫 페인트 전에 같은 키로 data-theme 을 먼저 맞춰 깜빡임을 막는다 */
  const THEME_KEY = 'ledger.date_theme.v1';
  function themePref() {
    try { const v = localStorage.getItem(THEME_KEY); return (v === 'light' || v === 'dark' || v === 'auto') ? v : 'auto'; } catch (e) { return 'auto'; }
  }
  function themeResolved(pref) {
    const p = pref || themePref();
    if (p === 'dark') return 'dark';
    if (p === 'light') return 'light';
    try { return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'; } catch (e) { return 'light'; }
  }
  function themeLabel(p) { return p === 'dark' ? '다크' : p === 'light' ? '라이트' : '시스템 설정 따름'; }
  function applyTheme(pref) {
    const p = (pref === 'light' || pref === 'dark' || pref === 'auto') ? pref : themePref();
    const r = themeResolved(p);
    const de = document.documentElement;
    de.setAttribute('data-theme', r);
    de.setAttribute('data-theme-pref', p);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', r === 'dark' ? '#0f1419' : '#ff6b81');
    return r;
  }
  function setThemePref(pref) {
    const p = (pref === 'light' || pref === 'dark' || pref === 'auto') ? pref : 'auto';
    try { localStorage.setItem(THEME_KEY, p); } catch (e) { }
    applyTheme(p);
    return p;
  }
  function themeQuickIcon() { return themeResolved() === 'dark' ? '☀️' : '🌙'; }

  /* ═══════════════ 디데이 · 기념일 util ═══════════════
     DB 스키마 무변경: ledger_date_memories 를 그대로 재활용한다.
       · tag = '__dday__'                 → 디데이·기념일 레코드 표식(일반 기록과 절대 섞지 않음)
       · location = 'dday:main'           → 대표 커플 시작일(D+1 기준)
       · location = 'dday:annual'         → 매년 반복 기념일
       · location = 'dday:once'           → 한 번만 기념일
       · start_date = 날짜, title = 제목, memo = 메모, sido/sigungu/lat/lng = null */
  const DD_TAG = '__dday__';
  const DD_MAIN = 'dday:main', DD_ANNUAL = 'dday:annual', DD_ONCE = 'dday:once';
  /* 내부 보조 레코드(같은 테이블 재활용 · 일반 기록/지도/통계에서 완전 제외)
     · '__comment__' : 기록 상세 코멘트(한 줄 답글) — location=부모 기록 id, title=작성자, memo=내용, start_date=날짜
     · '__heart__'   : 기록 하트(좋아요) — location=부모 기록 id, title=작성자
     · '__wish__'    : 가고 싶은 곳 위시리스트 — sido/sigungu, title=메모/이유, start_date=등록일, author_label=작성자
     · '__schedule__': 📅 월간 캘린더 약속 일정 — start_date/end_date, title=제목,
                        location='sched:type=약속;time=14:00'(유형·시간 메타), memo=장소/메모, author_label=작성자
     · '__shift__'   : 🗓️ 근무표 — start_date=날짜, title=근무 코드(주4·야2·비번·휴무·연차),
                        location='06:30~19:30 · T2 1출'(시간·근무지), memo=세부 메모, author_label=대상자(교영/승민) */
  const CM_TAG = '__comment__', HEART_TAG = '__heart__', WISH_TAG = '__wish__';
  const SCHED_TAG = '__schedule__', SHIFT_TAG = '__shift__';
  /* v27 내부 보조 레코드(같은 테이블 재활용 · 일반 기록/지도/통계에서 완전 제외)
     · '__check__' : 📝 같이 쓰는 체크리스트 — title=항목 내용, memo=짧은 메모(선택), start_date=등록일, author_label=등록한 사람,
                     location='chk:cat={여행|장보기|버킷|기타};done={0|1};by={체크한사람}'
     · '__place__' : 🍽️ 맛집 기록 — title=가게 이름, sido/sigungu=지역(선택), memo=한 줄 평/추천 메뉴,
                     start_date=등록일, author_label=작성자,
                     location='plc:cat={맛집|카페|술집|기타};rating={0~5};status={visited|want};revisit={yes|maybe|no}'
                       (+ 선택 ';url={encodeURIComponent(링크)}' — 200자 제한을 넘는 긴 링크는 memo 안 https?:// URL 로 자동 인식) */
  const CHECK_TAG = '__check__', PLACE_TAG = '__place__';
  /* v34 내부 보조 레코드(같은 테이블 재활용 · 일반 기록/지도/통계에서 완전 제외)
     · '__place_rate__' : ⭐ 맛집 기록 각자 평가(승민/교영) — location=맛집 기록 id, title/author_label=작성자,
                           memo='{"_pr":1,"r":1~5,"v":"yes|maybe|no"}' · 1인 1레코드 upsert(수정은 같은 id) */
  const RATE_TAG = '__place_rate__';
  /* v35 내부 보조 레코드(같은 테이블 재활용 · 일반 기록/지도/통계에서 완전 제외)
     · '__trip__' : 🧳 여행 — title=여행 제목, start_date=출발일, end_date=도착일, location=지역 요약, author_label=작성자,
                     memo='{"_trp":1,"endDate":"YYYY-MM-DD","region":"…","plan":[{"day":1,"text":"…"}],"checklist":[{"text":"…","done":false}],"note":"…"}' */
  const TRIP_TAG = '__trip__';
  /* v47 내부 보조 레코드(같은 테이블 재활용 · 일반 기록/지도/통계에서 완전 제외)
     · '__sub__' : 🧩 여행·기록 세부 기록 — title=제목(필수), start_date=세부 기록의 실제 날짜(YYYY-MM-DD), author_label=작성자,
                     memo='{"_sub":1,"parentId":"<부모 기록 또는 여행 id>","time":"14:30","place":"장소명","memo":"내용"}'
                     사진은 일반 기록과 같은 ledger_date_photo_add/delete 파이프라인을 그대로 쓴다 */
  const SUB_TAG = '__sub__';
  /* v50 내부 보조 레코드(같은 테이블 재활용 · 일반 기록/지도/통계·맛집·여행·캘린더·알림함·통합검색에서 완전 제외)
     · '__trash__' : 🗑️ 휴지통(소프트 삭제) — 삭제한 레코드의 date·title·location·author·lat·lng·photos 는 그대로 두고
                     tag='__trash__' · memo='{"_trash":1,"kind":"memory|place|trip|sub","origTag":"…","origMemo":"…","deletedAt":"ISO","deletedBy":"승민","origParent":"…","subCount":N}'
                     로 바꿔 보관한다. 복원은 tag·memo 만 원래 값으로 되돌린다(100% 원상 복구). */
  const TRASH_TAG = '__trash__';
  const INTERNAL_TAGS = [DD_TAG, CM_TAG, WISH_TAG, HEART_TAG, SCHED_TAG, SHIFT_TAG, CHECK_TAG, PLACE_TAG, RATE_TAG, TRIP_TAG, SUB_TAG, TRASH_TAG];
  function tagOf(m) { return String((m && m.tag) || ''); }
  function isDday(m) { return tagOf(m).startsWith(DD_TAG); }
  function isComment(m) { return tagOf(m).startsWith(CM_TAG); }
  function isHeart(m) { return tagOf(m).startsWith(HEART_TAG); }
  function isWish(m) { return tagOf(m).startsWith(WISH_TAG); }
  function isSchedule(m) { return tagOf(m).startsWith(SCHED_TAG); }
  function isShift(m) { return tagOf(m).startsWith(SHIFT_TAG); }
  function isCheck(m) { return tagOf(m).startsWith(CHECK_TAG); }
  function isPlace(m) { return tagOf(m).startsWith(PLACE_TAG); }
  function isRate(m) { return tagOf(m).startsWith(RATE_TAG); }
  function isTrip(m) { return tagOf(m).startsWith(TRIP_TAG); }
  function isSub(m) { return tagOf(m).startsWith(SUB_TAG); }
  function isTrash(m) { return tagOf(m).startsWith(TRASH_TAG); }
  function isInternalMemory(m) { const t = tagOf(m); return !!t && INTERNAL_TAGS.some(p => t.startsWith(p)); }
  function isNormalMemory(m) { return !!m && !isInternalMemory(m); }

  /* ── 📝 체크리스트 · 🍽️ 맛집 기록 메타 파싱 헬퍼 (location 문자열을 유연하게 읽는다) ── */
  const CHECK_CATS = [
    { v: '여행', label: '여행 짐', icon: '🧳', key: 'travel' },
    { v: '장보기', label: '장보기', icon: '🛒', key: 'grocery' },
    { v: '버킷', label: '버킷리스트', icon: '🌟', key: 'bucket' },
    { v: '기타', label: '기타', icon: '📌', key: 'etc' },
  ];
  const CHECK_CAT_MAP = Object.fromEntries(CHECK_CATS.map(c => [c.v, c]));
  function checkCatLabel(v) { return (CHECK_CAT_MAP[v] || CHECK_CAT_MAP['기타']).label; }
  function checkParse(m) {
    const loc = String((m && m.location) || '');
    let cat = '기타', done = false, by = '';
    if (loc.indexOf('chk:') === 0) {
      loc.slice(4).split(';').forEach(seg => {
        const i = seg.indexOf('='); if (i < 0) return;
        const k = seg.slice(0, i).trim(), v = seg.slice(i + 1).trim();
        if (k === 'cat') cat = CHECK_CAT_MAP[v] ? v : '기타';
        else if (k === 'done') done = (v === '1' || v === 'true');
        else if (k === 'by') by = v;
      });
    }
    return { cat, done, by };
  }
  function checkLocation(cat, done, by) {
    const c = CHECK_CAT_MAP[cat] ? cat : '기타';
    const who = String(by || '').replace(/[;=]/g, ' ').trim();
    return `chk:cat=${c};done=${done ? 1 : 0};by=${who}`;
  }

  /* ── 🧳 여행(__trip__) 메타 파싱 헬퍼 — memo JSON 을 유연하게 읽는다 ── */
  const TRIP_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
  function tripParse(m) {
    const out = { start: '', end: '', region: '', note: '', plan: [], checklist: [], pin: false, ord: {}, endedAt: '', endTime: '', coverId: '', photoLinks: {} };
    const s0 = String((m && m.start_date) || '');
    const e0 = String((m && m.end_date) || '');
    out.start = TRIP_YMD_RE.test(s0) ? s0 : '';
    out.end = TRIP_YMD_RE.test(e0) ? e0 : '';
    let js = null;
    try { js = JSON.parse(String((m && m.memo) || '')); } catch (e) { js = null; }
    if (js && typeof js === 'object') {
      if (TRIP_YMD_RE.test(String(js.endDate || ''))) out.end = String(js.endDate);
      out.region = String(js.region || '');
      out.note = String(js.note || '');
      if (Array.isArray(js.plan)) out.plan = js.plan.map(p => ({ day: Math.max(1, Math.round(Number(p && p.day) || 1)), text: String((p && p.text) || '') })).filter(p => p.text.trim());
      if (Array.isArray(js.checklist)) out.checklist = js.checklist.map(c => ({ text: String((c && c.text) || ''), done: !!(c && c.done) })).filter(c => c.text.trim());
      if (js.pin) out.pin = true; // v50 — ⭐ 즐겨찾기 고정(옵셔널 키)
      // v69 — 선택 키: 대표 사진(cover_id) — 여행 사진 중 대표로 지정한 사진 id
      out.coverId = (typeof js.cover_id === 'string' && js.cover_id.trim()) ? js.cover_id.trim() : '';
      // v67 — 여행 종료(수동) 시각(ISO) · 종료 시각(HH:MM, 선택) — 옵셔널 키 · 없으면 예전 봉투 그대로
      out.endedAt = (typeof js.ended_at === 'string' && js.ended_at.trim() && isFinite(Date.parse(js.ended_at))) ? js.ended_at.trim() : '';
      out.endTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(js.end_time || '').trim()) ? String(js.end_time).trim() : '';
      // v63 — 선택 키: 연결 맛집·기록(__place__/__mem__)의 DAY 안 수동 순서 { 'place:<id>': n, 'mem:<id>': n } — 드래그로 바꾸면 저장
      if (js.ord && typeof js.ord === 'object' && !Array.isArray(js.ord)) {
        Object.keys(js.ord).forEach(k => { const v = js.ord[k]; const n = Number(v); if (v != null && v !== '' && isFinite(n)) out.ord[String(k)] = Math.round(n * 1000) / 1000; });
      }
      // v72 — 선택 키: 여행 사진을 연결 맛집·기록에 참조 연결한 지도 { '<recordId>': ['<photoId>', ...] }
      if (js.photo_links && typeof js.photo_links === 'object' && !Array.isArray(js.photo_links)) {
        Object.keys(js.photo_links).forEach(k => {
          const a = Array.isArray(js.photo_links[k]) ? js.photo_links[k].filter(x => typeof x === 'string' && x).slice(0, 60) : [];
          if (k && a.length) out.photoLinks[String(k)] = a;
        });
      }
    }
    if (!out.region) out.region = String((m && m.location) || '').trim();
    if (!out.start && out.end) out.start = out.end;
    if (!out.end) out.end = out.start;
    return out;
  }
  function tripMemoEncode(tr) {
    const obj = {
      _trp: 1,
      endDate: String(tr.end || tr.start || ''),
      region: String(tr.region || '').trim(),
      plan: (tr.plan || []).map(p => ({ day: Math.max(1, Math.round(Number(p.day) || 1)), text: String(p.text || '').trim() })).filter(p => p.text),
      checklist: (tr.checklist || []).map(c => ({ text: String(c.text || '').trim(), done: !!c.done })).filter(c => c.text),
      note: String(tr.note || '').trim(),
    };
    if (tr.pin) obj.pin = true; // v50 — ⭐ 즐겨찾기 고정(옵셔널 키 · 없으면 예전 봉투 그대로)
    // v67 — 선택 키(있을 때만): 수동 종료 시각(ended_at) · 종료 시각(end_time HH:MM)
    if (tr.endedAt && isFinite(Date.parse(tr.endedAt))) obj.ended_at = String(tr.endedAt);
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(tr.endTime || '').trim())) obj.end_time = String(tr.endTime).trim();
    // v69 — 선택 키(있을 때만): 대표 사진(cover_id)
    if (tr.coverId) obj.cover_id = String(tr.coverId).trim();
    // v63 — 선택 키: 연결 맛집·기록의 DAY 안 수동 순서(드래그) — 없으면 예전 봉투 그대로
    if (tr.ord && typeof tr.ord === 'object' && !Array.isArray(tr.ord)) {
      const oo = {};
      Object.keys(tr.ord).forEach(k => { const v = tr.ord[k]; const n = Number(v); if (v != null && v !== '' && isFinite(n)) oo[String(k)] = Math.round(n * 1000) / 1000; });
      if (Object.keys(oo).length) obj.ord = oo;
    }
    // v72 — 선택 키(있을 때만): 연결 맛집·기록에 참조 연결한 여행 사진 id
    if (tr.photoLinks && typeof tr.photoLinks === 'object' && !Array.isArray(tr.photoLinks)) {
      const pl = {};
      Object.keys(tr.photoLinks).forEach(k => { const a = Array.isArray(tr.photoLinks[k]) ? tr.photoLinks[k].filter(x => typeof x === 'string' && x).slice(0, 60) : []; if (k && a.length) pl[String(k)] = a; });
      if (Object.keys(pl).length) obj.photo_links = pl;
    }
    return JSON.stringify(obj);
  }
  function tripEntries() {
    return (S.data.trips || []).map(m => ({ m, t: tripParse(m) }));
  }
  function tripDayCount(tr) {
    const s = (tr && tr.start) || '', e = (tr && tr.end) || s;
    if (!TRIP_YMD_RE.test(s)) return 1;
    const n = diffDaysDs(e && TRIP_YMD_RE.test(e) ? e : s, s) + 1;
    return Math.max(1, Math.min(60, n));
  }
  /* v67 — 여행 진행 중 판정 (ended_at 수동 종료 > end_time 경과 > 기존 날짜 기준)
     · ended_at 있으면 종료(다녀옴) · 없고 end_time(HH:MM)이 있으면 end_date + end_time KST 시각이 지나면 종료
     · 둘 다 없으면 기존처럼 오늘 <= end_date 이면 진행 중 · nowMs 는 단위 테스트용(생략 시 Date.now()) */
  function tripEndDateTimeMs(t) {
    const s = String((t && t.end) || (t && t.start) || '');
    const hm = String((t && t.endTime) || '').trim();
    if (!TRIP_YMD_RE.test(s) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hm)) return null;
    const ms = Date.parse(`${s}T${hm}:00+09:00`);
    return isFinite(ms) ? ms : null;
  }
  function isTripActive(t, nowMs) {
    if (!t) return false;
    if (t.endedAt) return false;
    const now = (nowMs != null && isFinite(Number(nowMs))) ? Number(nowMs) : Date.now();
    const endDt = tripEndDateTimeMs(t);
    if (endDt != null) return now < endDt;
    const today = dateKey(new Date(now).toISOString());
    const e = t.end || t.start || '';
    if (!TRIP_YMD_RE.test(e)) return true;
    return today <= e;
  }
  function tripEndedByTime(t, nowMs) {
    if (!t || t.endedAt) return false;
    const endDt = tripEndDateTimeMs(t);
    if (endDt == null) return false;
    const now = (nowMs != null && isFinite(Number(nowMs))) ? Number(nowMs) : Date.now();
    return now >= endDt;
  }
  function tripDDayInfo(t, today, nowMs) {
    const s = t.start, e = t.end || t.start;
    if (!s) return { text: '', cls: 'future' };
    if (!isTripActive(t, nowMs)) {
      // v67 — 수동 종료(ended_at) 또는 end_time 경과 → 다녀옴 배지
      if (t.endedAt || tripEndedByTime(t, nowMs)) return { text: '다녀옴', cls: 'past', ended: true };
      return { text: `다녀옴 · D+${diffDaysDs(today, e)}`, cls: 'past', ended: true };
    }
    if (today < s) { const d = diffDaysDs(s, today); return { text: d === 0 ? '오늘!' : `D-${d}`, cls: 'future' }; }
    if (today <= e) { const d = diffDaysDs(today, s); return { text: d === 0 ? '오늘 출발!' : `여행 중 D+${d}`, cls: 'today', active: true }; }
    return { text: `D+${diffDaysDs(today, e)}`, cls: 'past' };
  }
  function tripProgress(t) {
    const list = (t && t.checklist) || [];
    const total = list.length;
    const done = list.filter(c => c.done).length;
    return { total, done, pct: total ? Math.round(done / total * 100) : 0 };
  }
  /* 다가오는 여행: 종료일 >= 오늘, 출발일 빠른 순 · 지난 여행: 종료일 < 오늘, 최근 순 */
  function upcomingTrips(today) {
    return tripEntries().filter(x => x.t.end >= today && isTripActive(x.t)).sort((a, b) => String(a.t.start).localeCompare(String(b.t.start)) || String(a.m.created_at || '').localeCompare(String(b.m.created_at || '')));
  }
  function tripRangeText(t) {
    const s = t.start, e = t.end || t.start;
    if (!TRIP_YMD_RE.test(s)) return '';
    if (e <= s) return fullDateLabel(s);
    const nights = diffDaysDs(e, s);
    return `${shortDate(s)} ~ ${shortDate(e)} · ${nights}박 ${nights + 1}일`;
  }

  const PLACE_CATS = [
    { v: '맛집', label: '맛집', icon: '🍽️', key: 'food' },
    { v: '카페', label: '카페', icon: '☕', key: 'cafe' },
    { v: '술집', label: '술집', icon: '🍺', key: 'bar' },
    { v: '기타', label: '기타', icon: '📍', key: 'etc' },
  ];
  const PLACE_CAT_MAP = Object.fromEntries(PLACE_CATS.map(c => [c.v, c]));
  const PLACE_STATUS = { visited: '다녀옴', want: '가볼 곳' };
  const PLACE_REVISIT = { yes: '또 갈래요', maybe: '보통', no: '패스' };
  /* v34 — 상세정보 모달 각자 평가(__place_rate__)의 재방문 의사 라벨 (기존 레코드의 예전 라벨 PLACE_REVISIT 는 호환 유지) */
  const PLACE_RATE_REVISIT = { yes: '또 가고 싶음', maybe: '보통', no: '글쎄' };
  const PLACE_RATE_PEOPLE = ['승민', '교영'];
  function placeCatLabel(v) { return (PLACE_CAT_MAP[v] || PLACE_CAT_MAP['기타']).label; }
  function placeCatIcon(v) { return (PLACE_CAT_MAP[v] || PLACE_CAT_MAP['기타']).icon; }
  /* v34 — memo 컬럼 하나에 한 줄 평·추천 메뉴(memo)와 주소(address)를 함께 보관하는 호환 JSON 봉투.
     · 형식: {"_plc":1,"memo":"...","address":"..."} (긴 링크 폴백 시 "url" 추가)
     · 기존 레코드의 평문 memo 는 그대로 읽고, 주소만 들어 있는 평문(예: 금문도 '인천 강화군 길상면 강화동로 187')은
       주소로 분리해 보여 준다 — DB 원본 레코드는 건드리지 않는다. */
  function placeMemoEncode(memo, address, url, trip) { // v46: 선택 4번째 인자 {tripId, tripEx} — 봉투에 옵셔널 키로 추가 · v50: pin
    const m = String(memo == null ? '' : memo).trim();
    const a = String(address == null ? '' : address).trim();
    const u = placeSafeUrl(url);
    const tid = String((trip && trip.tripId) || '');
    const ex = (trip && Array.isArray(trip.tripEx) ? trip.tripEx : []).filter(x => typeof x === 'string' && x);
    const pin = !!(trip && trip.pin);
    if (!a && !u && !tid && !ex.length && !pin) return m;
    const o = { _plc: 1, memo: m };
    if (a) o.address = a;
    if (u) o.url = u;
    if (tid) o.tripId = tid;
    if (ex.length) o.tripEx = ex;
    if (pin) o.pin = true; // v50 — ⭐ 즐겨찾기 고정(옵셔널 키)
    return JSON.stringify(o);
  }
  function placeLooksLikeAddressOnly(raw) {
    const t = String(raw == null ? '' : raw).trim();
    if (!t || t.length > 80 || t.indexOf('\n') >= 0) return false;
    if (/(추천|맛있|맛집|웨이팅|주차|분위기|재방문|또\s*갈|가격|메뉴|예약|포장)/.test(t)) return false;
    return /(?:로|길|동|리|가|읍|면)\s*\d+(?:-\d+)?(?:\s*\(.*\))?$/.test(t) && /(?:특별시|광역시|특별자치시|도|시|군|구)\s/.test(t);
  }
  function placeMemoParts(raw) {
    const s = String(raw == null ? '' : raw);
    const t = s.trim();
    if (t.indexOf('{"_plc":1') === 0 || t.indexOf('{"_plc": 1') === 0) {
      try {
        const o = JSON.parse(t);
        if (o && o._plc === 1) {
          return { memo: String(o.memo || ''), address: String(o.address || ''), url: o.url ? placeSafeUrl(o.url) : '', envelope: true,
            tripId: String(o.tripId || ''), tripEx: Array.isArray(o.tripEx) ? o.tripEx.filter(x => typeof x === 'string' && x) : [], pin: !!o.pin };
        }
      } catch (e) { }
    }
    if (placeLooksLikeAddressOnly(s)) return { memo: '', address: t, url: '', envelope: false, tripId: '', tripEx: [], pin: false };
    return { memo: s, address: '', url: '', envelope: false, tripId: '', tripEx: [], pin: false };
  }
  function placeParse(m) {
    const loc = String((m && m.location) || '');
    let cat = '맛집', rating = 0, status = 'visited', revisit = '', url = '';
    if (loc.indexOf('plc:') === 0) {
      loc.slice(4).split(';').forEach(seg => {
        const i = seg.indexOf('='); if (i < 0) return;
        const k = seg.slice(0, i).trim(), v = seg.slice(i + 1).trim();
        if (k === 'cat') cat = PLACE_CAT_MAP[v] ? v : '기타';
        else if (k === 'rating') { const n = Math.round(Number(v)); rating = isFinite(n) ? Math.max(0, Math.min(5, n)) : 0; }
        else if (k === 'status') status = (v === 'want') ? 'want' : 'visited';
        else if (k === 'revisit') revisit = PLACE_REVISIT[v] ? v : '';
        else if (k === 'url') { try { url = placeSafeUrl(decodeURIComponent(v)); } catch (e) { url = ''; } }
      });
    }
    const mp = placeMemoParts(m && m.memo);
    // url 필드가 없거나 안전하지 않으면 봉투 url · memo 안의 https?:// URL 자동 인식 (기존 레코드 100% 호환)
    if (!url) url = mp.url || placeExtractUrl(mp.memo) || placeExtractUrl(m && m.memo);
    return { cat, rating, status, revisit, url, memo: mp.memo, address: mp.address, memoRaw: String((m && m.memo) || ''), tripId: mp.tripId || '', tripEx: mp.tripEx || [], pin: !!mp.pin };
  }
  function placeLocation(cat, rating, status, revisit, url) {
    const c = PLACE_CAT_MAP[cat] ? cat : '기타';
    const n = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
    const base = `plc:cat=${c};rating=${n};status=${status === 'want' ? 'want' : 'visited'};revisit=${PLACE_REVISIT[revisit] ? revisit : ''}`;
    const u = placeSafeUrl(url);
    return u ? `${base};url=${encodeURIComponent(u)}` : base;
  }
  /* 🗺️ 맛집 기록 지도 링크 헬퍼 — 외부 자동 요청 없음. 사용자가 <a target="_blank" rel="noopener noreferrer"> 를 클릭할 때만 새 탭으로 연다.
     · http:// 또는 https:// 스킴만 허용 (javascript:·data: 등 차단)
     · 지도앱 공유 텍스트('[지도]\n금문도\nhttps://naver.me/...')에서 URL만 추출 */
  function placeSafeUrl(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    let u; try { u = new URL(s); } catch (e) { return ''; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (!u.hostname) return '';
    return u.href;
  }
  function placeExtractUrl(text) {
    const s = String(text == null ? '' : text);
    const m = s.match(/https?:\/\/[^\s<>"'\u0000-\u001f]+/i);
    if (!m) return '';
    const cand = m[0].replace(/[)\],.;!?\]}]+$/g, '');
    return placeSafeUrl(cand);
  }
  function placeUrlFromInput(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return { url: '', state: 'empty' };
    const found = placeExtractUrl(s);
    if (found) return { url: found, state: 'ok' };
    return { url: '', state: 'invalid' };
  }
  function placeSearchQuery(p) {
    const region = String((p && (p.sigungu || p.sido)) || '').trim();
    const name = String((p && p.title) || '').trim();
    return [region, name].filter(Boolean).join(' ').trim();
  }
  /* 「카카오맵으로 열기」 버튼 주소 (v32) — 저장된 안전 http(s) 링크가 있으면 그 주소,
     없으면 시·군·구 + 가게명 키워드로 카카오맵 검색 URL 을 연다. */
  function placeKakaoOpenUrl(m, p) {
    const pp = p || placeParse(m);
    if (pp && pp.url) return pp.url;
    const q = placeSearchQuery(m);
    return q ? `https://map.kakao.com/?q=${encodeURIComponent(q)}` : 'https://map.kakao.com/';
  }
  const PLACE_LOCATION_MAX = 200; // ledger_date_memory_save 의 location 길이 제한
  function placeRegionText(p) { return [p && p.sido, p && p.sigungu].filter(Boolean).join(' '); }

  /* ═══════════════ 🧳 v46 — 여행↔기록·맛집 연동 메타 (DB 스키마 무변경)
     · 맛집(__place__): 기존 memo JSON 봉투 {"_plc":1,…} 에 옵셔널 "tripId"·"tripEx" 추가(위 placeMemoEncode/Parts).
     · 일반 기록: 여행 연동이 있을 때만 memo 를 {"_mem":1,"memo":"본문","tripId":"…","tripEx":[…]} 봉투로 저장한다.
       연동이 없으면 예전처럼 memo 평문 그대로 — 기존 텍스트 100% 호환(memMemoText 로 화면엔 본문만 표시).
     규칙:
       · tripId 가 있으면 날짜와 상관없이 그 여행에만 포함(명시 연결)
       · tripId 가 없으면 여행 기간(start~end)에 날짜가 걸치면 자동 연결
       · tripEx 에 있는 여행 id 에서는 자동 연결되지 않는다(연결 해제) */
  function memMemoParts(raw) {
    const s = String(raw == null ? '' : raw);
    const t = s.trim();
    if (t.indexOf('{"_mem":1') === 0 || t.indexOf('{"_mem": 1') === 0) {
      try {
        const o = JSON.parse(t);
        if (o && o._mem === 1) {
          // v52 — 선택 키: 카카오·현재 위치·EXIF 로 고른 장소의 주소(placeAddr · 없으면 예전 봉투 그대로)
          // v67 — 통합 기록 선택 키: 유형(cat) · 별점(rating 0~5) · 한줄평(review) · 재방문(revisit) · 시간(time HH:MM)
          const rt = Math.round(Number(o.rating) || 0);
          const rv = ['yes', 'maybe', 'no'].includes(String(o.revisit || '')) ? String(o.revisit) : '';
          const tm = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(o.time || '').trim()) ? String(o.time).trim() : '';
          return { memo: String(o.memo || ''), tripId: String(o.tripId || ''), tripEx: Array.isArray(o.tripEx) ? o.tripEx.filter(x => typeof x === 'string' && x) : [], pin: !!o.pin, placeAddr: String(o.placeAddr || ''),
            cat: String(o.cat || ''), rating: isFinite(rt) ? Math.max(0, Math.min(5, rt)) : 0, review: String(o.review || ''), revisit: rv, time: tm };
        }
      } catch (e) { }
    }
    return { memo: s, tripId: '', tripEx: [], pin: false, placeAddr: '', cat: '', rating: 0, review: '', revisit: '', time: '' };
  }
  function memMemoEncode(memo, tripId, tripEx, pin, placeAddr, ex) { // v52: 5번째 인자 placeAddr — 선택 키 · v67: 6번째 ex {cat,rating,review,revisit,time}
    const text = String(memo == null ? '' : memo).trim();
    const tid = String(tripId || '');
    const exIds = (Array.isArray(tripEx) ? tripEx : []).filter(x => typeof x === 'string' && x);
    const pinned = !!pin;
    const pa = String(placeAddr == null ? '' : placeAddr).trim().slice(0, 150);
    const e = ex || {};
    const cat = String(e.cat == null ? '' : e.cat).trim().slice(0, 24);
    const rtRaw = Math.round(Number(e.rating) || 0);
    const rating = (isFinite(rtRaw) && rtRaw > 0) ? Math.max(1, Math.min(5, rtRaw)) : 0;
    const review = String(e.review == null ? '' : e.review).trim().slice(0, 200);
    const revisit = ['yes', 'maybe', 'no'].includes(String(e.revisit || '')) ? String(e.revisit) : '';
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(e.time || '').trim()) ? String(e.time).trim() : '';
    const hasExtra = !!(cat || rating || review || revisit || time);
    if (!tid && !exIds.length && !pinned && !pa && !hasExtra) return text; // v50: pin 해제·주소 없음 → 평문으로 복귀
    const o = { _mem: 1, memo: text };
    if (tid) o.tripId = tid;
    if (exIds.length) o.tripEx = exIds;
    if (pinned) o.pin = true;
    if (pa) o.placeAddr = pa; // v52 — 선택 키(있을 때만)
    if (cat) o.cat = cat;
    if (rating) o.rating = rating;
    if (review) o.review = review;
    if (revisit) o.revisit = revisit;
    if (time) o.time = time;
    return JSON.stringify(o);
  }
  /* v67 — 통합 기록 유형/별점/한줄평/재방문 공통 헬퍼 (기록·맛집 모두 같은 칩으로 보여 준다) */
  const REC_CATS = [
    { v: '일상', label: '일상', icon: '📸', key: 'daily' },
    { v: '맛집', label: '맛집', icon: '🍽️', key: 'food' },
    { v: '카페', label: '카페', icon: '☕', key: 'cafe' },
    { v: '여행', label: '여행', icon: '🧳', key: 'trip' },
  ];
  const REC_CAT_MAP = Object.fromEntries(REC_CATS.map(c => [c.v, c]));
  const REC_REVISIT = { yes: '또 갈래요', maybe: '보통', no: '패스' };
  const CUSTOM_CATS_KEY = 'our_log_custom_cats_v1';
  function customCatsLoad() {
    try {
      const arr = JSON.parse(localStorage.getItem(CUSTOM_CATS_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.map(x => (typeof x === 'string') ? { name: x, n: 1, last: 0 } : { name: String((x && x.name) || '').trim().slice(0, 20), n: Math.max(1, Number(x && x.n) || 1), last: Number(x && x.last) || 0 })
        .filter(x => x.name).slice(0, 8);
    } catch (e) { return []; }
  }
  function customCatsSave(list) {
    try { localStorage.setItem(CUSTOM_CATS_KEY, JSON.stringify((list || []).slice(0, 8))); } catch (e) { }
  }
  function customCatsRemember(name) {
    const nm = String(name || '').trim().slice(0, 20);
    if (!nm || REC_CAT_MAP[nm] || nm === '기타') return;
    const list = customCatsLoad().filter(x => x.name !== nm);
    list.unshift({ name: nm, n: 1, last: Date.now() });
    // 최근·빈도순: 빈도 내림차순 → 같으면 최근순 · 최대 8개
    const sel = list.sort((a, b) => (b.n - a.n) || (b.last - a.last)).slice(0, 8);
    customCatsSave(sel);
  }
  function customCatsForget(name) {
    const nm = String(name || '').trim();
    customCatsSave(customCatsLoad().filter(x => x.name !== nm));
  }
  function recCatInfo(v) {
    const k = String(v || '').trim();
    if (REC_CAT_MAP[k]) return REC_CAT_MAP[k];
    return { v: k || '일상', label: k || '일상', icon: '🏷️', key: 'custom' };
  }
  /* 일반 기록의 통합 메타 — 봉투에 없으면 기존 tag 로 유추(예전 데이터 100% 호환) */
  function memExtra(m) {
    const mp = memMemoParts(m && m.memo);
    const tag = String((m && m.tag) || '');
    let cat = mp.cat;
    if (!cat) {
      if (tag.includes('여행') || isTravelMemory(m)) cat = '여행';
      else if (tag.includes('맛집') || tag.includes('맛')) cat = '맛집';
      else if (tag.includes('카페')) cat = '카페';
      else cat = '일상';
    }
    return { cat, rating: mp.rating || 0, review: mp.review || '', revisit: mp.revisit || '', time: mp.time || '' };
  }
  function memExtraOfParts(mm) {
    const p = mm || {};
    return { cat: p.cat || '', rating: p.rating || 0, review: p.review || '', revisit: p.revisit || '', time: p.time || '' };
  }
  /* 타임라인 유형 분류 — __place__ 도 통합 맛집/카페 유형으로 자연스럽게 분류(DB 수정 없음) */
  function recordTypeOf(m) {
    if (!m) return '일상';
    if (isTrip(m)) return '여행';
    if (isPlace(m)) {
      const p = placeParse(m);
      if (p.cat === '맛집') return '맛집';
      if (p.cat === '카페') return '카페';
      return '기타';
    }
    if (isTravelMemory(m)) return '여행';
    return memExtra(m).cat || '일상';
  }
  function memMemoText(m) { return memMemoParts(m && m.memo).memo; }
  /* v50 — ⭐ 즐겨찾기 고정 여부(기록·맛집·여행 공통) */
  function isPinnedRecord(m) {
    if (!m) return false;
    if (isPlace(m)) return !!placeParse(m).pin;
    if (isTrip(m)) return !!tripParse(m).pin;
    return !!memMemoParts(m && m.memo).pin;
  }

  /* ═══════════════ 🗑️ v50 — 휴지통(소프트 삭제) 헬퍼 (DB 스키마 무변경 · 기존 __trash__ 레코드를 __trash__ 태그로 보관) ═══════════════ */
  function trashParse(m) {
    const out = { kind: 'memory', origTag: '', origMemo: '', deletedAt: '', deletedBy: '', origParent: '', subCount: 0 };
    const t = String((m && m.memo) || '').trim();
    if (t.indexOf('{"_trash":1') === 0 || t.indexOf('{"_trash": 1') === 0) {
      try {
        const o = JSON.parse(t);
        if (o && o._trash === 1) {
          out.kind = ['memory', 'place', 'trip', 'sub'].includes(o.kind) ? o.kind : 'memory';
          out.origTag = String(o.origTag || '');
          out.origMemo = o.origMemo == null ? '' : String(o.origMemo);
          out.deletedAt = String(o.deletedAt || '');
          out.deletedBy = String(o.deletedBy || '');
          out.origParent = String(o.origParent || '');
          out.subCount = Math.max(0, Number(o.subCount) || 0);
        }
      } catch (e) { }
    }
    return out;
  }
  function trashEnvelope(kind, origTag, origMemo, extra) {
    const o = { _trash: 1, kind, origTag: String(origTag || ''), origMemo: origMemo == null ? '' : String(origMemo), deletedAt: new Date().toISOString(), deletedBy: currentAuthor() };
    if (extra && extra.origParent) o.origParent = String(extra.origParent);
    if (extra && extra.subCount) o.subCount = Math.max(0, Math.round(extra.subCount));
    return JSON.stringify(o);
  }
  function trashEntries() {
    return (S.data.trashes || []).map(m => ({ m, e: trashParse(m) }))
      .sort((a, b) => String(b.e.deletedAt).localeCompare(String(a.e.deletedAt)) || String(b.m.created_at || '').localeCompare(String(a.m.created_at || '')));
  }
  function trashAgeDays(e) {
    const t = Date.parse((e && e.deletedAt) || '');
    if (!isFinite(t)) return 0;
    return Math.max(0, Math.floor((Date.now() - t) / 86400000));
  }
  function trashKindMeta(kind) {
    if (kind === 'place') return { icon: '🍽️', label: '맛집 기록' };
    if (kind === 'trip') return { icon: '🧳', label: '여행' };
    if (kind === 'sub') return { icon: '🧩', label: '세부 기록' };
    return { icon: '📸', label: '일반 기록' };
  }
  /* 원본 컬럼(date·title·location·author·lat·lng·photos)은 그대로 두고 tag·memo 만 휴지통 봉투로 바꾼 저장 payload */
  function trashRecordPayload(m, env) {
    const lat = Number(m && m.lat), lng = Number(m && m.lng);
    const hasCoord = m && m.lat != null && m.lng != null && isFinite(lat) && isFinite(lng);
    return {
      id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
      sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
      tag: TRASH_TAG, author_label: m.author_label || null, memo: env,
      lat: hasCoord ? lat : null, lng: hasCoord ? lng : null,
    };
  }
  /* 영구 삭제할 때 부모에 딸린 내부 레코드(코멘트·하트·평가·세부 기록)도 함께 정리 */
  async function purgeRelatedForTrash(id, e) {
    if (e.kind === 'memory' || e.kind === 'place') {
      const rel = (S.data.comments || []).concat(S.data.hearts || []).concat(S.data.rates || []).filter(x => x.location === id)
        .concat((S.data.subs || []).filter(x => subParse(x).parentId === id));
      for (const r0 of rel) { try { await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: r0.id }); } catch (er) { } }
    } else if (e.kind === 'trip') {
      const subs = (S.data.subs || []).filter(x => subParse(x).parentId === id);
      for (const sb of subs) { try { await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: sb.id }); } catch (er) { } }
    }
  }
  let trashBusy = false;
  async function restoreTrashItem(id) {
    if (!id || trashBusy) return;
    const tr = (S.data.trashes || []).find(x => x.id === id);
    if (!tr) return;
    const e = trashParse(tr);
    trashBusy = true;
    try {
      const lat = Number(tr.lat), lng = Number(tr.lng);
      const hasCoord = tr.lat != null && tr.lng != null && isFinite(lat) && isFinite(lng);
      const payload = {
        id: tr.id, title: tr.title || '', start_date: tr.start_date || null, end_date: tr.end_date || null,
        sido: tr.sido || null, sigungu: tr.sigungu || null, location: tr.location || null,
        tag: e.origTag || null, author_label: tr.author_label || null, memo: e.origMemo || null,
        lat: hasCoord ? lat : null, lng: hasCoord ? lng : null,
      };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error('복원하지 못했어요');
      await loadData();
      rerenderPreserving();
      toast(`‘${tr.title || '항목'}’을(를) 복원했어요`);
    } catch (err) {
      if (err instanceof AuthError) { trashBusy = false; authLost(); return; }
      toast(err && err.message ? err.message : '복원하지 못했어요', true);
    } finally { trashBusy = false; }
  }
  async function purgeTrashItem(id) {
    if (!id || trashBusy) return;
    const tr = (S.data.trashes || []).find(x => x.id === id);
    if (!tr) return;
    const e = trashParse(tr);
    if (!confirm(`‘${tr.title || '항목'}’을(를) 영구 삭제할까요?\n되돌릴 수 없어요.`)) return;
    trashBusy = true;
    try {
      await purgeRelatedForTrash(id, e);
      const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
      if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('영구 삭제하지 못했어요');
      dropPhotoCache((tr.photos || []).map(p => p.id));
      await loadData();
      rerenderPreserving();
      toast(`‘${tr.title || '항목'}’을(를) 영구 삭제했어요`);
    } catch (err) {
      if (err instanceof AuthError) { trashBusy = false; authLost(); return; }
      toast(err && err.message ? err.message : '영구 삭제하지 못했어요', true);
    } finally { trashBusy = false; }
  }
  async function emptyTrash() {
    if (trashBusy) return;
    const list = trashEntries();
    if (!list.length) { toast('휴지통이 비어 있어요'); return; }
    if (!confirm(`휴지통의 ${list.length}개 항목을 모두 영구 삭제할까요?\n되돌릴 수 없어요.`)) return;
    trashBusy = true;
    try {
      let done = 0;
      for (const { m: tr, e } of list) {
        await purgeRelatedForTrash(tr.id, e);
        const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: tr.id });
        if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('휴지통을 비우지 못했어요');
        dropPhotoCache((tr.photos || []).map(p => p.id));
        done++;
      }
      await loadData();
      rerenderPreserving();
      toast(`휴지통을 비웠어요 (${done}개 영구 삭제)`);
    } catch (err) {
      if (err instanceof AuthError) { trashBusy = false; authLost(); return; }
      try { await loadData(); rerenderPreserving(); } catch (e2) { }
      toast(err && err.message ? err.message : '휴지통을 비우지 못했어요', true);
    } finally { trashBusy = false; }
  }
  function trashModalHTML() {
    const list = trashEntries();
    const rows = list.length ? list.map(({ m, e }) => {
      const km = trashKindMeta(e.kind);
      const age = trashAgeDays(e);
      const old = age >= 30;
      const dateTxt = (e.deletedAt && isFinite(Date.parse(e.deletedAt))) ? fullDateLabel(dateKey(e.deletedAt)) : '';
      const origTagTxt = (e.origTag && e.origTag.indexOf('__') !== 0) ? ` · #${e.origTag}` : '';
      const note = e.subCount ? ` · 세부 기록 ${e.subCount}개 포함` : (e.kind === 'sub' && e.origParent ? ' · 부모 여행에 다시 붙어요' : '');
      const delBy = shownAuthor(e.deletedBy) || e.deletedBy || '알 수 없음';
      return `<div class="d-trash-row" id="trash-item-${esc(m.id)}" data-id="${esc(m.id)}">
          <div class="d-trash-top">
            <span class="d-trash-kind ${esc(e.kind)}" id="trash-kind-${esc(m.id)}">${km.icon} ${esc(km.label)}</span>
            ${old ? `<span class="d-trash-old" id="trash-old-${esc(m.id)}">30일 경과</span>` : ''}
          </div>
          <div class="d-trash-title" id="trash-title-${esc(m.id)}">${esc(m.title || '제목 없음')}${origTagTxt ? `<small>${esc(origTagTxt)}</small>` : ''}</div>
          <div class="d-trash-meta">🗑️ ${esc(dateTxt || '삭제일 모름')} · ✍️ ${esc(delBy)} 삭제${esc(note)}</div>
          <div class="d-trash-btns">
            <button type="button" class="btn btn-primary btn-sm d-trash-restore" data-act="trash-restore" data-id="${esc(m.id)}" id="trash-restore-${esc(m.id)}"${trashBusy ? ' disabled' : ''}>↩️ 복원</button>
            <button type="button" class="btn btn-danger btn-sm d-trash-purge" data-act="trash-purge" data-id="${esc(m.id)}" id="trash-purge-${esc(m.id)}"${trashBusy ? ' disabled' : ''}>영구 삭제</button>
          </div>
        </div>`;
    }).join('') : `<div class="d-trash-empty" id="trash-empty"><span class="big">🗑️</span>휴지통이 비어 있어요<div>삭제한 기록·맛집·여행·세부 기록이 여기에 보관돼요</div></div>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-trash-modal" id="trash-modal" role="dialog" aria-modal="true" aria-labelledby="trash-modal-title">
      <div class="modal-head">
        <h3 class="modal-title" id="trash-modal-title">🗑️ 휴지통 <span class="d-trash-count" id="trash-modal-count">${list.length}</span></h3>
        <button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="trash-close-x">✕</button>
      </div>
      <div class="modal-body">
        <p class="d-trash-desc">삭제한 기록·맛집·여행·세부 기록을 여기에 보관해요. <b>복원</b>하면 원래 태그·메모·사진 그대로 돌아와요. 30일이 지난 항목은 <b>30일 경과</b>로 표시돼요(자동 삭제 없음).</p>
        <div class="d-trash-list" id="trash-list">${rows}</div>
        <div class="modal-foot d-trash-foot">
          <button type="button" class="btn btn-danger" data-act="trash-empty" id="trash-empty-btn"${(list.length && !trashBusy) ? '' : ' disabled'}>휴지통 비우기</button>
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="modal-close" id="trash-close-btn">닫기</button>
        </div>
      </div>
    </div></div>`;
  }

  /* ═══════════════ 🔍 v50 — 앱 전체 통합 검색 (기록 · 맛집 · 여행 · 세부 기록) + ⭐ 즐겨찾기만 ═══════════════ */
  const GS_FILTERS = [{ v: 'all', label: '전체' }, { v: 'mem', label: '기록' }, { v: 'place', label: '맛집' }, { v: 'trip', label: '여행' }, { v: 'sub', label: '세부' }];
  const GS_KIND_LABEL = { mem: '기록', place: '맛집', trip: '여행', sub: '세부' };
  function gsCorpus() {
    const out = [];
    const parentIds = new Set((S.data.memories || []).map(x => x.id).concat((S.data.trips || []).map(x => x.id)));
    for (const m of (S.data.memories || [])) {
      out.push({ kind: 'mem', icon: tagEmoji(m.tag), id: m.id, title: m.title || '기록', date: memoryDate(m), pinned: isPinnedRecord(m),
        sub: [regionLine(m), m.author_label ? '✍️ ' + shownAuthor(m.author_label) : ''].filter(Boolean).join(' · '),
        hay: [m.title, memMemoText(m), m.location, m.sido, m.sigungu, m.tag, m.author_label, '기록'].filter(Boolean).join(' ').toLowerCase() });
    }
    for (const m of (S.data.places || [])) {
      const p = placeParse(m);
      out.push({ kind: 'place', icon: placeCatIcon(p.cat), id: m.id, title: m.title || '가게', date: memoryDate(m), pinned: isPinnedRecord(m),
        sub: [placeCatLabel(p.cat), p.address || placeRegionText(m)].filter(Boolean).join(' · '),
        hay: [m.title, p.memo, p.address, m.location, m.sido, m.sigungu, m.tag, m.author_label, placeCatLabel(p.cat), PLACE_STATUS[p.status], '맛집'].filter(Boolean).join(' ').toLowerCase() });
    }
    for (const m of (S.data.trips || [])) {
      const t = tripParse(m);
      out.push({ kind: 'trip', icon: '🧳', id: m.id, title: m.title || '여행', date: t.start, pinned: !!t.pin,
        sub: [tripRangeText(t), t.region].filter(Boolean).join(' · '),
        hay: [m.title, t.region, t.note, (t.plan || []).map(x => x.text).join(' '), (t.checklist || []).map(x => x.text).join(' '), m.author_label, '여행'].filter(Boolean).join(' ').toLowerCase() });
    }
    for (const m of (S.data.subs || [])) {
      const s = subParse(m);
      if (s.parentId && !parentIds.has(s.parentId)) continue; // 부모가 휴지통에 있으면 세부 기록도 숨김
      out.push({ kind: 'sub', icon: subKindIcon2(s), id: m.id, title: s.title || (isCandSub(s) ? '가볼 후보' : (isStaySub(s) ? '숙소·예약' : '세부 기록')), date: s.date, pinned: false,
        sub: [s.time, s.place, s.memo].filter(Boolean).join(' · ').slice(0, 70),
        hay: [s.title, s.place, s.memo, s.time, s.author, '세부'].filter(Boolean).join(' ').toLowerCase() });
    }
    return out;
  }
  function gsFilteredByQuery() {
    const q = String(S.gsQuery || '').trim().toLowerCase();
    let list = gsCorpus();
    if (S.gsPinOnly) list = list.filter(x => x.pinned);
    if (q) list = list.filter(x => x.hay.includes(q));
    return list;
  }
  function gsCounts() {
    const list = gsFilteredByQuery();
    const c = { all: list.length, mem: 0, place: 0, trip: 0, sub: 0 };
    for (const x of list) c[x.kind]++;
    return c;
  }
  function gsMatches() {
    let list = gsFilteredByQuery();
    const f = S.gsFilter || 'all';
    if (f !== 'all') list = list.filter(x => x.kind === f);
    list.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || String(b.date || '').localeCompare(String(a.date || '')) || String(a.title).localeCompare(String(b.title)));
    return list;
  }
  function gsPillsHTML() {
    const c = gsCounts();
    return GS_FILTERS.map(f => `<button type="button" class="chip d-gs-pill${S.gsFilter === f.v ? ' on' : ''}" data-act="gs-filter" data-val="${f.v}" id="gs-pill-${f.v}" aria-pressed="${S.gsFilter === f.v}">${esc(f.label)} <b>${c[f.v]}</b></button>`).join('')
      + `<button type="button" class="chip d-gs-pill d-gs-pinpill${S.gsPinOnly ? ' on' : ''}" data-act="gs-pinonly" id="gs-pill-pin" aria-pressed="${S.gsPinOnly}">⭐ 즐겨찾기만</button>`;
  }
  function gsResultsHTML() {
    const list = gsMatches();
    if (!list.length) {
      const q = String(S.gsQuery || '').trim();
      return `<div class="d-gs-empty" id="gs-empty"><span class="big">🔍</span>${q ? `‘${esc(q)}’와 일치하는 결과가 없어요` : '검색어를 입력하거나 종류를 골라 보세요'}<div>기록 · 맛집 · 여행 · 세부 기록을 한 번에 찾아요</div></div>`;
    }
    const thisYear = todayKST().slice(0, 4);
    return list.map(x => {
      const dt = TRIP_YMD_RE.test(String(x.date || '')) ? (String(x.date).slice(0, 4) === thisYear ? shortDate(x.date) : fullDateLabel(x.date)) : '';
      return `<button type="button" class="d-gs-row" data-act="gs-open" data-kind="${esc(x.kind)}" data-id="${esc(x.id)}" id="gs-row-${esc(x.kind)}-${esc(x.id)}">
        <span class="d-gs-ico" aria-hidden="true">${x.icon}</span>
        <span class="d-gs-body">
          <span class="d-gs-top"><span class="d-gs-badge ${esc(x.kind)}">${esc(GS_KIND_LABEL[x.kind])}</span>${x.pinned ? '<span class="d-gs-pin" aria-label="즐겨찾기">⭐</span>' : ''}<b class="d-gs-title">${esc(x.title)}</b></span>
          <span class="d-gs-sub">${esc([dt, x.sub].filter(Boolean).join(' · '))}</span>
        </span>
        <span class="d-gs-arr" aria-hidden="true">›</span>
      </button>`;
    }).join('');
  }
  function gsRefreshUI() {
    const pills = $('#gs-pills'); if (pills) pills.innerHTML = gsPillsHTML();
    const box = $('#gs-list'); if (box) box.innerHTML = gsResultsHTML();
    const cnt = $('#gs-count'); if (cnt) cnt.innerHTML = `결과 <b>${gsCounts().all}</b>개`;
    const clr = $('#gsearch-clear'); if (clr) clr.hidden = !String(S.gsQuery || '').trim();
  }
  function gsearchModalHTML() {
    const q = S.gsQuery || '';
    return `<div class="modal-backdrop d-gs-backdrop" data-act="modal-backdrop"><div class="modal d-gs-modal" id="gsearch-modal" role="dialog" aria-modal="true" aria-labelledby="gsearch-title">
      <div class="modal-head">
        <h3 class="modal-title" id="gsearch-title">🔍 전체 검색</h3>
        <button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="gsearch-close-x">✕</button>
      </div>
      <div class="modal-body">
        <div class="d-search d-gs-search">
          <input id="gsearch-input" type="search" data-input="gsearch" placeholder="제목 · 주소 · 지역 · 메모 · 태그 · 작성자 검색" value="${esc(q)}" autocomplete="off" aria-label="앱 전체 통합 검색">
          <button type="button" class="d-search-clear" data-act="gs-clear" id="gsearch-clear" aria-label="검색어 지우기"${q ? '' : ' hidden'}>✕</button>
        </div>
        <div class="chips d-gs-pills" id="gs-pills" role="group" aria-label="검색 종류 필터">${gsPillsHTML()}</div>
        <div class="d-gs-count" id="gs-count"><span>결과 <b>${gsCounts().all}</b>개</span><button type="button" class="d-gs-places" data-act="places-open" id="gs-places-btn">📍 장소별로 보기</button></div>
        <div class="d-gs-list" id="gs-list">${gsResultsHTML()}</div>
      </div>
    </div></div>`;
  }
  let pinBusy = false;
  async function togglePinRecord(kind, id) {
    if (!id || pinBusy) return;
    pinBusy = true;
    try {
      let payload; let wasPinned;
      if (kind === 'place') {
        const m = (S.data.places || []).find(x => x.id === id); if (!m) throw new Error('맛집 기록을 찾을 수 없어요');
        const p = placeParse(m); wasPinned = !!p.pin;
        const urlInLoc = /(?:^|;)url=/.test(String(m.location || ''));
        const co = placeRecordCoords(m);
        const memoField = placeMemoEncode(p.memo, p.address, (!urlInLoc && p.url) ? p.url : '', { tripId: p.tripId || '', tripEx: p.tripEx || [], pin: !wasPinned });
        payload = {
          id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
          sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
          tag: PLACE_TAG, author_label: m.author_label || null, memo: memoField || null,
          lat: co ? co.lat : null, lng: co ? co.lng : null,
        };
      } else if (kind === 'trip') {
        const m = (S.data.trips || []).find(x => x.id === id); if (!m) throw new Error('여행을 찾을 수 없어요');
        const t = tripParse(m); wasPinned = !!t.pin;
        const next = Object.assign({}, t, { pin: !wasPinned });
        payload = {
          id: m.id, title: m.title || '', start_date: t.start || m.start_date, end_date: t.end || null,
          location: t.region ? t.region.slice(0, 200) : null, memo: tripMemoEncode(next), tag: TRIP_TAG,
          author_label: m.author_label || currentAuthor(), sido: null, sigungu: null,
        };
      } else {
        const m = (S.data.memories || []).find(x => x.id === id); if (!m) throw new Error('기록을 찾을 수 없어요');
        const mm = memMemoParts(m.memo); wasPinned = !!mm.pin;
        const memoField = memMemoEncode(mm.memo, mm.tripId, mm.tripEx, !wasPinned, mm.placeAddr, memExtraOfParts(mm));
        payload = {
          id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
          sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
          tag: m.tag || null, author_label: m.author_label || null, memo: memoField || null,
        };
      }
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '내용이 너무 길어요' : '즐겨찾기를 바꾸지 못했어요');
      await loadData();
      rerenderPreserving();
      toast(wasPinned ? '즐겨찾기에서 뺐어요' : '⭐ 즐겨찾기에 고정했어요');
    } catch (e) {
      if (e instanceof AuthError) { pinBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '즐겨찾기를 바꾸지 못했어요', true);
    } finally { pinBusy = false; }
  }

  /* ═══════════════ 📋 v50 — 여행 코스·체크리스트 복제 (원본 그대로 · 사진은 복사하지 않음) ═══════════════ */
  let tripDupBusy = false;
  function memDupEligible(m) { return isTravelMemory(m) || subsFor(m.id).length > 0; }
  function tripDupSource(kind, id) {
    if (kind === 'trip') {
      const m = (S.data.trips || []).find(x => x.id === id); if (!m) return null;
      const t = tripParse(m);
      const subs = planSubsFor(m.id).map(x => x.s);
      const linked = tripLinkedItems(t, m.id).filter(it => it.kind === 'place').map(it => (S.data.places || []).find(p => p.id === it.id)).filter(Boolean);
      return { kind: 'trip', m, title: m.title || '여행', start: t.start || todayKST(), end: t.end || t.start || todayKST(), region: t.region || '', note: t.note || '',
        plan: (t.plan || []).map(p => ({ day: p.day, text: p.text })), checklist: (t.checklist || []).map(c => ({ text: c.text })), subs, places: linked };
    }
    const m = (S.data.memories || []).find(x => x.id === id); if (!m) return null;
    const start = TRIP_YMD_RE.test(String(m.start_date || '')) ? m.start_date : todayKST();
    const end0 = TRIP_YMD_RE.test(String(m.end_date || '')) ? m.end_date : start;
    const end = end0 >= start ? end0 : start;
    const subs = planSubsFor(m.id).map(x => x.s);
    const places = (S.data.places || []).filter(pl => { const ds = memoryDate(pl); return TRIP_YMD_RE.test(ds) && ds >= start && ds <= end; });
    const checkList = (S.data.checks || []).filter(ck => checkParse(ck).cat === '여행').map(ck => ({ text: ck.title || '' })).filter(x => x.text);
    return { kind: 'mem', m, title: m.title || '기록', start, end, region: [m.sido, m.sigungu].filter(Boolean).join(' ') || (m.location || ''), note: '', plan: [], checklist: checkList, subs, places };
  }
  function dupEndDate(start, dur) {
    if (!TRIP_YMD_RE.test(String(start || ''))) return '';
    return addDaysDs(start, Math.max(0, Number(dur) || 0));
  }
  function updateDupEndHint() {
    const d = S.dupDraft; if (!d) return;
    const el = $('#trip-dup-end-hint'); if (!el) return;
    const end = dupEndDate(d.start, d.dur);
    const nights = Math.max(0, Number(d.dur) || 0);
    el.textContent = `도착일은 기간을 그대로 유지해 자동으로 정해져요 → ${end || '날짜 선택'}${nights ? ` (${nights}박 ${nights + 1}일)` : ' (당일치기)'}`;
  }
  function openTripDup(kind, id) {
    const src = tripDupSource(kind, id);
    if (!src) { toast('복제할 여행을 찾을 수 없어요', true); return; }
    const today = todayKST();
    const defStart = (TRIP_YMD_RE.test(src.start) && src.start >= today) ? src.start : today;
    const dur = Math.max(0, diffDaysDs(src.end, src.start));
    const rng = TRIP_YMD_RE.test(src.start) ? (src.end > src.start ? `${shortDate(src.start)} ~ ${shortDate(src.end)}` : shortDate(src.start)) : '';
    const back = (S.modal && (S.modal.type === 'trip-view' || S.modal.type === 'mem-view')) ? Object.assign({}, S.modal, { zoom: false, photoIdx: 0 }) : null;
    S.dupDraft = {
      kind, id, title: `${src.title} (복사)`.slice(0, 80), start: defStart, dur,
      copySubs: src.subs.length > 0, copyCheck: src.checklist.length > 0, includePlaces: src.places.length > 0,
      hasSubs: src.subs.length > 0, hasCheck: src.checklist.length > 0, hasPlaces: src.places.length > 0,
      srcTitle: src.title, srcRange: rng + (src.region ? ` · ${src.region}` : ''),
      srcCounts: { subs: src.subs.length, plan: src.plan.length, check: src.checklist.length, places: src.places.length },
      backModal: back, busy: false, progress: '',
    };
    S.modal = { type: 'trip-dup' };
    pushHist('modal:trip-dup');
    renderModal();
  }
  function tripDupModalHTML() {
    const d = S.dupDraft; if (!d) return '';
    const dis = d.busy ? 'disabled' : '';
    const end = dupEndDate(d.start, d.dur);
    const nights = Math.max(0, Number(d.dur) || 0);
    const endHint = `도착일은 기간을 그대로 유지해 자동으로 정해져요 → ${end || '날짜 선택'}${nights ? ` (${nights}박 ${nights + 1}일)` : ' (당일치기)'}`;
    const chk = (key, id, ico, label, desc, has, count) => `<label class="d-dup-check${has ? '' : ' off'}" id="trip-dup-opt-${key}"><input type="checkbox" id="trip-dup-${key}-chk" data-dup="${key}" ${(d[key] && has) ? 'checked' : ''} ${(has && !d.busy) ? '' : 'disabled'}><span><b>${ico} ${esc(label)}</b><small>${esc(desc)}${has ? ` (${count}${key === 'includePlaces' ? '곳' : '개'})` : ' · 해당 없음'}</small></span></label>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-dup-modal" id="trip-dup-modal" role="dialog" aria-modal="true" aria-labelledby="trip-dup-title">
      <div class="modal-head"><h3 class="modal-title" id="trip-dup-title">📋 복제해서 새 여행</h3><button type="button" class="icon-btn" data-act="trip-dup-cancel" aria-label="닫기" id="trip-dup-close-x" ${dis}>✕</button></div>
      <div class="modal-body">
        <div class="d-dup-src" id="trip-dup-source">
          <span class="d-dup-srclbl">복제 원본</span>
          <b id="trip-dup-src-title">${esc(d.srcTitle)}</b>
          <small id="trip-dup-src-meta">${esc(d.srcRange)} · 세부 기록 ${d.srcCounts.subs} · 일정 ${d.srcCounts.plan} · 준비물 ${d.srcCounts.check}${d.srcCounts.places ? ` · 연결 맛집 ${d.srcCounts.places}` : ''}</small>
        </div>
        <div class="field"><label for="trip-dup-title-input">새 여행 제목 <span class="d-req">*</span></label><input class="input" id="trip-dup-title-input" type="text" maxlength="80" data-dup="title" value="${esc(d.title)}" autocomplete="off" ${dis}></div>
        <div class="field"><label for="trip-dup-start-input">새 출발일 <span class="d-req">*</span></label><input class="input" id="trip-dup-start-input" type="date" data-dup="start" value="${esc(d.start)}" ${dis}><div class="d-hint" id="trip-dup-end-hint">${esc(endHint)}</div></div>
        <div class="d-dup-opts" id="trip-dup-opts" role="group" aria-label="복제 옵션">
          ${chk('copySubs', 'subs', '🧩', '세부 기록 코스 복사', '출발일 차이만큼 날짜를 자동 이동 · 사진은 복사하지 않아요', d.hasSubs, d.srcCounts.subs)}
          ${chk('copyCheck', 'check', '🎒', '준비물 체크리스트 복사', '완료 표시는 풀어서 새 여행 준비물로 넣어요', d.hasCheck, d.srcCounts.check)}
          ${chk('includePlaces', 'places', '🍽️', '연결된 맛집 포함', '연결된 맛집을 새 여행 코스(세부 기록)로 옮겨 담아요 · 원본 맛집·사진은 그대로', d.hasPlaces, d.srcCounts.places)}
        </div>
        ${d.progress ? `<div class="d-progress" id="trip-dup-progress">${esc(d.progress)}</div>` : ''}
        <div class="modal-foot">
          <button type="button" class="btn" data-act="trip-dup-cancel" id="trip-dup-cancel-btn" ${dis}>취소</button>
          <button type="button" class="btn btn-primary" data-act="trip-dup-save" id="trip-dup-save-btn" ${dis}>${d.busy ? '복제 중…' : '📋 복제하기'}</button>
        </div>
      </div>
    </div></div>`;
  }
  async function saveTripDup() {
    const d = S.dupDraft; if (!d || d.busy || tripDupBusy) return;
    const title = String(d.title || '').trim();
    if (!title) { toast('새 여행 제목을 입력해 주세요', true); return; }
    if (title.length > 80) { toast('여행 제목은 80자 이하로 입력해 주세요', true); return; }
    if (!TRIP_YMD_RE.test(String(d.start || ''))) { toast('새 출발일을 선택해 주세요', true); return; }
    const src = tripDupSource(d.kind, d.id);
    if (!src) { toast('복제할 원본을 찾을 수 없어요', true); return; }
    const offset = diffDaysDs(d.start, src.start);
    const newStart = d.start;
    const newEnd = addDaysDs(src.end, offset);
    const plan = src.plan.map(p => ({ day: p.day, text: p.text }));
    const checklist = d.copyCheck ? src.checklist.map(c => ({ text: String(c.text || '').slice(0, 60), done: false })) : [];
    const memo = tripMemoEncode({ start: newStart, end: newEnd, region: src.region, note: src.note, plan, checklist, pin: false });
    if (memo.length > 5000) { toast('일정·체크리스트가 너무 많아요. 항목을 줄여 주세요', true); return; }
    d.busy = true; d.progress = ''; tripDupBusy = true; renderModalKeepScroll();
    try {
      const payload = { title, start_date: newStart, end_date: newEnd, location: src.region ? src.region.slice(0, 200) : null, memo, tag: TRIP_TAG, author_label: currentAuthor(), sido: null, sigungu: null };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '새 여행을 만들지 못했어요');
      const newId = (r.memory && r.memory.id) || null;
      if (!newId) throw new Error('새 여행을 만들지 못했어요');
      const newSubs = [];
      if (d.copySubs) {
        for (const s of src.subs) {
          const sd0 = TRIP_YMD_RE.test(String(s.date || '')) ? s.date : src.start;
          newSubs.push({ date: addDaysDs(sd0, offset), time: s.time || '', title: s.title || '세부 기록', place: s.place || '', memo: s.memo || '', lat: s.lat, lng: s.lng, kind: s.kind || '', order: s.order });
        }
      }
      if (d.includePlaces) {
        for (const pl of src.places) {
          const pp = placeParse(pl);
          const co = placeRecordCoords(pl);
          const pd0 = memoryDate(pl);
          let pd = TRIP_YMD_RE.test(pd0) ? pd0 : src.start;
          if (pd < src.start) pd = src.start; else if (pd > src.end) pd = src.end;
          const kd = pp.cat === '맛집' ? 'meal' : pp.cat === '카페' ? 'cafe' : pp.cat === '술집' ? 'bar' : 'sight';
          newSubs.push({ date: addDaysDs(pd, offset), time: '', title: String(pl.title || '맛집').slice(0, 80), place: String(pl.title || '맛집').slice(0, 80), memo: placeMemoText(pl, pp).slice(0, 200), lat: co ? co.lat : null, lng: co ? co.lng : null, kind: kd, order: null });
        }
      }
      let saved = 0;
      for (const ns of newSubs) {
        d.progress = `코스 ${saved + 1}/${newSubs.length} 저장 중…`; renderModalKeepScroll();
        const env = subMemoEncode({ parentId: newId, time: ns.time, place: ns.place, memo: ns.memo, lat: ns.lat, lng: ns.lng, kind: ns.kind, order: ns.order });
        if (env.length > 5000) continue;
        const sr = await saveDateMemory({ title: String(ns.title || '세부 기록').slice(0, 80), start_date: ns.date, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: currentAuthor(), memo: env });
        if (!sr || !sr.ok) throw new Error('복제한 코스를 저장하지 못했어요');
        saved++;
      }
      d.busy = false; tripDupBusy = false;
      S.dupDraft = null;
      await loadData();
      S.memView = 'trip'; S.tripSub = 'trip';
      S.modal = { type: 'trip-view', id: newId };
      histLastKey = ''; pushHist('modal:trip-view');
      const y = window.scrollY; render(); window.scrollTo(0, y);
      toast(`새 여행으로 복제했어요${saved ? ` · 코스 ${saved}개` : ''}`);
    } catch (e) {
      if (e instanceof AuthError) { tripDupBusy = false; authLost(); return; }
      d.busy = false; d.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.dupDraft === d) renderModal();
      toast(e && e.message ? e.message : '복제하지 못했어요', true);
    } finally { tripDupBusy = false; }
  }

  /* ═══════════════ 🌤️ v50 — 여행 날짜별 무료 날씨 미리보기 (Open-Meteo Forecast · 키 없음 · 1시간 캐시 · 실패 시 조용히 숨김) ═══════════════ */
  const WX_CACHE_PREFIX = 'ledger.date_wx.v1.';
  const WX_TTL_MS = 3600 * 1000;
  const WX_FORECAST_DAYS = 16; // Open-Meteo 예보 범위(오늘부터 16일)
  const WX_ICON = [[0, '☀️'], [1, '🌤️'], [2, '⛅'], [3, '☁️'], [45, '🌫️'], [48, '🌫️'], [51, '🌦️'], [53, '🌦️'], [55, '🌦️'], [56, '🌧️'], [57, '🌧️'], [61, '🌧️'], [63, '🌧️'], [65, '🌧️'], [66, '🌧️'], [67, '🌧️'], [71, '❄️'], [73, '❄️'], [75, '❄️'], [77, '❄️'], [80, '🌦️'], [81, '🌦️'], [82, '🌦️'], [85, '🌨️'], [86, '🌨️'], [95, '⛈️'], [96, '⛈️'], [99, '⛈️']];
  function weatherIcon(code) {
    const c = Number(code);
    if (!isFinite(c)) return '⛅';
    let best = '⛅', bd = Infinity;
    for (const pair of WX_ICON) { const dd = Math.abs(pair[0] - c); if (dd < bd) { bd = dd; best = pair[1]; } }
    return best;
  }
  let weatherSeq = 0;
  const weatherMemCache = {};
  let weatherInflight = {};
  function weatherCacheKey(lat, lng, start, end) { return `${WX_CACHE_PREFIX}${Number(lat).toFixed(2)}_${Number(lng).toFixed(2)}_${start}_${end}`; }
  function weatherReadCache(key) {
    try {
      const o = JSON.parse(localStorage.getItem(key) || 'null');
      if (o && o.ts && Array.isArray(o.list) && (Date.now() - o.ts) < WX_TTL_MS) return o.list;
    } catch (e) { }
    const m = weatherMemCache[key];
    if (m && (Date.now() - m.ts) < WX_TTL_MS) return m.list;
    return null;
  }
  function weatherWriteCache(key, list) {
    weatherMemCache[key] = { ts: Date.now(), list };
    try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), list })); } catch (e) { }
  }
  function weatherForecastRange(start, end) {
    const today = todayKST();
    const last = addDaysDs(today, WX_FORECAST_DAYS - 1);
    const out = [];
    const n = Math.min(60, Math.max(1, diffDaysDs(end, start) + 1));
    for (let i = 0; i < n; i++) { const ds = addDaysDs(start, i); if (ds >= today && ds <= last) out.push(ds); }
    return { days: out, truncated: out.length < n };
  }
  function travelCoordsFor(kind, id, t, mem) {
    const pts = [];
    for (const x of subsFor(id)) { if (isCandSub(x.s)) continue; const c = subCoords(x.s, x.m); if (c) pts.push(c); }
    let places = [];
    if (kind === 'trip') {
      if (t) places = tripLinkedItems(t, id).filter(it => it.kind === 'place').map(it => (S.data.places || []).find(p => p.id === it.id)).filter(Boolean);
    } else if (mem) {
      const start = TRIP_YMD_RE.test(String(mem.start_date || '')) ? mem.start_date : '';
      const end0 = TRIP_YMD_RE.test(String(mem.end_date || '')) ? mem.end_date : start;
      const end = (start && end0 >= start) ? end0 : start;
      if (start) places = (S.data.places || []).filter(pl => { const ds = memoryDate(pl); return TRIP_YMD_RE.test(ds) && ds >= start && ds <= end; });
    }
    for (const pl of places) { const c = placeRecordCoords(pl); if (c) pts.push(c); }
    if (!pts.length) return null;
    const lat = pts.reduce((s, c) => s + c.lat, 0) / pts.length;
    const lng = pts.reduce((s, c) => s + c.lng, 0) / pts.length;
    if (!isFinite(lat) || !isFinite(lng)) return null;
    return { lat, lng };
  }
  function weatherContext() {
    if (!S.modal) return null;
    if (S.modal.type === 'trip-view') {
      const m = (S.data.trips || []).find(x => x.id === S.modal.id); if (!m) return null;
      const t = tripParse(m);
      if (!TRIP_YMD_RE.test(t.start)) return null;
      const start = t.start, end = (TRIP_YMD_RE.test(t.end) && t.end >= start) ? t.end : start;
      return { kind: 'trip', id: m.id, elId: 'trip-weather', start, end, coords: travelCoordsFor('trip', m.id, t, null), query: [t.region, m.title].filter(Boolean).join(' ') };
    }
    if (S.modal.type === 'mem-view') {
      const m = (S.data.memories || []).find(x => x.id === S.modal.id); if (!m) return null;
      if (!memDupEligible(m)) return null;
      const start = TRIP_YMD_RE.test(String(m.start_date || '')) ? m.start_date : '';
      if (!start) return null;
      const end0 = TRIP_YMD_RE.test(String(m.end_date || '')) ? m.end_date : start;
      const end = end0 >= start ? end0 : start;
      return { kind: 'mem', id: m.id, elId: 'mem-weather', start, end, coords: travelCoordsFor('mem', m.id, null, m), query: [m.sido, m.sigungu, m.location, m.title].filter(Boolean).join(' ') };
    }
    return null;
  }
  function kakaoFirstCoords(query) {
    return new Promise(resolve => {
      const q = String(query || '').trim();
      if (!q) return resolve(null);
      const search = () => {
        try {
          const svc = window.kakao && window.kakao.maps && window.kakao.maps.services;
          if (!svc || !svc.Places) return resolve(null);
          const ps = new svc.Places();
          let done = false;
          const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 4000);
          ps.keywordSearch(q, (data, status) => {
            if (done) return; done = true; clearTimeout(timer);
            const it = (status === svc.Status.OK && Array.isArray(data)) ? data[0] : null;
            const lat = it ? Number(it.y) : NaN, lng = it ? Number(it.x) : NaN;
            resolve(isFinite(lat) && isFinite(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null);
          });
        } catch (e) { resolve(null); }
      };
      if (window.kakao && window.kakao.maps && window.kakao.maps.services) return search();
      if (typeof loadKakaoMaps === 'function') Promise.resolve(loadKakaoMaps()).then(ok => { if (ok) search(); else resolve(null); }).catch(() => resolve(null));
      else resolve(null);
    });
  }
  async function fetchWeatherRows(coords, days) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(Number(coords.lat).toFixed(4))}&longitude=${encodeURIComponent(Number(coords.lng).toFixed(4))}&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FSeoul&start_date=${days[0]}&end_date=${days[days.length - 1]}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('wx_' + res.status);
    const j = await res.json();
    const dly = j && j.daily;
    if (!dly || !Array.isArray(dly.time)) throw new Error('wx_bad');
    const rows = [];
    for (let i = 0; i < dly.time.length; i++) {
      const ds = String(dly.time[i]);
      if (days.indexOf(ds) < 0) continue;
      const code = Number((dly.weathercode || [])[i]);
      const tmax = Number((dly.temperature_2m_max || [])[i]), tmin = Number((dly.temperature_2m_min || [])[i]);
      const pop = Number((dly.precipitation_probability_max || [])[i]);
      rows.push({ ds, code: isFinite(code) ? code : 3, tmax: isFinite(tmax) ? tmax : null, tmin: isFinite(tmin) ? tmin : null, pop: isFinite(pop) ? pop : null });
    }
    if (!rows.length) throw new Error('wx_none');
    return rows;
  }
  function weatherChipsHTML(rows, truncated) {
    const chips = rows.map((r, i) => {
      const md = `${Number(r.ds.slice(5, 7))}/${Number(r.ds.slice(8, 10))}`;
      const tp = (r.tmin != null && r.tmax != null) ? `${Math.round(r.tmin)}°/${Math.round(r.tmax)}°` : '';
      const rain = r.pop != null ? `· 비 ${Math.round(r.pop)}%` : '';
      return `<span class="d-wx-chip" id="wx-chip-${i}" data-date="${esc(r.ds)}"><b class="d-wx-date">${esc(md)}</b><span class="d-wx-ico" aria-hidden="true">${weatherIcon(r.code)}</span><span class="d-wx-temp">${esc(tp)}</span>${rain ? `<span class="d-wx-rain">${esc(rain)}</span>` : ''}</span>`;
    }).join('');
    return `<div class="d-weather-inner"><span class="d-weather-title" id="wx-title">🌤️ 날짜별 날씨</span><span class="d-weather-chips" id="wx-chips" aria-label="여행 날짜별 날씨 예보">${chips}</span><span class="d-weather-src" id="wx-src">Open-Meteo 예상 예보</span>${truncated ? `<span class="d-weather-note" id="wx-range-note">예보는 16일 이내 날짜만 표시돼요</span>` : ''}</div>`;
  }
  /* v69 — 🌧️ DAY 헤더 한 줄 날씨 칩 (⛅ 9°) — 같은 Open-Meteo 예보 rows 재사용 · 범위 밖/실패면 조용히 미표시 */
  let lastTripWx = null; // { id, rows }
  function tripDayWxRow(id, ds) {
    if (!lastTripWx || lastTripWx.id !== id) return null;
    return (lastTripWx.rows || []).find(r => r.ds === ds) || null;
  }
  function tripDayWxChipHTML(pid, ds) {
    const r = tripDayWxRow(pid, ds);
    if (!r) return `<span class="d-sub-daywx" data-wx-date="${esc(ds)}" id="sub-daywx-${esc(ds)}" hidden></span>`;
    return `<span class="d-sub-daywx" data-wx-date="${esc(ds)}" id="sub-daywx-${esc(ds)}" title="${esc(subDayLabel(subParentStart(pid) || '', ds))} 예보">${weatherIcon(r.code)} ${Math.round(r.tmax)}°</span>`;
  }
  function applyTripDayWxChips() {
    if (!lastTripWx) return;
    document.querySelectorAll('#trip-view-modal [data-wx-date]').forEach(el => {
      const ds = el.getAttribute('data-wx-date') || '';
      const r = (lastTripWx.rows || []).find(x => x.ds === ds);
      if (r) { el.hidden = false; el.innerHTML = `${weatherIcon(r.code)} ${Math.round(r.tmax)}°`; }
      else { el.hidden = true; el.innerHTML = ''; }
    });
  }
  function weatherHide(elId, seq) {
    if (seq !== weatherSeq) return;
    const el = document.getElementById(elId);
    if (!el) return;
    el.hidden = true;
    el.innerHTML = '';
    el.dataset.wxState = 'hidden';
  }
  async function ensureWeather() {
    const seq = ++weatherSeq;
    let ctx = null;
    try { ctx = weatherContext(); } catch (e) { return; }
    if (!ctx) return;
    const host = document.getElementById(ctx.elId);
    if (!host) return;
    const range = weatherForecastRange(ctx.start, ctx.end);
    const clearDayWx = () => { if (ctx.kind === 'trip') { lastTripWx = { id: ctx.id, rows: [] }; applyTripDayWxChips(); } };
    if (!range.days.length) {
      host.hidden = false;
      host.innerHTML = `<div class="d-weather-inner"><span class="d-weather-note" id="${ctx.elId}-note">🌤️ 예보는 16일 이내 날짜만 표시돼요</span></div>`;
      host.dataset.wxState = 'out-of-range';
      clearDayWx();
      return;
    }
    const days = range.days;
    const applyRows = (rows) => {
      if (seq !== weatherSeq) return;
      if (ctx.kind === 'trip') { lastTripWx = { id: ctx.id, rows }; applyTripDayWxChips(); }
      const el = document.getElementById(ctx.elId); if (!el) return;
      el.hidden = false;
      el.innerHTML = weatherChipsHTML(rows, range.truncated);
      el.dataset.wxState = 'ready';
    };
    try {
      let coords = ctx.coords;
      if (!coords) {
        // ② 장소명 카카오 검색 1건 좌표 → 실패 시 조용히 숨김
        const kc = await kakaoFirstCoords(ctx.query);
        if (seq !== weatherSeq) return;
        if (!kc) { weatherHide(ctx.elId, seq); clearDayWx(); return; }
        coords = kc;
      }
      const ck = weatherCacheKey(coords.lat, coords.lng, days[0], days[days.length - 1]);
      const cached = weatherReadCache(ck);
      if (cached) { applyRows(cached); return; }
      if (weatherInflight[ck]) {
        const rows = await weatherInflight[ck];
        if (rows) applyRows(rows); else weatherHide(ctx.elId, seq);
        return;
      }
      host.dataset.wxState = 'loading';
      const p = fetchWeatherRows(coords, days);
      weatherInflight[ck] = p;
      try {
        const rows = await p;
        weatherWriteCache(ck, rows);
        if (seq === weatherSeq) applyRows(rows);
      } finally {
        if (weatherInflight[ck] === p) delete weatherInflight[ck];
      }
    } catch (e) {
      // 실패·오프라인 시 조용히 숨김(오류 알림 없음)
      weatherHide(ctx.elId, seq);
      clearDayWx();
    }
  }
  function itemTripMeta(m) {
    if (isPlace(m)) { const p = placeParse(m); return { tripId: p.tripId || '', tripEx: p.tripEx || [] }; }
    const p = memMemoParts(m && m.memo);
    return { tripId: p.tripId, tripEx: p.tripEx };
  }
  function itemTripDateSpan(m) { // 레코드가 걸치는 날짜 범위(맛집은 하루)
    const rs = TRIP_YMD_RE.test(String((m && m.start_date) || '')) ? m.start_date : (m && m.created_at ? dateKey(m.created_at) : '');
    if (isPlace(m)) return { s: rs, e: rs };
    const re0 = TRIP_YMD_RE.test(String((m && m.end_date) || '')) ? m.end_date : rs;
    return { s: rs, e: (rs && re0 && re0 >= rs) ? re0 : rs };
  }
  function tripLinkState(m, tripId, t) {
    const meta = itemTripMeta(m);
    if (meta.tripId) return meta.tripId === tripId ? 'explicit' : 'none';
    if ((meta.tripEx || []).includes(tripId)) return 'excluded';
    const ts = t && t.start ? String(t.start) : '';
    if (!TRIP_YMD_RE.test(ts)) return 'none';
    const te = (t.end && TRIP_YMD_RE.test(String(t.end)) && t.end >= ts) ? t.end : ts;
    const sp = itemTripDateSpan(m);
    if (!sp.s) return 'none';
    return (sp.s <= te && sp.e >= ts) ? 'auto' : 'none';
  }
  /* 카드·상세에 붙일 '연결된 여행 1곳' — 명시 연결 우선, 없으면 날짜 자동 연결(출발일 늦은 것 우선) */
  function tripLinkedTrip(m) {
    const trips = S.data.trips || [];
    const meta = itemTripMeta(m);
    if (meta.tripId) {
      const tm = trips.find(x => x.id === meta.tripId);
      if (tm) return { trip: tm, state: 'explicit' };
      // v58 — 아직 일정표형(__trip__)으로 바뀌지 않은 일반 여행 기록에 명시 연결된 경우(전환 전 데이터 호환)
      const mm = (S.data.memories || []).find(x => x.id === meta.tripId && isTravelMemory(x));
      return mm ? { trip: mm, state: 'explicit' } : null;
    }
    const hits = [];
    for (const tm of trips) {
      const t = tripParse(tm);
      if (tripLinkState(m, tm.id, t) === 'auto') hits.push({ trip: tm, t });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => String(b.t.start).localeCompare(String(a.t.start)));
    return { trip: hits[0].trip, state: 'auto' };
  }
  function tripBadgeHTML(m, idPrefix) {
    const hit = tripLinkedTrip(m);
    if (!hit) return '';
    const title = hit.trip.title || '여행';
    return `<button type="button" class="chip trip-link-chip" data-act="trip-open-from-item" data-id="${esc(hit.trip.id)}" id="${esc(idPrefix || 'trip-link-badge')}-${esc(hit.trip.id)}" title="${hit.state === 'auto' ? '날짜로 자동 연결된 여행 · 눌러서 보기' : '연결된 여행 · 눌러서 보기'}" aria-label="연결된 여행 ${esc(title)} 보기">🧳 ${esc(title)}</button>`;
  }
  /* v57 — 여행 기록 자체(isTravelMemory: 여행 태그 · 여러 날 · 제목에 ‘여행’)에 붙는 🧳 여행 배지.
     v46 여행 연결 배지(tripBadgeHTML)는 ‘진짜 일반 기록이 다른 여행에 연결된 경우’에만 쓰고,
     여행 기록 자체에는 이 배지를 제목 왼쪽(상세)·칩 줄(타임라인 카드)에 보여 준다. */
  function travelSelfBadgeHTML(m, id) {
    if (!isTravelMemory(m)) return '';
    return `<span class="chip trip-self-chip"${id ? ` id="${esc(id)}"` : ''} aria-label="여행 기록">🧳 여행</span>`;
  }
  function memTagBadgeAllowed(m) {
    return !!m && !!m.tag && !(isTravelMemory(m) && /여행/.test(String(m.tag)));
  }
  /* v58 — 여행이거나 일반 여행 기록(isTravelMemory)인 레코드 한 곳에서 찾기 */
  function tripLikeById(id) {
    if (!id) return null;
    const tr = (S.data.trips || []).find(x => x.id === id);
    if (tr) return { m: tr, mem: false };
    const mm = (S.data.memories || []).find(x => x.id === id && isTravelMemory(x));
    if (mm) return { m: mm, mem: true };
    return null;
  }
  function tripOptionsHTML(selectedId, excludeId) {
    // v58 — 「여행 연결」 드롭다운에도 __trip__ + 일반 여행 기록(isTravelMemory)을 함께(v55 여행 탭과 같은 순서) · 일반 기록은 저장 시 일정표형 여행으로 전환
    const list = tripPickTrips().filter(x => !excludeId || x.m.id !== excludeId);
    return `<option value=""${!selectedId ? ' selected' : ''}>연결 안 함</option>` + list.map(x => {
      const rng = x.t.start ? (x.t.end && x.t.end !== x.t.start ? `${x.t.start} ~ ${x.t.end}` : x.t.start) : '';
      return `<option value="${esc(x.m.id)}"${selectedId === x.m.id ? ' selected' : ''}>🧳 ${esc(x.m.title || '여행')}${x.mem ? ' · 📝 기록' : ''}${rng ? ` (${esc(rng)})` : ''}</option>`;
    }).join('');
  }
  function tripLinkHintHTML(tripId, startDs, endDs, tripEx) {
    if (tripId) {
      const hit = tripLikeById(tripId);
      if (!hit) return '선택한 여행을 찾을 수 없어요.';
      return hit.mem
        ? `‘${hit.m.title || '여행'}’ 기록에 연결해요. 저장하면 일정표형 여행으로 함께 전환돼요.`
        : `‘${hit.m.title || '여행'}’에 연결돼 있어요. 날짜와 상관없이 이 여행에 포함돼요.`;
    }
    const rs = TRIP_YMD_RE.test(String(startDs || '')) ? String(startDs) : '';
    if (!rs) return '날짜를 정하면 기간이 겹치는 여행에 자동으로 연결돼요.';
    const re0 = TRIP_YMD_RE.test(String(endDs || '')) ? String(endDs) : rs;
    const re = re0 >= rs ? re0 : rs;
    const hits = tripEntries().filter(x => {
      const ts = x.t.start; if (!TRIP_YMD_RE.test(ts)) return false;
      const te = (x.t.end && x.t.end >= ts) ? x.t.end : ts;
      if (!(rs <= te && re >= ts)) return false;
      return !(tripEx || []).includes(x.m.id);
    });
    return hits.length ? `날짜로 자동 연결돼요: ${hits.map(h => '🧳 ' + (h.m.title || '여행')).join(', ')}` : '선택한 여행이 없으면 타임라인에만 보여요.';
  }
  /* 여행 상세 '바로 추가' 프리필 날짜 — 오늘이 여행 기간 안이면 오늘, 아니면 출발일 */
  function tripDefaultDate(t) {
    const today = todayKST();
    const s = (t && t.start) || '';
    if (!TRIP_YMD_RE.test(s)) return today;
    const e = (t.end && t.end >= s) ? t.end : s;
    return (today >= s && today <= e) ? today : s;
  }
  /* ═══════════════ 🧩 v47 — 여행·기록 세부 기록(__sub__) 헬퍼 (DB 스키마 무변경)
     · memo 컬럼에 JSON 봉투 {"_sub":1,"parentId":"…","time":"14:30","place":"…","memo":"…"} 를 저장하고,
       date 컬럼(start_date)은 그 세부 기록의 실제 날짜(YYYY-MM-DD)를 쓴다.
     · 부모는 일반 기록(예: ‘강화도 크리스마스 여행’ · 여행 태그 기록) 또는 여행 탭의 __trip__ 레코드 id.
     · 사진은 일반 기록과 같은 ledger_date_photo_add/delete 파이프라인을 재사용한다. */
  function subMemoEncode(o) {
    const obj = { _sub: 1, parentId: String((o && o.parentId) || ''), time: String((o && o.time) || '').trim(), place: String((o && o.place) || '').trim(), memo: String((o && o.memo) || '').trim() };
    // v48 — 선택 키(있을 때만): 코스·사진 묶음 세부 기록의 좌표(lat·lng)·종류(kind). 기존 봉투와 100% 호환
    const lat = Number(o && o.lat), lng = Number(o && o.lng);
    if (o && o.lat != null && o.lng != null && isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) {
      obj.lat = Math.round(lat * 1e6) / 1e6; obj.lng = Math.round(lng * 1e6) / 1e6;
    }
    if (o && o.kind) obj.kind = String(o.kind).slice(0, 20);
    // v49 — 선택 키(있을 때만): 같은 날짜 안 수동 순서(order) — ↑↓ 버튼으로 바꾸면 저장
    const od = Number(o && o.order);
    if (o && o.order != null && o.order !== '' && isFinite(od)) obj.order = Math.round(od * 1000) / 1000;
    // v63 — 선택 키(있을 때만): 체류 시간(분 · 시간 배지 빠른 변경에서 고른 30/60/90/120 … · 없으면 종류별 기본값)
    const sm = Number(o && o.stayMin);
    if (o && o.stayMin != null && o.stayMin !== '' && isFinite(sm) && sm >= 0 && sm <= 1440) obj.stayMin = Math.round(sm);
    // v51 — 선택 키(있을 때만): 가볼 후보(bucket) · 다녀옴 완료 체크(done·doneAt) · 숙소·예약(kind='stay' 의 stayType·checkIn·checkOut·bookingNo·url)
    if (o && o.bucket === 'candidate') obj.bucket = 'candidate';
    if (o && o.done) { obj.done = true; if (o.doneAt) obj.doneAt = String(o.doneAt).slice(0, 40); }
    if (o && o.kind === 'stay') {
      if (o.stayType && STAY_TYPES.some(t => t.v === o.stayType)) obj.stayType = o.stayType;
      if (o.checkIn) obj.checkIn = String(o.checkIn).slice(0, 24);
      if (o.checkOut) obj.checkOut = String(o.checkOut).slice(0, 24);
      if (o.bookingNo) obj.bookingNo = String(o.bookingNo).slice(0, 60);
      if (o.url) obj.url = String(o.url).slice(0, 400);
    }
    // v69 — 선택 키(있을 때만): 금액(원 · 여행 경비 합계용)
    { const amt = parseWon(o && o.amount); if (amt > 0) obj.amount = amt; }
    // v52 — 선택 키(있을 때만): 카카오·현재 위치·EXIF 로 고른 장소의 주소(addr)와 2026 행정구역(sido·sigungu)
    if (o && o.addr) obj.addr = String(o.addr).slice(0, 150);
    if (o && o.sido && SIDO_SET.has(o.sido)) { obj.sido = o.sido; if (o.sigungu) obj.sigungu = String(o.sigungu).slice(0, 40); }
    // v72 — 선택 키(있을 때만): 여행 사진을 세부 일정에 참조 연결한 photo id 목록(중복 업로드 없이 공유)
    if (o && Array.isArray(o.photoIds)) { const ids = o.photoIds.filter(x => typeof x === 'string' && x).slice(0, 60); if (ids.length) obj.photo_ids = ids; }
    return JSON.stringify(obj);
  }
  function subParse(m) {
    const rs = TRIP_YMD_RE.test(String((m && m.start_date) || '')) ? String(m.start_date) : (m && m.created_at ? dateKey(m.created_at) : '');
    const out = {
      id: (m && m.id) || '', parentId: '', time: '', place: '', memo: '', lat: null, lng: null, kind: '', order: null, stayMin: null,
      amount: null, // v69 — 금액(원 · 옵셔널)
      bucket: '', done: false, doneAt: '', stayType: '', checkIn: '', checkOut: '', bookingNo: '', url: '',
      addr: '', sido: '', sigungu: '', // v52 — 장소 선택 주소 · 2026 행정구역(옵셔널 키)
      photo_ids: [], // v72 — 참조 연결된 여행 사진 id (옵셔널 키)
      title: String((m && m.title) || ''), date: rs, author: String((m && m.author_label) || '').trim(),
      photos: (m && m.photos) || [], created_at: String((m && m.created_at) || ''), updated_at: String((m && m.updated_at) || ''),
    };
    const t = String((m && m.memo) || '').trim();
    if (t.indexOf('{"_sub":1') === 0 || t.indexOf('{"_sub": 1') === 0) {
      try {
        const o = JSON.parse(t);
        if (o && o._sub === 1) {
          out.parentId = String(o.parentId || '');
          out.time = String(o.time || '');
          out.place = String(o.place || '');
          out.memo = String(o.memo || '');
          const la = Number(o.lat), ln = Number(o.lng);
          if (o.lat != null && o.lng != null && isFinite(la) && isFinite(ln) && Math.abs(la) <= 90 && Math.abs(ln) <= 180 && !(la === 0 && ln === 0)) { out.lat = la; out.lng = ln; }
          out.kind = String(o.kind || '');
          const od = Number(o.order);
          if (o.order != null && o.order !== '' && isFinite(od)) out.order = od;
          // v63 — 옵셔널 키: 체류 시간(분)
          const sm = Number(o.stayMin);
          if (o.stayMin != null && o.stayMin !== '' && isFinite(sm) && sm >= 0 && sm <= 1440) out.stayMin = Math.round(sm);
          // v51 — 옵셔널 키: 가볼 후보 · 완료 체크 · 숙소·예약
          if (o.bucket === 'candidate') out.bucket = 'candidate';
          if (o.done === true) { out.done = true; out.doneAt = String(o.doneAt || ''); }
          if (out.kind === 'stay') {
            out.stayType = String(o.stayType || 'stay');
            out.checkIn = String(o.checkIn || '');
            out.checkOut = String(o.checkOut || '');
            out.bookingNo = String(o.bookingNo || '');
            out.url = String(o.url || '');
          }
          // v69 — 옵셔널 키: 금액(원)
          { const am = Number(o.amount); if (o.amount != null && o.amount !== '' && isFinite(am) && am > 0) out.amount = Math.min(999999999, Math.round(am)); }
          // v52 — 옵셔널 키: 장소 주소 · 2026 행정구역
          out.addr = String(o.addr || '');
          out.sido = (o.sido && SIDO_SET.has(o.sido)) ? o.sido : '';
          out.sigungu = (out.sido && o.sigungu) ? String(o.sigungu) : '';
          // v72 — 옵셔널 키: 여행 사진 참조 연결(photo_ids)
          out.photo_ids = Array.isArray(o.photo_ids) ? o.photo_ids.filter(x => typeof x === 'string' && x).slice(0, 60) : [];
        }
      } catch (e) { }
    }
    if (!out.parentId) out.parentId = String((m && m.location) || ''); // 예전/평문 호환
    return out;
  }
  /* ═══════════════ 📷 v72 — 사진 참조 연결 헬퍼 (DB 스키마·RPC 무변경 · 봉투 옵셔널 키 photo_ids / photo_links) ═══════════════
     · 세부 일정(__sub__): 봉투 photo_ids — 여행 사진을 다시 업로드하지 않고 참조만 걸어 둔다(원본 삭제 안전).
     · 연결 맛집·기록: 여행(__trip__) 봉투 photo_links[recordId] — 같은 방식의 참조 목록.
     · 화면 표시는 소유 사진(m.photos) + 참조 사진을 중복 없이 합쳐 보여 준다. */
  function subPhotosOf(m, s) {
    const out = []; const seen = new Set();
    for (const ph of ((m && m.photos) || [])) { if (ph && ph.id && !seen.has(ph.id)) { seen.add(ph.id); out.push({ id: ph.id, own: true }); } }
    for (const id of ((s && s.photo_ids) || [])) { if (id && !seen.has(id)) { seen.add(id); out.push({ id, own: false, ref: true }); } }
    return out;
  }
  function linkedPhotoIdsFor(recordId) {
    if (!recordId) return [];
    const out = [];
    for (const tr of (S.data.trips || [])) {
      const pl = tripParse(tr).photoLinks || {};
      for (const id of (pl[recordId] || [])) if (!out.includes(id)) out.push(id);
    }
    return out;
  }
  function recordPhotoList(m) {
    const out = []; const seen = new Set();
    for (const ph of ((m && m.photos) || [])) { if (ph && ph.id && !seen.has(ph.id)) { seen.add(ph.id); out.push({ id: ph.id, own: true }); } }
    for (const id of linkedPhotoIdsFor(m && m.id)) { if (id && !seen.has(id)) { seen.add(id); out.push({ id, own: false, ref: true }); } }
    return out;
  }
  function tripGalleryOf(m, t) {
    const tt = t || tripParse(m);
    const out = []; const seen = new Set();
    const push = (id, src, label) => { if (!id || seen.has(id)) return; seen.add(id); out.push({ id, src, label: label || '' }); };
    const dayLbl = ds => {
      const s0 = tt.start || '';
      if (TRIP_YMD_RE.test(String(ds || '')) && TRIP_YMD_RE.test(s0)) return subDayLabel(s0, ds);
      return '';
    };
    const own = (m && m.photos) || [];
    const coverId = tripCoverPhotoId(m, tt);
    own.map((ph, idx) => ({ ph, idx })).sort((a, b) => (a.ph.id === coverId ? -1 : 0) - (b.ph.id === coverId ? -1 : 0) || a.idx - b.idx)
      .forEach(({ ph }) => push(ph.id, 'trip', ''));
    for (const x of subsFor(m.id)) {
      const lbl = [dayLbl(x.s.date), x.s.title || (isStaySub(x.s) ? '숙소' : '일정')].filter(Boolean).join(' · ');
      for (const ph of subPhotosOf(x.m, x.s)) push(ph.id, 'sub', lbl);
    }
    for (const it of tripLinkedItems(tt, m.id)) {
      const rec = it.kind === 'place' ? (S.data.places || []).find(x => x.id === it.id) : (S.data.memories || []).find(x => x.id === it.id);
      if (!rec) continue;
      const lbl = [dayLbl(it.date), it.title].filter(Boolean).join(' · ');
      for (const ph of (rec.photos || [])) push(ph.id, 'link', lbl);
    }
    for (const rid of Object.keys(tt.photoLinks || {})) {
      const rec = (S.data.memories || []).find(x => x.id === rid) || (S.data.places || []).find(x => x.id === rid);
      const nm = rec ? (rec.title || '기록') : '';
      for (const pid of (tt.photoLinks[rid] || [])) push(pid, 'link', nm ? ('연결 · ' + nm) : '연결');
    }
    return out;
  }
  /* v72 — 라이트박스·스와이프·저장 버튼이 함께 보는 '지금 모달의 사진 목록' */
  function modalPhotoList() {
    if (!S.modal) return [];
    const m = modalPhotoRecord();
    if (!m) return [];
    if (S.modal.type === 'trip-view') return tripGalleryOf(m, tripParse(m));
    if (S.modal.type === 'place-view' || S.modal.type === 'mem-view') return recordPhotoList(m);
    return (m.photos || []).map(ph => ({ id: ph.id, own: true }));
  }
  /* v72 — 💾 개별 사진 저장: 원본(1200px JPEG/PNG)을 기기에 바로 내려받는다 */
  async function downloadPhotoById(photoId, fileBase) {
    if (!photoId) return false;
    try {
      const url = await photoUrl(photoId, false);
      const blob = await (await fetch(url)).blob();
      const ext = /png/i.test(blob.type || '') ? 'png' : 'jpg';
      const safeBase = String(fileBase || '우리-기록-사진').replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 80) || '우리-기록-사진';
      const a = document.createElement('a');
      const objUrl = URL.createObjectURL(blob);
      a.href = objUrl; a.download = `${safeBase}.${ext}`; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(objUrl); } catch (e) { } }, 1500);
      return true;
    } catch (e) { return false; }
  }
  function photoSaveName(m, idx) {
    const ds = (m && (TRIP_YMD_RE.test(String(m.start_date || '')) ? m.start_date : '')) || todayKST();
    return `우리-기록-${ds}-${(idx || 0) + 1}`;
  }

  /* v48 — 세부 기록 좌표(봉투 우선 · 예전__place__처럼 lat/lng 컬럼이 있으면 함께) */
  function subCoords(s, m) {
    if (s && s.lat != null && s.lng != null) return { lat: s.lat, lng: s.lng };
    return placeRecordCoords(m);
  }
  /* v49 — 공용 정렬: 날짜 → order(있을 때 · 명시 순서가 먼저) → 시간(없으면 00:00) → 등록순 → id */
  function spotOrderVal(x) { const v = x && x.order; return (v != null && v !== '' && isFinite(Number(v))) ? Number(v) : null; }
  function tripSpotCmp(a, b) {
    const da = String((a && a.date) || ''), db = String((b && b.date) || '');
    if (da !== db) return da.localeCompare(db);
    const oa = spotOrderVal(a), ob = spotOrderVal(b);
    if (oa != null || ob != null) { if (oa == null) return 1; if (ob == null) return -1; if (oa !== ob) return oa - ob; }
    const ta = String((a && a.time) || '00:00'), tb = String((b && b.time) || '00:00');
    if (ta !== tb) return ta.localeCompare(tb);
    const ca = String((a && (a.created_at || a.created)) || ''), cb = String((b && (b.created_at || b.created)) || '');
    if (ca !== cb) return ca.localeCompare(cb);
    return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
  }
  /* 부모 id 의 세부 기록 — 날짜 → order(있을 때) → 시간(없으면 00:00 취급) → 등록순 */
  function subsFor(parentId) {
    return (S.data.subs || []).map(m => ({ m, s: subParse(m) }))
      .filter(x => x.s.parentId === parentId)
      .sort((a, b) => tripSpotCmp(a.s, b.s));
  }
  /* ═══════════════ 🧭 v49 — 트리플 스타일: 구간 거리·이동시간 · 카카오 길찾기 · ↑↓ 순서 · DAY 필터 ═══════════════ */
  const TRIP_ROAD_FACTOR = 1.3;   // 직선거리 → 도로 거리 보정 배수
  const TRIP_WALK_KMH = 4.5;      // 도보 추정 속도
  const TRIP_CAR_KMH = 30;        // 차량 추정 속도
  const TRIP_WALK_LIMIT_KM = 1.5; // 보정 거리 1.5km 미만은 도보
  function geoKm(a, b) {
    if (!a || !b || a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null;
    const la = Number(a.lat), lo = Number(a.lng), lb = Number(b.lat), mo = Number(b.lng);
    if (![la, lo, lb, mo].every(isFinite)) return null;
    const R = 6371.0088, rad = d => d * Math.PI / 180;
    const dLat = rad(lb - la), dLng = rad(mo - lo);
    const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(rad(la)) * Math.cos(rad(lb)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  /* 두 좌표 사이 예상 이동: 직선거리 × 1.3(도로 보정) · 1.5km 미만 도보(4.5km/h) / 이상 차량(30km/h) — 오프라인 즉시 계산 */
  function tripSegInfo(a, b) {
    const straight = geoKm(a, b);
    if (straight == null || !isFinite(straight)) return null;
    const km = straight * TRIP_ROAD_FACTOR;
    const walk = km < TRIP_WALK_LIMIT_KM;
    const mins = Math.max(1, Math.round(km / (walk ? TRIP_WALK_KMH : TRIP_CAR_KMH) * 60));
    const kmTxt = (km < 100 ? km.toFixed(1) : String(Math.round(km))) + 'km';
    return { straight, km, mins, walk, kmTxt, text: `${walk ? '🚶 도보 약' : '🚗 약'} ${mins}분 · ${kmTxt}` };
  }
  const TRIP_SEG_TITLE = '직선거리 기반 예상치 (도로 1.3배 보정 · 도보 4.5km/h · 차량 30km/h) · 누르면 카카오맵에서 보기';
  const TRIP_SEG_NOTE = '구간 거리·이동시간은 직선거리 기반 예상치예요 (도로 1.3배 보정 · 도보 4.5km/h · 차량 30km/h)';
  /* v69 — 금액(원) 파싱·표시 · 카카오맵 '장소' 링크(길찾기 to/ 대신 · 저장된 place.map.kakao.com URL 우선) */
  function parseWon(v) { const d = String(v == null ? '' : v).replace(/[^0-9]/g, ''); if (!d) return 0; const n = Number(d); return isFinite(n) && n > 0 ? Math.min(n, 999999999) : 0; }
  function fmtWon(n) { const v = Math.max(0, Math.round(Number(n) || 0)); return v.toLocaleString('ko-KR') + '원'; }
  function kakaoPlaceLinkUrl(name, c, savedUrl) {
    const su = placeSafeUrl(savedUrl);
    let host = ''; try { host = su ? new URL(su).hostname.toLowerCase() : ''; } catch (e) { host = ''; }
    if (su && /(^|\.)(place\.)?map\.kakao\.com$/.test(host)) return su;
    const nm = String(name || '').replace(/[,\r\n]+/g, ' ').trim() || '장소';
    if (c && isFinite(Number(c.lat)) && isFinite(Number(c.lng))) return `https://map.kakao.com/link/map/${encodeURIComponent(nm)},${Number(c.lat).toFixed(6)},${Number(c.lng).toFixed(6)}`;
    return `https://map.kakao.com/link/search/${encodeURIComponent(nm)}`;
  }
  /* 카카오맵 길찾기 링크 — 이름,위도,경도 (이름 안의 쉼표는 공백으로) */
  function kakaoPlacePart(name, c) {
    const nm = String(name || '').replace(/[,\r\n]+/g, ' ').trim() || '장소';
    return `${encodeURIComponent(nm)},${Number(c.lat).toFixed(6)},${Number(c.lng).toFixed(6)}`;
  }
  function segBadgeHTML(id, fromName, fromC, toName, toC) {
    const seg = tripSegInfo(fromC, toC); if (!seg) return '';
    /* v69 — 길찾기(from/to) 대신 도착지 장소의 카카오맵 장소 링크로 연다 */
    const href = kakaoPlaceLinkUrl(toName, toC);
    return `<a class="d-seg-badge${seg.walk ? ' walk' : ' car'}" id="${esc(id)}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(TRIP_SEG_TITLE)}"><span class="d-seg-txt">${esc(seg.text)}</span><span class="d-seg-go" aria-hidden="true">↗</span></a>`;
  }
  function subParentStart(parentId) {
    const tr = (S.data.trips || []).find(x => x.id === parentId);
    if (tr) { const t = tripParse(tr); if (TRIP_YMD_RE.test(String(t.start || ''))) return t.start; return TRIP_YMD_RE.test(String(tr.start_date || '')) ? tr.start_date : ''; }
    const m = (S.data.memories || []).find(x => x.id === parentId);
    if (m && TRIP_YMD_RE.test(String(m.start_date || ''))) return m.start_date;
    return '';
  }
  /* v57 — 세부 기록 부모(여행 __trip__ · 여행 기록)의 날짜 범위와 일차 목록.
     여러 날 여행이면 일정이 아직 없는 날도 날짜별 헤더 + ＋ 추가로 바로 넣을 수 있게 한다. */
  function subParentDays(parentId) {
    const tr = (S.data.trips || []).find(x => x.id === parentId);
    if (tr) {
      const t = tripParse(tr);
      let s = TRIP_YMD_RE.test(String(t.start || '')) ? t.start : (TRIP_YMD_RE.test(String(tr.start_date || '')) ? tr.start_date : '');
      if (!s) return { start: '', end: '', dates: [] };
      let e = TRIP_YMD_RE.test(String(t.end || '')) ? t.end : s;
      if (e < s) e = s;
      return { start: s, end: e, dates: buildDates(s, e).map(x => x.date) };
    }
    const m = (S.data.memories || []).find(x => x.id === parentId);
    if (m) {
      let s = TRIP_YMD_RE.test(String(m.start_date || '')) ? m.start_date : '';
      if (!s) return { start: '', end: '', dates: [] };
      let e = TRIP_YMD_RE.test(String(m.end_date || '')) ? m.end_date : s;
      if (e < s) e = s;
      return { start: s, end: e, dates: buildDates(s, e).map(x => x.date) };
    }
    return { start: '', end: '', dates: [] };
  }
  function subParentDateList(parentId) {
    const r = subParentDays(parentId);
    const subs = planSubsFor(parentId).map(x => x.s.date).filter(d => TRIP_YMD_RE.test(String(d || '')));
    // v59 — 숙소의 체크인·체크아웃 날짜도 일차 목록에 포함
    const stayDates = [];
    staySubsFor(parentId).forEach(x => {
      const d1 = stayRowDate(x.s); if (TRIP_YMD_RE.test(d1)) stayDates.push(d1);
      const d2 = stayDateOf(x.s.checkOut); if (TRIP_YMD_RE.test(d2) && d2 !== d1) stayDates.push(d2);
    });
    // v60 — 예전 일정표형 여행의 일자별 텍스트 계획(t.plan) 날짜도 일차 목록에 포함
    const legacyDates = (S.data.trips || []).some(x => x.id === parentId) ? tripLegacyPlanLines(parentId).map(x => x.ds) : [];
    return [...new Set([...(r.dates || []), ...subs, ...stayDates, ...legacyDates])].sort();
  }
  function subDayLabel(parentStart, ds) {
    if (TRIP_YMD_RE.test(String(parentStart || '')) && TRIP_YMD_RE.test(String(ds || ''))) {
      const n = diffDaysDs(ds, parentStart) + 1;
      if (n >= 1 && n <= 60) return `DAY ${n}`;
    }
    return shortDate(ds);
  }
  function subDayValue(parentId) {
    const v = (S.subDay && S.subDay[parentId]) || 'all';
    return v;
  }
  /* v59 — 타임라인 왼쪽 레일에는 짧은 날짜(M/D)만 (DAY 헤더·카드 폭과 겹치지 않게) */
  function railDateText(ds) {
    if (!TRIP_YMD_RE.test(String(ds || ''))) return '';
    return `${Number(String(ds).slice(5, 7))}/${Number(String(ds).slice(8, 10))}`;
  }
  /* 일반 기록 상세(mem-view) — ‘여행 기록’이거나 이미 세부 기록이 있으면 「세부 기록 (N)」 섹션을 상시 노출.
     여행 태그 · 여러 날(end_date > start_date) · 제목에 ‘여행’ 이 있는 기록을 여행 기록으로 본다(예: ‘강화도 크리스마스 여행’). */
  function isTravelMemory(m) {
    if (!m) return false;
    const tag = String(m.tag || '');
    if (tag.includes('여행')) return true;
    if (m.start_date && m.end_date && String(m.end_date) > String(m.start_date)) return true;
    if (/여행/.test(String(m.title || ''))) return true;
    return false;
  }
  function memSubEnabled(m) { return isTravelMemory(m) || subsFor(m.id).length > 0; }
  /* ═══════════════ 🏨 v51 — 여행 일정 풀세팅 5대 기능 (DB 스키마 무변경 · __sub__ 봉투 옵셔널 키만)
     · 기존 __sub__ 레코드에 옵셔널 키를 더한다: bucket:'candidate'(가볼 후보) · done/doneAt(다녀옴 체크) · kind:'stay'(숙소·예약: stayType·checkIn·checkOut·bookingNo·url)
     · ①숙소·예약 고정 카드 ②가볼 후보 보관함 ③완료 체크·진행률·다음 일정 ④시간 겹침·빠듯한 이동 경고 ⑤계획↔실제 3모드 비교 */
  const STAY_TYPES = [
    { v: 'stay', label: '숙소', icon: '🏨' },
    { v: 'transit', label: '교통', icon: '🚆' },
    { v: 'dining', label: '식당예약', icon: '🍽️' },
    { v: 'ticket', label: '티켓·기타', icon: '🎟️' },
  ];
  const CAND_KINDS = [
    { v: 'sight', label: '관광', icon: '📍' },
    { v: 'meal', label: '식사', icon: '🍽️' },
    { v: 'cafe', label: '카페', icon: '☕' },
  ];
  function stayTypeInfo(v) { return STAY_TYPES.find(t => t.v === v) || STAY_TYPES[0]; }
  function candKindInfo(v) { return CAND_KINDS.find(t => t.v === v) || CAND_KINDS[0]; }
  function isStaySub(s) { return !!(s && s.kind === 'stay'); }
  function isCandSub(s) { return !!(s && s.bucket === 'candidate'); }
  function subKindIcon2(s) { return isStaySub(s) ? stayTypeInfo(s.stayType).icon : subKindIcon(s && s.kind); }
  /* 본 일정만(후보 보관함·숙소·예약 제외) — 진행률·겹침 경고·비교·동선 지도·복제가 보는 목록 */
  function planSubsFor(parentId) { return subsFor(parentId).filter(x => !isCandSub(x.s) && !isStaySub(x.s)); }
  function staySubsFor(parentId) { return subsFor(parentId).filter(x => isStaySub(x.s)); }
  function candSubsFor(parentId) { return subsFor(parentId).filter(x => isCandSub(x.s)); }
  /* 파싱된 세부 기록 → 저장용 봉투(옵셔널 키 그대로 보존 + extra 덮어쓰기) */
  function subEnvOf(s, extra) {
    const o = Object.assign({}, s, extra || {});
    return subMemoEncode({ parentId: o.parentId, time: o.time, place: o.place, memo: o.memo, lat: o.lat, lng: o.lng, kind: o.kind, order: o.order, stayMin: o.stayMin, bucket: o.bucket, done: o.done, doneAt: o.doneAt, stayType: o.stayType, checkIn: o.checkIn, checkOut: o.checkOut, bookingNo: o.bookingNo, url: o.url, addr: o.addr, sido: o.sido, sigungu: o.sigungu, amount: o.amount });
  }
  function stayWhenText(v) {
    const t = String(v || '').trim(); if (!t) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(t);
    if (!m) return t;
    const md = `${Number(m[2])}/${Number(m[3])}`;
    return m[4] ? `${md} ${m[4]}` : md;
  }
  function copyPlainText(text) {
    const fallback = () => {
      try {
        const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px';
        document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); document.body.removeChild(ta); return !!ok;
      } catch (e) { return false; }
    };
    return new Promise(resolve => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(() => resolve(true), () => resolve(fallback())); return; }
      } catch (e) { }
      resolve(fallback());
    });
  }

  /* ── ① v59 — 🏨 숙소·예약을 세부 기록 타임라인 안으로 통합 (예전 상단 고정 섹션 제거 · 같은 __sub__ kind:'stay' 데이터 재사용) ── */
  function stayDateOf(v) { const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v || '').trim()); return m ? m[1] : ''; }
  function stayTimeOf(v) { const m = /[T ](\d{2}:\d{2})/.exec(String(v || '').trim()); return m ? m[1] : ''; }
  function stayRowDate(s) { const d = stayDateOf(s && s.checkIn); return d || (TRIP_YMD_RE.test(String((s && s.date) || '')) ? String(s.date) : ''); }
  /* 숙소 카드 — 컴팩트 1~2줄 (숙소 배지 · 이름 · 체크인/아웃 · 예약번호+복사 · 지도/예약 링크). 탭하면 sub-edit 숙소 모드 */
  /* v67 — 트리플 스타일 번호 마커 (① ② ③ … · 20 초과는 숫자) */
  function circNum(n) {
    const k = Math.round(Number(n) || 0);
    if (k >= 1 && k <= 20) return String.fromCharCode(0x2460 + k - 1);
    return String(k > 0 ? k : '');
  }
  function stayRowHTML(x, num) {
    const s = x.s, m = x.m, id = m.id;
    const ti = stayTypeInfo(s.stayType);
    const co = subCoords(s, m);
    const url = placeSafeUrl(s.url);
    const isStay = (s.stayType || 'stay') === 'stay';
    const inTxt = s.checkIn ? stayWhenText(s.checkIn) : '';
    const outTxt = s.checkOut ? stayWhenText(s.checkOut) : '';
    const when = isStay
      ? [inTxt ? `체크인 ${inTxt}` : '', outTxt ? `체크아웃 ${outTxt}` : ''].filter(Boolean).join(' → ')
      : [inTxt ? stayWhenText(s.checkIn) : '', outTxt ? `~ ${stayWhenText(s.checkOut)}` : ''].filter(Boolean).join(' ');
    const time = stayTimeOf(s.checkIn) || s.time || '';
    const rowDate = stayRowDate(s) || s.date || '';
    const mapHref = (co || s.place || s.title) ? kakaoPlaceLinkUrl(s.title || '숙소', co) : '';
    const amt = (s.amount != null && Number(s.amount) > 0) ? `<span class="d-tl-amt" id="sub-amt-${esc(id)}">💸 ${esc(fmtWon(s.amount))}</span>` : '';
    /* v69 — 맛집 기준 슬림 카드 레이아웃 통일: ⠿ · 번호 원 · 시간/날짜 1열 · 가운데 「🏨 숙소 · 이름」+한 줄 부제 · 오른쪽 금액/지도/›
       · 예약번호 복사·예약 링크는 수정 모달(sub-edit ops)에 유지 (카드에는 한 줄 부제만) */
    const subLine = when ? `<span class="d-tl-subtxt" id="stay-when-${esc(id)}" title="${esc(when)}">${esc(when)}</span>` : (s.memo ? `<span class="d-tl-subtxt d-tl-memo" title="${esc(s.memo)}">${esc(s.memo)}</span>` : '');
    return `<div class="d-sub-card d-dnd-card d-tl-card d-tl-card-stay" id="sub-card-${esc(id)}" data-id="${esc(id)}" data-stay="1" data-dnd-card="1" data-dnd-kind="stay" data-dnd-id="${esc(id)}" data-dnd-date="${esc(rowDate)}">
        ${dndHandleHTML(s.title || '숙소')}
        ${num ? `<span class="d-tl-num" aria-hidden="true">${esc(circNum(num))}</span>` : ''}
        <span class="d-tl-rail" aria-hidden="true">${time ? `<b class="d-sub-tl-time">${esc(time)}</b>` : ''}<small class="d-sub-tl-date">${esc(railDateText(rowDate))}</small></span>
        <button type="button" class="d-tl-main" data-act="sub-edit" data-id="${esc(id)}" id="sub-edit-${esc(id)}" aria-label="${esc(s.title || '숙소')} 수정" title="${esc(s.place || '')}">
          <span class="d-tl-titlerow"><b class="d-tl-title" id="stay-type-${esc(id)}">${ti.icon} ${esc(ti.label)} · ${esc(s.title || '숙소·예약')}</b>${amt}</span>
          ${subLine ? `<span class="d-tl-sub">${subLine}</span>` : ''}
        </button>
        <span class="d-tl-side">
          ${mapHref ? `<a class="d-tl-mapicon d-stay-mini" id="stay-map-${esc(id)}" href="${esc(mapHref)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(s.title || '숙소')} 카카오맵에서 열기" title="카카오맵에서 보기">📍</a>` : ''}
          <span class="d-sub-editarr" aria-hidden="true">›</span>
        </span>
      </div>`;
  }
  /* 체크아웃 날(체크인 날과 다른 날)에 작은 1줄 「체크아웃」 표기 — 탭하면 같은 숙소 수정 모달 */
  function stayCheckoutRowHTML(x) {
    const s = x.s, id = x.m.id, ti = stayTypeInfo(s.stayType);
    return `<button type="button" class="d-sub-checkout" data-act="sub-edit" data-id="${esc(id)}" id="sub-checkout-${esc(id)}" aria-label="${esc(s.title || '숙소')} 체크아웃 정보 열기">
        <span class="d-sub-checkout-ico" aria-hidden="true">${ti.icon}</span><span class="d-sub-checkout-txt"><b>${esc(s.title || '숙소')}</b> 체크아웃</span><span class="d-sub-checkout-time">${esc(stayTimeOf(s.checkOut) || '')}</span>
      </button>`;
  }
  /* ═══════════════ 📅 v60 — 여행 상세(trip-view) 단일 타임라인 (연결 맛집·기록 + 기간 외 연결 + 예전 텍스트 계획)
     · v46 「이 여행의 기록·맛집」 섹션과 v35 「일정 계획」 섹션을 없애고 세부 기록 타임라인 한 곳으로 합친다.
     · DB 스키마·RPC 무변경: 기존 tripLinkedItems(tripId) · t.plan 배열을 읽기만 한다. */
  function tripRecOfId(pid) { return (S.data.trips || []).find(x => x.id === pid) || null; }
  function tripLinkedRecord(it) {
    if (!it) return null;
    if (it.kind === 'place') return (S.data.places || []).find(p => p.id === it.id) || null;
    return (S.data.memories || []).find(x => x.id === it.id) || null;
  }
  function tripLinkedCoords(it) { const rec = tripLinkedRecord(it); return rec ? placeRecordCoords(rec) : null; }
  /* v69 — 💸 여행 경비 합계: 일정·숙소(__sub__ amount) + 연결 맛집·기록 봉투에 amount 가 있으면 함께 합산 */
  function linkedAmountOf(it) {
    const rec = tripLinkedRecord(it); if (!rec) return 0;
    try { const o = JSON.parse(String(rec.memo || '{}')); const a = Number(o && o.amount); return isFinite(a) && a > 0 ? Math.min(999999999, Math.round(a)) : 0; } catch (e) { return 0; }
  }
  function tripCostTotal(pid) {
    let total = 0, count = 0;
    for (const x of planSubsFor(pid)) { const a = Number(x.s.amount); if (a > 0) { total += a; count++; } }
    for (const x of staySubsFor(pid)) { const a = Number(x.s.amount); if (a > 0) { total += a; count++; } }
    const tr = tripRecOfId(pid);
    if (tr) {
      for (const it of tripLinkedSplit(tr).items) { const a = linkedAmountOf(it); if (a > 0) { total += a; count++; } }
    }
    return { total, count };
  }
  /* v69 — ⭐ 대표 사진(cover_id) — 저장 사진 중 실제로 있는 것만 인정, 없으면 첫 번째 사진 */
  function tripCoverPhotoId(m, t) {
    const photos = (m && m.photos) || [];
    const cid = String((t && t.coverId) || '');
    if (cid && photos.some(p => p.id === cid)) return cid;
    return photos.length ? photos[0].id : '';
  }
  /* 연결 항목을 여행 기간 안(날짜 매칭 → DAY)과 밖(기간 외 연결)으로 나눈다 */
  function tripLinkedSplit(tripRec) {
    const t = tripParse(tripRec);
    const s = String(t.start || ''), e0 = String(t.end || '');
    const end = (TRIP_YMD_RE.test(s) && TRIP_YMD_RE.test(e0) && e0 >= s) ? e0 : s;
    const items = tripLinkedItems(t, tripRec.id);
    const inMap = new Map(); const out = []; let inCount = 0;
    for (const it of items) {
      const ds = String(it.date || '');
      let day = '';
      if (TRIP_YMD_RE.test(s) && TRIP_YMD_RE.test(ds)) {
        if (ds >= s && ds <= end) day = ds;
        else if (it.rangeEnd && it.rangeEnd >= s && ds <= end) day = s; // 기간 전에 시작해 여행과 겹치는 여러 날 기록 → 첫날
      }
      if (day) { if (!inMap.has(day)) inMap.set(day, []); inMap.get(day).push(it); inCount++; }
      else out.push(it);
    }
    return { t, items, inMap, inCount, out };
  }
  /* 예전 여행 수정 폼(trip-edit)의 일자별 텍스트 계획(t.plan) — 사라지지 않게 DAY 타임라인에 슬림 줄로 보여 준다 */
  function tripLegacyPlanLines(pid) {
    const tr = tripRecOfId(pid); if (!tr) return [];
    const t = tripParse(tr); const pdays = subParentDays(pid);
    if (!pdays.start) return [];
    const out = [];
    (t.plan || []).forEach((p, i) => {
      const text = String((p && p.text) || '').trim(); if (!text) return;
      const day = Math.max(1, Number(p && p.day) || 1);
      const ds = addDaysDs(pdays.start, day - 1);
      const tm = /^(\d{1,2}):(\d{2})/.exec(text);
      out.push({ text, day, ds, time: tm ? (tm[1].length < 2 ? '0' + tm[1] : tm[1]) + ':' + tm[2] : '', id: 'legacy-' + day + '-' + i });
    });
    return out;
  }
  /* 📅 일정 N — DAY 타임라인에 실제로 보이는 항목 수 (일정 __sub__ + 숙소 + 날짜 매칭 연결 맛집·기록 + 예전 텍스트 계획) */
  function tripScheduleCount(pid) {
    const tr = tripRecOfId(pid);
    if (!tr) return subEntryCount(pid);
    const lk = tripLinkedSplit(tr);
    return subEntryCount(pid) + lk.inCount + tripLegacyPlanLines(pid).length;
  }
  /* v63 — ⠿ 드래그 핸들 (카드 왼쪽 가장자리 · touch-action:none 은 CSS) */
  function dndHandleHTML(label) {
    return `<button type="button" class="d-dnd-handle" data-dnd-handle="1" aria-label="${esc(label || '일정')} 드래그해서 순서·날짜 옮기기" title="⠿ 잡고 끌어서 순서·날짜 옮기기"><span aria-hidden="true">⠿</span></button>`;
  }
  /* 연결 맛집·기록 카드 — DAY 타임라인 안 (탭 → place-view / mem-view · v63 ⠿ 드래그 앤 드롭 · v67 번호 마커 num) */
  function tripLinkCardHTML(it, tripId, prefix, num) {
    const isPlace = it.kind === 'place';
    const rec = tripLinkedRecord(it);
    let mapHref = '';
    try {
      if (isPlace && rec) { const pl = placeParse(rec); mapHref = kakaoPlaceLinkUrl(it.title || '맛집', placeRecordCoords(rec), pl && pl.url); }
      else if (rec) mapHref = kakaoPlaceLinkUrl(it.title || '기록', placeRecordCoords(rec));
    } catch (e) { mapHref = ''; }
    const amtN = linkedAmountOf(it);
    const attrs = isPlace
      ? `data-act="place-view" data-id="${esc(it.id)}" data-from="trip-view" data-trip-id="${esc(tripId)}"`
      : `data-act="mem-open" data-id="${esc(it.id)}" data-from="trip-view" data-trip-id="${esc(tripId)}"`;
    return `<div class="d-sub-card d-sub-card-link${isPlace ? ' is-place' : ' is-mem'} d-dnd-card d-tl-card d-tl-card-link" id="dnd-link-${it.kind}-${esc(it.id)}" data-dnd-card="1" data-dnd-kind="link" data-dnd-id="${esc(it.id)}" data-dnd-linkkind="${esc(it.kind)}" data-dnd-date="${esc(it.date || '')}">
        ${dndHandleHTML(it.title || '연결 항목')}
        ${num ? `<span class="d-tl-num" aria-hidden="true">${esc(circNum(num))}</span>` : ''}
        <span class="d-tl-rail" aria-hidden="true"><small class="d-sub-tl-date">${esc(railDateText(it.date))}</small></span>
        <button type="button" class="d-tl-main d-link-main" ${attrs} id="${esc(prefix || 'sub-link-card')}-${it.kind}-${esc(it.id)}" aria-label="${esc(it.title)} ${isPlace ? '맛집' : '기록'} 상세 보기 · 이 여행에 연결됨">
          <span class="d-tl-titlerow"><b class="d-tl-title">${it.icon} ${esc(it.title)}</b><span class="d-sub-linktag">${isPlace ? '🍽️' : '📸'} ${isPlace ? '맛집' : '기록'}</span></span>
          ${(it.sub || amtN) ? `<span class="d-tl-sub">${it.sub ? `<span class="d-tl-subtxt" title="${esc(it.sub)}">${esc(it.sub)}</span>` : ''}${amtN ? `<span class="d-tl-amt">💸 ${esc(fmtWon(amtN))}</span>` : ''}</span>` : ''}
        </button>
        <span class="d-tl-side">
          ${mapHref ? `<a class="d-tl-mapicon" id="${esc(prefix || 'sub-link-card')}-map-${it.kind}-${esc(it.id)}" href="${esc(mapHref)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(it.title)} 카카오맵에서 열기" title="카카오맵에서 보기">📍</a>` : ''}
          <span class="d-sub-editarr" aria-hidden="true">›</span>
        </span>
      </div>`;
  }
  /* 📌 기간 외 연결 — DAY 리스트 바로 아래 슬림 박스 (0개면 숨김 · 탭 → place-view / mem-view) */
  function tripOutLinksHTML(pid) {
    const tr = tripRecOfId(pid); if (!tr) return '';
    const out = tripLinkedSplit(tr).out;
    if (!out.length) return '';
    const thisYear = todayKST().slice(0, 4);
    const start = subParentStart(pid) || '';
    const days = (subParentDays(pid).dates || []);
    const rows = out.map(it => {
      const isPlace = it.kind === 'place';
      const attrs = isPlace
        ? `data-act="place-view" data-id="${esc(it.id)}" data-from="trip-view" data-trip-id="${esc(pid)}"`
        : `data-act="mem-open" data-id="${esc(it.id)}" data-from="trip-view" data-trip-id="${esc(pid)}"`;
      const ds = String(it.date || '');
      const dateTxt = ds ? (ds.slice(0, 4) === thisYear ? shortDate(ds) : fullDateLabel(ds)) : '';
      /* v63 — 기간 외 연결 → 원탭 DAY 배치 칩 (여행 기간의 날짜들) */
      const dayBtns = days.length
        ? `<div class="d-sub-outdays" id="outlink-days-${it.kind}-${esc(it.id)}" role="group" aria-label="${esc(it.title)} DAY 날짜로 옮기기">${days.slice(0, 14).map((d, i) => { const lbl = subDayLabel(start, d); return `<button type="button" class="d-sub-outday" data-act="outlink-day-set" data-trip-id="${esc(pid)}" data-kind="${it.kind}" data-id="${esc(it.id)}" data-date="${esc(d)}" id="outlink-day-${it.kind}-${esc(it.id)}-${i}" aria-label="${esc(it.title)} ${esc(lbl)}로 옮기기" title="${esc(fullDateLabel(d))} · ${esc(lbl)}로 옮기기">${esc(lbl)}</button>`; }).join('')}</div>`
        : '';
      return `<div class="d-sub-outrow" id="outrow-${it.kind}-${esc(it.id)}">
          <button type="button" class="d-sub-outlink${isPlace ? ' is-place' : ' is-mem'}" ${attrs} id="outlink-card-${it.kind}-${esc(it.id)}" aria-label="${esc(it.title)} ${isPlace ? '맛집' : '기록'} 상세 보기 · 기간 외 연결">
            <span class="d-sub-outlink-ico" aria-hidden="true">${it.icon}</span>
            <span class="d-sub-outlink-body"><b class="d-sub-outlink-title">${esc(it.title)}</b>${it.sub ? `<small class="d-sub-outlink-sub">${esc(it.sub)}</small>` : ''}</span>
            ${dateTxt ? `<span class="d-sub-outlink-date">${esc(dateTxt)}</span>` : ''}
            <span class="d-sub-editarr" aria-hidden="true">›</span>
          </button>
          ${dayBtns}
        </div>`;
    }).join('');
    return `<div class="d-sub-outlinks" id="trip-outlinks-${esc(pid)}" aria-label="기간 외 연결">
        <div class="d-sub-outhead"><span class="d-sub-outhead-txt">📌 기간 외 연결 <span class="cnt" id="trip-outlink-count">${out.length}개</span></span></div>
        <div class="d-sub-outlist">${rows}</div>
      </div>`;
  }
  /* v60 — 타임라인 통합 목록: 본 일정(plan) + 숙소(kind:stay · 체크인 날) + 체크아웃 표기 + 연결 맛집·기록(날짜 매칭) + 예전 텍스트 계획 */
  function timelineEntriesForDate(parentId, ds) {
    const out = [];
    const tr = tripRecOfId(parentId);
    const ordMap = tr ? (tripParse(tr).ord || {}) : {};
    for (const x of planSubsFor(parentId)) {
      if (String(x.s.date || '') !== ds) continue;
      out.push({ type: 'plan', x, date: ds, time: String(x.s.time || '00:00'), order: spotOrderVal(x.s), created: String(x.m.created_at || ''), id: x.m.id });
    }
    for (const x of staySubsFor(parentId)) {
      const d1 = stayRowDate(x.s);
      if (d1 === ds) out.push({ type: 'stay', x, date: ds, time: stayTimeOf(x.s.checkIn) || String(x.s.time || '00:00'), order: spotOrderVal(x.s), created: String(x.m.created_at || ''), id: x.m.id + ':s' });
      const d2 = stayDateOf(x.s.checkOut);
      if (d2 && d2 !== d1 && d2 === ds) out.push({ type: 'checkout', x, date: ds, time: stayTimeOf(x.s.checkOut) || '00:00', order: null, created: String(x.m.created_at || '') + '~checkout', id: x.m.id + ':c' });
    }
    if (tr) {
      const lk = tripLinkedSplit(tr);
      for (const it of (lk.inMap.get(ds) || [])) {
        /* v63 — 연결 맛집·기록의 수동 순서는 여행 봉투(tripParse.ord)의 'place:<id>' / 'mem:<id>' */
        const ov = ordMap[it.kind + ':' + it.id];
        const on = (ov != null && ov !== '' && isFinite(Number(ov))) ? Number(ov) : null;
        out.push({ type: 'link', it, date: ds, time: '', order: null, ord: on, created: '', id: 'link-' + it.kind + '-' + it.id });
      }
      for (const ln of tripLegacyPlanLines(parentId)) {
        if (ln.ds !== ds) continue;
        out.push({ type: 'planText', ln, date: ds, time: ln.time || '', order: null, created: '', id: ln.id });
      }
    }
    out.sort((a, b) => {
      /* v63 — 일정(plan)과 연결 항목(link), v69 숙소(stay)는 한 줄기 순서(ord)로: 드래그로 매긴 order 가 명시 순서처럼 먼저 적용된다 */
      const dra = (a.type === 'plan' || a.type === 'link' || a.type === 'stay');
      const drb = (b.type === 'plan' || b.type === 'link' || b.type === 'stay');
      const oa = (a.type === 'plan' || a.type === 'stay') ? spotOrderVal(a.x.s) : (a.type === 'link' ? a.ord : null);
      const ob = (b.type === 'plan' || b.type === 'stay') ? spotOrderVal(b.x.s) : (b.type === 'link' ? b.ord : null);
      if (dra && drb && (oa != null || ob != null)) { if (oa == null) return 1; if (ob == null) return -1; if (oa !== ob) return oa - ob; }
      const ta = a.time || '00:00', tb = b.time || '00:00';
      if (ta !== tb) return ta.localeCompare(tb);
      if ((oa != null) !== (ob != null)) return oa != null ? -1 : 1;
      return String(a.created || '').localeCompare(String(b.created || '')) || String(a.id).localeCompare(String(b.id));
    });
    return out;
  }
  /* v63 — 타임라인 항목 좌표 (일정·숙소 __sub__ / 연결 맛집·기록) */
  function timelineEntryCoords(e) {
    if (e.type === 'plan' || e.type === 'stay') return subCoords(e.x.s, e.x.m);
    if (e.type === 'link') return tripLinkedCoords(e.it);
    return null;
  }
  /* v63 — DAY 헤더 요약: 일정·숙소·연결 항목 수 → 좌표 2곳 이상이면 구간 거리·이동시간 합계 (예: 3곳 · 14.2km · 약 25분) */
  function timelineDaySummary(pid, ds) {
    const entries = timelineEntriesForDate(pid, ds);
    const stops = entries.filter(e => e.type === 'plan' || e.type === 'link' || e.type === 'stay');
    if (!stops.length) return { count: 0, text: '' };
    const coords = [];
    stops.forEach(e => { const c = timelineEntryCoords(e); if (c) coords.push(c); });
    if (coords.length < 2) return { count: stops.length, text: `${stops.length}곳` };
    let km = 0, mins = 0;
    for (let i = 0; i < coords.length - 1; i++) { const seg = tripSegInfo(coords[i], coords[i + 1]); if (seg) { km += seg.km; mins += seg.mins; } }
    return { count: stops.length, km, mins, text: `${stops.length}곳 · ${km.toFixed(1)}km · 약 ${mins}분` };
  }
  function timelineEntriesAll(parentId) {
    const tr = tripRecOfId(parentId);
    const linkDates = tr ? [...tripLinkedSplit(tr).inMap.keys()] : [];
    const legacyDates = tr ? tripLegacyPlanLines(parentId).map(x => x.ds) : [];
    const dates = [...new Set([
      ...planSubsFor(parentId).map(x => String(x.s.date || '')),
      ...staySubsFor(parentId).map(x => stayRowDate(x.s)),
      ...linkDates, ...legacyDates,
    ].filter(d => TRIP_YMD_RE.test(d)))].sort();
    let out = [];
    for (const ds of dates) out = out.concat(timelineEntriesForDate(parentId, ds).filter(e => e.type !== 'checkout'));
    return out;
  }
  function subEntryCount(pid) { return planSubsFor(pid).length + staySubsFor(pid).length; }
  function subHeadProgressHTML(pid) {
    const list = planSubsFor(pid);
    const total = list.length; if (!total) return '';
    const done = list.filter(x => x.s.done).length;
    const pct = Math.round(done / total * 100);
    return `<span class="d-sub-prog${done === total ? ' all' : ''}" id="plan-progress-${esc(pid)}" title="다녀옴 ${done}/${total}"><span class="d-sub-prog-bar" aria-hidden="true"><i style="width:${pct}%"></i></span><b id="plan-prog-text-${esc(pid)}">${done}/${total}</b></span>`;
  }
  function subHeadWarnHTML(pid) {
    const gaps = planGapsFor(planSubsFor(pid));
    if (!gaps.count) return '';
    return `<button type="button" class="d-plan-warn-sum d-sub-warn-sum" data-act="plan-warn-jump" data-parent-id="${esc(pid)}" id="plan-warn-sum-${esc(pid)}" aria-label="일정 점검 위치로 이동">⚠️ ${gaps.count}</button>`;
  }

  /* ── ② 📍 가볼 후보 보관함 ── */
  function candDayButtons(kind, pid, cid) {
    const parent = travelParent(kind, pid); if (!parent) return '';
    const dates = (parent.dates || []).slice(0, 14);
    return dates.map((dd, i) => { const lbl = subDayLabel(parent.start, dd.date); return `<button type="button" class="d-cand-daybtn" data-act="cand-place" data-id="${esc(cid)}" data-date="${esc(dd.date)}" id="cand-place-${esc(cid)}-${i}" aria-label="${esc(lbl)}에 배치" title="${esc(lbl)} · ${esc(fullDateLabel(dd.date))}에 배치">${esc(lbl)}</button>`; }).join('');
  }
  /* v59 — 후보 보관함: 후보가 1개 이상일 때만 1줄 접이식(기본 접힘) · 0개면 자리를 차지하지 않게 숨김(⋯ 메뉴에서 「가볼 후보 추가」) */
  function candSectionHTML(kind, pid) {
    const parent = travelParent(kind, pid); if (!parent) return '';
    const list = candSubsFor(pid);
    if (!list.length) return '';
    const open = !!(S.candOpen && S.candOpen[pid]);
    const rows = list.map(x => {
      const s = x.s, id = x.m.id, k = candKindInfo(s.kind);
      return `<div class="d-cand-card" id="cand-card-${esc(id)}" data-id="${esc(id)}">
          <div class="d-cand-main">
            <span class="d-cand-ico" aria-hidden="true">${k.icon}</span>
            <div class="d-cand-body">
              <b class="d-cand-title" id="cand-title-${esc(id)}">${esc(s.title || '후보')}</b>
              ${s.place ? `<small class="d-cand-addr">📍 ${esc(s.place)}</small>` : ''}
              ${s.memo ? `<span class="d-cand-memo">${esc(s.memo)}</span>` : ''}
            </div>
            <button type="button" class="d-cand-editbtn" data-act="cand-edit" data-id="${esc(id)}" id="cand-edit-${esc(id)}" aria-label="${esc(s.title || '후보')} 수정" title="수정">✏️</button>
          </div>
          <div class="d-cand-days" id="cand-days-${esc(id)}" role="group" aria-label="${esc(s.title || '후보')} 일정에 배치">${candDayButtons(kind, pid, id)}</div>
        </div>`;
    }).join('');
    return `<section class="d-cand-sec${open ? ' open' : ''}" id="cand-sec-${esc(pid)}" aria-label="가볼 후보 보관함">
        <button type="button" class="d-cand-toggle" data-act="cand-toggle" data-parent-id="${esc(pid)}" id="cand-toggle-${esc(pid)}" aria-expanded="${open}" aria-controls="cand-body-${esc(pid)}">
          <span class="d-cand-toggle-ico" aria-hidden="true">📍</span><span class="d-cand-toggletxt">후보 <span class="cnt" id="cand-count-${esc(pid)}">${list.length}</span>개</span><span class="d-cand-arr" aria-hidden="true">${open ? '▴' : '▾'}</span>
        </button>
        <div class="d-cand-body" id="cand-body-${esc(pid)}"${open ? '' : ' hidden'}>
          <div class="d-cand-list" id="cand-list-${esc(pid)}">${rows}</div>
          <div class="d-cand-foot">
            <span class="d-cand-hint" id="cand-hint-${esc(pid)}">DAY 버튼을 누르면 그날 일정으로 바로 들어가요</span>
            <button type="button" class="d-tripv-addbtn d-cand-addbtn" data-act="cand-add" data-parent-kind="${esc(kind)}" data-parent-id="${esc(pid)}" id="cand-add-btn-${esc(pid)}">＋ 후보 추가</button>
          </div>
        </div>
      </section>`;
  }

  /* ── ③ ✅ 완료 체크·진행률 · ④ ⏰ 시간 겹침 경고 ── */
  function parseHm(t) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim()); if (!m) return null; const h = Number(m[1]), mi = Number(m[2]); if (h > 23 || mi > 59) return null; return h * 60 + mi; }
  /* v63 — 체류 시간: 빠른 변경에서 고른 stayMin(분)이 있으면 그 값, 없으면 종류별 기본값 */
  function subDwellMins(s) {
    if (s && s.stayMin != null && s.stayMin !== '' && isFinite(Number(s.stayMin))) return Math.max(0, Math.round(Number(s.stayMin)));
    const k = s && s.kind; if (k === 'cafe') return 45; if (k === 'bar') return 90; if (k === 'photo') return 20; return 60;
  }
  /* 인접한 두 본 일정: 앞 시작 + 체류 예상 + 두 스팟 간 이동(v49 Haversine×1.3) > 뒤 시작이면 경고 */
  function planGapInfo(a, b) {
    const ta = parseHm(a && a.s && a.s.time), tb = parseHm(b && b.s && b.s.time);
    if (ta == null || tb == null) return null;
    const dwell = subDwellMins(a.s);
    const seg = (a.c && b.c) ? tripSegInfo(a.c, b.c) : null;
    if (!seg) return (tb <= ta) ? { level: 'overlap', text: '⚠️ 시간 겹침 (시작 시각이 같거나 빨라요)', mins: 0 } : null;
    const arrive = ta + dwell + seg.mins;
    const deficit = arrive - tb;
    if (deficit > 0) return { level: 'overlap', text: `⚠️ 시간 겹침 (예상 ${Math.round(deficit)}분 부족)`, mins: Math.round(deficit) };
    const slack = tb - arrive;
    if (seg.mins >= 15 && slack <= 10) return { level: 'tight', text: `⏰ 빠듯한 이동 (여유 ${Math.round(slack)}분)`, mins: Math.round(slack) };
    return null;
  }
  function planGapsFor(list) {
    const byId = new Map(); let count = 0;
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1];
      if (a.s.date !== b.s.date) continue;
      const g = planGapInfo({ s: a.s, c: subCoords(a.s, a.m) }, { s: b.s, c: subCoords(b.s, b.m) });
      if (g) { byId.set(a.m.id, g); count++; }
    }
    return { byId, count };
  }
  /* v59 — 슬림 세부 기록 행: 완료 동그라미 + 행 탭(수정) + 작은 길찾기 아이콘만. ↑↓·보관·삭제는 수정 모달 안으로 정돈 */
  function subCardHTML(m, s, c, isNext, opts) {
    const o = opts || {};
    const phs = subPhotosOf(m, s); // v72 — 소유 사진 + 참조 연결된 여행 사진
    const ttl = s.title || '세부 기록';
    const done = !!s.done;
    /* v63 — 여행 상세(trip-view) 타임라인 카드: 왼쪽 ⠿ 드래그 핸들 + 시간 배지(누르면 시간·체류시간·DAY 빠른 변경 시트) */
    if (o.quick) {
      const mapHref = c ? kakaoPlaceLinkUrl(ttl, c) : '';
      const amt = (s.amount != null && Number(s.amount) > 0) ? `<span class="d-tl-amt" id="sub-amt-${esc(m.id)}">💸 ${esc(fmtWon(s.amount))}</span>` : '';
      return `<div class="d-sub-card d-dnd-card d-tl-card d-tl-card-plan${done ? ' done' : ''}${isNext ? ' is-next' : ''}" id="sub-card-${esc(m.id)}" data-id="${esc(m.id)}" data-dnd-card="1" data-dnd-kind="plan" data-dnd-id="${esc(m.id)}" data-dnd-date="${esc(s.date || '')}">
          ${dndHandleHTML(ttl)}
          ${o.num ? `<span class="d-tl-num" aria-hidden="true">${esc(circNum(o.num))}</span>` : ''}
          <button type="button" class="d-tl-rail d-sub-timebtn" data-act="sub-quick-time" data-id="${esc(m.id)}" id="sub-time-${esc(m.id)}" aria-label="${esc(ttl)} ${s.time ? esc(s.time) : '시간 미정'} · 시간·날짜 빠르게 변경" title="시간·체류 시간·DAY 빠르게 변경"><b class="d-sub-tl-time${s.time ? '' : ' d-sub-timeuntimed'}">${esc(s.time || '시간 미정')}</b><small class="d-sub-tl-date">${esc(railDateText(s.date))}</small></button>
          <button type="button" class="d-tl-main" data-act="sub-edit" data-id="${esc(m.id)}" id="sub-edit-${esc(m.id)}" aria-label="${esc(ttl)} 수정">
            <span class="d-tl-titlerow"><b class="d-tl-title">${subKindIcon(s.kind)} ${esc(ttl)}</b>${isNext ? `<span class="d-sub-nextbadge" id="sub-next-badge-${esc(m.id)}">다음 일정</span>` : ''}${done ? `<span class="d-sub-donepeg" id="sub-donepeg-${esc(m.id)}">다녀옴</span>` : ''}</span>
            <span class="d-tl-sub">${s.place ? `<span class="d-tl-subtxt" title="${esc(s.place)}">📍 ${esc(s.place)}</span>` : ''}${s.memo ? `<span class="d-tl-subtxt d-tl-memo" title="${esc(s.memo)}">${esc(s.memo)}</span>` : ''}${amt}</span>
            ${phs.length ? `<span class="d-sub-photos">${phs.slice(0, 4).map((ph, n) => `<img data-photo="${esc(ph.id)}" data-thumb="1" alt="${esc(ttl)} 사진 ${n + 1}" loading="lazy" decoding="async">`).join('')}${phs.length > 4 ? `<em class="d-sub-moreimgs">+${phs.length - 4}</em>` : ''}</span>` : ''}
          </button>
          <span class="d-tl-side">
            <button type="button" class="d-sub-donebox${done ? ' on' : ''}" data-act="sub-done" data-id="${esc(m.id)}" id="sub-done-${esc(m.id)}" role="checkbox" aria-checked="${done}" aria-label="${esc(ttl)} ${done ? '완료 체크 해제' : '다녀옴 완료 체크'}" title="${done ? '완료 체크 해제' : '다녀옴 체크'}">${done ? '✓' : ''}</button>
            ${mapHref ? `<a class="d-tl-mapicon" id="sub-nav-${esc(m.id)}" href="${esc(mapHref)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(ttl)} 카카오맵에서 열기 (새 탭)" title="카카오맵에서 보기">📍</a>` : ''}
            <span class="d-sub-editarr" aria-hidden="true">›</span>
          </span>
        </div>`;
    }
    return `<div class="d-sub-card${done ? ' done' : ''}${isNext ? ' is-next' : ''}" id="sub-card-${esc(m.id)}" data-id="${esc(m.id)}">
          <button type="button" class="d-sub-donebox${done ? ' on' : ''}" data-act="sub-done" data-id="${esc(m.id)}" id="sub-done-${esc(m.id)}" role="checkbox" aria-checked="${done}" aria-label="${esc(ttl)} ${done ? '완료 체크 해제' : '다녀옴 완료 체크'}" title="${done ? '완료 체크 해제' : '다녀옴 체크'}">${done ? '✓' : ''}</button>
          <button type="button" class="d-sub-main" data-act="sub-edit" data-id="${esc(m.id)}" id="sub-edit-${esc(m.id)}" aria-label="${esc(ttl)} 수정">
            <span class="d-sub-rail" aria-hidden="true">${s.time ? `<b class="d-sub-tl-time">${esc(s.time)}</b>` : ''}<small class="d-sub-tl-date">${esc(railDateText(s.date))}</small></span>
            <span class="d-sub-body">
              <span class="d-sub-titlerow"><b class="d-sub-title">${subKindIcon(s.kind)} ${esc(ttl)}</b>${isNext ? `<span class="d-sub-nextbadge" id="sub-next-badge-${esc(m.id)}">다음 일정</span>` : ''}${done ? `<span class="d-sub-donepeg" id="sub-donepeg-${esc(m.id)}">다녀옴</span>` : ''}</span>
              ${s.place ? `<span class="d-sub-place">📍 ${esc(s.place)}</span>` : ''}
              ${s.memo ? `<span class="d-sub-memo">${esc(s.memo)}</span>` : ''}
              ${phs.length ? `<span class="d-sub-photos">${phs.slice(0, 4).map((ph, n) => `<img data-photo="${esc(ph.id)}" data-thumb="1" alt="${esc(ttl)} 사진 ${n + 1}" loading="lazy" decoding="async">`).join('')}${phs.length > 4 ? `<em class="d-sub-moreimgs">+${phs.length - 4}</em>` : ''}</span>` : ''}
            </span>
          </button>
          ${c ? `<a class="d-sub-navicon" id="sub-nav-${esc(m.id)}" href="${esc(kakaoPlaceLinkUrl(ttl, c))}" target="_blank" rel="noopener noreferrer" aria-label="${esc(ttl)} 카카오맵에서 열기 (새 탭)" title="카카오맵에서 보기"><span aria-hidden="true">📍</span></a>` : ''}
        </div>`;
  }
  /* v59 — 구간 거리·이동시간: 굵은 배지 박스 대신 행 사이 아주 얇고 조용한 회색 1줄 (⋮ 5.4km · 약 12분) */
  function subSegLineHTML(a, b, seg, gap) {
    const id = a.m.id;
    const c1 = subCoords(a.s, a.m), c2 = subCoords(b.s, b.m);
    const warn = gap ? `<span class="d-sub-warn ${esc(gap.level)}" id="sub-warn-${esc(id)}" role="status">${esc(gap.text)}</span>` : '';
    if (!seg || !c1 || !c2) {
      return warn ? `<div class="d-sub-seg d-sub-seg-warn" id="sub-seg-${esc(id)}" data-from="${esc(id)}" data-to="${esc(b.m.id)}">${warn}</div>` : '';
    }
    /* v69 — 구간 뱃지도 길찾기(from/to) 대신 도착지의 카카오맵 장소 링크로 */
    const href = kakaoPlaceLinkUrl(b.s.title || '세부 기록', c2);
    const txt = `${seg.kmTxt} · ${seg.walk ? '도보 약' : '약'} ${seg.mins}분`;
    return `<div class="d-sub-seg${gap ? ' d-sub-seg-warn' : ''}" id="sub-seg-${esc(id)}" data-from="${esc(id)}" data-to="${esc(b.m.id)}"><a class="d-seg-quiet" id="sub-seg-badge-${esc(id)}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(TRIP_SEG_TITLE)}"><span class="d-seg-dots" aria-hidden="true">⋮</span><span class="d-seg-txt">${esc(txt)}</span><span class="d-seg-go" aria-hidden="true">↗</span></a>${warn}</div>`;
  }
  /* 계획 타임라인 — 진행률·DAY 칩·후보 보관함·겹침 경고가 함께 계산된다 */
  /* ═══════════════ 🧭 v52 — 동선 최단순 자동 정렬 (Haversine 최근접 이웃 · 미리보기 후 적용 · v49 order 재사용) ═══════════════ */
  function sortCandidatesFor(pid) {
    const all = planSubsFor(pid);
    if (!all.length) return { dayVal: 'all', list: [], groups: [] };
    const dates = [...new Set(all.map(x => x.s.date).filter(Boolean))].sort();
    const cur = subDayValue(pid);
    const dayVal = (cur !== 'all' && dates.includes(cur)) ? cur : 'all';
    const list = dayVal === 'all' ? all : all.filter(x => x.s.date === dayVal);
    const byDate = new Map();
    for (const x of list) {
      const co = subCoords(x.s, x.m);
      if (!co) continue;
      const ds = x.s.date || '';
      if (!byDate.has(ds)) byDate.set(ds, []);
      byDate.get(ds).push({ x, co });
    }
    const groups = [];
    for (const [ds, arr] of byDate) if (arr.length >= 2) groups.push({ date: ds, items: arr });
    return { dayVal, list, groups };
  }
  /* 최근접 이웃(Nearest Neighbor) — 첫 번째 일정을 출발점으로 남은 곳 중 가장 가까운 곳을 차례대로 */
  function nnOrder(items) {
    if (!items.length) return [];
    const out = [items[0]];
    const used = new Set([items[0].x.m.id]);
    let cur = items[0];
    while (out.length < items.length) {
      let best = null, bestD = Infinity;
      for (const it of items) {
        if (used.has(it.x.m.id)) continue;
        const d = geoKm(cur.co, it.co);
        if (d != null && isFinite(d) && d < bestD) { bestD = d; best = it; }
      }
      if (!best) break;
      out.push(best); used.add(best.x.m.id); cur = best;
    }
    for (const it of items) if (!used.has(it.x.m.id)) { out.push(it); used.add(it.x.m.id); }
    return out;
  }
  function sortPathKm(items) {
    let sum = 0;
    for (let i = 0; i < items.length - 1; i++) { const d = geoKm(items[i].co, items[i + 1].co); if (d != null && isFinite(d)) sum += d; }
    return sum;
  }
  function pvFmtKm(km) { return (km < 100 ? km.toFixed(1) : String(Math.round(km))) + 'km'; }
  function openSortPreview(pid) {
    const dom = sortCandidatesFor(pid);
    if (!dom.groups.length) { toast('좌표가 있는 일정이 2개 이상 있어야 동선을 정렬할 수 있어요', true); return; }
    // v56 — ⋯ 메뉴에서 눌러도 미리보기가 보이도록 세부 기록 보기를 「계획 일정」 모드로 맞춘다
    try { if (!S.planMode) S.planMode = {}; S.planMode[pid] = 'plan'; } catch (e) { }
    const allDayByPid = planSubsFor(pid);
    const parentStart = subParentStart(pid);
    const days = dom.groups.map(g => {
      const beforeItems = g.items;
      const ordered = nnOrder(beforeItems);
      const beforeKm = sortPathKm(beforeItems), afterKm = sortPathKm(ordered);
      const allDay = allDayByPid.filter(x => x.s.date === g.date);
      const coordIds = new Set(beforeItems.map(it => it.x.m.id));
      const finalOrder = [];
      let ci = 0;
      for (const x of allDay) {
        if (coordIds.has(x.m.id)) { const pick = ordered[ci++]; finalOrder.push(pick ? pick.x : x); }
        else finalOrder.push(x);
      }
      return {
        date: g.date, dayLabel: subDayLabel(parentStart, g.date), beforeKm, afterKm,
        coordCount: beforeItems.length, order: finalOrder.map(x => x.m.id),
        list: finalOrder.map(x => ({ id: x.m.id, title: x.s.title || '세부 기록', time: x.s.time || '', place: x.s.place || '', icon: subKindIcon(x.s.kind), coord: coordIds.has(x.m.id) })),
      };
    });
    const totalBefore = days.reduce((s, d) => s + d.beforeKm, 0), totalAfter = days.reduce((s, d) => s + d.afterKm, 0);
    S.sortPreview = { parentId: pid, days, totalBefore, totalAfter };
    renderModalKeepScroll();
  }
  function sortPreviewHTML(pv) {
    if (!pv) return '';
    const pid = pv.parentId;
    const diff = pv.totalBefore - pv.totalAfter;
    const diffTxt = diff > 0.049 ? ` · ${pvFmtKm(diff)} 줄어들어요` : (diff < -0.049 ? ` · ${pvFmtKm(-diff)} 늘어나요` : ' · 변화 없음');
    const rows = pv.days.map(d => `<div class="d-sort-day" id="sort-pv-day-${esc(d.date)}">
        <div class="d-sort-dayhead"><b>${esc(d.dayLabel)}</b><span>${esc(shortDate(d.date))} · 좌표 ${d.coordCount}곳</span><small>${esc(pvFmtKm(d.beforeKm))} → ${esc(pvFmtKm(d.afterKm))}</small></div>
        <ol class="d-sort-seq" id="sort-pv-seq-${esc(d.date)}">${d.list.map((it, i) => `<li class="d-sort-item${it.coord ? '' : ' nocoord'}" id="sort-pv-${esc(pid)}-${i}"><span class="d-sort-num">${i + 1}</span><span class="d-sort-ico" aria-hidden="true">${it.icon}</span><b class="d-sort-title">${esc(it.title)}</b>${it.time ? `<small class="d-sort-time">${esc(it.time)}</small>` : ''}${it.place ? `<small class="d-sort-place">📍 ${esc(it.place)}</small>` : ''}</li>`).join('')}</ol>
      </div>`).join('');
    return `<div class="d-sort-preview" id="sort-preview-${esc(pid)}" role="region" aria-label="동선 정렬 미리보기">
        <div class="d-sort-pvhead"><b>🧭 동선 정렬 미리보기</b><span class="d-sort-pvdist" id="sort-pv-dist">예상 이동거리 ${esc(pvFmtKm(pv.totalBefore))} → ${esc(pvFmtKm(pv.totalAfter))}${esc(diffTxt)}</span></div>
        <div class="d-sort-pvnote">최근접 이웃(첫 일정 출발 · Haversine 거리)으로 계산한 최단 순서예요 · 적용을 누르면 일정 순서가 저장돼요</div>
        ${rows}
        <div class="d-sort-acts"><button type="button" class="btn" data-act="sub-sort-cancel" data-parent-id="${esc(pid)}" id="sub-sort-cancel-btn">취소</button><button type="button" class="btn btn-primary" data-act="sub-sort-apply" data-parent-id="${esc(pid)}" id="sub-sort-apply-btn">적용</button></div>
      </div>`;
  }
  let subSortBusy = false;
  async function applySortPreview(pid) {
    const pv = S.sortPreview; if (!pv || pv.parentId !== pid || subSortBusy) return;
    subSortBusy = true;
    const all = new Map(planSubsFor(pid).map(x => [x.m.id, x]));
    const updates = [];
    for (const d of pv.days) {
      d.order.forEach((id, idx) => {
        const x = all.get(id); if (!x) return;
        if (x.s.order == null || Number(x.s.order) !== idx) updates.push({ rec: x.m, s: x.s, order: idx });
      });
    }
    const distTxt = `${pvFmtKm(pv.totalBefore)} → ${pvFmtKm(pv.totalAfter)}`;
    if (!updates.length) { S.sortPreview = null; subSortBusy = false; renderModalKeepScroll(); toast('이미 최단 순서예요 · 이동거리 ' + distTxt); return; }
    const prevMemos = new Map();
    for (const u of updates) { prevMemos.set(u.rec.id, u.rec.memo); u.rec.memo = subEnvOf(u.s, { order: u.order }); }
    renderModalKeepScroll();
    try {
      for (const u of updates) {
        const r = await saveDateMemory({ id: u.rec.id, title: u.s.title || u.rec.title || '세부 기록', start_date: u.s.date || u.rec.start_date || null, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: u.s.author || u.rec.author_label || currentAuthor(), memo: u.rec.memo });
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '동선 순서를 저장하지 못했어요');
      }
      await loadData();
      S.sortPreview = null;
      renderModalKeepScroll();
      toast(`🧭 동선 정렬을 적용했어요 · 예상 이동거리 ${distTxt}`);
    } catch (e) {
      if (e instanceof AuthError) { subSortBusy = false; authLost(); return; }
      for (const u of updates) { const pv0 = prevMemos.get(u.rec.id); if (pv0 != null) u.rec.memo = pv0; }
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '동선 순서를 저장하지 못했어요', true);
    } finally { subSortBusy = false; }
  }

  /* ═══════════════ 🗺️ v68 — 실제 지도(카카오맵 SDK) 기반 날짜별·전체 동선 미니 지도
     · v67 의 내장 SVG(격자 박스) 대신 앱이 이미 쓰는 카카오맵 SDK 로 실제 도로·섬이 보이는 지도 위에 ①②③ 번호 핀 + 연결선을 그린다.
     · DAY 1 · DAY 2 · 전체 탭 모두 표시(전체는 날짜 순 연속 번호 ①→②로 이어 보여 준다).
     · 저장 좌표(lat/lng)가 없는 장소(예: 금문도)는 주소 지오코딩 → 카카오 장소 id 일치 → 장소명 키워드 검색 순으로 그때그때 찾아 핀을 찍는다.
       찾은 좌표는 브라우저 localStorage(our_log_daymap_geo_v1)에만 기억한다 — DB 스키마·쓰기 RPC 0건.
     · 카카오 SDK 를 못 불러오면(오프라인·도메인 차단) 좌표가 있는 곳만이라도 간단한 SVG 로 보여 주고, 없으면 안내 문구를 남긴다(빈 격자만 남기지 않음). */
  const DAYMAP_GEO_LS = 'our_log_daymap_geo_v1';
  /* v69 — 날짜(DAY)별 색상 팔레트 — DAY 1 로즈 · DAY 2 블루 · DAY 3 에메랄드 · DAY 4 앰버 · DAY 5 바이올렛 · DAY 6 틸 순환
     · 흰 글씨(핀 번호) 대비 ≥4.5 인 채도 (로즈 #c2334f 5.4 · 블루 #2563eb 5.2 · 에메랄드 #047857 5.5 · 앰버 #b45309 5.0 ...) */
  const DAY_COLORS = [
    { key: 'rose', color: '#c2334f', soft: '#fde8ed', ink: '#8a2b41' },
    { key: 'blue', color: '#2563eb', soft: '#e3edff', ink: '#1b4bb5' },
    { key: 'emerald', color: '#047857', soft: '#dcf5ec', ink: '#0a6b4c' },
    { key: 'amber', color: '#b45309', soft: '#fdeed6', ink: '#8a4e05' },
    { key: 'violet', color: '#6d28d9', soft: '#efe7ff', ink: '#5420a8' },
    { key: 'teal', color: '#0e7490', soft: '#dff3f8', ink: '#0b596e' },
  ];
  function dayColorIndexFor(pid, date) {
    const list = subParentDateList(pid);
    const i = list.indexOf(String(date || ''));
    if (i >= 0) return i;
    // 기간 밖 연결(예: 여행 전후)은 기간 일수 뒤에 이어서 색을 준다
    return list.length;
  }
  function dayColorForDate(pid, date) {
    const n = DAY_COLORS.length;
    const i = dayColorIndexFor(pid, date);
    return DAY_COLORS[((i % n) + n) % n];
  }
  /* 같은 날짜(day) 안의 좌표만 묶어 연결선 그룹으로 — 날짜가 바뀌는 곳 사이에는 선을 긋지 않는다 */
  function dayMapLineGroups(list, ds) {
    const out = []; let cur = null;
    (list || []).forEach(p => {
      const d = String(p.date || ds || 'all');
      if (!cur || cur.date !== d) { cur = { date: d, pts: [] }; out.push(cur); }
      cur.pts.push(p);
    });
    return out.filter(g => g.pts.length >= 2);
  }
  let dayMapGeoMem = null;
  function dayMapGeoCache() {
    if (dayMapGeoMem) return dayMapGeoMem;
    dayMapGeoMem = {};
    try {
      const o = JSON.parse(localStorage.getItem(DAYMAP_GEO_LS) || '{}');
      if (o && typeof o === 'object') for (const k in o) { const v = o[k]; if (v && isFinite(Number(v.lat)) && isFinite(Number(v.lng))) dayMapGeoMem[k] = { lat: Number(v.lat), lng: Number(v.lng) }; }
    } catch (e) { }
    return dayMapGeoMem;
  }
  function dayMapGeoGet(key) { if (!key) return null; return dayMapGeoCache()[key] || null; }
  function dayMapGeoSave(key, c) {
    if (!key || !c) return;
    const cache = dayMapGeoCache();
    cache[key] = { lat: Number(c.lat), lng: Number(c.lng) };
    try { localStorage.setItem(DAYMAP_GEO_LS, JSON.stringify(cache)); } catch (e) { }
  }
  function placeKakaoIdOfUrl(u) { const m = /place\.map\.kakao\.com\/(\d+)/.exec(String(u || '')); return m ? m[1] : ''; }
  /* 스팟 좌표를 찾을 재료 — 저장 좌표가 없을 때 쓸 주소 · 카카오 장소 id · 키워드 후보 */
  function timelineEntryGeoInfo(e) {
    if (!e) return null;
    if (e.type === 'link') {
      const rec = tripLinkedRecord(e.it); if (!rec) return null;
      const title = String(rec.title || '').trim();
      if (e.it.kind === 'place') {
        const p = placeParse(rec);
        const addr = String(p.address || '').trim();
        const reg = [rec.sido, rec.sigungu].filter(Boolean).join(' ').trim();
        const pid = placeKakaoIdOfUrl(p.url);
        return { key: 'place:' + e.it.id, addr, pid, kwQueries: [title + (reg ? ' ' + reg : ''), title, addr].filter((q, i, a) => q && a.indexOf(q) === i) };
      }
      const loc = String(rec.location || '').trim();
      return { key: 'mem:' + e.it.id, addr: /^(plc:|dday:|chk:)/i.test(loc) ? '' : loc, pid: '', kwQueries: [title, loc].filter((q, i, a) => q && a.indexOf(q) === i) };
    }
    if (e.type === 'plan' || e.type === 'stay') {
      const s = e.x.s;
      const title = String((e.type === 'plan' ? (s.title || e.x.m.title) : (s.title || '')) || '').trim();
      const place = String(s.place || '').trim();
      return { key: 'sub:' + e.x.m.id, addr: place, pid: '', kwQueries: [place, title, [title, place].filter(Boolean).join(' ')].filter((q, i, a) => q && a.indexOf(q) === i) };
    }
    return null;
  }
  /* 주소 지오코딩 → 저장된 카카오 장소 id 우선 키워드 검색 → 일반 키워드 검색. 결과는 localStorage 캐시에만 기록 */
  function dayMapResolveCoord(info) {
    return new Promise(resolve => {
      let settled = false;
      const finish = (c, save) => { if (settled) return; settled = true; if (c && save !== false && info && info.key) dayMapGeoSave(info.key, c); resolve(c || null); };
      const timer = setTimeout(() => finish(null, false), 6500);
      try {
        if (!info) { clearTimeout(timer); finish(null, false); return; }
        const c0 = info.key ? dayMapGeoGet(info.key) : null;
        if (c0) { clearTimeout(timer); finish(c0, false); return; }
        const svc = window.kakao && window.kakao.maps && window.kakao.maps.services;
        if (!svc) { clearTimeout(timer); finish(null, false); return; }
        const toCoord = o => { const lat = Number(o && o.y), lng = Number(o && o.x); if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null; return { lat, lng }; };
        const OK = (svc.Status && svc.Status.OK) || 'OK';
        const tryKeyword = (qs, idx) => {
          const q = qs[idx];
          if (settled) return;
          if (!q || !svc.Places) { clearTimeout(timer); finish(null, false); return; }
          try {
            new svc.Places().keywordSearch(q, (data, status) => {
              if (settled) return;
              try {
                if (status === OK && Array.isArray(data) && data.length) {
                  let hit = null;
                  if (info.pid) { const m0 = data.find(o => String(o.place_url || o.url || '').indexOf(info.pid) >= 0); if (m0) hit = toCoord(m0); }
                  if (!hit) hit = toCoord(data[0]);
                  if (hit) { clearTimeout(timer); finish(hit); return; }
                }
              } catch (e) { }
              tryKeyword(qs, idx + 1);
            }, { size: 5 });
          } catch (e) { clearTimeout(timer); finish(null, false); }
        };
        const tryAddr = () => {
          if (!info.addr || typeof svc.Geocoder !== 'function') { tryKeyword(info.kwQueries || [], 0); return; }
          try {
            new svc.Geocoder().addressSearch(info.addr, (data, status) => {
              if (settled) return;
              try {
                if (status === OK && Array.isArray(data) && data.length) { const hit = toCoord(data[0]); if (hit) { clearTimeout(timer); finish(hit); return; } }
              } catch (e) { }
              tryKeyword(info.kwQueries || [], 0);
            });
          } catch (e) { tryKeyword(info.kwQueries || [], 0); }
        };
        tryAddr();
      } catch (e) { clearTimeout(timer); finish(null, false); }
    });
  }
  /* DAY(YYYY-MM-DD) 또는 'all' 의 타임라인 번호 순서와 같은 스팟 목록 — 좌표가 아직 없는 곳도 포함해 지도에서 찾을 수 있게 한다
     v70 추가 요청 — 'all'(전체)에서도 날짜(day)가 바뀌면 번호를 ①부터 다시 센다 (DAY 탭과 동일 · 예: DAY 1 ①·②, DAY 2 ①·②) */
  function dayMapStops(pid, ds) {
    const isAll = ds === 'all';
    const entries = isAll ? timelineEntriesAll(pid) : timelineEntriesForDate(pid, ds);
    const stops = []; let n = 0, lastDay = null;
    entries.forEach(e => {
      if (!(e.type === 'plan' || e.type === 'link' || e.type === 'stay' || e.type === 'planText')) return;
      const dayKey = String(e.date || '');
      if (dayKey !== lastDay) { n = 0; lastDay = dayKey; }
      n++;
      const c = timelineEntryCoords(e);
      const title = e.type === 'plan' ? (e.x.s.title || e.x.m.title || '일정') : e.type === 'link' ? (e.it.title || '기록') : e.type === 'stay' ? (e.x.s.title || '숙소') : (e.ln.text || '일정');
      const time = e.type === 'plan' ? String(e.x.s.time || '') : e.type === 'link' ? '' : e.type === 'stay' ? (stayTimeOf(e.x.s.checkIn) || '') : String(e.ln.time || '');
      let rowId = '';
      if (e.type === 'plan' || e.type === 'stay') rowId = 'sub-card-' + e.x.m.id;
      else if (e.type === 'link') rowId = 'dnd-link-' + e.it.kind + '-' + e.it.id;
      else if (e.type === 'planText') rowId = String(e.id || '');
      const geo = c ? null : timelineEntryGeoInfo(e);
      const saved = c || (geo ? dayMapGeoGet(geo.key) : null);
      stops.push({ num: n, title, time, date: String(e.date || ''), coords: saved || null, needsGeo: !saved, geo: geo || null, rowId, kind: e.type });
    });
    return stops;
  }
  function tripDayMapHTML(pid, ds) {
    const isAll = ds === 'all';
    if (!pid || !(isAll || TRIP_YMD_RE.test(String(ds || '')))) return '';
    const stops = dayMapStops(pid, ds);
    if (!stops.length) return '';
    const start = subParentStart(pid) || '';
    const lbl = isAll ? '전체' : subDayLabel(start, ds);
    const legend = stops.map((s, i) => {
      const dc = dayColorForDate(pid, s.date);
      const lbl = subDayLabel(start, s.date);
      const dayTag = isAll && s.date ? `<span class="d-daymap-legday" title="${esc(fullDateLabel(s.date))}"><i class="d-daymap-daydot" style="background:${dc.color}"></i>${esc(lbl)}</span>` : '';
      return `<button type="button" class="d-daymap-leg" data-act="trip-map-pin" data-target="${esc(s.rowId)}" id="trip-daymap-leg-${i}" aria-label="${esc(circNum(s.num))} ${esc(s.title)} 타임라인에서 보기"><b>${esc(circNum(s.num))}</b>${s.time ? `<span class="d-daymap-legtime">${esc(s.time)}</span>` : ''}${dayTag}<span class="d-daymap-legtitle">${esc(s.title)}</span></button>`;
    }).join('');
    return `<section class="d-daymap-card" id="trip-daymap-card" data-date="${esc(isAll ? 'all' : ds)}" data-parent-id="${esc(pid)}" aria-label="${esc(lbl)} 동선 지도">
        <div class="d-daymap-head"><span class="d-daymap-title">🗺️ ${esc(lbl)} 동선</span><span class="d-daymap-cnt" id="trip-daymap-cnt">📍 ${stops.length}곳</span><span class="d-daymap-note">핀을 누르면 그 일정으로</span></div>
        <div class="d-daymap-canvas loading" id="trip-daymap-canvas" role="img" aria-label="${esc(lbl)} 좌표 ${stops.length}곳 번호 핀 지도"><div class="d-daymap-loading" id="trip-daymap-loading"><span aria-hidden="true">🗺️</span> 지도를 불러오는 중…</div></div>
        <div class="d-daymap-miss" id="trip-daymap-miss" hidden></div>
        <div class="d-daymap-legs" id="trip-daymap-legs" role="group" aria-label="${esc(lbl)} 순서">
          ${legend}
        </div>
      </section>`;
  }
  let dayMapSeq = 0, dayMapInst = null, dayMapLines = [], dayMapOverlays = [];
  function clearTripDayMap() {
    dayMapSeq++;
    for (const o of dayMapOverlays) { try { o.setMap(null); } catch (e) { } }
    dayMapOverlays = [];
    for (const l of dayMapLines) { try { l.setMap(null); } catch (e) { } }
    dayMapLines = [];
    dayMapInst = null;
  }
  /* 카카오 SDK 를 못 쓸 때의 안전한 폴백 — 좌표가 있는 스팟의 번호 핀·연결선을 등거리 SVG 로 (v69: 날짜별 선 분리·색상) */
  function dayMapFallbackSVG(el, pts, note, pidArg, dsArg) {
    if (!pts.length) return false;
    const pid = pidArg || (S.modal && S.modal.id) || ''; const ds = dsArg || 'all';
    const W = 340, H = 150, PAD = 26;
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const s of pts) { const c = s.coords; if (c.lat < minLat) minLat = c.lat; if (c.lat > maxLat) maxLat = c.lat; if (c.lng < minLng) minLng = c.lng; if (c.lng > maxLng) maxLng = c.lng; }
    const midLat = (minLat + maxLat) / 2;
    const kx = Math.cos(midLat * Math.PI / 180) || 1;
    let spanX = (maxLng - minLng) * kx, spanY = (maxLat - minLat);
    const MIN_SPAN = 0.012;
    if (spanX < MIN_SPAN) spanX = MIN_SPAN;
    if (spanY < MIN_SPAN) spanY = MIN_SPAN;
    const scale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanY);
    const cx = (minLng + maxLng) / 2, cy = midLat;
    const proj = c => ({ x: Math.round((W / 2) + (c.lng - cx) * kx * scale), y: Math.round((H / 2) - (c.lat - cy) * scale) });
    const ps = pts.map(s => Object.assign({}, s, proj(s.coords)));
    const fGroups = dayMapLineGroups(ps, ds);
    const line = fGroups.map((g, gi) => {
      const dc = dayColorForDate(pid, g.date);
      return `<polyline class="d-daymap-line" id="${fGroups.length === 1 ? 'trip-daymap-line' : 'trip-daymap-line-' + gi}" data-date="${esc(g.date)}" points="${g.pts.map(p => p.x + ',' + p.y).join(' ')}" fill="none" stroke="${dc.color}" stroke-dasharray="5 5" stroke-width="2.5" stroke-linecap="round"/>`;
    }).join('');
    const pins = ps.map((p, i) => {
      const dc = dayColorForDate(pid, p.date || ds);
      return `<g class="d-daymap-pin${i === 0 ? ' first' : ''}" data-act="trip-map-pin" data-target="${esc(p.rowId)}" data-num="${p.num}" data-date="${esc(p.date || '')}" data-daycolor="${esc(dc.color)}" id="trip-daymap-pin-${i}" role="button" tabindex="0" aria-label="${esc(circNum(p.num))} ${esc(p.title)}${p.time ? ' ' + esc(p.time) : ''} · 타임라인에서 보기">
        <circle class="d-daymap-dot" style="fill:${dc.color}" cx="${p.x}" cy="${p.y}" r="12"/>
        <text class="d-daymap-num" x="${p.x}" y="${p.y + 1}" text-anchor="middle" dominant-baseline="central">${esc(circNum(p.num))}</text>
      </g>`;
    }).join('');
    el.innerHTML = `<svg class="d-daymap-svg" id="trip-daymap-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="번호 ${pts.length}곳 핀 지도">
          <rect class="d-daymap-bg" x="0" y="0" width="${W}" height="${H}" rx="14"/>
          <g class="d-daymap-grid" aria-hidden="true"><path d="M0 ${Math.round(H * 0.33)}H${W}M0 ${Math.round(H * 0.66)}H${W}M${Math.round(W * 0.25)} 0V${H}M${Math.round(W * 0.5)} 0V${H}M${Math.round(W * 0.75)} 0V${H}" stroke-width="1"/></g>
          ${line}${pins}
        </svg>${note ? `<div class="d-daymap-fbnote" id="trip-daymap-fbnote">${esc(note)}</div>` : ''}`;
    el.classList.remove('loading', 'empty');
    el.classList.add('ready', 'fallback');
    el.dataset.mode = 'svg';
    el.dataset.pins = String(pts.length);
    el.dataset.polyline = fGroups.length ? '1' : '0';
    el.dataset.lines = String(fGroups.length);
    el.dataset.lineDays = fGroups.map(g => g.date).join('|');
    el.dataset.crossday = '0';
    el.dataset.lat = String(pts[0].coords.lat); el.dataset.lng = String(pts[0].coords.lng);
    el.dataset.pts = pts.map(p => p.coords.lat.toFixed(5) + ',' + p.coords.lng.toFixed(5)).join(';');
    return true;
  }
  function mountTripDayMap() {
    if (!S.modal || S.modal.type !== 'trip-view') return;
    const card = document.getElementById('trip-daymap-card'); if (!card) return;
    const el = document.getElementById('trip-daymap-canvas'); if (!el) return;
    const pid = card.dataset.parentId || ''; const ds = card.dataset.date || 'all';
    const seq = dayMapSeq;
    const alive = () => seq === dayMapSeq && S.modal && S.modal.type === 'trip-view' && document.body.contains(el);
    const stops = dayMapStops(pid, ds);
    if (!stops.length) return;
    const dark = themeResolved() === 'dark';
    const paint = resolved => {
      if (!alive()) return;
      const pts = resolved.filter(s => s.coords);
      const missed = resolved.filter(s => !s.coords);
      resolved.forEach((s, i) => { const leg = document.getElementById('trip-daymap-leg-' + i); if (leg && !s.coords) leg.classList.add('nogeo'); });
      el.dataset.nogeo = String(missed.length);
      const missEl = document.getElementById('trip-daymap-miss');
      if (missEl) {
        if (missed.length) { missEl.hidden = false; missEl.textContent = `위치를 찾지 못한 곳: ${missed.map(s => s.title).join(', ')}`; }
        else { missEl.hidden = true; missEl.textContent = ''; }
      }
      const km = window.kakao && window.kakao.maps;
      const canMap = !!(km && typeof km.Map === 'function' && typeof km.LatLng === 'function' && typeof km.CustomOverlay === 'function');
      if (!canMap) {
        if (dayMapFallbackSVG(el, pts, '지도를 불러오지 못해 간단히 표시해요', pid, ds)) return;
        el.innerHTML = '<div class="d-daymap-empty" id="trip-daymap-empty">지도를 불러오지 못했어요 · 아래 장소 순서로 확인해 주세요</div>';
        el.classList.remove('loading');
        el.classList.add('fallback', 'empty');
        el.dataset.mode = 'empty';
        el.dataset.pins = '0';
        return;
      }
      try {
        el.innerHTML = '';
        el.classList.remove('loading', 'fallback', 'empty');
        el.classList.add('ready');
        el.dataset.mode = 'kakao';
        const path = pts.map(p => new km.LatLng(p.coords.lat, p.coords.lng));
        const map = new km.Map(el, { center: path[0], level: 7, draggable: false, scrollwheel: false, disableDoubleClickZoom: false, keyboardShortcuts: false });
        /* v69 — 핀·선 색상은 날짜(DAY)별로 구분 */
        pts.forEach((p, i) => {
          const dc = dayColorForDate(pid, p.date || ds);
          const html = `<button type="button" class="d-daymap-pin d-daymap-pin-ov${i === 0 ? ' first' : ''}" data-act="trip-map-pin" data-target="${esc(p.rowId)}" data-num="${p.num}" data-date="${esc(p.date || '')}" data-daycolor="${esc(dc.color)}" style="--pin-c:${dc.color}" id="trip-daymap-pin-${i}" aria-label="${esc(circNum(p.num))} ${esc(p.title)}${p.time ? ' ' + esc(p.time) : ''} · 타임라인에서 보기"><span class="d-daymap-pinnum">${esc(circNum(p.num))}</span></button>`;
          const ov = new km.CustomOverlay({ position: path[i], content: html, xAnchor: 0.5, yAnchor: 0.5, zIndex: 3, clickable: true });
          ov.setMap(map); dayMapOverlays.push(ov);
        });
        /* v69 — 같은 날짜(day) 안의 장소끼리만 점선 연결 · 날짜가 바뀌면 선을 끊는다 (다른 날 사이 선 0개) */
        const lineGroups = dayMapLineGroups(pts, ds);
        if (typeof km.Polyline === 'function') {
          lineGroups.forEach((g, gi) => {
            const dc = dayColorForDate(pid, g.date);
            const gPath = g.pts.map(p => new km.LatLng(p.coords.lat, p.coords.lng));
            const ln = new km.Polyline({ map, path: gPath, strokeWeight: 3, strokeColor: dc.color, strokeOpacity: 0.9, strokeStyle: 'dashed' });
            dayMapLines.push(ln);
          });
        }
        dayMapInst = map;
        el.dataset.pins = String(pts.length);
        el.dataset.polyline = dayMapLines.length ? '1' : '0';
        el.dataset.lines = String(dayMapLines.length);
        el.dataset.lineDays = lineGroups.map(g => g.date).join('|');
        el.dataset.crossday = '0';
        el.dataset.lat = String(pts[0].coords.lat); el.dataset.lng = String(pts[0].coords.lng);
        el.dataset.pts = pts.map(p => p.coords.lat.toFixed(5) + ',' + p.coords.lng.toFixed(5)).join(';');
        if (pts.length >= 2 && typeof km.LatLngBounds === 'function') {
          const bounds = new km.LatLngBounds(); path.forEach(p => bounds.extend(p));
          const fit = () => { try { map.setBounds(bounds, 30, 30, 30, 30); } catch (e) { } };
          fit();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { map.relayout(); } catch (e) { } fit(); });
          setTimeout(() => { try { map.relayout(); } catch (e) { } fit(); }, 170);
        } else {
          try { map.setCenter(path[0]); map.setLevel(5); } catch (e) { }
        }
        setTimeout(() => { try { map.relayout(); } catch (e) { } }, 60);
      } catch (e) {
        if (dayMapFallbackSVG(el, pts, '지도를 표시하지 못해 간단히 표시해요', pid, ds)) return;
        el.innerHTML = '<div class="d-daymap-empty" id="trip-daymap-empty">지도를 표시하지 못했어요 · 아래 장소 순서로 확인해 주세요</div>';
        el.classList.remove('loading');
        el.classList.add('fallback', 'empty');
        el.dataset.mode = 'empty';
        el.dataset.pins = '0';
      }
    };
    const run = async () => {
      const needGeo = stops.some(s => s.needsGeo);
      const sdkReady = !!(window.kakao && window.kakao.maps && typeof window.kakao.maps.Map === 'function' && (!needGeo || window.kakao.maps.services));
      const ok = sdkReady ? true : await loadKakaoMaps().catch(() => false);
      if (!alive()) return;
      if (!ok) { paint(stops); return; }
      const resolved = needGeo
        ? await Promise.all(stops.map(async s => {
            if (s.coords) return s;
            const c = s.geo ? await dayMapResolveCoord(s.geo) : null;
            return c ? Object.assign({}, s, { coords: c, needsGeo: false }) : s;
          }))
        : stops;
      if (!alive()) return;
      paint(resolved);
    };
    run().catch(() => { try { paint(stops); } catch (e) { } });
  }

  function subTimelineHTML(parentId) {
    const all = planSubsFor(parentId);
    const stays = staySubsFor(parentId);
    const dates = subParentDateList(parentId);
    const multiDay = dates.length >= 2;
    const trRec = tripRecOfId(parentId);
    const lk = trRec ? tripLinkedSplit(trRec) : null;
    const legacyLines = trRec ? tripLegacyPlanLines(parentId) : [];
    const hasSplit = !!(lk && (lk.inCount || lk.out.length));
    if (!all.length && !stays.length && !multiDay && !hasSplit && !legacyLines.length) return { pills: '', sortBar: '', preview: '', list: [], gaps: { byId: new Map(), count: 0 }, nextId: '', html: '' };
    const parentStart = subParentStart(parentId) || (subParentDays(parentId).start || '');
    const cur = subDayValue(parentId);
    const dayVal = (cur !== 'all' && dates.includes(cur)) ? cur : 'all';
    /* v59 — DAY 칩은 여러 날 여행일 때만 1줄 가로 스크롤 슬림 칩으로
       v67 — 트리플 스타일: 「DAY 1 · 12/23 | DAY 2 · 12/24 | 전체」 순서 · 날짜 칩 라벨에 M/D 포함 */
    let pills = '';
    if (dates.length >= 2) {
      if (trRec) {
        pills = `<div class="d-sub-days d-sub-days-triple" id="sub-day-pills" data-parent-id="${esc(parentId)}" role="group" aria-label="DAY 탭 전환">
          ${dates.map((ds, i) => { const lbl = subDayLabel(parentStart, ds); const txt = `${lbl} · ${tlMdShort(ds)}`; return `<button type="button" class="d-sub-daypill${dayVal === ds ? ' on' : ''}" data-act="sub-day" data-val="${esc(ds)}" data-parent-id="${esc(parentId)}" id="sub-day-${i}" aria-pressed="${dayVal === ds}" title="${esc(fullDateLabel(ds))}">${esc(txt)}</button>`; }).join('')}
          <button type="button" class="d-sub-daypill d-sub-daypill-all${dayVal === 'all' ? ' on' : ''}" data-act="sub-day" data-val="all" data-parent-id="${esc(parentId)}" id="sub-day-all" aria-pressed="${dayVal === 'all'}">전체</button>
        </div>`;
      } else {
        pills = `<div class="d-sub-days" id="sub-day-pills" data-parent-id="${esc(parentId)}" role="group" aria-label="DAY 빠른 이동">
          <button type="button" class="d-sub-daypill${dayVal === 'all' ? ' on' : ''}" data-act="sub-day" data-val="all" data-parent-id="${esc(parentId)}" id="sub-day-all" aria-pressed="${dayVal === 'all'}">전체</button>
          ${dates.map((ds, i) => { const lbl = subDayLabel(parentStart, ds); return `<button type="button" class="d-sub-daypill${dayVal === ds ? ' on' : ''}" data-act="sub-day" data-val="${esc(ds)}" data-parent-id="${esc(parentId)}" id="sub-day-${i}" aria-pressed="${dayVal === ds}" title="${esc(lbl)} · ${esc(fullDateLabel(ds))}">${esc(lbl)}</button>`; }).join('')}
        </div>`;
      }
    }
    const list = dayVal === 'all' ? all : all.filter(x => x.s.date === dayVal);
    // 🧭 v52 — 좌표 있는 일정이 같은 날 2곳 이상이면 「동선 정렬」
    // v56 — 여행 상세(trip-view)는 ⋯ 메뉴로 · v59 — 일반 기록 상세(mem-view)도 ⋯ 메뉴로 옮겨 본문 도구 줄을 없앴다
    const preview = (S.sortPreview && S.sortPreview.parentId === parentId) ? sortPreviewHTML(S.sortPreview) : '';
    const gaps = planGapsFor(list);
    const nextX = list.find(x => !x.s.done);
    const nextId = nextX ? nextX.m.id : '';
    let hasSeg = false;
    /* v60 — 연결 맛집·기록도 일정(__sub__)과 같은 구간 거리·이동시간 계산에 참여 (좌표가 있을 때만 · 숙소·체크아웃은 제외) */
    const entryCoords = (e) => timelineEntryCoords(e);
    const segAdapter = (e) => {
      if (e.type === 'plan') return e.x;
      const c = entryCoords(e) || {};
      const ttl = e.type === 'link' ? (e.it.title || '기록') : (e.x.s.title || '세부 기록');
      return { m: { id: e.id }, s: { title: ttl, lat: c.lat, lng: c.lng } };
    };
    const segType = (e) => (e.type === 'plan' || (e.type === 'link' && !!trRec));
    const renderRows = (entries) => {
      const rows = [];
      let num = 0;
      entries.forEach((e, i) => {
        const counted = (e.type === 'plan' || e.type === 'link' || e.type === 'stay' || e.type === 'planText');
        if (counted) num++;
        if (e.type === 'stay') { rows.push(stayRowHTML(e.x, trRec ? num : 0)); }
        else if (e.type === 'checkout') { rows.push(stayCheckoutRowHTML(e.x)); }
        else if (e.type === 'link') { rows.push(tripLinkCardHTML(e.it, parentId, null, trRec ? num : 0)); }
        else if (e.type === 'planText') {
          const tm = e.ln.time ? `<b class="d-sub-tl-time">${esc(e.ln.time)}</b>` : '';
          rows.push(`<div class="d-sub-card d-tl-card d-tl-card-legacy" id="${esc(e.id)}">
              ${trRec ? `<span class="d-tl-num" aria-hidden="true">${esc(circNum(num))}</span>` : ''}
              <span class="d-tl-rail" aria-hidden="true">${tm}<small class="d-sub-tl-date">${esc(railDateText(e.date))}</small></span>
              <span class="d-tl-main" style="cursor:default"><span class="d-tl-titlerow"><b class="d-tl-title">📝 ${esc(e.ln.text)}</b></span></span>
            </div>`);
        }
        else {
          const x = e.x; const c = subCoords(x.s, x.m);
          rows.push(subCardHTML(x.m, x.s, c, x.m.id === nextId, { quick: !!trRec, num: trRec ? num : 0 }));
        }
        if (i < entries.length - 1) {
          const e2 = entries[i + 1];
          if (segType(e) && segType(e2)) {
            const x = segAdapter(e), nx = segAdapter(e2);
            const c = entryCoords(e), cn = entryCoords(e2);
            const seg = (c && cn) ? tripSegInfo(c, cn) : null;
            const gap = (e.type === 'plan' && e2.type === 'plan') ? (gaps.byId.get(e.x.m.id) || null) : null;
            if (seg) hasSeg = true;
            if (seg || gap) rows.push(subSegLineHTML(x, nx, seg || { kmTxt: '', mins: 0, walk: false }, gap));
          }
        }
      });
      return rows.join('');
    };
    /* v60 — 기간 외 연결은 DAY 리스트 바로 아래 슬림 박스 (전체 상태일 때만 · DAY 칩으로 하루를 고르면 숨김) */
    const outHtml = (trRec && dayVal === 'all') ? tripOutLinksHTML(parentId) : '';
    /* v67 — 트리플식 날짜별 미니 지도: 선택한 DAY(또는 단일 날짜 여행)의 좌표가 1개 이상일 때 타임라인 위에 콤팩트 카드로 */
    /* v68 — 실제 카카오 지도 + 전체 탭도 표시(전체는 날짜순 연속 번호 ①→②) */
    const dayMap = trRec ? tripDayMapHTML(parentId, multiDay ? (dayVal !== 'all' ? dayVal : 'all') : (dates[0] || parentStart)) : '';
    if (!multiDay) {
      const rowsHtml = renderRows(timelineEntriesAll(parentId));
      return { pills, sortBar: '', preview, list, gaps, nextId, html: `${dayMap}<div class="d-sub-tl${trRec ? ' d-sub-tl-triple' : ''}" id="sub-timeline-${esc(parentId)}">${rowsHtml}</div>${outHtml}${hasSeg ? `<div class="d-trip-note" id="sub-trip-note">${esc(TRIP_SEG_NOTE)}</div>` : ''}` };
    }
    /* v57 — 여러 날 여행: 날짜(DAY)별 섹션 헤더 + 오른쪽 컴팩트 「＋ 추가」.
       v59 — 숙소(kind:stay)도 체크인 날 타임라인 안에, 체크아웃 날엔 작은 체크아웃 표기로 합쳐 보여 준다. */
    const kind = (S.data.trips || []).some(x => x.id === parentId) ? 'trip' : 'mem';
    const groupDates = dayVal === 'all' ? dates : [dayVal];
    const groupsHtml = groupDates.map(ds => {
      const entries = timelineEntriesForDate(parentId, ds);
      const lbl = subDayLabel(parentStart, ds);
      const md = `${Number(String(ds).slice(5, 7))}/${Number(String(ds).slice(8, 10))}`;
      const dow = dowKR(ds);
      const sum = trRec ? timelineDaySummary(parentId, ds) : { text: '' }; // v63 — DAY 헤더 요약 칩
      const rowsHtml = entries.length ? renderRows(entries) : `<div class="d-sub-dayempty" id="sub-dayempty-${esc(ds)}">아직 일정이 없어요 · ＋ 추가로 이 날 일정을 넣어 보세요</div>`;
      return `<section class="d-sub-daygroup" id="sub-daygroup-${esc(ds)}" data-date="${esc(ds)}">
          <div class="d-sub-dayhead" id="sub-dayhead-${esc(ds)}">
            <b class="d-sub-daylabel">${esc(lbl)}</b><span class="d-sub-daydate">· ${esc(md)} (${esc(dow)})</span><small class="d-sub-daycount">${entries.length}개</small>
            ${trRec ? tripDayWxChipHTML(parentId, ds) : ''}
            <button type="button" class="d-sub-dayadd" data-act="sub-add" data-parent-kind="${esc(kind)}" data-parent-id="${esc(parentId)}" data-date="${esc(ds)}" id="sub-dayadd-${esc(ds)}" aria-label="${esc(lbl)} ${esc(md)} 일정 추가">＋ 추가</button>
          </div>
          ${sum.text ? `<div class="d-trip-daysum" id="sub-daysum-${esc(ds)}" aria-label="${esc(lbl)} 요약">${esc(sum.text)}</div>` : ''}
          ${entries.length ? `<div class="d-sub-dayitems">${rowsHtml}</div>` : rowsHtml}
        </section>`;
    }).join('');
    return { pills, sortBar: '', preview, list, gaps, nextId, html: `${dayMap}<div class="d-sub-tl d-sub-tl-days${trRec ? ' d-sub-tl-triple' : ''}" id="sub-timeline-${esc(parentId)}">${groupsHtml}</div>${outHtml}${hasSeg ? `<div class="d-trip-note" id="sub-trip-note">${esc(TRIP_SEG_NOTE)}</div>` : ''}` };
  }
  function planModeBodyHTML(kind, pid) {
    const all = planSubsFor(pid);
    const stays = staySubsFor(pid);
    const cann = candSectionHTML(kind, pid);
    const multiDay = subParentDateList(pid).length >= 2;
    const trRec = kind === 'trip' ? tripRecOfId(pid) : null;
    const lk = trRec ? tripLinkedSplit(trRec) : null;
    const legacyLines = trRec ? tripLegacyPlanLines(pid) : [];
    const hasLinked = !!(lk && (lk.inCount || lk.out.length));
    if (!all.length && !stays.length && !multiDay && !hasLinked && !legacyLines.length) {
      const emptyTxt = kind === 'trip'
        ? '아직 일정이 없어요 · 「＋ 추가」로 시간·장소·메모·사진을 한 줄씩 남겨 보거나, ⋯ 메뉴의 「코스 한 번에 등록」으로 여러 곳을 한번에 넣어 보세요'
        : '아직 세부 기록이 없어요 · 「＋ 추가」로 시간·장소·메모·사진을 한 줄씩 남겨 보거나, ⋯ 메뉴의 「코스 한 번에 등록」으로 여러 곳을 한번에 넣어 보세요';
      return `<div class="d-sub-empty" id="${kind === 'trip' ? 'trip-sub-empty' : 'mem-sub-empty'}">${emptyTxt}</div>${cann}`;
    }
    const tl = subTimelineHTML(pid);
    return `${tl.pills}${tl.sortBar}${tl.preview}${tl.html}${cann}`;
  }

  /* ═══════════════ v63 — ⠿ 드래그 앤 드롭 · ⏱️ 시간·날짜 빠른 변경 · 📅 기간 외 연결 DAY 배치
     · DB 스키마·RPC 무변경: __sub__ 봉투의 order·stayMin 옵셔널 키, 여행 봉투(_trp)의 ord 맵(연결 맛집·기록 순서), 기존 start_date 만 쓴다. */
  function timelineEntryKey(e) {
    if (e.type === 'plan') return 'plan:' + e.x.m.id;
    if (e.type === 'link') return 'link:' + e.it.kind + ':' + e.it.id;
    if (e.type === 'stay') return 'stay:' + e.x.m.id;
    return '';
  }
  /* 드래그 대상: 본 일정(__sub__ plan) + 숙소(stay · v69) + 날짜 매칭 연결 맛집·기록(link). 체크아웃·예전 계획 줄은 제외 */
  function timelineDayDraggables(pid, ds) {
    return timelineEntriesForDate(pid, ds).filter(e => e.type === 'plan' || e.type === 'link' || e.type === 'stay');
  }
  /* 대상 DAY 맨 끝 순서값 — 그 날에 명시 order 가 이미 있을 때만 max+1, 없으면 null(시간 순 유지) */
  function timelineNextOrdinal(pid, ds, excludeKey) {
    const list = timelineDayDraggables(pid, ds).filter(e => timelineEntryKey(e) !== excludeKey);
    let any = false, mx = -1;
    list.forEach(e => { const o = (e.type === 'plan' || e.type === 'stay') ? spotOrderVal(e.x.s) : e.ord; if (o != null && isFinite(Number(o))) { any = true; if (Number(o) > mx) mx = Number(o); } });
    return any ? mx + 1 : null;
  }

  /* ── ⏱️ 일정 카드 시간 배지 → 빠른 변경 시트 (시간 · 체류 시간 · DAY 이동) ── */
  const QUICK_STAY_OPTS = [
    { v: '30', label: '30분' }, { v: '60', label: '1시간' }, { v: '90', label: '1시간 30분' }, { v: '120', label: '2시간' }, { v: '', label: '미정' },
  ];
  function openQuickTime(id) {
    if (!id) return;
    const rec = (S.data.subs || []).find(x => x.id === id); if (!rec) return;
    const s = subParse(rec);
    if (isStaySub(s) || isCandSub(s)) return;
    S.quickTime = { id: rec.id, parentId: s.parentId, time: s.time || '', stayMin: s.stayMin != null ? s.stayMin : null, date: s.date || '', busy: false };
    renderModalKeepScroll();
  }
  function tripQuickSheetHTML(tr) {
    const q = S.quickTime; if (!q || q.parentId !== tr.id) return '';
    const rec = (S.data.subs || []).find(x => x.id === q.id); if (!rec) return '';
    const s = subParse(rec);
    const dis = q.busy ? 'disabled' : '';
    const start = subParentStart(tr.id) || '';
    const days = subParentDays(tr.id).dates || [];
    const curStay = q.stayMin == null ? '' : String(q.stayMin);
    return `<div class="d-qt-backdrop" id="qt-backdrop" data-act="qt-backdrop"><div class="d-qt-sheet" id="quick-time-sheet" role="dialog" aria-modal="true" aria-labelledby="qt-title">
        <div class="d-qt-head"><h3 class="d-qt-title" id="qt-title">⏱️ 시간·날짜 빠른 변경</h3><button type="button" class="icon-btn" data-act="sub-quick-close" id="qt-close-x" aria-label="닫기" ${dis}>✕</button></div>
        <div class="d-qt-item" id="qt-item-title">${subKindIcon(s.kind)} ${esc(rec.title || '세부 기록')}</div>
        <div class="d-qt-row"><label class="d-qt-label" for="qt-time">🕒 시간</label><div class="d-qt-timewrap"><input class="input d-qt-time" id="qt-time" type="time" data-qt="time" value="${esc(q.time || '')}" ${dis}><button type="button" class="d-qt-chip${q.time ? '' : ' on'}" data-act="sub-quick-timeclear" id="qt-time-clear" aria-pressed="${!q.time}" ${dis}>시간 미정</button></div></div>
        <div class="d-qt-row"><span class="d-qt-label" id="qt-stay-label">⏳ 체류 시간</span><div class="d-qt-chips" id="qt-stay-chips" role="group" aria-labelledby="qt-stay-label">${QUICK_STAY_OPTS.map(o => `<button type="button" class="d-qt-chip${curStay === o.v ? ' on' : ''}" data-act="sub-quick-stay" data-val="${o.v}" id="qt-stay-${o.v || 'none'}" aria-pressed="${curStay === o.v}" ${dis}>${esc(o.label)}</button>`).join('')}</div></div>
        ${days.length >= 2 ? `<div class="d-qt-row"><span class="d-qt-label" id="qt-day-label">📅 DAY 이동</span><div class="d-qt-chips" id="qt-day-chips" role="group" aria-labelledby="qt-day-label">${days.slice(0, 14).map((ds, i) => `<button type="button" class="d-qt-chip d-qt-daychip${q.date === ds ? ' on' : ''}" data-act="sub-quick-day" data-date="${esc(ds)}" id="qt-day-${i}" aria-pressed="${q.date === ds}" aria-label="${esc(subDayLabel(start, ds))} ${esc(shortDate(ds))}로 옮기기" ${dis}><b>${esc(subDayLabel(start, ds))}</b><small>${esc(railDateText(ds))} (${esc(dowKR(ds))})</small></button>`).join('')}</div></div>` : ''}
        <div class="d-qt-foot"><span class="spacer"></span><button type="button" class="btn" data-act="sub-quick-close" id="qt-cancel-btn" ${dis}>취소</button><button type="button" class="btn btn-primary" data-act="sub-quick-save" id="qt-save-btn" ${dis}>${q.busy ? '저장 중…' : '저장'}</button></div>
      </div></div>`;
  }
  async function saveQuickTime() {
    const q = S.quickTime; if (!q || q.busy || subMoveBusy) return;
    const rec = (S.data.subs || []).find(x => x.id === q.id);
    if (!rec) { S.quickTime = null; renderModalKeepScroll(); return; }
    const s = subParse(rec);
    const timeEl = document.getElementById('qt-time');
    const time = String((timeEl ? timeEl.value : q.time) || '').trim();
    if (time && !/^\d{2}:\d{2}$/.test(time)) { toast('시간을 다시 확인해 주세요', true); return; }
    const stayMin = (q.stayMin != null && isFinite(Number(q.stayMin))) ? Math.round(Number(q.stayMin)) : null;
    const targetDate = TRIP_YMD_RE.test(String(q.date || '')) ? String(q.date) : s.date;
    const dateChanged = targetDate !== s.date;
    const timeChanged = time !== (s.time || '');
    const stayChanged = stayMin !== (s.stayMin == null ? null : Number(s.stayMin));
    if (!dateChanged && !timeChanged && !stayChanged) { S.quickTime = null; renderModalKeepScroll(); return; }
    const order = dateChanged ? timelineNextOrdinal(s.parentId, targetDate, 'plan:' + rec.id) : s.order;
    const env = subEnvOf(s, { time, stayMin, order });
    const prevMemo = rec.memo, prevDate = rec.start_date;
    subMoveBusy = true; q.busy = true;
    rec.memo = env; rec.start_date = targetDate;
    renderModalKeepScroll();
    try {
      const r = await saveDateMemory({ id: rec.id, title: s.title || rec.title || '세부 기록', start_date: targetDate, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: s.author || rec.author_label || currentAuthor(), memo: env });
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '빠른 변경을 저장하지 못했어요');
      await loadData();
      S.quickTime = null;
      renderModalKeepScroll();
      const lbl = subDayLabel(subParentStart(s.parentId) || '', targetDate);
      toast(dateChanged ? `${lbl}로 옮겼어요` : (timeChanged ? '시간을 바꿨어요' : '체류 시간을 바꿨어요'));
    } catch (e) {
      if (e instanceof AuthError) { subMoveBusy = false; authLost(); return; }
      rec.memo = prevMemo; rec.start_date = prevDate;
      try { await loadData(); } catch (e2) { }
      if (S.quickTime) S.quickTime.busy = false;
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '빠른 변경을 저장하지 못했어요', true);
    } finally { subMoveBusy = false; }
  }

  /* ── 연결 맛집·기록의 날짜를 옮길 때 저장할 payload (나머지 필드·봉투는 그대로 보존) ── */
  function tripLinkMovePayload(it, targetDate) {
    const isPlace = it.kind === 'place';
    const list = isPlace ? (S.data.places || []) : (S.data.memories || []);
    const m = list.find(x => x.id === it.id); if (!m) return null;
    const oldStart = itemTripDateSpan(m).s || targetDate;
    const delta = diffDaysDs(targetDate, oldStart);
    if (isPlace) {
      const p = placeParse(m); const co = placeRecordCoords(m);
      const urlInLoc = /(?:^|;)url=/.test(String(m.location || ''));
      const memoField = placeMemoEncode(p.memo, p.address, (!urlInLoc && p.url) ? p.url : '', { tripId: p.tripId || '', tripEx: p.tripEx || [], pin: p.pin });
      return {
        rec: m, prevMemo: m.memo, prevStart: m.start_date, prevEnd: m.end_date,
        payload: { id: m.id, title: m.title || '', start_date: targetDate, end_date: m.end_date || null, sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null, tag: PLACE_TAG, author_label: m.author_label || null, memo: memoField || null, lat: co ? co.lat : null, lng: co ? co.lng : null },
      };
    }
    const mm = memMemoParts(m.memo);
    let newEnd = m.end_date || null;
    if (newEnd && TRIP_YMD_RE.test(String(newEnd))) { newEnd = addDaysDs(String(newEnd), delta); if (newEnd < targetDate) newEnd = targetDate; }
    return {
      rec: m, prevMemo: m.memo, prevStart: m.start_date, prevEnd: m.end_date,
      payload: { id: m.id, title: m.title || '', start_date: targetDate, end_date: newEnd, sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null, tag: m.tag || null, author_label: m.author_label || null, memo: memMemoEncode(mm.memo, mm.tripId, mm.tripEx, mm.pin, mm.placeAddr, memExtraOfParts(mm)) || null },
    };
  }

  /* ── ⠿ 드롭 결과를 저장: 대상 DAY 의 드래그 항목(일정+연결) 전체에 0..n-1 순서를 다시 매긴다 ── */
  let timelineDropBusy = false;
  async function applyTimelineDrop(drag, drop) {
    if (timelineDropBusy || !drag || !drop) return;
    const tripRec = (S.modal && S.modal.type === 'trip-view') ? (S.data.trips || []).find(x => x.id === S.modal.id) : null;
    if (!tripRec) return;
    const pid = tripRec.id;
    const targetDate = String(drop.date || ''); if (!TRIP_YMD_RE.test(targetDate)) return;
    const sourceKey = drag.kind === 'plan' ? 'plan:' + drag.id : (drag.kind === 'stay' ? 'stay:' + drag.id : 'link:' + drag.linkKind + ':' + drag.id);
    const fromDate = String(drag.date || '');
    let moved;
    if (drag.kind === 'plan') {
      const rec = (S.data.subs || []).find(x => x.id === drag.id); if (!rec) return;
      const sp = subParse(rec); if (sp.parentId !== pid) return;
      moved = { type: 'plan', x: { m: rec, s: sp } };
    } else if (drag.kind === 'stay') {
      const rec = (S.data.subs || []).find(x => x.id === drag.id); if (!rec) return;
      const sp = subParse(rec); if (sp.parentId !== pid || !isStaySub(sp)) return;
      moved = { type: 'stay', x: { m: rec, s: sp } };
    } else {
      const lk = tripLinkedSplit(tripRec);
      const it = lk.items.find(x => x.kind === drag.linkKind && x.id === drag.id); if (!it) return;
      moved = { type: 'link', it };
    }
    const targetList = timelineDayDraggables(pid, targetDate).filter(e => timelineEntryKey(e) !== sourceKey);
    const idx = Math.max(0, Math.min(targetList.length, Number(drop.index) || 0));
    targetList.splice(idx, 0, moved);

    const ordMap = Object.assign({}, tripParse(tripRec).ord || {});
    let ordChanged = false;
    const subWrites = [];
    let linkWrite = null;
    targetList.forEach((e, i) => {
      if (e.type === 'plan') {
        const rec = e.x.m, s = e.x.s;
        const isMoved = drag.kind === 'plan' && rec.id === drag.id;
        const newDate = isMoved ? targetDate : s.date;
        if (spotOrderVal(s) !== i || newDate !== s.date) {
          const env = subEnvOf(s, { order: i });
          subWrites.push({ rec, prevMemo: rec.memo, prevStart: rec.start_date, memo: env, date: newDate, payload: { id: rec.id, title: s.title || rec.title || '세부 기록', start_date: newDate, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: s.author || rec.author_label || currentAuthor(), memo: env } });
        }
      } else if (e.type === 'stay') {
        const rec = e.x.m, s = e.x.s;
        const isMoved = drag.kind === 'stay' && rec.id === drag.id;
        const curDate = stayRowDate(s) || s.date || '';
        const inParts = String(s.checkIn || '').split('T');
        const outParts = String(s.checkOut || '').split('T');
        let newIn = s.checkIn || '', newOut = s.checkOut || '', newDate = curDate || s.date || '';
        if (isMoved && targetDate !== curDate) {
          const delta = diffDaysDs(targetDate, curDate);
          if (TRIP_YMD_RE.test(inParts[0])) newIn = addDaysDs(inParts[0], delta) + (inParts[1] ? 'T' + inParts[1] : '');
          if (TRIP_YMD_RE.test(outParts[0])) newOut = addDaysDs(outParts[0], delta) + (outParts[1] ? 'T' + outParts[1] : '');
          newDate = targetDate;
        }
        if (spotOrderVal(s) !== i || newIn !== (s.checkIn || '') || newOut !== (s.checkOut || '') || newDate !== String(s.date || '')) {
          const env = subEnvOf(s, { order: i, checkIn: newIn, checkOut: newOut });
          subWrites.push({ rec, prevMemo: rec.memo, prevStart: rec.start_date, memo: env, date: newDate, payload: { id: rec.id, title: s.title || rec.title || '숙소', start_date: newDate, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: s.author || rec.author_label || currentAuthor(), memo: env } });
        }
      } else if (e.type === 'link') {
        const ok = e.it.kind + ':' + e.it.id;
        if (ordMap[ok] == null || Number(ordMap[ok]) !== i) { ordMap[ok] = i; ordChanged = true; }
        if (drag.kind === 'link' && e.it.kind === drag.linkKind && e.it.id === drag.id && targetDate !== e.it.date) linkWrite = tripLinkMovePayload(e.it, targetDate);
      }
    });
    let tripPayload = null, prevTripMemo = tripRec.memo;
    if (ordChanged) {
      const t = tripParse(tripRec);
      const memo = tripMemoEncode(Object.assign({}, t, { ord: ordMap }));
      tripPayload = { id: tripRec.id, title: tripRec.title || '', start_date: t.start || tripRec.start_date, end_date: t.end || null, location: t.region ? t.region.slice(0, 200) : null, memo, tag: TRIP_TAG, author_label: tripRec.author_label || currentAuthor(), sido: null, sigungu: null };
    }
    if (!subWrites.length && !linkWrite && !tripPayload) return;
    timelineDropBusy = true;
    if (tripPayload) tripRec.memo = tripPayload.memo;
    subWrites.forEach(u => { u.rec.memo = u.memo; u.rec.start_date = u.date; });
    if (linkWrite) { linkWrite.rec.start_date = linkWrite.payload.start_date; linkWrite.rec.end_date = linkWrite.payload.end_date; }
    renderModalKeepScroll();
    try {
      if (tripPayload) {
        const r = await saveDateMemory(tripPayload);
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '순서를 저장하지 못했어요');
      }
      for (const u of subWrites) {
        const r = await saveDateMemory(u.payload);
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '순서를 저장하지 못했어요');
      }
      if (linkWrite) {
        const r = await saveDateMemory(linkWrite.payload);
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '날짜를 옮기지 못했어요');
      }
      await loadData();
      renderModalKeepScroll();
      toast(fromDate === targetDate ? '순서를 바꿨어요' : `${subDayLabel(subParentStart(pid) || '', targetDate)}로 옮겼어요`);
    } catch (e) {
      if (e instanceof AuthError) { timelineDropBusy = false; authLost(); return; }
      if (tripPayload) tripRec.memo = prevTripMemo;
      subWrites.forEach(u => { u.rec.memo = u.prevMemo; u.rec.start_date = u.prevStart; });
      if (linkWrite) { linkWrite.rec.start_date = linkWrite.prevStart; linkWrite.rec.end_date = linkWrite.prevEnd; }
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : (fromDate === targetDate ? '순서를 저장하지 못했어요' : '날짜를 옮기지 못했어요'), true);
    } finally { timelineDropBusy = false; }
  }

  /* ── 📌 기간 외 연결 → 원탭 DAY 배치 (기존 start_date 변경 · 기억/맛집 봉투는 그대로) ── */
  async function moveOutLinkToDay(tripId, kind, id, date) {
    if (tripLinkBusy || !tripId || !id || !TRIP_YMD_RE.test(String(date || ''))) return;
    const tr = (S.data.trips || []).find(x => x.id === tripId); if (!tr) return;
    const lk = tripLinkedSplit(tr);
    const it = lk.out.find(x => x.kind === kind && x.id === id); if (!it) return;
    const mv = tripLinkMovePayload(it, date); if (!mv) return;
    tripLinkBusy = true;
    try {
      const r = await saveDateMemory(mv.payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '날짜를 옮기지 못했어요');
      await loadData();
      renderModalKeepScroll();
      toast(`📅 「${mv.payload.title || it.title || '항목'}」을(를) ${subDayLabel(subParentStart(tripId) || '', date)}로 옮겼어요`);
    } catch (e) {
      if (e instanceof AuthError) { tripLinkBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '날짜를 옮기지 못했어요', true);
    } finally { tripLinkBusy = false; }
  }

  /* ── ⑤ 🔁 실제 기록 · 나란히 비교 ── */
  function parentPlacesFor(kind, id) {
    const parent = travelParent(kind, id); if (!parent) return [];
    if (kind === 'trip') {
      const t = tripParse(parent.rec);
      return (S.data.places || []).filter(pl => { const st = tripLinkState(pl, id, t); return st === 'explicit' || st === 'auto'; });
    }
    return (S.data.places || []).filter(pl => { const ds = String(pl.start_date || (pl.created_at ? dateKey(pl.created_at) : '')); return !!ds && ds >= parent.start && ds <= parent.end; });
  }
  function actualRecordData(kind, id) {
    const parent = travelParent(kind, id); if (!parent) return null;
    const byDate = new Map();
    const put = (date, item) => { let d = TRIP_YMD_RE.test(String(date || '')) ? date : parent.start; if (d < parent.start) d = parent.start; if (d > parent.end) d = parent.end; if (!byDate.has(d)) byDate.set(d, []); byDate.get(d).push(item); };
    for (const x of planSubsFor(id)) {
      const s = x.s, photos = x.m.photos || [];
      if (!s.done && !photos.length) continue;
      put(s.date, { type: 'sub', id: x.m.id, date: s.date, time: s.time || '', title: s.title || '세부 기록', icon: subKindIcon(s.kind), memo: s.memo || '', place: s.place || '', done: !!s.done, photos, stars: '', status: '' });
    }
    for (const pl of parentPlacesFor(kind, id)) {
      const p = placeParse(pl), sum = placeRateSummary(pl.id), photos = pl.photos || [];
      const ds0 = String(pl.start_date || (pl.created_at ? dateKey(pl.created_at) : ''));
      put(ds0, { type: 'place', id: pl.id, date: ds0, time: '', title: pl.title || '맛집', icon: placeCatIcon(p.cat), memo: p.memo || '', place: p.address || '', done: true, photos, stars: placeRateAvgLabel(sum), status: (PLACE_STATUS[p.status] || '') });
    }
    const groups = [...byDate.keys()].sort().map(ds => ({
      date: ds, label: subDayLabel(parent.start, ds),
      items: byDate.get(ds).sort((a, b) => String(a.time || '00:00').localeCompare(String(b.time || '00:00')) || String(a.title).localeCompare(String(b.title))),
    }));
    return { parent, groups, total: groups.reduce((n, g) => n + g.items.length, 0) };
  }
  function recordItemAttrs(it, kind, pid) {
    if (it.type === 'place') return (kind === 'trip') ? `data-act="place-view" data-id="${esc(it.id)}" data-from="trip-view" data-trip-id="${esc(pid)}"` : `data-act="place-view" data-id="${esc(it.id)}"`;
    return `data-act="sub-edit" data-id="${esc(it.id)}"`;
  }
  function actualRecordSectionHTML(kind, pid) {
    const data = actualRecordData(kind, pid);
    if (!data || !data.total) return `<div class="d-sub-empty d-v51-record-empty" id="actual-empty-${esc(pid)}">아직 다녀온 기록이 없어요 · 「계획 일정」에서 다녀온 곳을 체크하거나, 사진·맛집 기록을 남기면 여기에 모여요</div>`;
    const rows = data.groups.map(g => `<div class="d-rec-day" id="rec-day-${esc(g.date)}">
        <div class="d-rec-dayhead"><b>${esc(g.label)}</b><span>${esc(shortDate(g.date))}</span><small>${g.items.length}개</small></div>
        ${g.items.map(it => `<button type="button" class="d-rec-card" ${recordItemAttrs(it, kind, pid)} id="rec-card-${esc(it.type)}-${esc(it.id)}" aria-label="${esc(it.title)} 상세 보기">
            <span class="d-rec-ico" aria-hidden="true">${it.icon}</span>
            <span class="d-rec-body">
              <span class="d-rec-top"><b class="d-rec-title">${esc(it.title)}</b>${it.time ? `<span class="d-rec-time">${esc(it.time)}</span>` : ''}${(it.type === 'sub' && it.done) ? `<span class="d-rec-done">✓ 다녀옴</span>` : ''}${it.type === 'place' && it.status ? `<span class="d-rec-status">${esc(it.status)}</span>` : ''}${it.stars ? `<span class="d-rec-stars">${esc(it.stars)}</span>` : ''}</span>
              ${it.place ? `<span class="d-rec-place">📍 ${esc(it.place)}</span>` : ''}
              ${it.memo ? `<span class="d-rec-memo">${esc(it.memo)}</span>` : ''}
              ${it.photos.length ? `<span class="d-rec-photos">${it.photos.slice(0, 4).map((ph, n) => `<img data-photo="${esc(ph.id)}" data-thumb="1" alt="${esc(it.title)} 사진 ${n + 1}" loading="lazy" decoding="async">`).join('')}${it.photos.length > 4 ? `<em>+${it.photos.length - 4}</em>` : ''}</span>` : ''}
            </span>
          </button>`).join('')}
      </div>`).join('');
    return `<div class="d-rec" id="actual-list-${esc(pid)}">${rows}</div>`;
  }
  function compareSectionHTML(kind, pid) {
    const parent = travelParent(kind, pid); if (!parent) return '';
    const planAll = planSubsFor(pid);
    const act = actualRecordData(kind, pid);
    const dateSet = new Set((parent.dates || []).map(d => d.date));
    planAll.forEach(x => { if (x.s.date) dateSet.add(x.s.date); });
    if (act) act.groups.forEach(g => dateSet.add(g.date));
    const dates = [...dateSet].filter(d => TRIP_YMD_RE.test(String(d))).sort();
    const rows = dates.map(ds => {
      const plan = planAll.filter(x => x.s.date === ds);
      const actual = act ? (act.groups.find(g => g.date === ds) || { items: [] }).items : [];
      if (!plan.length && !actual.length) return '';
      const planHtml = plan.length ? plan.map(x => `<button type="button" class="d-cmp-item${x.s.done ? ' done' : ''}" data-act="sub-edit" data-id="${esc(x.m.id)}" id="cmp-plan-${esc(x.m.id)}" aria-label="${esc(x.s.title || '세부 기록')} 수정"><span class="d-cmp-time">${esc(x.s.time || '--:--')}</span><span class="d-cmp-title">${x.s.done ? '✓ ' : ''}${esc(x.s.title || '세부 기록')}</span></button>`).join('') : `<div class="d-cmp-none">계획 없음</div>`;
      const actHtml = actual.length ? actual.map(it => `<button type="button" class="d-cmp-item act" ${recordItemAttrs(it, kind, pid)} id="cmp-act-${esc(it.id)}" aria-label="${esc(it.title)} 상세 보기">${it.photos.length ? `<img class="d-cmp-thumb" data-photo="${esc(it.photos[0].id)}" data-thumb="1" alt="${esc(it.title)} 사진" loading="lazy" decoding="async">` : `<span class="d-cmp-ico" aria-hidden="true">${it.icon}</span>`}<span class="d-cmp-ctext"><span class="d-cmp-title">${esc(it.title)}</span>${it.stars ? `<small class="d-cmp-stars">${esc(it.stars)}</small>` : ''}</span></button>`).join('') : `<div class="d-cmp-none">아직 없음</div>`;
      return `<div class="d-cmp-day" id="cmp-day-${esc(ds)}">
          <div class="d-cmp-dayhead"><b>${esc(subDayLabel(parent.start, ds))}</b><span>${esc(shortDate(ds))}</span><small>계획 ${plan.length} · 실제 ${actual.length}</small></div>
          <div class="d-cmp-grid">
            <div class="d-cmp-col plan" id="cmp-plan-col-${esc(ds)}"><div class="d-cmp-colhead">🗓️ 계획</div>${planHtml}</div>
            <div class="d-cmp-col act" id="cmp-act-col-${esc(ds)}"><div class="d-cmp-colhead">✓ 실제</div>${actHtml}</div>
          </div>
        </div>`;
    }).join('');
    const candFoot = candSubsFor(pid).length ? candSectionHTML(kind, pid) : '';
    if (!rows) return candFoot || `<div class="d-sub-empty d-v51-cmp-empty" id="cmp-empty-${esc(pid)}">계획과 실제 기록이 아직 없어요</div>`;
    return `<div class="d-cmp" id="cmp-list-${esc(pid)}">${rows}</div>${candFoot}`;
  }
  function planModeOf(pid) { const v = S.planMode && S.planMode[pid]; return (v === 'record' || v === 'compare') ? v : 'plan'; }

  /* ── 세부 기록 섹션 (여행 상세 · 여행 기록 상세 공용) ── */
  /* v59 — 헤더 1줄: 좌측 「🧩 세부 기록 N (+ 슬림 진행률 done/total)」 · 우측은 단일 날짜일 때만 「＋ 추가」 1개 (여러 날은 DAY별 ＋ 추가)
     v60 — 여행 상세(trip-view)만 「📅 일정 N」 (N = __sub__ + 날짜 매칭 연결 맛집·기록 + 숙소 + 예전 텍스트 계획) · 일반 기록 상세(mem-view)는 그대로 「🧩 세부 기록 N」 */
  function subSectionHeadHTML(kind, pid, countId, addId) {
    const multiDay = subParentDateList(pid).length >= 2;
    const addBtn = multiDay ? '' : `<button type="button" class="d-tripv-addbtn d-sub-addbtn" data-act="sub-add" data-parent-kind="${esc(kind)}" data-parent-id="${esc(pid)}" id="${esc(addId)}">＋ 추가</button>`;
    const isTrip = kind === 'trip';
    const cnt = isTrip ? tripScheduleCount(pid) : subEntryCount(pid);
    return `<div class="d-sub-head">
        <h4 class="d-sub-heading">${isTrip ? '📅 일정' : '🧩 세부 기록'} <span class="cnt" id="${esc(countId)}">${cnt}개</span>${subHeadProgressHTML(pid)}</h4>
        ${subHeadWarnHTML(pid)}
        ${addBtn}
      </div>`;
  }
  function memViewSubSectionHTML(m) {
    const multiDay = subParentDateList(m.id).length >= 2;
    if (!memSubEnabled(m)) {
      const addBtn = multiDay ? '' : `<button type="button" class="d-tripv-addbtn d-sub-addbtn" data-act="sub-add" data-parent-kind="mem" data-parent-id="${esc(m.id)}" id="mem-sub-add-btn">＋ 세부 기록</button>`;
      return `<div class="d-sub-start" id="mem-view-sub-start">${addBtn}</div>`;
    }
    return `<section class="d-sub-sec d-v51-sec" id="mem-view-sub-sec" aria-label="세부 기록">
        ${subSectionHeadHTML('mem', m.id, 'mem-sub-count', 'mem-sub-add-btn')}
        ${planSegmentHTML('mem', m.id)}
        <div class="d-plan-body" id="mem-plan-body-${esc(m.id)}">${travelPlanBodyHTML('mem', m.id)}</div>
      </section>`;
  }
  /* v59 — 계획 일정 | 실제 기록 | 나란히 비교 3단 세그먼트는 세부·실제 기록이 2개 이상이거나 연결 기록이 있을 때만 슬림하게 표시
     v60 — 여행 상세(trip-view)는 통합 타임라인 기준: 전체 통합 항목(일정·숙소·연결 맛집/기록·기간 외 연결) 2개 미만이고 실제 기록도 없으면 숨김 */
  function planTabsNeeded(kind, pid) {
    const subsN = subEntryCount(pid);
    let linkedN = 0;
    let actualN = 0;
    try { const d = actualRecordData(kind, pid); actualN = d ? d.total : 0; } catch (e) { actualN = 0; }
    if (kind === 'trip') {
      const tr = tripRecOfId(pid);
      const lk = tr ? tripLinkedSplit(tr) : null;
      const total = tripScheduleCount(pid) + (lk ? lk.out.length : 0);
      return total >= 2 || actualN > 0;
    }
    try { linkedN = parentPlacesFor(kind, pid).length; } catch (e) { linkedN = 0; }
    return subsN >= 2 || actualN >= 2 || linkedN > 0;
  }
  function planSegmentHTML(kind, pid) {
    if (!planTabsNeeded(kind, pid)) return '';
    const mode = planModeOf(pid);
    const tabs = [
      { v: 'plan', icon: '🗓️', label: '계획 일정' },
      { v: 'record', icon: '📸', label: '실제 기록' },
      { v: 'compare', icon: '🔁', label: '나란히 비교' },
    ];
    return `<div class="d-viewtoggle d-plan-tabs" id="plan-tabs-${esc(pid)}" role="group" aria-label="계획 일정과 실제 기록 전환">
        ${tabs.map(t => `<button type="button" class="d-plan-tab${mode === t.v ? ' on' : ''}" data-act="plan-mode" data-val="${t.v}" data-parent-kind="${esc(kind)}" data-parent-id="${esc(pid)}" id="plan-tab-${t.v}-${esc(pid)}" aria-pressed="${mode === t.v}">${t.icon} ${esc(t.label)}</button>`).join('')}
      </div>`;
  }
  function travelPlanBodyHTML(kind, pid) {
    if (!planTabsNeeded(kind, pid)) return planModeBodyHTML(kind, pid);
    const mode = planModeOf(pid);
    if (mode === 'record') return actualRecordSectionHTML(kind, pid);
    if (mode === 'compare') return compareSectionHTML(kind, pid);
    return planModeBodyHTML(kind, pid);
  }
  /* 여행 상세(trip-view)의 세부 기록 섹션 — v67 트리플 스타일: 일정 타임라인이 기본 · 실제 기록·나란히 비교는 ⋯ 메뉴에서 전환 */
  function tripSubSectionHTML(tr) {
    const mode = planModeOf(tr.id);
    const backBar = `<div class="d-tripv-modebar" id="trip-view-modebar"><button type="button" class="d-tripv-modeback" data-act="trip-view-mode" data-id="${esc(tr.id)}" data-val="plan" id="trip-view-modeback-btn">‹ 🗓️ 일정 타임라인으로</button></div>`;
    if (mode === 'record') {
      return `<section class="d-tripv-sec d-sub-sec d-v51-sec" id="trip-view-sub-sec" aria-label="실제 기록">
          ${backBar}
          <h4 class="d-sub-heading" id="trip-view-mode-title">📸 실제 기록</h4>
          <div class="d-plan-body" id="trip-plan-body-${esc(tr.id)}">${actualRecordSectionHTML('trip', tr.id)}</div>
        </section>`;
    }
    if (mode === 'compare') {
      return `<section class="d-tripv-sec d-sub-sec d-v51-sec" id="trip-view-sub-sec" aria-label="나란히 비교">
          ${backBar}
          <h4 class="d-sub-heading" id="trip-view-mode-title">🔁 나란히 비교</h4>
          <div class="d-plan-body" id="trip-plan-body-${esc(tr.id)}">${compareSectionHTML('trip', tr.id)}</div>
        </section>`;
    }
    const tl = subTimelineHTML(tr.id);
    const cnt = tripScheduleCount(tr.id);
    const cann = candSectionHTML('trip', tr.id);
    const hasTl = !!tl.html;
    const body = hasTl ? `${tl.pills}${tl.preview}${tl.html}${tl.sortBar}` : `<div class="d-sub-empty" id="trip-sub-empty">아직 일정이 없어요 · 아래 「＋ 이 날에 추가」나 DAY 헤더의 ＋ 추가로 시간·장소·메모·사진을 한 줄씩 남겨 보거나, ⋯ 메뉴의 「코스 한 번에 등록」으로 여러 곳을 한번에 넣어 보세요</div>`;
    return `<section class="d-tripv-sec d-sub-sec d-v51-sec d-tripv-tlsec" id="trip-view-sub-sec" aria-label="일정 타임라인">
        <div class="d-sub-head d-tripv-tlhead">
          <h4 class="d-sub-heading">📅 일정 <span class="cnt" id="trip-sub-count">${cnt}개</span>${subHeadProgressHTML(tr.id)}</h4>
          ${subHeadWarnHTML(tr.id)}
        </div>
        ${body}
        ${cann}
      </section>`;
  }
  /* 🗺️ 일반 기록 위치 문자열(지도·카카오맵 검색용) — 시·도 · 시·군·구 · 세부 장소명 */
  function memMapQuery(m) {
    return [m && m.sido, m && m.sigungu, m && m.location].map(x => String(x || '').trim()).filter(Boolean).join(' ').trim();
  }
  function memKakaoOpenUrl(m) {
    const q = memMapQuery(m);
    return q ? `https://map.kakao.com/?q=${encodeURIComponent(q)}` : 'https://map.kakao.com/';
  }
  /* ═══════════════ v56 — 🧹 상세 모달(mem-view · place-view · trip-view) 공통 「⋯」 더보기 메뉴 ═══════════════
     · 헤더 우상단 [⋯] → 팝오버 메뉴. 바깥 클릭 · Esc · 항목 클릭 · 뒤로가기(popstate) 시 닫힌다.
     · 메뉴 열림 상태는 DOM(hidden)으로만 관리하므로 모달을 다시 그리면 자동으로 접힌 상태가 된다. */
  function dvMenuClose() {
    try {
      document.querySelectorAll('.d-dv-menu').forEach(m => { m.hidden = true; });
      document.querySelectorAll('.d-dv-more-btn').forEach(b => b.setAttribute('aria-expanded', 'false'));
    } catch (e) { }
  }
  function dvMenuIsOpen() { return !!document.querySelector('.d-dv-menu:not([hidden])'); }
  function dvMenuItem(icon, label, attrs, id) {
    return `<button type="button" class="d-dv-mi" role="menuitem" ${attrs} id="${esc(id)}"><span class="ico" aria-hidden="true">${icon}</span><span class="d-dv-mi-txt">${esc(label)}</span></button>`;
  }
  function dvMoreLinkHTML(icon, label, href, id, ariaLabel) {
    return `<a class="d-dv-mi" role="menuitem" id="${esc(id)}" href="${esc(href)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(ariaLabel || label)}"><span class="ico" aria-hidden="true">${icon}</span><span class="d-dv-mi-txt">${esc(label)}</span></a>`;
  }
  function dvMoreMenuHTML(prefix, items) {
    const rows = items.filter(Boolean).join('');
    if (!rows) return '';
    return `<div class="d-dv-more">
        <button type="button" class="icon-btn d-dv-more-btn" data-act="dv-more-toggle" id="${esc(prefix)}-more-btn" aria-haspopup="true" aria-expanded="false" aria-controls="${esc(prefix)}-more-menu" aria-label="더보기 메뉴" title="더보기"><span aria-hidden="true">⋯</span></button>
        <div class="d-dv-menu" id="${esc(prefix)}-more-menu" role="menu" aria-label="더보기" hidden>${rows}</div>
      </div>`;
  }
  /* ── ⭐ 맛집 각자 평가(__place_rate__) 헬퍼 — 1인 1레코드 (location=맛집 id, memo=JSON) ── */
  function rateParse(m) {
    let rating = 0, revisit = '';
    const raw = String((m && m.memo) || '').trim();
    try {
      const o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        const n = Math.round(Number(o.r != null ? o.r : o.rating) || 0);
        rating = isFinite(n) ? Math.max(0, Math.min(5, n)) : 0;
        const v = String(o.v != null ? o.v : (o.revisit || ''));
        revisit = PLACE_RATE_REVISIT[v] ? v : '';
      }
    } catch (e) { }
    return { rating, revisit, id: m && m.id, ts: (m && (m.updated_at || m.created_at)) || '', start_date: (m && m.start_date) || '', author: String((m && (m.author_label || m.title)) || '').trim() };
  }
  function placeRates(placeId) {
    return (S.data.rates || []).filter(r => r.location === placeId).map(rateParse)
      .sort((a, b) => {
        const ia = PLACE_RATE_PEOPLE.indexOf(a.author), ib = PLACE_RATE_PEOPLE.indexOf(b.author);
        return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib) || String(a.id).localeCompare(String(b.id));
      });
  }
  function placeRateSummary(placeId) {
    const list = placeRates(placeId);
    const rated = list.filter(x => x.rating > 0);
    const avg = rated.length ? Math.round((rated.reduce((s, x) => s + x.rating, 0) / rated.length) * 10) / 10 : 0;
    const byAuthor = {};
    for (const x of list) if (x.author && !byAuthor[x.author]) byAuthor[x.author] = x;
    return { list, rated, avg, count: rated.length, any: list.length > 0, byAuthor };
  }
  function placeRateAvgLabel(sum, withWord) {
    if (!sum || !sum.count) return '';
    return `${withWord ? '평균 ' : ''}★${sum.avg.toFixed(1)} (${sum.count}명)`;
  }
  function placeRevisitYesCount(placeId) { return placeRates(placeId).filter(x => x.revisit === 'yes').length; }
  function starsText(n) { const k = Math.max(0, Math.min(5, Math.round(Number(n) || 0))); return '★'.repeat(k) + '☆'.repeat(5 - k); }
  function ddayRepeat(m) { const l = String((m && m.location) || ''); return l === DD_MAIN || l === DD_ANNUAL ? l : DD_ONCE; }
  function ymdUTC(ds) { const p = String(ds).split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function ymdFromUTC(ms) { const d = new Date(ms); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; }
  function addDaysDs(ds, n) { return ymdFromUTC(ymdUTC(ds) + n * 86400000); }
  function diffDaysDs(a, b) { return Math.round((ymdUTC(a) - ymdUTC(b)) / 86400000); }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function safeYmd(y, m, d) { const dd = Math.min(d, daysInMonth(y, m)); return `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`; }
  function addYearsDs(ds, k) { const p = ds.split('-').map(Number); return safeYmd(p[0] + k, p[1], p[2]); }
  function mainDday() { return S.data.ddays.find(m => ddayRepeat(m) === DD_MAIN && m.start_date) || null; }
  function customDdays() { return S.data.ddays.filter(m => ddayRepeat(m) !== DD_MAIN && m.start_date); }
  function badgeInfo(diff) { return diff === 0 ? { text: '오늘!', cls: 'today' } : diff > 0 ? { text: `D-${diff}`, cls: 'future' } : { text: `D+${-diff}`, cls: 'past' }; }
  function ddayStatusFor(m, today) {
    const start = m.start_date;
    if (ddayRepeat(m) === DD_ANNUAL) {
      const y0 = Number(start.slice(0, 4)), mo = Number(start.slice(5, 7)), da = Number(start.slice(8, 10));
      let occ = safeYmd(Number(today.slice(0, 4)), mo, da);
      if (diffDaysDs(occ, today) < 0) occ = safeYmd(Number(today.slice(0, 4)) + 1, mo, da);
      return { date: occ, diff: diffDaysDs(occ, today), original: start };
    }
    return { date: start, diff: diffDaysDs(start, today), original: start };
  }
  function sortedCustomDdays(today) {
    const list = customDdays().map(m => ({ m, st: ddayStatusFor(m, today) }));
    const on = list.filter(x => x.st.diff === 0);
    const up = list.filter(x => x.st.diff > 0).sort((a, b) => a.st.diff - b.st.diff);
    const past = list.filter(x => x.st.diff < 0).sort((a, b) => b.st.diff - a.st.diff);
    return [...on, ...up, ...past];
  }
  function mainMilestones(main, today) {
    const start = main.start_date;
    const dayN = diffDaysDs(today, start) + 1;
    const hundreds = [];
    const nextH = Math.max(100, Math.ceil(Math.max(dayN, 1) / 100) * 100);
    for (let i = 0; i < 3; i++) {
      const n = nextH + i * 100;
      const date = addDaysDs(start, n - 1);
      hundreds.push({ n, date, diff: diffDaysDs(date, today) });
    }
    const years = [];
    let k = 1;
    while (k < 100) { const date = addYearsDs(start, k); if (diffDaysDs(date, today) >= 0) break; k++; }
    for (let i = 0; i < 3; i++) {
      const kk = k + i;
      const date = addYearsDs(start, kk);
      years.push({ k: kk, date, diff: diffDaysDs(date, today) });
    }
    return { dayN, hundreds, years };
  }
  class AuthError extends Error { }

  async function rpc(fn, args) {
    let res;
    try {
      res = await fetch(CFG.url + CFG.functionsPath + fn, {
        method: 'POST',
        headers: { apikey: CFG.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(args || {}),
      });
    } catch (e) { throw new Error('네트워크에 연결할 수 없어요. 인터넷 상태를 확인해 주세요.'); }
    let data = null;
    try { data = await res.json(); } catch (e) { }
    if (!res.ok) {
      const msg = (data && (data.message || data.error)) || ('요청 실패 (' + res.status + ')');
      throw new Error(msg);
    }
    if (data && data.ok === false && data.error === 'auth') throw new AuthError('auth');
    return data;
  }

  function toast(msg, isErr) {
    const root = $('#toast-root'); if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  /* ═══════════════ ↩️ v61 — 삭제 직후 5초 되돌리기 토스트 ═══════════════
     · 기록·맛집·여행·세부 기록을 휴지통(__trash__)으로 보낸 직후 하단에 「삭제했어요 · 되돌리기」 토스트를 5초 동안 띄운다.
     · 되돌리기 를 누르면 기존 restoreTrashItem() 을 그대로 호출해 원래 태그·메모·자리로 100% 복원한다.
     · 5초가 지나면 토스트만 자동으로 사라지고, 휴지통(설정 → 휴지통)은 그대로 남는다. */
  let undoTimer = null, undoToastEl = null;
  function hideUndoToast() {
    if (undoTimer) { clearTimeout(undoTimer); undoTimer = null; }
    if (undoToastEl) { undoToastEl.remove(); undoToastEl = null; }
  }
  function showUndoToast(id) {
    const root = document.getElementById('toast-root'); if (!root || !id) return;
    hideUndoToast();
    const el = document.createElement('div');
    el.className = 'toast d-undo-toast';
    el.id = 'undo-toast';
    el.setAttribute('role', 'status');
    const txt = document.createElement('span'); txt.className = 'd-undo-txt'; txt.textContent = '삭제했어요';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'd-undo-btn'; btn.id = 'undo-toast-btn';
    btn.setAttribute('data-act', 'undo-delete'); btn.setAttribute('data-id', id); btn.textContent = '되돌리기';
    el.appendChild(txt); el.appendChild(btn);
    root.appendChild(el);
    undoToastEl = el;
    undoTimer = setTimeout(() => { if (undoToastEl === el) hideUndoToast(); }, 5000);
  }

  /* ═══════════════ photo cache (RPC → Blob URL) ═══════════════ */
  const PHOTO_CACHE = new Map(); // key → { promise, url }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function photoUrl(id, thumb) {
    const key = id + (thumb ? ':t' : ':f');
    const hit = PHOTO_CACHE.get(key);
    if (hit) return hit.promise;
    const rec = { url: null, promise: null };
    rec.promise = rpc('ledger_date_photo_get', { p_token: S.token, p_id: id, p_thumb: !!thumb }).then(r => {
      if (!r || !r.ok || !r.data) throw new Error('photo');
      const blob = new Blob([b64ToBytes(r.data)], { type: r.mime || 'image/jpeg' });
      rec.url = URL.createObjectURL(blob);
      return rec.url;
    }).catch(e => { PHOTO_CACHE.delete(key); throw e; });
    PHOTO_CACHE.set(key, rec);
    return rec.promise;
  }

  function dropPhotoCache(ids) {
    for (const id of ids || []) {
      for (const k of [id + ':t', id + ':f']) {
        const rec = PHOTO_CACHE.get(k);
        if (rec) {
          if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (e) { } }
          PHOTO_CACHE.delete(k);
        }
      }
    }
  }

  function clearPhotoCache() {
    for (const rec of PHOTO_CACHE.values()) {
      if (rec.url) { try { URL.revokeObjectURL(rec.url); } catch (e) { } }
    }
    PHOTO_CACHE.clear();
  }

  function hydratePhotos(root) {
    (root || document).querySelectorAll('img[data-photo]').forEach(img => {
      if (img.dataset.hydrating) return;
      img.dataset.hydrating = '1';
      /* v70 — 화면 밖 사진은 지연 로딩·비동기 디코딩(라이트박스·슬라이드쇼 큰 이미지는 즉시 표시) */
      if (img.id !== 'lightbox-img' && img.id !== 'summary-slide-img' && !img.hasAttribute('loading')) img.setAttribute('loading', 'lazy');
      if (!img.hasAttribute('decoding')) img.setAttribute('decoding', 'async');
      const id = img.dataset.photo;
      const thumb = img.dataset.thumb === '1';
      photoUrl(id, thumb).then(url => {
        if (!img.isConnected) return;
        img.src = url;
        img.classList.add('loaded');
      }).catch(() => {
        if (!img.isConnected) return;
        img.classList.add('failed');
        if (img.closest('.d-gallery')) {
          const ph = document.createElement('span');
          ph.className = 'ph';
          ph.textContent = '🖼️';
          img.replaceWith(ph);
        } else {
          img.remove();
        }
      });
    });
  }

  /* ═══════════════ state ═══════════════ */
  const S = {
    ready: false, status: null, token: null,
    data: { memories: [], ddays: [], comments: [], hearts: [], wishes: [], schedules: [], shifts: [], checks: [], places: [], rates: [], trips: [], subs: [], trashes: [] },
    memYear: 'all', memAuthor: 'all', memTag: 'all', memQuery: '',
    filterOpen: false,            // v35 타임라인 필터(연도·작성자·태그) 펼침 여부 — 기본 숨김
    extraBannersOpen: false,      // v66 — 홈 배너「다른 알림 N개 더 보기」 펼침 여부(세션 메모리 유지 · 기본은 1개만)
    fabOpen: false,               // v35 우측 하단 플로팅 + 메뉴 펼침 여부
    memView: 'timeline',          // 보기 방식: 'timeline' | 'calendar' | 'trip' | 'place' | 'map'(여행 탭 색칠 지도) | 'dday' | 'settings'
    tripSub: 'trip',              // 🧳 여행 탭 내부 보기: 'trip'(일정·목록) | 'map'(색칠 지도)
    mapMode: 'color',             // v70 — 지도 보기 전환: 'color'(🎨 색칠 지도) | 'pins'(📍 다녀온 핀)
    pinsFilter: 'all',            // v70 — 📍 다녀온 핀 유형 필터: 'all'|'trip'|'food'|'cafe'|'daily'
    pinsSelected: null,           // v70 — 📍 다녀온 핀에서 고른 핀 id (하단 미니 카드)
    tripDraft: null,              // 🧳 여행 만들기·수정 초안
    placeBack: null,              // v38 — 🍽️ 맛집 수정 폼을 닫을 때 돌아갈 맛집 상세 {type:'view', id, from, tripId} · 새 추가면 null(맛집 탭)
    memBack: null,                // v47 — 기록 수정 폼을 닫을 때 돌아갈 기록 상세(mem-view) 또는 여행 상세(trip-view)
    subDraft: null,               // v47 — 🧩 세부 기록(__sub__) 추가·수정 초안
    candOpen: {},                 // v59 — 📍 가볼 후보 접이식 열림 상태(부모 id → 불리언 · 기본 접힘)
    tripPhotoDraft: null,         // v59 — 📷 trip-view 갤러리에서 바로 추가하는 여행 사진 임시 초안
    calYm: null, calSel: null,   // 📅 캘린더: 보고 있는 달(YYYY-MM) · 선택한 날짜(YYYY-MM-DD)
    mapStep: 1,                   // 색칠 지도 단계: 1 = 전국 시·도 선택, 2 = 선택한 시·도의 시·군·구
    mapSido: null,                // Step 1에서 고른 시·도 이름(또는 '해외' 패널이 열린 상태)
    mapSidoPrev: null,            // 해외 패널을 닫거나 Step 2에서 돌아올 때 되돌아갈 국내 시·도
    mapSigungu: null,             // Step 2에서 선택한 시·군·구 이름
    mapFocusMem: null,            // 저장·상세에서 지도로 이동할 때 강조할 기록 id
    loginErr: '', loginBusy: false,
    userKey: null, userName: null, users: null,   // 서버 세션 정보(공유 PIN 로그인)
    activeUserKey: null, activeUserName: null,    // 이 기기에서 선택한 사용자(승민/교영) — 작성자·알림 기준
    modal: null, draft: null, ddayDraft: null, schedDraft: null, shiftDraft: null, shiftBulk: null,
    checkCat: 'all', checkAddCat: '기타',   // 📝 체크리스트: 보고 있는 분류 필터 · 밑에 추가할 분류
    placeStatus: 'all', placeCat: 'all', placeQuery: '', placeFilterOpen: false, placeDraft: null, // 🍽️ 맛집 기록 필터 · 검색어 · 작성/수정 초안 (v56: 필터 칩 접기 상태)
    placeRateOpen: false,         // v40 — 상세 모달 「우리의 평가」 접기/펼치기(기본 접힘 · 모달을 새로 열면 초기화)
    memMonth: 'all',              // 월별 막대 클릭 시 임시 월 필터(YYYY-MM) — 기본 전체
    statsYear: null,              // 📊 통계 모달에서 보고 있는 연도('all' 또는 'YYYY')
    recapYear: null,              // v70 — 🎄 연말 결산 카드 모달에서 보고 있는 연도('YYYY')
    random: null,                 // 🎲 어디 갈까? 랜덤 뽑기 상태 { mode, sido, result, rolling, runId }
    /* v48 — 여행 5대 기능 초안 상태 */
    courseDraft: null,            // 📝 코스 한 번에 등록 초안
    courseSearch: null,           // 📝 코스 행 카카오 장소 검색 상태
    photoBatch: null,             // 📸 사진 묶음 등록 초안
    routeDraft: null,             // 🗺️ 동선 지도 { parentKind, parentId, day }
    subDay: {},                   // v49 — 🧩 세부 기록 DAY 필터(부모 id → 'all' | 'YYYY-MM-DD')
    summaryDraft: null,           // 🎬 여행 요약(포토카드·슬라이드쇼)
    shareDraft: null,             // v61 — 📤 공유 시트 초안 { kind:'mem'|'place'|'trip', id, back: 이전 상세 모달 }
    /* v50 — 🔍 통합 검색 · 📋 여행 복제 상태 */
    gsQuery: '', gsFilter: 'all', gsPinOnly: false,
    dupDraft: null,               // 📋 여행 코스·체크리스트 복제 초안
    /* v52 — 전 폼 공통 장소 검색 · ⚡ 지금 여기 기록 · 🧭 동선 정렬 */
    pp: {},                       // 폼별 공용 장소 검색 상태 { mem|sub|cand|stay|sched|place: {...} }
    quickDraft: null,             // ⚡ 지금 여기 기록으로 연 폼 컨텍스트 { date, time, tripId, tripTitle, mode }
    sortPreview: null,            // 🧭 동선 정렬 미리보기 { parentId, days: [...], totalBefore, totalAfter }
    quickTime: null,              // v63 — ⏱️ 시간·날짜 빠른 변경 시트 { id, parentId, time, stayMin, date, busy }
    tlTripOpen: {},               // v64 — 🧳 타임라인 여행 묶음 카드 DAY·기간 외 칩 펼침 상태 (키: tripId|d:YYYY-MM-DD · tripId|out → true · 기본 접힘)
    tlType: 'all',                // v67 — 타임라인 유형별 모아보기 칩 ('all'|'일상'|'맛집'|'카페'|'여행'|커스텀 유형)
    tlPlaceGroup: null,           // v72 — 📍 장소별 모아보기에서 고른 장소 그룹 키 (타임라인에 그 장소 기록만 표시)
    tripAddSheet: false,          // v67 — 🧳 트리플 여행 상세 「＋ 이 날에 추가」 시트 열림 여부
    /* v53 — 🧳 일반 기록→여행 변환 · 여행에 넣기(연결/세부 기록) · 목록 다중 선택 */
    tripConvert: null,            // 일정표로 전환 확인 모달 초안 { id, title, start, end, region, backModal, busy }
    tripPick: null,               // 여행에 넣기 모달 { kind:'single'|'multi', srcKind, srcId, items, mode:'link'|'sub', tripId, keepOriginal, backModal, busy, progress }
    selMode: false,               // ☑️ 목록 다중 선택 모드 (타임라인·맛집 탭)
    selKeys: [],                  // 선택한 항목 ['mem|<id>', 'place|<id>']
    selDone: null,                // 일괄 여행 넣기 완료 안내 { tripId, tripTitle, count }
  };

  let histLastKey = '';          // 마지막으로 pushState 한 상태 키 (중복 push 방지)
  let allowExit = false;         // '종료' 확인 후 실제 history.back() 허용
  let exitConfirmOpen = false;   // '앱을 종료할까요?' 확인 팝업 열림 여부
  /* v54 — ☑️ 선택 모드 히스토리 정리용 */
  let selHistPrevKey = '';       // 선택 모드 진입 직전의 histLastKey (엔트리 소비 후 복원)
  let selHistDepth = 0;          // 선택 모드 엔트리('sel') 위로 지금까지 push 한 엔트리 수(모달 등)
  let selHistSkipPops = 0;       // 선택 모드 엔트리 소비용 history.go() 가 만든 popstate 무시 횟수

  function pushHist(key) {
    if (allowExit || !S.token) return;
    const k = key || 'step';
    if (k === histLastKey) return;
    try { history.pushState({ ourlog: k }, ''); } catch (e) { }
    if (S.selMode && k !== 'sel') selHistDepth++; // v54 — 선택 모드 위로 쌓인 엔트리 수
    histLastKey = k;
  }
  function ensureHomeGuard() {
    if (allowExit || !S.token) return;
    histLastKey = '';
    pushHist('home');
  }
  function stayAndRestoreGuard() {
    exitConfirmOpen = false;
    renderModal();
    ensureHomeGuard();
  }
  function exitApp() {
    exitConfirmOpen = false;
    renderModal();
    allowExit = true;
    try { history.back(); } catch (e) { }
    try { window.close(); } catch (e) { }
  }

  /* v61 — 읽기 전용 상세 모달(mem-view·place-view·trip-view)이 열려 있을 때 하단 탭으로 바로 이동할 수 있게 돕는다 */
  function isDetailModalOpen() {
    return !!(S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view'));
  }
  function closeDetailForTab() {
    dvMenuClose();
    S.placeRateOpen = false;
    S.quickTime = null; // v63
    S.modal = null;
  }

  /* v35 — 여행 탭 내부 색칠 지도가 활성인지(기존 memView='map'도 여행 탭의 지도 보기로 취급) */
  function tripSubView() { return (S.memView === 'map' || (S.memView === 'trip' && S.tripSub === 'map')) ? 'map' : 'trip'; }
  function mapActive() { return S.memView === 'map' || (S.memView === 'trip' && S.tripSub === 'map'); }

  /* 브라우저/안드로이드 뒤로가기(popstate) — 우선순위대로 한 단계씩 되돌린다 */
  function onPopState() {
    if (allowExit || !S.token) return;
    histLastKey = '';
    // ⓪ v54 — 선택 모드 엔트리 정리(selExitClean)용 history.go() 가 만든 popstate 는 무시하고 직전 키만 복원
    if (selHistSkipPops > 0) { selHistSkipPops--; histLastKey = selHistPrevKey || ''; return; }
    if (S.selMode && selHistDepth > 0) selHistDepth--; // v54 — 실제 뒤로가기 한 칸 → 선택 모드 위 엔트리 하나 소모
    // ① 종료 확인 팝업이 열려 있으면 닫고 가드 복구(계속 보기)
    if (exitConfirmOpen) { stayAndRestoreGuard(); return; }
    // ② 사진 라이트박스 (v45: 맛집 상세 place-view · v59: 여행 상세 trip-view 여행 사진 갤러리도 같은 라이트박스를 쓴다)
    if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view') && S.modal.zoom) {
      if (S.modal.photoPick) { S.modal.photoPick = false; renderModal(); return; }
      S.modal.zoom = false; renderModal(); return;
    }
    // ②-a v63 — ⏱️ 빠른 변경 시트가 열려 있으면 먼저 시트만 닫기
    if (S.quickTime) { S.quickTime = null; renderModalKeepScroll(); return; }
    // ②-a v67 — 🧳 「＋ 이 날에 추가」 시트가 열려 있으면 먼저 시트만 닫기
    if (S.tripAddSheet) { S.tripAddSheet = false; renderModalKeepScroll(); return; }
    // ②-a v56 — 상세 모달 「⋯」 더보기 메뉴가 열려 있으면 먼저 메뉴만 닫기
    if (dvMenuIsOpen()) { dvMenuClose(); return; }
    // ②-b v35 기록 작성 플로팅 메뉴가 열려 있으면 닫기
    if (S.fabOpen) { setFabOpen(false); return; }
    // ③ 일반 모달(상세·작성/수정·기념일·알림함 등) — 사용자 선택은 반드시 골라야 닫는다
    if (S.modal) {
      if (S.modal.type === 'user-select') return;
      if (S.draft && S.draft.busy) return;
      if (S.ddayDraft && S.ddayDraft.busy) return;
      if (S.schedDraft && S.schedDraft.busy) return;
      if (S.shiftDraft && S.shiftDraft.busy) return;
      if (S.shiftBulk && S.shiftBulk.busy) return;
      if (S.tripDraft && S.tripDraft.busy) return;
      if (S.tripConvert && S.tripConvert.busy) return; // v53
      if (S.tripPick && S.tripPick.busy) return;       // v53
      if (S.courseDraft && S.courseDraft.busy) return;
      if (S.photoBatch && S.photoBatch.busy) return;
      if (S.candDraft && S.candDraft.busy) return;
      closeModal();
      return;
    }
    // ③-b v54 — ☑️ 선택 모드: 모달이 닫혀 있으면 뒤로가기는 선택 모드만 해제하고 현재 탭(타임라인/맛집)에 그대로 남는다
    if (S.selMode) {
      selExit(); selHistDepth = 0; keepScrollRender();
      // v54 — 피커 취소 등으로 모달 엔트리가 먼저 소비되어 'sel' 엔트리 상태로 돌아온 경우, 이제 선택 모드가 아니므로 라벨을 직전 키로 정리
      if (selHistOnTop()) { try { history.replaceState({ ourlog: selHistPrevKey || 'home' }, ''); } catch (e) { } }
      histLastKey = selHistPrevKey || '';
      return;
    }
    // ④-a v70 — 📍 다녀온 핀 모드에서 뒤로가기 → 🎨 색칠 지도로 돌아온다 (v71: 가까운 순 상태도 정리)
    if (mapActive() && S.mapMode === 'pins') {
      S.mapMode = 'color'; S.pinsSelected = null; pinsNearbyReset();
      render(); scrollToMap();
      return;
    }
    // ④ 지도 2단계 → 1단계(전국 시·도 지도)
    if (mapActive() && S.mapStep === 2 && S.mapSido && S.mapSido !== OVERSEAS) {
      S.mapStep = 1; S.mapSigungu = null; S.mapFocusMem = null;
      render(); scrollElTop($('#map-step-1'), 10);
      return;
    }
    // ⑤ 여행·맛집·캘린더·기념일·설정 탭 → 타임라인 첫 화면
    if (S.memView !== 'timeline') {
      S.memView = 'timeline'; S.tripSub = 'trip'; S.mapFocusMem = null;
      render(); window.scrollTo(0, 0);
      return;
    }
    // ⑥ 첫 화면(timeline, 모달 없음)에서 뒤로가기 → 앱 종료 확인 팝업
    exitConfirmOpen = true;
    renderModal();
  }

  function memoryDate(m) { return m.start_date || (m.created_at ? dateKey(m.created_at) : ''); }
  function memoryYear(m) { const d = memoryDate(m) || ''; return d ? d.slice(0, 4) : ''; }
  function memoryYears() { return [...new Set(S.data.memories.map(memoryYear).filter(Boolean))].sort().reverse(); }
  function memoryTags() { return [...new Set(S.data.memories.map(m => m.tag).filter(Boolean))]; }

  /* ── 코멘트·하트·가고 싶은 곳(위시리스트) 헬퍼 ──
     DB 스키마·RPC 무변경: ledger_date_memories 를 내부 태그(__comment__/__heart__/__wish__)로 재활용한다.
     · ledger_date_view 응답에는 created_by 가 없고 작성자 필드가 author_label 뿐이라, 작성자 대조는 author_label(또는 title)로 한다. */
  const AUTHOR_DEFAULT = '승민';
  /* 선택된 사용자(승민/교영)가 최우선 — 공유 비밀번호 로그인 후 ‘누구로 기록할까요?’ 에서 고른 사용자 */
  function currentAuthor() {
    if (S.activeUserName) return S.activeUserName;
    return String(localStorage.getItem(AUTHOR_KEY) || '').trim() || AUTHOR_DEFAULT;
  }
  function readActiveUser() {
    try {
      const v = localStorage.getItem(ACTIVE_USER_KEY);
      if (v === 'seungmin' || v === 'gyoyeong') { S.activeUserKey = v; S.activeUserName = USER_NAMES[v]; }
    } catch (e) { }
  }
  function setActiveUser(key) {
    if (key !== 'seungmin' && key !== 'gyoyeong') return false;
    S.activeUserKey = key; S.activeUserName = USER_NAMES[key];
    try { localStorage.setItem(ACTIVE_USER_KEY, key); } catch (e) { }
    return true;
  }
  function cacheUser() { try { localStorage.setItem(USER_CACHE_KEY, JSON.stringify({ user_key: S.userKey, user_name: S.userName })); } catch (e) { } }
  function readCachedUser() { try { const o = JSON.parse(localStorage.getItem(USER_CACHE_KEY) || 'null'); if (o && o.user_name) { S.userKey = o.user_key || null; S.userName = o.user_name; } } catch (e) { } }
  function socialAuthor(m) { return String((m && (m.author_label || m.title)) || '').trim(); }
  function findRecordAny(id) { return S.data.memories.find(x => x.id === id) || (S.data.places || []).find(x => x.id === id) || null; }
  function commentsFor(parentId) {
    return S.data.comments.filter(c => c.location === parentId)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.id || '').localeCompare(String(b.id || '')));
  }
  function heartsFor(parentId) { return S.data.hearts.filter(h => h.location === parentId); }
  function isLikedByMe(parentId) { const me = currentAuthor(); return heartsFor(parentId).some(h => socialAuthor(h) === me); }
  function commentCountFor(parentId) { return commentsFor(parentId).length; }
  function wishKey(sido, sigungu) { return String(sido || '') + '|' + String(sigungu || ''); }
  function wishFor(sido, sigungu) { const k = wishKey(sido, sigungu); return S.data.wishes.find(w => wishKey(w.sido, w.sigungu) === k) || null; }
  function wishList() { return S.data.wishes.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))); }
  function wishTitle(w) { return String((w && (w.title || w.memo)) || '가고 싶은 곳').trim() || '가고 싶은 곳'; }
  function wishRegionName(w) { return [w && w.sido, w && w.sigungu].filter(Boolean).join(' ') || '가고 싶은 곳'; }

  /* ── 🏷️ 닉네임 (이 기기에서 내 이름 표시용 · 작성자·알림 구분은 로그인 계정 기준으로 자동) ── */
  function nicknameKey() { return 'ledger.date_nickname.v1.' + (S.activeUserKey || 'seungmin'); }
  function myNickname() { try { return String(localStorage.getItem(nicknameKey()) || '').trim(); } catch (e) { return ''; } }
  function myDisplayName() { return myNickname() || currentAuthor(); }
  /* 데이터에는 승민/교영(계정명)으로 저장되지만, 내 것이면 이 기기의 닉네임으로 보여 준다 */
  function shownAuthor(name) { const n = String(name || '').trim(); return (n && n === currentAuthor()) ? myDisplayName() : n; }

  /* ═══════════════ 🔔 알림함 ═══════════════
     상대방이 남긴 새 기록·하트·코멘트·위시리스트·기념일을 최신순으로 모아 보여 준다.
     · 읽음 상태는 사용자(user_key)별 localStorage: { lastReadAt, readIds[] }
     · buildNotifications() 는 화면과 무관한 순수 데이터라 추후 폰 푸시(Web Push) 발송에도 그대로 재사용할 수 있다. */
  function notifStateKey() { return NOTIF_KEY_PREFIX + (S.activeUserKey || 'seungmin'); }
  function notifState() {
    try {
      const o = JSON.parse(localStorage.getItem(notifStateKey()) || 'null');
      if (o && typeof o === 'object') return { lastReadAt: o.lastReadAt || null, readIds: Array.isArray(o.readIds) ? o.readIds.slice() : [] };
    } catch (e) { }
    return { lastReadAt: null, readIds: [] };
  }
  function saveNotifState(st) { try { localStorage.setItem(notifStateKey(), JSON.stringify(st)); } catch (e) { } }
  function notifItemAuthor(m, kind) {
    const a = String((m && m.author_label) || '').trim();
    if (a) return a;
    if (kind === 'comment' || kind === 'heart') return String((m && m.title) || '').trim();
    return '';
  }
  function buildNotifications() {
    const me = currentAuthor();
    const partner = me === '승민' ? '교영' : (me === '교영' ? '승민' : null);
    if (!partner) return [];
    const out = [];
    const byId = new Map(S.data.memories.concat(S.data.places || []).map(m => [m.id, m]));
    const add = n => { if (n.author && n.author === partner) out.push(n); };
    for (const m of S.data.memories) {
      add({ id: 'm:' + m.id, kind: 'memory', icon: '📸', ts: m.created_at || '', author: notifItemAuthor(m, 'memory'),
        title: '새 기록', text: `‘${m.title || '기록'}’ 기록을 남겼어요`, target: { type: 'memory', id: m.id } });
    }
    for (const c of S.data.comments) {
      const p = byId.get(c.location); if (!p) continue;
      const tgt = isPlace(p) ? { type: 'place', id: p.id, focus: 'comment' } : { type: 'memory', id: p.id, focus: 'comment' };
      add({ id: 'c:' + c.id, kind: 'comment', icon: '💬', ts: c.created_at || '', author: notifItemAuthor(c, 'comment'),
        title: '코멘트', text: `‘${p.title || '기록'}’에 코멘트: ${String(c.memo || '').slice(0, 90)}`, target: tgt });
    }
    for (const h of S.data.hearts) {
      const p = byId.get(h.location); if (!p) continue;
      const tgt = isPlace(p) ? { type: 'place', id: p.id, focus: 'heart' } : { type: 'memory', id: p.id, focus: 'heart' };
      add({ id: 'h:' + h.id, kind: 'heart', icon: '♥', ts: h.created_at || '', author: notifItemAuthor(h, 'heart'),
        title: '하트', text: `‘${p.title || '기록'}’에 하트를 눌렀어요`, target: tgt });
    }
    for (const rt of (S.data.rates || [])) {
      const p = byId.get(rt.location); if (!p || !isPlace(p)) continue;
      const rp = rateParse(rt);
      const bits = [];
      if (rp.rating) bits.push(`별점 ${starsText(rp.rating)} ${rp.rating}`);
      if (rp.revisit) bits.push(PLACE_RATE_REVISIT[rp.revisit]);
      add({ id: 'r:' + rt.id, kind: 'rate', icon: '⭐', ts: rt.updated_at || rt.created_at || '', author: rp.author,
        title: '평가', text: `‘${p.title || '가게'}’에 ${bits.join(' · ') || '평가를'} 남겼어요`, target: { type: 'place', id: p.id, focus: 'rate' } });
    }
    for (const w of S.data.wishes) {
      add({ id: 'w:' + w.id, kind: 'wish', icon: '★', ts: w.created_at || '', author: notifItemAuthor(w, 'wish'),
        title: '가고 싶은 곳', text: `${wishRegionName(w)} · ${wishTitle(w)}`, target: { type: 'wish', id: w.id, sido: w.sido || '', sigungu: w.sigungu || '' } });
    }
    for (const d of S.data.ddays) {
      add({ id: 'd:' + d.id, kind: 'dday', icon: '🎉', ts: d.created_at || '', author: notifItemAuthor(d, 'dday'),
        title: '기념일', text: `‘${d.title || '기념일'}’ 기념일을 추가했어요`, target: { type: 'dday', id: d.id } });
    }
    for (const sc of S.data.schedules) {
      const a = notifItemAuthor(sc, 'schedule');
      add({ id: 's:' + sc.id, kind: 'schedule', icon: '📅', ts: sc.created_at || '', author: a,
        title: '새 일정', text: `${a}님이 새 일정을 등록했어요: ${sc.title || '일정'} (${schedDateLabel(sc)})`, target: { type: 'schedule', id: sc.id } });
    }
    for (const ck of S.data.checks) {
      const cp = checkParse(ck);
      add({ id: 'k:' + ck.id, kind: 'check', icon: '📝', ts: ck.created_at || '', author: notifItemAuthor(ck, 'check'),
        title: '체크리스트', text: `${checkCatLabel(cp.cat)} · ‘${ck.title || '항목'}’ 항목을 추가했어요`, target: { type: 'check', id: ck.id } });
    }
    for (const pl of S.data.places) {
      const pp = placeParse(pl);
      const rg = placeRegionText(pl);
      add({ id: 'p:' + pl.id, kind: 'place', icon: '🍽️', ts: pl.created_at || '', author: notifItemAuthor(pl, 'place'),
        title: '맛집 기록', text: `‘${pl.title || '가게'}’ 추가 · ${pp.status === 'want' ? '가볼 곳' : '다녀옴'} · ${placeCatLabel(pp.cat)}${rg ? ' · ' + rg : ''}`, target: { type: 'place', id: pl.id } });
    }
    for (const tr of (S.data.trips || [])) {
      const tp = tripParse(tr);
      const rg = String(tp.region || '').trim();
      const dt = tp.start ? (tp.end && tp.end !== tp.start ? `${shortDate(tp.start)} ~ ${shortDate(tp.end)}` : shortDate(tp.start)) : '';
      add({ id: 't:' + tr.id, kind: 'trip', icon: '🧳', ts: tr.created_at || '', author: notifItemAuthor(tr, 'trip'),
        title: '여행', text: `‘${tr.title || '여행'}’ 여행을 만들었어요${dt ? ' · ' + dt : ''}${rg ? ' · ' + rg : ''}`, target: { type: 'trip', id: tr.id } });
    }
    out.sort((a, b) => ((Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0)) || String(b.id).localeCompare(String(a.id)));
    return out;
  }
  function notifIsRead(n, st) {
    if (!n) return true;
    if (st.readIds.indexOf(n.id) >= 0) return true;
    if (st.lastReadAt) { const t = Date.parse(st.lastReadAt); if (isFinite(t) && (Date.parse(n.ts) || 0) <= t) return true; }
    return false;
  }
  function notifUnreadList() { const st = notifState(); return buildNotifications().filter(n => !notifIsRead(n, st)); }
  function notifUnreadCount() { return notifUnreadList().length; }
  function notifTimeLabel(iso) {
    const t = Date.parse(iso || ''); if (!isFinite(t)) return '';
    const diff = Date.now() - t;
    if (diff < 60000) return '방금 전';
    if (diff < 3600000) return Math.floor(diff / 60000) + '분 전';
    if (diff < 86400000) return Math.floor(diff / 3600000) + '시간 전';
    if (diff < 86400000 * 7) return Math.floor(diff / 86400000) + '일 전';
    return fullDateLabel(kstDate(iso).toISOString().slice(0, 10));
  }
  function markNotifRead(id) {
    const st = notifState();
    if (st.readIds.indexOf(id) < 0) {
      st.readIds.push(id);
      if (st.readIds.length > 500) st.readIds = st.readIds.slice(-500);
      saveNotifState(st);
    }
  }
  function markAllNotifRead() { saveNotifState({ lastReadAt: new Date().toISOString(), readIds: [] }); }

  function notifModalHTML() {
    const all = buildNotifications();
    const st = notifState();
    const unread = all.filter(n => !notifIsRead(n, st)).length;
    const rows = all.length ? all.map(n => {
      const read = notifIsRead(n, st);
      return `<button type="button" class="d-notif-item${read ? ' read' : ''}" data-act="notif-open-item" data-id="${esc(n.id)}" id="notif-item-${esc(n.id)}">
        <span class="d-notif-ico ${esc(n.kind)}" aria-hidden="true">${n.icon}</span>
        <span class="d-notif-body">
          <span class="d-notif-top"><b class="d-notif-title">${esc(n.title)}</b><span class="d-notif-time">${esc(notifTimeLabel(n.ts))}</span>${read ? '' : '<span class="d-notif-dot" aria-label="안 읽음"></span>'}</span>
          <span class="d-notif-text">${esc(n.text)}</span>
          <span class="d-notif-by">✍️ ${esc(n.author)}</span>
        </span>
        <span class="d-notif-arr" aria-hidden="true">›</span>
      </button>`;
    }).join('') : `<div class="d-notif-empty"><span class="big">🔔</span>아직 새 알림이 없어요<div>상대방이 기록·하트·코멘트·위시리스트·기념일·일정·체크리스트·맛집 기록·여행을 남기면 여기에 모여요</div></div>`;
    return `<div class="modal-backdrop d-notif-backdrop" data-act="modal-backdrop"><div class="modal d-notif-modal" id="notif-modal" role="dialog" aria-modal="true" aria-labelledby="notif-modal-title">
      <div class="modal-head">
        <h3 class="modal-title" id="notif-modal-title">🔔 알림함${unread ? ` <span class="d-notif-count">${unread}</span>` : ''}</h3>
        <div class="d-notif-headbtns">
          <button type="button" class="d-notif-readall" data-act="notif-mark-all" id="notif-mark-all-btn"${unread ? '' : ' disabled'}>모두 읽음</button>
          <button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button>
        </div>
      </div>
      <div class="modal-body d-notif-list" id="notif-list">${rows}</div>
    </div></div>`;
  }

  /* 알림 클릭 → 읽음 처리 후 해당 기록 상세 / 기념일 탭 / 지도 위시리스트로 이동 */
  function openNotifItem(id) {
    const n = buildNotifications().find(x => x.id === id);
    if (!n) { toast('알림을 찾을 수 없어요', true); closeModal(); return; }
    markNotifRead(n.id);
    const t = n.target || {};
    if (t.type === 'memory') {
      const m = S.data.memories.find(x => x.id === t.id);
      if (!m) { toast('이미 삭제된 기록이에요', true); keepScrollRender(); return; }
      S.modal = { type: 'mem-view', id: m.id, photoIdx: 0, zoom: false };
      pushHist('modal:view');
      keepScrollRender();
      if (t.focus === 'comment') setTimeout(() => { const el = $('#mem-comments'); if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { el.scrollIntoView(); } } }, 60);
      return;
    }
    if (t.type === 'dday') {
      S.modal = null; S.memView = 'dday'; pushHist('view:dday');
      render(); window.scrollTo(0, 0);
      if (t.id) setTimeout(() => { const el = $('#dday-item-' + t.id); if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { } } }, 80);
      return;
    }
    if (t.type === 'schedule') {
      const sc = S.data.schedules.find(x => x.id === t.id);
      if (!sc) { toast('이미 삭제된 일정이에요', true); closeModal(); keepScrollRender(); return; }
      const ds = sc.start_date || todayKST();
      S.modal = null; S.memView = 'calendar';
      S.calYm = ds.slice(0, 7); S.calSel = ds;
      pushHist('view:calendar');
      render(); window.scrollTo(0, 0);
      return;
    }
    if (t.type === 'wish') {
      S.modal = null; S.memView = 'map';
      if (t.sido && SIDO_SET.has(t.sido)) {
        S.mapSido = t.sido; S.mapSidoPrev = t.sido; S.mapStep = 2;
        S.mapSigungu = (t.sigungu && sigunguNamesOf(t.sido).includes(t.sigungu)) ? t.sigungu : null;
        S.mapFocusMem = null; pushHist('map2');
        render();
        setTimeout(() => { const el = $('#map-wishlist') || $('#d-mapview'); if (el) scrollElTop(el, 10); }, 40);
      } else {
        ensureMapSelection(); pushHist('view:map'); render(); scrollToMap();
      }
      return;
    }
    if (t.type === 'check') {
      S.checkCat = 'all'; S.modal = { type: 'check' }; histLastKey = ''; pushHist('modal:check');
      keepScrollRender();
      if (t.id) setTimeout(() => { const el = $('#check-item-' + t.id); if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { } } }, 80);
      return;
    }
    if (t.type === 'place') {
      const pl = (S.data.places || []).find(x => x.id === t.id);
      if (!pl) { toast('이미 삭제된 맛집 기록이에요', true); closeModal(); return; }
      S.modal = { type: 'place-view', id: pl.id, from: 'notif' };
      pushHist('modal:place-view');
      keepScrollRender();
      if (t.focus === 'comment') setTimeout(() => { const el = $('#mem-comments'); if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { el.scrollIntoView(); } } }, 60);
      if (t.focus === 'rate') setTimeout(() => { const el = $('#place-view-rate'); if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { el.scrollIntoView(); } } }, 60);
      return;
    }
    if (t.type === 'trip') {
      const tr = (S.data.trips || []).find(x => x.id === t.id);
      if (!tr) { toast('이미 삭제된 여행이에요', true); closeModal(); return; }
      S.modal = { type: 'trip-view', id: tr.id };
      pushHist('modal:trip-view');
      keepScrollRender();
      return;
    }
    S.modal = null; render();
  }

  function setData(v) {
    // 로그인 사용자(승민/교영) — ledger_date_view 응답의 user_key/user_name/users
    if (v && v.user_key) S.userKey = v.user_key;
    if (v && v.user_name) S.userName = v.user_name;
    if (v && v.users) S.users = v.users;
    if (v && v.user_name) cacheUser();
    // ledger_date_view 응답에 거래 목록·내부 레코드가 포함되더라도 프론트에서는 기록(memories)만 일반 기록으로 쓴다.
    // 디데이·기념일(__dday__)·코멘트(__comment__)·하트(__heart__)·위시리스트(__wish__)는
    // 일반 기록·지도 방문 카운트·통계·사진 개수에 절대 섞이지 않도록 여기서 종류별로 분리한다.
    const all = v.memories || [];
    S.data = {
      memories: all.filter(isNormalMemory),
      ddays: all.filter(isDday),
      comments: all.filter(isComment),
      hearts: all.filter(isHeart),
      wishes: all.filter(isWish),
      schedules: all.filter(isSchedule),
      shifts: all.filter(isShift),
      checks: all.filter(isCheck),
      places: all.filter(isPlace),
      rates: all.filter(isRate),
      trips: all.filter(isTrip),
      subs: all.filter(isSub),
      trashes: all.filter(isTrash),
    };
    const yrs = timelineFilterYears();
    if (S.memYear !== 'all' && !yrs.includes(S.memYear)) S.memYear = 'all';
    const hasMonth = S.data.memories.some(m => (memoryDate(m) || '').slice(0, 7) === S.memMonth)
      || (S.data.places || []).some(m => (memoryDate(m) || '').slice(0, 7) === S.memMonth);
    if (S.memMonth !== 'all' && !hasMonth) S.memMonth = 'all';
    const aus = timelineFilterAuthors();
    if (S.memAuthor !== 'all' && !aus.includes(S.memAuthor)) S.memAuthor = 'all';
    const mts = memoryTags();
    if (S.memTag !== 'all' && !mts.includes(S.memTag)) S.memTag = 'all';
  }

  async function loadData() {
    const v = await rpc('ledger_date_view', { p_token: S.token });
    if (!v || !v.ok) throw new AuthError('auth');
    setData(v);
  }

  /* ledger_date_memory_save 래퍼 —
     공유 비밀번호 세션은 서버가 «새 레코드»의 author_label 을 세션 사용자명('승민')으로 자동 기록한다.
     이 기기에서 «교영»을 선택해 새 레코드를 남길 때는, 수정(update)은 전달된 author_label/title 을 그대로 유지하는
     RPC 규칙을 이용해 저장 직후 한 번 더 저장해 author_label 을 선택한 사용자('교영')로 교정한다.
     (수정은 그대로 통과 — 기존 작성자 보존 · 승민 선택 시 추가 호출 없음) */
  async function saveDateMemory(payload, opts) {
    const o = opts || {};
    const r = await rpc('ledger_date_memory_save', { p_token: S.token, p_memory: payload });
    if (!r || !r.ok || payload.id) return r;
    // 기본 보정 대상은 이 기기에서 선택한 사용자(교영/승민). 근무표(__shift__)처럼 대상자를 직접 고른 경우 opts.author 우선.
    const me = o.author || currentAuthor();
    const mem = r.memory || {};
    if (mem.author_label === me) return r;
    const tag = String(payload.tag || '');
    const fix = Object.assign({}, payload, { id: mem.id, author_label: me });
    if ((tag.indexOf('__comment__') === 0 || tag.indexOf('__heart__') === 0 || tag.indexOf(RATE_TAG) === 0) && mem.title !== me) fix.title = me;
    try {
      const r2 = await rpc('ledger_date_memory_save', { p_token: S.token, p_memory: fix });
      if (r2 && r2.ok) return r2;
    } catch (e) { if (e instanceof AuthError) throw e; }
    return r;
  }

  /* ═══════════════ boot ═══════════════ */
  async function boot() {
    applyTheme();
    try { render(); } catch (e) { } // v72 — 첫 화면부터 「불러오는 중…」 스피너 표시(분홍 빈 화면 방지)
    try {
      if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onScheme = () => { if (themePref() === 'auto') { applyTheme('auto'); if (S.ready) keepScrollRender(); } };
        if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onScheme);
        else if (typeof mq.addListener === 'function') mq.addListener(onScheme);
      }
    } catch (e) { }
    readCachedUser();
    readActiveUser();
    pendingOpenId = readOpenParam(); // v61 — 공유 링크(?open={id})로 들어왔으면 로그인 후 상세 모달을 연다
    const saved = localStorage.getItem(DATE_TOKEN_KEY);
    if (saved) {
      try {
        S.token = saved;
        await loadData();
        S.ready = true; render(); ensureHomeGuard(); tryConsumeOpenParam(); return;
      } catch (e) { /* 인증 만료 → 로그인 화면 */ }
      S.token = null; localStorage.removeItem(DATE_TOKEN_KEY);
    }
    try { S.status = await rpc('ledger_status'); }
    catch (e) { S.status = { ok: false, error: e.message }; }
    S.ready = true; render();
  }

  /* ═══════════════ render root ═══════════════ */
  function render() {
    const app = $('#app');
    if (!S.ready) { app.innerHTML = `<div class="d-boot-load" id="boot-loading" role="status" aria-label="불러오는 중"><div class="spinner" aria-hidden="true"></div><span>불러오는 중…</span></div>`; return; }
    if (!S.token) { app.innerHTML = loginHTML(); renderModal(); return; }
    app.innerHTML = shellHTML();
    const view = $('#view');
    view.innerHTML = memoriesHTML();
    try { document.body.classList.toggle('d-selmode', !!S.selMode); } catch (e) { }
    hydratePhotos(app);
    // v70 — 📍 다녀온 핀 모드면 지도 탭 렌더 뒤 카카오 지도 핀을 붙인다(다른 화면으로 가면 정리)
    if (mapActive() && S.mapMode === 'pins') mountPinsMap(); else clearPinsMap();
    if (mapActive()) scheduleDetailLabels();
    // 공유 비밀번호로 처음 열었는데 이 기기에서 고른 사용자가 없으면 ‘누구로 기록할까요?’ 선택 화면
    if (!S.activeUserKey && !S.modal) S.modal = { type: 'user-select' };
    renderModal();
  }

  function keepScrollRender() {
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  function authLost() {
    localStorage.removeItem(DATE_TOKEN_KEY);
    S.token = null; S.modal = null; S.ddayDraft = null; closeDraftCleanup();
    S.userKey = null; S.userName = null; S.users = null;
    exitConfirmOpen = false; allowExit = false; histLastKey = '';
    selHistDepth = 0; selHistPrevKey = ''; selHistSkipPops = 0; // v54
    hideUndoToast();
    clearPhotoCache();
    render();
    toast('다시 로그인해 주세요', true);
  }

  function handleErr(e) {
    if (e instanceof AuthError) { authLost(); return; }
    console.error(e);
    toast(e && e.message ? e.message : '오류가 발생했어요', true);
  }

  /* ═══════════════ login ═══════════════ */
  function loginHTML() {
    const locked = S.status && S.status.ok && S.status.date_pin_set === false;
    return `<div class="auth-wrap"><div class="auth-card">
      <div class="auth-logo">💑</div>
      <h1>우리, 기록</h1>
      <p class="auth-sub">${locked ? '아직 공유 비밀번호가 설정되지 않았어요.' : '함께 쓰는 비밀번호를 넣으면 바로 열려요'}</p>
      ${locked ? '' : `<form id="date-login-form" novalidate>
        <label class="auth-label" for="date-pin" id="date-pin-label">공유 비밀번호</label>
        <input id="date-pin" class="pin-input" type="password" inputmode="numeric" autocomplete="current-password" maxlength="64" placeholder="비밀번호 입력" aria-label="공유 비밀번호" ${S.loginBusy ? 'disabled' : ''}>
        <div class="auth-err">${esc(S.loginErr || '')}</div>
        <button class="btn btn-primary btn-block" type="submit" ${S.loginBusy ? 'disabled' : ''}>${S.loginBusy ? '확인 중…' : '기록 열기'}</button>
      </form>`}
      <div class="auth-links">${S.status && S.status.ok ? '우리, 기록 — 둘만의 순간과 여행·맛집을 함께 남겨요' : '서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'}</div>
    </div></div>`;
  }

  /* ═══════════════ shell ═══════════════ */
  /* v67 — 기록·맛집 통합: 하단 탭에서 별도 🍽️ 맛집 탭을 없애고 통합 타임라인 + 🍽️ 맛집 유형 필터 칩으로 모아 본다(내부 라우팅은 timeline+맛집 필터로 연결 — 깨지는 링크 0) */
  const NAV_ITEMS = [
    { v: 'timeline', label: '타임라인', icon: '🕒' },
    { v: 'calendar', label: '캘린더', icon: '📅' },
    { v: 'trip', label: '여행', icon: '🧳' },
    { v: 'dday', label: '기념일', icon: '🎉' },
    { v: 'settings', label: '설정', icon: '⚙️' },
  ];
  /* 상단·하단 내비 강조 대상 — 색칠 지도(memView='map')는 여행 탭으로 묶는다 */
  function navIsOn(v) { return v === 'trip' ? (S.memView === 'trip' || S.memView === 'map') : S.memView === v; }

  /* ═══════════════ v35 — 우측 하단 플로팅 작성 버튼(FAB · 스피드 다이얼) ═══════════════
     타임라인 상단의 고정 작성 버튼 묶음(+ 기록 추가 · 📸 바로 찍어 · 📷 사진으로)을 대신한다.
     · ＋ 버튼 → ✏️ 기록 추가 / 📸 바로 찍어 기록하기 / 📷 사진으로 등록하기 3개 메뉴가 펼쳐진다.
     · 각 버튼은 기존처럼 data-act(mem-add · mem-camera-add · mem-photo-add)를 그대로 사용한다.
     v36 — 탭마다 기능을 다르게 하는 컨텍스트 FAB:
       · 타임라인 : ＋ → ✏️ 기록 추가 · 📸 바로 찍어 기록하기 · 📷 사진으로 등록하기 (3개 펼침 메뉴)
       · 캘린더   : ＋ → 📅 일정 추가 · 🗓️ 근무표 등록 (2개 펼침 메뉴)
       · 여행     : ＋ 여행 만들기 — 바로 여행 만들기 모달
       · 맛집     : ＋ 맛집 추가 — 바로 맛집 기록 추가 모달
       · 기념일   : ＋ 기념일 추가 — 바로 기념일 추가 모달
       · 설정     : FAB 숨김
       직접 실행 탭(여행·맛집·기념일)은 ＋ 옆에 이름을 붙인 알약(pill) 버튼으로 바뀌어 무슨 버튼인지 한눈에 보인다(title·aria-label 도 같은 이름). */
  /* v67 — 타임라인(홈) FAB: 📝 기록(통합 — 빠른 기록 기본) · 🧳 여행 2개 큰 버튼.
     보조 입력(⚡ 지금 여기 · 📸 바로 찍어 · 📷 사진으로)은 지우지 않고 메뉴 아래 작은 한 줄 보조 버튼으로 그대로 접근한다(기능 100% 보존) */
  const FAB_TIMELINE_MAIN = [
    { act: 'mem-add', id: 'fab-act-add', ico: '📝', text: '기록', aria: '기록 추가' },
    { act: 'trip-add', id: 'fab-act-trip', ico: '🧳', text: '여행', aria: '여행 만들기' },
  ];
  const FAB_TIMELINE_AUX = [
    { act: 'mem-here-add', id: 'fab-act-here', ico: '⚡', text: '지금 여기', aria: '지금 여기 기록' },
    { act: 'mem-camera-add', id: 'fab-act-camera', ico: '📸', text: '바로 찍어', aria: '바로 찍어 기록하기' },
    { act: 'mem-photo-add', id: 'fab-act-photo', ico: '📷', text: '사진으로', aria: '사진으로 등록하기' },
  ];
  const FAB_CALENDAR_ITEMS = [
    { act: 'sched-add', id: 'fab-act-sched', ico: '📅', text: '일정 추가' },
    { act: 'shift-bulk-open', id: 'fab-act-shift', ico: '🗓️', text: '근무표 등록' },
  ];
  // v52 — 여행 탭 FAB 도 메뉴로 바꿔 ⚡ 지금 여기 기록을 함께 제공한다 (여행 만들기 · 지금 여기 기록)
  const FAB_TRIP_ITEMS = [
    { act: 'trip-add', id: 'fab-act-trip', ico: '🧳', text: '여행 만들기' },
    { act: 'mem-here-add', id: 'fab-act-here', ico: '⚡', text: '지금 여기 기록' },
  ];
  function fabTab() { return S.memView === 'map' ? 'trip' : S.memView; }
  function fabConfig() {
    const v = fabTab();
    if (v === 'settings') return null;
    if (v === 'calendar') return { v, kind: 'menu', label: '일정 추가 메뉴', items: FAB_CALENDAR_ITEMS };
    if (v === 'trip') return { v, kind: 'menu', label: '여행 메뉴', items: FAB_TRIP_ITEMS };
    if (v === 'place') return { v, kind: 'direct', act: 'place-add', label: '맛집 추가' };
    if (v === 'dday') return { v, kind: 'direct', act: 'dday-add', label: '기념일 추가' };
    return { v: 'timeline', kind: 'main', label: '빠른 추가 메뉴', items: FAB_TIMELINE_MAIN, aux: FAB_TIMELINE_AUX };
  }
  function fabHTML() {
    if (S.selMode) return ''; // v53 — 선택 모드에서는 하단 스티키 바와 겹치지 않게 FAB 를 숨긴다
    const cfg = fabConfig();
    if (!cfg) return '';
    const open = !!S.fabOpen;
    if (cfg.kind === 'direct') {
      // 바로 실행 — ＋ 옆에 이름표(시각적 툴팁)를 붙인 알약 버튼
      return `<div class="d-fab-wrap d-fab-wrap-direct" id="d-fab" data-fab-tab="${esc(cfg.v)}">
        <button type="button" class="d-fab-btn d-fab-pill" data-act="${esc(cfg.act)}" id="fab-main" aria-label="${esc(cfg.label)}" title="${esc(cfg.label)}"><span class="d-fab-plus" aria-hidden="true">＋</span><span class="d-fab-label">${esc(cfg.label)}</span></button>
      </div>`;
    }
    const lbl = open ? cfg.label + ' 닫기' : cfg.label + ' 열기';
    if (cfg.kind === 'main') {
      // v66 — 타임라인 메인 FAB: 핵심 3개 큰 버튼 + 보조 입력 한 줄
      return `<div class="d-fab-backdrop" id="fab-backdrop" data-act="fab-close"${open ? '' : ' hidden'}></div>
      <div class="d-fab-wrap d-fab-wrap-main${open ? ' open' : ''}" id="d-fab" data-fab-tab="${esc(cfg.v)}">
        <div class="d-fab-menu d-fab-menu-main" id="fab-menu" role="menu" aria-label="${esc(cfg.label)}"${open ? '' : ' hidden'}>
          ${cfg.items.map(it => `<button type="button" class="d-fab-item d-fab-item-main" role="menuitem" data-act="${esc(it.act)}" id="${esc(it.id)}" aria-label="${esc(it.aria)}"><span class="ico" aria-hidden="true">${it.ico}</span><span class="d-fab-item-lab">${esc(it.text)}</span></button>`).join('\n          ')}
          <div class="d-fab-aux" id="fab-aux" role="group" aria-label="보조 입력">
            ${cfg.aux.map(it => `<button type="button" class="d-fab-aux-btn" data-act="${esc(it.act)}" id="${esc(it.id)}" aria-label="${esc(it.aria)}"><span class="ico" aria-hidden="true">${it.ico}</span>${esc(it.text)}</button>`).join('\n            ')}
          </div>
        </div>
        <button type="button" class="d-fab-btn" data-act="fab-toggle" id="fab-main" aria-expanded="${open}" aria-controls="fab-menu" aria-label="${esc(lbl)}" title="${esc(cfg.label)}"><span class="d-fab-plus" aria-hidden="true">＋</span></button>
      </div>`;
    }
    return `<div class="d-fab-backdrop" id="fab-backdrop" data-act="fab-close"${open ? '' : ' hidden'}></div>
      <div class="d-fab-wrap${open ? ' open' : ''}" id="d-fab" data-fab-tab="${esc(cfg.v)}">
        <div class="d-fab-menu" id="fab-menu" role="menu" aria-label="${esc(cfg.label)}"${open ? '' : ' hidden'}>
          ${cfg.items.map(it => `<button type="button" class="d-fab-item" role="menuitem" data-act="${esc(it.act)}" id="${esc(it.id)}"><span class="ico" aria-hidden="true">${it.ico}</span> <span>${esc(it.text)}</span></button>`).join('\n          ')}
        </div>
        <button type="button" class="d-fab-btn" data-act="fab-toggle" id="fab-main" aria-expanded="${open}" aria-controls="fab-menu" aria-label="${esc(lbl)}" title="${esc(cfg.label)}"><span class="d-fab-plus" aria-hidden="true">＋</span></button>
      </div>`;
  }
  function setFabOpen(open) {
    S.fabOpen = !!open;
    const wrap = $('#d-fab'), menu = $('#fab-menu'), back = $('#fab-backdrop'), btn = $('#fab-main');
    const cfg = fabConfig();
    const lbl = cfg ? cfg.label : '기록 작성 메뉴';
    if (wrap) wrap.classList.toggle('open', S.fabOpen);
    if (menu) menu.hidden = !S.fabOpen;
    if (back) back.hidden = !S.fabOpen;
    if (btn) {
      btn.setAttribute('aria-expanded', String(S.fabOpen));
      btn.setAttribute('aria-label', S.fabOpen ? lbl + ' 닫기' : lbl + ' 열기');
    }
  }

  /* ═══════════════ v52 — ⚡ 지금 여기 기록 (타임라인·여행 FAB 메뉴) ═══════════════
     · 오늘 날짜·현재 시각(HH:MM)을 자동으로 채우고, 오늘을 포함하는 진행 중 여행(__trip__)이 있으면
       그 여행의 세부 기록(sub-edit · 날짜=오늘 · 시간=현재 시각), 없으면 일반 기록(mem-edit)으로 연다.
     · 열리자마자 현재 위치 기반 근처 장소 후보 조회(ppLocate)를 바로 시작하고, 서로 전환할 수 있는 배너를 보여 준다. */
  function kstNowHm() {
    const k = new Date(Date.now() + 9 * 3600 * 1000);
    return k.toISOString().slice(11, 16);
  }
  function activeTripToday() {
    const today = todayKST();
    const list = (S.data.trips || []).map(m => ({ m, t: tripParse(m) }))
      .filter(x => TRIP_YMD_RE.test(x.t.start) && x.t.start <= today && today <= (x.t.end || x.t.start) && isTripActive(x.t));
    return list.length ? list[0] : null;
  }
  function quickBannerHTML(form) {
    const q = S.quickDraft; if (!q || !S.modal) return '';
    if (form === 'mem' && S.modal.type !== 'mem-edit') return '';
    if (form === 'sub' && S.modal.type !== 'sub-edit') return '';
    const tr = activeTripToday();
    let sw = '';
    if (form === 'sub') sw = `<button type="button" class="d-quick-switch" data-act="here-switch" data-to="mem" id="here-switch-btn">일반 기록으로 바꾸기</button>`;
    else if (tr) sw = `<button type="button" class="d-quick-switch" data-act="here-switch" data-to="sub" id="here-switch-btn">🧳 「${esc(tr.m.title || '여행')}」 세부 기록으로</button>`;
    return `<div class="d-quick-banner" id="quick-banner" role="status"><span class="d-quick-txt" id="quick-banner-txt">⚡ 지금 여기 기록 · 🗓️ ${esc(q.date)} · 🕒 ${esc(q.time)}${(form === 'sub' && q.tripTitle) ? ` · 🧳 ${esc(q.tripTitle)}` : ''}</span>${sw}</div>`;
  }
  async function openHereNow() {
    if (S.fabOpen) setFabOpen(false);
    const today = todayKST(), hm = kstNowHm();
    const tr = activeTripToday();
    if (tr) {
      S.quickDraft = { date: today, time: hm, tripId: tr.m.id, tripTitle: tr.m.title || '여행', mode: 'sub' };
      openSubEdit({ parentKind: 'trip', parentId: tr.m.id, date: today, time: hm, quick: true });
      ppLocate('sub').catch(() => { });
    } else {
      S.quickDraft = { date: today, time: hm, tripId: '', tripTitle: '', mode: 'mem' };
      openMemoryEdit(null, { start_date: today, title: `지금 여기 · ${hm}`, quick: true });
      ppLocate('mem').catch(() => { });
    }
  }
  async function hereSwitch(to) {
    const q = S.quickDraft; if (!q) return;
    if (to === 'sub') {
      const tr = activeTripToday();
      if (!tr) { toast('오늘 포함된 진행 중 여행이 없어요', true); return; }
      closeDraftCleanup();
      S.quickDraft = Object.assign({}, q, { mode: 'sub', tripId: tr.m.id, tripTitle: tr.m.title || '여행' });
      openSubEdit({ parentKind: 'trip', parentId: tr.m.id, date: q.date, time: q.time, quick: true });
      ppLocate('sub').catch(() => { });
    } else {
      cleanupSubDraft();
      S.quickDraft = Object.assign({}, q, { mode: 'mem' });
      openMemoryEdit(null, { start_date: q.date, title: `지금 여기 · ${q.time}`, quick: true });
      ppLocate('mem').catch(() => { });
    }
  }

  function shellHTML() {
    const topNav = NAV_ITEMS.map(it => { const on = navIsOn(it.v); return `<button type="button" class="${on ? 'on' : ''}" data-act="mem-view" data-val="${it.v}" id="mem-view-${it.v}" aria-pressed="${on}">${it.label}</button>`; }).join('');
    const bottomNav = NAV_ITEMS.map(it => { const on = navIsOn(it.v); return `<button type="button" class="d-bottom-btn${on ? ' on' : ''}" data-act="mem-view" data-val="${it.v}" id="bnav-${it.v}"${on ? ' aria-current="page"' : ''}><span class="ico" aria-hidden="true">${it.icon}</span><span>${it.label}</span></button>`; }).join('');
    const unread = notifUnreadCount();
    const who = S.activeUserKey ? `<span class="d-user-chip" id="d-user-chip" title="기록할 사용자로 선택됨 · ⚙️ 설정에서 변경">👤 ${esc(myDisplayName())}</span>` : '';
    // v35 — 사진·카메라 숨은 파일 input 을 셸로 올려 어느 탭에서도 FAB 메뉴(기록 추가·찍어서·사진으로)가 동작하게 한다
    // 📷 사진으로 등록하기: accept 없음(안드로이드 Chrome Photo Picker 의 EXIF GPS 제거 회피) · 이미지 여부는 JS(isImageFile)에서 검증
    const exifInput = `<input type="file" id="mem-photo-exif-input" class="d-exif-input" multiple data-change="photo-exif" tabindex="-1" aria-hidden="true">`;
    const cameraInput = `<input type="file" id="mem-photo-camera-input" class="d-exif-input" accept="image/*" capture="environment" data-change="photo-camera" tabindex="-1" aria-hidden="true">`;
    return `<div class="d-wrap">
      <header class="d-top">
        <div class="d-top-in">
          <button type="button" class="d-brand" data-act="home" id="brand-home-btn" aria-label="우리, 기록 — 첫 화면으로 이동"><span class="logo">💑</span><span>우리, 기록</span></button>
          <nav class="d-nav d-viewtoggle" aria-label="화면 전환">${topNav}</nav>
          <div class="d-top-right">
            ${who}
            <button type="button" class="d-bell d-gsearch-btn" data-act="gsearch-open" id="global-search-btn" aria-label="앱 전체 통합 검색" title="전체 검색 (기록·맛집·여행·세부 기록)"><span class="d-bell-ico" aria-hidden="true">🔍</span></button>
            <button type="button" class="d-theme-quick" data-act="theme-quick" id="theme-quick-btn" aria-label="화면 테마 빠른 전환 (${themeResolved() === 'dark' ? '다크 → 라이트' : '라이트 → 다크'})" title="화면 테마: ${esc(themeLabel(themePref()))}"><span class="d-theme-quick-ico" id="theme-quick-ico" aria-hidden="true">${themeQuickIcon()}</span></button>
            <button type="button" class="d-bell" data-act="notif-open" id="d-bell-btn" aria-label="알림함, 안 읽은 알림 ${unread}개">
              <span class="d-bell-ico" aria-hidden="true">🔔</span>
              <span class="d-bell-badge" id="d-bell-badge"${unread ? '' : ' hidden'}>${unread > 99 ? '99+' : unread}</span>
            </button>
            <button class="btn btn-sm btn-ghost" data-act="logout" id="logout-btn">나가기</button>
          </div>
        </div>
      </header>
      <main class="d-main" id="view"></main>
      <nav class="d-bottom" aria-label="화면 전환">${bottomNav}</nav>
      ${fabHTML()}
      ${exifInput}${cameraInput}
    </div>`;
  }

  /* ═══════════════ memories tab ═══════════════ */
  function tagEmoji(tag) {
    const t = String(tag || '');
    if (t.includes('여행')) return '🧳';
    if (t.includes('데이트')) return '💕';
    if (t.includes('기념일') || t.includes('생일')) return '🎂';
    if (t.includes('맛집') || t.includes('맛')) return '🍽️';
    if (t.includes('카페')) return '☕';
    return '📸';
  }

  function rangeLabel(m) {
    const s = m.start_date, e = m.end_date;
    if (!s && !e) return m.created_at ? fullDateLabel(dateKey(m.created_at)) + ' 기록' : '';
    if (s && (!e || e === s)) return fullDateLabel(s);
    if (s && e) {
      const nights = Math.round((Date.parse(e + 'T00:00:00+09:00') - Date.parse(s + 'T00:00:00+09:00')) / 86400000);
      const sameYear = s.slice(0, 4) === e.slice(0, 4);
      const a = sameYear ? shortDate(s) : fullDateLabel(s);
      const b = sameYear ? shortDate(e) : fullDateLabel(e);
      return `${a} ~ ${b}${nights > 0 ? ` · ${nights}박 ${nights + 1}일` : ''}`;
    }
    return fullDateLabel(s || e);
  }

  function filterActive() { return !!(String(S.memQuery || '').trim() || S.memYear !== 'all' || S.memMonth !== 'all' || S.memAuthor !== 'all' || S.memTag !== 'all' || (S.tlType && S.tlType !== 'all') || S.tlPlaceGroup); }

  function filteredMemories() {
    let list = S.data.memories.slice();
    if (S.memYear !== 'all') list = list.filter(m => memoryYear(m) === S.memYear);
    if (S.memMonth !== 'all') list = list.filter(m => (memoryDate(m) || '').slice(0, 7) === S.memMonth);
    if (S.memAuthor !== 'all') list = list.filter(m => String(m.author_label || '').trim() === S.memAuthor);
    if (S.memTag !== 'all') list = list.filter(m => (m.tag || '') === S.memTag);
    const q = String(S.memQuery || '').trim().toLowerCase();
    if (q) {
      list = list.filter(m => [m.title, memMemoText(m), m.location, m.sido, m.sigungu, m.tag, m.author_label]
        .filter(Boolean).join(' ').toLowerCase().includes(q));
    }
    if (S.tlPlaceGroup) list = list.filter(m => placeGroupKey(m) === S.tlPlaceGroup);
    list.sort(byDateDesc);
    return list;
  }

  /* 🍽️ 맛집 기록(tag='__place__')도 타임라인에 함께 노출 (v32)
     · 일반 기록·전국 지도 방문 수·통계(S.data.memories)는 그대로 두고, 타임라인 렌더링 목록(timelineItems)에서만 합친다.
     · 검색어·연도·작성자·태그·월 필터는 맛집 기록에도 동일하게 적용한다. */
  function timelineFilterYears() {
    const ys = new Set(S.data.memories.map(memoryYear).filter(Boolean));
    (S.data.places || []).forEach(pl => { const y = memoryYear(pl); if (y) ys.add(y); });
    (S.data.trips || []).forEach(tr => { const y = memoryYear(tr); if (y) ys.add(y); }); // v64 — 여행 묶음 카드 연도
    return [...ys].sort().reverse();
  }
  function timelineFilterAuthors() {
    const set = new Set();
    S.data.memories.concat(S.data.places || [], S.data.trips || []).forEach(m => { const a = String(m.author_label || '').trim(); if (a) set.add(a); });
    return [...set];
  }
  function filteredPlacesForTimeline() {
    let list = (S.data.places || []).slice();
    if (S.memYear !== 'all') list = list.filter(m => memoryYear(m) === S.memYear);
    if (S.memMonth !== 'all') list = list.filter(m => (memoryDate(m) || '').slice(0, 7) === S.memMonth);
    if (S.memAuthor !== 'all') list = list.filter(m => String(m.author_label || '').trim() === S.memAuthor);
    if (S.memTag !== 'all') list = list.filter(m => (m.tag || '') === S.memTag);
    const q = String(S.memQuery || '').trim().toLowerCase();
    if (q) {
      list = list.filter(m => {
        const p = placeParse(m);
        return [m.title, p.memo, p.address, m.location, m.sido, m.sigungu, m.tag, m.author_label, placeCatLabel(p.cat), PLACE_STATUS[p.status], PLACE_REVISIT[p.revisit], Object.values(PLACE_RATE_REVISIT).join(' ')]
          .filter(Boolean).join(' ').toLowerCase().includes(q);
      });
    }
    if (S.tlPlaceGroup) list = list.filter(m => placeGroupKey(m) === S.tlPlaceGroup);
    return list;
  }
  /* ═══════════════ 🧳 v64 — 타임라인 접이식 여행 묶음 카드 (__trip__)
     · __trip__ 도 시작일(start_date) 순으로 타임라인에 함께 노출한다(카드 .d-tl-trip · 선택 모드 체크박스 대상 아님).
     · 유효한(__trip__ 이 살아 있는) 여행에 tripId 로 명시 연결된 맛집·기록은 검색·필터 중이 아닐 때
       바깥 타임라인에서 숨기고, 여행 묶음 카드 안(DAY 칩·기간 외 칩 펼침)에서만 보여 준다.
       → 통합 검색 · 검색어 · 필터 · 맛집 탭 · 지도 · 통계 · 홈 한 줄 통계 · 캘린더는 S.data 원본을 그대로 쓴다(누락 0).
     · 여행이 휴지통으로 가면 S.data.trips 에서 빠지므로 연결 항목이 자동으로 바깥 타임라인에 복귀한다.
     · DB 스키마·RPC 무변경: 기존 tripId·start_date·end_date·photos 만 읽는다. */
  function linkedTripRecordOf(m) {
    const meta = itemTripMeta(m);
    if (!meta.tripId) return null;
    return (S.data.trips || []).find(x => x.id === meta.tripId) || null;
  }
  function timelineHiddenLinkKeys() {
    const set = new Set();
    if (filterActive()) return set; // 검색·필터 중에는 기존처럼 바깥 타임라인에도 그대로 노출
    for (const m of (S.data.places || [])) if (linkedTripRecordOf(m)) set.add('place|' + m.id);
    for (const m of (S.data.memories || [])) if (linkedTripRecordOf(m)) set.add('mem|' + m.id);
    return set;
  }
  function timelineItems() { // 일반 기록·맛집(바깥 타임라인 카드 · 선택 모드 '보이는 카드' 기준)
    const hide = timelineHiddenLinkKeys();
    const list = filteredMemories().filter(m => !hide.has('mem|' + m.id))
      .concat(filteredPlacesForTimeline().filter(m => !hide.has('place|' + m.id)));
    list.sort(byDateDesc);
    return list;
  }
  function filteredTripsForTimeline() {
    let list = (S.data.trips || []).slice();
    if (S.memYear !== 'all') list = list.filter(m => memoryYear(m) === S.memYear);
    if (S.memMonth !== 'all') list = list.filter(m => (memoryDate(m) || '').slice(0, 7) === S.memMonth);
    if (S.memAuthor !== 'all') list = list.filter(m => String(m.author_label || '').trim() === S.memAuthor);
    if (S.memTag !== 'all') list = list.filter(m => (m.tag || '') === S.memTag);
    const q = String(S.memQuery || '').trim().toLowerCase();
    if (q) {
      list = list.filter(m => {
        const t = tripParse(m);
        return [m.title, t.region, t.note, m.location, m.tag, m.author_label].concat((t.plan || []).map(p => p.text))
          .filter(Boolean).join(' ').toLowerCase().includes(q);
      });
    }
    return list;
  }
  function timelineDisplayItems() { // v64 — 타임라인 카드 순서(일반·맛집 + 여행 묶음 카드) · selVisibleItems 는 timelineItems() 그대로 · v67 유형 필터
    if (S.tlPlaceGroup) { // v72 — 📍 장소별: 그 장소의 기록만(여행 묶음 카드 제외)
      const list = filteredMemories().concat(filteredPlacesForTimeline());
      list.sort(byDateDesc);
      return list;
    }
    const t = S.tlType || 'all';
    if (t === 'all') {
      const list = timelineItems().concat(filteredTripsForTimeline());
      list.sort(byDateDesc);
      return list;
    }
    if (t === '여행') {
      // 여행: 여행 묶음 카드(__trip__) + 여행 태그 일반 기록(isTravelMemory) · 연결 항목 숨김 없이
      const hide = timelineHiddenLinkKeys();
      const mems = filteredMemories().filter(m => !hide.has('mem|' + m.id) && isTravelMemory(m));
      const list = mems.concat(filteredTripsForTimeline());
      list.sort(byDateDesc);
      return list;
    }
    // 일상·맛집·카페·커스텀: 연결된 여행 묶음 안에 있던 항목까지 빠짐없이(filterActive=true → hide 없음) 유형이 맞는 것만
    const list = filteredMemories().concat(filteredPlacesForTimeline()).filter(m => recordTypeOf(m) === t);
    list.sort(byDateDesc);
    return list;
  }

  /* v64 — 날짜 축약 M/D · 여행 묶음 카드용 기간 문구 (예: 12/23 ~ 12/24 · 1박 2일) */
  function tlMdShort(ds) { return TRIP_YMD_RE.test(String(ds || '')) ? `${Number(String(ds).slice(5, 7))}/${Number(String(ds).slice(8, 10))}` : ''; }
  function tlTripRangeShort(t) {
    const s = t.start, e = t.end || t.start;
    if (!TRIP_YMD_RE.test(s)) return '';
    if (e <= s) return tlMdShort(s);
    const nights = diffDaysDs(e, s);
    return `${tlMdShort(s)} ~ ${tlMdShort(e)} · ${nights}박 ${nights + 1}일`;
  }
  /* 이 여행에 tripId 로 '명시 연결'된 맛집·기록만 (날짜 자동 연결은 바깥 타임라인에 그대로 있으므로 제외) */
  function tlTripExplicitLinked(tripRec) {
    const t = tripParse(tripRec);
    return tripLinkedItems(t, tripRec.id).filter(it => it.linkState === 'explicit');
  }
  /* 여행 묶음 카드의 DAY 날짜 목록 · 연결 항목 분류 (기간 안 날짜별 inMap / 기간 외 out) */
  function tlTripGroupData(tripRec) {
    const t = tripParse(tripRec);
    const s = t.start, e = t.end || t.start;
    const linked = tlTripExplicitLinked(tripRec);
    const inMap = new Map(); const out = [];
    for (const it of linked) {
      const ds = String(it.date || '');
      let day = '';
      if (TRIP_YMD_RE.test(s) && TRIP_YMD_RE.test(ds)) {
        if (ds >= s && ds <= e) day = ds;
        else if (it.rangeEnd && it.rangeEnd >= s && ds <= e) day = s;
      }
      if (day) { if (!inMap.has(day)) inMap.set(day, []); inMap.get(day).push(it); }
      else out.push(it);
    }
    const extraDates = [...planSubsFor(tripRec.id).map(x => String(x.s.date || '')), ...staySubsFor(tripRec.id).map(x => stayRowDate(x.s)), ...inMap.keys()].filter(d => TRIP_YMD_RE.test(d));
    const dates = [...new Set([...(subParentDays(tripRec.id).dates || []), ...extraDates])].sort();
    return { t, linked, inMap, out, dates };
  }
  /* 그 날짜에 펼쳐 보여 줄 줄 — trip-view 와 같은 v60/v63 타임라인(timelineEntriesForDate)에서
     tripId 명시 연결 항목만 남긴다(날짜 자동 연결은 바깥 타임라인에 있으므로 중복 0). */
  function tlTripDayEntries(tripRec, ds) {
    return timelineEntriesForDate(tripRec.id, ds).filter(e => !(e.type === 'link' && e.it.linkState !== 'explicit'));
  }
  function tlTripDayCount(tripRec, ds) { return tlTripDayEntries(tripRec, ds).filter(e => e.type !== 'checkout').length; }

  /* 펼침 줄 하나 — 일정·숙소·체크아웃·연결 맛집·기록 공용 (탭 → place-view / mem-view / trip-view) */
  function tlTripRowHTML(tripId, e) {
    if (e.type === 'link') {
      const it = e.it, isPlace = it.kind === 'place';
      const attrs = isPlace
        ? `data-act="place-view" data-id="${esc(it.id)}" data-from="timeline" id="tl-trip-row-place-${esc(it.id)}"`
        : `data-act="mem-open" data-id="${esc(it.id)}" data-from="timeline" id="tl-trip-row-mem-${esc(it.id)}"`;
      return `<button type="button" class="d-tl-row d-tl-row-link${isPlace ? ' is-place' : ' is-mem'}" ${attrs} aria-label="${esc(it.title)} ${isPlace ? '맛집' : '기록'} 상세 보기 · 이 여행에 연결됨">
          <span class="d-tl-row-ico" aria-hidden="true">${it.icon}</span>
          <span class="d-tl-row-body"><b class="d-tl-row-title">${esc(it.title)}</b>${it.sub ? `<small class="d-tl-row-sub">${esc(it.sub)}</small>` : ''}</span>
          <span class="d-tl-row-tag">🔗 ${isPlace ? '맛집' : '기록'}</span>
          <span class="d-tl-row-arr" aria-hidden="true">›</span>
        </button>`;
    }
    if (e.type === 'plan') {
      const s = e.x.s, id = e.x.m.id;
      const time = String(s.time || '');
      const ttl = s.title || e.x.m.title || '일정';
      return `<button type="button" class="d-tl-row d-tl-row-plan" data-act="trip-open" data-id="${esc(tripId)}" id="tl-trip-row-plan-${esc(id)}" aria-label="${esc(ttl)} · 여행 상세에서 보기">
          <span class="d-tl-row-rail${time ? '' : ' untimed'}">${time ? esc(time) : '미정'}</span>
          <span class="d-tl-row-ico" aria-hidden="true">${subKindIcon(s.kind)}</span>
          <span class="d-tl-row-body"><b class="d-tl-row-title">${esc(ttl)}</b>${s.place ? `<small class="d-tl-row-sub">${esc(s.place)}</small>` : ''}</span>
          <span class="d-tl-row-arr" aria-hidden="true">›</span>
        </button>`;
    }
    if (e.type === 'stay') {
      const s = e.x.s, id = e.x.m.id, ti = stayTypeInfo(s.stayType);
      const inTxt = s.checkIn ? stayWhenText(s.checkIn) : '';
      return `<button type="button" class="d-tl-row d-tl-row-stay" data-act="trip-open" data-id="${esc(tripId)}" id="tl-trip-row-stay-${esc(id)}" aria-label="${esc(s.title || '숙소')} · 여행 상세에서 보기">
          <span class="d-tl-row-ico" aria-hidden="true">${ti.icon}</span>
          <span class="d-tl-row-body"><b class="d-tl-row-title">${esc(s.title || '숙소')}</b><small class="d-tl-row-sub">${esc(ti.label)}${inTxt ? ` · 체크인 ${esc(inTxt)}` : ''}</small></span>
          <span class="d-tl-row-arr" aria-hidden="true">›</span>
        </button>`;
    }
    if (e.type === 'checkout') {
      const s = e.x.s, id = e.x.m.id, ti = stayTypeInfo(s.stayType);
      const tm = stayTimeOf(s.checkOut) || '';
      return `<button type="button" class="d-tl-row d-tl-row-checkout" data-act="trip-open" data-id="${esc(tripId)}" id="tl-trip-row-checkout-${esc(id)}" aria-label="${esc(s.title || '숙소')} 체크아웃 · 여행 상세에서 보기">
          <span class="d-tl-row-rail${tm ? '' : ' untimed'}">${tm ? esc(tm) : '아웃'}</span>
          <span class="d-tl-row-ico" aria-hidden="true">${ti.icon}</span>
          <span class="d-tl-row-body"><b class="d-tl-row-title">${esc(s.title || '숙소')} 체크아웃</b></span>
          <span class="d-tl-row-arr" aria-hidden="true">›</span>
        </button>`;
    }
    if (e.type === 'planText') {
      const ln = e.ln;
      return `<button type="button" class="d-tl-row d-tl-row-legacy" data-act="trip-open" data-id="${esc(tripId)}" id="${esc(e.id)}" aria-label="${esc(ln.text)} · 여행 상세에서 보기">
          <span class="d-tl-row-rail${ln.time ? '' : ' untimed'}">${ln.time ? esc(ln.time) : '메모'}</span>
          <span class="d-tl-row-ico" aria-hidden="true">📝</span>
          <span class="d-tl-row-body"><b class="d-tl-row-title">${esc(ln.text)}</b></span>
          <span class="d-tl-row-arr" aria-hidden="true">›</span>
        </button>`;
    }
    return '';
  }
  /* 기간 외 연결 줄 (M/D 날짜 칩 포함) */
  function tlTripOutRowHTML(it) {
    const isPlace = it.kind === 'place';
    const dateTxt = tlMdShort(it.date);
    const attrs = isPlace
      ? `data-act="place-view" data-id="${esc(it.id)}" data-from="timeline" id="tl-trip-row-place-${esc(it.id)}"`
      : `data-act="mem-open" data-id="${esc(it.id)}" data-from="timeline" id="tl-trip-row-mem-${esc(it.id)}"`;
    return `<button type="button" class="d-tl-row d-tl-row-link${isPlace ? ' is-place' : ' is-mem'}" ${attrs} aria-label="${esc(it.title)} ${isPlace ? '맛집' : '기록'} 상세 보기 · 기간 외 연결">
        <span class="d-tl-row-ico" aria-hidden="true">${it.icon}</span>
        <span class="d-tl-row-body"><b class="d-tl-row-title">${esc(it.title)}</b>${it.sub ? `<small class="d-tl-row-sub">${esc(it.sub)}</small>` : ''}</span>
        ${dateTxt ? `<span class="d-tl-row-date">${esc(dateTxt)}</span>` : ''}
        <span class="d-tl-row-arr" aria-hidden="true">›</span>
      </button>`;
  }

  /* 🧳 타임라인 여행 묶음 카드 (v64) — 기본 접힘 · DAY/기간 외 칩을 누르면 그 자리에서 펼침(S.tlTripOpen 유지) */
  function tripGroupCardHTML(m) {
    const id = m.id;
    const t = tripParse(m);
    const g = tlTripGroupData(m);
    const photos = m.photos || [];
    const rangeTxt = tlTripRangeShort(t);
    const regionTxt = String(t.region || '').trim();
    const title = m.title || '여행';
    const authorHtml = m.author_label ? `<span class="chip author d-tl-trip-author">✍️ ${esc(shownAuthor(m.author_label))}</span>` : '';
    const pinHtml = t.pin ? `<span class="d-tl-trip-star" id="tl-trip-star-${esc(id)}" aria-label="즐겨찾기 고정" title="즐겨찾기 고정">⭐</span>` : '';
    const photoCnt = photos.length ? `<span class="d-tl-trip-photocnt" id="tl-trip-photocnt-${esc(id)}">📷 ${photos.length}</span>` : '';
    /* v69 — ⭐ 대표 사진(cover_id)을 사진 줄 맨 앞에 우선 노출 */
    const coverId = tripCoverPhotoId(m, t);
    const orderedPhotos = coverId ? photos.slice().sort((a, b) => (a.id === coverId ? -1 : 0) - (b.id === coverId ? -1 : 0)) : photos;
    const photosHtml = photos.length ? `<div class="d-tl-trip-photos" id="tl-trip-photos-${esc(id)}" role="group" aria-label="${esc(title)} 사진 ${photos.length}장">
        ${orderedPhotos.map((ph, i) => { const isCover = !!t.coverId && t.coverId === ph.id; return `<button type="button" class="d-tl-trip-photo${isCover ? ' is-cover' : ''}" data-act="trip-open" data-id="${esc(id)}" id="tl-trip-photo-${esc(id)}-${i}" aria-label="${esc(title)} 사진 ${i + 1}${isCover ? ' 대표 사진' : ''} · 여행 상세 보기"><img data-photo="${esc(ph.id)}" data-thumb="1" alt="${esc(title)} 사진 ${i + 1}" loading="lazy" decoding="async">${isCover ? `<span class="d-tl-trip-covermark" aria-hidden="true">⭐</span>` : ''}</button>`; }).join('')}
      </div>` : '';
    const open = S.tlTripOpen || {};
    const chips = []; const panels = [];
    g.dates.forEach((ds, i) => {
      const key = 'd:' + ds;
      const isOpen = !!open[id + '|' + key];
      const lbl = subDayLabel(t.start, ds);
      const head = /^DAY /.test(lbl) ? `${lbl} · ${tlMdShort(ds)}` : lbl;
      const cnt = tlTripDayCount(m, ds);
      const pid = `tl-trip-panel-${id}-${ds}`;
      chips.push(`<button type="button" class="d-tl-daychip${isOpen ? ' on' : ''}" data-act="tl-trip-day" data-trip-id="${esc(id)}" data-key="${esc(key)}" id="tl-trip-day-${esc(id)}-${i}" aria-expanded="${isOpen}" aria-controls="${esc(pid)}"><b class="d-tl-daylbl">${esc(head)}</b>${cnt ? ` <span class="d-tl-daycnt">(${cnt}곳)</span>` : ''} <span class="d-tl-dayarr" aria-hidden="true">▾</span></button>`);
      if (isOpen) {
        const rows = tlTripDayEntries(m, ds).map(e => tlTripRowHTML(id, e)).join('');
        panels.push(`<div class="d-tl-trip-panel" id="${esc(pid)}" data-key="${esc(key)}" role="region" aria-label="${esc(lbl)} 미리보기">
            ${rows ? `<div class="d-tl-trip-rows">${rows}</div>` : `<div class="d-tl-trip-empty" id="tl-trip-empty-${esc(id)}-${esc(ds)}">이 날은 아직 일정이 없어요</div>`}
          </div>`);
      }
    });
    if (g.out.length) {
      const key = 'out';
      const isOpen = !!open[id + '|' + key];
      const pid = `tl-trip-panel-${id}-out`;
      chips.push(`<button type="button" class="d-tl-daychip d-tl-outchip${isOpen ? ' on' : ''}" data-act="tl-trip-day" data-trip-id="${esc(id)}" data-key="${key}" id="tl-trip-day-${esc(id)}-out" aria-expanded="${isOpen}" aria-controls="${esc(pid)}"><b class="d-tl-daylbl">📌 기간 외</b> <span class="d-tl-daycnt">(${g.out.length})</span> <span class="d-tl-dayarr" aria-hidden="true">▾</span></button>`);
      if (isOpen) {
        const rows = g.out.map(it => tlTripOutRowHTML(it)).join('');
        panels.push(`<div class="d-tl-trip-panel" id="${esc(pid)}" data-key="${key}" role="region" aria-label="기간 외 연결 미리보기"><div class="d-tl-trip-rows">${rows}</div></div>`);
      }
    }
    const daysHtml = chips.length ? `<div class="d-tl-trip-days" id="tl-trip-days-${esc(id)}" role="group" aria-label="${esc(title)} DAY별 미리보기">${chips.join('')}</div>${panels.join('')}` : '';
    return `<section class="d-tl-trip" id="tl-trip-${esc(id)}" data-trip-id="${esc(id)}" aria-label="${esc(title)} 여행 묶음">
        <button type="button" class="d-tl-trip-head" data-act="trip-open" data-id="${esc(id)}" id="tl-trip-head-${esc(id)}" aria-label="${esc(title)} 여행 상세 보기">
          <span class="d-tl-trip-badges"><span class="d-tl-trip-badge">🧳 여행</span>${authorHtml}${pinHtml}<span class="d-tl-trip-sp"></span>${photoCnt}</span>
          <span class="d-tl-trip-title" id="tl-trip-title-${esc(id)}">${esc(title)}</span>
          ${rangeTxt ? `<span class="d-tl-trip-meta" id="tl-trip-meta-${esc(id)}">${esc(rangeTxt)}${regionTxt ? ` · 📍 ${esc(regionTxt)}` : ''}</span>` : ''}
        </button>
        ${photosHtml}
        ${daysHtml}
      </section>`;
  }

  /* v67 — 타임라인 유형별 모아보기 칩: 전체 · 일상 · 맛집 · 카페 · 여행 (+ 저장된 커스텀 유형) — 얇은 가로 스크롤 한 줄 */
  function timelineTypeChipsHTML() {
    const cur = S.tlType || 'all';
    const base = [
      { v: 'all', label: '전체', icon: '', key: 'all' },
      { v: '일상', label: '일상', icon: '📸', key: 'daily' },
      { v: '맛집', label: '맛집', icon: '🍽️', key: 'food' },
      { v: '카페', label: '카페', icon: '☕', key: 'cafe' },
      { v: '여행', label: '여행', icon: '🧳', key: 'trip' },
    ];
    const cust = customCatsLoad().map(c => c.name).filter(n => !base.some(b => b.v === n));
    const chips = base.map(c => `<button type="button" class="d-typechip${cur === c.v ? ' on' : ''}" data-act="tl-type" data-val="${esc(c.v)}" id="tl-type-${esc(c.key)}" aria-pressed="${cur === c.v}">${c.icon ? `<span class="ico" aria-hidden="true">${c.icon}</span>` : ''}${esc(c.label)}</button>`);
    cust.forEach(n => chips.push(`<button type="button" class="d-typechip d-typechip-custom${cur === n ? ' on' : ''}" data-act="tl-type" data-val="${esc(n)}" aria-pressed="${cur === n}"><span class="ico" aria-hidden="true">🏷️</span>${esc(n)}</button>`));
    const placeBtn = `<button type="button" class="d-typechip d-typechip-places" data-act="places-open" id="tl-places-btn" aria-label="장소별로 모아보기"><span class="ico" aria-hidden="true">📍</span>장소별</button>`;
    return `<div class="d-typechips" id="tl-type-chips" role="group" aria-label="유형별 모아보기">${placeBtn}${chips.join('')}</div>`;
  }

  function filterStatusHTML(list) {
    if (!filterActive()) return '';
    const typeChip = (S.tlType && S.tlType !== 'all') ? `<span class="d-filter-mchip" id="mem-filter-type">🏷️ ${esc(S.tlType)}</span>` : '';
    const grp = S.tlPlaceGroup ? placeGroupsAll().find(g => g.key === S.tlPlaceGroup) : null;
    const placeChip = S.tlPlaceGroup ? `<span class="d-filter-mchip" id="mem-filter-place">📍 ${esc(grp ? grp.name : '장소')}</span>` : '';
    return `<div class="d-filter-status" id="mem-filter-status"><span>조건에 맞는 기록 <b>${list.length}</b>개${placeChip}${typeChip}${S.memMonth !== 'all' ? ` <span class="d-filter-mchip" id="mem-filter-month">📅 ${esc(monthLabel(S.memMonth))}</span>` : ''}</span><button type="button" class="d-filter-reset" data-act="filter-reset" id="mem-filter-reset">필터 초기화</button></div>`;
  }

  /* v35 — 타임라인 필터 기본 숨김(접힘): 연도·작성자·태그(·월) 드롭다운은 ‘필터 열기’를 눌러야 보인다.
     선택된 필터가 있으면 버튼에 활성 배지(예: 필터 1) + 초기화 버튼을 함께 보여 준다. */
  function filterSelectCount() {
    let n = 0;
    if (S.memYear !== 'all') n++;
    if (S.memMonth !== 'all') n++;
    if (S.memAuthor !== 'all') n++;
    if (S.memTag !== 'all') n++;
    if (S.tlType && S.tlType !== 'all') n++;
    return n;
  }

  /* v56 — 타임라인 상단: 제목·검색·필터·선택을 누르기 좋은 1줄 슬림 툴바로 통일(390px 줄바꿈·가로 넘침 0)
     필터를 열면 연도·작성자·태그 드롭다운이 같은 카드 아래에 펼쳐진다. */
  function buildFilterHTML() {
    const years = timelineFilterYears();
    const authors = timelineFilterAuthors();
    const tags = memoryTags();
    const q = S.memQuery || '';
    const cnt = filterSelectCount();
    const open = !!S.filterOpen;
    const badge = cnt ? `<b class="d-filter-badge" id="mem-filter-badge">${cnt}</b>` : '';
    return `<section class="card d-slimbar" id="mem-filter">
        <div class="d-slimrow">
          <h2 class="d-slim-title d-slim-title-tl">타임라인</h2>
          <div class="d-search">
            <input id="mem-search" type="search" data-input="mem-search" placeholder="기록 검색" value="${esc(q)}" autocomplete="off" aria-label="기록 검색">
            <button type="button" class="d-search-clear" data-act="search-clear" id="mem-search-clear" aria-label="검색어 지우기"${q ? '' : ' hidden'}>✕</button>
          </div>
          <button type="button" class="d-slim-btn${cnt ? ' has' : ''}${open ? ' open' : ''}" data-act="filter-toggle" id="mem-filter-toggle" aria-expanded="${open}" aria-controls="mem-filter-selects" aria-label="${open ? '필터 닫기' : (cnt ? `필터 열기 · 선택된 필터 ${cnt}개` : '필터 열기')}" title="필터"><span class="ico" aria-hidden="true">⚙️</span><span class="d-slim-btn-txt">필터</span>${badge}</button>
          ${selToggleBtnHTML('mem-select-toggle')}
        </div>
        <div class="d-filter-selects" id="mem-filter-selects" role="group" aria-label="기록 필터"${open ? '' : ' hidden'}>
          <select class="select" data-change="mem-year" id="mem-year-sel" aria-label="연도 필터">
            <option value="all" ${S.memYear === 'all' ? 'selected' : ''}>전체 연도</option>
            ${years.map(y => `<option value="${esc(y)}" ${S.memYear === y ? 'selected' : ''}>${esc(y)}년</option>`).join('')}
          </select>
          <select class="select" data-change="mem-author" id="mem-author-sel" aria-label="작성자 필터">
            <option value="all" ${S.memAuthor === 'all' ? 'selected' : ''}>전체 작성자</option>
            ${authors.map(a => `<option value="${esc(a)}" ${S.memAuthor === a ? 'selected' : ''}>✍️ ${esc(a)}</option>`).join('')}
          </select>
          <select class="select" data-change="mem-tag" id="mem-tag-sel" aria-label="태그 필터">
            <option value="all" ${S.memTag === 'all' ? 'selected' : ''}>전체 태그</option>
            ${tags.map(t => `<option value="${esc(t)}" ${S.memTag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
          </select>
        </div>
        <div class="d-slim-status" id="mem-filter-status-wrap">${filterStatusHTML(timelineItems())}</div>
      </section>`;
  }

  function memoryCardHTML(m) {
    const photos = m.photos || [];
    const first = photos.length ? photos[0].id : null;
    const isTravel = isTravelMemory(m);
    /* v67 — 통합 기록 공통 칩: 유형(일상/맛집/카페/커스텀) · 별점 · 한줄평 · 재방문 */
    const x = memExtra(m);
    const xi = recCatInfo(x.cat);
    const showCat = !isTravel || (x.cat && x.cat !== '여행' && x.cat !== '일상');
    // v46: 작성자 배지(✍️)는 날짜 왼쪽 같은 줄로 이동 — 1줄 칩 줄에는 태그 등 다른 칩만 남기고, 없으면 칩 줄 자체를 그리지 않는다(빈 줄 방지)
    // v57: 여행 기록 자체(isTravelMemory)에는 tag 가 비어 있어도 🧳 여행 배지를 붙인다. 여행 태그 중복은 하나로 합침.
    const chips = [
      isTravel ? travelSelfBadgeHTML(m, 'card-travel-' + m.id) : '',
      (showCat && x.cat && x.cat !== '일상') ? `<span class="chip cat d-card-cat" id="card-cat-${esc(m.id)}">${xi.icon} ${esc(xi.label)}</span>` : '',
      memTagBadgeAllowed(m) ? `<span class="chip tag">${esc(m.tag)}</span>` : '',
    ].filter(Boolean).join('');
    const authorHtml = m.author_label ? `<span class="chip author d-card-author">✍️ ${esc(shownAuthor(m.author_label))}</span>` : '';
    const dateTxt = rangeLabel(m);
    // v46: 진짜 일반 기록이 다른 여행에 연결된 경우의 여행 배지 — v57부터 모바일에서도 숨기지 않는다
    const tripBadge = isTravel ? '' : tripBadgeHTML(m, 'card-trip');
    // v53 — ☑️ 선택 모드: 카드 왼쪽에 체크박스를 띄우고, 탭하면 상세 대신 선택/해제
    const selOn = !!S.selMode && selHas('mem', m.id);
    const cardAttrs = S.selMode
      ? `role="checkbox" tabindex="0" aria-checked="${selOn}" data-act="sel-toggle" data-kind="mem" data-id="${m.id}" aria-label="${esc(m.title)} ${selOn ? '선택 해제' : '선택'}"`
      : `role="button" tabindex="0" data-act="mem-open" data-id="${m.id}" aria-label="${esc(m.title)} 상세 보기"`;
    const ratingHtml = x.rating ? `<span class="d-place-stars d-card-stars" id="card-stars-${esc(m.id)}" aria-label="별점 ${x.rating}점">${starsText(x.rating)} <b>${x.rating}</b></span>` : '';
    const revisitHtml = x.revisit ? `<span class="d-place-badge revisit${x.revisit === 'yes' ? ' yes' : ''}" id="card-revisit-${esc(m.id)}">${x.revisit === 'yes' ? '⭐ ' : ''}${esc(REC_REVISIT[x.revisit])}</span>` : '';
    const reviewShow = x.review || '';
    const memoShow = memMemoText(m);
    const phIco = isTravel ? '🧳' : ((x.cat && x.cat !== '일상') ? xi.icon : tagEmoji(m.tag));
    // 가로형 컴팩트 카드: 왼쪽 정사각형 썸네일 + 오른쪽 텍스트 (사진 없으면 이모지 플레이스홀더)
    return `<div class="d-card d-card-row${selOn ? ' sel-on' : ''}" ${cardAttrs} data-rec-type="${esc(recordTypeOf(m))}">
      ${S.selMode ? `<span class="d-selbox${selOn ? ' on' : ''}" aria-hidden="true">${selOn ? '✓' : ''}</span>` : ''}
      <div class="d-cover${first ? '' : ' is-empty'}">
        ${first ? `<img data-photo="${first}" data-thumb="1" alt="${esc(m.title)} 사진" loading="lazy" decoding="async">` : `<span class="ph">${phIco}</span>`}
        ${photos.length > 1 ? `<span class="cnt">📷 ${photos.length}</span>` : ''}
      </div>
      <div class="d-card-body">
        <div class="d-card-top">
          ${chips ? `<div class="d-card-chips">${chips}</div>` : ''}
          <div class="d-card-title">${esc(m.title)}</div>
        </div>
        ${(authorHtml || dateTxt || tripBadge) ? `<div class="d-card-meta">${authorHtml}${dateTxt ? `<span class="d-card-meta-date">${esc(dateTxt)}</span>` : ''}${tripBadge}</div>` : ''}
        ${regionLine(m) ? `<div class="d-card-loc">📍 ${esc(regionLine(m))}</div>` : ''}
        ${reviewShow ? `<div class="d-card-memo d-card-review" id="card-review-${esc(m.id)}">${esc(reviewShow)}</div>` : ''}
        ${(memoShow && memoShow !== reviewShow) ? `<div class="d-card-memo">${esc(memoShow)}</div>` : ''}
        <div class="d-card-social">
          <button type="button" class="d-heart-pill${isLikedByMe(m.id) ? ' on' : ''}" data-act="heart-toggle" data-id="${m.id}" aria-pressed="${isLikedByMe(m.id)}" aria-label="하트 ${heartsFor(m.id).length}개">♥ ${heartsFor(m.id).length}</button>
          ${commentCountFor(m.id) ? `<span class="d-cm-pill">💬 ${commentCountFor(m.id)}</span>` : ''}
          ${revisitHtml}${ratingHtml}
        </div>
      </div>
    </div>`;
  }

  function timelineHTML(list) {
    if (!list.length) {
      return `<div class="card"><div class="empty" style="padding:36px 16px"><span class="big">🔎</span>조건에 맞는 기록이 없어요</div></div>`;
    }
    const cardOf = m => isTrip(m) ? tripGroupCardHTML(m) : (isPlace(m) ? placeTimelineCardHTML(m) : memoryCardHTML(m));
    // v50 — ⭐ 즐겨찾기(고정) 항목은 맨 위 「⭐ 고정」 구분으로 모아 보여 주고, 나머지는 월별로 묶는다
    const pinned = list.filter(isPinnedRecord);
    const rest = pinned.length ? list.filter(m => !isPinnedRecord(m)) : list;
    let out = '';
    if (pinned.length) {
      out += `<div class="d-month d-month-pin" id="mem-month-pin"><span>⭐ 고정</span><small>${pinned.length}개</small></div>` + pinned.map(cardOf).join('');
    }
    const groups = new Map();
    for (const m of rest) {
      const ym = (memoryDate(m) || '').slice(0, 7) || 'unknown';
      if (!groups.has(ym)) groups.set(ym, []);
      groups.get(ym).push(m);
    }
    out += [...groups.entries()].map(([ym, arr]) => {
      return `<div class="d-month" id="mem-month-${esc(ym)}"><span>${ym === 'unknown' ? '날짜 미정' : monthLabel(ym)}</span><small>${arr.length}개</small></div>` + arr.map(cardOf).join('');
    }).join('');
    return out;
  }

  /* ═══════════════ 대한민국 시·도 / 시·군·구 색칠 지도 (로컬 SVG 번들) ═══════════════ */
  const KOREA = window.KOREA_MAP_DATA || { meta: { viewBox: [0, 0, 880, 950] }, sido: [], detail: {} };
  const SIDO_LIST = KOREA.sido || [];
  const SIDO_NAMES = SIDO_LIST.map(s => s.name);
  const SIDO_BY_NAME = Object.fromEntries(SIDO_LIST.map(s => [s.name, s]));
  const SIDO_SET = new Set(SIDO_NAMES);
  const OVERSEAS = '해외';
  /* 전국 지도 라벨 위치(지도 단위) — 작은 시·도는 지시선으로 연결해 겹치지 않게 배치 */
  const SIDO_LABEL_POS = { // 2026 시·도 코드(전남광주통합특별시 포함 16개)
    '11': [338, 148], '26': [640, 592], '27': [552, 452], '28': [190, 165], '12': [305, 640], '30': [330, 412], '31': [648, 512],
    '36': [310, 342], '41': [400, 232], '51': [530, 120], '43': [455, 298], '44': [232, 326], '52': [350, 468],
    '47': [605, 330], '48': [478, 585], '50': [274, 862],
  };

  function sidoDetail(name) { const s = SIDO_BY_NAME[name]; return s ? KOREA.detail[s.code] : null; }
  function sigunguNamesOf(sidoName) { const d = sidoDetail(sidoName); return d ? d.sigungu.map(g => g.name) : []; }

  /* ═══════════════ 로컬 EXIF 위치 역지오코딩 — korea-map-data.js SVG 경로 point-in-polygon ═══════════════
     · work_ledger/tools/build_korea_map.py 와 100% 동일한 등거리 원통 투영식으로 위도·경도를 SVG 좌표로 변환
     · inset(옹진군·울릉군·제주시 추자도)은 변환된 미니 지도 경로라서, 같은 원자료·같은 투영식으로 만든
       본 지도 좌표계 보충 폴리곤(KOREA_INSET_GEO)을 함께 사용한다
     · 모든 판별은 브라우저 안에서만 수행한다(좌표를 외부 서버로 보내지 않음) */
  const GEO_LON0 = 124.5, GEO_LAT0 = 38.7;
  const GEO_COSLAT = Math.cos(36.2 * Math.PI / 180);
  const GEO_K = 1000.0 / ((132.0 - GEO_LON0) * GEO_COSLAT);
  const KOREA_INSET_GEO = {"28":[{"name":"옹진군","path":"M26.7,118.5L25.8,119.0L24.7,118.6L23.7,119.1L22.7,118.8L22.4,119.4L19.7,120.1L18.7,120.8L15.4,119.3L14.6,120.6L14.8,122.1L16.6,123.3L16.3,124.4L18.3,128.4L22.0,128.5L22.9,129.0L24.0,128.6L25.3,129.8L26.5,129.1L27.7,124.9L30.1,123.3L30.8,123.3L30.6,123.9L31.3,123.7L31.7,122.9L30.7,122.5L31.1,121.9L32.1,122.8L32.8,122.6L32.7,122.0L31.1,121.3L30.6,119.3L29.4,118.6L26.7,118.5ZM27.2,140.5L26.9,141.8L25.0,142.8L23.6,145.3L21.6,145.0L23.4,146.4L24.5,146.6L24.5,147.7L23.9,148.4L24.3,149.0L25.0,148.7L24.6,148.3L25.2,147.7L26.3,147.3L26.9,148.0L28.2,147.6L29.4,146.0L28.5,143.7L30.5,141.8L29.1,141.0L27.8,141.2L27.2,140.5ZM21.1,148.9L21.1,149.1L21.5,149.0L21.1,148.9ZM36.3,152.1L32.8,152.7L32.1,152.2L32.2,153.2L31.2,153.5L30.4,155.3L31.7,155.1L32.1,154.4L33.7,153.7L35.3,154.4L35.9,154.1L36.3,152.1ZM152.5,156.9L152.5,157.1L152.7,156.9L152.5,156.9ZM152.6,157.3L152.8,157.6L153.1,157.5L152.6,157.3ZM152.9,158.9L153.3,159.4L153.7,158.9L153.6,158.8L152.9,158.9ZM153.7,162.8L154.2,162.4L153.4,162.5L153.7,162.8ZM158.9,163.6L159.3,164.3L159.4,164.2L158.9,163.6ZM162.0,168.2L160.7,168.3L158.9,169.0L157.8,168.3L157.0,168.5L156.9,169.5L158.0,170.6L157.5,171.4L157.8,173.0L159.0,173.2L160.1,172.1L161.9,173.5L161.7,172.7L160.2,172.0L162.3,169.5L162.0,168.2ZM162.5,174.1L162.1,174.3L162.6,174.4L162.5,174.1ZM157.3,176.5L157.8,175.3L157.4,175.2L157.3,176.5ZM162.5,181.1L162.8,179.4L162.0,179.2L160.8,179.8L162.5,181.1ZM196.4,248.7L196.4,249.5L194.7,250.7L196.8,249.7L197.8,250.3L198.1,249.9L197.6,249.0L196.4,248.7ZM183.8,251.4L183.5,252.0L182.4,252.0L182.6,253.0L184.4,252.7L183.8,251.4ZM186.0,258.0L185.6,258.2L185.6,258.4L185.8,258.5L186.0,258.0ZM186.5,258.0L186.9,259.0L187.1,259.2L187.1,257.8L186.5,258.0ZM188.8,261.6L188.8,260.7L188.6,260.3L188.8,261.6ZM187.6,261.6L187.8,261.2L187.7,260.8L187.6,261.0L187.6,261.6ZM188.5,263.0L188.5,261.3L188.1,262.0L188.5,263.0ZM188.6,264.1L188.4,263.9L188.5,264.3L188.6,264.1ZM201.2,267.6L200.9,267.6L201.2,267.8L201.2,267.6ZM193.6,266.1L192.3,268.1L193.7,269.2L194.1,268.7L193.8,266.8L195.3,267.5L195.6,266.4L193.6,266.1ZM201.4,269.4L201.1,269.7L201.5,269.7L201.4,269.4ZM201.7,270.9L201.6,271.1L202.0,271.0L201.7,270.9ZM197.2,275.3L197.7,275.7L197.9,277.0L198.7,277.0L199.6,277.9L202.0,276.8L199.3,276.4L199.2,274.8L198.2,274.2L197.4,274.4L197.2,275.3ZM235.5,189.6L234.6,188.8L234.4,188.9L234.8,189.9L235.5,189.6ZM236.0,190.2L235.3,190.7L236.9,191.0L236.0,190.2ZM235.2,227.0L235.9,226.5L236.0,226.1L235.2,227.0ZM236.9,228.8L236.4,228.1L236.2,228.1L236.1,228.6L236.9,228.8ZM213.1,234.7L211.2,233.1L210.0,233.1L210.1,233.9L211.4,234.5L211.6,235.3L213.0,235.2L213.1,234.7ZM212.1,237.1L211.8,237.7L212.2,237.4L212.1,237.1ZM213.4,235.8L213.6,237.1L211.9,240.0L212.2,242.9L211.2,244.3L211.9,244.5L212.9,242.9L213.7,242.9L214.0,243.4L213.4,244.2L213.9,244.6L215.0,244.2L215.5,245.2L214.7,245.6L215.6,246.3L218.9,245.5L219.1,246.3L217.7,247.7L218.2,247.7L218.3,248.6L218.8,248.5L219.1,248.0L218.7,247.3L220.3,247.0L221.0,246.3L220.6,246.1L221.0,245.2L219.7,245.1L219.5,244.6L222.2,242.5L220.2,241.4L219.1,241.4L219.4,240.8L218.6,240.7L217.2,239.3L215.9,240.0L215.9,238.3L214.9,238.2L214.6,235.7L213.4,235.8ZM224.9,244.4L224.8,244.6L225.0,244.7L224.9,244.4ZM225.6,244.8L225.3,244.9L225.8,245.2L225.6,244.8ZM222.7,243.0L221.1,243.8L221.5,246.0L222.5,246.0L222.6,246.4L223.6,245.9L224.5,249.0L225.6,246.3L224.3,246.3L222.7,243.0ZM213.8,246.5L213.9,246.9L214.1,246.6L213.8,246.5ZM214.8,248.1L214.9,248.5L215.0,248.2L214.8,248.1ZM228.3,249.0L228.2,249.4L228.7,249.4L228.7,249.3L228.3,249.0ZM215.4,250.1L215.4,250.3L215.6,250.4L215.4,250.1ZM239.8,250.3L239.3,250.5L239.6,250.6L239.8,250.3ZM228.5,250.4L229.3,251.4L231.1,251.3L232.0,251.8L232.0,251.1L233.2,250.7L230.3,249.8L229.6,250.8L229.1,250.4L229.3,249.7L228.8,249.6L228.5,250.4ZM212.4,249.8L211.3,251.4L211.6,252.3L212.5,253.3L214.7,253.6L215.0,252.7L214.4,252.0L215.2,250.7L214.1,251.3L213.4,250.1L212.4,249.8ZM238.5,252.1L238.1,252.4L238.4,252.5L238.5,252.1ZM233.7,251.0L233.7,251.5L232.5,251.8L233.1,252.7L235.4,253.2L236.3,254.5L237.7,254.8L238.0,254.0L236.6,253.6L236.2,251.7L235.6,251.9L234.9,251.0L233.7,251.0ZM236.2,256.1L236.9,257.7L237.1,256.0L236.2,256.1ZM240.0,257.7L240.6,259.1L241.1,259.2L240.9,258.0L240.0,257.7ZM235.8,258.6L235.6,258.9L235.8,258.9L235.8,258.6ZM240.1,259.4L240.1,260.1L240.5,259.5L240.1,259.4ZM236.4,259.9L236.5,260.2L236.6,259.9L236.4,259.9ZM211.4,263.1L208.8,263.4L208.1,264.6L208.1,265.2L208.7,264.8L209.9,265.1L209.8,265.6L208.8,265.5L208.3,266.2L209.1,267.1L210.0,267.1L211.9,265.2L211.4,263.1ZM201.7,268.1L202.3,268.7L201.7,270.4L202.9,269.5L202.8,268.2L201.7,268.1ZM243.7,189.7L241.0,188.3L243.8,191.5L243.6,194.7L244.8,193.3L245.6,194.0L248.1,193.2L251.0,193.7L251.2,191.8L247.2,192.4L245.8,191.7L245.0,189.7L243.7,189.7ZM256.7,190.4L256.0,192.0L256.3,192.8L255.4,194.6L257.0,194.6L258.0,191.2L258.9,190.9L256.7,190.4ZM252.6,192.7L253.0,192.8L252.6,192.5L252.6,192.7ZM254.8,194.0L255.1,191.5L253.5,193.2L254.8,194.0ZM261.0,190.9L260.6,192.0L259.9,192.7L259.0,192.7L257.9,193.9L257.3,195.6L257.9,195.4L258.6,196.0L260.4,195.1L261.8,196.4L262.8,196.3L262.3,193.7L263.2,193.5L263.0,192.1L261.0,190.9ZM256.0,194.9L256.0,195.3L256.2,195.0L256.0,194.9ZM256.9,195.6L256.7,195.2L256.6,195.6L256.9,195.6ZM243.0,196.7L243.2,196.0L242.8,196.2L243.0,196.7ZM240.7,197.7L240.4,198.3L241.1,197.8L240.7,197.7ZM243.5,198.0L243.8,198.3L244.4,197.8L244.1,197.7L243.5,198.0ZM243.4,238.4L237.9,236.0L237.8,237.0L237.1,237.4L237.4,238.1L238.2,237.9L239.8,239.3L240.5,239.0L241.2,240.2L241.9,239.7L242.5,240.6L245.7,239.6L246.5,238.0L244.7,237.4L244.6,238.5L244.2,238.7L243.8,237.8L243.4,238.4ZM262.7,233.6L260.2,234.2L260.5,235.0L259.7,236.0L257.9,235.5L258.2,236.9L257.0,237.6L258.0,238.8L257.5,242.4L260.4,243.1L261.1,243.9L262.5,242.5L262.7,241.5L264.4,240.9L264.4,239.7L263.6,239.0L264.3,238.8L265.0,239.6L265.1,238.0L265.7,238.1L266.1,239.1L266.9,238.3L265.9,236.0L266.3,235.1L262.7,233.6ZM269.5,238.3L268.3,238.8L270.1,240.3L269.8,242.0L271.9,242.6L270.2,239.7L270.6,239.2L269.5,238.3ZM253.3,240.9L252.1,240.9L251.4,241.1L253.3,240.9ZM269.1,242.2L268.2,242.4L268.4,243.3L269.1,242.9L269.1,242.2ZM251.5,244.1L251.3,244.6L251.7,244.6L251.5,244.1ZM252.7,244.6L252.2,244.8L252.7,244.8L252.7,244.6ZM242.8,245.8L242.1,244.0L241.2,245.8L242.8,245.8ZM248.3,245.6L248.4,246.2L249.0,246.1L248.8,245.8L248.3,245.6ZM258.5,246.5L258.2,246.7L258.5,246.7L258.5,246.5ZM248.2,247.1L248.2,247.4L248.3,247.2L248.2,247.1ZM249.3,249.0L249.1,249.1L249.3,249.2L249.3,249.0ZM249.2,249.7L249.0,250.0L249.2,249.9L249.2,249.7ZM238.7,251.9L239.2,253.6L240.6,253.9L240.8,254.8L242.1,254.4L242.7,254.8L243.5,254.2L241.6,252.4L238.7,251.9ZM243.0,255.3L242.5,255.5L242.4,255.8L243.1,256.0L243.0,255.3Z"}],"47":[{"name":"울릉군","path":"M856.1,191.1L856.8,190.9L856.6,190.7L856.1,191.1ZM858.6,194.2L858.9,193.3L858.5,193.1L858.2,193.6L858.6,194.2ZM854.5,193.6L856.2,191.5L855.0,191.4L854.3,190.2L853.2,190.5L852.4,191.5L850.3,191.1L849.2,192.1L846.2,192.3L843.9,193.7L843.2,193.5L843.9,193.2L843.4,193.1L840.6,194.9L840.1,194.2L838.9,194.2L839.0,195.7L840.6,197.4L840.2,198.0L840.6,198.3L840.3,200.7L841.8,202.5L843.5,202.8L844.1,203.8L845.4,204.4L848.8,204.9L849.9,206.0L850.2,204.5L850.6,204.7L850.3,204.3L851.2,203.1L854.3,202.2L854.9,201.1L856.2,200.8L855.2,200.4L855.9,196.0L854.5,193.6ZM982.0,241.2L982.0,240.5L981.8,241.1L982.0,241.2ZM982.8,241.2L982.4,241.3L982.6,241.5L982.8,241.2Z"}],"50":[{"name":"제주시","path":"M235.3,778.0L235.6,778.3L235.7,778.1L235.3,778.0ZM233.8,778.5L233.4,778.1L232.8,778.6L233.4,779.0L233.8,778.5ZM243.3,779.1L243.1,778.4L242.6,778.4L243.3,779.1ZM234.4,779.2L234.3,778.9L234.1,779.2L234.4,779.2ZM237.9,781.7L237.5,781.7L237.8,781.9L237.9,781.7ZM238.1,781.9L237.7,782.3L238.5,782.7L237.7,783.0L239.7,784.5L240.2,784.4L240.2,783.4L239.3,782.9L240.0,782.7L238.1,781.9ZM241.5,786.7L241.4,786.3L241.2,786.6L241.5,786.7ZM240.8,792.7L240.5,792.6L240.8,792.7ZM244.1,774.8L246.4,775.7L246.9,775.4L244.9,774.4L244.1,774.8ZM252.3,777.3L252.2,777.6L252.4,777.6L252.3,777.3ZM246.4,779.1L246.0,779.6L247.2,779.5L247.1,779.4L246.4,779.1ZM250.7,781.8L250.4,782.6L251.0,782.0L250.7,781.8ZM252.0,783.0L251.9,782.1L251.8,783.1L252.0,783.0ZM245.5,783.8L244.2,783.8L243.3,784.5L240.6,784.2L240.4,784.8L242.1,786.2L242.8,788.1L243.8,788.1L243.3,786.3L245.6,785.5L245.7,784.9L245.0,784.4L245.5,783.8ZM243.5,790.8L242.7,790.6L243.1,791.6L243.3,791.6L243.5,790.8ZM245.9,792.6L245.6,792.3L245.8,793.0L245.9,792.6Z"}]};
  function geoProject(lng, lat) { return [(lng - GEO_LON0) * GEO_COSLAT * GEO_K, (GEO_LAT0 - lat) * GEO_K]; }
  function parseGeoRings(path) {
    const rings = [];
    if (!path) return rings;
    const parts = String(path).split('M');
    for (let s = 1; s < parts.length; s++) {
      let body = parts[s];
      if (body.endsWith('Z')) body = body.slice(0, -1);
      const toks = body.split('L');
      const n = toks.length;
      if (n < 3) continue;
      const pts = new Float64Array(n * 2);
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      let ok = true;
      for (let i = 0; i < n; i++) {
        const c = toks[i].indexOf(',');
        const x = Number(toks[i].slice(0, c)), y = Number(toks[i].slice(c + 1));
        if (!isFinite(x) || !isFinite(y)) { ok = false; break; }
        pts[i * 2] = x; pts[i * 2 + 1] = y;
        if (x < minx) minx = x; if (x > maxx) maxx = x;
        if (y < miny) miny = y; if (y > maxy) maxy = y;
      }
      if (ok) rings.push({ pts, n, minx, miny, maxx, maxy });
    }
    return rings;
  }
  function geoRingsBBox(rings) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings) {
      if (r.minx < b[0]) b[0] = r.minx; if (r.miny < b[1]) b[1] = r.miny;
      if (r.maxx > b[2]) b[2] = r.maxx; if (r.maxy > b[3]) b[3] = r.maxy;
    }
    return b;
  }
  function geoRingsContain(rings, x, y) { // even-odd ray casting — 여러 조각(MultiPolygon)·구멍(interior ring) 모두 처리
    let inside = false;
    for (const r of rings) {
      if (x < r.minx || x > r.maxx || y < r.miny || y > r.maxy) continue;
      const p = r.pts; let hit = false;
      for (let i = 0, j = r.n - 1; i < r.n; j = i++) {
        const xi = p[i * 2], yi = p[i * 2 + 1], xj = p[j * 2], yj = p[j * 2 + 1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) hit = !hit;
      }
      if (hit) inside = !inside;
    }
    return inside;
  }
  function geoRingsDist2(rings, x, y) { // 점↔경계 최단거리 제곱(경계 부근 보정용)
    let best = Infinity;
    for (const r of rings) {
      if (x < r.minx - 2 || x > r.maxx + 2 || y < r.miny - 2 || y > r.maxy + 2) continue;
      const p = r.pts, n = r.n;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = p[j * 2], ay = p[j * 2 + 1], bx = p[i * 2], by = p[i * 2 + 1];
        const dx = bx - ax, dy = by - ay;
        let t = (dx || dy) ? ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy) : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + t * dx, qy = ay + t * dy;
        const d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy);
        if (d2 < best) best = d2;
      }
    }
    return best;
  }
  let GEO_IDX = null;
  function geoIndex() {
    if (GEO_IDX) return GEO_IDX;
    const idx = { sido: [], minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    const addRow = (rows, name, rings) => {
      if (!rings.length) return;
      let row = rows.find(r => r.name === name);
      if (!row) { row = { name, rings: [] }; rows.push(row); }
      row.rings = row.rings.concat(rings);
    };
    for (const s of SIDO_LIST) {
      const det = KOREA.detail[s.code];
      if (!det) continue;
      const rows = [];
      for (const g of det.sigungu) addRow(rows, g.name, parseGeoRings(g.path));
      for (const x of (KOREA_INSET_GEO[s.code] || [])) addRow(rows, x.name, parseGeoRings(x.path));
      for (const r of rows) r.bbox = geoRingsBBox(r.rings);
      const bb = s.bbox || [0, 0, 880, 950];
      idx.sido.push({ name: s.name, code: s.code, bbox: bb, rows });
      if (bb[0] < idx.minX) idx.minX = bb[0]; if (bb[1] < idx.minY) idx.minY = bb[1];
      if (bb[2] > idx.maxX) idx.maxX = bb[2]; if (bb[3] > idx.maxY) idx.maxY = bb[3];
    }
    GEO_IDX = idx;
    return idx;
  }
  /* 위도·경도 → 대한민국 시·도 / 시·군·구 (오프라인). 한국 범위 밖이면 null (→ '해외') */
  function reverseGeocodeKR(lat, lng) {
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    const idx = geoIndex();
    const xy = geoProject(lng, lat), x = xy[0], y = xy[1];
    const edge = 1.5; // 대한민국 시·도 bbox 전체 여유
    if (x < idx.minX - edge || x > idx.maxX + edge || y < idx.minY - edge || y > idx.maxY + edge) return null;
    const near = 1.0; // 경계 단순화(약 0.34 단위)·1자리 반올림 여유 (≈ 600m)
    let best = null, bestD = Infinity;
    for (const s of idx.sido) {
      const sb = s.bbox;
      if (x < sb[0] - near || x > sb[2] + near || y < sb[1] - near || y > sb[3] + near) continue;
      for (const g of s.rows) {
        const gb = g.bbox;
        if (x < gb[0] - near || x > gb[2] + near || y < gb[1] - near || y > gb[3] + near) continue;
        if (geoRingsContain(g.rings, x, y)) return { sido: s.name, sigungu: g.name };
        const d2 = geoRingsDist2(g.rings, x, y);
        if (d2 < bestD) { bestD = d2; best = { sido: s.name, sigungu: g.name }; }
      }
    }
    if (best && bestD <= near * near) return best;
    return null;
  }

  function regionLine(m) {
    // 카드·상세에 보여 줄 위치 한 줄 (예: '인천광역시 강화군 · 강화 877 스테이' / '프랑스 파리 · 루브르')
    if (m.sido === OVERSEAS) return [m.sigungu, m.location].filter(Boolean).join(' · ');
    const head = [m.sido, m.sigungu].filter(Boolean).join(' ');
    return m.location ? (head ? head + ' · ' + m.location : m.location) : head;
  }
  function regionLabel(m) { // 상세 모달 '지도에서 보기' 가능 여부
    return !!m && (m.sido === OVERSEAS || (m.sido && SIDO_SET.has(m.sido)));
  }
  function byDateDesc(a, b) {
    const da = memoryDate(a) || '', db = memoryDate(b) || '';
    if (da !== db) return db.localeCompare(da);
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  }

  function mapCounts() {
    const sido = new Map(), sigungu = new Map();
    let overseas = 0;
    for (const m of S.data.memories) { // 일반 기록만(내부 레코드는 setData 에서 이미 분리)
      const sd = m.sido;
      if (sd === OVERSEAS) { overseas++; continue; }
      if (!sd || !SIDO_SET.has(sd)) continue;
      sido.set(sd, (sido.get(sd) || 0) + 1);
      if (m.sigungu) { const k = sd + '|' + m.sigungu; sigungu.set(k, (sigungu.get(k) || 0) + 1); }
    }
    const wishSido = new Map(), wishSigungu = new Map();
    let wishTotal = 0;
    for (const w of S.data.wishes) {
      const sd = w.sido;
      if (!sd || !SIDO_SET.has(sd)) continue;
      wishTotal++;
      wishSido.set(sd, (wishSido.get(sd) || 0) + 1);
      if (w.sigungu) { const k = sd + '|' + w.sigungu; wishSigungu.set(k, (wishSigungu.get(k) || 0) + 1); }
    }
    return { sido, sigungu, visitedSido: sido.size, visitedSigungu: sigungu.size, overseas, wishSido, wishSigungu, wishTotal };
  }
  function regionLevel(n) { return n >= 5 ? 'lv4' : n >= 3 ? 'lv3' : n >= 2 ? 'lv2' : n >= 1 ? 'lv1' : 'lv0'; }
  function pct(v, total) { return (Math.max(0, Math.min(100, v / total * 100))).toFixed(2); }
  function stageStyle(vb) {
    const ar = (vb[2] / vb[3]).toFixed(4);
    return `--ar:${ar};--vbw:${vb[2]};--vbh:${vb[3]};aspect-ratio:${vb[2]} / ${vb[3]};max-width:calc(var(--map-maxh, 520px) * ${ar});`;
  }

  function ensureMapSelection() {
    if (S.mapSido === OVERSEAS) { S.mapSigungu = null; S.mapStep = 1; return; }
    if (S.mapSido && !SIDO_SET.has(S.mapSido)) { S.mapSido = null; S.mapSigungu = null; }
    if (!S.mapSido) { S.mapSigungu = null; S.mapStep = 1; return; }
    const names = sigunguNamesOf(S.mapSido);
    if (S.mapSigungu && !names.includes(S.mapSigungu)) S.mapSigungu = null;
    if (S.mapStep !== 2) S.mapStep = 1;
  }

  function sidoMapHTML(c) {
    const vb = KOREA.meta.viewBox;
    let leaders = '', paths = '', labels = '';
    for (const s of SIDO_LIST) {
      const n = c.sido.get(s.name) || 0;
      const wc = c.wishSido.get(s.name) || 0;
      const wishOnly = n === 0 && wc > 0; // 안 가봤지만 가고 싶은 곳 → 점선·★
      const pos = SIDO_LABEL_POS[s.code] || s.anchor;
      const on = S.mapSido === s.name;
      const wishTxt = wc ? ` · 가고 싶은 곳 ${wc}곳` : '';
      if (Math.hypot(pos[0] - s.anchor[0], pos[1] - s.anchor[1]) > 22) {
        leaders += `<line class="d-leader" x1="${s.anchor[0]}" y1="${s.anchor[1]}" x2="${pos[0]}" y2="${pos[1]}"></line>`;
      }
      paths += `<path class="d-region d-sido-region ${regionLevel(n)}${wishOnly ? ' wish' : ''}${wc && n ? ' has-wish' : ''}${on ? ' on' : ''}" data-act="map-sido-pick" data-sido="${esc(s.name)}" d="${s.path}"><title>${esc(s.name)} · 기록 ${n}개${wishTxt}</title></path>`;
      labels += `<button type="button" class="d-sido-label ${regionLevel(n)}${n ? ' has' : ''}${wishOnly ? ' wish' : ''}${on ? ' on' : ''}" data-act="map-sido-pick" data-sido="${esc(s.name)}" style="left:${pct(pos[0], vb[2])}%;top:${pct(pos[1], vb[3])}%" aria-label="${esc(s.name)} 기록 ${n}개${wishTxt} 보기" aria-pressed="${on}"><span class="nm">${esc(s.short)}</span>${wc ? '<span class="wstar" aria-hidden="true">★</span>' : ''}${n ? `<span class="badge">${n}</span>` : ''}</button>`;
    }
    return `<div class="d-mapstage d-mapstage-sido" id="sido-stage" data-vb="${vb.join(',')}" style="${stageStyle(vb)}">
        <svg class="d-svg" id="sido-map" viewBox="${vb.join(' ')}" role="img" aria-label="대한민국 시·도 지도">${leaders}${paths}</svg>
        <div class="d-maplabels" id="sido-labels">${labels}</div>
      </div>`;
  }

  function detailMapCardHTML(c) {
    const sidoName = S.mapSido;
    const d = sidoDetail(sidoName);
    const vb = d.viewBox;
    const visited = d.sigungu.filter(g => (c.sigungu.get(sidoName + '|' + g.name) || 0) > 0).length;
    const sidoMem = c.sido.get(sidoName) || 0;
    const sidoWish = c.wishSido.get(sidoName) || 0;
    let paths = '';
    for (const g of d.sigungu) {
      if (!g.path) continue;
      const n = c.sigungu.get(sidoName + '|' + g.name) || 0;
      const wc = c.wishSigungu.get(sidoName + '|' + g.name) || 0;
      const wishOnly = n === 0 && wc > 0;
      const on = S.mapSigungu === g.name;
      paths += `<path class="d-region d-sigungu-region ${regionLevel(n)}${wishOnly ? ' wish' : ''}${wc && n ? ' has-wish' : ''}${on ? ' on' : ''}" data-act="map-sigungu-pick" data-sido="${esc(sidoName)}" data-sigungu="${esc(g.name)}" d="${g.path}"><title>${esc(g.name)} · 기록 ${n}개${wc ? ` · ★ 가고 싶은 곳 ${wc}곳` : ''}</title></path>`;
    }
    const insets = d.insets.map(ins => {
      const w = Math.max(66, Math.round(ins.width * 0.78));
      const pieces = ins.pieces.map(pc => {
        const n = c.sigungu.get(sidoName + '|' + pc.name) || 0;
        const wc = c.wishSigungu.get(sidoName + '|' + pc.name) || 0;
        const wishOnly = n === 0 && wc > 0;
        const on = S.mapSigungu === pc.name;
        return `<path class="d-region d-sigungu-region ${regionLevel(n)}${wishOnly ? ' wish' : ''}${wc && n ? ' has-wish' : ''}${on ? ' on' : ''}" data-act="map-sigungu-pick" data-sido="${esc(sidoName)}" data-sigungu="${esc(pc.name)}" d="${pc.path}"><title>${esc(pc.name)} · 기록 ${n}개${wc ? ` · ★ 가고 싶은 곳 ${wc}곳` : ''}</title></path>`;
      }).join('');
      return `<div class="d-inset" style="width:${w}px"><div class="d-inset-title">${esc(ins.label)}</div><svg viewBox="0 0 ${ins.width} ${ins.height}" style="width:${Math.round(w * 0.86)}px;aspect-ratio:${ins.width} / ${ins.height}" role="img" aria-label="${esc(ins.label)}">${pieces}</svg></div>`;
    }).join('');
    return `<div class="d-mapstep" id="map-step-2" data-step="2">
      <div class="d-step2bar d-mapcard-wide" id="map-step2-bar">
        <button type="button" class="d-backbtn" data-act="map-back" id="map-back-btn">← 전국 시·도로 돌아가기</button>
        <div class="d-step2title"><h3 id="map-step2-sido"><span class="d-step-pill">2단계</span> 📍 ${esc(sidoName)}</h3><small>${d.sigungu.length}개 시·군·구 · 다녀온 곳 ${visited}곳 · 기록 ${sidoMem}개${sidoWish ? ` · ★ 가고 싶은 곳 ${sidoWish}곳` : ''}</small></div>
        <select class="select d-map-select" id="map-sigungu-sel" data-change="map-sigungu" aria-label="시·군·구 선택">
          <option value="">시·군·구 선택</option>
          ${d.sigungu.map(g => `<option value="${esc(g.name)}" ${S.mapSigungu === g.name ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
        </select>
      </div>
      <section class="d-mapcard d-mapcard-wide" id="map-card-detail">
        <div class="d-mapstage d-mapstage-detail" id="detail-stage" data-vb="${vb.join(',')}" data-sido="${esc(sidoName)}" style="${stageStyle(vb)}">
          <svg class="d-svg" id="detail-map" viewBox="${vb.join(' ')}" role="img" aria-label="${esc(sidoName)} 시·군·구 지도">${paths}</svg>
          <div class="d-maplabels" id="detail-labels"></div>
          ${insets}
        </div>
        <div class="d-maplegend">색이 진할수록 기록이 많아요 · 이름이 가려진 작은 지역은 탭해 보세요 · <span class="d-lg"><i class="d-sw wish"></i>★ 가고 싶은 곳</span></div>
      </section>
      ${regionPanelHTML(c)}
    </div>`;
  }

  function wishBarHTML(sidoName, sg) {
    const wish = wishFor(sidoName, sg);
    return `<div class="d-wishbar${wish ? ' on' : ''}" id="map-wish-bar">
        <div class="d-wishbar-head">
          <span class="d-wishbar-title" id="map-wish-title">${wish ? '★ 가고 싶은 곳' : '☆ 가고 싶은 곳'}</span>
          <span class="d-wishbar-sub">${wish ? `✍️ ${esc(shownAuthor(socialAuthor(wish) || AUTHOR_DEFAULT))}${wish.start_date ? ` · ${esc(wish.start_date)}` : ''}` : '아직 안 가본 곳을 위시리스트에 담아 둘 수 있어요'}</span>
        </div>
        <div class="d-wishbar-row">
          <input class="input d-wish-input" id="wish-memo-input" type="text" maxlength="100" value="${esc(wish ? wishTitle(wish) : '')}" placeholder="짧은 메모 (예: 봄에 벚꽃 보러)" autocomplete="off" aria-label="가고 싶은 이유 메모">
          <button type="button" class="d-wish-btn${wish ? ' on' : ''}" data-act="wish-toggle" id="wish-toggle-btn" aria-pressed="${!!wish}">${wish ? '★ 위시리스트 해제' : '☆ 가고 싶은 곳으로 찜하기'}</button>
        </div>
      </div>`;
  }

  function regionPanelHTML(c) {
    const sidoName = S.mapSido, sg = S.mapSigungu;
    const list = S.data.memories.filter(m => m.sido === sidoName && (!sg || m.sigungu === sg)).sort(byDateDesc);
    const where = sg || sidoName;
    const full = sg ? `${sidoName} ${sg}` : sidoName;
    return `<section class="d-regionpanel" id="map-region-panel">
        <div class="d-sec-head d-regionpanel-head">
          <div class="d-regionpanel-title"><h2 id="map-region-title">📍 ${esc(full)}</h2><span class="sub" id="map-region-count">${list.length ? `기록 ${list.length}개` : '아직 기록 없음'}</span></div>
          <button type="button" class="btn btn-primary btn-sm" data-act="map-region-add" id="map-region-add-btn">＋ ${esc(where)} 기록하기</button>
        </div>
        ${wishBarHTML(sidoName, sg)}
        <div id="map-region-list">${list.length ? list.map(memoryCardHTML).join('') : `<div class="card"><div class="empty" style="padding:24px 14px"><span class="big">💝</span>${esc(full)}에 아직 남긴 기록이 없어요</div></div>`}</div>
      </section>`;
  }

  function overseasPanelHTML() {
    const list = S.data.memories.filter(m => m.sido === OVERSEAS).sort(byDateDesc);
    return `<div class="d-mapcard-head">
        <div class="d-mapcard-title"><h3>✈️ 해외여행 기록</h3><small>다녀온 해외 ${list.length}곳</small></div>
        <button type="button" class="btn btn-primary btn-sm" data-act="map-overseas-add" id="map-overseas-add-btn">＋ 해외 기록하기</button>
      </div>
      <div id="map-overseas-list">${list.length ? list.map(memoryCardHTML).join('') : `<div class="card"><div class="empty" style="padding:26px 14px"><span class="big">✈️</span>아직 남긴 해외 기록이 없어요</div></div>`}</div>`;
  }

  function mapStatsHTML(c) {
    const isOv = S.mapSido === OVERSEAS;
    return `<div class="d-mapstats" id="map-stats">
        <div class="d-mapstat" id="map-stat-sido">다녀온 시·도 <b>${c.visitedSido}</b> / 16</div>
        <div class="d-mapstat" id="map-stat-sigungu">다녀온 시·군·구 <b>${c.visitedSigungu}</b>곳</div>
        ${c.wishTotal ? `<div class="d-mapstat" id="map-stat-wish">가고 싶은 곳 <b>${c.wishTotal}</b>곳</div>` : ''}
        <div class="d-mapstat" id="map-stat-overseas">해외 <b>${c.overseas}</b>곳</div>
        <button type="button" class="d-random-chip" data-act="random-open" id="map-random-btn" aria-label="주말 어디 갈까? 미방문 지역 랜덤 뽑기">🎲 어디 갈까?</button>
        <button type="button" class="d-overseas-chip${isOv ? ' on' : ''}" data-act="map-overseas" id="map-overseas-chip" aria-pressed="${isOv}">✈️ 해외</button>
      </div>`;
  }

  function mapStep1HTML(c) {
    const isOv = S.mapSido === OVERSEAS;
    const sel = !isOv && S.mapSido && SIDO_SET.has(S.mapSido) ? S.mapSido : null;
    const d = sel ? sidoDetail(sel) : null;
    const visitedSg = sel && d ? d.sigungu.filter(g => (c.sigungu.get(sel + '|' + g.name) || 0) > 0).length : 0;
    const memCount = sel ? (c.sido.get(sel) || 0) : 0;
    const wishCount = sel ? (c.wishSido.get(sel) || 0) : 0;
    const info = sel
      ? `<div class="d-stepinfo" id="map-step1-info"><b id="map-step1-sido">📍 ${esc(sel)}</b><span id="map-step1-sub">다녀온 시·군·구 ${visitedSg}곳 · 기록 ${memCount}개${wishCount ? ` · ★ 가고 싶은 곳 ${wishCount}곳` : ''}</span></div>`
      : `<div class="d-stepinfo is-empty" id="map-step1-info"><b id="map-step1-sido">시·도를 선택하세요</b><span id="map-step1-sub">지도에서 시·도를 누르거나 드롭다운에서 고르면 시·군·구 지도로 이어져요</span></div>`;
    return `<div class="d-mapstep" id="map-step-1" data-step="1">
        <section class="d-mapcard d-mapcard-wide" id="map-card-sido">
          <div class="d-mapcard-head">
            <div class="d-mapcard-title"><h3><span class="d-step-pill">1단계</span> 전국 시·도 선택</h3><small>시·도를 누르거나 드롭다운에서 고르세요</small></div>
            <select class="select d-map-select" id="map-sido-sel" data-change="map-sido" aria-label="시·도 선택">
              <option value="" ${sel ? '' : 'selected'}>시·도 선택</option>
              ${SIDO_LIST.map(s => `<option value="${esc(s.name)}" ${sel === s.name ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          ${sidoMapHTML(c)}
          <div class="d-maplegend"><span class="d-lg"><i class="d-sw lv0"></i>안 가본 곳</span><span class="d-lg"><i class="d-sw lv1"></i>1</span><span class="d-lg"><i class="d-sw lv3"></i>2~4</span><span class="d-lg"><i class="d-sw lv4"></i>5+</span><span class="d-lg"><i class="d-sw wish"></i>★ 가고 싶은 곳</span></div>
        </section>
        ${isOv ? `<section class="d-mapcard d-mapcard-wide" id="map-card-overseas">${overseasPanelHTML()}</section>` : `<div class="d-stepbar d-mapcard-wide" id="map-step1-bar">
          ${info}
          <button type="button" class="d-nextbtn" data-act="map-next" id="map-next-btn"${sel ? '' : ' disabled'} aria-disabled="${sel ? 'false' : 'true'}">${sel ? `다음 · ${esc(sel)} 시·군·구 보기 →` : '다음 · 시·도 선택 →'}</button>
        </div>`}
      </div>`;
  }

  function wishListHTML(c) {
    const list = wishList();
    const randBtn = `<button type="button" class="d-wish-rand-btn" data-act="random-open" id="wishlist-random-btn" aria-label="가고 싶은 곳에서 랜덤 뽑기">🎲 뽑기</button>`;
    if (!list.length) return `<section class="d-wishlist d-mapcard-wide" id="map-wishlist">
        <div class="d-sec-head d-subhead d-wishlist-head"><h2>🗓️ 가고 싶은 곳 (0곳)</h2><div class="d-wishlist-headright"><span class="sub">아직 찜한 곳이 없어요</span>${randBtn}</div></div>
        <div class="d-wish-empty" id="wish-empty-guide">🎲 <b>어디 갈까?</b>로 뽑은 곳을 <b>★ 위시리스트 찜하기</b>로 담아 두면 여기에 모여요</div>
      </section>`;
    return `<section class="d-wishlist d-mapcard-wide" id="map-wishlist">
        <div class="d-sec-head d-subhead d-wishlist-head"><h2>🗓️ 가고 싶은 곳 (${list.length}곳)</h2><div class="d-wishlist-headright"><span class="sub">누르면 해당 지역으로 이동</span>${randBtn}</div></div>
        <div class="d-wishlist-cards">
          ${list.map(w => {
            const rn = wishRegionName(w);
            const valid = w.sido && SIDO_SET.has(w.sido);
            const meta = [socialAuthor(w) ? `✍️ ${shownAuthor(socialAuthor(w))}` : '', w.start_date || ''].filter(Boolean).join(' · ');
            return `<div class="d-wish-card" role="button" tabindex="0" data-act="wish-open" data-sido="${esc(w.sido || '')}" data-sigungu="${esc(w.sigungu || '')}" id="wish-card-${w.id}" aria-label="${esc(rn)} 지도에서 보기">
              <div class="d-wish-card-main">
                <div class="d-wish-card-region">★ ${esc(rn)}</div>
                <div class="d-wish-card-title">${esc(wishTitle(w))}</div>
                ${meta ? `<div class="d-wish-card-meta">${esc(meta)}</div>` : ''}
              </div>
              <div class="d-wish-card-btns">
                ${valid ? `<button type="button" class="btn btn-primary btn-sm d-wish-conv" data-act="wish-convert" data-id="${w.id}" id="wish-convert-${w.id}">기록으로 전환</button>` : ''}
                <button type="button" class="btn btn-danger btn-sm d-wish-del" data-act="wish-delete" data-id="${w.id}" id="wish-delete-${w.id}">삭제</button>
              </div>
            </div>`;
          }).join('')}
        </div>
      </section>`;
  }

  /* ═══════════════ 📍 v70 — 다녀온 장소 핀 (신규 모듈 pins.js 연동) ═══════════════
     · 핀 목록·유형 필터·미니 카드·카카오 지도 마운트는 신규 v70 모듈 pins.js(OurLogPins)로 분리해 date.js가 더 무거워지지 않게 했다.
     · date.js 는 지도 보기 전환(mapMode) 상태·액션·상세 모달(place-view / mem-view / trip-view) 연결만 담당한다. */
  function pinsFilterOf(v) { return (window.OurLogPins && window.OurLogPins.filterOf) ? window.OurLogPins.filterOf(v) : 'all'; }
  function pinsViewHTML() { return window.OurLogPins ? window.OurLogPins.viewHTML() : ''; }
  function mountPinsMap() { if (window.OurLogPins) window.OurLogPins.mount(); }
  function clearPinsMap() { if (window.OurLogPins) window.OurLogPins.clear(); }
  function pinsSelectUI(id, pan) { if (window.OurLogPins) window.OurLogPins.select(id, pan); }
  function pinsNearbyReset() { if (window.OurLogPins && window.OurLogPins.nearbyReset) window.OurLogPins.nearbyReset(); }
  function pinsMapModeTabsHTML(mode) { return window.OurLogPins ? window.OurLogPins.mapModeTabsHTML(mode) : ''; }

  function mapViewHTML() {
    ensureMapSelection();
    const c = mapCounts();
    const step = (S.mapStep === 2 && S.mapSido && S.mapSido !== OVERSEAS && SIDO_SET.has(S.mapSido)) ? 2 : 1;
    const mode = S.mapMode === 'pins' ? 'pins' : 'color';
    return `<div class="d-mapview" id="d-mapview" data-step="${step}" data-mode="${mode}">
        ${pinsMapModeTabsHTML(mode)}
        ${mode === 'pins' ? pinsViewHTML() : `${mapStatsHTML(c)}${step === 2 ? detailMapCardHTML(c) : mapStep1HTML(c)}${wishListHTML(c)}`}
      </div>`;
  }

  function scrollToMap() {
    const el = $('#d-mapview');
    if (!el) return;
    // v72 — 고정 헤더 높이를 빼고 제목이 가려지지 않게 스크롤
    try { scrollElTop(el, 10); } catch (e) { try { el.scrollIntoView({ block: 'start' }); } catch (e2) { } }
  }

  /* ── 지도 2단계 흐름 부드러운 자동 스크롤 ─────────────────────────
     상단 고정 헤더(.d-top) 높이를 빼고 "실제로 보이는 영역"을 계산해
     이미 보이면 가만히 두고(과한 움직임 방지), 가려졌을 때만 최소한으로 부드럽게 스크롤한다. */
  function mapViewportMetrics() {
    const topBar = $('.d-top');
    const bottomBar = $('.d-bottom');
    const tb = topBar ? topBar.getBoundingClientRect() : null;
    const bb = bottomBar ? bottomBar.getBoundingClientRect() : null;
    const topH = tb && tb.height > 0 ? Math.max(0, tb.bottom) : 0;
    const bottomH = bb && bb.height > 0 ? Math.max(0, window.innerHeight - bb.top) : 0;
    return { top: topH, bottom: bottomH, vh: window.innerHeight };
  }
  function smoothScrollToY(y) {
    const target = Math.max(0, Math.round(y));
    if (Math.abs(target - window.scrollY) < 2) return;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduce && 'scrollBehavior' in document.documentElement.style) {
      window.scrollTo({ top: target, behavior: 'smooth' });
    } else {
      window.scrollTo(0, target);
    }
  }
  /* 요소 상단을 고정 헤더 바로 아래(여유 gap)에 오도록 부드럽게 스크롤 */
  function scrollElTop(el, gap) {
    if (!el) return;
    const m = mapViewportMetrics();
    smoothScrollToY(window.scrollY + el.getBoundingClientRect().top - m.top - (gap == null ? 10 : gap));
  }
  /* 요소가 보이는 영역 안에 이미 다 들어와 있으면 가만히 두고, 가려진 만큼만 최소로 부드럽게 보여 줌 */
  function revealElIfClipped(el, opts) {
    if (!el) return;
    opts = opts || {};
    const gapTop = opts.gapTop == null ? 10 : opts.gapTop;
    const gapBottom = opts.gapBottom == null ? 12 : opts.gapBottom;
    const m = mapViewportMetrics();
    const viewTop = m.top + gapTop;
    const viewBottom = m.vh - m.bottom - gapBottom;
    const r = el.getBoundingClientRect();
    if (!r.height || !r.width) return;
    if (r.top >= viewTop && r.bottom <= viewBottom) return; // 이미 잘 보임 → 이동 없음
    if (r.height >= viewBottom - viewTop) { smoothScrollToY(window.scrollY + r.top - viewTop); return; } // 요소가 화면보다 큼 → 위쪽 맞춤
    if (r.top < viewTop) smoothScrollToY(window.scrollY + r.top - viewTop);     // 위로 가려짐
    else smoothScrollToY(window.scrollY + r.bottom - viewBottom);               // 아래로 가려짐
  }
  /* 시·군·구 선택 공통 처리(지도 클릭 · 드롭다운):
     · 그 지역에 기존 기록이 0건이면 → 바로 «새 기록» 모달을 sido·sigungu 자동 채운 상태로 연다
     · 기존 기록이 1건 이상이면 → 기록을 먼저 볼 수 있도록 지역 패널(+ 기록하기 버튼)로 부드럽게 스크롤 */
  function regionMemoriesCount(sido, sigungu) {
    let n = 0;
    for (const m of S.data.memories) { if (m.sido === sido && m.sigungu === sigungu) n++; }
    return n;
  }
  function selectSigunguFlow(sido, sigungu) {
    if (!sido || !sigungu) { keepScrollRender(); return; }
    keepScrollRender();
    // 기록 0건이면 바로 «새 기록» 모달(기존 동작 유지). 단, 이미 ★ 가고 싶은 곳으로 찜해 둔 지역은
    // 지역 패널(★ 위시리스트 해제·메모)을 먼저 보여 주기 위해 모달을 자동으로 열지 않는다.
    if (regionMemoriesCount(sido, sigungu) === 0 && !wishFor(sido, sigungu)) { openMemoryEdit(null, { sido, sigungu }); return; }
    scrollElTop($('#map-region-panel'), 12);
  }

  function scheduleDetailLabels() {
    const run = () => { try { layoutDetailLabels(); } catch (e) { } };
    if (window.requestAnimationFrame) requestAnimationFrame(run); else setTimeout(run, 16);
    setTimeout(run, 80);
  }

  /* 상세 지도 라벨 자동 배치 — 큰 지역부터 겹치지 않게 놓고, 안 들어가는 작은 지역은 선택 시에만 표시 */
  function layoutDetailLabels() {
    const stage = $('#detail-stage'); const cont = $('#detail-labels');
    if (!stage || !cont) return;
    const sidoName = stage.dataset.sido;
    const d = sidoDetail(sidoName); if (!d) return;
    const vb = d.viewBox;
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    const c = mapCounts();
    const sel = S.mapSigungu;
    cont.innerHTML = '';
    const items = d.sigungu.slice().sort((a, b) => ((b.name === sel) - (a.name === sel)) || (b.area - a.area));
    const placed = [];
    const collides = r => placed.some(p => !(r.x + r.w < p.x - 1 || p.x + p.w < r.x - 1 || r.y + r.h < p.y - 1 || p.y + p.h < r.y - 1));
    for (const g of items) {
      if (!g.path) continue; // 섬 inset 전용 지역(울릉군 등)은 inset 에서 선택
      const n = c.sigungu.get(sidoName + '|' + g.name) || 0;
      const wc = c.wishSigungu.get(sidoName + '|' + g.name) || 0;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'd-maplabel' + (wc && !n ? ' wish' : '') + (g.name === sel ? ' on' : '');
      b.dataset.act = 'map-sigungu-pick'; b.dataset.sido = sidoName; b.dataset.sigungu = g.name;
      b.tabIndex = -1;
      b.innerHTML = `<span>${esc(g.label)}</span>${wc ? '<span class="wstar" aria-hidden="true">★</span>' : ''}${n ? `<span class="badge">${n}</span>` : ''}`;
      b.style.left = '0px'; b.style.top = '0px'; b.style.visibility = 'hidden';
      cont.appendChild(b);
      const bw = b.offsetWidth, bh = b.offsetHeight;
      const px = (g.anchor[0] - vb[0]) / vb[2] * w, py = (g.anchor[1] - vb[1]) / vb[3] * h;
      const r = { x: px - bw / 2, y: py - bh / 2, w: bw, h: bh };
      const inside = r.x >= 1 && r.y >= 1 && r.x + r.w <= w - 1 && r.y + r.h <= h - 1;
      const isSel = g.name === sel;
      if (isSel || (inside && !collides(r))) {
        b.style.left = px + 'px'; b.style.top = py + 'px'; b.style.visibility = 'visible';
        placed.push(r);
      } else {
        b.remove();
      }
    }
  }

  let mapResizeTimer = null;
  window.addEventListener('resize', () => {
    if (!mapActive()) return;
    clearTimeout(mapResizeTimer);
    mapResizeTimer = setTimeout(() => { try { layoutDetailLabels(); } catch (e) { } }, 120);
  });

  /* ═══════════════ 디데이 · 기념일 UI ═══════════════ */

  /* v61 — 홈 상단 한 줄 통계 (기록 N개 · 여행 N번 · 맛집 N곳) — 탭하면 설정 → 통계 */
  function homeStatlineHTML() {
    const memN = (S.data.memories || []).length;
    const tripN = (S.data.trips || []).length;
    const placeN = (S.data.places || []).length;
    const curY = todayKST().slice(0, 4);
    /* v70 — 홈 상단에 가벼운 「🎄 2026 결산 보기」 버튼을 함께 둔다(한 줄 통계 옆) */
    const recapBtn = `<button type="button" class="d-hero-recapbtn" data-act="recap-open" id="home-recap-btn" aria-label="우리의 ${curY} 연말 결산 카드 보기"><span aria-hidden="true">🎄</span> ${curY} 결산 보기</button>`;
    return `<button type="button" class="d-hero-statline" data-act="home-stats-open" id="hero-statline" aria-label="기록 ${memN}개 · 여행 ${tripN}번 · 맛집 ${placeN}곳 — 우리의 한 해 통계 보기"><span>기록 <b>${memN}</b>개</span><span class="dot" aria-hidden="true">·</span><span>여행 <b>${tripN}</b>번</span><span class="dot" aria-hidden="true">·</span><span>맛집 <b>${placeN}</b>곳</span><span class="arr" aria-hidden="true">›</span></button>${recapBtn}`;
  }

  /* 상단 히어로: 대표 디데이 배너(설정 시) 또는 한 줄 설정 배너 + 기존 요약 히어로(미설정 시)
     v24: 슬림 카드 — 제목 + D+N 큰 숫자 + 시작일 한 줄 + 다음 기념일/요약을 한 줄로 줄여
     모바일에서도 아래 기록들이 바로 보이게 한다. */
  function heroHTML() {
    const memories = S.data.memories;
    const photoCount = sum(memories.map(m => (m.photos || []).length));
    const mc = mapCounts();
    const main = mainDday();
    const today = todayKST();
    if (!main) {
      return `<section class="d-dday-setup">
          <button type="button" class="d-dday-setup-btn" data-act="dday-main-edit" id="dday-setup-btn"><span class="ico">💕</span><span>디데이 · 기념일 설정하기</span><span class="arr">›</span></button>
        </section>
        <section class="d-hero d-hero-slim">
          <div class="hero-label">함께한 순간 기록</div>
          <div class="hero-value">${memories.length}개</div>
          <div class="hero-sub">사진 ${photoCount}장 · 다녀온 시·도 ${mc.visitedSido}곳${mc.overseas ? ` · 해외 ${mc.overseas}곳` : ''}</div>
          <div class="d-hero-slimrow"><button type="button" class="d-hero-recapbtn" data-act="recap-open" id="home-recap-btn" aria-label="우리의 ${today.slice(0, 4)} 연말 결산 카드 보기"><span aria-hidden="true">🎄</span> ${today.slice(0, 4)} 결산 보기</button></div>
        </section>`;
    }
    const dayN = diffDaysDs(today, main.start_date) + 1;
    // 🎉 다음 기념일: 직접 등록한 매년/일회성 기념일 + 대표 시작일 자동 마일스톤 통합 목록에서
    // 남은 일수(diff >= 0)가 가장 짧은 1건을 보여 준다 (예: 승민 생일 D-32).
    const nextItems = upcomingDdayItems(today).filter(x => x.diff >= 0);
    const nm = nextItems.length ? nextItems.slice().sort((a, b) => (a.diff - b.diff) || ((a.auto ? 1 : 0) - (b.auto ? 1 : 0)))[0] : null;
    const titleMain = String(main.title || '처음 만난 날').trim() || '처음 만난 날';
    return `<section class="d-hero d-hero-dday" id="dday-hero">
        <div class="d-hero-mainrow">
          <div class="d-hero-maininfo">
            <div class="d-hero-topline">
              <span class="hero-label" id="dday-title">${esc(titleMain)}</span>
              <span class="hero-sub">${fullDateLabel(main.start_date)}부터</span>
            </div>
            <div class="d-dday-big" id="dday-big">D+<span id="dday-daynum">${dayN}</span><small>일째</small></div>
          </div>
          <button type="button" class="d-hero-managebtn" data-act="dday-main-edit" id="dday-manage-btn">관리</button>
        </div>
        <div class="d-hero-slimrow">
          ${nm ? `<button type="button" class="d-dday-nextrow" data-act="mem-view" data-val="dday" id="dday-next-btn">
            <span class="d-dday-nextlabel">🎉 다음</span><b id="dday-next-label">${nm.icon} ${esc(nm.label)}</b>${nm.auto ? '<span class="d-auto-badge">자동</span>' : ''}
            <span class="d-dday-nextdate">${esc(shortDate(nm.date))}</span>
            <span class="d-dday-next-badge${nm.diff === 0 ? ' today' : ''}">${nm.diff === 0 ? '오늘!' : `D-${nm.diff}`}</span><span class="arr">›</span>
          </button>` : ''}
          ${homeStatlineHTML()}
        </div>
      </section>`;
  }

  /* 다가오는 기념일 통합 목록(기념일 탭 · 타임라인 상단 배너 공용)
     · 대표 시작일(dday:main)에서 자동 계산되는 100일·주년 마일스톤과
       직접 등록한 기념일(dday:annual·dday:once)을 남은 일수(D-Day) 오름차순으로 한 리스트에 합친다.
     · 지난 한 번만 기념일은 맨 뒤에 최근 지난 순으로 남긴다(수정·삭제용). */
  function upcomingDdayItems(today) {
    const onUp = [], past = [];
    const main = mainDday();
    if (main) {
      const mm = mainMilestones(main, today);
      for (const h of mm.hundreds) {
        if (h.diff >= 0) onUp.push({ auto: true, kind: '100', icon: '💯', label: `${h.n}일`, date: h.date, diff: h.diff, special: h.n === 1000 });
      }
      for (const y of mm.years) {
        if (y.diff >= 0) onUp.push({ auto: true, kind: 'year', icon: '🎂', label: `${y.k}주년`, date: y.date, diff: y.diff, special: false });
      }
    }
    for (const it of sortedCustomDdays(today)) {
      const rep = ddayRepeat(it.m);
      const row = {
        auto: false, kind: rep === DD_ANNUAL ? 'annual' : 'once', icon: rep === DD_ANNUAL ? '🎂' : '🎉',
        label: it.m.title || '기념일', date: it.st.date, diff: it.st.diff, m: it.m, st: it.st,
      };
      if (it.st.diff >= 0) onUp.push(row); else past.push(row);
    }
    onUp.sort((a, b) => (a.diff - b.diff) || ((a.auto ? 1 : 0) - (b.auto ? 1 : 0)));
    past.sort((a, b) => b.diff - a.diff);
    return [...onUp, ...past];
  }

  function autoDdayRowHTML(it) {
    const b = badgeInfo(it.diff);
    return `<div class="d-dd-card d-auto-card${it.diff === 0 ? ' today' : ''}" data-auto="1" data-ms="${esc(it.label)}" id="dday-auto-${it.kind}-${esc(it.label)}">
        <div class="d-dd-info">
          <div class="d-dd-title">${it.icon} ${esc(it.label)}${it.special ? ' 🎉' : ''}<span class="d-auto-badge">자동</span></div>
          <div class="d-dd-date">${esc(fullDateLabel(it.date))} · 대표 시작일에서 자동 계산</div>
        </div>
        <span class="d-badge ${b.cls}">${b.text}</span>
      </div>`;
  }

  function ddayItemHTML(it, today, isTop) {
    const m = it.m, st = it.st;
    const rep = ddayRepeat(m);
    const b = badgeInfo(st.diff);
    const kind = rep === DD_ANNUAL ? '매년 반복' : '한 번만';
    const dateLine = `${fullDateLabel(rep === DD_ANNUAL ? st.date : st.original)} · ${kind}`;
    return `<div class="d-dd-card${st.diff === 0 ? ' today' : ''}" role="button" tabindex="0" data-act="dday-edit" data-id="${m.id}" id="dday-item-${m.id}" aria-label="${esc(m.title)} 수정">
        <div class="d-dd-info">
          <div class="d-dd-title">${esc(m.title)}${isTop ? '<span class="d-top-chip">TOP</span>' : ''}</div>
          <div class="d-dd-date">${esc(dateLine)}</div>
          ${m.memo ? `<div class="d-dd-memo">${esc(m.memo)}</div>` : ''}
        </div>
        <span class="d-badge ${b.cls}">${b.text}</span>
      </div>`;
  }

  function ddayViewHTML() {
    const today = todayKST();
    const main = mainDday();
    const items = upcomingDdayItems(today);
    const topCustom = items.find(x => !x.auto && x.diff >= 0);
    const topCustomId = topCustom ? topCustom.m.id : null;
    const listHTML = items.length
      ? items.map(it => it.auto ? autoDdayRowHTML(it) : ddayItemHTML({ m: it.m, st: it.st }, today, it.m.id === topCustomId)).join('')
      : `<div class="card"><div class="empty" style="padding:30px 14px"><span class="big">🎈</span>아직 다가오는 기념일이 없어요
          <div style="margin-top:4px;font-size:12.5px">생일·여행·약속처럼 챙길 날을 등록해 보세요</div>
          <div style="margin-top:12px"><button class="btn btn-primary btn-sm" data-act="dday-add" id="dday-add-empty-btn">＋ 기념일 추가</button></div>
        </div></div>`;
    const mainHint = !main ? `<div class="d-main-hint" id="dday-main-hint"><span>💕 대표 시작일을 설정하면 100일·주년 마일스톤도 자동으로 함께 보여요</span><button class="btn btn-primary btn-sm" data-act="dday-main-edit" id="dday-ms-setup-btn">대표 시작일 설정</button></div>` : '';
    return `<div class="d-ddayview" id="d-ddayview">
        <div class="d-sec-head">
          <h2>🎉 기념일 · 디데이</h2>
        </div>
        <div class="d-sec-head d-subhead"><h2>다가오는 기념일</h2><span class="sub" id="d-dday-count">${items.length ? `${items.length}개 · 자동 마일스톤 포함` : '0개'}</span></div>
        ${mainHint}
        <div id="d-dday-list">${listHTML}</div>
      </div>`;
  }

  /* ── 타임라인 상단 홈 배너: 🎂 작년 오늘 · 🎉 다가오는 기념일 ── */
  function lastYearTodayMemories(today) {
    const y0 = Number(String(today).slice(0, 4));
    const mmdd = String(today).slice(5);
    return S.data.memories.filter(m => {
      const d = memoryDate(m) || '';
      return d.length >= 10 && d.slice(5) === mmdd && Number(d.slice(0, 4)) < y0;
    }).sort(byDateDesc);
  }
  /* v66 — 홈 배너 우선순위 정리(라이트 정리)
     · 우선순위 ① 진행 중·다가오는 여행(가장 가까운 1개, #trip-banner) → ② 다가오는 기념일(D-30 이내, #banner-upcoming) → ③ 작년 오늘(#banner-last-year)
     · 첫 화면에는 가장 우선순위 높은 1개만 노출하고, 나머지 배너는「다른 알림 N개 더 보기 ▾」얇은 토글 줄로 접어 둔다(S.extraBannersOpen · 세션 메모리 유지).
     · 배너가 1개 이하이면 토글 줄은 그리지 않는다. */
  function lastYearBannerHTML(today) {
    const ly = lastYearTodayMemories(today);
    if (!ly.length) return '';
    const y0 = Number(String(today).slice(0, 4));
    let html = `<div class="d-banner d-banner-ly" id="banner-last-year" data-banner="last-year">
        <div class="d-banner-head"><span class="d-banner-tag">🎂 작년 오늘</span><span class="d-banner-sub">${Number(String(today).slice(5, 7))}월 ${Number(String(today).slice(8, 10))}일의 기록</span></div>
        <div class="d-ly-list">
          ${ly.slice(0, 3).map(m => {
            const d = memoryDate(m), ago = y0 - Number(d.slice(0, 4));
            const photos = m.photos || [];
            const first = photos.length ? photos[0].id : null;
            return `<button type="button" class="d-ly-item" data-act="mem-open" data-id="${m.id}" aria-label="${esc(m.title)} 상세 보기">
              <span class="d-ly-thumb">${first ? `<img data-photo="${first}" data-thumb="1" alt="" loading="lazy" decoding="async">` : `<span class="ph">${tagEmoji(m.tag)}</span>`}</span>
              <span class="d-ly-body"><span class="d-ly-title">${esc(m.title)}</span><span class="d-ly-meta">${ago}년 전 · ${esc(fullDateLabel(d))}</span></span>
              <span class="arr">›</span>
            </button>`;
          }).join('')}
        </div>
      </div>`;
    return html;
  }
  function upcomingDdayBannerHTML(today) {
    const up = upcomingDdayItems(today).filter(x => x.diff >= 0 && x.diff <= 30).slice(0, 3);
    if (!up.length) return '';
    return `<div class="d-banner d-banner-up" role="button" tabindex="0" data-act="mem-view" data-val="dday" id="banner-upcoming" data-banner="upcoming" aria-label="다가오는 기념일 전체 보기">
        <div class="d-banner-head"><span class="d-banner-tag">🎉 다가오는 기념일</span><span class="d-banner-more">전체 보기 ›</span></div>
        <div class="d-up-list">
          ${up.map(x => `<span class="d-up-row"><span class="d-up-name">${x.icon} ${esc(x.label)}${x.auto ? '<span class="d-auto-badge">자동</span>' : ''}</span><span class="d-up-date">${esc(shortDate(x.date))}</span><span class="d-up-badge${x.diff === 0 ? ' today' : ''}">${x.diff === 0 ? '오늘!' : 'D-' + x.diff}</span></span>`).join('')}
        </div>
      </div>`;
  }
  function homeBannersHTML() {
    const today = todayKST();
    const list = [];
    const trip = upcomingTripBannerHTML();
    if (trip) list.push({ key: 'trip', html: trip });
    const up = upcomingDdayBannerHTML(today);
    if (up) list.push({ key: 'upcoming', html: up });
    const ly = lastYearBannerHTML(today);
    if (ly) list.push({ key: 'last-year', html: ly });
    if (!list.length) return '';
    const open = !!S.extraBannersOpen;
    const hiddenN = list.length - 1;
    const shown = open ? list : list.slice(0, 1);
    const toggle = hiddenN > 0
      ? `<button type="button" class="d-banner-toggle" data-act="banners-toggle" id="banners-toggle" aria-expanded="${open}" aria-controls="home-banners" aria-label="${open ? '추가 알림 접기' : `다른 알림 ${hiddenN}개 더 보기`}">${open ? '알림 접기 ▴' : `다른 알림 ${hiddenN}개 더 보기 ▾`}</button>`
      : '';
    return `<section class="d-homebanners" id="home-banners" aria-label="홈 배너" data-banner-count="${list.length}" data-banners-open="${open}">
        ${shown.map(x => x.html).join('\n        ')}
        ${toggle}
      </section>`;
  }

  /* ═══════════════ 📅 월간 공유 캘린더 · 🗓️ 근무표 · 📆 .ics 내보내기 ═══════════════
     DB 스키마·RPC 무변경: ledger_date_memories 를 내부 태그로 재활용한다(일반 기록·지도·통계·사진 수에서 완전 제외).
       · tag='__schedule__' : 약속 일정 — title=제목, start_date=시작일, end_date=종료일(선택),
             location='sched:type=약속;time=14:00'(유형·시간 메타), memo=장소/메모, author_label=작성자
       · tag='__shift__'    : 근무표 — start_date=날짜, title=근무 코드(주4·야2·비번·휴무·연차),
             location='06:30~19:30 · T2 1출'(시간·근무지), memo=세부 메모, author_label=대상자(교영/승민) */
  const SCHED_TYPES = [
    { v: '약속', color: '#3182f6' },
    { v: '여행', color: '#3182f6' },
    { v: '기념', color: '#3182f6' },
    { v: '할일', color: '#3182f6' },
  ];
  const SCHED_TYPE_SET = new Set(SCHED_TYPES.map(t => t.v));
  const SHIFT_COLORS = {
    ju: { bg: '#dbeafe', fg: '#1d4ed8', bd: '#93c5fd' },   // 주 : 파랑/하늘
    ya: { bg: '#e0e7ff', fg: '#3730a3', bd: '#a5b4fc' },   // 야 : 보라/남색
    bi: { bg: '#eceff3', fg: '#4b5563', bd: '#cbd5e1' },   // 비번 : 회색
    hyu: { bg: '#dcfce7', fg: '#15803d', bd: '#86efac' },  // 휴무 : 초록
    yeon: { bg: '#fef3c7', fg: '#92400e', bd: '#fcd34d' }, // 연차 : 노랑
    etc: { bg: '#fce7f3', fg: '#9d174d', bd: '#f9a8d4' },
  };
  /* v48 — 다크 모드용 근무 코드 색(어두운 배경 위에서도 읽히는 채도) */
  const SHIFT_COLORS_DARK = {
    ju: { bg: '#17253f', fg: '#9dc0ff', bd: '#2c4a7a' },
    ya: { bg: '#231f4a', fg: '#b6b4ff', bd: '#484391' },
    bi: { bg: '#232b36', fg: '#b6c2d1', bd: '#3c4a5c' },
    hyu: { bg: '#12302a', fg: '#5fe0b4', bd: '#1f5a4b' },
    yeon: { bg: '#33290f', fg: '#f0c36a', bd: '#594a1e' },
    etc: { bg: '#3b2030', fg: '#ff9ec2', bd: '#6b3452' },
  };
  const SHIFT_PRESETS = ['주', '야', '비번', '휴무', '연차'];
  const SHIFT_PATTERN_PRESETS = [
    { label: '2교대 6일 (주주야야비휴)', val: '주,주,야,야,비,휴' },
    { label: '4조 (주야비휴)', val: '주,야,비,휴' },
    { label: '주 5일 (주휴)', val: '주,휴' },
  ];

  function shiftColor(title) {
    const t = String(title || '').trim();
    const C = themeResolved() === 'dark' ? SHIFT_COLORS_DARK : SHIFT_COLORS;
    if (/^주/.test(t) || t === '데이' || t === 'D') return C.ju;
    if (/^야/.test(t) || t === '나이트' || t === 'N') return C.ya;
    if (/^비/.test(t) || /^오프/.test(t) || /^OFF$/i.test(t)) return C.bi;
    if (/^휴/.test(t)) return C.hyu;
    if (/^연/.test(t)) return C.yeon;
    return C.etc;
  }
  function schedParse(m) {
    const loc = String((m && m.location) || '');
    let type = '약속', time = '';
    if (loc.indexOf('sched:') === 0) {
      loc.slice(6).split(';').forEach(seg => {
        const i = seg.indexOf('='); if (i < 0) return;
        const k = seg.slice(0, i).trim(), v = seg.slice(i + 1).trim();
        if (k === 'type' && SCHED_TYPE_SET.has(v)) type = v;
        else if (k === 'time' && /^\d{2}:\d{2}$/.test(v)) time = v;
      });
    }
    return { type, time };
  }
  function schedDateLabel(sc) {
    const s = (sc && sc.start_date) || '';
    const e = (sc && sc.end_date && sc.end_date >= s) ? sc.end_date : '';
    if (!s) return '';
    return e && e !== s ? `${shortDate(s)} ~ ${shortDate(e)}` : shortDate(s);
  }
  function normalizeTimeRange(x) {
    const s = String(x || '').replace(/\s+/g, '').replace(/[–\-−]/g, '~');
    const m = s.match(/^(\d{1,2}):(\d{2})(?:~(\d{1,2}):(\d{2}))?$/);
    if (!m) return s;
    const p = n => String(n).padStart(2, '0');
    return `${p(m[1])}:${m[2]}${m[3] != null ? `~${p(m[3])}:${m[4]}` : ''}`;
  }
  function splitShiftLocation(loc) {
    const s = String(loc || '').trim();
    if (!s) return { time: '', place: '' };
    const parts = s.split('·').map(x => x.trim()).filter(Boolean);
    const isTime = x => /^\d{1,2}:\d{2}(\s*[~\-–]\s*\d{1,2}:\d{2})?$/.test(x);
    if (parts.length && isTime(parts[0])) return { time: normalizeTimeRange(parts[0]), place: parts.slice(1).join(' · ') };
    return { time: '', place: s };
  }
  function calShiftInfo(sh) { return splitShiftLocation(sh && sh.location); }
  function shiftsOnDate(ds) {
    return S.data.shifts.filter(sh => sh.start_date === ds)
      .sort((a, b) => String(a.author_label || '').localeCompare(String(b.author_label || '')) || String(a.title || '').localeCompare(String(b.title || '')));
  }
  function shiftBadgeHTML(sh, big) {
    const c = shiftColor(sh && sh.title);
    const inf = calShiftInfo(sh);
    const tip = [sh && sh.author_label ? '👤 ' + sh.author_label : '', (sh && sh.title) || '근무', inf.time].filter(Boolean).join(' · ');
    return `<span class="d-shiftbadge${big ? ' big' : ''}" style="background:${c.bg};color:${c.fg};border-color:${c.bd}" title="${esc(tip)}">${esc((sh && sh.title) || '근무')}</span>`;
  }
  /* 🗓️ 오늘/내일 근무 한 줄 배너 — 등록된 근무가 있을 때만 슬림하게 노출 */
  function shiftBannerHTML() {
    const today = todayKST(), tmr = addDaysDs(today, 1);
    const t = shiftsOnDate(today), n = shiftsOnDate(tmr);
    if (!t.length && !n.length) return '';
    const fmt = sh => {
      const inf = calShiftInfo(sh);
      const who = String(sh.author_label || '').trim();
      return `${who ? shownAuthor(who) + ' · ' : ''}${sh.title || '근무'}${inf.time ? ` (${inf.time})` : ''}`;
    };
    return `<div class="d-shiftbanner" id="shift-banner" role="status" aria-label="오늘·내일 근무">
      ${t.length ? `<div class="d-shiftline" id="shift-banner-today"><span class="d-shiftb-ico" aria-hidden="true">🗓️</span><span><b>오늘 근무:</b> ${t.map(x => esc(fmt(x))).join(' / ')}</span></div>` : ''}
      ${n.length ? `<div class="d-shiftline" id="shift-banner-tomorrow"><span class="d-shiftb-ico" aria-hidden="true">⏭️</span><span><b>내일:</b> ${n.map(x => esc(fmt(x))).join(' / ')}</span></div>` : ''}
    </div>`;
  }

  /* ── 캘린더 날짜별 항목 모으기 (약속__schedule__ · 근무__shift__ · 기념일__dday__ · 일반 기록) ── */
  function calMemRange(m) {
    const s = memoryDate(m);
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    let e = (m.end_date && /^\d{4}-\d{2}-\d{2}$/.test(m.end_date) && m.end_date >= s) ? m.end_date : s;
    if (diffDaysDs(e, s) > 366) e = addDaysDs(s, 366); // 비정상적으로 긴 기간 방어
    return { s, e };
  }
  function calItemColor(it) {
    if (it.kind === 'schedule') return '#3182f6';
    if (it.kind === 'dday') return '#ff6b9a';
    if (it.kind === 'trip') return '#0ea5e9';
    return '#10b981';
  }
  function calItemTime(it) {
    if (it.kind === 'schedule') return it.sched.time || '';
    if (it.kind === 'shift' && it.info && it.info.time) {
      const m = it.info.time.match(/^(\d{1,2}):(\d{2})/);
      if (m) return String(m[1]).padStart(2, '0') + ':' + m[2];
    }
    return '';
  }
  function calItemRank(it) { return it.kind === 'shift' ? 0 : it.kind === 'schedule' ? 1 : it.kind === 'dday' ? 2 : it.kind === 'trip' ? 2 : 3; }
  function calItemSort(a, b) {
    const ta = calItemTime(a) || '99:99', tb = calItemTime(b) || '99:99';
    if (ta !== tb) return ta.localeCompare(tb);
    const ra = calItemRank(a), rb = calItemRank(b);
    if (ra !== rb) return ra - rb;
    return String((a.m && a.m.title) || '').localeCompare(String((b.m && b.m.title) || ''));
  }
  function calItemsByDay(ym) {
    const map = new Map();
    const push = (ds, it) => { if (!ds || ds.slice(0, 7) !== ym) return; if (!map.has(ds)) map.set(ds, []); map.get(ds).push(it); };
    for (const sh of S.data.shifts) {
      if (!sh.start_date || sh.start_date.slice(0, 7) !== ym) continue;
      push(sh.start_date, { kind: 'shift', m: sh, info: calShiftInfo(sh) });
    }
    for (const sc of S.data.schedules) {
      const rg = calMemRange(sc); if (!rg) continue;
      const p = schedParse(sc);
      for (let ds = rg.s; ds <= rg.e; ds = addDaysDs(ds, 1)) push(ds, { kind: 'schedule', m: sc, sched: p, range: rg });
    }
    const y = Number(ym.slice(0, 4));
    for (const d of S.data.ddays) {
      if (!d.start_date) continue;
      let ds;
      if (ddayRepeat(d) === DD_ANNUAL) ds = safeYmd(y, Number(d.start_date.slice(5, 7)), Number(d.start_date.slice(8, 10)));
      else ds = d.start_date;
      if (ds.slice(0, 7) === ym) push(ds, { kind: 'dday', m: d, date: ds });
    }
    for (const m of S.data.memories) {
      const rg = calMemRange(m); if (!rg) continue;
      for (let ds = rg.s; ds <= rg.e; ds = addDaysDs(ds, 1)) push(ds, { kind: 'memory', m, range: rg });
    }
    // v35: 🧳 여행(__trip__) 기간도 캘린더에 표시 (선택 기능)
    for (const tr of (S.data.trips || [])) {
      const tp = tripParse(tr);
      const rg = calMemRange({ start_date: tp.start, end_date: tp.end }); if (!rg) continue;
      for (let ds = rg.s; ds <= rg.e; ds = addDaysDs(ds, 1)) push(ds, { kind: 'trip', m: tr, range: rg });
    }
    for (const arr of map.values()) arr.sort(calItemSort);
    return map;
  }
  function calMonthState() {
    const today = todayKST();
    if (!S.calYm || !/^\d{4}-\d{2}$/.test(S.calYm)) S.calYm = today.slice(0, 7);
    if (!S.calSel || !/^\d{4}-\d{2}-\d{2}$/.test(S.calSel)) S.calSel = today;
    return { today, ym: S.calYm, sel: S.calSel };
  }
  function shiftCalMonth(delta) {
    const base = S.calYm || todayKST().slice(0, 7);
    const [y, m] = base.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    S.calYm = ym;
    const today = todayKST();
    if (S.calSel && S.calSel.slice(0, 7) === ym) { /* 선택 유지 */ }
    else S.calSel = (today.slice(0, 7) === ym) ? today : ym + '-01';
    keepScrollRender();
  }

  function calShortTitle(it) {
    if (it.kind === 'schedule') return (it.sched.time ? it.sched.time + ' ' : '') + (it.m.title || '일정');
    if (it.kind === 'shift') return (it.m.author_label ? it.m.author_label + ' ' : '') + (it.m.title || '근무');
    if (it.kind === 'trip') return '🧳 ' + ((it.m && it.m.title) || '여행');
    return (it.m && it.m.title) || '';
  }

  function calendarViewHTML() {
    const st = calMonthState();
    const today = st.today, ym = st.ym, sel = st.sel;
    const byDay = calItemsByDay(ym);
    const [y, mo] = ym.split('-').map(Number);
    const firstDow = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
    const dim = daysInMonth(y, mo);
    const total = Math.ceil((firstDow + dim) / 7) * 7;
    let cells = '';
    for (let i = 0; i < total; i++) {
      const dnum = i - firstDow + 1;
      if (dnum < 1 || dnum > dim) { cells += `<div class="d-calcell is-blank" aria-hidden="true"></div>`; continue; }
      const ds = `${ym}-${String(dnum).padStart(2, '0')}`;
      const dow = i % 7;
      const items = byDay.get(ds) || [];
      const cls = ['d-calcell'];
      if (dow === 0) cls.push('sun');
      if (dow === 6) cls.push('sat');
      if (ds === today) cls.push('today');
      if (ds === sel) cls.push('sel');
      const shifts = items.filter(it => it.kind === 'shift');
      const others = items.filter(it => it.kind !== 'shift');
      const badges = shifts.map(it => shiftBadgeHTML(it.m, false)).join('');
      const dots = others.slice(0, 3).map(it => `<i class="d-cal-dot" style="background:${calItemColor(it)}"></i>`).join('')
        + (others.length > 3 ? `<span class="d-cal-more">+${others.length - 3}</span>` : '');
      const evs = items.length
        ? `<span class="d-cal-evs">${items.slice(0, 2).map(it => `<span class="d-cal-evline">${esc(calShortTitle(it))}</span>`).join('')}</span>` : '';
      cells += `<button type="button" class="${cls.join(' ')}" data-act="cal-day" data-date="${ds}" id="cal-cell-${ds}" aria-pressed="${ds === sel}" aria-label="${esc(shortDate(ds))}${items.length ? ' · 일정 ' + items.length + '개' : ''}">` +
        `<span class="d-calnum">${dnum}</span>` +
        `<span class="d-calshifts">${badges}</span>` +
        `<span class="d-caldots">${dots}</span>${evs}</button>`;
    }
    return `<div class="d-calview" id="d-calview">
      <div class="d-sec-head"><h2>📅 월간 공유 캘린더</h2><span class="sub">약속 · 근무 · 기념일 · 기록 · 여행</span></div>
      ${shiftBannerHTML()}
      <section class="d-calcard" id="cal-card" aria-label="${esc(monthLabel(ym))} 달력">
        <div class="d-calbar">
          <div class="d-calnav" role="group" aria-label="월 이동">
            <button type="button" class="d-calnavbtn" data-act="cal-prev" id="cal-prev" aria-label="이전 달">‹</button>
            <b class="d-callabel" id="cal-month-label">${esc(monthLabel(ym))}</b>
            <button type="button" class="d-calnavbtn" data-act="cal-next" id="cal-next" aria-label="다음 달">›</button>
            <button type="button" class="d-calbtn d-caltoday" data-act="cal-today" id="cal-today-btn">오늘</button>
          </div>
          <div class="d-calactions">
            <button type="button" class="d-calbtn" data-act="cal-ics" id="cal-ics-btn" aria-label="이 달의 약속 일정과 근무표를 .ics 파일로 내보내기" title="폰 기본 캘린더로 내보내기 (.ics)">📆 내보내기</button>
          </div>
        </div>
        <div class="d-callegend" id="cal-legend" aria-label="범례">
          <span class="d-cal-lg"><i class="d-cal-dot" style="background:#3182f6"></i>약속 일정</span>
          <span class="d-cal-lg"><i class="d-cal-dot" style="background:#10b981"></i>기록</span>
          <span class="d-cal-lg"><i class="d-cal-dot" style="background:#ff6b9a"></i>기념일</span>
          <span class="d-cal-lg"><i class="d-cal-dot" style="background:#0ea5e9"></i>🧳 여행</span>
        </div>
        <div class="d-caldow" aria-hidden="true"><span class="sun">일</span><span>월</span><span>화</span><span>수</span><span>목</span><span>금</span><span class="sat">토</span></div>
        <div class="d-calgrid" id="cal-grid" role="grid" aria-label="${esc(monthLabel(ym))} 달력">${cells}</div>
      </section>
      ${calDayPanelHTML(sel, byDay.get(sel) || [], true)}
    </div>`;
  }

  function calDayPanelHTML(ds, items, opened) {
    const today = todayKST();
    const title = ds.slice(0, 4) === today.slice(0, 4) ? shortDate(ds) : fullDateLabel(ds);
    const list = items.length ? items.map(it => calPanelItemHTML(it, ds, today)).join('')
      : `<div class="d-cal-empty" id="cal-day-empty"><span class="big">🗓️</span>이 날짜에는 아직 일정이나 기록이 없어요<div>약속·근무·기념일·기록이 여기에 모여요</div></div>`;
    return `<section class="d-calpanel${opened ? ' is-open' : ''}" id="cal-day-panel" aria-label="선택한 날짜 전체 일정" aria-live="polite">
      <div class="d-calpanel-head">
        <h3 id="cal-day-title">${esc(title)}<span class="d-calpanel-count" id="cal-day-count">일정 ${items.length}개</span></h3>
        <button type="button" class="btn btn-primary btn-sm d-caladd-day" data-act="sched-add-day" id="cal-add-day-btn">+ 이 날짜에 일정 추가</button>
      </div>
      <div class="d-cal-list" id="cal-day-list">${list}</div>
    </section>`;
  }

  function calPanelItemHTML(it, ds, today) {
    if (it.kind === 'shift') {
      const inf = it.info; const who = String(it.m.author_label || '').trim();
      const meta = [inf.time, inf.place].filter(Boolean).join(' · ');
      return `<div class="d-calev d-calev-shift" id="cal-item-shift-${esc(it.m.id)}">
        ${shiftBadgeHTML(it.m, true)}
        <div class="d-calev-body">
          <div class="d-calev-title">${esc(it.m.title || '근무')}${who ? `<span class="d-calev-who">👤 ${esc(shownAuthor(who))}</span>` : ''}</div>
          <div class="d-calev-meta">${meta ? esc(meta) : '시간·근무지 없음'}${it.m.memo ? ` · ${esc(it.m.memo)}` : ''}</div>
        </div>
        <div class="d-calev-btns">
          <button type="button" class="d-calev-btn" data-act="shift-edit" data-id="${esc(it.m.id)}" id="cal-shift-edit-${esc(it.m.id)}">수정</button>
          <button type="button" class="d-calev-btn danger" data-act="shift-delete" data-id="${esc(it.m.id)}" id="cal-shift-del-${esc(it.m.id)}">삭제</button>
        </div>
      </div>`;
    }
    if (it.kind === 'schedule') {
      const s = it.sched;
      const isMulti = it.range.e > it.range.s;
      const isPast = it.range.e < today;
      const meta = [s.type, (it.m.author_label ? '✍️ ' + shownAuthor(it.m.author_label) : ''), (isMulti ? rangeLabel(it.m) : ''), (it.m.memo ? '📍 ' + it.m.memo : '')].filter(Boolean).join(' · ');
      return `<div class="d-calev d-calev-schedule" id="cal-item-sched-${esc(it.m.id)}">
        <button type="button" class="d-calev-main" data-act="sched-open" data-id="${esc(it.m.id)}" id="cal-sched-open-${esc(it.m.id)}">
          <i class="d-cal-dot" style="background:#3182f6"></i>
          <span class="d-calev-body">
            <span class="d-calev-title">${s.time ? `<b class="d-calev-time">${esc(s.time)}</b> ` : ''}${esc(it.m.title || '일정')}</span>
            <span class="d-calev-meta">${esc(meta)}</span>
          </span>
          <span class="d-calev-arr" aria-hidden="true">›</span>
        </button>
        ${isPast ? `<button type="button" class="d-calev-tomem" data-act="sched-to-memory" data-id="${esc(it.m.id)}" id="cal-tomem-${esc(it.m.id)}">기록으로 남기기</button>` : ''}
      </div>`;
    }
    if (it.kind === 'dday') {
      const st = ddayStatusFor(it.m, today);
      const b = badgeInfo(st.diff);
      return `<button type="button" class="d-calev d-calev-dday" data-act="cal-dday-open" data-id="${esc(it.m.id)}" id="cal-dday-open-${esc(it.m.id)}">
        <i class="d-cal-dot" style="background:${calItemColor(it)}"></i>
        <span class="d-calev-body">
          <span class="d-calev-title">${esc(it.m.title || '기념일')}</span>
          <span class="d-calev-meta">기념일 · ${ddayRepeat(it.m) === DD_ANNUAL ? '매년 반복' : '한 번만'} · ${esc(fullDateLabel(st.date))}</span>
        </span>
        <span class="d-badge ${b.cls}">${b.text}</span>
      </button>`;
    }
    if (it.kind === 'trip') { // v35 — 🧳 여행 기간을 캘린더에서 눌러 상세(일정·체크리스트) 모달 열기
      const tp = tripParse(it.m);
      const pg = tripProgress(tp);
      const meta = [tripRangeText(tp), tp.region, pg.total ? `준비물 ${pg.done}/${pg.total}` : ''].filter(Boolean).join(' · ');
      return `<button type="button" class="d-calev d-calev-memory d-calev-trip" data-act="trip-open" data-id="${esc(it.m.id)}" id="cal-trip-open-${esc(it.m.id)}">
        <i class="d-cal-dot" style="background:${calItemColor(it)}"></i>
        <span class="d-calev-body">
          <span class="d-calev-title">🧳 ${esc(it.m.title || '여행')}</span>
          <span class="d-calev-meta">${esc(meta)}</span>
        </span>
        <span class="d-calev-arr" aria-hidden="true">›</span>
      </button>`;
    }
    const m = it.m;
    return `<button type="button" class="d-calev d-calev-memory" data-act="mem-open" data-id="${esc(m.id)}" id="cal-mem-open-${esc(m.id)}">
      <span class="d-calev-ico" aria-hidden="true">${tagEmoji(m.tag)}</span>
      <span class="d-calev-body">
        <span class="d-calev-title">${esc(m.title || '기록')}</span>
        <span class="d-calev-meta">${esc([rangeLabel(m), regionLine(m), m.author_label ? '✍️ ' + shownAuthor(m.author_label) : ''].filter(Boolean).join(' · '))}</span>
      </span>
      <span class="d-calev-arr" aria-hidden="true">›</span>
    </button>`;
  }

  function openCalDday(id) {
    S.modal = null; S.memView = 'dday';
    pushHist('view:dday');
    render(); window.scrollTo(0, 0);
    if (id) setTimeout(() => {
      const m = S.data.ddays.find(x => x.id === id);
      const sel = (m && ddayRepeat(m) === DD_MAIN) ? '#dday-hero' : ('#dday-item-' + id);
      const el = $(sel);
      if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { } }
    }, 80);
  }

  /* ── 📅 일정 등록/수정 모달 ── */
  function openSchedEdit(id, opts) {
    const m = id ? S.data.schedules.find(x => x.id === id) : null;
    if (id && !m) return;
    const o = opts || {};
    const p = m ? schedParse(m) : { type: '약속', time: '' };
    const mco = m ? placeRecordCoords(m) : null;
    S.schedDraft = {
      id: m ? m.id : null,
      title: m ? (m.title || '') : (o.title || ''),
      start_date: m ? (m.start_date || todayKST()) : (o.start_date || S.calSel || todayKST()),
      end_date: m ? (m.end_date || '') : (o.end_date || ''),
      time: p.time,
      memo: m ? (m.memo || '') : (o.memo || ''),
      sido: m ? (m.sido || '') : '', sigungu: m ? (m.sigungu || '') : '', // v52 — 장소 선택 2026 행정구역
      lat: mco ? mco.lat : null, lng: mco ? mco.lng : null,
      type: p.type,
      author_label: (m && m.author_label) || currentAuthor(),
      busy: false,
    };
    ppReset('sched'); // v52 — 공용 장소 검색 상태 초기화
    S.modal = { type: 'sched-edit' };
    pushHist('modal:sched');
    renderModal();
    // v37: 모달 오픈 시 자동 제목 포커스(키보드 자동 팝업) 제거
  }
  function schedEditModalHTML() {
    const d = S.schedDraft;
    if (!d) return '';
    const isNew = !d.id;
    const past = !isNew && (d.end_date && d.end_date >= d.start_date ? d.end_date : d.start_date) < todayKST();
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" id="sched-edit-modal" role="dialog" aria-label="${isNew ? '일정 추가' : '일정 수정'}">
      <div class="modal-head"><h3 class="modal-title">${isNew ? '📅 일정 추가' : '📅 일정 수정'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${d.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="field"><label for="sc-title">제목 <span class="d-opt">(선택 · 비우면 장소명)</span></label><input class="input" id="sc-title" data-sc="title" maxlength="80" placeholder="비워 두면 아래 장소·메모가 제목이 돼요" value="${esc(d.title)}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field-row">
          <div class="field"><label for="sc-start">시작일</label><input class="input" id="sc-start" type="date" data-sc="start_date" value="${esc(d.start_date || '')}" ${d.busy ? 'disabled' : ''}></div>
          <div class="field"><label for="sc-end">종료일 <span style="font-weight:600;color:var(--muted)">(선택)</span></label><input class="input" id="sc-end" type="date" data-sc="end_date" value="${esc(d.end_date || '')}" ${d.busy ? 'disabled' : ''}></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="sc-time">시간 <span style="font-weight:600;color:var(--muted)">(선택)</span></label><input class="input" id="sc-time" type="time" data-sc="time" value="${esc(d.time || '')}" ${d.busy ? 'disabled' : ''}></div>
          <div class="field"><label for="sc-memo">장소 / 메모 <span style="font-weight:600;color:var(--muted)">(선택)</span></label><input class="input" id="sc-memo" data-sc="memo" maxlength="140" placeholder="예: 강화 877 스테이" value="${esc(d.memo || '')}" ${d.busy ? 'disabled' : ''}></div>
        </div>
        <div class="field d-sched-place" id="sc-place-field">
          ${(d.sido || d.sigungu) ? `<div class="d-hint d-place-addr-hint" id="sc-region-hint">🗺️ 2026 행정구역: ${esc([d.sido, d.sigungu].filter(Boolean).join(' '))}${(d.lat != null && d.lng != null) ? ` · 좌표 ${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)}` : ''}</div>` : ''}
          ${ppBlockHTML('sched')}
        </div>
        <div class="field"><label>색상 / 유형</label>
          <div class="d-sched-types" role="group" aria-label="일정 유형">
            ${SCHED_TYPES.map((tp, i) => `<button type="button" class="d-sched-type${d.type === tp.v ? ' on' : ''}" data-act="sched-type" data-val="${esc(tp.v)}" id="sc-type-${i}" aria-pressed="${d.type === tp.v}" ${d.busy ? 'disabled' : ''}><i class="dot" style="background:${tp.color}"></i>${esc(tp.v)}</button>`).join('')}
          </div>
        </div>
        <div class="field"><label>작성자</label>
          <div class="d-author-ro" id="sc-author-ro"><span class="chip author">✍️ ${esc(shownAuthor(d.author_label || currentAuthor()))}</span><small>${isNew ? '로그인한 계정으로 자동 기록돼요' : '기존 작성자 그대로 유지돼요'}</small></div>
        </div>
        ${past ? `<div class="d-hint d-sched-past" id="sc-past-box">지난 일정이에요. 실제로 다녀온 기록으로 남길 수 있어요.<div style="margin-top:6px"><button type="button" class="btn btn-sm d-sched-tomem" data-act="sched-to-memory" data-id="${esc(d.id)}" id="sc-to-memory-btn" ${d.busy ? 'disabled' : ''}>📸 기록으로 남기기</button></div></div>` : ''}
        <div class="modal-foot">
          ${!isNew ? `<button class="btn btn-danger" data-act="sched-delete" data-id="${esc(d.id)}" id="sc-delete-btn" ${d.busy ? 'disabled' : ''}>삭제</button><span class="spacer"></span>` : ''}
          <button class="btn" data-act="modal-close" ${d.busy ? 'disabled' : ''}>취소</button>
          <button class="btn btn-primary" data-act="sched-save" id="sc-save-btn" ${d.busy ? 'disabled' : ''}>${d.busy ? '저장 중…' : isNew ? '추가' : '저장'}</button>
        </div>
      </div>
    </div></div>`;
  }
  async function saveSchedDraft() {
    const d = S.schedDraft; if (!d || d.busy) return;
    /* v72 — 제목은 선택사항: 비어 있으면 장소·메모 값을 제목으로 자동 저장 */
    const titleIn = String(d.title || '').trim();
    const placeTxt = String(d.memo || '').trim();
    const title = titleIn || placeTxt.slice(0, 80);
    if (!title) { toast('제목이나 장소를 입력해 주세요', true); const el = $('#sc-title'); if (el) { try { el.focus(); } catch (e) { } } return; }
    if (title.length > 80) { toast('제목은 80자 이하로 입력해 주세요', true); return; }
    if (!d.start_date) { toast('시작일을 선택해 주세요', true); return; }
    if (d.end_date && d.end_date < d.start_date) { toast('종료일이 시작일보다 빨라요', true); return; }
    const type = SCHED_TYPE_SET.has(d.type) ? d.type : '약속';
    const time = /^\d{2}:\d{2}$/.test(String(d.time || '')) ? d.time : '';
    const loc = 'sched:type=' + type + (time ? ';time=' + time : '');
    const wasEdit = !!d.id;
    d.busy = true; renderModal();
    try {
      const schedSido = (d.sido && SIDO_SET.has(d.sido)) ? d.sido : null;
      const schedSigungu = (schedSido && d.sigungu && sigunguNamesOf(schedSido).includes(d.sigungu)) ? d.sigungu : null;
      const schedCo = (d.lat != null && d.lng != null && isFinite(Number(d.lat)) && isFinite(Number(d.lng)) && Math.abs(Number(d.lat)) <= 90 && Math.abs(Number(d.lng)) <= 180) ? { lat: Number(d.lat), lng: Number(d.lng) } : null;
      const payload = {
        title,
        start_date: d.start_date,
        end_date: d.end_date || null,
        location: loc,
        tag: SCHED_TAG,
        author_label: d.author_label || currentAuthor(),
        memo: String(d.memo || '').trim() || null,
        sido: schedSido,
        sigungu: schedSigungu,
        lat: schedCo ? schedCo.lat : null, lng: schedCo ? schedCo.lng : null,
      };
      if (d.id) payload.id = d.id;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'title' ? '제목을 확인해 주세요' : r && r.error === 'date_range' ? '종료일이 시작일보다 빨라요' : r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '일정을 저장하지 못했어요');
      d.busy = false;
      S.modal = null; S.schedDraft = null; histLastKey = '';
      S.calYm = d.start_date.slice(0, 7); S.calSel = d.start_date;
      await loadData();
      keepScrollRender();
      toast(wasEdit ? '일정을 수정했어요' : '일정을 추가했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.schedDraft === d) render();
      toast(e && e.message ? e.message : '일정을 저장하지 못했어요', true);
    }
  }
  async function deleteSched(id) {
    if (!id) return;
    const m = S.data.schedules.find(x => x.id === id);
    if (!confirm(`일정${m && m.title ? ` ‘${m.title}’` : ''}을 삭제할까요?`)) return;
    try {
      const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
      if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('일정을 삭제하지 못했어요');
      S.modal = null; S.schedDraft = null; histLastKey = '';
      await loadData();
      keepScrollRender();
      toast('일정을 삭제했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '일정을 삭제하지 못했어요', true);
    }
  }
  /* 지난 약속 일정 → 날짜·제목·장소를 채운 ‘새 기록’ 모달 열기 */
  function schedToMemory(id) {
    const m = id ? S.data.schedules.find(x => x.id === id) : null;
    if (!m) return;
    S.schedDraft = null;
    const place = String(m.memo || '').trim();
    openMemoryEdit(null, {
      title: m.title || '',
      start_date: m.start_date || todayKST(),
      end_date: m.end_date || '',
      location: place,
      memo: '',
    });
  }

  /* ── 🗓️ 근무표 일괄 등록 모달 (A. 빠른 텍스트 · B. 패턴 반복) ── */
  function openShiftBulk() {
    const today = todayKST();
    S.shiftBulk = {
      mode: 'text', text: '', pattern: '', start: (S.calSel || today), days: 30, end: '',
      target: currentAuthor(), overwrite: true, preview: null, busy: false,
    };
    S.modal = { type: 'shift-bulk' };
    pushHist('modal:shiftbulk');
    renderModal();
  }
  function shiftBulkModalHTML() {
    const b = S.shiftBulk;
    if (!b) return '';
    const target = b.target === '교영' ? '교영' : '승민';
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" id="shift-bulk-modal" role="dialog" aria-label="근무표 입력">
      <div class="modal-head"><h3 class="modal-title">🗓️ 근무표 입력</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${b.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="field"><label>대상자 <span style="font-weight:600;color:var(--muted)">(누구의 근무표인가요?)</span></label>
          <div class="d-usertoggle" role="group" aria-label="근무 대상자">
            <button type="button" class="d-usertoggle-btn${target === '승민' ? ' on' : ''}" data-act="shift-target" data-val="승민" id="sh-target-seungmin" aria-pressed="${target === '승민'}" ${b.busy ? 'disabled' : ''}><span class="ico" aria-hidden="true">💙</span><b>승민</b></button>
            <button type="button" class="d-usertoggle-btn${target === '교영' ? ' on' : ''}" data-act="shift-target" data-val="교영" id="sh-target-gyoyeong" aria-pressed="${target === '교영'}" ${b.busy ? 'disabled' : ''}><span class="ico" aria-hidden="true">💗</span><b>교영</b></button>
          </div>
        </div>
        <div class="d-shift-modes" role="tablist" aria-label="입력 방법">
          <button type="button" class="d-shift-mode${b.mode === 'text' ? ' on' : ''}" data-act="shift-mode" data-val="text" id="sh-mode-text" role="tab" aria-selected="${b.mode === 'text'}" ${b.busy ? 'disabled' : ''}>A. 빠른 텍스트</button>
          <button type="button" class="d-shift-mode${b.mode === 'pattern' ? ' on' : ''}" data-act="shift-mode" data-val="pattern" id="sh-mode-pattern" role="tab" aria-selected="${b.mode === 'pattern'}" ${b.busy ? 'disabled' : ''}>B. 패턴 반복</button>
        </div>
        ${b.mode === 'pattern' ? `
        <div class="field-row">
          <div class="field"><label for="sh-pat-start">시작일</label><input class="input" id="sh-pat-start" type="date" data-shb="start" value="${esc(b.start || '')}" ${b.busy ? 'disabled' : ''}></div>
          <div class="field"><label for="sh-pat-days">일수</label><input class="input" id="sh-pat-days" type="number" inputmode="numeric" min="1" max="180" data-shb="days" value="${esc(String(b.days ?? 30))}" ${b.busy ? 'disabled' : ''}></div>
        </div>
        <div class="field"><label for="sh-pat-text">패턴 <span style="font-weight:600;color:var(--muted)">(쉼표로 구분 · 예: 주,주,야,야,비,휴)</span></label>
          <input class="input" id="sh-pat-text" data-shb="pattern" maxlength="200" placeholder="주,주,야,야,비,휴" value="${esc(b.pattern || '')}" ${b.busy ? 'disabled' : ''}>
          <div class="d-shift-presets" aria-label="패턴 프리셋">
            <span class="lbl">패턴 프리셋</span>
            ${SHIFT_PATTERN_PRESETS.map((pp, i) => `<button type="button" class="d-shiftchip pv" data-act="shift-pattern-preset" data-val="${esc(pp.val)}" id="sh-pat-preset-${i}" ${b.busy ? 'disabled' : ''}>${esc(pp.label)}</button>`).join('')}
          </div>
        </div>
        <div class="field"><label for="sh-pat-end">종료일 <span style="font-weight:600;color:var(--muted)">(선택 · 비우면 ‘일수’만큼 반복)</span></label><input class="input" id="sh-pat-end" type="date" data-shb="end" value="${esc(b.end || '')}" ${b.busy ? 'disabled' : ''}></div>
        <div class="d-hint">시작일부터 하루씩 패턴이 순서대로 반복돼요. 예) 시작일 12/23 · 패턴 주,주,야,야,비,휴 · 일수 6 → 12/23 주, 12/24 주, 12/25 야, 12/26 야, 12/27 비, 12/28 휴</div>
        ` : `
        <div class="field"><label for="sh-bulk-text">한 줄에 하나씩 붙여넣기</label>
          <textarea class="input" id="sh-bulk-text" data-shb="text" rows="6" placeholder="2026-12-23 주4 06:30~19:30 T2 1출&#10;12/24 비번&#10;25 휴무" ${b.busy ? 'disabled' : ''}>${esc(b.text || '')}</textarea>
          <div class="d-hint">날짜(2026-12-23 · 12/24 · 25) + 근무 코드(주4·야2·비번·휴무·연차) + 시간(06:30~19:30, 선택) + 근무지(선택) 순서로 적어 주세요.</div>
        </div>
        `}
        <div class="field"><label>근무 코드 프리셋 <span style="font-weight:600;color:var(--muted)">(누르면 ${b.mode === 'pattern' ? '패턴' : '텍스트'}에 추가)</span></label>
          <div class="d-shift-presets" id="sh-preset-chips">
            ${SHIFT_PRESETS.map(p => { const c = shiftColor(p); return `<button type="button" class="d-shiftchip" style="background:${c.bg};color:${c.fg};border-color:${c.bd}" data-act="shift-preset-insert" data-val="${esc(p)}" ${b.busy ? 'disabled' : ''}>${esc(p)}</button>`; }).join('')}
          </div>
        </div>
        <label class="check d-shift-overwrite"><input type="checkbox" id="sh-overwrite" data-shb="overwrite" ${b.overwrite ? 'checked' : ''} ${b.busy ? 'disabled' : ''}><span>같은 날짜·같은 사람의 기존 근무는 덮어쓰기</span></label>
        <div class="d-shift-preview" id="sh-bulk-preview">${shiftBulkPreviewHTML(b)}</div>
        <div class="modal-foot">
          <button type="button" class="btn" data-act="shift-preview" id="sh-preview-btn" ${b.busy ? 'disabled' : ''}>미리보기</button><span class="spacer"></span>
          <button type="button" class="btn" data-act="modal-close" ${b.busy ? 'disabled' : ''}>취소</button>
          <button type="button" class="btn btn-primary" data-act="shift-bulk-save" id="sh-save-btn" ${(!b.preview || !b.preview.items.length || b.busy) ? 'disabled' : ''}>${b.busy ? '저장 중…' : (b.preview && b.preview.items.length ? `근무표 ${b.preview.items.length}건 저장` : '저장')}</button>
        </div>
      </div>
    </div></div>`;
  }
  function parseShiftLine(line, ym) {
    let s = String(line || '').trim().replace(/\s+/g, ' ');
    if (!s) return { ok: false, error: '빈 줄이에요' };
    const baseYm = (ym || S.calYm || todayKST().slice(0, 7));
    const baseY = Number(baseYm.slice(0, 4)), baseM = Number(baseYm.slice(5, 7));
    const wd = '(?:\\s*[\\(（]\\s*[일월화수목금토]\\s*[\\)）])?';
    let y = 0, mo = 0, da = 0, rest = '', m;
    if ((m = s.match(new RegExp('^(\\d{4})[.\\-\\/](\\d{1,2})[.\\-\\/](\\d{1,2})\\.?' + wd + '\\s*(.*)$')))) { y = +m[1]; mo = +m[2]; da = +m[3]; rest = m[4]; }
    else if ((m = s.match(new RegExp('^(\\d{1,2})월\\s*(\\d{1,2})일' + wd + '\\s*(.*)$')))) { y = baseY; mo = +m[1]; da = +m[2]; rest = m[3]; }
    else if ((m = s.match(new RegExp('^(\\d{1,2})[.\\-\\/](\\d{1,2})\\.?' + wd + '\\s*(.*)$')))) { y = baseY; mo = +m[1]; da = +m[2]; rest = m[3]; }
    else if ((m = s.match(new RegExp('^(\\d{1,2})일?(?:\\s*[\\(（]\\s*[일월화수목금토]\\s*[\\)）])?[,·\\s]+(.*)$')))) { y = baseY; mo = baseM; da = +m[1]; rest = m[2]; }
    else return { ok: false, error: '날짜를 찾지 못했어요 (예: 2026-12-23 또는 12/23)' };
    if (mo < 1 || mo > 12 || da < 1 || da > daysInMonth(y, mo)) return { ok: false, error: '날짜가 올바르지 않아요' };
    const date = `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    rest = String(rest || '').replace(/^[,·:\-]\s*/, '').trim();
    if (!rest) return { ok: false, error: '근무 코드가 없어요' };
    const tokens = rest.split(/[\s,]+/).filter(Boolean);
    let time = '', title = '';
    const placeToks = [];
    for (const tk of tokens) {
      if (!time && /^\d{1,2}:\d{2}(\s*[~\-–]\s*\d{1,2}:\d{2})?$/.test(tk)) { time = normalizeTimeRange(tk); continue; }
      if (!title) { title = tk; continue; }
      placeToks.push(tk);
    }
    if (!title) return { ok: false, error: '근무 코드가 없어요' };
    const place = placeToks.join(' ').trim();
    const location = [time, place].filter(Boolean).join(' · ');
    return { ok: true, item: { date, title, location, memo: '' } };
  }
  function computeShiftBulkPreview(b) {
    const items = [], errors = [];
    if (b.mode === 'text') {
      const lines = String(b.text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!lines.length) errors.push('입력한 줄이 없어요 (한 줄에 하나씩 붙여넣어 주세요)');
      lines.forEach((line, i) => {
        const r = parseShiftLine(line, S.calYm);
        if (r.ok) items.push(r.item);
        else errors.push(`${i + 1}번째 줄: ${r.error} — “${String(line).slice(0, 40)}”`);
      });
    } else {
      const start = String(b.start || '').trim();
      let pat = String(b.pattern || '').split(/[,\s\/]+/).map(s => s.trim()).filter(Boolean);
      if (pat.length === 1 && pat[0].length > 2 && /^[주야비휴연]+$/.test(pat[0])) pat = pat[0].split('');
      if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start)) errors.push('시작일을 선택해 주세요');
      if (!pat.length) errors.push('패턴을 입력해 주세요 (예: 주,주,야,야,비,휴)');
      let count = parseInt(b.days, 10) || 0;
      if (b.end) count = diffDaysDs(b.end, start) + 1;
      if (start && pat.length) {
        if (count < 1) errors.push('종료일이 시작일보다 빨라요 (또는 일수를 1 이상 입력해 주세요)');
        else if (count > 180) errors.push('한 번에 최대 180일까지 입력할 수 있어요');
        else for (let i = 0; i < count; i++) items.push({ date: addDaysDs(start, i), title: pat[i % pat.length], location: '', memo: '' });
      }
    }
    const target = (b.target === '교영' || b.target === '승민') ? b.target : currentAuthor();
    const existing = new Map();
    for (const sh of S.data.shifts) {
      if (sh.start_date && String(sh.author_label || '').trim() === target) existing.set(sh.start_date, sh);
    }
    const byDate = new Map();
    items.forEach(it => byDate.set(it.date, it)); // 같은 날짜가 여러 번이면 마지막 줄 우선
    const out = []; let skipped = 0, replaced = 0;
    for (const it of [...byDate.values()].sort((a, c) => a.date.localeCompare(c.date))) {
      const ex = existing.get(it.date);
      if (ex && !b.overwrite) { skipped++; continue; }
      out.push(Object.assign({}, it, { existingId: ex ? ex.id : null }));
      if (ex) replaced++;
    }
    return { items: out, skipped, replaced, errors };
  }
  function shiftBulkPreviewHTML(b) {
    if (!b.preview) return `<div class="d-hint" id="sh-preview-hint">입력한 뒤 <b>미리보기</b>를 누르면 저장될 근무가 여기에 표시돼요.</div>`;
    const pv = b.preview;
    const errs = (pv.errors && pv.errors.length)
      ? `<div class="d-shift-errs" id="sh-preview-errors">${pv.errors.slice(0, 5).map(e => `<div>⚠️ ${esc(e)}</div>`).join('')}${pv.errors.length > 5 ? `<div>… 외 ${pv.errors.length - 5}건</div>` : ''}</div>` : '';
    if (!pv.items.length) return `${errs}<div class="d-hint" id="sh-preview-hint">저장할 근무가 없어요.</div>`;
    const sum = `<div class="d-shift-pvsum" id="sh-preview-sum">총 <b>${pv.items.length}</b>건${pv.replaced ? ` · 덮어쓰기 <b>${pv.replaced}</b>건` : ''}${pv.skipped ? ` · 건너뜀 ${pv.skipped}건` : ''}</div>`;
    const rows = pv.items.slice(0, 40).map(it => {
      const c = shiftColor(it.title);
      const inf = splitShiftLocation(it.location);
      return `<div class="d-shift-pvrow"><span class="d-shift-pvdate">${esc(shortDate(it.date))}</span><span class="d-shiftbadge" style="background:${c.bg};color:${c.fg};border-color:${c.bd}">${esc(it.title)}</span><span class="d-shift-pvloc">${esc([inf.time, inf.place].filter(Boolean).join(' · ') || '—')}</span>${it.existingId ? '<span class="d-shift-pvow">덮어쓰기</span>' : ''}</div>`;
    }).join('');
    return `${sum}<div class="d-shift-pvlist" id="sh-preview-list">${rows}</div>${errs}`;
  }
  function refreshShiftBulkPreviewUI() {
    const b = S.shiftBulk; if (!b) return;
    const box = $('#sh-bulk-preview'); if (box) box.innerHTML = shiftBulkPreviewHTML(b);
    const btn = $('#sh-save-btn');
    if (btn) {
      const n = b.preview && b.preview.items ? b.preview.items.length : 0;
      btn.disabled = !n || b.busy;
      btn.textContent = b.busy ? '저장 중…' : (n ? `근무표 ${n}건 저장` : '저장');
    }
  }
  async function saveShiftBulk() {
    const b = S.shiftBulk; if (!b || b.busy) return;
    if (!b.preview || !b.preview.items.length) { toast('먼저 미리보기를 눌러 주세요', true); return; }
    const target = (b.target === '교영' || b.target === '승민') ? b.target : currentAuthor();
    const items = b.preview.items.slice();
    b.busy = true; refreshShiftBulkPreviewUI();
    let done = 0, failed = 0;
    try {
      for (const it of items) {
        const payload = {
          title: it.title, start_date: it.date, end_date: null,
          location: it.location || null, tag: SHIFT_TAG, author_label: target,
          memo: (it.memo || '').trim() || null, sido: null, sigungu: null,
        };
        if (it.existingId) payload.id = it.existingId;
        try {
          const r = await saveDateMemory(payload, { author: target });
          if (r && r.ok) done++; else failed++;
        } catch (e) {
          if (e instanceof AuthError) throw e;
          failed++;
        }
        const btn = $('#sh-save-btn'); if (btn) btn.textContent = `저장 중… ${done + failed}/${items.length}`;
      }
      b.busy = false;
      if (done) {
        const firstDs = items[0].date;
        S.calYm = firstDs.slice(0, 7); S.calSel = firstDs;
        S.modal = null; S.shiftBulk = null; histLastKey = '';
        await loadData();
        keepScrollRender();
        toast(failed ? `근무표 ${done}건을 저장했어요 (${failed}건 실패)` : `근무표 ${done}건을 저장했어요`);
      } else {
        b.busy = false; refreshShiftBulkPreviewUI();
        toast('근무표를 저장하지 못했어요', true);
      }
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      b.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.shiftBulk === b) refreshShiftBulkPreviewUI();
      toast(e && e.message ? e.message : '근무표를 저장하지 못했어요', true);
    }
  }

  /* ── 🗓️ 근무 한 건 수정/삭제 모달 ── */
  function openShiftEdit(id) {
    const sh = id ? S.data.shifts.find(x => x.id === id) : null;
    if (id && !sh) return;
    S.shiftDraft = {
      id: sh ? sh.id : null,
      start_date: sh ? (sh.start_date || todayKST()) : (S.calSel || todayKST()),
      title: sh ? (sh.title || '') : '',
      location: sh ? (sh.location || '') : '',
      memo: sh ? (sh.memo || '') : '',
      author_label: (sh && sh.author_label) || currentAuthor(),
      busy: false,
    };
    S.modal = { type: 'shift-edit' };
    pushHist('modal:shift');
    renderModal();
  }
  function shiftEditModalHTML() {
    const d = S.shiftDraft; if (!d) return '';
    const isNew = !d.id;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" id="shift-edit-modal" role="dialog" aria-label="${isNew ? '근무 추가' : '근무 수정'}">
      <div class="modal-head"><h3 class="modal-title">${isNew ? '🗓️ 근무 추가' : '🗓️ 근무 수정'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${d.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="field-row">
          <div class="field"><label for="sh-date">날짜</label><input class="input" id="sh-date" type="date" data-she="start_date" value="${esc(d.start_date || '')}" ${d.busy ? 'disabled' : ''}></div>
          <div class="field"><label for="sh-code">근무 코드</label><input class="input" id="sh-code" data-she="title" maxlength="30" placeholder="예: 주4 · 야2 · 비번" value="${esc(d.title || '')}" ${d.busy ? 'disabled' : ''}></div>
        </div>
        <div class="d-shift-presets" role="group" aria-label="근무 코드 프리셋">
          ${SHIFT_PRESETS.map(p => { const c = shiftColor(p); return `<button type="button" class="d-shiftchip" style="background:${c.bg};color:${c.fg};border-color:${c.bd}" data-act="shift-edit-code" data-val="${esc(p)}" ${d.busy ? 'disabled' : ''}>${esc(p)}</button>`; }).join('')}
        </div>
        <div class="field" style="margin-top:10px"><label for="sh-loc">시간 · 근무지 <span style="font-weight:600;color:var(--muted)">(선택)</span></label><input class="input" id="sh-loc" data-she="location" maxlength="120" placeholder="예: 06:30~19:30 · T2 1출" value="${esc(d.location || '')}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field"><label for="sh-memo">메모 <span style="font-weight:600;color:var(--muted)">(선택)</span></label><input class="input" id="sh-memo" data-she="memo" maxlength="200" placeholder="세부 메모" value="${esc(d.memo || '')}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field"><label>대상자</label>
          <div class="d-usertoggle" role="group" aria-label="근무 대상자">
            <button type="button" class="d-usertoggle-btn${d.author_label === '승민' ? ' on' : ''}" data-act="shift-edit-target" data-val="승민" id="she-target-seungmin" aria-pressed="${d.author_label === '승민'}" ${d.busy ? 'disabled' : ''}><span class="ico" aria-hidden="true">💙</span><b>승민</b></button>
            <button type="button" class="d-usertoggle-btn${d.author_label === '교영' ? ' on' : ''}" data-act="shift-edit-target" data-val="교영" id="she-target-gyoyeong" aria-pressed="${d.author_label === '교영'}" ${d.busy ? 'disabled' : ''}><span class="ico" aria-hidden="true">💗</span><b>교영</b></button>
          </div>
        </div>
        <div class="modal-foot">
          ${!isNew ? `<button class="btn btn-danger" data-act="shift-delete" data-id="${esc(d.id)}" id="sh-del-btn" ${d.busy ? 'disabled' : ''}>삭제</button><span class="spacer"></span>` : ''}
          <button class="btn" data-act="modal-close" ${d.busy ? 'disabled' : ''}>취소</button>
          <button class="btn btn-primary" data-act="shift-save" id="sh-save-one-btn" ${d.busy ? 'disabled' : ''}>${d.busy ? '저장 중…' : isNew ? '추가' : '저장'}</button>
        </div>
      </div>
    </div></div>`;
  }
  async function saveShiftDraft() {
    const d = S.shiftDraft; if (!d || d.busy) return;
    const title = String(d.title || '').trim();
    if (!title) { toast('근무 코드를 입력해 주세요', true); const el = $('#sh-code'); if (el) el.focus(); return; }
    if (!d.start_date) { toast('날짜를 선택해 주세요', true); return; }
    const target = (d.author_label === '교영' || d.author_label === '승민') ? d.author_label : currentAuthor();
    const conflict = S.data.shifts.find(s => s.id !== d.id && s.start_date === d.start_date && String(s.author_label || '').trim() === target);
    if (conflict) { if (!confirm('같은 날짜·같은 사람의 근무가 이미 있어요. 이 내용으로 덮어쓸까요?')) return; }
    const wasEdit = !!d.id;
    d.busy = true; renderModal();
    try {
      if (conflict) {
        const rr = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: conflict.id });
        if (!rr || (!rr.ok && rr.error !== 'not_found')) throw new Error('기존 근무를 정리하지 못했어요');
      }
      const payload = {
        title, start_date: d.start_date, end_date: null,
        location: String(d.location || '').trim() || null, tag: SHIFT_TAG, author_label: target,
        memo: String(d.memo || '').trim() || null, sido: null, sigungu: null,
      };
      if (d.id) payload.id = d.id;
      const r = await saveDateMemory(payload, { author: target });
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '근무를 저장하지 못했어요');
      d.busy = false; S.modal = null; S.shiftDraft = null; histLastKey = '';
      S.calYm = d.start_date.slice(0, 7); S.calSel = d.start_date;
      await loadData();
      keepScrollRender();
      toast(wasEdit ? '근무를 수정했어요' : '근무를 추가했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.shiftDraft === d) render();
      toast(e && e.message ? e.message : '근무를 저장하지 못했어요', true);
    }
  }
  async function deleteShift(id) {
    if (!id) return;
    const sh = S.data.shifts.find(x => x.id === id);
    if (!sh) return;
    if (!confirm(`근무(${sh.title || '근무'} · ${sh.start_date || ''})를 삭제할까요?`)) return;
    try {
      const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
      if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('근무를 삭제하지 못했어요');
      if (S.modal && S.modal.type === 'shift-edit') { S.modal = null; S.shiftDraft = null; histLastKey = ''; }
      await loadData();
      keepScrollRender();
      toast('근무를 삭제했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '근무를 삭제하지 못했어요', true);
    }
  }

  /* ── 📆 .ics 폰 기본 캘린더 내보내기 (100% 브라우저 로컬 생성 · 외부 전송 0) ──
     보고 있는 달의 약속 일정(__schedule__) + 근무표(__shift__)를 표준 RFC 5545 VEVENT 로 만든다.
     각 이벤트에 VALARM(알림)을 넣어 폰 기본 캘린더에서 바로 알림을 받을 수 있다. */
  function icsEscape(s) {
    return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }
  function icsUtf8Len(ch) {
    const c = ch.charCodeAt(0);
    if (c < 0x80) return 1; if (c < 0x800) return 2; if (c >= 0xD800 && c <= 0xDBFF) return 4; return 3;
  }
  function icsFold(line) {
    const s = String(line);
    if (s.length < 60) return s; // 짧은 ASCII 줄은 그대로
    const out = []; let cur = '', curBytes = 0, limit = 75;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const bl = icsUtf8Len(ch) + ((ch >= '\uD800' && ch <= '\uDFFF' && i + 1 < s.length) ? icsUtf8Len(s[i + 1]) - 1 : 0);
      if (curBytes + bl > limit) { out.push(cur); cur = ' ' + ch; curBytes = 1 + bl; limit = 75; }
      else { cur += ch; curBytes += bl; }
      if (ch >= '\uD800' && ch <= '\uDBFF') { i++; cur += s[i]; }
    }
    if (cur) out.push(cur);
    return out.join('\r\n');
  }
  function icsPad2(n) { return String(n).padStart(2, '0'); }
  function icsLocalDT(ds, hh, mm) { return ds.replace(/-/g, '') + 'T' + icsPad2(hh) + icsPad2(mm) + '00'; }
  function icsAddHours(ds, hh, mm, addH) {
    let total = hh * 60 + mm + addH * 60; let d = ds;
    while (total >= 1440) { total -= 1440; d = addDaysDs(d, 1); }
    while (total < 0) { total += 1440; d = addDaysDs(d, -1); }
    return { ds: d, hh: Math.floor(total / 60), mm: total % 60 };
  }
  function icsStampUTC() { return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'); }
  function buildIcsForMonth(ym) {
    const [y, mo] = ym.split('-').map(Number);
    const monthStart = ym + '-01', monthEnd = ym + '-' + icsPad2(daysInMonth(y, mo));
    const stamp = icsStampUTC();
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//WOORI LOG//Our Log Calendar//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'X-WR-CALNAME:' + icsEscape('우리, 기록 — ' + monthLabel(ym)), 'X-WR-TIMEZONE:Asia/Seoul',
      'BEGIN:VTIMEZONE', 'TZID:Asia/Seoul', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'TZNAME:KST', 'END:STANDARD', 'END:VTIMEZONE'];
    let n = 0;
    for (const sc of S.data.schedules) {
      if (!sc.start_date) continue;
      const endIncl = (sc.end_date && sc.end_date >= sc.start_date) ? sc.end_date : sc.start_date;
      if (endIncl < monthStart || sc.start_date > monthEnd) continue; // 달과 겹치는 일정만
      const p = schedParse(sc);
      L.push('BEGIN:VEVENT', `UID:ourlog-schedule-${sc.id}@our-log`, `DTSTAMP:${stamp}`);
      if (p.time) {
        const [hh, mm] = p.time.split(':').map(Number);
        const st = icsAddHours(sc.start_date, hh, mm, 0);
        const en = icsAddHours(endIncl, hh, mm, 1);
        L.push(`DTSTART;TZID=Asia/Seoul:${icsLocalDT(st.ds, st.hh, st.mm)}`, `DTEND;TZID=Asia/Seoul:${icsLocalDT(en.ds, en.hh, en.mm)}`);
      } else {
        L.push(`DTSTART;VALUE=DATE:${sc.start_date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${addDaysDs(endIncl, 1).replace(/-/g, '')}`);
      }
      const desc = ['유형: ' + p.type, sc.author_label ? '작성자: ' + sc.author_label : '', p.time ? '시간: ' + p.time : '', sc.memo ? '장소/메모: ' + sc.memo : ''].filter(Boolean).join('\n');
      L.push(`SUMMARY:${icsEscape(sc.title || '일정')}`, `DESCRIPTION:${icsEscape(desc)}`);
      if (sc.memo) L.push(`LOCATION:${icsEscape(sc.memo)}`);
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(sc.title || '일정')}`, 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT');
      n++;
    }
    for (const sh of S.data.shifts) {
      if (!sh.start_date || sh.start_date.slice(0, 7) !== ym) continue;
      const inf = calShiftInfo(sh);
      const target = String(sh.author_label || '').trim();
      L.push('BEGIN:VEVENT', `UID:ourlog-shift-${sh.id}@our-log`, `DTSTAMP:${stamp}`);
      const tm = inf.time ? inf.time.match(/^(\d{1,2}):(\d{2})(?:~(\d{1,2}):(\d{2}))?$/) : null;
      if (tm) {
        const shh = Number(tm[1]), smm = Number(tm[2]);
        let ehh = tm[3] != null ? Number(tm[3]) : shh + 1;
        let emm = tm[4] != null ? Number(tm[4]) : smm;
        let endDs = sh.start_date;
        if (tm[3] == null) { if (ehh >= 24) { ehh -= 24; endDs = addDaysDs(endDs, 1); } }
        else if (ehh * 60 + emm <= shh * 60 + smm) endDs = addDaysDs(endDs, 1); // 야간(익일 종료)
        L.push(`DTSTART;TZID=Asia/Seoul:${icsLocalDT(sh.start_date, shh, smm)}`, `DTEND;TZID=Asia/Seoul:${icsLocalDT(endDs, ehh, emm)}`);
      } else {
        L.push(`DTSTART;VALUE=DATE:${sh.start_date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${addDaysDs(sh.start_date, 1).replace(/-/g, '')}`);
      }
      const sum = target ? `근무(${target}) ${sh.title || '근무'}` : `근무 ${sh.title || '근무'}`;
      const desc = [target ? '근무 대상: ' + target : '', inf.time ? '시간: ' + inf.time : '', inf.place ? '근무지: ' + inf.place : '', sh.memo || ''].filter(Boolean).join('\n');
      L.push(`SUMMARY:${icsEscape(sum)}`, `DESCRIPTION:${icsEscape(desc)}`);
      if (inf.place) L.push(`LOCATION:${icsEscape(inf.place)}`);
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(sum)}`, 'TRIGGER:-PT60M', 'END:VALARM', 'END:VEVENT');
      n++;
    }
    L.push('END:VCALENDAR');
    return { ics: L.map(icsFold).join('\r\n') + '\r\n', count: n };
  }
  function exportCalendarIcs() {
    const ym = S.calYm || todayKST().slice(0, 7);
    const res = buildIcsForMonth(ym);
    if (!res.count) { toast('이 달에 내보낼 약속 일정이나 근무가 없어요', true); return; }
    const blob = new Blob([res.ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `우리기록-캘린더-${ym}.ics`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { } }, 1500);
    toast(`${res.count}건을 .ics 파일로 내보냈어요 · 폰 기본 캘린더에서 열어 추가하세요`);
  }

  /* ═══════════════ 💾 전체 백업 내려받기 (v38) ═══════════════
     · 브라우저에 이미 로드된 S.data 전체 레코드를 JSON 한 파일로 내려받는다(외부 서버 전송 0).
     · 로그인 토큰·PIN 해시 같은 보안 비밀값은 담지 않고 레코드 데이터만 담는다. */
  function buildDataBackup() {
    const d = S.data || {};
    const data = {
      memories: (d.memories || []).slice(),
      places: (d.places || []).slice(),
      trips: (d.trips || []).slice(),
      schedules: (d.schedules || []).slice(),
      ddays: (d.ddays || []).slice(),
      checks: (d.checks || []).slice(),
      rates: (d.rates || []).slice(),
      hearts: (d.hearts || []).slice(),
      comments: (d.comments || []).slice(),
      wishes: (d.wishes || []).slice(),
      shifts: (d.shifts || []).slice(),
      trashes: (d.trashes || []).slice(),
    };
    const count = Object.keys(data).reduce((n, k) => n + data[k].length, 0);
    return { app: 'our-log', schema: 1, exportedAt: new Date().toISOString(), count, data };
  }
  function exportDataBackup() {
    const backup = buildDataBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `our-log-backup-${todayKST()}.json`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { } }, 1500);
    toast(`백업 파일을 내려받았어요 (${backup.count}건)`);
  }

  /* ═══════════════ 📦 v72 — 사진 포함 전체 백업 (ZIP · 무압축 STORE 순수 JS · 외부 CDN 0) ═══════════════
     · ZIP 구성: records.json (기존 JSON 백업과 동일 + 사진 경로표) · photos/{record_id}_{idx}.{jpg|png} · index.html (오프라인 갤러리)
     · 사진은 기존 ledger_date_photo_get RPC 로 순차 다운로드(진행률 표시) · 실패한 사진은 건너뛰고 누락 수 안내
     · JPEG/PNG 는 이미 압축돼 있어 무압축(STORE)이 초고속·안정적이며 ZIP 규격(CRC32 포함)을 그대로 따른다. */
  let zipBackupBusy = false;
  let ZIP_CRC_TABLE = null;
  function zipCrc32(u8) {
    if (!ZIP_CRC_TABLE) {
      const t = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; }
      ZIP_CRC_TABLE = t;
    }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = ZIP_CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zipStore(files) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    const parts = []; const central = []; let offset = 0;
    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data);
      const crc = zipCrc32(data); const size = data.length;
      if (offset + 30 + nameBytes.length + size > 0xFFFFFFFE) throw new Error('백업 파일이 너무 커요 (4GB 초과)');
      const lh = new Uint8Array(30 + nameBytes.length); const dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, 0, true);
      dv.setUint16(10, dosTime, true); dv.setUint16(12, dosDate, true);
      dv.setUint32(14, crc, true); dv.setUint32(18, size, true); dv.setUint32(22, size, true);
      dv.setUint16(26, nameBytes.length, true); dv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);
      parts.push(lh, data);
      central.push({ nameBytes, crc, size, offset });
      offset += lh.length + size;
    }
    const cdParts = []; let cdSize = 0;
    for (const c of central) {
      const ch = new Uint8Array(46 + c.nameBytes.length); const dv = new DataView(ch.buffer);
      dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(8, 0x0800, true); dv.setUint16(10, 0, true);
      dv.setUint16(12, dosTime, true); dv.setUint16(14, dosDate, true);
      dv.setUint32(16, c.crc, true); dv.setUint32(20, c.size, true); dv.setUint32(24, c.size, true);
      dv.setUint16(28, c.nameBytes.length, true); dv.setUint16(30, 0, true); dv.setUint16(32, 0, true);
      dv.setUint16(34, 0, true); dv.setUint16(36, 0, true); dv.setUint32(38, 0, true); dv.setUint32(42, c.offset, true);
      ch.set(c.nameBytes, 46);
      cdParts.push(ch); cdSize += ch.length;
    }
    const eocd = new Uint8Array(22); const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
    ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true); ev.setUint16(20, 0, true);
    return new Blob(parts.concat(cdParts, [eocd]), { type: 'application/zip' });
  }
  function backupUtf8(str) { return new TextEncoder().encode(str); }
  function collectBackupPhotos() {
    const out = []; const seen = new Set();
    const add = (ownerId, photos) => (photos || []).forEach((ph, i) => { if (ph && ph.id && !seen.has(ph.id)) { seen.add(ph.id); out.push({ id: ph.id, ownerId, idx: i + 1 }); } });
    for (const m of (S.data.memories || [])) add(m.id, m.photos);
    for (const m of (S.data.places || [])) add(m.id, m.photos);
    for (const m of (S.data.trips || [])) add(m.id, m.photos);
    for (const m of (S.data.subs || [])) add(m.id, m.photos);
    for (const m of (S.data.subs || [])) { const sx = subParse(m); for (const pid of (sx.photo_ids || [])) if (!seen.has(pid)) { seen.add(pid); out.push({ id: pid, ownerId: m.id, idx: 1, ref: true }); } }
    for (const tr of (S.data.trips || [])) { const t = tripParse(tr); for (const rid of Object.keys(t.photoLinks || {})) for (const pid of (t.photoLinks[rid] || [])) if (!seen.has(pid)) { seen.add(pid); out.push({ id: pid, ownerId: rid, idx: 1, ref: true }); } }
    return out;
  }
  function buildZipIndexHTML(backup, photoPaths) {
    const e = x => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const d = backup.data || {};
    const gal = ids => (ids || []).map(id => photoPaths[id]).filter(Boolean).map(p => `<a class="ph" href="${e(p)}" target="_blank"><img src="${e(p)}" alt="사진" loading="lazy" decoding="async"></a>`).join('');
    const card = (title, sub, body, photos) => `<article class="rec"><div class="rec-top"><b>${e(title || '기록')}</b><small>${e(sub)}</small></div>${body ? `<p>${e(body)}</p>` : ''}${photos ? `<div class="ph-grid">${photos}</div>` : ''}</article>`;
    const memCards = (d.memories || []).concat(d.places || []).map(m => card(m.title, [m.start_date, m.author_label].filter(Boolean).join(' · '), mu(m.memo), gal((m.photos || []).map(x => x.id)))).join('') || '<p class="empty">기록이 없어요</p>';
    const tripCards = (d.trips || []).map(m => { const t = tripParse(m); return card('🧳 ' + (m.title || '여행'), [t.start, t.end].filter(Boolean).join(' ~ ') + (t.region ? ' · ' + t.region : ''), t.note, gal((m.photos || []).map(x => x.id))); }).join('');
    const subCards = (d.subs || []).map(m => { const sx = subParse(m); return card('🧩 ' + (m.title || '세부 기록'), [sx.date, sx.time, sx.place].filter(Boolean).join(' · '), sx.memo, gal(subPhotosOf(m, sx).map(x => x.id))); }).join('');
    const count = backup.count || 0;
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>우리, 기록 — 사진 포함 전체 백업</title>
<style>body{margin:0;background:#f7f4f4;color:#1d2733;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;line-height:1.5}
.wrap{max-width:860px;margin:0 auto;padding:22px 14px 60px}h1{font-size:20px;margin:0 0 4px}.sub{color:#5b6776;font-size:12.5px;margin-bottom:18px}
h2{font-size:15px;margin:22px 0 8px}.rec{background:#fff;border:1px solid #e6e8ec;border-radius:14px;padding:12px;margin-bottom:10px}
.rec-top{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.rec-top b{font-size:14.5px}.rec-top small{color:#5b6776;font-size:11.5px}
.rec p{margin:6px 0 0;font-size:13px;white-space:pre-wrap;word-break:break-word;color:#333d49}
.ph-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px;margin-top:8px}.ph{display:block;aspect-ratio:1;border-radius:10px;overflow:hidden;background:#eceff3}
.ph img{width:100%;height:100%;object-fit:cover;display:block}.empty{color:#5b6776;font-size:13px}
@media (prefers-color-scheme:dark){body{background:#0f1419;color:#e6edf3}.rec{background:#161d26;border-color:#243040}.sub,.rec-top small,.empty{color:#a9b6c4}.rec p{color:#c8d2dc}.ph{background:#1a222c}}
</style></head><body><div class="wrap"><h1>💑 우리, 기록 — 사진 포함 전체 백업</h1><div class="sub">내보낸 시각 ${e(backup.exportedAt)} · 기록 ${count}건 · 사진 ${Object.keys(photoPaths || {}).length}장 · 이 파일은 오프라인에서 바로 열 수 있어요</div>
<h2>📸 기록 · 맛집</h2>${memCards}<h2>🧳 여행</h2>${tripCards || '<p class="empty">여행이 없어요</p>'}<h2>🧩 세부 기록</h2>${subCards || '<p class="empty">세부 기록이 없어요</p>'}</div></body></html>`;
    function mu(raw) { const t = String(raw || ''); if (/^\{\"_(plc|mem|sub|trp|ddy|sch|shf|chk|wsh|hrt|cmt|pr|trs)/.test(t)) { try { const o = JSON.parse(t); return String(o.memo || o.note || ''); } catch (x) { return ''; } } return t; }
  }
  async function exportZipBackup() {
    if (zipBackupBusy) return;
    zipBackupBusy = true;
    const btn = $('#set-backup-zip-btn');
    const setProg = (txt, pct) => {
      const el = $('#set-backup-zip-progress'); if (!el) return;
      el.innerHTML = `<div>${esc(txt)}</div>` + (pct == null ? '' : `<div class="d-check-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.max(0, Math.min(100, Math.round(pct)))}" aria-label="백업 진행률"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`);
    };
    if (btn) { btn.disabled = true; btn.textContent = '📦 ZIP 만드는 중…'; }
    try {
      const photos = collectBackupPhotos();
      const files = []; const photoPaths = {}; const usedPaths = new Set();
      let missing = 0, got = 0;
      for (let i = 0; i < photos.length; i++) {
        const ph = photos[i];
        setProg(`사진 ${i + 1}/${photos.length} 받는 중…`, photos.length ? (i / photos.length) * 90 : 90);
        try {
          const r = await rpc('ledger_date_photo_get', { p_token: S.token, p_id: ph.id, p_thumb: false });
          if (!r || !r.ok || !r.data) throw new Error('photo');
          const bytes = b64ToBytes(r.data);
          const ext = /png/i.test(String(r.mime || '')) ? 'png' : 'jpg';
          let path = `photos/${ph.ownerId}_${ph.idx}.${ext}`;
          if (usedPaths.has(path)) path = `photos/${ph.ownerId}_${ph.idx}_${String(ph.id).slice(0, 6)}.${ext}`;
          usedPaths.add(path);
          files.push({ name: path, data: bytes });
          photoPaths[ph.id] = path; got++;
        } catch (e) {
          if (e instanceof AuthError) throw e;
          missing++;
        }
      }
      setProg('기록 파일 정리하는 중…', 92);
      const backup = buildDataBackup();
      backup.zip = { schema: 1, exportedAt: new Date().toISOString(), photosIncluded: got, photosMissing: missing, photoPaths };
      files.unshift({ name: 'records.json', data: backupUtf8(JSON.stringify(backup, null, 2)) });
      files.push({ name: 'index.html', data: backupUtf8(buildZipIndexHTML(backup, photoPaths)) });
      setProg('ZIP 파일 만드는 중…', 96);
      const blob = zipStore(files);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `our-log-full-backup-${todayKST()}.zip`; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { } }, 2500);
      setProg(`완료 · records.json · index.html · 사진 ${got}장${missing ? ` (${missing}장은 받지 못해 건너뜀)` : ''} · ${(blob.size / 1048576).toFixed(1)}MB`, 100);
      toast(`사진 포함 전체 백업을 내려받았어요 (사진 ${got}장${missing ? ` · ${missing}장 누락` : ''})`);
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      setProg(e && e.message ? e.message : 'ZIP 백업을 만들지 못했어요');
      toast(e && e.message ? e.message : 'ZIP 백업을 만들지 못했어요', true);
    } finally {
      zipBackupBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = '📦 사진 포함 전체 백업 (ZIP)'; }
    }
  }

  /* ═══════════════ ⚙️ 설정 ═══════════════ */
  function settingsHTML() {
    const me = currentAuthor();
    const key = S.activeUserKey || 'seungmin';
    const nick = myNickname();
    const curY = todayKST().slice(0, 4);
    return `<div class="d-settings" id="settings-view">
      <div class="d-sec-head"><h2>⚙️ 설정</h2></div>
      <section class="card d-set-card" id="set-theme-card">
        <div class="d-set-head"><h3>🌙 화면 테마</h3><span class="d-set-status on" id="set-theme-badge">${themeResolved() === 'dark' ? '🌙 다크' : '☀️ 라이트'} · ${esc(themeLabel(themePref()))}</span></div>
        <p class="d-set-desc">밤에 숙소에서 볼 때 눈이 부시지 않은 어두운 화면으로 바꿔요. 이 기기에만 저장되고, 헤더의 ${'🌙'}/${'☀️'} 버튼으로도 한 번에 바꿀 수 있어요.</p>
        <div class="d-usertoggle d-theme-seg" role="group" aria-label="화면 테마 선택">
          <button type="button" class="d-usertoggle-btn${themePref() === 'light' ? ' on' : ''}" data-act="theme-set" data-val="light" id="set-theme-light" aria-pressed="${themePref() === 'light'}"><b>☀️ 라이트</b><small>밝은 화면</small></button>
          <button type="button" class="d-usertoggle-btn${themePref() === 'dark' ? ' on' : ''}" data-act="theme-set" data-val="dark" id="set-theme-dark" aria-pressed="${themePref() === 'dark'}"><b>🌙 다크</b><small>어두운 화면</small></button>
          <button type="button" class="d-usertoggle-btn${themePref() === 'auto' ? ' on' : ''}" data-act="theme-set" data-val="auto" id="set-theme-auto" aria-pressed="${themePref() === 'auto'}"><b>🖥️ 시스템</b><small>설정 따름</small></button>
        </div>
      </section>
      <section class="card d-set-card" id="set-user-card">
        <div class="d-set-head"><h3>👥 사용자 선택</h3><span class="d-set-status on" id="active-user-badge">👤 ${esc(myDisplayName())}</span></div>
        <p class="d-set-desc">지금 이 기기에서 누구로 기록할지 골라요. 고른 사용자 기준으로 기록·코멘트·하트·위시리스트·알림함이 동작하고, 언제든 바꿀 수 있어요.</p>
        <div class="d-usertoggle" role="group" aria-label="사용자 선택">
          <button type="button" class="d-usertoggle-btn${key === 'seungmin' ? ' on' : ''}" data-act="pick-active-user" data-val="seungmin" id="set-user-seungmin" aria-pressed="${key === 'seungmin'}"><span class="ico" aria-hidden="true">💙</span><b>승민</b></button>
          <button type="button" class="d-usertoggle-btn${key === 'gyoyeong' ? ' on' : ''}" data-act="pick-active-user" data-val="gyoyeong" id="set-user-gyoyeong" aria-pressed="${key === 'gyoyeong'}"><span class="ico" aria-hidden="true">💗</span><b>교영</b></button>
        </div>
      </section>
      <section class="card d-set-card" id="set-recap-card">
        <div class="d-set-head"><h3>🎄 우리의 ${curY} 결산 카드</h3></div>
        <p class="d-set-desc">한 해 동안 함께한 날·여행·맛집·사진을 한 장 카드로 모아 PNG로 저장하거나 공유해요.</p>
        <button class="btn btn-primary btn-sm" type="button" data-act="recap-open" id="set-recap-open-btn">🎄 ${curY} 결산 보기</button>
      </section>
      <section class="card d-set-card" id="set-stats-card">
        <div class="d-set-head"><h3>📊 우리의 한 해 통계</h3></div>
        <p class="d-set-desc">그동안 남긴 기록·사진·다녀온 시·도와 월별 기록을 한눈에 모아 봐요.</p>
        <button class="btn btn-primary btn-sm" type="button" data-act="stats-open" id="set-stats-open-btn">📊 우리의 한 해 통계 보기</button>
      </section>
      <section class="card d-set-card" id="set-trash-card">
        <div class="d-set-head"><h3>🗑️ 휴지통 (<span id="set-trash-count">${(S.data.trashes || []).length}</span>)</h3><span class="d-set-status on" id="set-trash-badge">${(S.data.trashes || []).length ? '복원 가능' : '비어 있음'}</span></div>
        <p class="d-set-desc">삭제한 기록·맛집·여행·세부 기록은 바로 사라지지 않고 여기에 보관돼요. 복원하면 원래 태그·메모·사진 그대로 돌아와요(30일이 지난 항목은 「30일 경과」 표시 · 자동 삭제 없음).</p>
        <button class="btn btn-primary btn-sm" type="button" data-act="trash-open" id="set-trash-open-btn">🗑️ 휴지통 열기</button>
      </section>
      <section class="card d-set-card" id="set-backup-card">
        <div class="d-set-head"><h3>💾 데이터 백업</h3></div>
        <p class="d-set-desc">지금까지 남긴 기록·맛집·여행·일정·기념일·체크리스트·평가·공감·댓글·위시리스트·근무표를 JSON 파일 하나로 내려받아요. 이 기기 안에서 만들어지고 외부로 전송되지 않아요(사진 파일 원본은 포함되지 않아요).</p>
        <div class="d-set-backup-btns">
          <button class="btn btn-primary btn-sm" type="button" data-act="backup-export" id="set-backup-export-btn">💾 전체 백업 내려받기 (.json)</button>
          <button class="btn btn-sm" type="button" data-act="backup-zip" id="set-backup-zip-btn">📦 사진 포함 전체 백업 (ZIP)</button>
        </div>
        <p class="d-set-desc d-set-desc-zip" id="set-backup-zip-desc">사진까지 함께 챙기려면 ZIP 백업을 눌러 주세요. records.json + photos 폴더 + 오프라인에서 바로 열리는 index.html 갤러리가 한 파일에 담겨요.</p>
        <div class="d-zip-progress" id="set-backup-zip-progress" aria-live="polite"></div>
      </section>
      <section class="card d-set-card" id="set-nickname-card">
        <div class="d-set-head"><h3>🏷️ 닉네임 설정</h3></div>
        <p class="d-set-desc">이 기기에서 내 이름 옆에 보여 줄 닉네임이에요. 비워 두면 “${esc(me)}”을 그대로 써요.</p>
        <div class="d-set-row">
          <input class="input" id="set-nickname-input" type="text" maxlength="20" value="${esc(nick)}" placeholder="내 닉네임 (예: ${esc(me)})" aria-label="내 닉네임" autocomplete="off">
          <button class="btn btn-primary btn-sm" type="button" data-act="save-nickname" id="set-nickname-save">닉네임 저장</button>
        </div>
      </section>
      <section class="card d-set-card" id="set-pin-card">
        <div class="d-set-head"><h3>🔒 공유 비밀번호 변경</h3></div>
        <p class="d-set-desc">우리, 기록을 열 때 같이 쓰는 공유 비밀번호를 바꿔요. 새 비밀번호는 숫자 6~8자리를 권장해요(4~12자리 가능).</p>
        <form id="pin-change-form" novalidate>
          <div class="field"><label for="pin-change-cur">현재 비밀번호</label><input class="input" id="pin-change-cur" type="password" inputmode="numeric" autocomplete="current-password" maxlength="12" placeholder="현재 공유 비밀번호"></div>
          <div class="field"><label for="pin-change-new">새 비밀번호 (6~8자리 권장)</label><input class="input" id="pin-change-new" type="password" inputmode="numeric" autocomplete="new-password" maxlength="12" placeholder="숫자 4~12자리"></div>
          <div class="field"><label for="pin-change-new2">새 비밀번호 확인</label><input class="input" id="pin-change-new2" type="password" inputmode="numeric" autocomplete="new-password" maxlength="12" placeholder="새 비밀번호 다시 입력"></div>
          <div class="auth-err" id="pin-change-err" role="alert"></div>
          <button class="btn btn-primary btn-block" type="submit" id="pin-change-btn">공유 비밀번호 변경</button>
        </form>
      </section>
      <section class="card d-set-card" id="set-logout-card">
        <div class="d-set-head"><h3>🚪 로그아웃</h3></div>
        <p class="d-set-desc">이 기기에서 로그아웃해요. 다시 들어올 때 공유 비밀번호를 물어요.</p>
        <button class="btn btn-danger btn-sm" type="button" data-act="logout" id="settings-logout-btn">로그아웃</button>
      </section>
    </div>`;
  }

  let pinChanging = false;
  async function submitPinChange() {
    if (pinChanging) return;
    const curEl = $('#pin-change-cur'), newEl = $('#pin-change-new'), new2El = $('#pin-change-new2');
    const errEl = $('#pin-change-err'), btn = $('#pin-change-btn');
    if (!curEl || !newEl || !new2El) return;
    const cur = curEl.value.trim(), np = newEl.value.trim(), np2 = new2El.value.trim();
    const say = msg => { if (errEl) errEl.textContent = msg || ''; if (msg) toast(msg, true); };
    if (!cur) { say('현재 비밀번호를 입력해 주세요'); curEl.focus(); return; }
    if (!/^\d{4,12}$/.test(np)) { say('새 비밀번호는 숫자 4~12자리로 정해 주세요'); newEl.focus(); return; }
    if (np !== np2) { say('새 비밀번호가 서로 달라요'); new2El.focus(); return; }
    pinChanging = true;
    if (errEl) errEl.textContent = '';
    if (btn) { btn.disabled = true; btn.textContent = '변경 중…'; }
    try {
      const r = await rpc('ledger_date_change_pin', { p_token: S.token, p_current_pin: cur, p_new_pin: np });
      if (r && r.ok) {
        pinChanging = false;
        toast('공유 비밀번호를 변경했어요');
        render();
        smoothScrollToY(0);
        return;
      }
      const e = r && r.error;
      if (e === 'locked') say(lockedMsg(r.locked_until));
      else if (e === 'bad_pin') say('현재 비밀번호가 맞지 않아요');
      else if (e === 'bad_pin_format') say('새 비밀번호는 숫자 4~12자리로 정해 주세요');
      else if (e === 'pin_conflict') say('같은 비밀번호는 쓸 수 없어요. 다른 번호로 정해 주세요');
      else if (e === 'pin_not_set') say('아직 공유 비밀번호가 설정되지 않았어요');
      else if (e === 'date_locked') say('아직 공유 비밀번호가 설정되지 않았어요');
      else say('비밀번호를 변경하지 못했어요');
    } catch (err) {
      if (err instanceof AuthError) { pinChanging = false; authLost(); return; }
      say(err && err.message ? err.message : '비밀번호를 변경하지 못했어요');
    } finally {
      pinChanging = false;
      const b = $('#pin-change-btn'); if (b) { b.disabled = false; b.textContent = '공유 비밀번호 변경'; }
    }
  }

  /* ═══════════════ 🧳 여행 탭 (tag='__trip__') + 2026 색칠 지도 ═══════════════
     · 여행 탭 = [+ 여행 만들기 · 다가오는/지난 여행 목록] + 내부 서브 전환 [📋 일정 | 🗺️ 색칠 지도]
     · 색칠 지도는 기존 전국 지도(시·도 → 시·군·구 · 위시리스트 · 🎲 어디 갈까? · 통계)를 그대로 품는다.
     · 타임라인 첫 화면 상단에는 종료일 >= 오늘인 가장 빠른 여행 1건을 다가오는 여행 배너로 띄운다. */
  let tripBusy = false;

  function tripCardHTML(m, t, today, cls) {
    const dd = tripDDayInfo(t, today);
    const pg = tripProgress(t);
    const rangeTxt = tripRangeText(t);
    const planN = (t.plan || []).length;
    /* v69 — 여행 탭 목록 카드 썸네일: 대표 사진(없으면 첫 사진) */
    const coverId = tripCoverPhotoId(m, t);
    const thumbHtml = coverId ? `<span class="d-trip-thumb" id="trip-thumb-${esc(m.id)}" aria-hidden="true"><img data-photo="${esc(coverId)}" data-thumb="1" alt="${esc(m.title || '여행')} 대표 사진" loading="lazy" decoding="async"></span>` : '';
    return `<div class="d-trip-card${cls ? ' ' + cls : ''}" role="button" tabindex="0" data-act="trip-open" data-id="${esc(m.id)}" id="trip-card-${esc(m.id)}" aria-label="${esc(m.title || '여행')} 상세 보기">
      <span class="d-trip-dday ${esc(dd.cls)}" id="trip-dday-${esc(m.id)}">${esc(dd.text)}</span>
      ${thumbHtml}
      <span class="d-trip-body">
        <span class="d-trip-title">${esc(m.title || '여행')}</span>
        ${rangeTxt ? `<span class="d-trip-meta"><span aria-hidden="true">🗓️</span> ${esc(rangeTxt)}</span>` : ''}
        ${t.region ? `<span class="d-trip-meta d-trip-region"><span aria-hidden="true">📍</span> ${esc(t.region)}</span>` : ''}
        <span class="d-trip-pills">
          <span class="d-trip-pill" id="trip-chk-sum-${esc(m.id)}">✅ 준비물 ${pg.done}/${pg.total}</span>
          <span class="d-trip-pill">🗓️ 일정 ${planN}개</span>
        </span>
        ${pg.total ? `<span class="d-trip-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${pg.total}" aria-valuenow="${pg.done}" aria-label="체크리스트 진행률"><i style="width:${pg.pct}%"></i></span>` : ''}
      </span>
      <span class="d-trip-arr" aria-hidden="true">›</span>
    </div>`;
  }

  /* v55 — `여행` 태그 일반 기록(isTravelMemory)도 여행 탭 일정 목록에 함께 보여 준다.
     · S.data.memories / S.data.trips 는 그대로 두고 여행 탭 렌더링에서만 합친다
       → 타임라인·캘린더·색칠 지도 집계·다가오는 여행 배너는 변함없다(중복 카운트 0).
     · 카드를 탭하면 일반 기록 상세(mem-view)가 열리고, 상세 ⋯ 메뉴에서 🗓️ 일정표로 전환할 수 있다. */
  function travelMemEntries() {
    return (S.data.memories || []).filter(isTravelMemory).map(m => {
      const t = tripParse(m);
      if (!TRIP_YMD_RE.test(t.start)) {
        const d = memoryDate(m);
        if (TRIP_YMD_RE.test(d)) { t.start = d; t.end = (TRIP_YMD_RE.test(t.end) && t.end >= d) ? t.end : d; }
      }
      if (!t.end) t.end = t.start;
      return { m, t, mem: true };
    });
  }
  /* v58 — 여행 선택 목록 공용(__trip__ + 일반 여행 기록): 다가오는/진행 중 → 지난 순 · v55 여행 탭과 같은 기준 */
  function tripAllEntries(today) {
    const all = tripEntries().concat(travelMemEntries());
    const isUp = x => !!(x.t.end && x.t.end >= today && isTripActive(x.t));
    const ups = all.filter(isUp)
      .sort((a, b) => String(a.t.start).localeCompare(String(b.t.start)) || String(a.m.created_at || '').localeCompare(String(b.m.created_at || '')));
    const past = all.filter(x => !isUp(x))
      .sort((a, b) => String(b.t.start).localeCompare(String(a.t.start)) || String(b.m.created_at || '').localeCompare(String(a.m.created_at || '')));
    return ups.concat(past);
  }
  function tripTabEntries(today) {
    const all = tripAllEntries(today);
    const isUp = x => !!(x.t.end && x.t.end >= today && isTripActive(x.t));
    return { ups: all.filter(isUp), past: all.filter(x => !isUp(x)) };
  }
  function tripMemCardHTML(m, t, today, cls) {
    const dd = tripDDayInfo(t, today);
    const rangeTxt = rangeLabel(m);
    const regionTxt = regionLine(m) || String(m.location || '').trim();
    const photoN = (m.photos || []).length;
    const tagTxt = String(m.tag || '').trim();
    return `<div class="d-trip-card d-trip-card-mem${cls ? ' ' + cls : ''}" role="button" tabindex="0" data-act="mem-open" data-id="${esc(m.id)}" id="trip-memcard-${esc(m.id)}" aria-label="${esc(m.title || '기록')} 기록 상세 보기">
      ${dd.text ? `<span class="d-trip-dday ${esc(dd.cls)}" id="trip-memdday-${esc(m.id)}">${esc(dd.text)}</span>` : ''}
      <span class="d-trip-body">
        <span class="d-trip-title">${esc(m.title || '기록')}</span>
        ${rangeTxt ? `<span class="d-trip-meta"><span aria-hidden="true">🗓️</span> ${esc(rangeTxt)}</span>` : ''}
        ${regionTxt ? `<span class="d-trip-meta d-trip-region"><span aria-hidden="true">📍</span> ${esc(regionTxt)}</span>` : ''}
        <span class="d-trip-pills">
          <span class="d-trip-pill d-trip-mem-badge" id="trip-mem-badge-${esc(m.id)}">📝 기록</span>
          ${tagTxt ? `<span class="d-trip-pill" id="trip-mem-tag-${esc(m.id)}">${esc(tagTxt)}</span>` : ''}
          ${photoN ? `<span class="d-trip-pill">📷 ${photoN}</span>` : ''}
          <span class="d-trip-mem-hint" id="trip-mem-conv-${esc(m.id)}">상세에서 🗓️ 일정표로 전환</span>
        </span>
      </span>
      <span class="d-trip-arr" aria-hidden="true">›</span>
    </div>`;
  }

  function tripListHTML(today) {
    const te = tripTabEntries(today);
    const ups = te.ups, past = te.past;
    const hasAny = (ups.length + past.length) > 0;
    const upHtml = ups.length
      ? ups.map(x => x.mem ? tripMemCardHTML(x.m, x.t, today, 'up') : tripCardHTML(x.m, x.t, today, 'up')).join('')
      : (hasAny ? '' : `<div class="d-trip-empty" id="trip-upcoming-empty"><span class="big">🧳</span>다가오는 여행이 없어요<div>+ 여행 만들기로 일정·짐 체크리스트를 함께 계획해 보세요</div></div>`);
    const pastHtml = past.length
      ? past.map(x => x.mem ? tripMemCardHTML(x.m, x.t, today, 'past') : tripCardHTML(x.m, x.t, today, 'past')).join('')
      : (hasAny ? '' : `<div class="d-trip-empty small" id="trip-past-empty"><span class="big">📭</span>아직 다녀온 여행이 없어요</div>`);
    return `<section class="d-tripsec" id="trip-upcoming-sec">
        <div class="d-sec-head d-subhead"><h2>다가오는 여행</h2><span class="sub" id="trip-upcoming-count">${ups.length}개</span></div>
        <div id="trip-upcoming-list">${upHtml}</div>
      </section>
      <section class="d-tripsec" id="trip-past-sec">
        <div class="d-sec-head d-subhead"><h2>지난 여행</h2><span class="sub" id="trip-past-count">${past.length}개</span></div>
        <div id="trip-past-list">${pastHtml}</div>
      </section>
      <div class="d-tool-row two" id="trip-shortcuts" role="group" aria-label="여행 도구">
        <button type="button" class="d-tool-chip" data-act="trip-sub" data-val="map" id="trip-shortcut-map"><span class="ico" aria-hidden="true">🗺️</span> 색칠 지도</button>
        <button type="button" class="d-tool-chip" data-act="random-open" id="trip-shortcut-random"><span class="ico" aria-hidden="true">🎲</span> 어디 갈까?</button>
      </div>`;
  }

  function tripViewHTML() {
    const sub = tripSubView();
    const today = todayKST();
    // v37: 헤더의 ✅ 체크리스트·+ 여행 만들기 버튼 제거 — 여행 만들기는 우측 하단 FAB, 체크리스트는 여행 상세 모달 안으로 이동
    const head = `<div class="d-sec-head">
        <h2>🧳 여행</h2>
      </div>
      <div class="d-tripsub d-viewtoggle" id="trip-subtabs" role="group" aria-label="여행 보기 전환">
        <button type="button" class="${sub === 'trip' ? 'on' : ''}" data-act="trip-sub" data-val="trip" id="trip-sub-trip" aria-pressed="${sub === 'trip'}">📋 일정</button>
        <button type="button" class="${sub === 'map' ? 'on' : ''}" data-act="trip-sub" data-val="map" id="trip-sub-map" aria-pressed="${sub === 'map'}">🗺️ 색칠 지도</button>
      </div>`;
    if (sub === 'map') {
      return `<div class="d-tripview" id="d-tripview" data-sub="map">
          ${head}
          ${mapViewHTML()}
        </div>`;
    }
    return `<div class="d-tripview" id="d-tripview" data-sub="trip">
        ${head}
        ${tripListHTML(today)}
      </div>`;
  }

  /* 다가오는 여행 메인화면(타임라인) 상단 배너 — 진행 중·다가오는 여행 중 가장 빠른 1건(수동 종료·end_time 경과 여행은 제외). 없으면 공간을 차지하지 않는다 */
  /* v67 — 원탭 「여행 끝내기」 버튼을 배너 안에 함께 둔다(바깥은 div, 메인 영역·종료 버튼은 각각 button) */
  function upcomingTripBannerHTML() {
    const today = todayKST();
    const ups = upcomingTrips(today);
    if (!ups.length) return '';
    const m = ups[0].m, t = ups[0].t;
    const dd = tripDDayInfo(t, today);
    const pg = tripProgress(t);
    const nights = diffDaysDs(t.end || t.start, t.start);
    const dateTxt = t.end > t.start ? `${shortDate(t.start)} ~ ${shortDate(t.end)} · ${nights}박 ${nights + 1}일` : fullDateLabel(t.start);
    const prog = pg.total ? `짐 ${pg.done}/${pg.total}` : '';
    return `<div class="d-trip-banner" data-banner="trip" id="trip-banner" data-trip-id="${esc(m.id)}" data-ended="0">
        <button type="button" class="d-trip-banner-main" data-act="trip-open" data-id="${esc(m.id)}" id="trip-banner-main" aria-label="다가오는 여행 ${esc(m.title || '여행')} 상세 보기">
          <span class="d-trip-banner-badge ${esc(dd.cls)}" id="trip-banner-dday">${esc(dd.text)}</span>
          <span class="d-trip-banner-body">
            <span class="d-trip-banner-top"><span class="d-trip-banner-tag">🧳 다가오는 여행</span>${pg.total ? `<span class="d-trip-banner-prog" id="trip-banner-prog">${esc(prog)}</span>` : ''}</span>
            <span class="d-trip-banner-title" id="trip-banner-title">${esc(m.title || '여행')}</span>
            <span class="d-trip-banner-meta" id="trip-banner-meta">${esc(dateTxt)}${t.region ? ` · 📍 ${esc(t.region)}` : ''}</span>
          </span>
          <span class="d-trip-banner-arr" aria-hidden="true">›</span>
        </button>
        <button type="button" class="d-trip-banner-end" data-act="trip-end-toggle" data-id="${esc(m.id)}" data-ended="0" id="trip-banner-end" aria-label="${esc(m.title || '여행')} 여행 끝내기">여행 끝내기</button>
      </div>`;
  }

  /* v60 — v35 「일정 계획」·v46 「이 여행의 기록·맛집」 섹션 제거: 연결 맛집·기록은 tripLinkCardHTML/tripOutLinksHTML 로 📅 일정 단일 타임라인에 합쳐 보여 준다 */

  /* v46 — 🧳 여행↔기록·맛집 연동: 명시 연결(tripId)은 날짜와 상관없이 포함하고,
     tripId 가 없는 기존 항목은 v38처럼 여행 기간(start~end)과 날짜가 겹치면 자동 연결한다(tripEx 로 제외 가능). */
  function tripLinkedItems(t, tripId) {
    const s = t && t.start ? String(t.start) : '';
    const e0 = t && t.end ? String(t.end) : '';
    const end = (TRIP_YMD_RE.test(s) && TRIP_YMD_RE.test(e0) && e0 >= s) ? e0 : s;
    const out = [];
    for (const m of (S.data.memories || [])) {
      const st = tripId ? tripLinkState(m, tripId, t) : 'none';
      if (st !== 'explicit' && st !== 'auto') continue;
      const sp = itemTripDateSpan(m);
      if (st === 'auto' && (!TRIP_YMD_RE.test(s) || !sp.s)) continue;
      const sub = [regionLine(m), (sp.e > sp.s ? rangeLabel(m) : '')].filter(Boolean).join(' · ');
      out.push({ kind: 'mem', id: m.id, date: sp.s, rangeEnd: sp.e, title: m.title || '기록', icon: '📸', sub, linkState: st });
    }
    for (const m of (S.data.places || [])) {
      const st = tripId ? tripLinkState(m, tripId, t) : 'none';
      if (st !== 'explicit' && st !== 'auto') continue;
      const sp = itemTripDateSpan(m);
      if (st === 'auto' && (!TRIP_YMD_RE.test(s) || !sp.s)) continue;
      const p = placeParse(m);
      const rg = placeRegionText(m);
      out.push({ kind: 'place', id: m.id, date: sp.s, rangeEnd: sp.e, title: m.title || '맛집', icon: placeCatIcon(p.cat), sub: `${placeCatLabel(p.cat)}${rg ? ' · ' + rg : ''}`, linkState: st });
    }
    out.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id)));
    return out;
  }
  /* v46 — 🔗 기존 기록 연결 피커 모달: 아직 이 여행에 안 붙은 기록·맛집을 눌러 연결/해제 */
  let tripLinkBusy = false;
  function tripLinkPickerModalHTML(tripRec) {
    const t = tripParse(tripRec);
    const thisYear = todayKST().slice(0, 4);
    const all = [];
    for (const m of (S.data.memories || [])) all.push({ kind: 'mem', m });
    for (const m of (S.data.places || [])) all.push({ kind: 'place', m });
    all.sort((a, b) => String(itemTripDateSpan(b.m).s || '').localeCompare(String(itemTripDateSpan(a.m).s || '')) || String((a.m.title || '')).localeCompare(String(b.m.title || '')));
    const rows = all.map(({ kind, m }) => {
      const st = tripLinkState(m, tripRec.id, t);
      const on = st === 'explicit' || st === 'auto';
      const isPlace = kind === 'place';
      const p = isPlace ? placeParse(m) : null;
      const ds = itemTripDateSpan(m).s;
      const dateTxt = ds ? (ds.slice(0, 4) === thisYear ? shortDate(ds) : fullDateLabel(ds)) : '';
      const meta = itemTripMeta(m);
      let note = '';
      if (on) note = st === 'explicit' ? '직접 연결됨' : '날짜로 자동 연결';
      else if (meta.tripId) {
        const other = (S.data.trips || []).find(x => x.id === meta.tripId);
        note = other ? `🧳 다른 여행: ${other.title || '여행'}` : '';
      } else if (st === 'excluded') note = '이 여행에서 뺌';
      const icon = isPlace ? placeCatIcon(p.cat) : tagEmoji(m.tag);
      const rg = isPlace ? placeRegionText(m) : '';
      const sub = isPlace ? `${placeCatLabel(p.cat)}${rg ? ' · ' + rg : ''}` : regionLine(m);
      return `<button type="button" class="d-tlp-row${on ? ' on' : ''}" data-act="trip-link-toggle" data-trip-id="${esc(tripRec.id)}" data-kind="${kind}" data-id="${esc(m.id)}" id="tlp-row-${kind}-${esc(m.id)}" role="checkbox" aria-checked="${on}" aria-label="${esc(m.title || '기록')} ${on ? '이 여행에서 연결 해제' : '이 여행에 연결'}">
          <span class="d-tlp-check${on ? ' on' : ''}" aria-hidden="true">${on ? '✓' : ''}</span>
          <span class="d-tlp-ico" aria-hidden="true">${icon}</span>
          <span class="d-tlp-body">
            <span class="d-tlp-titlerow"><b class="d-tlp-title">${esc(m.title || (isPlace ? '맛집' : '기록'))}</b>${dateTxt ? `<span class="d-tlp-date">${esc(dateTxt)}</span>` : ''}</span>
            <span class="d-tlp-sub">${esc([sub, note].filter(Boolean).join(' · '))}</span>
          </span>
          <span class="d-tlp-state">${on ? (st === 'explicit' ? '연결됨' : '자동') : '연결'}</span>
        </button>`;
    }).join('');
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-trip-modal d-trip-link-picker-modal" id="trip-link-picker-modal" role="dialog" aria-modal="true" aria-labelledby="trip-link-picker-title">
        <div class="modal-head"><h3 class="modal-title" id="trip-link-picker-title">🔗 기존 기록 연결 · <span id="trip-link-picker-tripname">${esc(tripRec.title || '여행')}</span></h3><button type="button" class="icon-btn" data-act="modal-close" id="trip-link-picker-close-x" aria-label="닫기">✕</button></div>
        <div class="modal-body">
          <div class="d-hint" id="trip-link-picker-hint">이 여행에 붙일 기록·맛집을 눌러 연결하세요. 연결된 항목을 다시 누르면 이 여행에서 빠져요(날짜로 자동 연결된 항목은 해제해도 기억해요).</div>
          <div class="d-tlp-list" id="trip-link-picker-list" role="group" aria-label="기록·맛집 연결 목록">${rows || `<div class="d-tripv-none" id="trip-link-picker-empty">아직 연결할 기록·맛집이 없어요</div>`}</div>
          <div class="modal-foot" style="margin-top:14px"><span class="spacer"></span><button type="button" class="btn btn-primary" data-act="modal-close" id="trip-link-picker-close-btn">완료</button></div>
        </div>
      </div></div>`;
  }
  async function toggleTripLinkItem(tripId, kind, id) {
    if (!tripId || !id || tripLinkBusy) return;
    const tr = (S.data.trips || []).find(x => x.id === tripId);
    if (!tr) return;
    const t = tripParse(tr);
    const isPlace = kind === 'place';
    const list = isPlace ? (S.data.places || []) : (S.data.memories || []);
    const m = list.find(x => x.id === id);
    if (!m) return;
    const meta = itemTripMeta(m);
    const st = tripLinkState(m, tripId, t);
    const on = st === 'explicit' || st === 'auto';
    let nextTripId = meta.tripId || '';
    let nextEx = (meta.tripEx || []).slice();
    if (on) {
      if (st === 'explicit') nextTripId = '';
      const sp = itemTripDateSpan(m);
      const ts = t.start, te = (t.end && t.end >= ts) ? t.end : ts;
      if (TRIP_YMD_RE.test(ts) && sp.s && sp.s <= te && sp.e >= ts) {
        if (!nextEx.includes(tripId)) nextEx.push(tripId); // 날짜 자동 연결로 다시 붙지 않게 제외 기억
      }
    } else {
      nextTripId = tripId;
      nextEx = nextEx.filter(x => x !== tripId);
    }
    tripLinkBusy = true;
    try {
      let payload;
      if (isPlace) {
        const p = placeParse(m);
        const co = placeRecordCoords(m);
        const urlInLoc = /(?:^|;)url=/.test(String(m.location || ''));
        const memoField = placeMemoEncode(p.memo, p.address, (!urlInLoc && p.url) ? p.url : '', { tripId: nextTripId, tripEx: nextEx, pin: p.pin });
        payload = {
          id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
          sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
          tag: PLACE_TAG, author_label: m.author_label || null, memo: memoField || null,
          lat: co ? co.lat : null, lng: co ? co.lng : null,
        };
      } else {
        const mm = memMemoParts(m.memo);
        payload = {
          id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
          sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
          tag: m.tag || null, author_label: m.author_label || null,
          memo: memMemoEncode(mm.memo, nextTripId, nextEx, mm.pin, mm.placeAddr, memExtraOfParts(mm)) || null,
        };
      }
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '여행 연결을 저장하지 못했어요');
      await loadData();
      rerenderPreserving();
      toast(on ? `‘${m.title || '기록'}’을(를) 이 여행에서 뺐어요` : `‘${m.title || '기록'}’을(를) 이 여행에 연결했어요`);
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '여행 연결을 저장하지 못했어요', true);
    } finally { tripLinkBusy = false; }
  }

  /* ═══════════════ v59 — 📷 여행 사진 갤러리 (trip-view 상단 · trip-edit 폼)
     · 장소·세부 기록과 무관하게 여행 자체에 찍은 사진을 모아 본다.
     · 기존 일반 기록·맛집과 같은 사진 파이프라인(MAX_W 1200 압축 · ledger_date_photo_add/delete · hydratePhotos · 라이트박스 스와이프)을 그대로 재사용.
     · DB 스키마 무변경: __trip__ 레코드의 기존 photos 연결을 그대로 쓴다. */
  /* ═══════════════ 📅 v72 — 여행 사진을 세부 일정·연결 항목에 참조 연결 (중복 업로드 0 · 봉투 옵셔널 키) ═══════════════ */
  function tripPhotoTargets(tripRec) {
    const t = tripParse(tripRec);
    const subs = subsFor(tripRec.id).filter(x => !isCandSub(x.s)).map(x => {
      const lbl = [subDayLabel(t.start, x.s.date), x.s.title || (isStaySub(x.s) ? '숙소' : '일정')].filter(Boolean).join(' · ');
      return { kind: 'sub', id: x.m.id, icon: subKindIcon2(x.s), title: x.s.title || (isStaySub(x.s) ? '숙소' : '세부 기록'), sub: lbl };
    });
    const links = tripLinkedItems(t, tripRec.id).map(it => ({ kind: 'link', id: it.id, icon: it.icon || '📌', title: it.title || '기록', sub: [tlMdShort(it.date), it.kind === 'place' ? '맛집' : '기록', it.linkState === 'explicit' ? '연결됨' : '기간 자동'].filter(Boolean).join(' · ') }));
    return { subs, links };
  }
  function tripPhotosSectionHTML(m, t) {
    const tp = t || tripParse(m);
    const gal = tripGalleryOf(m, tp); // v72 — 여행 자체 사진 + 세부 일정·연결 항목 사진을 중복 없이 모아 본다
    const coverId = tripCoverPhotoId(m, tp);
    const input = `<input type="file" id="trip-photo-input" class="d-exif-input" accept="image/*" multiple data-change="trip-photos" tabindex="-1" aria-hidden="true">`;
    if (!gal.length) {
      return `<section class="d-trip-photos-sec d-trip-photos-empty" id="trip-view-photos-sec" aria-label="여행 사진">
          <button type="button" class="d-trip-photos-cta" data-act="trip-photo-add" data-id="${esc(m.id)}" id="trip-photo-add-btn" aria-label="${esc(m.title || '여행')} 여행 사진 추가"><span class="d-trip-photos-ctatxt">📷 여행 사진</span><small>＋ 추가</small></button>
          ${input}
        </section>`;
    }
    /* v69 — ⭐ 대표 사진을 맨 앞에 배치(갤러리 순서 그대로) · 각 썸네일에 출처 뱃지 · 여행 자체 사진에만 「⭐ 대표」 버튼 */
    const subCount = gal.filter(g => g.src !== 'trip').length;
    return `<section class="d-trip-photos-sec" id="trip-view-photos-sec" aria-label="여행 사진">
        <div class="d-trip-photos-head">
          <span class="d-trip-photos-title">📷 여행 사진 <span class="cnt" id="trip-photo-count">${gal.length}장</span></span>
          <button type="button" class="d-trip-photos-add" data-act="trip-photo-add" data-id="${esc(m.id)}" id="trip-photo-add-btn">＋ 사진</button>
        </div>
        <div class="d-trip-photos-strip" id="trip-photo-strip">
          ${gal.map((g, idx) => {
            const own = g.src === 'trip';
            const isCover = own && g.id === coverId;
            return `<div class="d-trip-photo-cell${isCover ? ' is-cover' : ''}${own ? '' : ' is-' + g.src}" id="trip-photo-cell-${esc(g.id)}" data-photo-cell="${esc(g.id)}" data-src="${esc(g.src)}">
            <button type="button" class="d-trip-photo" data-act="photo-zoom" data-idx="${idx}" id="trip-photo-${esc(g.id)}" aria-label="${esc(m.title || '여행')} 사진 ${idx + 1} 크게 보기"><img data-photo="${esc(g.id)}" data-thumb="1" alt="${esc(m.title || '여행')} 사진 ${idx + 1}" loading="lazy" decoding="async"></button>
            ${g.label ? `<span class="d-trip-photo-src" title="출처: ${esc(g.label)}">${esc(g.label)}</span>` : ''}
            ${own ? `<button type="button" class="d-trip-cover-btn${isCover ? ' on' : ''}" data-act="trip-cover-set" data-id="${esc(m.id)}" data-photo-id="${esc(g.id)}" id="trip-cover-btn-${esc(g.id)}" aria-pressed="${isCover}" aria-label="${esc(m.title || '여행')} 사진 ${idx + 1} ${isCover ? '대표 사진' : '대표 사진으로 지정'}" title="${isCover ? '대표 사진' : '대표 사진으로 지정'}">${isCover ? '⭐ 대표' : '⭐'}</button>` : ''}
          </div>`; }).join('')}
        </div>
        ${subCount ? `<div class="d-trip-photos-note" id="trip-photo-note">🧩 세부 일정·연결 항목 사진 ${subCount}장이 함께 모여 있어요</div>` : ''}
        ${input}
      </section>`;
  }
  function tripPhotoPickHTML(m) {
    if (!(S.modal && S.modal.zoom && S.modal.photoPick)) return '';
    const tg = tripPhotoTargets(m);
    const gal = tripGalleryOf(m, tripParse(m));
    const ph = gal[Math.max(0, Math.min((S.modal && S.modal.photoIdx) || 0, gal.length - 1))];
    if (!ph) return '';
    const item = (x) => `<button type="button" class="lb-pick-item" data-act="trip-photo-assign" data-target-kind="${esc(x.kind)}" data-target-id="${esc(x.id)}" data-photo-id="${esc(ph.id)}" id="lb-pick-${esc(x.kind)}-${esc(x.id)}"><span class="ico" aria-hidden="true">${esc(x.icon)}</span><span>${esc(x.title)}<small>${esc(x.sub || '')}</small></span><span class="arr" aria-hidden="true">›</span></button>`;
    return `<div class="lb-pick" id="lb-photo-pick" role="dialog" aria-label="일정에 넣기 대상 선택" data-act="noop">
        <div class="lb-pick-head"><b>📅 어느 일정에 넣을까요?</b><button type="button" class="icon-btn" data-act="trip-photo-pick-close" id="lb-pick-close" aria-label="닫기">✕</button></div>
        <div class="lb-pick-sub">사진을 다시 올리지 않고 고른 일정·항목의 사진으로 연결해요</div>
        ${tg.subs.length ? `<div class="lb-pick-grp">🧩 이 여행의 세부 일정</div><div class="lb-pick-list">${tg.subs.map(item).join('')}</div>` : ''}
        ${tg.links.length ? `<div class="lb-pick-grp">🔗 연결된 맛집·기록</div><div class="lb-pick-list">${tg.links.map(item).join('')}</div>` : ''}
        ${(!tg.subs.length && !tg.links.length) ? `<div class="lb-pick-empty">연결할 세부 일정이나 맛집·기록이 없어요. 먼저 이 여행에 일정을 추가해 주세요.</div>` : ''}
      </div>`;
  }
  function tripLightboxHTML(m) {
    const gal = tripGalleryOf(m, tripParse(m)); // v72 — 모은 갤러리 기준으로 좌우 넘기기·카운터
    if (!(S.modal && S.modal.zoom) || !gal.length) return '';
    const idx = Math.max(0, Math.min((S.modal && S.modal.photoIdx) || 0, gal.length - 1));
    const ph = gal[idx]; if (!ph) return '';
    const own = ph.src === 'trip';
    const isCover = own && tripCoverPhotoId(m, tripParse(m)) === ph.id;
    const canPick = tripPhotoTargets(m).subs.length + tripPhotoTargets(m).links.length > 0;
    return `<div class="d-lightbox" id="photo-lightbox" data-act="photo-zoom-close" role="dialog" aria-label="사진 크게 보기">
        <button class="lb-close" data-act="photo-zoom-close" aria-label="크게 보기 닫기">✕</button>
        <div class="lb-stage" data-act="noop"><img data-photo="${esc(ph.id)}" alt="${esc(m.title || '여행')} 사진 ${idx + 1} 크게 보기" id="lightbox-img" decoding="async"></div>
        ${gal.length > 1 ? `<button class="lb-nav prev" data-act="photo-prev" aria-label="이전 사진">‹</button><button class="lb-nav next" data-act="photo-next" aria-label="다음 사진">›</button><span class="lb-counter">${idx + 1} / ${gal.length}</span>` : ''}
        ${ph.label ? `<span class="lb-src-tag" id="lightbox-src-tag">${esc(ph.label)}</span>` : ''}
        <div class="lb-tools" data-act="noop">
          <button type="button" class="lb-tool lb-tool-save" data-act="photo-save" data-photo-id="${esc(ph.id)}" data-idx="${idx}" id="lightbox-save-btn" aria-label="이 사진 기기에 저장">💾 저장</button>
          ${canPick ? `<button type="button" class="lb-tool${S.modal.photoPick ? ' on' : ''}" data-act="trip-photo-pick" data-photo-id="${esc(ph.id)}" id="trip-photo-pick-btn" aria-pressed="${!!S.modal.photoPick}">📅 일정에 넣기</button>` : ''}
        </div>
        ${tripPhotoPickHTML(m)}
        ${own ? `<button type="button" class="lb-cover${isCover ? ' on' : ''}" data-act="trip-cover-set" data-id="${esc(m.id)}" data-photo-id="${esc(ph.id)}" id="trip-cover-lightbox-btn" aria-pressed="${isCover}">${isCover ? '⭐ 대표 사진' : '⭐ 대표로 지정'}</button>
        <button type="button" class="lb-del" data-act="trip-photo-delete" data-id="${esc(ph.id)}" id="trip-photo-del-btn" aria-label="이 여행 사진 삭제">이 사진 삭제</button>` : ''}
      </div>`;
  }
  /* v72 — 고른 사진을 세부 일정(__sub__) photo_ids 또는 연결 맛집·기록(여행 photo_links)에 참조 연결 */
  let tripPhotoAssignBusy = false;
  async function assignTripPhoto(targetKind, targetId, photoId) {
    if (tripPhotoAssignBusy || !targetId || !photoId || !S.modal || S.modal.type !== 'trip-view') return;
    const trip = (S.data.trips || []).find(x => x.id === S.modal.id); if (!trip) return;
    const t = tripParse(trip);
    tripPhotoAssignBusy = true;
    try {
      if (targetKind === 'sub') {
        const rec = (S.data.subs || []).find(x => x.id === targetId); if (!rec) throw new Error('세부 일정을 찾을 수 없어요');
        const sx = subParse(rec);
        const ids = (sx.photo_ids || []).slice();
        if (ids.includes(photoId)) { toast('이미 이 일정에 연결된 사진이에요'); tripPhotoAssignBusy = false; return; }
        ids.push(photoId);
        const memo = subMemoEncode({ parentId: sx.parentId, time: sx.time, place: sx.place, memo: sx.memo, lat: sx.lat, lng: sx.lng, kind: sx.kind, order: sx.order, stayMin: sx.stayMin, stayType: sx.stayType, checkIn: sx.checkIn, checkOut: sx.checkOut, bookingNo: sx.bookingNo, url: sx.url, amount: sx.amount, addr: sx.addr, sido: sx.sido, sigungu: sx.sigungu, done: sx.done, doneAt: sx.doneAt, photoIds: ids });
        if (memo.length > 5000) throw new Error('저장할 내용이 너무 길어요');
        const r = await saveDateMemory({ id: rec.id, title: rec.title || sx.title || '세부 기록', start_date: rec.start_date || sx.date, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: rec.author_label || currentAuthor(), memo });
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '저장할 내용이 너무 길어요' : '일정에 연결하지 못했어요');
        if (S.modal) S.modal.photoPick = false;
        await loadData();
        renderModalKeepScroll();
        toast(`「${sx.title || '세부 기록'}」 일정 사진으로 연결했어요`);
      } else {
        const rec = (S.data.memories || []).find(x => x.id === targetId) || (S.data.places || []).find(x => x.id === targetId);
        if (!rec) throw new Error('연결할 기록을 찾을 수 없어요');
        const cur = (t.photoLinks && t.photoLinks[targetId]) || [];
        if (cur.includes(photoId)) { toast('이미 이 기록에 연결된 사진이에요'); tripPhotoAssignBusy = false; return; }
        const nextLinks = Object.assign({}, t.photoLinks || {}); nextLinks[targetId] = cur.concat([photoId]);
        const next = Object.assign({}, t, { pin: !!t.pin, photoLinks: nextLinks });
        const memo = tripMemoEncode(next);
        if (memo.length > 5000) throw new Error('저장할 내용이 너무 길어요');
        const payload = { id: trip.id, title: trip.title || '', start_date: t.start || trip.start_date, end_date: t.end || null, location: t.region ? t.region.slice(0, 200) : null, memo, tag: TRIP_TAG, author_label: trip.author_label || currentAuthor(), sido: null, sigungu: null };
        const r = await saveDateMemory(payload);
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '저장할 내용이 너무 길어요' : '일정에 연결하지 못했어요');
        if (S.modal) S.modal.photoPick = false;
        await loadData();
        renderModalKeepScroll();
        toast(`「${rec.title || '기록'}」 사진으로 연결했어요`);
      }
      tripPhotoAssignBusy = false;
    } catch (e) {
      tripPhotoAssignBusy = false;
      if (e instanceof AuthError) { authLost(); return; }
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '사진을 연결하지 못했어요', true);
    }
  }
  let tripCoverBusy = false;
  /* v69 — ⭐ 대표 사진(cover_id) 지정 — __trip__ 봉투의 cover_id 만 바꿔 저장(다른 필드·ord·photos 보존) */
  async function setTripCover(tripId, photoId) {
    if (tripCoverBusy || !tripId || !photoId) return;
    const m = (S.data.trips || []).find(x => x.id === tripId); if (!m) return;
    if (!(m.photos || []).some(p => p.id === photoId)) return;
    const t = tripParse(m);
    if (t.coverId === photoId) { toast('이미 대표 사진이에요'); return; }
    const next = Object.assign({}, t, { pin: !!t.pin, coverId: photoId });
    const memo = tripMemoEncode(next);
    if (memo.length > 5000) { toast('저장할 내용이 너무 길어요', true); return; }
    const payload = {
      id: m.id, title: m.title || '', start_date: t.start || m.start_date, end_date: t.end || null,
      location: t.region ? t.region.slice(0, 200) : null, memo, tag: TRIP_TAG,
      author_label: m.author_label || currentAuthor(), sido: null, sigungu: null,
    };
    tripCoverBusy = true;
    try {
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '대표 사진을 저장하지 못했어요');
      await loadData();
      tripCoverBusy = false;
      rerenderPreserving();
      toast('⭐ 대표 사진으로 지정했어요');
    } catch (e) {
      if (e instanceof AuthError) { tripCoverBusy = false; authLost(); return; }
      tripCoverBusy = false;
      try { await loadData(); } catch (e2) { }
      toast(e && e.message ? e.message : '대표 사진을 저장하지 못했어요', true);
    }
  }
  let tripPhotoBusy = false;
  /* trip-view 갤러리에서 바로 추가한 사진 — 압축/미리보기는 addPhotoFiles, 업로드·삭제는 일반 기록과 같은 RPC */
  async function addTripPhotos(files, tripId) {
    if (tripPhotoBusy || !tripId) return;
    const rec = (S.data.trips || []).find(x => x.id === tripId); if (!rec) return;
    const list = Array.from(files || []); if (!list.length) return;
    const d = { id: tripId, existingPhotos: (rec.photos || []).slice(), removedPhotoIds: new Set(), newPhotos: [], busy: false, compressing: false, progress: '' };
    S.tripPhotoDraft = d;
    await addPhotoFiles(list, d);
    const totalNew = d.newPhotos.length;
    if (!totalNew) { if (S.tripPhotoDraft === d) S.tripPhotoDraft = null; return; }
    tripPhotoBusy = true;
    try {
      let up = 0;
      while (d.newPhotos.length) {
        const ph = d.newPhotos[0];
        d.progress = `사진 ${up + 1}/${totalNew} 저장 중…`;
        if (S.modal && S.modal.type === 'trip-view' && S.modal.id === tripId) renderModalKeepScroll();
        const rr = await rpc('ledger_date_photo_add', { p_token: S.token, p_memory_id: tripId, p_data: ph.base64, p_thumb: ph.thumbBase64, p_mime: 'image/jpeg', p_width: ph.width, p_height: ph.height });
        if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
        d.existingPhotos.push(rr.photo);
        d.newPhotos.shift();
        up++;
        try { URL.revokeObjectURL(ph.url); URL.revokeObjectURL(ph.thumbUrl); } catch (e) { }
      }
      if (S.tripPhotoDraft === d) S.tripPhotoDraft = null;
      await loadData();
      if (S.modal && S.modal.type === 'trip-view' && S.modal.id === tripId) renderModalKeepScroll();
      toast(`여행 사진 ${totalNew}장을 추가했어요`);
    } catch (e) {
      if (e instanceof AuthError) { tripPhotoBusy = false; authLost(); return; }
      for (const p of d.newPhotos || []) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e2) { } }
      if (S.tripPhotoDraft === d) S.tripPhotoDraft = null;
      try { await loadData(); } catch (e2) { }
      if (S.modal && S.modal.type === 'trip-view' && S.modal.id === tripId) renderModalKeepScroll();
      toast(e && e.message ? e.message : '여행 사진을 저장하지 못했어요', true);
    } finally { tripPhotoBusy = false; }
  }
  async function deleteTripPhoto(photoId) {
    const m = (S.modal && S.modal.type === 'trip-view') ? (S.data.trips || []).find(x => x.id === S.modal.id) : null;
    if (!m || !photoId) return;
    if (!confirm('이 여행 사진을 삭제할까요?\n(되돌릴 수 없어요)')) return;
    try {
      const rr = await rpc('ledger_date_photo_delete', { p_token: S.token, p_id: photoId });
      if (!rr || (!rr.ok && rr.error !== 'not_found')) throw new Error('사진을 삭제하지 못했어요');
      dropPhotoCache([photoId]);
      await loadData();
      const g2 = (S.data.trips || []).find(x => x.id === m.id);
      const n = g2 ? tripGalleryOf(g2, tripParse(g2)).length : 0;
      if (S.modal) { S.modal.photoPick = false; S.modal.photoIdx = Math.max(0, Math.min((S.modal.photoIdx || 0), Math.max(0, n - 1))); if (!(g2 && (g2.photos || []).length + (n - (g2.photos || []).length))) S.modal.zoom = false; if (S.modal.photoIdx > Math.max(0, n - 1)) S.modal.zoom = false; }
      renderModalKeepScroll();
      toast('여행 사진을 삭제했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '사진을 삭제하지 못했어요', true);
    }
  }

  /* 🧳 여행 상세 모달 — 📅 일정 단일 타임라인 · 체크리스트 바로 체크 토글(즉시 DB 저장) · 수정/삭제 */
  /* v67 — 트리플식 여행 상세 「＋ 이 날에 추가」 시트: ⚙️ 일정 · 🍽️ 맛집·카페 · 📝 기록 · 🏨 숙소 · 📷 사진 (해당 DAY 날짜 자동 채움) */
  function tripAddSheetHTML(m, t) {
    if (!S.tripAddSheet) return '';
    const days = subParentDateList(m.id);
    const cur = (S.subDay && S.subDay[m.id]) || 'all';
    const sel = (TRIP_YMD_RE.test(String(cur))) ? String(cur) : (days[0] || t.start || todayKST());
    const lbl = subDayLabel(t.start || sel, sel);
    return `<div class="d-tripadd-backdrop" id="trip-day-add-backdrop" data-act="trip-day-add-close"></div>
        <div class="d-tripadd-sheet" id="trip-day-add-sheet" role="menu" aria-label="${esc(lbl)} 에 추가">
          <div class="d-tripadd-head"><b id="trip-day-add-title">＋ ${esc(lbl)}${tlMdShort(sel) ? ` · ${esc(tlMdShort(sel))}` : ''} 에 추가</b><button type="button" class="icon-btn" data-act="trip-day-add-close" id="trip-day-add-close" aria-label="닫기">✕</button></div>
          <div class="d-tripadd-grid">
            <button type="button" class="d-tripadd-opt" role="menuitem" data-act="sub-add" data-parent-kind="trip" data-parent-id="${esc(m.id)}" data-date="${esc(sel)}" id="trip-day-add-sub"><span class="ico" aria-hidden="true">🗓️</span><span>일정</span></button>
            <button type="button" class="d-tripadd-opt" role="menuitem" data-act="trip-add-place" data-id="${esc(m.id)}" data-date="${esc(sel)}" id="trip-day-add-place"><span class="ico" aria-hidden="true">🍽️</span><span>맛집·카페</span></button>
            <button type="button" class="d-tripadd-opt" role="menuitem" data-act="trip-add-mem" data-id="${esc(m.id)}" data-date="${esc(sel)}" id="trip-day-add-mem"><span class="ico" aria-hidden="true">📝</span><span>기록</span></button>
            <button type="button" class="d-tripadd-opt" role="menuitem" data-act="stay-add" data-parent-kind="trip" data-parent-id="${esc(m.id)}" data-date="${esc(sel)}" id="trip-day-add-stay"><span class="ico" aria-hidden="true">🏨</span><span>숙소</span></button>
            <button type="button" class="d-tripadd-opt" role="menuitem" data-act="trip-photo-add" data-id="${esc(m.id)}" id="trip-day-add-photo"><span class="ico" aria-hidden="true">📷</span><span>사진</span></button>
          </div>
        </div>`;
  }
  function tripDetailModalHTML(m) {
    const t = tripParse(m);
    const today = todayKST();
    const dd = tripDDayInfo(t, today);
    const ended = !isTripActive(t);
    const pg = tripProgress(t);
    const cost = tripCostTotal(m.id);
    const rangeTxt = tripRangeText(t);
    const chkRows = (t.checklist || []).map((c, i) => `<div class="d-tripv-chk${c.done ? ' done' : ''}" id="trip-chk-row-${i}" data-idx="${i}">
        <button type="button" class="d-check-box${c.done ? ' on' : ''}" data-act="trip-check-toggle" data-id="${esc(m.id)}" data-idx="${i}" id="trip-chk-box-${i}" role="checkbox" aria-checked="${c.done}" aria-label="${esc(c.text)} ${c.done ? '체크 해제' : '완료 체크'}"${tripBusy ? ' disabled' : ''}>${c.done ? '✓' : ''}</button>
        <span class="d-tripv-chk-text">${esc(c.text)}</span>
      </div>`).join('');
    /* v60 — 체크리스트 0개일 때는 큰 빈 박스 대신 1줄 슬림 바(🎒 여행 준비물 · 수정에서 추가 › → 수정 모달) */
    const chkBody = pg.total
      ? `<div class="d-tripv-prog" id="trip-view-prog"><div class="d-check-prog-top"><b id="trip-view-prog-text">준비물 ${pg.done} / ${pg.total}</b><span>${pg.pct}%</span></div><div class="d-check-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${pg.total}" aria-valuenow="${pg.done}" aria-label="체크리스트 진행률"><i style="width:${pg.pct}%"></i></div></div>
          <div class="d-tripv-chklist" id="trip-view-checklist">${chkRows}</div>`
      : '';
    /* v67 — 준비물은 접힘 섹션(⋯ 메뉴 「준비물 보기」로도 열림) · 0개일 때는 1줄 슬림 바 */
    const chkSecHtml = pg.total
      ? `<details class="d-tripv-fold" id="trip-view-chk-fold">
          <summary class="d-tripv-foldsum" id="trip-view-chk-sum"><span class="d-tripv-foldico" aria-hidden="true">🎒</span><b>여행 준비물</b><span class="d-tripv-foldmeta" id="trip-view-chk-meta">${pg.done} / ${pg.total} · ${pg.pct}%</span><span class="d-tripv-foldarr" aria-hidden="true">▾</span></summary>
          <div class="d-tripv-foldbody">${chkBody}</div>
        </details>`
      : `<section class="d-tripv-sec d-tripv-chk-sec-empty" id="trip-view-chk-sec" aria-label="체크리스트">
          <button type="button" class="d-tripv-chkslim" data-act="trip-edit" data-id="${esc(m.id)}" id="trip-view-chk-empty" aria-label="🎒 여행 준비물 추가 (여행 수정 열기)"><span class="d-tripv-chkslim-txt">🎒 여행 준비물</span><small>수정에서 추가 ›</small></button>
        </section>`;
    /* v56 — 흩어졌던 보조 기능 버튼을 우상단 「⋯」 더보기 메뉴로 수납 · v67 복잡한 기능은 모두 이 메뉴 안으로(기능 삭제 0) */
    const sortOk = sortCandidatesFor(m.id).groups.length > 0;
    const tripMenu = [
      dvMenuItem('🌤️', '날씨 보기', `data-act="trip-fold-open" data-fold="trip-view-weather-fold"`, 'trip-view-weather-btn'),
      dvMenuItem('🎒', '준비물 보기', `data-act="trip-fold-open" data-fold="trip-view-chk-fold"`, 'trip-view-chk-btn'),
      dvMenuItem('📸', '실제 기록 보기', `data-act="trip-view-mode" data-id="${esc(m.id)}" data-val="record"`, 'trip-view-mode-record-btn'),
      dvMenuItem('🔁', '나란히 비교', `data-act="trip-view-mode" data-id="${esc(m.id)}" data-val="compare"`, 'trip-view-mode-compare-btn'),
      dvMenuItem('🗓️', '일정 타임라인', `data-act="trip-view-mode" data-id="${esc(m.id)}" data-val="plan"`, 'trip-view-mode-plan-btn'),
      dvMenuItem('📤', '공유하기', `data-act="share-open" data-kind="trip" data-id="${esc(m.id)}"`, 'trip-view-share-btn'),
      dvMenuItem('🍽️', '맛집·카페 추가', `data-act="trip-add-place" data-id="${esc(m.id)}"`, 'trip-add-place-btn'),
      dvMenuItem('📸', '기록·장소 추가', `data-act="trip-add-mem" data-id="${esc(m.id)}"`, 'trip-add-mem-btn'),
      dvMenuItem('🔗', '기존 기록 연결', `data-act="trip-link-picker" data-id="${esc(m.id)}"`, 'trip-link-picker-btn'),
      dvMenuItem('📷', '여행 사진 추가', `data-act="trip-photo-add" data-id="${esc(m.id)}"`, 'trip-menu-photo-add-btn'),
      dvMenuItem('📍', '가볼 후보 추가', `data-act="cand-add" data-parent-kind="trip" data-parent-id="${esc(m.id)}"`, 'trip-cand-add-btn'),
      dvMenuItem('📝', '코스 한 번에 등록', `data-act="course-add" data-parent-kind="trip" data-parent-id="${esc(m.id)}"`, 'trip-course-add-btn'),
      dvMenuItem('📸', '사진 묶음 등록', `data-act="photo-batch-add" data-parent-kind="trip" data-parent-id="${esc(m.id)}"`, 'trip-photo-batch-btn'),
      dvMenuItem('🗺️', '동선 지도', `data-act="route-map" data-parent-kind="trip" data-parent-id="${esc(m.id)}"`, 'trip-route-map-btn'),
      sortOk ? dvMenuItem('🧭', '동선 정렬', `data-act="sub-sort-open" data-parent-id="${esc(m.id)}"`, 'sub-sort-btn-' + m.id) : '',
      dvMenuItem('🖼️', '요약 포토카드', `data-act="trip-summary" data-parent-kind="trip" data-parent-id="${esc(m.id)}"`, 'trip-summary-btn'),
      dvMenuItem('✅', '공용 체크리스트', `data-act="check-open" data-from="trip-view" data-id="${esc(m.id)}" aria-label="같이 쓰는 공용 체크리스트 열기"`, 'trip-view-check-btn'),
      dvMenuItem('📋', '복제해서 새 여행', `data-act="trip-dup-open" data-kind="trip" data-id="${esc(m.id)}"${tripBusy ? ' disabled' : ''}`, 'trip-view-dup-btn'),
      dvMenuItem('🗑️', '삭제', `data-act="trip-delete" data-id="${esc(m.id)}"${tripBusy ? ' disabled' : ''}`, 'trip-view-del-btn'),
    ];
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-trip-modal d-trip-modal-triple" id="trip-view-modal" role="dialog" aria-modal="true" aria-labelledby="trip-view-title">
        <div class="modal-head d-dv-head">
          <h3 class="modal-title" id="trip-view-title">🧳 <span id="trip-view-name">${esc(m.title || '여행')}</span></h3>
          <div class="d-dv-headbtns">
            ${dvMoreMenuHTML('trip-view', tripMenu)}
            <button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="trip-view-close-x">✕</button>
          </div>
        </div>
        <div class="modal-body">
          <div class="d-tripv-hero${ended ? ' is-ended' : ''}" id="trip-view-hero">
            <span class="d-tripv-dday ${esc(dd.cls)}" id="trip-view-dday">${esc(dd.text)}</span>
            <div class="d-tripv-heroinfo">
              ${rangeTxt ? `<div class="d-tripv-date" id="trip-view-date">🗓️ ${esc(rangeTxt)}</div>` : ''}
              ${t.region ? `<div class="d-tripv-region" id="trip-view-region">📍 ${esc(t.region)}</div>` : ''}
              <div class="d-tripv-by">✍️ ${esc(shownAuthor(m.author_label) || currentAuthor())}</div>
            </div>
            <button type="button" class="d-pin-btn d-trip-pin-btn${t.pin ? ' on' : ''}" data-act="pin-toggle" data-kind="trip" data-id="${esc(m.id)}" id="trip-pin-btn" aria-pressed="${!!t.pin}" aria-label="${t.pin ? '즐겨찾기 해제' : '즐겨찾기에 고정'}" title="${t.pin ? '즐겨찾기 해제' : '즐겨찾기 고정'}">${t.pin ? '⭐' : '☆'}</button>
          </div>
          <div class="d-tripv-statusrow" id="trip-view-statusrow">
            <span class="d-tripv-status ${ended ? 'ended' : 'active'}" id="trip-view-status">${ended ? '🏁 다녀옴' : '🧳 여행 중'}</span>
            <button type="button" class="d-tripv-endchip${ended ? ' restore' : ''}" data-act="trip-end-toggle" data-id="${esc(m.id)}" data-ended="${ended ? '1' : '0'}" id="trip-view-end-btn" aria-pressed="${ended}" aria-label="${ended ? '여행 다시 여행 중으로 되돌리기' : '여행 끝내기'}"${tripBusy ? ' disabled' : ''}>${ended ? '↺ 되돌리기' : '끝내기'}</button>
            <span class="spacer"></span>
            ${cost.count ? `<span class="d-tripv-cost" id="trip-view-cost" aria-label="여행 경비 합계 ${esc(fmtWon(cost.total))}">💸 총 ${esc(fmtWon(cost.total))}</span>` : ''}
          </div>
          ${tripPhotosSectionHTML(m, t)}
          ${t.note ? `<div class="d-view-memo d-tripv-note" id="trip-view-note">${esc(t.note)}</div>` : ''}
          <details class="d-tripv-fold d-tripv-weather-fold" id="trip-view-weather-fold">
            <summary class="d-tripv-foldsum" id="trip-view-weather-sum"><span class="d-tripv-foldico" aria-hidden="true">🌤️</span><b>날씨</b><span class="d-tripv-foldmeta">날짜별 예보</span><span class="d-tripv-foldarr" aria-hidden="true">▾</span></summary>
            <div class="d-tripv-foldbody"><div class="d-weather" id="trip-weather" data-wx-state="loading"><div class="d-weather-inner"><span class="d-weather-note">🌤️ 날씨 불러오는 중…</span></div></div></div>
          </details>
          ${tripSubSectionHTML(m)}
          ${chkSecHtml}
          ${tripAddSheetHTML(m, t)}
          <div class="modal-foot d-tripv-foot" style="margin-top:16px">
            <span class="spacer"></span>
            <button type="button" class="btn btn-primary" data-act="trip-edit" data-id="${esc(m.id)}" id="trip-view-edit-btn"${tripBusy ? ' disabled' : ''}>수정</button>
          </div>
        </div>
      </div></div>${tripLightboxHTML(m)}${tripQuickSheetHTML(m)}`;
  }

  /* 🧳 여행 만들기·수정 모달 — 제목 · 출발일~도착일 · 지역 · 메모 · 일정 계획(일자별 항목 추가·삭제) · 체크리스트(항목 추가·체크 토글·삭제) */
  function tripDraftDays(d) {
    const base = tripDayCount({ start: d.start, end: d.end });
    const maxPlan = (d.plan || []).reduce((m, p) => Math.max(m, Number(p.day) || 1), 1);
    return Math.min(60, Math.max(1, base, maxPlan));
  }
  function tripEditModalHTML() {
    const d = S.tripDraft; if (!d) return '';
    const isNew = !d.id;
    const dis = d.busy ? 'disabled' : '';
    const days = tripDraftDays(d);
    const visibleExisting = (d.existingPhotos || []).filter(p => !(d.removedPhotoIds && d.removedPhotoIds.has(p.id)));
    const newPhotos = d.newPhotos || [];
    const photoCount = visibleExisting.length + newPhotos.length;
    let planHtml = '';
    for (let day = 1; day <= days; day++) {
      const rows = (d.plan || []).map((p, i) => ({ p, i })).filter(x => (Number(x.p.day) || 1) === day);
      const dateTxt = TRIP_YMD_RE.test(d.start || '') ? shortDate(addDaysDs(d.start, day - 1)) : '';
      planHtml += `<div class="d-tripd-day" id="trip-day-${day}">
          <div class="d-tripd-dayhead"><b>Day ${day}</b>${dateTxt ? `<span>${esc(dateTxt)}</span>` : ''}<button type="button" class="d-tripd-miniadd" data-act="trip-plan-add" data-day="${day}" id="trip-plan-add-${day}" ${dis}>＋ 일정 추가</button></div>
          ${rows.length ? rows.map(x => `<div class="d-tripd-row">
              <input class="input d-tripd-input" type="text" maxlength="120" data-tp-idx="${x.i}" id="trip-plan-input-${x.i}" value="${esc(x.p.text || '')}" placeholder="예: 14:00 체크인 · 저녁 흑임자 콩국수" autocomplete="off" aria-label="Day ${day} 일정 ${x.i + 1}" ${dis}>
              <button type="button" class="d-tripd-del" data-act="trip-plan-del" data-idx="${x.i}" id="trip-plan-del-${x.i}" aria-label="일정 삭제" ${dis}>✕</button>
            </div>`).join('') : `<div class="d-tripd-none">이 날의 일정이 없어요</div>`}
        </div>`;
    }
    const chkRows = (d.checklist || []).map((c, i) => `<div class="d-tripd-chkrow${c.done ? ' done' : ''}" id="trip-chk-edit-row-${i}">
        <button type="button" class="d-check-box${c.done ? ' on' : ''}" data-act="trip-chk-toggle" data-idx="${i}" id="trip-chk-toggle-${i}" role="checkbox" aria-checked="${c.done}" aria-label="${esc(c.text || '항목')} 체크" ${dis}>${c.done ? '✓' : ''}</button>
        <input class="input d-tripd-input" type="text" maxlength="60" data-tc-idx="${i}" id="trip-chk-input-${i}" value="${esc(c.text || '')}" placeholder="예: 충전기 · 세면도구" autocomplete="off" aria-label="체크리스트 항목 ${i + 1}" ${dis}>
        <button type="button" class="d-tripd-del" data-act="trip-chk-del" data-idx="${i}" id="trip-chk-del-${i}" aria-label="체크리스트 항목 삭제" ${dis}>✕</button>
      </div>`).join('');
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-trip-edit-modal" id="trip-edit-modal" role="dialog" aria-modal="true" aria-labelledby="trip-edit-title">
        <div class="modal-head"><h3 class="modal-title" id="trip-edit-title">${isNew ? '🧳 여행 만들기' : '🧳 여행 수정'}</h3><button type="button" class="icon-btn" data-act="trip-cancel" aria-label="닫기" ${dis}>✕</button></div>
        <div class="modal-body">
          <div class="field"><label for="trip-title">여행 제목 <span class="d-req">*</span></label><input class="input" id="trip-title" type="text" maxlength="80" data-td="title" value="${esc(d.title || '')}" placeholder="예: 강화도 겨울 1박 2일" autocomplete="off" ${dis}></div>
          <div class="d-tripd-dates">
            <div class="field"><label for="trip-start">출발일 <span class="d-req">*</span></label><input class="input" id="trip-start" type="date" data-td="start" value="${esc(d.start || '')}" ${dis}></div>
            <div class="field"><label for="trip-end">도착일</label><input class="input" id="trip-end" type="date" data-td="end" value="${esc(d.end || d.start || '')}" ${dis}></div>
            <div class="field d-tripd-endtime"><label for="trip-end-time">종료 시각 <span class="d-opt">(선택)</span></label><input class="input" id="trip-end-time" type="time" data-td="endTime" value="${esc(d.endTime || '')}" ${dis}></div>
          </div>
          <div class="d-hint" id="trip-endtime-hint">종료 시각을 넣으면 도착일 그 시각이 지난 뒤 자동으로 다녀옴으로 바뀌어요 · 상세의 「여행 끝내기」로 직접 끝낼 수도 있어요</div>
          <div class="field"><label for="trip-region">지역 <span class="d-opt">(선택)</span></label><input class="input" id="trip-region" type="text" maxlength="80" data-td="region" value="${esc(d.region || '')}" placeholder="예: 인천 강화군" autocomplete="off" ${dis}></div>
          <div class="field"><label for="trip-note">메모 <span class="d-opt">(선택)</span></label><input class="input" id="trip-note" type="text" maxlength="1000" data-td="note" value="${esc(d.note || '')}" placeholder="예: 877 스테이 · 렌터카" autocomplete="off" ${dis}></div>
          <section class="d-tripv-sec" id="trip-edit-plan-sec" aria-label="일정 계획">
            <h4 class="d-tripv-sechead">🗓️ 일정 계획 <span class="d-tripv-secsub">일자별로 추가</span></h4>
            <div id="trip-edit-plan">${planHtml}</div>
          </section>
          <section class="d-tripv-sec" id="trip-edit-chk-sec" aria-label="체크리스트">
            <h4 class="d-tripv-sechead">✅ 체크리스트 <span class="d-tripv-secsub">짐·준비물</span></h4>
            <div class="d-tripd-chklist" id="trip-edit-chklist">${chkRows || `<div class="d-tripd-none" id="trip-edit-chk-empty">아직 체크리스트 항목이 없어요</div>`}</div>
            <div class="d-tripd-addrow">
              <input class="input d-tripd-input" id="trip-chk-add-input" type="text" maxlength="60" data-td="chkAdd" value="${esc(d.chkAdd || '')}" placeholder="짐·준비물 입력 (예: 충전기)" autocomplete="off" aria-label="체크리스트 항목 입력" ${dis}>
              <button type="button" class="btn btn-primary btn-sm d-tripd-addbtn" data-act="trip-chk-add" id="trip-chk-add-btn" ${dis}>추가</button>
            </div>
          </section>
          <section class="d-tripv-sec d-tripd-photo-sec" id="trip-edit-photo-sec" aria-label="여행 사진">
            <h4 class="d-tripv-sechead">📷 여행 사진 <span class="d-tripv-secsub" id="trip-edit-photo-count">${photoCount}장</span></h4>
            <div class="d-photo-grid d-trip-edit-photo-grid" id="trip-edit-photo-grid">
              ${visibleExisting.map(p => `<div class="d-photo-item${d.coverId === p.id ? ' is-cover' : ''}" data-photo-item="${p.id}"><img data-photo="${p.id}" data-thumb="1" alt="기존 여행 사진" loading="lazy" decoding="async"><button type="button" class="d-photo-coverbtn${d.coverId === p.id ? ' on' : ''}" data-act="trip-cover-draft" data-id="${p.id}" id="trip-cover-draft-${p.id}" aria-pressed="${d.coverId === p.id}" aria-label="${d.coverId === p.id ? '대표 사진' : '대표 사진으로 지정'}" title="${d.coverId === p.id ? '대표 사진' : '대표 사진으로 지정'}">${d.coverId === p.id ? '⭐' : '☆'}</button><button type="button" data-act="trip-photo-remove-existing" data-id="${p.id}" aria-label="사진 삭제" ${dis}>✕</button></div>`).join('')}
              ${newPhotos.map((p, i) => `<div class="d-photo-item" data-new-photo="${i}"><img src="${p.thumbUrl}" alt="새 사진 ${i + 1}" loading="lazy" decoding="async"><button type="button" data-act="trip-photo-remove-new" data-idx="${i}" aria-label="사진 삭제" ${dis}>✕</button></div>`).join('')}
              <label class="d-add-photo"><input type="file" id="trip-edit-photo-input" accept="image/*" multiple data-change="trip-edit-photos" ${dis}><span>＋ 사진 추가</span></label>
            </div>
            ${d.compressing ? `<div class="d-progress">사진 처리 중…</div>` : ''}
          </section>
          <div class="modal-foot">
            ${!isNew ? `<button type="button" class="btn btn-danger" data-act="trip-delete" data-id="${esc(d.id)}" id="trip-form-del-btn" ${dis}>삭제</button><span class="spacer"></span>` : ''}
            <button type="button" class="btn" data-act="trip-cancel" ${dis}>취소</button>
            <button type="button" class="btn btn-primary" data-act="trip-save" id="trip-save-btn" ${dis}>${d.busy ? '저장 중…' : (isNew ? '여행 만들기' : '저장')}</button>
          </div>
        </div>
      </div></div>`;
  }

  function openTripCreate() {
    const today = todayKST();
    S.tripDraft = { id: null, title: '', start: today, end: today, endTime: '', region: '', note: '', plan: [], checklist: [], chkAdd: '', existingPhotos: [], removedPhotoIds: new Set(), newPhotos: [], compressing: false, progress: '', author_label: currentAuthor(), pin: false, endedAt: '', coverId: '', busy: false };
    S.modal = { type: 'trip-edit' };
    pushHist('modal:trip-edit');
    renderModal();
    // v37: 모달 오픈 시 자동 제목 포커스(키보드 자동 팝업) 제거
  }
  function openTripEdit(id) {
    const m = (S.data.trips || []).find(x => x.id === id); if (!m) return;
    const t = tripParse(m);
    S.tripDraft = {
      id: m.id, title: m.title || '', start: t.start || todayKST(), end: t.end || t.start || todayKST(), endTime: t.endTime || '', region: t.region || '', note: t.note || '',
      plan: t.plan.map(p => ({ day: p.day || 1, text: p.text })), checklist: t.checklist.map(c => ({ text: c.text, done: !!c.done })), chkAdd: '',
      existingPhotos: (m.photos || []).slice(), removedPhotoIds: new Set(), newPhotos: [], compressing: false, progress: '',
      author_label: m.author_label || currentAuthor(), pin: !!t.pin, endedAt: t.endedAt || '', coverId: t.coverId || '', backFrom: (S.modal && S.modal.type === 'trip-view' && S.modal.from) || '', busy: false,
    };
    S.modal = { type: 'trip-edit' };
    pushHist('modal:trip-edit');
    renderModal();
  }
  function openTripView(id, backTo) {
    const m = (S.data.trips || []).find(x => x.id === id);
    if (!m) { toast('여행을 찾을 수 없어요', true); return; }
    // v67 — 트리플 스타일: 여행을 열면 첫 DAY 탭부터(전체 탭도 있음)
    if (!S.subDay) S.subDay = {};
    const dts = subParentDateList(id);
    S.subDay[id] = dts.length ? dts[0] : 'all';
    S.tripAddSheet = false;
    S.modal = { type: 'trip-view', id };
    if (backTo) S.modal.backTo = backTo;
    pushHist('modal:trip-view');
    renderModal();
  }
  async function saveTripDraft() {
    const d = S.tripDraft; if (!d || d.busy) return;
    const title = String(d.title || '').trim();
    if (!title) { toast('여행 제목을 입력해 주세요', true); const el = $('#trip-title'); if (el) { try { el.focus(); } catch (e) { } } return; }
    if (title.length > 80) { toast('여행 제목은 80자 이하로 입력해 주세요', true); return; }
    const today = todayKST();
    const start = TRIP_YMD_RE.test(String(d.start || '')) ? String(d.start) : today;
    let end = TRIP_YMD_RE.test(String(d.end || '')) ? String(d.end) : start;
    if (end < start) end = start;
    const region = String(d.region || '').trim();
    if (region.length > 80) { toast('지역은 80자 이하로 입력해 주세요', true); return; }
    const note = String(d.note || '').trim();
    if (note.length > 1000) { toast('메모는 1000자 이하로 입력해 주세요', true); return; }
    const plan = (d.plan || []).map(p => ({ day: Math.max(1, Math.round(Number(p.day) || 1)), text: String(p.text || '').trim() })).filter(p => p.text);
    if (plan.some(p => p.text.length > 120)) { toast('일정 항목은 120자 이하로 입력해 주세요', true); return; }
    const checklist = (d.checklist || []).map(c => ({ text: String(c.text || '').trim(), done: !!c.done })).filter(c => c.text);
    if (checklist.some(c => c.text.length > 60)) { toast('체크리스트 항목은 60자 이하로 입력해 주세요', true); return; }
    const rec = d.id ? (S.data.trips || []).find(x => x.id === d.id) : null;
    // v63 — 기존 여행의 연결 항목 수동 순서(tripParse.ord)를 수정 저장에서도 보존한다
    const prevOrd = rec ? tripParse(rec).ord : null;
    // v67 — 종료 시각(HH:MM 선택) · 수동 종료 시각(ended_at) 보존
    const endTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(d.endTime || '').trim()) ? String(d.endTime).trim() : '';
    const endedAt = rec ? (tripParse(rec).endedAt || '') : '';
    const prevPhotoLinks = rec ? (tripParse(rec).photoLinks || {}) : {}; // v72 — 사진 연결 보존
    // v69 — 대표 사진(cover_id): 남아 있는 기존 사진일 때만 보존
    const removedSet = d.removedPhotoIds || new Set();
    const visiblePhotoIds = (d.existingPhotos || []).filter(p => !removedSet.has(p.id)).map(p => p.id);
    const coverId = (d.coverId && visiblePhotoIds.includes(d.coverId)) ? d.coverId : '';
    const memo = tripMemoEncode({ start, end, region, note, plan, checklist, pin: d.pin, ord: prevOrd, endTime, endedAt, coverId, photoLinks: prevPhotoLinks });
    if (memo.length > 5000) { toast('일정·체크리스트가 너무 많아요. 항목을 줄여 주세요', true); return; }
    const payload = {
      title, start_date: start, end_date: end, location: region ? region.slice(0, 200) : null, memo,
      tag: TRIP_TAG, author_label: (rec && rec.author_label) || d.author_label || currentAuthor(), sido: null, sigungu: null,
    };
    const wasEdit = !!d.id;
    if (d.id) payload.id = d.id;
    d.busy = true; renderModalKeepScroll();
    try {
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '여행을 저장하지 못했어요');
      d.busy = false;
      const savedTripId = (r.memory && r.memory.id) || d.id || null;
      const backFrom = d.backFrom || '';
      const afterPick = d.afterPick || null; // v53 — 여행에 넣기에서 「새 여행」으로 들어온 경우
      // v59 — 📷 여행 사진 저장 (일반 기록과 같은 ledger_date_photo_add/delete 파이프라인 · __trip__ 레코드 photos)
      if (savedTripId) {
        const totalNew = (d.newPhotos || []).length;
        let up = 0;
        while (d.newPhotos && d.newPhotos.length) {
          const ph = d.newPhotos[0];
          d.progress = `사진 ${up + 1}/${totalNew} 저장 중…`; renderModalKeepScroll();
          const rr = await rpc('ledger_date_photo_add', {
            p_token: S.token, p_memory_id: savedTripId, p_data: ph.base64, p_thumb: ph.thumbBase64,
            p_mime: 'image/jpeg', p_width: ph.width, p_height: ph.height,
          });
          if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
          if (!d.existingPhotos) d.existingPhotos = [];
          d.existingPhotos.push(rr.photo);
          d.newPhotos.shift(); up++;
          try { URL.revokeObjectURL(ph.url); URL.revokeObjectURL(ph.thumbUrl); } catch (e) { }
        }
        for (const pid of [...(d.removedPhotoIds || [])]) {
          const rr = await rpc('ledger_date_photo_delete', { p_token: S.token, p_id: pid });
          if (rr && (rr.ok || rr.error === 'not_found')) { d.removedPhotoIds.delete(pid); dropPhotoCache([pid]); }
          else throw new Error('사진을 삭제하지 못했어요');
        }
      }
      S.tripDraft = null;
      await loadData();
      if (!wasEdit && afterPick && savedTripId) {
        // v53 — 새 여행을 만들자마자 선택한 항목을 모두 이 여행에 연결(tripId)한다
        const newTrip = (S.data.trips || []).find(x => x.id === savedTripId);
        let linked = 0;
        if (newTrip) {
          try {
            const ar = await applyTripItemsToTrip(newTrip, afterPick.items || [], 'link', true);
            linked = ar.count;
          } catch (e) { if (e instanceof AuthError) { authLost(); return; } }
        }
        await loadData();
        S.tripPick = null;
        if (!afterPick.single) {
          selExit(); selHistDepth = 0; // v53 · v54 — 새 여행 경로는 아래에서 여행 상세를 새로 push
          S.selDone = { tripId: savedTripId, tripTitle: title, count: linked || (afterPick.items || []).length };
        }
        S.modal = { type: 'trip-view', id: savedTripId };
        histLastKey = ''; pushHist('modal:trip-view');
        render(); window.scrollTo(0, 0);
        toast(afterPick.single ? `새 여행 ‘${title}’을(를) 만들고 넣었어요` : `새 여행 ‘${title}’을(를) 만들고 ${linked}개 항목을 넣었어요`);
        return;
      }
      // v38: 수정 완료 → 최신 수정값으로 그 여행의 상세 모달(trip-view)로 바로 복귀 · 새 여행 → 여행 탭 목록
      if (wasEdit && savedTripId) {
        S.modal = Object.assign({ type: 'trip-view', id: savedTripId }, (backFrom === 'gsearch' ? { from: 'gsearch' } : {}));
      } else {
        S.modal = null;
        S.memView = 'trip'; S.tripSub = 'trip';
      }
      histLastKey = '';
      render(); window.scrollTo(0, 0);
      toast(wasEdit ? '여행을 수정했어요' : '여행을 만들었어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.tripDraft === d) renderModal();
      toast(e && e.message ? e.message : '여행을 저장하지 못했어요', true);
    }
  }
  async function deleteTrip(id) {
    if (!id || tripBusy) return;
    const m = (S.data.trips || []).find(x => x.id === id); if (!m) return;
    const subCount = (S.data.subs || []).filter(x => subParse(x).parentId === id).length;
    if (!confirm(`‘${m.title || '여행'}’ 여행을 휴지통으로 이동할까요?\n(설정 → 휴지통에서 되살릴 수 있어요${subCount ? ' · 세부 기록도 함께 보관돼요' : ''})`)) return;
    tripBusy = true;
    try {
      // v50 — 여행도 __trash__ 로 소프트 삭제 · 세부 기록(__sub__)은 그대로 두어 복원하면 다시 붙는다
      const env = trashEnvelope('trip', TRIP_TAG, m.memo || '', { subCount });
      const r = await saveDateMemory(trashRecordPayload(m, env));
      if (!r || !r.ok) throw new Error('여행을 휴지통으로 옮기지 못했어요');
      if (S.tripDraft && S.tripDraft.id === id) S.tripDraft = null;
      if (S.modal && (S.modal.type === 'trip-view' || S.modal.type === 'trip-edit')) { S.modal = null; histLastKey = ''; }
      await loadData();
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      showUndoToast(id);
    } catch (e) {
      if (e instanceof AuthError) { tripBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '휴지통으로 옮기지 못했어요', true);
    } finally { tripBusy = false; }
  }
  /* v67 — 🏁 여행 끝내기 / ↩️ 다시 여행 중 — __trip__ 봉투의 ended_at 만 바꿔 저장(다른 필드·ord·end_time 보존) */
  async function setTripEnded(id, ended) {
    if (!id || tripBusy) return;
    const m = (S.data.trips || []).find(x => x.id === id); if (!m) return;
    const t = tripParse(m);
    const next = Object.assign({}, t, { pin: t.pin, endedAt: ended ? new Date().toISOString() : '' });
    const memo = tripMemoEncode(next);
    if (memo.length > 5000) { toast('저장할 내용이 너무 길어요', true); return; }
    const payload = {
      id: m.id, title: m.title || '', start_date: t.start || m.start_date, end_date: t.end || null,
      location: t.region ? t.region.slice(0, 200) : null, memo, tag: TRIP_TAG,
      author_label: m.author_label || currentAuthor(), sido: null, sigungu: null,
    };
    tripBusy = true;
    if (S.modal && S.modal.type === 'trip-view' && S.modal.id === id) renderModalKeepScroll();
    try {
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : (ended ? '여행을 끝내지 못했어요' : '여행을 다시 시작하지 못했어요'));
      await loadData();
      tripBusy = false;
      S.tripAddSheet = false;
      const nm = (S.data.trips || []).find(x => x.id === id);
      if (S.modal && S.modal.type === 'trip-view' && S.modal.id === id) renderModalKeepScroll();
      else keepScrollRender();
      toast(ended ? `🏁 ‘${(nm && nm.title) || m.title || '여행'}’ 여행을 끝냈어요 · 다녀옴으로 옮겼어요` : `↺ ‘${(nm && nm.title) || m.title || '여행'}’ 여행을 되돌렸어요 · 다시 여행 중`);
    } catch (e) {
      if (e instanceof AuthError) { tripBusy = false; authLost(); return; }
      tripBusy = false;
      try { await loadData(); } catch (e2) { }
      if (S.modal && S.modal.type === 'trip-view' && S.modal.id === id) renderModalKeepScroll(); else keepScrollRender();
      toast(e && e.message ? e.message : '여행 상태를 저장하지 못했어요', true);
    } finally { tripBusy = false; }
  }
  /* 여행 상세 모달 체크리스트 토글 — 즉시 DB 저장(여행 레코드의 checklist[i].done 만 바꿔 다시 저장) */
  async function toggleTripCheck(id, idx) {
    if (!id || tripBusy) return;
    const m = (S.data.trips || []).find(x => x.id === id); if (!m) return;
    const t = tripParse(m);
    if (!t.checklist[idx]) return;
    const next = !t.checklist[idx].done;
    t.checklist[idx] = { text: t.checklist[idx].text, done: next };
    tripBusy = true;
    try {
      const payload = {
        id: m.id, title: m.title || '', start_date: t.start || m.start_date, end_date: t.end || null,
        location: t.region ? t.region.slice(0, 200) : null, memo: tripMemoEncode(t), tag: TRIP_TAG,
        author_label: m.author_label || currentAuthor(), sido: null, sigungu: null,
      };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error('체크 상태를 저장하지 못했어요');
      await loadData();
      tripBusy = false; // 다시 그릴 때 체크 박스가 disabled 로 남지 않게 먼저 풀어 준다
      rerenderPreserving();
      toast(next ? '체크! 준비물을 챙겼어요' : '체크를 풀었어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '체크 상태를 저장하지 못했어요', true);
    } finally { tripBusy = false; }
  }

  /* ═══════════════ 🍽️ 맛집 탭 (하단 메뉴 승격 · v35) ═══════════════
     기존 맛집 기록 모달의 검색·필터·+ 맛집 추가·상세 모달·평가·공감·댓글·카카오맵으로 열기를 그대로 탭 화면에 옮겼다. */
  /* v56 — 맛집 탭 상단: 제목·검색·필터·선택을 타임라인과 같은 1줄 슬림 툴바로 통일
     상태·유형 칩 필터는 ⚙️ 필터 버튼으로 접어 두고, 누르면 같은 카드 아래에 펼쳐진다(활성 개수 배지). */
  function placeTabHTML() {
    const all = placeEntries();
    const statusChips = [{ v: 'all', label: '전체' }, { v: 'visited', label: '다녀옴' }, { v: 'want', label: '가볼 곳' }, { v: 'revisit', label: '⭐ 재방문' }];
    const catChips = [{ v: 'all', label: '전체' }].concat(PLACE_CATS.map(c => ({ v: c.v, label: `${c.icon} ${c.label}` })));
    const q = String(S.placeQuery || '');
    const fCnt = (S.placeStatus !== 'all' ? 1 : 0) + (S.placeCat !== 'all' ? 1 : 0);
    const fOpen = !!S.placeFilterOpen;
    const fBadge = fCnt ? `<b class="d-filter-badge" id="place-filter-badge">${fCnt}</b>` : '';
    return `<div class="d-placeview" id="d-placeview">
      ${selDoneBannerHTML()}
      <section class="card d-slimbar" id="place-tab-card">
        <div class="d-slimrow">
          <h2 class="d-slim-title" id="place-tab-title">🍽️ 맛집 <span class="d-place-count" id="place-count">${all.length}</span></h2>
          <div class="d-search d-place-search">
            <input id="place-search" type="search" data-input="place-search" placeholder="가게·지역" value="${esc(q)}" autocomplete="off" aria-label="맛집 기록 검색">
            <button type="button" class="d-search-clear" data-act="place-search-clear" id="place-search-clear" aria-label="검색어 지우기"${q.trim() ? '' : ' hidden'}>✕</button>
          </div>
          ${all.length ? `<button type="button" class="d-slim-btn${fCnt ? ' has' : ''}${fOpen ? ' open' : ''}" data-act="place-filter-toggle" id="place-filter-toggle" aria-expanded="${fOpen}" aria-controls="place-filters" aria-label="${fOpen ? '필터 닫기' : (fCnt ? `필터 열기 · 선택된 필터 ${fCnt}개` : '필터 열기')}" title="필터"><span class="ico" aria-hidden="true">⚙️</span><span class="d-slim-btn-txt">필터</span>${fBadge}</button>` : ''}
          ${all.length ? selToggleBtnHTML('place-select-toggle') : ''}
        </div>
        ${all.length ? `<div class="d-place-filters" id="place-filters" role="group" aria-label="맛집 필터"${fOpen ? '' : ' hidden'}>
          <div class="chips d-place-frow" id="place-status-chips" role="group" aria-label="방문 상태 필터">${statusChips.map(c => `<button type="button" class="chip${S.placeStatus === c.v ? ' on' : ''}" data-act="place-status" data-val="${c.v}" id="place-st-${c.v}" aria-pressed="${S.placeStatus === c.v}">${esc(c.label)}</button>`).join('')}</div>
          <div class="chips d-place-frow" id="place-cat-chips" role="group" aria-label="유형 필터">${catChips.map(c => `<button type="button" class="chip${S.placeCat === c.v ? ' on' : ''}" data-act="place-cat" data-val="${esc(c.v)}" id="place-cat-${c.v === 'all' ? 'all' : (PLACE_CAT_MAP[c.v] || {}).key || 'etc'}" aria-pressed="${S.placeCat === c.v}">${esc(c.label)}</button>`).join('')}</div>
        </div>` : ''}
      </section>
      <div class="d-place-list d-place-list-page${S.selMode ? ' sel-mode' : ''}" id="place-list">${placeListInnerHTML()}</div>
      ${selBarHTML()}
      ${S.selMode ? `<div class="d-sel-spacer" aria-hidden="true"></div>` : ''}
    </div>`;
  }

  /* ═══════════════ 📍 v72 — 장소별 모아보기 ═══════════════
     · 같은 장소명(맛집=가게명, 기록=위치/제목) 기준으로 기록을 묶는다.
     · 목록: 대표 썸네일 · 이름 · 방문/기록 횟수(N건) · 최근 날짜 · 주소.
     · 장소를 누르면 타임라인으로 돌아가 그 장소의 기록만 보여 준다(tlPlaceGroup). */
  function placeGroupNorm(s) { return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' '); }
  function placeGroupKey(m) {
    if (!m) return '';
    if (isPlace(m)) return 'p:' + placeGroupNorm(m.title);
    const loc = String(m.location || '').trim();
    const clean = /^(plc:|dday:|chk:|sched:|shift:)/i.test(loc) ? '' : loc;
    return 'm:' + placeGroupNorm(clean || m.title);
  }
  function placeGroupName(m) {
    if (isPlace(m)) return String(m.title || '맛집').trim() || '맛집';
    const loc = String(m.location || '').trim();
    if (loc && !/^(plc:|dday:|chk:|sched:|shift:)/i.test(loc)) return loc;
    return String(m.title || '기록').trim() || '기록';
  }
  function placeGroupAddr(m) {
    if (isPlace(m)) { const p = placeParse(m); return String(p.address || placeRegionText(p) || regionLine(m) || '').trim(); }
    return String(regionLine(m) || [m.sido, m.sigungu].filter(Boolean).join(' ') || '').trim();
  }
  function placeGroupIcon(m) {
    if (isPlace(m)) return placeCatIcon(placeParse(m).cat);
    const x = memExtra(m || {}); const xi = recCatInfo(x.cat || (isTravelMemory(m) ? '여행' : '일상'));
    return xi.icon || '📸';
  }
  function placeGroupsAll() {
    const map = new Map();
    const add = m => {
      if (!m || isTrip(m) || isDday(m) || isSchedule(m) || isShift(m) || isCheck(m) || isComment(m) || isHeart(m) || isWish(m) || isRate(m) || isTrash(m) || isSub(m)) return;
      const key = placeGroupKey(m); if (!key) return;
      let g = map.get(key);
      if (!g) { g = { key, name: placeGroupName(m), addr: '', icon: placeGroupIcon(m), items: [] }; map.set(key, g); }
      g.items.push(m);
    };
    for (const m of (S.data.memories || [])) add(m);
    for (const m of (S.data.places || [])) add(m);
    const out = [];
    for (const g of map.values()) {
      g.items.sort(byDateDesc);
      g.count = g.items.length;
      g.recent = memoryDate(g.items[0]) || '';
      const top = g.items[0];
      const p0 = (top.photos || [])[0] || [].concat(...g.items.map(x => x.photos || [])).find(Boolean);
      g.thumb = p0 && p0.id ? p0.id : null;
      g.addr = placeGroupAddr(top) || '';
      for (const it of g.items) { if (it && it.title && isPlace(it)) { g.name = String(it.title).trim(); } }
      out.push(g);
    }
    out.sort((a, b) => (b.count - a.count) || String(b.recent).localeCompare(String(a.recent)) || a.name.localeCompare(b.name));
    return out;
  }
  function placesViewHTML() {
    const groups = placeGroupsAll();
    const totalRecs = groups.reduce((n, g) => n + g.count, 0);
    if (!groups.length) {
      return `<div class="d-placesview" id="d-placesview">
          <div class="d-sec-head"><h2>📍 장소별 모아보기</h2></div>
          <div class="d-places-empty" id="places-empty"><span class="big" aria-hidden="true">📍</span>아직 장소가 있는 기록이 없어요<div>기록·맛집에 장소를 더하면 여기에 모여요</div></div>
        </div>`;
    }
    return `<div class="d-placesview" id="d-placesview">
        <div class="d-places-head">
          <div><h2 id="places-title">📍 장소별 모아보기</h2><small id="places-sub">장소 ${groups.length}곳 · 기록 ${totalRecs}건</small></div>
          <button type="button" class="d-places-back" data-act="places-back" id="places-back-btn" aria-label="타임라인으로 돌아가기">← 타임라인</button>
        </div>
        <div class="d-places-list" id="places-list" role="list" data-count="${groups.length}">
          ${groups.map(g => `<button type="button" class="d-placegroup" role="listitem" data-act="places-goto" data-key="${esc(g.key)}" id="place-group-${esc(g.key.replace(/[^a-z0-9가-힣_-]/gi, '_'))}" aria-label="${esc(g.name)} 기록 ${g.count}건 타임라인으로 보기">
            <span class="d-placegroup-thumb" aria-hidden="true">${g.thumb ? `<img data-photo="${esc(g.thumb)}" data-thumb="1" alt="${esc(g.name)} 대표 사진" loading="lazy" decoding="async">` : esc(g.icon)}</span>
            <span class="d-placegroup-body">
              <span class="d-placegroup-name">${esc(g.name)}</span>
              <span class="d-placegroup-meta">${g.addr ? `<span>📍 ${esc(g.addr)}</span>` : ''}<span>📅 최근 ${esc(g.recent ? (g.recent.slice(0, 4) === todayKST().slice(0, 4) ? shortDate(g.recent) : fullDateLabel(g.recent)) : '날짜 없음')}</span></span>
            </span>
            <span class="d-placegroup-count">${g.count}건</span>
            <span class="d-placegroup-arr" aria-hidden="true">›</span>
          </button>`).join('')}
        </div>
      </div>`;
  }
  function openPlacesView() {
    if (S.selMode) selExit();
    S.selDone = null;
    S.memView = 'places';
    pushHist('view:places');
    render(); window.scrollTo(0, 0);
  }
  function gotoPlaceGroup(key) {
    const g = placeGroupsAll().find(x => x.key === key);
    if (!g) { toast('장소를 찾을 수 없어요', true); return; }
    S.tlPlaceGroup = key;
    S.memQuery = ''; S.memYear = 'all'; S.memMonth = 'all'; S.memAuthor = 'all'; S.memTag = 'all'; S.tlType = 'all';
    S.memView = 'timeline';
    pushHist('view:timeline');
    render(); window.scrollTo(0, 0);
    toast(`📍 ${g.name} · ${g.count}건만 보고 있어요`);
  }

  function memoriesHTML() {
    const memories = S.data.memories;
    const list = timelineDisplayItems();
    const timelineTotal = memories.length + (S.data.places || []).length + (S.data.trips || []).length; // v64 — 여행 묶음 카드 포함
    if (S.memView === 'settings') return settingsHTML();
    if (S.memView === 'places') return placesViewHTML(); // v72 — 📍 장소별 모아보기
    if (S.memView === 'dday') return `${heroHTML()}${ddayViewHTML()}`;
    if (S.memView === 'calendar') return calendarViewHTML();
    if (S.memView === 'place') return placeTabHTML();
    if (S.memView === 'trip' || S.memView === 'map') return tripViewHTML();
    const banners = homeBannersHTML();
    const shiftBanner = shiftBannerHTML();

    let body;
    if (!timelineTotal) {
      body = `<div class="card"><div class="empty" style="padding:46px 16px">
          <span class="big">💝</span>아직 남긴 기록이 없어요
          <div style="margin-top:4px;font-size:12.5px">여행·데이트를 사진과 함께 남겨 보세요</div>
          <div class="d-empty-btns">
            <button class="btn btn-primary" data-act="mem-add" id="btn-mem-add-empty">+ 첫 기록 추가</button>
            <button class="btn" data-act="mem-camera-add" id="btn-mem-camera-add-empty">📸 바로 찍어 기록하기</button>
            <button class="btn" data-act="mem-photo-add" id="btn-mem-photo-add-empty">📷 사진으로 등록하기</button>
            <button class="btn" data-act="mem-view" data-val="trip" id="btn-mem-map-empty">🧳 여행 탭으로</button>
          </div>
        </div></div>`;
    } else {
      const filterBar = timelineTotal ? buildFilterHTML() + timelineTypeChipsHTML() : '';
      // v36 — 타임라인 도구 칩 줄 제거: ✅ 체크리스트는 🧳 여행 탭으로, 📊 통계는 ⚙️ 설정 탭으로 옮겨
      // 검색(필터 열기)과 타임라인 목록이 바로 이어지게 한다(기록 추가·사진·카메라 작성은 우측 하단 FAB 메뉴).
      body = `
      ${selDoneBannerHTML()}
      ${filterBar}
      <div id="mem-timeline" class="${S.selMode ? 'sel-mode' : ''}">${timelineHTML(list)}</div>
      ${selBarHTML()}
      ${S.selMode ? `<div class="d-sel-spacer" aria-hidden="true"></div>` : ''}`;
    }
    // v35: 숨은 사진·카메라 input 은 shellHTML() 로 이동(어느 탭에서도 FAB 메뉴가 동작)
    // v66 — 여행 배너도 homeBannersHTML() 안으로 들어가 우선순위 1개 + 접기 토글로 함께 묶인다
    return `${heroHTML()}${shiftBanner}${banners}${body}`;
  }

  /* ═══════════════ 📊 우리의 한 해 통계 ═══════════════
     · 모든 숫자·그래프는 현재 화면의 일반 기록(S.data.memories)만으로 로컬 계산한다(외부 요청 0).
     · 연도 기본값: 올해에 기록이 있으면 올해, 없으면 가장 최근 기록 연도.
     · 월별 막대를 누르면 타임라인으로 돌아가 그 달(YYYY-MM)만 필터해 보여 준다. */
  const TOTAL_SIDO = SIDO_LIST.length;
  const ALL_SIGUNGU = SIDO_LIST.reduce((arr, s) => {
    const d = KOREA.detail[s.code];
    if (d && d.sigungu) for (const g of d.sigungu) arr.push({ sido: s.name, sigungu: g.name });
    return arr;
  }, []);
  const TOTAL_SIGUNGU = ALL_SIGUNGU.length;
  const ALL_SIGUNGU_KEYS = new Set(ALL_SIGUNGU.map(r => r.sido + '|' + r.sigungu));

  function statsDefaultYear() {
    const yrs = memoryYears();
    const cur = todayKST().slice(0, 4);
    if (yrs.includes(cur)) return cur;
    return yrs[0] || 'all';
  }
  function statsValidYear() {
    const yrs = memoryYears();
    if (S.statsYear === 'all') return 'all';
    if (!S.statsYear || !yrs.includes(S.statsYear)) S.statsYear = statsDefaultYear();
    return S.statsYear;
  }
  function openStatsModal() {
    S.statsYear = statsDefaultYear();
    S.modal = { type: 'stats' };
    pushHist('modal:stats');
    renderModal();
  }
  function statsSummary(year) {
    const list = S.data.memories.filter(m => year === 'all' || memoryYear(m) === year);
    const months = new Array(12).fill(0);
    const sidoMap = new Map(), sgSet = new Set(), authorMap = new Map(), tagMap = new Map();
    let photos = 0, overseas = 0, noDate = 0;
    for (const m of list) {
      photos += (m.photos && m.photos.length) || 0;
      const sd = m.sido;
      if (sd === OVERSEAS) overseas++;
      else if (sd && SIDO_SET.has(sd)) {
        sidoMap.set(sd, (sidoMap.get(sd) || 0) + 1);
        if (m.sigungu && ALL_SIGUNGU_KEYS.has(sd + '|' + m.sigungu)) sgSet.add(sd + '|' + m.sigungu);
      }
      const ds = memoryDate(m) || '';
      const mm = Number(ds.slice(5, 7));
      if (mm >= 1 && mm <= 12) months[mm - 1]++; else noDate++;
      const a = String(m.author_label || '').trim() || '미지정';
      authorMap.set(a, (authorMap.get(a) || 0) + 1);
      const tg = String(m.tag || '').trim();
      if (tg) tagMap.set(tg, (tagMap.get(tg) || 0) + 1);
    }
    const byCount = (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'ko');
    const topSido = [...sidoMap.entries()].sort(byCount).slice(0, 5);
    const topTags = [...tagMap.entries()].sort(byCount).slice(0, 5);
    return { total: list.length, photos, months, topSido, topTags, authorMap, visitedSido: sidoMap.size, visitedSigungu: sgSet.size, overseas, noDate };
  }
  function statsModalHTML() {
    const year = statsValidYear();
    const years = memoryYears();
    const st = statsSummary(year);
    const today = todayKST();
    const curYear = today.slice(0, 4), curMonth = Number(today.slice(5, 7));
    const maxMonth = Math.max(0, ...st.months);
    const yearOpts = `<option value="all" ${year === 'all' ? 'selected' : ''}>전체</option>` + years.map(y => `<option value="${esc(y)}" ${year === y ? 'selected' : ''}>${esc(y)}년</option>`).join('');
    const head = `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-stats-modal" id="stats-modal" role="dialog" aria-modal="true" aria-labelledby="stats-modal-title">
      <div class="modal-head d-stats-head">
        <div class="d-stats-headtxt"><h3 class="modal-title" id="stats-modal-title">📊 우리의 한 해 통계</h3><p class="d-stats-sub">${year === 'all' ? '지금까지 남긴 모든 기록' : `${esc(year)}년에 남긴 기록`} · 기록과 지도가 쌓일수록 통계도 풍성해져요</p></div>
        <div class="d-stats-headright">
          <select class="select d-stats-year" id="stats-year-sel" data-change="stats-year" aria-label="통계 연도 선택">${yearOpts}</select>
          <button type="button" class="icon-btn" data-act="modal-close" aria-label="통계 닫기" id="stats-close-btn">✕</button>
        </div>
      </div>
      <div class="modal-body d-stats-body" id="stats-body">`;
    if (!st.total) {
      return head + `<div class="d-stats-empty" id="stats-empty">아직 이 기간에 남긴 기록이 없어요 · 기록을 남기면 통계가 자동으로 채워져요</div></div></div></div>`;
    }
    /* v70 — 통계 모달 상단에 「🎄 연말 결산 카드 보기」 바로가기 */
    const recapYear = year === 'all' ? curYear : year;
    const recapRow = `<div class="d-stats-recaprow" id="stats-recap-row"><button type="button" class="d-stats-recapbtn" data-act="recap-open" data-year="${esc(recapYear)}" id="stats-recap-btn">🎄 우리의 ${esc(recapYear)}년 결산 카드 보기 <span class="arr" aria-hidden="true">›</span></button></div>`;
    /* 핵심 숫자 4칸 */
    const cards = `<div class="d-stats-cards" id="stats-cards">
        <div class="d-stat-card" id="stat-card-records"><div class="d-stat-ico" aria-hidden="true">📝</div><div class="d-stat-num">${st.total}<small>건</small></div><div class="d-stat-label">총 기록 수</div></div>
        <div class="d-stat-card" id="stat-card-photos"><div class="d-stat-ico" aria-hidden="true">📷</div><div class="d-stat-num">${st.photos}<small>장</small></div><div class="d-stat-label">총 사진 수</div></div>
        <div class="d-stat-card" id="stat-card-sido"><div class="d-stat-ico" aria-hidden="true">🗺️</div><div class="d-stat-num"><span id="stat-sido-num">${st.visitedSido}</span><span class="den">/${TOTAL_SIDO}</span></div><div class="d-stat-label">다녀온 시·도</div></div>
        <div class="d-stat-card" id="stat-card-sigungu"><div class="d-stat-ico" aria-hidden="true">📍</div><div class="d-stat-num"><span id="stat-sigungu-num">${st.visitedSigungu}</span><span class="den">/${TOTAL_SIGUNGU}</span></div><div class="d-stat-label">다녀온 시·군·구</div></div>
      </div>`;
    /* 월별 막대 그래프 (1~12월) */
    const bestN = maxMonth;
    const bestTxt = st.months.map((n, i) => n === bestN && n > 0 ? `${i + 1}월` : '').filter(Boolean).join('·');
    const bars = st.months.map((n, i) => {
      const m = i + 1;
      const h = n && maxMonth ? Math.max(10, Math.round(n / maxMonth * 100)) : 3;
      const isNow = year === curYear && m === curMonth;
      const aria = `${year === 'all' ? '' : year + '년 '}${m}월 기록 ${n}개${n ? ' · 눌러서 그 달 기록 보기' : ''}`;
      return `<button type="button" class="d-mbar${n ? ' has' : ''}${isNow ? ' now' : ''}" data-act="stats-month" data-m="${m}" id="stats-mbar-${m}" aria-label="${esc(aria)}"${n ? '' : ' disabled'}>
          <span class="d-mbar-num">${n || ''}</span>
          <span class="d-mbar-track"><i class="d-mbar-fill" style="height:${h}%"></i></span>
          <span class="d-mbar-lab">${m}월</span>
        </button>`;
    }).join('');
    const monthSec = `<section class="d-stats-sec" id="stats-monthly">
        <div class="d-stats-sec-head"><h4>📅 월별 기록</h4><span class="sub">${year === 'all' ? '전체 기간을 월별로 합친 그래프' : '막대를 누르면 그 달 기록만 모아 보여요'}</span></div>
        <div class="d-stats-bars" id="stats-monthly-bars" role="group" aria-label="월별 기록 막대 그래프">${bars}</div>
        <div class="d-stats-monthsum" id="stats-monthsum">${maxMonth ? `가장 많이 기록한 달은 <b>${esc(bestTxt)}</b> (${bestN}개)${st.noDate ? ` · 날짜 미정 ${st.noDate}건` : ''}` : '아직 날짜가 있는 기록이 없어요'}</div>
      </section>`;
    /* 많이 간 시·도 TOP 5 */
    const maxSido = st.topSido.length ? st.topSido[0][1] : 0;
    const sidoRows = st.topSido.map(([name, n], i) => {
      const w = maxSido ? Math.max(8, Math.round(n / maxSido * 100)) : 0;
      return `<div class="d-toprow" id="stats-sido-${i + 1}">
          <span class="d-toprank${i === 0 ? ' first' : ''}">${i + 1}</span>
          <span class="d-topname" title="${esc(name)}">${esc(name)}</span>
          <span class="d-topbar"><i style="width:${w}%"></i></span>
          <span class="d-topcnt">${n}개</span>
        </div>`;
    }).join('');
    const sidoSec = `<section class="d-stats-sec" id="stats-sido-sec">
        <div class="d-stats-sec-head"><h4>🗺️ 많이 간 시·도 TOP 5</h4><span class="sub">${year === 'all' ? '전체 기간' : esc(year) + '년'} · 기록 수 기준</span></div>
        ${st.topSido.length ? `<div class="d-top5" id="stats-sido-list">${sidoRows}</div>` : `<div class="d-stats-empty">아직 다녀온 지역이 없어요 · 기록에 지역을 넣으면 여기에 쌓여요</div>`}
        ${st.overseas ? `<div class="d-stats-note">✈️ 국내 시·도 집계에는 해외 기록 ${st.overseas}개를 넣지 않았어요</div>` : ''}
      </section>`;
    /* 작성자 비율 (승민 vs 교영) */
    const sm = st.authorMap.get('승민') || 0;
    const gy = st.authorMap.get('교영') || 0;
    let etc = 0;
    for (const [k, v] of st.authorMap.entries()) if (k !== '승민' && k !== '교영') etc += v;
    const pctOf = v => st.total ? Math.round(v / st.total * 100) : 0;
    const authSegs = [[sm, 'sm'], [gy, 'gy'], [etc, 'etc']].filter(x => x[0] > 0)
      .map(([v, cls]) => `<i class="d-authseg ${cls}" style="width:${(v / st.total * 100).toFixed(2)}%"></i>`).join('');
    const authItem = (ico, cls, name, v) => `<div class="d-authitem" id="stats-author-${cls}"><i class="dot ${cls}"></i><b>${ico} ${name}</b><span>${v}개 · ${pctOf(v)}%</span></div>`;
    const authSec = `<section class="d-stats-sec" id="stats-authors">
        <div class="d-stats-sec-head"><h4>✍️ 작성자 비율</h4><span class="sub">승민 vs 교영</span></div>
        <div class="d-authbar" id="stats-authbar" role="img" aria-label="승민 ${pctOf(sm)}%, 교영 ${pctOf(gy)}%${etc ? `, 기타 ${pctOf(etc)}%` : ''}">${authSegs}</div>
        <div class="d-authlegend">${authItem('💙', 'sm', '승민', sm)}${authItem('💗', 'gy', '교영', gy)}${etc ? authItem('✍️', 'etc', '기타', etc) : ''}</div>
      </section>`;
    /* 자주 쓴 태그 TOP 5 */
    const tagSec = `<section class="d-stats-sec" id="stats-tags">
        <div class="d-stats-sec-head"><h4>🏷️ 자주 쓴 태그 TOP 5</h4><span class="sub">${st.topTags.length ? st.topTags.length + '개 태그' : ''}</span></div>
        ${st.topTags.length
          ? `<div class="d-taglist" id="stats-tag-list">${st.topTags.map(([tag, n], i) => `<span class="d-tagstat${i === 0 ? ' top' : ''}" id="stats-tag-${i + 1}"><b>#${esc(tag)}</b><i>${n}</i></span>`).join('')}</div>`
          : `<div class="d-stats-empty">아직 태그가 없어요 · 기록에 태그를 붙이면 자주 쓴 태그가 여기에 보여요</div>`}
      </section>`;
    return head + recapRow + cards + monthSec + sidoSec + `<div class="d-stats-grid2">${authSec}${tagSec}</div>
        <p class="d-stats-foot">💡 연도를 바꾸거나 기록 탭의 필터로 더 좁혀서 볼 수 있어요</p>
      </div></div></div>`;
  }
  function statsJumpToMonth(mm) {
    if (!(mm >= 1 && mm <= 12)) return;
    const y = S.statsYear;
    const mm2 = String(mm).padStart(2, '0');
    let ym = y !== 'all' ? `${y}-${mm2}` : '';
    if (y === 'all') {
      const yrs = [...new Set(S.data.memories.map(m => {
        const d = memoryDate(m) || '';
        return d.slice(5, 7) === mm2 ? d.slice(0, 4) : '';
      }).filter(Boolean))].sort().reverse();
      if (!yrs.length) return;
      ym = yrs[0] + '-' + mm2;
    }
    const cnt = S.data.memories.filter(m => (memoryDate(m) || '').slice(0, 7) === ym).length;
    if (!cnt) return;
    S.modal = null; histLastKey = '';
    S.memView = 'timeline';
    S.memYear = ym.slice(0, 4); S.memMonth = ym;
    S.memQuery = ''; S.memAuthor = 'all'; S.memTag = 'all';
    pushHist('view:timeline');
    render();
    window.scrollTo(0, 0);
    setTimeout(() => {
      const el = document.getElementById('mem-month-' + ym);
      if (el && el.scrollIntoView) { try { el.scrollIntoView({ block: 'start' }); } catch (e) { } }
    }, 60);
    toast(`${monthLabel(ym)} 기록 ${cnt}개를 모아서 보여드려요`);
  }

  /* ═══════════════ 🎄 v70 — '우리의 2026' 연말 결산 카드 (recap.js 모듈 연동) ═══════════════
     · 집계·모달 마크업·1080×1350 PNG 카드 렌더는 신규 모듈 recap.js(OurLogRecap)에 분리해 date.js가 더 무거워지지 않게 했다.
     · 데이터는 이미 불러온 S.data만으로 브라우저 안에서 집계한다(외부 요청 0 · DB 쓰기 0).
     · 사진은 v61 공유 PNG와 같은 photoUrl RPC(Blob URL, 같은 출처)로 받아 canvas 오염 없이 그린다. */
  function recapCtx() {
    return {
      data: S.data, today: todayKST(),
      h: {
        memoryDate, memoryYear, placeParse, placeRateSummary, placeCatLabel, placeCatIcon,
        tripParse, tripCoverPhotoId, tripCostTotal, isTravelMemory, recordTypeOf, memExtra, subParse,
        mainDday, diffDaysDs, addDaysDs, fmtWon, parseWon, SIDO_SET, ALL_SIGUNGU_KEYS,
      },
    };
  }
  function recapValidYear() {
    const R = window.OurLogRecap;
    if (!R) return todayKST().slice(0, 4);
    const ctx = recapCtx();
    S.recapYear = R.validYear(ctx, S.recapYear || '');
    return S.recapYear;
  }
  function openRecapModal(year) {
    if (!window.OurLogRecap) { toast('결산 모듈을 불러오지 못했어요', true); return; }
    const ctx = recapCtx();
    S.recapYear = window.OurLogRecap.validYear(ctx, String(year || S.recapYear || ''));
    if (S.fabOpen) setFabOpen(false);
    if (isDetailModalOpen()) closeDetailForTab();
    S.modal = { type: 'recap' };
    pushHist('modal:recap');
    renderModal();
  }
  function recapModalHTML() {
    const R = window.OurLogRecap;
    if (!R) return '';
    const ctx = recapCtx();
    const years = R.years(ctx);
    const year = R.validYear(ctx, S.recapYear || '');
    S.recapYear = year;
    return R.modalHTML({ year, years, summary: R.compute(ctx, year) });
  }
  let recapCardSeq = 0;
  async function mountRecapCard() {
    const R = window.OurLogRecap;
    if (!R || !S.modal || S.modal.type !== 'recap') return;
    const c = document.getElementById('recap-card-canvas'); if (!c) return;
    const year = String(S.recapYear || todayKST().slice(0, 4));
    const s = R.compute(recapCtx(), year);
    const seq = ++recapCardSeq;
    const dark = themeResolved() === 'dark';
    /* 먼저 사진 없이(폴백 패널) 즉시 그리고, 사진이 도착하면 다시 그린다 */
    try { R.drawCard(c, s, [], dark); c.dataset.ready = '1'; c.dataset.photos = '0'; c.dataset.year = year; c.dataset.theme = dark ? 'dark' : 'light'; } catch (e) { }
    const imgs = [];
    for (const id of (s.photoIds || []).slice(0, 4)) {
      try {
        const url = await photoUrl(id, false);
        const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('img')); i.src = url; });
        imgs.push(im);
      } catch (e) { }
    }
    if (seq !== recapCardSeq || !S.modal || S.modal.type !== 'recap' || String(S.recapYear) !== year) return;
    try {
      R.drawCard(c, s, imgs, dark);
      c.dataset.ready = '1'; c.dataset.photos = String(imgs.length); c.dataset.theme = dark ? 'dark' : 'light';
    } catch (e) { }
  }
  function recapSavePng() {
    const c = document.getElementById('recap-card-canvas');
    if (!c) { toast('결산 카드를 만들지 못했어요', true); return; }
    try {
      const year = String(S.recapYear || todayKST().slice(0, 4));
      const url = c.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url; a.download = (window.OurLogRecap ? window.OurLogRecap.fileName(year) : `우리-기록-${year}-결산.png`); a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      toast(`${year}년 결산 카드를 PNG 이미지로 저장했어요`);
    } catch (e) { toast('이미지를 저장하지 못했어요', true); }
  }
  async function recapShare() {
    const c = document.getElementById('recap-card-canvas');
    const year = String(S.recapYear || todayKST().slice(0, 4));
    const title = `우리의 ${year} 결산`;
    const fname = window.OurLogRecap ? window.OurLogRecap.fileName(year) : `우리-기록-${year}-결산.png`;
    try {
      if (c && typeof c.toBlob === 'function' && navigator.share) {
        const blob = await new Promise(res => c.toBlob(res, 'image/png'));
        const file = blob && typeof File === 'function' ? new File([blob], fname, { type: 'image/png' }) : null;
        const data = { title, text: `우리, 기록 · ${title}`, url: location.origin + location.pathname };
        if (file && navigator.canShare && navigator.canShare({ files: [file] })) data.files = [file];
        if (data.files && navigator.canShare && !navigator.canShare(data)) delete data.files;
        await navigator.share(data);
        toast('결산 카드를 공유했어요');
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return; // 사용자가 공유를 취소함
    }
    /* 공유 API가 없는 브라우저(PC 등) → PNG 저장으로 대신한다 */
    recapSavePng();
    toast('이 브라우저는 이미지 공유를 지원하지 않아 PNG로 저장했어요');
  }

  /* ═══════════════ 🎲 주말 어디 갈까? (위시리스트·미방문 지역 랜덤 뽑기) ═══════════════
     · 후보: 254개 시·군·구 중 일반 기록이 없는 곳 / ★ 위시리스트 / 고른 시·도 안 미방문
     · 뽑기는 브라우저 안에서만(crypto.getRandomValues) — 외부 요청 0. */
  let randomTimer = null;
  let randomBusy = false;
  function clearRandomTimer() {
    if (randomTimer != null) { try { clearInterval(randomTimer); clearTimeout(randomTimer); } catch (e) { } randomTimer = null; }
  }
  function randomVisitedKeys() {
    const set = new Set();
    for (const m of S.data.memories) {
      if (m.sido && SIDO_SET.has(m.sido) && m.sigungu && ALL_SIGUNGU_KEYS.has(m.sido + '|' + m.sigungu)) set.add(m.sido + '|' + m.sigungu);
    }
    return set;
  }
  function randomUnvisited() {
    const vis = randomVisitedKeys();
    return ALL_SIGUNGU.filter(r => !vis.has(r.sido + '|' + r.sigungu));
  }
  function randomWishPool() {
    const out = []; const seen = new Set();
    for (const w of S.data.wishes) {
      if (!w.sido || !SIDO_SET.has(w.sido)) continue;
      let sg = String(w.sigungu || '').trim();
      if (sg && !ALL_SIGUNGU_KEYS.has(w.sido + '|' + sg)) sg = '';
      const k = w.sido + '|' + sg;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ sido: w.sido, sigungu: sg, wish: true });
    }
    return out;
  }
  function randomPool() {
    const r = S.random; if (!r) return [];
    if (r.mode === 'wish') return randomWishPool();
    const un = randomUnvisited();
    if (r.mode === 'sido') return (r.sido && SIDO_SET.has(r.sido)) ? un.filter(x => x.sido === r.sido) : [];
    return un;
  }
  function regionDisplayName(sido, sg) {
    if (!sido) return '';
    if (!sg || sg === sido) return sido;
    return sido + ' ' + sg;
  }
  function pickRandom(arr) {
    if (!arr.length) return null;
    try {
      const buf = new Uint32Array(1);
      (window.crypto || window.msCrypto).getRandomValues(buf);
      return arr[buf[0] % arr.length];
    } catch (e) { return arr[Math.floor(Math.random() * arr.length)]; }
  }
  function nextSaturdayKST() {
    const t = todayKST();
    const dow = new Date(t + 'T12:00:00+09:00').getUTCDay(); // 0=일 … 6=토
    const add = dow === 6 ? 0 : (dow === 0 ? 6 : 6 - dow);
    return addDaysDs(t, add);
  }
  function openRandomModal() {
    clearRandomTimer();
    const prevRun = S.random && S.random.runId ? S.random.runId : 0;
    const sid = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : '강원특별자치도';
    S.random = { mode: 'all', sido: sid, result: null, rolling: false, runId: prevRun + 1 };
    S.modal = { type: 'random' };
    pushHist('modal:random');
    renderModal();
  }
  function setRandomMode(mode) {
    const r = S.random; if (!r || r.rolling) return;
    if (mode !== 'all' && mode !== 'wish' && mode !== 'sido') return;
    r.mode = mode; r.result = null;
    if (mode === 'sido' && (!r.sido || !SIDO_SET.has(r.sido))) r.sido = '강원특별자치도';
    renderModalKeepScroll();
    if (mode === 'wish' && randomWishPool().length === 0) toast('아직 위시리스트에 찜한 곳이 없어요');
  }
  function randomDraw() {
    const r = S.random; if (!r || r.rolling) return;
    const pool = randomPool();
    if (!pool.length) {
      toast(r.mode === 'wish' ? '위시리스트에 찜한 곳이 없어요 · 먼저 ★ 찜하기로 담아 보세요'
        : r.mode === 'sido' ? '이 시·도에는 미방문 지역이 없어요 · 다른 시·도를 골라 보세요'
        : '뽑을 수 있는 미방문 지역이 없어요', true);
      return;
    }
    const finalPick = pickRandom(pool);
    const reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    clearRandomTimer();
    const run = ++r.runId;
    if (reduce) { r.result = finalPick; r.rolling = false; renderModalKeepScroll(); return; }
    r.rolling = true; r.result = null;
    renderModalKeepScroll();
    let ticks = 0;
    const TOTAL_TICKS = 14;
    randomTimer = setInterval(() => {
      if (!S.modal || S.modal.type !== 'random' || !S.random || S.random.runId !== run) { clearRandomTimer(); return; }
      ticks++;
      const el = $('#random-slot-name');
      if (el) {
        const c = pickRandom(pool);
        el.textContent = regionDisplayName(c.sido, c.sigungu);
        el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick');
      }
      if (ticks >= TOTAL_TICKS) {
        clearRandomTimer();
        if (!S.modal || S.modal.type !== 'random' || !S.random || S.random.runId !== run) return;
        S.random.result = finalPick; S.random.rolling = false;
        renderModalKeepScroll();
        toast('🎲 ' + regionDisplayName(finalPick.sido, finalPick.sigungu) + ' 당첨!');
      }
    }, 80);
  }
  function randomModalHTML() {
    if (!S.random) S.random = { mode: 'all', sido: '강원특별자치도', result: null, rolling: false, runId: 1 };
    const r = S.random;
    if (!r.sido || !SIDO_SET.has(r.sido)) r.sido = '강원특별자치도';
    const rolling = !!r.rolling;
    const unvisitedAll = randomUnvisited();
    const visitedCount = TOTAL_SIGUNGU - unvisitedAll.length;
    const wishPool = randomWishPool();
    const pool = randomPool();
    const sidoUnvisited = unvisitedAll.filter(x => x.sido === r.sido).length;
    const res = r.result;
    const resWish = res ? wishFor(res.sido, res.sigungu) : null;
    const resVisited = res && res.sigungu ? randomVisitedKeys().has(res.sido + '|' + res.sigungu) : false;
    const modeChip = (v, label, sub, off) => `<button type="button" class="d-random-mode${r.mode === v ? ' on' : ''}${off ? ' off' : ''}" data-act="random-mode" data-val="${v}" id="random-mode-${v}" aria-pressed="${r.mode === v}"><span>${label}</span><small>${sub}</small></button>`;
    let modeBody = '';
    if (r.mode === 'all') {
      modeBody = pool.length
        ? `<div class="d-random-desc" id="random-desc-all">전국 ${TOTAL_SIGUNGU}개 시·군·구 중 <b>아직 기록이 없는 ${unvisitedAll.length}곳</b>에서 뽑아요.<br>이미 다녀온 곳 ${visitedCount}곳은 빼고 골라요.</div>`
        : `<div class="d-random-guide" id="random-guide-all">전국 ${TOTAL_SIGUNGU}개 시·군·구를 모두 다녀왔어요! 🎉<br>이제는 ★ 위시리스트에서 다시 가고 싶은 곳을 뽑아 보세요.</div>`;
    } else if (r.mode === 'wish') {
      modeBody = wishPool.length
        ? `<div class="d-random-desc" id="random-desc-wish">★ 위시리스트에 담아 둔 <b>${wishPool.length}곳</b> 중에서 뽑아요.<br>결과 카드에 저장해 둔 메모도 함께 보여 드려요.</div>`
        : `<div class="d-random-guide" id="random-wish-guide">아직 위시리스트에 찜한 곳이 없어요.<br>여행 탭의 <b>색칠 지도</b>에서 <b>☆ 가고 싶은 곳</b>으로 찜하거나, 뽑은 결과에서 <b>★ 찜하기</b>를 눌러 보세요.</div>`;
    } else {
      const sidoOpts = SIDO_LIST.map(s => {
        const d = sidoDetail(s.name); const tot = d && d.sigungu ? d.sigungu.length : 0;
        const un = unvisitedAll.filter(x => x.sido === s.name).length;
        return `<option value="${esc(s.name)}" ${r.sido === s.name ? 'selected' : ''}>${esc(s.name)} · 미방문 ${un}/${tot}곳</option>`;
      }).join('');
      const sd = sidoDetail(r.sido);
      const totHere = sd && sd.sigungu ? sd.sigungu.length : 0;
      modeBody = `<select class="select d-random-sido" id="random-sido-sel" data-change="random-sido" aria-label="뽑을 시·도 선택" ${rolling ? 'disabled' : ''}>${sidoOpts}</select>
        ${pool.length ? `<div class="d-random-desc" id="random-desc-sido"><b>${esc(r.sido)}</b>의 미방문 지역 <b>${pool.length}곳</b>(전체 ${totHere}곳)에서 뽑아요.</div>`
          : `<div class="d-random-guide" id="random-guide-sido"><b>${esc(r.sido)}</b>는 모든 시·군·구(${totHere}곳)에 기록이 있어요.<br>다른 시·도를 골라 보세요.</div>`}`;
    }
    let resultHTML;
    if (rolling) {
      resultHTML = `<div class="d-random-slot" id="random-slot" aria-live="polite">
          <div class="d-random-slot-top">🎲 두근두근… 어디로 갈까요?</div>
          <div class="d-random-slot-name" id="random-slot-name">…</div>
        </div>`;
    } else if (res) {
      const full = regionDisplayName(res.sido, res.sigungu);
      const hasWish = !!resWish;
      const memo = hasWish ? wishTitle(resWish) : '';
      const subTxt = resVisited ? '이미 다녀온 곳이에요 · 또 가고 싶다면 일정을 잡아 보세요' : '아직 기록이 없는 곳이에요 · 첫 기록을 남겨 볼까요?';
      resultHTML = `<div class="d-random-result" id="random-result" aria-live="polite">
          <div class="d-random-ribbon" id="random-result-ribbon">${hasWish ? '★ 위시리스트에서 뽑은 곳' : '이번 주말엔 여기 어때요?'}</div>
          <div class="d-random-name" id="random-result-name">${esc(full)}</div>
          ${hasWish ? `<div class="d-random-memo" id="random-result-memo">★ ${esc(memo)}</div>` : ''}
          ${!hasWish && res.sigungu ? `<div class="d-random-sub" id="random-result-sub">${subTxt}</div>` : ''}
          <div class="d-random-acts">
            <button type="button" class="d-randact primary" data-act="random-draw" id="random-again-btn">🔄 다시 뽑기</button>
            <button type="button" class="d-randact" data-act="random-show-map" id="random-map-btn">🗺️ 지도에서 보기</button>
            <button type="button" class="d-randact${hasWish ? ' on' : ''}" data-act="random-wish" id="random-wish-btn" aria-pressed="${hasWish}"${res.sigungu ? '' : ' disabled'}>${hasWish ? '★ 위시리스트에 있음' : '☆ 위시리스트 찜하기'}</button>
            <button type="button" class="d-randact" data-act="random-to-cal" id="random-cal-btn">📅 캘린더 일정 잡기</button>
          </div>
        </div>`;
    } else {
      resultHTML = `<div class="d-random-idle" id="random-idle">
          <div class="d-random-idle-ico" aria-hidden="true">🎲</div>
          <div class="d-random-idle-txt">버튼을 누르면 이번 주말에 갈 만한 곳을<br>랜덤으로 골라 드려요</div>
        </div>`;
    }
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-random-modal" id="random-modal" role="dialog" aria-modal="true" aria-labelledby="random-modal-title">
        <div class="modal-head">
          <div><h3 class="modal-title" id="random-modal-title">🎲 주말 어디 갈까?</h3><p class="d-random-sub">미방문 지역·위시리스트에서 랜덤으로 한 곳을 골라요</p></div>
          <button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="random-close-btn">✕</button>
        </div>
        <div class="modal-body d-random-body">
          <div class="d-random-modes" role="group" aria-label="뽑기 모드">
            ${modeChip('all', '전체 미방문 지역', `${unvisitedAll.length}곳`, false)}
            ${modeChip('wish', '★ 위시리스트에서만', wishPool.length ? `${wishPool.length}곳` : '아직 없음', wishPool.length === 0)}
            ${modeChip('sido', '시·도 골라서', `미방문 ${sidoUnvisited}곳`, false)}
          </div>
          <div id="random-mode-body">${modeBody}</div>
          <button type="button" class="d-random-drawbtn" data-act="random-draw" id="random-draw-btn" ${rolling || !pool.length ? 'disabled' : ''}>${rolling ? '🎲 뽑는 중…' : '🎲 뽑기!'}</button>
          <div id="random-result-wrap">${resultHTML}</div>
        </div>
      </div></div>`;
  }
  function randomShowOnMap() {
    const r = S.random, res = r && r.result;
    if (!res || !res.sido || !SIDO_SET.has(res.sido)) return;
    clearRandomTimer();
    S.modal = null; histLastKey = '';
    S.memView = 'map';
    S.mapSido = res.sido; S.mapSidoPrev = res.sido; S.mapStep = 2;
    S.mapSigungu = (res.sigungu && sigunguNamesOf(res.sido).includes(res.sigungu)) ? res.sigungu : null;
    S.mapFocusMem = null;
    pushHist('map2');
    render();
    scrollElTop($('#map-step-2'), 10);
  }
  async function randomToggleWish() {
    const r = S.random, res = r && r.result;
    if (!res || !res.sido || !SIDO_SET.has(res.sido)) return;
    const sido = res.sido, sg = String(res.sigungu || '').trim();
    if (!sg) return;
    if (randomBusy) return;
    const existing = wishFor(sido, sg);
    randomBusy = true;
    try {
      const bg = document.querySelector('.modal-backdrop'); const ms = bg ? bg.scrollTop : 0;
      if (existing) {
        if (!confirm('가고 싶은 곳에서 뺄까요?')) return;
        const rr = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: existing.id });
        if (!rr || (!rr.ok && rr.error !== 'not_found')) throw new Error('위시리스트에서 빼지 못했어요');
        await loadData();
        keepScrollRender();
        const bg2 = document.querySelector('.modal-backdrop'); if (bg2) bg2.scrollTop = ms;
        toast('위시리스트에서 뺐어요');
      } else {
        const me = currentAuthor();
        const payload = { title: '가고 싶은 곳', start_date: todayKST(), end_date: null, location: null, tag: WISH_TAG, author_label: me, memo: null, sido, sigungu: sg };
        const rr = await saveDateMemory(payload);
        if (!rr || !rr.ok) throw new Error(rr && rr.error === 'bad_region' ? '지역을 다시 선택해 주세요' : '가고 싶은 곳을 저장하지 못했어요');
        await loadData();
        keepScrollRender();
        const bg2 = document.querySelector('.modal-backdrop'); if (bg2) bg2.scrollTop = ms;
        toast('가고 싶은 곳으로 찜했어요 ★');
      }
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '가고 싶은 곳을 처리하지 못했어요', true);
    } finally { randomBusy = false; }
  }
  function randomToCalendar() {
    const r = S.random, res = r && r.result;
    if (!res || !res.sido) return;
    const full = regionDisplayName(res.sido, res.sigungu);
    const short = (res.sigungu && res.sigungu !== res.sido) ? res.sigungu : res.sido;
    clearRandomTimer();
    S.modal = null; S.random = null; histLastKey = '';
    openSchedEdit(null, { title: `${short} 주말 나들이`, start_date: nextSaturdayKST(), memo: full });
  }

  /* ═══════════════ modals ═══════════════ */
  function closeDraftCleanup() {
    if (S.draft) {
      for (const p of S.draft.newPhotos || []) {
        try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { }
      }
    }
    S.draft = null;
  }
  /* v45 — 🍽️ 맛집 등록/수정 초안의 새 사진 미리보기(objectURL) 정리 */
  function cleanupPlaceDraft() {
    if (S.placeDraft) {
      for (const p of S.placeDraft.newPhotos || []) {
        try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { }
      }
    }
    S.placeDraft = null;
  }

  function closeModal() {
    if (S.modal && S.modal.type === 'user-select') return;   // 사용자 선택은 닫을 수 없다
    S.quickTime = null; // v63 — 상세 모달을 닫으면 빠른 변경 시트도 함께 닫는다
    S.tripAddSheet = false; // v67 — 「＋ 이 날에 추가」 시트도 함께 닫는다
    // v61 — 📤 공유 시트를 닫으면 보던 상세 모달로 복귀
    if (S.modal && S.modal.type === 'share') {
      const back = S.shareDraft && S.shareDraft.back;
      S.shareDraft = null; shareCardSeq++;
      S.modal = back ? Object.assign({}, back, { zoom: false, photoIdx: 0 }) : null;
      histLastKey = '';
      renderModal();
      return;
    }
    clearRandomTimer();
    if (S.random) S.random.rolling = false;
    if (S.modal && S.modal.type === 'mem-edit' && S.draft && S.draft.busy) return;
    if (S.modal && S.modal.type === 'dday-edit' && S.ddayDraft && S.ddayDraft.busy) return;
    if (S.modal && S.modal.type === 'sched-edit' && S.schedDraft && S.schedDraft.busy) return;
    if (S.modal && S.modal.type === 'shift-edit' && S.shiftDraft && S.shiftDraft.busy) return;
    if (S.modal && S.modal.type === 'shift-bulk' && S.shiftBulk && S.shiftBulk.busy) return;
    if (S.modal && S.modal.type === 'trip-edit' && S.tripDraft && S.tripDraft.busy) return;
    if (S.modal && S.modal.type === 'trip-convert' && S.tripConvert && S.tripConvert.busy) return;
    if (S.modal && S.modal.type === 'trip-pick' && S.tripPick && S.tripPick.busy) return;
    // 📝 공용 체크리스트를 여행 상세 모달에서 열었으면 닫기·뒤로가기(popstate) 시 여행 상세로 복귀
    if (S.modal && S.modal.type === 'check' && S.modal.from === 'trip-view') {
      S.modal = S.modal.tripId ? { type: 'trip-view', id: S.modal.tripId } : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // 🗺️ 카카오 검색 결과 상세 미리보기 → 닫기·뒤로가기(popstate) 시 검색어·결과·폼 입력 그대로 그 폼으로 복귀 (v52: 폼별 back)
    if (S.modal && S.modal.type === 'place-kdetail') {
      S.modal = { type: (S.modal && S.modal.back) || 'place-edit' };
      histLastKey = '';
      renderModal();
      return;
    }
    // v50 — 🔍 통합 검색에서 연 상세 모달을 닫으면 검색 결과로 돌아간다
    if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view') && S.modal.from === 'gsearch') {
      S.modal = { type: 'gsearch' };
      histLastKey = '';
      renderModal();
      return;
    }
    // v38 — 🧳 여행 상세에서 연 기록·맛집 상세는 닫기·뒤로가기(popstate) 시 직전 여행 상세 모달로 복귀
    if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view') && S.modal.from === 'trip-view' && S.modal.tripId) {
      const backTripId = S.modal.tripId;
      closeDraftCleanup();
      S.modal = { type: 'trip-view', id: backTripId };
      histLastKey = '';
      renderModal();
      return;
    }
    // 🍽️ 맛집 기록 상세 — 뒤로가기·닫기 시 그대로 닫는다(예전 맛집 목록 모달 제거 · 아래 맛집 탭 목록이 그대로 보인다)
    if (S.modal && S.modal.type === 'place-view') {
      closeDraftCleanup();
      S.placeRateOpen = false;
      S.modal = null; histLastKey = '';
      renderModal();
      return;
    }
    // 🍽️ 맛집 기록 추가/수정 폼에서 뒤로가기·취소 → v38: 수정이면 그 맛집 상세 모달(place-view)로, 새 추가면 맛집 탭 목록으로
    if (S.modal && S.modal.type === 'place-edit') {
      if (S.placeDraft && S.placeDraft.busy) return;
      cleanupPlaceDraft();
      S.modal = placeBackModal();
      S.placeBack = null;
      histLastKey = '';
      renderModal();
      return;
    }
    // 🧳 여행 수정에서 취소·뒤로가기 → v38: 그 여행 상세 모달(trip-view)로 복귀 · 새 여행 만들기면 그대로 닫고 목록
    if (S.modal && S.modal.type === 'trip-edit') {
      const td0 = S.tripDraft;
      if (td0 && td0.busy) return;
      const backTripId = td0 && td0.id;
      const backFrom = (td0 && td0.backFrom) || ''; // v50: 검색에서 연 상세면 검색으로 돌아가게 유지
      const backPick = !!(td0 && td0.afterPick) && !!S.tripPick; // v53: 여행에 넣기에서 「새 여행」으로 들어온 경우 피커로 복귀
      S.tripDraft = null;
      if (backPick) { S.modal = { type: 'trip-pick' }; histLastKey = ''; renderModal(); return; }
      S.modal = backTripId ? Object.assign({ type: 'trip-view', id: backTripId }, (backFrom === 'gsearch' ? { from: 'gsearch' } : {})) : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // v46 — 🔗 기존 기록 연결 피커 닫기·뒤로가기 → 그 여행 상세 모달로 복귀
    if (S.modal && S.modal.type === 'trip-link-picker') {
      const backTripId = S.modal.tripId;
      S.modal = backTripId ? { type: 'trip-view', id: backTripId } : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // v47 — 📸 기록 수정 폼에서 취소·뒤로가기 → 수정이면 그 기록 상세(mem-view)로 복귀 · 새 기록(여행 상세 경유)이면 원래 상세로, 아니면 닫기
    if (S.modal && S.modal.type === 'mem-edit') {
      if (S.draft && S.draft.busy) return;
      const back = S.memBack;
      closeDraftCleanup();
      S.quickDraft = null; S.pp = {}; // v52
      S.memBack = null;
      S.modal = (back && back.type && back.id) ? back : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // v51 — 📍 가볼 후보 폼에서 취소·뒤로가기 → 보던 부모 상세 모달로 복귀 (v59: 숙소는 sub-edit 숙소 모드로 통합)
    if (S.modal && S.modal.type === 'cand-edit') {
      if (S.candDraft && S.candDraft.busy) return;
      const cd0 = S.candDraft; S.candDraft = null;
      S.modal = (cd0 && cd0.backModal) || (cd0 ? parentDetailModal(cd0.parentKind, cd0.parentId) : null);
      histLastKey = ''; renderModal(); return;
    }
    // v47 — 🧩 세부 기록 추가·수정 폼에서 취소·뒤로가기 → 보던 부모 상세 모달(mem-view · trip-view)로 복귀
    if (S.modal && S.modal.type === 'sub-edit') {
      if (S.subDraft && S.subDraft.busy) return;
      const back = subBackModal(S.subDraft);
      cleanupSubDraft();
      S.quickDraft = null; S.pp = {}; // v52
      S.modal = back;
      histLastKey = '';
      renderModal();
      return;
    }
    // v48 — 📝 코스 한 번에 등록 · 📸 사진 묶음 등록 · 🗺️ 동선 지도 · 🎬 요약 보기 → 닫기·뒤로가기 시 보던 상세 모달로 복귀
    if (S.modal && S.modal.type === 'course-add') {
      if (S.courseDraft && S.courseDraft.busy) return;
      const cd = S.courseDraft; S.courseDraft = null; S.courseSearch = null;
      S.modal = cd ? parentDetailModal(cd.parentKind, cd.parentId) : null;
      histLastKey = ''; renderModal(); return;
    }
    if (S.modal && S.modal.type === 'photo-batch') {
      if (S.photoBatch && S.photoBatch.busy) return;
      const pb = S.photoBatch; S.photoBatch = null;
      if (pb) for (const p of pb.photos || []) { try { URL.revokeObjectURL(p.url); } catch (e) { } }
      S.modal = pb ? parentDetailModal(pb.parentKind, pb.parentId) : null;
      histLastKey = ''; renderModal(); return;
    }
    if (S.modal && S.modal.type === 'route-map') {
      const rd = S.routeDraft; S.routeDraft = null; clearRouteMap();
      S.modal = rd ? parentDetailModal(rd.parentKind, rd.parentId) : null;
      histLastKey = ''; renderModal(); return;
    }
    if (S.modal && S.modal.type === 'trip-summary') {
      const sd = S.summaryDraft; stopSummaryTimer(); summaryCardSeq++; S.summaryDraft = null;
      S.modal = sd ? parentDetailModal(sd.parentKind, sd.parentId) : null;
      histLastKey = ''; renderModal(); return;
    }
    // v50 — 📋 여행 복제 모달 닫기·뒤로가기 → 보던 상세 모달(trip-view·mem-view)로 복귀
    if (S.modal && S.modal.type === 'trip-dup') {
      if (S.dupDraft && S.dupDraft.busy) return;
      const back = S.dupDraft && S.dupDraft.backModal;
      S.dupDraft = null;
      S.modal = back ? Object.assign({}, back) : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // v53 — 🗓️ 일정표로 전환 확인 모달 닫기 → 보던 기록 상세(mem-view)로 복귀
    if (S.modal && S.modal.type === 'trip-convert') {
      if (S.tripConvert && S.tripConvert.busy) return;
      const back = S.tripConvert && S.tripConvert.backModal;
      S.tripConvert = null;
      const okBack = back && back.type === 'mem-view' && (S.data.memories || []).some(x => x.id === back.id);
      S.modal = okBack ? Object.assign({}, back, { zoom: false, photoIdx: 0 }) : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // v53 — 🧳 여행에 넣기 모달 닫기 → 보던 기록·맛집 상세 모달로 복귀 · 다건 선택 모드는 유지
    if (S.modal && S.modal.type === 'trip-pick') {
      if (S.tripPick && S.tripPick.busy) return;
      const back = S.tripPick && S.tripPick.backModal;
      S.tripPick = null;
      const exists = back && ((back.type === 'mem-view' && (S.data.memories || []).some(x => x.id === back.id)) || (back.type === 'place-view' && (S.data.places || []).some(x => x.id === back.id)));
      S.modal = exists ? Object.assign({}, back, { zoom: false, photoIdx: 0 }) : null;
      histLastKey = '';
      renderModal();
      return;
    }
    // v46 — 상세 모달의 여행 배지로 연 여행 상세 → 닫기·뒤로가기 시 원래 상세 모달로 복귀
    if (S.modal && S.modal.type === 'trip-view' && S.modal.backTo) {
      const back = S.modal.backTo;
      S.modal = back;
      histLastKey = '';
      renderModal();
      return;
    }
    closeDraftCleanup();
    S.ddayDraft = null;
    S.schedDraft = null;
    S.shiftDraft = null;
    S.shiftBulk = null;
    cleanupPlaceDraft();
    cleanupSubDraft();
    if (S.courseDraft) { S.courseDraft = null; S.courseSearch = null; }
    S.candDraft = null;
    if (S.tripPhotoDraft) { for (const p of S.tripPhotoDraft.newPhotos || []) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } } S.tripPhotoDraft = null; }
    if (S.photoBatch) { for (const p of S.photoBatch.photos || []) { try { URL.revokeObjectURL(p.url); } catch (e) { } } S.photoBatch = null; }
    S.routeDraft = null; stopSummaryTimer(); summaryCardSeq++; S.summaryDraft = null;
    S.placeBack = null;
    S.memBack = null;
    S.tripDraft = null;
    S.quickDraft = null; S.sortPreview = null; S.pp = {}; // v52
    S.tripConvert = null; S.tripPick = null; // v53
    S.modal = null;
    histLastKey = '';
    renderModal();
  }

  function exitConfirmModalHTML() {
    return `<div class="modal-backdrop" data-act="exit-stay" id="exit-confirm-backdrop"><div class="modal" id="exit-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="exit-confirm-title" style="max-width:360px" data-act="noop">
      <div class="modal-head"><h3 class="modal-title" id="exit-confirm-title">앱을 종료할까요?</h3><button type="button" class="icon-btn" data-act="exit-stay" aria-label="닫기">✕</button></div>
      <div class="modal-body">
        <p class="d-exit-msg">우리, 기록을 닫고 나갈까요?<br>남긴 기록은 그대로 안전하게 보관돼요.</p>
        <div class="modal-foot">
          <button type="button" class="btn" data-act="exit-stay" id="exit-stay-btn">계속 보기</button>
          <button type="button" class="btn btn-primary" data-act="exit-go" id="exit-go-btn">종료</button>
        </div>
      </div>
    </div></div>`;
  }

  /* 공유 비밀번호로 처음 열었을 때 — 이 기기에서 누구로 기록할지 고르는 선택 화면 */
  function userSelectModalHTML() {
    return `<div class="modal-backdrop d-userselect-backdrop"><div class="modal d-userselect-modal" id="user-select-modal" role="dialog" aria-modal="true" aria-labelledby="user-select-title">
      <div class="d-userselect-head">
        <div class="d-userselect-logo" aria-hidden="true">💑</div>
        <h3 id="user-select-title">누구로 기록할까요?</h3>
        <p>이 기기에서 기록·코멘트·하트·위시리스트·알림함에 쓸 이름을 골라 주세요.<br>언제든 ⚙️ 설정 → 사용자 선택에서 바꿀 수 있어요.</p>
      </div>
      <div class="d-userselect-btns">
        <button type="button" class="d-userselect-btn" data-act="pick-active-user" data-val="seungmin" id="pick-user-seungmin"><span class="ico" aria-hidden="true">💙</span><b>승민</b><small>승민으로 기록하기</small></button>
        <button type="button" class="d-userselect-btn" data-act="pick-active-user" data-val="gyoyeong" id="pick-user-gyoyeong"><span class="ico" aria-hidden="true">💗</span><b>교영</b><small>교영으로 기록하기</small></button>
      </div>
    </div></div>`;
  }

  function renderModal() {
    const root = $('#modal-root'); if (!root) return;
    let html = '';
    if (exitConfirmOpen) {
      html = exitConfirmModalHTML();
    } else if (S.modal) {
      if (S.modal.type === 'mem-view') {
        const m = S.data.memories.find(x => x.id === S.modal.id);
        if (m) html = memViewModalHTML(m);
      } else if (S.modal.type === 'mem-edit') {
        html = memEditModalHTML();
      } else if (S.modal.type === 'dday-edit') {
        html = ddayEditModalHTML();
      } else if (S.modal.type === 'sched-edit') {
        html = schedEditModalHTML();
      } else if (S.modal.type === 'shift-edit') {
        html = shiftEditModalHTML();
      } else if (S.modal.type === 'shift-bulk') {
        html = shiftBulkModalHTML();
      } else if (S.modal.type === 'notif') {
        html = notifModalHTML();
      } else if (S.modal.type === 'user-select') {
        html = userSelectModalHTML();
      } else if (S.modal.type === 'stats') {
        html = statsModalHTML();
      } else if (S.modal.type === 'random') {
        html = randomModalHTML();
      } else if (S.modal.type === 'check') {
        html = checkModalHTML();
      } else if (S.modal.type === 'place-edit') {
        html = placeEditModalHTML();
      } else if (S.modal.type === 'place-kdetail') {
        const kp = kdetailResultOf(S.modal);
        if (kp) html = renderPlacePreviewModal(kp, S.modal.idx, S.modal.src || 'place');
        else {
          const backType = (S.modal && S.modal.back) || 'place-edit';
          S.modal = { type: backType };
          html = backType === 'place-edit' ? placeEditModalHTML() : (S.modal.type === 'mem-edit' ? memEditModalHTML() : S.modal.type === 'sub-edit' ? subEditModalHTML() : S.modal.type === 'cand-edit' ? candEditModalHTML() : schedEditModalHTML());
        }
      } else if (S.modal.type === 'place-view') {
        const pl = (S.data.places || []).find(x => x.id === S.modal.id);
        if (pl) html = placeDetailModalHTML(pl);
      } else if (S.modal.type === 'trip-view') {
        const tr = (S.data.trips || []).find(x => x.id === S.modal.id);
        if (tr) html = tripDetailModalHTML(tr);
      } else if (S.modal.type === 'trip-edit') {
        html = tripEditModalHTML();
      } else if (S.modal.type === 'trip-link-picker') {
        const trp = (S.data.trips || []).find(x => x.id === S.modal.tripId);
        if (trp) html = tripLinkPickerModalHTML(trp);
      } else if (S.modal.type === 'sub-edit') {
        html = subEditModalHTML();
      } else if (S.modal.type === 'course-add') {
        html = courseAddModalHTML();
      } else if (S.modal.type === 'photo-batch') {
        html = photoBatchModalHTML();
      } else if (S.modal.type === 'route-map') {
        html = routeModalHTML();
      } else if (S.modal.type === 'trip-summary') {
        html = tripSummaryModalHTML();
      } else if (S.modal.type === 'trash') {
        html = trashModalHTML();
      } else if (S.modal.type === 'gsearch') {
        html = gsearchModalHTML();
      } else if (S.modal.type === 'trip-dup') {
        html = tripDupModalHTML();
      } else if (S.modal.type === 'cand-edit') {
        html = candEditModalHTML();
      } else if (S.modal.type === 'trip-convert') {
        const cv = (S.data.memories || []).find(x => x.id === S.modal.id);
        if (cv && S.tripConvert) html = tripConvertModalHTML(cv);
        else if (!cv) { S.modal = null; S.tripConvert = null; }
      } else if (S.modal.type === 'trip-pick') {
        if (S.tripPick) html = tripPickModalHTML();
        else S.modal = null;
      } else if (S.modal.type === 'share') {
        if (S.shareDraft) html = shareModalHTML();
        else S.modal = null;
      } else if (S.modal.type === 'recap') { // v70 — 🎄 '우리의 2026' 연말 결산 카드
        html = recapModalHTML();
      }
    }
    clearPlaceKdetailMap(); // 이전 상세 모달의 미니 지도(마커) 정리
    clearPlaceDetailMap();  // v40 — 맛집 상세 미니 지도(마커)도 함께 정리
    clearRouteMap();        // v48 — 동선 지도 오버레이·폴리라인 정리
    clearTripDayMap();      // v68 — 여행 상세 동선 미니 지도(카카오 지도·오버레이) 정리
    stopSummaryTimer();     // v48 — 슬라이드쇼 타이머 중지(아래에서 슬라이드쇼면 다시 시작)
    root.innerHTML = html;
    document.body.style.overflow = html ? 'hidden' : '';
    // v61 — 읽기 전용 상세 모달(mem-view·place-view·trip-view)이 열려 있으면 하단 내비 바를 최상단(z-index)에 두어 탭 이동을 가능하게 한다
    // (작성/수정 폼·확인 모달·라이트박스 등은 기존처럼 백드롭 아래 가림 유지)
    try {
      document.body.classList.toggle('d-detail-modal', !!(html && !exitConfirmOpen && S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view') && /id="(?:mem-view-modal|place-view-modal|trip-view-modal)"/.test(html)));
    } catch (e) { }
    if (html && !exitConfirmOpen) hydratePhotos(root);
    if (S.modal && S.modal.type === 'place-kdetail' && root.querySelector('#place-kdetail-modal')) mountPlaceKdetailMap();
    if (S.modal && (S.modal.type === 'place-view' || S.modal.type === 'mem-view') && root.querySelector('#place-view-modal, #mem-view-modal')) mountPlaceDetailMap();
    if (S.modal && S.modal.type === 'route-map' && root.querySelector('#route-map-modal')) mountRouteMap();
    if (S.modal && S.modal.type === 'trip-view' && root.querySelector('#trip-daymap-card')) mountTripDayMap();
    if (S.modal && S.modal.type === 'trip-summary' && root.querySelector('#trip-summary-modal')) {
      if (S.summaryDraft && S.summaryDraft.tab === 'slides') ensureSummaryTimer(); else mountSummaryCard();
    }
    // v61 — 📤 공유 시트 카드 미리보기: 먼저 아이콘 폴백으로 즉시 그리고, 사진이 오면 다시 그린다
    if (S.modal && S.modal.type === 'share' && root.querySelector('#share-modal')) {
      try {
        const shd = S.shareDraft ? shareModelOf(S.shareDraft.kind, S.shareDraft.id) : null;
        const shc = root.querySelector('#share-card-canvas');
        if (shd && shc) drawShareCard(shc, shd, null, themeResolved() === 'dark');
      } catch (e) { }
      mountShareCard();
    }
    // v70 — 🎄 연말 결산 카드: 캔버스 미리보기를 그리고, 대표 사진이 도착하면 다시 그린다
    if (S.modal && S.modal.type === 'recap' && root.querySelector('#recap-modal')) mountRecapCard();
    // v50 — 여행(trip-view)·여행 기록(mem-view) 상세가 열리면 날짜별 날씨 미리보기를 비동기로 채운다
    if (S.modal && (S.modal.type === 'trip-view' || S.modal.type === 'mem-view')) ensureWeather();
  }

  function renderModalKeepScroll() {
    const bg = document.querySelector('.modal-backdrop'); const st = bg ? bg.scrollTop : 0;
    renderModal();
    const bg2 = document.querySelector('.modal-backdrop'); if (bg2) bg2.scrollTop = st;
  }

  /* ═══════════════ 📝 같이 쓰는 체크리스트 (tag='__check__') ═══════════════
     DB 스키마·RPC 무변경: ledger_date_memories 를 내부 태그 '__check__' 로 재활용한다.
       · title = 항목 내용, memo = 짧은 메모(선택), start_date = 등록일, author_label = 등록한 사람
       · location = 'chk:cat={여행|장보기|버킷|기타};done={0|1};by={체크한사람}'
     둘 다 같은 목록을 보고, 항목 체크는 누른 사람 기준으로 즉시 DB 에 저장한다. */
  let checkBusy = false, placeBusy = false, placeRateBusy = false;

  function checkEntries() { return S.data.checks.map(m => ({ m, p: checkParse(m) })); }
  function checkFiltered() {
    const all = checkEntries();
    const list = S.checkCat === 'all' ? all : all.filter(x => x.p.cat === S.checkCat);
    const und = list.filter(x => !x.p.done).sort((a, b) => String(b.m.created_at || '').localeCompare(String(a.m.created_at || '')) || String(b.m.id).localeCompare(String(a.m.id)));
    const dn = list.filter(x => x.p.done).sort((a, b) => String(b.m.updated_at || b.m.created_at || '').localeCompare(String(a.m.updated_at || a.m.created_at || '')) || String(b.m.id).localeCompare(String(a.m.id)));
    return { all, list, und, dn };
  }
  function checkProgressHTML(fp) {
    const total = fp.list.length, done = fp.dn.length;
    const pc = total ? Math.round(done / total * 100) : 0;
    return `<div class="d-check-prog" id="check-progress">
      <div class="d-check-prog-top"><b id="check-progress-text">완료 ${done} / ${total}</b><span>${pc}%</span></div>
      <div class="d-check-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}" aria-label="체크리스트 진행률"><i id="check-progress-fill" style="width:${pc}%"></i></div>
    </div>`;
  }
  function checkItemHTML(x) {
    const m = x.m, p = x.p;
    const by = p.by ? (p.by === currentAuthor() ? myDisplayName() : p.by) : '';
    return `<div class="d-check-item${p.done ? ' done' : ''}" id="check-item-${esc(m.id)}" data-check-id="${esc(m.id)}">
      <button type="button" class="d-check-box${p.done ? ' on' : ''}" data-act="check-toggle" data-id="${esc(m.id)}" id="check-toggle-${esc(m.id)}" role="checkbox" aria-checked="${p.done}" aria-label="${esc(m.title)} ${p.done ? '완료 취소' : '완료 체크'}">${p.done ? '✓' : ''}</button>
      <div class="d-check-body">
        <div class="d-check-title">${esc(m.title)}</div>
        ${m.memo ? `<div class="d-check-memo">${esc(m.memo)}</div>` : ''}
        <div class="d-check-meta"><span class="d-check-cat">${esc(checkCatLabel(p.cat))}</span>${p.done && by ? `<span class="d-check-by">✓ ${esc(by)} 확인</span>` : ''}<span class="d-check-author">✍️ ${esc(shownAuthor(m.author_label))}</span></div>
      </div>
      <button type="button" class="d-check-del" data-act="check-delete" data-id="${esc(m.id)}" id="check-del-${esc(m.id)}" aria-label="${esc(m.title)} 삭제">✕</button>
    </div>`;
  }
  function checkModalHTML() {
    const fp = checkFiltered();
    const cats = [{ v: 'all', label: '전체', key: 'all' }].concat(CHECK_CATS);
    const curAddCat = CHECK_CAT_MAP[S.checkAddCat] ? S.checkAddCat : '기타';
    const rows = fp.und.concat(fp.dn).map(checkItemHTML).join('');
    const body = fp.list.length
      ? `<div class="d-check-list" id="check-list">${rows}</div>`
      : `<div class="d-check-empty" id="check-empty"><span class="big">📝</span>${S.checkCat === 'all' ? '아직 체크리스트 항목이 없어요' : `‘${esc(checkCatLabel(S.checkCat))}’ 분류엔 아직 항목이 없어요`}<div>위에 할 일을 적고 추가하면 둘 다 함께 볼 수 있어요</div></div>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-check-modal" id="check-modal" role="dialog" aria-modal="true" aria-labelledby="check-modal-title">
      <div class="modal-head">
        <h3 class="modal-title" id="check-modal-title">📝 같이 쓰는 체크리스트</h3>
        <button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기">✕</button>
      </div>
      <div class="modal-body">
        ${checkProgressHTML(fp)}
        <div class="chips d-check-chips" id="check-cat-chips" role="group" aria-label="체크리스트 분류">${cats.map(c => `<button type="button" class="chip${S.checkCat === c.v ? ' on' : ''}" data-act="check-cat" data-val="${esc(c.v)}" id="chk-cat-${esc(c.key)}" aria-pressed="${S.checkCat === c.v}">${esc(c.label)}</button>`).join('')}</div>
        <div class="d-check-addrow">
          <input class="input d-check-input" id="check-add-input" type="text" maxlength="80" placeholder="항목 입력 (예: 충전기 · 칫솔)" autocomplete="off" aria-label="체크리스트 항목 입력">
          <select class="select d-check-sel" id="check-add-cat" aria-label="분류 선택">${CHECK_CATS.map(c => `<option value="${esc(c.v)}" ${curAddCat === c.v ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select>
          <button type="button" class="btn btn-primary btn-sm d-check-addbtn" data-act="check-add" id="check-add-btn">추가</button>
        </div>
        ${body}
        <div class="modal-foot d-check-foot">
          <span class="d-check-foot-txt">완료한 항목은 맨 아래로 모아 보여 줘요</span>
          <button type="button" class="btn btn-sm d-check-clear" data-act="check-clear-done" id="check-clear-done-btn" ${fp.dn.length ? '' : 'disabled'}>완료 항목 정리${fp.dn.length ? ` (${fp.dn.length})` : ''}</button>
        </div>
      </div>
    </div></div>`;
  }

  function openCheckModal(from, tripId) {
    // 여행 상세 모달에서 열었으면 닫기·뒤로가기 시 여행 상세로 복귀할 수 있게 출처를 기억한다
    S.modal = (from === 'trip-view' && tripId) ? { type: 'check', from: 'trip-view', tripId } : { type: 'check' };
    pushHist('modal:check');
    renderModal();
  }
  async function addCheckItem() {
    if (checkBusy) return;
    const inp = $('#check-add-input'); if (!inp) return;
    const title = String(inp.value || '').trim();
    if (!title) { toast('항목을 입력해 주세요', true); try { inp.focus(); } catch (e) { } return; }
    if (title.length > 80) { toast('항목은 80자 이하로 입력해 주세요', true); return; }
    const sel = $('#check-add-cat');
    const cat = sel && CHECK_CAT_MAP[sel.value] ? sel.value : '기타';
    S.checkAddCat = cat;
    checkBusy = true;
    try {
      const me = currentAuthor();
      const payload = {
        title, start_date: todayKST(), end_date: null, sido: null, sigungu: null,
        location: checkLocation(cat, false, ''), tag: CHECK_TAG, author_label: me, memo: null,
      };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '항목이 너무 길어요' : '항목을 추가하지 못했어요');
      await loadData();
      renderModalKeepScroll();
      // v37: 항목 추가 후 입력란 자동 재포커스 제거
      toast('체크리스트에 추가했어요');
    } catch (e) {
      if (e instanceof AuthError) { checkBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '항목을 추가하지 못했어요', true);
    } finally { checkBusy = false; }
  }
  async function toggleCheckItem(id) {
    if (!id || checkBusy) return;
    const m = S.data.checks.find(x => x.id === id); if (!m) return;
    const p = checkParse(m);
    const me = currentAuthor();
    const nextDone = !p.done;
    checkBusy = true;
    try {
      const payload = {
        id: m.id, title: m.title || '', start_date: m.start_date || todayKST(), end_date: null,
        sido: null, sigungu: null,
        location: checkLocation(p.cat, nextDone, nextDone ? me : ''),
        tag: CHECK_TAG, author_label: m.author_label || me, memo: m.memo || null,
      };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error('체크 상태를 저장하지 못했어요');
      await loadData();
      renderModalKeepScroll();
      toast(nextDone ? '완료! 맨 아래로 모았어요' : '체크리스트 완료를 풀었어요');
    } catch (e) {
      if (e instanceof AuthError) { checkBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '체크 상태를 저장하지 못했어요', true);
    } finally { checkBusy = false; }
  }
  async function deleteCheckItem(id) {
    if (!id || checkBusy) return;
    checkBusy = true;
    try {
      const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
      if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('항목을 삭제하지 못했어요');
      await loadData();
      renderModalKeepScroll();
      toast('항목을 삭제했어요');
    } catch (e) {
      if (e instanceof AuthError) { checkBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '항목을 삭제하지 못했어요', true);
    } finally { checkBusy = false; }
  }
  async function clearDoneChecks() {
    if (checkBusy) return;
    const fp = checkFiltered();
    const ids = fp.dn.map(x => x.m.id);
    if (!ids.length) { toast('정리할 완료 항목이 없어요'); return; }
    if (!confirm(`완료된 항목 ${ids.length}개를 정리할까요?\n정리한 항목은 되돌릴 수 없어요.`)) return;
    checkBusy = true;
    try {
      for (const id of ids) {
        const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
        if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('완료 항목을 정리하지 못했어요');
      }
      await loadData();
      renderModalKeepScroll();
      toast(`완료 항목 ${ids.length}개를 정리했어요`);
    } catch (e) {
      if (e instanceof AuthError) { checkBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '완료 항목을 정리하지 못했어요', true);
    } finally { checkBusy = false; }
  }

  /* ═══════════════ 🍽️ 맛집 기록 (tag='__place__') ═══════════════
     DB 스키마·RPC 무변경: ledger_date_memories 를 내부 태그 '__place__' 로 재활용한다.
       · title = 가게 이름, sido/sigungu = 지역(선택), memo = 한 줄 평/추천 메뉴(+ v34 주소 봉투), start_date = 등록일, author_label = 작성자
       · location = 'plc:cat={맛집|카페|술집|기타};rating={0~5};status={visited|want};revisit={yes|maybe|no}'
         (v34 부터 등록/수정 폼에서 별점·재방문 입력 UI 제거 — 각자 평가는 __place_rate__ 레코드로 남긴다. 기존 레코드의 rating·revisit 은 호환 유지) */
  function placeEntries() {
    return S.data.places.map(m => ({ m, p: placeParse(m) }))
      .sort((a, b) => String(b.m.created_at || '').localeCompare(String(a.m.created_at || '')) || String(b.m.id).localeCompare(String(a.m.id)));
  }
  function placeFiltered() {
    let list = placeEntries();
    if (S.placeStatus === 'visited') list = list.filter(x => x.p.status === 'visited');
    else if (S.placeStatus === 'want') list = list.filter(x => x.p.status === 'want');
    else if (S.placeStatus === 'revisit') list = list.filter(x => x.p.revisit === 'yes' || placeRevisitYesCount(x.m.id) > 0);
    if (S.placeCat !== 'all') list = list.filter(x => x.p.cat === S.placeCat);
    const q = String(S.placeQuery || '').trim().toLowerCase();
    if (q) {
      list = list.filter(x => [x.m.title, x.p.memo, x.p.address, x.m.sido, x.m.sigungu, placeCatLabel(x.p.cat), PLACE_STATUS[x.p.status], PLACE_REVISIT[x.p.revisit], Object.values(PLACE_RATE_REVISIT).join(' ')]
        .filter(Boolean).join(' ').toLowerCase().includes(q));
    }
    // v50 — ⭐ 즐겨찾기 고정(맛집)은 맨 위로
    list.sort((a, b) => (Number(!!b.p.pin) - Number(!!a.p.pin)) || String(b.m.created_at || '').localeCompare(String(a.m.created_at || '')) || String(b.m.id).localeCompare(String(a.m.id)));
    return list;
  }
  function placeMemoText(m, p) { // 카드에 보여줄 한 줄 평 — 지도 링크로 쓰인 URL 텍스트는 🔗 버튼이 대신하므로 깔끔히 숨긴다
    const pp = p || placeParse(m);
    let s = String(pp.memo || '');
    if (!pp.url || !s) return s;
    s = s.replace(/https?:\/\/[^\s<>"'\u0000-\u001f]+/gi, u => (placeSafeUrl(u) === pp.url ? '' : u));
    return s.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }
  /* 카드·타임라인 요약 배지 — 각자 평가(__place_rate__)가 있으면 평균 별점을, 없으면 기존 레코드의 예전 별점·재방문을 그대로 보여 준다 */
  function placeSummaryBadgesHTML(m, p, idPrefix) {
    const sum = placeRateSummary(m.id);
    const avg = placeRateAvgLabel(sum, true);
    const yesN = sum.list.filter(x => x.revisit === 'yes').length;
    const starHtml = sum.count
      ? `<span class="d-place-stars d-place-avg" id="${idPrefix}avg-${esc(m.id)}" aria-label="${esc(avg)}">${esc(avg)}</span>`
      : (p.rating ? `<span class="d-place-stars" id="${idPrefix}legacy-stars-${esc(m.id)}" aria-label="별점 ${p.rating}점">${starsText(p.rating)} <b>${p.rating}</b></span>` : '');
    const revHtml = sum.any
      ? (yesN ? `<span class="d-place-badge revisit yes" id="${idPrefix}revisit-agree-${esc(m.id)}">⭐ ${esc(PLACE_RATE_REVISIT.yes)}${yesN > 1 ? ' ' + yesN + '명' : ''}</span>` : '')
      : (p.revisit ? `<span class="d-place-badge revisit${p.revisit === 'yes' ? ' yes' : ''}">${p.revisit === 'yes' ? '⭐ ' : ''}${esc(PLACE_REVISIT[p.revisit])}</span>` : '');
    return starHtml + revHtml;
  }
  function placeCardHTML(x) {
    const m = x.m, p = x.p;
    const photos = m.photos || [];
    const first = photos.length ? photos[0].id : null;
    const region = placeRegionText(m);
    const want = p.status === 'want';
    const kakaoHref = placeKakaoOpenUrl(m, p);
    const memoShow = placeMemoText(m, p);
    const liked = isLikedByMe(m.id);
    const heartN = heartsFor(m.id).length;
    const cmN = commentCountFor(m.id);
    const sumBadges = placeSummaryBadgesHTML(m, p, 'place-');
    // v53 — ☑️ 선택 모드(맛집 탭)
    const selOn = !!S.selMode && selHas('place', m.id);
    const cardAttrs = S.selMode
      ? `role="checkbox" tabindex="0" aria-checked="${selOn}" data-act="sel-toggle" data-kind="place" data-id="${esc(m.id)}" aria-label="${esc(m.title)} ${selOn ? '선택 해제' : '선택'}"`
      : `role="button" tabindex="0" data-act="place-view" data-id="${esc(m.id)}" aria-label="${esc(m.title)} 맛집 기록 상세 보기"`;
    return `<div class="d-place-card${selOn ? ' sel-on' : ''}" id="place-card-${esc(m.id)}" data-place-id="${esc(m.id)}" ${cardAttrs}>
      <div class="d-place-top">
        ${S.selMode ? `<span class="d-selbox${selOn ? ' on' : ''}" aria-hidden="true">${selOn ? '✓' : ''}</span>` : ''}
        <span class="d-place-ico${first ? ' has-photo' : ''}"${first ? '' : ' aria-hidden="true"'}>${first ? `<img data-photo="${first}" data-thumb="1" alt="${esc(m.title)} 사진" loading="lazy" decoding="async">` : placeCatIcon(p.cat)}</span>
        <div class="d-place-main">
          <div class="d-place-titlerow">
            <span class="d-place-badge cat">${esc(placeCatLabel(p.cat))}</span>
            <span class="d-place-badge ${want ? 'want' : 'visited'}">${want ? '가볼 곳' : '다녀옴'}</span>
            <span class="d-place-name">${esc(m.title)}</span>
          </div>
          ${sumBadges ? `<div class="d-place-badges d-place-sum-badges">${sumBadges}</div>` : ''}
          ${(p.address || region) ? `<div class="d-place-region d-place-addr" id="place-addr-${esc(m.id)}">📍 ${esc(p.address || region)}</div>` : ''}
          ${memoShow ? `<div class="d-place-memo">${esc(memoShow)}</div>` : ''}
          ${(m.author_label || m.start_date) ? `<div class="d-place-by">${m.author_label ? `<span class="chip author">✍️ ${esc(shownAuthor(m.author_label))}</span>` : ''}${m.start_date ? `<span class="d-place-by-date">${esc(m.start_date)}</span>` : ''}</div>` : ''}
          <div class="d-card-social d-place-social">
            <button type="button" class="d-heart-pill${liked ? ' on' : ''}" data-act="heart-toggle" data-id="${esc(m.id)}" id="place-heart-pill-${esc(m.id)}" aria-pressed="${liked}" aria-label="공감 ${heartN}명">♥ ${heartN}</button>
            ${cmN ? `<span class="d-cm-pill">💬 ${cmN}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="d-place-acts">
        <a class="d-place-act kakao" href="${esc(kakaoHref)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" id="place-kakao-${esc(m.id)}" aria-label="${esc(m.title)} 카카오맵으로 열기(새 탭)">카카오맵으로 열기</a>
        <button type="button" class="d-place-act" data-act="place-edit" data-id="${esc(m.id)}" id="place-edit-${esc(m.id)}">수정</button>
        <button type="button" class="d-place-act danger" data-act="place-delete" data-id="${esc(m.id)}" id="place-del-${esc(m.id)}">삭제</button>
      </div>
    </div>`;
  }
  function placeTimelineCardHTML(m) { // 🕒 타임라인 통합 맛집 카드 (v41 → v42 → v45 → v46) — 1줄 [맛집] [가볼 곳/다녀옴] + 가게 이름(배지를 이름 왼쪽에), 2줄 [✍️ 작성자] + 날짜(작성자 배지를 날짜 왼쪽에), 3줄 위치, 4줄 ♥·💬·별점·카카오맵
    const p = placeParse(m);
    const photos = m.photos || [];
    const first = photos.length ? photos[0].id : null;
    const region = placeRegionText(m);
    const locText = p.address || region; // 상세주소가 있으면 빨간 핀 자리에 주소, 없을 때만 시·도/시·군·구
    const want = p.status === 'want';
    const memoShow = placeMemoText(m, p);
    const kakaoHref = placeKakaoOpenUrl(m, p);
    const dateTxt = m.start_date ? fullDateLabel(m.start_date) : (m.created_at ? fullDateLabel(dateKey(m.created_at)) : '');
    const authorTxt = m.author_label ? shownAuthor(m.author_label) : '';
    const authorHtml = authorTxt ? `<span class="chip author d-tl-place-author">✍️ ${esc(authorTxt)}</span>` : '';
    const metaTxt = dateTxt; // v46: 작성자 배지는 날짜 왼쪽 같은 줄로 — 1줄 칩 줄(작성자만 있던 줄)은 없앤다
    const tripBadge = tripBadgeHTML(m, 'tl-place-trip');
    const sum = placeRateSummary(m.id);
    const avg = placeRateAvgLabel(sum, true);
    const yesN = sum.list.filter(x => x.revisit === 'yes').length;
    const starHtml = sum.count
      ? `<span class="d-place-stars d-place-avg d-tl-place-avg" id="tl-place-avg-${esc(m.id)}" aria-label="${esc(avg)}">${esc(avg)}</span>`
      : (p.rating ? `<span class="d-place-stars d-tl-place-avg" id="tl-place-legacy-stars-${esc(m.id)}" aria-label="별점 ${p.rating}점">${starsText(p.rating)} <b>${p.rating}</b></span>` : '');
    const revHtml = sum.any
      ? (yesN ? `<span class="d-place-badge revisit yes" id="tl-place-revisit-agree-${esc(m.id)}">⭐ ${esc(PLACE_RATE_REVISIT.yes)}${yesN > 1 ? ' ' + yesN + '명' : ''}</span>` : '')
      : (p.revisit ? `<span class="d-place-badge revisit${p.revisit === 'yes' ? ' yes' : ''}">${p.revisit === 'yes' ? '⭐ ' : ''}${esc(PLACE_REVISIT[p.revisit])}</span>` : '');
    const liked = isLikedByMe(m.id);
    const heartN = heartsFor(m.id).length;
    const cmN = commentCountFor(m.id);
    // v53 — ☑️ 선택 모드(타임라인 맛집 카드)
    const selOn = !!S.selMode && selHas('place', m.id);
    const cardAttrs = S.selMode
      ? `role="checkbox" tabindex="0" aria-checked="${selOn}" data-act="sel-toggle" data-kind="place" data-id="${esc(m.id)}" aria-label="${esc(m.title)} ${selOn ? '선택 해제' : '선택'}"`
      : `role="button" tabindex="0" data-act="place-view" data-id="${esc(m.id)}" aria-label="${esc(m.title)} 맛집 기록 상세 보기"`;
    return `<div class="d-card d-card-row d-tl-place${selOn ? ' sel-on' : ''}" ${cardAttrs} id="tl-place-${esc(m.id)}" data-rec-type="${esc(recordTypeOf(m))}">
      ${S.selMode ? `<span class="d-selbox${selOn ? ' on' : ''}" aria-hidden="true">${selOn ? '✓' : ''}</span>` : ''}
      <div class="d-cover${first ? '' : ' is-empty'} d-tl-place-ico"${first ? '' : ' aria-hidden="true"'}>
        ${first ? `<img data-photo="${first}" data-thumb="1" alt="${esc(m.title)} 사진" loading="lazy" decoding="async">` : `<span class="ph">${placeCatIcon(p.cat)}</span>`}
        ${photos.length > 1 ? `<span class="cnt">📷 ${photos.length}</span>` : ''}
      </div>
      <div class="d-card-body">
        <div class="d-card-top">
          <div class="d-tl-place-titlerow">
            <span class="d-place-badge cat d-tl-place-badge">${esc(placeCatLabel(p.cat))}</span>
            <span class="d-place-badge ${want ? 'want' : 'visited'} d-tl-place-status">${want ? '가볼 곳' : '다녀옴'}</span>
            <span class="d-tl-place-name">${esc(m.title)}</span>
          </div>
        </div>
        ${(authorHtml || metaTxt || tripBadge) ? `<div class="d-card-meta d-tl-place-meta">${authorHtml}${metaTxt ? `<span class="d-card-meta-date">${esc(metaTxt)}</span>` : ''}${tripBadge}</div>` : ''}
        ${locText ? `<div class="d-card-loc d-tl-place-addr" id="tl-place-addr-${esc(m.id)}">📍 ${esc(locText)}</div>` : ''}
        ${memoShow ? `<div class="d-card-memo">${esc(memoShow)}</div>` : ''}
        <div class="d-card-social d-tl-place-actions">
          <button type="button" class="d-heart-pill${liked ? ' on' : ''}" data-act="heart-toggle" data-id="${esc(m.id)}" id="tl-place-heart-${esc(m.id)}" aria-pressed="${liked}" aria-label="공감 ${heartN}명">♥ ${heartN}</button>
          ${cmN ? `<span class="d-cm-pill">💬 ${cmN}</span>` : ''}
          ${revHtml}
          ${starHtml}
          <a class="d-place-act kakao d-tl-place-kakao" id="tl-place-kakao-${esc(m.id)}" href="${esc(kakaoHref)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" aria-label="${esc(m.title)} 카카오맵으로 열기(새 탭)">카카오맵으로 열기</a>
        </div>
      </div>
    </div>`;
  }
  function placeListInnerHTML() {
    const all = placeEntries();
    const list = placeFiltered();
    if (list.length) return list.map(placeCardHTML).join('');
    return `<div class="d-place-empty" id="place-empty"><span class="big">🍽️</span>${all.length ? '조건에 맞는 곳이 없어요' : '아직 기록한 맛집이 없어요'}<div>${all.length ? '필터나 검색어를 바꿔 보세요' : '+ 맛집 추가 로 가게를 적어 두면 둘 다 함께 볼 수 있어요'}</div></div>`;
  }
  /* v35: 맛집 필터·검색 초기화 뒤 다시 그리기 — 모달이 열려 있으면 모달만, 맛집 탭이면 페이지를 다시 그린다 */
  function placeRefreshUI() {
    if (S.modal) renderModalKeepScroll();
    else if (S.memView === 'place') keepScrollRender();
  }
  /* v38 — 예전 맛집 목록 모달은 맛집 탭 승격(v35) 이후 쓰이지 않아 제거했다. */
  function placeEditModalHTML() {
    const d = S.placeDraft; if (!d) return '';
    const isNew = !d.id;
    const visibleExisting = (d.existingPhotos || []).filter(p => !d.removedPhotoIds.has(p.id));
    const newPhotos = d.newPhotos || [];
    const photoCount = visibleExisting.length + newPhotos.length;
    const catBtns = PLACE_CATS.map(c => `<button type="button" class="d-place-opt${d.cat === c.v ? ' on' : ''}" data-act="place-draft-cat" data-val="${esc(c.v)}" id="place-draft-cat-${esc(c.key)}" aria-pressed="${d.cat === c.v}" ${d.busy ? 'disabled' : ''}>${c.icon} ${esc(c.label)}</button>`).join('');
    const statusBtns = [{ v: 'want', l: '가볼 곳', i: '📌' }, { v: 'visited', l: '다녀옴', i: '✅' }].map(s => `<button type="button" class="d-place-opt${d.status === s.v ? ' on' : ''}" data-act="place-draft-status" data-val="${s.v}" id="place-draft-status-${s.v}" aria-pressed="${d.status === s.v}" ${d.busy ? 'disabled' : ''}>${s.i} ${s.l}</button>`).join('');
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-place-edit-modal" id="place-edit-modal" role="dialog" aria-modal="true" aria-labelledby="place-edit-title">
      <div class="modal-head"><h3 class="modal-title" id="place-edit-title">${isNew ? '🍽️ 맛집 기록 추가' : '🍽️ 맛집 기록 수정'}</h3><button type="button" class="icon-btn" data-act="place-cancel" aria-label="닫기" ${d.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="d-place-ksearch" id="place-ksearch">
          <div class="d-place-ksearch-head"><label class="d-place-ksearch-lbl" for="place-ksearch-input">🔍 장소 검색</label><span class="d-opt">카카오맵</span></div>
          <div class="d-place-ksearch-row">
            <input class="input" id="place-ksearch-input" type="search" placeholder="가게 이름 검색 (예: 강화 금문도)" value="${esc(PLACE_KS.query)}" autocomplete="off" enterkeyhint="search" aria-label="카카오맵에서 가게 검색" ${d.busy ? 'disabled' : ''}>
            <button type="button" class="btn btn-primary d-place-ksearch-btn" data-act="place-ksearch-run" id="place-ksearch-btn" ${(d.busy || PLACE_KS.busy) ? 'disabled' : ''}>${PLACE_KS.busy ? '검색 중…' : '검색'}</button>
          </div>
          <div id="place-ksearch-live" aria-live="polite">${placeKakaoLiveHTML()}</div>
          ${ppPlaceRowHTML()}
        </div>
        <div class="field"><label for="place-title">가게 이름 <span class="d-req">*</span></label><input class="input" id="place-title" data-pd="title" maxlength="60" placeholder="예: 금문도 · 콘부" value="${esc(d.title)}" ${d.busy ? 'disabled' : ''} autocomplete="off"></div>
        <div class="field"><label>유형</label><div class="d-place-opts" role="group" aria-label="유형">${catBtns}</div></div>
        <div class="field"><label>상태</label><div class="d-place-opts" role="group" aria-label="방문 상태">${statusBtns}</div></div>
        <div class="field"><label for="place-addr">주소 <span class="d-opt">(선택)</span></label><input class="input" id="place-addr" data-pd="address" maxlength="150" placeholder="예: 인천광역시 강화군 길상면 강화동로 187" value="${esc(d.address || '')}" ${d.busy ? 'disabled' : ''} autocomplete="off"></div>
        <div class="field"><label for="place-trip">여행 연결 <span class="d-opt">(선택)</span></label>
          <select class="select" id="place-trip" data-change="place-trip" ${d.busy ? 'disabled' : ''}>${tripOptionsHTML(d.tripId || '')}</select>
          <div class="d-hint" id="place-trip-hint">${esc(tripLinkHintHTML(d.tripId || '', d.start_date, d.start_date, d.tripEx || []))}</div>
        </div>
        <div class="field"><label for="place-memo">한 줄 평 · 추천 메뉴 <span class="d-opt">(선택)</span></label><input class="input" id="place-memo" data-pd="memo" maxlength="200" placeholder="예: 흑임자 콩국수 추천 · 웨이팅 있음" value="${esc(d.memo)}" ${d.busy ? 'disabled' : ''} autocomplete="off"></div>
        <div class="field">
          <label>사진 <span style="font-weight:600;color:var(--muted)">(${photoCount}장 · 최대 너비 1200px JPEG 자동 압축)</span></label>
          <div class="d-photo-grid" id="place-photo-grid">
            ${visibleExisting.map(p => `<div class="d-photo-item" data-photo-item="${p.id}"><img data-photo="${p.id}" data-thumb="1" alt="기존 사진" loading="lazy" decoding="async"><button type="button" data-act="place-photo-remove-existing" data-id="${p.id}" aria-label="사진 삭제" ${d.busy ? 'disabled' : ''}>✕</button></div>`).join('')}
            ${newPhotos.map((p, i) => `<div class="d-photo-item" data-new-photo="${i}"><img src="${p.thumbUrl}" alt="새 사진 ${i + 1}" loading="lazy" decoding="async"><button type="button" data-act="place-photo-remove-new" data-idx="${i}" aria-label="사진 삭제" ${d.busy ? 'disabled' : ''}>✕</button></div>`).join('')}
            <label class="d-add-photo"><input type="file" id="place-photo-input" accept="image/*" multiple data-change="place-photos" ${d.busy ? 'disabled' : ''}><span>＋ 사진 추가</span></label>
          </div>
          ${d.compressing ? `<div class="d-progress">사진 처리 중…</div>` : ''}
          ${d.progress ? `<div class="d-progress">${esc(d.progress)}</div>` : ''}
        </div>
        <!-- v34: 시·도/시·군·구 선택 드롭다운과 지도·가게 링크 입력란은 폼에서 숨기고 내부 상태(hidden input)로만 유지한다.
             카카오 검색 선택 시 채워지는 sido/sigungu/url 이 지역 표시·필터·카카오맵으로 열기에 그대로 쓰인다. -->
        <div id="place-hidden-meta" hidden aria-hidden="true">
          <input type="hidden" id="place-sido" data-pd="sido" value="${esc(d.sido || '')}">
          <input type="hidden" id="place-sigungu" data-pd="sigungu" value="${esc(d.sigungu || '')}">
          <input type="hidden" id="place-url" data-pd="url" value="${esc(d.url || '')}">
        </div>
        <div class="modal-foot d-place-edit-foot">
          <button type="button" class="btn" data-act="place-cancel" ${d.busy ? 'disabled' : ''}>취소</button>
          <button type="button" class="btn btn-primary" data-act="place-save" id="place-save-btn" ${d.busy ? 'disabled' : ''}>${d.busy ? '저장 중…' : (isNew ? '추가' : '저장')}</button>
        </div>
        ${!isNew ? `<div class="d-place-del-row"><button type="button" class="d-place-del-quiet" data-act="place-delete" data-id="${esc(d.id)}" id="place-form-del-btn" ${d.busy ? 'disabled' : ''}>이 맛집 삭제</button></div>` : ''}
      </div>
    </div></div>`;
  }
  /* ═══════════════ 🔍 카카오맵 장소 검색 → 가게 정보 자동 입력 (v29) ═══════════════
     · 카카오 Maps SDK(services)는 앱 첫 로딩 때가 아니라 「맛집 추가/수정」 폼을 열 때 1회만 동적 로드한다.
     · 키 미설정·오프라인·도메인 미등록·스크립트 오류가 나도 기존 수동 입력·지도 링크 붙여넣기는 그대로 동작한다. */
  const PLACE_KS_FAIL_MSG = '카카오맵 검색을 불러오지 못했어요. 개발자 콘솔에 https://tmdals6563-lgtm.github.io 도메인이 등록돼 있는지 확인해 주세요.';
  const PLACE_KS_SIDO_ALIAS = [
    ['서울특별시', '서울특별시'], ['부산광역시', '부산광역시'], ['대구광역시', '대구광역시'], ['인천광역시', '인천광역시'],
    ['대전광역시', '대전광역시'], ['울산광역시', '울산광역시'], ['세종특별자치시', '세종특별자치시'],
    ['경기도', '경기도'], ['강원특별자치도', '강원특별자치도'], ['강원도', '강원특별자치도'],
    ['충청북도', '충청북도'], ['충청남도', '충청남도'], ['전북특별자치도', '전북특별자치도'], ['전라북도', '전북특별자치도'],
    ['전남광주통합특별시', '전남광주통합특별시'], ['전라남도', '전남광주통합특별시'], ['광주광역시', '전남광주통합특별시'],
    ['경상북도', '경상북도'], ['경상남도', '경상남도'], ['제주특별자치도', '제주특별자치도'], ['제주도', '제주특별자치도'],
    ['서울', '서울특별시'], ['부산', '부산광역시'], ['대구', '대구광역시'], ['인천', '인천광역시'], ['대전', '대전광역시'],
    ['울산', '울산광역시'], ['세종', '세종특별자치시'], ['경기', '경기도'], ['강원', '강원특별자치도'], ['충북', '충청북도'],
    ['충남', '충청남도'], ['전북', '전북특별자치도'], ['전남', '전남광주통합특별시'], ['광주', '전남광주통합특별시'],
    ['경북', '경상북도'], ['경남', '경상남도'], ['제주', '제주특별자치도'],
  ];
  const PLACE_KS = { query: '', status: 'idle', busy: false, results: [], error: '', sdk: 'idle' }; // sdk: idle | loading | ready | error
  let placeKsSeq = 0;
  let kakaoSdkPromise = null;
  function placeKakaoSearchReset() {
    placeKsSeq++;
    PLACE_KS.query = ''; PLACE_KS.status = 'idle'; PLACE_KS.busy = false; PLACE_KS.results = []; PLACE_KS.error = '';
  }
  function kakaoSdkUsable() {
    return !!(window.kakao && window.kakao.maps && typeof window.kakao.maps.load === 'function' && window.kakao.maps.services && window.kakao.maps.services.Places);
  }
  function loadKakaoMaps() { // 카카오 Maps SDK(services) 동적 1회 로드 — 실패·도메인 미등록·키 없음은 false 로 resolve
    if (PLACE_KS.sdk === 'ready' && kakaoSdkUsable()) return Promise.resolve(true);
    if (kakaoSdkPromise) return kakaoSdkPromise;
    const key = String((CFG && CFG.kakaoJsKey) || '').trim();
    if (!key) { PLACE_KS.sdk = 'error'; refreshPlaceKakaoSearchUI(); return Promise.resolve(false); }
    PLACE_KS.sdk = 'loading';
    kakaoSdkPromise = new Promise(resolve => {
      let settled = false, timer = null;
      const done = ok => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        PLACE_KS.sdk = ok ? 'ready' : 'error';
        if (!ok) kakaoSdkPromise = null; // 다음 검색 시 재시도 가능
        resolve(ok);
        refreshPlaceKakaoSearchUI();
      };
      timer = setTimeout(() => done(false), 10000);
      const old = document.getElementById('kakao-maps-sdk');
      if (old) { try { old.remove(); } catch (e) { } } // 실패했던 이전 태그 정리 후 재시도
      const s = document.createElement('script');
      s.id = 'kakao-maps-sdk';
      s.async = true;
      s.src = 'https://dapi.kakao.com/v2/maps/sdk.js?appkey=' + encodeURIComponent(key) + '&libraries=services&autoload=false';
      s.onload = () => {
        try {
          if (!window.kakao || !window.kakao.maps || typeof window.kakao.maps.load !== 'function') { done(false); return; }
          window.kakao.maps.load(() => {
            if (window.kakao.maps.services && window.kakao.maps.services.Places) done(true); else done(false);
          });
        } catch (e) { done(false); }
      };
      s.onerror = () => done(false);
      document.head.appendChild(s);
    });
    return kakaoSdkPromise;
  }
  function placeKakaoAddr(p) { return String((p && (p.road_address_name || p.address_name)) || '').trim(); }
  function placeKakaoCatLast(p) {
    const segs = String((p && p.category_name) || '').split('>').map(s => s.trim()).filter(Boolean);
    return segs.length ? segs[segs.length - 1] : '';
  }
  function placeCatFromKakao(p) { // 카카오 카테고리 → 맛집 기록 유형(맛집·카페·술집·기타)
    const code = String((p && p.category_group_code) || '');
    const segs = String((p && p.category_name) || '').split('>').map(s => s.trim()).filter(Boolean);
    const has = kws => kws.some(kw => segs.some(sg => sg === kw || sg.includes(kw)));
    if (code === 'CE7' || has(['카페', '디저트', '베이커리', '제과', '빵'])) return '카페';
    const barSeg = segs.some(sg => sg === '바' || sg.endsWith('바') || /(^|\s)(bar|pub|펍)$/i.test(sg));
    if (has(['술집', '호프', '이자카야', '포차', '와인바', '칵테일바', '주점', '맥주']) || barSeg) return '술집';
    if (code === 'FD6' || has(['음식점', '한식', '중식', '일식', '양식', '분식', '뷔페', '식당'])) return '맛집';
    return '기타';
  }
  function placeRegionFromAddress(addr) { // address_name 문자열 폴백 — 로컬 reverseGeocodeKR 실패 시에만 사용
    const s = String(addr || '').replace(/\s+/g, ' ').trim();
    if (!s) return { sido: '', sigungu: '' };
    const head = s.split(' ')[0];
    let sido = '';
    for (const sn of SIDO_NAMES) { if (s === sn || s.startsWith(sn + ' ') || s.startsWith(sn)) { sido = sn; break; } }
    if (!sido) {
      for (const [al, full] of PLACE_KS_SIDO_ALIAS) {
        if (!SIDO_SET.has(full)) continue;
        const hit = al.length <= 3 ? (head === al || s.startsWith(al + ' ')) : s.startsWith(al + ' ');
        if (hit) { sido = full; break; }
      }
    }
    if (!sido) return { sido: '', sigungu: '' };
    const names = sigunguNamesOf(sido);
    let sg = '';
    for (const gn of names) { if (gn && s.includes(gn) && gn.length > sg.length) sg = gn; }
    if (!sg && sido === '세종특별자치시') sg = names[0] || '';
    return { sido, sigungu: sg };
  }
  function placeKakaoRegion(p) { // 우선 로컬 2026 시·도/시·군·구 폴리곤(reverseGeocodeKR) → 실패 시 주소 문자열 매칭
    let r = null;
    try { r = reverseGeocodeKR(Number(p && p.y), Number(p && p.x)); } catch (e) { r = null; }
    if (r && r.sido && SIDO_SET.has(r.sido)) {
      const sg = (r.sigungu && sigunguNamesOf(r.sido).includes(r.sigungu)) ? r.sigungu : '';
      return { sido: r.sido, sigungu: sg };
    }
    const f = placeRegionFromAddress(p && (p.address_name || p.road_address_name));
    return (f.sido && SIDO_SET.has(f.sido)) ? f : { sido: '', sigungu: '' };
  }
  function placeKakaoStatusHTML() {
    if (PLACE_KS.busy || PLACE_KS.status === 'loading') return `<div class="d-ksearch-status" id="place-ksearch-status">🔍 검색 중…</div>`;
    if (PLACE_KS.status === 'error') return `<div class="d-ksearch-status err" id="place-ksearch-status" role="alert">${esc(PLACE_KS.error || PLACE_KS_FAIL_MSG)}</div>`;
    if (PLACE_KS.status === 'none') return `<div class="d-ksearch-status" id="place-ksearch-status">검색 결과가 없어요. 다른 키워드로 찾아보세요.</div>`;
    if (PLACE_KS.status === 'done') return `<div class="d-ksearch-status" id="place-ksearch-status">검색 결과 <b>${PLACE_KS.results.length}</b>곳 · 가게를 누르면 정보가 자동으로 채워져요</div>`;
    if (PLACE_KS.sdk === 'loading') return `<div class="d-ksearch-status" id="place-ksearch-status">카카오맵 불러오는 중…</div>`;
    if (PLACE_KS.sdk === 'error') return `<div class="d-ksearch-status err" id="place-ksearch-status" role="alert">${esc(PLACE_KS_FAIL_MSG)}</div>`;
    return `<div class="d-ksearch-status" id="place-ksearch-status">가게 이름으로 검색하면 카카오맵에서 찾아 정보를 자동으로 채워요</div>`;
  }
  function placeKakaoPhone(p) { // 카카오 장소 전화번호(있을 때만) — 표시용 문자열만 정리
    const s = String((p && p.phone) || '').replace(/\s+/g, ' ').trim();
    return s ? s.slice(0, 40) : '';
  }
  function placeKakaoResultsHTML() {
    if (PLACE_KS.status !== 'done' || !PLACE_KS.results.length) return '';
    return `<div class="d-kresults" id="place-kresults">` + PLACE_KS.results.map((p, i) => {
      const name = String(p.place_name || '').trim();
      const addr = placeKakaoAddr(p);
      const cat = placeKakaoCatLast(p);
      const phone = placeKakaoPhone(p);
      return `<div class="d-kcard" role="button" tabindex="0" data-act="place-kpick" data-idx="${i}" id="place-kpick-${i}" aria-label="${esc(name)} 정보 자동 입력">
        <span class="d-kcard-body">
          <span class="d-kcard-top"><span class="d-kcard-name">${esc(name)}</span>${cat ? `<span class="d-kcard-cat">${esc(cat)}</span>` : ''}</span>
          ${addr ? `<span class="d-kcard-addr">${esc(addr)}</span>` : ''}
          ${phone ? `<span class="d-kcard-phone" id="place-kphone-${i}">☎ ${esc(phone)}</span>` : ''}
        </span>
        <button type="button" class="d-kcard-detail" id="place-kdetail-${i}" data-act="place-kdetail" data-idx="${i}" aria-label="${esc(name)} 상세 정보 보기" onclick="event.stopPropagation()">상세</button>
      </div>`;
    }).join('') + `</div>`;
  }
  function placeKakaoLiveHTML() { return placeKakaoStatusHTML() + placeKakaoResultsHTML(); }
  function refreshPlaceKakaoSearchUI() { // 검색 결과·상태만 갱신(입력 포커스 유지) — 모달이 닫혀 있으면 아무것도 하지 않음
    const live = $('#place-ksearch-live'); if (!live) return;
    live.innerHTML = placeKakaoLiveHTML();
    const btn = $('#place-ksearch-btn');
    if (btn) { btn.disabled = PLACE_KS.busy || !!(S.placeDraft && S.placeDraft.busy); btn.textContent = PLACE_KS.busy ? '검색 중…' : '검색'; }
  }
  async function runPlaceKakaoSearch() {
    if (!S.placeDraft || S.placeDraft.busy || PLACE_KS.busy) return;
    const inp = $('#place-ksearch-input');
    const q = String((inp ? inp.value : PLACE_KS.query) || '').trim();
    PLACE_KS.query = q;
    if (!q) { toast('검색할 가게 이름을 입력해 주세요', true); if (inp) { try { inp.focus(); } catch (e) { } } return; }
    const seq = ++placeKsSeq;
    PLACE_KS.busy = true; PLACE_KS.status = 'loading'; PLACE_KS.error = ''; PLACE_KS.results = [];
    refreshPlaceKakaoSearchUI();
    const ok = await loadKakaoMaps();
    if (!ok) { if (seq === placeKsSeq) { PLACE_KS.busy = false; PLACE_KS.status = 'error'; PLACE_KS.error = PLACE_KS_FAIL_MSG; refreshPlaceKakaoSearchUI(); } return; }
    if (seq !== placeKsSeq || !S.placeDraft || !S.modal || S.modal.type !== 'place-edit') { PLACE_KS.busy = false; return; }
    try {
      const svc = window.kakao.maps.services;
      const places = new svc.Places();
      places.keywordSearch(q, (data, status) => {
        if (seq !== placeKsSeq) return;
        PLACE_KS.busy = false;
        const ST = svc.Status || {};
        const OK = ST.OK || 'OK', ZERO = ST.ZERO_RESULT || 'ZERO_RESULT';
        if (status === OK && Array.isArray(data)) {
          PLACE_KS.results = data.slice(0, 10);
          PLACE_KS.status = PLACE_KS.results.length ? 'done' : 'none';
        } else if (status === ZERO) {
          PLACE_KS.results = []; PLACE_KS.status = 'none';
        } else {
          PLACE_KS.results = []; PLACE_KS.status = 'error';
          PLACE_KS.error = '지도 검색에 실패했어요. 잠시 후 다시 시도해 주세요.';
        }
        refreshPlaceKakaoSearchUI();
      }, { size: 10 });
    } catch (e) {
      PLACE_KS.busy = false; PLACE_KS.status = 'error'; PLACE_KS.error = PLACE_KS_FAIL_MSG;
      refreshPlaceKakaoSearchUI();
    }
  }
  function pickPlaceKakaoResult(idx) { // 후보 탭 → 가게명·유형·지역(내부)·링크(내부)·주소·메모(비어 있을 때만) 자동 입력
    if (!S.placeDraft || S.placeDraft.busy) return;
    const p = PLACE_KS.results[idx]; if (!p) return;
    const d = S.placeDraft;
    const name = String(p.place_name || '').trim().slice(0, 60);
    if (name) d.title = name;
    d.cat = placeCatFromKakao(p);
    const reg = placeKakaoRegion(p);
    if (reg.sido) {
      d.sido = reg.sido;
      d.sigungu = (reg.sigungu && sigunguNamesOf(reg.sido).includes(reg.sigungu)) ? reg.sigungu : '';
    }
    const url = placeSafeUrl(p.place_url);
    if (url) d.url = url;
    // v34: 주소는 「한 줄 평 · 추천 메뉴」가 아니라 별도의 「주소」란에만 자동 입력한다(메모는 그대로 둠)
    const addr = placeKakaoAddr(p);
    if (addr) d.address = addr.slice(0, 150);
    const co = placeKdetailCoords(p);
    if (co) { d.lat = co.lat; d.lng = co.lng; } // v40 — 고른 카카오 장소 좌표를 함께 보관(상세 미니 지도 재사용)
    if (typeof recentPlacesAdd === 'function' && typeof ppNormalize === 'function') { try { recentPlacesAdd(ppNormalize(p)); } catch (e) { } } // v52 — 최근 검색 칩에 저장
    renderModalKeepScroll();
    toast(`「${name || '가게'}」 정보를 채웠어요!`);
  }

  /* ── 🗺️ 카카오 검색 결과 「상세」 미리보기 모달 (v31) ──
     · 상단에 kakao.maps.Map + Marker 실시간 미니 지도(높이 200px · level 3)를 띄우고
     · 도로명/지번 주소·전화(tel:)·2026 지역 매핑을 보여 준 뒤 「이 가게로 선택」으로 기존 자동 입력을 호출한다.
     · 닫기·뒤로가기(popstate)는 상세 모달만 닫고 검색어·결과·폼 입력(PLACE_KS · S.placeDraft)은 그대로 유지한다. */
  let placeKdetailMap = null, placeKdetailMarker = null;
  function clearPlaceKdetailMap() {
    if (placeKdetailMarker) { try { placeKdetailMarker.setMap(null); } catch (e) { } placeKdetailMarker = null; }
    placeKdetailMap = null;
  }
  /* v40 — 🍽️ 맛집 상세(place-view) 모달의 카카오 미니 지도 상태 */
  let placeDetailMap = null, placeDetailMarker = null, placeDetailMapSeq = 0;
  const placeDetailGeoCache = {}; // 주소 → {lat,lng} 메모리 캐시(재렌더 때 같은 주소를 다시 지오코딩하지 않음)
  function clearPlaceDetailMap() {
    placeDetailMapSeq++;
    if (placeDetailMarker) { try { placeDetailMarker.setMap(null); } catch (e) { } placeDetailMarker = null; }
    placeDetailMap = null;
  }
  function placeRecordCoords(m) { // 저장된 카카오 좌표(lat·lng) — 없거나 잘못된 값이면 null
    if (!m || m.lat == null || m.lng == null) return null;
    const lat = Number(m.lat), lng = Number(m.lng);
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
    return { lat, lng };
  }
  function placeKdetailCoords(p) {
    const lat = Number(p && p.y), lng = Number(p && p.x);
    if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
    return { lat, lng };
  }
  function placeKdetailMapFallbackHTML(msg) {
    return `<div class="d-kdetail-map-fb"><span aria-hidden="true">🗺️</span><b>${esc(msg)}</b><small>아래 주소로 확인해 주세요</small></div>`;
  }
  function renderPlacePreviewModal(p, idx, src) { // 🗺️ 카카오 검색 결과 상세 미리보기 모달 HTML (v52: src = place|mem|sub|cand|stay|sched)
    if (!p) return '';
    const kSrc = src || 'place';
    const name = String(p.place_name || '').trim();
    const catFull = String(p.category_name || '').trim();
    const road = String(p.road_address_name || '').trim();
    const jibun = String(p.address_name || '').trim();
    const phone = placeKakaoPhone(p);
    const dial = String(phone || '').replace(/[^\d+]/g, '');
    const hasCoord = !!placeKdetailCoords(p);
    const reg = placeKakaoRegion(p);
    const regText = [reg.sido, reg.sigungu].filter(Boolean).join(' ');
    const placeUrl = placeSafeUrl(p.place_url);
    const addrRows =
      (road ? `<div class="d-kdetail-row"><span class="d-kdetail-lbl">도로명</span><span class="d-kdetail-val" id="place-kdetail-road">${esc(road)}</span></div>` : '') +
      ((jibun && jibun !== road) ? `<div class="d-kdetail-row"><span class="d-kdetail-lbl">${road ? '지번' : '주소'}</span><span class="d-kdetail-val" id="place-kdetail-jibun">${esc(jibun)}</span></div>` : '');
    const mapHTML = hasCoord
      ? `<div class="d-kdetail-map" id="place-kdetail-map" role="application" aria-label="${esc(name || '가게')} 위치 미니 지도 (드래그·확대/축소 가능)"></div>`
      : `<div class="d-kdetail-map fallback" id="place-kdetail-map">${placeKdetailMapFallbackHTML('지도로 표시할 위치 좌표가 없어요')}</div>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-kdetail-modal" id="place-kdetail-modal" role="dialog" aria-modal="true" aria-labelledby="place-kdetail-title">
      <div class="d-kdetail-mapwrap">
        ${mapHTML}
        <button type="button" class="icon-btn d-kdetail-close" data-act="place-kdetail-close" id="place-kdetail-close" aria-label="상세 닫기">✕</button>
      </div>
      <div class="modal-body d-kdetail-body">
        <div class="d-kdetail-head">
          <h3 class="d-kdetail-title" id="place-kdetail-title">${esc(name || '가게')}</h3>
          ${catFull ? `<span class="d-kdetail-cat" id="place-kdetail-cat">${esc(catFull)}</span>` : ''}
        </div>
        <div class="d-kdetail-info">
          ${addrRows}
          ${phone ? `<div class="d-kdetail-row"><span class="d-kdetail-lbl">전화</span><a class="d-kdetail-tel" id="place-kdetail-tel" href="tel:${esc(dial)}">☎ ${esc(phone)}</a></div>` : ''}
          <div class="d-kdetail-row"><span class="d-kdetail-lbl">2026 지역 매핑</span><span class="d-kdetail-val d-kdetail-region" id="place-kdetail-region">${esc(regText || '매핑되는 지역 없음')}</span></div>
        </div>
        <div class="d-kdetail-acts">
          <button type="button" class="btn btn-primary d-kdetail-select" data-act="place-kselect" data-idx="${Number(idx) || 0}" data-src="${esc(kSrc)}" id="place-kdetail-select">${kSrc === 'place' ? '이 가게로 선택' : '이 장소로 선택'}</button>
          ${placeUrl ? `<div class="d-kdetail-links">
            <a class="d-kdetail-link kakao" id="place-kdetail-kakaomap" href="${esc(placeUrl)}" target="_blank" rel="noopener noreferrer">카카오맵 크게 보기 ↗</a>
          </div>` : ''}
        </div>
      </div>
    </div></div>`;
  }
  function mountPlaceKdetailMap() { // 모달 DOM 마운트 직후 실시간 카카오 미니 지도 생성 + relayout
    const k = S.modal;
    if (!k || k.type !== 'place-kdetail') return;
    const p = kdetailResultOf(k); if (!p) return; // v52 — 폼별 검색 결과에서 가져온다
    const el = $('#place-kdetail-map'); if (!el) return;
    if (el.classList.contains('fallback')) return;
    const co = placeKdetailCoords(p);
    if (!co) { el.classList.add('fallback'); el.innerHTML = placeKdetailMapFallbackHTML('지도로 표시할 위치 좌표가 없어요'); return; }
    const km = window.kakao && window.kakao.maps;
    if (!(km && typeof km.Map === 'function' && typeof km.Marker === 'function' && typeof km.LatLng === 'function')) {
      el.innerHTML = `<div class="d-kdetail-map-fb"><span aria-hidden="true">🗺️</span><b>지도 불러오는 중…</b></div>`;
      loadKakaoMaps().then(ok => {
        if (!S.modal || S.modal.type !== 'place-kdetail' || S.modal.idx !== k.idx) return;
        const el2 = $('#place-kdetail-map');
        if (!ok) { if (el2) { el2.classList.add('fallback'); el2.innerHTML = placeKdetailMapFallbackHTML('지도를 불러오지 못했어요'); } return; }
        const km2 = window.kakao && window.kakao.maps;
        if (!(km2 && typeof km2.Map === 'function')) { // v52 — SDK 는 응답했는데 지도 모듈이 없으면 무한 재시도 없이 폴백
          if (el2) { el2.classList.add('fallback'); el2.innerHTML = placeKdetailMapFallbackHTML('지도를 표시하지 못했어요'); }
          return;
        }
        if (el2) el2.innerHTML = '';
        mountPlaceKdetailMap();
      });
      return;
    }
    try {
      clearPlaceKdetailMap();
      const pos = new km.LatLng(co.lat, co.lng);
      // v41 — 검색 상세 미니 지도도 드래그·휠·더블클릭/핀치 줌 허용 (우측 상단 닫기 버튼과 겹치지 않게 ZoomControl 은 두지 않는다)
      const map = new km.Map(el, { center: pos, level: 3, draggable: true, scrollwheel: true, disableDoubleClickZoom: false, keyboardShortcuts: true });
      const marker = new km.Marker({ position: pos, map });
      try {
        if (typeof map.setDraggable === 'function') map.setDraggable(true);
        if (typeof map.setZoomable === 'function') map.setZoomable(true);
        if (km.event && typeof km.event.addListener === 'function') {
          km.event.addListener(map, 'zoom_changed', () => { try { el.setAttribute('data-level', String(map.getLevel())); } catch (e) { } });
        }
      } catch (e) { }
      placeKdetailMap = map; placeKdetailMarker = marker;
      el.classList.add('ready');
      el.setAttribute('data-level', '3');
      el.setAttribute('data-lat', String(co.lat));
      el.setAttribute('data-lng', String(co.lng));
      // 모달 DOM 마운트 직후 레이아웃이 잡힌 다음에도 한 번 더 relayout — 지도 타일이 0px 로 계산되는 것 방지
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { map.relayout(); } catch (e) { } });
      setTimeout(() => { try { map.relayout(); } catch (e) { } }, 120);
    } catch (e) {
      el.classList.add('fallback');
      el.innerHTML = placeKdetailMapFallbackHTML('지도를 표시하지 못했어요');
    }
  }
  /* v40·v47 — 🍽️ 맛집 상세(place-view) · 📸 일반 기록 상세(mem-view) 공용 실시간 카카오 미니 지도 + 핀 마커
     (v41: 높이 200px · 드래그/휠/더블클릭·핀치 줌 + 우측 +/- 버튼 허용)
     · 저장된 좌표(m.lat·m.lng)가 있으면 그대로 사용, 없으면 주소(위치 문자열)를 kakao.maps.services.Geocoder 로 지오코딩
     · 지오코딩 실패 시 Places.keywordSearch 폴백(기록은 상세 장소명만으로 한 번 더 시도)
     · 그래도 실패하면 깨진 박스 없이 지도 박스만 조용히 제거하고 액션 줄에 작은 「카카오맵으로 열기」 링크로 폴백 */
  function detailMapSpec() {
    const k = S.modal; if (!k) return null;
    if (k.type === 'place-view') {
      const m = (S.data.places || []).find(x => x.id === k.id); if (!m) return null;
      const p = placeParse(m);
      const addr = String(p.address || '').trim();
      const reg = placeRegionText(p);
      const saved = placeRecordCoords(m);
      if (!saved && !addr) return null;
      const title = String(m.title || '').trim();
      const kw = [title + (reg ? ' ' + reg : ''), title, addr].filter((q, i, arr) => q && arr.indexOf(q) === i);
      return {
        kind: 'place-view', id: k.id, elId: 'place-view-map', wrapId: 'place-view-map-wrap', fbId: 'place-view-kakao-fb',
        menuId: 'place-view-more-menu',
        actionsSel: '#place-view-modal .d-pv-actions', queries: addr ? [addr] : [], saved,
        addrText: addr || reg || regionLine(m) || '',
        geo: { key: 'place:' + k.id, addr, pid: placeKakaoIdOfUrl(p.url), kwQueries: kw },
        kakaoHref: placeKakaoOpenUrl(m, p), kakaoLabel: `${String(m.title || '')} 카카오맵으로 열기(새 탭)`,
      };
    }
    if (k.type === 'mem-view') {
      const m = (S.data.memories || []).find(x => x.id === k.id); if (!m) return null;
      if (m.sido === OVERSEAS) return null; // 해외는 국내 지오코딩 불가 → 지도 박스 없이 「지도에서 보기」만
      const saved = placeRecordCoords(m);
      const full = memMapQuery(m);
      const loc = String(m.location || '').trim();
      const locClean = /^(plc:|dday:|chk:|sched:|shift:)/i.test(loc) ? '' : loc;
      const title = String(m.title || '').trim();
      const queries = [full].concat((locClean && locClean !== full) ? [locClean] : []).filter(Boolean);
      if (!saved && !queries.length) return null;
      const kw = [full, locClean, title].filter((q, i, arr) => q && arr.indexOf(q) === i);
      return {
        kind: 'mem-view', id: k.id, elId: 'mem-view-map', wrapId: 'mem-view-map-wrap', fbId: 'mem-view-kakao-fb',
        menuId: 'mem-view-more-menu',
        actionsSel: '#mem-view-modal .d-pv-actions', queries, saved,
        addrText: locClean || regionLine(m) || [m.sido, m.sigungu].filter(Boolean).join(' ') || '',
        geo: { key: 'mem:' + k.id, addr: locClean, pid: '', kwQueries: kw },
        kakaoHref: memKakaoOpenUrl(m), kakaoLabel: `${String(m.title || '')} 카카오맵으로 열기(새 탭)`,
      };
    }
    return null;
  }
  /* v72 — 상세 미니 지도: 실패해도 「위치를 불러오는 중…」에 멈추지 않는다.
     · 저장 좌표 → dayMapResolveCoord(주소 지오코딩 → 카카오 장소 id 우선 키워드 → 일반 키워드 · pins.js 와 같은 캐시 공유) 순으로 해석
     · SDK 로드 실패·좌표 해석 실패·9초 안전 타임아웃이면 지도 상자 안에 주소 텍스트 + 「카카오맵으로 열기」 글자 버튼 폴백 */
  function mountPlaceDetailMap() {
    const spec = detailMapSpec();
    if (!spec) return;
    const el = $('#' + spec.elId);
    if (!el) return;
    const seq = placeDetailMapSeq;
    const alive = () => seq === placeDetailMapSeq && S.modal && S.modal.type === spec.kind && S.modal.id === spec.id && document.body.contains(el);
    let finished = false;
    let hardTimer = null;
    const done = () => { finished = true; if (hardTimer) { clearTimeout(hardTimer); hardTimer = null; } };
    const fail = () => {
      if (finished) return; done();
      if (!alive()) return;
      el.classList.remove('loading', 'ready'); el.classList.add('fallback');
      el.setAttribute('data-state', 'fallback');
      el.innerHTML = `<div class="d-pv-map-fb" id="${esc(spec.fbId)}-box">${spec.addrText ? `<span class="d-pv-map-fb-addr" id="${esc(spec.kind)}-map-addr">📍 ${esc(spec.addrText)}</span>` : ''}<a class="d-pv-kakao-fb" id="${esc(spec.fbId)}" href="${esc(spec.kakaoHref)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(spec.kakaoLabel)}">🗺️ 카카오맵으로 열기</a></div>`;
    };
    const show = co => {
      if (finished || !alive() || !co) return;
      const km = window.kakao && window.kakao.maps;
      if (!(km && typeof km.Map === 'function' && typeof km.Marker === 'function' && typeof km.LatLng === 'function')) { fail(); return; }
      try {
        if (placeDetailMarker) { try { placeDetailMarker.setMap(null); } catch (e) { } placeDetailMarker = null; }
        el.innerHTML = '';
        const pos = new km.LatLng(co.lat, co.lng);
        // v41 — 지도 이동·확대/축소 허용: 드래그, 마우스 휠, 더블클릭·모바일 핀치 줌 + 우측 +/- 버튼
        const map = new km.Map(el, { center: pos, level: 3, draggable: true, scrollwheel: true, disableDoubleClickZoom: false, keyboardShortcuts: true });
        const marker = new km.Marker({ position: pos, map });
        try {
          if (typeof map.setDraggable === 'function') map.setDraggable(true);
          if (typeof map.setZoomable === 'function') map.setZoomable(true);
          if (typeof km.ZoomControl === 'function' && km.ControlPosition) {
            map.addControl(new km.ZoomControl(), km.ControlPosition.RIGHT);
            el.setAttribute('data-zoom-control', '1');
          }
          if (km.event && typeof km.event.addListener === 'function') {
            km.event.addListener(map, 'zoom_changed', () => { try { el.setAttribute('data-level', String(map.getLevel())); } catch (e) { } });
          }
        } catch (e) { }
        placeDetailMap = map; placeDetailMarker = marker;
        el.classList.remove('loading', 'fallback');
        el.classList.add('ready');
        el.setAttribute('data-state', 'ready');
        el.setAttribute('data-level', '3');
        el.setAttribute('data-lat', String(co.lat));
        el.setAttribute('data-lng', String(co.lng));
        done();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { map.relayout(); } catch (e) { } });
        setTimeout(() => { try { map.relayout(); } catch (e) { } }, 120);
        setTimeout(() => { try { map.relayout(); } catch (e) { } }, 380);
      } catch (e) { fail(); }
    };
    hardTimer = setTimeout(() => { hardTimer = null; if (!finished) fail(); }, 9000); // 안전 타임아웃 — 영원히 「불러오는 중…」 금지
    const kmNow = () => (window.kakao && window.kakao.maps);
    const resolveCoord = () => {
      if (finished || !alive()) return;
      Promise.resolve(dayMapResolveCoord(spec.geo)).then(co => { if (finished || !alive()) return; if (co) show(co); else fail(); }, () => fail());
    };
    const withSdk = ok => {
      if (finished || !alive()) return;
      if (!ok) { fail(); return; }
      if (spec.saved) { show(spec.saved); return; }
      resolveCoord();
    };
    if (spec.saved) {
      const km = kmNow();
      if (km && typeof km.Map === 'function') { withSdk(true); return; }
    }
    el.classList.add('loading');
    Promise.resolve(loadKakaoMaps()).then(withSdk, () => fail());
  }
  /* v52 — 상세 미리보기 모달이 보고 있는 검색 결과(맛집 폼은 PLACE_KS · 다른 폼은 ppState(form).results) */
  function kdetailResultOf(k) {
    if (!k) return null;
    const src = k.src || 'place';
    if (src === 'place') return (PLACE_KS.results || [])[k.idx] || null;
    const st = ppState(src);
    return (st.results || [])[k.idx] || null;
  }
  function openPlaceKdetail(idx, src) {
    const s = src || 'place';
    const i = Number(idx);
    if (s === 'place') {
      if (!S.modal || S.modal.type !== 'place-edit') return;
      if (!PLACE_KS.results[i]) return;
      S.modal = { type: 'place-kdetail', idx: i, src: 'place', back: 'place-edit' };
    } else {
      if (!ppFormValid(s)) return;
      const def = PP_FORMS[s];
      if (!S.modal || S.modal.type !== def.modal) return;
      const st = ppState(s);
      if (!(st.results || [])[i]) return;
      S.modal = { type: 'place-kdetail', idx: i, src: s, back: def.modal };
    }
    pushHist('modal:place-kdetail');
    renderModal();
  }
  function selectPlaceKdetail(idx) { // 「이 장소로 선택」 — 폼별 자동 입력 함수를 호출하고 상세 모달만 닫는다
    if (!S.modal || S.modal.type !== 'place-kdetail') return;
    const src = S.modal.src || 'place';
    const i = Number(idx);
    if (src === 'place') {
      if (!S.placeDraft || S.placeDraft.busy) return;
      if (!PLACE_KS.results[i]) return;
      S.modal = { type: 'place-edit' };
      histLastKey = '';
      pickPlaceKakaoResult(i); // 가게명·유형·지역·링크·메모 자동 입력 + renderModalKeepScroll()
      return;
    }
    if (!ppFormValid(src)) return;
    const d = ppDraft(src); if (!d || d.busy) return;
    const st = ppState(src); const p = (st.results || [])[i]; if (!p) return;
    S.modal = { type: PP_FORMS[src].modal };
    histLastKey = '';
    ppPickNormalized(src, ppNormalize(p), 'search');
  }

  /* ═══════════════ v52 — 🔍 전 폼 공통 카카오맵 장소 검색 · 📍 현재 위치 · 📷 EXIF 추천 · 🕒 최근/자주 칩 ═══════════════
     · 대상: mem-edit(일반 기록) · sub-edit(세부 기록) · cand-edit(가볼 후보) · stay-edit(숙소·예약) · sched-edit(일정) + 기존 place-edit(맛집)
     · 모든 장소 입력은 선택사항 — 자동으로 덮어쓰지 않고 사용자가 탭한 결과만 폼에 채운다. 직접 입력·수정·비우기 항상 가능.
     · DB 스키마 무변경: 기존 컬럼(location·place·address·lat·lng·sido·sigungu)과 JSON 봉투의 옵셔널 키만 사용 */
  const RECENT_PLACES_KEY = 'our_log_recent_places_v1';
  const RECENT_PLACES_MAX = 10;
  const PP_NEAR_RADIUS = 1000;  // 현재 위치 근처 검색 반경(m) — 가까운 곳 최대 5곳을 거리순(m/km)으로
  const PP_EXIF_RADIUS = 400;   // 사진 EXIF 위치 근처 검색 반경(m)
  const PP_NEAR_HINT = '현재 위치 기준 근처 장소예요. 틀릴 수 있으니 직접 고르거나 수정해 주세요.';
  const PP_EXIF_HINT = '사진 위치 기준 근처 장소예요. 틀릴 수 있으니 누를 때만 입력돼요.';
  const PP_KAKAO_CATS = ['FD6', 'CE7', 'AT4', 'AD5']; // 음식점 · 카페 · 관광명소 · 숙박
  const PP_FORMS = {
    mem:   { modal: 'mem-edit',   draft: () => S.draft },
    sub:   { modal: 'sub-edit',   draft: () => S.subDraft },
    cand:  { modal: 'cand-edit',  draft: () => S.candDraft },
    sched: { modal: 'sched-edit', draft: () => S.schedDraft },
    place: { modal: 'place-edit', draft: () => S.placeDraft },
  };
  function ppFormValid(f) { return typeof f === 'string' && Object.prototype.hasOwnProperty.call(PP_FORMS, f); }
  function ppDraft(f) { const def = PP_FORMS[f]; return def ? def.draft() : null; }
  function ppState(f) {
    if (!S.pp || typeof S.pp !== 'object') S.pp = {};
    let st = S.pp[f];
    if (!st) st = S.pp[f] = { open: false, query: '', status: 'idle', busy: false, results: [], error: '', near: null, nearPoint: null, nearErr: '', nearMsg: '', locBusy: false, exif: null, seq: 0 };
    if (!Array.isArray(st.results)) st.results = [];
    return st;
  }
  function ppReset(f) { if (S.pp && typeof S.pp === 'object') delete S.pp[f]; }
  function ppOpenFormOfModal() {
    if (!S.modal) return '';
    for (const f of Object.keys(PP_FORMS)) if (PP_FORMS[f].modal === S.modal.type) return f;
    return '';
  }
  function ppRedraw(form) {
    if (!S.modal || !ppFormValid(form)) return;
    if (S.modal.type === PP_FORMS[form].modal) renderModalKeepScroll();
  }

  /* ── 🕒 최근 검색한 카카오 장소 (localStorage · 최대 10개 · 개별 삭제) ── */
  function recentPlacesLoad() {
    try {
      const arr = JSON.parse(localStorage.getItem(RECENT_PLACES_KEY) || '[]');
      if (!Array.isArray(arr)) return [];
      return arr.filter(x => x && typeof x === 'object' && String(x.name || '').trim()).slice(0, RECENT_PLACES_MAX);
    } catch (e) { return []; }
  }
  function recentPlacesSave(list) {
    try { localStorage.setItem(RECENT_PLACES_KEY, JSON.stringify((list || []).slice(0, RECENT_PLACES_MAX))); } catch (e) { }
  }
  function recentKeyOf(x) {
    return String((x && x.name) || '').replace(/\s+/g, ' ').trim().toLowerCase(); // v52 — 이름 기준 중복 제거(같은 이름·주소가 빈 주소로 다시 들어와도 1개)
  }
  function recentPlacesAdd(n) {
    if (!n || !String(n.name || '').trim()) return;
    const lat = (n.lat != null && isFinite(Number(n.lat)) && Math.abs(Number(n.lat)) <= 90) ? Number(n.lat) : null;
    const lng = (n.lng != null && isFinite(Number(n.lng)) && Math.abs(Number(n.lng)) <= 180) ? Number(n.lng) : null;
    const entry = {
      name: String(n.name).trim().slice(0, 80), address: String(n.address || '').trim().slice(0, 150),
      lat, lng, category: String(n.category || '').slice(0, 80), catGroup: String(n.catGroup || '').slice(0, 8),
      cat: String(n.cat || '').slice(0, 10), url: placeSafeUrl(n.url), sido: String(n.sido || '').slice(0, 40), sigungu: String(n.sigungu || '').slice(0, 40), ts: Date.now(),
    };
    const k = recentKeyOf(entry);
    const list = recentPlacesLoad().filter(x => recentKeyOf(x) !== k);
    list.unshift(entry);
    recentPlacesSave(list.slice(0, RECENT_PLACES_MAX));
  }
  function recentPlacesRemove(idx) {
    const list = recentPlacesLoad();
    if (!(idx >= 0 && idx < list.length)) return;
    list.splice(idx, 1);
    recentPlacesSave(list);
  }
  /* ── ⭐ 기존 로드된 맛집·기록 데이터에서 자주 등장한 장소 상위 5개 ── */
  function frequentPlaces() {
    const map = new Map();
    const bump = (name, o) => {
      const nm = String(name || '').replace(/\s+/g, ' ').trim();
      if (!nm) return;
      if (/(?:로|길|동|읍|면)\s*\d+(?:-\d+)?/.test(nm)) return; // 주소 문자열은 자주 간 '장소명' 칩에서 제외
      const k = nm.toLowerCase();
      let e = map.get(k);
      if (!e) { e = { name: nm.slice(0, 80), address: '', lat: null, lng: null, category: '', catGroup: '', cat: '', url: '', sido: '', sigungu: '', count: 0, ts: 0 }; map.set(k, e); }
      e.count++;
      const oo = o || {};
      if (!e.address && oo.address) e.address = String(oo.address).slice(0, 150);
      if (e.lat == null && oo.lat != null) { e.lat = oo.lat; e.lng = oo.lng; }
      if (!e.category && oo.category) e.category = oo.category;
      if (!e.cat && oo.cat) e.cat = oo.cat;
      if (!e.url && oo.url) e.url = oo.url;
      if (!e.sido && oo.sido) e.sido = oo.sido;
      if (!e.sigungu && oo.sigungu) e.sigungu = oo.sigungu;
      if ((oo.ts || 0) > e.ts) e.ts = oo.ts || 0;
    };
    for (const m of (S.data.places || [])) {
      const p = placeParse(m); const co = placeRecordCoords(m);
      bump(m.title, { address: p.address || '', lat: co ? co.lat : null, lng: co ? co.lng : null, cat: p.cat || '', url: p.url || '', sido: m.sido || '', sigungu: m.sigungu || '', ts: Date.parse(m.created_at || '') || 0 });
    }
    for (const m of (S.data.memories || [])) {
      const co = placeRecordCoords(m);
      bump(m.location, { lat: co ? co.lat : null, lng: co ? co.lng : null, sido: m.sido || '', sigungu: m.sigungu || '', ts: Date.parse(m.created_at || '') || 0 });
    }
    for (const m of (S.data.subs || [])) {
      const s = subParse(m); const co = subCoords(s, m);
      const nm = (isStaySub(s) || isCandSub(s)) ? s.title : (s.place || s.title);
      if (!nm) continue;
      bump(nm, { lat: co ? co.lat : null, lng: co ? co.lng : null, sido: s.sido || '', sigungu: s.sigungu || '', ts: 0 });
    }
    const recentKeys = new Set(recentPlacesLoad().map(recentKeyOf));
    return [...map.values()].filter(e => !recentKeys.has(recentKeyOf(e)))
      .sort((a, b) => b.count - a.count || (b.ts || 0) - (a.ts || 0)).slice(0, 5);
  }

  /* ── 장소 정규화: 카카오 검색 결과 / 저장된 최근·자주·EXIF 장소를 같은 모양으로 ── */
  function ppCoordsValid(lat, lng) {
    return lat != null && lng != null && isFinite(Number(lat)) && isFinite(Number(lng)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180 && !(Number(lat) === 0 && Number(lng) === 0);
  }
  function ppNormalize(p) {
    if (!p || typeof p !== 'object') return null;
    const isKakao = (p.place_name != null) || (p.x != null && p.y != null && (p.address_name != null || p.road_address_name != null));
    if (isKakao) {
      const name = String(p.place_name || '').trim();
      if (!name && !placeKakaoAddr(p)) return null;
      const co = placeKdetailCoords(p);
      let reg = { sido: '', sigungu: '' };
      try { reg = placeKakaoRegion(p); } catch (e) { }
      const cat = placeCatFromKakao(p);
      return {
        name: name.slice(0, 80), address: placeKakaoAddr(p).slice(0, 150),
        lat: co ? co.lat : null, lng: co ? co.lng : null,
        sido: (reg.sido && SIDO_SET.has(reg.sido)) ? reg.sido : '', sigungu: (reg.sido && SIDO_SET.has(reg.sido)) ? (reg.sigungu || '') : '',
        category: String(p.category_name || '').trim(), catGroup: String(p.category_group_code || '').trim(),
        cat: (cat || ''), url: placeSafeUrl(p.place_url),
      };
    }
    const name = String(p.name || p.place_name || '').trim();
    if (!name) return null;
    const address = String(p.address || p.road_address_name || p.address_name || '').trim();
    const lat0 = Number(p.lat), lng0 = Number(p.lng);
    const co = ppCoordsValid(p.lat, p.lng) ? { lat: lat0, lng: lng0 } : null;
    let sido = String(p.sido || '').trim(), sigungu = String(p.sigungu || '').trim();
    if (!sido || !SIDO_SET.has(sido)) {
      let r = null;
      if (co) { try { r = reverseGeocodeKR(co.lat, co.lng); } catch (e) { } }
      if (r && r.sido && SIDO_SET.has(r.sido)) { sido = r.sido; sigungu = r.sigungu || ''; }
      else if (address) { const f = placeRegionFromAddress(address); if (f.sido && SIDO_SET.has(f.sido)) { sido = f.sido; sigungu = f.sigungu || ''; } else { sido = ''; sigungu = ''; } }
      else { sido = ''; sigungu = ''; }
    }
    if (sido && !SIDO_SET.has(sido)) { sido = ''; sigungu = ''; }
    if (sido && sigungu && !sigunguNamesOf(sido).includes(sigungu)) sigungu = '';
    const category = String(p.category || '').trim();
    let cat = PLACE_CAT_MAP[p.cat] ? p.cat : '';
    if (!cat && category) { try { const cc = placeCatFromKakao({ category_name: category, category_group_code: p.catGroup || '' }); if (cc && cc !== '기타') cat = cc; } catch (e) { } }
    return { name: name.slice(0, 80), address: address.slice(0, 150), lat: co ? co.lat : null, lng: co ? co.lng : null, sido, sigungu, category, catGroup: String(p.catGroup || '').trim(), cat, url: placeSafeUrl(p.url) };
  }
  function ppDistanceText(km) {
    if (km == null || !isFinite(km)) return '';
    return km < 1 ? `${Math.max(1, Math.round(km * 1000))}m` : `${km.toFixed(1)}km`;
  }

  /* ── 선택한 장소를 폼 초안에 반영 (사용자가 탭했을 때만 호출) ── */
  function ppApplyToDraft(form, n) {
    const d = ppDraft(form); if (!d || !n) return false;
    const domSido = (n.sido && SIDO_SET.has(n.sido)) ? n.sido : '';
    let domSigungu = (domSido && n.sigungu && sigunguNamesOf(domSido).includes(n.sigungu)) ? n.sigungu : '';
    let sido = domSido, sigungu = domSigungu;
    if (!sido && n.lat != null && n.lng != null) {
      let r = null; try { r = reverseGeocodeKR(n.lat, n.lng); } catch (e) { }
      if (r && r.sido && SIDO_SET.has(r.sido)) { sido = r.sido; sigungu = r.sigungu || ''; }
    }
    if (form === 'mem') {
      d.location = String(n.name || '').slice(0, 200);
      d.placeAddr = String(n.address || '').slice(0, 150);
      if (sido && SIDO_SET.has(sido)) { d.sido = sido; d.sigungu = sigungu || ''; }
      else if (n.lat != null && n.lng != null && !reverseGeocodeKR(n.lat, n.lng)) { d.sido = OVERSEAS; d.sigungu = ''; }
      d.lat = n.lat != null ? n.lat : null; d.lng = n.lng != null ? n.lng : null;
      const regTxt = [d.sido === OVERSEAS ? '' : d.sido, d.sigungu].filter(Boolean).join(' ');
      d.geoNotice = { kind: d.sido === OVERSEAS ? 'overseas' : 'gps', text: `📍 「${n.name}」을 장소로 선택했어요${regTxt ? ` · 「${regTxt}」 자동 설정` : ''}` };
    } else if (form === 'sub') {
      d.place = String(n.name || '').slice(0, 80);
      d.addr = String(n.address || '').slice(0, 150);
      d.sido = sido; d.sigungu = sigungu;
      d.lat = n.lat != null ? n.lat : null; d.lng = n.lng != null ? n.lng : null;
    } else if (form === 'cand') {
      if (n.name) d.title = String(n.name).slice(0, 80);
      d.place = String(n.address || '').slice(0, 150);
      d.sido = sido; d.sigungu = sigungu;
      d.lat = n.lat != null ? n.lat : null; d.lng = n.lng != null ? n.lng : null;
      if (n.cat === '맛집') d.kind = 'meal'; else if (n.cat === '카페') d.kind = 'cafe';
    } else if (form === 'sched') {
      const line = [n.name, n.address].filter(Boolean).join(' · ').slice(0, 140);
      if (line) d.memo = line;
      d.sido = sido; d.sigungu = sigungu;
      d.lat = n.lat != null ? n.lat : null; d.lng = n.lng != null ? n.lng : null;
    } else if (form === 'place') {
      if (n.name) d.title = String(n.name).slice(0, 60);
      if (n.cat && PLACE_CAT_MAP[n.cat]) d.cat = n.cat;
      if (sido && SIDO_SET.has(sido)) { d.sido = sido; d.sigungu = sigungu || ''; }
      if (n.url) d.url = n.url;
      if (n.address) d.address = String(n.address).slice(0, 150);
      d.lat = n.lat != null ? n.lat : null; d.lng = n.lng != null ? n.lng : null;
    } else return false;
    return true;
  }
  function ppPickNormalized(form, n, from) {
    const d = ppDraft(form); if (!d || d.busy || !n) return;
    if (!ppApplyToDraft(form, n)) return;
    try { recentPlacesAdd(n); } catch (e) { }
    const st = ppState(form);
    if (from === 'search') { st.status = 'idle'; st.results = []; st.busy = false; }
    ppRedraw(form);
    const regTxt = [n.sido, n.sigungu].filter(Boolean).join(' ');
    toast(`「${n.name || '장소'}」을(를) 채웠어요${regTxt ? ` · ${regTxt}` : ''} — 직접 수정하거나 비울 수 있어요`);
  }
  function ppPickSearch(form, idx) {
    const st = ppState(form); const p = (st.results || [])[idx]; if (!p) return;
    ppPickNormalized(form, ppNormalize(p), 'search');
  }
  function ppPickNear(form, idx) {
    const st = ppState(form); const n = (st.near || [])[idx]; if (!n) return;
    ppPickNormalized(form, ppNormalize(n), 'near');
  }
  function ppPickExif(form, idx) {
    const st = ppState(form); const ex = st.exif; const n = ex && (ex.results || [])[idx]; if (!n) return;
    ppPickNormalized(form, ppNormalize(n), 'exif');
  }
  function ppPickChip(form, src, idx) {
    const list = src === 'freq' ? frequentPlaces() : recentPlacesLoad();
    const n = list[idx]; if (!n) return;
    ppPickNormalized(form, ppNormalize(n), src === 'freq' ? 'chip-freq' : 'chip-recent');
  }

  /* ── 카카오 SDK 근처 검색: coord2Address + 카테고리 검색(거리순 · 최대 5곳) ── */
  function kakaoCoordToAddress(lat, lng) {
    return new Promise(resolve => {
      const svc = window.kakao && window.kakao.maps && window.kakao.maps.services;
      if (!svc || typeof svc.Geocoder !== 'function') { resolve(''); return; }
      try {
        const geo = new svc.Geocoder();
        if (typeof geo.coord2Address !== 'function') { resolve(''); return; }
        let done = false;
        const fin = v => { if (!done) { done = true; resolve(v); } };
        geo.coord2Address(lng, lat, (data, status) => {
          const ST = svc.Status || {}; const OK = ST.OK || 'OK';
          if (status === OK && Array.isArray(data) && data[0]) {
            const a = data[0];
            fin(String((a.road_address && a.road_address.address_name) || (a.address && a.address.address_name) || '').trim());
          } else fin('');
        });
        setTimeout(() => fin(''), 8000);
      } catch (e) { resolve(''); }
    });
  }
  function kakaoNearbyPlaces(lat, lng, radius) {
    return new Promise(resolve => {
      const svc = window.kakao && window.kakao.maps && window.kakao.maps.services;
      if (!svc || !svc.Places) { resolve({ ok: false, items: [] }); return; }
      const ST = svc.Status || {}; const OK = ST.OK || 'OK';
      const rad = radius || PP_NEAR_RADIUS;
      const options = { x: String(lng), y: String(lat), radius: rad, sort: 'distance', size: 5 };
      const pick = (data, status) => (status === OK && Array.isArray(data) ? data : []);
      let finished = false;
      const finish = raw => {
        if (finished) return; finished = true;
        const seen = new Set(); const items = [];
        for (const p of raw) {
          const n = ppNormalize(p); if (!n || !n.name) continue;
          const k = (p && p.id != null ? 'id:' + p.id : n.name + '|' + n.address);
          if (seen.has(k)) continue; seen.add(k);
          if (n.lat == null || n.lng == null) continue;
          const kmRaw = geoKm({ lat: Number(lat), lng: Number(lng) }, { lat: n.lat, lng: n.lng });
          if (kmRaw == null || !isFinite(kmRaw)) continue;
          if (kmRaw * 1000 > rad * 1.6) continue;
          items.push(Object.assign({}, n, { distKm: kmRaw, distanceText: ppDistanceText(kmRaw), raw: p }));
        }
        items.sort((a, b) => a.distKm - b.distKm);
        resolve({ ok: true, items: items.slice(0, 5) });
      };
      try {
        let pending = 0, started = 0, collected = [];
        const doneOne = () => { pending--; if (pending <= 0) finish(collected); };
        for (const code of PP_KAKAO_CATS) {
          try {
            const places = new svc.Places();
            if (typeof places.categorySearch === 'function') {
              pending++; started++;
              places.categorySearch(code, (data, status) => { collected = collected.concat(pick(data, status)); doneOne(); }, options);
            }
          } catch (e) { }
        }
        if (!started) {
          const places = new svc.Places();
          if (typeof places.keywordSearch === 'function') {
            pending++;
            places.keywordSearch('', (data, status) => { collected = collected.concat(pick(data, status)); doneOne(); }, options);
          } else { resolve({ ok: false, items: [] }); return; }
        }
        if (pending === 0) { resolve({ ok: true, items: [] }); return; }
        setTimeout(() => finish(collected), 9000);
      } catch (e) { resolve({ ok: false, items: [] }); }
    });
  }

  /* ── 📍 현재 위치로 찾기 — 위치 → 카카오 역지오코딩 + 반경 내 장소 후보 최대 5곳(거리순) ── */
  async function ppLocate(form) {
    if (!ppFormValid(form)) return;
    const d = ppDraft(form); if (!d || d.busy) return;
    const st = ppState(form); if (st.locBusy) return;
    st.locBusy = true; st.near = null; st.nearPoint = null; st.nearErr = ''; st.nearMsg = '';
    ppRedraw(form);
    let pos = null, err = null;
    try { pos = await geoPositionOnce(GEO_OPTS); } catch (e) { err = e; }
    if (ppDraft(form) !== d) { st.locBusy = false; return; }
    if (!pos) {
      st.locBusy = false; st.nearErr = geoErrText(err); st.nearMsg = st.nearErr;
      ppRedraw(form);
      toast(geoErrText(err), true);
      return;
    }
    let reg = null; try { reg = reverseGeocodeKR(pos.lat, pos.lng); } catch (e) { reg = null; }
    const localLabel = reg ? [reg.sido, reg.sigungu].filter(Boolean).join(' ') : '';
    st.nearPoint = { lat: pos.lat, lng: pos.lng, region: localLabel, address: '' };
    ppRedraw(form);
    const ok = await loadKakaoMaps();
    if (ppDraft(form) !== d) { st.locBusy = false; return; }
    if (!ok) {
      st.locBusy = false; st.near = []; st.nearErr = '';
      st.nearMsg = (localLabel ? `현재 위치는 「${localLabel}」 근처예요` : '현재 위치는 확인했어요') + ' · 근처 장소 검색을 불러오지 못했어요. 직접 입력해 주세요.';
      ppRedraw(form);
      return;
    }
    const res = await Promise.all([kakaoCoordToAddress(pos.lat, pos.lng), kakaoNearbyPlaces(pos.lat, pos.lng, PP_NEAR_RADIUS)]);
    if (ppDraft(form) !== d) { st.locBusy = false; return; }
    const sdkAddr = res[0], near = res[1];
    st.locBusy = false;
    st.nearPoint = { lat: pos.lat, lng: pos.lng, region: localLabel, address: sdkAddr || '' };
    if (!near.ok) { st.near = []; st.nearMsg = '근처 장소를 불러오지 못했어요. 직접 입력해 주세요.'; }
    else { st.near = near.items; st.nearMsg = near.items.length ? '' : '근처 장소를 찾지 못했어요. 직접 입력하거나 검색해 주세요.'; }
    ppRedraw(form);
    if (!near.ok || !near.items.length) toast('현재 위치 기준 근처 장소를 찾지 못했어요. 직접 입력하거나 검색해 주세요', true);
  }

  /* ── 🔍 공용 장소 검색 ── */
  async function ppRunSearch(form) {
    if (!ppFormValid(form)) return;
    const d = ppDraft(form); if (!d || d.busy) return;
    const st = ppState(form); if (st.busy) return;
    const inp = document.getElementById('pp-' + form + '-q');
    const q = String((inp ? inp.value : st.query) || '').trim();
    st.query = q;
    if (!q) { toast('검색할 장소 이름이나 주소를 입력해 주세요', true); return; }
    const seq = ++st.seq;
    st.busy = true; st.status = 'loading'; st.error = ''; st.results = [];
    ppRedraw(form);
    const ok = await loadKakaoMaps();
    if (seq !== st.seq || ppDraft(form) !== d) { st.busy = false; return; }
    if (!ok) { st.busy = false; st.status = 'error'; st.error = PLACE_KS_FAIL_MSG; ppRedraw(form); return; }
    try {
      const svc = window.kakao.maps.services;
      const places = new svc.Places();
      places.keywordSearch(q, (data, status) => {
        if (seq !== st.seq) return;
        st.busy = false;
        const ST = svc.Status || {}; const OK = ST.OK || 'OK', ZERO = ST.ZERO_RESULT || 'ZERO_RESULT';
        if (status === OK && Array.isArray(data)) { st.results = data.slice(0, 5); st.status = st.results.length ? 'done' : 'none'; }
        else if (status === ZERO) { st.results = []; st.status = 'none'; }
        else { st.results = []; st.status = 'error'; st.error = '장소 검색에 실패했어요. 잠시 후 다시 시도해 주세요.'; }
        ppRedraw(form);
      }, { size: 5 });
    } catch (e) { st.busy = false; st.status = 'error'; st.error = PLACE_KS_FAIL_MSG; ppRedraw(form); }
  }

  /* ── 📷 EXIF 사진 위치 기반 근처 장소 추천 (탭할 때만 입력 · 자동 덮어쓰기 금지) ── */
  async function exifRecommendForDraft(form, d, gps) {
    if (!ppFormValid(form) || !gps || !ppCoordsValid(gps.lat, gps.lng)) return;
    const st = ppState(form);
    let reg = null; try { reg = reverseGeocodeKR(Number(gps.lat), Number(gps.lng)); } catch (e) { }
    const region = reg ? [reg.sido, reg.sigungu].filter(Boolean).join(' ') : '';
    st.exif = { status: 'loading', lat: Number(gps.lat), lng: Number(gps.lng), region, results: [] };
    ppRedraw(form);
    const ok = await loadKakaoMaps();
    if (ppDraft(form) !== d) return;
    if (!ok) { st.exif = { status: 'error', lat: Number(gps.lat), lng: Number(gps.lng), region, results: [] }; ppRedraw(form); return; }
    const near = await kakaoNearbyPlaces(Number(gps.lat), Number(gps.lng), PP_EXIF_RADIUS);
    if (ppDraft(form) !== d) return;
    if (!near.ok) { st.exif = { status: 'error', lat: Number(gps.lat), lng: Number(gps.lng), region, results: [] }; ppRedraw(form); return; }
    st.exif = { status: near.items.length ? 'done' : 'none', lat: Number(gps.lat), lng: Number(gps.lng), region, results: near.items.slice(0, 5) };
    ppRedraw(form);
  }

  /* ── 공용 블록 HTML ── */
  function ppResultsHTML(form) {
    const st = ppState(form);
    if (st.status === 'loading') return `<div class="d-ksearch-status" id="pp-${form}-status">🔍 검색 중…</div>`;
    if (st.status === 'error') return `<div class="d-ksearch-status err" id="pp-${form}-status" role="alert">${esc(st.error || PLACE_KS_FAIL_MSG)}</div>`;
    if (st.status === 'none') return `<div class="d-ksearch-status" id="pp-${form}-status">검색 결과가 없어요. 다른 키워드로 찾아보세요.</div>`;
    if (st.status !== 'done') return `<div class="d-ksearch-status" id="pp-${form}-status">장소 이름이나 주소로 검색하면 카카오맵에서 찾아요</div>`;
    return `<div class="d-kresults" id="pp-${form}-results">` + (st.results || []).map((p, i) => {
      const n = ppNormalize(p); if (!n) return '';
      const cat = placeKakaoCatLast(p);
      return `<div class="d-kcard" role="button" tabindex="0" data-act="pp-pick" data-form="${form}" data-idx="${i}" id="pp-${form}-pick-${i}" aria-label="${esc(n.name)} 장소 채우기">
        <span class="d-kcard-body">
          <span class="d-kcard-top"><span class="d-kcard-name">${esc(n.name)}</span>${cat ? `<span class="d-kcard-cat">${esc(cat)}</span>` : ''}</span>
          ${n.address ? `<span class="d-kcard-addr">${esc(n.address)}</span>` : ''}
        </span>
        <button type="button" class="d-kcard-detail" id="pp-${form}-detail-${i}" data-act="pp-kdetail" data-form="${form}" data-idx="${i}" aria-label="${esc(n.name)} 상세 정보 보기" onclick="event.stopPropagation()">상세</button>
      </div>`;
    }).join('') + `</div>`;
  }
  function ppNearHTML(form) {
    const st = ppState(form);
    const hasPoint = !!st.nearPoint;
    if (!st.locBusy && !hasPoint && !st.nearErr && !st.nearMsg) return '';
    if (st.locBusy) return `<div class="d-pp-near" id="pp-${form}-near"><div class="d-pp-note" id="pp-${form}-nearloading">📍 현재 위치로 근처 장소를 찾는 중…</div></div>`;
    const items = st.near || [];
    const point = st.nearPoint || {};
    const locTxt = point.region || point.address || '';
    const extraAddr = (point.address && point.region && point.address !== point.region) ? point.address.replace(point.region, '').replace(/^[\s,·]+/, '') : '';
    if (st.nearErr && !items.length && !hasPoint) {
      return `<div class="d-pp-near" id="pp-${form}-near"><div class="d-ksearch-status err" id="pp-${form}-nearerr" role="alert">${esc(st.nearErr)}</div></div>`;
    }
    const list = items.length ? `<div class="d-kresults d-pp-nearlist" id="pp-${form}-nearlist">` + items.map((n, i) => {
      const cat = String(n.category || '').split('>').pop().trim();
      return `<div class="d-kcard" role="button" tabindex="0" data-act="pp-pick-near" data-form="${form}" data-idx="${i}" id="pp-${form}-near-${i}" aria-label="${esc(n.name)} ${esc(n.distanceText || '')} 현재 위치 근처 장소 선택">
        <span class="d-kcard-body">
          <span class="d-kcard-top"><span class="d-kcard-name">${esc(n.name)}</span><span class="d-kcard-cat d-pp-dist">${esc(n.distanceText || '')}</span>${cat ? `<span class="d-kcard-cat">${esc(cat)}</span>` : ''}</span>
          ${n.address ? `<span class="d-kcard-addr">${esc(n.address)}</span>` : ''}
        </span>
      </div>`;
    }).join('') + `</div>` : '';
    const msg = st.nearMsg || (items.length ? '' : '근처 장소를 찾지 못했어요. 직접 입력하거나 검색해 주세요.');
    return `<div class="d-pp-near" id="pp-${form}-near">
        <div class="d-pp-note" id="pp-${form}-nearnote">${esc(PP_NEAR_HINT)}</div>
        ${locTxt ? `<div class="d-pp-nearloc" id="pp-${form}-nearloc">📍 ${esc(locTxt)}${extraAddr ? ` · ${esc(extraAddr)}` : ''}</div>` : ''}
        ${items.length ? `<div class="d-pp-note2">가까운 곳 ${items.length}곳 · 거리순 · 누르면 그 장소로 채워져요</div>` : ''}
        ${list}
        ${msg ? `<div class="d-ksearch-status" id="pp-${form}-nearmsg">${esc(msg)}</div>` : ''}
      </div>`;
  }
  function ppExifHTML(form) {
    const st = ppState(form); const ex = st.exif; if (!ex) return '';
    if (ex.status === 'loading') return `<div class="d-pp-exif" id="pp-${form}-exif"><div class="d-pp-exif-head">📷 사진 위치 기준 근처 장소</div><div class="d-ksearch-status" id="pp-${form}-exifmsg">사진 위치로 근처 장소를 찾는 중…</div></div>`;
    const regTxt = ex.region ? ` (${ex.region})` : '';
    const note = `<div class="d-pp-exif-note" id="pp-${form}-exifnote">${esc(PP_EXIF_HINT)}</div>`;
    if (ex.status === 'error' || ex.status === 'none') {
      return `<div class="d-pp-exif" id="pp-${form}-exif"><div class="d-pp-exif-head">📷 사진 위치${esc(regTxt)} 기준 근처 장소</div>${note}<div class="d-ksearch-status" id="pp-${form}-exifmsg">${ex.status === 'none' ? '근처 장소를 찾지 못했어요. 지도에서 직접 골라 주세요.' : '근처 장소를 불러오지 못했어요. 지도에서 직접 골라 주세요.'}</div></div>`;
    }
    const items = ex.results || [];
    return `<div class="d-pp-exif" id="pp-${form}-exif"><div class="d-pp-exif-head">📷 사진 위치${esc(regTxt)} 기준 근처 장소 <span class="cnt">${items.length}</span></div>${note}<div class="d-pp-exif-list" id="pp-${form}-exiflist">${items.map((n, i) => `<button type="button" class="d-pp-exif-chip" data-act="pp-pick-exif" data-form="${form}" data-idx="${i}" id="pp-exif-${form}-${i}" aria-label="${esc(n.name)} 장소로 채우기"><span class="d-pp-exif-top"><b>${esc(n.name)}</b>${n.distanceText ? `<span class="d-pp-dist">${esc(n.distanceText)}</span>` : ''}</span>${n.address ? `<small>${esc(n.address)}</small>` : ''}</button>`).join('')}</div></div>`;
  }
  function ppChipsHTML(form) {
    const d = ppDraft(form); const dis = (d && d.busy) ? 'disabled' : '';
    const recent = recentPlacesLoad();
    const freq = frequentPlaces();
    if (!recent.length && !freq.length) return '';
    const recentHtml = recent.length ? `<div class="d-pp-chipsec" id="pp-recent-${form}">
        <span class="d-pp-chiplbl">🕒 최근 검색</span>
        <div class="d-pp-chiplist">${recent.map((r, i) => `<span class="d-pp-chipwrap"><button type="button" class="d-pp-chip" data-act="pp-chip" data-form="${form}" data-src="recent" data-idx="${i}" id="pp-recent-chip-${form}-${i}" ${dis}>🕒 ${esc(r.name)}</button><button type="button" class="d-pp-chipx" data-act="pp-chip-del" data-form="${form}" data-idx="${i}" id="pp-recent-del-${form}-${i}" aria-label="${esc(r.name)} 최근 검색에서 삭제" ${dis}>×</button></span>`).join('')}</div>
      </div>` : '';
    const freqHtml = freq.length ? `<div class="d-pp-chipsec" id="pp-freq-${form}">
        <span class="d-pp-chiplbl">⭐ 자주 간 곳</span>
        <div class="d-pp-chiplist">${freq.map((r, i) => `<button type="button" class="d-pp-chip freq" data-act="pp-chip" data-form="${form}" data-src="freq" data-idx="${i}" id="pp-freq-chip-${form}-${i}" ${dis}>⭐ ${esc(r.name)}${r.count > 1 ? ` <em>${r.count}회</em>` : ''}</button>`).join('')}</div>
      </div>` : '';
    return `<div class="d-pp-chips" id="pp-chips-${form}">${recentHtml}${freqHtml}</div>`;
  }
  function ppExtrasHTML(form) {
    return ppNearHTML(form) + ppExifHTML(form) + ppChipsHTML(form);
  }
  function ppBlockHTML(form) {
    const st = ppState(form);
    const d = ppDraft(form); const dis = (d && d.busy) ? 'disabled' : '';
    return `<div class="d-pp" id="pp-${form}" data-form="${form}">
        <div class="d-pp-btns">
          <button type="button" class="d-pp-btn d-pp-searchbtn" data-act="pp-open" data-form="${form}" id="pp-${form}-open" aria-expanded="${!!st.open}">🔍 장소 검색</button>
          <button type="button" class="d-pp-btn d-pp-locatebtn" data-act="pp-locate" data-form="${form}" id="pp-${form}-locate" ${(dis || st.locBusy) ? 'disabled' : ''}>${st.locBusy ? '📍 위치 찾는 중…' : '📍 현재 위치로 찾기'}</button>
        </div>
        <div class="d-pp-panel" id="pp-${form}-panel"${st.open ? '' : ' hidden'}>
          <div class="d-pp-row">
            <input class="input" id="pp-${form}-q" type="search" placeholder="장소 이름·주소 검색 (예: 강화 877 스테이)" value="${esc(st.query || '')}" autocomplete="off" enterkeyhint="search" aria-label="카카오맵에서 장소 검색" ${dis}>
            <button type="button" class="btn btn-primary d-pp-run" data-act="pp-run" data-form="${form}" id="pp-${form}-run" ${(dis || st.busy) ? 'disabled' : ''}>${st.busy ? '검색 중…' : '검색'}</button>
          </div>
          <div id="pp-${form}-live" aria-live="polite">${ppResultsHTML(form)}</div>
        </div>
        <div class="d-pp-tip" id="pp-${form}-tip">장소 입력은 선택사항이에요 · 직접 입력하거나 자동 입력된 값을 자유롭게 고쳐도 돼요</div>
        <div id="pp-${form}-extras">${ppExtrasHTML(form)}</div>
      </div>`;
  }
  function ppPlaceRowHTML() { // 맛집(place-edit) 폼 — 기존 검색창·결과는 그대로 두고 공용 버튼·추천·칩만 붙인다
    const st = ppState('place'); const d = S.placeDraft; const dis = (d && d.busy) ? 'disabled' : '';
    return `<div class="d-pp d-pp-place" id="pp-place" data-form="place">
        <div class="d-pp-btns">
          <button type="button" class="d-pp-btn d-pp-searchbtn" data-act="pp-open" data-form="place" id="pp-place-open" aria-expanded="true">🔍 장소 검색</button>
          <button type="button" class="d-pp-btn d-pp-locatebtn" data-act="pp-locate" data-form="place" id="pp-place-locate" ${(dis || st.locBusy) ? 'disabled' : ''}>${st.locBusy ? '📍 위치 찾는 중…' : '📍 현재 위치로 찾기'}</button>
        </div>
        <div id="pp-place-extras">${ppExtrasHTML('place')}</div>
      </div>`;
  }
  function ppRedrawOpenForm() {
    const f = ppOpenFormOfModal();
    if (f) renderModalKeepScroll();
  }

  /* v38 — 맛집 수정 폼을 닫을 때 돌아갈 모달: 수정이면 그 맛집 상세(place-view · 출처 유지), 새 추가면 null(맛집 탭)
     v46 — 여행 상세에서 「🍽️ 맛집·카페 추가」로 연 새 추가면 그 여행 상세(trip-view)로 복귀 */
  function placeBackModal() {
    const b = S.placeBack;
    if (b && b.type === 'view' && b.id) return { type: 'place-view', id: b.id, from: b.from || 'page', tripId: b.tripId || null, photoIdx: 0, zoom: false };
    if (b && b.type === 'trip' && b.id) return { type: 'trip-view', id: b.id };
    return null;
  }
  function openPlaceDetail(id, from, tripId) {
    const m = (S.data.places || []).find(x => x.id === id);
    if (!m) { toast('맛집 기록을 찾을 수 없어요', true); return; }
    const f = from || 'page';
    S.placeRateOpen = false; // 모달을 새로 열면 「우리의 평가」는 기본 접힘
    S.modal = { type: 'place-view', id, from: f, tripId: (f === 'trip-view' && tripId) ? tripId : null, photoIdx: 0, zoom: false };
    pushHist('modal:place-view');
    renderModal();
  }
  function openPlaceEdit(id, opts) {
    const o = opts || {};
    let m = null;
    if (id) { m = S.data.places.find(x => x.id === id); if (!m) return; }
    const p = m ? placeParse(m) : { cat: '맛집', rating: 0, status: 'want', revisit: '', url: '', memo: '', address: '', tripId: '', tripEx: [] };
    const prev = S.modal;
    S.placeRateOpen = false;
    // v38: 수정은 직전 맛집 상세(place-view)로 복귀 — 그 상세가 어디서 왔는지(from·tripId)도 그대로 기억한다
    // v46: 여행 상세에서 연 새 추가는 저장·취소 시 그 여행 상세로 복귀한다
    S.placeBack = m
      ? ((prev && prev.type === 'place-view' && prev.id === m.id)
        ? { type: 'view', id: m.id, from: prev.from || 'page', tripId: prev.tripId || null }
        : { type: 'view', id: m.id, from: 'page', tripId: null })
      : (o.tripId ? { type: 'trip', id: o.tripId } : null);
    S.placeDraft = {
      id: m ? m.id : null,
      title: m ? (m.title || '') : '',
      cat: p.cat, status: p.status, rating: p.rating, revisit: p.revisit, // 기존 레코드의 예전 rating·revisit 은 숨은 상태로 보존(수정해도 잃지 않음)
      sido: m ? (m.sido || '') : '', sigungu: m ? (m.sigungu || '') : '',
      url: p.url || '',
      address: p.address || '',
      pin: !!p.pin, // v50 — ⭐ 즐겨찾기 고정(보존)
      lat: m ? (placeRecordCoords(m) ? placeRecordCoords(m).lat : null) : null,
      lng: m ? (placeRecordCoords(m) ? placeRecordCoords(m).lng : null) : null,
      memo: m ? placeMemoText(m, p) : '',
      tripId: m ? (p.tripId || '') : (o.tripId || ''), // v46: 여행 연결(선택)
      tripEx: m ? (p.tripEx || []).slice() : [],
      start_date: m ? (m.start_date || todayKST()) : (o.start_date || todayKST()),
      author_label: (m && m.author_label) || currentAuthor(),
      existingPhotos: m ? (m.photos || []).slice() : [],   // v45: 저장된 사진 보존 + 추가/삭제
      removedPhotoIds: new Set(),
      newPhotos: [],
      busy: false, compressing: false, progress: '',
    };
    placeKakaoSearchReset();
    ppReset('place'); // v52 — 현재 위치·EXIF·최근 칩 상태 초기화
    S.modal = { type: 'place-edit' };
    pushHist('modal:place-edit');
    renderModal();
    loadKakaoMaps(); // 카카오 Maps SDK(services)는 「맛집 추가/수정」 폼을 열 때만 1회 지연 로드
    // v37: 모달 오픈 시 자동 제목 포커스(키보드 자동 팝업) 제거
  }
  async function savePlaceDraft() {
    const d = S.placeDraft; if (!d || d.busy) return;
    const title = String(d.title || '').trim();
    if (!title) { toast('가게 이름을 입력해 주세요', true); const el = $('#place-title'); if (el) el.focus(); return; }
    if (title.length > 60) { toast('가게 이름은 60자 이하로 입력해 주세요', true); return; }
    const sido = (d.sido && SIDO_SET.has(d.sido)) ? d.sido : '';
    const sigungu = (sido && d.sigungu && sigunguNamesOf(sido).includes(d.sigungu)) ? d.sigungu : '';
    const cat = PLACE_CAT_MAP[d.cat] ? d.cat : '맛집';
    const status = d.status === 'want' ? 'want' : 'visited';
    const rating = Math.max(0, Math.min(5, Math.round(Number(d.rating) || 0)));
    const revisit = PLACE_REVISIT[d.revisit] ? d.revisit : '';
    // 🗺️ 지도 링크: http(s)만 허용 · 공유 텍스트에서 URL만 추출 · javascript: 등 위험 스킴은 저장 자체를 막는다
    const urlInfo = placeUrlFromInput(d.url);
    if (urlInfo.state === 'invalid') { toast('https:// 또는 http://로 시작하는 링크만 저장할 수 있어요', true); const el = $('#place-url'); if (el) { try { el.focus(); } catch (e) { } } return; }
    const url = urlInfo.url;
    if (url.length > 1000) { toast('링크가 너무 길어요 (1000자 이하)', true); return; }
    const memoText = String(d.memo || '').trim();
    const addrText = String(d.address || '').trim();
    if (memoText.length > 200) { toast('한 줄 평은 200자 이하로 입력해 주세요', true); return; }
    if (addrText.length > 150) { toast('주소는 150자 이하로 입력해 주세요', true); return; }
    let locStr = placeLocation(cat, rating, status, revisit, url);
    let urlInMemo = false;
    if (url && locStr.length > PLACE_LOCATION_MAX) {
      // location 200자 제한을 넘는 긴 링크는 memo 봉투(url)에 함께 보관 — placeParse 가 자동으로 읽는다
      locStr = placeLocation(cat, rating, status, revisit);
      urlInMemo = true;
    }
    // v34: memo 컬럼에는 한 줄 평·추천 메뉴와 주소를 호환 JSON 봉투로 함께 보관(주소·긴 링크가 없으면 예전처럼 평문)
    // v46: 여행 연결(tripId·tripEx)도 같은 봉투에 옵셔널 키로 함께 보관한다
    const memoField = placeMemoEncode(memoText, addrText, urlInMemo ? url : '', { tripId: d.tripId || '', tripEx: d.tripEx || [], pin: d.pin });
    if (memoField.length > 5000) { toast('메모가 너무 길어요', true); return; }
    // v58 — 「여행 연결」에서 고른 일반 여행 기록은 저장 전에 제자리 __trip__ 으로 전환해 연결한다
    if (d.tripId) {
      try {
        const cv = await convertTravelMemTargetIfNeeded(d.tripId);
        if (!cv.ok) { toast(cv.error || '일정표형 여행으로 전환하지 못했어요', true); return; }
      } catch (e) {
        if (e instanceof AuthError) { authLost(); return; }
        toast(e && e.message ? e.message : '일정표형 여행으로 전환하지 못했어요', true); return;
      }
    }
    const wasEdit = !!d.id;
    d.busy = true; renderModalKeepScroll();
    try {
      const coord = (d.lat != null && d.lng != null && isFinite(Number(d.lat)) && isFinite(Number(d.lng))) ? { lat: Number(d.lat), lng: Number(d.lng) } : null;
      const payload = {
        title, start_date: d.start_date || todayKST(), end_date: null,
        sido: sido || null, sigungu: sigungu || null,
        location: locStr,
        tag: PLACE_TAG, author_label: d.author_label || currentAuthor(),
        memo: memoField || null,
        lat: coord ? coord.lat : null, lng: coord ? coord.lng : null,
      };
      if (d.id) payload.id = d.id;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'bad_region' ? '지역을 다시 선택해 주세요' : r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '맛집 기록에 저장하지 못했어요');
      d.id = (r.memory && r.memory.id) || d.id;

      // v45: 새 사진 업로드 (한 장씩, 실패하면 남은 사진을 들고 다시 시도) — 일반 기록과 같은 사진 파이프라인(ledger_date_photo_add)
      const totalNew = d.newPhotos.length;
      let up = 0;
      while (d.newPhotos.length) {
        const ph = d.newPhotos[0];
        d.progress = `사진 ${up + 1}/${totalNew} 저장 중…`; renderModalKeepScroll();
        const rr = await rpc('ledger_date_photo_add', {
          p_token: S.token, p_memory_id: d.id, p_data: ph.base64, p_thumb: ph.thumbBase64,
          p_mime: 'image/jpeg', p_width: ph.width, p_height: ph.height,
        });
        if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
        d.existingPhotos.push(rr.photo);
        d.newPhotos.shift();
        up++;
        try { URL.revokeObjectURL(ph.url); URL.revokeObjectURL(ph.thumbUrl); } catch (e) { }
      }

      // 삭제 표시한 기존 사진 정리
      for (const pid of [...d.removedPhotoIds]) {
        const rr = await rpc('ledger_date_photo_delete', { p_token: S.token, p_id: pid });
        if (rr && (rr.ok || rr.error === 'not_found')) {
          d.removedPhotoIds.delete(pid);
          d.existingPhotos = d.existingPhotos.filter(p => p.id !== pid);
          dropPhotoCache([pid]);
        } else {
          throw new Error('사진을 삭제하지 못했어요');
        }
      }

      d.busy = false;
      const back = S.placeBack;
      const savedId = d.id || null;
      cleanupPlaceDraft();
      S.placeBack = null;
      await loadData();
      // v38: 수정 완료 → 최신 수정값으로 그 맛집 상세 모달(place-view)로 바로 복귀 · 새 추가 → 맛집 탭 목록
      // v46: 여행 상세에서 연 새 추가는 그 여행 상세(trip-view)로 복귀
      S.placeRateOpen = false;
      S.modal = (wasEdit && savedId)
        ? { type: 'place-view', id: savedId, from: (back && back.type === 'view' && back.from) || 'page', tripId: (back && back.type === 'view' && back.tripId) || null }
        : (back && back.type === 'trip' && back.id ? { type: 'trip-view', id: back.id } : null);
      histLastKey = '';
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      toast(wasEdit ? '맛집 기록을 수정했어요' : '맛집 기록에 추가했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false; d.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.placeDraft === d) renderModal();
      toast(e && e.message ? e.message : '저장하지 못했어요', true);
    }
  }
  async function deletePlace(id) {
    if (!id || placeBusy) return;
    const m = S.data.places.find(x => x.id === id);
    if (!m) return;
    if (!confirm(`‘${m.title || '가게'}’을(를) 휴지통으로 이동할까요?\n(설정 → 휴지통에서 되살릴 수 있어요)`)) return;
    placeBusy = true;
    try {
      // v50 — __trash__ 레코드로 소프트 삭제(사진·평가·코멘트·하트 그대로 보존)
      const env = trashEnvelope('place', PLACE_TAG, m.memo || '');
      const r = await saveDateMemory(trashRecordPayload(m, env));
      if (!r || !r.ok) throw new Error('맛집 기록을 휴지통으로 옮기지 못했어요');
      if (S.placeDraft && S.placeDraft.id === id) cleanupPlaceDraft();
      if (S.placeBack && S.placeBack.id === id) S.placeBack = null;
      if (S.modal && ((S.modal.type === 'place-view' && S.modal.id === id) || S.modal.type === 'place-edit')) { S.modal = null; histLastKey = ''; }
      await loadData();
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      showUndoToast(id);
    } catch (e) {
      if (e instanceof AuthError) { placeBusy = false; authLost(); return; }
      toast(e && e.message ? e.message : '휴지통으로 옮기지 못했어요', true);
    } finally { placeBusy = false; }
  }
  /* v43 — 큰 「♥ 공감」 박스 대신 슬림 하트 배지(♥ N) 옆에 작게 보여 줄 공감한 사람 이름(중복 제거) */
  function heartNamesOf(id) {
    const names = [];
    for (const h of heartsFor(id)) {
      const n = shownAuthor(socialAuthor(h));
      if (n && names.indexOf(n) < 0) names.push(n);
    }
    return names;
  }
  /* ⭐ 우리의 평가 — 승민/교영 각자 별점·재방문 의사 (__place_rate__ 1인 1레코드 · 상세 모달에서 바로 저장/변경) */
  function placeRateSectionHTML(m) {
    const sum = placeRateSummary(m.id);
    const p = placeParse(m);
    const me = currentAuthor();
    const meDisp = myDisplayName();
    const mine = sum.byAuthor[me] || { rating: 0, revisit: '' };
    const rows = PLACE_RATE_PEOPLE.map(name => {
      const r = sum.byAuthor[name];
      const isMe = name === me;
      const nm = isMe ? meDisp : name;
      const who = `<span class="d-pv-rate-who">${esc(nm)}${isMe ? '<span class="d-pv-rate-me-tag">나</span>' : ''}</span>`;
      if (!r) return `<div class="d-pv-rate-person empty" data-author="${esc(name)}" id="place-rate-row-${esc(name)}">${who}<span class="d-pv-rate-none">아직 평가 전</span></div>`;
      const stars = r.rating ? `<span class="d-place-stars" id="place-rate-stars-${esc(name)}" aria-label="별점 ${r.rating}점">${starsText(r.rating)} <b>${r.rating}</b></span>` : `<span class="d-pv-rate-none" id="place-rate-stars-${esc(name)}">별점 없음</span>`;
      const rev = r.revisit ? `<span class="d-pv-rate-revbadge${r.revisit === 'yes' ? ' yes' : ''}" id="place-rate-person-rev-${esc(name)}">${esc(PLACE_RATE_REVISIT[r.revisit])}</span>` : '';
      return `<div class="d-pv-rate-person" data-author="${esc(name)}" id="place-rate-row-${esc(name)}">${who}${stars}${rev}</div>`;
    }).join('');
    // 예전 방식(맛집 레코드 location 의 rating·revisit)으로 저장된 평가가 있으면 평가가 없을 때만 안내로 보여 준다(원본 호환)
    let legacyNote = '';
    if (!sum.any && (p.rating || p.revisit)) {
      const bits = [];
      if (p.rating) bits.push(`★${p.rating}`);
      if (p.revisit) bits.push(PLACE_REVISIT[p.revisit]);
      legacyNote = `<div class="d-pv-rate-legacy" id="place-rate-legacy">예전에 적어 둔 별점·재방문: ${esc(bits.join(' · '))}</div>`;
    }
    const avgLabel = sum.count ? placeRateAvgLabel(sum, true) : (sum.any ? '별점 아직 없음' : '아직 없음');
    const starBtns = [1, 2, 3, 4, 5].map(n => `<button type="button" class="d-place-star${mine.rating >= n ? ' on' : ''}" data-act="place-rate-star" data-val="${n}" id="place-rate-star-${n}" aria-label="별점 ${n}점" aria-pressed="${mine.rating >= n}" ${placeRateBusy ? 'disabled' : ''}>${mine.rating >= n ? '★' : '☆'}</button>`).join('');
    const revBtns = [['yes', '또 가고 싶음'], ['maybe', '보통'], ['no', '글쎄']].map(([v, l]) => `<button type="button" class="d-place-opt${mine.revisit === v ? ' on' : ''}" data-act="place-rate-revisit" data-val="${v}" id="place-rate-rev-btn-${v}" aria-pressed="${mine.revisit === v}" ${placeRateBusy ? 'disabled' : ''}>${l}</button>`).join('');
    const curTxt = (mine.rating || mine.revisit)
      ? [mine.rating ? `★${mine.rating}` : '', mine.revisit ? PLACE_RATE_REVISIT[mine.revisit] : ''].filter(Boolean).join(' · ')
      : '아직 평가 전';
    // v40 — 기본은 접힘: 평균·각자 요약만 슬림하게 보여 주고, 「평가하기 / 내 평가 수정」 버튼으로 내 평가 입력만 펼친다
    const rated = !!(mine.rating || mine.revisit);
    const open = !!S.placeRateOpen;
    const toggleTxt = rated ? '내 평가 수정' : '평가하기';
    return `<section class="d-pv-rate" id="place-view-rate" aria-label="우리의 평가">
        <div class="d-pv-rate-head">
          <h4>⭐ 우리의 평가</h4><span class="cnt" id="place-rate-avg">${esc(avgLabel)}</span>
          <button type="button" class="d-pv-rate-toggle" data-act="place-rate-toggle" id="place-rate-toggle" aria-expanded="${open ? 'true' : 'false'}" aria-controls="place-rate-collapse">${toggleTxt}</button>
        </div>
        <div class="d-pv-rate-people" id="place-rate-people">${rows}</div>
        ${legacyNote}
        <div class="d-pv-rate-collapse${open ? ' open' : ''}" id="place-rate-collapse"${open ? '' : ' inert aria-hidden="true"'}>
          <div class="d-pv-rate-me-inner">
            <div class="d-pv-rate-me" id="place-rate-me">
              <div class="d-pv-rate-melbl">✍️ ${esc(meDisp)}님의 평가 <span class="d-pv-rate-cur" id="place-rate-cur">${esc(curTxt)}</span></div>
              <div class="d-pv-rate-stars" role="group" aria-label="내 별점">${starBtns}</div>
              <div class="d-place-opts d-pv-rate-revs" role="group" aria-label="재방문 의사">${revBtns}</div>
            </div>
          </div>
        </div>
      </section>`;
  }
  /* v40 — 「우리의 평가」 접기/펼치기 상태를 현재 모달 DOM에 바로 반영(재렌더 없이 부드러운 전환) */
  function applyPlaceRateOpen() {
    const open = !!S.placeRateOpen;
    const wrap = $('#place-rate-collapse');
    const btn = $('#place-rate-toggle');
    if (wrap) {
      wrap.classList.toggle('open', open);
      if (open) { wrap.removeAttribute('inert'); wrap.removeAttribute('aria-hidden'); }
      else { wrap.setAttribute('inert', ''); wrap.setAttribute('aria-hidden', 'true'); }
    }
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  /* v40 — 원탭 상태 전환: 가볼 곳 → 다녀옴(방문일이 비면 오늘 날짜 자동 채움) / 다녀옴 → 가볼 곳 */
  let placeStatusBusy = false;
  async function togglePlaceStatus(id) {
    if (!id || placeStatusBusy) return;
    const m = (S.data.places || []).find(x => x.id === id);
    if (!m) return;
    const p = placeParse(m);
    const next = p.status === 'want' ? 'visited' : 'want';
    const startDate = (next === 'visited' && !m.start_date) ? todayKST() : (m.start_date || null);
    const coord = placeRecordCoords(m);
    placeStatusBusy = true;
    try {
      const payload = {
        id: m.id, title: m.title, start_date: startDate, end_date: m.end_date || null,
        sido: m.sido || null, sigungu: m.sigungu || null,
        location: placeLocation(p.cat, p.rating, next, p.revisit, p.url),
        tag: PLACE_TAG, author_label: m.author_label || currentAuthor(), memo: m.memo || null,
        lat: coord ? coord.lat : null, lng: coord ? coord.lng : null,
      };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(next === 'visited' ? '다녀옴으로 표시하지 못했어요' : '가볼 곳으로 되돌리지 못했어요');
      await refreshAfterInternalChange();
      toast(next === 'visited' ? '✅ 다녀옴으로 표시했어요' : '📌 가볼 곳으로 되돌렸어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '상태를 바꾸지 못했어요', true);
    } finally { placeStatusBusy = false; }
  }
  /* 상세 모달에서 별점·재방문 의사 클릭 → 내 평가(__place_rate__) 즉시 저장/수정(1인 1레코드 upsert) */
  async function setPlaceRate(placeId, patch) {
    if (!placeId || placeRateBusy) return;
    const place = (S.data.places || []).find(x => x.id === placeId);
    if (!place) return;
    const me = currentAuthor();
    const mineRec = placeRates(placeId).find(x => x.author === me);
    const cur = mineRec ? { rating: mineRec.rating, revisit: mineRec.revisit } : { rating: 0, revisit: '' };
    const next = Object.assign({}, cur, patch || {});
    if (next.rating === cur.rating && next.revisit === cur.revisit) return;
    placeRateBusy = true;
    try {
      const memo = JSON.stringify({ _pr: 1, r: next.rating, v: next.revisit });
      const payload = {
        title: me, start_date: (mineRec && mineRec.start_date) || todayKST(), end_date: null,
        location: placeId, tag: RATE_TAG, author_label: me, memo,
        sido: null, sigungu: null,
      };
      if (mineRec) payload.id = mineRec.id;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error('평가를 저장하지 못했어요');
      placeRateBusy = false;
      await refreshAfterInternalChange();
      toast(mineRec ? '평가를 바꿨어요' : (patch && patch.rating ? '별점을 남겼어요 ★' : '재방문 의사를 남겼어요'));
    } catch (e) {
      placeRateBusy = false;
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '평가를 저장하지 못했어요', true);
    }
  }
  /* 🍽️ 맛집 기록 상세정보 모달 (v33·v34) — 타임라인·목록 카드 본문을 누르면 수정 폼 대신 이 상세 모달을 먼저 연다.
     공감(__heart__)·코멘트(__comment__)는 일반 기록과 같은 레코드를 location=이 맛집 기록 id 로 재활용한다.
     v34: 우리의 평가(__place_rate__) 섹션 추가 — 승민/교영 각자 별점·재방문 의사를 여기서 바로 남긴다. */
  function placeDetailModalHTML(m) {
    const p = placeParse(m);
    const photos = recordPhotoList(m); // v72 — 소유 사진 + 연결된 참조 사진
    const zoomIdx = Math.max(0, Math.min((S.modal && S.modal.photoIdx) || 0, photos.length - 1));
    const zoomPhoto = photos[zoomIdx] || null;
    const region = placeRegionText(m);
    const want = p.status === 'want';
    const memoShow = placeMemoText(m, p);
    const kakaoHref = placeKakaoOpenUrl(m, p);
    const hasMap = !!(p.address || placeRecordCoords(m));
    const liked = isLikedByMe(m.id);
    const heartN = heartsFor(m.id).length;
    const heartNames = heartNamesOf(m.id);
    const heartLabel = heartN ? `공감 ${heartN}명${heartNames.length ? ` (${heartNames.join(', ')})` : ''}` : '공감 0명';
    const cmts = commentsFor(m.id);
    const dateTxt = m.start_date ? fullDateLabel(m.start_date) : (m.created_at ? fullDateLabel(dateKey(m.created_at)) : '');
    /* v56 — 흩어졌던 6~8개 버튼을 「본문 핵심 1개(다녀옴/가볼 곳) + 우상단 ⋯ 더보기 메뉴 + 하단 ♥·수정」으로 압축 */
    const placeMenu = [
      dvMenuItem('📤', '공유하기', `data-act="share-open" data-kind="place" data-id="${esc(m.id)}"`, 'place-view-share-btn'),
      dvMenuItem('🧳', '여행에 넣기', `data-act="trip-pick-open" data-kind="place" data-id="${esc(m.id)}" aria-label="${esc(m.title)}을(를) 여행에 넣기"`, 'place-view-trip-add-btn'),
      hasMap ? '' : dvMoreLinkHTML('🗺️', '카카오맵으로 열기', kakaoHref, 'place-view-kakao-fb', `${String(m.title || '')} 카카오맵으로 열기(새 탭)`),
    ];
    // v45: 저장된 사진 갤러리 + 기존 라이트박스(일반 기록과 같은 DOM) — 사진이 있을 때만
    const zoom = (S.modal && S.modal.zoom && zoomPhoto)
      ? `<div class="d-lightbox" id="photo-lightbox" data-act="photo-zoom-close" role="dialog" aria-label="사진 크게 보기">
          <button class="lb-close" data-act="photo-zoom-close" aria-label="크게 보기 닫기">✕</button>
          <div class="lb-stage" data-act="noop"><img data-photo="${zoomPhoto.id}" alt="${esc(m.title)} 사진 ${zoomIdx + 1} 크게 보기" id="lightbox-img" decoding="async"></div>
          ${photos.length > 1 ? `<button class="lb-nav prev" data-act="photo-prev" aria-label="이전 사진">‹</button><button class="lb-nav next" data-act="photo-next" aria-label="다음 사진">›</button><span class="lb-counter">${zoomIdx + 1} / ${photos.length}</span>` : ''}
          <div class="lb-tools" data-act="noop"><button type="button" class="lb-tool lb-tool-save" data-act="photo-save" data-photo-id="${esc(zoomPhoto.id)}" data-idx="${zoomIdx}" id="lightbox-save-btn" aria-label="이 사진 기기에 저장">💾 저장</button></div>
        </div>`
      : '';
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-place-view-modal" id="place-view-modal" role="dialog" aria-modal="true" aria-labelledby="place-view-title">
      <div class="modal-head d-dv-head"><h3 class="modal-title" id="place-view-title">${placeCatIcon(p.cat)} ${esc(m.title)}</h3><div class="d-dv-headbtns">${dvMoreMenuHTML('place-view', placeMenu)}<button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="place-view-close-x">✕</button></div></div>
      <div class="modal-body">
        <div class="d-pv-hero">
          <span class="d-pv-ico" aria-hidden="true">${placeCatIcon(p.cat)}</span>
          <div class="d-pv-main">
            <div class="d-pv-head">
              <span class="d-place-badge cat" id="place-view-cat">${esc(placeCatLabel(p.cat))}</span>
              <span class="d-place-badge ${want ? 'want' : 'visited'}" id="place-view-status">${want ? '가볼 곳' : '다녀옴'}</span>
              <span class="d-pv-name" id="place-view-name">${esc(m.title)}</span>
              <button type="button" class="d-pin-btn${p.pin ? ' on' : ''}" data-act="pin-toggle" data-kind="place" data-id="${esc(m.id)}" id="place-pin-btn" aria-pressed="${!!p.pin}" aria-label="${p.pin ? '즐겨찾기 해제' : '즐겨찾기에 고정'}" title="${p.pin ? '즐겨찾기 해제' : '즐겨찾기 고정'}">${p.pin ? '⭐' : '☆'}</button>
            </div>
            ${(p.rating || p.revisit) ? `<div class="d-place-badges d-pv-badges">
              ${p.rating ? `<span class="d-place-stars" id="place-view-stars" aria-label="별점 ${p.rating}점">${starsText(p.rating)} <b>${p.rating}</b></span>` : ''}
              ${p.revisit ? `<span class="d-place-badge revisit${p.revisit === 'yes' ? ' yes' : ''}" id="place-view-revisit">${p.revisit === 'yes' ? '⭐ ' : ''}${esc(PLACE_REVISIT[p.revisit])}</span>` : ''}
            </div>` : ''}
            <div class="d-pv-meta">
              ${(p.address || region) ? `<span class="d-pv-meta-item d-pv-meta-pin" id="place-view-region">📍 ${esc(p.address || region)}</span>` : ''}
              <span class="d-pv-meta-item" id="place-view-author">✍️ ${esc(shownAuthor(m.author_label) || currentAuthor())}</span>
              ${dateTxt ? `<span class="d-pv-meta-item" id="place-view-date">🗓️ ${esc(dateTxt)}</span>` : ''}
              ${tripBadgeHTML(m, 'place-view-trip') ? `<span class="d-pv-meta-item" id="place-view-trip-wrap">${tripBadgeHTML(m, 'place-view-trip')}</span>` : ''}
            </div>
          </div>
        </div>
        ${photos.length ? `<section class="d-pv-photos" id="place-view-photos" aria-label="${esc(m.title)} 사진">
          <div class="d-pv-photos-head"><span>📷 사진</span><span class="cnt">${photos.length}장</span></div>
          <div class="d-pv-photo-grid">
            ${photos.map((ph, i) => `<button type="button" class="d-pv-photo" data-act="photo-zoom" data-idx="${i}" id="place-photo-${esc(ph.id)}" aria-label="${esc(m.title)} 사진 ${i + 1} 크게 보기"><img data-photo="${ph.id}" data-thumb="1" alt="${esc(m.title)} 사진 ${i + 1}" loading="lazy" decoding="async"></button>`).join('')}
          </div>
        </section>` : ''}
        ${hasMap ? `<div class="d-pv-map-wrap" id="place-view-map-wrap">
          <div class="d-pv-map loading" id="place-view-map" role="application" aria-label="${esc(m.title)} 위치 미니 지도 (드래그·확대/축소 가능)"><span class="d-pv-map-load">위치를 불러오는 중…</span></div>
          <a class="d-pv-map-kakao" id="place-view-kakao" href="${esc(kakaoHref)}" target="_blank" rel="noopener noreferrer" aria-label="카카오맵으로 열기" title="카카오맵으로 열기">↗</a>
        </div>` : ''}
        <div class="d-pv-actions" id="place-view-actions">
          ${want
            ? `<button type="button" class="d-pv-status-toggle primary" data-act="place-status-toggle" data-id="${esc(m.id)}" id="place-view-status-toggle" aria-label="다녀옴으로 표시">✓ 다녀옴으로 표시</button>`
            : `<button type="button" class="d-pv-status-toggle d-pv-status-revert" data-act="place-status-toggle" data-id="${esc(m.id)}" id="place-view-status-toggle" aria-label="가볼 곳으로 되돌리기">가볼 곳으로 되돌리기</button>`}
        </div>
        ${memoShow ? `<div class="d-view-memo" id="place-view-memo">${esc(memoShow)}</div>` : ''}
        ${placeRateSectionHTML(m)}
        ${memCommentsHTML(m, cmts)}
        <div class="modal-foot d-pv-foot">
          <span class="d-heart-slot d-pv-heart-slot" id="place-view-heart-slot">
            <button type="button" class="d-heart-pill d-heart-badge${liked ? ' on' : ''}" data-act="heart-toggle" data-id="${esc(m.id)}" id="place-heart-btn" aria-pressed="${liked}" aria-label="${esc(heartLabel)}" title="${esc(heartLabel)}">♥ ${heartN}</button>
            ${heartNames.length ? `<span class="d-heart-who" id="place-view-heart-who">${esc(heartNames.join(' · '))}</span>` : ''}
          </span>
          <span class="spacer"></span>
          <button class="btn btn-primary" data-act="place-edit" data-id="${esc(m.id)}" id="place-view-edit-btn">수정</button>
        </div>
      </div>
    </div></div>${zoom}`;
  }
  function memCommentsHTML(m, cmts) {
    const me = currentAuthor();
    const thisYear = todayKST().slice(0, 4);
    const rows = cmts.length
      ? cmts.map(c => {
          const a = socialAuthor(c) || me;
          const ds = c.start_date || (c.created_at ? dateKey(c.created_at) : '');
          const dateTxt = ds ? (ds.slice(0, 4) === thisYear ? shortDate(ds) : fullDateLabel(ds)) : '';
          const mine = a === me;
          return `<div class="d-cm-item" data-comment-id="${c.id}" id="comment-item-${c.id}">
            <div class="d-cm-head">
              <span class="d-cm-name">${esc(mine ? myDisplayName() : a)}${mine ? '<span class="d-cm-me">본인</span>' : ''}</span>
              <span class="d-cm-date">${esc(dateTxt)}</span>
              <button type="button" class="d-cm-del" data-act="comment-delete" data-id="${c.id}" id="comment-del-${c.id}" aria-label="코멘트 삭제">삭제</button>
            </div>
            <div class="d-cm-text">${esc(c.memo || '')}</div>
          </div>`;
        }).join('')
      : `<div class="d-cm-empty">아직 코멘트가 없어요 · 첫 한 줄을 남겨 보세요</div>`;
    return `<section class="d-comments" id="mem-comments" aria-label="코멘트">
        <div class="d-comments-head"><h4>💌 코멘트</h4><span class="cnt">${cmts.length}개</span></div>
        <div class="d-comments-list" id="mem-comments-list">${rows}</div>
        <div class="d-cm-form">
          <span class="d-cm-as">✍️ ${esc(myDisplayName())}</span>
          <input class="input d-cm-input" id="comment-input" type="text" maxlength="300" placeholder="한 줄 코멘트를 남겨 보세요" autocomplete="off" aria-label="코멘트 입력">
          <button type="button" class="btn btn-primary btn-sm d-cm-submit" data-act="comment-add" data-id="${esc(m.id)}" id="comment-submit-btn">남기기</button>
        </div>
      </section>`;
  }

  /* v47 — 📸 일반 기록 상세(mem-view)를 🍽️ 맛집 상세(place-view) 기준으로 통일
     같은 .d-pv-* 구조·순서: hero(배지+제목 왼쪽 · 📍위치 · ✍️작성자 · 🗓️날짜 · 🧳여행 배지) → 사진 그리드 → 미니 지도(+↗) → 액션(지도에서 보기·카카오맵 폴백)
     → 본문(.d-view-memo) → 🧩 세부 기록 섹션 → 💌 코멘트 → 푸터(♥ 슬림 하트 배지 왼쪽 · 닫기/수정 오른쪽 · 삭제 버튼 없음) */
  function memViewModalHTML(m) {
    const photos = recordPhotoList(m); // v72 — 소유 사진 + 연결된 참조 사진
    const zoomIdx = Math.max(0, Math.min((S.modal && S.modal.photoIdx) || 0, photos.length - 1));
    const zoomPhoto = photos[zoomIdx] || null;
    const tag = String(m.tag || '').trim();
    const memoShow = memMemoText(m);
    /* v67 — 통합 기록 공통 메타(유형 · 별점 · 한줄평 · 재방문 · 시간) */
    const mx = memExtra(m);
    const mxi = recCatInfo(mx.cat);
    const regionTxt = regionLine(m);
    const dateTxt = rangeLabel(m);
    const liked = isLikedByMe(m.id);
    const heartN = heartsFor(m.id).length;
    const heartNames = heartNamesOf(m.id);
    const heartLabel = heartN ? `하트 ${heartN}개${heartNames.length ? ` (${heartNames.join(', ')})` : ''}` : '하트 0개';
    const cmts = commentsFor(m.id);
    const isTravel = isTravelMemory(m);
    const tagBadge = memTagBadgeAllowed(m) ? `<span class="d-place-badge cat" id="mem-view-tag">${esc(tag)}</span>` : '';
    const selfTravelBadge = travelSelfBadgeHTML(m, 'mem-view-travel-badge');
    const tripBadge = isTravel ? '' : tripBadgeHTML(m, 'mem-view-trip');
    const canMap = !!(memMapQuery(m) && m.sido !== OVERSEAS);
    const kakaoHref = memKakaoOpenUrl(m);
    /* v56 — 흩어졌던 6~8개 버튼을 「본문 핵심 1개(🧳 여행에 넣기) + 우상단 ⋯ 더보기 메뉴 + 하단 ♥·수정」으로 압축
       v57 — 여행 기록(isTravelMemory)은 「여행에 넣기」를 숨기고 빈 본문 액션 줄도 그리지 않는다(🗓️ 일정표로 전환은 ⋯ 메뉴로) */
    /* v59 — mem-view 본문 도구 줄(코스·사진 묶음·동선 지도·요약)을 우상단 ⋯ 더보기 메뉴로 통합 */
    const memSortOk = memSubEnabled(m) && sortCandidatesFor(m.id).groups.length > 0;
    const memMenu = [
      dvMenuItem('📤', '공유하기', `data-act="share-open" data-kind="mem" data-id="${esc(m.id)}"`, 'mem-view-share-btn'),
      regionLabel(m) ? dvMenuItem('🗺️', '지도에서 보기', `data-act="mem-show-map" data-id="${esc(m.id)}" aria-label="색칠 지도에서 보기"`, 'mem-show-map-btn') : '',
      dvMenuItem('🗓️', '일정표로 전환', `data-act="mem-to-trip-open" data-id="${esc(m.id)}"`, 'mem-view-conv-btn'),
      memSubEnabled(m) ? dvMenuItem('📝', '코스 한 번에 등록', `data-act="course-add" data-parent-kind="mem" data-parent-id="${esc(m.id)}"`, 'mem-course-add-btn') : '',
      memSubEnabled(m) ? dvMenuItem('📸', '사진 묶음 등록', `data-act="photo-batch-add" data-parent-kind="mem" data-parent-id="${esc(m.id)}"`, 'mem-photo-batch-btn') : '',
      memSubEnabled(m) ? dvMenuItem('🗺️', '동선 지도', `data-act="route-map" data-parent-kind="mem" data-parent-id="${esc(m.id)}"`, 'mem-route-map-btn') : '',
      memSortOk ? dvMenuItem('🧭', '동선 정렬', `data-act="sub-sort-open" data-parent-id="${esc(m.id)}"`, 'mem-sort-btn-' + m.id) : '',
      memSubEnabled(m) ? dvMenuItem('🎬', '요약 보기', `data-act="trip-summary" data-parent-kind="mem" data-parent-id="${esc(m.id)}"`, 'mem-summary-btn') : '',
      memSubEnabled(m) ? dvMenuItem('📍', '가볼 후보 추가', `data-act="cand-add" data-parent-kind="mem" data-parent-id="${esc(m.id)}"`, 'mem-cand-add-btn') : '',
      memDupEligible(m) ? dvMenuItem('📋', '복제해서 새 여행', `data-act="trip-dup-open" data-kind="mem" data-id="${esc(m.id)}"`, 'mem-view-dup-btn') : '',
      !canMap ? dvMoreLinkHTML('🗺️', '카카오맵으로 열기', kakaoHref, 'mem-view-kakao-fb', `${String(m.title || '')} 카카오맵으로 열기(새 탭)`) : '',
    ];
    const zoom = (S.modal && S.modal.zoom && zoomPhoto)
      ? `<div class="d-lightbox" id="photo-lightbox" data-act="photo-zoom-close" role="dialog" aria-label="사진 크게 보기">
          <button class="lb-close" data-act="photo-zoom-close" aria-label="크게 보기 닫기">✕</button>
          <div class="lb-stage" data-act="noop"><img data-photo="${zoomPhoto.id}" alt="${esc(m.title)} 사진 ${zoomIdx + 1} 크게 보기" id="lightbox-img" decoding="async"></div>
          ${photos.length > 1 ? `<button class="lb-nav prev" data-act="photo-prev" aria-label="이전 사진">‹</button><button class="lb-nav next" data-act="photo-next" aria-label="다음 사진">›</button><span class="lb-counter">${zoomIdx + 1} / ${photos.length}</span>` : ''}
          <div class="lb-tools" data-act="noop"><button type="button" class="lb-tool lb-tool-save" data-act="photo-save" data-photo-id="${esc(zoomPhoto.id)}" data-idx="${zoomIdx}" id="lightbox-save-btn" aria-label="이 사진 기기에 저장">💾 저장</button></div>
        </div>`
      : '';
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-place-view-modal d-mem-view-modal" id="mem-view-modal" role="dialog" aria-modal="true" aria-labelledby="mem-view-title">
      <div class="modal-head d-dv-head"><h3 class="modal-title" id="mem-view-title">${isTravel ? '🧳' : tagEmoji(m.tag)} ${esc(m.title)}</h3><div class="d-dv-headbtns">${dvMoreMenuHTML('mem-view', memMenu)}<button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="mem-view-close-x">✕</button></div></div>
      <div class="modal-body">
        <div class="d-pv-hero">
          <span class="d-pv-ico" aria-hidden="true">${isTravel ? '🧳' : tagEmoji(m.tag)}</span>
          <div class="d-pv-main">
            <div class="d-pv-head">
              ${selfTravelBadge}${(mx.cat && mx.cat !== '일상' && !isTravel) ? `<span class="d-place-badge cat" id="mem-view-cat">${mxi.icon} ${esc(mxi.label)}</span>` : ''}${tagBadge}
              <span class="d-pv-name" id="mem-view-name">${esc(m.title)}</span>
              <button type="button" class="d-pin-btn${isPinnedRecord(m) ? ' on' : ''}" data-act="pin-toggle" data-kind="mem" data-id="${esc(m.id)}" id="mem-pin-btn" aria-pressed="${isPinnedRecord(m)}" aria-label="${isPinnedRecord(m) ? '즐겨찾기 해제' : '즐겨찾기에 고정'}" title="${isPinnedRecord(m) ? '즐겨찾기 해제' : '즐겨찾기 고정'}">${isPinnedRecord(m) ? '⭐' : '☆'}</button>
            </div>
            <div class="d-pv-meta">
              ${regionTxt ? `<span class="d-pv-meta-item d-pv-meta-pin" id="mem-view-region">📍 ${esc(regionTxt)}</span>` : ''}
              <span class="d-pv-meta-item" id="mem-view-author">✍️ ${esc(shownAuthor(m.author_label) || currentAuthor())}</span>
              ${dateTxt ? `<span class="d-pv-meta-item" id="mem-view-date">🗓️ ${esc(dateTxt)}</span>` : ''}
              ${tripBadge ? `<span class="d-pv-meta-item" id="mem-view-trip-wrap">${tripBadge}</span>` : ''}
            </div>
          </div>
        </div>
        ${(mx.review || mx.rating || mx.revisit) ? `<div class="d-mem-review-box" id="mem-view-review">
          <div class="d-mem-review-top">
            ${mx.rating ? `<span class="d-mem-review-stars" id="mem-view-stars" aria-label="별점 ${mx.rating}점">${starsText(mx.rating)} <b>${mx.rating}</b></span>` : ''}
            ${mx.revisit ? `<span class="d-place-badge revisit${mx.revisit === 'yes' ? ' yes' : ''}" id="mem-view-revisit">${mx.revisit === 'yes' ? '⭐ ' : ''}${esc(REC_REVISIT[mx.revisit])}</span>` : ''}
            ${mx.time ? `<span class="d-mem-review-time" id="mem-view-time">🕒 ${esc(mx.time)}</span>` : ''}
          </div>
          ${mx.review ? `<div class="d-mem-review-text" id="mem-view-review-text">${esc(mx.review)}</div>` : ''}
        </div>` : ''}
        ${memDupEligible(m) ? `<div class="d-weather" id="mem-weather" data-wx-state="loading"><div class="d-weather-inner"><span class="d-weather-note">🌤️ 날씨 불러오는 중…</span></div></div>` : ''}
        ${photos.length ? `<section class="d-pv-photos" id="mem-view-photos" aria-label="${esc(m.title)} 사진">
          <div class="d-pv-photos-head"><span>📷 사진</span><span class="cnt">${photos.length}장</span></div>
          <div class="d-pv-photo-grid">
            ${photos.map((ph, i) => `<button type="button" class="d-pv-photo" data-act="photo-zoom" data-idx="${i}" id="mem-photo-${esc(ph.id)}" aria-label="${esc(m.title)} 사진 ${i + 1} 크게 보기"><img data-photo="${ph.id}" data-thumb="1" alt="${esc(m.title)} 사진 ${i + 1}" loading="lazy" decoding="async"></button>`).join('')}
          </div>
        </section>` : ''}
        ${canMap ? `<div class="d-pv-map-wrap" id="mem-view-map-wrap">
          <div class="d-pv-map loading" id="mem-view-map" role="application" aria-label="${esc(m.title)} 위치 미니 지도 (드래그·확대/축소 가능)"><span class="d-pv-map-load">위치를 불러오는 중…</span></div>
          <a class="d-pv-map-kakao" id="mem-view-kakao" href="${esc(kakaoHref)}" target="_blank" rel="noopener noreferrer" aria-label="카카오맵으로 열기" title="카카오맵으로 열기">↗</a>
        </div>` : ''}
        ${isTravel ? '' : `<div class="d-pv-actions" id="mem-view-actions">
          <button type="button" class="d-pv-status-toggle primary d-pv-tripadd" data-act="trip-pick-open" data-kind="mem" data-id="${esc(m.id)}" id="mem-view-trip-add-btn" aria-label="${esc(m.title)}을(를) 여행에 넣기">🧳 여행에 넣기</button>
        </div>`}
        ${memoShow ? `<div class="d-view-memo" id="mem-view-memo">${esc(memoShow)}</div>` : ''}
        ${memViewSubSectionHTML(m)}
        ${memCommentsHTML(m, cmts)}
        <div class="modal-foot d-pv-foot">
          <span class="d-heart-slot d-pv-heart-slot" id="mem-heart-slot">
            <button type="button" class="d-heart-pill d-heart-badge${liked ? ' on' : ''}" data-act="heart-toggle" data-id="${esc(m.id)}" id="mem-heart-btn" aria-pressed="${liked}" aria-label="${esc(heartLabel)}" title="${esc(heartLabel)}">♥ ${heartN}</button>
            ${heartNames.length ? `<span class="d-heart-who" id="mem-heart-who">${esc(heartNames.join(' · '))}</span>` : ''}
          </span>
          <span class="spacer"></span>
          <button class="btn btn-primary" data-act="mem-edit" data-id="${esc(m.id)}" id="mem-view-edit-btn">수정</button>
        </div>
      </div>
    </div></div>${zoom}`;
  }

  /* ═══════════════ v67 — 기록·맛집 완전 통합 입력 폼(mem-edit)
     · 기본 뷰 = ⚡ 빠른 기록(유형 칩 + 사진 + 별점(선택) + 한줄평(선택) + 저장) — 3초 등록
     · 「자세히 적기 ▾」 토글을 누르면 제목·날짜·시간·장소 검색·메모·여행 연결·태그가 펼쳐진다(기존 값은 그대로 보존)
     · 유형 바꿔도 입력칸이 들쭉날쭉 변하지 않는 단 하나의 심플한 폼 — 별점·한줄평·재방문은 모든 유형에 공통 */
  function memEditModalHTML() {
    const d = S.draft;
    if (!d) return '';
    const isNew = !d.id;
    const adv = !!d.advOpen;
    const visibleExisting = d.existingPhotos.filter(p => !d.removedPhotoIds.has(p.id));
    const photoCount = visibleExisting.length + d.newPhotos.length;
    const photoNotice = (isNew && d.photoNotice) ? d.photoNotice : null;
    const draftWish = (isNew && d.sido && d.sido !== OVERSEAS && SIDO_SET.has(d.sido)) ? wishFor(d.sido, d.sigungu || '') : null;
    const dis = d.busy ? 'disabled' : '';
    const rating = Math.max(0, Math.min(5, Math.round(Number(d.rating) || 0)));
    const revisit = d.revisit || '';
    const stdCats = [
      { v: '일상', label: '일상', icon: '📸', key: 'daily' },
      { v: '맛집', label: '맛집', icon: '🍽️', key: 'food' },
      { v: '카페', label: '카페', icon: '☕', key: 'cafe' },
    ];
    const customOpen = !!d.catCustomOpen;
    const effCat = customOpen ? (String(d.catCustom || '').trim() || '기타') : (d.cat || '일상');
    const isStd = stdCats.some(c => c.v === effCat);
    const savedCats = customCatsLoad().map(x => x.name).filter(n => !stdCats.some(c => c.v === n));
    const catChips = stdCats.map(c => `<button type="button" class="d-catchip${!customOpen && d.cat === c.v ? ' on' : ''}" data-act="mem-cat-pick" data-val="${esc(c.v)}" id="mem-cat-${esc(c.key)}" aria-pressed="${!customOpen && d.cat === c.v}" ${dis}><span class="ico" aria-hidden="true">${c.icon}</span>${esc(c.label)}</button>`).join('')
      + `<button type="button" class="d-catchip d-catchip-etc${customOpen ? ' on' : ''}" data-act="mem-cat-etc" data-val="기타" id="mem-cat-custom" aria-pressed="${customOpen}" ${dis}><span class="ico" aria-hidden="true">🏷️</span>기타(직접입력)</button>`
      + savedCats.map((n, i) => `<span class="d-catchip-wrap"><button type="button" class="d-catchip d-catchip-saved${effCat === n ? ' on' : ''}" data-act="mem-cat-saved" data-val="${esc(n)}" id="mem-cat-saved-${i}" aria-pressed="${effCat === n}" title="누르면 선택 · 길게 누르면 지워요" ${dis}><span class="ico" aria-hidden="true">🏷️</span>${esc(n)}</button><button type="button" class="d-catchip-x" data-act="mem-cat-del" data-val="${esc(n)}" id="mem-cat-del-${i}" aria-label="${esc(n)} 유형 지우기" ${dis}>×</button></span>`).join('');
    const starBtns = [1, 2, 3, 4, 5].map(n => `<button type="button" class="d-star${n <= rating ? ' on' : ''}" data-act="mem-star" data-val="${n}" id="mem-star-${n}" aria-label="별점 ${n}점${n === rating ? ' · 다시 누르면 지워요' : ''}" aria-pressed="${n <= rating}" ${dis}>${n <= rating ? '★' : '☆'}</button>`).join('');
    const revBtns = [['yes', '또 갈래요', '⭐'], ['maybe', '보통', '🙂'], ['no', '패스', '✖️']].map(x => `<button type="button" class="d-revchip${revisit === x[0] ? ' on' : ''}" data-act="mem-revisit" data-val="${x[0]}" id="mem-revisit-${x[0]}" aria-pressed="${revisit === x[0]}" ${dis}><span aria-hidden="true">${x[2]}</span>${x[1]}</button>`).join('');
    const photoGrid = `<div class="d-photo-grid" id="photo-grid">
            ${visibleExisting.map(p => `<div class="d-photo-item" data-photo-item="${p.id}"><img data-photo="${p.id}" data-thumb="1" alt="기존 사진" loading="lazy" decoding="async"><button type="button" data-act="photo-remove-existing" data-id="${p.id}" aria-label="사진 삭제" ${dis}>✕</button></div>`).join('')}
            ${d.newPhotos.map((p, i) => `<div class="d-photo-item" data-new-photo="${i}"><img src="${p.thumbUrl}" alt="새 사진 ${i + 1}" loading="lazy" decoding="async"><button type="button" data-act="photo-remove-new" data-idx="${i}" aria-label="사진 삭제" ${dis}>✕</button></div>`).join('')}
            <label class="d-add-photo"><input type="file" id="mem-photo-input" accept="image/*" multiple data-change="mem-photos" ${dis}><span>＋ 사진 추가</span></label>
          </div>
          ${d.compressing ? `<div class="d-progress">사진 처리 중…</div>` : ''}
          ${d.progress ? `<div class="d-progress">${esc(d.progress)}</div>` : ''}`;

    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal wide d-mem-edit-v67" id="mem-edit-modal" role="dialog" aria-label="${isNew ? '새 기록' : '기록 수정'}">
      <div class="modal-head"><h3 class="modal-title">${isNew ? '📝 새 기록' : '📝 기록 수정'}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${dis}>✕</button></div>
      <div class="modal-body">
        ${photoNotice ? `<div class="d-exif-notice ${esc(photoNotice.kind)}" id="photo-import-notice" role="status"><span>${esc(photoNotice.text)}</span>${(photoNotice.kind === 'nogps' && photoNotice.repick !== false) ? `<button type="button" class="d-exif-repick" data-act="photo-exif-repick" id="photo-exif-repick-btn" ${dis}>📂 원본 파일로 다시 고르기</button>` : ''}<small>사진·위치 정보는 기기 밖으로 보내지 않고 여기서만 분석했어요</small>${photoNotice.kind === 'nogps' && photoNotice.diag ? `<small class="d-exif-diag" id="photo-exif-diag">${esc(photoNotice.diag)}</small>` : ''}</div>` : ''}
        ${quickBannerHTML('mem')}

        <!-- ⚡ 빠른 기록: 유형 칩 + 사진 + 별점 + 한줄평 (유형 바꿔도 같은 칸 그대로) -->
        <div class="d-quick-form" id="mem-quick-form">
          <div class="field d-cat-field">
            <label id="mem-cat-label">유형</label>
            <div class="d-catchips" role="group" aria-labelledby="mem-cat-label">${catChips}</div>
            ${customOpen ? `<input class="input d-catcustom-input" id="mem-cat-custom-input" data-input="catCustom" type="text" maxlength="20" placeholder="유형 직접입력 (예: 술집 · 전시 · 산책)" value="${esc(d.catCustom || '')}" autocomplete="off" aria-label="기타 유형 직접입력" ${dis}>` : ''}
          </div>
          <div class="field">
            <label>사진 <span class="d-photo-cnt-txt">(${photoCount}장 · 최대 1200px 자동 압축)</span></label>
            ${photoGrid}
          </div>
          <div class="field d-rate-row">
            <label id="mem-star-label">⭐ 별점 <span class="d-opt">(선택)</span></label>
            <div class="d-starbox" role="group" aria-labelledby="mem-star-label"><span class="d-stars" id="mem-stars">${starBtns}</span><button type="button" class="d-starclear" data-act="mem-star-clear" id="mem-star-clear" aria-label="별점 지우기"${rating ? '' : ' hidden'} ${dis}>지우기</button></div>
          </div>
          <div class="field">
            <label for="mem-review">한줄평 <span class="d-opt">(선택)</span></label>
            <input class="input" id="mem-review" data-input="review" type="text" maxlength="200" placeholder="한 줄로 남겨 보세요 · 예: 간장게장이 정말 맛있었어요" value="${esc(d.review || '')}" autocomplete="off" ${dis}>
          </div>
          <div class="field d-rev-row">
            <label id="mem-rev-label">🔁 재방문 <span class="d-opt">(선택)</span></label>
            <div class="d-revchips" role="group" aria-labelledby="mem-rev-label">${revBtns}</div>
          </div>
        </div>

        <button type="button" class="d-adv-toggle" data-act="mem-adv-toggle" id="mem-adv-toggle" aria-expanded="${adv}" aria-controls="mem-adv-fields">${adv ? '간단히 보기 ▴' : '자세히 적기 ▾'}</button>

        <!-- 상세 입력 (자세히 적기 ▾ 를 누를 때만 펼침 · 기존 값은 유실 없이 보존) -->
        <div class="d-mem-adv" id="mem-adv-fields"${adv ? '' : ' hidden'}>
          <div class="field"><label for="mem-title">제목 <span class="d-opt">(비워 두면 한줄평·유형으로 자동)</span></label><input class="input" id="mem-title" data-input="title" maxlength="200" placeholder="예: 강화도 1박 2일" value="${esc(d.title)}" ${dis}></div>
          <div class="field-row">
            <div class="field"><label for="mem-start">날짜</label><input class="input" id="mem-start" type="date" data-input="start_date" value="${esc(d.start_date || '')}" ${dis}></div>
            <div class="field"><label for="mem-time">시간 <span class="d-opt">(선택)</span></label><input class="input" id="mem-time" type="time" data-input="time" value="${esc(d.time || '')}" ${dis}></div>
            <div class="field"><label for="mem-end">종료일 <span class="d-opt">(여러 날이면)</span></label><input class="input" id="mem-end" type="date" data-input="end_date" value="${esc(d.end_date || '')}" ${dis}></div>
          </div>
          <div class="field"><label for="mem-trip">여행 연결 <span class="d-opt">(선택)</span></label>
            <select class="select" id="mem-trip" data-change="mem-trip" ${dis}>${tripOptionsHTML(d.tripId || '', d.id)}</select>
            <div class="d-hint" id="mem-trip-hint">${esc(tripLinkHintHTML(d.tripId || '', d.start_date, d.end_date, d.tripEx || []))}</div>
          </div>
          ${d.geoNotice ? `<div class="d-exif-notice ${esc(d.geoNotice.kind || 'gps')}" id="geo-locate-notice" role="status"><span>${esc(d.geoNotice.text)}</span></div>` : ''}
          <div class="field-row">
            <div class="field"><label for="mem-sido">시·도</label>
              <select class="select" id="mem-sido" data-change="draft-sido" ${dis}>
                <option value="" ${!d.sido ? 'selected' : ''}>선택 안 함</option>
                ${SIDO_NAMES.map(sn => `<option value="${esc(sn)}" ${d.sido === sn ? 'selected' : ''}>${esc(sn)}</option>`).join('')}
                <option value="해외" ${d.sido === OVERSEAS ? 'selected' : ''}>✈️ 해외</option>
              </select>
            </div>
            <div class="field">
              ${d.sido === OVERSEAS
                ? `<label for="mem-sigungu-text">국가·도시</label><input class="input" id="mem-sigungu-text" data-input="sigungu" maxlength="100" placeholder="예: 프랑스 파리" value="${esc(d.sigungu)}" ${dis}>`
                : `<label for="mem-sigungu">시·군·구</label>
                  <select class="select" id="mem-sigungu" data-change="draft-sigungu" ${(!d.sido || d.busy) ? 'disabled' : ''}>
                    <option value="" ${!d.sigungu ? 'selected' : ''}>${d.sido ? '선택 안 함' : '시·도를 먼저 선택'}</option>
                    ${sigunguNamesOf(d.sido).map(gn => `<option value="${esc(gn)}" ${d.sigungu === gn ? 'selected' : ''}>${esc(gn)}</option>`).join('')}
                  </select>`}
            </div>
          </div>
          <div class="d-geo-row">
            <button type="button" class="btn btn-sm d-geo-btn" data-act="locate-now" id="btn-locate-now" ${(d.busy || d.locating) ? 'disabled' : ''}>${d.locating ? '📍 위치 찾는 중…' : '📍 지금 위치로 채우기'}</button>
            ${(isNew && d.sido && d.sido !== OVERSEAS && SIDO_SET.has(d.sido)) ? `<button type="button" class="btn btn-sm d-wish-btn d-draft-wish-btn${draftWish ? ' on' : ''}" data-act="draft-wish" id="draft-wish-btn" aria-pressed="${!!draftWish}" ${dis}>${draftWish ? '★ 위시리스트 해제' : '☆ 가고 싶은 곳으로 찜하기'}</button>` : ''}
          </div>
          <div class="field">
            <label for="mem-location">세부 장소명</label>
            <input class="input" id="mem-location" data-input="location" maxlength="200" placeholder="예: 강화 877 스테이 · 을지로 콘부" value="${esc(d.location)}" ${dis}>
            ${(d.placeAddr || (d.lat != null && d.lng != null)) ? `<div class="d-hint d-place-addr-hint" id="mem-place-addr">${d.placeAddr ? `📍 ${esc(d.placeAddr)}` : ''}${(d.lat != null && d.lng != null) ? `${d.placeAddr ? ' · ' : ''}좌표 ${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)}` : ''}</div>` : ''}
            <div class="d-hint">시·도·시·군·구는 지도 색칠에 쓰이고, 세부 장소명은 카드에 함께 보여요.</div>
            ${ppBlockHTML('mem')}
          </div>
          <div class="field-row">
            <div class="field"><label for="mem-tag">태그 <span class="d-opt">(선택)</span></label><input class="input" id="mem-tag" data-input="tag" list="mem-tag-list" maxlength="40" placeholder="여행 · 데이트" value="${esc(d.tag)}" ${dis}>
              <datalist id="mem-tag-list"><option value="여행"></option><option value="데이트"></option><option value="기념일"></option><option value="생일"></option><option value="맛집"></option><option value="카페"></option></datalist>
            </div>
            <div class="field"><label>작성자</label>
              <div class="d-author-ro" id="author-ro"><span class="chip author">✍️ ${esc(shownAuthor(d.author_label || currentAuthor()))}</span><small>${isNew ? '로그인한 계정으로 자동 기록돼요' : '기존 작성자 그대로 유지돼요'}</small></div>
            </div>
          </div>
          <div class="field"><label for="mem-memo">메모 <span class="d-opt">(선택)</span></label><textarea class="input" id="mem-memo" data-input="memo" rows="4" maxlength="5000" placeholder="둘만의 기억을 적어 보세요" ${dis}>${esc(d.memo)}</textarea></div>
        </div>

        <div class="modal-foot d-mem-edit-foot">
          ${!isNew ? `<span class="spacer"></span>` : ''}
          <button class="btn" data-act="modal-close" ${dis}>취소</button>
          <button class="btn btn-primary" data-act="draft-save" id="draft-save-btn" ${dis}>${d.busy ? '저장 중…' : (isNew ? '저장' : '저장')}</button>
        </div>
        ${!isNew ? `<div class="d-place-del-row"><button type="button" class="d-place-del-quiet" data-act="mem-delete" data-id="${d.id}" id="mem-form-del-btn" ${dis}>이 기록 삭제</button></div>` : ''}
      </div>
    </div></div>`;
  }

  /* ═══════════════ 🧩 v47 — 세부 기록(__sub__) 추가·수정 폼 · 삭제 ═══════════════ */
  function cleanupSubDraft() {
    if (S.subDraft) {
      for (const p of S.subDraft.newPhotos || []) {
        try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { }
      }
    }
    S.subDraft = null;
  }
  /* 세부 기록 폼을 닫을 때 돌아갈 부모 상세 모달(mem-view · trip-view) — 부모가 사라졌으면 null */
  function subBackModal(d) {
    if (!d) return null;
    const b = d.backModal;
    if (b && b.type === 'gsearch') return { type: 'gsearch' }; // v50 — 통합 검색에서 연 세부 기록은 검색 결과로 복귀
    if (b && b.type === 'mem-view' && (S.data.memories || []).some(x => x.id === b.id)) return Object.assign({}, b, { zoom: false });
    if (b && b.type === 'trip-view' && (S.data.trips || []).some(x => x.id === b.id)) return Object.assign({}, b);
    if (d.parentKind === 'mem' && d.parentId && (S.data.memories || []).some(x => x.id === d.parentId)) return { type: 'mem-view', id: d.parentId, photoIdx: 0, zoom: false };
    if (d.parentKind === 'trip' && d.parentId && (S.data.trips || []).some(x => x.id === d.parentId)) return { type: 'trip-view', id: d.parentId };
    return null;
  }
  function openSubEdit(opts) {
    const o = opts || {};
    let sub = null;
    if (o.id) {
      sub = (S.data.subs || []).find(x => x.id === o.id);
      if (!sub) { toast('세부 기록을 찾을 수 없어요', true); return; }
    }
    if (!o.quick) S.quickDraft = null; // v52 — 일반 경로로 열면 ⚡ 배너·전환 상태 초기화
    const parsed = sub ? subParse(sub) : null;
    const parentId = sub ? parsed.parentId : String(o.parentId || '');
    let parentKind = sub ? (o.parentKind || '') : (o.parentKind === 'trip' ? 'trip' : 'mem');
    if (sub && !parentKind) parentKind = (S.data.trips || []).some(x => x.id === parentId) ? 'trip' : 'mem';
    const parentMem = parentKind === 'mem' ? (S.data.memories || []).find(x => x.id === parentId) : null;
    const parentTrip = parentKind === 'trip' ? (S.data.trips || []).find(x => x.id === parentId) : null;
    if (!parentMem && !parentTrip) { toast('부모 기록을 찾을 수 없어요', true); return; }
    let parentTitle = '', rangeTxt = '', defDate = todayKST();
    if (parentMem) {
      parentTitle = parentMem.title || '기록';
      const s = TRIP_YMD_RE.test(String(parentMem.start_date || '')) ? parentMem.start_date : '';
      const e0 = TRIP_YMD_RE.test(String(parentMem.end_date || '')) ? parentMem.end_date : '';
      const e = (s && e0 && e0 >= s) ? e0 : s;
      if (s) {
        const today = todayKST();
        defDate = (e && today >= s && today <= e) ? today : s; // 부모 기간 안이면 오늘, 아니면 부모 시작일
        rangeTxt = (e && e > s) ? `${fullDateLabel(s)} ~ ${fullDateLabel(e)}` : fullDateLabel(s);
      }
    } else {
      const t = tripParse(parentTrip);
      parentTitle = parentTrip.title || '여행';
      defDate = tripDefaultDate(t);
      rangeTxt = t.start ? ((t.end && t.end > t.start) ? `${fullDateLabel(t.start)} ~ ${fullDateLabel(t.end)}` : fullDateLabel(t.start)) : '';
    }
    const prevModal = (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'trip-view' || S.modal.type === 'gsearch')) ? Object.assign({}, S.modal) : null;
    const isStayRec = !!(parsed && isStaySub(parsed));
    const mode = isStayRec ? 'stay' : (o.mode === 'stay' ? 'stay' : 'plan'); // v59 — 상단 [📍 일정 | 🏨 숙소] 유형 세그먼트
    const baseDate = sub ? (parsed.date || defDate) : ((o.date && TRIP_YMD_RE.test(String(o.date))) ? String(o.date) : defDate);
    S.subDraft = {
      id: sub ? sub.id : null,
      parentId, parentKind, parentTitle, rangeTxt,
      backModal: prevModal,
      mode,
      date: baseDate,
      time: sub ? parsed.time : (o.time || ''), // v52 — ⚡ 지금 여기 기록이면 현재 시각(HH:MM)
      title: sub ? parsed.title : '',
      place: sub ? parsed.place : '',
      addr: sub ? (parsed.addr || '') : '', sido: sub ? (parsed.sido || '') : '', sigungu: sub ? (parsed.sigungu || '') : '', // v52 — 장소 선택 주소·2026 행정구역(옵셔널 키)
      memo: sub ? parsed.memo : '',
      amount: sub && parsed.amount != null ? String(parsed.amount) : '', // v69 — 금액(원 · 선택사항)
      lat: sub ? parsed.lat : null, lng: sub ? parsed.lng : null, kind: sub ? parsed.kind : '', order: sub ? parsed.order : null, stayMin: sub ? parsed.stayMin : null, // v48 — 코스·사진 묶음 좌표·종류 보존 · v49 순서(order) 보존 · v63 체류 시간

      stayType: isStayRec ? (parsed.stayType || 'stay') : 'stay',
      checkIn: isStayRec ? (parsed.checkIn || '') : '', checkOut: isStayRec ? (parsed.checkOut || '') : '',
      bookingNo: isStayRec ? (parsed.bookingNo || '') : '', url: isStayRec ? (parsed.url || '') : '',
      search: { status: 'idle', results: [], error: '' },
      author_label: sub ? (parsed.author || currentAuthor()) : currentAuthor(),
      existingPhotos: sub ? (sub.photos || []).slice() : [],
      photoIds: sub ? (parsed.photo_ids || []).slice() : [], // v72 — 참조 연결된 여행 사진 id
      removedPhotoIds: new Set(),
      newPhotos: [],
      busy: false, compressing: false, progress: '',
    };
    if (mode === 'stay' && !S.subDraft.checkIn && TRIP_YMD_RE.test(String(baseDate || ''))) {
      // 새 숙소 — 고른 날짜를 체크인 날로 기본 채움 (15:00 체크인 · 다음 날 11:00 체크아웃 · 자유롭게 수정)
      S.subDraft.checkIn = baseDate + 'T15:00';
      S.subDraft.checkOut = addDaysDs(baseDate, 1) + 'T11:00';
    }
    ppReset('sub'); // v52 — 공용 장소 검색 상태 초기화
    S.modal = { type: 'sub-edit' };
    pushHist('modal:sub-edit');
    renderModal();
    if (mode === 'stay') loadKakaoMaps();
  }
  /* v59 — 🏨 숙소 모드 카카오 이름 검색 (기존 stay-edit 검색을 sub-edit 숙소 모드로 이전) */
  function subStaySearchBodyHTML(d) {
    const sc = d.search || { status: 'idle', results: [], error: '' };
    if (sc.status === 'loading') return `<div class="d-course-sstatus" id="sub-ksearch-status">🔍 카카오맵에서 찾는 중…</div>`;
    if (sc.status === 'error') return `<div class="d-course-sstatus err" id="sub-ksearch-status" role="alert">${esc(sc.error || PLACE_KS_FAIL_MSG)}</div>`;
    if (sc.status === 'none') return `<div class="d-course-sstatus" id="sub-ksearch-status">검색 결과가 없어요. 다른 이름으로 찾아보세요.</div>`;
    if (sc.status === 'done') return `<div class="d-course-sstatus" id="sub-ksearch-status">검색 결과 ${sc.results.length}곳 · 누르면 이름·주소·좌표가 채워져요</div>
        <div class="d-course-slist" id="sub-ksearch-list">${sc.results.map((p, j) => `<button type="button" class="d-course-sitem" data-act="stay-kpick" data-idx="${j}" id="sub-kpick-${j}"><span class="d-course-sname">${esc(String(p.place_name || '').trim())}</span><span class="d-course-saddr">${esc(placeKakaoAddr(p))}</span></button>`).join('')}</div>`;
    return '';
  }
  async function runSubStayKakaoSearch() {
    const d = S.subDraft; if (!d || d.busy || d.mode !== 'stay') return;
    const q = String(d.title || '').trim();
    if (!q) { toast('숙소명을 먼저 입력해 주세요', true); return; }
    const sc = d.search = { status: 'loading', results: [], error: '' };
    renderModalKeepScroll();
    const ok = await loadKakaoMaps();
    if (S.subDraft !== d) return;
    if (!ok) { sc.status = 'error'; sc.error = PLACE_KS_FAIL_MSG; if (S.modal && S.modal.type === 'sub-edit') renderModalKeepScroll(); return; }
    if (!S.modal || S.modal.type !== 'sub-edit') return;
    try {
      const svc = window.kakao.maps.services;
      const places = new svc.Places();
      places.keywordSearch(q, (data, status) => {
        if (S.subDraft !== d || d.search !== sc) return;
        const ST = svc.Status || {}; const OK = ST.OK || 'OK', ZERO = ST.ZERO_RESULT || 'ZERO_RESULT';
        if (status === OK && Array.isArray(data)) { sc.results = data.slice(0, 5); sc.status = sc.results.length ? 'done' : 'none'; }
        else if (status === ZERO) { sc.results = []; sc.status = 'none'; }
        else { sc.results = []; sc.status = 'error'; sc.error = '장소 검색에 실패했어요. 잠시 후 다시 시도해 주세요.'; }
        if (S.modal && S.modal.type === 'sub-edit' && S.subDraft === d) renderModalKeepScroll();
      }, { size: 5 });
    } catch (e) { sc.status = 'error'; sc.error = PLACE_KS_FAIL_MSG; renderModalKeepScroll(); }
  }
  function pickSubStayKakao(ridx) {
    const d = S.subDraft; if (!d || d.busy || d.mode !== 'stay') return;
    const sc = d.search; const p = sc && sc.results[ridx]; if (!p) return;
    const name = String(p.place_name || d.title || '').trim().slice(0, 80);
    if (name) d.title = name;
    const addr = placeKakaoAddr(p); if (addr) d.place = addr.slice(0, 150);
    const co = placeKdetailCoords(p);
    if (co) {
      d.lat = co.lat; d.lng = co.lng;
      try {
        const r = reverseGeocodeKR(co.lat, co.lng);
        if (r && r.sido && SIDO_SET.has(r.sido)) { d.sido = r.sido; d.sigungu = r.sigungu || ''; }
      } catch (e) { }
    }
    d.search = { status: 'idle', results: [], error: '' };
    renderModalKeepScroll();
    toast(`「${name || '장소'}」 주소·좌표를 채웠어요`);
  }
  /* v59 — 수정 모달 안 정돈 줄: 순서(↑↓) · 카카오맵 길찾기 · 예약번호 복사 · 가볼 후보로 보관 (카드 행에서 시각 소음 제거) */
  function subEditOpsHTML(d, mode) {
    const rec = (S.data.subs || []).find(x => x.id === d.id);
    const s = rec ? subParse(rec) : null;
    if (!s) return '';
    const id = rec.id;
    const co = subCoords(s, rec);
    const rows = [];
    if (mode !== 'stay') {
      const dayList = planSubsFor(d.parentId).filter(x => x.s.date === s.date);
      const idx = dayList.findIndex(x => x.m.id === id);
      const canUp = idx > 0, canDown = idx >= 0 && idx < dayList.length - 1;
      rows.push(`<span class="d-sub-oprow" role="group" aria-label="순서 바꾸기"><button type="button" class="d-sub-opbtn" data-act="sub-move" data-id="${esc(id)}" data-dir="-1" data-parent-id="${esc(d.parentId)}" id="sub-edit-up-${esc(id)}" aria-label="${esc(s.title || '세부 기록')} 위로"${canUp ? '' : ' disabled'}>↑ 위로</button><button type="button" class="d-sub-opbtn" data-act="sub-move" data-id="${esc(id)}" data-dir="1" data-parent-id="${esc(d.parentId)}" id="sub-edit-down-${esc(id)}" aria-label="${esc(s.title || '세부 기록')} 아래로"${canDown ? '' : ' disabled'}>↓ 아래로</button></span>`);
    }
    if (co) rows.push(`<a class="d-sub-opbtn d-sub-oplink" id="sub-edit-nav-${esc(id)}" href="${esc(kakaoPlaceLinkUrl(s.title || (mode === 'stay' ? '숙소' : '세부 기록'), co))}" target="_blank" rel="noopener noreferrer" aria-label="${esc(s.title || '장소')} 카카오맵에서 열기 (새 탭)">📍 카카오맵에서 보기 ↗</a>`);
    if (mode === 'stay' && s.bookingNo) rows.push(`<button type="button" class="d-sub-opbtn" data-act="stay-copy" data-val="${esc(s.bookingNo)}" id="sub-edit-copy-${esc(id)}">🔖 예약번호 ${esc(s.bookingNo)} 복사</button>`);
    if (mode === 'stay' && s.url) rows.push(`<a class="d-sub-opbtn d-sub-oplink" id="sub-edit-url-${esc(id)}" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(s.title || '예약')} 예약 페이지 열기 (새 탭)">🔗 예약 페이지 ↗</a>`);
    if (mode !== 'stay') rows.push(`<button type="button" class="d-sub-opbtn d-sub-opcand" data-act="sub-to-cand" data-id="${esc(id)}" id="sub-edit-cand-${esc(id)}" aria-label="${esc(s.title || '세부 기록')} 가볼 후보 보관함으로 이동">📥 가볼 후보로 보관</button>`);
    if (!rows.length) return '';
    return `<div class="d-sub-edit-ops" id="sub-edit-ops" role="group" aria-label="이 세부 기록 관리">${rows.join('')}</div>`;
  }
  function subEditModalHTML() {
    const d = S.subDraft; if (!d) return '';
    const isNew = !d.id;
    const mode = d.mode === 'stay' ? 'stay' : 'plan';
    const visibleExisting = (d.existingPhotos || []).filter(p => !d.removedPhotoIds.has(p.id));
    const linkedPhotos = (d.photoIds || []); // v72 — 여행 사진 참조 연결
    const newPhotos = d.newPhotos || [];
    const photoCount = visibleExisting.length + linkedPhotos.length + newPhotos.length;
    const dis = d.busy ? 'disabled' : '';
    const parentIco = d.parentKind === 'trip' ? '🧳' : tagEmoji(((S.data.memories || []).find(x => x.id === d.parentId) || {}).tag);
    const titleTxt = isNew ? (mode === 'stay' ? '🏨 숙소 추가' : '🧩 세부 기록 추가') : (mode === 'stay' ? '🏨 숙소 수정' : '🧩 세부 기록 수정');
    const modeSeg = `<div class="d-sub-modes" id="sub-mode-seg" role="group" aria-label="세부 기록 유형">
        <button type="button" class="d-sub-modebtn${mode === 'plan' ? ' on' : ''}" data-act="sub-mode" data-val="plan" id="sub-mode-plan" aria-pressed="${mode === 'plan'}" ${dis}>📍 일정</button>
        <button type="button" class="d-sub-modebtn${mode === 'stay' ? ' on' : ''}" data-act="sub-mode" data-val="stay" id="sub-mode-stay" aria-pressed="${mode === 'stay'}" ${dis}>🏨 숙소</button>
      </div>`;
    const hasCoord = d.lat != null && d.lng != null;
    const amountTxt = d.amount != null && String(d.amount).trim() !== '' ? (parseWon(d.amount) ? Number(parseWon(d.amount)).toLocaleString('ko-KR') : '') : '';
    const amountField = `<div class="field"><label for="sub-amount">💸 금액 <span class="d-opt">(선택 · 원)</span></label><input class="input" id="sub-amount" type="text" inputmode="numeric" data-sd="amount" maxlength="15" value="${esc(amountTxt)}" placeholder="예: 120,000" autocomplete="off" ${dis}></div>`;
    let fields = '';
    if (mode === 'stay') {
      const sc = d.search || { status: 'idle' };
      fields = `
        <div class="field-row">
          <div class="field"><label for="sub-checkin">체크인 일시 <span class="d-opt">(선택)</span></label><input class="input" id="sub-checkin" type="datetime-local" data-sd="checkIn" value="${esc(d.checkIn || '')}" ${dis}></div>
          <div class="field"><label for="sub-checkout">체크아웃 일시 <span class="d-opt">(선택)</span></label><input class="input" id="sub-checkout" type="datetime-local" data-sd="checkOut" value="${esc(d.checkOut || '')}" ${dis}></div>
        </div>
        <div class="field"><label for="sub-title">숙소명 <span class="d-opt">(선택 · 비우면 주소·위치)</span></label>
          <div class="d-course-placerow">
            <input class="input" id="sub-title" type="text" data-sd="title" maxlength="80" placeholder="예: 강화 877 스테이 201호" value="${esc(d.title)}" autocomplete="off" ${dis}>
            <button type="button" class="d-course-kbtn" data-act="stay-ksearch" id="sub-ksearch-btn" aria-label="이름으로 카카오 장소 검색" ${dis}>🔍 검색</button>
          </div>
        </div>
        ${sc.status && sc.status !== 'idle' ? `<div class="d-course-sbox" id="sub-ksearch-live">${subStaySearchBodyHTML(d)}</div>` : ''}
        <div class="field"><label for="sub-place">주소·위치 <span class="d-opt">(선택)</span></label>
          <input class="input" id="sub-place" type="text" data-sd="place" maxlength="150" placeholder="카카오 검색으로 채우거나 직접 입력" value="${esc(d.place)}" autocomplete="off" ${dis}>
          ${hasCoord ? `<div class="d-course-addr has-coord" id="sub-coord-hint">📌 좌표 저장됨(${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)}) · 카드에 「지도 ↗」 링크가 생겨요</div>` : ''}
          ${(d.sido || d.sigungu) ? `<div class="d-hint d-place-addr-hint" id="sub-region-hint">🗺️ 2026 행정구역: ${esc([d.sido, d.sigungu].filter(Boolean).join(' '))}</div>` : ''}
        </div>
        <div class="field-row">
          <div class="field"><label for="sub-booking">예약번호 <span class="d-opt">(선택)</span></label><input class="input" id="sub-booking" type="text" data-sd="bookingNo" maxlength="60" placeholder="예: 12345678" value="${esc(d.bookingNo || '')}" autocomplete="off" ${dis}></div>
          <div class="field"><label for="sub-url">예약 링크 <span class="d-opt">(선택)</span></label><input class="input" id="sub-url" type="url" data-sd="url" maxlength="400" placeholder="https://…" value="${esc(d.url || '')}" autocomplete="off" ${dis}></div>
        </div>
        <div class="field"><label for="sub-memo">메모 <span class="d-opt">(선택)</span></label><textarea class="input" id="sub-memo" data-sd="memo" rows="2" maxlength="1000" placeholder="예: 조식 8시 · 주차 무료" ${dis}>${esc(d.memo)}</textarea></div>
        ${amountField}`;
    } else {
      fields = `
        <div class="field-row">
          <div class="field"><label for="sub-date">날짜 <span class="d-req">*</span></label><input class="input" id="sub-date" type="date" data-sd="date" value="${esc(d.date || '')}" ${dis}></div>
          <div class="field"><label for="sub-time">시간 <span class="d-opt">(선택 · 안 적어도 저장돼요)</span></label><input class="input" id="sub-time" type="time" data-sd="time" value="${esc(d.time || '')}" ${dis}></div>
        </div>
        <div class="field"><label for="sub-title">제목 <span class="d-opt">(선택 · 비우면 장소명)</span></label><input class="input" id="sub-title" type="text" data-sd="title" maxlength="80" placeholder="비워 두면 아래 장소가 제목이 돼요 (예: 흑임자 콩국수 · 877 체크인)" value="${esc(d.title)}" autocomplete="off" ${dis}></div>
        <div class="field"><label for="sub-place">장소 <span class="d-opt">(선택)</span></label><input class="input" id="sub-place" type="text" data-sd="place" maxlength="80" placeholder="예: 강화 877 스테이" value="${esc(d.place)}" autocomplete="off" ${dis}>
          ${(d.addr || d.sido || (d.lat != null && d.lng != null)) ? `<div class="d-hint d-place-addr-hint" id="sub-place-addr">${[d.sido, d.sigungu].filter(Boolean).join(' ') ? `🗺️ ${esc([d.sido, d.sigungu].filter(Boolean).join(' '))}` : ''}${d.addr ? `${[d.sido, d.sigungu].filter(Boolean).join(' ') ? ' · ' : ''}📍 ${esc(d.addr)}` : ''}${(d.lat != null && d.lng != null) ? ` · 좌표 ${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)}` : ''}</div>` : ''}
          ${ppBlockHTML('sub')}
        </div>
        <div class="field"><label for="sub-memo">메모 <span class="d-opt">(선택)</span></label><textarea class="input" id="sub-memo" data-sd="memo" rows="2" maxlength="2000" placeholder="기억하고 싶은 한 줄" ${dis}>${esc(d.memo)}</textarea></div>
        ${amountField}`;
    }
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-sub-edit-modal" id="sub-edit-modal" role="dialog" aria-modal="true" aria-labelledby="sub-edit-title">
      <div class="modal-head"><h3 class="modal-title" id="sub-edit-title">${titleTxt}</h3><button type="button" class="icon-btn" data-act="sub-cancel" aria-label="닫기" id="sub-edit-close-x" ${dis}>✕</button></div>
      <div class="modal-body">
        ${quickBannerHTML('sub')}
        <div class="d-hint d-sub-parent-hint" id="sub-parent-hint">${parentIco} <b>${esc(d.parentTitle || '')}</b>${d.rangeTxt ? ` · 🗓️ ${esc(d.rangeTxt)}` : ''}</div>
        ${modeSeg}
        ${fields}
        <div class="field">
          <label>사진 <span style="font-weight:600;color:var(--muted)">(${photoCount}장 · 최대 너비 1200px JPEG 자동 압축)</span></label>
          <div class="d-photo-grid" id="sub-photo-grid">
            ${visibleExisting.map(p => `<div class="d-photo-item" data-photo-item="${p.id}"><img data-photo="${p.id}" data-thumb="1" alt="기존 사진" loading="lazy" decoding="async"><button type="button" data-act="sub-photo-remove-existing" data-id="${p.id}" aria-label="사진 삭제" ${dis}>✕</button></div>`).join('')}
            ${linkedPhotos.map(id => `<div class="d-photo-item d-photo-linked" data-photo-link="${esc(id)}" title="여행 사진에서 연결됨"><img data-photo="${esc(id)}" data-thumb="1" alt="연결된 여행 사진" loading="lazy" decoding="async"><span class="d-photo-linked-tag">🔗 연결</span><button type="button" data-act="sub-photo-remove-link" data-id="${esc(id)}" aria-label="연결된 사진 연결 해제" ${dis}>✕</button></div>`).join('')}
            ${newPhotos.map((p, i) => `<div class="d-photo-item" data-new-photo="${i}"><img src="${p.thumbUrl}" alt="새 사진 ${i + 1}" loading="lazy" decoding="async"><button type="button" data-act="sub-photo-remove-new" data-idx="${i}" aria-label="사진 삭제" ${dis}>✕</button></div>`).join('')}
            <label class="d-add-photo"><input type="file" id="sub-photo-input" accept="image/*" multiple data-change="sub-photos" ${dis}><span>＋ 사진 추가</span></label>
          </div>
          ${d.compressing ? `<div class="d-progress">사진 처리 중…</div>` : ''}
          ${d.progress ? `<div class="d-progress">${esc(d.progress)}</div>` : ''}
        </div>
        ${!isNew ? subEditOpsHTML(d, mode) : ''}
        <div class="modal-foot">
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="sub-cancel" id="sub-cancel-btn" ${dis}>취소</button>
          <button type="button" class="btn btn-primary" data-act="sub-save" id="sub-save-btn" ${dis}>${d.busy ? '저장 중…' : (isNew ? '추가' : '저장')}</button>
        </div>
        ${!isNew ? `<div class="d-place-del-row"><button type="button" class="d-place-del-quiet" data-act="sub-delete" data-id="${esc(d.id)}" id="sub-form-del-btn" ${dis}>이 ${mode === 'stay' ? '숙소' : '세부 기록'} 삭제</button></div>` : ''}
      </div>
    </div></div>`;
  }
  async function saveSubDraft() {
    const d = S.subDraft; if (!d || d.busy) return;
    const mode = d.mode === 'stay' ? 'stay' : 'plan';
    /* v72 — 제목은 선택사항: 비어 있으면 장소(주소·위치) 값을 제목으로 자동 저장, 둘 다 비면 안내 */
    const titleIn = String(d.title || '').trim();
    const placeTxt = String(d.place || '').trim();
    const title = titleIn || placeTxt.slice(0, 80);
    if (!title) { toast('제목이나 장소를 입력해 주세요', true); const el = $('#sub-title'); if (el) { try { el.focus(); } catch (e) { } } return; }
    if (title.length > 80) { toast(mode === 'stay' ? '숙소명은 80자 이하로 입력해 주세요' : '제목은 80자 이하로 입력해 주세요', true); return; }
    let env = '', startDate = '';
    if (mode === 'stay') {
      const place = String(d.place || '').trim(); if (place.length > 150) { toast('주소는 150자 이하로 입력해 주세요', true); return; }
      const memoText = String(d.memo || '').trim(); if (memoText.length > 1000) { toast('메모는 1000자 이하로 입력해 주세요', true); return; }
      const bookingNo = String(d.bookingNo || '').trim(); if (bookingNo.length > 60) { toast('예약번호는 60자 이하로 입력해 주세요', true); return; }
      let url = String(d.url || '').trim();
      if (url) {
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        const safeU = placeSafeUrl(url);
        if (!safeU) { toast('예약 링크 주소를 확인해 주세요 (https://…)', true); return; }
        url = safeU.slice(0, 400);
      }
      const checkIn = String(d.checkIn || '').trim().slice(0, 24), checkOut = String(d.checkOut || '').trim().slice(0, 24);
      const stayType = STAY_TYPES.some(t => t.v === d.stayType) ? d.stayType : 'stay';
      const inDate = stayDateOf(checkIn);
      if (checkIn && !inDate) { toast('체크인 일시를 다시 확인해 주세요', true); return; }
      if (TRIP_YMD_RE.test(String(d.date || '')) && !checkIn) startDate = String(d.date);
      startDate = inDate || startDate || todayKST();
      env = subMemoEncode({ parentId: d.parentId, time: stayTimeOf(checkIn) || String(d.time || '').trim(), place, memo: memoText, lat: d.lat, lng: d.lng, kind: 'stay', order: d.order, stayMin: d.stayMin, stayType, checkIn, checkOut, bookingNo, url, sido: d.sido || '', sigungu: d.sigungu || '', amount: parseWon(d.amount), photoIds: d.photoIds || [] });
      if (env.length > 5000) { toast('메모가 너무 길어요', true); return; }
    } else {
      if (!TRIP_YMD_RE.test(String(d.date || ''))) { toast('날짜를 선택해 주세요', true); return; }
      const time = String(d.time || '').trim();
      if (time && !/^\d{2}:\d{2}$/.test(time)) { toast('시간을 다시 확인해 주세요', true); return; }
      const place = String(d.place || '').trim();
      if (place.length > 80) { toast('장소는 80자 이하로 입력해 주세요', true); return; }
      const memoText = String(d.memo || '').trim();
      if (memoText.length > 2000) { toast('메모는 2000자 이하로 입력해 주세요', true); return; }
      startDate = d.date;
      env = subMemoEncode({ parentId: d.parentId, time, place, memo: memoText, lat: d.lat, lng: d.lng, kind: d.kind, order: d.order, stayMin: d.stayMin, addr: d.addr || '', sido: d.sido || '', sigungu: d.sigungu || '', amount: parseWon(d.amount), photoIds: d.photoIds || [] });
      if (env.length > 5000) { toast('메모가 너무 길어요', true); return; }
    }
    d.busy = true; d.progress = ''; renderModalKeepScroll();
    const wasEdit = !!d.id;
    const totalNew = d.newPhotos.length;
    try {
      const payload = {
        title, start_date: startDate, end_date: null,
        sido: null, sigungu: null, location: null,
        tag: SUB_TAG, author_label: d.author_label || currentAuthor(), memo: env,
      };
      if (d.id) payload.id = d.id;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : (mode === 'stay' ? '숙소를 저장하지 못했어요' : '세부 기록을 저장하지 못했어요'));
      d.id = (r.memory && r.memory.id) || d.id;

      // 새 사진 업로드 — 일반 기록과 같은 ledger_date_photo_add 파이프라인
      let up = 0;
      while (d.newPhotos.length) {
        const ph = d.newPhotos[0];
        d.progress = `사진 ${up + 1}/${totalNew} 저장 중…`; renderModalKeepScroll();
        const rr = await rpc('ledger_date_photo_add', {
          p_token: S.token, p_memory_id: d.id, p_data: ph.base64, p_thumb: ph.thumbBase64,
          p_mime: 'image/jpeg', p_width: ph.width, p_height: ph.height,
        });
        if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
        d.existingPhotos.push(rr.photo);
        d.newPhotos.shift();
        up++;
        try { URL.revokeObjectURL(ph.url); URL.revokeObjectURL(ph.thumbUrl); } catch (e) { }
      }

      // 삭제 표시한 기존 사진 정리
      for (const pid of [...d.removedPhotoIds]) {
        const rr = await rpc('ledger_date_photo_delete', { p_token: S.token, p_id: pid });
        if (rr && (rr.ok || rr.error === 'not_found')) {
          d.removedPhotoIds.delete(pid);
          d.existingPhotos = d.existingPhotos.filter(p => p.id !== pid);
          dropPhotoCache([pid]);
        } else {
          throw new Error('사진을 삭제하지 못했어요');
        }
      }

      d.busy = false;
      const backSpec = { backModal: d.backModal, parentKind: d.parentKind, parentId: d.parentId };
      cleanupSubDraft();
      S.quickDraft = null;
      await loadData();
      S.modal = subBackModal(backSpec);
      histLastKey = '';
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      toast(wasEdit ? (mode === 'stay' ? '숙소를 수정했어요' : '세부 기록을 수정했어요') : (mode === 'stay' ? '숙소를 추가했어요' : '세부 기록을 추가했어요'));
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false; d.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.subDraft === d) renderModal();
      toast(e && e.message ? e.message : '세부 기록을 저장하지 못했어요', true);
    }
  }
  /* v49 — ↑↓ 순서 바꾸기: 같은 날짜 안에서 이웃과 자리를 맞바꾸고 order 옵셔널 키를 _sub 봉투에 저장한다.
     · 날짜 그룹 전체에 0..n-1 순서를 매기되 값이 바뀐 기록만 저장(보통 2건)
     · 저장 뒤 loadData 로 동선 지도·구간 거리·요약이 보는 데이터를 맞춘다 */
  let subMoveBusy = false;
  async function moveSub(id, dir) {
    if (subMoveBusy || !id || !dir) return;
    const rec = (S.data.subs || []).find(x => x.id === id);
    if (!rec) return;
    const s0 = subParse(rec), pid = s0.parentId;
    const dayList = planSubsFor(pid).filter(x => x.s.date === s0.date);
    const i = dayList.findIndex(x => x.m.id === id);
    const j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= dayList.length) return;
    const swapped = dayList.slice();
    const tmp = swapped[i]; swapped[i] = swapped[j]; swapped[j] = tmp;
    const updates = [];
    swapped.forEach((x, idx) => {
      if (x.s.order == null || Number(x.s.order) !== idx) updates.push({ rec: x.m, s: x.s, order: idx });
    });
    if (!updates.length) return;
    subMoveBusy = true;
    const prevMemos = new Map();
    for (const u of updates) {
      prevMemos.set(u.rec.id, u.rec.memo);
      u.rec.memo = subEnvOf(u.s, { order: u.order }); // v63 — stayMin 등 선택 키 보존
    }
    renderModalKeepScroll();
    try {
      for (const u of updates) {
        const r = await saveDateMemory({
          id: u.rec.id, title: u.s.title || u.rec.title || '세부 기록', start_date: u.s.date || u.rec.start_date || null, end_date: null,
          sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: u.s.author || u.rec.author_label || currentAuthor(), memo: u.rec.memo,
        });
        if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '순서를 저장하지 못했어요');
      }
      await loadData();
      // v59 — 수정 모달에서 ↑↓를 누른 뒤 저장해도 새 순서를 덮어쓰지 않도록 열린 초안의 order 를 맞춘다
      if (S.subDraft && S.subDraft.id) {
        const fresh = (S.data.subs || []).find(x => x.id === S.subDraft.id);
        if (fresh) S.subDraft.order = subParse(fresh).order;
      }
      renderModalKeepScroll();
      toast(dir < 0 ? '↑ 위로 옮겼어요' : '↓ 아래로 옮겼어요');
    } catch (e) {
      if (e instanceof AuthError) { subMoveBusy = false; authLost(); return; }
      for (const u of updates) u.rec.memo = prevMemos.get(u.rec.id);
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '순서를 저장하지 못했어요', true);
    } finally { subMoveBusy = false; }
  }
  async function deleteSub(id) {
    if (!id) return;
    const sub = (S.data.subs || []).find(x => x.id === id);
    if (!sub) return;
    if (!confirm('이 세부 기록을 휴지통으로 이동할까요?\n(설정 → 휴지통에서 되살릴 수 있어요)')) return;
    const sp = subParse(sub);
    const d = S.subDraft;
    const backSpec = d ? { backModal: d.backModal, parentKind: d.parentKind, parentId: d.parentId } : null;
    try {
      // v50 — 세부 기록도 __trash__ 로 소프트 삭제(사진·좌표·순서 봉투 그대로 보존)
      const env = trashEnvelope('sub', SUB_TAG, sub.memo || '', { origParent: sp.parentId });
      const r = await saveDateMemory(trashRecordPayload(sub, env));
      if (!r || !r.ok) throw new Error('세부 기록을 휴지통으로 옮기지 못했어요');
      cleanupSubDraft();
      await loadData();
      S.modal = backSpec ? subBackModal(backSpec) : null;
      histLastKey = '';
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      showUndoToast(id);
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '휴지통으로 옮기지 못했어요', true);
    }
  }

  /* ═══════════════ 🏨 v51 — 숙소·예약 폼 · 📍 가볼 후보 폼 · ✅ 완료 체크 · 📥 보관함 이동 ═══════════════ */
  let subDoneBusy = false, stayBusy = false, candBusy = false;
  function parentBackModal(kind, pid, o) {
    if (o && o.from === 'gsearch') return { type: 'gsearch' };
    if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'trip-view') && S.modal.id === pid) return Object.assign({}, S.modal);
    return parentDetailModal(kind, pid);
  }
  /* v59 — 예전 🏨 숙소·예약 독립 모달(stay-edit)은 sub-edit 숙소 모드로 통합 위임 (중복 코드·UX 분리 제거) */
  function openStayEdit(opts) {
    const o = opts || {};
    if (o.id) { openSubEdit({ id: o.id, mode: 'stay' }); return; }
    openSubEdit({ parentKind: o.parentKind, parentId: o.parentId, mode: 'stay' });
  }

  /* ── 📍 가볼 후보 폼 ── */
  function openCandEdit(opts) {
    const o = opts || {};
    let rec = null;
    if (o.id) { rec = (S.data.subs || []).find(x => x.id === o.id); if (!rec) { toast('후보를 찾을 수 없어요', true); return; } }
    const s = rec ? subParse(rec) : null;
    const parentKind = s ? (o.parentKind || ((S.data.trips || []).some(x => x.id === s.parentId) ? 'trip' : 'mem')) : (o.parentKind === 'trip' ? 'trip' : 'mem');
    const parentId = s ? s.parentId : String(o.parentId || '');
    const parent = travelParent(parentKind, parentId);
    if (!parent) { toast('부모 여행을 찾을 수 없어요', true); return; }
    S.candDraft = {
      id: rec ? rec.id : null, parentKind, parentId, parentTitle: parent.title, parentIcon: parent.icon,
      backModal: parentBackModal(parentKind, parentId, o),
      title: s ? s.title : '', kind: s && s.kind ? (CAND_KINDS.some(k => k.v === s.kind) ? s.kind : 'sight') : 'sight',
      place: s ? s.place : '', sido: s ? (s.sido || '') : '', sigungu: s ? (s.sigungu || '') : '',
      memo: s ? s.memo : '', lat: s ? s.lat : null, lng: s ? s.lng : null,
      search: { status: 'idle', results: [], error: '' }, busy: false,
    };
    ppReset('cand'); // v52 — 공용 장소 검색 상태 초기화
    S.modal = { type: 'cand-edit' };
    pushHist('modal:cand-edit');
    renderModal();
    loadKakaoMaps();
  }
  function candEditModalHTML() {
    const d = S.candDraft; if (!d) return '';
    const isNew = !d.id;
    const dis = d.busy ? 'disabled' : '';
    const sc = d.search || { status: 'idle', results: [], error: '' };
    let searchBody = '';
    if (sc.status === 'loading') searchBody = `<div class="d-course-sstatus" id="cand-ksearch-status">🔍 카카오맵에서 찾는 중…</div>`;
    else if (sc.status === 'error') searchBody = `<div class="d-course-sstatus err" id="cand-ksearch-status" role="alert">${esc(sc.error || PLACE_KS_FAIL_MSG)}</div>`;
    else if (sc.status === 'none') searchBody = `<div class="d-course-sstatus" id="cand-ksearch-status">검색 결과가 없어요. 다른 이름으로 찾아보세요.</div>`;
    else if (sc.status === 'done') searchBody = `<div class="d-course-sstatus" id="cand-ksearch-status">검색 결과 ${sc.results.length}곳 · 누르면 이름·주소·좌표가 채워져요</div>
        <div class="d-course-slist" id="cand-ksearch-list">${sc.results.map((p, j) => `<button type="button" class="d-course-sitem" data-act="cand-kpick" data-idx="${j}" id="cand-kpick-${j}"><span class="d-course-sname">${esc(String(p.place_name || '').trim())}</span><span class="d-course-saddr">${esc(placeKakaoAddr(p))}</span></button>`).join('')}</div>`;
    const hasCoord = d.lat != null && d.lng != null;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-cand-edit-modal d-sub-edit-modal" id="cand-edit-modal" role="dialog" aria-modal="true" aria-labelledby="cand-edit-title">
      <div class="modal-head"><h3 class="modal-title" id="cand-edit-title">${isNew ? '📍 가볼 후보 추가' : '📍 가볼 후보 수정'}</h3><button type="button" class="icon-btn" data-act="cand-cancel" aria-label="닫기" id="cand-edit-close-x" ${dis}>✕</button></div>
      <div class="modal-body">
        <div class="d-hint d-sub-parent-hint" id="cand-parent-hint">${d.parentIcon || '🧳'} <b>${esc(d.parentTitle || '')}</b> · 가볼 후보 보관함에 담아 두고 DAY 버튼으로 배치해요</div>
        <div class="field"><label>종류</label>
          <div class="d-stay-types" id="cand-kind-opts" role="group" aria-label="후보 종류">
            ${CAND_KINDS.map(k => `<button type="button" class="d-stay-typebtn${k.v === d.kind ? ' on' : ''}" data-act="cand-kind" data-val="${k.v}" id="cand-kind-${k.v}" aria-pressed="${k.v === d.kind}" ${dis}>${k.icon} ${esc(k.label)}</button>`).join('')}
          </div>
        </div>
        <div class="field"><label for="cand-title">장소명 <span class="d-req">*</span></label>
          <div class="d-course-placerow">
            <input class="input" id="cand-title" type="text" data-cd="title" maxlength="80" placeholder="예: 금문도 · 초지진" value="${esc(d.title)}" autocomplete="off" ${dis}>
            <button type="button" class="d-course-kbtn" data-act="cand-ksearch" id="cand-ksearch-btn" aria-label="장소명으로 카카오 장소 검색" ${dis}>🔍 검색</button>
          </div>
        </div>
        ${sc.status !== 'idle' ? `<div class="d-course-sbox" id="cand-ksearch-live">${searchBody}</div>` : ''}
        <div class="field"><label for="cand-place">주소 <span class="d-opt">(선택)</span></label>
          <input class="input" id="cand-place" type="text" data-cd="place" maxlength="150" placeholder="카카오 검색으로 채우거나 직접 입력" value="${esc(d.place)}" autocomplete="off" ${dis}>
          ${hasCoord ? `<div class="d-course-addr has-coord" id="cand-coord-hint">📌 좌표 저장됨(${Number(d.lat).toFixed(4)}, ${Number(d.lng).toFixed(4)}) · 배치하면 길찾기·동선 지도에 바로 이어져요</div>` : ''}
          ${(d.sido || d.sigungu) ? `<div class="d-hint d-place-addr-hint" id="cand-region-hint">🗺️ 2026 행정구역: ${esc([d.sido, d.sigungu].filter(Boolean).join(' '))}</div>` : ''}
          ${ppBlockHTML('cand')}
        </div>
        <div class="field"><label for="cand-memo">한 줄 메모 <span class="d-opt">(선택)</span></label>
          <input class="input" id="cand-memo" type="text" data-cd="memo" maxlength="200" placeholder="예: 바다 보이는 창가 · 웨이팅 있음" value="${esc(d.memo)}" autocomplete="off" ${dis}>
        </div>
        <div class="modal-foot">
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="cand-cancel" id="cand-cancel-btn" ${dis}>취소</button>
          <button type="button" class="btn btn-primary" data-act="cand-save" id="cand-save-btn" ${dis}>${d.busy ? '저장 중…' : (isNew ? '담기' : '저장')}</button>
        </div>
        ${!isNew ? `<div class="d-place-del-row"><button type="button" class="d-place-del-quiet" data-act="cand-delete" data-id="${esc(d.id)}" id="cand-form-del-btn" ${dis}>이 후보 삭제</button></div>` : ''}
      </div>
    </div></div>`;
  }
  async function runCandKakaoSearch() {
    const d = S.candDraft; if (!d || d.busy) return;
    const q = String(d.title || '').trim();
    if (!q) { toast('장소명을 먼저 입력해 주세요', true); return; }
    const sc = d.search = { status: 'loading', results: [], error: '' };
    renderModalKeepScroll();
    const ok = await loadKakaoMaps();
    if (S.candDraft !== d) return;
    if (!ok) { sc.status = 'error'; sc.error = PLACE_KS_FAIL_MSG; if (S.modal && S.modal.type === 'cand-edit') renderModalKeepScroll(); return; }
    if (!S.modal || S.modal.type !== 'cand-edit') return;
    try {
      const svc = window.kakao.maps.services;
      const places = new svc.Places();
      places.keywordSearch(q, (data, status) => {
        if (S.candDraft !== d || d.search !== sc) return;
        const ST = svc.Status || {}; const OK = ST.OK || 'OK', ZERO = ST.ZERO_RESULT || 'ZERO_RESULT';
        if (status === OK && Array.isArray(data)) { sc.results = data.slice(0, 5); sc.status = sc.results.length ? 'done' : 'none'; }
        else if (status === ZERO) { sc.results = []; sc.status = 'none'; }
        else { sc.results = []; sc.status = 'error'; sc.error = '장소 검색에 실패했어요. 잠시 후 다시 시도해 주세요.'; }
        if (S.modal && S.modal.type === 'cand-edit' && S.candDraft === d) renderModalKeepScroll();
      }, { size: 5 });
    } catch (e) { sc.status = 'error'; sc.error = PLACE_KS_FAIL_MSG; renderModalKeepScroll(); }
  }
  function pickCandKakao(ridx) {
    const d = S.candDraft; if (!d || d.busy) return;
    const sc = d.search; const p = sc && sc.results[ridx]; if (!p) return;
    const name = String(p.place_name || d.title || '').trim().slice(0, 80);
    if (name) d.title = name;
    const addr = placeKakaoAddr(p); if (addr) d.place = addr.slice(0, 150);
    const co = placeKdetailCoords(p); if (co) { d.lat = co.lat; d.lng = co.lng; }
    const pc = placeCatFromKakao(p);
    d.kind = pc === '맛집' ? 'meal' : pc === '카페' ? 'cafe' : 'sight';
    d.search = { status: 'idle', results: [], error: '' };
    renderModalKeepScroll();
    toast(`「${name || '장소'}」 주소·좌표를 채웠어요`);
  }
  async function saveCandDraft() {
    const d = S.candDraft; if (!d || d.busy || candBusy) return;
    const parent = travelParent(d.parentKind, d.parentId);
    if (!parent) { toast('부모 여행을 찾을 수 없어요', true); return; }
    const title = String(d.title || '').trim();
    if (!title) { toast('장소명을 입력해 주세요', true); return; }
    if (title.length > 80) { toast('장소명은 80자 이하로 입력해 주세요', true); return; }
    const place = String(d.place || '').trim(); if (place.length > 150) { toast('주소는 150자 이하로 입력해 주세요', true); return; }
    const memo = String(d.memo || '').trim(); if (memo.length > 200) { toast('메모는 200자 이하로 입력해 주세요', true); return; }
    const kind = CAND_KINDS.some(k => k.v === d.kind) ? d.kind : 'sight';
    const env = subMemoEncode({ parentId: d.parentId, time: '', place, memo, lat: d.lat, lng: d.lng, kind, bucket: 'candidate', sido: d.sido || '', sigungu: d.sigungu || '' });
    if (env.length > 5000) { toast('내용이 너무 길어요', true); return; }
    d.busy = true; candBusy = true; renderModalKeepScroll();
    const wasEdit = !!d.id;
    try {
      const prevRec = wasEdit ? (S.data.subs || []).find(x => x.id === d.id) : null;
      const payload = {
        title, start_date: (prevRec && prevRec.start_date) || parent.start || todayKST(), end_date: null, sido: null, sigungu: null, location: null,
        tag: SUB_TAG, author_label: (prevRec && prevRec.author_label) || currentAuthor(), memo: env,
      };
      if (d.id) payload.id = d.id;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '후보를 저장하지 못했어요');
      const back = d.backModal || parentDetailModal(d.parentKind, d.parentId);
      S.candDraft = null;
      await loadData();
      S.modal = back;
      histLastKey = '';
      const y = window.scrollY; render(); window.scrollTo(0, y);
      toast(wasEdit ? '후보를 수정했어요' : '📍 가볼 후보 보관함에 담았어요');
    } catch (e) {
      if (e instanceof AuthError) { d.busy = false; candBusy = false; authLost(); return; }
      d.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.candDraft === d && S.modal && S.modal.type === 'cand-edit') renderModal();
      toast(e && e.message ? e.message : '후보를 저장하지 못했어요', true);
    } finally { candBusy = false; }
  }
  async function deleteCand(id) {
    if (!id) return;
    const rec = (S.data.subs || []).find(x => x.id === id); if (!rec) return;
    if (!confirm('이 가볼 후보를 휴지통으로 이동할까요?\n(설정 → 휴지통에서 되살릴 수 있어요)')) return;
    const d = S.candDraft;
    const back = (d && d.backModal) || parentDetailModal(d ? d.parentKind : 'mem', d ? d.parentId : '') || null;
    try {
      const sp = subParse(rec);
      const env = trashEnvelope('sub', SUB_TAG, rec.memo || '', { origParent: sp.parentId });
      const r = await saveDateMemory(trashRecordPayload(rec, env));
      if (!r || !r.ok) throw new Error('후보를 휴지통으로 옮기지 못했어요');
      S.candDraft = null;
      await loadData();
      S.modal = back;
      histLastKey = '';
      const y = window.scrollY; render(); window.scrollTo(0, y);
      toast('가볼 후보를 휴지통으로 옮겼어요 · 설정 → 휴지통에서 되살릴 수 있어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '휴지통으로 옮기지 못했어요', true);
    }
  }
  /* 📍 가볼 후보 → 원탭 DAY 배치: bucket 해제 + 그 날짜로 이동 */
  async function placeCandidate(id, date) {
    if (candBusy || !id) return;
    const rec = (S.data.subs || []).find(x => x.id === id); if (!rec) return;
    const s = subParse(rec);
    if (!isCandSub(s)) { toast('이미 일정에 들어간 장소예요', true); return; }
    if (!TRIP_YMD_RE.test(String(date || ''))) { toast('배치할 날짜를 찾을 수 없어요', true); return; }
    const lbl = subDayLabel(subParentStart(s.parentId), date);
    const env = subEnvOf(s, { bucket: '', done: false, doneAt: '', order: null });
    candBusy = true;
    try {
      const r = await saveDateMemory({
        id: rec.id, title: s.title || rec.title || '후보', start_date: date, end_date: null, sido: null, sigungu: null, location: null,
        tag: SUB_TAG, author_label: rec.author_label || s.author || currentAuthor(), memo: env,
      });
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '일정에 배치하지 못했어요');
      if (!S.subDay) S.subDay = {};
      S.subDay[s.parentId] = 'all';
      if (!S.planMode) S.planMode = {};
      S.planMode[s.parentId] = 'plan';
      await loadData();
      renderModalKeepScroll();
      toast(`📍 「${s.title || '후보'}」을(를) ${lbl} 일정에 배치했어요`);
    } catch (e) {
      if (e instanceof AuthError) { candBusy = false; authLost(); return; }
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '일정에 배치하지 못했어요', true);
    } finally { candBusy = false; }
  }
  /* 📥 본 일정 → 가볼 후보 보관함으로 이동 */
  async function moveSubToCandidate(id) {
    if (candBusy || !id) return;
    const rec = (S.data.subs || []).find(x => x.id === id); if (!rec) return;
    const s = subParse(rec);
    if (isCandSub(s)) { toast('이미 가볼 후보 보관함에 있어요'); return; }
    const env = subEnvOf(s, { bucket: 'candidate', order: null });
    candBusy = true;
    try {
      const r = await saveDateMemory({
        id: rec.id, title: s.title || rec.title || '세부 기록', start_date: s.date || rec.start_date || null, end_date: null, sido: null, sigungu: null, location: null,
        tag: SUB_TAG, author_label: rec.author_label || s.author || currentAuthor(), memo: env,
      });
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '보관함으로 옮기지 못했어요');
      await loadData();
      renderModalKeepScroll();
      toast(`📥 「${s.title || '세부 기록'}」을(를) 가볼 후보 보관함으로 옮겼어요`);
    } catch (e) {
      if (e instanceof AuthError) { candBusy = false; authLost(); return; }
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '보관함으로 옮기지 못했어요', true);
    } finally { candBusy = false; }
  }
  /* ✅ 당일 일정 완료 체크 토글 — _sub 봉투 done·doneAt 옵셔널 키 */
  async function toggleSubDone(id) {
    if (subDoneBusy || !id) return;
    const rec = (S.data.subs || []).find(x => x.id === id); if (!rec) return;
    const s = subParse(rec);
    const next = !s.done;
    const env = subEnvOf(s, { done: next, doneAt: next ? new Date().toISOString() : '' });
    subDoneBusy = true;
    rec.memo = env;
    renderModalKeepScroll();
    try {
      const r = await saveDateMemory({
        id: rec.id, title: s.title || rec.title || '세부 기록', start_date: s.date || rec.start_date || null, end_date: null, sido: null, sigungu: null, location: null,
        tag: SUB_TAG, author_label: rec.author_label || s.author || currentAuthor(), memo: env,
      });
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '완료 체크를 저장하지 못했어요');
      await loadData();
      renderModalKeepScroll();
      toast(next ? '✅ 다녀옴으로 체크했어요' : '완료 체크를 풀었어요');
    } catch (e) {
      if (e instanceof AuthError) { subDoneBusy = false; authLost(); return; }
      try { await loadData(); } catch (e2) { }
      renderModalKeepScroll();
      toast(e && e.message ? e.message : '완료 체크를 저장하지 못했어요', true);
    } finally { subDoneBusy = false; }
  }

  /* ═══════════════ v48 — 🧳 여행 5대 기능 (📝 코스 일괄 등록 · 📸 사진 묶음 등록 · 🗺️ 동선 지도 · 🎬 요약 포토카드/슬라이드쇼)
     DB 스키마 무변경: 기존 __sub__·__place__ 레코드와 photo_add/delete 파이프라인·기존 봉투(옵셔널 키만)를 그대로 재사용한다. */
  const COURSE_KINDS = [
    { v: 'meal', label: '식사', icon: '🍽️', placeCat: '맛집' },
    { v: 'cafe', label: '카페', icon: '☕', placeCat: '카페' },
    { v: 'bar', label: '술집', icon: '🍺', placeCat: '술집' },
    { v: 'sight', label: '관광·장소', icon: '📍', placeCat: '' },
  ];
  function courseKind(v) { return COURSE_KINDS.find(k => k.v === v) || COURSE_KINDS[0]; }
  function subKindIcon(k) { return k === 'meal' ? '🍽️' : k === 'cafe' ? '☕' : k === 'bar' ? '🍺' : k === 'photo' ? '📷' : '📍'; }
  function buildDates(start, end) {
    const s = TRIP_YMD_RE.test(String(start || '')) ? String(start) : todayKST();
    const e0 = TRIP_YMD_RE.test(String(end || '')) ? String(end) : s;
    const e = e0 >= s ? e0 : s;
    const n = Math.min(60, Math.max(1, diffDaysDs(e, s) + 1));
    const out = [];
    for (let i = 0; i < n; i++) out.push({ date: addDaysDs(s, i), day: i + 1 });
    return out;
  }
  /* 여행 상세(trip-view) 또는 여행 기록 상세(mem-view)의 부모 정보 — 날짜 범위·일차 목록 포함 */
  function travelParent(kind, id) {
    if (kind === 'trip') {
      const m = (S.data.trips || []).find(x => x.id === id);
      if (!m) return null;
      const t = tripParse(m);
      const start = TRIP_YMD_RE.test(t.start) ? t.start : todayKST();
      const end = (t.end && TRIP_YMD_RE.test(t.end) && t.end >= start) ? t.end : start;
      return { kind: 'trip', id, rec: m, title: m.title || '여행', start, end, region: t.region || '', dates: buildDates(start, end), icon: '🧳' };
    }
    const m = (S.data.memories || []).find(x => x.id === id);
    if (!m) return null;
    const s0 = TRIP_YMD_RE.test(String(m.start_date || '')) ? String(m.start_date) : (m.created_at ? dateKey(m.created_at) : todayKST());
    const e0 = TRIP_YMD_RE.test(String(m.end_date || '')) ? String(m.end_date) : s0;
    const start = s0 || todayKST(), end = (e0 && e0 >= start) ? e0 : start;
    return { kind: 'mem', id, rec: m, title: m.title || '기록', start, end, region: regionLine(m), dates: buildDates(start, end), icon: tagEmoji(m.tag) };
  }
  function parentDetailModal(kind, id) {
    if (kind === 'trip' && (S.data.trips || []).some(x => x.id === id)) return { type: 'trip-view', id };
    if (kind === 'mem' && (S.data.memories || []).some(x => x.id === id)) return { type: 'mem-view', id, photoIdx: 0, zoom: false };
    return null;
  }
  function dayOptionsHTML(dates, selected, extra) {
    const list = (dates || []).slice();
    if (selected && TRIP_YMD_RE.test(selected) && !list.some(x => x.date === selected)) list.push({ date: selected, day: 0 });
    const md = ds => `${Number(String(ds).slice(5, 7))}/${Number(String(ds).slice(8, 10))}`;
    return list.map(x => `<option value="${esc(x.date)}"${x.date === selected ? ' selected' : ''}>${esc((x.day ? x.day + '일차 · ' : '') + md(x.date))}</option>`).join('');
  }
  function defaultParentDate(parent) {
    const today = todayKST();
    return (parent && parent.start && today >= parent.start && today <= parent.end) ? today : ((parent && parent.start) || today);
  }

  /* ── 📝 1. 여행 코스 한 번에 등록 ── */
  function openCourseAdd(kind, id) {
    const parent = travelParent(kind, id);
    if (!parent) { toast('부모 여행을 찾을 수 없어요', true); return; }
    const defDate = defaultParentDate(parent);
    const makeRow = (k) => ({ date: defDate, time: '', kind: k || 'meal', title: '', address: '', lat: null, lng: null, url: '', memo: '' });
    S.courseDraft = {
      parentKind: parent.kind, parentId: parent.id, parentTitle: parent.title, parentIcon: parent.icon,
      start: parent.start, end: parent.end, dates: parent.dates,
      rows: [makeRow('meal'), makeRow('cafe'), makeRow('sight')],
      autoPlace: true, busy: false, progress: '',
    };
    S.courseSearch = { idx: -1, status: 'idle', results: [], error: '' };
    S.modal = { type: 'course-add' };
    pushHist('modal:course-add');
    renderModal();
    loadKakaoMaps();
  }
  function courseAddModalHTML() {
    const d = S.courseDraft; if (!d) return '';
    const cs = S.courseSearch || { idx: -1, status: 'idle', results: [], error: '' };
    const dis = d.busy ? 'disabled' : '';
    const okCount = (d.rows || []).filter(r => String(r.title || '').trim()).length;
    const rowHtml = (r, i) => {
      const k = courseKind(r.kind);
      const hasCoord = r.lat != null && r.lng != null;
      let searchHtml = '';
      if (cs.idx === i) {
        let body = '';
        if (cs.status === 'loading') body = `<div class="d-course-sstatus" id="course-ksearch-status">🔍 카카오맵에서 찾는 중…</div>`;
        else if (cs.status === 'error') body = `<div class="d-course-sstatus err" id="course-ksearch-status" role="alert">${esc(cs.error || PLACE_KS_FAIL_MSG)}</div>`;
        else if (cs.status === 'none') body = `<div class="d-course-sstatus" id="course-ksearch-status">검색 결과가 없어요. 다른 이름으로 찾아보세요.</div>`;
        else if (cs.status === 'done') body = `<div class="d-course-sstatus" id="course-ksearch-status">검색 결과 ${cs.results.length}곳 · 누르면 이름·주소·좌표가 채워져요</div>
            <div class="d-course-slist" id="course-ksearch-list">${cs.results.map((p, j) => `<button type="button" class="d-course-sitem" data-act="course-kpick" data-idx="${i}" data-ridx="${j}" id="course-kpick-${i}-${j}"><span class="d-course-sname">${esc(String(p.place_name || '').trim())}</span><span class="d-course-saddr">${esc(placeKakaoAddr(p))}</span></button>`).join('')}</div>`;
        searchHtml = `<div class="d-course-sbox" id="course-ksearch-live">${body}</div>`;
      }
      return `<div class="d-course-row" id="course-row-${i}" data-idx="${i}">
          <div class="d-course-rowtop">
            <span class="d-course-no" aria-hidden="true">${i + 1}</span>
            <select class="select d-course-date" data-cf="date" data-idx="${i}" id="course-date-${i}" aria-label="${i + 1}번 장소 날짜" ${dis}>${dayOptionsHTML(d.dates, r.date)}</select>
            <input class="input d-course-time" type="time" data-cf="time" data-idx="${i}" id="course-time-${i}" value="${esc(r.time || '')}" aria-label="${i + 1}번 장소 시간 (선택)" ${dis}>
            <span class="d-course-ops">
              <button type="button" class="d-course-op" data-act="course-move" data-idx="${i}" data-dir="-1" id="course-up-${i}" aria-label="${i + 1}번 장소 위로" ${(dis || i === 0) ? 'disabled' : ''}>↑</button>
              <button type="button" class="d-course-op" data-act="course-move" data-idx="${i}" data-dir="1" id="course-down-${i}" aria-label="${i + 1}번 장소 아래로" ${(dis || i === d.rows.length - 1) ? 'disabled' : ''}>↓</button>
              <button type="button" class="d-course-op del" data-act="course-del" data-idx="${i}" id="course-del-${i}" aria-label="${i + 1}번 장소 삭제" ${dis}>✕</button>
            </span>
          </div>
          <div class="d-course-kinds" role="group" aria-label="${i + 1}번 장소 종류">
            ${COURSE_KINDS.map(kk => `<button type="button" class="d-course-kind${kk.v === k.v ? ' on' : ''}" data-act="course-kind" data-idx="${i}" data-val="${kk.v}" id="course-kind-${i}-${kk.v}" aria-pressed="${kk.v === k.v}" ${dis}>${kk.icon} ${esc(kk.label)}</button>`).join('')}
          </div>
          <div class="d-course-placerow">
            <input class="input" type="text" data-cf="title" data-idx="${i}" id="course-title-${i}" value="${esc(r.title || '')}" maxlength="80" placeholder="장소명 (예: 금문도)" autocomplete="off" aria-label="${i + 1}번 장소명" ${dis}>
            <button type="button" class="d-course-kbtn" data-act="course-ksearch" data-idx="${i}" id="course-ksearch-${i}" aria-label="${i + 1}번 장소 카카오 장소 검색" ${dis}>🔍 검색</button>
          </div>
          ${(r.address || hasCoord) ? `<div class="d-course-addr${hasCoord ? ' has-coord' : ''}" id="course-addr-${i}">${hasCoord ? '📌 ' : '📍 '}${esc(r.address || '')}${hasCoord ? ` · 좌표 저장됨(${Number(r.lat).toFixed(4)}, ${Number(r.lng).toFixed(4)})` : ''}</div>` : ''}
          <input class="input d-course-memo" type="text" data-cf="memo" data-idx="${i}" id="course-memo-${i}" value="${esc(r.memo || '')}" maxlength="200" placeholder="한 줄 메모 (선택)" autocomplete="off" aria-label="${i + 1}번 장소 메모" ${dis}>
          ${searchHtml}
        </div>`;
    };
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-course-modal" id="course-add-modal" role="dialog" aria-modal="true" aria-labelledby="course-add-title">
      <div class="modal-head"><h3 class="modal-title" id="course-add-title">📝 여행 코스 한 번에 등록</h3><button type="button" class="icon-btn" data-act="course-cancel" aria-label="닫기" id="course-add-close-x" ${dis}>✕</button></div>
      <div class="modal-body">
        <div class="d-hint d-sub-parent-hint" id="course-parent-hint">${d.parentIcon || '🧳'} <b>${esc(d.parentTitle || '')}</b> · 🗓️ ${esc(shortDate(d.start))}${d.end && d.end > d.start ? ' ~ ' + esc(shortDate(d.end)) : ''}</div>
        <div class="d-hint" id="course-add-hint" style="margin-top:0;margin-bottom:6px">여러 곳을 한 화면에서 넣어요. 장소명 옆 <b>🔍 검색</b>으로 카카오 장소를 고르면 주소·좌표가 함께 채워지고, 저장한 순서대로 동선 지도에 1→2→3 번호 핀으로 이어져요.</div>
        <div class="d-course-list" id="course-rows">${d.rows.map(rowHtml).join('')}</div>
        <div class="d-course-addrow">
          <button type="button" class="btn" data-act="course-add-row" id="course-add-row-btn" ${dis}>＋ 장소 추가</button>
        </div>
        <label class="d-course-auto" for="course-autoplace"><input type="checkbox" id="course-autoplace" data-cf="autoPlace" ${d.autoPlace ? 'checked' : ''} ${dis}><span>식사·카페·술집은 맛집 기록에도 자동 등록</span></label>
        <div class="d-hint">이미 같은 이름·주소의 맛집이 있으면 새로 만들지 않고 연결하거나 건너뛰어요.</div>
        ${d.progress ? `<div class="d-progress" id="course-progress">${esc(d.progress)}</div>` : ''}
        <div class="modal-foot" style="margin-top:14px">
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="course-cancel" id="course-cancel-btn" ${dis}>취소</button>
          <button type="button" class="btn btn-primary" data-act="course-save" id="course-save-btn" ${(dis || !okCount) ? 'disabled' : ''}>${d.busy ? '저장 중…' : `한 번에 ${okCount}곳 저장`}</button>
        </div>
      </div>
    </div></div>`;
  }
  async function runCourseKakaoSearch(rowIdx) {
    const d = S.courseDraft; if (!d || d.busy) return;
    const row = d.rows[rowIdx]; if (!row) return;
    const q = String(row.title || '').trim();
    if (!q) { toast('장소명을 먼저 입력해 주세요', true); return; }
    const cs = S.courseSearch = { idx: rowIdx, status: 'loading', results: [], error: '' };
    renderModalKeepScroll();
    const ok = await loadKakaoMaps();
    if (S.courseSearch !== cs) return;
    if (!ok) { cs.status = 'error'; cs.error = PLACE_KS_FAIL_MSG; if (S.modal && S.modal.type === 'course-add') renderModalKeepScroll(); return; }
    if (!S.modal || S.modal.type !== 'course-add') return;
    try {
      const svc = window.kakao.maps.services;
      const places = new svc.Places();
      places.keywordSearch(q, (data, status) => {
        if (S.courseSearch !== cs) return;
        const ST = svc.Status || {}; const OK = ST.OK || 'OK', ZERO = ST.ZERO_RESULT || 'ZERO_RESULT';
        if (status === OK && Array.isArray(data)) { cs.results = data.slice(0, 5); cs.status = cs.results.length ? 'done' : 'none'; }
        else if (status === ZERO) { cs.results = []; cs.status = 'none'; }
        else { cs.results = []; cs.status = 'error'; cs.error = '장소 검색에 실패했어요. 잠시 후 다시 시도해 주세요.'; }
        if (S.modal && S.modal.type === 'course-add' && S.courseDraft) renderModalKeepScroll();
      }, { size: 5 });
    } catch (e) { cs.status = 'error'; cs.error = PLACE_KS_FAIL_MSG; renderModalKeepScroll(); }
  }
  function pickCourseKakao(rowIdx, ridx) {
    const d = S.courseDraft, cs = S.courseSearch; if (!d || d.busy || !cs || cs.idx !== rowIdx) return;
    const p = cs.results[ridx]; const row = d.rows[rowIdx]; if (!p || !row) return;
    const name = String(p.place_name || row.title || '').trim().slice(0, 80);
    if (name) row.title = name;
    const addr = placeKakaoAddr(p); if (addr) row.address = addr.slice(0, 150);
    const co = placeKdetailCoords(p); if (co) { row.lat = co.lat; row.lng = co.lng; }
    const url = placeSafeUrl(p.place_url); if (url) row.url = url;
    const pc = placeCatFromKakao(p);
    row.kind = pc === '맛집' ? 'meal' : pc === '카페' ? 'cafe' : pc === '술집' ? 'bar' : (row.kind || 'sight');
    S.courseSearch = { idx: -1, status: 'idle', results: [], error: '' };
    renderModalKeepScroll();
    toast(`「${name || '장소'}」 주소·좌표를 채웠어요`);
  }
  async function linkExistingPlaceToTrip(pl, tripId) {
    const tM = (S.data.trips || []).find(x => x.id === tripId); if (!tM || !pl) return false;
    const t = tripParse(tM);
    const st = tripLinkState(pl, tripId, t);
    if (st === 'explicit' || st === 'auto') return false;
    const p = placeParse(pl);
    const mp = placeMemoParts(pl.memo);
    const memoField = placeMemoEncode(mp.memo, mp.address, mp.url || '', { tripId, tripEx: (p.tripEx || []).filter(x => x !== tripId), pin: mp.pin });
    const payload = {
      id: pl.id, title: pl.title || '', start_date: pl.start_date || todayKST(), end_date: pl.end_date || null,
      sido: pl.sido || null, sigungu: pl.sigungu || null, location: pl.location || null, tag: PLACE_TAG,
      author_label: pl.author_label || currentAuthor(), memo: memoField || null, lat: pl.lat, lng: pl.lng,
    };
    const r = await saveDateMemory(payload);
    if (!r || !r.ok) return false;
    pl.memo = memoField || null;
    return true;
  }
  async function saveCourseDraft() {
    const d = S.courseDraft; if (!d || d.busy) return;
    if (!travelParent(d.parentKind, d.parentId)) { toast('부모 여행을 찾을 수 없어요', true); return; }
    const valid = (d.rows || []).filter(r => String(r.title || '').trim());
    if (!valid.length) { toast('장소명을 하나 이상 입력해 주세요', true); return; }
    for (const r of valid) {
      if (String(r.title).trim().length > 80) { toast('장소명은 80자 이하로 입력해 주세요', true); return; }
      if (String(r.memo || '').trim().length > 200) { toast('한 줄 메모는 200자 이하로 입력해 주세요', true); return; }
      if (!TRIP_YMD_RE.test(String(r.date || ''))) { toast('날짜를 선택해 주세요', true); return; }
      if (r.time && !/^\d{2}:\d{2}$/.test(r.time)) { toast('시간을 다시 확인해 주세요', true); return; }
    }
    d.busy = true; d.progress = ''; renderModalKeepScroll();
    const total = valid.length;
    let savedSubs = 0, savedPlaces = 0, linkedPlaces = 0, skippedPlaces = 0;
    try {
      for (let i = 0; i < total; i++) {
        const r = valid[i];
        const title = String(r.title).trim(), memoText = String(r.memo || '').trim(), addr = String(r.address || '').trim();
        const time = String(r.time || '').trim();
        const k = courseKind(r.kind);
        d.progress = `${i + 1}/${total} 저장 중…`; renderModalKeepScroll();
        const env = subMemoEncode({ parentId: d.parentId, time, place: addr, memo: memoText, lat: r.lat, lng: r.lng, kind: k.v });
        const sr = await saveDateMemory({ title, start_date: r.date, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: currentAuthor(), memo: env });
        if (!sr || !sr.ok) throw new Error(sr && sr.error === 'too_long' ? '입력한 내용이 너무 길어요' : `「${title}」 세부 기록을 저장하지 못했어요`);
        savedSubs++;
        if (k.placeCat && d.autoPlace) {
          const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
          const dup = (S.data.places || []).find(pl => {
            const pp = placeParse(pl);
            return norm(pl.title) === norm(title) || (addr && pp.address && norm(pp.address) === norm(addr));
          });
          if (dup) {
            let did = false;
            if (d.parentKind === 'trip') { try { did = await linkExistingPlaceToTrip(dup, d.parentId); } catch (e) { did = false; } }
            if (did) linkedPlaces++; else skippedPlaces++;
          } else {
            const co = (r.lat != null && r.lng != null && isFinite(Number(r.lat)) && isFinite(Number(r.lng))) ? { lat: Number(r.lat), lng: Number(r.lng) } : null;
            const reg0 = addr ? placeRegionFromAddress(addr) : { sido: '', sigungu: '' };
            const reg = (reg0 && reg0.sido && SIDO_SET.has(reg0.sido)) ? reg0 : { sido: '', sigungu: '' };
            const sido = reg.sido || '';
            const sigungu = (sido && reg.sigungu && sigunguNamesOf(sido).includes(reg.sigungu)) ? reg.sigungu : '';
            let locStr = placeLocation(k.placeCat, 0, 'visited', '', r.url || '');
            let urlInMemo = false;
            if (r.url && locStr.length > PLACE_LOCATION_MAX) { locStr = placeLocation(k.placeCat, 0, 'visited', '', ''); urlInMemo = true; }
            const memoField = placeMemoEncode(memoText, addr, urlInMemo ? r.url : '', { tripId: d.parentKind === 'trip' ? d.parentId : '', tripEx: [] });
            if (memoField.length > 5000) throw new Error('메모가 너무 길어요');
            const pr = await saveDateMemory({
              title: title.slice(0, 60), start_date: r.date, end_date: null, sido: sido || null, sigungu: sigungu || null,
              location: locStr, tag: PLACE_TAG, author_label: currentAuthor(), memo: memoField || null, lat: co ? co.lat : null, lng: co ? co.lng : null,
            });
            if (!pr || !pr.ok) throw new Error(pr && pr.error === 'too_long' ? '입력한 내용이 너무 길어요' : `「${title}」 맛집 기록을 저장하지 못했어요`);
            savedPlaces++;
            if (pr.memory && S.courseDraft === d) (S.data.places = S.data.places || []).push(pr.memory);
          }
        }
      }
      const back = parentDetailModal(d.parentKind, d.parentId);
      S.courseDraft = null; S.courseSearch = null;
      S.modal = back; histLastKey = '';
      await loadData();
      const y = window.scrollY; render(); window.scrollTo(0, y);
      const parts = [`코스 ${total}곳을 저장했어요`];
      if (savedPlaces) parts.push(`맛집 ${savedPlaces}곳 자동 등록`);
      if (linkedPlaces) parts.push(`기존 맛집 ${linkedPlaces}곳 여행에 연결`);
      if (skippedPlaces) parts.push(`중복 ${skippedPlaces}곳은 건너뜀`);
      toast(parts.join(' · '));
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false; d.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.courseDraft === d) renderModal();
      toast(e && e.message ? e.message : '코스를 저장하지 못했어요', true);
    }
  }

  /* ── 📸 2. 사진 여러 장 → 시간순 자동 묶음 등록 ── */
  function openPhotoBatch(kind, id) {
    const parent = travelParent(kind, id);
    if (!parent) { toast('부모 여행을 찾을 수 없어요', true); return; }
    S.photoBatch = {
      parentKind: parent.kind, parentId: parent.id, parentTitle: parent.title, parentIcon: parent.icon,
      start: parent.start, end: parent.end, dates: parent.dates,
      photos: [], groups: [], processing: false, notice: '', busy: false, progress: '',
    };
    S.modal = { type: 'photo-batch' };
    pushHist('modal:photo-batch');
    renderModal();
  }
  function rebuildPhotoBatchGroups(pb) {
    const all = (pb.photos || []).slice().sort((a, b) => (a.ts - b.ts) || String(a.name).localeCompare(String(b.name)));
    const groups = [];
    let g = null, lastTs = null;
    for (const p of all) {
      const gap = lastTs == null ? null : (p.ts - lastTs);
      if (!g || g.date !== p.date || gap == null || gap >= 3600000) {
        const hasC = p.lat != null && p.lng != null;
        let place = '';
        if (hasC) { try { const geo = reverseGeocodeKR(p.lat, p.lng); if (geo) place = geo.sigungu || geo.sido || ''; } catch (e) { } }
        g = {
          key: 'g' + groups.length, date: p.date, time: p.time || '', title: [p.time || '', place || '사진 모음'].join(' ').trim(),
          place, memo: '', checked: true, lat: hasC ? p.lat : null, lng: hasC ? p.lng : null, photos: [],
        };
        groups.push(g);
      }
      g.photos.push(p);
      if (g.lat == null && p.lat != null && p.lng != null) { g.lat = p.lat; g.lng = p.lng; }
      lastTs = p.ts;
    }
    pb.groups = groups;
  }
  async function importPhotoBatchFiles(files) {
    const pb = S.photoBatch; if (!pb || pb.busy) return;
    const list = Array.from(files || []).filter(isImageFile);
    if (!list.length) { toast('이미지 파일만 골라 주세요', true); return; }
    pb.processing = true; pb.notice = `사진 ${list.length}장 분석 중…`; renderModalKeepScroll();
    const metas = [];
    for (const f of list) {
      let ex = null; try { ex = await readExifFromFile(f); } catch (e) { ex = null; }
      let date = '', time = '';
      if (ex && ex.date && TRIP_YMD_RE.test(ex.date)) { date = ex.date; time = ex.time || ''; }
      else if (f.lastModified && isFinite(f.lastModified)) { const kd = kstDate(new Date(f.lastModified).toISOString()); date = kd.toISOString().slice(0, 10); time = kd.toISOString().slice(11, 16); }
      if (!date) date = pb.start || todayKST();
      const hhmm = /^\d{2}:\d{2}$/.test(time) ? time : '';
      const ts = Date.parse(`${date}T${hhmm || '00:00'}:00+09:00`);
      metas.push({ file: f, name: f.name || 'photo', url: URL.createObjectURL(f), date, time: hhmm, ts: isFinite(ts) ? ts : 0, lat: (ex && ex.lat != null) ? ex.lat : null, lng: (ex && ex.lng != null) ? ex.lng : null });
    }
    if (S.photoBatch !== pb) return;
    pb.photos = (pb.photos || []).concat(metas);
    rebuildPhotoBatchGroups(pb);
    pb.processing = false; pb.notice = '';
    if (S.photoBatch === pb && S.modal && S.modal.type === 'photo-batch') renderModalKeepScroll();
  }
  function photoBatchModalHTML() {
    const pb = S.photoBatch; if (!pb) return '';
    const dis = pb.busy ? 'disabled' : '';
    const groups = pb.groups || [];
    const checkedN = groups.filter(g => g.checked && g.photos.length).length;
    const totalPhotos = groups.reduce((a, g) => a + g.photos.length, 0);
    const groupHtml = (g, i) => `<div class="d-pb-group${g.checked ? '' : ' off'}" id="pb-group-${i}">
        <div class="d-pb-ghead">
          <label class="d-pb-gcheck" for="pb-check-${i}"><input type="checkbox" data-pbf="checked" data-idx="${i}" id="pb-check-${i}" ${g.checked ? 'checked' : ''} ${dis}><span>묶음 ${i + 1}</span></label>
          <span class="d-pb-gcount" id="pb-count-${i}">사진 ${g.photos.length}장</span>
        </div>
        <div class="d-pb-thumbs">${g.photos.slice(0, 6).map((p, j) => `<img src="${esc(p.url)}" alt="묶음 ${i + 1} 사진 ${j + 1}" loading="lazy" decoding="async">`).join('')}${g.photos.length > 6 ? `<em>+${g.photos.length - 6}</em>` : ''}</div>
        <div class="d-pb-fields">
          <div class="field-row">
            <select class="select" data-pbf="date" data-idx="${i}" id="pb-date-${i}" aria-label="묶음 ${i + 1} 날짜" ${dis}>${dayOptionsHTML(pb.dates, g.date)}</select>
            <input class="input" type="time" data-pbf="time" data-idx="${i}" id="pb-time-${i}" value="${esc(g.time || '')}" aria-label="묶음 ${i + 1} 시간 (선택)" ${dis}>
          </div>
          <input class="input" type="text" data-pbf="title" data-idx="${i}" id="pb-title-${i}" value="${esc(g.title || '')}" maxlength="80" placeholder="제목 (예: 흑임자 콩국수)" autocomplete="off" aria-label="묶음 ${i + 1} 제목" ${dis}>
          <input class="input" type="text" data-pbf="place" data-idx="${i}" id="pb-place-${i}" value="${esc(g.place || '')}" maxlength="80" placeholder="장소 (선택)" autocomplete="off" aria-label="묶음 ${i + 1} 장소" ${dis}>
          <input class="input" type="text" data-pbf="memo" data-idx="${i}" id="pb-memo-${i}" value="${esc(g.memo || '')}" maxlength="200" placeholder="한 줄 메모 (선택)" autocomplete="off" aria-label="묶음 ${i + 1} 메모" ${dis}>
        </div>
      </div>`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-pb-modal" id="photo-batch-modal" role="dialog" aria-modal="true" aria-labelledby="photo-batch-title">
      <div class="modal-head"><h3 class="modal-title" id="photo-batch-title">📸 사진 묶음으로 한 번에 등록</h3><button type="button" class="icon-btn" data-act="photo-batch-cancel" aria-label="닫기" id="photo-batch-close-x" ${dis}>✕</button></div>
      <div class="modal-body">
        <div class="d-hint d-sub-parent-hint" id="photo-batch-parent-hint">${pb.parentIcon || '🧳'} <b>${esc(pb.parentTitle || '')}</b> · 🗓️ ${esc(shortDate(pb.start))}${pb.end && pb.end > pb.start ? ' ~ ' + esc(shortDate(pb.end)) : ''}</div>
        <label class="d-pb-pick" for="photo-batch-input" id="photo-batch-pick-label">
          <b>📷 사진 여러 장 고르기${totalPhotos ? ` (${totalPhotos}장 선택됨)` : ''}</b>
          <small>촬영 시각·GPS 를 이 기기 안에서만 읽어 1시간 이상 차이 나면 다른 스팟으로 묶어요</small>
          <input type="file" id="photo-batch-input" accept="image/*" multiple data-change="photo-batch-files" ${dis}>
        </label>
        <div class="d-pb-notice" id="photo-batch-notice">촬영 시각이 없는 사진은 순서대로 묶여요. 제목·날짜를 직접 고칠 수 있어요.</div>
        ${pb.processing ? `<div class="d-progress" id="photo-batch-processing">${esc(pb.notice || '사진 분석 중…')}</div>` : ''}
        ${groups.length ? `<div class="d-pb-groups" id="photo-batch-groups">${groups.map(groupHtml).join('')}</div>` : ''}
        ${pb.progress ? `<div class="d-progress" id="photo-batch-progress">${esc(pb.progress)}</div>` : ''}
        <div class="modal-foot" style="margin-top:14px">
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="photo-batch-cancel" id="photo-batch-cancel-btn" ${dis}>취소</button>
          <button type="button" class="btn btn-primary" data-act="photo-batch-save" id="photo-batch-save-btn" ${(dis || pb.processing || !checkedN) ? 'disabled' : ''}>${pb.busy ? '저장 중…' : `묶음으로 한 번에 등록${groups.length ? ` (${checkedN}묶음)` : ''}`}</button>
        </div>
      </div>
    </div></div>`;
  }
  async function pbCompressFile(file) {
    const loaded = await loadImageFile(file);
    try {
      const full = await drawToJpeg(loaded.img, MAX_W, Q_FULL);
      const thumb = await drawToJpeg(loaded.img, THUMB_W, Q_THUMB) || full;
      if (!full || !full.blob || full.blob.size < 32) throw new Error('read');
      const [base64, thumbBase64] = await Promise.all([blobToBase64(full.blob), blobToBase64(thumb.blob)]);
      return { base64, thumbBase64, width: full.width, height: full.height };
    } finally { try { URL.revokeObjectURL(loaded.url); } catch (e) { } }
  }
  async function savePhotoBatch() {
    const pb = S.photoBatch; if (!pb || pb.busy || pb.processing) return;
    if (!travelParent(pb.parentKind, pb.parentId)) { toast('부모 여행을 찾을 수 없어요', true); return; }
    const targets = (pb.groups || []).filter(g => g.checked && g.photos.length);
    if (!targets.length) { toast('등록할 묶음을 하나 이상 체크해 주세요', true); return; }
    for (const g of targets) {
      if (!String(g.title || '').trim()) { toast('묶음 제목을 입력해 주세요', true); return; }
      if (!TRIP_YMD_RE.test(String(g.date || ''))) { toast('날짜를 선택해 주세요', true); return; }
      if (String(g.title).trim().length > 80) { toast('제목은 80자 이하로 입력해 주세요', true); return; }
      if (String(g.memo || '').trim().length > 200) { toast('메모는 200자 이하로 입력해 주세요', true); return; }
    }
    pb.busy = true; pb.progress = ''; renderModalKeepScroll();
    const totalPhotos = targets.reduce((a, g) => a + g.photos.length, 0);
    let donePhotos = 0, doneGroups = 0;
    try {
      for (let gi = 0; gi < targets.length; gi++) {
        const g = targets[gi];
        const title = String(g.title).trim(), place = String(g.place || '').trim(), memoText = String(g.memo || '').trim();
        const time = /^\d{2}:\d{2}$/.test(String(g.time || '')) ? String(g.time) : '';
        pb.progress = `묶음 ${gi + 1}/${targets.length} 저장 중…`; renderModalKeepScroll();
        const env = subMemoEncode({ parentId: pb.parentId, time, place, memo: memoText, lat: g.lat, lng: g.lng, kind: 'photo' });
        const sr = await saveDateMemory({ title, start_date: g.date, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: currentAuthor(), memo: env });
        if (!sr || !sr.ok) throw new Error(sr && sr.error === 'too_long' ? '입력한 내용이 너무 길어요' : `「${title}」 묶음을 저장하지 못했어요`);
        const subId = sr.memory && sr.memory.id;
        for (const ph of g.photos) {
          pb.progress = `묶음 ${gi + 1}/${targets.length} · 사진 ${donePhotos + 1}/${totalPhotos} 저장 중…`; renderModalKeepScroll();
          let comp;
          try { comp = await pbCompressFile(ph.file); } catch (e) { throw new Error(`「${ph.name}」 사진을 읽지 못했어요`); }
          const rr = await rpc('ledger_date_photo_add', { p_token: S.token, p_memory_id: subId, p_data: comp.base64, p_thumb: comp.thumbBase64, p_mime: 'image/jpeg', p_width: comp.width, p_height: comp.height });
          if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
          donePhotos++;
        }
        doneGroups++;
      }
      const back = parentDetailModal(pb.parentKind, pb.parentId);
      for (const p of pb.photos || []) { try { URL.revokeObjectURL(p.url); } catch (e) { } }
      S.photoBatch = null; S.modal = back; histLastKey = '';
      await loadData();
      const y = window.scrollY; render(); window.scrollTo(0, y);
      toast(`사진 묶음 ${doneGroups}개 · 사진 ${donePhotos}장을 등록했어요`);
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      pb.busy = false; pb.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.photoBatch === pb) renderModal();
      toast(e && e.message ? e.message : '사진 묶음을 저장하지 못했어요', true);
    }
  }

  /* ── 🗺️ 3. 여행 동선 지도 (번호 핀 1→2→3 + 연결선) ── */
  function routeSpotsData(kind, id) {
    const parent = travelParent(kind, id); if (!parent) return null;
    const spots = [];
    const subs = (S.data.subs || []).filter(m => { const sp0 = subParse(m); return sp0.parentId === id && !isCandSub(sp0) && !isStaySub(sp0); });
    for (const m of subs) {
      const s = subParse(m);
      const sc0 = subCoords(s, m) || dayMapGeoGet('sub:' + m.id); // v68 — 저장 좌표 없으면 카카오로 찾아 둔 좌표(localStorage 캐시)
      spots.push({ source: 'sub', id: m.id, date: s.date, time: s.time || '', order: s.order, title: s.title || '세부 기록', sub: s.place || '', icon: subKindIcon(s.kind), memo: s.memo || '', coords: sc0, geo: sc0 ? null : timelineEntryGeoInfo({ type: 'plan', x: { s, m } }), kakaoUrl: '', created: s.created_at || '' });
    }
    let places = [];
    if (kind === 'trip') {
      const t = tripParse(parent.rec);
      places = (S.data.places || []).filter(pl => { const st = tripLinkState(pl, id, t); return st === 'explicit' || st === 'auto'; });
    } else {
      places = (S.data.places || []).filter(pl => { const ds = String(pl.start_date || (pl.created_at ? dateKey(pl.created_at) : '')); return !!ds && ds >= parent.start && ds <= parent.end; });
    }
    for (const pl of places) {
      const p = placeParse(pl);
      const sum = placeRateSummary(pl.id);
      const pc = placeRecordCoords(pl) || dayMapGeoGet('place:' + pl.id); // v68 — 좌표 없으면 카카오로 찾아 둔 좌표 사용
      // v48 — 코스로 등록하면 같은 장소가 세부 기록(__sub__)과 맛집(__place__)에 함께 생긴다.
      //           같은 이름이고 좌표가 거의 같으면(≈100m) 한 스팟으로 묶고(세부 기록 우선) 별점만 얹는다.
      const nrm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const twin = pc ? spots.find(s => s.source === 'sub' && s.coords && nrm(s.title) === nrm(pl.title)
        && Math.abs(s.coords.lat - pc.lat) < 0.001 && Math.abs(s.coords.lng - pc.lng) < 0.001) : null;
      if (twin) { if (!twin.stars) twin.stars = placeRateAvgLabel(sum); continue; }
      spots.push({ source: 'place', id: pl.id, date: pl.start_date || (pl.created_at ? dateKey(pl.created_at) : ''), time: '', title: pl.title || '맛집', sub: [placeCatLabel(p.cat), p.address].filter(Boolean).join(' · '), icon: placeCatIcon(p.cat), memo: p.memo || '', coords: pc, geo: pc ? null : timelineEntryGeoInfo({ type: 'link', it: { kind: 'place', id: pl.id } }), kakaoUrl: p.url || '', created: pl.created_at || '', stars: placeRateAvgLabel(sum) });
    }
    spots.sort(tripSpotCmp);
    return { parent, spots };
  }
  function routeFiltered(kind, id, day) {
    const data = routeSpotsData(kind, id); if (!data) return null;
    const withC = data.spots.filter(s => s.coords);
    const list = (day && day !== 'all') ? withC.filter(s => s.date === day) : withC;
    const noCoord = data.spots.filter(s => !s.coords && ((!day || day === 'all') || s.date === day));
    return {
      parent: data.parent, allSpots: data.spots, totalWithCoords: withC.length,
      /* v70 추가 요청 — 전체(day='all')에서 날짜가 바뀌면 번호를 1부터 다시 센다 (같은 날 안에서는 1→2→3) */
      list: (() => { let rn = 0, lastDay = null; return list.map(s => { const dk = String(s.date || ''); if (dk !== lastDay) { rn = 0; lastDay = dk; } rn++; return Object.assign({}, s, { no: rn }); }); })(),
      noCoord,
      days: [...new Set(withC.map(s => s.date).filter(Boolean))].sort(),
    };
  }
  function openRouteMap(kind, id) {
    const parent = travelParent(kind, id);
    if (!parent) { toast('부모 여행을 찾을 수 없어요', true); return; }
    S.routeDraft = { parentKind: parent.kind, parentId: parent.id, parentTitle: parent.title, parentIcon: parent.icon, start: parent.start, day: 'all' };
    S.modal = { type: 'route-map' };
    pushHist('modal:route-map');
    renderModal();
    loadKakaoMaps();
    routeMapGeoResolve(parent.kind, parent.id); // v68 — 좌표 없는 스팟(예: 주소만 저장된 맛집)도 찾아서 지도에 올린다
  }
  /* v68 — 동선 지도 모달: 좌표 없는 스팟을 카카오 지오코딩·키워드 검색으로 찾아, 찾으면 모달을 다시 그려 핀·선에 포함 */
  async function routeMapGeoResolve(kind, id) {
    try {
      const data = routeSpotsData(kind, id); if (!data) return;
      const missing = data.spots.filter(s => !s.coords && s.geo);
      if (!missing.length) return;
      const svcOk = !!(window.kakao && window.kakao.maps && window.kakao.maps.services);
      const ok = svcOk ? true : await loadKakaoMaps().catch(() => false);
      if (!ok) return;
      const res = await Promise.all(missing.map(s => dayMapResolveCoord(s.geo)));
      if (!res.some(Boolean)) return;
      if (S.modal && S.modal.type === 'route-map' && S.routeDraft && S.routeDraft.parentId === id && S.routeDraft.parentKind === kind) renderModalKeepScroll();
    } catch (e) { }
  }
  function routeModalHTML() {
    const d = S.routeDraft; if (!d) return '';
    const rf = routeFiltered(d.parentKind, d.parentId, d.day); if (!rf) return '';
    const dayPills = `<div class="d-route-days" id="route-day-pills" role="group" aria-label="DAY 빠른 이동">
        <button type="button" class="d-route-daypill${d.day === 'all' ? ' on' : ''}" data-act="route-day" data-val="all" id="route-day-all" aria-pressed="${d.day === 'all'}">전체</button>
        ${rf.days.map((ds, i) => {
          const lbl = subDayLabel(rf.parent.start, ds);
          return `<button type="button" class="d-route-daypill${d.day === ds ? ' on' : ''}" data-act="route-day" data-val="${esc(ds)}" id="route-day-${i}" aria-pressed="${d.day === ds}" title="${esc(lbl)} · ${esc(fullDateLabel(ds))}">${esc(lbl)}</button>`;
        }).join('')}
      </div>`;
    const empty = !rf.list.length;
    const routeRows = [];
    let routeHasSeg = false;
    rf.list.forEach((s, i) => {
      routeRows.push(`<div class="d-route-list-item" id="route-spot-${i}" data-idx="${i}" data-source="${s.source}" data-id="${esc(s.id)}">
          <button type="button" class="d-route-list-main" data-act="route-spot-focus" data-idx="${i}" id="route-spot-focus-${i}" aria-label="${s.no}번 ${esc(s.title)} 지도에서 보기">
            <span class="d-route-list-no" aria-hidden="true">${s.no}</span>
            <span class="d-route-list-body"><span class="d-route-list-title">${s.icon} ${esc(s.title)}${s.stars ? ` <small style="font-weight:700;color:var(--muted)">${esc(s.stars)}</small>` : ''}</span><span class="d-route-list-sub">${esc([s.date ? shortDate(s.date) : '', s.time, s.sub].filter(Boolean).join(' · '))}</span></span>
          </button>
          <a class="d-route-nav" id="route-nav-${i}" href="${esc(kakaoPlaceLinkUrl(s.title, s.coords, s.kakaoUrl))}" target="_blank" rel="noopener noreferrer" aria-label="${esc(s.title)} 카카오맵에서 열기 (새 탭)" title="카카오맵에서 보기">지도 ↗</a>
          <button type="button" class="d-route-open" data-act="route-spot-open" data-idx="${i}" data-source="${s.source}" data-id="${esc(s.id)}" id="route-spot-open-${i}" aria-label="${esc(s.title)} 상세 열기">상세</button>
        </div>`);
      /* v69 — 날짜가 바뀌는 곳 사이에는 구간 거리·연결을 긋지 않는다 */
      if (i < rf.list.length - 1 && String(rf.list[i + 1].date || '') === String(s.date || '')) {
        const nx = rf.list[i + 1];
        const badge = segBadgeHTML('route-seg-badge-' + i, s.title, s.coords, nx.title, nx.coords);
        if (badge) { routeHasSeg = true; routeRows.push(`<div class="d-route-seg" id="route-seg-${i}" data-from="${esc(s.id)}" data-to="${esc(nx.id)}"><span class="d-sub-segline" aria-hidden="true"></span>${badge}</div>`); }
      }
    });
    const listHtml = empty ? '' : `<div class="d-route-list" id="route-spot-list">${routeRows.join('')}</div>${routeHasSeg ? `<div class="d-trip-note" id="route-map-note">${esc(TRIP_SEG_NOTE)}</div>` : ''}`;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-route-modal" id="route-map-modal" role="dialog" aria-modal="true" aria-labelledby="route-map-title">
      <div class="modal-head"><h3 class="modal-title" id="route-map-title">🗺️ 여행 동선 지도</h3><button type="button" class="icon-btn" data-act="route-map-close" aria-label="닫기" id="route-map-close-x">✕</button></div>
      <div class="modal-body">
        <div class="d-hint d-sub-parent-hint" id="route-map-parent-hint">${d.parentIcon || '🧳'} <b>${esc(d.parentTitle || '')}</b> · 순서대로 <b>날짜별로 1부터</b> 다시 세는 번호 핀과 선으로 이어 보여요 (색·선은 날짜 단위 · 다른 날 사이에는 선을 긋지 않음)</div>
        ${dayPills}
        <div class="d-route-box${empty ? ' fallback' : ''}" id="route-map-canvas" role="application" aria-label="${esc(d.parentTitle || '여행')} 동선 지도">${empty ? '<div id="route-map-empty"><b>🗺️</b><br>좌표가 있는 스팟이 아직 없어요.<br>「코스 한 번에 등록」에서 카카오 장소 검색으로 좌표를 채워 저장하거나, 좌표가 있는 맛집을 이 여행에 연결하면 여기에 번호 핀으로 그려져요.</div>' : ''}</div>
        ${listHtml}
        ${rf.noCoord.length ? `<div class="d-route-nocoord" id="route-map-nocoord">좌표가 없어 지도에 못 올린 스팟 ${rf.noCoord.length}곳: ${rf.noCoord.map(s => esc(s.title)).join(', ')}</div>` : ''}
        <div class="modal-foot" style="margin-top:14px">
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="route-map-close" id="route-map-close-btn">닫기</button>
        </div>
      </div>
    </div></div>`;
  }
  let routeMap = null, routeOverlays = [], routePolylines = [], routeMapSeq = 0;
  function clearRouteMap() {
    routeMapSeq++;
    for (const o of routeOverlays) { try { o.setMap(null); } catch (e) { } }
    routeOverlays = [];
    for (const l of routePolylines) { try { l.setMap(null); } catch (e) { } }
    routePolylines = [];
    routeMap = null;
  }
  function mountRouteMap() {
    const d = S.routeDraft; if (!d || !S.modal || S.modal.type !== 'route-map') return;
    const el = document.getElementById('route-map-canvas'); if (!el) return;
    const rf = routeFiltered(d.parentKind, d.parentId, d.day);
    el.dataset.spots = String(rf ? rf.list.length : 0);
    if (!rf || !rf.list.length) return;
    const seq = routeMapSeq;
    const alive = () => seq === routeMapSeq && S.modal && S.modal.type === 'route-map';
    const fail = () => {
      if (!alive()) return;
      el.classList.remove('loading'); el.classList.add('fallback');
      el.innerHTML = '<div id="route-map-fallback">지도를 불러오지 못했어요. 아래 목록으로 동선을 확인해 주세요.</div>';
    };
    const show = () => {
      if (!alive()) return;
      const km = window.kakao && window.kakao.maps;
      if (!(km && typeof km.Map === 'function' && typeof km.LatLng === 'function')) { fail(); return; }
      try {
        el.innerHTML = ''; el.classList.remove('loading', 'fallback'); el.classList.add('ready');
        const first = new km.LatLng(rf.list[0].coords.lat, rf.list[0].coords.lng);
        const map = new km.Map(el, { center: first, level: 7, draggable: true, scrollwheel: true, disableDoubleClickZoom: false });
        const path = [];
        rf.list.forEach((s, i) => {
          const pos = new km.LatLng(s.coords.lat, s.coords.lng); path.push(pos);
          const dc = dayColorForDate(d.parentId, s.date || '');
          if (typeof km.CustomOverlay === 'function') {
            const ov = new km.CustomOverlay({ position: pos, content: `<button type="button" class="d-route-pin" data-act="route-spot-focus" data-idx="${i}" data-date="${esc(s.date || '')}" style="--pin-c:${dc.color}" id="route-pin-${i}" aria-label="${s.no}번 ${esc(s.title)}">${s.no}</button>`, xAnchor: 0.5, yAnchor: 0.5, zIndex: 3, clickable: true });
            ov.setMap(map); routeOverlays.push(ov);
          } else if (typeof km.Marker === 'function') {
            const mk = new km.Marker({ position: pos, map });
            routeOverlays.push({ setMap: m => { try { mk.setMap(m); } catch (e) { } } });
          }
        });
        /* v69 — 같은 날짜(day) 안의 스팟끼리만 연결선 · 날짜가 바뀌면 선을 끊는다 */
        const rGroups = dayMapLineGroups(rf.list.map((s, i) => ({ date: s.date || '', coords: s.coords, idx: i })), d.day === 'all' ? 'all' : d.day);
        if (typeof km.Polyline === 'function') {
          rGroups.forEach(g => {
            const dc = dayColorForDate(d.parentId, g.date);
            const gPath = g.pts.map(p => new km.LatLng(p.coords.lat, p.coords.lng));
            const ln = new km.Polyline({ map, path: gPath, strokeWeight: 4, strokeColor: dc.color, strokeOpacity: 0.85, strokeStyle: 'solid' });
            routePolylines.push(ln);
          });
        }
        routeMap = map;
        if (typeof km.LatLngBounds === 'function' && path.length >= 2) {
          const bounds = new km.LatLngBounds(); path.forEach(p => bounds.extend(p));
          const fit = () => { try { map.setBounds(bounds); } catch (e) { } };
          fit();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { try { map.relayout(); } catch (e) { } fit(); });
          setTimeout(() => { try { map.relayout(); } catch (e) { } }, 160);
        } else { try { map.setCenter(first); } catch (e) { } }
        el.setAttribute('data-pins', String(rf.list.length));
        el.setAttribute('data-polyline', routePolylines.length ? '1' : '0');
        el.setAttribute('data-lines', String(routePolylines.length));
        el.setAttribute('data-line-days', rGroups.map(g => g.date).join('|'));
        el.setAttribute('data-crossday', '0');
        try { el.setAttribute('data-level', String(map.getLevel ? map.getLevel() : '')); } catch (e) { }
        if (km.event && typeof km.event.addListener === 'function') km.event.addListener(map, 'zoom_changed', () => { try { el.setAttribute('data-level', String(map.getLevel())); } catch (e) { } });
      } catch (e) { fail(); }
    };
    const kmNow = () => (window.kakao && window.kakao.maps);
    if (kmNow() && typeof kmNow().Map === 'function') { show(); return; }
    el.classList.add('loading'); el.textContent = '지도를 불러오는 중…';
    loadKakaoMaps().then(ok => { if (ok) show(); else fail(); }, fail);
  }

  /* ── 🎬 4. 여행 요약 포토카드 · 슬라이드쇼 ── */
  let summaryTimer = null, summaryCardSeq = 0;
  function stopSummaryTimer() { if (summaryTimer) { clearInterval(summaryTimer); summaryTimer = null; } }
  function summaryData(kind, id) {
    const parent = travelParent(kind, id); if (!parent) return null;
    const subs = (S.data.subs || []).filter(m => { const sp0 = subParse(m); return sp0.parentId === id && !isCandSub(sp0) && !isStaySub(sp0); }).map(m => ({ m, s: subParse(m) }))
      .sort((a, b) => tripSpotCmp(a.s, b.s));
    let places = [];
    if (kind === 'trip') {
      const t = tripParse(parent.rec);
      places = (S.data.places || []).filter(pl => { const st = tripLinkState(pl, id, t); return st === 'explicit' || st === 'auto'; });
    } else {
      places = (S.data.places || []).filter(pl => { const ds = String(pl.start_date || (pl.created_at ? dateKey(pl.created_at) : '')); return !!ds && ds >= parent.start && ds <= parent.end; });
    }
    places = places.slice().sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    const photos = [];
    const pushPhotos = (list, date, time, title, memo) => { for (const ph of (list || [])) photos.push({ id: ph.id, date: date || '', time: time || '', sortKey: `${date || ''} ${time || '00:00'}`, title: title || '', memo: memo || '' }); };
    if (kind === 'mem') pushPhotos(parent.rec.photos, parent.rec.start_date || parent.start, '', parent.title, memMemoText(parent.rec));
    for (const x of subs) pushPhotos(x.m.photos, x.s.date, x.s.time, x.s.title, x.s.memo);
    for (const pl of places) { const p = placeParse(pl); pushPhotos(pl.photos, pl.start_date || parent.start, '', pl.title, p.memo); }
    photos.sort((a, b) => String(a.sortKey).localeCompare(String(b.sortKey)));
    // v48 — 코스로 등록하면 같은 곳이 세부 기록과 맛집에 함께 생기므로, 카드 목록·장소 수에서는 같은 이름을 한 번만 센다
    const nrm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const subNames = new Set(subs.map(x => nrm(x.s.title)));
    const placesShown = places.filter(pl => !subNames.has(nrm(pl.title)));
    const daySections = parent.dates.map(dd => {
      const dayPlaces = placesShown.filter(pl => (pl.start_date || '') === dd.date).map(pl => {
        const p = placeParse(pl); const sum = placeRateSummary(pl.id);
        return { name: pl.title || '맛집', icon: placeCatIcon(p.cat), cat: placeCatLabel(p.cat), stars: (sum && sum.count) ? placeRateAvgLabel(sum) : '', memo: p.memo || '' };
      });
      const daySubs = subs.filter(x => x.s.date === dd.date).map(x => ({ name: x.s.title || '세부 기록', icon: subKindIcon(x.s.kind), time: x.s.time || '', place: x.s.place || '', memo: x.s.memo || '' }));
      return { day: dd.day, date: dd.date, places: dayPlaces, subs: daySubs };
    }).filter(d => d.places.length || d.subs.length);
    return { parent, days: parent.dates.length, spots: subs.length + placesShown.length, photoCount: photos.length, photos, places, subs: subs.map(x => x.s), daySections };
  }
  function openTripSummary(kind, id) {
    const parent = travelParent(kind, id);
    if (!parent) { toast('부모 여행을 찾을 수 없어요', true); return; }
    stopSummaryTimer();
    S.summaryDraft = { parentKind: parent.kind, parentId: parent.id, parentTitle: parent.title, parentIcon: parent.icon, tab: 'card', slide: 0, playing: false };
    S.modal = { type: 'trip-summary' };
    pushHist('modal:trip-summary');
    renderModal();
  }
  function tripSummaryModalHTML() {
    const d = S.summaryDraft; if (!d) return '';
    const sd = summaryData(d.parentKind, d.parentId); if (!sd) return '';
    const tab = d.tab === 'slides' ? 'slides' : 'card';
    const tabs = `<div class="d-viewtoggle d-sum-tabs" id="summary-tabs" role="group" aria-label="요약 보기 전환">
        <button type="button" class="${tab === 'card' ? 'on' : ''}" data-act="summary-tab" data-val="card" id="summary-tab-card" aria-pressed="${tab === 'card'}">🖼️ 포토카드</button>
        <button type="button" class="${tab === 'slides' ? 'on' : ''}" data-act="summary-tab" data-val="slides" id="summary-tab-slides" aria-pressed="${tab === 'slides'}">🎞️ 슬라이드쇼</button>
      </div>`;
    let body = '';
    if (tab === 'card') {
      body = `<div class="d-sum-cardwrap"><canvas id="summary-card-canvas" width="1080" height="1350" aria-label="${esc(sd.parent.title || '여행')} 요약 포토카드"></canvas></div>
        <div class="d-sum-actions">
          <button type="button" class="btn btn-primary" data-act="summary-save-png" id="summary-save-png-btn">💾 이미지 저장 (PNG)</button>
          <span class="d-sum-hint" id="summary-card-hint">${sd.days}일 · 장소 ${sd.spots}곳 · 사진 ${sd.photoCount}장을 카드 한 장에 담았어요</span>
        </div>`;
    } else if (!sd.photos.length) {
      body = `<div class="d-sum-slide-stage" id="summary-slide-stage"><div class="d-sum-slide-empty" id="summary-slide-empty">아직 슬라이드쇼로 볼 사진이 없어요.<br>기록·세부 기록·맛집에 사진을 추가하면 여기서 시간순으로 볼 수 있어요.</div></div>`;
    } else {
      const n = sd.photos.length;
      const idx = Math.max(0, Math.min(Number(d.slide) || 0, n - 1));
      const cur = sd.photos[idx];
      body = `<div class="d-sum-slide-stage" id="summary-slide-stage"><img data-photo="${esc(cur.id)}" alt="${esc(cur.title || '여행')} 사진 ${idx + 1}" id="summary-slide-img" decoding="async"></div>
        <div class="d-sum-slide-cap" id="summary-slide-caption">
          <div class="d-sum-cap-top"><span class="d-sum-cap-title" id="summary-slide-title">${esc(cur.title || '사진')}</span><span class="d-sum-cap-date" id="summary-slide-date">${esc([cur.date ? shortDate(cur.date) : '', cur.time].filter(Boolean).join(' '))}</span></div>
          <div class="d-sum-cap-memo" id="summary-slide-memo">${esc(cur.memo || '')}</div>
        </div>
        <div class="d-sum-slide-bar">
          <button type="button" class="btn" data-act="summary-slide-prev" id="summary-slide-prev-btn" aria-label="이전 사진">‹ 이전</button>
          <button type="button" class="btn d-sum-slide-play${d.playing ? ' on' : ''}" data-act="summary-play" id="summary-play-btn" aria-pressed="${!!d.playing}" aria-label="${d.playing ? '자동 재생 일시정지' : '자동 재생 (3초 간격)'}">${d.playing ? '⏸ 일시정지' : '▶ 자동 재생'}</button>
          <button type="button" class="btn" data-act="summary-slide-next" id="summary-slide-next-btn" aria-label="다음 사진">다음 ›</button>
          <span class="d-sum-slide-count" id="summary-slide-counter">${idx + 1} / ${n}</span>
        </div>`;
    }
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-summary-modal" id="trip-summary-modal" role="dialog" aria-modal="true" aria-labelledby="trip-summary-title">
      <div class="modal-head"><h3 class="modal-title" id="trip-summary-title">🎬 ${esc(d.parentIcon || '🧳')} ${esc(sd.parent.title || '여행')} 요약</h3><button type="button" class="icon-btn" data-act="summary-close" aria-label="닫기" id="trip-summary-close-x">✕</button></div>
      <div class="modal-body">
        ${tabs}
        ${body}
        <div class="modal-foot" style="margin-top:14px">
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="summary-close" id="trip-summary-close-btn">닫기</button>
        </div>
      </div>
    </div></div>`;
  }
  function ensureSummaryTimer() {
    stopSummaryTimer();
    const d = S.summaryDraft;
    if (!d || !d.playing || d.tab !== 'slides' || !S.modal || S.modal.type !== 'trip-summary') return;
    summaryTimer = setInterval(() => {
      const cur = S.summaryDraft;
      if (!cur || !cur.playing || cur.tab !== 'slides' || !S.modal || S.modal.type !== 'trip-summary') { stopSummaryTimer(); return; }
      const sd = summaryData(cur.parentKind, cur.parentId); if (!sd || !sd.photos.length) { stopSummaryTimer(); return; }
      cur.slide = ((Number(cur.slide) || 0) + 1) % sd.photos.length;
      renderModalKeepScroll();
    }, 3000);
  }
  function summarySlideStep(delta) {
    const d = S.summaryDraft; if (!d) return;
    const sd = summaryData(d.parentKind, d.parentId); if (!sd || !sd.photos.length) return;
    const n = sd.photos.length;
    d.slide = ((Math.max(0, Math.min(Number(d.slide) || 0, n - 1))) + delta + n) % n;
    renderModalKeepScroll();
  }
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath(); ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr); ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr); ctx.arcTo(x, y, x + w, y, rr); ctx.closePath();
  }
  function drawCoverImage(ctx, img, x, y, w, h, r) {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height; if (!iw || !ih) return false;
    ctx.save(); roundRectPath(ctx, x, y, w, h, r); ctx.clip();
    const sc = Math.max(w / iw, h / ih); const dw = iw * sc, dh = ih * sc;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); ctx.restore(); return true;
  }
  function cWrapLines(ctx, text, maxW) {
    const out = []; let line = '';
    for (const ch of String(text || '')) {
      if (ch === '\n') { out.push(line); line = ''; continue; }
      const t = line + ch;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = ch; } else line = t;
    }
    if (line) out.push(line);
    return out;
  }
  function drawSummaryCard(c, sd, imgs, dark) {
    const W = 1080, H = 1350, ctx = c.getContext('2d');
    const FONT = '"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif';
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#f06a85'); g.addColorStop(.55, '#ff9c7a'); g.addColorStop(1, '#ffd0b8');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.arc(W - 110, 80, 220, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(50, H - 30, 170, 0, Math.PI * 2); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff'; ctx.font = `800 30px ${FONT}`;
    ctx.fillText('우리, 기록 · 여행 요약', 72, 96);
    ctx.font = `800 68px ${FONT}`;
    const titleLines = cWrapLines(ctx, sd.parent.title || '여행', W - 144).slice(0, 2);
    let ty = 190;
    for (const ln of titleLines) { ctx.fillText(ln, 72, ty); ty += 78; }
    let period = '';
    if (TRIP_YMD_RE.test(sd.parent.start)) {
      const strip = s => fullDateLabel(s).replace(/\s\([^)]+\)$/, '');
      period = (sd.parent.end && sd.parent.end > sd.parent.start) ? `${strip(sd.parent.start)} ~ ${strip(sd.parent.end)}` : strip(sd.parent.start);
    }
    ctx.font = `700 30px ${FONT}`; ctx.fillStyle = 'rgba(255,255,255,.95)';
    if (period) ctx.fillText(period, 72, Math.min(ty - 14, 330));
    const px = 56, py = 356, pw = W - 112, ph = H - py - 52;
    ctx.fillStyle = dark ? 'rgba(22,29,38,.95)' : 'rgba(255,255,255,.95)';
    roundRectPath(ctx, px, py, pw, ph, 44); ctx.fill();
    const ink = dark ? '#e6edf3' : '#191f28', subInk = dark ? '#a9b6c4' : '#6b7684', roseInk = dark ? '#ff9aae' : '#e84764';
    const cx = px + 32, cw = pw - 64;
    let cy = py + 36;
    if (imgs.length) {
      if (imgs.length === 1) { drawCoverImage(ctx, imgs[0], cx, cy, cw, 300, 26); cy += 324; }
      else if (imgs.length === 2) { const half = (cw - 16) / 2; drawCoverImage(ctx, imgs[0], cx, cy, half, 260, 22); drawCoverImage(ctx, imgs[1], cx + half + 16, cy, half, 260, 22); cy += 284; }
      else { const big = 620, small = cw - big - 16; drawCoverImage(ctx, imgs[0], cx, cy, big, 300, 24); drawCoverImage(ctx, imgs[1], cx + big + 16, cy, small, 142, 18); drawCoverImage(ctx, imgs[2], cx + big + 16, cy + 158, small, 142, 18); cy += 324; }
    } else {
      const gr = ctx.createLinearGradient(cx, cy, cx + cw, cy + 230);
      gr.addColorStop(0, '#ffd1da'); gr.addColorStop(1, '#ffe6d3');
      ctx.fillStyle = gr; roundRectPath(ctx, cx, cy, cw, 230, 24); ctx.fill();
      ctx.fillStyle = roseInk; ctx.font = `800 84px ${FONT}`; ctx.textAlign = 'center';
      ctx.fillText('🧳', cx + cw / 2, cy + 146); ctx.textAlign = 'left'; cy += 258;
    }
    ctx.fillStyle = ink; ctx.font = `800 34px ${FONT}`;
    ctx.fillText(`${sd.days}일 · 장소 ${sd.spots}곳 · 사진 ${sd.photoCount}장`, cx, cy + 44); cy += 88;
    ctx.strokeStyle = dark ? '#2a3542' : '#eef0f3'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + cw, cy); ctx.stroke(); cy += 26;
    const maxY = py + ph - 34;
    let truncated = false;
    for (const sec of sd.daySections) {
      if (cy + 50 > maxY) { truncated = true; break; }
      ctx.fillStyle = roseInk; ctx.font = `800 30px ${FONT}`;
      const dayDate = TRIP_YMD_RE.test(sec.date) ? ` · ${shortDate(sec.date)}` : '';
      ctx.fillText(`Day ${sec.day}${dayDate}`, cx, cy + 30); cy += 46;
      const rowLine = (text) => {
        if (cy + 40 > maxY) { truncated = true; return false; }
        ctx.fillStyle = ink; ctx.font = `700 28px ${FONT}`;
        ctx.fillText(cWrapLines(ctx, text, cw - 12)[0] + (cWrapLines(ctx, text, cw - 12).length > 1 ? '…' : ''), cx + 6, cy + 30);
        cy += 40; return true;
      };
      for (const pl of sec.places) { if (!rowLine(`${pl.icon} ${pl.name}${pl.stars ? '  ' + pl.stars : ''}`)) break; }
      if (truncated) break;
      for (const sb of sec.subs) { if (!rowLine(`${sb.icon} ${sb.time ? sb.time + ' ' : ''}${sb.name}`)) break; }
      if (truncated) break;
      cy += 8;
    }
    if (!sd.daySections.length) { ctx.fillStyle = subInk; ctx.font = `700 28px ${FONT}`; ctx.fillText('아직 이 여행에 연결된 장소·기록이 없어요', cx, cy + 30); }
    if (truncated) { ctx.fillStyle = subInk; ctx.font = `700 26px ${FONT}`; ctx.fillText('… 그 외 더 많은 기록', cx, Math.min(maxY + 20, cy + 30)); }
    ctx.fillStyle = 'rgba(255,255,255,.94)'; ctx.font = `800 26px ${FONT}`; ctx.textAlign = 'right';
    ctx.fillText('우리, 기록 💑', W - 56, H - 20); ctx.textAlign = 'left';
  }
  async function mountSummaryCard() {
    const d = S.summaryDraft; if (!d || !S.modal || S.modal.type !== 'trip-summary' || d.tab === 'slides') return;
    const c = document.getElementById('summary-card-canvas'); if (!c) return;
    const sd = summaryData(d.parentKind, d.parentId); if (!sd) return;
    const seq = ++summaryCardSeq;
    const imgs = [];
    for (const ph of sd.photos.slice(0, 3)) {
      try {
        const url = await photoUrl(ph.id, false);
        const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('img')); i.src = url; });
        imgs.push(im);
      } catch (e) { }
    }
    if (seq !== summaryCardSeq || !S.modal || S.modal.type !== 'trip-summary' || !S.summaryDraft || S.summaryDraft.tab === 'slides') return;
    try {
      drawSummaryCard(c, sd, imgs, themeResolved() === 'dark');
      c.dataset.ready = '1'; c.dataset.photos = String(imgs.length);
    } catch (e) { }
  }
  function saveSummaryCardPng() {
    const c = document.getElementById('summary-card-canvas'); if (!c) return;
    try {
      const url = c.toDataURL('image/png');
      const a = document.createElement('a'); a.href = url; a.download = `우리-기록-여행-요약-${todayKST()}.png`; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      toast('포토카드를 PNG 이미지로 저장했어요');
    } catch (e) { toast('이미지를 저장하지 못했어요', true); }
  }

  /* ═══════════════ 📤 v61 — 공유하기 (링크 복사 · 이미지 카드 저장) · ?open={id} 딥링크 ═══════════════
     · 링크: https://.../our-log/?open={id} — 공유 비밀번호 로그인 후 앱이 열리면 그 상세 모달을 자동으로 연다.
     · 이미지: v48 summaryCard 캔버스 유틸 패턴을 그대로 재사용해 1080×1350 PNG 카드를 그린다.
     · 사진은 RPC 로 받은 Blob URL(같은 출처)이라 canvas 가 오염되지 않는다(CORS 안전). 실패하면 아이콘 패널로 폴백. */
  function shareLinkFor(id) {
    return location.origin + location.pathname + '?open=' + encodeURIComponent(String(id || ''));
  }
  function shareModelOf(kind, id) {
    if (kind === 'place') {
      const m = (S.data.places || []).find(x => x.id === id); if (!m) return null;
      const p = placeParse(m);
      const rs = placeRateSummary(id);
      const badges = [placeCatLabel(p.cat), p.status === 'want' ? '가볼 곳' : '다녀옴'];
      if (rs.count) badges.push(`평균 ★${rs.avg.toFixed(1)} (${rs.count}명)`);
      else if (p.rating) badges.push(`${starsText(p.rating)} ${p.rating}`);
      if (p.revisit) badges.push(PLACE_REVISIT[p.revisit]);
      return {
        kind: 'place', kindLabel: '맛집 기록', icon: placeCatIcon(p.cat), title: m.title || '맛집 기록',
        date: m.start_date ? fullDateLabel(m.start_date) : (m.created_at ? fullDateLabel(dateKey(m.created_at)) : ''),
        region: p.address || placeRegionText(p),
        memo: placeMemoText(m, p),
        badges: badges.filter(Boolean),
        photoId: ((m.photos || [])[0] || {}).id || null,
      };
    }
    if (kind === 'trip') {
      const m = (S.data.trips || []).find(x => x.id === id); if (!m) return null;
      const t = tripParse(m);
      const dd = tripDDayInfo(t, todayKST());
      const nights = (t.start && t.end && t.end > t.start) ? diffDaysDs(t.end, t.start) : 0;
      const pg = tripProgress(t);
      const badges = [dd.text, nights > 0 ? `${nights}박 ${nights + 1}일` : (t.start ? `${tripDayCount(t)}일` : '')].filter(Boolean);
      if (pg.total) badges.push(`준비물 ${pg.done}/${pg.total}`);
      return {
        kind: 'trip', kindLabel: '여행', icon: '🧳', title: m.title || '여행', date: tripRangeText(t), region: t.region,
        memo: t.note, badges, photoId: tripCoverPhotoId(m, t) || null,
      };
    }
    const m = (S.data.memories || []).find(x => x.id === id); if (!m) return null;
    const isTravel = isTravelMemory(m);
    const badges = [];
    if (isTravel) badges.push('여행 기록');
    if (memTagBadgeAllowed(m)) badges.push(String(m.tag || '').trim());
    badges.push(`♥ ${heartsFor(m.id).length}`);
    return {
      kind: 'mem', kindLabel: '기록', icon: isTravel ? '🧳' : tagEmoji(m.tag), title: m.title || '기록',
      date: rangeLabel(m), region: regionLine(m), memo: memMemoText(m), badges: badges.filter(Boolean),
      photoId: ((m.photos || [])[0] || {}).id || null,
    };
  }
  function drawShareCard(c, sd, img, dark) {
    const W = 1080, H = 1350, ctx = c.getContext('2d');
    const FONT = '"Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",sans-serif';
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#f06a85'); g.addColorStop(.55, '#ff9c7a'); g.addColorStop(1, '#ffd0b8');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.arc(W - 110, 80, 220, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(50, H - 30, 170, 0, Math.PI * 2); ctx.fill();
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff'; ctx.font = `800 30px ${FONT}`;
    ctx.fillText(`우리, 기록 · ${sd.kindLabel}`, 72, 96);
    ctx.font = `800 68px ${FONT}`;
    const titleLines = cWrapLines(ctx, sd.title || sd.kindLabel, W - 144).slice(0, 2);
    let ty = 190;
    for (const ln of titleLines) { ctx.fillText(ln, 72, ty); ty += 78; }
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.font = `700 30px ${FONT}`;
    const metaBits = [sd.date, sd.region].filter(Boolean);
    let my = Math.min(ty + 4, 340);
    for (const ln of (metaBits.length ? cWrapLines(ctx, metaBits.join(' · '), W - 144).slice(0, 2) : [])) { ctx.fillText(ln, 72, my); my += 40; }
    const px = 56, py = Math.max(352, Math.min(my + 18, 420)), pw = W - 112, ph = H - py - 52;
    ctx.fillStyle = dark ? 'rgba(22,29,38,.95)' : 'rgba(255,255,255,.95)';
    roundRectPath(ctx, px, py, pw, ph, 44); ctx.fill();
    const ink = dark ? '#e6edf3' : '#191f28', subInk = dark ? '#a9b6c4' : '#6b7684', roseInk = dark ? '#ff9aae' : '#e84764';
    const cx = px + 32, cw = pw - 64;
    let cy = py + 34;
    if (img) { drawCoverImage(ctx, img, cx, cy, cw, 420, 26); cy += 444; }
    else {
      const gr = ctx.createLinearGradient(cx, cy, cx + cw, cy + 300);
      gr.addColorStop(0, '#ffd1da'); gr.addColorStop(1, '#ffe6d3');
      ctx.fillStyle = gr; roundRectPath(ctx, cx, cy, cw, 300, 26); ctx.fill();
      ctx.fillStyle = roseInk; ctx.font = `800 110px ${FONT}`; ctx.textAlign = 'center';
      ctx.fillText(sd.icon || '💝', cx + cw / 2, cy + 188); ctx.textAlign = 'left'; cy += 330;
    }
    let bx = cx, by = cy + 6;
    ctx.font = `800 27px ${FONT}`;
    for (const b of (sd.badges || []).slice(0, 6)) {
      const tw = ctx.measureText(b).width;
      const w = Math.min(cw, tw + 34);
      if (bx + w > cx + cw + 1) { bx = cx; by += 54; }
      ctx.fillStyle = dark ? '#3a2630' : '#ffeef2';
      roundRectPath(ctx, bx, by, w, 44, 14); ctx.fill();
      ctx.fillStyle = roseInk; ctx.fillText(tw > w - 20 ? cWrapLines(ctx, b, w - 20)[0] + '…' : b, bx + 14, by + 31);
      bx += w + 10;
    }
    cy = by + 64;
    ctx.fillStyle = ink; ctx.font = `600 30px ${FONT}`;
    const memoLines = cWrapLines(ctx, sd.memo || '', cw);
    const maxY = py + ph - 40;
    let shown = 0;
    for (const ln of memoLines) {
      if (cy + 24 > maxY) break;
      ctx.fillText(ln, cx, cy + 30); cy += 44; shown++;
    }
    if (shown < memoLines.length) {
      ctx.fillStyle = subInk; ctx.font = `700 26px ${FONT}`;
      ctx.fillText('…', cx, Math.min(cy + 28, maxY));
    }
    if (!sd.memo) { ctx.fillStyle = subInk; ctx.font = `700 28px ${FONT}`; ctx.fillText('우리, 기록에 남긴 순간', cx, cy + 30); }
    ctx.fillStyle = 'rgba(255,255,255,.94)'; ctx.font = `800 26px ${FONT}`; ctx.textAlign = 'right';
    ctx.fillText('우리, 기록 💑', W - 56, H - 20); ctx.textAlign = 'left';
  }
  let shareCardSeq = 0;
  async function mountShareCard() {
    if (!S.modal || S.modal.type !== 'share' || !S.shareDraft) return;
    const c = document.getElementById('share-card-canvas'); if (!c) return;
    const sd = shareModelOf(S.shareDraft.kind, S.shareDraft.id); if (!sd) return;
    const seq = ++shareCardSeq;
    let img = null;
    if (sd.photoId) {
      try {
        const url = await photoUrl(sd.photoId, false);
        img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('img')); i.src = url; });
      } catch (e) { img = null; }
    }
    if (seq !== shareCardSeq || !S.modal || S.modal.type !== 'share' || !S.shareDraft) return;
    try { drawShareCard(c, sd, img, themeResolved() === 'dark'); c.dataset.ready = '1'; c.dataset.photo = img ? '1' : '0'; } catch (e) { }
  }
  function shareSavePng() {
    const d = S.shareDraft; if (!d) return;
    const c = document.getElementById('share-card-canvas');
    if (!c) { toast('이미지를 만들지 못했어요', true); return; }
    try {
      const sd = shareModelOf(d.kind, d.id);
      const url = c.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url; a.download = `우리-기록-${(sd && sd.kindLabel ? sd.kindLabel.replace(/\s+/g, '') : '공유')}-${todayKST()}.png`; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      toast('공유 카드를 이미지로 저장했어요');
    } catch (e) { toast('이미지를 저장하지 못했어요', true); }
  }
  function shareModalHTML() {
    const d = S.shareDraft; if (!d) return '';
    const sd = shareModelOf(d.kind, d.id); if (!sd) return '';
    const url = shareLinkFor(d.id);
    const sub = [sd.date, sd.region].filter(Boolean).join(' · ');
    return `<div class="modal-backdrop d-share-backdrop" data-act="modal-backdrop"><div class="modal d-share-modal" id="share-modal" role="dialog" aria-modal="true" aria-labelledby="share-modal-title">
      <div class="modal-head"><h3 class="modal-title" id="share-modal-title">📤 공유하기</h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="share-close-x">✕</button></div>
      <div class="modal-body">
        <div class="d-share-head">
          <span class="d-share-ico" aria-hidden="true">${esc(sd.icon || '💝')}</span>
          <div class="d-share-meta"><b id="share-target-title">${esc(sd.title)}</b><small id="share-target-sub">${esc(sub)}</small></div>
        </div>
        <div class="d-share-preview"><canvas id="share-card-canvas" width="1080" height="1350" aria-label="${esc(sd.title)} 공유 카드 미리보기"></canvas></div>
        <div class="d-share-opts">
          <button type="button" class="d-share-opt" data-act="share-copy-link" id="share-copy-link-btn"><span class="d-share-opt-ico" aria-hidden="true">🔗</span><span class="d-share-opt-txt"><b>링크 복사</b><small>이 기록이 바로 열리는 주소를 복사해요</small></span></button>
          <button type="button" class="d-share-opt" data-act="share-save-image" id="share-save-image-btn"><span class="d-share-opt-ico" aria-hidden="true">🖼️</span><span class="d-share-opt-txt"><b>이미지로 저장</b><small>예쁜 카드 한 장을 PNG로 저장해요</small></span></button>
        </div>
        <div class="d-share-url" id="share-url-text">${esc(url)}</div>
        <p class="d-share-note">🔒 링크는 공유 비밀번호로 로그인한 뒤에만 열려요.</p>
        <div class="modal-foot"><span class="spacer"></span><button type="button" class="btn" data-act="modal-close" id="share-close-btn">닫기</button></div>
      </div>
    </div></div>`;
  }
  function openShareSheet(kind, id) {
    if (!id) return;
    const k = (kind === 'place' || kind === 'trip') ? kind : 'mem';
    const back = (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view'))
      ? Object.assign({}, S.modal, { zoom: false }) : null;
    dvMenuClose();
    S.shareDraft = { kind: k, id, back };
    S.modal = { type: 'share' };
    pushHist('modal:share');
    renderModal();
  }
  /* ── 🔗 ?open={id} / #open={id} 딥링크 — 로그인 후 그 상세 모달을 열고 주소 파라미터를 정리 ── */
  let pendingOpenId = '';
  function readOpenParam() {
    try {
      const u = new URL(location.href);
      let id = u.searchParams.get('open') || '';
      if (!id && u.hash) { const m = /^#open=(.+)$/.exec(u.hash); if (m) id = decodeURIComponent(m[1]); }
      return String(id || '').trim();
    } catch (e) { return ''; }
  }
  function clearOpenParam() {
    try {
      const u = new URL(location.href);
      let changed = false;
      if (u.searchParams.has('open')) { u.searchParams.delete('open'); changed = true; }
      if (/^#open=/.test(u.hash)) { u.hash = ''; changed = true; }
      if (!changed) return;
      const qs = u.searchParams.toString();
      history.replaceState(history.state, '', u.pathname + (qs ? '?' + qs : '') + u.hash);
    } catch (e) { }
  }
  function openDeepLink(id) {
    if (!id) return false;
    if ((S.data.memories || []).some(x => x.id === id)) {
      S.memView = 'timeline'; S.tripSub = 'trip';
      S.modal = { type: 'mem-view', id, photoIdx: 0, zoom: false };
      histLastKey = ''; pushHist('modal:view'); render(); return true;
    }
    if ((S.data.places || []).some(x => x.id === id)) {
      S.memView = 'timeline'; S.tlType = '맛집'; S.tripSub = 'trip';
      S.modal = { type: 'place-view', id, photoIdx: 0, zoom: false };
      histLastKey = ''; pushHist('modal:place-view'); render(); return true;
    }
    if ((S.data.trips || []).some(x => x.id === id)) {
      S.memView = 'trip'; S.tripSub = 'trip';
      S.modal = { type: 'trip-view', id };
      histLastKey = ''; pushHist('modal:trip-view'); render(); return true;
    }
    return false;
  }
  function tryConsumeOpenParam() {
    if (!pendingOpenId || !S.token) return;
    if (!S.activeUserKey) return; // ‘누구로 기록할까요?’ 선택을 마친 뒤에 연다
    const id = pendingOpenId; pendingOpenId = '';
    const ok = openDeepLink(id);
    clearOpenParam();
    if (!ok) toast('공유된 기록을 찾을 수 없어요', true);
  }

  /* ═══════════════ 디데이 · 기념일 모달 ═══════════════ */
  function ddayEditModalHTML() {
    const d = S.ddayDraft;
    if (!d) return '';
    const isNew = !d.id;
    const isMain = d.repeat === DD_MAIN;
    const existingMain = mainDday();
    const swappingMain = isMain && existingMain && existingMain.id !== d.id;
    const repOpts = [
      { v: DD_ANNUAL, t: '매년 반복', s: '생일 · 주년처럼 해마다' },
      { v: DD_ONCE, t: '한 번만', s: '여행 · 약속처럼 한 번뿐인 날' },
      { v: DD_MAIN, t: '대표 커플 시작일', s: 'D+1 기준 · 100일·주년 자동' },
    ];
    const dateLabel = isMain ? '처음 만난 날 (시작일)' : d.repeat === DD_ANNUAL ? '기준 날짜 (월·일이 매년 반복돼요)' : '날짜';
    const hint = isMain
      ? '오늘이 시작일이면 D+1(1일째)로 세요. 100일 단위·주년 마일스톤이 자동으로 계산돼요.'
      : d.repeat === DD_ANNUAL ? '해마다 같은 월·일에 D-N 배지가 다시 계산돼요.' : '한 번뿐인 날은 지나면 D+N으로 표시돼요.';
    const modalTitle = isMain ? '💕 대표 디데이' : isNew ? '🎉 기념일 추가' : '🎉 기념일 수정';
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal" id="dday-edit-modal" role="dialog" aria-label="${modalTitle}">
      <div class="modal-head"><h3 class="modal-title">${modalTitle}</h3><button class="icon-btn" data-act="modal-close" aria-label="닫기" ${d.busy ? 'disabled' : ''}>✕</button></div>
      <div class="modal-body">
        <div class="field"><label for="dd-title">제목</label><input class="input" id="dd-title" data-dd="title" maxlength="60" placeholder="예: 교영이 생일 · 강화도 여행" value="${esc(d.title)}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field"><label for="dd-date">${dateLabel}</label><input class="input" id="dd-date" type="date" data-dd="start_date" value="${esc(d.start_date || '')}" ${d.busy ? 'disabled' : ''}></div>
        <div class="field"><label>반복</label>
          <div class="d-rep-opts" role="group" aria-label="반복 옵션">
            ${repOpts.map(o => `<button type="button" class="d-rep-opt${d.repeat === o.v ? ' on' : ''}" data-act="dday-rep" data-val="${o.v}" id="dd-rep-${o.v.split(':')[1]}" aria-pressed="${d.repeat === o.v}" ${d.busy ? 'disabled' : ''}><b>${o.t}</b><small>${o.s}</small></button>`).join('')}
          </div>
        </div>
        <div class="d-hint" id="dd-hint">${hint}</div>
        ${swappingMain ? `<div class="d-hint d-hint-warn" id="dd-swap-hint">이미 대표 시작일이 있어요. 저장하면 기존 대표 시작일이 이 내용으로 바뀌어요.</div>` : ''}
        <div class="field" style="margin-top:14px"><label for="dd-memo">메모 <span style="font-weight:600;color:var(--muted)">(선택)</span></label><textarea class="input" id="dd-memo" data-dd="memo" rows="3" maxlength="500" placeholder="예: 강화 877 스테이에서 1박" ${d.busy ? 'disabled' : ''}>${esc(d.memo)}</textarea></div>
        <div class="modal-foot">
          ${!isNew ? `<button class="btn btn-danger" data-act="dday-delete" data-id="${d.id}" id="dd-delete-btn" ${d.busy ? 'disabled' : ''}>삭제</button><span class="spacer"></span>` : ''}
          <button class="btn" data-act="modal-close" ${d.busy ? 'disabled' : ''}>취소</button>
          <button class="btn btn-primary" data-act="dday-save" id="dd-save-btn" ${d.busy ? 'disabled' : ''}>${d.busy ? '저장 중…' : isNew ? '추가' : '저장'}</button>
        </div>
      </div>
    </div></div>`;
  }

  function openDdayDraft(d) {
    S.ddayDraft = d;
    S.modal = { type: 'dday-edit' };
    pushHist('modal:dday');
    renderModal();
    // v37: 모달 오픈 시 자동 제목 포커스(키보드 자동 팝업) 제거
  }

  function openDdayEdit(id) {
    const m = id ? S.data.ddays.find(x => x.id === id) : null;
    if (id && !m) return;
    openDdayDraft({
      id: m ? m.id : null,
      title: m ? (m.title || '') : '',
      start_date: m ? (m.start_date || todayKST()) : todayKST(),
      repeat: m ? ddayRepeat(m) : DD_ANNUAL,
      memo: m ? (m.memo || '') : '',
      busy: false,
    });
  }

  function openMainEdit() {
    const m = mainDday();
    openDdayDraft({
      id: m ? m.id : null,
      title: m ? (m.title || '처음 만난 날') : '처음 만난 날',
      start_date: m ? (m.start_date || todayKST()) : todayKST(),
      repeat: DD_MAIN,
      memo: m ? (m.memo || '') : '',
      busy: false,
    });
  }

  async function saveDdayDraft() {
    const d = S.ddayDraft; if (!d || d.busy) return;
    const title = String(d.title || '').trim();
    if (!title) { toast('제목을 입력해 주세요', true); const el = $('#dd-title'); if (el) el.focus(); return; }
    if (!d.start_date) { toast('날짜를 선택해 주세요', true); return; }
    if (d.repeat === DD_MAIN && d.start_date > todayKST()) { toast('대표 시작일은 오늘까지의 날짜로 정해 주세요', true); return; }
    d.busy = true; renderModal();
    const wasNew = !d.id;
    try {
      const existingMain = mainDday();
      let targetId = d.id || null;
      let removeId = null;
      if (d.repeat === DD_MAIN && existingMain && existingMain.id !== targetId) {
        targetId = existingMain.id;
        if (d.id) removeId = d.id;   // 직접 추가했던 기념일을 대표 시작일로 전환 → 그 레코드는 정리
      }
      const payload = {
        title,
        start_date: d.start_date,
        end_date: null,
        location: d.repeat,
        tag: DD_TAG,
        author_label: null,
        memo: String(d.memo || '').trim() || null,
        sido: null,
        sigungu: null,
      };
      if (targetId) payload.id = targetId;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'title' ? '제목을 확인해 주세요' : r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '기념일을 저장하지 못했어요');
      if (removeId) await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: removeId });
      d.busy = false;
      S.modal = null; S.ddayDraft = null; histLastKey = '';
      await loadData();
      keepScrollRender();
      toast(d.repeat === DD_MAIN ? '대표 디데이를 저장했어요' : wasNew ? '기념일을 추가했어요' : '기념일을 수정했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.ddayDraft === d) render();
      toast(e && e.message ? e.message : '저장하지 못했어요', true);
    }
  }

  async function deleteDday(id) {
    if (!id) return;
    const m = S.data.ddays.find(x => x.id === id);
    const isMain = !!m && ddayRepeat(m) === DD_MAIN;
    const msg = isMain ? '대표 디데이를 삭제할까요?\n100일·주년 마일스톤도 함께 사라져요.' : '이 기념일을 삭제할까요?';
    if (!confirm(msg)) return;
    const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
    if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('기념일을 삭제하지 못했어요');
    S.modal = null; S.ddayDraft = null; histLastKey = '';
    await loadData();
    keepScrollRender();
    toast(isMain ? '대표 디데이를 삭제했어요' : '기념일을 삭제했어요');
  }

  /* ═══════════════ memory draft ═══════════════ */
  function openMemoryEdit(memId, opts) {
    const mem = memId ? S.data.memories.find(m => m.id === memId) : null;
    const o = opts || {};
    const prevModal = S.modal;
    const mm = mem ? memMemoParts(mem.memo) : { memo: '', tripId: '', tripEx: [], pin: false, placeAddr: '', cat: '', rating: 0, review: '', revisit: '', time: '' };
    const mco = mem ? placeRecordCoords(mem) : null;
    if (!o.quick) S.quickDraft = null; // v52 — 일반 경로로 열면 ⚡ 배너·전환 상태 초기화
    const mx = mem ? memExtra(mem) : { cat: '일상', rating: 0, review: '', revisit: '', time: '' };
    const stdV = ['일상', '맛집', '카페', '여행'];
    const isCustomCat = !stdV.includes(mx.cat);
    const d = {
      id: mem ? mem.id : null,
      title: mem ? mem.title : (o.title || ''),
      start_date: mem ? (mem.start_date || todayKST()) : (o.start_date || todayKST()),
      end_date: mem ? (mem.end_date || '') : (o.end_date || ''),
      sido: mem ? (mem.sido || '') : (o.sido || ''),
      sigungu: mem ? (mem.sigungu || '') : (o.sigungu || ''),
      location: mem ? (mem.location || '') : (o.location || ''),
      placeAddr: mem ? (mm.placeAddr || '') : (o.placeAddr || ''), // v52 — 장소 선택 주소(옵셔널 봉투 키)
      lat: mco ? mco.lat : null, lng: mco ? mco.lng : null,        // v52 — 장소 선택 좌표(기존 lat·lng 컬럼)
      tag: mem ? (mem.tag || '') : '',
      author_label: (mem && mem.author_label) || currentAuthor(),
      memo: mem ? mm.memo : (o.memo || ''),
      /* v67 — 통합 기록 공통 키: 유형(cat) · 별점 · 한줄평 · 재방문 · 시간 · 상세 펼침 여부 */
      cat: isCustomCat ? mx.cat : (mx.cat || '일상'),
      catCustomOpen: isCustomCat,
      catCustom: isCustomCat ? mx.cat : '',
      rating: mx.rating || 0,
      review: mx.review || '',
      revisit: mx.revisit || '',
      time: mx.time || '',
      advOpen: !!mem, // 새 기록은 빠른 기록(간단)부터 · 기존 기록 수정은 상세 펼침으로 값 노출
      tripId: mem ? mm.tripId : (o.tripId || ''), // v46: 여행 연결(선택)
      tripEx: mem ? mm.tripEx.slice() : [],
      pin: mem ? !!mm.pin : false, // v50 — ⭐ 즐겨찾기 고정(보존)
      fromTripId: o.fromTripId || null, // v46: 여행 상세에서 연 새 기록이면 저장·취소 후 그 여행으로 복귀
      wishId: mem ? null : (o.wishId || null),
      existingPhotos: mem ? (mem.photos || []).slice() : [],
      removedPhotoIds: new Set(),
      newPhotos: [],
      busy: false, compressing: false, progress: '',
      photoNotice: mem ? null : (o.photoNotice || null),
      geoNotice: mem ? null : (o.geoNotice || null),
      locating: false,
    };
    S.draft = d;
    // v47 — 수정 폼을 닫을 때 돌아갈 상세: 기존 기록이면 그 기록 상세(mem-view · 출처 유지), 여행 상세에서 연 새 기록이면 그 여행 상세
    S.memBack = mem
      ? ((prevModal && prevModal.type === 'mem-view' && prevModal.id === mem.id)
        ? { type: 'mem-view', id: mem.id, photoIdx: 0, zoom: false, from: prevModal.from || '', tripId: prevModal.tripId || null }
        : { type: 'mem-view', id: mem.id, photoIdx: 0, zoom: false })
      : (o.fromTripId ? { type: 'trip-view', id: o.fromTripId } : null);
    ppReset('mem'); // v52 — 공용 장소 검색 상태 초기화
    S.modal = { type: 'mem-edit' };
    pushHist('modal:edit');
    renderModal();
    // v37: 모달이 열린 직후 제목 자동 포커스(키보드 자동 팝업) 제거
  }

  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('read')); };
      img.src = url;
    });
  }

  function drawToJpeg(img, maxW, quality) {
    const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
    if (!sw || !sh) return Promise.resolve(null);
    const scale = Math.min(1, maxW / sw);
    const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return new Promise(resolve => c.toBlob(b => resolve(b ? { blob: b, width: w, height: h } : null), 'image/jpeg', quality));
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => { const s = String(fr.result || ''); const i = s.indexOf(','); resolve(i >= 0 ? s.slice(i + 1) : s); };
      fr.onerror = () => reject(new Error('read'));
      fr.readAsDataURL(blob);
    });
  }

  async function addPhotoFiles(files, draftTarget) {
    const d = draftTarget || S.draft; if (!d || d.busy) return;
    const list = Array.from(files || []);
    if (!list.length) return;
    // v45: 일반 기록 초안(S.draft)과 맛집 초안(S.placeDraft) 모두 같은 압축·미리보기 파이프라인을 쓴다
    const redraw = () => ((S.placeDraft === d || S.subDraft === d || S.tripDraft === d || S.tripPhotoDraft === d) ? renderModalKeepScroll() : renderModal());
    // v52 — mem-edit · place-edit · sub-edit 에서 사진 업로드 시 EXIF GPS 를 읽어 근처 장소 추천을 준비한다(자동 입력 금지 · 탭할 때만)
    const exifForm = (S.draft === d) ? 'mem' : (S.placeDraft === d) ? 'place' : (S.subDraft === d) ? 'sub' : '';
    d.compressing = true; redraw();
    let failed = 0;
    for (const file of list) {
      if (!file) continue;
      const typeOk = /^image\//.test(file.type || '') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || '');
      if (!typeOk) { failed++; continue; }
      let loaded = null;
      try { loaded = await loadImageFile(file); } catch (e) { failed++; continue; }
      try {
        const full = await drawToJpeg(loaded.img, MAX_W, Q_FULL);
        const thumb = await drawToJpeg(loaded.img, THUMB_W, Q_THUMB) || full;
        if (!full || !full.blob || full.blob.size < 32) { failed++; continue; }
        const [base64, thumbBase64] = await Promise.all([blobToBase64(full.blob), blobToBase64(thumb.blob)]);
        d.newPhotos.push({
          name: file.name, width: full.width, height: full.height, bytes: full.blob.size,
          base64, thumbBase64,
          url: URL.createObjectURL(full.blob), thumbUrl: URL.createObjectURL(thumb.blob),
        });
      } catch (e) { failed++; }
      finally { if (loaded) URL.revokeObjectURL(loaded.url); }
    }
    let exifGps = null;
    if (exifForm) {
      for (const file of list) {
        if (!file) continue;
        let ex = null; try { ex = await readExifFromFile(file); } catch (e) { ex = null; }
        if (ex && ex.lat != null && ex.lng != null && ppCoordsValid(ex.lat, ex.lng)) { exifGps = { lat: Number(ex.lat), lng: Number(ex.lng) }; break; }
      }
    }
    d.compressing = false;
    if (S.draft === d || S.placeDraft === d || S.subDraft === d || S.tripDraft === d || S.tripPhotoDraft === d) redraw();
    if (failed) toast(`사진 ${failed}장을 불러오지 못했어요 (지원하지 않는 형식이거나 손상된 사진)`, true);
    if (exifForm && exifGps) exifRecommendForDraft(exifForm, d, exifGps).catch(() => { });
  }

  /* ═══════════════ 📷 사진 EXIF 분석 (100% 로컬 · 외부 요청 0) ═══════════════
     · 원본 File 에서 압축 전에 EXIF(DateTimeOriginal/DateTimeDigitized/DateTime + GPS 위경도)를 읽는다
       · JPEG(parseExifFromJpeg): SOS(0xDA) 전까지 모든 마커(APP0~APP15·DQT·SOF 등)를 건너뛰며 모든 APP1(0xFFE1) 중 Exif\0\0 세그먼트를 모두 시도
         — 첫 APP1 이 XMP·ICC·MPF·삼성 메타(Motion Photo)여도 놓치지 않음
       · HEIC/HEIF(parseExifFromHeic): ISO BMFF meta → iinf/infe(item_type='Exif') → iloc → exif_tiff_header_offset 건너뛰고 TIFF 파서로 전달
     · 사진·위치 좌표는 어떤 외부 서버로도 전송하지 않는다 (역지오코딩도 위 로컬 폴리곤 판별 사용) */
  function sniffImageFormat(buf, file) {
    if (buf && buf.length >= 3 && buf[0] === 0xFF && buf[1] === 0xD8) return 'JPEG';
    if (buf && buf.length >= 12 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
      const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]).toLowerCase(); // 'ftyp' — ISO BMFF
      if (brand === 'avif' || brand === 'avis') return '기타';
      return 'HEIC'; // heic · heix · hevc · hevx · mif1 · msf1 등 HEIF 계열
    }
    if (buf && buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'PNG';
    if (buf && buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'WEBP';
    const mime = String((file && file.type) || '').toLowerCase();
    const name = String((file && file.name) || '');
    if (/^image\/(heic|heif|heic-sequence|heif-sequence)/.test(mime) || /\.(heic|heif)$/i.test(name)) return 'HEIC';
    if (/^image\/png$/.test(mime) || /\.png$/i.test(name)) return 'PNG';
    if (/^image\/webp$/.test(mime) || /\.webp$/i.test(name)) return 'WEBP';
    if (/^image\/jpe?g$/.test(mime) || /\.jpe?g$/i.test(name)) return 'JPEG';
    return '기타';
  }
  function isExifApp1(buf, s, end) {
    return end - s >= 6 && buf[s] === 0x45 && buf[s + 1] === 0x78 && buf[s + 2] === 0x69 && buf[s + 3] === 0x66 && buf[s + 4] === 0x00 && buf[s + 5] === 0x00;
  }
  async function readExifFromFile(file) {
    const bytes = (file && file.size) || 0;
    let fmt = '기타';
    try {
      if (!file || !file.size) return { date: '', lat: null, lng: null, diag: { format: '기타', bytes: 0, hasExif: false, hasGpsTag: false, gpsZero: false, tiffBad: false } };
      let head = new Uint8Array(await file.slice(0, Math.min(file.size, 384 * 1024)).arrayBuffer());
      fmt = sniffImageFormat(head, file);
      if (fmt === 'JPEG') {
        let scan = new Uint8Array(await file.slice(0, Math.min(file.size, 2 * 1024 * 1024)).arrayBuffer());
        let r = parseExifFromJpeg(scan);
        if (r.truncated && scan.length < file.size && r.lat == null) { // 헤더가 2MB 를 넘는 파일(큰 XMP·Motion Photo)은 16MB 까지 다시 스캔
          scan = new Uint8Array(await file.slice(0, Math.min(file.size, 16 * 1024 * 1024)).arrayBuffer());
          r = parseExifFromJpeg(scan);
        }
        return { date: r.date || '', time: r.time || '', lat: r.lat, lng: r.lng, diag: { format: 'JPEG', bytes, hasExif: !!r.hasExif, hasGpsTag: !!r.hasGpsTag, gpsZero: !!r.gpsZero, tiffBad: !!r.tiffBad } };
      }
      if (fmt === 'HEIC') {
        const full = new Uint8Array(await file.arrayBuffer());
        const r = parseExifFromHeic(full);
        return { date: r.date || '', time: r.time || '', lat: r.lat, lng: r.lng, diag: { format: 'HEIC', bytes, hasExif: !!r.hasExif, hasGpsTag: !!r.hasGpsTag, gpsZero: !!r.gpsZero, tiffBad: !!r.tiffBad } };
      }
      // PNG · WEBP · 기타 — EXIF 미지원 → 우아하게 폴백(위치·날짜 없음, 진단에 포맷·크기만 표시)
      return { date: '', time: '', lat: null, lng: null, diag: { format: fmt, bytes, hasExif: false, hasGpsTag: false, gpsZero: false, tiffBad: false } };
    } catch (e) {
      return { date: '', time: '', lat: null, lng: null, diag: { format: fmt, bytes, hasExif: false, hasGpsTag: false, gpsZero: false, tiffBad: false } };
    }
  }

  /* JPEG(SOI 0xFFD8) — SOS(0xDA) 전까지 모든 마커를 경계 검사하며 건너뛰고, Exif\0\0 가 있는 APP1 을 끝까지 모두 시도한다.
     (다중 APP1 · XMP · ICC · MPF · Motion Photo · 삼성 메타 대응. 오류 시 throw 하지 않고 안전 반환) */
  function parseExifFromJpeg(buf) {
    const out = { date: null, time: null, lat: null, lng: null, hasExif: false, hasGpsTag: false, gpsZero: false, tiffBad: false, parseFailed: false, truncated: false, diag: null };
    const done = () => {
      if (out.lat != null) out.gpsZero = false;
      out.parseFailed = !!(out.hasGpsTag && out.lat == null && !out.gpsZero);
      out.diag = { format: 'JPEG', hasExif: out.hasExif, hasGpsTag: out.hasGpsTag, gpsZero: out.gpsZero, tiffBad: out.tiffBad, parseFailed: out.parseFailed };
      return out;
    };
    try {
      if (!buf || buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return done();
      let off = 2, tiffOk = false;
      while (off + 1 < buf.length) {
        if (buf[off] !== 0xFF) { // 마커 정렬이 깨지면 다음 0xFF 까지 복구
          let nx = -1;
          for (let i = off + 1; i < buf.length; i++) { if (buf[i] === 0xFF) { nx = i; break; } }
          if (nx < 0) break;
          off = nx; continue;
        }
        let mOff = off;
        let marker = buf[mOff + 1];
        while (marker === 0xFF && mOff + 2 < buf.length) { mOff++; marker = buf[mOff + 1]; } // 0xFF 채움 바이트
        if (marker === 0x00) { off = mOff + 2; continue; } // 0xFF00 은 마커가 아님(스터프드 바이트)
        if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { off = mOff + 2; continue; } // 길이 없는 마커
        if (marker === 0xD9 || marker === 0xDA) break; // EOI · SOS(압축 데이터 시작) — 메타 영역 끝
        if (mOff + 4 > buf.length) break;
        const segLen = (buf[mOff + 2] << 8) | buf[mOff + 3];
        if (segLen < 2) { off = mOff + 4; continue; } // 손상된 길이 → 다음 마커로
        const dataStart = mOff + 4, dataEnd = mOff + 2 + segLen;
        if (dataEnd > buf.length) { // 읽어 온 범위에서 세그먼트가 잘림
          if (marker === 0xE1 && isExifApp1(buf, dataStart, buf.length)) out.hasExif = true;
          out.truncated = true;
          break;
        }
        if (marker === 0xE1 && isExifApp1(buf, dataStart, dataEnd)) {
          out.hasExif = true;
          const r = parseExifTiff(buf, dataStart + 6, dataEnd);
          if (r) {
            tiffOk = true;
            if (r.hasGpsTag) out.hasGpsTag = true;
            if (r.gpsZero) out.gpsZero = true;
            if (!out.date && r.date) out.date = r.date;
            if (!out.time && r.time) out.time = r.time;
            if (out.lat == null && r.lat != null && r.lng != null) { out.lat = r.lat; out.lng = r.lng; }
            if (out.date && out.lat != null) break;
          }
        }
        off = dataEnd;
      }
      if (out.hasExif && !tiffOk) out.tiffBad = true;
      return done();
    } catch (e) { return done(); }
  }

  /* ISO BMFF(HEIC/HEIF) 박스 파서 — meta → iinf/infe(item_type='Exif') → iloc → exif_tiff_header_offset 건너뛰고 TIFF 파서로 전달.
     · meta(FullBox) · iinf v0(16bit count)/v1+(32bit count) · infe v2(16bit ID)/v3(32bit ID) 및 구버전 v0/1
     · iloc v0/1/2 · offset_size·length_size·base_offset_size·index_size(0/4/8) · construction_method 0(파일 오프셋)/1(idat)
     · 실패 시 throw 하지 않고 안전하게 {date: null, lat: null, lng: null, diag} 반환 */
  function parseExifFromHeic(buf) {
    const out = { date: null, time: null, lat: null, lng: null, hasExif: false, hasGpsTag: false, gpsZero: false, tiffBad: false, parseFailed: false, diag: null };
    const done = () => {
      if (out.lat != null) out.gpsZero = false;
      out.parseFailed = !!(out.hasGpsTag && out.lat == null && !out.gpsZero);
      out.diag = { format: 'HEIC', hasExif: out.hasExif, hasGpsTag: out.hasGpsTag, gpsZero: out.gpsZero, tiffBad: out.tiffBad, parseFailed: out.parseFailed };
      return out;
    };
    try {
      if (!buf || buf.length < 16) return done();
      const len = buf.length;
      const u16 = o => (buf[o] << 8) | buf[o + 1];
      const u32 = o => ((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) >>> 0;
      const u64 = o => u32(o) * 4294967296 + u32(o + 4);
      const fourcc = o => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
      function readBoxes(start, end) {
        const list = [];
        let p = start, guard = 0;
        while (p + 8 <= end && guard++ < 8192) {
          let size = u32(p);
          const type = fourcc(p + 4);
          let hdr = 8;
          if (size === 1) { if (p + 16 > end) break; size = u64(p + 8); hdr = 16; }
          else if (size === 0) size = end - p;
          if (!(size >= hdr) || size > end - p) break; // 경계 이탈 박스 → 중단(오류 없이)
          list.push({ type, start: p + hdr, end: p + size });
          p += size;
        }
        return list;
      }
      const top = readBoxes(0, len);
      const meta = top.find(b => b.type === 'meta');
      if (!meta) return done();
      let metaBody = meta.start;
      const looksBox = o => o + 8 <= meta.end && u32(o) >= 8 && u32(o) <= meta.end - o && /^[\x20-\x7E]{4}$/.test(fourcc(o + 4));
      if (metaBody + 8 <= meta.end && !looksBox(metaBody)) metaBody += 4; // FullBox version+flags 건너뛰기
      const kids = readBoxes(metaBody, meta.end);
      let idat = null, iloc = null, iinf = null;
      for (const b of kids) {
        if (b.type === 'idat') idat = b;
        else if (b.type === 'iloc') iloc = b;
        else if (b.type === 'iinf') iinf = b;
      }
      if (!iinf) return done();
      // ── iinf → infe: item_type === 'Exif' 인 item_ID 수집
      const exifIds = [];
      {
        let p = iinf.start;
        if (p + 4 <= iinf.end) {
          const ver = buf[p]; p += 4;
          if (ver === 0) { if (p + 2 > iinf.end) return done(); p += 2; } // entry_count(16bit)
          else { if (p + 4 > iinf.end) return done(); p += 4; }           // entry_count(32bit)
          for (const e of readBoxes(p, iinf.end)) {
            if (e.type !== 'infe' || e.start + 4 > e.end) continue;
            const iv = buf[e.start];
            let q = e.start + 4;
            if (iv === 2 || iv === 3) {
              const idLen = iv === 2 ? 2 : 4;
              if (q + idLen + 6 > e.end) continue;
              const id = iv === 2 ? u16(q) : u32(q);
              q += idLen + 2; // item_protection_index
              const itype = fourcc(q);
              if (itype === 'Exif') exifIds.push(id);
            } else if (iv === 0 || iv === 1) { // item_type 없는 구버전 — item_name/content_type 에 'exif' 가 있으면 후보
              if (q + 4 > e.end) continue;
              const id = u16(q); q += 4; // item_ID(16) + item_protection_index(16)
              const readCStr = () => { let s = ''; while (q < e.end && buf[q] !== 0) { s += String.fromCharCode(buf[q]); q++; } q++; return s; };
              const name = readCStr(), ctype = readCStr();
              if (/exif/i.test(name) || /exif/i.test(ctype)) exifIds.push(id);
            }
          }
        }
      }
      if (!exifIds.length) return done();
      out.hasExif = true; // iinf 에 Exif 아이템 선언이 있음
      if (!iloc) { out.tiffBad = true; return done(); }
      // ── iloc: item_ID 별 offset/length/method 파싱
      const items = [];
      {
        let p = iloc.start;
        if (p + 8 > iloc.end) { out.tiffBad = true; return done(); }
        const ver = buf[p];
        p += 4; // version + flags
        const offsetSize = buf[p] >> 4, lengthSize = buf[p] & 0x0F; p++;
        const baseOffsetSize = buf[p] >> 4, indexSize = (ver === 1 || ver === 2) ? (buf[p] & 0x0F) : 0; p++;
        let itemCount = 0;
        if (ver < 2) { if (p + 2 > iloc.end) { out.tiffBad = true; return done(); } itemCount = u16(p); p += 2; }
        else { if (p + 4 > iloc.end) { out.tiffBad = true; return done(); } itemCount = u32(p); p += 4; }
        const readSized = n => {
          if (n === 0) return 0;
          if (n === 4) { if (p + 4 > iloc.end) return null; const v = u32(p); p += 4; return v; }
          if (n === 8) { if (p + 8 > iloc.end) return null; const v = u64(p); p += 8; return v; }
          return null; // 0·4·8 외 크기는 미지원
        };
        for (let i = 0; i < itemCount && i < 4096; i++) {
          let itemId;
          if (ver < 2) { if (p + 2 > iloc.end) break; itemId = u16(p); p += 2; }
          else { if (p + 4 > iloc.end) break; itemId = u32(p); p += 4; }
          let method = 0;
          if (ver === 1 || ver === 2) { if (p + 2 > iloc.end) break; method = u16(p) & 0x0F; p += 2; }
          if (p + 2 > iloc.end) break;
          p += 2; // data_reference_index
          const baseOffset = readSized(baseOffsetSize); if (baseOffset == null) break;
          if (p + 2 > iloc.end) break;
          const extentCount = u16(p); p += 2;
          const extents = [];
          let ok = true;
          for (let j = 0; j < extentCount && j < 4096; j++) {
            if ((ver === 1 || ver === 2) && indexSize > 0) { const idx = readSized(indexSize); if (idx == null) { ok = false; break; } }
            const eOff = readSized(offsetSize); if (eOff == null) { ok = false; break; }
            const eLen = readSized(lengthSize); if (eLen == null) { ok = false; break; }
            extents.push({ off: eOff, len: eLen });
          }
          if (!ok) break;
          items.push({ itemId, method, baseOffset, extents });
        }
      }
      let tiffOk = false;
      for (const id of exifIds) {
        const it = items.find(x => x.itemId === id);
        if (!it || !it.extents.length) continue;
        // extent 데이터 이어붙이기(보통 1개) — construction_method 0: 파일 오프셋 / 1: idat 페이로드 기준
        const parts = []; let bad = false, total = 0;
        for (const ex of it.extents) {
          let off;
          if (it.method === 1) { if (!idat) { bad = true; break; } off = idat.start + it.baseOffset + ex.off; }
          else if (it.method === 0) off = it.baseOffset + ex.off;
          else { bad = true; break; } // method 2(item 참조) 등 미지원
          if (!(ex.len > 0) || off < 0 || off + ex.len > len) { bad = true; break; }
          parts.push({ off, len: ex.len }); total += ex.len;
        }
        if (bad || total < 8) continue;
        let src = buf, s0 = parts[0].off, s1 = s0 + parts[0].len;
        if (parts.length > 1) {
          const merged = new Uint8Array(total);
          let at = 0;
          for (const pt of parts) { merged.set(buf.subarray(pt.off, pt.off + pt.len), at); at += pt.len; }
          src = merged; s0 = 0; s1 = total;
        }
        // Exif 아이템: [4바이트 big-endian exif_tiff_header_offset][Exif payload]
        const hdrOff = ((src[s0] << 24) | (src[s0 + 1] << 16) | (src[s0 + 2] << 8) | src[s0 + 3]) >>> 0;
        const cands = [s0 + 4 + hdrOff];
        if (s0 + 10 <= s1 && src[s0 + 4] === 0x45 && src[s0 + 5] === 0x78 && src[s0 + 6] === 0x69 && src[s0 + 7] === 0x66 && src[s0 + 8] === 0x00 && src[s0 + 9] === 0x00) cands.push(s0 + 10); // payload 가 'Exif\0\0' 로 시작하는 변형
        if (hdrOff !== 0) cands.push(s0 + 4);
        let r = null;
        for (const tStart of cands) {
          if (tStart < s0 || tStart + 8 > s1) continue;
          r = parseExifTiff(src, tStart, s1);
          if (r) break;
        }
        if (!r) continue;
        tiffOk = true;
        if (r.hasGpsTag) out.hasGpsTag = true;
        if (r.gpsZero) out.gpsZero = true;
        if (!out.date && r.date) out.date = r.date;
        if (!out.time && r.time) out.time = r.time;
        if (out.lat == null && r.lat != null && r.lng != null) { out.lat = r.lat; out.lng = r.lng; }
        if (out.date && out.lat != null) break;
      }
      if (!tiffOk) out.tiffBad = true;
      return done();
    } catch (e) { return done(); }
  }

  function parseExifTiff(buf, t0, end) {
    if (!buf || !(t0 >= 0) || t0 + 8 > end) return null;
    const le = buf[t0] === 0x49; // 'II' little-endian / 'MM' big-endian
    if (!le && buf[t0] !== 0x4D) return null;
    if (buf[t0 + 1] !== (le ? 0x49 : 0x4D)) return null;
    const u16 = o => (le ? buf[o] | (buf[o + 1] << 8) : (buf[o] << 8) | buf[o + 1]);
    const i32 = o => (le ? buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)
                          : (buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]);
    if (u16(t0 + 2) !== 0x2A) return null;
    const TS = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    const cache = new Map();
    function ifd(off) {
      off = Math.trunc(off);
      if (cache.has(off)) return cache.get(off);
      const map = {};
      if (off >= t0 && off + 2 <= end) {
        const n = u16(off);
        if (n <= 4096) { // 비정상적으로 큰 IFD 개수 방어
          for (let i = 0; i < n; i++) {
            const e = off + 2 + i * 12;
            if (e + 12 > end) break;
            const tag = u16(e);
            if (tag) map[tag] = { type: u16(e + 2), count: i32(e + 4) >>> 0, p: e + 8 };
          }
        }
      }
      cache.set(off, map);
      return map;
    }
    function str(ent) {
      if (!ent) return '';
      const ts = TS[ent.type] || 1;
      const size = ts * ent.count;
      if (ent.count > 65536) return '';
      let s = '';
      if (size <= 4) {
        if (ent.p < t0 || ent.p + 4 > end) return '';
        for (let i = 0; i < ent.count && i < 4; i++) { const c = buf[ent.p + i]; if (!c) break; s += String.fromCharCode(c); }
        return s.trim();
      }
      const p = t0 + (i32(ent.p) >>> 0);
      if (p < t0 || p + ent.count > end) return '';
      for (let i = 0; i < ent.count; i++) { const c = buf[p + i]; if (!c) break; s += String.fromCharCode(c); }
      return s.trim();
    }
    let zeroDen = false, allNumZero = true; // GPS 좌표 원값 추적 — 분모 0 등장 여부 · 모든 분자(값)가 0 인지 (0,0 마스킹 vs 깨진 값 구분)
    function nums(ent) { // RATIONAL · SRATIONAL · LONG · SHORT · BYTE 배열
      if (!ent) return null;
      const ts = TS[ent.type] || 0;
      if (!ts || ent.count > 4096) return null;
      const size = ts * ent.count;
      let p;
      if (size <= 4) p = ent.p;
      else { const rel = i32(ent.p) >>> 0; if (!rel) return null; p = t0 + rel; }
      if (p < t0 || p + size > end) return null;
      const out = [];
      for (let i = 0; i < ent.count; i++) {
        const o = p + i * ts;
        if (ent.type === 5) { const num = i32(o) >>> 0, den = i32(o + 4) >>> 0; if (!den) zeroDen = true; if (num !== 0) allNumZero = false; out.push(den ? num / den : 0); } // 분모 0 → 0 (NaN 방지)
        else if (ent.type === 10) { const num = i32(o), den = i32(o + 4); if (!den) zeroDen = true; if (num !== 0) allNumZero = false; out.push(den ? num / den : 0); } // SRATIONAL 분모 0 방어
        else if (ent.type === 4) { const v = i32(o) >>> 0; if (v !== 0) allNumZero = false; out.push(v); }
        else if (ent.type === 3) { const v = u16(o); if (v !== 0) allNumZero = false; out.push(v); }
        else if (ent.type === 1) { const v = buf[o]; if (v !== 0) allNumZero = false; out.push(v); }
        else return null;
      }
      return out;
    }
    function longVals(ent) { // LONG/IFD 배열 (SubIFDs 0x014A)
      if (!ent || (ent.type !== 4 && ent.type !== 13) || ent.count < 1) return [];
      const n = Math.min(ent.count, 8);
      const size = 4 * ent.count;
      let p;
      if (size <= 4) p = ent.p;
      else { const rel = i32(ent.p) >>> 0; if (!rel) return []; p = t0 + rel; }
      if (p < t0 || p + n * 4 > end) return [];
      const arr = [];
      for (let i = 0; i < n; i++) arr.push(i32(p + i * 4) >>> 0);
      return arr;
    }
    const rootAbs = t0 + (i32(t0 + 4) >>> 0);
    // IFD0 → ExifIFD(0x8769) · Interop(0xA005) · SubIFDs(0x014A) 를 따라가며 GPSInfoIFD(0x8825) 를 찾는다
    const seen = new Set();
    const q = [rootAbs];
    let d0 = null, ex = null, gp = null, guard = 0;
    while (q.length && guard < 32) {
      const abs = q.shift();
      if (abs < t0 || abs + 2 > end || seen.has(abs)) continue;
      seen.add(abs); guard++;
      const m = ifd(abs);
      if (!d0) d0 = m;
      if (m[0x8825] && !gp) { const rel = i32(m[0x8825].p) >>> 0; if (rel) { const a = t0 + rel; gp = ifd(a); if (!seen.has(a)) q.push(a); } }
      if (m[0x8769] && !ex) { const rel = i32(m[0x8769].p) >>> 0; if (rel) { const a = t0 + rel; ex = ifd(a); if (!seen.has(a)) q.push(a); } }
      if (m[0xA005]) { const rel = i32(m[0xA005].p) >>> 0; if (rel) q.push(t0 + rel); }
      for (const rel of longVals(m[0x014A])) if (rel) q.push(t0 + rel);
      if (ex && gp) break;
    }
    d0 = d0 || {}; ex = ex || {}; gp = gp || {};
    const ymd = v => {
      const m = /^(\d{4})[:\-\/.](\d{2})[:\-\/.](\d{2})/.exec(String(v || '').trim());
      if (!m) return '';
      const y = +m[1], mo = +m[2], da = +m[3];
      if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || da < 1 || da > 31) return '';
      const d = new Date(Date.UTC(y, mo - 1, da));
      if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== da) return '';
      return `${m[1]}-${m[2]}-${m[3]}`;
    };
    const hmsOf = v => { // v48 — 촬영 시각(HH:MM) 만 별도로 읽는다(사진 묶음 자동 그룹핑용)
      const m = /^\d{4}[:\-\/.](\d{2})[:\-\/.](\d{2})[ T](\d{2}):(\d{2})/.exec(String(v || '').trim());
      if (!m) return '';
      const hh = +m[4], mi = +m[5];
      if (hh < 0 || hh > 23 || mi < 0 || mi > 59) return '';
      return `${m[4]}:${m[5]}`;
    };
    const s3 = str(ex[0x9003]), s4 = str(ex[0x9004]), s0d = str(d0[0x0132]);
    const dk = (ymd(s3) ? s3 : (ymd(s4) ? s4 : s0d));
    const date = ymd(s3) || ymd(s4) || ymd(s0d);
    const time = date ? (hmsOf(dk) || hmsOf(s3) || hmsOf(s4) || hmsOf(s0d) || '') : '';
    const hasGpsTag = !!(gp[2] || gp[4]);
    let lat = null, lng = null, gpsZero = false;
    zeroDen = false; allNumZero = true; const la = nums(gp[2]); const laRawZero = allNumZero;
    zeroDen = false; allNumZero = true; const lo = nums(gp[4]); const loRawZero = allNumZero;
    const allZeroCoord = a => !!a && a.length >= 2 && a.every(v => Math.abs(Number(v) || 0) < 1e-6);
    if (la && lo && la.length >= 2 && lo.length >= 2 && (la.some(v => v) || lo.some(v => v))) {
      const dms = a => (Number(a[0]) || 0) + (Number(a[1]) || 0) / 60 + (Number(a[2]) || 0) / 3600;
      let y2 = dms(la), x2 = dms(lo);
      if (/^S/i.test(str(gp[1]))) y2 = -Math.abs(y2);
      if (/^W/i.test(str(gp[3]))) x2 = -Math.abs(x2);
      if (isFinite(y2) && isFinite(x2) && Math.abs(y2) <= 90 && Math.abs(x2) <= 180 && !(Math.abs(y2) < 1e-6 && Math.abs(x2) < 1e-6)) { lat = y2; lng = x2; }
    } else if (hasGpsTag && laRawZero && loRawZero && allZeroCoord(la) && allZeroCoord(lo)) {
      // 안드로이드 Chrome(권한 없는 Photo Picker 등)이 GPS 태그 구조는 남기고 좌표 숫자만 0,0으로 덮어써 가림(redacted) → 파싱 실패가 아니다
      // 실제 기기에서는 [0/0, 0/0, 0/0] 처럼 분모까지 0 으로 오므로, 분자만 0 이면(0/1 도, 0/0 도) 0,0 마스킹으로 본다
      gpsZero = true;
    }
    return { date: date || null, time: time || null, lat, lng, hasGpsTag, gpsZero };
  }

  /* accept 없는 파일 선택기에서 고른 파일이 이미지인지 JS에서 검증 (Android 「내 파일」 등은 file.type 이 빈 값일 수 있어 확장자도 허용) */
  function isImageFile(f) {
    return !!f && (/^image\//.test(f.type || '') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name || ''));
  }
  const NOGPS_NOTICE_TEXT = '사진에서 위치를 읽지 못했어요. 안드로이드 웹은 보안상 기존 사진 좌표를 가릴 수 있어요. 「📍 지금 위치」를 누르거나 아래에서 지역을 골라 주세요.';
  const CAMERA_NOLOC_TEXT = '📸 사진을 붙였어요. 현재 위치를 가져오지 못했어요. 위치 권한을 허용하거나 아래에서 지역을 직접 골라 주세요.';

  function fmtFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + 'MB';
    if (n >= 1024) return Math.max(1, Math.round(n / 1024)) + 'KB';
    return Math.max(0, Math.round(n)) + 'B';
  }
  /* GPS 를 못 찾았을 때만 보여 주는 로컬 진단 한 줄 (외부 전송 0) —
     예: '진단: JPEG · 3.8MB · EXIF 있음 · GPS 태그 없음' / '진단: JPEG · 2.9MB · EXIF 있음 · GPS 좌표 0,0(브라우저 가림)' */
  function diagLineText(diag) {
    if (!diag) return '';
    const parts = [diag.format || '기타', fmtFileSize(diag.bytes)];
    if (!diag.hasExif) parts.push('EXIF 없음', 'GPS 태그 없음');
    else if (diag.tiffBad) parts.push('EXIF 있음', '파싱 실패');
    else if (diag.gpsZero) parts.push('EXIF 있음', 'GPS 좌표 0,0(브라우저 가림)');
    else if (diag.hasGpsTag) parts.push('EXIF 있음', 'GPS 태그 있음', '파싱 실패');
    else parts.push('EXIF 있음', 'GPS 태그 없음');
    return '진단: ' + parts.join(' · ');
  }

  /* 여러 장의 EXIF 를 읽어 위치(첫 GPS)·기간(가장 이른~늦은 날짜)·안내 배너를 계산한다. */
  async function analyzePhotoFiles(list) {
    const metas = [];
    for (const file of list) {
      let ex = null;
      try { ex = await readExifFromFile(file); } catch (e) { ex = null; }
      metas.push(ex);
    }
    const gps = metas.find(m => m && m.lat != null && m.lng != null);
    const dates = metas.map(m => m && m.date).filter(Boolean).sort();
    const startDate = dates.length ? dates[0] : '';
    const endDate = dates.length && dates[dates.length - 1] !== dates[0] ? dates[dates.length - 1] : '';
    let sido = '', sigungu = '', notice;
    if (gps) {
      const geo = reverseGeocodeKR(gps.lat, gps.lng);
      if (geo) {
        sido = geo.sido; sigungu = geo.sigungu;
        notice = { kind: 'gps', text: `📍 사진 위치로 「${[geo.sido, geo.sigungu].filter(Boolean).join(' ')}」를 찾았어요!` };
      } else {
        sido = OVERSEAS; sigungu = '';
        notice = { kind: 'overseas', text: '✈️ 사진 위치가 한국 밖이에요 · 「해외」로 자동 설정했어요. 국가·도시를 직접 적어 주세요' };
      }
    } else {
      const first = metas.find(m => m && m.diag);
      let diag = first ? diagLineText(first.diag) : '';
      if (diag && list.length > 1) diag += ` · 외 ${list.length - 1}장`;
      notice = { kind: 'nogps', text: NOGPS_NOTICE_TEXT, diag };
    }
    return { sido, sigungu, startDate, endDate, notice, hasGps: !!gps };
  }

  /* 📷 사진으로 등록하기: 여러 장의 EXIF 를 읽어 위치(첫 GPS)·기간(가장 이른~늦은 날짜)을 자동 채우고
     사진을 첨부한 채 «새 기록» 모달을 연다. 외부 요청 0 — 전부 이 기기 안에서 처리. */
  async function importPhotosWithExif(files) {
    const list = Array.from(files || []).filter(isImageFile);
    if (!list.length) { toast('이미지 파일만 골라 주세요', true); return; }
    const a = await analyzePhotoFiles(list);
    openMemoryEdit(null, { sido: a.sido, sigungu: a.sigungu, start_date: a.startDate || todayKST(), end_date: a.endDate, photoNotice: a.notice });
    await addPhotoFiles(list);
    // v37: 사진 첨부 후 제목 입력란 자동 포커스 제거
  }

  /* 새 기록 모달이 열린 상태에서 「📂 원본 파일로 다시 고르기」 → 원본 사진을 다시 분석해 첨부 사진을 교체하고
     위치·날짜·안내 배너를 갱신한다(제목·메모 등 이미 입력한 값은 유지). */
  async function reanalyzePhotosForDraft(files) {
    const d = S.draft; if (!d || d.busy) return;
    const list = Array.from(files || []).filter(isImageFile);
    if (!list.length) { toast('이미지 파일만 골라 주세요', true); return; }
    const a = await analyzePhotoFiles(list);
    if (S.draft !== d) return;
    if (a.startDate) { d.start_date = a.startDate; d.end_date = a.endDate; }
    if (a.hasGps) { d.sido = a.sido; d.sigungu = a.sigungu; }
    d.photoNotice = a.notice;
    for (const p of d.newPhotos || []) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } }
    d.newPhotos = [];
    renderModal();
    await addPhotoFiles(list);
  }

  /* ═══════════════ 📍 지금 위치(Geolocation) — 위치 권한 → 로컬 역지오코딩(외부 전송 0) ═══════════════ */
  const GEO_OPTS = { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 };
  function geoPositionOnce(opts) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
        const err = new Error('unsupported'); err.code = 'unsupported'; reject(err); return;
      }
      try {
        navigator.geolocation.getCurrentPosition(
          pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
          err => { const e = new Error('geo'); e.code = (err && err.code != null) ? err.code : 2; reject(e); },
          opts || GEO_OPTS
        );
      } catch (e) { const err = new Error('unsupported'); err.code = 'unsupported'; reject(err); }
    });
  }
  function geoErrText(err) {
    const c = err && err.code;
    if (c === 'unsupported') return '이 브라우저에서는 위치 기능을 쓸 수 없어요. 지도에서 직접 골라 주세요';
    if (c === 1) return '위치 권한이 거부됐어요. 위치 권한을 허용하거나 지도에서 직접 골라 주세요';
    if (c === 3) return '위치를 찾는 데 시간이 걸려요. 다시 눌러 보거나 지도에서 직접 골라 주세요';
    return '지금 위치를 확인할 수 없어요. 위치 권한을 허용하거나 지도에서 직접 골라 주세요';
  }
  /* 위경도 → 초안에 채울 sido/sigungu + 안내 배너 (한국 밖이면 해외) */
  function geoDraftRegion(lat, lng) {
    const geo = reverseGeocodeKR(lat, lng);
    if (geo) {
      const label = [geo.sido, geo.sigungu].filter(Boolean).join(' ');
      return { sido: geo.sido, sigungu: geo.sigungu, notice: { kind: 'gps', text: `📍 지금 위치로 「${label}」를 찾았어요!` } };
    }
    return { sido: OVERSEAS, sigungu: '', notice: { kind: 'overseas', text: '✈️ 지금 위치가 한국 밖이에요 · 「해외」로 자동 설정했어요. 국가·도시를 직접 적어 주세요' } };
  }

  /* 새 기록 모달의 「📍 지금 위치로 채우기」 */
  async function locateNowForDraft() {
    const d = S.draft; if (!d || d.busy || d.locating) return;
    d.locating = true;
    renderModalKeepScroll();
    let pos = null, err = null;
    try { pos = await geoPositionOnce(GEO_OPTS); } catch (e) { err = e; }
    if (S.draft !== d) return; // 그 사이 모달이 닫혔으면 아무것도 바꾸지 않는다
    d.locating = false;
    if (pos) {
      const reg = geoDraftRegion(pos.lat, pos.lng);
      d.sido = reg.sido; d.sigungu = reg.sigungu; d.geoNotice = reg.notice;
      if (!d.start_date) d.start_date = todayKST(); // 시작일이 비어 있으면 오늘 날짜 채움
      renderModalKeepScroll();
    } else {
      renderModalKeepScroll();
      toast(geoErrText(err), true);
    }
  }

  /* 📸 바로 찍어 기록하기: 카메라로 방금 찍은 사진을 첨부하면서 동시에 현재 GPS를 요청한다(Promise.allSettled).
     위치 권한이 거부돼도 사진+오늘 날짜로 모달을 열고 안내 배너를 표시한다. 외부 전송 0. */
  async function importCameraPhotos(files) {
    const list = Array.from(files || []).filter(isImageFile);
    if (!list.length) { toast('이미지 파일만 골라 주세요', true); return; }
    const [geoRes, exifRes] = await Promise.allSettled([geoPositionOnce(GEO_OPTS), analyzePhotoFiles(list)]);
    const a = (exifRes.status === 'fulfilled' && exifRes.value) ? exifRes.value : { sido: '', sigungu: '', startDate: '', endDate: '', notice: null, hasGps: false };
    let sido = a.sido, sigungu = a.sigungu, notice = a.notice;
    if (geoRes.status === 'fulfilled' && geoRes.value) {
      const reg = geoDraftRegion(geoRes.value.lat, geoRes.value.lng);
      sido = reg.sido; sigungu = reg.sigungu; notice = reg.notice; // 현재 GPS 우선(사진 EXIF보다)
    } else if (a.hasGps) {
      // 위치 권한은 거부됐지만 사진 EXIF에 위치가 있으면 그대로 사용 (a.notice 유지)
    } else {
      notice = { kind: 'nogps', text: CAMERA_NOLOC_TEXT, diag: (a.notice && a.notice.diag) || '', repick: false };
    }
    openMemoryEdit(null, { sido, sigungu, start_date: a.startDate || todayKST(), end_date: a.endDate, photoNotice: notice });
    await addPhotoFiles(list);
    // v37: 사진 첨부 후 제목 입력란 자동 포커스 제거
  }

  async function saveMemoryDraft() {
    const d = S.draft; if (!d || d.busy) return;
    // v67 — 빠른 기록: 유형(cat) · 별점 · 한줄평 · 재방문 · 시간 (모든 유형 공통 선택 키 · 비워 둬도 저장)
    const isCustomCat = !!d.catCustomOpen;
    const customName = String(d.catCustom || '').trim().slice(0, 20);
    const effCat = isCustomCat ? (customName || '기타') : (d.cat || '일상');
    const rating = Math.max(0, Math.min(5, Math.round(Number(d.rating) || 0)));
    const review = String(d.review || '').trim().slice(0, 200);
    const revisit = ['yes', 'maybe', 'no'].includes(String(d.revisit || '')) ? String(d.revisit) : '';
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(d.time || '').trim()) ? String(d.time).trim() : '';
    let title = String(d.title || '').trim();
    if (!title) {
      // 제목을 비워 두면 한줄평 → 유형명 순으로 자동 제목 (3초 빠른 기록)
      title = (review || (isCustomCat ? (customName || '기타 기록') : (effCat === '일상' ? '일상 기록' : `${effCat} 기록`))).slice(0, 80);
    }
    if (title.length > 200) { toast('제목은 200자 이하로 입력해 주세요', true); return; }
    if (d.start_date && d.end_date && d.end_date < d.start_date) { toast('종료일이 시작일보다 빨라요', true); return; }
    const fromTripId = d.fromTripId || null;
    // v46: 여행 연결이 있으면 memo 를 호환 JSON 봉투로 저장(없으면 예전처럼 평문) · v67: 통합 기록 키 함께
    const memoField = memMemoEncode(d.memo, d.tripId || '', d.tripEx || [], d.pin, d.placeAddr || '', { cat: effCat, rating, review, revisit, time });
    if (memoField.length > 5000) { toast('메모가 너무 길어요', true); return; }
    // v58 — 「여행 연결」에서 고른 일반 여행 기록은 저장 전에 제자리 __trip__ 으로 전환해 연결한다
    if (d.tripId && d.tripId !== d.id) {
      try {
        const cv = await convertTravelMemTargetIfNeeded(d.tripId);
        if (!cv.ok) { toast(cv.error || '일정표형 여행으로 전환하지 못했어요', true); return; }
      } catch (e) {
        if (e instanceof AuthError) { authLost(); return; }
        toast(e && e.message ? e.message : '일정표형 여행으로 전환하지 못했어요', true); return;
      }
    }
    d.busy = true; d.progress = ''; renderModal();
    const wasNew = !d.id;
    const convertedFromWish = !!d.wishId;
    const totalNew = d.newPhotos.length;
    try {
      const mco = (d.lat != null && d.lng != null && isFinite(Number(d.lat)) && isFinite(Number(d.lng)) && Math.abs(Number(d.lat)) <= 90 && Math.abs(Number(d.lng)) <= 180) ? { lat: Number(d.lat), lng: Number(d.lng) } : null;
      const payload = {
        title,
        start_date: d.start_date || null,
        end_date: d.end_date || null,
        sido: String(d.sido || '').trim() || null,
        sigungu: String(d.sigungu || '').trim() || null,
        location: String(d.location || '').trim() || null,
        tag: String(d.tag || '').trim() || null,
        author_label: d.author_label || null,
        memo: memoField || null,
        lat: mco ? mco.lat : null, lng: mco ? mco.lng : null, // v52 — 장소 선택 좌표(기존 lat·lng 컬럼)
      };
      if (d.id) payload.id = d.id;
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'date_range' ? '종료일이 시작일보다 빨라요' : r && r.error === 'bad_region' ? '지역을 다시 선택해 주세요' : r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : r && r.error === 'bad_location' ? '위치 좌표가 올바르지 않아요' : '기록을 저장하지 못했어요');
      d.id = r.memory.id;

      // 새 사진 업로드 (한 장씩, 실패하면 남은 사진을 들고 다시 시도)
      let up = 0;
      while (d.newPhotos.length) {
        const p = d.newPhotos[0];
        d.progress = `사진 ${up + 1}/${totalNew} 저장 중…`; renderModal();
        const rr = await rpc('ledger_date_photo_add', {
          p_token: S.token, p_memory_id: d.id, p_data: p.base64, p_thumb: p.thumbBase64,
          p_mime: 'image/jpeg', p_width: p.width, p_height: p.height,
        });
        if (!rr || !rr.ok) throw new Error(rr && rr.error === 'too_large' ? '사진 용량이 너무 커요 (한 장 4MB 이하)' : '사진을 저장하지 못했어요');
        d.existingPhotos.push(rr.photo);
        d.newPhotos.shift();
        up++;
        try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { }
      }

      // 삭제 표시한 기존 사진 정리
      for (const pid of [...d.removedPhotoIds]) {
        const rr = await rpc('ledger_date_photo_delete', { p_token: S.token, p_id: pid });
        if (rr && (rr.ok || rr.error === 'not_found')) {
          d.removedPhotoIds.delete(pid);
          d.existingPhotos = d.existingPhotos.filter(p => p.id !== pid);
          dropPhotoCache([pid]);
        } else {
          throw new Error('사진을 삭제하지 못했어요');
        }
      }

      // 가고 싶은 곳(위시리스트)을 기록으로 전환한 경우 — 원래 __wish__ 레코드 정리 (실패해도 기록 저장은 유지)
      if (d.wishId) {
        try { await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: d.wishId }); } catch (e) { }
        d.wishId = null;
      }

      d.busy = false;
      // v67 — 기타(직접입력)으로 저장한 커스텀 유형을 자동 기억(localStorage · 최대 8 · 최근/빈도순)
      if (isCustomCat && customName && !REC_CAT_MAP[customName]) customCatsRemember(customName);
      const back = S.memBack;
      const savedId = d.id || null;
      closeDraftCleanup();
      S.quickDraft = null;
      S.memBack = null;
      await loadData();
      // v46: 여행 상세에서 연 새 기록이면 저장 후 그 여행 상세 모달로 복귀
      // v47: 기존 기록 수정을 마치면 최신 값으로 그 기록 상세(mem-view)로 바로 복귀 — 맛집 수정 완료(place-view 복귀)와 동일
      if (fromTripId && (S.data.trips || []).some(x => x.id === fromTripId)) {
        S.modal = { type: 'trip-view', id: fromTripId }; histLastKey = '';
      } else if (!wasNew && savedId && S.data.memories.some(x => x.id === savedId)) {
        const b = (back && back.type === 'mem-view' && back.id === savedId) ? back : { type: 'mem-view', id: savedId };
        S.modal = { type: 'mem-view', id: savedId, photoIdx: 0, zoom: false, from: b.from || '', tripId: b.tripId || null };
        histLastKey = '';
      } else {
        S.modal = null; histLastKey = '';
      }
      S.mapFocusMem = d.id;
      if (d.sido === OVERSEAS) {
        S.mapSidoPrev = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : S.mapSidoPrev;
        S.mapSido = OVERSEAS; S.mapSigungu = null; S.mapStep = 1;
      } else if (d.sido && SIDO_SET.has(d.sido)) {
        S.mapSido = d.sido; S.mapSidoPrev = d.sido; S.mapStep = 2;
        S.mapSigungu = (d.sigungu && sigunguNamesOf(d.sido).includes(d.sigungu)) ? d.sigungu : null;
      }
      keepScrollRender();
      toast(wasNew ? (convertedFromWish ? '가고 싶은 곳을 기록으로 남겼어요' : '기록을 추가했어요') : '기록을 수정했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      d.busy = false; d.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.draft === d) { render(); }
      toast(e && e.message ? e.message : '저장하지 못했어요', true);
    }
  }

  async function deleteMemory(id) {
    if (!id) return;
    const mem = S.data.memories.find(m => m.id === id);
    if (!mem) return;
    if (!confirm('이 기록을 휴지통으로 이동할까요?\n(설정 → 휴지통에서 되살릴 수 있어요)')) return;
    // v50 — 바로 영구 삭제하지 않고 __trash__ 레코드로 소프트 삭제(코멘트·하트·세부 기록·사진은 그대로 두어 복원 시 100% 원상 복구)
    const subCount = (S.data.subs || []).filter(x => subParse(x).parentId === id).length;
    const env = trashEnvelope('memory', mem.tag || '', mem.memo || '', { subCount });
    const r = await saveDateMemory(trashRecordPayload(mem, env));
    if (!r || !r.ok) throw new Error('기록을 휴지통으로 옮기지 못했어요');
    closeDraftCleanup();
    cleanupSubDraft();
    S.modal = null; S.draft = null; S.memBack = null;
    histLastKey = '';
    if (S.mapFocusMem === id) S.mapFocusMem = null;
    await loadData();
    keepScrollRender();
    showUndoToast(id);
  }

  /* v45: 사진 라이트박스 이전/다음 — 일반 기록 상세(mem-view)와 맛집 상세(place-view) 모두 지원 */
  function modalPhotoRecord() {
    if (!S.modal) return null;
    if (S.modal.type === 'mem-view') return S.data.memories.find(x => x.id === S.modal.id) || null;
    if (S.modal.type === 'place-view') return (S.data.places || []).find(x => x.id === S.modal.id) || null;
    if (S.modal.type === 'trip-view') return (S.data.trips || []).find(x => x.id === S.modal.id) || null; // v59 — 여행 사진 갤러리 라이트박스
    return null;
  }
  function stepPhoto(delta) {
    if (!S.modal || (S.modal.type !== 'mem-view' && S.modal.type !== 'place-view' && S.modal.type !== 'trip-view')) return;
    const m = modalPhotoRecord();
    if (!m) return;
    const n = modalPhotoList().length; // v72 — 참조 연결 사진까지 합친 목록 기준
    if (n < 2) return;
    S.modal.photoIdx = ((S.modal.photoIdx || 0) + delta + n) % n;
    if (S.modal.photoPick) S.modal.photoPick = false;
    renderModal();
  }

  /* ═══════════════ 코멘트·하트·가고 싶은 곳(위시리스트) 동작 ═══════════════ */
  let socialBusy = false, commentBusy = false, wishBusy = false;

  /* 데이터를 다시 불러온 뒤 현재 화면·열린 모달·스크롤 위치를 그대로 유지하며 재렌더 */
  function rerenderPreserving() {
    const y = window.scrollY;
    const bg = document.querySelector('.modal-backdrop'); const st = bg ? bg.scrollTop : 0;
    render();
    window.scrollTo(0, y);
    const bg2 = document.querySelector('.modal-backdrop'); if (bg2) bg2.scrollTop = st;
  }
  async function refreshAfterInternalChange() { await loadData(); rerenderPreserving(); }

  async function toggleHeart(id) {
    if (!id || socialBusy) return;
    const m = findRecordAny(id);
    if (!m) return;
    socialBusy = true;
    try {
      const me = currentAuthor();
      const mine = heartsFor(id).filter(h => socialAuthor(h) === me);
      if (mine.length) {
        for (const h of mine) {
          const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: h.id });
          if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('하트를 취소하지 못했어요');
        }
        await refreshAfterInternalChange();
        toast('하트를 취소했어요');
      } else {
        const payload = {
          title: me, start_date: todayKST(), end_date: null,
          location: id, tag: HEART_TAG, author_label: me, memo: null,
          sido: null, sigungu: null,
        };
        const r = await saveDateMemory(payload);
        if (!r || !r.ok) throw new Error('하트를 남기지 못했어요');
        await refreshAfterInternalChange();
        toast('하트를 남겼어요 ♥');
      }
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '하트를 처리하지 못했어요', true);
    } finally { socialBusy = false; }
  }

  async function addComment(id) {
    if (!id || commentBusy) return;
    const inp = $('#comment-input');
    if (!inp) return;
    const text = String(inp.value || '').trim();
    if (!text) { toast('코멘트 내용을 입력해 주세요', true); inp.focus(); return; }
    if (text.length > 300) { toast('코멘트는 300자 이하로 입력해 주세요', true); return; }
    const m = findRecordAny(id);
    if (!m) return;
    commentBusy = true;
    const btn = $('#comment-submit-btn'); if (btn) { btn.disabled = true; btn.textContent = '남기는 중…'; }
    try {
      const me = currentAuthor();
      const payload = {
        title: me, start_date: todayKST(), end_date: null,
        location: id, tag: CM_TAG, author_label: me, memo: text,
        sido: null, sigungu: null,
      };
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '코멘트가 너무 길어요' : '코멘트를 남기지 못했어요');
      commentBusy = false;
      await refreshAfterInternalChange();
      toast('코멘트를 남겼어요');
    } catch (e) {
      if (e instanceof AuthError) { commentBusy = false; authLost(); return; }
      commentBusy = false;
      const b = $('#comment-submit-btn'); if (b) { b.disabled = false; b.textContent = '남기기'; }
      toast(e && e.message ? e.message : '코멘트를 남기지 못했어요', true);
    }
  }

  async function deleteComment(cid) {
    if (!cid) return;
    if (!confirm('이 코멘트를 삭제할까요?')) return;
    try {
      const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: cid });
      if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('코멘트를 삭제하지 못했어요');
      await refreshAfterInternalChange();
      toast('코멘트를 삭제했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '코멘트를 삭제하지 못했어요', true);
    }
  }

  async function toggleWish() {
    if (wishBusy) return;
    const sido = S.mapSido;
    if (!sido || !SIDO_SET.has(sido)) { toast('시·도를 먼저 선택해 주세요', true); return; }
    const sg = S.mapSigungu || '';
    const existing = wishFor(sido, sg);
    wishBusy = true;
    try {
      if (existing) {
        const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: existing.id });
        if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('위시리스트에서 빼지 못했어요');
        await loadData();
        keepScrollRender();
        toast('위시리스트에서 뺐어요');
      } else {
        const inp = $('#wish-memo-input');
        const raw = inp ? String(inp.value || '').trim() : '';
        const memo = raw || '가고 싶은 곳';
        if (memo.length > 200) { toast('메모는 200자 이하로 입력해 주세요', true); return; }
        const me = currentAuthor();
        const payload = {
          title: memo, start_date: todayKST(), end_date: null,
          location: null, tag: WISH_TAG, author_label: me, memo: null,
          sido, sigungu: sg || null,
        };
        const r = await saveDateMemory(payload);
        if (!r || !r.ok) throw new Error(r && r.error === 'bad_region' ? '지역을 다시 선택해 주세요' : '가고 싶은 곳을 저장하지 못했어요');
        await loadData();
        keepScrollRender();
        toast('가고 싶은 곳으로 찜했어요 ★');
      }
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '가고 싶은 곳을 처리하지 못했어요', true);
    } finally { wishBusy = false; }
  }

  async function deleteWish(id) {
    if (!id) return;
    if (!confirm('가고 싶은 곳에서 삭제할까요?')) return;
    try {
      const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: id });
      if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('삭제하지 못했어요');
      await loadData();
      keepScrollRender();
      toast('가고 싶은 곳에서 삭제했어요');
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '삭제하지 못했어요', true);
    }
  }

  function openWishRegion(sido, sigungu) {
    if (!sido || !SIDO_SET.has(sido)) return;
    S.memView = 'map';
    S.mapSido = sido; S.mapSidoPrev = sido; S.mapStep = 2;
    S.mapSigungu = (sigungu && sigunguNamesOf(sido).includes(sigungu)) ? sigungu : null;
    S.mapFocusMem = null;
    pushHist('map2');
    render();
    scrollElTop($('#map-step-2'), 10);
  }

  function convertWish(id) {
    const w = S.data.wishes.find(x => x.id === id);
    if (!w) return;
    if (!w.sido || !SIDO_SET.has(w.sido)) { toast('국내 지역만 기록으로 전환할 수 있어요', true); return; }
    openMemoryEdit(null, { sido: w.sido, sigungu: w.sigungu || '', memo: wishTitle(w) === '가고 싶은 곳' ? '' : wishTitle(w), wishId: w.id });
  }

  /* 새 기록 모달 안의 「☆ 가고 싶은 곳으로 찜하기」 — 기록 없이 위시리스트에만 담고 모달을 닫는다 */
  async function toggleDraftWish() {
    const d = S.draft; if (!d || d.busy || wishBusy) return;
    const sido = d.sido;
    if (!sido || !SIDO_SET.has(sido)) return;
    const sg = d.sigungu || '';
    const existing = wishFor(sido, sg);
    wishBusy = true;
    try {
      if (existing) {
        const r = await rpc('ledger_date_memory_delete', { p_token: S.token, p_id: existing.id });
        if (!r || (!r.ok && r.error !== 'not_found')) throw new Error('위시리스트에서 빼지 못했어요');
        await loadData();
        rerenderPreserving();
        toast('위시리스트에서 뺐어요');
      } else {
        const memo = String(d.title || '').trim().slice(0, 100) || '가고 싶은 곳';
        const me = String(d.author_label || '').trim() || currentAuthor();
        const payload = {
          title: memo, start_date: todayKST(), end_date: null,
          location: null, tag: WISH_TAG, author_label: me, memo: null,
          sido, sigungu: sg || null,
        };
        const r = await saveDateMemory(payload);
        if (!r || !r.ok) throw new Error(r && r.error === 'bad_region' ? '지역을 다시 선택해 주세요' : '가고 싶은 곳을 저장하지 못했어요');
        const wasMap = mapActive();
        closeModal();
        await loadData();
        if (wasMap) {
          S.mapSido = sido; S.mapSidoPrev = sido; S.mapStep = 2;
          S.mapSigungu = (sg && sigunguNamesOf(sido).includes(sg)) ? sg : null;
          render();
          scrollElTop($('#map-region-panel'), 12);
        } else {
          keepScrollRender();
        }
        toast('가고 싶은 곳으로 찜했어요 ★');
      }
    } catch (e) {
      if (e instanceof AuthError) { authLost(); return; }
      toast(e && e.message ? e.message : '가고 싶은 곳을 처리하지 못했어요', true);
    } finally { wishBusy = false; }
  }

  /* ═══════════════ 🧳 v53 — 일반 기록→여행 변환 · 여행에 넣기 · 목록 다중 선택 (DB 스키마 무변경 · 기존 봉투 옵셔널 키만) ═══════════════
     · 변환: 일반 기록 레코드의 id·사진·작성자·댓글·하트·세부 기록(__sub__ parentId)을 그대로 둔 채
       tag 만 __trip__ 로 바꾼다(제자리 변환) — 새 id 를 만들지 않아 연결된 __sub__·하트·댓글·사진이 끊기지 않는다.
     · 여행에 넣기: 기존 여행에 「연결만(tripId 명시)」 또는 「세부 기록으로 추가(__sub__ 복사 · 사진 복사 포함)」.
     · 선택 모드: 타임라인·맛집 탭 카드에 체크박스를 띄우고 하단 스티키 바에서 한 번에 여행에 넣는다. */
  const SEL_DONE_LIMIT = 5;      // 요약 카드에 이름을 보여 줄 최대 항목 수
  const CONV_NOTE_MAX = 1000;    // 여행 메모(note) 보관 상한 — tripMemoEncode 봉투 5000자 안에 안전하게 들어오도록

  /* ── ☑️ 목록 다중 선택 ── */
  function selKeyOf(kind, id) { return String(kind) + '|' + String(id); }
  function selHas(kind, id) { return (S.selKeys || []).indexOf(selKeyOf(kind, id)) >= 0; }
  function selToggleKey(kind, id) {
    const k = selKeyOf(kind, id);
    const arr = Array.isArray(S.selKeys) ? S.selKeys : (S.selKeys = []);
    const i = arr.indexOf(k);
    if (i >= 0) arr.splice(i, 1); else arr.push(k);
  }
  function selValidItems() {
    const out = [];
    for (const k of (S.selKeys || [])) {
      const p = String(k).split('|'); const kind = p[0], id = p.slice(1).join('|');
      if (kind === 'mem' && (S.data.memories || []).some(m => m.id === id)) out.push({ kind: 'mem', id });
      else if (kind === 'place' && (S.data.places || []).some(m => m.id === id)) out.push({ kind: 'place', id });
    }
    return out;
  }
  function selVisibleItems() {
    if (S.memView === 'place') return placeFiltered().map(x => ({ kind: 'place', id: x.m.id }));
    if (S.memView === 'timeline') return timelineItems().map(m => ({ kind: isPlace(m) ? 'place' : 'mem', id: m.id }));
    return [];
  }
  function selExit() { S.selMode = false; S.selKeys = []; }
  /* v54 — ☑️ 선택 모드 진입: 히스토리 엔트리 1개 push ('sel') → 뒤로가기(popstate) 시 선택 모드만 해제되고 현재 탭 유지 */
  function selEnterHist() {
    selHistPrevKey = (histLastKey === 'sel') ? '' : histLastKey;
    selHistDepth = 0;
    if (allowExit || !S.token) return;
    try { history.pushState({ ourlog: 'sel' }, ''); } catch (e) { }
    histLastKey = 'sel';
  }
  /* v54 — 현재 히스토리 맨 위 엔트리가 우리가 push 한 선택 모드 엔트리인지 */
  function selHistOnTop() {
    try { return !!(history.state && history.state.ourlog === 'sel'); } catch (e) { return false; }
  }
  /* v54 — ☑️ 선택 모드 해제 + 히스토리 정리 (취소·토글 끄기·홈 클릭·여행에 넣기 완료 공용)
     · 선택 모드 엔트리('sel')와 그 위로 쌈인 엔트리(모달 등)를 history.go(-n) 로 실제 소비한다
       → 잔여 엔트리 때문에 뒤로가기를 두 번 눌러야 하거나 엉뚱한 화면(종료 확인)으로 튀지 않는다.
     · 소비로 생기는 popstate 1회는 selHistSkipPops 로 무시하고 histLastKey 만 진입 직전 키로 복원. */
  function selExitClean() {
    selExit();
    const n = (selHistDepth || 0) + 1;
    selHistDepth = 0;
    if (allowExit || !S.token) return;
    if (selHistSkipPops > 0) return; // 이미 소비 중이면 중복 호출 무시
    selHistSkipPops += 1;
    histLastKey = '';
    try { history.go(-n); } catch (e) { selHistSkipPops = Math.max(0, selHistSkipPops - 1); }
  }
  function selToggleBtnHTML(id) {
    return `<button type="button" class="d-sel-toggle${S.selMode ? ' on' : ''}" data-act="sel-toggle-mode" id="${esc(id)}" aria-pressed="${S.selMode ? 'true' : 'false'}">☑️ ${S.selMode ? '선택 중' : '선택'}</button>`;
  }
  function selBarHTML() {
    if (!S.selMode) return '';
    const items = selValidItems();
    const vis = selVisibleItems();
    const allOn = vis.length > 0 && vis.every(it => selHas(it.kind, it.id));
    return `<div class="d-selbar" id="sel-bar" role="region" aria-label="선택한 항목 일괄 작업">
        <span class="d-selbar-cnt" id="sel-count"><b id="sel-count-n">${items.length}</b>개 선택</span>
        <button type="button" class="d-selbar-all" data-act="sel-all" id="sel-all-btn" aria-pressed="${allOn}">${allOn ? '전체 해제' : '전체 선택'}</button>
        <span class="d-selbar-sp"></span>
        <button type="button" class="d-selbar-cancel" data-act="sel-cancel" id="sel-cancel-btn">취소</button>
        <button type="button" class="d-selbar-go" data-act="sel-to-trip" id="sel-trip-btn"${items.length ? '' : ' disabled'}>🧳 여행에 넣기</button>
      </div>`;
  }
  function selDoneBannerHTML() {
    const d = S.selDone; if (!d) return '';
    return `<div class="d-seldone" id="sel-done-banner" role="status">
        <span class="d-seldone-txt" id="sel-done-txt">✅ ${d.count}개 항목을 ‘${esc(d.tripTitle || '여행')}’에 넣었어요</span>
        <button type="button" class="d-seldone-go" data-act="sel-done-open" id="sel-done-open-btn">여행 보기 ›</button>
        <button type="button" class="d-seldone-x" data-act="sel-done-close" id="sel-done-close-btn" aria-label="안내 닫기">✕</button>
      </div>`;
  }

  /* ── 🧳 일반 기록 → 여행 변환 ── */
  function convRegionOf(m) {
    const t = ([m.sido, m.sigungu].filter(Boolean).join(' ') || String(m.location || '')).trim();
    return t.slice(0, 80);
  }
  function convOverlapPlaces(start, end) {
    const s = TRIP_YMD_RE.test(String(start || '')) ? start : '';
    const e = (TRIP_YMD_RE.test(String(end || '')) && end >= s) ? end : s;
    if (!s) return [];
    return (S.data.places || []).filter(pl => {
      const ds = memoryDate(pl);
      return TRIP_YMD_RE.test(ds) && ds >= s && ds <= e;
    });
  }
  function openTripConvert(id) {
    const m = (S.data.memories || []).find(x => x.id === id);
    if (!m) { toast('기록을 찾을 수 없어요', true); return; }
    // v55 — `여행` 태그·여러 날 기록(isTravelMemory)도 일반 기록이면 그대로 __trip__ 으로 변환한다
    const start0 = TRIP_YMD_RE.test(String(m.start_date || '')) ? m.start_date : todayKST();
    const end0 = (TRIP_YMD_RE.test(String(m.end_date || '')) && m.end_date >= start0) ? m.end_date : start0;
    S.tripConvert = {
      id: m.id, title: String(m.title || '').slice(0, 80), start: start0, end: end0, region: convRegionOf(m),
      backModal: (S.modal && S.modal.type === 'mem-view') ? Object.assign({}, S.modal, { zoom: false, photoIdx: 0 }) : null,
      busy: false,
    };
    S.modal = { type: 'trip-convert', id: m.id };
    pushHist('modal:trip-convert');
    renderModal();
  }
  function tripConvertModalHTML(m) {
    const d = S.tripConvert; if (!d) return '';
    const dis = d.busy ? 'disabled' : '';
    const mm = memMemoParts(m.memo);
    const memoLen = String(mm.memo || '').length;
    const memoShort = String(mm.memo || '').replace(/\s+/g, ' ').trim();
    const memoPrev = memoShort ? (memoShort.length > 60 ? memoShort.slice(0, 60) + '…' : memoShort) : '';
    const photoN = (m.photos || []).length;
    const subN = subsFor(m.id).length;
    const overl = convOverlapPlaces(d.start, d.end);
    const regionTxt = d.region || '지역 없음';
    const authorTxt = shownAuthor(m.author_label) || currentAuthor();
    const locTxt = String(m.location || '').trim();
    const noteCap = memoLen > CONV_NOTE_MAX;
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-conv-modal" id="trip-convert-modal" role="dialog" aria-modal="true" aria-labelledby="trip-convert-title">
      <div class="modal-head"><h3 class="modal-title" id="trip-convert-title">🗓️ 일정표로 전환</h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="trip-convert-close-x" ${dis}>✕</button></div>
      <div class="modal-body">
        <div class="d-conv-src"><span class="d-conv-srclbl">전환 원본 · 일반 기록</span><b id="trip-convert-src-title">${esc(m.title || '기록')}</b><small id="trip-convert-src-meta">${esc(rangeLabel(m))}${locTxt ? ' · 📍 ' + esc(locTxt) : ''}</small></div>
        <div class="field"><label for="conv-title">여행 제목 <span class="d-req">*</span></label><input class="input" id="conv-title" type="text" maxlength="80" data-cv="title" value="${esc(d.title)}" autocomplete="off" ${dis}></div>
        <div class="d-conv-dates">
          <div class="field"><label for="conv-start">출발일 <span class="d-req">*</span></label><input class="input" id="conv-start" type="date" data-cv="start" value="${esc(d.start)}" ${dis}></div>
          <div class="field"><label for="conv-end">도착일</label><input class="input" id="conv-end" type="date" data-cv="end" value="${esc(d.end)}" ${dis}></div>
        </div>
        <div class="d-conv-preview" id="conv-preview">
          <div class="d-conv-pvhead">🧳 함께 가져와요 <small>원본 기록을 그대로 일정표로 바꿔요 · 같은 기록 id 라서 댓글·하트·사진이 이어져요</small></div>
          <ul class="d-conv-list">
            <li id="conv-pv-photos">📷 사진 <b>${photoN}장</b>${photoN ? '' : ' <small>(없음)</small>'}</li>
            <li id="conv-pv-author">✍️ 작성자 <b>${esc(authorTxt)}</b></li>
            <li id="conv-pv-memo">📝 메모 <b>${memoLen}자</b>${memoPrev ? ` · “${esc(memoPrev)}”` : ' <small>(없음)</small>'}${noteCap ? ` <small>· 여행 메모에는 ${CONV_NOTE_MAX}자까지 보관</small>` : ''}</li>
            <li id="conv-pv-region">📍 지역 <b>${esc(regionTxt)}</b></li>
            <li id="conv-pv-subs">🧩 기존 세부 기록 <b>${subN}개</b>${subN ? ' · 그대로 이 여행에 붙어요' : ' <small>(없음)</small>'}</li>
            <li id="conv-pv-places">🍽️ 기간이 겹치는 맛집 <b>${overl.length}곳</b>${overl.length ? ` · 날짜로 자동 연결: ${esc(overl.slice(0, 4).map(p => p.title || '맛집').join(', '))}${overl.length > 4 ? ` 외 ${overl.length - 4}곳` : ''}` : ' <small>(없음)</small>'}</li>
          </ul>
        </div>
        <div class="d-hint" id="trip-convert-hint">전환하면 이 기록은 타임라인 대신 🧳 여행 탭에 보이고, 여행 일정·준비물·동선·요약을 바로 쓸 수 있어요.</div>
        <div class="modal-foot">
          <button type="button" class="btn" data-act="modal-close" id="trip-convert-cancel-btn" ${dis}>취소</button>
          <button type="button" class="btn btn-primary" data-act="trip-convert-save" id="conv-save-btn" ${dis}>${d.busy ? '전환 중…' : '🗓️ 일정표로 전환하기'}</button>
        </div>
      </div>
    </div></div>`;
  }
  let tripConvBusy = false;
  async function saveTripConvert() {
    const d = S.tripConvert; if (!d || d.busy || tripConvBusy) return;
    const m = (S.data.memories || []).find(x => x.id === d.id);
    if (!m) { toast('기록을 찾을 수 없어요', true); return; }
    const title = String(d.title || '').trim();
    if (!title) { toast('여행 제목을 입력해 주세요', true); return; }
    if (title.length > 80) { toast('여행 제목은 80자 이하로 입력해 주세요', true); return; }
    if (!TRIP_YMD_RE.test(String(d.start || ''))) { toast('출발일을 선택해 주세요', true); return; }
    const end = TRIP_YMD_RE.test(String(d.end || '')) ? d.end : d.start;
    if (end < d.start) { toast('도착일이 출발일보다 빨라요', true); return; }
    const region = String(d.region || '').trim().slice(0, 80);
    const mm = memMemoParts(m.memo);
    let note = String(mm.memo || '').trim();
    if (note.length > CONV_NOTE_MAX) note = note.slice(0, CONV_NOTE_MAX - 1) + '…';
    const memo = tripMemoEncode({ start: d.start, end, region, note, plan: [], checklist: [], pin: !!mm.pin });
    if (memo.length > 5000) { toast('메모가 너무 길어요 · 여행 메모를 조금 줄여 주세요', true); return; }
    const co = placeRecordCoords(m);
    // 제자리 변환: 같은 id 의 tag 만 __trip__ 로 — 사진·하트·댓글·세부 기록(parentId)이 그대로 이어진다
    const payload = {
      id: m.id, title, start_date: d.start, end_date: end, location: region ? region.slice(0, 200) : null,
      tag: TRIP_TAG, author_label: m.author_label || currentAuthor(), memo,
      sido: null, sigungu: null, lat: co ? co.lat : null, lng: co ? co.lng : null,
    };
    d.busy = true; tripConvBusy = true; renderModalKeepScroll();
    try {
      const r = await saveDateMemory(payload);
      if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : r && r.error === 'date_range' ? '도착일이 출발일보다 빨라요' : '여행으로 바꾸지 못했어요');
      d.busy = false; S.tripConvert = null;
      await loadData();
      if ((S.data.trips || []).some(x => x.id === m.id)) {
        S.modal = { type: 'trip-view', id: m.id };
        histLastKey = ''; pushHist('modal:trip-view');
      } else S.modal = null;
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      toast(`‘${title}’을(를) 여행으로 바꿨어요 · 🧳 여행 탭에 추가됐어요`);
    } catch (e) {
      if (e instanceof AuthError) { tripConvBusy = false; authLost(); return; }
      d.busy = false;
      try { await loadData(); } catch (e2) { }
      if (S.tripConvert === d) renderModal();
      toast(e && e.message ? e.message : '여행으로 바꾸지 못했어요', true);
    } finally { tripConvBusy = false; }
  }

  /* v58 — 일반 여행 기록(isTravelMemory)을 제자리 __trip__ 으로 전환 (id 그대로 · 사진·세부 기록·댓글·하트 유지).
     · 여행에 넣기(연결만 하기)와 여행 연결 드롭다운 저장에서 공용으로 쓴다.
     · 모드를 이미 __trip__ 이면 아무것도 하지 않고 성공을 돌려준다. */
  async function convertMemoryToTripRecord(m) {
    if (!m) return { ok: false, error: '기록을 찾을 수 없어요' };
    if (isTrip(m)) return { ok: true, id: m.id, already: true };
    if (!isTravelMemory(m)) return { ok: false, error: '여행 기록이 아니에요' };
    const t = tripParse(m);
    let start = TRIP_YMD_RE.test(String(t.start || '')) ? t.start : '';
    if (!TRIP_YMD_RE.test(start)) { const d = memoryDate(m); if (TRIP_YMD_RE.test(String(d || ''))) start = d; }
    if (!TRIP_YMD_RE.test(start)) start = todayKST();
    let end = TRIP_YMD_RE.test(String(t.end || '')) ? t.end : start;
    if (end < start) end = start;
    const title = String(m.title || '여행').trim().slice(0, 80) || '여행';
    const region = convRegionOf(m).slice(0, 80);
    const mm = memMemoParts(m.memo);
    let note = String(mm.memo || '').trim();
    if (note.length > CONV_NOTE_MAX) note = note.slice(0, CONV_NOTE_MAX - 1) + '…';
    const memo = tripMemoEncode({ start, end, region, note, plan: [], checklist: [], pin: !!mm.pin });
    if (memo.length > 5000) return { ok: false, error: '메모가 너무 길어 일정표형 여행으로 전환할 수 없어요' };
    const co = placeRecordCoords(m);
    const payload = {
      id: m.id, title, start_date: start, end_date: end, location: region ? region.slice(0, 200) : null,
      tag: TRIP_TAG, author_label: m.author_label || currentAuthor(), memo,
      sido: null, sigungu: null, lat: co ? co.lat : null, lng: co ? co.lng : null,
    };
    const r = await saveDateMemory(payload);
    if (!r || !r.ok) return { ok: false, error: (r && r.error === 'too_long') ? '입력한 내용이 너무 길어요' : '일정표형 여행으로 전환하지 못했어요' };
    return { ok: true, id: m.id };
  }
  /* 여행 연결 대상 id 가 아직 __trip__ 이 아닌 일반 여행 기록이면 제자리 전환한다(아니면 그대로 통과) */
  async function convertTravelMemTargetIfNeeded(tripId) {
    if (!tripId) return { ok: true, converted: false };
    if ((S.data.trips || []).some(x => x.id === tripId)) return { ok: true, converted: false };
    const m = (S.data.memories || []).find(x => x.id === tripId && isTravelMemory(x));
    if (!m) return { ok: true, converted: false };
    const r = await convertMemoryToTripRecord(m);
    return r.ok ? { ok: true, converted: true, title: m.title || '여행' } : { ok: false, error: r.error };
  }

  /* ── 🔗 여행에 넣기 (단건 · 다건 공용 피커) ── */
  function tripPickSourceItem(it) {
    if (!it) return null;
    const list = it.kind === 'place' ? (S.data.places || []) : (S.data.memories || []);
    const m = list.find(x => x.id === it.id); if (!m) return null;
    const isPl = it.kind === 'place';
    const p = isPl ? placeParse(m) : null;
    const sp = itemTripDateSpan(m);
    const co = placeRecordCoords(m);
    const icon = isPl ? placeCatIcon(p.cat) : tagEmoji(m.tag);
    const title = String(m.title || (isPl ? '맛집' : '기록'));
    const region = isPl ? (p.address || placeRegionText(m)) : regionLine(m);
    const memo = isPl ? placeMemoText(m, p) : memMemoParts(m.memo).memo;
    const photos = (m.photos || []).length;
    return { kind: it.kind, id: it.id, m, isPl, p, icon, title, region, memo, photos, s: sp.s || '', e: sp.e || sp.s || '', coords: co };
  }
  function tripPickItems() {
    const p = S.tripPick; if (!p) return [];
    const raw = p.kind === 'single' ? [{ kind: p.srcKind, id: p.srcId }] : (p.items || []);
    return raw.map(tripPickSourceItem).filter(Boolean);
  }
  function tripPickDateRange(items) {
    let mn = '', mx = '';
    for (const it of items) {
      if (TRIP_YMD_RE.test(it.s)) { if (!mn || it.s < mn) mn = it.s; }
      const e = TRIP_YMD_RE.test(it.e) ? it.e : it.s;
      if (TRIP_YMD_RE.test(e)) { if (!mx || e > mx) mx = e; }
    }
    const start = mn || todayKST();
    return { start, end: (mx && mn && mx >= mn) ? mx : start };
  }
  function tripPickNewDefaults(items) {
    const rng = tripPickDateRange(items);
    const sidos = [...new Set(items.map(it => String(it.m.sido || '').trim()).filter(Boolean))];
    const sigus = [...new Set(items.map(it => String(it.m.sigungu || '').trim()).filter(Boolean))];
    let title = '', region = '';
    if (items.length === 1) {
      const it = items[0];
      title = it.title.slice(0, 80);
      region = ([it.m.sido, it.m.sigungu].filter(Boolean).join(' ') || String(it.m.location || it.region || '')).trim().slice(0, 80);
    } else {
      if (sidos.length === 1 && sigus.length === 1) { title = `${sigus[0]} 여행`; region = `${sidos[0]} ${sigus[0]}`; }
      else if (sidos.length === 1) { title = `${sidos[0]} 여행`; region = sidos[0]; }
      else title = `${shortDate(rng.start)} 여행`;
      region = region.slice(0, 80);
    }
    return { title: title.slice(0, 80), start: rng.start, end: rng.end, region };
  }
  function tripPickTrips() {
    const today = todayKST();
    return tripAllEntries(today); // v58 — __trip__ + 일반 여행 기록(isTravelMemory): 다가오는/진행 중 → 지난 순
  }
  function openTripPick(opts) {
    const o = opts || {};
    const kind = o.kind === 'multi' ? 'multi' : 'single';
    const items = kind === 'multi' ? (o.items || []).slice() : [{ kind: o.srcKind === 'place' ? 'place' : 'mem', id: o.srcId }];
    if (!items.length) { toast('선택한 기록이 없어요', true); return; }
    const backModal = (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view')) ? Object.assign({}, S.modal, { zoom: false, photoIdx: 0 }) : null;
    const trips = tripPickTrips();
    let tripId = o.tripId || '';
    if (!tripId && trips.length === 1) tripId = trips[0].m.id; // 여행이 하나뿐이면 미리 골라 둔다
    S.tripPick = {
      kind, srcKind: items[0].kind, srcId: items[0].id, items,
      mode: o.mode === 'sub' ? 'sub' : 'link', tripId, keepOriginal: true,
      backModal: backModal || o.backModal || null, busy: false, progress: '',
    };
    S.modal = { type: 'trip-pick' };
    pushHist('modal:trip-pick');
    renderModal();
  }
  function tripPickDupInfo(tripRec, items, memTarget) {
    const t = tripParse(tripRec);
    const out = { already: 0, linkedOther: 0, sameSub: 0 };
    const subs = subsFor(tripRec.id);
    for (const it of items) {
      if (!it) continue;
      const m = it.m;
      const st = tripLinkState(m, tripRec.id, t);
      // v58 — 일반 여행 기록 대상은 날짜 겹침(자동 연결)을 ‘이미 연결됨’으로 세지 않는다(상세는 __sub__ 목록만 보여 줌)
      if (st === 'explicit' || (!memTarget && st === 'auto')) out.already++;
      const meta = itemTripMeta(m);
      if (meta.tripId && meta.tripId !== tripRec.id) out.linkedOther++;
      const ds = TRIP_YMD_RE.test(it.s) ? it.s : '';
      if (subs.some(x => String(x.s.title || '').trim() === String(m.title || '').trim() && (!ds || x.s.date === ds))) out.sameSub++;
    }
    return out;
  }
  function tripPickModalHTML() {
    const p = S.tripPick; if (!p) return '';
    const items = tripPickItems();
    const dis = p.busy ? 'disabled' : '';
    const n = items.length;
    const rng = tripPickDateRange(items);
    const nights = diffDaysDs(rng.end, rng.start);
    const rngTxt = nights > 0 ? `${shortDate(rng.start)} ~ ${shortDate(rng.end)} · ${nights}박 ${nights + 1}일` : fullDateLabel(rng.start);
    let srcHtml;
    if (p.kind === 'single' && items[0]) {
      const it = items[0];
      const memoFlat = String(it.memo || '').replace(/\s+/g, ' ').trim();
      srcHtml = `<div class="d-tp-src" id="trip-pick-src">
          <span class="d-tp-srcico" aria-hidden="true">${it.icon}</span>
          <div class="d-tp-srcbody">
            <b id="trip-pick-src-title">${esc(it.title)}</b>
            <small id="trip-pick-src-meta">${esc([it.isPl ? '맛집 기록' : '기록', it.s ? (it.e > it.s ? `${shortDate(it.s)} ~ ${shortDate(it.e)}` : shortDate(it.s)) : '', it.region, it.photos ? `📷 ${it.photos}장` : ''].filter(Boolean).join(' · '))}</small>
            ${memoFlat ? `<small class="d-tp-srcmemo">📝 ${esc(memoFlat.slice(0, 70))}${memoFlat.length > 70 ? '…' : ''}</small>` : ''}
          </div>
        </div>`;
    } else {
      const names = items.slice(0, SEL_DONE_LIMIT).map(it => `<span class="d-tp-name">${it.icon} ${esc(it.title)}</span>`).join('');
      srcHtml = `<div class="d-tp-src" id="trip-pick-src">
          <div class="d-tp-srcbody">
            <b id="trip-pick-src-title">${n}개 항목 선택됨</b>
            <small id="trip-pick-src-meta">🗓️ ${esc(rngTxt)}${items[0] && items[0].region ? ' · 📍 ' + esc(items[0].region) : ''}</small>
            <span class="d-tp-names" id="trip-pick-names">${names}${n > SEL_DONE_LIMIT ? `<span class="d-tp-name more">외 ${n - SEL_DONE_LIMIT}개</span>` : ''}</span>
          </div>
        </div>`;
    }
    const trips = tripPickTrips();
    const rows = trips.map(x => {
      const t = x.t; const on = p.tripId === x.m.id;
      const r = tripRangeText(t);
      const regTxt = x.mem ? (regionLine(x.m) || String(x.m.location || '').trim()) : t.region;
      // v58 — 일반 여행 기록(isTravelMemory)은 컴팩트 `📝 기록` 배지로 __trip__ 과 구분한다
      const memBadge = x.mem ? `<span class="d-tp-membadge" id="tp-trip-membadge-${esc(x.m.id)}">📝 기록</span>` : '';
      return `<button type="button" class="d-tp-trip${on ? ' on' : ''}" data-act="trip-pick-trip" data-id="${esc(x.m.id)}" id="tp-trip-${esc(x.m.id)}" role="radio" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(x.m.title || '여행')} ${on ? '선택됨' : '선택'}">
          <span class="d-tp-radio${on ? ' on' : ''}" aria-hidden="true">${on ? '✓' : ''}</span>
          <span class="d-tp-tripbody"><span class="d-tp-titlerow"><b>${esc(x.m.title || '여행')}</b>${memBadge}</span><small>${esc(r || '날짜 미정')}${regTxt ? ' · 📍 ' + esc(regTxt) : ''}</small></span>
        </button>`;
    }).join('');
    const tripRec = trips.find(x => x.m.id === p.tripId);
    let extra = '';
    if (tripRec) {
      const dup = tripPickDupInfo(tripRec.m, items, !!tripRec.mem);
      const isSub = p.mode === 'sub';
      const targetTitle = tripRec.m.title || '여행';
      const modeBtns = `<div class="d-tp-modes" id="trip-pick-modes" role="group" aria-label="넣는 방법">
          <button type="button" class="d-tp-mode${!isSub ? ' on' : ''}" data-act="trip-pick-mode" data-val="link" id="trip-pick-mode-link" aria-pressed="${!isSub}"><b>🔗 연결만 하기</b><small>기존 tripId 연결 · 날짜와 상관없이 이 여행 DAY 카드·동선에 바로 보여요 · 원본 그대로</small></button>
          <button type="button" class="d-tp-mode${isSub ? ' on' : ''}" data-act="trip-pick-mode" data-val="sub" id="trip-pick-mode-sub" aria-pressed="${isSub}"><b>🧩 세부 기록으로 추가</b><small>이 여행의 세부 기록(__sub__)으로 날짜·장소·좌표·메모·사진을 복사해 넣어요</small></button>
        </div>`;
      let opt = '';
      if (isSub) {
        const dupBits = [];
        if (dup.already) dupBits.push(`이미 이 여행에 연결된 항목 ${dup.already}개`);
        if (dup.sameSub) dupBits.push(`같은 이름·날짜의 세부 기록 ${dup.sameSub}개`);
        // v58 — 일반 여행 기록 대상은 기록 그대로 두고 __sub__(parentId=m.id)만 붙는다
        const memSubNote = tripRec.mem ? `<div class="d-tp-linknote" id="trip-pick-mem-subnote">🧩 ‘${esc(targetTitle)}’은(는) 기록 그대로 두고 세부 기록만 붙여요 · 이 기록 상세의 DAY별 세부 기록에 바로 보여요</div>` : '';
        opt = `${memSubNote}<div class="d-tp-subopts" id="trip-pick-subopts">
            <label class="d-tp-keep" id="trip-pick-keep-wrap"><input type="checkbox" id="trip-pick-keep-chk" data-cvp="keepOriginal" ${p.keepOriginal ? 'checked' : ''} ${dis}><span><b>원본 기록도 그대로 남겨 두기</b><small id="trip-pick-keep-hint">${p.keepOriginal ? '원본은 그대로 두고 세부 기록만 새로 만들어요' : '원본은 휴지통으로 이동해요 · ⚙️ 설정 → 휴지통에서 되살릴 수 있어요'}</small></span></label>
            ${dupBits.length ? `<div class="d-tp-warn" id="trip-pick-dup-note" role="note">⚠️ ${esc(dupBits.join(' · '))} — 세부 기록으로 추가하면 두 번 보여요${p.keepOriginal ? '' : ' · 원본은 휴지통으로 가요'}</div>` : ''}
          </div>`;
      } else if (tripRec.mem) {
        // v58 — 「연결만 하기」 + 일반 여행 기록: 저장 시 대상을 제자리 __trip__ 으로 전환해 연결한다
        opt = `<div class="d-tp-linknote d-tp-convnote" id="trip-pick-convnote">🧳 ‘${esc(targetTitle)}’은(는) 여행 기록이에요 · 넣으면서 ‘${esc(targetTitle)}’을(를) 일정표형 여행으로 함께 전환해 연결할까요?<small>넣기를 누르면 자동 전환 · 메모·사진·세부 기록·댓글·하트는 그대로 남아요</small></div>`;
      } else {
        opt = `<div class="d-tp-linknote" id="trip-pick-linknote">🔗 ‘${esc(targetTitle)}’에 날짜와 상관없이 명시 연결해요 (tripId)${dup.linkedOther ? ` · 다른 여행에 연결됐던 ${dup.linkedOther}개는 이 여행으로 옮겨져요` : ''}${(dup.already && !dup.linkedOther) ? ' · 이미 연결된 항목은 그대로 유지돼요' : ''}</div>`;
      }
      extra = modeBtns + opt;
    }
    const newDef = tripPickNewDefaults(items);
    const newRng = newDef.end > newDef.start ? `${newDef.start} ~ ${newDef.end}` : newDef.start;
    const applyLabel = n > 1 ? `${n}개 여행에 넣기` : '여행에 넣기';
    return `<div class="modal-backdrop" data-act="modal-backdrop"><div class="modal d-trip-pick-modal" id="trip-pick-modal" role="dialog" aria-modal="true" aria-labelledby="trip-pick-title">
        <div class="modal-head"><h3 class="modal-title" id="trip-pick-title">🧳 ${n > 1 ? `${n}개 여행에 넣기` : '여행에 넣기'}</h3><button type="button" class="icon-btn" data-act="modal-close" aria-label="닫기" id="trip-pick-close-x" ${dis}>✕</button></div>
        <div class="modal-body">
          ${srcHtml}
          <div class="d-tp-new" id="trip-pick-new-wrap">
            <button type="button" class="d-tp-newbtn" data-act="trip-pick-new" id="trip-pick-new-btn" ${dis}>＋ ${n > 1 ? '선택한 기록으로 새 여행 만들기' : '새 여행으로 만들기'}</button>
            <div class="d-hint" id="trip-pick-new-hint">제목 ‘${esc(newDef.title)}’ · 🗓️ ${esc(newRng)} 로 여행 만들기를 미리 채워 열어요 · 여행을 만들면 ${n}개 항목이 바로 연결돼요</div>
          </div>
          <div class="d-tp-sec"><h4 class="d-tp-sechead">기존 여행에 넣기</h4>
            ${trips.length ? `<div class="d-tp-trips" id="trip-pick-trips" role="radiogroup" aria-label="기존 여행 선택">${rows}</div>` : `<div class="d-tp-empty" id="trip-pick-empty">아직 여행이 없어요 · 위에서 새 여행을 먼저 만들어 보세요</div>`}
            ${extra}
          </div>
          ${p.progress ? `<div class="d-progress" id="trip-pick-progress">${esc(p.progress)}</div>` : ''}
          <div class="modal-foot">
            <button type="button" class="btn" data-act="modal-close" id="trip-pick-cancel-btn" ${dis}>취소</button>
            <button type="button" class="btn btn-primary" data-act="trip-pick-save" id="trip-pick-save-btn" ${(!tripRec || p.busy) ? 'disabled' : ''}>${p.busy ? '넣는 중…' : (tripRec ? applyLabel : '여행을 골라 주세요')}</button>
          </div>
        </div>
      </div></div>`;
  }
  function openTripCreateFromPick() {
    const p = S.tripPick; if (!p || p.busy) return;
    const items = tripPickItems(); if (!items.length) { toast('넣을 항목이 없어요', true); return; }
    const def = tripPickNewDefaults(items);
    const itemsRef = items.map(it => ({ kind: it.kind, id: it.id }));
    S.tripDraft = {
      id: null, title: def.title, start: def.start, end: def.end, region: def.region, note: '', plan: [], checklist: [], chkAdd: '',
      author_label: currentAuthor(), pin: false, busy: false,
      afterPick: { items: itemsRef, single: p.kind === 'single' },
    };
    S.modal = { type: 'trip-edit' };
    pushHist('modal:trip-edit');
    renderModal();
  }
  /* 기존 여행에 「연결만(tripId 명시)」 — 기존 v46 봉투 옵셔널 키 그대로 · 모든 컬럼(lat/lng 포함) 보존 */
  async function linkItemToTrip(tripId, kind, id) {
    const isPlace = kind === 'place';
    const list = isPlace ? (S.data.places || []) : (S.data.memories || []);
    const m = list.find(x => x.id === id); if (!m) return null;
    let payload;
    if (isPlace) {
      const p = placeParse(m);
      const co = placeRecordCoords(m);
      const meta = itemTripMeta(m);
      const urlInLoc = /(?:^|;)url=/.test(String(m.location || ''));
      const memoField = placeMemoEncode(p.memo, p.address, (!urlInLoc && p.url) ? p.url : '', { tripId, tripEx: (meta.tripEx || []).filter(x => x !== tripId), pin: p.pin });
      payload = {
        id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
        sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
        tag: PLACE_TAG, author_label: m.author_label || null, memo: memoField || null,
        lat: co ? co.lat : null, lng: co ? co.lng : null,
      };
    } else {
      const mm = memMemoParts(m.memo);
      const co = placeRecordCoords(m);
      const memo = memMemoEncode(mm.memo, tripId, (mm.tripEx || []).filter(x => x !== tripId), mm.pin, mm.placeAddr, memExtraOfParts(mm));
      payload = {
        id: m.id, title: m.title || '', start_date: m.start_date || null, end_date: m.end_date || null,
        sido: m.sido || null, sigungu: m.sigungu || null, location: m.location || null,
        tag: m.tag || null, author_label: m.author_label || null, memo: memo || null,
        lat: co ? co.lat : null, lng: co ? co.lng : null,
      };
    }
    if (String(payload.memo || '').length > 5000) throw new Error('메모가 너무 길어 여행에 연결할 수 없어요');
    const r = await saveDateMemory(payload);
    if (!r || !r.ok) throw new Error(r && r.error === 'too_long' ? '입력한 내용이 너무 길어요' : '여행 연결을 저장하지 못했어요');
    return r.memory || payload;
  }
  /* 사진 복사 — 일반 기록·맛집 사진(bytea)을 읽어 새 세부 기록에 다시 넣는다 */
  async function copyPhotosToMemory(srcPhotos, newId) {
    let done = 0;
    for (const ph of (srcPhotos || [])) {
      try {
        const full = await rpc('ledger_date_photo_get', { p_token: S.token, p_id: ph.id, p_thumb: false });
        if (!full || !full.ok || !full.data) continue;
        let thumbB64 = null;
        try {
          const th = await rpc('ledger_date_photo_get', { p_token: S.token, p_id: ph.id, p_thumb: true });
          if (th && th.ok && th.data) thumbB64 = th.data;
        } catch (e) { }
        const rr = await rpc('ledger_date_photo_add', {
          p_token: S.token, p_memory_id: newId, p_data: full.data, p_thumb: thumbB64,
          p_mime: full.mime || 'image/jpeg', p_width: full.width || null, p_height: full.height || null,
        });
        if (rr && rr.ok) done++;
      } catch (e) { /* 사진 한 장 실패는 나머지 계속 */ }
    }
    return done;
  }
  /* 선택한 여행의 __sub__ 로 복사 추가 — 날짜(여행 기간 밖이면 기간 안으로 보정)·장소·주소·좌표·메모·사진 */
  async function addItemAsSub(tripRec, kind, id, keepOriginal) {
    const t = tripParse(tripRec);
    const ts = TRIP_YMD_RE.test(String(t.start || '')) ? t.start : '';
    const te = (ts && TRIP_YMD_RE.test(String(t.end || '')) && t.end >= ts) ? t.end : ts;
    const isPlace = kind === 'place';
    const list = isPlace ? (S.data.places || []) : (S.data.memories || []);
    const m = list.find(x => x.id === id); if (!m) return { ok: false };
    const sp = itemTripDateSpan(m);
    let ds = TRIP_YMD_RE.test(String(sp.s || '')) ? sp.s : todayKST();
    if (ts && te) { if (ds < ts) ds = ts; else if (ds > te) ds = te; }
    const p = isPlace ? placeParse(m) : null;
    const mm = isPlace ? null : memMemoParts(m.memo);
    const co = placeRecordCoords(m);
    const title = String(m.title || (isPlace ? '맛집' : '기록')).slice(0, 80);
    const placeName = String(isPlace ? (m.title || '') : (m.location || m.title || '')).trim().slice(0, 100);
    const addr = String(isPlace ? (p.address || '') : (mm.placeAddr || '')).trim().slice(0, 150);
    const memoText = String(isPlace ? placeMemoText(m, p) : (mm.memo || '')).trim().slice(0, 4000);
    const kindCode = isPlace ? (p.cat === '맛집' ? 'meal' : p.cat === '카페' ? 'cafe' : p.cat === '술집' ? 'bar' : 'sight') : 'sight';
    const sido = (m.sido && SIDO_SET.has(m.sido)) ? m.sido : '';
    const sigungu = sido ? String(m.sigungu || '') : '';
    const env = subMemoEncode({ parentId: tripRec.id, time: '', place: placeName, memo: memoText, lat: co ? co.lat : null, lng: co ? co.lng : null, kind: kindCode, addr, sido, sigungu });
    if (env.length > 5000) throw new Error('메모가 너무 길어 세부 기록으로 넣을 수 없어요');
    const author = String(m.author_label || '').trim() || currentAuthor();
    const r = await saveDateMemory({ title, start_date: ds, end_date: null, sido: null, sigungu: null, location: null, tag: SUB_TAG, author_label: author, memo: env }, { author });
    if (!r || !r.ok) throw new Error('세부 기록으로 넣지 못했어요');
    const newId = (r.memory && r.memory.id) || null;
    let copied = 0;
    if (newId && (m.photos || []).length) copied = await copyPhotosToMemory(m.photos, newId);
    if (!keepOriginal) {
      const envT = isPlace
        ? trashEnvelope('place', PLACE_TAG, m.memo || '')
        : trashEnvelope('memory', m.tag || '', m.memo || '', { subCount: subsFor(m.id).length });
      const r2 = await saveDateMemory(trashRecordPayload(m, envT));
      if (!r2 || !r2.ok) throw new Error('원본을 휴지통으로 옮기지 못했어요 (세부 기록은 추가됐어요)');
    }
    return { ok: true, id: newId, photos: copied };
  }
  async function applyTripItemsToTrip(tripRec, items, mode, keepOriginal, onProgress) {
    let count = 0, subCount = 0, photoCount = 0, failCount = 0, lastErr = null;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (typeof onProgress === 'function') onProgress(`${i + 1}/${items.length} 처리 중…`);
      try {
        if (mode === 'sub') {
          const r = await addItemAsSub(tripRec, it.kind, it.id, keepOriginal);
          if (r && r.ok) { count++; subCount++; photoCount += r.photos || 0; } else failCount++;
        } else {
          const r = await linkItemToTrip(tripRec.id, it.kind, it.id);
          if (r) count++; else failCount++;
        }
      } catch (e) {
        if (e instanceof AuthError) throw e;
        failCount++; lastErr = e;
      }
    }
    return { count, subCount, photoCount, failCount, lastErr };
  }
  let tripPickBusy = false;
  async function saveTripPick() {
    const p = S.tripPick; if (!p || p.busy || tripPickBusy) return;
    // v58 — 대상은 __trip__ 뿐 아니라 일반 여행 기록(isTravelMemory)도 될 수 있다
    const target = tripPickTrips().find(x => x.m.id === p.tripId);
    if (!target) { toast('여행을 먼저 골라 주세요', true); return; }
    const tripRec = target.m;
    const targetIsMem = !!target.mem;
    // 자기 자신(일반 여행 기록 대상이 선택 항목에 섞인 경우)은 제외 — 전환한 봉투를 덮어쓰지 않게
    const items = tripPickItems().map(it => ({ kind: it.kind, id: it.id })).filter(it => !(it.kind === 'mem' && it.id === tripRec.id));
    if (!items.length) { toast('넣을 항목이 없어요', true); return; }
    p.busy = true; p.progress = ''; tripPickBusy = true; renderModalKeepScroll();
    const single = p.kind === 'single';
    const backModal = p.backModal;
    const modeSub = p.mode === 'sub';
    const willConvert = targetIsMem && !modeSub;
    try {
      /* v58 — 일반 여행 기록을 대상으로 「연결만 하기」: 넣기 전에 대상을 제자리 __trip__ 으로 전환(id 유지 · 사진·세부 기록·댓글·하트 그대로) */
      if (willConvert) {
        p.progress = `‘${tripRec.title || '여행'}’을(를) 일정표형 여행으로 전환 중…`; renderModalKeepScroll();
        const cr = await convertMemoryToTripRecord(tripRec);
        if (!cr || !cr.ok) throw new Error((cr && cr.error) || '일정표형 여행으로 전환하지 못했어요');
      }
      const res = await applyTripItemsToTrip(tripRec, items, p.mode, p.keepOriginal, msg => { if (S.tripPick === p) { p.progress = msg; renderModalKeepScroll(); } });
      if (!res.count) throw new Error((res.lastErr && res.lastErr.message) || '여행에 넣지 못했어요');
      const tripTitle = tripRec.title || '여행';
      p.busy = false; tripPickBusy = false;
      S.tripPick = null;
      await loadData();
      const tripStill = (S.data.trips || []).some(x => x.id === tripRec.id);
      const memStill = !tripStill && targetIsMem && (S.data.memories || []).some(x => x.id === tripRec.id && isTravelMemory(x));
      const convSuffix = willConvert ? ' · 일정표형 여행으로 전환했어요' : '';
      let toastMsg;
      if (single) {
        const src = items[0];
        const srcT = (src.kind === 'place' ? (S.data.places || []) : (S.data.memories || [])).find(x => x.id === src.id);
        const nm = (srcT && srcT.title) || '기록';
        toastMsg = modeSub ? `‘${nm}’을(를) ‘${tripTitle}’ 세부 기록으로 넣었어요` : `‘${nm}’을(를) ‘${tripTitle}’에 연결했어요`;
        toastMsg += convSuffix;
        if (res.failCount) toastMsg += ` · ${res.failCount}개는 실패`;
        if (res.photoCount) toastMsg += ` · 📷 사진 ${res.photoCount}장 복사`;
        const backOk = backModal && ((backModal.type === 'mem-view' && (S.data.memories || []).some(x => x.id === backModal.id)) || (backModal.type === 'place-view' && (S.data.places || []).some(x => x.id === backModal.id)));
        if (backOk) S.modal = Object.assign({}, backModal, { zoom: false, photoIdx: 0 });
        else if (tripStill) S.modal = { type: 'trip-view', id: tripRec.id };
        else if (memStill) S.modal = { type: 'mem-view', id: tripRec.id, photoIdx: 0, zoom: false };
        else S.modal = null;
        histLastKey = '';
      } else {
        toastMsg = `${res.count}개 항목을 '${tripTitle}'에 넣었어요` + convSuffix;
        if (res.failCount) toastMsg += ` · ${res.failCount}개는 실패`;
        selExitClean(); // v53 · v54 — 선택 모드 해제 + 'sel'·모달 엔트리 소비
        S.selDone = { tripId: tripRec.id, tripTitle, count: res.count, mem: memStill };
        S.modal = null; histLastKey = '';
      }
      const y = window.scrollY;
      render(); window.scrollTo(0, y);
      toast(toastMsg);
    } catch (e) {
      tripPickBusy = false;
      if (e instanceof AuthError) { authLost(); return; }
      p.busy = false; p.progress = '';
      try { await loadData(); } catch (e2) { }
      if (S.tripPick === p) renderModal();
      toast(e && e.message ? e.message : '여행에 넣지 못했어요', true);
    }
  }

  /* ═══════════════ events ═══════════════ */
  let acting = false;
  const GUARDED = new Set(['draft-save', 'mem-delete', 'logout', 'dday-save', 'dday-delete', 'sched-save', 'sched-delete', 'shift-save', 'shift-delete', 'shift-bulk-save', 'place-save', 'trip-save', 'trip-delete', 'trip-end-toggle', 'sub-save', 'sub-delete', 'sub-move', 'trash-restore', 'trash-purge', 'trash-empty', 'trip-dup-save', 'stay-save', 'stay-delete', 'cand-save', 'cand-delete', 'cand-place', 'sub-to-cand', 'sub-done', 'sub-sort-apply', 'trip-convert-save', 'trip-pick-save', 'sub-quick-save', 'outlink-day-set']);

  async function handleAct(act, el) {
    if (acting && GUARDED.has(act)) return;
    // v36 — 펼침 FAB 메뉴가 열린 상태에서 다른 동작(메뉴 항목·탭 이동 등)을 누르면 먼저 닫는다
    if (S.fabOpen && act !== 'fab-toggle' && act !== 'fab-close') setFabOpen(false);
    switch (act) {
      case 'logout': {
        acting = true;
        try { await rpc('ledger_logout', { p_token: S.token }); } catch (e) { }
        finally { acting = false; }
        localStorage.removeItem(DATE_TOKEN_KEY);
        localStorage.removeItem(USER_CACHE_KEY);
        clearPhotoCache(); closeDraftCleanup();
        clearRandomTimer(); hideUndoToast();
        S.token = null; S.modal = null; S.ddayDraft = null; S.schedDraft = null; S.shiftDraft = null; S.shiftBulk = null; S.memQuery = ''; S.memYear = 'all'; S.memMonth = 'all'; S.memAuthor = 'all'; S.memTag = 'all'; S.statsYear = null; S.random = null;
        S.memView = 'timeline'; S.mapStep = 1; S.mapSido = null; S.mapSidoPrev = null; S.mapSigungu = null; S.mapFocusMem = null;
        S.calYm = null; S.calSel = null;
        S.tripSub = 'trip'; S.tripDraft = null; S.fabOpen = false; S.filterOpen = false; S.placeBack = null; S.memBack = null;
        S.mapMode = 'color'; S.pinsFilter = 'all'; S.pinsSelected = null; S.recapYear = null; // v70
        pinsNearbyReset(); // v71
        S.tripConvert = null; S.tripPick = null; S.selMode = false; S.selKeys = []; S.selDone = null; // v53
        S.tlTripOpen = {}; // v64
        S.tlType = 'all'; S.tripAddSheet = false; S.tlPlaceGroup = null; // v67 · v72
        selHistDepth = 0; selHistPrevKey = ''; selHistSkipPops = 0; // v54
        S.userKey = null; S.userName = null; S.users = null;
        S.data = { memories: [], ddays: [], comments: [], hearts: [], wishes: [], schedules: [], shifts: [], checks: [], places: [], rates: [], trips: [], subs: [], trashes: [] };
        S.checkCat = 'all'; S.checkAddCat = '기타'; S.placeStatus = 'all'; S.placeCat = 'all'; S.placeQuery = ''; S.placeFilterOpen = false; cleanupPlaceDraft(); cleanupSubDraft();
        if (S.photoBatch) for (const p of S.photoBatch.photos || []) { try { URL.revokeObjectURL(p.url); } catch (e) { } }
        S.courseDraft = null; S.courseSearch = null; S.photoBatch = null; S.routeDraft = null; stopSummaryTimer(); summaryCardSeq++; S.summaryDraft = null;
        S.gsQuery = ''; S.gsFilter = 'all'; S.gsPinOnly = false; S.dupDraft = null;
        exitConfirmOpen = false; allowExit = false; histLastKey = '';
        render();
        break;
      }
      case 'notif-open': { S.modal = { type: 'notif' }; pushHist('modal:notif'); renderModal(); break; }
      case 'gsearch-open': { S.gsQuery = ''; S.gsFilter = 'all'; S.gsPinOnly = false; S.modal = { type: 'gsearch' }; pushHist('modal:gsearch'); renderModal(); break; }
      case 'gs-filter': {
        const v = el.dataset.val;
        S.gsFilter = GS_FILTERS.some(f => f.v === v) ? v : 'all';
        gsRefreshUI();
        break;
      }
      case 'gs-pinonly': { S.gsPinOnly = !S.gsPinOnly; gsRefreshUI(); break; }
      case 'gs-clear': { S.gsQuery = ''; const inp = $('#gsearch-input'); if (inp) inp.value = ''; gsRefreshUI(); break; }
      case 'gs-open': {
        const kind = String(el.dataset.kind || ''), id = String(el.dataset.id || '');
        if (!id) break;
        if (kind === 'mem') { S.modal = { type: 'mem-view', id, photoIdx: 0, zoom: false, from: 'gsearch' }; pushHist('modal:gs-view'); renderModal(); }
        else if (kind === 'place') { S.modal = { type: 'place-view', id, from: 'gsearch', tripId: null, photoIdx: 0, zoom: false }; pushHist('modal:gs-view'); renderModal(); }
        else if (kind === 'trip') { S.modal = { type: 'trip-view', id, from: 'gsearch' }; pushHist('modal:gs-view'); renderModal(); }
        else if (kind === 'sub') {
          const rec0 = (S.data.subs || []).find(x => x.id === id) || null;
          const sp0 = rec0 ? subParse(rec0) : null;
          if (sp0 && isStaySub(sp0)) openStayEdit({ id, from: 'gsearch' });
          else if (sp0 && isCandSub(sp0)) openCandEdit({ id, from: 'gsearch' });
          else openSubEdit({ id });
        }
        break;
      }
      case 'notif-mark-all': { markAllNotifRead(); keepScrollRender(); toast('모든 알림을 읽음 처리했어요'); break; }
      case 'notif-open-item': { openNotifItem(el.dataset.id); break; }
      case 'pick-active-user': {
        if (!setActiveUser(el.dataset.val)) break;
        if (S.modal && S.modal.type === 'user-select') { S.modal = null; histLastKey = ''; }
        render();
        tryConsumeOpenParam(); // v61 — 공유 링크(?open=)로 들어왔으면 사용자 선택 후 상세 모달을 연다
        toast(`${S.activeUserName}으로 기록해요`);
        break;
      }
      case 'mem-add': {
        if (S.fabOpen) setFabOpen(false);
        if (mapActive() && S.mapSido) {
          openMemoryEdit(null, S.mapSido === OVERSEAS ? { sido: OVERSEAS } : { sido: S.mapSido, sigungu: S.mapSigungu || '' });
        } else openMemoryEdit(null);
        break;
      }
      case 'mem-photo-add': {
        if (S.fabOpen) setFabOpen(false);
        const inp = $('#mem-photo-exif-input');
        if (inp) { try { inp.value = ''; } catch (e) { } inp.click(); }
        break;
      }
      case 'mem-camera-add': {
        // 📸 바로 찍어 기록하기 — 숨은 카메라 input(capture="environment") 을 연다
        if (S.fabOpen) setFabOpen(false);
        const inp = $('#mem-photo-camera-input');
        if (inp) { try { inp.value = ''; } catch (e) { } inp.click(); }
        break;
      }
      /* ── v35 우측 하단 플로팅 + 버튼(스피드 다이얼) ── v36 탭별 컨텍스트 FAB ── */
      case 'fab-toggle': {
        const cfg = fabConfig();
        if (!cfg || (cfg.kind !== 'menu' && cfg.kind !== 'main')) break; // 직접 실행 탭은 메뉴 없이 바로 동작한다 (v66: 타임라인 kind='main' 도 메뉴)
        if (S.fabOpen) { setFabOpen(false); histLastKey = ''; }
        else { setFabOpen(true); pushHist('fab'); }
        break;
      }
      case 'fab-close': { if (S.fabOpen) { setFabOpen(false); histLastKey = ''; } break; }
      /* ── v35 타임라인 필터 열기/닫기 ── */
      case 'filter-toggle': { S.filterOpen = !S.filterOpen; keepScrollRender(); break; }
      /* v66 — 홈 배너「다른 알림 N개 더 보기 ▾」펼침/접힘 (S.extraBannersOpen 유지) */
      case 'banners-toggle': { S.extraBannersOpen = !S.extraBannersOpen; keepScrollRender(); break; }
      case 'place-filter-toggle': { S.placeFilterOpen = !S.placeFilterOpen; placeRefreshUI(); break; }
      /* v56 — 상세 모달 공통 ⋯ 더보기 메뉴 열기/닫기 (하나만 열린다) */
      case 'dv-more-toggle': {
        const wrap = el.closest('.d-dv-more');
        const menu = wrap ? wrap.querySelector('.d-dv-menu') : null;
        const willOpen = !!(menu && menu.hidden);
        dvMenuClose();
        if (menu && willOpen) { menu.hidden = false; el.setAttribute('aria-expanded', 'true'); }
        break;
      }
      /* ── 🧳 여행 ── */
      /* ── v70 — 🗺️ 지도 보기 전환(🎨 색칠 지도 | 📍 다녀온 핀) · 핀 탭 미니 카드 · 상세 열기 ── */
      case 'map-mode': {
        const v = el.dataset.val === 'pins' ? 'pins' : 'color';
        if (S.mapMode === v) break;
        S.mapMode = v; S.pinsSelected = null;
        if (v !== 'pins') pinsNearbyReset(); // v71 — 색칠 지도로 돌아가면 가까운 순 상태 정리
        if (S.fabOpen) setFabOpen(false);
        keepScrollRender();
        scrollToMap();
        break;
      }
      /* v71 — 🧭 가까운 순 토글: 현재 위치 1회 조회 → 거리순 목록/파란 점, 다시 누르면 기본 핀 지도로 복귀 */
      case 'pins-nearby': {
        if (window.OurLogPins && window.OurLogPins.nearbyToggle) window.OurLogPins.nearbyToggle();
        break;
      }
      case 'pins-filter': {
        const v = pinsFilterOf(el.dataset.val);
        if (S.pinsFilter === v) break;
        S.pinsFilter = v; S.pinsSelected = null;
        keepScrollRender();
        scrollToMap();
        break;
      }
      case 'pins-tap': {
        const id = String(el.dataset.pinId || '');
        if (!id) break;
        pinsSelectUI(id, true);
        break;
      }
      /* v71 — 거리순 목록 항목 탭: 핀 강조(+지도 이동) 뒤 해당 상세 모달을 바로 연다 */
      case 'pins-near-open': {
        const nid = String(el.dataset.pinId || el.dataset.id || '');
        if (nid) pinsSelectUI(nid, true);
        /* fallthrough → 바로 아래 pins-open 이 상세 모달을 연다 */
      }
      case 'pins-open': {
        const kind = String(el.dataset.kind || ''), id = String(el.dataset.id || ''), pid = String(el.dataset.parentId || '');
        if (!id) break;
        if (kind === 'place') { S.modal = { type: 'place-view', id, photoIdx: 0, zoom: false, from: 'pins', tripId: null }; pushHist('modal:pins-view'); renderModal(); }
        else if (kind === 'mem') { S.modal = { type: 'mem-view', id, photoIdx: 0, zoom: false, from: 'pins' }; pushHist('modal:pins-view'); renderModal(); }
        else if (kind === 'trip') { S.modal = { type: 'trip-view', id, from: 'pins' }; pushHist('modal:pins-view'); renderModal(); }
        else if (kind === 'sub') {
          const parentId = pid || (() => { const rec = (S.data.subs || []).find(x => x.id === id); return rec ? (subParse(rec).parentId || '') : ''; })();
          if (parentId) { S.modal = { type: 'trip-view', id: parentId, from: 'pins' }; pushHist('modal:pins-view'); renderModal(); }
        }
        break;
      }
      case 'trip-sub': {
        const v = el.dataset.val === 'map' ? 'map' : 'trip';
        if (S.fabOpen) setFabOpen(false);
        S.memView = 'trip'; S.tripSub = v;
        if (v === 'map') ensureMapSelection();
        pushHist('view:trip:' + v);
        render();
        if (v === 'map') scrollToMap(); else window.scrollTo(0, 0);
        break;
      }
      case 'trip-add': openTripCreate(); break;
      case 'trip-open': openTripView(el.dataset.id); break;
      /* v64 — 🧳 타임라인 여행 묶음 카드 DAY·기간 외 칩 펼침/접힘 (그 자리에서 · S.tlTripOpen 유지 · 다시 그려도 안 닫힘) */
      case 'tl-trip-day': {
        const tid = String(el.dataset.tripId || ''), key = String(el.dataset.key || '');
        if (!tid || !key) break;
        if (!S.tlTripOpen) S.tlTripOpen = {};
        const k = tid + '|' + key;
        if (S.tlTripOpen[k]) delete S.tlTripOpen[k]; else S.tlTripOpen[k] = true;
        keepScrollRender();
        break;
      }
      case 'trip-edit': openTripEdit(el.dataset.id); break;
      case 'trip-cancel': closeModal(); break;
      case 'trip-save': acting = true; try { await saveTripDraft(); } finally { acting = false; } break;
      case 'trip-delete': acting = true; try { await deleteTrip(el.dataset.id); } finally { acting = false; } break;
      case 'trip-check-toggle': await toggleTripCheck(el.dataset.id, Number(el.dataset.idx)); break;
      /* v67 — 🏁 여행 끝내기 / ↩️ 다시 여행 중 */
      case 'trip-end-toggle': acting = true; try { await setTripEnded(el.dataset.id, String(el.dataset.ended || '') !== '1'); } finally { acting = false; } break;
      /* v67 — 트리플 스타일 여행 상세: 날짜별 미니 지도 핀 탭(해당 카드 강조 + 스크롤) · ⋯ 메뉴 접힘 섹션 열기 · 뷰 모드 전환 · ＋ 이 날에 추가 시트 */
      case 'trip-map-pin': {
        const tgt = String(el.dataset.target || '');
        const host = document.getElementById('trip-view-modal');
        if (!tgt || !host) break;
        const card = document.getElementById(tgt);
        host.querySelectorAll('.d-tl-hl').forEach(x => x.classList.remove('d-tl-hl'));
        host.querySelectorAll('.d-daymap-pin.on').forEach(x => x.classList.remove('on'));
        const pin = el.classList.contains('d-daymap-pin') ? el : host.querySelector('.d-daymap-pin[data-target="' + (window.CSS && CSS.escape ? CSS.escape(tgt) : tgt) + '"]');
        if (pin) pin.classList.add('on');
        if (card) {
          card.classList.add('d-tl-hl');
          try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { try { card.scrollIntoView(); } catch (e2) { } }
        }
        break;
      }
      case 'trip-fold-open': {
        const fid = String(el.dataset.fold || '');
        dvMenuClose();
        const det = fid ? document.getElementById(fid) : null;
        if (det) { det.open = true; try { det.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { try { det.scrollIntoView(); } catch (e2) { } } }
        break;
      }
      case 'trip-view-mode': {
        const tid = String(el.dataset.id || '');
        const v = el.dataset.val === 'record' ? 'record' : el.dataset.val === 'compare' ? 'compare' : 'plan';
        if (!tid) break;
        dvMenuClose();
        if (!S.planMode) S.planMode = {};
        S.planMode[tid] = v;
        renderModalKeepScroll();
        break;
      }
      case 'trip-day-add-open': {
        S.tripAddSheet = !S.tripAddSheet;
        renderModalKeepScroll();
        break;
      }
      case 'trip-day-add-close': { if (S.tripAddSheet) { S.tripAddSheet = false; renderModalKeepScroll(); } break; }
      /* ── v50 — 📋 여행 코스·체크리스트 복제 ── */
      case 'trip-dup-open': openTripDup(el.dataset.kind === 'trip' ? 'trip' : 'mem', el.dataset.id); break;
      case 'trip-dup-cancel': closeModal(); break;
      case 'trip-dup-save': acting = true; try { await saveTripDup(); } finally { acting = false; } break;
      case 'trip-linked-add': {
        // v38 — 여행 상세 빈 상태의 「＋ 기록 추가」: 이 여행 출발일을 시작일로 새 기록 폼을 연다 (v46: tripId 도 자동 선택)
        const tr = (S.data.trips || []).find(x => x.id === el.dataset.id);
        const tt = tr ? tripParse(tr) : null;
        openMemoryEdit(null, { start_date: tripDefaultDate(tt), tripId: el.dataset.id, fromTripId: el.dataset.id });
        break;
      }
      /* ── v46 — 여행↔기록·맛집 연동 ── */
      case 'trip-add-place': {
        const tr = (S.data.trips || []).find(x => x.id === el.dataset.id);
        const tt = tr ? tripParse(tr) : null;
        const ds = TRIP_YMD_RE.test(String(el.dataset.date || '')) ? String(el.dataset.date) : tripDefaultDate(tt);
        openPlaceEdit(null, { tripId: el.dataset.id, start_date: ds });
        break;
      }
      case 'trip-add-mem': {
        const tr = (S.data.trips || []).find(x => x.id === el.dataset.id);
        const tt = tr ? tripParse(tr) : null;
        const ds = TRIP_YMD_RE.test(String(el.dataset.date || '')) ? String(el.dataset.date) : tripDefaultDate(tt);
        openMemoryEdit(null, { start_date: ds, tripId: el.dataset.id, fromTripId: el.dataset.id });
        break;
      }
      case 'trip-link-picker': {
        if (!(S.data.trips || []).some(x => x.id === el.dataset.id)) break;
        S.modal = { type: 'trip-link-picker', tripId: el.dataset.id };
        pushHist('modal:trip-link-picker');
        renderModal();
        break;
      }
      case 'trip-link-toggle': await toggleTripLinkItem(el.dataset.tripId, el.dataset.kind, el.dataset.id); break;
      case 'trip-open-from-item': {
        // 상세 모달(맛집·기록)의 🧳 여행 배지 → 여행 상세로 이동, 닫으면 원래 상세 모달로 복귀
        const tid = el.dataset.id;
        const back = (S.modal && (S.modal.type === 'place-view' || S.modal.type === 'mem-view')) ? Object.assign({}, S.modal) : null;
        if (back) { back.zoom = false; back.photoIdx = 0; }
        if ((S.data.trips || []).some(x => x.id === tid)) { openTripView(tid, back); break; }
        // v58 — 아직 전환되지 않은 일반 여행 기록에 명시 연결된 경우(전환 전 데이터 호환)는 그 기록 상세로
        if ((S.data.memories || []).some(x => x.id === tid)) {
          S.modal = { type: 'mem-view', id: tid, photoIdx: 0, zoom: false };
          histLastKey = ''; pushHist('modal:view'); renderModal();
        }
        break;
      }
      case 'trip-plan-add': {
        const d = S.tripDraft; if (!d || d.busy) break;
        const day = Math.max(1, Number(el.dataset.day) || 1);
        d.plan.push({ day, text: '' });
        renderModalKeepScroll();
        // v37: 일정 행 추가 후 새 입력란 자동 포커스(키보드 자동 팝업) 제거
        break;
      }
      case 'trip-plan-del': {
        const d = S.tripDraft; if (!d || d.busy) break;
        const i = Number(el.dataset.idx); if (!(i >= 0 && i < d.plan.length)) break;
        d.plan.splice(i, 1); renderModalKeepScroll();
        break;
      }
      case 'trip-chk-add': {
        const d = S.tripDraft; if (!d || d.busy) break;
        const text = String(d.chkAdd || '').trim();
        if (!text) { toast('체크리스트 항목을 입력해 주세요', true); const inp = $('#trip-chk-add-input'); if (inp) { try { inp.focus(); } catch (e) { } } break; }
        if (d.checklist.length >= 80) { toast('체크리스트 항목은 80개까지 넣을 수 있어요', true); break; }
        d.checklist.push({ text, done: false }); d.chkAdd = '';
        renderModalKeepScroll();
        // v37: 체크리스트 항목 추가 후 입력란 자동 포커스(키보드 자동 팝업) 제거
        break;
      }
      case 'trip-chk-toggle': {
        const d = S.tripDraft; if (!d || d.busy) break;
        const i = Number(el.dataset.idx); if (!d.checklist[i]) break;
        d.checklist[i].done = !d.checklist[i].done; renderModalKeepScroll();
        break;
      }
      case 'trip-chk-del': {
        const d = S.tripDraft; if (!d || d.busy) break;
        const i = Number(el.dataset.idx); if (!d.checklist[i]) break;
        d.checklist.splice(i, 1); renderModalKeepScroll();
        break;
      }
      case 'locate-now': {
        await locateNowForDraft();
        break;
      }
      /* ── v52 — 🔍 전 폼 공통 장소 검색 · 📍 현재 위치 · 📷 EXIF 추천 · 🕒 최근/자주 칩 · ⚡ 지금 여기 기록 · 🧭 동선 정렬 ── */
      /* ── v53 — 🧳 일반 기록→여행 변환 · 여행에 넣기 · 목록 다중 선택 ── */
      case 'mem-to-trip-open': openTripConvert(el.dataset.id); break;
      case 'trip-convert-save': acting = true; try { await saveTripConvert(); } finally { acting = false; } break;
      case 'trip-pick-open': openTripPick({ kind: 'single', srcKind: el.dataset.kind === 'place' ? 'place' : 'mem', srcId: el.dataset.id }); break;
      case 'trip-pick-trip': {
        const p = S.tripPick; if (!p || p.busy) break;
        const id = el.dataset.id || '';
        // v59 — 피커 목록은 __trip__ + 일반 여행 기록을 함께 보여 주므로 둘 다 선택할 수 있게 한다
        const okTrip = (S.data.trips || []).some(x => x.id === id) || (S.data.memories || []).some(x => x.id === id && isTravelMemory(x));
        if (!okTrip) break;
        p.tripId = id;
        renderModalKeepScroll();
        break;
      }
      case 'trip-pick-mode': {
        const p = S.tripPick; if (!p || p.busy) break;
        p.mode = el.dataset.val === 'sub' ? 'sub' : 'link';
        renderModalKeepScroll();
        break;
      }
      case 'trip-pick-new': openTripCreateFromPick(); break;
      case 'trip-pick-save': acting = true; try { await saveTripPick(); } finally { acting = false; } break;
      case 'sel-toggle-mode': {
        if (S.fabOpen) setFabOpen(false);
        if (S.selMode) { selExitClean(); keepScrollRender(); break; } // v54 — 켜져 있으면 끄기 + 선택 모드 엔트리 소비
        S.selMode = true;
        S.selKeys = [];
        S.selDone = null;
        selEnterHist(); // v54 — 선택 모드 진입: 히스토리 엔트리 1개 push (뒤로가기 → 선택 모드만 해제)
        keepScrollRender();
        break;
      }
      case 'sel-toggle': {
        const kind = el.dataset.kind === 'place' ? 'place' : 'mem';
        const id = el.dataset.id || '';
        if (!S.selMode || !id) break;
        selToggleKey(kind, id);
        keepScrollRender();
        break;
      }
      case 'sel-all': {
        if (!S.selMode) break;
        const vis = selVisibleItems();
        const allOn = vis.length > 0 && vis.every(it => selHas(it.kind, it.id));
        S.selKeys = allOn ? [] : vis.map(it => selKeyOf(it.kind, it.id));
        keepScrollRender();
        break;
      }
      case 'sel-cancel': {
        if (S.selMode) { selExitClean(); keepScrollRender(); } // v54 — 해제 + 선택 모드 엔트리 소비
        break;
      }
      case 'sel-to-trip': {
        if (!S.selMode) break;
        const items = selValidItems();
        if (!items.length) { toast('여행에 넣을 항목을 먼저 골라 주세요', true); break; }
        openTripPick({ kind: 'multi', items });
        break;
      }
      case 'sel-done-open': {
        const d0 = S.selDone; S.selDone = null;
        if (d0 && (S.data.trips || []).some(x => x.id === d0.tripId)) {
          S.modal = { type: 'trip-view', id: d0.tripId };
          histLastKey = ''; pushHist('modal:trip-view'); renderModal();
          break;
        }
        // v58 — 일반 여행 기록에 세부 기록으로 넣은 경우: 그 기록 상세(mem-view)로 이동
        if (d0 && (S.data.memories || []).some(x => x.id === d0.tripId)) {
          S.modal = { type: 'mem-view', id: d0.tripId, photoIdx: 0, zoom: false };
          histLastKey = ''; pushHist('modal:view'); renderModal();
          break;
        }
        toast('여행을 찾을 수 없어요', true); keepScrollRender(); break;
      }
      case 'sel-done-close': { S.selDone = null; keepScrollRender(); break; }
      case 'mem-here-add': {
        await openHereNow();
        break;
      }
      case 'here-switch': {
        await hereSwitch(el.dataset.to === 'sub' ? 'sub' : 'mem');
        break;
      }
      case 'pp-open': {
        const f = el.dataset.form || '';
        if (f === 'place') { runPlaceKakaoSearch().catch(handleErr); break; }
        if (!ppFormValid(f)) break;
        const st = ppState(f); st.open = !st.open; ppRedraw(f);
        break;
      }
      case 'pp-run': { await ppRunSearch(el.dataset.form || ''); break; }
      case 'pp-pick': ppPickSearch(el.dataset.form || '', Number(el.dataset.idx)); break;
      case 'pp-kdetail': openPlaceKdetail(Number(el.dataset.idx), el.dataset.form || 'place'); break;
      case 'pp-pick-near': ppPickNear(el.dataset.form || '', Number(el.dataset.idx)); break;
      case 'pp-pick-exif': ppPickExif(el.dataset.form || '', Number(el.dataset.idx)); break;
      case 'pp-chip': ppPickChip(el.dataset.form || '', el.dataset.src === 'freq' ? 'freq' : 'recent', Number(el.dataset.idx)); break;
      case 'pp-chip-del': {
        recentPlacesRemove(Number(el.dataset.idx));
        ppRedrawOpenForm();
        toast('최근 검색에서 지웠어요');
        break;
      }
      case 'pp-locate': { await ppLocate(el.dataset.form || ''); break; }
      case 'sub-sort-open': openSortPreview(el.dataset.parentId || ''); break;
      case 'sub-sort-cancel': { S.sortPreview = null; renderModalKeepScroll(); break; }
      case 'sub-sort-apply': { acting = true; try { await applySortPreview(el.dataset.parentId || ''); } finally { acting = false; } break; }
      case 'draft-wish': { await toggleDraftWish(); break; }
      case 'wish-toggle': { await toggleWish(); break; }
      case 'wish-delete': { await deleteWish(el.dataset.id); break; }
      case 'wish-convert': convertWish(el.dataset.id); break;
      case 'wish-open': openWishRegion(el.dataset.sido, el.dataset.sigungu); break;
      case 'heart-toggle': await toggleHeart(el.dataset.id); break;
      case 'comment-add': await addComment(el.dataset.id); break;
      case 'comment-delete': await deleteComment(el.dataset.id); break;
      case 'search-clear': { S.memQuery = ''; render(); const inp = $('#mem-search'); if (inp) { try { inp.focus(); } catch (e) { } } break; }
      case 'filter-reset': { S.memQuery = ''; S.memYear = 'all'; S.memMonth = 'all'; S.memAuthor = 'all'; S.memTag = 'all'; S.tlType = 'all'; S.tlPlaceGroup = null; render(); break; }
      /* v67 — 타임라인 유형별 모아보기 칩 (전체 · 일상 · 맛집 · 카페 · 여행 · 커스텀) */
      case 'tl-type': {
        const v = String(el.dataset.val || 'all');
        S.tlType = (v === 'all') ? 'all' : v;
        S.tlPlaceGroup = null; // v72 — 유형 칩을 누르면 장소별 필터는 풀린다
        if (S.selMode) selExit();
        keepScrollRender();
        break;
      }
      /* ── v72 — 📍 장소별 모아보기 ── */
      case 'places-open': {
        if (S.modal && S.modal.type === 'gsearch') { S.modal = null; histLastKey = ''; }
        openPlacesView();
        break;
      }
      case 'places-back': { S.memView = 'timeline'; pushHist('view:timeline'); render(); window.scrollTo(0, 0); break; }
      case 'places-goto': { gotoPlaceGroup(el.dataset.key || ''); break; }
      case 'stats-open': { openStatsModal(); break; }
      /* ── v70 — 🎄 '우리의 2026' 연말 결산 카드 (recap.js 모듈) ── */
      case 'recap-open': { openRecapModal(el.dataset.year || ''); break; }
      case 'recap-save-png': { recapSavePng(); break; }
      case 'recap-share': { await recapShare(); break; }
      case 'backup-export': { exportDataBackup(); break; }
      case 'backup-zip': { await exportZipBackup(); break; }
      case 'trash-open': { S.modal = { type: 'trash' }; pushHist('modal:trash'); renderModal(); break; }
      case 'undo-delete': {
        // v61 — 삭제 직후 5초 되돌리기 토스트 → 기존 휴지통 복원 로직 그대로 호출
        const uid = el.dataset.id;
        hideUndoToast();
        await restoreTrashItem(uid);
        break;
      }
      case 'share-open': { openShareSheet(el.dataset.kind, el.dataset.id); break; }
      case 'share-copy-link': {
        const d = S.shareDraft; if (!d) break;
        const url = shareLinkFor(d.id);
        const copied = await copyPlainText(url);
        toast(copied ? '공유 링크를 복사했어요' : '복사하지 못했어요 · 아래 주소를 길게 눌러 복사해 주세요', !copied);
        break;
      }
      case 'share-save-image': { shareSavePng(); break; }
      case 'trash-restore': { await restoreTrashItem(el.dataset.id); break; }
      case 'trash-purge': { await purgeTrashItem(el.dataset.id); break; }
      case 'trash-empty': { await emptyTrash(); break; }
      case 'stats-month': { statsJumpToMonth(Number(el.dataset.m)); break; }
      case 'random-open': { openRandomModal(); break; }
      case 'random-mode': { setRandomMode(el.dataset.val); break; }
      case 'random-draw': { randomDraw(); break; }
      case 'random-show-map': { randomShowOnMap(); break; }
      case 'random-wish': { await randomToggleWish(); break; }
      case 'random-to-cal': { randomToCalendar(); break; }
      /* ── 📝 같이 쓰는 체크리스트 ── */
      case 'check-open': { openCheckModal(el.dataset.from || '', el.dataset.id || ''); break; }
      case 'check-cat': {
        const v = el.dataset.val;
        S.checkCat = (v === 'all' || CHECK_CAT_MAP[v]) ? v : 'all';
        renderModalKeepScroll();
        break;
      }
      case 'check-add': await addCheckItem(); break;
      case 'check-toggle': await toggleCheckItem(el.dataset.id); break;
      case 'check-delete': await deleteCheckItem(el.dataset.id); break;
      case 'check-clear-done': await clearDoneChecks(); break;
      /* ── 🍽️ 맛집 기록 ── */
      case 'place-view': openPlaceDetail(el.dataset.id, el.dataset.from || 'page', el.dataset.tripId || null); break;
      case 'place-add': openPlaceEdit(null); break;
      case 'place-edit': openPlaceEdit(el.dataset.id); break;
      case 'place-cancel': closeModal(); break;
      case 'place-ksearch-run': runPlaceKakaoSearch().catch(handleErr); break;
      case 'place-kpick': pickPlaceKakaoResult(Number(el.dataset.idx)); break;
      case 'place-kdetail': openPlaceKdetail(Number(el.dataset.idx)); break;
      case 'place-kselect': selectPlaceKdetail(Number(el.dataset.idx)); break;
      case 'place-kdetail-close': closeModal(); break;
      case 'place-draft-cat': {
        if (!S.placeDraft || S.placeDraft.busy) break;
        const v = el.dataset.val; if (!PLACE_CAT_MAP[v]) break;
        S.placeDraft.cat = v; renderModalKeepScroll();
        break;
      }
      case 'place-draft-status': {
        if (!S.placeDraft || S.placeDraft.busy) break;
        const v = el.dataset.val === 'visited' ? 'visited' : 'want';
        S.placeDraft.status = v; renderModalKeepScroll();
        break;
      }
      case 'place-rate-toggle': {
        if (!S.modal || S.modal.type !== 'place-view') break;
        S.placeRateOpen = !S.placeRateOpen;
        applyPlaceRateOpen();
        break;
      }
      case 'place-status-toggle': await togglePlaceStatus(el.dataset.id); break;
      case 'place-rate-star': {
        const n = Math.max(1, Math.min(5, Number(el.dataset.val) || 0));
        if (S.modal && S.modal.type === 'place-view' && S.modal.id) await setPlaceRate(S.modal.id, { rating: n });
        break;
      }
      case 'place-rate-revisit': {
        const v = el.dataset.val; if (!PLACE_RATE_REVISIT[v]) break;
        if (S.modal && S.modal.type === 'place-view' && S.modal.id) await setPlaceRate(S.modal.id, { revisit: v });
        break;
      }
      case 'place-save': acting = true; try { await savePlaceDraft(); } finally { acting = false; } break;
      case 'place-delete': await deletePlace(el.dataset.id); break;
      case 'place-status': {
        const v = el.dataset.val;
        S.placeStatus = (v === 'visited' || v === 'want' || v === 'revisit') ? v : 'all';
        placeRefreshUI();
        break;
      }
      case 'place-cat': {
        const v = el.dataset.val;
        S.placeCat = (v === 'all' || PLACE_CAT_MAP[v]) ? v : 'all';
        placeRefreshUI();
        break;
      }
      case 'place-search-clear': {
        S.placeQuery = '';
        placeRefreshUI();
        const inp = $('#place-search'); if (inp) { try { inp.focus(); } catch (e) { } }
        break;
      }
      case 'photo-exif-repick': {
        // 새 기록 모달의 「📂 원본 파일로 다시 고르기」 — 같은 accept 없는 원본 파일 input 을 연다
        const inp = $('#mem-photo-exif-input');
        if (inp) { try { inp.value = ''; } catch (e) { } inp.click(); }
        break;
      }
      case 'mem-view': {
        const raw = String(el.dataset.val || '');
        // v67 — 맛집 탭 통합: 예전 맛집 뷰로 가는 버튼은 통합 타임라인 + 🍽️ 맛집 필터로 깔끔하게 연결
        if (raw === 'place') {
          if (S.fabOpen) setFabOpen(false);
          if (isDetailModalOpen()) closeDetailForTab();
          if (S.selMode) selExit();
          S.selDone = null;
          S.memView = 'timeline'; S.tlType = '맛집';
          pushHist('view:timeline');
          render(); window.scrollTo(0, 0);
          break;
        }
        const v = ['timeline', 'calendar', 'trip', 'dday', 'settings', 'map'].includes(raw) ? raw : 'timeline';
        const navV = v === 'map' ? 'trip' : v;
        const curNav = S.memView === 'map' ? 'trip' : S.memView;
        const detailOpen = isDetailModalOpen(); // v61 — 상세 모달이 열린 채 하단 탭을 누르면 닫고 바로 이동
        // 같은 탭을 다시 누르면 그대로 (단, 여행 탭의 색칠 지도 보기에서 ‘여행’을 누르면 일정 목록으로 돌아온다 · 상세 모달이 열려 있으면 닫고 이동)
        if (curNav === navV && !(navV === 'trip' && S.tripSub === 'map') && !detailOpen) break;
        if (S.fabOpen) setFabOpen(false);
        if (detailOpen) closeDetailForTab();
        const selWas = !!S.selMode; // v54 — 선택 모드에서 탭 이동: 'sel' 엔트리를 새 탭 엔트리로 교체
        if (S.selMode) selExit(); // v53 — 탭을 옮기면 선택 모드 해제
        S.selDone = null;
        S.memView = navV;
        S.tlPlaceGroup = null; // v72 — 탭 이동 시 장소별 필터 해제
        if (navV === 'trip') { S.tripSub = 'trip'; S.mapMode = 'color'; S.pinsSelected = null; pinsNearbyReset(); }
        if (navV === 'calendar') { const today = todayKST(); if (!S.calYm) S.calYm = today.slice(0, 7); if (!S.calSel) S.calSel = today; }
        const viewKey = 'view:' + navV + (navV === 'trip' ? ':' + S.tripSub : '');
        if (detailOpen) {
          // v61 — 방금 닫은 상세 모달 히스토리 엔트리를 새 탭 키로 교체해 잔여 엔트리를 남기지 않는다
          try { history.replaceState({ ourlog: viewKey }, ''); histLastKey = viewKey; } catch (e) { histLastKey = ''; pushHist(viewKey); }
        } else if (selWas && selHistOnTop()) {
          // v54 — 맨 위가 선택 모드 엔트리면 그 자리를 새 탭 키로 바꿔 잔여 엔트리를 남기지 않는다(뒤로가기 1회로 이전 화면)
          try { history.replaceState({ ourlog: viewKey }, ''); histLastKey = viewKey; } catch (e) { histLastKey = ''; pushHist(viewKey); }
        } else {
          if (selWas) histLastKey = ''; // v54 — 모달 엔트리가 위에 남아 있으면 새 탭 엔트리를 그대로 push
          pushHist(viewKey);
        }
        selHistDepth = 0;
        render();
        window.scrollTo(0, 0);
        break;
      }
      case 'home-stats-open': {
        // v61 — 홈 한 줄 통계 → 설정 탭으로 이동하며 통계 모달 열기
        if (S.selMode) selExit();
        S.selDone = null;
        if (S.fabOpen) setFabOpen(false);
        S.memView = 'settings';
        pushHist('view:settings');
        render();
        window.scrollTo(0, 0);
        openStatsModal();
        break;
      }
      case 'cal-prev': shiftCalMonth(-1); break;
      case 'cal-next': shiftCalMonth(1); break;
      case 'cal-today': { const today = todayKST(); S.calYm = today.slice(0, 7); S.calSel = today; keepScrollRender(); break; }
      case 'cal-day': {
        const ds = el.dataset.date;
        if (!ds || !/^\d{4}-\d{2}-\d{2}$/.test(ds)) break;
        S.calSel = ds; S.calYm = ds.slice(0, 7); keepScrollRender();
        // v72 — 날짜를 탭하면 잘린 일정명 대신 그 날의 전체 일정 목록 패널이 화면에 다 보이도록 부드럽게 올려 준다
        setTimeout(() => { const pnl = $('#cal-day-panel'); if (pnl) { try { revealElIfClipped(pnl, { gapTop: 10, gapBottom: 12 }); } catch (e) { try { pnl.scrollIntoView({ block: 'nearest' }); } catch (e2) { } } } }, 40);
        break;
      }
      case 'cal-ics': { exportCalendarIcs(); break; }
      case 'cal-dday-open': { openCalDday(el.dataset.id); break; }
      case 'sched-add': openSchedEdit(null, { start_date: S.calSel || todayKST() }); break;
      case 'sched-add-day': openSchedEdit(null, { start_date: S.calSel || todayKST() }); break;
      case 'sched-open': openSchedEdit(el.dataset.id); break;
      case 'sched-type': {
        if (!S.schedDraft) break;
        const v = el.dataset.val;
        if (!SCHED_TYPE_SET.has(v)) break;
        S.schedDraft.type = v; renderModalKeepScroll();
        break;
      }
      case 'sched-save': acting = true; try { await saveSchedDraft(); } finally { acting = false; } break;
      case 'sched-delete': acting = true; try { await deleteSched(el.dataset.id); } finally { acting = false; } break;
      case 'sched-to-memory': schedToMemory(el.dataset.id); break;
      case 'shift-bulk-open': openShiftBulk(); break;
      case 'shift-mode': {
        if (!S.shiftBulk) break;
        const v = el.dataset.val === 'pattern' ? 'pattern' : 'text';
        S.shiftBulk.mode = v; S.shiftBulk.preview = null; renderModalKeepScroll();
        break;
      }
      case 'shift-target': {
        if (!S.shiftBulk) break;
        const v = el.dataset.val === '교영' ? '교영' : '승민';
        S.shiftBulk.target = v; S.shiftBulk.preview = null; renderModalKeepScroll();
        break;
      }
      case 'shift-pattern-preset': {
        if (!S.shiftBulk) break;
        S.shiftBulk.pattern = el.dataset.val || '';
        S.shiftBulk.mode = 'pattern';
        S.shiftBulk.preview = null; renderModalKeepScroll();
        break;
      }
      case 'shift-preset-insert': {
        if (!S.shiftBulk) break;
        const val = el.dataset.val || '';
        if (S.shiftBulk.mode === 'pattern') {
          const cur = String(S.shiftBulk.pattern || '').trim();
          S.shiftBulk.pattern = cur ? (cur.replace(/[,\s]+$/, '') + ',' + val) : val;
        } else {
          const cur = String(S.shiftBulk.text || '');
          S.shiftBulk.text = cur ? (cur.replace(/\s+$/, '') + ' ' + val) : val;
        }
        S.shiftBulk.preview = null; renderModalKeepScroll();
        break;
      }
      case 'shift-preview': {
        const b = S.shiftBulk; if (!b) break;
        b.preview = computeShiftBulkPreview(b);
        refreshShiftBulkPreviewUI();
        break;
      }
      case 'shift-bulk-save': acting = true; try { await saveShiftBulk(); } finally { acting = false; } break;
      case 'shift-edit': openShiftEdit(el.dataset.id); break;
      case 'shift-edit-target': {
        if (!S.shiftDraft) break;
        const v = el.dataset.val === '교영' ? '교영' : '승민';
        S.shiftDraft.author_label = v; renderModalKeepScroll();
        break;
      }
      case 'shift-edit-code': {
        if (!S.shiftDraft) break;
        S.shiftDraft.title = el.dataset.val || ''; renderModalKeepScroll();
        break;
      }
      case 'shift-save': acting = true; try { await saveShiftDraft(); } finally { acting = false; } break;
      case 'shift-delete': acting = true; try { await deleteShift(el.dataset.id); } finally { acting = false; } break;
      case 'save-nickname': {
        const input = $('#set-nickname-input');
        const raw = input ? input.value.trim() : '';
        if (raw.length > 20) { toast('닉네임은 20자 이하로 입력해 주세요', true); break; }
        try { if (raw) localStorage.setItem(nicknameKey(), raw); else localStorage.removeItem(nicknameKey()); } catch (e) { }
        if (input) input.value = raw;
        keepScrollRender();
        toast(raw ? '닉네임을 저장했어요' : '닉네임을 비웠어요 · 계정 이름을 그대로 써요');
        break;
      }
      case 'home': {
        // 상단 로고 클릭: 타임라인 첫 화면으로 전환 + 필터 초기화 + 맨 위로 부드럽게 스크롤
        if (S.selMode) selExitClean(); // v53 · v54 — 선택 모드 해제 + 엔트리 소비
        S.selDone = null;
        S.memView = 'timeline';
        S.tripSub = 'trip';
        S.memQuery = ''; S.memYear = 'all'; S.memMonth = 'all'; S.memAuthor = 'all'; S.memTag = 'all'; S.tlType = 'all';
        S.mapFocusMem = null;
        if (S.fabOpen) setFabOpen(false);
        render();
        smoothScrollToY(0);
        break;
      }
      case 'dday-main-edit': openMainEdit(); break;
      case 'dday-add': openDdayEdit(null); break;
      case 'dday-edit': openDdayEdit(el.dataset.id); break;
      case 'dday-rep': {
        if (!S.ddayDraft) break;
        const val = el.dataset.val;
        if (val !== DD_MAIN && val !== DD_ANNUAL && val !== DD_ONCE) break;
        S.ddayDraft.repeat = val;
        if (val === DD_MAIN && !String(S.ddayDraft.title || '').trim()) S.ddayDraft.title = '처음 만난 날';
        renderModal();
        break;
      }
      case 'dday-save': acting = true; try { await saveDdayDraft(); } finally { acting = false; } break;
      case 'dday-delete': acting = true; try { await deleteDday(el.dataset.id); } finally { acting = false; } break;
      case 'map-sido-pick': {
        const sido = el.dataset.sido;
        if (!sido || !SIDO_SET.has(sido)) break;
        // 시·도를 고르면 '다음' 버튼을 기다리지 않고 바로 시·군·구 지도(2단계)로 자동 전환 + 부드럽게 스크롤
        S.mapSido = sido;
        S.mapSigungu = null;
        S.mapSidoPrev = sido;
        S.mapStep = 2;
        S.mapFocusMem = null;
        pushHist('map2');
        render();
        scrollElTop($('#map-step-2'), 10);
        break;
      }
      case 'map-next': {
        const sido = S.mapSido;
        if (!sido || sido === OVERSEAS || !SIDO_SET.has(sido)) break;
        S.mapStep = 2; S.mapSigungu = null; S.mapFocusMem = null; S.mapSidoPrev = sido;
        pushHist('map2');
        render(); scrollElTop($('#map-step-2'), 10);
        break;
      }
      case 'map-back': {
        S.mapStep = 1; S.mapSigungu = null; S.mapFocusMem = null;
        render(); scrollElTop($('#map-step-1'), 10);
        break;
      }
      case 'map-sigungu-pick': {
        const sido = el.dataset.sido || S.mapSido;
        const sg = el.dataset.sigungu || '';
        if (!sido || !SIDO_SET.has(sido)) break;
        S.mapSido = sido;
        if (sg) S.mapSigungu = sg;
        S.mapFocusMem = null;
        selectSigunguFlow(sido, sg);
        break;
      }
      case 'map-overseas': {
        if (S.mapSido === OVERSEAS) {
          S.mapSido = (S.mapSidoPrev && SIDO_SET.has(S.mapSidoPrev)) ? S.mapSidoPrev : null;
        } else {
          S.mapSidoPrev = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : null;
          S.mapSido = OVERSEAS;
        }
        S.mapStep = 1; S.mapSigungu = null; S.mapFocusMem = null;
        keepScrollRender();
        break;
      }
      case 'map-region-add': {
        if (!S.mapSido || S.mapSido === OVERSEAS) break;
        openMemoryEdit(null, { sido: S.mapSido, sigungu: S.mapSigungu || '' });
        break;
      }
      case 'map-overseas-add': openMemoryEdit(null, { sido: OVERSEAS }); break;
      case 'mem-show-map': {
        const id = el.dataset.id;
        const m = S.data.memories.find(x => x.id === id);
        if (!m || !regionLabel(m)) break;
        S.modal = null;
        S.memView = 'map';
        if (m.sido === OVERSEAS) {
          S.mapSidoPrev = (S.mapSido && SIDO_SET.has(S.mapSido)) ? S.mapSido : S.mapSidoPrev;
          S.mapSido = OVERSEAS; S.mapStep = 1; S.mapSigungu = null;
        } else {
          S.mapSido = m.sido; S.mapSidoPrev = m.sido; S.mapStep = 2;
          S.mapSigungu = (m.sigungu && sigunguNamesOf(m.sido).includes(m.sigungu)) ? m.sigungu : null;
        }
        S.mapFocusMem = id;
        pushHist(m.sido === OVERSEAS ? 'mapov' : 'map2');
        render(); scrollToMap();
        break;
      }
      case 'mem-open': {
        const id = el.dataset.id;
        closeDraftCleanup();
        // v38 — 여행 상세에서 연 기록이면 닫기·뒤로가기 시 직전 여행 상세로 복귀할 수 있게 from·tripId 를 기억한다
        const from = el.dataset.from || '';
        const tripId = el.dataset.tripId || '';
        if (S.subDay) delete S.subDay[id]; // v49 — 기록을 새로 열면 DAY 필터는 전체부터
        S.modal = (from === 'trip-view' && tripId)
          ? { type: 'mem-view', id, photoIdx: 0, zoom: false, from: 'trip-view', tripId }
          : { type: 'mem-view', id, photoIdx: 0, zoom: false };
        pushHist('modal:view');
        renderModal();
        break;
      }
      /* ── v47 — 🧩 세부 기록(__sub__): 여행 기록 상세·여행 탭 상세 공용 ── */
      case 'sub-add': {
        // v57 — 날짜별 「＋ 추가」 버튼은 해당 날짜(YYYY-MM-DD)를 sub-edit 날짜 입력칸에 자동으로 채운다
        openSubEdit({ parentKind: el.dataset.parentKind, parentId: el.dataset.parentId, date: el.dataset.date || '' });
        break;
      }
      case 'sub-edit': openSubEdit({ id: el.dataset.id }); break;
      case 'sub-cancel': closeModal(); break;
      case 'sub-save': acting = true; try { await saveSubDraft(); } finally { acting = false; } break;
      case 'sub-delete': acting = true; try { await deleteSub(el.dataset.id); } finally { acting = false; } break;
      /* ── v49 — 🧭 ↑↓ 순서 바꾸기 · DAY 필터 ── */
      case 'sub-move': acting = true; try { await moveSub(el.dataset.id, Number(el.dataset.dir)); } finally { acting = false; } break;
      /* ── v63 — ⏱️ 시간·체류시간·DAY 빠른 변경 시트 · 📅 기간 외 연결 DAY 배치 ── */
      case 'sub-quick-time': openQuickTime(el.dataset.id); break;
      case 'sub-quick-close': { S.quickTime = null; renderModalKeepScroll(); break; }
      case 'sub-quick-timeclear': { const q = S.quickTime; if (!q || q.busy) break; q.time = ''; renderModalKeepScroll(); break; }
      case 'sub-quick-stay': {
        const q = S.quickTime; if (!q || q.busy) break;
        const v = String(el.dataset.val == null ? '' : el.dataset.val);
        q.stayMin = v === '' ? null : Number(v);
        renderModalKeepScroll();
        break;
      }
      case 'sub-quick-day': {
        const q = S.quickTime; if (!q || q.busy) break;
        const ds = String(el.dataset.date || '');
        if (TRIP_YMD_RE.test(ds)) { q.date = ds; renderModalKeepScroll(); }
        break;
      }
      case 'sub-quick-save': acting = true; try { await saveQuickTime(); } finally { acting = false; } break;
      case 'outlink-day-set': acting = true; try { await moveOutLinkToDay(el.dataset.tripId, el.dataset.kind === 'place' ? 'place' : 'mem', el.dataset.id, el.dataset.date); } finally { acting = false; } break;
      case 'sub-day': {
        const pid = el.dataset.parentId; if (!pid) break;
        if (!S.subDay) S.subDay = {};
        S.subDay[pid] = el.dataset.val || 'all';
        S.sortPreview = null; // v52 — DAY 필터를 바꾸면 미리보기 접기
        S.tripAddSheet = false;
        renderModalKeepScroll();
        break;
      }
      /* ── v59 — 🏨 숙소는 sub-edit 숙소 모드로 통합 · 📍 가볼 후보 접이식 · 유형 세그먼트 · 📷 여행 사진 ── */
      case 'sub-mode': {
        const d = S.subDraft; if (!d || d.busy) break;
        const v = el.dataset.val === 'stay' ? 'stay' : 'plan';
        if ((d.mode || 'plan') === v) break;
        d.mode = v;
        if (v === 'stay' && !d.checkIn) {
          const base = TRIP_YMD_RE.test(String(d.date || '')) ? String(d.date) : '';
          if (base) { d.checkIn = base + 'T15:00'; d.checkOut = addDaysDs(base, 1) + 'T11:00'; }
        }
        d.search = { status: 'idle', results: [], error: '' };
        S.pp = {};
        renderModalKeepScroll();
        break;
      }
      case 'cand-toggle': {
        const pid = el.dataset.parentId; if (!pid) break;
        if (!S.candOpen) S.candOpen = {};
        S.candOpen[pid] = !S.candOpen[pid];
        renderModalKeepScroll();
        break;
      }
      case 'stay-add': openSubEdit({ parentKind: el.dataset.parentKind, parentId: el.dataset.parentId, mode: 'stay', date: el.dataset.date || '' }); break;
      case 'stay-edit': openSubEdit({ id: el.dataset.id, mode: 'stay' }); break;
      case 'stay-copy': {
        const no = String(el.dataset.val || '');
        const copied = await copyPlainText(no);
        toast(copied ? `예약번호 ${no} 복사했어요` : '복사하지 못했어요 · 길게 눌러 복사해 주세요', !copied);
        break;
      }
      case 'stay-ksearch': { acting = true; try { await runSubStayKakaoSearch(); } finally { acting = false; } break; }
      case 'stay-kpick': pickSubStayKakao(Number(el.dataset.idx)); break;
      /* 📷 v59 — 여행 사진 갤러리 추가/삭제 (파일 선택은 숨은 input 클릭) */
      case 'trip-photo-add': {
        const inp = $('#trip-photo-input');
        if (inp) { try { inp.value = ''; } catch (e) { } inp.click(); }
        break;
      }
      case 'trip-photo-delete': { acting = true; try { await deleteTripPhoto(el.dataset.id); } finally { acting = false; } break; }
      case 'trip-cover-set': { acting = true; try { await setTripCover(el.dataset.id, el.dataset.photoId); } finally { acting = false; } break; }
      case 'trip-cover-draft': {
        if (S.tripDraft && !S.tripDraft.busy) {
          const cpid = el.dataset.id || '';
          if (cpid && (S.tripDraft.existingPhotos || []).some(p => p.id === cpid)) { S.tripDraft.coverId = cpid; renderModalKeepScroll(); }
        }
        break;
      }
      case 'trip-photo-remove-existing': {
        if (S.tripDraft && !S.tripDraft.busy) {
          if (!S.tripDraft.removedPhotoIds) S.tripDraft.removedPhotoIds = new Set();
          S.tripDraft.removedPhotoIds.add(el.dataset.id);
          renderModalKeepScroll();
        }
        break;
      }
      case 'trip-photo-remove-new': {
        if (S.tripDraft && !S.tripDraft.busy) {
          const i = Number(el.dataset.idx);
          const p = (S.tripDraft.newPhotos || [])[i];
          if (p) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } S.tripDraft.newPhotos.splice(i, 1); renderModalKeepScroll(); }
        }
        break;
      }
      case 'cand-add': openCandEdit({ parentKind: el.dataset.parentKind, parentId: el.dataset.parentId }); break;
      case 'cand-edit': openCandEdit({ id: el.dataset.id }); break;
      case 'cand-cancel': closeModal(); break;
      case 'cand-save': acting = true; try { await saveCandDraft(); } finally { acting = false; } break;
      case 'cand-delete': acting = true; try { await deleteCand(el.dataset.id); } finally { acting = false; } break;
      case 'cand-kind': {
        if (S.candDraft && !S.candDraft.busy && CAND_KINDS.some(k => k.v === el.dataset.val)) {
          S.candDraft.kind = el.dataset.val;
          renderModalKeepScroll();
        }
        break;
      }
      case 'cand-ksearch': { acting = true; try { await runCandKakaoSearch(); } finally { acting = false; } break; }
      case 'cand-kpick': pickCandKakao(Number(el.dataset.idx)); break;
      case 'cand-place': { acting = true; try { await placeCandidate(el.dataset.id, el.dataset.date); } finally { acting = false; } break; }
      case 'sub-done': { acting = true; try { await toggleSubDone(el.dataset.id); } finally { acting = false; } break; }
      case 'sub-to-cand': { acting = true; try { await moveSubToCandidate(el.dataset.id); } finally { acting = false; } break; }
      case 'plan-mode': {
        const pid = el.dataset.parentId; if (!pid) break;
        const v = el.dataset.val; if (v !== 'plan' && v !== 'record' && v !== 'compare') break;
        if (!S.planMode) S.planMode = {};
        S.planMode[pid] = v;
        S.sortPreview = null; // v52 — 다른 모드로 갈 때 미리보기 접기
        renderModalKeepScroll();
        break;
      }
      case 'plan-warn-jump': {
        const w = document.querySelector('#modal-root .d-sub-warn');
        if (w) { try { w.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { try { w.scrollIntoView(); } catch (e2) { } } }
        break;
      }
      case 'sub-photo-remove-existing': {
        if (!S.subDraft) break;
        S.subDraft.removedPhotoIds.add(el.dataset.id);
        renderModalKeepScroll();
        break;
      }
      case 'sub-photo-remove-link': { // v72 — 세부 일정에 참조 연결된 여행 사진 연결 해제(원본 여행 사진은 그대로)
        if (!S.subDraft) break;
        const rid = el.dataset.id || '';
        S.subDraft.photoIds = (S.subDraft.photoIds || []).filter(x => x !== rid);
        renderModalKeepScroll();
        toast('연결된 사진을 뺐어요 (여행 원본 사진은 그대로예요)');
        break;
      }
      case 'sub-photo-remove-new': {
        if (!S.subDraft) break;
        const i = Number(el.dataset.idx);
        const p = S.subDraft.newPhotos[i];
        if (p) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } S.subDraft.newPhotos.splice(i, 1); }
        renderModalKeepScroll();
        break;
      }
      /* ── v48 — 🌙 화면 테마 ── */
      case 'theme-set': {
        const p = setThemePref(el.dataset.val);
        keepScrollRender();
        if (S.modal) renderModalKeepScroll();
        toast(p === 'auto' ? `화면 테마: 시스템 설정 따름 (${themeResolved() === 'dark' ? '다크' : '라이트'})` : `화면 테마: ${themeLabel(p)}`);
        break;
      }
      case 'theme-quick': {
        const next = themeResolved() === 'dark' ? 'light' : 'dark';
        setThemePref(next);
        keepScrollRender();
        if (S.modal) renderModalKeepScroll();
        toast(next === 'dark' ? '🌙 다크 모드로 바꿨어요' : '☀️ 라이트 모드로 바꿨어요');
        break;
      }
      /* ── v48 — 📝 코스 한 번에 등록 ── */
      case 'course-add': openCourseAdd(el.dataset.parentKind, el.dataset.parentId); break;
      case 'course-cancel': closeModal(); break;
      case 'course-add-row': {
        const d = S.courseDraft; if (!d || d.busy || d.rows.length >= 20) break;
        d.rows.push({ date: defaultParentDate(d), time: '', kind: 'sight', title: '', address: '', lat: null, lng: null, url: '', memo: '' });
        S.courseSearch = { idx: -1, status: 'idle', results: [], error: '' };
        renderModalKeepScroll();
        break;
      }
      case 'course-del': {
        const d = S.courseDraft; if (!d || d.busy) break;
        const i = Number(el.dataset.idx); if (!(i >= 0 && i < d.rows.length)) break;
        d.rows.splice(i, 1);
        S.courseSearch = { idx: -1, status: 'idle', results: [], error: '' };
        renderModalKeepScroll();
        break;
      }
      case 'course-move': {
        const d = S.courseDraft; if (!d || d.busy) break;
        const i = Number(el.dataset.idx), dir = Number(el.dataset.dir) < 0 ? -1 : 1, j = i + dir;
        if (!(i >= 0 && i < d.rows.length) || !(j >= 0 && j < d.rows.length)) break;
        const tmp = d.rows[i]; d.rows[i] = d.rows[j]; d.rows[j] = tmp;
        S.courseSearch = { idx: -1, status: 'idle', results: [], error: '' };
        renderModalKeepScroll();
        break;
      }
      case 'course-kind': {
        const d = S.courseDraft; if (!d || d.busy) break;
        const i = Number(el.dataset.idx); if (!d.rows[i] || !COURSE_KINDS.some(k => k.v === el.dataset.val)) break;
        d.rows[i].kind = el.dataset.val;
        renderModalKeepScroll();
        break;
      }
      case 'course-ksearch': {
        acting = true;
        try { await runCourseKakaoSearch(Number(el.dataset.idx)); } finally { acting = false; }
        break;
      }
      case 'course-kpick': pickCourseKakao(Number(el.dataset.idx), Number(el.dataset.ridx)); break;
      case 'course-save': acting = true; try { await saveCourseDraft(); } finally { acting = false; } break;
      /* ── v48 — 📸 사진 묶음 등록 ── */
      case 'photo-batch-add': openPhotoBatch(el.dataset.parentKind, el.dataset.parentId); break;
      case 'photo-batch-cancel': closeModal(); break;
      case 'photo-batch-save': acting = true; try { await savePhotoBatch(); } finally { acting = false; } break;
      /* ── v48 — 🗺️ 동선 지도 ── */
      case 'route-map': openRouteMap(el.dataset.parentKind, el.dataset.parentId); break;
      case 'route-map-close': closeModal(); break;
      case 'route-day': {
        if (!S.routeDraft) break;
        S.routeDraft.day = el.dataset.val || 'all';
        renderModalKeepScroll();
        break;
      }
      case 'route-spot-focus': {
        const d = S.routeDraft; if (!d) break;
        const i = Number(el.dataset.idx) || 0;
        const rf = routeFiltered(d.parentKind, d.parentId, d.day);
        const s = rf && rf.list[i]; if (!s) break;
        try { if (routeMap && typeof routeMap.panTo === 'function' && window.kakao && window.kakao.maps && window.kakao.maps.LatLng) routeMap.panTo(new window.kakao.maps.LatLng(s.coords.lat, s.coords.lng)); } catch (e) { }
        document.querySelectorAll('#route-map-canvas .d-route-pin, #route-spot-list .d-route-list-item').forEach(x => x.classList.remove('on'));
        const pin = document.getElementById('route-pin-' + i); if (pin) pin.classList.add('on');
        const li = document.getElementById('route-spot-' + i); if (li) { li.classList.add('on'); try { if (li.scrollIntoView) li.scrollIntoView({ block: 'nearest' }); } catch (e) { } }
        break;
      }
      case 'route-spot-open': {
        const d = S.routeDraft; if (!d) break;
        const source = el.dataset.source, id = el.dataset.id;
        if (source === 'sub') { S.routeDraft = null; clearRouteMap(); openSubEdit({ id, parentKind: d.parentKind, parentId: d.parentId }); }
        else if (source === 'place') { S.routeDraft = null; clearRouteMap(); S.modal = { type: 'place-view', id, from: 'page', photoIdx: 0, zoom: false }; histLastKey = ''; renderModal(); }
        break;
      }
      /* ── v48 — 🎬 요약 포토카드 · 슬라이드쇼 ── */
      case 'trip-summary': openTripSummary(el.dataset.parentKind, el.dataset.parentId); break;
      case 'summary-close': closeModal(); break;
      case 'summary-tab': {
        const d = S.summaryDraft; if (!d) break;
        d.tab = el.dataset.val === 'slides' ? 'slides' : 'card';
        if (d.tab !== 'slides') d.playing = false;
        renderModalKeepScroll();
        break;
      }
      case 'summary-slide-prev': summarySlideStep(-1); break;
      case 'summary-slide-next': summarySlideStep(1); break;
      case 'summary-play': {
        const d = S.summaryDraft; if (!d) break;
        d.playing = !d.playing;
        renderModalKeepScroll();
        toast(d.playing ? '3초 간격으로 자동 재생해요' : '자동 재생을 멈췄어요');
        break;
      }
      case 'summary-save-png': saveSummaryCardPng(); break;
      case 'mem-edit': openMemoryEdit(el.dataset.id); break;
      case 'pin-toggle': await togglePinRecord(el.dataset.kind, el.dataset.id); break;
      case 'mem-delete': {
        acting = true;
        try { await deleteMemory(el.dataset.id); } finally { acting = false; }
        break;
      }
      case 'photo-prev': stepPhoto(-1); break;
      case 'photo-next': stepPhoto(1); break;
      case 'photo-pick': S.modal.photoIdx = Number(el.dataset.idx) || 0; renderModal(); break;
      case 'photo-zoom': {
        if (!S.modal || (S.modal.type !== 'mem-view' && S.modal.type !== 'place-view' && S.modal.type !== 'trip-view') || S.modal.zoom) break;
        if (el.dataset && el.dataset.idx != null && el.dataset.idx !== '') S.modal.photoIdx = Math.max(0, Number(el.dataset.idx) || 0);
        S.modal.zoom = true; S.modal.photoPick = false; pushHist('zoom'); renderModal();
        break;
      }
      case 'photo-save': { // v72 — 💾 보고 있는 원본 사진을 기기에 바로 저장
        const pid = el.dataset.photoId || '';
        const rec = modalPhotoRecord();
        const idx = Number(el.dataset.idx || (S.modal && S.modal.photoIdx) || 0) || 0;
        const okDl = await downloadPhotoById(pid, photoSaveName(rec || {}, idx));
        toast(okDl ? '사진을 기기에 저장했어요' : '사진을 저장하지 못했어요', !okDl);
        break;
      }
      case 'trip-photo-pick': { // v72 — 📅 일정에 넣기 피커 열기/닫기
        if (!S.modal || S.modal.type !== 'trip-view' || !S.modal.zoom) break;
        S.modal.photoPick = !S.modal.photoPick;
        renderModal();
        break;
      }
      case 'trip-photo-pick-close': {
        if (S.modal && S.modal.photoPick) { S.modal.photoPick = false; renderModal(); }
        break;
      }
      case 'trip-photo-assign': { await assignTripPhoto(el.dataset.targetKind || '', el.dataset.targetId || '', el.dataset.photoId || ''); break; }
      case 'photo-zoom-close': if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view') && S.modal.zoom) { S.modal.zoom = false; histLastKey = ''; renderModal(); } break;
      case 'exit-stay': stayAndRestoreGuard(); break;
      case 'exit-go': exitApp(); break;
      case 'noop': break;
      case 'pick-author': {
        if (!S.draft) break;
        S.draft.author_label = el.dataset.val;
        renderModal();
        break;
      }
      case 'photo-remove-existing': {
        if (!S.draft) break;
        S.draft.removedPhotoIds.add(el.dataset.id);
        renderModal();
        break;
      }
      case 'photo-remove-new': {
        if (!S.draft) break;
        const i = Number(el.dataset.idx);
        const p = S.draft.newPhotos[i];
        if (p) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } S.draft.newPhotos.splice(i, 1); }
        renderModal();
        break;
      }
      case 'place-photo-remove-existing': {
        if (!S.placeDraft) break;
        S.placeDraft.removedPhotoIds.add(el.dataset.id);
        renderModalKeepScroll();
        break;
      }
      case 'place-photo-remove-new': {
        if (!S.placeDraft) break;
        const i = Number(el.dataset.idx);
        const p = S.placeDraft.newPhotos[i];
        if (p) { try { URL.revokeObjectURL(p.url); URL.revokeObjectURL(p.thumbUrl); } catch (e) { } S.placeDraft.newPhotos.splice(i, 1); }
        renderModalKeepScroll();
        break;
      }
      /* v67 — 통합 기록 입력 폼: 유형 칩 · 별점 · 재방문 · 상세 펼침 토글 */
      case 'mem-cat-pick': {
        const d = S.draft; if (!d || d.busy) break;
        const v = String(el.dataset.val || '일상');
        d.cat = v; d.catCustomOpen = false; d.catCustom = '';
        renderModalKeepScroll();
        break;
      }
      case 'mem-cat-etc': {
        const d = S.draft; if (!d || d.busy) break;
        d.catCustomOpen = true;
        if (!d.catCustom && !['일상', '맛집', '카페', '여행'].includes(d.cat)) d.catCustom = d.cat === '기타' ? '' : (d.cat || '');
        renderModalKeepScroll();
        break;
      }
      case 'mem-cat-saved': {
        const d = S.draft; if (!d || d.busy) break;
        const v = String(el.dataset.val || '');
        if (!v) break;
        d.cat = v; d.catCustom = v; d.catCustomOpen = true;
        renderModalKeepScroll();
        break;
      }
      case 'mem-cat-del': {
        const v = String(el.dataset.val || '');
        if (!v) break;
        customCatsForget(v);
        const d = S.draft;
        if (d && d.catCustom === v) { d.cat = '일상'; d.catCustom = ''; d.catCustomOpen = false; }
        renderModalKeepScroll();
        toast(`‘${v}’ 유형을 지웠어요`);
        break;
      }
      case 'mem-star': {
        const d = S.draft; if (!d || d.busy) break;
        const n = Math.max(1, Math.min(5, Number(el.dataset.val) || 0));
        d.rating = (Number(d.rating) === n) ? 0 : n; // 같은 별을 다시 누르면 지움(선택)
        renderModalKeepScroll();
        break;
      }
      case 'mem-star-clear': { const d = S.draft; if (!d || d.busy) break; d.rating = 0; renderModalKeepScroll(); break; }
      case 'mem-revisit': {
        const d = S.draft; if (!d || d.busy) break;
        const v = ['yes', 'maybe', 'no'].includes(String(el.dataset.val || '')) ? String(el.dataset.val) : '';
        d.revisit = (d.revisit === v) ? '' : v;
        renderModalKeepScroll();
        break;
      }
      case 'mem-adv-toggle': {
        const d = S.draft; if (!d || d.busy) break;
        d.advOpen = !d.advOpen;
        renderModalKeepScroll();
        break;
      }
      case 'draft-save': acting = true; try { await saveMemoryDraft(); } finally { acting = false; } break;
      case 'set-tag': S.memTag = el.dataset.val; render(); break;
      case 'modal-close': closeModal(); break;
      default: break;
    }
  }

  // 검색 결과 카드의 「상세」 버튼 — 카드 자동 입력(place-kpick)으로 번지지 않게 캡처 단계에서 먼저 가로채 상세 미리보기 모달을 연다
  document.addEventListener('click', ev => {
    const kd = ev.target && ev.target.closest && ev.target.closest('.d-kcard-detail');
    if (!kd) return;
    ev.stopPropagation();
    if (kd.tagName !== 'BUTTON' || kd.disabled) return; // 기존 새 탭 앵커는 기본 동작 유지
    ev.preventDefault();
    try { Promise.resolve(handleAct(kd.dataset.act || 'place-kdetail', kd)).catch(handleErr); } catch (e) { handleErr(e); }
  }, true);

  /* v56 — 상세 모달 「⋯」 더보기 메뉴: 메뉴 바깥 클릭 · 메뉴 항목(버튼·링크) 클릭 시 즉시 닫는다 (캡처 단계 → handleAct 보다 먼저) */
  document.addEventListener('click', ev => {
    const t = ev.target;
    if (!t || !t.closest) return;
    if (t.closest('.d-dv-more-btn')) return; // 토글 버튼은 dv-more-toggle 이 처리
    const open = document.querySelector('.d-dv-menu:not([hidden])');
    if (!open) return;
    const inMenu = t.closest('.d-dv-menu');
    if (!inMenu || t.closest('[data-act], a')) dvMenuClose();
  }, true);

  document.addEventListener('click', async ev => {
    // 검색 결과 카드의 「상세」 버튼은 위 캡처 핸들러에서 처리(자동 입력과 분리) — 버블 단계 백업 가드
    if (ev.target && ev.target.closest && ev.target.closest('.d-kcard-detail')) return;
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'modal-backdrop') { if (ev.target === el) closeModal(); return; }
    if (act === 'qt-backdrop') { if (ev.target === el) { S.quickTime = null; renderModalKeepScroll(); } return; } // v63 — 바깥을 누르면 빠른 변경 시트만 닫힘
    if (el.disabled) return;
    try { await handleAct(act, el); }
    catch (e) { handleErr(e); }
  });

  document.addEventListener('submit', async ev => {
    if (ev.target.id === 'pin-change-form') { ev.preventDefault(); await submitPinChange(); return; }
    if (ev.target.id !== 'date-login-form') return;
    ev.preventDefault();
    if (S.loginBusy) return;
    const pinEl = $('#date-pin');
    const pin = pinEl ? pinEl.value : '';
    S.loginBusy = true; S.loginErr = '';
    render();
    try {
      const r = await rpc('ledger_date_login', { p_pin: pin });
      if (r && r.ok) {
        localStorage.setItem(DATE_TOKEN_KEY, r.token);
        if (r.user_key) S.userKey = r.user_key;
        if (r.user_name) S.userName = r.user_name;
        cacheUser();
        S.token = r.token;
        await loadData();
        S.loginBusy = false;
        render(); ensureHomeGuard(); tryConsumeOpenParam(); return;
      }
      S.loginErr = (r && r.error === 'locked') ? lockedMsg(r.locked_until)
        : (r && (r.error === 'wrong_pin' || r.error === 'auth')) ? '비밀번호가 맞지 않아요'
        : (r && r.error === 'date_locked') ? '아직 비밀번호가 설정되지 않았어요' : '열 수 없어요';
    } catch (e) { S.loginErr = e && e.message ? e.message : '열 수 없어요'; }
    S.loginBusy = false; render();
  });

  document.addEventListener('change', async ev => {
    const tgt = ev.target;
    if (tgt && tgt.matches) {
      /* v63 — ⏱️ 빠른 변경 시트 시간 입력 → 초안에만 반영(저장 버튼을 눌러야 커밋) */
      if (tgt.matches('[data-qt="time"]') && S.quickTime && !S.quickTime.busy) {
        const v = String(tgt.value || '').trim();
        S.quickTime.time = /^\d{2}:\d{2}$/.test(v) ? v : '';
        const cb = document.querySelector('#qt-time-clear');
        if (cb) { const on = !S.quickTime.time; cb.classList.toggle('on', on); cb.setAttribute('aria-pressed', on ? 'true' : 'false'); }
        return;
      }
      /* v53 — 🗓️ 일정표로 전환 날짜 변경 → 겹치는 맛집 미리보기 갱신 · 여행에 넣기 「원본 유지」 체크박스 */
      if (S.tripConvert && !S.tripConvert.busy && tgt.matches('[data-cv]')) {
        const k = tgt.dataset.cv;
        S.tripConvert[k] = tgt.value;
        if (k === 'start' && (!S.tripConvert.end || S.tripConvert.end < tgt.value)) S.tripConvert.end = tgt.value;
        if (k === 'end' && tgt.value && S.tripConvert.start && tgt.value < S.tripConvert.start) S.tripConvert.end = S.tripConvert.start;
        if (k === 'start' || k === 'end') renderModalKeepScroll();
        return;
      }
      if (S.tripPick && !S.tripPick.busy && tgt.matches('[data-cvp="keepOriginal"]')) {
        S.tripPick.keepOriginal = !!tgt.checked;
        renderModalKeepScroll();
        return;
      }
      /* v50 — 📋 여행 복제 초안 날짜·체크박스 동기화 */
      if (S.dupDraft && !S.dupDraft.busy && tgt.matches('[data-dup]')) {
        const dk = tgt.dataset.dup;
        if (tgt.type === 'checkbox') S.dupDraft[dk] = !!tgt.checked;
        else if (dk === 'start' || dk === 'title') S.dupDraft[dk] = tgt.value;
        if (dk === 'start') updateDupEndHint();
        return;
      }
      if (tgt.matches('[data-td="start"], [data-td="end"]')) {
        // v35 여행 날짜 변경 → 일자별(Day 1..N) 일정 구역을 다시 그린다
        if (S.tripDraft && !S.tripDraft.busy) {
          const k = tgt.dataset.td;
          S.tripDraft[k] = tgt.value;
          if (k === 'start' && (!S.tripDraft.end || S.tripDraft.end < tgt.value)) S.tripDraft.end = tgt.value;
          if (k === 'end' && tgt.value && S.tripDraft.start && tgt.value < S.tripDraft.start) S.tripDraft.end = S.tripDraft.start;
          renderModalKeepScroll();
        }
        return;
      }
      if (S.draft && tgt.matches('[data-input="start_date"], [data-input="end_date"]')) {
        // v46 — 기록 폼 날짜를 바꾸면 여행 연결 힌트(자동 연결 여행)를 바로 갱신
        S.draft[tgt.dataset.input] = tgt.value;
        const hint = $('#mem-trip-hint');
        if (hint) hint.textContent = tripLinkHintHTML(S.draft.tripId || '', S.draft.start_date, S.draft.end_date, S.draft.tripEx || []);
        return;
      }
      // v67 — 통합 기록 폼: 시간(time) · 한줄평 · 커스텀 유형 select/입력 변경 동기화
      if (S.draft && tgt.matches('[data-input="time"], [data-input="review"], [data-input="catCustom"]')) {
        S.draft[tgt.dataset.input] = tgt.value;
        return;
      }
      // v47 — 🧩 세부 기록 폼(날짜·시간 등) 입력 동기화
      if (S.subDraft && tgt.matches('[data-sd="amount"]')) {
        const digits = String(tgt.value || '').replace(/[^0-9]/g, '').slice(0, 9);
        S.subDraft.amount = digits;
        const shown = digits ? Number(digits).toLocaleString('ko-KR') : '';
        if (tgt.value !== shown) tgt.value = shown;
        return;
      }
      if (S.subDraft && tgt.matches('[data-sd]')) { S.subDraft[tgt.dataset.sd] = tgt.value; return; }
      // v51 — 📍 가볼 후보 폼 입력 동기화
      if (S.candDraft && tgt.matches('[data-cd]')) { S.candDraft[tgt.dataset.cd] = tgt.value; return; }
      // v48 — 📝 코스 초안 · 📸 사진 묶음 초안 (select·checkbox·time)
      if (S.courseDraft && tgt.matches('[data-cf]')) {
        const k = tgt.dataset.cf;
        if (k === 'autoPlace') { S.courseDraft.autoPlace = !!tgt.checked; return; }
        const i = Number(tgt.dataset.idx);
        if (S.courseDraft.rows[i]) { S.courseDraft.rows[i][k] = tgt.value; return; }
      }
      if (S.photoBatch && tgt.matches('[data-pbf]')) {
        const k = tgt.dataset.pbf, i = Number(tgt.dataset.idx), g = (S.photoBatch.groups || [])[i];
        if (g) {
          g[k] = (tgt.type === 'checkbox') ? !!tgt.checked : tgt.value;
          if (k === 'checked') {
            const box = document.getElementById('pb-group-' + i); if (box) box.classList.toggle('off', !g.checked);
            const btn = document.getElementById('photo-batch-save-btn');
            if (btn && !S.photoBatch.busy) { const n = S.photoBatch.groups.filter(x => x.checked && x.photos.length).length; btn.disabled = !n; btn.textContent = `묶음으로 한 번에 등록 (${n}묶음)`; }
          }
          return;
        }
      }
      if (tgt.id === 'check-add-cat') { S.checkAddCat = CHECK_CAT_MAP[tgt.value] ? tgt.value : '기타'; return; }
      if (tgt.matches('[data-sc]')) { if (S.schedDraft) S.schedDraft[tgt.dataset.sc] = tgt.value; return; }
      if (tgt.matches('[data-she]')) { if (S.shiftDraft) S.shiftDraft[tgt.dataset.she] = tgt.value; return; }
      if (tgt.matches('[data-shb]')) {
        if (S.shiftBulk) {
          const k = tgt.dataset.shb;
          S.shiftBulk[k] = (tgt.type === 'checkbox') ? tgt.checked : tgt.value;
          S.shiftBulk.preview = null; refreshShiftBulkPreviewUI();
        }
        return;
      }
    }
    const el = ev.target.closest('[data-change]');
    if (!el) return;
    const k = el.dataset.change;
    try {
      if (k === 'mem-year') {
        S.memYear = el.value;
        if (S.memMonth !== 'all' && el.value !== 'all' && S.memMonth.slice(0, 4) !== el.value) S.memMonth = 'all';
        render();
      }
      else if (k === 'stats-year') { S.statsYear = el.value === 'all' ? 'all' : el.value; renderModalKeepScroll(); }
      else if (k === 'recap-year') { S.recapYear = el.value; renderModalKeepScroll(); } // v70 — 🎄 연말 결산 연도 전환
      else if (k === 'random-sido') {
        if (S.random && !S.random.rolling && SIDO_SET.has(el.value)) { S.random.sido = el.value; S.random.result = null; renderModalKeepScroll(); }
      }
      else if (k === 'mem-author') { S.memAuthor = el.value; render(); }
      else if (k === 'mem-tag') { S.memTag = el.value; render(); }
      else if (k === 'mem-photos') { const files = Array.from(el.files || []); try { el.value = ''; } catch (e) { } if (files.length) await addPhotoFiles(files); }
      else if (k === 'place-photos') { await addPhotoFiles(el.files, S.placeDraft); try { el.value = ''; } catch (e) { } }
      else if (k === 'sub-photos') { await addPhotoFiles(el.files, S.subDraft); try { el.value = ''; } catch (e) { } }
      else if (k === 'trip-photos') {
        const files = Array.from(el.files || []); try { el.value = ''; } catch (e) { }
        const tid = (S.modal && S.modal.type === 'trip-view') ? S.modal.id : (el.dataset.tripId || '');
        if (files.length && tid) await addTripPhotos(files, tid);
      }
      else if (k === 'trip-edit-photos') { await addPhotoFiles(el.files, S.tripDraft); try { el.value = ''; } catch (e) { } }
      else if (k === 'photo-batch-files') {
        const files = Array.from(el.files || []);
        try { el.value = ''; } catch (e) { }
        if (files.length) await importPhotoBatchFiles(files);
      }
      else if (k === 'photo-exif') {
        const files = Array.from(el.files || []);
        try { el.value = ''; } catch (e) { }
        if (files.length) {
          if (S.modal && S.modal.type === 'mem-edit' && S.draft && !S.draft.id) await reanalyzePhotosForDraft(files);
          else await importPhotosWithExif(files);
        }
      }
      else if (k === 'photo-camera') {
        const files = Array.from(el.files || []);
        try { el.value = ''; } catch (e) { }
        if (files.length) {
          if (S.modal && S.modal.type === 'mem-edit' && S.draft && !S.draft.id) await reanalyzePhotosForDraft(files);
          else await importCameraPhotos(files);
        }
      }
      else if (k === 'map-sido') {
        const v = el.value || null;
        if (v && !SIDO_SET.has(v)) return;
        S.mapSido = v; S.mapSigungu = null; S.mapFocusMem = null;
        if (v) {
          S.mapSidoPrev = v;
          S.mapStep = 2;
          pushHist('map2');
          render();
          scrollElTop($('#map-step-2'), 10);
        } else {
          S.mapStep = 1; keepScrollRender();
        }
      }
      else if (k === 'map-sigungu') {
        const sg = el.value || null;
        S.mapSigungu = sg; S.mapFocusMem = null;
        if (sg) selectSigunguFlow(S.mapSido, sg);
        else keepScrollRender();
      }
      else if (k === 'draft-sido') {
        if (!S.draft) return;
        const v = el.value;
        S.draft.sido = v || '';
        if (!v || v === OVERSEAS) S.draft.sigungu = '';
        else if (S.draft.sigungu && !sigunguNamesOf(v).includes(S.draft.sigungu)) S.draft.sigungu = '';
        const bg = document.querySelector('.modal-backdrop'); const st = bg ? bg.scrollTop : 0;
        renderModal();
        const bg2 = document.querySelector('.modal-backdrop'); if (bg2) bg2.scrollTop = st;
      }
      else if (k === 'draft-sigungu') {
        if (!S.draft) return;
        S.draft.sigungu = el.value || '';
      }
      else if (k === 'place-sido') {
        if (!S.placeDraft) return;
        const v = el.value || '';
        S.placeDraft.sido = (v && SIDO_SET.has(v)) ? v : '';
        if (!S.placeDraft.sido || !sigunguNamesOf(S.placeDraft.sido).includes(S.placeDraft.sigungu)) S.placeDraft.sigungu = '';
        renderModalKeepScroll();
      }
      else if (k === 'place-sigungu') {
        if (!S.placeDraft) return;
        const v = el.value || '';
        S.placeDraft.sigungu = (v && S.placeDraft.sido && sigunguNamesOf(S.placeDraft.sido).includes(v)) ? v : '';
      }
      else if (k === 'place-trip') {
        // v46 — 여행 연결 드롭다운(맛집·카페 폼)
        if (!S.placeDraft) return;
        const v = el.value || '';
        const prev = S.placeDraft.tripId || '';
        const ex = (S.placeDraft.tripEx || []).slice();
        S.placeDraft.tripId = v;
        if (v) { const i = ex.indexOf(v); if (i >= 0) ex.splice(i, 1); }
        if (prev && prev !== v) { // 명시 연결을 뗐을 때 날짜가 그 여행 기간 안이면 자동 재연결하지 않도록 제외 기억
          const pt = tripLikeById(prev); // v58 — 일반 여행 기록도 포함
          const ps = S.placeDraft.start_date || '';
          if (pt) { const tt = tripParse(pt.m); const te = (tt.end && tt.end >= tt.start) ? tt.end : tt.start; if (TRIP_YMD_RE.test(tt.start) && ps >= tt.start && ps <= te && !ex.includes(prev)) ex.push(prev); }
        }
        S.placeDraft.tripEx = ex;
        renderModalKeepScroll();
      }
      else if (k === 'mem-trip') {
        // v46 — 여행 연결 드롭다운(기록 폼)
        if (!S.draft) return;
        const v = el.value || '';
        const prev = S.draft.tripId || '';
        const ex = (S.draft.tripEx || []).slice();
        S.draft.tripId = v;
        if (v) { const i = ex.indexOf(v); if (i >= 0) ex.splice(i, 1); }
        if (prev && prev !== v) {
          const pt = tripLikeById(prev); // v58 — 일반 여행 기록도 포함
          const rs = TRIP_YMD_RE.test(String(S.draft.start_date || '')) ? S.draft.start_date : '';
          const re0 = TRIP_YMD_RE.test(String(S.draft.end_date || '')) ? S.draft.end_date : rs;
          const re = (rs && re0 && re0 >= rs) ? re0 : rs;
          if (pt && rs) { const tt = tripParse(pt.m); const te = (tt.end && tt.end >= tt.start) ? tt.end : tt.start; if (TRIP_YMD_RE.test(tt.start) && rs <= te && re >= tt.start && !ex.includes(prev)) ex.push(prev); }
        }
        S.draft.tripEx = ex;
        renderModalKeepScroll();
      }
    } catch (e) { handleErr(e); }
  });

  document.addEventListener('input', ev => {
    if (ev.target && ev.target.id === 'place-ksearch-input') { PLACE_KS.query = ev.target.value; return; }
    /* v52 — 공용 장소 검색 입력 동기화 (pp-{form}-q) */
    if (ev.target && ev.target.id && /^pp-[a-z]+-q$/.test(ev.target.id)) {
      const f = ev.target.id.slice(3, -2);
      if (ppFormValid(f)) ppState(f).query = ev.target.value;
      return;
    }
    /* v53 — 🗓️ 일정표로 전환 초안(제목) 실시간 동기화 */
    const cvInEl = ev.target.closest && ev.target.closest('[data-cv]');
    if (cvInEl && S.tripConvert && !S.tripConvert.busy) { S.tripConvert[cvInEl.dataset.cv] = cvInEl.value; return; }
    /* v50 — 🔍 통합 검색 실시간 입력 */
    if (ev.target && ev.target.id === 'gsearch-input') {
      S.gsQuery = ev.target.value;
      gsRefreshUI();
      return;
    }
    /* v50 — 📋 여행 복제 초안 입력 동기화 */
    const dupInputEl = ev.target.closest && ev.target.closest('[data-dup]');
    if (dupInputEl && S.dupDraft && !S.dupDraft.busy) {
      const k = dupInputEl.dataset.dup;
      if (dupInputEl.type === 'checkbox') S.dupDraft[k] = !!dupInputEl.checked;
      else if (k === 'title' || k === 'start') S.dupDraft[k] = dupInputEl.value;
      if (k === 'start') updateDupEndHint();
      return;
    }
    /* v48 — 📝 코스 초안 · 📸 사진 묶음 초안 입력 동기화 (재렌더 없이 값만 반영) */
    const cfEl = ev.target.closest && ev.target.closest('[data-cf]');
    if (cfEl && S.courseDraft && !S.courseDraft.busy) {
      const k = cfEl.dataset.cf;
      if (k !== 'autoPlace') {
        const i = Number(cfEl.dataset.idx);
        const row = S.courseDraft.rows[i];
        if (row) {
          row[k] = cfEl.value;
          if (k === 'title') {
            const btn = document.getElementById('course-save-btn');
            if (btn) { const n = S.courseDraft.rows.filter(r => String(r.title || '').trim()).length; btn.disabled = !n; btn.textContent = `한 번에 ${n}곳 저장`; }
          }
        }
      }
      return;
    }
    const pbfEl = ev.target.closest && ev.target.closest('[data-pbf]');
    if (pbfEl && S.photoBatch && !S.photoBatch.busy) {
      const k = pbfEl.dataset.pbf, i = Number(pbfEl.dataset.idx), g = (S.photoBatch.groups || [])[i];
      if (g && k !== 'checked') g[k] = pbfEl.value;
      return;
    }
    /* v35 — 🧳 여행 만들기·수정 초안 입력 동기화 */
    const tdEl = ev.target.closest && ev.target.closest('[data-td]');
    if (tdEl) { if (S.tripDraft) S.tripDraft[tdEl.dataset.td] = tdEl.value; return; }
    const tpEl = ev.target.closest && ev.target.closest('[data-tp-idx]');
    if (tpEl) { const i = Number(tpEl.dataset.tpIdx); if (S.tripDraft && S.tripDraft.plan[i]) S.tripDraft.plan[i].text = tpEl.value; return; }
    const tcEl = ev.target.closest && ev.target.closest('[data-tc-idx]');
    if (tcEl) { const i = Number(tcEl.dataset.tcIdx); if (S.tripDraft && S.tripDraft.checklist[i]) S.tripDraft.checklist[i].text = tcEl.value; return; }
    /* v47 — 🧩 세부 기록 폼 입력 동기화 */
    const sdEl = ev.target.closest && ev.target.closest('[data-sd]');
    if (sdEl) {
      if (S.subDraft) {
        if (sdEl.dataset.sd === 'amount') {
          const digits = String(sdEl.value || '').replace(/[^0-9]/g, '').slice(0, 9);
          S.subDraft.amount = digits;
          const shown = digits ? Number(digits).toLocaleString('ko-KR') : '';
          if (sdEl.value !== shown) sdEl.value = shown;
        } else S.subDraft[sdEl.dataset.sd] = sdEl.value;
      }
      return;
    }
    /* v51 — 📍 가볼 후보 폼 입력 동기화 */
    const cdEl = ev.target.closest && ev.target.closest('[data-cd]');
    if (cdEl) { if (S.candDraft) S.candDraft[cdEl.dataset.cd] = cdEl.value; return; }
    const pdEl = ev.target.closest('[data-pd]');
    if (pdEl) {
      if (S.placeDraft) {
        const pdKey = pdEl.dataset.pd;
        let pv = pdEl.value;
        if (pdKey === 'url' && pv) {
          // 🗺️ 지도앱 공유 텍스트('[지도]\n금문도\nhttps://naver.me/...')를 붙여넣으면 https?:// URL만 깔끔하게 추출
          const ex = placeExtractUrl(pv);
          if (ex && pv !== ex) {
            const trimmed = pv.trim();
            const hasExtra = trimmed !== ex && ex.length < trimmed.length; // 공유 텍스트처럼 URL 외 글자가 섞임
            if (hasExtra || (pv !== trimmed && trimmed === ex)) {
              pv = ex; try { pdEl.value = ex; } catch (e) { }
              if (hasExtra) toast('공유 텍스트에서 링크만 추출했어요');
            }
          }
        }
        S.placeDraft[pdKey] = pv;
      }
      return;
    }
    const ddEl = ev.target.closest('[data-dd]');
    if (ddEl) {
      if (S.ddayDraft) S.ddayDraft[ddEl.dataset.dd] = ddEl.value;
      return;
    }
    const scEl = ev.target.closest('[data-sc]');
    if (scEl) { if (S.schedDraft) S.schedDraft[scEl.dataset.sc] = scEl.value; return; }
    const sheEl = ev.target.closest('[data-she]');
    if (sheEl) { if (S.shiftDraft) S.shiftDraft[sheEl.dataset.she] = sheEl.value; return; }
    const shbEl = ev.target.closest('[data-shb]');
    if (shbEl) {
      if (S.shiftBulk) {
        const k = shbEl.dataset.shb;
        S.shiftBulk[k] = (shbEl.type === 'checkbox') ? shbEl.checked : shbEl.value;
        S.shiftBulk.preview = null; refreshShiftBulkPreviewUI();
      }
      return;
    }
    const el = ev.target.closest('[data-input]');
    if (!el) return;
    const k = el.dataset.input;
    if (k === 'place-search') {
      S.placeQuery = el.value;
      const box = $('#place-list');
      if (box) box.innerHTML = placeListInnerHTML();
      const clr = $('#place-search-clear'); if (clr) clr.hidden = !String(el.value || '').trim();
      return;
    }
    if (k === 'mem-search') {
      S.memQuery = el.value;
      const list = timelineDisplayItems();
      const box = $('#mem-timeline');
      if (box) { box.innerHTML = timelineHTML(list); hydratePhotos(box); }
      const st = $('#mem-filter-status-wrap');
      if (st) st.innerHTML = filterStatusHTML(list);
      const clr = $('#mem-search-clear'); if (clr) clr.hidden = !String(el.value || '').trim();
      return;
    }
    if (S.draft && ['title', 'start_date', 'end_date', 'sido', 'sigungu', 'location', 'tag', 'memo', 'review', 'catCustom', 'time'].includes(k)) {
      S.draft[k] = el.value;
    }
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.isComposing && ev.target && ev.target.id === 'place-ksearch-input') {
      ev.preventDefault();
      if (S.modal && S.modal.type === 'place-edit') runPlaceKakaoSearch().catch(handleErr);
      return;
    }
    /* v52 — 공용 장소 검색 Enter → 검색 */
    if (ev.key === 'Enter' && !ev.isComposing && ev.target && ev.target.id && /^pp-[a-z]+-q$/.test(ev.target.id)) {
      ev.preventDefault();
      const f = ev.target.id.slice(3, -2);
      if (ppFormValid(f)) ppRunSearch(f).catch(handleErr);
      return;
    }
    if (ev.key === 'Enter' && !ev.isComposing && ev.target && ev.target.id === 'check-add-input') {
      ev.preventDefault();
      if (!checkBusy) addCheckItem().catch(handleErr);
      return;
    }
    if (ev.key === 'Enter' && !ev.isComposing && ev.target && ev.target.id === 'trip-chk-add-input') {
      ev.preventDefault();
      if (!tripBusy) handleAct('trip-chk-add', ev.target).catch(handleErr);
      return;
    }
    if (ev.key === 'Enter' && !ev.isComposing && ev.target && ev.target.id === 'comment-input') {
      ev.preventDefault();
      if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view') && !commentBusy) addComment(S.modal.id).catch(handleErr);
      return;
    }
    if (ev.key === 'Escape' && dndPending) { dndFinish(false); return; } // v63 — 드래그 취소 시 원위치
    if (ev.key === 'Escape' && S.quickTime) { S.quickTime = null; renderModalKeepScroll(); return; }
    if (ev.key === 'Escape' && dvMenuIsOpen()) { dvMenuClose(); return; }
    if (ev.key === 'Escape' && exitConfirmOpen) { stayAndRestoreGuard(); return; }
    if (ev.key === 'Escape' && S.modal) {
      if (S.modal.type === 'user-select') return;
      if ((S.modal.type === 'mem-view' || S.modal.type === 'place-view') && S.modal.zoom) { S.modal.zoom = false; renderModal(); return; }
      closeModal(); return;
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.matches && ev.target.matches('[data-act][role="button"], [data-act][role="checkbox"]')) {
      ev.preventDefault(); ev.target.click(); return;
    }
    if (S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view')) {
      if (ev.key === 'ArrowLeft') stepPhoto(-1);
      if (ev.key === 'ArrowRight') stepPhoto(1);
    }
    if (S.modal && S.modal.type === 'trip-summary' && S.summaryDraft && S.summaryDraft.tab === 'slides') {
      if (ev.key === 'ArrowLeft') summarySlideStep(-1);
      if (ev.key === 'ArrowRight') summarySlideStep(1);
    }
  });

  window.addEventListener('popstate', onPopState);
  window.addEventListener('pagehide', () => { /* Blob URL 은 페이지 종료 시 브라우저가 정리 */ });

  /* ═══════════════ v48 — 📸 사진 밀어서 넘기기 (라이트박스 · 슬라이드쇼 공통 스와이프/드래그)
     · 터치(touchstart/move/end) + 마우스 드래그(mousedown/move/up)
     · 수평 이동 ≥ 40px 이고 수직보다 클 때만: 왼쪽으로 밀면 다음(→), 오른쪽으로 밀면 이전(←)
     · 수직 스와이프·짧은 탭에는 반응하지 않고, 사진이 1장이면 넘기지 않는다.
     · 끄는 동안 가벼운 translateX 피드백, 놓으면 원위치 후 카운터 즉시 갱신 · 자동 재생 중이면 타이머를 다시 3초로 */
  const SWIPE_MIN = 40;
  let swipeState = null;
  function swipeStageOf(target) {
    if (!target || !target.closest) return null;
    if (target.closest('.lb-close, .lb-nav, .lb-counter, .lb-tools, .lb-pick, .lb-cover, .lb-del')) return null;
    const lb = target.closest('#photo-lightbox .lb-stage');
    if (lb && S.modal && (S.modal.type === 'mem-view' || S.modal.type === 'place-view' || S.modal.type === 'trip-view') && S.modal.zoom) {
      const n = modalPhotoList().length;
      return n >= 2 ? { kind: 'lightbox', el: lb, img: lb.querySelector('#lightbox-img'), n } : null;
    }
    const sl = target.closest('#summary-slide-stage');
    if (sl && S.modal && S.modal.type === 'trip-summary' && S.summaryDraft && S.summaryDraft.tab === 'slides') {
      const sd = summaryData(S.summaryDraft.parentKind, S.summaryDraft.parentId); const n = sd ? sd.photos.length : 0;
      return n >= 2 ? { kind: 'slides', el: sl, img: sl.querySelector('#summary-slide-img'), n } : null;
    }
    return null;
  }
  function swipeStart(target, x, y) {
    const st = swipeStageOf(target);
    if (!st) { swipeState = null; return false; }
    swipeState = Object.assign(st, { x0: x, y0: y, dx: 0, lock: '' });
    return true;
  }
  function swipeMove(x, y, ev) {
    const sw = swipeState; if (!sw) return;
    const dx = x - sw.x0, dy = y - sw.y0;
    if (!sw.lock) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      sw.lock = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
      if (sw.lock === 'h' && sw.el) sw.el.classList.add('swiping');
    }
    if (sw.lock !== 'h') return;
    if (ev && ev.cancelable) ev.preventDefault();
    sw.dx = dx;
    if (sw.img) {
      const lim = sw.el && sw.el.clientWidth ? sw.el.clientWidth * 0.35 : 120;
      const shift = Math.max(-lim, Math.min(lim, dx * 0.55));
      sw.img.style.transition = 'none';
      sw.img.style.transform = `translateX(${shift}px)`;
      sw.img.style.opacity = String(Math.max(0.55, 1 - Math.abs(shift) / 420));
    }
  }
  function swipeEnd() {
    const sw = swipeState; swipeState = null; if (!sw) return;
    const dx = sw.dx || 0;
    if (sw.el) sw.el.classList.remove('swiping');
    if (sw.img) { sw.img.style.transition = ''; sw.img.style.transform = ''; sw.img.style.opacity = ''; }
    if (!(sw.lock === 'h' && Math.abs(dx) >= SWIPE_MIN)) return;
    const delta = dx < 0 ? 1 : -1;
    if (sw.kind === 'lightbox') stepPhoto(delta);
    else if (sw.kind === 'slides') {
      summarySlideStep(delta);
      if (S.summaryDraft && S.summaryDraft.playing) ensureSummaryTimer(); // 직접 넘기면 지금 사진부터 3초 다시
    }
  }
  document.addEventListener('touchstart', ev => {
    if (!ev.touches || ev.touches.length !== 1) { swipeState = null; return; }
    const t = ev.touches[0]; swipeStart(ev.target, t.clientX, t.clientY);
  }, { passive: true });
  document.addEventListener('touchmove', ev => {
    if (!swipeState || !ev.touches || ev.touches.length !== 1) return;
    const t = ev.touches[0]; swipeMove(t.clientX, t.clientY, ev);
  }, { passive: false });
  document.addEventListener('touchend', ev => {
    if (!swipeState) return;
    const t = ev.changedTouches && ev.changedTouches[0];
    if (t) swipeState.dx = t.clientX - swipeState.x0;
    swipeEnd();
  });
  document.addEventListener('touchcancel', () => { swipeEnd(); });
  /* 마우스 드래그(PC) */
  let mouseSwipeOn = false;
  document.addEventListener('mousedown', ev => {
    if (ev.button !== 0) return;
    mouseSwipeOn = swipeStart(ev.target, ev.clientX, ev.clientY);
    if (mouseSwipeOn) { try { ev.preventDefault(); } catch (e) { } }
  });
  document.addEventListener('mousemove', ev => { if (swipeState && mouseSwipeOn) swipeMove(ev.clientX, ev.clientY, ev); });
  document.addEventListener('mouseup', () => { if (mouseSwipeOn) { mouseSwipeOn = false; swipeEnd(); } });

  /* ═══════════════ v62 — 👆 기록·맛집 카드 길게 눌러 체크(선택 모드 진입) ═══════════════
     · 선택 모드 OFF 에서 타임라인 카드(#mem-timeline .d-card — 일반·여행·맛집) 또는 맛집 탭 카드
       (#place-list .d-place-card)를 500ms 이상 길게 누르면 기존 선택 모드로 바로 진입
       (v54 selEnterHist 포함 → 뒤로가기 1회로 선택 모드만 해제)하고, 방금 누른 그 카드를 자동 체크한다.
     · 손을 떼며 발생하는 click 1회를 억제해 상세 모달이 함께 열리지 않게 한다.
     · 스크롤·드래그(이동 > 10px) 시 타이머 취소 · 카드 안 버튼/링크(하트·카카오맵·수정·삭제)는 제외.
     · 선택 모드 ON 이면 개입하지 않고 기존 짧은 탭 체크/해제 토글에 맡긴다. */
  const LP_MS = 500;
  const LP_MOVE_MAX = 10;
  let lpState = null;            // 진행 중인 길게 누르기 { timer, kind, id, x0, y0, pid, fired }
  let lpSuppressUntil = 0;       // 이 시각(performance.now)까지 다음 click 1회 억제

  function lpCardHit(target) {
    if (!target || !target.closest) return null;
    if (S.selMode || S.modal || !S.token) return null;
    if (target.closest('a, button, input, select, textarea, label')) return null; // 카드 안 버튼·링크는 기존 동작 우선
    const card = target.closest('#mem-timeline .d-card, #place-list .d-place-card');
    if (!card) return null;
    const act = card.dataset.act || '';
    if (act !== 'mem-open' && act !== 'place-view') return null; // 선택 모드 체크박스 카드(sel-toggle) 등 제외
    const id = card.dataset.id || '';
    if (!id) return null;
    const kind = (card.classList.contains('d-place-card') || card.classList.contains('d-tl-place') || act === 'place-view') ? 'place' : 'mem';
    return { kind, id };
  }
  function lpEnd(pid, fromRelease) {
    const st = lpState; if (!st) return;
    if (pid != null && st.pid != null && pid !== st.pid) return;
    if (st.timer) { try { clearTimeout(st.timer); } catch (e) { } }
    lpState = null;
    // 길게 눌러 이미 발동했으면 손을 뗀 직후의 click 1회만 짧게 억제한다
    if (st.fired) lpSuppressUntil = performance.now() + (fromRelease ? 450 : 3000);
  }
  function lpFire() {
    const st = lpState; if (!st || st.fired) return;
    st.timer = null; st.fired = true;
    lpSuppressUntil = performance.now() + 3000; // 손을 뗄 때까지 억제 유지(최대 3초)
    try { if (navigator.vibrate) navigator.vibrate(25); } catch (e) { } // 가벼운 촉각 피드백
    if (S.fabOpen) setFabOpen(false);
    if (!S.selMode) {
      S.selMode = true;
      S.selKeys = [];
      S.selDone = null;
      selEnterHist(); // v54 — 선택 모드 히스토리 엔트리 push(뒤로가기 → 선택 모드만 해제)
    }
    if (!selHas(st.kind, st.id)) selToggleKey(st.kind, st.id); // 방금 길게 누른 카드 자동 체크
    keepScrollRender();
  }
  function lpDown(target, x, y, pid) {
    const hit = lpCardHit(target); if (!hit) return;
    lpEnd(null, false);
    const st = { kind: hit.kind, id: hit.id, x0: x, y0: y, pid: pid == null ? null : pid, fired: false, timer: null };
    st.timer = setTimeout(lpFire, LP_MS);
    lpState = st;
  }
  function lpMove(x, y, pid) {
    const st = lpState; if (!st) return;
    if (pid != null && st.pid != null && pid !== st.pid) return;
    const dx = x - st.x0, dy = y - st.y0;
    if (Math.sqrt(dx * dx + dy * dy) > LP_MOVE_MAX) lpEnd(st.pid, false); // 스크롤·드래그 → 취소
  }
  if (window.PointerEvent) {
    document.addEventListener('pointerdown', ev => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      lpDown(ev.target, ev.clientX, ev.clientY, ev.pointerId);
    }, { passive: true });
    document.addEventListener('pointermove', ev => lpMove(ev.clientX, ev.clientY, ev.pointerId), { passive: true });
    document.addEventListener('pointerup', ev => lpEnd(ev.pointerId, true));
    document.addEventListener('pointercancel', ev => lpEnd(ev.pointerId, false));
    document.addEventListener('touchend', () => { // pointercancel 로 남은 억제 시각을 손 뗀 직후로 줄인다
      if (!lpState && lpSuppressUntil > performance.now() + 450) lpSuppressUntil = performance.now() + 450;
    }, { passive: true });
  } else {
    document.addEventListener('touchstart', ev => {
      if (!ev.touches || ev.touches.length !== 1) { lpEnd(null, false); return; }
      const t = ev.touches[0]; lpDown(ev.target, t.clientX, t.clientY, t.identifier);
    }, { passive: true });
    document.addEventListener('touchmove', ev => {
      if (!lpState || !ev.touches || ev.touches.length !== 1) return;
      const t = ev.touches[0]; lpMove(t.clientX, t.clientY, t.identifier);
    }, { passive: true });
    document.addEventListener('touchend', ev => {
      const t = ev.changedTouches && ev.changedTouches[0]; lpEnd(t ? t.identifier : null, true);
    });
    document.addEventListener('touchcancel', ev => {
      const t = ev.changedTouches && ev.changedTouches[0]; lpEnd(t ? t.identifier : null, false);
    });
    document.addEventListener('mousedown', ev => { if (ev.button === 0) lpDown(ev.target, ev.clientX, ev.clientY, 'm'); });
    document.addEventListener('mousemove', ev => lpMove(ev.clientX, ev.clientY, 'm'));
    document.addEventListener('mouseup', () => lpEnd('m', true));
  }
  /* 길게 누르기 후 손을 떼며 오는 click 1회 억제 — 상세 모달(mem-open·place-view)·체크 해제(sel-toggle) 방지
     · 카드가 화면 아래쪽이라 새로 뜬 하단 선택 바(#sel-bar)가 손가락 밑에 겹쳐도 그 click 도 그대로 억제한다 */
  document.addEventListener('click', ev => {
    if (!lpSuppressUntil) return;
    if (performance.now() > lpSuppressUntil) { lpSuppressUntil = 0; return; }
    lpSuppressUntil = 0;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  }, true);
  /* 길게 누를 때 뜨는 브라우저 컨텍스트 메뉴(텍스트 선택·이미지 메뉴) 억제 — 대상 카드 한정 */
  document.addEventListener('contextmenu', ev => {
    const t = ev.target;
    if (t && t.closest && t.closest('#mem-timeline .d-card, #mem-timeline .d-tl-trip, #place-list .d-place-card')) ev.preventDefault();
  });

  /* ═══════════════ v63 — ⠿ Pointer Events 드래그 앤 드롭 (모바일 터치 + PC 마우스) ═══════════════
     · ⠿ 핸들에서만 시작(touch-action:none) · 5px 이상 움직이면 고스트·파란 삽입선(.d-dnd-line)·대상 DAY 하이라이트
     · 같은 DAY 안에는 순서(order) 재계산, 다른 DAY 로 놓으면 start_date 변경 + order 저장
     · 화면 가장자리 근처에서 자동 미세 스크롤 · navigator.vibrate(15) · 손 뗄 때 click 1회 억제 · Escape/pointercancel 취소 */
  const DND_MOVE_MIN = 5;
  let dndPending = null;
  let dndRaf = 0, dndLastX = 0, dndLastY = 0, dndSuppressUntil = 0;
  function dndScrollEl() {
    const modal = document.getElementById('trip-view-modal');
    return modal ? modal.closest('.modal-backdrop') : null;
  }
  function dndCardInfo(card) {
    const kind = card.dataset.dndKind || '', id = card.dataset.dndId || '';
    if (kind === 'plan') return { kind, id, linkKind: '', date: card.dataset.dndDate || '' };
    if (kind === 'stay') return { kind, id, linkKind: '', date: card.dataset.dndDate || '' };
    if (kind === 'link') return { kind, id, linkKind: card.dataset.dndLinkkind || '', date: card.dataset.dndDate || '' };
    return null;
  }
  function dndBegin(st, ev) {
    const card = st.card, rect = card.getBoundingClientRect();
    st.active = true;
    st.grabX = ev.clientX - rect.left; st.grabY = ev.clientY - rect.top;
    const ghost = card.cloneNode(true);
    ghost.id = 'dnd-ghost';
    ghost.classList.remove('d-dnd-source', 'is-next');
    ghost.classList.add('d-dnd-ghost');
    ghost.removeAttribute('data-dnd-card');
    ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    ghost.style.position = 'fixed'; ghost.style.left = '0'; ghost.style.top = '0'; ghost.style.margin = '0';
    ghost.style.width = rect.width + 'px'; ghost.style.pointerEvents = 'none'; ghost.style.zIndex = '300';
    document.body.appendChild(ghost);
    st.ghost = ghost;
    card.classList.add('d-dnd-source');
    document.body.classList.add('d-dnd-dragging');
    const line = document.createElement('div');
    line.className = 'd-dnd-line'; line.id = 'dnd-line'; line.setAttribute('aria-hidden', 'true');
    st.line = line;
    try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) { }
    dndMove(ev.clientX, ev.clientY);
    dndRaf = requestAnimationFrame(dndAutoScroll);
  }
  function dndComputeTarget(st, x, y) {
    const modal = document.getElementById('trip-view-modal'); if (!modal) return null;
    const groups = [...modal.querySelectorAll('.d-sub-daygroup')];
    if (!groups.length) return null;
    let g = groups.find(el => { const r = el.getBoundingClientRect(); return y >= r.top - 8 && y <= r.bottom + 8; });
    if (!g) {
      let bd = Infinity;
      groups.forEach(el => { const r = el.getBoundingClientRect(); const d = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0); if (d < bd) { bd = d; g = el; } });
    }
    if (!g) return null;
    const ds = g.dataset.date || ''; if (!ds) return null;
    groups.forEach(el => el.classList.toggle('d-dnd-over', el === g));
    const cards = [...g.querySelectorAll('[data-dnd-card]')].filter(c => c !== st.card);
    let index = cards.length;
    for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (y < r.top + r.height / 2) { index = i; break; } }
    const line = st.line;
    if (line) {
      const items = g.querySelector('.d-sub-dayitems');
      if (items) {
        if (index < cards.length) items.insertBefore(line, cards[index]);
        else { const last = cards[cards.length - 1]; items.insertBefore(line, last ? last.nextSibling : items.firstChild); }
      } else {
        const empty = g.querySelector('.d-sub-dayempty');
        if (empty) g.insertBefore(line, empty); else g.appendChild(line);
      }
    }
    return { date: ds, index };
  }
  function dndMove(x, y) {
    const st = dndPending; if (!st || !st.active) return;
    dndLastX = x; dndLastY = y;
    if (st.ghost) st.ghost.style.transform = `translate(${Math.round(x - st.grabX)}px, ${Math.round(y - st.grabY)}px) scale(1.03)`;
    st.drop = dndComputeTarget(st, x, y);
  }
  function dndAutoScroll() {
    const st = dndPending; if (!st || !st.active) { dndRaf = 0; return; }
    const sc = dndScrollEl();
    if (sc && sc.scrollHeight > sc.clientHeight + 1) {
      const r = sc.getBoundingClientRect(); const edge = 72; let v = 0;
      if (dndLastY < r.top + edge) v = -Math.ceil((r.top + edge - dndLastY) / 8);
      else if (dndLastY > r.bottom - edge) v = Math.ceil((dndLastY - (r.bottom - edge)) / 8);
      if (v) { v = Math.max(-16, Math.min(16, v)); sc.scrollTop += v; dndMove(dndLastX, dndLastY); }
    }
    dndRaf = requestAnimationFrame(dndAutoScroll);
  }
  function dndCleanup(st) {
    if (!st) return;
    cancelAnimationFrame(dndRaf); dndRaf = 0;
    if (st.ghost && st.ghost.parentNode) st.ghost.parentNode.removeChild(st.ghost);
    if (st.line && st.line.parentNode) st.line.parentNode.removeChild(st.line);
    if (st.card) st.card.classList.remove('d-dnd-source');
    document.querySelectorAll('.d-sub-daygroup.d-dnd-over').forEach(el => el.classList.remove('d-dnd-over'));
    document.body.classList.remove('d-dnd-dragging');
    try { if (st.handle && st.handle.releasePointerCapture) st.handle.releasePointerCapture(st.pointerId); } catch (e) { }
  }
  function dndFinish(commit) {
    const st = dndPending; if (!st) return;
    dndPending = null;
    const wasActive = !!st.active;
    dndCleanup(st);
    if (!wasActive) return;
    dndSuppressUntil = performance.now() + 450; // 손 뗄 때 click 1회 억제 (상세 모달·수정 오오픈 방지)
    if (!commit) return;
    const info = dndCardInfo(st.card);
    if (!info || !st.drop) return;
    Promise.resolve(applyTimelineDrop(Object.assign({}, info), Object.assign({}, st.drop))).catch(handleErr);
  }
  if (window.PointerEvent) {
    document.addEventListener('pointerdown', ev => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      const t = ev.target;
      const h = (t && t.closest) ? t.closest('.d-dnd-handle') : null;
      if (!h) return;
      if (!S.modal || S.modal.type !== 'trip-view' || S.quickTime || timelineDropBusy) return;
      const card = h.closest('[data-dnd-card]'); if (!card) return;
      if (dndPending) dndFinish(false);
      ev.preventDefault(); // 텍스트 선택·이미지 드래그 방지 (touch-action:none 은 CSS 에서 핸들에만)
      dndPending = { pointerId: ev.pointerId, handle: h, card, x0: ev.clientX, y0: ev.clientY, active: false, drop: null, ghost: null, line: null };
      try { h.setPointerCapture(ev.pointerId); } catch (e) { }
    }, { passive: false });
    document.addEventListener('pointermove', ev => {
      const st = dndPending; if (!st || ev.pointerId !== st.pointerId) return;
      if (!st.active) {
        const dx = ev.clientX - st.x0, dy = ev.clientY - st.y0;
        if (Math.sqrt(dx * dx + dy * dy) < DND_MOVE_MIN) return;
        dndBegin(st, ev);
        return;
      }
      if (ev.cancelable) { try { ev.preventDefault(); } catch (e) { } }
      dndMove(ev.clientX, ev.clientY);
    }, { passive: false });
    document.addEventListener('pointerup', ev => { if (dndPending && ev.pointerId === dndPending.pointerId) dndFinish(true); });
    document.addEventListener('pointercancel', ev => { if (dndPending && ev.pointerId === dndPending.pointerId) dndFinish(false); });
  }
  /* 드래그 후 손을 떼며 오는 click 1회 억제 — 카드 탭(상세·수정) 오오픈 방지 */
  document.addEventListener('click', ev => {
    if (!dndSuppressUntil) return;
    if (performance.now() > dndSuppressUntil) { dndSuppressUntil = 0; return; }
    dndSuppressUntil = 0;
    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
  }, true);
  document.addEventListener('contextmenu', ev => {
    const t = ev.target;
    if (t && t.closest && t.closest('.d-dnd-handle')) ev.preventDefault();
  });

  /* v67 — 저장된 커스텀 유형 칩 길게 누르기(600ms)로 삭제 (× 버튼도 함께 제공) */
  let catLpTimer = 0, catLpEl = null, catLpSuppressUntil = 0;
  document.addEventListener('pointerdown', ev => {
    const t = ev.target;
    const el = t && t.closest ? t.closest('.d-catchip-saved') : null;
    if (!el || !S.draft) return;
    catLpEl = el; clearTimeout(catLpTimer);
    catLpTimer = setTimeout(() => {
      catLpTimer = 0;
      const name = String(el.dataset.val || '');
      if (!name) return;
      catLpSuppressUntil = performance.now() + 500;
      customCatsForget(name);
      const d = S.draft;
      if (d && d.catCustom === name) { d.cat = '일상'; d.catCustom = ''; d.catCustomOpen = false; }
      try { if (S.modal && S.modal.type === 'mem-edit') renderModalKeepScroll(); } catch (e) { }
      try { if (navigator.vibrate) navigator.vibrate(20); } catch (e) { }
      toast(`‘${name}’ 유형을 지웠어요`);
    }, 600);
  }, { passive: true });
  const catLpCancel = () => { clearTimeout(catLpTimer); catLpTimer = 0; catLpEl = null; };
  document.addEventListener('pointerup', catLpCancel, { passive: true });
  document.addEventListener('pointercancel', catLpCancel, { passive: true });
  document.addEventListener('click', ev => {
    if (!catLpSuppressUntil) return;
    if (performance.now() > catLpSuppressUntil) { catLpSuppressUntil = 0; return; }
    catLpSuppressUntil = 0;
    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
  }, true);

  /* v67 — 단위 검증용 읽기 전용 훅(동작·저장 없음 · isTripActive/end_time 판정 등 순수 함수만 노출) */
  try {
    window.__ourlogV67 = {
      isTripActive, tripParse, tripMemoEncode, tripDDayInfo, recordTypeOf, memExtra, customCatsLoad, customCatsRemember,
      circNum, timelineDayMap: tripDayMapHTML, dayMapStops,
    };
    window.__ourlogV69 = {
      parseWon, fmtWon, kakaoPlaceLinkUrl, tripCoverPhotoId, tripCostTotal, linkedAmountOf,
      dayColorForDate, dayMapLineGroups, DAY_COLORS, tripDayMapHTML, dayMapStops, subParse, subMemoEncode, tripParse, tripMemoEncode, shareModelOf, tripDetailModalHTML,
    };
    /* v70 — 📍 다녀온 핀 · 🎄 연말 결산 통합(recap.js) 단위 검증용 읽기 전용 훅(동작·저장 없음) */
    window.__ourlogV70 = {
      PIN_TYPES: (window.OurLogPins && window.OurLogPins.TYPES) || [], pinValidCoord: (a, b) => !!(window.OurLogPins && window.OurLogPins.validCoord(a, b)),
      pinsEntriesAll: () => (window.OurLogPins ? window.OurLogPins.entries() : []), pinsCounts: all => (window.OurLogPins ? window.OurLogPins.counts(all || window.OurLogPins.entries()) : {}),
      pinsMiniCardHTML: e => (window.OurLogPins ? window.OurLogPins.miniCardHTML(e) : ''), mapModeTabsHTML: m => (window.OurLogPins ? window.OurLogPins.mapModeTabsHTML(m) : ''),
      recapCtx, recapModalHTML, openRecapModal, recapValidYear,
    };
    /* v72 — 게이트·장소별·사진 연결·ZIP 백업 단위 검증용 읽기 전용 훅(동작·저장 없음) */
    window.__ourlogV72 = {
      placeGroupsAll, tripGalleryOf, recordPhotoList, subPhotosOf, tripPhotoTargets, buildZipIndexHTML, zipStore, crc32: zipCrc32, placeGroupKey,
      backfill: () => undefined,
    };
    /* v71 — 🧭 가까운 내 기록 단위 검증용 읽기 전용 훅(거리 계산·정렬만 노출 · 위치 저장·전송 없음) */
    window.__ourlogV71 = {
      haversine: (a, b, c, d) => (window.OurLogPins ? window.OurLogPins.haversine(a, b, c, d) : null),
      fmtDist: m => (window.OurLogPins ? window.OurLogPins.fmtDist(m) : ''),
      nearItems: (entries, pos) => (window.OurLogPins ? window.OurLogPins.nearItems(entries, pos) : []),
      nearbyState: () => (window.OurLogPins ? window.OurLogPins.nearbyState() : null),
    };
  } catch (e) { }

  /* v70 — 신규 모듈 pins.js 에 date.js 헬퍼·상태 접근을 연결한다 */
  if (window.OurLogPins && typeof window.OurLogPins.init === 'function') {
    window.OurLogPins.init({
      getData: () => S.data,
      getFilter: () => S.pinsFilter,
      getSelected: () => S.pinsSelected,
      setSelected: id => { S.pinsSelected = id; },
      getMapMode: () => S.mapMode,
      isMapActive: () => mapActive(),
      rerender: () => keepScrollRender(), // v71 — 가까운 순 상태 변화(위치 확인 중 → 완료/실패) 때 지도 화면 다시 그리기
      today: () => todayKST(),
      hydratePhotos,
      loadKakaoMaps,
      dayMapResolveCoord,
      helpers: { placeParse, placeRateSummary, placeCatLabel, placeCatIcon, placeKakaoIdOfUrl, subParse, isCandSub, subCoords, subKindIcon2, isStaySub, tripParse, recordTypeOf, memExtra, memoryDate, dateKey, shortDate, fullDateLabel, starsText },
    });
  }

  /* ═══════════════ start ═══════════════ */
  boot();
})();
