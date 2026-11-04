# Capacidade

## Medições (Etapa 7)

Ambiente de teste: **1 núcleo de CPU** e 4 GB de RAM, fonte sintética 720p30 a 2,5 Mbps, MediaMTX e FFmpeg reais.
Script: `DESTS=20 MINUTES=30 bash scripts/soak-test.sh`.

| Medida | 20 destinos sem recodificar, 30 minutos |
|---|---|
| Destinos no ar | 20 de 20 em todas as 60 medições |
| Plataforma recebendo | 20 de 20 em todas as medições |
| Reinícios de destino | 0 |
| Memória da API | 97 MB no início; estabiliza em ~112 MB (média 104 MB na 1ª metade, 111,7 MB na 2ª; variação de 0,4 MB nos últimos 15 min) |
| CPU por FFmpeg sem recodificar | ~0,4% de um núcleo |
| CPU da API | ~0,2% de um núcleo |
| FFmpeg restantes após desarmar | 0 |

| Medida | 1 destino recodificando (720p30, 2,5 Mbps, x264 veryfast) |
|---|---|
| CPU do FFmpeg | ~25% de um núcleo |

## Como dimensionar

- **Sem recodificar** (o normal quando o OBS manda H.264 + AAC): o limite é a **banda de upload**, não a CPU.
  Cada destino envia o mesmo bitrate do OBS. Ex.: OBS a 6 Mbps para 5 destinos = 30 Mbps de upload contínuo;
  deixe 30% de folga (≈ 40 Mbps).
- **Recodificando**: cada destino custa CPU. Estimativas por destino, x264 veryfast (escalam com pixels × fps):

| Saída | CPU por destino (aprox.) |
|---|---|
| 720p30 | 0,25 núcleo |
| 1080p30 | 0,55 núcleo |
| 1080p60 | 1,1 núcleo |

  Some os destinos recodificando e deixe 30% de folga. Ex.: 2 destinos 1080p30 recodificando ≈ 1,1 núcleo → pelo
  menos 2 núcleos.
- **Memória**: ~120 MB para a API, ~15–25 MB por FFmpeg sem recodificar e ~100–200 MB por FFmpeg recodificando,
  mais o PostgreSQL. 2 GB atendem bem até 20 destinos sem recodificar.
- **Recomendado para começar**: 2 núcleos, 4 GB de RAM, 20 GB de disco e upload de 1,3 × (bitrate do OBS ×
  número de destinos).

Para medir no seu servidor, rode um Live Test com os destinos reais (saída interna) e veja a CPU no relatório.
