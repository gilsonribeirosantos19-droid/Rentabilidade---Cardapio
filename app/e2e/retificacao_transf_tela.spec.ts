import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import { login, abrirTela, temCredenciais } from './helpers'

// E2.8 · HOMOLOGAÇÃO das telas com a correção EM CADEIA da transferência (SÓ tenant de Testes).
// Pré-requisito (SQL do dono): item "TESTE_RETIF_TRANSF Item" — Loja 1: 10 × R$ 10 + 8 × R$ 50 (preço errado),
// transferência de 6 kg L1 → L2 em 23/12, compra de 10 × R$ 30 na Loja 2; permissões temporárias do robô nas Lojas 1 e 2.
//  RETIF_TRANSF=1 → simula e confirma na Retificação · Saídas e Entradas mostram original × corrigido · estorno travado
const ITEM = 'TESTE_RETIF_TRANSF Item'
const L1 = 'Loja Teste 1 (Matriz)'
const DIR = 'e2e-evidencias/retificacao_transf/'
const ENV: Record<string, string> = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => /^VITE_SUPA_(URL|KEY)=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]))

async function escolher(page: Page, ph: RegExp, nome: string) {
  await page.keyboard.press('Escape')
  const btn = page.locator('.adj-fg').filter({ has: page.locator('label', { hasText: ph }) }).locator('.ass-btn').first()
  await btn.scrollIntoViewIfNeeded(); await btn.click()
  const q = page.locator('.ass-q'); await expect(q).toBeVisible({ timeout: 10000 })
  await q.fill(nome.replace(/ \(.*\)$/, ''))
  await page.locator('.ass-opt').filter({ hasText: nome }).first().click()
  await expect(btn).toHaveText(nome)
}
async function mesAnterior(page: Page) {
  await page.locator('.psel-btn:visible').first().click()
  await page.locator('.psel-pop .psel-opt').filter({ hasText: 'Mês Anterior' }).first().click()
}
const efeito = (page: Page) => page.locator('.adj-card').filter({ hasText: 'Efeito simulado' })

test.describe('retificação em cadeia · telas', () => {
  test.skip(!temCredenciais || !process.env.RETIF_TRANSF, 'rodar com RETIF_TRANSF=1 após a preparação')

  test('simula, confirma e mostra original × corrigido; estorno travado', async ({ page }) => {
    fs.mkdirSync(DIR, { recursive: true })
    await login(page)

    if (!process.env.RETIF_SO_TELAS) {
    // 1. Retificação: simulação mostra a transferência e o efeito por loja
    await abrirTela(page, 'Estoque', 'Retificação de Lançamentos', 'Ajustes')
    await expect(page.locator('.rt-aviso').first()).toBeVisible()
    await escolher(page, /Loja/, L1); await escolher(page, /Insumo/, ITEM)
    const linha = page.locator('.cm-grid tbody tr').filter({ hasText: 'Entrada manual' }).filter({ hasText: 'R$ 50' }).first()
    await linha.locator('input[type=checkbox]').check()
    const c = linha.locator('td').nth(7).locator('input'); await c.fill('5'); await c.blur()
    await page.getByRole('button', { name: 'Simular' }).click()
    await expect(efeito(page).locator('.rt-tag.ok')).toBeVisible({ timeout: 20000 })
    await expect(efeito(page).locator('.rt-kpis b', { hasText: 'R$ 27,7778 → R$ 7,7778' })).toBeVisible()
    await expect(page.getByText('Transferências depois da data')).toBeVisible()
    await expect(page.getByText('Efeito por loja')).toBeVisible()
    await expect(efeito(page).getByText(/Loja Teste 1 \(Matriz\) → Loja Teste 2 \(Filial\)/).first()).toBeVisible()
    await page.screenshot({ path: DIR + '1_simulacao_cadeia.png', fullPage: true })

    // 2. confirma: grava a cadeia
    await page.getByPlaceholder(/O que estava errado/).fill('TESTE_RETIF_TRANSF preço da caixa digitado como preço do kg')
    await page.getByPlaceholder(/Documento que comprova/).fill('nota de homologação')
    await page.getByRole('button', { name: 'Confirmar retificação' }).click()
    await expect(page.locator('.toast').filter({ hasText: 'transferência(s) corrigida(s) em cadeia' })).toBeVisible({ timeout: 30000 })
    const hist = page.locator('.adj-card').filter({ hasText: 'Histórico de Retificações' })
    await expect(hist.locator('.rt-tag.ok', { hasText: 'em cadeia' }).first()).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: DIR + '2_gravado_historico.png', fullPage: true })

    }
    // 3. Saídas (Loja 1): a transferência aparece uma vez, com "Custo corrigido" no lugar do botão de estorno
    await abrirTela(page, 'Estoque', 'Saídas', 'Lançamentos')
    await mesAnterior(page)
    await page.locator('input[placeholder="Insumo ou código..."]:visible').fill('TESTE_RETIF_TRANSF')
    const sai = page.locator('table tbody tr:visible').filter({ hasText: ITEM })
    await expect(sai).toHaveCount(1, { timeout: 20000 })
    await expect(sai.locator('.badge-pill', { hasText: 'Custo corrigido' })).toBeVisible()
    await expect(sai.locator('button[title^="Estornar"]')).toHaveCount(0)
    await sai.locator('button[title="Ver detalhes"]').click()
    const mS = page.locator('.modal').filter({ hasText: 'Saída' })
    await expect(mS.getByText('Custo original (gravado na transferência)')).toBeVisible()
    await expect(mS.getByText(/R\$ 27,78(?!\d)|R\$ 27,7778/).first()).toBeVisible()
    await expect(mS.getByText(/R\$ 7,78(?!\d)|R\$ 7,7778/).first()).toBeVisible()
    await mS.screenshot({ path: DIR + '3_saida_detalhe.png' })
    await page.keyboard.press('Escape'); await page.locator('.ov').click({ position: { x: 5, y: 5 } }).catch(() => {})

    // 4. Entradas (Loja 2): a entrada da transferência aparece como "Transf. · custo corrigido"
    await abrirTela(page, 'Estoque', 'Entradas', 'Lançamentos')
    await mesAnterior(page)
    await page.locator('input[placeholder="Insumo ou código..."]:visible').fill('TESTE_RETIF_TRANSF')
    const ent = page.locator('table tbody tr:visible').filter({ hasText: 'Transf. · custo corrigido' })
    await expect(ent).toHaveCount(1, { timeout: 20000 })
    await ent.locator('button[title="Ver detalhes"]').click()
    const mE = page.locator('.modal').filter({ hasText: 'Entrada' })
    await expect(mE.getByText(/R\$ 27,78(?!\d)|R\$ 27,7778/).first()).toBeVisible()
    await expect(mE.getByText(/R\$ 7,78(?!\d)|R\$ 7,7778/).first()).toBeVisible()
    await mE.screenshot({ path: DIR + '4_entrada_detalhe.png' })
    await page.screenshot({ path: DIR + '5_entradas_lista.png', fullPage: true })

    // 5. estorno da transferência corrigida: recusado pelo banco mesmo chamado direto (robô TEM a permissão de estornar)
    const direto = await page.evaluate(async ({ url, key, item }) => {
      const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token'))!
      const tok = JSON.parse(localStorage.getItem(k)!).access_token as string
      const h = { apikey: key, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }
      const ins = (await (await fetch(url + '/rest/v1/insumos?select=id&nome=eq.' + encodeURIComponent(item), { headers: h })).json())[0]
      const tr = (await (await fetch(url + '/rest/v1/transferencias_estoque?select=id&insumo_id=eq.' + ins.id, { headers: h })).json())[0]
      const r = await fetch(url + '/rest/v1/rpc/estornar_transferencia', { method: 'POST', headers: h, body: JSON.stringify({ p: { transferencia_id: tr.id, motivo: 'TESTE_RETIF_TRANSF estorno da transferência corrigida', chave: crypto.randomUUID() } }) })
      return { status: r.status, corpo: await r.text() }
    }, { url: ENV.VITE_SUPA_URL, key: ENV.VITE_SUPA_KEY, item: ITEM })
    expect(direto.status).toBeGreaterThanOrEqual(400)
    expect(direto.corpo).toMatch(/não pode ser estornada/)
    expect(direto.corpo).toMatch(/Procure o administrador para analisar a correção da transferência/)
    fs.writeFileSync(DIR + '6_estorno_recusado.txt', direto.corpo)
  })
})
