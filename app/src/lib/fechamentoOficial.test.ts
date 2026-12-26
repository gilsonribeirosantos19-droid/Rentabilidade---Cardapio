import { describe, it, expect } from 'vitest'
import { competenciaExata, oficialDoPeriodo, type VersaoVigente } from './fechamentoOficial'

const v = (loja_id: string, competencia: string, cmv: number, faturamento: number, numero = 1): VersaoVigente =>
  ({ loja_id, competencia, numero, cmv, faturamento, consumo: null, perdas: null, compras: null, fechado_em: null })

describe('competenciaExata', () => {
  it('mês inteiro → competência', () => {
    expect(competenciaExata('2027-01-01', '2027-01-31')).toBe('2027-01')
    expect(competenciaExata('2028-02-01', '2028-02-29')).toBe('2028-02')   // bissexto
    expect(competenciaExata('2027-02-01', '2027-02-28')).toBe('2027-02')
  })
  it('período parcial ou de mais de um mês → null', () => {
    expect(competenciaExata('2027-01-02', '2027-01-31')).toBeNull()
    expect(competenciaExata('2027-01-01', '2027-01-30')).toBeNull()
    expect(competenciaExata('2027-01-01', '2027-02-28')).toBeNull()
    expect(competenciaExata('2027-02-01', '2027-02-29')).toBeNull()   // dia inexistente
    expect(competenciaExata('', '')).toBeNull()
  })
})

describe('oficialDoPeriodo', () => {
  const vs = [v('A', '2027-01', 1000, 4000, 2), v('B', '2027-01', 500.555, 2000), v('A', '2027-02', 9, 9)]
  it('todas as lojas fechadas → oficial = soma das versões vigentes', () => {
    const o = oficialDoPeriodo(vs, '2027-01', ['A', 'B'])
    expect(o.tipo).toBe('oficial')
    if (o.tipo === 'oficial') { expect(o.cmv).toBe(1500.56); expect(o.faturamento).toBe(6000); expect(o.versoes).toHaveLength(2) }
  })
  it('uma loja → só a versão dela', () => {
    const o = oficialDoPeriodo(vs, '2027-01', ['A'])
    expect(o).toMatchObject({ tipo: 'oficial', cmv: 1000, versoes: [{ loja_id: 'A', numero: 2 }] })
  })
  it('nem toda loja fechou → parcial (nunca soma meio oficial)', () => {
    expect(oficialDoPeriodo(vs, '2027-02', ['A', 'B'])).toEqual({ tipo: 'parcial', competencia: '2027-02', fechadas: 1, total: 2 })
  })
  it('mês aberto, período não exato ou sem lojas → provisório', () => {
    expect(oficialDoPeriodo(vs, '2027-03', ['A'])).toEqual({ tipo: 'provisorio' })
    expect(oficialDoPeriodo(vs, null, ['A'])).toEqual({ tipo: 'provisorio' })
    expect(oficialDoPeriodo(vs, '2027-01', [])).toEqual({ tipo: 'provisorio' })
  })
  it('versão de loja fora do filtro não entra', () => {
    expect(oficialDoPeriodo([v('X', '2027-01', 7, 7)], '2027-01', ['A'])).toEqual({ tipo: 'provisorio' })
  })
})
