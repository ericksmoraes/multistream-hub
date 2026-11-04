# Runbook de incidentes

Comandos no servidor (com `sudo`). Para ver tudo de uma vez: `sudo msh status` e `sudo msh doctor`.
Logs: `journalctl -u msh-api -n 100`, `journalctl -u msh-mediamtx -n 100` (as keys aparecem como `***`).

## O OBS não conecta

1. `sudo msh status`: "Key do OBS: NÃO configurada" → gere a key (aba Key do OBS).
2. `journalctl -u msh-api | grep "ingest denied"` aparece na hora da tentativa → key errada no OBS: copie de novo
   (Servidor `rtmp://IP:1935`, Chave `live?user=obs&pass=...`) ou gere outra.
3. Nada no log → o pacote não chega: IP do OBS fora do firewall. `sudo ufw status | grep 1935`; para liberar outro IP:
   `sudo ufw allow from IP to any port 1935 proto tcp`.
4. `systemctl status msh-mediamtx`: se parado, `sudo systemctl start msh-mediamtx` (fora de live não há risco).

## Um destino fica em "Tentando de novo"

1. Veja o "último erro" na linha do destino (ou `sudo msh status`).
   - `Connection refused` / `timed out` → a plataforma não aceita a conexão: `sudo msh check ID` mostra se é DNS,
     conexão ou certificado. Confira o servidor do destino.
   - `Input/output error` logo após conectar, ou a plataforma recusa → **stream key errada ou expirada**, ou a live
     não está criada na plataforma. Atualize a key (Destinos > Editar).
2. Os outros destinos não são afetados. Se precisar, **Desabilitar** tira só esse destino.

## Todos os destinos caíram ao mesmo tempo

- Faixa sem "OBS publicando" → o OBS caiu ou a internet do OBS caiu. Os destinos voltam sozinhos quando o OBS
  reconectar, em até 2 min. Depois disso, arme de novo.
- OBS publicando mas todos tentando de novo → saída de internet do servidor. `sudo msh check` (todos falham no TCP?).

## O servidor reiniciou ou a API caiu no meio da live

O systemd sobe tudo sozinho, mas o motor volta **desarmado** (segurança). Entre no painel e **Arme** de novo; com o
OBS publicando, os destinos voltam em segundos. `journalctl -u msh-api -b` mostra o motivo.

## O painel não abre

| Sintoma | Causa e solução |
|---|---|
| Navegador avisa "conexão não é segura" | A CA não está instalada neste computador ([INSTALL.md](INSTALL.md), passo 2) |
| 403 Forbidden | IP do computador fora da allowlist: ajuste `ADMIN_ALLOWED_IPS` no `/etc/multistream-hub/api.env` e rode o `update.sh` (ou `sudo ufw allow from IP to any port 80,443 proto tcp` + editar `/etc/nginx/msh-allowlist.conf` e `systemctl reload nginx`) |
| Não carrega nada | `systemctl status nginx msh-api`; `sudo nginx -t` |
| "Muitas tentativas" | Aguarde 1 min. Se o IP foi banido: `sudo fail2ban-client set msh-panel unbanip IP` |
| "Usuário bloqueado" | `sudo msh user unlock NOME` |
| Perdeu o celular do 2FA | Outro admin: Usuários > Zerar 2FA. Único admin: `sudo msh user reset-2fa NOME` |
| Esqueceu a senha | `sudo msh user passwd NOME` (gera uma nova) |

## Atualização falhou

O `update.sh` volta sozinho para a versão anterior se a nova não ficar saudável. Mande a saída a partir de
`==> Ativando`. "configuração do Nginx inválida" = nada foi alterado no Nginx.

## Disco cheio

`sudo msh doctor` alerta acima de 85%. `df -h`; maiores consumidores típicos: `journalctl --vacuum-time=14d`,
`/var/backups/multistream-hub` (ajuste `BACKUP_KEEP` em `/etc/multistream-hub/backup.conf`), releases antigas
(o `msh-activate` mantém as 5 últimas).

## Suspeita de acesso indevido

1. Aba Auditoria (ou `sudo msh audit --limite 100`): logins de IPs desconhecidos, alterações inesperadas.
2. `sudo msh audit verify`: cadeia íntegra?
3. Encerre sessões (aba Usuários), troque senhas, `sudo msh token rotate`, e troque as stream keys nas plataformas
   e nos destinos.
