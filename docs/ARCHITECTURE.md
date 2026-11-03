# Arquitetura

## Componentes

| Componente | Função | Execução |
|---|---|---|
| MediaMTX | Ingestão RTMP do OBS (porta 1935, auth por stream key própria) | `msh-mediamtx.service` |
| API + motor | Gestão de destinos, supervisão de processos FFmpeg, health check, live test | `msh-api.service` |
| FFmpeg | Um processo isolado por destino (passthrough `-c copy` quando compatível; transcode opcional) | filho do motor |
| PostgreSQL | Destinos (stream keys criptografadas), histórico, falhas, auditoria | serviço do SO |
| Nginx | Serve o painel, proxy `/api`, allowlist de IPs | serviço do SO |
| Painel | React + TS (SPA estática) | servido pelo Nginx |

## Separação painel × ingestão

O painel (80/443) e a ingestão (1935) são portas, serviços e regras de firewall diferentes.
A ingestão **não** passa pelo Nginx e é liberada apenas para o IP do OBS.

## Layout no servidor

```
/opt/multistream-hub/
  releases/<AAAAMMDDHHMMSS-sha>/   releases imutáveis (apps/api/dist, apps/web/dist, deploy/)
  current -> releases/<...>         symlink atômico
  incoming/                         upload temporário dos tarballs
  .previous                         nome da release anterior (para rollback)
/etc/multistream-hub/api.env        segredos (root:multistream 0640) — fora do repositório
/etc/multistream-hub/mediamtx.yml
/usr/local/sbin/msh-activate        ativador/rollback (root), único comando permitido via sudo ao usuário de deploy
```

## Usuários e privilégios

- `multistream`: usuário de sistema sem login; executa API e MediaMTX (units com hardening systemd).
- `msh-deploy`: recebe o SSH do GitHub Actions; escreve apenas em `releases/` e `incoming/`; `sudo` restrito a `msh-activate`.

## Regras de deploy (protegem lives em andamento)

1. O deploy **nunca** reinicia `msh-mediamtx` (a ingestão não cai).
2. Se existir `/run/multistream-hub/live.lock` (o motor o criará na Etapa 2 durante lives), o deploy aborta (exit 3) a menos que `force` seja marcado.
3. Health check pós-deploy; falha ⇒ **rollback automático** para a release anterior.
4. Migrações devem ser retrocompatíveis com a release anterior (expand → migrate → contract).

> Nota para a Etapa 2: reiniciar `msh-api` mata os FFmpeg filhos. Por isso o `live.lock` existe; na Etapa 2 avaliaremos
> separar o supervisor de FFmpeg em unit própria para atualizações sem interromper lives.

## Critérios de aceite — Etapa 1

| # | Critério | Como verificar |
|---|---|---|
| 1 | Repositório organizado, README, `.gitignore`, `.env.example` | revisão do repo |
| 2 | Nenhum segredo versionado; `.env*` ignorado; gitleaks no CI | job `secrets-scan` |
| 3 | Branches `main` e `develop` + proteção | `scripts/github-setup.sh` |
| 4 | CI valida lint, tipos, testes, build e shell scripts | job `build-test`, `shellcheck` |
| 5 | Deploy via Actions + SSH para Ubuntu, sem Docker, com systemd | workflow `Deploy` |
| 6 | Credenciais apenas em GitHub Secrets (Environment `production`) | docs/GITHUB_SETUP.md |
| 7 | Rollback manual (workflow) e automático (health check) | workflow `Rollback`; job `deploy-sim` (`scripts/test-deploy-local.sh`) simula deploy, rollback automático/manual e live lock |
| 8 | Instalação e atualização documentadas | INSTALL, UPDATE, ROLLBACK |
