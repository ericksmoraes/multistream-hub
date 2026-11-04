# MultiStream Hub

Plataforma própria de multistreaming: o OBS Studio envia **uma** transmissão ao servidor e o sistema a distribui
simultaneamente para YouTube, Twitch, TikTok, Kick e qualquer destino RTMP/RTMPS.

- Instalação **nativa** em Ubuntu Server 24.04 LTS — **sem Docker**, Compose ou Kubernetes.
- Node.js + TypeScript (API), React + TypeScript (painel), PostgreSQL, MediaMTX + FFmpeg, Nginx, systemd.
- Deploy por GitHub Actions + SSH, com rollback.

> **Status:** Etapas 1 a 6 concluídas (inclui usuários com 2FA, HTTPS e auditoria): infraestrutura e deploy; ingestão RTMP com key própria e motor com um
> FFmpeg por destino; destinos e histórico no PostgreSQL e painel web; Link Health Check; Live Test e catálogo
> das principais plataformas ([docs/OPERATION.md](docs/OPERATION.md)).
> Veja [docs/ROADMAP.md](docs/ROADMAP.md).

## Arquitetura (resumo)

```
OBS ──RTMP:1935──▶ MediaMTX ──▶ Motor de distribuição (API Node) ──▶ FFmpeg (1 processo por destino) ──▶ YouTube / Twitch / ...
                                         ▲
Navegador ──HTTP(S)──▶ Nginx (allowlist de IPs) ──▶ API (127.0.0.1:4000) ──▶ PostgreSQL
```

Detalhes e critérios de aceite em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Estrutura do repositório

```
apps/api/        API e motor (Node + TS)       apps/web/   Painel (React + TS + Vite)
deploy/          systemd, nginx, mediamtx, scripts de bootstrap/deploy/rollback
docs/            arquitetura, instalação, atualização, rollback, segurança, GitHub
scripts/         github-setup.sh (cria repo, branches, proteções, secrets)
.github/         workflows: ci.yml, deploy.yml, rollback.yml
```

## Desenvolvimento local

```bash
nvm use            # Node 24 (.nvmrc)
npm ci
npm run ci         # lint + typecheck + testes + build
bash scripts/test-e2e.sh   # ponta a ponta com MediaMTX e FFmpeg reais (precisa de ffmpeg)
bash scripts/test-pg.sh --e2e   # testes com PostgreSQL real (sobe um banco temporário) + ponta a ponta com banco
npm run dev -w @msh/web
npm start -w @msh/api   # após build
cp .env.example .env    # nunca versionar o .env
```

## Fluxo de branches

`feature/*` → PR para `develop` (CI) → PR `develop` → `main` (CI + deploy para produção, com aprovação no Environment).

## Documentação

| Documento | Conteúdo |
|---|---|
| [GITHUB_SETUP](docs/GITHUB_SETUP.md) | Criar repo, branches, proteções, secrets |
| [INSTALL](docs/INSTALL.md) | Instalar no servidor (a partir do tar.gz ou via GitHub Actions) |
| [OPERATION](docs/OPERATION.md) | Key do OBS, destinos, armar/desarmar, diagnóstico |
| [UPDATE](docs/UPDATE.md) | Atualizações |
| [ROLLBACK](docs/ROLLBACK.md) | Reverter versão |
| [SECURITY](docs/SECURITY.md) | Segredos, acessos e modelo de ameaças |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Arquitetura e critérios de aceite por etapa |
| [ROADMAP](docs/ROADMAP.md) | Etapas 1–7 |

## Segredos

Nunca versione senhas, tokens, stream keys ou `.env`. O CI roda `gitleaks` em todo push/PR.
