// Aviso de UNIDADE DIFERENTE na NF-e (26/12): o vínculo (fornecedor + código) traz um multiplicador fixo
// (ex.: copo "pacote ×1"). Se o mesmo produto chegar numa unidade diferente da última compra processada
// (ex.: CX em vez de PC), o multiplicador do vínculo não serve — o Compras informa quantos entram.
// Vale só para aquela nota: o vínculo não muda e a decisão fica registrada na conversão (R1).

/** Normaliza a unidade comercial da nota: só o prefixo em letras + sinônimos (PT1→PC, UND7→UN, CXA→CX). */
export function normUnid(u?: string | null): string {
  const s = String(u || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/^[A-Z]+/)?.[0] || ''
  const SIN: Record<string, string> = {
    PC: 'PC', PCT: 'PC', PT: 'PC', PACOTE: 'PC', PAC: 'PC',
    CX: 'CX', CXA: 'CX', CAIXA: 'CX',
    UN: 'UN', UND: 'UN', UNID: 'UN', UNI: 'UN', U: 'UN',
    KG: 'KG', KGS: 'KG', QUILO: 'KG',
    FD: 'FD', FARDO: 'FD',
    L: 'L', LT: 'L', LTS: 'L', LITRO: 'L',
  }
  return SIN[s] ?? s
}

export type HistUnid = { unidade: string; fator: number; quando: string; nfe_id?: string | null }
export type ItemUnid = { item_id: string; vinculo_id: string; unidade_nfe?: string | null; fator_vinculo: number }
export type DivUnid = ItemUnid & { unidade_anterior: string; fator_anterior: number; quando_anterior: string }

/** Última unidade processada por vínculo (ignora a própria nota e registros sem unidade). */
export function ultimaPorVinculo(regs: { vinculo_id: string; unidade_nfe?: string | null; fator?: number | null; quando: string; nfe_id?: string | null }[], excetoNfe?: string): Record<string, HistUnid> {
  const out: Record<string, HistUnid> = {}
  for (const r of regs) {
    if (!r.vinculo_id || !normUnid(r.unidade_nfe) || (excetoNfe && r.nfe_id === excetoNfe)) continue
    const cur = out[r.vinculo_id]
    if (!cur || r.quando > cur.quando) out[r.vinculo_id] = { unidade: normUnid(r.unidade_nfe), fator: Number(r.fator) || 0, quando: r.quando, nfe_id: r.nfe_id }
  }
  return out
}

/** Itens cuja unidade difere da última compra processada do mesmo vínculo. Sem histórico → não avisa. */
export function divergenciasUnidade(itens: ItemUnid[], hist: Record<string, HistUnid>): DivUnid[] {
  const out: DivUnid[] = []
  for (const it of itens) {
    const h = hist[it.vinculo_id]; const u = normUnid(it.unidade_nfe)
    if (!h || !u || u === h.unidade) continue
    out.push({ ...it, unidade_anterior: h.unidade, fator_anterior: h.fator || it.fator_vinculo, quando_anterior: h.quando })
  }
  return out
}

/** Quantidade informada pelo Compras: número > 0 e com no máximo 6 casas. */
export function fatorInformadoValido(v: unknown): boolean {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 && Math.abs(n * 1e6 - Math.round(n * 1e6)) < 1e-6
}
