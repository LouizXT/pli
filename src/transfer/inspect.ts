import { isArtTrack, isOfficialAudio, parseArtTrackDescription, type VideoInfo } from "../core/art-track.ts";
import { closest, decide, splitTitle } from "../core/match.ts";
import { titlesOf } from "../core/names.ts";
import type { SourceItem } from "./types.ts";

// YouTube Music 앱으로 먼저 옮긴 플레이리스트를 원본 Spotify 목록과 맞춰 보는 순수 함수들(네트워크·저장소 없음).
// 판정은 모두 decide()가 한다. 여기서는 어떤 영상을 어느 곡과 비교할지만 좁힌다.

export interface InspectResult {
  /** 곡 id → 맞는 음원(확정) 영상 id. 영상 하나는 곡 하나에만 배정한다. */
  matched: Map<string, string>;
  /** 곡 id → 이미 다른 곡에 배정된 영상(같은 곡이 원본에 두 번 있는 경우 등) */
  duplicates: Map<string, string>;
  /** 곡 id → 확인이 필요한 아트 트랙 후보 영상 id들 */
  review: Map<string, string[]>;
  /** 목록에서 맞는 음원을 못 찾은 곡 id(원본 순서) */
  missing: string[];
  /** 확인 필요인 곡마다 가장 가까운 후보의 이유 코드 조합(정렬해 `+`로 이음)별 곡 수. 곡 정보는 없다. */
  reviewCodes: Record<string, number>;
}

/** 길이 차가 이 이하인 영상은 제목이 달라도(번역) 후보로 본다. match.ts의 번역 제목 규칙과 같은 값. */
const NEAR_DURATION_SEC = 2;

/**
 * 목록의 영상(videoIds, 순서대로)과 원본 곡을 맞춘다. 아트 트랙(설명란을 읽을 수 있는 것)만 후보다.
 * 곡마다 후보 묶음 = 별칭 중 하나와 본제목이 같은 영상 ∪ 길이 차가 2초 이하인 영상(번역된 제목용)이고, decide()는 그 묶음에만 돌린다.
 * `taken`은 이미 다른 곡이 쓰고 있는 영상(이미 넣은 곡의 영상): 1차에서는 쓰지 않고, 2차 duplicate 판정에만 쓴다.
 * 1차: 원본 순서로, 아직 안 쓴 영상 중 확정(matched)이면 배정한다. 모든 곡에 1차를 끝낸 뒤
 * 2차: 남은 곡 중 이미 쓴 영상까지 포함해 확정이면 duplicates, 아니면 안 쓴 영상으로 확인 필요(review)이면 review, 나머지는 missing.
 */
export function inspectPlaylist(tracks: SourceItem[], videoIds: string[], videos: VideoInfo[], taken: ReadonlySet<string> = new Set()): InspectResult {
  const byId = new Map(videos.map((v) => [v.id, v]));
  const cands: { video: VideoInfo; base: string }[] = [];
  for (const id of new Set(videoIds)) {
    const video = byId.get(id);
    if (!video || !isArtTrack(video).ok) continue;
    const parsed = parseArtTrackDescription(video.description);
    if (!parsed) continue;
    cands.push({ video, base: splitTitle(parsed.title).base });
  }
  const byBase = new Map<string, VideoInfo[]>();
  for (const c of cands) {
    const list = byBase.get(c.base);
    if (list) list.push(c.video);
    else byBase.set(c.base, [c.video]);
  }
  const groupFor = (t: SourceItem): VideoInfo[] => {
    const seen = new Set<string>();
    const out: VideoInfo[] = [];
    const add = (v: VideoInfo) => {
      if (seen.has(v.id)) return;
      seen.add(v.id);
      out.push(v);
    };
    for (const base of new Set(titlesOf(t).map((x) => splitTitle(x).base))) for (const v of byBase.get(base) ?? []) add(v);
    for (const c of cands) if (typeof c.video.durationSec === "number" && Math.abs(c.video.durationSec - t.durationMs / 1000) <= NEAR_DURATION_SEC) add(c.video);
    return out;
  };

  const groups = new Map<string, VideoInfo[]>(tracks.map((t) => [t.id, groupFor(t)]));
  const used = new Set<string>();
  const out: InspectResult = { matched: new Map(), duplicates: new Map(), review: new Map(), missing: [], reviewCodes: {} };

  for (const t of tracks) {
    const free = (groups.get(t.id) ?? []).filter((v) => !used.has(v.id) && !taken.has(v.id));
    const v = decide(t, free);
    if (v.status === "matched" && v.videoId) {
      out.matched.set(t.id, v.videoId);
      used.add(v.videoId);
    }
  }
  for (const t of tracks) {
    if (out.matched.has(t.id)) continue;
    const all = groups.get(t.id) ?? [];
    const withUsed = decide(t, all);
    if (withUsed.status === "matched" && withUsed.videoId) {
      out.duplicates.set(t.id, withUsed.videoId);
      continue;
    }
    const free = decide(
      t,
      all.filter((v) => !used.has(v.id) && !taken.has(v.id)),
    );
    // 공식 업로드는 이 목록의 후보가 아니다(아트 트랙만 후보로 모았다).
    if (free.status === "review" && free.reviewIds.length > 0) {
      out.review.set(t.id, free.reviewIds);
      const e = closest(free.evaluations.filter((x) => x.outcome === "review"));
      if (e && e.codes.length > 0) {
        const key = [...e.codes].sort().join("+");
        out.reviewCodes[key] = (out.reviewCodes[key] ?? 0) + 1;
      }
    } else out.missing.push(t.id);
  }
  return out;
}

export type ExtraKind = "unavailable" | "official" | "not_audio" | "other_audio";

/** 원본 곡에 배정되지 않고 목록에 남은 영상 하나(화면에 보여 줄 값만) */
export interface Extra {
  videoId: string;
  title?: string;
  channelTitle?: string;
  durationSec?: number;
  kind: ExtraKind;
}

/**
 * 목록의 영상 중 usedIds(곡에 배정됐거나 확인 필요 후보인 영상)가 아닌 것을 종류별로 나눈다. 같은 영상은 한 번만.
 * unavailable: videos.list에 없음 / other_audio: 음원(아트 트랙)이지만 원본 곡과 안 맞음 / official: 공식 업로드 / not_audio: 그 밖에 음원이 아닌 영상.
 */
export function listExtras(videoIds: string[], videosById: ReadonlyMap<string, VideoInfo>, usedIds: ReadonlySet<string>): Extra[] {
  const out: Extra[] = [];
  for (const id of new Set(videoIds)) {
    if (usedIds.has(id)) continue;
    const v = videosById.get(id);
    if (!v) {
      out.push({ videoId: id, kind: "unavailable" });
      continue;
    }
    const kind: ExtraKind = isArtTrack(v).ok ? "other_audio" : isOfficialAudio(v) ? "official" : "not_audio";
    out.push({
      videoId: id,
      ...(v.title !== undefined ? { title: v.title } : {}),
      ...(v.channelTitle !== undefined ? { channelTitle: v.channelTitle } : {}),
      ...(v.durationSec !== undefined ? { durationSec: v.durationSec } : {}),
      kind,
    });
  }
  return out;
}
