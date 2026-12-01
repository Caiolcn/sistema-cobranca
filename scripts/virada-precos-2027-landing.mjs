// Virada de preços — landings e SEO (reajuste jan/2027)
//
// O preço COBRADO já muda sozinho em 01/01/2027 pelo banco
// (sql-precos-duas-tabelas.sql: virada_inicio). O que NÃO muda sozinho é o
// texto das páginas públicas (vitrine), do SEO e da mensagem de proposta dos
// leads. Este script faz essas trocas de uma vez, para o dono rodar em 01/01:
//
//   node scripts/virada-precos-2027-landing.mjs            → só mostra o que trocaria
//   node scripts/virada-precos-2027-landing.mjs --aplicar  → grava
//
// Depois: CI=false npx react-scripts build (conferir) e subir para a main.
// Rodar de novo é seguro: o que já foi trocado aparece como "já trocado".
//
// Tabela nova (vitrine): Starter 69,90 · Pro 129,90 · Premium 199,90.
// Landings mostram o valor redondo (R$69 / R$129 / R$199), como antes.
// Custo por mensagem: 69,90/200 ≈ 0,35 · 129,90/600 ≈ 0,22 · 199,90/3000 ≈ 0,07.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..')
const aplicar = process.argv.includes('--aplicar')

// [arquivo, texto antigo, texto novo] — troca exata, todas as ocorrências.
const TROCAS = [
  // Landing principal
  ['src/LandingPage.js', "preco: 49, perMsg: 'R$0,25 por mensagem'", "preco: 69, perMsg: 'R$0,35 por mensagem'"],
  ['src/LandingPage.js', "preco: 99, perMsg: 'R$0,17 por mensagem'", "preco: 129, perMsg: 'R$0,22 por mensagem'"],
  ['src/LandingPage.js', "preco: 149, perMsg: 'R$0,05 por mensagem'", "preco: 199, perMsg: 'R$0,07 por mensagem'"],
  // Landings de nicho
  ['src/pages/LandingEscolinha.js', "eyebrow: 'Escolinha começando', preco: 49,", "eyebrow: 'Escolinha começando', preco: 69,"],
  ['src/pages/LandingEscolinha.js', "eyebrow: 'Escolinhas em crescimento', preco: 99,", "eyebrow: 'Escolinhas em crescimento', preco: 129,"],
  ['src/pages/LandingEscolinha.js', "eyebrow: 'Gestão profissional', preco: 149,", "eyebrow: 'Gestão profissional', preco: 199,"],
  ['src/pages/LandingLuta.js', "preco: 49, perMsg: 'R$0,25 por mensagem'", "preco: 69, perMsg: 'R$0,35 por mensagem'"],
  ['src/pages/LandingLuta.js', "preco: 99, perMsg: 'R$0,17 por mensagem'", "preco: 129, perMsg: 'R$0,22 por mensagem'"],
  ['src/pages/LandingLuta.js', "preco: 149, perMsg: 'R$0,05 por mensagem'", "preco: 199, perMsg: 'R$0,07 por mensagem'"],
  ['src/pages/LandingNatacao.js', "preco:49,", "preco:69,"],
  ['src/pages/LandingNatacao.js', "preco:99,", "preco:129,"],
  ['src/pages/LandingNatacao.js', "preco:149,", "preco:199,"],
  ['src/pages/LandingPilates.js', "preco:49,", "preco:69,"],
  ['src/pages/LandingPilates.js', "preco:99,", "preco:129,"],
  ['src/pages/LandingPilates.js', "preco:149,", "preco:199,"],
  // Vitrine do app (VslComece e reserva da tela de assinatura)
  ['src/planosMensalli.js', 'preco: 49.90,', 'preco: 69.90,'],
  ['src/planosMensalli.js', 'preco: 99.90,', 'preco: 129.90,'],
  ['src/planosMensalli.js', 'preco: 149.90,', 'preco: 199.90,'],
  ['src/planosMensalli.js', "perMsg: 'R$0,25 por mensagem'", "perMsg: 'R$0,35 por mensagem'"],
  ['src/planosMensalli.js', "perMsg: 'R$0,17 por mensagem'", "perMsg: 'R$0,22 por mensagem'"],
  ['src/planosMensalli.js', "perMsg: 'R$0,05 por mensagem'", "perMsg: 'R$0,07 por mensagem'"],
  // SEO (dados estruturados do Google)
  ['public/index.html', '"name": "Starter", "price": "49.90"', '"name": "Starter", "price": "69.90"'],
  ['public/index.html', '"name": "Pro", "price": "99.90"', '"name": "Pro", "price": "129.90"'],
  ['public/index.html', '"name": "Premium", "price": "149.90"', '"name": "Premium", "price": "199.90"'],
  // Proposta automática dos leads (/admin)
  ['src/admin/leads/utils.js', "nome: 'Starter', preco: '49,90'", "nome: 'Starter', preco: '69,90'"],
  ['src/admin/leads/utils.js', "nome: 'Pro',     preco: '99,90'", "nome: 'Pro',     preco: '129,90'"],
  ['src/admin/leads/utils.js', "nome: 'Premium', preco: '149,90'", "nome: 'Premium', preco: '199,90'"],
]

const conteudos = new Map()
const ler = (arq) => {
  if (!conteudos.has(arq)) conteudos.set(arq, readFileSync(join(RAIZ, arq), 'utf8'))
  return conteudos.get(arq)
}

let problemas = 0
for (const [arq, de, para] of TROCAS) {
  const txt = ler(arq)
  const n = txt.split(de).length - 1
  if (n > 0) {
    conteudos.set(arq, txt.split(de).join(para))
    console.log(`troca   ${arq}: ${de}  →  ${para}${n > 1 ? `  (${n}x)` : ''}`)
  } else if (txt.includes(para)) {
    console.log(`já trocado  ${arq}: ${para}`)
  } else {
    problemas++
    console.log(`NÃO ACHEI  ${arq}: ${de}   ← o arquivo mudou; troque à mão`)
  }
}

if (aplicar) {
  for (const [arq, txt] of conteudos) writeFileSync(join(RAIZ, arq), txt, 'utf8')
  console.log(`\nGravado em ${conteudos.size} arquivo(s).${problemas ? ` ${problemas} trecho(s) não encontrado(s): veja acima.` : ''}`)
} else {
  console.log(`\nSimulação: nada foi gravado. Rode com --aplicar para gravar.${problemas ? ` ${problemas} trecho(s) não encontrado(s).` : ''}`)
}
