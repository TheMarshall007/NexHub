# Roadmap

## Implementado no primeiro checkpoint de desenvolvimento

- Cadastro local de servidores, migrações SQLite e comando de backup.
- Validação de caminhos reais contra raízes locais autorizadas.
- Adaptador genérico com verificação TCP opcional.
- Adaptador de Project Zomboid com Source RCON opcional em loopback.
- Bot Gateway restrito a uma guild, checagem de cargos/usuários, slash commands e painel persistente.
- Métricas CPU/RAM/disco do host, limites iniciais de memória/disco, auditoria e concorrência de inicialização.
- Scripts de controle do bot e cadastro opcional de tarefa no Agendador com confirmação explícita.
- Fixtures SQLite, RCON e processo batch inofensivo.

## Falta para uma versão funcional completa

- Conferir comandos e parser RCON contra a versão instalada do Project Zomboid depois que o dono autorizar a configuração RCON.
- Controlar árvores de processos Windows, reconciliar servidores iniciados fora do bot e após reinício.
- Implementar encerramento seguro configurável para jogos genéricos.
- Implementar desligamento por inatividade com tolerância, avisos, nova consulta, estado persistente e cancelamento seguro.
- Adicionar controles remotos de manutenção, editor explícito de permissões, logs administrativos e limites por usuário.
- Medir CPU/RAM por servidor e refinar reservas de recursos.
- Validar o ciclo do Agendador com a conta limitada pretendida.
- Cobrir migração/backup-restauração, permissões, concorrência, stop/restart e recuperação do painel.
- Validar bot real com credenciais fornecidas pelo usuário.

## Ideias futuras

Dashboard/API, SteamCMD, backup/restauração de mundos, agendamento de partidas, atualização de mods, múltiplos hosts e novos adaptadores permanecem futuras. Placeholders não contam como funcionalidades entregues.
