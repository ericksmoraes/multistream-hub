# Segurança

- **Segredos**: somente em GitHub Secrets (deploy) e `/etc/multistream-hub/api.env` (0640, root:multistream). `.gitignore` bloqueia `.env*`, chaves e `.pem`; gitleaks no CI.
- **Stream keys**: nunca em logs; armazenadas criptografadas (AES-256-GCM) a partir da Etapa 3/6.
- **Deploy**: chave SSH dedicada; `known_hosts` pinado; usuário `msh-deploy` sem root; `sudo` só para `msh-activate`, que valida o nome da release; tarball verificado por SHA-256; Environment com aprovação.
- **Runtime**: usuário `multistream` sem login; units com `NoNewPrivileges`, `ProtectSystem=strict`, etc.
- **Rede**: UFW deny-by-default; painel só para `ADMIN_IPS` (UFW + Nginx); ingestão 1935 só para `OBS_IPS`; fail2ban no SSH.
- **Pendente (Etapa 6)**: autenticação, brute force, CSRF, rate limiting, sessões, auditoria, TLS, hardening final.

Reporte vulnerabilidades de forma privada ao mantenedor do repositório.
