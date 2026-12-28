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

// Dia LOCAL (YYYY-MM-DD) de um timestamp do banco (UTC). Filtro por período compara por ESTE dia — comparar o texto
// UTC cortava o que entrou depois das 20h de Manaus (já é o dia seguinte em UTC). Data pura (10 caracteres) volta igual.
export const diaLocal = (iso?: string | null) => (!iso ? '' : iso.length <= 10 ? iso : isoD(new Date(iso)))
// Limites do dia LOCAL em UTC, para filtrar no banco (gte/lte). 'AAAA-MM-DDT23:59:59' sem fuso o banco lê como UTC.
export const inicioDiaUtc = (d: string) => new Date(d + 'T00:00:00').toISOString()
export const fimDiaUtc = (d: string) => new Date(d + 'T23:59:59.999').toISOString()

// 'YYYY-MM-DD' → 'DD/MM/YYYY'. Usado como fmtDia.
export const fmtDia = (iso: string) => iso.split('-').reverse().join('/')
