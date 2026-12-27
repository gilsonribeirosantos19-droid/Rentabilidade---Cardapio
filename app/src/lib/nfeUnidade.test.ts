import { describe, it, expect } from 'vitest'
import { normUnid, ultimaPorVinculo, divergenciasUnidade, fatorInformadoValido } from './nfeUnidade'

describe('normUnid', () => {
  it('sinônimos e sufixos', () => {
    expect(normUnid('PT1')).toBe('PC'); expect(normUnid('pc')).toBe('PC'); expect(normUnid('PCT')).toBe('PC')
    expect(normUnid('UND7')).toBe('UN'); expect(normUnid('UN-AT')).toBe('UN'); expect(normUnid('CXA')).toBe('CX')
    expect(normUnid('KG')).toBe('KG'); expect(normUnid('')).toBe(''); expect(normUnid(null)).toBe('')
  })
})

describe('ultimaPorVinculo', () => {
  it('pega a mais recente e ignora a própria nota', () => {
    const h = ultimaPorVinculo([
      { vinculo_id: 'v', unidade_nfe: 'CX', fator: 20, quando: '2026-08-06', nfe_id: 'a' },
      { vinculo_id: 'v', unidade_nfe: 'PC', fator: 1, quando: '2026-12-22', nfe_id: 'b' },
      { vinculo_id: 'v', unidade_nfe: 'CX', fator: 1, quando: '2026-12-26', nfe_id: 'atual' },
    ], 'atual')
    expect(h.v).toMatchObject({ unidade: 'PC', fator: 1 })
  })
})

describe('divergenciasUnidade', () => {
  const hist = { v: { unidade: 'PC', fator: 1, quando: '2026-12-22' } }
  it('caixa onde sempre veio pacote → avisa', () => {
    const d = divergenciasUnidade([{ item_id: 'i', vinculo_id: 'v', unidade_nfe: 'CX', fator_vinculo: 1 }], hist)
    expect(d).toHaveLength(1); expect(d[0]).toMatchObject({ unidade_anterior: 'PC', fator_anterior: 1 })
  })
  it('mesma unidade (inclusive sinônimo) → não avisa', () => {
    expect(divergenciasUnidade([{ item_id: 'i', vinculo_id: 'v', unidade_nfe: 'PCT', fator_vinculo: 1 }], hist)).toHaveLength(0)
  })
  it('sem histórico ou sem unidade na nota → não avisa', () => {
    expect(divergenciasUnidade([{ item_id: 'i', vinculo_id: 'novo', unidade_nfe: 'CX', fator_vinculo: 1 }], hist)).toHaveLength(0)
    expect(divergenciasUnidade([{ item_id: 'i', vinculo_id: 'v', unidade_nfe: '', fator_vinculo: 1 }], hist)).toHaveLength(0)
  })
})

describe('fatorInformadoValido', () => {
  it('só número positivo', () => {
    expect(fatorInformadoValido(20)).toBe(true); expect(fatorInformadoValido('0.5')).toBe(true)
    expect(fatorInformadoValido(0)).toBe(false); expect(fatorInformadoValido(-1)).toBe(false); expect(fatorInformadoValido('abc')).toBe(false)
  })
})
