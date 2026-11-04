# Registro por etapa: arquitetura e critérios de aceite

> Histórico das Etapas 1 a 7 como foram aprovadas e entregues. A visão consolidada e atual está em [ARCHITECTURE.md](ARCHITECTURE.md).


## Componentes

| Componente | Função | Execução |
|---|---|---|
| MediaMTX | Ingestão RTMP do OBS (porta 1935, auth por stream key própria) | `msh-mediamtx.service` |
| API + motor | Gestão de destinos, supervisão de processos FFmpeg, health check, live test | `msh-api.service` |
| FFmpeg | Um processo isolado por destino (passthrough `-c copy` quando compatível; transcode opcional) | filho do motor |
| PostgreSQL | Destinos (stream keys criptografadas), histórico, falhas, auditoria | serviço do SO |
| Nginx | Serve o painel, proxy `/api`, allowlist de IPs | serviço do SO |
| Painel | React + TS (SPA estática) | servido pelo Nginx |

## Separação painel × ingestão

O painel (80/443) e a ingestão (1935) são portas, serviços e regras de firewall diferentes.
A ingestão **não** passa pelo Nginx e é liberada apenas para o IP do OBS.

## Layout no servidor

```
/opt/multistream-hub/
  releases/<AAAAMMDDHHMMSS-sha>/   releases imutáveis (apps/api/dist, apps/web/dist, deploy/)
  current -> releases/<...>         symlink atômico
  incoming/                         upload temporário dos tarballs
  .previous                         nome da release anterior (para rollback)
/etc/multistream-hub/api.env        segredos (root:multistream 0640) — fora do repositório
/etc/multistream-hub/mediamtx.yml
/usr/local/sbin/msh-activate        ativador/rollback (root), único comando permitido via sudo ao usuário de deploy
```

## Usuários e privilégios

- `multistream`: usuário de sistema sem login; executa API e MediaMTX (units com hardening systemd).
- `msh-deploy`: recebe o SSH do GitHub Actions; escreve apenas em `releases/` e `incoming/`; `sudo` restrito a `msh-activate`.

## Regras de deploy (protegem lives em andamento)

1. O deploy **nunca** reinicia `msh-mediamtx` (a ingestão não cai).
2. Se existir `/run/multistream-hub/live.lock` (o motor o criará na Etapa 2 durante lives), o deploy aborta (exit 3) a menos que `force` seja marcado.
3. Health check pós-deploy; falha ⇒ **rollback automático** para a release anterior.
4. Migrações devem ser retrocompatíveis com a release anterior (expand → migrate → contract).

> Reiniciar `msh-api` encerra os FFmpeg filhos. Por isso o motor cria o `live.lock` durante lives e o deploy o respeita.
> Separar o supervisor de FFmpeg em unit própria (para atualizar sem interromper lives) fica avaliado para a Etapa 7.

## Critérios de aceite — Etapa 1

| # | Critério | Como verificar |
|---|---|---|
| 1 | Repositório organizado, README, `.gitignore`, `.env.example` | revisão do repo |
| 2 | Nenhum segredo versionado; `.env*` ignorado; gitleaks no CI | job `secrets-scan` |
| 3 | Branches `main` e `develop` + proteção | `scripts/github-setup.sh` |
| 4 | CI valida lint, tipos, testes, build e shell scripts | job `build-test`, `shellcheck` |
| 5 | Deploy via Actions + SSH para Ubuntu, sem Docker, com systemd | workflow `Deploy` |
| 6 | Credenciais apenas em GitHub Secrets (Environment `production`) | docs/GITHUB_SETUP.md |
| 7 | Rollback manual (workflow) e automático (health check) | workflow `Rollback`; job `deploy-sim` (`scripts/test-deploy-local.sh`) simula deploy, rollback automático/manual e live lock |
| 8 | Instalação e atualização documentadas | INSTALL, UPDATE, ROLLBACK |

## Etapa 2 — ingestão e motor de distribuição

```
OBS ─RTMP:1935─▶ MediaMTX (path "live") ──────────────▶ Motor (msh-api)
                   │ auth HTTP ─▶ 127.0.0.1:4001          │ estado da fonte ◀─ API MediaMTX 127.0.0.1:9997
                   │ (decide a API: hash da key)          ├─ ffmpeg destino A (copy|transcode) ─▶ plataforma A
                   ▼                                       ├─ ffmpeg destino B ─────────────────▶ plataforma B
             só "live" existe; outros paths recusados     └─ ffmpeg destino N (1 processo por destino)
```

- **Ingestão**: o OBS publica em `rtmp://IP:1935` com a chave `live?user=obs&pass=<KEY>`. O MediaMTX consulta a
  API a cada ação (`authMethod: http`). Publicar exige o usuário `obs` e a key, verificada contra um hash scrypt.
  Ler o stream e usar a API do MediaMTX só é permitido a partir de loopback (o próprio motor); `playback`,
  `metrics` e `pprof` são negados. Todos os protocolos além de RTMP estão desligados.
- **Motor**: a cada 2 s (e a cada saída de FFmpeg) reconcilia o estado desejado: destinos habilitados ×
  motor armado × fonte publicando. Cada destino tem um worker com backoff exponencial (1 s → 60 s; 30 s estável
  zera o contador) e métricas do `-progress` do FFmpeg.
- **Passthrough/transcode**: `auto` usa `-c copy` quando as trilhas são H.264 + AAC; senão libx264 + AAC
  (keyframe a cada 2 s, bitrate configurável).
- **Desarme automático**: fonte ausente por `DISARM_AFTER_SECONDS` (120 s) com o motor armado ⇒ desarma.
- **Persistência**: `/var/lib/multistream-hub/engine.json` (0600, diretório 0700), escrita atômica, keys de destino
  cifradas com AES-256-GCM (`STREAM_KEY_ENCRYPTION_KEY`). Migra para o PostgreSQL na Etapa 3.
- **Controle**: `/api/engine/*` com `ADMIN_API_TOKEN` (provisório até a Etapa 6) e a CLI `msh` (docs/OPERATION.md).

## Critérios de aceite — Etapa 2

| # | Critério | Como verificar |
|---|---|---|
| 1 | Key errada é recusada; key certa coloca a fonte como ativa | `e2e.test` (passos 4 e 6); `engine.test` (autorização) |
| 2 | Vários destinos recebem o mesmo sinal ao mesmo tempo | `e2e.test` (d1 e d2 prontos na "plataforma") |
| 3 | Queda de um destino não afeta os demais; cada um reinicia sozinho | `e2e.test` (SIGKILL em d1, d2 mantém PID; d3 inalcançável em backoff); `engine.test` |
| 4 | Stream keys nunca em logs, respostas da API ou arquivos em texto puro | `e2e.test` (varre logs, status e engine.json); `app.test`; `store.test` |
| 5 | `live.lock` existe durante a live; o deploy respeita o bloqueio | `e2e.test`; `engine.test`; `test-deploy-local.sh` |
| 6 | Passthrough quando compatível; transcode opcional | `ffmpeg-args.test`; `e2e.test` (d1 copy, d2 transcode) |
| 7 | Testes automatizados, inclusive ponta a ponta com MediaMTX e FFmpeg reais | `npm test`; `scripts/test-e2e.sh`; job `e2e` |

## Etapa 3 — destinos no PostgreSQL e painel

```
Navegador ─HTTP─▶ Nginx (allowlist) ─┬─ /         painel React (SPA estática)
                                     └─ /api/ ─▶ API Node ─┬─▶ PostgreSQL
                                                           └─▶ Motor (Etapa 2)
                     ◀── SSE /api/engine/stream: status a cada 1 s, só quando muda (+ ping a cada 15 s)
```

- **Banco**: `destinations` (key cifrada + impressão HMAC da URL+key, índice único parcial para barrar duplicados),
  `ingest` (hash scrypt da key do OBS), `live_sessions`, `engine_events`, `admin_sessions` (só o SHA-256 do token
  de sessão) e `app_meta`. Migrações em `apps/api/src/db/migrations.ts`, aplicadas com advisory lock pelo
  `dist/migrate.js` (que o `msh-activate` roda antes do health check) e de novo, idempotentes, na subida da API.
- **Cache**: o motor é o único escritor; o store carrega tudo na subida e mantém um cache em memória, com escrita
  no banco antes de atualizar o cache. A CLI e o painel passam sempre pela API.
- **Importação da Etapa 2**: o `engine.json` é importado uma única vez (marca em `app_meta`) e não é alterado, para
  que um rollback à Etapa 2 continue funcionando. Repetidos entram desabilitados e marcados como duplicados.
  Alterações feitas na Etapa 3 não voltam para o `engine.json` num rollback.
- **Histórico**: uma live começa quando o primeiro destino entra no ar e termina no desarme (manual ou automático)
  ou no encerramento do serviço; sessões que ficaram abertas por queda são fechadas na subida seguinte.
  Eventos ficam 90 dias; sessões, 360. Gravação em fila: falha no banco nunca derruba a transmissão.
- **Painel**: login com o `ADMIN_API_TOKEN` gera cookie de sessão (12 h). Mutações por cookie exigem `X-MSH-CSRF: 1`.
  A CLI continua usando o token (Bearer).

## Critérios de aceite — Etapa 3

| # | Critério | Como verificar |
|---|---|---|
| 1 | Destinos e key do OBS no PostgreSQL; `engine.json` importado sem perda; migrações idempotentes | `pg.test` (migrações concorrentes, importação com repetido, arquivo intacto); simulação de atualização |
| 2 | Destino duplicado (mesma URL + key) recusado na API e no banco | `store.test`, `pg.test` (cache e índice único), `app.test` (409) |
| 3 | Nenhuma stream key em respostas, HTML, logs, eventos ou banco em texto puro | `e2e.test` com banco (varre logs, status, eventos e tabelas); `pg.test`; teste do painel no navegador |
| 4 | Painel exige login; sem sessão `/api/engine/*` = 401; cookie HttpOnly + SameSite=Strict | `app.test` (login, CSRF, logout, limite de tentativas) |
| 5 | Dashboard reflete o estado real em até 2 s (SSE) e reconecta sozinho | `app.test` (SSE); `EventSource` com `retry: 2000` |
| 6 | Armar, desarmar, reiniciar, desabilitar e remover pedem confirmação durante a live | painel (`confirm` em cada ação) |
| 7 | Eventos e sessões de live registrados e consultáveis | `engine.test`, `pg.test`, `e2e.test`; `msh history`; aba Histórico |
| 8 | Testes unitários, API com PostgreSQL real, migração do `engine.json` e E2E da Etapa 2 | `npm test`, `scripts/test-pg.sh --e2e`, jobs `build-test` e `e2e` |
| 9 | Atualização pelo `update.sh`, com rollback automático se migração ou health check falharem | simulação Etapa 2 → 3 → rollback → 3 |

## Etapa 4 — Link Health Check

```
HealthMonitor (na API) ── a cada 15 s procura destinos vencidos (intervalo 5 min) ou sob demanda ──┐
  semáforo: até 4 verificações simultâneas; cada etapa com timeout de 5 s                          ▼
  checkLink(url):  DNS (lookup, até 8 endereços) ─▶ TCP (até 4 endereços; 3 amostras, mediana)
                   ─▶ TLS (só rtmps: SNI, cadeia, nome, dias até expirar) ─▶ RTMP (C0+C1 ─▶ S0+S1, desconecta)
        │
        ├─▶ link_checks (PostgreSQL, 30 dias)      ├─▶ evento link_status quando o estado muda
        └─▶ status do destino na API / SSE / painel / msh status
```

- **Sem publicar**: o verificador só envia os 1537 bytes do C0+C1 do handshake RTMP. Nunca envia app, stream key
  ou comandos `connect`/`publish`, então nenhuma live é aberta nem a key sai do servidor.
- **Estados**: `healthy` (tudo ok); `degraded` (funciona, com alerta: latência TCP acima de
  `HEALTH_LATENCY_WARN_MS`, certificado com menos de `HEALTH_CERT_WARN_DAYS` dias, só parte dos endereços do DNS
  respondendo ou amostras TCP falhando); `unreachable` (alguma etapa falhou, com a etapa e o motivo);
  `unknown` (nunca verificado, em andamento ou verificação com mais de `HEALTH_STALE_SECONDS`).
- **Destinos no ar** não são sondados: aparecem como `healthy` com origem `live`.
- **Ao armar** com destino habilitado em `unreachable`, o painel e a CLI avisam e pedem confirmação (não bloqueiam).
- **Alcance**: verifica qualquer host cadastrado, inclusive da rede interna (servidores RTMP locais são legítimos);
  só quem acessa o painel ou a CLI cadastra destinos.

## Critérios de aceite — Etapa 4

| # | Critério | Como verificar |
|---|---|---|
| 1 | DNS, TCP, TLS (rtmps) e RTMP verificados e cronometrados separadamente; falha indica etapa e motivo | `linkcheck.test` |
| 2 | Quatro estados conforme as regras; limites configuráveis no `api.env` | `linkcheck.test` (latência, endereços parciais, certificado), `health.test` (unknown/stale) |
| 3 | Nunca envia a stream key nem inicia publicação | `linkcheck.test` (servidor registra só 1537 bytes); `e2e.test` (MediaMTX real sem nenhum path publicado) |
| 4 | Periódico e sob demanda; destino travado não afeta os outros nem o motor | `health.test` (travado × bom, deduplicação, checkDue) |
| 5 | Destinos no ar não são sondados e aparecem healthy | `health.test` (zero conexões), `e2e.test` (origem `live`) |
| 6 | Resultados no PostgreSQL (30 dias); mudança de estado no histórico | `pg.test` (série, retenção, cascata), `health.test` (evento) |
| 7 | Painel com selo, etapas, botão de verificar e gráfico; CLI `msh check` | painel testado no navegador; `app.test` (rotas) |
| 8 | Aviso com confirmação ao armar com destino unreachable | painel (`confirm`) e `msh arm` (pergunta ou `--yes`) |
| 9 | Testes com DNS inexistente, recusa, timeout, certificado expirando/de outro nome/autoassinado e servidor não-RTMP | `linkcheck.test` |

## Etapa 5 — Live Test e catálogo de plataformas

```
Fonte                                    Saída de cada destino testado (um FFmpeg por destino)
 ├─ OBS (path "live")                     ├─ interno: -f null (processa e descarta; nada sai do servidor)
 └─ sintética: FFmpeg lavfi testsrc2      ├─ twitch_bandwidth: key + "?bandwidthtest=true" (não fica público)
    + tom + "TESTE MultiStream Hub"       └─ real: publica de verdade (exige "confirm" = nome do destino)
    + relógio, no path "test" do MediaMTX            │ amostra a cada 1 s: bitrate (pelo total enviado), fps,
    (só loopback, credencial por teste)               │ velocidade, quadros descartados, CPU (/proc/<pid>/stat)
                                                      ▼
                       relatório por destino ─▶ live_tests (PostgreSQL, 180 dias) ─▶ histórico ─▶ painel/CLI
```

- **Isolamento**: o teste não inicia com o motor armado; armar encerra o teste; só um teste por vez; duração de
  10 s a 10 min, com parada automática. A fonte sintética usa o path `test`, então o `live` do OBS fica livre.
- **Proteção**: `live.lock` enquanto houver saída externa (real ou teste de banda), então o deploy é bloqueado.
  Keys mascaradas em logs e relatórios.
- **Veredito** (as 3 primeiras amostras são aquecimento e não contam):
  - *Reprovado*: não conectou; caiu depois de conectar; ou velocidade abaixo de 0,98x em mais de 50% das amostras.
  - *Com alertas*: abaixo de 0,98x em mais de 10%; bitrate médio abaixo de 90% do esperado (saída externa; perfil +
    áudio na sintética sem recodificar, ou bitrate do destino + 160 kbps recodificando); bitrate mínimo abaixo de
    50% da média; quadros descartados; CPU acima de 85% por núcleo; mais de 10 s para conectar.
  - *Aprovado*: nenhum dos anteriores. O resultado geral é o pior dos destinos.
- **Plataformas** (`engine/platforms.ts`, `GET /engine/platforms`): servidores de YouTube, Twitch, Kick e Facebook;
  orientação para TikTok, Instagram, X, LinkedIn e Rumble (servidor por conta ou por live). Detecção pelo host,
  `/app` completado automaticamente no Kick e na Twitch quando a URL vem sem caminho.

## Critérios de aceite — Etapa 5

| # | Critério | Como verificar |
|---|---|---|
| 1 | Fonte sintética e OBS; a sintética não ocupa o path `live` | `e2e.test` (fonte do OBS continua offline durante o teste); `livetest.test` (OBS exigido) |
| 2 | Saída interna nunca envia nada para fora | `e2e.test` (path do d1 não aparece na plataforma) |
| 3 | Publicação real só com confirmação do nome; API recusa sem ela | `livetest.test`; `e2e.test` (400 com `field: confirm`); painel e CLI pedem o nome |
| 4 | Teste de banda aplicado a destinos da Twitch | `platforms.test` (key), `livetest.test` (só Twitch); padrão do painel para Twitch |
| 5 | Não inicia armado; armar encerra; para sozinho no fim (máx. 10 min) | `livetest.test`, `e2e.test` (passo 5d) |
| 6 | `live.lock` durante saída externa; deploy bloqueado | `e2e.test` (lock presente e removido no fim) |
| 7 | Relatório com métricas e veredito, salvo no PostgreSQL | `livetest.test` (regras), `e2e.test` com banco |
| 8 | Painel com aba Teste, progresso e relatório; CLI `msh test` | painel testado no navegador |
| 9 | Sintético ponta a ponta, destino caindo, cancelamento, recusa sem confirmação, nenhuma key em logs/relatórios | `e2e.test` |

## Etapa 6 — segurança, auditoria e hardening

```
Navegador ─HTTPS:443 (TLS 1.2+, HSTS, CSP)─▶ Nginx ─ limite /api 20 r/s, login 10 r/min ─▶ API
   │  HTTP:80 → 301 HTTPS (exceto /.well-known/acme-challenge e /ca.crt)       │
   │                                                                          ├─ identifica: Bearer (CLI = admin "cli(root)") ou cookie de sessão
   │                                                                          ├─ CSRF: X-MSH-CSRF + Origin == Host (navegador)
   │                                                                          ├─ papéis: viewer < operator < admin (por rota)
   │                                                                          └─ toda requisição que altera algo ─▶ audit_log (hash encadeado)
   └─ fail2ban (jail msh-panel) lê "panel login failed" no journal e bane o IP no firewall
```

- **Usuários** (`users`): senha scrypt N=2^15 (≥ 12 caracteres, sem o usuário, não comum); papéis `admin`,
  `operator` (arma/desarma, reinicia, habilita/desabilita, verifica links, testes internos e de banda), `viewer`
  (só lê). Stream keys, destinos, key do OBS, publicação real em teste, usuários e auditoria: só admin.
- **2FA (TOTP, RFC 6238)**: segredo cifrado com a mesma chave das stream keys; ±1 passo de tolerância; código já usado
  é recusado (`totp_last_step`). Admin sem 2FA só acessa a tela de ativação.
- **Força bruta**: 5 erros seguidos bloqueiam o usuário por 15 min (423); 10 falhas por minuto do mesmo IP (429) na
  API; 10 r/min no Nginx; fail2ban bane por 1 h após 10 falhas em 10 min. Usuário inexistente gasta o mesmo tempo.
- **Sessões** (`admin_sessions`): token aleatório em cookie `HttpOnly; SameSite=Strict; Secure`; no banco só o
  SHA-256; 30 min de inatividade, 12 h no total; trocar a senha encerra as outras; mudar papel ou desativar encerra
  todas; admin lista e encerra. Sempre resta ao menos um admin ativo.
- **Auditoria** (`audit_log`): ator, papel, IP, ação (método + rota), alvo, resultado (ok/denied/error) e detalhes
  sem nenhum campo de segredo; `hash = SHA-256(hash anterior + linha)`; `GET /admin/audit/verify` e
  `msh audit verify` recalculam a cadeia. Retenção de 365 dias com âncora em `app_meta`.
- **TLS**: CA própria (ECDSA P-256, 10 anos) e certificado do servidor (397 dias, todos os IPs/nomes do servidor),
  renovado pelo `msh-tls-renew.timer`. Let's Encrypt: `msh-tls letsencrypt DOMINIO EMAIL` (webroot já servido).
- **Hardening**: systemd com `SystemCallFilter=@system-service`, sem capabilities, `ProtectProc=invisible`,
  `UMask=0077` e demais proteções; Nginx sem versão, ciphers modernos, timeouts curtos, corpo até 64 KB;
  atualizações automáticas de segurança; `msh doctor` confere tudo isso.

## Critérios de aceite — Etapa 6

| # | Critério | Como verificar |
|---|---|---|
| 1 | Login por usuário e senha com papéis em todas as rotas; o token não abre o painel | `app.test` (papéis, login com token recusado) |
| 2 | 2FA obrigatório para admin, opcional para os demais; código inválido ou reutilizado recusado | `app.test` (2FA); navegador pelo Nginx |
| 3 | Força bruta contida: usuário, IP, Nginx e fail2ban | `app.test` (423, 429); `test-nginx.sh` (429 no Nginx); jail instalada |
| 4 | Sessões: inatividade, absoluta, troca de senha, encerramento pelo admin | `app.test`, `pg.test` |
| 5 | HTTPS com HSTS, cookie Secure, TLS 1.2+, HTTP redireciona | `test-nginx.sh` |
| 6 | CSRF por Origin + cabeçalho + SameSite; CSP e cabeçalhos | `app.test`, `test-nginx.sh`; painel sem violação de CSP no navegador |
| 7 | Ações auditadas sem segredos; adulteração detectada | `app.test`, `pg.test` (concorrência, retenção com âncora, adulteração) |
| 8 | Hardening de systemd e Nginx; `msh doctor` | units e `msh-doctor.sh`; simulação de atualização |
| 9 | Atualização sem perda de dados; rollback para a Etapa 5 | simulação Etapa 5 → 6 → 5 → 6 |
| 10 | Testes de papéis, 2FA, força bruta, sessões, CSRF, cabeçalhos, cadeia e E2E via Nginx com TLS | `npm test`, `test-pg.sh --e2e`, `test-nginx.sh` |

## Etapa 7 — testes finais, documentação e deploy

- **Resistência**: `scripts/soak-test.sh` (live sintética longa, N destinos), resultados em [CAPACITY.md](CAPACITY.md).
- **Falhas provocadas** (`e2e-chaos.test`): rede de um destino cai (só ele reconecta), MediaMTX reinicia (destinos
  voltam sozinhos, motor segue armado), PostgreSQL fora do ar (a live continua; o histórico volta com o banco),
  API morta (volta desarmada, sem lock órfão, configuração preservada).
- **Backup** (`msh-backup.sh`): `pg_dump` + `api.env` + TLS + `mediamtx.yml` → tar → AES-256 (PBKDF2, 200 mil
  iterações) + HMAC-SHA256; retenção local e nas cópias; restauração com verificação, confirmação, cópia do estado
  anterior e preservação do `DATABASE_URL` do servidor.
- **Aceite no servidor real** (`msh acceptance`): systemd endurecido com FFmpeg real, HTTPS e IPv6, fail2ban
  banindo de fato, backup, doctor e publicação real opcional.
- **Deploy**: pacote + `update.sh`; workflows de deploy/rollback do GitHub removidos (a CI permanece).

## Critérios de aceite — Etapa 7

| # | Critério | Como verificar |
|---|---|---|
| 1 | 30 min, 20 destinos: memória estável, nenhum processo perdido, capacidade publicada | `soak-test.sh`; [CAPACITY.md](CAPACITY.md) |
| 2 | Comportamento esperado em cada falha provocada | `e2e-chaos.test` (com PostgreSQL) |
| 3 | Instalação do zero e atualização a partir da 0.6.0 | simulação de instalação limpa; simulação de atualização |
| 4 | Backup cifrado diário com retenção; restauração com keys e auditoria íntegras | simulação: backup → apagar dados → restaurar → Live Test com a key restaurada → `audit verify`; backup adulterado recusado; cópias para pasta e rclone |
| 5 | `msh acceptance` no servidor real com relatório | executado pelo operador |
| 6 | Manual, runbook, instalação, CLI, API, arquitetura consolidada, CHANGELOG | `docs/` |
| 7 | 1.0.0 empacotada; CI só com o que é usado; bateria completa passando | `npm run ci`, `test-pg.sh --e2e`, `test-nginx.sh`, `test-deploy-local.sh` |
