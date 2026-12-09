// Testes da leitura ESTRITA de quantidade (entrega emergencial da Fase 1).
// O caso que motivou: "4.800" digitado querendo 4,8 kg virou 4.800 kg de Cream Cheese no Djalma.

import { describe, it, expect } from 'vitest'
import { analisarQtd, fmtQtdUn, msgAmbiguo, leitorQtd, QTD_ESTRITA, parseQtdEstrito, fmtQtdSemMilhar, msgQtdProblema } from './qtd'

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
