# Roadmap

Cada etapa: apresentar arquitetura → critérios de aceite → implementar → testar → documentar.

1. **GitHub, estrutura, CI/CD e documentação** ✅
2. **Ingestão RTMP (MediaMTX + stream key própria) e motor de distribuição (FFmpeg isolado por destino)** ✅
   - Pendente: validar a entrega numa plataforma externa real (YouTube/Twitch) com o OBS de verdade.
3. **Gerenciamento de destinos (PostgreSQL) e dashboard** ✅
4. **Link Health Check (DNS, TCP, TLS, latência; Healthy/Degraded/Unreachable/Unknown)** ✅
5. **Live Test (fonte OBS ou sintética FFmpeg; confirmação explícita para publicar em destino real)** ✅ + catálogo de plataformas
6. **Segurança, auditoria e hardening** ✅ (auth, CSRF, rate limit, criptografia de keys, TLS)
7. Testes finais, documentação e deploy
