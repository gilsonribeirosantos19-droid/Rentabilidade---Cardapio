// Indicadores × fechamento (E2.8 parte 1 — regra do dono 26/12):
// todo CMV apresentado como OFICIAL de um mês fechado tem de bater com a versão VIGENTE do fechamento.
// Relatórios de movimento / cálculo próprio continuam com o número deles, mas rotulados como tal.
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from './db'

export type VersaoVigente = {
  loja_id: string; competencia: string; numero: number
  cmv: number | null; faturamento: number | null; consumo: number | null; perdas: number | null; compras: number | null
  fechado_em: string | null
}

export type Oficial =
  | { tipo: 'oficial'; competencia: string; cmv: number; faturamento: number; versoes: { loja_id: string; numero: number }[] }
  | { tipo: 'parcial'; competencia: string; fechadas: number; total: number }   // mês exato, mas nem toda loja fechou
  | { tipo: 'provisorio' }                                                       // período não é um mês inteiro, ou mês aberto

const pad = (n: number) => String(n).padStart(2, '0')

/** 'YYYY-MM' quando [de, ate] cobre EXATAMENTE um mês do calendário (dia 1 ao último dia); senão null. */
export function competenciaExata(de: string, ate: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) return null
  const [y, m, d] = de.split('-').map(Number)
  if (d !== 1) return null
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return ate === `${y}-${pad(m)}-${pad(ultimo)}` ? `${y}-${pad(m)}` : null
}

/** Decide se o número do período é o oficial (soma das versões vigentes de TODAS as lojas pedidas). */
export function oficialDoPeriodo(versoes: VersaoVigente[], competencia: string | null, lojas: string[]): Oficial {
  if (!competencia || lojas.length === 0) return { tipo: 'provisorio' }
  const doMes = new Map<string, VersaoVigente>()
  for (const v of versoes) if (v.competencia === competencia && lojas.includes(v.loja_id)) doMes.set(v.loja_id, v)
  if (doMes.size === 0) return { tipo: 'provisorio' }
  if (doMes.size < lojas.length) return { tipo: 'parcial', competencia, fechadas: doMes.size, total: lojas.length }
  const vs = [...doMes.values()]
  const soma = (k: 'cmv' | 'faturamento') => Math.round(vs.reduce((s, v) => s + Number(v[k] || 0), 0) * 100) / 100
  return { tipo: 'oficial', competencia, cmv: soma('cmv'), faturamento: soma('faturamento'), versoes: vs.map((v) => ({ loja_id: v.loja_id, numero: v.numero })) }
}

export const mesBR = (comp: string) => `${comp.slice(5, 7)}/${comp.slice(0, 4)}`

/** Versões VIGENTES do fechamento do tenant (só leitura). Erro/sem permissão → lista vazia (fica "provisório"). */
export function useFechamentoVigente(tenantId: string | null | undefined) {
  return useQuery({
    queryKey: ['fech-vigente', tenantId], enabled: !!tenantId, staleTime: 60_000,
    queryFn: () => fetchAll<VersaoVigente>((f, t) => supabase.from('fechamento_versoes')
      .select('loja_id,competencia,numero,cmv,faturamento,consumo,perdas,compras,fechado_em')
      .eq('tenant_id', tenantId).eq('status', 'vigente').order('competencia').order('loja_id').range(f, t)).catch(() => [] as VersaoVigente[]),
  })
}
