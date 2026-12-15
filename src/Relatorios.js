import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from './supabaseClient';
import { Icon } from '@iconify/react';
import DateRangePicker from './DateRangePicker';
import { BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import useWindowSize from './hooks/useWindowSize';
import Card from './design-system/components/Card';
import StatCard from './design-system/components/StatCard';
import Button from './design-system/components/Button';
import Badge from './design-system/components/Badge';
import Modal from './design-system/components/Modal';
import Input from './design-system/components/Input';
import { useUserPlan } from './hooks/useUserPlan';
import { useUser } from './contexts/UserContext';
import FeatureLocked from './FeatureLocked';
import NpsRelatorio from './components/NpsRelatorio';
import FrequenciaAlunos from './components/FrequenciaAlunos';
import { SkeletonDashboard } from './components/Skeleton';
import { showToast } from './Toast';
import './Home.css';
import './Relatorios.css';
import buscarTodas from './utils/buscarTodas';

// YYYY-MM-DD no fuso local: toISOString() usa UTC e depois das 21h ja aponta pro dia seguinte
const paraISOLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function Relatorios() {
  const navigate = useNavigate();
  const { userId } = useUser();
  const { isLocked, loading: loadingPlan } = useUserPlan();
  const { isMobile } = useWindowSize();
  const [loading, setLoading] = useState(true);
  const [periodo, setPeriodo] = useState('mes_atual');

  const [dados, setDados] = useState({
    mrr: 0,
    assinaturasAtivas: 0,
    recebimentosMes: 0,
    valorEmAtraso: 0,
    clientesInadimplentes: 0,
    receitaProjetadaMes: 0,
    taxaCancelamento: 0,
    mensalidadesVencer7Dias: 0,
    statusAcesso: {
      emDia: { valor: 0, clientes: 0 },
      atrasoRecente: { valor: 0, clientes: 0 },
      bloqueado: { valor: 0, clientes: 0 },
      inativo: { valor: 0, clientes: 0 }
    },
    graficoRecebimentoVsVencimento: [],
    distribuicaoStatus: { emDia: 0, aVencer: 0, atrasadas: 0, canceladas: 0 },
    despesasPagoMes: 0,
    despesasPendenteMes: 0,
    despesasTotalMes: 0,
    saldoAtual: 0,
    saldoInicial: 0,
    saldoInicialData: null,
    saldoEntradas: 0,
    saldoSaidas: 0
  });

  // Modal de ajuste de saldo
  const [mostrarModalSaldo, setMostrarModalSaldo] = useState(false);
  const [formSaldoValor, setFormSaldoValor] = useState('');
  const [salvandoSaldo, setSalvandoSaldo] = useState(false);

  useEffect(() => {
    if (userId) {
      carregarDados();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, periodo]);

  const obterDatasPeriodo = () => {
    const hoje = new Date();
    let inicio, fim;

    if (typeof periodo === 'string' && periodo.startsWith('mes:')) {
      // Mês específico no formato "mes:AAAA-MM"
      const [ano, mes] = periodo.slice(4).split('-').map(Number);
      inicio = new Date(ano, mes - 1, 1).toISOString().split('T')[0];
      fim = new Date(ano, mes, 0).toISOString().split('T')[0];
    } else if (periodo === 'mes_atual') {
      inicio = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().split('T')[0];
      fim = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().split('T')[0];
    } else if (periodo === 'mes_anterior') {
      inicio = new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1).toISOString().split('T')[0];
      fim = new Date(hoje.getFullYear(), hoje.getMonth(), 0).toISOString().split('T')[0];
    } else if (periodo === 'ultimos_3_meses') {
      inicio = new Date(hoje.getFullYear(), hoje.getMonth() - 2, 1).toISOString().split('T')[0];
      fim = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().split('T')[0];
    } else if (periodo === 'ultimos_6_meses') {
      inicio = new Date(hoje.getFullYear(), hoje.getMonth() - 5, 1).toISOString().split('T')[0];
      fim = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().split('T')[0];
    } else if (periodo === 'este_ano') {
      inicio = new Date(hoje.getFullYear(), 0, 1).toISOString().split('T')[0];
      fim = new Date(hoje.getFullYear(), 11, 31).toISOString().split('T')[0];
    } else {
      inicio = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().split('T')[0];
      fim = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).toISOString().split('T')[0];
    }

    return { inicio, fim };
  };

  const carregarDados = useCallback(async () => {
    if (!userId) return;

    try {
      setLoading(true);

      const { inicio, fim } = obterDatasPeriodo();
      const hoje = paraISOLocal(new Date());

      const seteDiasFrente = new Date();
      seteDiasFrente.setDate(seteDiasFrente.getDate() + 7);
      const seteDiasFrenteStr = paraISOLocal(seteDiasFrente);

      const tresMesesAtras = new Date();
      tresMesesAtras.setMonth(tresMesesAtras.getMonth() - 2);
      const tresMesesAtrasInicio = new Date(tresMesesAtras.getFullYear(), tresMesesAtras.getMonth(), 1).toISOString().split('T')[0];
      const mesAtualFim = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString().split('T')[0];

      const [
        { data: todasMensalidades },
        { data: todosClientes },
        { data: todasDespesas, error: erroDespesas },
        { data: todasVendas },
        { data: dadosUsuario }
      ] = await Promise.all([
        // Em páginas: o Supabase corta em 1000 (ver utils/buscarTodas.js).
        buscarTodas(() => supabase
          .from('mensalidades')
          .select('id, valor, valor_pago, data_vencimento, status, devedor_id, is_mensalidade, updated_at, data_pagamento')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false')
          .order('id', { ascending: true })),

        supabase
          .from('devedores')
          .select('id, assinatura_ativa, bolsista, lixo, plano:planos(valor)')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false'),

        supabase
          .from('despesas')
          .select('id, valor, status, data_vencimento, data_pagamento')
          .eq('user_id', userId),

        supabase
          .from('cobrancas_avulsas')
          .select('id, valor, data_vencimento, status, data_pagamento')
          .eq('user_id', userId)
          .or('lixo.is.null,lixo.eq.false'),

        supabase
          .from('usuarios')
          .select('saldo_inicial, saldo_inicial_data')
          .eq('id', userId)
          .maybeSingle()
      ]);

      // ========== PROCESSAMENTO ==========
      const clientesAtivosSet = new Set(todosClientes?.map(c => c.id) || []);

      let recebidoMes = 0;
      let valorAtraso = 0;
      const clientesAtrasadosSet = new Set();
      let aReceberMes = 0;
      let vencer7Dias = 0;
      const recebidosPorMes = {};
      const vencidosPorMes = {};
      let emDia = 0, aVencer = 0, atrasadas = 0, canceladas = 0;
      const mensalidadesPorCliente = {};

      todasMensalidades?.forEach(p => {
        const valor = parseFloat(p.valor || 0);
        // O que entrou no caixa != valor da mensalidade: a baixa registra multa/juros
        // e desconto em valor_pago. Base pra "a receber"/"em atraso", pago pra "recebido".
        const recebido = p.valor_pago != null ? parseFloat(p.valor_pago) || 0 : valor;
        const dataVenc = p.data_vencimento;
        const mesAnoVenc = dataVenc?.substring(0, 7);
        const mesAnoUpdate = p.updated_at?.substring(0, 7);

        if (p.status === 'pago' && p.updated_at >= `${inicio}T00:00:00` && p.updated_at <= `${fim}T23:59:59`) {
          recebidoMes += recebido;
        }

        if (p.status === 'pendente' && dataVenc < hoje && clientesAtivosSet.has(p.devedor_id)) {
          valorAtraso += valor;
          clientesAtrasadosSet.add(p.devedor_id);
        }

        if (['pendente', 'atrasado'].includes(p.status) && dataVenc >= inicio && dataVenc <= fim) {
          aReceberMes += valor;
        }

        if (['pendente', 'atrasado'].includes(p.status) && dataVenc >= hoje && dataVenc <= seteDiasFrenteStr) {
          vencer7Dias += valor;
        }

        if (p.status === 'pago' && p.updated_at >= `${tresMesesAtrasInicio}T00:00:00` && p.updated_at <= `${mesAtualFim}T23:59:59`) {
          if (!recebidosPorMes[mesAnoUpdate]) recebidosPorMes[mesAnoUpdate] = 0;
          recebidosPorMes[mesAnoUpdate] += recebido;
        }

        if (dataVenc >= tresMesesAtrasInicio && dataVenc <= mesAtualFim) {
          if (!vencidosPorMes[mesAnoVenc]) vencidosPorMes[mesAnoVenc] = 0;
          vencidosPorMes[mesAnoVenc] += valor;
        }

        if (p.status === 'pago') {
          emDia++;
        } else if (p.status === 'cancelado') {
          canceladas++;
        } else if (p.status === 'pendente' && dataVenc < hoje) {
          atrasadas++;
        } else if (p.status === 'pendente') {
          aVencer++;
        }

        if (p.is_mensalidade) {
          if (!mensalidadesPorCliente[p.devedor_id] ||
              new Date(dataVenc) > new Date(mensalidadesPorCliente[p.devedor_id].data_vencimento)) {
            mensalidadesPorCliente[p.devedor_id] = p;
          }
        }
      });

      // Incluir vendas (cobranças avulsas) nos KPIs
      (todasVendas || []).forEach(v => {
        const valor = parseFloat(v.valor || 0);
        const dataVenc = v.data_vencimento;
        const dataPgto = v.data_pagamento;
        const mesAnoVenc = dataVenc?.substring(0, 7);
        const mesAnoPgto = dataPgto?.substring(0, 7);

        if (v.status === 'pago' && dataPgto >= inicio && dataPgto <= fim) {
          recebidoMes += valor;
        }

        if (v.status === 'pendente' && dataVenc && dataVenc < hoje) {
          valorAtraso += valor;
        }

        if (v.status === 'pendente' && dataVenc >= inicio && dataVenc <= fim) {
          aReceberMes += valor;
        }

        if (v.status === 'pendente' && dataVenc >= hoje && dataVenc <= seteDiasFrenteStr) {
          vencer7Dias += valor;
        }

        if (v.status === 'pago' && dataPgto >= tresMesesAtrasInicio && dataPgto <= mesAtualFim) {
          if (!recebidosPorMes[mesAnoPgto]) recebidosPorMes[mesAnoPgto] = 0;
          recebidosPorMes[mesAnoPgto] += valor;
        }

        if (dataVenc && dataVenc >= tresMesesAtrasInicio && dataVenc <= mesAtualFim) {
          if (!vencidosPorMes[mesAnoVenc]) vencidosPorMes[mesAnoVenc] = 0;
          vencidosPorMes[mesAnoVenc] += valor;
        }

        if (v.status === 'pago') emDia++;
        else if (v.status === 'cancelado') canceladas++;
        else if (v.status === 'pendente' && dataVenc && dataVenc < hoje) atrasadas++;
        else if (v.status === 'pendente') aVencer++;
      });

      // Despesas
      if (erroDespesas) console.error('Erro ao buscar despesas:', erroDespesas);
      let despPagoMes = 0, despPendenteMes = 0, despTotalMes = 0;
      (todasDespesas || []).forEach(d => {
        const valor = parseFloat(d.valor || 0);
        const dataRef = d.status === 'pago' && d.data_pagamento ? d.data_pagamento : d.data_vencimento;
        if (dataRef >= inicio && dataRef <= fim) {
          despTotalMes += valor;
          if (d.status === 'pago') despPagoMes += valor;
          if (d.status === 'pendente') despPendenteMes += valor;
        }
      });

      // Gráfico últimos 3 meses
      const graficoMeses = [];
      for (let i = 2; i >= 0; i--) {
        const mesData = new Date();
        mesData.setMonth(mesData.getMonth() - i);
        const mesAno = `${mesData.getFullYear()}-${String(mesData.getMonth() + 1).padStart(2, '0')}`;
        graficoMeses.push({
          mes: mesData.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }),
          recebido: recebidosPorMes[mesAno] || 0,
          vencido: vencidosPorMes[mesAno] || 0
        });
      }

      // Taxa de cancelamento
      const totalClientesGeral = todosClientes?.length || 0;
      const clientesCancelados = todosClientes?.filter(c => c.assinatura_ativa === false && !c.bolsista).length || 0;
      const taxaCancel = totalClientesGeral > 0 ? (clientesCancelados / totalClientesGeral) * 100 : 0;

      // MRR
      const assinaturasAtivasList = todosClientes?.filter(c => c.assinatura_ativa && c.plano?.valor) || [];
      const ativas = assinaturasAtivasList.length;
      const mrrCalculado = assinaturasAtivasList.reduce((sum, assin) => sum + (parseFloat(assin.plano?.valor) || 0), 0);

      // Status Operacional de Acesso
      const statusData = {
        emDia: { valor: 0, clientes: new Set() },
        atrasoRecente: { valor: 0, clientes: new Set() },
        bloqueado: { valor: 0, clientes: new Set() },
        inativo: { valor: 0, clientes: new Set() }
      };

      Object.values(mensalidadesPorCliente).forEach(m => {
        const valor = parseFloat(m.valor || 0);
        if (m.status === 'pago') {
          statusData.emDia.valor += valor;
          statusData.emDia.clientes.add(m.devedor_id);
        } else {
          const diasAtraso = calcularDiasAtraso(m.data_vencimento);
          if (diasAtraso >= 1 && diasAtraso <= 7) {
            statusData.atrasoRecente.valor += valor;
            statusData.atrasoRecente.clientes.add(m.devedor_id);
          } else if (diasAtraso > 7 && diasAtraso <= 30) {
            statusData.bloqueado.valor += valor;
            statusData.bloqueado.clientes.add(m.devedor_id);
          } else if (diasAtraso > 30) {
            statusData.inativo.valor += valor;
            statusData.inativo.clientes.add(m.devedor_id);
          }
        }
      });

      // Saldo em conta = (total entradas pagas − total saídas pagas) + ajuste manual.
      // O ajuste é só um delta de correção pra bater com o saldo real do banco.
      // Qualquer receita/despesa paga (passada ou futura) sempre influencia o saldo.
      const saldoAjuste = Number(dadosUsuario?.saldo_inicial) || 0;
      const saldoInicialData = dadosUsuario?.saldo_inicial_data || null;

      let entradasTotal = 0;
      let saidasTotal = 0;

      todasMensalidades?.forEach(p => {
        if (p.status === 'pago') entradasTotal += Number(p.valor) || 0;
      });

      (todasVendas || []).forEach(v => {
        if (v.status === 'pago') entradasTotal += Number(v.valor) || 0;
      });

      (todasDespesas || []).forEach(d => {
        if (d.status === 'pago') saidasTotal += Number(d.valor) || 0;
      });

      const saldoAtual = entradasTotal - saidasTotal + saldoAjuste;

      setDados({
        mrr: mrrCalculado,
        assinaturasAtivas: ativas,
        recebimentosMes: recebidoMes,
        valorEmAtraso: valorAtraso,
        clientesInadimplentes: clientesAtrasadosSet.size,
        receitaProjetadaMes: recebidoMes + aReceberMes,
        taxaCancelamento: taxaCancel,
        mensalidadesVencer7Dias: vencer7Dias,
        statusAcesso: {
          emDia: { valor: statusData.emDia.valor, clientes: statusData.emDia.clientes.size },
          atrasoRecente: { valor: statusData.atrasoRecente.valor, clientes: statusData.atrasoRecente.clientes.size },
          bloqueado: { valor: statusData.bloqueado.valor, clientes: statusData.bloqueado.clientes.size },
          inativo: { valor: statusData.inativo.valor, clientes: statusData.inativo.clientes.size }
        },
        graficoRecebimentoVsVencimento: graficoMeses,
        distribuicaoStatus: { emDia, aVencer, atrasadas, canceladas },
        despesasPagoMes: despPagoMes,
        despesasPendenteMes: despPendenteMes,
        despesasTotalMes: despTotalMes,
        saldoAtual,
        saldoInicial: saldoAjuste,
        saldoInicialData,
        saldoEntradas: entradasTotal,
        saldoSaidas: saidasTotal
      });

    } catch (error) {
      console.error('Erro ao carregar dados:', error);
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, periodo]);

  const formatarMoeda = (valor) => {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(valor);
  };

  // Eixo do gráfico: "R$ 1,2 mil" em vez de "R$ 1.234,56"
  const formatarMoedaCurta = (valor) => {
    if (Math.abs(valor) >= 1000) return `R$ ${(valor / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
    return `R$ ${Math.round(valor)}`;
  };

  const calcularDiasAtraso = (dataVencimento) => {
    const hoje = new Date();
    const vencimento = new Date(dataVencimento);
    const diff = Math.floor((hoje - vencimento) / (1000 * 60 * 60 * 24));
    return diff > 0 ? diff : 0;
  };

  if (loading || loadingPlan) {
    return (
      <div className="relatorios-container">
        <SkeletonDashboard />
      </div>
    );
  }

  const {
    mrr, assinaturasAtivas, recebimentosMes, valorEmAtraso, clientesInadimplentes,
    receitaProjetadaMes, taxaCancelamento, mensalidadesVencer7Dias,
    statusAcesso, graficoRecebimentoVsVencimento, distribuicaoStatus,
    despesasPagoMes, despesasPendenteMes,
    saldoAtual, saldoInicial, saldoInicialData, saldoEntradas, saldoSaidas
  } = dados;

  const proLocked = isLocked('pro');

  const abrirModalSaldo = () => {
    setFormSaldoValor(saldoAtual ? String(saldoAtual.toFixed(2)) : '');
    setMostrarModalSaldo(true);
  };

  const fecharModalSaldo = () => {
    setMostrarModalSaldo(false);
    setFormSaldoValor('');
  };

  const salvarSaldo = async () => {
    const valorReal = parseFloat(formSaldoValor);
    if (isNaN(valorReal)) {
      showToast('Informe um valor válido', 'erro');
      return;
    }
    setSalvandoSaldo(true);
    try {
      // Delta = saldo real informado − saldo que o sistema calcula só pelas movimentações.
      // Assim, o ajuste corrige a defasagem e qualquer movimento futuro/passado continua somando.
      const delta = valorReal - (saldoEntradas - saldoSaidas);
      const hoje = new Date().toISOString().split('T')[0];
      const { error } = await supabase
        .from('usuarios')
        .update({ saldo_inicial: delta, saldo_inicial_data: hoje })
        .eq('id', userId);
      if (error) throw error;
      showToast('Saldo atualizado', 'sucesso');
      fecharModalSaldo();
      await carregarDados();
    } catch (err) {
      console.error('Erro ao salvar saldo:', err);
      showToast('Erro ao salvar saldo', 'erro');
    } finally {
      setSalvandoSaldo(false);
    }
  };

  const formatarDataExtensa = (iso) => {
    if (!iso) return null;
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  };

  const resultado = recebimentosMes - despesasPagoMes;
  const aReceber = Math.max(receitaProjetadaMes - recebimentosMes, 0);
  const pctRecebido = receitaProjetadaMes > 0 ? Math.round((recebimentosMes / receitaProjetadaMes) * 100) : null;
  const ticketMedio = assinaturasAtivas > 0 ? mrr / assinaturasAtivas : 0;
  const tamanho = isMobile ? 'sm' : 'md';
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

  // Cores dos gráficos = tokens do DS (recharts não lê variável CSS)
  const COR = { recebido: '#4CAF50', vencido: '#FF9800', aVencer: '#2196F3', atrasada: '#F44336', cancelada: '#94A3B8' };

  const FAIXAS_ATRASO = [
    { chave: 'emDia', titulo: 'Em dia', desc: 'Última mensalidade paga', tom: 'success' },
    { chave: 'atrasoRecente', titulo: '1 a 7 dias de atraso', desc: 'Ainda dá para cobrar com leveza', tom: 'warning' },
    { chave: 'bloqueado', titulo: '8 a 30 dias de atraso', desc: 'Hora de conversar', tom: 'danger' },
    { chave: 'inativo', titulo: 'Mais de 30 dias', desc: 'Risco de perder o aluno', tom: 'neutral' }
  ];

  return (
    <div className="relatorios-container rl">
      {/* ============================================================
          Relatórios — repaginada de dezembro/2026. A ordem segue as
          perguntas do dono de academia/estúdio:
            1. Quanto tenho em conta?            (Saldo)
            2. Quanto sobrou no período?         (Resultado)
            3. O que ainda falta entrar?         (Cobrança)
            4. Como está minha base de alunos?   (Alunos)
            5. Estou melhorando ou piorando?     (Gráficos)
            6. Quem está atrasado e há quanto?   (Atraso por faixa)
          + Frequência e NPS (componentes próprios).
          Saíram: "Recebimentos do Mês" (repetia a Receita), "Pagamentos de
          Hoje" (não segue o período; a Home mostra) e "Mensagens Enviadas"
          (total desde sempre, não é relatório do período).
          ============================================================ */}
      <div className="rl-topo">
        <div>
          <h2>Relatórios</h2>
          <p>Como está o dinheiro e a base de alunos no período</p>
        </div>
        <DateRangePicker value={periodo} onChange={setPeriodo} />
      </div>

      {/* 1. Saldo em conta */}
      <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Saldo em conta">
        <Card padding="none" className="rl-saldo">
          <span className="rl-saldo__icone" aria-hidden="true"><Icon icon="mdi:wallet-outline" width="26" height="26" /></span>
          <div className="rl-saldo__info">
            <span className="rl-saldo__rotulo">Saldo em conta</span>
            <span className={`rl-saldo__valor card-value${saldoAtual < 0 ? ' rl-negativo' : ''}`}>{formatarMoeda(saldoAtual)}</span>
            <span className="rl-saldo__conta card-value">
              +{formatarMoeda(saldoEntradas)} recebido · −{formatarMoeda(saldoSaidas)} em despesas pagas
              {saldoInicial !== 0 && <> · {saldoInicial > 0 ? '+' : '−'}{formatarMoeda(Math.abs(saldoInicial))} de ajuste</>}
              {saldoInicialData && <> · ajustado em {formatarDataExtensa(saldoInicialData)}</>}
            </span>
          </div>
          <Button variant="outline" icon="mdi:pencil-outline" onClick={abrirModalSaldo} className="rl-saldo__botao">
            {saldoInicialData ? 'Ajustar saldo' : 'Configurar saldo'}
          </Button>
        </Card>
      </FeatureLocked>

      {/* 2. Resultado do período */}
      <h3 className="rl-secao">Resultado do período</h3>
      <div className="rl-grade rl-grade--3">
        <StatCard
          size={tamanho}
          label="Recebido"
          value={formatarMoeda(recebimentosMes)}
          icon="mdi:cash-check"
          accent="success"
          hint="Mensalidades e vendas pagas"
          onClick={() => navigate('/app/financeiro?status=pago')}
        />
        <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Despesas do período">
          <StatCard
            size={tamanho}
            label="Despesas"
            value={formatarMoeda(despesasPagoMes)}
            icon="mdi:receipt-text-outline"
            accent="danger"
            hint={despesasPendenteMes > 0 ? `+ ${formatarMoeda(despesasPendenteMes)} ainda a pagar` : 'Pagas no período'}
            onClick={proLocked ? undefined : () => navigate('/app/financeiro?aba=despesas')}
          />
        </FeatureLocked>
        <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Resultado do período">
          <StatCard
            size={tamanho}
            label="Resultado"
            value={<span className={resultado < 0 ? 'rl-negativo' : resultado > 0 ? 'rl-positivo' : undefined}>{formatarMoeda(resultado)}</span>}
            icon="mdi:wallet-outline"
            accent={resultado < 0 ? 'danger' : 'primary'}
            hint={resultado >= 0 ? 'Lucro: recebido menos despesas' : 'Prejuízo: despesas maiores que o recebido'}
          />
        </FeatureLocked>
      </div>

      {/* 3. Cobrança */}
      <h3 className="rl-secao">Cobrança</h3>
      <div className="rl-grade rl-grade--3">
        <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Previsto no período">
          <StatCard
            size={tamanho}
            label="Previsto no período"
            value={formatarMoeda(receitaProjetadaMes)}
            icon="mdi:chart-timeline-variant"
            accent="info"
            hint={pctRecebido === null ? 'Nada previsto no período' : `${pctRecebido}% já entrou · ${formatarMoeda(aReceber)} a receber`}
          />
        </FeatureLocked>
        <StatCard
          size={tamanho}
          label="Em atraso"
          value={formatarMoeda(valorEmAtraso)}
          icon="mdi:alert-outline"
          accent={valorEmAtraso > 0 ? 'danger' : 'success'}
          hint={proLocked ? 'Vencidas e não pagas' : (clientesInadimplentes === 0 ? 'Nenhum aluno atrasado' : `${plural(clientesInadimplentes, 'aluno atrasado', 'alunos atrasados')}`)}
          onClick={() => navigate('/app/financeiro?status=atrasado')}
        />
        <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="A vencer em 7 dias">
          <StatCard
            size={tamanho}
            label="Vence nos próximos 7 dias"
            value={formatarMoeda(mensalidadesVencer7Dias)}
            icon="mdi:calendar-clock"
            accent="warning"
            hint="Ainda dentro do prazo"
          />
        </FeatureLocked>
      </div>

      {/* 4. Alunos */}
      <h3 className="rl-secao">Alunos</h3>
      <div className="rl-grade rl-grade--3">
        <StatCard
          size={tamanho}
          label="Receita recorrente"
          value={formatarMoeda(mrr)}
          icon="mdi:trending-up"
          accent="primary"
          hint={plural(assinaturasAtivas, 'assinatura ativa', 'assinaturas ativas')}
          onClick={() => navigate('/app/clientes?status=ativo')}
        />
        <StatCard
          size={tamanho}
          label="Ticket médio"
          value={formatarMoeda(ticketMedio)}
          icon="mdi:account-cash-outline"
          accent="neutral"
          hint="Por aluno com assinatura ativa"
        />
        <StatCard
          size={tamanho}
          label="Cancelamento"
          value={`${taxaCancelamento.toFixed(1).replace('.', ',')}%`}
          icon="mdi:account-off-outline"
          accent={taxaCancelamento < 5 ? 'success' : taxaCancelamento < 10 ? 'warning' : 'danger'}
          hint={taxaCancelamento < 5 ? 'Excelente: alunos com assinatura desativada' : taxaCancelamento < 10 ? 'Atenção: alunos com assinatura desativada' : 'Crítico: alunos com assinatura desativada'}
          onClick={() => navigate('/app/clientes?assinatura=desativada')}
        />
      </div>

      {/* 5. Gráficos */}
      <div className="rl-duas">
        <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Gráfico de recebido x vencido">
          <Card padding="none" className="rl-bloco">
            <div className="rl-bloco__topo">
              <h3>Recebido x vencido</h3>
              <p>Últimos 3 meses</p>
            </div>
            <div className="home-grafico-recharts rl-grafico">
              {graficoRecebimentoVsVencimento.length === 0 ? (
                <p className="rl-vazio">Sem dados para mostrar</p>
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={graficoRecebimentoVsVencimento} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={4}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis dataKey="mes" tick={{ fill: '#64748B', fontSize: 12 }} stroke="#CBD5E1" />
                    <YAxis tick={{ fill: '#64748B', fontSize: 11 }} stroke="#CBD5E1" width={64} tickFormatter={formatarMoedaCurta} />
                    <Tooltip
                      cursor={{ fill: 'rgba(148,163,184,0.12)' }}
                      contentStyle={{ backgroundColor: 'white', border: '1px solid #E2E8F0', borderRadius: '8px', fontSize: '13px' }}
                      formatter={(value) => formatarMoeda(value)}
                    />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: '13px', paddingTop: '8px' }} />
                    <Bar dataKey="vencido" name="Vencido" fill={COR.vencido} radius={[4, 4, 0, 0]} maxBarSize={36} />
                    <Bar dataKey="recebido" name="Recebido" fill={COR.recebido} radius={[4, 4, 0, 0]} maxBarSize={36} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </Card>
        </FeatureLocked>

        <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Gráfico de situação das mensalidades">
          <Card padding="none" className="rl-bloco">
            <div className="rl-bloco__topo">
              <h3>Situação das mensalidades</h3>
              <p>Todas as cobranças cadastradas</p>
            </div>
            <div className="home-grafico-recharts rl-grafico">
              {(() => {
                const dadosGrafico = [
                  { name: 'Pagas', value: distribuicaoStatus.emDia || 0, color: COR.recebido },
                  { name: 'A vencer', value: distribuicaoStatus.aVencer || 0, color: COR.aVencer },
                  { name: 'Atrasadas', value: distribuicaoStatus.atrasadas || 0, color: COR.atrasada },
                  { name: 'Canceladas', value: distribuicaoStatus.canceladas || 0, color: COR.cancelada }
                ].filter(d => d.value > 0);

                if (dadosGrafico.length === 0) return <p className="rl-vazio">Nenhuma mensalidade cadastrada</p>;
                const total = dadosGrafico.reduce((s, d) => s + d.value, 0);

                return (
                  <div className="rl-pizza">
                    <ResponsiveContainer width="100%" height={200}>
                      <PieChart>
                        <Pie data={dadosGrafico} dataKey="value" cx="50%" cy="50%" innerRadius={58} outerRadius={88} paddingAngle={2} stroke="none">
                          {dadosGrafico.map((d) => <Cell key={d.name} fill={d.color} />)}
                        </Pie>
                        <Tooltip
                          contentStyle={{ backgroundColor: 'white', border: '1px solid #E2E8F0', borderRadius: '8px', fontSize: '13px' }}
                          formatter={(value, name) => [plural(value, 'cobrança', 'cobranças'), name]}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                    <ul className="rl-legenda">
                      {dadosGrafico.map(d => (
                        <li key={d.name}>
                          <span className="rl-legenda__ponto" style={{ backgroundColor: d.color }} />
                          <span className="rl-legenda__nome">{d.name}</span>
                          <span className="rl-legenda__valor">{d.value} · {Math.round((d.value / total) * 100)}%</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })()}
            </div>
          </Card>
        </FeatureLocked>
      </div>

      {/* 6. Atraso por faixa (antigo "Status de acesso") */}
      <FeatureLocked locked={proLocked} requiredPlan="Pro" featureName="Atraso por faixa">
        <Card padding="none" className="rl-bloco rl-bloco--faixas">
          <div className="rl-bloco__topo">
            <h3>Alunos por tempo de atraso</h3>
            <p>Pela última mensalidade de cada aluno</p>
          </div>
          <div className="aging-container rl-faixas">
            {FAIXAS_ATRASO.map(f => (
              <div key={f.chave} className="rl-faixa">
                <div className="rl-faixa__info">
                  <span className="rl-faixa__titulo">
                    <Badge variant={f.tom === 'neutral' || statusAcesso[f.chave].clientes === 0 ? 'default' : f.tom} size="sm">{plural(statusAcesso[f.chave].clientes, 'aluno', 'alunos')}</Badge>
                    {f.titulo}
                  </span>
                  <span className="rl-faixa__desc">{f.desc}</span>
                </div>
                <span className="rl-faixa__valor">{formatarMoeda(statusAcesso[f.chave].valor)}</span>
              </div>
            ))}
          </div>
        </Card>
      </FeatureLocked>

      {/* 7. Frequência dos alunos no período */}
      {(() => {
        const { inicio, fim } = obterDatasPeriodo();
        return <FrequenciaAlunos userId={userId} inicio={inicio} fim={fim} />;
      })()}

      {/* 8. NPS - Satisfação dos alunos (Premium) */}
      <NpsRelatorio userId={userId} isLocked={isLocked} />

      {/* Modal Ajustar Saldo */}
      <Modal
        isOpen={mostrarModalSaldo}
        onClose={() => !salvandoSaldo && fecharModalSaldo()}
        closeOnBackdrop={!salvandoSaldo}
        title="Ajustar saldo em conta"
        subtitle="Informe o saldo real da sua conta hoje. As receitas e despesas pagas daqui pra frente entram somando ou subtraindo sozinhas."
        size="sm"
      >
        <Modal.Body>
          <Input
            label="Saldo atual (R$)"
            required
            type="number"
            step="0.01"
            inputMode="decimal"
            value={formSaldoValor}
            onChange={(e) => setFormSaldoValor(e.target.value)}
            placeholder="0,00"
            autoFocus
          />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline" disabled={salvandoSaldo} onClick={fecharModalSaldo}>Cancelar</Button>
          <Button variant="primary" loading={salvandoSaldo} onClick={salvarSaldo}>Salvar</Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}

export default Relatorios;
