import { supabase } from '../supabaseClient'
import { resolverDestinatario } from '../utils/destinatario'
import { calcularMultaJuros, valorEfetivoMensalidade } from '../utils/multaJuros'
import { modoEspelhoAtivo, ERRO_ESPELHO } from '../utils/modoEspelho'
import { chamarEvolution } from './evolutionProxy'
import { TEMPLATES_PADRAO as TEMPLATES_PADRAO_COMPARTILHADO } from '../data/templatesPadrao'

/**
 * Serviço para integração com Evolution API
 * Com cache para reduzir queries e timeout para evitar travamentos
 */
class WhatsAppService {
  constructor() {
    this.instanceName = null
    this.initialized = false

    // Cache para reduzir queries desnecessárias
    this._cache = {
      userValidation: new Map(), // Cache de validação por userId
      instanciaPorUser: {},      // userId -> instance_name (lido do banco)
      lastInit: null,            // Timestamp da última inicialização
      initTTL: 5 * 60 * 1000     // 5 minutos de cache para credenciais
    }
  }

  /**
   * Limpa o cache (útil após mudanças de configuração)
   */
  clearCache() {
    this._cache.userValidation.clear()
    this._cache.instanciaPorUser = {}
    this._cache.lastInit = null
    this.initialized = false
  }

  /**
   * Fetch com timeout para evitar requisições que travam
   *
   * Ponto único de saída pra Evolution API — por isso a trava do modo espelho
   * mora aqui. Em espelho, GET passa (ler status da conexão é o que a gente
   * quer ver) e o resto não: enviar mensagem, reiniciar ou desconectar a
   * instância do cliente sairia no WhatsApp real dele.
   */
  /**
   * Único caminho deste serviço para a Evolution API.
   *
   * Devolve um objeto com a MESMA forma de um Response (.ok/.status/.text()/
   * .json()) de propósito: toda a taxonomia de erro do envio (erro_codigo,
   * remote_jid divergente, instance_500...) depende desse formato, e reescrevê-la
   * seria a forma mais fácil de introduzir bug no caminho de cobrança.
   *
   * A chave vive só na edge function. `instanceName` é aceito porque o envio
   * acontece na instância do DONO da mensalidade, que pode não ser quem está
   * logado (admin disparando pela conta do cliente) — o proxy só honra isso para
   * admin, e devolve 403 para cliente comum que pedir instância alheia.
   */
  async evoFetch(op, params = {}, instanceName = undefined, opcoes = {}) {
    const { retries = 1, delayBase = 0, timeoutMs = 30000 } = opcoes

    // Modo espelho: mesma trava de antes. Só passam as operações que eram GET —
    // um admin "vendo como cliente" não pode enviar nem mexer na instância real.
    const LEITURA = new Set(['connectionState', 'connect', 'fetchInstances'])
    if (!LEITURA.has(op) && modoEspelhoAtivo()) {
      console.warn('[modo espelho] chamada bloqueada:', op)
      return this._comoResponse({
        ok: false,
        status: 403,
        data: { error: ERRO_ESPELHO.message, code: ERRO_ESPELHO.code }
      })
    }

    let ultima = null
    for (let tentativa = 0; tentativa < retries; tentativa++) {
      const r = await chamarEvolution(op, params, instanceName, timeoutMs)
      ultima = r

      // Sucesso ou erro de cliente (4xx): não adianta repetir.
      if (r.ok || (r.status >= 400 && r.status < 500)) return this._comoResponse(r)

      if (tentativa < retries - 1 && delayBase > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayBase * Math.pow(2, tentativa)))
      }
    }
    return this._comoResponse(ultima)
  }

  /** Embrulha a resposta do proxy no formato que os call sites já esperam. */
  _comoResponse(r) {
    const dados = r?.data ?? null
    const texto = typeof dados === 'string' ? dados : JSON.stringify(dados ?? {})
    return {
      ok: !!r?.ok,
      status: r?.status ?? 0,
      text: async () => texto,
      json: async () => dados
    }
  }
  async fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
    const metodo = (options.method || 'GET').toUpperCase()
    if (metodo !== 'GET' && modoEspelhoAtivo()) {
      console.warn('[modo espelho] chamada bloqueada:', metodo, url)
      return new Response(
        JSON.stringify({ error: ERRO_ESPELHO.message, code: ERRO_ESPELHO.code }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      })
      return response
    } finally {
      clearTimeout(timeoutId)
    }
  }

  /**
   * Fetch com retry e backoff exponencial
   * @param {string} url - URL da requisição
   * @param {object} options - Opções do fetch
   * @param {number} maxRetries - Número máximo de tentativas (default: 3)
   * @param {number} baseDelay - Delay base em ms (default: 1000)
   */
  async fetchWithRetry(url, options = {}, maxRetries = 3, baseDelay = 1000) {
    let lastError

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const response = await this.fetchWithTimeout(url, options, 30000)

        // Se sucesso ou erro de cliente (4xx), não retry
        if (response.ok || (response.status >= 400 && response.status < 500)) {
          return response
        }

        // Erro de servidor (5xx), tentar novamente
        // Guardar a response para o caller tratar com mensagens amigáveis
        if (attempt === maxRetries - 1) {
          return response // Última tentativa: retorna a response para o caller tratar
        }
        lastError = new Error(`Erro ao comunicar com WhatsApp (código ${response.status})`)
      } catch (error) {
        lastError = error

        // Se foi timeout ou erro de rede, tentar novamente
        if (error.name !== 'AbortError' && !error.message.includes('fetch')) {
          throw error // Erro inesperado, não fazer retry
        }
      }

      // Se não é a última tentativa, aguardar com backoff exponencial
      if (attempt < maxRetries - 1) {
        const delay = baseDelay * Math.pow(2, attempt) // 1s, 2s, 4s...
        console.log(`⏳ Tentativa ${attempt + 1} falhou. Aguardando ${delay}ms antes de retry...`)
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }

    throw lastError
  }

  /**
   * Inicializa o serviço com as configurações do Supabase
   */
  async initialize() {
    try {
      // Zera o mapa de instâncias junto com as credenciais: a recuperação pode
      // ter reapontado a conta para uma instância nova, e cache velho mandaria
      // a mensagem para a instância travada. O TTL de 5 min limita a defasagem.
      this._cache.instanciaPorUser = {}

      // A chave da Evolution nao vem mais para o navegador: quem fala com a
      // Evolution e a edge function evolution-proxy (ver evoFetch abaixo).

      // Nome da instância: LÊ do banco, não deriva do user_id.
      // Derivar amarrava a conta a um nome só para sempre — quando esse nome
      // trava na Evolution (logout 500 / delete 400 / connect sem QR), a conta
      // fica sem saída. Lendo daqui, dá para apontar a conta para uma instância
      // nova sem tocar no servidor. Fallback no nome padrão para quem ainda não
      // tem registro em mensallizap.
      const { data: { user } } = await supabase.auth.getUser()
      if (user) {
        this.instanceName = await this.getInstanceNameForUser(user.id)
      }

      this.initialized = true
      return true
    } catch (error) {
      console.error('Erro ao inicializar WhatsAppService:', error)
      return false
    }
  }

  /**
   * Garante que o serviço está inicializado (com cache TTL)
   */
  async ensureInitialized() {
    const now = Date.now()

    // Verificar se cache expirou
    if (this.initialized && this._cache.lastInit) {
      const cacheAge = now - this._cache.lastInit
      if (cacheAge > this._cache.initTTL) {
        this.initialized = false
      }
    }

    if (!this.initialized) {
      await this.initialize()
      this._cache.lastInit = now
    }

    if (!this.instanceName) {
      throw new Error('WhatsApp não configurado. Configure a Evolution API primeiro.')
    }
  }

  /**
   * Substitui variáveis do template com dados reais
   */
  substituirVariaveis(template, dados) {
    let mensagem = template

    // Substituições disponíveis
    const substituicoes = {
      '{{nomeCliente}}': dados.nomeCliente || '',
      '{{nomeAluno}}': dados.nomeAluno || dados.nomeCliente || '',
      // {{nomeAlunoReal}}: SEMPRE o nome do aluno (nunca o responsável).
      // Use junto com {{nomeResponsavel}} p/ falar com o responsável citando o aluno.
      '{{nomeAlunoReal}}': dados.nomeAlunoReal || dados.nomeAluno || '',
      '{{nomeResponsavel}}': dados.nomeResponsavel || '',
      '{{telefone}}': dados.telefone || '',
      '{{valorMensalidade}}': dados.valorMensalidade || '',
      '{{valorParcela}}': dados.valorMensalidade || '', // Alias para valorMensalidade
      '{{valorMulta}}': dados.valorMulta || '',
      '{{valorJuros}}': dados.valorJuros || '',
      '{{valorDesconto}}': dados.valorDesconto || '',
      '{{valorTotal}}': dados.valorTotal || dados.valorMensalidade || '',
      '{{dataVencimento}}': dados.dataVencimento || '',
      '{{diasAtraso}}': dados.diasAtraso || '0',
      '{{nomeEmpresa}}': dados.nomeEmpresa || '',
      '{{chavePix}}': dados.chavePix || '',
      '{{linkPagamento}}': dados.linkPagamento || '',
      '{{portalCliente}}': dados.portalCliente || ''
    }

    // Aplicar todas as substituições
    Object.keys(substituicoes).forEach(variavel => {
      const regex = new RegExp(variavel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
      mensagem = mensagem.replace(regex, substituicoes[variavel])
    })

    return mensagem
  }

  /**
   * Gera um link de pagamento PIX para a mensalidade
   * @returns {Promise<string>} URL do link de pagamento
   */
  async gerarLinkPagamento(userId, mensalidade, nomeEmpresa, chavePix) {
    try {
      // Gerar token único
      const token = crypto.randomUUID().replace(/-/g, '').substring(0, 32)

      // Determinar URL base
      const baseUrl = typeof window !== 'undefined'
        ? window.location.origin
        : 'https://www.mensalli.com.br' // URL padrão para produção

      // Criar registro na tabela links_pagamento
      const { error } = await supabase
        .from('links_pagamento')
        .insert({
          user_id: userId,
          mensalidade_id: mensalidade.id,
          token: token,
          valor: mensalidade.valor,
          cliente_nome: mensalidade.devedor?.nome || 'Cliente',
          data_vencimento: mensalidade.data_vencimento,
          nome_empresa: nomeEmpresa || 'Empresa',
          chave_pix: chavePix || ''
        })

      if (error) {
        console.error('Erro ao criar link de pagamento:', error)
        return '' // Retorna vazio se falhar
      }

      return `${baseUrl}/pagar/${token}`
    } catch (error) {
      console.error('Erro ao gerar link de pagamento:', error)
      return ''
    }
  }

  /**
   * Formata número de telefone para o padrão internacional
   * Retorna o número SEM o sufixo @s.whatsapp.net (apenas dígitos com 55)
   */
  formatarTelefoneBase(telefone) {
    let numero = telefone.replace(/\D/g, '')

    // Se não tem código do país, adiciona Brasil (55)
    if (!numero.startsWith('55')) {
      numero = '55' + numero
    }

    return numero
  }

  /**
   * Gera variantes do número (com e sem o 9º dígito) para verificação
   * Retorna array de números no formato 55DDXXXXXXXXX
   */
  gerarVariantesNumero(telefone) {
    const numero = this.formatarTelefoneBase(telefone)
    const variantes = [numero]

    if (numero.startsWith('55') && numero.length >= 12) {
      const ddd = numero.substring(2, 4)
      const restante = numero.substring(4)

      if (restante.length === 9 && restante.startsWith('9')) {
        // Número tem 9 dígitos (com o 9): gerar variante SEM o 9
        const semNove = '55' + ddd + restante.substring(1)
        variantes.push(semNove)
        console.log(`📱 Variantes geradas: COM 9 = ${numero}, SEM 9 = ${semNove}`)
      } else if (restante.length === 8) {
        // Número tem 8 dígitos (sem o 9): gerar variante COM o 9
        const comNove = '55' + ddd + '9' + restante
        variantes.push(comNove)
        console.log(`📱 Variantes geradas: SEM 9 = ${numero}, COM 9 = ${comNove}`)
      }
    }

    return variantes
  }

  /**
   * Verifica qual versão do número existe no WhatsApp via Evolution API
   * Testa todas as variantes (com/sem 9) e retorna o número válido
   */
  async verificarNumeroWhatsApp(telefone, instanceNameOverride = null) {
    const instanceName = instanceNameOverride || this.instanceName
    const variantes = this.gerarVariantesNumero(telefone)

    // Se só tem uma variante, retorna direto
    if (variantes.length === 1) {
      return variantes[0] + '@s.whatsapp.net'
    }

    // Verificar qual número existe no WhatsApp
    try {
      const numerosParaVerificar = variantes.map(n => n + '@s.whatsapp.net')
      console.log('🔍 Verificando números no WhatsApp:', numerosParaVerificar)

      const response = await this.evoFetch(
        'whatsappNumbers',
        { numbers: numerosParaVerificar },
        instanceName,
        { timeoutMs: 10000 }
      )

      if (response.ok) {
        const resultado = await response.json()
        console.log('🔍 Resultado da verificação:', resultado)

        // Procurar o número que existe
        const encontrados = (Array.isArray(resultado) ? resultado : resultado?.response || [])
        const valido = encontrados.find(r => r.exists === true)

        if (valido) {
          const numeroValido = valido.jid || valido.number
          console.log('✅ Número válido encontrado:', numeroValido)
          return numeroValido.includes('@') ? numeroValido : numeroValido + '@s.whatsapp.net'
        }

        console.log('⚠️ Nenhuma variante encontrada no WhatsApp, usando número original')
      } else {
        console.warn('⚠️ Falha na verificação de número, usando número original')
      }
    } catch (error) {
      console.warn('⚠️ Erro ao verificar número no WhatsApp:', error.message)
    }

    // Fallback: retorna o primeiro número (original)
    return variantes[0] + '@s.whatsapp.net'
  }

  /**
   * Formata número de telefone para o padrão WhatsApp (compatibilidade)
   * Mantido para casos que não passam pela verificação
   */
  formatarTelefone(telefone) {
    const numero = this.formatarTelefoneBase(telefone)
    console.log('📱 Número formatado (sem verificação):', numero)
    return numero + '@s.whatsapp.net'
  }

  /**
   * Nome da instância de um userId. LÊ do banco (mensallizap.instance_name).
   *
   * Era derivado do user_id, o que prendia cada conta a um unico nome de
   * instancia. Ver resolverInstanceName em services/whatsappConexao.js.
   */
  async getInstanceNameForUser(userId) {
    if (!userId) return null
    if (this._cache.instanciaPorUser?.[userId]) return this._cache.instanciaPorUser[userId]

    let nome = `instance_${userId.substring(0, 8)}`
    try {
      const { data } = await supabase
        .from('mensallizap')
        .select('instance_name')
        .eq('user_id', userId)
        .maybeSingle()
      if (data?.instance_name) nome = data.instance_name
    } catch {
      /* fica com o nome padrão */
    }

    if (!this._cache.instanciaPorUser) this._cache.instanciaPorUser = {}
    this._cache.instanciaPorUser[userId] = nome
    return nome
  }

  /**
   * Executa o envio real de mensagem via Evolution API (sem auto-recovery)
   * @param {string} instanceNameOverride - Nome da instância do dono da mensalidade (para admin viewing)
   * @returns {{ sucesso: boolean, messageId?: string, dados?: object, erro?: string, connectionClosed?: boolean }}
   */
  async _executarEnvio(telefone, mensagem, instanceNameOverride = null) {
    const instanceName = instanceNameOverride || this.instanceName
    const numeroFormatado = await this.verificarNumeroWhatsApp(telefone, instanceNameOverride)

    console.log('📡 Enviando para Evolution API...')
    console.log('📞 Número verificado:', numeroFormatado)

    const payload = {
      number: numeroFormatado,
      text: mensagem
    }

    const response = await this.evoFetch('sendText', payload, instanceName, {
      retries: 2,      // 1 original + 1 retry
      delayBase: 2000
    })

    console.log('📊 Status da resposta:', response.status)

    if (!response.ok) {
      const errorText = await response.text()
      console.error('❌ Resposta de erro (texto):', errorText)

      let errorData = {}
      try {
        errorData = JSON.parse(errorText)
        console.error('❌ Resposta de erro (JSON):', errorData)
      } catch (e) {
        // Não é JSON válido
      }

      const responseApi = Object.keys(errorData).length ? errorData : { raw: errorText }
      const httpStatus = response.status

      // Verificar se é erro de conexão fechada (WhatsApp desconectado)
      if (errorData.response?.message === 'Connection Closed' || errorText.includes('Connection Closed')) {
        return { sucesso: false, erro: 'WhatsApp desconectado (Connection Closed)', erroCodigo: 'connection_closed', connectionClosed: true, httpStatus, responseApi }
      }

      // 500 por ESGOTAMENTO DO POOL do Prisma da Evolution: a mensagem JÁ SAIU.
      //
      // A Evolution entrega ao WhatsApp e só depois grava no banco dela; quando o
      // pool estoura (medido em 18/08: connection_limit=3 para 66 instâncias), ela
      // devolve 500 com a mensagem já entregue. Tratar isso como desconexão causa
      // dois estragos: a parcela não é marcada como enviada e é cobrada DE NOVO do
      // aluno, e a varredura de zumbi lê 'instance_500' como prova de socket morto
      // e destrói uma instância saudável.
      //
      // Não reenviar: entre arriscar duplicar a cobrança e arriscar não cobrar,
      // duplicar é o dano que chega no aluno.
      const corpo500 = `${errorText || ''} ${JSON.stringify(responseApi || {})}`
      if (response.status === 500 && /connection pool|PrismaClient|pris\.ly/i.test(corpo500)) {
        return {
          sucesso: false,
          erro: 'Evolution sem conexão de banco (pool esgotado) — mensagem provavelmente ENTREGUE, não reenviar',
          erroCodigo: 'evolution_db_pool',
          connectionClosed: false,
          provavelEntregue: true,
          httpStatus,
          responseApi
        }
      }

      // Erro 500 = geralmente WhatsApp desconectado ou instância com problema
      if (response.status === 500) {
        return { sucesso: false, erro: 'Instância retornou 500 (provável desconexão)', erroCodigo: 'instance_500', connectionClosed: true, httpStatus, responseApi }
      }

      // Verificar se é erro de número não existe
      if (errorData.response?.message && Array.isArray(errorData.response.message)) {
        const numeroNaoExiste = errorData.response.message.some(msg => msg.exists === false)
        if (numeroNaoExiste) {
          const numeroProblema = errorData.response.message[0].number.replace('@s.whatsapp.net', '')
          return { sucesso: false, erro: `Número ${numeroProblema} não existe no WhatsApp`, erroCodigo: 'numero_inexistente', httpStatus, responseApi }
        }
      }

      // Erro 404 = instância não encontrada
      if (response.status === 404) {
        return { sucesso: false, erro: 'Instância não encontrada na Evolution API', erroCodigo: 'instance_not_found', httpStatus, responseApi }
      }

      // Erro 401/403 = chave de API inválida
      if (response.status === 401 || response.status === 403) {
        return { sucesso: false, erro: 'Credencial Evolution API inválida', erroCodigo: 'auth_failed', httpStatus, responseApi }
      }

      // Erro 400 = payload inválido (telefone errado, etc)
      if (response.status === 400) {
        const msg = errorData?.response?.message || errorData?.message || errorText
        return { sucesso: false, erro: `Requisição inválida (400): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, erroCodigo: 'bad_request', httpStatus, responseApi }
      }

      return {
        sucesso: false,
        erro: errorData.message || errorText || `Erro HTTP ${response.status}`,
        erroCodigo: `http_${response.status}`,
        httpStatus,
        responseApi
      }
    }

    const result = await response.json()
    console.log('✅ Resposta de sucesso:', result)

    return {
      sucesso: true,
      messageId: result.key?.id || null,
      dados: result,
      httpStatus: response.status,
      responseApi: result
    }
  }

  /**
   * Envia mensagem via Evolution API com auto-recovery
   * Se detectar "Connection Closed", tenta reiniciar a instância e reenviar
   * @param {string} telefone
   * @param {string} mensagem
   * @param {string|null} instanceNameOverride - Instância do dono da mensalidade (para admin viewing)
   */
  async enviarMensagem(telefone, mensagem, instanceNameOverride = null) {
    await this.ensureInitialized()

    try {
      // Primeira tentativa de envio
      const resultado = await this._executarEnvio(telefone, mensagem, instanceNameOverride)

      // Se conexão fechada, tentar auto-recovery
      if (resultado.connectionClosed) {
        console.log('🔄 Conexão fechada detectada. Tentando auto-recovery...')

        // Salvar instanceName original e usar o override para restart
        const originalInstanceName = this.instanceName
        if (instanceNameOverride) {
          this.instanceName = instanceNameOverride
        }

        const reconectou = await this.restartInstance()

        // Restaurar instanceName original
        this.instanceName = originalInstanceName

        if (reconectou) {
          console.log('✅ Instância reconectada! Reenviando mensagem...')
          const retryResult = await this._executarEnvio(telefone, mensagem, instanceNameOverride)

          if (retryResult.connectionClosed) {
            // Preserva o diagnóstico. Estes dois returns descartavam erroCodigo,
            // httpStatus e responseApi e deixavam só o texto amigável — que vira
            // erro_codigo 'unknown' no log. Em 19, 20 e 21/08 isso me obrigou a
            // ir na Evolution para descobrir o óbvio, e escondia de vez a
            // diferença entre socket morto, pool esgotado e número recusado.
            //
            // A orientação ao gestor não se perde: a Central monta o texto de
            // ajuda a partir de falha_classe, que sai justamente do erro_codigo.
            return {
              ...retryResult,
              sucesso: false,
              erroCodigo: retryResult.erroCodigo || 'connection_closed',
              recuperacaoTentada: true
            }
          }

          return retryResult
        }

        // Idem: devolve o resultado original (com código, status e corpo da
        // Evolution) em vez de trocá-lo por uma frase.
        return {
          ...resultado,
          sucesso: false,
          erroCodigo: resultado.erroCodigo || 'connection_closed',
          recuperacaoTentada: true,
          restartFalhou: true
        }
      }

      return resultado
    } catch (error) {
      console.error('❌ Erro ao enviar mensagem:', error)

      if (error.name === 'AbortError') {
        return {
          sucesso: false,
          erro: 'Tempo limite excedido — Evolution API não respondeu em 30s',
          erroCodigo: 'timeout',
          responseApi: { name: error.name, message: error.message }
        }
      }

      // Erros de rede (DNS, conexão recusada, etc)
      const errCode = error.cause?.code || error.code
      if (errCode) {
        return {
          sucesso: false,
          erro: `Falha de rede ao chamar Evolution API: ${error.message}`,
          erroCodigo: `network_${errCode.toLowerCase()}`,
          responseApi: { name: error.name, message: error.message, code: errCode, stack: error.stack }
        }
      }

      return {
        sucesso: false,
        erro: error.message || 'Erro desconhecido',
        erroCodigo: 'exception',
        responseApi: { name: error.name, message: error.message, stack: error.stack }
      }
    }
  }

  /**
   * Envio de REENVIO MANUAL. Caminho deliberadamente separado de
   * enviarMensagem() — e a diferença é o ponto todo.
   *
   * enviarMensagem() faz, por envio: sonda `/chat/whatsappNumbers`, até 3
   * `sendText` (fetchWithRetry faz retry em 5xx), e — ao ver 'Connection
   * Closed' — um `/instance/restart` seguido de mais uma sonda e mais 3
   * `sendText`. Até 9 chamadas e 1 restart.
   *
   * Isso é aceitável num envio automático isolado. Não é aceitável num botão:
   * a única classe de falha que ganha "Reenviar" é `transitoria`, que é
   * composta justamente de instance_500 / Connection Closed — ou seja, o botão
   * só apareceria nos casos que disparam restart. O whatsapp-zumbi-diario
   * limita restart a 1x/24h por instância porque restart derruba cliente
   * saudável (Machado black team caiu 8s depois de uma chamada nossa, 13/08).
   *
   * Aqui: 1 chamada, sem sonda, sem retry, sem restart. O JID vem resolvido do
   * envio original, então nem a sonda é necessária.
   *
   * Continua passando por fetchWithTimeout, então herda a trava do modo espelho.
   *
   * @param {{ jid: string, mensagem: string, instanceName: string }} params
   */
  async reenviarMensagemSegura({ jid, mensagem, instanceName }) {
    await this.ensureInitialized()

    if (!jid || !mensagem || !instanceName) {
      return { sucesso: false, erro: 'Dados insuficientes para reenvio', erroCodigo: 'reenvio_incompleto' }
    }

    try {
      const response = await this.evoFetch(
        'sendText',
        { number: jid, text: mensagem },
        instanceName,
        { timeoutMs: 30000 }
      )

      const httpStatus = response.status
      const texto = await response.text()
      let corpo = null
      try { corpo = texto ? JSON.parse(texto) : null } catch { corpo = { raw: texto } }

      if (!response.ok) {
        // Mesma taxonomia de erro_codigo do envio normal, para o log reenviado
        // cair nas mesmas classes de falha_classe.
        let erroCodigo = `http_${httpStatus}`
        let erro = corpo?.response?.message || corpo?.message || texto || `HTTP ${httpStatus}`
        if (httpStatus === 500) { erroCodigo = 'instance_500'; erro = 'Instância retornou 500 (provável desconexão)' }
        else if (httpStatus === 404) { erroCodigo = 'instance_not_found'; erro = 'Instância não encontrada na Evolution API' }
        else if (httpStatus === 401 || httpStatus === 403) { erroCodigo = 'auth_failed'; erro = 'Credencial Evolution API inválida' }
        else if (httpStatus === 400) { erroCodigo = 'bad_request' }

        return {
          sucesso: false,
          erro: typeof erro === 'string' ? erro : JSON.stringify(erro),
          erroCodigo,
          httpStatus,
          responseApi: corpo
        }
      }

      return {
        sucesso: true,
        messageId: corpo?.key?.id || null,
        httpStatus,
        responseApi: corpo
      }
    } catch (error) {
      if (error.name === 'AbortError') {
        return { sucesso: false, erro: 'Tempo limite excedido — Evolution API não respondeu em 30s', erroCodigo: 'timeout' }
      }
      const errCode = error.cause?.code || error.code
      return {
        sucesso: false,
        erro: error.message || 'Erro desconhecido',
        erroCodigo: errCode ? `network_${String(errCode).toLowerCase()}` : 'exception',
        responseApi: { name: error.name, message: error.message }
      }
    }
  }

  /**
   * Envia documento/arquivo via Evolution API (PDF, imagem, etc)
   * @param {string} telefone - Número do telefone
   * @param {string} mediaUrl - URL do arquivo (deve ser acessível publicamente)
   * @param {string} caption - Legenda opcional para o documento
   * @param {string} fileName - Nome do arquivo (ex: "boleto.pdf")
   * @param {string} mediaType - Tipo: "document", "image", "video", "audio"
   */
  /**
   * Executa o envio real de documento (sem auto-recovery)
   */
  async _executarEnvioDocumento(telefone, mediaUrl, caption, fileName, mediaType, instanceNameOverride = null) {
    const instanceName = instanceNameOverride || this.instanceName
    const numeroFormatado = await this.verificarNumeroWhatsApp(telefone, instanceNameOverride)

    console.log('📄 Enviando documento via Evolution API...')
    console.log('🔗 URL do arquivo:', mediaUrl)
    console.log('📞 Número:', numeroFormatado)

    const payload = {
      number: numeroFormatado,
      mediatype: mediaType,
      mimetype: mediaType === 'document' ? 'application/pdf' : 'image/png',
      caption: caption,
      media: mediaUrl,
      fileName: fileName
    }

    const response = await this.evoFetch('sendMedia', payload, instanceName, {
      retries: 2,
      delayBase: 3000
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('❌ Erro ao enviar documento:', errorText)

      let errorData = {}
      try {
        errorData = JSON.parse(errorText)
      } catch (e) {
        // Não é JSON válido
      }

      if (errorData.response?.message === 'Connection Closed' || errorText.includes('Connection Closed') || response.status === 500) {
        return { sucesso: false, erro: 'Connection Closed', connectionClosed: true }
      }

      throw new Error(errorData.message || errorText || `Erro ao enviar documento (código ${response.status}). Tente novamente.`)
    }

    const result = await response.json()
    console.log('✅ Documento enviado:', result)

    return {
      sucesso: true,
      messageId: result.key?.id || null,
      dados: result
    }
  }

  /**
   * Envia documento via Evolution API com auto-recovery
   */
  async enviarDocumento(telefone, mediaUrl, caption = '', fileName = 'documento.pdf', mediaType = 'document', instanceNameOverride = null) {
    await this.ensureInitialized()

    try {
      const resultado = await this._executarEnvioDocumento(telefone, mediaUrl, caption, fileName, mediaType, instanceNameOverride)

      if (resultado.connectionClosed) {
        console.log('🔄 Conexão fechada detectada no envio de documento. Tentando auto-recovery...')

        // Usar instância correta para restart
        const originalInstanceName = this.instanceName
        if (instanceNameOverride) {
          this.instanceName = instanceNameOverride
        }

        const reconectou = await this.restartInstance()

        // Restaurar instanceName original
        this.instanceName = originalInstanceName

        if (reconectou) {
          console.log('✅ Instância reconectada! Reenviando documento...')
          const retryResult = await this._executarEnvioDocumento(telefone, mediaUrl, caption, fileName, mediaType, instanceNameOverride)

          if (retryResult.connectionClosed) {
            return {
              sucesso: false,
              erro: '📱 Não foi possível reconectar automaticamente. Vá em WhatsApp → Conexão e escaneie o QR Code.'
            }
          }

          return retryResult
        }

        return {
          sucesso: false,
          erro: '📱 WhatsApp desconectado. Não foi possível reconectar automaticamente. Vá em WhatsApp → Conexão e reconecte.'
        }
      }

      return resultado
    } catch (error) {
      console.error('❌ Erro ao enviar documento:', error)
      return {
        sucesso: false,
        erro: error.message
      }
    }
  }

  /**
   * Calcula o tipo de mensagem baseado na data de vencimento
   * Retorna o tipo que corresponde ao template no banco de dados
   */
  calcularTipoMensagem(dataVencimento) {
    const hoje = new Date()
    hoje.setHours(0, 0, 0, 0)
    const vencimento = new Date(dataVencimento + 'T00:00:00')
    const diffDias = Math.ceil((vencimento - hoje) / (1000 * 60 * 60 * 24))

    if (diffDias > 0) {
      return 'pre_due_3days' // Antes do vencimento (template: pre_due_3days)
    } else if (diffDias === 0) {
      return 'due_day' // No dia
    } else {
      return 'overdue' // Em atraso
    }
  }

  /**
   * Valida se o envio pode ser realizado (com cache de 60s)
   */
  async validarEnvio(userId, tipoMensagem) {
    const cacheKey = userId
    const now = Date.now()
    const cacheTTL = 60 * 1000 // 60 segundos

    // Verificar cache
    const cached = this._cache.userValidation.get(cacheKey)
    let config, plano, usageCount, limiteMensal

    if (cached && (now - cached.timestamp < cacheTTL)) {
      // Usar dados do cache
      config = cached.config
      plano = cached.plano
      usageCount = cached.usageCount
      limiteMensal = cached.limiteMensal
    } else {
      // Buscar dados em paralelo (3 queries → 1 round-trip)
      const [configResult, usuarioResult, controleResult] = await Promise.all([
        supabase
          .from('configuracoes_cobranca')
          .select('envio_habilitado')
          .eq('user_id', userId)
          .maybeSingle(),
        supabase
          .from('usuarios')
          .select('plano')
          .eq('id', userId)
          .maybeSingle(),
        supabase
          .from('controle_planos')
          .select('usage_count, limite_mensal')
          .eq('user_id', userId)
          .maybeSingle()
      ])

      config = configResult.data
      plano = usuarioResult.data?.plano || 'starter'
      usageCount = controleResult.data?.usage_count || 0
      limiteMensal = controleResult.data?.limite_mensal || 200

      // Salvar no cache
      this._cache.userValidation.set(cacheKey, {
        timestamp: now,
        config,
        plano,
        usageCount,
        limiteMensal
      })
    }

    // Se configuração existe e envio está desabilitado
    if (config && config.envio_habilitado === false) {
      return {
        permitido: false,
        erro: 'Envio de mensagens está desativado nas configurações'
      }
    }

    // 3. Verificar se plano Starter tentando enviar mensagem bloqueada
    // Starter só pode enviar "No Dia" (due_day)
    // Pro/Premium pode enviar: 3 dias antes (pre_due_3days), no dia (due_day), 3 dias depois (overdue), aniversário (birthday)
    if (plano === 'starter' && (tipoMensagem === 'pre_due_3days' || tipoMensagem === 'overdue' || tipoMensagem === 'birthday')) {
      return {
        permitido: false,
        erro: 'Este tipo de mensagem está disponível apenas para planos Pro e Premium. Faça upgrade para desbloquear.'
      }
    }

    // 4. Verificar limite mensal
    if (usageCount >= limiteMensal) {
      return {
        permitido: false,
        erro: `Limite mensal de ${limiteMensal} mensagens atingido. Faça upgrade do plano para continuar.`
      }
    }

    return { permitido: true }
  }

  /**
   * Gera preview da mensagem para uma mensalidade (para edição antes do envio)
   * @returns {Promise<{mensagem: string, dados: object}>}
   */
  async gerarPreviewMensagem(mensalidadeId, { tipoTemplate = null } = {}) {
    try {
      // Buscar dados da mensalidade
      const { data: mensalidade, error } = await supabase
        .from('mensalidades')
        .select(`*, devedor:devedores(nome, telefone, portal_token, responsavel_nome, responsavel_telefone)`)
        .eq('id', mensalidadeId)
        .single()

      if (error || !mensalidade) throw new Error('Mensalidade não encontrada')

      // Usar o user_id da mensalidade (dono real, não o admin logado)
      const ownerId = mensalidade.user_id

      // Buscar dados do usuário (dono da mensalidade)
      const { data: usuario } = await supabase
        .from('usuarios')
        .select('nome_empresa, chave_pix, modo_integracao')
        .eq('id', ownerId)
        .maybeSingle()

      const nomeEmpresa = usuario?.nome_empresa || 'Empresa'
      const chavePix = usuario?.chave_pix || ''

      // Gerar link do portal do cliente
      const baseUrl = typeof window !== 'undefined'
        ? window.location.origin
        : 'https://www.mensalli.com.br'
      const portalToken = mensalidade.devedor?.portal_token
      const portalLink = portalToken ? `${baseUrl}/portal/${portalToken}` : ''

      // Buscar template (do dono da mensalidade). A janela "Cobrar" da Home pede
      // 'cobranca_manual' (4+ dias em atraso); sem esse modelo salvo, usa o
      // texto padrão dele, e não o "Atrasado" da régua.
      const tipoMensagem = tipoTemplate || this.calcularTipoMensagem(mensalidade.data_vencimento)
      // Customizado primeiro: o editor de Modelos grava is_padrao=false ao salvar
      const { data: template } = await supabase
        .from('templates')
        .select('mensagem')
        .eq('user_id', ownerId)
        .eq('tipo', tipoMensagem)
        .eq('ativo', true)
        .order('is_padrao', { ascending: true })
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      const TEMPLATES_PADRAO = {
        pre_due_3days: `Olá, {{nomeCliente}}! 👋\n\nSua mensalidade vence em {{dataVencimento}}.\n\n💰 Valor: {{valorMensalidade}}\n🔑 Chave Pix: {{chavePix}}\n\nPague com antecedência e evite esquecimento!\n\nQualquer dúvida, estamos à disposição.`,
        due_day: `Oi, {{nomeCliente}}! Tudo bem? 😃\n\nHoje vence sua mensalidade!\n\n💰 Valor: {{valorMensalidade}}\n🔑 Chave Pix: {{chavePix}}\n\nQualquer dúvida, estamos à disposição!`,
        overdue: `Olá, {{nomeCliente}}, como vai?\n\nNotamos que o pagamento da sua mensalidade (vencida em {{dataVencimento}}) ainda não consta em nosso sistema.\n\nSabemos que a rotina é corrida, por isso trouxemos os dados aqui para facilitar sua regularização agora mesmo:\n\n💰 Valor: {{valorMensalidade}}\n🔑 Chave Pix: {{chavePix}}\n\nSe você já realizou o pagamento e foi um atraso na nossa baixa manual, basta me enviar o comprovante por aqui! Obrigado! 🙏`,
        cobranca_manual: TEMPLATES_PADRAO_COMPARTILHADO.cobranca_manual
      }

      let mensagemTemplate = template?.mensagem || TEMPLATES_PADRAO[tipoMensagem] || TEMPLATES_PADRAO.overdue
      // Texto padrão da cobrança manual numa conta que cobra pelo Asaas: troca a
      // chave Pix pelo link, igual ao editor de Modelos (getMensagemDefault)
      if (!template?.mensagem && tipoMensagem === 'cobranca_manual' && usuario?.modo_integracao === 'asaas') {
        mensagemTemplate = mensagemTemplate
          .replaceAll('{{chavePix}}', '{{linkPagamento}}')
          .replace(/🔑 Chave Pix:/g, '🔗 Link de pagamento:')
      }

      // Calcular dias de atraso
      const hoje = new Date()
      const vencimento = new Date(mensalidade.data_vencimento)
      const diasAtraso = Math.max(0, Math.floor((hoje - vencimento) / (1000 * 60 * 60 * 24)))

      // Resolver destinatário (telefone e nome seguem auto: responsável > aluno).
      // {{nomeCliente}} / {{nomeAluno}}: nome do responsável quando há um
      // cadastrado, senão o nome do próprio aluno (fallback automático).
      // {{nomeResponsavel}}: responsável se houver, senão vazio (uso explícito).
      const destinatario = resolverDestinatario(mensalidade.devedor)
      const nomeContato = destinatario.primeiroNome || 'Cliente'

      const dadosSubstituicao = {
        nomeCliente: nomeContato,
        nomeAluno: nomeContato,
        nomeAlunoReal: destinatario.primeiroNomeAluno || '',
        nomeResponsavel: destinatario.ehResponsavel ? destinatario.primeiroNome : '',
        telefone: destinatario.telefone,
        valorMensalidade: `R$ ${parseFloat(mensalidade.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        dataVencimento: new Date(mensalidade.data_vencimento + 'T00:00:00').toLocaleDateString('pt-BR'),
        diasAtraso: diasAtraso.toString(),
        nomeEmpresa: nomeEmpresa,
        chavePix: chavePix,
        linkPagamento: '{{linkPagamento}}',
        portalCliente: '{{portalCliente}}'
      }

      // No preview, manter placeholders - link só é gerado no envio efetivo

      const mensagemFinal = this.substituirVariaveis(mensagemTemplate, dadosSubstituicao)

      return { mensagem: mensagemFinal, dados: dadosSubstituicao }
    } catch (error) {
      console.error('Erro ao gerar preview:', error)
      return { mensagem: '', dados: {} }
    }
  }

  /**
   * Busca link de pagamento Asaas existente (não cria novo)
   * Usado para preview - nunca gera custo no Asaas
   */
  async buscarLinkAsaasExistente(mensalidadeId) {
    try {
      const { data: boletoExistente } = await supabase
        .from('boletos')
        .select('invoice_url, asaas_id, status')
        .eq('mensalidade_id', mensalidadeId)
        .not('invoice_url', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (boletoExistente?.invoice_url) {
        return { sucesso: true, link: boletoExistente.invoice_url }
      }
      return { sucesso: false, erro: 'Nenhum boleto Asaas encontrado' }
    } catch (error) {
      return { sucesso: false, erro: error.message }
    }
  }

  /**
   * Gera link de pagamento via Asaas (BolePix)
   * Reutiliza boleto existente se houver, senão cria um novo
   * Usado apenas no envio efetivo (não no preview)
   */
  async gerarLinkPagamentoAsaas(mensalidade, devedorId) {
    try {
      // 1. Verificar se já existe boleto Asaas para esta mensalidade
      const existente = await this.buscarLinkAsaasExistente(mensalidade.id)
      if (existente.sucesso) {
        console.log('🔗 Reusando link Asaas existente:', existente.link)
        return existente
      }

      // 2. Importar e usar asaasService para criar BolePix
      const { asaasService } = await import('./asaasService')

      const isConfigured = await asaasService.isConfigured()
      if (!isConfigured) {
        return { sucesso: false, erro: 'Asaas não configurado' }
      }

      const resultado = await asaasService.criarBolePix({
        mensalidadeId: mensalidade.id,
        devedorId: devedorId,
        valor: mensalidade.valor,
        dataVencimento: mensalidade.data_vencimento,
        descricao: `Mensalidade - ${mensalidade.devedor?.nome || 'Cliente'}`
      })

      if (resultado?.invoice_url) {
        console.log('🔗 Link Asaas criado:', resultado.invoice_url)
        return { sucesso: true, link: resultado.invoice_url }
      }

      return { sucesso: false, erro: 'Sem invoice_url no retorno do Asaas' }
    } catch (error) {
      console.error('❌ Erro ao gerar link Asaas:', error)
      return { sucesso: false, erro: error.message }
    }
  }

  /**
   * Monta o texto de cobrança de uma mensalidade com o template do dono.
   *
   * Separado de enviarCobranca() para o envio de mensagem barrada (Central de
   * Mensagens) usar exatamente o mesmo texto que a régua mandaria, sem passar
   * pelo enviarMensagem() — que reinicia instância.
   *
   * @param {object} mensalidade - linha de mensalidades com `devedor` embutido
   * @param {string} tipoMensagem - pre_due_3days | due_day | overdue
   * @param {string} [mensagemCustomizada]
   * @returns {{ mensagemFinal: string, telefoneEnvio: string }}
   */
  async montarMensagemCobranca(mensalidade, tipoMensagem, mensagemCustomizada = null) {
    const ownerId = mensalidade.user_id

    // Buscar dados do usuário/empresa incluindo chave PIX (do dono da mensalidade)
    const { data: usuario, error: usuarioError } = await supabase
      .from('usuarios')
      .select('nome_empresa, chave_pix, asaas_multa_juros')
      .eq('id', ownerId)
      .maybeSingle()

    if (usuarioError) console.error('❌ Erro ao buscar usuário:', usuarioError)

    const nomeEmpresa = usuario?.nome_empresa || 'Empresa'
    const chavePix = usuario?.chave_pix || ''

    // Buscar template baseado no tipo de mensagem calculado (do dono da mensalidade)
    const { data: template } = await supabase
      .from('templates')
      .select('mensagem')
      .eq('user_id', ownerId)
      .eq('tipo', tipoMensagem)
      .eq('ativo', true)
      .limit(1)
      .maybeSingle()

    // Templates padrão do sistema para cada tipo
    const TEMPLATES_PADRAO = {
      pre_due_3days: `Olá, {{nomeCliente}}! 👋

Sua mensalidade vence em {{dataVencimento}}.

💰 Valor: {{valorMensalidade}}
🔑 Chave Pix: {{chavePix}}

Pague com antecedência e evite esquecimento!

Qualquer dúvida, estamos à disposição.`,

      due_day: `Oi, {{nomeCliente}}! Tudo bem? 😃

Hoje vence sua mensalidade!

💰 Valor: {{valorMensalidade}}
🔑 Chave Pix: {{chavePix}}

Qualquer dúvida, estamos à disposição!`,

      overdue: `Olá, {{nomeCliente}}, como vai?

Notamos que o pagamento da sua mensalidade (vencida em {{dataVencimento}}) ainda não consta em nosso sistema.

Sabemos que a rotina é corrida, por isso trouxemos os dados aqui para facilitar sua regularização agora mesmo:

💰 Valor: {{valorMensalidade}}
🔑 Chave Pix: {{chavePix}}

Se você já realizou o pagamento e foi um atraso na nossa baixa manual, basta me enviar o comprovante por aqui! Obrigado! 🙏`
    }

    // Usar template do usuário ou o padrão do tipo correto
    const mensagemTemplate = template?.mensagem || TEMPLATES_PADRAO[tipoMensagem] || TEMPLATES_PADRAO.overdue

    // Calcular dias de atraso
    const hoje = new Date()
    const vencimento = new Date(mensalidade.data_vencimento)
    const diasAtraso = Math.max(0, Math.floor((hoje - vencimento) / (1000 * 60 * 60 * 24)))

    // Gerar link do portal do cliente
    const baseUrl = typeof window !== 'undefined'
      ? window.location.origin
      : 'https://www.mensalli.com.br'
    const portalToken = mensalidade.devedor?.portal_token
    const portalLink = portalToken ? `${baseUrl}/portal/${portalToken}` : ''

    // Resolver destinatário (telefone e nome seguem auto: responsável > aluno)
    const destinatario = resolverDestinatario(mensalidade.devedor)
    // {{nomeCliente}} / {{nomeAluno}}: nome do responsável quando há um
    // cadastrado, senão o nome do próprio aluno (fallback automático).
    // {{nomeResponsavel}}: responsável se houver, senão vazio (uso explícito).
    const nomeContato = destinatario.primeiroNome || 'Cliente'

    // Multa/juros por atraso (config do dono). Só > 0 em mensalidade vencida.
    const fmtBRL = (v) => `R$ ${parseFloat(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    const mj = calcularMultaJuros(mensalidade.valor, mensalidade.data_vencimento, usuario?.asaas_multa_juros)

    // Preparar dados para substituição
    const dadosSubstituicao = {
      nomeCliente: nomeContato,
      nomeAluno: nomeContato,
      nomeAlunoReal: destinatario.primeiroNomeAluno || '',
      nomeResponsavel: destinatario.ehResponsavel ? destinatario.primeiroNome : '',
      telefone: destinatario.telefone,
      valorMensalidade: fmtBRL(mensalidade.valor),
      dataVencimento: new Date(mensalidade.data_vencimento + 'T00:00:00').toLocaleDateString('pt-BR'),
      diasAtraso: diasAtraso.toString(),
      valorMulta: fmtBRL(mj.multa),
      valorJuros: fmtBRL(mj.juros),
      valorTotal: fmtBRL(mj.total),
      nomeEmpresa: nomeEmpresa,
      chavePix: chavePix,
      linkPagamento: '', // Será preenchido se necessário
      portalCliente: portalLink
    }

    // Verificar metodo de pagamento para decidir se envia link ou não
    if (mensagemTemplate.includes('{{linkPagamento}}') || mensagemTemplate.includes('{{portalCliente}}')) {
      const { data: configMetodo } = await supabase
        .from('config')
        .select('chave, valor')
        .eq('chave', `${ownerId}_metodo_pagamento_whatsapp`)
        .maybeSingle()

      const metodoPagamento = configMetodo?.valor || 'pix_manual'

      if (metodoPagamento === 'asaas_link') {
        // Asaas ativo: envia link do portal (checkout com QR do Asaas)
        dadosSubstituicao.linkPagamento = portalLink
        console.log('🔗 Asaas ativo - link do portal:', portalLink)
      } else {
        // PIX manual: sem link, só chave PIX na mensagem
        dadosSubstituicao.linkPagamento = ''
        console.log('🔑 PIX manual - sem link, usando chavePix')
      }
    }

    console.log('📝 Template usado:', mensagemTemplate)
    console.log('📊 Dados para substituição:', dadosSubstituicao)

    // Gerar mensagem final (usa customizada se fornecida, senão gera do template)
    let mensagemFinal
    if (mensagemCustomizada && mensagemCustomizada.trim()) {
      console.log('📝 Usando mensagem customizada')
      mensagemFinal = mensagemCustomizada

      // Verificar metodo para {{linkPagamento}} em msg customizada
      if (mensagemFinal.includes('{{linkPagamento}}')) {
        const { data: configMetodo } = await supabase
          .from('config')
          .select('chave, valor')
          .eq('chave', `${ownerId}_metodo_pagamento_whatsapp`)
          .maybeSingle()

        const metodoPagamento = configMetodo?.valor || 'pix_manual'
        const linkGerado = metodoPagamento === 'asaas_link' ? portalLink : ''
        mensagemFinal = mensagemFinal.replace(/\{\{linkPagamento\}\}/g, linkGerado)
      }

      // Se a mensagem customizada contém {{chavePix}}, substituir também
      if (mensagemFinal.includes('{{chavePix}}')) {
        mensagemFinal = mensagemFinal.replace(/\{\{chavePix\}\}/g, chavePix || '')
      }

      // Se a mensagem customizada contém {{portalCliente}}, substituir com link do portal
      if (mensagemFinal.includes('{{portalCliente}}')) {
        mensagemFinal = mensagemFinal.replace(/\{\{portalCliente\}\}/g, portalLink)
      }
    } else {
      mensagemFinal = this.substituirVariaveis(mensagemTemplate, dadosSubstituicao)
    }
    console.log('📨 Mensagem final após substituição:', mensagemFinal)

    return { mensagemFinal, telefoneEnvio: destinatario.telefone }
  }

  /** Pós-envio bem-sucedido: marca a mensalidade e conta no limite do plano do dono. */
  async registrarUsoCobranca(mensalidade, ownerId) {
    const { error: updateError } = await supabase
      .from('mensalidades')
      .update({
        enviado_hoje: true,
        ultima_mensagem_enviada_em: new Date().toISOString(),
        total_mensagens_enviadas: (mensalidade.total_mensagens_enviadas || 0) + 1
      })
      .eq('id', mensalidade.id)

    if (updateError) {
      console.error('Erro ao atualizar mensalidade:', updateError)
    }

    // Incrementar contador de uso no controle_planos (do dono)
    const { data: controleAtual, error: controleError } = await supabase
      .from('controle_planos')
      .select('usage_count')
      .eq('user_id', ownerId)
      .maybeSingle()

    if (controleError) {
      console.error('Erro ao buscar controle de planos:', controleError)
    } else if (controleAtual) {
      // Atualizar registro existente
      const { error: updateUsageError } = await supabase
        .from('controle_planos')
        .update({
          usage_count: (controleAtual.usage_count || 0) + 1,
          updated_at: new Date().toISOString()
        })
        .eq('user_id', ownerId)

      if (updateUsageError) {
        console.error('Erro ao incrementar usage_count:', updateUsageError)
      } else {
        console.log('✅ Usage count incrementado para:', (controleAtual.usage_count || 0) + 1)
      }
    } else {
      // Criar registro se não existir
      const { error: insertUsageError } = await supabase
        .from('controle_planos')
        .insert({
          user_id: ownerId,
          usage_count: 1,
          limite_mensal: 100,
          updated_at: new Date().toISOString()
        })

      if (insertUsageError) {
        console.error('Erro ao criar controle de planos:', insertUsageError)
      } else {
        console.log('✅ Controle de planos criado com usage_count: 1')
      }
    }
  }

  /**
   * Envia cobrança para uma mensalidade específica
   * @param {string} mensalidadeId - ID da mensalidade
   * @param {string} [mensagemCustomizada] - Mensagem customizada (opcional, usa template se não fornecida)
   */
  async enviarCobranca(mensalidadeId, mensagemCustomizada = null) {
    await this.ensureInitialized()

    try {
      // Buscar dados da mensalidade com informações do devedor
      const { data: mensalidade, error: mensalidadeError } = await supabase
        .from('mensalidades')
        .select(`
          *,
          devedor:devedores(nome, telefone, portal_token, responsavel_nome, responsavel_telefone)
        `)
        .eq('id', mensalidadeId)
        .single()

      if (mensalidadeError) throw mensalidadeError
      if (!mensalidade) throw new Error('Mensalidade não encontrada')

      // Usar o user_id da mensalidade (dono real), não o admin logado
      const ownerId = mensalidade.user_id

      // VALIDAÇÕES DE ENVIO
      const tipoMensagem = this.calcularTipoMensagem(mensalidade.data_vencimento)
      const validacao = await this.validarEnvio(ownerId, tipoMensagem)

      if (!validacao.permitido) {
        return {
          sucesso: false,
          erro: validacao.erro,
          bloqueado: true
        }
      }

      const { mensagemFinal, telefoneEnvio } = await this.montarMensagemCobranca(mensalidade, tipoMensagem, mensagemCustomizada)

      // Enviar via Evolution API (usando instância do dono da mensalidade)
      const ownerInstanceName = await this.getInstanceNameForUser(ownerId)
      const resultado = await this.enviarMensagem(telefoneEnvio, mensagemFinal, ownerInstanceName)

      // Registrar log no banco
      const statusLog = resultado.sucesso ? 'enviado' : 'falha'
      console.log('💾 Salvando log no Supabase...')
      console.log('📝 Dados do log:', {
        user_id: ownerId,
        devedor_id: mensalidade.devedor_id,
        mensalidade_id: mensalidade.id,
        telefone: telefoneEnvio,
        status: statusLog,
        erro_codigo: resultado.erroCodigo
      })

      const { data: logData, error: logError } = await supabase
        .from('logs_mensagens')
        .insert({
          user_id: ownerId,
          devedor_id: mensalidade.devedor_id,
          mensalidade_id: mensalidade.id,
          telefone: telefoneEnvio,
          mensagem: mensagemFinal,
          valor_mensalidade: mensalidade.valor,
          tipo: tipoMensagem,
          status: statusLog,
          erro: resultado.erro || null,
          erro_codigo: resultado.erroCodigo || (resultado.sucesso ? null : 'unknown'),
          http_status: resultado.httpStatus || null,
          response_api: resultado.responseApi || null
        })
        .select()

      if (logError) {
        console.error('❌ Erro ao registrar log:', logError)
        console.error('❌ Detalhes completos do erro:', JSON.stringify(logError, null, 2))
      } else {
        console.log('✅ Log salvo com sucesso!', logData)
      }

      // Atualizar mensalidade e contabilizar uso
      if (resultado.sucesso) await this.registrarUsoCobranca(mensalidade, ownerId)

      return resultado
    } catch (error) {
      console.error('Erro ao enviar cobrança:', error)
      return {
        sucesso: false,
        erro: error.message
      }
    }
  }

  /**
   * Envia cobranças em lote
   */
  async enviarCobrancasLote(mensalidadeIds) {
    const resultados = []

    for (const mensalidadeId of mensalidadeIds) {
      const resultado = await this.enviarCobranca(mensalidadeId)
      resultados.push({
        mensalidadeId,
        ...resultado
      })

      // Delay aleatório de 30-40s entre envios para evitar bloqueio do WhatsApp
      if (mensalidadeIds.indexOf(mensalidadeId) < mensalidadeIds.length - 1) {
        const delay = 30000 + Math.random() * 10000 // 30-40 segundos
        console.log(`⏳ Aguardando ${Math.round(delay / 1000)}s antes do próximo envio...`)
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }

    return resultados
  }

  /**
   * Verifica status da conexão com WhatsApp
   */
  /**
   * Retorna true se o aluno tem as comunicações desativadas
   * (devedores.comunicacoes_ativas = false). Barra tudo que NÃO é cobrança:
   * boas-vindas, confirmação, presença, aula, aniversário. A régua de cobrança
   * não olha este campo — ela é pausada por bloquear_mensagens ("Cobranças
   * pausadas"). Ver sql-separar-comunicacoes-cobrancas.sql.
   */
  async alunoSilenciado(devedorId) {
    if (!devedorId) return false
    try {
      const { data } = await supabase
        .from('devedores')
        .select('comunicacoes_ativas')
        .eq('id', devedorId)
        .maybeSingle()
      return data?.comunicacoes_ativas === false
    } catch (e) {
      return false // fail-open: erro de leitura não deve travar envio legítimo
    }
  }

  /**
   * Envia confirmação de pagamento ao cliente via WhatsApp
   * Usado quando o gestor marca manualmente uma mensalidade como paga
   */
  async enviarConfirmacaoPagamento(mensalidadeId) {
    try {
      await this.ensureInitialized()

      // Buscar dados da mensalidade + devedor
      const { data: mensalidade } = await supabase
        .from('mensalidades')
        .select('*, devedores(id, nome, telefone, responsavel_nome, responsavel_telefone, comunicacoes_ativas)')
        .eq('id', mensalidadeId)
        .single()

      // Master switch: aluno com comunicações desativadas não recebe nada
      if (mensalidade?.devedores?.comunicacoes_ativas === false) {
        console.log('⏩ Confirmação WhatsApp: comunicações desativadas para este aluno')
        return { sucesso: false, erro: 'Comunicações desativadas para este aluno' }
      }

      const destinatario = resolverDestinatario(mensalidade?.devedores)
      if (!destinatario.telefone) {
        console.log('⏩ Confirmação WhatsApp: cliente sem telefone')
        return { sucesso: false, erro: 'Cliente sem telefone' }
      }

      // Verificar se automação de confirmação está ativa
      try {
        const { data: configCobranca } = await supabase
          .from('configuracoes_cobranca')
          .select('enviar_confirmacao_pagamento')
          .eq('user_id', mensalidade.user_id)
          .maybeSingle()

        if (configCobranca?.enviar_confirmacao_pagamento === false) {
          console.log('⏩ Confirmação WhatsApp: desativada pelo usuário')
          return { sucesso: false, erro: 'Confirmação de pagamento desativada' }
        }
      } catch (e) {
        // Coluna pode não existir ainda - continua com envio (padrão: ativo)
      }

      // Buscar nome da empresa e template personalizado em paralelo
      const [{ data: usuario }, { data: template }] = await Promise.all([
        supabase
          .from('usuarios')
          .select('nome_empresa, asaas_multa_juros')
          .eq('id', mensalidade.user_id)
          .single(),
        supabase
          .from('templates')
          .select('mensagem')
          .eq('user_id', mensalidade.user_id)
          .eq('tipo', 'payment_confirmed')
          .eq('ativo', true)
          .maybeSingle()
      ])

      const fmtBRL = (v) => parseFloat(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
      const valor = parseFloat(mensalidade.valor || 0)
      const valorFormatado = fmtBRL(valor)

      // Multa/juros por atraso: o comprovante deve refletir o valor REALMENTE pago.
      // Fonte da verdade são os valores gravados na baixa (o gestor pode ter editado);
      // só quando a linha não tem nada gravado é que projetamos pela config, usando a
      // data de pagamento como referência (dia em que foi baixada), não "hoje".
      const mj = valorEfetivoMensalidade(
        mensalidade,
        usuario?.asaas_multa_juros,
        mensalidade.data_pagamento || undefined
      )
      const temAjuste = mj.temAcrescimo || mj.temDesconto
      const valorTotalFormatado = fmtBRL(mj.total)
      // Numa confirmação de pagamento, "o valor" é o que o aluno pagou de fato.
      // O template padrão (semeado em toda conta) só tem {{valorMensalidade}}, então
      // é ele que precisa carregar o total — senão a confirmação mente sobre o recibo.
      const valorPrincipalFormatado = temAjuste ? valorTotalFormatado : valorFormatado
      // Quebra do que mudou em relacao a mensalidade, na ordem em que entra na conta
      const partesAjuste = []
      if (mj.temAcrescimo) partesAjuste.push(`+ ${fmtBRL(mj.acrescimo)} de multa/juros por atraso`)
      if (mj.temDesconto) partesAjuste.push(`- ${fmtBRL(mj.desconto)} de desconto`)

      const dataVenc = mensalidade.data_vencimento
      const vencimentoFormatado = dataVenc
        ? new Date(dataVenc + 'T12:00:00').toLocaleDateString('pt-BR')
        : ''

      const empresa = usuario?.nome_empresa || ''
      // {{nomeCliente}} / {{nomeAluno}}: responsável quando há um cadastrado,
      // senão o próprio aluno (fallback automático).
      // {{nomeResponsavel}}: responsável se houver, senão vazio (uso explícito).
      const nomeAluno = destinatario.primeiroNome || 'Cliente'
      const nomeCliente = nomeAluno
      const nomeAlunoReal = destinatario.primeiroNomeAluno || ''
      const nomeResponsavel = destinatario.ehResponsavel ? destinatario.primeiroNome : ''

      // Usar template personalizado ou mensagem padrão
      let mensagemTexto
      if (template?.mensagem) {
        mensagemTexto = template.mensagem
          .replace(/\{\{nomeCliente\}\}/g, nomeCliente)
          .replace(/\{\{nomeAlunoReal\}\}/g, nomeAlunoReal)
          .replace(/\{\{nomeAluno\}\}/g, nomeAluno)
          .replace(/\{\{nomeResponsavel\}\}/g, nomeResponsavel)
          .replace(/\{\{valorMensalidade\}\}/g, valorPrincipalFormatado)
          .replace(/\{\{valorBase\}\}/g, valorFormatado)
          .replace(/\{\{valorMulta\}\}/g, fmtBRL(mj.multa))
          .replace(/\{\{valorJuros\}\}/g, fmtBRL(mj.juros))
          .replace(/\{\{valorDesconto\}\}/g, fmtBRL(mj.desconto))
          .replace(/\{\{valorTotal\}\}/g, valorTotalFormatado)
          .replace(/\{\{dataVencimento\}\}/g, vencimentoFormatado)
          .replace(/\{\{nomeEmpresa\}\}/g, empresa)

        // O template mostrou o total sem explicar de onde veio a diferença: detalha embaixo.
        // Se ele já usa as variáveis da quebra, respeita o texto do gestor.
        const detalhaAjuste = /\{\{(valorMulta|valorJuros|valorDesconto|valorTotal|valorBase)\}\}/.test(template.mensagem)
        if (temAjuste && !detalhaAjuste) {
          mensagemTexto += `\n\n_(mensalidade ${valorFormatado} ${partesAjuste.join(' ')})_`
        }
      } else {
        // Com multa/juros ou desconto, mostra o total pago e detalha a diferença; sem ajuste, só o valor.
        const linhaValor = temAjuste
          ? `💰 Valor pago: ${valorTotalFormatado}\n   (mensalidade ${valorFormatado} ${partesAjuste.join(' ')})`
          : `💰 Valor: ${valorFormatado}`
        mensagemTexto = `Olá, ${nomeCliente}! ✅\n\nConfirmamos o recebimento do seu pagamento.\n\n${linhaValor}\n📅 Vencimento: ${vencimentoFormatado}\n\nObrigado pela pontualidade! - ${empresa}`
      }

      // Usar instância do dono da mensalidade (não do admin logado)
      const ownerId = mensalidade.user_id
      const ownerInstanceName = await this.getInstanceNameForUser(ownerId)
      const resultado = await this.enviarMensagem(destinatario.telefone, mensagemTexto, ownerInstanceName)

      // Logar envio (sempre com user_id do dono da mensalidade)
      await supabase.from('logs_mensagens').insert({
        user_id: ownerId,
        devedor_id: mensalidade.devedores.id,
        mensalidade_id: mensalidadeId,
        tipo: 'payment_confirmed',
        mensagem: mensagemTexto,
        status: resultado.sucesso ? 'enviado' : 'falha',
        telefone: destinatario.telefone,
        erro: resultado.erro || null,
        erro_codigo: resultado.erroCodigo || (resultado.sucesso ? null : 'unknown'),
        http_status: resultado.httpStatus || null,
        response_api: resultado.responseApi || null
      })

      return resultado
    } catch (error) {
      console.error('⚠️ Erro ao enviar confirmação de pagamento:', error)
      return { sucesso: false, erro: error.message }
    }
  }

  /**
   * Confirma o pagamento de uma cobrança avulsa (ex: uniforme, material) ao aluno.
   * Mesmas travas da confirmação de mensalidade (master switch + flag da automação).
   * Sem multa/juros — cobrança avulsa não tem régua de atraso.
   * @param {string} cobrancaAvulsaId - ID em cobrancas_avulsas
   */
  async enviarConfirmacaoPagamentoAvulsa(cobrancaAvulsaId) {
    try {
      await this.ensureInitialized()

      const { data: cobranca } = await supabase
        .from('cobrancas_avulsas')
        .select('*, devedores(id, nome, telefone, responsavel_nome, responsavel_telefone, comunicacoes_ativas)')
        .eq('id', cobrancaAvulsaId)
        .single()

      // Cobrança avulsa sem aluno vinculado não tem para quem enviar
      if (!cobranca?.devedores) {
        return { sucesso: false, erro: 'Cobrança sem aluno vinculado' }
      }

      // Master switch: aluno com comunicações desativadas não recebe nada
      if (cobranca.devedores.comunicacoes_ativas === false) {
        console.log('⏩ Confirmação avulsa WhatsApp: comunicações desativadas para este aluno')
        return { sucesso: false, erro: 'Comunicações desativadas para este aluno' }
      }

      const destinatario = resolverDestinatario(cobranca.devedores)
      if (!destinatario.telefone) {
        console.log('⏩ Confirmação avulsa WhatsApp: cliente sem telefone')
        return { sucesso: false, erro: 'Cliente sem telefone' }
      }

      // Mesma flag da confirmação de mensalidade
      try {
        const { data: configCobranca } = await supabase
          .from('configuracoes_cobranca')
          .select('enviar_confirmacao_pagamento')
          .eq('user_id', cobranca.user_id)
          .maybeSingle()

        if (configCobranca?.enviar_confirmacao_pagamento === false) {
          console.log('⏩ Confirmação avulsa WhatsApp: desativada pelo usuário')
          return { sucesso: false, erro: 'Confirmação de pagamento desativada' }
        }
      } catch (e) {
        // Coluna pode não existir ainda - continua com envio (padrão: ativo)
      }

      const [{ data: usuario }, { data: template }] = await Promise.all([
        supabase
          .from('usuarios')
          .select('nome_empresa')
          .eq('id', cobranca.user_id)
          .single(),
        supabase
          .from('templates')
          .select('mensagem')
          .eq('user_id', cobranca.user_id)
          .eq('tipo', 'payment_confirmed_avulsa')
          .eq('ativo', true)
          .maybeSingle()
      ])

      const fmtBRL = (v) => parseFloat(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
      const valorFormatado = fmtBRL(cobranca.valor)
      const descricao = cobranca.descricao || 'compra'
      const empresa = usuario?.nome_empresa || ''
      const nomeAluno = destinatario.primeiroNome || 'Cliente'
      const nomeCliente = nomeAluno
      const nomeAlunoReal = destinatario.primeiroNomeAluno || ''
      const nomeResponsavel = destinatario.ehResponsavel ? destinatario.primeiroNome : ''

      let mensagemTexto
      if (template?.mensagem) {
        mensagemTexto = template.mensagem
          .replace(/\{\{nomeCliente\}\}/g, nomeCliente)
          .replace(/\{\{nomeAlunoReal\}\}/g, nomeAlunoReal)
          .replace(/\{\{nomeAluno\}\}/g, nomeAluno)
          .replace(/\{\{nomeResponsavel\}\}/g, nomeResponsavel)
          .replace(/\{\{descricao\}\}/g, descricao)
          .replace(/\{\{valor\}\}/g, valorFormatado)
          .replace(/\{\{valorMensalidade\}\}/g, valorFormatado)
          .replace(/\{\{nomeEmpresa\}\}/g, empresa)
      } else {
        mensagemTexto = `Olá, ${nomeCliente}! ✅\n\nConfirmamos o recebimento do seu pagamento.\n\n🛒 Referente a: ${descricao}\n💰 Valor: ${valorFormatado}\n\nObrigado! - ${empresa}`
      }

      const ownerId = cobranca.user_id
      const ownerInstanceName = await this.getInstanceNameForUser(ownerId)
      const resultado = await this.enviarMensagem(destinatario.telefone, mensagemTexto, ownerInstanceName)

      await supabase.from('logs_mensagens').insert({
        user_id: ownerId,
        devedor_id: cobranca.devedores.id,
        mensalidade_id: null,
        tipo: 'payment_confirmed',
        mensagem: mensagemTexto,
        status: resultado.sucesso ? 'enviado' : 'falha',
        telefone: destinatario.telefone,
        erro: resultado.erro || null,
        erro_codigo: resultado.erroCodigo || (resultado.sucesso ? null : 'unknown'),
        http_status: resultado.httpStatus || null,
        response_api: resultado.responseApi || null
      })

      return resultado
    } catch (error) {
      console.error('⚠️ Erro ao enviar confirmação de pagamento avulsa:', error)
      return { sucesso: false, erro: error.message }
    }
  }

  /**
   * Envia mensagem de boas-vindas ao aluno via WhatsApp
   * Usado no cadastro direto e na conversão de aluno no CRM (template tipo 'welcome')
   * @param {string} devedorId - ID do aluno (devedor)
   * @param {string} [mensagemCustomizada] - Mensagem inline (opcional, usa template salvo se não fornecida)
   */
  async enviarBoasVindas(devedorId, mensagemCustomizada = null) {
    try {
      await this.ensureInitialized()

      // Buscar dados do aluno
      const { data: devedor } = await supabase
        .from('devedores')
        .select('id, nome, telefone, responsavel_nome, responsavel_telefone, user_id, comunicacoes_ativas')
        .eq('id', devedorId)
        .single()

      if (!devedor) return { sucesso: false, erro: 'Aluno não encontrado' }

      // Master switch: aluno com comunicações desativadas não recebe nada
      if (devedor.comunicacoes_ativas === false) {
        console.log('⏩ Boas-vindas WhatsApp: comunicações desativadas para este aluno')
        return { sucesso: false, erro: 'Comunicações desativadas para este aluno' }
      }

      const destinatario = resolverDestinatario(devedor)
      if (!destinatario.telefone) {
        console.log('⏩ Boas-vindas WhatsApp: cliente sem telefone')
        return { sucesso: false, erro: 'Cliente sem telefone' }
      }

      // Usar o dono do registro (não o admin logado)
      const ownerId = devedor.user_id

      // Buscar nome da empresa e template 'welcome' em paralelo
      const [{ data: usuario }, { data: template }] = await Promise.all([
        supabase
          .from('usuarios')
          .select('nome_empresa')
          .eq('id', ownerId)
          .maybeSingle(),
        supabase
          .from('templates')
          .select('mensagem')
          .eq('user_id', ownerId)
          .eq('tipo', 'welcome')
          .eq('ativo', true)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
      ])

      const nomeEmpresa = usuario?.nome_empresa || 'nossa empresa'
      // {{nomeCliente}} / {{nomeAluno}}: responsável quando há um cadastrado,
      // senão o próprio aluno (fallback automático).
      // {{nomeResponsavel}}: responsável se houver, senão vazio (uso explícito).
      const nomeAluno = destinatario.primeiroNome || 'Cliente'
      const nomeCliente = nomeAluno
      const nomeAlunoReal = destinatario.primeiroNomeAluno || ''
      const nomeResponsavel = destinatario.ehResponsavel ? destinatario.primeiroNome : ''

      const aplicarTags = (txt) => txt
        .replace(/\[Nome\]/g, nomeCliente)
        .replace(/\{\{nomeCliente\}\}/g, nomeCliente)
        .replace(/\{\{nomeAlunoReal\}\}/g, nomeAlunoReal)
        .replace(/\{\{nomeAluno\}\}/g, nomeAluno)
        .replace(/\{\{nomeResponsavel\}\}/g, nomeResponsavel)
        .replace(/\{\{nomeEmpresa\}\}/g, nomeEmpresa)

      // Mensagem personalizada inline > template salvo > padrão
      let mensagemTexto
      if (mensagemCustomizada && mensagemCustomizada.trim()) {
        mensagemTexto = aplicarTags(mensagemCustomizada)
      } else if (template?.mensagem) {
        mensagemTexto = aplicarTags(template.mensagem)
      } else {
        mensagemTexto = aplicarTags(`Olá, {{nomeCliente}}! 👋

Seja muito bem-vindo(a) à {{nomeEmpresa}}!

Este é nosso canal oficial de comunicação pelo WhatsApp. Por aqui você receberá:

✅ Lembretes de vencimento
✅ Confirmações de pagamento
✅ Comunicados importantes

*Salve nosso número* para não perder nenhuma mensagem!

Qualquer dúvida, estamos à disposição.

Abraços,
Equipe {{nomeEmpresa}}`)
      }

      // Usar instância do dono do registro (não do admin logado)
      const ownerInstanceName = await this.getInstanceNameForUser(ownerId)
      const resultado = await this.enviarMensagem(destinatario.telefone, mensagemTexto, ownerInstanceName)

      // Logar envio (sempre com user_id do dono)
      await supabase.from('logs_mensagens').insert({
        user_id: ownerId,
        devedor_id: devedor.id,
        tipo: 'welcome',
        mensagem: mensagemTexto,
        status: resultado.sucesso ? 'enviado' : 'falha',
        telefone: destinatario.telefone,
        erro: resultado.erro || null,
        erro_codigo: resultado.erroCodigo || (resultado.sucesso ? null : 'unknown'),
        http_status: resultado.httpStatus || null,
        response_api: resultado.responseApi || null
      })

      return resultado
    } catch (error) {
      console.error('⚠️ Erro ao enviar boas-vindas:', error)
      return { sucesso: false, erro: error.message }
    }
  }

  async verificarStatus() {
    await this.ensureInitialized()

    try {
      const response = await this.evoFetch('connectionState', {}, this.instanceName, {
        timeoutMs: 15000
      })

      if (!response.ok) {
        return { conectado: false, estado: 'erro' }
      }

      const data = await response.json()
      const state = data.instance?.state || 'close'

      return {
        conectado: state === 'open',
        estado: state
      }
    } catch (error) {
      console.error('Erro ao verificar status:', error)

      // Tratar erro de timeout
      if (error.name === 'AbortError') {
        return {
          conectado: false,
          estado: 'timeout',
          erro: 'Tempo limite excedido ao verificar conexão'
        }
      }

      return { conectado: false, estado: 'erro', erro: error.message }
    }
  }

  /**
   * Tenta reiniciar a instância do WhatsApp na Evolution API
   * Útil quando a conexão aparece como "open" mas está travada
   * @returns {Promise<boolean>} true se reconectou com sucesso
   */
  async restartInstance() {
    await this.ensureInitialized()

    try {
      console.log('🔄 Tentando restart da instância:', this.instanceName)

      // POST, não PUT: o PUT responde 404 na Evolution 2.3.7 (medido em 11/08/26),
      // então este restart NUNCA funcionou — o !response.ok abaixo devolvia false
      // em 100% das vezes e todo "tentamos reconectar automaticamente" era fachada.
      const response = await this.evoFetch('restart', {}, this.instanceName, {
        timeoutMs: 15000
      })

      if (!response.ok) {
        console.warn('⚠️ Restart retornou status:', response.status)
        return false
      }

      // Aguardar a instância reiniciar
      console.log('⏳ Aguardando instância reiniciar (5s)...')
      await new Promise(resolve => setTimeout(resolve, 5000))

      // Verificar se reconectou
      const status = await this.verificarStatus()
      console.log('📡 Status após restart:', status.estado)

      return status.conectado
    } catch (error) {
      console.error('❌ Erro ao reiniciar instância:', error)
      return false
    }
  }

  // Buscar foto de perfil do WhatsApp (uma tentativa só)
  async buscarFotoPerfil(telefone, userIdOverride = null) {
    await this.ensureInitialized()
    if (!this.instanceName) {
      console.log('⚠️ WhatsApp não inicializado para buscar foto')
      return null
    }

    try {
      const numero = telefone.replace(/\D/g, '')
      const numeroFinal = numero.length <= 11 ? `55${numero}` : numero

      const response = await this.evoFetch(
        'fetchProfilePictureUrl',
        { number: numeroFinal },
        this.instanceName
      )

      if (!response.ok) {
        console.log('⚠️ Foto WhatsApp: resposta', response.status)
        return null
      }
      const data = await response.json()
      const url = data?.profilePictureUrl || data?.picture || data?.url || null
      if (!url) {
        console.log('ℹ️ Foto WhatsApp privada ou inexistente')
        return null
      }

      // Baixar imagem e salvar no Supabase Storage (URL permanente)
      try {
        const imgResponse = await fetch(url)
        if (imgResponse.ok) {
          const blob = await imgResponse.blob()
          const fileName = `fotos-alunos/${numeroFinal}_${Date.now()}.jpg`
          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('logos')
            .upload(fileName, blob, { contentType: 'image/jpeg', upsert: true })

          if (!uploadError && uploadData) {
            const { data: publicUrl } = supabase.storage.from('logos').getPublicUrl(fileName)
            if (publicUrl?.publicUrl) {
              console.log('✅ Foto salva no Storage:', publicUrl.publicUrl)
              return publicUrl.publicUrl
            }
          }
        }
      } catch (storageErr) {
        console.log('⚠️ Erro ao salvar foto no Storage, usando URL temporária')
      }

      // Fallback: retornar URL temporária se Storage falhar
      console.log('✅ Foto WhatsApp encontrada (URL temporária)')
      return url
    } catch (err) {
      console.error('❌ Erro ao buscar foto WhatsApp:', err)
      return null
    }
  }
}

// Exportar instância singleton
const whatsappService = new WhatsAppService()
export default whatsappService
