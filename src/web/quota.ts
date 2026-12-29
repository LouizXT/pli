const TZ = "America/Los_Angeles";

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

function laParts(ms: number) {
  const o: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

/** 그 시각의 태평양 시간 UTC 오프셋(ms). 서머타임이면 -7시간, 아니면 -8시간. */
function offsetMs(ms: number): number {
  const p = laParts(ms);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** 다음 태평양 자정(YouTube 하루 한도가 초기화되는 시각)의 epoch ms. */
export function nextPacificMidnight(nowMs: number): number {
  const p = laParts(nowMs);
  const localMidnight = Date.UTC(p.year, p.month - 1, p.day + 1);
  // 서머타임 경계가 하루 안에 있으면 오프셋이 달라지므로 두 번 맞춘다.
  let guess = localMidnight - offsetMs(localMidnight);
  guess = localMidnight - offsetMs(guess);
  return guess;
}

/** 사용자 현지 시각으로 보여 줄 문장. */
export function formatReset(nowMs: number, locale = "ko-KR"): string {
  return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(
    new Date(nextPacificMidnight(nowMs)),
  );
}
