// Gera um .xlsx de verdade, sem biblioteca: um ZIP (sem compressão) com o XML
// mínimo que o Excel, o Google Planilhas e o LibreOffice abrem.
//
// Por que não CSV: o CSV não guarda a largura das colunas. O Excel abria tudo na
// largura padrão e a data virava "########" em telas com escala maior.
//
// Entrada: array de objetos (as chaves do primeiro viram o cabeçalho), no mesmo
// formato que as exportações já montavam para o CSV. Conversões automáticas:
//   'R$ 80,00'   → número com formato de moeda (soma e ordena no Excel)
//   '03/09/2026' → data de verdade (ordena por data)
//   número       → número
//   resto        → texto (telefone e CPF continuam texto, sem perder zero)

const TABELA_CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

const crc32 = (bytes) => {
  let c = 0xFFFFFFFF
  for (let i = 0; i < bytes.length; i++) c = TABELA_CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

// ZIP "store" (sem compressão): suficiente para o XLSX e sem dependência
const montarZip = (arquivos) => {
  const enc = new TextEncoder()
  const partes = []
  const central = []
  let offset = 0

  for (const { nome, conteudo } of arquivos) {
    const nomeBytes = enc.encode(nome)
    const dados = enc.encode(conteudo)
    const crc = crc32(dados)

    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)          // versão
    local.setUint16(6, 0x0800, true)      // nomes em UTF-8
    local.setUint16(8, 0, true)           // sem compressão
    local.setUint32(14, crc, true)
    local.setUint32(18, dados.length, true)
    local.setUint32(22, dados.length, true)
    local.setUint16(26, nomeBytes.length, true)
    partes.push(new Uint8Array(local.buffer), nomeBytes, dados)

    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true)
    cen.setUint16(4, 20, true)
    cen.setUint16(6, 20, true)
    cen.setUint16(8, 0x0800, true)
    cen.setUint16(10, 0, true)
    cen.setUint32(16, crc, true)
    cen.setUint32(20, dados.length, true)
    cen.setUint32(24, dados.length, true)
    cen.setUint16(28, nomeBytes.length, true)
    cen.setUint32(42, offset, true)
    central.push(new Uint8Array(cen.buffer), nomeBytes)

    offset += 30 + nomeBytes.length + dados.length
  }

  const tamCentral = central.reduce((s, p) => s + p.length, 0)
  const fim = new DataView(new ArrayBuffer(22))
  fim.setUint32(0, 0x06054b50, true)
  fim.setUint16(8, arquivos.length, true)
  fim.setUint16(10, arquivos.length, true)
  fim.setUint32(12, tamCentral, true)
  fim.setUint32(16, offset, true)

  return new Blob([...partes, ...central, new Uint8Array(fim.buffer)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  })
}

const escaparXml = (s) => String(s)
  // caracteres de controle quebram o XML (o Excel recusa o arquivo)
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const letraColuna = (i) => {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

const RE_MOEDA = /^R\$\s?(-?[\d.]*\d,\d{2})$/
const RE_DATA = /^(\d{2})\/(\d{2})\/(\d{4})$/

// Estilos (índices do cellXfs em styles.xml): 0 texto, 1 cabeçalho, 2 data, 3 moeda
const ESTILO = { texto: 0, cabecalho: 1, data: 2, moeda: 3 }

const celula = (ref, valor) => {
  if (valor === null || valor === undefined || valor === '') return ''
  if (typeof valor === 'number' && Number.isFinite(valor)) {
    return `<c r="${ref}"><v>${valor}</v></c>`
  }
  const texto = String(valor)
  const moeda = texto.match(RE_MOEDA)
  if (moeda) {
    const num = parseFloat(moeda[1].replace(/\./g, '').replace(',', '.'))
    return `<c r="${ref}" s="${ESTILO.moeda}"><v>${num}</v></c>`
  }
  const data = texto.match(RE_DATA)
  if (data) {
    const [, d, m, a] = data.map(Number)
    const serial = (Date.UTC(a, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000
    if (Number.isFinite(serial) && serial > 0) {
      return `<c r="${ref}" s="${ESTILO.data}"><v>${serial}</v></c>`
    }
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escaparXml(texto)}</t></is></c>`
}

// Largura pelo maior texto da coluna (cabeçalho incluso), entre 12 e 50.
// Folga de 3 porque data/moeda formatada ocupa um pouco mais que o texto
// (sem folga, é justamente aí que o Excel mostra "########")
const larguras = (headers, data) => headers.map((h) => {
  let max = String(h).length
  for (const row of data) {
    const v = row[h]
    if (v !== null && v !== undefined) max = Math.max(max, String(v).length)
  }
  return Math.min(Math.max(max + 3, 12), 50)
})

export const gerarXlsx = (data, nomeAba = 'Planilha') => {
  const headers = Object.keys(data[0])
  const cols = larguras(headers, data)
  const ultima = letraColuna(headers.length - 1)

  const linhaCabecalho = `<row r="1">${headers.map((h, i) =>
    `<c r="${letraColuna(i)}1" s="${ESTILO.cabecalho}" t="inlineStr"><is><t>${escaparXml(h)}</t></is></c>`
  ).join('')}</row>`

  const linhas = data.map((row, r) =>
    `<row r="${r + 2}">${headers.map((h, i) => celula(`${letraColuna(i)}${r + 2}`, row[h])).join('')}</row>`
  ).join('')

  const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    // cabeçalho congelado: rolando a lista, os títulos continuam à vista
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<cols>${cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${linhaCabecalho}${linhas}</sheetData>`
    + `<autoFilter ref="A1:${ultima}${data.length + 1}"/>`
    + '</worksheet>'

  const aba = escaparXml(nomeAba.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Planilha')

  const arquivos = [
    {
      nome: '[Content_Types].xml',
      conteudo: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + '</Types>'
    },
    {
      nome: '_rels/.rels',
      conteudo: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        + '</Relationships>'
    },
    {
      nome: 'xl/workbook.xml',
      conteudo: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + `<sheets><sheet name="${aba}" sheetId="1" r:id="rId1"/></sheets>`
        + '</workbook>'
    },
    {
      nome: 'xl/_rels/workbook.xml.rels',
      conteudo: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + '</Relationships>'
    },
    {
      nome: 'xl/styles.xml',
      conteudo: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + '<numFmts count="2">'
        + '<numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>'
        + '<numFmt numFmtId="165" formatCode="&quot;R$&quot; #,##0.00"/>'
        + '</numFmts>'
        + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
        + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
        + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        + '<cellXfs count="4">'
        + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
        + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        + '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        + '</cellXfs>'
        + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
        + '</styleSheet>'
    },
    { nome: 'xl/worksheets/sheet1.xml', conteudo: sheet }
  ]

  return montarZip(arquivos)
}
