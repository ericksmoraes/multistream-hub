# Operação (Etapa 2)

Até o painel da Etapa 3, o motor é operado pela linha de comando `msh`, no servidor (pede `sudo`).

## 1. Gerar a key do OBS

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

## 2. Cadastrar destinos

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
`msh dest enable|disable ID`, `msh dest restart ID`, `msh dest rm ID`.

## 3. Transmitir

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

## API

As mesmas operações existem em HTTP, em `/api/engine/*` (via Nginx, só IPs do painel) com o cabeçalho
`Authorization: Bearer <ADMIN_API_TOKEN>`: `GET status`, `POST arm|disarm`, `POST ingest/rotate`,
`GET|POST destinations`, `GET|PATCH|DELETE destinations/:id`, `POST destinations/:id/restart`.
Nenhuma resposta contém stream keys de destino. O token é provisório até a autenticação da Etapa 6.
