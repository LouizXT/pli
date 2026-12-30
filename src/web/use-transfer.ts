import { useCallback, useEffect, useRef, useState } from "react";
import { loadReviewItems, previewFirstTen, resetNotFound, resolveReview, runQueue, type PreviewResult, type Progress, type ResolveChoice, type ReviewItem, type RunResult } from "../transfer/engine.ts";
import { createScreenLock, withTransferLock } from "../transfer/locks.ts";
import type { JobRecord } from "../transfer/store.ts";
import type { emptyCounts } from "../transfer/types.ts";
import type { GoogleSession } from "./google.ts";
import type { PlaylistView } from "./playlists.ts";
import { formatReset } from "./quota.ts";
import type { SpotifyClient } from "./spotify-api.ts";
import { getStore, makeEngineDeps } from "./transfer-env.ts";
import { SHOWS_CODE, STOP_TEXT, lockManager } from "./transfer-ui.tsx";

const NOT_AUDIO_TEXT = "공식 음원이나 공식 뮤직비디오가 아니라서 넣지 않았어요. 유튜브 뮤직에서 곡의 「공유」 링크를 복사해 주세요.";

/** 옮기기가 어떻게 끝났는지: 끝까지 함 / 중간에 멈춤 / 시작하지 못함·다른 탭이 하는 중 */
export type RunEnd = "result" | "stopped" | "none";

export interface TransferOptions {
  client: SpotifyClient;
  google: GoogleSession | undefined;
  loggedIn: boolean;
  views: PlaylistView[];
  selected: ReadonlySet<string>;
  /** 옮기기를 시작한 직후(모든 옮기기 경로가 같다) */
  onRunStart: () => void;
  onRunEnd: (outcome: RunEnd) => void;
  /** 「먼저 10곡만 찾아보기」를 시작한 직후 */
  onPreviewStart: () => void;
}

/**
 * 옮기기의 상태와 동작. 예전 Transfer 화면에 있던 것을 동작 그대로 옮겼다. 화면이 바뀌어도 사라지지 않도록 App에서 늘 부른다.
 * 확인 창은 화면이 맡고, 여기서는 확인을 받은 뒤에 부르는 `run`만 YouTube에 쓴다.
 */
export function useTransfer(opts: TransferOptions) {
  const { client, google, loggedIn, views, selected } = opts;
  const events = useRef(opts);
  events.current = opts;

  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [storeOk, setStoreOk] = useState(true);
  const [mode, setMode] = useState<"idle" | "previewing" | "running">("idle");
  const [message, setMessage] = useState<string>();
  const [preview, setPreview] = useState<PreviewResult>();
  const [progress, setProgress] = useState<Progress>();
  const [results, setResults] = useState<RunResult[]>([]);
  const [reviews, setReviews] = useState<Record<string, ReviewItem[]>>({});
  const [wakeOk, setWakeOk] = useState(true);
  const [stopping, setStopping] = useState(false);
  const abortRef = useRef<AbortController | undefined>(undefined);

  const refreshJobs = useCallback(async () => {
    const store = await getStore();
    if (!store) return setStoreOk(false);
    setJobs(await store.listJobs());
  }, []);
  useEffect(() => {
    if (loggedIn) void refreshJobs();
  }, [loggedIn, refreshJobs]);

  const running = mode === "running";

  // 옮기는 동안 새로고침·닫기를 하면 경고한다.
  useEffect(() => {
    if (!running) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [running]);

  const resetText = () => formatReset(Date.now());
  const selectedIds = views.filter((v) => selected.has(v.id) && v.selectable).map((v) => v.id);
  const nameOf = (id: string) => views.find((v) => v.id === id)?.name ?? "이전에 하던 플레이리스트";

  const locks = lockManager;

  const loadReviews = useCallback(async (rs: RunResult[], deps: ReturnType<typeof makeEngineDeps>) => {
    const next: Record<string, ReviewItem[]> = {};
    for (const r of rs) {
      if (r.counts.review === 0) continue;
      try {
        next[r.playlistId] = await loadReviewItems(deps, r.playlistId, r.tracks);
      } catch {
        /* 후보를 못 읽으면 다음에 이어서 할 때 다시 보인다 */
      }
    }
    setReviews(next);
  }, []);

  /** adopt: Spotify 플레이리스트 id → 이어 쓸 YouTube 플레이리스트 id(앱에서 가져온 목록) */
  const run = async (ids: string[], adopt?: Record<string, string>) => {
    if (!google) return;
    const store = await getStore();
    if (!store) return setStoreOk(false);
    const ctl = new AbortController();
    abortRef.current = ctl;
    setMessage(undefined);
    setPreview(undefined);
    setResults([]);
    setReviews({});
    setProgress(undefined);
    setStopping(false);
    setMode("running");
    events.current.onRunStart();
    const deps = makeEngineDeps({ client, google, store, signal: ctl.signal, onProgress: setProgress });
    const screen = createScreenLock((navigator as unknown as { wakeLock?: Parameters<typeof createScreenLock>[0] }).wakeLock, document);
    let outcome: RunEnd = "none";
    try {
      const out = await withTransferLock(locks(), async () => {
        setWakeOk(await screen.acquire());
        try {
          return await runQueue(deps, ids, undefined, adopt);
        } finally {
          await screen.release();
        }
      });
      if (out.status === "busy") {
        setMessage("다른 탭에서 옮기는 중이에요. 그 탭을 먼저 끝내 주세요.");
      } else {
        setResults(out.value);
        await loadReviews(out.value, deps);
        if (out.status === "unsupported") setMessage("이 브라우저는 탭 중복 실행을 막지 못해요. 다른 탭에서 동시에 옮기지 마세요.");
        const last = out.value[out.value.length - 1];
        if (last) outcome = last.stop !== "finished" ? "stopped" : "result";
      }
    } catch {
      setMessage("예상하지 못한 문제로 멈췄어요. 잠시 뒤 다시 해 주세요.");
    } finally {
      setMode("idle");
      void refreshJobs();
      events.current.onRunEnd(outcome);
    }
  };

  const startPreview = async () => {
    const id = selectedIds[0];
    if (!google || !id || selectedIds.length !== 1) return;
    const store = await getStore();
    if (!store) return setStoreOk(false);
    setMode("previewing");
    setMessage(undefined);
    setResults([]);
    setPreview(undefined);
    events.current.onPreviewStart();
    try {
      setPreview(await previewFirstTen(makeEngineDeps({ client, google, store }), id));
    } catch {
      setMessage("찾아보지 못했어요. 잠시 뒤 다시 해 주세요.");
    } finally {
      setMode("idle");
    }
  };

  /** 처리한 곡의 상태를 화면에 반영한다: 이전 상태(확인 필요 또는 음원 못 찾음)의 개수를 줄이고 새 상태를 늘린다. */
  const applyRow = (playlistId: string, trackId: string, status: keyof ReturnType<typeof emptyCounts>, videoId?: string) => {
    setReviews((cur) => ({ ...cur, [playlistId]: (cur[playlistId] ?? []).filter((x) => x.track.id !== trackId) }));
    setResults((cur) =>
      cur.map((x) => {
        if (x.playlistId !== playlistId) return x;
        const prev = x.rows.find((row) => row.trackId === trackId)?.status;
        const counts = { ...x.counts };
        if (prev) counts[prev] -= 1;
        counts[status] += 1;
        return {
          ...x,
          counts,
          rows: x.rows.map((row) => (row.trackId === trackId ? { ...row, status, ...(videoId ? { videoId } : {}) } : row)),
          // 곡에 배정된 영상은 남는 영상이 아니다
          ...(x.extras && videoId ? { extras: x.extras.filter((e) => e.videoId !== videoId) } : {}),
        };
      }),
    );
    void refreshJobs();
  };

  const resolve = async (playlistId: string, trackId: string, choice: ResolveChoice): Promise<string | undefined> => {
    if (!google) return "Google을 먼저 연결해 주세요.";
    const store = await getStore();
    if (!store) return "저장 공간을 쓸 수 없어요.";
    const deps = makeEngineDeps({ client, google, store });
    // 끝난 작업은 저장 값이 지워져 있어서, 결과 화면이 들고 있는 작업과 곡 기록으로 되살린다.
    const res = results.find((x) => x.playlistId === playlistId);
    const fallback = res?.job ? { job: res.job, rows: res.rows } : undefined;
    const out = await withTransferLock(locks(), () => resolveReview(deps, playlistId, trackId, choice, fallback));
    if (out.status === "busy") return "다른 탭에서 옮기는 중이에요.";
    const r = out.value;
    if (!r.ok) {
      if (r.reason === "not-audio") return NOT_AUDIO_TEXT;
      if (r.reason === "stop") {
        const code = SHOWS_CODE.has(r.stop) && r.detail ? ` (오류 코드: ${r.detail})` : "";
        if (!r.kept) return `${STOP_TEXT[r.stop](resetText())}${code}`;
        // 고른 영상은 matched로 남아 있다: 목록에서 빼고 이어서 옮기기에서 넣는다.
        applyRow(playlistId, trackId, "matched", choice.kind === "video" ? choice.videoId : undefined);
        // 곡이 목록에서 빠지면 곡 줄의 안내도 사라지므로 화면 위에 보여 준다.
        setMessage(`${STOP_TEXT[r.stop](resetText())}${code} 고른 영상은 기억해 뒀어요. 「이어서 옮기기」를 누르면 넣어요.`);
        return undefined;
      }
      return "이어서 옮기기를 한 번 눌러 상태를 다시 읽어 주세요.";
    }
    applyRow(playlistId, trackId, r.status, choice.kind === "video" ? choice.videoId : undefined);
    return undefined;
  };

  const retryNotFound = async (r: RunResult) => {
    const store = await getStore();
    if (!store) return setStoreOk(false);
    const ids = r.rows.filter((x) => x.status === "not_found").map((x) => x.trackId);
    await resetNotFound(store, r.playlistId, ids, Date.now());
    // 끝난 가져온 목록 작업은 기록이 지워져 있다: 대상을 다시 알려 줘야 새 플레이리스트를 만들지 않는다.
    const ytId = r.job?.adopted ? r.job.ytPlaylistId : undefined;
    void run([r.playlistId], ytId ? { [r.playlistId]: ytId } : undefined);
  };

  /** 남는 영상을 뺀 뒤: 그 영상을 결과의 남는 영상 목록에서도 지운다(화면을 나갔다 와도 다시 나오지 않게). */
  const dropExtras = (playlistId: string, videoIds: string[]) => {
    const gone = new Set(videoIds);
    setResults((cur) => cur.map((x) => (x.playlistId === playlistId && x.extras ? { ...x, extras: x.extras.filter((e) => !gone.has(e.videoId)) } : x)));
  };

  /** 「멈추기」: 다음 호출 전에 멈춘다. 눌렀다는 표시를 바로 보여 준다. */
  const abort = () => {
    setStopping(true);
    abortRef.current?.abort();
  };

  /** Spotify 로그아웃이나 데이터 삭제 뒤: 화면이 들고 있던 결과·확인 필요·미리보기·안내를 비운다. */
  const reset = () => {
    setResults([]);
    setReviews({});
    setPreview(undefined);
    setProgress(undefined);
    setMessage(undefined);
    setJobs([]);
    setStoreOk(true);
  };

  const last = results[results.length - 1];
  const stopped = last && last.stop !== "finished" ? last : undefined;

  return {
    jobs,
    storeOk,
    mode,
    running,
    previewing: mode === "previewing",
    message,
    preview,
    progress,
    results,
    reviews,
    wakeOk,
    stopping,
    selectedIds,
    stopped,
    nameOf,
    resetText,
    run,
    startPreview,
    resolve,
    retryNotFound,
    dropExtras,
    abort,
    reset,
    refreshJobs,
  };
}

export type TransferApi = ReturnType<typeof useTransfer>;
