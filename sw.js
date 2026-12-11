/* Guarda os arquivos do app para funcionar sem internet. Não guarda nem envia dados financeiros. */
const VERSION = "financas-v1";
const FILES = ["./", "index.html", "styles.css", "app.js", "engine.js", "sql-wasm.js", "sql-wasm.wasm", "fflate.min.js",
  "jspdf.umd.min.js", "jspdf.plugin.autotable.min.js", "chart.umd.min.js", "pdf.min.mjs", "pdf.worker.min.mjs",
  "archivo-latin-wdth-normal.woff2", "archivo-latin-ext-wdth-normal.woff2", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png",
  "EXEMPLO_FICTICIO_conta_corrente.csv", "EXEMPLO_FICTICIO_cartao.xlsx", "EXEMPLO_FICTICIO_extrato_outro_banco.pdf"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return r;
  })));
});
