# Instalação (Ubuntu Server 24.04 LTS, nativa)

## 1. Preparar o servidor (uma vez)

No servidor, como root (ou com sudo), a partir de um clone do repositório:

```bash
git clone https://github.com/SEU_USUARIO/multistream-hub.git && cd multistream-hub
sudo ADMIN_IPS="203.0.113.10/32" \
     OBS_IPS="203.0.113.20/32" \
     DEPLOY_PUBKEY="$(cat msh_deploy.pub)" \
     MEDIAMTX_VERSION=latest \
     ./deploy/scripts/bootstrap.sh
```

| Variável | Obrigatória | Descrição |
|---|---|---|
| `ADMIN_IPS` | sim | CIDRs com acesso ao painel (Nginx + UFW) |
| `DEPLOY_PUBKEY` | sim | chave pública SSH do deploy |
| `OBS_IPS` | recomendado | CIDRs que podem publicar na porta 1935; vazio = porta fechada |
| `NODE_MAJOR` | não | padrão 24 |
| `MEDIAMTX_VERSION` | não | `latest` ou tag fixa (**fixe em produção**); o download é verificado por SHA-256 |
| `SSH_PORT` | não | padrão 22 |

O bootstrap instala Node.js, FFmpeg, PostgreSQL, Nginx, MediaMTX, UFW e fail2ban; cria os usuários
`multistream` e `msh-deploy`; gera `/etc/multistream-hub/api.env` com segredos aleatórios; instala units systemd,
o ativador `msh-activate` e o sudoers restrito. É idempotente.

> O SSH permanece aberto na porta configurada (runners do GitHub usam IPs dinâmicos). Proteções: autenticação só por chave
> (desative senha em `sshd_config`), fail2ban e usuário de deploy sem privilégios.

## 2. Configurar o GitHub
Siga [GITHUB_SETUP.md](GITHUB_SETUP.md).

## 3. Primeiro deploy
GitHub → Actions → **Deploy** → *Run workflow* (ou push em `main`). Aprove no Environment `production`.
Verifique no servidor:

```bash
systemctl status msh-api msh-mediamtx
curl -s http://127.0.0.1:4000/health
journalctl -u msh-api -f
```

## 4. Acesso
`http://IP_DO_SERVIDOR/` a partir de um IP da allowlist. TLS (HTTPS) é implementado na Etapa 6; até lá, acesse apenas por rede confiável/VPN.
