import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// E2.7 (transferência pelo motor) — HOMOLOGAÇÃO DAS TELAS no tenant de TESTES (único com transferência ligada).
// ⚠ GRAVA no tenant de Testes (insumo "TESTE_E27_TELA …", entrada, transferências — registros imutáveis ficam,
// estornados). Só roda com E27_E2E=1. E27_E2E_SEMPERM=1 roda só a tentativa SEM permissão (depois da retirada).

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const ORIGEM = '4f0f604a-b378-438f-a058-e9d67db48fe0'
const DESTINO = 'd6b18dee-f53a-449f-994e-55cf048f105e'
const comPerm = process.env.E27_E2E === '1' && process.env.E27_E2E_SEMPERM !== '1'
const semPerm = process.env.E27_E2E === '1' && process.env.E27_E2E_SEMPERM === '1'
const sufixo = new Date().toISOString().slice(5, 19).replace(/\D/g, '')
const SHOT = 'e2e-evidencias/e27/'

let sb: SupabaseClient
let nomes: Record<string, string> = {}
let ins = ''
const nomeItem = `TESTE_E27_TELA ${sufixo}`

const saldo = async (loja: string) => {
  const { data } = await sb.from('saldo_estoque').select('quantidade,custo_medio').eq('insumo_id', ins).eq('loja_id', loja).maybeSingle()
  return { q: Number(data?.quantidade ?? 0), c: Number(data?.custo_medio ?? 0) }
}
const regs = async () => ((await sb.from('transferencias_estoque').select('id,chave,situacao,quantidade,custo_unitario,valor,saida_id').eq('insumo_id', ins).order('criado_em')).data || []) as
  { id: string; chave: string; situacao: string; quantidade: number; custo_unitario: number; valor: number; saida_id: string }[]

async function escolherLoja(page: Page, nome: string) {
  await page.locator('.tb2-unit').click()
  await page.locator('.tb2-unit-pop li').filter({ hasText: nome }).first().click()
}
async function filtrar(page: Page) { await page.locator('input[placeholder^="Insumo ou c"]').fill(nomeItem) }
async function preencher(page: Page, qtd: string, motivo: string) {
  await page.getByRole('button', { name: 'Nova saída' }).click()
  const modal = page.locator('.modal').filter({ hasText: 'Nova Saída' })
  await modal.locator('.fg').filter({ hasText: 'Insumo *' }).locator('.ass-btn').click()
  await page.locator('.ass-q').fill(nomeItem)
  await page.locator('.ass-opt').filter({ hasText: nomeItem }).first().click()
  await modal.locator('.fg').filter({ hasText: 'Quantidade *' }).locator('input').fill(qtd)
  await modal.locator('.fg').filter({ hasText: 'Tipo *' }).locator('select').selectOption('transferencia')
  await modal.locator('.fg').filter({ hasText: 'Loja de destino' }).locator('select').selectOption(DESTINO)
  await modal.locator('input[placeholder="Nome do responsável"]').fill('Robô homologação')
  await modal.locator('textarea').fill(motivo)
  await modal.getByRole('button', { name: 'Registrar saída' }).click()
  // conferência de quantidade (validação de estoque), se aparecer
  const conf = page.getByRole('button', { name: /Confirmar e gravar|Aprovar e gravar|Confirmar$/ })
  if (await conf.isVisible({ timeout: 2500 }).catch(() => false)) await conf.click()
  return modal
}

test.describe('E2.7 — telas com permissão (tenant de Testes)', () => {
  test.skip(!comPerm || !temCredenciais || !URL || !KEY, 'rode com E27_E2E=1 (grava no tenant de Testes)')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data: ls } = await sb.from('lojas').select('id,nome').in('id', [ORIGEM, DESTINO])
    nomes = Object.fromEntries((ls || []).map((l) => [l.id, l.nome]))
    for (const l of [ORIGEM, DESTINO]) {
      const { data: p } = await sb.rpc('tem_permissao_especial', { p_permissao: 'transferir_estoque', p_loja: l })
      expect(p, 'o robô precisa da permissão temporária de transferir em ' + nomes[l]).toBeTruthy()
    }
    const { data: c } = await sb.from('insumos').select('categoria').not('categoria', 'is', null).limit(1)
    const { data: i, error: ei } = await sb.from('insumos').insert({ tenant_id: T, nome: nomeItem, unidade_medida: 'kg', unidade_compra: 'kg', ativo: true, rendimento_pct: 100, preco_compra: 0, categoria: c?.[0]?.categoria ?? null }).select('id').single()
    if (ei) throw ei
    ins = i.id
    const { error: ee } = await sb.rpc('registrar_entrada_estoque', { p_entrada: { tenant_id: T, loja_id: ORIGEM, insumo_id: ins, tipo: 'manual', origem: 'manual', quantidade: 10, custo_unitario: 5, observacao: 'TESTE_E27_TELA', atualizar_vinculo: false, criado_em: new Date(Date.now() - 864e5).toISOString() } })
    if (ee) throw ee
    expect(await saldo(ORIGEM)).toEqual({ q: 10, c: 5 })
  })

  test.afterAll(async () => {
    // mesmo se algum teste falhar: estorna o que ficou efetivado e inativa o item
    if (ins) for (const r of (await regs()).filter((x) => x.situacao === 'efetivada'))
      await sb.rpc('estornar_transferencia', { p: { transferencia_id: r.id, motivo: 'Limpeza da homologação das telas E2.7', chave: 'limpa-' + r.id } })
    if (ins) await sb.from('insumos').update({ ativo: false }).eq('id', ins)
  })

  test('1+2+3: simulação = banco, transferência gravada, clique duplo e reenvio não duplicam', async ({ page }) => {
    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e)))
    await login(page)
    await abrirTela(page, 'Estoque', 'Saídas', 'Lançamentos')
    await escolherLoja(page, nomes[ORIGEM])
    await preencher(page, '3', 'Homologação E2.7 — transferência normal')

    const conf = page.locator('.modal').filter({ hasText: 'Confirmar transferência' })
    await expect(conf).toBeVisible({ timeout: 15000 })
    await expect(conf).toContainText(nomeItem)
    await expect(conf).toContainText('R$ 5,00')          // custo congelado da origem
    await expect(conf).toContainText('R$ 15,00')         // valor
    await expect(conf).toContainText('10 → 7')           // origem
    await expect(conf).toContainText('0 → 3')            // destino
    await page.screenshot({ path: SHOT + '1_simulacao.png' })
    expect(await saldo(ORIGEM), 'simular não grava').toEqual({ q: 10, c: 5 })
    expect((await regs()).length, 'simular não registra').toBe(0)

    await conf.getByRole('button', { name: 'Confirmar transferência' }).dblclick()   // clique duplo
    await expect.poll(async () => (await regs()).length, { timeout: 15000 }).toBe(1)
    await expect(conf).toBeHidden()
    await expect(page.locator('.toast'), 'clique duplo: mensagem de gravada, não de repetida').toHaveText(/Transferência registrada: saída na origem/)
    const r = await regs()
    expect(r.length, 'clique duplo grava uma vez só').toBe(1)
    expect(Number(r[0].quantidade)).toBe(3); expect(Number(r[0].custo_unitario)).toBe(5); expect(Number(r[0].valor)).toBe(15)
    expect(await saldo(ORIGEM), 'origem = simulação').toEqual({ q: 7, c: 5 })
    expect(await saldo(DESTINO), 'destino = simulação').toEqual({ q: 3, c: 5 })
    await filtrar(page)
    const linha = page.locator('tr').filter({ hasText: nomeItem })
    await expect(linha.first()).toBeVisible({ timeout: 15000 })
    await page.screenshot({ path: SHOT + '2_transferencia_gravada.png' })

    // reenvio com a mesma chave (como se a tela mandasse de novo): não lança outra vez
    const { data: re, error: rerr } = await sb.rpc('transferir_estoque', { p_tenant: T, p_insumo: ins, p_origem: ORIGEM, p_destino: DESTINO, p_qtd: 3, p_data: new Date().toISOString(), p_motivo: 'reenvio', p_responsavel: 'Robô', p_chave: r[0].chave })
    expect(rerr, 'reenvio não dá erro').toBeFalsy()
    expect((re as { duplicada?: boolean })?.duplicada, 'reenvio reconhecido como já registrado').toBe(true)
    expect((await regs()).length).toBe(1)
    expect(await saldo(ORIGEM)).toEqual({ q: 7, c: 5 })
    expect(erros, 'erros de JS: ' + erros.join(' | ')).toEqual([])
  })

  test('4: recusa na gravação — mensagem, nada gravado, dados digitados preservados', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Estoque', 'Saídas', 'Lançamentos')
    await escolherLoja(page, nomes[ORIGEM])
    const form = await preencher(page, '6', 'Homologação E2.7 — recusa por saldo')
    const conf = page.locator('.modal').filter({ hasText: 'Confirmar transferência' })
    await expect(conf).toBeVisible({ timeout: 15000 })
    await expect(conf).toContainText('7 → 1')
    // entre a simulação e a confirmação, outra pessoa consome 5 da origem (saldo 7 → 2)
    const { error: es } = await sb.rpc('registrar_saida_estoque', { p_saida: { tenant_id: T, insumo_id: ins, loja_id: ORIGEM, quantidade: 5, tipo: 'consumo', motivo: 'TESTE_E27_TELA consumo concorrente', criado_em: new Date().toISOString(), permite_negativo: false } })
    expect(es, 'consumo concorrente').toBeFalsy()
    await conf.getByRole('button', { name: 'Confirmar transferência' }).click()
    await expect(conf.getByText('A transferência não foi gravada.')).toBeVisible({ timeout: 15000 })
    await expect(conf.getByText(/continua preenchido/)).toBeVisible()
    await page.screenshot({ path: SHOT + '3_recusa_dados_preservados.png' })
    expect((await regs()).length, 'recusa não registra').toBe(1)
    expect(await saldo(ORIGEM), 'recusa não mexe na origem').toEqual({ q: 2, c: 5 })
    expect(await saldo(DESTINO), 'recusa não mexe no destino').toEqual({ q: 3, c: 5 })
    await conf.getByRole('button', { name: 'Voltar' }).click()
    await expect(form.locator('.ass-btn').filter({ hasText: nomeItem })).toBeVisible()
    await expect(form.locator('.fg').filter({ hasText: 'Quantidade *' }).locator('input')).toHaveValue(/6/)
    await expect(form.locator('textarea')).toHaveValue('Homologação E2.7 — recusa por saldo')
  })

  test('5: estorno pela tela — contra-lançamento nas duas lojas, sem estornar duas vezes', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Estoque', 'Saídas', 'Lançamentos')
    await escolherLoja(page, nomes[ORIGEM])
    await filtrar(page)
    const linha = page.locator('tr').filter({ hasText: nomeItem }).filter({ has: page.locator('button[title^="Estornar"]') })
    await expect(linha).toHaveCount(1, { timeout: 20000 })
    await linha.locator('button[title^="Estornar"]').click()
    const m = page.locator('.modal').filter({ hasText: 'Estornar transferência' })
    const btn = m.getByRole('button', { name: 'Estornar' })
    await m.locator('textarea').fill('curto')
    await expect(btn, 'motivo curto não estorna').toBeDisabled()
    await m.locator('textarea').fill('Homologação E2.7 — estorno pela tela')
    await btn.dblclick()
    await expect(page.getByText(/Transferência estornada/)).toBeVisible({ timeout: 15000 })
    const r = await regs()
    expect(r[0].situacao).toBe('estornada')
    expect(await saldo(ORIGEM), 'origem volta 3 pelo valor registrado').toEqual({ q: 5, c: 5 })
    expect(await saldo(DESTINO), 'destino devolve 3').toEqual({ q: 0, c: 5 })
    await expect(page.locator('tr').filter({ hasText: nomeItem }).getByText('Estornada')).toBeVisible({ timeout: 20000 })
    await page.screenshot({ path: SHOT + '4_estorno.png' })
  })

  test('6: conexão cai depois de gravar — tela diz que não sabe, reenvio registra uma única vez (transferência e estorno)', async ({ page }) => {
    await login(page)
    await abrirTela(page, 'Estoque', 'Saídas', 'Lançamentos')
    await escolherLoja(page, nomes[ORIGEM])
    const antes = (await regs()).length
    const o0 = await saldo(ORIGEM)
    await preencher(page, '2', 'Homologação E2.7 — conexão caiu')
    const conf = page.locator('.modal').filter({ hasText: 'Confirmar transferência' })
    await expect(conf).toBeVisible({ timeout: 15000 })
    // a requisição CHEGA ao banco (grava), mas a resposta se perde no caminho
    let cortes = 0
    await page.route('**/rest/v1/rpc/transferir_estoque', async (route) => { if (cortes++ === 0) { await route.fetch(); await route.abort('internetdisconnected') } else await route.continue() })
    await conf.getByRole('button', { name: 'Confirmar transferência' }).click()
    await expect(conf.getByText(/Sem resposta do servidor/)).toBeVisible({ timeout: 15000 })
    await expect(conf.getByText('A transferência não foi gravada.')).toHaveCount(0)
    await page.screenshot({ path: SHOT + '6_conexao_caiu.png' })
    expect((await regs()).length, 'a 1ª tentativa gravou no banco').toBe(antes + 1)
    await conf.getByRole('button', { name: 'Confirmar transferência' }).click()
    await expect(page.locator('.toast')).toHaveText(/registrada uma única vez/, { timeout: 15000 })
    await page.screenshot({ path: SHOT + '7_reenvio_uma_vez.png' })
    expect((await regs()).length, 'reenvio não grava de novo').toBe(antes + 1)
    expect(await saldo(ORIGEM), 'origem baixou uma vez só').toEqual({ q: o0.q - 2, c: 5 })
    await page.unroute('**/rest/v1/rpc/transferir_estoque')

    // estorno com a conexão caindo do mesmo jeito
    await filtrar(page)
    const linha = page.locator('tr').filter({ hasText: nomeItem }).filter({ has: page.locator('button[title^="Estornar"]') })
    await expect(linha).toHaveCount(1, { timeout: 20000 })
    await linha.locator('button[title^="Estornar"]').click()
    const m = page.locator('.modal').filter({ hasText: 'Estornar transferência' })
    await m.locator('textarea').fill('Homologação E2.7 — estorno com conexão caindo')
    let cortesE = 0
    await page.route('**/rest/v1/rpc/estornar_transferencia', async (route) => { if (cortesE++ === 0) { await route.fetch(); await route.abort('internetdisconnected') } else await route.continue() })
    await m.getByRole('button', { name: 'Estornar' }).click()
    await expect(m.getByText(/Sem resposta do servidor/)).toBeVisible({ timeout: 15000 })
    await m.getByRole('button', { name: 'Estornar' }).click()
    await expect(page.locator('.toast')).toHaveText(/Transferência estornada/, { timeout: 15000 })
    await page.unroute('**/rest/v1/rpc/estornar_transferencia')
    expect((await regs()).filter((r) => r.situacao === 'efetivada').length, 'tudo estornado').toBe(0)
    expect(await saldo(ORIGEM), 'origem voltou uma vez só').toEqual(o0)
  })
})

test.describe('E2.7 — tela SEM permissão (depois da retirada)', () => {
  test.skip(!semPerm || !temCredenciais || !URL || !KEY, 'rode com E27_E2E=1 E27_E2E_SEMPERM=1 depois de retirar a permissão')

  test('7: sem permissão — recusada com mensagem, nada gravado', async ({ page }) => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data: ls } = await sb.from('lojas').select('id,nome').in('id', [ORIGEM, DESTINO])
    nomes = Object.fromEntries((ls || []).map((l) => [l.id, l.nome]))
    const { data: p } = await sb.rpc('tem_permissao_especial', { p_permissao: 'transferir_estoque', p_loja: ORIGEM })
    expect(p, 'a permissão já deve ter sido retirada').toBeFalsy()
    const { data: i } = await sb.from('insumos').select('id,nome').like('nome', 'TESTE_E27_TELA%').order('nome', { ascending: false }).limit(1).single()
    ins = i!.id
    // o item de teste foi inativado no fim da homologação: reativa só durante este teste
    await sb.from('insumos').update({ ativo: true }).eq('id', ins)
    try {
      const antesO = await saldo(ORIGEM); const antesD = await saldo(DESTINO); const antesR = (await regs()).length
      await login(page)
      await abrirTela(page, 'Estoque', 'Saídas', 'Lançamentos')
      await escolherLoja(page, nomes[ORIGEM])
      const form = await preencherNome(page, i!.nome)
      const conf = page.locator('.modal').filter({ hasText: 'Confirmar transferência' })
      await expect(conf).toBeVisible({ timeout: 15000 })
      await expect(conf.getByText(/permissão/i).first()).toBeVisible()
      await expect(conf.getByRole('button', { name: 'Confirmar transferência' })).toBeDisabled()
      await page.screenshot({ path: SHOT + '8_sem_permissao.png' })
      await conf.getByRole('button', { name: 'Voltar' }).click()
      await expect(form.locator('.fg').filter({ hasText: 'Quantidade *' }).locator('input')).toHaveValue(/1/)
      expect(await saldo(ORIGEM)).toEqual(antesO)
      expect(await saldo(DESTINO)).toEqual(antesD)
      expect((await regs()).length).toBe(antesR)
    } finally {
      await sb.from('insumos').update({ ativo: false }).eq('id', ins)
    }
  })
})

async function preencherNome(page: Page, nome: string) {
  await page.getByRole('button', { name: 'Nova saída' }).click()
  const modal = page.locator('.modal').filter({ hasText: 'Nova Saída' })
  await modal.locator('.fg').filter({ hasText: 'Insumo *' }).locator('.ass-btn').click()
  await page.locator('.ass-q').fill(nome)
  await page.locator('.ass-opt').filter({ hasText: nome }).first().click()
  await modal.locator('.fg').filter({ hasText: 'Quantidade *' }).locator('input').fill('1')
  await modal.locator('.fg').filter({ hasText: 'Tipo *' }).locator('select').selectOption('transferencia')
  await modal.locator('.fg').filter({ hasText: 'Loja de destino' }).locator('select').selectOption(DESTINO)
  await modal.locator('textarea').fill('Homologação E2.7 — tentativa sem permissão')
  await modal.getByRole('button', { name: 'Registrar saída' }).click()
  const conf = page.getByRole('button', { name: /Confirmar e gravar|Aprovar e gravar|Confirmar$/ })
  if (await conf.isVisible({ timeout: 2500 }).catch(() => false)) await conf.click()
  return modal
}
