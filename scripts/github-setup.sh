#!/usr/bin/env bash
# Configura o repositório no GitHub (requer GitHub CLI autenticado: `gh auth login`).
#
#   ./scripts/github-setup.sh OWNER/multistream-hub [--public]
#
# Cria o repo, branches main/develop, proteção de branches e o Environment "production".
# Os secrets de deploy são solicitados de forma interativa (nunca ficam no shell history).
set -euo pipefail

REPO="${1:?uso: $0 OWNER/repo [--public]}"
VIS="--private"; [ "${2:-}" = "--public" ] && VIS="--public"
command -v gh >/dev/null || { echo "Instale o GitHub CLI: https://cli.github.com" >&2; exit 1; }

if ! gh repo view "$REPO" >/dev/null 2>&1; then
  gh repo create "$REPO" "$VIS" --source=. --remote=origin --push
else
  git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"
  git push -u origin main
fi

git show-ref --verify --quiet refs/heads/develop || git branch develop main
git push -u origin develop

protect() {
  gh api -X PUT "repos/$REPO/branches/$1/protection" --input - <<JSON
{
  "required_status_checks": { "strict": true, "contexts": ["build-test", "deploy-sim", "shellcheck", "secrets-scan"] },
  "enforce_admins": false,
  "required_pull_request_reviews": { "required_approving_review_count": ${APPROVALS:-0} },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
}
protect main || echo "AVISO: proteção de branch indisponível neste plano/visibilidade (repos privados no GitHub Free não suportam)."
protect develop || true

gh api -X PUT "repos/$REPO/environments/production" >/dev/null
echo "Environment 'production' criado. Adicione revisores obrigatórios em Settings > Environments."

for s in DEPLOY_HOST DEPLOY_USER DEPLOY_PORT; do
  read -rp "$s: " v
  [ -n "$v" ] && printf '%s' "$v" | gh secret set "$s" --env production --repo "$REPO"
done
read -rp "Caminho da chave PRIVADA SSH de deploy: " keyfile
gh secret set DEPLOY_SSH_KEY --env production --repo "$REPO" < "$keyfile"
read -rp "Saída de 'ssh-keyscan -p PORTA HOST' (cole 1 linha ed25519): " kh
printf '%s' "$kh" | gh secret set DEPLOY_KNOWN_HOSTS --env production --repo "$REPO"
echo "Concluído."
