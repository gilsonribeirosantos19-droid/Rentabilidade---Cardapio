import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, E2E_EMAIL, E2E_SENHA, temCredenciais } from './helpers'

// Fase 5 (contra-lançamento) — HOMOLOGAÇÃO DAS TELAS no tenant de TESTES (único com os fluxos ligados).
// Os 4 fluxos pela tela: excluir entrada manual (Entradas), editar saída e excluir saída (Portal › Estoque › Histórico),
// estornar NF-e (Entradas Processadas). Confere banco (original preservado + contra-lançamento ligado) e telas
// (operacionais sem duplicar; Kardex/Histórico mostrando original e estorno identificados).
// ⚠ GRAVA no tenant de Testes (itens "TESTE_E5_TELA …"; registros ficam como histórico, itens inativados no fim).
// Só roda com E5_E2E=1.

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const rodar = process.env.E5_E2E === '1'
const sufixo = new Date().toISOString().slice(5, 19).replace(/\D/g, '')
const MARCA = 'TESTE_E5_TELA'
const SHOT = 'e2e-evidencias/e5/'
const chave44 = () => Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('')

let sb: SupabaseClient
let loja = { id: '', nome: '' }
let catModelo: string | null = null
const ins: Record<'A' | 'B' | 'C' | 'D', string> = { A: '', B: '', C: '', D: '' }
const nome = (k: string) => `${MARCA} ${k} ${sufixo}`
let entA2 = ''          // entrada manual de A a excluir (10 × 5)
let saiB = ''           // saída de B a corrigir e depois excluir
let nota = { id: '', numero: '', chave: '' }

const saldo = async (i: string) => {
  const { data } = await sb.from('saldo_estoque').select('quantidade,custo_medio').eq('insumo_id', i).eq('loja_id', loja.id).maybeSingle()
  return { q: Number(data?.quantidade ?? 0), c: Math.round(Number(data?.custo_medio ?? 0) * 1e6) / 1e6 }
}
async function criarItem(k: 'A' | 'B' | 'C' | 'D') {
  const { data, error } = await sb.from('insumos').insert({ tenant_id: T, nome: nome(k), unidade_medida: 'kg', unidade_compra: 'kg', ativo: true, rendimento_pct: 100, preco_compra: 0, categoria: catModelo }).select('id').single()
  if (error) throw error
  ins[k] = data.id
}
const entrada = async (i: string, q: number, c: number, horasAtras: number) => {
  const { data, error } = await sb.rpc('registrar_entrada_estoque', { p_entrada: { tenant_id: T, loja_id: loja.id, insumo_id: i, tipo: 'manual', origem: 'manual', quantidade: q, custo_unitario: c, observacao: MARCA, atualizar_vinculo: false, criado_em: new Date(Date.now() - horasAtras * 36e5).toISOString() } })
  if (error) throw error
  return data
}
const saida = async (i: string, q: number) => {
  const { error } = await sb.rpc('registrar_saida_estoque', { p_saida: { tenant_id: T, insumo_id: i, loja_id: loja.id, quantidade: q, tipo: 'consumo', motivo: MARCA, responsavel: 'Robô homologação', criado_em: new Date(Date.now() - 36e5).toISOString(), permite_negativo: false } })
  if (error) throw error
  const { data } = await sb.from('saidas_estoque').select('id').eq('insumo_id', i).is('estorno_de', null).order('criado_em', { ascending: false }).limit(1).single()
  return data!.id as string
}
async function escolherLoja(page: Page) {
  await page.locator('.tb2-unit').click()
  await page.locator('.tb2-unit-pop li').filter({ hasText: loja.nome }).first().click()
}

test.describe('Fase 5 — contra-lançamento pelas telas (tenant de Testes)', () => {
  test.skip(!rodar || !temCredenciais || !URL || !KEY, 'rode com E5_E2E=1 (grava no tenant de Testes)')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data: ls } = await sb.from('lojas').select('id,nome').eq('id', '4f0f604a-b378-438f-a058-e9d67db48fe0')
    loja = (ls || [])[0] as { id: string; nome: string }
    const { data: c } = await sb.from('insumos').select('categoria').not('categoria', 'is', null).limit(1)
    catModelo = (c?.[0]?.categoria as string) || null
    for (const k of ['A', 'B', 'C', 'D'] as const) await criarItem(k)
    // A: duas entradas manuais (10 × 3 e 10 × 5) — a 2ª será excluída pela tela
    await entrada(ins.A, 10, 3, 5)
    await entrada(ins.A, 10, 5, 4)
    entA2 = ((await sb.from('entradas_estoque').select('id').eq('insumo_id', ins.A).eq('custo_unitario', 5).single()).data!).id
    // B: entrada 20 × 2 e saída 5 — a saída será corrigida para 3 e depois excluída (0)
    await entrada(ins.B, 20, 2, 5)
    saiB = await saida(ins.B, 5)
    // C: NF-e de 6 × 9, processada (vira entrada pelo motor) — será estornada pela tela
    const { data: forn } = await sb.from('fornecedores').select('id,nome,cnpj').not('cnpj', 'is', null).limit(1)
    const f = forn![0] as { id: string; nome: string; cnpj: string }
    nota = { id: '', numero: '5' + String(Date.now()).slice(-6), chave: chave44() }
    const { data: n, error: en } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: loja.id, numero: nota.numero, serie: '1', chave_acesso: nota.chave, cnpj_emitente: f.cnpj, nome_emitente: f.nome, data_emissao: new Date().toISOString(), valor_total: 54, status: 'pronta', fonte: 'upload' }).select('id').single()
    if (en) throw new Error('nota: ' + en.message)
    nota.id = n.id
    const { data: r, error: er } = await sb.rpc('r1c_processar_nota', { p: { tenant_id: T, nfe_id: nota.id, itens: [{ tenant_id: T, loja_id: loja.id, insumo_id: ins.C, tipo: 'nfe', origem: 'nfe', quantidade: 6, custo_unitario: 9, chave_acesso: nota.chave, nfe_numero: `${nota.numero}/1`, observacao: MARCA }] } })
    if (er) throw new Error('processar nota: ' + er.message)
    expect((r as { ok?: boolean; retidas?: unknown[] })?.ok && !((r as { retidas?: unknown[] }).retidas || []).length, JSON.stringify(r)).toBe(true)
    // D: entrada 10 × 4 e saída 2 — exclusão da entrada exige a permissão especial (o robô NÃO tem)
    await entrada(ins.D, 10, 4, 5)
    await saida(ins.D, 2)
    expect(await saldo(ins.A)).toEqual({ q: 20, c: 4 })
    expect(await saldo(ins.B)).toEqual({ q: 15, c: 2 })
    expect(await saldo(ins.C)).toEqual({ q: 6, c: 9 })
  })

  test.afterAll(async () => {
    for (const k of ['A', 'B', 'C', 'D'] as const) if (ins[k]) await sb.from('insumos').update({ ativo: false }).eq('id', ins[k])
  })

  test('1 · excluir entrada manual pela tela → original preservado + contra-lançamento; lista e saldo sem a entrada', async ({ page }) => {
    page.on('dialog', (d) => d.accept())
    await login(page)
    await abrirTela(page, 'Estoque', 'Entradas', 'Lançamentos')
    await escolherLoja(page)
    await page.locator('input[placeholder^="Insumo ou c"]').fill(nome('A'))
    const linhas = page.locator('tbody tr').filter({ hasText: nome('A') })
    await expect(linhas).toHaveCount(2, { timeout: 30000 })
    await linhas.filter({ hasText: 'R$ 5,00' }).first().getByTitle(/Excluir entrada/).click()
    await expect(page.locator('.toast')).toContainText('Entrada excluída e saldo atualizado', { timeout: 20000 })
    await expect(linhas).toHaveCount(1, { timeout: 20000 })
    await page.screenshot({ path: SHOT + '1_entradas_apos_exclusao.png', fullPage: true })
    const orig = (await sb.from('entradas_estoque').select('quantidade,custo_unitario').eq('id', entA2).single()).data
    const contra = (await sb.from('entradas_estoque').select('quantidade,custo_unitario,estorno_de').eq('estorno_de', entA2)).data || []
    expect(orig, 'original preservado').toEqual({ quantidade: 10, custo_unitario: 5 })
    expect(contra.map((x) => [x.quantidade, x.custo_unitario]), 'contra-lançamento ligado ao original').toEqual([[-10, 5]])
    expect(await saldo(ins.A)).toEqual({ q: 10, c: 3 })
    const vivas = (await sb.from('entradas_estoque_vivas').select('id').eq('insumo_id', ins.A)).data || []
    expect(vivas.length, 'lançamentos vigentes = só a entrada que ficou').toBe(1)
  })

  test('2 · editar saída e depois excluir pelo Portal → original preservado + correções ligadas; saldo pela diferença', async ({ page }) => {
    await login(page)
    await page.goto('/portal-lojas')
    const sel = page.getByLabel('Loja')
    if (await sel.isVisible({ timeout: 8000 }).catch(() => false)) await sel.selectOption({ label: loja.nome })
    await page.locator('.p-navitem').filter({ hasText: 'Operações' }).first().click()
    await page.locator('.p-sec-nav .p-navitem').filter({ hasText: 'Estoque' }).click()
    await page.getByRole('button', { name: 'Histórico', exact: true }).click()
    const linha = page.locator('tbody tr').filter({ hasText: nome('B') }).filter({ hasText: '-5' })
    await expect(linha).toHaveCount(1, { timeout: 30000 })
    await linha.getByTitle('Editar esta saída').click()
    await page.locator('input.p-field').last().fill('3')
    await page.getByRole('button', { name: 'Salvar correção' }).click()
    await expect(page.getByText('Lançamento corrigido!')).toBeVisible({ timeout: 20000 })
    const corrigida = page.locator('tbody tr').filter({ hasText: nome('B') }).filter({ hasText: '-3' })
    await expect(corrigida, 'Histórico mostra a quantidade vigente (3), uma linha só').toHaveCount(1, { timeout: 20000 })
    await page.screenshot({ path: SHOT + '2a_portal_saida_corrigida.png', fullPage: true })
    expect(await saldo(ins.B)).toEqual({ q: 17, c: 2 })
    await corrigida.getByTitle('Editar esta saída').click()
    await page.locator('input.p-field').last().fill('0')
    await page.getByRole('button', { name: 'Salvar correção' }).click()
    await expect(page.getByText('Lançamento corrigido!')).toBeVisible({ timeout: 20000 })
    await expect(page.locator('tbody tr').filter({ hasText: nome('B') }).filter({ hasText: /^.*-\d/ }), 'saída excluída some do Histórico').toHaveCount(0, { timeout: 20000 })
    await page.screenshot({ path: SHOT + '2b_portal_saida_excluida.png', fullPage: true })
    const orig = (await sb.from('saidas_estoque').select('quantidade').eq('id', saiB).single()).data
    const corr = ((await sb.from('saidas_estoque').select('quantidade').eq('estorno_de', saiB).order('criado_em')).data || []).map((x) => Number(x.quantidade))
    expect(orig, 'saída original preservada').toEqual({ quantidade: 5 })
    expect(corr.sort((a, b) => a - b), 'duas correções ligadas (−2 e −3)').toEqual([-3, -2])
    expect(await saldo(ins.B)).toEqual({ q: 20, c: 2 })
    const vivas = (await sb.from('saidas_estoque_vivas').select('id').eq('insumo_id', ins.B)).data || []
    expect(vivas.length, 'saída excluída não conta mais').toBe(0)
  })

  test('3 · estornar NF-e pela tela → entradas da nota preservadas + contra-lançamento; saldo zerado', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Fiscal', 'Entradas Processadas')
    await escolherLoja(page)
    await page.getByPlaceholder('Nº ou valor da NF-e…').fill(nota.numero)
    const linha = page.locator('tr').filter({ hasText: nota.numero })
    await expect(linha).toBeVisible({ timeout: 30000 })
    await linha.locator('button.kebab').click()
    await page.getByRole('button', { name: '↺ Estornar nota' }).click()
    const btn = page.getByRole('button', { name: 'Estornar nota', exact: true })
    await expect(btn).toBeEnabled({ timeout: 30000 })
    await page.screenshot({ path: SHOT + '3a_simulacao_estorno_nfe.png', fullPage: true })
    await btn.click()
    await expect(linha).toHaveCount(0, { timeout: 30000 })
    const ents = (await sb.from('entradas_estoque').select('quantidade,estorno_de').eq('insumo_id', ins.C).order('quantidade')).data || []
    expect(ents.map((e) => [Number(e.quantidade), !!e.estorno_de]), 'entrada da nota preservada + contra-lançamento').toEqual([[-6, true], [6, false]])
    expect((await saldo(ins.C)).q, 'saldo volta a zero (custo fica no último conhecido, sem valor no estoque)').toBe(0)
    expect((await sb.from('nfe_recebidas').select('status').eq('id', nota.id).single()).data?.status).not.toBe('processada')
    const vivas = (await sb.from('entradas_estoque_vivas').select('id').eq('insumo_id', ins.C)).data || []
    expect(vivas.length, 'nota estornada não conta mais nas compras').toBe(0)
  })

  test('4 · exclusão com dependência sem a permissão especial → recusada, nada muda', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Estoque', 'Entradas', 'Lançamentos')
    await escolherLoja(page)
    await page.locator('input[placeholder^="Insumo ou c"]').fill(nome('D'))
    const linha = page.locator('tbody tr').filter({ hasText: nome('D') })
    await expect(linha).toHaveCount(1, { timeout: 30000 })
    await expect(linha.getByTitle(/Excluir entrada/), 'sem a permissão especial a lixeira não aparece').toHaveCount(0)
    const e = ((await sb.from('entradas_estoque').select('id').eq('insumo_id', ins.D).single()).data!).id
    const { error } = await sb.rpc('excluir_entrada_estoque', { p: { tenant_id: T, entrada_id: e, chave: crypto.randomUUID() } })
    expect(error?.message || '', 'banco recusa').toMatch(/permissão especial|Não é possível excluir/)
    expect(await saldo(ins.D)).toEqual({ q: 8, c: 4 })
    expect(((await sb.from('entradas_estoque').select('id').eq('estorno_de', e)).data || []).length).toBe(0)
  })

  test('5 · Kardex mostra original e contra-lançamento identificados e ligados; saldo final = banco', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Estoque', 'Kardex', 'Consultas')
    await escolherLoja(page)
    for (const [k, esperado, saldoQ] of [['A', /ESTORNADA/, '10,000'], ['B', /CORRIGIDA/, '20,000'], ['C', /ESTORNADA/, '0,000']] as const) {
      await page.locator('.ass-btn').first().click()
      await page.locator('.ass-q').fill(nome(k))
      await page.locator('.ass-opt').filter({ hasText: nome(k) }).first().click()
      const corpo = page.locator('table.tbl tbody')
      await expect(corpo.getByText(esperado).first(), `${k}: original marcado`).toBeVisible({ timeout: 20000 })
      await expect(corpo.getByText(/^(Estorno|Correção) de /).first(), `${k}: contra-lançamento identificado`).toBeVisible()
      await expect(page.locator('table.tbl tfoot'), `${k}: saldo final`).toContainText(saldoQ)
      await page.screenshot({ path: SHOT + `5_kardex_${k}.png`, fullPage: true })
    }
  })

  test('6 · Histórico de Entradas agrupa original + estorno com selo "Estornada"; total zera', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Estoque', 'Histórico de Entradas', 'Relatórios')
    await page.locator('.ass-btn').nth(1).click()
    await page.locator('.ass-q').fill(nome('C'))
    await page.locator('.ass-opt').filter({ hasText: nome('C') }).first().click()
    await page.getByRole('button', { name: /Consultar/ }).click()
    const linhaNf = page.locator('tbody tr').filter({ hasText: nota.numero })
    await expect(linhaNf).toBeVisible({ timeout: 30000 })
    await expect(linhaNf.getByText('Estornada')).toBeVisible()
    await page.screenshot({ path: SHOT + '6_historico_entradas.png', fullPage: true })
  })
})
