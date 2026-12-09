import { useEffect, useRef, useState, type InputHTMLAttributes, type CSSProperties } from 'react'
import { parseQtdBR } from '../lib/format'
import { analisarQtd, fmtQtdUn, msgAmbiguo, msgNumProblema, fmtNumSemMilhar } from '../lib/qtd'

// Campo numérico no PADRÃO BRASILEIRO (substitui <input type="number">, que usa ponto americano:
// "1.550" virava 1,55). Aqui: vírgula = decimal, ponto = milhar → "1.550" = 1550 · "1,55" = 1,55.
// Drop-in: mesmo value/onChange de um <input>. A tela continua recebendo o valor no formato "de máquina"
// ("1550", "1.55") em e.target.value — então parseFloat/num/Number da tela seguem funcionando sem mudança.
// Fora de foco mostra formatado (1.550 / 1,55); digitado inválido = borda vermelha (e a tela recebe '').
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value?: string | number | null
  onChange?: (e: { target: { value: string } }) => void
  // Modo ESTRITO (validação de estoque ativa no tenant): formato ambíguo ("4.800") NÃO é aceito —
  // o campo explica e pede 4800 ou 4,8; e mostra embaixo o valor entendido com a unidade.
  estrito?: boolean
  unidade?: string
  // modo estrito: avisa a tela do problema do número (ambíguo/inválido) para a mensagem do "Salvar"; null = ok
  onProblema?: (msg: string | null) => void
  // modo estrito: o que é o número na mensagem do Salvar ('Preço', 'Custo', 'Fator'…); vazio = 'Quantidade'
  rotulo?: string
  // modo estrito: false = não mostra a linha "= valor un" embaixo (grades densas, percentuais)
  eco?: boolean
  // modo estrito: estilo do invólucro (ex.: { flex: 1 } quando o campo está numa linha flex)
  wrapStyle?: CSSProperties
}

// casas decimais na exibição: dinheiro (step 0.01/0.10) = 2 fixas; "any" = até 6; resto = até 3
function casas(step: Props['step']): [number, number] {
  const s = String(step ?? '')
  if (s === '0.01' || s === '0.10') return [2, 2]
  if (s === 'any') return [0, 6]
  return [0, 3]
}

export function NumInput({ value, onChange, step, style, onFocus, onBlur, estrito, unidade, onProblema, rotulo, eco = true, wrapStyle, ...rest }: Props) {
  const [txt, setTxt] = useState<string | null>(null)   // null = não está editando → mostra o valor formatado
  // estrito: campo que SAI da tela (linha removida, modal fechado) retira o problema que tinha avisado —
  // senão o Salvar ficaria bloqueado por um texto que ninguém mais vê (ao voltar, o campo reabre limpo)
  const probRef = useRef(onProblema)
  const avisou = useRef(false)
  useEffect(() => { probRef.current = onProblema })
  useEffect(() => () => { if (avisou.current) probRef.current?.(null) }, [])
  const raw = value == null ? '' : String(value)
  const n = raw.trim() === '' ? null : Number(raw)
  const [min, max] = casas(step)
  const fmt = n == null ? '' : Number.isFinite(n) ? n.toLocaleString('pt-BR', { minimumFractionDigits: min, maximumFractionDigits: max }) : raw
  const shown = txt ?? fmt
  const leitura = estrito && txt != null ? analisarQtd(txt) : null
  const ambiguo = leitura?.status === 'ambiguo'
  const invalido = txt != null && txt.trim() !== '' && (estrito ? leitura?.status === 'invalido' : parseQtdBR(txt) == null)
  const input = (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      value={shown}
      title={rest.title ?? 'Padrão brasileiro: 1.550 = mil quinhentos e cinquenta · 1,55 = um vírgula cinquenta e cinco'}
      style={invalido ? { ...style, borderColor: '#e11d48', color: '#e11d48' } : ambiguo ? { ...style, borderColor: '#d97706', background: '#fffbeb' } : style}
      // estrito: ao editar mostra SEM ponto de milhar (4800 → "4800"), senão mexer num dígito de "4.800" viraria ambíguo;
      // e com a MESMA precisão do campo (custo step="any" = até 6 casas: focar e sair não pode truncar)
      onFocus={(e) => { if (!ambiguo && !invalido) setTxt(estrito && n != null && Number.isFinite(n) ? fmtNumSemMilhar(n, max, min) : fmt); onFocus?.(e) }}
      onChange={(e) => {
        const t = e.target.value
        setTxt(t)
        if (estrito) {
          const r = analisarQtd(t)
          onChange?.({ target: { value: r.status === 'ok' ? String(r.valor) : '' } })   // ambíguo/inválido não vira número
          const msg = msgNumProblema(t, unidade, rotulo)
          avisou.current = !!msg
          onProblema?.(msg)
          return
        }
        const p = parseQtdBR(t)
        onChange?.({ target: { value: p == null ? '' : String(p) } })
      }}
      onBlur={(e) => { if (!(estrito && (ambiguo || invalido))) setTxt(null); onBlur?.(e) }}   // estrito: ambíguo/inválido mantém o texto p/ corrigir
    />
  )
  if (!estrito) return input
  const entendido = eco && !ambiguo && !invalido && n != null && Number.isFinite(n) && step !== '0.01' && step !== '0.10'
  return (
    <span style={{ display: 'block', ...wrapStyle }}>
      {input}
      {ambiguo && <span style={{ display: 'block', fontSize: 11, lineHeight: 1.35, marginTop: 3, color: '#b45309' }}>{msgAmbiguo(txt || '', unidade)}</span>}
      {invalido && <span style={{ display: 'block', fontSize: 11, lineHeight: 1.35, marginTop: 3, color: '#e11d48' }}>Número inválido. Use vírgula para decimais (4,8) e ponto só para milhar (1.550,5).</span>}
      {entendido && <span style={{ display: 'block', fontSize: 11, marginTop: 3, color: '#64748b' }}>= {fmtQtdUn(n as number, unidade)}</span>}
    </span>
  )
}
