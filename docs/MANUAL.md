# Manual do operador

Para quem opera as lives. Tudo aqui é feito pelo painel (`https://IP_DO_SERVIDOR/`); o equivalente na linha de
comando está em [CLI.md](CLI.md). Problemas: [RUNBOOK.md](RUNBOOK.md).

## O painel

- **Barra lateral**: Dashboard, Destinos, Health Check, Live Test, Transmissões (histórico), Logs (auditoria),
  Configurações (key do OBS), Segurança (usuários) e Sobre. Logs, Configurações e Segurança aparecem só para
  administradores.
- **Barra superior**: "Servidor online" (o painel está recebendo o status ao vivo), selo **AO VIVO** ou **TESTE**,
  relógio, sua conta (Minha conta, Sair), sino com a quantidade de destinos com erro e o botão de tema claro/escuro.
- **Dashboard**: o quadro da transmissão mostra o estado (Transmissão ativa, Armado aguardando o OBS ou Fora do ar),
  o tempo no ar e o botão **Armar**/**Encerrar** (operadores e administradores). Abaixo: destinos configurados, online,
  com erro, bitrate por destino e upload total; a tabela de destinos (o menu de três pontos reinicia, habilita ou
  desabilita); Health Check; atalho para o Live Test; analytics da transmissão e atividade recente.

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

1. Clique em **Armar** (confirme). Em poucos segundos cada destino aparece como **Online**, com bitrate e tempo.
2. Acompanhe o **Dashboard**: cada linha da tabela é um destino.
   - **Online** (verde): transmitindo.
   - **Conectando**: abrindo a conexão (normal nos primeiros segundos).
   - **Erro** (vermelho): o destino caiu; o sistema reconecta sozinho (1 s, 2 s, 4 s… até 60 s). O
     motivo aparece embaixo. Os outros destinos não são afetados.
3. Ações por destino: **Reiniciar** (força uma nova conexão) e **Desabilitar** (tira só aquele destino do ar).
4. Se o OBS cair, os destinos param e voltam sozinhos quando o OBS reconectar, desde que em até 2 minutos. Depois
   disso o motor desarma por segurança: arme de novo.

## Depois da live

1. Encerre no OBS e clique em **Encerrar** (ou deixe: sem o OBS por 2 min, o motor desarma sozinho).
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
