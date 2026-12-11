# Roadmap

## Implementado

- Cadastro local SQLite, migracoes, backup e validacao de caminhos reais contra raizes permitidas.
- CLI interativa com @clack/prompts, validacao campo a campo, correcao isolada, revisao, cancelamento sem gravacao, ID sugerido, caminho entre aspas, diretoria de trabalho sugerido, edicao e JSON seguro de import/export.
- Portas de jogadores TCP/UDP separadas de monitoramento TCP e RCON; migração retrocompatível de `port` legado, verificação local de conflitos e processos por configuração.
- Bloqueios de início com justificativas de processo/porta/memória; painel mostra reserva de inicialização e margem acima do mínimo livre.
- Adaptadores generico e Project Zomboid com Source RCON opcional; encerramento generico por linha stdin e desligamento PZ por inatividade conservador.
- Bot Gateway restrito a uma guild, verificacao de cargos/usuarios, slash commands e painel persistente.
- Metricas basicas do host, auditoria, limites iniciais de memoria/disco e concorrencia de inicializacao.
- Scripts Windows com instalacao opcional de tarefa agendada mediante confirmacao.

## Em desenvolvimento

- Painel web administrativo local com API loopback, autenticacao e protecao de origem/CSRF/DNS rebinding.
- Controles de manutencao, historico/logs, integracao Discord e configuracoes nao sensiveis no painel.
- Revisao de seguranca de controles remotos, arvores de processos Windows, deteccao de processos manuais e reconciliacao apos reinicio.
- Metricas CPU/RAM por servidor e recuperacao do painel.

## Pendencias e validacoes externas

- Conferir RCON contra o Project Zomboid instalado depois de autorizacao explicita para configuracao. Nao alterar nem iniciar o servidor real sem autorizacao.
- Validar Discord real com credenciais fornecidas pelo usuario.
- Validar ciclo do Agendador com a conta limitada pretendida.
- Cobrir restauracao de backup, permissoes, concorrencia e recuperacao do gerente.

## Ideias futuras

Dashboard/API externa, SteamCMD, backup/restauracao de mundos, agendamento de partidas, atualizacao de mods e multiplos hosts permanecem futuras. Placeholders nao contam como funcionalidades entregues.
