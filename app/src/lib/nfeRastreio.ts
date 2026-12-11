// R1 · registro da conversão EFETIVAMENTE usada numa entrada de NF-e pelo Monitor (2026-12-11).
// Vai junto com a entrada (campo 'rastreio' do registrar_entrada_estoque) e é gravado na MESMA transação
// em nfe_item_conversoes (somente-anexar). É uma FOTOGRAFIA do momento: mudar depois o vínculo, a embalagem
// ou o fator NÃO altera este registro. Não muda nenhum cálculo — só registra os números que o Monitor já usou.
import type { FatorNota } from './nfeCusto'

type ItemNfe = {
  id: string; descricao_nfe?: string | null; codigo_item_fornecedor?: string | null; unidade_nfe?: string | null
  quantidade?: number | null; valor_unitario?: number | null; valor_total?: number | null; qtd_recebida?: number | null
  vinculacao_id?: string | null
  unidade_tributavel?: string | null; quantidade_tributavel?: number | null; valor_unitario_tributavel?: number | null
  gtin_comercial?: string | null; gtin_tributavel?: string | null; ncm?: string | null; cfop?: string | null; cest?: string | null
}
type Vinculo = {
  id: string; insumo_id: string; fornecedor_id?: string | null; codigo_fornecedor?: string | null
  descricao_fornecedor?: string | null; embalagem_descricao?: string | null; qtd_por_embalagem?: number | null
}

const nz = <T,>(v: T | undefined | null) => (v === undefined || v === '' ? null : v)

export function montarRastreioMonitor(a: {
  nfeId: string; item: ItemNfe; vinculo: Vinculo; vinculoDoItem: boolean
  fator: number; fx: FatorNota; qtdUsada: number; qtdEstoque: number; custoUnitario: number
}) {
  const { nfeId, item, vinculo, vinculoDoItem, fator, fx, qtdUsada, qtdEstoque, custoUnitario } = a
  return {
    nfe_id: nfeId,
    nfe_item_id: item.id,
    vinculo_id: vinculo.id,
    regra_vinculo: vinculoDoItem ? 'vinculo_do_item' : 'fornecedor_codigo',
    embalagem_descricao: nz(vinculo.embalagem_descricao),
    codigo_fornecedor: nz(item.codigo_item_fornecedor),
    descricao_nfe: nz(item.descricao_nfe),
    unidade_nfe: nz(item.unidade_nfe),
    qtd_nota: nz(item.quantidade),
    qtd_recebida: nz(item.qtd_recebida),
    valor_unitario_nota: nz(item.valor_unitario),
    fator,
    fator_custo_nota: fx.fator,
    origem: 'monitor',
    // detalhes do momento da entrada (produto comercial, vínculo usado, composição do custo, quantidades)
    detalhes: {
      produto: {
        codigo: nz(item.codigo_item_fornecedor), descricao: nz(item.descricao_nfe), unidade: nz(item.unidade_nfe),
        unidade_tributavel: nz(item.unidade_tributavel), quantidade_tributavel: nz(item.quantidade_tributavel),
        valor_unitario_tributavel: nz(item.valor_unitario_tributavel),
        gtin_comercial: nz(item.gtin_comercial), gtin_tributavel: nz(item.gtin_tributavel),
        ncm: nz(item.ncm), cfop: nz(item.cfop), cest: nz(item.cest),
      },
      vinculo: {
        id: vinculo.id, insumo_id: vinculo.insumo_id, fornecedor_id: nz(vinculo.fornecedor_id),
        codigo_fornecedor: nz(vinculo.codigo_fornecedor), descricao_fornecedor: nz(vinculo.descricao_fornecedor),
        embalagem_descricao: nz(vinculo.embalagem_descricao), qtd_por_embalagem: nz(vinculo.qtd_por_embalagem),
      },
      custo: {
        valor_unitario_nota: nz(item.valor_unitario), valor_total_item: nz(item.valor_total),
        fator_nota: fx.fator, rateio_aplicado: fx.aplicado, rateio_motivo: fx.motivo ?? null,
        soma_produtos_nota: fx.somaProdutos, total_nota: fx.totalNota,
        fator_conversao: fator, custo_unitario: custoUnitario,
        formula: '(valor unitário da nota × fator da nota) ÷ fator de conversão',
      },
      quantidades: { qtd_nota: nz(item.quantidade), qtd_recebida: nz(item.qtd_recebida), qtd_usada: qtdUsada, qtd_estoque: qtdEstoque },
    },
  }
}
