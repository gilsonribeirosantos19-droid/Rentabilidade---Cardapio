import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  // SECRET nova (APP_SERVICE_KEY) — bypassa RLS. A legacy service_role foi revogada e,
  // após ligar o RLS em nfe_recebidas (05/07), ela parou de conseguir gravar as notas.
  Deno.env.get('APP_SERVICE_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

// Vínculos insumo×fornecedor do tenant, PAGINADO: o banco devolve no máximo 1000 linhas por busca
// (Sushi PN tem 1.466) — sem paginar, os vínculos do fim "sumiam" e a nota caía em 'aguardando vínculo'.
async function todosVinculos(tenantId: string, cols: string): Promise<any[]> {
  const out: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('insumo_fornecedores').select(cols).eq('tenant_id', tenantId).order('id').range(from, from + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}

const MORI_TENANT_ID = '33e81daf-662f-43d1-8684-0702e959c4f9'  // default p/ compat: webhook do Mori não passa ?tenant
const FOCUS_TOKEN = Deno.env.get('FOCUS_NFE_TOKEN')!
const FOCUS_URL   = 'https://api.focusnfe.com.br'

// FocusNFe usa HTTP Basic Auth: token como usuário, senha vazia → base64("token:")
const FOCUS_AUTH = 'Basic ' + btoa(FOCUS_TOKEN + ':')

// ── SEGURANÇA ──────────────────────────────────────────────────────────────
// Segredo compartilhado que protege APENAS os modos administrativos (pull/backfill/
// reprocessar/amostra) e o cron. A INGESTÃO do Focus NÃO usa o secret (o Focus não
// deixa editar a URL do webhook, então não tem como ele mandar ?secret=). Sem
// WEBHOOK_SECRET setado, o gate fica desligado (compat). O vazamento de dados
// (completa/danfe) é fechado pelo token de login + RLS, não pelo secret.
const WEBHOOK_SECRET = Deno.env.get('WEBHOOK_SECRET') || ''
// Chave PUBLISHABLE (mesma do front) p/ validar o token de login nos modos de leitura
// (completa/danfe). Preferir APP_PUBLISHABLE_KEY; cai pra SUPABASE_ANON_KEY se não setada.
const APP_PUBLISHABLE_KEY = Deno.env.get('APP_PUBLISHABLE_KEY') || Deno.env.get('SUPABASE_ANON_KEY') || ''

// Confere o segredo (query ?secret=, header x-webhook-secret ou body.secret).
// FAIL-CLOSED: sem WEBHOOK_SECRET configurado → NEGA (nunca libera modo admin por falta de config).
// Antes retornava true por ausência de config ("compat") → se o secret caísse, modos admin (pull/
// backfill/amostra) ficariam públicos e o 'amostra' vazaria NF-e completa de qualquer tenant.
function secretOk(req: Request, body: any): boolean {
  if (!WEBHOOK_SECRET) return false
  const provided = new URL(req.url).searchParams.get('secret')
    || req.headers.get('x-webhook-secret')
    || (body && body.secret) || ''
  return provided === WEBHOOK_SECRET
}

// Valida que o token de login (Authorization: Bearer <jwt>) pertence a um usuário
// cujo TENANT é dono da chave informada. Usa um cliente escopado pelo usuário —
// a RLS (get_my_tenant_id) faz o isolamento por tenant automaticamente.
// Fecha o vazamento: sem isto, qualquer um puxaria a nota completa de qualquer chave.
async function tenantOwnsChave(authHeader: string | null, chave: string): Promise<boolean> {
  if (!authHeader || !APP_PUBLISHABLE_KEY || !chave) return false
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!jwt) return false
  try {
    const uc = createClient(Deno.env.get('SUPABASE_URL')!, APP_PUBLISHABLE_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    // 1) token tem que ser de um usuário válido
    const { data: { user }, error: uErr } = await uc.auth.getUser(jwt)
    if (uErr || !user) return false
    // 2) a chave tem que existir NO TENANT do usuário (RLS get_my_tenant_id faz o corte)
    const { data } = await uc.from('nfe_recebidas').select('id').eq('chave_acesso', chave).limit(1)
    return !!(data && data.length)
  } catch (e) {
    console.error('tenantOwnsChave erro:', (e as Error).message)
    return false
  }
}

// Manifesta CIÊNCIA da operação na nota recebida.
// Sem isso, a SEFAZ NÃO libera o XML completo com os itens (só o resumo).
// É idempotente do nosso lado: se já estiver manifestada, o Focus retorna erro
// e nós apenas ignoramos e seguimos.
async function manifestarCiencia(chave: string) {
  try {
    const url = `${FOCUS_URL}/v2/nfes_recebidas/${chave}/manifesto`
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': FOCUS_AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo: 'ciencia' }),
    })
    const txt = await res.text()
    console.log('Manifestar ciência - status:', res.status, '- resposta:', txt.substring(0, 300))
    // cStat 650 = NF-e Cancelada/Denegada (ciência rejeitada, o XML completo nunca é liberado).
    // Devolvemos o cStat pra quem chama poder tirar a nota da fila. Os demais chamadores só dão
    // await e ignoram o retorno — então mudar de boolean p/ objeto não quebra nada.
    let cStat: string | null = null
    try { const j = JSON.parse(txt); cStat = (j?.status_sefaz != null ? String(j.status_sefaz) : null) } catch { /* corpo não-JSON */ }
    return { ok: res.ok, cStat }
  } catch (e) {
    console.error('Erro manifestarCiencia:', e)
    return { ok: false, cStat: null }
  }
}

// Busca a NF-e COMPLETA (com itens). Precisa de ".json?completa=1".
// Os itens só vêm depois da manifestação de ciência E quando o XML já foi baixado
// pela SEFAZ — pode não estar pronto na 1ª chamada (vem no 2º disparo do webhook).
async function fetchNfeCompleta(chave: string) {
  try {
    const url = `${FOCUS_URL}/v2/nfes_recebidas/${chave}.json?completa=1`
    console.log('Buscando NF-e completa:', url)
    const res = await fetch(url, { headers: { 'Authorization': FOCUS_AUTH } })
    console.log('Status Focus NFe API:', res.status)
    if (!res.ok) {
      const txt = await res.text()
      console.log('Resposta erro:', txt.substring(0, 500))
      return null
    }
    const data = await res.json()
    console.log('Resposta COMPLETA Focus NFe:', JSON.stringify(data).substring(0, 800))
    return data
  } catch (e) {
    console.error('Erro fetchNfeCompleta:', e)
    return null
  }
}

// R1 · campos do item que antes eram descartados (unid./qtd./valor tributável, GTIN, NCM, CFOP, CEST + item original).
// Todos opcionais: nota sem eles entra igual; a função nunca lança erro (não impede a importação).
// <r1-campos-focus> — bloco IDÊNTICO em app/src/lib/nfeItemCampos.ts e supabase/functions/nfe-webhook/index.ts (teste nfeItemCampos.test.ts confere)
function r1Txt(v: unknown): string | null { const s = v == null ? '' : String(v).trim(); return s ? s : null }
function r1Num(v: unknown): number | null { const s = r1Txt(v); if (s == null) return null; const n = Number(s.replace(',', '.')); return Number.isFinite(n) ? n : null }
// GTIN válido = 8/12/13/14 dígitos e não só zeros; "SEM GTIN" ou lixo → null (o texto original fica em dados_origem)
function r1Gtin(v: unknown): string | null { const d = (r1Txt(v) || '').replace(/\D/g, ''); return [8, 12, 13, 14].includes(d.length) && !/^0+$/.test(d) ? d : null }
function camposR1Focus(item: any) {
  try {
    return {
      unidade_tributavel: r1Txt(item?.unidade_tributavel)?.toUpperCase() ?? null,
      quantidade_tributavel: r1Num(item?.quantidade_tributavel),
      valor_unitario_tributavel: r1Num(item?.valor_unitario_tributavel),
      gtin_comercial: r1Gtin(item?.codigo_barras_comercial),
      gtin_tributavel: r1Gtin(item?.codigo_barras_tributavel),
      ncm: r1Txt(item?.codigo_ncm),
      cfop: r1Txt(item?.cfop),
      cest: r1Txt(item?.cest),
      dados_origem: item && typeof item === 'object' ? { fonte: 'focus', item } : null,
    }
  } catch {
    return { unidade_tributavel: null, quantidade_tributavel: null, valor_unitario_tributavel: null, gtin_comercial: null, gtin_tributavel: null, ncm: null, cfop: null, cest: null, dados_origem: null }
  }
}
// </r1-campos-focus>

// valor_total do item: usa o valor_bruto da NF-e (vProd); se vier ausente/zerado,
// cai pra quantidade × valor unitário (nunca grava 0 por falta do campo).
function valTotalItem(item: any): number {
  return parseFloat(item.valor_bruto || '0')
    || (parseFloat(item.quantidade_comercial || '0') * parseFloat(item.valor_unitario_comercial || '0'))
}

// Extrai a data de vencimento + valor do título das duplicatas da nota completa do Focus.
// duplicatas: 1 parcela vem como objeto; várias vêm como array. Pega a parcela de vencimento mais próximo.
function extrairVencimento(completa: any) {
  const req = completa?.requisicao_nota_fiscal || {}
  let dups = req.duplicatas
  if (!dups) return { data_vencimento: null, valor_titulo: null }
  if (!Array.isArray(dups)) dups = [dups]
  dups = dups.filter((d: any) => d && d.data_vencimento)
  if (!dups.length) return { data_vencimento: null, valor_titulo: null }
  dups.sort((a: any, b: any) => String(a.data_vencimento).localeCompare(String(b.data_vencimento)))
  const primeira = dups[0]
  // valor DO TÍTULO = valor da parcela de vencimento mais próximo (não o total da fatura);
  // em nota parcelada, casar o valor com a data faz o financeiro bater. Fallback: líquido da fatura.
  const valor = parseFloat(primeira.valor || req.valor_liquido_fatura || '0')
  return { data_vencimento: primeira.data_vencimento || null, valor_titulo: valor || null }
}

// ── BACKFILL: carimba loja_id nas notas antigas (loja_id null) pelo CNPJ do destinatário ──
// Roda em lote, com orçamento de tempo (~110s) por chamada. Reinvocar até restantes=0.
async function rodarBackfillLoja(tenant: string) {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })

  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!_uuid.test(tenant)) return json({ error: 'backfill: informe "tenant" (uuid) no corpo' }, 400)

  const { data: lojas } = await supabase.from('lojas').select('id,nome,cnpj').eq('tenant_id', tenant)
  const lojasCnpj = (lojas || [])
    .map((l: any) => ({ id: l.id, nome: l.nome, cnpj: String(l.cnpj || '').replace(/\D/g, '') }))
    .filter((l: any) => l.cnpj.length === 14)
  if (!lojasCnpj.length) return json({ error: 'backfill: nenhuma loja com CNPJ cadastrado (preencha o CNPJ das lojas)' }, 400)

  const { data: notas } = await supabase
    .from('nfe_recebidas')
    .select('id,chave_acesso')
    .eq('tenant_id', tenant)
    .is('loja_id', null)
    .limit(300)

  const inicio = Date.now()
  let processadas = 0, fixadas = 0, semXml = 0, semMatch = 0
  for (const n of notas || []) {
    if (Date.now() - inicio > 40000) break  // orçamento de tempo
    processadas++
    await manifestarCiencia(n.chave_acesso)
    const completa = await fetchNfeCompleta(n.chave_acesso)
    if (!completa) { semXml++; continue }
    const raw = JSON.stringify(completa)
    const loja = lojasCnpj.find((l: any) => raw.includes(l.cnpj))
    if (!loja) { semMatch++; continue }
    await supabase.from('nfe_recebidas').update({ loja_id: loja.id }).eq('id', n.id)
    fixadas++
  }

  const { count: restantes } = await supabase
    .from('nfe_recebidas')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenant)
    .is('loja_id', null)

  console.log('Backfill:', { processadas, fixadas, semXml, semMatch, restantes })
  return json({ ok: true, processadas, fixadas, semXml, semMatch, restantes })
}

// ── BACKFILL VENCIMENTO: preenche data_vencimento/valor_titulo nas notas sem (busca duplicatas no Focus) ──
async function rodarBackfillVenc(tenant: string) {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })
  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!_uuid.test(tenant)) return json({ error: 'backfill_venc: informe "tenant" (uuid) no corpo' }, 400)

  const { data: notas } = await supabase
    .from('nfe_recebidas')
    .select('id,chave_acesso')
    .eq('tenant_id', tenant)
    .is('data_vencimento', null)
    .limit(300)

  const inicio = Date.now()
  let processadas = 0, fixadas = 0, semXml = 0, semVenc = 0
  for (const n of notas || []) {
    if (Date.now() - inicio > 40000) break
    processadas++
    const completa = await fetchNfeCompleta(n.chave_acesso)
    if (!completa) { semXml++; continue }
    const venc = extrairVencimento(completa)
    if (!venc.data_vencimento) { semVenc++; continue }   // nota à vista / sem duplicata = sem vencimento (normal)
    await supabase.from('nfe_recebidas')
      .update({ data_vencimento: venc.data_vencimento, valor_titulo: venc.valor_titulo })
      .eq('id', n.id)
    fixadas++
  }
  const { count: restantes } = await supabase
    .from('nfe_recebidas')
    .select('id', { count: 'exact', head: true })
    .eq('tenant_id', tenant)
    .is('data_vencimento', null)
  console.log('BackfillVenc:', { processadas, fixadas, semXml, semVenc, restantes })
  return json({ ok: true, processadas, fixadas, semXml, semVenc, restantes })
}

// ── REPROCESSAR: completa as notas presas em 'em_transito' (manifesta + busca XML + grava itens) ──
// Substitui a função externa "smart-action" (que dependia de chave revogada). Pública, sem chave.
// Body: { "reprocessar": true } (todos os tenants) ou { "reprocessar": true, "tenant": "<uuid>" }.
async function rodarReprocessar(tenant?: string) {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })
  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  let q = supabase.from('nfe_recebidas').select('id,chave_acesso,tenant_id,loja_id').eq('status', 'em_transito')
  if (tenant && _uuid.test(tenant)) q = q.eq('tenant_id', tenant)
  const { data: notas } = await q.limit(300)

  const lojasCache: Record<string, any[]> = {}
  const vincCache: Record<string, any[]> = {}
  const fornCache: Record<string, any[]> = {}
  const inicio = Date.now()
  let processadas = 0, completadas = 0, semXml = 0, erros = 0, canceladas = 0

  for (const n of notas || []) {
    if (Date.now() - inicio > 40000) break
    processadas++
    try {
      const m = await manifestarCiencia(n.chave_acesso)
      // cStat 650 = NF-e CANCELADA/DENEGADA na SEFAZ: a ciência é rejeitada e o XML nunca vem.
      // Tira da fila (senão fica tentando pra sempre e entope o orçamento de 40s das rodadas) →
      // marca 'cancelada'. A chave fica guardada (auditável/reversível).
      if (m.cStat === '650') {
        await supabase.from('nfe_recebidas').update({ status: 'cancelada' }).eq('id', n.id)
        canceladas++; continue
      }
      const completa = await fetchNfeCompleta(n.chave_acesso)
      const itensNfe: any[] = completa?.requisicao_nota_fiscal?.itens || []
      if (!itensNfe.length) { semXml++; continue }   // XML da SEFAZ ainda não disponível

      // cache por tenant (evita query por nota)
      if (!lojasCache[n.tenant_id]) lojasCache[n.tenant_id] = (await supabase.from('lojas').select('id,cnpj').eq('tenant_id', n.tenant_id)).data || []
      if (!vincCache[n.tenant_id]) vincCache[n.tenant_id] = await todosVinculos(n.tenant_id, 'id,codigo_fornecedor,fornecedor_id')
      if (!fornCache[n.tenant_id]) fornCache[n.tenant_id] = (await supabase.from('fornecedores').select('id,cnpj').eq('tenant_id', n.tenant_id)).data || []
      // fornecedor da nota pelo CNPJ do emitente (posições 6-20 da chave) — auto-vincula só se for DELE
      const _cnpjEmit = String(n.chave_acesso||'').substring(6,20)
      const _fornNotaId = fornCache[n.tenant_id].find((f:any)=>String(f.cnpj||'').replace(/\D/g,'')===_cnpjEmit)?.id || null

      // descobre loja (se ainda null) pelo CNPJ do destinatário + vencimento
      const upd: any = {}
      if (!n.loja_id) {
        const raw = JSON.stringify(completa)
        const l = lojasCache[n.tenant_id].find((x: any) => { const c = String(x.cnpj || '').replace(/\D/g, ''); return c.length === 14 && raw.includes(c) })
        if (l) upd.loja_id = l.id
      }
      const venc = extrairVencimento(completa)
      if (venc.data_vencimento) { upd.data_vencimento = venc.data_vencimento; upd.valor_titulo = venc.valor_titulo }
      if (Object.keys(upd).length) await supabase.from('nfe_recebidas').update(upd).eq('id', n.id)

      // ⚠️ IDEMPOTENTE (CORREÇÃO 2026-07-12): apaga os itens antigos da nota ANTES de regravar.
      // Sem isto, cada reprocessamento (nota que volta pra 'em_transito' por estorno/re-processo)
      // RE-INSERIA os itens e DUPLICAVA (2x/3x/5x = nº de reprocessamentos). O índice único
      // sozinho não barrou. Agora sempre reconstrói do zero → 1 cópia só, não importa quantas
      // vezes rode. (Nota em 'em_transito' ainda não tem vínculo manual, então apagar é seguro.)
      await supabase.from('nfe_itens').delete().eq('nfe_id', n.id)

      // grava itens (mesma lógica do fluxo normal)
      const batch = itensNfe.map((item: any, i: number) => {
        const codigo = String(item.codigo_produto || '')
        const vinc = _fornNotaId ? vincCache[n.tenant_id].find((v: any) => v.codigo_fornecedor === codigo && v.fornecedor_id === _fornNotaId) : null
        const linha = Number(item.numero_item) || (i + 1)   // nº da linha do XML (fallback = posição)
        return {
          nfe_id: n.id, tenant_id: n.tenant_id,
          n_item: linha,                                     // trava de banco: índice único (nfe_id,n_item) barra a 2ª cópia
          descricao_nfe: String(item.descricao || '').toUpperCase(),
          codigo_item_fornecedor: codigo,
          quantidade: parseFloat(item.quantidade_comercial || '0'),
          unidade_nfe: String(item.unidade_comercial || 'UN').toUpperCase(),
          valor_unitario: parseFloat(item.valor_unitario_comercial || '0'),
          valor_total: valTotalItem(item),
          vinculacao_id: vinc?.id || null,
          ...camposR1Focus(item),   // R1
        }
      })
      const { error: itensErr } = await supabase.from('nfe_itens').insert(batch)
      if (itensErr && itensErr.code === '23505') {
        await supabase.from('nfe_recebidas').update({ status: 'aguard_vinculacao' }).eq('id', n.id)
        completadas++; continue
      }
      if (itensErr) { console.error('reprocessar itens erro:', JSON.stringify(itensErr)); erros++; continue }
      const semVinc = batch.filter((i: any) => !i.vinculacao_id).length
      await supabase.from('nfe_recebidas').update({ status: semVinc === 0 ? 'pronta' : 'aguard_vinculacao' }).eq('id', n.id)
      completadas++
    } catch (e) { console.error('reprocessar nota erro:', (e as Error).message); erros++ }
  }

  let rq = supabase.from('nfe_recebidas').select('id', { count: 'exact', head: true }).eq('status', 'em_transito')
  if (tenant && _uuid.test(tenant)) rq = rq.eq('tenant_id', tenant)
  const { count: restantes } = await rq
  console.log('Reprocessar:', { processadas, completadas, canceladas, semXml, erros, restantes })
  return json({ ok: true, processadas, completadas, canceladas, semXml, erros, restantes })
}

// ── PULL: busca no Focus as notas recebidas de cada filial e importa as que faltam no banco ──
// Diagnóstico embutido: devolve amostra da resposta do Focus (lista e completa) pra ajustar se preciso.
async function rodarPullFocus(tenant: string, lojaFiltro?: string) {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })
  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!_uuid.test(tenant)) return json({ error: 'pull: informe "tenant" (uuid) no corpo' }, 400)

  const { data: lojas } = await supabase.from('lojas').select('id,nome,cnpj').eq('tenant_id', tenant)
  const lojasCnpj = (lojas || [])
    .map((l: any) => ({ id: l.id, nome: l.nome, cnpj: String(l.cnpj || '').replace(/\D/g, '') }))
    .filter((l: any) => l.cnpj.length === 14)
  if (!lojasCnpj.length) return json({ error: 'pull: nenhuma loja com CNPJ cadastrado' }, 400)

  // filtro opcional de loja (body.loja): puxa UMA loja por vez p/ não estourar o tempo da plataforma
  const lojasAlvo = lojaFiltro
    ? lojasCnpj.filter((l: any) => String(l.nome || '').toLowerCase().includes(lojaFiltro.toLowerCase()))
    : lojasCnpj
  if (!lojasAlvo.length) return json({ error: `pull: nenhuma loja bateu com "${lojaFiltro}"` }, 400)

  // pré-carrega as chaves já existentes do tenant (evita 1 query por nota — o gargalo que estourava o tempo)
  const jaExistem = new Set<string>()
  for (let off = 0; off < 100000; off += 1000) {
    const { data: chs } = await supabase.from('nfe_recebidas').select('chave_acesso').eq('tenant_id', tenant).range(off, off + 999)
    if (!chs || !chs.length) break
    for (const r of chs) jaExistem.add((r as any).chave_acesso)
    if (chs.length < 1000) break
  }

  const inicio = Date.now()
  const diag: any[] = []
  let amostraLista: any = null, amostraCompleta: any = null
  let encontradas = 0, novas = 0, importadas = 0, erros = 0
  let primeiroErro: string | null = null   // 1ª mensagem de erro real (diagnóstico)

  for (const loja of lojasAlvo) {
    if (Date.now() - inicio > 120000) { diag.push({ loja: loja.nome, status: 'pulado-tempo' }); continue }
    try {
    // PAGINAÇÃO: o Focus retorna no máx 100 notas por página; pra pegar as próximas
    // passa-se ?versao=<X-Max-Version> (header) até cobrir o X-Total-Count.
    let versao = '', totalFocus = 0, paginas = 0, noFocusLoja = 0, guard = 0
    paginar: while (guard < 100) {
      guard++
      if (Date.now() - inicio > 118000) { diag.push({ loja: loja.nome, status: 'parou-tempo', paginas }); break }
      let res: Response
      try {
        res = await fetch(`${FOCUS_URL}/v2/nfes_recebidas?cnpj=${loja.cnpj}${versao ? `&versao=${versao}` : ''}`, { headers: { 'Authorization': FOCUS_AUTH } })
      } catch (e) { diag.push({ loja: loja.nome, fetchErro: String(e) }); break }
      const txt = await res.text()
      if (!amostraLista) amostraLista = { loja: loja.nome, http: res.status, body: txt.substring(0, 700) }
      if (!res.ok) { diag.push({ loja: loja.nome, http: res.status }); break }
      let lista: any
      try { lista = JSON.parse(txt) } catch { diag.push({ loja: loja.nome, jsonErro: true }); break }
      const arr = Array.isArray(lista) ? lista : (lista?.nfes || lista?.notas || lista?.data || lista?.documentos || [])
      if (!Array.isArray(arr) || arr.length === 0) break
      paginas++; noFocusLoja += arr.length
      const tc = parseInt(res.headers.get('x-total-count') || '0'); if (tc) totalFocus = tc

      for (const it of arr) {
        if (Date.now() - inicio > 118000) break paginar
        const chave = String(it.chave_nfe || it.chave || it.chave_acesso || it.chave_acesso_nfe || '')
        if (chave.length !== 44) continue
        encontradas++
        if (jaExistem.has(chave)) continue
        novas++
        try {
          // RÁPIDO: grava só o CABEÇALHO (acha a loja pelo cnpj_destinatario que já vem na lista —
          // sem baixar a nota completa). Os ITENS ficam pro REPROCESSAR (cron) completar depois.
          // Assim o pull não estoura o tempo em tenants com muitas lojas (ex.: Sushi PN, 8 lojas).
          const cnpjDest = String(it.cnpj_destinatario || '').replace(/\D/g, '')
          const lojaMatch = lojasCnpj.find((l: any) => l.cnpj === cnpjDest)
          const numero = chave.substring(25, 34).replace(/^0+/, '') || '0'
          const serie  = chave.substring(22, 25)
          const cnpjEmit = chave.substring(6, 20)
          const { error: insErr } = await supabase.from('nfe_recebidas').insert({
            tenant_id: tenant, loja_id: lojaMatch?.id || null, numero, serie, chave_acesso: chave,
            cnpj_emitente: cnpjEmit, nome_emitente: String(it.nome_emitente || ''),
            data_emissao: it.data_emissao || new Date().toISOString(),
            valor_total: parseFloat(it.valor_total || '0'),
            status: 'em_transito', fonte: 'pull',
          })
          if (insErr) { if (insErr.code === '23505') continue; erros++; if (!primeiroErro) primeiroErro = 'INSERT nfe_recebidas: ' + (insErr.message || insErr.code || JSON.stringify(insErr)); continue }
          jaExistem.add(chave)
          importadas++
        } catch (e) { erros++; if (!primeiroErro) primeiroErro = 'EXCEPTION item: ' + (e as Error).message; console.error('pull item erro:', (e as Error).message) }
      }

      // próxima página: usa X-Max-Version (ou o maior "versao" do lote como fallback)
      const hdrMax = res.headers.get('x-max-version')
      const arrMax = arr.reduce((m: number, n: any) => Math.max(m, +n.versao || 0), 0)
      const nextV = (hdrMax && hdrMax !== '0') ? hdrMax : (arrMax > 0 ? String(arrMax) : '')
      if (!nextV || nextV === versao) break            // sem avanço → fim
      versao = nextV
      if (arr.length < 100) break                      // lote incompleto = última página
      if (totalFocus && noFocusLoja >= totalFocus) break
    }
    diag.push({ loja: loja.nome, noFocus: noFocusLoja, totalFocus, paginas })
    } catch (e) { diag.push({ loja: loja.nome, crash: (e as Error).message }); if (!primeiroErro) primeiroErro = 'LOJA ' + loja.nome + ': ' + (e as Error).message }
  }

  console.log('Pull:', { encontradas, novas, importadas, erros, primeiroErro })
  return json({ ok: true, encontradas, novas, importadas, erros, primeiroErro, amostraLista, amostraCompleta, diag })
}

// ── VERIFICAR SITUAÇÃO: consulta a situação real (autorizada/cancelada/denegada) das notas presas ──
// { "verificar_situacao": true, "tenant": "<uuid>" } — marca as canceladas/denegadas p/ saírem da lista de presas.
async function rodarVerificarSituacao(tenant: string) {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })
  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!_uuid.test(tenant)) return json({ error: 'verificar_situacao: informe "tenant" (uuid)' }, 400)

  const { data: notas } = await supabase.from('nfe_recebidas')
    .select('id,chave_acesso').eq('tenant_id', tenant).eq('status', 'em_transito').limit(300)

  const inicio = Date.now()
  let verificadas = 0, canceladas = 0, denegadas = 0, autorizadas = 0, indefinidas = 0, erros = 0
  const contagem: Record<string, number> = {}   // diagnóstico: conta cada "situacao" encontrada
  let amostraResposta: any = null
  for (const n of notas || []) {
    if (Date.now() - inicio > 45000) break
    verificadas++
    try {
      const res = await fetch(`${FOCUS_URL}/v2/nfes_recebidas/${n.chave_acesso}.json`, { headers: { 'Authorization': FOCUS_AUTH } })
      const data = await res.json().catch(() => null)
      if (!amostraResposta && data) amostraResposta = JSON.stringify(data).substring(0, 600)
      const sit = String(data?.situacao || data?.status || data?.requisicao_nota_fiscal?.situacao || '').toLowerCase()
      contagem[sit || '(sem situacao)'] = (contagem[sit || '(sem situacao)'] || 0) + 1
      if (sit.includes('cancel')) { await supabase.from('nfe_recebidas').update({ status: 'cancelada' }).eq('id', n.id); canceladas++ }
      else if (sit.includes('deneg')) { await supabase.from('nfe_recebidas').update({ status: 'recusada' }).eq('id', n.id); denegadas++ }
      else if (sit.includes('autoriz')) { autorizadas++ }
      else { indefinidas++ }
    } catch (e) { erros++; console.error('verificar_situacao erro:', (e as Error).message) }
  }
  const { count: restantes } = await supabase.from('nfe_recebidas')
    .select('id', { count: 'exact', head: true }).eq('tenant_id', tenant).eq('status', 'em_transito')
  console.log('VerificarSituacao:', { verificadas, canceladas, denegadas, autorizadas, indefinidas, erros, restantes })
  return json({ ok: true, verificadas, canceladas, denegadas, autorizadas, indefinidas, erros, restantes, contagem, amostraResposta })
}

// ── SITUAÇÃO NA SEFAZ das notas NÃO processadas (17/12/2026 · fase 1 = SÓ AVISO) ──
// { "verificar_sefaz_abertas": true, "tenant"?: "<uuid>", "ids"?: ["<uuid>", ...] }
// Consulta no Focus a situação das notas que já têm XML mas ainda não foram processadas
// (pronta / aguard_vinculacao / com_erro / aguard_recebimento) e grava SÓ sefaz_situacao +
// sefaz_verificado_em. NUNCA muda status, itens, estoque ou custo. Sem tenant = todos.
// Prioriza as nunca conferidas / conferidas há mais tempo; não reconsulta as já canceladas.
// 17/12 ajuste: Focus aceita ~100 consultas/rodada → máx. 90 por chamada; pula conferidas < 20 h
// (salvo lista de ids); inclui 'Pendente SEFAZ' (em_transito/pendente) parada há mais de 24 h.
async function rodarVerificarSefazAbertas(tenant: string | undefined, ids: string[] | undefined) {
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })
  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (tenant && !_uuid.test(tenant)) return json({ error: 'verificar_sefaz_abertas: "tenant" inválido' }, 400)
  const listaIds = Array.isArray(ids) ? ids.filter((x) => _uuid.test(String(x))).slice(0, 300) : []

  const MAX_CONSULTAS = 90
  const corte24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const corte20h = Date.now() - 20 * 3600 * 1000
  let q = supabase.from('nfe_recebidas')
    .select('id,tenant_id,numero,chave_acesso,sefaz_situacao,sefaz_verificado_em')
    .or(`status.in.(pronta,aguard_vinculacao,com_erro,aguard_recebimento),and(status.in.(em_transito,pendente),created_at.lt.${corte24h})`)
    .is('excluida_em', null)
    .not('chave_acesso', 'is', null)
    .order('sefaz_verificado_em', { ascending: true, nullsFirst: true })
    .limit(1000)
  if (tenant) q = q.eq('tenant_id', tenant)
  if (listaIds.length) q = q.in('id', listaIds)
  const { data: notas, error } = await q
  if (error) return json({ error: 'leitura: ' + error.message }, 500)

  const inicio = Date.now()
  let verificadas = 0, canceladas = 0, denegadas = 0, autorizadas = 0, indefinidas = 0, erros = 0, puladas = 0
  const canceladasLista: string[] = []
  for (const n of notas || []) {
    if (Date.now() - inicio > 45000) break
    const chave = String(n.chave_acesso || '').replace(/\D/g, '')
    if (chave.length !== 44 || String(n.sefaz_situacao || '').toLowerCase().includes('cancel')) { puladas++; continue }
    if (!listaIds.length && n.sefaz_verificado_em && new Date(n.sefaz_verificado_em).getTime() > corte20h) { puladas++; continue }
    if (verificadas >= MAX_CONSULTAS) break
    verificadas++
    try {
      const res = await fetch(`${FOCUS_URL}/v2/nfes_recebidas/${chave}.json`, { headers: { 'Authorization': FOCUS_AUTH } })
      const data = await res.json().catch(() => null)
      const sit = String(data?.situacao || data?.status || data?.requisicao_nota_fiscal?.situacao || '').toLowerCase().trim()
      if (!res.ok || !sit) { indefinidas++; continue }   // sem resposta clara: não grava nada
      await supabase.from('nfe_recebidas')
        .update({ sefaz_situacao: sit.substring(0, 40), sefaz_verificado_em: new Date().toISOString() })
        .eq('id', n.id)
      if (sit.includes('cancel')) { canceladas++; canceladasLista.push(String(n.numero || n.id)) }
      else if (sit.includes('deneg')) denegadas++
      else if (sit.includes('autoriz')) autorizadas++
      else indefinidas++
    } catch (e) { erros++; console.error('verificar_sefaz_abertas erro:', (e as Error).message) }
  }
  const total = (notas || []).length
  console.log('VerificarSefazAbertas:', { total, verificadas, canceladas, denegadas, autorizadas, indefinidas, erros, puladas })
  return json({ ok: true, total, verificadas, canceladas, denegadas, autorizadas, indefinidas, erros, puladas,
    restantes: Math.max(0, total - verificadas - puladas), canceladasLista })
}

Deno.serve(async (req) => {
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey', 'Access-Control-Allow-Methods': 'POST, OPTIONS' }
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return new Response('OK', { status: 200, headers: CORS })

  // Multi-empresa: o tenant vem na URL (?tenant=uuid). Sem param = Mori (compat. com o webhook atual).
  const _uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const _params = new URL(req.url).searchParams
  const _tParam = _params.get('tenant') || ''
  const TENANT_ID = _uuid.test(_tParam) ? _tParam : MORI_TENANT_ID
  // loja vem na URL (?loja=uuid) — multi-CNPJ: cada filial manda a nota já amarrada na loja dela
  const _lParam = _params.get('loja') || ''
  const LOJA_ID = _uuid.test(_lParam) ? _lParam : null
  console.log('Webhook para tenant:', TENANT_ID, '| loja:', LOJA_ID)

  try {
    const body = await req.json()
    console.log('Webhook recebido:', JSON.stringify(body).substring(0, 500))

    // Modos administrativos (mexem em massa no Focus/banco de um ou de TODOS os tenants):
    // exigem o segredo compartilhado. Sem WEBHOOK_SECRET configurado, secretOk() é true (compat).
    // REPROCESSAR é idempotente e NÃO expõe dado (só completa/cancela notas presas e devolve
    // contadores) — era público na origem (smart-action). Fica FORA do gate de segredo pra o
    // cron (jobid 19) funcionar mesmo que o WEBHOOK_SECRET não bata com o segredo que ele manda.
    const _adminMode = body.backfill === true || body.pull === true
      || body.backfill_venc === true || body.amostra === true
      || body.verificar_situacao === true
      || body.verificar_sefaz_abertas === true
    if (_adminMode && !secretOk(req, body)) {
      return new Response(JSON.stringify({ error: 'não autorizado (segredo inválido)' }), {
        status: 401, headers: { 'Content-Type': 'application/json', ...CORS },
      })
    }

    // Modo SITUAÇÃO NA SEFAZ das notas abertas (só aviso — grava sefaz_situacao, nunca o status)
    if (body.verificar_sefaz_abertas === true) {
      return await rodarVerificarSefazAbertas(body.tenant, body.ids)
    }

    // Modo BACKFILL (manual): { "backfill": true, "tenant": "<uuid>" } → carimba loja nas notas antigas
    if (body.backfill === true) {
      return await rodarBackfillLoja(body.tenant || TENANT_ID)
    }

    // Modo PULL (manual): { "pull": true, "tenant": "<uuid>", "loja": "<nome parcial>" }
    // busca no Focus e importa as notas que faltam. body.loja (opcional) puxa UMA loja por vez.
    if (body.pull === true) {
      return await rodarPullFocus(body.tenant || TENANT_ID, body.loja)
    }

    // Modo BACKFILL VENCIMENTO (manual): { "backfill_venc": true, "tenant": "<uuid>" } → preenche data de vencimento das notas antigas
    if (body.backfill_venc === true) {
      return await rodarBackfillVenc(body.tenant || TENANT_ID)
    }

    // Modo REPROCESSAR: { "reprocessar": true } → completa notas presas em 'em_transito' (substitui o cron/smart-action).
    // tenant é OPCIONAL aqui (sem tenant = todos os tenants); o cron chama assim, sem chave.
    if (body.reprocessar === true) {
      return await rodarReprocessar(body.tenant)
    }

    // Modo VERIFICAR SITUAÇÃO: { "verificar_situacao": true, "tenant": "<uuid>" }
    // consulta a situação real das em_transito no Focus e marca canceladas/denegadas.
    if (body.verificar_situacao === true) {
      return await rodarVerificarSituacao(body.tenant || TENANT_ID)
    }

    // Modo AMOSTRA (diagnóstico): { "amostra": true, "tenant": "<uuid>" } → devolve UMA nota completa do Focus
    // (pra descobrir onde estão os campos, ex: data de vencimento / duplicatas)
    if (body.amostra === true) {
      const _t = body.tenant || TENANT_ID
      const { data: _ns } = await supabase.from('nfe_recebidas')
        .select('chave_acesso').eq('tenant_id', _t).order('created_at', { ascending: false }).limit(8)
      for (const _n of _ns || []) {
        const _c = await fetchNfeCompleta(_n.chave_acesso)
        if (_c) return new Response(JSON.stringify({ ok: true, chave: _n.chave_acesso, completa: _c }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ ok: false, msg: 'nenhuma nota completa disponível' }), { headers: { 'Content-Type': 'application/json' } })
    }

    // Modo COMPLETA: { "completa": true, "chave": "<44 dígitos>" } → devolve o JSON completo da nota
    // (requisicao_nota_fiscal + itens) p/ gerar o "DANFE padrão Aiko" com todos os campos.
    if (body.completa === true && body.chave) {
      const ch = String(body.chave).replace(/\D/g, '')
      // Só devolve a nota completa se o usuário logado for do tenant dono da chave (RLS).
      if (!(await tenantOwnsChave(req.headers.get('Authorization'), ch))) {
        return new Response(JSON.stringify({ ok: false, msg: 'não autorizado' }), { status: 401, headers: { 'Content-Type': 'application/json', ...CORS } })
      }
      const c = await fetchNfeCompleta(ch)
      if (c) return new Response(JSON.stringify({ ok: true, nota: c }), { headers: { 'Content-Type': 'application/json', ...CORS } })
      return new Response(JSON.stringify({ ok: false, msg: 'nota completa indisponível no Focus' }), { status: 200, headers: { 'Content-Type': 'application/json', ...CORS } })
    }

    // Modo DANFE: { "danfe": true, "chave": "<44 dígitos>" } → devolve a URL do PDF do DANFE.
    // O Focus responde 302 com a URL pré-assinada no header Location; repassamos pro navegador abrir/imprimir.
    if (body.danfe === true && body.chave) {
      const ch = String(body.chave).replace(/\D/g, '')
      // Mesma proteção do modo completa: exige token de login do tenant dono da chave.
      if (!(await tenantOwnsChave(req.headers.get('Authorization'), ch))) {
        return new Response(JSON.stringify({ ok: false, msg: 'não autorizado' }), { status: 401, headers: { 'Content-Type': 'application/json', ...CORS } })
      }
      try {
        const res = await fetch(`${FOCUS_URL}/v2/nfes_recebidas/${ch}.pdf`, {
          method: 'GET', headers: { 'Authorization': FOCUS_AUTH }, redirect: 'manual',
        })
        const loc = res.headers.get('location')
        if (loc) return new Response(JSON.stringify({ ok: true, url: loc }), { headers: { 'Content-Type': 'application/json', ...CORS } })
        return new Response(JSON.stringify({ ok: false, status: res.status, msg: 'DANFE indisponível (sem Location)' }), { status: 200, headers: { 'Content-Type': 'application/json', ...CORS } })
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, msg: String(e) }), { status: 500, headers: { 'Content-Type': 'application/json', ...CORS } })
      }
    }

    // Ingestão (o Focus chama esta rota). NÃO exige segredo: o Focus não permite editar
    // a URL do webhook (não dá pra ele mandar ?secret=), e o payload é dele. O secret
    // protege só os modos admin (pull/backfill/reprocessar) e o cron, que nós controlamos.
    // Risco residual da ingestão aberta: injeção de "nota fantasma" (sem item, inofensiva) —
    // o vazamento de dados (completa/danfe) já está fechado pelo token de login + RLS.

    const cnpjEmitente = (body.documento_emitente || '').replace(/\D/g, '')
    const nomeEmitente = body.nome_emitente || ''
    const chaveAcesso  = String(body.chave_nfe || '').replace(/\D/g, '')   // só dígitos: anti-forjação de path/SSRF contra o Focus (manifesto/completa usam a chave na URL)
    const valorTotal   = parseFloat(body.valor_total || '0')
    const dataEmissao  = body.data_emissao || new Date().toISOString()

    // Extrai número e série da chave (posições 25-34 = número, 22-24 = série)
    const numero = chaveAcesso.length === 44 ? chaveAcesso.substring(25, 34).replace(/^0+/, '') : '0'
    const serie  = chaveAcesso.length === 44 ? chaveAcesso.substring(22, 25) : '1'

    if (!chaveAcesso) {
      return new Response(JSON.stringify({ error: 'chave_nfe ausente' }), { status: 400 })
    }

    // ── Cabeçalho da NF-e: cria se for novo, ou reaproveita se já existe ──
    // O webhook pode disparar mais de uma vez para a mesma chave (resumo e, depois,
    // quando o XML completo fica pronto). Por isso NÃO ignoramos duplicata: buscamos
    // a nota existente e seguimos para tentar gravar os itens.
    let nfe: { id: string } | null = null

    const { data: nfeNova, error: nfeErr } = await supabase
      .from('nfe_recebidas')
      .insert({
        tenant_id:     TENANT_ID,
        loja_id:       LOJA_ID,
        numero,
        serie,
        chave_acesso:  chaveAcesso,
        cnpj_emitente: cnpjEmitente,
        nome_emitente: nomeEmitente,
        data_emissao:  dataEmissao,
        valor_total:   valorTotal,
        status:        'em_transito',
        fonte:         'webhook',
      })
      .select('id')
      .single()

    if (nfeErr) {
      if (nfeErr.code === '23505') {
        // Já existe: recupera o id para processar os itens neste disparo
        const { data: existente } = await supabase
          .from('nfe_recebidas')
          .select('id')
          .eq('chave_acesso', chaveAcesso)
          .single()
        nfe = existente
        console.log('NF-e já existia, reprocessando itens. id:', nfe?.id)
      } else {
        throw nfeErr
      }
    } else {
      nfe = nfeNova
      console.log('NF-e salva, id:', nfe.id)
    }

    if (!nfe) throw new Error('Não foi possível obter o id da NF-e')

    // ── Se os itens já foram gravados antes, não duplica ──
    const { count: itensExistentes } = await supabase
      .from('nfe_itens')
      .select('id', { count: 'exact', head: true })
      .eq('nfe_id', nfe.id)

    if (itensExistentes && itensExistentes > 0) {
      console.log('Itens já gravados anteriormente, nada a fazer.')
      return new Response(JSON.stringify({ ok: true, nfe_id: nfe.id, msg: 'itens ja existem' }), {
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // ── 1) Manifesta ciência (libera o XML completo na SEFAZ) ──
    await manifestarCiencia(chaveAcesso)

    // ── 2) Busca a NF-e completa com itens ──
    const nfeCompleta = await fetchNfeCompleta(chaveAcesso)

    // ── 2b) Descobre a LOJA pelo CNPJ do destinatário (a filial que recebeu a nota) ──
    // Robusto: em vez de depender do nome do campo do Focus, casa o CNPJ de cada loja
    // do tenant dentro do JSON da nota. O CNPJ do emitente é do fornecedor (não bate com
    // nenhuma loja), então só o destinatário (a filial) casa. Só roda se ainda não veio
    // loja pela URL (?loja=) e se o XML completo já chegou.
    let lojaFinal = LOJA_ID
    if (!lojaFinal && nfeCompleta) {
      try {
        const { data: lojasTenant } = await supabase
          .from('lojas')
          .select('id,cnpj')
          .eq('tenant_id', TENANT_ID)
        const rawJson = JSON.stringify(nfeCompleta)
        for (const l of lojasTenant || []) {
          const cnpjDigits = String(l.cnpj || '').replace(/\D/g, '')
          if (cnpjDigits.length === 14 && rawJson.includes(cnpjDigits)) { lojaFinal = l.id; break }
        }
        if (lojaFinal) {
          await supabase.from('nfe_recebidas').update({ loja_id: lojaFinal }).eq('id', nfe.id)
          console.log('Loja descoberta pelo CNPJ do destinatário:', lojaFinal)
        } else {
          console.log('Nenhuma loja casou pelo CNPJ do destinatário (verificar cadastro de CNPJ das lojas).')
        }
      } catch (e) {
        console.error('Erro ao descobrir loja pelo destinatário:', (e as Error).message)
      }
    }

    // ── 2c) Data de vencimento + valor do título (duplicatas da nota) ──
    if (nfeCompleta) {
      const venc = extrairVencimento(nfeCompleta)
      if (venc.data_vencimento) {
        await supabase.from('nfe_recebidas')
          .update({ data_vencimento: venc.data_vencimento, valor_titulo: venc.valor_titulo })
          .eq('id', nfe.id)
        console.log('Vencimento gravado:', venc.data_vencimento, '| valor titulo:', venc.valor_titulo)
      }
    }

    // ── 3) Itens ficam em requisicao_nota_fiscal.itens ──
    const itensNfe = nfeCompleta?.requisicao_nota_fiscal?.itens || []
    console.log('Itens encontrados:', itensNfe.length)

    if (itensNfe.length > 0) {
      // ⚠️ IDEMPOTENTE (CORREÇÃO 2026-07-12): mesmo o check acima já barrando, apaga qualquer
      // resíduo antes de gravar (proteção extra contra corrida entre 2 disparos do webhook que
      // passem o check de itensExistentes ao mesmo tempo, sem o índice único a barrar).
      await supabase.from('nfe_itens').delete().eq('nfe_id', nfe.id)

      const vincExist = await todosVinculos(TENANT_ID, 'id,codigo_fornecedor,insumo_id,qtd_por_embalagem,fornecedor_id')

      // Fornecedor da nota pelo CNPJ do emitente. SÓ auto-vincula se o vínculo for DESSE fornecedor:
      // casar só pelo código amarra errado (códigos genéricos 2000000000xxx colidem entre fornecedores).
      const cnpjEmitDigits = (cnpjEmitente || '').replace(/\D/g, '')
      let fornNotaId: string | null = null
      if (cnpjEmitDigits) {
        const { data: fdata } = await supabase.from('fornecedores').select('id,cnpj').eq('tenant_id', TENANT_ID)
        fornNotaId = (fdata || []).find((f: any) => String(f.cnpj || '').replace(/\D/g, '') === cnpjEmitDigits)?.id || null
      }

      const itensBatch = itensNfe.map((item: any, i: number) => {
        const codigo = String(item.codigo_produto || '')
        const vinc   = fornNotaId ? vincExist?.find((v: any) => v.codigo_fornecedor === codigo && v.fornecedor_id === fornNotaId) : null
        const linha  = Number(item.numero_item) || (i + 1)   // nº da linha do XML (fallback = posição)
        return {
          nfe_id:                 nfe!.id,
          tenant_id:              TENANT_ID,
          n_item:                 linha,   // trava de banco: índice único (nfe_id,n_item) barra a 2ª cópia (mesmo em corrida de 2 disparos)
          descricao_nfe:          String(item.descricao || '').toUpperCase(),
          codigo_item_fornecedor: codigo,
          quantidade:             parseFloat(item.quantidade_comercial || '0'),
          unidade_nfe:            String(item.unidade_comercial || 'UN').toUpperCase(),
          valor_unitario:         parseFloat(item.valor_unitario_comercial || '0'),
          valor_total:            valTotalItem(item),
          vinculacao_id:          vinc?.id || null,
          ...camposR1Focus(item),   // R1
        }
      })

      // Grava os itens. 23505 = índice único ux_nfe_itens_dedup bloqueou duplicata
      // (outra execução já gravou) → NÃO é erro; segue para a reconciliação abaixo.
      const { error: itensErr } = await supabase.from('nfe_itens').insert(itensBatch)
      if (itensErr && itensErr.code !== '23505') {
        console.error('ERRO ao inserir nfe_itens:', JSON.stringify(itensErr))
        console.error('Item de exemplo que tentou inserir:', JSON.stringify(itensBatch[0]))
        // Marca como erro de verdade (não finge que vinculou) para não perder o rastro
        await supabase.from('nfe_recebidas').update({ status: 'com_erro' }).eq('id', nfe.id)
        return new Response(JSON.stringify({ ok: false, erro: 'falha ao gravar itens', detalhe: itensErr.message || itensErr }), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        })
      }
    } else {
      // XML completo ainda não disponível (só o resumo). O Focus dispara o webhook de novo quando ficar pronto.
      console.log('Itens ainda indisponíveis (resumo). Aguardando próximo disparo do webhook.')
    }

    // ── Reconcilia o status com a quantidade REAL de itens gravados ──
    // Blinda contra o estado quebrado "aguardando vínculo / com erro" SEM nenhum item:
    // sem item persistido = ainda esperando o XML (em_transito), nunca vermelho. Vale para
    // qualquer caminho (inserção ok, duplicata bloqueada, ou resumo sem itens).
    const { count: itensReais } = await supabase
      .from('nfe_itens').select('id', { count: 'exact', head: true }).eq('nfe_id', nfe.id)
    let statusFinal = 'em_transito'
    if (itensReais && itensReais > 0) {
      const { data: itensDb } = await supabase.from('nfe_itens').select('vinculacao_id').eq('nfe_id', nfe.id)
      const semVinc = (itensDb || []).filter((i: any) => !i.vinculacao_id).length
      statusFinal = semVinc === 0 ? 'pronta' : 'aguard_vinculacao'
    }
    await supabase.from('nfe_recebidas').update({ status: statusFinal }).eq('id', nfe.id)
    console.log('Status reconciliado:', statusFinal, '| itens reais:', itensReais)

    return new Response(JSON.stringify({ ok: true, nfe_id: nfe.id }), {
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('Webhook error:', (error as Error).message)
    return new Response(JSON.stringify({ error: (error as Error).message }), { status: 500 })
  }
})
