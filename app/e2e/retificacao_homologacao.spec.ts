import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import { login, abrirTela, temCredenciais } from './helpers'

// E2.8 p2 · HOMOLOGAÇÃO da tela "Retificação de Lançamentos" (SÓ tenant de Testes).
// Pré-requisito (SQL do dono): item "TESTE_RETIF_TELA Item" com 10 × R$ 5 + 8 × R$ 50 pelo motor nas Lojas Teste 1 e 2,
// e permissão temporária "Retificar lançamentos" do robô SÓ na Loja Teste 2.
//  RETIF_HOMOL=1  → robô administrador: bloqueio fora do Kardex · recusa na loja sem permissão (nada gravado) ·
//                   confirmação na loja com permissão (grava) · lançamento já retificado fica travado
//  RETIF_LEITURA=1 → robô no grupo Leitura Teste: tela só para ver, sem Simular/Confirmar
const ITEM = process.env.RETIF_ITEM || 'TESTE_RETIF_TELA Item'
const L1 = 'Loja Teste 1 (Matriz)'
const L2 = 'Loja Teste 2 (Filial)'
const DIR = process.env.RETIF_DIR || 'e2e-evidencias/retificacao_homol/'
const L1_ID = '4f0f604a-b378-438f-a058-e9d67db48fe0'
// só URL e chave PUBLICÁVEL do app (as mesmas do navegador)
const ENV: Record<string, string> = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => /^VITE_SUPA_(URL|KEY)=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]))

async function abrir(page: Page) {
  await login(page)
  await abrirTela(page, 'Estoque', 'Retificação de Lançamentos', 'Ajustes')
  await expect(page.locator('.rt-aviso').first()).toBeVisible()
}
async function escolher(page: Page, ph: RegExp, nome: string) {
  await page.keyboard.press('Escape')
  const btn = page.locator('.adj-fg').filter({ has: page.locator('label', { hasText: ph }) }).locator('.ass-btn').first()
  await btn.scrollIntoViewIfNeeded(); await btn.click()
  const q = page.locator('.ass-q'); await expect(q).toBeVisible({ timeout: 10000 })
  await q.fill(nome.replace(/ \(.*\)$/, ''))
  await page.locator('.ass-opt').filter({ hasText: nome }).first().click()
  await expect(btn).toHaveText(nome)
}
async function marcarPrecoErrado(page: Page, custo: string) {
  const linha = page.locator('.cm-grid tbody tr').filter({ hasText: 'Entrada manual' }).filter({ hasText: 'R$ 50' }).first()
  await linha.locator('input[type=checkbox]').check()
  const c = linha.locator('td').nth(7).locator('input')
  await c.fill(custo); await c.blur()
}
const efeito = (page: Page) => page.locator('.adj-card').filter({ hasText: 'Efeito simulado' })

test.describe('retificação · administrador', () => {
  test.skip(!temCredenciais || !process.env.RETIF_HOMOL, 'rodar com RETIF_HOMOL=1 após a preparação')

  test('bloqueio, recusa sem permissão, confirmação e trava do já retificado', async ({ page }) => {
    await abrir(page)

    // 1. lançamento gravado fora do motor (Abacate, Loja Teste 2): bloqueado, Confirmar desligado
    await escolher(page, /Loja/, L2); await escolher(page, /Insumo/, 'Abacate')
    const ab = page.locator('.cm-grid tbody tr').filter({ hasText: 'Entrada manual' }).filter({ hasText: '09/12/2026' }).first()
    await ab.locator('input[type=checkbox]').check()
    await ab.locator('td').nth(7).locator('input').fill('1,23')
    await page.getByRole('button', { name: 'Simular' }).click()
    await expect(efeito(page).getByText(/fora do motor de estoque/)).toBeVisible({ timeout: 20000 })
    await expect(efeito(page).locator('.rt-tag.err')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirmar retificação' })).toBeDisabled()
    await efeito(page).screenshot({ path: DIR + '1_bloqueio_fora_kardex.png' })

    // 2. Loja Teste 1 (sem a permissão especial): simula, mas confirmar é recusado pelo banco
    await escolher(page, /Loja/, L1); await escolher(page, /Insumo/, ITEM)
    await marcarPrecoErrado(page, '5')
    await page.getByRole('button', { name: 'Simular' }).click()
    await expect(efeito(page).locator('.rt-tag.ok')).toBeVisible({ timeout: 20000 })
    await expect(efeito(page).locator('.rt-kpis b', { hasText: 'R$ 25,00 → R$ 5,00' })).toBeVisible()
    // a tela avisa e não deixa confirmar nesta loja
    await expect(page.locator('.rt-aviso.warn').filter({ hasText: 'não tem a permissão especial' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirmar retificação' })).toBeDisabled()
    await page.screenshot({ path: DIR + '2_loja_sem_permissao.png', fullPage: true })
    // outro caminho: chamando o banco direto com o login do robô, a gravação também é recusada
    const direto = await page.evaluate(async ({ url, key, item, loja }) => {
      const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token'))!
      const tok = JSON.parse(localStorage.getItem(k)!).access_token as string
      const h = { apikey: key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }
      const get = async (q: string) => (await (await fetch(url + '/rest/v1/' + q, { headers: h })).json())[0]
      const ins = await get('insumos?select=id,tenant_id&nome=eq.' + encodeURIComponent(item))
      const ent = await get('entradas_estoque?select=id&insumo_id=eq.' + ins.id + '&loja_id=eq.' + loja + '&custo_unitario=eq.50')
      const p = { tenant_id: ins.tenant_id, loja_id: loja, insumo_id: ins.id, itens: [{ tabela: 'entradas_estoque', id: ent.id, custo_unitario: 5 }] }
      const sim = await (await fetch(url + '/rest/v1/rpc/simular_retificacao', { method: 'POST', headers: h, body: JSON.stringify({ p }) })).json()
      const r = await fetch(url + '/rest/v1/rpc/retificar_lancamentos', { method: 'POST', headers: h, body: JSON.stringify({ p: { ...p, motivo: 'TESTE_RETIF_TELA chamada direta sem permissão', assinatura: sim.assinatura } }) })
      return { simOk: !!sim.ok, status: r.status, corpo: await r.text() }
    }, { url: ENV.VITE_SUPA_URL, key: ENV.VITE_SUPA_KEY, item: ITEM, loja: L1_ID })
    expect(direto.simOk).toBe(true)
    expect(direto.status).toBeGreaterThanOrEqual(400)
    expect(direto.corpo).toMatch(/permissão especial/)

    // 3. Loja Teste 2 (com a permissão): confirma e grava
    await escolher(page, /Loja/, L2); await escolher(page, /Insumo/, ITEM)
    await marcarPrecoErrado(page, '5')
    await page.getByRole('button', { name: 'Simular' }).click()
    await expect(efeito(page).locator('.rt-tag.ok')).toBeVisible({ timeout: 20000 })
    await efeito(page).screenshot({ path: DIR + '3_simulado_loja2.png' })
    await page.getByPlaceholder(/O que estava errado/).fill('TESTE_RETIF_TELA preço da caixa digitado como preço do kg')
    await page.getByPlaceholder(/Documento que comprova/).fill('nota de homologação')
    await page.getByRole('button', { name: 'Confirmar retificação' }).click()
    await expect(page.locator('.toast').filter({ hasText: 'Retificação gravada' })).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: DIR + '4_gravado.png', fullPage: true })

    // 4. histórico mostra a retificação; o lançamento original fica travado (já retificado)
    const hist = page.locator('.adj-card').filter({ hasText: 'Histórico de Retificações' })
    await expect(hist.getByText('TESTE_RETIF_TELA preço da caixa digitado como preço do kg').first()).toBeVisible({ timeout: 20000 })
    await escolher(page, /Insumo/, 'Abacate'); await escolher(page, /Insumo/, ITEM)
    const orig = page.locator('.cm-grid tbody tr').filter({ hasText: 'já estornada ou retificada' }).first()
    await expect(orig).toBeVisible({ timeout: 20000 })
    await expect(orig.locator('input[type=checkbox]')).toBeDisabled()
    await hist.screenshot({ path: DIR + '5_historico.png' })
  })
})

test.describe('retificação · leitura', () => {
  test.skip(!temCredenciais || !process.env.RETIF_LEITURA, 'rodar com RETIF_LEITURA=1 com o robô no grupo Leitura Teste')

  test('usuário de leitura só vê: sem Simular e sem Confirmar', async ({ page }) => {
    await abrir(page)
    await expect(page.getByText('Somente leitura')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Simular' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Confirmar retificação' })).toHaveCount(0)
    await page.screenshot({ path: DIR + '6_leitura.png', fullPage: true })
  })
})
