# Configurar um ambiente Recall Online na Cloudflare

Cada domínio tem seu próprio Worker, banco D1, segredo de sessão e GitHub
Environment. Os usuários, materiais, convites e autorizações OAuth são
registrados no banco do próprio domínio. Um ambiente novo começa vazio.

## 1. Preparar o domínio e o D1

1. Confirme que a zona do domínio está ativa na conta Cloudflare em que o Worker
   será publicado. Use um hostname livre para o Custom Domain do Worker.
2. Entre com `npx wrangler login` e crie o banco com
   `npx wrangler d1 create NOME_DO_BANCO`. Guarde o UUID retornado.
3. Em [environments.json](environments.json), adicione o domínio, um nome de
   Worker exclusivo, o nome do banco e o remetente. Para um remetente próprio,
   primeiro configure o domínio de envio no Cloudflare Email Service. Um
   remetente já autorizado na mesma conta também pode ser reutilizado.
4. Adicione o domínio à matriz do [workflow Recall Online](../.github/workflows/recall-online.yml).
   Use um banco diferente para cada domínio.

## 2. Configurar o GitHub Environment

Em **Settings → Environments**, crie um ambiente com o nome exato do hostname.
Se configurar uma política de branches, permita a branch `recall-online`.

| Tipo | Nome | Valor |
| --- | --- | --- |
| Variável | `CLOUDFLARE_ACCOUNT_ID` | Conta que contém a zona, o Worker e o banco |
| Variável | `RECALL_D1_DATABASE_ID` | UUID do D1 criado para esse domínio |
| Variável | `MASTER_LOGIN` | E-mail da conta administradora |
| Secret | `CLOUDFLARE_API_TOKEN` | Token de deploy com acesso à conta e à zona |

### Criar o token na Cloudflare

1. Abra **My Profile → API Tokens → Create Token** e selecione **Custom
   Token**. Use um nome identificável, como `recall-deploy-app.recall-md.com`.
2. Conceda as permissões abaixo. Selecione a conta que hospeda o Worker
   e o D1 e restrinja as permissões de zona à zona do domínio.
3. Revise as permissões, crie o token e copie o valor mostrado pela
   Cloudflare para cadastrá-lo no GitHub.

| Escopo | Permissão | Uso no workflow |
| --- | --- | --- |
| Conta | **Workers Editor** no produto Workers | Publicar novas versões do Worker provisionado |
| Conta | **D1 Write** | Consultar o estado das migrações e aplicar as pendentes |
| Zona | **Workers Routes Write** | Configurar ou atualizar a rota do domínio |
| Zona | **Zone Read** | Permitir ao Wrangler localizar a zona |

O primeiro Worker pode ser criado com uma sessão local do Wrangler que tenha
acesso para provisioná-lo. O papel **Workers Editor** é para deploys de um
Worker existente. Para este workflow, use o escopo do produto Workers na conta.
[Permissões de Workers e Custom Domains](https://developers.cloudflare.com/workers/authorization/workers/)

### Salvar o token no GitHub

No repositório **Recall.md**, abra **Settings → Environments → app.recall-md.com
→ Environment secrets → Add secret**. Use o nome `CLOUDFLARE_API_TOKEN`, cole o
valor do token em **Value** e salve. Para outro domínio, selecione o ambiente
com o hostname correspondente.

Também é possível cadastrar o valor pelo GitHub CLI em um terminal interativo.
Cole o token quando o `gh` solicitar:

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo gmrodrigues/Recall.md --env app.recall-md.com
```

Guarde o token apenas como secret do ambiente. Para validar a configuração,
reexecute o job desse domínio no GitHub Actions e confira a etapa de deploy e
a etapa de verificação direta da revisão e do D1.

## 3. Publicar e configurar login

O workflow executa os testes, gera a configuração do domínio, aplica as
migrações, publica o Worker e consulta a Cloudflare para conferir a versão ativa,
o vínculo do Worker com o D1 e uma consulta real nesse banco. Para fazer
o primeiro deploy com a sessão local do Wrangler, execute a partir da raiz do
repositório, em um terminal com `RECALL_D1_DATABASE_ID` e `MASTER_LOGIN`
configurados para o destino:

```bash
npm ci --ignore-scripts
npm run build
node online/stage-assets.mjs
GITHUB_SHA="$(git rev-parse HEAD)" node online/configure-deploy.mjs app.exemplo.com
npx --no-install wrangler d1 migrations apply DB --remote --config online/wrangler.deploy.json
npx --no-install wrangler deploy --config online/wrangler.deploy.json
node online/verify-deploy.mjs
openssl rand -hex 32 | npx --no-install wrangler secret put LOGIN_JWT_SECRET --config online/wrangler.deploy.json
rm online/wrangler.deploy.json
```

A linha que gera o segredo é para o provisionamento inicial. Repeti-la troca
a chave de sessão e desconecta usuários. Cada Worker deve ter uma chave
própria. O arquivo gerado pelo script fica fora do Git.

## 4. Verificar

- A etapa **Verify deployed revision and D1 directly** deve mostrar o commit ativo
  no Worker e confirmar a consulta ao D1.
- Abra `/login`, solicite o link para uma conta autorizada e confirme a entrada.
- Verifique que o remetente consegue alcançar as contas que usarão o ambiente.
- Se houver integração MCP, configure o cliente com `https://app.exemplo.com/mcp`
  e autorize a conta desse ambiente. Os metadados OAuth usam o domínio novo.

Para `app.recall-md.com`, os nomes do Worker e do D1 são `recall-md-app`.
O piloto e o novo domínio usam o mesmo remetente de login já autorizado,
com links que voltam ao domínio que iniciou a solicitação.
