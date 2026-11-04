# Atualização e rollback

## Atualizar (sempre fora de live)

```bash
sudo rm -rf /opt/multistream-hub-src/multistream-hub
sudo tar -xzf ~/multistream-hub-X.Y.Z.tar.gz -C /opt/multistream-hub-src
cd /opt/multistream-hub-src/multistream-hub
sudo ./deploy/scripts/update.sh
```

O `update.sh`:

1. recusa rodar se houver live ou teste com envio externo (`live.lock`);
2. sincroniza o sistema: acrescenta variáveis novas ao `api.env` (nunca sobrescreve), atualiza units, CLI, Nginx
   (testado com `nginx -t`; se inválido, mantém o anterior e para), TLS, fail2ban e timers;
3. compila e cria a release em `/opt/multistream-hub/releases/`;
4. ativa com o `msh-activate`: migrações → troca de release → reinício da API → health check, com volta automática
   para a release anterior se algo falhar;
5. aplica o `mediamtx.yml` e reinicia o MediaMTX só se ele mudou (voltando ao anterior se não subir).

Depois de atualizar: `sudo msh doctor` e, se quiser, `sudo msh acceptance`.

## Rollback

```bash
ls /opt/multistream-hub/releases
sudo msh-activate --rollback                      # volta para a release anterior
sudo msh-activate --rollback 20261104120358-96ab359
```

O rollback troca o **código**, não os dados. As migrações são aditivas, então a release anterior funciona com o banco
atual. Para voltar também os dados, use um backup: [BACKUP.md](BACKUP.md).
