# Referência da API

Base: `https://IP_DO_SERVIDOR/api` (pelo Nginx) ou `http://127.0.0.1:4000` (no servidor). Corpo e respostas em JSON.

**Identificação**: cookie de sessão do painel (`POST /auth/login`) ou `Authorization: Bearer <ADMIN_API_TOKEN>`
(CLI; papel admin). Pelo navegador, toda requisição que altera algo precisa de `X-MSH-CSRF: 1` e `Origin` do próprio
site. **Papéis**: leitura (GET), operador (operar), admin (configurar). Toda requisição que altera algo vai para a
auditoria.

**Erros**: `{"error": "codigo", "message": "texto", "field"?: "campo"}`. 400 validação · 401 não identificado ·
403 sem permissão, CSRF ou 2FA pendente · 404 · 409 conflito/duplicado · 423 usuário bloqueado · 429 limite.

## Autenticação e conta

| Método e rota | Papel | Descrição |
|---|---|---|
| `GET /health` | público | `{status:"ok", service, version}` |
| `GET /auth/me` | público | `{authenticated, setupRequired, user?, mustEnroll2fa?, session?}` |
| `POST /auth/login` | público | `{username, password, totp?}` → cookie; `totp_required` quando falta o código |
| `POST /auth/logout` | sessão | Encerra a sessão |
| `POST /auth/password` | sessão | `{current, next}`; encerra as outras sessões |
| `POST /auth/2fa/setup` · `/enable` · `/disable` | sessão | `{}` → `{secret, uri}` · `{code}` · `{password, code}` (não para admin) |

## Motor

| Método e rota | Papel | Descrição |
|---|---|---|
| `GET /engine/status` | leitura | Fonte, motor, destinos (worker, health, plataforma), teste em andamento |
| `GET /engine/stream` | leitura | SSE: evento `status` com o mesmo conteúdo, quando muda |
| `POST /engine/arm` · `/engine/disarm` | operador | Arma (encerra um teste em andamento) · desarma |
| `GET /engine/ingest` · `POST /engine/ingest/rotate` | leitura · admin | Estado da key do OBS · nova key `{user, key}` (única vez) |
| `GET /engine/platforms` | leitura | Catálogo de plataformas |
| `GET /engine/preview.jpg` | leitura | Quadro atual do sinal (JPEG; 204 sem sinal) |
| `GET /engine/server` | leitura | `{localIps, publicIp}` |
| `GET /engine/security` | leitura | `{secure, issues:[{id, level, message}]}` |
| `POST /engine/pause` · `/engine/resume` | operador | Tela de intervalo · voltar ao OBS |
| `GET` · `PUT /engine/settings` | leitura · admin | IA, cortes, textos e tela de intervalo (segredos nunca voltam) |
| `GET /engine/clips` · `POST {lastSeconds: 30\|60\|120}` | leitura · operador | Cortes · corte manual |
| `GET /engine/clips/:id/file?kind=horizontal\|vertical\|thumb` | leitura | Vídeo (com Range) ou miniatura |
| `POST /engine/clips/:id/approve` · `/discard` · `PATCH {title}` | operador | Aprovar (gera posts), descartar, renomear |
| `GET /engine/social/accounts` · `PUT /engine/social/accounts/:rede` | leitura · admin | Contas (sem segredos) · configurar |
| `POST /engine/social/connect/:rede` | admin | URL de login da rede |
| `GET /social/:rede/callback` | (state) | Volta do login da rede |
| `GET /engine/social/posts` · `POST /:id/publish` · `PATCH /:id` · `POST /:id/cancel` | leitura · admin · admin · operador | Fila de posts |
| `GET` · `PUT /engine/audience/providers` | leitura · admin | Quais plataformas têm credencial · `{provider, apiKey?, clientId?, clientSecret?, remove?}` |
| `GET /engine/destinations` · `POST` | leitura · admin | Lista · cria `{name, url, streamKey, mode?, enabled?, videoBitrateKbps?}` |
| `GET` · `PATCH` · `DELETE /engine/destinations/:id` | leitura · admin* · admin | *operador pode só `{enabled}` |
| `POST /engine/destinations/:id/restart` | operador | Reinicia a conexão |
| `POST /engine/destinations/:id/check` · `POST /engine/check` | operador | Link Health Check de um · de todos |
| `GET /engine/destinations/:id/checks?hours=24` | leitura | Série de verificações |
| `GET /engine/history/sessions?limit` · `/events?limit&destination&session` | leitura | Lives · eventos |
| `POST /engine/tests` | operador** | `{source, profile, durationSeconds, targets:[{destinationId, output, confirm?}]}`; **`output:"real"` só admin |
| `GET /engine/tests` · `/current` · `/:id` · `POST /current/cancel` | leitura · operador | Relatórios, andamento, cancelar |

Nenhuma resposta contém stream keys.

## Administração (admin)

| Método e rota | Descrição |
|---|---|
| `GET /admin/users` · `POST` | Lista · cria `{username, role, password?}` → `{user, generatedPassword}` |
| `PATCH /admin/users/:id` | `{role?, disabled?, unlock?, resetPassword?, reset2fa?}` |
| `DELETE /admin/users/:id` | Remove (nunca o último admin nem a si mesmo) |
| `GET /admin/sessions` · `DELETE /admin/sessions/:id` | Sessões abertas · encerrar |
| `GET /admin/audit?limit&actor&action&since&until` | Registros (mais novos primeiro) |
| `GET /admin/audit/verify` · `GET /admin/audit.csv` | `{ok, count, brokenAt}` · exportação |
