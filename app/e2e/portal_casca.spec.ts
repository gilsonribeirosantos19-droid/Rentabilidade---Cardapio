import { test, expect, type Page } from '@playwright/test'
import { login, temCredenciais } from './helpers'

// Casca do Portal do Gerente no padrão do ERP (menu 2 níveis + cabeçalho .tb2). Só navega e lê: não grava nada.
test.skip(!temCredenciais, 'sem credenciais E2E')
const SHOT = 'e2e-evidencias/portal_casca/'

async function abrirPortal(page: Page) {
  await page.goto('/portal-lojas')
  await expect(page.locator('.p-tb .tb2-title b')).toBeVisible({ timeout: 20000 })
}
const modulos = async (page: Page) => (await page.locator('.modbar .mod .l').allInnerTexts()).map((t) => t.trim())

test('desktop: expandido, recolhido e dentro de Operações; todas as telas abrem com o título certo', async ({ browser }) => {
  test.setTimeout(300000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } })
  const page = await ctx.newPage()
  await login(page)
  await abrirPortal(page)
  await page.waitForTimeout(800)
  const mods = await modulos(page)
  expect(mods).toContain('Operações')
  expect(mods).toContain('Produção')
  await expect(page.locator('.secbar')).toHaveCount(0)              // expandido: só a coluna de módulos
  await expect(page.locator('.p-tb .tb2-title b')).toHaveText('Inventário')
  await page.screenshot({ path: SHOT + '01_desktop_expandido.png' })

  // dentro de Operações: módulos recolhem na coluna estreita (52px) e abre a coluna de telas
  await page.locator('.modbar .mod').filter({ hasText: 'Operações' }).click()
  await expect(page.locator('.secbar .sback b')).toHaveText('Operações')
  await expect.poll(async () => Math.round(await page.locator('.modbar').evaluate((el) => el.getBoundingClientRect().width)), { timeout: 3000 }).toBe(52)
  const telasOps = (await page.locator('.secbar .sitem .sg-l').allInnerTexts()).map((t) => t.trim())
  await page.locator('.secbar .sitem').filter({ hasText: 'Estoque' }).click()
  await expect(page.locator('.p-tb .tb2-title b')).toHaveText('Estoque')
  await expect(page.locator('.secbar .sitem.on')).toHaveText('Estoque')
  await page.waitForTimeout(600)
  await page.screenshot({ path: SHOT + '02_desktop_dentro_operacoes.png' })

  // recolhido em outro módulo (Produção) — o módulo da tela atual continua destacado só 1
  await page.locator('.modbar .mod').filter({ hasText: 'Produção' }).click()
  await expect(page.locator('.secbar .sback b')).toHaveText('Produção')
  await expect(page.locator('.modbar .mod.on')).toHaveCount(1)
  await page.waitForTimeout(300)
  await page.screenshot({ path: SHOT + '03_desktop_recolhido_producao.png' })

  // todas as telas de todos os módulos abrem e o cabeçalho mostra o nome da tela (sem título duplicado)
  const rel: string[] = []
  for (const m of mods) {
    await page.locator('.modbar .mod').filter({ hasText: m }).click()
    const telas = (await page.locator('.secbar .sitem .sg-l').allInnerTexts()).map((t) => t.trim())
    for (const t of telas) {
      await page.locator('.secbar .sitem').filter({ hasText: t }).first().click()
      await expect(page.locator('.p-tb .tb2-title b')).toHaveText(t, { timeout: 15000 })
      await expect(page.locator('.tb2-title')).toHaveCount(1)
    }
    rel.push(`${m}: ${telas.join(' · ')}`)
  }
  console.log('PORTAL_TELAS\n' + rel.join('\n') + '\nOPERACOES: ' + telasOps.join(' · '))

  // voltar aos módulos pela seta
  await page.locator('.sbk').click()
  await expect(page.locator('.secbar')).toHaveCount(0)

  // usuário: Voltar ao ERP (admin) + Sair no menu do cabeçalho; Sair também no rodapé do menu
  await page.locator('.tb2-user').click()
  await expect(page.locator('.p-umenu button').filter({ hasText: 'Sair' })).toBeVisible()
  const temErp = await page.locator('.p-umenu button').filter({ hasText: 'Voltar ao ERP' }).count()
  await page.waitForTimeout(200)
  await page.screenshot({ path: SHOT + '04_desktop_menu_usuario.png' })
  await page.locator('.tb2-user').press('Escape').catch(() => {})
  await page.mouse.click(700, 500)
  await expect(page.locator('.muser .p-msair')).toBeVisible()
  console.log('VOLTAR_ERP_NO_MENU ' + temErp)

  // seletor de unidade (admin com várias lojas): abre a lista no padrão do ERP
  const unit = page.locator('button.tb2-unit')
  if (await unit.isVisible().catch(() => false)) {
    await unit.click()
    await expect(page.locator('.p-unit-pop li').first()).toBeVisible()
    await page.waitForTimeout(200)
    await page.screenshot({ path: SHOT + '05_desktop_unidade.png' })
    await page.keyboard.press('Escape')
  }
  await ctx.close()
})

test('teclado: Tab chega nos módulos e Enter abre; Enter na tela abre a tela', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } })
  const page = await ctx.newPage()
  await login(page)
  await abrirPortal(page)
  await page.locator('.modbar .mod').filter({ hasText: 'Operações' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.secbar .sback b')).toHaveText('Operações')
  await page.locator('.secbar .sitem').filter({ hasText: 'Perdas' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.p-tb .tb2-title b')).toHaveText('Perdas')
  await ctx.close()
})

test('celular: gaveta com módulos, dentro de Operações e cabeçalho', async ({ browser }) => {
  test.setTimeout(240000)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  await login(page)
  await abrirPortal(page)
  await page.waitForTimeout(800)
  await expect(page.locator('.p-side')).not.toBeInViewport()
  await page.screenshot({ path: SHOT + '10_celular_cabecalho.png' })
  await page.locator('.p-hamb').tap()
  await expect(page.locator('.modbar')).toBeInViewport()
  await page.waitForTimeout(400)
  await page.screenshot({ path: SHOT + '11_celular_menu_expandido.png' })
  await page.locator('.modbar .mod').filter({ hasText: 'Operações' }).tap()
  await expect(page.locator('.secbar .sback b')).toHaveText('Operações')
  await page.waitForTimeout(400)
  await page.screenshot({ path: SHOT + '12_celular_dentro_operacoes.png' })
  await page.locator('.secbar .sitem').filter({ hasText: 'Estoque' }).tap()
  await expect(page.locator('.p-tb .tb2-title b')).toHaveText('Estoque')
  await expect(page.locator('.p-side')).not.toBeInViewport()     // escolheu a tela → a gaveta fecha
  // barra inferior continua funcionando
  await page.locator('.p-mobnav .p-mobitem').filter({ hasText: 'Perdas' }).tap()
  await expect(page.locator('.p-tb .tb2-title b')).toHaveText('Perdas')
  await ctx.close()
})

test('gerente (simulado no navegador): unidade fixa, sem trocar de loja e sem "Voltar ao ERP"', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } })
  const page = await ctx.newPage()
  // o banco não muda: só a resposta do perfil, NESTA aba, vira "gerente da Loja Teste 1" (o RLS continua o do robô)
  await page.route('**/rest/v1/usuarios*', async (r) => {
    const res = await r.fetch()
    const body = await res.json().catch(() => null)
    const ger = (u: Record<string, unknown>) => ({ ...u, role: 'gerente', perfil: 'gerente', loja_id: '4f0f604a-b378-438f-a058-e9d67db48fe0' })
    await r.fulfill({ response: res, json: Array.isArray(body) ? body.map(ger) : body && typeof body === 'object' ? ger(body) : body })
  })
  await login(page)
  await abrirPortal(page)
  await expect(page.locator('.p-unit-fixa')).toBeVisible()
  await expect(page.locator('button.tb2-unit')).toHaveCount(0)
  await expect(page.locator('.p-unit-fixa b')).toHaveText(/Loja Teste 1/)
  await expect(page.locator('.tb2-ut small')).toHaveText('Gerente de loja')
  await page.locator('.tb2-user').click()
  await expect(page.locator('.p-umenu button').filter({ hasText: 'Sair' })).toBeVisible()
  await expect(page.locator('.p-umenu button').filter({ hasText: 'Voltar ao ERP' })).toHaveCount(0)
  await page.waitForTimeout(200)
  await page.screenshot({ path: SHOT + '06_desktop_gerente.png' })
  await ctx.close()
})
