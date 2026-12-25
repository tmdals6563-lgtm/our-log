// 가계부 Supabase 설정 (공개용 publishable 키만 포함) + 카카오맵 JavaScript 키(클라이언트 공개용 · 카카오 개발자 콘솔 도메인 등록으로 보호)
window.LEDGER_CONFIG = {
  url: "https://atsopojynqoatddckhvi.supabase.co",
  key: "sb_publishable_VRBEDcitVh8w2TlcwpaHbw__AK8G54E",
  functionsPath: "/rest/v1/rpc/",
  kakaoJsKey: "1deab1e20fc6f85f4bcd2eded6626562",
  // v84 — 🔔 백그라운드 웹 푸시(선택) · 비밀키가 아닌 공개용 값만 적는다(비우면 설정 화면에 「서버 설정 대기 중」으로 표시)
  //   · PUSH_VAPID_PUBLIC_KEY : VAPID 공개키(base64url · 예: BEl…)
  //   · PUSH_EDGE_URL         : Supabase Edge Function(send-push) 주소 · 예: https://<project>.supabase.co/functions/v1/send-push
  //   · 준비 방법은 work_our_log/push-setup/README.md 참고 · VAPID 비밀키는 절대 이 파일에 넣지 않는다
  PUSH_VAPID_PUBLIC_KEY: "",
  PUSH_EDGE_URL: ""
};
