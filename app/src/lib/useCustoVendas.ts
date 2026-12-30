// E2.6b — custo dos pratos VENDIDOS num período (Engenharia de Cardápio + Curva ABC de Vendas).
// Fonte ÚNICA das duas telas (antes cada uma tinha uma cópia deste bloco).
//
// Regra histórica (aprovada pelo dono, 13/12/2026): custo VIGENTE NA DATA DE CADA VENDA.
//  • Cada dia vendido é custeado no próprio dia; o custo do período = média ponderada pela quantidade de cada dia.
//  • Insumo comprado: custo médio da loja reconstruído no fim daquele dia (linha do tempo dos movimentos).
//  • Insumo processado: custo TEÓRICO vigente naquele dia (custo_teorico_historico). Sem registro no dia →
//    marca SEM HISTÓRICO e usa o custo médio do estoque no dia, marcado ESTIMADO.
//  • Receita: a VERSÃO vigente naquele dia (ficha_versoes). Sem versão registrada → receita atual, marcada.
//  • Alertas de suspeita (E2.6b parte 1) NÃO entram aqui: eles avaliam o custo de HOJE, não o da data.
//  • O histórico de custo teórico e de versões começa em 10/12/2026. Nos dias anteriores, a estimativa que decorre
//    SÓ disso fica REGISTRADA (conta nas análises) com a marca `historica` — a tela avisa no rodapé, sem ícone
//    por linha (decisão do dono 13/12, opção B). Outras condições do mesmo produto continuam com ícone.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from './db'
import { type FichaItem, type FichasByProduto } from './cost'
import { custoFichaSituacao, juntarSituacoes, prioridadeFicha, type CustoRes, type SitCtx } from './custoSituacao'
import { linhaDoTempoCusto } from './custoLinhaTempo'
import { useCustoSituacaoNaData } from './useCustoSituacao'
import { inicioDiaSeguinteUtc } from './date'

type FichaEng = { id: string; produto_id?: string; rendimento_porcoes?: number; status?: string; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; itens_ficha?: FichaItem[] }
type Mov = { insumo_id: string; quantidade?: number; custo_unitario?: number; loja_id?: string; criado_em?: string }
type InsEng = { id: string; nome?: string; ativo?: boolean; preco_compra?: number; rendimento_pct?: number; unidade_medida?: string; unidade_compra?: string }
type Comp = { itens?: { insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number }[]; rendimento_porcoes?: number; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; status?: string }

export const INICIO_HISTORICO_CUSTO = '2026-12-10'

export function useCustoVendas(tenantId: string | null | undefined, de: string, ate: string) {
  const on = !!tenantId
  const { data: engProdutos = [] } = useQuery({ queryKey: ['eng-prod', tenantId], enabled: on, queryFn: () => fetchAll<{ id: string; nome?: string; codigo_pdv?: string }>((f, t) => supabase.from('produtos').select('id,nome,codigo_pdv').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: engFichas = [] } = useQuery({ queryKey: ['eng-fichas', tenantId], enabled: on, queryFn: () => fetchAll<FichaEng>((f, t) => supabase.from('fichas_tecnicas').select('id,produto_id,rendimento_porcoes,status,insumo_vinculado_id,rendimento_receita_g,itens_ficha(insumo_id,produto_id,quantidade_g)').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: engInsumos = [] } = useQuery({ queryKey: ['eng-ins', tenantId], enabled: on, queryFn: () => fetchAll<InsEng>((f, t) => supabase.from('insumos').select('id,nome,ativo,preco_compra,rendimento_pct,unidade_medida,unidade_compra').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: engSaldos = [] } = useQuery({ queryKey: ['eng-sld', tenantId], enabled: on, queryFn: () => fetchAll<{ insumo_id: string; custo_medio?: number; loja_id?: string }>((f, t) => supabase.from('saldo_estoque').select('insumo_id,custo_medio,loja_id').eq('tenant_id', tenantId).order('id').range(f, t)) })
  // histórico de movimentos ATÉ o fim do período → custo médio reconstruído NA DATA (custo do mês, não o de hoje)
  const { data: engEntradas = [] } = useQuery({ queryKey: ['eng-ent', tenantId, ate], enabled: on && !!ate, queryFn: () => fetchAll<Mov>((f, t) => supabase.from('entradas_estoque_vivas').select('insumo_id,quantidade,custo_unitario,loja_id,criado_em').eq('tenant_id', tenantId).lt('criado_em', inicioDiaSeguinteUtc(ate)).order('criado_em').order('id').range(f, t)) })
  const { data: engSaidas = [] } = useQuery({ queryKey: ['eng-sai', tenantId, ate], enabled: on && !!ate, queryFn: () => fetchAll<Mov>((f, t) => supabase.from('saidas_estoque_vivas').select('insumo_id,quantidade,loja_id,criado_em').eq('tenant_id', tenantId).lt('criado_em', inicioDiaSeguinteUtc(ate)).order('criado_em').order('id').range(f, t)) })
  const hist = useCustoSituacaoNaData(tenantId, de, ate)

  const prodByCod = useMemo(() => { const m = new Map<string, string>(); engProdutos.forEach((p) => { const c = (p.codigo_pdv || '').trim(); if (c) m.set(c, p.id) }); return m }, [engProdutos])
  const nomesProd = useMemo(() => Object.fromEntries(engProdutos.map((p) => [p.id, p.nome || 'produto'])), [engProdutos])
  const fichaByProduto = useMemo(() => { const m = new Map<string, FichaEng>(); engFichas.forEach((f) => { if (f.produto_id) m.set(f.produto_id, f) }); return m }, [engFichas])
  const antesDoHistorico = !!de && de < INICIO_HISTORICO_CUSTO   // algum dia do período é anterior ao histórico
  const toItens = (c: Comp): FichaItem[] => (c.itens || []).map((it) => ({ insumo_id: it.insumo_id || undefined, produto_id: it.produto_id, quantidade_g: it.quantidade_g }))
  const processados = useMemo(() => new Set(engFichas.filter((f) => f.insumo_vinculado_id).map((f) => f.insumo_vinculado_id as string)), [engFichas])
  const nomes = useMemo(() => Object.fromEntries(engInsumos.map((i) => [i.id, i.nome || 'ingrediente'])), [engInsumos])
  const inativos = useMemo(() => new Set(engInsumos.filter((i) => i.ativo === false).map((i) => i.id)), [engInsumos])
  // linha do tempo do custo médio POR LOJA (calculada uma vez; cada dia = busca binária)
  const linhaPorLoja = useMemo(() => {
    const ent: Record<string, Mov[]> = {}, sai: Record<string, Mov[]> = {}
    engEntradas.forEach((e) => { const k = e.loja_id || ''; (ent[k] = ent[k] || []).push(e) })
    engSaidas.forEach((x) => { const k = x.loja_id || ''; (sai[k] = sai[k] || []).push(x) })
    const cache = new Map<string, ReturnType<typeof linhaDoTempoCusto>>()
    return (loja: string) => { let f = cache.get(loja); if (!f) { f = linhaDoTempoCusto(ent[loja] || [], sai[loja] || []); cache.set(loja, f) } return f }
  }, [engEntradas, engSaidas])
  const semAlertas = useMemo(() => new Map(), [])

  // receita de cada ficha NO DIA: versão vigente quando existe; senão a atual (marcada)
  const receitaDia = useMemo(() => {
    const cache = new Map<string, Map<string, { comp: Comp; atual: boolean }>>()
    return (dia: string) => {
      let m = cache.get(dia); if (m) return m
      m = new Map(); const vd = hist.versaoDia(dia)
      engFichas.forEach((f) => {
        const c = vd.get(f.id)?.composicao as Comp | undefined
        if (c && Array.isArray(c.itens)) m!.set(f.id, { comp: { ...c, status: c.status ?? f.status }, atual: false })
        else m!.set(f.id, { comp: { itens: f.itens_ficha || [], rendimento_porcoes: f.rendimento_porcoes, insumo_vinculado_id: f.insumo_vinculado_id, rendimento_receita_g: f.rendimento_receita_g, status: f.status }, atual: true })
      })
      cache.set(dia, m); return m
    }
  }, [engFichas, hist])
  // combos/meia porção descem para a receita DO DIA do produto base (prefere ficha ativa; arquivada só se for a única)
  const fichasDia = useMemo(() => {
    const cache = new Map<string, FichasByProduto>()
    return (dia: string) => {
      let m = cache.get(dia); if (m) return m
      m = new Map(); const rd = receitaDia(dia); const pri = new Map<string, number>()
      engFichas.forEach((f) => {
        const r = rd.get(f.id); if (!f.produto_id || !r) return
        const p = prioridadeFicha(r.comp.status); if (pri.has(f.produto_id) && pri.get(f.produto_id)! <= p) return
        pri.set(f.produto_id, p)
        m!.set(f.produto_id, { itens: toItens(r.comp), rendimento_porcoes: r.comp.rendimento_porcoes || 1, insumo_vinculado_id: r.comp.insumo_vinculado_id, rendimento_receita_g: r.comp.rendimento_receita_g, status: r.comp.status })
      })
      cache.set(dia, m); return m
    }
  }, [engFichas, receitaDia])

  // custo de 1 porção do produto vendido NUM DIA, numa loja — com situação. Cache por (loja, produto, dia).
  const custoNoDia = useMemo(() => {
    const cache = new Map<string, CustoRes | null>()
    return (pid: string, ficha: FichaEng, loja: string, dia: string): CustoRes | null => {
      const key = loja + '|' + pid + '|' + dia
      if (cache.has(key)) return cache.get(key)!
      const rec = receitaDia(dia).get(ficha.id)
      const itens = rec ? toItens(rec.comp) : []
      if (!rec || !itens.length) { cache.set(key, null); return null }
      const linha = linhaPorLoja(loja)
      const ctx: SitCtx = {
        base: { insumos: engInsumos, saldos: engSaldos, strictLoja: true },
        custoMedioData: (insumoId) => linha(insumoId, dia),
        processados, teorico: hist.teoricoDia(dia), alertas: semAlertas, nomes, inativos, historico: true, antesHistorico: dia < INICIO_HISTORICO_CUSTO,
      }
      let r = custoFichaSituacao(itens, rec.comp.rendimento_porcoes || 1, [loja], ctx, fichasDia(dia), new Set([pid]), nomesProd)
      // receita sem versão na data: registrada sempre; antes de 10/12 é limitação do histórico (só rodapé, sem ícone)
      if (rec.atual) r = juntarSituacoes([r, { valor: 0, conds: ['receita_atual'], notas: [{ cond: 'receita_atual', texto: 'Receita sem versão registrada na data — usa a receita atual', ...(dia < INICIO_HISTORICO_CUSTO ? { historica: true } : {}) }] }], r.valor)
      cache.set(key, r); return r
    }
  }, [receitaDia, linhaPorLoja, engInsumos, engSaldos, processados, hist, semAlertas, nomes, inativos, fichasDia, nomesProd])

  // custo unitário do PERÍODO = média dos custos de cada dia, ponderada pela quantidade vendida no dia
  const custoDe = useMemo(() => {
    const cache = new Map<string, CustoRes | null>()
    return (codigo: string | number | null | undefined, lojaId: string | null | undefined, dias: Record<string, number> | undefined): CustoRes | null => {
      const pid = prodByCod.get(String(codigo ?? '').trim())
      const ficha = pid ? fichaByProduto.get(pid) : undefined
      if (!pid || !ficha || !dias) return null
      const loja = lojaId || ''
      const key = loja + '|' + pid
      if (cache.has(key)) return cache.get(key)!
      const ent = Object.entries(dias)
      const pesoTotal = ent.reduce((a, [, q]) => a + Math.abs(q), 0)
      let soma = 0, pesos = 0; const partes: (CustoRes | null)[] = []
      ent.forEach(([dia, q]) => {
        const r = custoNoDia(pid, ficha, loja, dia); partes.push(r)
        if (!r) return
        const w = pesoTotal > 0 ? Math.abs(q) : 1
        soma += r.valor * w; pesos += w
      })
      const valida = partes.filter(Boolean) as CustoRes[]
      const out = valida.length ? juntarSituacoes(valida, pesos > 0 ? soma / pesos : 0) : null
      cache.set(key, out); return out
    }
  }, [prodByCod, fichaByProduto, custoNoDia])

  return { custoDe, antesDoHistorico, erro: hist.erro }
}
