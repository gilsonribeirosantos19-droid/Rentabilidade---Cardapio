// E2.6b — dados de SOMENTE LEITURA para o custo com situação (lib/custoSituacao.ts).
// Lê o que o banco já calcula (E2.6a custo teórico, E2.6b parte 1 alertas). Nada aqui grava.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from './db'
import { chave, type AlertaLinha, type TeoricoLinha } from './custoSituacao'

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
  const lim = ate ? ate + 'T23:59:59-04:00' : ''          // fim do dia em Manaus
  const ini = de ? de + 'T00:00:00-04:00' : ''
  const hist = useQuery({
    queryKey: ['cs-teo-hist', tenantId, ate], enabled: on, staleTime: 60_000,
    queryFn: () => fetchAll<TeoRow>((f, t) => supabase.from('custo_teorico_historico')
      .select('loja_id,insumo_id,ficha_id,custo_kg,custo_kg_parcial,situacao,motivos,consumo_por_kg,vigente_desde,seq')
      .eq('tenant_id', tenantId).lte('vigente_desde', lim).order('vigente_desde').order('seq').range(f, t)),
  })
  const vers = useQuery({
    queryKey: ['cs-versoes', tenantId, ate], enabled: on, staleTime: 60_000,
    queryFn: () => fetchAll<Versao>((f, t) => supabase.from('ficha_versoes')
      .select('ficha_id,versao,composicao,vigente_desde').eq('tenant_id', tenantId).lte('vigente_desde', lim)
      .order('vigente_desde').order('versao').order('id').range(f, t)),
  })
  // último registro vigente até a data (ordenado asc → o último sobrescreve)
  const teorico = useMemo(() => { const m = new Map<string, TeoricoLinha>(); (hist.data || []).forEach((r) => { if (r.insumo_id) m.set(chave(r.loja_id, r.insumo_id), r) }); return m }, [hist.data])
  const versaoNaData = useMemo(() => { const m = new Map<string, Versao>(); (vers.data || []).forEach((v) => m.set(v.ficha_id, v)); return m }, [vers.data])
  // receitas alteradas DENTRO do período (custo do período usa a versão do último dia — fica registrado)
  const mudouNoPeriodo = useMemo(() => {
    const s = new Set<string>(); if (!ini) return s
    const porFicha = new Map<string, Versao[]>()
    ;(vers.data || []).forEach((v) => { const a = porFicha.get(v.ficha_id) || []; a.push(v); porFicha.set(v.ficha_id, a) })
    const iniMs = Date.parse(ini)
    porFicha.forEach((vs, id) => { if (vs.some((v, i) => i > 0 && Date.parse(v.vigente_desde) > iniMs)) s.add(id) })
    return s
  }, [vers.data, ini])
  return { teorico, versaoNaData, mudouNoPeriodo, carregando: hist.isLoading || vers.isLoading, erro: hist.error || vers.error }
}
