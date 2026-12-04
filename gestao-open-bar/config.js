// =====================================================================
//  CONFIGURAÇÃO DO APP
// =====================================================================
//  Enquanto SUPABASE_CONFIG for null, o app funciona em "modo local":
//  os dados ficam só no aparelho/navegador onde foi usado.
//
//  Para sincronizar entre o celular do seu pai, da sua madrasta e o PC,
//  configure o projeto no Supabase (veja o LEIAME.md, passo 2) e cole
//  aqui a "Project URL" e a chave "anon public", assim:
//
//  window.SUPABASE_CONFIG = {
//    url: "https://abcdefghijkl.supabase.co",
//    anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...."
//  };
//
//  (A chave "anon public" pode ficar no app: quem protege os dados são
//   o login e as regras criadas pelo supabase.sql. NUNCA coloque aqui a
//   chave "service_role".)
// =====================================================================

window.SUPABASE_CONFIG = {
  url: "https://jjzmitavxqlqzxuknsem.supabase.co",
  anonKey: "sb_publishable_oKm7WcNTgnK5NepLwfxSFw_wbw8I_aN"
};

// Nome que aparece no topo do app
window.APP_NOME = "Gestão WMix";

// Onde o app procura atualizações (repositório do GitHub com os APKs em Releases)
window.ATUALIZACAO_REPO = "BigBrauuu/gestao-open-bar";

// Contato que aparece quando a sincronização dá problema (ex.: "Bryan – (27) 99999-9999")
window.SUPORTE_CONTATO = "";
