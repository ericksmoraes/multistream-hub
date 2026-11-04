# Backup e restauração

## O que entra no backup

Um arquivo cifrado (`msh-AAAAMMDD-HHMMSS.tar.enc`, AES-256 com senha) e uma assinatura (`.mac`), contendo:
o banco inteiro (destinos com keys cifradas, histórico, testes, usuários, auditoria), o `api.env` (inclui a chave
que abre as stream keys), os certificados (inclui a CA) e o `mediamtx.yml`.

- **Automático**: todo dia às 04:00 (`msh-backup.timer`), guardando os últimos 14 dias em
  `/var/backups/multistream-hub`.
- **Senha**: gerada na instalação, em `/etc/multistream-hub/backup.conf`. Veja com `sudo msh backup senha` e
  **guarde num gerenciador de senhas fora do servidor**: sem ela, o backup não abre.
- O `msh doctor` alerta se o último backup tiver mais de 36 h. Sucesso e falha aparecem na Auditoria.

## Comandos

```bash
sudo msh backup              # gera agora (e envia às cópias configuradas)
sudo msh backup lista        # backups locais e o último bem-sucedido
sudo msh backup config       # configuração (sem a senha)
sudo msh restore ARQUIVO --sim   # confere se o backup abre, sem alterar nada
sudo msh restore ARQUIVO         # restaura (pede para digitar RESTAURAR; nunca durante live)
```

A restauração confere a assinatura antes de abrir (backup alterado ou senha errada = nada é feito), guarda os
arquivos atuais em `/var/backups/multistream-hub/pre-restore-*`, restaura e confere a API. Depois:
`sudo msh status` e `sudo msh audit verify`.

## Cópias fora do servidor

Um backup só no próprio servidor não sobrevive à perda do disco. Acrescente uma ou mais cópias:

### Pasta de rede montada (NFS ou SMB)

Monte a pasta (por exemplo em `/mnt/backup-msh`, via `/etc/fstab`) e:

```bash
sudo msh backup remoto add /mnt/backup-msh
sudo msh backup remoto testar
```

### Nuvem e outros (rclone): OneDrive, Google Drive, S3 (AWS, Backblaze, Wasabi), SMB, SFTP…

1. Configure um "remote" do rclone como root: `sudo rclone config` (assistente interativo).
   - **OneDrive / Google Drive**: o servidor não tem navegador. No assistente, responda "No" para
     "Use web browser to automatically authenticate?" e rode o comando mostrado (`rclone authorize "onedrive"`) num
     computador com o rclone instalado; cole o resultado de volta no servidor.
   - **S3 / Backblaze / Wasabi**: informe access key, secret key, região e endpoint.
   - **SMB** (compartilhamento Windows): host, usuário e senha.
2. Acrescente o destino (`remote:pasta`) e teste:

```bash
sudo msh backup remoto add onedrive:Backups/multistream
sudo msh backup remoto testar
```

Remover: `sudo msh backup remoto rm onedrive:Backups/multistream`. A retenção de 14 dias vale também nas cópias.

## Recuperar num servidor novo (perda total)

1. Instale do zero ([INSTALL.md](INSTALL.md)) com os mesmos `ADMIN_IPS`/`OBS_IPS`.
2. Copie o backup e o `.mac` para o servidor e coloque a senha original em `/etc/multistream-hub/backup.conf`
   (linha `BACKUP_PASSPHRASE=`).
3. `sudo msh restore /caminho/msh-....tar.enc` e confira com `sudo msh status`, `sudo msh audit verify`.

> A restauração volta o banco inteiro ao momento do backup, inclusive a auditoria; a própria restauração fica
> registrada logo em seguida (`backup.restored`).
4. A CA volta com o backup: os computadores que já confiavam nela continuam confiando. Se o IP mudou, o certificado
   do painel é reemitido sozinho na renovação (`sudo msh-tls renew`).
