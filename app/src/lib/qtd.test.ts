// Testes da leitura ESTRITA de quantidade (entrega emergencial da Fase 1).
// O caso que motivou: "4.800" digitado querendo 4,8 kg virou 4.800 kg de Cream Cheese no Djalma.

import { describe, it, expect } from 'vitest'
import { analisarQtd, fmtQtdUn, msgAmbiguo, leitorQtd, QTD_ESTRITA, parseQtdEstrito, fmtQtdSemMilhar, msgQtdProblema, NUM_ESTRITO, msgNumProblema, fmtNumSemMilhar, lerNumEstrito } from './qtd'

describe('analisarQtd — formato ambíguo nunca é interpretado em silêncio', () => {
  it('um ponto + 3 dígitos, sem vírgula = AMBÍGUO (os dois sentidos possíveis)', () => {
    expect(analisarQtd('4.800')).toEqual({ status: 'ambiguo', valor: null, leituras: [4800, 4.8] })
    expect(analisarQtd('8.100')).toEqual({ status: 'ambiguo', valor: null, leituras: [8100, 8.1] })
    expect(analisarQtd('1.550')).toEqual({ status: 'ambiguo', valor: null, leituras: [1550, 1.55] })
    expect(analisarQtd('0.500')).toEqual({ status: 'ambiguo', valor: null, leituras: [500, 0.5] })
  })
  it('formas sem ambiguidade são aceitas no padrão brasileiro', () => {
    expect(analisarQtd('4800')).toEqual({ status: 'ok', valor: 4800 })
    expect(analisarQtd('4,8')).toEqual({ status: 'ok', valor: 4.8 })
    expect(analisarQtd('4,800')).toEqual({ status: 'ok', valor: 4.8 })
    expect(analisarQtd('1.550,5')).toEqual({ status: 'ok', valor: 1550.5 })
    expect(analisarQtd('12.300.000')).toEqual({ status: 'ok', valor: 12300000 })   // 2 grupos: só pode ser milhar
    expect(analisarQtd('1.5')).toEqual({ status: 'ok', valor: 1.5 })               // ponto sem 3 dígitos: decimal
    expect(analisarQtd(' 0,250 ')).toEqual({ status: 'ok', valor: 0.25 })
    expect(analisarQtd(500)).toEqual({ status: 'ok', valor: 500 })
  })
  it('vazio e lixo', () => {
    expect(analisarQtd('')).toEqual({ status: 'vazio', valor: null })
    expect(analisarQtd(null)).toEqual({ status: 'vazio', valor: null })
    expect(analisarQtd('abc')).toEqual({ status: 'invalido', valor: null })
    expect(analisarQtd('1,2,3')).toEqual({ status: 'invalido', valor: null })
  })
})

describe('exibição normalizada com unidade', () => {
  it('fmtQtdUn', () => {
    expect(fmtQtdUn(4800, 'kg')).toBe('4.800 kg')
    expect(fmtQtdUn(4.8, 'kg')).toBe('4,8 kg')
    expect(fmtQtdUn(0.125, 'L')).toBe('0,125 L')
    expect(fmtQtdUn(12)).toBe('12')
  })
  it('msgAmbiguo orienta as duas formas de digitar', () => {
    expect(msgAmbiguo('4.800', 'kg')).toBe('"4.800" pode ser 4.800 kg ou 4,8 kg. Digite 4800 (sem ponto) ou 4,8 (com vírgula).')
    expect(msgAmbiguo('4800', 'kg')).toBe('')
  })
})

describe('leitorQtd (inventário)', () => {
  it('estrito: ambíguo/inválido = null; formata sem milhar (nunca gera "4.800")', () => {
    const L = leitorQtd(true)
    expect(L.parse('4.800')).toBeNull()
    expect(L.parse('abc')).toBeNull()
    expect(L.parse('4800')).toBe(4800)
    expect(L.parse('4,8')).toBe(4.8)
    expect(L.parse('1.550,5')).toBe(1550.5)
    expect(L.fmt(4800)).toBe('4800')
    expect(L.fmt(4.8)).toBe('4,8')
    expect(L.parse(L.fmt(12345.678))).toBe(12345.678)   // ida e volta
  })
  it('desligado: comportamento antigo (padrão BR, "4.800" = 4800)', () => {
    const L = leitorQtd(false)
    expect(L.parse('4.800')).toBe(4800)
    expect(L.fmt(4800)).toBe('4.800')
  })
})

describe('milhar mal formado', () => {
  it('"1.55,5" é inválido; "1.550,5" vale 1550,5; "12.300.000,25" ok', () => {
    expect(analisarQtd('1.55,5').status).toBe('invalido')
    expect(analisarQtd('1.5500,5').status).toBe('invalido')
    expect(analisarQtd('1.550,5')).toEqual({ status: 'ok', valor: 1550.5 })
    expect(analisarQtd('12.300.000,25')).toEqual({ status: 'ok', valor: 12300000.25 })
    expect(analisarQtd('4,8')).toEqual({ status: 'ok', valor: 4.8 })
  })
})

// 09/12: leitura estrita das QUANTIDADES vale para TODOS os clientes/lojas (independe da regra do piloto).
describe('separação: número estrito para todos', () => {
  it('QTD_ESTRITA está ligada (não depende da validação do tenant)', () => {
    expect(QTD_ESTRITA).toBe(true)
  })
  it('campo vazio nunca vira zero', () => {
    expect(parseQtdEstrito('')).toBeNull()
    expect(parseQtdEstrito('   ')).toBeNull()
    expect(parseQtdEstrito(null)).toBeNull()
    expect(msgQtdProblema('')).toBeNull()
  })
  it('ambíguo e inválido bloqueiam com mensagem; válido passa', () => {
    expect(parseQtdEstrito('4.800')).toBeNull()
    expect(msgQtdProblema('4.800', 'kg')).toMatch(/ambígua/)
    expect(msgQtdProblema('1.55,5', 'kg')).toMatch(/não é um número válido/)
    expect(msgQtdProblema('4,8', 'kg')).toBeNull()
    expect(parseQtdEstrito('0,5')).toBe(0.5)
    expect(parseQtdEstrito('1.550,5')).toBe(1550.5)
  })
  it('ao editar, o número aparece sem milhar (nunca reabre como "4.800")', () => {
    expect(fmtQtdSemMilhar(4800)).toBe('4800')
    expect(parseQtdEstrito(fmtQtdSemMilhar(4800))).toBe(4800)
    expect(parseQtdEstrito(fmtQtdSemMilhar(1550.5))).toBe(1550.5)
  })
})

// 09/12 — 2ª entrega: preços, custos, fichas, porcionamento e conversões também são estritos.
describe('2ª entrega: números estritos além da quantidade', () => {
  it('NUM_ESTRITO está ligada para todos', () => {
    expect(NUM_ESTRITO).toBe(true)
  })
  it('mensagem diz O QUE é o número (preço/custo não vira "Quantidade")', () => {
    expect(msgNumProblema('4.800', null, 'Preço')).toBe('Preço ambíguo: "4.800" pode ser 4.800 ou 4,8. Digite 4800 (sem ponto) ou 4,8 (com vírgula).')
    expect(msgNumProblema('1.550', null, 'Custo')).toMatch(/^Custo ambíguo: /)
    expect(msgNumProblema('0.500', 'kg', 'Peso bruto')).toMatch(/^Peso bruto ambíguo: .*500 kg ou 0,5 kg/)
    expect(msgNumProblema('8.100', null, 'Taxa iFood (%)')).toMatch(/^Taxa iFood \(%\) ambígua: /)
    expect(msgNumProblema('1.55,5', null, 'Preço')).toMatch(/^Preço: "1.55,5" não é um número válido/)
    expect(msgNumProblema('49,90', null, 'Preço')).toBeNull()
    expect(msgNumProblema('', null, 'Preço')).toBeNull()
  })
  it('sem rótulo continua igual ao texto de quantidade (compatível)', () => {
    expect(msgNumProblema('4.800', 'kg')).toBe(msgQtdProblema('4.800', 'kg'))
    expect(msgQtdProblema('4.800', 'kg')).toMatch(/^Quantidade ambígua: /)
  })
  it('lerNumEstrito: valor ou problema explicado; vazio não é zero', () => {
    expect(lerNumEstrito('12,345678', 'Custo')).toEqual({ valor: 12.345678, problema: null })
    expect(lerNumEstrito('1.550,5', 'Preço')).toEqual({ valor: 1550.5, problema: null })
    expect(lerNumEstrito('', 'Preço')).toEqual({ valor: null, problema: null })
    expect(lerNumEstrito('12.500', 'Preço').valor).toBeNull()
    expect(lerNumEstrito('12.500', 'Preço').problema).toMatch(/^Preço ambíguo/)
    expect(lerNumEstrito('abc', 'Tempo', 'min').problema).toMatch(/não é um número válido \(min\)/)
  })
  it('ao focar, o campo respeita a precisão (custo com 6 casas não é truncado) e não usa milhar', () => {
    expect(fmtNumSemMilhar(12.345678, 6)).toBe('12,345678')
    expect(parseQtdEstrito(fmtNumSemMilhar(12.345678, 6))).toBe(12.345678)
    expect(fmtNumSemMilhar(1234.5678, 6)).toBe('1234,5678')
    expect(fmtNumSemMilhar(49.9, 2, 2)).toBe('49,90')
    expect(fmtNumSemMilhar(1500, 2, 2)).toBe('1500,00')
    expect(parseQtdEstrito(fmtNumSemMilhar(1500, 2, 2))).toBe(1500)
    expect(fmtNumSemMilhar(12.345678)).toBe('12,346')   // padrão = 3 casas (igual fmtQtdSemMilhar)
    expect(fmtQtdSemMilhar(12.345678)).toBe('12,346')
    expect(fmtNumSemMilhar(null)).toBe('')
  })
})

describe('regra única em todos os módulos (aprovada 09/12): DRE/orçamento usa a mesma leitura', () => {
  it('"12.50" = 12,5 (antes a DRE apagava os pontos e gravava 1250)', () => {
    expect(lerNumEstrito('12.50', 'Orçamento')).toEqual({ valor: 12.5, problema: null })
  })
  it('"1.00" = 1 em qualquer módulo', () => {
    expect(lerNumEstrito('1.00', 'Orçamento').valor).toBe(1)
    expect(analisarQtd('1.00')).toEqual({ status: 'ok', valor: 1 })
  })
  it('formato que a própria DRE exibe ("35.301,00") volta igual', () => {
    expect(lerNumEstrito('35.301,00', 'Orçamento').valor).toBe(35301)
    expect(lerNumEstrito('1.234.567,89', 'Orçamento').valor).toBe(1234567.89)
  })
  it('ambíguo continua bloqueado ("1.000" não grava, explica)', () => {
    const r = lerNumEstrito('1.000', 'Orçamento')
    expect(r.valor).toBeNull()
    expect(r.problema).toMatch(/^Orçamento ambíguo/)
  })
  it('vazio é vazio (nem 0, nem erro) — a tela decide se é obrigatório', () => {
    expect(lerNumEstrito('', 'Rendimento (%)')).toEqual({ valor: null, problema: null })
    expect(lerNumEstrito('0', 'Rendimento (%)')).toEqual({ valor: 0, problema: null })
  })
})
