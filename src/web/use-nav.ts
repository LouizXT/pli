import { useCallback, useEffect, useRef, useState } from "react";
import { readDepth, readNav, resolveNav, sameNav, type NavFacts, type NavState } from "./nav.ts";

export interface Nav {
  /** 지금 보이는 화면(보일 수 없는 화면은 바로잡은 값) */
  current: NavState;
  push(next: NavState): void;
  replace(next: NavState): void;
  /** 앞 화면으로. 이 문서에서 쌓은 기록이 없으면 플레이리스트 화면으로 바꾼다. */
  back(): void;
}

const wrap = (s: NavState, n: number) => ({ pli: { screen: s.screen, ...(s.detail ? { detail: s.detail } : {}), n } });

/** 주소는 그대로 두고 history에 화면 이름만 쌓는다. 안드로이드 뒤로 가기가 앞 화면으로 가게 한다. */
export function useNav(facts: NavFacts): Nav {
  const [wanted, setWanted] = useState<NavState>(() => readNav(history.state) ?? { screen: "connect" });
  const depth = useRef(readDepth(history.state));
  const factsRef = useRef(facts);
  factsRef.current = facts;
  const current = resolveNav(wanted, facts);

  // 보일 수 없는 화면은 기록에서도 바로잡는다(이후 상태가 바뀌어도 되살아나지 않게).
  useEffect(() => {
    if (!sameNav(current, wanted)) {
      history.replaceState(wrap(current, depth.current), "");
      setWanted(current);
    } else if (!readNav(history.state)) {
      history.replaceState(wrap(current, depth.current), "");
    }
  }, [current, wanted]);

  useEffect(() => {
    const onPop = () => {
      depth.current = readDepth(history.state);
      if (factsRef.current.running) {
        // 옮기는 중에는 다른 화면으로 가지 못하게 다시 쌓는다.
        depth.current += 1;
        const run: NavState = { screen: "run" };
        history.pushState(wrap(run, depth.current), "");
        setWanted(run);
        return;
      }
      setWanted(readNav(history.state) ?? { screen: "playlists" });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const push = useCallback((next: NavState) => {
    depth.current += 1;
    history.pushState(wrap(next, depth.current), "");
    setWanted(next);
  }, []);
  const replace = useCallback((next: NavState) => {
    history.replaceState(wrap(next, depth.current), "");
    setWanted(next);
  }, []);
  const back = useCallback(() => {
    if (depth.current > 0) history.back();
    else replace({ screen: "playlists" });
  }, [replace]);

  return { current, push, replace, back };
}
