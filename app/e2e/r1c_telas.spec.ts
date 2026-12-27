import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// R1c (duplicidade manual × NF-e) — FLUXOS DE TELA no tenant de TESTES (0001, o único em modo ativo).
// ⚠ GRAVA no tenant de Testes (insumos "Teste R1c Tela …", entradas e registros de conferência — estes
// são só-anexar e ficam). Por isso só roda com R1C_E2E=1. Usuário: o robô de testes, SEM a permissão
// "liberar entrada com suspeita de duplicidade" (fluxos de quem não pode decidir).

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const MARCA = 'TESTE_R1C_TELA'
const rodar = process.env.R1C_E2E === '1' && process.env.R1C_E2E_PERM !== '1'
const rodarPerm = process.env.R1C_E2E === '1' && process.env.R1C_E2E_PERM === '1'
const chave44 = () => Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('')
const sufixo = new Date().toISOString().slice(5, 19).replace(/\D/g, '')

let sb: SupabaseClient
let loja: { id: string; nome: string }
let catModelo: string | null = null

async function novoInsumo(nome: string) {
  const { data, error } = await sb.from('insumos').insert({ tenant_id: T, nome, unidade_medida: 'kg', unidade_compra: 'kg', ativo: true, rendimento_pct: 100, preco_compra: 0, categoria: catModelo }).select('id').single()
  if (error) throw new Error('criar insumo: ' + error.message)
  return data.id as string
}
const registrar = (p: Record<string, unknown>) => sb.rpc('registrar_entrada_estoque', { p_entrada: { tenant_id: T, loja_id: loja.id, observacao: MARCA, atualizar_vinculo: false, ...p } })
const nEntradas = async (ins: string) => (await sb.from('entradas_estoque').select('id', { count: 'exact', head: true }).eq('insumo_id', ins)).count
const confs = async (ins: string) => ((await sb.from('r1c_conferencias').select('evento,codigo,nfe_id,justificativa').eq('insumo_id', ins)).data || []) as { evento: string; codigo?: string; nfe_id?: string }[]

async function escolherLoja(page: Page) {
  await page.locator('.tb2-unit').click()
  await page.locator('.tb2-unit-pop li').filter({ hasText: loja.nome }).first().click()
}

test.describe('R1c — telas (tenant de Testes, usuário sem a permissão de liberar)', () => {
  test.skip(!rodar || !temCredenciais || !URL || !KEY, 'rode com R1C_E2E=1 (grava no tenant de Testes)')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data: ls } = await sb.from('lojas').select('id,nome').order('nome')
    loja = (ls || [])[0] as { id: string; nome: string }
    const { data: c } = await sb.from('insumos').select('categoria').not('categoria', 'is', null).limit(1)
    catModelo = (c?.[0]?.categoria as string) || null
    const { data: perm } = await sb.rpc('tem_permissao_especial', { p_permissao: 'liberar_suspeita_duplicidade', p_loja: loja.id })
    expect(perm, 'o robô NÃO pode ter a permissão de liberar neste teste').toBeFalsy()
  })

  test('Entrada Manual: suspeita → RECUSADA (dados preservados) → enviar para conferência → RETIDA → pendência sem permissão', async ({ page }) => {
    const nome = `Teste R1c Tela ${sufixo} A`
    const ins = await novoInsumo(nome)
    // já existe uma NF-e deste item nesta loja (10 kg × R$ 5)
    const { data: r0, error: e0 } = await registrar({ insumo_id: ins, tipo: 'nfe', origem: 'nfe', quantidade: 10, custo_unitario: 5, chave_acesso: chave44(), criado_em: new Date(Date.now() - 2 * 864e5).toISOString() })
    expect(e0).toBeFalsy(); expect((r0 as any)?.entrada_id).toBeTruthy()

    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e)))
    await login(page)
    await abrirTela(page, 'Estoque', 'Entradas', 'Lançamentos')
    await escolherLoja(page)
    await page.getByRole('button', { name: 'Entrada manual' }).click()
    const modal = page.locator('.ent-modal')
    await modal.locator('.fg').filter({ hasText: 'Insumo *' }).locator('.ass-btn').click()
    await page.locator('.ass-q').fill(nome)
    await page.locator('.ass-opt').filter({ hasText: nome }).first().click()
    await modal.locator('.fg').filter({ hasText: 'Quantas embalagens' }).locator('input').fill('10')        // quantas embalagens (o 1º input é a data)
    await modal.locator('input[placeholder="0,00"]').fill('5')
    await modal.getByRole('button', { name: 'Salvar entrada' }).click()
    const conf = page.getByRole('button', { name: /Confirmar e gravar|Aprovar e gravar/ })
    if (await conf.isVisible({ timeout: 2500 }).catch(() => false)) await conf.click()

    // RECUSADA: motivo, próximo passo, lançamento parecido; janela continua aberta com os dados
    await expect(modal.getByText('Recusada — nada foi gravado')).toBeVisible({ timeout: 15000 })
    await expect(modal.getByText(/duplicidade/i).first()).toBeVisible()
    await expect(modal.getByText(/Lançamento\(s\) parecido\(s\)/)).toBeVisible()
    await expect(modal.getByText(/envie para conferência/).first()).toBeVisible()
    await expect(modal.locator('.ass-btn').filter({ hasText: nome })).toBeVisible()
    await expect(modal.locator('.fg').filter({ hasText: 'Quantas embalagens' }).locator('input')).toHaveValue(/10/)
    expect(await nEntradas(ins), 'recusa não grava').toBe(1)
    expect((await confs(ins)).filter((c) => c.evento === 'bloqueada' && c.codigo === 'R1C_SUSPEITA').length, 'recusa registrada').toBe(1)

    // sem motivo válido o botão não envia
    const enviar = modal.getByRole('button', { name: 'Enviar para conferência' })
    await expect(enviar).toBeDisabled()
    await modal.locator('textarea').fill('Compra avulsa no mercado, outra nota')
    await enviar.click()
    await expect(page.getByText(/RETIDA para conferência/)).toBeVisible({ timeout: 15000 })
    await expect(modal).toBeHidden()
    expect(await nEntradas(ins), 'retida não entra no estoque').toBe(1)
    expect((await confs(ins)).filter((c) => c.evento === 'retida').length).toBe(1)

    // pendência aparece; quem não tem a permissão vê "sem permissão" (não há botão de liberar)
    const btnPend = page.getByRole('button', { name: /Conferências pendentes \(\d+\)/ })
    await expect(btnPend).toBeVisible({ timeout: 70000 })
    await btnPend.click()
    const linha = page.locator('tr').filter({ hasText: nome }).filter({ hasText: 'sem permissão' })
    await expect(linha).toHaveCount(1)
    await expect(linha.getByText('sem permissão')).toBeVisible()
    await expect(linha.getByRole('button', { name: 'Liberar' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Fechar' }).click()
    expect(erros, 'erros de JS: ' + erros.join(' | ')).toEqual([])
  })

  test('Reenvio da mesma operação não duplica (gravada e recusada)', async () => {
    const insG = await novoInsumo(`Teste R1c Tela ${sufixo} B`)
    const k1 = crypto.randomUUID()
    const a = await registrar({ insumo_id: insG, tipo: 'manual', origem: 'manual', quantidade: 3, custo_unitario: 7, chave: k1 })
    const b = await registrar({ insumo_id: insG, tipo: 'manual', origem: 'manual', quantidade: 3, custo_unitario: 7, chave: k1 })
    expect((a.data as any)?.entrada_id).toBeTruthy()
    expect((b.data as any)?.duplicada).toBe(true)
    expect(await nEntradas(insG), 'reenvio gravado não duplica').toBe(1)

    const insR = await novoInsumo(`Teste R1c Tela ${sufixo} C`)
    await registrar({ insumo_id: insR, tipo: 'nfe', origem: 'nfe', quantidade: 4, custo_unitario: 2, chave_acesso: chave44() })
    const k2 = crypto.randomUUID()
    const c1 = await registrar({ insumo_id: insR, tipo: 'manual', origem: 'manual', quantidade: 4, custo_unitario: 2, chave: k2 })
    const c2 = await registrar({ insumo_id: insR, tipo: 'manual', origem: 'manual', quantidade: 4, custo_unitario: 2, chave: k2 })
    expect((c1.data as any)?.codigo).toBe('R1C_SUSPEITA')
    expect((c2.data as any)?.duplicada).toBe(true)
    expect((c2.data as any)?.resultado_original?.codigo, 'reenvio devolve a recusa original').toBe('R1C_SUSPEITA')
    expect(await nEntradas(insR)).toBe(1)
    expect((await confs(insR)).filter((c) => c.evento === 'bloqueada').length, 'reenvio não cria 2º registro').toBe(1)
  })

  test('Monitor: nota com item suspeito → nada entra, janela de decisão mostra motivo e "sem permissão"; falha no meio volta tudo', async ({ page }) => {
    const nome = `Teste R1c Tela ${sufixo} D`
    const ins = await novoInsumo(nome)
    // já existe ENTRADA MANUAL deste item (6 kg × R$ 9) → a nota com o mesmo item fica suspeita
    const m = await registrar({ insumo_id: ins, tipo: 'manual', origem: 'manual', quantidade: 6, custo_unitario: 9, criado_em: new Date(Date.now() - 864e5).toISOString() })
    expect((m.data as any)?.entrada_id).toBeTruthy()
    const { data: forn } = await sb.from('fornecedores').select('id,nome,cnpj').not('cnpj', 'is', null).limit(1)
    const f = forn![0] as { id: string; nome: string; cnpj: string }
    const cod = 'R1CT' + sufixo
    const { data: vinc, error: ev } = await sb.from('insumo_fornecedores').insert({ tenant_id: T, insumo_id: ins, fornecedor_id: f.id, codigo_fornecedor: cod, descricao_fornecedor: MARCA, qtd_por_embalagem: 1 }).select('id').single()
    if (ev) throw new Error('vínculo: ' + ev.message)
    const k = chave44(); const numero = '9' + sufixo.slice(-6)
    const { data: nota, error: en } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: loja.id, numero, serie: '1', chave_acesso: k, cnpj_emitente: f.cnpj, nome_emitente: f.nome, data_emissao: new Date().toISOString(), valor_total: 54, status: 'pronta', fonte: 'upload', recebida_em: new Date().toISOString() }).select('id').single()
    if (en) throw new Error('nota: ' + en.message)
    const { error: eit } = await sb.from('nfe_itens').insert({ tenant_id: T, nfe_id: nota.id, descricao_nfe: MARCA + ' item', codigo_item_fornecedor: cod, quantidade: 6, unidade_nfe: 'KG', valor_unitario: 9, valor_total: 54, vinculacao_id: vinc.id, n_item: 1 })
    if (eit) throw new Error('item: ' + eit.message)

    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e)))
    page.on('dialog', (d) => d.accept())
    await login(page)
    await abrirTela(page, 'Fiscal', 'Monitor NF-e')
    await escolherLoja(page)
    await page.getByPlaceholder('Nº da NF, valor ou fornecedor…').fill(numero)
    const linha = page.locator('tr').filter({ hasText: numero })
    await expect(linha).toBeVisible({ timeout: 20000 })
    await linha.locator('input.chk').check()
    await page.getByRole('button', { name: /Processar selecionadas/ }).click()

    const janela = page.getByText(new RegExp(`NF-e ${numero} — conferência de duplicidade`))
    await expect(janela).toBeVisible({ timeout: 30000 })
    await expect(page.getByText(/Nenhum item da nota entrou no estoque/)).toBeVisible()
    await expect(page.getByText(/Motivo:/).first()).toBeVisible()
    await expect(page.getByText(/Peça a quem tem a permissão/).first()).toBeVisible()
    await expect(page.getByText('É outra compra (entra no estoque)')).toHaveCount(0)        // sem permissão: não decide
    const bProc = page.getByRole('button', { name: 'Processar a nota com estas decisões' }); if (await bProc.count()) await expect(bProc).toBeDisabled()
    await page.getByRole('button', { name: 'Fechar sem processar' }).click()

    expect((await sb.from('entradas_estoque').select('id', { count: 'exact', head: true }).eq('chave_acesso', k)).count, 'nenhum item da nota entrou').toBe(0)
    expect((await sb.from('nfe_recebidas').select('status').eq('id', nota.id).single()).data?.status, 'nota continua pronta').toBe('pronta')
    expect((await confs(ins)).filter((c) => c.evento === 'bloqueada' && c.nfe_id === nota.id).length, 'recusa registrada com a nota').toBe(1)

    // falha na gravação do 2º item (quantidade 0): o 1º volta atrás, nada entra, erro registrado
    const ins2 = await novoInsumo(`Teste R1c Tela ${sufixo} E`)
    const k2 = chave44()
    const { data: nota2, error: en2 } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: loja.id, numero: '8' + sufixo.slice(-6), serie: '1', chave_acesso: k2, cnpj_emitente: f.cnpj, nome_emitente: f.nome, data_emissao: new Date().toISOString(), valor_total: 50, status: 'pronta', fonte: 'upload' }).select('id').single()
    if (en2) throw new Error('nota 2: ' + en2.message)
    const it = (q: number, i: string) => ({ tenant_id: T, loja_id: loja.id, insumo_id: i, tipo: 'nfe', origem: 'nfe', quantidade: q, custo_unitario: 5, chave_acesso: k2, observacao: MARCA })
    const { data: rf } = await sb.rpc('r1c_processar_nota', { p: { tenant_id: T, nfe_id: nota2!.id, itens: [it(10, ins2), it(0, ins2)] } })
    expect((rf as any)?.ok).toBe(false)
    expect((await sb.from('entradas_estoque').select('id', { count: 'exact', head: true }).eq('chave_acesso', k2)).count, 'falha: nada entra').toBe(0)
    expect((await confs(ins2)).filter((c) => c.evento === 'falha' && c.codigo === 'R1C_NOTA_ERRO').length, 'falha registrada').toBe(1)
    expect(erros, 'erros de JS: ' + erros.join(' | ')).toEqual([])
  })
})

// ── COM a permissão (concedida temporariamente ao robô, só no tenant de Testes) ────────────────
async function preparar() {
  sb = createClient(URL!, KEY!)
  const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
  if (error) throw error
  const { data: ls } = await sb.from('lojas').select('id,nome').order('nome')
  loja = (ls || [])[0] as { id: string; nome: string }
  const { data: c } = await sb.from('insumos').select('categoria').not('categoria', 'is', null).limit(1)
  catModelo = (c?.[0]?.categoria as string) || null
}
// nota 'pronta' com itens já vinculados
async function criarNota(itens: { ins: string; q: number; v: number }[]) {
  const { data: forn } = await sb.from('fornecedores').select('id,nome,cnpj').not('cnpj', 'is', null).limit(1)
  const f = forn![0] as { id: string; nome: string; cnpj: string }
  const k = chave44(); const numero = '7' + String(Date.now()).slice(-6)
  const { data: nota, error: en } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: loja.id, numero, serie: '1', chave_acesso: k, cnpj_emitente: f.cnpj, nome_emitente: f.nome, data_emissao: new Date().toISOString(), valor_total: itens.reduce((a, i) => a + i.q * i.v, 0), status: 'pronta', fonte: 'upload', recebida_em: new Date().toISOString() }).select('id').single()
  if (en) throw new Error('nota: ' + en.message)
  let n = 0
  for (const it of itens) {
    n++
    const cod = 'R1CP' + numero + n
    const { data: vinc, error: ev } = await sb.from('insumo_fornecedores').insert({ tenant_id: T, insumo_id: it.ins, fornecedor_id: f.id, codigo_fornecedor: cod, descricao_fornecedor: MARCA, qtd_por_embalagem: 1 }).select('id').single()
    if (ev) throw new Error('vínculo: ' + ev.message)
    const { error: ei } = await sb.from('nfe_itens').insert({ tenant_id: T, nfe_id: nota.id, n_item: n, descricao_nfe: MARCA + ' item ' + n, codigo_item_fornecedor: cod, quantidade: it.q, unidade_nfe: 'KG', valor_unitario: it.v, valor_total: it.q * it.v, vinculacao_id: vinc.id })
    if (ei) throw new Error('item: ' + ei.message)
  }
  return { id: nota.id as string, numero, chave: k }
}
async function abrirMonitorEProcessar(page: Page, numero: string) {
  page.on('dialog', (d) => d.accept())
  await login(page)
  await abrirTela(page, 'Fiscal', 'Monitor NF-e')
  await escolherLoja(page)
  await page.getByPlaceholder('Nº da NF, valor ou fornecedor…').fill(numero)
  const linha = page.locator('tr').filter({ hasText: numero })
  await expect(linha).toBeVisible({ timeout: 20000 })
  await linha.locator('input.chk').check()
  await page.getByRole('button', { name: /Processar selecionadas/ }).click()
  await expect(page.getByText(new RegExp('NF-e ' + numero + ' — conferência de duplicidade'))).toBeVisible({ timeout: 30000 })
}
const nChave = async (k: string) => (await sb.from('entradas_estoque').select('id', { count: 'exact', head: true }).eq('chave_acesso', k)).count
async function abrirEntradaManual(page: Page, nome: string, q: string, v: string) {
  await page.getByRole('button', { name: 'Entrada manual' }).click()
  const modal = page.locator('.ent-modal')
  await modal.locator('.fg').filter({ hasText: 'Insumo *' }).locator('.ass-btn').click()
  await page.locator('.ass-q').fill(nome)
  await page.locator('.ass-opt').filter({ hasText: nome }).first().click()
  await modal.locator('.fg').filter({ hasText: 'Quantas embalagens' }).locator('input').fill(q)
  await modal.locator('input[placeholder="0,00"]').fill(v)
  await modal.getByRole('button', { name: 'Salvar entrada' }).click()
  const conf = page.getByRole('button', { name: /Confirmar e gravar|Aprovar e gravar/ })
  if (await conf.isVisible({ timeout: 2500 }).catch(() => false)) await conf.click()
  return modal
}

test.describe('R1c — telas COM a permissão de liberar (tenant de Testes)', () => {
  test.skip(!rodarPerm || !temCredenciais || !URL || !KEY, 'rode com R1C_E2E=1 R1C_E2E_PERM=1 (robô com a permissão)')
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(async () => {
    await preparar()
    const { data: perm } = await sb.rpc('tem_permissao_especial', { p_permissao: 'liberar_suspeita_duplicidade', p_loja: loja.id })
    expect(perm, 'o robô PRECISA ter a permissão neste teste').toBeTruthy()
  })

  test('Entrada Manual: suspeita → "É outra compra — gravar" exige motivo e grava uma vez', async ({ page }) => {
    const nome = `Teste R1c Perm ${sufixo} A`
    const ins = await novoInsumo(nome)
    await registrar({ insumo_id: ins, tipo: 'nfe', origem: 'nfe', quantidade: 10, custo_unitario: 5, chave_acesso: chave44(), criado_em: new Date(Date.now() - 2 * 864e5).toISOString() })
    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e)))
    await login(page)
    await abrirTela(page, 'Estoque', 'Entradas', 'Lançamentos')
    await escolherLoja(page)
    const modal = await abrirEntradaManual(page, nome, '10', '5')
    await expect(modal.getByText('Recusada — nada foi gravado')).toBeVisible({ timeout: 15000 })
    const gravar = modal.getByRole('button', { name: 'É outra compra — gravar' })
    await expect(gravar).toBeDisabled()
    await modal.locator('textarea').fill('Compra avulsa no mercado, outra nota fiscal')
    await gravar.click()
    await expect(page.getByText('Entrada registrada!')).toBeVisible({ timeout: 15000 })
    await expect(modal).toBeHidden()
    expect(await nEntradas(ins), 'NF-e + a manual liberada').toBe(2)
    const cs = await confs(ins) as { evento: string; justificativa?: string }[]
    expect(cs.filter((c) => c.evento === 'bloqueada').length, '1 recusa antes da decisão').toBe(1)
    expect(cs.filter((c) => c.justificativa === 'Compra avulsa no mercado, outra nota fiscal').length, 'decisão registrada com o motivo').toBeGreaterThanOrEqual(1)
    expect(erros, 'erros de JS: ' + erros.join(' | ')).toEqual([])
  })

  test('Conferências pendentes: liberar uma (entra) e recusar outra (não entra), com registro', async ({ page }) => {
    // retidas criadas ANTES (pelo robô sem a permissão, no teste anterior) — pega 2 abertas
    const { data: regs } = await sb.from('r1c_conferencias').select('pendencia_id,evento,insumo_id,loja_id').eq('tenant_id', T).in('evento', ['retida', 'liberada', 'recusada'])
    const fechadas = new Set((regs || []).filter((r: any) => r.evento !== 'retida').map((r: any) => r.pendencia_id))
    const abertas = (regs || []).filter((r: any) => r.evento === 'retida' && !fechadas.has(r.pendencia_id) && r.loja_id === loja.id) as any[]
    const ids = [...new Set(abertas.map((r) => r.insumo_id))]
    const { data: ins } = await sb.from('insumos').select('id,nome').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']).like('nome', 'Teste R1c Tela%')
    const alvo = (ins || []) as { id: string; nome: string }[]
    expect(alvo.length, 'precisa de 2 pendências abertas de teste').toBeGreaterThanOrEqual(2)
    const [a, b] = alvo
    const antesA = await nEntradas(a.id), antesB = await nEntradas(b.id)
    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e)))
    await login(page)
    await abrirTela(page, 'Estoque', 'Entradas', 'Lançamentos')
    await escolherLoja(page)
    await page.getByRole('button', { name: /Conferências pendentes \(\d+\)/ }).click()
    await page.locator('tr').filter({ hasText: a.nome }).getByRole('button', { name: 'Liberar' }).click()
    const ok1 = page.getByRole('button', { name: 'Confirmar liberação' })
    await expect(ok1).toBeDisabled()
    await page.locator('textarea').fill('Conferido com a loja: é outra compra')
    await ok1.click()
    await expect(page.getByText('Entrada liberada e gravada no estoque.')).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'Voltar à lista' }).click()
    await page.locator('tr').filter({ hasText: b.nome }).getByRole('button', { name: 'Recusar' }).click()
    await page.locator('textarea').fill('Conferido com a loja: era a mesma compra')
    await page.getByRole('button', { name: 'Confirmar recusa' }).click()
    await expect(page.getByText(/Entrada recusada: não entrou no estoque/)).toBeVisible({ timeout: 15000 })
    await page.getByRole('button', { name: 'Voltar à lista' }).click()
    for (const x of [a, b]) await expect(page.locator('tr').filter({ hasText: x.nome }).filter({ has: page.getByRole('button', { name: 'Recusar' }) })).toHaveCount(0)
    expect(await nEntradas(a.id), 'liberada: entrou 1').toBe((antesA ?? 0) + 1)
    expect(await nEntradas(b.id), 'recusada: não entrou').toBe(antesB)
    expect((await confs(a.id)).filter((c) => c.evento === 'liberada').length).toBe(1)
    expect((await confs(b.id)).filter((c) => c.evento === 'recusada').length).toBe(1)
    // decidir de novo a mesma pendência: recusado, nada duplica
    const pend = abertas.find((r) => r.insumo_id === a.id).pendencia_id
    const { data: de } = await sb.rpc('r1c_decidir_pendencia', { p: { pendencia_id: pend, decisao: 'liberar', justificativa: 'Tentando liberar de novo a mesma', referencias: [] } })
    expect((de as any)?.ok, JSON.stringify(de)).toBe(false)
    expect(await nEntradas(a.id), 'nada duplicou').toBe((antesA ?? 0) + 1)
    expect(erros, 'erros de JS: ' + erros.join(' | ')).toEqual([])
  })

  test('Monitor: "É outra compra" → a nota inteira entra (2 itens), uma vez só', async ({ page }) => {
    const insS = await novoInsumo(`Teste R1c Perm ${sufixo} D`)
    const insN = await novoInsumo(`Teste R1c Perm ${sufixo} E`)
    await registrar({ insumo_id: insS, tipo: 'manual', origem: 'manual', quantidade: 6, custo_unitario: 9, criado_em: new Date(Date.now() - 864e5).toISOString() })
    const nota = await criarNota([{ ins: insS, q: 6, v: 9 }, { ins: insN, q: 2, v: 3 }])
    await abrirMonitorEProcessar(page, nota.numero)
    await page.getByText('É outra compra (entra no estoque)').click()
    const proc = page.getByRole('button', { name: 'Processar a nota com estas decisões' })
    await expect(proc).toBeDisabled()
    await page.locator('textarea').fill('Duas compras no mesmo dia, notas diferentes')
    await proc.click()
    await expect(page.getByText('Gravada — entrou no estoque')).toBeVisible({ timeout: 30000 })
    expect(await nChave(nota.chave), 'os 2 itens entraram').toBe(2)
    expect((await sb.from('nfe_recebidas').select('status').eq('id', nota.id).single()).data?.status).toBe('processada')
    expect(await nEntradas(insS), 'manual + item da nota').toBe(2)
    const { data: r2, error: e2 } = await sb.rpc('r1c_processar_nota', { p: { tenant_id: T, nfe_id: nota.id, itens: [{ tenant_id: T, loja_id: loja.id, insumo_id: insN, tipo: 'nfe', origem: 'nfe', quantidade: 2, custo_unitario: 3, chave_acesso: nota.chave, observacao: MARCA }] } })
    expect(JSON.stringify(r2 ?? e2?.message)).toMatch(/ja_processada|já estava processada/)
    expect(await nChave(nota.chave), 'reprocessar não grava de novo').toBe(2)
  })

  test('Monitor: "É a mesma compra" → item retido, o outro entra, manual intacta; recusar na pendência encerra', async ({ page }) => {
    const nomeS = `Teste R1c Perm ${sufixo} F`
    const insS = await novoInsumo(nomeS)
    const insN = await novoInsumo(`Teste R1c Perm ${sufixo} G`)
    const { data: man } = await registrar({ insumo_id: insS, tipo: 'manual', origem: 'manual', quantidade: 6, custo_unitario: 9, criado_em: new Date(Date.now() - 864e5).toISOString() })
    const nota = await criarNota([{ ins: insS, q: 6, v: 9 }, { ins: insN, q: 2, v: 3 }])
    await abrirMonitorEProcessar(page, nota.numero)
    await page.getByText(/É a mesma compra/).click()
    await page.locator('textarea').fill('A loja lançou esta mesma nota à mão antes')
    await page.getByRole('button', { name: 'Processar a nota com estas decisões' }).click()
    await expect(page.getByRole('button', { name: 'Fechar', exact: true })).toBeVisible({ timeout: 30000 })
    await expect(page.getByText(/Gravada — entrou no estoque|Retida — não entrou/).first()).toBeVisible()
    expect(await nChave(nota.chave), 'só o item normal entrou').toBe(1)
    expect(await nEntradas(insS), 'só a manual (item retido)').toBe(1)
    expect((await sb.from('entradas_estoque').select('id').eq('id', (man as any).entrada_id)).data?.length, 'manual intacta').toBe(1)
    await page.getByRole('button', { name: 'Fechar', exact: true }).click()
    await page.getByRole('button', { name: /Conferências pendentes \(\d+\)/ }).click()
    const linha = page.locator('tr').filter({ hasText: nomeS })
    await expect(linha.getByText(/é a mesma compra/)).toBeVisible()
    await linha.getByRole('button', { name: 'Recusar' }).click()
    await page.locator('textarea').fill('Confirmado: a manual já representa a compra')
    await page.getByRole('button', { name: 'Confirmar recusa' }).click()
    await expect(page.getByText(/Entrada recusada: não entrou no estoque/)).toBeVisible({ timeout: 15000 })
    expect(await nEntradas(insS), 'continua só a manual').toBe(1)
    expect((await confs(insS)).filter((c) => c.evento === 'recusada').length).toBe(1)
  })
})
