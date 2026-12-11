# Segurança

- Mantenha `.env`, banco, logs e backups fora do Git.
- Defina somente diretórios dedicados em `ALLOWED_SERVER_ROOTS`; evite apontar para pastas amplas como o perfil do usuário.
- Cadastre executáveis e scripts localmente. Interações do Discord escolhem apenas IDs já cadastrados.
- Processos de jogos recebem apenas variáveis de ambiente básicas do Windows; o token Discord não é herdado.
- Argumentos são arrays passados sem shell para `.exe` e `.jar`. Scripts `.bat`, `.cmd` e `.ps1` não recebem argumentos externos.
- Nenhum comando remoto de terminal é oferecido.
- A senha RCON é referenciada pelo nome da variável no SQLite e lida do `.env`; nunca coloque o valor no Discord, em argumentos de processo, logs ou Git.
- As conexões RCON do bot usam loopback. Não abra a porta RCON no roteador.
- Não configure RCON em um mundo existente sem autorizar a alteração do `.ini` e conferir os comandos da versão instalada.
- Não execute ServerDock como administrador. Não exponha portas administrativas.

- Antes de iniciar, confira processos pela identidade da instância e teste a ocupação local de portas TCP/UDP. Se a consulta de processos, recursos ou bind falhar, bloqueie a inicialização com justificativa. Porta aberta ou UDP ocupada não confirma jogo pronto.
