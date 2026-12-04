/* Gestão Open Bar — app de estoque, compras, eventos e orçamento
   Funciona em modo local (dados no aparelho) ou sincronizado via Supabase. */
(function () {
'use strict';

// ---------------------------------------------------------------- utilidades
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (Number(n) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const brl = n => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtN = (n, d = 2) => (Number(n) || 0).toLocaleString('pt-BR', { maximumFractionDigits: d });
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const r3 = n => Math.round((Number(n) || 0) * 1000) / 1000;
const num = v => {
  if (typeof v === 'number') return v;
  v = String(v ?? '').trim().replace(/\s|R\$/g, '');
  if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(v); return isNaN(n) ? 0 : n;
};
const inNum = n => (n === undefined || n === null || n === '' || Number(n) === 0) ? '' : String(r3(n)).replace('.', ',');
const hoje = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const fmtD = s => s ? s.split('-').reverse().join('/') : '—';
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const fmtMes = k => { const [y, m] = k.split('-'); return MESES[+m - 1] + '/' + y.slice(2); };
const UNIDADES = ['garrafa', 'lata', 'un', 'pacote', 'caixa', 'saco', 'kg', 'L'];
const discreta = u => !['kg', 'L'].includes(u);
const arred = (q, u) => discreta(u) ? Math.ceil(q - 1e-9) : Math.ceil(q * 10 - 1e-9) / 10;

let toastT;
function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', 2600);
}

// ---------------------------------------------------------------- estado
const COLS = ['produtos', 'compras', 'eventos'];
const DEFAULT_CONFIG = { dosesPrimeiraHora: 2, dosesHoraSeguinte: 1, percBebem: 80, mlDose: 50, margem: 100, mix: [], componentes: [] };
const state = { produtos: [], compras: [], eventos: [], config: { ...DEFAULT_CONFIG }, user: null, mode: 'local', ready: false, pending: false, offline: !navigator.onLine };
const prod = id => state.produtos.find(p => p.id === id);

// ---------------------------------------------------------------- armazenamento local
const LocalStore = {
  key: 'gestao_open_bar_v1', muted: false,
  init() {
    try {
      const d = JSON.parse(localStorage.getItem(this.key) || 'null');
      if (d) { COLS.forEach(c => state[c] = d[c] || []); state.config = { ...DEFAULT_CONFIG, ...(d.config || {}) }; }
    } catch (e) { /* sem armazenamento disponível */ }
    state.ready = true; emit();
  },
  save() {
    try { localStorage.setItem(this.key, JSON.stringify({ produtos: state.produtos, compras: state.compras, eventos: state.eventos, config: state.config })); }
    catch (e) { toast('Atenção: este navegador não está guardando os dados'); }
  },
  done() { if (!this.muted) { this.save(); emit(); } },
  newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); },
  add(col, obj) { const id = this.newId(); state[col].push({ ...obj, id }); this.done(); return id; },
  update(col, id, patch) { const o = state[col].find(x => x.id === id); if (o) Object.assign(o, patch); this.done(); },
  remove(col, id) { state[col] = state[col].filter(x => x.id !== id); this.done(); },
  inc(col, id, field, d) { const o = state[col].find(x => x.id === id); if (o) o[field] = r3((Number(o[field]) || 0) + d); this.done(); },
  saveConfig(cfg) { state.config = cfg; this.done(); },
  batch(fn) { this.muted = true; try { fn(); } finally { this.muted = false; this.save(); emit(); } },
  importAll(d) { COLS.forEach(c => state[c] = d[c] || []); state.config = { ...DEFAULT_CONFIG, ...(d.config || {}) }; this.save(); emit(); }
};

// ---------------------------------------------------------------- armazenamento na nuvem (Supabase)
// Cada alteração entra numa fila (funciona offline) e é enviada ao Supabase quando houver internet.
// O que aparece na tela = último estado conhecido do servidor + alterações ainda na fila.
// No APK a biblioteca vem junto (vendor/); no navegador, se não existir, usa a CDN
const SB_LIBS = ['vendor/supabase.js', 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.112.3/dist/umd/supabase.js'];
function loadScript(src) {
  return new Promise((ok, fail) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { s.remove(); fail(new Error('Falha ao carregar a biblioteca do Supabase (verifique a internet)')); }; document.head.appendChild(s); });
}
async function loadSupabase() {
  let err;
  for (const src of SB_LIBS) { try { await loadScript(src); if (window.supabase) return; } catch (e) { err = e; } }
  throw err || new Error('Biblioteca do Supabase indisponível');
}
const vazioSrv = () => ({ produtos: {}, compras: {}, eventos: {}, config: {} });
const SupaStore = {
  sb: null, server: vazioSrv(), outbox: [], muted: false, flushing: false, started: false, chan: null, retryT: null,
  K_OUT: 'gestao_open_bar_fila', K_CACHE: 'gestao_open_bar_cache',
  async init() {
    await loadSupabase();
    const c = window.SUPABASE_CONFIG;
    this.sb = window.supabase.createClient(c.url, c.anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
    try { this.outbox = JSON.parse(localStorage.getItem(this.K_OUT) || '[]'); } catch (e) { this.outbox = []; }
    this.sb.auth.onAuthStateChange((ev, session) => {
      if (ev === 'SIGNED_OUT') { this.stop(); state.user = null; state.ready = true; emit(); }
      else if (session && !this.started) { state.user = session.user; setTimeout(() => this.start(), 0); }
    });
    let sess = null;
    try { sess = (await this.sb.auth.getSession()).data?.session; } catch (e) { }
    const cache = this.lerCache();
    if (sess) { if (!this.started) { state.user = sess.user; this.start(); } }
    else if (!navigator.onLine && cache?.email) { state.user = { email: cache.email }; this.start(); }
    else if (!this.started) { state.ready = true; emit(); }
    window.addEventListener('online', () => { if (this.started) this.refetch().then(() => this.flush()); });
  },
  lerCache() { try { return JSON.parse(localStorage.getItem(this.K_CACHE) || 'null'); } catch (e) { return null; } },
  salvarCache() { try { localStorage.setItem(this.K_CACHE, JSON.stringify({ email: state.user?.email, server: this.server })); } catch (e) { } },
  salvarFila() { try { localStorage.setItem(this.K_OUT, JSON.stringify(this.outbox)); } catch (e) { } },
  async start() {
    if (this.started) return; this.started = true;
    const cache = this.lerCache();
    if (cache && cache.email === state.user?.email && cache.server) { this.server = cache.server; state.ready = true; this.recompute(); }
    else { this.server = vazioSrv(); state.ready = false; emit(); }
    this.chan = this.sb.channel('gestao-open-bar')
      .on('postgres_changes', { event: '*', schema: 'public' }, p => this.onChange(p))
      .subscribe();
    await this.refetch();
    this.flush();
  },
  stop() {
    if (this.chan) { this.sb.removeChannel(this.chan); this.chan = null; }
    this.started = false;
  },
  onChange(p) {
    const t = p.table; if (!(t in this.server)) return;
    if (t === 'config') { if ((p.new || {}).id === 'regras') this.server.config = p.new.data || {}; }
    else if (p.eventType === 'DELETE') { const id = (p.old || {}).id; if (id) delete this.server[t][id]; }
    else if (p.new && p.new.id) this.server[t][p.new.id] = { ...(p.new.data || {}), id: p.new.id };
    clearTimeout(this.cacheT); this.cacheT = setTimeout(() => this.salvarCache(), 800);
    this.recompute();
  },
  async refetch() {
    if (navigator.onLine) {
      try {
        const srv = vazioSrv();
        for (const t of COLS) {
          for (let from = 0; ; from += 1000) {
            const { data, error } = await this.sb.from(t).select('id,data').range(from, from + 999);
            if (error) throw error;
            data.forEach(r => srv[t][r.id] = { ...(r.data || {}), id: r.id });
            if (data.length < 1000) break;
          }
        }
        const { data: cfg, error } = await this.sb.from('config').select('data').eq('id', 'regras').maybeSingle();
        if (error) throw error;
        srv.config = cfg?.data || {};
        this.server = srv; this.salvarCache();
      } catch (e) { toast('Não foi possível buscar os dados: ' + (e.message || e)); }
    }
    state.ready = true; this.recompute();
  },
  // aplica uma alteração num conjunto de dados (sem modificar objetos compartilhados)
  aplicar(m, op) {
    if (op.t === 'config') { if (op.k === 'merge') m.config = { ...m.config, ...op.patch }; return; }
    const tab = m[op.t];
    if (op.k === 'merge') tab[op.id] = { ...(tab[op.id] || {}), ...op.patch, id: op.id };
    else if (op.k === 'inc') { const o = tab[op.id]; if (o) tab[op.id] = { ...o, [op.campo]: r3((Number(o[op.campo]) || 0) + op.delta) }; }
    else if (op.k === 'del') delete tab[op.id];
  },
  recompute() {
    const m = { produtos: { ...this.server.produtos }, compras: { ...this.server.compras }, eventos: { ...this.server.eventos }, config: { ...this.server.config } };
    this.outbox.forEach(op => this.aplicar(m, op));
    COLS.forEach(c => state[c] = Object.values(m[c]));
    state.config = { ...DEFAULT_CONFIG, ...m.config };
    state.pending = this.outbox.length > 0;
    emit();
  },
  push(op) { this.outbox.push(op); if (!this.muted) { this.salvarFila(); this.recompute(); this.flush(); } },
  exec(op) {
    if (op.k === 'merge') return this.sb.rpc('mesclar', { p_tabela: op.t, p_id: op.id, p_patch: op.patch });
    if (op.k === 'inc') return this.sb.rpc('ajustar_campo', { p_tabela: op.t, p_id: op.id, p_campo: op.campo, p_delta: op.delta });
    return this.sb.from(op.t).delete().eq('id', op.id);
  },
  async flush() {
    if (this.flushing || !this.started) return;
    this.flushing = true;
    try {
      while (this.outbox.length && navigator.onLine) {
        const op = this.outbox[0]; let res;
        try { res = await this.exec(op); } catch (e) { res = { error: { message: String(e.message || e) } }; }
        if (res.error) {
          const msg = res.error.message || '';
          const temporario = !res.error.code || /fetch|network|JWT|timeout|PGRST301/i.test(msg + ' ' + res.error.code);
          if (temporario) { clearTimeout(this.retryT); this.retryT = setTimeout(() => this.flush(), 8000); break; }
          toast('Erro ao salvar: ' + msg); this.outbox.shift();
        } else {
          // o servidor devolve o registro atualizado: ele passa a ser a verdade
          if (op.k === 'del') delete this.server[op.t][op.id];
          else if (op.t === 'config') this.server.config = res.data || this.server.config;
          else if (res.data) this.server[op.t][op.id] = { ...res.data, id: op.id };
          this.outbox.shift();
        }
        this.salvarFila();
      }
    } finally { this.flushing = false; this.salvarCache(); this.recompute(); }
  },
  newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); },
  add(col, obj) { const id = this.newId(); const d = { ...obj }; delete d.id; this.push({ k: 'merge', t: col, id, patch: d }); return id; },
  update(col, id, patch) { const d = { ...patch }; delete d.id; this.push({ k: 'merge', t: col, id, patch: d }); },
  remove(col, id) { this.push({ k: 'del', t: col, id }); },
  inc(col, id, campo, delta) { this.push({ k: 'inc', t: col, id, campo, delta: r3(delta) }); },
  saveConfig(cfg) { this.push({ k: 'merge', t: 'config', id: 'regras', patch: { ...cfg } }); },
  batch(fn) { this.muted = true; try { fn(); } finally { this.muted = false; this.salvarFila(); this.recompute(); this.flush(); } },
  importAll(d) {
    this.batch(() => {
      COLS.forEach(c => (d[c] || []).forEach(o => { const x = { ...o }; delete x.id; this.push({ k: 'merge', t: c, id: o.id || this.newId(), patch: x }); }));
      if (d.config) this.saveConfig(d.config);
    });
  },
  async entrar(email, senha) {
    const { error } = await this.sb.auth.signInWithPassword({ email, password: senha });
    if (error) throw error;
  },
  async sair() {
    if (this.outbox.length && !confirm('Ainda há ' + this.outbox.length + ' alteração(ões) não enviadas (sem internet). Se sair agora, elas serão perdidas. Sair mesmo assim?')) return;
    this.outbox = []; this.salvarFila();
    try { localStorage.removeItem(this.K_CACHE); } catch (e) { }
    await this.sb.auth.signOut();
  }
};
let store = LocalStore;

// ---------------------------------------------------------------- itens comuns (sugestão inicial)
const SEED = [
  ['Vodka', 'bebida', 'garrafa', 1000], ['Cachaça', 'bebida', 'garrafa', 1000], ['Gin', 'bebida', 'garrafa', 750],
  ['Whisky', 'bebida', 'garrafa', 1000], ['Rum', 'bebida', 'garrafa', 1000],
  ['Refrigerante 2L', 'bebida', 'garrafa', 2000], ['Água mineral 500ml', 'bebida', 'garrafa', 500],
  ['Água tônica', 'bebida', 'lata', 350], ['Energético', 'bebida', 'lata', 250],
  ['Gelo', 'componente', 'kg'], ['Limão', 'componente', 'kg'], ['Açúcar', 'componente', 'kg'],
  ['Frutas variadas', 'componente', 'kg'], ['Leite condensado', 'componente', 'lata'],
  ['Copos descartáveis', 'componente', 'un'], ['Guardanapos', 'componente', 'pacote'], ['Canudos', 'componente', 'pacote']
];
const SEED_MIX = [['Vodka', 40], ['Cachaça', 30], ['Gin', 20], ['Whisky', 10]];
const SEED_COMP = [
  ['Gelo', 'convidado', 1], ['Copos descartáveis', 'convidado', 3], ['Guardanapos', 'convidado', 0.05],
  ['Canudos', 'convidado', 0.05], ['Água mineral 500ml', 'convidado', 1], ['Refrigerante 2L', 'convidado', 0.25],
  ['Água tônica', 'convidado', 0.1], ['Limão', 'dose', 0.03], ['Açúcar', 'dose', 0.01]
];
function carregarComuns() {
  const byName = {};
  state.produtos.forEach(p => byName[p.nome.toLowerCase()] = p.id);
  let n = 0;
  store.batch(() => {
    SEED.forEach(([nome, categoria, unidade, volumeMl]) => {
      if (byName[nome.toLowerCase()]) return;
      byName[nome.toLowerCase()] = store.add('produtos', { nome, categoria, unidade, volumeMl: volumeMl || 0, estoque: 0, minimo: 0, custoMedio: 0, criadoEm: Date.now() });
      n++;
    });
    const cfg = { ...state.config };
    if (!cfg.mix || !cfg.mix.length) cfg.mix = SEED_MIX.map(([nm, perc]) => ({ produtoId: byName[nm.toLowerCase()], perc })).filter(x => x.produtoId);
    if (!cfg.componentes || !cfg.componentes.length) cfg.componentes = SEED_COMP.map(([nm, base, qtd]) => ({ produtoId: byName[nm.toLowerCase()], base, qtd })).filter(x => x.produtoId);
    store.saveConfig(cfg);
  });
  toast(n ? n + ' itens adicionados' : 'Os itens comuns já estavam cadastrados');
}

// ---------------------------------------------------------------- regras de negócio
function salvarCompra(old, nova) {
  // calcula tudo antes de gravar (estoque e custo médio)
  const oldQ = {}; (old?.itens || []).forEach(it => oldQ[it.produtoId] = (oldQ[it.produtoId] || 0) + it.qtd);
  const est = {}, cm = {}, ult = {};
  nova.itens.forEach(it => {
    const p = prod(it.produtoId); if (!p) return;
    const e = est[p.id] ?? ((Number(p.estoque) || 0) - (oldQ[p.id] || 0));
    const c = cm[p.id] ?? (Number(p.custoMedio) || 0);
    const base = Math.max(0, e);
    if (it.valorUnit > 0) { cm[p.id] = (base + it.qtd) > 0 ? (base * c + it.qtd * it.valorUnit) / (base + it.qtd) : it.valorUnit; ult[p.id] = it.valorUnit; }
    est[p.id] = e + it.qtd;
  });
  store.batch(() => {
    Object.entries(oldQ).forEach(([id, q]) => { if (prod(id)) store.inc('produtos', id, 'estoque', -q); });
    nova.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', it.qtd); });
    Object.keys(cm).forEach(id => store.update('produtos', id, { custoMedio: r3(cm[id]), ultimoPreco: r3(ult[id]), ultimoLocal: nova.local || '' }));
    if (old) store.update('compras', old.id, nova); else store.add('compras', nova);
  });
}
function excluirCompra(c) {
  store.batch(() => {
    c.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', -it.qtd); });
    store.remove('compras', c.id);
  });
}
function salvarEvento(old, ev) {
  store.batch(() => {
    if (old && old.baixado) old.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', it.qtd); });
    if (ev.baixado) ev.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', -it.qtd); });
    if (old) store.update('eventos', old.id, ev); else store.add('eventos', ev);
  });
}
function excluirEvento(ev) {
  store.batch(() => {
    if (ev.baixado) ev.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', it.qtd); });
    store.remove('eventos', ev.id);
  });
}
const custoItens = ev => (ev.itens || []).reduce((s, it) => s + it.qtd * (it.custoUnit || 0), 0);
const lucroEvento = ev => (Number(ev.preco) || 0) - custoItens(ev) - (Number(ev.outrosCustos) || 0);

function calcOrcamento(o, cfg) {
  const bebedores = o.convidados * (o.perc / 100);
  const dosesPP = o.horas > 0 ? cfg.dosesPrimeiraHora + cfg.dosesHoraSeguinte * Math.max(0, o.horas - 1) : 0;
  const doses = Math.ceil(bebedores * dosesPP);
  const linhas = {}; const avisos = [];
  const addL = (p, q) => { if (!linhas[p.id]) linhas[p.id] = { p, q: 0 }; linhas[p.id].q += q; };
  (o.mix || []).forEach(m => {
    const p = prod(m.produtoId); if (!p || !m.perc) return;
    if (!p.volumeMl) { avisos.push(p.nome + ': informe o volume (ml) da unidade no cadastro'); return; }
    addL(p, doses * (m.perc / 100) * cfg.mlDose / p.volumeMl);
  });
  (cfg.componentes || []).forEach(c => {
    const p = prod(c.produtoId); if (!p) return;
    addL(p, (c.base === 'dose' ? doses : o.convidados) * (Number(c.qtd) || 0));
  });
  const lista = Object.values(linhas).map(({ p, q }) => {
    const qtd = arred(q, p.unidade); const estoque = Number(p.estoque) || 0;
    if (!p.custoMedio) avisos.push(p.nome + ': sem custo cadastrado (registre uma compra)');
    return { p, qtd, estoque, falta: Math.max(0, r3(qtd - estoque)), custo: qtd * (p.custoMedio || 0) };
  }).sort((a, b) => (a.p.categoria === b.p.categoria ? a.p.nome.localeCompare(b.p.nome) : a.p.categoria === 'bebida' ? -1 : 1));
  const custo = lista.reduce((s, l) => s + l.custo, 0);
  const custoFalta = lista.reduce((s, l) => s + l.falta * (l.p.custoMedio || 0), 0);
  const total = custo + (Number(o.outros) || 0);
  const preco = total * (1 + (Number(o.margem) || 0) / 100);
  return { doses, dosesPP, bebedores, lista, custo, custoFalta, total, preco, porPessoa: o.convidados ? preco / o.convidados : 0, avisos: [...new Set(avisos)] };
}

// ---------------------------------------------------------------- janelas (sheets)
const stack = [];
function openSheet(title, html, mount) {
  const ov = document.createElement('div'); ov.className = 'ov';
  ov.innerHTML = `<div class="sheet" role="dialog"><div class="hd"><h2>${esc(title)}</h2><button class="x" aria-label="Fechar">✕</button></div>${html}</div>`;
  document.body.appendChild(ov);
  const sh = { el: ov, close: () => history.back() };
  stack.push(sh);
  history.pushState({ sheet: stack.length }, '');
  $('.x', ov).onclick = sh.close;
  ov.addEventListener('click', e => { if (e.target === ov) sh.close(); });
  if (mount) mount(ov, sh);
  return sh;
}
window.addEventListener('popstate', () => {
  if (stack.length) { const s = stack.pop(); s.el.remove(); if (!stack.length && pendingRender) render(); }
  else route();
});

// ---------------------------------------------------------------- render principal
let tab = 'inicio', pendingRender = false;
const app = $('#app');
function emit() {
  updSync();
  const a = document.activeElement;
  if ((a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) || stack.length) { pendingRender = true; return; }
  render();
}
app.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !stack.length) { const a = document.activeElement; if (!(a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) render(); } }, 50));

function updSync() {
  const el = $('#sync'); if (!el) return;
  if (state.mode === 'local') el.textContent = '📱 local';
  else if (!state.user) el.textContent = '🔒 entrar';
  else if (state.offline) el.textContent = '📴 offline';
  else el.textContent = state.pending ? '⏳ enviando' : '☁️ sincronizado';
}
window.addEventListener('online', () => { state.offline = false; updSync(); });
window.addEventListener('offline', () => { state.offline = true; updSync(); });

function route() {
  const h = (location.hash || '#inicio').slice(1);
  tab = ['inicio', 'estoque', 'compras', 'eventos', 'orcamento', 'config'].includes(h) ? h : 'inicio';
  render(); window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => { while (stack.length) stack.pop().el.remove(); route(); });

function render() {
  pendingRender = false;
  $$('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  if (state.mode === 'cloud' && !state.user) { $('#tabs').style.display = 'none'; return renderLogin(); }
  $('#tabs').style.display = '';
  if (!state.ready) { app.innerHTML = '<div class="empty">Carregando…</div>'; return; }
  ({ inicio: vInicio, estoque: vEstoque, compras: vCompras, eventos: vEventos, orcamento: vOrcamento, config: vConfig })[tab]();
}

// ---------------------------------------------------------------- login
function renderLogin() {
  app.innerHTML = `<div class="login card"><h2>Entrar</h2>
    <p class="muted small">Use o e-mail e a senha cadastrados para a equipe.</p>
    <form id="fLogin"><label class="f">E-mail<input type="email" name="email" autocomplete="username" required></label>
    <label class="f">Senha<input type="password" name="senha" autocomplete="current-password" required></label>
    <button class="btn" style="width:100%">Entrar</button></form></div>`;
  $('#fLogin').onsubmit = e => {
    e.preventDefault(); const f = e.target;
    SupaStore.entrar(f.email.value.trim(), f.senha.value)
      .catch(err => toast(/invalid login|credentials/i.test(err.message) ? 'E-mail ou senha incorretos' : /confirm/i.test(err.message) ? 'E-mail ainda não confirmado (veja o LEIAME)' : err.message));
  };
}

// ---------------------------------------------------------------- INÍCIO
let periodo = 'mes';
function noPeriodo(data) {
  if (!data) return false;
  const h = hoje();
  if (periodo === 'mes') return data.slice(0, 7) === h.slice(0, 7);
  if (periodo === '3m') { const d = new Date(); d.setMonth(d.getMonth() - 2, 1); return data >= d.toISOString().slice(0, 7) + '-01'; }
  if (periodo === 'ano') return data.slice(0, 4) === h.slice(0, 4);
  return true;
}
function barras(pares, fmt = brl) {
  if (!pares.length) return '<div class="empty small">Sem dados no período</div>';
  const max = Math.max(...pares.map(p => p[1]), 1);
  return pares.map(([k, v]) => `<div style="margin:9px 0"><div style="display:flex;justify-content:space-between;font-size:14px"><span>${esc(k)}</span><b class="num">${fmt(v)}</b></div><div class="bar"><i style="width:${(v / max * 100).toFixed(1)}%"></i></div></div>`).join('');
}
function vInicio() {
  const P = state.produtos;
  const valEst = cat => P.filter(p => !cat || p.categoria === cat).reduce((s, p) => s + Math.max(0, p.estoque || 0) * (p.custoMedio || 0), 0);
  const compras = state.compras.filter(c => noPeriodo(c.data));
  const gasto = compras.reduce((s, c) => s + (c.total || 0), 0);
  const gCat = { bebida: 0, componente: 0 }, gLocal = {};
  compras.forEach(c => {
    gLocal[c.local || 'Sem local'] = (gLocal[c.local || 'Sem local'] || 0) + (c.total || 0);
    c.itens.forEach(it => { const cat = prod(it.produtoId)?.categoria || 'componente'; gCat[cat] += it.qtd * it.valorUnit; });
  });
  const evs = state.eventos.filter(e => noPeriodo(e.data));
  const fat = evs.reduce((s, e) => s + (Number(e.preco) || 0), 0);
  const realizados = evs.filter(e => e.status === 'realizado');
  const lucro = realizados.reduce((s, e) => s + lucroEvento(e), 0);
  const baixos = P.filter(p => (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo);
  const prox = state.eventos.filter(e => e.data >= hoje() && e.status !== 'realizado').sort((a, b) => a.data.localeCompare(b.data)).slice(0, 5);
  const meses = {}; for (let i = 5; i >= 0; i--) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); meses[d.toISOString().slice(0, 7)] = 0; }
  state.compras.forEach(c => { const k = (c.data || '').slice(0, 7); if (k in meses) meses[k] += c.total || 0; });
  const nomeP = { mes: 'este mês', '3m': 'últimos 3 meses', ano: 'este ano', tudo: 'todo o período' }[periodo];

  app.innerHTML = `
  ${installBanner()}
  ${!P.length ? `<div class="card"><b>Bem-vindo!</b><p class="small muted">Comece cadastrando os itens do estoque. Para agilizar, carregue uma lista de itens comuns de open bar e ajuste depois.</p><button class="btn acc" data-act="seed">Carregar itens comuns</button></div>` : ''}
  <div class="chips">${[['mes', 'Este mês'], ['3m', '3 meses'], ['ano', 'Ano'], ['tudo', 'Tudo']].map(([k, l]) => `<button class="chip ${periodo === k ? 'on' : ''}" data-per="${k}">${l}</button>`).join('')}</div>
  <div class="grid">
    <div class="kpi"><div class="l">Gasto em compras</div><div class="v">${brl(gasto)}</div><div class="s">${compras.length} compra(s) · ${nomeP}</div></div>
    <div class="kpi"><div class="l">Valor em estoque</div><div class="v">${brl(valEst())}</div><div class="s">${P.length} itens cadastrados</div></div>
    <div class="kpi"><div class="l">Eventos</div><div class="v">${evs.length}</div><div class="s">${brl(fat)} cobrados</div></div>
    <div class="kpi"><div class="l">Lucro (realizados)</div><div class="v ${lucro < 0 ? 'neg' : ''}">${brl(lucro)}</div><div class="s">${realizados.length} evento(s) realizado(s)</div></div>
  </div>
  <h3>Estoque agora</h3>
  <div class="card">
    <div style="display:flex;justify-content:space-between"><span><span class="tag beb">Bebidas</span> ${P.filter(p => p.categoria === 'bebida').length} itens</span><b class="num">${brl(valEst('bebida'))}</b></div>
    <div style="display:flex;justify-content:space-between;margin-top:8px"><span><span class="tag comp">Componentes</span> ${P.filter(p => p.categoria === 'componente').length} itens</span><b class="num">${brl(valEst('componente'))}</b></div>
    ${baixos.length ? `<div class="note" style="margin:12px 0 0"><b>⚠️ Estoque baixo:</b> ${baixos.map(p => esc(p.nome) + ' (' + fmtN(p.estoque) + ' ' + esc(p.unidade) + ')').join(', ')}</div>` : ''}
  </div>
  <h3>Próximos eventos</h3>
  <div class="list">${prox.length ? prox.map(rowEvento).join('') : '<div class="empty small">Nenhum evento agendado</div>'}</div>
  <h3>Gasto: bebida x componentes · ${nomeP}</h3>
  <div class="card">${barras([['Bebidas', gCat.bebida], ['Componentes', gCat.componente]].filter(x => x[1] > 0))}</div>
  <h3>Gasto por local de compra · ${nomeP}</h3>
  <div class="card">${barras(Object.entries(gLocal).sort((a, b) => b[1] - a[1]))}</div>
  <h3>Compras nos últimos 6 meses</h3>
  <div class="card">${barras(Object.entries(meses).map(([k, v]) => [fmtMes(k), v]).filter((x, i, a) => a.slice(0, i + 1).some(y => y[1] > 0)))}</div>`;
  $$('[data-per]').forEach(b => b.onclick = () => { periodo = b.dataset.per; render(); });
  bindCommon();
}

// ---------------------------------------------------------------- ESTOQUE
let filtroEst = 'todos', buscaEst = '';
function vEstoque() {
  app.innerHTML = `<h2>Estoque</h2>
    <div class="chips">${[['todos', 'Todos'], ['bebida', 'Bebidas'], ['componente', 'Componentes'], ['baixo', 'Estoque baixo']].map(([k, l]) => `<button class="chip ${filtroEst === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    <input class="search" id="busca" placeholder="Buscar item…" value="${esc(buscaEst)}">
    <div id="lista"></div>
    <button class="fab" data-act="novoProd">＋ Item</button>`;
  const desenha = () => {
    let P = [...state.produtos].sort((a, b) => a.nome.localeCompare(b.nome));
    if (filtroEst === 'baixo') P = P.filter(p => (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo);
    else if (filtroEst !== 'todos') P = P.filter(p => p.categoria === filtroEst);
    if (buscaEst) P = P.filter(p => p.nome.toLowerCase().includes(buscaEst.toLowerCase()));
    const tot = P.reduce((s, p) => s + Math.max(0, p.estoque || 0) * (p.custoMedio || 0), 0);
    $('#lista').innerHTML = P.length ? `<div class="small muted" style="margin:0 2px 8px">${P.length} itens · valor estimado ${brl(tot)}</div><div class="list">${P.map(p => {
      const baixo = (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo;
      return `<div class="row" data-prod="${p.id}"><div class="main"><div class="t">${esc(p.nome)}</div><div class="d"><span class="tag ${p.categoria === 'bebida' ? 'beb' : 'comp'}">${p.categoria === 'bebida' ? 'Bebida' : 'Componente'}</span> ${p.custoMedio ? brl(p.custoMedio) + '/' + esc(p.unidade) : 'sem custo'}</div></div>
      <div class="r"><div class="num"><b class="${(p.estoque || 0) < 0 ? 'neg' : ''}">${fmtN(p.estoque)}</b> ${esc(p.unidade)}</div>${baixo ? '<span class="tag low">baixo</span>' : `<div class="d">${brl(Math.max(0, p.estoque || 0) * (p.custoMedio || 0))}</div>`}</div></div>`;
    }).join('')}</div>` : (state.produtos.length ? '<div class="empty">Nenhum item encontrado</div>' :
      `<div class="card empty">Nenhum item cadastrado.<div class="btns" style="justify-content:center"><button class="btn acc" data-act="seed">Carregar itens comuns</button></div></div>`);
    $$('[data-prod]', app).forEach(r => r.onclick = () => formProduto(prod(r.dataset.prod)));
    bindCommon();
  };
  $$('[data-f]').forEach(b => b.onclick = () => { filtroEst = b.dataset.f; render(); });
  $('#busca').oninput = e => { buscaEst = e.target.value; desenha(); };
  desenha();
}

function formProduto(p, onSaved) {
  const novo = !p; p = p || { categoria: 'bebida', unidade: 'garrafa' };
  const hist = novo ? [] : state.compras.flatMap(c => c.itens.filter(i => i.produtoId === p.id).map(i => ({ data: c.data, local: c.local, qtd: i.qtd, v: i.valorUnit }))).sort((a, b) => b.data.localeCompare(a.data));
  const menor = hist.filter(h => h.v > 0).sort((a, b) => a.v - b.v)[0];
  openSheet(novo ? 'Novo item' : 'Editar item', `
    <form id="fp">
      <label class="f">Nome<input name="nome" required value="${esc(p.nome)}" placeholder="Ex.: Vodka Smirnoff 998ml"></label>
      <div class="two"><label class="f">Categoria<select name="categoria"><option value="bebida" ${p.categoria === 'bebida' ? 'selected' : ''}>Bebida</option><option value="componente" ${p.categoria === 'componente' ? 'selected' : ''}>Componente</option></select></label>
      <label class="f">Unidade<select name="unidade">${UNIDADES.map(u => `<option ${p.unidade === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label></div>
      <label class="f" id="lvol">Volume de cada unidade (ml)<input name="volumeMl" inputmode="numeric" value="${inNum(p.volumeMl)}" placeholder="Ex.: 1000 — usado no cálculo de doses"></label>
      <div class="three"><label class="f">Em estoque<input name="estoque" inputmode="decimal" value="${inNum(p.estoque)}" placeholder="0"></label>
      <label class="f">Mínimo<input name="minimo" inputmode="decimal" value="${inNum(p.minimo)}" placeholder="0"></label>
      <label class="f">Custo/unid. (R$)<input name="custoMedio" inputmode="decimal" value="${inNum(p.custoMedio)}" placeholder="0,00"></label></div>
      <p class="small muted" style="margin-top:-4px">O estoque e o custo se atualizam sozinhos com as compras e eventos. Edite aqui só para corrigir após uma contagem.</p>
      ${hist.length ? `<h3>Histórico de compras</h3>${menor ? `<p class="small">Menor preço pago: <b>${brl(menor.v)}</b> em ${esc(menor.local || '—')} (${fmtD(menor.data)})</p>` : ''}
        <div class="list">${hist.slice(0, 8).map(h => `<div class="row" style="cursor:default"><div class="main"><div class="t">${esc(h.local || 'Sem local')}</div><div class="d">${fmtD(h.data)}</div></div><div class="r">${fmtN(h.qtd)} × ${brl(h.v)}</div></div>`).join('')}</div>` : ''}
      <div class="btns"><button class="btn" style="flex:1">Salvar</button>${novo ? '' : '<button type="button" class="btn danger" id="del">Excluir</button>'}</div>
    </form>`, (el, sh) => {
    const f = $('#fp', el);
    const tv = () => $('#lvol', el).style.display = f.categoria.value === 'bebida' ? '' : 'none'; f.categoria.onchange = tv; tv();
    f.onsubmit = e => {
      e.preventDefault();
      const d = { nome: f.nome.value.trim(), categoria: f.categoria.value, unidade: f.unidade.value, volumeMl: num(f.volumeMl.value), estoque: num(f.estoque.value), minimo: num(f.minimo.value), custoMedio: num(f.custoMedio.value) };
      if (!d.nome) return;
      let id;
      if (novo) id = store.add('produtos', { ...d, criadoEm: Date.now() }); else { id = p.id; store.update('produtos', p.id, d); }
      sh.close(); toast('Item salvo');
      if (onSaved) onSaved(id, { ...d, id });
    };
    if (!novo) $('#del', el).onclick = () => {
      if (!confirm('Excluir "' + p.nome + '"? As compras e eventos antigos continuam com o nome registrado.')) return;
      store.batch(() => {
        store.remove('produtos', p.id);
        const cfg = { ...state.config, mix: (state.config.mix || []).filter(m => m.produtoId !== p.id), componentes: (state.config.componentes || []).filter(c => c.produtoId !== p.id) };
        store.saveConfig(cfg);
      });
      sh.close(); toast('Item excluído');
    };
  });
}

// ---------------------------------------------------------------- editor de itens (compra / evento)
function itemsEditor(box, itens, mode, onChange) {
  const extra = {};
  const lista = () => { const P = [...state.produtos]; Object.values(extra).forEach(x => { if (!prod(x.id)) P.push(x); }); return P.sort((a, b) => a.nome.localeCompare(b.nome)); };
  const getP = id => prod(id) || extra[id];
  const opts = sel => {
    const P = lista();
    const g = (cat, lbl) => `<optgroup label="${lbl}">${P.filter(p => p.categoria === cat).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.nome)} (${esc(p.unidade)})</option>`).join('')}</optgroup>`;
    const orf = sel && !getP(sel) ? `<option value="${sel}" selected>${esc(itens.find(i => i.produtoId === sel)?.nome || 'Item excluído')}</option>` : '';
    return `<option value="">Escolha o item…</option>${orf}${g('bebida', 'Bebidas')}${g('componente', 'Componentes')}<option value="__novo">➕ Cadastrar novo item…</option>`;
  };
  const rowHtml = it => mode === 'compra'
    ? `<div class="it"><select data-k="p">${opts(it.produtoId)}</select><div class="g">
        <div><small>Quantidade</small><input data-k="q" inputmode="decimal" value="${inNum(it.qtd)}"></div>
        <div><small>Valor unit. (R$)</small><input data-k="u" inputmode="decimal" value="${inNum(it.valorUnit)}"></div>
        <div><small>Total (R$)</small><input data-k="s" inputmode="decimal" value="${inNum(r2((it.qtd || 0) * (it.valorUnit || 0)))}"></div>
        <button type="button" class="rm" aria-label="Remover">✕</button></div></div>`
    : `<div class="it" data-cu="${it.custoUnit || ''}" data-pid="${it.produtoId || ''}"><select data-k="p">${opts(it.produtoId)}</select><div class="g ev">
        <div><small>Quantidade</small><input data-k="q" inputmode="decimal" value="${inNum(it.qtd)}"></div>
        <div><small>Custo</small><div class="small num" data-k="info" style="padding:9px 0"></div></div>
        <button type="button" class="rm" aria-label="Remover">✕</button></div></div>`;
  box.innerHTML = `<div class="items"></div><button type="button" class="btn sec sm" data-add>＋ Adicionar item</button>`;
  const wrap = $('.items', box);
  const custoDe = row => { const pid = row.querySelector('[data-k=p]').value; return (row.dataset.pid === pid && row.dataset.cu) ? num(row.dataset.cu) : (getP(pid)?.custoMedio || 0); };
  const atualizaInfo = row => {
    if (mode !== 'evento') return;
    const p = getP(row.querySelector('[data-k=p]').value); const q = num(row.querySelector('[data-k=q]').value);
    row.querySelector('[data-k=info]').innerHTML = p ? `${brl(q * custoDe(row))}<br><span class="muted">estoque: ${fmtN(p.estoque)}</span>` : '—';
  };
  const bind = row => {
    const sel = row.querySelector('[data-k=p]'), q = row.querySelector('[data-k=q]'), u = row.querySelector('[data-k=u]'), s = row.querySelector('[data-k=s]');
    let prev = sel.value;
    sel.onchange = () => {
      if (sel.value === '__novo') {
        sel.value = prev;
        formProduto(null, (id, obj) => { extra[id] = obj; $$('[data-k=p]', wrap).forEach(x => { const v = x === sel ? id : x.value; x.innerHTML = opts(v); }); prev = id; sel.dispatchEvent(new Event('change')); });
        return;
      }
      prev = sel.value; const p = getP(sel.value);
      if (mode === 'compra' && p && !num(u.value)) { const v = p.ultimoPreco || p.custoMedio || 0; if (v) { u.value = inNum(v); s.value = inNum(r2(num(q.value) * v)); } }
      if (q && !num(q.value)) q.focus();
      atualizaInfo(row); onChange && onChange();
    };
    if (mode === 'compra') {
      q.oninput = () => { s.value = inNum(r2(num(q.value) * num(u.value))); onChange(); };
      u.oninput = () => { s.value = inNum(r2(num(q.value) * num(u.value))); onChange(); };
      s.oninput = () => { const qq = num(q.value); if (qq) u.value = inNum(r3(num(s.value) / qq)); onChange(); };
    } else q.oninput = () => { atualizaInfo(row); onChange && onChange(); };
    row.querySelector('.rm').onclick = () => { row.remove(); onChange && onChange(); };
    atualizaInfo(row);
  };
  const addRow = it => { const t = document.createElement('div'); t.innerHTML = rowHtml(it); const row = t.firstElementChild; wrap.appendChild(row); bind(row); return row; };
  (itens.length ? itens : [{}]).forEach(addRow);
  $('[data-add]', box).onclick = () => { addRow({}).querySelector('select').focus(); };
  return {
    read() {
      return $$('.it', wrap).map(row => {
        const pid = row.querySelector('[data-k=p]').value; if (!pid || pid === '__novo') return null;
        const p = getP(pid); const q = num(row.querySelector('[data-k=q]').value); if (!(q > 0)) return null;
        const nome = p?.nome || itens.find(i => i.produtoId === pid)?.nome || '';
        return mode === 'compra' ? { produtoId: pid, nome, qtd: r3(q), valorUnit: r3(num(row.querySelector('[data-k=u]').value)) }
          : { produtoId: pid, nome, qtd: r3(q), custoUnit: r3(custoDe(row)) };
      }).filter(Boolean);
    },
    set(novos) { wrap.innerHTML = ''; (novos.length ? novos : [{}]).forEach(addRow); onChange && onChange(); }
  };
}

// ---------------------------------------------------------------- COMPRAS
let buscaCompra = '';
function vCompras() {
  app.innerHTML = `<h2>Compras</h2><input class="search" id="busca" placeholder="Buscar por local ou item…" value="${esc(buscaCompra)}"><div id="lista"></div>
    <button class="fab" data-act="novaCompra">＋ Compra</button>`;
  const desenha = () => {
    const b = buscaCompra.toLowerCase();
    const C = state.compras.filter(c => !b || (c.local || '').toLowerCase().includes(b) || c.itens.some(i => (i.nome || '').toLowerCase().includes(b)))
      .sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.criadoEm || 0) - (a.criadoEm || 0));
    if (!C.length) { $('#lista').innerHTML = `<div class="card empty">${state.compras.length ? 'Nenhuma compra encontrada' : 'Nenhuma compra registrada ainda.<br>Toque em <b>＋ Compra</b> para registrar o que foi comprado, onde e quanto custou.'}</div>`; return; }
    const grupos = {}; C.forEach(c => (grupos[(c.data || '').slice(0, 7)] ||= []).push(c));
    $('#lista').innerHTML = Object.entries(grupos).map(([m, cs]) => `<h3 style="display:flex;justify-content:space-between"><span>${m ? fmtMes(m) : 'Sem data'}</span><span class="num">${brl(cs.reduce((s, c) => s + (c.total || 0), 0))}</span></h3>
      <div class="list">${cs.map(c => `<div class="row" data-c="${c.id}"><div class="main"><div class="t">${esc(c.local || 'Sem local')}</div><div class="d">${fmtD(c.data)} · ${esc(c.itens.map(i => i.nome).slice(0, 3).join(', '))}${c.itens.length > 3 ? '…' : ''}</div></div><div class="r"><b>${brl(c.total)}</b><div class="d">${c.itens.length} item(ns)</div></div></div>`).join('')}</div>`).join('');
    $$('[data-c]', app).forEach(r => r.onclick = () => formCompra(state.compras.find(c => c.id === r.dataset.c)));
  };
  $('#busca').oninput = e => { buscaCompra = e.target.value; desenha(); };
  desenha(); bindCommon();
}
function formCompra(c) {
  const novo = !c; c = c || { data: hoje(), local: '', itens: [] };
  const locais = [...new Set(state.compras.map(x => x.local).filter(Boolean))].sort();
  openSheet(novo ? 'Nova compra' : 'Editar compra', `
    <form id="fc">
      <div class="two"><label class="f">Data<input type="date" name="data" value="${esc(c.data)}" required></label>
      <label class="f">Local da compra<input name="local" list="locais" value="${esc(c.local)}" placeholder="Ex.: Atacadão"></label></div>
      <datalist id="locais">${locais.map(l => `<option value="${esc(l)}">`).join('')}</datalist>
      <h3>Itens comprados</h3><div id="itens"></div>
      <div class="total"><span>Total</span><span id="tot" class="num"></span></div>
      <label class="f">Observação<input name="obs" value="${esc(c.obs)}" placeholder="Opcional"></label>
      <div class="btns"><button class="btn" style="flex:1">Salvar compra</button>${novo ? '' : '<button type="button" class="btn danger" id="del">Excluir</button>'}</div>
      <p class="small muted">Ao salvar, as quantidades entram no estoque e o custo médio de cada item é atualizado.</p>
    </form>`, (el, sh) => {
    const f = $('#fc', el);
    const tot = () => $('#tot', el).textContent = brl(ed.read().reduce((s, i) => s + i.qtd * i.valorUnit, 0));
    const ed = itemsEditor($('#itens', el), c.itens, 'compra', tot); tot();
    f.onsubmit = e => {
      e.preventDefault();
      const itens = ed.read(); if (!itens.length) return toast('Adicione pelo menos um item com quantidade');
      const nova = { data: f.data.value, local: f.local.value.trim(), itens, total: r2(itens.reduce((s, i) => s + i.qtd * i.valorUnit, 0)), obs: f.obs.value.trim(), criadoEm: c.criadoEm || Date.now(), por: state.user?.email || '' };
      salvarCompra(novo ? null : c, nova); sh.close(); toast('Compra salva');
    };
    if (!novo) $('#del', el).onclick = () => { if (confirm('Excluir esta compra? As quantidades saem do estoque.')) { excluirCompra(c); sh.close(); toast('Compra excluída'); } };
  });
}

// ---------------------------------------------------------------- EVENTOS
let filtroEv = 'prox';
const STATUS = { orcamento: ['Orçamento', 'orc'], confirmado: ['Confirmado', 'conf'], realizado: ['Realizado', 'real'] };
function rowEvento(e) {
  const st = STATUS[e.status] || STATUS.orcamento; const l = lucroEvento(e);
  return `<div class="row" data-ev="${e.id}"><div class="main"><div class="t">${esc(e.nome || 'Evento')}</div><div class="d">${fmtD(e.data)} · ${e.convidados || 0} conv. ${e.cliente ? '· ' + esc(e.cliente) : ''}</div><span class="tag ${st[1]}">${st[0]}</span> ${e.baixado ? '<span class="tag ok">estoque baixado</span>' : ''}</div>
    <div class="r"><b>${brl(e.preco)}</b><div class="d ${l < 0 ? 'neg' : 'pos'}">lucro ${brl(l)}</div></div></div>`;
}
function vEventos() {
  let E = [...state.eventos];
  if (filtroEv === 'prox') E = E.filter(e => e.status !== 'realizado').sort((a, b) => (a.data || '').localeCompare(b.data || ''));
  else if (filtroEv === 'real') E = E.filter(e => e.status === 'realizado').sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  else E.sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  const real = state.eventos.filter(e => e.status === 'realizado');
  app.innerHTML = `<h2>Eventos</h2>
    <div class="chips">${[['prox', 'A realizar'], ['real', 'Realizados'], ['todos', 'Todos']].map(([k, l]) => `<button class="chip ${filtroEv === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    ${filtroEv === 'real' && real.length ? `<div class="grid" style="margin-bottom:12px"><div class="kpi"><div class="l">Faturado</div><div class="v">${brl(real.reduce((s, e) => s + (Number(e.preco) || 0), 0))}</div></div><div class="kpi"><div class="l">Lucro total</div><div class="v">${brl(real.reduce((s, e) => s + lucroEvento(e), 0))}</div></div></div>` : ''}
    <div class="list">${E.length ? E.map(rowEvento).join('') : '<div class="empty">Nenhum evento aqui.<br>Crie um em <b>＋ Evento</b> ou a partir de um orçamento.</div>'}</div>
    <button class="fab" data-act="novoEvento">＋ Evento</button>`;
  $$('[data-f]').forEach(b => b.onclick = () => { filtroEv = b.dataset.f; render(); });
  bindCommon();
}
function formEvento(ev, preset) {
  const novo = !ev; ev = ev || { data: hoje(), status: 'orcamento', convidados: 100, horas: 5, itens: [], ...(preset || {}) };
  openSheet(novo ? 'Novo evento' : 'Evento', `
    <form id="fe">
      <label class="f">Nome do evento<input name="nome" required value="${esc(ev.nome)}" placeholder="Ex.: Casamento Ana e João"></label>
      <div class="two"><label class="f">Cliente<input name="cliente" value="${esc(ev.cliente)}"></label><label class="f">Data<input type="date" name="data" value="${esc(ev.data)}"></label></div>
      <label class="f">Local do evento<input name="local" value="${esc(ev.local)}"></label>
      <div class="three"><label class="f">Convidados<input name="convidados" inputmode="numeric" value="${inNum(ev.convidados)}"></label>
      <label class="f">Horas<input name="horas" inputmode="decimal" value="${inNum(ev.horas)}"></label>
      <label class="f">Situação<select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${ev.status === k ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></label></div>
      <div class="two"><label class="f">Valor cobrado (R$)<input name="preco" inputmode="decimal" value="${inNum(ev.preco)}"></label>
      <label class="f">Outros custos (R$)<input name="outrosCustos" inputmode="decimal" value="${inNum(ev.outrosCustos)}" placeholder="equipe, transporte…"></label></div>
      <h3>Bebidas e componentes usados</h3>
      <div id="itens"></div>
      <button type="button" class="btn sec sm" id="auto" style="margin-top:6px">🧮 Calcular itens pela regra do orçamento</button>
      <div class="card" style="margin-top:12px" id="res"></div>
      <label class="f">Observação<input name="obs" value="${esc(ev.obs)}"></label>
      <div class="btns"><button class="btn" style="flex:1">Salvar</button>
        ${novo ? '' : `<button type="button" class="btn acc" id="baixa">${ev.baixado ? 'Desfazer baixa' : 'Dar baixa no estoque'}</button><button type="button" class="btn danger" id="del">Excluir</button>`}</div>
      <p class="small muted">"Dar baixa" tira do estoque as quantidades usadas no evento. Faça isso depois do evento, com as quantidades reais.</p>
    </form>`, (el, sh) => {
    const f = $('#fe', el);
    const res = () => {
      const tmp = { preco: num(f.preco.value), outrosCustos: num(f.outrosCustos.value), itens: ed.read() };
      const ci = custoItens(tmp), l = lucroEvento(tmp);
      const beb = tmp.itens.filter(i => prod(i.produtoId)?.categoria === 'bebida').reduce((s, i) => s + i.qtd * i.custoUnit, 0);
      $('#res', el).innerHTML = `<div style="display:flex;justify-content:space-between"><span>Custo com bebidas</span><b class="num">${brl(beb)}</b></div>
        <div style="display:flex;justify-content:space-between"><span>Custo com componentes</span><b class="num">${brl(ci - beb)}</b></div>
        <div style="display:flex;justify-content:space-between"><span>Outros custos</span><b class="num">${brl(tmp.outrosCustos)}</b></div>
        <div class="total" style="border-top:1px solid var(--line);margin-top:6px"><span>Lucro</span><span class="${l < 0 ? 'neg' : 'pos'}">${brl(l)}</span></div>
        ${tmp.preco ? `<div class="small muted">Margem sobre o valor cobrado: ${fmtN(l / tmp.preco * 100, 1)}%</div>` : ''}`;
    };
    const ed = itemsEditor($('#itens', el), ev.itens || [], 'evento', res);
    ['preco', 'outrosCustos'].forEach(n => f[n].oninput = res); res();
    $('#auto', el).onclick = () => {
      if (!state.config.componentes?.length && !state.config.mix?.length) return toast('Configure as regras do orçamento primeiro (⚙️)');
      const o = { convidados: num(f.convidados.value), horas: num(f.horas.value), perc: state.config.percBebem, mix: state.config.mix, outros: 0, margem: 0 };
      const r = calcOrcamento(o, state.config);
      ed.set(r.lista.map(l => ({ produtoId: l.p.id, nome: l.p.nome, qtd: l.qtd, custoUnit: l.p.custoMedio || 0 })));
      toast('Itens calculados — ajuste se precisar');
    };
    const coleta = () => ({ nome: f.nome.value.trim(), cliente: f.cliente.value.trim(), data: f.data.value, local: f.local.value.trim(), convidados: num(f.convidados.value), horas: num(f.horas.value), status: f.status.value, preco: num(f.preco.value), outrosCustos: num(f.outrosCustos.value), itens: ed.read(), obs: f.obs.value.trim(), baixado: !!ev.baixado, criadoEm: ev.criadoEm || Date.now(), por: ev.por || state.user?.email || '' });
    f.onsubmit = e => { e.preventDefault(); salvarEvento(novo ? null : ev, coleta()); sh.close(); toast('Evento salvo'); };
    if (!novo) {
      $('#baixa', el).onclick = () => {
        const d = coleta();
        if (!ev.baixado) {
          if (!d.itens.length) return toast('Adicione os itens usados no evento');
          if (!confirm('Tirar do estoque os itens deste evento?')) return;
          d.baixado = true; if (d.status !== 'realizado') d.status = 'realizado';
        } else { if (!confirm('Devolver ao estoque os itens deste evento?')) return; d.baixado = false; }
        salvarEvento(ev, d); sh.close(); toast(d.baixado ? 'Estoque atualizado' : 'Baixa desfeita');
      };
      $('#del', el).onclick = () => { if (confirm('Excluir este evento?' + (ev.baixado ? ' Os itens voltam para o estoque.' : ''))) { excluirEvento(ev); sh.close(); toast('Evento excluído'); } };
    }
  });
}

// ---------------------------------------------------------------- ORÇAMENTO
let orc = null;
function vOrcamento() {
  const cfg = state.config;
  if (!orc) orc = { nome: '', convidados: 100, horas: 5, perc: cfg.percBebem, margem: cfg.margem, outros: 0, mix: JSON.parse(JSON.stringify(cfg.mix || [])) };
  const beb = state.produtos.filter(p => p.categoria === 'bebida').sort((a, b) => a.nome.localeCompare(b.nome));
  app.innerHTML = `<h2>Orçamento de open bar</h2>
    ${!state.produtos.length ? `<div class="note">Cadastre os itens do estoque primeiro (ou <a href="#" data-act="seed">carregue os itens comuns</a>) para o cálculo funcionar.</div>` : ''}
    <div class="card">
      <div class="three"><label class="f">Convidados<input id="o_conv" inputmode="numeric" value="${inNum(orc.convidados)}"></label>
      <label class="f">Horas de festa<input id="o_horas" inputmode="decimal" value="${inNum(orc.horas)}"></label>
      <label class="f">% que bebe álcool<input id="o_perc" inputmode="numeric" value="${inNum(orc.perc)}"></label></div>
      <h3 style="margin-top:4px">Bebidas do pacote (divisão das doses)</h3>
      <div id="mix">${(orc.mix || []).map((m, i) => `<div style="display:grid;grid-template-columns:1fr 90px auto;gap:6px;margin-bottom:6px">
        <select data-mi="${i}" style="padding:9px;border:1px solid var(--line);border-radius:9px;background:var(--field);color:var(--ink)">${beb.map(p => `<option value="${p.id}" ${p.id === m.produtoId ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select>
        <input data-mp="${i}" inputmode="numeric" value="${inNum(m.perc)}" style="padding:9px;border:1px solid var(--line);border-radius:9px;background:var(--field);color:var(--ink)" aria-label="Porcentagem">
        <button class="rm" data-mr="${i}" style="border:0;background:var(--t-bad);color:var(--bad);border-radius:9px;padding:0 11px">✕</button></div>`).join('')}</div>
      <div class="btns" style="margin-top:4px"><button class="btn sec sm" id="mixAdd" ${beb.length ? '' : 'disabled'}>＋ Bebida</button><button class="btn sec sm" id="mixPad">Salvar como padrão</button></div>
      <div class="small muted" id="mixSoma" style="margin-top:6px"></div>
    </div>
    <div class="card"><div class="two"><label class="f">Outros custos (R$)<input id="o_outros" inputmode="decimal" value="${inNum(orc.outros)}" placeholder="equipe, transporte…"></label>
      <label class="f">Margem de lucro (%)<input id="o_margem" inputmode="numeric" value="${inNum(orc.margem)}"></label></div></div>
    <div id="out"></div>`;
  const out = () => {
    const r = calcOrcamento(orc, cfg);
    const soma = (orc.mix || []).reduce((s, m) => s + (Number(m.perc) || 0), 0);
    $('#mixSoma').innerHTML = orc.mix.length ? `Soma: <b class="${Math.round(soma) === 100 ? 'pos' : 'neg'}">${fmtN(soma, 1)}%</b>${Math.round(soma) === 100 ? '' : ' (o ideal é 100%)'}` : 'Adicione as bebidas que entram no pacote.';
    $('#out').innerHTML = `
      <div class="grid"><div class="kpi"><div class="l">Doses estimadas</div><div class="v">${fmtN(r.doses, 0)}</div><div class="s">${fmtN(r.dosesPP, 1)} por pessoa que bebe</div></div>
      <div class="kpi"><div class="l">Custo total</div><div class="v">${brl(r.total)}</div><div class="s">itens ${brl(r.custo)}</div></div>
      <div class="kpi"><div class="l">Preço sugerido</div><div class="v">${brl(r.preco)}</div><div class="s">margem ${fmtN(orc.margem, 0)}%</div></div>
      <div class="kpi"><div class="l">Por convidado</div><div class="v">${brl(r.porPessoa)}</div><div class="s">${orc.convidados || 0} convidados</div></div></div>
      ${r.avisos.length ? `<div class="note" style="margin-top:12px">${r.avisos.map(esc).join('<br>')}</div>` : ''}
      <h3>Lista de itens</h3>
      <div class="card scroll">${r.lista.length ? `<table class="t"><tr><th>Item</th><th>Precisa</th><th>Tem</th><th>Falta</th><th>Custo R$</th></tr>
        ${r.lista.map(l => `<tr><td>${esc(l.p.nome)}<div class="small muted">${esc(l.p.unidade)}</div></td><td>${fmtN(l.qtd)}</td><td>${fmtN(l.estoque)}</td><td class="${l.falta > 0 ? 'neg' : ''}"><b>${l.falta > 0 ? fmtN(l.falta) : '—'}</b></td><td>${money(l.custo)}</td></tr>`).join('')}
        <tr><td><b>Total</b></td><td></td><td></td><td></td><td><b>${money(r.custo)}</b></td></tr><tr><td colspan="4" class="small">Custo do que falta comprar</td><td class="small">${money(r.custoFalta)}</td></tr></table>` : '<div class="empty small">Configure as bebidas do pacote e as regras de componentes (⚙️ no topo).</div>'}</div>
      <div class="btns"><button class="btn" id="virarEv">Salvar como evento</button><button class="btn sec" id="share">Compartilhar lista do que falta</button><a class="btn sec" href="#config" style="text-decoration:none">Ajustar regras</a></div>
      <p class="small muted">Regra atual: ${cfg.dosesPrimeiraHora} doses na 1ª hora + ${cfg.dosesHoraSeguinte} por hora seguinte, para quem bebe; ${cfg.mlDose} ml por dose. São estimativas iniciais — ajuste com a experiência do seu pai.</p>`;
    $('#virarEv').onclick = () => formEvento(null, { convidados: orc.convidados, horas: orc.horas, preco: Math.round(r.preco), outrosCustos: orc.outros, itens: r.lista.map(l => ({ produtoId: l.p.id, nome: l.p.nome, qtd: l.qtd, custoUnit: l.p.custoMedio || 0 })) });
    $('#share').onclick = () => {
      const falt = r.lista.filter(l => l.falta > 0);
      const txt = `Lista de compras — open bar ${orc.convidados} convidados, ${orc.horas}h\n` + (falt.length ? falt.map(l => `• ${l.p.nome}: ${fmtN(l.falta)} ${l.p.unidade}`).join('\n') + `\nEstimativa: ${brl(r.custoFalta)}` : 'Tudo já está em estoque.');
      if (navigator.share) navigator.share({ text: txt }).catch(() => { });
      else navigator.clipboard?.writeText(txt).then(() => toast('Lista copiada'), () => alert(txt));
    };
  };
  const bindN = (id, k) => $(id).oninput = e => { orc[k] = num(e.target.value); out(); };
  bindN('#o_conv', 'convidados'); bindN('#o_horas', 'horas'); bindN('#o_perc', 'perc'); bindN('#o_outros', 'outros'); bindN('#o_margem', 'margem');
  $$('[data-mi]').forEach(s => s.onchange = () => { orc.mix[+s.dataset.mi].produtoId = s.value; out(); });
  $$('[data-mp]').forEach(s => s.oninput = () => { orc.mix[+s.dataset.mp].perc = num(s.value); out(); });
  $$('[data-mr]').forEach(b => b.onclick = () => { orc.mix.splice(+b.dataset.mr, 1); render(); });
  $('#mixAdd').onclick = () => { const usados = orc.mix.map(m => m.produtoId); const p = beb.find(x => !usados.includes(x.id)) || beb[0]; if (p) { orc.mix.push({ produtoId: p.id, perc: 0 }); render(); } };
  $('#mixPad').onclick = () => { store.saveConfig({ ...state.config, mix: JSON.parse(JSON.stringify(orc.mix)), percBebem: orc.perc, margem: orc.margem }); toast('Padrão salvo'); };
  out(); bindCommon();
}

// ---------------------------------------------------------------- TEMA (claro / escuro)
const TEMA_KEY = 'gestao_open_bar_tema';
function lerTema() { try { return localStorage.getItem(TEMA_KEY) || 'auto'; } catch (e) { return 'auto'; } }
function aplicarTema(t) {
  const root = document.documentElement;
  if (t === 'claro' || t === 'escuro') root.dataset.tema = t; else delete root.dataset.tema;
  const escuro = t === 'escuro' || (t === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  const meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.content = escuro ? '#0b1019' : '#1f2a44';
}
function salvarTema(t) { try { localStorage.setItem(TEMA_KEY, t); } catch (e) { } aplicarTema(t); }
if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => aplicarTema(lerTema()));
aplicarTema(lerTema());

// ---------------------------------------------------------------- CONFIGURAÇÕES
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (tab === 'inicio' || tab === 'config') render(); });
function installBanner() { return installEvt ? `<div class="card" style="display:flex;align-items:center;gap:10px"><div style="flex:1"><b>Instalar o app</b><div class="small muted">Fica com ícone na tela, como um app normal.</div></div><button class="btn acc" data-act="install">Instalar</button></div>` : ''; }
const NO_APK = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
function baixar(nome, conteudo, tipo) {
  if (NO_APK) {
    // dentro do APK não há pasta de downloads do navegador: copia o conteúdo para colar onde quiser
    const txt = String(conteudo).replace(/^\uFEFF/, '');
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Copiado! Cole numa planilha, no WhatsApp ou numa nota.'), () => toast('Não foi possível copiar'));
    else toast('Exportação disponível na versão do navegador');
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo })); a.download = nome;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const csvN = n => String(r3(n)).replace('.', ',');
const csvS = s => '"' + String(s ?? '').replace(/"/g, '""') + '"';
function vConfig() {
  const cfg = state.config;
  const P = [...state.produtos].sort((a, b) => a.nome.localeCompare(b.nome));
  const tema = lerTema();
  app.innerHTML = `<h2>Configurações</h2>
    ${installBanner()}
    <h3>Aparência</h3>
    <div class="card"><div class="tema">${[['claro', '☀️', 'Claro'], ['escuro', '🌙', 'Escuro'], ['auto', '📱', 'Automático']].map(([k, i, l]) => `<button type="button" class="${tema === k ? 'on' : ''}" data-tema="${k}"><span>${i}</span>${l}</button>`).join('')}</div>
      <p class="small muted" style="margin:8px 0 0">Automático segue o tema do celular ou do computador. A escolha vale para este aparelho.</p></div>
    <div class="card"><b>Sincronização</b><p class="small" style="margin:6px 0 0">${state.mode === 'local'
      ? 'Modo local: os dados ficam só neste aparelho. Para usar em vários celulares e no PC ao mesmo tempo, configure o Supabase (veja o LEIAME).'
      : `Conectado como <b>${esc(state.user?.email)}</b>. Os dados são compartilhados com todos da equipe e funcionam offline.`}</p>
      ${state.mode === 'cloud' ? '<div class="btns"><button class="btn sec sm" id="sair">Sair</button></div>' : ''}</div>
    <h3>Regras do orçamento</h3>
    <div class="card"><form id="fr">
      <div class="two"><label class="f">Doses na 1ª hora (por pessoa)<input name="dosesPrimeiraHora" inputmode="decimal" value="${inNum(cfg.dosesPrimeiraHora)}"></label>
      <label class="f">Doses por hora seguinte<input name="dosesHoraSeguinte" inputmode="decimal" value="${inNum(cfg.dosesHoraSeguinte)}"></label>
      <label class="f">% de convidados que bebem<input name="percBebem" inputmode="numeric" value="${inNum(cfg.percBebem)}"></label>
      <label class="f">ml por dose<input name="mlDose" inputmode="numeric" value="${inNum(cfg.mlDose)}"></label>
      <label class="f">Margem de lucro padrão (%)<input name="margem" inputmode="numeric" value="${inNum(cfg.margem)}"></label></div>
      <h3 style="margin-top:6px">Componentes e extras por evento</h3>
      <p class="small muted" style="margin-top:-4px">Quanto de cada item vai por convidado ou por dose. Ex.: gelo 1 kg por convidado; limão 0,03 kg por dose.</p>
      <div id="regras">${(cfg.componentes || []).map(regraHtml(P)).join('')}</div>
      <div class="btns"><button type="button" class="btn sec sm" id="addRegra" ${P.length ? '' : 'disabled'}>＋ Regra</button></div>
      <div class="btns"><button class="btn" style="flex:1">Salvar regras</button></div>
    </form></div>
    <h3>Dados</h3>
    <div class="card"><div class="btns" style="margin-top:0">
      <button class="btn sec sm" id="csvC">Exportar compras (planilha)</button>
      <button class="btn sec sm" id="csvE">Exportar estoque (planilha)</button>
      <button class="btn sec sm" id="csvEv">Exportar eventos (planilha)</button>
      <button class="btn sec sm" id="bkp">Baixar backup</button>
      <label class="btn sec sm" style="display:inline-block">Restaurar backup<input type="file" id="imp" accept=".json,application/json" hidden></label>
      <button class="btn sec sm" data-act="seed">Carregar itens comuns</button></div>
      <p class="small muted">${NO_APK ? 'No app instalado, exportar copia os dados: cole numa planilha (Google Planilhas/Excel) ou num bloco de notas.' : 'As planilhas abrem no Excel ou Google Planilhas.'}</p></div>`;
  $$('[data-tema]', app).forEach(b => b.onclick = () => { salvarTema(b.dataset.tema); render(); });
  const fr = $('#fr');
  const addRegra = r => { const t = document.createElement('div'); t.innerHTML = regraHtml(P)(r); const el = t.firstElementChild; $('#regras').appendChild(el); el.querySelector('.rm').onclick = () => el.remove(); };
  $$('#regras .rm').forEach(b => b.onclick = () => b.closest('.rg').remove());
  $('#addRegra').onclick = () => addRegra({ produtoId: P.find(p => p.categoria === 'componente')?.id || P[0]?.id, base: 'convidado', qtd: 1 });
  fr.onsubmit = e => {
    e.preventDefault();
    const componentes = $$('.rg', fr).map(el => ({ produtoId: el.querySelector('[data-r=p]').value, base: el.querySelector('[data-r=b]').value, qtd: num(el.querySelector('[data-r=q]').value) })).filter(x => x.produtoId && x.qtd > 0);
    const n = k => num(fr[k].value);
    store.saveConfig({ ...state.config, dosesPrimeiraHora: n('dosesPrimeiraHora'), dosesHoraSeguinte: n('dosesHoraSeguinte'), percBebem: n('percBebem'), mlDose: n('mlDose') || 50, margem: n('margem'), componentes });
    orc = null; toast('Regras salvas');
  };
  if ($('#sair')) $('#sair').onclick = () => SupaStore.sair();
  const stamp = hoje();
  $('#csvC').onclick = () => {
    const L = [['Data', 'Local', 'Item', 'Categoria', 'Quantidade', 'Unidade', 'Valor unitário', 'Subtotal', 'Registrado por'].join(';')];
    [...state.compras].sort((a, b) => (a.data || '').localeCompare(b.data || '')).forEach(c => c.itens.forEach(i => { const p = prod(i.produtoId); L.push([fmtD(c.data), csvS(c.local), csvS(i.nome), p?.categoria || '', csvN(i.qtd), p?.unidade || '', csvN(i.valorUnit), csvN(i.qtd * i.valorUnit), csvS(c.por)].join(';')); }));
    baixar('compras-' + stamp + '.csv', '\uFEFF' + L.join('\n'), 'text/csv');
  };
  $('#csvE').onclick = () => {
    const L = [['Item', 'Categoria', 'Unidade', 'Em estoque', 'Mínimo', 'Custo médio', 'Valor em estoque', 'Último local'].join(';')];
    P.forEach(p => L.push([csvS(p.nome), p.categoria, p.unidade, csvN(p.estoque || 0), csvN(p.minimo || 0), csvN(p.custoMedio || 0), csvN(Math.max(0, p.estoque || 0) * (p.custoMedio || 0)), csvS(p.ultimoLocal)].join(';')));
    baixar('estoque-' + stamp + '.csv', '\uFEFF' + L.join('\n'), 'text/csv');
  };
  $('#csvEv').onclick = () => {
    const L = [['Data', 'Evento', 'Cliente', 'Convidados', 'Horas', 'Situação', 'Valor cobrado', 'Custo itens', 'Outros custos', 'Lucro'].join(';')];
    [...state.eventos].sort((a, b) => (a.data || '').localeCompare(b.data || '')).forEach(e => L.push([fmtD(e.data), csvS(e.nome), csvS(e.cliente), e.convidados || 0, csvN(e.horas || 0), (STATUS[e.status] || STATUS.orcamento)[0], csvN(e.preco || 0), csvN(custoItens(e)), csvN(e.outrosCustos || 0), csvN(lucroEvento(e))].join(';')));
    baixar('eventos-' + stamp + '.csv', '\uFEFF' + L.join('\n'), 'text/csv');
  };
  $('#bkp').onclick = () => baixar('backup-open-bar-' + stamp + '.json', JSON.stringify({ versao: 1, produtos: state.produtos, compras: state.compras, eventos: state.eventos, config: state.config }, null, 1), 'application/json');
  $('#imp').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const d = JSON.parse(await file.text());
      if (!Array.isArray(d.produtos)) throw new Error('arquivo inválido');
      if (!confirm('Restaurar este backup? ' + (state.mode === 'local' ? 'Os dados atuais deste aparelho serão substituídos.' : 'Os registros do backup serão gravados na nuvem.'))) return;
      await store.importAll(d); toast('Backup restaurado');
    } catch (err) { toast('Não foi possível ler o backup: ' + err.message); }
  };
  bindCommon();
}
const regraHtml = P => r => `<div class="rg items"><div class="it"><select data-r="p">${P.map(p => `<option value="${p.id}" ${p.id === r.produtoId ? 'selected' : ''}>${esc(p.nome)} (${esc(p.unidade)})</option>`).join('')}</select>
  <div class="g ev" style="grid-template-columns:1fr 1.3fr auto"><div><small>Quantidade</small><input data-r="q" inputmode="decimal" value="${inNum(r.qtd)}"></div>
  <div><small>Por</small><select data-r="b"><option value="convidado" ${r.base === 'convidado' ? 'selected' : ''}>convidado</option><option value="dose" ${r.base === 'dose' ? 'selected' : ''}>dose servida</option></select></div>
  <button type="button" class="rm">✕</button></div></div></div>`;

// ---------------------------------------------------------------- ações comuns
function bindCommon() {
  $$('[data-act]', app).forEach(b => b.onclick = e => {
    e.preventDefault();
    const a = b.dataset.act;
    if (a === 'seed') carregarComuns();
    else if (a === 'novoProd') formProduto(null);
    else if (a === 'novaCompra') formCompra(null);
    else if (a === 'novoEvento') formEvento(null);
    else if (a === 'install' && installEvt) { installEvt.prompt(); installEvt.userChoice.finally(() => { installEvt = null; render(); }); }
  });
  $$('[data-ev]', app).forEach(r => r.onclick = () => formEvento(state.eventos.find(e => e.id === r.dataset.ev)));
}
$('#btnConfig').onclick = () => { location.hash = tab === 'config' ? '#inicio' : '#config'; };

// ---------------------------------------------------------------- início
$('#titulo').textContent = window.APP_NOME || 'Gestão Open Bar';
document.title = window.APP_NOME || 'Gestão Open Bar';
if (!NO_APK && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => { });
route();
if (window.SUPABASE_CONFIG && window.SUPABASE_CONFIG.url) {
  state.mode = 'cloud'; store = SupaStore; updSync();
  app.innerHTML = '<div class="empty">Conectando…</div>';
  SupaStore.init().catch(e => { app.innerHTML = `<div class="card"><b>Não foi possível conectar.</b><p class="small">${esc(e.message)}</p><p class="small muted">Verifique a internet e abra o app de novo.</p></div>`; });
} else LocalStore.init();

window.__app = { state, calcOrcamento }; // usado nos testes
})();
