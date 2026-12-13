// E2.6b — custo com situação. Garantias: (1) insumo comprado = MESMO valor de hoje (custoFichaPorcao);
// (2) processado usa o teórico da loja; (3) referência nunca é silenciosa; (4) condições coexistem.
import { describe, it, expect } from 'vitest'
import { custoFichaPorcao, type CostCtx, type FichasByProduto } from './cost'
import { chave, custoFichaSituacao, custoBaseSituacao, indicadorIncerto, type SitCtx, type TeoricoLinha, type AlertaLinha } from './custoSituacao'

const insumos = [
  { id: 'salmao', preco_compra: 70, unidade_medida: 'kg', rendimento_pct: 80 },
  { id: 'nori', preco_compra: 0.5, unidade_medida: 'un', rendimento_pct: 100 },
  { id: 'cream', preco_compra: 0, unidade_medida: 'kg', rendimento_pct: 100 },
  { id: 'shari', preco_compra: 9, unidade_medida: 'kg', rendimento_pct: 100 },   // processado
  { id: 'arroz', preco_compra: 6, unidade_medida: 'kg', rendimento_pct: 100 },
]
const saldos = [
  { insumo_id: 'salmao', loja_id: 'L1', custo_medio: 60 },
  { insumo_id: 'salmao', loja_id: 'L2', custo_medio: 66 },
  { insumo_id: 'cream', loja_id: 'L1', custo_medio: 40 },
  { insumo_id: 'shari', loja_id: 'L1', custo_medio: 13 },   // oficial gravado pela ficha antiga
]
const base: CostCtx = { insumos, saldos, strictLoja: true }
const nomes = { salmao: 'Salmão', nori: 'Nori', cream: 'Cream cheese', shari: 'Shari', arroz: 'Arroz' }
const vazio = (extra: Partial<SitCtx> = {}): SitCtx => ({ base, processados: new Set(), teorico: new Map(), alertas: new Map(), nomes, ...extra })
const prato = [{ insumo_id: 'salmao', quantidade_g: 120 }, { insumo_id: 'nori', quantidade_g: 1 }, { insumo_id: 'cream', quantidade_g: 30 }]

describe('insumo comprado — mesmo valor de hoje', () => {
  it('uma loja: igual a custoFichaPorcao (strictLoja)', () => {
    for (const loja of ['L1', 'L2', 'L9']) {
      const hoje = custoFichaPorcao(prato, 2, loja, base)
      expect(custoFichaSituacao(prato, 2, [loja], vazio()).valor).toBeCloseTo(hoje, 10)
    }
  })
  it('com data (movimentos): igual a custoFichaPorcao com dataLimite', () => {
    const b2: CostCtx = { ...base, entradas: [{ insumo_id: 'salmao', quantidade: 10, custo_unitario: 50, criado_em: '2026-11-01' }], saidas: [], dataLimite: '2026-11-30' }
    const hoje = custoFichaPorcao(prato, 1, 'L1', b2)
    expect(custoFichaSituacao(prato, 1, ['L1'], vazio({ base: b2 })).valor).toBeCloseTo(hoje, 10)
  })
  it('sem custo na loja → cadastro marcado ESTIMADO; sem nenhum → PARCIAL (nunca silencioso)', () => {
    const r = custoFichaSituacao(prato, 1, ['L2'], vazio())
    expect(r.conds).toContain('estimado')      // nori sem saldo → cadastro
    expect(r.conds).toContain('parcial')       // cream sem saldo em L2 e cadastro 0
    expect(r.conds).toContain('sem_custo')
    expect(indicadorIncerto(r)).toBe(true)
  })
  it('várias lojas: média das lojas com custo (regra atual da Precificação "Todas")', () => {
    const r = custoBaseSituacao('salmao', ['L1', 'L2'], vazio())
    expect(r.valor).toBeCloseTo(63, 10)
    expect(r.conds).toEqual([])
  })
})

describe('insumo processado — custo teórico da loja', () => {
  const pratoShari = [{ insumo_id: 'shari', quantidade_g: 150 }]
  const teo = (l: string, t: Partial<TeoricoLinha>): [string, TeoricoLinha] => [chave(l, 'shari'), { loja_id: l, insumo_id: 'shari', custo_kg: null, custo_kg_parcial: null, situacao: 'completo', consumo_por_kg: { arroz: 700 }, ...t }]
  it('completo: usa o teórico (não o oficial gravado pela ficha)', () => {
    const r = custoFichaSituacao(pratoShari, 1, ['L1'], vazio({ processados: new Set(['shari']), teorico: new Map([teo('L1', { custo_kg: 5 })]) }))
    expect(r.valor).toBeCloseTo(5 / 1000 * 150, 10)
    expect(r.conds).toEqual([])
  })
  it('parcial: usa só a parte conhecida e marca PARCIAL', () => {
    const r = custoFichaSituacao(pratoShari, 1, ['L1'], vazio({ processados: new Set(['shari']), teorico: new Map([teo('L1', { situacao: 'parcial', custo_kg_parcial: 3, motivos: ['vinagre sem custo'] })]) }))
    expect(r.valor).toBeCloseTo(3 / 1000 * 150, 10)
    expect(r.conds).toContain('parcial')
  })
  it('sem teórico: usa o oficial como REFERÊNCIA marcada estimado + herdado', () => {
    const r = custoFichaSituacao(pratoShari, 1, ['L1'], vazio({ processados: new Set(['shari']), herdados: new Set([chave('L1', 'shari')]) }))
    expect(r.valor).toBeCloseTo(13 / 1000 * 150, 10)
    expect(r.conds).toEqual(expect.arrayContaining(['estimado', 'herdado']))
  })
  it('sem teórico e sem oficial: cadastro marcado estimado', () => {
    const r = custoFichaSituacao(pratoShari, 1, ['L2'], vazio({ processados: new Set(['shari']) }))
    expect(r.valor).toBeCloseTo(9 / 1000 * 150, 10)
    expect(r.conds).toContain('estimado')
  })
  it('modo histórico sem registro na data: marca SEM HISTÓRICO além de estimado', () => {
    const r = custoFichaSituacao(pratoShari, 1, ['L1'], vazio({ processados: new Set(['shari']), historico: true }))
    expect(r.conds).toEqual(expect.arrayContaining(['sem_historico', 'estimado']))
  })
})

describe('condições coexistem (nenhuma esconde a outra)', () => {
  it('parcial + estimado + suspeita no mesmo prato', () => {
    const alertas = new Map<string, AlertaLinha>([[chave('L2', 'salmao'), { loja_id: 'L2', insumo_id: 'salmao', nivel: 'elevado', motivos: ['3× a mediana'] }]])
    const r = custoFichaSituacao(prato, 1, ['L2'], vazio({ alertas }))
    expect(r.conds).toEqual(expect.arrayContaining(['alerta_elevado', 'parcial', 'estimado', 'sem_custo']))
    expect(r.conds[0]).toBe('alerta_elevado')   // ordem de gravidade
  })
  it('suspeita num insumo cru da receita do processado acompanha o processado', () => {
    const alertas = new Map<string, AlertaLinha>([[chave('L1', 'arroz'), { loja_id: 'L1', insumo_id: 'arroz', nivel: 'moderado' }]])
    const teorico = new Map<string, TeoricoLinha>([[chave('L1', 'shari'), { loja_id: 'L1', insumo_id: 'shari', custo_kg: 5, custo_kg_parcial: null, situacao: 'completo', consumo_por_kg: { arroz: 700 } }]])
    const r = custoFichaSituacao([{ insumo_id: 'shari', quantidade_g: 100 }], 1, ['L1'], vazio({ processados: new Set(['shari']), teorico, alertas }))
    expect(r.conds).toContain('alerta_moderado')
    expect(r.notas.some((n) => n.texto.includes('Shari'))).toBe(true)
  })
  it('combo: item de produto sem ficha marca PARCIAL (antes ficava R$ 0 em silêncio)', () => {
    const mapa: FichasByProduto = new Map()
    const r = custoFichaSituacao([{ produto_id: 'p-x', quantidade_g: 1 }], 1, ['L1'], vazio(), mapa)
    expect(r.valor).toBe(0)
    expect(r.conds).toContain('parcial')
  })
})

describe('E2.6b telas — regras adicionais', () => {
  it('"Todas" (Precificação): prato com insumos comprados = MESMO valor do método anterior (média das lojas sem CD)', () => {
    // método anterior: saldos médios por insumo (lojas de venda com custo > 0) numa loja fictícia __all__
    const acc = new Map<string, { s: number; n: number }>()
    saldos.forEach((x) => { if (x.custo_medio > 0) { const a = acc.get(x.insumo_id) || { s: 0, n: 0 }; a.s += x.custo_medio; a.n++; acc.set(x.insumo_id, a) } })
    const avg = [...acc.entries()].map(([insumo_id, a]) => ({ insumo_id, custo_medio: a.s / a.n, loja_id: '__all__' }))
    const antes = custoFichaPorcao(prato, 1, '__all__', { insumos, saldos: avg, strictLoja: true })
    expect(custoFichaSituacao(prato, 1, ['L1', 'L2'], vazio()).valor).toBeCloseTo(antes, 10)
  })
  it('ingrediente fora do cadastro (inativo) → marcado ESTIMADO, nunca silencioso', () => {
    const r = custoFichaSituacao([{ insumo_id: 'sumiu', quantidade_g: 10 }], 1, ['L1'], vazio())
    expect(r.conds).toContain('estimado')
    expect(r.notas.some((n) => n.texto.includes('fora do cadastro'))).toBe(true)
  })
})
