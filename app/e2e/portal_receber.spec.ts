import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// Recebimento pela loja — 3 opções (27/12) — Portal + Monitor no tenant de TESTES (0001).
// ⚠ GRAVA no tenant de Testes (insumo "Teste Receb Tela …", vínculo, notas marcadas TESTE_RECEBT) e troca
// o parâmetro estoque.recebimento_portal do Testes durante o teste, DEVOLVENDO o valor original no fim.
// Só roda com RECEB_E2E=1. Nenhuma permissão especial é concedida.

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const MARCA = 'TESTE_RECEBT'
const rodar = process.env.RECEB_E2E === '1'
const chave44 = () => Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('')
const sufixo = new Date().toISOString().slice(5, 19).replace(/\D/g, '')
const SHOT = 'e2e-evidencias/recebimento/'

let sb: SupabaseClient
let loja: { id: string; nome: string }
let forn: { id: string; nome: string; cnpj: string }
let ins = ''; let vinc = ''; const cod = 'RCBT' + sufixo
let paramOriginal: string | null = null

async function setModo(v: string) {
  const { error } = await sb.from('parametros').upsert({ tenant_id: T, modulo: 'estoque', chave: 'recebimento_portal', valor: v }, { onConflict: 'tenant_id,modulo,chave' })
  if (error) throw new Error('parâmetro: ' + error.message)
}
async function novaNota(n: string, un: string, q: number, v: number, total: number) {
  const { data: nota, error } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: loja.id, numero: n, serie: '1', chave_acesso: chave44(), cnpj_emitente: forn.cnpj, nome_emitente: forn.nome, data_emissao: new Date().toISOString(), valor_total: total, status: 'pronta', fonte: 'upload' }).select('id').single()
  if (error) throw new Error('nota: ' + error.message)
  const { error: ei } = await sb.from('nfe_itens').insert({ tenant_id: T, nfe_id: nota.id, descricao_nfe: MARCA + ' COPO', codigo_item_fornecedor: cod, quantidade: q, unidade_nfe: un, valor_unitario: v, valor_total: +(q * v).toFixed(2), vinculacao_id: vinc, n_item: 1 })
  if (ei) throw new Error('item: ' + ei.message)
  return nota.id as string
}
const nota = async (id: string) => (await sb.from('nfe_recebidas').select('status,recebida_em,recebida_por').eq('id', id).single()).data as { status: string; recebida_em: string | null; recebida_por: string | null }
const item = async (id: string) => (await sb.from('nfe_itens').select('qtd_recebida,divergencia_motivo').eq('nfe_id', id).single()).data as { qtd_recebida: number | null; divergencia_motivo: string | null }
const entradas = async (num: string) => ((await sb.from('entradas_estoque').select('quantidade,custo_unitario').eq('insumo_id', ins).eq('nfe_numero', `${num}/1`)).data || []) as { quantidade: number; custo_unitario: number }[]

async function abrirPortalReceber(page: Page) {
  await page.goto('/portal-lojas')
  const sel = page.getByLabel('Loja')
  if (await sel.isVisible({ timeout: 8000 }).catch(() => false)) await sel.selectOption({ label: loja.nome })
  await page.locator('.p-navitem').filter({ hasText: 'Operações' }).first().click()
  await page.locator('.p-sec-nav .p-navitem').filter({ hasText: 'Receber Mercadoria' }).click()
}
async function receberNota(page: Page, numero: string, qtd?: string, motivo?: string) {
  const linha = page.locator('tr').filter({ hasText: numero })
  await expect(linha).toBeVisible({ timeout: 20000 })
  await linha.getByRole('button', { name: /Receber/ }).click()
  const it = page.locator('table.prec-tbl tbody tr').first()
  await expect(it).toBeVisible({ timeout: 20000 })
  if (qtd !== undefined) {
    const inp = it.locator('input').first()
    await inp.fill(qtd)
    if (motivo) await it.getByLabel('Observação').fill(motivo)
  }
}

test.describe('Recebimento pela loja — 3 opções (tenant de Testes)', () => {
  test.skip(!rodar || !temCredenciais || !URL || !KEY, 'rode com RECEB_E2E=1 (grava no tenant de Testes)')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    paramOriginal = ((await sb.from('parametros').select('valor').eq('tenant_id', T).eq('modulo', 'estoque').eq('chave', 'recebimento_portal').limit(1)).data?.[0]?.valor as string) ?? null
    const { data: ls } = await sb.from('lojas').select('id,nome').eq('tenant_id', T).order('nome')
    loja = (ls || [])[0] as { id: string; nome: string }
    const { data: f } = await sb.from('fornecedores').select('id,nome,cnpj').eq('tenant_id', T).not('cnpj', 'is', null).limit(1)
    forn = f![0] as typeof forn
    const { data: c } = await sb.from('insumos').select('categoria').eq('tenant_id', T).not('categoria', 'is', null).limit(1)
    const { data: i, error: e1 } = await sb.from('insumos').insert({ tenant_id: T, nome: `Teste Receb Tela ${sufixo}`, unidade_medida: 'pt', unidade_compra: 'pt', ativo: true, rendimento_pct: 100, preco_compra: 0, categoria: (c?.[0]?.categoria as string) || null }).select('id').single()
    if (e1) throw new Error('insumo: ' + e1.message)
    ins = i.id
    const { data: v, error: e2 } = await sb.from('insumo_fornecedores').insert({ tenant_id: T, insumo_id: ins, fornecedor_id: forn.id, codigo_fornecedor: cod, descricao_fornecedor: MARCA + ' COPO', embalagem_descricao: 'PACOTE', qtd_por_embalagem: 1 }).select('id').single()
    if (e2) throw new Error('vínculo: ' + e2.message)
    vinc = v.id
  })

  test.afterAll(async () => {
    if (sb) {
      if (paramOriginal !== null) await setModo(paramOriginal)
      if (ins) await sb.from('insumos').update({ ativo: false }).eq('id', ins)
      const final = (await sb.from('parametros').select('valor').eq('tenant_id', T).eq('modulo', 'estoque').eq('chave', 'recebimento_portal').limit(1)).data?.[0]?.valor
      console.log(`PARÂMETRO DO TESTES DEVOLVIDO: ${final} (original ${paramOriginal})`)
    }
  })

  test('opção "loja confirma": Portal exige observação, registra 3 de 4 com o texto, nada entra; Monitor mostra "Conferida" e o Compras processa 3 a R$ 11', async ({ page }) => {
    test.setTimeout(300000)
    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e))); page.on('dialog', (d) => { console.log('DIALOG: ' + d.message().replace(/\n/g, ' | ').slice(0, 300)); d.accept() })
    await setModo('confirma')
    const n1 = '61' + sufixo.slice(-6)
    const id1 = await novaNota(n1, 'PC', 4, 10, 44)
    await login(page)
    await abrirPortalReceber(page)
    await expect(page.locator('.p-sub').filter({ hasText: 'O Compras lança no estoque.' })).toHaveCount(1, { timeout: 20000 })
    // sem observação: recusa, nada é registrado
    await receberNota(page, n1, '3')
    await page.getByRole('button', { name: /Confirmar recebimento/i }).click()
    await expect(page.locator('.p-toast')).toContainText('Escreva a observação', { timeout: 20000 })
    await page.screenshot({ path: SHOT + '00_sem_observacao_recusado.png', fullPage: true })
    expect((await nota(id1)).recebida_em).toBeNull()
    await page.locator('table.prec-tbl tbody tr').first().getByLabel('Observação').fill('2 pacotes amassados, devolvidos ao motorista')
    await page.screenshot({ path: SHOT + '01_confirma_conferencia.png', fullPage: true })
    await page.getByRole('button', { name: /Confirmar recebimento/i }).click()
    await expect(page.locator('.p-toast')).toContainText('o Compras vai lançar no estoque', { timeout: 20000 })
    await page.screenshot({ path: SHOT + '02_confirma_toast.png', fullPage: true })
    await expect.poll(async () => (await nota(id1)).recebida_em !== null, { timeout: 20000 }).toBe(true)
    expect((await nota(id1)).status).toBe('pronta')
    expect(await item(id1)).toMatchObject({ qtd_recebida: 3, divergencia_motivo: '2 pacotes amassados, devolvidos ao motorista' })
    expect(await entradas(n1)).toHaveLength(0)
    // some da lista do Portal
    await expect(page.locator('tr').filter({ hasText: n1 })).toHaveCount(0)

    // Monitor: ✓ "conferida pela loja" e o Compras processa
    await page.goto('/app'); await page.waitForTimeout(1500)
    await abrirTela(page, 'Fiscal', 'Monitor NF-e')
    await page.locator('.tb2-unit').click()
    await page.locator('.tb2-unit-pop li').filter({ hasText: loja.nome }).first().click()
    await page.getByPlaceholder('Nº da NF, valor ou fornecedor…').fill(n1)
    const linha = page.locator('tr').filter({ hasText: n1 })
    await expect(linha).toBeVisible({ timeout: 20000 })
    await expect(linha.locator('[data-sit="conferida"]')).toBeVisible()
    await expect(page.locator('.sit-chip').filter({ hasText: 'Conferida' })).toBeVisible()
    await expect(page.locator('.sit-chip').filter({ hasText: 'A receber' })).toHaveCount(0)
    await page.screenshot({ path: SHOT + '03_monitor_conferida.png', fullPage: true })
    await linha.locator('input.chk').check()
    await page.getByRole('button', { name: /Processar selecionadas/ }).click()
    await expect.poll(async () => (await nota(id1)).status, { timeout: 30000 }).toBe('processada')
    const e1 = await entradas(n1)
    expect(e1).toHaveLength(1)
    expect(Number(e1[0].quantidade)).toBe(3)
    expect(Math.round(Number(e1[0].custo_unitario) * 100) / 100).toBe(11)
    await page.screenshot({ path: SHOT + '04_monitor_processada.png', fullPage: true })
    expect(erros).toEqual([])
  })

  test('opção "loja dá entrada": pacote entra pelo Portal a R$ 11; caixa vai para o Compras sem entrar', async ({ page }) => {
    test.setTimeout(300000)
    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e))); page.on('dialog', (d) => { console.log('DIALOG: ' + d.message().replace(/\n/g, ' | ').slice(0, 300)); d.accept() })
    await setModo('sim')
    const n2 = '62' + sufixo.slice(-6), n3 = '63' + sufixo.slice(-6)
    const id2 = await novaNota(n2, 'PC', 2, 10, 22)
    const id3 = await novaNota(n3, 'CX', 1, 240, 240)
    await login(page)
    await abrirPortalReceber(page)
    await expect(page.locator('.p-sub').filter({ hasText: 'dê entrada no estoque da sua loja.' })).toHaveCount(1, { timeout: 20000 })

    await receberNota(page, n2)
    await page.getByRole('button', { name: /Confirmar recebimento/i }).click()
    await expect(page.locator('.p-toast')).toContainText('entrou no estoque', { timeout: 20000 })
    await page.screenshot({ path: SHOT + '05_entrada_pacote.png', fullPage: true })
    await expect.poll(async () => (await nota(id2)).status, { timeout: 20000 }).toBe('processada')
    const e2 = await entradas(n2)
    expect(e2).toHaveLength(1)
    expect(Number(e2[0].quantidade)).toBe(2)
    expect(Math.round(Number(e2[0].custo_unitario) * 100) / 100).toBe(11)

    await receberNota(page, n3)
    await page.getByRole('button', { name: /Confirmar recebimento/i }).click()
    await expect(page.locator('.p-toast')).toContainText('unidade diferente da última compra', { timeout: 20000 })
    await page.screenshot({ path: SHOT + '06_entrada_caixa_para_compras.png', fullPage: true })
    await expect.poll(async () => (await nota(id3)).recebida_em !== null, { timeout: 20000 }).toBe(true)
    expect((await nota(id3)).status).toBe('pronta')
    expect(await entradas(n3)).toHaveLength(0)

    // Monitor: a nota da caixa aparece "Para processar" com a marca da loja (o Compras resolve a unidade)
    await page.goto('/app'); await page.waitForTimeout(1500)
    await abrirTela(page, 'Fiscal', 'Monitor NF-e')
    await page.locator('.tb2-unit').click()
    await page.locator('.tb2-unit-pop li').filter({ hasText: loja.nome }).first().click()
    await page.getByPlaceholder('Nº da NF, valor ou fornecedor…').fill(n3)
    const linha = page.locator('tr').filter({ hasText: n3 })
    await expect(linha).toBeVisible({ timeout: 20000 })
    await expect(linha.locator('[data-sit="pronta"]')).toBeVisible()
    await expect(page.locator('.sit-chip').filter({ hasText: 'A receber' })).toBeVisible()
    await expect(page.locator('.sit-chip').filter({ hasText: 'Conferida' })).toHaveCount(0)
    await page.screenshot({ path: SHOT + '07_monitor_caixa_para_processar.png', fullPage: true })
    expect(erros).toEqual([])
  })
})
