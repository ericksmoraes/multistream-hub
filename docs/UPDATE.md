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
