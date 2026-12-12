# Arquitetura

ServerDock separa CLI/Discord, serviços de aplicação, domínio, adaptadores de jogos, processos, segurança e SQLite. O serviço de processos não depende de interações Discord; a integração chama os casos de uso.

## Fluxo atual

1. Cadastro local valida esquema Zod e resolve caminhos reais contra diretórios autorizados.
2. SQLite armazena registros e estados. No boot, estados persistidos que poderiam sugerir processo ativo voltam a `UNKNOWN`; estado salvo não comprova processo vivo.
3. `ProcessManager` revalida caminhos, limita memória e quantidade de instâncias e inicia somente arquivos cadastrados com `shell: false` (scripts passam por wrappers com restrições). Processos que não exigem stdin do controlador usam `detached` e stdio independente; PID e hash da configuração ficam persistidos para reassociação após reinício.
4. As portas de jogadores (TCP/UDP), monitoramento TCP e RCON são campos separados. O adaptador genérico usa uma sonda TCP opcional, vinculada ao processo gerenciado; PZ confirma disponibilidade administrativa com RCON autenticado quando configurado. A verificação de início combina identidade de processo, conflitos e ocupação local das portas; ocupação UDP nunca significa que o jogo está pronto. A leitura de jogadores é conservadora; uma resposta desconhecida significa dados indisponíveis, nunca zero.
5. O bot valida guild e usuário/cargos nas interações. Caminhos e parâmetros de processo não são aceitos pelo Discord.

## Limites conhecidos

Processos iniciados pelo ServerDock s?o reassociados somente quando PID, comando e hash da configura??o correspondem. Processos gen?ricos que dependem de stdin permanecem ligados ao controlador para preservar o desligamento gracioso. Ainda n?o h? controle confi?vel de ?rvores de processos Windows, desligamento por inatividade, controles remotos de manuten??o ou m?tricas CPU/RAM por processo. RCON foi testado somente com fixture local, n?o contra o PZ instalado. Os scripts do Agendador existem, mas n?o foram executados.

# Enshrouded adapter

O adaptador `enshrouded` usa o `queryPort` UDP para Steam Server Query e a API reutiliz?vel `SteamServerQuery` para A2S_INFO/A2S_PLAYER, incluindo o desafio A2S. A inicializa??o ? reconhecida pelo A2S_INFO ou pelos marcadores `HostOnline`/`Host_Online` em logs recentes. A2S_INFO oferece contagem; resposta inv?lida/timeout n?o ? interpretada como servidor vazio.

O processo dedicado ? lan?ado com console pr?prio no Windows. O encerramento usa sinal nativo de console ap?s AttachConsole, espera a sa?da e deixa o processo ativo se n?o houver confirma??o. Nenhum comando de senha/grupo de usu?rio ? importado; o importador s? seleciona os cinco campos documentados e descarta o restante.

## Identificacao isolada por cadastro

Os bloqueios de processos sao avaliados em relacao ao cadastro solicitado. Um processo identificado como Enshrouded nao bloqueia o Project Zomboid se os executaveis configurados forem distintos, e vice-versa; processos compativeis com mais de um cadastro continuam ambiguos e bloqueiam a inicializacao. Para lancadores `.bat` cuja linha de comando esteja inacessivel, o processo continua sendo um possivel candidato do Project Zomboid e nao e descartado por suposicao.

## Validação manual de process independence (fixtures)

Use `scripts/start-process-independence-fixtures.ps1` nesta worktree para executar o ciclo completo sem abrir nenhum servidor de jogo real. Veja `README.md` na seção **Teste isolado de independência de processos** para portas, credencial, isolamento do banco e passos de validação. O fixture Enshrouded recebe o PID persistido ao desligar após reassociação; o teste automatizado cobre este caminho sem sinalizar processo do sistema.
