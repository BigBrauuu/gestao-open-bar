# Gestão WMix: guia de instalação

App para controlar **estoque, compras, eventos e orçamentos de open bar**.
Funciona no celular Android (instalado com ícone, como um app normal) e no PC, e todos veem os mesmos dados.

---

## O que o app faz

| Tela | Para que serve |
|---|---|
| **Início** | Atalhos (Gasto rápido, Registrar compra, Novo evento), resumo do mês, estoque agora, próximos eventos e eventos a completar |
| **Estoque** | Só o que existe em estoque. Os itens que acabaram ficam em "Acabaram", com opção de apagar os que nunca foram usados |
| **Compras** | O que foi comprado, onde, quanto e por quanto. Busca de itens com cadastro na hora; o estoque e o custo médio se atualizam sozinhos |
| **Eventos** | Cliente, convidados, valor cobrado, custos e lucro. **⚡ Gasto rápido**: anota o que saiu do estoque (ex.: 500 ml de vodka, 20 copos) e completa o resto depois |
| **Orçamento** | Em 4 passos: festa, bebidas do pacote, custos e resultado (o que precisa, o que falta comprar e quanto cobrar) |
| **📊 Relatórios** | Link no fim do Início e nas Configurações: lucro por evento, compras por mês, o que mais sai, onde mais compra |
| **⚙️ Configurações** | Tema claro/escuro, regras do orçamento, versão do app, planilhas e backup |

**Outros detalhes:**
- No topo aparece quem está logado, com uma bolinha **verde** (sincronizado) ou **vermelha com "!"** (sem internet ou com problema). Toque nela para ver o que houve.
- Cada pessoa cria a própria conta com o **código da equipe**.
- Sem internet, o app continua funcionando e envia tudo sozinho quando a conexão volta. Ele só usa internet enquanto está aberto.
- Quando sai uma versão nova do APK, o app avisa e deixa atualizar com um toque, sem bloquear o uso.

### Regra padrão do orçamento (dá para mudar em ⚙️)
- Quem bebe: 80% dos convidados
- Doses: 2 na 1ª hora + 1 por hora seguinte, por pessoa que bebe; 50 ml por dose
- Divisão das doses: Vodka 40%, Cachaça 30%, Gin 20%, Whisky 10%
- Componentes: gelo 1 kg/convidado, 3 copos/convidado, 1 água/convidado, ¼ de refrigerante 2L/convidado, limão 0,03 kg/dose, açúcar 0,01 kg/dose…

São só estimativas para começar. Com o tempo, ajuste com base no que realmente sobra ou falta nos eventos.

---

## Passo 1: Testar agora (sem configurar nada)

Do jeito que está, o app roda em **modo local**: os dados ficam guardados só no aparelho em que foi usado.
Para testar no PC, abra a pasta e dê dois cliques em `index.html`.

---

## Passo 2: Ligar o banco de dados compartilhado (Supabase)

Com isso, o celular do seu pai, o da sua madrasta, outras pessoas e o PC passam a ver e editar os mesmos dados, em tempo real. Também funciona sem internet: as alterações ficam guardadas no aparelho e são enviadas quando a conexão volta.

1. Abra o arquivo **`supabase.sql`** no Bloco de Notas e, na linha do **código da equipe**, troque `OPENBAR2026` pelo código que você quiser. Isso só vale na **primeira vez**: rodar o arquivo de novo não muda o código. Para trocar depois, rode no SQL Editor `update privado.equipe set codigo = 'NOVO' where id = 1;`. Quem já entrou continua entrando sem digitar nada. Depois, no Supabase, vá em **SQL Editor → New query**, cole o arquivo inteiro e clique em **Run**. Isso cria as tabelas e as regras de segurança, e liga a atualização em tempo real. Pode rodar de novo sem problema.
2. Em **Authentication → Sign In / Providers → Email**:
   - deixe **"Allow new users to sign up"** ligado: cada pessoa cria a própria conta no app;
   - desligue **"Confirm email"**, para a pessoa já entrar sem precisar abrir um link no e-mail.
3. Passe o **código da equipe** só para quem pode usar o app. Sem o código, a pessoa até cria a conta, mas não vê nenhum dado.
4. Vá em **Project Settings → API** (ou **Data API**) e copie:
   - **Project URL** (ex.: `https://abcdefghijkl.supabase.co`)
   - a chave **`anon` `public`** (um texto longo que começa com `eyJ`); se o painel mostrar "publishable key" (`sb_publishable_...`), ela serve também
5. Abra o arquivo **`config.js`** num editor de texto (Bloco de Notas serve) e troque
   `window.SUPABASE_CONFIG = null;`
   por:
   ```js
   window.SUPABASE_CONFIG = {
     url: "https://abcdefghijkl.supabase.co",
     anonKey: "eyJhbGciOi..."
   };
   ```
   ⚠️ Nunca use a chave **service_role** / **secret** no app.

> No plano gratuito, o Supabase **pausa projetos sem uso por 7 dias**. Se o app parar de conectar depois de um tempo parado, entre no painel e clique em *Restore project*. Com uso semanal, isso não acontece.

**Já usava o app no modo local?** Antes de trocar o `config.js`, vá em ⚙️ → *Baixar backup*. Depois de ligar o Supabase e fazer login, use ⚙️ → *Restaurar backup* para enviar tudo para a nuvem.

---

## Passo 3: Colocar o app no ar (link para abrir no celular)

Para instalar no Android, o app precisa estar num endereço `https://`. Duas opções gratuitas:

**Opção A: Netlify (mais fácil, sem instalar nada)**
1. Acesse **https://app.netlify.com/drop** e crie uma conta grátis.
2. Arraste a **pasta inteira** do app para a página. Em segundos aparece um link do tipo `https://nome-aleatorio.netlify.app`.
3. Em *Site configuration → Change site name*, dá para trocar por algo como `openbar-dopai.netlify.app`.
4. Para atualizar o app depois, é só arrastar a pasta de novo em *Deploys*.

**Opção B: GitHub Pages (repositório público)**
1. No repositório do GitHub, vá em **Settings → Pages**.
2. Em *Build and deployment*, escolha **Deploy from a branch**, branch **main**, pasta **/ (root)** e clique em **Save**.
3. Em 1 ou 2 minutos o app fica no ar em `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.
4. Cada alteração enviada ao repositório atualiza o app sozinho.

---

## Passo 4: Instalar no celular e no PC

**Android:** abra o link no **Chrome**, toque no menu **⋮ → Instalar app** (ou "Adicionar à tela inicial"). O ícone aparece junto com os outros apps e abre em tela cheia, sem barra do navegador. Toque em **Criar conta**, preencha nome, e-mail, senha e o código da equipe.

**PC (Windows):** abra o link no Chrome ou Edge e clique no ícone de instalar na barra de endereço (ou menu → *Instalar Gestão WMix*).

---

## Passo 5: Gerar o APK (app para instalar no Android)

O próprio GitHub monta o APK, de graça. A receita está em `.github/workflows/gerar-apk.yml`.

1. Envie **todos** os arquivos para o repositório, **inclusive as pastas `.github`, `android-config` e `icons`**.
   Se a pasta `.github` não subir arrastando, use **Add file → Create new file**, digite o nome `.github/workflows/gerar-apk.yml` e cole o conteúdo desse arquivo.
2. Abra a aba **Actions** do repositório. O processo **"Gerar APK"** começa sozinho e leva de 5 a 8 minutos. Se não começar, clique em **Gerar APK → Run workflow**.
3. Quando ficar ✅ verde, vá na página inicial do repositório, clique em **Releases** (coluna da direita) e baixe o **GestaoWMix.apk**.

**Instalar no celular:** abra o link de Releases no celular, baixe o `GestaoWMix.apk` e toque nele. O Android vai pedir para **permitir instalar apps desta fonte** (Chrome ou Arquivos): permita e toque em **Instalar**. O Play Protect pode avisar que o app é desconhecido; toque em **Mais detalhes → Instalar mesmo assim**.

**Atualizações:** a cada alteração enviada ao repositório, sai um APK novo em Releases. É só baixar e instalar por cima: o login e os dados continuam.

> A pasta `android-config` tem a chave que assina o APK. Ela precisa ser sempre a mesma para as atualizações instalarem por cima. Não apague.

**No PC (Windows):** em Releases, baixe o **GestaoWMix-Setup.exe** e abra. Ele instala sozinho e cria atalhos na Área de Trabalho e no Menu Iniciar. Na primeira vez, o Windows pode mostrar "O Windows protegeu o computador": clique em **Mais informações → Executar assim mesmo** (isso aparece porque o programa não tem certificado pago). As próximas versões são avisadas dentro do programa.

**Só no programa do computador:** importar e exportar planilhas do Excel, proposta em PDF para o cliente, lista de compras para imprimir, comparar preços, calendário, busca (Ctrl+K), contagem de estoque, histórico de alterações, tela cheia (F11) e zoom (Ctrl + / Ctrl − / Ctrl 0).

**Backup:** uma vez por semana o programa salva uma cópia dos dados em *Documentos › Gestão WMix › Backups*. Ficam só os 2 backups mais recentes; os antigos são apagados sozinhos. Em Configurações tem "Fazer backup agora" e "Abrir a pasta".

---

## Dicas de uso

- **Cadastro inicial:** em Início ou Estoque, toque em **Carregar itens comuns** e depois ajuste nomes e o volume em ml (usado no cálculo de doses).
- **Contagem de estoque:** se o estoque do app não bater com o real, abra o item e corrija o campo "Em estoque".
- **Depois de cada evento:** abra o evento, ajuste as quantidades que foram realmente usadas e toque em **Dar baixa no estoque**.
- **Planilhas:** em ⚙️ dá para exportar compras, estoque e eventos para abrir no Excel.
- **Backup:** em ⚙️ → *Baixar backup* de vez em quando, principalmente no modo local.

## Arquivos

| Arquivo | O que é |
|---|---|
| `index.html` | Página do app (visual) |
| `app.js` | Lógica do app |
| `config.js` | **Único arquivo que você precisa editar** (endereço e chave do Supabase, nome do app) |
| `supabase.sql` | Script para criar as tabelas no Supabase (passo 2.1) |
| `manifest.json`, `sw.js`, `icons/` | Permitem instalar o app e abrir sem internet |
| `.github/workflows/gerar-apk.yml` | Receita que o GitHub usa para gerar o APK |
| `android-config/` | Chave de assinatura e tela de abertura do APK (não apagar) |
| `desktop/` | Arquivos do programa para Windows (.exe) |
| `NOVIDADES.md` | O que mudou na versão (aparece no aviso de atualização e depois de atualizar) |
