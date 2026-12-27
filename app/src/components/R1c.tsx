// R1c — peças de tela da proteção contra entrada duplicada (usadas na Entrada Manual e no Monitor NF-e).
// Estilos inline: funcionam em qualquer tela (o CSS das telas é escopado).
import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/db'
import { useLoja } from '../lib/loja'
import { TXT_STATUS, proximoPasso, justOk, MIN_JUST, type R1cStatus, type R1cPar } from '../lib/r1c'

const brl = (v?: number | null) => v == null ? '—' : 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const qt = (v?: number | null) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 })
export const BTN_SEC: React.CSSProperties = { height: 34, padding: '0 14px', border: '1px solid #cbd5e1', borderRadius: 8, background: '#fff', color: '#334155', fontSize: 13, fontWeight: 600, cursor: 'pointer' }
export const BTN_PRI: React.CSSProperties = { height: 34, padding: '0 14px', border: 'none', borderRadius: 8, background: '#2563eb', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }
const dt = (v?: string | null) => v ? new Date(v).toLocaleDateString('pt-BR', { timeZone: 'America/Manaus' }) : '—'

// Caixa de situação: GRAVADA / RECUSADA / RETIDA + motivo + próximo passo
export function R1cAviso({ status, mensagem, passo, children }: { status: R1cStatus; mensagem?: string; passo?: string; children?: React.ReactNode }) {
  const t = TXT_STATUS[status]
  return (
    <div style={{ background: t.fundo, border: `1px solid ${t.borda}`, color: t.cor, borderRadius: 8, padding: '10px 12px', fontSize: 12.5, lineHeight: 1.5, marginBottom: 12 }}>
      <div style={{ fontWeight: 700, marginBottom: 2 }}>{t.titulo}</div>
      {mensagem && <div><b>Motivo:</b> {mensagem}</div>}
      {passo && <div style={{ marginTop: 4 }}><b>Próximo passo:</b> {passo}</div>}
      {children}
    </div>
  )
}

// Lançamentos parecidos que o banco encontrou
export function R1cPares({ pares, un }: { pares: R1cPar[]; un?: string }) {
  if (!pares.length) return null
  return (
    <div style={{ marginTop: 8, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6, padding: '6px 8px', color: '#334155' }}>
      <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>Lançamento(s) parecido(s) já no sistema:</div>
      {pares.map((p) => (
        <div key={p.referencia_entrada_id} style={{ fontSize: 12 }}>
          • {p.ref_tipo === 'manual' ? 'Entrada manual' : 'NF-e'} de {dt(p.ref_data)} · {qt(p.ref_quantidade)} {un || ''} × {brl(p.ref_custo)}
        </div>
      ))}
    </div>
  )
}

export function R1cJustificativa({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <label style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>Motivo * <span style={{ fontWeight: 400, color: '#64748b' }}>(mínimo {MIN_JUST} caracteres)</span></label>
      <textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder || 'Ex.: compra avulsa no mercado, outra nota fiscal'}
        style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit', fontSize: 13, padding: 8, border: '1px solid #cbd5e1', borderRadius: 8, marginTop: 4, color: '#0f172a' }} />
      <div style={{ fontSize: 11, color: justOk(value) ? '#16a34a' : '#94a3b8' }}>{value.trim().length}/{MIN_JUST}</div>
    </div>
  )
}

type Conf = { id: string; tenant_id: string; loja_id: string; insumo_id: string; pendencia_id: string; evento: string; decisao?: string | null; pedido?: any; justificativa?: string | null; usuario_nome?: string | null; criado_em: string; referencias?: any[]; classe?: string | null; regra?: string | null }
// simulação da liberação de uma compra com data anterior a um inventário encerrado (inv_retro_simular)
type InvSim = { tratamento: 'estava_na_contagem' | 'recebida_depois'; inventario?: { inventario_id: string; data_contagem: string; contado: number } | null
  entrada: { quantidade: number; custo_unitario: number; valor: number }
  estoque_hoje: { antes: { quantidade: number; custo_medio: number; valor: number }; depois: { quantidade: number; custo_medio: number; valor: number } }
  compras: { competencia: string; valor_a_mais: number }
  ajuste_inventario?: { data: string; contado: number; quantidade_a_mais_de_falta: number; valor: number } | null
  retificacao: string[]; erro_motor?: string | null; pode_liberar: boolean }
const dBR = (d?: string | null) => d ? d.slice(0, 10).split('-').reverse().join('/') : '—'
const hojeManaus = () => new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10)
const maisUmDia = (d: string) => new Date(Date.parse(d.slice(0, 10) + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)

// Botão + janela "Conferências pendentes": entradas RETIDAS aguardando quem tem a permissão
// "liberar entrada com suspeita de duplicidade". Liberar = grava pela função central (conferida de novo);
// Recusar = não entra. Toda decisão (e tentativa sem permissão) fica registrada no banco.
export function R1cPendencias({ tenantId, nomeInsumo, onMudou, aba }: { tenantId: string; nomeInsumo: (id: string) => string; onMudou?: () => void; aba?: boolean }) {
  const qc = useQueryClient()
  const { lojas, lojaId } = useLoja()
  const [aberto, setAberto] = useState(false)
  const [acao, setAcao] = useState<{ p: Conf; tipo: 'liberar' | 'recusar'; just: string; pares?: R1cPar[]; msg?: { status: R1cStatus; mensagem?: string; passo?: string }
    receb?: 'contagem' | 'depois'; dataReceb?: string; sim?: InvSim | null; simErro?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const { data: regs = [] } = useQuery({
    queryKey: ['r1c-pend', tenantId], enabled: !!tenantId, refetchInterval: 60000,
    queryFn: async () => {
      const { data, error } = await supabase.from('r1c_conferencias').select('id,tenant_id,loja_id,insumo_id,pendencia_id,evento,decisao,pedido,justificativa,usuario_nome,criado_em,referencias,classe,regra')
        .eq('tenant_id', tenantId).in('evento', ['retida', 'liberada', 'recusada']).order('criado_em', { ascending: false }).limit(1000)
      if (error) return [] as Conf[]          // banco sem o passo 2: a tela fica como antes
      return (data ?? []) as Conf[]
    },
  })
  const abertas = useMemo(() => {
    const fechadas = new Set(regs.filter((r) => r.evento !== 'retida').map((r) => r.pendencia_id))
    return regs.filter((r) => r.evento === 'retida' && !fechadas.has(r.pendencia_id) && (!lojaId || r.loja_id === lojaId))
  }, [regs, lojaId])
  const lojasAbertas = useMemo(() => [...new Set(abertas.map((a) => a.loja_id))].sort(), [abertas])
  const { data: perm = {} } = useQuery({
    queryKey: ['r1c-perm', tenantId, lojasAbertas.join(',')], enabled: aberto && lojasAbertas.length > 0,
    queryFn: async () => {
      const out: Record<string, boolean> = {}
      for (const l of lojasAbertas) { const { data, error } = await supabase.rpc('tem_permissao_especial', { p_permissao: 'liberar_suspeita_duplicidade', p_loja: l }); out[l] = !error && !!data }
      return out
    },
  })
  const lojaNome = (id: string) => lojas.find((l) => l.id === id)?.nome || '—'

  if (!abertas.length) return null

  const ehInv = (p?: Conf | null) => p?.classe === 'inventario'
  const invDe = (p: Conf) => (Array.isArray(p.referencias) ? p.referencias[0] : null) as { inventario_id?: string; data_contagem?: string } | null
  // simulação exata (o banco faz os movimentos de verdade e desfaz): quantidade, custo médio e valores
  const simular = async (p: Conf, receb: 'contagem' | 'depois', dataReceb?: string) => {
    setAcao((a) => a && a.p.id === p.id ? { ...a, receb, dataReceb, sim: undefined, simErro: undefined } : a)
    const arg: Record<string, unknown> = { pendencia_id: p.pendencia_id }
    if (receb === 'depois' && dataReceb) arg.data_recebimento = dataReceb
    const { data, error } = await supabase.rpc('inv_retro_simular', { p: arg })
    setAcao((a) => a && a.p.id === p.id && a.receb === receb && a.dataReceb === dataReceb
      ? { ...a, sim: error ? null : (data as InvSim), simErro: error?.message } : a)
  }
  const iniciar = async (p: Conf, tipo: 'liberar' | 'recusar') => {
    setAcao({ p, tipo, just: '' })
    if (tipo === 'liberar' && ehInv(p)) simular(p, 'contagem')
    if (tipo === 'liberar') {
      // pares de AGORA (o banco confere de novo na liberação)
      const { data } = await supabase.rpc('r1c_conferir_entradas', { p: { itens: [p.pedido] } })
      const c = Array.isArray(data) ? data[0] : null
      setAcao((a) => a && a.p.id === p.id ? { ...a, pares: (c?.pares || []) as R1cPar[] } : a)
    }
  }
  const confirmar = async () => {
    if (!acao || !justOk(acao.just)) return
    setBusy(true)
    try {
      const body: Record<string, unknown> = { pendencia_id: acao.p.pendencia_id, decisao: acao.tipo, justificativa: acao.just.trim() }
      if (acao.tipo === 'liberar') body.referencias = (acao.pares || []).map((x) => x.referencia_entrada_id)
      if (acao.tipo === 'liberar' && ehInv(acao.p)) body.inv_decisao = {
        inventario_id: acao.sim?.inventario?.inventario_id ?? null,
        data_recebimento: acao.receb === 'depois' ? acao.dataReceb : null }
      const { data, error } = await supabase.rpc('r1c_decidir_pendencia', { p: body })
      if (error) { setAcao({ ...acao, msg: { status: 'recusada', mensagem: error.message, passo: proximoPasso('R1C_ERRO', { tipo: 'manual', podeDecidir: true }) } }); return }
      const d = (data ?? {}) as Record<string, any>
      if (d.ok === false) { setAcao({ ...acao, msg: { status: 'recusada', mensagem: d.mensagem, passo: proximoPasso(d.codigo, { tipo: 'manual', podeDecidir: true }) } }); return }
      setAcao({ ...acao, msg: d.liberada ? { status: 'gravada', mensagem: ehInv(acao.p)
        ? (acao.sim?.tratamento === 'estava_na_contagem' ? 'Compra gravada na data dela e compensada no ajuste do inventário: a quantidade de hoje não mudou.' : 'Compra gravada na data real do recebimento e somada ao estoque.')
        : 'Entrada liberada e gravada no estoque.' } : { status: 'retida', mensagem: 'Entrada recusada: não entrou no estoque. A decisão ficou registrada.' } })
      await qc.invalidateQueries({ queryKey: ['r1c-pend'] }); onMudou?.()
    } finally { setBusy(false) }
  }

  const pd = acao?.p.pedido || {}
  return (
    <>
      {aba ? (
        // mesmo modelo das abas da tela (ex.: Monitor NF-e: DANFE · ITENS · APROPRIAÇÃO · ERROS · CONFERÊNCIAS PENDENTES)
        <button type="button" className="tab-btn" aria-label={`Conferências pendentes (${abertas.length})`} onClick={() => { setAberto(true); setAcao(null) }}
          title="Entradas retidas (suspeita de duplicidade ou data anterior a inventário encerrado), aguardando decisão">
          ⏸ CONFERÊNCIAS PENDENTES <span className="tab-cnt" style={abertas.length ? { background: '#fef3c7', color: '#92400e' } : undefined}>{abertas.length}</span>
        </button>
      ) : (
      <button type="button" aria-label={`Conferências pendentes (${abertas.length})`} onClick={() => { setAberto(true); setAcao(null) }} title="Entradas retidas (suspeita de duplicidade ou data anterior a inventário encerrado), aguardando decisão"
        style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap', alignSelf: 'flex-end' }}>
        ⏸ Conferências pendentes ({abertas.length})
      </button>
      )}
      {aberto && (
        <div onClick={() => !busy && setAberto(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.4)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, width: 'min(860px, 96vw)', maxHeight: '90vh', overflowY: 'auto', padding: 22, boxShadow: '0 20px 60px rgba(15,23,42,.25)', color: '#0f172a' }}>
            <h2 style={{ margin: '0 0 6px', fontSize: 18 }}>Conferências pendentes</h2>
            <div style={{ fontSize: 12.5, color: '#64748b', marginBottom: 12 }}>Entradas <b>retidas</b> por suspeita de duplicidade ou por terem data anterior a um inventário já encerrado. Nenhuma delas entrou no estoque. Liberar exige a permissão "liberar entrada com suspeita de duplicidade" na loja.</div>
            {!acao ? (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead><tr style={{ textAlign: 'left', color: '#64748b', borderBottom: '1px solid #e2e8f0' }}><th style={{ padding: 6 }}>Retida em</th><th>Loja</th><th>Insumo</th><th>Tipo</th><th style={{ textAlign: 'right', paddingRight: 12 }}>Qtd × custo</th><th style={{ paddingLeft: 12 }}>Por / motivo</th><th></th></tr></thead>
                <tbody>{abertas.map((p) => {
                  const pe = p.pedido || {}; const pode = !!perm[p.loja_id]
                  return (
                    <tr key={p.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: 6, whiteSpace: 'nowrap' }}>{new Date(p.criado_em).toLocaleString('pt-BR', { timeZone: 'America/Manaus', dateStyle: 'short', timeStyle: 'short' })}</td>
                      <td>{lojaNome(p.loja_id)}</td>
                      <td>{nomeInsumo(p.insumo_id)}</td>
                      <td>{ehInv(p) ? <span style={{ color: '#7c2d12' }}>{pe.tipo === 'manual' ? 'Entrada manual' : 'NF-e'} · data {dBR(pe.criado_em)} anterior ao inventário de {dBR(invDe(p)?.data_contagem)} (encerrado)</span>
                        : p.decisao === 'mesma_compra' ? 'NF-e · "é a mesma compra" (conciliação)' : pe.tipo === 'manual' ? 'Entrada manual' : 'NF-e'}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap', paddingRight: 12 }}>{qt(pe.quantidade)} × {brl(pe.custo_unitario)}</td>
                      <td style={{ color: '#475569', paddingLeft: 12, paddingRight: 8 }}>{p.usuario_nome || '—'}{p.justificativa ? ' · ' + p.justificativa : ''}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {pode ? <>
                          <button type="button" onClick={() => iniciar(p, 'liberar')} style={{ fontSize: 12, padding: '3px 8px', marginRight: 4, borderRadius: 6, border: '1px solid #86efac', background: '#f0fdf4', color: '#166534', cursor: 'pointer' }}>Liberar</button>
                          <button type="button" onClick={() => iniciar(p, 'recusar')} style={{ fontSize: 12, padding: '3px 8px', borderRadius: 6, border: '1px solid #fecaca', background: '#fef2f2', color: '#991b1b', cursor: 'pointer' }}>Recusar</button>
                        </> : <span style={{ fontSize: 11.5, color: '#94a3b8' }} title="Peça a quem tem a permissão nesta loja">sem permissão</span>}
                      </td>
                    </tr>
                  )
                })}</tbody>
              </table>
            ) : (
              <div>
                <div style={{ fontSize: 13, marginBottom: 8 }}>
                  <b>{acao.tipo === 'liberar' ? 'Liberar' : 'Recusar'}</b> · {nomeInsumo(acao.p.insumo_id)} · {lojaNome(acao.p.loja_id)} · {qt(pd.quantidade)} × {brl(pd.custo_unitario)}
                </div>
                <div style={{ fontSize: 12.5, color: '#475569', marginBottom: 6 }}>
                  {ehInv(acao.p) ? (acao.tipo === 'liberar'
                    ? <>Esta compra tem data <b>{dBR(pd.criado_em)}</b>, anterior ao inventário de <b>{dBR(invDe(acao.p)?.data_contagem)}</b>, que já foi encerrado e contou este item. Informe quando a mercadoria chegou de verdade:</>
                    : 'Recusar = a compra não entra no estoque. A decisão fica registrada.')
                  : acao.tipo === 'liberar'
                    ? (acao.p.decisao === 'mesma_compra' ? 'Liberar = o item da nota ENTRA no estoque como outra compra (a entrada manual continua).' : 'Liberar = a entrada é gravada no estoque como outra compra.')
                    : (acao.p.decisao === 'mesma_compra' ? 'Recusar = confirma que o item da nota NÃO entra (a entrada manual já representa a compra).' : 'Recusar = a entrada não entra no estoque.')}
                </div>
                {acao.tipo === 'liberar' && ehInv(acao.p) && <InvRetroLiberar acao={acao} contagem={invDe(acao.p)?.data_contagem} onEscolha={(r, d) => simular(acao.p, r, d)} />}
                {acao.tipo === 'liberar' && (acao.pares ? (acao.pares.length || !ehInv(acao.p) ? <R1cPares pares={acao.pares} /> : null) : <div style={{ fontSize: 12, color: '#94a3b8' }}>Conferindo lançamentos parecidos…</div>)}
                {acao.msg ? <div style={{ marginTop: 10 }}><R1cAviso status={acao.msg.status} mensagem={acao.msg.mensagem} passo={acao.msg.passo} /></div>
                  : <R1cJustificativa value={acao.just} onChange={(v) => setAcao({ ...acao, just: v })} />}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                  <button type="button" style={BTN_SEC} disabled={busy} onClick={() => setAcao(null)}>{acao.msg ? 'Voltar à lista' : 'Cancelar'}</button>
                  {!acao.msg && <button type="button" disabled={busy || !justOk(acao.just) || (acao.tipo === 'liberar' && !acao.pares) || (acao.tipo === 'liberar' && ehInv(acao.p) && !(acao.sim && acao.sim.pode_liberar !== false && !acao.sim.retificacao?.length && !acao.sim.erro_motor))} onClick={confirmar}
                    style={{ ...BTN_PRI, ...(acao.tipo === 'recusar' ? { background: '#dc2626' } : {}), ...(busy || !justOk(acao.just) ? { opacity: .55 } : {}) }}>{busy ? 'Enviando…' : acao.tipo === 'liberar' ? 'Confirmar liberação' : 'Confirmar recusa'}</button>}
                </div>
              </div>
            )}
            {!acao && <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}><button type="button" style={BTN_SEC} onClick={() => setAberto(false)}>Fechar</button></div>}
          </div>
        </div>
      )}
    </>
  )
}

// Escolha da data real do recebimento + simulação do efeito (quantidade, custo médio e valores).
function InvRetroLiberar({ acao, contagem, onEscolha }: { acao: { receb?: 'contagem' | 'depois'; dataReceb?: string; sim?: InvSim | null; simErro?: string }; contagem?: string; onEscolha: (r: 'contagem' | 'depois', d?: string) => void }) {
  const s = acao.sim
  const min = contagem ? maisUmDia(contagem) : undefined
  const td: React.CSSProperties = { padding: '4px 8px', borderBottom: '1px solid #f1f5f9', textAlign: 'right', whiteSpace: 'nowrap' }
  return (
    <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, margin: '6px 0 10px', fontSize: 12.5 }}>
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 6, cursor: 'pointer' }}>
        <input type="radio" checked={acao.receb !== 'depois'} onChange={() => onEscolha('contagem')} />
        <span><b>Chegou antes ou no dia da contagem</b> — já estava no estoque contado. A compra entra na data dela e é compensada no ajuste do inventário; a quantidade de hoje não muda.</span>
      </label>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer', flexWrap: 'wrap' }}>
        <input type="radio" checked={acao.receb === 'depois'} onChange={() => onEscolha('depois', acao.dataReceb || min)} />
        <span><b>Chegou depois da contagem</b>, em</span>
        <input type="date" value={acao.dataReceb || min || ''} min={min} max={hojeManaus()} onChange={(e) => e.target.value && onEscolha('depois', e.target.value)}
          style={{ height: 28, border: '1px solid #cbd5e1', borderRadius: 6, padding: '0 6px', fontSize: 12.5 }} />
        <span style={{ color: '#64748b' }}>— entra nessa data e soma no estoque.</span>
      </label>
      <div style={{ marginTop: 10 }}>
        {acao.simErro ? <R1cAviso status="recusada" mensagem={acao.simErro} />
          : s === undefined ? <div style={{ color: '#94a3b8' }}>Simulando o efeito…</div>
          : !s ? null : <>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Simulação {s.tratamento === 'estava_na_contagem' ? '— já estava na contagem' : '— chegou depois'}</div>
            <table style={{ borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead><tr style={{ color: '#64748b' }}><th style={{ ...td, textAlign: 'left' }}>Estoque de hoje</th><th style={td}>Quantidade</th><th style={td}>Custo médio</th><th style={td}>Valor</th></tr></thead>
              <tbody>
                <tr><td style={{ ...td, textAlign: 'left' }}>Antes</td><td style={td}>{qt(s.estoque_hoje.antes.quantidade)}</td><td style={td}>{brl(s.estoque_hoje.antes.custo_medio)}</td><td style={td}>{brl(s.estoque_hoje.antes.valor)}</td></tr>
                <tr><td style={{ ...td, textAlign: 'left' }}>Depois</td><td style={td}><b>{qt(s.estoque_hoje.depois.quantidade)}</b></td><td style={td}><b>{brl(s.estoque_hoje.depois.custo_medio)}</b></td><td style={td}><b>{brl(s.estoque_hoje.depois.valor)}</b></td></tr>
              </tbody>
            </table>
            <div style={{ marginTop: 6, color: '#475569' }}>
              Compras de {s.compras.competencia.split('-').reverse().join('/')}: + {brl(s.compras.valor_a_mais)} ({qt(s.entrada.quantidade)} × {brl(s.entrada.custo_unitario)}).
              {s.ajuste_inventario && <> Inventário de {dBR(s.ajuste_inventario.data)}: a contagem ({qt(s.ajuste_inventario.contado)}) não muda; o ajuste passa a registrar {qt(s.ajuste_inventario.quantidade_a_mais_de_falta)} a mais de falta ({brl(s.ajuste_inventario.valor)}).</>}
            </div>
            {s.retificacao?.length > 0 && <div style={{ marginTop: 8 }}><R1cAviso status="retida" mensagem={'Não pode ser liberada agora: mexeria em ' + s.retificacao.join(' e ') + '. Continua retida para o procedimento de retificação.'} /></div>}
            {s.erro_motor && <div style={{ marginTop: 8 }}><R1cAviso status="recusada" mensagem={s.erro_motor} /></div>}
          </>}
      </div>
    </div>
  )
}

// ── Monitor NF-e: nota recusada pela conferência de duplicidade ────────────────────────────
// Mostra cada item recusado, o motivo, os lançamentos parecidos e (para quem tem a permissão na loja)
// a decisão por item. Reprocessar manda a NOTA INTEIRA de novo ao banco, numa transação só.
export type R1cDecItem = { tipo: 'outra_compra' | 'mesma_compra'; justificativa: string; referencias: string[]; entrada_manual_id?: string }
export type R1cRecusaNota = { numero?: string; itens: Record<string, any>[]; nomes: string[]; recusas: { indice: number; codigo: string; mensagem: string }[] }
type NotaRes = { ok: boolean; msg?: string; recusa?: R1cRecusaNota }

export function R1cNotaDecisao({ recusa, unidade, onProcessar, onClose }: { recusa: R1cRecusaNota; unidade: (i: number) => string; onProcessar: (dec: Record<number, R1cDecItem>) => Promise<NotaRes>; onClose: (processou: boolean) => void }) {
  const [rec, setRec] = useState(recusa)
  const [dec, setDec] = useState<Record<number, { tipo?: 'outra_compra' | 'mesma_compra'; manual?: string; just: string }>>({})
  const [busy, setBusy] = useState(false)
  const [fim, setFim] = useState<{ status: R1cStatus; mensagem?: string; passo?: string } | null>(null)
  const { data: conf = [] } = useQuery({
    queryKey: ['r1c-nota-conf', rec.itens.map((x) => x.insumo_id).join(','), rec.recusas.map((r) => r.indice + r.codigo).join(',')],
    queryFn: async () => { const { data } = await supabase.rpc('r1c_conferir_entradas', { p: { itens: rec.itens } }); return (Array.isArray(data) ? data : []) as { indice: number; pares: R1cPar[]; pode_decidir?: boolean }[] },
  })
  const confDe = (i: number) => conf.find((c) => c.indice === i)
  const suspeitas = rec.recusas.filter((r) => r.codigo === 'R1C_SUSPEITA')
  const bloqueantes = rec.recusas.filter((r) => r.codigo !== 'R1C_SUSPEITA')
  const todosPodem = suspeitas.every((r) => confDe(r.indice)?.pode_decidir)
  const prontas = suspeitas.every((r) => { const d = dec[r.indice]; return d?.tipo && justOk(d.just) && (d.tipo === 'outra_compra' || !!d.manual) })
  const soErro = bloqueantes.length > 0 && bloqueantes.every((r) => r.codigo === 'R1C_ERRO' || r.codigo === 'R1C_NOTA_ERRO')
  const podeProcessar = !busy && conf.length > 0 && (bloqueantes.length === 0 ? (suspeitas.length > 0 && todosPodem && prontas) : soErro && suspeitas.length === 0)

  const processar = async () => {
    const out: Record<number, R1cDecItem> = {}
    for (const r of suspeitas) {
      const d = dec[r.indice]; const pares = confDe(r.indice)?.pares || []
      out[r.indice] = { tipo: d.tipo!, justificativa: d.just.trim(), referencias: pares.map((p) => p.referencia_entrada_id), ...(d.tipo === 'mesma_compra' ? { entrada_manual_id: d.manual } : {}) }
    }
    setBusy(true)
    try {
      const r = await onProcessar(out)
      if (r.ok) setFim({ status: 'gravada', mensagem: r.msg || 'Nota processada.' })
      else if (r.recusa) { setRec(r.recusa); setDec({}) }
      else setFim({ status: 'recusada', mensagem: r.msg, passo: proximoPasso('R1C_NOTA_ERRO', { tipo: 'nfe', podeDecidir: false }) })
    } finally { setBusy(false) }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.4)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div style={{ background: '#fff', borderRadius: 14, width: 'min(860px, 96vw)', maxHeight: '90vh', overflowY: 'auto', padding: 22, boxShadow: '0 20px 60px rgba(15,23,42,.25)', color: '#0f172a' }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>NF-e {rec.numero} — conferência de duplicidade</h2>
        {fim ? <R1cAviso status={fim.status} mensagem={fim.mensagem} passo={fim.passo} /> : <>
          <R1cAviso status="recusada" mensagem={`${rec.recusas.length} item(ns) recusado(s). Nenhum item da nota entrou no estoque; a nota continua em "Para processar".`} />
          {rec.recusas.map((r) => {
            const c = confDe(r.indice); const d = dec[r.indice] || { just: '' }; const manuais = (c?.pares || []).filter((p) => p.ref_tipo === 'manual')
            const setD = (p: Partial<typeof d>) => setDec((x) => ({ ...x, [r.indice]: { ...d, ...p } }))
            return (
              <div key={r.indice} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 10 }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>Item {r.indice + 1} · {rec.nomes[r.indice] || 'insumo'}</div>
                <div style={{ fontSize: 12.5, color: '#991b1b', marginTop: 2 }}><b>Motivo:</b> {r.mensagem}</div>
                <div style={{ fontSize: 12.5, color: '#334155', marginTop: 2 }}><b>Próximo passo:</b> {proximoPasso(r.codigo, { tipo: 'nfe', podeDecidir: !!c?.pode_decidir })}</div>
                <R1cPares pares={c?.pares || []} un={unidade(r.indice)} />
                {r.codigo === 'R1C_SUSPEITA' && c?.pode_decidir && (c.pares || []).length > 0 && (
                  <div style={{ marginTop: 8, fontSize: 12.5 }}>
                    <label style={{ marginRight: 14, cursor: 'pointer' }}><input type="radio" checked={d.tipo === 'outra_compra'} onChange={() => setD({ tipo: 'outra_compra' })} /> É outra compra (entra no estoque)</label>
                    {manuais.length > 0 && <label style={{ cursor: 'pointer' }}><input type="radio" checked={d.tipo === 'mesma_compra'} onChange={() => setD({ tipo: 'mesma_compra', manual: manuais.length === 1 ? manuais[0].referencia_entrada_id : d.manual })} /> É a mesma compra (item fica retido p/ conciliação; a entrada manual continua)</label>}
                    {d.tipo === 'mesma_compra' && manuais.length > 1 && (
                      <select value={d.manual || ''} onChange={(e) => setD({ manual: e.target.value })} style={{ display: 'block', marginTop: 6, fontSize: 12.5 }}>
                        <option value="">Qual entrada manual representa esta nota?</option>
                        {manuais.map((m) => <option key={m.referencia_entrada_id} value={m.referencia_entrada_id}>{dt(m.ref_data)} · {qt(m.ref_quantidade)} × {brl(m.ref_custo)}</option>)}
                      </select>)}
                    {d.tipo && <R1cJustificativa value={d.just} onChange={(v) => setD({ just: v })} />}
                  </div>
                )}
              </div>
            )
          })}
        </>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button type="button" style={BTN_SEC} disabled={busy} onClick={() => onClose(!!fim && fim.status === 'gravada')}>{fim ? 'Fechar' : 'Fechar sem processar'}</button>
          {!fim && ((bloqueantes.length === 0 && todosPodem) || soErro) && <button type="button" disabled={!podeProcessar} onClick={processar} style={{ ...BTN_PRI, ...(!podeProcessar ? { opacity: .55, cursor: 'default' } : {}) }}>{busy ? 'Processando…' : soErro ? 'Tentar de novo' : 'Processar a nota com estas decisões'}</button>}
        </div>
      </div>
    </div>
  )
}
