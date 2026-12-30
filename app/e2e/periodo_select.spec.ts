import { test, expect, type Page } from '@playwright/test'
import { login, abrirTela, temCredenciais } from './helpers'

// Seletor de período padrão (PeriodoSelect): abre o seletor em cada tela, confere nomes/✓/sem busca e tira a captura.
// Só leitura (robô, tenant de Testes): abrir e escolher período não grava nada.
test.skip(!temCredenciais, 'sem credenciais E2E')
const SHOT = 'e2e-evidencias/periodo/'
const PROIBIDOS = ['Mês Atual', 'Mês Anterior', 'Digite para buscar']

const TELAS: [string, string, string | undefined, string][] = [
  ['Fiscal', 'Monitor NF-e', undefined, '01_monitor_nfe'],
  ['Fiscal', 'Entradas Processadas', undefined, '02_entradas_processadas'],
  ['Estoque', 'Entradas', 'Lançamentos', '03_entradas'],
  ['Estoque', 'Saídas', 'Lançamentos', '04_saidas'],
  ['Estoque', 'Movimentação', 'Consultas', '05_movimentacao'],
  ['Estoque', 'Kardex', 'Consultas', '06_kardex'],
  ['Estoque', 'Histórico de Custos', 'Relatórios', '07_historico_custos'],
  ['Estoque', 'Inflação', 'Análises', '08_inflacao'],
  ['Estoque', 'Exceções de Estoque', 'Auditoria', '09_excecoes'],
  ['Compras', 'Pedidos de Compra', undefined, '10_compras'],
  ['Gestão', 'CMV Teórico × Real', undefined, '11_cmv'],
  ['Gestão', 'Orçamento', 'DRE de Compras', '12_dre_orcamento'],
  ['Gestão', 'Impacto na Margem', undefined, '13_impacto'],
  ['PDV', 'Faturamento', undefined, '14_faturamento'],
  ['Produção', 'Monitor de Produção', 'Planejar', '15_monitor_producao'],
]

async function conferirAberto(page: Page, nome: string) {
  const btn = page.locator('.psel-btn:visible').first()
  await expect(btn).toBeVisible({ timeout: 20000 })
  if (nome === '01_monitor_nfe' || nome === '05_movimentacao') { const bar = page.locator('.f1:visible, .ds-filterbar:visible').first(); await page.waitForTimeout(800); await bar.screenshot({ path: SHOT + nome + '_barra.png' }).catch(() => {}) }
  await btn.click()
  const pop = page.locator('.psel-pop')
  await expect(pop).toBeVisible()
  await page.waitForTimeout(300)
  const txt = await pop.innerText()
  for (const p of PROIBIDOS) expect(txt, `${nome}: não pode ter "${p}"`).not.toContain(p)
  await expect(pop.locator('input')).toHaveCount(0)                // sem busca
  await expect(pop.locator('.psel-opt.sel svg')).toHaveCount(1)    // ✓ na selecionada
  const box = await btn.boundingBox(); const pb = await pop.boundingBox()
  if (box && pb) {
    const x = Math.max(0, Math.min(box.x, pb.x) - 24), y = Math.max(0, box.y - 40)
    await page.screenshot({ path: SHOT + nome + '.png', clip: { x, y, width: Math.max(box.width, pb.width) + 48, height: pb.y + pb.height - y + 24 } })
  }
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  return txt.split('\n').map((s) => s.trim()).filter(Boolean).join(' · ')
}

test('ERP: seletores de período no padrão', async ({ page }) => {
  test.setTimeout(600000)
  await login(page)
  const rel: string[] = []
  for (const [mod, tela, grupo, nome] of TELAS) {
    try { await abrirTela(page, mod, tela, grupo); rel.push(`${tela}: ${await conferirAberto(page, nome)}`) }
    catch (e) { rel.push(`${tela}: FALHOU ${String(e).split('\n')[0].slice(0, 160)}`) }
  }
  console.log('PERIODO_ERP\n' + rel.join('\n'))
  expect(rel.filter((r) => r.includes('FALHOU'))).toEqual([])
})

test('teclado: abre com seta, navega e escolhe com Enter (Kardex)', async ({ page }) => {
  await login(page)
  await abrirTela(page, 'Estoque', 'Kardex', 'Consultas')
  const btn = page.locator('.psel-btn:visible').first()
  const antes = (await btn.innerText()).trim()
  await btn.focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.psel-pop')).toBeVisible()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.locator('.psel-pop')).toHaveCount(0)
  await expect(btn).toBeFocused()
  const depois = (await btn.innerText()).trim()
  console.log('TECLADO ' + antes + ' → ' + depois)
  expect(depois).not.toBe(antes)
})

test('Portal no celular: Estoque e Solicitação', async ({ browser }) => {
  test.setTimeout(240000)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  await login(page)
  await page.goto('/portal-lojas')
  const sel = page.getByLabel('Loja')
  if (await sel.isVisible({ timeout: 8000 }).catch(() => false)) await sel.selectOption({ index: 1 }).catch(() => {})
  const rel: string[] = []
  for (const [aba, nome] of [['Inventário', '20_portal_inventario_celular'], ['Estoque', '21_portal_estoque_celular'], ['Compras', '22_portal_solicitacao_celular']] as const) {
    try {
      await page.getByRole('navigation').last().getByRole('button', { name: aba, exact: true }).tap()
      const btn = page.locator('.psel-btn:visible').first()
      if (aba === 'Compras' && !(await btn.isVisible({ timeout: 8000 }).catch(() => false))) { rel.push('Compras: sem solicitações no histórico do Testes (o filtro só aparece com histórico)'); continue }
      await expect(btn).toBeVisible({ timeout: 20000 })
      await btn.scrollIntoViewIfNeeded()
      await btn.tap()
      await expect(page.locator('.psel-pop')).toBeVisible()
      await page.waitForTimeout(300)
      await page.screenshot({ path: SHOT + nome + '.png' })
      rel.push(`${aba}: ${(await page.locator('.psel-pop').innerText()).split('\n').map((s) => s.trim()).filter(Boolean).join(' · ')}`)
      await page.locator('.psel-opt').last().tap()
      await expect(page.locator('.psel-pop')).toHaveCount(0)
    } catch (e) { rel.push(`${aba}: FALHOU ${String(e).split('\n')[0].slice(0, 160)}`) }
  }
  console.log('PERIODO_PORTAL\n' + rel.join('\n'))
  await ctx.close()
  expect(rel.filter((r) => r.includes('FALHOU'))).toEqual([])
})
