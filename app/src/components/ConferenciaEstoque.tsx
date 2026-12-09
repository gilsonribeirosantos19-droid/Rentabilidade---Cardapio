import { useState, type ReactNode } from 'react'
import { fmtQtdUn } from '../lib/qtd'
import {
  avaliarSaidas, exigencias, registrarJustificativas, aprovarComLogin, traduzirErroValidacao,
  type Avaliacao, type ItemConferencia,
} from '../lib/validacaoEstoque'

// "Conferir antes de gravar" — usado SÓ quando a validação de estoque está ativa no tenant.
//  • mostra cada quantidade NORMALIZADA com a unidade (o que realmente vai ser gravado);
//  • saída acima do saldo → justificativa obrigatória (modelo B, fica pendente de revisão);
//  • saída ≥ 10× a mediana → aprovação na hora, com login individual de admin/supervisor (modelo A).
// Uso: const conf = useConferenciaEstoque(operadorId, { cego }); …  if (!(await conf.pedir(itens))) return
//      e renderizar {conf.modal}.

type Estado = { itens: ItemConferencia[]; av: Record<string, Avaliacao>; resolver: (ok: boolean) => void } | null

export function useConferenciaEstoque(operadorId: string | null | undefined, opts?: { cego?: boolean; titulo?: string }) {
  const [estado, setEstado] = useState<Estado>(null)

  async function pedir(itens: ItemConferencia[]): Promise<boolean> {
    if (!itens.length) return true
    const av = await avaliarSaidas(itens)   // só vai ao banco o que tem tipo (saídas); entradas só conferem o número
    return new Promise<boolean>((resolve) => {
      setEstado({ itens, av, resolver: (ok) => { setEstado(null); resolve(ok) } })
    })
  }

  const modal: ReactNode = estado
    ? <ModalConferencia key={estado.itens.map((i) => i.chave).join('|')} itens={estado.itens} av={estado.av} cego={!!opts?.cego}
        titulo={opts?.titulo} operadorId={operadorId || ''} onFim={(ok) => estado.resolver(ok)} />
    : null

  return { pedir, modal }
}

function ModalConferencia({ itens, av, cego, titulo, operadorId, onFim }: {
  itens: ItemConferencia[]; av: Record<string, Avaliacao>; cego: boolean; titulo?: string; operadorId: string; onFim: (ok: boolean) => void
}) {
  const { aprovar, justificar } = exigencias(itens, av)
  const [just, setJust] = useState<Record<string, string>>({})
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [justAprov, setJustAprov] = useState('')
  const [erro, setErro] = useState('')
  const [salvando, setSalvando] = useState(false)

  const situacao = (i: ItemConferencia) => {
    const a = av[i.chave]
    if (!a?.validado) return <span style={{ color: '#64748b' }}>Conferir quantidade</span>
    if (a.exige_aprovacao) return <span style={{ color: '#b91c1c', fontWeight: 600 }} title={refMediana(a)}>{fmtX(a.razao)} a mediana {a.fonte_mediana === 'rede' ? 'da rede' : 'da loja'}{a.mediana != null ? ` (${fmtQtdUn(Number(a.mediana), i.unidade)})` : ''} — precisa de aprovação{a.acima_saldo ? ' · acima do saldo' : ''}</span>
    if (a.acima_saldo) return <span style={{ color: '#b45309', fontWeight: 600 }}>Acima do saldo{!cego && a.saldo != null ? ` (${fmtQtdUn(Number(a.saldo), i.unidade)})` : ''} — justificar</span>
    return <span style={{ color: '#15803d' }}>OK</span>
  }

  async function confirmar() {
    setErro('')
    const faltaJust = justificar.find((i) => (just[i.chave] || '').trim().length < 5)
    if (faltaJust) { setErro(`Escreva a justificativa de "${faltaJust.nome}" (mínimo 5 caracteres).`); return }
    if (aprovar.length) {
      if (!email.trim() || !senha) { setErro('Informe o e-mail e a senha do aprovador (administrador ou supervisor).'); return }
      if (justAprov.trim().length < 5) { setErro('Escreva o motivo da aprovação (mínimo 5 caracteres).'); return }
    }
    setSalvando(true)
    try {
      if (aprovar.length) await aprovarComLogin(email, senha, aprovar, justAprov, operadorId)
      if (justificar.length) await registrarJustificativas(justificar, just)
      onFim(true)
    } catch (e) {
      setErro(traduzirErroValidacao((e as Error)?.message) || 'Não foi possível registrar a autorização.')
      setSalvando(false)
    }
  }

  const copiarParaTodos = (txt: string) => setJust(Object.fromEntries(justificar.map((i) => [i.chave, txt])))

  return (
    <div style={S.ov} onClick={() => !salvando && onFim(false)}>
      <div style={S.box} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div style={S.h}>{titulo || 'Conferir antes de gravar'}</div>
        <div style={S.sub}>Confira a quantidade que será gravada, com a unidade.</div>
        <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead><tr style={{ background: '#f8fafc', color: '#64748b', textAlign: 'left' }}><th style={S.th}>Item</th><th style={{ ...S.th, textAlign: 'right' }}>Será gravado</th><th style={S.th}>Situação</th></tr></thead>
            <tbody>
              {itens.map((i) => (
                <tr key={i.chave} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={S.td}>{i.nome}{i.detalhe && <div style={{ fontSize: 11, color: '#64748b' }}>{i.detalhe}</div>}</td>
                  <td style={{ ...S.td, textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap', fontFamily: 'var(--font-num)' }}>{fmtQtdUn(i.quantidade, i.unidade)}</td>
                  <td style={S.td}>{situacao(i)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {justificar.length > 0 && (
          <div style={S.bloco}>
            <div style={S.bt}>Justificativa (saída acima do saldo registrado)</div>
            <div style={S.bs}>A saída será gravada e ficará pendente de revisão, com o seu nome, a data, a quantidade e o saldo do momento.</div>
            {justificar.map((i, k) => (
              <div key={i.chave} style={{ marginTop: 8 }}>
                <label style={S.lbl}>{i.nome} — {fmtQtdUn(i.quantidade, i.unidade)}</label>
                <input style={S.inp} value={just[i.chave] || ''} placeholder="Ex.: nota do fornecedor ainda não lançada" onChange={(e) => setJust((p) => ({ ...p, [i.chave]: e.target.value }))} />
                {k === 0 && justificar.length > 1 && (just[i.chave] || '').trim() && <button type="button" style={S.link} onClick={() => copiarParaTodos(just[i.chave])}>Usar este texto em todos</button>}
              </div>
            ))}
          </div>
        )}

        {aprovar.length > 0 && (
          <div style={{ ...S.bloco, borderColor: '#fecaca', background: '#fef2f2' }}>
            <div style={S.bt}>Aprovação de supervisor</div>
            <div style={S.bs}>Quantidade muito acima do normal deste item. Um administrador ou supervisor aprova com o próprio login; o nome dele fica registrado.</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
              <div><label style={S.lbl}>E-mail do aprovador</label><input style={S.inp} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div><label style={S.lbl}>Senha do aprovador</label><input style={S.inp} type="password" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} /></div>
            </div>
            <div style={{ marginTop: 8 }}><label style={S.lbl}>Motivo da aprovação</label><input style={S.inp} value={justAprov} placeholder="Ex.: evento com 300 pessoas" onChange={(e) => setJustAprov(e.target.value)} /></div>
          </div>
        )}

        {erro && <div style={{ marginTop: 10, color: '#b91c1c', fontSize: 12.5 }}>{erro}</div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button type="button" style={S.sec} disabled={salvando} onClick={() => onFim(false)}>Voltar e corrigir</button>
          <div style={{ flex: 1 }} />
          <button type="button" style={S.pri} disabled={salvando} onClick={confirmar}>{salvando ? 'Registrando…' : aprovar.length ? 'Aprovar e gravar' : 'Confirmar e gravar'}</button>
        </div>
      </div>
    </div>
  )
}

const fmtX = (r?: number | null) => (r == null ? 'Muito acima d' : `${Number(r).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}×`)

const S: Record<string, React.CSSProperties> = {
  ov: { position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100, padding: 12 },
  box: { background: '#fff', borderRadius: 12, width: 'min(640px, 100%)', maxHeight: '92vh', overflow: 'auto', padding: 18, boxShadow: '0 20px 50px rgba(0,0,0,.25)' },
  h: { fontSize: 16, fontWeight: 700, color: '#0f172a' },
  sub: { fontSize: 12.5, color: '#64748b', margin: '2px 0 10px' },
  th: { padding: '7px 10px', fontWeight: 600, fontSize: 11.5 },
  td: { padding: '7px 10px', verticalAlign: 'top' },
  bloco: { marginTop: 12, border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 8, padding: 10 },
  bt: { fontSize: 13, fontWeight: 700, color: '#0f172a' },
  bs: { fontSize: 11.5, color: '#64748b', marginTop: 2 },
  lbl: { display: 'block', fontSize: 11, color: '#475569', fontWeight: 600, marginBottom: 3 },
  inp: { width: '100%', height: 32, border: '1px solid #cbd5e1', borderRadius: 6, padding: '0 8px', fontSize: 13, boxSizing: 'border-box' },
  link: { border: 0, background: 'none', color: '#2563eb', fontSize: 11.5, padding: '3px 0', cursor: 'pointer' },
  sec: { height: 34, padding: '0 14px', border: '1px solid #cbd5e1', background: '#fff', borderRadius: 8, fontSize: 13, cursor: 'pointer' },
  pri: { height: 34, padding: '0 16px', border: 0, background: '#2563eb', color: '#fff', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' },
}

// Referência usada no 10× (fica no title e documentada): mediana da LOJA; sem histórico suficiente, da REDE.
function refMediana(a: Avaliacao): string {
  const n = a.amostras ?? 0, d = a.janela_dias ?? 90
  return a.fonte_mediana === 'rede'
    ? `Mediana da rede: a loja não tem lançamentos suficientes deste item; usadas ${n} saídas de todas as lojas nos últimos ${d} dias.`
    : `Mediana da loja: ${n} saídas deste item, mesmo tipo, nos últimos ${d} dias.`
}
