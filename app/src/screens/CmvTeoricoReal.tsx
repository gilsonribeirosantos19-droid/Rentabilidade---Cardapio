import { useMemo, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useQuery } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'
import { custoDoInsumo } from '../lib/cost'
import { SearchSelect } from '../components/SearchSelect'
import { downloadCsv } from '../lib/csv'
import { brlZero as brl } from '../lib/format'
import { useFechamentoVigente, oficialDoPeriodo, competenciaExata, mesBR } from '../lib/fechamentoOficial'
import './cmv.css'
import { inicioDiaUtc, inicioDiaSeguinteUtc, diaLocal } from '../lib/date'
import { PeriodoSelect } from '../components/PeriodoSelect'

type Insumo = { id: string; nome?: string; categoria?: string; unidade_medida?: string; unidade_compra?: string; rendimento_pct?: number }
type ItemFicha = { ficha_id: string; insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number }
type Ficha = { id: string; rendimento_porcoes?: number; produto_id?: string | null; insumo_vinculado_id?: string | null; rendimento_receita_g?: number | null; itens_ficha?: ItemFicha[] }
type Venda = { ficha_id?: string; produto_id?: string; quantidade?: number; valor_total?: number; loja_id?: string | null }
type ProdMin = { id: string; codigo_pdv?: string | null; nome?: string }
type IcoVenda = { produto_id?: number | string; qtd?: number; faturado?: number; loja_id?: string | null; ficha_id?: string | null }
type Rec = { loja_id?: string | null; faturado?: number; data?: string; status?: string }
type Saida = { insumo_id: string; quantidade?: number; tipo?: string; loja_id?: string | null; criado_em?: string }
type Mov = { insumo_id: string; quantidade?: number; custo_unitario?: number; loja_id?: string | null; criado_em?: string; created_at?: string }
type Saldo = { insumo_id: string; loja_id?: string | null; custo_medio?: number }

const brlSigned = (v: number) => (v >= 0 ? '+' : '-') + 'R$ ' + Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fq = (v: number) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const getStatus = (pct: number): 'critico' | 'atencao' | 'ok' => { const a = Math.abs(pct); return a > 15 ? 'critico' : a > 5 ? 'atencao' : 'ok' }

function periodoRange(tipo: string): { de: string; ate: string } | null {
  const d = new Date()
  if (tipo === 'mes_atual') return { de: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`, ate: d.toLocaleDateString('en-CA') }
  if (tipo === 'mes_anterior') { const p = new Date(d.getFullYear(), d.getMonth() - 1, 1); const l = new Date(d.getFullYear(), d.getMonth(), 0); return { de: `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}-01`, ate: l.toLocaleDateString('en-CA') } }
  return null
}

// competências (YYYY-MM) cobertas pelo período — p/ o fallback na tabela mensal icomanda_vendas
function compsRange(de: string, ate: string): string[] {
  const out: string[] = []
  if (!de || !ate) return out
  let [y, m] = de.slice(0, 7).split('-').map(Number)
  const [ey, em] = ate.slice(0, 7).split('-').map(Number)
  let guard = 0
  while ((y < ey || (y === ey && m <= em)) && guard++ < 60) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++ } }
  return out
}

const PERIODO_OPTS = ['Personalizado', 'Mês Atual', 'Mês Anterior']
const PERIODO_TIPO: Record<string, string> = { 'Personalizado': 'periodo', 'Mês Atual': 'mes_atual', 'Mês Anterior': 'mes_anterior' }

export function CmvTeoricoReal() {
  const { tenantId } = useAuth()
  const { lojaId, cdIds, lojasVenda } = useLoja()
  const { data: vigentes = [] } = useFechamentoVigente(tenantId)
  const ini = periodoRange('mes_atual')!
  const [de, setDe] = useState(ini.de)
  const [ate, setAte] = useState(ini.ate)
  const [periodoSel, setPeriodoSel] = useState('Mês Atual')
  const [cat, setCat] = useState('')
  const [buscaIns, setBuscaIns] = useState('')
  const [apenasDiv, setApenasDiv] = useState(false)
  const { toast, setToast, showToast } = useToastTipo(3200)
  // modal de detalhe: quais produtos consumiram (teórico) um insumo
  const [detIns, setDetIns] = useState<{ nome: string; un: string; det: { nome: string; qtdVend: number; qtd: number; custo: number }[]; qTot: number; cTot: number } | null>(null)

  // grupos p/ o filtro (categorias distintas dos insumos)
  const { data: grupos = [] } = useQuery({
    queryKey: ['cmv-grupos', tenantId], enabled: !!tenantId,
    queryFn: async () => {
      const { data } = await supabase.from('insumos').select('categoria').eq('tenant_id', tenantId)
      return [...new Set((data ?? []).map((i: { categoria?: string }) => i.categoria).filter(Boolean))].sort() as string[]
    },
  })

  const { data, isFetching, refetch, dataUpdatedAt } = useQuery({
    queryKey: ['cmv', tenantId, de, ate, cat], enabled: !!tenantId && !!de && !!ate,
    queryFn: async () => {
      const catEq = (q: any) => cat ? q.eq('categoria', cat) : q
      const comps = compsRange(de, ate)   // meses do período, p/ o fallback mensal
      const [recebimento, vendas, fichas, insumos, saldos, entradas, saidas, produtos, icomandaVendas, icomandaVendasMes] = await Promise.all([
        // Faturamento = CAIXA (recebimento_vendas, 'processado'), a MESMA fonte exata da tela "Vendas por dia"/Fechamento.
        fetchAll<Rec>((f, t) => supabase.from('recebimento_vendas').select('loja_id,faturado,data,status').eq('tenant_id', tenantId).eq('status', 'processado').gte('data', de).lte('data', ate).order('loja_id').order('data').range(f, t)).catch(() => [] as Rec[]),
        // vendas_item NÃO é mais usado no CMV: a fonte única virou vendas_produto_dia (iComanda + Saipos).
        // Placeholder [] só p/ manter o shape do Promise.all.
        Promise.resolve([] as Venda[]),
        // FIX (CMV zerava em tenant com muitas fichas): embute os itens_ficha na busca (join no banco).
        // Antes os itens vinham por .in('ficha_id',[todos os ids]) — no Sushi PN (837 fichas) a URL
        // estourava (~30KB), a query falhava e o .catch ZERAVA o CMV silenciosamente. O embed escala.
        fetchAll<Ficha>((f, t) => supabase.from('fichas_tecnicas').select('id,rendimento_porcoes,produto_id,insumo_vinculado_id,rendimento_receita_g,itens_ficha(ficha_id,insumo_id,produto_id,quantidade_g)').eq('tenant_id', tenantId).eq('status', 'ativa').order('id').range(f, t)),
        fetchAll<Insumo>((f, t) => catEq(supabase.from('insumos').select('id,nome,categoria,unidade_medida,unidade_compra,rendimento_pct').eq('tenant_id', tenantId).eq('ativo', true)).order('nome').order('id').range(f, t)),
        fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('insumo_id,loja_id,custo_medio').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)),
        // C2: o custo médio "até a data" agora vem PRONTO do banco (RPC custo_medio_ate — ver query cmRows
        // abaixo), com paridade verificada. Não baixamos mais o histórico inteiro de entradas pro navegador.
        // `entradas` fica vazio só p/ manter o shape do Promise.all.
        Promise.resolve([] as Mov[]),
        // saídas: só o PERÍODO [de, ate] (usado no consumo REAL). O custo médio já não depende delas aqui.
        fetchAll<Saida>((f, t) => supabase.from('saidas_estoque_vivas').select('insumo_id,quantidade,tipo,loja_id,criado_em').eq('tenant_id', tenantId).gte('criado_em', inicioDiaUtc(de)).lt('criado_em', inicioDiaSeguinteUtc(ate)).order('criado_em').order('id').range(f, t)).catch(() => [] as Saida[]),
        // de-para: produtos (código PDV) + vendas do iComanda POR DIA (icomanda_vendas_dia) p/ o consumo teórico
        // (antes era a tabela mensal por competência; agora usa a diária, respeitando o intervalo exato De→Até)
        fetchAll<ProdMin>((f, t) => supabase.from('produtos').select('id,codigo_pdv,nome').eq('tenant_id', tenantId).order('id').range(f, t)).catch(() => [] as ProdMin[]),
        fetchAll<IcoVenda>((f, t) => supabase.from('vendas_produto_dia').select('produto_id,qtd,faturado,loja_id,data,ficha_id').eq('tenant_id', tenantId).gte('data', de).lte('data', ate).order('loja_id').order('data').order('produto_id').range(f, t)).catch(() => [] as IcoVenda[]),
        // FALLBACK mensal: se a tabela diária ainda não estiver preenchida, usa icomanda_vendas por competência
        comps.length ? fetchAll<IcoVenda>((f, t) => supabase.from('icomanda_vendas').select('produto_id,qtd,faturado,loja_id,competencia').eq('tenant_id', tenantId).in('competencia', comps).order('loja_id').order('competencia').order('produto_id').range(f, t)).catch(() => [] as IcoVenda[]) : Promise.resolve([] as IcoVenda[]),
      ])
      // itens já vêm embutidos na busca de fichas (embed acima) — sem .in() gigante estourando a URL
      const itensFicha = fichas.flatMap((f) => f.itens_ficha ?? [])
      return { recebimento, vendas, fichas, itensFicha, insumos, saldos, entradas, saidas, produtos, icomandaVendas, icomandaVendasMes }
    },
  })

  // C2: custo médio de cada insumo ATÉ a data-fim, calculado NO BANCO (mesma lógica do lib/cost.ts,
  // paridade conferida). p_loja segue a loja selecionada (null = Todas → mistura só as unidades de VENDA:
  // p_so_venda ignora as unidades CD — regra por finalidade, 10/12).
  // Refaz só ao trocar tenant/data-fim/loja — não recarrega fichas/vendas.
  const { data: cmRows = [] } = useQuery({
    queryKey: ['cmv-cm', tenantId, ate, lojaId], enabled: !!tenantId && !!ate,
    queryFn: async () => {
      const { data } = await supabase.rpc('custo_medio_ate', { p_tenant: tenantId, p_ate: ate, p_loja: lojaId || null, p_so_venda: !lojaId })
      return (data ?? []) as { insumo_id: string; custo_medio: number }[]
    },
  })

  const calc = useMemo(() => {
    if (!data) return null
    // "Todas" = só unidades de VENDA (CD fica fora do CMV teórico sobre vendas — regra por finalidade)
    const byLoja = <T extends { loja_id?: string | null }>(arr: T[]) => lojaId ? arr.filter((x) => (x.loja_id || null) === lojaId) : arr.filter((x) => !cdIds.has(x.loja_id || ''))
    // de-para: código PDV do produto → produto → ficha; vendas do iComanda viram "venda" c/ ficha_id
    const prodByCod = new Map<string, string>()
    data.produtos.forEach((p) => { const c = (p.codigo_pdv ?? '').toString().trim(); if (c) prodByCod.set(c, p.id) })
    const fichaIdByProduto = new Map<string, string>()
    data.fichas.forEach((f) => { if (f.produto_id) fichaIdByProduto.set(f.produto_id, f.id) })
    // diária se já tiver dados; senão cai na mensal (evita CMV Teórico zerado enquanto a diária não é preenchida)
    const icoRaw = data.icomandaVendas.length ? data.icomandaVendas : data.icomandaVendasMes
    const icoVendas: Venda[] = icoRaw.map((v) => {
      // Saipos já traz ficha_id direto; iComanda mapeia produto_id(=código PDV) → produto → ficha
      const pid = prodByCod.get(String(v.produto_id ?? '').trim())
      const fid = (v.ficha_id as string) || (pid ? fichaIdByProduto.get(pid) : undefined)
      return fid ? { ficha_id: fid, quantidade: Number(v.qtd) || 0, valor_total: Number(v.faturado) || 0, loja_id: (v.loja_id as string) ?? null } : null
    }).filter(Boolean) as Venda[]
    // fonte ÚNICA de vendas = vendas_produto_dia (iComanda + Saipos), já com loja_id → filtra por loja normalmente
    const vendas = byLoja(icoVendas)
    const saidas = byLoja(data.saidas)
    const saldos = byLoja(data.saldos)
    const { insumos, fichas, itensFicha } = data
    // C2: custo médio (por insumo) já pronto do banco, pra a loja selecionada. Fallback (saldo/preço) se vier 0.
    const cmMap = new Map(cmRows.map((r) => [r.insumo_id, Number(r.custo_medio) || 0]))

    // Faturamento = CAIXA (recebimento_vendas, 'processado') — valor EXATO, igual à tela "Vendas por dia"
    // e ao Fechamento. Filtra pela loja selecionada (byLoja). Fallback = soma das vendas por produto,
    // só se o caixa não estiver preenchido (nunca zera).
    const recebimento = byLoja(data.recebimento)
    const recFat = recebimento.reduce((s, r) => s + (r.faturado || 0), 0)
    const vendaFat = vendas.reduce((s, v) => s + (v.valor_total || 0), 0)
    const totalFat = recFat > 0 ? recFat : vendaFat

    // mapas p/ EXPLOSÃO recursiva: processado tem ficha própria (insumo_vinculado_id) e
    // meia porção/combo aponta pra outro produto (produto_id). Descemos até o insumo CRU —
    // é o que bate com o consumo real do estoque (que é sempre insumo cru).
    const fichaById = new Map<string, Ficha>()
    fichas.forEach((f) => fichaById.set(f.id, f))
    const itensByFicha = new Map<string, ItemFicha[]>()
    itensFicha.forEach((it) => { const a = itensByFicha.get(it.ficha_id); if (a) a.push(it); else itensByFicha.set(it.ficha_id, [it]) })
    // insumo processado -> ficha que o produz (+ rendimento em g da receita)
    const fichaByInsumoVinc = new Map<string, { fid: string; rendG: number }>()
    fichas.forEach((f) => { if (f.insumo_vinculado_id && Number(f.rendimento_receita_g) > 0) fichaByInsumoVinc.set(f.insumo_vinculado_id, { fid: f.id, rendG: Number(f.rendimento_receita_g) }) })

    const teoMap: Record<string, number> = {}
    // DETALHE da explosão: por insumo cru, quanto (g líquidos) veio de cada PRODUTO vendido (ficha topo).
    const detalhe: Record<string, Map<string, number>> = {}   // insumo_id -> (fichaTopo -> g líquidos)
    const nomeByFicha = new Map<string, string>()             // fichaTopo -> nome do produto
    const qtdVendByFicha = new Map<string, number>()          // fichaTopo -> qtd vendida no período
    const prodNomeById = new Map<string, string>()
    data.produtos.forEach((p) => { if (p.nome) prodNomeById.set(p.id, p.nome) })
    // acumula consumo de insumo CRU (g) de uma ficha, com um fator de escala. 'root' = ficha do
    // produto vendido (topo), pra saber QUEM consumiu. 'seen' clonado por ramo evita loop infinito.
    const explode = (fid: string, factor: number, seen: Set<string>, root: string) => {
      if (!factor || seen.has(fid)) return
      const s2 = new Set(seen); s2.add(fid)
      for (const it of itensByFicha.get(fid) || []) {
        if (it.produto_id) {                                                // meia porção / combo → prato base × multiplicador
          const bf = fichaIdByProduto.get(it.produto_id)
          if (bf) explode(bf, factor * (it.quantidade_g || 0) / (fichaById.get(bf)?.rendimento_porcoes || 1), s2, root)
          continue
        }
        const proc = it.insumo_id ? fichaByInsumoVinc.get(it.insumo_id) : undefined
        if (proc) { explode(proc.fid, factor * (it.quantidade_g || 0) / proc.rendG, s2, root); continue }  // processado → abre a ficha dele
        if (it.insumo_id) {                                                 // insumo cru
          const g = factor * (it.quantidade_g || 0)
          teoMap[it.insumo_id] = (teoMap[it.insumo_id] || 0) + g
          const m = detalhe[it.insumo_id] || (detalhe[it.insumo_id] = new Map())
          m.set(root, (m.get(root) || 0) + g)
        }
      }
    }
    vendas.forEach((v) => {
      const fid = v.ficha_id || v.produto_id; if (!fid) return
      const f = fichaById.get(fid); if (!f) return
      qtdVendByFicha.set(fid, (qtdVendByFicha.get(fid) || 0) + (v.quantidade || 0))
      if (!nomeByFicha.has(fid)) nomeByFicha.set(fid, prodNomeById.get(f.produto_id || '') || '(sem produto)')
      explode(fid, (v.quantidade || 0) / (f.rendimento_porcoes || 1), new Set(), fid)
    })
    // consumo REAL = saídas de consumo/produção DENTRO do período (as saídas vêm do histórico
    // todo p/ o custo médio; aqui recorta só [de, ate]).
    const inPer = (m: { criado_em?: string }) => { const d = diaLocal(m.criado_em); return d >= de && d <= ate }   // data LOCAL (Brasil), não UTC
    const realMap: Record<string, number> = {}
    saidas.filter((s) => ['consumo', 'producao'].includes(s.tipo || '') && inPer(s)).forEach((s) => { realMap[s.insumo_id] = (realMap[s.insumo_id] || 0) + (s.quantidade || 0) })

    const ctx = { saldos, insumos }   // só p/ fallback (saldo/preço); o custo médio vem do cmMap (C2)
    const rows = insumos.filter((i) => teoMap[i.id] || realMap[i.id]).map((i) => {
      const un = (i.unidade_medida || i.unidade_compra || 'un').toLowerCase()
      const disc = un === 'un' || un === 'pct' || un === 'cx'                 // discreta: sem aproveitamento
      const div = un === 'kg' || un === 'litro' ? 1000 : 1
      const rend = disc ? 1 : ((i.rendimento_pct || 100) / 100)              // aproveitamento só p/ peso
      // quantidade teórica em BRUTO (o que sai do estoque) = líquido da ficha ÷ aproveitamento → comparável ao real
      const qTeo = ((teoMap[i.id] || 0) / div) / rend
      const qReal = realMap[i.id] || 0
      const cmSrv = cmMap.get(i.id) || 0
      const cm = cmSrv > 0 ? cmSrv : custoDoInsumo(i.id, null, ctx)   // C2: custo médio do banco; fallback saldo/preço se vier 0 (nunca zera)
      const cTeo = qTeo * cm                                                 // qTeo já é bruto → custo = bruto × custo unitário (mesmo valor de antes)
      const cReal = qReal * cm
      const dQtd = qReal - qTeo
      const dPct = qTeo > 0 ? dQtd / qTeo * 100 : 0
      const imp = cReal - cTeo
      // quebra por PRODUTO (teórico): g líquidos → bruto (÷div ÷rend), pra somar igual ao qTeo.
      const dm = detalhe[i.id]
      const det = dm ? [...dm.entries()].map(([fid, gL]) => { const qb = (gL / div) / rend; return { nome: nomeByFicha.get(fid) || '(sem produto)', qtdVend: qtdVendByFicha.get(fid) || 0, qtd: qb, custo: qb * cm } }).filter((x) => x.qtd > 1e-9).sort((a, b) => b.qtd - a.qtd) : []
      return { i, un, qTeo, qReal, cTeo, cReal, dQtd, dPct, imp, st: getStatus(dPct), det }
    })

    const totalTeo = rows.reduce((s, r) => s + r.cTeo, 0)
    const totalReal = rows.reduce((s, r) => s + r.cReal, 0)
    const dif = totalReal - totalTeo
    const divPct = totalTeo > 0 ? dif / totalTeo * 100 : 0
    const insAll = rows.length
    const comDiv = rows.filter((r) => r.qTeo > 0 && Math.abs(r.dPct) > 5).length
    return { totalFat, totalTeo, totalReal, dif, divPct, insAll, comDiv, rows }
  }, [data, cmRows, lojaId, cdIds, de, ate])

  // Mês fechado → o "Real" do comparativo é o CMV OFICIAL da versão vigente (regra 26/12). Linhas por insumo seguem pelas saídas.
  const oficial = useMemo(() => oficialDoPeriodo(vigentes, competenciaExata(de, ate), lojaId ? [lojaId] : lojasVenda.map((l) => l.id)), [vigentes, de, ate, lojaId, lojasVenda])
  const kb = useMemo(() => {
    if (!calc) return null
    if (oficial.tipo !== 'oficial') return { fat: calc.totalFat, real: calc.totalReal, dif: calc.dif, divPct: calc.divPct }
    const dif = oficial.cmv - calc.totalTeo
    return { fat: oficial.faturamento, real: oficial.cmv, dif, divPct: calc.totalTeo > 0 ? dif / calc.totalTeo * 100 : 0 }
  }, [calc, oficial])

  const rows = useMemo(() => {
    if (!calc) return []
    let r = calc.rows
    if (apenasDiv) r = r.filter((x) => Math.abs(x.dPct) > 5)
    const q = buscaIns.trim().toLowerCase()
    if (q) r = r.filter((x) => (x.i.nome || '').toLowerCase().includes(q))
    return [...r].sort((a, b) => Math.abs(b.dPct) - Math.abs(a.dPct))
  }, [calc, apenasDiv, buscaIns])

  const foot = useMemo(() => {
    const tTeo = rows.reduce((s, r) => s + r.cTeo, 0)
    const tReal = rows.reduce((s, r) => s + r.cReal, 0)
    const tDQ = rows.reduce((s, r) => s + r.dQtd, 0)
    const sumQTeo = rows.reduce((s, r) => s + r.qTeo, 0)
    const tPct = sumQTeo > 0 ? tDQ / sumQTeo * 100 : 0
    const tImp = tReal - tTeo
    const crit = rows.filter((r) => r.st === 'critico').length
    const okC = rows.filter((r) => r.st === 'ok').length
    const atenC = rows.filter((r) => r.st === 'atencao').length
    return { tTeo, tReal, tDQ, tPct, tImp, crit, okC, atenC }
  }, [rows])

  const setPeriodo = (label: string) => { const l = label || 'Personalizado'; setPeriodoSel(l); const p = periodoRange(PERIODO_TIPO[l]); if (p) { setDe(p.de); setAte(p.ate) } else { setDe(''); setAte('') } }

  const exportCSV = () => {
    if (!calc) { showToast('Calcule primeiro.', 'err'); return }
    const head = ['Insumo', 'UN', 'Qtd Teo', 'Custo Teo', 'Qtd Real', 'Custo Real', 'Dif Qtd', 'Dif%', 'Impacto', 'Status']
    const linhas = calc.rows.map((r) => [r.i.nome ?? '', r.un, +r.qTeo.toFixed(3), +r.cTeo.toFixed(2), +r.qReal.toFixed(3), +r.cReal.toFixed(2), +r.dQtd.toFixed(3), +r.dPct.toFixed(1), +r.imp.toFixed(2), r.st])
    downloadCsv(`cmv_${de}_${ate}.csv`, [head, ...linhas])
  }

  const ultimo = dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleDateString('pt-BR') + ' ' + new Date(dataUpdatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '—'

  return (
    <div className="cmv-screen">
      <div className="ds-filterbar">
        <div className="ds-field" style={{ minWidth: 130 }}>
          <label>Período</label>
          <PeriodoSelect value={periodoSel} options={PERIODO_OPTS} onChange={setPeriodo} />
        </div>
        <div className="ds-field"><label>De</label><input type="date" className="field" value={de} onChange={(e) => { setDe(e.target.value); setPeriodoSel('Personalizado') }} /></div>
        <div className="ds-field"><label>Até</label><input type="date" className="field" value={ate} onChange={(e) => { setAte(e.target.value); setPeriodoSel('Personalizado') }} /></div>
        <div className="ds-field" style={{ minWidth: 130 }}>
          <label>Grupo</label>
          <SearchSelect value={cat} options={grupos} placeholder="Todos os grupos" onChange={(v) => setCat(v)} />
        </div>
        <div className="ds-field" style={{ minWidth: 160 }}><label>Insumo</label><input className="field" placeholder="Buscar insumo..." value={buscaIns} onChange={(e) => setBuscaIns(e.target.value)} /></div>
        <div className="ds-field">
          <label>Mostrar</label>
          <div className="tog-wrap">
            <label className="tog"><input type="checkbox" checked={apenasDiv} onChange={(e) => setApenasDiv(e.target.checked)} /><span className="tog-sl" /></label>
            <span style={{ fontSize: 13, fontWeight: 500, color: '#0f172a', whiteSpace: 'nowrap' }}>Apenas divergências</span>
          </div>
        </div>
        <div className="ds-actions">
          <button className="btn-primary" onClick={() => refetch()}>{isFetching ? 'Calculando…' : 'Calcular'}</button>
          <button className="btn-ghost" onClick={exportCSV}>Exportar CSV</button>
        </div>
      </div>

      <div className="kbar">
        <div className="it"><span className="k">Faturamento</span><span className="v">{brl(kb?.fat)}</span></div>
        <div className="it"><span className="k">CMV Teórico</span><span className="v">{brl(calc?.totalTeo)}</span></div>
        <div className="it" data-cmv-real={oficial.tipo}><span className="k">{oficial.tipo === 'oficial' ? 'CMV Real (oficial)' : 'CMV Real (provisório)'}</span><span className="v">{brl(kb?.real)}</span></div>
        <div className="it"><span className="k">Diferença</span><span className="v" style={{ color: (kb?.dif ?? 0) > 0 ? '#e11d48' : (kb?.dif ?? 0) < 0 ? '#16a34a' : '#0f172a' }}>{kb ? (kb.dif >= 0 ? '+' : '') + brl(kb.dif) : 'R$ 0,00'}</span></div>
        <div className="it"><span className="k">Divergência</span><span className="v" style={{ color: Math.abs(kb?.divPct ?? 0) > 10 ? '#e11d48' : Math.abs(kb?.divPct ?? 0) > 5 ? '#f97316' : '#16a34a' }}>{(kb && kb.divPct >= 0 ? '+' : '') + (kb?.divPct ?? 0).toFixed(1)}%</span></div>
        <div className="it"><span className="k">Prod. c/ divergência</span><span className="v" style={{ color: '#f97316' }}>{calc?.comDiv ?? 0} / {calc?.insAll ?? 0}</span></div>
      </div>
      <div data-cmv-fonte={oficial.tipo} style={{ fontSize: 12, color: '#475569', margin: '-4px 2px 8px' }}>
        {oficial.tipo === 'oficial'
          ? <>CMV Real e faturamento = <b>fechamento oficial de {mesBR(oficial.competencia)}</b> ({oficial.versoes.length === 1 ? 'versão vigente ' + oficial.versoes[0].numero : 'versões vigentes de ' + oficial.versoes.length + ' lojas'}).</>
          : oficial.tipo === 'parcial'
            ? <>Provisório: {mesBR(oficial.competencia)} fechado em {oficial.fechadas} de {oficial.total} lojas — o oficial só aparece com todas fechadas. CMV Real = saídas do período × custo médio.</>
            : <>Provisório: CMV Real = saídas do período × custo médio. O oficial aparece quando o período for um mês inteiro já fechado.</>}
      </div>

      <div className="tbl-card">
        <div data-aviso-linhas style={{ padding: '8px 12px', fontSize: 12, color: '#334155', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
          <b>As linhas abaixo não são o detalhamento do CMV oficial.</b> Mostram o consumo pelas saídas lançadas (movimento) × custo médio. O CMV oficial é apurado por inventário (estoque inicial + compras ± transferências − estoque final) e o detalhe por item fica no Fechamento de Custo.
        </div>
        <div className="tbl-scroll">
          <table>
            <thead>
              <tr className="th-main">
                <th rowSpan={2} style={{ width: 280 }}>Insumo</th>
                <th rowSpan={2} style={{ width: 40 }}>UN.</th>
                <th colSpan={2} style={{ textAlign: 'center', borderLeft: '1px solid rgba(255,255,255,.12)' }}>Consumo Teórico (Ficha)</th>
                <th colSpan={2} style={{ textAlign: 'center', borderLeft: '1px solid rgba(255,255,255,.12)' }}>Consumo pelas saídas (movimento)</th>
                <th rowSpan={2} style={{ textAlign: 'center', borderLeft: '1px solid rgba(255,255,255,.12)', width: 90 }}>%</th>
                <th colSpan={2} style={{ textAlign: 'center', borderLeft: '1px solid rgba(255,255,255,.12)' }}>Diferença</th>
              </tr>
              <tr className="th-sub">
                <th style={{ borderLeft: '1px solid rgba(255,255,255,.06)' }}>Quantidade</th><th>Custo (R$)</th>
                <th style={{ borderLeft: '1px solid rgba(255,255,255,.06)' }}>Quantidade</th><th>Custo (R$)</th>
                <th style={{ borderLeft: '1px solid rgba(255,255,255,.06)' }}>Quantidade</th><th>Impacto (R$)</th>
              </tr>
            </thead>
            <tbody>
              {isFetching && !calc
                ? <tr><td colSpan={9} className="empty">Calculando…</td></tr>
                : !rows.length
                  ? <tr><td colSpan={9} className="empty">Nenhum insumo com dados no período</td></tr>
                  : rows.map((r) => {
                    const sign = r.dQtd >= 0 ? '+' : '', psign = r.dPct >= 0 ? '+' : '', isign = r.imp >= 0 ? '+' : ''
                    return (
                      <tr key={r.i.id}>
                        <td><button type="button" title="Ver quais produtos consumiram (teórico)" onClick={() => setDetIns({ nome: r.i.nome || '', un: r.un, det: r.det, qTot: r.qTeo, cTot: r.cTeo })} style={{ background: 'none', border: 0, padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' }}>{r.i.nome}</button></td>
                        <td style={{ color: '#64748b' }}>{r.un}</td>
                        <td className="r mono">{fq(r.qTeo)}</td>
                        <td className="r mono">{brl(r.cTeo)}</td>
                        <td className="r mono">{fq(r.qReal)}</td>
                        <td className="r mono">{brl(r.cReal)}</td>
                        <td className="c">
                          <div style={{ fontFamily: 'var(--font-num)', fontSize: 12, fontWeight: 700, color: '#0f172a' }}>{psign}{r.dPct.toFixed(1)}%</div>
                        </td>
                        <td className="r mono" style={{ fontWeight: 600 }}>{sign}{fq(r.dQtd)}</td>
                        <td className="r mono" style={{ fontWeight: 600 }}>{isign}{brl(Math.abs(r.imp))}</td>
                      </tr>
                    )
                  })}
            </tbody>
            {rows.length > 0 && <tfoot>
              <tr>
                <td>TOTAL GERAL</td><td>—</td>
                <td /><td className="r mono">{brl(foot.tTeo)}</td>
                <td /><td className="r mono">{brl(foot.tReal)}</td>
                <td className="c" style={{ fontFamily: 'var(--font-num)' }}>{(foot.tPct >= 0 ? '+' : '') + foot.tPct.toFixed(1)}%</td>
                <td className="r mono">{(foot.tDQ >= 0 ? '+' : '') + fq(foot.tDQ)}</td>
                <td className="r mono">{brlSigned(foot.tImp)}</td>
              </tr>
            </tfoot>}
          </table>
        </div>
      </div>

      <div className="bottom-row">
        <div className="bottom-left">
          <div style={{ fontSize: 10, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 10 }}>Resumo das Divergências</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 13, color: '#64748b' }}>Impacto financeiro total: <strong style={{ color: foot.tImp >= 0 ? '#e11d48' : '#16a34a', fontFamily: 'var(--font-num)' }}>{brlSigned(foot.tImp)}</strong></div>
          </div>
        </div>
        <div className="bottom-right">
          <div style={{ fontWeight: 600, color: '#64748b', marginBottom: 6 }}>Regras de classificação:</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <span><span className="dot" style={{ background: '#e11d48', display: 'inline-block', verticalAlign: 'middle', marginRight: 3 }} />Crítico &gt; 15%</span>
            <span style={{ color: '#e2e8f0' }}>·</span>
            <span><span className="dot" style={{ background: '#f59e0b', display: 'inline-block', verticalAlign: 'middle', marginRight: 3 }} />Atenção 5% a 15%</span>
            <span style={{ color: '#e2e8f0' }}>·</span>
            <span><span className="dot" style={{ background: '#22c55e', display: 'inline-block', verticalAlign: 'middle', marginRight: 3 }} />Dentro do padrão ≤ 5%</span>
          </div>
        </div>
      </div>

      <div className="bottom-bar">
        <span>Último cálculo: {ultimo}</span>
        <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#2563eb', fontSize: 12, fontWeight: 600, fontFamily: 'inherit', padding: 0 }} onClick={() => refetch()}>↻ Atualizar cálculo</button>
      </div>

      {detIns && (
        <div onClick={() => setDetIns(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '40px 16px', zIndex: 1000, overflowY: 'auto' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 12, width: 'min(720px, 100%)', boxShadow: '0 20px 60px rgba(15,27,45,.35)', overflow: 'hidden' }}>
            <div style={{ background: '#14315f', color: '#fff', padding: '13px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{detIns.nome} — quem consumiu (teórico)</div>
              <button onClick={() => setDetIns(null)} style={{ background: 'none', border: 0, color: '#cbd5e1', fontSize: 22, cursor: 'pointer', lineHeight: 1 }}>×</button>
            </div>
            <div style={{ maxHeight: '62vh', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead><tr style={{ background: '#f1f5f9', color: '#475569', textAlign: 'right' }}>
                  <th style={{ textAlign: 'left', padding: '8px 14px' }}>Produto</th>
                  <th style={{ padding: '8px 14px' }}>Qtd vendida</th>
                  <th style={{ padding: '8px 14px' }}>Por porção</th>
                  <th style={{ padding: '8px 14px' }}>Consumo ({detIns.un})</th>
                  <th style={{ padding: '8px 14px' }}>Custo</th>
                </tr></thead>
                <tbody>
                  {!detIns.det.length ? <tr><td colSpan={5} style={{ padding: 26, textAlign: 'center', color: '#64748b' }}>Sem consumo teórico no período.</td></tr>
                    : detIns.det.map((d, idx) => (
                      <tr key={idx} style={{ borderBottom: '1px solid #eef1f6' }}>
                        <td style={{ padding: '6px 14px' }}>{d.nome}</td>
                        <td style={{ padding: '6px 14px', textAlign: 'right', fontFamily: 'var(--font-num)' }}>{d.qtdVend.toLocaleString('pt-BR')}</td>
                        <td style={{ padding: '6px 14px', textAlign: 'right', fontFamily: 'var(--font-num)', color: '#64748b' }}>{d.qtdVend > 0 ? fq(d.qtd / d.qtdVend) : '—'}</td>
                        <td style={{ padding: '6px 14px', textAlign: 'right', fontFamily: 'var(--font-num)' }}>{fq(d.qtd)}</td>
                        <td style={{ padding: '6px 14px', textAlign: 'right', fontFamily: 'var(--font-num)' }}>{brl(d.custo)}</td>
                      </tr>
                    ))}
                </tbody>
                {detIns.det.length > 0 && <tfoot><tr style={{ borderTop: '2px solid #e2e8f0', fontWeight: 700 }}>
                  <td style={{ padding: '8px 14px' }}>Total</td><td /><td />
                  <td style={{ padding: '8px 14px', textAlign: 'right', fontFamily: 'var(--font-num)' }}>{fq(detIns.qTot)}</td>
                  <td style={{ padding: '8px 14px', textAlign: 'right', fontFamily: 'var(--font-num)' }}>{brl(detIns.cTot)}</td>
                </tr></tfoot>}
              </table>
            </div>
            <div style={{ padding: '10px 14px', borderTop: '1px solid #eef1f6', fontSize: 11.5, color: '#94a3b8' }}>Teórico = o que as fichas dizem que os produtos vendidos deveriam ter consumido.</div>
          </div>
        </div>
      )}
      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}
