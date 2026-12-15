import { useState, useRef, useMemo } from 'react'
import { Icon } from '@iconify/react'
import { supabase } from '../supabaseClient'
import { showToast } from '../Toast'
import Modal from '../design-system/components/Modal'
import Button from '../design-system/components/Button'
import Badge from '../design-system/components/Badge'
import NativeSelect from '../design-system/components/NativeSelect'
import { parseCSV, detectColumnMapping, validateRow } from '../utils/csvParser'

const FIELD_OPTIONS = [
  { value: '', label: 'Ignorar' },
  { value: 'nome', label: 'Nome' },
  { value: 'telefone', label: 'Telefone' },
  { value: 'cpf', label: 'CPF' },
  { value: 'plano', label: 'Plano' },
  { value: 'data_inicio', label: 'Data de Início' },
  { value: 'data_vencimento', label: 'Data de Vencimento' }
]

export default function CsvImportModal({
  isOpen,
  onClose,
  onImportComplete,
  userId,
  existingClients = [],
  planos = [],
  limiteClientes = 50,
  clientesAtivos = 0
}) {
  const [step, setStep] = useState(1)
  const [fileName, setFileName] = useState('')
  const [headers, setHeaders] = useState([])
  const [rows, setRows] = useState([])
  const [columnMapping, setColumnMapping] = useState({})
  const [validationResults, setValidationResults] = useState({ valid: [], invalid: [] })
  const [importResults, setImportResults] = useState({ imported: 0, skipped: 0 })
  const [importing, setImporting] = useState(false)
  const [importProgress, setImportProgress] = useState(0)
  const [dragActive, setDragActive] = useState(false)
  const fileInputRef = useRef(null)

  // Set de telefones existentes para checagem de duplicatas
  const existingPhones = useMemo(() => {
    const set = new Set()
    existingClients.forEach(c => {
      // Só adultos: número que só aparece em ficha de menor (telefone do responsável)
      // não faz o pai/mãe da planilha virar "irmão" do próprio filho
      if (c.telefone && !c.responsavel_telefone?.trim()) set.add(c.telefone.replace(/\D/g, ''))
    })
    return set
  }, [existingClients])

  const baixarPlanilhaExemplo = () => {
    const linhas = [
      'Nome;Telefone;CPF;Plano;Data_Inicio;Data_Vencimento',
      'Maria Silva;(11) 99876-5432;529.982.247-25;Mensal;01/01/2025;05/02/2025',
      'João Santos;(21) 98765-4321;361.440.190-04;Trimestral;15/12/2024;15/01/2025',
      'Ana Oliveira;(62) 91234-5678;;Mensal;;10/02/2025',
      'Carlos Souza;11987654321;;;'
    ]
    const conteudo = '\uFEFF' + linhas.join('\r\n')
    const blob = new Blob([conteudo], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'modelo-importacao-alunos.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  const resetState = () => {
    setStep(1)
    setFileName('')
    setHeaders([])
    setRows([])
    setColumnMapping({})
    setValidationResults({ valid: [], invalid: [] })
    setImportResults({ imported: 0, skipped: 0 })
    setImporting(false)
    setImportProgress(0)
    setDragActive(false)
  }

  const handleClose = () => {
    resetState()
    onClose()
  }

  const processFile = (file) => {
    if (!file) return

    const validTypes = ['text/csv', 'text/plain', 'application/vnd.ms-excel']
    const validExtensions = ['.csv', '.txt']
    const hasValidExtension = validExtensions.some(ext => file.name.toLowerCase().endsWith(ext))

    if (!validTypes.includes(file.type) && !hasValidExtension) {
      showToast('Formato não suportado. Use arquivos .csv ou .txt', 'error')
      return
    }

    setFileName(file.name)

    const reader = new FileReader()
    reader.onload = (e) => {
      const text = e.target.result
      const { headers: h, rows: r } = parseCSV(text)

      if (h.length === 0 || r.length === 0) {
        showToast('Arquivo vazio ou formato inválido', 'error')
        return
      }

      setHeaders(h)
      setRows(r)

      // Auto-detectar mapeamento
      const autoMapping = detectColumnMapping(h)
      setColumnMapping(autoMapping)
      setStep(2)
    }
    reader.readAsText(file, 'UTF-8')
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setDragActive(false)
    const file = e.dataTransfer.files[0]
    processFile(file)
  }

  const handleFileInput = (e) => {
    const file = e.target.files[0]
    processFile(file)
  }

  const handleMappingChange = (field, columnIndex) => {
    setColumnMapping(prev => {
      const newMapping = { ...prev }
      // Remove mapeamento anterior desta coluna
      Object.keys(newMapping).forEach(key => {
        if (newMapping[key] === columnIndex) delete newMapping[key]
      })
      // Adiciona novo mapeamento
      if (field) newMapping[field] = columnIndex
      return newMapping
    })
  }

  const runValidation = () => {
    // Mapa: telefone → nome do primeiro aluno com esse número (para detectar irmãos)
    const phoneFirstName = new Map()
    const valid = []
    const invalid = []

    rows.forEach((row, index) => {
      const result = validateRow(row, columnMapping, existingPhones, planos)

      if (result.valid && result.data.telefone) {
        const phone = result.data.telefone
        const isPhoneDuplicateInCSV = phoneFirstName.has(phone)
        const isPhoneInDB = existingPhones.has(phone)

        if (isPhoneDuplicateInCSV || isPhoneInDB) {
          // Irmão detectado — preencher responsável automaticamente
          const responsavelNome = isPhoneDuplicateInCSV
            ? phoneFirstName.get(phone)
            : existingClients.find(c => c.telefone?.replace(/\D/g, '') === phone)?.nome || 'Responsável'
          result.data.responsavel_nome = responsavelNome
          result.data.responsavel_telefone = phone
        }

        if (!phoneFirstName.has(phone)) {
          phoneFirstName.set(phone, result.data.nome)
        }
      }

      if (result.valid) {
        valid.push({ rowIndex: index + 2, ...result })
      } else {
        invalid.push({ rowIndex: index + 2, ...result })
      }
    })

    setValidationResults({ valid, invalid })
    setStep(3)
  }

  const runImport = async () => {
    setImporting(true)
    setImportProgress(0)

    // limiteClientes null = plano ainda não carregou; não trunca a importação por engano
    const availableSlots = limiteClientes == null ? Infinity : limiteClientes - clientesAtivos
    const toImport = availableSlots === Infinity
      ? validationResults.valid
      : validationResults.valid.slice(0, availableSlots)
    let imported = 0
    const batchSize = 50

    for (let i = 0; i < toImport.length; i += batchSize) {
      const batchItems = toImport.slice(i, i + batchSize)
      const batch = batchItems.map(item => ({
        user_id: userId,
        nome: item.data.nome,
        telefone: item.data.telefone,
        cpf: item.data.cpf || null,
        plano_id: item.data.plano_id || null,
        // Se tem plano + data_vencimento, ativa assinatura automaticamente
        assinatura_ativa: !!(item.data.plano_id && item.data.data_vencimento),
        valor_devido: 0,
        data_vencimento: item.data.data_vencimento || new Date().toISOString().split('T')[0],
        status: 'pendente',
        portal_token: crypto.randomUUID().replace(/-/g, ''),
        // Irmãos: preencher responsável automaticamente
        responsavel_nome: item.data.responsavel_nome || null,
        responsavel_telefone: item.data.responsavel_telefone || null
      }))

      const { data, error } = await supabase
        .from('devedores')
        .insert(batch)
        .select('id')

      if (!error && data) {
        // Criar mensalidades para clientes com assinatura ativa
        const mensalidadesParaCriar = []
        data.forEach((devedor, index) => {
          const itemOriginal = batchItems[index]
          if (itemOriginal.data.plano_id && itemOriginal.data.data_vencimento) {
            mensalidadesParaCriar.push({
              user_id: userId,
              devedor_id: devedor.id,
              valor: parseFloat(itemOriginal.data.plano_valor) || 0,
              data_vencimento: itemOriginal.data.data_vencimento,
              status: 'pendente',
              is_mensalidade: true,
              numero_mensalidade: 1
            })
          }
        })

        if (mensalidadesParaCriar.length > 0) {
          await supabase.from('mensalidades').insert(mensalidadesParaCriar)
        }

        imported += data.length
      }

      setImportProgress(Math.round(((i + batchSize) / toImport.length) * 100))
    }

    const skipped = validationResults.valid.length - imported + validationResults.invalid.length
    setImportResults({ imported, skipped })
    setImporting(false)
    setImportProgress(100)
    setStep(4)
  }

  if (!isOpen) return null

  const mappingReverse = {}
  Object.entries(columnMapping).forEach(([field, colIdx]) => {
    mappingReverse[colIdx] = field
  })

  const hasRequiredMapping = columnMapping.nome !== undefined && columnMapping.telefone !== undefined
  const availableSlots = limiteClientes == null ? Infinity : limiteClientes - clientesAtivos
  const wouldExceedLimit = validationResults.valid.length > availableSlots

  const ETAPAS = ['Enviar arquivo', 'Conferir colunas', 'Validar dados', 'Resultado']
  const caixaAviso = (fundo, borda) => ({
    padding: '14px', backgroundColor: fundo, borderRadius: 'var(--radius-lg)', border: `1px solid ${borda}`
  })
  const celula = { padding: '8px 12px', textAlign: 'left', borderBottom: '1px solid var(--neutral-100)' }

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => { if (!importing) handleClose() }}
      title="Importar alunos"
      subtitle={`Passo ${step} de 4 · ${ETAPAS[step - 1]}`}
      size="md"
      closeOnBackdrop={!importing}
      closeOnEsc={!importing}
    >
      <Modal.Body>
        {/* Progresso das etapas */}
        <div role="progressbar" aria-valuemin={1} aria-valuemax={4} aria-valuenow={step} aria-label="Etapas da importação"
          style={{ display: 'flex', gap: '4px', marginBottom: '20px' }}>
          {[1, 2, 3, 4].map(s => (
            <div key={s} style={{
              flex: 1, height: '4px', borderRadius: '2px',
              backgroundColor: s <= step ? 'var(--color-brand-fill)' : 'var(--neutral-200)',
              transition: 'background-color 0.3s'
            }} />
          ))}
        </div>

        {/* PASSO 1: Enviar arquivo */}
        {step === 1 && (
          <div>
            <div
              role="button"
              tabIndex={0}
              aria-label="Escolher arquivo CSV"
              onDragOver={(e) => { e.preventDefault(); setDragActive(true) }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click() } }}
              style={{
                border: `2px dashed ${dragActive ? 'var(--color-brand-fill)' : 'var(--neutral-300)'}`,
                borderRadius: 'var(--radius-xl)',
                padding: '40px 20px',
                textAlign: 'center',
                cursor: 'pointer',
                backgroundColor: dragActive ? 'var(--mensalli-green-50)' : 'var(--neutral-50)',
                transition: 'all 0.2s'
              }}
            >
              <Icon icon="ph:file-csv" width="48" style={{ color: 'var(--color-text-muted)', marginBottom: '12px' }} />
              <p style={{ margin: '0 0 8px', fontSize: '15px', fontWeight: '600', color: 'var(--color-text-primary)' }}>
                Arraste seu arquivo CSV aqui
              </p>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-muted)' }}>
                ou toque para escolher (.csv, .txt)
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.txt"
                onChange={handleFileInput}
                style={{ display: 'none' }}
              />
            </div>

            <div style={{ ...caixaAviso('var(--neutral-50)', 'var(--neutral-200)'), marginTop: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
                <p style={{ margin: 0, fontSize: '13px', fontWeight: '600', color: 'var(--color-text-primary)' }}>
                  Formato esperado do CSV:
                </p>
                <Button variant="outline" size="sm" icon="iconoir:import"
                  onClick={(e) => { e.stopPropagation(); baixarPlanilhaExemplo() }}>
                  Baixar modelo
                </Button>
              </div>
              <code style={{ display: 'block', fontSize: '12px', color: 'var(--color-text-secondary)', lineHeight: '1.6', overflowWrap: 'anywhere' }}>
                Nome;Telefone;CPF;Plano;Data_Inicio;Data_Vencimento<br />
                João Silva;(62) 99999-9999;123.456.789-00;Mensal;01/01/2025;05/02/2025
              </code>
            </div>

            {/* Ativação automática de assinatura */}
            <div style={{ ...caixaAviso('var(--info-50)', 'var(--info-100)'), marginTop: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                <Icon icon="mdi:information-outline" width="18" style={{ color: 'var(--info-700)', flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <p style={{ margin: '0 0 6px', fontSize: '13px', fontWeight: '600', color: 'var(--info-700)' }}>
                    Ativação automática de assinatura
                  </p>
                  <p style={{ margin: 0, fontSize: '13px', color: 'var(--color-text-secondary)', lineHeight: '1.5' }}>
                    Se o aluno tiver <strong>Plano</strong> e <strong>Data de Vencimento</strong> preenchidos,
                    a assinatura será ativada automaticamente e a primeira mensalidade será criada.
                    Alunos sem esses dados serão importados com assinatura inativa.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* PASSO 2: Conferir colunas */}
        {step === 2 && (
          <div>
            <p style={{ margin: '0 0 12px', fontSize: '13px', color: 'var(--color-text-secondary)' }}>
              <strong>{rows.length}</strong> linhas encontradas em <strong>{fileName}</strong>. Diga o que é cada coluna:
            </p>

            {/* Uma linha por coluna da planilha: cabe no celular mesmo com muitas colunas */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
              {headers.map((header, colIdx) => (
                <div key={colIdx} style={{
                  display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '10px', alignItems: 'center'
                }}>
                  <span style={{
                    fontSize: '13px', fontWeight: '600', color: 'var(--color-text-primary)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                  }} title={header}>
                    {header}
                  </span>
                  <NativeSelect
                    size="sm"
                    aria-label={`O que é a coluna ${header}`}
                    value={mappingReverse[colIdx] || ''}
                    onChange={(e) => handleMappingChange(e.target.value, colIdx)}
                    options={FIELD_OPTIONS}
                  />
                </div>
              ))}
            </div>

            {/* Prévia das 5 primeiras linhas */}
            <div style={{ overflowX: 'auto', borderRadius: 'var(--radius-lg)', border: '1px solid var(--neutral-200)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                <thead>
                  <tr>
                    <th style={{ ...celula, backgroundColor: 'var(--neutral-50)', color: 'var(--color-text-muted)', fontWeight: '600', borderBottom: '1px solid var(--neutral-200)' }}>#</th>
                    {headers.map((h, i) => (
                      <th key={i} style={{
                        ...celula, backgroundColor: 'var(--neutral-50)', fontWeight: '600', whiteSpace: 'nowrap',
                        borderBottom: '1px solid var(--neutral-200)',
                        color: mappingReverse[i] ? 'var(--color-brand-dark)' : 'var(--color-text-muted)'
                      }}>
                        {mappingReverse[i] ? `${h} → ${FIELD_OPTIONS.find(o => o.value === mappingReverse[i])?.label}` : h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 5).map((row, rIdx) => (
                    <tr key={rIdx}>
                      <td style={{ ...celula, color: 'var(--color-text-muted)' }}>{rIdx + 2}</td>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} style={{ ...celula, color: 'var(--color-text-primary)', whiteSpace: 'nowrap' }}>
                          {cell || <span style={{ color: 'var(--neutral-300)' }}>-</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 5 && (
              <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--color-text-muted)', textAlign: 'center' }}>
                ...e mais {rows.length - 5} linhas
              </p>
            )}
            {!hasRequiredMapping && (
              <p style={{ margin: '12px 0 0', fontSize: '12px', color: 'var(--color-text-muted)' }}>
                Escolha pelo menos as colunas de <strong>Nome</strong> e <strong>Telefone</strong> para continuar.
              </p>
            )}
          </div>
        )}

        {/* PASSO 3: Validar dados */}
        {step === 3 && (
          <div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px', marginBottom: '20px' }}>
              <div style={{ ...caixaAviso('var(--mensalli-green-50)', 'var(--mensalli-green-100)'), textAlign: 'center' }}>
                <div style={{ fontSize: '28px', fontWeight: '700', color: 'var(--color-brand-fill)' }}>
                  {validationResults.valid.length}
                </div>
                <div style={{ fontSize: '13px', color: 'var(--color-brand-dark)' }}>Prontos</div>
              </div>
              <div style={{
                ...caixaAviso(
                  validationResults.invalid.length > 0 ? 'var(--danger-50)' : 'var(--neutral-50)',
                  validationResults.invalid.length > 0 ? 'var(--danger-100)' : 'var(--neutral-200)'
                ),
                textAlign: 'center'
              }}>
                <div style={{ fontSize: '28px', fontWeight: '700', color: validationResults.invalid.length > 0 ? 'var(--danger-700)' : 'var(--color-text-muted)' }}>
                  {validationResults.invalid.length}
                </div>
                <div style={{ fontSize: '13px', color: validationResults.invalid.length > 0 ? 'var(--danger-700)' : 'var(--color-text-muted)' }}>Com erros</div>
              </div>
            </div>

            {/* Limite do plano */}
            {wouldExceedLimit && (
              <div role="alert" style={{
                ...caixaAviso('var(--warning-50)', 'var(--warning-100)'),
                marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px'
              }}>
                <Icon icon="mdi:alert-outline" width="20" style={{ color: 'var(--warning-700)', flexShrink: 0 }} />
                <span style={{ fontSize: '13px', color: 'var(--warning-700)' }}>
                  Seu plano permite {limiteClientes} alunos. Você tem {clientesAtivos} ativos.
                  Apenas <strong>{availableSlots}</strong> de {validationResults.valid.length} serão importados.
                </span>
              </div>
            )}

            {/* Erros por linha */}
            {validationResults.invalid.length > 0 && (
              <div>
                <p style={{ margin: '0 0 8px', fontSize: '13px', fontWeight: '600', color: 'var(--color-text-primary)' }}>
                  Erros encontrados:
                </p>
                <div style={{
                  maxHeight: '200px', overflowY: 'auto', borderRadius: 'var(--radius-lg)',
                  border: '1px solid var(--neutral-200)'
                }}>
                  {validationResults.invalid.map((item, i) => (
                    <div key={i} style={{
                      padding: '10px 14px', borderBottom: '1px solid var(--neutral-100)',
                      display: 'flex', gap: '10px', alignItems: 'flex-start', fontSize: '12px'
                    }}>
                      <Badge variant="danger" size="sm">Linha {item.rowIndex}</Badge>
                      <span style={{ color: 'var(--color-text-secondary)' }}>
                        {item.data.nome || '(sem nome)'} — {item.errors.join(', ')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* PASSO 4: Resultado */}
        {step === 4 && !importing && (
          <div role="status" style={{ textAlign: 'center', padding: '12px 0' }}>
            <div style={{
              width: '64px', height: '64px', borderRadius: '50%',
              backgroundColor: 'var(--mensalli-green-50)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              margin: '0 auto 16px'
            }}>
              <Icon icon="mdi:check-bold" width="32" style={{ color: 'var(--color-brand-fill)' }} />
            </div>
            <h3 style={{ margin: '0 0 8px', fontSize: '20px', fontWeight: '700', color: 'var(--color-text-primary)' }}>
              Importação concluída
            </h3>
            <p style={{ margin: 0, fontSize: '14px', color: 'var(--color-text-secondary)' }}>
              <strong style={{ color: 'var(--color-brand-fill)' }}>{importResults.imported}</strong> alunos importados
              {importResults.skipped > 0 && (
                <span> · <strong style={{ color: 'var(--warning-700)' }}>{importResults.skipped}</strong> não importados</span>
              )}
            </p>
          </div>
        )}

        {/* Importando */}
        {importing && (
          <div role="status" style={{ textAlign: 'center', padding: '32px 0' }}>
            <p style={{ margin: '0 0 16px', fontSize: '15px', fontWeight: '600', color: 'var(--color-text-primary)' }}>
              Importando alunos...
            </p>
            <div style={{
              width: '100%', height: '8px', backgroundColor: 'var(--neutral-200)',
              borderRadius: '4px', overflow: 'hidden'
            }}>
              <div style={{
                width: `${importProgress}%`, height: '100%',
                backgroundColor: 'var(--color-brand-fill)',
                borderRadius: '4px', transition: 'width 0.3s'
              }} />
            </div>
            <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--color-text-muted)' }}>
              {importProgress}%
            </p>
          </div>
        )}
      </Modal.Body>

      {step === 2 && (
        <Modal.Footer align="end">
          <Button variant="outline" onClick={() => { setStep(1); setRows([]); setHeaders([]) }}>
            Voltar
          </Button>
          <Button variant="primary" onClick={runValidation} disabled={!hasRequiredMapping}>
            Validar dados
          </Button>
        </Modal.Footer>
      )}
      {step === 3 && (
        <Modal.Footer align="end">
          <Button variant="outline" onClick={() => setStep(2)}>Voltar</Button>
          <Button variant="primary" icon="iconoir:import" onClick={runImport} disabled={validationResults.valid.length === 0}>
            Importar {Math.min(validationResults.valid.length, availableSlots)} alunos
          </Button>
        </Modal.Footer>
      )}
      {step === 4 && !importing && (
        <Modal.Footer align="end">
          <Button
            variant="primary"
            onClick={() => {
              onImportComplete(importResults.imported)
              handleClose()
            }}
          >
            Concluir
          </Button>
        </Modal.Footer>
      )}
    </Modal>
  )
}
