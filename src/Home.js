import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from './supabaseClient';
import { Icon } from '@iconify/react';
import { useUser } from './contexts/UserContext';
import { SkeletonDashboard } from './components/Skeleton';
import OnboardingGuiado from './OnboardingGuiado';
import NovidadesPainel from './components/NovidadesPainel';
import PerfilNegocioModal from './components/PerfilNegocioModal';
import LojaResumoCard from './components/LojaResumoCard';
import whatsappService from './services/whatsappService';
import { showToast } from './Toast';
import { useUserPlan } from './hooks/useUserPlan';
import FeatureLocked from './FeatureLocked';
import ModalCobranca from './components/ModalCobranca';
import { agruparEnviosPorMensalidade, ehLogDeCobranca } from './utils/logsCobranca';
import Card from './design-system/components/Card';
import StatCard from './design-system/components/StatCard';
import Button from './design-system/components/Button';
import Modal from './design-system/components/Modal';
import Badge from './design-system/components/Badge';
import useWindowSize from './hooks/useWindowSize';
import './Home.css';
import buscarTodas from './utils/buscarTodas';
import { deveAbrirEnsaio, ehLocalhostDev } from './onboarding/ensaio';
import ChecklistJogo, { useChecklistJogo, marcarIdaAoOnboarding } from './onboarding/ChecklistJogo';


// Fila "Precisam de você hoje": a mensalidade aparece a partir de N dias de atraso
// (3 dias da cobrança automática + 1 de folga) se ainda não estiver paga.
const DIAS_PARA_FILA = 4;

// A fila mostra só as N mais antigas — ela é a lista de ações do dia, não o
// relatório de inadimplência. O total real vai no badge e no link do rodapé.
const TAMANHO_FILA = 5;

// Fila "Precisam de você hoje": itens que o gestor dispensou ficam guardados
// no navegador (por usuário), pra não voltarem a aparecer após recarregar.
const chaveDispensadas = (userId) => `mensalli_fila_dispensadas_${userId}`;

const lerDispensadas = (userId) => {
  try {
    return new Set(JSON.parse(localStorage.getItem(chaveDispensadas(userId)) || '[]'));
  } catch {
    return new Set();
  }
};

const salvarDispensada = (userId, mensalidadeId) => {
  try {
    const set = lerDispensadas(userId);
    set.add(mensalidadeId);
    localStorage.setItem(chaveDispensadas(userId), JSON.stringify([...set]));
  } catch {
    /* localStorage indisponível — ignora */
  }
};

// Desfaz o dispensar: sem isso, quem tirava um aluno da fila sem querer não
// tinha como trazer de volta.
const removerDispensada = (userId, mensalidadeId) => {
  try {
    const set = lerDispensadas(userId);
    set.delete(mensalidadeId);
    localStorage.setItem(chaveDispensadas(userId), JSON.stringify([...set]));
  } catch {
    /* localStorage indisponível — ignora */
  }
};

const ordenarPorAtraso = (lista) => [...lista].sort((a, b) => b.dias - a.dias);

function Home() {
  const { isMobile } = useWindowSize();
  const navigate = useNavigate();
  // Só no localhost do npm start: abre o onboarding novo uma vez por carga
  // da página, para testar com qualquer conta (ver src/onboarding/ensaio.js).
  useEffect(() => {
    if (deveAbrirEnsaio()) navigate('/app/onboarding', { replace: true });
  }, [navigate]);
  const { userId, nomeEmpresa: nomeEmpresaContext, nomeCompleto, isAdmin, adminViewingAs, userData, loading: loadingUser, lojaAtiva, refreshUserData } = useUser();
  // "Precisam de você hoje" (fila de ação + cobrança direta) é exclusivo do plano Pro
  const { isProOrAbove, planoPago } = useUserPlan();
  const [loading, setLoading] = useState(true);
  // Pop-up de perfil do negócio (primeiro acesso). Enquanto ele decide se abre
  // ou está aberto, o anúncio automático de novidades espera — nada de dois
  // pop-ups empilhados na conta nova.
  const [perfilResolvido, setPerfilResolvido] = useState(false);
  const perfilNegocioModal = <PerfilNegocioModal onResolvido={() => setPerfilResolvido(true)} />;

  // Estado unificado para todos os dados do dashboard
  const [dashboardData, setDashboardData] = useState({
    mrr: 0,
    assinaturasAtivas: 0,
    recebimentosMes: 0,
    recebimentosMesPassado: 0,
    valorEmAtraso: 0,
    alunosEmRisco: 0,
    aulasHoje: 0,
    taxaInadimplencia: 0,
    qtdInadimplentes: 0,
    recuperadoValor: 0,
    recuperadoQtd: 0,
    cobrancasEnviadas: 0,
    despesasMes: 0,
    lucroMes: 0
  });

  // Listas e séries derivadas (fila de ação, vitórias, tendência)
  // Lista completa dos atrasados (4+ dias, mais antigos primeiro). O card mostra
  // os TAMANHO_FILA primeiros e o modal "Ver todas" mostra todos — antes o link
  // levava ao Financeiro, que não tem o botão Cobrar. Fila e total saem daqui,
  // então quem é cobrado/dispensado dá lugar ao próximo e a tela nunca diz
  // "Tudo em dia" com atrasado sobrando.
  const [todosAtrasados, setTodosAtrasados] = useState([]);
  const acoesHoje = todosAtrasados.slice(0, TAMANHO_FILA);
  // O badge mostra o total: mostrar só a fila cortada fazia o gestor ler "só tenho 5 em atraso"
  const totalAtrasados = todosAtrasados.length;
  const [listaAtrasadosAberta, setListaAtrasadosAberta] = useState(false);
  // Atrasados (4+ dias, ainda pendentes) que o gestor tirou da fila. Ficam à
  // parte para poder trazer de volta pelo link "Ver dispensados".
  const [dispensadosAtrasados, setDispensadosAtrasados] = useState([]);
  const [listaDispensadosAberta, setListaDispensadosAberta] = useState(false);
  // Cobrança aberta a partir do modal "Ver todas": ao fechar, volta pra lista
  const [voltarParaLista, setVoltarParaLista] = useState(false);
  const [ultimosPagamentos, setUltimosPagamentos] = useState([]);

  // Agenda de hoje (aulas do dia) e aniversariantes da semana
  const [aulasHojeLista, setAulasHojeLista] = useState([]);
  const [aniversariantes, setAniversariantes] = useState([]);
  const [parabensEnviados, setParabensEnviados] = useState(() => new Set());

  // Item aberto no modal de cobrança rápida ({ id, nome, valor, dias, envio })
  const [itemCobranca, setItemCobranca] = useState(null);

  // Onboarding checklist: só os sinais que vêm das queries do dashboard.
  // empresa/PIX entram no useMemo abaixo, direto do contexto.
  const [sinaisOnboarding, setSinaisOnboarding] = useState({ whatsapp: false, cliente: false, qtdClientes: 0, jaEnviou: false });
  // "Explorar o sistema primeiro": sai do modo foco e mostra o dashboard normal,
  // com uma faixa pra retomar. Fica no navegador pra não voltar a cada reload.
  const [explorando, setExplorando] = useState(() => {
    try { return localStorage.getItem('mensalli_onb_explorar') === '1'; } catch { return false; }
  });
  const alternarExplorando = (valor) => {
    setExplorando(valor);
    try { localStorage.setItem('mensalli_onb_explorar', valor ? '1' : '0'); } catch { /* sessão só */ }
  };

  // Carregar dados quando userId mudar.
  // Espera o contexto do usuário terminar de carregar (loadingUser): user/userId
  // chegam antes de userData, então nomeEmpresa/chavePix ainda vêm vazios e o
  // onboarding travava mostrando empresa/PIX como pendentes mesmo preenchidos (race).
  useEffect(() => {
    if (userId && !loadingUser) {
      carregarDados();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, loadingUser]);

  const carregarDados = useCallback(async () => {
    if (!userId) return;

    try {
      setLoading(true);

      const hoje = new Date();
      const hojeStr = hoje.toISOString().split('T')[0];
      // Data local (nunca UTC) para casar com a Agenda ao contar agendamentos do dia
      const hojeLocalStr = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;

      // Período: mês atual
      const inicio = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().split('T')[0];
      const fim = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().split('T')[0];

      // Janela de 6 meses atrás (1º dia) para a série de tendência
      const inicio6m = new Date(hoje.getFullYear(), hoje.getMonth() - 5, 1).toISOString().split('T')[0];
      // Lookback dos logs de cobrança: um pagamento no início do mês costuma ter sido
      // disparado por um lembrete do fim do mês anterior — busca ~45 dias antes do 1º dia.
      const inicioLogs = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
      inicioLogs.setDate(inicioLogs.getDate() - 45);
      const inicioLogsStr = inicioLogs.toISOString().split('T')[0];
      // Mês passado (para comparação de momentum)
      const inicioMesPassado = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1).toISOString().split('T')[0];
      const fimMesPassado = new Date(hoje.getFullYear(), hoje.getMonth(), 0).toISOString().split('T')[0];

      // Queries essenciais do dashboard
      const [
        { data: todasMensalidades },
        { data: todosClientes },
        { data: whatsappConectado },
        { data: vendasData },
        { count: radarRiscoCount },
        { data: aulasHojeData },
        { data: logsCobranca },
        { data: despesasMesData },
        { data: fixosData },
        { data: agendadosHojeData },
        { count: totalEnviadosHistorico }
      ] = await Promise.all([
        // 1. Mensalidades - para KPIs (em páginas: o Supabase corta em 1000)
        buscarTodas(() => supabase
          .from('mensalidades')
          .select('id, valor, valor_pago, data_vencimento, data_pagamento, status, devedor_id, updated_at')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false')
          .order('id', { ascending: true })),

        // 2. Clientes com assinaturas, planos, telefone e nascimento (aniversariantes)
        supabase
          .from('devedores')
          .select('id, nome, responsavel_nome, telefone, data_nascimento, assinatura_ativa, lixo, plano:planos(valor)')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false'),

        // 3. Status WhatsApp conectado (para onboarding checklist)
        supabase
          .from('mensallizap')
          .select('conectado')
          .eq('user_id', userId)
          .eq('conectado', true)
          .maybeSingle(),

        // 4. Vendas (cobranças avulsas) - para incluir nos KPIs financeiros
        supabase
          .from('cobrancas_avulsas')
          .select('id, valor, data_vencimento, status, data_pagamento')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false'),

        // 5. Radar de evasão - contagem de alunos em risco alto+critico (score >= 50)
        supabase
          .from('vw_radar_evasao')
          .select('devedor_id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .gte('score_total', 50),

        // 6. Aulas de hoje - turmas/individuais ativas no dia da semana atual (com detalhes)
        supabase
          .from('aulas')
          .select('id, descricao, horario, capacidade, devedor_id, colaboradores(nome), devedores(nome, lixo), modalidades(nome, cor)')
          .eq('user_id', userId)
          .eq('ativo', true)
          .eq('dia_semana', hoje.getDay()),

        // 7. Logs de cobrança do mês - para o card "Recuperado pela cobrança automática"
        supabase
          .from('logs_mensagens')
          .select('mensalidade_id, tipo, status, enviado_em')
          .eq('user_id', userId)
          .eq('status', 'enviado')
          .gte('enviado_em', `${inicioLogsStr}T00:00:00`),

        // 8. Despesas pagas no mês - para o card "Resultado do mês" (lucro)
        supabase
          .from('despesas')
          .select('valor, status, data_pagamento')
          .eq('user_id', userId)
          .eq('status', 'pago')
          .gte('data_pagamento', inicio)
          .lte('data_pagamento', fim),

        // 9. Roster das turmas (alunos fixos ativos) - para esconder turmas vazias da agenda
        supabase
          .from('aulas_fixos')
          .select('aula_id, devedor_id, devedores!inner(lixo)')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false', { referencedTable: 'devedores' }),

        // 10. Agendamentos avulsos de hoje - turmas cujos alunos vêm de agendamento (não do roster fixo)
        supabase
          .from('agendamentos')
          .select('aula_id, devedor_id, devedores!inner(lixo)')
          .eq('user_id', userId)
          .eq('data', hojeLocalStr)
          .or('lixo.is.null,lixo.eq.false', { referencedTable: 'devedores' }),

        // 11. Conta já enviou alguma mensagem na vida? (onboarding) Sem janela de
        // data: o WhatsApp pode cair hoje e a conta continua sendo uma conta que opera.
        supabase
          .from('logs_mensagens')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('status', 'enviado')
      ]);

      // ========== PROCESSAMENTO LOCAL ==========

      const clientesAtivosSet = new Set(todosClientes?.map(c => c.id) || []);

      // Mapa devedor_id -> nome de exibição (aluno; fallback p/ responsável)
      const nomePorDevedor = {};
      // Aniversariantes: alunos que fazem aniversário de hoje até 7 dias à frente
      const hojeZero = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate());
      const listaAniversariantes = [];
      todosClientes?.forEach(c => {
        const nome = (c.nome && c.nome.trim()) || (c.responsavel_nome && c.responsavel_nome.trim()) || 'Aluno';
        nomePorDevedor[c.id] = nome;

        if (!c.data_nascimento) return;
        const partes = c.data_nascimento.split('-'); // [YYYY, MM, DD]
        if (partes.length < 3) return;
        const mesNasc = parseInt(partes[1], 10) - 1;
        const diaNasc = parseInt(partes[2], 10);
        if (Number.isNaN(mesNasc) || Number.isNaN(diaNasc)) return;
        // Próxima ocorrência do aniversário (this year; se já passou, ano que vem)
        let prox = new Date(hoje.getFullYear(), mesNasc, diaNasc);
        if (prox < hojeZero) prox = new Date(hoje.getFullYear() + 1, mesNasc, diaNasc);
        const diffDias = Math.round((prox - hojeZero) / 86400000);
        if (diffDias >= 0 && diffDias <= 7) {
          listaAniversariantes.push({ id: c.id, nome, telefone: c.telefone, dia: diaNasc, mes: mesNasc + 1, diffDias });
        }
      });
      listaAniversariantes.sort((a, b) => a.diffDias - b.diffDias);
      setAniversariantes(listaAniversariantes);

      // Quantos alunos ativos cada turma tem hoje (para esconder turmas vazias).
      // Roster = alunos fixos + agendados de hoje, sem duplicar (igual à Agenda/montarRoster).
      const rosterPorAula = {}; // aula_id -> Set(devedor_id)
      const addAoRoster = (aulaId, devedorId) => {
        if (!aulaId || !devedorId) return;
        (rosterPorAula[aulaId] || (rosterPorAula[aulaId] = new Set())).add(devedorId);
      };
      (fixosData || []).forEach(f => addAoRoster(f.aula_id, f.devedor_id));
      (agendadosHojeData || []).forEach(ag => addAoRoster(ag.aula_id, ag.devedor_id));
      const fixosPorAula = {};
      Object.keys(rosterPorAula).forEach(aulaId => { fixosPorAula[aulaId] = rosterPorAula[aulaId].size; });

      // Agenda de hoje: aulas individuais (aluno ativo) + turmas que têm ao menos 1 aluno
      const listaAulasHoje = (aulasHojeData || [])
        .filter(a => {
          if (a.devedor_id) return a.devedores && !a.devedores.lixo; // individual: aluno ativo
          return (fixosPorAula[a.id] || 0) > 0;                       // turma: precisa ter aluno
        })
        .map(a => {
          const prof = a.colaboradores?.nome || '';
          const alunos = a.devedor_id ? 1 : (fixosPorAula[a.id] || 0);
          const meta = a.devedor_id
            ? prof
            : `${alunos} ${alunos === 1 ? 'aluno' : 'alunos'}${prof ? ` · ${prof}` : ''}`;
          return {
            id: a.id,
            horario: (a.horario || '').substring(0, 5),
            titulo: a.devedor_id ? (a.devedores?.nome || 'Aluno') : (a.descricao || 'Turma'),
            meta,
            individual: !!a.devedor_id,
            cor: a.modalidades?.cor || null
          };
        })
        .sort((a, b) => a.horario.localeCompare(b.horario));
      setAulasHojeLista(listaAulasHoje);

      // Despesas pagas no mês → resultado (lucro) do mês
      const despesasMes = (despesasMesData || []).reduce((sum, d) => sum + parseFloat(d.valor || 0), 0);

      // Envios de cobrança por mensalidade (janela ampliada, ~45d antes do mês, p/ pegar
      // lembrete do fim do mês passado que gerou pgto no início deste). Guarda o 1º envio
      // para garantir que o lembrete veio ANTES do pagamento, e o último p/ o aviso de reenvio.
      const enviosPorMensalidade = agruparEnviosPorMensalidade(logsCobranca);
      const cobrancaPorMensalidade = {}; // mensalidade_id -> data (YYYY-MM-DD) do envio mais antigo
      Object.entries(enviosPorMensalidade).forEach(([id, envio]) => {
        cobrancaPorMensalidade[id] = (envio.primeiroISO || '').split('T')[0];
      });

      // Contador só do mês atual (o card diz "este mês")
      const cobrancasEnviadas = (logsCobranca || []).filter(l =>
        l.mensalidade_id && ehLogDeCobranca(l) && (l.enviado_em || '').split('T')[0] >= inicio
      ).length;

      // Itens que o gestor já dispensou da fila (guardados no navegador)
      const dispensadas = lerDispensadas(userId);

      let recebidoMes = 0;
      let recebidoMesPassado = 0;
      let valorAtraso = 0;
      // Inadimplência: das mensalidades já vencidas (até hoje) de clientes ativos,
      // quantas seguem pendentes vs. o total que deveria ter sido pago.
      let venciasNaoPagas = 0;
      let venciasTotal = 0;
      // Recuperação pela cobrança: pagas no mês, no dia do venc. ou depois, que tiveram lembrete antes
      let recuperadoValor = 0;
      let recuperadoQtd = 0;
      // Tendência: recebido por mês nos últimos 6 meses (chave 'YYYY-M')
      const recebidoPorMes = {};
      // Fila de ação e feed de vitórias
      const atrasados = [];
      const dispensados = [];
      const pagamentos = [];

      todasMensalidades?.forEach(p => {
        const valor = parseFloat(p.valor || 0);
        const valorRecebido = parseFloat((p.valor_pago != null ? p.valor_pago : p.valor) || 0);
        const dataVenc = p.data_vencimento;
        const dataPag = p.data_pagamento || (p.status === 'pago' ? (p.updated_at || '').split('T')[0] : null);

        // Recebimentos do mês (status pago, updated_at no mês atual).
        // Usa valor_pago: com multa/juros por atraso, o que entrou no caixa é maior que a mensalidade.
        if (p.status === 'pago' && p.updated_at >= `${inicio}T00:00:00` && p.updated_at <= `${fim}T23:59:59`) {
          recebidoMes += valorRecebido;
        }

        // Recebimentos do mês passado (momentum) - mesma base (updated_at)
        if (p.status === 'pago' && p.updated_at >= `${inicioMesPassado}T00:00:00` && p.updated_at <= `${fimMesPassado}T23:59:59`) {
          recebidoMesPassado += valorRecebido;
        }

        // Série de tendência (últimos 6 meses) por data de pagamento
        if (p.status === 'pago' && dataPag && dataPag >= inicio6m) {
          const [ano, mes] = dataPag.split('-');
          const chave = `${ano}-${parseInt(mes, 10) - 1}`;
          recebidoPorMes[chave] = (recebidoPorMes[chave] || 0) + valorRecebido;
        }

        // Recuperação pela cobrança automática (pagas neste mês)
        if (p.status === 'pago' && dataPag && dataPag >= inicio && dataPag <= fim) {
          // teve lembrete/cobrança registrado antes do pagamento (o lembrete plausivelmente
          // ajudou). Não exige mais pagar só no venc/depois — quem paga no dia após o venc_d3
          // também conta, o que reflete melhor o valor do piloto automático.
          const primeiraCobranca = cobrancaPorMensalidade[p.id];
          if (primeiraCobranca && primeiraCobranca <= dataPag) {
            recuperadoValor += valorRecebido;
            recuperadoQtd += 1;
          }
          // Feed de últimos pagamentos
          pagamentos.push({ id: p.id, nome: nomePorDevedor[p.devedor_id] || 'Aluno', valor: valorRecebido, data: dataPag });
        }

        // Valor em atraso (pendente com vencimento < hoje) - apenas clientes ativos
        if (p.status === 'pendente' && dataVenc < hojeStr && clientesAtivosSet.has(p.devedor_id)) {
          valorAtraso += valor;
          // Fila de ação: entra a partir de DIAS_PARA_FILA dias de atraso e enquanto
          // não estiver paga, salvo se o gestor dispensou.
          const dias = Math.floor((hoje - new Date(`${dataVenc}T00:00:00`)) / 86400000);
          if (dias >= DIAS_PARA_FILA) {
            const item = {
              id: p.id,
              devedorId: p.devedor_id,
              nome: nomePorDevedor[p.devedor_id] || 'Aluno',
              valor,
              dias,
              envio: enviosPorMensalidade[p.id] || null
            };
            (dispensadas.has(p.id) ? dispensados : atrasados).push(item);
          }
        }

        // Taxa de inadimplência (conta mensalidades vencidas de clientes ativos)
        if (dataVenc && dataVenc < hojeStr && (p.status === 'pago' || p.status === 'pendente') && clientesAtivosSet.has(p.devedor_id)) {
          venciasTotal += 1;
          if (p.status === 'pendente') venciasNaoPagas += 1;
        }
      });

      const taxaInadimplencia = venciasTotal > 0 ? (venciasNaoPagas / venciasTotal) * 100 : 0;

      // Mais antigas primeiro: a fila do card é o começo desta lista
      atrasados.sort((a, b) => b.dias - a.dias);
      const feedPagamentos = pagamentos.sort((a, b) => (a.data < b.data ? 1 : -1)).slice(0, 5);

      setTodosAtrasados(atrasados);
      setDispensadosAtrasados(ordenarPorAtraso(dispensados));
      setUltimosPagamentos(feedPagamentos);

      // Incluir vendas (cobranças avulsas) nos KPIs
      vendasData?.forEach(v => {
        const valor = parseFloat(v.valor || 0);
        const dataVenc = v.data_vencimento;

        if (v.status === 'pago' && v.data_pagamento >= inicio && v.data_pagamento <= fim) {
          recebidoMes += valor;
        }

        if (v.status === 'pendente' && dataVenc && dataVenc < hojeStr) {
          valorAtraso += valor;
        }
      });

      // MRR
      const assinaturasAtivasList = todosClientes?.filter(c => c.assinatura_ativa && c.plano?.valor) || [];
      const ativas = assinaturasAtivasList.length;
      const mrrCalculado = assinaturasAtivasList.reduce((sum, assin) => sum + (parseFloat(assin.plano?.valor) || 0), 0);

      // Onboarding: guarda só o que depende destas queries. Empresa e PIX saem
      // do contexto e são derivados por useMemo lá embaixo — se calculássemos
      // aqui, um contexto que chega atrasado congelaria o checklist errado.
      setSinaisOnboarding({
        whatsapp: !!whatsappConectado,
        cliente: (todosClientes?.length || 0) > 0,
        qtdClientes: todosClientes?.length || 0,
        jaEnviou: (totalEnviadosHistorico || 0) > 0
      });

      setDashboardData({
        mrr: mrrCalculado,
        assinaturasAtivas: ativas,
        recebimentosMes: recebidoMes,
        recebimentosMesPassado: recebidoMesPassado,
        valorEmAtraso: valorAtraso,
        alunosEmRisco: radarRiscoCount || 0,
        aulasHoje: listaAulasHoje.length,
        taxaInadimplencia,
        qtdInadimplentes: venciasNaoPagas,
        recuperadoValor,
        recuperadoQtd,
        cobrancasEnviadas,
        despesasMes,
        lucroMes: recebidoMes - despesasMes
      });

    } catch (error) {
      console.error('Erro ao carregar dados:', error);
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  /* ----------------------------------------------------------------
     Onboarding derivado — nunca um retrato do instante da query.

     O checklist já travou duas vezes mostrando empresa/PIX pendentes com
     tudo preenchido, porque era calculado dentro de carregarDados: o
     UserContext faz setUser(authUser) ANTES de buscar a linha de `usuarios`,
     então existe um render com userId preenchido e nomeEmpresa/chavePix ainda
     vazios. O efeito disparava nessa fresta e nada recalculava depois.

     Gate por `loading` do contexto não resolve o caso em que o app montou sem
     sessão (link de "ver como", aba aberta no /login): ali o loading já
     terminou em false com userData null, e o usuário chega depois pelo
     onAuthStateChange. Derivando por useMemo, quando o contexto chega o
     checklist se corrige sozinho.
  ---------------------------------------------------------------- */
  // Onboarding guiado: só WhatsApp e aluno decidem. Empresa e PIX saíram — não
  // mudam a primeira experiência. O 3º passo (receber o teste) não tem sinal no
  // banco: enviar o teste é o que grava onboarding_completed = true.
  const onboardingSteps = useMemo(() => ({
    whatsapp: sinaisOnboarding.whatsapp,
    cliente: sinaisOnboarding.cliente
  }), [sinaisOnboarding]);

  // Conta com base de verdade (3+ alunos) que já conectou OU já enviou mensagem
  // não precisa do teste: fecha sozinha. Olhar só a conexão atual fazia o passo a
  // passo voltar pra cima do painel de quem usa há meses no dia em que o WhatsApp
  // caía — e isso já tem banner próprio. Quem parou entre o passo 2 e o 3 tem
  // 1 aluno e continua vendo o passo "Ver chegando".
  const jaOperando = sinaisOnboarding.qtdClientes >= 3 && (onboardingSteps.whatsapp || sinaisOnboarding.jaEnviou);

  const mostrarChecklist = useMemo(() => {
    // Enquanto o contexto não chegou, não dá pra afirmar que falta alguma
    // coisa — mostrar aqui é justamente o que fazia o painel piscar errado.
    if (loadingUser || !userData) return false;
    // Quem já completou uma vez não vê mais.
    if (!isAdmin && userData.onboarding_completed === true) return false;
    if (isAdmin && adminViewingAs) return !jaOperando;
    return !isAdmin && !jaOperando;
  }, [loadingUser, userData, isAdmin, adminViewingAs, jaOperando]);

  // Modo foco: conta sem base mostra SÓ o onboarding (cards zerados, agenda e
  // aniversariantes vazios só competiam com o próximo passo).
  // Onboarding novo (src/onboarding): quem entrou nele vê o checklist dos 4
  // passos do prêmio no lugar do passo a passo antigo. Admin não (o status é
  // lido pela sessão, que seria a do admin). No ensaio (localhost) vale para
  // qualquer conta: lê o rascunho em memória.
  const onbNovo = useChecklistJogo(!!userId && !adminViewingAs && (!isAdmin || ehLocalhostDev()));
  const checklistJogo = onbNovo.checklist;
  // Conta do onboarding novo nunca vê o passo a passo antigo (OnboardingGuiado)
  const fluxoNovo = onbNovo.fluxoNovo;
  // Ainda no meio do onboarding (não terminou nem pulou): volta para ele
  // (no máximo uma vez por carga da página: se o onboarding não abrir, a
  // pessoa não fica indo e voltando entre as duas telas)
  useEffect(() => {
    if (onbNovo.irParaOnboarding && marcarIdaAoOnboarding(userId)) navigate('/app/onboarding', { replace: true });
  }, [onbNovo.irParaOnboarding, navigate, userId]);

  // Quem tem o checklist novo vê o painel inteiro com ele em cima (sem modo
  // foco: o checklist não tem a saída "explorar" do passo a passo antigo).
  const modoFoco = !checklistJogo && !fluxoNovo && mostrarChecklist && !explorando && sinaisOnboarding.qtdClientes < 3;

  // Marca como completo quando a conta já opera (no modo espelho a trava de
  // escrita barra o update, e tudo bem: é a conta do cliente).
  // O builder do supabase-js só dispara a requisição quando alguém chama then():
  // sem await/then esta gravação ficou meses sem acontecer, e o passo a passo
  // reaparecia pra conta antiga sempre que o WhatsApp caía.
  useEffect(() => {
    if (!userId || !userData) return;
    if (jaOperando && !isAdmin && userData.onboarding_completed !== true) {
      supabase
        .from('usuarios')
        .update({ onboarding_completed: true, onboarding_step: 4 })
        .eq('id', userId)
        .then(({ error }) => {
          if (error) console.error('Erro ao marcar onboarding como concluído:', error);
          else refreshUserData?.();
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jaOperando, isAdmin, userData, userId]);

  const formatarMoeda = (valor) => {
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    }).format(valor);
  };

  // Remove um item da fila "Precisam de você hoje" (apenas oculta; não mexe no aluno)
  const dispensarAcao = (item) => {
    salvarDispensada(userId, item.id);
    setTodosAtrasados((prev) => prev.filter((a) => a.id !== item.id));
    setDispensadosAtrasados((prev) => ordenarPorAtraso([...prev.filter((a) => a.id !== item.id), item]));
  };

  // Volta o item para a fila, na posição certa pela quantidade de dias
  const trazerDeVolta = (item) => {
    removerDispensada(userId, item.id);
    if (dispensadosAtrasados.length <= 1) setListaDispensadosAberta(false);
    setDispensadosAtrasados((prev) => prev.filter((a) => a.id !== item.id));
    setTodosAtrasados((prev) => ordenarPorAtraso([...prev.filter((a) => a.id !== item.id), item]));
    showToast(`${item.nome.split(' ')[0]} voltou para a lista`, 'success');
  };

  // "Cobrar" dentro do modal "Ver todas": os dois modais têm o mesmo z-index,
  // então a lista fecha enquanto a cobrança está aberta e volta depois.
  const cobrarDaLista = (item) => {
    setListaAtrasadosAberta(false);
    setVoltarParaLista(true);
    setItemCobranca(item);
  };

  const fecharCobranca = () => {
    setItemCobranca(null);
    if (voltarParaLista) {
      setVoltarParaLista(false);
      setListaAtrasadosAberta(true);
    }
  };

  // Envia mensagem de parabéns pelo WhatsApp para o aniversariante (1 clique)
  const enviarParabens = async (aluno) => {
    if (!aluno.telefone) {
      showToast('Este aluno não tem telefone cadastrado', 'error');
      return;
    }
    if (parabensEnviados.has(aluno.id)) return;
    const primeiroNome = aluno.nome.split(' ')[0];
    const empresa = nomeEmpresaContext || 'nossa equipe';
    const mensagem = `🎉 Feliz aniversário, ${primeiroNome}! 🥳\n\nToda a equipe da ${empresa} deseja um dia incrível e cheio de alegria pra você. Conte com a gente sempre! 💜`;
    try {
      const resultado = await whatsappService.enviarMensagem(aluno.telefone, mensagem);
      if (resultado && resultado.sucesso === false) {
        showToast(resultado.erro || 'Não foi possível enviar', 'error');
        return;
      }
      setParabensEnviados((prev) => new Set(prev).add(aluno.id));
      showToast(`Parabéns enviado para ${primeiroNome}! 🎂`, 'success');
    } catch (e) {
      showToast('Erro ao enviar: ' + e.message, 'error');
    }
  };

  // Cobrança enviada: sai da lista (card e modal), o total encolhe junto e o
  // próximo atrasado sobe para a fila do card.
  const aoEnviarCobranca = (item) => {
    showToast('Cobrança enviada pelo WhatsApp! 🚀', 'success');
    setTodosAtrasados((prev) => prev.filter((a) => a.id !== item.id));
    fecharCobranca();
  };

  const getHoraSaudacao = () => {
    const hora = new Date().getHours();
    if (hora < 12) return 'Bom dia';
    if (hora < 18) return 'Boa tarde';
    return 'Boa noite';
  };

  const getSubtitulo = () => {
    const agora = new Date();
    const diaSemana = agora.getDay();

    const frases = [
      'Mais um dia produtivo',
      'Bora trabalhar',
      'Tudo certo por aí',
      'Vamos nessa',
      'Pronto pra mais um dia',
      'Hora do café',
      'Tudo nos trilhos',
      'Como vão os negócios',
      'Que bom te ver',
      'De volta ao comando'
    ];

    const diasSemana = ['Bom domingo', 'Boa segunda-feira', 'Boa terça-feira', 'Boa quarta-feira', 'Boa quinta-feira', 'Boa sexta-feira', 'Bom sábado'];
    frases.push(diasSemana[diaSemana]);

    if (diaSemana === 1) frases.push('Bom início de semana');
    if (diaSemana === 4) frases.push('Quase lá, sexta tá chegando');
    if (diaSemana === 5) frases.push('Sextou');

    return frases[Math.floor(Math.random() * frases.length)];
  };

  const [subtitulo] = useState(getSubtitulo);

  if (loading || loadingUser) {
    return (
      <div className="home-container" style={{ padding: '24px' }}>
        <SkeletonDashboard />
      </div>
    );
  }

  const { mrr, assinaturasAtivas, recebimentosMes, recebimentosMesPassado, valorEmAtraso, alunosEmRisco, aulasHoje, qtdInadimplentes, recuperadoValor, cobrancasEnviadas, despesasMes, lucroMes } = dashboardData;

  const nomeEmpresa = nomeEmpresaContext || 'Empresa';

  // Dois cards-herói empilhados brigam entre si, e o de baixo nasce zerado numa
  // conta em onboarding (sem WhatsApp não existe cobrança automática, logo não
  // existe nada recuperado). Com o painel de primeiros passos na tela, o
  // recuperado só entra se tiver número de verdade — o que cobre a conta que já
  // cobra mas ainda não fechou todas as etapas. Sem o painel, aparece sempre,
  // inclusive zerado: aí o zero é informação legítima ("nada recuperado no mês").
  const mostrarHeroRecuperado = !mostrarChecklist || recuperadoValor > 0 || cobrancasEnviadas > 0;

  // Indicação: cada cliente indicado que assinar vale 1 mês grátis, sem limite.
  // Só para quem já paga — no teste o mês grátis ainda não significa nada.
  const indicarPeloWhatsApp = () => {
    const texto = 'Oi! Uso o Mensalli pra cobrar as mensalidades dos meus alunos no automático pelo WhatsApp e tem me ajudado muito. '
      + 'Dá uma olhada: https://www.mensalli.com.br\n\n'
      + `Se for assinar, fala que foi indicação da ${nomeEmpresa} 😉`;
    window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
  };

  // Destaca a próxima aula do dia (primeira cujo horário ainda não passou)
  const agoraHHMM = `${String(new Date().getHours()).padStart(2, '0')}:${String(new Date().getMinutes()).padStart(2, '0')}`;
  const idxProximaAula = aulasHojeLista.findIndex((a) => a.horario && a.horario >= agoraHHMM);

  // Momentum: variação % dos recebimentos vs. mês passado
  const deltaRecebimentos = recebimentosMesPassado > 0
    ? ((recebimentosMes - recebimentosMesPassado) / recebimentosMesPassado) * 100
    : null;

  const formatarDiaMes = (dataStr) => {
    if (!dataStr) return '';
    const [, mes, dia] = dataStr.split('-');
    return `${dia}/${mes}`;
  };

  const aoConcluirOnboarding = () => {
    alternarExplorando(false);
    carregarDados();
  };

  // Conta sem base: a Home é só o passo a passo. O dashboard aparece quando o
  // teste chega (ou quando a pessoa escolhe explorar antes).
  if (modoFoco) {
    return (
      <div className="home-container">
      <div className="home-header">
        <div className="home-welcome">
          <h1>{getHoraSaudacao()}! 👋</h1>
          <p>{subtitulo}, <strong>{nomeCompleto ? nomeCompleto.split(' ')[0] : nomeEmpresa}</strong></p>
        </div>
      </div>
        {checklistJogo ? <ChecklistJogo status={checklistJogo} /> : (
          <OnboardingGuiado
            sinais={onboardingSteps}
            onExplorar={() => alternarExplorando(true)}
            onConcluir={aoConcluirOnboarding}
          />
        )}
        {perfilNegocioModal}
      </div>
    );
  }

  return (
    <div className="home-container">
      {/* ============================================================
          Home enxuta (repaginada 28/11/2026). Ordem pensada no dia do dono:
            1. saudação (+ quadro de indicação)
            2. Precisam de você hoje — a ação do dia
            3. Resumo do mês — 5 números (StatCard do DS)
            4. Hoje — agenda + aniversariantes
            5. Últimos pagamentos
          Saíram: gráfico de 6 meses (fica em Relatórios), taxa de
          inadimplência (o "Em atraso" já diz quantas estão vencidas) e o
          cartão grande "Recuperado" (virou a linha de apoio do Recebido).
          ============================================================ */}
      <div className="hm-topo">
        <div className="hm-saudacao">
          <h1>{getHoraSaudacao()}, {nomeCompleto ? nomeCompleto.split(' ')[0] : nomeEmpresa}!</h1>
          <p>{subtitulo}</p>
        </div>
        {/* Programa de indicação: o quadro verde (o dono preferiu ao link
            discreto). Só para quem já paga. */}
        {planoPago && (
          <div className="home-indicacao">
            <div className="home-indicacao-icon">
              <Icon icon="mdi:gift" width="24" />
            </div>
            <div className="home-indicacao-texto">
              <strong>Indique e ganhe <span className="home-indicacao-destaque">1 mês grátis</span></strong>
              <span>Sem limite: indicou 3 que assinaram, ganha 3 meses.</span>
            </div>
            <button type="button" className="home-indicacao-btn" onClick={indicarPeloWhatsApp}>
              <Icon icon="mdi:whatsapp" width="18" />
              Indicar
            </button>
          </div>
        )}
      </div>

      {/* Fora do modo foco: quem escolheu explorar ganha uma faixa pra retomar;
          quem já tem base mas não conectou vê o passo a passo em cima do painel. */}
      {checklistJogo && <ChecklistJogo status={checklistJogo} />}
      {!checklistJogo && !fluxoNovo && mostrarChecklist && explorando && (
        <div className="onbg-retomar">
          <span>
            <Icon icon="mdi:rocket-launch-outline" width="18" />
            Falta pouco pra sua cobrança rodar sozinha: cadastrar 1 aluno, ver a mensagem e conectar seu WhatsApp.
          </span>
          <button type="button" onClick={() => alternarExplorando(false)}>
            Continuar configuração <Icon icon="mdi:arrow-right" width="16" />
          </button>
        </div>
      )}
      {!checklistJogo && !fluxoNovo && mostrarChecklist && !explorando && (
        <OnboardingGuiado sinais={onboardingSteps} onConcluir={aoConcluirOnboarding} />
      )}

      {/* Novidades do produto. Vem DEPOIS do onboarding de propósito. */}
      <NovidadesPainel segurarAnuncio={!perfilResolvido} />
      {perfilNegocioModal}

      {/* 1. Precisam de você hoje — exclusivo Pro */}
      <FeatureLocked locked={!isProOrAbove} requiredPlan="Pro" featureName='A fila "Precisam de você hoje"'>
        <Card padding="none" className="hm-bloco">
          <div className="hm-bloco__topo">
            <div>
              <h2 className="hm-bloco__titulo">Precisam de você hoje</h2>
              <p className="hm-bloco__sub">Vencidas há {DIAS_PARA_FILA}+ dias e ainda sem pagamento</p>
            </div>
            {isProOrAbove && totalAtrasados > 0 && <Badge variant="danger" size="md">{totalAtrasados}</Badge>}
          </div>
          {acoesHoje.length === 0 ? (
            <p className="hm-vazio">
              <Icon icon="mdi:check-circle-outline" width="18" />
              Ninguém vencido há mais de {DIAS_PARA_FILA} dias. Tudo em dia!
            </p>
          ) : (
            <div>
              {acoesHoje.map((a) => (
                <div key={a.id} className="hm-linha">
                  <div className="hm-linha__info">
                    <span className="hm-linha__nome">{a.nome}</span>
                    <span className="hm-linha__sub">{a.dias} {a.dias === 1 ? 'dia' : 'dias'} em atraso · {formatarMoeda(a.valor)}</span>
                  </div>
                  <Button variant="whatsapp" size="sm" icon="ic:baseline-whatsapp" onClick={() => setItemCobranca(a)}>
                    Cobrar
                  </Button>
                  <Button variant="ghost" size="sm" icon="mdi:close" iconOnly
                    aria-label={`Tirar ${a.nome} da lista (não quero cobrar)`} title="Tirar da lista"
                    onClick={() => dispensarAcao(a)} />
                </div>
              ))}
            </div>
          )}
          {/* A fila é curta de propósito; o resto abre num modal com o mesmo botão Cobrar */}
          {isProOrAbove && (totalAtrasados > acoesHoje.length || dispensadosAtrasados.length > 0) && (
            <div className="hm-bloco__rodape">
              {totalAtrasados > acoesHoje.length && (
                <Button variant="ghost" size="sm" iconRight="mdi:arrow-right" onClick={() => setListaAtrasadosAberta(true)}>
                  Ver todas as {totalAtrasados} em atraso
                </Button>
              )}
              {/* Quem foi tirado da lista sem querer volta por aqui */}
              {dispensadosAtrasados.length > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setListaDispensadosAberta(true)}>
                  Ver dispensados ({dispensadosAtrasados.length})
                </Button>
              )}
            </div>
          )}
        </Card>
      </FeatureLocked>

      {/* 2. Resumo do mês */}
      <h2 className="hm-secao">Resumo do mês</h2>
      <div className="hm-numeros">
        <StatCard
          size={isMobile ? 'sm' : 'md'}
          label="Recebido no mês"
          value={formatarMoeda(recebimentosMes)}
          icon="mdi:cash-check"
          accent="success"
          delta={deltaRecebimentos === null ? undefined : {
            value: `${deltaRecebimentos >= 0 ? '+' : ''}${deltaRecebimentos.toFixed(0)}%`,
            direction: deltaRecebimentos > 0 ? 'up' : deltaRecebimentos < 0 ? 'down' : 'flat',
            label: 'vs. mês passado'
          }}
          hint={mostrarHeroRecuperado && recuperadoValor > 0
            ? `${formatarMoeda(recuperadoValor)} recuperados pela cobrança automática`
            : (deltaRecebimentos === null ? 'Sem base do mês passado' : undefined)}
          onClick={() => navigate('/app/financeiro?status=pago')}
        />
        <StatCard
          size={isMobile ? 'sm' : 'md'}
          label="Em atraso"
          value={formatarMoeda(valorEmAtraso)}
          icon="mdi:alert-outline"
          accent={valorEmAtraso > 0 ? 'danger' : 'success'}
          hint={qtdInadimplentes === 0 ? 'Nenhuma vencida' : qtdInadimplentes === 1 ? '1 mensalidade vencida' : `${qtdInadimplentes} mensalidades vencidas`}
          onClick={() => navigate('/app/financeiro?status=atrasado')}
        />
        <StatCard
          size={isMobile ? 'sm' : 'md'}
          label="Resultado do mês"
          value={<span style={{ color: lucroMes > 0 ? 'var(--success-700)' : lucroMes < 0 ? 'var(--danger-700)' : undefined }}>{formatarMoeda(lucroMes)}</span>}
          icon="mdi:wallet-outline"
          accent={lucroMes < 0 ? 'danger' : 'primary'}
          hint={`${formatarMoeda(despesasMes)} em despesas`}
          onClick={() => navigate('/app/financeiro?aba=despesas')}
        />
        <StatCard
          size={isMobile ? 'sm' : 'md'}
          label="Receita recorrente"
          value={formatarMoeda(mrr)}
          icon="mdi:trending-up"
          accent="info"
          hint={assinaturasAtivas === 1 ? '1 assinatura ativa' : `${assinaturasAtivas} assinaturas ativas`}
          onClick={() => navigate('/app/clientes?status=ativo')}
        />
        <StatCard
          size={isMobile ? 'sm' : 'md'}
          label="Risco de evasão"
          value={alunosEmRisco}
          icon="mdi:radar"
          accent={alunosEmRisco > 0 ? 'warning' : 'neutral'}
          hint={alunosEmRisco === 1 ? 'aluno com risco alto' : 'alunos com risco alto'}
          onClick={() => navigate('/app/clientes?aba=radar')}
        />
      </div>

      {/* Vendas da Loja (Mensalli Vendas): só com a loja no ar */}
      {lojaAtiva && (
        <div className="hm-loja">
          <LojaResumoCard userId={userId} />
        </div>
      )}

      {/* 3. Hoje: agenda + aniversariantes */}
      <div className="hm-duas">
        <Card padding="none" className="hm-bloco">
          <div className="hm-bloco__topo">
            <div>
              <h2 className="hm-bloco__titulo">Sua agenda de hoje</h2>
              <p className="hm-bloco__sub">{aulasHoje} {aulasHoje === 1 ? 'aula na grade' : 'aulas na grade'}</p>
            </div>
          </div>
          {aulasHojeLista.length === 0 ? (
            <p className="hm-vazio">
              <Icon icon="mdi:calendar-blank-outline" width="18" />
              Nenhuma aula na grade de hoje.
            </p>
          ) : (
            <div>
              {aulasHojeLista.map((a, idx) => (
                <div key={a.id} className="hm-linha">
                  <span className="hm-hora" style={a.cor ? { color: a.cor, borderColor: a.cor } : undefined}>
                    {a.horario || '--:--'}
                  </span>
                  <div className="hm-linha__info">
                    <span className="hm-linha__nome">{a.titulo}</span>
                    {a.meta && <span className="hm-linha__sub">{a.meta}</span>}
                  </div>
                  {idx === idxProximaAula && <Badge variant="success" size="sm">Próxima</Badge>}
                </div>
              ))}
            </div>
          )}
          <div className="hm-bloco__rodape">
            <Button variant="ghost" size="sm" iconRight="mdi:arrow-right" onClick={() => navigate('/app/horarios')}>
              Ver horários
            </Button>
          </div>
        </Card>

        <Card padding="none" className="hm-bloco">
          <div className="hm-bloco__topo">
            <div>
              <h2 className="hm-bloco__titulo">Aniversariantes da semana</h2>
              <p className="hm-bloco__sub">Próximos 7 dias</p>
            </div>
            {aniversariantes.length > 0 && <Badge variant="default" size="md">{aniversariantes.length}</Badge>}
          </div>
          {aniversariantes.length === 0 ? (
            <p className="hm-vazio">
              <Icon icon="mdi:cake-variant-outline" width="18" />
              Nenhum aniversariante nos próximos 7 dias.
            </p>
          ) : (
            <div>
              {aniversariantes.map((a) => {
                const enviado = parabensEnviados.has(a.id);
                const quando = a.diffDias === 0
                  ? 'Hoje'
                  : a.diffDias === 1
                    ? 'Amanhã'
                    : `${String(a.dia).padStart(2, '0')}/${String(a.mes).padStart(2, '0')}`;
                return (
                  <div key={a.id} className="hm-linha">
                    <div className="hm-linha__info">
                      <span className="hm-linha__nome">{a.nome}</span>
                      <span className="hm-linha__sub" style={a.diffDias === 0 ? { color: 'var(--color-brand-fill)', fontWeight: 600 } : undefined}>{quando}</span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      icon={enviado ? 'mdi:check' : 'ic:baseline-whatsapp'}
                      onClick={() => enviarParabens(a)}
                      disabled={enviado || !a.telefone}
                      title={!a.telefone ? 'Sem telefone cadastrado' : 'Enviar parabéns pelo WhatsApp'}
                    >
                      {enviado ? 'Enviado' : 'Parabenizar'}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* 4. Últimos pagamentos */}
      <Card padding="none" className="hm-bloco">
        <div className="hm-bloco__topo">
          <div>
            <h2 className="hm-bloco__titulo">Últimos pagamentos</h2>
          </div>
        </div>
        {ultimosPagamentos.length === 0 ? (
          <p className="hm-vazio">
            <Icon icon="mdi:timer-sand" width="18" />
            Nenhum pagamento recebido este mês ainda.
          </p>
        ) : (
          <div>
            {ultimosPagamentos.map((p) => (
              <div key={p.id} className="hm-linha">
                <div className="hm-linha__info">
                  <span className="hm-linha__nome">{p.nome}</span>
                  <span className="hm-linha__sub">{formatarDiaMes(p.data)}</span>
                </div>
                <span className="hm-valor-pago">+{formatarMoeda(p.valor)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {itemCobranca && (
        <ModalCobranca
          item={itemCobranca}
          envio={itemCobranca.envio}
          onFechar={fecharCobranca}
          onEnviado={aoEnviarCobranca}
        />
      )}

      <Modal
        isOpen={listaAtrasadosAberta}
        onClose={() => setListaAtrasadosAberta(false)}
        title={`Em atraso há ${DIAS_PARA_FILA}+ dias`}
        subtitle={`${todosAtrasados.length} ${todosAtrasados.length === 1 ? 'mensalidade' : 'mensalidades'} sem pagamento, das mais antigas para as mais novas`}
        size="md"
      >
        <Modal.Body padding="none">
          {todosAtrasados.length === 0 ? (
            <p className="hm-vazio">
              <Icon icon="mdi:check-circle-outline" width="18" />
              Ninguém vencido há mais de {DIAS_PARA_FILA} dias. Tudo em dia!
            </p>
          ) : (
            todosAtrasados.map((a) => (
              <div key={a.id} className="hm-linha">
                <div className="hm-linha__info">
                  <span className="hm-linha__nome">{a.nome}</span>
                  <span className="hm-linha__sub">{a.dias} {a.dias === 1 ? 'dia' : 'dias'} em atraso · {formatarMoeda(a.valor)}</span>
                </div>
                <Button variant="whatsapp" size="sm" icon="ic:baseline-whatsapp" onClick={() => cobrarDaLista(a)}>
                  Cobrar
                </Button>
                <Button variant="ghost" size="sm" icon="mdi:close" iconOnly
                  aria-label={`Tirar ${a.nome} da lista (não quero cobrar)`} title="Tirar da lista"
                  onClick={() => dispensarAcao(a)} />
              </div>
            ))
          )}
        </Modal.Body>
        <Modal.Footer align="between">
          <Button variant="ghost" size="sm" iconRight="mdi:arrow-right" onClick={() => navigate('/app/financeiro?status=atrasado')}>
            Abrir no Financeiro
          </Button>
          <Button variant="outline" size="sm" onClick={() => setListaAtrasadosAberta(false)}>
            Fechar
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal
        isOpen={listaDispensadosAberta}
        onClose={() => setListaDispensadosAberta(false)}
        title="Dispensados da lista"
        subtitle="Em atraso, mas tirados da lista. Traga de volta para cobrar."
        size="md"
      >
        <Modal.Body padding="none">
          {dispensadosAtrasados.map((a) => (
            <div key={a.id} className="hm-linha">
              <div className="hm-linha__info">
                <span className="hm-linha__nome">{a.nome}</span>
                <span className="hm-linha__sub">{a.dias} {a.dias === 1 ? 'dia' : 'dias'} em atraso · {formatarMoeda(a.valor)}</span>
              </div>
              <Button variant="outline" size="sm" icon="mdi:undo" onClick={() => trazerDeVolta(a)}>
                Trazer de volta
              </Button>
            </div>
          ))}
        </Modal.Body>
        <Modal.Footer align="end">
          <Button variant="outline" size="sm" onClick={() => setListaDispensadosAberta(false)}>
            Fechar
          </Button>
        </Modal.Footer>
      </Modal>

    </div>
  );
}

export default Home;
