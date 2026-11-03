# Configuração do GitHub

## Automático
```bash
gh auth login
./scripts/github-setup.sh SEU_USUARIO/multistream-hub
```
Cria o repositório (privado), as branches `main` e `develop`, a proteção de branches (checks `build-test`,
`deploy-sim`, `shellcheck`, `secrets-scan`), o Environment `production` e solicita os secrets.

> Proteção de branch em repositório **privado** exige plano pago (Pro/Team). No plano Free, o script avisa e segue.
> `APPROVALS=1 ./scripts/github-setup.sh ...` exige 1 aprovação em PRs (use quando houver mais de uma pessoa).

## Secrets (Environment `production`)

| Secret | Conteúdo |
|---|---|
| `DEPLOY_HOST` | IP ou DNS do servidor |
| `DEPLOY_PORT` | porta SSH (opcional; padrão 22) |
| `DEPLOY_USER` | `msh-deploy` |
| `DEPLOY_SSH_KEY` | chave **privada** dedicada ao deploy |
| `DEPLOY_KNOWN_HOSTS` | saída de `ssh-keyscan -p PORTA HOST` (evita MITM) |

Gerar a chave (somente para deploy): `ssh-keygen -t ed25519 -f msh_deploy -C github-deploy -N ""`.
A pública vai para o bootstrap (`DEPLOY_PUBKEY`); a privada vira o secret; apague o arquivo local depois.

## Environment `production`
Em *Settings → Environments → production*, adicione **Required reviewers** e restrinja a branch `main`.
Assim todo deploy exige aprovação explícita.

## Fluxo
`feature/*` → PR → `develop` → PR → `main` → Deploy (com aprovação).
