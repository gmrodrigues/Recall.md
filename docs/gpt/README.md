# Conectar o Recall Online a uma IA

O Recall Online oferece um servidor MCP remoto com **Streamable HTTP e OAuth**.
Use a URL HTTPS do domínio onde está sua conta, seguida de `/mcp`.

```text
https://recall-online.gmrodrigues.com/mcp
```

**Acesso.** Use uma conta autorizada no Recall Online. O consentimento de leitura libera planos, cartões vencidos e progresso dessa conta. Para cadastrar material, a ferramenta `importar_material` pede uma autorização separada.

## ChatGPT web

1. Abra **Plugins**, clique em **+** e selecione **Add custom MCP server**.
2. Dê o nome **Recall Online**, informe a URL e selecione **OAuth or no authentication**. O ChatGPT consegue descobrir as ferramentas antes do login. Cada consulta ao Recall continua exigindo OAuth.
3. Se houver escolha de registro OAuth, selecione **CIMD**. Mantenha o ícone padrão e escolha **Create as a plugin** e instale o plugin pessoal.
4. Entre na sua conta do Recall e autorize o acesso quando solicitado.
5. Em uma nova conversa, digite `@`, selecione o Recall e peça para listar seus
   planos de estudo.

A instalação pessoal é suficiente para o piloto. A publicação no diretório
público é opcional. Em um workspace gerenciado, a opção depende das permissões
definidas pelo administrador. [Guia do ChatGPT](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## Codex CLI

```sh
codex mcp add recall-online --url https://recall-online.gmrodrigues.com/mcp
codex mcp login recall-online
codex mcp list
```

Autorize a conta no navegador quando solicitado e inicie uma sessão do Codex
para usar as ferramentas. [Guia MCP do Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## Claude web e desktop

1. Abra **Customize → Connectors** e inicie a adição de um conector **Custom → Web**.
2. Informe o nome **Recall Online** e a URL MCP. Revise a autenticação OAuth
   detectada e conclua a configuração.
3. Conecte sua conta e habilite o conector na conversa.

Em Team e Enterprise, o conector pode precisar ser adicionado primeiro nas
configurações da organização. [Guia de conectores do Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

## Claude Code

```sh
claude mcp add --transport http recall-online https://recall-online.gmrodrigues.com/mcp
```

Dentro do Claude Code, abra `/mcp`, selecione o Recall e autorize a conexão
quando solicitado. [Guia MCP do Claude Code](https://code.claude.com/docs/en/mcp)

## GitHub Copilot no VS Code

Abra **MCP: Add Server** na paleta de comandos. Selecione **HTTP**, informe a
URL e use `recall-online` como identificador. Escolha uma configuração pessoal
para usar a mesma conexão em vários projetos. Siga o fluxo no navegador quando
o VS Code pedir autenticação. [Guia MCP do VS Code](https://code.visualstudio.com/docs/agent-customization/mcp-servers)

## Cursor

Adicione o servidor ao `~/.cursor/mcp.json` ou ao `.cursor/mcp.json` do
projeto. Se já existir uma configuração, acrescente apenas a entrada
`recall-online` ao objeto `mcpServers`.

```json
{
  "mcpServers": {
    "recall-online": {
      "url": "https://recall-online.gmrodrigues.com/mcp"
    }
  }
}
```

Abra **Customize → MCPs** e siga a solicitação de autorização.
[Guia MCP do Cursor](https://cursor.com/docs/mcp)

## Gemini CLI

```sh
gemini mcp add recall-online https://recall-online.gmrodrigues.com/mcp --transport http --scope user
```

Dentro do Gemini CLI, use `/mcp auth recall-online` e conclua a autorização
no navegador. Este procedimento é para o Gemini CLI.
[Guia MCP do Gemini CLI](https://geminicli.com/docs/tools/mcp-server/)

## Verificar a conexão

Depois de autorizar, peça à IA para listar seus planos ou mostrar os cartões
vencidos. A integração oferece leitura e importação de material na conta autorizada. Para cadastrar uma formação, peça que o cliente use `importar_material` com o nome do plano e seus módulos. Cada módulo vira uma ficha com questões e cartões. Ao repetir um lote, mantenha o mesmo `request_id`. Se o cliente exigir um ID OAuth pré-cadastrado, obtenha-o com o
administrador do Recall. Faça a autorização pelo navegador e mantenha as
credenciais fora da conversa e dos arquivos compartilhados.

Para outro cliente MCP, procure uma opção de servidor remoto **Streamable HTTP**
com **OAuth** e use o mesmo endereço. A compatibilidade depende de como o cliente
descobre e registra o OAuth. Confirme o login e uma consulta antes de considerar
o cliente validado.


## Ferramentas para cadastrar uma formação

Todas as ferramentas de escrita pedem `study:write`. Use um `request_id`
estável e distinto para cada operação. Guarde os IDs devolvidos pelas fichas.

| Ferramenta | Operação |
| --- | --- |
| `criar_plano` | Cria o plano pelo nome, com descrição e carga horária opcionais. |
| `criar_deck` | Cria o deck pelo nome. Plano e deck usam o mesmo catálogo. |
| `criar_material` | Cria uma ficha com descrição, fontes e páginas de leitura. |
| `criar_cartoes_em_lote` | Acrescenta cartões de frente e verso a uma ficha. |
| `criar_questoes_em_lote` | Acrescenta questões objetivas e discursivas a uma ficha. Use índice a partir de zero para a alternativa correta. |
| `atualizar_plano` | Atualiza a descrição ou a carga horária pelo nome atual do plano. |
| `importar_material` | Reúne a criação de várias fichas e seus conteúdos em uma única transação. |

URLs HTTP e HTTPS em texto, descrição, fontes e anexos aparecem como links de
leitura. Para controlar o rótulo e o tipo do recurso na importação, use
`material[].sections[].links` com `url`, `label` e, quando necessário, `type`.

### Organizar cursos por tema

Um plano reúne capítulos. Cada capítulo agrupa fichas de estudo em uma ordem
explícita. As fichas contêm material, questões e cartões de memorização.
Use `importar_material` com `chapters: [{ "title": "Tema", "modules": [...] }]`.
Cada entrada em `modules` é uma ficha dentro do capítulo.

Para um plano já criado, use `listar_capitulos` para ver capítulos e fichas
avulsas. Use `organizar_capitulo` com `plan`, `title`, `unit_ids` em ordem de
estudo e `request_id`. Para acrescentar fichas a um capítulo existente, informe
também seu `chapter_id`.
