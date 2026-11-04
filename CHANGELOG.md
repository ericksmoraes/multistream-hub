# Changelog

## 1.2.0 — Corte Automático Inteligente e Publicação Automática
- **Topo "Transmissão Ativa"**: selo AO VIVO/PAUSADO, cronômetro, bitrate e FPS reais do sinal do OBS (bitrate
  medido no MediaMTX; FPS e resolução lidos do vídeo), gráfico do bitrate, botões **Pausar**/**Voltar**,
  **Encerrar** e **Corte IA**, tela do OBS com público e cartão do agente de IA.
- **Pausar**: as plataformas passam a receber uma tela de intervalo (texto configurável) e a live continua aberta;
  **Voltar** retoma o OBS. Durante a pausa o motor não desarma por falta do OBS.
- **Gravação contínua** da live (sem recodificar, blocos de 10 s), com retenção e limite de disco.
- **Corte Automático Inteligente** (BETA): picos de áudio e saltos de público geram candidatos; a IA escolhida em
  Configurações (**Claude**, **OpenAI** ou **modelo local via Ollama**) vê quadros e transcrição, decide, ajusta e
  dá título e motivo. Cortes em 16:9 e 9:16 (fundo desfocado), legenda opcional (Whisper local ou OpenAI).
  **Corte IA** manual: últimos 30 s, 1 min ou 2 min. Página de cortes com player, aprovar, renomear, baixar, descartar.
- **Publicação Automática**: X, TikTok e Instagram (APIs oficiais, apps do usuário, login pela própria rede ou token
  colado no Instagram). Por rede: ligado/desligado, **com aprovação** ou **automática**, formato; TikTok em rascunho
  (caixa de entrada) ou direto. A IA escreve o texto de cada rede dentro do limite; edição antes de publicar; fila com
  até 3 tentativas, link do post e registro no histórico e na auditoria.
- `msh ia instalar-whisper` instala a transcrição local.

## 1.1.0
- Botões **Play** e **Stop** no lugar de Armar/Encerrar.
- **Tela do OBS** no painel: um quadro do sinal que chega ao servidor a cada 5 s (também durante o Live Test com
  fonte sintética).
- **Público somado** das plataformas com API oficial: YouTube (chave de API), Twitch e Kick (aplicativo de
  desenvolvedor). Credenciais cifradas, configuradas em Configurações; o canal de cada destino em Destinos > Editar.
  TikTok, Instagram, Facebook e X aparecem como "sem contagem".
- Barra superior com o **IP local** e o **IP de internet** do servidor.
- O cartão "Sistema seguro" saiu da barra lateral: quando há um problema (sem HTTPS, certificado vencendo, backup
  atrasado ou falhando, admin sem 2FA, auditoria alterada, muitas falhas de login), aparece um aviso no canto
  superior direito por 5 segundos.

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
