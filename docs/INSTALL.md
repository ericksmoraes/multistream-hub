# Instalação do zero

Servidor: **Ubuntu Server 24.04 LTS**, com acesso à internet para baixar pacotes. Recomendações de tamanho em
[CAPACITY.md](CAPACITY.md).

## 1. Enviar o pacote e instalar

Do seu computador:

```bash
scp multistream-hub-1.0.0.tar.gz USUARIO@IP_DO_SERVIDOR:~/
```

No servidor:

```bash
sudo mkdir -p /opt/multistream-hub-src
sudo tar -xzf ~/multistream-hub-1.0.0.tar.gz -C /opt/multistream-hub-src
cd /opt/multistream-hub-src/multistream-hub
sudo ADMIN_IPS="10.20.30.7/32" OBS_IPS="10.20.30.7/32" ./deploy/scripts/install.sh
```

| Variável | Obrigatória | Descrição |
|---|---|---|
| `ADMIN_IPS` | sim | IPs/CIDRs que abrem o painel (Nginx e firewall), separados por vírgula |
| `OBS_IPS` | recomendado | IPs/CIDRs do OBS (porta 1935). Vazio = porta fechada |
| `SSH_PORT` | se não for 22 | **Informe se o SSH usa outra porta**, senão o firewall pode bloquear seu acesso |
| `TLS_EXTRA_SANS` | não | Nomes/IPs extras no certificado do painel (ex.: `painel.local,192.168.0.10`) |
| `MEDIAMTX_VERSION` | não | Padrão `v1.21.3` (a validada); download conferido por SHA-256 |

O `install.sh` faz o bootstrap (pacotes, Node.js 24, PostgreSQL, Nginx, MediaMTX, usuários de sistema, firewall,
fail2ban, CA própria e HTTPS, backups diários) e a primeira release. Pode ser executado de novo sem problema.

## 2. Primeiro acesso

```bash
sudo msh user add SEU_NOME --role admin     # pede a senha (Enter vazio gera uma)
sudo msh tls ca                              # impressão digital da CA do painel
sudo msh backup senha                        # GUARDE esta senha fora do servidor
```

No computador que vai abrir o painel:

1. Baixe `http://IP_DO_SERVIDOR/ca.crt`, confira a impressão digital com a mostrada por `msh tls ca` e instale como
   autoridade raiz confiável (Windows: duplo clique > Instalar > Máquina local > "Autoridades de Certificação Raiz
   Confiáveis"; macOS: Acesso às Chaves > Sistema > "Sempre confiar"; Linux: importe nas configurações do navegador).
2. Abra `https://IP_DO_SERVIDOR/`, entre e ative o 2FA.

## 3. Configurar a transmissão

1. Aba **Key do OBS** > Gerar key. No OBS: Configurações > Transmissão > Serviço Personalizado, com o servidor e a
   chave mostrados.
2. Aba **Destinos** > Adicionar destino (escolha a plataforma; a key fica cifrada).
3. Aba **Teste** > teste interno de 30 s; depois, se quiser, um teste real numa live não listada.

## 4. Conferir

```bash
sudo msh doctor        # configuração de segurança e saúde
sudo msh acceptance    # roteiro de aceite completo, com relatório
```

## Opcional

- Cópias do backup fora do servidor (OneDrive, S3, SMB, NFS…): [BACKUP.md](BACKUP.md).
- Domínio público com Let's Encrypt: `sudo msh-tls letsencrypt painel.seudominio.com voce@email.com`.
- SSH só com chave: em `/etc/ssh/sshd_config`, `PasswordAuthentication no` (confirme antes que a sua chave funciona).
