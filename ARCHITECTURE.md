# Arquitetura

ServerDock separa CLI/Discord, serviços de aplicação, domínio, adaptadores de jogos, processos, segurança e SQLite. O serviço de processos não depende de interações Discord; a integração chama os casos de uso.

## Fluxo atual

1. Cadastro local valida esquema Zod e resolve caminhos reais contra diretórios autorizados.
2. SQLite armazena registros e estados. No boot, estados persistidos que poderiam sugerir processo ativo voltam a `UNKNOWN`; estado salvo não comprova processo vivo.
3. `ProcessManager` revalida caminhos, limita memória e quantidade de instâncias e inicia somente arquivos cadastrados com `shell: false` (scripts passam por wrappers com restrições).
4. O adaptador genérico usa TCP opcional como health check. Project Zomboid usa Source RCON em loopback quando há porta configurada e a variável secreta local existe. A leitura de jogadores é conservadora; uma resposta desconhecida significa dados indisponíveis, nunca zero.
5. O bot valida guild e usuário/cargos nas interações. Caminhos e parâmetros de processo não são aceitos pelo Discord.

## Limites conhecidos

Ainda não há reconciliação de processos externos, controle confiável de árvores de processos Windows, desligamento por inatividade, controles remotos de manutenção ou métricas CPU/RAM por processo. RCON foi testado somente com fixture local, não contra o PZ instalado. Os scripts do Agendador existem, mas não foram executados.
