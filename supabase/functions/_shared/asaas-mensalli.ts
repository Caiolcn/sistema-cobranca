// Cliente HTTP do Asaas DO MENSALLI (assinatura que o cliente paga ao Mensalli).
//
// NÃO confundir com o Asaas dos clientes (usuarios.asaas_api_key, usado em
// asaas-create-payment / asaas-webhook / portal-pagar para cobrar os ALUNOS).
// Aqui a chave é uma só, a da conta do Mensalli, e vem só de segredo:
//   ASAAS_MENSALLI_API_KEY        chave da API (nunca em código ou log)
//   ASAAS_MENSALLI_AMBIENTE       'sandbox' | 'production'
//   ASAAS_MENSALLI_WEBHOOK_TOKEN  token que o Asaas manda no header
//                                 asaas-access-token (validado no webhook)

// Mesmas URLs de _shared/loja.ts, repetidas aqui de propósito: este arquivo
// não depende de nada do Asaas dos alunos.
const ASAAS_URLS: Record<string, string> = {
  sandbox: 'https://sandbox.asaas.com/api/v3',
  production: 'https://api.asaas.com/v3',
}

export type AmbienteAsaas = 'sandbox' | 'production'

export function ambienteAsaasMensalli(): AmbienteAsaas {
  return Deno.env.get('ASAAS_MENSALLI_AMBIENTE') === 'production' ? 'production' : 'sandbox'
}

function chave(): string {
  const k = Deno.env.get('ASAAS_MENSALLI_API_KEY')
  if (!k) throw new Error('Asaas do Mensalli não configurado (segredo ASAAS_MENSALLI_API_KEY)')
  return k
}

export class ErroAsaas extends Error {
  status: number
  // true = Asaas fora do ar/lento (vale tentar de novo); false = erro nosso/dado
  temporario: boolean
  constructor(msg: string, status: number) {
    super(msg)
    this.status = status
    this.temporario = status === 0 || status >= 500 || status === 429
  }
}

// Chamada à API. Nunca registra a chave; no erro, só a mensagem do Asaas.
export async function asaas(path: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
  const url = `${ASAAS_URLS[ambienteAsaasMensalli()]}${path}`
  let r: Response
  try {
    r = await fetch(url, {
      method: init.method || 'GET',
      headers: {
        'access_token': chave(),
        'Content-Type': 'application/json',
        'User-Agent': 'Mensalli',
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(20000),
    })
  } catch (e) {
    throw new ErroAsaas(`Asaas não respondeu (${(e as Error).name})`, 0)
  }
  const texto = await r.text()
  let dados: any = null
  try { dados = texto ? JSON.parse(texto) : null } catch { /* corpo não-JSON */ }
  if (!r.ok) {
    const msg = dados?.errors?.map((e: any) => e?.description).filter(Boolean).join('; ') || `HTTP ${r.status}`
    console.error(`❌ Asaas ${init.method || 'GET'} ${path.split('?')[0]} → ${r.status}: ${msg}`)
    throw new ErroAsaas(msg, r.status)
  }
  return dados
}

// ---------------------------------------------------------------- utilidades

// Data de hoje em Brasília (YYYY-MM-DD)
export function hojeBR(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}

export function soDigitos(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '')
}

export function cpfValido(cpf: string): boolean {
  if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return false
  let soma = 0
  for (let i = 0; i < 9; i++) soma += parseInt(cpf[i]) * (10 - i)
  let resto = (soma * 10) % 11
  if (resto === 10) resto = 0
  if (resto !== parseInt(cpf[9])) return false
  soma = 0
  for (let i = 0; i < 10; i++) soma += parseInt(cpf[i]) * (11 - i)
  resto = (soma * 10) % 11
  if (resto === 10) resto = 0
  return resto === parseInt(cpf[10])
}

export function cnpjValido(cnpj: string): boolean {
  if (cnpj.length !== 14 || /^(\d)\1+$/.test(cnpj)) return false
  const calc = (base: string, pesos: number[]) => {
    const soma = base.split('').reduce((s, d, i) => s + parseInt(d) * pesos[i], 0)
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = calc(cnpj.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const d2 = calc(cnpj.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return d1 === parseInt(cnpj[12]) && d2 === parseInt(cnpj[13])
}

export function documentoValido(doc: string): boolean {
  return doc.length === 11 ? cpfValido(doc) : doc.length === 14 ? cnpjValido(doc) : false
}

// ---------------------------------------------------------------- cliente Asaas

// Garante o cliente Asaas da conta (cria se faltar). Dados SEMPRE do banco.
// Notificações do Asaas desligadas: os avisos são os nossos, pelo WhatsApp.
export async function garantirClienteAsaas(admin: any, userId: string): Promise<string> {
  const ambiente = ambienteAsaasMensalli()
  const { data: existente } = await admin
    .from('mensalli_asaas_clientes').select('asaas_customer_id, ambiente').eq('user_id', userId).maybeSingle()
  if (existente?.asaas_customer_id && existente.ambiente === ambiente) return existente.asaas_customer_id

  const { data: u, error } = await admin
    .from('usuarios').select('nome_completo, nome_empresa, email, telefone, cpf_cnpj').eq('id', userId).maybeSingle()
  if (error || !u) throw new Error('Conta não encontrada')
  const doc = soDigitos(u.cpf_cnpj)
  if (!documentoValido(doc)) throw new Error('cpf_obrigatorio')

  const telefone = soDigitos(u.telefone)
  const cliente = await asaas('/customers', {
    method: 'POST',
    body: {
      name: (u.nome_empresa || u.nome_completo || u.email || 'Cliente Mensalli').slice(0, 100),
      cpfCnpj: doc,
      email: u.email || undefined,
      mobilePhone: telefone.length >= 10 ? telefone.replace(/^55(?=\d{10,11}$)/, '') : undefined,
      externalReference: userId,
      notificationDisabled: true,
    },
  })
  if (!cliente?.id) throw new Error('Asaas não devolveu o cliente')

  // upsert: troca de ambiente (sandbox → production) substitui o cliente
  const { error: errGravar } = await admin.from('mensalli_asaas_clientes')
    .upsert({ user_id: userId, asaas_customer_id: cliente.id, ambiente }, { onConflict: 'user_id' })
  if (errGravar) throw new Error('Cliente criado no Asaas mas não gravado: ' + errGravar.message)
  return cliente.id
}

// Dono do cliente Asaas (o webhook usa para achar a conta)
export async function contaDoClienteAsaas(admin: any, customerId: string): Promise<string | null> {
  if (!customerId) return null
  const { data } = await admin.from('mensalli_asaas_clientes')
    .select('user_id').eq('asaas_customer_id', customerId).eq('ambiente', ambienteAsaasMensalli()).maybeSingle()
  return data?.user_id || null
}
