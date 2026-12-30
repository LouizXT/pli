import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { emptyCounts, type Counts } from "../transfer/types.ts";
import blackLogo from "./assets/spotify-logo-black.svg";
import whiteLogo from "./assets/spotify-logo-white.svg";
import { pickCover, type CoverImage } from "./spotify-api.ts";
import { ChevronLeft, ChevronRight, Check as CheckIcon, Info, Settings, TriangleAlert } from "./icons.tsx";

// 화면을 만드는 작은 부품. 색·크기는 모두 styles.css의 클래스가 정한다(CSP 때문에 style 속성은 막대 비율에만 쓴다).

/* ---------- 버튼 ---------- */

type ButtonKind = "primary" | "secondary" | "danger";
interface ButtonLook {
  kind?: ButtonKind;
  small?: boolean;
  /** 칸 너비를 모두 채운다 */
  block?: boolean;
  /** 이 화면 크기에서만 보인다 */
  only?: "phone" | "wide";
}

const buttonClass = ({ kind = "secondary", small, block, only }: ButtonLook) =>
  ["btn", kind === "primary" ? "primary" : kind === "danger" ? "danger" : "", small ? "small" : "", block ? "block" : "", only ? `${only}-only` : ""].filter(Boolean).join(" ");

export function Button({ kind, small, block, only, className, ...rest }: ButtonLook & ButtonHTMLAttributes<HTMLButtonElement>) {
  const cls = buttonClass({ ...(kind ? { kind } : {}), ...(small ? { small } : {}), ...(block ? { block } : {}), ...(only ? { only } : {}) });
  return <button type="button" className={className ? `${cls} ${className}` : cls} {...rest} />;
}

/** 버튼처럼 보이는 링크 */
export function LinkButton({ kind, small, block, href, children }: ButtonLook & { href: string; children: ReactNode }) {
  return (
    <a className={buttonClass({ ...(kind ? { kind } : {}), ...(small ? { small } : {}), ...(block ? { block } : {}) })} href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

/* ---------- 선택 표시·칩·안내 ---------- */

/** 진짜 input을 꾸민 체크박스·라디오. 눌리는 영역은 부모 label이 정한다. */
export function Check({ type = "checkbox", checked, disabled, onChange, name }: { type?: "checkbox" | "radio"; checked: boolean; disabled?: boolean; onChange: () => void; name?: string }) {
  return (
    <span className={`check ${type}`}>
      <input type={type} checked={checked} disabled={disabled} onChange={onChange} {...(name ? { name } : {})} />
      <span className="box" aria-hidden="true">
        {type === "checkbox" && checked ? <CheckIcon /> : null}
      </span>
    </span>
  );
}

export type ChipTone = "ok" | "warn" | "danger" | "accent" | "neutral";
export const Chip = ({ tone, children }: { tone: ChipTone; children: ReactNode }) => <span className={`chip chip-${tone}`}>{children}</span>;

export type NoticeTone = "info" | "warn" | "danger";
export function Notice({ tone = "info", role, children }: { tone?: NoticeTone; role?: "status" | "alert"; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} {...(role ? { role } : {})}>
      <span className="notice-icon">{tone === "info" ? <Info /> : <TriangleAlert />}</span>
      <div className="notice-text">{children}</div>
    </div>
  );
}

/** 이름 + 값 + 화살표 줄. 링크나 버튼이다. */
export function NavRow({ label, value, onClick, href, current, external }: { label: ReactNode; value?: ReactNode; onClick?: () => void; href?: string; current?: boolean; external?: boolean }) {
  const inner = (
    <>
      <span className="navrow-label">{label}</span>
      {value !== undefined && value !== "" && <span className="navrow-value">{value}</span>}
      <ChevronRight />
    </>
  );
  const cls = current ? "navrow current" : "navrow";
  if (href !== undefined) {
    return (
      <a className={cls} href={href} {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}>
        {inner}
      </a>
    );
  }
  return (
    <button type="button" className={cls} onClick={onClick} {...(current ? { "aria-current": "true" as const } : {})}>
      {inner}
    </button>
  );
}

/* ---------- 위쪽 바·아래 버튼 영역 ---------- */

export function TopBar({ title, onBack, onSettings }: { title: string; onBack?: () => void; onSettings?: () => void }) {
  return (
    <header className={onBack ? "topbar has-back" : "topbar"}>
      {onBack && (
        <button type="button" className="icon-btn" aria-label="뒤로" onClick={onBack}>
          <ChevronLeft />
        </button>
      )}
      <h1 tabIndex={-1} data-title-fallback="">
        {title}
      </h1>
      {onSettings && (
        <button type="button" className="icon-btn muted" aria-label="설정" onClick={onSettings}>
          <Settings />
        </button>
      )}
    </header>
  );
}

/** 휴대폰에서는 화면 아래에 붙고, 두 칸에서는 칸 안의 평범한 영역이 된다. */
export const BottomBar = ({ children, only }: { children: ReactNode; only?: "phone" }) => <div className={only ? `bottom-bar ${only}-only` : "bottom-bar"}>{children}</div>;

/* ---------- 플레이리스트 커버 ---------- */

// 진짜 Spotify 커버를 원본 그대로(자르지·늘리지·덮지·흐리지 않고) 보여 준다. 커버가 없거나(빈 목록·허용하지 않은 이미지 서버·이전에
// 하던 목록) 읽기에 실패하면, 지어낸 추상 그림 6가지 중 하나를 플레이리스트 id로 골라 자리를 채운다.
const ARTS: readonly ReactNode[] = [
  <>
    <rect width="96" height="96" fill="#1E2A44" />
    <circle cx="48" cy="66" r="26" fill="#E9D9B8" />
    <rect y="66" width="96" height="30" fill="#14203A" />
    <rect x="22" y="72" width="52" height="3" fill="#E9D9B8" />
    <rect x="30" y="80" width="36" height="3" fill="#E9D9B8" />
    <rect x="38" y="88" width="20" height="3" fill="#E9D9B8" />
  </>,
  <>
    <rect width="96" height="96" fill="#C9593A" />
    <path d="M0 48a24 24 0 0 1 48 0z" fill="#F3D9C4" />
    <path d="M48 48a24 24 0 0 1 48 0z" fill="#7C2B1B" />
    <path d="M0 96a24 24 0 0 1 48 0z" fill="#7C2B1B" />
    <path d="M48 96a24 24 0 0 1 48 0z" fill="#F3D9C4" />
  </>,
  <>
    <rect width="96" height="96" fill="#5F6B3C" />
    <rect x="12" y="50" width="10" height="34" fill="#E6E3C5" />
    <rect x="28" y="30" width="10" height="54" fill="#E6E3C5" />
    <rect x="44" y="14" width="10" height="70" fill="#E3A33B" />
    <rect x="60" y="38" width="10" height="46" fill="#E6E3C5" />
    <rect x="76" y="58" width="10" height="26" fill="#E6E3C5" />
  </>,
  <>
    <rect width="96" height="96" fill="#E8C7CC" />
    <circle cx="34" cy="40" r="22" fill="#B5445A" />
    <circle cx="60" cy="56" r="22" fill="#4A2A3F" fillOpacity="0.85" />
  </>,
  <>
    <rect width="96" height="96" fill="#17181A" />
    <circle cx="70" cy="30" r="58" fill="none" stroke="#E4E4DF" strokeWidth="2" />
    <circle cx="70" cy="30" r="44" fill="none" stroke="#E4E4DF" strokeWidth="2" />
    <circle cx="70" cy="30" r="30" fill="none" stroke="#E4E4DF" strokeWidth="2" />
    <circle cx="70" cy="30" r="14" fill="#E4E4DF" />
  </>,
  <>
    <rect width="96" height="96" fill="#2E6F73" />
    <path d="M0 96L96 0V96z" fill="#D8E4D2" />
    <circle cx="66" cy="66" r="14" fill="#E07A3F" />
  </>,
];
export const COVER_COUNT = ARTS.length;

/** 같은 id는 언제나 같은 그림 번호(0~5)가 된다. */
export function coverIndex(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % COVER_COUNT;
}

/** 크기별로 요청할 너비(px). 옮기는 중(run)은 가장 큰 것을 쓴다. */
const COVER_PX: Record<"sm" | "md" | "lg" | "run", number> = { sm: 168, md: 168, lg: 288, run: Infinity };

interface CoverProps {
  id: string;
  /** Spotify가 준 커버. 없으면 지어낸 그림 */
  images?: readonly CoverImage[] | undefined;
  size?: "sm" | "md" | "lg" | "run";
  className?: string;
}

export function Cover({ id, images, size = "md", className }: CoverProps) {
  // 읽기에 실패한 주소는 기억해서 다시 쓰지 않는다(다시 불러와 주소가 바뀌면 새로 시도한다).
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const pick = pickCover(images?.filter((i) => !failed.has(i.url)), COVER_PX[size]);
  const cls = `cover cover-${size}${className ? ` ${className}` : ""}`;
  if (pick) {
    return (
      <img
        className={`${cls} cover-photo`}
        src={pick.url}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        onError={() => setFailed((f) => new Set(f).add(pick.url))}
      />
    );
  }
  return (
    <svg className={cls} viewBox="0 0 96 96" aria-hidden="true" focusable="false" data-art={coverIndex(id)}>
      {ARTS[coverIndex(id)]}
    </svg>
  );
}

/* ---------- Spotify 로고와 링크 ---------- */

/** 공식 전체 로고(아이콘+글자). 밝은 화면엔 검정, 어두운 화면엔 흰색이고 너비 80px, 색·비율은 바꾸지 않는다. 커버 위에 겹치지 않는다. */
export function SpotifyLogo() {
  return (
    <picture>
      <source media="(prefers-color-scheme: dark)" srcSet={whiteLogo} />
      <img className="spotify-logo" src={blackLogo} alt="Spotify" width={80} height={22} draggable={false} />
    </picture>
  );
}

/** 로고 한 줄(링크 아님). 둘레 여백은 로고 아이콘 높이의 절반이다. */
export const SpotifyMark = () => (
  <div className="logo-line">
    <SpotifyLogo />
  </div>
);

/** 그 플레이리스트를 Spotify에서 여는 로고 링크. 주소가 없으면 링크 없이 로고만 보인다. */
export function SpotifyLink({ name, href }: { name: string; href?: string | undefined }) {
  if (!href) return <SpotifyMark />;
  return (
    <a className="spotify-link" href={href} target="_blank" rel="noreferrer noopener" aria-label={`${name} — Spotify에서 열기`}>
      <SpotifyLogo />
    </a>
  );
}

/** 줄 오른쪽 끝의 짧은 링크. 눈에는 "열기", 읽어 주는 이름에는 플레이리스트 이름을 넣는다. */
export function OpenLink({ name, url }: { name: string; url?: string | undefined }) {
  if (!url) return null;
  return (
    <a className="open" href={url} target="_blank" rel="noreferrer noopener" aria-label={`${name} — Spotify에서 열기`}>
      열기
    </a>
  );
}

/* ---------- 진행 막대 ---------- */

export interface ProgressParts {
  added: number;
  review: number;
  notFound: number;
  /** 중복 + 건너뜀 */
  other: number;
  /** 아직 판정이 없는 곡(대기·더 찾을 곡·찾았지만 아직 안 넣음·넣는 중) */
  left: number;
  /** 판정이 난 곡: total - left */
  done: number;
}

/** 곡 수를 막대 조각으로 나눈다. 합(added+review+notFound+other+left)은 언제나 total이다(조각이 total을 넘으면 left만 0). */
export function progressParts(counts: Counts, total: number): ProgressParts {
  const added = counts.added;
  const review = counts.review;
  const notFound = counts.not_found;
  const other = counts.duplicate + counts.skipped;
  const left = Math.max(0, total - (added + review + notFound + other));
  return { added, review, notFound, other, left, done: added + review + notFound + other };
}

export const partsOfCounts = (counts: Partial<Counts>, total: number): ProgressParts => progressParts({ ...emptyCounts(), ...counts }, total);

const SEGMENTS: readonly { key: "added" | "review" | "notFound" | "other" | "left"; cls: string }[] = [
  { key: "added", cls: "accent" },
  { key: "review", cls: "warn" },
  { key: "notFound", cls: "muted" },
  { key: "other", cls: "other" },
  { key: "left", cls: "line" },
];

/**
 * 색만으로 구분하지 않게 막대 아래에 이름과 숫자(범례)를 함께 둔다. `legend={false}`면 막대만 그린다(숫자는 다른 곳에 있을 때).
 * `other`(중복+건너뜀)는 0보다 클 때만 범례에 나온다.
 */
export function ProgressBar({ parts, total, label, addedLabel = "넣음", legend = true, showLeft = true }: { parts: ProgressParts; total: number; label: string; addedLabel?: string; legend?: boolean; showLeft?: boolean }) {
  if (total <= 0) return null; // 곡을 읽기 전이라 나눌 것이 없다
  const text = `${total}곡 중 ${parts.done}곡`;
  const names: Record<(typeof SEGMENTS)[number]["key"], string> = { added: addedLabel, review: "확인 필요", notFound: "음원 못 찾음", other: "중복·건너뜀", left: "남은 곡" };
  return (
    <>
      <div className="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(parts.done, total)} aria-valuetext={text}>
        {SEGMENTS.map((s) => parts[s.key] > 0 && <span key={s.key} className={`seg seg-${s.cls}`} style={{ flexGrow: parts[s.key] }} />)}
      </div>
      {legend && (
        <ul className="legend">
          {SEGMENTS.map((s) => {
            if (s.key === "other" && parts.other === 0) return null;
            if (s.key === "left" && !showLeft) return null;
            return (
              <li key={s.key}>
                <span className={`dot seg-${s.cls}`} aria-hidden="true" />
                <span className="legend-name">{names[s.key]}</span>
                <strong>{parts[s.key]}곡</strong>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/* ---------- 두 칸 ---------- */

/**
 * 두 칸은 늘 같은 자리에 그려 두고, 700px 미만에서만 CSS로 한 칸을 가린다. 화면을 돌려도 두 칸이 같은 트리라서
 * 입력 중이던 링크·선택·진행 상태가 그대로다. `active="all"`이면 한 칸 화면에서도 두 칸을 위아래로 모두 보여 준다.
 */
export function Split({ active, a, b, layout = "even", center }: { active: "a" | "b" | "all"; a: ReactNode; b: ReactNode; layout?: "even" | "side-right" | "side-left" | "run"; center?: boolean }) {
  return (
    <div className={`split split-${layout}${center ? " center" : ""}`} data-active={active}>
      <div className="col col-a">{a}</div>
      <div className="col col-b">{b}</div>
    </div>
  );
}

/* ---------- 확인 창 ---------- */

/**
 * `<dialog>`+showModal(). Esc·안드로이드 뒤로 가기는 취소와 같다. 처음 포커스는 취소 쪽이고, 닫으면 누르던 버튼으로 돌아간다.
 * 휴대폰은 아래에서 올라오는 시트, 700px 이상은 가운데 대화상자다(CSS). `busy`인 동안에는 닫히지 않는다.
 * 버튼은 취소 → 확인 순서로 두면 두 칸에서는 가로(취소 왼쪽), 휴대폰에서는 확인이 위인 세로로 보인다.
 */
export function Dialog({ open, title, onCancel, busy, children }: { open: boolean; title: string; onCancel: () => void; busy?: boolean; children: ReactNode }) {
  if (!open) return null;
  return (
    <DialogBody title={title} onCancel={onCancel} busy={!!busy}>
      {children}
    </DialogBody>
  );
}

function DialogBody({ title, onCancel, busy, children }: { title: string; onCancel: () => void; busy: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const live = useRef({ onCancel, busy });
  live.current = { onCancel, busy };
  const titleId = useRef(`dlg-${Math.random().toString(36).slice(2, 8)}`).current;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>("[data-cancel]")?.focus();
    return () => {
      if (d.open) d.close();
      opener?.focus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault(); // 직접 닫는다(busy 중에는 닫지 않는다)
        if (!live.current.busy) live.current.onCancel();
      }}
    >
      <h2 id={titleId} className="t-heading">
        {title}
      </h2>
      {children}
    </dialog>
  );
}

/** 확인 창의 글과 버튼 자리 */
export const DialogText = ({ children }: { children: ReactNode }) => <div className="dlg-text">{children}</div>;
export const DialogActions = ({ children }: { children: ReactNode }) => <div className="dlg-actions">{children}</div>;

/* ---------- 불러오는 중 ---------- */

export function SkeletonRow() {
  return (
    <div className="skeleton-row" aria-hidden="true">
      <span className="sk sk-box" />
      <span className="sk sk-cover" />
      <span className="sk-text">
        <span className="sk sk-line" />
        <span className="sk sk-line short" />
      </span>
    </div>
  );
}
