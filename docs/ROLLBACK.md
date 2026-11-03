# Rollback

## Automático
Se a nova release não ficar saudável em 30 s, `msh-activate` reverte para a anterior e o workflow termina com erro (exit 2).
Exit 4 = a reversão também falhou: intervenção manual.

## Manual (workflow)
Actions → **Rollback** → *Run workflow*. Deixe `release` vazio para voltar à anterior, ou informe um nome listado no log.

## Manual (servidor)
```bash
ls /opt/multistream-hub/releases
sudo msh-activate --rollback                      # anterior
sudo msh-activate --rollback 20260101120000-abc1234
```

## Banco de dados
O rollback reverte **código**, não dados. Por isso as migrações devem ser retrocompatíveis
(adicionar antes de remover/renomear; remover só em release posterior). Migrações destrutivas exigem backup prévio (`pg_dump`).
