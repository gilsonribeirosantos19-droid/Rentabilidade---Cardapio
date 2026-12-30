// E2.6b — dados de SOMENTE LEITURA para o custo com situação (lib/custoSituacao.ts).
// Lê o que o banco já calcula (E2.6a custo teórico, E2.6b parte 1 alertas). Nada aqui grava.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from './db'
import { chave, type AlertaLinha, type TeoricoLinha } from './custoSituacao'
import { inicioDiaSeguinteUtc } from './date'

type TeoRow = TeoricoLinha & { vigente_desde?: string; seq?: number }
type Versao = { ficha_id: string; versao: number; composicao: { itens?: { insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number }[]; rendimento_porcoes?: number; rendimento_receita_g?: number | null; insumo_vinculado_id?: string | null } | null; vigente_desde: string }

// custo teórico ATUAL + alertas + retrato legado (custo oficial gravado pela ficha antiga)
export function useCustoSituacaoAtual(tenantId?: string | null) {
  const on = !!tenantId
  const teo = useQuery({
    queryKey: ['cs-teorico', tenantId], enabled: on, staleTime: 60_000,
    queryFn: () => fetchAll<TeoRow>((f, t) => supabase.from('custo_teorico')
      .select('loja_id,insumo_id,ficha_id,custo_kg,custo_kg_parcial,situacao,motivos,consumo_por_kg')
      .eq('tenant_id', tenantId).order('loja_id').order('ficha_id').range(f, t)),
  })
  const ale = useQuery({
    queryKey: ['cs-alertas', tenantId], enabled: on, staleTime: 60_000,
    queryFn: () => fetchAll<AlertaLinha>((f, t) => supabase.from('custo_alerta')
      .select('loja_id,insumo_id,nivel,motivos').eq('tenant_id', tenantId).in('nivel', ['elevado', 'moderado'])
      .order('loja_id').order('insumo_id').range(f, t)),
  })
  const her = useQuery({
    queryKey: ['cs-herdados', tenantId], enabled: on, staleTime: 300_000,
    queryFn: () => fetchAll<{ loja_id: string; insumo_id: string }>((f, t) => supabase.from('custo_legado_processados')
      .select('loja_id,insumo_id').eq('tenant_id', tenantId).order('loja_id').order('insumo_id').range(f, t)),
  })
  const teorico = useMemo(() => { const m = new Map<string, TeoricoLinha>(); (teo.data || []).forEach((r) => { if (r.insumo_id) m.set(chave(r.loja_id, r.insumo_id), r) }); return m }, [teo.data])
  const alertas = useMemo(() => { const m = new Map<string, AlertaLinha>(); (ale.data || []).forEach((r) => m.set(chave(r.loja_id, r.insumo_id), r)); return m }, [ale.data])
  const herdados = useMemo(() => new Set((her.data || []).map((r) => chave(r.loja_id, r.insumo_id))), [her.data])
  return { teorico, alertas, herdados, carregando: teo.isLoading || ale.isLoading || her.isLoading, erro: teo.error || ale.error || her.error }
}

// custo teórico e receitas VIGENTES NUMA DATA (Engenharia / Curva ABC). ate = 'AAAA-MM-DD' (fim do período)
export function useCustoSituacaoNaData(tenantId: string | null | undefined, de: string, ate: string) {
  const on = !!tenantId && !!ate
  const lim = ate ? inicioDiaSeguinteUtc(ate) : ''          // início do dia seguinte em Manaus (exclusivo)
  const hist = useQuery({
    queryKey: ['cs-teo-hist', tenantId, ate], enabled: on, staleTime: 60_000,
    queryFn: () => fetchAll<TeoRow>((f, t) => supabase.from('custo_teorico_historico')
      .select('loja_id,insumo_id,ficha_id,custo_kg,custo_kg_parcial,situacao,motivos,consumo_por_kg,vigente_desde,seq')
      .eq('tenant_id', tenantId).lt('vigente_desde', lim).order('vigente_desde').order('seq').range(f, t)),
  })
  const vers = useQuery({
    queryKey: ['cs-versoes', tenantId, ate], enabled: on, staleTime: 60_000,
    queryFn: () => fetchAll<Versao>((f, t) => supabase.from('ficha_versoes')
      .select('ficha_id,versao,composicao,vigente_desde').eq('tenant_id', tenantId).lt('vigente_desde', lim)
      .order('vigente_desde').order('versao').order('id').range(f, t)),
  })
  // POR DIA: teórico e receita vigentes no FIM de cada dia (Manaus). Registros já vêm em ordem crescente →
  // percorre uma vez e guarda um retrato por dia pedido (cache). Nada aqui grava.
  const porDia = useMemo(() => {
    const rows = hist.data || [], vs = vers.data || []
    const cT = new Map<string, Map<string, TeoricoLinha>>(), cV = new Map<string, Map<string, Versao>>()
    const fimDia = (dia: string) => Date.parse(inicioDiaSeguinteUtc(dia)) - 1   // último ms do dia de Manaus
    const teoricoDia = (dia: string) => {
      let m = cT.get(dia); if (m) return m
      m = new Map(); const lim = fimDia(dia)
      for (const r of rows) { if (Date.parse(r.vigente_desde || '') > lim) break; if (r.insumo_id) m.set(chave(r.loja_id, r.insumo_id), r) }
      cT.set(dia, m); return m
    }
    const versaoDia = (dia: string) => {
      let m = cV.get(dia); if (m) return m
      m = new Map(); const lim = fimDia(dia)
      for (const v of vs) { if (Date.parse(v.vigente_desde) > lim) break; m.set(v.ficha_id, v) }
      cV.set(dia, m); return m
    }
    return { teoricoDia, versaoDia }
  }, [hist.data, vers.data])
  return { teoricoDia: porDia.teoricoDia, versaoDia: porDia.versaoDia, carregando: hist.isLoading || vers.isLoading, erro: hist.error || vers.error }
}
