# NexHost

Central local para cadastrar e gerenciar servidores dedicados de jogos pelo Discord. A aplicação foi iniciada para Windows, com cadastro local, núcleo independente do Discord e adaptadores por jogo.

## Estado atual

Primeiro marco implementado em desenvolvimento. Já há cadastro local em SQLite, validação de caminhos, lançamento genérico, consulta TCP opcional, cliente Source RCON para Project Zomboid, comandos Discord, painel persistente, auditoria e métricas básicas do host.

O processo real de Project Zomboid não foi iniciado nem alterado. Build Steam local observado: `26486687`; os scripts locais chamam Java diretamente. As configurações `NovoMundo.ini` e `servertest.ini` contêm `RCONPort=27015`, mas não têm senha RCON configurada. Sem credenciais Discord, integração real ainda não foi testada.

O NexHost agora persiste PID e identidade da configuração dos processos que inicia, e tenta reassociá-los após reiniciar. Ainda faltam controle confiável de árvores de processos Windows, desligamento por inatividade, configuração de manutenção pelo Discord, lista real de jogadores no painel e leitura de CPU/RAM por servidor. O adaptador PZ só habilita RCON quando a instância tem porta e nome de variável de senha, e o processo recebe resposta RCON válida.

## Tecnologias e requisitos

- Windows 10/11 x64.
- Node.js 24 LTS (`>=24.16`), instalado na máquina como v24.16.0.
- TypeScript strict, Discord.js v14, SQLite via `better-sqlite3`, Zod, Pino, ESLint, Prettier e Vitest.
- Git.

Dependências instaladas localmente em `node_modules`. Cache npm ignorado em `.tooling/npm-cache`. `npm audit` retornou zero vulnerabilidades após a instalação atual.

## Instalação e primeira execução

```powershell
Copy-Item .env.example .env
notepad .env
npm.cmd install
npm.cmd run setup
npm.cmd run build
```

No PowerShell, use `npm.cmd` quando a política bloquear `npm.ps1`. O banco e backups ficam em `data/`, ignorados pelo Git.

Para abrir o NexHost estável pela bandeja, use `Abrir NexHost.cmd` na raiz. Esse launcher só inicia em um checkout limpo da branch `main`; ele fixa a configuração do `.env` estável e compila novamente a fonte da `main` quando o controlador não está rodando. Se já houver um controlador ativo, o launcher confere o commit e o hash do build antes de abrir o painel. Em outra branch ou com código local alterado, ele bloqueia a inicialização. Para desenvolver e testar a branch atual com atualização automática, use `Abrir NexHost Development.cmd`.

## Configuração do Discord

1. No Discord Developer Portal, crie uma aplicação e um bot. Guarde o token em `.env` como `DISCORD_TOKEN`; nunca o inclua no código, banco, log ou Git.
2. Copie o ID da aplicação para `DISCORD_APPLICATION_ID` e o ID do servidor Discord autorizado para `DISCORD_GUILD_ID`.
3. Convide com os escopos `bot` e `applications.commands`. Conceda somente acesso ao canal de texto do painel e uso de comandos: ver canal, enviar mensagens, incorporar links e ler o histórico para recuperar a mensagem existente. Não conceda Administrator.
4. Configure `DISCORD_STATUS_CHANNEL_ID`, `DISCORD_PLAYER_ROLE_IDS`, `DISCORD_MANAGER_ROLE_IDS` e `DISCORD_ADMIN_USER_IDS`. IDs múltiplos são separados por vírgula.
5. Registre os comandos de guild com `npm.cmd run discord:register` e inicie com `npm.cmd start`.

O bot usa Gateway com a intenção `Guilds`; não precisa de API pública, encaminhamento de portas do roteador nem intenções privilegiadas. Sem token, build e testes continuam funcionando.

## Painel administrativo local

O painel compartilha o banco SQLite e o processo do NexHost. Por padr?o, ele escuta somente em `127.0.0.1:3210`; n?o exponha essa porta na rede. O acesso exige token local, cookie HTTP-only, verifica??o de origem e prote??o CSRF. O token em texto puro aparece uma ?nica vez durante `setup` ou no primeiro in?cio; salve-o antes de fechar o terminal.

```powershell
npm.cmd run setup
npm.cmd run build
npm.cmd start
```

Abra `http://127.0.0.1:3210` no mesmo computador e entre com o token. Para trocar um token esquecido, pare o NexHost e rode `npm.cmd run web:token`; isso invalida sessões existentes. Para desenvolvimento, `Abrir NexHost Development.cmd` (ou `npm.cmd run dev`) usa `.env.development`, `data-development` e a API em `127.0.0.1:3211`; a interface HMR do Vite fica em `http://127.0.0.1:5173`. Alterações web atualizam no navegador sem reiniciar o NexHost; mudanças no backend TypeScript compilam e reiniciam somente a API. Essa reinicialização invalida a sessão web, então talvez seja necessário entrar novamente.

O painel administra cadastros, diretórios autorizados, manutenção, consulta de jogadores, auditoria e estado do Discord. Os cadastros são compartilhados com CLI e bot; valores secretos não são devolvidos à interface.

`WEB_ADMIN_ENABLED=false` desativa o painel. `WEB_ADMIN_PORT` muda a porta local (1024?65535; padr?o 3210). Fa?a `npm.cmd run setup` antes de registrar o aplicativo no Agendador do Windows, para criar e guardar o token em um terminal vis?vel.

## Perfis de mundo e backups

Enquanto um backup ou uma restauração está ativo, o painel atualiza o progresso a cada cinco segundos e bloqueia o início do servidor. No Discord, pedidos concorrentes de backup/restauração e tentativas de início recebem o progresso privado da operação ativa, atualizado ao vivo. A tentativa bloqueada não é enfileirada; é preciso tentar novamente quando a operação terminar. O painel e o Discord mostram etapa, percentual, arquivos, tempo decorrido e uma estimativa aproximada de tempo restante quando há pelo menos 30 segundos e 5% de progresso.

Um cadastro pode conter até 16 perfis de mundo. Cada perfil armazena um nome, o launcher, a pasta de trabalho e o caminho exato do save. Cadastros antigos são migrados para um perfil padrão sem alterar os arquivos ou saves existentes. Se houver mais de um perfil, escolha o mundo no painel web ou no comando `/start`; o NexHost guarda o perfil ativo junto da sessão para retomar a identificação após reiniciar.

Gerentes e administradores podem criar uma cópia local pelo comando Discord `/backup` ou pelo botão **Gerenciar backups** na página de servidores. A janela mostra o progresso e lista as cópias agrupadas por mundo, independentemente do mundo selecionado para iniciar. O servidor precisa estar confirmado como offline e sem processo gerenciado. O NexHost arquiva somente a pasta de save em `DATA_DIR/backups/servers/<servidor>/<perfil>`. Para cada mundo, a página permite configurar de 2 a 50 cópias e intervalo de 0 a 168 horas; o padrão permanece em 2 cópias e 6 horas, e intervalo 0 desativa a espera. Reduzir o limite não remove arquivos na hora: a retenção é aplicada depois de uma nova cópia validada. **Liberar backup imediato** concede uma única exceção ao intervalo; ela só é consumida se a cópia terminar com sucesso. O Discord atualiza a resposta privada durante a operação e `/backups` lista as cópias disponíveis. Os arquivos e caminhos locais não são enviados ao Discord nem expostos no painel.

O botão **Restaurar** do painel e o comando Discord `/restore` oferecem a recuperação das cópias listadas. A restauração só é aceita com o servidor confirmado offline e valida integridade e caminhos do arquivo. No painel, a opção de criar uma cópia de segurança do save atual vem marcada; no Discord, escolha entre restaurar com ou sem essa cópia. Sem ela, uma restauração concluída não poderá ser desfeita sem outro backup. Em falha na instalação, o NexHost tenta recolocar o save anterior e mantém a pasta de recuperação se não conseguir. Durante a restauração, a cópia escolhida e a cópia de segurança recém-criada ficam protegidas da retenção.

Os backups podem receber um nome personalizado ao serem criados no painel ou pelo comando `/backup`; depois, podem ser renomeados no painel ou com `/backup-rename`. O nome fica nos metadados do banco: renomear não altera o ZIP, seu caminho nem seu hash. Backups existentes sem nome personalizado continuam identificados pelo mundo e pela data.

O painel de backups e o comando `/backups` também mostram, por mundo, a última cópia restaurada e quando ela foi criada e aplicada. Esse registro identifica a origem conhecida do save; o mundo pode ter mudado depois que o servidor voltou a rodar. A origem permanece visível mesmo se o arquivo for removido pela retenção.

Backups também podem ser fixados na janela **Gerenciar backups** ou com `/backup-pin`. Um backup fixado fica fora do limite de retenção e não pode ser excluído manualmente enquanto estiver fixado. Ao liberar a fixação, ele volta a participar da retenção normal.

Na página **Notificações**, administradores podem registrar lembretes de configuração para um servidor inteiro ou para um mundo específico. O NexHost apresenta os lembretes antes da inicialização e depois de um desligamento confirmado, tanto na web quanto na resposta do Discord; eles não bloqueiam o servidor e permanecem pendentes até serem marcados como concluídos.

Cada perfil precisa ter `saveDirectory` configurado para permitir backup. O caminho deve estar dentro de `ALLOWED_SERVER_ROOTS`; links simbólicos e saves vazios são recusados. O NexHost não inicia, para ou altera o servidor para criar o backup.

## Variáveis de ambiente

| Variável                            | Uso                                                                                                        |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `DISCORD_TOKEN`                     | Token secreto do bot.                                                                                      |
| `DISCORD_APPLICATION_ID`            | ID da aplicação usado para registrar comandos.                                                             |
| `DISCORD_GUILD_ID`                  | Único servidor Discord autorizado.                                                                         |
| `DISCORD_STATUS_CHANNEL_ID`         | Canal de texto para o painel persistente.                                                                  |
| `DISCORD_PLAYER_ROLE_IDS`           | Cargos que podem solicitar inicialização.                                                                  |
| `DISCORD_MANAGER_ROLE_IDS`          | Cargos administrativos para parar/reiniciar e comandos `/admin`.                                           |
| `DISCORD_ADMIN_USER_IDS`            | IDs de usuários administradores.                                                                           |
| `ALLOWED_SERVER_ROOTS`              | Raízes locais permitidas, separadas por `;` no Windows.                                                    |
| `DATA_DIR`                          | Diretório de banco, PID, backups e logs.                                                                   |
| `HOST_MIN_FREE_MEMORY_MB`           | RAM mínima que deve continuar livre depois das reservas de inicialização e da estimativa do novo servidor. |
| `HOST_MAX_SERVERS`                  | Limite de instâncias ativas/inicializando, de 1 a 24.                                                      |
| `HOST_MIN_FREE_DISK_GB`             | Espaço livre mínimo no volume onde está o diretório de dados.                                              |
| `PANEL_UPDATE_SECONDS`              | Intervalo do painel, de 15 a 3600 segundos; padrão 60.                                                     |
| Variável RCON escolhida no cadastro | Senha RCON da instância PZ. Só o nome da variável fica no SQLite.                                          |

O `.env` está ignorado pelo Git. Não passe a senha RCON pelo Discord. No cadastro local, informe o nome da variável (por exemplo `PZ_NOVO_MUNDO_RCON_PASSWORD`) e coloque o valor secreto somente no `.env`.

## Portas e verificação de início

`gamePort` e `gameProtocol` descrevem o endpoint de conexão dos jogadores (TCP ou UDP). `monitoringPort` é uma porta TCP opcional para sondar o serviço depois de confirmar o processo gerenciado. `rconPort` é somente a porta administrativa RCON TCP; ela nunca é exibida como endereço de jogadores.

Na migração do banco, o antigo campo `port` é copiado para `gamePort`; cadastros PZ recebem protocolo UDP e os demais TCP. Para preservar a sonda existente, cadastros genéricos também recebem o antigo valor em `monitoringPort`; os dois campos podem ser ajustados separadamente. Cadastros, histórico e arquivos existentes não são apagados. A migração é versionada e ocorre quando o NexHost abre o banco.

Antes de iniciar, o NexHost identifica processos pelas configurações cadastradas, verifica conflitos entre portas e tenta reservar localmente cada endpoint TCP/UDP configurado. Uma porta UDP ocupada bloqueia o início, mas não significa que o jogo esteja pronto. PZ usa uma resposta RCON autenticada para confirmar disponibilidade administrativa quando RCON está configurado. Adaptadores sem sonda específica ficam `RUNNING` enquanto o processo gerenciado existe; não são apresentados como `ONLINE` sem confirmação.

A avaliação de memória mostra RAM livre, memória estimada para a inicialização, reservas de outras inicializações e o mínimo que deve permanecer livre. O início é bloqueado quando o cálculo (`livre - reservas - estimativa`) fica abaixo desse mínimo, quando há conflito de porta, processo correspondente ou quando não é possível verificar processos/recursos com segurança.

## Processo do jogo separado do bot

Project Zomboid e Enshrouded iniciados manualmente antes do NexHost podem ser adotados quando um único processo corresponde exatamente ao executável e à configuração cadastrada e a verificação específica do adaptador confirma disponibilidade (RCON autenticado para PZ; Steam A2S para Enshrouded). A adoção cria a sessão gerenciada persistente. Processos ambíguos ou sem confirmação confiável continuam bloqueados. Verificações de memória e portas impedem novas inicializações; não impedem assumir um processo já identificado e validado.

Processos que não dependem de um canal stdin do NexHost são iniciados destacados no Windows. Fechar ou reiniciar o bot/painel não envia `save`, `quit` nem encerra esses processos. O NexHost grava PID e hash da configuração no SQLite; na próxima inicialização, reassocia somente após validar PID, comando e configuração. Se a identificação for ambígua ou indisponível, mantém o bloqueio contra inicialização duplicada.

Project Zomboid com RCON configurado pode ser desligado após a reassociação; o adaptador envia `save` e `quit` e aguarda o processo terminar. Servidores genéricos que dependem de `shutdownInput` permanecem ligados ao processo do NexHost para preservar esse canal de encerramento. A saída padrão de processos destacados não é capturada pelo bot; consulte os logs próprios do jogo.

## Cadastrar um servidor

Defina `ALLOWED_SERVER_ROOTS` para a pasta espec?fica do servidor e execute `npm.cmd run server:add`. O assistente valida cada campo, mant?m os outros valores quando voc? corrige um erro, permite voltar pelo menu de revis?o e mostra um resumo antes de gravar. Caminhos podem ser digitados com ou sem aspas. O diret?rio de trabalho ? sugerido pela pasta do execut?vel e pode ser alterado. Use Ctrl+C ou escolha cancelar para sair sem salvar.

Argumentos são JSON arrays, por exemplo `[]` ou `["-Xmx4G"]`. Referências de ambiente são um objeto JSON que mapeia o nome entregue ao jogo para uma variável já definida localmente. O valor real não é guardado no SQLite. Scripts `.bat`, `.cmd` e `.ps1` não recebem argumentos externos. O bot Discord nunca recebe caminhos, argumentos ou comandos de terminal.

Comandos locais:

```powershell
npm.cmd run server:list
npm.cmd run server:add
npm.cmd run server:edit -- pz-novo-mundo
npm.cmd run server:import -- .\servidores.json
npm.cmd run server:export -- .\servidores.json
npm.cmd run server:remove -- pz-novo-mundo
npm.cmd run db:migrate
npm.cmd run db:backup

A edi??o exige o servidor offline e preserva o ID para manter as refer?ncias do banco. A importa??o valida todos os itens e grava o lote em uma transa??o. A exporta??o usa uma allowlist e omite campos RCON sens?veis; sobrescrever um arquivo exige confirma??o.
```

## Project Zomboid

O cadastro usa o adaptador `project-zomboid`. Com RCON ausente, o app pode iniciar um script cadastrado e distinguir processo ativo (`RUNNING`) de jogo confirmado (`ONLINE`). A consulta de jogadores, encerramento seguro, reinício e inatividade dependem de RCON autenticado. Falha de RCON nunca vira lista vazia de jogadores.

Para habilitar RCON mais tarde, cada instância precisa de senha forte e exclusiva e de uma porta RCON exclusiva. Nas configurações observadas, `RCONPort=27015` já aparece nas duas instâncias e `RCONPassword` está ausente. Antes de habilitar, escolha portas sem conflito e configure a senha no `.ini` correspondente. RCON deve permanecer local; não abra a porta no roteador. O NexHost usa loopback para conectar. Nenhum arquivo `.ini`, mundo, mod ou save foi alterado nesta etapa.

As operações RCON implementadas usam `players`, `save` e `quit`. A lista só é considerada válida quando a resposta contém contagem reconhecível. Foram verificados em fixture local, não contra o servidor instalado. Consulte a ajuda do servidor após autorizar a configuração e antes de usar com o mundo real.

## Consulta de jogadores

Na web, use o botão de jogadores no cartão do servidor para consultar quantidade e nomes. No Discord, use `/players` ou selecione o servidor no painel persistente e escolha **Jogadores**. O Project Zomboid exige RCON autenticado configurado. Enshrouded obtém a quantidade via Steam A2S_PLAYER na porta UDP do jogo e complementa os nomes vazios com os eventos de jogadores do log ativo do servidor. Adaptadores sem suporte, falhas de consulta e lista vazia são apresentados separadamente; uma falha nunca aparece como zero jogadores. A consulta é sob demanda.

## Comandos Discord disponíveis

- `/servers`, `/status`, `/players`, `/connect`, `/uptime`, `/host`
- `/start`, `/stop`, `/restart` (stop/restart só funcionam com adaptador e processo gerenciado compatíveis)

Ao iniciar pelo Discord, o NexHost confirma primeiro que recebeu a solicitação. Quando o adaptador identificar `ONLINE`, o bot atualiza a resposta privada; se a interação já tiver expirado, envia uma DM ao solicitante. Se o processo estiver `RUNNING` sem confirmação de disponibilidade, o bot informa que ainda está verificando e continua acompanhando. Após reiniciar, solicitações pendentes são reconciliadas com o estado local e podem receber atualização por DM. Nenhuma notificação de inicialização é enviada a canais públicos.

- `/admin painel`, `/admin servidores`

O painel salva ID de canal e mensagem no SQLite e edita a mensagem existente. Se ela for removida, o bot cria outra. Ele atualiza CPU/RAM/disco do host, estados, conexão e RAM estimada; não inventa lista de jogadores.

## Execução no Windows

Para iniciar com dois cliques, abra **`Abrir NexHost.cmd`** na pasta do projeto. O launcher usa o Windows PowerShell e WinForms já incluídos no Windows para manter o ícone NexHost na área de notificação, sem compilar ou executar um auxiliar .NET. Ele recompila quando detecta fontes mais recentes que os arquivos de saída; se o controlador já estiver ativo, é necessário encerrá-lo pela bandeja e abri-lo novamente para carregar o build atualizado. Pelo menu da bandeja, você pode abrir o painel, desligar o controlador com confirmação (os servidores de jogos continuam ativos) ou sair da bandeja sem encerrar o NexHost. Requer Node.js 24 LTS e a configuração inicial (`npm.cmd run setup`). Os logs ficam separados por componente em `<DATA_DIR>/logs/` (por padrão, `data/logs/`); diagnósticos de cada servidor ficam em `<DATA_DIR>/logs/servers/<id-do-servidor>/nexhost/`.

```powershell
npm.cmd run dev
npm.cmd start
npm.cmd run status:windows
npm.cmd run start:windows
npm.cmd run stop:windows
npm.cmd run restart:windows
```

Os scripts start/stop controlam só o bot, nunca os processos dos jogos. `task:install` mostra a configuração proposta e exige que você digite `CREATE NEXHOST TASK` antes de registrar uma tarefa permanente. Ela inicia no boot, usa o executável Node absoluto e uma conta limitada que deve ser a mesma conta com acesso aos diretórios dos servidores. `task:remove` também pede confirmação. O instalador não foi executado nesta tarefa; nenhuma política, energia ou tarefa do Windows foi alterada.

O computador precisa permanecer ligado, conectado à internet e fora de suspensão/hibernação para o bot responder. Nenhuma configuração de energia foi alterada.

## Desenvolvimento e validação

```powershell
npm.cmd run build
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run format:check
npm.cmd test
npm.cmd audit
```

Os testes usam SQLite em memória, RCON fictício e um `.cmd` fixture que termina sozinho. Eles não iniciam nem encerram o Project Zomboid real.

## Estrutura

```text
src/
  adapters/       adaptador genérico, Project Zomboid e Source RCON
  db/             schema versionado, repositório, backup
  discord/        Gateway, comandos e painel persistente
  domain/         validação e máquina de estados
  host/           recursos do computador
  security/       validação de caminhos
  services/       cadastro e ciclo de processos
tests/            regras, SQLite, RCON simulado e processo fictício
scripts/          controle do bot e integração opcional com Agendador
```

## Roadmap

Consulte [ROADMAP.md](ROADMAP.md). Repositório remoto: [NexHub](https://github.com/TheMarshall007/NexHub). Descrição: `Local-first dedicated game server manager with Discord control.`

# Enshrouded Dedicated Server

O adaptador `enshrouded` inicia `enshrouded_server.exe` no diretório configurado, usa `queryPort` como porta UDP dos jogadores e importa do `enshrouded_server.json` somente `name`, `queryPort`, `slotCount`, `saveDirectory` e `logDirectory`. `userGroups` e quaisquer senhas não são lidos para o cadastro.

Disponibilidade usa Steam A2S_INFO e os marcadores oficiais de log `HostOnline`/`Host_Online`. A2S_PLAYER usa o desafio padrão do protocolo Steam e expõe nomes quando a resposta da build os fornece; a instalação local examinada era o Steam build `27235125`, mas não foi iniciada para teste de rede, então a resposta ao vivo dessa build permanece sem validação. A contagem A2S_INFO é a fonte para desligamento por inatividade.

No Windows, o NexHost inicia o jogo em um console minimizado separado e aguarda até identificar o PID cujo caminho executável corresponda exatamente a `enshrouded_server.exe`; o PID intermediário de `cmd.exe` não é tratado como o jogo. Para desligar, anexa ao console do jogo e envia o evento nativo `CTRL_BREAK_EVENT`; aguarda a saída real do processo por pelo menos 240 segundos para permitir o salvamento e fechamento do mundo. O auxiliar consome a própria notificação de console; não escreve comandos no stdin nem encerra o jogo à força. Se o sinal falhar, o processo não sair ou não puder ser inspecionado com segurança, o NexHost mantém o estado `RUNNING` e informa a falha. O servidor mantém salvamentos rotativos e grava o mundo atual ao fechar; não há confirmação de save imediato via protocolo. Veja [FAQ oficial](https://enshrouded.zendesk.com/hc/en-us/articles/16056312924957-Dedicated-Server-FAQ) e [configuração oficial](https://enshrouded.zendesk.com/hc/en-us/articles/16055441447709-Dedicated-Server-Configuration).

## Teste isolado de independência de processos

Este roteiro inicia dois servidores dedicados fictícios de baixo consumo, não os jogos instalados: um fixture compatível com RCON do Project Zomboid e outro com Steam A2S/UDP e sinal de console do Enshrouded. Os cadastros, saves de verificação, logs, token e SQLite ficam em `.test-process-cycle-data`; a aplicação de teste usa `http://127.0.0.1:3219`. O script remove as credenciais Discord do ambiente e aponta Dotenv para um arquivo isolado vazio.

No PowerShell, a partir desta worktree:

```powershell
.\scripts\start-process-independence-fixtures.ps1
```

No primeiro uso, copie o token local que o setup mostrar. O script executa um smoke test breve e encerra os dois fixtures com os mesmos métodos graciosos antes de abrir o painel. Entre no painel, inicie os dois cadastros e confirme o estado `ONLINE`. Pressione Ctrl+C no terminal para encerrar somente o NexHost. Abra o mesmo script novamente; use o mesmo token, verifique que ambos os processos foram reassociados e então desligue cada um pelo painel. O fixture PZ salva e responde `quit` via RCON. O fixture Enshrouded salva e encerra ao receber o sinal de console Windows. Confira os marcadores `.test-process-cycle-data/saves/pz/pz.save-marker` e `.test-process-cycle-data/saves/enshrouded/ensh.save-marker`.

Os lançadores em `.test-fixtures/process-cycle` são apphosts gerados do assembly fixture desta worktree, com nomes compatíveis com cada adaptador. A RAM estimada é 128 MB por cadastro; as portas de teste são UDP 41991, UDP 41992 e TCP RCON 41993, todas vinculadas a loopback. Não copie os lançadores ou o banco para a instalação principal, nem altere os cadastros do banco normal. O teste exige .NET 9 instalado e que a política do Windows permita executar os apphosts gerados; o roteiro não contorna políticas de controle de aplicativos. Nesta máquina, o Controle de Aplicativos bloqueou os apphosts gerados. Para validar só os protocolos e o desligamento dos fixtures via host .NET instalado, rode:

```powershell
$env:NX_FIXTURE_USE_DOTNET = '1'
$env:DOTNET_HOST_PATH = (Get-Command dotnet.exe).Source
node scripts/verify-process-independence-fixtures.mjs
Remove-Item Env:NX_FIXTURE_USE_DOTNET, Env:DOTNET_HOST_PATH
```

Esse smoke test verifica RCON, A2S_INFO/A2S_PLAYER e marcador de save após CTRL_BREAK_EVENT nativo no console do fixture Enshrouded; ele não substitui o ciclo de reabertura pelo NexHost. Para executar o ciclo completo, o Windows precisa permitir os lançadores apphost. Para descartar o ambiente de teste, encerre primeiro os dois servidores pelo painel e o NexHost; depois remova somente `.test-process-cycle-data` e `.test-fixtures/process-cycle` desta worktree.

## Organização dos logs

- `<DATA_DIR>/logs/nexhost/controller/`: stdout e stderr de cada inicialização do controlador.
- `<DATA_DIR>/logs/nexhost/tray/`: stdout/stderr das ações da bandeja e `shutdown.jsonl`, com pedido e resultado do desligamento.
- `<DATA_DIR>/logs/servers/<id-do-servidor>/nexhost/runtime.jsonl`: eventos de inicialização, falha e encerramento vinculados ao servidor. O `LEIA-ME.txt` na pasta aponta para esse arquivo e para o diretório de logs nativos configurado.

Os logs oficiais dos jogos permanecem nos locais configurados pelo próprio servidor; o NexHost não os copia nem altera. No Project Zomboid, se `logDirectory` não estiver cadastrado, o índice usa `~/Zomboid/Logs` quando esse diretório existir. O launcher organiza automaticamente os logs históricos reconhecidos. Logs que contenham o aviso de emissão do token inicial, ou que não possam ser inspecionados, ficam no lugar original e não são copiados.

Cada ação **Desligar NexHost** recebe um identificador e grava eventos JSON Lines em `<DATA_DIR>/logs/nexhost/tray/shutdown.jsonl`. O resultado registra `controller_stopped`, `controller_still_active`, `controller_state_unverified` ou `timeout`, junto do PID validado, PID/código de saída do auxiliar, duração e detalhe. O registro não inclui tokens nem segredos.

O token administrativo inicial deve ser criado com `npm.cmd run setup` antes de abrir o NexHost. O token aparece somente no terminal desse comando explícito; a inicialização normal não o imprime em logs. Se o arquivo local de autenticação não existir, o NexHost interrompe a inicialização do painel e orienta a executar o setup.

## Central de notifica??es

A p?gina **Notifica??es** mant?m por 90 dias os pedidos e resultados de iniciar, desligar, reiniciar, criar backup e restaurar, tanto pela web quanto pelo Discord. Um item come?a pendente e ? atualizado para sucesso, falha ou resultado n?o confirmado; reiniciar o NexHost n?o transforma uma opera??o incerta em sucesso. A lista atualiza a cada cinco segundos, mostra solicitante, origem, servidor e mundo, oferece marca??o individual/em lote e inclui tentativas Discord bloqueadas por permiss?o e eventos de conectividade do bot. O progresso de backup/restaura??o mostra etapa, percentual, arquivos, tempo decorrido e ETA quando dispon?vel. Caminhos locais e segredos s?o removidos das mensagens exibidas. Enquanto o painel estiver aberto, novos pedidos do Discord para iniciar, parar, reiniciar, criar/restaurar backup ou consultar jogadores tamb?m mostram um aviso tempor?rio no canto superior direito com a a??o, servidor, mundo e solicitante; o aviso some sozinho, mas o registro permanece na lista.

## Aplicativo Windows, canais de release e Discord

Consulte [Aplicativo Windows e ambientes Discord](docs/desktop-e-discord.md) para empacotar stable/development, instalar o aplicativo da bandeja, configurar o início com o Windows e definir os cargos do bot.
