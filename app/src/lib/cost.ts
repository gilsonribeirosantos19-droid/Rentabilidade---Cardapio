// Lógica de custo portada FIEL do utils.js (custoMedioNaData + custoDoInsumo).
import { inicioDiaSeguinteUtc, instante } from './date'
// Reconstrói o custo médio histórico por média móvel ponderada até uma data.

export type Mov = { insumo_id: string; quantidade?: number; custo_unitario?: number; criado_em?: string; created_at?: string }
export type Saldo = { insumo_id: string; loja_id?: string | null; custo_medio?: number }
export type Vinculo = { insumo_id: string; preco_unitario?: number }
export type InsumoLike = { id: string; preco_compra?: number; unidade_medida?: string; unidade_compra?: string; rendimento_pct?: number }
export type FichaItem = { insumo_id?: string; produto_id?: string | null; quantidade_g?: number }
// mapa produto_id -> ficha do prato base (p/ combos / meia porção descerem recursivamente)
// insumo_vinculado_id + rendimento_receita_g preenchidos = ficha de SEMI-ACABADO (processado: receita de um LOTE
// que rende X gramas, ex.: Shari = 11.700 g) → o produto vale POR KG, e a quantidade no item é em kg.
export type FichaBase = { itens: FichaItem[]; rendimento_porcoes?: number; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; status?: string | null }
export type FichasByProduto = Map<string, FichaBase>

// ficha de semi-acabado (processado)? — mesma regra da Ficha Técnica (custoFicha em FichasTecnicas.tsx)
export const ehSemiAcabado = (f?: { insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null } | null): boolean =>
  !!(f && f.insumo_vinculado_id && Number(f.rendimento_receita_g) > 0)
// strictLoja: modo "custo POR LOJA" (usado na Ficha) — NÃO usa custo de outra loja nem vínculo,
// cai direto no preco_compra do insumo. Sem a flag = comportamento antigo (compat, não muda nada).
export type CostCtx = { entradas?: Mov[]; saidas?: Mov[]; saldos?: Saldo[]; vinculos?: Vinculo[]; insumos?: InsumoLike[]; dataLimite?: string | null; strictLoja?: boolean }

// Média móvel ponderada: novo custo médio ao ENTRAR `qEnt` unidades a `custoEnt`
// (mesma regra do custoMedioNaData/recalc do banco). Fonte única p/ Entradas manual e NF-e.
export function mediaPonderada(qAtual: number, cmAtual: number, qEnt: number, custoEnt: number): number {
  // peso do saldo ANTERIOR nunca negativo: estoque negativo não tem base de custo real; se
  // pesasse negativo, distorceria (ou inflaria) o custo médio. Com peso 0, o custo da entrada manda.
  const qA = Math.max(0, +(qAtual || 0)), cmA = +(cmAtual || 0), qE = +(qEnt || 0), cE = +(custoEnt || 0)
  const qN = qA + qE
  return qN > 0 ? (qA * cmA + qE * cE) / qN : cE
}

export function custoMedioNaData(insumoId: string, dataLimite: string | null, ctx: CostCtx) {
  // limite 'AAAA-MM-DD' = fim do dia de Manaus (exclusivo: antes de 00:00 do dia seguinte); data/hora completa = até esse instante
  const lim = dataLimite ? String(dataLimite) : null
  const limMs = lim ? (lim.length === 10 ? Date.parse(inicioDiaSeguinteUtc(lim)) : instante(lim) + 1) : 0
  const dt = (m: Mov) => m.criado_em || m.created_at || ''
  const dentro = (m: Mov) => !lim || instante(dt(m)) < limMs
  const movs: { d: string; ent: boolean; q: number; v: number }[] = []
  ;(ctx.entradas || []).forEach((e) => { if (e.insumo_id === insumoId && dentro(e)) movs.push({ d: dt(e), ent: true, q: +(e.quantidade || 0), v: +(e.custo_unitario || 0) }) })
  ;(ctx.saidas || []).forEach((s) => { if (s.insumo_id === insumoId && dentro(s)) movs.push({ d: dt(s), ent: false, q: +(s.quantidade || 0), v: 0 }) })
  movs.sort((a, b) => a.d < b.d ? -1 : (a.d > b.d ? 1 : 0))
  let q = 0, cm = 0
  movs.forEach((m) => {
    if (m.ent) {
      if (m.q === 0) { if (m.v > 0) cm = m.v }                     // ajuste de custo médio (redefine) — só se custo informado > 0 (linha qtd0/custo0 não zera o custo válido)
      else { const nq = q + m.q; cm = nq > 0 ? (q * cm + m.q * m.v) / nq : cm; q = nq }
    } else { q = Math.max(0, q - m.q) }
  })
  return { custo: cm, quantidade: q }
}

// custo de UMA porção da ficha (soma dos itens, respeitando unidade e rendimento do insumo).
// fichasByProduto (opcional): permite que itens de PRODUTO (combo / meia porção) desçam no prato base.
export function custoFichaPorcao(itens: FichaItem[], rendimentoPorcoes: number, lojaId: string | null, ctx: CostCtx, fichasByProduto?: FichasByProduto, seen?: Set<string>): number {
  const insumos = ctx.insumos || []
  let total = 0
  ;(itens || []).forEach((it) => {
    // item de PRODUTO (meia porção / combo): custo = custo por porção do prato base × multiplicador (quantidade_g)
    if (it.produto_id) {
      if (!fichasByProduto || (seen && seen.has(it.produto_id))) return   // sem mapa ou ciclo → ignora
      const base = fichasByProduto.get(it.produto_id)
      if (!base) return
      const s2 = new Set(seen || []); s2.add(it.produto_id)               // clone por ramo (evita loop, permite reuso legítimo)
      if (ehSemiAcabado(base)) {
        // SEMI-ACABADO: custo do LOTE ÷ kg que o lote rende = R$/kg; × quantidade (em kg). Igual à Ficha Técnica.
        // (antes tratava como "porção" = lote inteiro → ex.: 0,150 de Shari custava 0,150 × lote de 11,7 kg)
        const custoLote = custoFichaPorcao(base.itens || [], 1, lojaId, ctx, fichasByProduto, s2)
        total += custoLote / (Number(base.rendimento_receita_g) / 1000) * (+(it.quantidade_g || 0))
      } else {
        total += custoFichaPorcao(base.itens || [], base.rendimento_porcoes || 1, lojaId, ctx, fichasByProduto, s2) * (+(it.quantidade_g || 0))
      }
      return
    }
    const ins = insumos.find((i) => i.id === it.insumo_id)
    const custoBase = custoDoInsumo(it.insumo_id || '', lojaId, ctx)
    const um = (ins ? (ins.unidade_medida || ins.unidade_compra || 'g') : 'g').toLowerCase()
    if (um === 'un' || um === 'pct' || um === 'cx') { total += custoBase * (+(it.quantidade_g || 0)) }
    else { const rend = (ins && +(ins.rendimento_pct || 0) > 0) ? (ins.rendimento_pct as number) / 100 : 1; total += (custoBase / rend / 1000) * (+(it.quantidade_g || 0)) }
  })
  const por = +rendimentoPorcoes > 0 ? +rendimentoPorcoes : 1
  return total / por
}

// Custo da REDE (visão "Todas as lojas") = média do custo médio das lojas PONDERADA pelo estoque de cada uma
// (loja com mais estoque pesa mais). Usado onde o dono olha a rede inteira (ex.: Rendimentos, que usa o
// rendimento GLOBAL da rede). NÃO usar na Ficha/Fechamento — lá o custo é estritamente por loja.
// Ordem: média ponderada (lojas com estoque > 0) → média simples das lojas com custo → preco_compra → 0.
export type SaldoQtd = Saldo & { quantidade?: number }
export function custoMedioRede(insumoId: string, saldos: SaldoQtd[], insumos: InsumoLike[]): number {
  const comCusto = (saldos || []).filter((s) => s.insumo_id === insumoId && +(s.custo_medio || 0) > 0)
  let somaQ = 0, somaV = 0
  comCusto.forEach((s) => { const q = +(s.quantidade || 0); if (q > 0) { somaQ += q; somaV += q * +(s.custo_medio || 0) } })
  if (somaQ > 0) return somaV / somaQ
  if (comCusto.length) return comCusto.reduce((t, s) => t + +(s.custo_medio || 0), 0) / comCusto.length
  const ins = (insumos || []).find((i) => i.id === insumoId)
  return ins && +(ins.preco_compra || 0) > 0 ? +(ins.preco_compra || 0) : 0
}

export function custoDoInsumo(insumoId: string, lojaId: string | null, ctx: CostCtx): number {
  if (ctx.dataLimite && (ctx.entradas || ctx.saidas)) {
    const r = custoMedioNaData(insumoId, ctx.dataLimite, ctx)
    if (r.custo > 0) return r.custo
  }
  const saldos = ctx.saldos || [], vinculos = ctx.vinculos || [], insumos = ctx.insumos || []
  const salLoja = lojaId && saldos.find((s) => s.insumo_id === insumoId && s.loja_id === lojaId && +(s.custo_medio || 0) > 0)
  if (salLoja) return +(salLoja.custo_medio || 0)
  // modo padrão (compat): cai p/ QUALQUER loja + vínculo de fornecedor.
  // strictLoja (Ficha): pula esses dois → vai direto ao preco_compra (regra "sem custo de outra loja").
  if (!ctx.strictLoja) {
    const salAny = saldos.find((s) => s.insumo_id === insumoId && +(s.custo_medio || 0) > 0)
    if (salAny) return +(salAny.custo_medio || 0)
    const vin = vinculos.find((v) => v.insumo_id === insumoId && +(v.preco_unitario || 0) > 0)
    if (vin) return +(vin.preco_unitario || 0)
  }
  const ins = insumos.find((i) => i.id === insumoId)
  return ins && +(ins.preco_compra || 0) > 0 ? +(ins.preco_compra || 0) : 0
}
