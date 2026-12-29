/** 앱 안 브라우저(카카오톡 등)에서는 Google 로그인이 막힌다. */
const IN_APP = /KAKAOTALK|NAVER\(inapp|NAVER\/|Instagram|FBAN|FBAV|FB_IAB|Line\/|DaumApps|everytimeApp|; wv\)/i;

export function isInAppBrowser(userAgent: string): boolean {
  return IN_APP.test(userAgent);
}
