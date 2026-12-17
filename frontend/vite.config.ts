import path from "path";
import http from "http";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function publicDisplaySecurityPlugin(): Plugin {
  return {
    name: "public-display-security",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url || "/";
        const [pathname, queryStr = ""] = rawUrl.split("?");
        if (pathname !== "/display") {
          next();
          return;
        }

        const applyHeaders = () => {
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Referrer-Policy", "no-referrer");
          res.setHeader("X-Robots-Tag", "noindex, nofollow");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          res.setHeader("X-Frame-Options", "DENY");
          res.setHeader(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
          );
        };

        const qs = new URLSearchParams(queryStr);
        const probeQs = new URLSearchParams();
        if (qs.get("device")) probeQs.set("device", qs.get("device")!);
        if (qs.get("key")) probeQs.set("key", qs.get("key")!);
        const probeSuffix = probeQs.toString() ? `?${probeQs.toString()}` : "";

        let finished = false;
        const finishNext = () => {
          if (finished) return;
          finished = true;
          applyHeaders();
          next();
        };

        const proxyReq = http.get(
          `http://127.0.0.1:8000/api/public/display/config${probeSuffix}`,
          (proxyRes) => {
            proxyRes.resume();
            if (finished) return;
            finished = true;
            applyHeaders();
            if (proxyRes.statusCode === 404) {
              res.statusCode = 404;
              res.setHeader("Content-Type", "text/html; charset=utf-8");
              res.end(
                '<!doctype html><html><head><title>Display unavailable</title></head><body style="margin:0;background:#0b1220;color:#e2e8f0;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh"><div><h1 style="margin:0 0 8px">Display unavailable</h1><p style="margin:0;color:#94a3b8">The public display is disabled or not permitted for this host.</p></div></body></html>'
              );
              return;
            }
            next();
          }
        );
        proxyReq.setTimeout(4000, () => {
          proxyReq.destroy();
          finishNext();
        });
        proxyReq.on("error", () => {
          finishNext();
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), publicDisplaySecurityPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@shared": path.resolve(__dirname, "../shared"),
    },
  },
  server: {
    host: true,
    port: 5175,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/tests/setup.ts",
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom", "react-router-dom"],
          "query-table": ["@tanstack/react-query", "@tanstack/react-table"],
          echarts: ["echarts"],
        },
      },
    },
  },
});
