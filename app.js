/* Finanças Local — interface do app de tela inicial.
   Tudo roda neste aparelho: o banco de dados fica no armazenamento do próprio app (IndexedDB). */
"use strict";

const S = { meta: null, month: null, charts: {}, txFilters: {}, reviewOnlyFlagged: false, mode: "main", libs: null };
const main = document.getElementById("main");
const dlg = document.getElementById("dlg");

// ------------------------------------------------------------------ armazenamento local (IndexedDB)
const idb = {
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open("financas-local", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  },
  async get(k) { const d = await idb.open(); return new Promise((res, rej) => { const q = d.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
  async set(k, v) { const d = await idb.open(); return new Promise((res, rej) => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); },
  async del(k) { const d = await idb.open(); return new Promise((res) => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").delete(k); t.oncomplete = () => res(); }); },
};
const dbKey = () => (S.mode === "demo" ? "db-demo" : "db-main");
let saving = Promise.resolve();
function persist() { saving = saving.then(() => idb.set(dbKey(), Engine.exportBytes())).catch((e) => toast("Não consegui salvar no aparelho: " + e.message, true)); return saving; }

// ------------------------------------------------------------------ utilidades
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const brl = (v) => (v === null || v === undefined || isNaN(v) ? "—" : BRL.format(v));
const pct = (v, d = 0) => (v === null || v === undefined ? "—" : (v * 100).toLocaleString("pt-BR", { maximumFractionDigits: d, minimumFractionDigits: d }) + "%");
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthLabel = (m) => (m ? `${MONTHS[+m.slice(5, 7) - 1]} de ${m.slice(0, 4)}` : "—");
const monthShort = (m) => `${MONTHS[+m.slice(5, 7) - 1].slice(0, 3)}/${m.slice(2, 4)}`;
const dateBR = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "—");
const signed = (v) => `<span class="${v > 0 ? "pos" : "neg"}">${brl(v)}</span>`;
const parseBR = (s) => { const v = parseFloat(String(s).trim().replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")); return isNaN(v) ? null : v; };
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

async function api(path, opts = {}) {
  const [p, qs] = path.split("?");
  const query = Object.fromEntries(new URLSearchParams(qs || ""));
  let body = opts.json !== undefined ? opts.json : {};
  if (opts.body instanceof FormData) {
    body = {};
    for (const [k, v] of opts.body.entries()) {
      if (v instanceof File) body[k] = { name: v.name, bytes: new Uint8Array(await v.arrayBuffer()) };
      else body[k] = k === "mapping" ? JSON.parse(v) : v;
    }
  }
  const method = opts.method || (opts.json !== undefined || opts.body ? "POST" : "GET");
  const r = await Engine.handle(method, p, query, body);
  if (r.status !== 200) throw new Error(r.data.error || `Erro ${r.status}`);
  if (r.mutated) await persist();
  return r.data;
}

async function saveFile(bytes, name, mime) {
  const file = new File([bytes], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function download(path) {
  const f = await api(path);
  await saveFile(f.bytes, f.name, f.mime);
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "show" + (isErr ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ""), isErr ? 6000 : 3200);
}
const fail = (e) => toast(e.message || String(e), true);

function catOptions(selected, kinds) {
  const cats = S.meta.categories.filter((c) => !kinds || kinds.includes(c.kind));
  const groups = { expense: "Gastos", income: "Entradas", transfer: "Transferências (não contam)" };
  return Object.entries(groups).map(([k, label]) => {
    const opts = cats.filter((c) => c.kind === k).map((c) => `<option value="${c.id}" ${+selected === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("");
    return opts ? `<optgroup label="${label}">${opts}</optgroup>` : "";
  }).join("");
}
const accOptions = (selected, blank = "") =>
  (blank ? `<option value="">${blank}</option>` : "") + S.meta.accounts.map((a) => `<option value="${a.id}" ${+selected === a.id ? "selected" : ""}>${esc(a.name)}</option>`).join("");

function monthSwitch(months, current, id = "msw") {
  if (!months.length) return "";
  const i = months.indexOf(current);
  return `<div class="month-switch" id="${id}">
    <button class="ghost" data-go="${months[i - 1] || ""}" ${i <= 0 ? "disabled" : ""} aria-label="Mês anterior">‹</button>
    <select aria-label="Mês">${months.slice().reverse().map((m) => `<option value="${m}" ${m === current ? "selected" : ""}>${monthLabel(m)}</option>`).join("")}</select>
    <button class="ghost" data-go="${months[i + 1] || ""}" ${i >= months.length - 1 ? "disabled" : ""} aria-label="Próximo mês">›</button></div>`;
}
function bindMonthSwitch(onChange, id = "msw") {
  const el = document.getElementById(id);
  if (!el) return;
  el.querySelector("select").onchange = (e) => onChange(e.target.value);
  el.querySelectorAll("button[data-go]").forEach((b) => (b.onclick = () => b.dataset.go && onChange(b.dataset.go)));
}

function openDialog(html, onSubmit) {
  dlg.innerHTML = html;
  const form = dlg.querySelector("form");
  form.querySelectorAll("[data-close]").forEach((b) => (b.onclick = (e) => { e.preventDefault(); dlg.close(); }));
  form.onsubmit = async (e) => {
    e.preventDefault();
    try { await onSubmit(new FormData(form), form); dlg.close(); } catch (err) { fail(err); }
  };
  dlg.showModal();
}

async function refreshMeta() {
  S.meta = await api("/api/meta");
  const set = (sel, n) => document.querySelectorAll(sel).forEach((b) => { b.textContent = n; b.classList.toggle("hidden", !n); });
  set(".nb-pending", S.meta.counts.pending_batches);
  set(".nb-uncat", S.meta.counts.uncategorized);
  if (!S.month || !S.meta.months.includes(S.month)) S.month = S.meta.months[S.meta.months.length - 1] || null;
  document.getElementById("side-foot").textContent = S.mode === "demo" ? "Modo demonstração: dados fictícios." : "Seus dados ficam só neste aparelho e não são enviados para a internet.";
}

function frame(title, right = "", sub = "") {
  return `${S.mode === "demo" ? `<div class="demo-banner">Modo demonstração — valores fictícios. <button class="link" id="exit-demo">Sair da demonstração</button></div>` : ""}
    <div class="top"><div><h1>${title}</h1>${sub ? `<p class="muted" style="margin:6px 0 0">${sub}</p>` : ""}</div>${right}</div>`;
}
document.addEventListener("click", (e) => { if (e.target && e.target.id === "exit-demo") switchMode("main"); });

function destroyCharts() { Object.values(S.charts).forEach((c) => c.destroy()); S.charts = {}; }
function fab() { return `<button class="fab" id="fab" aria-label="Adicionar gasto">+</button>`; }
function bindFab() { const f = document.getElementById("fab"); if (f) f.onclick = () => txDialog(); }

// ------------------------------------------------------------------ roteamento
const routes = {};
let routing = false, routeAgain = false;
async function router() {
  if (routing) { routeAgain = true; return; }
  routing = true;
  try { do { routeAgain = false; await renderRoute(); } while (routeAgain); } finally { routing = false; }
}
const parentOf = { revisao: "importar", recorrentes: "mais", comparar: "mais", regras: "mais", duplicatas: "mais", relatorios: "mais" };
async function renderRoute() {
  destroyCharts();
  const [path, arg] = (location.hash.replace(/^#\/?/, "") || "").split("/");
  const name = routes[path] ? path : "painel";
  delete main.dataset.ready;
  document.querySelectorAll("[data-route]").forEach((a) => {
    const cur = a.dataset.route === name || (a.closest(".tabbar") && a.dataset.route === parentOf[name]) || (!a.closest(".tabbar") && a.dataset.route === "importar" && name === "revisao");
    a.setAttribute("aria-current", cur ? "page" : "false");
  });
  try {
    await refreshMeta();
    await routes[name](arg);
  } catch (e) {
    main.innerHTML = `<div class="block"><h2>Algo deu errado ao abrir esta tela</h2><p>${esc(e.message)}</p><p class="muted">Feche e abra o app de novo. Seus dados não foram alterados.</p></div>`;
  }
  if (!routeAgain) main.dataset.ready = name;
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", router);

// ------------------------------------------------------------------ painel
routes.painel = async () => {
  if (!S.meta.months.length) {
    main.innerHTML = frame("Painel") + `<div class="block empty">
      <h2>Ainda não há lançamentos</h2>
      <p>Importe um extrato ou fatura (PDF, CSV ou Excel) ou anote um gasto. Você confere tudo antes de entrar.</p>
      <div class="row" style="justify-content:center"><a class="btn" href="#/importar">Importar um extrato</a><button class="ghost" id="first-tx">Anotar um gasto</button></div>
      <p class="small muted" style="margin-top:16px">Quer ver como funciona antes? <button class="link" id="go-demo">Abrir a demonstração</button></p></div>`;
    document.getElementById("first-tx").onclick = () => txDialog();
    document.getElementById("go-demo").onclick = () => switchMode("demo");
    return;
  }
  const o = await api(`/api/overview?month=${S.month}`);
  const s = o.summary;
  const prevExp = o.previous ? s.expenses - o.previous.expenses : null;
  const top = o.categories.slice(0, 9);
  const rest = o.categories.slice(9).reduce((a, c) => a + c.total, 0);
  const max = Math.max(...o.categories.map((c) => c.total), 1);
  const budgets = o.budgets.filter((b) => b.budget).slice(0, 8);
  main.innerHTML =
    frame("Painel", monthSwitch(S.meta.months, S.month)) +
    `<section class="statement" aria-label="Resumo do mês">
      <div class="lead">Em ${monthLabel(S.month)}</div>
      <div class="big ${s.savings < 0 ? "deficit" : ""}">${s.savings < 0 ? "Faltaram " + brl(-s.savings) : "Sobraram " + brl(s.savings)}</div>
      <div class="figures">
        <div class="figure"><span>Entrou</span><b class="pos">${brl(s.income)}</b></div>
        <div class="figure"><span>Saiu</span><b>${brl(s.expenses)}</b>${prevExp !== null ? `<small>${brl(Math.abs(prevExp))} ${prevExp > 0 ? "a mais" : "a menos"} que em ${monthShort(o.previous.month)}</small>` : ""}</div>
        <div class="figure"><span>Taxa de economia</span><b>${pct(s.savings_rate)}</b><small>do que entrou</small></div>
        <div class="figure"><span>Orçamento usado</span><b class="${o.budget_spent > o.budget_total ? "over" : ""}">${o.budget_total ? pct(o.budget_spent / o.budget_total) : "—"}</b><small>${o.budget_total ? `${brl(o.budget_spent)} de ${brl(o.budget_total)}` : `<a href="#/orcamentos">definir orçamentos</a>`}</small></div>
      </div>
    </section>
    <div class="grid-2">
      <section class="block" aria-labelledby="h-cat">
        <div class="block-head"><h2 id="h-cat">Para onde foi o dinheiro</h2><a href="#/lancamentos" class="small">Ver lançamentos</a></div>
        ${top.length ? `<div class="bars">${top.map((c) => `
          <a class="bar-row" href="#/lancamentos" data-cat="${c.category_id}" style="text-decoration:none;color:inherit">
            <span class="name"><i class="dot" style="background:${esc(c.color)}"></i>${esc(c.category)}</span>
            <span class="bar-track"><span class="bar-fill" style="width:${Math.max((c.total / max) * 100, 0.5)}%;background:${esc(c.color)}"></span></span>
            <span class="val">${brl(c.total)}</span></a>`).join("")}
          ${rest ? `<div class="bar-row"><span class="name muted">Demais categorias</span><span class="bar-track"><span class="bar-fill" style="width:${(rest / max) * 100}%;background:#C3CAD3"></span></span><span class="val">${brl(rest)}</span></div>` : ""}
        </div>` : `<p class="muted">Nenhum gasto neste mês.</p>`}
      </section>
      <section class="block" aria-labelledby="h-trend">
        <div class="block-head"><h2 id="h-trend">Mês a mês</h2><a href="#/comparar" class="small">Comparar meses</a></div>
        <div class="chart-box"><canvas id="trend" aria-label="Gráfico de entradas, saídas e economia por mês" role="img"></canvas></div>
      </section>
    </div>
    <div class="grid-2">
      <section class="block" aria-labelledby="h-bud">
        <div class="block-head"><h2 id="h-bud">Orçamento do mês</h2><a href="#/orcamentos" class="small">Ajustar</a></div>
        ${budgets.length ? `<div class="budget">${budgets.map(meterHTML).join("")}</div>` : `<p class="muted">Nenhum orçamento definido. <a href="#/orcamentos">Definir orçamentos</a></p>`}
      </section>
      <section class="block" aria-labelledby="h-sub">
        <div class="block-head"><h2 id="h-sub">Assinaturas ativas</h2><a href="#/recorrentes" class="small">Ver recorrentes</a></div>
        <div class="stats">
          <div><span>Assinaturas por mês</span><b>${brl(o.recurring_totals.subscriptions_monthly)}</b></div>
          <div><span>Recorrentes por mês</span><b>${brl(o.recurring_totals.recurring_monthly)}</b></div>
          <div><span>Parcelas a pagar</span><b>${brl(o.recurring_totals.installments_left)}</b></div>
        </div>
        ${o.subscriptions.length ? `<table><tbody>${o.subscriptions.map((i) => `<tr><td>${esc(i.description)}</td><td class="num">${brl(i.monthly_cost)}/mês</td></tr>`).join("")}</tbody></table>`
          : `<p class="muted">Nenhuma assinatura detectada ainda. Elas aparecem depois de pelo menos três cobranças parecidas.</p>`}
      </section>
    </div>${fab()}`;
  bindMonthSwitch((m) => { S.month = m; router(); });
  bindFab();
  main.querySelectorAll("[data-cat]").forEach((a) => (a.onclick = () => { S.txFilters = { month: S.month, category_id: a.dataset.cat }; }));
  drawTrend(o.trend);
};

function meterHTML(b) {
  const p = b.pct ?? 0;
  const cls = p > 1 ? "over" : p > 0.8 ? "warn" : "";
  return `<div class="budget-item">
    <div class="line1"><span><i class="dot" style="background:${esc(b.color)}"></i>${esc(b.category)}</span>
    <span class="${p > 1 ? "over" : ""}">${brl(b.spent)} <span class="muted">de ${brl(b.budget)}</span></span></div>
    <div class="meter ${cls}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(p * 100)}" aria-label="${esc(b.category)}: ${pct(p)} do orçamento"><i style="width:${Math.min(p, 1) * 100}%"></i></div>
    <div class="small ${p > 1 ? "over" : "muted"}">${p > 1 ? `Passou ${brl(b.spent - b.budget)}` : `Restam ${brl(b.remaining)}`}</div></div>`;
}

function drawTrend(trend) {
  const el = document.getElementById("trend");
  if (!el || !window.Chart) return;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = "#586378";
  S.charts.trend = new Chart(el, {
    data: {
      labels: trend.map((m) => monthShort(m.month)),
      datasets: [
        { type: "bar", label: "Entrou", data: trend.map((m) => m.income), backgroundColor: "#2E7D4F", borderRadius: 2, order: 2 },
        { type: "bar", label: "Saiu", data: trend.map((m) => m.expenses), backgroundColor: "#1C4F9C", borderRadius: 2, order: 2 },
        { type: "line", label: "Economia", data: trend.map((m) => m.savings), borderColor: "#C98F23", backgroundColor: "#C98F23", tension: 0.25, pointRadius: 3, order: 1 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${brl(c.parsed.y)}` } } },
      scales: { y: { ticks: { callback: (v) => BRL.format(v).replace(",00", "") }, grid: { color: "#EEF1F5" } }, x: { grid: { display: false } } },
    },
  });
}

// ------------------------------------------------------------------ lançamentos
routes.lancamentos = async () => {
  const f = { month: S.month || "", ...S.txFilters };
  S.txFilters = f;
  main.innerHTML = frame("Lançamentos", `<button id="add-tx">Adicionar</button>`) +
    `<section class="block">
      <form class="row" id="tx-filters" style="margin-bottom:10px">
        <label>Mês<select name="month"><option value="">Todos</option>${S.meta.months.slice().reverse().map((m) => `<option value="${m}" ${m === f.month ? "selected" : ""}>${monthLabel(m)}</option>`).join("")}</select></label>
        <label>Categoria<select name="category_id"><option value="">Todas</option>${catOptions(f.category_id)}</select></label>
        <label>Conta<select name="account_id">${accOptions(f.account_id, "Todas")}</select></label>
        <label style="flex:1;min-width:180px">Buscar<input name="q" type="search" value="${esc(f.q || "")}" placeholder="ex.: ifood, farmácia"></label>
        <label style="flex-direction:row;display:flex;align-items:center;gap:6px;padding-bottom:6px"><input type="checkbox" name="uncategorized" ${f.uncategorized ? "checked" : ""}> Só a classificar</label>
      </form>
      <div id="tx-list"></div>
    </section>${fab()}`;
  const form = document.getElementById("tx-filters");
  let timer;
  form.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { const d = new FormData(form);
    S.txFilters = { month: d.get("month"), category_id: d.get("category_id"), account_id: d.get("account_id"), q: d.get("q"), uncategorized: d.get("uncategorized") ? 1 : "" }; loadTx(); }, 250); };
  form.onsubmit = (e) => e.preventDefault();
  document.getElementById("add-tx").onclick = () => txDialog();
  bindFab();
  await loadTx();
};

async function loadTx(offset = 0) {
  const p = new URLSearchParams(Object.entries(S.txFilters).filter(([, v]) => v));
  p.set("limit", 200); p.set("offset", offset);
  const r = await api(`/api/transactions?${p}`);
  const box = document.getElementById("tx-list");
  if (!r.total) { box.innerHTML = `<div class="empty"><p>Nenhum lançamento com esses filtros.</p></div>`; return; }
  const rows = r.items.map((t) => `<tr data-id="${t.id}">
      <td class="c-date">${dateBR(t.date)}</td>
      <td class="c-desc">${esc(t.description)}${t.notes ? `<div class="small muted">${esc(t.notes)}</div>` : ""}</td>
      <td class="c-cat" style="min-width:190px"><select class="cat" aria-label="Categoria">${catOptions(t.category_id)}</select></td>
      <td class="c-acc small muted">${esc(t.account || "")}</td>
      <td class="c-amt num">${signed(t.amount)}</td>
      <td class="c-act actions"><button class="link" data-edit>Editar</button><button class="link" data-del style="color:var(--vermelho)">Apagar</button></td></tr>`).join("");
  if (offset) {
    box.querySelector("tbody").insertAdjacentHTML("beforeend", rows);
    box.querySelector("#more")?.parentElement.remove();
  } else {
    box.innerHTML = `<p class="small muted">${r.total} lançamento(s) · soma ${brl(r.sum)}</p>
      <div class="table-wrap"><table class="cards tx"><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Conta</th><th class="num">Valor</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  if (r.total > offset + r.items.length) box.insertAdjacentHTML("beforeend", `<p style="margin-top:12px"><button class="ghost" id="more">Mostrar mais</button></p>`);
  const more = box.querySelector("#more");
  if (more) more.onclick = () => loadTx(offset + 200);
  const byId = Object.fromEntries(r.items.map((t) => [t.id, t]));
  box.querySelectorAll("tr[data-id]").forEach((tr) => {
    if (tr.dataset.bound) return;
    tr.dataset.bound = 1;
    const id = tr.dataset.id;
    tr.querySelector(".cat").onchange = async (e) => {
      try { await api(`/api/transactions/${id}`, { method: "PUT", json: { category_id: +e.target.value } }); toast("Categoria salva."); refreshMeta(); } catch (err) { fail(err); }
    };
    tr.querySelector("[data-edit]").onclick = () => txDialog(byId[id], id);
    tr.querySelector("[data-del]").onclick = async () => {
      if (!confirm("Apagar este lançamento? Não dá para desfazer.")) return;
      try { await api(`/api/transactions/${id}`, { method: "DELETE" }); tr.remove(); toast("Lançamento apagado."); } catch (err) { fail(err); }
    };
  });
}

function txDialog(t = null, id = null) {
  const isEdit = !!id;
  const out = t ? t.amount < 0 : true;
  openDialog(`<form>
    <h2>${isEdit ? "Editar lançamento" : "Adicionar lançamento"}</h2>
    <div class="row">
      <label>Valor (R$)<input name="amount" required inputmode="decimal" autocomplete="off" value="${t ? Math.abs(t.amount).toFixed(2).replace(".", ",") : ""}" placeholder="0,00"></label>
      <label>Tipo<select name="dir"><option value="out" ${out ? "selected" : ""}>Saída (gasto)</option><option value="in" ${!out ? "selected" : ""}>Entrada</option></select></label>
    </div>
    <label>Descrição<input name="description" required value="${esc(t ? t.description : "")}" placeholder="ex.: Farmácia"></label>
    <div class="row">
      <label>Data<input type="date" name="date" required value="${t ? t.date : localToday()}"></label>
      <label>Categoria<select name="category_id"><option value="">Escolher pelas regras</option>${catOptions(t ? t.category_id : "")}</select></label>
    </div>
    <div class="row">
      <label>Conta<select name="account_id">${accOptions(t ? t.account_id : "", "Sem conta")}</select></label>
      <label>Observação<input name="notes" value="${esc(t ? t.notes || "" : "")}"></label>
    </div>
    <menu><button class="ghost" data-close>Cancelar</button><button type="submit">${isEdit ? "Salvar alterações" : "Adicionar lançamento"}</button></menu>
  </form>`, async (d) => {
    const v = parseBR(d.get("amount"));
    if (v === null) throw new Error("Valor inválido. Use, por exemplo, 123,45.");
    const body = { date: d.get("date"), description: d.get("description"), amount: d.get("dir") === "out" ? -Math.abs(v) : Math.abs(v),
      account_id: d.get("account_id") ? +d.get("account_id") : null, notes: d.get("notes") || null };
    if (d.get("category_id")) body.category_id = +d.get("category_id");
    if (isEdit) { await api(`/api/transactions/${id}`, { method: "PUT", json: body }); toast("Alterações salvas."); }
    else {
      const r = await api("/api/transactions", { json: body });
      toast(r.possible_duplicate ? `Lançamento adicionado. Atenção: parece com o lançamento #${r.possible_duplicate}.` : "Lançamento adicionado.", !!r.possible_duplicate);
    }
    S.month = body.date.slice(0, 7);
    S.txFilters.month = S.month;
    router();
  });
}

// ------------------------------------------------------------------ importar
routes.importar = async () => {
  const batches = await api("/api/batches");
  const status = { pending: "Aguardando revisão", committed: "Importado", discarded: "Descartado" };
  main.innerHTML = frame("Importar", "", "PDF, CSV ou Excel. Nada entra antes de você revisar e aprovar.") +
    `<section class="block">
      <div class="drop" id="drop">
        <h2>Escolha o extrato ou a fatura</h2>
        <div class="row" style="justify-content:center">
          <label>Conta<select id="imp-acc">${accOptions("", "Detectar pelo arquivo")}</select></label>
          <label class="btn" style="color:#fff;font-size:1rem">Escolher arquivos<input type="file" id="file" multiple accept=".pdf,.csv,.txt,.xlsx,.xlsm,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" class="hidden"></label>
        </div>
        <p class="small muted" style="margin:0">No iPhone, os arquivos podem vir de Arquivos, iCloud Drive, Google Drive ou e-mail (salve o anexo em Arquivos antes). Extrato e fatura do Banco do Brasil em PDF são conferidos contra os totais impressos.</p>
      </div>
      <div id="imp-progress" class="small muted" style="margin-top:10px"></div>
    </section>
    <section class="block">
      <div class="block-head"><h2>Arquivos importados</h2></div>
      ${batches.length ? `<div class="table-wrap"><table class="cards"><thead><tr><th>Arquivo</th><th>Leitura</th><th>Situação</th><th class="num">Itens</th><th></th></tr></thead><tbody>
        ${batches.map((b) => `<tr><td class="wide"><b>${esc(b.filename)}</b><div class="small muted">${esc(b.created_at)}</div></td><td class="small wide">${esc(b.parser)}</td>
          <td><span class="pill ${b.status === "pending" ? "sub" : ""}">${status[b.status]}</span></td>
          <td class="num" data-label="Itens">${b.status === "committed" ? b.tx_count : b.staged_count}</td>
          <td class="actions wide">${b.status === "pending" ? `<a class="btn" href="#/revisao/${b.id}">Revisar</a>` : ""}
          ${b.status === "committed" ? `<button class="link" data-undo="${b.id}">Desfazer importação</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="muted">Nenhum arquivo importado ainda.</p>`}
    </section>`;
  const drop = document.getElementById("drop");
  const input = document.getElementById("file");
  input.onchange = () => handleFiles([...input.files]);
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("drag"); }));
  drop.addEventListener("drop", (e) => handleFiles([...e.dataTransfer.files]));
  main.querySelectorAll("[data-undo]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Remover todos os lançamentos que vieram deste arquivo?")) return;
    try { const r = await api(`/api/batches/${b.dataset.undo}/undo`, { json: {} }); toast(`${r.removed} lançamento(s) removido(s).`); router(); } catch (e) { fail(e); }
  }));
};

async function handleFiles(files, mapping = null) {
  const prog = document.getElementById("imp-progress");
  const acc = document.getElementById("imp-acc")?.value || "";
  let last = null;
  for (const f of files) {
    if (prog) prog.textContent = `Lendo ${f.name}…`;
    const fd = new FormData();
    fd.append("file", f);
    if (acc) fd.append("account_id", acc);
    if (mapping) fd.append("mapping", JSON.stringify(mapping));
    try {
      const r = await api("/api/import", { method: "POST", body: fd });
      if (r.needs_mapping) { if (prog) prog.textContent = ""; mappingDialog(f, r); return; }
      last = r;
      if (prog) prog.textContent = `${f.name}: ${r.stats.total} lançamento(s) lidos, ${r.stats.needs_review} para conferir.`;
    } catch (e) { fail(new Error(`${f.name}: ${e.message}`)); if (prog) prog.textContent = ""; }
  }
  if (files.length === 1 && last) location.hash = `#/revisao/${last.id}`;
  else router();
}

function mappingDialog(file, info) {
  const opts = (blank) => `<option value="">${blank}</option>` + info.headers.map((h, i) => `<option value="${i}">${i + 1}. ${esc(h || "(sem nome)")}</option>`).join("");
  openDialog(`<form>
    <h2>Quais colunas são o quê?</h2>
    <p class="small muted">Não reconheci as colunas de <b>${esc(file.name)}</b> automaticamente. Primeiras linhas:</p>
    <div class="table-wrap" style="max-height:160px"><table class="small"><tbody>${(info.preview || []).map((r, i) => `<tr><td class="muted">${i + 1}</td>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <div class="row">
      <label>Linha do cabeçalho<input name="header_row" type="number" min="1" value="1" style="width:90px"></label>
      <label>Data<select name="date" required>${opts("Escolha")}</select></label>
      <label>Descrição<select name="description" required>${opts("Escolha")}</select></label>
    </div>
    <div class="row">
      <label>Valor (com sinal)<select name="amount">${opts("Não tem")}</select></label>
      <label>Débito<select name="debit">${opts("Não tem")}</select></label>
      <label>Crédito<select name="credit">${opts("Não tem")}</select></label>
    </div>
    <menu><button class="ghost" data-close>Cancelar</button><button type="submit">Ler o arquivo com estas colunas</button></menu>
  </form>`, async (d) => {
    const m = { header_row: +d.get("header_row") - 1 };
    ["date", "description", "amount", "debit", "credit"].forEach((k) => { if (d.get(k) !== "") m[k] = +d.get(k); });
    if (m.amount === undefined && m.debit === undefined && m.credit === undefined) throw new Error("Indique a coluna de valor, ou as de débito e crédito.");
    setTimeout(() => handleFiles([file], m), 0);
  });
}

// ------------------------------------------------------------------ revisão
routes.revisao = async (id) => {
  const b = await api(`/api/batches/${id}`);
  const st = b.stats;
  const ok = b.warnings.some((w) => w.startsWith("Conferido"));
  const pending = b.status === "pending";
  const items = S.reviewOnlyFlagged ? b.items.filter((s) => s.needs_review || !s.include) : b.items;
  const confCls = (c) => (c >= 0.9 ? "hi" : c >= 0.6 ? "mid" : "lo");
  const dis = pending ? "" : "disabled";
  main.innerHTML = frame(`Revisar arquivo`, `<a class="btn ghost" href="#/importar">Voltar</a>`, `<b>${esc(b.filename)}</b><br>${esc(b.parser)} · confiança geral ${pct(b.confidence)}`) +
    `<section class="block">
      <div class="warnings ${ok ? "ok" : ""}">${b.warnings.map((w) => `<p>${esc(w)}</p>`).join("")}</div>
      <div class="stats">
        <div><span>Lidos</span><b>${st.total}</b></div>
        <div><span>Serão importados</span><b>${st.included}</b></div>
        <div><span>Para conferir</span><b class="${st.needs_review ? "over" : ""}">${st.needs_review}</b></div>
        <div><span>Possíveis duplicatas</span><b>${st.duplicates}</b></div>
        <div><span>Entradas</span><b class="pos">${brl(st.sum_in)}</b></div>
        <div><span>Saídas</span><b>${brl(st.sum_out)}</b></div>
      </div>
      ${pending ? `<div class="row" style="margin-bottom:10px">
        <label style="flex-direction:row;display:flex;align-items:center;gap:6px"><input type="checkbox" id="only-flag" ${S.reviewOnlyFlagged ? "checked" : ""}> Mostrar só o que precisa de conferência</label>
        <span style="flex:1"></span>
        <label>Para os marcados<select id="bulk-cat"><option value="">Mudar categoria para…</option>${catOptions("")}</select></label>
        <button class="ghost" id="bulk-in">Incluir marcados</button><button class="ghost" id="bulk-out">Excluir marcados</button>
        <button class="ghost" id="flip" title="Use quando o arquivo traz gastos como valores positivos">Inverter sinais</button>
      </div>` : `<p><b>Este arquivo já foi ${b.status === "committed" ? "importado" : "descartado"}.</b></p>`}
      <div class="table-wrap"><table class="cards review">
        <thead><tr>${pending ? `<th><input type="checkbox" id="sel-all" aria-label="Marcar todos"></th>` : ""}<th>Importar</th><th>Data</th><th>Descrição</th><th class="num">Valor (R$)</th><th>Categoria</th><th>Confiança</th></tr></thead>
        <tbody>${items.map((s) => `<tr data-id="${s.id}" class="${s.include ? "" : "excluded"} ${s.needs_review ? "flag" : ""}">
          ${pending ? `<td><input type="checkbox" class="sel" aria-label="Marcar"></td>` : ""}
          <td><label style="flex-direction:row;display:flex;gap:6px;align-items:center;color:inherit"><input type="checkbox" data-f="include" ${s.include ? "checked" : ""} ${dis} aria-label="Importar este lançamento"></label></td>
          <td style="min-width:140px"><input type="date" data-f="date" value="${s.date || ""}" ${dis} aria-label="Data"></td>
          <td class="wide" style="min-width:300px"><input data-f="description" value="${esc(s.description)}" ${dis} aria-label="Descrição">
            ${s.issues.length ? `<div class="issues">${s.issues.map(esc).join(" · ")}</div>` : ""}
            ${s.raw && s.confidence < 0.9 ? `<details><summary class="small muted">Linha original</summary><div class="raw">${esc(s.raw)}</div></details>` : ""}</td>
          <td style="min-width:110px" data-label="Valor (R$)"><input data-f="amount" class="num" inputmode="decimal" value="${s.amount === null ? "" : s.amount.toFixed(2).replace(".", ",")}" ${dis}></td>
          <td class="wide" style="min-width:190px"><select data-f="category_id" ${dis} aria-label="Categoria">${catOptions(s.category_id)}</select></td>
          <td data-label="Confiança"><span class="conf ${confCls(s.confidence)}">${pct(s.confidence)}</span></td></tr>`).join("")}
        </tbody></table></div>
      ${!items.length ? `<div class="empty"><p>Nada precisa de conferência neste arquivo.</p></div>` : ""}
      ${pending ? `<div class="sticky-actions">
        <button class="danger" id="discard">Descartar</button>
        <div class="row"><label>Conta<select id="rev-acc">${accOptions(b.account_id, "Sem conta")}</select></label>
        <button id="commit">Importar ${st.included} lançamento(s)</button></div></div>` : ""}
    </section>`;
  if (!pending) return;
  const reload = async () => { const y = window.scrollY; await routes.revisao(id); window.scrollTo(0, y); };
  document.getElementById("only-flag").onchange = (e) => { S.reviewOnlyFlagged = e.target.checked; reload(); };
  document.getElementById("sel-all").onchange = (e) => main.querySelectorAll(".sel").forEach((c) => (c.checked = e.target.checked));
  const selected = () => [...main.querySelectorAll(".sel:checked")].map((c) => +c.closest("tr").dataset.id);
  const bulk = async (body) => {
    const ids = selected();
    if (!ids.length) return toast("Marque pelo menos uma linha.", true);
    await api(`/api/batches/${id}/bulk`, { json: { ids, ...body } }); reload();
  };
  document.getElementById("bulk-cat").onchange = (e) => e.target.value && bulk({ category_id: +e.target.value }).catch(fail);
  document.getElementById("bulk-in").onclick = () => bulk({ include: 1 }).catch(fail);
  document.getElementById("bulk-out").onclick = () => bulk({ include: 0 }).catch(fail);
  document.getElementById("flip").onclick = async () => {
    if (!confirm("Trocar o sinal de todos os valores deste arquivo (entradas viram saídas e vice-versa)?")) return;
    await api(`/api/batches/${id}/flip`, { json: {} }).catch(fail); reload();
  };
  main.querySelectorAll("tr[data-id] [data-f]").forEach((el) => {
    el.onchange = async () => {
      const sid = el.closest("tr").dataset.id;
      let v = el.type === "checkbox" ? (el.checked ? 1 : 0) : el.value;
      if (el.dataset.f === "amount") { v = parseBR(v); if (v === null) return toast("Valor inválido. Use, por exemplo, -123,45 para saída.", true); }
      if (el.dataset.f === "category_id") v = +v;
      try {
        await api(`/api/staged/${sid}`, { method: "PUT", json: { [el.dataset.f]: v } });
        if (el.dataset.f === "include" || el.dataset.f === "amount") reload();
      } catch (e) { fail(e); }
    };
  });
  document.getElementById("discard").onclick = async () => {
    if (!confirm("Descartar este arquivo? Nenhum lançamento dele será importado.")) return;
    await api(`/api/batches/${id}/discard`, { json: {} }).catch(fail);
    toast("Arquivo descartado."); location.hash = "#/importar";
  };
  document.getElementById("commit").onclick = async () => {
    try {
      const acc = document.getElementById("rev-acc").value;
      const r = await api(`/api/batches/${id}/commit`, { json: { account_id: acc ? +acc : null } });
      toast(`Importado: ${r.added} lançamento(s)${r.skipped ? `, ${r.skipped} deixado(s) de fora` : ""}.`);
      S.month = null; location.hash = "#/";
    } catch (e) { fail(e); }
  };
};

// ------------------------------------------------------------------ orçamentos e categorias
routes.orcamentos = async () => {
  const month = S.month || localToday().slice(0, 7);
  const months = S.meta.months.length ? S.meta.months : [month];
  const b = await api(`/api/budgets?month=${month}`);
  const byCat = Object.fromEntries(b.map((x) => [x.category_id, x]));
  const exp = S.meta.categories.filter((c) => c.kind === "expense");
  const totB = exp.reduce((a, c) => a + ((byCat[c.id] ? byCat[c.id].budget : c.monthly_budget) ?? 0), 0);
  const totS = b.reduce((a, x) => a + x.spent, 0);
  main.innerHTML = frame("Orçamentos", monthSwitch(months, month), "O orçamento padrão vale para todos os meses. “Só neste mês” cria uma exceção.") +
    `<section class="block">
      <div class="stats"><div><span>Orçado em ${monthLabel(month)}</span><b>${brl(totB)}</b></div><div><span>Gasto</span><b>${brl(totS)}</b></div><div><span>Diferença</span><b class="${totS > totB ? "over" : "pos"}">${brl(totB - totS)}</b></div></div>
      <div class="table-wrap"><table class="cards budget-t"><thead><tr><th>Categoria</th><th>Orçamento padrão</th><th>Só neste mês</th><th class="num">Gasto</th><th style="min-width:180px">Andamento</th></tr></thead><tbody>
      ${exp.map((c) => { const x = byCat[c.id] || { spent: 0, budget: c.monthly_budget, pct: null };
        const p = x.pct ?? 0;
        return `<tr data-cat="${c.id}"><td class="b-name"><b><i class="dot" style="background:${esc(c.color)}"></i>${esc(c.name)}</b></td>
          <td class="b-def" data-label="Padrão por mês"><input data-scope="default" inputmode="decimal" value="${c.monthly_budget ?? ""}" placeholder="sem orçamento" style="max-width:140px" aria-label="Orçamento padrão de ${esc(c.name)}"></td>
          <td class="b-mon" data-label="Só neste mês"><input data-scope="month" inputmode="decimal" value="${x.override ? x.budget : ""}" placeholder="igual ao padrão" style="max-width:140px" aria-label="Orçamento só deste mês"></td>
          <td class="b-spent num" data-label="Gasto">${brl(x.spent)}</td>
          <td class="b-meter">${x.budget ? `<div class="meter ${p > 1 ? "over" : p > 0.8 ? "warn" : ""}"><i style="width:${Math.min(p, 1) * 100}%"></i></div><span class="small ${p > 1 ? "over" : "muted"}">${pct(p)}</span>` : ""}</td></tr>`; }).join("")}
      </tbody></table></div>
    </section>
    <section class="block">
      <div class="block-head"><h2>Categorias</h2><button class="ghost" id="add-cat">Nova categoria</button></div>
      <p class="small muted">“Transferência” não conta como gasto nem como entrada: use para pagamento de fatura e dinheiro entre suas contas.</p>
      <div class="table-wrap"><table class="cards"><thead><tr><th>Cor</th><th>Nome</th><th>Tipo</th><th></th></tr></thead><tbody>
      ${S.meta.categories.map((c) => `<tr data-cid="${c.id}"><td><input type="color" value="${esc(c.color)}" data-k="color" aria-label="Cor" style="width:44px;padding:2px"></td>
        <td class="wide"><input value="${esc(c.name)}" data-k="name" aria-label="Nome"></td>
        <td><select data-k="kind" aria-label="Tipo">${[["expense", "Gasto"], ["income", "Entrada"], ["transfer", "Transferência"]].map(([k, l]) => `<option value="${k}" ${c.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select></td>
        <td class="actions"><button class="link" data-delcat style="color:var(--vermelho)">Apagar</button></td></tr>`).join("")}
      </tbody></table></div>
    </section>`;
  bindMonthSwitch((m) => { S.month = m; router(); });
  main.querySelectorAll("tr[data-cat] input").forEach((inp) => (inp.onchange = async () => {
    const v = inp.value.trim() === "" ? null : parseBR(inp.value);
    if (inp.value.trim() !== "" && v === null) return toast("Valor inválido.", true);
    try { await api("/api/budgets", { method: "PUT", json: { category_id: +inp.closest("tr").dataset.cat, month, amount: v, scope: inp.dataset.scope } }); toast("Orçamento salvo."); router(); }
    catch (e) { fail(e); }
  }));
  main.querySelectorAll("tr[data-cid] [data-k]").forEach((el) => (el.onchange = async () => {
    try { await api(`/api/categories/${el.closest("tr").dataset.cid}`, { method: "PUT", json: { [el.dataset.k]: el.value } }); toast("Categoria salva."); await refreshMeta(); } catch (e) { fail(e); }
  }));
  main.querySelectorAll("[data-delcat]").forEach((b) => (b.onclick = async () => {
    if (!confirm("Apagar esta categoria?")) return;
    try { await api(`/api/categories/${b.closest("tr").dataset.cid}`, { method: "DELETE" }); toast("Categoria apagada."); router(); } catch (e) { fail(e); }
  }));
  document.getElementById("add-cat").onclick = () => openDialog(`<form><h2>Nova categoria</h2>
      <label>Nome<input name="name" required></label>
      <div class="row"><label>Tipo<select name="kind"><option value="expense">Gasto</option><option value="income">Entrada</option><option value="transfer">Transferência</option></select></label>
      <label>Cor<input type="color" name="color" value="#1C4F9C"></label><label>Orçamento por mês<input name="monthly_budget" inputmode="decimal"></label></div>
      <menu><button class="ghost" data-close>Cancelar</button><button type="submit">Criar categoria</button></menu></form>`,
    async (d) => {
      await api("/api/categories", { json: { name: d.get("name"), kind: d.get("kind"), color: d.get("color"), monthly_budget: d.get("monthly_budget") ? parseBR(d.get("monthly_budget")) : null } });
      toast("Categoria criada."); router();
    });
};

// ------------------------------------------------------------------ mais
const ICON = {
  painel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3h8v10H3zM13 3h8v6h-8zM13 11h8v10h-8zM3 15h8v6H3z"/></svg>',
  lanc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  imp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12m0 0-5-5m5 5 5-5M4 21h16"/></svg>',
  orc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3v9l6 6"/></svg>',
  mais: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
};
routes.mais = async () => {
  main.innerHTML = frame("Mais") + `<section class="block"><ul class="more-list">
      <li><a href="#/recorrentes">Assinaturas e recorrentes<small>Cobranças regulares e parcelas em andamento</small></a></li>
      <li><a href="#/comparar">Comparar meses<small>Diferença por categoria entre dois meses</small></a></li>
      <li><a href="#/regras">Regras de categoria<small>Como cada lançamento é classificado</small></a></li>
      <li><a href="#/duplicatas">Duplicatas<small>Lançamentos repetidos entre arquivos</small></a></li>
      <li><a href="#/relatorios">Relatórios, backup e configuração<small>PDF, Excel, CSV; cópia dos dados; regras pessoais</small></a></li>
      <li><button class="row-btn" id="demo-toggle">${S.mode === "demo" ? "Sair da demonstração" : "Abrir a demonstração"}<small>${S.mode === "demo" ? "Volta para os seus dados" : "Dados fictícios, separados dos seus"}</small></button></li>
    </ul></section>
    <p class="small muted">Os dados ficam só neste aparelho. O app funciona sem internet.</p>`;
  document.getElementById("demo-toggle").onclick = () => switchMode(S.mode === "demo" ? "main" : "demo");
};

// ------------------------------------------------------------------ recorrentes
routes.recorrentes = async () => {
  const r = await api("/api/recurring");
  const subs = r.items.filter((i) => i.subscription), others = r.items.filter((i) => !i.subscription);
  const table = (list) => list.length ? `<div class="table-wrap"><table class="cards"><thead><tr><th>Descrição</th><th>Frequência</th><th class="num">Valor típico</th><th class="num">Por mês</th><th class="num">Por ano</th><th>Última</th><th>Próxima</th></tr></thead><tbody>
    ${list.map((i) => `<tr class="${i.active ? "" : "excluded"}"><td class="wide"><b>${esc(i.description)}</b><div class="small muted">${esc(i.category)}</div></td><td data-label="Frequência">${i.frequency}</td>
      <td class="num" data-label="Valor típico">${brl(i.typical_amount)}</td><td class="num" data-label="Por mês">${brl(i.monthly_cost)}</td><td class="num" data-label="Por ano">${brl(i.annual_cost)}</td>
      <td data-label="Última">${dateBR(i.last_date)}</td><td data-label="Próxima">${i.active ? dateBR(i.next_expected) : "parou"}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Nada encontrado.</p>`;
  main.innerHTML = frame("Assinaturas e recorrentes", `<a class="btn ghost" href="#/mais">Voltar</a>`, "Mesmo estabelecimento, pelo menos três cobranças, intervalo regular e valor parecido (variação de até 25%).") +
    `<section class="block"><div class="stats">
      <div><span>Assinaturas por mês</span><b>${brl(r.totals.subscriptions_monthly)}</b></div>
      <div><span>Recorrentes por mês</span><b>${brl(r.totals.recurring_monthly)}</b></div>
      <div><span>Por ano</span><b>${brl(r.totals.recurring_monthly * 12)}</b></div>
      <div><span>Parcelas a pagar</span><b>${brl(r.totals.installments_left)}</b></div></div></section>
    <section class="block"><div class="block-head"><h2>Assinaturas</h2></div>${table(subs)}</section>
    <section class="block"><div class="block-head"><h2>Outros pagamentos recorrentes</h2></div>${table(others)}</section>
    <section class="block"><div class="block-head"><h2>Compras parceladas em andamento</h2></div>
      ${r.installments.length ? `<div class="table-wrap"><table class="cards"><thead><tr><th>Compra</th><th class="num">Parcela</th><th class="num">Última vista</th><th class="num">Restam</th><th class="num">Falta pagar</th></tr></thead><tbody>
      ${r.installments.map((i) => `<tr><td class="wide"><b>${esc(i.description)}</b><div class="small muted">${esc(i.category || "")}</div></td><td class="num" data-label="Parcela">${brl(i.amount)}</td><td class="num" data-label="Última vista">${i.n}/${i.total}</td><td class="num" data-label="Restam">${i.remaining}</td><td class="num" data-label="Falta pagar">${brl(i.left_to_pay)}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="muted">Nenhuma compra parcelada em andamento (procuro “PARC n/N” na descrição).</p>`}</section>`;
};

// ------------------------------------------------------------------ comparar
routes.comparar = async () => {
  const ms = S.meta.months;
  if (ms.length < 2) { main.innerHTML = frame("Comparar meses", `<a class="btn ghost" href="#/mais">Voltar</a>`) + `<div class="block empty"><p>É preciso ter lançamentos em pelo menos dois meses.</p></div>`; return; }
  S.cmp = S.cmp && ms.includes(S.cmp.a) && ms.includes(S.cmp.b) ? S.cmp : { a: ms[ms.length - 2], b: ms[ms.length - 1] };
  const r = await api(`/api/compare?a=${S.cmp.a}&b=${S.cmp.b}`);
  const sel = (name, v) => `<select name="${name}">${ms.slice().reverse().map((m) => `<option value="${m}" ${m === v ? "selected" : ""}>${monthLabel(m)}</option>`).join("")}</select>`;
  const d = (x, y, invert) => { const v = y - x; const badV = invert ? v < 0 : v > 0; return `<small class="${v === 0 ? "muted" : badV ? "over" : "pos"}">${v > 0 ? "+" : ""}${brl(v)}</small>`; };
  const exp = r.rows.filter((x) => x.kind === "expense");
  main.innerHTML = frame("Comparar meses", `<a class="btn ghost" href="#/mais">Voltar</a>`) +
    `<section class="block"><form class="row" id="cmp"><label>De${sel("a", r.a)}</label><label>Para${sel("b", r.b)}</label></form>
      <div class="statement" style="border:0;padding-bottom:4px"><div class="figures">
        <div class="figure"><span>Entrou</span><b>${brl(r.summary_b.income)}</b>${d(r.summary_a.income, r.summary_b.income, true)}</div>
        <div class="figure"><span>Saiu</span><b>${brl(r.summary_b.expenses)}</b>${d(r.summary_a.expenses, r.summary_b.expenses)}</div>
        <div class="figure"><span>Sobrou</span><b>${brl(r.summary_b.savings)}</b>${d(r.summary_a.savings, r.summary_b.savings, true)}</div>
      </div></div></section>
    <section class="block"><div class="block-head"><h2>Gastos por categoria</h2><span class="small muted">${monthShort(r.a)} → ${monthShort(r.b)}</span></div>
      <div class="table-wrap"><table class="cards"><thead><tr><th>Categoria</th><th class="num">${monthShort(r.a)}</th><th class="num">${monthShort(r.b)}</th><th class="num">Diferença</th></tr></thead><tbody>
      ${exp.map((x) => `<tr><td class="wide"><b><i class="dot" style="background:${esc(x.color)}"></i>${esc(x.category)}</b></td><td class="num" data-label="${monthShort(r.a)}">${brl(x.a)}</td><td class="num" data-label="${monthShort(r.b)}">${brl(x.b)}</td>
        <td class="num ${x.diff > 0 ? "over" : x.diff < 0 ? "pos" : ""}" data-label="Diferença">${x.diff > 0 ? "+" : ""}${brl(x.diff)}${x.pct !== null ? ` <span class="small muted">(${x.pct > 0 ? "+" : ""}${pct(x.pct)})</span>` : ""}</td></tr>`).join("")}
      </tbody></table></div></section>`;
  document.getElementById("cmp").onchange = (e) => { S.cmp[e.target.name] = e.target.value; router(); };
};

// ------------------------------------------------------------------ regras
routes.regras = async () => {
  const rules = await api("/api/rules");
  const types = { contains: "contém", starts: "começa com", exact: "é exatamente", regex: "expressão regular" };
  const dirs = { any: "entrada ou saída", in: "só entradas", out: "só saídas" };
  main.innerHTML = frame("Regras de categoria", `<a class="btn ghost" href="#/mais">Voltar</a>`,
      "Testadas em ordem de prioridade (número menor primeiro). A primeira que combinar decide. Lançamentos com categoria escolhida à mão não mudam.") +
    `<section class="block"><h2 id="rule-title" style="margin-bottom:12px">Nova regra</h2>
      <form id="rule-form" class="row">
        <input type="hidden" name="id">
        <label>Quando a descrição<select name="match_type">${Object.entries(types).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label style="flex:1;min-width:200px">Texto<input name="pattern" required placeholder="ex.: FARMACIA" autocapitalize="characters"></label>
        <label>Usar a categoria<select name="category_id" required>${catOptions("")}</select></label>
        <label>Vale para<select name="direction">${Object.entries(dirs).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label>Valor mín.<input name="min_amount" inputmode="decimal" style="width:90px"></label>
        <label>Valor máx.<input name="max_amount" inputmode="decimal" style="width:90px"></label>
        <label>Prioridade<input name="priority" type="number" value="50" style="width:80px"></label>
        <button type="button" class="ghost" id="test-rule">Testar</button><button type="submit" id="save-rule">Salvar regra</button>
        <button type="button" class="link hidden" id="cancel-edit">Cancelar edição</button>
      </form>
      <div id="rule-test" class="small" style="margin-top:10px"></div>
      <p style="margin-top:12px"><button class="ghost" id="reapply">Reaplicar regras aos lançamentos</button></p></section>
    <section class="block"><div class="table-wrap"><table class="cards"><thead><tr><th>Prioridade</th><th>Quando a descrição</th><th>Categoria</th><th>Vale para</th><th>Ativa</th><th></th></tr></thead><tbody>
      ${rules.map((r) => `<tr data-rid="${r.id}"><td data-label="Prioridade">${r.priority}</td><td class="wide">${types[r.match_type]} <b style="word-break:break-word">${esc(r.pattern)}</b>${r.min_amount !== null || r.max_amount !== null ? ` <span class="small muted">(${r.min_amount ?? 0} a ${r.max_amount ?? "∞"})</span>` : ""}</td>
        <td class="wide"><i class="dot" style="background:${esc(r.color)}"></i>${esc(r.category)}</td><td class="small" data-label="Vale para">${dirs[r.direction]}</td>
        <td data-label="Ativa"><input type="checkbox" data-active ${r.active ? "checked" : ""} aria-label="Regra ativa"></td>
        <td class="actions wide"><button class="link" data-edit>Editar</button><button class="link" data-del style="color:var(--vermelho)">Apagar</button></td></tr>`).join("")}
    </tbody></table></div></section>`;
  const form = document.getElementById("rule-form");
  const fields = () => { const d = Object.fromEntries(new FormData(form)); ["min_amount", "max_amount"].forEach((k) => (d[k] = d[k] ? parseBR(d[k]) : "")); d.category_id = +d.category_id; return d; };
  document.getElementById("test-rule").onclick = async () => {
    try {
      const r = await api("/api/rules/test", { json: fields() });
      document.getElementById("rule-test").innerHTML = r.error ? `<span class="over">${esc(r.error)}</span>` :
        `Esta regra pegaria <b>${r.count}</b> lançamento(s)${r.count ? ":" : "."}${r.sample.length ? `<ul>${r.sample.slice(0, 8).map((t) => `<li>${dateBR(t.date)} · ${esc(t.description)} · ${brl(t.amount)}</li>`).join("")}</ul>` : ""}`;
    } catch (e) { fail(e); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const d = fields();
    try {
      if (d.id) await api(`/api/rules/${d.id}`, { method: "PUT", json: d }); else await api("/api/rules", { json: d });
      toast("Regra salva. Use “Reaplicar regras” para atualizar os lançamentos antigos."); router();
    } catch (err) { fail(err); }
  };
  const byId = Object.fromEntries(rules.map((r) => [r.id, r]));
  main.querySelectorAll("tr[data-rid]").forEach((tr) => {
    const r = byId[tr.dataset.rid];
    tr.querySelector("[data-edit]").onclick = () => {
      Object.entries(r).forEach(([k, v]) => { if (form.elements[k]) form.elements[k].value = v ?? ""; });
      document.getElementById("rule-title").textContent = "Editar regra";
      document.getElementById("cancel-edit").classList.remove("hidden");
      window.scrollTo({ top: 0 });
    };
    tr.querySelector("[data-del]").onclick = async () => { if (!confirm("Apagar esta regra?")) return; await api(`/api/rules/${r.id}`, { method: "DELETE" }).catch(fail); router(); };
    tr.querySelector("[data-active]").onchange = async (e) => { await api(`/api/rules/${r.id}`, { method: "PUT", json: { ...r, active: e.target.checked ? 1 : 0 } }).catch(fail); toast(e.target.checked ? "Regra ativada." : "Regra desativada."); };
  });
  document.getElementById("cancel-edit").onclick = () => router();
  document.getElementById("reapply").onclick = async () => {
    try { const r = await api("/api/rules/reapply", { json: {} }); toast(`${r.changed} lançamento(s) mudaram de categoria.`); refreshMeta(); } catch (e) { fail(e); }
  };
};

// ------------------------------------------------------------------ duplicatas
routes.duplicatas = async () => {
  const pairs = await api("/api/duplicates");
  const side = (t) => `<div><b>${brl(t.amount)}</b> · ${dateBR(t.date)}<div class="small">${esc(t.description)}</div><div class="small muted">${esc(t.account || "sem conta")} · #${t.id}</div></div>`;
  main.innerHTML = frame("Duplicatas", `<a class="btn ghost" href="#/mais">Voltar</a>`, "Mesmo valor, até 3 dias de diferença, descrição parecida e vindos de arquivos diferentes (ou lançados à mão).") +
    (pairs.length ? pairs.map((p) => `<section class="block" data-a="${p.a.id}" data-b="${p.b.id}">
      <div class="grid-2" style="margin:0 0 12px">${side(p.a)}${side(p.b)}</div>
      <div class="row"><span class="pill">${p.kind === "exact" ? "idênticos" : `semelhança ${pct(p.similarity)}`}</span><span style="flex:1"></span>
        <button class="danger" data-del="${p.a.id}">Apagar o primeiro</button><button class="danger" data-del="${p.b.id}">Apagar o segundo</button><button class="ghost" data-keep>Não é duplicata</button></div></section>`).join("")
      : `<div class="block empty"><p>Nenhuma duplicata suspeita.</p></div>`);
  main.querySelectorAll("[data-del]").forEach((b) => (b.onclick = async () => { await api(`/api/transactions/${b.dataset.del}`, { method: "DELETE" }).catch(fail); toast("Lançamento apagado."); router(); }));
  main.querySelectorAll("[data-keep]").forEach((b) => (b.onclick = async () => {
    const s = b.closest("section");
    await api("/api/duplicates/dismiss", { json: { a: +s.dataset.a, b: +s.dataset.b } }).catch(fail); s.remove(); toast("Marcado como não duplicata.");
  }));
};

// ------------------------------------------------------------------ relatórios, backup e configuração
routes.relatorios = async () => {
  const ms = S.meta.months;
  const sel = (name, v) => `<select name="${name}">${ms.map((m) => `<option value="${m}" ${m === v ? "selected" : ""}>${monthLabel(m)}</option>`).join("")}</select>`;
  let persisted = null;
  try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { /* sem suporte */ }
  main.innerHTML = frame("Relatórios e backup", `<a class="btn ghost" href="#/mais">Voltar</a>`) +
    (ms.length ? `<section class="block"><h2 style="margin-bottom:12px">Exportar relatório</h2>
      <form class="row" id="period"><label>De${sel("start", ms[Math.max(0, ms.length - 12)])}</label><label>Até${sel("end", ms[ms.length - 1])}</label></form>
      <div class="row" style="margin-top:14px"><button data-fmt="pdf">PDF</button><button class="ghost" data-fmt="xlsx">Excel</button><button class="ghost" data-fmt="csv">CSV</button></div>
      <p class="small muted" style="margin-top:12px">O arquivo é gerado no próprio aparelho. No iPhone, escolha “Salvar em Arquivos” ou o app para onde quer mandar.</p></section>`
      : `<div class="block empty"><p>Importe lançamentos para gerar relatórios.</p></div>`) +
    `<section class="block"><h2 style="margin-bottom:8px">Backup dos dados</h2>
      <p>Os dados ficam no armazenamento deste app. <b>Se você apagar o app da tela inicial ou limpar os dados do Safari, eles vão junto.</b> Faça uma cópia de vez em quando e guarde em Arquivos ou no Drive.</p>
      ${persisted === false ? `<p class="small notice">O iPhone ainda não marcou este armazenamento como permanente. Abrir o app pela tela inicial com frequência e manter backups resolve.</p>` : ""}
      <div class="row"><button class="ghost" id="backup">Salvar cópia dos dados</button><label class="btn ghost">Restaurar de uma cópia<input type="file" id="restore" accept=".db,.sqlite,application/octet-stream,application/x-sqlite3" class="hidden"></label></div>
      <p class="small muted" style="margin-top:8px">A cópia (.db) também abre no Finanças Local para computador, e vice-versa.</p></section>
    <section class="block"><h2 style="margin-bottom:8px">Configuração pessoal</h2>
      <p>Categorias, orçamentos e regras podem ser salvos num arquivo e carregados em outro aparelho. Use para trazer suas regras pessoais sem colocá-las no código do app.</p>
      <div class="row"><label class="btn ghost">Carregar configuração<input type="file" id="cfg-in" accept=".json,application/json" class="hidden"></label><button class="ghost" id="cfg-out">Salvar configuração atual</button></div></section>`;
  main.querySelectorAll("[data-fmt]").forEach((b) => (b.onclick = async () => {
    const d = new FormData(document.getElementById("period"));
    if (d.get("start") > d.get("end")) return toast("O mês inicial precisa vir antes do final.", true);
    b.disabled = true;
    try { await download(`/api/export/${b.dataset.fmt}?start=${d.get("start")}&end=${d.get("end")}`); } catch (e) { fail(e); } finally { b.disabled = false; }
  }));
  document.getElementById("backup").onclick = () => download("/api/backup").catch(fail);
  document.getElementById("cfg-out").onclick = () => download("/api/config").catch(fail);
  document.getElementById("cfg-in").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const cfg = JSON.parse(await f.text());
      const r = await api("/api/config", { json: { config: cfg } });
      await api("/api/rules/reapply", { json: {} });
      toast(`Configuração carregada: ${r.categories} categoria(s), ${r.rules} regra(s) novas. Regras reaplicadas.`);
      router();
    } catch (err) { fail(new Error("Não consegui ler esse arquivo de configuração: " + err.message)); }
  };
  document.getElementById("restore").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (!confirm("Substituir TODOS os dados deste aparelho pelos da cópia escolhida?")) return;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const probe = new S.libs.SQL.Database(bytes);
      probe.exec("SELECT COUNT(*) FROM transactions; SELECT COUNT(*) FROM categories;");
      probe.close();
      await Engine.init(S.libs, bytes);
      await persist();
      toast("Dados restaurados."); S.month = null; location.hash = "#/";
    } catch (err) { fail(new Error("Esse arquivo não é uma cópia válida do Finanças Local.")); }
  };
};

// ------------------------------------------------------------------ modo demonstração
async function switchMode(mode) {
  try {
    await saving;
    S.mode = mode;
    await idb.set("mode", mode);
    let bytes = await idb.get(dbKey());
    if (mode === "demo") bytes = null;     // a demonstração sempre recomeça do zero
    await Engine.init(S.libs, bytes || null);
    if (mode === "demo") {
      const get = async (n) => ({ name: n, bytes: new Uint8Array(await (await fetch(n)).arrayBuffer()) });
      await Engine.loadDemo({ csv: await get("EXEMPLO_FICTICIO_conta_corrente.csv"), xlsx: await get("EXEMPLO_FICTICIO_cartao.xlsx"), pdf: await get("EXEMPLO_FICTICIO_extrato_outro_banco.pdf") });
    }
    await persist();
    S.month = null;
    toast(mode === "demo" ? "Demonstração aberta: dados fictícios." : "De volta aos seus dados.");
    if (location.hash === "#/" || location.hash === "") router(); else location.hash = "#/";
  } catch (e) { fail(e); }
}

// ------------------------------------------------------------------ inicialização
async function loadLibs() {
  const SQL = await initSqlJs({ locateFile: (f) => f });
  const pdfjs = await import("./pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";
  if (window.jspdf && !window.jspdf.jsPDF.API.autoTable && window.applyPlugin) window.applyPlugin(window.jspdf.jsPDF);
  return { SQL, pdfjs, fflate: window.fflate, jsPDF: window.jspdf };
}

async function boot() {
  try {
    S.libs = await loadLibs();
    S.mode = (await idb.get("mode")) || "main";
    const bytes = await idb.get(dbKey());
    await Engine.init(S.libs, bytes || null);
    if (!bytes) await persist();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    document.getElementById("boot").remove();
    document.getElementById("app").classList.remove("hidden");
    router();
  } catch (e) {
    document.getElementById("boot").innerHTML = `<div><h2>Não consegui abrir o app</h2><p>${esc(e.message)}</p><p class="muted">Atualize o iOS/Safari e tente de novo.</p></div>`;
  }
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") persist(); });
boot();
