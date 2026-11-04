# Instalação (Ubuntu Server 24.04 LTS, nativa)

## Opção A — Sem GitHub (a partir do tar.gz)

```bash
# 1. Do seu PC, envie o pacote ao servidor
scp multistream-hub-etapa1.tar.gz USUARIO@IP_DO_SERVIDOR:~/

# 2. No servidor
tar -xzf multistream-hub-etapa1.tar.gz && cd multistream-hub
sudo ADMIN_IPS="SEU.IP.PUBLICO/32" OBS_IPS="IP.DO.OBS/32" ./deploy/scripts/install.sh

# 3. Teste
curl -s http://127.0.0.1:4000/health
systemctl status msh-api msh-mediamtx
```

- `ADMIN_IPS`: IPs que acessam o painel (Nginx + firewall). `OBS_IPS`: IPs que publicam na porta 1935 (vazio = porta fechada).
- **Cuidado com o firewall:** o UFW libera o SSH na porta 22 (ou `SSH_PORT=...`) e o painel só para `ADMIN_IPS`.
- Opcional: `MEDIAMTX_VERSION=vX.Y.Z` para fixar a versão (padrão: v1.21.3, a versão validada com o mediamtx.yml; download verificado por SHA-256).
- **Atualizar:** extraia o novo tar.gz em outra pasta e rode `sudo ./deploy/scripts/update.sh`
  (health check + rollback automático). Use `--force` para atualizar durante uma live. Se `deploy/` mudou
  (units, nginx, mediamtx), rode `sudo ADMIN_IPS=... ./deploy/scripts/bootstrap.sh` antes (é idempotente).
- **Rollback manual:** `sudo msh-activate --rollback`.

## Opção B — Com GitHub Actions

## 1. Preparar o servidor (uma vez)

No servidor, como root (ou com sudo), a partir de um clone do repositório:

```bash
git clone https://github.com/SEU_USUARIO/multistream-hub.git && cd multistream-hub
sudo ADMIN_IPS="203.0.113.10/32" \
     OBS_IPS="203.0.113.20/32" \
     DEPLOY_PUBKEY="$(cat msh_deploy.pub)" \
     MEDIAMTX_VERSION=v1.21.3 \
     ./deploy/scripts/bootstrap.sh
```

| Variável | Obrigatória | Descrição |
|---|---|---|
| `ADMIN_IPS` | sim | CIDRs com acesso ao painel (Nginx + UFW) |
| `DEPLOY_PUBKEY` | só na Opção B | chave pública SSH do deploy |
| `OBS_IPS` | recomendado | CIDRs que podem publicar na porta 1935; vazio = porta fechada |
| `NODE_MAJOR` | não | padrão 24 |
| `MEDIAMTX_VERSION` | não | padrão `v1.21.3` (validada com o `mediamtx.yml`); `latest` também funciona; download verificado por SHA-256 |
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

## Depois de instalar

Gere a key do OBS, cadastre os destinos e transmita: veja [OPERATION.md](OPERATION.md) (`sudo msh status`).

## Primeiro acesso ao painel (Etapa 6 em diante)

1. `sudo msh user add SEU_NOME --role admin` (cria o primeiro administrador).
2. Instale a CA do painel no seu computador (`http://IP_DO_SERVIDOR/ca.crt`; confira com `sudo msh tls ca`).
3. Abra `https://IP_DO_SERVIDOR/`, entre e ative o 2FA.
4. `sudo msh doctor` para conferir a configuração de segurança.
