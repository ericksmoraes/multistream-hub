# Roadmap

Cada etapa: apresentar arquitetura → critérios de aceite → implementar → testar → documentar.

1. **GitHub, estrutura, CI/CD e documentação** ✅
2. **Ingestão RTMP (MediaMTX + stream key própria) e motor de distribuição (FFmpeg isolado por destino)** ✅
   - Validação numa plataforma externa real: roteiro em `msh acceptance` (passo opcional de publicação real).
3. **Gerenciamento de destinos (PostgreSQL) e dashboard** ✅
4. **Link Health Check (DNS, TCP, TLS, latência; Healthy/Degraded/Unreachable/Unknown)** ✅
5. **Live Test (fonte OBS ou sintética FFmpeg; confirmação explícita para publicar em destino real)** ✅ + catálogo de plataformas
6. **Segurança, auditoria e hardening** ✅ (auth, CSRF, rate limit, criptografia de keys, TLS)
7. **Testes finais, documentação e deploy** ✅ (versão 1.0.0)

## Melhorias futuras

- Supervisor do FFmpeg em serviço próprio, para atualizar sem interromper a live.
- Retomar a live automaticamente se a API cair no meio dela (hoje volta desarmada, por segurança).
- Notificações (e-mail, Telegram) quando um destino cai durante a live.
- Várias fontes (mais de um OBS) por servidor.
