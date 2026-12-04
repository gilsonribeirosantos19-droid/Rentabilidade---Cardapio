import { describe, it, expect, vi } from 'vitest'
vi.mock('./supabase', () => ({ supabase: {} }))
import { chavePrato, tagRodizio, ehReferencia, montarPares, type OpFicha } from './fichaOperacional'

const ins = (id: string, nome: string, extra: Partial<OpFicha> = {}): OpFicha => ({ id, nome, itens_ficha: [{ insumo_id: 'x', quantidade_g: 10 }], ...extra })
const ref = (id: string, nome: string, q = 1): OpFicha => ({ id, nome, itens_ficha: [{ produto_id: 'p', quantidade_g: q }] })

describe('ficha operacional — à la carte × rodízio', () => {
  it('chave do prato ignora tag, código e acento', () => {
    expect(chavePrato('(RP) 032 Uramaki Ponta Negra')).toBe('uramaki ponta negra')
    expect(chavePrato('032 - Uramaki Ponta Negra')).toBe('uramaki ponta negra')
    expect(chavePrato('(RP) 0-Harumaki Mixto')).toBe(chavePrato('Harumaki Mixto'))
    expect(chavePrato('Temaki Salmão')).toBe('temaki salmao')
    expect(tagRodizio('(RP) Temaki Salmão')).toBe('RP')
    expect(tagRodizio('(rdm) Temaki')).toBe('RDM')
    expect(tagRodizio('Temaki Salmão')).toBe('')
  })
  it('referências (meia porção, rodízio = 1×(RP), combo) não vão para a cozinha', () => {
    expect(ehReferencia(ref('a', '1/2 Joy Cali', 0.5))).toBe(true)
    expect(ehReferencia(ref('b', '(RS) Temaki Salmão', 1))).toBe(true)
    expect(ehReferencia(ref('c', 'Combo Hot P', 3))).toBe(true)
    expect(ehReferencia(ins('d', 'Temaki Salmão'))).toBe(false)
  })
  it('junta à la carte com o (RP) mesmo se só um foi selecionado; rodízios-referência ficam de fora', () => {
    const alc = ins('1', 'Temaki Salmão'), rp = ins('2', '(RP) Temaki Salmão'), rs = ref('3', '(RS) Temaki Salmão')
    const so = ins('4', 'Batata Frita 250 G'), arq = ins('5', '(RP) Batata Frita 250 G', { status: 'arquivada' })
    const todas = [alc, rp, rs, so, arq]
    expect(montarPares([alc], todas)).toEqual([[alc, rp]])
    expect(montarPares([rp], todas)).toEqual([[alc, rp]])
    expect(montarPares([alc, rp, rs, so], todas)).toEqual([[alc, rp], [so, null]])
  })
})
