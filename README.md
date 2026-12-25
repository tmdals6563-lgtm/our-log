# 우리, 기록 (our-log)

둘만의 순간 기록 · 대한민국 전국 지도 — GitHub Pages 정적 웹앱 + Supabase(가계부와 같은 프로젝트·같은 DB).

- https://tmdals6563-lgtm.github.io/our-log/

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 앱 셸 (홈 화면 추가용 메타·manifest·아이콘) |
| `date.js` | 기록 타임라인·상세 모달·라이트박스·사진 업로드 + 대한민국 시·도 / 시·군·구 색칠 지도 2단계 흐름 |
| `date.css` | 로즈 테마 스타일 (PC·모바일 반응형) |
| `styles.css` | 공통 UI |
| `korea-map-data.js` | 2026-07-01 행정구역 개편 기준 시·도 16 / 시·군·구 254 경계 로컬 번들 |
| `config.js` | Supabase URL + 공개용 publishable 키만 |
| `manifest.webmanifest` · `favicon.svg` · `icon-*.png` | PWA manifest·파비콘·홈 화면 아이콘 |
| `notif.js` | 🔔 알림 설정(5개 그룹 · 작성자별 `our_log_notif_prefs_v1_<user>` · 사전 알림·방해금지·쿨다운·키워드) + 인앱 상단 토스트·기기 알림·웹 푸시 구독 준비 |
| `sw.js` | Service Worker — 같은 출처 정적 자산만 네트워크 우선 + 오프라인 캐시 폴백 (Supabase·API·개인 데이터는 캐시하지 않음) · v84 웹 푸시 `push`/`notificationclick` |

## 보안

- Supabase 테이블은 RLS ON + `SECURITY DEFINER` RPC 로만 접근합니다.
- 공유 PIN(`ledger_date_login`)으로 발급되는 `date` 스코프 토큰만 사용하며, 개인 지출·수입·자산·대출은 서버 수준에서 조회되지 않습니다.
- 기록(`ledger_date_memories`)·사진(`ledger_date_memory_photos`)·지역(`ledger_date_sigungu_ok`) RPC 는 가계부(`household-ledger`) 프로젝트와 공유합니다. DB 스키마·데이터는 양쪽 앱이 그대로 공유하며, 이 저장소는 프론트엔드만 분리한 것입니다.

## 알림(v84)

- ⚙️ 설정 → 🔔 알림 설정: 전체·방식 / 상대방 활동별 10종 / 다가오는 일정 사전 알림(기념일·여행·일정·상대 근무표) / 리마인더·키워드 필터 / 방해금지·묶음 규칙. 작성자별 `localStorage` 에 즉시 저장됩니다.
- 알림함 모달 상단 `전체 | 안 읽음` 필터 칩 · `⚙️ 알림 설정` 바로가기 · 계산형 알림은 `자동` 배지.
- 백그라운드 웹 푸시는 2026-12-25 서버 연결 완료(v85): `config.js` 에 공개 VAPID 키·Edge Function 주소가 들어 있고, `ledger_push_subscriptions` 표 · RPC 3종 · Edge Function `send-push` 가 Supabase에 배포됐습니다(비밀키는 Supabase secrets 에만). 각 기기의 ⚙️ 설정 → 🔔 알림 설정 → 알림 권한 요청 → **백그라운드 웹 푸시** 스위치 ON 으로 켭니다.
