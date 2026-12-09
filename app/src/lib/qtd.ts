import { parseQtdBR, fmtQtdBR } from './format'

// Leitura ESTRITA de quantidade digitada (entrega emergencial da Fase 1 · B1).
//
// Problema que resolve: "4.800" no padrão brasileiro é 4800 (ponto = milhar), mas quem digita
// querendo "quatro vírgula oito" grava 4800 kg sem perceber (caso Cream Cheese do Djalma, 30/11).
// Aqui um número com UM ponto seguido de exatamente 3 dígitos e sem vírgula ("4.800", "1.550",
// "0.500") é AMBÍGUO: a tela não escolhe sozinha — pede para digitar sem ponto (4800) ou com
// vírgula (4,8). Todo o resto segue o padrão brasileiro de parseQtdBR.
//
// 09/12/2026 (decisão do dono): a leitura ESTRITA das QUANTIDADES de estoque vale para TODOS os
// clientes e lojas — é correção de erro do sistema, não regra operacional. As regras operacionais
// (justificativa, aprovação ≥ 10×, modo silencioso, exceções) continuam presas à configuração por
// loja (useValidacaoEstoque). Preços/custos/fichas/porcionamento/conversões: 2ª entrega.
export const QTD_ESTRITA = true

export type LeituraQtd =
  | { status: 'vazio'; valor: null }
  | { status: 'ok'; valor: number }
  | { status: 'invalido'; valor: null }
  | { status: 'ambiguo'; valor: null; leituras: [number, number] }   // [lido como milhar, lido como decimal]

const AMBIGUO = /^-?\d{1,3}\.\d{3}$/

export function analisarQtd(texto?: string | number | null): LeituraQtd {
  const s = String(texto ?? '').replace(/\s/g, '')
  if (!s) return { status: 'vazio', valor: null }
  if (!s.includes(',') && AMBIGUO.test(s)) {
    return { status: 'ambiguo', valor: null, leituras: [Number(s.replace('.', '')), Number(s)] }
  }
  // Ponto + vírgula juntos: o ponto só vale como milhar em grupos de 3 ("1.550,5"). "1.55,5" = mal formado.
  if (s.includes(',') && s.includes('.') && !/^-?\d{1,3}(\.\d{3})+,\d*$/.test(s)) return { status: 'invalido', valor: null }
  const v = parseQtdBR(s)
  return v == null ? { status: 'invalido', valor: null } : { status: 'ok', valor: v }
}

// Quantidade normalizada com a unidade, como a pessoa vai conferir: 4800 kg → "4.800 kg"; 4,8 → "4,8 kg".
export function fmtQtdUn(v: number, un?: string | null): string {
  const n = Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
  return un ? `${n} ${un}` : n
}

// Texto de orientação para o campo ambíguo.
export function msgAmbiguo(texto: string, un?: string | null): string {
  const r = analisarQtd(texto)
  if (r.status !== 'ambiguo') return ''
  const [milhar, decimal] = r.leituras
  return `"${texto.trim()}" pode ser ${fmtQtdUn(milhar, un)} ou ${fmtQtdUn(decimal, un).replace(/\.$/, '')}. Digite ${String(milhar)} (sem ponto) ou ${fmtQtdUn(decimal)} (com vírgula).`
}

// Leitura estrita para campos de texto livre (inventário): ambíguo/inválido = null (não grava, fica vermelho).
export function parseQtdEstrito(v?: string | null): number | null {
  const r = analisarQtd(v)
  return r.status === 'ok' ? r.valor : null
}
// Formata SEM separador de milhar (4800 → "4800", 4,8 → "4,8"): o número reformatado nunca vira "4.800" ambíguo.
export const fmtQtdSemMilhar = (n?: number | null) =>
  n == null || !Number.isFinite(n) ? '' : n.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3, useGrouping: false })
// Par ler/formatar conforme a validação do tenant (desligada = padrão BR de sempre).
export function leitorQtd(estrito: boolean) {
  return estrito ? { parse: parseQtdEstrito, fmt: fmtQtdSemMilhar } : { parse: parseQtdBR, fmt: fmtQtdBR }
}

// Mensagem para a tela quando o número digitado não pode ser gravado (ambíguo ou inválido); null = ok/vazio.
export function msgQtdProblema(texto?: string | null, un?: string | null): string | null {
  const r = analisarQtd(texto)
  if (r.status === 'ambiguo') return 'Quantidade ambígua: ' + msgAmbiguo(String(texto), un)
  if (r.status === 'invalido') return `"${String(texto).trim()}" não é um número válido${un ? ` (${un})` : ''}. Use vírgula para decimais (ex.: 4,8) e ponto só para milhar (ex.: 1.550,5).`
  return null
}
