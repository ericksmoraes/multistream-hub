# Atualização

1. Merge em `main` (ou *Run workflow* em **Deploy**).
2. O workflow roda CI, empacota `<AAAAMMDDHHMMSS-sha>.tar.gz`, envia via SCP, confere SHA-256, extrai em `releases/`,
   instala dependências de produção (`npm ci --omit=dev`) e chama `msh-activate`.
3. `msh-activate`: troca o symlink `current` atomicamente → migrações (se houver) → `systemctl restart msh-api` →
   health check (30 s). Falhou ⇒ volta sozinho para a release anterior.
4. Mantém as 5 últimas releases.

**Lives em andamento:** se houver `/run/multistream-hub/live.lock`, o deploy aborta. Use `force` apenas se aceitar
interromper os destinos. O MediaMTX nunca é reiniciado pelo deploy.

**Atualizar a infraestrutura** (units, nginx, mediamtx.yml): faça `git pull` no servidor e rode `bootstrap.sh` novamente (idempotente).

## Atualização local (sem GitHub), a partir de um tar.gz

```bash
tar -xzf multistream-hub-etapaN.tar.gz -C /opt/src-novo && cd /opt/src-novo/multistream-hub
sudo ./deploy/scripts/update.sh
```

O `update.sh` recusa rodar durante uma live. Ele: (1) sincroniza `api.env` (só acrescenta variáveis novas, como
`ADMIN_API_TOKEN`), units systemd, `msh-activate`, sudoers e a CLI `msh`; (2) compila e ativa a release, com
health check e rollback automático; (3) aplica o `mediamtx.yml` e reinicia o MediaMTX **só se ele mudou**,
voltando ao arquivo anterior se o MediaMTX não subir.

> O caminho via GitHub Actions (`remote-release.sh`) atualiza só a aplicação, não a configuração do sistema.
