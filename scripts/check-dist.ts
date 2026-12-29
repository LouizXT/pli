// 빌드 결과(dist)에 비밀 값이 들어가지 않았는지 검사한다. 값은 절대 출력하지 않는다(이름·파일만).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Secret {
  /** 화면에 보여도 되는 이름 */
  label: string;
  value: string;
}

/** 이름만 있어도 걸리는 문자열(값 없이 CI에서도 검사된다). */
export const FORBIDDEN_NAMES = ["SPOTIFY_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET", "client_secret"];

export function parseEnvSecrets(text: string): Secret[] {
  const out: Secret[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, raw] = m as unknown as [string, string, string];
    if (/CLIENT_ID$/.test(key)) continue; // 공개 값
    if (!/(SECRET|TOKEN|KEY|PASSWORD)/i.test(key)) continue;
    const value = raw.trim().replace(/^(['"])(.*)\1$/, "$2");
    if (value.length >= 6) out.push({ label: `.env ${key}`, value });
  }
  return out;
}

export function parseTokenSecrets(json: string): Secret[] {
  const out: Secret[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      if (v.length >= 8) out.push({ label: `tokens.json ${path}`, value: v });
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    }
  };
  try {
    walk(JSON.parse(json), "");
  } catch {
    /* 읽을 수 없으면 건너뛴다 */
  }
  return out;
}

export function findLeaks(files: { name: string; content: Buffer }[], secrets: Secret[]): { file: string; label: string }[] {
  const hits: { file: string; label: string }[] = [];
  const all: Secret[] = [...secrets, ...FORBIDDEN_NAMES.map((n) => ({ label: `이름 ${n}`, value: n }))];
  for (const f of files) {
    for (const s of all) if (f.content.includes(s.value)) hits.push({ file: f.name, label: s.label });
  }
  return hits;
}

function walkDir(dir: string, root = dir): { name: string; content: Buffer }[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walkDir(p, root) : [{ name: p.slice(root.length + 1), content: readFileSync(p) }];
  });
}

function main(): number {
  if (!existsSync("dist")) {
    console.error("dist가 없어요. 먼저 pnpm build를 하세요.");
    return 2;
  }
  const secrets: Secret[] = [];
  if (existsSync(".env")) secrets.push(...parseEnvSecrets(readFileSync(".env", "utf8")));
  if (existsSync(".probe/tokens.json")) secrets.push(...parseTokenSecrets(readFileSync(".probe/tokens.json", "utf8")));
  const files = walkDir("dist");
  const hits = findLeaks(files, secrets);
  if (hits.length > 0) {
    for (const h of hits) console.error(`유출 의심: dist/${h.file} 에 ${h.label} 값이 있어요.`);
    return 1;
  }
  console.log(`dist 검사 통과: 파일 ${files.length}개, 검사한 비밀 값 ${secrets.length}개 + 금지 이름 ${FORBIDDEN_NAMES.length}개.`);
  return 0;
}

if (import.meta.main) process.exit(main());
