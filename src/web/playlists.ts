import type { PlaylistSummary } from "./spotify-api.ts";

export const SONGS_PER_DAY = 100;

export interface PlaylistView extends PlaylistSummary {
  selectable: boolean;
  /** 선택할 수 없는 이유(화면에 그대로 보인다) */
  reason?: string;
}

/** Spotify 약관상 본인이 만든 플레이리스트만 옮길 수 있다. */
export function toView(p: PlaylistSummary, myId: string): PlaylistView {
  if (p.ownerId !== myId) {
    const reason = p.ownerId === "spotify" ? "Spotify가 만든 목록은 옮길 수 없어요." : "내가 만든 목록만 옮길 수 있어요.";
    return { ...p, selectable: false, reason };
  }
  if (p.total === 0) return { ...p, selectable: false, reason: "비어 있어요." };
  return { ...p, selectable: true };
}

export const toViews = (list: PlaylistSummary[], myId: string): PlaylistView[] => list.map((p) => toView(p, myId));

/** 선택 집합에서 선택할 수 없는 항목을 걸러낸다. */
export function sanitizeSelection(selected: ReadonlySet<string>, views: readonly PlaylistView[]): Set<string> {
  const ok = new Set(views.filter((v) => v.selectable).map((v) => v.id));
  return new Set([...selected].filter((id) => ok.has(id)));
}

export function totalSongs(views: readonly PlaylistView[], selected: ReadonlySet<string>): { songs: number; unknown: number } {
  let songs = 0;
  let unknown = 0;
  for (const v of views) {
    if (!selected.has(v.id) || !v.selectable) continue;
    if (v.total === undefined) unknown++;
    else songs += v.total;
  }
  return { songs, unknown };
}

/** 예상 일수. 하루 검색 한도(100회)를 곡마다 1회로 보고 계산한다. */
export function estimateDays(songs: number): number {
  return songs <= 0 ? 0 : Math.ceil(songs / SONGS_PER_DAY);
}
