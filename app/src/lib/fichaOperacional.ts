import { supabase } from './supabase'

// ── FICHA OPERACIONAL (cozinha) — dono, 02/12/2026 ──
// Versão da ficha técnica para a bancada: SEM custo/preço; nome, foto, rende, peso aproximado,
// ingredientes com a quantidade LÍQUIDA (a que já está na ficha) e modo de preparo em passos.
// Cores da casa: vermelho + preto. Padrão: 2 pratos por folha A4 (corta no tracejado).
// Insumos marcados "não aparece na ficha operacional" (óleo, gás, embalagem...) ficam de fora.
// Formato "par" (dono, 04/12/2026): A4 DEITADA, o mesmo prato lado a lado — À LA CARTE (esq) × RODÍZIO (dir, ficha (RP)).

export type OpItem = { insumo_id?: string | null; produto_id?: string | null; quantidade_g?: number; ordem?: number }
export type OpFicha = {
  id: string; nome?: string; categoria?: string; rendimento_porcoes?: number; rendimento_receita_g?: number | null
  insumo_vinculado_id?: string | null; modo_preparo?: string | null; atualizado_em?: string; created_at?: string
  versao_atual?: number | null; status?: string | null; foto_url?: string | null; peso_aprox_g?: number | null; itens_ficha?: OpItem[]
}
export type OpInsumo = { id: string; nome?: string; unidade_medida?: string; unidade_compra?: string }
export type OpOpcoes = { porFolha: 1 | 2 | 'par'; preparo: boolean; foto: boolean; peso: boolean }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]))
const br = (n: number, casas = 3) => (+n.toFixed(casas)).toLocaleString('pt-BR', { maximumFractionDigits: casas })

/** quantidade como a cozinha lê: 180 g · 1,2 kg · 15 ml · 0,5 un */
export function qtdCozinha(q: number, um?: string): [string, string] {
  const u = (um || '').toLowerCase()
  if (u === 'kg' || u === 'g') return q >= 1000 ? [br(q / 1000), 'kg'] : [br(q, 1), 'g']
  if (u === 'litro' || u === 'l' || u === 'ml') return q >= 1000 ? [br(q / 1000), 'L'] : [br(q, 1), 'ml']
  return [br(q), u || 'un']
}
export const pesoTxt = (g?: number | null) => (g && g > 0 ? (g >= 1000 ? br(g / 1000, 2) + ' kg' : br(g, 0) + ' g') : '')

/** quebra o texto do modo de preparo em passos ("1. ... 2. ..." numa linha só, ou um passo por linha) */
export function passos(txt?: string | null): string[] {
  const t = (txt || '').replace(/\r/g, '').trim()
  if (!t) return []
  if (/(^|\s)\d{1,2}\s*[.)-]\s+/.test(t)) {
    const p = t.split(/(?:^|\s+)\d{1,2}\s*[.)-]\s+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
    if (p.length > 1) return p
  }
  const linhas = t.split(/\n+/).map((s) => s.replace(/^[-•*]\s*/, '').trim()).filter(Boolean)
  return linhas.length ? linhas : [t]
}

/** insumos marcados "não aparece na ficha operacional" (coluna nova; se o SQL ainda não rodou → nenhum) */
export async function idsOcultos(tenantId: string): Promise<Set<string>> {
  const { data, error } = await supabase.from('insumos').select('id').eq('tenant_id', tenantId).eq('oculto_ficha_operacional', true)
  if (error) return new Set()
  return new Set((data ?? []).map((r: { id: string }) => r.id))
}

const CSS = `
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:#e5e7eb;font-family:Inter,Arial,Helvetica,sans-serif;color:#111}
.dica{max-width:297mm;margin:12px auto 0;font:13px Arial,sans-serif;color:#334155;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px}
.pag{background:#fff;width:210mm;height:297mm;margin:12px auto;box-shadow:0 2px 12px rgba(0,0,0,.25);display:grid;overflow:hidden;page-break-after:always}
.pag:last-child{page-break-after:auto}
.pag.p2{grid-template-rows:148.5mm 148.5mm}
.pag.p1{grid-template-rows:297mm}
@media print{body{background:#fff}.dica{display:none}.pag{margin:0;box-shadow:none}}
.pag.pq{width:297mm;height:210mm;grid-template-columns:148.5mm 148.5mm;grid-template-rows:105mm 105mm}
.q{--c:#c8102e;padding:5mm 7mm 4mm;display:flex;flex-direction:column;gap:2.2mm;overflow:hidden;border-right:1.5px dashed #999;border-bottom:1.5px dashed #999}
.q.rod{--c:#111}.q:nth-child(2n){border-right:none}.q:nth-child(n+3){border-bottom:none}
.q>*{flex-shrink:0}
.qh{display:grid;grid-template-columns:minmax(0,1fr) auto;background:var(--c);color:#fff;border-radius:2mm;overflow:hidden}
.q.alc .qh{border-left:3mm solid #111}.q.rod .qh{border-left:3mm solid #c8102e}
.qh>div:first-child{padding:1.4mm 0 1.4mm 3mm}
.qk{font-size:6.8pt;letter-spacing:.14em;text-transform:uppercase;font-weight:800;opacity:.85}
.qn{font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-weight:800;font-size:15pt;line-height:.95;margin-top:.6mm;text-transform:uppercase}
.qm{display:flex}.qm div{padding:1.2mm 2.4mm;text-align:center;font-size:6pt;letter-spacing:.08em;text-transform:uppercase;font-weight:700;display:flex;flex-direction:column;justify-content:center;gap:.6mm;border-left:1px solid rgba(255,255,255,.35)}
.qm b{font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-size:11pt;letter-spacing:0;line-height:1;text-transform:none}
.qb{display:grid;grid-template-columns:minmax(0,1fr) 60mm;gap:3mm;flex:1 1 auto;min-height:0}
.qb.sf{grid-template-columns:minmax(0,1fr)}
.q table{font-size:8.6pt;align-self:start}.q th{font-size:6.6pt;color:#fff;background:var(--c);border:none;padding:.9mm 1.5mm}
.q td{padding:.45mm 1.5mm;font-weight:600}.q td.q2{font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-weight:800;font-size:10pt;text-align:right;white-space:nowrap}
.q td.q2 span{font-family:Inter,Arial,sans-serif;font-size:7pt;font-weight:700;color:var(--c);margin-left:.8mm}
.q.mt10 table{font-size:7.6pt}.q.mt10 td{padding:.25mm 1.5mm}.q.mt10 td.q2{font-size:9pt}
.q .ft{aspect-ratio:auto;height:100%;max-height:56mm;border-radius:2mm;border-color:var(--c)}
.qp{border-top:2px solid var(--c);padding-top:1mm;font-size:7.8pt;line-height:1.3}
.qp h4{display:inline;margin:0 1.5mm 0 0;font-size:6.6pt;letter-spacing:.12em;text-transform:uppercase;color:var(--c)}
.qp b{color:var(--c);font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-size:9.5pt}
.q.vazio{align-items:center;justify-content:center;color:#999;font-size:9pt;text-align:center}
.q.amb .qh{border-left:3mm solid #111;background:linear-gradient(90deg,#c8102e 0,#c8102e 62%,#111 100%)}
.f{padding:8mm 11mm 6mm;display:grid;gap:3mm;align-content:start;overflow:hidden;border-bottom:1.5px dashed #999}
.f:last-child{border-bottom:none}.f.vazio{border:none}
.p1 .f{padding:12mm;gap:6mm}
.hd{display:grid;grid-template-columns:minmax(0,1fr) auto;background:#111;color:#fff;border-radius:2.5mm;overflow:hidden;border-left:3.5mm solid #c8102e}
.hd>div:first-child{padding:2mm 0 2mm 3.5mm}.p1 .hd>div:first-child{padding:3mm 0 3mm 4mm}
.kk{font-size:7.5pt;letter-spacing:.12em;text-transform:uppercase;color:#ff6b7d;font-weight:700}
.nm{font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-weight:800;font-size:19pt;line-height:.95;margin:1mm 0 0;text-transform:uppercase;color:#fff}
.p1 .nm{font-size:30pt}
.mt{display:flex}.mt div{padding:2mm 3mm;min-width:21mm;text-align:center;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;font-weight:700;display:flex;flex-direction:column;justify-content:center;gap:1mm}
.mt div+div{background:#c8102e}.mt b{font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-size:13pt;letter-spacing:0;text-transform:none;line-height:1}
.p1 .mt div{padding:3mm 4mm;min-width:25mm;font-size:8pt}.p1 .mt b{font-size:18pt}
.bd{display:grid;grid-template-columns:64mm minmax(0,1fr);gap:5mm;align-items:start}
.p1 .bd{grid-template-columns:86mm minmax(0,1fr);gap:7mm}
.bd.sf{grid-template-columns:minmax(0,1fr)}
.ft{width:100%;aspect-ratio:4/3;border:1.5px solid #111;border-radius:3mm;overflow:hidden;background:#f2f2f2;display:flex;align-items:center;justify-content:center;color:#888;font-size:9pt;text-align:center}
.ft img{width:100%;height:100%;object-fit:cover;display:block}
.ft.sem{border:2px dashed #bbb}
table{width:100%;border-collapse:collapse;font-size:10.5pt}.p1 table{font-size:14pt}
th{text-align:left;font-size:8pt;letter-spacing:.1em;text-transform:uppercase;color:#c8102e;border-bottom:2px solid #c8102e;padding:0 0 1.2mm}
th.q,td.q{text-align:right}
td{padding:.8mm 0;border-bottom:1px solid #d4d4d4;font-weight:600}.p1 td{padding:2.2mm 0}
td.q{font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-weight:800;font-size:12pt;white-space:nowrap;padding-left:3mm}.p1 td.q{font-size:17pt}
td.q span{font-family:Inter,Arial,sans-serif;font-size:8.5pt;font-weight:700;color:#c8102e;margin-left:1mm}.p1 td.q span{font-size:10pt}
.pp h3{font-size:8pt;letter-spacing:.1em;text-transform:uppercase;color:#c8102e;margin:0 0 1.2mm;border-bottom:2px solid #c8102e;padding-bottom:1.2mm}
.pp ol{margin:0;padding:0;list-style:none;counter-reset:p;display:grid;gap:.8mm}.p1 .pp ol{gap:2.2mm}
.pp li{counter-increment:p;display:grid;grid-template-columns:6mm minmax(0,1fr);font-size:9.5pt;line-height:1.25}.p1 .pp li{font-size:12pt;line-height:1.35;grid-template-columns:8mm minmax(0,1fr)}
.pp li::before{content:counter(p);font-family:'Barlow Condensed','Arial Narrow',Arial,sans-serif;font-weight:800;font-size:12pt;line-height:1.05;color:#c8102e}.p1 .pp li::before{font-size:15pt}
.rd{display:flex;justify-content:space-between;gap:4mm;font-size:7.5pt;color:#555;border-top:1px solid #bbb;padding-top:1.2mm}
`

/** "(RP) 032 Uramaki ..." → tag do rodízio (RP, RS, RM, RV, RDM, RF, MR, R); à la carte → '' */
export const tagRodizio = (nome?: string) => (/^\s*\((RP|RS|RM|RV|RDM|RF|MR|R)\)/i.exec(nome || '')?.[1] || '').toUpperCase()
const semTag = (nome?: string) => (nome || '').replace(/^\s*\([A-Za-z]{1,4}\)\s*/, '').replace(/^\s*[-–]\s*/, '')
/** chave do prato para casar à la carte × rodízio: sem tag, sem código na frente, sem acento */
export function chavePrato(nome?: string): string {
  return semTag(nome).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/^\s*\d+\s*[-–.]?\s*/, '').replace(/[^a-z0-9]+/g, ' ').trim()
}

function bloco(f: OpFicha, insMap: Record<string, OpInsumo>, prodNome: Record<string, string>, ocultos: Set<string>, o: OpOpcoes): string {
  const itens = [...(f.itens_ficha || [])].sort((a, b) => (a.ordem || 0) - (b.ordem || 0))
    .filter((it) => it.produto_id || (it.insumo_id && !ocultos.has(it.insumo_id)))
  const linhas = itens.map((it) => {
    if (it.produto_id) return `<tr><td>${esc(prodNome[it.produto_id] || 'Produto')}</td><td class="q">${br(Number(it.quantidade_g) || 0)}<span>porção</span></td></tr>`
    const ins = insMap[it.insumo_id || '']
    const [v, u] = qtdCozinha(Number(it.quantidade_g) || 0, ins?.unidade_medida || ins?.unidade_compra)
    return `<tr><td>${esc(ins?.nome || '—')}</td><td class="q">${v}<span>${esc(u)}</span></td></tr>`
  }).join('')
  const proc = !!f.insumo_vinculado_id && Number(f.rendimento_receita_g) > 0
  const rende = proc ? pesoTxt(Number(f.rendimento_receita_g)) : `${f.rendimento_porcoes || 1} ${(f.rendimento_porcoes || 1) > 1 ? 'porções' : 'porção'}`
  const peso = o.peso ? pesoTxt(f.peso_aprox_g) : ''
  const ps = o.preparo ? passos(f.modo_preparo) : []
  const dt = (f.atualizado_em || f.created_at || '').slice(0, 10).split('-').reverse().join('/')
  const foto = o.foto ? (f.foto_url ? `<div class="ft"><img src="${esc(f.foto_url)}" alt=""></div>` : '<div class="ft sem">sem foto cadastrada</div>') : ''
  return `<section class="f">
    <div class="hd"><div><div class="kk">Ficha operacional${f.categoria ? ' · ' + esc(f.categoria) : ''}</div><div class="nm">${esc(f.nome)}</div></div>
      <div class="mt"><div>Rende<b>${esc(rende)}</b></div>${peso ? `<div>Peso aprox.<b>≈ ${esc(peso)}</b></div>` : ''}</div></div>
    <div class="bd${o.foto ? '' : ' sf'}">${foto}
      <table><thead><tr><th>Ingrediente</th><th class="q">Quantidade</th></tr></thead><tbody>${linhas || '<tr><td colspan="2" style="color:#888">Sem ingredientes</td></tr>'}</tbody></table></div>
    ${ps.length ? `<div class="pp"><h3>Modo de preparo</h3><ol>${ps.map((p) => `<li>${esc(p)}</li>`).join('')}</ol></div>` : ''}
    <div class="rd"><span>${f.versao_atual ? 'Versão ' + f.versao_atual + ' · ' : ''}${dt ? 'atualizada em ' + dt : ''}</span><span>Quantidades líquidas (já limpo / porcionado)${peso ? ' · peso do prato é aproximado' : ''}</span></div>
  </section>`
}

export type Lado = 'alc' | 'rod' | 'amb'
export type CelulaPar = { f: OpFicha; lado: Lado; codigoDe: OpFicha } | null

/** à la carte e (RP) com a MESMA receita: mesmos itens e mesmas quantidades (sem marcar nada no cadastro) */
export function mesmaReceita(a: OpFicha, b: OpFicha): boolean {
  const ass = (f: OpFicha) => (f.itens_ficha || []).filter((it) => it.insumo_id || it.produto_id)
    .map((it) => `${it.insumo_id || 'p:' + it.produto_id}=${Math.round((Number(it.quantidade_g) || 0) * 1000)}`).sort().join('|')
  const x = ass(a)
  return !!x && x === ass(b)
}

/** linhas da folha deitada (2 fichas por linha), SEM buraco:
 *  par com receitas diferentes → [à la carte | rodízio]; receita igual → 1 ficha "À la carte e Rodízio";
 *  ficha sem par (ou igual) → vai juntando 2 por linha, na ordem da lista. */
export function montarLinhasPar(sel: OpFicha[], todas: OpFicha[]): CelulaPar[][] {
  const linhas: CelulaPar[][] = []
  let solta: CelulaPar = null
  const sozinha = (c: CelulaPar) => { if (solta) { linhas.push([solta, c]); solta = null } else solta = c }
  for (const [a, r] of montarPares(sel, todas)) {
    if (a && r && mesmaReceita(a, r)) sozinha({ f: a, lado: 'amb', codigoDe: a })
    else if (a && r) linhas.push([{ f: a, lado: 'alc', codigoDe: a }, { f: r, lado: 'rod', codigoDe: a }])
    else if (a) sozinha({ f: a, lado: 'alc', codigoDe: a })
    else if (r) sozinha({ f: r, lado: 'rod', codigoDe: r })
  }
  if (solta) linhas.push([solta, null])
  return linhas
}

/** formato "À la carte + Rodízio": ficha COMPACTA (1/4 da folha deitada), igual ao modelo do Excel do dono —
 *  ingredientes ao lado da foto e o preparo corrido embaixo. À la carte = vermelho; rodízio = preto. */
function blocoQ(f: OpFicha, insMap: Record<string, OpInsumo>, prodNome: Record<string, string>, ocultos: Set<string>, o: OpOpcoes, lado: Lado, codigo: string): string {
  const itens = [...(f.itens_ficha || [])].sort((a, b) => (a.ordem || 0) - (b.ordem || 0))
    .filter((it) => it.produto_id || (it.insumo_id && !ocultos.has(it.insumo_id)))
  const linhas = itens.map((it) => {
    if (it.produto_id) return `<tr><td>${esc(prodNome[it.produto_id] || 'Produto')}</td><td class="q2">${br(Number(it.quantidade_g) || 0)}<span>porção</span></td></tr>`
    const ins = insMap[it.insumo_id || '']
    const [v, u] = qtdCozinha(Number(it.quantidade_g) || 0, ins?.unidade_medida || ins?.unidade_compra)
    return `<tr><td>${esc(ins?.nome || '—')}</td><td class="q2">${v}<span>${esc(u)}</span></td></tr>`
  }).join('')
  const peso = o.peso ? pesoTxt(f.peso_aprox_g) : ''
  const ps = o.preparo ? passos(f.modo_preparo) : []
  const foto = o.foto ? (f.foto_url ? `<div class="ft"><img src="${esc(f.foto_url)}" alt=""></div>` : '<div class="ft sem">sem foto cadastrada</div>') : ''
  return `<section class="q ${lado}${itens.length > 10 ? ' mt10' : ''}">
    <div class="qh"><div><div class="qk">${lado === 'alc' ? 'À la carte' : lado === 'rod' ? 'Rodízio' : 'À la carte e Rodízio (mesma receita)'}${f.categoria ? ' · ' + esc(f.categoria) : ''}</div><div class="qn">${esc(semTag(f.nome))}</div></div>
      <div class="qm">${codigo && codigo !== '—' ? `<div>Código<b>${esc(codigo)}</b></div>` : ''}${peso ? `<div>Peso aprox.<b>≈ ${esc(peso)}</b></div>` : ''}</div></div>
    <div class="qb${o.foto ? '' : ' sf'}"><table><thead><tr><th>Ingrediente</th><th style="text-align:right">Quant. líquida</th></tr></thead><tbody>${linhas || '<tr><td colspan="2" style="color:#888">Sem ingredientes</td></tr>'}</tbody></table>${foto}</div>
    ${ps.length ? `<div class="qp"><h4>Modo de preparo</h4>${ps.map((p, i) => `<b>${i + 1}.</b> ${esc(p)}`).join(' &nbsp;')}</div>` : ''}
  </section>`
}

/** ficha que APONTA para outro prato — não vai para a cozinha (a receita está no prato apontado):
 *  meia porção ("1/2 213 - Joy Cali Veg" = 0,5 do Joy), rodízios RS/RM/RV/RDM/RF/MR (= 1 × o (RP)),
 *  combos (inclusive prato + bebida, ex.: "002 - Camarão Empanado + Black Princess"). */
export function ehReferencia(f: OpFicha): boolean {
  if (/^\s*(1\/2|meia)\b/i.test(f.nome || '')) return true
  return (f.itens_ficha || []).some((it) => !!it.produto_id)
}

/** formato par: agrupa por prato → [à la carte, rodízio]. O par que não foi selecionado é buscado em `todas`. */
export function montarPares(sel: OpFicha[], todas: OpFicha[]): [OpFicha | null, OpFicha | null][] {
  const vale = (f: OpFicha) => !ehReferencia(f) && (f.status || 'ativa') !== 'arquivada'
  const prefRod = (a: OpFicha, b: OpFicha) => (tagRodizio(b.nome) === 'RP' ? 1 : 0) - (tagRodizio(a.nome) === 'RP' ? 1 : 0)
  const s = sel.filter((f) => !ehReferencia(f))
  const pool = todas.filter(vale)
  const chaves: string[] = []
  for (const f of s) { const k = chavePrato(f.nome); if (!chaves.includes(k)) chaves.push(k) }
  const out: [OpFicha | null, OpFicha | null][] = []
  for (const k of chaves) {
    const daChave = (arr: OpFicha[], rod: boolean) => arr.filter((f) => chavePrato(f.nome) === k && !!tagRodizio(f.nome) === rod)
    let alc = daChave(s, false), rod = daChave(s, true).sort(prefRod)
    if (!alc.length) alc = daChave(pool, false).slice(0, 1)
    if (!rod.length) rod = daChave(pool, true).sort(prefRod).slice(0, 1)
    for (let i = 0; i < Math.max(alc.length, rod.length); i++) out.push([alc[i] || null, rod[i] || null])
  }
  return out
}

export async function imprimirFichaOperacional(fichas: OpFicha[], ctx: { tenantId: string; insMap: Record<string, OpInsumo>; prodNome: Record<string, string>; todas?: OpFicha[]; codigo?: (f: OpFicha) => string }, o: OpOpcoes) {
  const linhasPar = o.porFolha === 'par' ? montarLinhasPar(fichas, ctx.todas || fichas) : []
  fichas = fichas.filter((f) => !ehReferencia(f))
  if (!fichas.length) { alert('Nenhuma ficha para imprimir (meia porção, rodízios que apontam para o (RP) e combos não saem na ficha operacional).'); return }
  const w = window.open('', '_blank', 'width=980,height=800')   // abre já no clique (bloqueador de pop-up)
  if (!w) { alert('Permita pop-ups para imprimir as fichas.'); return }
  w.document.write('<p style="font:14px Arial;padding:20px">Montando as fichas…</p>')
  const ocultos = await idsOcultos(ctx.tenantId)
  let paginas = ''
  if (o.porFolha === 'par') {
    // folha deitada, 2 linhas por folha: [à la carte | rodízio] do mesmo prato, ou 2 fichas avulsas lado a lado (sem buraco)
    const cel = (c: CelulaPar) => c ? blocoQ(c.f, ctx.insMap, ctx.prodNome, ocultos, o, c.lado, ctx.codigo ? ctx.codigo(c.codigoDe) : '') : '<section class="q vazio"></section>'
    const linhas = linhasPar.map(([a, b]) => cel(a) + cel(b))
    for (let i = 0; i < linhas.length; i += 2) paginas += `<div class="pag pq">${linhas[i]}${linhas[i + 1] || ''}</div>`
  } else {
    const n = o.porFolha
    const blocos = fichas.map((f) => bloco(f, ctx.insMap, ctx.prodNome, ocultos, o))
    for (let i = 0; i < blocos.length; i += n) {
      const b = blocos.slice(i, i + n)
      if (n === 2 && b.length === 1) b.push('<section class="f vazio"></section>')
      paginas += `<div class="pag p${n}">${b.join('')}</div>`
    }
  }
  const fmt = o.porFolha === 'par' ? `${Math.ceil(linhasPar.length / 2)} folha(s) deitada(s): à la carte (vermelho) × rodízio (preto); receita igual nos dois = 1 ficha "À la carte e Rodízio"` : `${fichas.length} ficha(s) · ${o.porFolha === 2 ? '2 pratos por folha (corte no tracejado)' : '1 prato por folha'}`
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Ficha operacional</title>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@800&family=Inter:wght@600;700&display=swap">
    <style>${CSS}@page{size:A4 ${o.porFolha === 'par' ? 'landscape' : 'portrait'};margin:0}</style></head><body>
    <div class="dica">${fmt}. Na janela de impressão: papel <b>A4</b>${o.porFolha === 'par' ? ', <b>Paisagem</b>' : ''}, margens <b>Nenhuma</b>, e marque <b>Gráficos de plano de fundo</b> para sair a faixa preta e vermelha.</div>
    ${paginas}
    <script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`
  w.document.open(); w.document.write(html); w.document.close(); w.focus()
}

/** foto do prato: reduz no próprio aparelho (máx. 1200 px, JPEG) e envia para a pasta do cliente */
export async function enviarFotoFicha(tenantId: string, fichaId: string, file: File): Promise<string> {
  const img = await new Promise<HTMLImageElement>((ok, erro) => {
    const u = URL.createObjectURL(file); const i = new Image()
    i.onload = () => { URL.revokeObjectURL(u); ok(i) }; i.onerror = () => { URL.revokeObjectURL(u); erro(new Error('Não consegui abrir essa imagem.')) }; i.src = u
  })
  const k = Math.min(1, 1200 / Math.max(img.width, img.height))
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
  const blob = await new Promise<Blob>((ok, erro) => c.toBlob((b) => (b ? ok(b) : erro(new Error('Falha ao preparar a foto.'))), 'image/jpeg', 0.82))
  const path = `${tenantId}/${fichaId}-${Date.now()}.jpg`
  const { error } = await supabase.storage.from('fichas-fotos').upload(path, blob, { contentType: 'image/jpeg', upsert: false /* nome único (data/hora): não precisa substituir */ })
  if (error) throw new Error(/bucket|not found/i.test(error.message) ? 'A pasta de fotos ainda não existe: rode o SQL ficha_operacional.sql.' : /row-level|policy/i.test(error.message) ? 'sem permissão na pasta de fotos — rode o SQL ficha_operacional_fotos_permissao.sql.' : error.message)
  return supabase.storage.from('fichas-fotos').getPublicUrl(path).data.publicUrl
}
