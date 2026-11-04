# Segurança

- **Segredos**: somente em GitHub Secrets (deploy) e `/etc/multistream-hub/api.env` (0640, root:multistream). `.gitignore` bloqueia `.env*`, chaves e `.pem`; gitleaks no CI.
- **Stream keys de destino**: cifradas em repouso (AES-256-GCM, `STREAM_KEY_ENCRYPTION_KEY`) no PostgreSQL; duplicados detectados por HMAC (subchave derivada), nunca pela key; nunca devolvidas pela API; trocadas por `***` nos logs do FFmpeg; lidas pela CLI sem eco e nunca por argumento.
- **Key do OBS**: gerada pelo sistema (~190 bits), mostrada uma única vez, guardada só como hash scrypt; rotação sem reiniciar o MediaMTX.
- **MediaMTX**: toda ação passa pela API (auth HTTP em loopback). Só `publish` no path `live` com a key; `read`/`api` só de loopback; demais ações negadas; só RTMP habilitado.
- **Limitação conhecida**: a URL completa do destino (com a key) é argumento do processo FFmpeg e fica visível em `ps` para root e para o usuário `multistream`. Em servidores com outros usuários, monte o `/proc` com `hidepid=2`.
- **Deploy**: chave SSH dedicada; `known_hosts` pinado; usuário `msh-deploy` sem root; `sudo` só para `msh-activate`, que valida o nome da release; tarball verificado por SHA-256; Environment com aprovação.
- **Runtime**: usuário `multistream` sem login; units com `NoNewPrivileges`, `ProtectSystem=strict`, etc.
- **Rede**: UFW deny-by-default; painel só para `ADMIN_IPS` (UFW + Nginx); ingestão 1935 só para `OBS_IPS`; fail2ban no SSH.
- **API de controle**: `/api/engine/*` exige `ADMIN_API_TOKEN` (CLI, comparação em tempo constante) ou sessão do painel, além da allowlist de IPs do Nginx.
- **Painel (provisório até a Etapa 6)**: login com o `ADMIN_API_TOKEN`; sessão de 12 h em cookie `HttpOnly; SameSite=Strict` (`Secure` quando atrás de HTTPS); no banco só o SHA-256 da sessão; mutações exigem `X-MSH-CSRF: 1`; 5 erros de login por minuto bloqueiam o IP. **Sem TLS até a Etapa 6**: o cookie trafega em texto na rede, então use o painel só pela rede interna.
- **Link Health Check**: conexões de saída só para os hosts cadastrados como destino; envia apenas o C0+C1 do handshake RTMP (nunca app, key ou publish); TLS validado com a cadeia do sistema (`rejectUnauthorized`).
- **Live Test**: publicação real só com o nome do destino digitado (validado na API); path `test` do MediaMTX só aceita publicação do próprio servidor com credencial de uso único; nunca roda com o motor armado.
- **Backup**: o banco guarda as keys cifradas; sem o `STREAM_KEY_ENCRYPTION_KEY` (em `api.env`) elas não podem ser recuperadas. Faça backup dos dois, separadamente.
- **Pendente (Etapa 6)**: autenticação, brute force, CSRF, rate limiting, sessões, auditoria, TLS, hardening final.

Reporte vulnerabilidades de forma privada ao mantenedor do repositório.
