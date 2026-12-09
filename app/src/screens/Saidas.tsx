import { useMemo, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useLoja } from '../lib/loja'
import { SearchSelect } from '../components/SearchSelect'
import { DetailModal } from '../components/DetailModal'
import { brlDash as brl } from '../lib/format'
import { fmtDH, isoD as iso } from '../lib/date'
import './estoque.css'
import { NumInput } from '../components/NumInput'
import { useValidacaoEstoque, traduzirErroValidacao } from '../lib/validacaoEstoque'
import { QTD_ESTRITA } from '../lib/qtd'
import { useConferenciaEstoque } from '../components/ConferenciaEstoque'

type Insumo = { id: string; nome: string; unidade_medida?: string; unidade_compra?: string }
type Saida = { id: string; insumo_id: string; loja_id?: string | null; quantidade?: number; tipo?: string; motivo?: string | null; responsavel?: string | null; criado_em?: string }
type Saldo = { insumo_id: string; loja_id?: string | null; quantidade?: number; custo_medio?: number }
type SaiForm = { insumo_id: string; quantidade: string; tipo: string; responsavel: string; data: string; motivo: string; destino: string }

const qtd = (v?: number | null) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const hojeStr = () => new Date().toISOString().split('T')[0]
// dropdowns com busca da toolbar (rótulo ↔ valor)
const SPER_OPTS = ['Período', 'Mês Atual', 'Mês Anterior']
const SPER_VAL: Record<string, string> = { 'Período': 'periodo', 'Mês Atual': 'mes_atual', 'Mês Anterior': 'mes_anterior' }
const STIPO_OPTS = ['Consumo', 'Perda', 'Vencimento', 'Transferência', 'Descarte', 'Ajuste']
const STIPO_LBL: Record<string, string> = { consumo: 'Consumo', perda: 'Perda', vencimento: 'Vencimento', transferencia: 'Transferência', descarte: 'Descarte', ajuste: 'Ajuste' }
const STIPO_VAL: Record<string, string> = { 'Consumo': 'consumo', 'Perda': 'perda', 'Vencimento': 'vencimento', 'Transferência': 'transferencia', 'Descarte': 'descarte', 'Ajuste': 'ajuste' }

const TIPO_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  consumo: { label: 'Consumo', color: '#f97316', bg: '#fff7ed' },
  perda: { label: 'Perda', color: '#ef4444', bg: '#fee2e2' },
  vencimento: { label: 'Vencimento', color: '#6366f1', bg: '#eef2ff' },
  transferencia: { label: 'Transferência', color: '#0ea5e9', bg: '#f0f9ff' },
  descarte: { label: 'Descarte', color: '#64748b', bg: '#f1f5f9' },
  ajuste: { label: 'Ajuste', color: '#d97706', bg: '#fffbeb' },
}

export function Saidas() {
  const { tenantId, usuario } = useAuth()
  const { podeEditar } = usePerms()
  const canEdit = podeEditar('estoque/saidas')   // Somente Leitura = não registra saída
  const { lojaId, lojas } = useLoja()
  const qc = useQueryClient()
  const now = new Date()
  const [busca, setBusca] = useState('')
  const [fTipo, setFTipo] = useState('')
  const [fResp, setFResp] = useState('')
  const [fMotivo, setFMotivo] = useState('')
  const [de, setDe] = useState(iso(new Date(now.getFullYear(), now.getMonth(), 1)))
  const [ate, setAte] = useState(iso(now))
  const [periodoSel, setPeriodoSel] = useState('Mês Atual')
  const [pag, setPag] = useState(1)
  const [porPag, setPorPag] = useState(10)
  const [modal, setModal] = useState(false)
  const [detalhe, setDetalhe] = useState<Saida | null>(null)
  const { toast, setToast, showToast } = useToastTipo(2800)

  const { data: insumos = [] } = useQuery({ queryKey: ['sai-insumos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida,unidade_compra').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: saldos = [] } = useQuery({ queryKey: ['sai-saldos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('*').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)) })
  const { data: saidas = [], isLoading } = useQuery({ queryKey: ['sai-saidas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saida>((f, t) => supabase.from('saidas_estoque').select('*').eq('tenant_id', tenantId).order('criado_em', { ascending: false }).order('id').range(f, t)) })
  // Parâmetro Estoque › "Permitir estoque negativo": se 'nao', bloqueia saída que supera o saldo (default = permite, como no HTML)
  const { data: params = [] } = useQuery({ queryKey: ['sai-params', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('chave,valor').eq('tenant_id', tenantId).eq('modulo', 'estoque'); return (data ?? []) as { chave: string; valor: string }[] } })
  const permiteNeg = useMemo(() => (params.find((p) => p.chave === 'permitir_negativo')?.valor) !== 'nao', [params])
  // Validação emergencial (Fase 1): ligada por tenant no banco. Desligada = comportamento antigo.
  const { cfg: valid, pronto: validPronto } = useValidacaoEstoque(tenantId, lojaId)
  const conf = useConferenciaEstoque(usuario?.id)

  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])) as Record<string, Insumo>, [insumos])
  const getSaldo = (insId: string): Saldo => saldos.find((s) => s.insumo_id === insId && (!lojaId || s.loja_id === lojaId)) || { insumo_id: insId, quantidade: 0, custo_medio: 0 }
  const resps = useMemo(() => [...new Set(saidas.map((s) => s.responsavel).filter(Boolean) as string[])].sort(), [saidas])

  const saidasL = useMemo(() => lojaId ? saidas.filter((s) => (s.loja_id || null) === lojaId) : saidas, [saidas, lojaId])
  const motivos = useMemo(() => [...new Set(saidasL.map((s) => s.motivo).filter(Boolean) as string[])].sort(), [saidasL])

  const filtrada = useMemo(() => {
    const b = busca.toLowerCase().trim()
    let rows = lojaId ? saidas.filter((s) => (s.loja_id || null) === lojaId) : saidas
    if (b) rows = rows.filter((s) => (insMap[s.insumo_id]?.nome || '').toLowerCase().includes(b))
    if (fTipo) rows = rows.filter((s) => s.tipo === fTipo)
    if (fResp) rows = rows.filter((s) => s.responsavel === fResp)
    if (fMotivo) rows = rows.filter((s) => (s.motivo || '') === fMotivo)
    if (de) rows = rows.filter((s) => (s.criado_em || '') >= de)
    if (ate) rows = rows.filter((s) => (s.criado_em || '') <= ate + 'T23:59:59')
    return rows
  }, [saidas, lojaId, busca, fTipo, fResp, fMotivo, de, ate, insMap])

  const total = filtrada.length
  const totalPags = Math.max(1, Math.ceil(total / porPag))
  const pagAtual = Math.min(pag, totalPags)
  const start = (pagAtual - 1) * porPag
  const page = filtrada.slice(start, start + porPag)

  const saveMut = useMutation({
    mutationFn: async (f: SaiForm) => {
      if (!lojaId) throw new Error('Selecione uma loja específica no topo (não "Todas as lojas") para registrar a saída.')
      if (!f.insumo_id) throw new Error('Selecione um insumo.')
      const q = parseFloat(f.quantidade) || 0
      if (q <= 0) throw new Error('Informe a quantidade.')
      if (!validPronto) throw new Error('Carregando a configuração de estoque… tente de novo em instantes.')
      const s = getSaldo(f.insumo_id)
      if (q > (s.quantidade || 0)) {
        if (!permiteNeg) throw new Error(`Saldo insuficiente: a saída de ${qtd(q)} supera o saldo (${qtd(s.quantidade || 0)}). Estoque negativo está bloqueado nos Parâmetros (Configurações › Parâmetros › Estoque).`)
        if (!valid.ativo && !confirm(`Quantidade (${qtd(q)}) supera o saldo (${qtd(s.quantidade || 0)}). Continuar?`)) throw new Error('__cancel__')
      }
      let destinoId: string | null = null
      if (f.tipo === 'transferencia') {
        destinoId = f.destino || null
        if (!destinoId) throw new Error('Selecione a loja de destino.')
        if (destinoId === lojaId) throw new Error('A loja de destino deve ser diferente da origem.')
      }
      if (valid.ativo) {
        // Conferência: quantidade normalizada + unidade; acima do saldo → justificativa; ≥10× → aprovação.
        const ins = insMap[f.insumo_id]
        const ok = await conf.pedir([{ chave: f.insumo_id, nome: ins?.nome || 'Insumo', unidade: ins?.unidade_medida || ins?.unidade_compra || 'un', quantidade: q, loja_id: lojaId, insumo_id: f.insumo_id, tipo: f.tipo }])
        if (!ok) throw new Error('__cancel__')
      }
      const dataStr = f.data || hojeStr()
      if (f.tipo === 'transferencia' && destinoId) {
        // TRANSFERÊNCIA ATÔMICA (tudo-ou-nada no banco): saída origem + entrada destino + os 2 saldos.
        // A função lê os saldos DENTRO da transação (resolve o cache velho e não perde estoque em falha parcial).
        const { error } = await supabase.rpc('transferir_estoque', { p_tenant: tenantId, p_insumo: f.insumo_id, p_origem: lojaId, p_destino: destinoId, p_qtd: q, p_data: dataStr + 'T12:00:00.000Z', p_motivo: (f.motivo || '').trim() || null, p_responsavel: (f.responsavel || '').trim() || null })
        if (error) throw error
      } else {
        // saída normal (consumo/perda) ATÔMICA (M2/M3): saída + débito do saldo numa transação com
        // trava no banco. A checagem de saldo negativo é autoritativa dentro da RPC. Custo médio não muda.
        const { error: e1 } = await supabase.rpc('registrar_saida_estoque', { p_saida: {
          tenant_id: tenantId, insumo_id: f.insumo_id, loja_id: lojaId, quantidade: q, tipo: f.tipo,
          motivo: (f.motivo || '').trim() || null, responsavel: (f.responsavel || '').trim() || null,
          criado_em: dataStr + 'T12:00:00.000Z', permite_negativo: permiteNeg,
        } })
        if (e1) throw e1
      }
      return f.tipo
    },
    onSuccess: (tipo) => {
      qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|said|entrad/i.test(k) } })
      setModal(false)
      showToast(tipo === 'transferencia' ? 'Transferência registrada (saída + entrada no destino)!' : 'Saída registrada!', 'ok')
    },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast(traduzirErroValidacao(e.message), 'err') },
  })

  const detRows = (s: Saida): [string, string][] => { const ins = insMap[s.insumo_id]; const u = ins?.unidade_medida || ins?.unidade_compra || 'un'; return [['Insumo', ins?.nome || '—'], ['Quantidade', `${qtd(s.quantidade)} ${u}`], ['Tipo', s.tipo || '—'], ['Motivo', s.motivo || '—'], ['Responsável', s.responsavel || '—'], ['Data', fmtDH(s.criado_em)]] }
  const setPreset = (label: string) => {
    const l = label || 'Período'; setPeriodoSel(l)
    const n = new Date()
    if (l === 'Mês Atual') { setDe(iso(new Date(n.getFullYear(), n.getMonth(), 1))); setAte(iso(n)) }
    else if (l === 'Mês Anterior') { setDe(iso(new Date(n.getFullYear(), n.getMonth() - 1, 1))); setAte(iso(new Date(n.getFullYear(), n.getMonth(), 0))) }
    setPag(1)
  }

  return (
    <div className="est-screen">
      {/* Barra padrão (versão B aprovada 2026-11-20): nome em cima de cada filtro; a barra só filtra; ação "Nova saída" no canto direito */}
      <div className="act-bar lbl">
        <div className="ds-field"><label>Buscar</label>
          <div className="srch">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth={2}><circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
            <input placeholder="Insumo ou código..." value={busca} onChange={(e) => { setBusca(e.target.value); setPag(1) }} />
          </div>
        </div>
        <div className="ds-field"><label>Tipo</label><div className="fbar-ss" style={{ minWidth: 140 }}><SearchSelect value={STIPO_LBL[fTipo] || ''} options={STIPO_OPTS} placeholder="Todos" onChange={(l) => { setFTipo(STIPO_VAL[l] || ''); setPag(1) }} /></div></div>
        <div className="ds-field"><label>Responsável</label><div className="fbar-ss" style={{ minWidth: 150 }}><SearchSelect value={fResp} options={resps} placeholder="Todos" onChange={(v) => { setFResp(v); setPag(1) }} /></div></div>
        <div className="ds-field"><label>Motivo</label><div className="fbar-ss" style={{ minWidth: 140 }}><SearchSelect value={fMotivo} options={motivos} placeholder="Todos" onChange={(v) => { setFMotivo(v); setPag(1) }} /></div></div>
        <div className="ds-field"><label>Período</label><div className="fbar-ss" style={{ minWidth: 125 }}><SearchSelect value={periodoSel} options={SPER_OPTS} placeholder="Período" onChange={(l) => setPreset(SPER_VAL[l] ? l : 'Período')} /></div></div>
        <div className="ds-field"><label>De</label><input type="date" className="field" value={de} onChange={(e) => { setDe(e.target.value); setPeriodoSel('Período') }} /></div>
        <div className="ds-field"><label>Até</label><input type="date" className="field" value={ate} onChange={(e) => { setAte(e.target.value); setPeriodoSel('Período') }} /></div>
        {/* espaçador: numa linha só empurra a ação pra direita; se a barra quebrar, a 2ª linha começa pela esquerda */}
        <div style={{ flex: '1 0 0', marginLeft: -10 }} />
        {canEdit
          // sempre com a aparência normal (antes ficava desbotado em "Todas as lojas"); sem loja, o clique avisa
          ? <button className="btn-pri" title={!lojaId ? 'Selecione uma loja específica no topo' : ''} onClick={() => { if (!lojaId) { showToast('Selecione uma loja específica no topo para registrar a saída.', 'err'); return } setModal(true) }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              Nova saída
            </button>
          : <span style={{ fontSize: 12, fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fcd9a4', padding: '5px 11px', borderRadius: 20, alignSelf: 'center' }}>👁 Somente leitura</span>}
      </div>

      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr><th>Data / Hora</th><th>Insumo</th><th className="c">Tipo</th><th>Motivo</th><th className="r">Quantidade</th><th>Unidade</th><th>Responsável</th><th className="c">Ações</th></tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={8} className="empty">Carregando…</td></tr>
              : page.length === 0 ? <tr><td colSpan={8} className="empty">Nenhuma saída encontrada</td></tr>
              : page.map((s) => {
                const ins = insMap[s.insumo_id]; const u = ins?.unidade_medida || ins?.unidade_compra || 'un'
                const tb = TIPO_BADGE[s.tipo || ''] || { label: s.tipo, color: '#64748b', bg: '#f1f5f9' }
                return (
                  <tr key={s.id}>
                    <td className="mono" style={{ color: '#64748b', whiteSpace: 'nowrap' }}>{fmtDH(s.criado_em)}</td>
                    <td>{ins ? ins.nome : '—'}</td>
                    <td className="c"><span className="badge-pill" style={{ background: tb.bg, color: tb.color }}>{tb.label}</span></td>
                    <td style={{ color: '#64748b' }}>{s.motivo || '—'}</td>
                    <td className="r mono">{qtd(s.quantidade)}</td>
                    <td style={{ color: '#64748b' }}>{u}</td>
                    <td style={{ color: '#64748b' }}>{s.responsavel || '—'}</td>
                    <td className="c"><button className="icon-btn" title="Ver detalhes" onClick={() => setDetalhe(s)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></button></td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div></div>

      <div className="pag-bar">
        <span>{total ? `${start + 1}–${Math.min(start + porPag, total)} de ${total}` : '0 registros'}</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button className="pag-btn" disabled={pagAtual === 1} onClick={() => setPag(pagAtual - 1)}>‹</button>
          <span className="pag-btn active">{pagAtual}</span>
          <button className="pag-btn" disabled={pagAtual === totalPags} onClick={() => setPag(pagAtual + 1)}>›</button>
        </div>
        <select className="field" style={{ height: 30, fontSize: 11 }} value={porPag} onChange={(e) => { setPorPag(Number(e.target.value)); setPag(1) }}>
          <option value={10}>10 por página</option><option value={20}>20 por página</option><option value={50}>50 por página</option>
        </select>
      </div>

      {modal && <SaidaModal insumos={insumos} lojas={lojas.filter((l) => l.id !== lojaId)} getSaldo={getSaldo} saving={saveMut.isPending} estrito={QTD_ESTRITA} onClose={() => setModal(false)} onSave={(f) => saveMut.mutate(f)} />}
      {conf.modal}
      {detalhe && <DetailModal title="Saída" rows={detRows(detalhe)} onClose={() => setDetalhe(null)} />}
      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}

function SaidaModal({ insumos, lojas, getSaldo, saving, estrito, onClose, onSave }: { insumos: Insumo[]; lojas: { id: string; nome: string }[]; getSaldo: (id: string) => Saldo; saving: boolean; estrito?: boolean; onClose: () => void; onSave: (f: SaiForm) => void }) {
  const [f, setF] = useState<SaiForm>({ insumo_id: '', quantidade: '', tipo: 'consumo', responsavel: '', data: hojeStr(), motivo: '', destino: '' })
  const [probQ, setProbQ] = useState<string | null>(null); const [aviso, setAviso] = useState('')   // número ambíguo/inválido (modo estrito)
  const set = (k: keyof SaiForm, v: string) => setF((p) => ({ ...p, [k]: v }))
  const insOptions = insumos.map((i) => i.nome)
  const insByName = new Map(insumos.map((i) => [i.nome, i.id]))
  const insSel = insumos.find((i) => i.id === f.insumo_id)
  const s = f.insumo_id ? getSaldo(f.insumo_id) : null

  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Nova Saída</h2>
        <div className="fg"><label>Insumo *</label><SearchSelect value={insSel?.nome || ''} onChange={(nm) => set('insumo_id', insByName.get(nm) || '')} options={insOptions} placeholder="Selecione..." /></div>
        {s && <div className="saldo-info">Saldo disponível: {qtd(s.quantidade || 0)} · Custo médio: {brl(s.custo_medio)}</div>}
        <div className="row2" style={{ marginBottom: 14 }}>
          <div className="fg" style={{ margin: 0 }}><label>Quantidade *</label><NumInput min="0" step="0.001" placeholder="0,000" estrito={estrito} unidade={insSel?.unidade_medida || insSel?.unidade_compra || undefined} value={f.quantidade} onChange={(e) => set('quantidade', e.target.value)} onProblema={(m) => { setProbQ(m); if (!m) setAviso('') }} /></div>
          <div className="fg" style={{ margin: 0 }}><label>Tipo *</label>
            <select value={f.tipo} onChange={(e) => set('tipo', e.target.value)}><option value="consumo">Consumo (produção)</option><option value="perda">Perda</option><option value="vencimento">Vencimento</option><option value="transferencia">Transferência</option><option value="descarte">Descarte</option></select>
          </div>
        </div>
        {f.tipo === 'transferencia' && <div className="row2" style={{ marginBottom: 14 }}>
          <div className="fg" style={{ margin: 0 }}><label>Loja de destino *</label>
            <select value={f.destino} onChange={(e) => set('destino', e.target.value)}><option value="">Selecione...</option>{lojas.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}</select>
          </div>
          <div className="fg" style={{ margin: 0 }} />
        </div>}
        <div className="row2" style={{ marginBottom: 14 }}>
          <div className="fg" style={{ margin: 0 }}><label>Responsável</label><input type="text" placeholder="Nome do responsável" value={f.responsavel} onChange={(e) => set('responsavel', e.target.value)} /></div>
          <div className="fg" style={{ margin: 0 }}><label>Data *</label><input type="date" value={f.data} onChange={(e) => set('data', e.target.value)} /></div>
        </div>
        <div className="fg"><label>Motivo / Observação</label><textarea placeholder="Descreva o motivo da saída..." value={f.motivo} onChange={(e) => set('motivo', e.target.value)} /></div>
        {aviso && <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 12px', fontSize: 12.5, marginBottom: 10 }}>{aviso}</div>}
        <div className="modal-foot">
          <button className="btn-sec" onClick={onClose}>Cancelar</button>
          <div style={{ flex: 1 }} />
          <button className="btn-pri" disabled={saving} onClick={() => (estrito && probQ ? setAviso(probQ) : onSave(f))}>{saving ? 'Salvando…' : 'Registrar saída'}</button>
        </div>
      </div>
    </div>
  )
}
