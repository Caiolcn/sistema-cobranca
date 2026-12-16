import {
  telaInicial, validarAluno, validarChavePix, deduzirTipoChave, lerValor,
  preencherExemplo, proximoVencimento, MENSAGENS_COBRANCA, MENSAGENS_EXTRAS,
} from './onboardingDados'

describe('telaInicial', () => {
  it('recomeça na tela salva', () => {
    expect(telaInicial(0, null)).toBe(0)
    expect(telaInicial(3, null)).toBe(3)
  })
  it('deixa voltar a uma tela já liberada, nunca pular para a frente', () => {
    expect(telaInicial(3, '1')).toBe(1)
    expect(telaInicial(2, '5')).toBe(2)
    expect(telaInicial(2, 'abc')).toBe(2)
  })
  it('nunca sai de 0 a 6', () => {
    expect(telaInicial(99, null)).toBe(6)
    expect(telaInicial(-1, null)).toBe(0)
  })
})

describe('tela 1', () => {
  it('lê valores em reais', () => {
    expect(lerValor('150,00')).toBe(150)
    expect(lerValor('1.234,56')).toBe(1234.56)
    expect(lerValor('R$ 99,9')).toBe(99.9)
    expect(lerValor('150.5')).toBe(150.5)
  })
  it('valida o aluno', () => {
    expect(validarAluno({ nome: '', telefone: '11912345678', valor: '150' })).toMatch(/nome/)
    expect(validarAluno({ nome: 'Ana', telefone: '123', valor: '150' })).toMatch(/WhatsApp/)
    expect(validarAluno({ nome: 'Ana', telefone: '(11) 91234-5678', valor: '0' })).toMatch(/valor/)
    expect(validarAluno({ nome: 'Ana', telefone: '(11) 91234-5678', valor: '150,00' })).toBeNull()
  })
  it('vence no mês que vem, preso ao fim do mês curto', () => {
    expect(proximoVencimento(31, new Date(2027, 0, 15))).toBe('2027-02-28')
    expect(proximoVencimento(10, new Date(2026, 11, 16))).toBe('2027-01-10')
  })
})

describe('tela 2', () => {
  it('chave Pix é obrigatória e tem formato', () => {
    expect(validarChavePix('', 'cpf')).toMatch(/Informe/)
    expect(validarChavePix('abc', '')).toMatch(/tipo/)
    expect(validarChavePix('111.111.111-11', 'cpf')).toMatch(/CPF/)
    expect(validarChavePix('a@b', 'email')).toMatch(/E-mail/)
    expect(validarChavePix('ana@exemplo.com', 'email')).toBeNull()
    expect(validarChavePix('(11) 91234-5678', 'telefone')).toBeNull()
    expect(validarChavePix('123e4567-e89b-12d3-a456-426614174000', 'aleatoria')).toBeNull()
  })
  it('deduz o tipo de uma chave já salva', () => {
    expect(deduzirTipoChave('ana@exemplo.com')).toBe('email')
    expect(deduzirTipoChave('11912345678')).toBe('telefone')
    expect(deduzirTipoChave('12.345.678/0001-90')).toBe('cnpj')
  })
})

describe('tela 3', () => {
  it('4 de cobrança abertas e 6 recolhidas', () => {
    expect(MENSAGENS_COBRANCA).toHaveLength(4)
    expect(MENSAGENS_EXTRAS).toHaveLength(6)
  })
  it('preenche a prévia e tira o que sobrar', () => {
    const t = 'Oi {{nomeCliente}}, {{valorMensalidade}} às {{horarioAula}}\n🔑 Chave Pix: {{chavePix}}\n{{inexistente}}fim'
    expect(preencherExemplo(t, { nomeCliente: 'Ana', valorMensalidade: 'R$ 150,00', chavePix: 'x@y.com' }))
      .toBe('Oi Ana, R$ 150,00 às 18:00\n🔑 Chave Pix: x@y.com\nfim')
    expect(preencherExemplo(t, { nomeCliente: 'Ana', valorMensalidade: 'R$ 150,00', chavePix: '' }))
      .not.toMatch(/Chave Pix/)
  })
})
