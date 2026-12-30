// Helpers de data compartilhados — matam cópias IDÊNTICAS espalhadas nas telas (dívida de dedup).
// Só as versões byte-a-byte iguais foram centralizadas; variantes divergentes de propósito ficam
// locais (ex.: hojeStr via toISOString/UTC em Entradas/Saidas; fmtData específico de cada tela).

// Date → 'YYYY-MM-DD' no fuso LOCAL (usado como isoD/iso nas telas).
export const isoD = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// ISO → 'DD/MM/YYYY HH:mm' (pt-BR). Usado como fmtDH / fmtDataHora.
export const fmtDH = (iso?: string) => iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

// Data de MOVIMENTO (entrada/saída): lançamentos guardam só o dia, gravado às 08:00 (hora fictícia p/ não
// virar o dia pelo fuso). Mostra a hora só quando é uma hora real (≠ 08:00); senão, só a data.
export const fmtDataMov = (iso?: string) => { if (!iso) return '—'; const d = new Date(iso); return d.getHours() === 8 && d.getMinutes() === 0 && d.getSeconds() === 0 ? d.toLocaleDateString('pt-BR') : fmtDH(iso) }

// Hoje como 'YYYY-MM-DD' no fuso LOCAL (Brasil). Usado como hojeStr (variante toLocaleDateString en-CA).
export const hojeStr = () => new Date().toLocaleDateString('en-CA')

// ── DIA DE MANAUS (UTC−4, sem horário de verão) ─────────────────────────────────────────────────────────
// Regra única dos filtros por período: o dia é o de Manaus; início INCLUSIVO e início do dia seguinte EXCLUSIVO.
// Comparar o texto UTC cortava o que tem data efetiva depois das 20h de Manaus (já é o dia seguinte em UTC).
// Campo que guarda SÓ a data (10 caracteres) nunca é deslocado.
const MANAUS_MS = 4 * 3600 * 1000
const DIA_MS = 86400000
const TEM_FUSO = /([zZ]|[+-]\d\d:?\d\d)$/
// Limites do dia D de Manaus como instante UTC (ISO), para filtrar no banco: .gte(inicioDiaUtc(de)).lt(inicioDiaSeguinteUtc(ate))
export const inicioDiaUtc = (d: string) => new Date(Date.parse(d + 'T00:00:00Z') + MANAUS_MS).toISOString()
export const inicioDiaSeguinteUtc = (d: string) => new Date(Date.parse(d + 'T00:00:00Z') + DIA_MS + MANAUS_MS).toISOString()
// último milissegundo do dia (compatibilidade); preferir .lt(inicioDiaSeguinteUtc(d)), que não perde frações de segundo
export const fimDiaUtc = (d: string) => new Date(Date.parse(inicioDiaSeguinteUtc(d)) - 1).toISOString()
// Instante (ms) de um texto do banco. Data pura = início do dia de Manaus; texto sem fuso = UTC (como o banco devolve).
export const instante = (s: string) => s.length <= 10 ? Date.parse(inicioDiaUtc(s)) : Date.parse(TEM_FUSO.test(s) ? s : s + 'Z')
// Dia de Manaus (YYYY-MM-DD) de um timestamp do banco. Data pura (10 caracteres) volta igual.
export const diaLocal = (iso?: string | null) => (!iso ? '' : iso.length <= 10 ? iso : new Date(instante(iso) - MANAUS_MS).toISOString().slice(0, 10))
// O movimento é do dia D (Manaus) ou anterior? (= antes do início do dia seguinte, exclusivo)
export const ateODia = (iso: string, d: string) => instante(iso) < Date.parse(inicioDiaSeguinteUtc(d))

// 'YYYY-MM-DD' → 'DD/MM/YYYY'. Usado como fmtDia.
export const fmtDia = (iso: string) => iso.split('-').reverse().join('/')
