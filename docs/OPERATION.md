# Operação

O motor é operado pelo **painel** (`http://IP_DO_SERVIDOR/`, só dos IPs liberados) ou pela linha de comando
`msh` no servidor (pede `sudo`). Os dois fazem as mesmas coisas.

## Acesso ao painel (Etapa 6)

O painel fica em `https://IP_DO_SERVIDOR/` (o HTTP redireciona). Entra-se com **usuário e senha**; o token do
`api.env` passou a servir só para a CLI.

1. **Primeiro admin** (no servidor): `sudo msh user add SEU_NOME --role admin`. A senha é pedida (Enter vazio gera
   uma forte, mostrada uma vez).
2. **Confiar no certificado** (uma vez por computador): baixe `http://IP_DO_SERVIDOR/ca.crt`, confira a impressão
   digital com `sudo msh tls ca` e instale como autoridade confiável:
   - Windows: duplo clique > Instalar certificado > Máquina local > "Autoridades de Certificação Raiz Confiáveis".
   - macOS: abra no Acesso às Chaves (Sistema) > Confiar > "Sempre confiar".
   - Linux (Chrome/Firefox): importe em Configurações > Privacidade e segurança > Certificados > Autoridades.
3. **2FA**: no primeiro login, o admin configura um app autenticador (Google Authenticator, Aegis, 1Password…).

Papéis: **Administrador** (tudo), **Operador** (arma, desarma, reinicia, habilita/desabilita, verifica links e roda
testes internos ou de banda) e **Leitura** (só acompanha). A sessão encerra após 30 min sem uso ou 12 h.

Segurança no dia a dia: aba **Usuários** (criar, papel, desativar, nova senha, zerar 2FA, sessões abertas) e aba
**Auditoria** (quem fez o quê, de onde e quando; "Conferir integridade"; exportar CSV). No servidor:
`sudo msh doctor` aponta problemas de configuração; `sudo msh token rotate` troca o token da CLI.

Quando houver domínio público: `sudo msh-tls letsencrypt painel.seudominio.com voce@email.com`.

## Painel

- **Faixa do topo**: vermelha "No ar", amarela "Armado" (aguardando o OBS ou sem destino no ar) ou cinza
  "Fora do ar". O botão ao lado arma ou desarma o motor.
- **Painel**: um destino por linha, com estado, bitrate, fps, tempo no ar, reinícios e último erro.
- **Destinos**: cadastro e edição. A stream key só pode ser escrita; deixe o campo em branco para manter a atual.
- **Key do OBS**: gera uma nova key e mostra o servidor e a chave para copiar, uma única vez.
- **Histórico**: lives (início, duração, destinos, falhas) e eventos; clique numa live para ver os eventos dela.
- **Saúde do link** (aba Destinos, botão Saúde): resultado por etapa (DNS, TCP, TLS, RTMP), motivo de alerta ou
  falha, latência das últimas 24 h e o botão "Verificar agora". "Verificar todos os links" testa todos de uma vez.

### Live Test (aba Teste)

Valida tudo antes de uma live, com relatório no fim (guardado na própria aba):

1. Escolha a **fonte**: *sintética* (barras, relógio e o aviso "TESTE", geradas no servidor, nos perfis 720p30,
   1080p30 ou 1080p60) ou o *OBS* (precisa estar transmitindo).
2. Marque os **destinos** e a saída de cada um:
   - *Interno*: o servidor processa como numa live e descarta. Nada sai do servidor. Mede fonte e CPU.
   - *Teste de banda da Twitch* (sugerido para a Twitch): envia de verdade, sem a live ficar pública.
   - *Publicar de verdade*: aparece na plataforma. Para liberar, digite o nome do destino. Use live privada/não listada.
3. Defina a **duração** (10 s a 10 min) e inicie. A faixa do topo fica azul durante o teste.

Resultado por destino: **Aprovado**, **Com alertas** (ex.: bitrate abaixo do esperado, quadros descartados,
CPU alta, conexão lenta) ou **Reprovado** (não conectou, caiu ou não acompanhou o tempo real), com o motivo.
O teste não roda com o motor armado, e armar durante um teste o encerra.

### Saúde do link

Cada destino é verificado a cada 5 minutos, sem publicar nada e sem enviar a stream key:

| Selo | Significado |
|---|---|
| Link ok | DNS, conexão, certificado (rtmps) e handshake RTMP responderam bem; ou o destino está transmitindo agora |
| Link com alerta | Funciona, mas: latência acima de 300 ms, certificado expirando em menos de 14 dias ou parte dos servidores sem resposta |
| Link fora | Alguma etapa falhou; o motivo diz qual (ex.: "TCP 1935: conexão recusada", "certificado expirado") |
| Link não verificado | Ainda não verificado, ou a última verificação tem mais de 15 minutos |

Link ok garante que o servidor da plataforma responde; **não** garante que a stream key esteja certa (para isso
seria preciso publicar). Uma key errada só aparece quando o destino entra no ar, como erro do FFmpeg.

Durante uma live, desarmar, reiniciar, desabilitar, editar a URL/key e remover pedem confirmação.

> Até a Etapa 6 o painel usa HTTP sem TLS: use-o só pela rede interna.

## Linha de comando

### 1. Gerar a key do OBS

```bash
sudo msh ingest rotate
```

A saída mostra o **Servidor** e a **Chave de transmissão** para o OBS
(*Configurações → Transmissão → Serviço: Personalizado*). Exemplo:

```
Servidor:             rtmp://10.20.30.10:1935
Chave de transmissão: live?user=obs&pass=Abc...xyz
```

A key só aparece nesse momento; o servidor guarda apenas o hash. Rodar o comando de novo gera outra e
invalida a anterior, sem reiniciar nada. Se o endereço do servidor mostrado estiver errado, ajuste
`PUBLIC_RTMP_URL` em `/etc/multistream-hub/api.env` e rode `sudo systemctl restart msh-api` (fora de live).

### 2. Cadastrar destinos

A stream key do destino é pedida sem aparecer na tela (ou lida da entrada padrão). Ela nunca é passada como
argumento, para não ficar no histórico do shell.

```bash
sudo msh dest add --name YouTube --url rtmp://a.rtmp.youtube.com/live2
sudo msh dest add --name Twitch  --url rtmp://live.twitch.tv/app
sudo msh dest add --name Kick    --url rtmps://fa723fc1b171.global-contribute.live-video.net/app
sudo msh dest add --name Teste   --url rtmp://exemplo/app --mode transcode --bitrate 4500 --disabled
```

Opções: `--mode auto` (padrão: passthrough quando a fonte é H.264+AAC, senão transcodifica), `copy` ou
`transcode`; `--bitrate` (kbps de vídeo, só no transcode, padrão 6000); `--disabled` (cria desabilitado).

Outros comandos: `msh dest list`, `msh dest key ID` (troca a key), `msh dest set ID --url ...`,
`msh dest enable|disable ID`, `msh dest restart ID`, `msh dest rm ID`, `msh history`, `msh plataformas`
(servidores e onde achar a key), `msh test --dest ID[:interno|twitch|real] [--fonte sintetica|obs]
[--perfil 720p30|1080p30|1080p60] [--duracao 60]` (Live Test; `msh test ultimo`, `msh test lista`,
`msh test cancelar`), `msh check [ID]`, `msh user ...`, `msh sessions`, `msh audit [verify]`, `msh doctor`,
`msh token rotate`, `msh tls ca`
(saúde do link por etapa; sem ID verifica todos). `msh arm` avisa se algum destino está com o link fora
(`msh arm --yes` arma sem perguntar).

Um destino com a mesma URL e a mesma key de outro é recusado. Os repetidos que vieram da Etapa 2 aparecem como
**DUPLICADO** e ficam desabilitados: troque a URL ou a key (`msh dest key ID`) ou remova (`msh dest rm ID`).

### 3. Transmitir

```bash
sudo msh arm      # libera a saída para os destinos habilitados
# inicie a transmissão no OBS
sudo msh status   # fonte, motor e estado de cada destino (bitrate, fps, reinícios, último erro)
sudo msh disarm   # encerra a saída para todos os destinos (o OBS pode continuar publicando)
```

Regras do motor:

- Um destino só transmite quando o motor está **armado**, o destino está **habilitado** e o OBS está **publicando**.
- Cada destino é um FFmpeg separado. Se um cair, só ele reinicia (1 s, 2 s, 4 s… até 60 s); os outros seguem.
- Se o OBS cair e voltar em menos de **120 s** (`DISARM_AFTER_SECONDS`), os destinos voltam sozinhos.
  Depois disso o motor **desarma**, para nenhuma live pública recomeçar sozinha na próxima conexão do OBS.
- O motor sempre inicia desarmado (após reinício do serviço ou do servidor).
- Durante a live existe `/run/multistream-hub/live.lock`, e o `update.sh`/`msh-activate` recusam atualizar.

## Diagnóstico

```bash
sudo msh status
journalctl -u msh-api -f        # eventos do motor e mensagens do FFmpeg (keys aparecem como ***)
journalctl -u msh-mediamtx -f   # conexões RTMP
```

| Sintoma | Causa provável |
|---|---|
| OBS: "Falha ao conectar" | IP do OBS fora do `OBS_IPS` (UFW) ou key errada (aparece `ingest denied` no log da API) |
| Destino em `backoff` | URL/key do destino erradas ou plataforma recusando; veja "último erro" no `msh status` |
| `MediaMTX inacessível` | `systemctl status msh-mediamtx` |
| Todos os destinos caem por ~2 s e voltam | O OBS reconectou e o MediaMTX trocou a conexão de entrada; fica no histórico como falha |
| Painel não entra ("muitas tentativas") | 5 tokens errados em 1 minuto bloqueiam o IP por 1 minuto |

## API

As mesmas operações existem em HTTP, em `/api/engine/*` (via Nginx, só IPs do painel) com o cabeçalho
`Authorization: Bearer <ADMIN_API_TOKEN>`: `GET status`, `GET stream` (SSE), `POST arm|disarm`, `POST ingest/rotate`,
`GET|POST destinations`, `GET|PATCH|DELETE destinations/:id`, `POST destinations/:id/restart`,
`GET history/sessions`, `GET history/events?destination=&session=&limit=`, `POST check`,
`POST destinations/:id/check`, `GET destinations/:id/checks?hours=24`, `GET platforms`,
`POST tests` (`{source, profile, durationSeconds, targets:[{destinationId, output, confirm?}]}`), `GET tests`,
`GET tests/current`, `POST tests/current/cancel`, `GET tests/:id`. Destino duplicado responde 409.
Nenhuma resposta contém stream keys de destino. O token é provisório até a autenticação da Etapa 6.
