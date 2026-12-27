import { useEffect, useMemo, useState } from 'react'
import { LojaFiltro } from '../components/LojaFiltro'
import { Pencil, Trash2 } from 'lucide-react'
import { ICO } from '../components/icon'
import { useToastTipo } from '../lib/toast'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'
import { SearchSelect } from '../components/SearchSelect'
import { imprimirDanfeOuLocal, gerarDanfeXml, gerarDanfeAiko } from '../lib/danfe'
import { brl } from '../lib/format'
import { isoD } from '../lib/date'
import { calcFator } from '../lib/embalagem'
import { fatorCustoNota, custoUnitarioReal } from '../lib/nfeCusto'
import { camposR1Xml, type CamposR1 } from '../lib/nfeItemCampos'
import { montarRastreioMonitor } from '../lib/nfeRastreio'
import './fiscal.css'
import { NumInput } from '../components/NumInput'
import { NUM_ESTRITO, QTD_ESTRITA } from '../lib/qtd'
import { R1cNotaDecisao, R1cPendencias, type R1cDecItem, type R1cRecusaNota } from '../components/R1c'
import { NfeUnidadeModal, type UnidPend } from '../components/NfeUnidadeModal'
import { ultimaPorVinculo, divergenciasUnidade, fatorInformadoValido, type HistUnid } from '../lib/nfeUnidade'

// Período: rótulos do dropdown com busca ↔ valor interno
const PER_OPTS = ['Todos', 'Mês Atual', 'Mês Anterior', 'Período']
const PER_LBL: Record<string, string> = { todos: 'Todos', mes_atual: 'Mês Atual', mes_anterior: 'Mês Anterior', periodo: 'Período' }
const PER_VAL: Record<string, string> = { 'Todos': 'todos', 'Mês Atual': 'mes_atual', 'Mês Anterior': 'mes_anterior', 'Período': 'periodo' }

type Nfe = { id: string; numero?: string; serie?: string; chave_acesso?: string; cnpj_emitente?: string; nome_emitente?: string; data_emissao?: string; data_integracao?: string; valor_total?: number; valor_titulo?: number; data_vencimento?: string; portador?: string; status?: string; loja_id?: string | null; recebida_em?: string | null; recebida_por?: string | null; recebida_sem_conf?: boolean; sefaz_situacao?: string | null; sefaz_verificado_em?: string | null }
type Item = { id: string; nfe_id: string; descricao_nfe?: string; codigo_item_fornecedor?: string; quantidade?: number; unidade_nfe?: string; valor_unitario?: number; vinculacao_id?: string | null; qtd_recebida?: number | null; divergencia_motivo?: string | null; conta_gerencial_id?: string | null; valor_total?: number | null; unidade_tributavel?: string | null; quantidade_tributavel?: number | null; valor_unitario_tributavel?: number | null; gtin_comercial?: string | null; gtin_tributavel?: string | null; ncm?: string | null; cfop?: string | null; cest?: string | null }
type Insumo = { id: string; nome: string; unidade_medida?: string; unidade_compra?: string; codigo_interno?: string; conta_gerencial_id?: string | null }
type ContaG = { id: string; codigo: string; nome: string; parent_codigo?: string | null }
type Forn = { id: string; nome: string; cnpj?: string; codigo?: string }
type IFV = { id: string; insumo_id: string; fornecedor_id?: string | null; descricao_fornecedor?: string; codigo_fornecedor?: string; embalagem_descricao?: string; qtd_por_embalagem?: number; preco_unitario?: number }
type Vinc = { id: string; descricao_nfe?: string; codigo_nfe?: string; insumo_id?: string; fator_conversao?: number }

const fmtQ = (v?: number | null) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const fmtD = (iso?: string | null) => iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('pt-BR') : '—'
const norm = (s?: string) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()
const fmtCod = (c?: any) => (c != null && c !== '' ? String(c).padStart(6, '0') : '')

const DOT: Record<string, string> = { pendente: '#f59e0b', em_transito: '#f59e0b', aguard_vinculacao: '#dc2626', aguard_recebimento: '#7c3aed', conferida: '#0d9488', pronta: '#2563eb', processada: '#16a34a', com_erro: '#dc2626', recusada: '#94a3b8', cancelada: '#94a3b8' }
// 17/12: nota que a SEFAZ informa como CANCELADA mas ainda não está em "Cancelada" (só aviso — fase 1, nada muda sozinho)
const C_SEFAZ_CANC = '#a21caf'
const sefazCancelada = (n: { sefaz_situacao?: string | null; status?: string }) => String(n.sefaz_situacao || '').toLowerCase().includes('cancel') && !['cancelada', 'recusada', 'processada'].includes(n.status || '')
const G_PEND = ['pendente', 'em_transito'], G_PROC = ['pronta'], G_RECEBER = ['aguard_recebimento'], G_CONF = ['conferida'], G_ERRO = ['aguard_vinculacao', 'com_erro'], G_CANC = ['cancelada', 'recusada']

type XmlItem = { nItem: number; descricao: string; codigo: string; unidade: string; quantidade: number; valorUnit: number; campos: CamposR1 }
function parseNfeXml(xml: string) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  if (doc.querySelector('parsererror')) throw new Error('XML inválido')
  const nNF = doc.querySelector('nNF')?.textContent || ''
  const serie = doc.querySelector('serie')?.textContent || ''
  const emitNome = doc.querySelector('emit xNome')?.textContent?.trim() || ''
  const cnpjEmit = (doc.querySelector('emit CNPJ')?.textContent || '').replace(/\D/g, '')
  const cnpjDest = (doc.querySelector('dest CNPJ')?.textContent || '').replace(/\D/g, '')   // p/ rotear a loja
  const chaveAcesso = (doc.querySelector('infNFe')?.getAttribute('Id') || '').replace(/^NFe/, '')
  const dhEmi = doc.querySelector('ide dhEmi')?.textContent || doc.querySelector('ide dEmi')?.textContent || ''
  const vNF = parseFloat(doc.querySelector('ICMSTot vNF')?.textContent || '0')
  // cobrança (duplicatas): vencimento (1ª parcela) + valor do título (líquido, ou soma das parcelas, ou o total)
  const dups = Array.from(doc.querySelectorAll('cobr dup'))
  const dataVenc = dups[0]?.querySelector('dVenc')?.textContent || ''
  const vLiq = parseFloat(doc.querySelector('cobr fat vLiq')?.textContent || '0')
  const somaDup = dups.reduce((s, d) => s + parseFloat(d.querySelector('vDup')?.textContent || '0'), 0)
  const valorTitulo = vLiq || somaDup || vNF
  const itens: XmlItem[] = []
  doc.querySelectorAll('det').forEach((det) => {
    const prod = det.querySelector('prod'); if (!prod) return
    itens.push({ nItem: Number(det.getAttribute('nItem')) || (itens.length + 1), descricao: prod.querySelector('xProd')?.textContent?.trim() || '', codigo: prod.querySelector('cProd')?.textContent?.trim() || '', unidade: prod.querySelector('uCom')?.textContent?.trim() || '', quantidade: parseFloat(prod.querySelector('qCom')?.textContent || '0'), valorUnit: parseFloat(prod.querySelector('vUnCom')?.textContent || '0'), campos: camposR1Xml(new XMLSerializer().serializeToString(det)) })   // R1: campos novos + <det> original
  })
  return { nNF, serie, emitNome, cnpjEmit, cnpjDest, chaveAcesso, dhEmi, vNF, dataVenc, valorTitulo, itens }
}

export function MonitorNfe() {
  const { tenantId, usuario } = useAuth()
  const usuarioNome = usuario?.nome || null
  const { lojas, lojaId, setLojaId } = useLoja()
  const qc = useQueryClient()
  const now = new Date()
  const [fForn, setFForn] = useState('')
  const [busca, setBusca] = useState('')
  const [periodo, setPeriodo] = useState('todos'); const [de, setDe] = useState(''); const [ate, setAte] = useState('')
  const [chkPend, setChkPend] = useState(true), [chkProc, setChkProc] = useState(true), [chkErro, setChkErro] = useState(true), [chkCanc, setChkCanc] = useState(false), [chkReceber, setChkReceber] = useState(true)
  const [receb, setReceb] = useState<Record<string, { q: string; m: string }>>({})   // conferência em edição (por item)
  const [recebProb, setRecebProb] = useState<Record<string, string | null>>({})   // qtd recebida ambígua/inválida (por item) → bloqueia a confirmação
  const [confBusy, setConfBusy] = useState(false)
  const [tab, setTab] = useState<'nfe' | 'itens' | 'apr' | 'erros'>('nfe')
  const [sel, setSel] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [vinc, setVinc] = useState<Item | null>(null)
  const [xmlOpen, setXmlOpen] = useState(false)
  // R1c: nota recusada pela conferência de duplicidade → janela de decisão (nada foi gravado)
  const [r1cNota, setR1cNota] = useState<{ nota: Nfe; recusa: R1cRecusaNota; conf?: Record<string, number> } | null>(null)
  const [unidNota, setUnidNota] = useState<{ nota: Nfe; pend: UnidPend } | null>(null)
  const { toast, setToast, showToast } = useToastTipo(3000)

  const { data: nfes = [], isLoading } = useQuery({ queryKey: ['mon-nfe', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Nfe>((f, t) => supabase.from('nfe_recebidas').select('*').eq('tenant_id', tenantId).is('excluida_em', null).order('data_emissao', { ascending: false }).order('id').range(f, t)) })
  const { data: insumos = [] } = useQuery({ queryKey: ['mon-ins', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida,unidade_compra,codigo_interno,conta_gerencial_id').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: contasG = [] } = useQuery({ queryKey: ['mon-contas', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('contas_gerenciais').select('id,codigo,nome,parent_codigo').eq('tenant_id', tenantId).eq('ativo', true); return (data ?? []) as ContaG[] } })
  // Parâmetro Estoque › "Data de movimentação" (emissao | processamento | manual): em que data a entrada afeta o estoque/CMV
  const { data: critDataMov = 'emissao' } = useQuery({ queryKey: ['mon-param-datamov', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('valor').eq('tenant_id', tenantId).eq('modulo', 'estoque').eq('chave', 'data_movimentacao').limit(1); return (data?.[0]?.valor as string) || 'emissao' } })
  // Parâmetro Estoque › "Recebimento pela loja (Portal)": quando 'sim', a nota pronta espera a
  // CONFERÊNCIA física (status "A receber") antes de entrar no estoque. Desligado = fluxo de hoje.
  const { data: modoRecebMon = '' } = useQuery({ queryKey: ['mon-param-receb', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('valor').eq('tenant_id', tenantId).eq('modulo', 'estoque').eq('chave', 'recebimento_portal').limit(1); return (data?.[0]?.valor as string) || '' } })
  // 'sim' = a loja dá a entrada (nota espera a loja: "A receber") · 'confirma' = a loja só confirma (nota segue "Para processar"; a confirmada vira "Conferida")
  const recebimentoOn = modoRecebMon === 'sim' || modoRecebMon === 'confirma'
  const soConfirmaLoja = modoRecebMon === 'confirma'
  const { data: fornecedores = [] } = useQuery({ queryKey: ['mon-forn', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('fornecedores').select('id,nome,cnpj,codigo').eq('tenant_id', tenantId); return (data ?? []) as Forn[] } })
  const { data: ifv = [] } = useQuery({ queryKey: ['mon-ifv', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<IFV>((f, t) => supabase.from('insumo_fornecedores').select('*').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: vinculos = [] } = useQuery({ queryKey: ['mon-vinc', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Vinc>((f, t) => supabase.from('vinculos_nfe').select('*').eq('tenant_id', tenantId).order('id').range(f, t)) })
  const { data: itens = [] } = useQuery({ queryKey: ['mon-itens', sel], enabled: !!sel, queryFn: async () => { const { data } = await supabase.from('nfe_itens').select('*').eq('nfe_id', sel).order('id'); return (data ?? []) as Item[] } })
  // todos os itens (leve: 3 colunas) — p/ reavaliar o vínculo por CNPJ+código na exibição
  const { data: allItens = [] } = useQuery({ queryKey: ['mon-allitens', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<{ nfe_id: string; codigo_item_fornecedor?: string; vinculacao_id?: string | null }>((f, t) => supabase.from('nfe_itens').select('nfe_id,codigo_item_fornecedor,vinculacao_id').eq('tenant_id', tenantId).order('id').range(f, t)) })

  const lojaMap = useMemo(() => Object.fromEntries(lojas.map((l) => [l.id, l.nome])) as Record<string, string>, [lojas])
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const contaById = useMemo(() => Object.fromEntries(contasG.map((c) => [c.id, c])) as Record<string, ContaG>, [contasG])
  const contasFolha = useMemo(() => { const pais = new Set(contasG.map((c) => c.parent_codigo).filter(Boolean)); return contasG.filter((c) => !pais.has(c.codigo)).sort((a, b) => a.codigo.localeCompare(b.codigo, undefined, { numeric: true })) }, [contasG])
  const contaByLabel = useMemo(() => { const m: Record<string, string> = {}; contasFolha.forEach((c) => { m[`${c.codigo} · ${c.nome}`] = c.id }); return m }, [contasFolha])
  const labelOfConta = (id?: string | null) => { const c = id ? contaById[id] : null; return c ? `${c.codigo} · ${c.nome}` : '' }
  const ifvMap = useMemo(() => Object.fromEntries(ifv.map((v) => [v.id, v])) as Record<string, IFV>, [ifv])
  const fornByCnpj = (cnpj?: string) => { const c = (cnpj || '').replace(/\D/g, ''); return fornecedores.find((f) => (f.cnpj || '').replace(/\D/g, '') === c) }
  const itemsByNfe = useMemo(() => { const m: Record<string, { codigo_item_fornecedor?: string; vinculacao_id?: string | null }[]> = {}; allItens.forEach((it) => (m[it.nfe_id] ||= []).push(it)); return m }, [allItens])
  // resolve o insumo de um item: pelo vínculo gravado OU, se vazio, casando fornecedor(CNPJ)+código nos vínculos atuais
  const resolveVinc = (it: { codigo_item_fornecedor?: string; vinculacao_id?: string | null }, fornId: string | null): IFV | null => {
    if (it.vinculacao_id && ifvMap[it.vinculacao_id]) return ifvMap[it.vinculacao_id]
    if (fornId && it.codigo_item_fornecedor) return ifv.find((v) => v.fornecedor_id === fornId && (v.codigo_fornecedor || '') === (it.codigo_item_fornecedor || '')) || null
    return null
  }
  // status EFETIVO: reavalia 'pronta'/'aguard_vinculacao' pelos vínculos atuais (um vínculo novo "cura" as outras notas do mesmo forn+código)
  const effStatus = (n: Nfe): string => {
    const s = n.status || ''
    // 17/12: pendente SEFAZ que a SEFAZ informa como CANCELADA → mostra em "Cancelada" (só na tela; o XML nunca virá)
    if (G_PEND.includes(s) && sefazCancelada(n)) return 'cancelada'
    if (s !== 'pronta' && s !== 'aguard_vinculacao') return s
    const its = itemsByNfe[n.id] || []
    if (!its.length) return s
    const fornId = fornByCnpj(n.cnpj_emitente)?.id || null
    const vinculada = its.every((it) => resolveVinc(it, fornId))
    if (!vinculada) return 'aguard_vinculacao'
    // recebimento pela loja ligado: nota vinculada mas ainda SEM conferência física → "A receber"
    if (modoRecebMon === 'sim' && !n.recebida_em) return 'aguard_recebimento'
    return 'pronta'
  }
  // situação EXIBIDA: na opção "loja confirma", a nota pronta já conferida pela loja aparece como "Conferida" (processa igual à pronta)
  const dispStatus = (n: Nfe): string => { const es = effStatus(n); return es === 'pronta' && soConfirmaLoja && n.recebida_em ? 'conferida' : es }
  const fornOpts = useMemo(() => { const m: Record<string, string> = {}; nfes.forEach((n) => { if (n.cnpj_emitente && n.nome_emitente) m[n.cnpj_emitente] = n.nome_emitente }); return Object.entries(m).sort((a, b) => a[1].localeCompare(b[1])) }, [nfes])
  const fornNomeByCnpj = useMemo(() => Object.fromEntries(fornOpts) as Record<string, string>, [fornOpts])
  const fornCnpjByNome = useMemo(() => Object.fromEntries(fornOpts.map(([c, n]) => [n, c])) as Record<string, string>, [fornOpts])

  const inGroup = (st: string | undefined, g: string[]) => g.includes(st || '')
  // notas que passam nos filtros de período/loja/fornecedor (SEM o filtro dos chips de status)
  const baseFiltered = useMemo(() => nfes.filter((n) => {
    if (lojaId && (n.loja_id || null) !== lojaId) return false
    if (fForn && n.cnpj_emitente !== fForn) return false
    if (periodo !== 'todos') { const d = n.data_emissao ? new Date(n.data_emissao).toLocaleDateString('en-CA') : ''; if (de && d && d < de) return false; if (ate && d && d > ate) return false }
    // busca livre: nº da NF, valor (com ponto ou vírgula) e nome do fornecedor (emitente ou cadastro)
    if (busca.trim()) {
      const q = norm(busca)
      const fornCad = fornByCnpj(n.cnpj_emitente)?.nome || ''
      const valBr = n.valor_total != null ? Number(n.valor_total).toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : ''
      const hay = norm([n.numero, n.serie, n.nome_emitente, fornCad, String(n.valor_total ?? ''), valBr].filter(Boolean).join(' '))
      if (!hay.includes(q) && !hay.includes(q.replace(',', '.')) && !hay.includes(q.replace('.', ','))) return false
    }
    return true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [nfes, lojaId, fForn, periodo, de, ate, busca, fornecedores])
  const cnt = useMemo(() => ({
    pend: baseFiltered.filter((n) => inGroup(effStatus(n), G_PEND)).length,
    receber: baseFiltered.filter((n) => inGroup(effStatus(n), G_RECEBER)).length,
    proc: baseFiltered.filter((n) => inGroup(dispStatus(n), G_PROC)).length,
    conf: baseFiltered.filter((n) => inGroup(dispStatus(n), G_CONF)).length,
    erro: baseFiltered.filter((n) => inGroup(effStatus(n), G_ERRO)).length,
    canc: baseFiltered.filter((n) => inGroup(effStatus(n), G_CANC)).length,
    sefazCanc: baseFiltered.filter((n) => inGroup(dispStatus(n), G_PROC) && sefazCancelada(n)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [baseFiltered, itemsByNfe, ifv, ifvMap, fornecedores, recebimentoOn])

  const lista = useMemo(() => {
    const allowed = [...(chkPend ? G_PEND : []), ...(chkReceber ? (soConfirmaLoja ? G_CONF : G_RECEBER) : []), ...(chkProc ? G_PROC : []), ...(chkErro ? G_ERRO : []), ...(chkCanc ? G_CANC : [])]
    return baseFiltered.filter((n) => allowed.includes(dispStatus(n)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseFiltered, chkPend, chkReceber, chkProc, chkErro, chkCanc, itemsByNfe, ifv, ifvMap, fornecedores, recebimentoOn])

  const selNfe = nfes.find((n) => n.id === sel) || null
  const modoReceber = !!(recebimentoOn && selNfe && effStatus(selNfe) === 'aguard_recebimento')
  const setRecebQ = (id: string, q: string) => setReceb((p) => ({ ...p, [id]: { q, m: p[id]?.m || '' } }))
  const setRecebM = (id: string, m: string) => setReceb((p) => ({ ...p, [id]: { q: p[id]?.q ?? '', m } }))
  const erros = itens.filter((i) => !resolveVinc(i, fornByCnpj(selNfe?.cnpj_emitente)?.id || null))
  const nErros = sel ? erros.length : lista.filter((n) => inGroup(effStatus(n), G_ERRO)).length

  const setPreset = (v: string) => { setPeriodo(v); const d = new Date(); if (v === 'mes_atual') { setDe(isoD(new Date(d.getFullYear(), d.getMonth(), 1))); setAte(isoD(d)) } else if (v === 'mes_anterior') { setDe(isoD(new Date(d.getFullYear(), d.getMonth() - 1, 1))); setAte(isoD(new Date(d.getFullYear(), d.getMonth(), 0))) } else { setDe(''); setAte('') } }
  const limpar = () => { setFForn(''); setBusca(''); setPreset('todos'); setChkPend(true); setChkReceber(true); setChkProc(true); setChkErro(true); setChkCanc(false) }
  const toggleAll = (on: boolean) => setPicked(on ? new Set(lista.map((n) => n.id)) : new Set())
  const togglePick = (id: string) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const nSel = picked.size

  const abrirItem = (n: Nfe, t: 'itens' | 'erros') => { setSel(n.id); setTab(t) }
  const [busy, setBusy] = useState(false)
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const atualizar = async () => { setRefreshing(true); try { await qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && /^mon-/i.test(q.queryKey[0] as string) }) } finally { setRefreshing(false) } }

  // processa 1 NF-e: monta TODOS os itens e manda a NOTA INTEIRA ao banco (r1c_processar_nota) numa transação só.
  // O banco confere duplicidade de todos os itens antes; se algum for recusado, NENHUM entra e a recusa fica
  // registrada. Se der erro no meio, volta tudo atrás (acabou o "grava item a item e estorna se falhar").
  // Empresa em observação: a conferência só registra (igual a hoje) e a nota entra inteira.
  // Aviso de unidade diferente (26/12): última unidade processada de cada vínculo COM O MULTIPLICADOR NORMAL
  // do vínculo (conversões R1; sem elas, os itens de notas processadas). Ignora as compras em que o Compras
  // informou a quantidade (ex.: caixa avulsa) — assim a próxima nota normal não avisa de novo.
  // Falha na consulta = NÃO processa (falha fechada).
  async function histUnidades(vincIds: string[], nfeId: string): Promise<Record<string, HistUnid> | null> {
    if (!vincIds.length) return {}
    const regs: { vinculo_id: string; unidade_nfe?: string | null; fator?: number | null; quando: string; nfe_id?: string | null }[] = []
    const cv = await supabase.from('nfe_item_conversoes').select('vinculo_id,unidade_nfe,fator,data_movimento,criado_em,nfe_id,uc:detalhes->unidade_conferida').eq('tenant_id', tenantId).in('vinculo_id', vincIds).is('estornado_em', null)
    if (cv.error) return null
    for (const r of (cv.data ?? []) as any[]) if (!r.uc && Math.abs((Number(r.fator) || 0) - (Number(ifvMap[r.vinculo_id]?.qtd_por_embalagem) || 1)) < 1e-9) regs.push({ vinculo_id: r.vinculo_id, unidade_nfe: r.unidade_nfe, fator: r.fator, quando: r.data_movimento || r.criado_em, nfe_id: r.nfe_id })
    const comConv = new Set(((cv.data ?? []) as any[]).map((r) => r.vinculo_id as string))
    const semConv = vincIds.filter((id) => !comConv.has(id))
    if (semConv.length) {
      const ni = await supabase.from('nfe_itens').select('vinculacao_id,unidade_nfe,nfe_id,nfe_recebidas!inner(status,data_emissao)').eq('tenant_id', tenantId).in('vinculacao_id', semConv).eq('nfe_recebidas.status', 'processada')
      if (ni.error) return null
      for (const r of (ni.data ?? []) as any[]) regs.push({ vinculo_id: r.vinculacao_id, unidade_nfe: r.unidade_nfe, fator: ifvMap[r.vinculacao_id]?.qtd_por_embalagem ?? null, quando: r.nfe_recebidas?.data_emissao || '', nfe_id: r.nfe_id })
    }
    return ultimaPorVinculo(regs, nfeId)
  }

  async function processarUma(n: Nfe, decisoes?: Record<number, R1cDecItem>, confUnid?: Record<string, number>): Promise<{ ok: boolean; msg?: string; recusa?: R1cRecusaNota; unidade?: UnidPend }> {
    if (effStatus(n) !== 'pronta') return { ok: false, msg: `NF-e ${n.numero}: não está "Pronta".` }
    const loja = n.loja_id || lojaId
    if (!loja) return { ok: false, msg: `NF-e ${n.numero}: sem loja (selecione uma loja no topo).` }
    const { data: its } = await supabase.from('nfe_itens').select('*').eq('nfe_id', n.id).order('id')   // ordem fixa: a decisão de cada item vai pelo índice
    const items = (its ?? []) as Item[]
    if (!items.length) return { ok: false, msg: `NF-e ${n.numero}: sem itens.` }
    // anti-duplicação (chave de acesso, senão número/série)
    let dup
    if (n.chave_acesso) dup = await supabase.from('entradas_estoque').select('id').eq('tenant_id', tenantId).eq('tipo', 'nfe').eq('chave_acesso', n.chave_acesso).limit(1)
    else dup = await supabase.from('entradas_estoque').select('id').eq('tenant_id', tenantId).eq('tipo', 'nfe').eq('nfe_numero', `${n.numero}/${n.serie}`).limit(1)
    if (dup.data && dup.data.length) { await supabase.from('nfe_recebidas').update({ status: 'processada', processada_em: new Date().toISOString() }).eq('id', n.id); return { ok: true, msg: `NF-e ${n.numero}: já estava no estoque (marcada processada).` } }
    const f = fornByCnpj(n.cnpj_emitente); const fornId = f?.id || null, fornNome = f?.nome || n.nome_emitente
    // data que a entrada usa no estoque, conforme o parâmetro (emissão = padrão; processamento = hoje)
    const dataEmis = n.data_emissao ? new Date(n.data_emissao).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : new Date().toISOString().split('T')[0]
    // nota recebida pela loja → usa a DATA DA CHEGADA (recebida_em). Senão, segue o parâmetro (emissão/processamento).
    const dataReceb = n.recebida_em ? new Date(n.recebida_em).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null
    const dataStr = dataReceb || (critDataMov === 'processamento' ? new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : dataEmis)
    // CUSTO REAL: impostos destacados (ICMS-ST, IPI), frete/outras e desconto da nota entram no custo dos itens,
    // rateados pelo valor: fator = total da nota ÷ soma dos produtos (lib/nfeCusto.ts). Fator 1 = nada muda.
    const fx = fatorCustoNota(n.valor_total, items)
    // unidade diferente da última compra do mesmo vínculo → o Compras informa a quantidade (nada de fator automático)
    const comVinc = items.map((it) => ({ it, v: resolveVinc(it, fornId) })).filter((x) => !!x.v) as { it: Item; v: IFV }[]
    const hist = await histUnidades([...new Set(comVinc.map((x) => x.v.id))], n.id)
    if (hist === null) return { ok: false, msg: `NF-e ${n.numero}: não foi possível conferir a unidade dos itens (falha de conexão) — nada foi gravado. Tente de novo.` }
    const divs = divergenciasUnidade(comVinc.map(({ it, v }) => ({ item_id: it.id, vinculo_id: v.id, unidade_nfe: it.unidade_nfe, fator_vinculo: v.qtd_por_embalagem || 1 })), hist)
    const pendUnid = divs.filter((d) => !fatorInformadoValido(confUnid?.[d.item_id]))
    if (pendUnid.length) {
      const pend: UnidPend = { numero: n.numero || "", itens: pendUnid.map((d) => { const x = comVinc.find((c) => c.it.id === d.item_id)!; const ins = insMap[x.v.insumo_id]; return { ...d, descricao: x.it.descricao_nfe || 'item', insumo: ins?.nome || 'insumo', un_estoque: ins?.unidade_medida || '', qtd_nota: x.it.qtd_recebida != null ? Number(x.it.qtd_recebida) : (x.it.quantidade || 0), valor_unitario: x.it.valor_unitario || 0 } }) }
      return { ok: false, msg: `NF-e ${n.numero}: ${pendUnid.length} item(ns) chegaram em unidade diferente da última compra — informe a quantidade antes de processar. Nada foi gravado.`, unidade: pend }
    }
    const divMap = Object.fromEntries(divs.map((d) => [d.item_id, d]))
    const payloads: Record<string, any>[] = []; const nomes: string[] = []; const falhas: string[] = []
    for (const it of items) {
      const v = resolveVinc(it, fornId)
      if (!v) { falhas.push(`• ${it.descricao_nfe || 'item'}: sem vínculo com um insumo`); continue }
      const dU = divMap[it.id]
      const fator = dU ? Number(confUnid![it.id]) : (v.qtd_por_embalagem || 1)
      // se a loja conferiu, entra a QUANTIDADE RECEBIDA (na unid. de compra) × fator; senão, a da nota
      const qtdCompra = it.qtd_recebida != null ? Number(it.qtd_recebida) : (it.quantidade || 0)
      const qtdEst = +(qtdCompra * fator).toFixed(6)
      const custoUnit = custoUnitarioReal(it.valor_unitario, fx.fator, fator)
      if (!(qtdEst > 0)) { falhas.push(`• ${it.descricao_nfe || 'item'}: quantidade zero`); continue }
      if (!(custoUnit > 0)) { falhas.push(`• ${it.descricao_nfe || 'item'}: valor zero (bonificação?)`); continue }
      // R1: registra a conversão EFETIVAMENTE usada (só registro — não muda quantidade nem custo)
      const rastreioBase = montarRastreioMonitor({ nfeId: n.id, item: it, vinculo: v, vinculoDoItem: !!(it.vinculacao_id && ifvMap[it.vinculacao_id]), fator, fx, qtdUsada: qtdCompra, qtdEstoque: qtdEst, custoUnitario: custoUnit })
      const rastreio = dU ? { ...rastreioBase, detalhes: { ...(rastreioBase as any).detalhes, unidade_conferida: { unidade_nota: dU.unidade_nfe, unidade_anterior: dU.unidade_anterior, fator_anterior: dU.fator_anterior, fator_vinculo: dU.fator_vinculo, fator_informado: fator, quando_anterior: dU.quando_anterior, por: usuarioNome || null } } } : rastreioBase
      payloads.push({
        tenant_id: tenantId, insumo_id: v.insumo_id, loja_id: loja, fornecedor_id: fornId, fornecedor_nome: fornNome || null,
        origem: 'nfe', documento_ref: `${n.numero}/${n.serie}`,
        quantidade: qtdEst, unidade_compra: it.unidade_nfe || null, fator_conversao: fator, custo_unitario: custoUnit, tipo: 'nfe',
        nfe_numero: `${n.numero}/${n.serie}`, chave_acesso: n.chave_acesso || null, observacao: `NF-e ${n.numero}/${n.serie}`,
        criado_em: dataStr + 'T12:00:00.000Z', rastreio,
        // override de conta gerencial (aba Apropriação) → o banco grava na entrada, na mesma transação
        ...(it.conta_gerencial_id ? { conta_gerencial_id: it.conta_gerencial_id } : {}),
      })
      nomes.push(insMap[v.insumo_id]?.nome || it.descricao_nfe || 'item')
    }
    if (falhas.length) return { ok: false, msg: `NF-e ${n.numero}: não processada — nada foi gravado.\n${falhas.join('\n')}` }
    const envio = payloads.map((p, i) => decisoes?.[i] ? { ...p, r1c_decisao: decisoes[i] } : p)
    const { data, error } = await supabase.rpc('r1c_processar_nota', { p: { tenant_id: tenantId, nfe_id: n.id, itens: envio } })
    if (error) return { ok: false, msg: `NF-e ${n.numero}: não processada — nada foi gravado. ${error.message}` }
    const d = (data ?? {}) as Record<string, any>
    if (d.ja_processada) return { ok: true, msg: `NF-e ${n.numero}: já estava processada — nada foi gravado de novo.` }
    if (d.ok === false) return { ok: false, msg: `NF-e ${n.numero}: ${d.mensagem || 'recusada'}`, recusa: { numero: n.numero, itens: payloads, nomes, recusas: (d.recusas || []) as R1cRecusaNota['recusas'] } }
    const nRet = Array.isArray(d.retidas) ? d.retidas.length : 0
    const ret = nRet ? ` ${nRet} item(ns) RETIDO(s) para conciliação ("é a mesma compra") — não entraram no estoque.` : ''
    // informa quando o custo foi ajustado (ou quando o ajuste foi barrado por dado suspeito)
    if (fx.aplicado) return { ok: true, msg: `NF-e ${n.numero}: custo inclui impostos/frete/desconto da nota (${fx.fator >= 1 ? '+' : ''}${((fx.fator - 1) * 100).toFixed(1).replace('.', ',')}% sobre o preço dos produtos).${ret}` }
    if (fx.motivo && fx.somaProdutos > 0 && (Number(n.valor_total) || 0) > 0) return { ok: true, msg: `NF-e ${n.numero}: ⚠ ${fx.motivo}.${ret}` }
    return { ok: true, msg: ret ? `NF-e ${n.numero}:${ret}` : undefined }
  }

  const invalidarTudo = () => qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /mon-|sald|entrad|inc-|est-|sai-|ent-|r1c-/i.test(k) } })

  const processarSel = async (ids?: string[]) => {
    const notas = nfes.filter((n) => (ids || [...picked]).includes(n.id))
    if (!notas.length) return
    const cancSefaz = notas.filter(sefazCancelada)
    if (cancSefaz.length && !confirm(`ATENÇÃO: ${cancSefaz.length} nota(s) constam como CANCELADAS na SEFAZ (${cancSefaz.map((n) => n.numero).join(', ')}).\nNota cancelada normalmente foi substituída por outra — processar pode DUPLICAR o estoque.\n\nProcessar mesmo assim?`)) return
    if (!confirm(`Processar ${notas.length} nota(s)? As entradas serão lançadas no estoque (média de custo recalculada).`)) return
    setBusy(true); setProg({ done: 0, total: notas.length })
    let ok = 0, fail = 0; const msgs: string[] = []; let primeiraRecusa: { nota: Nfe; recusa: R1cRecusaNota } | null = null; let nRecusa = 0; let primeiraUnid: { nota: Nfe; pend: UnidPend } | null = null; let nUnid = 0
    for (let i = 0; i < notas.length; i++) {
      const r = await processarUma(notas[i]); if (r.ok) ok++; else if (!r.unidade) { fail++; if (r.msg) msgs.push(r.msg) }; if (r.msg && r.ok) msgs.push(r.msg)
      if (r.recusa) { nRecusa++; if (!primeiraRecusa) primeiraRecusa = { nota: notas[i], recusa: r.recusa } }
      if (r.unidade) { nUnid++; if (!primeiraUnid) primeiraUnid = { nota: notas[i], pend: r.unidade } }
      setProg({ done: i + 1, total: notas.length })
    }
    setPicked(new Set()); await invalidarTudo(); setBusy(false); setProg(null)
    // R1c: abre a decisão da 1ª nota recusada (as outras continuam em "Para processar")
    if (primeiraUnid) { setUnidNota(primeiraUnid); if (nUnid > 1) msgs.push(`${nUnid - 1} outra(s) nota(s) também com unidade diferente — processe uma de cada vez.`) }
    if (primeiraRecusa && !primeiraUnid) { setR1cNota(primeiraRecusa); if (nRecusa > 1) msgs.push(`${nRecusa - 1} outra(s) nota(s) também recusada(s) na conferência de duplicidade — processe uma de cada vez.`) }
    const ajustadas = msgs.filter((m) => m.includes('custo inclui')).length
    showToast(`${ok} processada(s)${ajustadas ? ` · ${ajustadas} com impostos/frete somados ao custo` : ''}${nUnid ? ` · ${nUnid} aguardando a quantidade (unidade diferente)` : ''}${fail ? ` · ${fail} com problema` : ''}.`, fail ? 'err' : 'ok')
    if (msgs.length) console.warn('Monitor:\n' + msgs.join('\n'))
    if (fail && msgs.length && !(primeiraRecusa && fail === 1)) alert('Por que não processou:\n\n' + msgs.join('\n\n'))
  }

  // Soft-delete: não apaga de vez — move p/ a lixeira (aba Fiscal › Excluídas), onde
  // fica 30 dias (some sozinha) ou o usuário apaga definitivo antes. Os itens ficam
  // intactos p/ permitir restaurar. Não estorna o que já foi processado no estoque.
  const excluirSel = async () => {
    if (!nSel) return
    if (!confirm(`Mover ${nSel} nota(s) para a lixeira (Fiscal › Excluídas)? Ficam lá 30 dias e podem ser restauradas.`)) return
    setBusy(true)
    try { const { error } = await supabase.from('nfe_recebidas').update({ excluida_em: new Date().toISOString() }).in('id', Array.from(picked)); if (error) throw error; setPicked(new Set()); await invalidarTudo(); showToast(`${nSel} nota(s) movida(s) para Excluídas.`, 'ok') } catch (e: any) { showToast('Erro: ' + e.message, 'err') } finally { setBusy(false) }
  }

  // Confirma o recebimento FÍSICO da nota selecionada (admin, pelo Monitor): grava a quantidade
  // recebida + motivo por item, marca o cabeçalho como recebido e lança no estoque (processarUma
  // lê a qtd_recebida e usa a data da chegada). semConf=true → aceita tudo igual à nota.
  const confirmarRecebimento = async (semConf: boolean) => {
    if (!selNfe) return
    if (!(selNfe.loja_id || lojaId)) { showToast('NF-e sem loja — selecione uma loja no topo.', 'err'); return }
    const ruim = semConf ? null : itens.map((it) => recebProb[it.id]).find(Boolean)
    if (ruim) { showToast(ruim, 'err'); return }
    const agora = new Date().toISOString()
    setConfBusy(true)
    try {
      for (const it of itens) {
        const r = receb[it.id]
        const q = semConf || !r || r.q === '' || r.q == null ? (it.quantidade ?? 0) : Number(r.q)
        const divergente = Math.abs(Number(q) - (it.quantidade ?? 0)) > 1e-9
        const motivo = !semConf && divergente ? (r?.m || null) : null
        const { error } = await supabase.from('nfe_itens').update({ qtd_recebida: q, divergencia_motivo: motivo, recebido_em: agora, recebido_por: usuarioNome }).eq('id', it.id)
        if (error) throw error
      }
      const { error: eh } = await supabase.from('nfe_recebidas').update({ recebida_em: agora, recebida_por: usuarioNome, recebida_sem_conf: semConf }).eq('id', selNfe.id)
      if (eh) throw eh
      // lança no estoque lendo a qtd_recebida recém-gravada (passo a nota já com recebida_em)
      const r = await processarUma({ ...selNfe, recebida_em: agora })
      setReceb({}); await invalidarTudo()
      if (r.recusa) setR1cNota({ nota: { ...selNfe, recebida_em: agora }, recusa: r.recusa })
      if (r.unidade) setUnidNota({ nota: { ...selNfe, recebida_em: agora }, pend: r.unidade })
      showToast(r.ok ? 'Recebimento confirmado — entrou no estoque!' : ('Recebido, mas NÃO entrou no estoque: ' + (r.msg || 'falha ao lançar')), r.ok ? 'ok' : 'err')
    } catch (e: any) { showToast('Erro: ' + e.message, 'err') } finally { setConfBusy(false) }
  }
  void now

  // ---- Apropriação (conta gerencial do DRE por item) ----
  const insumoDoItem = (it: Item): string | null => { const v = resolveVinc(it, fornByCnpj(selNfe?.cnpj_emitente)?.id || null); return v?.insumo_id || null }
  const contaHerdada = (it: Item): string | null => { const iid = insumoDoItem(it); return iid ? (insMap[iid]?.conta_gerencial_id || null) : null }
  const contaEfetivaItem = (it: Item): string | null => it.conta_gerencial_id || contaHerdada(it)

  // propaga uma conta (ou null) pra entrada já lançada desta nota+insumo (pra refletir no DRE de notas processadas)
  const propagarEntrada = async (insId: string, contaId: string | null) => {
    if (!selNfe) return
    let uq = supabase.from('entradas_estoque').update({ conta_gerencial_id: contaId }).eq('tenant_id', tenantId).eq('insumo_id', insId)
    uq = selNfe.chave_acesso ? uq.eq('chave_acesso', selNfe.chave_acesso) : uq.eq('nfe_numero', `${selNfe.numero}/${selNfe.serie}`)
    await uq
  }
  // grava/limpa o override da conta SÓ nesta nota
  const setContaItem = async (it: Item, contaId: string | null) => {
    try {
      const { error } = await supabase.from('nfe_itens').update({ conta_gerencial_id: contaId }).eq('id', it.id); if (error) throw error
      const iid = insumoDoItem(it); if (iid) await propagarEntrada(iid, contaId)
      await qc.invalidateQueries({ queryKey: ['mon-itens'] }); await qc.invalidateQueries({ queryKey: ['mon-allitens'] })
      showToast(contaId ? 'Conta ajustada nesta nota.' : 'Voltou ao padrão do insumo.', 'ok')
    } catch (e: any) { showToast('Erro: ' + e.message, 'err') }
  }
  // torna o override o PADRÃO do insumo (grava no cadastro) e limpa o override do item
  const tornarPadraoItem = async (it: Item) => {
    const iid = insumoDoItem(it); const nova = it.conta_gerencial_id
    if (!iid || !nova) return
    if (!confirm(`Tornar "${labelOfConta(nova)}" o padrão do insumo "${insMap[iid]?.nome || ''}"? Vale para as próximas notas.`)) return
    try {
      const { error } = await supabase.from('insumos').update({ conta_gerencial_id: nova }).eq('id', iid); if (error) throw error
      await supabase.from('nfe_itens').update({ conta_gerencial_id: null }).eq('id', it.id)
      await propagarEntrada(iid, null)   // a entrada volta a herdar o novo padrão
      await qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && /^mon-/i.test(q.queryKey[0] as string) })
      showToast(`Padrão do insumo atualizado para ${labelOfConta(nova)}.`, 'ok')
    } catch (e: any) { showToast('Erro: ' + e.message, 'err') }
  }

  return (
    <div className="fiscal-screen">
      <div className="f1">
        <div className="ds-field"><label>Fornecedor</label>
          <div style={{ minWidth: 260 }}><SearchSelect value={fForn ? (fornNomeByCnpj[fForn] || '') : ''} options={fornOpts.map(([, n]) => n)} placeholder="Todos" onChange={(nm) => setFForn(nm === 'Todos' ? '' : (fornCnpjByNome[nm] || ''))} /></div>
        </div>
        <div className="ds-field"><label>Período</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ minWidth: 150 }}><SearchSelect value={PER_LBL[periodo] || 'Período'} options={PER_OPTS} placeholder="Período" onChange={(l) => setPreset(PER_VAL[l] || 'periodo')} /></div>
            <input type="date" className="field" title="De" value={de} onChange={(e) => { setDe(e.target.value); setPeriodo('periodo') }} />
            <span style={{ color: '#94a3b8', fontSize: 12 }}>até</span>
            <input type="date" className="field" title="Até" value={ate} onChange={(e) => { setAte(e.target.value); setPeriodo('periodo') }} />
          </div>
        </div>
        <div className="ds-field"><label>Buscar</label>
          <input className="field" style={{ minWidth: 220 }} placeholder="Nº da NF, valor ou fornecedor…" value={busca} onChange={(e) => setBusca(e.target.value)} />
        </div>
        {/* 15/12: Atualizar e Entrada por XML vieram para a linha dos filtros (antes ocupavam uma linha só deles) */}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'nowrap' }}>
          <button className="btn-g" onClick={limpar}>▽ Limpar filtros</button>
            <button className="btn-g" title={refreshing ? 'Atualizando…' : 'Atualizar (buscar notas novas)'} disabled={refreshing} onClick={atualizar}><span style={refreshing ? { display: 'inline-block', animation: 'mon-spin .7s linear infinite' } : undefined}>↻</span> </button>
            <button className="btn-xml" title="Entrada por NF-e XML" onClick={() => setXmlOpen(true)}>⤓ XML</button>
        </div>
      </div>

      <div className="sit-row">
        <label className="sit-chip"><input type="checkbox" checked={chkPend} style={{ accentColor: '#f59e0b' }} onChange={(e) => setChkPend(e.target.checked)} /><span className="dot" style={{ background: '#f59e0b' }} />Pendente SEFAZ <span className="cnt" style={{ color: '#f59e0b' }}>({cnt.pend})</span></label>
        {recebimentoOn && (soConfirmaLoja
          ? <label className="sit-chip" title="Notas que a loja já conferiu no Portal — o Compras pode processar"><input type="checkbox" checked={chkReceber} style={{ accentColor: '#0d9488' }} onChange={(e) => setChkReceber(e.target.checked)} /><span className="dot" style={{ background: '#0d9488' }} />Conferida <span className="cnt" style={{ color: '#0d9488' }}>({cnt.conf})</span></label>
          : <label className="sit-chip"><input type="checkbox" checked={chkReceber} style={{ accentColor: '#7c3aed' }} onChange={(e) => setChkReceber(e.target.checked)} /><span className="dot" style={{ background: '#7c3aed' }} />A receber <span className="cnt" style={{ color: '#7c3aed' }}>({cnt.receber})</span></label>)}
        <label className="sit-chip"><input type="checkbox" checked={chkProc} style={{ accentColor: '#2563eb' }} onChange={(e) => setChkProc(e.target.checked)} /><span className="dot" style={{ background: '#2563eb' }} />Para processar <span className="cnt" style={{ color: '#2563eb' }}>({cnt.proc}{cnt.sefazCanc > 0 && <span style={{ color: C_SEFAZ_CANC }} title="Notas que a SEFAZ informa como canceladas — não processar"> · {cnt.sefazCanc} cancelada{cnt.sefazCanc > 1 ? 's' : ''} na SEFAZ</span>})</span></label>
        <label className="sit-chip"><input type="checkbox" checked={chkErro} style={{ accentColor: '#dc2626' }} onChange={(e) => setChkErro(e.target.checked)} /><span className="dot" style={{ background: '#dc2626' }} />Com Erro <span className="cnt" style={{ color: '#dc2626' }}>({cnt.erro})</span></label>
        <label className="sit-chip"><input type="checkbox" checked={chkCanc} style={{ accentColor: '#94a3b8' }} onChange={(e) => setChkCanc(e.target.checked)} /><span className="dot" style={{ background: '#94a3b8' }} />Cancelada <span className="cnt" style={{ color: '#94a3b8' }}>({cnt.canc})</span></label>
        <div className="act-r">
          <button className={'b-del' + (nSel ? ' on' : '')} disabled={!nSel || busy} onClick={excluirSel}>🗑 Excluir (<span>{nSel}</span>)</button>
          <button className={'b-proc' + (nSel ? ' on' : '')} disabled={!nSel || busy} onClick={() => processarSel()}>▷ {busy ? `Processando ${prog?.done ?? 0}/${prog?.total ?? 0}…` : `Processar selecionadas (${nSel})`}</button>
        </div>
      </div>

      {r1cNota && <R1cNotaDecisao recusa={r1cNota.recusa} unidade={(i) => insMap[r1cNota.recusa.itens[i]?.insumo_id]?.unidade_medida || ''}
        onProcessar={async (dec) => { const r = await processarUma(r1cNota.nota, dec, r1cNota.conf); await invalidarTudo(); return r }}
        onClose={(proc) => { setR1cNota(null); if (proc) showToast('Nota processada.', 'ok') }} />}
      {unidNota && <NfeUnidadeModal pend={unidNota.pend}
        onConfirmar={async (conf) => {
          const r = await processarUma(unidNota.nota, undefined, conf); await invalidarTudo()
          if (r.recusa) { setR1cNota({ nota: unidNota.nota, recusa: r.recusa, conf }); setUnidNota(null); return { ok: false, msg: 'Quantidades registradas; a nota foi para a conferência de duplicidade.' } }
          return r
        }}
        onClose={(proc) => { setUnidNota(null); if (proc) showToast('Nota processada.', 'ok') }} />}
      <div className="tabs">
        <button className={'tab-btn' + (tab === 'nfe' ? ' active' : '')} onClick={() => setTab('nfe')}>📄 DANFE <span className="tab-cnt">{lista.length}</span></button>
        <button className={'tab-btn' + (tab === 'itens' ? ' active' : '')} onClick={() => setTab('itens')}>≣ ITENS NF <span className="tab-cnt">{sel ? itens.length : 0}</span></button>
        <button className={'tab-btn' + (tab === 'apr' ? ' active' : '')} onClick={() => setTab('apr')}>🏷 APROPRIAÇÃO <span className="tab-cnt">{sel ? itens.length : 0}</span></button>
        <button className={'tab-btn' + (tab === 'erros' ? ' active' : '')} onClick={() => setTab('erros')}>⊙ ERROS <span className="tab-cnt">{nErros}</span></button>
        <div className="act-r" style={{ paddingBottom: 6 }}>
          {tenantId && <R1cPendencias tenantId={tenantId} nomeInsumo={(id) => insMap[id]?.nome || 'Insumo'} onMudou={invalidarTudo} />}
        </div>
      </div>

      {tab === 'nfe' && (
        <div className="tbl-wrap" style={{ marginTop: 12 }}><div className="tbl-scroll tbl-sticky">
          <table className="tbl">
            <thead><tr>
              <th style={{ width: 36, textAlign: 'center' }}><input type="checkbox" className="chk" checked={lista.length > 0 && nSel === lista.length} onChange={(e) => toggleAll(e.target.checked)} /></th>
              <th className="c">Sit.</th><th className="r" style={{ width: 64 }}>Código</th><th>Fornecedor / Razão Social</th><th>Loja</th><th>DANFE</th><th className="c">Série</th><th>D. Emissão</th><th>D. Integração</th><th className="r">V. Total</th><th className="r">V. Título</th><th>D. Vencimento</th><th>Portador</th>
            </tr></thead>
            <tbody>
              {isLoading ? <tr><td colSpan={13} className="empty">Carregando…</td></tr>
                : lista.length === 0 ? <tr><td colSpan={13} className="empty">Nenhuma NF-e nesta situação.</td></tr>
                : lista.map((n) => {
                  const forn = fornByCnpj(n.cnpj_emitente)
                  const es = effStatus(n); const isErro = inGroup(es, G_ERRO)
                  return (
                    <tr key={n.id} className={sel === n.id ? 'sel' : ''}>
                      <td className="c"><input type="checkbox" className="chk" checked={picked.has(n.id)} onChange={() => togglePick(n.id)} /></td>
                      <td className="c" title={sefazCancelada(n) ? 'Cancelada na SEFAZ' : dispStatus(n) === 'conferida' ? `Conferida pela loja em ${new Date(n.recebida_em!).toLocaleString('pt-BR', { timeZone: 'America/Manaus' })}${(n as any).recebida_por ? ' por ' + (n as any).recebida_por : ''} — pode processar` : es}><span className="stat-dot" data-sit={dispStatus(n)} style={{ background: sefazCancelada(n) ? C_SEFAZ_CANC : (DOT[dispStatus(n)] || '#94a3b8'), cursor: isErro ? 'pointer' : 'default' }} onClick={isErro ? () => abrirItem(n, 'erros') : undefined} /></td>
                      <td className="r mono" style={{ color: '#64748b', fontSize: 12 }}>{forn?.codigo || '—'}</td>
                      <td className="fornec nfe-fornec" onClick={() => abrirItem(n, 'itens')}>{n.nome_emitente || '—'}</td>
                      <td style={{ color: '#64748b', fontSize: 12 }}>{lojaMap[n.loja_id || ''] || '—'}</td>
                      <td><span className="nfe-num" onClick={() => abrirItem(n, 'itens')}>{n.numero || '—'}</span>{sefazCancelada(n) && <span title={'SEFAZ informa: ' + (n.sefaz_situacao || '') + (n.sefaz_verificado_em ? ' · conferido em ' + new Date(n.sefaz_verificado_em).toLocaleString('pt-BR') : '')} style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, color: '#fff', background: C_SEFAZ_CANC, borderRadius: 4, padding: '1px 5px', whiteSpace: 'nowrap' }}>Cancelada na SEFAZ</span>}</td>
                      <td className="c mono" style={{ color: '#94a3b8' }}>{n.serie || '1'}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{fmtD(n.data_emissao)}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{fmtD(n.data_integracao)}</td>
                      <td className="r mono" style={{ fontWeight: 600 }}>{brl(n.valor_total)}</td>
                      <td className="r mono" style={{ color: '#64748b' }}>{n.valor_titulo ? brl(n.valor_titulo) : '—'}</td>
                      <td className="mono" style={{ fontSize: 12, color: '#64748b' }}>{n.data_vencimento ? fmtD(n.data_vencimento) : '—'}</td>
                      <td style={{ fontSize: 12, color: '#64748b' }}>{n.portador || '—'}</td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </div></div>
      )}

      {tab === 'itens' && (
        <>
          <div className="det-bar" style={{ flexWrap: 'wrap' }}>
            <span>📄</span>
            {selNfe ? <>
              <span style={{ color: '#0f172a', fontWeight: 700 }}>NF-e {selNfe.numero}/{selNfe.serie}</span>
              <span>Emitente: <b style={{ color: '#334155' }}>{selNfe.nome_emitente || '—'}</b></span>
              <span>Emissão: <b style={{ color: '#334155' }}>{fmtD(selNfe.data_emissao)}</b></span>
              <span>Total: <b style={{ color: '#334155' }}>{brl(selNfe.valor_total)}</b></span>
              <span>{itens.length} {itens.length === 1 ? 'item' : 'itens'}</span>
              {modoReceber && <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                <button className="b-proc on" disabled={confBusy} onClick={() => confirmarRecebimento(false)}>{confBusy ? 'Confirmando…' : '✓ Confirmar Recebimento'}</button>
                <button className="btn-g" disabled={confBusy} onClick={() => confirmarRecebimento(true)}>Receber sem conferência</button>
              </div>}
              {selNfe.chave_acesso && <div style={{ marginLeft: modoReceber ? 0 : 'auto', display: 'flex', gap: 8 }}>
                <button className="det-danfe" style={{ border: '1.5px solid #e2e8f0', background: '#fff', color: '#475569' }} onClick={() => imprimirDanfeOuLocal(selNfe, itens, (selNfe as any).xml ?? null, showToast)}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="6 9 6 2 18 2 18 9" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></svg>Imprimir DANFE</button>
                <button className="det-danfe" style={{ border: '1.5px solid #f97316', background: '#fff7ed', color: '#ea6c00' }} onClick={() => { const _x = (selNfe as any).xml; _x ? gerarDanfeXml(_x, showToast) : gerarDanfeAiko(selNfe.chave_acesso!, showToast) }}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>Visualizar DANFE</button>
              </div>}
            </> : <span>Selecione uma NF-e na aba DANFE para ver os itens</span>}
          </div>
          <div className="tbl-wrap"><div className="tbl-scroll">
            <table className="tbl">
              <thead><tr><th className="c">Seq.</th><th>Item Fornecedor</th><th>Descrição</th><th>Item Interno</th><th>Embalagem</th><th className="c">UM</th><th className="r">Q. na Emb.</th><th className="r">Q. de Embalagens</th><th className="r">V. Unitário</th><th className="r">V. Total</th><th className="r">Q. Estoque</th>{modoReceber && <><th className="r">Q. Recebida</th><th className="r">Diferença</th><th>Não Conformidade</th></>}</tr></thead>
              <tbody>
                {!selNfe ? <tr><td colSpan={11} className="empty">Selecione uma NF-e na aba DANFE.</td></tr>
                  : itens.length === 0 ? <tr><td colSpan={11} className="empty">Sem itens.</td></tr>
                  : itens.map((it, i) => {
                    const v = it.vinculacao_id ? ifvMap[it.vinculacao_id] : null
                    const ins = v ? insMap[v.insumo_id] : null
                    const qEst = v ? (it.quantidade || 0) * (v.qtd_por_embalagem || 0) : null
                    return (
                      <tr key={it.id}>
                        <td className="c" style={{ color: '#94a3b8' }}>{i + 1}</td>
                        <td className="mono" style={{ fontSize: 11, color: '#64748b' }}>{it.codigo_item_fornecedor || '—'}</td>
                        <td>{it.descricao_nfe || '—'}</td>
                        <td className="mono">{ins ? (ins.codigo_interno || ins.nome) : <span style={{ color: '#dc2626' }}>—</span>}</td>
                        <td style={{ color: '#64748b' }}>{v?.embalagem_descricao || '—'}</td>
                        <td className="c">{it.unidade_nfe || '—'}</td>
                        <td className="r mono">{v ? fmtQ(v.qtd_por_embalagem) : '—'}</td>
                        <td className="r mono">{fmtQ(it.quantidade)}</td>
                        <td className="r mono">{brl(it.valor_unitario)}</td>
                        <td className="r mono">{brl((it.quantidade || 0) * (it.valor_unitario || 0))}</td>
                        <td className="r mono" style={{ fontWeight: 600 }}>{qEst != null ? `${fmtQ(qEst)} ${ins?.unidade_medida || ''}` : '—'}</td>
                        {modoReceber && (() => {
                          const notaQ = it.quantidade || 0
                          const rq = receb[it.id]?.q
                          const val = rq !== undefined && rq !== '' ? Number(rq) : notaQ
                          const dif = +(val - notaQ).toFixed(3)
                          return <>
                            <td className="r"><NumInput className="field" style={{ width: 84, textAlign: 'right', fontFamily: 'var(--font-num)' }} step="0.001" min="0" estrito={QTD_ESTRITA} eco={false} rotulo={`Quantidade recebida (${it.descricao_nfe || 'item'})`} unidade={it.unidade_nfe || undefined} onProblema={(m) => setRecebProb((p) => ({ ...p, [it.id]: m }))} value={rq !== undefined ? rq : String(notaQ)} onChange={(e) => setRecebQ(it.id, e.target.value)} /></td>
                            <td className="r mono" style={{ color: dif !== 0 ? '#dc2626' : '#94a3b8', fontWeight: 600 }}>{dif > 0 ? '+' : ''}{fmtQ(dif)}</td>
                            <td>{dif !== 0 ? <select className="field" value={receb[it.id]?.m || ''} onChange={(e) => setRecebM(it.id, e.target.value)}><option value="">Motivo…</option><option>Avaria / quebra</option><option>Falta na entrega</option><option>Sobra</option><option>Validade curta</option><option>Divergência de preço</option><option>Outro</option></select> : <span style={{ color: '#cbd5e1' }}>—</span>}</td>
                          </>
                        })()}
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div></div>
        </>
      )}

      {tab === 'apr' && (
        <>
          <div className="det-bar" style={{ flexWrap: 'wrap' }}>
            <span>🏷</span>
            {selNfe ? <>
              <span style={{ color: '#0f172a', fontWeight: 700 }}>NF-e {selNfe.numero}/{selNfe.serie}</span>
              <span>Emitente: <b style={{ color: '#334155' }}>{selNfe.nome_emitente || '—'}</b></span>
              <span>{itens.length} {itens.length === 1 ? 'item' : 'itens'}</span>
              <span style={{ marginLeft: 'auto', fontSize: 12, color: '#64748b' }}>Cada item já vem na conta do insumo · troque só nesta nota; "tornar padrão" grava no cadastro</span>
            </> : <span>Selecione uma NF-e na aba DANFE para apropriar</span>}
          </div>
          <div className="tbl-wrap"><div className="tbl-scroll">
            <table className="tbl">
              <thead><tr><th className="c">Seq.</th><th>Item Interno</th><th>Descrição NF-e</th><th className="r">V. Total</th><th>Conta (DRE)</th></tr></thead>
              <tbody>
                {!selNfe ? <tr><td colSpan={5} className="empty">Selecione uma NF-e na aba DANFE.</td></tr>
                  : itens.length === 0 ? <tr><td colSpan={5} className="empty">Sem itens.</td></tr>
                  : itens.map((it, i) => {
                    const iid = insumoDoItem(it); const ins = iid ? insMap[iid] : null
                    const herda = contaHerdada(it); const ef = contaEfetivaItem(it); const over = !!it.conta_gerencial_id
                    return (
                      <tr key={it.id}>
                        <td className="c" style={{ color: '#94a3b8' }}>{i + 1}</td>
                        <td>{ins ? ins.nome : <span style={{ color: '#dc2626' }}>— sem vínculo —</span>}</td>
                        <td style={{ color: '#64748b', fontSize: 12 }}>{it.descricao_nfe || '—'}</td>
                        <td className="r mono" style={{ fontWeight: 600 }}>{brl((it.quantidade || 0) * (it.valor_unitario || 0))}</td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div style={{ minWidth: 240 }}>
                              <SearchSelect value={labelOfConta(ef)} options={contasFolha.map((c) => `${c.codigo} · ${c.nome}`)} placeholder={ins ? 'Escolher conta…' : 'Vincule o item primeiro'}
                                onChange={(lbl) => { const id = contaByLabel[lbl] || null; setContaItem(it, id && id === herda ? null : id) }} />
                            </div>
                            {over ? <>
                              <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: '.04em', textTransform: 'uppercase', color: '#fff', background: '#f97316', borderRadius: 5, padding: '2px 6px' }}>nesta nota</span>
                              <button onClick={() => tornarPadraoItem(it)} title="Gravar no cadastro do insumo" style={{ fontSize: 11, fontWeight: 700, color: '#16a34a', background: 'rgba(22,163,74,.12)', border: '1px solid #16a34a', borderRadius: 7, padding: '3px 9px', cursor: 'pointer' }}>✓ tornar padrão</button>
                              <button onClick={() => setContaItem(it, null)} style={{ fontSize: 11, color: '#94a3b8', background: 'none', border: 0, textDecoration: 'underline', cursor: 'pointer' }}>voltar ao padrão</button>
                            </> : <span style={{ fontSize: 10.5, color: '#94a3b8' }}>{herda ? 'herda do insumo' : 'sem conta no insumo'}</span>}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div></div>
        </>
      )}

      {tab === 'erros' && (
        <>
          <div className="det-bar" style={{ background: '#fff' }}><span>⚠</span><span>{selNfe ? `NF-e ${selNfe.numero}/${selNfe.serie} · ${selNfe.nome_emitente}` : 'Selecione uma NF-e na aba DANFE para ver os erros'}</span></div>
          <div className="tbl-wrap"><div className="tbl-scroll">
            <table className="tbl">
              <thead><tr><th>Produto NF-e</th><th>Cód. Fornecedor</th><th>Unidade</th><th className="r">Quantidade</th><th className="r">V. Unitário</th><th className="c">Ação</th></tr></thead>
              <tbody>
                {!selNfe ? <tr><td colSpan={6} className="empty">Selecione uma NF-e na aba DANFE.</td></tr>
                  : erros.length === 0 ? <tr><td colSpan={6} className="empty" style={{ color: '#16a34a' }}>✓ Todos os itens estão vinculados.</td></tr>
                  : erros.map((it) => (
                    <tr key={it.id}>
                      <td>{it.descricao_nfe || '—'}</td>
                      <td className="mono" style={{ fontSize: 11, color: '#64748b' }}>{it.codigo_item_fornecedor || '—'}</td>
                      <td>{it.unidade_nfe || '—'}</td>
                      <td className="r mono">{fmtQ(it.quantidade)}</td>
                      <td className="r mono">{brl(it.valor_unitario)}</td>
                      <td className="c"><button className="corrigir" onClick={() => setVinc(it)}>Corrigir</button></td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div></div>
        </>
      )}

      {xmlOpen && <ImportXmlModal tenantId={tenantId!} vinculos={vinculos} ifv={ifv} insumos={insumos} fornecedores={fornecedores} lojas={lojas} lojaIdGlobal={lojaId} onClose={() => setXmlOpen(false)} onDone={() => { setXmlOpen(false); qc.invalidateQueries({ predicate: (q) => /mon-/i.test(String(q.queryKey[0])) }) }} onToast={showToast} />}
      {vinc && selNfe && <CorrigirItem item={vinc} nfe={selNfe} insumos={insumos} vinculos={vinculos} forn={fornByCnpj(selNfe.cnpj_emitente)} lojas={lojas} tenantId={tenantId!}
        onClose={() => setVinc(null)} onRefresh={() => qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /mon-/i.test(k) } })} onToast={showToast} />}
      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}

function CorrigirItem({ item, nfe, insumos, vinculos, forn, lojas, tenantId, onClose, onRefresh, onToast }: { item: Item; nfe: Nfe; insumos: Insumo[]; vinculos: Vinc[]; forn?: Forn; lojas: { id: string; nome: string }[]; tenantId: string; onClose: () => void; onRefresh: () => void; onToast: (m: string, t?: 'ok' | 'err') => void }) {
  const [insId, setInsId] = useState('')
  const [embDesc, setEmbDesc] = useState('')
  const [qtEmb, setQtEmb] = useState('1')
  const [probEmb, setProbEmb] = useState<string | null>(null)   // fator ambíguo/inválido (2ª entrega)
  const [codForn, setCodForn] = useState(item.codigo_item_fornecedor || '')
  const [descr, setDescr] = useState(item.descricao_nfe || '')
  const [embPadrao, setEmbPadrao] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [busca, setBusca] = useState(''); const [pag, setPag] = useState(1); const pageSize = 20
  const [saving, setSaving] = useState(false)

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const insByName = useMemo(() => new Map(insumos.map((i) => [i.nome, i.id])), [insumos])
  const insMeta = useMemo(() => Object.fromEntries(insumos.map((i) => [i.nome, fmtCod(i.codigo_interno)])) as Record<string, string>, [insumos])
  const insSel = insMap[insId]

  const { data: embOpts = [] } = useQuery({ queryKey: ['cor-emb', tenantId], queryFn: async () => { const { data } = await supabase.from('item_classificacoes').select('nome,tipo').eq('tenant_id', tenantId).eq('tipo', 'embalagem').order('nome'); return ((data ?? []) as any[]).map((e) => e.nome as string) } })
  const { data: fornVinc = [], refetch } = useQuery({ queryKey: ['cor-fv', forn?.id], enabled: !!forn?.id, queryFn: async () => { const { data } = await supabase.from('insumo_fornecedores').select('*').eq('tenant_id', tenantId).eq('fornecedor_id', forn!.id).order('id'); return (data ?? []) as IFV[] } })
  const { data: lojasFull = [] } = useQuery({ queryKey: ['cor-lojas', tenantId], queryFn: async () => { const { data } = await supabase.from('lojas').select('*').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as any[] } })
  const [empSel, setEmpSel] = useState<Set<string>>(new Set())
  const [empBusca, setEmpBusca] = useState(''); const [empSomente, setEmpSomente] = useState(false)
  const allLojaIds = () => new Set(lojasFull.map((l) => l.id as string))
  useEffect(() => { if (lojasFull.length && empSel.size === 0 && !editId) setEmpSel(allLojaIds()) }, [lojasFull])
  const empFiltradas = useMemo(() => { const b = empBusca.toLowerCase().trim(); return lojasFull.filter((l) => { if (empSomente && !empSel.has(l.id)) return false; if (b && !((l.nome_fantasia || l.nome || '') + ' ' + (l.razao_social || '') + ' ' + (l.cnpj || '')).toLowerCase().includes(b)) return false; return true }) }, [lojasFull, empBusca, empSomente, empSel])
  const toggleEmp = (id: string) => setEmpSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const todasEmp = lojasFull.length > 0 && empSel.size === lojasFull.length

  const q = Number(item.quantidade) || 0, f = parseFloat(qtEmb) || 0
  const onEmb = (val: string) => { setEmbDesc(val); const c = calcFator(val); if (c != null) setQtEmb(String(c)) }
  const reset = () => { setInsId(''); setEmbDesc(''); setQtEmb('1'); setCodForn(item.codigo_item_fornecedor || ''); setDescr(item.descricao_nfe || ''); setEmbPadrao(false); setEditId(null); setEmpSel(allLojaIds()) }
  const editar = async (v: IFV) => { setEditId(v.id); setInsId(v.insumo_id); setEmbDesc(v.embalagem_descricao || ''); setQtEmb(String(v.qtd_por_embalagem || 1)); setCodForn(v.codigo_fornecedor || ''); setDescr(v.descricao_fornecedor || ''); setEmbPadrao(!!(v as any).embalagem_padrao); try { const { data } = await supabase.from('insumo_fornecedor_lojas').select('loja_id').eq('vinculacao_id', v.id); const ids = (data ?? []).map((x: any) => x.loja_id as string); setEmpSel(ids.length ? new Set(ids) : allLojaIds()) } catch { setEmpSel(allLojaIds()) } }

  const salvar = async () => {
    if (!forn) return onToast('Fornecedor não cadastrado. Cadastre-o em Cadastros › Fornecedores antes de corrigir.', 'err')
    if (!insId) return onToast('Selecione o item interno.', 'err')
    if (probEmb) return onToast(probEmb, 'err')
    if (f <= 0) return onToast('Informe a Qt. na embalagem.', 'err')
    setSaving(true)
    try {
      const fornId = forn?.id || null
      const preco = f > 0 ? +((item.valor_unitario || 0) / f).toFixed(4) : null
      const body = { insumo_id: insId, embalagem_descricao: embDesc || null, qtd_por_embalagem: f, codigo_fornecedor: codForn || null, descricao_fornecedor: descr.trim() || null, embalagem_padrao: embPadrao, preco_unitario: preco }
      let vincId = editId || ''
      if (editId) {
        const { error } = await supabase.from('insumo_fornecedores').update(body).eq('id', editId); if (error) throw error
      } else {
        const existing = fornVinc.find((v) => v.insumo_id === insId && (codForn ? v.codigo_fornecedor === codForn : v.embalagem_descricao === embDesc))
        if (existing) { const { error } = await supabase.from('insumo_fornecedores').update(body).eq('id', existing.id); if (error) throw error; vincId = existing.id }
        else { const { data, error } = await supabase.from('insumo_fornecedores').insert({ tenant_id: tenantId, fornecedor_id: fornId, ...body }).select('id'); if (error) throw error; vincId = data![0].id }
        const ev = vinculos.find((v) => (item.codigo_item_fornecedor && v.codigo_nfe === item.codigo_item_fornecedor) || norm(v.descricao_nfe) === norm(item.descricao_nfe))
        if (ev) await supabase.from('vinculos_nfe').update({ insumo_id: insId, fator_conversao: f }).eq('id', ev.id)
        else await supabase.from('vinculos_nfe').insert({ tenant_id: tenantId, descricao_nfe: item.descricao_nfe, codigo_nfe: item.codigo_item_fornecedor || null, insumo_id: insId, fator_conversao: f })
        // propaga o vínculo pra TODOS os itens de mesmo código nas notas do MESMO fornecedor (CNPJ) —
        // ao vincular um, os outros (mesma nota e outras notas do fornecedor) já ficam vinculados
        if (item.codigo_item_fornecedor && nfe.cnpj_emitente) {
          const { data: notasForn } = await supabase.from('nfe_recebidas').select('id').eq('tenant_id', tenantId).eq('cnpj_emitente', nfe.cnpj_emitente)
          const ids = (notasForn ?? []).map((x: any) => x.id as string)
          if (ids.length) await supabase.from('nfe_itens').update({ vinculacao_id: vincId }).eq('tenant_id', tenantId).eq('codigo_item_fornecedor', item.codigo_item_fornecedor).is('vinculacao_id', null).in('nfe_id', ids)
        } else {
          await supabase.from('nfe_itens').update({ vinculacao_id: vincId }).eq('id', item.id)
        }
        const { data: upd } = await supabase.from('nfe_itens').select('vinculacao_id').eq('nfe_id', nfe.id)
        if (upd && upd.length > 0 && upd.every((x: any) => x.vinculacao_id)) await supabase.from('nfe_recebidas').update({ status: 'pronta' }).eq('id', nfe.id)
      }
      // regra de disponibilidade por loja (best-effort — só grava se a tabela existir)
      try {
        await supabase.from('insumo_fornecedor_lojas').delete().eq('vinculacao_id', vincId)
        if (empSel.size > 0 && empSel.size < lojasFull.length) await supabase.from('insumo_fornecedor_lojas').insert([...empSel].map((loja_id) => ({ tenant_id: tenantId, vinculacao_id: vincId, loja_id })))
      } catch { /* tabela ainda não criada */ }
      onToast(editId ? 'Vínculo atualizado.' : 'Vínculo incluído e item vinculado!', 'ok')
      onRefresh()
      if (editId) { await refetch(); reset() } // editando: mantém a tela aberta pra continuar
      else onClose()                           // novo vínculo: item já corrigido → fecha a tela
    } catch (e: any) { onToast('Erro: ' + e.message, 'err') } finally { setSaving(false) }
  }

  const excluir = async (v: IFV) => { if (!confirm('Excluir este vínculo?')) return; const { error } = await supabase.from('insumo_fornecedores').delete().eq('id', v.id); if (error) { onToast('Erro: ' + error.message, 'err'); return } await refetch(); onRefresh(); onToast('Vínculo excluído.', 'ok') }

  const filtrada = useMemo(() => { const b = busca.toLowerCase().trim(); return !b ? fornVinc : fornVinc.filter((v) => { const ins = insMap[v.insumo_id]; return (ins?.nome || '').toLowerCase().includes(b) || (ins?.codigo_interno || '').toLowerCase().includes(b) || (v.codigo_fornecedor || '').toLowerCase().includes(b) || (v.embalagem_descricao || '').toLowerCase().includes(b) }) }, [fornVinc, busca, insMap])
  const totalPags = Math.max(1, Math.ceil(filtrada.length / pageSize)), pagAtual = Math.min(pag, totalPags)
  const page = filtrada.slice((pagAtual - 1) * pageSize, pagAtual * pageSize)
  // só libera o "Incluir vínculo" com os obrigatórios (*) preenchidos: Item interno, Embalagem e Qt. na emb. > 0
  const camposOk = !!insSel && !!(embDesc || '').trim() && Number(String(qtEmb).replace(',', '.')) > 0

  return (
    <div className="cor-ov" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cor" onClick={(e) => e.stopPropagation()}>
        <div className="cor-hd">
          <div><h2>Corrigir item da NF-e</h2><div className="s">Vincule o item da nota fiscal a um item do seu estoque</div></div>
          <button className="cor-x" onClick={onClose}>✕</button>
        </div>

        <div className="cor-body">
          {!forn && (
            <div className="cor-aviso">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#d97706" strokeWidth={2} style={{ flexShrink: 0 }}><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>
              <span>O fornecedor desta nota <b>não está cadastrado</b>. Cadastre-o em <b>Cadastros › Fornecedores</b> (CNPJ {nfe.cnpj_emitente || '—'}) para poder corrigir os itens — sem cadastro, o vínculo ficaria "solto" e não apareceria na lista do fornecedor.</span>
            </div>
          )}
          {/* fornecedor */}
          <div className="cor-card">
            <div className="cor-st">🏢 Dados do fornecedor</div>
            <div className="cor-forn">
              <div><div className="l">Código</div><div className="v">{forn?.codigo || '—'}</div></div>
              <div><div className="l">Nome</div><div className="v">{forn?.nome || nfe.nome_emitente || '—'}</div></div>
              <div><div className="l">CNPJ</div><div className="v" style={{ fontFamily: 'var(--font-num)' }}>{nfe.cnpj_emitente || '—'}</div></div>
              <div><div className="l">Telefone</div><div className="v">—</div></div>
            </div>
          </div>

          {/* vincular novo */}
          <div className="cor-card">
            <div className="cor-st">🔗 {editId ? 'Editar vínculo' : 'Vincular novo item'}</div>
            <div className="cor-r1">
              <div className="cor-fg"><label>Código</label><input className="mono" readOnly value={insSel ? fmtCod(insSel.codigo_interno) : ''} placeholder="—" /></div>
              <div className="cor-fg"><label>Item interno (estoque) *</label><SearchSelect value={insSel?.nome || ''} options={[...new Set(insumos.map((i) => i.nome))]} meta={insMeta} placeholder="Pesquisar por nome ou código..." onChange={(nm) => setInsId(insByName.get(nm) || '')} /></div>
              <div className="cor-fg"><label>Un. controle *</label><input readOnly value={insSel?.unidade_medida || ''} placeholder="—" /></div>
              <div className="cor-fg"><label>Emb. (fornecedor) *</label><SearchSelect value={embDesc} options={embOpts} placeholder="Selecione..." onChange={onEmb} /></div>
              <div className="cor-fg"><label>Qt. na emb. *</label><NumInput className="mono" step="0.001" min="0" estrito={NUM_ESTRITO} rotulo="Qt. na embalagem" onProblema={setProbEmb} value={qtEmb} onChange={(e) => setQtEmb(e.target.value)} /></div>
            </div>
            <div className="cor-r2">
              <div className="cor-fg"><label>Código no fornecedor</label><input className="mono" value={codForn} onChange={(e) => setCodForn(e.target.value)} placeholder="(da NF-e)" /></div>
              <div className="cor-fg"><label>Descrição do item (NF-e)</label><input value={descr} onChange={(e) => setDescr(e.target.value)} /></div>
              <div className="cor-fg"><label>Valor unitário (NF-e)</label><input className="mono" readOnly value={brl(item.valor_unitario)} /></div>
              <label className="cor-chk"><input type="checkbox" checked={embPadrao} onChange={(e) => setEmbPadrao(e.target.checked)} /> Embalagem padrão deste fornecedor</label>
              <div className="cor-fg"><label>&nbsp;</label><div style={{ display: 'flex', gap: 8 }}>{editId && <button className="cor-back" style={{ height: 31 }} onClick={reset}>Cancelar</button>}<button className="cor-add" disabled={saving || !forn || !camposOk} title={!forn ? 'Cadastre o fornecedor antes de corrigir' : probEmb ? probEmb : !camposOk ? 'Preencha Item interno, Embalagem e Qt. na embalagem' : undefined} onClick={salvar}>{saving ? 'Salvando…' : (editId ? 'Salvar vínculo' : '+ Incluir vínculo')}</button></div></div>
            </div>
            {f > 0 && insSel && <div className="cor-conv">{fmtQ(q)} {item.unidade_nfe || ''} × {fmtQ(f)} = {fmtQ(q * f)} {insSel.unidade_medida || ''} no estoque · Custo/un: {brl((item.valor_unitario || 0) / f)}</div>}
          </div>

          {/* tabela vínculos */}
          <div className="cor-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9, flexWrap: 'wrap', gap: 10 }}>
              <div className="cor-st" style={{ margin: 0 }}>📋 Itens já vinculados a este fornecedor</div>
              <div className="cor-search"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg><input placeholder="Pesquisar item..." value={busca} onChange={(e) => { setBusca(e.target.value); setPag(1) }} /></div>
            </div>
            <div className="cor-tbl"><div className="cor-tbl-sc">
              <table>
                <thead><tr><th>Item interno</th><th>Descrição do item</th><th>UM</th><th>Emb. (fornec.)</th><th>Cód. fornecedor</th><th className="r">Vl. unitário</th><th className="c">Emb. padrão</th><th>Empresas</th><th className="c">Ações</th></tr></thead>
                <tbody>
                  {!forn ? <tr><td colSpan={9} style={{ textAlign: 'center', color: '#94a3b8', padding: 18 }}>Fornecedor não cadastrado — vínculos não listados.</td></tr>
                    : page.length === 0 ? <tr><td colSpan={9} style={{ textAlign: 'center', color: '#94a3b8', padding: 18 }}>Nenhum vínculo encontrado.</td></tr>
                    : page.map((v) => { const ins = insMap[v.insumo_id]; return (
                      <tr key={v.id}>
                        <td className="mono">{fmtCod(ins?.codigo_interno) || '—'}</td>
                        <td>{ins?.nome || '—'}</td>
                        <td>{ins?.unidade_medida || '—'}</td>
                        <td>{v.embalagem_descricao || '—'}</td>
                        <td className="mono">{v.codigo_fornecedor || '—'}</td>
                        <td className="r mono">{brl(v.preco_unitario)}</td>
                        <td className="c">{(v as any).embalagem_padrao ? <span className="cor-pad">★</span> : <span style={{ color: '#cbd5e1' }}>—</span>}</td>
                        <td><span className="cor-emp" onClick={() => onToast('Regras por loja: em breve.', 'ok')}>🏪 todas</span></td>
                        <td className="c"><button className="cor-ico" title="Editar" onClick={() => editar(v)}><Pencil {...ICO} /></button><button className="cor-ico del" title="Excluir" onClick={() => excluir(v)}><Trash2 {...ICO} /></button></td>
                      </tr>
                    ) })}
                </tbody>
              </table>
            </div></div>
            <div className="cor-pag">
              <span>{filtrada.length ? `Mostrando ${(pagAtual - 1) * pageSize + 1} a ${Math.min(pagAtual * pageSize, filtrada.length)} de ${filtrada.length.toLocaleString('pt-BR')} registros` : '0 registros'}</span>
              <div style={{ display: 'flex', gap: 4 }}><button className="pbtn" disabled={pagAtual === 1} onClick={() => setPag(pagAtual - 1)}>‹</button><span className="pbtn on" style={{ borderColor: '#f97316' }}>{pagAtual}</span><button className="pbtn" disabled={pagAtual === totalPags} onClick={() => setPag(pagAtual + 1)}>›</button></div>
            </div>
          </div>

          {/* empresas vinculadas */}
          <div className="cor-card">
            <div style={{ marginBottom: 9 }}><div className="cor-st" style={{ margin: 0 }}>🏢 Empresas vinculadas (regras de disponibilidade)</div><div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>Marque em quais lojas este vínculo vale. Todas marcadas = vale para todas.</div></div>
            <div className="cor-tbar">
              <label className="cor-chk" style={{ height: 'auto' }}><input type="checkbox" checked={empSomente} onChange={(e) => setEmpSomente(e.target.checked)} /> Exibir somente vinculadas</label>
              <div className="cor-search"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg><input placeholder="Digite um texto para pesquisar..." value={empBusca} onChange={(e) => setEmpBusca(e.target.value)} /></div>
              <label className="cor-chk" style={{ marginLeft: 'auto', height: 'auto' }}>Selecionar Todos <input type="checkbox" checked={todasEmp} onChange={(e) => setEmpSel(e.target.checked ? allLojaIds() : new Set())} /></label>
            </div>
            <div className="cor-tbl"><div className="cor-tbl-sc" style={{ maxHeight: 220 }}>
              <table>
                <thead><tr><th className="c" style={{ width: 36 }}>Sel.</th><th className="c" style={{ width: 70 }}>Empresa</th><th>Fantasia</th><th>Razão Social</th><th>CNPJ</th></tr></thead>
                <tbody>
                  {empFiltradas.length === 0 ? <tr><td colSpan={5} style={{ textAlign: 'center', color: '#94a3b8', padding: 16 }}>Nenhuma empresa.</td></tr>
                    : empFiltradas.map((l, i) => (
                      <tr key={l.id} onClick={() => toggleEmp(l.id)} style={{ cursor: 'pointer' }}>
                        <td className="c"><input type="checkbox" checked={empSel.has(l.id)} onChange={() => toggleEmp(l.id)} onClick={(e) => e.stopPropagation()} /></td>
                        <td className="c mono">{i + 1}</td>
                        <td>{l.nome_fantasia || l.nome || '—'}</td>
                        <td>{l.razao_social || '—'}</td>
                        <td className="mono">{l.cnpj || '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div></div>
            <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 6 }}>{todasEmp ? 'Vale para TODAS as lojas.' : `${empSel.size} de ${lojasFull.length} loja(s) selecionada(s).`}</div>
          </div>
        </div>

        <div className="cor-ft">
          <button className="cor-back" onClick={onClose}>‹ Voltar para a lista</button>
        </div>
      </div>
    </div>
  )
}

function ImportXmlModal({ tenantId, vinculos, ifv, insumos, fornecedores, lojas, lojaIdGlobal, onClose, onDone, onToast }: { tenantId: string; vinculos: Vinc[]; ifv: IFV[]; insumos: Insumo[]; fornecedores: Forn[]; lojas: { id: string; nome: string; cnpj?: string }[]; lojaIdGlobal: string | null; onClose: () => void; onDone: () => void; onToast: (m: string, t?: 'ok' | 'err') => void }) {
  const [parsed, setParsed] = useState<ReturnType<typeof parseNfeXml> | null>(null)
  const [fornId, setFornId] = useState('')
  const [lojaSel, setLojaSel] = useState('')
  const [data, setData] = useState(new Date().toISOString().split('T')[0])
  const [saving, setSaving] = useState(false)
  const [batch, setBatch] = useState<{ total: number; feito: number; reg: number; pend: number; existia: number; erro: number; done: boolean } | null>(null)
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])

  const handleFile = (file?: File | null) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const p = parseNfeXml(String(reader.result)); setParsed(p)
        const en = p.emitNome.toLowerCase()
        const fm = fornecedores.find((f) => (f.cnpj || '').replace(/\D/g, '') === p.cnpjEmit) || fornecedores.find((f) => (f.nome || '').toLowerCase() === en || (en && (f.nome || '').toLowerCase().includes(en.substring(0, 6))))
        if (fm) setFornId(fm.id)
        // auto-detecta a loja pelo CNPJ do destinatário; se não achar, usa a loja selecionada no topo
        const lm = lojas.find((l) => (l.cnpj || '').replace(/\D/g, '') === p.cnpjDest)
        setLojaSel(lm?.id || lojaIdGlobal || '')
        if (p.dhEmi) setData(p.dhEmi.slice(0, 10))
      } catch (e: any) { onToast('Erro ao ler XML: ' + e.message, 'err') }
    }
    reader.readAsText(file, 'utf-8')
  }

  const matchItem = (it: XmlItem): string | null => {
    if (it.codigo) { const d = ifv.find((v) => v.codigo_fornecedor === it.codigo && (!fornId || v.fornecedor_id === fornId)); if (d) return d.id }
    let vn = it.codigo ? vinculos.find((v) => v.codigo_nfe && v.codigo_nfe === it.codigo) : null
    if (!vn?.insumo_id) vn = vinculos.find((v) => norm(v.descricao_nfe) === norm(it.descricao))
    if (vn?.insumo_id) { const d = ifv.find((v) => v.insumo_id === vn!.insumo_id && (!fornId || v.fornecedor_id === fornId)) || ifv.find((v) => v.insumo_id === vn!.insumo_id); if (d) return d.id }
    return null
  }
  // versão do matchItem que recebe o fornecedor (o lote detecta um fornecedor por nota)
  const matchItemWith = (it: XmlItem, fId: string): string | null => {
    if (it.codigo) { const d = ifv.find((v) => v.codigo_fornecedor === it.codigo && (!fId || v.fornecedor_id === fId)); if (d) return d.id }
    let vn = it.codigo ? vinculos.find((v) => v.codigo_nfe && v.codigo_nfe === it.codigo) : null
    if (!vn?.insumo_id) vn = vinculos.find((v) => norm(v.descricao_nfe) === norm(it.descricao))
    if (vn?.insumo_id) { const d = ifv.find((v) => v.insumo_id === vn!.insumo_id && (!fId || v.fornecedor_id === fId)) || ifv.find((v) => v.insumo_id === vn!.insumo_id); if (d) return d.id }
    return null
  }
  const readXml = (file: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('falha ao ler o arquivo')); r.readAsText(file, 'utf-8') })
  const criarLote = async (p: any, status: string, lojaLocal: string | null, dataLocal: string): Promise<string> => { const { data: d, error } = await supabase.from('nfe_recebidas').insert({ tenant_id: tenantId, loja_id: lojaLocal || null, numero: p.nNF || '0', serie: p.serie || '1', chave_acesso: p.chaveAcesso || null, cnpj_emitente: p.cnpjEmit || '', nome_emitente: p.emitNome || '', data_emissao: p.dhEmi || (dataLocal + 'T12:00:00'), valor_total: p.vNF || 0, valor_titulo: p.valorTitulo || null, data_vencimento: p.dataVenc || null, status, fonte: 'upload' }).select('id'); if (error) throw error; return d![0].id }
  // LOTE (auto): vários XML de uma vez — auto-detecta fornecedor(CNPJ)/loja(CNPJ dest)/data(dhEmi), casa itens,
  // registra cada nota; itens sem match viram pendência (aguard_vinculacao). Dedup por chave (pula se já tem itens).
  const handleBatch = async (files: File[]) => {
    setBatch({ total: files.length, feito: 0, reg: 0, pend: 0, existia: 0, erro: 0, done: false })
    let reg = 0, pend = 0, existia = 0, erro = 0
    for (const file of files) {
      try {
        const p = parseNfeXml(await readXml(file))
        const en = (p.emitNome || '').toLowerCase()
        const fm = fornecedores.find((f) => (f.cnpj || '').replace(/\D/g, '') === p.cnpjEmit) || fornecedores.find((f) => (f.nome || '').toLowerCase() === en || (en && (f.nome || '').toLowerCase().includes(en.substring(0, 6))))
        const fId = fm?.id || ''
        const lm = lojas.find((l) => (l.cnpj || '').replace(/\D/g, '') === p.cnpjDest)
        const lId = lm?.id || lojaIdGlobal || null
        const dt = p.dhEmi ? p.dhEmi.slice(0, 10) : new Date().toISOString().split('T')[0]
        const matchedLocal = p.itens.map((it) => matchItemWith(it, fId))
        const pendLocal = p.itens.length - matchedLocal.filter(Boolean).length
        const status = pendLocal === 0 ? 'pronta' : 'aguard_vinculacao'
        let nfeId = '', skip = false
        if (p.chaveAcesso) {
          const { data: ex } = await supabase.from('nfe_recebidas').select('id').eq('tenant_id', tenantId).eq('chave_acesso', p.chaveAcesso).limit(1)
          if (ex && ex.length) {
            const { data: its } = await supabase.from('nfe_itens').select('id').eq('nfe_id', ex[0].id).limit(1)
            if (its && its.length) { existia++; skip = true }
            else { nfeId = ex[0].id; await supabase.from('nfe_recebidas').update({ status, loja_id: lId, numero: p.nNF || '0', serie: p.serie || '1', nome_emitente: p.emitNome, valor_total: p.vNF || 0, valor_titulo: p.valorTitulo || null, data_vencimento: p.dataVenc || null, data_emissao: p.dhEmi || (dt + 'T12:00:00'), fonte: 'upload' }).eq('id', nfeId); await supabase.from('nfe_itens').delete().eq('nfe_id', nfeId) }
          }
        }
        if (!skip) {
          if (!nfeId) nfeId = await criarLote(p, status, lId, dt)
          const rows = p.itens.map((it, i) => ({ nfe_id: nfeId, tenant_id: tenantId, n_item: it.nItem ?? (i + 1), descricao_nfe: (it.descricao || '').toUpperCase(), codigo_item_fornecedor: it.codigo || null, quantidade: it.quantidade || 0, unidade_nfe: (it.unidade || 'UN').toUpperCase(), valor_unitario: it.valorUnit || 0, valor_total: +((it.quantidade || 0) * (it.valorUnit || 0)).toFixed(2), vinculacao_id: matchedLocal[i], ...it.campos }))
          // upsert por (nfe_id, n_item): trava contra duplicação (duplo clique/corrida) — a 2ª inserção é ignorada
          const { error } = await supabase.from('nfe_itens').upsert(rows, { onConflict: 'nfe_id,n_item', ignoreDuplicates: true }); if (error) throw error
          if (pendLocal > 0) pend++; else reg++
        }
      } catch (e) { erro++; console.error('lote xml', (e as Error).message) }
      setBatch((b) => b ? { ...b, feito: b.feito + 1, reg, pend, existia, erro } : b)
    }
    setBatch((b) => b ? { ...b, done: true, reg, pend, existia, erro } : b)
  }
  const matched = parsed ? parsed.itens.map(matchItem) : []
  const okCount = matched.filter(Boolean).length
  const pend = parsed ? parsed.itens.length - okCount : 0

  const criar = async (p: any, status: string): Promise<string> => { const { data: d, error } = await supabase.from('nfe_recebidas').insert({ tenant_id: tenantId, loja_id: lojaSel || null, numero: p.nNF || '0', serie: p.serie || '1', chave_acesso: p.chaveAcesso || null, cnpj_emitente: p.cnpjEmit || '', nome_emitente: p.emitNome || '', data_emissao: p.dhEmi || (data + 'T12:00:00'), valor_total: p.vNF || 0, valor_titulo: p.valorTitulo || null, data_vencimento: p.dataVenc || null, status, fonte: 'upload' }).select('id'); if (error) throw error; return d![0].id }

  const registrar = async () => {
    if (!parsed) return
    setSaving(true)
    try {
      const p = parsed
      const status = pend === 0 ? 'pronta' : 'aguard_vinculacao'
      let nfeId = ''
      if (p.chaveAcesso) {
        const { data: ex } = await supabase.from('nfe_recebidas').select('id').eq('tenant_id', tenantId).eq('chave_acesso', p.chaveAcesso).limit(1)
        if (ex && ex.length) {
          const { data: its } = await supabase.from('nfe_itens').select('id').eq('nfe_id', ex[0].id).limit(1)
          if (its && its.length) { onToast(`NF-e ${p.nNF} já estava registrada no Monitor.`, 'ok'); setSaving(false); onDone(); return }
          nfeId = ex[0].id
          await supabase.from('nfe_recebidas').update({ status, loja_id: lojaSel || null, numero: p.nNF || '0', serie: p.serie || '1', nome_emitente: p.emitNome, valor_total: p.vNF || 0, valor_titulo: p.valorTitulo || null, data_vencimento: p.dataVenc || null, data_emissao: p.dhEmi || (data + 'T12:00:00'), fonte: 'upload' }).eq('id', nfeId)
        } else nfeId = await criar(p, status)
      } else nfeId = await criar(p, status)
      const batch = p.itens.map((it, i) => ({ nfe_id: nfeId, tenant_id: tenantId, n_item: it.nItem ?? (i + 1), descricao_nfe: (it.descricao || '').toUpperCase(), codigo_item_fornecedor: it.codigo || null, quantidade: it.quantidade || 0, unidade_nfe: (it.unidade || 'UN').toUpperCase(), valor_unitario: it.valorUnit || 0, valor_total: +((it.quantidade || 0) * (it.valorUnit || 0)).toFixed(2), vinculacao_id: matched[i], ...it.campos }))
      // upsert por (nfe_id, n_item): trava contra duplicação (duplo clique/corrida) — a 2ª inserção é ignorada
      const { error } = await supabase.from('nfe_itens').upsert(batch, { onConflict: 'nfe_id,n_item', ignoreDuplicates: true }); if (error) throw error
      onToast(pend === 0 ? `NF-e ${p.nNF} registrada e pronta para processar!` : `NF-e ${p.nNF} registrada com ${pend} item(ns) pendente(s).`, 'ok')
      onDone()
    } catch (e: any) {
      const msg = String(e?.message || e)
      // chave de acesso é única GLOBAL (chave da SEFAZ). Se a nota já existe (nesta ou em outra unidade),
      // o insert bate na constraint — mostra mensagem amigável em vez do erro cru do banco.
      if (/duplicate key|chave_acesso_unique|already exists/i.test(msg)) {
        onToast(`Esta NF-e (${parsed?.nNF ?? ''}) já está registrada no sistema. Se não a encontra no Monitor desta unidade, ela pode ter sido registrada em outra.`, 'err')
      } else {
        onToast('Erro: ' + msg, 'err')
      }
    } finally { setSaving(false) }
  }

  return (
    <div className="cor-ov" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cor" style={{ width: 'min(880px, 96vw)' }} onClick={(e) => e.stopPropagation()}>
        <div className="cor-hd"><div><h2>Entrada por NF-e / XML</h2><div className="s">Importe o XML da nota fiscal para registrar no Monitor.</div></div><button className="cor-x" onClick={onClose}>✕</button></div>
        <div className="cor-body">
          {batch ? (
            <div style={{ padding: '30px 20px', textAlign: 'center' }}>
              {!batch.done ? (
                <><div style={{ fontSize: 40 }}>⏳</div><div style={{ fontWeight: 700, marginTop: 8 }}>Importando… {batch.feito}/{batch.total}</div></>
              ) : (
                <>
                  <div style={{ fontSize: 40 }}>✅</div>
                  <div style={{ fontWeight: 700, marginTop: 8, marginBottom: 14, fontSize: 16 }}>Importação em lote concluída</div>
                  <div style={{ display: 'inline-grid', gridTemplateColumns: 'auto auto', gap: '6px 18px', textAlign: 'left', fontSize: 13.5 }}>
                    <span>✅ Registradas (prontas)</span><b>{batch.reg}</b>
                    <span>🟡 Com pendência de vínculo</span><b>{batch.pend}</b>
                    <span>↩️ Já existiam</span><b>{batch.existia}</b>
                    <span>❌ Com erro</span><b>{batch.erro}</b>
                  </div>
                  {batch.pend > 0 && <div style={{ marginTop: 14, fontSize: 12, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '8px 12px' }}>As {batch.pend} com pendência aparecem em "Para processar" no Monitor — é só vincular os itens que faltaram.</div>}
                </>
              )}
            </div>
          ) : !parsed ? (
            <div onClick={() => document.getElementById('xml-file')?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const fs = Array.from(e.dataTransfer.files || []); if (fs.length > 1) handleBatch(fs); else handleFile(fs[0]) }} style={{ border: '2px dashed #cbd5e1', borderRadius: 12, padding: '44px 20px', textAlign: 'center', cursor: 'pointer', background: '#f8fafc' }}>
              <div style={{ fontSize: 40, marginBottom: 8 }}>📄</div>
              <div style={{ fontSize: 15, fontWeight: 700 }}>Clique ou arraste o(s) arquivo(s) XML</div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>NF-e padrão SEFAZ · .xml · pode selecionar VÁRIOS (lote automático)</div>
              <input type="file" id="xml-file" accept=".xml" multiple style={{ display: 'none' }} onChange={(e) => { const fs = Array.from(e.target.files || []); if (fs.length > 1) handleBatch(fs); else handleFile(fs[0]) }} />
            </div>
          ) : (
            <>
              <div className="cor-card" style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.2fr 1fr 1fr 1fr', gap: '4px 18px', alignItems: 'end' }}>
                <div><div className="l" style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase' }}>NF-e</div><div style={{ fontWeight: 700, color: '#2563eb', fontSize: 14 }}>{parsed.nNF}/{parsed.serie}</div></div>
                <div><div className="l" style={{ fontSize: 10, color: '#94a3b8', textTransform: 'uppercase' }}>Emitente</div><div style={{ fontWeight: 600, fontSize: 12 }}>{parsed.emitNome}</div><div style={{ fontSize: 11, color: '#94a3b8' }}>{brl(parsed.vNF)}</div></div>
                <div className="cor-fg"><label>Loja (destino)</label><select value={lojaSel} onChange={(e) => setLojaSel(e.target.value)} style={!lojaSel ? { borderColor: '#f59e0b' } : undefined}><option value="">Selecione a loja…</option>{lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></div>
                <div className="cor-fg"><label>Fornecedor</label><select value={fornId} onChange={(e) => setFornId(e.target.value)}><option value="">Sem fornecedor</option>{fornecedores.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}</select></div>
                <div className="cor-fg"><label>Data de entrada</label><input type="date" value={data} onChange={(e) => setData(e.target.value)} /></div>
              </div>
              {!lojaSel && <div style={{ fontSize: 12, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '7px 10px', marginTop: 8 }}>⚠️ Selecione a loja de destino — sem ela a nota pode não aparecer no Monitor quando você filtrar por loja.</div>}
              {okCount > 0 && <div className="cor-conv">✓ {okCount} item(ns) reconhecido(s) automaticamente{pend > 0 ? ` · ${pend} pendente(s) de vínculo` : ''}.</div>}
              <div className="cor-tbl"><div className="cor-tbl-sc" style={{ maxHeight: 300 }}>
                <table>
                  <thead><tr><th>Descrição (NF-e)</th><th>Código</th><th>UM</th><th className="r">Qtd.</th><th className="r">V. Unit.</th><th>Item interno</th></tr></thead>
                  <tbody>
                    {parsed.itens.map((it, i) => { const mid = matched[i]; const v = mid ? ifv.find((x) => x.id === mid) : null; const ins = v ? insMap[v.insumo_id] : null; return (
                      <tr key={i} style={mid ? { background: '#f0fdf4' } : undefined}>
                        <td>{it.descricao}</td><td className="mono">{it.codigo || '—'}</td><td>{it.unidade}</td><td className="r mono">{fmtQ(it.quantidade)}</td><td className="r mono">{brl(it.valorUnit)}</td>
                        <td>{ins ? <span style={{ color: '#16a34a' }}>✓ {ins.nome}</span> : <span style={{ color: '#dc2626' }}>pendente</span>}</td>
                      </tr>
                    ) })}
                  </tbody>
                </table>
              </div></div>
            </>
          )}
        </div>
        <div className="cor-ft">
          {batch ? (
            <button className="cor-save" disabled={!batch.done} onClick={onDone}>{batch.done ? 'Fechar e atualizar' : `Importando… ${batch.feito}/${batch.total}`}</button>
          ) : (
            <>
              <button className="cor-back" onClick={onClose}>Cancelar</button>
              {parsed && <button className="cor-save" disabled={saving} onClick={registrar}>{saving ? 'Salvando…' : (pend === 0 ? 'Registrar no Monitor' : `Registrar no Monitor (${pend} pend.)`)}</button>}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
