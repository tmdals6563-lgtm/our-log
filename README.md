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
| `sw.js` | Service Worker — 같은 출처 정적 자산만 네트워크 우선 + 오프라인 캐시 폴백 (Supabase·API·개인 데이터는 캐시하지 않음) |

## 보안

- Supabase 테이블은 RLS ON + `SECURITY DEFINER` RPC 로만 접근합니다.
- 공유 PIN(`ledger_date_login`)으로 발급되는 `date` 스코프 토큰만 사용하며, 개인 지출·수입·자산·대출은 서버 수준에서 조회되지 않습니다.
- 기록(`ledger_date_memories`)·사진(`ledger_date_memory_photos`)·지역(`ledger_date_sigungu_ok`) RPC 는 가계부(`household-ledger`) 프로젝트와 공유합니다. DB 스키마·데이터는 양쪽 앱이 그대로 공유하며, 이 저장소는 프론트엔드만 분리한 것입니다.
