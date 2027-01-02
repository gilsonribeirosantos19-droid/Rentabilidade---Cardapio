import { useMemo, useRef, useState } from 'react'
import { useToastTipo } from '../lib/toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { usePerms } from '../lib/perms'
import { useLoja } from '../lib/loja'
import { SearchSelect } from '../components/SearchSelect'
import { DetailModal } from '../components/DetailModal'
import { brlDash as brl } from '../lib/format'
import { fmtDH, fmtDataMov, isoD as iso, diaLocal } from '../lib/date'
import './estoque.css'
import { NumInput } from '../components/NumInput'
import { useValidacaoEstoque, traduzirErroValidacao } from '../lib/validacaoEstoque'
import { QTD_ESTRITA } from '../lib/qtd'
import { useConferenciaEstoque } from '../components/ConferenciaEstoque'
import Paginacao from '../components/Paginacao'
import { PeriodoSelect } from '../components/PeriodoSelect'
import { useCorrecoesTransf } from '../lib/correcaoTransf'

type Insumo = { id: string; nome: string; unidade_medida?: string; unidade_compra?: string }
type Saida = { id: string; insumo_id: string; loja_id?: string | null; quantidade?: number; tipo?: string; motivo?: string | null; responsavel?: string | null; criado_em?: string; transferencia_id?: string | null; custo_unitario?: number | null }
// E2.7 · transferência pelo motor: simulação (só leitura) → confirmação → gravação com chave contra repetição
type TransfProb = { codigo: string; mensagem: string }
type TransfSim = { ok?: boolean; problemas?: TransfProb[]; item?: string; origem?: string; destino?: string; quantidade?: number; custo_unitario?: number | null; valor?: number | null
  origem_qtd_antes?: number; origem_qtd_depois?: number; destino_qtd_antes?: number; destino_qtd_depois?: number; destino_custo_antes?: number; destino_custo_depois?: number | null }
type TransfPend = { f: SaiForm; q: number; origem: string; destino: string; data: string; sim: TransfSim; chave: string; erro: string; incerto?: boolean }
type TransfReg = { id: string; saida_id: string; situacao: string }
// sem resposta do servidor (conexão caiu): NÃO dá para afirmar que não gravou — o reenvio com a mesma chave esclarece
const semResposta = (m: string) => /failed to fetch|fetch failed|networkerror|network request|load failed|err_internet|err_network|aborted/i.test(m)
const msgTransfNaoInstalada = (m: string) => /transferir_estoque_simular|estornar_transferencia/.test(m) && /find|exist|encontr/i.test(m)
  ? 'A transferência pelo motor ainda não está instalada neste banco. Nada foi gravado.' : m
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
  const [transf, setTransf] = useState<TransfPend | null>(null)
  const [estorno, setEstorno] = useState<Saida | null>(null)
  const transfEnviando = useRef(false)   // clique duplo: o 2º clique não chega a enviar (a chave já protege o banco)
  const { toast, setToast, showToast } = useToastTipo(2800)

  const { data: insumos = [] } = useQuery({ queryKey: ['sai-insumos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Insumo>((f, t) => supabase.from('insumos').select('id,nome,unidade_medida,unidade_compra').eq('tenant_id', tenantId).eq('ativo', true).order('nome').order('id').range(f, t)) })
  const { data: saldos = [] } = useQuery({ queryKey: ['sai-saldos', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saldo>((f, t) => supabase.from('saldo_estoque').select('*').eq('tenant_id', tenantId).order('insumo_id').order('id').range(f, t)) })
  const { data: saidas = [], isLoading } = useQuery({ queryKey: ['sai-saidas', tenantId], enabled: !!tenantId, queryFn: () => fetchAll<Saida>((f, t) => supabase.from('saidas_estoque_vivas').select('*').eq('tenant_id', tenantId).order('criado_em', { ascending: false }).order('id').range(f, t)) })
  // Parâmetro Estoque › "Permitir estoque negativo": se 'nao', bloqueia saída que supera o saldo (default = permite, como no HTML)
  const { data: params = [] } = useQuery({ queryKey: ['sai-params', tenantId], enabled: !!tenantId, queryFn: async () => { const { data } = await supabase.from('parametros').select('chave,valor').eq('tenant_id', tenantId).eq('modulo', 'estoque'); return (data ?? []) as { chave: string; valor: string }[] } })
  // registros de transferência (E2.7): só para saber qual saída é a ORIGINAL (botão Estornar). Sem a tabela → lista vazia.
  const { data: transfRegs = [] } = useQuery({ queryKey: ['sai-transf', tenantId], enabled: !!tenantId, queryFn: async () => { const { data, error } = await supabase.from('transferencias_estoque').select('id,saida_id,situacao').eq('tenant_id', tenantId); return error ? [] : (data ?? []) as TransfReg[] } })
  const transfPorSaida = useMemo(() => new Map(transfRegs.map((t) => [t.saida_id, t])), [transfRegs])
  // E2.8: transferência com custo corrigido pela retificação — a linha vigente é a saída nova; o original fica guardado
  const { porSaidaNova: corrPorSaida } = useCorrecoesTransf(tenantId)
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
    if (de) rows = rows.filter((s) => diaLocal(s.criado_em) >= de)
    if (ate) rows = rows.filter((s) => diaLocal(s.criado_em) <= ate)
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
        // E2.7: primeiro SIMULA (só leitura) e mostra a confirmação; a gravação é no botão "Confirmar transferência".
        // A chave é gerada uma vez por confirmação: clique duplo/reenvio não lança de novo.
        const pData = dataStr + 'T12:00:00.000Z'
        const { data: sim, error } = await supabase.rpc('transferir_estoque_simular', { p: { tenant_id: tenantId, insumo_id: f.insumo_id, origem_id: lojaId, destino_id: destinoId, quantidade: q, data: pData } })
        if (error) throw new Error(msgTransfNaoInstalada(error.message))
        setTransf({ f, q, origem: lojaId, destino: destinoId, data: pData, sim: (sim || {}) as TransfSim, chave: crypto.randomUUID(), erro: '' })
        return '__simulado__'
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
      if (tipo === '__simulado__') return   // abre a confirmação; o formulário continua aberto e preenchido
      qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|said|entrad/i.test(k) } })
      setModal(false)
      showToast(tipo === 'transferencia' ? 'Transferência registrada (saída + entrada no destino)!' : 'Saída registrada!', 'ok')
    },
    onError: (e: Error) => { if (e.message !== '__cancel__') showToast(traduzirErroValidacao(e.message), 'err') },
  })

  const invalidaEstoque = () => qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && /sald|said|entrad|transf/i.test(k) } })
  const transfMut = useMutation({
    mutationFn: async (t: TransfPend) => {
      const { data, error } = await supabase.rpc('transferir_estoque', { p_tenant: tenantId, p_insumo: t.f.insumo_id, p_origem: t.origem, p_destino: t.destino, p_qtd: t.q, p_data: t.data,
        p_motivo: (t.f.motivo || '').trim() || null, p_responsavel: (t.f.responsavel || '').trim() || null, p_chave: t.chave })
      if (error) throw error
      return (data || {}) as { duplicada?: boolean }
    },
    onSuccess: (r) => {
      invalidaEstoque(); setTransf(null); setModal(false)
      showToast(r.duplicada ? 'Transferência registrada uma única vez: o envio repetido foi reconhecido e não lançou em dobro.' : 'Transferência registrada: saída na origem e entrada no destino pelo mesmo valor.', 'ok')
    },
    // não gravou: mantém a confirmação e o formulário preenchidos, com o motivo e o próximo passo
    onError: (e: Error) => setTransf((p) => (p ? { ...p, erro: msgTransfNaoInstalada(e.message), incerto: semResposta(e.message) } : p)),
  })

  const detRows = (s: Saida): [string, string][] => {
    const ins = insMap[s.insumo_id]; const u = ins?.unidade_medida || ins?.unidade_compra || 'un'
    const base: [string, string][] = [['Insumo', ins?.nome || '—'], ['Quantidade', `${qtd(s.quantidade)} ${u}`], ['Tipo', s.tipo || '—'], ['Motivo', s.motivo || '—'], ['Responsável', s.responsavel || '—'], ['Data', fmtDH(s.criado_em)]]
    if (s.tipo !== 'transferencia') return base
    const c = corrPorSaida.get(s.id)
    if (!c) return [...base, ['Custo unitário', brl(s.custo_unitario)], ['Valor', brl((s.custo_unitario || 0) * (s.quantidade || 0))]]
    return [...base,
      ['Custo original (gravado na transferência)', brl(c.custo_antes)], ['Custo corrigido (retificação)', brl(c.custo_depois)],
      ['Valor original', brl(c.custo_antes * c.quantidade)], ['Valor corrigido', brl(c.custo_depois * c.quantidade)],
      ['Corrigida em', fmtDH(c.criado_em) + ' · pela retificação da loja de origem'],
      ['Histórico', 'Saída original e estorno guardados; o registro da transferência não muda. Quantidades não mudaram.']]
  }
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
        <div className="ds-field"><label>Período</label><div className="fbar-ss" style={{ minWidth: 125 }}><PeriodoSelect value={periodoSel} options={SPER_OPTS} onChange={(l) => setPreset(SPER_VAL[l] ? l : 'Período')} /></div></div>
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
          <thead><tr><th>Data</th><th>Insumo</th><th className="c">Tipo</th><th>Motivo</th><th className="r">Quantidade</th><th>Unidade</th><th>Responsável</th><th className="c">Ações</th></tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={8} className="empty">Carregando…</td></tr>
              : page.length === 0 ? <tr><td colSpan={8} className="empty">Nenhuma saída encontrada</td></tr>
              : page.map((s) => {
                const ins = insMap[s.insumo_id]; const u = ins?.unidade_medida || ins?.unidade_compra || 'un'
                const tb = TIPO_BADGE[s.tipo || ''] || { label: s.tipo, color: '#64748b', bg: '#f1f5f9' }
                return (
                  <tr key={s.id}>
                    <td className="mono" style={{ color: '#64748b', whiteSpace: 'nowrap' }}>{fmtDataMov(s.criado_em)}</td>
                    <td>{ins ? ins.nome : '—'}</td>
                    <td className="c"><span className="badge-pill" style={{ background: tb.bg, color: tb.color }}>{tb.label}</span></td>
                    <td style={{ color: '#64748b' }}>{s.motivo || '—'}</td>
                    <td className="r mono">{qtd(s.quantidade)}</td>
                    <td style={{ color: '#64748b' }}>{u}</td>
                    <td style={{ color: '#64748b' }}>{s.responsavel || '—'}</td>
                    <td className="c" style={{ whiteSpace: 'nowrap' }}><button className="icon-btn" title="Ver detalhes" onClick={() => setDetalhe(s)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg></button>
                      {(() => { const cr = s.tipo === 'transferencia' ? corrPorSaida.get(s.id) : undefined
                        if (cr) return <span className="badge-pill" title={`Custo corrigido pela retificação em ${fmtDH(cr.criado_em)}: ${brl(cr.custo_antes)} → ${brl(cr.custo_depois)}. O estorno desta transferência fica bloqueado: qualquer nova correção segue pela retificação.`} style={{ background: '#ecfdf5', color: '#047857', marginLeft: 6 }}>Custo corrigido</span>
                        const tr = s.tipo === 'transferencia' ? transfPorSaida.get(s.id) : undefined; if (!tr) return null
                        return tr.situacao === 'estornada'
                          ? <span className="badge-pill" style={{ background: '#f1f5f9', color: '#64748b', marginLeft: 6 }}>Estornada</span>
                          : canEdit ? <button className="icon-btn" title="Estornar transferência (contra-lançamento nas duas lojas)" style={{ marginLeft: 4 }} onClick={() => setEstorno(s)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg></button> : null })()}
                    </td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>
        <Paginacao total={total} pag={pagAtual} porPag={porPag} opcoes={[10, 20, 50]} onPag={setPag} onPorPag={(n) => { setPorPag(n); setPag(1) }} />
      </div>

      {modal && <SaidaModal insumos={insumos} lojas={lojas.filter((l) => l.id !== lojaId)} getSaldo={getSaldo} saving={saveMut.isPending} estrito={QTD_ESTRITA} onClose={() => setModal(false)} onSave={(f) => saveMut.mutate(f)} />}
      {transf && <TransfConfirm t={transf} saving={transfMut.isPending} onClose={() => setTransf(null)} onConfirm={() => { if (transfEnviando.current) return; transfEnviando.current = true; transfMut.mutate(transf, { onSettled: () => { transfEnviando.current = false } }) }} />}
      {estorno && transfPorSaida.get(estorno.id) && <EstornoModal transfId={transfPorSaida.get(estorno.id)!.id} nome={insMap[estorno.insumo_id]?.nome || 'Insumo'} qtdTxt={qtd(estorno.quantidade)}
        onClose={() => setEstorno(null)} onDone={() => { invalidaEstoque(); setEstorno(null); showToast('Transferência estornada: contra-lançamento nas duas lojas pelo valor registrado.', 'ok') }} />}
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
        {f.tipo === 'transferencia' && <div style={{ fontSize: 12, color: '#475569', background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 8, padding: '8px 12px', marginBottom: 14 }}>
          Diferença no recebimento: o destino confere o recebido e só então lança a diferença como perda ou ajuste, com motivo citando a transferência.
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

const num4 = (v?: number | null) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 4 })
const cus = (v?: number | null) => v == null ? '—' : 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const caixaErro = { color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '8px 12px', fontSize: 12.5, marginBottom: 10 } as const

function TransfConfirm({ t, saving, onClose, onConfirm }: { t: TransfPend; saving: boolean; onClose: () => void; onConfirm: () => void }) {
  const sim = t.sim; const probs = sim.problemas || []
  const linha = (k: string, v: string) => <tr><td style={{ color: '#64748b', padding: '4px 10px 4px 0' }}>{k}</td><td className="mono" style={{ padding: '4px 0' }}>{v}</td></tr>
  return (
    <div className="ov" style={{ zIndex: 1001 }} onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Confirmar transferência</h2>
        <table style={{ fontSize: 13, marginBottom: 12 }}><tbody>
          {linha('Item', sim.item || '—')}
          {linha('De → Para', (sim.origem || '—') + ' → ' + (sim.destino || '—'))}
          {linha('Quantidade', num4(sim.quantidade ?? t.q))}
          {linha('Custo unitário (custo médio da origem, congelado)', cus(sim.custo_unitario))}
          {linha('Valor total', sim.valor == null ? '—' : brl(sim.valor))}
          {linha('Origem: saldo', num4(sim.origem_qtd_antes) + ' → ' + num4(sim.origem_qtd_depois))}
          {linha('Destino: saldo', num4(sim.destino_qtd_antes) + ' → ' + num4(sim.destino_qtd_depois))}
          {linha('Destino: custo médio', cus(sim.destino_custo_antes) + ' → ' + cus(sim.destino_custo_depois))}
        </tbody></table>
        {probs.length > 0 && <div style={caixaErro}>
          <b>Não é possível transferir. Nada foi gravado.</b>
          <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>{probs.map((p, i) => <li key={i}>{p.mensagem}</li>)}</ul>
          <div style={{ marginTop: 6 }}>Volte, corrija e tente de novo — o formulário continua preenchido.</div>
        </div>}
        {t.erro && t.incerto && <div style={caixaErro}>
          <b>Sem resposta do servidor — não dá para saber se a transferência foi gravada.</b>
          <div style={{ marginTop: 6 }}>Verifique a conexão e clique em Confirmar transferência de novo: se ela já tiver sido gravada, o sistema reconhece e não lança em dobro.</div>
        </div>}
        {t.erro && !t.incerto && <div style={caixaErro}>
          <b>A transferência não foi gravada.</b> {t.erro}
          <div style={{ marginTop: 6 }}>O formulário continua preenchido. Corrija o que a mensagem indica, ou tente de novo — repetir não lança em dobro.</div>
        </div>}
        <div className="modal-foot">
          <button className="btn-sec" onClick={onClose}>Voltar</button>
          <div style={{ flex: 1 }} />
          <button className="btn-pri" disabled={saving || probs.length > 0} onClick={onConfirm}>{saving ? 'Gravando…' : 'Confirmar transferência'}</button>
        </div>
      </div>
    </div>
  )
}

function EstornoModal({ transfId, nome, qtdTxt, onClose, onDone }: { transfId: string; nome: string; qtdTxt: string; onClose: () => void; onDone: () => void }) {
  const [motivo, setMotivo] = useState('')
  const [chave] = useState(() => crypto.randomUUID())   // uma chave por janela: clique duplo não estorna em dobro
  const [erro, setErro] = useState('')
  const mut = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('estornar_transferencia', { p: { transferencia_id: transfId, motivo: motivo.trim(), chave } })
      if (error) throw error
    },
    onSuccess: onDone,
    onError: (e: Error) => setErro(semResposta(e.message) ? '__sem_resposta__' : msgTransfNaoInstalada(e.message)),
  })
  const curto = motivo.trim().length < 10
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Estornar transferência</h2>
        <div className="saldo-info">{nome} · {qtdTxt}. O estorno faz o contra-lançamento nas duas lojas pelo valor registrado; os lançamentos originais ficam guardados.</div>
        <div className="fg"><label>Motivo do estorno * (mínimo 10 letras)</label><textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Por que esta transferência está sendo desfeita?" /></div>
        {erro === '__sem_resposta__' && <div style={caixaErro}><b>Sem resposta do servidor — não dá para saber se o estorno foi feito.</b> Verifique a conexão e clique em Estornar de novo: se já tiver sido feito, o sistema reconhece e não estorna em dobro.</div>}
        {erro && erro !== '__sem_resposta__' && <div style={caixaErro}><b>O estorno não foi feito. Nada foi gravado.</b> {erro}</div>}
        <div className="modal-foot">
          <button className="btn-sec" onClick={onClose}>Cancelar</button>
          <div style={{ flex: 1 }} />
          <button className="btn-pri" disabled={mut.isPending || curto} onClick={() => { setErro(''); mut.mutate() }}>{mut.isPending ? 'Estornando…' : 'Estornar'}</button>
        </div>
      </div>
    </div>
  )
}
