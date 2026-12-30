import { useMemo, useState } from 'react'
import { LojaFiltro } from '../components/LojaFiltro'
import { NoCabecalho } from '../lib/cabecalho'
import { Search } from 'lucide-react'
import { ICO } from '../components/icon'
import { useToastTipo } from '../lib/toast'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { custoDoInsumo } from '../lib/cost'
import { SearchSelect } from '../components/SearchSelect'
import { brlZero as brl } from '../lib/format'
import './estoque.css'
import { PeriodoSelect } from '../components/PeriodoSelect'

type Loja = { id: string; nome?: string; cnpj?: string; razao_social?: string }
type Insumo = { id: string; nome?: string; unidade_medida?: string; participa_cmv?: string }
type Mov = { insumo_id: string; quantidade?: number; custo_unitario?: number; tipo?: string; loja_id?: string | null; criado_em?: string; created_at?: string }
type Saldo = { insumo_id: string; loja_id?: string | null; custo_medio?: number }
type Inv = { id: string; loja_id?: string; status?: string; data_final?: string }
type InvItem = { inventario_id: string; insumo_id: string; qtd_contada?: number; custo_medio?: number }
type Fech = { loja_id?: string; competencia?: string; situacao?: string; estoque_inicial?: number; compras?: number; entradas_transferencia?: number; saidas_transferencia?: number; consumo?: number; perdas?: number; estoque_final?: number; cmv?: number; faturamento?: number }
type ItemRow = { id: string; nome: string; un: string; ei: number; compras: number; entT: number; saiT: number; consumo: number; perdas: number; ef: number; cmv: number }
// item do mês SEM CUSTO (custo R$ 0): onde = inventário (EI/EF a R$0 → distorce o CMV) | transferência (distorce o CMV) | saída (só colunas Consumo/Perdas)
type SemCusto = { loja: string; nome: string; onde: 'inventário' | 'transferência' | 'saída' }
type Situacao = 'aberto' | 'fechado' | 'revisao'
type Row = { loja: Loja; situacao: Situacao; itens: ItemRow[]; semCusto: SemCusto[]; faturamento: number; estoque_inicial: number; compras: number; entradas_transferencia: number; saidas_transferencia: number; consumo: number; perdas: number; estoque_final: number; cmv: number; versaoId?: string; versaoNum?: number; marco?: Marco | null }
// E2.8 · fechamento versionado (fotografia do mês gravada pelo banco)
type Versao = { id: string; loja_id: string; competencia: string; numero: number; status: 'vigente' | 'em_revisao' | 'substituida'; estoque_inicial: number; compras: number; entradas_transferencia: number; saidas_transferencia: number; consumo: number; perdas: number; estoque_final: number; cmv: number; faturamento: number; itens: number; ciencia_alertas?: boolean; motivo?: string | null; fechado_por?: string; fechado_em?: string; reaberto_por?: string | null; reaberto_em?: string | null; motivo_reabertura?: string | null }
type VersaoItem = { insumo_id: string; ei_valor: number; compras_valor: number; entt_valor: number; sait_valor: number; consumo_valor: number; perdas_valor: number; ef_valor: number; cmv_valor: number }
type Marco = { loja_id: string; data_marco: string; primeira_competencia: string; valor: number; situacao: string }
type Aviso = { nivel: 'BLOQUEIO' | 'ALERTA'; codigo: string; mensagem: string }
type Acao = 'fechar' | 'abrir' | 'desistir'
type Pre = { loja: Loja; bloqueios: number; alertas: number; itens: Aviso[]; erro?: string }
type Res = { loja: string; ok: boolean; msg: string }
const SIT_LBL: Record<Situacao, string> = { aberto: 'ABERTO', fechado: 'FECHADO', revisao: 'EM REVISÃO' }
const dtBR = (s?: string | null) => s ? new Date(s).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
const compBR = (c?: string) => c ? `${c.slice(5, 7)}/${c.slice(0, 4)}` : '—'

// data LOCAL (Brasil) do movimento — evita que lançamento de madrugada (UTC) caia no dia/mês errado
const dataOf = (m: Mov) => { const r = m.criado_em || m.created_at; return r ? new Date(r).toLocaleDateString('en-CA') : '' }
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const ACAO_OPTS = ['Fechar', 'Abrir (reabrir)', 'Desistir da revisão']
const ACAO_LBL: Record<string, string> = { fechar: 'Fechar', abrir: 'Abrir (reabrir)', desistir: 'Desistir da revisão' }
const ACAO_VAL: Record<string, Acao> = { 'Fechar': 'fechar', 'Abrir (reabrir)': 'abrir', 'Desistir da revisão': 'desistir' }
// quais situações cada ação aceita
const ACAO_SIT: Record<Acao, Situacao[]> = { fechar: ['aberto', 'revisao'], abrir: ['fechado'], desistir: ['revisao'] }

function monthBounds(comp: string) {
  const [y, m] = comp.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  const de = `${y}-${String(m).padStart(2, '0')}-01`
  const ate = `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`
  const prevEnd = new Date(y, m - 1, 0)
  const prevEndStr = `${prevEnd.getFullYear()}-${String(prevEnd.getMonth() + 1).padStart(2, '0')}-${String(prevEnd.getDate()).padStart(2, '0')}`
  return { de, ate, prevEndStr }
}

export function Fechamento() {
  const { tenantId } = useAuth()
  const qc = useQueryClient()
  const now = new Date()
  const [mes, setMes] = useState(String(now.getMonth() + 1).padStart(2, '0'))
  const [ano, setAno] = useState(String(now.getFullYear()))
  const [lojaFiltro, setLojaFiltro] = useState('')
  const [acao, setAcao] = useState<Acao>('fechar')
  const [busca, setBusca] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [detLoja, setDetLoja] = useState<string | null>(null)
  const [detVersao, setDetVersao] = useState<Versao | null>(null)   // detalhe = fotografia gravada de uma versão
  const [detBusca, setDetBusca] = useState('')
  const [verLoja, setVerLoja] = useState<string | null>(null)        // histórico de versões
  // confirmação (pré-validação no banco + ciência + motivo) e resultado por loja
  const [conf, setConf] = useState<{ acao: Acao; lista: Pre[]; ciencia: boolean; motivo: string; carregando: boolean; res?: Res[] } | null>(null)
  const { toast, setToast, showToast } = useToastTipo(3200)
  const comp = `${ano}-${mes}`

  // base (não depende do mês)
  const { data: base } = useQuery({
    queryKey: ['fech-base', tenantId], enabled: !!tenantId,
    queryFn: async () => {
      const [lojas, insumos, entradas, saidas, saldos, inventarios, fechamentos, versoes, marcos] = await Promise.all([
        fetchAll<Loja>((f, t) => supabase.from('lojas').select('*').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)),
        fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida,participa_cmv').eq('tenant_id', tenantId).order('nome').order('id').range(f, t)),
        fetchAll<Mov>((f, t) => supabase.from('entradas_estoque_vivas').select('insumo_id,quantidade,custo_unitario,tipo,loja_id,criado_em').eq('tenant_id', tenantId).order('criado_em').order('id').range(f, t)),
        fetchAll<Mov>((f, t) => supabase.from('saidas_estoque_vivas').select('insumo_id,quantidade,tipo,loja_id,criado_em').eq('tenant_id', tenantId).order('criado_em').order('id').range(f, t)),
        fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('insumo_id,loja_id,custo_medio').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)),
        fetchAll<Inv>((f, t) => supabase.from('inventarios').select('id,loja_id,status,data_final').eq('tenant_id', tenantId).order('data_final', { ascending: false }).order('id').range(f, t)),
        fetchAll<Fech>((f, t) => supabase.from('fechamento_custo').select('*').eq('tenant_id', tenantId).order('competencia').order('id').range(f, t)).catch(() => [] as Fech[]),
        fetchAll<Versao>((f, t) => supabase.from('fechamento_versoes').select('id,loja_id,competencia,numero,status,estoque_inicial,compras,entradas_transferencia,saidas_transferencia,consumo,perdas,estoque_final,cmv,faturamento,itens,ciencia_alertas,motivo,fechado_por,fechado_em,reaberto_por,reaberto_em,motivo_reabertura').eq('tenant_id', tenantId).order('competencia').order('numero').range(f, t)).catch(() => [] as Versao[]),
        fetchAll<Marco>((f, t) => supabase.from('estoque_marco_inicial').select('loja_id,data_marco,primeira_competencia,valor,situacao').eq('tenant_id', tenantId).order('registrado_em').order('id').range(f, t)).catch(() => [] as Marco[]),
      ])
      return { lojas, insumos, entradas, saidas, saldos, inventarios, fechamentos, versoes, marcos }
    },
  })

  // inventários encerrados escolhidos por loja p/ o mês (inicial = fim do mês anterior; final = mês escolhido)
  const invMap = useMemo(() => {
    if (!base) return {}
    const { de, ate, prevEndStr } = monthBounds(comp)
    const enc = base.inventarios.filter((i) => i.status === 'encerrado' || i.status === 'fechado')
    const pick = (lojaId: string, maxDate: string, minDate?: string) => enc
      .filter((i) => i.loja_id === lojaId && i.data_final && i.data_final <= maxDate && (!minDate || i.data_final >= minDate))
      .sort((a, b) => (b.data_final || '').localeCompare(a.data_final || ''))[0] || null
    const map: Record<string, { ini: Inv | null; fin: Inv | null }> = {}
    base.lojas.forEach((l) => { map[l.id] = { fin: pick(l.id, ate, de) || pick(l.id, ate), ini: pick(l.id, prevEndStr) } })
    return map
  }, [base, comp])

  const needIds = useMemo(() => {
    const s = new Set<string>()
    Object.values(invMap).forEach((v) => { if (v.ini) s.add(v.ini.id); if (v.fin) s.add(v.fin.id) })
    return [...s]
  }, [invMap])

  const { data: itensByInv = {} } = useQuery({
    queryKey: ['fech-itens', tenantId, needIds.join(',')], enabled: !!tenantId && needIds.length > 0,
    queryFn: async () => {
      const items = await fetchAll<InvItem>((f, t) => supabase.from('inventario_itens').select('inventario_id,insumo_id,qtd_contada,custo_medio').in('inventario_id', needIds).order('inventario_id').order('id').range(f, t))
      const map: Record<string, InvItem[]> = {}
      items.forEach((it) => { (map[it.inventario_id] = map[it.inventario_id] || []).push(it) })
      return map
    },
  })

  // faturamento por loja do mês → alimenta o CMV% das linhas ABERTAS.
  // Fonte = recebimento_vendas (faturamento CHEIO, só dias 'processado'), a MESMA da tela
  // Faturamento/Metas. NÃO usar vendas_produto_dia (soma só produtos top-500, sem couvert/taxa
  // → denominador menor → CMV% inflado).
  const { data: icoFatByLoja = {} } = useQuery({
    queryKey: ['fech-icofat', tenantId, comp], enabled: !!tenantId && !!comp,
    queryFn: async () => {
      const { de, ate } = monthBounds(comp)
      const vendas = await fetchAll<{ loja_id?: string; faturado?: number }>((f, t) => supabase.from('recebimento_vendas').select('loja_id,faturado').eq('tenant_id', tenantId).eq('status', 'processado').gte('data', de).lte('data', ate).order('loja_id').order('data').range(f, t)).catch(() => [] as { loja_id?: string; faturado?: number }[])
      const m: Record<string, number> = {}
      vendas.forEach((v) => { if (v.loja_id) m[v.loja_id] = (m[v.loja_id] || 0) + (Number(v.faturado) || 0) })
      return m
    },
  })

  const rowsData = useMemo<Row[]>(() => {
    if (!base) return []
    const { de, ate } = monthBounds(comp)
    const cmvSet = new Set(base.insumos.filter((i) => i.participa_cmv !== 'nao').map((i) => i.id))
    const insMap: Record<string, Insumo> = {}; base.insumos.forEach((i) => { insMap[i.id] = i })
    const entMes = base.entradas.filter((e) => { const d = dataOf(e); return d >= de && d <= ate })
    const saiMes = base.saidas.filter((s) => { const d = dataOf(s); return d >= de && d <= ate })

    const compoLoja = (l: Loja) => {
      const { ini, fin } = invMap[l.id] || { ini: null, fin: null }
      // custo médio de fim de mês POR LOJA (entradas/saídas + saldo daquela loja)
      const ctxL = { entradas: base.entradas.filter((e) => e.loja_id === l.id), saidas: base.saidas.filter((s) => s.loja_id === l.id), insumos: base.insumos, saldos: base.saldos, dataLimite: ate }
      const cmCache: Record<string, number> = {}
      const cmFimL = (id: string) => { if (cmCache[id] == null) { try { cmCache[id] = custoDoInsumo(id, l.id, ctxL) } catch { cmCache[id] = 0 } } return cmCache[id] }
      const byIns: Record<string, ItemRow> = {}
      const ens = (id: string) => byIns[id] || (byIns[id] = { id, nome: insMap[id]?.nome || '—', un: insMap[id]?.unidade_medida || '', ei: 0, compras: 0, entT: 0, saiT: 0, consumo: 0, perdas: 0, ef: 0, cmv: 0 })
      // itens SEM CUSTO no mês (aviso): só registra, NÃO muda nenhum cálculo
      const semCusto = new Map<string, SemCusto>()
      const marcaSem = (id: string, onde: SemCusto['onde']) => { const k = id + '|' + onde; if (!semCusto.has(k)) semCusto.set(k, { loja: l.nome || '—', nome: insMap[id]?.nome || '—', onde }) }
      const addInv = (inv: Inv | null, campo: 'ei' | 'ef') => { (inv && itensByInv[inv.id] || []).forEach((it) => { if (cmvSet.has(it.insumo_id)) { ens(it.insumo_id)[campo] += (it.qtd_contada || 0) * (it.custo_medio || 0); if ((it.qtd_contada || 0) > 0 && !((it.custo_medio || 0) > 0)) marcaSem(it.insumo_id, 'inventário') } }) }
      addInv(ini, 'ei'); addInv(fin, 'ef')
      // ajuste de estoque (correção) NÃO é compra: como EI e EF são contagem física, o ajuste já está refletido no EF → não entra em Compras (o ajuste de saída também já cai fora abaixo)
      entMes.filter((e) => e.loja_id === l.id && cmvSet.has(e.insumo_id)).forEach((e) => { const o = ens(e.insumo_id), v = (e.quantidade || 0) * (e.custo_unitario || 0); if (e.tipo === 'transferencia') o.entT += v; else if (e.tipo !== 'ajuste') o.compras += v })
      saiMes.filter((s) => s.loja_id === l.id && cmvSet.has(s.insumo_id)).forEach((s) => { const o = ens(s.insumo_id), v = (s.quantidade || 0) * cmFimL(s.insumo_id); if ((s.quantidade || 0) > 0 && !(cmFimL(s.insumo_id) > 0)) marcaSem(s.insumo_id, s.tipo === 'transferencia' ? 'transferência' : 'saída'); if (s.tipo === 'consumo') o.consumo += v; else if (s.tipo === 'transferencia') o.saiT += v; else if (['perda', 'vencimento', 'descarte'].includes(s.tipo || '')) o.perdas += v })
      // CMV por inventário = EI + Compras + Ent.Transf − Saí.Transf − Estoque Final.
      // (As perdas já entram naturalmente — o Estoque Final físico da contagem já as reflete;
      // somá-las de novo seria contar em dobro. E as saídas de transferência PRECISAM ser
      // subtraídas: o que foi mandado p/ outra loja não é CMV desta.)
      const itens = Object.values(byIns).map((o) => ({ ...o, cmv: o.ei + o.compras + o.entT - o.saiT - o.ef }))
        .filter((o) => o.ei || o.compras || o.entT || o.consumo || o.perdas || o.saiT || o.ef)
        .sort((a, b) => b.cmv - a.cmv)
      const ag = itens.reduce((a, o) => { (['ei', 'compras', 'entT', 'consumo', 'perdas', 'saiT', 'ef'] as const).forEach((k) => { a[k] += o[k] }); return a }, { ei: 0, compras: 0, entT: 0, consumo: 0, perdas: 0, saiT: 0, ef: 0 })
      return { itens, semCusto: [...semCusto.values()], estoque_inicial: ag.ei, compras: ag.compras, entradas_transferencia: ag.entT, saidas_transferencia: ag.saiT, consumo: ag.consumo, perdas: ag.perdas, estoque_final: ag.ef, cmv: ag.ei + ag.compras + ag.entT - ag.saiT - ag.ef }
    }

    return base.lojas.map((l): Row => {
      const c = compoLoja(l)
      const marco = base.marcos.find((m) => m.loja_id === l.id && m.situacao === 'vigente') || null
      const vig = base.versoes.find((v) => v.loja_id === l.id && v.competencia === comp && v.status === 'vigente')
      const rev = base.versoes.find((v) => v.loja_id === l.id && v.competencia === comp && v.status === 'em_revisao')
      // FECHADO = versão vigente (fotografia gravada pelo banco) — os valores NÃO são recalculados
      if (vig) return { loja: l, situacao: 'fechado', itens: c.itens, semCusto: c.semCusto, faturamento: +vig.faturamento, estoque_inicial: +vig.estoque_inicial, compras: +vig.compras, entradas_transferencia: +vig.entradas_transferencia, saidas_transferencia: +vig.saidas_transferencia, consumo: +vig.consumo, perdas: +vig.perdas, estoque_final: +vig.estoque_final, cmv: +vig.cmv, versaoId: vig.id, versaoNum: vig.numero, marco }
      // fechamento antigo, sem versão (legado da tela anterior)
      const fech = !rev && base.fechamentos.find((f) => f.loja_id === l.id && f.competencia === comp && f.situacao === 'fechado')
      if (fech) return { loja: l, situacao: 'fechado', itens: c.itens, semCusto: c.semCusto, faturamento: +(fech.faturamento || 0), estoque_inicial: +(fech.estoque_inicial || 0), compras: +(fech.compras || 0), entradas_transferencia: +(fech.entradas_transferencia || 0), saidas_transferencia: +(fech.saidas_transferencia || 0), consumo: +(fech.consumo || 0), perdas: +(fech.perdas || 0), estoque_final: +(fech.estoque_final || 0), cmv: +(fech.cmv || 0), marco }
      // ABERTO / EM REVISÃO = prévia calculada na tela (o valor definitivo é o do banco, ao fechar)
      return { loja: l, situacao: rev ? 'revisao' : 'aberto', faturamento: icoFatByLoja[l.id] || 0, ...c, versaoNum: rev?.numero, marco }
    })
  }, [base, invMap, itensByInv, comp, icoFatByLoja])

  const rows = useMemo(() => rowsData.filter((r) => !lojaFiltro || r.loja.id === lojaFiltro), [rowsData, lojaFiltro])
  const buscaRows = useMemo(() => {
    const q = busca.trim().toLowerCase()
    return q ? rows.filter((r) => (r.loja.nome || '').toLowerCase().includes(q) || (r.loja.cnpj || '').includes(q)) : rows
  }, [rows, busca])

  const total = useMemo(() => buscaRows.reduce((a, r) => { (['estoque_inicial', 'compras', 'entradas_transferencia', 'saidas_transferencia', 'consumo', 'perdas', 'estoque_final', 'cmv'] as const).forEach((k) => { a[k] = (a[k] || 0) + r[k] }); return a }, {} as Record<string, number>), [buscaRows])

  // aviso "itens sem custo no mês" (das lojas em tela) — inventário/transferência afetam o CMV; saída só Consumo/Perdas
  const semAll = useMemo(() => buscaRows.flatMap((r) => r.semCusto || []), [buscaRows])
  const semCmv = semAll.filter((s) => s.onde !== 'saída').length
  const [verSem, setVerSem] = useState(false)

  const anos = useMemo(() => { const y = now.getFullYear(); return Array.from({ length: 5 }, (_, i) => y + 1 - i) }, [now])
  const toggleRow = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleAll = (on: boolean) => setSel(on ? new Set(buscaRows.map((r) => r.loja.id)) : new Set())

  // ── E2.8: fechar / reabrir / desistir SÓ pelas funções do banco (versão + motivo + auditoria).
  // A tela não grava mais direto em fechamento_custo. Cada loja é tratada separadamente: uma recusa
  // não impede as demais, e o resultado de cada uma aparece na confirmação.
  const alvoDaAcao = (a: Acao) => [...sel].map((id) => rowsData.find((r) => r.loja.id === id)).filter((r): r is Row => !!r && ACAO_SIT[a].includes(r.situacao))

  const aplicar = async () => {
    const alvo = alvoDaAcao(acao)
    if (!alvo.length) {
      showToast(acao === 'fechar' ? 'Selecione lojas ABERTAS ou EM REVISÃO para fechar.' : acao === 'abrir' ? 'Selecione lojas FECHADAS para reabrir.' : 'Selecione lojas EM REVISÃO para desistir da revisão.', 'err')
      return
    }
    const base0 = alvo.map((r): Pre => ({ loja: r.loja, bloqueios: 0, alertas: 0, itens: [] }))
    if (acao !== 'fechar') { setConf({ acao, lista: base0, ciencia: false, motivo: '', carregando: false }); return }
    // FECHAR: pré-validação no banco, loja a loja (o banco valida DE NOVO ao confirmar)
    setConf({ acao, lista: base0, ciencia: false, motivo: '', carregando: true })
    const lista: Pre[] = []
    for (const r of alvo) {
      const { data, error } = await supabase.rpc('fechamento_prevalidar', { p: { loja_id: r.loja.id, competencia: comp } })
      if (error) lista.push({ loja: r.loja, bloqueios: 1, alertas: 0, itens: [], erro: error.message })
      else lista.push({ loja: r.loja, bloqueios: Number(data?.bloqueios) || 0, alertas: Number(data?.alertas) || 0, itens: (data?.itens || []) as Aviso[] })
    }
    setConf({ acao, lista, ciencia: false, motivo: '', carregando: false })
  }

  const executar = async () => {
    if (!conf) return
    const mot = conf.motivo.trim()
    if (conf.acao === 'abrir' && mot.length < 10) { showToast('Informe o motivo da reabertura (mínimo 10 caracteres).', 'err'); return }
    const lista = conf.acao === 'fechar' ? conf.lista.filter((p) => p.bloqueios === 0) : conf.lista
    if (!lista.length) { showToast('Nenhuma loja pode ser fechada: resolva os bloqueios.', 'err'); return }
    if (conf.acao === 'fechar' && lista.some((p) => p.alertas > 0) && !conf.ciencia) { showToast('Confirme a ciência dos alertas para fechar.', 'err'); return }
    setConf({ ...conf, carregando: true })
    const res: Res[] = []
    // reabertura: do mês mais recente para o mais antigo é regra do banco; aqui cada loja é um mês só
    for (const p of lista) {
      const args = conf.acao === 'fechar'
        ? { loja_id: p.loja.id, competencia: comp, ciencia_alertas: conf.ciencia, ...(mot ? { motivo: mot } : {}) }
        : conf.acao === 'abrir' ? { loja_id: p.loja.id, competencia: comp, motivo: mot }
          : { loja_id: p.loja.id, competencia: comp }
      const fn = conf.acao === 'fechar' ? 'fechamento_fechar' : conf.acao === 'abrir' ? 'fechamento_reabrir' : 'fechamento_desistir_revisao'
      const { data, error } = await supabase.rpc(fn, { p: args })
      if (error) res.push({ loja: p.loja.nome || '—', ok: false, msg: error.message })
      else res.push({
        loja: p.loja.nome || '—', ok: true,
        msg: conf.acao === 'fechar' ? `Fechada · versão ${data?.numero} · CMV ${brl(Number(data?.cmv) || 0)}`
          : conf.acao === 'abrir' ? `Reaberta · versão ${data?.numero} em revisão (guardada)`
            : `Revisão desfeita · versão ${data?.numero} voltou a valer`,
      })
    }
    qc.invalidateQueries({ queryKey: ['fech-base'] })
    setSel(new Set())
    setConf((c) => c && { ...c, carregando: false, res })
  }

  const exportCSV = () => {
    if (!buscaRows.length) { showToast('Nada para exportar', 'err'); return }
    const head = ['Loja', 'CNPJ', 'Situacao', 'Estoque Inicial', 'Compras', 'Ent. Transf.', 'Sai. Transf.', 'Consumo', 'Perdas', 'Estoque Final', 'CMV', 'Faturamento']
    const lines = buscaRows.map((r) => [r.loja.nome || '', r.loja.cnpj || '', r.situacao, r.estoque_inicial, r.compras, r.entradas_transferencia, r.saidas_transferencia, r.consumo, r.perdas, r.estoque_final, r.cmv, r.faturamento || 0].map((v) => typeof v === 'number' ? String(v).replace('.', ',') : `"${v}"`).join(';'))
    const csv = [head.join(';'), ...lines].join('\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `fechamento_custo_${comp}.csv`; a.click()
  }

  const det = detLoja ? rowsData.find((r) => r.loja.id === detLoja) : null
  // detalhe de uma versão = fotografia gravada (itens imutáveis), não recálculo
  const { data: versaoItens, isFetching: carregandoVersao } = useQuery({
    queryKey: ['fech-vitens', detVersao?.id], enabled: !!detVersao,
    queryFn: () => fetchAll<VersaoItem>((f, t) => supabase.from('fechamento_versao_itens').select('insumo_id,ei_valor,compras_valor,entt_valor,sait_valor,consumo_valor,perdas_valor,ef_valor,cmv_valor').eq('versao_id', detVersao!.id).order('insumo_id').range(f, t)),
  })
  const detItens = useMemo(() => {
    if (!det) return []
    const q = detBusca.trim().toLowerCase()
    const insMap: Record<string, Insumo> = {}; (base?.insumos || []).forEach((i) => { insMap[i.id] = i })
    const fonte: ItemRow[] = detVersao
      ? (versaoItens || []).map((v) => ({ id: v.insumo_id, nome: insMap[v.insumo_id]?.nome || '—', un: insMap[v.insumo_id]?.unidade_medida || '', ei: +v.ei_valor, compras: +v.compras_valor, entT: +v.entt_valor, saiT: +v.sait_valor, consumo: +v.consumo_valor, perdas: +v.perdas_valor, ef: +v.ef_valor, cmv: +v.cmv_valor })).sort((a, b) => b.cmv - a.cmv)
      : (det.itens || [])
    return fonte.filter((o) => !q || (o.nome || '').toLowerCase().includes(q))
  }, [det, detBusca, detVersao, versaoItens, base])
  const abrirDet = (r: Row) => {
    setDetLoja(r.loja.id); setDetBusca('')
    setDetVersao(r.situacao === 'fechado' && r.versaoId ? base?.versoes.find((v) => v.id === r.versaoId) || null : null)
  }
  const versoesDe = (lojaId: string) => (base?.versoes || []).filter((v) => v.loja_id === lojaId && v.competencia === comp).sort((a, b) => b.numero - a.numero)
  const semMarco = buscaRows.filter((r) => !r.marco && r.situacao === 'aberto')
  const nVal = conf ? (conf.acao === 'fechar' ? conf.lista.filter((p) => p.bloqueios === 0).length : conf.lista.length) : 0
  const temAlerta = !!conf && conf.lista.some((p) => p.bloqueios === 0 && p.alertas > 0)
  const detTotal = useMemo(() => detItens.reduce((a, o) => { (['ei', 'compras', 'entT', 'saiT', 'consumo', 'perdas', 'ef', 'cmv'] as const).forEach((k) => { a[k] = (a[k] || 0) + o[k] }); return a }, {} as Record<string, number>), [detItens])

  const allChecked = buscaRows.length > 0 && buscaRows.every((r) => sel.has(r.loja.id))

  return (
    <div className="est-screen">
      <div className="ds-filterbar">
        <div className="ds-field"><label>Mês</label>
          <div style={{ minWidth: 130 }}><PeriodoSelect value={mes} onChange={setMes} options={MESES.map((m, i) => ({ value: String(i + 1).padStart(2, '0'), label: m }))} /></div>
        </div>
        <div className="ds-field"><label>Ano</label>
          <select className="field" value={ano} onChange={(e) => setAno(e.target.value)} style={{ minWidth: 90 }}>
            {anos.map((y) => <option key={y} value={String(y)}>{y}</option>)}
          </select>
        </div>
        <NoCabecalho><LojaFiltro lojas={(base?.lojas || []).map((l) => ({ id: l.id, nome: l.nome || '' }))} value={lojaFiltro} onChange={setLojaFiltro} /></NoCabecalho>
        <div className="ds-field" style={{ minWidth: 140 }}><label>Ação</label>
          <SearchSelect value={ACAO_LBL[acao] || 'Fechar'} options={ACAO_OPTS} placeholder="Fechar" onChange={(l) => setAcao(ACAO_VAL[l] || 'fechar')} />
        </div>
        <div className="ds-actions">
          <button className="btn-pri" disabled={!!conf || !sel.size} onClick={aplicar}>{acao === 'fechar' ? 'Fechar' : acao === 'abrir' ? 'Reabrir' : 'Desistir'} ({sel.size})</button>
          <button className="btn-ghost" onClick={exportCSV}>↓ Exportar</button>
        </div>
      </div>

      {semMarco.length > 0 && (
        <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 12, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: '#1e3a8a' }}>
          ℹ <b>{semMarco.length}</b> {semMarco.length === 1 ? 'loja ainda não tem' : 'lojas ainda não têm'} <b>marco inicial de estoque</b> ({semMarco.map((r) => r.loja.nome).join(', ')}). O fechamento fica bloqueado até o marco ser registrado com a aprovação da diretoria.
        </div>
      )}

      {semAll.length > 0 && (
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 12, padding: '10px 14px', marginBottom: 12, fontSize: 13, color: '#92400e' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span>⚠ <b>{semAll.length}</b> {semAll.length === 1 ? 'item ficou' : 'itens ficaram'} <b>sem custo</b> neste mês (valem R$ 0).
              {semCmv > 0 ? <> <b>{semCmv}</b> {semCmv === 1 ? 'afeta' : 'afetam'} o <b>CMV</b> (inventário/transferência).</> : <> Só afetam as colunas Consumo/Perdas, não o CMV.</>}
              {' '}Cadastre o preço de compra ou vincule a nota antes de fechar.</span>
            <button className="btn-ghost" style={{ height: 28, padding: '0 10px', fontSize: 12 }} onClick={() => setVerSem((v) => !v)}>{verSem ? 'Ocultar itens' : 'Ver itens'}</button>
          </div>
          {verSem && (
            <div style={{ marginTop: 8, maxHeight: 220, overflow: 'auto', background: '#fff', border: '1px solid #fde68a', borderRadius: 8 }}>
              <table className="cm-grid" style={{ fontSize: 12.5 }}>
                <thead><tr><th>Loja</th><th>Insumo</th><th>Onde está sem custo</th><th>Afeta o CMV?</th></tr></thead>
                <tbody>{[...semAll].sort((a, b) => (a.onde === 'saída' ? 1 : 0) - (b.onde === 'saída' ? 1 : 0) || a.loja.localeCompare(b.loja) || a.nome.localeCompare(b.nome)).map((s, i) => (
                  <tr key={i}><td>{s.loja}</td><td>{s.nome}</td><td>{s.onde === 'inventário' ? 'Inventário (contado a R$ 0)' : s.onde === 'transferência' ? 'Transferência enviada' : 'Saída (consumo/perda)'}</td><td>{s.onde === 'saída' ? 'Não' : <b>Sim</b>}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="cm-toprow">
        <input className="cm-grid-search" style={{ marginBottom: 0 }} placeholder="Digite um texto para pesquisar..." value={busca} onChange={(e) => setBusca(e.target.value)} />
        <label className="cm-selall"><input type="checkbox" checked={allChecked} onChange={(e) => toggleAll(e.target.checked)} />Selecionar Todos</label>
      </div>

      <div className="cm-grid-wrap" style={{ maxHeight: 'calc(100vh - 240px)' }}>
        <table className="cm-grid fc">
          <thead>
            <tr className="cm-grp">
              <th rowSpan={2} className="c-sel" style={{ borderLeft: 'none' }}>Sel</th>
              <th rowSpan={2} className="c-det">Det</th>
              <th colSpan={4}>Informações da Loja</th>
              <th colSpan={9} className="grp-div">Valores de Fechamento</th>
            </tr>
            <tr className="cm-sub">
              <th className="col-fant">Fantasia</th><th className="col-cnpj">CNPJ</th><th style={{ textAlign: 'center' }}>Situação</th><th style={{ textAlign: 'center' }}>Versões</th>
              <th className="c-num grp-div">V. Estoque Inicial</th>
              <th className="c-num">(+) Compras</th>
              <th className="c-num">(+) Ent. Transf.</th>
              <th className="c-num">(−) Saí. Transf.</th>
              <th className="c-num">(−) Consumo</th>
              <th className="c-num">(−) Perdas</th>
              <th className="c-num">(=) Estoque Final</th>
              <th className="c-num">CMV (R$)</th>
              <th className="c-num">CMV (%)</th>
            </tr>
          </thead>
          <tbody>
            {!buscaRows.length
              ? <tr><td colSpan={15} className="cm-grid-empty">Nenhuma loja.</td></tr>
              : buscaRows.map((r) => {
                const fechado = r.situacao === 'fechado'
                const pct = r.faturamento > 0 ? (r.cmv / r.faturamento * 100) : null
                return (
                  <tr key={r.loja.id} className={sel.has(r.loja.id) ? 'sel' : ''}>
                    <td className="c-sel"><input type="checkbox" checked={sel.has(r.loja.id)} onChange={() => toggleRow(r.loja.id)} /></td>
                    <td className="c-det"><button className="cm-det" title="Ver item a item" onClick={() => abrirDet(r)}><Search {...ICO} /></button></td>
                    <td className="col-fant">{r.loja.nome}</td>
                    <td className="col-cnpj">{r.loja.cnpj || '—'}</td>
                    <td style={{ textAlign: 'center' }}><span className={'fc-sit ' + (fechado ? 'fe' : 'ab')} style={r.situacao === 'revisao' ? { background: '#fef3c7', color: '#92400e' } : undefined} title={r.situacao === 'aberto' ? 'Prévia calculada na tela — o valor definitivo é o do banco, ao fechar' : undefined}>{SIT_LBL[r.situacao]}</span></td>
                    <td style={{ textAlign: 'center' }}>{versoesDe(r.loja.id).length ? <button className="btn-ghost" style={{ height: 24, padding: '0 8px', fontSize: 11.5 }} onClick={() => setVerLoja(r.loja.id)} title="Histórico de versões deste mês">v{r.versaoNum ?? versoesDe(r.loja.id)[0].numero} · {versoesDe(r.loja.id).length}</button> : <span className="c-neg">—</span>}</td>
                    <td className="c-num grp-div">{brl(r.estoque_inicial)}</td>
                    <td className="c-num">{brl(r.compras)}</td>
                    <td className="c-num">{brl(r.entradas_transferencia)}</td>
                    <td className="c-num">{brl(r.saidas_transferencia)}</td>
                    <td className="c-num">{brl(r.consumo)}</td>
                    <td className="c-num">{brl(r.perdas)}</td>
                    <td className="c-num">{brl(r.estoque_final)}</td>
                    <td className="c-num c-cmv">{brl(r.cmv)}</td>
                    <td className="c-num">{pct === null ? <span className="c-neg">—</span> : pct.toFixed(1) + '%'}</td>
                  </tr>
                )
              })}
          </tbody>
          {buscaRows.length > 0 && <tfoot>
            <tr>
              <td /><td /><td className="col-fant">TOTAL ({buscaRows.length} loja{buscaRows.length > 1 ? 's' : ''})</td><td /><td /><td />
              <td className="c-num grp-div">{brl(total.estoque_inicial)}</td>
              <td className="c-num">{brl(total.compras)}</td>
              <td className="c-num">{brl(total.entradas_transferencia)}</td>
              <td className="c-num">{brl(total.saidas_transferencia)}</td>
              <td className="c-num">{brl(total.consumo)}</td>
              <td className="c-num">{brl(total.perdas)}</td>
              <td className="c-num">{brl(total.estoque_final)}</td>
              <td className="c-num c-cmv">{brl(total.cmv)}</td>
              <td />
            </tr>
          </tfoot>}
        </table>
      </div>

      <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 10, lineHeight: 1.6 }}>
        <b>CMV</b> = Estoque Inicial + Compras + Entradas Transf. − Saídas Transf. − Estoque Final (CMV por inventário; as perdas já entram no Estoque Final da contagem). Estoque Inicial/Final vêm das <b>contagens de inventário encerradas</b>. Lojas <b>ABERTAS</b> mostram uma <b>prévia</b>; ao <b>Fechar</b>, o banco confere as regras de novo, calcula e grava a <b>fotografia do mês</b> como uma versão. <b>Reabrir</b> exige motivo e guarda a versão anterior; o novo fechamento gera a versão seguinte. Fechar e reabrir exigem permissão especial.
      </div>

      {det && (
        <div className="ov" onClick={(e) => { if (e.target === e.currentTarget) { setDetLoja(null); setDetVersao(null) } }}>
          <div className="modal" style={{ width: 'min(1140px, 96vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
              <div>
                <h2 style={{ marginBottom: 2 }}>Fechamento do Custo por Item — {det.loja.nome}{detVersao ? ` · versão ${detVersao.numero}` : ''}</h2>
                <div style={{ fontSize: 12, color: '#94a3b8' }}>{compBR(comp)} · {detVersao ? (carregandoVersao ? 'carregando…' : `${detItens.length} itens · fotografia gravada em ${dtBR(detVersao.fechado_em)} (não muda)`) : `${(det.itens || []).length} itens · prévia (somente os que participam do CMV)`}</div>
              </div>
              <button className="btn-sec" onClick={() => { setDetLoja(null); setDetVersao(null) }}>✕ Fechar</button>
            </div>
            <input className="cm-grid-search" placeholder="Pesquisar item..." value={detBusca} onChange={(e) => setDetBusca(e.target.value)} style={{ maxWidth: 320 }} />
            <div className="cm-grid-wrap" style={{ maxHeight: '64vh', flex: 1 }}>
              <table className="cm-grid">
                <thead>
                  <tr>
                    <th>Item</th><th style={{ textAlign: 'center' }}>Un.</th>
                    <th className="c-num" style={{ textAlign: 'right' }}>Est. Inicial</th><th className="c-num" style={{ textAlign: 'right' }}>(+) Compras</th><th className="c-num" style={{ textAlign: 'right' }}>(+) Ent. Transf.</th>
                    <th className="c-num" style={{ textAlign: 'right' }}>(−) Saí. Transf.</th><th className="c-num" style={{ textAlign: 'right' }}>(−) Consumo</th><th className="c-num" style={{ textAlign: 'right' }}>(−) Perdas</th>
                    <th className="c-num" style={{ textAlign: 'right' }}>(=) Est. Final</th><th className="c-num" style={{ textAlign: 'right' }}>CMV</th>
                  </tr>
                </thead>
                <tbody>
                  {detItens.length
                    ? detItens.map((o) => (
                      <tr key={o.id}>
                        <td>{o.nome}</td><td className="c-neg" style={{ textAlign: 'center' }}>{o.un}</td>
                        <td className="c-num">{brl(o.ei)}</td><td className="c-num">{brl(o.compras)}</td><td className="c-num">{brl(o.entT)}</td>
                        <td className="c-num c-neg">{brl(o.saiT)}</td><td className="c-num c-neg">{brl(o.consumo)}</td><td className="c-num c-neg">{brl(o.perdas)}</td>
                        <td className="c-num" style={{ fontWeight: 600 }}>{brl(o.ef)}</td><td className="c-num c-cmv">{brl(o.cmv)}</td>
                      </tr>
                    ))
                    : <tr><td colSpan={10} className="cm-grid-empty">Nenhum item.</td></tr>}
                </tbody>
                {detItens.length > 0 && <tfoot>
                  <tr>
                    <td>TOTAL ({detItens.length})</td><td />
                    <td className="c-num">{brl(detTotal.ei)}</td><td className="c-num">{brl(detTotal.compras)}</td><td className="c-num">{brl(detTotal.entT)}</td>
                    <td className="c-num">{brl(detTotal.saiT)}</td><td className="c-num">{brl(detTotal.consumo)}</td><td className="c-num">{brl(detTotal.perdas)}</td>
                    <td className="c-num">{brl(detTotal.ef)}</td><td className="c-num c-cmv">{brl(detTotal.cmv)}</td>
                  </tr>
                </tfoot>}
              </table>
            </div>
          </div>
        </div>
      )}

      {verLoja && (
        <div className="ov" onClick={(e) => { if (e.target === e.currentTarget) setVerLoja(null) }}>
          <div className="modal" style={{ width: 'min(1000px, 96vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
              <div>
                <h2 style={{ marginBottom: 2 }}>Versões do fechamento — {base?.lojas.find((l) => l.id === verLoja)?.nome}</h2>
                <div style={{ fontSize: 12, color: '#94a3b8' }}>{compBR(comp)} · cada fechamento fica guardado; versões substituídas não são apagadas</div>
              </div>
              <button className="btn-sec" onClick={() => setVerLoja(null)}>✕ Fechar</button>
            </div>
            <div className="cm-grid-wrap" style={{ maxHeight: '64vh', flex: 1 }}>
              <table className="cm-grid" style={{ fontSize: 12.5 }}>
                <thead><tr>
                  <th style={{ textAlign: 'center' }}>Versão</th><th>Situação</th><th>Fechada por / em</th>
                  <th className="c-num" style={{ textAlign: 'right' }}>Est. Inicial</th><th className="c-num" style={{ textAlign: 'right' }}>Compras</th>
                  <th className="c-num" style={{ textAlign: 'right' }}>Est. Final</th><th className="c-num" style={{ textAlign: 'right' }}>CMV</th>
                  <th>Motivo / reabertura</th><th className="c-det">Itens</th>
                </tr></thead>
                <tbody>{versoesDe(verLoja).map((v) => (
                  <tr key={v.id}>
                    <td style={{ textAlign: 'center', fontWeight: 600 }}>{v.numero}</td>
                    <td>{v.status === 'vigente' ? <b style={{ color: '#047857' }}>vigente</b> : v.status === 'em_revisao' ? <b style={{ color: '#92400e' }}>em revisão</b> : <span className="c-neg">substituída</span>}</td>
                    <td>{v.fechado_por || '—'}<div className="c-neg" style={{ fontSize: 11 }}>{dtBR(v.fechado_em)}{v.ciencia_alertas ? ' · ciente dos alertas' : ''}</div></td>
                    <td className="c-num">{brl(+v.estoque_inicial)}</td><td className="c-num">{brl(+v.compras)}</td>
                    <td className="c-num">{brl(+v.estoque_final)}</td><td className="c-num c-cmv">{brl(+v.cmv)}</td>
                    <td style={{ maxWidth: 260 }}>{v.motivo || <span className="c-neg">—</span>}{v.reaberto_em && <div className="c-neg" style={{ fontSize: 11 }}>Reaberta por {v.reaberto_por || '—'} em {dtBR(v.reaberto_em)}: {v.motivo_reabertura}</div>}</td>
                    <td className="c-det"><button className="cm-det" title="Ver itens desta versão" onClick={() => { setDetLoja(verLoja); setDetBusca(''); setDetVersao(v) }}><Search {...ICO} /></button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {conf && (
        <div className="ov">
          <div className="modal" style={{ width: 'min(820px, 96vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
            <h2 style={{ marginBottom: 4 }}>{conf.acao === 'fechar' ? 'Fechar' : conf.acao === 'abrir' ? 'Reabrir' : 'Desistir da revisão'} — {compBR(comp)}</h2>
            <div style={{ fontSize: 12.5, color: '#64748b', marginBottom: 10 }}>
              {conf.acao === 'fechar' && 'O banco confere as regras de cada loja. Loja com bloqueio não fecha; alertas exigem sua ciência. As regras são conferidas de novo no momento de gravar.'}
              {conf.acao === 'abrir' && 'A versão atual fica guardada como "em revisão" e o mês é destravado para correções. Ao fechar de novo, nasce a versão seguinte.'}
              {conf.acao === 'desistir' && 'Só é aceito se nada mudou no mês desde a reabertura; se algo mudou, é preciso fechar novamente (nova versão).'}
            </div>

            <div className="cm-grid-wrap" style={{ maxHeight: '46vh', flex: 1 }}>
              <table className="cm-grid" style={{ fontSize: 12.5 }}>
                <thead><tr><th>Loja</th><th>{conf.res ? 'Resultado' : conf.acao === 'fechar' ? 'Pré-validação' : 'Situação'}</th></tr></thead>
                <tbody>{conf.lista.map((p) => {
                  const r = conf.res?.find((x) => x.loja === (p.loja.nome || '—'))
                  return (
                    <tr key={p.loja.id}>
                      <td style={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>{p.loja.nome}</td>
                      <td>
                        {r ? <span style={{ color: r.ok ? '#047857' : '#b91c1c', fontWeight: 600 }}>{r.ok ? '✓ ' : '✕ '}{r.msg}</span>
                          : conf.carregando && conf.acao === 'fechar' && !p.itens.length && !p.erro ? <span className="c-neg">conferindo…</span>
                            : conf.acao !== 'fechar' ? <span className="c-neg">será {conf.acao === 'abrir' ? 'reaberta' : 'devolvida à versão anterior'}</span>
                              : p.erro ? <span style={{ color: '#b91c1c' }}>{p.erro}</span>
                                : <>
                                  <b style={{ color: p.bloqueios ? '#b91c1c' : '#047857' }}>{p.bloqueios ? `${p.bloqueios} bloqueio(s) — não fecha` : 'pode fechar'}</b>
                                  {p.itens.map((a, i) => <div key={i} style={{ color: a.nivel === 'BLOQUEIO' ? '#b91c1c' : '#92400e', fontSize: 12 }}>{a.nivel === 'BLOQUEIO' ? '⛔' : '⚠'} {a.codigo} · {a.mensagem}</div>)}
                                </>}
                      </td>
                    </tr>
                  )
                })}</tbody>
              </table>
            </div>

            {!conf.res && conf.acao !== 'desistir' && (
              <div style={{ marginTop: 12 }}>
                <label style={{ fontSize: 12.5, fontWeight: 600 }}>{conf.acao === 'abrir' ? 'Motivo da reabertura (obrigatório, mínimo 10 caracteres)' : 'Observação (opcional)'}</label>
                <textarea className="field" rows={2} style={{ width: '100%', marginTop: 4 }} value={conf.motivo} onChange={(e) => setConf({ ...conf, motivo: e.target.value })} disabled={conf.carregando} />
              </div>
            )}
            {!conf.res && conf.acao === 'fechar' && temAlerta && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: 13 }}>
                <input type="checkbox" checked={conf.ciencia} onChange={(e) => setConf({ ...conf, ciencia: e.target.checked })} disabled={conf.carregando} />
                Estou ciente dos alertas acima e quero fechar assim mesmo.
              </label>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              {conf.res
                ? <button className="btn-pri" onClick={() => setConf(null)}>Concluir</button>
                : <>
                  <button className="btn-sec" onClick={() => setConf(null)} disabled={conf.carregando}>Cancelar</button>
                  <button className="btn-pri" onClick={executar} disabled={conf.carregando || nVal === 0}>
                    {conf.carregando ? 'Aguarde…' : conf.acao === 'fechar' ? `Fechar ${nVal} loja(s)` : conf.acao === 'abrir' ? `Reabrir ${nVal} loja(s)` : `Desistir em ${nVal} loja(s)`}
                  </button>
                </>}
            </div>
          </div>
        </div>
      )}

      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}
