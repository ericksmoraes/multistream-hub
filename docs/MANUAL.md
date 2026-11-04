# Manual do operador

Para quem opera as lives. Tudo aqui é feito pelo painel (`https://IP_DO_SERVIDOR/`); o equivalente na linha de
comando está em [CLI.md](CLI.md). Problemas: [RUNBOOK.md](RUNBOOK.md).

## O painel

- **Barra lateral**: Dashboard, Destinos, Health Check, Live Test, Transmissões (histórico), Logs (auditoria),
  Configurações (key do OBS), Segurança (usuários) e Sobre. Logs, Configurações e Segurança aparecem só para
  administradores.
- **Barra superior**: "Servidor online" (o painel está recebendo o status ao vivo), IP local e IP de internet do
  servidor, selo **AO VIVO** ou **TESTE**,
  relógio, sua conta (Minha conta, Sair), sino com a quantidade de destinos com erro e o botão de tema claro/escuro.
- **Dashboard**: o quadro da transmissão mostra o estado (Transmissão ativa, Armado aguardando o OBS ou Fora do ar),
  o tempo no ar, o botão **Play** (inicia) / **Stop** (para; operadores e administradores), a **tela do OBS**
  (atualizada a cada 5 s) e o **público somado** das plataformas (olho no canto da tela; passe o mouse para ver por
  plataforma). Abaixo: destinos configurados, online,
  com erro, bitrate por destino e upload total; a tabela de destinos (o menu de três pontos reinicia, habilita ou
  desabilita); Health Check; atalho para o Live Test; analytics da transmissão e atividade recente.

- **Aviso de segurança**: se algo estiver inseguro (sem HTTPS, certificado vencendo, backup atrasado, admin sem
  2FA, auditoria alterada, muitas falhas de login), aparece um aviso no canto superior direito por 5 segundos.
  `sudo msh doctor` detalha.

> O gráfico de analytics é montado com o painel aberto: ele mostra a transmissão desde que a página foi aberta
> (até 2 horas). O histórico completo das lives fica em Transmissões.

## Antes da live

1. **Plataformas**: crie/agende a live em cada plataforma (título, categoria; no Kick, defina título e categoria antes).
2. **Destinos** (aba Destinos): confira se os destinos da live estão **Habilitados** e com **Link ok**. Clique em
   "Verificar todos os links" se quiser uma verificação agora. Link fora = a plataforma não respondeu (veja o motivo
   no botão Saúde).
3. **Teste** (recomendado em live importante): aba Teste, fonte sintética, saída **Interno**, 30 s. Aprovado = o
   servidor está pronto. Para validar a plataforma de ponta a ponta, use "Publicar de verdade" numa live não listada
   (só administradores).
4. **OBS**: inicie a transmissão. A faixa mostra "OBS publicando há …".

## Durante a live

1. Clique em **Play** (confirme). O botão vira **Stop**. Em poucos segundos cada destino aparece como **Online**, com bitrate e tempo.
2. Acompanhe o **Dashboard**: cada linha da tabela é um destino.
   - **Online** (verde): transmitindo.
   - **Conectando**: abrindo a conexão (normal nos primeiros segundos).
   - **Erro** (vermelho): o destino caiu; o sistema reconecta sozinho (1 s, 2 s, 4 s… até 60 s). O
     motivo aparece embaixo. Os outros destinos não são afetados.
3. Ações por destino: **Reiniciar** (força uma nova conexão) e **Desabilitar** (tira só aquele destino do ar).
4. Se o OBS cair, os destinos param e voltam sozinhos quando o OBS reconectar, desde que em até 2 minutos. Depois
   disso o motor desarma por segurança: arme de novo.

## Depois da live

1. Encerre no OBS e clique em **Stop** (ou deixe: sem o OBS por 2 min, o motor desarma sozinho).
2. Na aba **Histórico**, a live aparece com duração, destinos e falhas. Clique para ver os eventos.

## Key do OBS

Aba Key do OBS (administradores). "Gerar nova key" invalida a anterior: atualize o OBS. A transmissão em curso não
cai, mas a próxima conexão do OBS precisa da key nova. A key só aparece no momento em que é gerada.

## Destinos

- **Adicionar**: escolha a plataforma (o servidor é preenchido; nas que mudam por live, o painel diz onde copiar),
  cole a stream key. A key é gravada cifrada e nunca é mostrada de volta.
- **Envio**: *Automático* (recomendado) repassa sem recodificar quando o OBS manda H.264 + AAC. *Recodificar* usa
  CPU do servidor; use só se a plataforma exigir outra qualidade.
- Destino com a mesma URL e key de outro é recusado.

## Contas

- **Minha conta**: trocar a senha e ativar o 2FA (obrigatório para administradores).
- **Usuários** (administradores): criar (Leitura, Operador ou Administrador), mudar o papel, desativar, gerar
  senha nova, zerar o 2FA de quem perdeu o celular e encerrar sessões.
- **Auditoria** (administradores): quem fez o quê, de onde e quando. "Conferir integridade" verifica se algum
  registro foi alterado. "Exportar CSV" baixa tudo.

A sessão encerra após 30 minutos sem uso ou 12 horas no total.

## Contagem de público

O painel soma os espectadores das plataformas que oferecem essa informação por API oficial:

| Plataforma | O que cadastrar em Configurações > Contagem de público | Canal no destino |
|---|---|---|
| YouTube | Chave de API da YouTube Data API v3 (Google Cloud Console) | ID do canal (começa com `UC`) |
| Twitch | Client ID e Client Secret de um aplicativo em dev.twitch.tv | login do canal |
| Kick | Client ID e Client Secret de um aplicativo (kick.com > Configurações > Desenvolvedor) | nome do canal na URL |

TikTok, Instagram, Facebook e X não oferecem essa contagem publicamente e aparecem como "sem contagem". A consulta
acontece a cada 30 s só durante a live. No YouTube, cada live consome cerca de 100 unidades da cota diária gratuita
(10.000) para achar o vídeo, mais 1 unidade por consulta.

## Pausar a transmissão

**Pausar** troca o sinal enviado às plataformas por uma tela de intervalo (texto em Configurações > Agente de IA e
cortes > Tela de intervalo). A live continua aberta e o público vê a tela. **Voltar** retoma o OBS (que precisa estar
publicando). **Encerrar** para a transmissão de vez. Durante a pausa o motor não desarma por falta do OBS.

## Corte Automático Inteligente (BETA)

Durante a live o servidor grava o sinal (sem recodificar). A cada minuto ele procura picos de áudio (gritos, risadas,
empolgação) e saltos de público. Com uma IA configurada, ela vê quadros e a transcrição de cada candidato, decide se
vale um corte, ajusta o início e o fim e escreve título e motivo. Sem IA, os cortes saem pelos picos.

- **Corte IA** (topo do Dashboard): corta agora os últimos 30 s, 1 min ou 2 min.
- **Corte Automático** (menu): assistir em 9:16 ou 16:9, aprovar, renomear, baixar ou descartar.
- **Configurações > Agente de IA e cortes**: provedor (Claude, OpenAI ou modelo local via Ollama), modelo, chave,
  transcrição (Whisper local: `sudo msh ia instalar-whisper`; ou OpenAI), corte automático ligado/desligado, aprovação
  automática, máximo por hora, sensibilidade, segundos antes/depois do pico, legenda, retenção e limite de disco.

Espaço em disco: a gravação ocupa cerca do bitrate do OBS (6 Mbps ≈ 2,7 GB por hora). O padrão guarda 24 h e no
máximo 20 GB.

## Publicação Automática

Quando um corte é aprovado, a IA escreve o texto de cada rede ativa. Em **Publ. Automática**, para cada rede:

1. Crie o aplicativo de desenvolvedor (orientação na própria tela) e cadastre Client ID e Client Secret.
2. Cadastre no app a URL de redirecionamento mostrada e clique em **Conectar**.
3. Escolha: **Com aprovação** (o post espera você revisar o texto e clicar em Publicar) ou **Automática**.

| Rede | Observações |
|---|---|
| X | Cobrança por uso da API do X (cerca de US$ 0,015 por post), na sua conta de desenvolvedor |
| TikTok | Até o app passar na auditoria do TikTok, posts diretos ficam privados; o modo **Rascunho** envia para a caixa de entrada do app para você publicar |
| Instagram | Conta Profissional (Empresa ou Criador); se o login da Meta não aceitar o endereço do painel, cole um token de longa duração |

Para tudo automático: ligue o corte automático, a aprovação automática dos cortes e o modo Automática nas redes.
