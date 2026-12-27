import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { login, abrirTela, temCredenciais, E2E_EMAIL, E2E_SENHA } from './helpers'

// Aviso de UNIDADE DIFERENTE na NF-e (26/12) — tela do Monitor no tenant de TESTES (0001).
// ⚠ GRAVA no tenant de Testes (insumo "Teste Unid Tela …", vínculo, notas e entradas marcadas TESTE_UNID).
// Só roda com UNID_E2E=1. Nenhuma permissão especial é concedida.

const URL = process.env.VITE_SUPA_URL
const KEY = process.env.VITE_SUPA_KEY
const T = '00000000-0000-0000-0000-000000000001'
const MARCA = 'TESTE_UNID'
const rodar = process.env.UNID_E2E === '1'
const chave44 = () => Array.from({ length: 44 }, () => Math.floor(Math.random() * 10)).join('')
const sufixo = new Date().toISOString().slice(5, 19).replace(/\D/g, '')
const SHOT = 'e2e-evidencias/unidade/'

let sb: SupabaseClient
let loja: { id: string; nome: string }
let forn: { id: string; nome: string; cnpj: string }
let ins = ''; let vinc = ''; const cod = 'UNID' + sufixo

async function escolherLoja(page: Page) {
  await page.locator('.tb2-unit').click()
  await page.locator('.tb2-unit-pop li').filter({ hasText: loja.nome }).first().click()
}
async function novaNota(n: string, un: string, q: number, v: number) {
  const { data: nota, error } = await sb.from('nfe_recebidas').insert({ tenant_id: T, loja_id: loja.id, numero: n, serie: '1', chave_acesso: chave44(), cnpj_emitente: forn.cnpj, nome_emitente: forn.nome, data_emissao: new Date().toISOString(), valor_total: +(q * v).toFixed(2), status: 'pronta', fonte: 'upload', recebida_em: new Date().toISOString(), recebida_por: MARCA }).select('id').single()
  if (error) throw new Error('nota: ' + error.message)
  const { error: ei } = await sb.from('nfe_itens').insert({ tenant_id: T, nfe_id: nota.id, descricao_nfe: MARCA + ' COPO', codigo_item_fornecedor: cod, quantidade: q, unidade_nfe: un, valor_unitario: v, valor_total: +(q * v).toFixed(2), vinculacao_id: vinc, n_item: 1 })
  if (ei) throw new Error('item: ' + ei.message)
  return nota.id as string
}
async function selecionarEProcessar(page: Page, numero: string) {
  await page.getByPlaceholder('Nº da NF, valor ou fornecedor…').fill(numero)
  const linha = page.locator('tr').filter({ hasText: numero })
  await expect(linha).toBeVisible({ timeout: 20000 })
  await linha.locator('input.chk').check()
  await page.getByRole('button', { name: /Processar selecionadas/ }).click()
}
const entradas = async (nfeNum: string) => ((await sb.from('entradas_estoque').select('quantidade,custo_unitario,fator_conversao').eq('insumo_id', ins).eq('nfe_numero', `${nfeNum}/1`)).data || []) as { quantidade: number; custo_unitario: number; fator_conversao: number }[]
const statusNota = async (id: string) => (await sb.from('nfe_recebidas').select('status').eq('id', id).single()).data?.status

test.describe('NF-e — aviso de unidade diferente (tenant de Testes)', () => {
  test.skip(!rodar || !temCredenciais || !URL || !KEY, 'rode com UNID_E2E=1 (grava no tenant de Testes)')
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    sb = createClient(URL!, KEY!)
    const { error } = await sb.auth.signInWithPassword({ email: E2E_EMAIL!, password: E2E_SENHA! })
    if (error) throw error
    const { data: ls } = await sb.from('lojas').select('id,nome').order('nome')
    loja = (ls || [])[0] as { id: string; nome: string }
    const { data: f } = await sb.from('fornecedores').select('id,nome,cnpj').not('cnpj', 'is', null).limit(1)
    forn = f![0] as typeof forn
    const { data: c } = await sb.from('insumos').select('categoria').not('categoria', 'is', null).limit(1)
    const { data: i, error: e1 } = await sb.from('insumos').insert({ tenant_id: T, nome: `Teste Unid Tela ${sufixo}`, unidade_medida: 'pt', unidade_compra: 'pt', ativo: true, rendimento_pct: 100, preco_compra: 0, categoria: (c?.[0]?.categoria as string) || null }).select('id').single()
    if (e1) throw new Error('insumo: ' + e1.message)
    ins = i.id
    const { data: v, error: e2 } = await sb.from('insumo_fornecedores').insert({ tenant_id: T, insumo_id: ins, fornecedor_id: forn.id, codigo_fornecedor: cod, descricao_fornecedor: MARCA + ' COPO', embalagem_descricao: 'PACOTE', qtd_por_embalagem: 1 }).select('id').single()
    if (e2) throw new Error('vínculo: ' + e2.message)
    vinc = v.id
  })

  test.afterAll(async () => { if (ins) await sb.from('insumos').update({ ativo: false }).eq('id', ins) })

  test('1ª compra em PC (sem histórico) entra direto; CX depois → aviso, cancelar não grava; informar 20 → 40 pacotes a R$ 12; PC de novo entra direto; vínculo não muda', async ({ page }) => {
    test.setTimeout(300000)
    const erros: string[] = []; page.on('pageerror', (e) => erros.push(String(e)))
    page.on('dialog', (d) => { console.log('DIALOG: ' + d.message().replace(/\n/g, ' | ').slice(0, 600)); d.accept() }); page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.log('CONSOLE: ' + m.text().slice(0, 300)) })
    const n1 = '71' + sufixo.slice(-6), n2 = '72' + sufixo.slice(-6), n3 = '73' + sufixo.slice(-6)
    const id1 = await novaNota(n1, 'PC', 3, 10)
    await login(page)
    await abrirTela(page, 'Fiscal', 'Monitor NF-e')
    await escolherLoja(page)

    // 1) pacote, sem histórico → entra 3 pacotes ×1, sem janela
    await selecionarEProcessar(page, n1)
    await expect.poll(() => statusNota(id1), { timeout: 30000 }).toBe('processada')
    await expect(page.getByText(/unidade diferente da última compra/)).toHaveCount(0)
    expect(await entradas(n1)).toEqual([expect.objectContaining({ quantidade: 3, fator_conversao: 1 })])

    // 2) caixa → janela; botão travado sem a quantidade; cancelar = nada grava
    const id2 = await novaNota(n2, 'CX', 2, 240)
    await page.reload(); await abrirTela(page, 'Fiscal', 'Monitor NF-e'); await escolherLoja(page)
    await selecionarEProcessar(page, n2)
    const titulo = page.getByText(new RegExp(`NF-e ${n2} — unidade diferente da última compra`))
    await expect(titulo).toBeVisible({ timeout: 30000 })
    await expect(page.getByText(/Veio em CX/)).toBeVisible()
    await expect(page.getByText(/veio em PC, com 1 pt por PC/)).toBeVisible()
    const bProc = page.getByRole('button', { name: 'Processar com essas quantidades' })
    await expect(bProc).toBeDisabled()
    await page.screenshot({ path: SHOT + '01_aviso_caixa.png', fullPage: true })
    await page.getByRole('button', { name: 'Cancelar' }).click()
    await expect(titulo).toHaveCount(0)
    expect(await statusNota(id2), 'cancelar: nota continua pronta').toBe('pronta')
    expect(await entradas(n2), 'cancelar: nada entrou').toHaveLength(0)

    // 3) de novo, informa 20 pacotes por caixa → 2 × 20 = 40 a R$ 12
    await selecionarEProcessar(page, n2)
    await expect(titulo).toBeVisible({ timeout: 30000 })
    const campo = page.getByRole('dialog', { name: 'Unidade diferente na nota' }).locator('input').first(); await campo.click(); await campo.fill('20'); await campo.blur()
    await expect(page.getByText(/= 40 pt/)).toBeVisible()
    await page.screenshot({ path: SHOT + '02_informado_20.png', fullPage: true })
    await expect(bProc).toBeEnabled()
    await bProc.click()
    await expect(page.getByText(/Nota processada|custo inclui/).first()).toBeVisible({ timeout: 30000 })
    await page.screenshot({ path: SHOT + '03_processada.png', fullPage: true })
    await page.getByRole('button', { name: 'Fechar' }).click()
    expect(await statusNota(id2)).toBe('processada')
    const e2 = await entradas(n2)
    expect(e2).toHaveLength(1); expect(Number(e2[0].quantidade)).toBe(40); expect(Number(e2[0].fator_conversao)).toBe(20)
    expect(Number(e2[0].custo_unitario)).toBeCloseTo(12, 4)
    const { data: cv } = await sb.from('nfe_item_conversoes').select('detalhes').eq('nfe_id', id2)
    expect((cv?.[0] as any)?.detalhes?.unidade_conferida, 'decisão registrada na conversão').toMatchObject({ unidade_nota: 'CX', unidade_anterior: 'PC', fator_informado: 20 })
    expect(Number((await sb.from('insumo_fornecedores').select('qtd_por_embalagem').eq('id', vinc).single()).data?.qtd_por_embalagem), 'vínculo continua ×1').toBe(1)

    // 4) pacote de novo → entra direto (a caixa confirmada não vira a "unidade esperada")
    const id3 = await novaNota(n3, 'PC', 1, 10)
    await page.reload(); await abrirTela(page, 'Fiscal', 'Monitor NF-e'); await escolherLoja(page)
    await selecionarEProcessar(page, n3)
    await expect.poll(() => statusNota(id3), { timeout: 30000 }).toBe('processada')
    expect(await entradas(n3)).toEqual([expect.objectContaining({ quantidade: 1, fator_conversao: 1 })])

    // 5) reprocessar a nota 2 não duplica (já processada)
    expect(await entradas(n2)).toHaveLength(1)
    expect(erros, 'sem erro de tela').toEqual([])
  })
})
