/* Finanças Local — motor que roda dentro do aparelho.
 * Banco SQLite (sql.js/WebAssembly), leitores de PDF/CSV/Excel, regras, duplicatas, análises e relatórios.
 * Nenhuma função aqui faz conexão de rede. */
(function (root) {
  "use strict";

  const L = {};            // bibliotecas injetadas: SQL, pdfjs, fflate, jsPDF
  let db = null;

  // ======================================================================= utilidades
  const r2 = (x) => Math.round((x + (x >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
  const r4 = (x) => Math.round(x * 10000) / 10000;
  const stripAccents = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "");
  const fold = (s) => stripAccents(s).replace(/\s+/g, " ").trim().toUpperCase();
  const pad = (n) => String(n).padStart(2, "0");
  const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  function validDate(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  const dayNum = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
  const isoFromDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
  const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const todayIso = () => { const d = new Date(); return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
  const nowStr = () => { const d = new Date(); return `${isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

  function rows(sql, params = []) {
    const st = db.prepare(sql);
    st.bind(params.map((v) => (v === undefined ? null : v)));
    const out = [];
    while (st.step()) out.push(st.getAsObject());
    st.free();
    return out;
  }
  const one = (sql, params) => rows(sql, params)[0] || null;
  const scalar = (sql, params) => { const r = one(sql, params); return r ? Object.values(r)[0] : null; };
  function run(sql, params = []) {
    db.run(sql, params.map((v) => (v === undefined ? null : v)));
    return { changes: db.getRowsModified(), id: scalar("SELECT last_insert_rowid()") };
  }

  // ======================================================================= esquema (igual ao app de computador)
  const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'checking');
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'expense', color TEXT NOT NULL DEFAULT '#6B7A90', monthly_budget REAL);
CREATE TABLE IF NOT EXISTS budgets (category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE, month TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY (category_id, month));
CREATE TABLE IF NOT EXISTS rules (id INTEGER PRIMARY KEY, pattern TEXT NOT NULL, match_type TEXT NOT NULL DEFAULT 'contains', category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE, direction TEXT NOT NULL DEFAULT 'any', min_amount REAL, max_amount REAL, priority INTEGER NOT NULL DEFAULT 100, active INTEGER NOT NULL DEFAULT 1, note TEXT);
CREATE TABLE IF NOT EXISTS import_batches (id INTEGER PRIMARY KEY, filename TEXT NOT NULL, file_type TEXT NOT NULL, parser TEXT NOT NULL, account_id INTEGER REFERENCES accounts(id), confidence REAL NOT NULL DEFAULT 1.0, warnings TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE TABLE IF NOT EXISTS staged (id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE, date TEXT, description TEXT NOT NULL, amount REAL, category_id INTEGER REFERENCES categories(id), confidence REAL NOT NULL DEFAULT 1.0, issues TEXT NOT NULL DEFAULT '[]', include INTEGER NOT NULL DEFAULT 1, duplicate_of INTEGER, raw TEXT);
CREATE TABLE IF NOT EXISTS transactions (id INTEGER PRIMARY KEY, date TEXT NOT NULL, description TEXT NOT NULL, amount REAL NOT NULL, category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL, account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL, notes TEXT, source TEXT NOT NULL DEFAULT 'manual', batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL, category_locked INTEGER NOT NULL DEFAULT 0, fingerprint TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')));
CREATE INDEX IF NOT EXISTS ix_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS ix_tx_fp ON transactions(fingerprint);
CREATE TABLE IF NOT EXISTS dismissed_duplicates (a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);`;

  // Categorias e regras genéricas. As pessoais entram por um arquivo de configuração (Mais → Configuração pessoal).
  const CATEGORIES = [
    ["Mercado", "expense", "#1C4F9C"], ["Delivery", "expense", "#D9A441"], ["Restaurantes e cafés", "expense", "#B7862C"],
    ["Padaria", "expense", "#E3C27A"], ["Bebidas e adega", "expense", "#8C6A2A"], ["Compras online", "expense", "#5B7FBF"],
    ["Roupas e acessórios", "expense", "#9A5B8C"], ["Viagens", "expense", "#2F8F9D"], ["Pets", "expense", "#6E9E4E"],
    ["Saúde e farmácia", "expense", "#3E7D5A"], ["Atividade física e cursos", "expense", "#4F9A7B"], ["Assinaturas e apps", "expense", "#3A3F8F"],
    ["Carro", "expense", "#56606F"], ["Celular e internet", "expense", "#7A8AA6"], ["Beleza e cuidados", "expense", "#D7A6C0"],
    ["Lazer", "expense", "#E08A3C"], ["Casa e manutenção", "expense", "#8A7F70"], ["Uber e transporte", "expense", "#3D5875"],
    ["Filhos e família", "expense", "#E5B94E"], ["Educação", "expense", "#A8893C"], ["Serviços domésticos", "expense", "#25507A"],
    ["Energia elétrica", "expense", "#F0C419"], ["Pix para pessoas", "expense", "#7F8C99"], ["Taxas e anuidades", "expense", "#A33B2E"],
    ["Compras grandes", "expense", "#4C4C6B"], ["Outros", "expense", "#9AA5B1"], ["A classificar (saída)", "expense", "#C3CAD3"],
    ["Salário", "income", "#2E7D4F"], ["Reembolsos e devoluções", "income", "#5FA37A"], ["Outras entradas", "income", "#86BFA0"],
    ["A classificar (entrada)", "income", "#B9D8C6"], ["Pagamento de fatura", "transfer", "#B0B7C3"], ["Transferência entre contas", "transfer", "#CDD2DA"],
  ];
  const ACCOUNTS = [["Conta corrente", "checking"], ["Cartão de crédito", "credit"]];
  const RULES = [
    ["PGTO DEBITO CONTA", "contains", "Pagamento de fatura", "any"],
    ["Pagto cartão crédito", "contains", "Pagamento de fatura", "any"],
    ["Pagto cartao credito", "contains", "Pagamento de fatura", "any"],
    ["Pagamento de fatura", "contains", "Pagamento de fatura", "any"],
    ["Recebimento de Proventos", "contains", "Salário", "in"],
    ["Pix - Recebido", "contains", "Reembolsos e devoluções", "in"],
    ["ANUIDADE", "contains", "Taxas e anuidades", "any"],
    ["DESC AUTOMATICO ANUD", "contains", "Taxas e anuidades", "any"],
    ["PROTECAO OURO", "contains", "Taxas e anuidades", "any"],
    ["Tarifa", "contains", "Taxas e anuidades", "out"],
    ["IOF", "contains", "Taxas e anuidades", "out"],
    ["Pagamento de Impostos", "contains", "Taxas e anuidades", "out"],
    ["APPLE\\.COM|APPLE COM", "regex", "Assinaturas e apps", "any"],
    ["NETFLIX|SPOTIFY|MICROSOFT|ANTHROPIC|CANVA|ELEVENLABS|GOOGLE|DISNEY|HBO|DEEZER|YOUTUBE|IFOOD CLUB|MELIMAIS|Amazon Digital|PRIME VIDEO", "regex", "Assinaturas e apps", "any"],
    ["^IFD\\*|IFOOD|99FOOD|RAPPI|ZE DELIVERY|JIM\\.COM", "regex", "Delivery", "any"],
    ["PAO DE ACUCAR|CARREFOUR|SHOPPER|SUPERMERC|ATACAD|ASSAI|SAMS CLUB|HORTIFRUTI|CARNES|ACOUGUE", "regex", "Mercado", "any"],
    ["PANIF|PADARIA", "regex", "Padaria", "any"],
    ["ADEGA|EMPORIO DO VINHO|WINE", "regex", "Bebidas e adega", "any"],
    ["COCO BAMBU|OUTBACK|SPOLETO|MC ?DONALDS|ARCOS DOURADOS|CAFE|RESTAURANTE|PIZZ|BURGER", "regex", "Restaurantes e cafés", "any"],
    ["UBER|99 ?POP|99APP", "regex", "Uber e transporte", "any"],
    ["POSTO|COMBUST|ESTACION|PARKING|DETRAN|SEM PARAR|CONECTCAR|VELOE", "regex", "Carro", "any"],
    ["AZUL LINHAS|LATAM|GOL LINHAS|HOTEIS|HOTEL|BOOKING|AIRBNB|DECOLAR", "regex", "Viagens", "any"],
    ["DROG|RAIA|FARMA|PAGUE MENOS", "regex", "Saúde e farmácia", "any"],
    ["PETZ|PETLOVE|COBASI|PET ?SHOP|VETERIN", "regex", "Pets", "any"],
    ["MERCADOLIVRE|MERCADO LIVRE|SHOPEE|SHPP|AMAZON|TIKTOK|AMERICANAS|MAGALU|SHEIN|ALIEXPRESS", "regex", "Compras online", "any"],
    ["RENNER|C&A|CEA PAY|ZARA|RIACHUELO|HERING|LINGERIE", "regex", "Roupas e acessórios", "any"],
    ["SEPHORA|BOTICARI|GRANADO|NATURA|ESCOVA|BARBEARIA", "regex", "Beleza e cuidados", "any"],
    ["SMARTFIT|SMART FIT|ACADEMIA|BODYTECH", "regex", "Atividade física e cursos", "any"],
    ["RI HAPPY|BRINQUED|PBKIDS", "regex", "Filhos e família", "any"],
    ["NEOENERGIA|ENERGIA EL|CONTA LUZ|\\bCEB\\b|ENEL|CEMIG|COPEL|CPFL|EQUATORIAL", "regex", "Energia elétrica", "any"],
    ["VIVO|CLARO|TIM CELULAR|OI FIBRA", "regex", "Celular e internet", "any"],
    ["CINEMARK|INGRESSO|BOWLING|TEATRO|TICKETMASTER", "regex", "Lazer", "any"],
    ["LEROY|TELHA NORTE|CHAVEIRO|CONSTRU", "regex", "Casa e manutenção", "any"],
    ["Pix - Enviado", "contains", "Pix para pessoas", "out"],
  ];

  function seed() {
    if (scalar("SELECT COUNT(*) FROM categories")) return;
    for (const [n, k, c] of CATEGORIES) run("INSERT INTO categories(name, kind, color) VALUES (?,?,?)", [n, k, c]);
    for (const [n, k] of ACCOUNTS) run("INSERT INTO accounts(name, kind) VALUES (?,?)", [n, k]);
    const cat = Object.fromEntries(rows("SELECT id, name FROM categories").map((r) => [r.name, r.id]));
    RULES.forEach(([p, t, c, d], i) => {
      const prio = p === "Pix - Enviado" || p === "Pix - Recebido" ? 900 : 100 + i;
      run("INSERT INTO rules(pattern, match_type, category_id, direction, priority) VALUES (?,?,?,?,?)", [p, t, cat[c], d, prio]);
    });
  }

  // ======================================================================= regras
  function compileRegex(p) { try { return new RegExp(stripAccents(p), "i"); } catch (e) { return null; } }
  function makeEngine() {
    const rs = rows("SELECT * FROM rules WHERE active = 1 ORDER BY priority, id").map((r) => ({ ...r, _pat: fold(r.pattern), _re: r.match_type === "regex" ? compileRegex(r.pattern) : null }));
    const fbOut = scalar("SELECT id FROM categories WHERE name='A classificar (saída)'");
    const fbIn = scalar("SELECT id FROM categories WHERE name='A classificar (entrada)'");
    function matches(r, desc, amount) {
      const d = fold(desc);
      if (amount !== null && amount !== undefined) {
        if (r.direction === "in" && amount < 0) return false;
        if (r.direction === "out" && amount > 0) return false;
        const a = Math.abs(amount);
        if (r.min_amount !== null && r.min_amount !== undefined && a < r.min_amount) return false;
        if (r.max_amount !== null && r.max_amount !== undefined && a > r.max_amount) return false;
      }
      switch (r.match_type) {
        case "contains": return d.includes(r._pat);
        case "starts": return d.startsWith(r._pat);
        case "exact": return d === r._pat;
        case "regex": return !!(r._re && r._re.test(stripAccents(desc)));
        default: return false;
      }
    }
    function categorize(desc, amount) {
      for (const r of rs) if (matches(r, desc, amount)) return [r.category_id, r.id];
      return [amount !== null && amount > 0 ? fbIn : fbOut, null];
    }
    return { rules: rs, matches, categorize, fbIn, fbOut };
  }
  function reapply(onlyUncat = false) {
    const e = makeEngine();
    let n = 0;
    for (const t of rows("SELECT id, description, amount, category_id FROM transactions WHERE category_locked = 0")) {
      if (onlyUncat && t.category_id !== e.fbIn && t.category_id !== e.fbOut && t.category_id !== null) continue;
      const [c] = e.categorize(t.description, t.amount);
      if (c !== t.category_id) { run("UPDATE transactions SET category_id=? WHERE id=?", [c, t.id]); n++; }
    }
    return n;
  }
  function testRule(rule, limit = 50) {
    const e = makeEngine();
    const r = { direction: "any", min_amount: null, max_amount: null, ...rule, _pat: fold(rule.pattern) };
    if (r.match_type === "regex") {
      try { r._re = new RegExp(stripAccents(rule.pattern), "i"); } catch (err) { return { error: `Expressão regular inválida: ${err.message}`, count: 0, sample: [] }; }
    }
    const hits = rows("SELECT id, date, description, amount FROM transactions ORDER BY date DESC").filter((t) => e.matches(r, t.description, t.amount));
    return { count: hits.length, sample: hits.slice(0, limit) };
  }

  // ======================================================================= leitura de números e datas
  function parseNumber(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "number") return v;
    let s = String(v).trim();
    if (!s) return null;
    let neg = false;
    if (s.startsWith("(") && s.endsWith(")")) { neg = true; s = s.slice(1, -1); }
    s = s.replace(/R\$/g, "").replace(/[  ]/g, "");
    if (s.endsWith("-")) { neg = true; s = s.slice(0, -1); }
    if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
    if (s.startsWith("+")) s = s.slice(1);
    if (!/^[\d.,]+$/.test(s)) return null;
    if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    else if (s.includes(",")) s = /,\d{1,2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
    else if ((s.match(/\./g) || []).length > 1 || (/\.\d{3}$/.test(s) && s.length > 4)) s = s.replace(/\./g, "");
    const n = parseFloat(s);
    if (isNaN(n)) return null;
    return neg ? -n : n;
  }
  function parseDate(v, defaultYear) {
    if (v === null || v === undefined || v === "") return [null, ["data ausente"]];
    if (v instanceof Date) return [isoOf(v.getFullYear(), v.getMonth() + 1, v.getDate()), []];
    const s = String(v).trim().split(" ")[0];
    let m;
    if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/))) {
      let y = +m[3]; if (y < 100) y += 2000;
      if (validDate(y, +m[2], +m[1])) return [isoOf(y, +m[2], +m[1]), []];
      if (validDate(y, +m[1], +m[2])) return [isoOf(y, +m[1], +m[2]), ["data em formato mês/dia — confira"]];
    }
    if ((m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)) && validDate(+m[1], +m[2], +m[3])) return [isoOf(+m[1], +m[2], +m[3]), []];
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})$/)) && defaultYear && validDate(defaultYear, +m[2], +m[1])) return [isoOf(defaultYear, +m[2], +m[1]), ["ano presumido"]];
    if (/^\d{5}(\.\d+)?$/.test(s)) return [isoFromDay(Math.floor(+s) - 25569), []];
    return [null, [`data não reconhecida: ${s}`]];
  }
  const cleanDesc = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const tx = (date, description, amount, confidence = 1, issues = [], raw = null) =>
    ({ date, description: cleanDesc(description) || "(sem descrição)", amount: amount === null ? null : r2(amount), confidence, issues: [...issues], raw });

  // ======================================================================= PDF → texto em linhas
  async function pdfText(bytes) {
    const doc = await L.pdfjs.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const items = tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || 8 }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const ln = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, it.h * 0.35));
        if (ln) ln.items.push(it); else lines.push({ y: it.y, items: [it] });
      }
      lines.sort((a, b) => b.y - a.y);
      for (const l of lines) {
        l.items.sort((a, b) => a.x - b.x);
        let s = "", end = null;
        for (const it of l.items) {
          if (end !== null) { const gap = it.x - end, cw = it.h * 0.5; s += gap > cw * 2 ? "   " : gap > cw * 0.25 ? " " : ""; }
          s += it.s; end = it.x + it.w;
        }
        out.push(s);
      }
    }
    await doc.destroy();
    return out.join("\n");
  }

  // ======================================================================= Banco do Brasil
  const isBBStatement = (t) => t.includes("Extrato de Conta Corrente") && t.includes("Saldo Anterior");
  const isBBCard = (t) => { const f = t.replace(/\s+/g, " "); return f.includes("Total da Fatura") && /OUROCARD/i.test(f); };
  const EXT_LINE = /^\s*(\d{2}\/\d{2}\/\d{4})\s+(.*?)\s+([\d.]+,\d{2})\s*\(([+-])\)\s*$/;
  const NOISE = /Extrato de Conta|Cliente:|Período:|Lançamentos|Dia\s+Lote|^\s*Página|Informações Adicionais|Taxa Limite|Tributos|Custo Efetivo|Data Venc|Juros|Despesas|^\s*\(\*\)/;

  function parseBBStatement(text) {
    const lines = text.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim() && !NOISE.test(l));
    const idx = lines.map((l, i) => (EXT_LINE.test(l) ? i : -1)).filter((i) => i >= 0);
    const out = [];
    let opening = null, closing = null;
    idx.forEach((i, k) => {
      const [, d, middle, val, sign] = lines[i].match(EXT_LINE);
      const value = parseNumber(val) * (sign === "+" ? 1 : -1);
      if (middle.includes("Saldo Anterior")) { opening = value; return; }
      if (/Saldo do dia|S A L D O|SALDO/.test(middle)) { closing = value; return; }
      const kind = i > 0 && !EXT_LINE.test(lines[i - 1]) ? lines[i - 1].trim() : "";
      const nxt = k + 1 < idx.length ? idx[k + 1] : lines.length;
      let end = nxt;
      if (nxt < lines.length && !/Saldo|SALDO/.test(lines[nxt])) end = nxt - 1;
      const parts = [middle.replace(/^\d+\s+\d*\s*/, "").trim()];
      for (let j = i + 1; j < end; j++) parts.push(lines[j].trim());
      let detail = parts.filter(Boolean).join(" ").replace(/^\d{2}\/\d{2} \d{2}:\d{2}\s+/, "");
      const desc = kind && detail ? `${kind} — ${detail}` : kind || detail;
      out.push(tx(`${d.slice(6)}-${d.slice(3, 5)}-${d.slice(0, 2)}`, desc, value, 1, [], lines[i].trim()));
    });
    const warnings = [];
    let conf = 1;
    if (opening !== null && closing !== null) {
      const diff = r2(opening + out.reduce((a, t) => a + t.amount, 0) - closing);
      if (Math.abs(diff) > 0.01) {
        conf = 0.6;
        warnings.push(`A soma dos lançamentos não fecha com o saldo final (diferença de R$ ${diff.toFixed(2)}). Revise linha a linha.`);
        out.forEach((t) => (t.confidence = 0.6));
      } else warnings.push("Conferido: saldo anterior + lançamentos = saldo final.");
    } else { conf = 0.7; warnings.push("Não encontrei saldo anterior/final para conferir a soma."); }
    return { parser: "Banco do Brasil — extrato", account_kind: "checking", transactions: out, warnings, confidence: conf };
  }

  const SECTION_HINTS = { "Restaurantes": "Restaurantes e cafés", "Supermercados": "Mercado", "Saúde": "Saúde e farmácia", "Vestuário": "Roupas e acessórios", "Transporte": "Uber e transporte", "Viagens": "Viagens", "Lazer": "Lazer", "Educação": "Atividade física e cursos" };
  const OTHER_SECTIONS = ["Serviços", "Outros lançamentos", "Compras parceladas", "Pagamentos/Créditos"];
  const CARD_LINE = /^\s*(\d{2})\/(\d{2})\s+(.+?)\s+(?:[A-Z]{2}\s+)?R\$\s*(-?[\d.]+,\d{2})\s*$/;

  function parseBBCard(text) {
    const flat = text.replace(/[ \t]+/g, " ");
    const closed = flat.match(/Fatura fechada em\s+(\d{2})\/(\d{2})\/(\d{4})/);
    const due = flat.match(/Vencimento\s+(\d{2})\/(\d{2})\/(\d{4})/) || flat.match(/(\d{2})\/(\d{2})\/(\d{4})/);
    const total = flat.match(/Total da Fatura\s+R\$\s*([\d.]+,\d{2})/);
    const prev = flat.match(/SALDO FATURA ANTERIOR\s+(?:[A-Z]{2}\s+)?R\$\s*(-?[\d.]+,\d{2})/);
    const refM = closed || due;
    const ref = refM ? { y: +refM[3], m: +refM[2], d: +refM[1] } : null;
    const warnings = [], out = [];
    let started = false, section = null;
    for (const line of text.split("\n")) {
      const s = line.replace(/\s+/g, " ").trim();
      if (s.startsWith("Lançamentos nesta fatura")) { started = true; continue; }
      if (!started) continue;
      if (s.startsWith("Total da Fatura")) { started = false; continue; }
      if (SECTION_HINTS[s] || OTHER_SECTIONS.includes(s)) { section = s; continue; }
      const m = line.match(CARD_LINE);
      if (!m) continue;
      let [, dd, mm, desc, val] = m;
      desc = desc.trim().replace(/\s+BR$/, "");
      if (desc.toUpperCase().startsWith("SALDO FATURA ANTERIOR")) continue;
      const value = -parseNumber(val);
      let issues = [], iso = null;
      const parc = desc.match(/PARC (\d+)\/(\d+)/);
      if (!ref) issues = ["data da fatura não encontrada"];
      else if (parc && +parc[1] > 1) { iso = isoOf(ref.y, ref.m, ref.d); desc = `${desc} (compra original em ${dd}/${mm})`; }
      else {
        const y = (+mm < ref.m || (+mm === ref.m && +dd <= ref.d)) ? ref.y : ref.y - 1;
        if (validDate(y, +mm, +dd)) iso = isoOf(y, +mm, +dd); else issues = ["data inválida"];
      }
      const t = tx(iso, desc, value, iso ? 1 : 0.4, issues, s);
      t.hint = SECTION_HINTS[section] || null;
      out.push(t);
    }
    let conf = 1;
    if (total) {
      const tot = parseNumber(total[1]), prv = prev ? parseNumber(prev[1]) : 0;
      const diff = r2(prv + out.reduce((a, t) => a - t.amount, 0) - tot);
      if (Math.abs(diff) > 0.01) {
        conf = 0.6;
        warnings.push(`A soma dos lançamentos não fecha com o total da fatura (diferença de R$ ${diff.toFixed(2)}). Revise.`);
        out.forEach((t) => (t.confidence = Math.min(t.confidence, 0.6)));
      } else warnings.push("Conferido: saldo anterior + lançamentos = total da fatura.");
    } else { conf = 0.7; warnings.push("Não encontrei o total da fatura para conferir a soma."); }
    warnings.push("Compras à vista usam a data da compra; parcelas a partir da 2ª usam a data de fechamento da fatura.");
    return { parser: "Banco do Brasil — fatura do cartão", account_kind: "credit", transactions: out, warnings, confidence: conf };
  }

  // ======================================================================= PDF genérico
  const GEN_LINE = /^\s*(\d{2}\/\d{2}(?:\/\d{2,4})?)\s+(.+?)\s+((?:R\$\s*)?[-+]?\(?[\d.]*\d,\d{2}\)?)\s*(\(?[+-]\)?|[DC]\b|-)?\s*(?:(?:R\$\s*)?-?[\d.]*\d,\d{2}\s*(?:\(?[+-]\)?|[DC])?)?\s*$/;
  const GEN_SKIP = /SALDO|S A L D O|TOTAL|SUBTOTAL|LIMITE|RESUMO/i;
  const CREDIT_WORDS = /RECEBID|CR[EÉ]DITO|DEP[OÓ]SITO|SAL[AÁ]RIO|PROVENTO|ESTORNO|DEVOLU|REEMBOLSO|TED RECEB|PIX REC/i;

  function parseGenericText(text) {
    const years = {};
    (text.match(/\b(20\d{2})\b/g) || []).forEach((y) => (years[y] = (years[y] || 0) + 1));
    const dy = Object.keys(years).sort((a, b) => years[b] - years[a])[0];
    const defaultYear = dy ? +dy : null;
    const out = [];
    let skipped = 0;
    for (const line of text.split("\n")) {
      const m = line.match(GEN_LINE);
      if (!m) continue;
      const desc = m[2];
      if (GEN_SKIP.test(desc)) { skipped++; continue; }
      let issues = [], conf = 0.75;
      const [iso, w] = parseDate(m[1], defaultYear);
      issues = issues.concat(w);
      let value = parseNumber(m[3]);
      if (value === null) continue;
      const flag = (m[4] || "").replace(/[() ]/g, "");
      if (flag === "-" || flag === "D" || value < 0) value = -Math.abs(value);
      else if (flag === "+" || flag === "C") value = Math.abs(value);
      else if (CREDIT_WORDS.test(desc)) { value = Math.abs(value); issues.push("sinal presumido pela descrição (entrada)"); }
      else { value = -Math.abs(value); issues.push("sinal presumido (saída)"); }
      if (issues.includes("ano presumido")) conf -= 0.1;
      if (issues.some((i) => i.startsWith("sinal presumido"))) conf -= 0.2;
      if (desc.trim().length < 4) { issues.push("descrição muito curta"); conf -= 0.2; }
      if (!iso) conf -= 0.3;
      out.push(tx(iso, desc, value, r2(Math.max(conf, 0.1)), issues, line.trim()));
    }
    const warnings = ["Formato de PDF não reconhecido como de um banco conhecido: usei leitura genérica por linha.",
      "Confira datas, valores e se cada lançamento é entrada ou saída antes de aprovar."];
    if (skipped) warnings.push(`${skipped} linha(s) de saldo ou total foram ignoradas.`);
    if (!out.length) warnings.push("Nenhum lançamento encontrado. Se o PDF for uma imagem escaneada, exporte o extrato em CSV ou Excel no site do banco.");
    const conf = out.length ? r2(out.reduce((a, t) => a + t.confidence, 0) / out.length) : 0;
    return { parser: "PDF genérico (leitura por linha)", account_kind: null, transactions: out, warnings, confidence: Math.min(conf, 0.75) };
  }

  // ======================================================================= CSV e Excel
  const KEYS = {
    date: ["data", "date", "dt", "data lancamento", "data da compra", "data mov", "posted", "transaction date"],
    description: ["descricao", "historico", "description", "memo", "lancamento", "estabelecimento", "detalhe", "titulo", "payee", "nome"],
    amount: ["valor", "amount", "valor (r$)", "valor r$", "montante", "quantia", "value"],
    debit: ["debito", "saida", "debit", "withdrawal", "valor debito"],
    credit: ["credito", "entrada", "credit", "deposit", "valor credito"],
    type: ["tipo", "d/c", "dc", "natureza", "type"],
  };
  const norm = (s) => stripAccents(s === null || s === undefined ? "" : String(s)).toLowerCase().trim().replace(/\s+/g, " ");
  function guessColumns(header) {
    const found = {}, names = header.map(norm);
    for (const [key, words] of Object.entries(KEYS)) {
      for (let i = 0; i < names.length; i++) {
        if (Object.values(found).includes(i)) continue;
        if (words.includes(names[i]) || words.some((w) => names[i].startsWith(w))) { found[key] = i; break; }
      }
    }
    return found;
  }
  function headerRow(rs) {
    for (let i = 0; i < Math.min(rs.length, 30); i++) {
      const c = guessColumns(rs[i]);
      if ("date" in c && ("amount" in c || "debit" in c || "credit" in c)) return i;
    }
    return null;
  }
  function decodeText(bytes) {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, ""); }
    catch (e) { return new TextDecoder("windows-1252").decode(bytes); }
  }
  function csvRows(bytes) {
    const text = decodeText(bytes);
    const sample = text.slice(0, 5000).split(/\r?\n/).slice(0, 10);
    let best = ",", bestScore = -1;
    for (const d of [";", ",", "\t", "|"]) {
      const counts = sample.filter((l) => l.trim()).map((l) => l.split(d).length - 1);
      const score = counts.length && counts[0] > 0 ? counts.filter((c) => c === counts[0]).length * 10 + counts[0] : -1;
      if (score > bestScore) { best = d; bestScore = score; }
    }
    const out = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === best) { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        if (row.some((c) => c.trim())) out.push(row);
        row = [];
      } else cell += ch;
    }
    row.push(cell);
    if (row.some((c) => c.trim())) out.push(row);
    return out;
  }

  // --- leitor mínimo de .xlsx (sem dependências além do descompactador)
  const xmlUnescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, "&");
  const colIndex = (ref) => { let n = 0; for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  function xlsxRows(bytes) {
    const files = L.fflate.unzipSync(bytes);
    const txt = (p) => (files[p] ? new TextDecoder().decode(files[p]) : "");
    const shared = [];
    for (const si of txt("xl/sharedStrings.xml").match(/<si>[\s\S]*?<\/si>/g) || []) {
      shared.push(xmlUnescape((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) => t.replace(/<t[^>]*>|<\/t>/g, "")).join("")));
    }
    const styles = txt("xl/styles.xml");
    const custom = {};
    for (const m of styles.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom[m[1]] = xmlUnescape(m[2]);
    const xfs = ((styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || "").match(/<xf [^>]*>/g) || [];
    const isDateStyle = xfs.map((x) => {
      const id = +((x.match(/numFmtId="(\d+)"/) || [])[1] || 0);
      if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47)) return true;
      const code = (custom[id] || "").replace(/"[^"]*"|\[[^\]]*\]/g, "").toLowerCase();
      return /[dy]/.test(code) || /m{1,4}.*[dy]|[dy].*m/.test(code);
    });
    const rels = txt("xl/_rels/workbook.xml.rels");
    const target = {};
    for (const m of rels.matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) target[m[1]] = m[2].replace(/^\/?(xl\/)?/, "xl/");
    for (const m of rels.matchAll(/<Relationship [^>]*Target="([^"]+)"[^>]*Id="([^"]+)"/g)) target[m[2]] = m[1].replace(/^\/?(xl\/)?/, "xl/");
    const sheets = [...txt("xl/workbook.xml").matchAll(/<sheet [^>]*r:id="([^"]+)"/g)].map((m) => target[m[1]]).filter(Boolean);
    let best = [];
    for (const path of sheets.length ? sheets : Object.keys(files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))) {
      const xml = txt(path);
      const out = [];
      for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const row = [];
        for (const cm of rm[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const attrs = cm[1], body = cm[2] || "";
          const ref = (attrs.match(/r="([A-Z]+\d+)"/) || [])[1];
          const t = (attrs.match(/t="([^"]+)"/) || [])[1];
          const s = +((attrs.match(/s="(\d+)"/) || [])[1] || 0);
          const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
          let val = null;
          if (t === "s") val = shared[+v];
          else if (t === "inlineStr") val = xmlUnescape((body.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || "");
          else if (t === "str") val = v !== undefined ? xmlUnescape(v) : null;
          else if (t === "b") val = v === "1";
          else if (v !== undefined) { val = +v; if (isDateStyle[s]) val = isoFromDay(Math.floor(val) - 25569); }
          const idx = ref ? colIndex(ref) : row.length;
          while (row.length < idx) row.push(null);
          row[idx] = val;
        }
        if (row.some((c) => c !== null && c !== "")) out.push(row);
      }
      if (headerRow(out) !== null) return out;
      if (out.length > best.length) best = out;
    }
    return best;
  }

  function parseRows(rs, mapping, source) {
    if (!rs.length) return { needs_mapping: true, headers: [], error: "Arquivo vazio." };
    let h, cols;
    if (mapping) {
      h = +(mapping.header_row || 0);
      cols = {};
      for (const [k, v] of Object.entries(mapping)) if (k !== "header_row" && v !== null && v !== "" && v !== -1) cols[k] = +v;
    } else {
      h = headerRow(rs);
      if (h === null) return { needs_mapping: true, headers: rs[0].map((c) => String(c ?? "")), preview: rs.slice(0, 6).map((r) => r.map((c) => String(c ?? ""))), error: "Não identifiquei as colunas automaticamente. Indique qual coluna é cada informação." };
      cols = guessColumns(rs[h]);
      if (!("description" in cols)) for (let i = 0; i < rs[h].length; i++) if (!Object.values(cols).includes(i)) { cols.description = i; break; }
    }
    const out = [], warnings = [];
    for (const r of rs.slice(h + 1)) {
      const cell = (k) => (cols[k] !== undefined && cols[k] < r.length ? r[cols[k]] : null);
      const rawDate = cell("date");
      if (rawDate === null || rawDate === "") continue;
      let [iso, issues] = parseDate(rawDate);
      const desc = String(cell("description") ?? "").trim();
      if (/saldo/i.test(desc) && !/pix|ted|doc/i.test(desc)) continue;
      let amount = null;
      if ("amount" in cols) {
        amount = parseNumber(cell("amount"));
        const t = norm(cell("type"));
        if (amount !== null && ["d", "debito", "debit", "saida"].includes(t)) amount = -Math.abs(amount);
        else if (amount !== null && ["c", "credito", "credit", "entrada"].includes(t)) amount = Math.abs(amount);
      } else {
        const deb = parseNumber(cell("debit")), cre = parseNumber(cell("credit"));
        if (deb) amount = -Math.abs(deb); else if (cre) amount = Math.abs(cre);
      }
      let conf = 0.95;
      if (amount === null) { issues.push("valor não reconhecido"); conf = 0.3; }
      if (!iso) conf = 0.3;
      if (issues.length && conf > 0.7) conf = 0.7;
      out.push(tx(iso, desc, amount, conf, issues, r.filter((c) => c !== null).join(" | ")));
    }
    if (out.length && out.every((t) => t.amount === null || t.amount > 0)) warnings.push("Todos os valores vieram positivos. Se for fatura de cartão, use “Inverter sinais” na revisão.");
    return { parser: `${source} (colunas: ${Object.entries(cols).map(([k, v]) => `${k}=${v + 1}`).join(", ")})`, account_kind: null, transactions: out, warnings, confidence: out.length ? 0.95 : 0 };
  }

  async function parseFile(name, bytes, mapping) {
    const ext = (name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
    if (ext === ".pdf") {
      const text = await pdfText(bytes);
      if (!text.trim()) return { error: "O PDF não tem texto (provavelmente é uma imagem escaneada). Baixe o extrato em CSV ou Excel no site do banco." };
      const res = isBBStatement(text) ? parseBBStatement(text) : isBBCard(text) ? parseBBCard(text) : parseGenericText(text);
      res.file_type = "pdf";
      return res;
    }
    if (ext === ".csv" || ext === ".txt") return { ...parseRows(csvRows(bytes), mapping, "CSV"), file_type: "csv" };
    if (ext === ".xlsx" || ext === ".xlsm") return { ...parseRows(xlsxRows(bytes), mapping, "Excel"), file_type: "xlsx" };
    if (ext === ".xls") return { error: "Arquivos .xls antigos não são suportados. Salve como .xlsx ou .csv." };
    return { error: `Tipo de arquivo não suportado: ${ext || name}. Use PDF, CSV ou Excel (.xlsx).` };
  }

  // ======================================================================= duplicatas
  const NEAR = 0.75;
  function descKey(d) {
    return fold(d).replace(/\(COMPRA ORIGINAL EM \d{2}\/\d{2}\)/, "").replace(/\b\d{2}:\d{2}\b/g, "").replace(/[^A-Z0-9]/g, "");
  }
  const fingerprint = (d, amount, desc) => `${d}|${amount.toFixed(2)}|${descKey(desc)}`;
  const PREFIX = /^(PIX - ENVIADO|PIX - RECEBIDO|PAGAMENTO DE BOLETO|PAGTO [A-Z ]+?|TED [A-Z ]+?)\s*[—-]\s*/;
  const core = (d) => fold(d).replace(PREFIX, "").replace(/\(COMPRA ORIGINAL EM \d{2}\/\d{2}\)/, "").replace(/[^A-Z]/g, "");
  function ratio(a, b) {           // mesma medida do difflib.SequenceMatcher (blocos comuns)
    if (!a.length && !b.length) return 1;
    const match = (a1, a2, b1, b2) => {
      let best = [a1, b1, 0];
      const prev = new Array(b2 - b1 + 1).fill(0);
      for (let i = a1; i < a2; i++) {
        let diag = 0;
        for (let j = b1; j < b2; j++) {
          const tmp = prev[j - b1 + 1];
          prev[j - b1 + 1] = a[i] === b[j] ? diag + 1 : 0;
          if (prev[j - b1 + 1] > best[2]) best = [i - prev[j - b1 + 1] + 1, j - prev[j - b1 + 1] + 1, prev[j - b1 + 1]];
          diag = tmp;
        }
      }
      return best;
    };
    const count = (a1, a2, b1, b2) => {
      if (a1 >= a2 || b1 >= b2) return 0;
      const [i, j, k] = match(a1, a2, b1, b2);
      return k ? k + count(a1, i, b1, j) + count(i + k, a2, j + k, b2) : 0;
    };
    return (2 * count(0, a.length, 0, b.length)) / (a.length + b.length);
  }
  function similar(a, b) {
    const ca = core(a), cb = core(b);
    return !ca || !cb ? ratio(descKey(a), descKey(b)) : ratio(ca, cb);
  }
  function findMatch(d, amount, desc, excludeId = null) {
    if (!d || amount === null || amount === undefined) return [null, null];
    const ex = one("SELECT id FROM transactions WHERE fingerprint=? AND id IS NOT ?", [fingerprint(d, amount, desc), excludeId]);
    if (ex) return ["exact", ex.id];
    const cands = rows("SELECT id, date, description FROM transactions WHERE ABS(amount - ?) < 0.005 AND date BETWEEN date(?, '-3 day') AND date(?, '+3 day') AND id IS NOT ?", [amount, d, d, excludeId]);
    let best = null, bs = 0;
    for (const c of cands) { const s = similar(c.description, desc); if (s > bs) { bs = s; best = c; } }
    return best && bs >= NEAR ? ["near", best.id] : [null, null];
  }
  function scanDuplicates() {
    const txs = rows("SELECT t.id, t.date, t.description, t.amount, t.batch_id, a.name AS account FROM transactions t LEFT JOIN accounts a ON a.id=t.account_id ORDER BY amount, date");
    const dismissed = new Set(rows("SELECT a, b FROM dismissed_duplicates").map((r) => `${r.a}-${r.b}`));
    const pairs = [];
    for (let i = 0; i < txs.length; i++) {
      for (let j = i + 1; j < txs.length; j++) {
        const a = txs[i], b = txs[j];
        if (Math.abs(b.amount - a.amount) >= 0.005) break;
        if (Math.abs(dayNum(a.date) - dayNum(b.date)) > 3) continue;
        if (a.batch_id !== null && a.batch_id === b.batch_id) continue;
        const [lo, hi] = [a.id, b.id].sort((x, y) => x - y);
        if (dismissed.has(`${lo}-${hi}`)) continue;
        const s = similar(a.description, b.description);
        if (s >= NEAR) pairs.push({ a, b, similarity: r2(s), kind: s === 1 && a.date === b.date ? "exact" : "near" });
      }
    }
    return pairs;
  }

  // ======================================================================= importação
  async function createBatch(name, bytes, accountId, mapping) {
    const res = await parseFile(name, bytes, mapping);
    if (res.error && !res.needs_mapping) return { error: res.error };
    if (res.needs_mapping) return res;
    if (!accountId && res.account_kind) accountId = scalar("SELECT id FROM accounts WHERE kind=? ORDER BY id LIMIT 1", [res.account_kind]);
    const batchId = run("INSERT INTO import_batches(filename, file_type, parser, account_id, confidence, warnings, created_at) VALUES (?,?,?,?,?,?,?)",
      [name, res.file_type, res.parser, accountId || null, res.confidence, JSON.stringify(res.warnings), nowStr()]).id;
    const e = makeEngine();
    const seen = {};
    for (const t of res.transactions) {
      const issues = [...t.issues];
      let include = 1, dup = null;
      let [cat] = e.categorize(t.description, t.amount);
      if ((cat === e.fbIn || cat === e.fbOut) && t.hint) { const h = scalar("SELECT id FROM categories WHERE name=?", [t.hint]); if (h) cat = h; }
      const [kind, match] = findMatch(t.date, t.amount, t.description);
      if (kind === "exact") { issues.push(`já existe na sua base (lançamento #${match}) — não será importado de novo`); include = 0; dup = match; }
      else if (kind === "near") { issues.push(`parecido com o lançamento #${match} — pode ser duplicata`); dup = match; }
      if (t.date && t.amount !== null) {
        const fp = fingerprint(t.date, t.amount, t.description);
        seen[fp] = (seen[fp] || 0) + 1;
        if (seen[fp] > 1) issues.push("aparece mais de uma vez neste arquivo — confira se são compras diferentes");
      }
      if (!t.date || t.amount === null) { include = 0; issues.push("falta data ou valor — preencha para importar"); }
      run("INSERT INTO staged(batch_id, date, description, amount, category_id, confidence, issues, include, duplicate_of, raw) VALUES (?,?,?,?,?,?,?,?,?,?)",
        [batchId, t.date, t.description, t.amount, cat, t.confidence, JSON.stringify(issues), include, dup, t.raw]);
    }
    return getBatch(batchId);
  }
  function getBatch(id) {
    const b = one("SELECT * FROM import_batches WHERE id=?", [id]);
    if (!b) return null;
    b.warnings = JSON.parse(b.warnings);
    b.items = rows("SELECT * FROM staged WHERE batch_id=? ORDER BY date, id", [id]).map((s) => {
      s.issues = JSON.parse(s.issues);
      s.needs_review = s.confidence < 0.9 || s.issues.length > 0;
      return s;
    });
    const inc = b.items.filter((s) => s.include);
    b.stats = {
      total: b.items.length, included: inc.length,
      needs_review: b.items.filter((s) => s.needs_review).length,
      duplicates: b.items.filter((s) => s.duplicate_of).length,
      sum_in: r2(inc.filter((s) => (s.amount || 0) > 0).reduce((a, s) => a + s.amount, 0)),
      sum_out: r2(inc.filter((s) => (s.amount || 0) < 0).reduce((a, s) => a - s.amount, 0)),
    };
    return b;
  }
  function updateStaged(id, f) {
    for (const k of ["date", "description", "amount", "category_id", "include"]) if (k in f) run(`UPDATE staged SET ${k}=? WHERE id=?`, [f[k], id]);
  }
  function flipSigns(batchId) {
    run("UPDATE staged SET amount = -amount WHERE batch_id=? AND amount IS NOT NULL", [batchId]);
    const e = makeEngine();
    for (const s of rows("SELECT id, description, amount FROM staged WHERE batch_id=?", [batchId])) run("UPDATE staged SET category_id=? WHERE id=?", [e.categorize(s.description, s.amount)[0], s.id]);
  }
  function commitBatch(batchId, accountId) {
    const b = one("SELECT * FROM import_batches WHERE id=?", [batchId]);
    if (!b || b.status !== "pending") return { error: "Este lote já foi aprovado ou descartado." };
    const acc = accountId || b.account_id;
    const e = makeEngine();
    let added = 0, skipped = 0;
    for (const s of rows("SELECT * FROM staged WHERE batch_id=?", [batchId])) {
      if (!s.include || !s.date || s.amount === null) { skipped++; continue; }
      const locked = s.category_id !== e.categorize(s.description, s.amount)[0] ? 1 : 0;
      run("INSERT INTO transactions(date, description, amount, category_id, account_id, source, batch_id, fingerprint, category_locked, created_at) VALUES (?,?,?,?,?,'import',?,?,?,?)",
        [s.date, s.description, s.amount, s.category_id, acc || null, batchId, fingerprint(s.date, s.amount, s.description), locked, nowStr()]);
      added++;
    }
    run("UPDATE import_batches SET status='committed', account_id=? WHERE id=?", [acc || null, batchId]);
    return { added, skipped };
  }

  // ======================================================================= análises
  const BASE = "SELECT t.*, c.name AS category, c.kind AS kind, c.color AS color FROM transactions t LEFT JOIN categories c ON c.id = t.category_id";
  const kindOf = (t) => t.kind || (t.amount > 0 ? "income" : "expense");

  function monthlySummary(start, end) {
    const w = [], p = [];
    if (start) { w.push("substr(t.date,1,7) >= ?"); p.push(start); }
    if (end) { w.push("substr(t.date,1,7) <= ?"); p.push(end); }
    const by = {};
    for (const t of rows(BASE + (w.length ? " WHERE " + w.join(" AND ") : ""), p)) {
      const m = (by[t.date.slice(0, 7)] ||= { income: 0, expenses: 0, count: 0 });
      const k = kindOf(t);
      m.count++;
      if (k === "income") m.income += t.amount; else if (k === "expense") m.expenses += -t.amount;
    }
    return Object.keys(by).sort().map((month) => {
      const inc = r2(by[month].income), exp = r2(by[month].expenses), sav = r2(inc - exp);
      return { month, income: inc, expenses: exp, savings: sav, savings_rate: inc > 0 ? r4(sav / inc) : null, count: by[month].count };
    });
  }
  function categoryTotals(from, to) {
    to = to || from;
    const acc = {};
    for (const t of rows(BASE + " WHERE substr(t.date,1,7) BETWEEN ? AND ?", [from, to])) {
      const k = kindOf(t);
      if (k === "transfer") continue;
      const e = (acc[t.category_id] ||= { category_id: t.category_id, category: t.category || "Sem categoria", color: t.color || "#9AA5B1", kind: k, total: 0, count: 0 });
      e.total += k === "income" ? t.amount : -t.amount;
      e.count++;
    }
    return Object.values(acc).map((v) => ({ ...v, total: r2(v.total) })).sort((a, b) => (a.kind !== "expense") - (b.kind !== "expense") || b.total - a.total);
  }
  function budgetFor(cid, month) {
    const o = one("SELECT amount FROM budgets WHERE category_id=? AND month=?", [cid, month]);
    return o ? o.amount : scalar("SELECT monthly_budget FROM categories WHERE id=?", [cid]);
  }
  function budgetProgress(month) {
    const spent = Object.fromEntries(categoryTotals(month).filter((c) => c.kind === "expense").map((c) => [c.category_id, c.total]));
    const out = [];
    for (const c of rows("SELECT * FROM categories WHERE kind='expense' ORDER BY name")) {
      const b = budgetFor(c.id, month);
      const s = r2(spent[c.id] || 0);
      if (b === null && !s) continue;
      out.push({ category_id: c.id, category: c.name, color: c.color, budget: b, spent: s,
        remaining: b === null ? null : r2(b - s), pct: !b ? null : r4(s / b),
        override: !!one("SELECT 1 AS x FROM budgets WHERE category_id=? AND month=?", [c.id, month]) });
    }
    return out.sort((a, b) => (a.budget === null) - (b.budget === null) || (b.pct || 0) - (a.pct || 0) || b.spent - a.spent);
  }
  function compareMonths(a, b) {
    const ca = Object.fromEntries(categoryTotals(a).map((c) => [c.category, c]));
    const cb = Object.fromEntries(categoryTotals(b).map((c) => [c.category, c]));
    const names = [...new Set([...Object.keys(ca), ...Object.keys(cb)])].sort();
    const rs = names.map((n) => {
      const x = ca[n], y = cb[n], va = x ? x.total : 0, vb = y ? y.total : 0;
      return { category: n, kind: (x || y).kind, color: (x || y).color, a: va, b: vb, diff: r2(vb - va), pct: va ? r4((vb - va) / va) : null };
    }).sort((p, q) => (p.kind !== "expense") - (q.kind !== "expense") || Math.abs(q.diff) - Math.abs(p.diff));
    const z = { income: 0, expenses: 0, savings: 0 };
    return { a, b, summary_a: monthlySummary(a, a)[0] || z, summary_b: monthlySummary(b, b)[0] || z, rows: rs };
  }

  function merchantKey(desc) {
    let d = fold(desc).replace(/\(COMPRA ORIGINAL EM \d{2}\/\d{2}\)/, "").replace(/PARC \d+\/\d+/, "")
      .replace(/^(PIX - ENVIADO|PIX - RECEBIDO|PAGAMENTO DE BOLETO|PAGTO|PAGAMENTO)\s*[—-]?\s*/, "")
      .replace(/\b\d[\d./-]*\b/g, " ").replace(/[^A-Z ]/g, " ");
    const stop = new Set(["BRASILIA", "SAO", "PAULO", "BR", "DF", "LTDA", "COM"]);
    return d.split(/\s+/).filter((w) => w.length > 1 && !stop.has(w)).slice(0, 3).join(" ");
  }
  function frequency(gaps) {
    if (!gaps.length) return [null, 0];
    const g = median(gaps);
    if (g >= 5 && g <= 9) return ["semanal", 7];
    if (g >= 12 && g <= 17) return ["quinzenal", 14];
    if (g >= 25 && g <= 36) return ["mensal", 30];
    if (g >= 80 && g <= 100) return ["trimestral", 91];
    if (g >= 340 && g <= 390) return ["anual", 365];
    return [null, 0];
  }
  const SUB_HINT = /NETFLIX|SPOTIFY|APPLE|MICROSOFT|GOOGLE|ANTHROPIC|CANVA|ELEVENLABS|DISNEY|HBO|MAX|PRIME|DEEZER|YOUTUBE|CLUB|MELIMAIS|ASSINATURA|ICLOUD|ADOBE|DROPBOX/;
  const MONTHLY_FACTOR = { semanal: 52 / 12, quinzenal: 26 / 12, mensal: 1, trimestral: 1 / 3, anual: 1 / 12 };
  function recurring(today) {
    const txs = rows(BASE + " WHERE t.amount < 0 ORDER BY t.date");
    const groups = {}, inst = {};
    for (const t of txs) {
      if (kindOf(t) === "transfer") continue;
      const p = t.description.match(/PARC (\d+)\/(\d+)/);
      const k = merchantKey(t.description);
      if (p) {
        const cur = inst[k], n = +p[1], total = +p[2];
        if (!cur || n > cur.n || (n === cur.n && t.date > cur.last_date))
          inst[k] = { merchant: k, description: t.description, n, total, amount: -t.amount, remaining: total - n, last_date: t.date, category: t.category, left_to_pay: r2(-t.amount * (total - n)) };
        continue;
      }
      if (k) (groups[k] ||= []).push(t);
    }
    today = today || scalar("SELECT MAX(date) FROM transactions") || todayIso();
    const ref = dayNum(today);
    const items = [];
    for (const [k, ts] of Object.entries(groups)) {
      const dates = ts.map((t) => dayNum(t.date)).sort((a, b) => a - b);
      const span = dates[dates.length - 1] - dates[0];
      if (ts.length < 3 && !(ts.length >= 2 && frequency([span])[0] === "anual")) continue;
      const gaps = dates.slice(1).map((d, i) => d - dates[i]).filter((g) => g > 0);
      const [freq, period] = frequency(gaps);
      if (!freq) continue;
      const months = new Set(ts.map((t) => t.date.slice(0, 7)));
      if ((freq === "mensal" || freq === "trimestral") && months.size < 3) continue;
      const amounts = ts.map((t) => -t.amount);
      const med = median(amounts);
      const spread = med ? (Math.max(...amounts) - Math.min(...amounts)) / med : 1;
      if (spread > 0.25) continue;
      const last = dates[dates.length - 1];
      const active = ref - last <= period * 1.6;
      const monthly = med * MONTHLY_FACTOR[freq];
      const lastT = ts[ts.length - 1];
      const cat = lastT.category || "";
      items.push({ merchant: k, description: lastT.description, category: cat, frequency: freq, count: ts.length, typical_amount: r2(med),
        monthly_cost: r2(monthly), annual_cost: r2(monthly * 12), last_date: isoFromDay(last), next_expected: active ? isoFromDay(last + period) : null,
        active, subscription: SUB_HINT.test(fold(lastT.description)) || fold(cat).startsWith("ASSINATURA"), stable_amount: true });
    }
    items.sort((a, b) => (!a.active) - (!b.active) || (!a.subscription) - (!b.subscription) || b.monthly_cost - a.monthly_cost);
    const installments = Object.values(inst).filter((i) => i.remaining > 0).sort((a, b) => b.left_to_pay - a.left_to_pay);
    const act = items.filter((i) => i.active);
    return { items, installments, totals: {
      subscriptions_monthly: r2(act.filter((i) => i.subscription).reduce((a, i) => a + i.monthly_cost, 0)),
      recurring_monthly: r2(act.reduce((a, i) => a + i.monthly_cost, 0)),
      installments_left: r2(installments.reduce((a, i) => a + i.left_to_pay, 0)) } };
  }
  function monthEnd(m) { const y = +m.slice(0, 4), mo = +m.slice(5, 7); return isoFromDay(Date.UTC(y, mo, 1) / 86400000 - 1); }
  function overview(month) {
    const months = monthlySummary();
    const cur = months.find((m) => m.month === month) || { month, income: 0, expenses: 0, savings: 0, savings_rate: null, count: 0 };
    const prev = months.filter((m) => m.month < month);
    const rec = recurring(monthEnd(month));
    const budgets = budgetProgress(month);
    const wb = budgets.filter((b) => b.budget);
    return { month, summary: cur, previous: prev.length ? prev[prev.length - 1] : null, trend: months.slice(-12),
      categories: categoryTotals(month).filter((c) => c.kind === "expense"), budgets,
      budget_total: r2(wb.reduce((a, b) => a + b.budget, 0)), budget_spent: r2(wb.reduce((a, b) => a + b.spent, 0)),
      subscriptions: rec.items.filter((i) => i.subscription && i.active), recurring_totals: rec.totals, months_available: months.map((m) => m.month) };
  }

  // ======================================================================= exportações
  const MONTHS_PT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const monthLabel = (m) => `${MONTHS_PT[+m.slice(5, 7) - 1]}/${m.slice(0, 4)}`;
  const brl = (v) => (v === null || v === undefined ? "—" : (v < 0 ? "-R$ " : "R$ ") + Math.abs(v).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, "."));
  const txForExport = (start, end) => rows(`SELECT t.id, t.date, t.description, t.amount, c.name AS category, c.kind AS kind, a.name AS account, t.notes
     FROM transactions t LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN accounts a ON a.id=t.account_id
     WHERE substr(t.date,1,7) BETWEEN ? AND ? ORDER BY t.date, t.id`, [start, end]);

  function exportCsv(start, end) {
    const kinds = { expense: "Gasto", income: "Entrada", transfer: "Transferência" };
    const q = (v) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = ["Data;Descrição;Valor;Categoria;Tipo;Conta;Observação"];
    for (const t of txForExport(start, end))
      lines.push([`${t.date.slice(8, 10)}/${t.date.slice(5, 7)}/${t.date.slice(0, 4)}`, t.description, t.amount.toFixed(2).replace(".", ","), t.category || "", kinds[t.kind] || "", t.account || "", t.notes || ""].map(q).join(";"));
    return new TextEncoder().encode("﻿" + lines.join("\r\n") + "\r\n");
  }

  // --- gravador mínimo de .xlsx (com fórmulas e formatos)
  const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const colName = (i) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  // estilos: 0 normal, 1 negrito, 2 título, 3 cabeçalho, 4 dinheiro, 5 %, 6 data, 7 dinheiro negrito, 8 % negrito
  function buildXlsx(sheets) {
    const enc = (s) => new TextEncoder().encode(s);
    const files = {
      "[Content_Types].xml": enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
      "_rels/.rels": enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
      "xl/workbook.xml": enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
      "xl/styles.xml": enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;R$&quot; #,##0.00;[Red]\\-&quot;R$&quot; #,##0.00;&quot;-&quot;"/><numFmt numFmtId="165" formatCode="0.0%;[Red]\\-0.0%;&quot;-&quot;"/><numFmt numFmtId="166" formatCode="dd/mm/yyyy"/></numFmts><fonts count="3"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="14"/><name val="Arial"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF5"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`),
    };
    sheets.forEach((sh, si) => {
      const rowsXml = sh.rows.map((row, ri) => {
        if (!row) return "";
        const cells = row.map((c, ci) => {
          if (c === null || c === undefined) return "";
          const o = typeof c === "object" ? c : { v: c };
          const ref = `${colName(ci)}${ri + 1}`, st = o.s ? ` s="${o.s}"` : "";
          if (o.f) return `<c r="${ref}"${st}><f>${xmlEsc(o.f.replace(/^=/, ""))}</f></c>`;
          if (typeof o.v === "number") return `<c r="${ref}"${st}><v>${o.v}</v></c>`;
          return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(o.v)}</t></is></c>`;
        }).join("");
        return `<row r="${ri + 1}">${cells}</row>`;
      }).join("");
      const cols = sh.widths ? `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
      const pane = sh.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : "";
      const filter = sh.filter ? `<autoFilter ref="${sh.filter}"/>` : "";
      files[`xl/worksheets/sheet${si + 1}.xml`] = enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols}<sheetData>${rowsXml}</sheetData>${filter}</worksheet>`);
    });
    return L.fflate.zipSync(files);
  }

  function exportXlsx(start, end) {
    const H = (v) => ({ v, s: 3 }), M = (v) => ({ v, s: 4 }), F = (f, s = 4) => ({ f, s });
    const months = monthlySummary(start, end);
    const s1 = [[{ v: `Finanças — ${monthLabel(start)} a ${monthLabel(end)}`, s: 2 }], ["Economia = Entradas − Gastos. Pagamentos de fatura e transferências não entram nas contas."], null,
      ["Mês", "Entradas", "Gastos", "Economia", "Taxa de economia"].map(H)];
    months.forEach((m, i) => { const r = 5 + i; s1.push([monthLabel(m.month), M(m.income), M(m.expenses), F(`B${r}-C${r}`), F(`IF(B${r}>0,D${r}/B${r},"")`, 5)]); });
    if (months.length) { const r = 5 + months.length; s1.push([{ v: "Total", s: 1 }, F(`SUM(B5:B${r - 1})`, 7), F(`SUM(C5:C${r - 1})`, 7), F(`SUM(D5:D${r - 1})`, 7), F(`IF(B${r}>0,D${r}/B${r},"")`, 8)]); }
    const cats = categoryTotals(start, end).filter((c) => c.kind === "expense");
    const n = Math.max(months.length, 1), last = 4 + cats.length;
    const s2 = [[{ v: "Gastos por categoria no período", s: 2 }], [`Meses no período com lançamentos: ${n}`], null, ["Categoria", "Total no período", "Média por mês", "% dos gastos", "Lançamentos"].map(H)];
    cats.forEach((c, i) => { const r = 5 + i; s2.push([c.category, M(c.total), F(`B${r}/${n}`), F(`IF(SUM($B$5:$B$${last})>0,B${r}/SUM($B$5:$B$${last}),0)`, 5), c.count]); });
    const s3 = [[{ v: `Orçamento de ${monthLabel(end)}`, s: 2 }], null, ["Categoria", "Orçamento", "Gasto", "Disponível", "% usado"].map(H)];
    budgetProgress(end).forEach((b, i) => { const r = 4 + i; s3.push([b.category, b.budget === null ? null : M(b.budget), M(b.spent), F(`IF(B${r}="","",B${r}-C${r})`), F(`IF(N(B${r})>0,C${r}/B${r},"")`, 5)]); });
    const s4 = [[{ v: "Pagamentos recorrentes e assinaturas detectados", s: 2 }], null, ["Estabelecimento", "Categoria", "Frequência", "Valor típico", "Custo por mês", "Custo por ano", "Último", "Ativo", "Assinatura"].map(H)];
    recurring(monthEnd(end)).items.forEach((i, k) => { const r = 4 + k; s4.push([i.description, i.category, i.frequency, M(i.typical_amount), M(i.monthly_cost), F(`E${r}*12`), `${i.last_date.slice(8, 10)}/${i.last_date.slice(5, 7)}/${i.last_date.slice(0, 4)}`, i.active ? "sim" : "não", i.subscription ? "sim" : "não"]); });
    const txs = txForExport(start, end);
    const s5 = [["Data", "Descrição", "Valor", "Categoria", "Conta", "Observação"].map(H)];
    txs.forEach((t) => s5.push([{ v: dayNum(t.date) + 25569, s: 6 }, t.description, M(t.amount), t.category || "", t.account || "", t.notes || ""]));
    return buildXlsx([
      { name: "Resumo mensal", rows: s1, widths: [14, 16, 16, 16, 16], freeze: 4 },
      { name: "Por categoria", rows: s2, widths: [34, 18, 16, 14, 13], freeze: 4 },
      { name: "Orçamento", rows: s3, widths: [34, 16, 16, 16, 12] },
      { name: "Recorrentes", rows: s4, widths: [40, 24, 12, 14, 14, 14, 12, 8, 11] },
      { name: "Lançamentos", rows: s5, widths: [12, 56, 14, 30, 18, 30], freeze: 1, filter: `A1:F${Math.max(txs.length + 1, 2)}` },
    ]);
  }

  function exportPdf(start, end) {
    const { jsPDF } = L.jsPDF;
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const ink = [23, 32, 51], blue = [28, 79, 156], grey = [90, 101, 120];
    let y = 18;
    const autoTable = (opts) => { doc.autoTable({ startY: y, theme: "plain", margin: { left: 18, right: 18 },
      styles: { font: "helvetica", fontSize: 8.5, textColor: ink, cellPadding: 1.4, lineColor: [213, 219, 229], lineWidth: { bottom: 0.15 } },
      headStyles: { fontStyle: "bold", lineColor: blue, lineWidth: { bottom: 0.5 } },
      didParseCell: (d) => { const cs = (opts.columnStyles || {})[d.column.index]; if (d.section === "head" && cs && cs.halign) d.cell.styles.halign = cs.halign; if (opts.didParseCell) opts.didParseCell(d); },
      ...Object.fromEntries(Object.entries(opts).filter(([k]) => k !== "didParseCell")) }); y = doc.lastAutoTable.finalY + 4; };
    const h2 = (t) => { if (y > 260) { doc.addPage(); y = 18; } doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.setTextColor(...blue); doc.text(t, 18, y + 6); y += 10; };
    const months = monthlySummary(start, end);
    const inc = months.reduce((a, m) => a + m.income, 0), exp = months.reduce((a, m) => a + m.expenses, 0);
    doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.setTextColor(...ink); doc.text("Relatório financeiro", 18, y); y += 6;
    doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...grey);
    doc.text(`Período: ${monthLabel(start)} a ${monthLabel(end)} — gerado em ${nowStr().slice(8, 10)}/${nowStr().slice(5, 7)}/${nowStr().slice(0, 4)}`, 18, y); y += 5;
    const right = (n) => Object.fromEntries([...Array(n).keys()].map((i) => [i, { halign: "right" }]));
    autoTable({ head: [["Entradas", "Gastos", "Economia", "Taxa de economia"]], body: [[brl(inc), brl(exp), brl(inc - exp), inc ? `${((inc - exp) / inc * 100).toFixed(1).replace(".", ",")}%` : "—"]], columnStyles: right(4) });
    h2("Mês a mês");
    autoTable({ head: [["Mês", "Entradas", "Gastos", "Economia", "Taxa"]], body: months.map((m) => [monthLabel(m.month), brl(m.income), brl(m.expenses), brl(m.savings), m.savings_rate === null ? "—" : `${(m.savings_rate * 100).toFixed(1).replace(".", ",")}%`]),
      columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } } });
    const cats = categoryTotals(start, end).filter((c) => c.kind === "expense").slice(0, 15);
    if (cats.length) {
      h2("Para onde foi o dinheiro");
      const top = Math.max(...cats.map((c) => c.total), 1);
      doc.setFontSize(8); doc.setFont("helvetica", "normal");
      for (const c of cats) {
        if (y > 280) { doc.addPage(); y = 18; }
        doc.setTextColor(...ink); doc.text(c.category.slice(0, 32), 18, y + 3);
        const w = Math.max((100 * c.total) / top, 0.5);
        const hex = c.color.replace("#", "");
        doc.setFillColor(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
        doc.rect(70, y, w, 3.6, "F");
        doc.text(brl(c.total), 72 + w, y + 3);
        y += 5.4;
      }
      y += 2;
    }
    const bud = budgetProgress(end).filter((b) => b.budget);
    if (bud.length) {
      h2(`Orçamento de ${monthLabel(end)}`);
      autoTable({ head: [["Categoria", "Orçamento", "Gasto", "Disponível", "% usado"]], body: bud.map((b) => [b.category, brl(b.budget), brl(b.spent), brl(b.remaining), `${Math.round(b.pct * 100)}%`]),
        columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
        didParseCell: (d) => { if (d.section === "body" && d.column.index === 4 && bud[d.row.index].pct > 1) d.cell.styles.textColor = [179, 54, 43]; } });
    }
    const rec = recurring(monthEnd(end));
    const act = rec.items.filter((i) => i.active);
    if (act.length) {
      h2("Recorrentes e assinaturas ativos");
      autoTable({ head: [["Descrição", "Frequência", "Valor típico", "Por mês"]], body: act.slice(0, 25).map((i) => [i.description.slice(0, 60), i.frequency, brl(i.typical_amount), brl(i.monthly_cost)]),
        columnStyles: { 2: { halign: "right" }, 3: { halign: "right" } } });
      doc.setFontSize(8); doc.setTextColor(...grey);
      doc.text(`Assinaturas: ${brl(rec.totals.subscriptions_monthly)} por mês — todos os recorrentes: ${brl(rec.totals.recurring_monthly)} por mês — parcelas ainda a pagar: ${brl(rec.totals.installments_left)}`, 18, y + 2); y += 8;
    }
    doc.setFontSize(8); doc.setTextColor(...grey);
    doc.text("Gerado no próprio aparelho pelo Finanças Local. Nenhum dado foi enviado para a internet.", 18, Math.min(y + 6, 287));
    doc.setProperties({ title: "Relatório financeiro", creator: "Finanças Local" });
    return new Uint8Array(doc.output("arraybuffer"));
  }

  // ======================================================================= configuração pessoal (categorias, orçamentos e regras)
  function exportConfig() {
    return { app: "financas-local", version: 1,
      categories: rows("SELECT name, kind, color, monthly_budget FROM categories ORDER BY id"),
      rules: rows("SELECT r.pattern, r.match_type, c.name AS category, r.direction, r.min_amount, r.max_amount, r.priority, r.active, r.note FROM rules r JOIN categories c ON c.id=r.category_id ORDER BY r.priority, r.id") };
  }
  function importConfig(cfg) {
    if (!cfg || cfg.app !== "financas-local") return { error: "Este arquivo não é uma configuração do Finanças Local." };
    let cats = 0, rls = 0;
    for (const c of cfg.categories || []) {
      const ex = one("SELECT id FROM categories WHERE name=?", [c.name]);
      if (ex) run("UPDATE categories SET kind=?, color=?, monthly_budget=? WHERE id=?", [c.kind || "expense", c.color || "#6B7A90", c.monthly_budget ?? null, ex.id]);
      else run("INSERT INTO categories(name, kind, color, monthly_budget) VALUES (?,?,?,?)", [c.name, c.kind || "expense", c.color || "#6B7A90", c.monthly_budget ?? null]);
      cats++;
    }
    for (const r of cfg.rules || []) {
      const cid = scalar("SELECT id FROM categories WHERE name=?", [r.category]);
      if (!cid) continue;
      if (one("SELECT id FROM rules WHERE pattern=? AND category_id=?", [r.pattern, cid])) continue;
      run("INSERT INTO rules(pattern, match_type, category_id, direction, min_amount, max_amount, priority, active, note) VALUES (?,?,?,?,?,?,?,?,?)",
        [r.pattern, r.match_type || "contains", cid, r.direction || "any", r.min_amount ?? null, r.max_amount ?? null, r.priority ?? 50, r.active ?? 1, r.note ?? null]);
      rls++;
    }
    return { categories: cats, rules: rls };
  }

  // ======================================================================= “API” local (mesmas rotas do app de computador)
  function validTx(b, partial) {
    const errs = [];
    if ((!partial || "date" in b) && !(/^\d{4}-\d{2}-\d{2}$/.test(b.date || "") && validDate(+b.date.slice(0, 4), +b.date.slice(5, 7), +b.date.slice(8, 10)))) errs.push("Data inválida.");
    if ((!partial || "amount" in b) && (b.amount === null || b.amount === "" || isNaN(+b.amount))) errs.push("Valor inválido.");
    if ((!partial || "description" in b) && !String(b.description || "").trim()) errs.push("Escreva uma descrição.");
    return errs;
  }
  const lastMonth = () => scalar("SELECT MAX(substr(date,1,7)) FROM transactions") || todayIso().slice(0, 7);
  const ruleFields = (b) => ({
    pattern: b.pattern, match_type: b.match_type || "contains", category_id: b.category_id ? +b.category_id : null, direction: b.direction || "any",
    min_amount: b.min_amount === "" || b.min_amount === null || b.min_amount === undefined ? null : +b.min_amount,
    max_amount: b.max_amount === "" || b.max_amount === null || b.max_amount === undefined ? null : +b.max_amount,
    priority: b.priority === "" || b.priority === null || b.priority === undefined ? 50 : +b.priority,
    active: b.active === undefined || b.active === null || b.active === true || +b.active === 1 ? 1 : 0, note: b.note ?? null });
  class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  const bad = (m) => { throw new HttpError(400, m); };

  const routes = [
    ["GET", /^\/api\/meta$/, () => ({
      accounts: rows("SELECT * FROM accounts ORDER BY id"), categories: rows("SELECT * FROM categories ORDER BY kind, name"),
      months: rows("SELECT DISTINCT substr(date,1,7) AS m FROM transactions ORDER BY 1").map((r) => r.m),
      counts: { transactions: scalar("SELECT COUNT(*) FROM transactions"), pending_batches: scalar("SELECT COUNT(*) FROM import_batches WHERE status='pending'"),
        uncategorized: scalar("SELECT COUNT(*) FROM transactions t JOIN categories c ON c.id=t.category_id WHERE c.name LIKE 'A classificar%'") } })],
    ["POST", /^\/api\/accounts$/, (q, b) => { const n = String(b.name || "").trim(); if (!n) bad("Dê um nome para a conta."); run("INSERT OR IGNORE INTO accounts(name, kind) VALUES (?,?)", [n, b.kind || "other"]); return rows("SELECT * FROM accounts ORDER BY id"); }],
    ["GET", /^\/api\/overview$/, (q) => overview(q.month || lastMonth())],
    ["GET", /^\/api\/summary$/, (q) => monthlySummary(q.start, q.end)],
    ["GET", /^\/api\/compare$/, (q) => { if (!q.a || !q.b) bad("Escolha os dois meses."); return compareMonths(q.a, q.b); }],
    ["GET", /^\/api\/recurring$/, (q) => recurring(q.today)],
    ["GET", /^\/api\/transactions$/, (q) => {
      const w = [], p = [];
      if (q.month) { w.push("substr(t.date,1,7) = ?"); p.push(q.month); }
      if (q.category_id) { w.push("t.category_id = ?"); p.push(+q.category_id); }
      if (q.account_id) { w.push("t.account_id = ?"); p.push(+q.account_id); }
      if (q.q) { w.push("(t.description LIKE ? OR t.notes LIKE ?)"); p.push(`%${q.q}%`, `%${q.q}%`); }
      if (q.uncategorized) w.push("c.name LIKE 'A classificar%'");
      let sql = "SELECT t.*, c.name AS category, c.color AS color, c.kind AS kind, a.name AS account FROM transactions t LEFT JOIN categories c ON c.id=t.category_id LEFT JOIN accounts a ON a.id=t.account_id";
      if (w.length) sql += " WHERE " + w.join(" AND ");
      const tot = one(`SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM (${sql})`, p);
      const items = rows(sql + " ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?", [...p, +(q.limit || 200), +(q.offset || 0)]);
      return { items, total: tot.n, sum: r2(tot.s) };
    }],
    ["POST", /^\/api\/transactions$/, (q, b) => {
      const errs = validTx(b); if (errs.length) bad(errs.join(" "));
      const amount = r2(+b.amount);
      let cat = b.category_id, locked = 1;
      if (!cat) { cat = makeEngine().categorize(b.description, amount)[0]; locked = 0; }
      const id = run("INSERT INTO transactions(date, description, amount, category_id, account_id, notes, source, fingerprint, category_locked, created_at) VALUES (?,?,?,?,?,?,'manual',?,?,?)",
        [b.date, String(b.description).trim(), amount, cat, b.account_id || null, b.notes || null, fingerprint(b.date, amount, b.description), locked, nowStr()]).id;
      const [k, m] = findMatch(b.date, amount, b.description, id);
      return { id, possible_duplicate: k ? m : null };
    }],
    ["PUT", /^\/api\/transactions\/(\d+)$/, (q, b, m) => {
      const errs = validTx(b, true); if (errs.length) bad(errs.join(" "));
      const t = one("SELECT * FROM transactions WHERE id=?", [+m[1]]);
      if (!t) throw new HttpError(404, "Lançamento não encontrado.");
      for (const k of ["date", "description", "notes", "account_id", "category_id"]) if (k in b) t[k] = b[k];
      if ("amount" in b) t.amount = r2(+b.amount);
      if ("category_id" in b) t.category_locked = 1;
      run("UPDATE transactions SET date=?, description=?, amount=?, category_id=?, account_id=?, notes=?, category_locked=?, fingerprint=? WHERE id=?",
        [t.date, t.description, t.amount, t.category_id, t.account_id, t.notes, t.category_locked, fingerprint(t.date, t.amount, t.description), t.id]);
      return { ok: true };
    }],
    ["DELETE", /^\/api\/transactions\/(\d+)$/, (q, b, m) => { run("DELETE FROM transactions WHERE id=?", [+m[1]]); return { ok: true }; }],
    ["POST", /^\/api\/import$/, async (q, b) => {
      if (!b.file) bad("Escolha um arquivo.");
      let res;
      try { res = await createBatch(b.file.name, b.file.bytes, b.account_id ? +b.account_id : null, b.mapping || null); }
      catch (e) { bad(`Não consegui ler o arquivo (${e.name || "erro"}: ${e.message}).`); }
      if (res.error && !res.needs_mapping) bad(res.error);
      return res;
    }],
    ["GET", /^\/api\/batches$/, () => rows(`SELECT b.*, a.name AS account, (SELECT COUNT(*) FROM staged s WHERE s.batch_id=b.id) AS staged_count,
        (SELECT COUNT(*) FROM transactions t WHERE t.batch_id=b.id) AS tx_count FROM import_batches b LEFT JOIN accounts a ON a.id=b.account_id ORDER BY b.id DESC LIMIT 100`)],
    ["GET", /^\/api\/batches\/(\d+)$/, (q, b, m) => { const r = getBatch(+m[1]); if (!r) throw new HttpError(404, "Lote não encontrado."); return r; }],
    ["PUT", /^\/api\/staged\/(\d+)$/, (q, b, m) => { updateStaged(+m[1], b); return { ok: true }; }],
    ["POST", /^\/api\/batches\/(\d+)\/bulk$/, (q, b, m) => {
      const ids = (b.ids || []).map(Number);
      if (!ids.length) return { ok: true };
      const ph = ids.map(() => "?").join(",");
      if ("include" in b) run(`UPDATE staged SET include=? WHERE batch_id=? AND id IN (${ph})`, [+b.include, +m[1], ...ids]);
      if (b.category_id) run(`UPDATE staged SET category_id=? WHERE batch_id=? AND id IN (${ph})`, [+b.category_id, +m[1], ...ids]);
      return { ok: true };
    }],
    ["POST", /^\/api\/batches\/(\d+)\/flip$/, (q, b, m) => { flipSigns(+m[1]); return { ok: true }; }],
    ["POST", /^\/api\/batches\/(\d+)\/commit$/, (q, b, m) => { const r = commitBatch(+m[1], b.account_id); if (r.error) bad(r.error); return r; }],
    ["POST", /^\/api\/batches\/(\d+)\/discard$/, (q, b, m) => { run("UPDATE import_batches SET status='discarded' WHERE id=? AND status='pending'", [+m[1]]); run("DELETE FROM staged WHERE batch_id=?", [+m[1]]); return { ok: true }; }],
    ["POST", /^\/api\/batches\/(\d+)\/undo$/, (q, b, m) => { const n = run("DELETE FROM transactions WHERE batch_id=?", [+m[1]]).changes; run("UPDATE import_batches SET status='discarded' WHERE id=?", [+m[1]]); return { removed: n }; }],
    ["GET", /^\/api\/rules$/, () => rows("SELECT r.*, c.name AS category, c.color AS color FROM rules r JOIN categories c ON c.id=r.category_id ORDER BY r.priority, r.id")],
    ["POST", /^\/api\/rules$/, (q, b) => {
      const f = ruleFields(b);
      if (!String(f.pattern || "").trim() || !f.category_id) bad("Preencha o texto a procurar e a categoria.");
      const t = testRule(f, 1); if (t.error) bad(t.error);
      return { id: run("INSERT INTO rules(pattern, match_type, category_id, direction, min_amount, max_amount, priority, active, note) VALUES (?,?,?,?,?,?,?,?,?)",
        [f.pattern, f.match_type, f.category_id, f.direction, f.min_amount, f.max_amount, f.priority, f.active, f.note]).id };
    }],
    ["PUT", /^\/api\/rules\/(\d+)$/, (q, b, m) => {
      const f = ruleFields(b);
      run("UPDATE rules SET pattern=?, match_type=?, category_id=?, direction=?, min_amount=?, max_amount=?, priority=?, active=?, note=? WHERE id=?",
        [f.pattern, f.match_type, f.category_id, f.direction, f.min_amount, f.max_amount, f.priority, f.active, f.note, +m[1]]);
      return { ok: true };
    }],
    ["DELETE", /^\/api\/rules\/(\d+)$/, (q, b, m) => { run("DELETE FROM rules WHERE id=?", [+m[1]]); return { ok: true }; }],
    ["POST", /^\/api\/rules\/test$/, (q, b) => testRule(ruleFields(b))],
    ["POST", /^\/api\/rules\/reapply$/, (q, b) => ({ changed: reapply(!!b.only_uncategorized) })],
    ["POST", /^\/api\/categories$/, (q, b) => {
      const n = String(b.name || "").trim(); if (!n) bad("Dê um nome para a categoria.");
      if (one("SELECT id FROM categories WHERE name=?", [n])) bad("Já existe uma categoria com esse nome.");
      return { id: run("INSERT INTO categories(name, kind, color, monthly_budget) VALUES (?,?,?,?)", [n, b.kind || "expense", b.color || "#6B7A90", b.monthly_budget === "" || b.monthly_budget === null || b.monthly_budget === undefined ? null : +b.monthly_budget]).id };
    }],
    ["PUT", /^\/api\/categories\/(\d+)$/, (q, b, m) => {
      const c = one("SELECT * FROM categories WHERE id=?", [+m[1]]); if (!c) throw new HttpError(404, "Categoria não encontrada.");
      for (const k of ["name", "kind", "color"]) if (b[k]) c[k] = b[k];
      if ("monthly_budget" in b) c.monthly_budget = b.monthly_budget === "" || b.monthly_budget === null ? null : +b.monthly_budget;
      try { run("UPDATE categories SET name=?, kind=?, color=?, monthly_budget=? WHERE id=?", [c.name, c.kind, c.color, c.monthly_budget, c.id]); }
      catch (e) { bad("Já existe uma categoria com esse nome."); }
      return { ok: true };
    }],
    ["DELETE", /^\/api\/categories\/(\d+)$/, (q, b, m) => {
      const n = scalar("SELECT COUNT(*) FROM transactions WHERE category_id=?", [+m[1]]), r = scalar("SELECT COUNT(*) FROM rules WHERE category_id=?", [+m[1]]);
      if (n || r) bad(`Essa categoria tem ${n} lançamento(s) e ${r} regra(s). Mova-os para outra categoria antes de apagar.`);
      run("DELETE FROM categories WHERE id=?", [+m[1]]); return { ok: true };
    }],
    ["GET", /^\/api\/budgets$/, (q) => budgetProgress(q.month || lastMonth())],
    ["PUT", /^\/api\/budgets$/, (q, b) => {
      const cid = +b.category_id, amount = b.amount === "" || b.amount === null || b.amount === undefined ? null : +b.amount;
      if (b.scope === "month" && b.month) {
        if (amount === null) run("DELETE FROM budgets WHERE category_id=? AND month=?", [cid, b.month]);
        else run("INSERT OR REPLACE INTO budgets(category_id, month, amount) VALUES (?,?,?)", [cid, b.month, amount]);
      } else run("UPDATE categories SET monthly_budget=? WHERE id=?", [amount, cid]);
      return { ok: true };
    }],
    ["GET", /^\/api\/duplicates$/, () => scanDuplicates()],
    ["POST", /^\/api\/duplicates\/dismiss$/, (q, b) => { const [lo, hi] = [+b.a, +b.b].sort((x, y) => x - y); run("INSERT OR IGNORE INTO dismissed_duplicates(a,b) VALUES (?,?)", [lo, hi]); return { ok: true }; }],
    ["GET", /^\/api\/export\/(csv|xlsx|pdf)$/, (q, b, m) => {
      const ms = rows("SELECT DISTINCT substr(date,1,7) AS m FROM transactions ORDER BY 1").map((r) => r.m);
      const start = q.start || ms[0] || todayIso().slice(0, 7), end = q.end || ms[ms.length - 1] || start;
      const mime = { csv: "text/csv", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pdf: "application/pdf" }[m[1]];
      const bytes = m[1] === "csv" ? exportCsv(start, end) : m[1] === "xlsx" ? exportXlsx(start, end) : exportPdf(start, end);
      return { __file: true, bytes, mime, name: `financas_${start}_a_${end}.${m[1]}` };
    }],
    ["GET", /^\/api\/backup$/, () => ({ __file: true, bytes: db.export(), mime: "application/x-sqlite3", name: `financas_backup_${todayIso()}.db` })],
    ["GET", /^\/api\/config$/, () => ({ __file: true, bytes: new TextEncoder().encode(JSON.stringify(exportConfig(), null, 2)), mime: "application/json", name: "financas_configuracao.json" })],
    ["POST", /^\/api\/config$/, (q, b) => { const r = importConfig(b.config); if (r.error) bad(r.error); return r; }],
  ];

  async function handle(method, path, query = {}, body = {}) {
    for (const [m, re, fn] of routes) {
      const mm = path.match(re);
      if (m === method && mm) {
        try {
          const data = await fn(query, body || {}, mm);
          return { status: 200, data, mutated: method !== "GET" };
        } catch (e) {
          if (e instanceof HttpError) return { status: e.status, data: { error: e.message } };
          return { status: 500, data: { error: `Erro interno: ${e.message}` } };
        }
      }
    }
    return { status: 404, data: { error: "Rota desconhecida." } };
  }

  // ======================================================================= ciclo de vida
  async function init(libs, bytes) {
    Object.assign(L, libs);
    if (db) db.close();
    db = bytes ? new L.SQL.Database(bytes) : new L.SQL.Database();
    db.exec(SCHEMA);
    seed();
  }
  async function loadDemo(files) {
    // files: {csv:{name,bytes}, xlsx:{...}, pdf:{...}} — dados FICTÍCIOS
    const acc = Object.fromEntries(rows("SELECT * FROM accounts").map((a) => [a.kind, a.id]));
    for (const [k, a] of [["csv", acc.checking], ["xlsx", acc.credit]]) {
      const b = await createBatch(files[k].name, files[k].bytes, a);
      const seen = new Set();
      for (const s of b.items) { const key = `${s.date}|${s.amount}|${s.description}`; if (seen.has(key)) updateStaged(s.id, { include: 0 }); seen.add(key); }
      commitBatch(b.id);
    }
    await createBatch(files.pdf.name, files.pdf.bytes, acc.checking);   // fica pendente para mostrar a revisão
    // orçamentos de exemplo (também fictícios)
    for (const [n, v] of [["Mercado", 500], ["Delivery", 150], ["Energia elétrica", 200], ["Pix para pessoas", 700], ["Assinaturas e apps", 100], ["Uber e transporte", 100], ["Atividade física e cursos", 150]])
      run("UPDATE categories SET monthly_budget=? WHERE name=?", [v, n]);
  }

  const Engine = { init, handle, loadDemo, exportBytes: () => db.export(), _: { parseNumber, parseDate, pdfText, parseBBStatement, parseBBCard, parseGenericText, csvRows, xlsxRows, parseFile, monthlySummary, categoryTotals, budgetProgress, compareMonths, recurring, scanDuplicates, findMatch, createBatch, commitBatch, updateStaged, getBatch, reapply, makeEngine, exportCsv, exportXlsx, exportPdf, importConfig, exportConfig, run, rows, scalar } };
  root.Engine = Engine;
  if (typeof module !== "undefined" && module.exports) module.exports = Engine;
})(typeof globalThis !== "undefined" ? globalThis : this);
