# Arquitetura de Dados — Aiko Sistema

> Documento técnico de referência. Define o **padrão oficial** de como os dados
> fluem entre cadastros, movimentações e relatórios, e as **fórmulas** que todos
> os módulos devem seguir. Atualizar este arquivo sempre que uma regra mudar.
>
> **Processo obrigatório de mudança:** ver [METODOLOGIA_DESENVOLVIMENTO.md](METODOLOGIA_DESENVOLVIMENTO.md)
> (7 etapas proporcionais ao risco + premissas permanentes).

Última revisão: 2026-06-07 (gerado a partir da auditoria de arquitetura).

---

## 1. Visão geral

- **Stack:** HTML/CSS/JS puro + Supabase (PostgREST). Sem framework, sem servidor.
- **Multi-tenant:** tudo filtra por `tenant_id`. Hoje opera com tenants fixos
  (padrão `00000000-0000-0000-0000-000000000001` e Mori Izakaya `33e81daf-...`).
- **Multi-loja:** estoque é por **loja** (`loja_id`). Cadastros (insumos, fichas)
  são **globais** do tenant (sem `loja_id`).
- **Chaves:** telas internas (admin) usam `service_role`; o portal do gerente
  (`loja.html`) e telas de operador usam a chave **anon** (RLS aplicado → todo
  insert/upsert precisa de `tenant_id`).

---

## 2. Tabelas principais

| Tabela | Por loja? | Papel |
|---|---|---|
| `insumos` | não (global) | Cadastro de matéria-prima. `codigo_interno` (sequencial), `preco_compra`, `rendimento_pct`, `categoria`, `participa_cmv`, `tipo_baixa`, `unidade_medida`. |
| `fichas_tecnicas` | não | Receitas. `preco_venda`, `rendimento_porcoes`, `insumo_vinculado_id` (processados). |
| `itens_ficha` | não | Ingredientes da ficha: `ficha_id`, `insumo_id`, `quantidade_g`. |
| `saldo_estoque` | **sim** | Posição atual: `quantidade`, **`custo_medio`**. Chave única `(tenant_id, insumo_id, loja_id)`. |
| `entradas_estoque` | sim | Entradas: `quantidade`, `custo_unitario` (por unidade de estoque), `tipo` (nfe/manual/ajuste), `nfe_numero`. |
| `saidas_estoque` | sim | Saídas: `quantidade`, `tipo` (consumo/perda/vencimento/transferencia/descarte/ajuste), `motivo`. |
| `historico_custo` | sim | Auditoria de variação de custo a cada entrada. |
| `insumo_fornecedores` | não | Vínculo item↔fornecedor: `codigo_fornecedor`, `embalagem_descricao`, **`qtd_por_embalagem`** (conversão), `preco_unitario`, `embalagem_padrao`. |
| `fornecedores` | não | Cadastro de fornecedores (`cnpj`). |
| `nfe_recebidas` | não | NF-e recebidas (FocusNFe). `status` (em_transito/pronta/aguard_vinculacao/processada). |
| `nfe_itens` | não | Itens da NF-e. `vinculacao_id` → `insumo_fornecedores.id`. |
| `vinculos_nfe` | não | Auto-match NF-e→insumo (`fator_conversao`). ⚠️ duplica `qtd_por_embalagem`. |
| `vendas_item` | (ver §7) | Vendas do PDV: `produto_nome`, `ficha_id`, `quantidade`, `valor_total`, `custo_unitario`. |
| `pedidos_compra` / `itens_pedido` | loja no pedido | Solicitações/pedidos de compra. |
| `perdas` / `perdas_itens` | loja na perda | Perdas lançadas no portal. |
| `inventarios` / `inventario_itens` | sim | Contagem de inventário (`qtd_contada`). |

---

## 3. Mapa módulo → tabelas (R = lê, W = grava)

| Módulo (arquivo) | Lê | Grava |
|---|---|---|
| Insumos (`insumos.html`) | insumos, saldo_estoque | insumos |
| Fichas Técnicas (`fichas_tecnicas.html`) | fichas_tecnicas, itens_ficha, insumos | fichas_tecnicas, itens_ficha, insumos (`preco_compra`) |
| Estoque (`estoque.html`) | tudo de estoque + nfe + vínculos | saldo_estoque, entradas_estoque, saidas_estoque, inventarios, historico_custo, insumo_fornecedores |
| Fiscal (`fiscal.html`) | nfe_*, insumo_fornecedores, insumos, fornecedores | nfe_*, vinculos_nfe, insumo_fornecedores, entradas_estoque, saldo_estoque, historico_custo |
| Entradas Processadas (`entradas_processadas.html`) | nfe_recebidas, nfe_itens, entradas/saidas | entradas_estoque (estorno), saldo_estoque (estorno), nfe_recebidas |
| Compras (`compras.html`) | pedidos_compra, itens_pedido, insumo_fornecedores, grupos_compra | pedidos_compra, itens_pedido |
| CMV (`cmv.html`) | fichas, itens_ficha, insumos, saidas_estoque, saldo_estoque | — (só leitura) |
| PDV (`pdv.html`) | vendas_item, fichas, itens_ficha, insumos | vendas_item |
| Relatórios (`relatorios.html`) | saidas, entradas, fichas, insumos | — (só leitura) |
| Portal (`loja.html`) | insumos, fichas, estoque | inventario_itens, saidas/entradas, pedidos, perdas (com `tenant_id`) |

---

## 4. Fórmulas oficiais

### 4.1 Custo médio (ponderado) — PADRÃO ÚNICO
A cada **entrada**:
```
custo_medio_novo = (qtd_ant × custo_medio_ant + qtd_entrada × custo_entrada)
                   / (qtd_ant + qtd_entrada)
```
- **Saída NÃO altera o custo médio** (só reduz quantidade).
- Em recálculo do zero (estorno, saldo por data): `custo_medio = Σ(qtd × custo) / Σ(qtd)` sobre as **entradas restantes** (equivalente à ponderada).

#### 4.1.1 Requisito OBRIGATÓRIO da futura estabilização do motor de custos — ordem determinística (aprovado pelo dono em 10/12/2026; NÃO implementar antes dessa etapa)
- O sistema deve ter uma **sequência determinística de movimentações**, que respeite a **ordem efetiva de processamento**, para que todo recálculo **reproduza exatamente** os custos.
- Vale **inclusive** quando houver **entradas e ajustes de custo registrados no mesmo horário**: o empate de horário nunca pode deixar a ordem a critério do banco.
- **Achado de origem (10/12/2026):** hoje `custo_medio_ate` ordena por `criado_em` e, no empate, só garante "entrada antes de saída". Entre movimentos do mesmo tipo no mesmo instante, a ordem pode variar conforme o plano de execução da consulta. No teste da regra do CD, isso gerou 101 itens com diferença **apenas na última casa decimal**: maior diferença < R$ 0,000000001 por unidade e R$ 0,00 sobre o estoque. **Sem relevância financeira hoje**, mas um ajuste de custo (`quantidade = 0`) empatado com uma entrada poderia mudar o valor de fato.

### 4.2 Saldo de estoque
```
saldo_qtd = Σ entradas − Σ saídas        (por insumo + loja)
valor_em_estoque = saldo_qtd × custo_medio
```

### 4.3 Conversão NF-e → estoque
```
qtd_estoque  = qtd_da_nota × qtd_por_embalagem
custo_unit   = valor_unitario_da_nota ÷ qtd_por_embalagem   (por unidade de estoque)
```
Ex.: caixa com 24 un × 2 caixas = 48 un. | Caixa de 9 kg × 4 = 36 kg.
Auto-preenchimento lê o nome da embalagem ("CAIXA C/ 9 KG"→9, "20x900ml"→18 L).

#### 4.3.1 Recebimento — arquitetura aprovada CONCEITUALMENTE pelo dono (10/12/2026; nada implementado — cada fase exige autorização própria)
**Diagnóstico que motivou (somente leitura, `sql_avulso/recebimento_diag_p1..p5` e `recebimento_simulacao_p1..p3`):** um único fator por vínculo faz caixa/unidade/fardo do mesmo código entrarem com a mesma conversão (ex.: Konbu Mori ~10× o custo, Linguiça 5 kg como 1 kg, papel toalha ×12). O valor em R$ entra certo; a **quantidade** e o **custo por unidade** saem errados. 53% dos erros conhecidos passam em qualquer faixa de tolerância porque o **histórico já aprendeu o erro**.

**Princípios (preservar o processo atual de Compras):**
1. **Compras continua responsável** pela classificação e conversão, no **botão Corrigir do Monitor** (insumo, embalagem do fornecedor, qt. na embalagem, ★ padrão, lojas). **Nenhuma rotina nova nem cadastro obrigatório novo** — evoluir a estrutura existente (`insumo_fornecedores` + `insumo_fornecedor_lojas`).
2. **Insumo = finalidade operacional.** Vários produtos comerciais, marcas e fornecedores podem apontar para o **mesmo insumo** (ex.: "Amido de Milho" → Maizena), cada um com suas embalagens e fatores. **Nome da nota ≠ nome do insumo NÃO é erro.** O ato de Compras vincular é a confirmação da equivalência; depois disso, **nenhum alerta repetitivo por nomenclatura**.
3. O sistema distingue: **equivalência intencional** · **vínculo incorreto** · **duplicidade/ambiguidade** · **diferença de embalagem**.
4. **Várias embalagens por produto comercial + fornecedor**, uma **★ padrão**. A ★ é **preferência, não regra**: sugere e desempata quando nenhum sinal contradiz; **nunca resolve sozinha uma ambiguidade real**. Mesmo com **uma só embalagem**, o sistema verifica incompatibilidade com a nota.
5. **Uma embalagem nova NUNCA sobrescreve uma validada** (vira registro novo). Alterar o fator de embalagem validada = edição explícita, auditada, válida só daí pra frente.
6. **Nenhuma ambiguidade é resolvida pelo "primeiro registro encontrado".** Mais de um candidato → conferência.
7. **Abrangência:** unicidade, ★ padrão e identificação automática respeitam **empresa (tenant) e as lojas** em que o vínculo vale.

**Identificação automática (só sinais; quem decide é a embalagem confirmada por Compras):** código de barras, unidade comercial aprendida, relação qtd. tributável ÷ qtd. comercial, descrição ("C/12", "5KG"), preço. Dúvida ou inconsistência → o item fica para **conferência no mesmo botão Corrigir**, já com a sugestão pronta (1 clique). Na Loja/Portal: "aguardando Compras".

**Referência de custo — hierarquia** (produtos equivalentes podem ter preços diferentes; **não usar só o consolidado do insumo**):
1. produto comercial + fornecedor + embalagem;
2. produto comercial + fornecedor, normalizado na unidade de estoque;
3. insumo consolidado (equivalentes);
4. sem referência confiável → conferência (1ª compra/embalagem nova).
Só entradas **validadas** servem de referência (passaram sem alerta com embalagem validada ou foram confirmadas). O histórico atual nasce **"não validado"**. Usa-se **mediana** das últimas validadas (nunca a última compra isolada). Histórico **instável** (maior ÷ menor das últimas compras ≥ 2,5) = referência inválida até o saneamento.

**Conferência × alerta:** **segura o item** só por **sinal de embalagem** (fora de 1/3–3×; razão ≈ número inteiro como ×6, ÷12; referência instável/ausente; ambiguidade; conflito com dados do XML). **Alerta de preço** (padrão ±30%, configurável por categoria e, opcionalmente, por insumo) **não segura nada** — vai para Compras. Simulação: faixa % não muda a detecção, só o ruído (±20% = 2,3 conferências/loja/dia × 1/3–3× = 0,4).

**Vínculo incorreto:** o preço **não** é o único mecanismo. Na **criação/alteração** do vínculo, sinais auxiliares **leves** (descrição, categoria, NCM, faixa de preço) podem avisar possível incompatibilidade — sem bloquear e sem repetir após a confirmação. Revisão periódica (lista, não bloqueia) para casos que nenhum sinal pega (ex.: Graviola→Uva com preço igual).

**Motor central de recebimento:** **uma só regra** para Monitor, Portal e importação de XML — a mesma nota produz as mesmas quantidades e custos. Custo de aquisição = produto − desconto + frete + seguro + outras despesas + IPI + ICMS-ST + tributos **não recuperáveis** (regime e recuperação = **parâmetros por empresa**, a validar com a contabilidade). **Bonificação vinculada à compra do mesmo produto** (preferência do dono, a validar com a contabilidade): **custo total de aquisição ÷ quantidade total recebida**, preservando separadamente o **preço negociado**.

**Rastreabilidade:** cada item da nota guarda o **produto comercial, a embalagem, o fator, a quantidade, o custo (e componentes), a referência usada e quem/como decidiu** — preservados mesmo se o cadastro mudar. **Histórico de preço por produto comercial + fornecedor**; **estoque e custo médio consolidados por insumo e unidade**. A entrada atualiza o preço **só da embalagem usada** (hoje sobrescreve todos os vínculos do insumo+fornecedor).

**Itens que não movimentam estoque:** destino do vínculo = **estoque · despesa (conta gerencial) · patrimônio**, respeitando a natureza do item e a estrutura gerencial — sem insumos fictícios (frete, equipamento, uniforme).

**Fases (cada uma com autorização própria):**
- **R1** — rastreabilidade e captura de dados (campos extras do XML/Focus + registro por item do que foi usado). **Não muda o comportamento do recebimento.**
- **R2** — motor único (Monitor/Portal/XML) + política de custo parametrizável.
- **R3** — várias embalagens no Corrigir (fim da sobrescrita), histórico de edição, ★ como preferência, **proteção contra duplicidade/ambiguidade (antecipada da R5)** e identificação em **MODO OBSERVAÇÃO** (só registra o que pararia).
- **R4** — conferência ativa no Corrigir. **Só depois do modo observação (obrigatório).**
- **R5** — destino "não é estoque", limpeza de categorias duplicadas e aposentadoria da tabela antiga `vinculos_nfe` — **somente após migrar e validar tudo que depende dela (Auditoria de Conversão)**.
- **Saneamento do passado** (Konbu, Linguiça, Laranja…) = **Frente 4**, com metodologia própria. Sem correção retroativa sem autorização.

#### 4.3.2 R1 — rastreabilidade do recebimento (estado em 11/12/2026)
**Banco — INSTALADO em 11/12/2026, testes 13/13 OK** (`supabase/r1_rastreabilidade_recebimento.sql`, testes `sql_avulso/r1_testes.sql`):
- `nfe_itens` ganhou 9 colunas **opcionais**: `unidade_tributavel`, `quantidade_tributavel`, `valor_unitario_tributavel`, `gtin_comercial`, `gtin_tributavel`, `ncm`, `cfop`, `cest`, `dados_origem` (item original como veio: JSON da Focus ou o `<det>` do XML). Notas antigas ficam vazias (sem preenchimento retroativo).
- Tabela **`nfe_item_conversoes`** (somente-anexar): para cada entrada de NF-e guarda nota, item, entrada, loja, insumo, fornecedor, vínculo usado, como o vínculo foi achado (`vinculo_do_item` | `fornecedor_codigo`), embalagem, fator, quantidades (nota/recebida/estoque), custo, rateio da nota (`fator_custo_nota`: Monitor rateia; Portal = 1), origem, usuário e data. Não se edita nem se apaga; estorno só grava `estornado_em`; excluir nota/item só desfaz a ligação (o registro fica). RLS: cada empresa só lê o seu; ninguém grava pela API (só as funções do banco).
- `registrar_entrada_estoque` aceita um `rastreio` **opcional** e grava o registro na MESMA transação da entrada; sem `rastreio` funciona exatamente como antes. `processar_recebimento_nfe` (Portal) já envia o `rastreio`.
- Trava de instalação por impressão digital (md5) das funções: a instalação só roda se o banco estiver como conferido. Lição: o banco tinha a função igual ao repositório **menos 2 linhas de comentário** — conferir o código vivo antes de gerar SQL.

**R1b — INSTALADA em 11/12/2026, testes 13/13 OK** (Nori, Amido Maizena+Yoki no mesmo insumo, Coca CX 12 com rateio pelo Monitor, água FD 6 × CX 12, nota sem campos novos, fator alterado depois, reprocessamento, estorno, regravação de itens, somente-anexar, isolamento, saldos idênticos). **Publicação (11/12/2026):** Monitor CONFERIDO pelo dono com nota real (Brasil Norte 2199268/005: 2 itens, rateio 1,1155, registro = entrada) e PUBLICADO em produção **separado da importação de XML**; publicação do `nfe-webhook` AUTORIZADA (deploy manual); **importação de XML PUBLICADA em 11/12/2026** por decisão do dono com base nos testes automáticos, **sem conferência com XML real** (o dono não tinha arquivo disponível; nota já registrada não pode ser reimportada — a trava por chave de acesso barra). **R1 só é considerada concluída após validar todos os caminhos** (Portal, Monitor, Focus e XML) com registros reais em produção:
- **R1b** (`supabase/r1b_detalhes_conversao.sql`, testes `sql_avulso/r1b_testes.sql`): coluna `detalhes jsonb` no registro = fotografia do momento (produto comercial com GTIN/NCM/unid. tributável, vínculo usado inteiro, **composição do custo** — preço da nota, rateio, total da nota, fator de conversão, custo final — e quantidades). Portal envia `detalhes` com `rateio_aplicado=false` (evidência para a R2).
- **`nfe-webhook`** (Focus): grava os 9 campos nos dois pontos que montam itens (recebimento e reprocessamento). Regra num bloco **idêntico** ao de `app/src/lib/nfeItemCampos.ts` (teste automático compara os dois). Nunca lança erro: campo ausente/estranho = null; a R1 não impede importação. **Ordem: só publicar depois do SQL da R1 (já instalado).** Deploy manual (`--no-verify-jwt`).
- **Monitor** (`processarUma`): envia `rastreio` montado por `lib/nfeRastreio.ts` com os MESMOS números que já usava (nenhum cálculo mudou). **Corrigir e classificação de Compras intocados.**
- **Importação manual de XML**: `parseNfeXml` lê uTrib/qTrib/vUnTrib/cEAN/cEANTrib/NCM/CFOP/CEST + guarda o `<det>` original (`lib/nfeItemCampos.ts`); anti-duplicidade existente mantida (chave + upsert por `nfe_id,n_item`).
- Reprocessamento: o webhook não regrava itens de nota que já tem itens; o reprocessamento automático só pega notas `em_transito` (ainda sem entrada). Se itens forem regravados, o registro de conversão **fica** (só perde a ligação ao item; mantém nota e detalhes).

**R1 ENCERRADA para fins de continuidade (decisão do dono, 11/12/2026)** — as validações em produção abaixo seguem registradas como pendentes e em acompanhamento.

**Estado da validação prática (11/12/2026) — pendências não bloqueiam as próximas etapas:**
- **Monitor** — conferido com nota real no preview (Brasil Norte 2199268/005); acompanhar os primeiros registros em produção (`origem='monitor'`).
- **Focus (`nfe-webhook`)** — publicado na madrugada de 11/12; acompanhar as primeiras notas (campos preenchidos, `dados_origem`, sem duplicidade, sem `com_erro`, recebimento contínuo).
- **Focus — 1ª conferência em produção (11/12/2026, 10h45):** 20 notas, 26 itens; campos novos 26/26, item original 26/26, GTIN 11/26 (granel = "SEM GTIN", normal), 0 duplicados, 0 com erro; campos de sempre idênticos ao original. Achado: `nfe_itens.valor_unitario` é `numeric(12,4)` e arredonda preços com 6 casas (ex.: 3,159583 → 3,1596; < R$0,01 por item; total do item exato) — comportamento ANTIGO, só ficou visível com a R1. **Para a R2:** custo por *valor total ÷ quantidade* (ou preço original de `dados_origem`), não pelo unitário arredondado.
- **Portal** — instalado no banco; acompanhar os registros em produção (`origem='portal'`).
- **Importação manual de XML — VALIDAÇÃO PRÁTICA PENDENTE.** Publicada só com testes automáticos (`nfeItemCampos.test.ts`). Na primeira entrada manual por XML em produção, o dono solicita a consulta de conferência: campos armazenados (`nfe_itens` novos campos + `dados_origem.fonte='xml'`), rastreabilidade (`nfe_item_conversoes`) e valores registrados (registro = entrada de estoque).

**Reversão (revisada 11/12/2026 — o Portal já gera histórico legítimo em produção):** `sql_avulso/r1b_reversao.sql` volta às funções da R1; `sql_avulso/r1_reversao.sql` volta ao pré-R1. **Nenhuma das duas apaga histórico** (tabela, colunas, `detalhes` e o gatilho de marca de estorno são mantidos). Não existe script de remoção total. Telas e webhook: voltar o commit/versão anterior; o banco aceita entradas com ou sem `rastreio`.

**Limites:** a R1 só captura e registra. Não altera regra de conversão, política de custo, vínculos nem a rotina de Compras. Unificação das regras de recebimento = **R2**.

#### 4.3.3 Planejamento geral — sequência e dependências (APROVADO 11/12/2026 → mantido e atualizado em `ROADMAP.md`, que é o roadmap OFICIAL; esta tabela é o registro histórico da proposta)
Frentes paralelas **não são abandonadas** quando uma etapa prioritária avança — ficam listadas aqui com seu estado.

| Ordem | Etapa | Depende de | Por que nessa posição |
|---|---|---|---|
| 0 | Conferência noturna do custo teórico (E2.6a) | — | Gatilho definido pelo dono para preparar a E2.6b. |
| 1 | **E2.6b** — telas do custo teórico + trava da ficha | E2.6a funcionando | Prioridade do dono. Estrutura **não** fica condicionada à regularização de cadastro. Análise de impacto em **4 grupos**: (1) alterações decorrentes da nova metodologia; (2) distorções conhecidas nos dados; (3) custos parciais, estimados ou inválidos; (4) divergências ainda sem causa identificada. |
| 2 | **E2.7** — transferências pelo motor (requisitos §4.9.1) | motor de estoque (E2.1–E2.5) | Corrige a divergência conhecida do Fechamento (entrada × saída de transferência). Independe da R2: usa o custo médio válido da origem, seja qual for a regra de entrada. Essencial com o CD distribuindo. |
| 3 | **Estabilização do motor de custos** — ordem determinística (§4.1.1) + estorno por contra-lançamento (sem apagar linhas) | E2.7 | Antes de mudar a política de custo de entrada (R2), o recálculo precisa ser reproduzível e os estornos rastreáveis. |
| 4 | **R2** — motor único de recebimento (Monitor/Portal/XML) + política de custo parametrizável | R1 (dados), item 3; **parâmetros fiscais validados com a contabilidade** | Muda o custo das entradas daqui pra frente (ex.: Portal hoje sem rateio de impostos/frete). A R1 acumula evidência ( no Portal) para medir o impacto antes. Efeito na E2.6b: a fila recalcula sozinha — sem retrabalho de estrutura. |
| 5 | **R3** — várias embalagens no Corrigir + proteção contra duplicidade + identificação em **modo observação** | R2 | Com motor único, a regra de embalagem é implementada uma vez só (não 3). |
| 6 | **R4** — conferência ativa no Corrigir | R3 em observação (obrigatório) | |
| 7 | **R5** — destino "não é estoque", categorias duplicadas, aposentar `vinculos_nfe` | R4 + migração da Auditoria de Conversão | |
| 8 | **Frente 4 — saneamento do passado** (Konbu, Linguiça, Laranja, Empanação Hot/FP005, molhos Mori…) | soluções preventivas (R3/R4) | Metodologia própria; **sem correção retroativa sem autorização**. |

**Em paralelo (não bloqueiam e não são bloqueadas):** acompanhamento da R1 em produção (Focus, Monitor, Portal; **validação prática do XML pendente**); validações da operação (FP005 em insumo próprio, Molho Tare = Bomba Tare, Chocolate Belga/Ninho/Sriracha por entrada manual, Polpa Graviola); conferência das telas publicadas.

**Decisões do dono (11/12/2026):** (a) **E2.7 antes da R2**; (b) estabilização = **etapa própria**, mas o que dela é pré-requisito da E2.7 (contra-lançamento genérico, chave de ordem, valor congelado, origem sem custo) é resolvido **antes ou dentro** da E2.7 — análise em `ROADMAP.md` §4; (c) contabilidade **iniciada em paralelo** (documento de perguntas com casos práticos). Reforços: proteção contra duplicidade/ambiguidade pronta antes da R4; levantamentos da Frente 4 em paralelo; troca das credenciais expostas = prioridade de segurança; E1 concluída ≠ caminhos protegidos (só E3/E4 garante); arquitetura do PCP preservada e reaproveitando as estruturas atuais.

### 4.4 CMV Real
```
CMV_real = Σ (saídas de consumo × custo_medio)
```
⚠️ Hoje as saídas de consumo são **manuais** (PDV não baixa estoque) — ver §7.

### 4.5 CMV Teórico
```
consumo_teorico(insumo) = Σ vendas × (quantidade_g do insumo na ficha ÷ rendimento_porcoes)
CMV_teorico = Σ (consumo_teorico × custo_medio)
```

#### 4.5.1 E2.6b — medição de impacto (11/12/2026, somente leitura; `sql_avulso/e2_etapa6b_medicao.sql`)
Comparação: custo que as telas usam hoje (custo médio da loja → cadastro → 0) × custo teórico (E2.6a). CD fora dos pratos. **A E2.6b não altera custo médio oficial nem valor de estoque.**

| Grupo | Sushi PN | Mori | Joya |
|---|---|---|---|
| 1 Nova metodologia | 221 pratos mudam, média R$0,02/porção, 8 ≥ R$1 (máx +1,38 Ceviche Salmão Delivery) | 31 pratos, máx +0,41 | 38 pratos, máx +0,35 |
| 2 Distorções conhecidas | 72 pratos, 27 ≥ R$1, máx −6,14 (Shimeji @ Centro) | 22 pratos, 6 ≥ R$1, máx +2,44 (Tori Furai) | — |
| 3 Parciais/estimados/inválidos | 5 pratos com processado parcial | — | 12 pratos com parcial |
| 4 Sem causa identificada | — | 6 pratos, 4 ≥ R$1, máx −2,50 (Karamisso Ramen) | — |

**Achados (classificação conferida item a item):**
- Grupo 1: o valor de hoje é uma fotografia gravada no dia em que a ficha foi salva (data do custo = data da ficha em todos os casos); o teórico usa preços atuais. Maracujá: preço real varia por loja (R$16,99 × R$30) — teórico por loja correto. Molho Su (SPN): hoje usa cadastro da rede; teórico por loja → grupo 1.
- Grupo 2 — **custo médio de ingrediente distorcido na loja** (o teórico herda o erro): Shimeji @ Sushi Centro R$32,73 (preço pago sempre R$62,50; entrada a R$12,50) → Shimeji Refogado 106,84 (antigo, coerente) → 59,61; Maionese @ Centro 7,81 / Cidade Nova 21,66 / Djalma 33,59 (preço real ~R$14,95); Massa Tempurá Mori 72,85 (entrada a R$690/kg; típico ~46); Empanação Hot (FP005); molhos Mori (Ponzu/Ichiban/Nikiri).
- Grupo 3: CD Matriz sem custo de insumos (Crispy Couve 107,09 → parcial). **Requisito de tela: parcial nunca aparece como R$0** — marcado "parcial" com motivo.
- Grupo 4: Chassu (Mori) 63,23 → 38,20 — panceta custava R$28–40/kg antes de 01/08, não explica o antigo; Mel Karo (Mori) R$52–91/kg consistente, mas alto — confirmar embalagem/preço com Compras.
- **Conclusão:** a metodologia em si tem impacto pequeno; o impacto relevante vem de custo médio de ingrediente distorcido. A tela da E2.6b precisa mostrar a ORIGEM de cada custo da composição. Correção desses custos médios = Frente 4 (sem retroativo sem autorização).

#### 4.5.2 E2.6b — alerta de custo suspeito: avaliação com dados reais (11/12/2026; Regra B APROVADA pelo dono com a ressalva de gravidade — ver 4.5.3)
Aprovado pelo dono: alerta **só informativo** (não altera custo médio, teórico, quantidades nem estoque); **uma função central de referência de custo** (reaproveitada por R3/R4 e Compras), calculada pelas rotinas automáticas (telas só leem); termo **"sem alerta"** (nunca "confiável") enquanto as referências forem legadas/não validadas; estados simultâneos preservados (destaca o mais grave). Correção dos dados = Frente 4.

**Regra proposta (B):** compras = NF-e + manual, **120 dias**, mínimo **3**; dispara se (desvio ≥ **30%** da mediana OU fora de **1/3–3×**) E estoque atual coberto pelas compras do período (senão: "possivelmente explicado por estoque anterior"), **exceto** quando o custo médio está a até 10% da faixa das **3 últimas compras normais** (aumento/queda recente); **histórico instável** (últimas 5: maior ÷ menor ≥ 2,5) sempre dispara (no recebimento invalida a referência; aqui é motivo do alerta — mesma função, leituras diferentes). Sem referência = estado próprio (42% no Sushi PN).

**Números:** Sushi PN 90 (regra A) → **65** (B), **40 em ingredientes de fichas** (8 lojas, ~5/loja); Mori 20 → 16 (4 em fichas); Joya 4 → 3 (2 em fichas). Pega Shimeji Centro, Maionese Centro, Massa Tempurá, Creme de Leite, Cebolinha Centro; **não** alerta Maracujá, Banana, Maisena (variação legítima). Fronteira da regra A: ~metade alarme falso (aumento recente de preço, marcas equivalentes) → motivou o ajuste B.

**Limites declarados:** (1) erro **constante** (mesmo fator/vínculo errado sempre — Mel Karo?, Empanação Hot) não é detectável pelo histórico da própria loja → R3/R4 (sinais de embalagem); (2) **dois preços alternando** (Água Sanitária, Tônica, Maionese Cidade Nova/Djalma) = sinal de embalagem → R3/R4; (3) bases de custo diferentes entre caminhos (Monitor rateia, Portal não) → R2; (4) lojas abastecidas por transferência ficam "sem referência" → E2.7. Na E2.6b o alerta aparece só para ingredientes usados em fichas; a função avalia todos.

#### 4.5.3 E2.6b — DEFINIÇÃO FINAL do alerta (aprovada 11/12/2026) e pacote técnico (preparado, NÃO instalado)
**Dois níveis de gravidade, distintos (ressalva do dono):**
| Nível | Quando | Explicação (estoque anterior / últimas compras) |
|---|---|---|
| **Suspeita elevada** | custo médio **abaixo de 1/3 ou acima de 3×** a mediana | **NÃO suprime** — continua elevado mesmo com estoque anterior ou acompanhando as últimas compras |
| **Suspeita moderada** | diferença **≥ 30%** da mediana, estoque coberto pelo período e (histórico instável OU fora de ±10% das 3 últimas compras normais) | — |
| **Explicado** (sem destaque visual) | diferença ≥ 30% mas explicada por estoque anterior ou pelas últimas compras normais | alerta suprimido; **informação disponível para consulta** |
| Sem alerta / Sem referência / Não avaliado | < 30% · menos de 3 compras em 120 dias · sem custo médio ou processado | — |
Sempre **informativo**: sem bloqueio, sem correção automática. Mantidos todos os demais critérios da Regra B (120 dias, mín. 3, parâmetros configuráveis por empresa em `custo_referencia_parametros`, instabilidade como motivo, "sem referência" independente, referência marcada `legada_nao_validada`, propagação para processados e pratos com o ingrediente de origem e a receita intermediária "via", estados simultâneos, função central única `referencia_custo`).

**Pacote (arquivos):** `supabase/e2_etapa6b_p1_referencia_alertas.sql` (função central + avaliação + tabelas `custo_alerta`/`_historico`/`_fila`/`_execucoes` + view `custo_teorico_alertas` + rotinas cron `custo-alerta-fila` 2-59/5 e `custo-alerta-conferencia` 07:15 UTC) · `supabase/e2_etapa6b_p2_trava_custo_oficial.sql` (trava: ficha não grava mais `saldo_estoque.custo_medio` nem `insumos.preco_compra` de processado; motor, rotinas e exceção autorizada auditada continuam) · `sql_avulso/e2_etapa6b_testes.sql` (A01–A17 + B01–B06) · `sql_avulso/e2_etapa6b_reversao.sql`.
**Ordem de instalação (3 autorizações):** (1) SQL parte 1 → (2) publicar telas (FichaModal sem gravar custo; telas de margem/preço leem custo teórico + selo de situação/alerta) → (3) SQL parte 2. Nada retroativo: nenhum custo médio, quantidade, preço de cadastro, ficha ou histórico é alterado.

**Incidente 11/12:** a parte 2 foi rodada antes da parte 1 e das telas (o SQL dela tinha sido apresentado completo no chat, antes do da parte 1, e a ordem era só um comentário). Revertida na hora (0 travas); nenhum dado alterado. **Lição → regra para todas as etapas daqui em diante: ordem garantida TECNICAMENTE, não só por instrução.**
- Tabela `implantacao_etapas` (etapa, instalada_em, validada_em, detalhe; invisível ao app). Cada script registra a própria instalação; a validação é registrada por script próprio que confere condições técnicas (testes N/N após a instalação, conferência noturna sem falha, fila sem erro).
- Cada script confere os pré-requisitos no início e **desfaz tudo** se faltar algo: parte 1 exige E2.6a + pg_cron + colunas; parte 2 exige `e2_6b_p1` instalada E validada + `e2_6b_telas` validada; reversão da parte 1 recusa se a parte 2 estiver instalada.
- Instalação da parte 1 prova que não mexe no estoque: impressão digital (md5) de todas as quantidades/custos médios antes e depois da avaliação inicial; diferença = instalação desfeita.
- **Ensaio** (`sql_avulso/e2_etapa6b_p1_ensaio.sql`, gerado dos arquivos oficiais): instala + testa + termina com erro proposital que desfaz tudo — resultado dos testes ANTES da autorização de instalar.
- Arquivos: `e2_etapa6b_p1_validacao.sql` (V1–V5), `e2_etapa6b_p1_reversao.sql`, `e2_etapa6b_p2_reversao.sql`.

### 4.6 Sugestão de compras
```
sugestao = max(0, consumo_medio_diario × dias_cobertura − estoque_atual)
consumo_medio_diario = Σ(saídas de consumo no período) ÷ dias_do_periodo
```

### 4.7 Curva ABC (por faturamento)
```
ordena produtos por faturamento desc; acumula %:
  A = acumulado ≤ 80% | B = ≤ 95% | C = resto
```

### 4.8 Engenharia de cardápio
```
popularidade = quantidade_vendida ≥ média_de_quantidade
margem = (faturamento − custo) / faturamento ≥ média_de_margem
  alta pop. + alta margem = Joia | alta pop. + baixa margem = Estrela
  baixa pop. + alta margem = Abacaxi | baixa + baixa = Quebra-cabeça
```

### 4.9 Transferência entre lojas (movimento, NÃO consumo)
Uma saída tipo `transferencia` cria **DOIS** movimentos (transferência completa):
- **Saída** na loja de origem (reduz saldo), com o `custo_medio` da origem.
- **Entrada** na loja de destino (tipo `transferencia`), carregando o **MESMO** custo (média ponderada no destino).

O custo **"viaja junto"** com a mercadoria. Por isso **transferência NÃO entra no CMV** nem no consumo médio — vira CMV só quando o **destino consumir** (senão contaria 2×). Implementado em `estoque.html` (`salvarSaida`).

> ⚠️ **Divergência conhecida (10/12/2026):** hoje o Fechamento valoriza a **entrada** de transferência pelo custo gravado na entrada, mas a **saída** pelo custo médio do **final do mês** da origem. As duas pontas podem não se anular no consolidado. **Não presumir que a diferença é pequena** — depende do volume de transferências e da variação de custo no período. Correção = requisito obrigatório da **E2.7** (abaixo).

#### 4.9.1 Requisitos OBRIGATÓRIOS da E2.7 — transferências pelo motor central de estoque (aprovado pelo dono em 10/12/2026)
1. O **custo da transferência é definido no momento da movimentação**, pelo **custo médio válido da unidade de origem** naquele instante.
2. O **valor da saída na origem é exatamente igual ao valor da entrada no destino** (mesma quantidade × mesmo custo unitário).
3. O **custo da transferência fica registrado no histórico** da movimentação (as duas pontas, no razão do estoque).
4. O **Fechamento usa o valor registrado na transferência**, e **não** o custo médio do final do mês.
5. A **entrada participa normalmente do custo médio ponderado** da unidade de destino.
6. As **transferências internas se anulam corretamente no consolidado** da empresa.
7. **Estornos e correções preservam a rastreabilidade das duas pontas** (contra-lançamento ligado à transferência original; nunca apagar uma ponta só).

### 4.10 Finalidade da unidade — CD × unidade de venda (aprovado em 10/12/2026)
- A finalidade vem de **`lojas.is_cd`** (Configurações › Lojas › "Esta loja é um CD"). **Nunca** decidir pelo nome da unidade — um CD novo é só marcar a opção.
- No front: `useLoja()` expõe `lojasVenda` e `cdIds` (`app/src/lib/loja.tsx`). No banco: `custo_medio_ate(p_tenant, p_ate, p_loja, p_so_venda)` — com `p_so_venda = true` e sem loja, ignora as unidades CD; o padrão (`false`) mistura todas, inclusive o CD.
- **O CD NÃO entra em:** custo teórico dos pratos, Engenharia de Cardápio, média de "Todas" na Precificação, CMV teórico sobre vendas — **mesmo depois de começar a receber mercadoria**.
- **O CD TEM normalmente:** estoque, custo médio oficial, Kardex, transferências e **custo teórico dos processados** que produzir.
- **Impacto na Margem:** as **notas de compra do CD continuam valendo** como preço pago (quando o CD operar, é ele que compra). Transferência nunca conta como compra.
- **Três visões de CMV — não confundir:**
  1. **CMV Teórico dos pratos** → só unidades de venda.
  2. **CMV Real das lojas** → movimentações de cada unidade de venda (é o que a tela CMV Teórico × Real compara com o teórico).
  3. **CMV Real consolidado da empresa** → toda a estrutura de estoque, **inclusive o CD** (perdas, descartes e divergências do CD contam), **eliminando as transferências internas** para não duplicar. Base: Fechamento (que inclui o CD e separa EntT/SaiT). **Nunca excluir o CD de todas as análises de CMV Real.**
- **Diferenciar** a **variação do preço de compra no CD** (notas fiscais) do **impacto efetivo no custo médio das lojas** (entradas de transferência + razão do estoque com custo antes/depois). Hoje a arquitetura guarda os dois; uma visão própria do segundo fica para etapa futura.

---

## 5. ⭐ Fonte ÚNICA de custo (REGRA OFICIAL)

> **A fonte oficial de custo de um insumo é `saldo_estoque.custo_medio`** (da loja).
> Fallback, nesta ordem, só quando não houver custo médio:
> 1. `saldo_estoque.custo_medio`
> 2. `insumo_fornecedores.preco_unitario` (último preço de compra)
> 3. `insumos.preco_compra`

**Todo** relatório que precisa de custo (CMV por produto, Engenharia, CMV teórico/real,
ficha técnica) deve usar a **mesma função** `custoDoInsumo(insumoId, lojaId)` seguindo
essa ordem. É proibido cada tela inventar a própria fonte.

> Status: ✅ **implementado** — `custoDoInsumo()` / `custoFichaPorcao()` / `custoVendaItem()`
> em `utils.js`; PDV e CMV usam essa fonte única (mesmo CMV para o mesmo produto em todas as telas).

---

## 6. Padrões e validações obrigatórias

- Sempre filtrar por `tenant_id`. Estoque/movimentação sempre por `loja_id`.
- Conversão de embalagem **nunca** deve cair em fator 1 silencioso — avisar se faltar.
- Entrada exige `custo_unitario > 0`. Saída de perda exige `motivo`.
- Venda deveria exigir ficha técnica (ou custo) — senão CMV/ margem ficam falsos.
- Não permitir estoque negativo (parâmetro `permitir_negativo`, padrão **false**).

---

## 7. ⚠️ Divergências conhecidas (a corrigir)

1. ✅ **RESOLVIDO** — CMV usa fonte única de custo (`custoDoInsumo`) no PDV e no CMV.
2. **Venda (PDV) não baixa estoque** — `vendas_item` não gera `saidas_estoque`.
   Logo o **CMV Real não reflete vendas** e o "Teórico × Real" não fecha.
   ⏸️ Adiado: PDV ainda não será integrado. Quando for: o "código PDV" deve ficar numa
   **camada/de-para SEPARADA** (preferência do usuário — **não** misturar na ficha técnica).
   Os cadastros atuais (insumos/fichas) continuam válidos — a integração só adiciona a ligação,
   sem refazer cadastro.
3. ✅ **RESOLVIDO** — Custo por período (modo Everest): `custoMedioNaData()` reconstrói o
   custo médio na data. CMV, Movimentação e Fechamento usam o custo **da época** (fim do
   período filtrado; início p/ saldo anterior). Kardex já usava o custo do momento.
4. ✅ **RESOLVIDO** — Inventário gera movimento de ajuste (entrada/saída tipo `ajuste`),
   rastreável no Kardex/Movimentação, preservando o custo médio.
5. ✅ **RESOLVIDO (fator)** — o auto-reconhecimento de NF-e lê o fator SEMPRE do cadastro
   (`insumo_fornecedores.qtd_por_embalagem`); `vinculos_nfe.fator_conversao` virou só fallback
   legado, então não dá mais pra dessincronizar. (Custo em `preco_compra` × `custo_medio` segue
   como nota — são campos com papéis diferentes, não duplicação real.)
6. ✅ **RESOLVIDO** — Painel de Divergências em Análises (`divergencias.html`).
7. `vendas_item` possivelmente sem `loja_id` — risco ao operar com mais de uma loja.

---

## 8. Roadmap de padronização

1. ✅ `custoDoInsumo()` + PDV/CMV na fonte única (§7.1).
2. ⏸️ Elo Venda↔Estoque (§7.2) — adiado (PDV não integrado ainda).
3. ✅ Painel de Divergências (§7.6).
4. ✅ Inventário com ajuste rastreável (§7.4).
5. ✅ Fator de conversão: fonte única no cadastro — auto-reconhecimento lê do `insumo_fornecedores` (§7.5).
6. ✅ Custo por período (Everest) — CMV + Movimentação + Fechamento (§7.3).
