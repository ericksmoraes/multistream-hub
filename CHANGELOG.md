# Changelog

## 1.0.0 — Etapa 7: testes finais, documentação e deploy
- Backup diário cifrado (banco, `api.env`, certificados, MediaMTX) com retenção de 14 dias, cópias para pastas
  montadas (NFS/SMB) e para qualquer serviço do rclone (OneDrive, Google Drive, S3, SMB, SFTP…); `msh backup`,
  `msh restore` (com simulação, verificação de assinatura e preservação da senha do banco do servidor).
- `msh acceptance`: roteiro de aceite no servidor real, com relatório.
- Teste de resistência (30 min, 20 destinos) e testes automatizados de falhas durante a live (rede de um destino,
  MediaMTX, PostgreSQL e API).
- Teste de instalação do zero; `msh doctor` passa a conferir os backups.
- Novo visual do painel: tema escuro com acentos neon (e tema claro), barra lateral, quadro da transmissão com
  cronômetro, cartões de métricas, tabela de destinos com selos de plataforma e sinal, Health Check em rosca,
  analytics com gráfico, atividade recente e página própria de Health Check.
- Documentação final: manual do operador, runbook, instalação, backup, referência da CLI e da API, arquitetura
  consolidada e capacidade. Removido o deploy via GitHub Actions (a CI continua).

## 0.6.0 — Etapa 6: segurança, auditoria e hardening
Usuários com papéis e 2FA, HTTPS com CA própria (pronto para Let's Encrypt), bloqueios contra força bruta e
fail2ban, sessões curtas, CSRF por Origin, CSP, auditoria com hash encadeado, hardening do systemd, `msh doctor`.

## 0.5.0 — Etapa 5: Live Test e plataformas
Teste com fonte sintética ou OBS; saída interna, teste de banda da Twitch ou publicação real com confirmação;
relatório com veredito. Catálogo das principais plataformas.

## 0.4.0 — Etapa 4: Link Health Check
DNS, TCP, TLS e handshake RTMP sem publicar; estados Healthy/Degraded/Unreachable/Unknown; histórico de 30 dias.

## 0.3.0 — Etapa 3: PostgreSQL e painel
Destinos e histórico no banco (importando a Etapa 2), duplicados recusados, painel web com status ao vivo.

## 0.2.0 — Etapa 2: ingestão e motor
MediaMTX com key própria do OBS, um FFmpeg por destino com reconexão, copy/transcode, keys cifradas, `live.lock`.

## 0.1.0 — Etapa 1: base
Estrutura, CI, deploy com health check e rollback automático, bootstrap do servidor.
