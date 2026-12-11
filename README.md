# ServerDock

Gerenciador local de servidores dedicados com controle pelo Discord. A aplicação é pensada para Windows e mantém caminhos, credenciais e cadastro administrativo no host.

## Estado

Em desenvolvimento. O token do Discord não é necessário para rodar testes ou comandos locais. Nenhuma alteração será feita no servidor real de Project Zomboid sem autorização.

## Requisitos

- Windows 10/11 x64.
- Node.js 24 LTS. O discord.js v14 foi escolhido para compatibilidade com Node 24.16 instalado nesta máquina.
- Git.

## Desenvolvimento

```powershell
Copy-Item .env.example .env
npm.cmd install
npm.cmd run db:migrate
npm.cmd run dev
```

Use `npm.cmd` no PowerShell se a política local impedir carregar `npm.ps1`.

## Configuração

Preencha `.env` com token, ID do servidor Discord e canal do painel. Nunca comite `.env`. Cadastre executáveis somente pela CLI local e configure `ALLOWED_SERVER_ROOTS` para diretórios dedicados controlados pelo usuário. Usuários Discord não podem escolher caminhos nem argumentos arbitrários.

## Scripts

`dev`, `build`, `start`, `lint`, `lint:fix`, `format`, `format:check`, `typecheck`, `test`, `test:watch`, `db:migrate`, `discord:register` e `setup`.

## Segurança e limites

- O bot não oferece terminal remoto nem executa comandos fornecidos pelo Discord.
- A integração usa Gateway do Discord; nenhuma porta pública é necessária.
- Credenciais não devem ir para banco, logs ou Git em texto claro.
- O desligamento por inatividade exige consulta confiável de jogadores; falha de RCON não significa zero jogadores.
- O Agendador de Tarefas só poderá ser configurado depois de proposta e autorização.

Leia `SECURITY.md` e `ARCHITECTURE.md` conforme forem adicionados. Instruções completas e cadastro do Project Zomboid serão documentados após validação read-only da instalação local.
