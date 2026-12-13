# E2.6b — Telas: custo teórico com situação (preparação em preview, 13/12/2026)

Status: **preparado em preview** (branch `feat/react-migration`). Publicação em produção, registro `e2_6b_telas` e Parte 2 = autorizações separadas.

## 1. O que mudou

| Tela | Antes | Depois |
|---|---|---|
| Ficha Técnica (salvar) | Ficha de processado gravava o custo da receita em `saldo_estoque.custo_medio` (todas as lojas) e em `insumos.preco_compra` | **Não grava mais nada de custo.** Salva só a receita. O custo oficial dos processados fica no último valor até movimentação real ou regularização autorizada pelo motor |
| Fichas Técnicas (lista e detalhe) | Processado = custo oficial gravado pela ficha | Processado = **custo teórico** da loja (E2.6a), com marca de situação |
| Precificação | Idem; "Todas" = média dos saldos | Processado = teórico; "Todas" = média das lojas de venda (sem CD), igual a antes para insumos comprados |
| Engenharia de Cardápio / Curva ABC de Vendas | Custo do mês com a receita **atual** | **Cada dia de venda** custeado com a receita, o custo teórico e o custo médio **vigentes naquele dia**; custo do período = média ponderada pela quantidade de cada dia (ajuste 13/12 — a 1ª versão usava só o último dia do período) |
| CMV Teórico / Impacto na Margem | — | **Sem mudança de cálculo** (já descem os processados até o insumo cru) |

Recalcular Fichas: continua **desativado** (contenção de 09/12). A tela "Recalcular" só executa o recálculo de custo médio pelo motor (com simulação, token, motivo e auditoria).

## 2. Situações do custo (podem coexistir)

| Situação | Quando | Efeito na tela |
|---|---|---|
| Suspeita elevada / moderada | Alerta da E2.6b Parte 1 no ingrediente ou num insumo cru da receita do processado | Ícone ⚠ vermelho/âmbar |
| Custo incompleto (parcial) | Ingrediente sem custo, ingrediente não encontrado no cadastro, teórico parcial, produto de combo sem ficha | Ícone cinza; CMV/margem/markup em itálico pontilhado |
| Ingrediente sem custo | Nenhuma fonte de custo | Idem (nunca vira R$ 0 em silêncio) |
| Custo estimado | Cadastro no lugar do custo médio; processado sem teórico usando referência; média com loja sem custo | Idem |
| Cadastro inativo / ficha arquivada | Ingrediente inativo (custo calculado normalmente) ou produto de combo cuja única ficha está arquivada | Só informativo: não muda o custo nem deixa o indicador incerto |
| Herdado da ficha antiga | Referência usada é o custo oficial gravado pela ficha (não validado) | Idem |
| Sem histórico / receita atual | Engenharia/Curva ABC sem registro na data | Idem; período inteiro antes de 10/12/2026 → aviso geral no rodapé |

Ausência de marca **não** é garantia de custo correto — aviso no rodapé de todas as telas.

## 3. Consistência entre telas

**Mesma loja + mesma data + mesma receita + mesma finalidade = mesmo custo.** Fichas Técnicas e Precificação usam a mesma função (`lib/custoSituacao.custoFichaSituacao`), as mesmas fontes e a mesma regra de combos (ficha do produto: ativa > rascunho > arquivada — arquivada só se for a única, marcada como informativo; antes a Precificação ignorava a arquivada e o produto zerava no combo). Engenharia e Curva ABC usam uma fonte única (`lib/useCustoVendas`), antes duplicada nas duas telas.

Diferenças metodológicas legítimas (por finalidade):

| Tela | Loja na visão "Todas" | Data do custo | Motivo |
|---|---|---|---|
| Fichas Técnicas | Ponta Negra (loja de referência) | Hoje | Ficha é referência de cozinha; regra anterior mantida |
| Precificação | Média das lojas de venda (sem CD) | Hoje | Preço é de rede |
| Engenharia / Curva ABC | Loja de cada venda (CD excluído) | Dia de cada venda | Análise histórica: não aplicar custo de hoje no passado. Alertas não entram (avaliam o custo de hoje) |
| CMV Teórico | Por loja | Na data (RPC `custo_medio_ate`) | Explode processados até o insumo cru |
| Impacto na Margem | Por loja | Compras do período | Mede efeito da variação de preço de compra |

Cadastro: as quatro telas custeiam também ingredientes inativos (condição informativa, independente do custo). Ingrediente que não existe no cadastro = incompleto.

Limitações do custo por dia: (1) receitas e custo teórico só têm histórico desde 10/12/2026 — dias anteriores usam a receita atual e, para processados, o custo médio do estoque no dia (estimado), com aviso no rodapé; (2) custo médio do dia = estoque no fim do dia (vendas não têm hora); (3) desempenho: ~1,3 s para um mês do porte do Sushi PN (8 lojas × 400 produtos × 31 dias); períodos muito longos (ex.: 1 ano) podem levar ~15 s.

## 4. Caminhos de gravação verificados (13/12/2026)

- App React: nenhuma escrita em `saldo_estoque` nem `update` de `insumos.preco_compra` (único `insert` com `preco_compra: 0` é o cadastro de insumo novo).
- RPCs do app que alteram custo: só `ajustar_custo_medio` e `aplicar_recalc_custo_medio` (motor, com motivo e auditoria).
- `replace_itens_ficha`: grava só itens da ficha.
- Edge Functions: nenhuma toca `preco_compra`/`custo_medio`.
- `legado_html/*`: ainda contém a gravação antiga, mas **não é publicado** (Vercel Root = `app`).
- Banco: conferência por consulta de leitura (funções cujo código grava `preco_compra`/`custo_medio`) — ver teste T1.

## 5. Limitação aceita (dono, 13/12/2026)

Custo oficial dos processados fica parado no último valor gravado pela ficha antiga (identificado como herdado, não validado) até movimentação legítima ou regularização pelo motor com permissão, justificativa e auditoria. Inventário não altera custo unitário só por existir contagem. Temporário até o PCP.

## 6. Testes no Ambiente de Testes (13/12/2026)

| Teste | Resultado |
|---|---|
| T1 impressão digital antes | saldo_estoque 15 linhas `a579773d…` · insumos 270 linhas `5d75cdc0…` · trava P2 = 0 · funções que gravam custo: só motor (`aplicar_recalc_custo_medio`, `estoque_movimentar`, `transferir_estoque`) |
| Ação | Ficha de processado "Shari" criada e editada/salva no preview (tenant 0001), 01:22 |
| T2 impressão digital depois | **Idêntica** ao T1 (15 `a579773d…` · 270 `5d75cdc0…`) · trava P2 = 0 → salvar ficha não grava custo |
| Testes automáticos | 226/226 (14 do custo com situação) · build OK |

## 7. Comparação antes × depois — custo/kg dos processados por loja (T3, somente leitura)

| Empresa | Igual (≤5%) | 5–30% | >30% | Sem custo oficial antes |
|---|---|---|---|---|
| Sushi PN | 34 | 41 | 20 | 22 |
| Mori | — | 2 | 1 | 9 |
| Joya | 5 | 2 | — | — |

Maiores diferenças: Empanação Hot R$ 13,00 → ~R$ 2,00–3,02 em 8 lojas (−77% a −85%; achado já conhecido da E2.6a); molhos sobem (Molho Ceviche +32% a +50%, Geleia Maracujá +32% a +63%, Molho Spice +73% parcial); Shimeji Refogado −44%, Crispy Couve −32%, Chassu (Mori) −40%. Shari na Matriz (CD) R$ 1,15 → R$ 0,10 parcial — CD fica fora do custo dos pratos. Comparação é por kg do processado; o efeito no prato depende da gramagem usada.
