import { useEffect, useMemo, useRef, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useLoja } from '../lib/loja'
import { LojaFiltro } from '../components/LojaFiltro'
import { NoCabecalho } from '../lib/cabecalho'
import { SearchSelect } from '../components/SearchSelect'
import { brl } from '../lib/format'
import { isoD } from '../lib/date'
import { useAutoSalvarContagem, textoStatus } from '../lib/invRascunho'
import './estoque.css'
import { leitorQtd, msgAmbiguo, analisarQtd, QTD_ESTRITA } from '../lib/qtd'
import Paginacao from '../components/Paginacao'

type Insumo = { id: string; nome: string; unidade_medida?: string; unidade_compra?: string; preco_compra?: number; participa_cmv?: string; categoria?: string | null }
type Saldo = { insumo_id: string; loja_id?: string | null; quantidade?: number; custo_medio?: number }
// situação exibida na lista (mesma regra do selo da coluna Situação)
const SIT_DE = (i: { status?: string; contagem_concluida?: boolean }) => i.status === 'encerrado' ? 'Encerrado' : i.status === 'cancelado' ? 'Cancelado' : i.contagem_concluida ? 'Contagem concluída' : 'Em contagem'
const SIT_OPCOES = ['Em aberto', 'Em contagem', 'Contagem concluída', 'Encerrado', 'Cancelado', 'Todas']
type Inv = { id: string; loja_id?: string; grupo_id?: string; status?: string; tipo?: string; data_inicial?: string; data_final?: string; criado_em?: string; contagem_concluida?: boolean; concluida_em?: string | null; concluida_por?: string | null }
type InvItem = { id: string; tenant_id?: string; inventario_id: string; insumo_id: string; qtd_sistema?: number; qtd_contada?: number | null; custo_medio?: number }
type Grupo = { id: string; nome: string; tipo?: string; ativo?: boolean; itens?: { insumo_id: string }[] }
// simulação do encerramento (calculada no banco — mesma conta da confirmação)
type SimItem = { insumo_id: string; insumo: string; contada: number; ajuste: number; mov_depois: number; saldo_atual: number; saldo_final: number; divergencia: number; valor: number; negativo: boolean; entradas_depois?: number; saidas_depois?: number; acerto_saldo?: number }
type SimInv = {
  loja?: string; data_contagem: string; nivel: 'ok' | 'bloqueado'; bloqueios: string[]; orientacoes: string[]; avisos: string[]; assinatura: string
  totais: { contados: number; nao_contados: number; contados_zero: number; sem_mudanca: number; faltas: number; faltas_valor: number; sobras: number; sobras_valor: number; negativos: number; divergencias: number }
  itens: SimItem[]
  conversoes?: SimConv[]
}
// item com unidade convertida depois da contagem: a pessoa declara em que unidade contou (o banco converte pelo fator registrado)
type SimConv = { insumo_id: string; insumo: string; conversao_id: string | null; conversao_em: string | null; fator: number | null; un_antes: string | null; un_depois: string | null; contada_original: number; situacao: 'ok' | 'aguarda_declaracao' | 'nao_sei' | 'erro'; motivo: string | null; unidade_declarada: 'antiga' | 'nova' | 'nao_sei' | null; declarada_por: string | null; declarada_em: string | null; contada_convertida: number | null }
type Posicao = { insumo_id: string; posicao_na_data: number; mov_depois: number; custo: number; ajuste_lancado: number | null; encerrado_motor: boolean }
type ConvLista = { insumo_id: string; situacao: string; motivo: string | null; fator: number | null; un_antes: string | null; un_depois: string | null; contada_original: number | null; unidade_declarada: string | null; contada_convertida: number | null; posicao_convertida: number | null }
type Ocorr = { id: string; insumo_id: string; tipo: 'saldo_negativo' | 'divergencia_estrutural'; quantidade: number; situacao: string }
const OCORR_LABEL: Record<string, string> = { saldo_negativo: 'Saldo negativo após o inventário', divergencia_estrutural: 'Saldo guardado ≠ histórico de movimentações' }

const qtd = (v?: number | null) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const fmtD = (d?: string | null) => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('pt-BR') : '—'
const primeiroDiaMes = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01` }
const ultimoDiaMes = () => isoD(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0))
const TIPO_LABEL: Record<string, string> = { mensal: 'Mensal', quinzenal: 'Quinzenal', semanal: 'Semanal', avulso: 'Avulso' }

export function Inventario() {
  const { tenantId } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('estoque/inventario')   // Somente Leitura = não cria/encerra inventário
  const { lojas } = useLoja()
  const qc = useQueryClient()
  const [view, setView] = useState<'lista' | 'detalhe'>('lista')
  const [selId, setSelId] = useState<string | null>(null)
  const [fLoja, setFLoja] = useState(''); const [fGrupo, setFGrupo] = useState('')
  const [fIni, setFIni] = useState(''); const [fFim, setFFim] = useState('')
  const [fSit, setFSit] = useState('Em aberto')
  const [pag, setPag] = useState(1); const [porPag, setPorPag] = useState(10)
  const [novoOpen, setNovoOpen] = useState(false); const [gruposOpen, setGruposOpen] = useState(false)
  const { toast, setToast, showToast } = useToastTipo(2800)

  const { data: insumos = [] } = useQuery({ queryKey: ['inv-insumos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida,unidade_compra,preco_compra,participa_cmv,categoria').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: saldos = [] } = useQuery({ queryKey: ['inv-saldos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('*').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)) })
  const { data: invs = [], isLoading } = useQuery({ queryKey: ['inv-list', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Inv>((f, t) => supabase.from('inventarios').select('*').eq('tenant_id', tenantId).order('criado_em', { ascending: false }).order('id').range(f, t)) })
  // contador "X/Y contados" por inventário (itens com qtd_contada preenchida / total)
  const invIds = invs.map((i) => i.id)
  const { data: itensCount = {} as Record<string, { total: number; cont: number }> } = useQuery({
    queryKey: ['inv-counts', tenantId, invIds.join(',')], enabled: !!tenantId && invIds.length > 0,
    queryFn: async () => {
      const rows = await fetchAll<{ inventario_id: string; qtd_contada: number | null }>((f, t) => supabase.from('inventario_itens').select('inventario_id,qtd_contada').in('inventario_id', invIds).order('id').range(f, t))
      const m: Record<string, { total: number; cont: number }> = {}
      rows.forEach((r) => { const e = (m[r.inventario_id] ||= { total: 0, cont: 0 }); e.total++; if (r.qtd_contada != null) e.cont++ })
      return m
    },
  })
  const { data: grupos = [] } = useQuery({
    queryKey: ['inv-grupos', tenantId], enabled: !!tenantId,
    queryFn: async () => {
      const { data } = await supabase.from('grupos_inventario').select('*').eq('tenant_id', tenantId).eq('ativo', true).order('nome')
      const gs = (data ?? []) as Grupo[]
      if (gs.length) { const { data: its } = await supabase.from('grupos_inventario_itens').select('grupo_id,insumo_id').in('grupo_id', gs.map((g) => g.id)); const m: Record<string, { insumo_id: string }[]> = {}; (its ?? []).forEach((it: any) => { (m[it.grupo_id] = m[it.grupo_id] || []).push({ insumo_id: it.insumo_id }) }); gs.forEach((g) => g.itens = m[g.id] || []) }
      return gs
    },
  })

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const lojaMap = useMemo(() => Object.fromEntries(lojas.map((l) => [l.id, l.nome])) as Record<string, string>, [lojas])
  const grupoMap = useMemo(() => Object.fromEntries(grupos.map((g) => [g.id, g.nome])) as Record<string, string>, [grupos])

  const filtrada = useMemo(() => {
    let r = invs
    if (fLoja) r = r.filter((i) => i.loja_id === fLoja)
    if (fGrupo) r = r.filter((i) => i.grupo_id === fGrupo)
    if (fIni) r = r.filter((i) => (i.criado_em || '') >= fIni)
    if (fFim) r = r.filter((i) => (i.criado_em || '') <= fFim + 'T23:59:59')
    // situação: padrão "Em aberto" (em contagem + contagem concluída)
    if (fSit !== 'Todas') r = r.filter((i) => SIT_DE(i) === fSit || (fSit === 'Em aberto' && (SIT_DE(i) === 'Em contagem' || SIT_DE(i) === 'Contagem concluída')))
    return r
  }, [invs, fLoja, fGrupo, fIni, fFim, fSit])
  const total = filtrada.length
  const totalPags = Math.max(1, Math.ceil(total / porPag))
  const pagAtual = Math.min(pag, totalPags)
  const page = filtrada.slice((pagAtual - 1) * porPag, pagAtual * porPag)

  if (view === 'detalhe' && selId) {
    return <InvDetalhe invId={selId} insMap={insMap} lojaMap={lojaMap} grupoMap={grupoMap} canEdit={canEdit} onBack={() => { setView('lista'); setSelId(null); qc.invalidateQueries({ queryKey: ['inv-list'] }) }} showToast={showToast} toast={toast} />
  }

  return (
    <div className="est-screen">
      {/* filtros + ações numa linha só (padrão da Entradas/Saídas): filtros à esquerda, botões no canto direito */}
      <div className="ds-filterbar">
        <NoCabecalho><LojaFiltro lojas={lojas} value={fLoja} onChange={setFLoja} /></NoCabecalho>
        <div className="ds-field" style={{ minWidth: 150, flex: '0 1 190px' }}><label>Grupo de inventário</label><SearchSelect value={grupos.find((g) => g.id === fGrupo)?.nome || ''} options={grupos.map((g) => g.nome)} placeholder="Todos" onChange={(nm) => setFGrupo(grupos.find((g) => g.nome === nm)?.id || '')} /></div>
        <div className="ds-field" style={{ minWidth: 140, flex: '0 1 170px' }}><label>Situação</label><SearchSelect value={fSit} options={SIT_OPCOES} placeholder="Em aberto" onChange={(v) => { setFSit(v || 'Em aberto'); setPag(1) }} /></div>
        <div className="ds-field" style={{ flex: '0 0 140px' }}><label>De</label><input type="date" className="field" value={fIni} onChange={(e) => setFIni(e.target.value)} /></div>
        <div className="ds-field" style={{ flex: '0 0 140px' }}><label>Até</label><input type="date" className="field" value={fFim} onChange={(e) => setFFim(e.target.value)} /></div>
        {/* espaçador: numa linha só empurra os botões pra direita; se quebrar, a 2ª linha começa pela esquerda */}
        <div style={{ flex: '1 0 0', marginLeft: -12 }} />
        {canEdit ? <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn-sec" onClick={() => setGruposOpen(true)}>⚙ Grupos</button>
          <button className="btn-pri" onClick={() => setNovoOpen(true)}>+ Novo inventário</button>
        </div> : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20, alignSelf: 'center' }}>👁 Somente leitura</span>}
      </div>

      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr><th>Loja</th><th>Tipo</th><th>D. Inicial</th><th>D. Final</th><th className="c">Contagem</th><th className="c">Situação</th><th className="c">Ações</th></tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={7} className="empty">Carregando…</td></tr>
              : page.length === 0 ? <tr><td colSpan={7} className="empty">{fSit === 'Em aberto' ? 'Nenhum inventário em aberto. Use o filtro Situação para ver encerrados e cancelados.' : 'Nenhum inventário encontrado.'}</td></tr>
              : page.map((i) => {
                const st = i.status === 'encerrado' ? { t: 'Encerrado', bg: '#eff6ff', c: '#2563eb' } : i.status === 'cancelado' ? { t: 'Cancelado', bg: '#fff1f2', c: '#e11d48' } : i.contagem_concluida ? { t: 'Contagem concluída', bg: '#ecfdf5', c: '#059669' } : { t: 'Em contagem', bg: '#fffbeb', c: '#d97706' }
                return (
                  <tr key={i.id}>
                    <td>{lojaMap[i.loja_id || ''] || '—'}</td>
                    <td>{TIPO_LABEL[i.tipo || ''] || i.tipo || '—'}</td>
                    <td>{fmtD(i.data_inicial)}</td>
                    <td>{fmtD(i.data_final)}</td>
                    <td className="c mono">{itensCount[i.id] ? `${itensCount[i.id].cont}/${itensCount[i.id].total}` : '—'}</td>
                    <td className="c"><span className="badge-pill" style={{ background: st.bg, color: st.c }}>{st.t}</span></td>
                    <td className="c"><button className="icon-btn" title="Ver / contar" onClick={() => { setSelId(i.id); setView('detalhe') }}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></button></td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
        <Paginacao total={total} pag={pagAtual} porPag={porPag} opcoes={[10, 20, 50]} onPag={setPag} onPorPag={(n) => { setPorPag(n); setPag(1) }} />
      </div>

      {novoOpen && <NovoInvModal lojas={lojas} grupos={grupos} insumos={insumos} saldos={saldos} tenantId={tenantId!} onClose={() => setNovoOpen(false)} onDone={() => { setNovoOpen(false); qc.invalidateQueries({ queryKey: ['inv-list'] }); showToast('Inventário criado! O gerente já pode preenchê-lo.', 'ok') }} onErr={(m) => showToast(m, 'err')} />}
      {gruposOpen && <GruposModal grupos={grupos} insumos={insumos} tenantId={tenantId!} onClose={() => setGruposOpen(false)} onChange={() => qc.invalidateQueries({ queryKey: ['inv-grupos'] })} showToast={showToast} />}
      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}

function InvDetalhe({ invId, insMap, lojaMap, grupoMap, canEdit = true, onBack, showToast, toast }: { invId: string; insMap: Record<string, Insumo>; lojaMap: Record<string, string>; grupoMap: Record<string, string>; canEdit?: boolean; onBack: () => void; showToast: (m: string, t?: 'ok' | 'err') => void; toast: { msg: string; tipo: 'ok' | 'err' } | null }) {
  const qc = useQueryClient()
  const { tenantId } = useAuth()
  const { data: inv } = useQuery({ queryKey: ['inv-one', invId], queryFn: async () => { const { data } = await supabase.from('inventarios').select('*').eq('id', invId).limit(1); return (data?.[0] || null) as Inv | null } })
  const { data: itens = [], isLoading } = useQuery({ queryKey: ['inv-itens', invId], queryFn: async () => { const { data } = await supabase.from('inventario_itens').select('*').eq('inventario_id', invId).order('insumo_id'); return (data ?? []) as InvItem[] } })

  const isAtivo = inv?.status === 'ativo'
  // Contagem: leitura estrita ("4.800" ambíguo não é aceito) vale em TODAS as lojas — correção de erro
  // do sistema (decisão 09/12). Em branco = não contado (nunca vira 0).
  const estrito = QTD_ESTRITA
  const leitor = useRef(leitorQtd(estrito)); leitor.current = leitorQtd(estrito)
  const parseQ = (v?: string | null) => leitor.current.parse(v)
  const fmtQ = (n?: number | null) => leitor.current.fmt(n)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [orig, setOrig] = useState<Record<string, string>>({})
  // salvamento automático da contagem (não mexe no estoque — isso só no "Encerrar")
  const itemPorId = useRef<Record<string, InvItem>>({})
  const auto = useAutoSalvarContagem(async (iid, vals) => {
    const rows = Object.entries(vals)
      .filter(([id, v]) => itemPorId.current[id] && (!String(v || '').trim() || parseQ(v) != null))
      .map(([id, v]) => { const it = itemPorId.current[id]; return { id, tenant_id: it.tenant_id || tenantId, inventario_id: it.inventario_id || iid, insumo_id: it.insumo_id, qtd_contada: String(v || '').trim() ? parseQ(v) : null } })
    if (!rows.length) return
    const { error } = await supabase.from('inventario_itens').upsert(rows, { onConflict: 'id' }); if (error) throw error
  })
  const stSalvo = textoStatus(auto.status)
  useEffect(() => {
    const c: Record<string, string> = {}
    // vem EM BRANCO: só mostra valor nos itens já contados (qtd_contada salva). Em branco = ainda não contado.
    // padrão BR no campo (2,125 / 1.550) — o campo lê vírgula=decimal e ponto=milhar (parseQtdBR)
    itens.forEach((it) => { c[it.id] = it.qtd_contada != null ? fmtQ(Number(it.qtd_contada)) : '' })
    itemPorId.current = Object.fromEntries(itens.map((it) => [it.id, it]))
    setOrig(c)
    // contagem que ficou só neste aparelho (ex.: caiu o login antes de gravar) volta pra tela e é gravada
    const rec = itens.length && inv?.status === 'ativo' ? auto.recuperar(invId, c) : {}
    const nRec = Object.keys(rec).length
    setCounts(nRec ? { ...c, ...rec } : c)
    if (nRec) showToast(`${nRec} contagem(ns) que não tinham sido salvas foram recuperadas deste aparelho.`, 'ok')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itens, inv?.status, estrito])
  const digitar = (id: string, v: string) => { setCounts((c) => ({ ...c, [id]: v })); if (isAtivo && canEdit) auto.marcar(invId, id, v) }

  // Posição NA DATA DA CONTAGEM — mesma conta do encerramento (banco). Sem ela a grade comparava com uma
  // foto do saldo de quando o item entrou no inventário e podia mostrar "falta" onde o banco lança "sobra".
  // Inventário encerrado pelo motor: "antes" = posição − ajuste lançado; encerrado antigo: mantém a foto.
  const { data: posicoes } = useQuery({
    queryKey: ['inv-posicoes', invId, inv?.status], enabled: !!inv,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('inventario_posicoes', { p_inventario_id: invId })
      if (error) return null
      return Object.fromEntries(((data ?? []) as Posicao[]).map((p) => [p.insumo_id, p])) as Record<string, Posicao>
    },
  })
  const pelaData = !!posicoes && (isAtivo || Object.values(posicoes).some((p) => p.encerrado_motor))
  // Unidade convertida depois da contagem: a lista usa a MESMA conversão da janela de encerramento (banco),
  // senão misturava posição na unidade antiga com custo da unidade nova. Sem confirmação da unidade = sem valor.
  const { data: convLista } = useQuery({
    queryKey: ['inv-conv-lista', invId], enabled: !!inv && isAtivo,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('inventario_conversoes_lista', { p_inventario_id: invId })
      if (error) return null
      return Object.fromEntries(((data ?? []) as ConvLista[]).map((c) => [c.insumo_id, c])) as Record<string, ConvLista>
    },
  })
  const visItens = itens.filter((it) => insMap[it.insumo_id])
    .sort((a, b) => (insMap[a.insumo_id]?.nome || '').localeCompare(insMap[b.insumo_id]?.nome || '', 'pt-BR', { sensitivity: 'base' }))   // ordem alfabética por nome
  const rows = visItens.map((it) => {
    const p = pelaData ? posicoes?.[it.insumo_id] : undefined
    let sys = p ? Number(p.posicao_na_data) - (isAtivo ? 0 : Number(p.ajuste_lancado || 0)) : (it.qtd_sistema || 0)
    const raw = counts[it.id]
    const parsed = parseQ(raw)
    const contado = parsed != null
    const cnt = parsed ?? 0
    let dif = contado ? cnt - sys : null   // em branco (não contado) = sem diferença (não vira −saldo)
    const custo = p ? Number(p.custo || 0) : (it.custo_medio || 0)
    let conv: { pendente: string | null; cntConv: number | null; c: ConvLista } | null = null
    const c = isAtivo && contado ? convLista?.[it.insumo_id] : undefined
    if (c) {
      sys = Number(c.posicao_convertida ?? sys)
      const mesmaContagem = c.contada_original != null && Math.abs(Number(c.contada_original) - cnt) < 0.00005
      const pendente = c.situacao === 'erro' ? 'erro na conversão — corrigir pela origem'
        : !mesmaContagem ? 'contagem alterada — clique em Encerrar para simular e confirmar a unidade'
        : c.situacao === 'nao_sei' ? 'unidade não confirmada — conferência solicitada'
        : c.situacao !== 'ok' || c.contada_convertida == null ? 'unidade a confirmar (clique em Encerrar)'
        : null
      const cntConv = pendente ? null : Number(c.contada_convertida)
      dif = cntConv == null ? null : cntConv - sys
      conv = { pendente, cntConv, c }
    }
    const vDif = dif == null ? 0 : dif * custo
    return { it, sys, cnt, dif, vDif, contado, custo, conv }
  })
  const totalDif = rows.reduce((s, r) => s + r.vDif, 0)
  const nConvPend = rows.filter((r) => r.conv?.pendente).length
  // filtros da contagem (só na tela; o total do ajuste continua sendo o do inventário inteiro)
  const [fCat, setFCat] = useState('')
  const [fBusca, setFBusca] = useState('')
  const [fMostrar, setFMostrar] = useState<'todos' | 'sim' | 'nao'>('todos')
  const catDe = (insumoId: string) => (insMap[insumoId]?.categoria || '').trim() || 'Sem categoria'
  const cats = useMemo(() => [...new Set(visItens.map((it) => catDe(it.insumo_id)))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [visItens])   // eslint-disable-line react-hooks/exhaustive-deps
  const rowsVis = rows.filter((r) => {
    if (fCat && catDe(r.it.insumo_id) !== fCat) return false
    const b = fBusca.trim().toLowerCase(); if (b && !(insMap[r.it.insumo_id]?.nome || '').toLowerCase().includes(b)) return false
    if (fMostrar === 'sim' && !r.contado) return false
    if (fMostrar === 'nao' && r.contado) return false
    return true
  })
  const nContados = rows.filter((r) => r.contado).length
  const nInval = rows.filter((r) => !r.contado && String(counts[r.it.id] || '').trim()).length   // texto que não virou número

  // + Adicionar item (inventário ATIVO): entra com o saldo/custo da loja agora, igual aos itens criados no início
  const [addOpen, setAddOpen] = useState(false)
  const [addNome, setAddNome] = useState('')
  const [addGrupo, setAddGrupo] = useState(true)
  const [adding, setAdding] = useState(false)
  const jaTem = useMemo(() => new Set(itens.map((it) => it.insumo_id)), [itens])
  const addOpcoes = useMemo(() => Object.values(insMap).filter((i) => !jaTem.has(i.id)).map((i) => i.nome).sort((a, b) => a.localeCompare(b, 'pt-BR')), [insMap, jaTem])
  async function adicionarItem() {
    if (!inv || adding) return
    const ins = Object.values(insMap).find((i) => i.nome === addNome && !jaTem.has(i.id))
    if (!ins) { showToast('Escolha um insumo da lista.', 'err'); return }
    setAdding(true)
    try {
      const { data: sal } = await supabase.from('saldo_estoque').select('quantidade,custo_medio').eq('tenant_id', tenantId).eq('loja_id', inv.loja_id).eq('insumo_id', ins.id).limit(1)
      const s = (sal?.[0] || {}) as { quantidade?: number; custo_medio?: number }
      const { error } = await supabase.from('inventario_itens').insert({ tenant_id: tenantId, inventario_id: invId, insumo_id: ins.id, qtd_sistema: s.quantidade || 0, qtd_contada: null, custo_medio: s.custo_medio || 0 })
      if (error) throw error
      let noGrupo = ''
      if (addGrupo && inv.grupo_id) {
        const { data: g } = await supabase.from('grupos_inventario_itens').select('insumo_id,ordem').eq('grupo_id', inv.grupo_id)
        const lista = (g ?? []) as { insumo_id: string; ordem?: number | null }[]
        if (!lista.some((x) => x.insumo_id === ins.id)) {
          const ordem = lista.reduce((m, x) => Math.max(m, Number(x.ordem) || 0), 0) + 1
          const { error: eg } = await supabase.from('grupos_inventario_itens').insert({ tenant_id: tenantId, grupo_id: inv.grupo_id, insumo_id: ins.id, ordem })
          noGrupo = eg ? ' (não consegui incluir no grupo: ' + eg.message + ')' : ' e no grupo (vem nos próximos inventários)'
        }
      }
      qc.invalidateQueries({ queryKey: ['inv-itens', invId] }); qc.invalidateQueries({ queryKey: ['inv-grupos'] })
      showToast(`${ins.nome} adicionado ao inventário${noGrupo}.`, 'ok')
      setAddNome('')
    } catch (e) { showToast('Erro: ' + (e as Error).message, 'err') } finally { setAdding(false) }
  }

  // ENCERRAR (E2.5): salva a contagem → simula no banco (resumo) → confirma com a assinatura da simulação.
  // O banco refaz a conta na confirmação; se algo mudou no meio, recusa e pede nova simulação.
  const [sim, setSim] = useState<SimInv | null>(null)
  const chaveEnc = useRef('')
  const encMut = useMutation({
    mutationFn: async () => {
      if (!inv) return null
      if (estrito) {
        const ruins = itens.filter((it) => String(counts[it.id] || '').trim() && parseQ(counts[it.id]) == null)
        if (ruins.length) throw new Error(`${ruins.length} contagem(ns) ambígua(s) ou inválida(s) (em vermelho). Ex.: digite 4800 ou 4,8 — nunca "4.800".`)
      }
      // salva só as contagens editadas. Upsert manda a linha COM tenant_id/inventario_id/insumo_id:
      // o RLS checa o upsert como INSERT — só {id, qtd_contada} dava "violates row-level security policy".
      const updates = itens.filter((it) => counts[it.id] != null && counts[it.id] !== orig[it.id]).map((it) => ({ id: it.id, tenant_id: it.tenant_id || tenantId, inventario_id: it.inventario_id, insumo_id: it.insumo_id, qtd_contada: parseQ(counts[it.id]) ?? null }))   // apagado = não contado (antes virava 0)
      if (updates.length) { const { error } = await supabase.from('inventario_itens').upsert(updates, { onConflict: 'id' }); if (error) throw error }
      const { data, error } = await supabase.rpc('encerrar_inventario', { p_inventario_id: invId, p_dry_run: true })
      if (error) throw error
      return data as SimInv
    },
    onSuccess: (s) => { qc.invalidateQueries({ queryKey: ['inv-conv-lista', invId] }); if (s) { chaveEnc.current = crypto.randomUUID(); setSim(s) } },
    onError: (e: Error) => showToast('Erro: ' + e.message, 'err'),
  })
  const confMut = useMutation({
    mutationFn: async () => {
      if (!sim) return
      const { error } = await supabase.rpc('encerrar_inventario', { p_inventario_id: invId, p_dry_run: false, p_assinatura: sim.assinatura, p_chave: chaveEnc.current })
      if (error) throw error
    },
    onSuccess: () => { setSim(null); qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /inv-|sald|entrad|said/i.test(k) } }); showToast('Inventário encerrado e estoque ajustado.', 'ok'); onBack() },
    onError: (e: Error) => showToast('Erro: ' + e.message, 'err'),
  })
  // UNIDADE CONVERTIDA DEPOIS DA CONTAGEM: declarar em qual unidade foi contado e simular de novo (nada vem escolhido por padrão)
  const declMut = useMutation({
    mutationFn: async (p: { c: SimConv; un: 'antiga' | 'nova' | 'nao_sei' }) => {
      if (p.un === 'nao_sei' && !confirm(`${p.c.insumo}: marcar que não dá para confirmar a unidade da contagem?\n\nO inventário continua bloqueado. O item precisa ser recontado na unidade nova (${p.c.un_depois || ''}) ou ficar sem contagem neste inventário.`)) throw new Error('__cancel__')
      const { error } = await supabase.rpc('declarar_unidade_contagem', { p_inventario_id: invId, p_insumo_id: p.c.insumo_id, p_conversao_id: p.c.conversao_id, p_unidade: p.un })
      if (error) throw error
    },
    onSuccess: () => { encMut.mutate() },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast('Erro: ' + e.message, 'err') },
  })
  // REABRIR: permissão especial por loja (concedida pela diretoria em Usuários) + justificativa
  const { data: podeReabrir = false } = useQuery({
    queryKey: ['inv-pode-reabrir', inv?.loja_id], enabled: !!inv?.loja_id && !isAtivo,
    queryFn: async () => { const { data, error } = await supabase.rpc('tem_permissao_especial', { p_permissao: 'reabrir_inventario', p_loja: inv!.loja_id }); return error ? false : !!data },
  })
  const [reab, setReab] = useState<{ motivo: string } | null>(null)
  const chaveReab = useRef('')
  const reabrirMut = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('reabrir_inventario', { p: { inventario_id: invId, justificativa: reab?.motivo || '', chave: chaveReab.current } }); if (error) throw error
    },
    onSuccess: () => { setReab(null); qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /inv-/i.test(k) } }); showToast('Inventário reaberto.', 'ok'); onBack() },
    onError: (e: Error) => showToast('Erro: ' + e.message, 'err'),
  })
  // ocorrências registradas no encerramento (saldo negativo / divergência estrutural) — ficam para análise
  const { data: ocorr = [] } = useQuery({
    queryKey: ['inv-ocorr', invId], enabled: !!inv && !isAtivo,
    queryFn: async () => { const { data } = await supabase.from('inventario_ocorrencias').select('id,insumo_id,tipo,quantidade,situacao').eq('inventario_id', invId).order('tipo'); return (data ?? []) as Ocorr[] },
  })
  // Cancelar um inventário ATIVO (rascunho errado). Marca status='cancelado' → some do Portal
  // (que esconde cancelados) e da lista de ativos. NÃO mexe no estoque (nada foi ajustado ainda).
  const cancelarMut = useMutation({
    mutationFn: async () => {
      if (!confirm('Cancelar este inventário?\n\nEle sai da lista de ativos e some do Portal do Gerente. O estoque NÃO é alterado (nenhum ajuste foi feito ainda). Depois é só criar um novo.')) throw new Error('__cancel__')
      const { error } = await supabase.from('inventarios').update({ status: 'cancelado' }).eq('id', invId); if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /inv-/i.test(k) } }); showToast('Inventário cancelado.', 'ok'); onBack() },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast('Erro: ' + e.message, 'err') },
  })

  return (
    <div className="est-screen">
      <div className="inv-det-head">
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14 }}>{inv ? `${grupoMap[inv.grupo_id || ''] || 'Inventário'} · ${lojaMap[inv.loja_id || ''] || '—'}` : 'Inventário'}</div>
          <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>{inv ? `${TIPO_LABEL[inv.tipo || ''] || inv.tipo} · ${fmtD(inv.data_inicial)} a ${fmtD(inv.data_final)} · ${inv.status === 'ativo' ? 'Ativo' : 'Encerrado'}` : ''}</div>
        </div>
        {isAtivo && canEdit && (estrito && nInval > 0
          ? <span style={{ fontSize: 12, fontWeight: 600, color: '#e11d48' }}>{nInval} contagem(ns) inválida(s) — não salva(s)</span>
          : stSalvo && <span style={{ fontSize: 12, fontWeight: 600, color: stSalvo.cor }}>{stSalvo.txt}</span>)}
        <button className="btn-sec" onClick={() => { void auto.flush(); onBack() }}>← Voltar</button>
        {isAtivo && canEdit && <button className="btn-sec" onClick={() => { setAddNome(''); setAddOpen(true) }}>+ Adicionar item</button>}
        {isAtivo && canEdit && <button className="btn-sec btn-del" disabled={cancelarMut.isPending} onClick={() => cancelarMut.mutate()}>{cancelarMut.isPending ? 'Cancelando…' : '✕ Cancelar inventário'}</button>}
        {isAtivo && canEdit && <button className="btn-pri" disabled={encMut.isPending} onClick={() => encMut.mutate()}>{encMut.isPending ? 'Calculando…' : '✓ Encerrar e ajustar estoque'}</button>}
        {inv && inv.status === 'encerrado' && canEdit && <button className="btn-sec" disabled={!podeReabrir} title={podeReabrir ? 'Reabrir para corrigir a contagem' : 'Reabrir inventário exige permissão especial nesta loja (concedida pela diretoria em Usuários).'} onClick={() => { chaveReab.current = crypto.randomUUID(); setReab({ motivo: '' }) }}>↺ Reabrir</button>}
        {!canEdit && <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20 }}>👁 Somente leitura</span>}
      </div>

      {sim && (
        <div className="ov" onClick={() => { if (!confMut.isPending) setSim(null) }}>
          <div className="modal" style={{ maxWidth: 860, width: 'min(860px, 95vw)' }} onClick={(e) => e.stopPropagation()}>
            <h2>Encerrar inventário{sim.loja ? ` — ${sim.loja}` : ''} · {fmtD(sim.data_contagem)}</h2>
            {!!sim.conversoes?.length && (
              <div data-testid="inv-conversoes" style={{ border: '1px solid #c7d2fe', background: '#eef2ff', borderRadius: 8, padding: '10px 12px', marginBottom: 10, fontSize: 12.5 }}>
                <b style={{ color: '#3730a3' }}>Unidade alterada depois da contagem</b>
                <div style={{ color: '#475569', margin: '2px 0 8px' }}>Informe, item por item, em qual unidade a contagem foi feita. A contagem digitada não é alterada: o sistema converte pelo fator registrado na conversão. <b>Se não tiver certeza, marque “Não sei”</b> e peça a recontagem — não escolha por suposição.</div>
                <table className="tbl" style={{ width: '100%', minWidth: 0, background: '#fff' }}>
                  <thead><tr><th>Insumo</th><th>Mudança</th><th className="r">Contado</th><th style={{ width: '45%' }}>Situação · em qual unidade foi contado?</th></tr></thead>
                  <tbody>
                    {sim.conversoes.map((c) => {
                      const ua = c.un_antes || 'unidade antiga', un = c.un_depois || 'unidade nova'
                      const ocupado = declMut.isPending || encMut.isPending || confMut.isPending
                      const sit = c.situacao === 'erro' ? <span style={{ color: '#b91c1c', fontWeight: 600 }}>Erro na conversão: {c.motivo} — corrigir pela origem (não há liberação)</span>
                        : c.situacao === 'nao_sei' ? <span style={{ color: '#b45309', fontWeight: 600 }}>Conferência solicitada: reconte na unidade nova ({un}) ou apague a contagem do item</span>
                        : c.situacao === 'aguarda_declaracao' ? <span style={{ color: '#b45309', fontWeight: 600 }}>Falta informar a unidade{c.motivo ? ` (${c.motivo})` : ''}</span>
                        : <span style={{ color: '#15803d' }}>Contado em {c.unidade_declarada === 'antiga' ? ua : un} = <b className="mono">{qtd(c.contada_convertida)} {un}</b>{c.declarada_por ? ` · informado por ${c.declarada_por}` : ''}</span>
                      return (
                        <tr key={c.insumo_id}>
                          <td>{c.insumo}</td>
                          <td style={{ whiteSpace: 'normal' }}>{ua} → {un}{c.fator ? ` · fator ${c.fator}` : ''}{c.conversao_em ? ` · ${fmtD(c.conversao_em)}` : ''}</td>
                          <td className="r mono">{qtd(c.contada_original)}</td>
                          <td style={{ whiteSpace: 'normal' }}>{sit}
                          {c.situacao !== 'erro' && c.conversao_id && (<div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                            <button className={c.situacao === 'ok' && c.unidade_declarada === 'antiga' ? 'btn-pri' : 'btn-sec'} style={{ height: 26, padding: '0 8px', fontSize: 12 }} disabled={ocupado} onClick={() => declMut.mutate({ c, un: 'antiga' })}>Contei em {ua}</button>
                            <button className={c.situacao === 'ok' && c.unidade_declarada === 'nova' ? 'btn-pri' : 'btn-sec'} style={{ height: 26, padding: '0 8px', fontSize: 12 }} disabled={ocupado} onClick={() => declMut.mutate({ c, un: 'nova' })}>Contei em {un}</button>
                            <button className="btn-sec" style={{ height: 26, padding: '0 8px', fontSize: 12 }} disabled={ocupado} onClick={() => declMut.mutate({ c, un: 'nao_sei' })}>Não sei</button>
                          </div>)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {sim.nivel === 'bloqueado' ? (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 14px', color: '#991b1b', fontSize: 13 }}>
                <b>Não é possível encerrar.</b>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>{sim.bloqueios.map((b, i) => <li key={i}>{b}</li>)}</ul>
                {sim.orientacoes.length > 0 && <><b style={{ display: 'block', marginTop: 8 }}>Como regularizar:</b>{sim.orientacoes.map((o, i) => <div key={i}>• {o}</div>)}</>}
              </div>
            ) : (
              <>
                <p style={{ fontSize: 12.5, color: '#64748b', margin: '0 0 10px' }}><b>Saldo final = contado + entradas − saídas com data efetiva posterior à contagem.</b> Vale a data do movimento, não o dia em que foi digitado: o que tem data do dia da contagem ou anterior já está na contagem e não soma de novo. Os ajustes são lançados na <b>data da contagem</b>; falta de inventário entra como <b>ajuste</b> (não como perda).</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 10 }}>
                  {([
                    ['Contados', String(sim.totais.contados), '#0f172a', ''],
                    ['Não contados', String(sim.totais.nao_contados), sim.totais.nao_contados ? '#b45309' : '#0f172a', ''],
                    ['Faltas', String(sim.totais.faltas), '#e11d48', brl(sim.totais.faltas_valor)],
                    ['Sobras', String(sim.totais.sobras), '#16a34a', brl(sim.totais.sobras_valor)],
                    ['Sem diferença', String(sim.totais.sem_mudanca), '#0f172a', ''],
                    ['Contados zero', String(sim.totais.contados_zero), '#0f172a', ''],
                    ['Saldos negativos', String(sim.totais.negativos), sim.totais.negativos ? '#e11d48' : '#0f172a', ''],
                    ['Divergências', String(sim.totais.divergencias), sim.totais.divergencias ? '#b45309' : '#0f172a', ''],
                  ] as [string, string, string, string][]).map(([l, v, c, sub]) => (
                    <div key={l} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: '6px 10px', minWidth: 0 }}>
                      <div style={{ fontSize: 11, color: '#64748b' }}>{l}</div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 14, fontWeight: 700, color: c }}>{v}</span>
                        {sub && <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: c }}>{sub}</span>}
                      </div>
                    </div>
                  ))}
                </div>
                {sim.avisos.length > 0 && (
                  <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '8px 12px', color: '#92400e', fontSize: 12.5, marginBottom: 10 }}>
                    {sim.avisos.map((a, i) => <div key={i}>• {a}</div>)}
                  </div>
                )}
                {sim.itens.length > 0 && (
                  <div style={{ maxHeight: 300, overflowY: 'auto', overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                    <table className="tbl" style={{ width: '100%', minWidth: 0 }}>
                      <thead><tr><th>Insumo</th><th className="r">Contado</th><th className="r" title="Entradas com data efetiva posterior à contagem">Entradas posteriores</th><th className="r" title="Saídas com data efetiva posterior à contagem">Saídas posteriores</th><th className="r">Saldo hoje</th><th className="r">Saldo final</th><th>Observação</th></tr></thead>
                      <tbody>
                        {sim.itens.filter((x) => x && x.insumo_id).sort((a, b) => Number(b.negativo || Math.abs(b.divergencia) > 0.001) - Number(a.negativo || Math.abs(a.divergencia) > 0.001) || (a.insumo || '').localeCompare(b.insumo || '')).map((x) => (
                          <tr key={x.insumo_id}>
                            <td>{x.insumo}</td>
                            <td className="r mono">{qtd(x.contada)}</td>
                            <td className="r mono">{x.entradas_depois ? '+' + qtd(x.entradas_depois) : '—'}</td>
                            <td className="r mono">{x.saidas_depois ? '−' + qtd(x.saidas_depois) : '—'}</td>
                            <td className="r mono">{qtd(x.saldo_atual)}</td>
                            <td className="r mono" style={{ fontWeight: 600, color: x.saldo_final < 0 ? '#e11d48' : undefined }}>{qtd(x.saldo_final)}</td>
                            <td style={{ fontSize: 12 }}><div style={{ whiteSpace: 'normal' }}>{[x.negativo ? 'Saldo negativo (registrado)' : '', Math.abs(x.divergencia) > 0.001 ? `Saldo guardado difere do histórico em ${qtd(x.divergencia)} — acertado e registrado` : ''].filter(Boolean).join(' · ')}</div></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
            <div className="modal-foot" style={{ marginTop: 16 }}>
              <button className="btn-sec" disabled={confMut.isPending} onClick={() => setSim(null)}>{sim.nivel === 'bloqueado' ? 'Fechar' : 'Cancelar'}</button>
              <div style={{ flex: 1 }} />
              {confMut.isError && /mudou desde a simula/i.test((confMut.error as Error)?.message || '') && <button className="btn-sec" disabled={encMut.isPending} onClick={() => { confMut.reset(); encMut.mutate() }}>Simular de novo</button>}
              {sim.nivel !== 'bloqueado' && <button className="btn-pri" disabled={confMut.isPending} onClick={() => confMut.mutate()}>{confMut.isPending ? 'Encerrando…' : 'Confirmar encerramento'}</button>}
            </div>
          </div>
        </div>
      )}
      {reab && (
        <div className="ov" onClick={() => { if (!reabrirMut.isPending) setReab(null) }}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <h2>Reabrir inventário</h2>
            <p style={{ fontSize: 12.5, color: '#64748b', margin: '0 0 10px' }}>Os ajustes já lançados ficam. Ao encerrar de novo, o sistema acerta <b>só a diferença</b> da contagem corrigida (não duplica e não mexe no que veio depois). A reabertura fica registrada com a sua justificativa.</p>
            <div className="fg"><label>Justificativa *</label>
              <textarea className="field" rows={3} style={{ width: '100%', height: 'auto', padding: 8 }} value={reab.motivo} onChange={(e) => setReab({ motivo: e.target.value })} placeholder="Ex.: contagem da câmara fria foi digitada errada" />
              <div style={{ fontSize: 11, color: reab.motivo.trim().length >= 15 ? '#16a34a' : '#94a3b8', marginTop: 4 }}>{Math.min(reab.motivo.trim().length, 15)}/15 letras mínimas</div>
            </div>
            <div className="modal-foot" style={{ marginTop: 16 }}>
              <button className="btn-sec" disabled={reabrirMut.isPending} onClick={() => setReab(null)}>Cancelar</button>
              <div style={{ flex: 1 }} />
              <button className="btn-pri" disabled={reabrirMut.isPending || reab.motivo.trim().length < 15} onClick={() => reabrirMut.mutate()}>{reabrirMut.isPending ? 'Reabrindo…' : 'Reabrir'}</button>
            </div>
          </div>
        </div>
      )}
      {ocorr.length > 0 && (
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '8px 12px', margin: '0 0 10px', fontSize: 12.5, color: '#92400e' }}>
          <b>Ocorrências registradas no encerramento ({ocorr.length}) — para análise</b>
          {ocorr.map((o) => <div key={o.id}>• {insMap[o.insumo_id]?.nome || o.insumo_id}: {OCORR_LABEL[o.tipo] || o.tipo} ({qtd(o.quantidade)}){o.situacao === 'analisada' ? ' — analisada' : ''}</div>)}
        </div>
      )}
      {addOpen && (
        <div className="ov" onClick={() => setAddOpen(false)}>
          <div className="modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <h2>Adicionar item ao inventário</h2>
            <div className="fg"><label>Insumo</label><SearchSelect value={addNome} options={addOpcoes} placeholder="Buscar insumo…" onChange={(nm) => setAddNome(nm)} /></div>
            {inv?.grupo_id && <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, margin: '4px 0 0', cursor: 'pointer' }}><input type="checkbox" checked={addGrupo} onChange={(e) => setAddGrupo(e.target.checked)} /> Incluir também no grupo “{grupoMap[inv.grupo_id] || 'do inventário'}” (aparece nos próximos inventários)</label>}
            <p style={{ fontSize: 12, color: '#64748b', margin: '10px 0 0' }}>Entra com o saldo e o custo médio atuais da loja, pronto para digitar a contagem. Você pode adicionar vários, um de cada vez.</p>
            <div className="modal-foot" style={{ marginTop: 16 }}>
              <button className="btn-sec" onClick={() => setAddOpen(false)}>Fechar</button>
              <div style={{ flex: 1 }} />
              <button className="btn-pri" disabled={adding || !addNome} onClick={adicionarItem}>{adding ? 'Adicionando…' : 'Adicionar'}</button>
            </div>
          </div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '0 0 10px' }}>
        <select className="field" style={{ height: 34, minWidth: 190 }} value={fCat} onChange={(e) => setFCat(e.target.value)} aria-label="Filtrar por categoria">
          <option value="">Todas as categorias</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input className="field" style={{ height: 34, flex: 1, minWidth: 180, maxWidth: 320 }} placeholder="Buscar insumo…" value={fBusca} onChange={(e) => setFBusca(e.target.value)} />
        <select className="field" style={{ height: 34 }} value={fMostrar} onChange={(e) => setFMostrar(e.target.value as 'todos' | 'sim' | 'nao')} aria-label="Mostrar">
          <option value="todos">Todos</option><option value="nao">Não contados</option><option value="sim">Contados</option>
        </select>
        <span style={{ fontSize: 12.5, color: '#64748b', fontWeight: 600 }}>{nContados} de {rows.length} contados{rowsVis.length !== rows.length ? ` · mostrando ${rowsVis.length}` : ''}</span>
      </div>
      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr><th>Insumo</th><th>Categoria</th><th>Un.</th><th className="r" title={pelaData ? 'Posição do estoque na data da contagem (a mesma conta usada no encerramento). Os movimentos com data efetiva posterior à contagem são preservados.' : 'Saldo do sistema quando o item entrou no inventário'}>{pelaData ? `Saldo em ${fmtD(inv?.data_final || inv?.data_inicial)}` : 'Saldo sistema'}</th><th className="r">Qtd. contada</th><th className="r">Diferença</th><th className="r">Custo médio</th><th className="r">Valor ajuste</th></tr></thead>
          <tfoot><tr><td colSpan={7} style={{ textAlign: 'right', fontWeight: 700 }}>Valor total do ajuste (inventário inteiro){nConvPend ? ` — sem ${nConvPend} item(ns) com unidade a confirmar` : ''}:</td><td className="r mono" style={{ fontWeight: 700, color: totalDif >= 0 ? '#16a34a' : '#e11d48' }}>{totalDif >= 0 ? '+' : ''}{brl(totalDif)}</td></tr></tfoot>
          <tbody>
            {isLoading ? <tr><td colSpan={8} className="empty">Carregando…</td></tr>
              : rows.length === 0 ? <tr><td colSpan={8} className="empty">Sem itens.</td></tr>
              : rowsVis.length === 0 ? <tr><td colSpan={8} className="empty">Nenhum item para este filtro.</td></tr>
              : rowsVis.map(({ it, sys, cnt, dif, vDif, contado, custo, conv }) => {
                const ins = insMap[it.insumo_id]; const un = ins?.unidade_medida || ins?.unidade_compra || '—'
                const cls = dif == null ? '#cbd5e1' : dif > 0.001 ? '#16a34a' : dif < -0.001 ? '#e11d48' : '#94a3b8'; const sinal = (dif || 0) > 0 ? '+' : ''
                return (
                  <tr key={it.id}>
                    <td>{ins?.nome || it.insumo_id}</td>
                    <td style={{ color: '#64748b', fontSize: 12.5 }}>{catDe(it.insumo_id)}</td>
                    <td style={{ color: '#94a3b8' }}>{un}</td>
                    <td className="r mono">{qtd(sys)}{conv && <div style={{ fontSize: 11, color: '#64748b', fontFamily: 'inherit' }}>em {conv.c.un_depois || un} (convertido)</div>}</td>
                    <td className="r">{isAtivo && canEdit ? <input type="text" inputMode="decimal" className="field" title={(estrito && analisarQtd(counts[it.id]).status === 'ambiguo' ? msgAmbiguo(counts[it.id] || '', insMap[it.insumo_id]?.unidade_medida) : estrito ? 'Digite sem ponto de milhar: 4800 ou 4,8' : 'Padrão brasileiro: 1.550 = mil quinhentos e cinquenta · 1,55 = um vírgula cinquenta e cinco')} style={{ width: 110, height: 32, textAlign: 'right', ...((counts[it.id] || '').trim() && !contado ? { borderColor: '#e11d48', color: '#e11d48' } : {}) }} placeholder="0,000" value={counts[it.id] ?? ''} onChange={(e) => digitar(it.id, e.target.value)} onBlur={() => { const n = parseQ(counts[it.id]); if (n != null && fmtQ(n) !== counts[it.id]) digitar(it.id, fmtQ(n)) }} /> : <span className="mono">{contado ? qtd(cnt) : '—'}</span>}{conv && (conv.pendente ? <div data-conv-pendente="1" style={{ fontSize: 11, color: '#b45309', whiteSpace: 'normal', maxWidth: 220, marginLeft: 'auto' }}>{conv.c.un_antes} → {conv.c.un_depois}: {conv.pendente}</div> : <div style={{ fontSize: 11, color: '#64748b' }}>= {qtd(conv.cntConv || 0)} {conv.c.un_depois} ({conv.c.unidade_declarada === 'antiga' ? 'contado em ' + conv.c.un_antes : 'contado em ' + conv.c.un_depois})</div>)}</td>
                    <td className="r mono" style={{ color: cls }}>{dif == null ? '—' : sinal + qtd(dif)}</td>
                    <td className="r mono">{brl(custo)}</td>
                    <td className="r mono" data-valor-ajuste={it.insumo_id} style={{ color: cls }}>{dif == null ? (conv?.pendente ? 'a confirmar' : '—') : sinal + brl(vDif)}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div></div>
      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}

function NovoInvModal({ lojas, grupos, insumos, saldos, tenantId, onClose, onDone, onErr }: { lojas: { id: string; nome: string }[]; grupos: Grupo[]; insumos: Insumo[]; saldos: Saldo[]; tenantId: string; onClose: () => void; onDone: () => void; onErr: (m: string) => void }) {
  const [loja, setLoja] = useState(lojas.length === 1 ? lojas[0].id : '')
  const [grupoId, setGrupoId] = useState('')
  const [tipo, setTipo] = useState('mensal')
  const [ini, setIni] = useState(primeiroDiaMes())
  const [fim, setFim] = useState(ultimoDiaMes())
  const [saving, setSaving] = useState(false)
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])), [insumos])

  const ajustarDatas = (t: string) => {
    const d = new Date()
    if (t === 'mensal') { setIni(primeiroDiaMes()); setFim(ultimoDiaMes()) }
    else if (t === 'quinzenal') { if (d.getDate() <= 15) { setIni(primeiroDiaMes()); setFim(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-15`) } else { setIni(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-16`); setFim(ultimoDiaMes()) } }
    else if (t === 'semanal') { const dow = d.getDay() || 7; const seg = new Date(d); seg.setDate(d.getDate() - (dow - 1)); const dom = new Date(seg); dom.setDate(seg.getDate() + 6); setIni(isoD(seg)); setFim(isoD(dom)) }
    else { setIni(isoD(d)); setFim(isoD(d)) }
  }

  const criar = async () => {
    if (!loja) return onErr('Selecione a loja.')
    if (!grupoId) return onErr('Selecione um grupo.')
    if (!ini || !fim) return onErr('Informe as datas.')
    const grupo = grupos.find((g) => g.id === grupoId)
    if (!grupo?.itens?.length) return onErr('Grupo sem insumos cadastrados.')
    setSaving(true)
    try {
      const { data, error } = await supabase.from('inventarios').insert({ tenant_id: tenantId, status: 'ativo', loja_id: loja, grupo_id: grupoId, tipo, data_inicial: ini, data_final: fim, criado_em: ini + 'T12:00:00.000Z' }).select('id')
      if (error) throw error
      const invId = data?.[0]?.id
      if (!invId) throw new Error('Falha ao criar inventário.')
      const insGrupo = grupo.itens.map((it) => insMap[it.insumo_id]).filter(Boolean).sort((a, b) => a.nome.localeCompare(b.nome))
      const sld = (insId: string): Saldo => saldos.find((s) => s.insumo_id === insId && s.loja_id === loja) || { insumo_id: insId, quantidade: 0, custo_medio: 0 }
      const linhas = insGrupo.map((ins) => ({ tenant_id: tenantId, inventario_id: invId, insumo_id: ins.id, qtd_sistema: sld(ins.id).quantidade || 0, qtd_contada: null, custo_medio: sld(ins.id).custo_medio || 0 }))
      const { error: e2 } = await supabase.from('inventario_itens').insert(linhas)
      if (e2) throw e2
      onDone()
    } catch (e: any) { onErr('Erro: ' + e.message) } finally { setSaving(false) }
  }

  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Novo Inventário</h2>
        <div className="row2" style={{ marginBottom: 14 }}>
          <div className="fg" style={{ margin: 0 }}><label>Loja *</label><select value={loja} onChange={(e) => setLoja(e.target.value)}><option value="">Selecione...</option>{lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select></div>
          <div className="fg" style={{ margin: 0 }}><label>Grupo *</label><select value={grupoId} onChange={(e) => setGrupoId(e.target.value)}><option value="">Selecione...</option>{grupos.map((g) => <option key={g.id} value={g.id}>{g.nome} ({g.itens?.length || 0})</option>)}</select></div>
        </div>
        <div className="row3">
          <div className="fg" style={{ margin: 0 }}><label>Tipo</label><select value={tipo} onChange={(e) => { setTipo(e.target.value); ajustarDatas(e.target.value) }}><option value="mensal">Mensal</option><option value="quinzenal">Quinzenal</option><option value="semanal">Semanal</option><option value="avulso">Avulso</option></select></div>
          <div className="fg" style={{ margin: 0 }}><label>D. Inicial *</label><input type="date" value={ini} onChange={(e) => setIni(e.target.value)} /></div>
          <div className="fg" style={{ margin: 0 }}><label>D. Final *</label><input type="date" value={fim} onChange={(e) => setFim(e.target.value)} /></div>
        </div>
        <div className="modal-foot" style={{ marginTop: 16 }}>
          <button className="btn-sec" onClick={onClose}>Cancelar</button>
          <div style={{ flex: 1 }} />
          <button className="btn-pri" disabled={saving} onClick={criar}>{saving ? 'Criando…' : 'Iniciar inventário'}</button>
        </div>
      </div>
    </div>
  )
}

function GruposModal({ grupos, insumos, tenantId, onClose, onChange, showToast }: { grupos: Grupo[]; insumos: Insumo[]; tenantId: string; onClose: () => void; onChange: () => void; showToast: (m: string, t?: 'ok' | 'err') => void }) {
  const [edit, setEdit] = useState<Grupo | 'novo' | null>(null)

  const excluir = async (id: string) => {
    if (!confirm('Excluir este grupo? Os inventários realizados não serão afetados.')) return
    const { error } = await supabase.from('grupos_inventario').delete().eq('id', id)
    if (error) { showToast('Erro: ' + error.message, 'err'); return }
    showToast('Grupo excluído.', 'ok'); onChange()
  }

  if (edit) return <GrupoEditModal grupo={edit === 'novo' ? null : edit} insumos={insumos} tenantId={tenantId!} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); onChange() }} showToast={showToast} />

  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(620px, 95vw)' }}>
        <h2>Grupos de Inventário</h2>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}><button className="btn-pri" onClick={() => setEdit('novo')}>+ Novo grupo</button></div>
        <div className="tbl-wrap"><div className="tbl-scroll" style={{ maxHeight: '50vh' }}>
          <table className="tbl">
            <thead><tr><th>Nome</th><th>Tipo</th><th className="r">Itens</th><th className="c">Ações</th></tr></thead>
            <tbody>
              {grupos.length === 0 ? <tr><td colSpan={4} className="empty">Nenhum grupo cadastrado</td></tr>
                : grupos.map((g) => <tr key={g.id}>
                  <td>{g.nome}</td>
                  <td style={{ color: '#94a3b8' }}>{TIPO_LABEL[g.tipo || ''] || g.tipo || '—'}</td>
                  <td className="r mono">{g.itens?.length || 0}</td>
                  <td className="c"><div style={{ display: 'flex', gap: 6, justifyContent: 'center' }}><button className="btn-sec" style={{ height: 30 }} onClick={() => setEdit(g)}>Editar</button><button className="btn-sec btn-del" style={{ height: 30 }} onClick={() => excluir(g.id)}>Excluir</button></div></td>
                </tr>)}
            </tbody>
          </table>
        </div></div>
        <div className="modal-foot" style={{ marginTop: 14 }}><div style={{ flex: 1 }} /><button className="btn-sec" onClick={onClose}>Fechar</button></div>
      </div>
    </div>
  )
}

function GrupoEditModal({ grupo, insumos, tenantId, onClose, onSaved, showToast }: { grupo: Grupo | null; insumos: Insumo[]; tenantId: string; onClose: () => void; onSaved: () => void; showToast: (m: string, t?: 'ok' | 'err') => void }) {
  const [nome, setNome] = useState(grupo?.nome || '')
  const [tipo, setTipo] = useState(grupo?.tipo || 'mensal')
  const [sel, setSel] = useState<Set<string>>(new Set((grupo?.itens || []).map((i) => i.insumo_id)))
  const [busca, setBusca] = useState('')
  const [soCmv, setSoCmv] = useState(false)
  const [saving, setSaving] = useState(false)
  const filtrados = insumos.filter((i) => i.nome.toLowerCase().includes(busca.toLowerCase().trim()) && (!soCmv || i.participa_cmv !== 'nao'))
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  // "marcar todos" opera sobre a lista JÁ filtrada (busca + CMV) — assim dá pra filtrar só CMV e marcar tudo
  const allSel = filtrados.length > 0 && filtrados.every((i) => sel.has(i.id))
  const toggleAll = () => setSel((s) => { const n = new Set(s); if (allSel) filtrados.forEach((i) => n.delete(i.id)); else filtrados.forEach((i) => n.add(i.id)); return n })

  const salvar = async () => {
    if (!nome.trim()) return showToast('Informe o nome do grupo.', 'err')
    if (!sel.size) return showToast('Selecione ao menos um insumo.', 'err')
    setSaving(true)
    try {
      let grupoId = grupo?.id
      let antigos: { insumo_id: string; ordem: number }[] = []
      if (grupoId) {
        const { error } = await supabase.from('grupos_inventario').update({ nome: nome.trim(), tipo }).eq('id', grupoId); if (error) throw error
        // guarda os itens atuais ANTES de apagar, pra poder restaurar se o insert dos novos falhar
        const { data: old } = await supabase.from('grupos_inventario_itens').select('insumo_id,ordem').eq('grupo_id', grupoId)
        antigos = (old ?? []) as { insumo_id: string; ordem: number }[]
        await supabase.from('grupos_inventario_itens').delete().eq('grupo_id', grupoId)
      } else {
        const { data, error } = await supabase.from('grupos_inventario').insert({ tenant_id: tenantId, nome: nome.trim(), tipo, ativo: true }).select('id'); if (error) throw error
        grupoId = data?.[0]?.id; if (!grupoId) throw new Error('Falha ao criar grupo.')
      }
      const linhas = [...sel].map((insId, ordem) => ({ tenant_id: tenantId, grupo_id: grupoId, insumo_id: insId, ordem }))
      const { error: e2 } = await supabase.from('grupos_inventario_itens').insert(linhas)
      if (e2) {
        // COMPENSAÇÃO: repõe os itens antigos pra não deixar o grupo vazio (perda de dado)
        if (antigos.length) await supabase.from('grupos_inventario_itens').insert(antigos.map((o) => ({ tenant_id: tenantId, grupo_id: grupoId, insumo_id: o.insumo_id, ordem: o.ordem })))
        throw e2
      }
      showToast(`Grupo "${nome}" salvo com ${linhas.length} insumos!`, 'ok'); onSaved()
    } catch (e: any) { showToast('Erro: ' + e.message, 'err') } finally { setSaving(false) }
  }

  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 'min(860px, 95vw)' }}>
        <h2>{grupo ? 'Editar Grupo' : 'Novo Grupo'}</h2>
        <div className="row2" style={{ marginBottom: 14 }}>
          <div className="fg" style={{ margin: 0 }}><label>Nome *</label><input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex: Geladeira" /></div>
          <div className="fg" style={{ margin: 0 }}><label>Tipo</label><select value={tipo} onChange={(e) => setTipo(e.target.value)}><option value="mensal">Mensal</option><option value="quinzenal">Quinzenal</option><option value="semanal">Semanal</option><option value="avulso">Avulso</option></select></div>
        </div>
        <div className="fg" style={{ marginBottom: 6 }}><label>Insumos ({sel.size} selecionados)</label><input placeholder="Buscar insumo..." value={busca} onChange={(e) => setBusca(e.target.value)} /></div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, margin: '0 2px 8px', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: '#475569', cursor: 'pointer' }}><input type="checkbox" style={{ accentColor: '#f97316' }} checked={soCmv} onChange={(e) => setSoCmv(e.target.checked)} /> Somente participam do CMV</label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 600, color: '#334155', cursor: 'pointer' }}><input type="checkbox" style={{ accentColor: '#f97316' }} checked={allSel} onChange={toggleAll} /> Marcar todos ({filtrados.length})</label>
        </div>
        <div style={{ maxHeight: '52vh', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 9, padding: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '1px 14px', alignContent: 'start' }}>
          {filtrados.length === 0 ? <div style={{ gridColumn: '1 / -1', padding: 12, fontSize: 13, color: '#94a3b8', textAlign: 'center' }}>Nenhum insumo encontrado.</div>
            : filtrados.map((i) => <label key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', fontSize: 13, cursor: 'pointer' }}><input type="checkbox" style={{ accentColor: '#f97316', flex: 'none' }} checked={sel.has(i.id)} onChange={() => toggle(i.id)} /> <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.nome}</span></label>)}
        </div>
        <div className="modal-foot" style={{ marginTop: 14 }}>
          <button className="btn-sec" onClick={onClose}>Cancelar</button>
          <div style={{ flex: 1 }} />
          <button className="btn-pri" disabled={saving} onClick={salvar}>{saving ? 'Salvando…' : 'Salvar grupo'}</button>
        </div>
      </div>
    </div>
  )
}
