// Montagem do lembrete de aula de 1h — separado do index.ts para poder ser
// testado sem subir a função (só node/deno, sem banco e sem rede).
//
// Texto e variáveis são os do nó "2. Criar Msg Aula" de
// n8n-workflows/agente-lembrete-aulas.json, com UMA diferença de propósito:
// aula sem descrição. O n8n trocava {{descricaoAula}} por 'aula' e o aluno lia
// "sua aula de aula começa em 1 hora" (95 vezes em 30 dias, até 12/12/2026).
// Aqui o trecho " de {{descricaoAula}}" some quando não há descrição:
// "sua aula começa em 1 hora". Em qualquer outro lugar do modelo a variável
// vazia continua virando 'aula', como no n8n.

/** Usado quando a conta não tem modelo salvo. Cópia fiel do FALLBACK_AULA do n8n. */
export const FALLBACK =
  'Olá, {{nomeCliente}}!\n\nLembrete: sua aula de {{descricaoAula}} começa em 1 hora! 🕐\n\n⏰ Horário: {{horarioAula}}\n📍 Local: {{nomeEmpresa}}\n\nAté já! 💪'

export interface Linha {
  origem: 'agendamentos' | 'aulas_fixos' | 'aulas'
  registro_id: string
  devedor_id: string
  user_id: string
  horario: string | null
  descricao: string | null
  nome_cliente: string | null
  telefone: string | null
  nome_empresa: string | null
  evolution_instance_name: string | null
  conectado: boolean | null
}

export function montarMensagem(template: string | null, l: Linha): string {
  let msg = (template && template.trim() !== '') ? template : FALLBACK
  const descricao = (l.descricao || '').trim()

  if (!descricao) {
    msg = msg.replace(/ de \{\{descricaoAula\}\}/g, '')
  }

  const vars: Record<string, string> = {
    // Nome COMPLETO do aluno, como no n8n.
    '{{nomeCliente}}': l.nome_cliente || 'Aluno',
    '{{descricaoAula}}': descricao || 'aula',
    '{{horarioAula}}': (l.horario || '').slice(0, 5),
    '{{nomeEmpresa}}': l.nome_empresa || 'Equipe',
  }

  for (const [chave, valor] of Object.entries(vars)) {
    msg = msg.split(chave).join(valor)
  }
  return msg
}

export function normalizarTelefone(tel: string | null): string {
  let t = String(tel || '').replace(/\D/g, '')
  if (t && !t.startsWith('55')) t = '55' + t
  return t
}
