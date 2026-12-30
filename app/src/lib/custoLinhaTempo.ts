// E2.6b — custo médio do estoque NA DATA, pré-calculado como LINHA DO TEMPO (por insumo).
// Mesmo resultado de custoMedioNaData (lib/cost.ts), mas a consulta de cada data é uma busca binária —
// permite custear CADA DIA de venda (Engenharia / Curva ABC) sem varrer todos os movimentos a cada dia.
import type { CostCtx } from './cost'
import { inicioDiaSeguinteUtc, instante } from './date'

type Mov = NonNullable<CostCtx['entradas']>[number]
type Linha = { d: string[]; cm: number[] }

export function linhaDoTempoCusto(entradas: Mov[] = [], saidas: Mov[] = []) {
  const dt = (m: Mov) => m.criado_em || m.created_at || ''
  const por = new Map<string, { d: string; ent: boolean; q: number; v: number }[]>()
  const push = (id: string, x: { d: string; ent: boolean; q: number; v: number }) => { const a = por.get(id); if (a) a.push(x); else por.set(id, [x]) }
  entradas.forEach((e) => push(e.insumo_id, { d: dt(e), ent: true, q: +(e.quantidade || 0), v: +(e.custo_unitario || 0) }))
  saidas.forEach((s) => push(s.insumo_id, { d: dt(s), ent: false, q: +(s.quantidade || 0), v: 0 }))
  const linhas = new Map<string, Linha>()
  por.forEach((movs, id) => {
    // mesma ordenação e mesma regra de custoMedioNaData (sort estável: entradas antes de saídas no mesmo instante)
    movs.sort((a, b) => a.d < b.d ? -1 : (a.d > b.d ? 1 : 0))
    let q = 0, cm = 0
    const L: Linha = { d: [], cm: [] }
    movs.forEach((m) => {
      if (m.ent) {
        if (m.q === 0) { if (m.v > 0) cm = m.v }
        else { const nq = q + m.q; cm = nq > 0 ? (q * cm + m.q * m.v) / nq : cm; q = nq }
      } else { q = Math.max(0, q - m.q) }
      L.d.push(m.d); L.cm.push(cm)
    })
    linhas.set(id, L)
  })
  // custo médio após o último movimento com data <= limite (limite 'AAAA-MM-DD' = fim do dia, como custoMedioNaData)
  return (insumoId: string, limite: string): number => {
    const L = linhas.get(insumoId); if (!L) return 0
    // 'AAAA-MM-DD' = fim do dia de Manaus (exclusivo); data/hora completa = até esse instante (inclusive)
    const limMs = limite.length === 10 ? Date.parse(inicioDiaSeguinteUtc(limite)) : instante(limite) + 1
    let lo = 0, hi = L.d.length - 1, ans = -1
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (instante(L.d[mid]) < limMs) { ans = mid; lo = mid + 1 } else hi = mid - 1 }
    return ans < 0 ? 0 : L.cm[ans]
  }
}
