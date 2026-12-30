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

const NOTAS: [string, string, string, string, number][] = [
  ['97412', '001', 'PROTEINA COMERCIO DE CARNES E FRIOS LTDA.', '2026-12-29', 473.42], ['3333', '001', '42488386 MIKAEL BERNARDO DE SOUZA', '2026-12-29', 306.2],
  ['242316', '003', 'RCI COMERCIO DE PRODUTOS ALIMENTICIOS LTDA - EPP', '2026-12-28', 450], ['4519', '001', 'FORTALEZA CAMAROES COMERCIO DE PEIXES LTDA', '2026-12-28', 2290.37],
  ['17284', '001', 'V H DE OLIVEIRA BOTELHO', '2026-12-28', 95], ['22961', '003', 'BELO FRUTO HORTIFRUTI LTDA ME', '2026-12-28', 618.99],
  ['31150', '001', 'V S COMERCIO VAREJISTA DE MERCADORIA LTDA', '2026-12-28', 1710.05], ['82', '001', 'D. BENDAHAN DA SILVA LTDA', '2026-12-26', 489],
  ['4477', '001', 'FORTALEZA CAMAROES COMERCIO DE PEIXES LTDA', '2026-12-19', 1042.2], ['715880', '001', 'DISTRIBUIDORA FARIAS LTDA.', '2026-12-15', 290],
  ['418', '001', 'SARAIVA NORTE PRODUTOS ALIMENTICIOS LTDA', '2026-12-07', 4054.62],
]

async function simular(page: Page, modo: 'confirma' | 'sim') {
  const json = (r: Route, body: unknown) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-99/*' }, body: JSON.stringify(body) })
  await page.route('**/rest/v1/parametros*', (r) => {
    const u = decodeURIComponent(r.request().url())
    if (u.includes('recebimento_portal')) return json(r, [{ valor: modo, chave: 'recebimento_portal', modulo: 'estoque' }])
    if (u.includes('receb_sem_conferencia')) return json(r, [])
    return r.continue()
  })
  await page.route('**/rest/v1/nfe_recebidas*', (r) => json(r, NOTAS.map(([numero, serie, nome, d, v], k) => ({ id: k === 3 ? 'n1' : 'n' + (k + 10), numero, serie, cnpj_emitente: CNPJ, nome_emitente: nome, data_emissao: d + 'T10:00:00-04:00', valor_total: v }))))
  await page.route('**/rest/v1/nfe_itens*', (r) => json(r, INS.map(([id, nome, , , q], k) => ({ id: 'it' + k, descricao_nfe: nome.toUpperCase(), codigo_item_fornecedor: 'C' + k, quantidade: q, unidade_nfe: 'UN', valor_unitario: 10, vinculacao_id: 'v' + id }))))
  await page.route('**/rest/v1/insumos*', (r) => json(r, INS.map(([id, nome, un]) => ({ id, nome, unidade_medida: un }))))
  await page.route('**/rest/v1/insumo_fornecedores*', (r) => json(r, INS.map(([id, , , f], k) => ({ id: 'v' + id, insumo_id: id, fornecedor_id: 'f1', codigo_fornecedor: 'C' + k, qtd_por_embalagem: f }))))
  await page.route('**/rest/v1/fornecedores*', (r) => json(r, [{ id: 'f1', cnpj: CNPJ }]))
}

async function abrirLista(page: Page) {
  await page.goto('/portal-lojas')
  const nav = page.locator('.p-navitem').filter({ hasText: 'Receber Mercadoria' }).first()
  if (!(await nav.isVisible({ timeout: 8000 }).catch(() => false))) { const h = page.locator('.p-hamb'); if (await h.isVisible().catch(() => false)) await h.click() }
  if (!(await nav.isVisible({ timeout: 3000 }).catch(() => false))) await page.locator('.p-navitem').filter({ hasText: 'Operações' }).first().click()
  await page.locator('.p-navitem').filter({ hasText: 'Receber Mercadoria' }).first().click()
  await expect(page.locator('table.prec-ltbl tbody tr')).toHaveCount(11, { timeout: 20000 })
}
async function abrirConferencia(page: Page) {
  await abrirLista(page)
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

test('listagem — mesmo tamanho da referência', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1428, height: 692 } })
  const page = await ctx.newPage()
  await simular(page, 'confirma')
  await login(page)
  await abrirLista(page)
  const linha = page.locator('table.prec-ltbl tbody tr').nth(3)
  await linha.hover()
  await page.waitForTimeout(300)
  await page.locator('.p-main').screenshot({ path: SHOT + 'lista.png' })
  // teclado: o Tab chega no botão Receber, que fica laranja sólido no foco
  await linha.getByRole('button', { name: 'Receber' }).focus()
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
  await page.mouse.move(5, 680)
  await page.waitForTimeout(200)
  await page.locator('.p-main').screenshot({ path: SHOT + 'lista_foco_teclado.png' })
  await page.keyboard.press('Enter')
  await expect(page.locator('table.prec-tbl tbody tr')).toHaveCount(7, { timeout: 20000 })
  await ctx.close()
})

test('listagem no celular', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 844 }, hasTouch: true })
  const page = await ctx.newPage()
  await simular(page, 'confirma')
  await login(page)
  await abrirLista(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(600)
  await page.screenshot({ path: SHOT + 'lista_celular.png' })
  await ctx.close()
})
