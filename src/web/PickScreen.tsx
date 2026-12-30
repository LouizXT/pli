import { useState, type ReactNode } from "react";
import { PREVIEW_COUNT } from "../transfer/engine.ts";
import { ChevronDown } from "./icons.tsx";
import { SONGS_PER_DAY, effectiveMethod, type MoveMethod, type PlaylistView } from "./playlists.ts";
import { formatReset } from "./quota.ts";
import { RunConfirm } from "./RunConfirm.tsx";
import type { TransferApi } from "./use-transfer.ts";
import { BottomBar, Button, Check, Cover, NavRow, Notice, OpenLink, SkeletonRow, SpotifyLink, SpotifyMark, Split } from "./ui.tsx";

export type Load =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; views: PlaylistView[]; myName?: string };

const countText = (v: PlaylistView) => (v.total === undefined ? "곡 수 모름" : `${v.total}곡`);

interface Props {
  /** 휴대폰에서 보이는 칸: 목록(a) 또는 방법(b) */
  active: "a" | "b";
  load: Load;
  views: PlaylistView[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  songs: number;
  unknown: number;
  days: number;
  transfer: TransferApi;
  googleOn: boolean;
  /** 사용자가 누른 핸들러 안에서 바로 불러야 하는 Google 연결 */
  googleConnect: () => void;
  reload: () => void;
  goMethod: () => void;
  goImport: () => void;
  goResult: () => void;
}

/** 플레이리스트 화면과 방법 화면. 두 칸을 늘 함께 그려서 화면을 돌려도 선택이 그대로다. */
export function PickScreen(p: Props) {
  const { load, views, selected, songs, unknown, days, transfer, googleOn } = p;
  const [choice, setChoice] = useState<MoveMethod>("run");
  const [confirm, setConfirm] = useState(false);
  const count = transfer.selectedIds.length;
  const method = effectiveMethod(choice, count);
  const needGoogle = !googleOn;
  const mine = views.filter((v) => v.selectable);
  const others = views.filter((v) => !v.selectable);
  const hasResults = transfer.results.length > 0;

  const summary = (
    <div className="summary-text">
      <strong className="t-body-strong">
        {count === 0 ? "고른 목록이 없어요" : `${count}개 · ${songs}곡`}
      </strong>
      {count > 0 && <span className="muted small">{unknown > 0 ? `곡 수를 모르는 ${unknown}개 제외 · ` : ""}예상 {days}일</span>}
    </div>
  );

  const next = () => {
    if (method === "run") setConfirm(true);
    else if (method === "import") p.goImport();
    else void transfer.startPreview();
  };
  const blocked = count === 0 || !transfer.storeOk;
  const action: ReactNode = needGoogle ? (
    <Button kind="primary" block onClick={p.googleConnect}>
      Google 연결
    </Button>
  ) : (
    <Button kind="primary" block disabled={blocked} onClick={next}>
      다음
    </Button>
  );

  const choices: { id: MoveMethod; title: string; desc: string; needsOne: boolean }[] = [
    { id: "run", title: "바로 옮기기", desc: "곡마다 검색해서 새 비공개 플레이리스트에 넣어요. 하루 검색 한도를 써요.", needsOne: false },
    { id: "import", title: "가져온 목록 검사하기", desc: "YouTube Music 앱에서 먼저 옮긴 목록을 원본과 비교하고, 빠진 곡만 넣어요. 검색 한도를 거의 쓰지 않아요.", needsOne: true },
    { id: "preview", title: `먼저 ${PREVIEW_COUNT}곡만 찾아보기`, desc: `YouTube에는 아무것도 넣지 않아요. 못 찾은 곡을 더 찾아서 곡마다 최대 3번, 검색을 최대 ${PREVIEW_COUNT * 3}회 써요.`, needsOne: true },
  ];

  const viewOf = (id: string) => views.find((v) => v.id === id);
  const first = count === 1 ? viewOf(transfer.selectedIds[0] ?? "") : undefined;

  const left = (
    <>
      <SpotifyMark />
      {!transfer.storeOk && (
        <Notice tone="danger" role="alert">
          이 브라우저에서는 진행 상태를 저장할 수 없어서 옮길 수 없어요. 이 사이트가 다른 탭에 열려 있으면 닫고 새로고침하거나, 사생활 보호 모드를 끄고 다시 열어 주세요.
        </Notice>
      )}

      {transfer.jobs.length > 0 && (
        <div className="card">
          <strong className="t-body-strong">끝내지 못한 옮기기가 있어요.</strong>
          <ul className="job-list">
            {transfer.jobs.map((j) => {
              const v = viewOf(j.playlistId);
              return (
                <li key={j.playlistId}>
                  <Cover id={j.playlistId} images={v?.images} size="sm" />
                  <span className="name">{transfer.nameOf(j.playlistId)}</span>
                  {v && <OpenLink name={v.name} url={v.url} />}
                </li>
              );
            })}
          </ul>
          {needGoogle ? (
            <>
              <p className="muted small">Google을 먼저 연결해 주세요.</p>
              <Button kind="primary" block onClick={p.googleConnect}>
                Google 다시 연결
              </Button>
            </>
          ) : (
            <Button kind="primary" block disabled={!transfer.storeOk} onClick={() => void transfer.run(transfer.jobs.map((j) => j.playlistId))}>
              이어서 옮기기
            </Button>
          )}
        </div>
      )}

      {hasResults && (
        <div className="card card-flush">
          <NavRow label="지난 결과 보기" onClick={p.goResult} />
        </div>
      )}

      <p className="muted small">
        하루 {SONGS_PER_DAY}곡까지 찾을 수 있고, 이 한도는 사이트를 쓰는 모두가 나눠 써요. 한도가 차면 {formatReset(Date.now())}에 다시 돼요.
      </p>

      {load.kind === "loading" && (
        <div aria-busy="true">
          <p className="muted small">플레이리스트를 불러오는 중이에요…</p>
          <div className="plist">
            {[0, 1, 2, 3, 4].map((i) => (
              <SkeletonRow key={i} />
            ))}
          </div>
        </div>
      )}
      {load.kind === "error" && (
        <>
          <Notice tone="danger" role="alert">
            {load.message}
          </Notice>
          <Button block onClick={p.reload}>
            다시 시도
          </Button>
        </>
      )}
      {load.kind === "ready" && views.length === 0 && <p className="muted">플레이리스트가 없어요.</p>}
      {load.kind === "ready" && views.length > 0 && (
        <>
          {mine.length === 0 && <p className="muted">옮길 수 있는 목록이 없어요.</p>}
          <ul className="plist">
            {mine.map((v) => (
              <li key={v.id} className={`prow${selected.has(v.id) ? " selected" : ""}`}>
                <label className="prow-main">
                  <Check checked={selected.has(v.id)} onChange={() => p.onToggle(v.id)} />
                  <Cover id={v.id} images={v.images} size="md" />
                  <span className="prow-text">
                    <span className="name">{v.name}</span>
                    <span className="muted small">{countText(v)}</span>
                  </span>
                </label>
                <OpenLink name={v.name} url={v.url} />
              </li>
            ))}
          </ul>
          {others.length > 0 && (
            <details className="more">
              <summary className="navrow">
                <span className="navrow-label">옮길 수 없는 플레이리스트</span>
                <span className="navrow-value">{others.length}개</span>
                <ChevronDown className="chev" />
              </summary>
              <p className="muted small">
                Spotify 개발자 약관 때문에 내가 만든 플레이리스트만 옮길 수 있어요. Spotify 앱에서 그 곡들을 내 새 플레이리스트에 담으면 옮길 수 있는 목록에 나타나요.
              </p>
              <ul className="plist">
                {others.map((v) => (
                  <li key={v.id} className="prow unavailable">
                    <span className="prow-main">
                      <Cover id={v.id} images={v.images} size="md" />
                      <span className="prow-text">
                        <span className="name">{v.name}</span>
                        <span className="muted small">
                          {countText(v)}
                          {v.reason ? ` · ${v.reason}` : ""}
                        </span>
                      </span>
                    </span>
                    <OpenLink name={v.name} url={v.url} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      <BottomBar only="phone">
        <div className="bar-row">
          {summary}
          <Button kind="primary" disabled={count === 0} onClick={p.goMethod}>
            다음
          </Button>
        </div>
      </BottomBar>
    </>
  );

  const right = (
    <>
      {count > 0 && (
        <div className="hero phone-only">
          {/* 여러 개를 골랐으면 첫 목록의 커버 대신 그림을 쓴다(글이 한 목록을 가리키지 않으므로) */}
          <Cover id={transfer.selectedIds[0] ?? ""} images={first?.images} size="md" />
          <div className="hero-text">
            <span className="name">{first ? first.name : `${count}개`}</span>
            <span className="muted small">{count === 1 ? (songs > 0 ? `${songs}곡` : "곡 수 모름") : `${count}개 · ${songs}곡`}</span>
            <SpotifyLink name={first?.name ?? ""} href={first?.url} />
          </div>
        </div>
      )}
      <h2 className="t-heading wide-only">옮기는 방법</h2>
      <div className="choices" role="radiogroup" aria-label="옮기는 방법">
        {choices.map((c) => {
          const disabled = c.needsOne && count !== 1;
          return (
            <label key={c.id} className={`choice${method === c.id ? " selected" : ""}${disabled ? " disabled" : ""}`}>
              <Check type="radio" name="method" checked={method === c.id} disabled={disabled} onChange={() => setChoice(c.id)} />
              <span className="choice-text">
                <span className="name">{c.title}</span>
                <span className="muted small">{c.desc}</span>
                {disabled && <span className="small reason">플레이리스트를 하나만 골랐을 때 쓸 수 있어요.</span>}
              </span>
            </label>
          );
        })}
      </div>
      {count === 0 && <p className="muted small">{needGoogle ? "Google을 연결하고 " : ""}플레이리스트를 고르면 시작할 수 있어요.</p>}
      {count > 0 && needGoogle && <p className="muted small">Google을 먼저 연결해 주세요.</p>}
      <div className="card wide-only">
        <div className="bar-col">
          {summary}
          {action}
        </div>
      </div>
      <BottomBar only="phone">
        <div className="bar-col">
          {summary}
          {action}
        </div>
      </BottomBar>
    </>
  );

  return (
    <>
      <Split active={p.active} a={left} b={right} layout="side-right" />
      <RunConfirm
        open={confirm}
        playlistCount={count}
        songs={songs}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          void transfer.run(transfer.selectedIds);
        }}
      />
    </>
  );
}
