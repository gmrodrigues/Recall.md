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

O token do GitHub Actions precisa conseguir implantar Workers na conta, aplicar
migrações no D1 e gerenciar a rota do Worker na zona de destino. Restrinja o
token à conta e à zona que o ambiente usa. Guarde o token somente como secret.

## 3. Publicar e configurar login

O workflow executa os testes, gera a configuração do domínio, aplica as
migrações, publica o Worker e confere o commit e o D1 em `/health`. Para fazer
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
openssl rand -hex 32 | npx --no-install wrangler secret put LOGIN_JWT_SECRET --config online/wrangler.deploy.json
rm online/wrangler.deploy.json
```

A linha que gera o segredo é para o provisionamento inicial. Repeti-la troca
a chave de sessão e desconecta usuários. Cada Worker deve ter uma chave
própria. O arquivo gerado pelo script fica fora do Git.

## 4. Verificar

- `https://app.exemplo.com/health` deve mostrar o SHA publicado e `"d1":"ok"`.
- Abra `/login`, solicite o link para uma conta autorizada e confirme a entrada.
- Verifique que o remetente consegue alcançar as contas que usarão o ambiente.
- Se houver integração MCP, configure o cliente com `https://app.exemplo.com/mcp`
  e autorize a conta desse ambiente. Os metadados OAuth usam o domínio novo.

Para `app.recall-md.com`, os nomes do Worker e do D1 são `recall-md-app`.
O piloto e o novo domínio usam o mesmo remetente de login já autorizado,
com links que voltam ao domínio que iniciou a solicitação.
