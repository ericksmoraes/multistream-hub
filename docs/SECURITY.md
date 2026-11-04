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
- **Painel (Etapa 6)**: usuários com senha scrypt e papéis; 2FA TOTP obrigatório para admin; bloqueio por usuário (5 erros, 15 min), por IP (API e Nginx) e fail2ban; sessões com 30 min de inatividade e 12 h no total; cookie `HttpOnly; SameSite=Strict; Secure`; CSRF por Origin + cabeçalho; HTTPS obrigatório (TLS 1.2+, HSTS) com CA própria ou Let's Encrypt; CSP restrita e cabeçalhos de segurança.
- **Auditoria**: toda ação que altera algo, com hash encadeado (`msh audit verify`); retenção de 1 ano.
- **CA própria**: a chave da CA (`/etc/multistream-hub/tls/ca.key`, 600) assina o certificado do painel. Quem a obtiver pode se passar pelo painel para quem confia nela: faça backup cifrado e não a copie para outros lugares. Confira a impressão digital (`msh tls ca`) antes de instalar o `ca.crt` num computador.
- **Link Health Check**: conexões de saída só para os hosts cadastrados como destino; envia apenas o C0+C1 do handshake RTMP (nunca app, key ou publish); TLS validado com a cadeia do sistema (`rejectUnauthorized`).
- **Live Test**: publicação real só com o nome do destino digitado (validado na API); path `test` do MediaMTX só aceita publicação do próprio servidor com credencial de uso único; nunca roda com o motor armado.
- **IA e redes (1.2)**: chaves da IA, apps e tokens das redes gravados cifrados; nunca devolvidos pela API. O login das redes volta por `/api/social/<rede>/callback` validado por `state` aleatório de uso único (10 min) com PKCE no X. Quadros, transcrição e títulos dos cortes são enviados ao provedor de IA escolhido (Claude/OpenAI); com Ollama tudo fica no servidor. Por padrão nada é publicado sem aprovação.
- **Contagem de público (1.1)**: chave do YouTube e aplicativos da Twitch/Kick gravados cifrados (mesma chave das stream keys), só leitura de dados públicos, nunca devolvidos pela API.
- **IP de internet (1.1)**: descoberto consultando `https://api.ipify.org` (cache de 15 min). Para não consultar, `PUBLIC_IP_LOOKUP=off` no `api.env`.
- **Tela do OBS (1.1)**: um quadro-chave do sinal, gerado sob demanda por um FFmpeg separado que lê do MediaMTX local; acessível só a usuários logados.
- **Backup (Etapa 7)**: arquivo cifrado (AES-256, senha aleatória de 256 bits em `backup.conf`, 600) com assinatura HMAC verificada antes de qualquer restauração; a senha precisa ser guardada fora do servidor. Cópias remotas via rclone ou pasta montada.
- **Backup (o que guardar)**: o banco guarda as keys cifradas; sem o `STREAM_KEY_ENCRYPTION_KEY` (em `api.env`) elas não podem ser recuperadas. Faça backup dos dois, separadamente.
- **Pendente (Etapa 6)**: autenticação, brute force, CSRF, rate limiting, sessões, auditoria, TLS, hardening final.

Reporte vulnerabilidades de forma privada ao mantenedor do repositório.
