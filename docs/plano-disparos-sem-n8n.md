# Plano: disparos de mensagens 100% no Supabase (sair do n8n)

Escrito em 30/11/2026, revisado no mesmo dia (2ª camada: "precisa de ajustes" — incorporados abaixo).
Dono decide cada etapa; nada aqui vai para produção sem o "pode".

## Por que mudar

- **Dois lugares para mexer.** Régua no n8n, fila/crons/telas no Supabase. Toda correção vira duas.
- **O n8n corta envio.** O nó Code aborta em 300s; a etapa "Vence hoje" para em ~134 mensagens e grava o resto como `adiado_sem_tempo`. Novembro: 54 + 59 + 107 + 167 = **387 mensagens que não saíram**.
- **Um horário só.** Rajada às 9h derruba número (20/08: seis contas caíram no mesmo minuto).
- **Falha silenciosa.** A cron da fila levou 401 de 02/11 a 30/11 e ninguém soube.
- **Últimos 30 dias:** 249 falhas em "vence hoje", 177 em "3 dias antes", 48 em confirmação de pagamento.

## Decisão

**Tudo no Supabase, em cima do que já existe** — sem ferramenta nova.

| Opção | Prós | Contras | Veredito |
|---|---|---|---|
| Supabase (pg_cron + fila + edge function) | Já temos 80%: `mensagens_fila`, `materializar_fila_dia`, `reivindicar_fila_lote` (trava atômica), `concluir_fila`, `mensagens-worker`, Central de Mensagens, segredo do cron. Um lugar só, no Git. | Edge function ~150s por chamada (rodada de 60s resolve) | **Escolhida** |
| Consertar o n8n | Menos código novo | Dois lugares, sem Git, sem trava contra envio duplo, limite de 300s | Não |
| Trigger.dev / Inngest | Retentativa e painel prontos | Mais um serviço pago, dado do aluno com terceiro | Não agora |
| Supabase Queues (pgmq) | Fila nativa | `mensagens_fila` já faz isso e tem tela | Talvez no futuro |

Volume conferido pela revisão: pico de 340 mensagens (30/11) e 99 de uma conta só (27/11). A fila dá conta com folga; a conta de 99 levava ~66 min no ritmo antigo de 3 a cada 2 min; no ritmo do Bloco A (1 a cada 4–6 min) termina por volta de 17:30.

## Panorama de todas as mensagens (levantado em 01/12/2026)

Últimos 30 dias, contas pagantes com WhatsApp conectado (45).

**Para os alunos**

| Mensagem | 30 dias | Contas | Quem envia hoje | Destino |
|---|---|---|---|---|
| Confirmação de pagamento | 1.921 | 44 | Tela (baixa) + asaas-webhook | Fica como está (fila depois, para ganhar retentativa) |
| Régua d-3 / d0 / d+3 | ~3.400 | 47 | **n8n 9h** + fila | Bloco A |
| Lembrete de aula 1h antes | 981 | 7 (9 ligadas) | **n8n a cada 15 min** (`agente-lembrete-aulas`) | Bloco B, junto do `lembrete-aula-24h` |
| Boas-vindas | 529 | 40 | Tela (cadastro do aluno) | Fica como está |
| Lembrete de aula 24h | 266 | 3 | Supabase (`lembrete-aula-24h`) | Já está |
| Confirmação de agendamento | 144 | 1 | Supabase (`agendamento-agendar`) | Já está |
| Aniversário | 47 | 10 (15 ligadas) | **n8n 10h** (`agente-aniversario`) | Bloco B, pela fila |
| NPS pós-experimental | ~10 em 60 dias | 3 ligadas | **n8n** (`agente-nps`) | Bloco C, pela fila |
| Recuperação de inativos | **0 em 60 dias** | 9 ligadas | Ninguém (workflow não roda) | Bloco C: refazer ou tirar a opção da tela (decisão do dono) |
| Resumo diário do gestor | 0 | 1 ligada | Ninguém (workflow desligado) | Bloco C: refazer ou tirar a opção |
| Loja / acesso ao portal | poucas | 1 | Supabase | Já está |

**Para os gestores** (todas já no Supabase): alerta de despesas (~250 em 60 dias, 11 contas), cobrança do plano Mensalli (`cobranca-saas`), avisos do teste (`trial-avisos`), aviso de WhatsApp caído (webhook `connection.update`), bot (1 conta).

**Para o dono** (todas já no Supabase): relatório por e-mail 11h, resumo WhatsApp 12h, tarefas 7:30, varredura de zumbi.

**Não é mensagem, mas roda no n8n:** reset mensal do uso (`agente-reset-mensal`, dia 1º às 00:01). Zerou os contadores em 01/12.

**Furo achado:** o `mensagens-worker` não chama `incrementar_uso`; quem soma o uso da régua é o n8n (`cobrancas-3em1`, e o lembrete de aula também). Desde 30/11 a maior parte da régua sai pela fila e não entra no uso do plano. Corrigir no Bloco A, antes de desligar a régua no n8n.

## Cronograma combinado (01/12/2026)

**Atualização 05/12 — Bloco A pronto.** Ordem da virada, à noite, fora da janela:
1. Desativar "Cobranças Automatizadas 3 em 1" no n8n **antes** de rodar qualquer SQL (a pausa 8:54/9:20 deixou de existir).
2. `sql-fila-worker-ajustes-revisao.sql` (uma vez só).
3. `sql-fila-bloco-a.sql` (tem trava: para se o passo 2 não rodou).
4. Deploy de `mensagens-worker` e `relatorio-mensagens`.
5. Conferir as versões publicadas antes das 8:31 (o `mensagens-worker` em produção era a v24, de 27/11, sem os ajustes de 30/11).

Primeiro dia 100% fila: domingo 06/12 (~130). O que entrou:
- `reivindicar_fila_lote` com ritmo por conta (`fila_ritmo_conta`), 1 por conta por rodada, "vence hoje" primeiro, coluna `situacao`: paga / já enviada / não precisava (aluno inativo ou bloqueado, vencimento mudou, janela desligada) → concluída `nao_precisava`; plano vencido / WhatsApp desconectado / limite do plano → barrada; só instância, telefone ou texto faltando → falhou "dados incompletos".
- Barradas recuperáveis: a montagem das 8:30 cria `barrada` com motivo `plano_vencido` (plano do Mensalli vencido há até 10 dias), `limite_plano` (d-3/d0) e `whatsapp_offline`, nessa prioridade. A cada rodada, as barradas de hoje cujo motivo deixou de valer (pagou, fez upgrade, reconectou) voltam para `pendente` sem gastar tentativa e saem no ritmo normal. O "Enviar agora" da Central recusa `plano_vencido` e `limite_plano`. O vigia não alerta `plano_vencido`.
- Worker a cada minuto 8:31–17:59; soma `incrementar_uso` a cada envio bem-sucedido (o uso de 01/12 a 05/12 **não** foi somado para trás — decisão do dono).
- `fila-worker-sobra` e `fila-reconciliar-pos-n8n` removidas; `fila-reconciliar` fica como rede de segurança.
- 18:00 `fila-encerrar`; vigia `fila-vigia` 9:15 / 12:15 e `fila-vigia-fechamento` 18:15 (`relatorio-mensagens {canal:"vigia"}` + `vigia_fila()`), sem sondar a Evolution.
- Volta atrás: `update fila_worker_cfg set ativo = false where id = true;` **e** reativar o workflow no n8n.

- **Bloco A — régua 100% na fila.** 02/12: dev monta, revisor confere. 03/12 à noite: deploy + SQLs + dono desativa a régua no n8n. 04/12 (sexta, ~85 msgs): primeiro dia 100% Supabase. Picos de teste: 07/12 (~335) e 10/12 (~365). Inclui: ajustes de 30/11 do worker, cron contínua 8:30–11:00, teto por hora por conta, **worker somando no uso do plano**, vigia.
- **Bloco B — semana de 07/12.** Reset mensal vira pg_cron (**obrigatório antes de 01/01**); aniversário pela fila; lembrete de 1h na mesma função do lembrete de 24h. Cada um: dryRun comparando texto → desliga no n8n.
  - *Reset mensal (07/12):* `sql-reset-mensal-uso.sql` — função `resetar_uso_mensal()` (zera `controle_planos.usage_count` de todas as contas, uma vez por mês, trava na tabela `reset_mensal_uso_log`) + cron `reset-mensal-uso` `1 3 1 * *` (00:01 BRT). Depois de rodar, desativar `agente-reset-mensal` no n8n.
- **Bloco C — segunda quinzena de dezembro.** NPS pela fila; decisão sobre recuperação de inativos e resumo diário; 7 dias limpos → exporta os workflows para o repo e desliga o n8n.

## Regras que valem para todas as etapas

1. **Uma rodada nunca encosta no limite do runtime.** Rodada de 60s + espera de 20s por envio (~85s no total). *(Aplicado em 30/11: `mensagens-worker` + `sql-fila-worker-ajustes-revisao.sql`.)* Desde o Bloco A a cron chama **a cada minuto**, então duas rodadas se sobrepõem de propósito por até ~25s; é seguro porque `reivindicar_fila_lote` trava a conta e grava a próxima vez dela na mesma transação (duas rodadas nunca pegam a mesma conta nem furam o intervalo).
2. **Na dúvida, não reenvia.** Só volta para a fila o que com certeza não saiu:
   - pode repetir: `connection_closed`, `instance_not_found`, `barrada/whatsapp_offline`, `bad_request`, `numero_inexistente` (até 4 tentativas);
   - **não** repete sozinho: `timeout_incerto` (estourou a espera; pode ter sido entregue), `envio_incerto` (linha presa em `enviando`), `evolution_db_pool` (entregue).
   - `timeout_incerto` e `envio_incerto` viram a classe **`incerta`** ("Pode ter saído — confira com o aluno") na Central de Mensagens (painel admin). Log `incerta` tem botão Reenviar, que pede confirmação antes; linha da fila `envio_incerto` aparece, mas sem botão (não há texto gravado — se o aluno não recebeu, mandar cobrança manual). `evolution_db_pool` continua "Entregue". *(Aplicado em 30/11, 2ª revisão.)*
   - Linha que perde a vez por falta de tempo na rodada volta para a fila **sem** gastar tentativa. *(Aplicado em 30/11, 2ª revisão.)*
3. **A fila e o n8n nunca enviam ao mesmo tempo.** O n8n lê a view às 9:00 sem usar a trava; se os dois estiverem enviando no mesmo minuto, os dois mandam. Enquanto o n8n existir: última rodada da fila às 8:54, sobra a partir de 9:20. *(Aplicado em 30/11.)*
4. **Flag gravada é conferida.** Se a gravação da flag `enviado_*` falhar, tenta de novo e marca `flag_nao_gravada` para o vigia pegar. *(Aplicado em 30/11.)*
5. **Ritmo por número.** 1 mensagem por conta a cada 4 min + sorteio de 0 a 2 min, teto de 12 por hora por conta (conta todo envio do número, inclusive confirmação de pagamento), janela 8:30–18:00. Faltou capacidade → `hora_fim` maior, **nunca** intervalo menor. O que não sair até 18h vira `expirada / fora_do_horario` e o vigia avisa. *(Bloco A, 05/12: `sql-fila-bloco-a.sql`; ajuste fino em `fila_worker_cfg`.)*

   **Para esticar a janela** (ex.: até 20:00). Teto: `hora_fim` <= 20:59 (as views usam `CURRENT_DATE` e a cron trabalha em UTC, que vira o dia às 21:00 BRT; o banco recusa valor maior). Rodar tudo junto no SQL Editor:
   ```sql
   update public.fila_worker_cfg set hora_fim = '20:00' where id = true;
   select cron.alter_job((select jobid from cron.job where jobname = 'fila-worker-tarde'),     schedule := '* 12-22 * * *');  -- até 19:59 BRT
   select cron.alter_job((select jobid from cron.job where jobname = 'fila-encerrar'),         schedule := '0 23 * * *');     -- 20:00 BRT
   select cron.alter_job((select jobid from cron.job where jobname = 'fila-vigia-fechamento'), schedule := '15 23 * * *');    -- 20:15 BRT
   ```
   Regra: `fila-worker-tarde` vai até a hora UTC de (hora_fim − 1 min); `fila-encerrar` = hora_fim; fechamento = hora_fim + 15 min (UTC = BRT + 3). Voltar ao padrão: `'18:00'`, `'* 12-20 * * *'`, `'0 21 * * *'`, `'15 21 * * *'`.
6. **Duplicata se mede por parcela + janela + dia** (não só parcela no dia).

## Etapas

### Etapa 0 — Vigia e inventário (1–2 dias) · risco zero

**Vigia** (cron às 9:30, 11:05 e 14:00), aviso no seu WhatsApp **e** por e-mail (se a Evolution cair, o WhatsApp cai junto). O sinal que vale é a fila e o banco, não o "200/202" da cron:

| Confere | Por quê |
|---|---|
| `fila_worker_cfg.ativo = false` | O S3 desligou assim em 27/11 |
| crons `fila-*` ausentes ou inativas | Cron removida não gera 401 — não gera nada |
| linhas do dia em `pendente`/`enviando` depois das 11:00 | O worker responde 202 antes de trabalhar; só a fila mostra se andou |
| `adiado_sem_tempo` em `logs_mensagens` hoje | Falha do n8n não fica na fila |
| `falhou` por `timeout_incerto`, `envio_incerto`, `flag_nao_gravada` | Precisam de olho humano |
| duplicadas (parcela + janela + dia) | Garantia nº 1 |
| conta com muitas falhas `connection_closed` | Avisar o cliente |

- Para saber qual chamada da cron deu erro: cada cron grava numa tabela própria (`cron_chamadas`: nome da cron, id do `net.http_post`, hora). O vigia cruza com `net._http_response` pelo id — essa tabela não tem URL e o pg_net apaga as respostas em **6 horas**.
- Resumo das 12h ganha a linha "vigia rodou hoje às …" (se ela sumir, o vigia parou).

**Inventário** — você confere no n8n o que está **ativo**. No repo existem, além da régua: `agente-cobrancas-atraso`, `agente-lembretes-antecipados`, `agente-aniversario`, `agente-lembrete-aulas`, `agente-nps`, `agente-recuperacao-inativos`, `agente-reset-mensal`, `agente-resumo-diario(-v2)`, `n8n-recuperar-trials`, `n8n-monitor-whatsapp`, listas de outbound. E de onde sai a **confirmação de pagamento** (48 falhas em 30 dias).
- Conferir também se a régua do n8n tem só d-3, d0 e d+3. A fila só conhece essas três; qualquer outra (ex.: atraso de 7 dias) se perde ao desligar o n8n.
- Lembrete de aula: conferido em 30/11 — `class_reminder` (n8n, "começa em 1 hora") e `class_reminder_24h` (Supabase, "aula amanhã") são lembretes **diferentes**, não duplicata.

### Etapa 1 — Régua 100% pela fila
- A fila já manda 8:36–8:54 + sobra 9:20–10:58 (religada em 30/11).
- Mudança: **o n8n para de enviar a régua** (não "só observa" — observar enviando é sobreposição garantida). A fila passa a 8:31–11:00 contínua (a fila do dia é montada às 8:30).
- Teto por hora por conta (regra 5).
- Linha cuja parcela já foi paga/enviada hoje deixa de virar "falha: dados incompletos" e passa a "concluída: não precisava mais".
- **Critério para fechar a etapa:** 7 dias seguidos **incluindo um dia de pico (10 ou 30)**, com 0 `adiado_sem_tempo`, 0 duplicata (parcela+janela+dia), 0 linha em `enviando` no fim do dia, 0 `falhou` por "dados incompletos" que não seja parcela paga.
- **Volta atrás:** `fila_worker_cfg.ativo = false` **e religar a régua no n8n** (depois que ela for desligada lá, só desligar a fila deixa os alunos sem mensagem).

### Etapa 2 — Segunda chance e aviso ao cliente
Ao reconectar (webhook `connection.update`), devolve para a fila **somente** linhas que:
- são de **hoje** (horário de Brasília);
- falharam por `connection_closed` ou foram `barrada/whatsapp_offline` (nunca `timeout_incerto`, `envio_incerto`, `instance_500`, `evolution_db_pool`);
- **não** têm log `enviado` para a mesma parcela + janela + dia (o n8n pode ter mandado);
- voltam com `tentativas = 0` (senão caem em `falhou` na primeira tentativa).

A devolução pode rodar várias vezes seguidas (a conexão oscila) sem duplicar nada.
- **Reconexão fora da janela** (ex.: 15h): ou há uma rodada da tarde (16:00–17:00, só para linhas devolvidas), ou o banner diz "saem amanhã cedo". Decisão do dono; recomendação: rodada da tarde, porque "vence hoje" no dia seguinte vira mensagem errada.
- Banner no painel do cliente + botão "reenviar" na Central para falha definitiva (após corrigir telefone).

### Etapa 3 — Demais automações, uma por semana
Só o que o inventário mostrar ativo. Ordem sugerida:
1. Confirmação de pagamento (48 falhas/30 dias — maior impacto)
2. Aniversário
3. Reset mensal (só SQL)
4. Lembrete de aula "1 hora antes" (`class_reminder`)
5. NPS, recuperação de inativos, lembretes antecipados, cobranças de atraso, trials, monitor — cada um migrado **ou desligado de propósito**

Para cada uma: `dryRun` comparando o texto → piloto em 1–2 contas → todas → desliga no n8n.

### Etapa 4 — Desligar o n8n
Só quando **todo workflow ativo** estiver migrado ou desligado de propósito. Exporta os workflows (backup no repo), desliga a instância, remove as chaves que ela usa.

### Trava de domingo (07/12)
`configuracoes_cobranca.enviar_domingo = false` só valia para o d+3; d-3 e d0 saíam no domingo (herança do n8n). Arquivo `sql-fila-domingo.sql`:
- **Domingo**, contas com a opção desligada: d-3 e d0 não entram na fila (nem como barrada). As views `vw_parcelas_lembrete_3dias` e `vw_parcelas_no_dia` ganharam a trava.
- **d-3 de domingo não é reposto.** A cobrança do dia cobre o aluno.
- **Segunda:** a mensalidade que venceu no domingo entra como cobrança do dia (janela `d0`, tipo `due_day`, `origem = 'reposicao_domingo'`, chave de dedupe `d0-dom`) com **texto fixo** ("venceu ontem, domingo (dd/mm)"), montado na view nova `vw_parcelas_no_dia_domingo` (Pix ou link como o worker decide). Marca `enviado_no_dia` e soma no uso do plano como o d0 normal. Mesmas regras de barrada (offline / plano vencido / limite) e mesma prioridade do d0.
- "Enviar agora" da Central recusa a reposição (montaria o texto "Hoje é o dia"); ela reabre sozinha quando o motivo da barrada some.
- Na Central aparece como "Cobrança do dia (venceu domingo)" (`tipo = 'due_day_domingo'` na `vw_central_mensagens`).
- d+3 não mudou. Worker e relatório não mudaram.

## Riscos e proteção

| Risco | Proteção |
|---|---|
| Aluno recebe duas vezes | Trava atômica + flag conferida + view; sem sobreposição com o n8n; timeout e linha presa não reenviam; vigia mede duplicata por parcela+janela+dia |
| Texto diferente do atual | `render.ts` + `render.test.ts`; `dryRun` antes de cada troca |
| Rajada derruba número | 1 por conta a cada 4–6 min + teto de 12/h por conta |
| Evolution reinicia | Falha passageira volta para a fila; vigia avisa (e-mail, não só WhatsApp) |
| Cron para de rodar | Vigia olha a fila e a config, não o status da cron |
| `numero_inexistente` gasta volume | Até 4 tentativas; avaliar baixar para 2 |
| Segurança (S3) | Worker só aceita segredo do cron ou admin logado |

## Como medir
- Mensagens perdidas por dia: **0**
- Duplicadas (parcela+janela+dia): **0**
- Tempo até você saber de uma falha geral: **< 2 h** (em novembro foram 4 semanas)
- Lugares para mexer quando muda uma regra: **1**
