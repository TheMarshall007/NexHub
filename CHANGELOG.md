# Changelog

## 0.1.0 — desenvolvimento inicial

- Criada base TypeScript, Discord.js e SQLite com cadastro local e validação de caminhos.
- Implementados adaptadores genérico e Project Zomboid com RCON opcional.
- Adicionados painel/comandos Discord, métricas básicas do host, auditoria, backup e scripts Windows.
- Validação local usa SQLite em memória, RCON fictício e processo fixture; nenhum servidor de jogo real foi iniciado.

# Em desenvolvimento

- Adicionada central web de notifica??es persistentes, com resultados de opera??es, leitura, reten??o de 90 dias, progresso de backup/restaura??o e alertas de autoriza??o e conex?o Discord.

- Adicionado o adaptador Enshrouded com importação seletiva do JSON, conexão UDP, consulta Steam A2S, confirmação por logs oficiais e encerramento por sinal de console nativo no Windows.
- Adicionada migração SQLite não destrutiva para os caminhos de saves/logs e o novo tipo de adaptador.
- A compatibilidade de consulta e encerramento ainda não foi validada contra um processo Enshrouded ao vivo; nenhuma instância real foi iniciada, alterada ou encerrada.
