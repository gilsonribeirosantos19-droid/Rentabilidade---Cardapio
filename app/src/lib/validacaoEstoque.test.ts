// Testes das regras de tela da validação emergencial de estoque (a regra autoritativa é o banco).

import { describe, it, expect, vi } from 'vitest'

vi.mock('./supabase', () => ({ supabase: {}, SUPA_URL: 'http://x', SUPA_KEY: 'k' }))
import { exigencias, traduzirErroValidacao, type ItemConferencia, type Avaliacao } from './validacaoEstoque'

const it_ = (chave: string): ItemConferencia => ({ chave, nome: chave, unidade: 'kg', quantidade: 1, loja_id: 'L', insumo_id: chave, tipo: 'consumo' })

describe('exigencias — o que cada saída precisa', () => {
  const itens = ['ok', 'saldo', 'fator', 'ambos', 'semAval'].map(it_)
  const av: Record<string, Avaliacao> = {
    ok: { validado: true, acima_saldo: false, exige_aprovacao: false },
    saldo: { validado: true, acima_saldo: true, exige_aprovacao: false },
    fator: { validado: true, acima_saldo: false, exige_aprovacao: true },
    ambos: { validado: true, acima_saldo: true, exige_aprovacao: true },
  }
  const r = exigencias(itens, av)
  it('acima do saldo → justificativa (modelo B)', () => { expect(r.justificar.map((i) => i.chave)).toEqual(['saldo']) })
  it('≥ 10× a mediana → aprovação (modelo A); as duas juntas → vale a aprovação', () => {
    expect(r.aprovar.map((i) => i.chave)).toEqual(['fator', 'ambos'])
  })
  it('sem avaliação (regra desligada) → nada exigido', () => {
    expect(exigencias(itens, {})).toEqual({ aprovar: [], justificar: [] })
  })
})

describe('traduzirErroValidacao', () => {
  it('mostra só a mensagem humana do banco', () => {
    expect(traduzirErroValidacao('AIKO_VALIDACAO:JUSTIFICATIVA|Saída de 3 supera o saldo disponível (1): informe a justificativa.'))
      .toBe('Saída de 3 supera o saldo disponível (1): informe a justificativa.')
  })
  it('outros erros passam como vieram', () => {
    expect(traduzirErroValidacao('Saldo insuficiente')).toBe('Saldo insuficiente')
    expect(traduzirErroValidacao(undefined)).toBe('')
  })
})
