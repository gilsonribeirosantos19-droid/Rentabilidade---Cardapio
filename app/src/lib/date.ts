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

// 'YYYY-MM-DD' → 'DD/MM/YYYY'. Usado como fmtDia.
export const fmtDia = (iso: string) => iso.split('-').reverse().join('/')
