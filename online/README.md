# Recall Online pilot

Pushes to `recall-online` deploy to the GitHub Actions Environment
`recall-online.gmrodrigues.com`.

Provision a D1 database named `recall-online-pilot` in the Cloudflare account
that owns the hostname's zone. Set the Environment variables
`CLOUDFLARE_ACCOUNT_ID` and `RECALL_D1_DATABASE_ID`, and its secret
`CLOUDFLARE_API_TOKEN`. Scope the token to the target account and zone with
permissions for Worker deployment, the Custom Domain, and D1 migrations.

Run `bash online/smoke.sh` after installing dependencies to verify the local
Worker with an isolated D1 database. In production, `GET /health` returns
the deployed Git SHA and confirms that D1 contains the synthetic marker.

If a subsequent deployment fails its remote check, use Wrangler rollback
with the last healthy Worker version ID. Keep the existing D1 database and
rerun the HTTPS health check against the restored SHA. For an initial
deployment failure, correct the cause and rerun the workflow.

## Login

Set the Environment variable `MASTER_LOGIN` to the administrator's email.
Set `LOGIN_JWT_SECRET` as a Worker secret using a fresh random value of at least
32 bytes. Onboard `recall-online.gmrodrigues.com` for Cloudflare Email Sending so the
`EMAIL` binding can send from `login@recall-online.gmrodrigues.com`. Delivery to
arbitrary recipients requires Workers Paid.

Sign-in links expire after 15 minutes and are single-use. The session cookie
expires after seven days. The daily approval reminder runs at 12:00 UTC
(09:00 in São Paulo) and sends only when accounts are pending.

When adding study items, derive their owner from the verified session and
scope both collection queries and individual lookups or mutations to that
owner. The master role grants access to the approval queue.

## Study data

The authenticated account owns its D1 workspace. The workspace stores
study units, plans, material, quiz attempts and assessments, flashcard
reviews, reading progress, notes and their images, study sessions, and
schedules. The master can approve accounts and has a separate study workspace.
Workspace mutations commit in a D1 batch guarded by the workspace revision.
Conflicting writes return HTTP 409 so the client can reopen the affected item.

Desktop exchange and mirroring are separate from the online workspace.
Local Backlog.md files are available through the desktop installation.

## Tutoria

Em **Tutoria**, qualquer conta autorizada pode gerar um link para convidar
alguém a ser seu tutor ou seu pupilo. O link independe de e-mail e vale por sete
dias. A primeira outra conta autorizada que aceitar assume o papel indicado e
consome o link. Qualquer participante pode encerrar o vínculo.

O tutor acompanha o quadro do pupilo, com páginas vistas, links concluídos,
tentativas, revisões e sessões. Pode propor novas fichas e edições. O pupilo
aprova ou recusa cada proposta. A aprovação de uma edição exige que a ficha
ainda esteja na versão usada na proposta e preserva sua coluna no quadro.

O MCP oferece `listar_pupilos` e `progresso_pupilo` com o escopo
`tutoring:read`, e `propor_conteudo_pupilo` com `tutoring:write`. Autorize
esses escopos no cliente MCP para usar as novas ferramentas. A consulta retorna
o ID do vínculo e, para cada ficha, seu ID e versão. Use esses valores para
propor uma edição e gere um UUID único para cada proposta.

Use **Abrir espaço do pupilo** para navegar pela interface do Recall com o
quadro, materiais, cartões, histórico, cronogramas e sessões do pupilo. O
cabeçalho identifica a conta acompanhada. Use os editores de conteúdo da
interface para enviar propostas. Estados do quadro, progresso e agenda
continuam sob controle do pupilo.

Guia de provisionamento por domínio: [Configurar um novo ambiente](NEW-ENVIRONMENT.md).
