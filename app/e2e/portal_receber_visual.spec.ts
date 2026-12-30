import { test, expect, type Page, type Route } from '@playwright/test'
import { login, temCredenciais } from './helpers'

// Visual da conferência "Receber mercadoria" (Portal). NÃO grava nada: as consultas da tela são
// respondidas no próprio navegador com dados ilustrativos (nota, itens, vínculos). O login é o do robô.
test.skip(!temCredenciais, 'sem credenciais E2E')
const SHOT = 'e2e-evidencias/recebimento_visual/'
const CNPJ = '11222333000144'
const INS = [
  ['i1', 'Arroz Japonês', 'kg', 5, 18], ['i2', 'Peixe Branco', 'kg', 1, 5.3], ['i3', 'Kani', 'kg', 1, 3], ['i4', 'Ajinomoto', 'kg', 1, 1],
  ['i5', 'Gergelim Mix', 'kg', 1, 1], ['i6', 'Alga (Nori)', 'un', 50, 15], ['i7', 'Gengibre', 'kg', 1, 10],
] as const

async function simular(page: Page, modo: 'confirma' | 'sim') {
  const json = (r: Route, body: unknown) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-99/*' }, body: JSON.stringify(body) })
  await page.route('**/rest/v1/parametros*', (r) => {
    const u = decodeURIComponent(r.request().url())
    if (u.includes('recebimento_portal')) return json(r, [{ valor: modo, chave: 'recebimento_portal', modulo: 'estoque' }])
    if (u.includes('receb_sem_conferencia')) return json(r, [])
    return r.continue()
  })
  await page.route('**/rest/v1/nfe_recebidas*', (r) => json(r, [{ id: 'n1', numero: '4519', serie: '001', cnpj_emitente: CNPJ, nome_emitente: 'FORTALEZA CAMARÕES COMÉRCIO DE PEIXES LTDA', data_emissao: '2026-12-28T10:00:00-04:00', valor_total: 2290.37 }]))
  await page.route('**/rest/v1/nfe_itens*', (r) => json(r, INS.map(([id, nome, , , q], k) => ({ id: 'it' + k, descricao_nfe: nome.toUpperCase(), codigo_item_fornecedor: 'C' + k, quantidade: q, unidade_nfe: 'UN', valor_unitario: 10, vinculacao_id: 'v' + id }))))
  await page.route('**/rest/v1/insumos*', (r) => json(r, INS.map(([id, nome, un]) => ({ id, nome, unidade_medida: un }))))
  await page.route('**/rest/v1/insumo_fornecedores*', (r) => json(r, INS.map(([id, , , f], k) => ({ id: 'v' + id, insumo_id: id, fornecedor_id: 'f1', codigo_fornecedor: 'C' + k, qtd_por_embalagem: f }))))
  await page.route('**/rest/v1/fornecedores*', (r) => json(r, [{ id: 'f1', cnpj: CNPJ }]))
}

async function abrirConferencia(page: Page) {
  await page.goto('/portal-lojas')
  const nav = page.locator('.p-navitem').filter({ hasText: 'Receber Mercadoria' }).first()
  if (!(await nav.isVisible({ timeout: 8000 }).catch(() => false))) { const h = page.locator('.p-hamb'); if (await h.isVisible().catch(() => false)) await h.click() }
  if (!(await nav.isVisible({ timeout: 3000 }).catch(() => false))) await page.locator('.p-navitem').filter({ hasText: 'Operações' }).first().click()
  await page.locator('.p-navitem').filter({ hasText: 'Receber Mercadoria' }).first().click()
  await page.locator('tr').filter({ hasText: '4519' }).getByRole('button', { name: /Receber/ }).click()
  await expect(page.locator('table.prec-tbl tbody tr')).toHaveCount(7, { timeout: 20000 })
}

test('desktop — mesmo tamanho da referência', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1428, height: 692 } })
  const page = await ctx.newPage()
  await simular(page, 'confirma')
  await login(page)
  await abrirConferencia(page)
  await page.locator('table.prec-tbl tbody tr').nth(1).locator('input').first().focus()
  await page.waitForTimeout(400)
  await page.locator('.p-main').screenshot({ path: SHOT + 'desktop.png' })
  // divergência: a observação passa a ser obrigatória e a diferença fica destacada
  await page.locator('table.prec-tbl tbody tr').nth(2).locator('input').first().fill('2')
  await page.locator('table.prec-tbl tbody tr').nth(2).getByLabel('Observação').focus()
  await page.waitForTimeout(300)
  await page.locator('.p-main').screenshot({ path: SHOT + 'desktop_divergencia.png' })
  await ctx.close()
})

test('celular', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 844 }, hasTouch: true })
  const page = await ctx.newPage()
  await simular(page, 'confirma')
  await login(page)
  await abrirConferencia(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: SHOT + 'celular.png' })
  await page.locator('.prec-wrap').evaluate((el) => { el.scrollLeft = el.scrollWidth })
  await page.waitForTimeout(300)
  await page.screenshot({ path: SHOT + 'celular_rolado.png' })
  await ctx.close()
})
