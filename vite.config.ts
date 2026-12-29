import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { CSP } from "./scripts/csp.ts";
import { SITE_BASE } from "./src/web/config.ts";

/** 브라우저 번들에 넣어도 되는 값은 이 두 이름뿐이다. Client Secret은 절대 넣지 않는다. */
const PUBLIC_KEYS = ["SPOTIFY_CLIENT_ID", "GOOGLE_CLIENT_ID"] as const;

/** 배포 빌드의 모든 페이지에 CSP를 넣는다(개발 서버는 HMR 때문에 제외). */
function csp(): Plugin {
  return {
    name: "pli-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html) =>
        html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const define: Record<string, string> = {};
  for (const key of PUBLIC_KEYS) define[`__${key}__`] = JSON.stringify(env[key] ?? "");
  return {
    base: SITE_BASE,
    appType: "mpa", // 없는 주소는 index.html로 돌리지 않고 404
    define,
    envPrefix: "PLI_NEVER_EXPOSE_", // import.meta.env로는 .env 값이 하나도 나가지 않게 한다
    plugins: [react(), csp()],
    server: {
      fs: { deny: [".env", ".env.*", ".probe", ".probe/**", "**/.env*", "**/.probe/**", ".git", "**/.git/**"] },
    },
    build: {
      rollupOptions: {
        input: {
          main: "index.html",
          privacy: "privacy.html",
          "callback/spotify": "callback/spotify.html",
        },
      },
    },
    test: { include: ["tests/**/*.test.ts"] },
  };
});
