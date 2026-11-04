# MultiStream Hub

Plataforma própria de multistreaming: o OBS Studio envia **uma** transmissão ao servidor e o sistema a distribui
ao mesmo tempo para YouTube, Twitch, Kick, Facebook, TikTok e qualquer destino RTMP/RTMPS.

- Instalação **nativa** em Ubuntu Server 24.04 LTS (sem Docker): Node.js + TypeScript, React, PostgreSQL,
  MediaMTX + FFmpeg, Nginx, systemd.
- Um FFmpeg por destino, com reconexão automática; Link Health Check; Live Test; painel web com status ao vivo.
- Usuários com papéis e 2FA, HTTPS, auditoria verificável, backups cifrados.

**Versão 1.0.0.** Histórico em [CHANGELOG.md](CHANGELOG.md).

```
OBS ──RTMP:1935──▶ MediaMTX ──▶ motor (API) ──▶ FFmpeg × N ──▶ YouTube / Twitch / Kick / …
Navegador ──HTTPS──▶ Nginx ──▶ painel + API ──▶ PostgreSQL
```

## Documentação

| Para | Documento |
|---|---|
| Instalar do zero | [docs/INSTALL.md](docs/INSTALL.md) |
| Operar as lives | [docs/MANUAL.md](docs/MANUAL.md) |
| Resolver problemas | [docs/RUNBOOK.md](docs/RUNBOOK.md) |
| Atualizar e voltar versão | [docs/UPDATE.md](docs/UPDATE.md) |
| Backup e restauração | [docs/BACKUP.md](docs/BACKUP.md) |
| Linha de comando | [docs/CLI.md](docs/CLI.md) |
| API | [docs/API.md](docs/API.md) |
| Segurança | [docs/SECURITY.md](docs/SECURITY.md) |
| Arquitetura | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Capacidade do servidor | [docs/CAPACITY.md](docs/CAPACITY.md) |
| Histórico das etapas e critérios de aceite | [docs/ETAPAS.md](docs/ETAPAS.md) · [docs/ROADMAP.md](docs/ROADMAP.md) |

## Estrutura do repositório

```
apps/api/    API e motor (Node + TypeScript)        apps/web/   painel (React + TypeScript + Vite)
deploy/      systemd, Nginx, MediaMTX, fail2ban e scripts (install, update, activate, backup, doctor, aceite)
docs/        documentação acima                      scripts/    testes (e2e, PostgreSQL, Nginx, resistência)
```

## Desenvolvimento

```bash
nvm use && npm ci
npm run ci                       # lint + typecheck + testes + build
bash scripts/test-pg.sh --e2e    # PostgreSQL real + ponta a ponta + falhas provocadas (MediaMTX e FFmpeg reais)
bash scripts/test-nginx.sh       # painel atrás do Nginx com TLS
DESTS=20 MINUTES=30 bash scripts/soak-test.sh   # resistência
bash scripts/test-deploy-local.sh               # ativação e rollback
```

Nunca versione senhas, tokens, stream keys ou `.env`. A CI roda `gitleaks` em todo push.
