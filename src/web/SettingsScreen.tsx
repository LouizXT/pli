import { useState } from "react";
import { YT_TERMS } from "./transfer-ui.tsx";
import { Button, Chip, Dialog, DialogActions, DialogText, NavRow, Split } from "./ui.tsx";

interface Props {
  loggedIn: boolean;
  googleOn: boolean;
  /** 개인정보처리방침 주소 */
  privacyHref: string;
  onLogout: () => void;
  onGoogleDisconnect: () => void;
  /** 모두 지운다. 끝나면 돌려준다. */
  onWipe: () => Promise<void>;
}

/** 로그아웃·연결 해제·데이터 삭제와 문서 링크 */
export function SettingsScreen({ loggedIn, googleOn, privacyHref, onLogout, onGoogleDisconnect, onWipe }: Props) {
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [wiping, setWiping] = useState(false);

  const left = (
    <>
      <div className="card">
        <div className="card-head">
          <strong className="t-body-strong">Spotify</strong>
          <Chip tone={loggedIn ? "ok" : "neutral"}>{loggedIn ? "로그인됨" : "로그인 안 됨"}</Chip>
        </div>
        <Button small block disabled={!loggedIn} onClick={onLogout}>
          Spotify 로그아웃
        </Button>
      </div>
      <div className="card">
        <div className="card-head">
          <strong className="t-body-strong">Google (YouTube)</strong>
          <Chip tone={googleOn ? "ok" : "neutral"}>{googleOn ? "연결됨" : "연결 안 됨"}</Chip>
        </div>
        <Button small block disabled={!googleOn} onClick={onGoogleDisconnect}>
          Google 연결 해제
        </Button>
      </div>
    </>
  );
  const right = (
    <>
      <div className="card">
        <strong className="t-body-strong">이 기기의 데이터</strong>
        <p className="muted small">로그인 정보와 옮기던 기록을 지워요. YouTube에 이미 만든 플레이리스트는 그대로 남아요.</p>
        <Button kind="danger" small block onClick={() => setConfirmWipe(true)}>
          이 기기의 데이터 모두 삭제
        </Button>
      </div>
      <div className="card card-flush">
        <NavRow label="개인정보처리방침" href={privacyHref} />
        <NavRow label="YouTube 서비스 약관" href={YT_TERMS} external />
      </div>
    </>
  );
  return (
    <>
      <Split active="all" a={left} b={right} layout="even" />
      <Dialog open={confirmWipe} title="이 기기의 데이터를 모두 지울까요?" onCancel={() => setConfirmWipe(false)} busy={wiping}>
        <DialogText>
          <p>Spotify 로그인과 Google 연결, 옮기던 기록을 모두 지워요. YouTube에 이미 만든 플레이리스트는 그대로 남아요.</p>
        </DialogText>
        <DialogActions>
          <Button data-cancel="" block disabled={wiping} onClick={() => setConfirmWipe(false)}>
            취소
          </Button>
          <Button
            kind="danger"
            block
            disabled={wiping}
            onClick={() => {
              setWiping(true);
              void onWipe().finally(() => {
                setWiping(false);
                setConfirmWipe(false);
              });
            }}
          >
            정말 지우기
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
