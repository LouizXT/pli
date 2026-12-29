import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { CSP } from "./scripts/csp.ts";

const BASE = "/pli/";

/** 브라우저 번들에 넣어도 되는 값은 이 두 이름뿐이다. Client Secret은 절대 넣지 않는다. */
const PUBLIC_KEYS = ["SPOTIFY_CLIENT_ID", "GOOGLE_CLIENT_ID"] as const;

/** `/privacy`, `/callback/spotify`를 확장자 없이 연다(GitHub Pages와 같은 동작). */
function cleanUrls(base: string): Plugin {
  const re = new RegExp(`^${base}(privacy|callback/spotify)(?=[?#]|$)`);
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url) req.url = req.url.replace(re, `${base}$1.html`);
    next();
  };
  return {
    name: "pli-clean-urls",
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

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

export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const base = command === "build" || isPreview ? BASE : "/";
  const define: Record<string, string> = {};
  for (const key of PUBLIC_KEYS) define[`__${key}__`] = JSON.stringify(env[key] ?? "");
  return {
    base,
    appType: "mpa", // 없는 주소는 index.html로 돌리지 않고 404
    define,
    envPrefix: "PLI_NEVER_EXPOSE_", // import.meta.env로는 .env 값이 하나도 나가지 않게 한다
    plugins: [react(), cleanUrls(base), csp()],
    server: {
      host: "127.0.0.1",
      port: 8787,
      strictPort: true,
      fs: { deny: [".env", ".env.*", ".probe", ".probe/**", "**/.env*", "**/.probe/**", ".git", "**/.git/**"] },
    },
    preview: { host: "127.0.0.1", port: 8788, strictPort: true },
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
