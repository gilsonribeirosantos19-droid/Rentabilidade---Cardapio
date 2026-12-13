// E2.6b — custo dos pratos VENDIDOS num período (Engenharia de Cardápio + Curva ABC de Vendas).
// Fonte ÚNICA das duas telas (antes cada uma tinha uma cópia deste bloco).
//
// Regra histórica (aprovada pelo dono, 13/12/2026):
//  • Custo do período = custo NA DATA FINAL do período ("custo do mês"), nunca o custo de hoje.
//  • Insumo comprado: custo médio da loja RECONSTRUÍDO na data (movimentos até o fim do período) — igual a antes.
//  • Insumo processado: custo TEÓRICO vigente na data (custo_teorico_historico). Sem registro na data →
//    marca SEM HISTÓRICO e usa o custo médio do estoque na data, marcado ESTIMADO.
//  • Receita: a VERSÃO vigente na data (ficha_versoes). Sem versão registrada → receita atual, marcada.
//  • Alertas de suspeita (E2.6b parte 1) NÃO entram aqui: eles avaliam o custo de HOJE, não o da data.
//  • O histórico de custo teórico e de versões começa em 10/12/2026 — períodos anteriores ficam com aviso
//    geral na tela (não marca linha por linha, para não poluir).
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from './db'
import { type FichaItem, type FichasByProduto } from './cost'
import { custoFichaSituacao, type CustoRes, type SitCtx } from './custoSituacao'
import { useCustoSituacaoNaData } from './useCustoSituacao'

type FichaEng = { id: string; produto_id?: string; rendimento_porcoes?: number; status?: string; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; itens_ficha?: FichaItem[] }
type Mov = { insumo_id: string; quantidade?: number; custo_unitario?: number; loja_id?: string; criado_em?: string }
type InsEng = { id: string; nome?: string; preco_compra?: number; rendimento_pct?: number; unidade_medida?: string; unidade_compra?: string }
type Comp = { itens?: { insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number }[]; rendimento_porcoes?: number; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; status?: string }

export const INICIO_HISTORICO_CUSTO = '2026-12-10'

export function useCustoVendas(tenantId: string | null | undefined, de: string, ate: string) {
  const on = !!tenantId
  const { data: engProdutos = [] } = useQuery({ queryKey: ['eng-prod', tenantId], enabled: on, queryFn: () => fetchAll<{ id: string; nome?: string; codigo_pdv?: string }>((f, t) => supabase.from('produtos').select('id,nome,codigo_pdv').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: engFichas = [] } = useQuery({ queryKey: ['eng-fichas', tenantId], enabled: on, queryFn: () => fetchAll<FichaEng>((f, t) => supabase.from('fichas_tecnicas').select('id,produto_id,rendimento_porcoes,status,insumo_vinculado_id,rendimento_receita_g,itens_ficha(insumo_id,produto_id,quantidade_g)').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: engInsumos = [] } = useQuery({ queryKey: ['eng-ins', tenantId], enabled: on, queryFn: () => fetchAll<InsEng>((f, t) => supabase.from('insumos').select('id,nome,preco_compra,rendimento_pct,unidade_medida,unidade_compra').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: engSaldos = [] } = useQuery({ queryKey: ['eng-sld', tenantId], enabled: on, queryFn: () => fetchAll<{ insumo_id: string; custo_medio?: number; loja_id?: string }>((f, t) => supabase.from('saldo_estoque').select('insumo_id,custo_medio,loja_id').eq('tenant_id', tenantId).order('id').range(f, t)) })
  // histórico de movimentos ATÉ o fim do período → custo médio reconstruído NA DATA (custo do mês, não o de hoje)
  const { data: engEntradas = [] } = useQuery({ queryKey: ['eng-ent', tenantId, ate], enabled: on && !!ate, queryFn: () => fetchAll<Mov>((f, t) => supabase.from('entradas_estoque').select('insumo_id,quantidade,custo_unitario,loja_id,criado_em').eq('tenant_id', tenantId).lte('criado_em', ate + 'T23:59:59').order('criado_em').order('id').range(f, t)) })
  const { data: engSaidas = [] } = useQuery({ queryKey: ['eng-sai', tenantId, ate], enabled: on && !!ate, queryFn: () => fetchAll<Mov>((f, t) => supabase.from('saidas_estoque').select('insumo_id,quantidade,loja_id,criado_em').eq('tenant_id', tenantId).lte('criado_em', ate + 'T23:59:59').order('criado_em').order('id').range(f, t)) })
  const hist = useCustoSituacaoNaData(tenantId, de, ate)

  const prodByCod = useMemo(() => { const m = new Map<string, string>(); engProdutos.forEach((p) => { const c = (p.codigo_pdv || '').trim(); if (c) m.set(c, p.id) }); return m }, [engProdutos])
  const nomesProd = useMemo(() => Object.fromEntries(engProdutos.map((p) => [p.id, p.nome || 'produto'])), [engProdutos])
  const fichaByProduto = useMemo(() => { const m = new Map<string, FichaEng>(); engFichas.forEach((f) => { if (f.produto_id) m.set(f.produto_id, f) }); return m }, [engFichas])
  const antesDoHistorico = !!ate && ate < INICIO_HISTORICO_CUSTO

  // receita NA DATA: versão vigente (ficha_versoes) quando existe; senão a atual (marcada, salvo período todo anterior ao histórico)
  const receitaNaData = useMemo(() => {
    const m = new Map<string, { comp: Comp; atual: boolean }>()
    engFichas.forEach((f) => {
      const v = hist.versaoNaData.get(f.id)
      const c = v?.composicao as Comp | undefined
      if (c && Array.isArray(c.itens)) m.set(f.id, { comp: { ...c, status: c.status ?? f.status }, atual: false })
      else m.set(f.id, { comp: { itens: f.itens_ficha || [], rendimento_porcoes: f.rendimento_porcoes, insumo_vinculado_id: f.insumo_vinculado_id, rendimento_receita_g: f.rendimento_receita_g, status: f.status }, atual: true })
    })
    return m
  }, [engFichas, hist.versaoNaData])
  const toItens = (c: Comp): FichaItem[] => (c.itens || []).map((it) => ({ insumo_id: it.insumo_id || undefined, produto_id: it.produto_id, quantidade_g: it.quantidade_g }))
  // combos/meia porção descem para a receita NA DATA do produto base (só não arquivadas; semi-acabado por kg)
  const fichasCostMap: FichasByProduto = useMemo(() => {
    const m: FichasByProduto = new Map()
    engFichas.forEach((f) => {
      const r = receitaNaData.get(f.id); if (!f.produto_id || !r || (r.comp.status || 'ativa') === 'arquivada') return
      m.set(f.produto_id, { itens: toItens(r.comp), rendimento_porcoes: r.comp.rendimento_porcoes || 1, insumo_vinculado_id: r.comp.insumo_vinculado_id, rendimento_receita_g: r.comp.rendimento_receita_g })
    })
    return m
  }, [engFichas, receitaNaData])
  const processados = useMemo(() => new Set(engFichas.filter((f) => f.insumo_vinculado_id).map((f) => f.insumo_vinculado_id as string)), [engFichas])
  const nomes = useMemo(() => Object.fromEntries(engInsumos.map((i) => [i.id, i.nome || 'ingrediente'])), [engInsumos])
  const entByLoja = useMemo(() => { const m: Record<string, Mov[]> = {}; engEntradas.forEach((e) => { const k = e.loja_id || ''; (m[k] = m[k] || []).push(e) }); return m }, [engEntradas])
  const saiByLoja = useMemo(() => { const m: Record<string, Mov[]> = {}; engSaidas.forEach((s) => { const k = s.loja_id || ''; (m[k] = m[k] || []).push(s) }); return m }, [engSaidas])
  const semAlertas = useMemo(() => new Map(), [])

  // custo unitário (1 porção) do produto vendido, NA DATA FINAL do período, por loja — com situação. Cache por (loja, produto).
  const custoDe = useMemo(() => {
    const cache = new Map<string, CustoRes | null>()
    return (codigo: string | number | null | undefined, lojaId: string | null | undefined): CustoRes | null => {
      const pid = prodByCod.get(String(codigo ?? '').trim())
      const ficha = pid ? fichaByProduto.get(pid) : undefined
      if (!pid || !ficha) return null
      const key = (lojaId || '') + '|' + pid
      if (cache.has(key)) return cache.get(key)!
      const rec = receitaNaData.get(ficha.id)
      const itens = rec ? toItens(rec.comp) : []
      if (!itens.length) { cache.set(key, null); return null }
      const ctx: SitCtx = {
        base: { entradas: entByLoja[lojaId || ''] || [], saidas: saiByLoja[lojaId || ''] || [], insumos: engInsumos, saldos: engSaldos, dataLimite: ate, strictLoja: true },
        processados, teorico: hist.teorico, alertas: semAlertas, nomes, historico: true,
      }
      let r = custoFichaSituacao(itens, rec!.comp.rendimento_porcoes || 1, [lojaId || ''], ctx, fichasCostMap, new Set([pid]), nomesProd)
      const extra: CustoRes['notas'] = []
      if (rec!.atual && !antesDoHistorico) extra.push({ cond: 'receita_atual', texto: 'Receita sem versão registrada na data — usa a receita atual' })
      if (hist.mudouNoPeriodo.has(ficha.id)) extra.push({ cond: 'estimado', texto: 'A receita mudou durante o período — o custo usa a versão do último dia' })
      if (antesDoHistorico) r = { ...r, conds: r.conds.filter((c) => c !== 'sem_historico' && c !== 'receita_atual'), notas: r.notas.filter((n) => n.cond !== 'sem_historico' && n.cond !== 'receita_atual') }
      if (extra.length) r = { valor: r.valor, conds: [...new Set([...r.conds, ...extra.map((e) => e.cond)])], notas: [...r.notas, ...extra] }
      cache.set(key, r); return r
    }
  }, [prodByCod, fichaByProduto, receitaNaData, entByLoja, saiByLoja, engInsumos, engSaldos, ate, processados, hist.teorico, hist.mudouNoPeriodo, semAlertas, nomes, fichasCostMap, nomesProd, antesDoHistorico])

  return { custoDe, antesDoHistorico, erro: hist.erro }
}
