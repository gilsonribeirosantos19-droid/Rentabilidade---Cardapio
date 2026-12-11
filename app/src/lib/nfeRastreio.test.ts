// R1 · registro da conversão usada pelo Monitor. Os números do registro têm que ser EXATAMENTE os da entrada,
// e a montagem não pode mudar nenhum cálculo (quantidade/custo continuam vindo de calcFator/nfeCusto).
import { describe, it, expect } from 'vitest'
import { fatorCustoNota, custoUnitarioReal } from './nfeCusto'
import { montarRastreioMonitor } from './nfeRastreio'

// mesmo cálculo do Monitor (processarUma) — o registro só fotografa estes números
function entradaMonitor(item: any, vinculo: any, fx: ReturnType<typeof fatorCustoNota>, vinculoDoItem = true) {
  const fator = vinculo.qtd_por_embalagem || 1
  const qtdCompra = item.qtd_recebida != null ? Number(item.qtd_recebida) : (item.quantidade || 0)
  const qtdEst = +(qtdCompra * fator).toFixed(6)
  const custoUnit = custoUnitarioReal(item.valor_unitario, fx.fator, fator)
  const r = montarRastreioMonitor({ nfeId: 'nfe-1', item, vinculo, vinculoDoItem, fator, fx, qtdUsada: qtdCompra, qtdEstoque: qtdEst, custoUnitario: custoUnit })
  return { qtdEst, custoUnit, r }
}

describe('montarRastreioMonitor', () => {
  it('Nori: 10 pacotes × 50 folhas = 500 folhas; custo por folha; registro fiel', () => {
    const item = { id: 'i1', codigo_item_fornecedor: '7891', descricao_nfe: 'ALGA NORI YAKI 50 FOLHAS', unidade_nfe: 'PCT', quantidade: 10, valor_unitario: 89.9, valor_total: 899, vinculacao_id: 'v-nori', unidade_tributavel: 'UN', quantidade_tributavel: 500, gtin_comercial: '7896543210982', ncm: '12122100' }
    const vinc = { id: 'v-nori', insumo_id: 'ins-nori', fornecedor_id: 'f1', codigo_fornecedor: '7891', embalagem_descricao: 'PCT 50 FOLHAS', qtd_por_embalagem: 50 }
    const fx = fatorCustoNota(899, [item])
    const { qtdEst, custoUnit, r } = entradaMonitor(item, vinc, fx)
    expect(qtdEst).toBe(500)
    expect(custoUnit).toBeCloseTo(1.798, 6)
    expect(r.regra_vinculo).toBe('vinculo_do_item')
    expect(r.fator).toBe(50)
    expect(r.embalagem_descricao).toBe('PCT 50 FOLHAS')
    expect(r.detalhes.quantidades).toEqual({ qtd_nota: 10, qtd_recebida: null, qtd_usada: 10, qtd_estoque: 500 })
    expect(r.detalhes.custo.custo_unitario).toBe(custoUnit)
    expect(r.detalhes.produto.gtin_comercial).toBe('7896543210982')
    expect(r.detalhes.vinculo).toMatchObject({ id: 'v-nori', insumo_id: 'ins-nori', qtd_por_embalagem: 50 })
    expect(r.origem).toBe('monitor')
  })

  it('Amido de Milho: 2 produtos comerciais equivalentes (Maizena 1kg e Yoki 500g) no MESMO insumo', () => {
    const maizena = { id: 'i1', codigo_item_fornecedor: 'MZ1', descricao_nfe: 'AMIDO DE MILHO MAIZENA 1KG', unidade_nfe: 'UN', quantidade: 12, valor_unitario: 14.9, valor_total: 178.8, vinculacao_id: 'v-mz' }
    const yoki = { id: 'i2', codigo_item_fornecedor: 'YK5', descricao_nfe: 'AMIDO MILHO YOKI 500G', unidade_nfe: 'UN', quantidade: 10, valor_unitario: 6.5, valor_total: 65, vinculacao_id: null }
    const vMz = { id: 'v-mz', insumo_id: 'ins-amido', codigo_fornecedor: 'MZ1', embalagem_descricao: 'UN 1KG', qtd_por_embalagem: 1 }
    const vYk = { id: 'v-yk', insumo_id: 'ins-amido', codigo_fornecedor: 'YK5', embalagem_descricao: 'UN 500G', qtd_por_embalagem: 0.5 }
    const fx = fatorCustoNota(243.8, [maizena, yoki])
    const a = entradaMonitor(maizena, vMz, fx, true)
    const b = entradaMonitor(yoki, vYk, fx, false)
    expect(a.r.detalhes.vinculo.insumo_id).toBe(b.r.detalhes.vinculo.insumo_id)   // mesmo insumo (estoque consolidado)
    expect(a.r.detalhes.produto.descricao).not.toBe(b.r.detalhes.produto.descricao)   // produtos comerciais distintos preservados
    expect(a.qtdEst).toBe(12); expect(b.qtdEst).toBe(5)                          // em kg
    expect(a.custoUnit).toBeCloseTo(14.9, 6); expect(b.custoUnit).toBeCloseTo(13, 6)   // R$/kg
    expect(b.r.regra_vinculo).toBe('fornecedor_codigo')
  })

  it('bebida em caixa com ST destacado: rateio da nota registrado (componentes do custo)', () => {
    const coca = { id: 'i1', codigo_item_fornecedor: '1020', descricao_nfe: 'REFRI COCA-COLA LATA 350ML CX 12', unidade_nfe: 'CX', quantidade: 20, valor_unitario: 39.81, valor_total: 796.2, vinculacao_id: 'v-coca' }
    const v = { id: 'v-coca', insumo_id: 'ins-coca', embalagem_descricao: 'CX 12', qtd_por_embalagem: 12 }
    const fx = fatorCustoNota(875.82, [coca])   // nota = produtos + ST
    const { qtdEst, custoUnit, r } = entradaMonitor(coca, v, fx)
    expect(qtdEst).toBe(240)
    expect(r.fator_custo_nota).toBeCloseTo(1.1, 3)
    expect(r.detalhes.custo).toMatchObject({ rateio_aplicado: true, total_nota: 875.82, soma_produtos_nota: 796.2, fator_conversao: 12 })
    expect(custoUnit).toBeCloseTo((39.81 * fx.fator) / 12, 6)
  })

  it('mesmo produto em embalagens diferentes (FD 6 × CX 12): cada entrada registra a SUA embalagem', () => {
    const fd = { id: 'i1', codigo_item_fornecedor: 'AG6', descricao_nfe: 'AGUA MINERAL 500ML FD 6', unidade_nfe: 'FD', quantidade: 5, valor_unitario: 9, valor_total: 45, vinculacao_id: 'v-fd' }
    const cx = { id: 'i2', codigo_item_fornecedor: 'AG12', descricao_nfe: 'AGUA MINERAL 500ML CX 12', unidade_nfe: 'CX', quantidade: 2, valor_unitario: 17, valor_total: 34, vinculacao_id: 'v-cx' }
    const vFd = { id: 'v-fd', insumo_id: 'ins-agua', embalagem_descricao: 'FD 6', qtd_por_embalagem: 6 }
    const vCx = { id: 'v-cx', insumo_id: 'ins-agua', embalagem_descricao: 'CX 12', qtd_por_embalagem: 12 }
    const fx = fatorCustoNota(79, [fd, cx])
    const a = entradaMonitor(fd, vFd, fx), b = entradaMonitor(cx, vCx, fx)
    expect([a.qtdEst, b.qtdEst]).toEqual([30, 24])
    expect([a.r.embalagem_descricao, b.r.embalagem_descricao]).toEqual(['FD 6', 'CX 12'])
    expect([a.r.fator, b.r.fator]).toEqual([6, 12])
  })

  it('alteração POSTERIOR do fator no cadastro não muda o registro já montado (fotografia)', () => {
    const item = { id: 'i1', quantidade: 2, valor_unitario: 120, valor_total: 240, vinculacao_id: 'v1' }
    const vinc = { id: 'v1', insumo_id: 'ins', embalagem_descricao: 'CX 12', qtd_por_embalagem: 12 }
    const { r } = entradaMonitor(item, vinc, fatorCustoNota(240, [item]))
    const foto = JSON.stringify(r)
    vinc.qtd_por_embalagem = 24; vinc.embalagem_descricao = 'CX 24'   // Compras corrige o cadastro depois
    expect(JSON.stringify(r)).toBe(foto)
    expect(r.fator).toBe(12)
    expect(r.detalhes.vinculo.qtd_por_embalagem).toBe(12)
  })

  it('conferência da loja: usa a quantidade RECEBIDA e registra as duas (nota × recebida)', () => {
    const item = { id: 'i1', quantidade: 10, qtd_recebida: 8, valor_unitario: 50, valor_total: 500, vinculacao_id: 'v1' }
    const vinc = { id: 'v1', insumo_id: 'ins', embalagem_descricao: 'CX 6', qtd_por_embalagem: 6 }
    const { qtdEst, r } = entradaMonitor(item, vinc, fatorCustoNota(500, [item]))
    expect(qtdEst).toBe(48)
    expect(r.detalhes.quantidades).toEqual({ qtd_nota: 10, qtd_recebida: 8, qtd_usada: 8, qtd_estoque: 48 })
  })

  it('nota sem campos novos (antiga): registro monta normalmente com produto parcial', () => {
    const item = { id: 'i1', descricao_nfe: 'ITEM SEM DADOS NOVOS', quantidade: 1, valor_unitario: 10, vinculacao_id: 'v1' }
    const { r } = entradaMonitor(item, { id: 'v1', insumo_id: 'ins', qtd_por_embalagem: 1 }, fatorCustoNota(10, [item]))
    expect(r.detalhes.produto).toMatchObject({ gtin_comercial: null, ncm: null, unidade_tributavel: null })
    expect(r.embalagem_descricao).toBeNull()
  })
})
