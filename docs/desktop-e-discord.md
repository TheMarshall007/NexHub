# Aplicativo Windows e ambientes Discord

## Pacotes

Os pacotes são produzidos manualmente, sempre a partir das branches de destino:

- `npm run desktop:package:stable` na branch `main` gera `release/stable`.
- `npm run desktop:package:development` na branch `develop` gera `release/development`.

O script recusa gerar um pacote se a branch não corresponder ao canal. O diretório contém `Instalar NexHost.cmd`, `Install-NexHost.ps1` e um ZIP. Extraia o ZIP e execute o instalador. O pacote inclui o Node.js usado pelo controlador e as dependências compiladas; o aplicativo de bandeja é Windows Forms e usa o .NET Framework disponível no Windows. O pacote development também inclui um runtime .NET isolado e os dois servidores fixture.

O instalador cria uma entrada com o ícone NexHost no menu Iniciar. Ela abre a bandeja Windows Forms em segundo plano; o Node.js do controlador vai dentro do pacote. A opção de inicializar com o Windows fica desligada por padrão e pode ser alterada na bandeja. O atalho pode ser fixado na barra de tarefas pelo Windows. A desinstalação remove somente os arquivos do aplicativo; `.env`, banco, backups e saves ficam fora da pasta instalada.

O atalho usa o Windows PowerShell como host da bandeja. Nesta máquina, a política de Controle de Aplicativos bloqueou executáveis de bandeja gerados anteriormente; o instalador não tenta contornar essa política nem depende de um executável novo para abrir a interface. O Windows PowerShell e o framework de interface nativos do Windows hospedam a bandeja, e o pacote inclui o runtime Node do NexHost.

Na primeira instalação estável, é possível apontar para o checkout anterior. O instalador copia a configuração para o perfil local e grava o caminho absoluto do diretório de dados existente; não copia nem substitui banco ou backups. Feche o controlador anterior antes de abrir a nova instalação. Isso não encerra os processos dos jogos.

## Separação stable/development

Os dados de instalação ficam separados em `%LOCALAPPDATA%\NexHost\stable` e `%LOCALAPPDATA%\NexHost\development`; o painel development usa a porta `3211` (stable usa `3210`). Cada perfil mantém seu próprio `.env`, banco, logs e backups. O instalador development não importa o `.env` nem o diretório de dados stable.

Configure as credenciais de uma aplicação Discord de teste em `%LOCALAPPDATA%\NexHost\development\.env`. O token de stable não é copiado para development. O canal development só autoriza o cargo configurado como Streamer, não publica o painel no canal Discord e cria dois servidores sintéticos. O controlador bloqueia inicialização, backup e restauração de qualquer cadastro que não corresponda exatamente aos fixtures inclusos.

No checkout de desenvolvimento, `Abrir NexHost Development.cmd` acompanha a branch atualmente selecionada, usa `.env.development`, o diretório `data-development` e a API na porta `3211`. Se necessário, ele prepara os executáveis fixture com o runtime .NET 9. O launcher não lê o `.env` stable; preencha `.env.development` com as credenciais da aplicação Discord de teste para validar o bot.

Esse launcher inicia Vite em `http://127.0.0.1:5173` com HMR para alterações da web e TypeScript em modo watch para recompilar e reiniciar a API quando o backend mudar. O painel de produção na porta `3210` continua independente. Não abra ao mesmo tempo o NexHost Development instalado pelo Menu Iniciar: os dois ambientes development usam a mesma porta e a mesma aplicação Discord de teste. A janela do launcher mostra os logs; `Ctrl+C` encerra o controlador e os watchers, sem encerrar processos de jogo independentes. Reinícios do backend invalidam a sessão web e podem exigir novo login.

Para um pacote estável instalado a partir do checkout atual, os IDs de cargo ficam no `.env` local:

```dotenv
DISCORD_ADMIN_ROLE_IDS=1294286078400008242
DISCORD_MANAGER_ROLE_IDS=1294289996949356595
DISCORD_VIEWER_ROLE_IDS=1295452642914336810
```

Streamer administra; Moderadores iniciam, param, reiniciam e gerenciam backups; Verificados podem apenas consultar servidores, estado, conexão, jogadores e uptime. A autorização também é conferida pelo NexHost em comandos, autocomplete, seletores e botões. O registro de permissões de visibilidade no Discord é tentado quando a API aceita; a aplicação sempre mantém as verificações locais.

Os comandos de guild são registrados ao iniciar o NexHost. Se o Discord estiver indisponível, o controlador e o painel local continuam ativos. A aba Discord mostra o estado e permite tentar novamente em **Atualizar comandos do Discord**.
