# Arquitetura (versão 1.0)

Visão consolidada do sistema. O registro de como cada parte foi aprovada e testada está em [ETAPAS.md](ETAPAS.md).

## Visão geral

```
                         ┌──────────────────────────── servidor Ubuntu 24.04 ─────────────────────────────┐
 OBS ──RTMP:1935───────▶ │ MediaMTX (msh-mediamtx)                                                        │
   (key própria)         │   paths: live (OBS) · test (fonte sintética do Live Test)                      │
                         │   autorização de TODA ação ──HTTP 127.0.0.1:4001──▶ API                        │
                         │          │ leitura local (rtmp://127.0.0.1:1935/live)                          │
                         │          ▼                                                                     │
                         │ API + motor (msh-api, Node 24)                                                 │──RTMP/RTMPS──▶ YouTube
 Navegador ─HTTPS:443──▶ │   ├─ 1 FFmpeg por destino (copy ou transcode), backoff, métricas               │──────────────▶ Twitch
   (allowlist de IPs)    │   ├─ Link Health Check (DNS/TCP/TLS/RTMP) · Live Test                          │──────────────▶ Kick, Facebook…
         Nginx ──────────│   ├─ usuários, papéis, 2FA, sessões, auditoria encadeada                      │
   (TLS, CSP, limites)   │   └─ SSE /api/engine/stream (status a cada 1 s)                                │
                         │ PostgreSQL 16: destinos (keys cifradas), histórico, testes, usuários, auditoria│
                         │ systemd: msh-api · msh-mediamtx · timers msh-backup e msh-tls-renew           │
                         └────────────────────────────────────────────────────────────────────────────────┘
```

## Componentes

| Componente | Onde | Papel |
|---|---|---|
| MediaMTX v1.21.3 | `msh-mediamtx`, `/etc/multistream-hub/mediamtx.yml` | Recebe o RTMP do OBS. Só RTMP; só os paths `live` e `test`; cada ação é autorizada pela API |
| API e motor | `msh-api`, `/opt/multistream-hub/current/apps/api` | Autoriza a ingestão, supervisiona os FFmpeg, expõe a API e grava no banco |
| FFmpeg | filhos do `msh-api` | Um processo por destino: lê do MediaMTX local e publica em um destino |
| Painel | `apps/web` (React, servido pelo Nginx) | Operação, destinos, testes, histórico, usuários, auditoria |
| CLI `msh` | `/usr/local/sbin/msh` (root) | Mesmas operações pela API, com o token do `api.env`; backup, doctor, aceite |
| PostgreSQL 16 | banco `multistream` | Estado persistente |
| Nginx | `/etc/nginx/sites-available/multistream-hub.conf` | HTTPS, cabeçalhos de segurança, limites, allowlist; serve o painel |

## Motor de distribuição

- **Regra central**: um destino transmite quando o motor está **armado**, o destino está **habilitado** e o OBS está
  **publicando**. O motor reconcilia esse estado a cada 2 s e sempre que um FFmpeg termina.
- **Isolamento**: um FFmpeg por destino. Queda de um destino só reinicia aquele (backoff 1 s → 60 s; 30 s estável
  zera o contador).
- **Copy × transcode**: `auto` repassa sem recodificar quando a fonte é H.264 + AAC; senão libx264 + AAC
  (keyframe a cada 2 s).
- **Proteções**: sem o OBS por 120 s com o motor armado, desarma (a live não volta sozinha mais tarde). O motor sempre
  inicia desarmado. Enquanto há envio para fora existe `/run/multistream-hub/live.lock` e o deploy é recusado.

## Dados

| Tabela | Conteúdo |
|---|---|
| `destinations` | nome, URL, key cifrada (AES-256-GCM), impressão HMAC (barra duplicados), modo, bitrate |
| `ingest` | hash scrypt da key do OBS |
| `live_sessions`, `engine_events` | histórico de lives e eventos (90 dias) |
| `link_checks` | resultados do Link Health Check (30 dias) |
| `live_tests` | relatórios do Live Test (180 dias) |
| `users`, `admin_sessions` | contas (senha scrypt, 2FA cifrado), sessões (só o SHA-256 do token) |
| `audit_log` | auditoria com hash encadeado (365 dias, com âncora) |

Migrações em `apps/api/src/db/migrations.ts`, sempre aditivas: a release anterior continua funcionando após um rollback.

## Segurança (resumo; detalhes em [SECURITY.md](SECURITY.md))

HTTPS obrigatório (CA própria ou Let's Encrypt), allowlist de IPs no Nginx e no firewall, usuários com papéis e 2FA
para admin, bloqueios contra força bruta (usuário, IP, Nginx, fail2ban), sessões curtas, CSRF por Origin, CSP
restrita, stream keys cifradas e nunca devolvidas, auditoria verificável, systemd com filtro de syscalls.

## Implantação

```
pacote .tar.gz ──▶ update.sh ──▶ sync-system pre (api.env, units, Nginx/TLS, fail2ban, CLI, timers)
                             ──▶ build ──▶ release em /opt/multistream-hub/releases/<data>-<hash>
                             ──▶ msh-activate (migrações → troca o link → reinicia a API → health check;
                                              se falhar, volta sozinho para a release anterior)
                             ──▶ sync-system post (mediamtx.yml; reinicia o MediaMTX só se mudou)
```

O `update.sh` e o `msh-activate` recusam rodar durante uma live. Detalhes: [UPDATE.md](UPDATE.md).

## Capacidade

Medições e como estimar o tamanho do servidor: [CAPACITY.md](CAPACITY.md).

## Limites conhecidos e melhorias futuras

- Atualizar exige não haver live: reiniciar a API encerra os FFmpeg. Separar o supervisor num serviço próprio
  permitiria atualizar com live no ar.
- Se a API cair no meio da live (raro: o systemd a reinicia em 3 s), ela volta **desarmada**: é preciso armar de novo.
- Uma única fonte (um OBS) por servidor.
- Notificações (e-mail, Telegram) quando um destino cai durante a live.
