import { describe, it, expect, vi } from 'vitest'
vi.mock('./supabase', () => ({ supabase: {} }))
import { chavePrato, tagRodizio, ehReferencia, montarPares, montarLinhasPar, mesmaReceita, type OpFicha } from './fichaOperacional'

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
    expect(ehReferencia({ id: 'e', nome: '002 - Camarão Empanado + Black Princess', itens_ficha: [{ produto_id: 'p', quantidade_g: 1 }, { insumo_id: 'cerveja', quantidade_g: 1 }] })).toBe(true)
  })
  it('junta à la carte com o (RP) mesmo se só um foi selecionado; rodízios-referência ficam de fora', () => {
    const alc = ins('1', 'Temaki Salmão'), rp = ins('2', '(RP) Temaki Salmão'), rs = ref('3', '(RS) Temaki Salmão')
    const so = ins('4', 'Batata Frita 250 G'), arq = ins('5', '(RP) Batata Frita 250 G', { status: 'arquivada' })
    const todas = [alc, rp, rs, so, arq]
    expect(montarPares([alc], todas)).toEqual([[alc, rp]])
    expect(montarPares([rp], todas)).toEqual([[alc, rp]])
    expect(montarPares([alc, rp, rs, so], todas)).toEqual([[alc, rp], [so, null]])
  })
  it('receita igual vira 1 ficha; sem par se junta 2 por linha (sem buraco)', () => {
    const it2 = (q: number) => [{ insumo_id: 'shari', quantidade_g: 110 }, { insumo_id: 'salmao', quantidade_g: q }]
    const a1 = { id: 'a1', nome: 'Uramaki Salmão', itens_ficha: it2(25) }, r1 = { id: 'r1', nome: '(RP) Uramaki Salmão', itens_ficha: it2(25) }
    const a2 = { id: 'a2', nome: 'Temaki Ebi', itens_ficha: it2(60) }, r2 = { id: 'r2', nome: '(RP) Temaki Ebi', itens_ficha: it2(40) }
    const a3 = ins('a3', 'Dog Holl Salmonfly'), a4 = ins('a4', 'Dog Holl Salmão Shimeji'), a5 = ins('a5', 'Batata Frita')
    expect(mesmaReceita(a1, r1)).toBe(true)
    expect(mesmaReceita(a2, r2)).toBe(false)
    const todas = [a1, r1, a2, r2, a3, a4, a5]
    const l = montarLinhasPar(todas, todas).map((x) => x.map((c) => c && `${c.f.id}:${c.lado}`))
    expect(l).toEqual([['a2:alc', 'r2:rod'], ['a1:amb', 'a3:alc'], ['a4:alc', 'a5:alc']])
    expect(montarLinhasPar([a3], todas).map((x) => x.map((c) => c && c.f.id))).toEqual([['a3', null]])
  })
})
