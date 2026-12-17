/* Gestão WMix — app de estoque, compras, eventos e orçamento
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
const UNIDADES = ['garrafa', 'lata', 'un', 'pacote', 'bandeja', 'caixa', 'saco', 'fardo', 'kg', 'L'];
// unidades de embalagem: compra o pacote/bandeja/fardo, mas usa por unidade
const EMBALAGENS = ['pacote', 'bandeja', 'caixa', 'saco', 'fardo'];
const ehEmbalagem = u => EMBALAGENS.includes(u);
// "2 bandeja (≈ 40 un)"
const qtdTxt = p => `${fmtN(p.estoque)} ${esc(p.unidade)}${p.porEmbalagem > 0 && ehEmbalagem(p.unidade) ? ` <span class="muted small">(≈ ${fmtN((p.estoque || 0) * p.porEmbalagem)} un)</span>` : ''}`;
const discreta = u => !['kg', 'L'].includes(u);
const arred = (q, u) => discreta(u) ? Math.ceil(q - 1e-9) : Math.ceil(q * 10 - 1e-9) / 10;

let toastT;
function toast(msg) {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', 2600);
}

// ---------------------------------------------------------------- estado
const COLS = ['produtos', 'compras', 'eventos', 'gastos', 'historico', 'drinks', 'cotacoes'];
const OPCIONAIS = ['historico', 'drinks', 'cotacoes'];   // tabelas novas: se o banco ainda não tiver, o app segue funcionando
const DEFAULT_CONFIG = { dosesPrimeiraHora: 2, dosesHoraSeguinte: 1, percBebem: 80, mlDose: 50, margem: 100, mix: [], componentes: [] };
const state = { produtos: [], compras: [], eventos: [], gastos: [], historico: [], drinks: [], cotacoes: [], config: { ...DEFAULT_CONFIG }, user: null, mode: 'local', ready: false, pending: false, offline: !navigator.onLine, syncErro: '', acesso: null };
const prod = id => state.produtos.find(p => p.id === id);
// Interface de computador (programa do Windows ou tela larga)
const ehPC = () => document.body.classList.contains('pc');
const byNome = (a, b) => (a.nome || '').localeCompare(b.nome || '');
function nomeUsuario(u) {
  u = u || state.user; if (!u) return '';
  const n = (u.user_metadata && u.user_metadata.nome) || (u.email || '').split('@')[0];
  return String(n).trim().split(/\s+/)[0];
}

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
    try { const d = { config: state.config }; COLS.forEach(c => d[c] = state[c]); localStorage.setItem(this.key, JSON.stringify(d)); }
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
  if (window.supabase && window.supabase.createClient) return;   // já vem embutido no programa do Windows
  let err;
  for (const src of SB_LIBS) { try { await loadScript(src); if (window.supabase) return; } catch (e) { err = e; } }
  throw err || new Error('Biblioteca do Supabase indisponível');
}
// Mensagens de erro sempre em português simples. O texto técnico original fica guardado
// só para o "Contate o Bryan".
const ERROS_PT = [
  [/sou_membro|PGRST202|PGRST205|42P01|could not find the (function|table)|does not exist|schema cache/i, 'O banco de dados precisa ser atualizado (falta rodar o supabase.sql novo). Contate o Bryan.'],
  [/invalid login credentials/i, 'E-mail ou senha incorretos.'],
  [/already registered|already exists/i, 'Já existe uma conta com esse e-mail. Use a aba Entrar.'],
  [/password should be at least|weak password/i, 'A senha precisa ter pelo menos 6 caracteres.'],
  [/unable to validate email|invalid email|email address .* is invalid/i, 'Esse e-mail não parece válido.'],
  [/email not confirmed/i, 'Seu e-mail ainda não foi confirmado. Abra o link que chegou no seu e-mail.'],
  [/signups? not allowed|signup.*disabled/i, 'A criação de contas está desativada. Contate o Bryan.'],
  [/rate limit|too many/i, 'Muitas tentativas seguidas. Espere um minuto e tente de novo.'],
  [/jwt|token|session/i, 'Sua sessão precisa ser renovada. O app está tentando de novo sozinho.'],
  [/permission denied|row-level security|42501/i, 'Sem permissão para acessar os dados. Contate o Bryan.'],
  [/failed to fetch|network|load failed|timeout|fetcherror|err_|offline|internet/i, 'Sem conexão com a internet.']
];
const traduz = m => { m = String((m && m.message) || m || ''); for (const [r, t] of ERROS_PT) if (r.test(m)) return t; return 'Algo deu errado. Tente de novo em instantes.'; };
// erro de rede (sem internet, servidor inacessível) — esses o app resolve sozinho tentando de novo
const ehRede = e => {
  if (!e) return false;
  if (e.status === 0) return true;
  const t = String((e.name || '') + ' ' + (e.message || e) + ' ' + (e.details || ''));
  return !e.code && /fetch|network|load failed|timeout|retryable|ERR_|aborted|offline/i.test(t);
};
const tecnico = e => { try { return String((e && (e.message || e.error_description)) || e || '').slice(0, 300); } catch (x) { return ''; } };

// registros antigos ou incompletos não podem travar as telas
function normaliza(c, o) {
  if (c !== 'config' && (!o || typeof o !== 'object' || !Object.keys(o).length)) return null;   // registro vazio (linhas antigas do banco): ignora
  if (c === 'compras') return { ...o, itens: Array.isArray(o.itens) ? o.itens : [], total: Number(o.total) || 0, data: typeof o.data === 'string' ? o.data : '' };
  if (c === 'eventos') return { ...o, itens: Array.isArray(o.itens) ? o.itens : [], data: typeof o.data === 'string' ? o.data : '' };
  if (c === 'cotacoes') return o.produtoId && Number(o.valorUnit) > 0 ? { ...o, valorUnit: Number(o.valorUnit) } : null;
  if (c === 'drinks') return o.nome ? { ...o, itens: Array.isArray(o.itens) ? o.itens : [], alcoolico: o.alcoolico !== false } : null;
  if (c === 'produtos') return o.nome ? { ...o, categoria: o.categoria === 'bebida' ? 'bebida' : 'componente', unidade: o.unidade || 'un' } : null;
  return o;
}
const vazioSrv = () => ({ produtos: {}, compras: {}, eventos: {}, gastos: {}, historico: {}, drinks: {}, cotacoes: {}, config: {} });
const SupaStore = {
  sb: null, server: vazioSrv(), outbox: [], muted: false, flushing: false, started: false, chan: null, retryT: null, recT: null,
  K_OUT: 'gestao_open_bar_fila', K_CACHE: 'gestao_open_bar_cache',
  async init() {
    await loadSupabase();
    const c = window.SUPABASE_CONFIG;
    this.sb = window.supabase.createClient(c.url, c.anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
    try { this.outbox = JSON.parse(localStorage.getItem(this.K_OUT) || '[]'); } catch (e) { this.outbox = []; }
    this.sb.auth.onAuthStateChange((ev, session) => {
      if (ev === 'SIGNED_OUT') { if (this.saindo) { this.stop(); state.user = null; state.acesso = null; state.ready = true; emit(); } return; }
      if (session && (ev === 'USER_UPDATED' || ev === 'TOKEN_REFRESHED')) { state.user = session.user; updSync(); }
      if (session && ev === 'SIGNED_IN' && !this.started && !this.entrando) setTimeout(() => this.entrarSessao(session.user), 0);
    });
    let sess = null, sessErr = null;
    try { const r = await this.sb.auth.getSession(); sess = r.data?.session; sessErr = r.error; } catch (e) { sessErr = e; }
    const cache = this.lerCache();
    let temToken = false; try { temToken = Object.keys(localStorage).some(k => /^sb-.*-auth-token$/.test(k)); } catch (e) { }
    if (sess) this.entrarSessao(sess.user);
    else if (cache?.email && (temToken || ehRede(sessErr))) this.abrirOffline(cache);   // sem internet: abre com o que tem guardado
    else { state.ready = true; emit(); }
    // Economia de internet: só fica conectado enquanto o app está aberto na tela.
    // Em segundo plano, fecha a conexão em tempo real e para as tentativas.
    window.addEventListener('online', () => { if (!document.hidden) this.reconectar(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pausar(); else this.retomar(); });
    // enquanto estiver aberto e sem conexão/com erro, tenta de novo sozinho a cada 10 segundos
    setInterval(() => { if (!document.hidden && this.started && (state.offline || state.syncErro || this.outbox.length)) this.reconectar(); }, 10000);
  },
  pausar() {
    this.pausadoEm = Date.now();
    clearTimeout(this.retryT);
    try { if (this.chan) this.sb.removeChannel(this.chan); } catch (e) { }
    this.chan = null;
  },
  async retomar() {
    if (!this.started) return;
    const fora = Date.now() - (this.pausadoEm || 0);
    this.pausadoEm = 0;
    if (!this.chan && !this.offlineSemSessao) this.assinar();
    // voltou rápido (menos de 30 s): só envia o que estiver na fila
    if (fora < 30000 && !state.offline && !state.syncErro) { this.flush(); return; }
    this.reconectar();
  },
  abrirOffline(cache) {
    state.user = { email: cache.email, user_metadata: { nome: cache.nome } };
    state.acesso = 'ok'; state.offline = true; this.offlineSemSessao = true;
    this.start();
  },
  marcarRede(ok, erro) {
    if (ok) { state.offline = false; state.syncErro = ''; state.erroTecnico = ''; }
    else if (ehRede(erro)) { state.offline = true; state.erroTecnico = tecnico(erro); }
    else { state.syncErro = traduz(erro); state.erroTecnico = tecnico(erro); }
    updSync();
  },
  // tenta voltar a falar com o servidor: renova a sessão, busca os dados e envia a fila
  async reconectar() {
    if (this.reconectando || !this.sb) return;
    if (!this.started && !state.user) return;
    this.reconectando = true;
    try {
      if (this.offlineSemSessao) {
        const r = await this.sb.auth.getSession().catch(e => ({ error: e }));
        const s = r?.data?.session;
        if (!s) {
          if (r?.error && !ehRede(r.error)) { this.stop(); state.user = null; state.acesso = null; state.offline = false; emit(); toast('Entre de novo na sua conta'); }
          return;
        }
        this.offlineSemSessao = false; state.user = s.user;
      }
      const ok = await this.refetch();
      if (ok) {
        await this.flush();
        if (!document.hidden && (state.rtErro || !this.chan)) this.assinar();
      }
    } finally { this.reconectando = false; }
  },
  // confere se a pessoa tem nome e o código da equipe antes de abrir os dados
  async entrarSessao(user) {
    if (this.entrando) return; this.entrando = true;
    try {
      state.user = user;
      const ok = await this.checarAcesso();
      if (ok) this.start(); else { state.ready = true; emit(); }
    } finally { this.entrando = false; }
  },
  async checarAcesso() {
    const u = state.user; const cache = this.lerCache();
    const temNome = !!(u?.user_metadata?.nome || '').trim();
    const mesmoAparelho = cache?.email && cache.email === u?.email;
    // entra na equipe (só na primeira vez usa o código; depois o servidor já lembra)
    const cod = String(u?.user_metadata?.codigo || '').trim();
    let res;
    try { res = await this.sb.rpc('entrar_equipe', { p_codigo: cod }); } catch (e) { res = { error: e }; }
    if (res.error && /entrar_equipe|PGRST202|could not find the function/i.test((res.error.message || '') + ' ' + (res.error.code || ''))) {
      try { res = await this.sb.rpc('sou_membro'); } catch (e) { res = { error: e }; }   // banco antigo
    }
    const { data, error } = res;
    if (error) {
      if (ehRede(error) || /jwt|token/i.test(error.message || '')) {
        if (mesmoAparelho) { state.acesso = 'ok'; this.marcarRede(false, error); return true; }
        state.acesso = { erro: 'Sem conexão com a internet. Para entrar pela primeira vez neste celular, é preciso estar conectado.', tecnico: tecnico(error), auto: true };
        this.agendarAcesso(); return false;
      }
      state.acesso = { erro: traduz(error), tecnico: tecnico(error) }; return false;
    }
    if (data === true && temNome) { state.acesso = 'ok'; return true; }
    state.acesso = { semNome: !temNome, semCodigo: data !== true }; return false;
  },
  agendarAcesso() { clearTimeout(this.acT); this.acT = setTimeout(() => { if (state.user && state.acesso && state.acesso.auto) this.entrarSessao(state.user); }, 8000); },
  async completarPerfil(nome, codigo) {
    const meta = {};
    if (nome) meta.nome = nome.trim();
    if (codigo) meta.codigo = codigo.trim().toUpperCase();
    const { error } = await this.sb.auth.updateUser({ data: meta });
    if (error) throw new Error(traduz(error));
    await this.sb.auth.refreshSession();
    const { data } = await this.sb.auth.getUser();
    if (data?.user) state.user = data.user;
    const ok = await this.checarAcesso();
    if (ok) this.start();
    return ok;
  },
  async entrar(email, senha) {
    let r; try { r = await this.sb.auth.signInWithPassword({ email, password: senha }); } catch (e) { r = { error: e }; }
    if (r.error) { const x = new Error(traduz(r.error)); x.tecnico = tecnico(r.error); throw x; }
  },
  async criarConta(nome, email, senha, codigo) {
    let r; try { r = await this.sb.auth.signUp({ email, password: senha, options: { data: { nome: nome.trim(), codigo: codigo.trim().toUpperCase() } } }); } catch (e) { r = { error: e }; }
    if (r.error) { const x = new Error(traduz(r.error)); x.tecnico = tecnico(r.error); throw x; }
    return !!r.data?.session; // false = precisa confirmar o e-mail
  },
  lerCache() { try { return JSON.parse(localStorage.getItem(this.K_CACHE) || 'null'); } catch (e) { return null; } },
  salvarCache() { try { localStorage.setItem(this.K_CACHE, JSON.stringify({ email: state.user?.email, nome: state.user?.user_metadata?.nome || '', server: this.server })); } catch (e) { } },
  salvarFila() { try { localStorage.setItem(this.K_OUT, JSON.stringify(this.outbox)); } catch (e) { } },
  assinar() {
    try { if (this.chan) this.sb.removeChannel(this.chan); } catch (e) { }
    this.chan = this.sb.channel('gestao-open-bar-' + Date.now())
      .on('postgres_changes', { event: '*', schema: 'public' }, p => this.onChange(p))
      .subscribe(st => { state.rtErro = /ERROR|TIMED_OUT|CLOSED/.test(st || ''); });
  },
  async start() {
    if (this.started) return; this.started = true;
    const cache = this.lerCache();
    if (cache && cache.email === state.user?.email && cache.server) { this.server = { ...vazioSrv(), ...cache.server }; state.ready = true; this.recompute(); }
    else { this.server = vazioSrv(); state.ready = false; emit(); }
    if (this.offlineSemSessao) { state.ready = true; this.recompute(); return; }
    this.assinar();
    await this.refetch();
    this.flush();
  },
  stop() {
    try { if (this.chan) this.sb.removeChannel(this.chan); } catch (e) { }
    this.chan = null; this.started = false;
  },
  onChange(p) {
    const t = p.table; if (!(t in this.server)) return;
    if (t === 'config') { if ((p.new || {}).id === 'regras') this.server.config = p.new.data || {}; }
    else if (p.eventType === 'DELETE') { const id = (p.old || {}).id; if (id) delete this.server[t][id]; }
    else if (p.new && p.new.id) {
      this.server[t][p.new.id] = { ...(p.new.data || {}), id: p.new.id };
      const at = p.new.atualizado_em; if (at) { this.server._sinc = this.server._sinc || {}; if (at > (this.server._sinc[t] || '')) this.server._sinc[t] = at; }
    }
    clearTimeout(this.cacheT); this.cacheT = setTimeout(() => this.salvarCache(), 800);
    this.recompute();
  },
  // Busca no servidor. Na primeira vez baixa tudo; depois, só os registros alterados
  // desde a última busca + a lista de ids (para saber o que foi apagado).
  async refetch() {
    let ok = false;
    try {
      const sinc = { ...(this.server._sinc || {}) };
      const srv = { ...vazioSrv(), _sinc: sinc };
      for (const t of COLS) {
        const antes = this.server[t] || {};
        const desde = sinc[t];
        const tab = {};
        if (desde) {
          // ids atuais (leve) para detectar exclusões
          const ids = new Set();
          for (let from = 0; ; from += 1000) {
            const { data, error } = await this.sb.from(t).select('id').range(from, from + 999);
            if (error && OPCIONAIS.includes(t)) break;
            if (error) throw error;
            data.forEach(r => ids.add(r.id));
            if (data.length < 1000) break;
          }
          Object.keys(antes).forEach(id => { if (ids.has(id)) tab[id] = antes[id]; });
        }
        let maior = desde || '';
        for (let from = 0; ; from += 1000) {
          let q = this.sb.from(t).select('id,data,atualizado_em');
          if (desde) q = q.gte('atualizado_em', desde);
          const { data, error } = await q.range(from, from + 999);
          if (error && OPCIONAIS.includes(t) && /PGRST205|42P01|does not exist|schema cache/i.test((error.message || '') + ' ' + (error.code || ''))) break;   // banco sem histórico ainda
          if (error) throw error;
          data.forEach(r => { tab[r.id] = { ...(r.data || {}), id: r.id }; if ((r.atualizado_em || '') > maior) maior = r.atualizado_em; });
          if (data.length < 1000) break;
        }
        srv[t] = tab; if (maior) sinc[t] = maior;
      }
      const { data: cfg, error } = await this.sb.from('config').select('data').eq('id', 'regras').maybeSingle();
      if (error) throw error;
      srv.config = cfg?.data || {};
      this.server = srv; this.salvarCache();
      this.ultimaBusca = Date.now();
      this.marcarRede(true); ok = true;
    } catch (e) { this.marcarRede(false, e); }
    state.ready = true; this.recompute();
    return ok;
  },
  // aplica uma alteração num conjunto de dados (sem modificar objetos compartilhados)
  aplicar(m, op) {
    if (op.t === 'config') { if (op.k === 'merge') m.config = { ...m.config, ...op.patch }; return; }
    const tab = m[op.t]; if (!tab) return;
    if (op.k === 'merge') tab[op.id] = { ...(tab[op.id] || {}), ...op.patch, id: op.id };
    else if (op.k === 'inc') { const o = tab[op.id]; if (o) tab[op.id] = { ...o, [op.campo]: r3((Number(o[op.campo]) || 0) + op.delta) }; }
    else if (op.k === 'del') delete tab[op.id];
  },
  recompute() {
    const m = { config: { ...this.server.config } };
    COLS.forEach(c => m[c] = { ...(this.server[c] || {}) });
    this.outbox.forEach(op => this.aplicar(m, op));
    COLS.forEach(c => state[c] = Object.values(m[c]).map(o => normaliza(c, o)).filter(Boolean));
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
    if (this.flushing || !this.started || this.offlineSemSessao) return;
    this.flushing = true;
    try {
      while (this.outbox.length) {
        const op = this.outbox[0]; let res;
        try { res = await this.exec(op); } catch (e) { res = { error: e }; }
        if (res.error) {
          // só descarta erros de dado inválido; o resto fica na fila e tenta de novo
          const code = String(res.error.code || '');
          const descartar = /^2[23]/.test(code) || code === 'P0001' || (OPCIONAIS.includes(op.t) && /PGRST205|42P01|tabela invalida|does not exist/i.test(code + ' ' + (res.error.message || '')));
          this.marcarRede(false, res.error);
          if (!descartar) { clearTimeout(this.retryT); if (!document.hidden) this.retryT = setTimeout(() => this.flush(), 8000); break; }
          toast('Um lançamento não pôde ser salvo: ' + traduz(res.error)); this.outbox.shift();
        } else {
          // o servidor devolve o registro atualizado: ele passa a ser a verdade
          if (op.k === 'del') delete this.server[op.t][op.id];
          else if (op.t === 'config') this.server.config = res.data || this.server.config;
          else if (res.data) this.server[op.t][op.id] = { ...res.data, id: op.id };
          this.outbox.shift();
          this.marcarRede(true);
        }
        this.salvarFila();
      }
    } finally { this.flushing = false; this.salvarCache(); this.recompute(); }
  },
  async tentarDeNovo() { await this.reconectar(); },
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
  async sair() {
    if (this.outbox.length && !confirm('Ainda há ' + this.outbox.length + ' lançamento(s) que não foram enviados por falta de internet. Se sair agora, eles serão perdidos. Sair mesmo assim?')) return;
    this.saindo = true;
    this.outbox = []; this.salvarFila();
    try { localStorage.removeItem(this.K_CACHE); } catch (e) { }
    try { await this.sb.auth.signOut(); } catch (e) { }
    this.stop(); state.user = null; state.acesso = null; state.offline = false; state.syncErro = ''; state.ready = true; this.saindo = false; emit();
  }
};
let store = LocalStore;
// ---------------------------------------------------------------- regras de negócio
function salvarCompra(old, nova, semHistorico) {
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
    if (!semHistorico) registrar(old ? 'Editou compra' : 'Registrou compra', `${nova.local || 'Sem local'} · ${brl(nova.total)}${descrevePag(nova) ? ' · ' + descrevePag(nova) : ''} · ${nova.itens.map(i => fmtN(i.qtd) + ' ' + i.nome).join(', ')}`);
  });
}
function excluirCompra(c) {
  store.batch(() => {
    c.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', -it.qtd); });
    store.remove('compras', c.id);
    registrar('Excluiu compra', `${c.local || 'Sem local'} · ${fmtD(c.data)} · ${brl(c.total)}`);
  });
}
function salvarEvento(old, ev) {
  store.batch(() => {
    if (old && old.baixado) old.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', it.qtd); });
    if (ev.baixado) ev.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', -it.qtd); });
    if (old) store.update('eventos', old.id, ev); else store.add('eventos', ev);
    const acao = old && !old.baixado && ev.baixado ? 'Deu baixa no estoque' : old && old.baixado && !ev.baixado ? 'Desfez baixa no estoque' : old ? 'Editou evento' : 'Criou evento';
    registrar(acao, `${ev.nome || 'Evento'} · ${fmtD(ev.data)}${ev.preco ? ' · ' + brl(ev.preco) : ''}`);
  });
}
function excluirEvento(ev) {
  store.batch(() => {
    if (ev.baixado) ev.itens.forEach(it => { if (prod(it.produtoId)) store.inc('produtos', it.produtoId, 'estoque', it.qtd); });
    state.gastos.filter(g => g.eventoId === ev.id).forEach(g => {
      if (g.produtoId && g.qtd && prod(g.produtoId)) store.inc('produtos', g.produtoId, 'estoque', g.qtd);   // devolve ao estoque
      store.remove('gastos', g.id);
    });
    store.remove('eventos', ev.id);
    registrar('Excluiu evento', `${ev.nome || 'Evento'} · ${fmtD(ev.data)}`);
  });
}
const gastosDe = id => state.gastos.filter(g => g.eventoId === id).sort((a, b) => (a.criadoEm || 0) - (b.criadoEm || 0));
const somaGastos = id => gastosDe(id).reduce((s, g) => s + (Number(g.valor) || 0) + (Number(g.qtd) || 0) * (Number(g.custoUnit) || 0), 0);
const custoItens = ev => (ev.itens || []).reduce((s, it) => s + it.qtd * (it.custoUnit || 0), 0);
const lucroEvento = (ev, gastosExtra) => (Number(ev.preco) || 0) - custoItens(ev) - (Number(ev.outrosCustos) || 0) - (gastosExtra ?? (ev.id ? somaGastos(ev.id) : 0));
const eventoPendente = ev => !!ev.pendente;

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


// ---------------------------------------------------------------- janelas (sheets) e navegação
// Histórico: Início (nível 0) → aba (nível 1) → janelas abertas por cima.
// O botão voltar do celular fecha a janela; depois volta para o Início; no Início, sai do app.
const stack = [];
function openSheet(title, html, mount) {
  const ov = document.createElement('div'); ov.className = 'ov';
  ov.innerHTML = `<div class="sheet" role="dialog"><div class="hd"><button class="bk" aria-label="Voltar">←</button><h2>${esc(title)}</h2></div>${html}</div>`;
  document.body.appendChild(ov);
  const sh = { el: ov, close: () => { if (stack.includes(sh)) history.back(); } };
  stack.push(sh);
  history.pushState({ sheet: stack.length, nivel: tab === 'inicio' ? 0 : 1 }, '');
  $('.bk', ov).onclick = sh.close;
  ov.addEventListener('click', e => { if (e.target === ov) sh.close(); });
  if (mount) mount(ov, sh);
  return sh;
}
let tab = 'inicio', pendingRender = false, backupChecado = false;
const TABS = ['inicio', 'estoque', 'compras', 'eventos', 'orcamento', 'config', 'relatorios', 'precos', 'historico', 'contagem', 'drinks', 'mercados'];
function navTo(t) {
  if (!TABS.includes(t)) t = 'inicio';
  if (t === tab) { window.scrollTo(0, 0); return; }
  if (t === 'inicio') {
    if (history.state && history.state.nivel === 1 && !history.state.sheet) { history.back(); return; }
    history.replaceState({ nivel: 0 }, '', '#inicio');
  } else if (tab === 'inicio') history.pushState({ nivel: 1 }, '', '#' + t);
  else history.replaceState({ nivel: 1 }, '', '#' + t);
  tab = t; render(); window.scrollTo(0, 0);
}
window.addEventListener('popstate', () => {
  if (stack.length) { const s = stack.pop(); s.el.remove(); if (!stack.length && pendingRender) render(); return; }
  const h = (location.hash || '#inicio').slice(1);
  tab = TABS.includes(h) ? h : 'inicio'; render(); window.scrollTo(0, 0);
});
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]'); if (!a) return;
  const h = a.getAttribute('href').slice(1); if (!TABS.includes(h)) return;
  e.preventDefault(); navTo(h);
});

// ---------------------------------------------------------------- render principal
const app = $('#app');
function emit() {
  updSync();
  const a = document.activeElement;
  if ((a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) || stack.length) { pendingRender = true; return; }
  render();
}
app.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !stack.length) { const a = document.activeElement; if (!(a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) render(); } }, 50));

// situação da sincronização: 'ok' | 'erro' | 'offline' | 'local'
function situacao() {
  if (state.mode === 'local') return 'local';
  if (state.offline) return 'offline';
  if (state.syncErro) return 'erro';
  return 'ok';
}
function updSync() {
  const chip = $('#chipUser'); if (!chip) return;
  const s = situacao();
  chip.hidden = state.mode === 'cloud' && (!state.user || state.acesso !== 'ok');
  const dot = $('.dot', chip);
  dot.className = 'dot ' + ({ ok: state.pending ? 'busy' : '', erro: 'bad', offline: 'bad', local: 'local' }[s]);
  dot.textContent = (s === 'erro' || s === 'offline') ? '!' : '';
  $('.n', chip).textContent = state.mode === 'local' ? 'Neste aparelho' : (nomeUsuario() || '…');
  chip.title = { ok: 'Sincronizado', erro: 'Problema na sincronização', offline: 'Sem internet', local: 'Modo local' }[s];
}
window.addEventListener('offline', () => { if (state.mode === 'cloud') { state.offline = true; updSync(); } });

function render() {
  pendingRender = false;
  const tabAtiva = tab === 'precos' ? 'mercados' : tab;   // "Comparar preços" fica dentro de Mercados
  $$('#tabs a, #side a[data-tab]').forEach(a => a.classList.toggle('on', a.dataset.tab === tabAtiva));
  const telaConta = state.mode === 'cloud' && (!state.user || state.acesso !== 'ok');
  document.body.classList.toggle('auth-mode', telaConta && state.ready);
  if (state.mode === 'cloud' && state.ready && !state.user) return renderLogin();
  if (state.mode === 'cloud' && state.user && state.acesso && state.acesso !== 'ok') return renderAcesso();
  if (!state.ready) { app.innerHTML = '<div class="empty">Carregando…</div>'; return; }
  ({ inicio: vInicio, estoque: vEstoque, compras: vCompras, eventos: vEventos, orcamento: vOrcamento, config: vConfig, relatorios: vRelatorios, precos: vPrecos, historico: vHistorico, contagem: vContagem, drinks: vDrinks, mercados: vMercados })[tab]();
  if (state.ready) limparHistorico();
  if (!backupChecado && state.ready) { backupChecado = true; setTimeout(backupAuto, 4000); }
  ajustarNumeros();
  if (!novidadesChecadas && !stack.length) setTimeout(mostrarNovidades, 600);
}

// Números grandes nunca quebram nem são cortados: a fonte diminui até caber
function ajustarNumeros() {
  requestAnimationFrame(() => {
    $$('.kpi .v', app).forEach(el => {
      el.style.fontSize = '';
      let tam = parseFloat(getComputedStyle(el).fontSize) || 20;
      while (el.scrollWidth > el.clientWidth + 1 && tam > 12) { tam -= 1; el.style.fontSize = tam + 'px'; }
    });
  });
}
window.addEventListener('resize', () => { clearTimeout(window.__ajT); window.__ajT = setTimeout(ajustarNumeros, 120); });

// ---------------------------------------------------------------- status da sincronização (toque no nome)
function abrirStatus() {
  const s = situacao(); const contato = (window.SUPORTE_CONTATO || '').trim();
  const pend = SupaStore.outbox.length;
  const det = state.erroTecnico ? `<details class="tec"><summary>Contate o Bryan</summary><p class="small" style="margin:6px 0 0">Tire um print desta tela e mande para o Bryan.</p><code>${esc(state.erroTecnico)}</code></details>` : '';
  const msgs = {
    ok: `<div class="stbox ok"><b>✅ Tudo sincronizado</b><p>O que você lança aparece na hora para toda a equipe.${pend ? ` (${pend} lançamento(s) sendo enviados agora.)` : ''}</p></div>`,
    offline: `<div class="stbox bad"><b>📶 Sem internet no momento</b><p>Pode continuar usando normalmente. ${pend ? `<b>${pend} lançamento(s)</b> estão guardados neste celular e` : 'O que você lançar fica guardado neste celular e'} será enviado sozinho quando a internet voltar.</p><p class="small muted">O app tenta reconectar sozinho a cada 10 segundos.</p>${det}</div>`,
    erro: `<div class="stbox bad"><b>❗ Não foi possível sincronizar</b><p>${esc(state.syncErro)}</p><p>O que você lançar fica guardado neste celular. Se o problema continuar, <b>contate o Bryan</b>${contato ? `: ${esc(contato)}` : ''}.</p>${det}</div>`,
    local: `<div class="stbox"><b>📱 Modo local</b><p>Os dados ficam só neste aparelho. Para sincronizar com a equipe, o app precisa ser configurado com o banco de dados.</p></div>`
  };
  openSheet(state.mode === 'local' ? 'Sincronização' : 'Olá, ' + nomeUsuario() + '!', `
    ${state.mode === 'cloud' ? `<p class="muted small" style="margin-top:-6px">Conectado como ${esc(state.user?.email || '')}</p>` : ''}
    ${msgs[s]}
    <div class="btns">${s === 'erro' || s === 'offline' ? '<button class="btn" id="stRetry">Tentar de novo</button>' : ''}
    ${state.mode === 'cloud' ? '<button class="btn sec" id="stSair">Sair da conta</button>' : ''}</div>`, (el, sh) => {
    const r = $('#stRetry', el); if (r) r.onclick = async () => { r.disabled = true; r.textContent = 'Tentando…'; await SupaStore.tentarDeNovo(); sh.close(); toast(situacao() === 'ok' ? 'Conectado e sincronizado ✔' : (situacao() === 'offline' ? 'Ainda sem internet. Seus lançamentos estão guardados.' : 'Ainda com problema')); };
    const x = $('#stSair', el); if (x) x.onclick = async () => { sh.close(); await SupaStore.sair(); };
  });
}

// ---------------------------------------------------------------- login e criação de conta
let authModo = 'entrar';
function campoSenha(name, ac) {
  return `<div class="pw"><input type="password" name="${name}" autocomplete="${ac}" required minlength="6" placeholder="mínimo 6 caracteres"><button type="button" class="eye" aria-label="Mostrar senha">👁</button></div>`;
}
function renderLogin() {
  const cr = authModo === 'criar';
  app.innerHTML = `<div class="auth">
    <div class="brand"><img src="${window.WMIX_LOGO || 'icons/icon-192.png'}" alt=""><h1>${esc(window.APP_NOME || 'Gestão WMix')}</h1><p>Estoque, compras e eventos do open bar</p></div>
    <div class="seg"><button type="button" class="${cr ? '' : 'on'}" data-m="entrar">Entrar</button><button type="button" class="${cr ? 'on' : ''}" data-m="criar">Criar conta</button></div>
    <form id="fAuth" class="card">
      ${cr ? `<label class="f">Seu nome<input name="nome" required autocomplete="given-name" placeholder="Ex.: Bryan"><span class="hint">É assim que você vai aparecer no app.</span></label>` : ''}
      <label class="f">E-mail<input type="email" name="email" required autocomplete="username" placeholder="seuemail@exemplo.com"></label>
      <label class="f">Senha${campoSenha('senha', cr ? 'new-password' : 'current-password')}</label>
      ${cr ? `<label class="f">Código da equipe<input name="codigo" required autocomplete="off" autocapitalize="characters" placeholder="Peça para o responsável"><span class="hint">Só quem tem o código vê os dados. Ele é pedido uma vez só.</span></label>` : ''}
      <button class="btn big" id="bAuth">${cr ? 'Criar minha conta' : 'Entrar'}</button>
      <p class="small muted center">${cr ? 'Já tem conta? <a href="#" data-m="entrar">Entrar</a>' : 'Primeira vez? <a href="#" data-m="criar">Criar uma conta</a>'}</p>
      ${cr ? '' : '<p class="small muted center">Esqueceu a senha? Contate o Bryan.</p>'}
    </form></div>`;
  $$('[data-m]', app).forEach(b => b.onclick = e => { e.preventDefault(); authModo = b.dataset.m; renderLogin(); });
  bindOlhos(app);
  const f = $('#fAuth');
  f.onsubmit = async e => {
    e.preventDefault(); const bt = $('#bAuth'); bt.disabled = true; const txt = bt.textContent; bt.textContent = 'Aguarde…';
    try {
      if (cr) {
        const logou = await SupaStore.criarConta(f.nome.value, f.email.value.trim(), f.senha.value, f.codigo.value);
        if (!logou) { app.innerHTML = `<div class="auth"><div class="card"><h2>📧 Confirme seu e-mail</h2><p>Enviamos um link para <b>${esc(f.email.value)}</b>. Abra o link e depois volte aqui para entrar.</p><button class="btn" id="vEntrar">Ir para Entrar</button></div></div>`; $('#vEntrar').onclick = () => { authModo = 'entrar'; renderLogin(); }; return; }
      } else await SupaStore.entrar(f.email.value.trim(), f.senha.value);
    } catch (err) {
      toast(err.message); bt.disabled = false; bt.textContent = txt;
      // mostra o motivo técnico para o suporte (fica escondido em "Contate o Bryan")
      let d = $('#authTec'); if (!d) { d = document.createElement('details'); d.id = 'authTec'; d.className = 'tec'; f.appendChild(d); }
      d.innerHTML = `<summary>Não conseguiu entrar? Contate o Bryan</summary><p class="small" style="margin:6px 0 0">${esc(err.message)}</p><code>${esc(err.tecnico || tecnico(err))}</code>`;
    }
  };
}
function bindOlhos(el) { $$('.eye', el).forEach(b => b.onclick = () => { const i = b.previousElementSibling; i.type = i.type === 'password' ? 'text' : 'password'; }); }
function renderAcesso() {
  const a = state.acesso || {};
  if (a.erro) {
    app.innerHTML = `<div class="auth"><div class="card"><h2>${a.auto ? '📶 Sem conexão' : '❗ Não foi possível abrir'}</h2><p>${esc(a.erro)}</p>${a.auto ? '<p class="small muted">Tentando de novo sozinho…</p>' : `<p>Se continuar, contate o Bryan${window.SUPORTE_CONTATO ? ': ' + esc(window.SUPORTE_CONTATO) : ''}.</p>`}
      ${a.tecnico ? `<details class="tec"><summary>Contate o Bryan</summary><p class="small" style="margin:6px 0 0">Tire um print desta tela e mande para o Bryan.</p><code>${esc(a.tecnico)}</code></details>` : ''}
      <div class="btns"><button class="btn" id="aRetry">Tentar de novo</button><button class="btn sec" id="aSair">Sair</button></div></div></div>`;
    $('#aRetry').onclick = () => SupaStore.entrarSessao(state.user);
    $('#aSair').onclick = () => SupaStore.sair();
    return;
  }
  app.innerHTML = `<div class="auth"><form id="fAc" class="card"><h2>Falta pouco 👋</h2>
    <p class="muted">${esc(state.user?.email || '')}</p>
    ${a.semNome ? `<label class="f">Seu nome<input name="nome" required placeholder="Ex.: Bryan"><span class="hint">É assim que você vai aparecer no app.</span></label>` : ''}
    ${a.semCodigo ? `<label class="f">Código da equipe<input name="codigo" required autocomplete="off" autocapitalize="characters" placeholder="Peça para o responsável"><span class="hint">${a.tentou ? '<b class="neg">Código incorreto.</b> Confira com o responsável.' : 'Só quem tem o código vê os dados da equipe.'}</span></label>` : ''}
    <button class="btn big" id="bAc">Continuar</button>
    <p class="small center"><a href="#" id="aSair">Sair desta conta</a></p></form></div>`;
  $('#aSair').onclick = e => { e.preventDefault(); SupaStore.sair(); };
  $('#fAc').onsubmit = async e => {
    e.preventDefault(); const f = e.target; const bt = $('#bAc'); bt.disabled = true; bt.textContent = 'Verificando…';
    try {
      const ok = await SupaStore.completarPerfil(f.nome?.value || '', f.codigo?.value || '');
      if (!ok) { if (state.acesso && typeof state.acesso === 'object') state.acesso.tentou = true; render(); }
    } catch (err) { toast(err.message); bt.disabled = false; bt.textContent = 'Continuar'; }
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
  const PE = P.filter(temEstoque);
  const compras = state.compras.filter(c => noPeriodo(c.data));
  const gasto = compras.reduce((s, c) => s + (c.total || 0), 0);
  const gCat = { bebida: 0, componente: 0 }, gLocal = {};
  compras.forEach(c => {
    gLocal[c.local || 'Sem local'] = (gLocal[c.local || 'Sem local'] || 0) + (c.total || 0);
    c.itens.forEach(it => { const cat = prod(it.produtoId)?.categoria || 'componente'; gCat[cat] += it.qtd * it.valorUnit; });
  });
  const gRap = state.gastos.filter(g => noPeriodo(g.data)).reduce((s, g) => s + (Number(g.valor) || 0), 0);  // só anotações antigas em R$
  const evs = state.eventos.filter(e => noPeriodo(e.data));
  const fat = evs.reduce((s, e) => s + (Number(e.preco) || 0), 0);
  const realizados = evs.filter(e => e.status === 'realizado');
  const lucro = realizados.reduce((s, e) => s + lucroEvento(e), 0);
  const baixos = P.filter(p => (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo && itemUsado(p.id));
  const pend = state.eventos.filter(eventoPendente);
  const prox = state.eventos.filter(e => e.data >= hoje() && e.status !== 'realizado').sort((a, b) => a.data.localeCompare(b.data)).slice(0, 5);
  const meses = {}; for (let i = 5; i >= 0; i--) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); meses[d.toISOString().slice(0, 7)] = 0; }
  state.compras.forEach(c => { const k = (c.data || '').slice(0, 7); if (k in meses) meses[k] += c.total || 0; });
  const nomeP = { mes: 'este mês', '3m': 'últimos 3 meses', ano: 'este ano', tudo: 'todo o período' }[periodo];
  const nome = nomeUsuario();

  const sTopo = `${bannerAtualizacao()}${installBanner()}${nome ? `<h2 style="margin-bottom:10px">Olá, ${esc(nome)}!</h2>` : ''}`;
  const sQuick = `<div class="quick">
    <button class="qa" data-act="gastoRapido"><span>⚡</span>Gasto rápido</button>
    <button class="qa" data-act="novaCompra"><span>🛒</span>Registrar compra</button>
    <button class="qa" data-act="novoEvento"><span>🎉</span>Novo evento</button>
  </div>`;
  const sPend = pend.length ? `<a class="note link" href="#eventos" data-pend="1">⚠️ <b>${pend.length} evento(s)</b> com informações para completar. ${ehPC() ? 'Clique' : 'Toque'} para ver.</a>` : '';
  const sBemvindo = !P.length && !state.compras.length ? `<div class="card"><b>Bem-vindo!</b><p class="small muted">O estoque começa vazio. A forma mais fácil de começar é <b>registrar uma compra</b>: os itens comprados entram no estoque sozinhos. Também dá para cadastrar itens direto na aba Estoque.</p></div>` : '';
  const sKpi = `<div class="chips">${[['mes', 'Este mês'], ['3m', '3 meses'], ['ano', 'Ano'], ['tudo', 'Tudo']].map(([k, l]) => `<button class="chip ${periodo === k ? 'on' : ''}" data-per="${k}">${l}</button>`).join('')}</div>
  <div class="grid">
    <div class="kpi"><div class="l">Gasto em compras</div><div class="v">${brl(gasto)}</div><div class="s">${compras.length} compra(s) · ${nomeP}</div></div>
    <div class="kpi"><div class="l">Valor em estoque</div><div class="v">${brl(valEst())}</div><div class="s">${PE.length} itens em estoque</div></div>
    <div class="kpi"><div class="l">Eventos</div><div class="v">${evs.length}</div><div class="s">${brl(fat)} cobrados</div></div>
    <div class="kpi"><div class="l">Lucro (realizados)</div><div class="v ${lucro < 0 ? 'neg' : ''}">${brl(lucro)}</div><div class="s">${realizados.length} evento(s) realizado(s)</div></div>
  </div>`;
  const sEstoque = `<h3>Estoque agora</h3>
  <div class="card">
    <div style="display:flex;justify-content:space-between"><span><span class="tag beb">Bebidas</span> ${PE.filter(p => p.categoria === 'bebida').length} itens</span><b class="num">${brl(valEst('bebida'))}</b></div>
    <div style="display:flex;justify-content:space-between;margin-top:8px"><span><span class="tag comp">Componentes</span> ${PE.filter(p => p.categoria === 'componente').length} itens</span><b class="num">${brl(valEst('componente'))}</b></div>
    ${baixos.length ? `<div class="note" style="margin:12px 0 0"><b>⚠️ Acabando:</b> ${baixos.map(p => esc(p.nome) + ' (' + fmtN(p.estoque) + ' ' + esc(p.unidade) + ')').join(', ')}</div>` : ''}
  </div>`;
  const sProx = `<h3>Próximos eventos</h3>
  <div class="list">${prox.length ? prox.map(rowEvento).join('') : '<div class="empty small">Nenhum evento agendado</div>'}</div>`;
  const sGraf = `<h3>Para onde foi o dinheiro · ${nomeP}</h3>
  <div class="card">${barras([['Bebidas (compras)', gCat.bebida], ['Componentes (compras)', gCat.componente], ['Outros gastos anotados', gRap]].filter(x => x[1] > 0))}</div>
  <h3>Gasto por local de compra · ${nomeP}</h3>
  <div class="card">${barras(Object.entries(gLocal).sort((a, b) => b[1] - a[1]))}</div>`;
  const s6m = `<h3>Compras nos últimos 6 meses</h3>
  <div class="card">${barras(Object.entries(meses).map(([k, v]) => [fmtMes(k), v]).filter((x, i, a) => a.slice(0, i + 1).some(y => y[1] > 0)))}</div>`;
  const sPrecos = `<a class="card linkrow" href="#mercados"><span>🏪</span><div><b>Mercados e preços</b><div class="small muted">Anote preços nas lojas sem comprar e veja onde está mais barato</div></div><span class="chev">›</span></a>`;
  const sDrinks = `<a class="card linkrow" href="#drinks"><span>🍹</span><div><b>Drinks</b><div class="small muted">Receitas, cardápio dos eventos e os mais pedidos</div></div><span class="chev">›</span></a>`;
  const sRel = `<a class="card linkrow" href="#relatorios"><span>📊</span><div><b>Relatórios e gráficos</b><div class="small muted">Lucro por evento, o que mais sai, onde mais compra</div></div><span class="chev">›</span></a>`;
  app.innerHTML = ehPC()
    // computador: painel em duas colunas
    ? `${sTopo}${sPend}${sBemvindo}${sKpi}<div class="dash"><div>${sEstoque}${sGraf}${s6m}</div><div>${sProx}${sPrecos}${sDrinks}${sRel}</div></div>`
    : `${sTopo}${sQuick}${sPend}${sBemvindo}${sKpi}${sEstoque}${sProx}${sGraf}${s6m}${sPrecos}${sDrinks}${sRel}`;
  $$('[data-per]').forEach(b => b.onclick = () => { periodo = b.dataset.per; render(); });
  const pl = $('[data-pend]'); if (pl) pl.addEventListener('click', () => { filtroEv = 'pend'; }, true);
  bindCommon();
}

// ---------------------------------------------------------------- ESTOQUE
let filtroEst = 'todos', buscaEst = '';
// Estoque mostra só o que TEM (quantidade maior que zero). O que acabou fica na aba "Acabaram".
const temEstoque = p => (Number(p.estoque) || 0) > 0;
const itemUsado = id => state.compras.some(c => c.itens.some(i => i.produtoId === id)) || state.eventos.some(e => (e.itens || []).some(i => i.produtoId === id)) || state.gastos.some(g => g.produtoId === id);
// item que só tem preço anotado (nunca foi comprado nem usado): não é "acabou", só não foi comprado ainda
const soPreco = id => !itemUsado(id) && state.cotacoes.some(q => q.produtoId === id);
const emDrink = id => state.drinks.some(d => (d.itens || []).some(i => i.produtoId === id));
function vEstoque() {
  const zerados = state.produtos.filter(p => !temEstoque(p) && !soPreco(p.id));
  if (filtroEst === 'zerados' && !zerados.length) filtroEst = 'todos';
  app.innerHTML = `<h2>Estoque</h2>
    ${ehPC() ? `<div class="acoes"><button class="btn sec sm" data-pc="importarEstoque">📥 Importar planilha</button><a class="btn sec sm" href="#contagem">📋 Contagem de estoque</a><button class="btn sec sm" data-pc="excelEstoque">⬇️ Excel</button></div>` : ''}
    <div class="chips">${[['todos', 'Em estoque'], ['bebida', 'Bebidas'], ['componente', 'Componentes'], ['baixo', 'Acabando'], ...(zerados.length ? [['zerados', `Acabaram (${zerados.length})`]] : [])].map(([k, l]) => `<button class="chip ${filtroEst === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    ${state.produtos.length ? `<input class="search" id="busca" placeholder="Buscar item…" value="${esc(buscaEst)}">` : ''}
    <div id="lista"></div>
    <button class="fab" data-act="novoProd">＋ Item</button>`;
  const desenha = () => {
    let P = [...state.produtos].sort(byNome);
    if (filtroEst === 'zerados') P = P.filter(p => !temEstoque(p) && !soPreco(p.id));
    else {
      P = P.filter(temEstoque);
      if (filtroEst === 'baixo') P = P.filter(p => (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo);
      else if (filtroEst !== 'todos') P = P.filter(p => p.categoria === filtroEst);
    }
    if (buscaEst) P = P.filter(p => p.nome.toLowerCase().includes(buscaEst.toLowerCase()));
    const tot = P.reduce((s, p) => s + Math.max(0, p.estoque || 0) * (p.custoMedio || 0), 0);
    const semUso = zerados.filter(p => !itemUsado(p.id) && !emDrink(p.id));
    const cab = filtroEst === 'zerados'
      ? `<div class="small muted" style="margin:0 2px 8px">Itens que já acabaram. Eles continuam cadastrados para facilitar a próxima compra.</div>${semUso.length ? `<button class="btn sec sm" id="limpar" style="margin-bottom:10px">🧹 Apagar ${semUso.length} item(ns) que nunca foram usados</button>` : ''}`
      : `<div class="small muted" style="margin:0 2px 8px">${P.length} itens em estoque · valor estimado ${brl(tot)}</div>`;
    const tabelaPC = () => `${cab}<div class="tbl"><table class="t big"><thead><tr><th>Item</th><th>Tipo</th><th>Em estoque</th><th>Custo por unidade</th><th>Valor em estoque</th><th>Situação</th></tr></thead><tbody>${P.map(p => {
      const baixo = temEstoque(p) && (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo;
      return `<tr class="click" data-prod="${p.id}"><td><b>${esc(p.nome)}</b></td><td><span class="tag ${p.categoria === 'bebida' ? 'beb' : 'comp'}">${p.categoria === 'bebida' ? 'Bebida' : 'Componente'}</span></td>
        <td data-v="${p.estoque || 0}"><b class="${(p.estoque || 0) < 0 ? 'neg' : ''}">${fmtN(p.estoque)}</b> ${esc(p.unidade)}${p.porEmbalagem > 0 && ehEmbalagem(p.unidade) ? ` <span class="muted small">(≈ ${fmtN((p.estoque || 0) * p.porEmbalagem)} un)</span>` : ''}</td><td data-v="${p.custoMedio || 0}">${p.custoMedio ? brl(p.custoMedio) : '<span class="muted">sem custo</span>'}</td>
        <td data-v="${Math.max(0, p.estoque || 0) * (p.custoMedio || 0)}">${brl(Math.max(0, p.estoque || 0) * (p.custoMedio || 0))}</td><td>${baixo ? '<span class="tag low">acabando</span>' : (temEstoque(p) ? '<span class="tag ok">ok</span>' : '<span class="tag low">acabou</span>')}</td></tr>`;
    }).join('')}</tbody></table></div>`;
    $('#lista').innerHTML = P.length && ehPC() ? tabelaPC() : P.length ? `${cab}<div class="list">${P.map(p => {
      const baixo = temEstoque(p) && (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo;
      return `<div class="row" data-prod="${p.id}"><div class="main"><div class="t">${esc(p.nome)}</div><div class="d"><span class="tag ${p.categoria === 'bebida' ? 'beb' : 'comp'}">${p.categoria === 'bebida' ? 'Bebida' : 'Componente'}</span> ${p.custoMedio ? brl(p.custoMedio) + '/' + esc(p.unidade) : 'sem custo'}</div></div>
      <div class="r"><div class="num"><b class="${(p.estoque || 0) < 0 ? 'neg' : ''}">${fmtN(p.estoque)}</b> ${esc(p.unidade)}</div>${p.porEmbalagem > 0 && ehEmbalagem(p.unidade) ? `<div class="d">≈ ${fmtN((p.estoque || 0) * p.porEmbalagem)} un</div>` : ''}${baixo ? '<span class="tag low">acabando</span>' : (temEstoque(p) ? `<div class="d">${brl(Math.max(0, p.estoque || 0) * (p.custoMedio || 0))}</div>` : '<span class="tag low">acabou</span>')}</div></div>`;
    }).join('')}</div>` : (state.produtos.length
      ? `<div class="card empty">${filtroEst === 'baixo' ? 'Nenhum item acabando. 👍<br><span class="small">Para receber esse aviso, defina o "Avisar quando tiver" no cadastro do item.</span>' : (buscaEst ? 'Nenhum item encontrado' : `<div style="font-size:36px">📦</div><b>Nada em estoque agora</b><p class="small">Quando você <b>registra uma compra</b>, os itens aparecem aqui.${zerados.length ? `<br>${zerados.length} item(ns) acabaram: veja em <b>Acabaram</b>.` : ''}</p>`)}</div>`
      : `<div class="card empty"><div style="font-size:36px">📦</div><b>O estoque está vazio</b><p class="small">Quando você <b>registra uma compra</b>, os itens entram aqui sozinhos.<br>Também dá para cadastrar em <b>＋ Item</b>.</p></div>`);
    $$('[data-prod]', app).forEach(r => r.onclick = () => formProduto(prod(r.dataset.prod)));
    const lb = $('#limpar'); if (lb) lb.onclick = () => {
      if (!confirm('Apagar ' + semUso.length + ' item(ns) com estoque zero que nunca foram comprados nem usados?\n\n' + semUso.map(p => p.nome).join(', '))) return;
      store.batch(() => {
        semUso.forEach(p => store.remove('produtos', p.id));
        registrar('Apagou itens sem uso', semUso.map(p => p.nome).join(', '));
        const ids = new Set(semUso.map(p => p.id));
        store.saveConfig({ ...state.config, mix: (state.config.mix || []).filter(m => !ids.has(m.produtoId)), componentes: (state.config.componentes || []).filter(c => !ids.has(c.produtoId)) });
      });
      toast(semUso.length + ' item(ns) apagados');
    };
    ativarOrdenacao(); bindCommon();
  };
  $$('[data-f]').forEach(b => b.onclick = () => { filtroEst = b.dataset.f; render(); });
  const bu = $('#busca'); if (bu) bu.oninput = e => { buscaEst = e.target.value; desenha(); };
  desenha();
}

function formProduto(p, onSaved, nomeInicial) {
  const novo = !p; p = p || { categoria: 'bebida', unidade: 'garrafa', nome: nomeInicial || '' };
  const hist = novo ? [] : state.compras.flatMap(c => c.itens.filter(i => i.produtoId === p.id).map(i => ({ data: c.data, local: c.local, qtd: i.qtd, v: i.valorUnit }))).sort((a, b) => b.data.localeCompare(a.data));
  const menor = hist.filter(h => h.v > 0).sort((a, b) => a.v - b.v)[0];
  openSheet(novo ? 'Novo item' : 'Editar item', `
    <form id="fp">
      <label class="f">Nome do item<input name="nome" required value="${esc(p.nome)}" placeholder="Ex.: Vodka Smirnoff 998ml"></label>
      <div class="f">Tipo<div class="seg sm" id="segCat"><button type="button" data-c="bebida" class="${p.categoria === 'bebida' ? 'on' : ''}">🍾 Bebida</button><button type="button" data-c="componente" class="${p.categoria === 'componente' ? 'on' : ''}">🧊 Componente</button></div><span class="hint">Componente = gelo, copos, frutas, guardanapos, canudos…</span></div>
      <div class="two"><label class="f">Como é contado<select name="unidade">${UNIDADES.map(u => `<option ${p.unidade === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
      <label class="f" id="lvol">Volume de cada (ml)<input name="volumeMl" inputmode="numeric" value="${inNum(p.volumeMl)}" placeholder="Ex.: 1000"></label>
      <label class="f" id="lemb"><span id="lembT">Quantas unidades vêm em cada?</span><input name="porEmbalagem" inputmode="decimal" value="${inNum(p.porEmbalagem)}" placeholder="Ex.: 20"><span class="hint">Ex.: bandeja com 20 morangos → 20. Você compra por bandeja e usa por unidade nos drinks e no gasto rápido.</span></label></div>
      <div class="two"><label class="f">Quantidade em estoque<input name="estoque" inputmode="decimal" value="${inNum(p.estoque)}" placeholder="0"></label>
      <label class="f">Custo por unidade (R$)<input name="custoMedio" inputmode="decimal" value="${inNum(p.custoMedio)}" placeholder="0,00"></label></div>
      <label class="f">Avisar quando tiver (estoque mínimo)<input name="minimo" inputmode="decimal" value="${inNum(p.minimo)}" placeholder="0 = não avisar">
        <span class="hint">Quando a quantidade chegar nesse número ou menos, o app avisa na tela Início que o item está <b>acabando</b>. Ex.: com 3, você é avisado quando sobrarem 3 garrafas. Deixe vazio para não avisar.</span></label>
      ${novo ? '' : '<p class="small muted">A quantidade e o custo mudam sozinhos com as compras e eventos. Edite aqui só para corrigir depois de contar o estoque.</p>'}
      ${hist.length ? `<h3>Histórico de compras</h3>${menor ? `<p class="small">Menor preço pago: <b>${brl(menor.v)}</b> em ${esc(menor.local || '—')} (${fmtD(menor.data)})</p>` : ''}
        <div class="list">${hist.slice(0, 8).map(h => `<div class="row" style="cursor:default"><div class="main"><div class="t">${esc(h.local || 'Sem local')}</div><div class="d">${fmtD(h.data)}</div></div><div class="r">${fmtN(h.qtd)} × ${brl(h.v)}</div></div>`).join('')}</div>` : ''}
      <div class="btns"><button class="btn" style="flex:1">Salvar</button>${novo ? '' : '<button type="button" class="btn danger" id="del">Excluir</button>'}</div>
    </form>`, (el, sh) => {
    const f = $('#fp', el); let cat = p.categoria;
    const tv = () => {
      const emb = ehEmbalagem(f.unidade.value);
      $('#lvol', el).style.display = cat === 'bebida' && !emb ? '' : 'none';
      $('#lemb', el).style.display = emb || (cat === 'componente' && f.porEmbalagem.value) ? '' : 'none';
      $('#lembT', el).textContent = emb ? `Quantas unidades vêm em 1 ${f.unidade.value}?` : 'Quantas unidades vêm em cada?';
    };
    f.unidade.addEventListener('change', tv);
    $$('#segCat button', el).forEach(b => b.onclick = () => {
      cat = b.dataset.c; $$('#segCat button', el).forEach(x => x.classList.toggle('on', x === b));
      if (novo) f.unidade.value = cat === 'bebida' ? 'garrafa' : 'un';
      tv();
    }); tv();
    if (novo && !p.nome) setTimeout(() => f.nome.focus(), 50);
    f.onsubmit = e => {
      e.preventDefault();
      const d = { nome: f.nome.value.trim(), categoria: cat, unidade: f.unidade.value, volumeMl: cat === 'bebida' && !ehEmbalagem(f.unidade.value) ? num(f.volumeMl.value) : 0, porEmbalagem: ehEmbalagem(f.unidade.value) || cat === 'componente' ? num(f.porEmbalagem.value) : 0, estoque: num(f.estoque.value), minimo: num(f.minimo.value), custoMedio: num(f.custoMedio.value) };
      if (!d.nome) return;
      let id;
      if (novo) { id = store.add('produtos', { ...d, criadoEm: Date.now() }); registrar('Cadastrou item', `${d.nome} · ${fmtN(d.estoque)} ${d.unidade}`); }
      else {
        id = p.id; store.update('produtos', p.id, d);
        const mud = [];
        if (d.nome !== p.nome) mud.push(`nome: ${p.nome} → ${d.nome}`);
        if (r3(d.estoque) !== r3(p.estoque || 0)) mud.push(`estoque: ${fmtN(p.estoque)} → ${fmtN(d.estoque)}`);
        if (r3(d.custoMedio) !== r3(p.custoMedio || 0)) mud.push(`custo: ${brl(p.custoMedio)} → ${brl(d.custoMedio)}`);
        if (r3(d.minimo) !== r3(p.minimo || 0)) mud.push(`aviso: ${fmtN(p.minimo)} → ${fmtN(d.minimo)}`);
        if (mud.length) registrar('Alterou item', `${d.nome}: ${mud.join('; ')}`);
      }
      sh.close(); toast('Item salvo');
      if (onSaved) onSaved(id);
    };
    if (!novo) $('#del', el).onclick = () => {
      if (!confirm('Excluir "' + p.nome + '"? As compras e eventos antigos continuam com o nome registrado.')) return;
      store.batch(() => {
        store.remove('produtos', p.id);
        store.saveConfig({ ...state.config, mix: (state.config.mix || []).filter(m => m.produtoId !== p.id), componentes: (state.config.componentes || []).filter(c => c.produtoId !== p.id) });
        registrar('Excluiu item', p.nome);
      });
      sh.close(); toast('Item excluído');
    };
  });
}

// ---------------------------------------------------------------- editor de itens (compra / evento)
// Campo de busca: digite o nome, escolha da lista ou cadastre um item novo ali mesmo.
function itemsEditor(box, itens, mode, onChange, opts = {}) {
  box.innerHTML = `<div class="items"></div><button type="button" class="addrow" data-add>＋ Adicionar item</button>`;
  const wrap = $('.items', box);
  const nomeDe = it => prod(it.produtoId)?.nome || it.nome || '';
  const rowHtml = it => `
    <div class="it" data-pid="${esc(it.produtoId || '')}" data-cu="${it.custoUnit ?? ''}" data-orig="${esc(it.produtoId || '')}" data-nome="${esc(it.nome || '')}">
      <div class="ac"><input class="acin" placeholder="Qual item? (ex.: Vodka, Gelo)" value="${esc(nomeDe(it))}" autocomplete="off" enterkeyhint="next"><div class="acl" hidden></div></div>
      <div class="novo" hidden></div>
      <div class="pdica small" hidden></div>
      <div class="g ${mode === 'compra' ? 'cp' : 'ev'}">
        <div><small>Quantidade <span class="un"></span></small><div class="step"><button type="button" data-st="-1" aria-label="Menos">−</button><input data-k="q" inputmode="decimal" value="${inNum(it.qtd)}" placeholder="0"><button type="button" data-st="1" aria-label="Mais">+</button></div></div>
        ${mode === 'compra'
          ? `<div><small>Preço de cada</small><input data-k="u" inputmode="decimal" value="${inNum(it.valorUnit)}" placeholder="R$ 0,00"></div><div><small>Total</small><input data-k="s" inputmode="decimal" value="${inNum(r2((it.qtd || 0) * (it.valorUnit || 0)))}" placeholder="R$ 0,00"></div>`
          : `<div><small>Custo</small><div class="small num" data-k="info" style="padding:8px 0"></div></div>`}
        <button type="button" class="rm" aria-label="Remover">✕</button>
      </div>
    </div>`;
  const custoDe = row => (row.dataset.pid === row.dataset.orig && row.dataset.cu !== '') ? num(row.dataset.cu) : (prod(row.dataset.pid)?.custoMedio || 0);
  const atualiza = (row, silencioso) => {
    const p = prod(row.dataset.pid);
    $('.un', row).textContent = p ? '(' + p.unidade + ')' : '';
    if (mode === 'evento') {
      const q = num($('[data-k=q]', row).value);
      $('[data-k=info]', row).innerHTML = p ? `${brl(q * custoDe(row))}<br><span class="muted">tem ${fmtN(p.estoque)}</span>` : '—';
    }
    if (!silencioso && onChange) onChange();
  };
  const escolher = (row, id) => {
    const p = prod(id); if (!p) return;
    row.dataset.pid = id; $('.acin', row).value = p.nome; $('.novo', row).hidden = true; $('.acin', row).classList.remove('warn');
    const u = $('[data-k=u]', row), s = $('[data-k=s]', row), q = $('[data-k=q]', row);
    if (u && (!num(u.value) || row.dataset.auto === '1')) {
      const loc = opts.getLocal ? opts.getLocal() : '', pl = precoNoLocal(id, loc);
      const v = pl ? pl.valor : (p.ultimoPreco || p.custoMedio || 0);
      if (v) { u.value = inNum(v); s.value = inNum(r2(num(q.value) * v)); row.dataset.auto = '1'; }
      mostraDica(row, pl, loc);
    }
    atualiza(row);
    if (!num(q.value)) setTimeout(() => q.focus(), 30);
  };
  const mostraDica = (row, pl, loc) => {
    const d = $('.pdica', row); if (!d) return;
    if (pl) { d.hidden = false; d.innerHTML = `💲 Preço ${pl.fonte === 'anotado' ? 'anotado' : 'pago'} no ${esc(acharMercado(loc) || loc)} em ${fmtD(pl.data)}`; }
    else d.hidden = true;
  };
  const novoInline = (row, nome) => {
    const box2 = $('.novo', row); box2.hidden = false;
    let cat = 'bebida';
    box2.innerHTML = `<div class="small" style="margin-bottom:6px">Item novo: <b>${esc(nome)}</b></div>
      <div class="seg sm"><button type="button" data-c="bebida" class="on">🍾 Bebida</button><button type="button" data-c="componente">🧊 Componente</button></div>
      <div class="g2"><select data-n="un">${UNIDADES.map(u => `<option ${u === 'garrafa' ? 'selected' : ''}>${u}</option>`).join('')}</select>
      <input data-n="ml" inputmode="numeric" placeholder="ml de cada (ex.: 1000)"><input data-n="emb" inputmode="decimal" placeholder="Quantas un vêm? (ex.: 20)" hidden><button type="button" class="btn sm" data-n="ok">Criar</button></div>`;
    const ajustaEmb = () => { const emb = ehEmbalagem($('[data-n=un]', box2).value); $('[data-n=emb]', box2).hidden = !emb; $('[data-n=ml]', box2).hidden = emb; if (emb) $('[data-n=emb]', box2).placeholder = `Quantas un vêm em 1 ${$('[data-n=un]', box2).value}?`; };
    $('[data-n=un]', box2).onchange = ajustaEmb;
    $$('[data-c]', box2).forEach(b => b.onclick = () => { cat = b.dataset.c; $$('[data-c]', box2).forEach(x => x.classList.toggle('on', x === b)); $('[data-n=un]', box2).value = cat === 'bebida' ? 'garrafa' : 'un'; $('[data-n=ml]', box2).style.visibility = cat === 'bebida' ? '' : 'hidden'; ajustaEmb(); });
    $('[data-n=ok]', box2).onclick = () => {
      registrar('Cadastrou item', nome);
      const unSel = $('[data-n=un]', box2).value, emb = ehEmbalagem(unSel);
      const id = store.add('produtos', { nome, categoria: cat, unidade: unSel, volumeMl: cat === 'bebida' && !emb ? num($('[data-n=ml]', box2).value) : 0, porEmbalagem: emb ? num($('[data-n=emb]', box2).value) : 0, estoque: 0, minimo: 0, custoMedio: 0, criadoEm: Date.now() });
      toast('"' + nome + '" cadastrado no estoque');
      escolher(row, id);
    };
  };
  const bind = row => {
    const inp = $('.acin', row), list = $('.acl', row);
    const mostra = () => {
      const q = inp.value.trim().toLowerCase(), qn = normaliz2(q);
      // na compra: os itens com preço no mercado digitado aparecem primeiro, com o preço
      const loc = mode === 'compra' && opts.getLocal ? opts.getLocal().trim() : '';
      const noLoc = id => loc ? precoNoLocal(id, loc) : null;
      const ordenados = [...state.produtos].filter(p => !q || normaliz2(p.nome).includes(qn)).sort((a, b) => (noLoc(b.id) ? 1 : 0) - (noLoc(a.id) ? 1 : 0) || byNome(a, b));
      const nLoc = loc ? ordenados.filter(p => noLoc(p.id)).length : 0;
      const P = ordenados.slice(0, Math.max(nLoc + 5, q ? 30 : 10));
      const exato = state.produtos.some(p => p.nome.toLowerCase() === q);
      list.innerHTML = (loc && P.some(p => noLoc(p.id)) && !q ? `<div class="small muted" style="padding:6px 10px">${nLoc} item(ns) com preço no ${esc(acharMercado(loc) || loc)}:</div>` : '') + P.map(p => { const pl = noLoc(p.id); return `<button type="button" data-p="${p.id}"><span>${esc(p.nome)}</span><small>${pl ? `💲 ${brl(pl.valor)} · ` : ''}${p.categoria === 'bebida' ? 'Bebida' : 'Componente'} · tem ${fmtN(p.estoque)} ${esc(p.unidade)}</small></button>`; }).join('')
        + (q && !exato ? `<button type="button" data-new="1" class="new">➕ Cadastrar “${esc(inp.value.trim())}”</button>` : '')
        + (!q && !P.length ? '<div class="small muted" style="padding:10px">Digite o nome do item para cadastrar.</div>' : '');
      list.hidden = !list.innerHTML;
    };
    inp.addEventListener('focus', mostra);
    inp.addEventListener('input', () => { row.dataset.pid = ''; $('.novo', row).hidden = true; mostra(); atualiza(row); });
    inp.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 200));
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const b = $('button', list); if (b && !list.hidden) b.click(); } });
    list.addEventListener('pointerdown', e => e.preventDefault());
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; list.hidden = true; if (b.dataset.p) escolher(row, b.dataset.p); else { inp.blur(); novoInline(row, inp.value.trim()); } });
    const q = $('[data-k=q]', row), u = $('[data-k=u]', row), s = $('[data-k=s]', row);
    $$('[data-st]', row).forEach(b => b.onclick = () => { q.value = inNum(Math.max(0, num(q.value) + Number(b.dataset.st))) || '0'; q.dispatchEvent(new Event('input')); });
    if (mode === 'compra') {
      q.oninput = () => { s.value = inNum(r2(num(q.value) * num(u.value))); atualiza(row); };
      u.oninput = () => { row.dataset.auto = '0'; $('.pdica', row).hidden = true; s.value = inNum(r2(num(q.value) * num(u.value))); atualiza(row); };
      s.oninput = () => { row.dataset.auto = '0'; $('.pdica', row).hidden = true; const qq = num(q.value); if (qq) u.value = inNum(r3(num(s.value) / qq)); atualiza(row); };
    } else q.oninput = () => atualiza(row);
    $('.rm', row).onclick = () => { row.remove(); if (!$('.it', wrap)) addRow({}); onChange && onChange(); };
    atualiza(row, true);
  };
  const addRow = it => { const t = document.createElement('div'); t.innerHTML = rowHtml(it); const row = t.firstElementChild; wrap.appendChild(row); bind(row); return row; };
  (itens.length ? itens : [{}]).forEach(addRow);
  $('[data-add]', box).onclick = () => { $('.acin', addRow({})).focus(); };
  return {
    // trocou o mercado: atualiza os preços que o app preencheu sozinho
    reprecificar() {
      const loc = opts.getLocal ? opts.getLocal() : '';
      $$('.it', wrap).forEach(row => { if (row.dataset.pid && row.dataset.auto !== '0') { const pl = precoNoLocal(row.dataset.pid, loc), u = $('[data-k=u]', row), s = $('[data-k=s]', row), q = $('[data-k=q]', row); if (pl && u) { u.value = inNum(pl.valor); s.value = inNum(r2(num(q.value) * pl.valor)); row.dataset.auto = '1'; } mostraDica(row, pl, loc); } });
      onChange && onChange();
    },
    // linhas com texto digitado mas sem item escolhido
    semItem() { const r = $$('.it', wrap).filter(row => !row.dataset.pid && $('.acin', row).value.trim()); r.forEach(row => $('.acin', row).classList.add('warn')); return r.length; },
    read() {
      return $$('.it', wrap).map(row => {
        const pid = row.dataset.pid; if (!pid) return null;
        const q = num($('[data-k=q]', row).value); if (!(q > 0)) return null;
        const nome = prod(pid)?.nome || row.dataset.nome || '';
        return mode === 'compra' ? { produtoId: pid, nome, qtd: r3(q), valorUnit: r3(num($('[data-k=u]', row).value)) }
          : { produtoId: pid, nome, qtd: r3(q), custoUnit: r3(custoDe(row)) };
      }).filter(Boolean);
    },
    set(novos) { wrap.innerHTML = ''; (novos.length ? novos : [{}]).forEach(addRow); onChange && onChange(); },
    // junta itens novos aos que já estão (soma a quantidade se o item já estiver na lista)
    adicionar(lista) {
      $$('.it', wrap).filter(r => !r.dataset.pid && !($('.acin', r)?.value || '').trim()).forEach(r => r.remove());
      lista.forEach(it => {
        const ja = $$('.it', wrap).find(r => r.dataset.pid === it.produtoId);
        if (ja) { const q = $('[data-k=q]', ja); q.value = inNum(r3(num(q.value) + it.qtd)); q.dispatchEvent(new Event('input')); return; }
        const row = addRow(it); row.dataset.auto = '1';
      });
      if (!$('.it', wrap)) addRow({});
      onChange && onChange();
    }
  };
}

// ---------------------------------------------------------------- COMPRAS
let buscaCompra = '';
function vCompras() {
  app.innerHTML = `<h2>Compras</h2>${ehPC() ? `<div class="acoes"><button class="btn sec sm" data-pc="importarCompras">📥 Importar planilha</button><button class="btn sec sm" data-pc="excelCompras">⬇️ Excel</button><button class="btn sec sm" data-pc="anotarPreco">💲 Anotar preço sem comprar</button><a class="btn sec sm" href="#mercados">🏪 Mercados</a></div>` : `<div class="acoes"><button class="btn sec sm" data-pc="anotarPreco">💲 Anotar preço sem comprar</button><a class="btn sec sm" href="#mercados">🏪 Mercados</a></div>`}${state.compras.length ? `<input class="search" id="busca" placeholder="Buscar por local, item ou cartão…" value="${esc(buscaCompra)}">` : ''}<div id="lista"></div>
    <button class="fab" data-act="novaCompra">＋ Compra</button>`;
  const desenha = () => {
    const b = buscaCompra.toLowerCase();
    const C = state.compras.filter(c => !b || (c.local || '').toLowerCase().includes(b) || descrevePag(c).toLowerCase().includes(b) || c.itens.some(i => (i.nome || '').toLowerCase().includes(b)))
      .sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.criadoEm || 0) - (a.criadoEm || 0));
    if (!C.length) { $('#lista').innerHTML = state.compras.length ? '<div class="empty">Nenhuma compra encontrada</div>' : `<div class="card empty"><div style="font-size:36px">🛒</div><b>Nenhuma compra ainda</b><p class="small">Toque em <b>＋ Compra</b> e anote o que comprou, onde e quanto pagou. Os itens entram no estoque sozinhos.</p></div>`; return; }
    const grupos = {}; C.forEach(c => (grupos[(c.data || '').slice(0, 7)] ||= []).push(c));
    if (ehPC()) {
      $('#lista').innerHTML = `<div class="tbl"><table class="t big"><thead><tr><th>Data</th><th>Local</th><th>Itens</th><th>Pagamento</th><th>Lançado por</th><th>Total</th></tr></thead><tbody>${Object.entries(grupos).map(([m, cs]) =>
        `<tr class="grp"><td colspan="5">${m ? fmtMes(m) : 'Sem data'}</td><td>${brl(cs.reduce((s, c) => s + (c.total || 0), 0))}</td></tr>` +
        cs.map(c => `<tr class="click" data-c="${c.id}"><td data-v="${esc(c.data || '')}">${fmtD(c.data)}</td><td><b>${esc(c.local || 'Sem local')}</b></td><td class="wrap">${esc(c.itens.map(i => fmtN(i.qtd) + ' ' + i.nome).join(', '))}</td><td>${esc(descrevePag(c) || '—')}</td><td>${esc(c.por || '—')}</td><td data-v="${c.total || 0}"><b>${brl(c.total)}</b></td></tr>`).join('')).join('')}</tbody></table></div>`;
      $$('[data-c]', app).forEach(r => r.onclick = () => formCompra(state.compras.find(c => c.id === r.dataset.c)));
      ativarOrdenacao(); bindCommon();
      return;
    }
    $('#lista').innerHTML = Object.entries(grupos).map(([m, cs]) => `<h3 style="display:flex;justify-content:space-between"><span>${m ? fmtMes(m) : 'Sem data'}</span><span class="num">${brl(cs.reduce((s, c) => s + (c.total || 0), 0))}</span></h3>
      <div class="list">${cs.map(c => `<div class="row" data-c="${c.id}"><div class="main"><div class="t">${esc(c.local || 'Sem local')}</div><div class="d">${fmtD(c.data)} · ${esc(c.itens.map(i => i.nome).slice(0, 3).join(', '))}${c.itens.length > 3 ? '…' : ''}${c.por ? ' · por ' + esc(c.por) : ''}</div>${descrevePag(c) ? `<div class="d">💳 ${esc(descrevePag(c))}</div>` : ''}</div><div class="r"><b>${brl(c.total)}</b><div class="d">${c.itens.length} item(ns)</div></div></div>`).join('')}</div>`).join('');
    $$('[data-c]', app).forEach(r => r.onclick = () => formCompra(state.compras.find(c => c.id === r.dataset.c)));
  };
  const bu = $('#busca'); if (bu) bu.oninput = e => { buscaCompra = e.target.value; desenha(); };
  desenha(); bindCommon();
}
// forma de pagamento da compra
const FORMAS_PAG = [['dinheiro', '💵 Dinheiro'], ['pix', '⚡ Pix'], ['debito', '💳 Débito'], ['credito', '💳 Crédito'], ['outro', 'Outro']];
function descrevePag(c) {
  const p = c && c.pagamento; if (!p || !p.forma) return '';
  const nome = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito', outro: 'Outro' }[p.forma] || '';
  const parc = p.forma === 'credito' ? ' ' + (p.parcelas > 1 ? p.parcelas + 'x' : 'à vista') : '';
  return nome + parc + (p.cartao && (p.forma === 'credito' || p.forma === 'debito') ? ' · ' + p.cartao : '');
}
const cartoesUsados = () => [...new Map([...state.compras].sort((a, b) => (b.criadoEm || 0) - (a.criadoEm || 0)).map(c => c.pagamento?.cartao).filter(Boolean).map(n => [n.toLowerCase(), n])).values()].slice(0, 8);
// acha o mercado pelo nome, mesmo escrito diferente ("joca" acha "Depósito de bebidas JOCA")
function acharMercado(texto) {
  const t = normaliz2(texto); if (t.length < 3) return null;
  const { nomesLoc } = tabelaPrecos(); const ks = Object.keys(nomesLoc);
  const exato = ks.find(k => normaliz2(k) === t); if (exato) return nomesLoc[exato];
  // parecido: só aceita se servir para UM mercado (ex.: "Atacadão" com duas lojas Atacadão não adivinha)
  const parecidos = ks.filter(k => { const n = normaliz2(k); return n.includes(t) || (n.length >= 3 && t.includes(n)); });
  return parecidos.length === 1 ? nomesLoc[parecidos[0]] : null;
}
// itens com preço num mercado
function itensDoMercado(local) {
  const m = acharMercado(local); if (!m) return [];
  const k = m.toLowerCase(), { T } = tabelaPrecos();
  return Object.keys(T).filter(pid => T[pid][k] && prod(pid)).map(pid => ({ p: prod(pid), ...T[pid][k] })).sort((a, b) => byNome(a.p, b.p));
}
// preço conhecido do item num mercado (anotado ou pago)
function precoNoLocal(pid, local) {
  if (!pid || !local) return null;
  const m = acharMercado(local); if (!m) return null;
  const x = tabelaPrecos().T[pid]?.[m.toLowerCase()];
  return x ? { valor: x.valor, fonte: x.fonte, data: x.data } : null;
}
// marca vários itens do mercado de uma vez, com a quantidade de cada
function escolherItensMercado(local, onAdd) {
  const mercado = acharMercado(local), L = itensDoMercado(local);
  openSheet('🏪 ' + mercado, `
    <p class="small muted" style="margin-top:-6px">Coloque a quantidade só no que você comprou. O preço já vem da lista do mercado (dá para mudar depois).</p>
    <input class="search" id="imBusca" placeholder="Buscar item… (${L.length} itens)">
    <div class="imlist">${L.map(x => `<div class="imr" data-pid="${x.p.id}" data-nome="${esc(normaliz2(x.p.nome))}"><div class="m"><b>${esc(x.p.nome)}</b><div class="small muted">${brl(x.valor)} por ${esc(x.p.unidade)} · ${fmtD(x.data)}</div></div>
      <div class="stp"><button type="button" data-d="-1" aria-label="Menos">−</button><input inputmode="decimal" placeholder="0"><button type="button" data-d="1" aria-label="Mais">+</button></div></div>`).join('')}</div>
    <div class="sfoot"><span class="small muted" id="imInfo">Nenhum item marcado</span><button class="btn big" id="imOk" disabled>Adicionar</button></div>`, (el, sh) => {
    const precoDe = pid => L.find(x => x.p.id === pid).valor;
    const marcados = () => $$('.imr', el).map(r => ({ r, q: num($('input', r).value) })).filter(x => x.q > 0);
    const info = () => { const M = marcados(), t = M.reduce((s2, x) => s2 + x.q * precoDe(x.r.dataset.pid), 0);
      $('#imInfo', el).innerHTML = M.length ? `${M.length} item(ns) · <b>${brl(t)}</b>` : 'Nenhum item marcado'; $('#imOk', el).disabled = !M.length;
      $('#imOk', el).textContent = M.length ? `Adicionar ${M.length} item(ns)` : 'Adicionar';
      $$('.imr', el).forEach(r => r.classList.toggle('on', num($('input', r).value) > 0)); };
    $$('.imr', el).forEach(r => {
      const i = $('input', r); i.oninput = info;
      $$('[data-d]', r).forEach(b => b.onclick = () => { i.value = inNum(Math.max(0, r3(num(i.value) + +b.dataset.d))) || ''; info(); });
    });
    $('#imBusca', el).oninput = e => { const t = normaliz2(e.target.value); $$('.imr', el).forEach(r => r.hidden = !!t && !r.dataset.nome.includes(t)); };
    $('#imOk', el).onclick = () => { const M = marcados(); onAdd(M.map(x => { const p = prod(x.r.dataset.pid); return { produtoId: p.id, nome: p.nome, qtd: r3(x.q), valorUnit: precoDe(p.id) }; })); sh.close(); toast(M.length + ' item(ns) adicionados ✔'); };
  });
}
function formCompra(c, pre) {
  const novo = !c; c = c || { data: hoje(), local: pre?.local || '', itens: pre?.itens || [] };
  const recentes = locaisConhecidos().slice(0, 6);
  openSheet(novo ? 'Nova compra' : 'Editar compra', `
    <form id="fc">
      <label class="f">Onde comprou?<input name="local" value="${esc(c.local)}" placeholder="Ex.: Atacadão, Assaí, mercado do bairro" autocomplete="off"></label>
      ${recentes.length ? `<div class="chips mini">${recentes.map(l => `<button type="button" class="chip" data-loc="${esc(l)}">${esc(l)}</button>`).join('')}</div>` : ''}
      <label class="f inline">Data da compra <input type="date" name="data" value="${esc(c.data)}" required></label>
      <h3>O que comprou</h3>
      <button type="button" class="btn sec sm" id="itensMerc" hidden style="margin:-2px 0 10px"></button>
      <div id="itens"></div>
      <h3>Como pagou</h3>
      <div class="chips mini" id="pgForma">${FORMAS_PAG.map(([k, l]) => `<button type="button" class="chip ${c.pagamento?.forma === k ? 'on' : ''}" data-pg="${k}">${l}</button>`).join('')}</div>
      <div id="pgCartao" ${['credito', 'debito'].includes(c.pagamento?.forma) ? '' : 'hidden'}>
        <div class="two"><label class="f">Qual cartão?<input name="cartao" value="${esc(c.pagamento?.cartao || '')}" placeholder="Ex.: Cartão Bryan, Nubank do pai" autocomplete="off"></label>
        <label class="f" id="pgParc" ${c.pagamento?.forma === 'credito' ? '' : 'hidden'}>Em quantas vezes?<select name="parcelas">${Array.from({ length: 12 }, (_, i) => i + 1).map(n => `<option value="${n}" ${(c.pagamento?.parcelas || 1) === n ? 'selected' : ''}>${n === 1 ? 'À vista (1x)' : n + 'x'}</option>`).join('')}</select></label></div>
        ${cartoesUsados().length ? `<div class="chips mini">${cartoesUsados().map(n => `<button type="button" class="chip" data-cart="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
        <div class="small muted" id="pgValParc"></div>
      </div>
      <label class="f" style="margin-top:12px">Observação (opcional)<input name="obs" value="${esc(c.obs)}" placeholder="Ex.: nota fiscal na gaveta"></label>
      ${novo ? '' : '<button type="button" class="btn danger sm" id="del" style="margin-top:4px">Excluir compra</button>'}
      <div class="sfoot"><div><small class="muted">Total da compra</small><div id="tot" class="num"></div></div><button class="btn big">Salvar compra</button></div>
    </form>`, (el, sh) => {
    const f = $('#fc', el);
    $$('[data-loc]', el).forEach(b => b.onclick = () => { f.local.value = b.dataset.loc; f.local.dispatchEvent(new Event('change')); $$('[data-loc]', el).forEach(x => x.classList.toggle('on', x === b)); });
    let forma = c.pagamento?.forma || '';
    const valParc = () => { const t = ed ? ed.read().reduce((s, i) => s + i.qtd * i.valorUnit, 0) : 0; const n = +f.parcelas.value || 1; $('#pgValParc', el).textContent = forma === 'credito' && n > 1 && t ? `${n}x de ${brl(t / n)}` : ''; };
    $$('[data-pg]', el).forEach(b => b.onclick = () => {
      forma = forma === b.dataset.pg ? '' : b.dataset.pg;
      $$('[data-pg]', el).forEach(x => x.classList.toggle('on', x.dataset.pg === forma));
      $('#pgCartao', el).hidden = !['credito', 'debito'].includes(forma); $('#pgParc', el).hidden = forma !== 'credito'; valParc();
    });
    $$('[data-cart]', el).forEach(b => b.onclick = () => { f.cartao.value = b.dataset.cart; });
    f.parcelas.onchange = valParc;
    const tot = () => { $('#tot', el).textContent = brl(ed.read().reduce((s, i) => s + i.qtd * i.valorUnit, 0)); valParc(); };
    const ed = itemsEditor($('#itens', el), c.itens, 'compra', tot, { getLocal: () => f.local.value });
    const btMerc = () => { const L = itensDoMercado(f.local.value), b = $('#itensMerc', el); b.hidden = !L.length; if (L.length) b.innerHTML = `🏪 Escolher da lista do ${esc(acharMercado(f.local.value))} <span class="muted">(${L.length} itens)</span>`; };
    f.local.addEventListener('change', () => { ed.reprecificar(); btMerc(); });
    f.local.addEventListener('input', btMerc); btMerc();
    $('#itensMerc', el).onclick = () => escolherItensMercado(f.local.value, lista => { ed.adicionar(lista); tot(); }); tot();
    if (novo) setTimeout(() => (recentes.length ? $('.acin', el) : f.local).focus(), 80);
    f.onsubmit = e => {
      e.preventDefault();
      if (ed.semItem()) return toast('Toque no nome do item na lista (ou em "Cadastrar") para confirmar');
      const itens = ed.read(); if (!itens.length) return toast('Adicione pelo menos um item com quantidade');
      const nova = { data: f.data.value, local: f.local.value.trim(), itens, total: r2(itens.reduce((s, i) => s + i.qtd * i.valorUnit, 0)), obs: f.obs.value.trim(), criadoEm: c.criadoEm || Date.now(), por: c.por || nomeUsuario() };
      nova.local = acharMercado(nova.local) || nova.local;   // "joca" vira "Depósito de bebidas JOCA"
      nova.pagamento = forma ? { forma, cartao: ['credito', 'debito'].includes(forma) ? f.cartao.value.trim() : '', parcelas: forma === 'credito' ? (+f.parcelas.value || 1) : 1 } : null;
      salvarCompra(novo ? null : c, nova); sh.close(); toast('Compra salva ✔ Estoque atualizado');
    };
    if (!novo) $('#del', el).onclick = () => { if (confirm('Excluir esta compra? As quantidades saem do estoque.')) { excluirCompra(c); sh.close(); toast('Compra excluída'); } };
  });
}

// ---------------------------------------------------------------- EVENTOS
let filtroEv = 'prox';
const STATUS = { orcamento: ['Orçamento', 'orc'], confirmado: ['Confirmado', 'conf'], realizado: ['Realizado', 'real'] };
function rowEvento(e) {
  const st = STATUS[e.status] || STATUS.orcamento; const l = lucroEvento(e); const g = somaGastos(e.id);
  return `<div class="row" data-ev="${e.id}"><div class="main"><div class="t">${esc(e.nome || 'Evento')}</div><div class="d">${fmtD(e.data)}${e.convidados ? ' · ' + e.convidados + ' conv.' : ''}${e.cliente ? ' · ' + esc(e.cliente) : ''}</div>
    ${eventoPendente(e) ? '<span class="tag orc">⚠️ completar</span> ' : `<span class="tag ${st[1]}">${st[0]}</span> `}${e.baixado ? '<span class="tag ok">estoque baixado</span>' : ''}</div>
    <div class="r">${e.preco ? `<b>${brl(e.preco)}</b><div class="d ${l < 0 ? 'neg' : 'pos'}">lucro ${brl(l)}</div>` : `<div class="d">gastos</div><b>${brl(g)}</b>`}</div></div>`;
}
function vEventos() {
  let E = [...state.eventos];
  const nPend = E.filter(eventoPendente).length;
  if (filtroEv === 'pend' && !nPend) filtroEv = 'prox';
  if (filtroEv === 'prox') E = E.filter(e => e.status !== 'realizado').sort((a, b) => (a.data || '').localeCompare(b.data || ''));
  else if (filtroEv === 'pend') E = E.filter(eventoPendente).sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  else if (filtroEv === 'real') E = E.filter(e => e.status === 'realizado').sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  else E.sort((a, b) => (b.data || '').localeCompare(a.data || ''));
  const real = state.eventos.filter(e => e.status === 'realizado');
  app.innerHTML = `<h2>Eventos</h2>
    <button class="rapido" data-act="gastoRapido"><span>⚡</span><div><b>Gasto rápido</b><small>Está no evento? Anote o que saiu (ex.: 1 L de vodka, 20 copos) e complete o resto depois.</small></div></button>
    ${ehPC() ? `<div class="acoes"><div class="seg sm" style="margin:0"><button type="button" class="${modoEv === 'lista' ? 'on' : ''}" data-me="lista">☰ Lista</button><button type="button" class="${modoEv === 'cal' ? 'on' : ''}" data-me="cal">📅 Calendário</button></div><button class="btn sec sm" data-pc="excelEventos">⬇️ Excel</button></div>` : ''}
    ${ehPC() && modoEv === 'cal' ? calendarioHTML() : `<div class="chips">${[['prox', 'A realizar'], ...(nPend ? [['pend', `⚠️ Completar (${nPend})`]] : []), ['real', 'Realizados'], ['todos', 'Todos']].map(([k, l]) => `<button class="chip ${filtroEv === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    ${filtroEv === 'real' && real.length ? `<div class="grid" style="margin-bottom:12px"><div class="kpi"><div class="l">Faturado</div><div class="v">${brl(real.reduce((s, e) => s + (Number(e.preco) || 0), 0))}</div></div><div class="kpi"><div class="l">Lucro total</div><div class="v">${brl(real.reduce((s, e) => s + lucroEvento(e), 0))}</div></div></div>` : ''}
    ${E.length && ehPC() ? `<div class="tbl"><table class="t big"><thead><tr><th>Data</th><th>Evento</th><th>Cliente</th><th>Convidados</th><th>Situação</th><th>Cobrado</th><th>Lucro</th></tr></thead><tbody>${E.map(e => {
      const st = STATUS[e.status] || STATUS.orcamento; const l = lucroEvento(e);
      return `<tr class="click" data-ev="${e.id}"><td data-v="${esc(e.data || '')}">${fmtD(e.data)}</td><td><b>${esc(e.nome || 'Evento')}</b>${e.local ? `<div class="small muted">${esc(e.local)}</div>` : ''}</td><td>${esc(e.cliente || '—')}</td><td data-v="${e.convidados || 0}">${e.convidados || '—'}</td>
        <td>${eventoPendente(e) ? '<span class="tag orc">⚠️ completar</span>' : `<span class="tag ${st[1]}">${st[0]}</span>`}${e.baixado ? ' <span class="tag ok">baixado</span>' : ''}</td><td data-v="${e.preco || 0}">${e.preco ? brl(e.preco) : '—'}</td><td data-v="${l}" class="${l < 0 ? 'neg' : 'pos'}"><b>${e.preco ? brl(l) : '—'}</b></td></tr>`;
    }).join('')}</tbody></table></div>`
    : `<div class="list">${E.length ? E.map(rowEvento).join('') : '<div class="empty">Nenhum evento aqui.<br>Crie um em <b>＋ Evento</b>, use o <b>Gasto rápido</b> ou salve um orçamento.</div>'}</div>`}`}
    <button class="fab" data-act="novoEvento">＋ Evento</button>`;
  $$('[data-f]').forEach(b => b.onclick = () => { filtroEv = b.dataset.f; render(); });
  $$('[data-me]').forEach(b => b.onclick = () => { modoEv = b.dataset.me; render(); });
  if (ehPC() && modoEv === 'cal') bindCalendario();
  ativarOrdenacao(); bindCommon();
}

// Gasto rápido: valor + o quê + qual evento. Se não houver evento, cria um "a completar".
// Gasto rápido = anotar O QUE saiu do estoque durante o evento e QUANTO (com unidade).
// Ex.: 500 ml de vodka, 1 L, 20 copos, 1 embalagem de copos. Sai do estoque na hora.
// pergunta uma vez quantas unidades vêm na embalagem (bandeja, pacote...) e guarda no item
function perguntarEmbalagem(p, cb) {
  openSheet('Quantas vêm?', `<form id="fem"><p style="margin-top:0">Quantas unidades vêm em <b>1 ${esc(p.unidade)}</b> de <b>${esc(p.nome)}</b>?</p>
    <label class="f">Unidades por ${esc(p.unidade)}<input name="n" inputmode="decimal" placeholder="Ex.: 20" required></label>
    <p class="small muted">Se varia, coloque a média. Dá para mudar depois no cadastro do item, no Estoque.</p>
    <div class="sfoot"><span></span><button class="btn big">Salvar</button></div></form>`, (el, sh) => {
    const f = $('#fem', el); setTimeout(() => f.n.focus(), 60);
    f.onsubmit = e => { e.preventDefault(); const n = num(f.n.value); if (!(n > 0)) return toast('Digite quantas unidades vêm');
      store.batch(() => { store.update('produtos', p.id, { porEmbalagem: n }); registrar('Alterou item', `${p.nome}: ${fmtN(n)} unidades por ${p.unidade}`); });
      sh.close(); setTimeout(() => cb && cb(), 80); };
  });
}
function unidadesDe(p) {
  if (!p) return [];
  const u = p.unidade || 'un';
  const ops = [];
  if (p.volumeMl > 0) { ops.push({ id: 'ml', nome: 'ml', fator: 1 / p.volumeMl }); ops.push({ id: 'L', nome: 'litro(s)', fator: 1000 / p.volumeMl }); }
  if (u === 'kg') ops.push({ id: 'g', nome: 'g', fator: 0.001 });
  if (u === 'L' && !(p.volumeMl > 0)) ops.push({ id: 'ml', nome: 'ml', fator: 0.001 });
  if (p.porEmbalagem > 0) ops.push({ id: 'uni', nome: 'unidade(s)', fator: 1 / p.porEmbalagem });
  else if (ehEmbalagem(u)) ops.push({ id: 'uni?', nome: 'unidade(s)…', fator: 0 });   // ainda não sabe quantos vêm: pergunta na hora
  ops.push({ id: 'base', nome: u === 'un' ? 'unidade(s)' : u + (/[aeiou]$/.test(u) ? '(s)' : ''), fator: 1 });
  return ops;
}
const custoConsumo = g => (Number(g.valor) || 0) + (Number(g.qtd) || 0) * (Number(g.custoUnit) || 0);
function descreveConsumo(g) {
  if (!g.produtoId && !g.qtd) return (g.categoria || 'Gasto') + (g.descricao ? ' · ' + g.descricao : '');
  const p = prod(g.produtoId); const nome = p?.nome || g.nome || 'Item';
  const inf = g.qtdInformada ? fmtN(g.qtdInformada) + ' ' + (g.unidadeInformada || '') : fmtN(g.qtd) + ' ' + (p?.unidade || '');
  return inf.trim() + ' de ' + nome;
}
function gastoRapido(eventoFixo, onSaved) {
  const opcoes = state.eventos.filter(e => e.status !== 'realizado' || e.data === hoje())
    .sort((a, b) => Math.abs(new Date(a.data) - new Date(hoje())) - Math.abs(new Date(b.data) - new Date(hoje()))).slice(0, 5);
  let evSel = eventoFixo || (opcoes.find(e => e.data === hoje())?.id) || '__novo';
  let pid = '', uni = 'base';
  // itens mais usados nos gastos rápidos aparecem primeiro
  const freq = {}; state.gastos.forEach(g => { if (g.produtoId) freq[g.produtoId] = (freq[g.produtoId] || 0) + 1; });
  openSheet('⚡ Gasto rápido', `
    <form id="fg">
      <p class="small muted" style="margin-top:-6px">Anote o que saiu do estoque no evento. Sai do estoque na hora; o resto você completa depois.</p>
      <div class="f">O que saiu?
        <div class="ac"><input class="acin" id="gItem" placeholder="Digite: vodka, copos, gelo…" autocomplete="off"><div class="acl" hidden></div></div>
        <div class="chips wrap" id="gSug"></div>
      </div>
      <div id="gQtdBox" hidden>
        <div class="f">Quanto?<div class="qtdrow"><input id="gQtd" inputmode="decimal" placeholder="0"><div class="chips wrap" id="gUni"></div></div></div>
        <div class="prev" id="gPrev"></div>
      </div>
      ${eventoFixo ? '' : `<div class="f">De qual evento?<div class="chips wrap" id="gEv">${opcoes.map(e => `<button type="button" class="chip ${evSel === e.id ? 'on' : ''}" data-e="${e.id}">${esc(e.nome || 'Evento')} · ${fmtD(e.data).slice(0, 5)}</button>`).join('')}<button type="button" class="chip ${evSel === '__novo' ? 'on' : ''}" data-e="__novo">➕ Evento novo (completo depois)</button></div></div>`}
      <div id="gJa"></div>
      <div class="sfoot"><button type="button" class="btn sec big" id="gMais">Anotar e mais um</button><button class="btn big">Anotar</button></div>
    </form>`, (el, sh) => {
    const f = $('#fg', el), inp = $('#gItem', el), list = $('.acl', el);
    const sug = () => {
      const P = state.produtos.filter(temEstoque).sort((a, b) => (freq[b.id] || 0) - (freq[a.id] || 0) || byNome(a, b)).slice(0, 6);
      $('#gSug', el).innerHTML = pid ? '' : P.map(p => `<button type="button" class="chip" data-sp="${p.id}">${esc(p.nome)}</button>`).join('');
      $$('[data-sp]', el).forEach(b => b.onclick = () => escolher(b.dataset.sp));
    };
    const prev = () => {
      const p = prod(pid); if (!p) return;
      const op = unidadesDe(p).find(o => o.id === uni) || unidadesDe(p).slice(-1)[0];
      const q = num($('#gQtd', el).value) * op.fator;
      $('#gPrev', el).innerHTML = q > 0 ? `= <b>${fmtN(q, 3)} ${esc(p.unidade)}</b> · custo ${brl(q * (p.custoMedio || 0))} · fica <b>${fmtN((p.estoque || 0) - q)}</b> no estoque` : `No estoque: ${fmtN(p.estoque)} ${esc(p.unidade)}`;
    };
    const escolher = id => {
      const p = prod(id); if (!p) return;
      pid = id; inp.value = p.nome; list.hidden = true; inp.classList.remove('warn');
      const ops = unidadesDe(p); uni = (ops.find(o => o.id !== 'uni?') || ops[0]).id;
      $('#gUni', el).innerHTML = ops.map(o => `<button type="button" class="chip ${o.id === uni ? 'on' : ''}" data-u="${o.id}">${esc(o.nome)}</button>`).join('');
      $$('[data-u]', el).forEach(b => b.onclick = () => {
        if (b.dataset.u === 'uni?') return perguntarEmbalagem(p, () => { escolher(id); uni = 'uni'; $$('[data-u]', el).forEach(x => x.classList.toggle('on', x.dataset.u === 'uni')); prev(); });
        uni = b.dataset.u; $$('[data-u]', el).forEach(x => x.classList.toggle('on', x === b)); prev(); });
      $('#gQtdBox', el).hidden = false; sug(); prev();
      setTimeout(() => $('#gQtd', el).focus(), 30);
    };
    const mostra = () => {
      const q = inp.value.trim().toLowerCase();
      if (!q) { list.hidden = true; return; }   // vazio: os atalhos (chips) ficam visíveis
      const P = [...state.produtos].sort((a, b) => (temEstoque(b) - temEstoque(a)) || byNome(a, b)).filter(p => p.nome.toLowerCase().includes(q)).slice(0, 7);
      const exato = state.produtos.some(p => p.nome.toLowerCase() === q);
      list.innerHTML = P.map(p => `<button type="button" data-p="${p.id}"><span>${esc(p.nome)}</span><small>${temEstoque(p) ? 'tem ' + fmtN(p.estoque) + ' ' + esc(p.unidade) : '⚠️ sem estoque'}</small></button>`).join('')
        + (q && !exato ? `<button type="button" class="new" data-new="1">➕ Cadastrar “${esc(inp.value.trim())}”</button>` : '');
      list.hidden = !list.innerHTML;
    };
    inp.addEventListener('focus', mostra);
    inp.addEventListener('input', () => { pid = ''; $('#gQtdBox', el).hidden = true; mostra(); sug(); });
    inp.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 200));
    list.addEventListener('pointerdown', e => e.preventDefault());
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; list.hidden = true;
      if (b.dataset.p) escolher(b.dataset.p); else { inp.blur(); formProduto(null, id => escolher(id), inp.value.trim()); } });
    $('#gQtd', el).oninput = prev;
    $$('[data-e]', el).forEach(b => b.onclick = () => { evSel = b.dataset.e; $$('[data-e]', el).forEach(x => x.classList.toggle('on', x === b)); ja(); });
    const ja = () => {
      const G = evSel && evSel !== '__novo' ? gastosDe(evSel).slice(-4).reverse() : [];
      $('#gJa', el).innerHTML = G.length ? `<div class="small muted" style="margin:6px 0 4px">Já anotado neste evento:</div><div class="small">${G.map(g => '• ' + esc(descreveConsumo(g))).join('<br>')}</div>` : '';
    };
    sug(); ja();
    if (!state.produtos.length) setTimeout(() => inp.focus(), 80);
    const salvar = continuar => {
      const p = prod(pid);
      if (!p) { inp.classList.add('warn'); return toast('Escolha o item na lista (ou cadastre)'); }
      const op = unidadesDe(p).find(o => o.id === uni) || unidadesDe(p).slice(-1)[0];
      const informado = num($('#gQtd', el).value); const qtd = r3(informado * op.fator);
      if (!(qtd > 0)) return toast('Digite a quantidade');
      let eventoId = evSel; let criou = false;
      store.batch(() => {
        if (eventoId === '__novo') {
          eventoId = store.add('eventos', { nome: 'Evento de ' + fmtD(hoje()).slice(0, 5), data: hoje(), status: 'confirmado', convidados: 0, horas: 0, preco: 0, outrosCustos: 0, itens: [], pendente: true, criadoEm: Date.now(), por: nomeUsuario() });
          criou = true;
        }
        store.add('gastos', { tipo: 'consumo', eventoId, produtoId: p.id, nome: p.nome, qtd, qtdInformada: informado, unidadeInformada: op.id === 'base' ? p.unidade : (op.id === 'uni' ? 'un' : op.id), custoUnit: r3(p.custoMedio || 0), data: hoje(), criadoEm: Date.now(), por: nomeUsuario() });
        store.inc('produtos', p.id, 'estoque', -qtd);
        registrar('Gasto rápido', `${fmtN(informado)} ${op.id === 'base' ? p.unidade : op.nome} de ${p.nome}`);
      });
      toast('Anotado: ' + fmtN(informado) + ' ' + (op.id === 'base' ? p.unidade : op.nome) + ' de ' + p.nome + (criou ? ' · complete o evento depois' : ''));
      if (onSaved) onSaved();
      if (continuar) {
        if (criou) { evSel = eventoId; const b = $('[data-e="__novo"]', el); if (b) { b.dataset.e = eventoId; b.textContent = 'Evento de ' + fmtD(hoje()).slice(0, 5) + ' (novo)'; } }
        pid = ''; inp.value = ''; $('#gQtd', el).value = ''; $('#gQtdBox', el).hidden = true; sug(); ja();
      } else sh.close();
    };
    f.onsubmit = e => { e.preventDefault(); salvar(false); };
    $('#gMais', el).onclick = () => salvar(true);
  });
}
function apagarConsumo(g) {
  store.batch(() => {
    if (g.produtoId && g.qtd && prod(g.produtoId)) store.inc('produtos', g.produtoId, 'estoque', g.qtd);
    store.remove('gastos', g.id);
    registrar('Apagou anotação', descreveConsumo(g));
  });
}

function formEvento(ev, preset) {
  const novo = !ev; ev = ev || { data: hoje(), status: 'orcamento', convidados: 100, horas: 5, itens: [], ...(preset || {}) };
  const pend = eventoPendente(ev);
  openSheet(novo ? 'Novo evento' : (pend ? 'Completar evento' : 'Evento'), `
    <form id="fe">
      ${pend ? '<div class="note">⚠️ Este evento foi criado por um <b>gasto rápido</b>. Preencha o nome, o número de convidados e o valor cobrado para ele ficar completo.</div>' : ''}
      <label class="f">Nome do evento<input name="nome" required value="${esc(ev.nome)}" placeholder="Ex.: Casamento Ana e João"></label>
      <div class="two"><label class="f">Cliente<input name="cliente" value="${esc(ev.cliente)}"></label><label class="f">Data<input type="date" name="data" value="${esc(ev.data)}"></label></div>
      <label class="f">Local do evento<input name="local" value="${esc(ev.local)}"></label>
      <div class="three"><label class="f">Convidados<input name="convidados" inputmode="numeric" value="${inNum(ev.convidados)}"></label>
      <label class="f">Horas<input name="horas" inputmode="decimal" value="${inNum(ev.horas)}"></label>
      <label class="f">Situação<select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${ev.status === k ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></label></div>
      <div class="two"><label class="f">Valor cobrado (R$)<input name="preco" inputmode="decimal" value="${inNum(ev.preco)}"></label>
      <label class="f">Outros custos (R$)<input name="outrosCustos" inputmode="decimal" value="${inNum(ev.outrosCustos)}" placeholder="equipe, transporte…"></label></div>
      <h3>🍹 Cardápio</h3>
      <p class="small muted" style="margin:-4px 2px 8px">Escolha os drinks que vão ter. Em cada um, diga quantas doses <b>vai usar</b> e, depois do evento, quantas <b>usou</b>.</p>
      <div id="cardapio"></div>
      ${novo ? '' : `<h3>Anotado durante o evento (gasto rápido)</h3><div id="gastos"></div>`}
      <h3>Bebidas e componentes do estoque</h3>
      <div id="itens"></div>
      <div class="btns" style="margin-top:6px"><button type="button" class="btn sec sm" id="auto">🧮 Calcular pela regra do orçamento</button>${ehPC() ? '<button type="button" class="btn sec sm" id="evLista">🖨️ Lista de compras deste evento</button>' : ''}</div>
      <div class="card" style="margin-top:12px" id="res"></div>
      <label class="f">Observação<input name="obs" value="${esc(ev.obs)}"></label>
      <div class="btns"><button class="btn" style="flex:1">Salvar</button>
        ${novo ? '' : `<button type="button" class="btn acc" id="baixa">${ev.baixado ? 'Desfazer baixa' : 'Dar baixa no estoque'}</button><button type="button" class="btn danger" id="del">Excluir</button>`}</div>
      <p class="small muted">"Dar baixa" tira do estoque as quantidades usadas no evento. Faça isso depois do evento, com as quantidades reais.</p>
    </form>`, (el, sh) => {
    const f = $('#fe', el);
    const desenhaGastos = () => {
      const box = $('#gastos', el); if (!box) return;
      const G = gastosDe(ev.id);
      box.innerHTML = `<div class="list">${G.map(g => `<div class="row" style="cursor:default"><div class="main"><div class="t">${esc(descreveConsumo(g))}</div><div class="d">${fmtD(g.data)}${g.por ? ' · por ' + esc(g.por) : ''}</div></div><div class="r"><b>${brl(custoConsumo(g))}</b></div><button type="button" class="rm" data-gdel="${g.id}" aria-label="Apagar">✕</button></div>`).join('') || '<div class="empty small">Nada anotado ainda</div>'}</div>
        <p class="small muted" style="margin:6px 2px">Esses itens já saíram do estoque. Não precisa colocar de novo na lista de baixo.</p>
        <button type="button" class="btn sec sm" id="gAdd">⚡ Anotar o que saiu</button>`;
      $$('[data-gdel]', box).forEach(b => b.onclick = () => { const g = state.gastos.find(x => x.id === b.dataset.gdel); if (g && confirm('Apagar esta anotação? O item volta para o estoque.')) { apagarConsumo(g); desenhaGastos(); res(); } });
      $('#gAdd', box).onclick = () => gastoRapido(ev.id, () => { desenhaGastos(); res(); });
    };
    const res = () => {
      const tmp = { preco: num(f.preco.value), outrosCustos: num(f.outrosCustos.value), itens: ed.read() };
      const g = novo ? 0 : somaGastos(ev.id);
      const ci = custoItens(tmp), l = lucroEvento(tmp, g);
      const beb = tmp.itens.filter(i => prod(i.produtoId)?.categoria === 'bebida').reduce((s, i) => s + i.qtd * i.custoUnit, 0);
      const linha = (a, b) => `<div style="display:flex;justify-content:space-between"><span>${a}</span><b class="num">${b}</b></div>`;
      $('#res', el).innerHTML = linha('Bebidas do estoque', brl(beb)) + linha('Componentes do estoque', brl(ci - beb)) + (g ? linha('Anotado no gasto rápido', brl(g)) : '') + linha('Outros custos', brl(tmp.outrosCustos)) +
        `<div class="total" style="border-top:1px solid var(--line);margin-top:6px"><span>Lucro</span><span class="${l < 0 ? 'neg' : 'pos'}">${brl(l)}</span></div>
        ${tmp.preco ? `<div class="small muted">Margem sobre o valor cobrado: ${fmtN(l / tmp.preco * 100, 1)}%</div>` : '<div class="small muted">Informe o valor cobrado para ver o lucro.</div>'}`;
    };
    const ed = itemsEditor($('#itens', el), ev.itens || [], 'evento', res);
    const card = cardapioEditor($('#cardapio', el), ev, () => num(f.convidados.value));
    card.aoCalcular = () => {
      const it = card.itensNecessarios(); if (!it.length) return toast('Escolha os drinks e as doses primeiro');
      if (ed.read().length && !confirm('Trocar a lista de itens do estoque pelos itens calculados pelo cardápio?')) return;
      ed.set(it); res(); toast('Itens calculados pelo cardápio. Ajuste se precisar');
    };
    f.convidados.addEventListener('change', () => card.redesenha());
    if ($('#evLista', el)) $('#evLista', el).onclick = () => {
      const falt = ed.read().map(i => { const p = prod(i.produtoId); return p ? { p, falta: Math.max(0, r3(i.qtd - (p.estoque || 0))) } : null; }).filter(x => x && x.falta > 0);
      imprimirListaCompras(falt, `Evento: ${f.nome.value || 'sem nome'}${f.data.value ? ' · ' + fmtD(f.data.value) : ''}${num(f.convidados.value) ? ' · ' + num(f.convidados.value) + ' convidados' : ''}.`);
    };
    ['preco', 'outrosCustos'].forEach(n => f[n].oninput = res);
    desenhaGastos(); res();
    $('#auto', el).onclick = () => {
      if (!state.config.componentes?.length && !state.config.mix?.length) return toast('Monte as regras primeiro na aba Orçamento');
      const o = { convidados: num(f.convidados.value), horas: num(f.horas.value), perc: state.config.percBebem, mix: state.config.mix, outros: 0, margem: 0 };
      const r = calcOrcamento(o, state.config);
      ed.set(r.lista.map(l => ({ produtoId: l.p.id, nome: l.p.nome, qtd: l.qtd, custoUnit: l.p.custoMedio || 0 })));
      toast('Itens calculados — ajuste se precisar');
    };
    const coleta = () => {
      const d = { nome: f.nome.value.trim(), cliente: f.cliente.value.trim(), data: f.data.value, local: f.local.value.trim(), convidados: num(f.convidados.value), horas: num(f.horas.value), status: f.status.value, preco: num(f.preco.value), outrosCustos: num(f.outrosCustos.value), itens: ed.read(), cardapio: card.read(), obs: f.obs.value.trim(), baixado: !!ev.baixado, criadoEm: ev.criadoEm || Date.now(), por: ev.por || nomeUsuario() };
      d.pendente = pend ? !(d.convidados > 0 && d.preco > 0 && d.nome && !/^Evento de \d\d\/\d\d$/.test(d.nome)) : false;
      return d;
    };
    f.onsubmit = e => {
      e.preventDefault();
      if (ed.semItem()) return toast('Toque no nome do item na lista para confirmar');
      const d = coleta(); salvarEvento(novo ? null : ev, d); sh.close();
      toast(d.pendente ? 'Salvo. Ainda faltam convidados ou valor cobrado.' : 'Evento salvo ✔');
    };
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
      $('#del', el).onclick = () => { if (confirm('Excluir este evento e os gastos anotados nele?' + (ev.baixado ? ' Os itens voltam para o estoque.' : ''))) { excluirEvento(ev); sh.close(); toast('Evento excluído'); } };
    }
  });
}


// ---------------------------------------------------------------- RELATÓRIOS (gráficos)
let perRel = 6;
function colunas(pares, id) {
  // gráfico de colunas simples (uma série, uma cor). Tocar numa coluna mostra o valor.
  if (!pares.some(p => p[1] > 0)) return '<div class="empty small">Sem dados no período</div>';
  const max = Math.max(...pares.map(p => p[1]), 1);
  const iMax = pares.findIndex(p => p[1] === max);
  return `<div class="cols" id="${id}">${pares.map(([k, v], i) => `<button type="button" class="col" data-v="${esc(k)}: ${brl(v)}" title="${esc(k)}: ${brl(v)}">
      <span class="cv">${i === iMax || i === pares.length - 1 ? money(v).replace(/,\d\d$/, '') : ''}</span><i style="height:${Math.max(v > 0 ? 3 : 0, v / max * 82).toFixed(1)}%"></i><span class="cl">${esc(k)}</span></button>`).join('')}</div>
    <div class="small muted cap" data-cap="${id}">${ehPC() ? 'Clique' : 'Toque'} numa coluna para ver o valor.</div>`;
}
function barrasRel(linhas, vazio) {
  // linhas: [rótulo, valor, texto à direita, negativo?]
  if (!linhas.length) return `<div class="empty small">${vazio || 'Sem dados no período'}</div>`;
  const max = Math.max(...linhas.map(l => Math.abs(l[1])), 1);
  return linhas.map(([k, v, txt, neg]) => `<div class="hb" title="${esc(k)}: ${esc(txt)}"><div class="hbt"><span>${esc(k)}</span><b class="num ${neg ? 'neg' : ''}">${esc(txt)}</b></div><div class="bar"><i class="${neg ? 'neg' : ''}" style="width:${(Math.abs(v) / max * 100).toFixed(1)}%"></i></div></div>`).join('');
}
function vRelatorios() {
  const ini = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (perRel - 1)); return d.toISOString().slice(0, 7) + '-01'; })();
  const noPer = d => d && d >= ini;
  // compras por mês
  const meses = {}; for (let i = perRel - 1; i >= 0; i--) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); meses[d.toISOString().slice(0, 7)] = 0; }
  const compras = state.compras.filter(c => noPer(c.data));
  compras.forEach(c => { const k = (c.data || '').slice(0, 7); if (k in meses) meses[k] += c.total || 0; });
  // eventos realizados
  const evs = state.eventos.filter(e => e.status === 'realizado' && noPer(e.data)).sort((a, b) => (a.data || '').localeCompare(b.data || ''));
  const fat = evs.reduce((s, e) => s + (Number(e.preco) || 0), 0);
  const lucro = evs.reduce((s, e) => s + lucroEvento(e), 0);
  const custos = fat - lucro;
  // o que mais sai nos eventos (gasto rápido + baixas)
  const uso = {};
  const somaUso = (pid, nome, qtd, custo) => { const k = pid || nome; if (!uso[k]) uso[k] = { nome: prod(pid)?.nome || nome, un: prod(pid)?.unidade || '', qtd: 0, custo: 0 }; uso[k].qtd += qtd; uso[k].custo += custo; };
  state.gastos.filter(g => g.produtoId && noPer(g.data)).forEach(g => somaUso(g.produtoId, g.nome, g.qtd || 0, custoConsumo(g)));
  state.eventos.filter(e => e.baixado && noPer(e.data)).forEach(e => (e.itens || []).forEach(i => somaUso(i.produtoId, i.nome, i.qtd, i.qtd * (i.custoUnit || 0))));
  const top = Object.values(uso).sort((a, b) => b.custo - a.custo).slice(0, 8);
  // onde compra
  const loc = {}; compras.forEach(c => { const k = c.local || 'Sem local'; loc[k] = (loc[k] || 0) + (c.total || 0); });
  const cat = { bebida: 0, componente: 0 };
  compras.forEach(c => c.itens.forEach(i => { cat[prod(i.produtoId)?.categoria || 'componente'] += i.qtd * i.valorUnit; }));
  const totCompras = compras.reduce((s, c) => s + (c.total || 0), 0);
  const nomeP = { 3: 'últimos 3 meses', 6: 'últimos 6 meses', 12: 'últimos 12 meses' }[perRel];

  app.innerHTML = `<h2>📊 Relatórios</h2>
    <p class="muted small" style="margin-top:-6px">Como estão indo as compras, os eventos e o estoque.</p>
    <div class="chips">${[[3, '3 meses'], [6, '6 meses'], [12, '12 meses']].map(([k, l]) => `<button class="chip ${perRel === k ? 'on' : ''}" data-pr="${k}">${l}</button>`).join('')}</div>
    <div class="grid">
      <div class="kpi"><div class="l">Faturado</div><div class="v">${brl(fat)}</div><div class="s">${evs.length} evento(s) realizado(s)</div></div>
      <div class="kpi"><div class="l">Custos dos eventos</div><div class="v">${brl(custos)}</div><div class="s">itens + gastos + extras</div></div>
      <div class="kpi"><div class="l">Lucro</div><div class="v ${lucro < 0 ? 'neg' : ''}">${brl(lucro)}</div><div class="s">${fat ? 'margem de ' + fmtN(lucro / fat * 100, 0) + '%' : '—'}</div></div>
      <div class="kpi"><div class="l">Gasto em compras</div><div class="v">${brl(totCompras)}</div><div class="s">${compras.length} compra(s)</div></div>
    </div>
    <div class="rgrid">
    <div class="rbox">
    <h3>Compras por mês</h3>
    <div class="card">${colunas(Object.entries(meses).map(([k, v]) => [perRel > 6 ? fmtMes(k).slice(0, 3) : fmtMes(k), v]), 'cMes')}</div>
    </div>
    <div class="rbox">
    <h3>Lucro por evento · ${nomeP}</h3>
    <div class="card">${barrasRel(evs.slice(-8).reverse().map(e => { const l = lucroEvento(e); return [(e.nome || 'Evento') + ' · ' + fmtD(e.data).slice(0, 5), l, (l < 0 ? '−' : '') + brl(Math.abs(l)) + (l < 0 ? ' (prejuízo)' : ''), l < 0]; }), 'Nenhum evento realizado no período. Marque o evento como "Realizado" para ele entrar aqui.')}</div>
    </div>
    <div class="rbox">
    <h3>O que mais sai nos eventos</h3>
    <div class="card">${barrasRel(top.map(t => [t.nome, t.custo, fmtN(t.qtd, 1) + ' ' + t.un + ' · ' + brl(t.custo)]), 'Ainda não há itens usados em eventos (gasto rápido ou baixa no estoque).')}</div>
    </div>
    <div class="rbox">
    <h3>Onde mais compra</h3>
    <div class="card">${barrasRel(Object.entries(loc).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, v, brl(v)]))}</div>
    </div>
    <div class="rbox">
    <h3>🍹 Drinks mais pedidos</h3>
    <div class="card">${(() => { const st = statsDrinks(); const L = state.drinks.filter(d => st[d.id]).sort((a, b) => st[b.id].doses - st[a.id].doses).slice(0, 6); return L.length ? barrasRel(L.map(d => [d.nome, st[d.id].doses, fmtN(st[d.id].doses) + ' doses · ' + st[d.id].eventos + ' evento(s)'])) + '<a class="small" href="#drinks" data-dtop="1">Ver médias de cada drink ›</a>' : '<div class="small muted">Ainda não há drinks marcados como usados nos eventos.</div>'; })()}</div>
    </div>
    <div class="rbox">
    <h3>💳 Como foram pagas as compras</h3>
    <div class="card">${(() => { const g = {}; compras.forEach(c => { const k = descrevePag({ pagamento: c.pagamento && { ...c.pagamento, parcelas: 1 } }).replace(' à vista', '') || 'Não informado'; g[k] = (g[k] || 0) + (c.total || 0); }); return barrasRel(Object.entries(g).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, v, brl(v)])); })()}</div>
    </div>
    <div class="rbox">
    <h3>Bebidas x componentes nas compras</h3>
    <div class="card">${barrasRel([['Bebidas', cat.bebida, brl(cat.bebida)], ['Componentes', cat.componente, brl(cat.componente)]].filter(x => x[1] > 0))}</div>
    </div>
    </div>
    <details class="card tabela"><summary>Ver em tabela</summary>
      <table class="t"><tr><th>Mês</th><th>Compras R$</th></tr>${Object.entries(meses).map(([k, v]) => `<tr><td>${fmtMes(k)}</td><td>${money(v)}</td></tr>`).join('')}</table>
      ${evs.length ? `<table class="t" style="margin-top:12px"><tr><th>Evento</th><th>Cobrado</th><th>Lucro</th></tr>${evs.map(e => `<tr><td>${esc(e.nome || 'Evento')}<div class="small muted">${fmtD(e.data)}</div></td><td>${money(e.preco)}</td><td class="${lucroEvento(e) < 0 ? 'neg' : ''}">${money(lucroEvento(e))}</td></tr>`).join('')}</table>` : ''}
    </details>`;
  $$('[data-pr]').forEach(b => b.onclick = () => { perRel = +b.dataset.pr; render(); });
  $$('[data-dtop]').forEach(a => a.onclick = () => { abaDrink = 'top'; });
  $$('.cols .col').forEach(b => b.onclick = () => { const id = b.parentElement.id; $$('.col', b.parentElement).forEach(x => x.classList.toggle('sel', x === b)); const c = $(`[data-cap="${id}"]`); if (c) c.textContent = b.dataset.v; });
  bindCommon();
}

// ---------------------------------------------------------------- ORÇAMENTO
let orc = null;
function vOrcamento() {
  const cfg = state.config;
  if (!orc) orc = { convidados: 100, horas: 5, perc: cfg.percBebem, margem: cfg.margem, outros: 0, mix: JSON.parse(JSON.stringify(cfg.mix || [])) };
  const beb = state.produtos.filter(p => p.categoria === 'bebida').sort(byNome);
  const semVol = beb.filter(p => !p.volumeMl);
  app.innerHTML = `<h2>Orçamento de open bar</h2>
    <p class="muted small" style="margin-top:-6px">Descubra quanto vai precisar de bebida e de material, o que falta comprar e quanto cobrar. Os preços vêm do custo das suas compras.</p>
    <div class="orcgrid"><div class="orcA">
    <div class="card">
      <div class="stp"><span>1</span>A festa</div>
      <div class="three"><label class="f">Convidados<input id="o_conv" inputmode="numeric" value="${inNum(orc.convidados)}"></label>
      <label class="f">Horas de festa<input id="o_horas" inputmode="decimal" value="${inNum(orc.horas)}"></label>
      <label class="f">% que bebe álcool<input id="o_perc" inputmode="numeric" value="${inNum(orc.perc)}"></label></div>
      <span class="hint" style="margin-top:-4px">Crianças e quem não bebe ficam de fora da conta das doses.</span>
    </div>
    <div class="card">
      <div class="stp"><span>2</span>Bebidas do pacote</div>
      <span class="hint" style="margin:-2px 0 10px">Escolha as bebidas e quanto de cada uma vai sair. Ex.: 40% vodka, 30% cachaça… A soma deve dar 100%.</span>
      ${!beb.length ? `<div class="note">Cadastre as bebidas no <a href="#estoque">Estoque</a> (com o volume da garrafa em ml) para poder montar o pacote.</div>` : ''}
      <div id="mix">${(orc.mix || []).map((m, i) => `<div class="mixr">
        <select data-mi="${i}">${beb.map(p => `<option value="${p.id}" ${p.id === m.produtoId ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select>
        <div class="pct"><input data-mp="${i}" inputmode="numeric" value="${inNum(m.perc)}" aria-label="Porcentagem"><span>%</span></div>
        <button class="rm" data-mr="${i}" aria-label="Remover">✕</button></div>`).join('')}</div>
      <div class="btns" style="margin-top:4px"><button class="btn sec sm" id="mixAdd" ${beb.length ? '' : 'disabled'}>＋ Bebida</button>${orc.mix.length ? '<button class="btn sec sm" id="mixPad">Usar sempre este pacote</button>' : ''}</div>
      <div class="small" id="mixSoma" style="margin-top:8px"></div>
      ${semVol.length ? `<div class="hint" style="margin-top:6px">⚠️ Sem volume (ml) cadastrado: ${semVol.map(p => esc(p.nome)).join(', ')}. Edite no Estoque.</div>` : ''}
    </div>
    <div class="card">
      <div class="stp"><span>3</span>Custos extras e lucro</div>
      <div class="two"><label class="f">Outros custos (R$)<input id="o_outros" inputmode="decimal" value="${inNum(orc.outros)}" placeholder="0,00"><span class="hint">Equipe, transporte, aluguel de material…</span></label>
      <label class="f">Margem de lucro (%)<input id="o_margem" inputmode="numeric" value="${inNum(orc.margem)}"><span class="hint">100% = cobrar o dobro do custo.</span></label></div>
    </div>
    </div><div class="orcB">
    <div class="stp" style="margin:16px 2px 8px"><span>4</span>Resultado</div>
    <div id="out"></div></div></div>`;
  const out = () => {
    const r = calcOrcamento(orc, cfg);
    const soma = (orc.mix || []).reduce((s, m) => s + (Number(m.perc) || 0), 0);
    $('#mixSoma').innerHTML = orc.mix.length ? `Soma: <b class="${Math.round(soma) === 100 ? 'pos' : 'neg'}">${fmtN(soma, 1)}%</b>${Math.round(soma) === 100 ? ' ✔' : ' (o ideal é 100%)'}` : '';
    const litros = r.doses * cfg.mlDose / 1000;
    $('#out').innerHTML = `
      <div class="grid"><div class="kpi"><div class="l">Doses estimadas</div><div class="v">${fmtN(r.doses, 0)}</div><div class="s">≈ ${fmtN(litros, 1)} L de destilado</div></div>
      <div class="kpi"><div class="l">Custo total</div><div class="v">${brl(r.total)}</div><div class="s">itens + outros custos</div></div>
      <div class="kpi hl"><div class="l">Cobrar (sugestão)</div><div class="v">${brl(r.preco)}</div><div class="s">com ${fmtN(orc.margem, 0)}% de margem</div></div>
      <div class="kpi"><div class="l">Por convidado</div><div class="v">${brl(r.porPessoa)}</div><div class="s">${orc.convidados || 0} convidados</div></div></div>
      ${r.avisos.length ? `<div class="note" style="margin-top:12px">${r.avisos.map(esc).join('<br>')}</div>` : ''}
      <h3>O que vai precisar</h3>
      <div class="card scroll">${r.lista.length ? `<table class="t"><tr><th>Item</th><th>Precisa</th><th>Tem</th><th>Falta</th><th>Custo R$</th></tr>
        ${r.lista.map(l => `<tr><td>${esc(l.p.nome)}<div class="small muted">${esc(l.p.unidade)}</div></td><td>${fmtN(l.qtd)}</td><td>${fmtN(l.estoque)}</td><td class="${l.falta > 0 ? 'neg' : ''}"><b>${l.falta > 0 ? fmtN(l.falta) : '—'}</b></td><td>${money(l.custo)}</td></tr>`).join('')}
        <tr><td><b>Total</b></td><td></td><td></td><td></td><td><b>${money(r.custo)}</b></td></tr><tr><td colspan="4" class="small">Custo do que falta comprar</td><td class="small">${money(r.custoFalta)}</td></tr></table>` : '<div class="empty small">Monte o pacote de bebidas acima para ver a lista.</div>'}</div>
      <div class="btns"><button class="btn" id="virarEv">Salvar como evento</button>${ehPC() ? '<button class="btn acc" id="propPDF">📄 Proposta para o cliente (PDF)</button><button class="btn sec" id="listaPDF">🖨️ Lista de compras</button>' : '<button class="btn sec" id="share">Compartilhar o que falta</button>'}</div>
      <details class="card expl"><summary>Como esse cálculo funciona?</summary>
        <ol>
          <li><b>Quem bebe:</b> ${orc.convidados || 0} convidados × ${fmtN(orc.perc, 0)}% = <b>${fmtN(r.bebedores, 0)} pessoas</b>.</li>
          <li><b>Doses por pessoa:</b> ${fmtN(cfg.dosesPrimeiraHora, 1)} na 1ª hora + ${fmtN(cfg.dosesHoraSeguinte, 1)} por hora seguinte = <b>${fmtN(r.dosesPP, 1)} doses</b> em ${fmtN(orc.horas, 1)} h.</li>
          <li><b>Total:</b> ${fmtN(r.bebedores, 0)} × ${fmtN(r.dosesPP, 1)} = <b>${fmtN(r.doses, 0)} doses</b> de ${fmtN(cfg.mlDose, 0)} ml, divididas entre as bebidas do pacote e convertidas em garrafas.</li>
          <li><b>Componentes</b> (gelo, copos, frutas…) seguem as regras "por convidado" ou "por dose" das configurações.</li>
          <li><b>Preço:</b> custo dos itens + outros custos, mais ${fmtN(orc.margem, 0)}% de margem.</li>
        </ol>
        <p class="small muted">Esses números são estimativas. Ajuste as regras com a experiência dos eventos em <a href="#config">⚙️ Configurações</a>.</p>
      </details>`;
    $('#virarEv').onclick = () => formEvento(null, { convidados: orc.convidados, horas: orc.horas, preco: Math.round(r.preco), outrosCustos: orc.outros, itens: r.lista.map(l => ({ produtoId: l.p.id, nome: l.p.nome, qtd: l.qtd, custoUnit: l.p.custoMedio || 0 })) });
    if ($('#propPDF')) $('#propPDF').onclick = () => gerarProposta(r, orc);
    if ($('#listaPDF')) $('#listaPDF').onclick = () => imprimirListaCompras(r.lista.filter(l => l.falta > 0), `Para um open bar de ${orc.convidados} convidados e ${fmtN(orc.horas)} horas.`);
    if ($('#share')) $('#share').onclick = () => {
      const falt = r.lista.filter(l => l.falta > 0);
      const txt = `Lista de compras — open bar ${orc.convidados} convidados, ${orc.horas}h\n` + (falt.length ? falt.map(l => `• ${l.p.nome}: ${fmtN(l.falta)} ${l.p.unidade}`).join('\n') + `\nEstimativa: ${brl(r.custoFalta)}` : 'Tudo já está em estoque.');
      if (navigator.share) navigator.share({ text: txt }).catch(() => { });
      else if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Lista copiada'), () => toast('Não foi possível copiar'));
    };
  };
  const bindN = (id, k) => $(id).oninput = e => { orc[k] = num(e.target.value); out(); };
  bindN('#o_conv', 'convidados'); bindN('#o_horas', 'horas'); bindN('#o_perc', 'perc'); bindN('#o_outros', 'outros'); bindN('#o_margem', 'margem');
  $$('[data-mi]').forEach(s => s.onchange = () => { orc.mix[+s.dataset.mi].produtoId = s.value; out(); });
  $$('[data-mp]').forEach(s => s.oninput = () => { orc.mix[+s.dataset.mp].perc = num(s.value); out(); });
  $$('[data-mr]').forEach(b => b.onclick = () => { orc.mix.splice(+b.dataset.mr, 1); render(); });
  $('#mixAdd').onclick = () => { const usados = orc.mix.map(m => m.produtoId); const p = beb.find(x => !usados.includes(x.id)) || beb[0]; if (p) { orc.mix.push({ produtoId: p.id, perc: orc.mix.length ? 0 : 100 }); render(); } };
  const mp = $('#mixPad'); if (mp) mp.onclick = () => { store.saveConfig({ ...state.config, mix: JSON.parse(JSON.stringify(orc.mix)), percBebem: orc.perc, margem: orc.margem }); toast('Pacote salvo como padrão'); };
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
const NO_PC = !!window.WMIX_DESKTOP;          // programa do Windows (.exe)
const INSTALADO = NO_APK || NO_PC;

// ---------------------------------------------------------------- ATUALIZAÇÃO DO APP
// O app instalado (APK) consulta o GitHub. Se houver versão nova, mostra um aviso
// pedindo para atualizar, mas nunca bloqueia o uso.
const VERSAO = Number(window.APP_VERSAO || 0);
let atualizacao = null, ultimoAviso = 0;
async function checarAtualizacao(manual) {
  const repo = (window.ATUALIZACAO_REPO || '').trim();
  if (!repo || (!INSTALADO && !manual)) return;
  if (!manual) {
    // economiza internet: consulta o GitHub no máximo a cada 6 horas e lembra o que achou
    if (!atualizacao) { try { const g = JSON.parse(localStorage.getItem('gestao_upd') || 'null'); if (g && g.versao > VERSAO) atualizacao = g; } catch (e) { } }
    let ult = 0; try { ult = +localStorage.getItem('gestao_ult_upd') || 0; } catch (e) { }
    if (Date.now() - ult < 6 * 3600e3) { if (atualizacao && Date.now() - ultimoAviso > 4 * 3600e3) avisoAtualizacao(); return; }
    try { localStorage.setItem('gestao_ult_upd', String(Date.now())); } catch (e) { }
  }
  try {
    const r = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const v = parseInt(String(j.tag_name || '').replace(/\D/g, ''), 10) || 0;
    const apk = (j.assets || []).find(a => (NO_PC ? /\.exe$/i : /\.apk$/i).test(a.name || ''));
    if (apk && v > VERSAO) {
      // texto técnico de envio (ex.: "Add files via upload") não serve para quem usa o app
      let notas = String(j.body || '').trim();
      if (!notas || /^(add|update|create|delete|upload)\b.*(file|upload|\.js|\.yml|\.html|\.sql)/i.test(notas) || /^[\w./-]+\.(js|yml|html|sql|md)$/i.test(notas)) notas = 'Melhorias e correções.';
      atualizacao = { versao: v, url: apk.browser_download_url, notas: notas.replace(/^#+\s*/gm, '').slice(0, 900) };
      try { localStorage.setItem('gestao_upd', JSON.stringify(atualizacao)); } catch (e) { }
      if (tab === 'inicio' || tab === 'config') emit();
      if (manual || Date.now() - ultimoAviso > 4 * 3600e3) avisoAtualizacao();
    } else if (manual) toast(INSTALADO ? 'Você já está na versão mais nova ✔' : 'Versão mais nova: v' + v);
  } catch (e) { if (manual) toast('Não foi possível procurar atualização. Verifique a internet.'); }
}
function baixarAtualizacao() {
  if (!atualizacao) return;
  toast(NO_PC ? 'Baixando… quando terminar, abra o arquivo para atualizar' : 'Baixando… quando terminar, toque no arquivo e em Instalar');
  setTimeout(() => { location.href = atualizacao.url; }, 400);
}
function avisoAtualizacao() {
  if (!atualizacao || stack.some(s => s.atualizacao || s.novidades)) return;
  ultimoAviso = Date.now();
  const sh = openSheet('🚀 Atualização disponível', `
    <div class="upd"><div class="vv"><span>v${VERSAO || '?'}</span>→<b>v${atualizacao.versao}</b></div>
      <p>Tem uma versão nova do <b>${esc(window.APP_NOME || 'app')}</b>. Atualize para receber as correções e novidades.</p>
      ${atualizacao.notas ? `<div class="notas"><b>O que mudou</b><p>${esc(atualizacao.notas).replace(/\n/g, '<br>')}</p></div>` : ''}
      <p class="small muted">${NO_PC ? 'O download abre no navegador. Quando terminar, abra o arquivo <b>GestaoWMix-Setup.exe</b>: ele atualiza o programa sozinho.' : 'O download abre no navegador. Quando terminar, toque no arquivo e em <b>Instalar</b>.'} Seu login e seus dados continuam iguais.</p></div>
    <div class="btns"><button class="btn big" id="updOk">Atualizar agora</button><button class="btn sec big" id="updDepois">Agora não</button></div>
    <p class="small muted center">Você pode continuar usando o app normalmente e atualizar depois.</p>`, (el, s2) => {
    $('#updOk', el).onclick = () => { s2.close(); baixarAtualizacao(); };
    $('#updDepois', el).onclick = () => s2.close();
  });
  sh.atualizacao = true;
}
// Depois de atualizar: mostra UMA vez o que mudou nesta versão (texto do NOVIDADES.md, que vem dentro do APK)
let novidadesChecadas = false;
function mostrarNovidades() {
  if (novidadesChecadas) return; novidadesChecadas = true;
  const txt = String(window.APP_NOVIDADES || '').trim();
  if (!VERSAO || !txt) return;
  let visto = 0; try { visto = +localStorage.getItem('gestao_novidades_vistas') || 0; } catch (e) { }
  if (visto >= VERSAO) return;
  try { localStorage.setItem('gestao_novidades_vistas', String(VERSAO)); } catch (e) { }
  const itens = txt.split(/\n+/).map(l => l.replace(/^\s*([•\-*]|#+)\s*/, '').trim()).filter(Boolean);
  const sh = openSheet('🎉 Novidades da versão ' + VERSAO, `
    <p class="muted" style="margin-top:-4px">O app foi atualizado. Veja o que mudou:</p>
    <ul class="novid">${itens.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
    <button class="btn big" id="novOk">Entendi</button>`, (el, s2) => { $('#novOk', el).onclick = () => s2.close(); });
  sh.novidades = true;
}
function bannerAtualizacao() {
  return atualizacao ? `<div class="card updbar"><span>🚀</span><div style="flex:1"><b>Atualização disponível (v${atualizacao.versao})</b><div class="small muted">Atualize quando puder.</div></div><button class="btn acc sm" data-act="atualizar">Atualizar</button></div>` : '';
}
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
    ${bannerAtualizacao()}
    ${installBanner()}
    <a class="card linkrow" href="#relatorios"><span>📊</span><div><b>Relatórios e gráficos</b><div class="small muted">Veja como estão indo as compras e os eventos</div></div><span class="chev">›</span></a>
    <a class="card linkrow" href="#historico"><span>🕘</span><div><b>Histórico de alterações</b><div class="small muted">Quem mudou o quê nos últimos 7 dias</div></div><span class="chev">›</span></a>
    <h3>Sobre o app</h3>
    <div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><div><b>${esc(window.APP_NOME || 'Gestão WMix')}</b><div class="small muted">${INSTALADO ? 'Versão instalada: v' + (VERSAO || '?') + (NO_PC ? ' · Windows' : ' · Android') : 'Versão web (navegador)'}</div></div>
      ${INSTALADO || window.ATUALIZACAO_REPO ? '<button class="btn sec sm" id="procUpd">Procurar atualização</button>' : ''}</div></div>
    <h3>Aparência</h3>
    <div class="card"><div class="tema">${[['claro', '☀️', 'Claro'], ['escuro', '🌙', 'Escuro'], ['auto', '📱', 'Automático']].map(([k, i, l]) => `<button type="button" class="${tema === k ? 'on' : ''}" data-tema="${k}"><span>${i}</span>${l}</button>`).join('')}</div>
      <p class="small muted" style="margin:8px 0 0">Automático segue o tema do celular ou do computador. A escolha vale para este aparelho.</p></div>
    <div class="card"><b>Sincronização</b><p class="small" style="margin:6px 0 0">${state.mode === 'local'
      ? 'Modo local: os dados ficam só neste aparelho. Para usar em vários celulares e no PC ao mesmo tempo, configure o Supabase (veja o LEIAME).'
      : `Conectado como <b>${esc(nomeUsuario())}</b> (${esc(state.user?.email)}). Os dados são compartilhados com todos da equipe e funcionam offline.`}</p>
      ${state.mode === 'cloud' ? '<div class="btns"><button class="btn sec sm" id="minhaConta">Ver sincronização</button><button class="btn sec sm" id="sair">Sair da conta</button></div>' : ''}</div>
    <h3>Regras do orçamento</h3>
    <div class="card"><form id="fr">
      <div class="two"><label class="f">Doses na 1ª hora (por pessoa)<input name="dosesPrimeiraHora" inputmode="decimal" value="${inNum(cfg.dosesPrimeiraHora)}"></label>
      <label class="f">Doses por hora seguinte<input name="dosesHoraSeguinte" inputmode="decimal" value="${inNum(cfg.dosesHoraSeguinte)}"></label>
      <label class="f">% de convidados que bebem<input name="percBebem" inputmode="numeric" value="${inNum(cfg.percBebem)}"></label>
      <label class="f">ml por dose<input name="mlDose" inputmode="numeric" value="${inNum(cfg.mlDose)}"></label>
      <label class="f">Margem de lucro padrão (%)<input name="margem" inputmode="numeric" value="${inNum(cfg.margem)}"></label></div>
      <h3 style="margin-top:6px">Componentes e extras por evento</h3>
      <p class="small muted" style="margin-top:-4px">Quanto de cada item vai por convidado ou por dose servida. Ex.: gelo 1 kg por convidado, 3 copos por convidado, limão 0,03 kg por dose.${P.length ? '' : ' <b>Cadastre os itens no Estoque primeiro.</b>'}</p>
      <div id="regras">${(cfg.componentes || []).map(regraHtml(P)).join('')}</div>
      <div class="btns"><button type="button" class="btn sec sm" id="addRegra" ${P.length ? '' : 'disabled'}>＋ Regra</button></div>
      <div class="btns"><button class="btn" style="flex:1">Salvar regras</button></div>
    </form></div>
    ${ehPC() ? `<h3>Planilhas e PDF</h3>
    <div class="card"><div class="btns" style="margin-top:0"><button class="btn sec sm" data-pc="excelTudo">⬇️ Exportar tudo para Excel (.xlsx)</button><button class="btn sec sm" data-pc="importarEstoque">📥 Importar estoque</button><button class="btn sec sm" data-pc="importarCompras">📥 Importar compras</button><a class="btn sec sm" href="#historico">🕘 Histórico de alterações</a></div>
      <p class="small muted">O Excel sai com uma aba para Estoque, Compras, Eventos e Gasto rápido, já com os totais.</p></div>` : ''}
    ${NO_PC && window.WMIX_DESKTOP?.backup ? `<h3>Backup automático</h3>
    <div class="card"><p style="margin-top:0">Uma vez por semana o programa salva uma cópia de todos os dados neste computador, na pasta <b>Documentos › Gestão WMix › Backups</b>. Ficam só os <b>2 backups mais recentes</b>; os mais antigos são apagados sozinhos.</p>
      <p class="small muted" id="infoBackup">Último backup: ${(() => { let u = 0; try { u = +localStorage.getItem('gestao_ult_backup') || 0; } catch (e) { } return u ? fmtHora(u) : 'ainda não foi feito'; })()}</p>
      <div class="btns"><button class="btn sec sm" data-pc="backupAgora">💾 Fazer backup agora</button><button class="btn sec sm" data-pc="abrirBackup">📂 Abrir a pasta</button></div></div>
    <h3>Tela</h3>
    <div class="card"><div class="btns" style="margin-top:0"><button class="btn sec sm" data-pc="zoomMenos">A− Diminuir</button><button class="btn sec sm" data-pc="zoom100">100%</button><button class="btn sec sm" data-pc="zoomMais">A+ Aumentar</button><button class="btn sec sm" data-pc="telaCheia">⛶ Tela cheia</button></div>
      <p class="small muted">Atalhos: <b>Ctrl +</b> e <b>Ctrl −</b> mudam o tamanho, <b>Ctrl 0</b> volta ao normal, <b>F11</b> tela cheia. O tamanho escolhido fica salvo.</p></div>` : ''}
    <h3>Dados</h3>
    <div class="card"><div class="btns" style="margin-top:0">
      <button class="btn sec sm" id="csvC">Exportar compras (planilha)</button>
      <button class="btn sec sm" id="csvE">Exportar estoque (planilha)</button>
      <button class="btn sec sm" id="csvEv">Exportar eventos (planilha)</button>
      <button class="btn sec sm" id="bkp">Baixar backup</button>
      <label class="btn sec sm" style="display:inline-block">Restaurar backup<input type="file" id="imp" accept=".json,application/json" hidden></label>
</div>
      <p class="small muted">${NO_APK ? 'No app instalado, exportar copia os dados: cole numa planilha (Google Planilhas/Excel) ou num bloco de notas.' : 'As planilhas abrem no Excel ou Google Planilhas.'}</p></div>`;
  $$('[data-tema]', app).forEach(b => b.onclick = () => { salvarTema(b.dataset.tema); render(); });
  if ($('#procUpd')) $('#procUpd').onclick = () => checarAtualizacao(true);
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
  if ($('#minhaConta')) $('#minhaConta').onclick = () => abrirStatus();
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
    const L = [['Data', 'Evento', 'Cliente', 'Convidados', 'Horas', 'Situação', 'Valor cobrado', 'Custo itens', 'Gastos anotados', 'Outros custos', 'Lucro'].join(';')];
    [...state.eventos].sort((a, b) => (a.data || '').localeCompare(b.data || '')).forEach(e => L.push([fmtD(e.data), csvS(e.nome), csvS(e.cliente), e.convidados || 0, csvN(e.horas || 0), (STATUS[e.status] || STATUS.orcamento)[0], csvN(e.preco || 0), csvN(custoItens(e)), csvN(somaGastos(e.id)), csvN(e.outrosCustos || 0), csvN(lucroEvento(e))].join(';')));
    baixar('eventos-' + stamp + '.csv', '\uFEFF' + L.join('\n'), 'text/csv');
  };
  $('#bkp').onclick = () => baixar('backup-open-bar-' + stamp + '.json', JSON.stringify({ versao: 2, produtos: state.produtos, compras: state.compras, eventos: state.eventos, gastos: state.gastos, config: state.config }, null, 1), 'application/json');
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
  $$('[data-pc]', app).forEach(b => b.onclick = () => ({ importarEstoque: () => abrirImportar('estoque'), importarCompras: () => abrirImportar('compras'), excelEstoque: () => exportarExcel('estoque'), excelCompras: () => exportarExcel('compras'), excelEventos: () => exportarExcel('eventos'), excelTudo: () => exportarExcel('tudo'), anotarPreco: () => formCotacao(null), backupAgora: () => backupAgora(true), abrirBackup: () => window.WMIX_DESKTOP?.abrirPastaBackup?.(), zoomMais: () => window.WMIX_DESKTOP?.zoom?.(1), zoomMenos: () => window.WMIX_DESKTOP?.zoom?.(-1), zoom100: () => window.WMIX_DESKTOP?.zoom?.(0), telaCheia: () => window.WMIX_DESKTOP?.telaCheia?.() })[b.dataset.pc]?.());
  $$('[data-act]', app).forEach(b => b.onclick = e => {
    e.preventDefault();
    const a = b.dataset.act;
    if (a === 'novoProd') formProduto(null);
    else if (a === 'gastoRapido') gastoRapido();
    else if (a === 'atualizar') baixarAtualizacao();
    else if (a === 'novaCompra') formCompra(null);
    else if (a === 'novoEvento') formEvento(null);
    else if (a === 'install' && installEvt) { installEvt.prompt(); installEvt.userChoice.finally(() => { installEvt = null; render(); }); }
  });
  $$('[data-ev]', app).forEach(r => r.onclick = () => formEvento(state.eventos.find(e => e.id === r.dataset.ev)));
}
$('#btnConfig').onclick = () => navTo(tab === 'config' ? 'inicio' : 'config');
$('#chipUser').onclick = () => abrirStatus();

// ---------------------------------------------------------------- início
$('#titulo').textContent = window.APP_NOME || 'Gestão WMix';
document.title = window.APP_NOME || 'Gestão WMix';
if (!INSTALADO && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => { });

// ---------------------------------------------------------------- PLANILHAS (.xlsx) sem bibliotecas de fora
// Gera e lê arquivos do Excel direto no app (um .xlsx é um .zip com arquivos XML dentro).
const XLSX_MINI = (() => {
  const enc = new TextEncoder();
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const xml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  // ZIP sem compressão
  function zip(arquivos) {
    const partes = [], central = []; let pos = 0;
    for (const [nome, conteudo] of arquivos) {
      const n = enc.encode(nome), d = typeof conteudo === 'string' ? enc.encode(conteudo) : conteudo, c = crc32(d);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint32(14, c, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, n.length, true);
      partes.push(new Uint8Array(h.buffer), n, d);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint32(16, c, true); ch.setUint32(20, d.length, true); ch.setUint32(24, d.length, true); ch.setUint16(28, n.length, true); ch.setUint32(42, pos, true);
      central.push(new Uint8Array(ch.buffer), n);
      pos += 30 + n.length + d.length;
    }
    const tamCentral = central.reduce((s, b) => s + b.length, 0);
    const fim = new DataView(new ArrayBuffer(22));
    fim.setUint32(0, 0x06054b50, true); fim.setUint16(8, arquivos.length, true); fim.setUint16(10, arquivos.length, true);
    fim.setUint32(12, tamCentral, true); fim.setUint32(16, pos, true);
    return new Blob([...partes, ...central, new Uint8Array(fim.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  const colNome = i => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  // abas: [{ nome, colunas: [{ titulo, tipo: 'texto'|'numero'|'dinheiro'|'data', largura }], linhas: [[...]], total: [...] }]
  function gerar(abas) {
    const planilha = a => {
      const linhas = [];
      const cel = (v, r, c, tipo, negrito) => {
        const ref = colNome(c) + r; const st = (negrito ? 1 : 0) + (tipo === 'dinheiro' ? 2 : tipo === 'numero' ? 4 : tipo === 'data' ? 6 : 0);
        if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${st}"/>`;
        if ((tipo === 'numero' || tipo === 'dinheiro') && typeof v === 'number' && isFinite(v)) return `<c r="${ref}" s="${st}"><v>${v}</v></c>`;
        if (tipo === 'data' && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const d = (Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 864e5; return `<c r="${ref}" s="${st}"><v>${d}</v></c>`; }
        return `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
      };
      linhas.push(`<row r="1">${a.colunas.map((c, i) => cel(c.titulo, 1, i, 'texto', true)).join('')}</row>`);
      a.linhas.forEach((l, j) => linhas.push(`<row r="${j + 2}">${l.map((v, i) => cel(v, j + 2, i, a.colunas[i]?.tipo)).join('')}</row>`));
      if (a.total) { const r = a.linhas.length + 2; linhas.push(`<row r="${r}">${a.total.map((v, i) => cel(v, r, i, a.colunas[i]?.tipo, true)).join('')}</row>`); }
      const cols = a.colunas.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.largura || 16}" customWidth="1"/>`).join('');
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${linhas.join('')}</sheetData></worksheet>`;
    };
    const nomes = abas.map((a, i) => xml(String(a.nome || 'Aba ' + (i + 1)).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31)));
    const arq = [
      ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${abas.map((a, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${abas.map((a, i) => `<sheet name="${nomes[i]}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${abas.map((a, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${abas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;R$&quot;\\ #,##0.00"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ...abas.map((a, i) => [`xl/worksheets/sheet${i + 1}.xml`, planilha(a)])
    ];
    return zip(arq);
  }
  // ---- leitura
  async function inflar(bytes, metodo) {
    if (metodo === 0) return bytes;
    if (typeof DecompressionStream === 'undefined') throw new Error('Este aparelho não consegue abrir .xlsx. Salve a planilha como CSV.');
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function unzip(buf) {
    const u = new Uint8Array(buf), dv = new DataView(buf); let e = u.length - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('Arquivo não é uma planilha .xlsx válida');
    const total = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const out = {};
    const dec = new TextDecoder();
    for (let i = 0; i < total; i++) {
      const metodo = dv.getUint16(p + 10, true), tam = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), loc = dv.getUint32(p + 42, true);
      const nome = dec.decode(u.subarray(p + 46, p + 46 + nl));
      const lnl = dv.getUint16(loc + 26, true), lel = dv.getUint16(loc + 28, true), ini = loc + 30 + lnl + lel;
      out[nome] = { metodo, dados: u.subarray(ini, ini + tam) };
      p += 46 + nl + el + cl;
    }
    return out;
  }
  async function ler(buf) {
    const z = await unzip(buf); const dec = new TextDecoder(); const dp = new DOMParser();
    const txt = async n => { const f = z[n]; return f ? dec.decode(await inflar(f.dados, f.metodo)) : null; };
    const ss = [];
    const sst = await txt('xl/sharedStrings.xml');
    if (sst) dp.parseFromString(sst, 'application/xml').querySelectorAll('si').forEach(si => ss.push(Array.from(si.getElementsByTagName('t')).map(t => t.textContent).join('')));
    // primeira aba
    let caminho = 'xl/worksheets/sheet1.xml';
    const wb = await txt('xl/workbook.xml'), rels = await txt('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const s1 = dp.parseFromString(wb, 'application/xml').getElementsByTagName('sheet')[0];
      const rid = s1 && (s1.getAttribute('r:id') || s1.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
      const rel = Array.from(dp.parseFromString(rels, 'application/xml').getElementsByTagName('Relationship')).find(r => r.getAttribute('Id') === rid);
      if (rel) { const t = rel.getAttribute('Target').replace(/^\/?(xl\/)?/, ''); caminho = 'xl/' + t; }
    }
    const sh = await txt(caminho); if (!sh) throw new Error('Não encontrei a primeira aba da planilha');
    const doc = dp.parseFromString(sh, 'application/xml'); const linhas = [];
    const idx = ref => { const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return null; let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    Array.from(doc.getElementsByTagName('row')).forEach(r => {
      const l = []; let k = 0;
      Array.from(r.getElementsByTagName('c')).forEach(c => {
        const i = idx(c.getAttribute('r')); if (i !== null) k = i;
        const t = c.getAttribute('t'); const v = c.getElementsByTagName('v')[0]; let val = '';
        if (t === 's') val = ss[+(v && v.textContent)] ?? '';
        else if (t === 'inlineStr') val = Array.from(c.getElementsByTagName('t')).map(x => x.textContent).join('');
        else if (v) val = t === 'str' || t === 'b' ? v.textContent : (isNaN(+v.textContent) ? v.textContent : +v.textContent);
        l[k++] = val;
      });
      linhas[(+r.getAttribute('r') || linhas.length + 1) - 1] = l;
    });
    return Array.from(linhas, l => (l || []).map(v => v ?? ''));
  }
  return { gerar, ler };
})();
// CSV (Excel em português usa ; e vírgula decimal)
function lerCSV(texto) {
  texto = texto.replace(/^﻿/, '');
  const prim = texto.split(/\r?\n/)[0] || '';
  const sep = (prim.match(/;/g) || []).length >= (prim.match(/,/g) || []).length ? ';' : ',';
  const linhas = []; let l = [], c = '', q = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (q) { if (ch === '"') { if (texto[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { l.push(c); c = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && texto[i + 1] === '\n') i++; l.push(c); linhas.push(l); l = []; c = ''; }
    else c += ch;
  }
  if (c !== '' || l.length) { l.push(c); linhas.push(l); }
  return linhas.filter(r => r.some(x => String(x).trim() !== ''));
}
async function lerPlanilha(arquivo) {
  if (/\.xlsx$/i.test(arquivo.name)) return XLSX_MINI.ler(await arquivo.arrayBuffer());
  if (/\.xls$/i.test(arquivo.name)) throw new Error('Formato .xls antigo: abra no Excel e salve como .xlsx ou CSV');
  return lerCSV(await arquivo.text());
}

// =====================================================================
// RECURSOS DO COMPUTADOR
// =====================================================================

// ---------------------------------------------------------------- histórico de alterações
// guarda só os últimos 7 dias de histórico (o resto é apagado sozinho)
let histLimpo = false;
function limparHistorico() {
  if (histLimpo || !state.ready) return; histLimpo = true;
  const lim = Date.now() - 7 * 864e5;
  const velhos = state.historico.filter(h => (h.quando || 0) < lim);
  if (velhos.length) setTimeout(() => store.batch(() => velhos.forEach(h => store.remove('historico', h.id))), 1500);
}
function registrar(acao, detalhe) {
  try { store.add('historico', { quando: Date.now(), data: hoje(), quem: nomeUsuario() || 'Este aparelho', acao, detalhe: String(detalhe || '').slice(0, 400) }); } catch (e) { }
}
const fmtHora = ms => { try { const d = new Date(ms); return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
let filtroHist = '';
function vHistorico() {
  const H = [...state.historico].sort((a, b) => (b.quando || 0) - (a.quando || 0));
  const pessoas = [...new Set(H.map(h => h.quem).filter(Boolean))].sort();
  const L = filtroHist ? H.filter(h => h.quem === filtroHist) : H;
  app.innerHTML = `<h2>🕘 Histórico de alterações</h2>
    <p class="muted small" style="margin-top:-8px">Quem mudou o quê e quando. Ficam só as alterações dos últimos 7 dias: as mais antigas são apagadas sozinhas toda semana.</p>
    <div class="chips"><button class="chip ${!filtroHist ? 'on' : ''}" data-hp="">Todos</button>${pessoas.map(p => `<button class="chip ${filtroHist === p ? 'on' : ''}" data-hp="${esc(p)}">${esc(p)}</button>`).join('')}</div>
    ${L.length ? `<div class="tbl"><table class="t big ord hist"><thead><tr><th>Quando</th><th>Quem</th><th>O quê</th><th>Detalhe</th></tr></thead><tbody>${L.slice(0, 500).map(h => `<tr><td data-v="${h.quando || 0}">${fmtHora(h.quando)}</td><td><b>${esc(h.quem || '—')}</b></td><td>${esc(h.acao || '')}</td><td class="wrap">${esc(h.detalhe || '')}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="card empty">Nenhuma alteração registrada ainda.<br><span class="small">A partir de agora, compras, eventos, estoque e contagens ficam registrados aqui.</span></div>'}`;
  $$('[data-hp]').forEach(b => b.onclick = () => { filtroHist = b.dataset.hp; render(); });
  ativarOrdenacao(); bindCommon();
}

// ---------------------------------------------------------------- tabelas ordenáveis (clique no título da coluna)
function ativarOrdenacao() {
  $$('table.t.big', app).forEach(tb => {
    if (tb.dataset.ord) return; tb.dataset.ord = '1';
    const ths = $$('thead th', tb);
    ths.forEach((th, i) => {
      th.classList.add('sortable'); th.title = 'Clique para ordenar';
      th.onclick = () => {
        const dir = th.dataset.dir === 'asc' ? 'desc' : 'asc';
        ths.forEach(x => { delete x.dataset.dir; x.classList.remove('asc', 'desc'); });
        th.dataset.dir = dir; th.classList.add(dir);
        const corpo = $('tbody', tb);
        $$('tr.grp', corpo).forEach(r => r.remove());   // ao ordenar, tira os separadores de mês
        const linhas = $$('tr', corpo);
        const val = tr => { const td = tr.children[i]; if (!td) return ''; const v = td.dataset.v; if (v !== undefined && v !== '' && !isNaN(+v)) return +v; return (v ?? td.textContent).trim().toLowerCase(); };
        linhas.sort((a, b) => { const x = val(a), y = val(b); const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true }); return dir === 'asc' ? r : -r; });
        linhas.forEach(l => corpo.appendChild(l));
      };
    });
  });
}

// ---------------------------------------------------------------- busca geral (Ctrl+K)
function abrirBusca() {
  if (stack.some(s => s.busca)) return;
  const sh = openSheet('🔍 Buscar', `<input class="search big" id="qBusca" placeholder="Item, drink, compra, local, evento, cliente…" autocomplete="off"><div id="rBusca" class="busca"></div>
    <p class="small muted">Dica: aperte <b>Ctrl+K</b> em qualquer tela para buscar. <b>↑ ↓</b> escolhem e <b>Enter</b> abre.</p>`, (el, s2) => {
    const q = $('#qBusca', el), out = $('#rBusca', el); let sel = 0, itens = [];
    const mostrar = () => {
      const t = q.value.trim().toLowerCase(); itens = [];
      if (t.length >= 1) {
        state.produtos.filter(p => p.nome.toLowerCase().includes(t)).slice(0, 6).forEach(p => itens.push({ ic: '📦', tit: p.nome, sub: `Estoque: ${fmtN(p.estoque)} ${p.unidade}`, abrir: () => formProduto(p) }));
        state.drinks.filter(d => d.nome.toLowerCase().includes(t)).slice(0, 4).forEach(d => itens.push({ ic: '🍹', tit: d.nome, sub: (d.alcoolico ? 'Com álcool' : 'Sem álcool') + ' · ' + brl(custoDose(d)) + ' por dose', abrir: () => formDrink(d) }));
        state.eventos.filter(e => ((e.nome || '') + ' ' + (e.cliente || '') + ' ' + (e.local || '')).toLowerCase().includes(t)).slice(0, 6).forEach(e => itens.push({ ic: '🎉', tit: e.nome || 'Evento', sub: `${fmtD(e.data)}${e.cliente ? ' · ' + e.cliente : ''}`, abrir: () => formEvento(e) }));
        state.compras.filter(c => ((c.local || '') + ' ' + c.itens.map(i => i.nome).join(' ')).toLowerCase().includes(t)).sort((a, b) => (b.data || '').localeCompare(a.data || '')).slice(0, 6).forEach(c => itens.push({ ic: '🛒', tit: `${c.local || 'Compra'} · ${brl(c.total)}`, sub: `${fmtD(c.data)} · ${c.itens.map(i => i.nome).slice(0, 3).join(', ')}`, abrir: () => formCompra(c) }));
      }
      sel = Math.min(sel, Math.max(0, itens.length - 1));
      out.innerHTML = itens.length ? itens.map((r, i) => `<button type="button" class="${i === sel ? 'on' : ''}" data-i="${i}"><span>${r.ic}</span><div><b>${esc(r.tit)}</b><small>${esc(r.sub)}</small></div></button>`).join('')
        : (q.value.trim() ? '<div class="empty small">Nada encontrado</div>' : '');
      $$('[data-i]', out).forEach(b => b.onclick = () => abrir(+b.dataset.i));
    };
    const abrir = i => { const r = itens[i]; if (!r) return; s2.close(); setTimeout(r.abrir, 60); };
    q.oninput = () => { sel = 0; mostrar(); };
    q.onkeydown = e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(itens.length - 1, sel + 1); mostrar(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mostrar(); }
      else if (e.key === 'Enter') { e.preventDefault(); abrir(sel); }
    };
    setTimeout(() => q.focus(), 60);
  });
  sh.busca = true;
}

// ---------------------------------------------------------------- preços: das compras + anotados sem comprar
// junta todos os preços conhecidos de cada item: o que foi pago nas compras e o que foi só anotado
function precosConhecidos() {
  const L = [];
  state.compras.forEach(c => c.itens.forEach(i => { if (i.valorUnit > 0 && i.produtoId) L.push({ produtoId: i.produtoId, local: (c.local || 'Sem local').trim(), valor: i.valorUnit, data: c.data || '', ord: c.criadoEm || 0, fonte: 'compra', compraId: c.id }); }));
  state.cotacoes.forEach(q => { if (q.valorUnit > 0 && q.produtoId) L.push({ produtoId: q.produtoId, local: (q.local || 'Sem local').trim(), valor: q.valorUnit, data: q.data || '', ord: q.criadoEm || 0, fonte: 'anotado', id: q.id }); });
  return L;
}
// item -> local -> preço mais recente
function tabelaPrecos() {
  const T = {}, nomesLoc = {};
  precosConhecidos().forEach(p => {
    const k = p.local.toLowerCase(); nomesLoc[k] ||= p.local;
    const d = (T[p.produtoId] ||= {}); const x = d[k];
    if (!x || p.data > x.data || (p.data === x.data && p.ord >= x.ord)) d[k] = p;
  });
  return { T, nomesLoc };
}
function melhorLocal(pid) {
  const { T, nomesLoc } = tabelaPrecos(); let melhor = null;
  Object.entries(T[pid] || {}).forEach(([k, p]) => { if (!melhor || p.valor < melhor.v) melhor = { local: nomesLoc[k], v: p.valor }; });
  return melhor;
}
const locaisConhecidos = () => [...new Map([...state.compras.map(c => [c.local, c.criadoEm]), ...state.cotacoes.map(q => [q.local, q.criadoEm])].filter(x => x[0]).sort((a, b) => (b[1] || 0) - (a[1] || 0)).map(([l]) => [l.trim().toLowerCase(), l.trim()])).values()];

// ---------------------------------------------------------------- aba Mercados: todos os preços, com busca e a ordem que ele escolher
const ORDENS_MERC = [['mercado', '🏪 Mercado'], ['barato', '⬇️ Menor preço'], ['caro', '⬆️ Maior preço'], ['item', '🔤 Item'], ['recente', '🕒 Mais recente']];
let buscaMerc = '', mercSel = '', soRecente = true;
let ordemMerc = (() => { try { return localStorage.getItem('gestao_ordem_mercados') || 'mercado'; } catch (e) { return 'mercado'; } })();
function vMercados() {
  const todos = precosConhecidos();
  const nomesLoc = {}; todos.forEach(p => nomesLoc[p.local.toLowerCase()] ||= p.local);
  const porLoc = {}; todos.forEach(p => { const k = p.local.toLowerCase(); const x = (porLoc[k] ||= { itens: new Set(), ult: '' }); x.itens.add(p.produtoId); if (p.data > x.ult) x.ult = p.data; });
  const mercados = Object.keys(porLoc).sort((a, b) => nomesLoc[a].localeCompare(nomesLoc[b], 'pt-BR'));
  let L = todos;
  if (soRecente) { const m = {}; L.forEach(p => { const k = p.produtoId + '|' + p.local.toLowerCase(); const x = m[k]; if (!x || p.data > x.data || (p.data === x.data && p.ord >= x.ord)) m[k] = p; }); L = Object.values(m); }
  if (mercSel) L = L.filter(p => p.local.toLowerCase() === mercSel);
  const b = normaliz(buscaMerc);
  if (b) L = L.filter(p => normaliz(prod(p.produtoId)?.nome || '').includes(b) || normaliz(p.local).includes(b));
  L = L.filter(p => prod(p.produtoId));
  const nomeP = p => prod(p.produtoId).nome;
  const cmp = {
    mercado: (a, c) => a.local.localeCompare(c.local, 'pt-BR') || nomeP(a).localeCompare(nomeP(c), 'pt-BR'),
    barato: (a, c) => a.valor - c.valor, caro: (a, c) => c.valor - a.valor,
    item: (a, c) => nomeP(a).localeCompare(nomeP(c), 'pt-BR') || a.valor - c.valor,
    recente: (a, c) => (c.data || '').localeCompare(a.data || '') || (c.ord || 0) - (a.ord || 0)
  }[ordemMerc] || (() => 0);
  L = [...L].sort(cmp);
  // o mais barato de cada item (entre os que aparecem) fica em verde
  const minItem = {}; L.forEach(p => { if (!(p.produtoId in minItem) || p.valor < minItem[p.produtoId]) minItem[p.produtoId] = p.valor; });
  const qtdItem = {}; L.forEach(p => qtdItem[p.produtoId] = (qtdItem[p.produtoId] || 0) + 1);
  const barato = p => qtdItem[p.produtoId] > 1 && p.valor === minItem[p.produtoId];
  const tag = p => p.fonte === 'anotado' ? '<span class="tag anot">anotado</span>' : '<span class="tag pago">pago</span>';
  const grupo = p => ordemMerc === 'mercado' ? p.local : ordemMerc === 'item' ? nomeP(p) : null;
  let html = '', g0 = null;
  if (!todos.length) html = `<div class="card empty"><div style="font-size:34px">🏪</div><b>Nenhum preço ainda</b><p class="small">Toque em <b>＋ Anotar preço</b> quando estiver num mercado ou loja, ou em <b>📋 Colar lista de preços</b> se recebeu uma lista pronta. Os preços das compras também aparecem aqui sozinhos.</p></div>`;
  else if (!L.length) html = '<div class="empty">Nada encontrado com essa busca</div>';
  else if (ehPC()) {
    html = `<div class="tbl"><table class="t big"><thead><tr><th>Mercado</th><th>Item</th><th>Preço</th><th>Data</th><th>Origem</th></tr></thead><tbody>${L.map(p => {
      const g = grupo(p); let sep = '';
      if (g !== null && g !== g0) { g0 = g; sep = `<tr class="grp"><td colspan="5">${esc(g)}</td></tr>`; }
      return sep + `<tr class="click ${barato(p) ? 'barato-l' : ''}" data-pp="${p.fonte}|${p.id || p.compraId}"><td>${esc(p.local)}</td><td><b>${esc(nomeP(p))}</b></td><td data-v="${p.valor}" class="${barato(p) ? 'pos' : ''}"><b>${brl(p.valor)}</b> <span class="small muted">/ ${esc(prod(p.produtoId).unidade)}</span>${barato(p) ? ' ✅' : ''}</td><td data-v="${esc(p.data)}">${fmtD(p.data)}</td><td>${tag(p)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  } else {
    html = `<div class="list">${L.map(p => {
      const g = grupo(p); let sep = '';
      if (g !== null && g !== g0) { g0 = g; sep = `<div class="sep">${esc(g)}</div>`; }
      const tit = ordemMerc === 'mercado' ? nomeP(p) : ordemMerc === 'item' ? p.local : nomeP(p);
      const sub = ordemMerc === 'mercado' || ordemMerc === 'item' ? '' : esc(p.local) + ' · ';
      return sep + `<div class="row ${barato(p) ? 'barato-l' : ''}" data-pp="${p.fonte}|${p.id || p.compraId}"><div class="ic">${barato(p) ? '✅' : p.fonte === 'anotado' ? '💲' : '🛒'}</div><div class="m"><div class="t">${esc(tit)}</div><div class="d">${sub}${fmtD(p.data)} ${tag(p)}</div></div><div class="r"><b>${brl(p.valor)}</b><div class="d">por ${esc(prod(p.produtoId).unidade)}</div></div></div>`;
    }).join('')}</div>`;
  }
  app.innerHTML = `<h2>🏪 Mercados</h2>
    <p class="muted small" style="margin-top:-8px">Todos os preços que você anotou ou pagou, por mercado. O mais barato de cada item fica com ✅.</p>
    <div class="acoes"><button class="btn sec sm" id="colarLista">📋 Colar lista de preços</button>${mercSel ? `<button class="btn sec sm" id="comprarAqui">🛒 Registrar compra no ${esc(nomesLoc[mercSel] || '')}</button>` : ''}</div>
    ${todos.length ? `<input class="search" id="qMerc" placeholder="Buscar item ou mercado… (ex.: vodka, gelo, Atacadão)" value="${esc(buscaMerc)}">
    <div class="chips mini"><button class="chip ${!mercSel ? 'on' : ''}" data-ms="">Todos os mercados</button>${mercados.map(k => `<button class="chip ${mercSel === k ? 'on' : ''}" data-ms="${esc(k)}">${esc(nomesLoc[k])} <span class="muted">(${porLoc[k].itens.size})</span></button>`).join('')}</div>
    <div class="mbar"><label class="small muted">Ordenar por <select id="ordMerc">${ORDENS_MERC.map(([k, l]) => `<option value="${k}" ${ordemMerc === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="small muted mchk"><input type="checkbox" id="soRec" ${soRecente ? 'checked' : ''}> Só o preço mais recente</label>
      <span class="small muted">${L.length} preço(s)</span>
      ${ehPC() ? '<a class="btn sec sm" href="#precos" style="text-decoration:none;margin-left:auto">Comparar lado a lado</a>' : ''}</div>` : ''}
    ${html}
    ${todos.length && !ehPC() ? '<a class="card linkrow" href="#precos" style="margin-top:12px"><span>📊</span><div><b>Comparar lado a lado</b><div class="small muted">Cada item com os preços de todos os mercados</div></div><span class="chev">›</span></a>' : ''}
    <button class="fab" id="novoPrecoM">＋ Anotar preço</button>`;
  const q = $('#qMerc'); if (q) q.oninput = () => { buscaMerc = q.value; const pos = q.selectionStart; render(); const n = $('#qMerc'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
  $$('[data-ms]').forEach(b2 => b2.onclick = () => { mercSel = b2.dataset.ms; render(); });
  const o = $('#ordMerc'); if (o) o.onchange = () => { ordemMerc = o.value; try { localStorage.setItem('gestao_ordem_mercados', ordemMerc); } catch (e) { } render(); };
  const sr = $('#soRec'); if (sr) sr.onchange = () => { soRecente = sr.checked; render(); };
  $$('[data-pp]').forEach(r => r.onclick = () => { const [f, id] = r.dataset.pp.split('|'); if (f === 'anotado') formCotacao(state.cotacoes.find(x => x.id === id)); else { const c = state.compras.find(x => x.id === id); if (c) formCompra(c); } });
  $('#colarLista').onclick = () => colarListaPrecos();
  const ca = $('#comprarAqui'); if (ca) ca.onclick = () => formCompra(null, { local: nomesLoc[mercSel] });
  $('#novoPrecoM').onclick = () => formCotacao(null, mercSel ? { local: nomesLoc[mercSel] } : null);
  bindCommon();
}

// ---------------------------------------------------------------- colar lista de preços (texto livre, ex.: do WhatsApp)
const RE_PRECO_LINHA = /^\s*R\$\s*([\d.]+(?:,\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:cada|a unidade|un\.?)?\s*$/i;
const RE_VOL = /(\d+(?:[.,]\d+)?)\s*(ml|m|l|lt|litros?)\b/i;   // "700m" também vale como ml
const temVolume = s => RE_VOL.test(s) || /\b\d+\s*x\s*\d+/i.test(s);
// tira o que o WhatsApp põe na frente ao copiar ("[15/12/2026 16:20] Pai: ", "15/12/2026 16:20 - Pai: ") e o *negrito*
const RE_MERCADO = /\b(supermercado|mercado|hipermercado|minimercado|atacadao|atacadista|atacarejo|deposito|distribuidora|adega|emporio|loja|assai|carrefour|guanabara|prezunic|makro|tenda|mart)\b/;
function infoLinha(bruta) {
  const t = limpaLinhaZap(bruta);
  // negrito do WhatsApp: *texto* (depois de tirar data/hora/nome da frente)
  const semCab = String(bruta).replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim().replace(/^\[[^\]]{3,25}\]\s*[^:]{1,40}:\s*/, '').replace(/^\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*-\s*[^:]{1,40}:\s*/, '');
  return { t, negrito: /^\*[^*]+\*$/.test(semCab) };
}
const ehCabecalhoMercado = li => !!li && !/^[-•*]\s*/.test(li.t) && !temVolume(li.t) && (li.negrito || RE_MERCADO.test(normaliz2(li.t)));
function limpaLinhaZap(l) {
  l = String(l).replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim();
  l = l.replace(/^\[\d{1,2}[:/.]\d{1,2}(?:[:/.]\d{1,4})?(?:,?\s*\d{1,2}[:/.]\d{1,2}(?:[:/.]\d{2,4})?)?\]\s*[^:]{1,40}:\s*/, '');
  l = l.replace(/^\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*-\s*[^:]{1,40}:\s*/, '');
  l = l.replace(/^[*_~]+|[*_~]+$/g, '').replace(/^([-•]\s*)[*_~]+/, '$1').trim();
  if (/^(encaminhada|forwarded|<m[ií]dia oculta>|<media omitted>|esta mensagem foi apagada)$/i.test(l)) return '';
  return l;
}
function lerListaPrecos(texto) {
  const linhas = String(texto || '').replace(/\r/g, '').split('\n').map(infoLinha).filter(li => li.t);
  const blocos = []; let atual = [];
  linhas.forEach(li => {
    const m = RE_PRECO_LINHA.exec(li.t);
    if (m) { blocos.push({ linhas: atual, preco: num(m[1]) }); atual = []; }
    else atual.push(li);
  });
  let mercado = '', mercadoAtual = '';
  const itens = [];
  blocos.forEach((b, bi) => {
    let LI = [...b.linhas];
    // cabeçalho de mercado no começo do bloco (em negrito ou com "Supermercado", "Depósito"...)
    // com itens em "- ": tudo antes do primeiro "- " é o nome do mercado (no começo da lista ou depois de um cabeçalho)
    const iDash = LI.findIndex(li => /^[-•*]\s*/.test(li.t));
    if (iDash > 0 && (bi === 0 || ehCabecalhoMercado(LI[0]))) { mercadoAtual = LI.slice(0, iDash).map(li => li.t).join(' '); mercado ||= mercadoAtual; LI = LI.slice(iDash); }
    else while (LI.length > 1 && ehCabecalhoMercado(LI[0])) { mercadoAtual = LI[0].t; mercado ||= mercadoAtual; LI = LI.slice(1); }
    let L = LI.map(li => li.t);
    if (!L.length || !(b.preco > 0)) return;
    const limpa = l => l.replace(/^[-•*]\s*/, '').trim();
    let nome, resto;
    if (/^[-•*]\s*/.test(L[0])) { nome = limpa(L[0]); resto = L.slice(1); }
    else {
      // sem traço: junta as linhas até aparecer o tamanho (ml / L)
      let k = 0; const partes = [];
      while (k < L.length && !/^[-•*]\s*/.test(L[k])) { partes.push(L[k]); k++; if (temVolume(L[k - 1])) break; }
      if (!partes.some(temVolume) && partes.length > 1) { k = 1; partes.length = 1; }
      nome = partes.join(' '); resto = L.slice(k);
    }
    const notas = resto.filter(l => /R\$|\bsai\b|\bcada\b/i.test(l)).map(limpa);
    const opcoes = resto.filter(l => !/R\$|\bsai\b|\bcada\b/i.test(l)).map(limpa);
    const obs = [opcoes.length ? 'Opções: ' + opcoes.join(', ') : '', ...notas].filter(Boolean).join(' · ');
    const vm = RE_VOL.exec(nome); let volumeMl = 0;
    const fardo = /fardo|\b\d+\s*x\s*\d+/i.test(nome + ' ' + obs);
    if (vm && !fardo) { const v = num(vm[1]); volumeMl = /^m/i.test(vm[2]) ? v : Math.round(v * 1000); }
    const componente = /\b(agua|xarope|refri|refrigerante|gelo|copo|suco|tonica|soda|energetico|guardanapo|canudo|limao|acucar|xarope)\b/.test(normaliz2(nome));
    const mx = /\b(\d+)\s*x\s*\d+/i.exec(nome + ' ' + obs);
    itens.push({ nome: nome.charAt(0).toUpperCase() + nome.slice(1), preco: r2(b.preco), obs, volumeMl, categoria: componente ? 'componente' : 'bebida', unidade: fardo ? 'fardo' : 'garrafa', porEmbalagem: fardo && mx ? +mx[1] : 0, mercado: mercadoAtual });
  });
  return { mercado, itens };
}
// acha o item do estoque mais parecido pelo nome (ou nenhum)
function itemParecido(nome) {
  const tk = s => normaliz2(s).split(' ').filter(w => w.length > 1);
  const a = new Set(tk(nome)); let melhor = null, nota = 0;
  state.produtos.forEach(p => {
    const b = tk(p.nome); if (!b.length) return;
    const iguais = b.filter(w => a.has(w)).length;
    const n = iguais / Math.max(a.size, b.length);
    if (n > nota) { nota = n; melhor = p; }
  });
  return nota >= 0.6 ? melhor : null;
}
const normaliz2 = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/(\d)\s*(ml|l)\b/g, '$1$2').replace(/[^a-z0-9 ]/g, ' ').replace(/\bgim\b/g, 'gin').replace(/\s+/g, ' ').trim();

function colarListaPrecos(textoInicial) {
  openSheet('📋 Colar lista de preços', `
    <p class="small muted" style="margin-top:-6px">Cole a lista do jeito que está (do WhatsApp, bloco de notas…). Cada item com o preço embaixo, tipo <b>R$ 33,00</b>. Os sabores ou opções embaixo do nome viram observação.</p>
    <label class="f">Lista<textarea id="clTxt" rows="9" placeholder="Depósito JOCA&#10;- Vodka Smirnoff 998ml&#10;R$ 33,00&#10;&#10;- Gim Tanqueray 750ml&#10;R$ 99,00"></textarea></label>
    <div class="btns" style="margin-top:0"><button type="button" class="btn sec" id="clLer">🔎 Ler a lista</button>${ehPC() ? '<label class="btn sec sm" style="cursor:pointer">📄 Abrir arquivo .txt<input type="file" id="clArq" accept=".txt,text/plain" hidden></label>' : ''}</div>
    ${ehPC() ? '<p class="small muted" style="margin:6px 2px 0">Dica: no WhatsApp do computador, selecione as mensagens, copie e, com a aba Mercados aberta, aperte <b>Ctrl+V</b>.</p>' : ''}
    <div id="clPrev"></div>
    <div class="sfoot" id="clFoot" hidden><span class="small muted" id="clInfo"></span><button class="btn big" id="clOk">Salvar preços</button></div>`, (el, sh) => {
    let dados = null;
    const opcoesProd = sel => `<option value="">＋ Item novo</option>` + [...state.produtos].sort(byNome).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>= ${esc(p.nome)}</option>`).join('');
    const info = () => { const n = $$('.clr input[type=checkbox]:checked', el).length; $('#clInfo', el).textContent = n + ' preço(s) marcados'; $('#clOk', el).disabled = !n; };
    $('#clLer', el).onclick = () => {
      dados = lerListaPrecos($('#clTxt', el).value);
      if (!dados.itens.length) { $('#clPrev', el).innerHTML = '<div class="note">❗ Não achei nenhum preço. Confira se cada preço está numa linha sozinho, tipo <b>R$ 33,00</b>.</div>'; $('#clFoot', el).hidden = true; return; }
      $('#clPrev', el).innerHTML = `
        ${new Set(dados.itens.map(i => i.mercado)).size > 1 ? `<div class="note" style="margin-top:12px">Essa lista tem preços de <b>${new Set(dados.itens.map(i => i.mercado).filter(Boolean)).size} mercados</b>. Cada item mostra de qual mercado é: confira embaixo.</div><input type="hidden" id="clMerc" value="${esc(dados.mercado)}">`
          : `<label class="f" style="margin-top:12px">Mercado / loja<input id="clMerc" value="${esc(dados.mercado)}" placeholder="Onde são esses preços?"></label>`}
        <div class="two"><label class="f">Data dos preços<input type="date" id="clData" value="${hoje()}"></label><div></div></div>
        <h3>Confira os ${dados.itens.length} itens</h3>
        <p class="small muted" style="margin:-4px 2px 8px">Se o item já existir no estoque, escolha ele na lista para não repetir. Desmarque o que não quiser salvar.</p>
        <div class="cll">${dados.itens.map((it, k) => { const ex = itemParecido(it.nome); return `<div class="clr" data-k="${k}">
          <input type="checkbox" checked aria-label="Salvar">
          <div class="cm"><input class="cn" value="${esc(it.nome)}">
            <select class="cp">${opcoesProd(ex?.id)}</select>
            ${new Set(dados.itens.map(i => i.mercado)).size > 1 ? `<input class="cmk" value="${esc(it.mercado)}" placeholder="Mercado">` : ''}
            ${it.obs ? `<div class="small muted">${esc(it.obs)}</div>` : ''}</div>
          <div class="cv"><input class="cpr" inputmode="decimal" value="${it.preco.toFixed(2).replace('.', ',')}"><select class="cc"><option value="bebida" ${it.categoria === 'bebida' ? 'selected' : ''}>Bebida</option><option value="componente" ${it.categoria === 'componente' ? 'selected' : ''}>Componente</option></select></div></div>`; }).join('')}</div>`;
      $$('.clr', el).forEach(r => { const s2 = $('.cp', r), c = $('.cc', r); const t = () => { c.hidden = !!s2.value; r.classList.toggle('existe', !!s2.value); }; s2.onchange = t; t(); $('input[type=checkbox]', r).onchange = () => { r.classList.toggle('off', !$('input[type=checkbox]', r).checked); info(); }; });
      $('#clFoot', el).hidden = false; info();
    };
    const arq = $('#clArq', el); if (arq) arq.onchange = async e => { const f = e.target.files[0]; if (!f) return; $('#clTxt', el).value = await f.text(); $('#clLer', el).click(); };
    if (textoInicial) { $('#clTxt', el).value = textoInicial; setTimeout(() => $('#clLer', el).click(), 30); }
    $('#clOk', el).onclick = () => {
      if (!dados) return;
      const localGeral = $('#clMerc', el).value.trim(), data = $('#clData', el).value || hoje();
      if (!localGeral && !$('.cmk', el) && !confirm('Salvar sem o nome do mercado?')) return;
      const local = localGeral;
      let novos = 0, n = 0; const criados = {};   // mesmo item novo em dois mercados: cria uma vez só
      store.batch(() => {
        $$('.clr', el).forEach(r => {
          if (!$('input[type=checkbox]', r).checked) return;
          const it = dados.itens[+r.dataset.k], v = num($('.cpr', r).value), nome = $('.cn', r).value.trim(); if (!(v > 0) || !nome) return;
          let pid = $('.cp', r).value || criados[normaliz2(nome)];
          if (!pid) { pid = criados[normaliz2(nome)] = store.add('produtos', { nome, categoria: $('.cc', r).value, unidade: it.unidade, volumeMl: it.volumeMl, porEmbalagem: it.porEmbalagem || 0, estoque: 0, custoMedio: 0, minimo: 0, criadoEm: Date.now() }); novos++; }
          const loc = $('.cmk', r) ? $('.cmk', r).value.trim() : local;
          store.add('cotacoes', { produtoId: pid, nome, local: loc, valorUnit: r2(v), data, obs: it.obs, criadoEm: Date.now() + n, por: nomeUsuario() }); n++;
        });
        registrar('Colou lista de preços', `${n} preço(s)${local ? ' de ' + local : ''}${novos ? ', ' + novos + ' item(ns) novo(s)' : ''}`);
      });
      sh.close(); toast(`${n} preço(s) salvos${novos ? ' · ' + novos + ' item(ns) novo(s)' : ''} ✔`);
    };
  });
}

let buscaPreco = '';
function vPrecos() {
  const { T, nomesLoc } = tabelaPrecos();
  const freq = {}; Object.values(T).forEach(d => Object.keys(d).forEach(k => freq[k] = (freq[k] || 0) + 1));
  const locais = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
  const b = buscaPreco.trim().toLowerCase();
  const itens = Object.keys(T).map(pid => ({ pid, p: prod(pid) })).filter(x => x.p && (!b || x.p.nome.toLowerCase().includes(b))).sort((a, c) => byNome(a.p, c.p));
  const etiqueta = p => p.fonte === 'anotado' ? '<span class="tag anot">anotado</span>' : '<span class="tag pago">pago</span>';
  let corpo = '';
  if (!itens.length) corpo = Object.keys(T).length ? '<div class="empty">Nenhum item com esse nome</div>'
    : `<div class="card empty"><div style="font-size:34px">💲</div><b>Nenhum preço ainda</b><p class="small">Toque em <b>＋ Anotar preço</b> quando estiver num mercado ou loja: o preço fica guardado sem precisar comprar. Os preços das compras também aparecem aqui.</p></div>`;
  else if (ehPC()) {
    const cols = locais.slice(0, 7);
    corpo = `<div class="tbl"><table class="t big ord"><thead><tr><th>Item</th>${cols.map(k => `<th>${esc(nomesLoc[k])}</th>`).join('')}<th>Mais barato em</th></tr></thead><tbody>
      ${itens.map(({ pid, p }) => {
        const d = T[pid], vals = Object.values(d).map(x => x.valor), min = Math.min(...vals), max = Math.max(...vals);
        const kMin = Object.keys(d).find(k => d[k].valor === min);
        return `<tr><td><b>${esc(p.nome)}</b><div class="small muted">por ${esc(p.unidade)}</div></td>${cols.map(k => { const x = d[k]; return x ? `<td data-v="${x.valor}" class="${vals.length > 1 && x.valor === min ? 'barato' : ''}">${brl(x.valor)}<div class="small muted">${fmtD(x.data)} ${etiqueta(x)}</div></td>` : '<td data-v="999999999" class="muted">—</td>'; }).join('')}
          <td data-v="${esc(nomesLoc[kMin])}">${vals.length > 1 ? `<b class="pos">${esc(nomesLoc[kMin])}</b><div class="small muted">até ${brl(max - min)} mais barato</div>` : `<span class="muted">${esc(nomesLoc[kMin])}</span>`}</td></tr>`;
      }).join('')}</tbody></table></div>
      ${locais.length > 7 ? `<p class="small muted">Mostrando os 7 lugares com mais preços. A coluna "Mais barato em" considera todos.</p>` : ''}`;
  } else {
    corpo = `<div class="list">${itens.map(({ pid, p }) => {
      const L = Object.entries(T[pid]).sort((a, c) => a[1].valor - c[1].valor), min = L[0][1].valor;
      return `<div class="card pcard"><div class="ph"><b>${esc(p.nome)}</b><span class="small muted">por ${esc(p.unidade)}</span></div>
        ${L.map(([k, x]) => `<div class="pl ${L.length > 1 && x.valor === min ? 'barato' : ''}"><span>${L.length > 1 && x.valor === min ? '✅ ' : ''}${esc(nomesLoc[k])}</span><span class="small muted">${fmtD(x.data)} ${etiqueta(x)}</span><b>${brl(x.valor)}</b></div>`).join('')}</div>`;
    }).join('')}</div>`;
  }
  const ult = [...state.cotacoes].sort((a, c) => (c.criadoEm || 0) - (a.criadoEm || 0)).slice(0, 15);
  app.innerHTML = `<h2>📊 Comparar preços</h2>${ehPC() ? '' : '<a class="small" href="#mercados">‹ Voltar para Mercados</a>'}
    <p class="muted small" style="margin-top:-8px">O preço mais recente de cada item em cada lugar. <b>Pago</b> veio de uma compra, <b>anotado</b> foi só olhado na loja. O mais barato fica em verde.</p>
    ${Object.keys(T).length ? `<input class="search" id="qPreco" placeholder="Buscar item…" value="${esc(buscaPreco)}">` : ''}
    ${corpo}
    ${ult.length ? `<h3>Últimos preços anotados</h3><div class="list">${ult.map(q => `<div class="row" data-q="${q.id}"><div class="ic">💲</div><div class="m"><div class="t">${esc(prod(q.produtoId)?.nome || q.nome || 'Item')}</div><div class="d">${esc(q.local || 'Sem local')} · ${fmtD(q.data)}${q.por ? ' · ' + esc(q.por) : ''}</div></div><div class="r"><b>${brl(q.valorUnit)}</b><div class="d">por ${esc(prod(q.produtoId)?.unidade || 'un')}</div></div></div>`).join('')}</div>` : ''}
    <button class="fab" id="novoPreco">＋ Anotar preço</button>`;
  const q = $('#qPreco'); if (q) q.oninput = () => { buscaPreco = q.value; const pos = q.selectionStart; render(); const n = $('#qPreco'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
  $$('[data-q]').forEach(r => r.onclick = () => formCotacao(state.cotacoes.find(x => x.id === r.dataset.q)));
  $('#novoPreco').onclick = () => formCotacao(null);
  ativarOrdenacao(); bindCommon();
}

// anotar o preço de um item numa loja, sem comprar (não mexe no estoque)
function formCotacao(q, pre) {
  const novo = !q; q = q || { produtoId: pre?.produtoId || '', local: pre?.local || '', valorUnit: '', data: hoje(), obs: '' };
  const opcoesProd = sel => `<option value="">Escolha o item…</option>` + ['bebida', 'componente'].map(cat => `<optgroup label="${cat === 'bebida' ? 'Bebidas' : 'Componentes'}">${state.produtos.filter(p => p.categoria === cat).sort(byNome).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</optgroup>`).join('');
  const locs = locaisConhecidos().slice(0, 6);
  openSheet(novo ? '💲 Anotar preço' : 'Editar preço anotado', `
    <form id="fq">
      <p class="small muted" style="margin-top:-6px">Guarda o preço sem registrar compra. O estoque não muda. ${novo ? 'Tem uma lista inteira? <a href="#" id="qColar">Colar lista de preços</a>' : ''}</p>
      <label class="f">Onde viu o preço?<input name="local" value="${esc(q.local)}" placeholder="Ex.: Atacadão, Assaí, adega do bairro" autocomplete="off"></label>
      ${locs.length ? `<div class="chips mini">${locs.map(l => `<button type="button" class="chip" data-ql="${esc(l)}">${esc(l)}</button>`).join('')}</div>` : ''}
      <div class="two"><label class="f">Item<select name="item">${opcoesProd(q.produtoId)}</select></label><label class="f">Data<input type="date" name="data" value="${q.data || hoje()}"></label></div>
      <button type="button" class="btn sec sm" id="qNovoItem" style="margin:-4px 0 10px">＋ Item que ainda não existe</button>
      <label class="f"><span id="qRot">Preço de 1 unidade (R$)</span><input name="valor" inputmode="decimal" value="${q.valorUnit ? inNum(q.valorUnit) : ''}" placeholder="0,00"></label>
      <div class="small muted" id="qComp" style="margin:-4px 2px 10px"></div>
      <label class="f">Observação (opcional)<input name="obs" value="${esc(q.obs || '')}" placeholder="Ex.: promoção até sábado, só no atacado (6 un)"></label>
      ${novo ? '' : '<div class="btns"><button type="button" class="btn sec sm" id="qComprar">🛒 Comprei este item</button><button type="button" class="btn danger sm" id="delQ">Apagar este preço</button></div>'}
      <div class="sfoot">${novo ? '<button type="button" class="btn sec" id="qMais">Salvar e anotar outro</button>' : '<span></span>'}<button class="btn big">Salvar preço</button></div>
    </form>`, (el, sh) => {
    const f = $('#fq', el);
    const atual = () => {
      const p = prod(f.item.value);
      $('#qRot', el).textContent = p ? `Preço de 1 ${p.unidade} (R$)` : 'Preço de 1 unidade (R$)';
      const m = p && melhorLocal(p.id);
      $('#qComp', el).textContent = !p ? '' : m ? `Mais barato que já viu: ${brl(m.v)} em ${m.local}` : (p.custoMedio ? `Custo médio no estoque: ${brl(p.custoMedio)}` : '');
    };
    f.item.onchange = atual; atual();
    const qc = $('#qColar', el); if (qc) qc.onclick = e => { e.preventDefault(); sh.close(); setTimeout(colarListaPrecos, 80); };
    $$('[data-ql]', el).forEach(b => b.onclick = () => { f.local.value = b.dataset.ql; f.item.focus(); });
    $('#qNovoItem', el).onclick = () => formProduto(null, id => { f.item.innerHTML = opcoesProd(id); f.item.value = id; atual(); f.valor.focus(); });
    const salvar = (maisUm) => {
      const p = prod(f.item.value), v = num(f.valor.value);
      if (!p) return toast('Escolha o item');
      if (!(v > 0)) return toast('Digite o preço');
      const d = { produtoId: p.id, nome: p.nome, local: f.local.value.trim(), valorUnit: r2(v), data: f.data.value || hoje(), obs: f.obs.value.trim(), criadoEm: q.criadoEm || Date.now(), por: q.por || nomeUsuario() };
      store.batch(() => { if (novo) store.add('cotacoes', d); else store.update('cotacoes', q.id, d); registrar(novo ? 'Anotou preço' : 'Editou preço anotado', `${p.nome}: ${brl(d.valorUnit)} por ${p.unidade}${d.local ? ' em ' + d.local : ''}`); });
      toast('Preço anotado ✔');
      if (maisUm) { f.item.value = ''; f.valor.value = ''; f.obs.value = ''; atual(); f.item.focus(); } else sh.close();
    };
    f.onsubmit = e => { e.preventDefault(); salvar(false); };
    const mais = $('#qMais', el); if (mais) mais.onclick = () => salvar(true);
    if (!novo) $('#qComprar', el).onclick = () => { sh.close(); setTimeout(() => formCompra(null, { local: q.local || '', itens: [{ produtoId: q.produtoId, nome: q.nome, qtd: 1, valorUnit: q.valorUnit }] }), 80); };
    if (!novo) $('#delQ', el).onclick = () => { if (confirm('Apagar este preço anotado?')) { store.batch(() => { store.remove('cotacoes', q.id); registrar('Apagou preço anotado', `${q.nome || ''} · ${brl(q.valorUnit)}`); }); sh.close(); toast('Preço apagado'); } };
  });
}

// ---------------------------------------------------------------- calendário de eventos
let modoEv = 'lista', calMes = hoje().slice(0, 7);
function calendarioHTML() {
  const [y, m] = calMes.split('-').map(Number);
  const ini = new Date(y, m - 1, 1), dias = new Date(y, m, 0).getDate(), pula = ini.getDay();
  const porDia = {}; state.eventos.forEach(e => { if ((e.data || '').startsWith(calMes)) (porDia[+e.data.slice(8, 10)] ||= []).push(e); });
  const nomesMes = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  let cel = ''; for (let i = 0; i < pula; i++) cel += '<div class="cd vazio"></div>';
  for (let d = 1; d <= dias; d++) {
    const iso = `${calMes}-${String(d).padStart(2, '0')}`;
    cel += `<div class="cd ${iso === hoje() ? 'hoje' : ''}" data-dia="${iso}"><span class="n">${d}</span>${(porDia[d] || []).map(e => { const st = STATUS[e.status] || STATUS.orcamento; return `<button type="button" class="ce ${eventoPendente(e) ? 'orc' : st[1]}" data-ev="${e.id}" title="${esc(e.nome || 'Evento')}">${esc(e.nome || 'Evento')}</button>`; }).join('')}</div>`;
  }
  return `<div class="cal"><div class="calhd"><button class="btn sec sm" data-cm="-1">‹</button><b>${nomesMes[m - 1]} ${y}</b><button class="btn sec sm" data-cm="1">›</button><button class="btn sec sm" data-cm="0">Hoje</button></div>
    <div class="calg">${['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map(d => `<div class="cw">${d}</div>`).join('')}${cel}</div>
    <p class="small muted">Clique num evento para abrir, ou num dia vazio para criar um evento nesse dia.</p></div>`;
}
function bindCalendario() {
  $$('[data-cm]', app).forEach(b => b.onclick = () => {
    const d = +b.dataset.cm;
    if (!d) calMes = hoje().slice(0, 7); else { const [y, m] = calMes.split('-').map(Number); const n = new Date(y, m - 1 + d, 1); calMes = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0'); }
    render();
  });
  $$('.cd[data-dia]', app).forEach(c => c.onclick = e => { if (e.target.closest('[data-ev]')) return; formEvento(null, { data: c.dataset.dia }); });
}

// ---------------------------------------------------------------- contagem de estoque (inventário)
function vContagem() {
  const P = [...state.produtos].sort((a, b) => (a.categoria === b.categoria ? byNome(a, b) : a.categoria === 'bebida' ? -1 : 1));
  app.innerHTML = `<h2>📋 Contagem de estoque</h2>
    <p class="muted small" style="margin-top:-8px">Conte o que tem de verdade e digite na coluna "Contado". Deixe vazio o que não contou. No fim, toque em "Aplicar ajustes".</p>
    ${P.length ? `<div class="tbl"><table class="t big cont"><thead><tr><th>Item</th><th>No sistema</th><th>Contado</th><th>Diferença</th></tr></thead><tbody>
      ${P.map(p => `<tr data-cp="${p.id}"><td><b>${esc(p.nome)}</b> <span class="tag ${p.categoria === 'bebida' ? 'beb' : 'comp'}">${p.categoria === 'bebida' ? 'Bebida' : 'Componente'}</span></td><td>${fmtN(p.estoque)} ${esc(p.unidade)}</td>
        <td><input class="cnt" inputmode="decimal" placeholder="—"> <span class="small muted">${esc(p.unidade)}</span></td><td class="dif muted">—</td></tr>`).join('')}
    </tbody></table></div>
    <div class="btns"><button class="btn" id="aplicarCont">Aplicar ajustes</button><a class="btn sec" href="#estoque" style="text-decoration:none">Cancelar</a><span class="small muted" id="resCont" style="align-self:center"></span></div>`
      : '<div class="card empty">Nenhum item cadastrado para contar.</div>'}`;
  const calc = () => {
    let n = 0;
    $$('tr[data-cp]', app).forEach(tr => {
      const p = prod(tr.dataset.cp), v = $('.cnt', tr).value.trim(), td = $('.dif', tr);
      if (!p || v === '') { td.textContent = '—'; td.className = 'dif muted'; return; }
      const d = r3(num(v) - (p.estoque || 0)); if (d) n++;
      td.textContent = d === 0 ? 'certo ✔' : (d > 0 ? '+' : '') + fmtN(d) + ' ' + p.unidade;
      td.className = 'dif ' + (d === 0 ? 'pos' : 'neg');
    });
    const r = $('#resCont'); if (r) r.textContent = n ? n + ' item(ns) com diferença' : '';
  };
  $$('.cnt', app).forEach((i, k, todos) => { i.oninput = calc; i.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); (todos[k + 1] || i).focus(); } }; });
  const ap = $('#aplicarCont'); if (ap) ap.onclick = () => {
    const aj = [];
    $$('tr[data-cp]', app).forEach(tr => { const p = prod(tr.dataset.cp), v = $('.cnt', tr).value.trim(); if (p && v !== '') { const d = r3(num(v) - (p.estoque || 0)); if (d) aj.push({ p, d, antes: p.estoque || 0, novo: num(v) }); } });
    if (!aj.length) return toast('Nenhuma diferença para ajustar');
    if (!confirm('Ajustar ' + aj.length + ' item(ns)?\n\n' + aj.map(a => `${a.p.nome}: ${fmtN(a.p.estoque)} → ${fmtN(a.novo)}`).join('\n'))) return;
    store.batch(() => {
      aj.forEach(a => store.inc('produtos', a.p.id, 'estoque', a.d));
      registrar('Contagem de estoque', aj.map(a => `${a.p.nome}: ${fmtN(a.antes)} → ${fmtN(a.novo)}`).join('; '));
    });
    toast('Estoque ajustado ✔'); navTo('estoque');
  };
  bindCommon();
}

// ---------------------------------------------------------------- importar planilha
const normaliz = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const achaCol = (cab, nomes) => cab.findIndex(c => nomes.some(n => normaliz(c).startsWith(n)));
function abrirImportar(tipo) {
  const modelo = tipo === 'compras'
    ? [['Data', 'Local', 'Item', 'Quantidade', 'Preço unitário', 'Tipo', 'Unidade'], ['04/12/2026', 'Atacadão', 'Vodka Smirnoff', 6, 33.5, 'Bebida', 'garrafa'], ['04/12/2026', 'Atacadão', 'Gelo', 50, 2.5, 'Componente', 'kg']]
    : [['Item', 'Tipo', 'Unidade', 'Quantidade', 'Custo por unidade', 'Avisar quando tiver', 'Volume ml'], ['Vodka Smirnoff', 'Bebida', 'garrafa', 12, 33.5, 4, 998], ['Gelo', 'Componente', 'kg', 50, 2.5, 20, '']];
  openSheet(tipo === 'compras' ? '📥 Importar compras' : '📥 Importar estoque', `
    <p class="small muted" style="margin-top:-6px">Use uma planilha do Excel (.xlsx) ou CSV. A primeira linha precisa ter os títulos das colunas, como no modelo.</p>
    <div class="btns" style="margin-top:0"><button class="btn sec sm" id="impModelo">⬇️ Baixar planilha modelo</button></div>
    <label class="f" style="margin-top:12px">Escolha a planilha<input type="file" id="impArq" accept=".xlsx,.csv,.txt"></label>
    ${tipo === 'estoque' ? `<div class="f">Se o item já existir<div class="seg sm" id="impModo"><button type="button" class="on" data-m="subst">Trocar a quantidade</button><button type="button" data-m="somar">Somar à quantidade</button></div></div>` : ''}
    <div id="impPrev"></div>
    <div class="sfoot"><span class="small muted" id="impInfo">Nenhuma planilha escolhida</span><button class="btn big" id="impOk" disabled>Importar</button></div>`, (el, sh) => {
    let modo = 'subst', linhas = null;
    $$('#impModo [data-m]', el).forEach(b => b.onclick = () => { modo = b.dataset.m; $$('#impModo [data-m]', el).forEach(x => x.classList.toggle('on', x === b)); });
    $('#impModelo', el).onclick = () => baixarBlob(XLSX_MINI.gerar([{ nome: 'Modelo', colunas: modelo[0].map(t => ({ titulo: t, largura: 20 })), linhas: modelo.slice(1) }]), `modelo-${tipo}.xlsx`);
    $('#impArq', el).onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const rows = await lerPlanilha(f); if (rows.length < 2) throw new Error('A planilha está vazia');
        const cab = rows[0];
        if (tipo === 'estoque') {
          const ci = { nome: achaCol(cab, ['item', 'nome', 'produto']), tipo: achaCol(cab, ['tipo', 'categ']), un: achaCol(cab, ['unid']), qtd: achaCol(cab, ['quant', 'estoque', 'qtd']), custo: achaCol(cab, ['custo', 'preco', 'valor']), min: achaCol(cab, ['avisar', 'minimo', 'min']), ml: achaCol(cab, ['volume', 'ml']) };
          if (ci.nome < 0) throw new Error('Não achei a coluna "Item" (nome do item)');
          linhas = rows.slice(1).map(r => ({ nome: String(r[ci.nome] || '').trim(), categoria: /bebi/i.test(r[ci.tipo] || '') ? 'bebida' : (ci.tipo >= 0 && String(r[ci.tipo]).trim() ? 'componente' : null), unidade: ci.un >= 0 ? String(r[ci.un] || '').trim() : '', qtd: ci.qtd >= 0 ? num(r[ci.qtd]) : null, custo: ci.custo >= 0 ? num(r[ci.custo]) : null, min: ci.min >= 0 ? num(r[ci.min]) : null, ml: ci.ml >= 0 ? num(r[ci.ml]) : null })).filter(l => l.nome);
          $('#impPrev', el).innerHTML = `<h3>Prévia (${linhas.length} itens)</h3><div class="tbl"><table class="t"><tr><th>Item</th><th>Tipo</th><th>Qtd</th><th>Custo</th><th></th></tr>${linhas.slice(0, 50).map(l => { const ex = state.produtos.find(p => p.nome.toLowerCase() === l.nome.toLowerCase()); return `<tr><td>${esc(l.nome)}</td><td>${l.categoria === 'bebida' ? 'Bebida' : l.categoria ? 'Componente' : '—'}</td><td>${l.qtd ?? '—'} ${esc(l.unidade)}</td><td>${l.custo ? money(l.custo) : '—'}</td><td>${ex ? '<span class="tag conf">já existe</span>' : '<span class="tag ok">novo</span>'}</td></tr>`; }).join('')}</table></div>`;
        } else {
          const ci = { data: achaCol(cab, ['data', 'dia']), local: achaCol(cab, ['local', 'loja', 'onde']), nome: achaCol(cab, ['item', 'nome', 'produto']), qtd: achaCol(cab, ['quant', 'qtd']), preco: achaCol(cab, ['preco', 'valor', 'custo']), tipo: achaCol(cab, ['tipo', 'categ']), un: achaCol(cab, ['unid']) };
          if (ci.nome < 0 || ci.qtd < 0) throw new Error('Preciso das colunas "Item" e "Quantidade"');
          const data = v => { if (typeof v === 'number') { const d = new Date(Date.UTC(1899, 11, 30) + v * 864e5); return d.toISOString().slice(0, 10); } const s = String(v || '').trim(); let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); return m ? m[0] : hoje(); };
          linhas = rows.slice(1).map(r => ({ data: ci.data >= 0 ? data(r[ci.data]) : hoje(), local: ci.local >= 0 ? String(r[ci.local] || '').trim() : '', nome: String(r[ci.nome] || '').trim(), qtd: num(r[ci.qtd]), preco: ci.preco >= 0 ? num(r[ci.preco]) : 0, categoria: /bebi/i.test(r[ci.tipo] || '') ? 'bebida' : 'componente', unidade: ci.un >= 0 ? String(r[ci.un] || '').trim() : '' })).filter(l => l.nome && l.qtd > 0);
          const grupos = new Set(linhas.map(l => l.data + '|' + l.local.toLowerCase()));
          $('#impPrev', el).innerHTML = `<h3>Prévia: ${linhas.length} linhas em ${grupos.size} compra(s)</h3><div class="tbl"><table class="t"><tr><th>Data</th><th>Local</th><th>Item</th><th>Qtd</th><th>Preço</th></tr>${linhas.slice(0, 50).map(l => `<tr><td>${fmtD(l.data)}</td><td>${esc(l.local || '—')}</td><td>${esc(l.nome)}</td><td>${fmtN(l.qtd)}</td><td>${money(l.preco)}</td></tr>`).join('')}</table></div>`;
        }
        $('#impInfo', el).textContent = linhas.length + ' linha(s) prontas'; $('#impOk', el).disabled = !linhas.length;
      } catch (err) { linhas = null; $('#impPrev', el).innerHTML = `<div class="note">❗ ${esc(err.message)}</div>`; $('#impOk', el).disabled = true; }
    };
    $('#impOk', el).onclick = () => {
      if (!linhas || !linhas.length) return;
      const porNome = n => state.produtos.find(p => p.nome.toLowerCase() === n.toLowerCase());
      if (tipo === 'estoque') {
        let novos = 0, atual = 0;
        store.batch(() => {
          linhas.forEach(l => {
            const ex = porNome(l.nome);
            if (ex) {
              const patch = {}; if (l.custo) patch.custoMedio = l.custo; if (l.min !== null && l.min !== undefined) patch.minimo = l.min; if (l.ml) patch.volumeMl = l.ml;
              if (Object.keys(patch).length) store.update('produtos', ex.id, patch);
              if (l.qtd !== null) store.inc('produtos', ex.id, 'estoque', modo === 'somar' ? l.qtd : r3(l.qtd - (ex.estoque || 0)));
              atual++;
            } else {
              const cat = l.categoria || 'componente';
              store.add('produtos', { nome: l.nome, categoria: cat, unidade: l.unidade || (cat === 'bebida' ? 'garrafa' : 'un'), volumeMl: l.ml || 0, estoque: l.qtd || 0, custoMedio: l.custo || 0, minimo: l.min || 0, criadoEm: Date.now() });
              novos++;
            }
          });
          registrar('Importou estoque', `${novos} novo(s), ${atual} atualizado(s)`);
        });
        toast(`Importado: ${novos} novo(s), ${atual} atualizado(s)`);
      } else {
        // cria os itens que faltam e agrupa as linhas em compras (mesma data e local)
        const ids = {};
        store.batch(() => linhas.forEach(l => {
          const k = l.nome.toLowerCase(); if (ids[k] || porNome(l.nome)) return;
          ids[k] = store.add('produtos', { nome: l.nome, categoria: l.categoria, unidade: l.unidade || (l.categoria === 'bebida' ? 'garrafa' : 'un'), volumeMl: 0, estoque: 0, custoMedio: 0, minimo: 0, criadoEm: Date.now() });
        }));
        const grupos = {};
        linhas.forEach(l => { const g = (grupos[l.data + '|' + l.local.toLowerCase()] ||= { data: l.data, local: l.local, itens: [] }); const p = porNome(l.nome); g.itens.push({ produtoId: p ? p.id : ids[l.nome.toLowerCase()], nome: l.nome, qtd: r3(l.qtd), valorUnit: r3(l.preco) }); });
        Object.values(grupos).forEach(g => salvarCompra(null, { data: g.data, local: g.local, itens: g.itens, total: r2(g.itens.reduce((s, i) => s + i.qtd * i.valorUnit, 0)), obs: 'Importada de planilha', criadoEm: Date.now(), por: nomeUsuario() }, true));
        registrar('Importou compras', `${Object.keys(grupos).length} compra(s), ${linhas.length} linha(s)`);
        toast(`${Object.keys(grupos).length} compra(s) importada(s)`);
      }
      sh.close();
    };
  });
}

// ---------------------------------------------------------------- exportar para Excel (.xlsx)
function baixarBlob(blob, nome) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nome;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function exportarExcel(qual) {
  const abas = [];
  if (qual === 'tudo' || qual === 'estoque') {
    const P = [...state.produtos].sort(byNome);
    abas.push({ nome: 'Estoque', colunas: [{ titulo: 'Item', largura: 32 }, { titulo: 'Tipo', largura: 14 }, { titulo: 'Unidade', largura: 11 }, { titulo: 'Em estoque', tipo: 'numero', largura: 12 }, { titulo: 'Avisar quando tiver', tipo: 'numero', largura: 18 }, { titulo: 'Custo por unidade', tipo: 'dinheiro', largura: 18 }, { titulo: 'Valor em estoque', tipo: 'dinheiro', largura: 18 }, { titulo: 'Último local', largura: 20 }],
      linhas: P.map(p => [p.nome, p.categoria === 'bebida' ? 'Bebida' : 'Componente', p.unidade, r3(p.estoque || 0), p.minimo || 0, r2(p.custoMedio || 0), r2(Math.max(0, p.estoque || 0) * (p.custoMedio || 0)), p.ultimoLocal || '']),
      total: ['TOTAL', '', '', '', '', '', r2(P.reduce((s, p) => s + Math.max(0, p.estoque || 0) * (p.custoMedio || 0), 0)), ''] });
  }
  if (qual === 'tudo' || qual === 'compras') {
    const L = []; let t = 0;
    [...state.compras].sort((a, b) => (a.data || '').localeCompare(b.data || '')).forEach(c => c.itens.forEach(i => { const sub = r2(i.qtd * i.valorUnit); t += sub; L.push([c.data, c.local || '', i.nome, prod(i.produtoId)?.categoria === 'bebida' ? 'Bebida' : 'Componente', r3(i.qtd), prod(i.produtoId)?.unidade || '', r2(i.valorUnit), sub, descrevePag(c), c.por || '']); }));
    abas.push({ nome: 'Compras', colunas: [{ titulo: 'Data', tipo: 'data', largura: 12 }, { titulo: 'Local', largura: 22 }, { titulo: 'Item', largura: 30 }, { titulo: 'Tipo', largura: 13 }, { titulo: 'Quantidade', tipo: 'numero', largura: 12 }, { titulo: 'Unidade', largura: 10 }, { titulo: 'Preço unitário', tipo: 'dinheiro', largura: 15 }, { titulo: 'Subtotal', tipo: 'dinheiro', largura: 14 }, { titulo: 'Pagamento', largura: 24 }, { titulo: 'Lançado por', largura: 16 }], linhas: L, total: ['', '', 'TOTAL', '', '', '', '', r2(t), '', ''] });
  }
  if (qual === 'tudo' || qual === 'eventos') {
    const E = [...state.eventos].sort((a, b) => (a.data || '').localeCompare(b.data || ''));
    const tot = [0, 0, 0, 0, 0];
    const L = E.map(e => { const v = [Number(e.preco) || 0, r2(custoItens(e)), r2(somaGastos(e.id)), Number(e.outrosCustos) || 0, r2(lucroEvento(e))]; v.forEach((x, i) => tot[i] += x); return [e.data, e.nome || '', e.cliente || '', e.convidados || 0, e.horas || 0, (STATUS[e.status] || STATUS.orcamento)[0], ...v]; });
    abas.push({ nome: 'Eventos', colunas: [{ titulo: 'Data', tipo: 'data', largura: 12 }, { titulo: 'Evento', largura: 30 }, { titulo: 'Cliente', largura: 20 }, { titulo: 'Convidados', tipo: 'numero', largura: 12 }, { titulo: 'Horas', tipo: 'numero', largura: 8 }, { titulo: 'Situação', largura: 13 }, { titulo: 'Valor cobrado', tipo: 'dinheiro', largura: 15 }, { titulo: 'Custo itens', tipo: 'dinheiro', largura: 14 }, { titulo: 'Gasto rápido', tipo: 'dinheiro', largura: 14 }, { titulo: 'Outros custos', tipo: 'dinheiro', largura: 14 }, { titulo: 'Lucro', tipo: 'dinheiro', largura: 14 }], linhas: L, total: ['', 'TOTAL', '', '', '', '', ...tot.map(r2)] });
  }
  if (qual === 'tudo' && state.cotacoes.length) {
    abas.push({ nome: 'Preços anotados', colunas: [{ titulo: 'Data', tipo: 'data', largura: 12 }, { titulo: 'Local', largura: 22 }, { titulo: 'Item', largura: 30 }, { titulo: 'Unidade', largura: 11 }, { titulo: 'Preço por unidade', tipo: 'dinheiro', largura: 18 }, { titulo: 'Observação', largura: 30 }, { titulo: 'Anotado por', largura: 16 }],
      linhas: [...state.cotacoes].sort((a, b) => (a.data || '').localeCompare(b.data || '')).map(q => [q.data, q.local || '', prod(q.produtoId)?.nome || q.nome || '', prod(q.produtoId)?.unidade || '', r2(q.valorUnit), q.obs || '', q.por || '']) });
  }
  if (qual === 'tudo') {
    abas.push({ nome: 'Gasto rápido', colunas: [{ titulo: 'Data', tipo: 'data', largura: 12 }, { titulo: 'Evento', largura: 28 }, { titulo: 'O que saiu', largura: 34 }, { titulo: 'Custo', tipo: 'dinheiro', largura: 12 }, { titulo: 'Anotado por', largura: 16 }],
      linhas: [...state.gastos].sort((a, b) => (a.data || '').localeCompare(b.data || '')).map(g => [g.data, state.eventos.find(e => e.id === g.eventoId)?.nome || '', descreveConsumo(g), r2(custoConsumo(g)), g.por || '']) });
  }
  baixarBlob(XLSX_MINI.gerar(abas), `gestao-wmix-${qual}-${hoje()}.xlsx`);
  toast('Planilha gerada ✔');
}

// ---------------------------------------------------------------- imprimir / salvar PDF
let logoDataURL = '';
if (window.WMIX_LOGO) logoDataURL = window.WMIX_LOGO; else fetch('icons/icon-192.png').then(r => r.blob()).then(b => new Promise(ok => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(b); })).then(u => logoDataURL = u).catch(() => { });
function documentoHTML(titulo, corpo) {
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(titulo)}</title><style>
    @page{size:A4;margin:16mm 14mm}*{box-sizing:border-box}body{font:12.5px/1.45 "Segoe UI",Arial,sans-serif;color:#1b1f2a;margin:0}
    .cab{display:flex;align-items:center;gap:14px;border-bottom:3px solid #e0a526;padding-bottom:12px;margin-bottom:18px}.cab img{width:54px;height:54px;border-radius:12px}
    .cab h1{margin:0;font-size:22px}.cab .sub{color:#6b7280}.cab .dir{margin-left:auto;text-align:right;color:#6b7280;font-size:11.5px}
    h2{font-size:15px;margin:18px 0 8px;color:#1f2a44;border-bottom:1px solid #e5e7eb;padding-bottom:4px}
    table{width:100%;border-collapse:collapse}th,td{padding:7px 8px;border-bottom:1px solid #e5e7eb;text-align:left;white-space:nowrap}th{background:#f4f5f7;font-size:11px;text-transform:uppercase;letter-spacing:.03em}
    td.r,th.r{text-align:right}.tot td{font-weight:700;border-top:2px solid #1f2a44}
    .box{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:8px 0}.box div{background:#f4f5f7;border-radius:8px;padding:10px 12px}.box b{display:block;font-size:17px}.box span{color:#6b7280;font-size:11px}
    .preco{background:#1f2a44;color:#fff;border-radius:10px;padding:16px 18px;display:flex;justify-content:space-between;align-items:center;margin:16px 0}.preco b{font-size:24px}
    .chk{width:14px;height:14px;border:1.5px solid #1f2a44;border-radius:3px;display:inline-block}
    .rod{margin-top:26px;color:#6b7280;font-size:11px;border-top:1px solid #e5e7eb;padding-top:8px}
    ul{margin:6px 0;padding-left:18px}li{margin:3px 0}
  </style></head><body>
  <div class="cab">${logoDataURL ? `<img src="${logoDataURL}">` : ''}<div><h1>${esc(window.APP_NOME || 'Gestão WMix')}</h1><div class="sub">${esc(titulo)}</div></div><div class="dir">Emitido em ${new Date().toLocaleDateString('pt-BR')}</div></div>
  ${corpo}</body></html>`;
}
async function imprimirOuPDF(html, nomeArquivo) {
  if (window.WMIX_DESKTOP && window.WMIX_DESKTOP.salvarPDF) {
    try { const r = await window.WMIX_DESKTOP.salvarPDF(html, nomeArquivo); if (r) toast('PDF salvo ✔'); return; } catch (e) { toast('Não foi possível gerar o PDF'); return; }
  }
  const fr = document.createElement('iframe'); fr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(fr);
  fr.contentDocument.open(); fr.contentDocument.write(html); fr.contentDocument.close();
  setTimeout(() => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { } setTimeout(() => fr.remove(), 2000); }, 400);
}
// proposta para o cliente a partir do orçamento
function gerarProposta(r, o) {
  openSheet('📄 Proposta para o cliente', `
    <form id="fprop">
      <div class="two"><label class="f">Cliente<input name="cliente" placeholder="Nome do cliente"></label><label class="f">Evento<input name="evento" placeholder="Ex.: Casamento"></label></div>
      <div class="two"><label class="f">Data do evento<input type="date" name="data"></label><label class="f">Local<input name="local"></label></div>
      <div class="two"><label class="f">Valor da proposta (R$)<input name="valor" inputmode="decimal" value="${inNum(Math.round(r.preco))}"></label><label class="f">Proposta válida por (dias)<input name="validade" inputmode="numeric" value="15"></label></div>
      <label class="f">Observações para o cliente<textarea name="obs" rows="3" placeholder="Ex.: inclui 2 bartenders, gelo e copos. Pagamento: 50% na reserva."></textarea></label>
      <p class="small muted">O PDF não mostra seus custos nem a margem, só o que o cliente precisa ver.</p>
      <div class="sfoot"><span class="small muted">${o.convidados} convidados · ${fmtN(o.horas)} h</span><button class="btn big">📄 Gerar PDF</button></div>
    </form>`, (el, sh) => {
    const f = $('#fprop', el);
    f.onsubmit = e => {
      e.preventDefault();
      const valor = num(f.valor.value) || r.preco, pp = o.convidados ? valor / o.convidados : 0;
      const beb = (o.mix || []).map(m => prod(m.produtoId)).filter(Boolean).map(p => p.nome);
      const comp = r.lista.filter(l => l.p.categoria === 'componente').map(l => l.p.nome);
      const corpo = `
        <div class="box"><div><span>Cliente</span><b>${esc(f.cliente.value || '—')}</b></div><div><span>Evento</span><b>${esc(f.evento.value || 'Open bar')}</b></div><div><span>Data</span><b>${f.data.value ? fmtD(f.data.value) : 'a definir'}</b></div></div>
        <div class="box"><div><span>Convidados</span><b>${o.convidados}</b></div><div><span>Duração</span><b>${fmtN(o.horas)} horas</b></div><div><span>Local</span><b>${esc(f.local.value || '—')}</b></div></div>
        <h2>O que está incluso</h2>
        <ul>${beb.length ? `<li><b>Bebidas:</b> ${beb.map(esc).join(', ')}</li>` : ''}${comp.length ? `<li><b>Itens:</b> ${comp.map(esc).join(', ')}</li>` : ''}<li>Serviço de open bar durante ${fmtN(o.horas)} horas para ${o.convidados} convidados</li></ul>
        <div class="preco"><div>Valor total<br><span style="opacity:.8;font-size:12px">${brl(pp)} por convidado</span></div><b>${brl(valor)}</b></div>
        ${f.obs.value.trim() ? `<h2>Observações</h2><p>${esc(f.obs.value).replace(/\n/g, '<br>')}</p>` : ''}
        <div class="rod">Proposta válida por ${num(f.validade.value) || 15} dias a partir de ${new Date().toLocaleDateString('pt-BR')}.</div>`;
      imprimirOuPDF(documentoHTML('Proposta de open bar', corpo), `proposta-${normaliz(f.cliente.value) || 'cliente'}-${hoje()}.pdf`);
      registrar('Gerou proposta', `${f.cliente.value || 'cliente'} · ${brl(valor)}`);
      sh.close();
    };
  });
}
// lista de compras: o que falta, agrupado pela loja mais barata
function imprimirListaCompras(faltando, titulo) {
  if (!faltando.length) return toast('Não falta nada: tudo já está em estoque 👍');
  const grupos = {};
  faltando.forEach(l => { const m = melhorLocal(l.p.id); const k = m ? m.local : 'Sem preço registrado'; (grupos[k] ||= []).push({ ...l, preco: m ? m.v : (l.p.custoMedio || 0) }); });
  let total = 0;
  const corpo = `<p>${esc(titulo)}</p>` + Object.entries(grupos).sort((a, b) => b[1].length - a[1].length).map(([loja, ls]) => {
    const sub = ls.reduce((s, l) => s + l.falta * l.preco, 0); total += sub;
    return `<h2>🛒 ${esc(loja)}</h2><table><tr><th style="width:24px"></th><th>Item</th><th class="r">Quantidade</th><th class="r">Preço aprox.</th><th class="r">Subtotal</th></tr>
      ${ls.map(l => `<tr><td><span class="chk"></span></td><td>${esc(l.p.nome)}</td><td class="r">${fmtN(l.falta)} ${esc(l.p.unidade)}</td><td class="r">${brl(l.preco)}</td><td class="r">${brl(l.falta * l.preco)}</td></tr>`).join('')}
      <tr class="tot"><td></td><td>Subtotal</td><td></td><td></td><td class="r">${brl(sub)}</td></tr></table>`;
  }).join('') + `<div class="preco"><div>Total estimado da lista</div><b>${brl(total)}</b></div><div class="rod">Cada item está na loja onde o preço mais recente é o mais barato (das compras e dos preços anotados). Os preços podem ter mudado.</div>`;
  imprimirOuPDF(documentoHTML('Lista de compras', corpo), `lista-de-compras-${hoje()}.pdf`);
}

// ---------------------------------------------------------------- backup automático (programa do Windows)
async function backupAgora(manual) {
  const D = window.WMIX_DESKTOP; if (!D || !D.backup) return;
  try {
    const dados = JSON.stringify({ versao: 2, app: 'Gestão WMix', criadoEm: new Date().toISOString(), produtos: state.produtos, compras: state.compras, eventos: state.eventos, gastos: state.gastos, drinks: state.drinks, cotacoes: state.cotacoes, config: state.config });
    const r = await D.backup(dados);
    try { localStorage.setItem('gestao_ult_backup', String(Date.now())); } catch (e) { }
    if (manual) toast('Backup salvo ✔ (' + r.arquivo + ')');
    if (tab === 'config') render();
  } catch (e) { if (manual) toast('Não foi possível salvar o backup'); }
}
function backupAuto() {
  if (!NO_PC || !window.WMIX_DESKTOP?.backup) return;
  let ult = 0; try { ult = +localStorage.getItem('gestao_ult_backup') || 0; } catch (e) { }
  if (Date.now() - ult < 7 * 864e5) return;   // uma vez por semana
  if (!state.ready || (!state.produtos.length && !state.compras.length)) return;
  backupAgora(false);
}


// =====================================================================
// DRINKS: receitas, cardápio dos eventos e os mais pedidos
// =====================================================================
const drinkPor = id => state.drinks.find(d => d.id === id);
// custo de 1 dose do drink, pelo custo atual de cada item
const custoDose = d => (d?.itens || []).reduce((s, i) => s + (Number(i.qtd) || 0) * (prod(i.produtoId)?.custoMedio || 0), 0);
const descreveReceita = d => (d.itens || []).map(i => `${fmtN(i.qtdInformada ?? i.qtd)} ${i.unidadeInformada || prod(i.produtoId)?.unidade || ''} de ${prod(i.produtoId)?.nome || i.nome}`).join(', ');
const tagDrink = d => d.alcoolico ? '<span class="tag beb">🍸 Com álcool</span>' : '<span class="tag comp">🧃 Sem álcool</span>';

// números de cada drink nos eventos anteriores (só conta o que foi marcado como "usado")
function statsDrinks(exceto) {
  const st = {};
  state.eventos.forEach(e => {
    if (e.id === exceto) return;
    (e.cardapio || []).forEach(c => {
      const u = Number(c.usado) || 0; if (!(u > 0)) return;
      const x = (st[c.drinkId] ||= { eventos: 0, doses: 0, conv: 0, eventosComConv: 0 });
      x.eventos++; x.doses += u;
      if (e.convidados > 0) { x.conv += e.convidados; x.eventosComConv++; }
    });
  });
  Object.values(st).forEach(x => { x.mediaEvento = x.doses / x.eventos; x.porConvidado = x.conv ? x.doses / x.conv : 0; });
  return st;
}
// doses estimadas para um evento novo: o que ele previu; se não previu, a média (por convidado, se der)
function dosesEstimadas(c, convidados, st) {
  if (Number(c.previsto) > 0) return { doses: Number(c.previsto), fonte: 'previsto' };
  const x = st[c.drinkId]; if (!x) return { doses: 0, fonte: 'sem' };
  if (convidados > 0 && x.porConvidado > 0) return { doses: Math.round(x.porConvidado * convidados), fonte: 'media' };
  return { doses: Math.round(x.mediaEvento), fonte: 'media' };
}

let filtroDrink = 'todos', abaDrink = 'receitas';
const filtraDrinks = (L, f) => f === 'alcool' ? L.filter(d => d.alcoolico) : f === 'sem' ? L.filter(d => !d.alcoolico) : L;
function vDrinks() {
  const D = filtraDrinks([...state.drinks].sort(byNome), filtroDrink);
  const st = statsDrinks();
  const nA = state.drinks.filter(d => d.alcoolico).length, nS = state.drinks.length - nA;
  const filtros = `<div class="chips">${[['todos', `Todos (${state.drinks.length})`], ['alcool', `🍸 Com álcool (${nA})`], ['sem', `🧃 Sem álcool (${nS})`]].map(([k, l]) => `<button class="chip ${filtroDrink === k ? 'on' : ''}" data-fd="${k}">${l}</button>`).join('')}</div>`;
  let corpo;
  if (abaDrink === 'receitas') {
    corpo = !state.drinks.length
      ? `<div class="card empty"><div style="font-size:36px">🍹</div><b>Nenhum drink ainda</b><p class="small">Toque em <b>＋ Drink</b>, dê um nome e escolha os itens do estoque que vão nele, com a quantidade de uma dose. Depois é só escolher os drinks no cardápio do evento.</p></div>`
      : !D.length ? '<div class="empty">Nenhum drink neste filtro</div>'
      : `<div class="dgrid">${D.sort((a, b) => (a.familia || a.nome).localeCompare(b.familia || b.nome, 'pt-BR') || (a.familia ? 1 : 0) - (b.familia ? 1 : 0) || byNome(a, b)).map(d => { const x = st[d.id]; const nf = state.drinks.filter(o => (o.familia || o.nome) === (d.familia || d.nome)).length; return `<button class="card drink" data-dk="${d.id}"><div class="dh"><b>${esc(d.nome)}</b>${tagDrink(d)}</div>
          ${nf > 1 ? `<div class="small" style="color:var(--acc);margin:-2px 0 2px">🍓 ${esc(d.familia || d.nome)} · ${nf} sabores</div>` : ''}
          <div class="small muted">${esc(descreveReceita(d)) || 'Sem itens'}</div>
          <div class="dn"><span>Custo por dose <b>${brl(custoDose(d))}</b></span>${x ? `<span>Saiu em <b>${x.eventos}</b> evento(s)</span>` : '<span class="muted">Ainda não usado em evento</span>'}</div></button>`; }).join('')}</div>`;
  } else {
    const L = filtraDrinks(state.drinks, filtroDrink).filter(d => st[d.id]).sort((a, b) => st[b.id].doses - st[a.id].doses);
    corpo = L.length ? `
      <div class="card">${barrasRel(L.slice(0, 10).map(d => [d.nome, st[d.id].doses, fmtN(st[d.id].doses) + ' doses em ' + st[d.id].eventos + ' evento(s)']))}</div>
      <h3>Média por evento</h3>
      <div class="tbl"><table class="t ${ehPC() ? 'big' : ''}"><thead><tr><th>Drink</th><th>Eventos</th><th>Doses por evento</th><th>Doses por convidado</th><th>Gasto médio por evento</th></tr></thead><tbody>
        ${L.map(d => { const x = st[d.id]; return `<tr><td><b>${esc(d.nome)}</b></td><td data-v="${x.eventos}">${x.eventos}</td><td data-v="${x.mediaEvento}">${fmtN(x.mediaEvento, 1)}</td><td data-v="${x.porConvidado}">${x.porConvidado ? fmtN(x.porConvidado, 2) : '—'}</td><td data-v="${x.mediaEvento * custoDose(d)}"><b>${brl(x.mediaEvento * custoDose(d))}</b></td></tr>`; }).join('')}
      </tbody></table></div>
      <p class="small muted">Conta só as doses marcadas como <b>usadas</b> no cardápio de cada evento. O gasto usa o custo atual dos itens.</p>`
      : '<div class="card empty">Ainda não há drinks usados em eventos.<br><span class="small">No evento, abra o <b>Cardápio</b> e preencha quantas doses de cada drink foram <b>usadas</b>.</span></div>';
  }
  app.innerHTML = `<h2>🍹 Drinks</h2>
    <div class="seg sm" style="max-width:420px"><button type="button" class="${abaDrink === 'receitas' ? 'on' : ''}" data-ad="receitas">Receitas</button><button type="button" class="${abaDrink === 'top' ? 'on' : ''}" data-ad="top">📊 Mais pedidos</button></div>
    ${filtros}${corpo}
    <button class="fab" data-dnovo="1">＋ Drink</button>`;
  $$('[data-fd]').forEach(b => b.onclick = () => { filtroDrink = b.dataset.fd; render(); });
  $$('[data-ad]').forEach(b => b.onclick = () => { abaDrink = b.dataset.ad; render(); });
  $$('[data-dk]').forEach(b => b.onclick = () => formDrink(drinkPor(b.dataset.dk)));
  $('[data-dnovo]').onclick = () => formDrink(null);
  ativarOrdenacao(); bindCommon();
}

// criar / editar drink: nome, com ou sem álcool, itens de uma dose
// unidade que já vem escolhida na receita: ml para bebida, unidade para o que vem em pacote/bandeja
const prefUn = un => un.find(u => u.id === 'ml') || un.find(u => u.id === 'uni') || un.find(u => u.id === 'g') || un.find(u => u.id === 'base') || un[un.length - 1];
function formDrink(d, onSaved, modelo) {
  const novo = !d; d = d || (modelo ? { nome: modelo.nome, alcoolico: modelo.alcoolico !== false, itens: (modelo.itens || []).map(i => ({ ...i })), obs: modelo.obs || '', familia: modelo.familia } : { nome: '', alcoolico: true, itens: [] });
  const opcoesProd = sel => `<option value="">Escolha o item…</option>` + ['bebida', 'componente'].map(cat => `<optgroup label="${cat === 'bebida' ? 'Bebidas' : 'Componentes'}">${state.produtos.filter(p => p.categoria === cat).sort(byNome).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</optgroup>`).join('');
  const linha = i => {
    const p = prod(i.produtoId), un = unidadesDe(p);
    const uSel = un.find(u => u.nome === i.unidadeInformada) || prefUn(un);
    return `<div class="ing"><select data-k="p">${opcoesProd(i.produtoId)}</select><input data-k="q" inputmode="decimal" placeholder="Qtd" value="${inNum(i.qtdInformada ?? i.qtd ?? '')}">
      <select data-k="u">${un.map(u => `<option value="${u.id}" ${uSel && u.id === uSel.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('') || '<option value="base">—</option>'}</select><button type="button" class="rm" data-rm="1" aria-label="Tirar">✕</button></div>`;
  };
  openSheet(novo ? 'Novo drink' : 'Editar drink', `
    <form id="fd">
      <label class="f">Nome do drink<input name="nome" required value="${esc(d.nome)}" placeholder="Ex.: Caipirinha de limão, Gin tônica, Soda italiana"></label>
      <div class="f">Tipo<div class="seg sm" id="dTipo"><button type="button" class="${d.alcoolico ? 'on' : ''}" data-al="1">🍸 Com álcool</button><button type="button" class="${!d.alcoolico ? 'on' : ''}" data-al="0">🧃 Sem álcool</button></div></div>
      <h3>O que vai em 1 dose</h3>
      ${state.produtos.length ? '' : '<div class="note">Primeiro cadastre os itens no Estoque (ou toque em "Cadastrar item novo").</div>'}
      <div id="ings">${(d.itens.length ? d.itens : [{}]).map(linha).join('')}</div>
      <div class="btns" style="margin-top:6px"><button type="button" class="btn sec sm" id="addIng">＋ Adicionar item</button><button type="button" class="btn sec sm" id="novoProd">＋ Cadastrar item novo</button></div>
      <label class="f" style="margin-top:12px">Como preparar (opcional)<textarea name="obs" rows="2" placeholder="Ex.: macerar o limão com açúcar, completar com gelo">${esc(d.obs || '')}</textarea></label>
      ${novo ? '' : `<div class="btns"><button type="button" class="btn sec sm" id="sabD">🍓 Criar sabores</button><button type="button" class="btn sec sm" id="dupD">📄 Duplicar</button><button type="button" class="btn danger sm" id="delD">Excluir</button></div>
        <p class="small muted">Criar sabores: faz vários drinks iguais a este trocando só um item (ex.: o limão por morango, maracujá, kiwi…).</p>`}
      <div class="sfoot"><div><small class="muted">Custo por dose</small><div id="cDose" class="num"></div></div><button class="btn big">Salvar drink</button></div>
    </form>`, (el, sh) => {
    const f = $('#fd', el); let alc = d.alcoolico !== false;
    $$('[data-al]', el).forEach(b => b.onclick = () => { alc = b.dataset.al === '1'; $$('[data-al]', el).forEach(x => x.classList.toggle('on', x === b)); });
    const ler = () => $$('.ing', el).map(r => {
      const p = prod($('[data-k=p]', r).value); const q = num($('[data-k=q]', r).value); if (!p || !(q > 0)) return null;
      const u = unidadesDe(p).find(x => x.id === $('[data-k=u]', r).value) || { id: 'base', nome: p.unidade, fator: 1 };
      return { produtoId: p.id, nome: p.nome, qtd: r3(q * u.fator), qtdInformada: q, unidadeInformada: u.nome };
    }).filter(Boolean);
    const custo = () => $('#cDose', el).textContent = brl(custoDose({ itens: ler() }));
    const liga = r => {
      const opcoesUn = (p, selId) => { const un = unidadesDe(p); const pref = un.find(u => u.id === selId) || prefUn(un); $('[data-k=u]', r).innerHTML = un.map(u => `<option value="${u.id}" ${pref && u.id === pref.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join(''); };
      $('[data-k=p]', r).onchange = () => { opcoesUn(prod($('[data-k=p]', r).value)); custo(); };
      $('[data-k=q]', r).oninput = custo;
      $('[data-k=u]', r).onchange = () => {
        const p = prod($('[data-k=p]', r).value);
        if ($('[data-k=u]', r).value === 'uni?' && p) { opcoesUn(p); perguntarEmbalagem(p, () => { opcoesUn(prod(p.id), 'uni'); custo(); }); return; }
        custo();
      };
      $('[data-rm]', r).onclick = () => { r.remove(); if (!$('.ing', el)) addLinha({}); custo(); };
    };
    const addLinha = i => { $('#ings', el).insertAdjacentHTML('beforeend', linha(i)); const r = $$('.ing', el).pop(); liga(r); return r; };
    $$('.ing', el).forEach(liga); custo();
    $('#addIng', el).onclick = () => $('[data-k=p]', addLinha({})).focus();
    $('#novoProd', el).onclick = () => formProduto(null, id => { const vazia = $$('.ing', el).find(r => !$('[data-k=p]', r).value) || addLinha({}); $$('.ing [data-k=p]', el).forEach(s2 => { const v = s2.value; s2.innerHTML = opcoesProd(v); }); $('[data-k=p]', vazia).value = id; $('[data-k=p]', vazia).onchange(); });
    f.onsubmit = e => {
      e.preventDefault();
      const itens = ler(); if (!f.nome.value.trim()) return toast('Dê um nome ao drink');
      if (!itens.length) return toast('Escolha pelo menos um item com quantidade');
      const nd = { nome: f.nome.value.trim(), alcoolico: alc, itens, obs: f.obs.value.trim(), familia: d.familia || '', criadoEm: d.criadoEm || Date.now(), por: d.por || nomeUsuario() };
      let id;
      store.batch(() => { if (novo) id = store.add('drinks', nd); else { id = d.id; store.update('drinks', d.id, nd); } registrar(novo ? 'Criou drink' : 'Editou drink', `${nd.nome} · ${descreveReceita(nd)}`); });
      sh.close(); toast('Drink salvo ✔'); if (onSaved) onSaved(id);
    };
    if (!novo) $('#sabD', el).onclick = () => { sh.close(); setTimeout(() => formSabores(drinkPor(d.id) || d), 80); };
    if (!novo) $('#dupD', el).onclick = () => { sh.close(); setTimeout(() => formDrink(null, null, { ...(drinkPor(d.id) || d), nome: d.nome + ' (cópia)' }), 80); };
    if (!novo) $('#delD', el).onclick = () => { if (confirm('Excluir o drink "' + d.nome + '"? Os eventos que já usaram continuam com o nome dele.')) { store.batch(() => { store.remove('drinks', d.id); registrar('Excluiu drink', d.nome); }); sh.close(); toast('Drink excluído'); } };
  });
}

// sabores: copia a receita trocando um item (ex.: Caipirinha de limão -> de morango, de maracujá...)
const nomeCurto = n => String(n || '').replace(/\s*\d+(?:[.,]\d+)?\s*(ml|l|lt|kg|g|un)\b.*$/i, '').trim();
function nomeSabor(base, itemTroca, novoItem) {
  const velho = nomeCurto(prod(itemTroca.produtoId)?.nome || itemTroca.nome), novo = nomeCurto(novoItem.nome);
  const re = new RegExp(velho.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  if (velho && re.test(base.nome)) return base.nome.replace(re, novo.toLowerCase());
  return `${base.familia || base.nome} de ${novo.toLowerCase()}`;
}
// nome do grupo: "Caipirinha de limão" trocando o limão -> "Caipirinha"
function familiaDe(base, itemTroca) {
  if (base.familia) return base.familia;
  const velho = nomeCurto(prod(itemTroca.produtoId)?.nome || itemTroca.nome);
  const f = velho ? base.nome.replace(new RegExp('\\s*(?:de|com|da|do)?\\s*' + velho.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i'), '').trim() : '';
  return f || base.nome;
}
function formSabores(base) {
  const itens = base.itens || [];
  if (!itens.length) return toast('Esse drink ainda não tem itens');
  // sugere trocar o componente (a fruta), não a bebida
  let iTroca = Math.max(0, itens.findIndex(i => prod(i.produtoId)?.categoria === 'componente'));
  const opcoesProd = sel => `<option value="">Escolha…</option>` + ['componente', 'bebida'].map(cat => `<optgroup label="${cat === 'bebida' ? 'Bebidas' : 'Componentes'}">${state.produtos.filter(p => p.categoria === cat).sort(byNome).map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</optgroup>`).join('');
  const linhaSab = () => `<div class="sab"><select data-k="p">${opcoesProd('')}</select><input data-k="q" inputmode="decimal" placeholder="Qtd"><select data-k="u"><option value="">—</option></select><input data-k="n" placeholder="Nome do drink"><button type="button" class="rm" aria-label="Tirar">✕</button></div>`;
  openSheet('🍓 Sabores de ' + base.nome, `
    <form id="fsab">
      <p class="small muted" style="margin-top:-6px">Os sabores usam a mesma receita de <b>${esc(base.nome)}</b>, trocando só um item. Cada sabor vira um drink, que dá para escolher no cardápio.</p>
      <label class="f">Qual item muda em cada sabor?<select name="troca">${itens.map((i, k) => `<option value="${k}" ${k === iTroca ? 'selected' : ''}>${esc(prod(i.produtoId)?.nome || i.nome)} (${fmtN(i.qtdInformada ?? i.qtd)} ${esc(i.unidadeInformada || '')})</option>`).join('')}</select></label>
      <h3>Sabores</h3>
      <div id="sabs">${linhaSab()}${linhaSab()}</div>
      <div class="btns" style="margin-top:6px"><button type="button" class="btn sec sm" id="sabMais">＋ Outro sabor</button><button type="button" class="btn sec sm" id="sabNovoItem">＋ Item que ainda não existe</button></div>
      <div class="sfoot"><span class="small muted" id="sabInfo"></span><button class="btn big">Criar sabores</button></div>
    </form>`, (el, sh) => {
    const f = $('#fsab', el);
    const troca = () => itens[+f.troca.value];
    const preencheUn = (r, manterNome) => {
      const p = prod($('[data-k=p]', r).value), t = troca(); if (!p) { $('[data-k=u]', r).innerHTML = '<option value="">—</option>'; return; }
      const un = unidadesDe(p), pref = un.find(u => u.nome === t.unidadeInformada) || prefUn(un);
      $('[data-k=u]', r).innerHTML = un.map(u => `<option value="${u.id}" ${pref && u.id === pref.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('');
      if (!$('[data-k=q]', r).value && pref && pref.nome === t.unidadeInformada) $('[data-k=q]', r).value = inNum(t.qtdInformada ?? t.qtd);   // só copia se for a mesma unidade
      if (!manterNome || !$('[data-k=n]', r).value) $('[data-k=n]', r).value = nomeSabor(base, t, p);
    };
    const info = () => { const n = $$('.sab', el).filter(r => $('[data-k=p]', r).value).length; $('#sabInfo', el).textContent = n ? n + ' sabor(es)' : ''; };
    const liga = r => {
      $('[data-k=p]', r).onchange = () => { preencheUn(r); info(); };
      $('[data-k=u]', r).onchange = () => { const p = prod($('[data-k=p]', r).value); if ($('[data-k=u]', r).value === 'uni?' && p) perguntarEmbalagem(p, () => { preencheUn(r, true); const o = $('[data-k=u] option[value="uni"]', r); if (o) o.selected = true; }); };
      $('.rm', r).onclick = () => { r.remove(); if (!$('.sab', el)) addLinha(); info(); };
    };
    const addLinha = () => { $('#sabs', el).insertAdjacentHTML('beforeend', linhaSab()); const r = $$('.sab', el).pop(); liga(r); return r; };
    $$('.sab', el).forEach(liga);
    f.troca.onchange = () => $$('.sab', el).forEach(r => { $('[data-k=q]', r).value = ''; preencheUn(r); });
    $('#sabMais', el).onclick = () => $('[data-k=p]', addLinha()).focus();
    $('#sabNovoItem', el).onclick = () => formProduto(null, id => {
      const vazia = $$('.sab', el).find(r => !$('[data-k=p]', r).value) || addLinha();
      $$('.sab [data-k=p]', el).forEach(s2 => { const v = s2.value; s2.innerHTML = opcoesProd(v); });
      $('[data-k=p]', vazia).value = id; preencheUn(vazia); info();
    });
    f.onsubmit = e => {
      e.preventDefault();
      const t = troca(), k = +f.troca.value; const novos = [];
      for (const r of $$('.sab', el)) {
        const p = prod($('[data-k=p]', r).value); if (!p) continue;
        const q = num($('[data-k=q]', r).value); if (!(q > 0)) return toast('Coloque a quantidade de ' + p.nome);
        const u = unidadesDe(p).find(x => x.id === $('[data-k=u]', r).value);
        if (!u || !(u.fator > 0)) return toast('Escolha a unidade de ' + p.nome);
        const nome = $('[data-k=n]', r).value.trim() || nomeSabor(base, t, p);
        if (state.drinks.some(d => d.nome.toLowerCase() === nome.toLowerCase())) return toast('Já existe um drink chamado "' + nome + '"');
        const its = base.itens.map((i, j) => j === k ? { produtoId: p.id, nome: p.nome, qtd: r3(q * u.fator), qtdInformada: q, unidadeInformada: u.nome } : { ...i });
        novos.push({ nome, alcoolico: base.alcoolico !== false, itens: its, obs: base.obs || '', familia: familiaDe(base, t), criadoEm: Date.now() + novos.length, por: nomeUsuario() });
      }
      if (!novos.length) return toast('Escolha pelo menos um sabor');
      store.batch(() => {
        if (!base.familia) store.update('drinks', base.id, { familia: familiaDe(base, t) });
        novos.forEach(n => store.add('drinks', n));
        registrar('Criou sabores', `${base.nome}: ${novos.map(n => n.nome).join(', ')}`);
      });
      sh.close(); toast(novos.length + ' sabor(es) criado(s) ✔');
    };
  });
}

// cardápio dentro do formulário do evento
function cardapioEditor(box, ev, getConv, onChange) {
  let lista = (ev.cardapio || []).map(c => ({ ...c }));
  let filtro = 'todos';
  const st = statsDrinks(ev.id);
  const desenha = () => {
    const sel = new Set(lista.map(c => c.drinkId));
    const opc = filtraDrinks([...state.drinks].sort(byNome), filtro);
    const conv = getConv();
    let total = 0, temMedia = false;
    const linhas = lista.map((c, k) => {
      const d = drinkPor(c.drinkId), est = dosesEstimadas(c, conv, st), cd = custoDose(d);
      total += est.doses * cd; if (est.fonte === 'media') temMedia = true;
      const x = st[c.drinkId];
      return `<div class="cdp"><div class="cn"><b>${esc(d?.nome || c.nome || 'Drink')}</b>${d ? tagDrink(d) : ''}
          <div class="small muted">${d ? brl(cd) + ' por dose' : 'drink excluído'}${x ? ` · média: ${fmtN(x.mediaEvento, 0)} doses/evento` : ''}</div></div>
        <label>Vai usar<input data-c="${k}" data-k="previsto" inputmode="numeric" placeholder="${est.fonte === 'media' ? '≈' + est.doses : 'doses'}" value="${inNum(c.previsto || '')}"></label>
        <label>Usou<input data-c="${k}" data-k="usado" inputmode="numeric" placeholder="doses" value="${inNum(c.usado || '')}"></label>
        <button type="button" class="rm" data-crm="${k}" aria-label="Tirar">✕</button></div>`;
    }).join('');
    box.innerHTML = `
      ${state.drinks.length ? `<div class="chips mini">${[['todos', 'Todos'], ['alcool', '🍸 Com álcool'], ['sem', '🧃 Sem álcool']].map(([k, l]) => `<button type="button" class="chip ${filtro === k ? 'on' : ''}" data-cf="${k}">${l}</button>`).join('')}</div>
        <div class="chips mini">${opc.map(d => `<button type="button" class="chip ${sel.has(d.id) ? 'on' : ''}" data-cd="${d.id}">${sel.has(d.id) ? '✓ ' : '＋ '}${esc(d.nome)}</button>`).join('') || '<span class="small muted">Nenhum drink neste filtro</span>'}</div>`
        : '<div class="note">Você ainda não criou drinks. Crie em <b>Drinks</b> e eles aparecem aqui para montar o cardápio.</div>'}
      <button type="button" class="btn sec sm" id="cNovo" style="margin:4px 0 8px">＋ Criar drink novo</button>
      ${lista.length ? `<div class="cdl">${linhas}</div>
        <div class="card est"><div style="display:flex;justify-content:space-between;gap:10px"><span>Gasto estimado com o cardápio</span><b class="num">${brl(total)}</b></div>
          <div class="small muted">⚠️ É só uma média${temMedia ? ' dos eventos anteriores' : ''}. Serve de referência e não deve ser usada como valor exato. ${temMedia ? 'Onde você não preencheu "Vai usar", o app usou a média por convidado dos outros eventos.' : 'Preencha "Vai usar" em cada drink para a conta ficar melhor.'}</div></div>
        <button type="button" class="btn sec sm" id="cItens">🧮 Calcular os itens do estoque pelo cardápio</button>` : ''}`;
    $$('[data-cf]', box).forEach(b => b.onclick = () => { filtro = b.dataset.cf; desenha(); });
    $$('[data-cd]', box).forEach(b => b.onclick = () => {
      const id = b.dataset.cd;
      if (sel.has(id)) lista = lista.filter(c => c.drinkId !== id); else lista.push({ drinkId: id, nome: drinkPor(id)?.nome, previsto: '', usado: '' });
      desenha(); onChange && onChange();
    });
    $$('[data-crm]', box).forEach(b => b.onclick = () => { lista.splice(+b.dataset.crm, 1); desenha(); onChange && onChange(); });
    $$('input[data-c]', box).forEach(i => { i.onchange = () => { lista[+i.dataset.c][i.dataset.k] = num(i.value) || ''; desenha(); onChange && onChange(); }; });
    $('#cNovo', box).onclick = () => formDrink(null, id => { lista.push({ drinkId: id, nome: drinkPor(id)?.nome, previsto: '', usado: '' }); desenha(); });
    const ci = $('#cItens', box); if (ci) ci.onclick = () => api.aoCalcular && api.aoCalcular();
  };
  // itens do estoque que o cardápio gasta: usa o "usou" quando preenchido; senão "vai usar"; senão a média
  const itensNecessarios = () => {
    const conv = getConv(), tot = {};
    lista.forEach(c => {
      const d = drinkPor(c.drinkId); if (!d) return;
      const doses = Number(c.usado) > 0 ? Number(c.usado) : dosesEstimadas(c, conv, st).doses;
      d.itens.forEach(i => { const p = prod(i.produtoId); if (!p) return; (tot[p.id] ||= { p, qtd: 0 }).qtd += doses * (Number(i.qtd) || 0); });
    });
    return Object.values(tot).map(t => ({ produtoId: t.p.id, nome: t.p.nome, qtd: r3(t.qtd), custoUnit: t.p.custoMedio || 0 })).filter(t => t.qtd > 0);
  };
  const api = { read: () => lista.filter(c => c.drinkId).map(c => ({ drinkId: c.drinkId, nome: drinkPor(c.drinkId)?.nome || c.nome || '', previsto: Number(c.previsto) || 0, usado: Number(c.usado) || 0 })), redesenha: desenha, itensNecessarios, aoCalcular: null };
  desenha();
  return api;
}

// Modo computador: programa do Windows sempre; no navegador, quando a tela é larga
function aplicarModoPC() {
  const pc = NO_PC || window.innerWidth >= 1100;
  if (pc === ehPC()) return false;
  document.body.classList.toggle('pc', pc);
  return true;
}
aplicarModoPC();
// menu lateral retrátil (lembra a escolha)
try { if (localStorage.getItem('gestao_menu_min') === '1') document.body.classList.add('side-min'); } catch (e) { }
function alternarMenu() {
  const min = document.body.classList.toggle('side-min');
  try { localStorage.setItem('gestao_menu_min', min ? '1' : '0'); } catch (e) { }
}
$('#btnSide').onclick = alternarMenu;
document.addEventListener('paste', e => {
  if (tab !== 'mercados' || stack.length || document.body.classList.contains('auth-mode')) return;
  const alvo = e.target; if (alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA' || alvo.isContentEditable)) return;
  const t = (e.clipboardData || window.clipboardData)?.getData('text') || '';
  if (!/R\$\s*\d/.test(t)) return toast('Copie uma lista com preços (tipo R$ 33,00) e cole de novo');
  e.preventDefault(); colarListaPrecos(t);
});
$('#btnBusca').onclick = () => abrirBusca();
if (window.WMIX_DESKTOP && window.WMIX_DESKTOP.aoZoom) window.WMIX_DESKTOP.aoZoom(v => toast('Zoom: ' + Math.round(v * 100) + '%'));
let resizeT; window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (aplicarModoPC()) render(); }, 150); });
$$('#side [data-sact]').forEach(b => b.onclick = () => { const a = b.dataset.sact; if (a === 'gastoRapido') gastoRapido(); else if (a === 'novaCompra') formCompra(null); else if (a === 'novoEvento') formEvento(null); });
// Atalhos de teclado (computador): Esc fecha, Ctrl+S salva, Alt+1…6 troca de tela
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const lista = $$('.acl').find(l => !l.hidden);
    if (lista) { lista.hidden = true; return; }
    if (stack.length) { e.preventDefault(); stack[stack.length - 1].close(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B') && ehPC()) { e.preventDefault(); alternarMenu(); return; }
  if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
    const f = stack.length ? $('form', stack[stack.length - 1].el) : null;
    if (f) { e.preventDefault(); if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true })); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K') && ehPC() && !document.body.classList.contains('auth-mode')) { e.preventDefault(); abrirBusca(); return; }
  if (e.altKey && /^[1-9]$/.test(e.key) && !stack.length && !document.body.classList.contains('auth-mode')) {
    e.preventDefault(); navTo(['inicio', 'estoque', 'compras', 'eventos', 'orcamento', 'relatorios', 'mercados', 'historico', 'drinks'][+e.key - 1]);
  }
});

// histórico inicial: Início embaixo, a aba aberta por cima (o voltar leva ao Início)
(function () {
  const h = (location.hash || '#inicio').slice(1);
  history.replaceState({ nivel: 0 }, '', '#inicio');
  tab = 'inicio';
  if (TABS.includes(h) && h !== 'inicio') { history.pushState({ nivel: 1 }, '', '#' + h); tab = h; }
})();
render();
window.__appOk = true;
if (window.SUPABASE_CONFIG && window.SUPABASE_CONFIG.url) {
  state.mode = 'cloud'; store = SupaStore; state.ready = false; updSync();
  app.innerHTML = '<div class="empty">Conectando…</div>';
  SupaStore.init().catch(e => {
    app.innerHTML = `<div class="auth"><div class="card"><h2>📶 Sem conexão</h2><p>Não foi possível abrir o app agora. Verifique a internet.</p><p class="small muted">Tentando de novo sozinho…</p>
      <details class="tec"><summary>Contate o Bryan</summary><p class="small" style="margin:6px 0 0">Tire um print desta tela e mande para o Bryan.</p><code>${esc(tecnico(e))}</code></details></div></div>`;
    setTimeout(() => location.reload(), 8000);
  });
} else LocalStore.init();

// Botão voltar do Android (no APK): fecha a janela aberta → volta para o Início → minimiza o app.
// Sem isso, o Android fecha o app direto.
(function () {
  if (!NO_APK) return;
  let A = null;
  try { A = (window.Capacitor.Plugins && window.Capacitor.Plugins.App) || (window.Capacitor.registerPlugin && window.Capacitor.registerPlugin('App')); } catch (e) { }
  if (!A || !A.addListener) return;
  A.addListener('backButton', () => {
    const lista = $$('.acl').find(l => !l.hidden);
    if (lista) { lista.hidden = true; return; }               // fecha a lista de sugestões
    if (stack.length) { stack[stack.length - 1].close(); return; }   // fecha a janela de cima
    if (tab !== 'inicio' && !document.body.classList.contains('auth-mode')) { navTo('inicio'); return; }
    if (A.minimizeApp) A.minimizeApp().catch(() => A.exitApp && A.exitApp()); else if (A.exitApp) A.exitApp();
  });
})();
setTimeout(() => checarAtualizacao(false), 2500);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checarAtualizacao(false); });

window.__app = { state, calcOrcamento, SupaStore }; // usado nos testes
})();
