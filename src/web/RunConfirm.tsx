import { Button, Dialog, DialogActions, DialogText } from "./ui.tsx";

/** 옮기기 확인 창. 「확인하고 시작」을 누르기 전에는 YouTube에 아무것도 쓰지 않는다. */
export function RunConfirm({ open, playlistCount, songs, onConfirm, onCancel }: { open: boolean; playlistCount: number; songs: number; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog open={open} title={songs > 0 ? `${songs}곡을 옮길까요?` : "플레이리스트를 옮길까요?"} onCancel={onCancel}>
      <DialogText>
        <p>
          내 YouTube 계정에 <strong>비공개 플레이리스트 {playlistCount}개</strong>를 만들고 {songs > 0 ? <>최대 <strong>{songs}곡</strong>을 넣어요.</> : "곡을 넣어요."} 이미 만들어 둔 것이 있으면 거기에 이어서 넣어요.
        </p>
        <p className="muted small">음원 영상만 자동으로 넣어요. 공식 음원이 없으면 공식 뮤직비디오를 「확인 필요」에 보여 주고, 못 찾은 곡은 건너뛰어요. 곡마다 검색은 최대 3번 해요. 하루 한도 때문에 며칠에 나눠 옮길 수 있어요. 옮기는 동안 이 화면을 켜 두세요.</p>
      </DialogText>
      <DialogActions>
        <Button data-cancel="" block onClick={onCancel}>
          취소
        </Button>
        <Button kind="primary" block onClick={onConfirm}>
          확인하고 시작
        </Button>
      </DialogActions>
    </Dialog>
  );
}
