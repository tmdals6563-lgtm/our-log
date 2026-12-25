// 가계부 Supabase 설정 (공개용 publishable 키만 포함) + 카카오맵 JavaScript 키(클라이언트 공개용 · 카카오 개발자 콘솔 도메인 등록으로 보호)
window.LEDGER_CONFIG = {
  url: "https://atsopojynqoatddckhvi.supabase.co",
  key: "sb_publishable_VRBEDcitVh8w2TlcwpaHbw__AK8G54E",
  functionsPath: "/rest/v1/rpc/",
  kakaoJsKey: "1deab1e20fc6f85f4bcd2eded6626562",
  // v85 — 🔔 백그라운드 웹 푸시 연결 완료(2026-12-25 · 공개용 값만 · VAPID 비밀키는 Supabase secrets 에만 있음)
  //   · PUSH_VAPID_PUBLIC_KEY : VAPID 공개키(base64url · 65바이트 uncompressed P-256)
  //   · PUSH_EDGE_URL         : Supabase Edge Function(send-push) 주소(verify_jwt=false · x-push-secret 헤더로 보호)
  PUSH_VAPID_PUBLIC_KEY: "BNikRZTlP857TcsvNr3l0-En2sK4FYXYCgQfqpg1fOXJMhhUiY6rZFmxfzKQvG7YPRUdleGAr6swO1XirogUWR4",
  PUSH_EDGE_URL: "https://atsopojynqoatddckhvi.supabase.co/functions/v1/send-push"
};
