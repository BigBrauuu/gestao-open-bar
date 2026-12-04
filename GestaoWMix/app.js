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
const COLS = ['produtos', 'compras', 'eventos', 'gastos'];
const DEFAULT_CONFIG = { dosesPrimeiraHora: 2, dosesHoraSeguinte: 1, percBebem: 80, mlDose: 50, margem: 100, mix: [], componentes: [] };
const state = { produtos: [], compras: [], eventos: [], gastos: [], config: { ...DEFAULT_CONFIG }, user: null, mode: 'local', ready: false, pending: false, offline: !navigator.onLine, syncErro: '', acesso: null };
const prod = id => state.produtos.find(p => p.id === id);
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
  if (c === 'compras') return { ...o, itens: Array.isArray(o.itens) ? o.itens : [], total: Number(o.total) || 0, data: typeof o.data === 'string' ? o.data : '' };
  if (c === 'eventos') return { ...o, itens: Array.isArray(o.itens) ? o.itens : [], data: typeof o.data === 'string' ? o.data : '' };
  if (c === 'produtos') return o.nome ? { ...o, categoria: o.categoria === 'bebida' ? 'bebida' : 'componente', unidade: o.unidade || 'un' } : null;
  return o;
}
const vazioSrv = () => ({ produtos: {}, compras: {}, eventos: {}, gastos: {}, config: {} });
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
    if (r.error) throw new Error(traduz(r.error));
  },
  async criarConta(nome, email, senha, codigo) {
    let r; try { r = await this.sb.auth.signUp({ email, password: senha, options: { data: { nome: nome.trim(), codigo: codigo.trim().toUpperCase() } } }); } catch (e) { r = { error: e }; }
    if (r.error) throw new Error(traduz(r.error));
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
          const descartar = /^2[23]/.test(code) || code === 'P0001';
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
    state.gastos.filter(g => g.eventoId === ev.id).forEach(g => {
      if (g.produtoId && g.qtd && prod(g.produtoId)) store.inc('produtos', g.produtoId, 'estoque', g.qtd);   // devolve ao estoque
      store.remove('gastos', g.id);
    });
    store.remove('eventos', ev.id);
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
let tab = 'inicio', pendingRender = false;
const TABS = ['inicio', 'estoque', 'compras', 'eventos', 'orcamento', 'config', 'relatorios'];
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
  $$('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
  const telaConta = state.mode === 'cloud' && (!state.user || state.acesso !== 'ok');
  document.body.classList.toggle('auth-mode', telaConta && state.ready);
  if (state.mode === 'cloud' && state.ready && !state.user) return renderLogin();
  if (state.mode === 'cloud' && state.user && state.acesso && state.acesso !== 'ok') return renderAcesso();
  if (!state.ready) { app.innerHTML = '<div class="empty">Carregando…</div>'; return; }
  ({ inicio: vInicio, estoque: vEstoque, compras: vCompras, eventos: vEventos, orcamento: vOrcamento, config: vConfig, relatorios: vRelatorios })[tab]();
  if (!novidadesChecadas && !stack.length) setTimeout(mostrarNovidades, 600);
}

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
    <div class="brand"><img src="icons/icon-192.png" alt=""><h1>${esc(window.APP_NOME || 'Gestão WMix')}</h1><p>Estoque, compras e eventos do open bar</p></div>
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
    } catch (err) { toast(err.message); bt.disabled = false; bt.textContent = txt; }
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

  app.innerHTML = `
  ${bannerAtualizacao()}
  ${installBanner()}
  ${nome ? `<h2 style="margin-bottom:10px">Olá, ${esc(nome)}!</h2>` : ''}
  <div class="quick">
    <button class="qa" data-act="gastoRapido"><span>⚡</span>Gasto rápido</button>
    <button class="qa" data-act="novaCompra"><span>🛒</span>Registrar compra</button>
    <button class="qa" data-act="novoEvento"><span>🎉</span>Novo evento</button>
  </div>
  ${pend.length ? `<a class="note link" href="#eventos" data-pend="1">⚠️ <b>${pend.length} evento(s)</b> com informações para completar. Toque para ver.</a>` : ''}
  ${!P.length && !state.compras.length ? `<div class="card"><b>Bem-vindo!</b><p class="small muted">O estoque começa vazio. A forma mais fácil de começar é <b>registrar uma compra</b>: os itens comprados entram no estoque sozinhos. Também dá para cadastrar itens direto na aba Estoque.</p></div>` : ''}
  <div class="chips">${[['mes', 'Este mês'], ['3m', '3 meses'], ['ano', 'Ano'], ['tudo', 'Tudo']].map(([k, l]) => `<button class="chip ${periodo === k ? 'on' : ''}" data-per="${k}">${l}</button>`).join('')}</div>
  <div class="grid">
    <div class="kpi"><div class="l">Gasto em compras</div><div class="v">${brl(gasto)}</div><div class="s">${compras.length} compra(s) · ${nomeP}</div></div>
    <div class="kpi"><div class="l">Valor em estoque</div><div class="v">${brl(valEst())}</div><div class="s">${PE.length} itens em estoque</div></div>
    <div class="kpi"><div class="l">Eventos</div><div class="v">${evs.length}</div><div class="s">${brl(fat)} cobrados</div></div>
    <div class="kpi"><div class="l">Lucro (realizados)</div><div class="v ${lucro < 0 ? 'neg' : ''}">${brl(lucro)}</div><div class="s">${realizados.length} evento(s) realizado(s)</div></div>
  </div>
  <h3>Estoque agora</h3>
  <div class="card">
    <div style="display:flex;justify-content:space-between"><span><span class="tag beb">Bebidas</span> ${PE.filter(p => p.categoria === 'bebida').length} itens</span><b class="num">${brl(valEst('bebida'))}</b></div>
    <div style="display:flex;justify-content:space-between;margin-top:8px"><span><span class="tag comp">Componentes</span> ${PE.filter(p => p.categoria === 'componente').length} itens</span><b class="num">${brl(valEst('componente'))}</b></div>
    ${baixos.length ? `<div class="note" style="margin:12px 0 0"><b>⚠️ Acabando:</b> ${baixos.map(p => esc(p.nome) + ' (' + fmtN(p.estoque) + ' ' + esc(p.unidade) + ')').join(', ')}</div>` : ''}
  </div>
  <h3>Próximos eventos</h3>
  <div class="list">${prox.length ? prox.map(rowEvento).join('') : '<div class="empty small">Nenhum evento agendado</div>'}</div>
  <h3>Para onde foi o dinheiro · ${nomeP}</h3>
  <div class="card">${barras([['Bebidas (compras)', gCat.bebida], ['Componentes (compras)', gCat.componente], ['Outros gastos anotados', gRap]].filter(x => x[1] > 0))}</div>
  <h3>Gasto por local de compra · ${nomeP}</h3>
  <div class="card">${barras(Object.entries(gLocal).sort((a, b) => b[1] - a[1]))}</div>
  <h3>Compras nos últimos 6 meses</h3>
  <div class="card">${barras(Object.entries(meses).map(([k, v]) => [fmtMes(k), v]).filter((x, i, a) => a.slice(0, i + 1).some(y => y[1] > 0)))}</div>
  <a class="card linkrow" href="#relatorios"><span>📊</span><div><b>Relatórios e gráficos</b><div class="small muted">Lucro por evento, o que mais sai, onde mais compra</div></div><span class="chev">›</span></a>`;
  $$('[data-per]').forEach(b => b.onclick = () => { periodo = b.dataset.per; render(); });
  const pl = $('[data-pend]'); if (pl) pl.addEventListener('click', () => { filtroEv = 'pend'; }, true);
  bindCommon();
}

// ---------------------------------------------------------------- ESTOQUE
let filtroEst = 'todos', buscaEst = '';
// Estoque mostra só o que TEM (quantidade maior que zero). O que acabou fica na aba "Acabaram".
const temEstoque = p => (Number(p.estoque) || 0) > 0;
const itemUsado = id => state.compras.some(c => c.itens.some(i => i.produtoId === id)) || state.eventos.some(e => (e.itens || []).some(i => i.produtoId === id)) || state.gastos.some(g => g.produtoId === id);
function vEstoque() {
  const zerados = state.produtos.filter(p => !temEstoque(p));
  if (filtroEst === 'zerados' && !zerados.length) filtroEst = 'todos';
  app.innerHTML = `<h2>Estoque</h2>
    <div class="chips">${[['todos', 'Em estoque'], ['bebida', 'Bebidas'], ['componente', 'Componentes'], ['baixo', 'Acabando'], ...(zerados.length ? [['zerados', `Acabaram (${zerados.length})`]] : [])].map(([k, l]) => `<button class="chip ${filtroEst === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    ${state.produtos.length ? `<input class="search" id="busca" placeholder="Buscar item…" value="${esc(buscaEst)}">` : ''}
    <div id="lista"></div>
    <button class="fab" data-act="novoProd">＋ Item</button>`;
  const desenha = () => {
    let P = [...state.produtos].sort(byNome);
    if (filtroEst === 'zerados') P = P.filter(p => !temEstoque(p));
    else {
      P = P.filter(temEstoque);
      if (filtroEst === 'baixo') P = P.filter(p => (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo);
      else if (filtroEst !== 'todos') P = P.filter(p => p.categoria === filtroEst);
    }
    if (buscaEst) P = P.filter(p => p.nome.toLowerCase().includes(buscaEst.toLowerCase()));
    const tot = P.reduce((s, p) => s + Math.max(0, p.estoque || 0) * (p.custoMedio || 0), 0);
    const semUso = zerados.filter(p => !itemUsado(p.id));
    const cab = filtroEst === 'zerados'
      ? `<div class="small muted" style="margin:0 2px 8px">Itens que já acabaram. Eles continuam cadastrados para facilitar a próxima compra.</div>${semUso.length ? `<button class="btn sec sm" id="limpar" style="margin-bottom:10px">🧹 Apagar ${semUso.length} item(ns) que nunca foram usados</button>` : ''}`
      : `<div class="small muted" style="margin:0 2px 8px">${P.length} itens em estoque · valor estimado ${brl(tot)}</div>`;
    $('#lista').innerHTML = P.length ? `${cab}<div class="list">${P.map(p => {
      const baixo = temEstoque(p) && (p.minimo || 0) > 0 && (p.estoque || 0) <= p.minimo;
      return `<div class="row" data-prod="${p.id}"><div class="main"><div class="t">${esc(p.nome)}</div><div class="d"><span class="tag ${p.categoria === 'bebida' ? 'beb' : 'comp'}">${p.categoria === 'bebida' ? 'Bebida' : 'Componente'}</span> ${p.custoMedio ? brl(p.custoMedio) + '/' + esc(p.unidade) : 'sem custo'}</div></div>
      <div class="r"><div class="num"><b class="${(p.estoque || 0) < 0 ? 'neg' : ''}">${fmtN(p.estoque)}</b> ${esc(p.unidade)}</div>${baixo ? '<span class="tag low">acabando</span>' : (temEstoque(p) ? `<div class="d">${brl(Math.max(0, p.estoque || 0) * (p.custoMedio || 0))}</div>` : '<span class="tag low">acabou</span>')}</div></div>`;
    }).join('')}</div>` : (state.produtos.length
      ? `<div class="card empty">${filtroEst === 'baixo' ? 'Nenhum item acabando. 👍<br><span class="small">Para receber esse aviso, defina o "Avisar quando tiver" no cadastro do item.</span>' : (buscaEst ? 'Nenhum item encontrado' : `<div style="font-size:36px">📦</div><b>Nada em estoque agora</b><p class="small">Quando você <b>registra uma compra</b>, os itens aparecem aqui.${zerados.length ? `<br>${zerados.length} item(ns) acabaram: veja em <b>Acabaram</b>.` : ''}</p>`)}</div>`
      : `<div class="card empty"><div style="font-size:36px">📦</div><b>O estoque está vazio</b><p class="small">Quando você <b>registra uma compra</b>, os itens entram aqui sozinhos.<br>Também dá para cadastrar em <b>＋ Item</b>.</p></div>`);
    $$('[data-prod]', app).forEach(r => r.onclick = () => formProduto(prod(r.dataset.prod)));
    const lb = $('#limpar'); if (lb) lb.onclick = () => {
      if (!confirm('Apagar ' + semUso.length + ' item(ns) com estoque zero que nunca foram comprados nem usados?\n\n' + semUso.map(p => p.nome).join(', '))) return;
      store.batch(() => {
        semUso.forEach(p => store.remove('produtos', p.id));
        const ids = new Set(semUso.map(p => p.id));
        store.saveConfig({ ...state.config, mix: (state.config.mix || []).filter(m => !ids.has(m.produtoId)), componentes: (state.config.componentes || []).filter(c => !ids.has(c.produtoId)) });
      });
      toast(semUso.length + ' item(ns) apagados');
    };
    bindCommon();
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
      <label class="f" id="lemb">Quantos vêm em cada?<input name="porEmbalagem" inputmode="numeric" value="${inNum(p.porEmbalagem)}" placeholder="Ex.: 50 copos"><span class="hint">Pacote de 50 copos → 50. Assim dá para anotar "20 copos".</span></label></div>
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
    const tv = () => { $('#lvol', el).style.display = cat === 'bebida' ? '' : 'none'; $('#lemb', el).style.display = cat === 'bebida' ? 'none' : ''; };
    $$('#segCat button', el).forEach(b => b.onclick = () => {
      cat = b.dataset.c; $$('#segCat button', el).forEach(x => x.classList.toggle('on', x === b));
      if (novo) f.unidade.value = cat === 'bebida' ? 'garrafa' : 'un';
      tv();
    }); tv();
    if (novo && !p.nome) setTimeout(() => f.nome.focus(), 50);
    f.onsubmit = e => {
      e.preventDefault();
      const d = { nome: f.nome.value.trim(), categoria: cat, unidade: f.unidade.value, volumeMl: cat === 'bebida' ? num(f.volumeMl.value) : 0, porEmbalagem: cat === 'bebida' ? 0 : num(f.porEmbalagem.value), estoque: num(f.estoque.value), minimo: num(f.minimo.value), custoMedio: num(f.custoMedio.value) };
      if (!d.nome) return;
      let id;
      if (novo) id = store.add('produtos', { ...d, criadoEm: Date.now() }); else { id = p.id; store.update('produtos', p.id, d); }
      sh.close(); toast('Item salvo');
      if (onSaved) onSaved(id);
    };
    if (!novo) $('#del', el).onclick = () => {
      if (!confirm('Excluir "' + p.nome + '"? As compras e eventos antigos continuam com o nome registrado.')) return;
      store.batch(() => {
        store.remove('produtos', p.id);
        store.saveConfig({ ...state.config, mix: (state.config.mix || []).filter(m => m.produtoId !== p.id), componentes: (state.config.componentes || []).filter(c => c.produtoId !== p.id) });
      });
      sh.close(); toast('Item excluído');
    };
  });
}

// ---------------------------------------------------------------- editor de itens (compra / evento)
// Campo de busca: digite o nome, escolha da lista ou cadastre um item novo ali mesmo.
function itemsEditor(box, itens, mode, onChange) {
  box.innerHTML = `<div class="items"></div><button type="button" class="addrow" data-add>＋ Adicionar item</button>`;
  const wrap = $('.items', box);
  const nomeDe = it => prod(it.produtoId)?.nome || it.nome || '';
  const rowHtml = it => `
    <div class="it" data-pid="${esc(it.produtoId || '')}" data-cu="${it.custoUnit ?? ''}" data-orig="${esc(it.produtoId || '')}" data-nome="${esc(it.nome || '')}">
      <div class="ac"><input class="acin" placeholder="Qual item? (ex.: Vodka, Gelo)" value="${esc(nomeDe(it))}" autocomplete="off" enterkeyhint="next"><div class="acl" hidden></div></div>
      <div class="novo" hidden></div>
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
    if (u && !num(u.value)) { const v = p.ultimoPreco || p.custoMedio || 0; if (v) { u.value = inNum(v); s.value = inNum(r2(num(q.value) * v)); } }
    atualiza(row);
    if (!num(q.value)) setTimeout(() => q.focus(), 30);
  };
  const novoInline = (row, nome) => {
    const box2 = $('.novo', row); box2.hidden = false;
    let cat = 'bebida';
    box2.innerHTML = `<div class="small" style="margin-bottom:6px">Item novo: <b>${esc(nome)}</b></div>
      <div class="seg sm"><button type="button" data-c="bebida" class="on">🍾 Bebida</button><button type="button" data-c="componente">🧊 Componente</button></div>
      <div class="g2"><select data-n="un">${UNIDADES.map(u => `<option ${u === 'garrafa' ? 'selected' : ''}>${u}</option>`).join('')}</select>
      <input data-n="ml" inputmode="numeric" placeholder="ml de cada (ex.: 1000)"><button type="button" class="btn sm" data-n="ok">Criar</button></div>`;
    $$('[data-c]', box2).forEach(b => b.onclick = () => { cat = b.dataset.c; $$('[data-c]', box2).forEach(x => x.classList.toggle('on', x === b)); $('[data-n=un]', box2).value = cat === 'bebida' ? 'garrafa' : 'un'; $('[data-n=ml]', box2).style.visibility = cat === 'bebida' ? '' : 'hidden'; });
    $('[data-n=ok]', box2).onclick = () => {
      const id = store.add('produtos', { nome, categoria: cat, unidade: $('[data-n=un]', box2).value, volumeMl: cat === 'bebida' ? num($('[data-n=ml]', box2).value) : 0, estoque: 0, minimo: 0, custoMedio: 0, criadoEm: Date.now() });
      toast('"' + nome + '" cadastrado no estoque');
      escolher(row, id);
    };
  };
  const bind = row => {
    const inp = $('.acin', row), list = $('.acl', row);
    const mostra = () => {
      const q = inp.value.trim().toLowerCase();
      const P = [...state.produtos].sort(byNome).filter(p => !q || p.nome.toLowerCase().includes(q)).slice(0, 7);
      const exato = state.produtos.some(p => p.nome.toLowerCase() === q);
      list.innerHTML = P.map(p => `<button type="button" data-p="${p.id}"><span>${esc(p.nome)}</span><small>${p.categoria === 'bebida' ? 'Bebida' : 'Componente'} · tem ${fmtN(p.estoque)} ${esc(p.unidade)}</small></button>`).join('')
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
      u.oninput = () => { s.value = inNum(r2(num(q.value) * num(u.value))); atualiza(row); };
      s.oninput = () => { const qq = num(q.value); if (qq) u.value = inNum(r3(num(s.value) / qq)); atualiza(row); };
    } else q.oninput = () => atualiza(row);
    $('.rm', row).onclick = () => { row.remove(); if (!$('.it', wrap)) addRow({}); onChange && onChange(); };
    atualiza(row, true);
  };
  const addRow = it => { const t = document.createElement('div'); t.innerHTML = rowHtml(it); const row = t.firstElementChild; wrap.appendChild(row); bind(row); return row; };
  (itens.length ? itens : [{}]).forEach(addRow);
  $('[data-add]', box).onclick = () => { $('.acin', addRow({})).focus(); };
  return {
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
    set(novos) { wrap.innerHTML = ''; (novos.length ? novos : [{}]).forEach(addRow); onChange && onChange(); }
  };
}

// ---------------------------------------------------------------- COMPRAS
let buscaCompra = '';
function vCompras() {
  app.innerHTML = `<h2>Compras</h2>${state.compras.length ? `<input class="search" id="busca" placeholder="Buscar por local ou item…" value="${esc(buscaCompra)}">` : ''}<div id="lista"></div>
    <button class="fab" data-act="novaCompra">＋ Compra</button>`;
  const desenha = () => {
    const b = buscaCompra.toLowerCase();
    const C = state.compras.filter(c => !b || (c.local || '').toLowerCase().includes(b) || c.itens.some(i => (i.nome || '').toLowerCase().includes(b)))
      .sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.criadoEm || 0) - (a.criadoEm || 0));
    if (!C.length) { $('#lista').innerHTML = state.compras.length ? '<div class="empty">Nenhuma compra encontrada</div>' : `<div class="card empty"><div style="font-size:36px">🛒</div><b>Nenhuma compra ainda</b><p class="small">Toque em <b>＋ Compra</b> e anote o que comprou, onde e quanto pagou. Os itens entram no estoque sozinhos.</p></div>`; return; }
    const grupos = {}; C.forEach(c => (grupos[(c.data || '').slice(0, 7)] ||= []).push(c));
    $('#lista').innerHTML = Object.entries(grupos).map(([m, cs]) => `<h3 style="display:flex;justify-content:space-between"><span>${m ? fmtMes(m) : 'Sem data'}</span><span class="num">${brl(cs.reduce((s, c) => s + (c.total || 0), 0))}</span></h3>
      <div class="list">${cs.map(c => `<div class="row" data-c="${c.id}"><div class="main"><div class="t">${esc(c.local || 'Sem local')}</div><div class="d">${fmtD(c.data)} · ${esc(c.itens.map(i => i.nome).slice(0, 3).join(', '))}${c.itens.length > 3 ? '…' : ''}${c.por ? ' · por ' + esc(c.por) : ''}</div></div><div class="r"><b>${brl(c.total)}</b><div class="d">${c.itens.length} item(ns)</div></div></div>`).join('')}</div>`).join('');
    $$('[data-c]', app).forEach(r => r.onclick = () => formCompra(state.compras.find(c => c.id === r.dataset.c)));
  };
  const bu = $('#busca'); if (bu) bu.oninput = e => { buscaCompra = e.target.value; desenha(); };
  desenha(); bindCommon();
}
function formCompra(c) {
  const novo = !c; c = c || { data: hoje(), local: '', itens: [] };
  const recentes = [...new Map([...state.compras].sort((a, b) => (b.criadoEm || 0) - (a.criadoEm || 0)).filter(x => x.local).map(x => [x.local.toLowerCase(), x.local])).values()].slice(0, 6);
  openSheet(novo ? 'Nova compra' : 'Editar compra', `
    <form id="fc">
      <label class="f">Onde comprou?<input name="local" value="${esc(c.local)}" placeholder="Ex.: Atacadão, Assaí, mercado do bairro" autocomplete="off"></label>
      ${recentes.length ? `<div class="chips mini">${recentes.map(l => `<button type="button" class="chip" data-loc="${esc(l)}">${esc(l)}</button>`).join('')}</div>` : ''}
      <label class="f inline">Data da compra <input type="date" name="data" value="${esc(c.data)}" required></label>
      <h3>O que comprou</h3><div id="itens"></div>
      <label class="f" style="margin-top:12px">Observação (opcional)<input name="obs" value="${esc(c.obs)}" placeholder="Ex.: pago no Pix"></label>
      ${novo ? '' : '<button type="button" class="btn danger sm" id="del" style="margin-top:4px">Excluir compra</button>'}
      <div class="sfoot"><div><small class="muted">Total da compra</small><div id="tot" class="num"></div></div><button class="btn big">Salvar compra</button></div>
    </form>`, (el, sh) => {
    const f = $('#fc', el);
    $$('[data-loc]', el).forEach(b => b.onclick = () => { f.local.value = b.dataset.loc; $$('[data-loc]', el).forEach(x => x.classList.toggle('on', x === b)); });
    const tot = () => $('#tot', el).textContent = brl(ed.read().reduce((s, i) => s + i.qtd * i.valorUnit, 0));
    const ed = itemsEditor($('#itens', el), c.itens, 'compra', tot); tot();
    if (novo) setTimeout(() => (recentes.length ? $('.acin', el) : f.local).focus(), 80);
    f.onsubmit = e => {
      e.preventDefault();
      if (ed.semItem()) return toast('Toque no nome do item na lista (ou em "Cadastrar") para confirmar');
      const itens = ed.read(); if (!itens.length) return toast('Adicione pelo menos um item com quantidade');
      const nova = { data: f.data.value, local: f.local.value.trim(), itens, total: r2(itens.reduce((s, i) => s + i.qtd * i.valorUnit, 0)), obs: f.obs.value.trim(), criadoEm: c.criadoEm || Date.now(), por: c.por || nomeUsuario() };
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
    <div class="chips">${[['prox', 'A realizar'], ...(nPend ? [['pend', `⚠️ Completar (${nPend})`]] : []), ['real', 'Realizados'], ['todos', 'Todos']].map(([k, l]) => `<button class="chip ${filtroEv === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}</div>
    ${filtroEv === 'real' && real.length ? `<div class="grid" style="margin-bottom:12px"><div class="kpi"><div class="l">Faturado</div><div class="v">${brl(real.reduce((s, e) => s + (Number(e.preco) || 0), 0))}</div></div><div class="kpi"><div class="l">Lucro total</div><div class="v">${brl(real.reduce((s, e) => s + lucroEvento(e), 0))}</div></div></div>` : ''}
    <div class="list">${E.length ? E.map(rowEvento).join('') : '<div class="empty">Nenhum evento aqui.<br>Crie um em <b>＋ Evento</b>, use o <b>Gasto rápido</b> ou salve um orçamento.</div>'}</div>
    <button class="fab" data-act="novoEvento">＋ Evento</button>`;
  $$('[data-f]').forEach(b => b.onclick = () => { filtroEv = b.dataset.f; render(); });
  bindCommon();
}

// Gasto rápido: valor + o quê + qual evento. Se não houver evento, cria um "a completar".
// Gasto rápido = anotar O QUE saiu do estoque durante o evento e QUANTO (com unidade).
// Ex.: 500 ml de vodka, 1 L, 20 copos, 1 embalagem de copos. Sai do estoque na hora.
function unidadesDe(p) {
  if (!p) return [];
  const u = p.unidade || 'un';
  const ops = [];
  if (p.volumeMl > 0) { ops.push({ id: 'ml', nome: 'ml', fator: 1 / p.volumeMl }); ops.push({ id: 'L', nome: 'litro(s)', fator: 1000 / p.volumeMl }); }
  if (u === 'kg') ops.push({ id: 'g', nome: 'g', fator: 0.001 });
  if (u === 'L' && !(p.volumeMl > 0)) ops.push({ id: 'ml', nome: 'ml', fator: 0.001 });
  if (p.porEmbalagem > 0) ops.push({ id: 'uni', nome: 'unidade(s)', fator: 1 / p.porEmbalagem });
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
      const ops = unidadesDe(p); uni = ops[0].id;
      $('#gUni', el).innerHTML = ops.map(o => `<button type="button" class="chip ${o.id === uni ? 'on' : ''}" data-u="${o.id}">${esc(o.nome)}</button>`).join('');
      $$('[data-u]', el).forEach(b => b.onclick = () => { uni = b.dataset.u; $$('[data-u]', el).forEach(x => x.classList.toggle('on', x === b)); prev(); });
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
      ${novo ? '' : `<h3>Anotado durante o evento (gasto rápido)</h3><div id="gastos"></div>`}
      <h3>Bebidas e componentes do estoque</h3>
      <div id="itens"></div>
      <button type="button" class="btn sec sm" id="auto" style="margin-top:6px">🧮 Calcular pela regra do orçamento</button>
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
      const d = { nome: f.nome.value.trim(), cliente: f.cliente.value.trim(), data: f.data.value, local: f.local.value.trim(), convidados: num(f.convidados.value), horas: num(f.horas.value), status: f.status.value, preco: num(f.preco.value), outrosCustos: num(f.outrosCustos.value), itens: ed.read(), obs: f.obs.value.trim(), baixado: !!ev.baixado, criadoEm: ev.criadoEm || Date.now(), por: ev.por || nomeUsuario() };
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
      <span class="cv">${i === iMax || i === pares.length - 1 ? money(v).replace(/,\d\d$/, '') : ''}</span><i style="height:${Math.max(v > 0 ? 3 : 0, v / max * 100).toFixed(1)}%"></i><span class="cl">${esc(k)}</span></button>`).join('')}</div>
    <div class="small muted cap" data-cap="${id}">Toque numa coluna para ver o valor.</div>`;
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
    <h3>Compras por mês</h3>
    <div class="card">${colunas(Object.entries(meses).map(([k, v]) => [perRel > 6 ? fmtMes(k).slice(0, 3) : fmtMes(k), v]), 'cMes')}</div>
    <h3>Lucro por evento · ${nomeP}</h3>
    <div class="card">${barrasRel(evs.slice(-8).reverse().map(e => { const l = lucroEvento(e); return [(e.nome || 'Evento') + ' · ' + fmtD(e.data).slice(0, 5), l, (l < 0 ? '−' : '') + brl(Math.abs(l)) + (l < 0 ? ' (prejuízo)' : ''), l < 0]; }), 'Nenhum evento realizado no período. Marque o evento como "Realizado" para ele entrar aqui.')}</div>
    <h3>O que mais sai nos eventos</h3>
    <div class="card">${barrasRel(top.map(t => [t.nome, t.custo, fmtN(t.qtd, 1) + ' ' + t.un + ' · ' + brl(t.custo)]), 'Ainda não há itens usados em eventos (gasto rápido ou baixa no estoque).')}</div>
    <h3>Onde mais compra</h3>
    <div class="card">${barrasRel(Object.entries(loc).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, v, brl(v)]))}</div>
    <h3>Bebidas x componentes nas compras</h3>
    <div class="card">${barrasRel([['Bebidas', cat.bebida, brl(cat.bebida)], ['Componentes', cat.componente, brl(cat.componente)]].filter(x => x[1] > 0))}</div>
    <details class="card tabela"><summary>Ver em tabela</summary>
      <table class="t"><tr><th>Mês</th><th>Compras R$</th></tr>${Object.entries(meses).map(([k, v]) => `<tr><td>${fmtMes(k)}</td><td>${money(v)}</td></tr>`).join('')}</table>
      ${evs.length ? `<table class="t" style="margin-top:12px"><tr><th>Evento</th><th>Cobrado</th><th>Lucro</th></tr>${evs.map(e => `<tr><td>${esc(e.nome || 'Evento')}<div class="small muted">${fmtD(e.data)}</div></td><td>${money(e.preco)}</td><td class="${lucroEvento(e) < 0 ? 'neg' : ''}">${money(lucroEvento(e))}</td></tr>`).join('')}</table>` : ''}
    </details>`;
  $$('[data-pr]').forEach(b => b.onclick = () => { perRel = +b.dataset.pr; render(); });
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
    <div class="stp" style="margin:16px 2px 8px"><span>4</span>Resultado</div>
    <div id="out"></div>`;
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
      <div class="btns"><button class="btn" id="virarEv">Salvar como evento</button><button class="btn sec" id="share">Compartilhar o que falta</button></div>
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
    $('#share').onclick = () => {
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
// histórico inicial: Início embaixo, a aba aberta por cima (o voltar leva ao Início)
(function () {
  const h = (location.hash || '#inicio').slice(1);
  history.replaceState({ nivel: 0 }, '', '#inicio');
  tab = 'inicio';
  if (TABS.includes(h) && h !== 'inicio') { history.pushState({ nivel: 1 }, '', '#' + h); tab = h; }
})();
render();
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
