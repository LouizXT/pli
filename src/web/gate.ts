import { SITE_URL, isOfficialSite } from "./config.ts";

/** 안내 화면을 만드는 데 필요한 부분만 좁게 정의한다(테스트에서 가짜로 바꾸기 쉽게). */
export interface NodeLike {
  className: string;
  textContent: string | null;
  append(...nodes: never[]): void;
  setAttribute(name: string, value: string): void;
  replaceChildren(...nodes: never[]): void;
}
export interface DocLike {
  createElement(tag: string): NodeLike;
}
type Child = Parameters<NodeLike["append"]>[number];

/** 공식 주소가 아닐 때 보여 주는 안내. 다른 어떤 동작도 하지 않는다. */
export function showOfficialNotice(root: NodeLike, doc: DocLike): void {
  const make = (tag: string, text?: string, className?: string): NodeLike => {
    const el = doc.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const link = make("a", SITE_URL, "btn primary");
  link.setAttribute("href", SITE_URL);
  const linkLine = make("p");
  linkLine.append(link as Child);
  const page = make("main", undefined, "page");
  page.append(make("h1", "PLI는 공식 주소에서만 쓸 수 있어요.") as Child, make("p", "아래 주소로 열어 주세요.") as Child, linkLine as Child);
  root.replaceChildren(page as Child);
}

export interface MainEnv {
  location: { origin: string; pathname: string };
  root: NodeLike | null;
  doc: DocLike;
  /** 공식 주소로 확인된 뒤에만 부른다. */
  start: () => void;
}

/** 첫 화면의 입구. 공식 주소가 아니면 안내만 보이고 start는 부르지 않는다. */
export function bootMain(env: MainEnv): boolean {
  if (!env.root) return false;
  if (!isOfficialSite(env.location)) {
    showOfficialNotice(env.root, env.doc);
    return false;
  }
  env.start();
  return true;
}
