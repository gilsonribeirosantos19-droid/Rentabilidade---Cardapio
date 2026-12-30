// Auditoria › Exceções de Estoque — revisão das saídas que passaram pela validação
// (acima do saldo com justificativa / muito acima da mediana com aprovação).
// A revisão SÓ classifica e registra no histórico: NÃO mexe no estoque.
// Correção de saldo/custo → Estorno ou Ajuste de Estoque (processo normal).
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase, fetchAll } from '../lib/db'
import { useAuth } from '../lib/auth'
import { useLoja } from '../lib/loja'
import { useToastTipo } from '../lib/toast'
import { SearchSelect } from '../components/SearchSelect'
import { fmtDH, isoD, inicioDiaUtc, inicioDiaSeguinteUtc } from '../lib/date'
import { fmtQtdUn } from '../lib/qtd'
import './estoque.css'
import { PeriodoSelect } from '../components/PeriodoSelect'

type Excecao = {
  id: string; loja_id: string; insumo_id: string; saida_id?: string | null; operacao: string; tipo_mov?: string | null
  regra: string; faixa?: number | null; quantidade: number; quantidade_anterior?: number | null
  saldo_disponivel?: number | null; saldo_resultante?: number | null; unidade?: string | null
  mediana_ref?: number | null; fonte_mediana?: string | null; amostras?: number | null; razao?: number | null
  justificativa?: string | null; responsavel_nome?: string | null; aprovador_nome?: string | null
  status: string; classificacao?: string | null; revisado_em?: string | null; observacao_revisao?: string | null
  data_movimento?: string | null; criado_em: string
}
type Hist = { id: string; evento: string; status?: string | null; classificacao?: string | null; observacao?: string | null; usuario_nome?: string | null; criado_em: string }
type Insumo = { id: string; nome: string; unidade_medida?: string }

const SIT_OPTS = ['Aguardando revisão', 'Em investigação', 'Revisadas', 'Modo silencioso', 'Todas']
const CLASS_LBL: Record<string, string> = { legitima: 'Legítima', irregular: 'Irregular', pendente_investigacao: 'Pendente de investigação' }
const CLASS_COR: Record<string, [string, string]> = { legitima: ['#dcfce7', '#15803d'], irregular: ['#fee2e2', '#b91c1c'], pendente_investigacao: ['#fef3c7', '#b45309'] }
const PER_OPTS = ['Mês Atual', 'Mês Anterior', 'Últimos 90 dias', 'Período']

const n3 = (v?: number | null) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 })
const fmtQ = (v: number | null | undefined, un?: string | null) => v == null ? '—' : fmtQtdUn(Number(v), un || '')
const fmtD = (d?: string | null) => d ? new Date(d).toLocaleDateString('pt-BR') : '—'
// exceções gravadas antes da v2 não têm saldo_resultante gravado → calcula (saldo anterior − o que saiu a mais)
const saldoRes = (e: Excecao) => e.saldo_resultante != null ? Number(e.saldo_resultante)
  : e.saldo_disponivel != null ? Number(e.saldo_disponivel) - (Number(e.quantidade) - Number(e.quantidade_anterior || 0)) : null

function situacao(e: Excecao): { t: string; bg: string; c: string } {
  if (e.status === 'silencioso') return { t: 'Silencioso', bg: '#f1f5f9', c: '#64748b' }
  if (e.classificacao && CLASS_LBL[e.classificacao]) { const [bg, c] = CLASS_COR[e.classificacao]; return { t: CLASS_LBL[e.classificacao], bg, c } }
  return { t: 'Aguardando revisão', bg: '#dbeafe', c: '#1d4ed8' }
}
function regraTxt(e: Excecao): string {
  const fonte = e.fonte_mediana === 'rede' ? 'da rede' : 'da loja'
  const fator = e.razao ? `${n3(e.razao)}× a mediana ${fonte}` : ''
  if (e.regra === 'acima_saldo') return 'Acima do saldo'
  if (e.regra === 'acima_fator') return fator || 'Muito acima do normal'
  if (e.regra === 'acima_saldo_e_fator') return `Acima do saldo + ${fator || 'muito acima do normal'}`
  if (e.regra === 'alerta_silencioso') return `Observação: >${e.faixa || ''}× a mediana ${fonte}`
  return e.regra
}

export function ExcecoesEstoque() {
  const { tenantId, usuario } = useAuth()
  const { lojas, lojaId } = useLoja()
  const qc = useQueryClient()
  const { toast, showToast } = useToastTipo(3000)
  const role = String(usuario?.role || usuario?.perfil || '').toLowerCase()
  const podeRevisar = role.startsWith('admin') || role === 'supervisor'   // o banco confere de novo

  const now = new Date()
  const [periodo, setPeriodo] = useState('Mês Atual')
  const [de, setDe] = useState(isoD(new Date(now.getFullYear(), now.getMonth(), 1)))
  const [ate, setAte] = useState(isoD(now))
  const [fSit, setFSit] = useState('Aguardando revisão')
  const [fIns, setFIns] = useState('')
  const [sel, setSel] = useState<Excecao | null>(null)

  const setPreset = (p: string) => {
    setPeriodo(p)
    const d = new Date()
    if (p === 'Mês Atual') { setDe(isoD(new Date(d.getFullYear(), d.getMonth(), 1))); setAte(isoD(d)) }
    if (p === 'Mês Anterior') { setDe(isoD(new Date(d.getFullYear(), d.getMonth() - 1, 1))); setAte(isoD(new Date(d.getFullYear(), d.getMonth(), 0))) }
    if (p === 'Últimos 90 dias') { setDe(isoD(new Date(d.getTime() - 89 * 864e5))); setAte(isoD(d)) }
  }

  const { data: excecoes = [], isLoading, error } = useQuery({
    queryKey: ['est-excecoes', tenantId, lojaId, de, ate],
    enabled: !!tenantId,
    queryFn: () => fetchAll<Excecao>((f, t) => {
      let q = supabase.from('estoque_excecoes').select('*').eq('tenant_id', tenantId)
        .gte('criado_em', inicioDiaUtc(de)).lt('criado_em', inicioDiaSeguinteUtc(ate))
      if (lojaId) q = q.eq('loja_id', lojaId)
      return q.order('criado_em', { ascending: false }).order('id').range(f, t)
    }),
  })
  const insIds = useMemo(() => [...new Set(excecoes.map((e) => e.insumo_id))], [excecoes])
  const { data: insumos = [] } = useQuery({
    queryKey: ['est-exc-ins', tenantId, insIds.join(',')],
    enabled: !!tenantId && insIds.length > 0,
    queryFn: async () => {
      const out: Insumo[] = []
      for (let i = 0; i < insIds.length; i += 200) {
        const { data, error } = await supabase.from('insumos').select('id,nome,unidade_medida').eq('tenant_id', tenantId).in('id', insIds.slice(i, i + 200))
        if (error) throw error
        out.push(...((data || []) as Insumo[]))
      }
      return out
    },
  })
  // nome de quem revisou = último evento "classificada" do histórico
  const excIds = useMemo(() => excecoes.filter((e) => e.revisado_em).map((e) => e.id), [excecoes])
  const { data: revisores = {} } = useQuery({
    queryKey: ['est-exc-rev', excIds.join(',')],
    enabled: excIds.length > 0,
    queryFn: async () => {
      const m: Record<string, string> = {}
      for (let i = 0; i < excIds.length; i += 200) {
        const { data, error } = await supabase.from('estoque_excecoes_historico').select('excecao_id,usuario_nome,criado_em')
          .in('excecao_id', excIds.slice(i, i + 200)).eq('evento', 'classificada').order('criado_em')
        if (error) throw error
        ;(data || []).forEach((h: any) => { if (h.usuario_nome) m[h.excecao_id] = h.usuario_nome })
      }
      return m
    },
  })
  const insMap = useMemo(() => Object.fromEntries(insumos.map((i) => [i.id, i])), [insumos])
  const lojaNome = (id: string) => lojas.find((l) => l.id === id)?.nome || '—'
  const insNomes = useMemo(() => [...new Set(insumos.map((i) => i.nome))].sort(), [insumos])

  const lista = useMemo(() => excecoes.filter((e) => {
    if (fIns && insMap[e.insumo_id]?.nome !== fIns) return false
    if (fSit === 'Aguardando revisão') return e.status !== 'silencioso' && !e.classificacao
    if (fSit === 'Em investigação') return e.classificacao === 'pendente_investigacao'
    if (fSit === 'Revisadas') return e.classificacao === 'legitima' || e.classificacao === 'irregular'
    if (fSit === 'Modo silencioso') return e.status === 'silencioso'
    return true
  }), [excecoes, fIns, fSit, insMap])
  const aguardando = excecoes.filter((e) => e.status !== 'silencioso' && !e.classificacao).length

  return (
    <div className="est-screen">
      <div className="act-bar lbl">
        <div className="ds-field"><label>Situação</label><div className="fbar-ss" style={{ minWidth: 160 }}><SearchSelect value={fSit} options={SIT_OPTS} placeholder="Todas" onChange={(v) => setFSit(v || 'Todas')} /></div></div>
        <div className="ds-field"><label>Insumo</label><div className="fbar-ss" style={{ minWidth: 180 }}><SearchSelect value={fIns} options={insNomes} placeholder="Todos" onChange={(v) => setFIns(v)} /></div></div>
        <div className="ds-field"><label>Período</label><div className="fbar-ss" style={{ minWidth: 140 }}><PeriodoSelect value={periodo} options={PER_OPTS} onChange={(v) => setPreset(v || 'Período')} /></div></div>
        <div className="ds-field"><label>De</label><input type="date" className="field" value={de} onChange={(e) => { setDe(e.target.value); setPeriodo('Período') }} /></div>
        <div className="ds-field"><label>Até</label><input type="date" className="field" value={ate} onChange={(e) => { setAte(e.target.value); setPeriodo('Período') }} /></div>
        <div style={{ flex: '1 0 0' }} />
        <span style={{ fontSize: 12, color: '#64748b', alignSelf: 'center' }}>
          Unidade: <b>{lojaId ? lojaNome(lojaId) : 'Todas as lojas'}</b> (troque no topo) · <b>{aguardando}</b> aguardando revisão
        </span>
      </div>

      <div style={{ fontSize: 12, color: '#64748b', margin: '0 2px 8px' }}>
        A revisão apenas classifica a ocorrência e fica registrada no histórico. <b>Ela não altera o estoque</b> — se precisar corrigir saldo ou custo, use o estorno ou o Ajuste de Estoque.
      </div>

      <div className="tbl-wrap"><div className="tbl-scroll">
        <table className="tbl">
          <thead><tr>
            <th>Data / Hora</th><th>Unidade</th><th>Insumo</th><th>Lançado por</th>
            <th className="r">Saldo anterior</th><th className="r">Quantidade</th><th className="r">Saldo resultante</th>
            <th>Motivo da exceção</th><th>Justificativa / aprovação</th><th>Revisor</th><th className="c">Situação</th>
          </tr></thead>
          <tbody>
            {isLoading ? <tr><td colSpan={11} className="empty">Carregando…</td></tr>
              : error ? <tr><td colSpan={11} className="empty" style={{ color: '#b91c1c' }}>Não foi possível carregar as exceções: {(error as Error).message}</td></tr>
              : lista.length === 0 ? <tr><td colSpan={11} className="empty">Nenhuma exceção encontrada</td></tr>
              : lista.map((e) => {
                const ins = insMap[e.insumo_id]; const un = e.unidade || ins?.unidade_medida
                const s = situacao(e)
                return (
                  <tr key={e.id} style={{ cursor: 'pointer' }} onClick={() => setSel(e)}>
                    <td className="mono" style={{ color: '#64748b', fontSize: 12 }}>{fmtDH(e.criado_em)}</td>
                    <td>{lojaNome(e.loja_id)}</td>
                    <td>{ins?.nome || '—'}</td>
                    <td style={{ fontSize: 12 }}>{e.responsavel_nome || '—'}</td>
                    <td className="r mono">{fmtQ(e.saldo_disponivel, un)}</td>
                    <td className="r mono">{e.operacao === 'update' && e.quantidade_anterior != null ? `${n3(e.quantidade_anterior)} → ${fmtQ(e.quantidade, un)}` : fmtQ(e.quantidade, un)}</td>
                    <td className="r mono" style={{ color: (saldoRes(e) ?? 0) < 0 ? '#b91c1c' : undefined }}>{fmtQ(saldoRes(e), un)}</td>
                    <td style={{ fontSize: 12 }}>{regraTxt(e)}{e.tipo_mov ? <span style={{ color: '#94a3b8' }}> · {e.tipo_mov}</span> : null}</td>
                    <td style={{ fontSize: 12, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={e.justificativa || ''}>
                      {e.aprovador_nome ? <>Aprovado por <b>{e.aprovador_nome}</b>{e.justificativa ? ' · ' : ''}</> : null}{e.justificativa || (e.aprovador_nome ? '' : '—')}
                    </td>
                    <td style={{ fontSize: 12 }}>{e.revisado_em ? <>{revisores[e.id] ? <b>{revisores[e.id]}</b> : null}<div style={{ color: '#94a3b8' }}>{fmtDH(e.revisado_em)}</div></> : '—'}</td>
                    <td className="c"><span className="badge-pill" style={{ background: s.bg, color: s.c }}>{s.t}</span></td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div></div>

      {sel && <ExcecaoModal e={sel} ins={insMap[sel.insumo_id]} loja={lojaNome(sel.loja_id)} podeRevisar={podeRevisar}
        onClose={() => setSel(null)}
        onSaved={(msg) => { setSel(null); showToast(msg, 'ok'); qc.invalidateQueries({ queryKey: ['est-excecoes'] }) }} />}
      {toast && <div className={'toast ' + toast.tipo}>{toast.msg}</div>}
    </div>
  )
}

function ExcecaoModal({ e, ins, loja, podeRevisar, onClose, onSaved }: {
  e: Excecao; ins?: Insumo; loja: string; podeRevisar: boolean; onClose: () => void; onSaved: (msg: string) => void
}) {
  const un = e.unidade || ins?.unidade_medida
  const [classif, setClassif] = useState(e.classificacao || '')
  const [obs, setObs] = useState('')
  const [erro, setErro] = useState('')
  const { data: hist = [], isLoading } = useQuery({
    queryKey: ['est-exc-hist', e.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('estoque_excecoes_historico').select('*').eq('excecao_id', e.id).order('criado_em')
      if (error) throw error
      return (data || []) as Hist[]
    },
  })
  const salvar = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('revisar_excecao_estoque', { p_id: e.id, p_classificacao: classif, p_observacao: obs.trim() })
      if (error) throw error
    },
    onSuccess: () => onSaved('Revisão registrada. O estoque não foi alterado.'),
    onError: (err: Error) => setErro(err.message),
  })
  const enviar = () => {
    if (!classif) { setErro('Escolha a classificação.'); return }
    if (obs.trim().length < 5) { setErro('Escreva uma observação (mínimo 5 caracteres) explicando a conclusão.'); return }
    setErro(''); salvar.mutate()
  }
  const linhas: [string, string][] = [
    ['Unidade', loja],
    ['Insumo', ins?.nome || '—'],
    ['Data e horário do lançamento', fmtDH(e.criado_em)],
    ['Data do movimento', fmtD(e.data_movimento)],
    ['Tipo de saída', e.tipo_mov || '—'],
    ['Responsável pelo lançamento', e.responsavel_nome || '—'],
    ['Saldo anterior', fmtQ(e.saldo_disponivel, un)],
    ['Quantidade movimentada', e.operacao === 'update' && e.quantidade_anterior != null ? `${fmtQ(e.quantidade_anterior, un)} → ${fmtQ(e.quantidade, un)} (edição)` : fmtQ(e.quantidade, un)],
    ['Saldo resultante', fmtQ(saldoRes(e), un)],
    ['Motivo da exceção', regraTxt(e)],
    ['Referência (mediana)', e.mediana_ref != null ? `${fmtQ(e.mediana_ref, un)} — ${e.fonte_mediana === 'rede' ? 'rede' : e.fonte_mediana === 'loja' ? 'loja' : 'sem histórico'}${e.amostras ? `, ${e.amostras} lançamentos` : ''}` : 'Sem histórico suficiente'],
    ['Justificativa', e.justificativa || '—'],
    ['Aprovação na hora', e.aprovador_nome || '—'],
    ['Situação', situacao(e).t],
  ]
  return (
    <div className="ov" onClick={onClose}>
      <div className="modal" onClick={(ev) => ev.stopPropagation()} style={{ width: 'min(620px, 96vw)', maxHeight: '92vh', overflow: 'auto' }}>
        <h2 style={{ marginBottom: 12 }}>Exceção de estoque</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          {linhas.map(([k, v]) => (
            <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '6px 2px', borderBottom: '1px solid #eef1f6', fontSize: 13 }}>
              <span style={{ color: '#64748b' }}>{k}</span>
              <span style={{ fontWeight: 600, color: '#1e293b', textAlign: 'right' }}>{v}</span>
            </div>
          ))}
        </div>

        <h3 style={{ fontSize: 13, margin: '16px 0 6px', color: '#334155' }}>Histórico da ocorrência</h3>
        {isLoading ? <div style={{ fontSize: 12, color: '#94a3b8' }}>Carregando…</div>
          : hist.length === 0 ? <div style={{ fontSize: 12, color: '#94a3b8' }}>Sem eventos registrados.</div>
          : <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {hist.map((h) => (
                <div key={h.id} style={{ fontSize: 12, padding: '6px 8px', background: '#f8fafc', border: '1px solid #eef1f6', borderRadius: 6 }}>
                  <b>{fmtDH(h.criado_em)}</b> · {h.evento === 'criada' ? 'Exceção registrada' : `Classificada como ${CLASS_LBL[h.classificacao || ''] || h.classificacao}`}
                  {h.usuario_nome ? <> por <b>{h.usuario_nome}</b></> : null}
                  {h.observacao ? <div style={{ color: '#475569', marginTop: 2 }}>{h.observacao}</div> : null}
                </div>
              ))}
            </div>}

        {e.status === 'silencioso' ? (
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 14 }}>Registro do modo silencioso (observação): não precisa de revisão.</div>
        ) : podeRevisar ? (
          <div style={{ marginTop: 16, borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
            <h3 style={{ fontSize: 13, margin: '0 0 8px', color: '#334155' }}>Revisão do supervisor</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              {Object.entries(CLASS_LBL).map(([k, l]) => (
                <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '6px 10px', border: '1px solid ' + (classif === k ? CLASS_COR[k][1] : '#e2e8f0'), background: classif === k ? CLASS_COR[k][0] : '#fff', borderRadius: 6, cursor: 'pointer' }}>
                  <input type="radio" name="classif" checked={classif === k} onChange={() => setClassif(k)} /> {l}
                </label>
              ))}
            </div>
            <textarea className="field" rows={3} style={{ width: '100%', resize: 'vertical' }} placeholder="Observação: o que foi verificado e a conclusão (obrigatório)" value={obs} onChange={(ev) => setObs(ev.target.value)} />
            <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>A classificação não altera o estoque. Se precisar corrigir, faça o estorno ou o Ajuste de Estoque.</div>
            {erro && <div style={{ marginTop: 8, fontSize: 12.5, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 6, padding: '6px 10px' }}>{erro}</div>}
          </div>
        ) : (
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 14 }}>Somente administrador ou supervisor pode classificar esta ocorrência.</div>
        )}

        <div className="modal-foot" style={{ marginTop: 16 }}>
          <div style={{ flex: 1 }} />
          <button className="btn-sec" onClick={onClose}>Fechar</button>
          {podeRevisar && e.status !== 'silencioso' && <button className="btn-pri" disabled={salvar.isPending} onClick={enviar}>{salvar.isPending ? 'Salvando…' : 'Registrar revisão'}</button>}
        </div>
      </div>
    </div>
  )
}
