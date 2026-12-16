/* --------------------------------------------------------------------------
   Onboarding estilo jogo — dados e regras puras (sem React, sem Supabase).
   Plano: tarefa "Onboarding estilo jogo (7 telas + prêmio de 7 dias de teste)"
   do Planejamento. Banco: sql-onboarding-jogo-01-banco.sql.
-------------------------------------------------------------------------- */
import { validarCPF, validarCNPJ, validarTelefone } from '../utils/validators'

export const TOTAL_TELAS = 7 // telas 0 a 6

export const TITULOS_TELAS = [
  'Boas-vindas',
  'Você como aluno',
  'Chave Pix',
  'O que o aluno recebe',
  'Receba no seu WhatsApp',
  'Conecte seu número',
  'Seu mês no automático',
]

export const TIPOS_NEGOCIO = [
  { value: 'escolinha', label: 'Escolinha de esporte' },
  { value: 'pilates', label: 'Pilates / estúdio' },
  { value: 'luta', label: 'Academia / luta' },
  { value: 'natacao', label: 'Natação' },
  { value: 'danca', label: 'Dança / balé' },
  { value: 'personal', label: 'Personal' },
  { value: 'outro', label: 'Outro' },
]

// Mesmos valores do CHECK usuarios_onboarding_faixa_alunos_chk
export const FAIXAS_ALUNOS = [
  { value: 'ate_20', titulo: 'Até 20 alunos' },
  { value: '21_50', titulo: '21 a 50 alunos' },
  { value: '51_150', titulo: '51 a 150 alunos' },
  { value: 'mais_150', titulo: 'Mais de 150 alunos' },
]

export const faixaAcimaDe50 = (faixa) => faixa === '51_150' || faixa === 'mais_150'

export const DIAS_VENCIMENTO = Array.from({ length: 28 }, (_, i) => ({
  value: String(i + 1),
  label: String(i + 1),
}))

/* ------------------------------ Tela 3 ------------------------------------ */
// planoPro = true: só sai do Pro para cima (as views da régua usam
// usuario_tem_plano(..., 'pro')); no teste toda conta está no Pro.
export const MENSAGENS_COBRANCA = [
  { tipo: 'pre_due_3days', titulo: '3 dias antes do vencimento', planoPro: true },
  { tipo: 'due_day', titulo: 'No dia do vencimento', planoPro: false },
  { tipo: 'overdue', titulo: 'Quando atrasa', planoPro: true },
  { tipo: 'payment_confirmed', titulo: 'Quando ele paga', planoPro: false },
]

export const MENSAGENS_EXTRAS = [
  { tipo: 'welcome', titulo: 'Boas-vindas ao aluno novo', planoPro: false },
  { tipo: 'class_reminder_24h', titulo: 'Lembrete de aula na véspera', planoPro: true },
  { tipo: 'class_reminder', titulo: 'Lembrete 1 hora antes da aula', planoPro: true },
  { tipo: 'birthday', titulo: 'Aniversário do aluno', planoPro: true },
  { tipo: 'booking_confirmed', titulo: 'Agendamento confirmado', planoPro: false },
  { tipo: 'recuperacao_15', titulo: 'Aluno que sumiu', planoPro: true },
]

/* ------------------------------ Tela 1 ------------------------------------ */
export const dataLocalISO = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// Primeiro vencimento: o dia escolhido no mês que vem, preso ao fim do mês curto.
export const proximoVencimento = (diaEscolhido, hoje = new Date()) => {
  const alvo = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 1)
  const ultimoDia = new Date(alvo.getFullYear(), alvo.getMonth() + 1, 0).getDate()
  alvo.setDate(Math.min(diaEscolhido, ultimoDia))
  return dataLocalISO(alvo)
}

export const formatarTelefone = (valor) => {
  const nums = String(valor || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11)
  if (nums.length <= 2) return nums
  if (nums.length <= 7) return `(${nums.slice(0, 2)}) ${nums.slice(2)}`
  return `(${nums.slice(0, 2)}) ${nums.slice(2, 7)}-${nums.slice(7)}`
}

export const formatarMoeda = (valor) =>
  `R$ ${Number(valor || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const lerValor = (texto) => {
  const limpo = String(texto || '').trim().replace(/\s/g, '').replace(/^R\$/i, '')
  // "1.234,56" -> 1234.56 ; "150,00" -> 150 ; "150.5" -> 150.5
  const normal = limpo.includes(',') ? limpo.replace(/\./g, '').replace(',', '.') : limpo
  const n = Number(normal)
  return Number.isFinite(n) ? n : NaN
}

export function validarAluno({ nome, telefone, valor }) {
  if (!String(nome || '').trim()) return 'Informe seu nome'
  if (!validarTelefone(telefone)) return 'WhatsApp inválido. Use DDD + número.'
  const v = lerValor(valor)
  if (!(v > 0)) return 'Informe o valor da mensalidade'
  if (v > 100000) return 'Valor alto demais. Confira o número.'
  return null
}

/* ------------------------------ Tela 2 ------------------------------------ */
// Mesma regra do wizard antigo (src/Onboarding.js): o tipo não é gravado,
// só serve para validar o que a pessoa digitou.
export const TIPOS_CHAVE_PIX = [
  { value: 'cpf', label: 'CPF' },
  { value: 'cnpj', label: 'CNPJ' },
  { value: 'email', label: 'E-mail' },
  { value: 'telefone', label: 'Celular' },
  { value: 'aleatoria', label: 'Chave aleatória' },
]

export function validarChavePix(chave, tipo) {
  const valor = (chave || '').trim()
  if (!valor) return 'Informe sua chave Pix'
  if (!tipo) return 'Escolha o tipo da chave'
  if (tipo === 'cpf' && !validarCPF(valor)) return 'CPF inválido'
  if (tipo === 'cnpj' && !validarCNPJ(valor)) return 'CNPJ inválido'
  if (tipo === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valor)) return 'E-mail inválido'
  if (tipo === 'telefone' && !validarTelefone(valor)) return 'Celular inválido. Use DDD + número.'
  if (tipo === 'aleatoria' && valor.replace(/-/g, '').length !== 32) {
    return 'Chave aleatória inválida. Copie a chave completa do seu banco.'
  }
  return null
}

export function deduzirTipoChave(chave) {
  const valor = (chave || '').trim()
  if (!valor) return null
  if (valor.includes('@')) return 'email'
  const digitos = valor.replace(/\D/g, '')
  if (valor.replace(/-/g, '').length === 32 && /[a-zA-Z]/.test(valor)) return 'aleatoria'
  if (digitos.length === 14) return 'cnpj'
  if (digitos.length === 11) return validarCPF(digitos) ? 'cpf' : 'telefone'
  if (digitos.length === 10) return 'telefone'
  return null
}

/* ------------------------------ Prévia ------------------------------------ */
// Variáveis da aula/recuperação que o substituirVariaveis não conhece: na
// vitrine entram com um exemplo. Qualquer {{x}} que sobrar some.
export function preencherExemplo(texto, dados) {
  const extras = {
    '{{dataAula}}': 'amanhã',
    '{{diaSemana}}': 'segunda-feira',
    '{{horarioAula}}': '18:00',
    '{{descricaoAula}}': 'Turma das 18h',
    '{{diasSemAparecer}}': '15',
    '{{diasRestantesTexto}}': 'em 3 dias',
    '{{detalhes}}': '',
  }
  let saida = String(texto || '')
  // Sem chave Pix a linha da chave sairia vazia: some na prévia.
  if (!String(dados.chavePix || '').trim()) {
    saida = saida.split('\n').filter((l) => !l.includes('{{chavePix}}')).join('\n')
  }
  Object.entries(extras).forEach(([k, v]) => { saida = saida.split(k).join(v) })
  Object.entries(dados).forEach(([k, v]) => { saida = saida.split(`{{${k}}}`).join(v == null ? '' : String(v)) })
  return saida.replace(/{{[a-zA-Z]+}}/g, '').replace(/\n{3,}/g, '\n\n').trim()
}

// Por onde a pessoa recomeça: a tela salva, nunca além do que ela já liberou.
export function telaInicial(passoSalvo, telaPedida) {
  const salvo = Math.min(Math.max(Number(passoSalvo) || 0, 0), TOTAL_TELAS - 1)
  if (telaPedida === null || telaPedida === undefined || String(telaPedida).trim() === '') return salvo
  const pedida = Number(telaPedida)
  if (Number.isInteger(pedida) && pedida >= 0 && pedida <= salvo) return pedida
  return salvo
}
