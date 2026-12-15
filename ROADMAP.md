# ROADMAP OFICIAL — Reestruturação do Aiko

> **Documento vivo.** Atualizado a cada etapa concluída. Detalhes técnicos de cada etapa ficam no
> `ARQUITETURA.md` (seções indicadas). Aprovado pelo dono em 11/12/2026.
> **Regra de ouro:** cada etapa tem autorizações separadas para **preparar**, **instalar** e **publicar**;
> nenhuma correção retroativa (saldo, custo, ficha, histórico) sem autorização específica.

**Última atualização:** 14/12/2026 — E2.6b **Parte 2 VALIDADA** com operação real (registro `e2_6b_p2` 14/12 15:46). Contenções de segurança de 13/12 conferidas na operação real (OK). Falta para encerrar a E2.6b: proteção de `ajustar_custo_medio` (etapa própria, autorização própria).

**Legenda:** ✅ concluída · 🔄 em andamento · ⏳ próxima · 📋 planejada · ⏸️ adiada · 🔁 em paralelo

---

## 1. Objetivo

Todo número do sistema — estoque, custo médio, CMV, custo das fichas — com **origem única, rastreável e
protegida**, servindo de base para o **PCP** (produção, porcionamento, lotes, validades, contagem de produção).

## 2. Princípios permanentes (não se reabrem a cada etapa)

1. **Estoque oficial único** — só muda por movimentação real, pelo motor de estoque.
2. **Consumo/custo teórico em paralelo** — informa, nunca altera o oficial.
3. **Corrigir pela origem** — movimento automático não se edita direto; correção = contra-lançamento rastreável.
4. **Robusto por dentro, simples por fora** — controles na estrutura; justificativa só em risco relevante.
5. **Ordem de implantação garantida tecnicamente** — cada script confere os pré-requisitos (`implantacao_etapas`) e
   desfaz tudo se faltar algo; não depende de execução manual na ordem certa.
6. **Sem retroativo** sem autorização; o passado é tratado na Frente 4.
7. **Arquitetura do PCP preservada** (aprovada 08/12/2026): estoque oficial único, consumo teórico paralelo, motor
   de transformação (produção e porcionamento), fichas versionadas, lotes e validades, Contagem de Produção,
   produção antecipada, calendário no Plano, compras + CD, piloto por loja. **O PCP reaproveita** o motor de estoque,
   o razão, o custo teórico, a referência central de custo e o controle de implantação construídos agora — nada
   disso será refeito.

---

## 3. Etapas — status, dependências e critério de conclusão

### Bloco A — Motor de estoque (base)

| Etapa | O que entrega | Depende de | Critério de conclusão | Status |
|---|---|---|---|---|
| Contenção do recálculo | Recálculo só simula; aplicar só custo, com motivo | — | 15/15 testes | ✅ 09/12 |
| Números padrão BR | Leitura única de números; ambíguo recusado | — | Publicado | ✅ 09/12 |
| **E1** — Razão do estoque | Livro-caixa só-anexar de todo movimento; motor criado | — | 22/22 testes; observação ativa | ✅ 09/12 (observação contínua) |
| **E2.1** Saída/entrada/perdas | Pelo motor | E1 | 18/18 + publicado | ✅ 09/12 |
| **E2.2** Edição de saída + ajuste | Pelo motor; proteção de movimento automático | E2.1 | 20/20 | ✅ 09/12 |
| **E2.3** Exclusão entrada, estorno NF-e, ajuste custo | Pelo motor + auditoria | E2.2 | 14/14 + publicado | ✅ 10/12 |
| **E2.4A/B** Proteções + estorno excepcional | Mês fechado, dependências, permissões especiais | E2.3 | 20/20 e 21/21 + publicado | ✅ 10/12 |
| **E2.5** Inventário | Pelo motor; não contado ≠ zero; reabertura com permissão | E2.4 | 20/20 + publicado | ✅ 10/12 |
| **E2.6a** Custo teórico paralelo | Custo teórico por loja, fila + conferência noturna | E2.5 | 19/19; conferência noturna OK | ✅ 10/12 |
| **E2.6b** Telas + trava da ficha | Referência central de custo, alertas, telas com custo teórico, ficha não grava custo oficial | E2.6a | ver §3.1 | 🔄 |
| **E2.7** Transferências e CD pelo motor | Requisitos §4.9.1 + pré-requisitos da §4 deste roadmap | E2.6b | ver §4 | ⏳ (decidido: antes da R2) |
| **Estabilização do motor de custos** | Ordem determinística em todo recálculo; contra-lançamento em todos os fluxos; recálculo reproduzível | E2.7 | Recálculo completo reproduz 100% dos custos atuais (0 divergência); nenhum fluxo apaga linha | 📋 etapa própria |
| **E2.8** Fechamento versionado + retificação com recálculo cronológico | Aproveita o fechamento atual (custo próprio de cada mês, totais gravados, sequência Everest). Complementa: (1) **fechamento versionado** — congelar totais **e** detalhe por insumo (detalhe = total), reabrir sem apagar (responsável, data, motivo), versão vigente usada nos relatórios, versões anteriores consultáveis; (2) **retificação pela origem** — corrige o lançamento original sem sobrescrever, permissão especial, justificativa, simulação por competência, auditoria; (3) **recálculo cronológico** da data do fato até hoje, com continuidade EF(N−1)=EI(N); correção só de custo preserva quantidades contadas e **revaloriza o inventário em nova versão**; cascata para transferências, processados/PCP e custo teórico (desde 10/12). Ajuste retroativo "sem origem" só como exceção. Proposta: `E2_8_RETIFICACAO.md` (local) | Estabilização (ordem determinística/recálculo reproduzível) + E2.7 (contra-lançamento, custo de transferência rastreável). Versionamento do fechamento pode vir antes | Retificação de teste recalcula todos os meses atingidos com 0 divergência; quantidades preservadas; versões anteriores intactas; relatórios usam a versão vigente | 📋 proposta aprovada em conceito 14/12 — não autorizada |
| **E3/E4** — Bloqueio total de gravação direta | Saldo só pelo motor | E2 completa (até E2.7) + estabilização | ≥ 7 dias sem gravação por fora após a E2 **e** todos os fluxos exercitados, inclusive raros (inventário, estorno, cron, CD) + aprovação | 📋 |

> ⚠️ **A conclusão da E1 NÃO significa que todos os caminhos de gravação estão protegidos.** A E1 observa e
> registra; a garantia de que nada grava fora do motor só existe após a **E3/E4**.

#### 3.1 E2.6b — sequência

| Passo | Critério | Status |
|---|---|---|
| Parte 1 (referência central + alertas) | Instalada; testes 18/18 | ✅ 11/12 12:26 · 19/19 |
| V3 — rotina de 5 min | Rodadas com sucesso, 0 falhas | ✅ aprovada 11/12 |
| V4a — conferência noturna, agendador, alertas | Conferência sem falha | ✅ concluída 13/12 (conferência 12/12 03:15: 3.069 itens, 0 falhas; fila 436/436 com sucesso; 2 alterações da conferência explicadas — só contagem de compras, sem efeito) |
| V4b — validação prática da fila | Toda alteração real de custo médio reavaliada | ✅ concluída 13/12 (128 de 128 itens reavaliados, 154 mudanças reais, 0 falhas) |
| V5 — registro da validação | Script recusa se algo faltar; idempotente | ✅ concluída 13/12 00:52 (pré-verificação 8/8 OK; trava P2 = 0) |
| Telas (preparar → preview → publicar) | Selo de situação/alerta; ficha não grava custo; registro `e2_6b_telas` com verificação técnica do caminho antigo desativado | ✅ PUBLICADO main fd5782f 13/12 ~13:22; homologação "conferido"; pós-publicação OK (Parte 2=0, processado alterado sem movimentação=0, filas 4/4, 0 falhas); registro `e2_6b_telas` VALIDADO 13/12 13:41 (E2_6B_TELAS.md) |
| Parte 2 (trava) | Só com `e2_6b_p1` e `e2_6b_telas` validadas (bloqueio técnico); B01–B06 + regressão 6a 19/19 | ✅ INSTALADA 13/12 14:26 · B01–B11 11/11, regressão 6a 19/19 · **VALIDADA com operação real 14/12 15:46** (registro `e2_6b_p2`): entrada NF-e, entrada manual e saída ocorreram sem bloqueio indevido; 0 gravação direta em processado; 0 exceções; rotinas OK (4 rodadas das filas com "job startup timeout" 11:05–11:15 = agendador, sem impacto). Fluxos ainda NÃO UTILIZADOS (conferir na 1ª ocorrência): produção, perda, transferência, inventário, ajuste, estorno, salvar ficha, movimentação de processado |
| Proteção do ajuste de custo médio (etapa separada, ANTES do encerramento da E2.6b) | `ajustar_custo_medio` p/ TODOS os insumos: permissão específica validada no banco (tem_permissao_especial), empresa+loja, justificativa obrigatória (efetiva, não só tamanho), período fechado, custo anterior/novo, quantidade, impacto financeiro, responsável/data/hora, histórico+auditoria | 📋 APROVADA pelo dono 13/12 (permissão específica + categoria obrigatória + descrição + impacto financeiro) — antes de conceder: apresentar lista empresa × grupo × lojas que hoje usam a tela; preparar com autorização própria |
| **Permissões no banco para TODAS as funções de movimentação** (etapa própria, ANTES da proteção definitiva E3/E4) | Vulnerabilidade de autorização: hoje entrada/saída/perda/transferência/ajuste de quantidade/recálculo conferem só login+empresa no banco — um usuário logado sem a permissão da tela consegue chamá-las direto (ex.: entrada manual indevida muda o custo médio oficial). Passar pelo motor e ter auditoria ≠ estar autorizado. Requisitos: reutilizar a estrutura de permissões existente (sem estrutura paralela); respeitar empresa, loja, grupo e usuário; impedir chamada direta sem autorização; preservar operações automáticas legítimas (NF-e, cron, CD, recálculo); testes de acesso autorizado e NÃO autorizado | 📋 registrada 13/12 — NÃO iniciar |

### Bloco B — Recebimento de notas

| Etapa | O que entrega | Depende de | Critério de conclusão | Status |
|---|---|---|---|---|
| **R1/R1b** Rastreabilidade | Registro por item de como foi convertido e custeado | — | 13/13 + 13/13; validação prática dos 4 caminhos | ✅ encerrada p/ continuidade (pendências §6) |
| **R1c** Proteção básica antecipada (proposta 14/12, aguardando decisão de ordem) | Antecipa da R3 só o mínimo, porque a brecha está aberta: o motor, ao registrar entrada manual ou processar NF-e, procura o lançamento equivalente pelo outro caminho e devolve **suspeita** → a tela mostra a nota/entrada encontrada e pede confirmação com justificativa (sem bloqueio automático; registrado na auditoria). Comprovação, conciliação e bloqueio ficam na R3 | — (independe da R2) | Suspeita aparece nos 5 caminhos e nos 2 sentidos; testes com compra repetida legítima (não pode virar bloqueio) | 📋 não autorizada |
| **R2** Motor único + política de custo | Mesma nota = mesmo custo (Monitor/Portal/XML), por **matriz de regras** (empresa × estabelecimento × categoria × natureza da operação × vigência) | R1, estabilização, **respostas da contabilidade** convertidas em matriz e **conferidas pela contabilidade** | Casos práticos do documento da contabilidade batem; mesma nota nos 3 caminhos = mesmo custo. **Nenhuma regra fiscal por suposição**: ponto sem resposta fica sem regra automática | 📋 (11/12: abordagem mudou — metodologia própria do AIKO (CPC 16 + mercado), contabilidade valida só parâmetros fiscais; estudo em Claude Doc "R2 — Metodologia AIKO de custo de aquisição"; arquitetura revisada 13/12 em `R2_ARQUITETURA_CUSTO.md`) |
| **R3** Várias embalagens + proteção contra duplicidade/ambiguidade + identificação em observação | Fim da sobrescrita; ★ como preferência. **Ampliada 14/12:** proteção CENTRAL contra duplicidade **entrada manual × NF-e** em todos os caminhos (Entrada manual ERP, Entrada do Portal, Monitor, Focus, XML), nos **dois sentidos** (manual após NF-e e NF-e após manual); valor/quantidade iguais NÃO bastam como prova (compras repetidas têm o mesmo valor) → distinguir **duplicidade comprovada** × **suspeita**; **conciliação** de NF-e com recebimento manual anterior sem duplicar o movimento de estoque; tudo dentro do motor central (sem mecanismo paralelo). Entrada manual com **embalagem + quantidade recebida** e conversão automática (mesma arquitetura de embalagens) | R2 (a parte de duplicidade pode ser antecipada — ver R1c) | Proteção contra duplicidade/ambiguidade **ativa e testada**; modo observação com relatório aprovado | 📋 |
| **R4** Conferência ativa no Corrigir | Segura nota com sinal de embalagem | R3 em observação **e proteção contra duplicidade/ambiguidade pronta** (obrigatório) | Taxa de conferência aceitável medida na observação | 📋 |
| **R5** Destino "não é estoque" + limpeza | Despesa/patrimônio, categorias, fim de `vinculos_nfe` | R4 + migração da Auditoria de Conversão | — | 📋 |

### Bloco C — Saneamento do passado (Frente 4)

| Etapa | Status |
|---|---|
| Levantamentos e preparação da metodologia (Konbu, Linguiça, Laranja, Empanação Hot/FP005, molhos Mori, Shimeji, Maionese, Massa Tempurá, inventários 30/09 e 31/10…) | 🔁 pode avançar em paralelo (só leitura) |
| Duplicidade entrada manual (Portal) × NF-e — **Sushi Paraíba (out/26)** | 📋 registrado 14/12, caso separado: 191 pares 1-para-1; prova forte (mesma qtd + mesmo fornecedor) 117 = R$ 13.614; provável total R$ 27.211; 42 com unidade errada (custo afetado). Quantidade já acertada pelo inventário de 31/10; custo pendente. Sem exclusão/correção em massa |
| Duplicidade entrada manual (Portal) × NF-e — **Sushi Centro (nov/26)** | 📋 registrado 14/12, caso separado: 164 pares 1-para-1; prova forte 37 = R$ 2.780 (manual sem fornecedor reduz a prova, não a evidência de item/valor/data); provável total R$ 20.009; 56 com unidade errada. Depende do inventário de novembro feito tardiamente. Sem exclusão/correção em massa |
| Saneamento definitivo | 📋 etapa própria, após soluções preventivas (R3/R4), com autorização caso a caso |
| Pendências vindas da E2.6b (13/12) — **sem correção automática de ficha** | 📋 (1) processados com maior divergência oficial × teórico: Empanação Hot (R$ 13,00 igual nas 8 lojas × R$ 2,00–3,02), Molho Spice (+73%, parcial), Geleia Maracujá (+32% a +63%), Molho Ceviche (+32% a +50%), Shimeji Refogado (−44%), Crispy Couve (−32%), Massa Empanação (−34%), Shari Matriz/CD (parcial), Chassu Mori (−40%), Molho Ponzu e Molho Nikiri Shoyu Mori (alta no prato); 31 processados sem custo oficial (22 SPN, 9 Mori). (2) pratos com custo incompleto (30 dias): Sushi PN 426 pratos-loja / 25.440 un (15,6% das unidades); Mori 7 / 1.177 (30,9%); Joya 12 / 714 (39,1%). Consultas: `sql_avulso/e2_etapa6b_impacto_pratos.sql`, T3 em `E2_6B_TELAS.md` |

### Bloco D — PCP (após a base)

Fases do roadmap do PCP: versionamento de fichas → motor de transformação (produção/porcionamento) → Contagem de
Produção + lotes/validades + Portal → teórico/reconciliação → planejamento/calendário → compras + CD → piloto
(Parque Laranjeiras, a confirmar) → expansão. **Reaproveitam** as estruturas dos blocos A e B. 📋

### Bloco S — Segurança, Usuários e Permissões (frente própria, aprovada 13/12/2026)

**Objetivo:** uma arquitetura **centralizada** de autorização para todo o AIKO (ERP e Portal do Gerente), **corrigindo e
ampliando** a estrutura existente (usuários, grupos, `permissoes`, `permissoes_especiais`) — **sem estrutura paralela e sem
reconstruir**. Diagnóstico de 13/12: `sql_avulso/diagnostico_rbac.sql` + `diagnostico_rbac_complemento.sql`.

**Diretrizes:** reutilizar usuários/grupos/permissões · validar empresa, loja, funcionalidade e ação num ponto único ·
ERP e Portal distintos, mesma autorização · ver / incluir / editar / excluir separados · permissões específicas para
operações sensíveis · validação **no banco**, não só na tela · impedir gravação direta que contorne as funções ·
restringir também a **leitura** ao escopo autorizado · **negado por padrão** · funcionalidade nova nasce bloqueada para
grupos comuns · vínculo do grupo por identificador (não por nome) · revogação respeitada em sessão aberta · preparar
login único com acesso a várias empresas. **Não mudar a regra geral antes de configurar os grupos atuais e garantir a
continuidade operacional.**

| Etapa | Conteúdo | Depende de | Status |
|---|---|---|---|
| S0 | Diagnóstico (código + banco) e classificação das funções e tabelas | — | 🟡 em andamento (complemento só leitura) |
| S1 | Configurar os grupos atuais (todas as empresas) e a matriz do Portal — sem mudar regra; lista usuário → grupo aprovada pelo dono | S0 | 📋 |
| S2 | Função central de autorização no banco (empresa · loja · funcionalidade · ação), lendo a MESMA matriz; **modo sombra** (registra o que seria negado, não bloqueia) | S1 | 📋 |
| S3 | Proteção do `ajustar_custo_medio` (permissão específica) — **requisito de encerramento da E2.6b** | — (usa `permissoes_especiais`) | 📋 aprovada, não iniciada |
| S4 | Funções de movimentação de estoque e NF-e passam a exigir autorização + fechar gravação direta nas tabelas que as contornam (prioridade às críticas; integrado à E3/E4, **sem deixar crítica aberta indefinidamente**) | S2 (sombra limpo) | 📋 = linha "Permissões no banco…" do Bloco A |
| S5 | Tela de permissões com 4 ações; Portal lendo a mesma matriz | S1, S2 | 📋 |
| S6 | Virada para **negado por padrão** (grupo configurado, tela nova, usuário sem grupo) — por empresa: Testes → Joya → Mori → Sushi PN | S1, S2, S5 | 📋 |
| S7 | Leitura restrita ao escopo de loja (políticas de leitura) | S2 | 📋 |
| S8 | Vínculo usuário → grupo por identificador | S5 | 📋 |
| S9 | Preparação de login único multiempresa | S8 | 📋 |
| S10 | **Administrador da plataforma × administrador da empresa**: o admin de uma empresa cliente NÃO altera plano, assinatura, status administrativo nem exclui a empresa — isso é exclusivo da administração da plataforma (AIKO). Contenção inicial: na tabela de empresas o app só altera o nome | S2 | 📋 registrada 13/12 (contenção inicial proposta) |
| SC | **Contenções imediatas** (antes das etapas): funções expostas fechadas a visitante/app (13/12, aplicada); tabelas sensíveis — acessos a outros sistemas, lojas, empresas, operadores, tabelas antigas — gravação só por admin/escopo de loja + auditoria sem credenciais | S0 | ✅ funções aplicadas 13/12; tabelas aplicadas 13/12 23:25 (testes S00–S09 + Z01 todos OK) — validar na operação real 14/12 |

Detalhamento técnico (arquitetura, riscos, testes, migração) mantido **fora do repositório público**.

---

## 4. Estabilização × E2.7 — o que precisa vir ANTES ou DENTRO das transferências

Análise feita em 11/12/2026 para não construir a transferência e refazê-la depois.

| Requisito | Por que afeta a transferência | Onde resolver |
|---|---|---|
| **Estrutura genérica de contra-lançamento** (movimento de estorno ligado ao original, nunca apagar) | Requisito 7 da E2.7 exige estorno preservando as duas pontas. Se fizermos um estorno "só de transferência", a estabilização teria de refazê-lo | **Dentro da E2.7**, desenhada genérica (serve depois para saída, perda, NF-e); a estabilização só estende aos outros fluxos |
| **Chave de ordem determinística gravada no movimento** (sequência do razão + operação que liga as duas pontas) | Distribuição do CD grava muitas entradas no mesmo instante; empate de horário com ajuste de custo pode mudar o custo do destino num recálculo | **Dentro da E2.7**: gravar a chave de ordem e o vínculo da operação nas duas pontas. Reescrever todos os recálculos para usar a chave fica na estabilização (sem refazer a transferência) |
| **Valor da transferência congelado** (o recálculo usa o valor registrado, nunca reavalia) | Requisitos 1, 2 e 4: saída = entrada, Fechamento pelo valor registrado. Um recálculo que reavaliasse a transferência quebraria a anulação no consolidado | **Dentro da E2.7**: regra + teste de que recálculo/Fechamento/custo por data usam o valor registrado |
| **Origem sem custo médio oficial** (ex.: preparos do CD — hoje a produção não movimenta estoque; Sriracha/CD sem custo) | A transferência precisa de um valor; não pode entrar R$ 0 silencioso no destino | **Decisão dentro da E2.7**: bloquear, ou transferir com custo marcado "estimado" (custo teórico) e pendência. Solução definitiva = motor de produção do PCP |
| **Transferência com data passada** | O "custo médio da origem naquele instante" pode ter mudado depois | **Decisão dentro da E2.7** (proposta: data = momento do registro; data passada só com exceção autorizada) |
| **Divergência no recebimento** (enviou 10, chegou 9) | Define se a transferência tem estado "em trânsito" e onde fica a diferença | **Decisão dentro da E2.7** |
| Correção do tipo `transferencia` (hoje recusado pelo banco — transferência nunca funcionou) | Pré-condição técnica | **Dentro da E2.7** |
| Ordem determinística em TODOS os recálculos, contra-lançamento nos demais fluxos, recálculo 100% reproduzível | Não muda a transferência se os 3 primeiros itens acima forem feitos | **Estabilização** (etapa própria, testes próprios) |

---

## 5. Frentes em paralelo (não bloqueiam e não são bloqueadas)

| Frente | Prioridade | Status |
|---|---|---|
| 🔒 **Troca das credenciais expostas** (senha do acesso financeiro somente-leitura; segredos gravados em texto nas rotinas agendadas) | **ALTA — segurança, independente das etapas** | ⏳ preparar plano de troca |
| Contabilidade — parâmetros fiscais da R2 | Alta (dependência mais lenta) | 🔁 respostas do Sushi PN recebidas 11/12; 2ª rodada NÃO enviada — vira ficha de parâmetros da metodologia AIKO. Próxima consulta REDUZIDA às prioritárias: regime tributário, aproveitamento efetivo de créditos hoje, particularidades fiscais do Amazonas, reforma tributária |
| Frente 4 — levantamentos e metodologia | Média | 🔁 só leitura |
| Acompanhamento da R1 em produção | Contínua | 🔁 |
| Validações da operação (FP005 em insumo próprio, Molho Tare = Bomba Tare, Chocolate Belga/Ninho/Sriracha, Polpa Graviola) | Média | 🔁 |

## 6. Pendências registradas

| Pendência | Origem | Status |
|---|---|---|
| Validação prática da importação de XML (dono pede a consulta na 1ª entrada real) | R1 | pendente |
| Orientar gerentes: compra com NF-e NÃO se lança na Entrada do Portal (entrada manual só para compra sem nota) — proteção provisória até R1c/R3 | Investigação 14/12 | dono |
| Acompanhar registros do Portal (`origem='portal'`) | R1 | pendente |
| Validação prática da fila de alertas com alteração real de custo médio | E2.6b V4b | ✅ concluída 13/12 (128/128) |
| Corrigir inventários de 30/09 e 31/10 (Saco Talher, Kit Kat…) | lembrete do dono | pendente |
| Confirmar se a ordem "chave antes da busca" em `editar_saida_estoque` já foi corrigida | E2.3 | a confirmar |
| Estornos por contra-lançamento (inclusive perdas) | E2 | → E2.7 (estrutura) + estabilização |
| Integração venda → baixa de estoque (PDV) | §7.2 ARQUITETURA | ⏸️ adiado |
| **Compras — análise de fornecedores por custo efetivo de aquisição** (preço negociado × custo efetivo após créditos/frete/ST; ex.: fornecedor nominalmente mais caro pode ter custo efetivo menor) | Diagnóstico R2 11/12 | 💡 possibilidade registrada — depende da R2 e das definições fiscais; NÃO implementar agora |
| **Rodízio — relacionar custo teórico dos pratos servidos ao faturamento dos ingressos** (ingresso sem ficha não é erro; ligar sem duplicar receita nem custo) | Diagnóstico R2 11/12 | 💡 registrado — estudo futuro |
| **Bebidas — CMV teórico ~40% (Coca Zero lata 43,8%)** | Diagnóstico R2 11/12 | ⏸️ analisar dentro de um estudo de precificação e margem |

## 7. Histórico de atualizações

| Data | Atualização |
|---|---|
| 11/12/2026 | Roadmap oficial criado. Decisões do dono: (a) E2.7 antes da R2; (b) estabilização como etapa própria, com pré-requisitos resolvidos antes/dentro da E2.7 (§4); (c) contabilidade iniciada em paralelo. E2.6b parte 1 instalada, testes 19/19, V3 aprovada. |
| 11/12/2026 | Respostas da contabilidade (Sushi PN) recebidas: Lucro Real trimestral; ST/DIFAL integram; frete rateado pelo valor; data = recebimento. Pendentes de esclarecimento: crédito de ICMS/PIS/COFINS × "integra"; CBS/IBS; transferências CD→loja; mudança de regime; ZFM; precisão. Nenhuma regra implementada. |
| 11/12/2026 | R2: dono mudou a abordagem — metodologia própria do AIKO baseada no CPC 16 e nos ERPs de mercado (Protheus, Omie, Sankhya, SAP B1); contabilidade valida só particularidades tributárias. Estudo preparado (só pesquisa/planejamento; cronograma inalterado; CD preparado, fora da operação). |
| 11/12/2026 | R2: dono aprovou a DIREÇÃO conceitual (CPC 16, 4 valores, motor único, parametrização, histórico) e pediu aprofundamento: cruzamento das 4 fontes (34 respostas da contabilidade classificadas: 15 aproveitar, 9 ressalvas, 4 divergências, 6 postergar), conciliação em 2 conferências, bonificação sem custo zero automático, regras gerais + exceções, custo provisório, ajustes posteriores, transformação nas lojas, simulação só-leitura. Nenhuma implementação autorizada. |
| 11/12/2026 | R2: diagnóstico/simulação SÓ LEITURA concluído (7 partes). 803 notas com XML completo (de 9.165); simulação Sushi PN: salmão −16,7% (crédito ICMS) a −17,9% (+PIS/COFINS); CMV à la carte 27,7% → 25,7% (D) / 25,2% (E); estoque −4,4%/−5,5%. É crédito potencial, NÃO economia. Limitações e perguntas à contabilidade registradas no estudo. Recuperação em massa de notas NÃO autorizada. Nada alterado no banco. |
| 11/12/2026 | Diagnóstico R2 APROVADO como estudo preliminar. Ressalvas do dono: simulação ≠ economia, ≠ redução efetiva de CMV, ≠ lucro; cobertura 803 notas ≈ 8,8% → estimativas preliminares; 27,7% = CMV TEÓRICO do à la carte + bebidas no escopo analisado (não é CMV real da rede); verificar se a contabilidade JÁ aproveita os créditos (divergência pode ser só de valorização no AIKO). Registrados: análise de fornecedores por custo efetivo (Compras), rodízio ingresso × custo teórico, CMV de bebidas (precificação). Sem alterar `preco_compra`, sem recuperação em massa de XML, CD preparado sem ativação. R2 permanece EM PLANEJAMENTO aguardando definições fiscais. Cronograma inalterado: próxima = V4a/V4b da E2.6b (12/12 após 03:15). |
| 11/12/2026 | Dono informou (Sushi PN): regime = **Lucro Real**; no Amazonas a empresa é **isenta de PIS/COFINS** → crédito de PIS/COFINS NÃO entra no custo (cenário E da simulação descartado; vale só o cenário D, que ainda depende da resposta sobre ICMS). Registrado como informação do dono; vira regra só após conferência na ficha de parâmetros (vigência + base legal; atenção à reforma em 2027). Pendentes à contabilidade: aproveitamento atual de ICMS, regime especial de ICMS no AM, CBS/IBS. |
| 11/12/2026 | Regimes informados pelo dono (base do perfil fiscal por empresa da R2): **Sushi PN = Lucro Real**, **Mori = Lucro Presumido**, **Joya = Simples Nacional**. Leitura preliminar: Joya (Simples) não toma crédito nas compras → custo = total pago (método atual já adequado); Mori (Presumido) sem crédito de PIS/COFINS, ICMS em aberto; Sushi PN só ICMS em aberto. A confirmar na ficha de parâmetros. |
| 13/12/2026 | Contabilidade respondeu só sobre CBS/IBS: "não vai mudar muita coisa" (resposta genérica — registrada como sinal, sem virar regra). Perguntas de ICMS (aproveitamento atual + regime especial no AM) seguem SEM resposta — são as únicas que podem mudar o custo. R2 continua em planejamento. |
| 13/12/2026 | Pesquisa (legislação pública, fontes 2006–2025, a confirmar na versão vigente): RICMS/AM art. 13 §22-A (Dec. 34.324/2013 + 34.464/2014) — bares/restaurantes que emitem SÓ NFC-e podem optar por carga efetiva de 3,5% nas refeições, **vedado qualquer crédito de ICMS**; §21 = redução de 30% na base (refeições, exceto bebidas). Se o Sushi PN/Mori usarem o regime de 3,5%, o cenário D também cai e o método atual (custo = total pago) já está correto. Pergunta ao contador reduzida a 1 sim/não. |
| 13/12/2026 | Dono informou: **Sushi PN NÃO usa o regime especial** (certeza) → ICMS normal, crédito nas compras POSSÍVEL (cenário D segue em aberto; pode ser parcial se houver a redução de 30% do §21 com estorno proporcional). **Mori USA regime especial** (dono acha ~4%, sem certeza) → sem crédito de ICMS; método atual (custo = total pago) adequado para Mori e Joya. Pendente ao contador só p/ Sushi PN: aproveita hoje o ICMS das compras? integral ou proporcional? |
| 13/12/2026 | R2: revisão de ARQUITETURA aprovada (conceito) → `R2_ARQUITETURA_CUSTO.md`. Simplifica a EXPERIÊNCIA, não o motor: (1) config. básica (regime, regime de ICMS, tratamento dos créditos por tributo, metodologia de custeio); (2) padrão CPC 16 — empresa sem créditos opera sem regra fiscal (custo = total pago); (3) avançada opcional (CNPJ/estab./CFOP/NCM/CST/categoria/produto/natureza/vigência) preservada; (4) recebedor não decide impostos — motor aplica; (5) 1 custo oficial por empresa/estab. + visões bruto/líquido sem duplicar estoque; (6) não confirmado = método atual marcado provisório, sem presumir crédito pelo regime; (7) multissegmento. CD preparado sem ativação. Nenhuma implementação autorizada. |
| 13/12/2026 | R2: 3 ressalvas do dono registradas em `R2_ARQUITETURA_CUSTO.md`: (1) nenhuma regra definitiva por empresa no código — tudo parametrizado e versionado, nossas empresas usam a mesma parametrização dos futuros clientes; (2) total da nota ≠ custo bruto — 5 conceitos distintos (preço negociado, valor financeiro, custo bruto, custo líquido de créditos, custo médio ponderado); (3) créditos independentes por tributo, com regra geral + exceções. Estudo (Claude Doc) a atualizar quando a ferramenta voltar. **Discussão da R2 encerrada temporariamente** — retorno ao cronograma: V4a da E2.6b. |
| 13/12/2026 | E2.6b: **V4a e V4b concluídas** (aprovadas pelo dono). Conferência noturna 12/12 03:15 sem falhas; agendador 436/436; 128 de 128 alterações reais de custo médio reavaliadas pela fila. 2 alterações da conferência = contagem de compras na janela de 120 dias (compra a mesmo preço não aciona a fila; atualiza na madrugada — atraso ≤ 24 h aceito, sem efeito em custo). V5 apresentada para revisão; execução não autorizada. |
| 13/12/2026 | E2.6b: **Parte 1 VALIDADA** — V5 executada 00:49, desfeita na sequência por execução acidental do bloco de reversão (V5.3), e reexecutada 00:52 (estado final conferido: validada, trava P2 = 0). Nenhum custo/saldo/ficha afetado. Lição: rodar um bloco por vez. Próximo da sequência: preparar telas em preview (autorização própria). |
| 14/12/2026 | E2.6b: **Parte 2 VALIDADA** com operação real (registro `e2_6b_p2` 15:46). Contenções de 13/12 (funções expostas + tabelas sensíveis) conferidas: rotinas de purga/vigia rodaram, 6 regras, 0 privilégios abertos, 0 PIN/chave na auditoria; meta de ticket, operador e permissões do Portal ainda sem uso. Próximo: proteção de `ajustar_custo_medio` para encerrar a E2.6b. |
| 13/12/2026 | Diagnóstico de usuários/grupos/permissões (só leitura). Dono aprovou **corrigir e ampliar** a estrutura existente e criou a frente **Bloco S — Segurança, Usuários e Permissões** (S0–S9): autorização centralizada ERP + Portal, validação no banco, 4 ações, negado por padrão após configurar os grupos atuais, leitura por escopo, grupo por identificador, base para multiempresa. Ajuste de custo médio segue requisito da E2.6b; demais proteções de estoque integradas à E3/E4. Nada implementado. |
| 14/12/2026 | Investigação (só leitura) da duplicidade **entrada manual × NF-e**: 100% vinda da Entrada do Portal do Gerente, lançada por conta própria (sem orientação), 1 pessoa por loja; NF-e processadas no Monitor; sistema não avisou. Só Sushi Paraíba (03–20/10) e Sushi Centro (02–13/11); 0 casos após 14/11; Mori/Joya/demais lojas 0. **Não é regressão** das correções de NF-e (12/07, 28/09, 12/10 — cobriam só itens repetidos dentro da mesma nota). Brecha continua aberta → R3 ampliada + R1c proposta (proteção básica antecipada). Entrada com embalagem já existe nas 2 telas desde 14/10, mas é opcional: sem fornecedor não há vínculo e o fator fica a critério do usuário → exigir embalagem/conversão na R3. Nada implementado. |
| 14/12/2026 | **E2.8** registrada (proposta, nada implementado): o fechamento atual já dá custo próprio a cada mês e grava os totais; faltam detalhe congelado por insumo, versões na reabertura, retificação pela origem com recálculo cronológico e revalorização versionada de inventários. 1º caso de teste: Filé Mignon (Mori, out–nov/26 — entradas manuais com total digitado como preço/kg). Mori sem nenhum mês fechado desde jun/26. |
