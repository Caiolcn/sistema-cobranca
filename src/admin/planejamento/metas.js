/* ============================================================
   Metas do planejamento anual — fonte única do painel /admin/planejamento

   Cada ano é uma entrada. Para abrir 2028, copie o bloco de 2027 e troque os
   números: a tela não muda. Ano sem `meses` (como 2026) mostra só o realizado.

   Os números de 2027 vêm do documento "Mensalli — Plano 2027: rumo aos 150
   clientes" (tabela "A conta mês a mês"). Mudou a meta lá, mude aqui.

   Cada mês: novos pagantes, perdas, base no fim do mês e verba de Meta Ads.
   ============================================================ */

export const PLANOS_ANUAIS = {
  2026: {
    titulo: 'Ano de partida',
    metaBase: null,
    meses: null,
    trimestres: [],
  },
  2027: {
    titulo: 'Rumo aos 150 clientes',
    metaBase: 150,
    baseInicial: 43,
    // Receita mensal esperada em dezembro: 150 clientes x ticket de ~R$ 105
    metaReceitaMensal: 15750,
    meses: [
      { novos: 10, perdas: 3, base: 50,  ads: 1500 },
      { novos: 18, perdas: 3, base: 65,  ads: 2000 },
      { novos: 18, perdas: 3, base: 80,  ads: 2000 },
      { novos: 16, perdas: 4, base: 92,  ads: 2000 },
      { novos: 15, perdas: 4, base: 103, ads: 2000 },
      { novos: 13, perdas: 4, base: 112, ads: 1800 },
      { novos: 11, perdas: 4, base: 119, ads: 1500 },
      { novos: 16, perdas: 4, base: 131, ads: 2200 },
      { novos: 15, perdas: 5, base: 141, ads: 2200 },
      { novos: 14, perdas: 5, base: 150, ads: 2200 },
      { novos: 13, perdas: 5, base: 158, ads: 2000 },
      { novos: 10, perdas: 6, base: 162, ads: 1500 },
    ],
    trimestres: [
      {
        nome: 'T1', periodo: 'jan–mar', foco: 'Arrumar a casa e pegar a volta às aulas',
        entregas: [
          'Assinatura no Asaas e reajuste de preços',
          'Onboarding em 3 fases no ar',
          'Aula ao vivo toda quinta',
          'Multiusuário para pilotos (jan) e para todos (fev)',
          'UTM em todos os anúncios e tabela de retenção',
          'Pico de fevereiro com aula ao vivo',
        ],
      },
      {
        nome: 'T2', periodo: 'abr–jun', foco: 'Escalar o que funcionou',
        entregas: [
          'Subir o Meta se o custo por cliente ficar abaixo de R$ 220',
          '3 parcerias de nicho e programa de embaixadores',
          '4 páginas de SEO por nicho e teste de Google Ads',
          'App em PWA com 5 escolas piloto',
          'API oficial do WhatsApp com 2 escolas',
        ],
      },
      {
        nome: 'T3', periodo: 'jul–set', foco: 'Segurar as férias e abrir o CNPJ',
        entregas: [
          'Plano Pausa em julho',
          'Pico de agosto com aula ao vivo',
          'CNPJ do Mensalli e conta nova do Asaas com Pix Automático',
          'App nas lojas para todas as escolas',
        ],
      },
      {
        nome: 'T4', periodo: 'out–dez', foco: 'Bater 150 e blindar dezembro',
        entregas: [
          'Black Friday do plano anual',
          'Campanha para ativar o Pix Automático',
          '40% dos alunos com o app',
          'Revisão do ano e plano de 2028',
        ],
      },
    ],
  },
}

export const ANOS_PLANEJADOS = Object.keys(PLANOS_ANUAIS).map(Number).sort()

// Ano que abre por padrão: o corrente, se tiver plano; senão o mais recente.
export function anoPadrao(hoje = new Date()) {
  const atual = hoje.getFullYear()
  return PLANOS_ANUAIS[atual] ? atual : ANOS_PLANEJADOS[ANOS_PLANEJADOS.length - 1]
}
