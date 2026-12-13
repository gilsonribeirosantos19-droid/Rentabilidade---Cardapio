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
| Custo incompleto (parcial) | Ingrediente sem custo, ingrediente não encontrado no cadastro, teórico parcial, produto de combo sem ficha | Ícone cinza; CMV/margem/markup sem destaque visual (o ícone já sinaliza; condição no texto ao passar o mouse — pedido do dono 13/12) |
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

## 8. Teste reforçado T1b × T2b (13/12/2026, tenant 0001) — APROVADO

Insumo vinculado: Abacate (saldo nas 2 lojas). Receita: Atum Nacional 500 g → 600 g + Açúcar 100 g; rendimento gravado 1.000 kg (unidade kg selecionada — custos /kg em escala 1/1000, sem efeito no que se prova).

| Comprovação | T1b (01:37:44) | T2b |
|---|---|---|
| Abacate Loja 1 | 268,0000 · 1,626866 · alterado 09/10 01:06:40 | idêntico |
| Abacate Loja 2 | 85,2000 · 8,000000 · alterado 10/12 11:42:33 | idêntico |
| Preço de compra (zero gravado, não NULL) | 0,0000 | 0,0000 |
| Impressão digital saldo / preço (NULL ≠ 0) | `d8e51224…` / `4fb1182a…` | idênticas |
| Versões da receita | — | v1 11:34:47 (atum 500 g) · v2 11:43:22 (atum 600 g) |
| Custo teórico Loja 1 (recálculo automático) | — | 0,0299 → 0,0358 /kg (completo; esperado 29,89 e 35,79 ÷ 1000) |
| Custo teórico Loja 2 | — | parcial (ingredientes sem custo na loja) |
| Entradas / saídas no tenant | — | 0 / 0 |
| Auditoria | — | só fichas_tecnicas (2 INSERT, 2 UPDATE — inclui a 1ª tentativa ligada por engano ao produto "Uramaki Abacate 45446464") |
| Trava Parte 2 | 0 | 0 |

Observações para depois (sem implementar): (1) tela aceitou rendimento de 1.000 kg para 0,7 kg de ingredientes sem aviso — avaliar alerta de rendimento desproporcional; (2) `versao_atual` da ficha fica 1 enquanto `ficha_versoes` registra as versões — conferir na homologação qual número a tela mostra.

## 9. Impacto nos pratos (consulta somente leitura, 30 dias até 13/12/2026)

Anterior = processado pelo custo oficial gravado pela ficha antiga; novo = custo teórico. Insumos comprados e escolha de ficha iguais nos dois lados.

| Empresa | Situação | Pratos-loja | Qtd 30d | Custo antes | Custo depois | Diferença | CMV antes → depois* |
|---|---|---|---|---|---|---|---|
| Sushi PN | completo | 2.639 | 133.334 | 824.984 | 814.433 | −10.551 (−1,3%) | 42,0% → 41,5% |
| Sushi PN | estimado | 196 | 3.936 | 74.969 | 74.472 | −497 (−0,7%) | 39,1% → 38,9% |
| Sushi PN | incompleto | 426 | 25.440 | 71.690 | 68.555 | −3.135 (−4,4%) | 47,3% → 45,3% |
| Mori | completo | 46 | 2.636 | 27.732 | 29.445 | +1.713 (+6,2%) | 23,4% → 24,8% |
| Mori | incompleto | 7 | 1.177 | 13.991 | 12.294 | −1.697 (−12,1%) | 21,5% → 18,9% |
| Joya | completo | 20 | 1.112 | 18.279 | 18.303 | +24 (+0,1%) | 29,3% → 29,3% |
| Joya | incompleto | 12 | 714 | 13.379 | 13.413 | +34 (+0,3%) | 32,9% → 32,9% |

\* CMV do Sushi PN inclui peças de rodízio (RS) com custo e sem faturamento próprio (ingresso) — não é CMV real.

Participação dos incompletos (unidades vendidas em 30 dias): Sushi PN 25.440 ÷ 162.710 = **15,6%**; Mori 1.177 ÷ 3.813 = **30,9%**; Joya 714 ÷ 1.826 = **39,1%** (corrigido — a 1ª leitura citou "~14%" por engano). Viram pendência do saneamento (Frente 4), sem correção automática.

Principais causas: Empanação Hot (−R$ 0,50 a −0,90 por peça Hot, todas as lojas do Sushi PN); Chassu (Mori, −R$ 2,50 por ramen); Molho Ponzu (+R$ 2,42 por karaage, CMV 17,5% → 25,5%) e Molho Nikiri Shoyu (+R$ 2,01 no Combinado Sushi) no Mori — a conferir na homologação (receita/rendimento desses molhos).

## 10. Ajustes da homologação visual (13/12/2026)

- Ícone de situação passou para a **esquerda** do valor (números alinhados à direita).
- Sem sublinhado/itálico nos indicadores; janela de detalhes abre sobre a tela inteira, sem linhas repetidas.
- Ficha de processado: "Custo/kg (teórico)" e "rendimento da receita" (antes dizia "/un").
- **Opção B (aprovada):** na Engenharia e na Curva ABC, a estimativa que decorre SÓ da falta de histórico antes de 10/12/2026 continua **registrada** (condição `estimado`/`sem_historico`/`receita_atual`, marcada `historica`) e **considerada** nas análises e consolidações, mas não gera ícone na linha — o rodapé avisa sempre que o período inclui datas anteriores a 10/12. Se o produto tiver outra condição (ingrediente sem custo, incompleto, estimado por outro motivo, rascunho, arquivada), o ícone aparece normalmente. Se a mesma estimativa ocorrer também em dia com histórico, ela deixa de ser só-histórica e aparece. Testes automáticos cobrem os três casos.
- Homologação (13/12): Mori — **Algo Konbu a R$ 2.808,69/kg** domina o custo do Molho Nikiri Shoyu (5 g = R$ 14,04 de R$ 26,61) e do Molho Ponzu (10 g = R$ 28,09); provável erro de unidade/conversão na entrada (preço de pacote lançado como kg). Katsuobushi R$ 566,54/kg também a conferir. Sem alerta automático (provável falta de referência de compras). **Pendência de saneamento (cadastro/entrada), pela origem, com autorização — não é erro de método e não bloqueia a publicação.**
- Homologação (13/12): Mori — **Gyudon com CMV 208% em novembro** (custo R$ 166,42 × preço R$ 79,90). Causa: **Filé Mignon** — custo médio hoje R$ 303,47/kg (alterado 13/12) e, reconstruído em novembro, ~R$ 650/kg; 200 g com aproveitamento 80% = R$ 75,87 hoje e ~R$ 163 em novembro. Todos os ingredientes são comprados (nenhum processado) → **não tem relação com a opção B nem com o método**; provável erro de unidade/preço nas entradas de Filé Mignon. **Pendência de saneamento, pela origem, com autorização.**

## 11. Publicação e validação (13/12/2026)

- Publicado em produção: main `fd5782f` (~13:22, Manaus) — mesmos arquivos do build testado.
- Conferência pós-publicação (somente leitura): Parte 2 = 0; processado com custo alterado sem movimentação = 0; fichas/cadastros alterados = 0; filas de alerta e custo teórico 4/4 com sucesso; 0 falhas.
- Registro `e2_6b_telas` gravado e conferido: instalada 13/12 13:20, **validada 13/12 13:41**; `trava_p2_instalada = 0`.
- Parte 2 (trava): pré-requisitos técnicos cumpridos; **instalação aguarda autorização própria**.

## 12. Parte 2 (trava) — preparação (13/12/2026, NÃO instalada)

- SQL: `supabase/e2_etapa6b_p2_trava_custo_oficial.sql` (revisado: protege também APAGAR linha com custo e TROCAR insumo/loja/empresa; impressão digital antes/depois na mesma transação; recusa reinstalação). Testes B01–B09 em `sql_avulso/e2_etapa6b_testes.sql`; validação `sql_avulso/e2_etapa6b_p2_validacao.sql`; reversão `sql_avulso/e2_etapa6b_p2_reversao.sql`.
- Pré-verificação (leitura) 13/12: pré-requisitos sim·sim; trava 0; 35 processados (insumo × empresa) e 107 linhas de saldo com custo passam a ser protegidas (sem alteração de valor); nenhuma função grava preço de compra; nenhum gatilho de outra tabela grava saldo; RLS `tenant_policy [ALL]` (gravação direta possível → coberta pela trava).
- Funções que o app chama e gravam saldo — todas são movimentação real registrada: `registrar_entrada_estoque` (entrada manual, qtd>0 e custo>0), `registrar_saida_estoque`, `registrar_perda`, `editar_saida_estoque`, `excluir_entrada_estoque`, `transferir_estoque`, `ajustar_estoque_loja` (só quantidade; custo mantido), `aplicar_recalc_custo_medio` (só a partir das movimentações; exige simulação + motivo ≥10 + competência aberta + log). Nenhuma é porta genérica.
- Lacuna fora da trava: `ajustar_custo_medio` (ajuste explícito de custo via motor) aceita motivo vazio e não confere permissão no banco (só na tela) → complemento proposto: em processado, exigir motivo e permissão de administrador. Aguarda decisão do dono.

## 13. Parte 2 (trava) — instalação e testes (13/12/2026)
- Instalada 13/12 14:26:44 (o SQL Editor não manteve a tabela temporária da conferência; estrutura gravada sem a checagem final — dados comprovadamente intactos). Script corrigido para bloco atômico único (commit a3b1ad8).
- Reforço antes da instalação: trava não confia na marca `aiko.motor` (só a pilha real de funções); exceção autorizada só fora da API do app.
- Prova pelo lado do app: não cria funções, nenhuma função exposta mexe nas marcas, sem SQL dinâmico exposto, sem configuração fixa aiko.*.
- Testes B01–B11: 11/11 true (bloqueios, operações legítimas, exceção só no SQL Editor, usuário não finge motor nem ativa exceção).
- Regressão E2.6a: 19/19 true (T05 adaptado: gravação antiga do preço agora BLOQUEADA).
- Validação final: travas 2 · processado alterado sem movimento 0 · preço de processado alterado 0 · exceções 0 · sobras de teste 0 · filas 3/3 e 3/3 · falhas 0 · pendências com erro 0.
- Pendente: operação real (0 movimentos até a validação — domingo), conferências noturnas 03:15, verificação do log Postgres. Validação da P2 NÃO registrada (aguarda autorização do dono).
