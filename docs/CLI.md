# Referência da CLI `msh`

Executar no servidor como root (`sudo msh ...`). A CLI usa a API com o token do `api.env` e aparece na auditoria
como `cli(root)`. `sudo msh help` mostra o resumo.

## Motor e transmissão

| Comando | Faz |
|---|---|
| `msh status` | Fonte, motor e cada destino (estado, bitrate, fps, link, último erro) |
| `msh arm` / `msh disarm` | Arma/desarma. `msh arm` avisa se algum destino está com o link fora (`--yes` não pergunta) |
| `msh ingest rotate` | Nova key do OBS (mostrada uma vez) |
| `msh history` | Últimas lives |
| `msh plataformas` | Servidores das plataformas e onde achar a key |

## Destinos

| Comando | Faz |
|---|---|
| `msh dest list` | Lista (sem keys) |
| `msh dest add --name N --url URL [--mode auto\|copy\|transcode] [--bitrate KBPS] [--disabled]` | Cria; pede a key sem mostrar |
| `msh dest key ID` | Troca a key |
| `msh dest set ID [--name] [--url] [--mode] [--bitrate]` | Altera |
| `msh dest enable\|disable\|restart\|rm ID` | Habilita, desabilita, reinicia a conexão, remove |

## Verificação e testes

| Comando | Faz |
|---|---|
| `msh check [ID]` | Link Health Check por etapa (DNS, TCP, TLS, RTMP) |
| `msh test --dest ID[:interno\|twitch\|real] [...] [--fonte sintetica\|obs] [--perfil 720p30\|1080p30\|1080p60] [--duracao S]` | Live Test com relatório (`real` pede para digitar o nome) |
| `msh test ultimo` / `msh test lista` / `msh test cancelar` | Último relatório, histórico, cancelar |

## Usuários e segurança

| Comando | Faz |
|---|---|
| `msh user list` | Usuários do painel |
| `msh user add NOME --role admin\|operator\|viewer` | Cria (pede a senha; vazio gera uma) |
| `msh user role NOME PAPEL` · `msh user disable\|enable\|unlock NOME` | Papel, desativar, reativar, desbloquear |
| `msh user passwd NOME` · `msh user reset-2fa NOME` · `msh user rm NOME` | Senha nova, zerar 2FA, remover |
| `msh sessions [encerrar ID]` | Sessões abertas no painel |
| `msh audit [--usuario U] [--acao A] [--limite N]` · `msh audit verify` | Auditoria e verificação da cadeia |
| `msh token rotate` | Novo token da CLI (reinicia a API; recusado durante live) |
| `msh tls ca` | CA do painel: caminho, impressão digital, validade |
| `msh-tls renew` · `msh-tls letsencrypt DOMINIO EMAIL` | Renovar certificado · passar a usar Let's Encrypt |

## Manutenção

| Comando | Faz |
|---|---|
| `msh doctor` | Checagem de segurança e saúde (só aponta, não altera) |
| `msh acceptance` | Roteiro de aceite completo; relatório em `/root/msh-aceite-*.txt` |
| `msh backup [lista\|config\|senha]` | Backup agora, lista, configuração, senha |
| `msh backup remoto add\|rm DESTINO` · `msh backup remoto testar` | Cópias fora do servidor ([BACKUP.md](BACKUP.md)) |
| `msh restore ARQUIVO [--sim]` | Restaurar (ou só conferir) um backup |
| `msh-activate --rollback [RELEASE]` | Voltar para uma release anterior |
