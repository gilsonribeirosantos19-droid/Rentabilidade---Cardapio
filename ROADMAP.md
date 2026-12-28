# ROADMAP OFICIAL — Reestruturação do Aiko

> **Documento vivo.** Atualizado a cada etapa concluída. Detalhes técnicos de cada etapa ficam no
> `ARQUITETURA.md` (seções indicadas). Aprovado pelo dono em 11/12/2026.
> **Regra de ouro:** cada etapa tem autorizações separadas para **preparar**, **instalar** e **publicar**;
> nenhuma correção retroativa (saldo, custo, ficha, histórico) sem autorização específica.

**Última atualização:** 27/12/2026 — pacote R1e publicado (aviso de unidade + recebimento pela loja em 3 opções, desligado); revisão integrada FEITA (refechamento com valor diferente na Loja Teste 3); inativação dos gêmeos testada 15/15; custos pré-inventário do Sushi PN ajustados; CD confirmado vazio. Ver "Status 27/12" (§0.3).

**Legenda:** ✅ concluída · 🔄 em andamento · ⏳ próxima · 📋 planejada · ⏸️ adiada · 🔁 em paralelo

---

## 0. Visão consolidada — revisão de 15/12/2026

> Revisão completa pedida pelo dono após o encerramento da E2.6b. **Nenhuma implementação nova até o alinhamento
> desta revisão.** O CD **não está em operação**: tudo que envolve CD é construído preparado e **desligado**.
> O encerramento da E2.6b **não** encerra as proteções gerais do motor — elas seguem nas etapas S4, Estabilização e E3/E4.

### 0.1 Situação por frente

| # | Frente | Concluído | Parcial / em acompanhamento | Pendente |
|---|---|---|---|---|
| 1 | **Motor central de estoque** | E1 razão; E2.1–E2.5 (saída, entrada, perdas, edição, exclusão, estorno NF-e, inventário pelo motor); E2.6a custo teórico; **E2.6b completa** (referência de custo + alertas, telas, trava dos processados, proteção do ajuste de custo médio) | Fluxos ainda sem uso real desde a trava (produção, perda, transferência, inventário, estorno, salvar ficha, movimentação de processado) → validar na 1ª ocorrência real, **sem movimentação artificial** | Estabilização (ordem determinística, contra-lançamento em todos os fluxos, recálculo reproduzível); E3/E4 (bloqueio total de gravação direta) |
| 2 | **Transferências (E2.7)** | Requisitos e pré-requisitos mapeados (§4) | — | Tudo: tipo `transferencia` hoje recusado pelo banco (nunca funcionou); **idempotência (chave contra clique duplo) e integração ao motor central da `transferir_estoque`** (16/12); contra-lançamento genérico; chave de ordem; valor congelado; regra p/ origem sem custo; CD preparado e desligado |
| 3 | **Correção retroativa + fechamento versionado (E2.8)** | Fechamento atual já dá custo próprio a cada mês e grava os totais | **Parte 1A INSTALADA 20/12 e validada (testes 34/34)**; tela nova de Fechamento no preview; **1º fechamento oficial = janeiro/2027 em todas as lojas, marco = inventário 31/12** (decisão 20/12; dezembro só análise provisória; marco por loja só com aprovação do dono) | Fechamento versionado (detalhe congelado, reabrir sem apagar); retificação pela origem; recálculo cronológico; revalorização versionada de inventário |
| 4 | **Recebimento de NF-e e entradas manuais** | R1/R1b rastreabilidade (4 caminhos); Monitor, Focus, XML; filtros/cabeçalho padronizados | Validação prática do XML (1ª entrada real); Portal (`origem='portal'`) em acompanhamento | R1c (duplicidade manual × NF-e: comprovada bloqueia, suspeita vai para conferência — brecha aberta); R3 (proteção central + conciliação); R4; R5 |
| 5 | **Motor de custo de aquisição (R2)** | Metodologia (CPC 16), arquitetura parametrizada e versionada, diagnóstico só-leitura; regimes das 3 empresas | Aguardando a contabilidade: Sushi PN aproveita hoje o ICMS das compras? (integral ou proporcional) | Ficha de parâmetros fiscais; motor único (mesma nota = mesmo custo nos 3 caminhos); custo provisório; ajustes posteriores |
| 6 | **Embalagens e conversões** | Embalagens de compra por item; entrada por embalagem+fator; Auditoria de Conversão (cód. do fornecedor correto por linha); **~65 vínculos corrigidos** (SPN, Mori, Joya) com confirmação do dono | Itens aguardando confirmação (Konbu Mori — peso do pacote na próxima entrada; Saco Lixo 200 L Mikael; Cabeça de Porco) | **Fator por unidade da nota** (mesmo código vem em display ou avulso — ex.: Konbu ANK200B) e várias embalagens por item (R3); embalagem/conversão obrigatória na entrada manual |
| 7 | **Segurança e permissões (Bloco S)** | S0 diagnóstico; contenções imediatas (funções expostas + tabelas sensíveis) validadas em operação real; **S3 proteção do ajuste de custo médio** | — | 🔒 Troca das credenciais expostas (**imediata**); **S4a antecipada** (permissão no banco nas funções críticas de movimentação, após S1 + S2 em sombra — sem esperar a E3/E4); S1 configurar grupos atuais; S2 autorização central em modo sombra; **S4 permissão no banco nas funções de movimentação** (hoje só conferem login+empresa); S5–S10 |
| 8 | **Saneamento histórico** (3 fases — ver Bloco C) | **Fase 1** em andamento: diagnóstico completo (causas: fator de embalagem, NF-e ignora unidade, digitação, método); ~65 vínculos corrigidos com confirmação | **Fase 2** iniciada com autorização caso a caso: ajustes reais Guioza ×2, Filé Mignon, Massa Tempurá; Mori só pendentes de confirmação + contagem; SPN e Joya por fazer | **Fase 3** (retificação histórica: out/nov Mori, duplicidades Paraíba/Centro) só depois da E2.8 partes 2–5; inventário de 31/12 = marco, **sem correção sem evidência só para cumprir a data** |
| 9 | **PCP** | Arquitetura aprovada (08/12); base sendo construída para ser reaproveitada | — | Versionamento de fichas → motor de transformação → contagem de produção/lotes/validades → teórico/reconciliação → planejamento → compras + CD → piloto |

### 0.2 Riscos ativos (em ordem de gravidade)

| Risco | Efeito | Mitigação hoje | Solução definitiva |
|---|---|---|---|
| Credenciais expostas (acesso financeiro somente-leitura; segredos em texto nas rotinas) | Acesso indevido a dados | — | Troca das credenciais — **prioridade imediata** |
| Funções de movimentação sem conferência de permissão no banco | Usuário logado sem permissão da tela consegue movimentar estoque/custo chamando a função direto | Auditoria + razão registram tudo | S1 → S2 (sombra) → **S4a antecipada** nas funções críticas; S4 completa junto da E3/E4 |
| Duplicidade entrada manual × NF-e | Estoque e custo inflados — **≈ R$ 47 mil em registros com duplicidade provável** (out/nov; não é prejuízo financeiro comprovado: é valor de entradas possivelmente lançadas duas vezes) | Orientação aos gerentes (dono); 0 casos após 14/11 | R1c (alerta) → R3 (comprovação + conciliação) |
| Fator único por código do fornecedor | Display × avulso no mesmo código entra 10× errado (Konbu) | Conferir no Monitor antes de processar | R3 (fator por unidade da nota / várias embalagens) |
| Fechamento sem versão | Reabrir um mês apaga o resultado gravado; detalhe do mês fechado é recalculado ao vivo | Fechamento sequencial | E2.8 parte 1 |
| Meses sem fechamento (Mori desde jun/26) e inventários abertos | CMV/DRE de meses passados mudam se algo antigo for alterado | Sem correção retroativa sem autorização | Fechar os meses após saneamento; E2.8 |
| Fluxos raros nunca exercitados desde as travas | Bloqueio indevido descoberto só na hora do uso | Validação na 1ª ocorrência; reversões disponíveis | Estabilização + E3/E4 |

### 0.3 Sequência recomendada (a alinhar com o dono)

| Ordem | Etapa | Por quê nesta posição |
|---|---|---|
| **Já / contínuo** | **Troca das credenciais (imediata)** · orientar gerentes · acompanhar fluxos na 1ª ocorrência · fechar pendências do saneamento do Mori | Risco alto ou custo zero de implementação; não dependem de nada |
| **1** | **R1c** — proteção de duplicidade manual × NF-e (comprovada bloqueia; suspeita → conferência; 2 sentidos; todos os caminhos, no motor) | Brecha aberta que já gerou registros duplicados reais; é pequena, independe da R2, e deve estar ativa **antes do inventário de 31/12** (marco do saneamento) para o marco não nascer contaminado |
| **2** | **E2.8 parte 1** — fechamento versionado | Independe da estabilização; protege os fechamentos de dez/2026 e do ano antes que sejam feitos; sem ela, reabrir apaga o resultado |
| **3** | **E2.7** — transferências pelo motor (loja → loja; CD preparado e **desligado**) | Decisão de 11/12 mantida (antes da R2); cria o contra-lançamento genérico e a chave de ordem que a estabilização e a E2.8 reaproveitam |
| **4** | **Estabilização do motor de custos** | Depende da E2.7; é o pré-requisito do recálculo cronológico (E2.8) e do bloqueio total (E3/E4). **27/12: instalada (ativa só no Testes); parte dos RELATÓRIOS ativada no SPN, Mori e Joya (alternativa A)** — estornos por contra-lançamento e conferência noturna seguem desligados nas empresas reais |
| **5** | **E2.8 partes 2–5** — retificação pela origem + recálculo cronológico | Depende da estabilização; respeita a ordem do motor, os inventários (que revalorizam o saldo), o custo de aquisição vigente na data (R2) e as transferências (custo da origem propaga ao destino → E2.7 antes); corrige o passado (Filé Mori out–nov, duplicidades) com rastreabilidade |
| **6** | **S4 completa + E3/E4** — permissão em todas as funções + bloqueio total de gravação direta | Exige todos os fluxos exercitados e estabilização. As funções **críticas** já terão sido protegidas antes pela **S4a** (em paralelo, logo após S1 + S2 em sombra) |
| **7** | **R3a** (embalagens e conversões — independe da contabilidade) pode adiantar em paralelo; **R2 → R3b → R4 → R5** | Só a parte de custo depende da contabilidade; embalagens/conversões não. Nada provisório: R3a é a estrutura definitiva que a R2 usa |
| **8** | **Saneamento fase 3** — retificação histórica | Usa as ferramentas da E2.8 e as proteções da R1c/R3. Fases 1 e 2 correm antes, em paralelo, com autorização caso a caso |
| **9** | **PCP** (fases do Bloco D) | Reaproveita motor, razão, custo teórico, transferências e versionamento — só depois da base estável |

**Em paralelo, sem bloquear a sequência:** S1 (configurar grupos atuais, sem mudar regra) → S2 em modo sombra → **S4a** (funções críticas) · **R3a** (embalagens e conversões) · saneamento fases 1 e 2 · ficha de
parâmetros fiscais da R2 · levantamentos do saneamento (só leitura) · revisão de fichas com o dono (sem correção automática).

**Mudança em relação ao roadmap de 11/12:** a ordem decidida era E2.7 → estabilização → R2. A recomendação insere
**R1c** e **E2.8 parte 1** antes da E2.7, por causa do inventário e dos fechamentos de fim de ano. A decisão (a) "E2.7
antes da R2" continua valendo.

**Refinamentos aprovados pelo dono (15/12):** ordem R1c → E2.8 parte 1 → E2.7 **aprovada**; credenciais = prioridade imediata;
S4a antecipada para as funções críticas; R1c diferencia comprovada × suspeita × compra legítima parecida; E2.8 respeita as
dependências do motor, inventários, custo de aquisição e transferências; R3 dividida (R3a independe da contabilidade);
saneamento em 3 fases; CD preparado e desativado. **Próximo passo: proposta técnica da R1c (sem implementar).**

**Status 25/12:** R1c modo ATIVO no Sushi PN (Mori/Joya em observação). Encerramento do inventário pela regra nova (contado + entradas − saídas com **data efetiva posterior à contagem**) e proteção de compra com data anterior a inventário encerrado (retida para conferência) ATIVAS juntas só no Sushi PN (25/12 11:09) — testes 25/25 e 18/18 no Supabase. Mori e Joya aguardam definição dos responsáveis pela liberação.

**Status 26/12:** proteções ATIVAS nas 3 empresas reais (R1c modo ativo + compra com data anterior a inventário encerrado + encerramento pela regra nova): Sushi PN desde 25/12 11:09; **Mori e Joya desde 25/12 20:34** (liberação: conta Djalma só no Mori, Djalma Pinheiro só na Joya; dono = responsável). Transferências (E2.7) ligadas só no Sushi PN (Compras + dono), 1ª transferência real ainda não ocorreu; Mori/Joya desligadas; CD desligado. **Mori 26/12:** Pé de Porco custo R$ 1.240 → R$ 15,99 (nota Masterfrigo); notas Masterfrigo (cód. 012247) passam a cair no Pé de Porco; Pe Suino (gêmeo) zerado e inativado; inventário 31/10 cancelado (superado); Shoyu Sachê P e Tare Sache retirados da contagem de 13/12 (contados em caixa, unidade virou sachê em 20/12); **inventário 13/12 ENCERRADO pelo dono** — **diferença de inventário −R$ 141.957** (contado × saldo do sistema; causa NÃO comprovada item a item — pode reunir consumo não lançado como saída, perdas, erros de entrada/conversão/vínculo e contagem), igual à simulação; Mori sem inventário aberto. **Falta para a virada:** revisão integrada 30/12 (inclui o refechamento com valor diferente na Loja Teste 3; a trava de unidade convertida foi resolvida e ativada 26/12); inventário 31/12 em todas as lojas nos cadastros certos (sachês por sachê; gêmeos com confirmação da loja); itens contados sem custo (só com custo comprovado); notas pendentes com o Compras (classe 5 fora); aprovação dos marcos loja a loja. Fechamento oficial começa em janeiro/2027.

**Status 27/12:** pacote R1e PUBLICADO (main c440574): aviso de unidade diferente no Monitor, situação "Conferida", aba "Conferências pendentes", recebimento pela loja em 3 opções (**desligado nas 3 empresas**; a opção "loja dá entrada" aplica frete/impostos no custo — precisa de aprovação específica antes de ligar). **Revisão integrada FEITA** (Testes, Loja Teste 3): compra de 25/11 lançada com o mês fechado ficou retida e não liberou; reaberto, liberou com a data real; versão 3 com CMV R$ 164,80 → R$ 210,80 e as telas mostraram o número novo. Inativação dos gêmeos testada 15/15. Vínculos: copos (só Cliente/Branco, pacote ×1), gergelim Preto/Branco, copo de cerveja Casa Amarela → Copo Tulipa. Sushi PN: 15 custos ajustados com preço do dono (só falta Antarctica lata — contar zero se não houver). **CD confirmado vazio** (fora do marco enquanto desligado). **Falta para a virada:** Mori — preço dos 8 itens do bar ou contagem zero; conferência final 30/12; contagem 31/12; gêmeos confirmados pela loja → encerramento → zerar/inativar gêmeos; aprovação dos marcos; 1º fechamento oficial em janeiro/2027.

**Transferências — situação em 25/12 (diagnóstico só leitura + teste no tenant de Testes):** as transferências entre lojas **NÃO FUNCIONAM**. Comprovado: a função atual grava entrada do tipo `transferencia`, que a tabela de entradas não aceita (aceita só manual, nfe, ajuste, devolução), então toda transferência é recusada por inteiro, em todas as empresas; ela também não passa pelo motor; o envio do CD usa a mesma função. Nenhuma transferência gravada na história das empresas reais. O teste de 25/12 comprovou **apenas que a falha não deixa movimentação pela metade** — não que a transferência funcione. Não comprovado: desde quando falha e se houve tentativas (falha não deixa registro). Correção = E2.7.

**E2.7 — situação em 25/12 (noite):** pacote INSTALADO no banco 25/12 17:08, **ligado só no tenant de Testes**. Testes aprovados: X01–X20 + concorrência com conexões reais (C1–C6: mesma chave, cruzadas, saldo insuficiente para duas, quatro simultâneas, estorno simultâneo — origem nunca negativa) + 5 regressões (E2.8 P1A 36/36, proteção do Fechamento 19/19, inventário v2 19/19, R1d 25/25, R1c 39/39). Permissões temporárias do robô retiradas e conferidas; conferência final 9/9 (reais sem transferência, CD desligado, 0 permissões). Telas (Saídas + Usuários) no preview 339a33d, homologação pendente. Telas homologadas (2 rodadas; clique duplo e queda de conexão corrigidos) e PUBLICADAS main 66ac27e 25/12. **ATIVADA no Sushi PN 25/12 (noite)**: só Compras (Edilaine) e o dono transferem; estorno só o dono; CD desligado; **Mori e Joya continuam sem transferência**. 25/12 20:34: **R1c ativo + compra antiga (R1d) + regra nova do inventário LIGADAS no Mori e na Joya** (responsável = dono pelas contas Djalma/Djalma Pinheiro, só na loja de cada empresa); inventários do Mori 31/10 e 13/12 seguem abertos SEM autorização de encerramento; 2 notas antigas da Joya (NF 335, 3721) só com conferência documental. Falta: acompanhar a 1ª transferência real (quantidade e valor nas duas pontas).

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
| **E2.6b** Telas + trava da ficha | Referência central de custo, alertas, telas com custo teórico, ficha não grava custo oficial | E2.6a | ver §3.1 | ✅ 15/12 (registro `e2_6b_s3` — fluxos sem uso real seguem em acompanhamento) |
| **E2.7** Transferências e CD pelo motor | Requisitos §4.9.1 + pré-requisitos da §4 deste roadmap | E2.6b | ver §4 | ✅ instalada 25/12 + telas publicadas; **ligada só no Sushi PN** (Compras + dono); 1ª transferência real em acompanhamento; Mori/Joya desligadas; CD preparado e desligado |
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
| Proteção do ajuste de custo médio (etapa separada, ANTES do encerramento da E2.6b) | `ajustar_custo_medio` p/ TODOS os insumos: permissão específica validada no banco (tem_permissao_especial), empresa+loja, justificativa obrigatória (efetiva, não só tamanho), período fechado, custo anterior/novo, quantidade, impacto financeiro, responsável/data/hora, histórico+auditoria | ✅ INSTALADA 14/12 (testes C00–C18 20/20) · telas publicadas · 1º ajuste real 14/12 18:46 · madrugada 15/12 OK (ajustes preservados, 0 falhas) · encerramento registrado em `e2_6b_s3` |
| **Permissões no banco para TODAS as funções de movimentação** (etapa própria, ANTES da proteção definitiva E3/E4) | Vulnerabilidade de autorização: hoje entrada/saída/perda/transferência/ajuste de quantidade/recálculo conferem só login+empresa no banco — um usuário logado sem a permissão da tela consegue chamá-las direto (ex.: entrada manual indevida muda o custo médio oficial). Passar pelo motor e ter auditoria ≠ estar autorizado. Requisitos: reutilizar a estrutura de permissões existente (sem estrutura paralela); respeitar empresa, loja, grupo e usuário; impedir chamada direta sem autorização; preservar operações automáticas legítimas (NF-e, cron, CD, recálculo); testes de acesso autorizado e NÃO autorizado | 📋 registrada 13/12 — NÃO iniciar |

### Bloco B — Recebimento de notas

| Etapa | O que entrega | Depende de | Critério de conclusão | Status |
|---|---|---|---|---|
| **R1/R1b** Rastreabilidade | Registro por item de como foi convertido e custeado | — | 13/13 + 13/13; validação prática dos 4 caminhos | ✅ encerrada p/ continuidade (pendências §6) |
| **R1c** Proteção de duplicidade manual × NF-e (ordem aprovada 15/12) | Dentro do motor (função única de entrada, por onde passam os 5 caminhos), nos **2 sentidos**. Três classes: **comprovada** (o mesmo documento fiscal já entrou pelo outro caminho) → **bloqueia**, correção pela origem; **suspeita** (mesma loja + item, caminho oposto, janela curta, quantidade/valor compatíveis) → **conferência obrigatória** com justificativa, auditada; **compra legítima parecida** → segue após a conferência, e o par confirmado não volta a ser apontado. Implantação: retroteste no histórico → modo observação → suspeita ativa → bloqueio ativo. Conciliação automática fica na R3 | — (independe da R2) | 5 caminhos × 2 sentidos testados; retroteste reencontra os pares de Paraíba/Centro; compra repetida legítima não vira bloqueio; observação com taxa de falso alerta aprovada pelo dono | 📋 arquitetura aprovada 15/12 · retroteste (passo 0) CONCLUÍDO 15/12: janela 7 dias, S1 com custo até 10%, S3, sem exclusão por fornecedor, S2 retirado; histórico todo para E2.8 · regras v2 aguardando aprovação · nada instalado |
| **R2** Motor único + política de custo | Mesma nota = mesmo custo (Monitor/Portal/XML), por **matriz de regras** (empresa × estabelecimento × categoria × natureza da operação × vigência) | R1, estabilização, **respostas da contabilidade** convertidas em matriz e **conferidas pela contabilidade** | Casos práticos do documento da contabilidade batem; mesma nota nos 3 caminhos = mesmo custo. **Nenhuma regra fiscal por suposição**: ponto sem resposta fica sem regra automática | 📋 (11/12: abordagem mudou — metodologia própria do AIKO (CPC 16 + mercado), contabilidade valida só parâmetros fiscais; estudo em Claude Doc "R2 — Metodologia AIKO de custo de aquisição"; arquitetura revisada 13/12 em `R2_ARQUITETURA_CUSTO.md`) |
| **R3** (dividida 15/12) **R3a** embalagens e conversões — independe da contabilidade: várias embalagens por item, fator por unidade da nota (display × avulso), entrada manual por embalagem; **R3b** proteção completa + conciliação + parte de custo | Fim da sobrescrita; ★ como preferência. **Ampliada 14/12:** proteção CENTRAL contra duplicidade **entrada manual × NF-e** em todos os caminhos (Entrada manual ERP, Entrada do Portal, Monitor, Focus, XML), nos **dois sentidos** (manual após NF-e e NF-e após manual); valor/quantidade iguais NÃO bastam como prova (compras repetidas têm o mesmo valor) → distinguir **duplicidade comprovada** × **suspeita**; **conciliação** de NF-e com recebimento manual anterior sem duplicar o movimento de estoque; tudo dentro do motor central (sem mecanismo paralelo). Entrada manual com **embalagem + quantidade recebida** e conversão automática (mesma arquitetura de embalagens) | R3a: nenhuma (pode adiantar em paralelo, estrutura definitiva, nada provisório); R3b: R2 + R1c | Proteção contra duplicidade/ambiguidade **ativa e testada**; modo observação com relatório aprovado | 📋 |
| **R4** Conferência ativa no Corrigir | Segura nota com sinal de embalagem | R3 em observação **e proteção contra duplicidade/ambiguidade pronta** (obrigatório) | Taxa de conferência aceitável medida na observação | 📋 |
| **R1e** Aviso de unidade diferente + recebimento pela loja em 3 opções (26–27/12) | Monitor: unidade da nota diferente da última compra do vínculo → Compras informa a quantidade por embalagem (só naquela nota). Parâmetro do recebimento pela loja: **desligado** / **loja confirma, Compras processa** (✓ verde no Monitor) / **loja dá entrada** (com custo com impostos/frete e parada por unidade diferente, que manda a nota ao Compras) | — | testes Supabase 17/17 + e2e Portal 2/2 + aviso 1/1 + regressões; publicar com autorização; ligar por empresa só com decisão do dono | 🟡 banco instalado (só Testes usa) · telas no preview 1cf80c1 · produção aguarda autorização |
| **R5** Destino "não é estoque" + limpeza | Despesa/patrimônio, categorias, fim de `vinculos_nfe` | R4 + migração da Auditoria de Conversão | — | 📋 |

### Bloco C — Saneamento do passado (Frente 4)

| Etapa | Status |
|---|---|
| Levantamentos e preparação da metodologia (Konbu, Linguiça, Laranja, Empanação Hot/FP005, molhos Mori, Shimeji, Maionese, Massa Tempurá, inventários 30/09 e 31/10…) | 🔁 pode avançar em paralelo (só leitura) |
| Duplicidade entrada manual (Portal) × NF-e — **Sushi Paraíba (out/26)** | 📋 registrado 14/12, caso separado: 191 pares 1-para-1; prova forte (mesma qtd + mesmo fornecedor) 117 = R$ 13.614; provável total R$ 27.211; 42 com unidade errada (custo afetado). Quantidade já acertada pelo inventário de 31/10; custo pendente. Sem exclusão/correção em massa |
| Duplicidade entrada manual (Portal) × NF-e — **Sushi Centro (nov/26)** | 📋 registrado 14/12, caso separado: 164 pares 1-para-1; prova forte 37 = R$ 2.780 (manual sem fornecedor reduz a prova, não a evidência de item/valor/data); provável total R$ 20.009; 56 com unidade errada. Depende do inventário de novembro feito tardiamente. Sem exclusão/correção em massa |
| **Fase 1 — Preparação, diagnóstico e revisão cadastral** | 🔄 em andamento (vínculos/fatores, cadastros, levantamentos só leitura) |
| **Fase 2 — Regularização de saldos e custos atuais** | 🔄 caso a caso, com autorização e evidência (ajuste de custo pela tela; contagem no inventário). Marco = inventário de 31/12, **sem correção sem evidência só para cumprir a data** · ✅ roteiro dos gêmeos PRONTO (25/12, testes 13/13 no Supabase): contagem 0 do gêmeo só com confirmação da loja, registrada ANTES do encerramento; o encerramento zera pelo motor e o marco fica conciliado; inventário encerrado/marco aprovado/mês fechado → só retificação |
| **Fase 3 — Retificação histórica** | 📋 após E2.8 partes 2–5 (e E2.7/estabilização): out/nov Mori, duplicidades Paraíba/Centro, inventários antigos |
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
| S0 | Diagnóstico (código + banco) e classificação das funções e tabelas | — | ✅ 13/12 |
| S1 | Configurar os grupos atuais (todas as empresas) e a matriz do Portal — sem mudar regra; lista usuário → grupo aprovada pelo dono | S0 | 📋 |
| S2 | Função central de autorização no banco (empresa · loja · funcionalidade · ação), lendo a MESMA matriz; **modo sombra** (registra o que seria negado, não bloqueia) | S1 | 📋 |
| S3 | Proteção do `ajustar_custo_medio` (permissão específica) — **requisito de encerramento da E2.6b** | — (usa `permissoes_especiais`) | ✅ instalada 14/12 · validada no encerramento da E2.6b (15/12) |
| S4a | **Antecipação (15/12):** conferência de permissão no banco nas funções **críticas** de movimentação (entrada, saída, perda, excluir entrada, estorno NF-e, encerrar inventário, ajuste de estoque, **transferência e atendimento de requisição — inclusive acesso por loja**, 16/12) lendo a matriz existente — ativada por empresa depois de S2 em sombra sem negações indevidas; não espera a E3/E4 | S1, S2 (sombra limpo) | 📋 |
| S4 | Funções de movimentação de estoque e NF-e passam a exigir autorização + fechar gravação direta nas tabelas que as contornam (prioridade às críticas; integrado à E3/E4, **sem deixar crítica aberta indefinidamente**) | S2 (sombra limpo) | 📋 = linha "Permissões no banco…" do Bloco A |
| S5 | Tela de permissões com 4 ações; Portal lendo a mesma matriz | S1, S2 | 📋 |
| S6 | Virada para **negado por padrão** (grupo configurado, tela nova, usuário sem grupo) — por empresa: Testes → Joya → Mori → Sushi PN | S1, S2, S5 | 📋 |
| S7 | Leitura restrita ao escopo de loja (políticas de leitura) | S2 | 📋 |
| S8 | Vínculo usuário → grupo por identificador | S5 | 📋 |
| S9 | Preparação de login único multiempresa | S8 | 📋 |
| S10 | **Administrador da plataforma × administrador da empresa**: o admin de uma empresa cliente NÃO altera plano, assinatura, status administrativo nem exclui a empresa — isso é exclusivo da administração da plataforma (AIKO). Contenção inicial: na tabela de empresas o app só altera o nome | S2 | 📋 registrada 13/12 (contenção inicial proposta) |
| SC | **Contenções imediatas** (antes das etapas): funções expostas fechadas a visitante/app (13/12, aplicada); tabelas sensíveis — acessos a outros sistemas, lojas, empresas, operadores, tabelas antigas — gravação só por admin/escopo de loja + auditoria sem credenciais | S0 | ✅ funções aplicadas 13/12; tabelas aplicadas 13/12 23:25 (testes S00–S09 + Z01 todos OK) — **validadas na operação real 14/12** |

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
| 🔒 **Troca das credenciais expostas** (senha do acesso financeiro somente-leitura; segredos gravados em texto nas rotinas agendadas) | **ALTA — segurança, independente das etapas** | ◐ rotinas agendadas: ✅ segredos no cofre (09/12) e TROCADOS (16–17/12; incidente de 17/12 corrigido), conferido 25/12 — 0 segredo em texto nas 16 rotinas · ⏸ senha do financeiro_ro: dono decidiu manter por enquanto (25/12) — login em uso pelo DFC; plano de troca sem interrupção pronto |
| Contabilidade — parâmetros fiscais da R2 | Alta (dependência mais lenta) | 🔁 respostas do Sushi PN recebidas 11/12; 2ª rodada NÃO enviada — vira ficha de parâmetros da metodologia AIKO. Próxima consulta REDUZIDA às prioritárias: regime tributário, aproveitamento efetivo de créditos hoje, particularidades fiscais do Amazonas, reforma tributária |
| Frente 4 — levantamentos e metodologia | Média | 🔁 só leitura |
| Acompanhamento da R1 em produção | Contínua | 🔁 |
| Validações da operação (FP005 em insumo próprio, Molho Tare = Bomba Tare, Chocolate Belga/Ninho/Sriracha, Polpa Graviola) | Média | 🔁 |

## 6. Pendências registradas

| Pendência | Origem | Status |
|---|---|---|
| **Baixa dos gêmeos no inventário 31/12** — roteiro testado 13/13 no Supabase (25/12); uso real só após a contagem de 31/12, loja a loja, com confirmação da loja de que o físico foi contado no cadastro que fica | Saneamento fase 2 | em controle — conferir por loja após 31/12 |
| **Indicadores × fechamento** — regra: CMV de mês FECHADO = versão vigente do fechamento (soma das lojas só quando TODAS fecharam); mês aberto ou parcial = **provisório**, rotulado. **26/12 PUBLICADO (main b208ad4):** CMV Teórico × Real (Real, faturamento, diferença e divergência vêm do fechamento quando o mês inteiro está fechado; linhas por insumo = consumo pelas saídas, rotulado) e Visão geral (CMV do mês oficial/provisório; coluna "CMV (R$)" renomeada "Compras MP" — era compra, não CMV; "CMV prov."). Testes: 7 unitários + 3 de tela + regressões. Ficam como cálculo próprio, rotulados: DRE de Compras (regime de compras), Movimentação. Em aberto: card CMV do Painel TV é digitado à mão (decisão do dono se passa a vir do fechamento) | E2.8 parte 1 | ✅ telas publicadas — 1ª prova real no fechamento de jan/2027 |
| **Revisão integrada 30/12 — refechamento com VALOR DIFERENTE** (pedido do dono 26/12): na Loja Teste 3 (Testes), reabrir 11/2026, mudar um dado do mês pela origem, fechar a versão 3 e conferir que CMV Teórico × Real e Fechamento de Custo mostram o NÚMERO novo (a prova de 26/12 teve v1 = v2 = 164,80; provou a troca de versão, não a troca de valor). Sem repetir a homologação inteira | E2.8 parte 1 | pendente — 30/12 |
| ~~**Trava "unidade mudou depois da contagem"**~~ — **ENCERRADA 26/12.** Regra em vigor: (1) **conversão válida** → a pessoa declara em qual unidade contou e a simulação é refeita na unidade nova; (2) **"Não sei"** → continua bloqueado até conferir ou recontar (sem escolha por suposição); (3) **conversão inconsistente** → corrigir na origem, **sem botão para ignorar a proteção**. Conferido na versão publicada: a tela de Inventário em produção é idêntica byte a byte à homologada (rodada 5, 2/2) e as funções do banco estão liberadas para o app e fechadas para visitante; ativa nas 3 empresas | Mori 13/12 | ✅ concluída — 1º uso real no inventário de 31/12 |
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
| 27/12/2026 | **Recebimento pela loja em 3 opções** instalado no banco (empresas reais desligadas, nada muda) + telas no preview 1cf80c1. Teste transacional 17/17, e2e Portal 2/2 (confirma: 3 de 4 com motivo, nada entra, ✓ no Monitor, Compras processa 3 a R$ 11; entrada: pacote entra a R$ 11 com frete, caixa vai para o Compras sem entrar). **Aviso de unidade diferente** (preview d094bfc) também aguarda publicação. |
| 26/12/2026 | **Tratamento de unidade convertida depois da contagem**: instalado no banco ligado SÓ no Testes (empresas reais sem mudança: lista vazia). Testes no Supabase: U 20/20 + regressões regra v2 18/18, R1d 25/25, gêmeos 13/13, inventário pelo motor 21/21. Tela (declarar a unidade contada) pronta no preview. Ativação nas empresas reais depende de autorização separada. |
| 26/12/2026 | Mori: Pé de Porco custo corrigido (R$ 1.240 → 15,99), vínculo Masterfrigo → Pé de Porco, Pe Suino inativado, inventário 31/10 cancelado, 2 sachês retirados do 13/12, **13/12 encerrado** (−R$ 141.957, conferido = simulação). Supabase MCP só leitura conectado (conferências feitas direto por mim; alterações seguem com o dono). Achado p/ revisão 30/12: trava de unidade convertida sem caminho de liberação. |
| 26/12/2026 | **Unidade convertida — correção 1 + homologação**: defeito achado na homologação (a análise do encerramento gerava linha extra por item — estoque protegido, o encerramento pulava a linha) corrigido no banco (correção 1, instalada) e testado: unidade 21/21 + regressões regra v2 18/18, E2.5 21/21, R1d 25/25, gêmeos 13/13, R1c 39/39 (4 empresas ativas), fechamento 36/36 + passo 3 19/19. Tela homologada no preview (3 rodadas; layout da tabela corrigido): bloqueado → declarado → mudança depois da simulação recusada → encerrado; "não sei" mantém bloqueado. Preview 2565a8d. **Pendente: publicar no main + ligar nas 3 empresas (autorização do dono).** |
| 26/12/2026 | **CMV manual da TV com mês de referência — ENCERRADO** (main 0f18a4f): função do painel v17 + Portal (mês obrigatório, nunca pré-preenchido) + TV (ref. MM/AAAA · digitado). Indicadores ligados ao fechamento (b208ad4/4bacf0a) + prova real no Testes (Loja Teste 3, v1→reabre→v2). **Dados de homologação mantidos no Testes** (não são operação): CMV 31,5% ref 11/2026 nas Lojas Teste 1/2; Loja Teste 3 com nov/2026 fechado v2 R$ 164,80; itens TESTE_HOMOL*. |
| 26/12/2026 | **Unidade convertida — ATIVADO no Sushi PN, Mori e Joya (01:01)**. Correção 2 (lista do inventário mostra quantidade e valor na unidade convertida, igual à janela; sem unidade confirmada = "a confirmar", fora do total) instalada + homologada no Testes (rodada 5: 2/2; lista −R$ 40 = janela = banco). Publicado main 1279966. Ativação sem alterar saldo/custo/movimento (fotografia conferida no bloco). Efeito começa no inventário de 31/12. Revisão integrada 30/12 mantida. |
| 26/12/2026 | **Pendência antiga da trava de unidade ENCERRADA**: declaração disponível na versão publicada (tela de produção idêntica à homologada; funções do banco: app executa, visitante não). Inventários antigos do Testes (31/12 e 30/10) permanecem; os testes usam cenários próprios e não dependem deles. |
| 26/12/2026 | **Prova real indicadores × fechamento (Testes, Loja Teste 3)**: fechar v1 → tela oficial = banco (164,80) · todas as lojas = provisório (1 de 3) · reabrir → provisório · v2 → "versão vigente 2" · Fechamento de Custo = banco. 4/4 após corrigir 3 falhas do roteiro (nenhuma do sistema). Aviso fixo das linhas por insumo PUBLICADO (main 4bacf0a). |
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
| 15/12/2026 | **E2.6b ENCERRADA** (proteção do ajuste de custo médio validada com uso real e madrugada de 15/12 sem falhas; registro `e2_6b_s3`). Fluxos sem uso real ficam em acompanhamento, sem movimentação artificial; encerramento ≠ fim das proteções gerais (S4, estabilização, E3/E4). **Revisão completa do roadmap (§0)**: situação das 9 frentes, riscos ativos e sequência recomendada (R1c e E2.8 parte 1 antes da E2.7, por causa do inventário e dos fechamentos de fim de ano) — aguardando alinhamento do dono. Cabeçalho global, filtro de loja padrão e busca por palavras-chave publicados (main cd79c57). |
| 16/12/2026 | Telemetria da R1c reinstalada e validada (cobertura integral desde 16/12 11:04; 5 dias mínimos). **Contenção `transferir_estoque`/`atender_requisicao`** autorizada: só retira execução de visitante. Demais achados organizados sem duplicar: acesso por loja e permissão no banco → **S4a**; idempotência e integração ao motor → **E2.7**. Regras de transferência inalteradas; CD desativado. |
| 15/12/2026 | Dono **aprovou** o encerramento da E2.6b e a ordem **R1c → E2.8 parte 1 → E2.7**, com refinamentos: credenciais = prioridade imediata; **S4a** (permissão no banco nas funções críticas, antecipada); R1c com 3 classes (comprovada bloqueia / suspeita → conferência / compra legítima parecida), 2 sentidos, todos os caminhos, no motor; correção do texto dos R$ 47 mil (registros com duplicidade provável, não prejuízo comprovado); E2.8 respeitando dependências; R3 dividida (R3a independe da contabilidade); saneamento em 3 fases; CD preparado e desativado. |
| 27/12/2026 | **Fase 5 — mudança de metodologia (alternativa A)**: custo até a data usado em relatórios, CMV Teórico e no detalhe de consumo/perdas do fechamento passa a ser reproduzido pelo Kardex na ordem da **data efetiva**, respeitando conversões de unidade e lançamentos retroativos (SPN, Mori, Joya, 27/12 18:24). Saldos, custos gravados, inventários, marcos e versões fechadas preservados (conferido no ato). Efeito: CMV oficial das 9 lojas de 30/11 igual; Mori (contagem 13/12, antes do fim do mês) CMV provisório de dez R$ 31.426,83 → R$ 29.811,23, estoque final R$ 146.280,14 → R$ 147.895,74, marco igual. Estornos por contra-lançamento e conferência noturna seguem no modo anterior; Laranja e Sorvete em propostas separadas. |
- 27/12/2026 21:27 — Fase 5: telas publicadas (main 6532166), BI parceiro = lançamentos válidos + consultas *_historico, conferência noturna nova (00:30 Manaus) ao lado da antiga por 7 dias (sem alertas), ESTORNOS POR CONTRA-LANÇAMENTO LIGADOS no Sushi PN, Mori e Joya (dono escolheu A: antes da contagem). Pendente p/ concluir a fase 5: 7 dias de comparação (até ~04/01) → painel da conferência para o dono; investigação do fuso (custo/inventário/fechamento, 31/12 20h–24h).

- 27/12 23:15 — **Fuso no custo do fim do dia CORRIGIDO** (custo_medio_ate + legado): limite = início do dia seguinte em Manaus, exclusivo. Bordas testadas (23:59:59,999999 entra; 00:00:00 vai p/ o dia seguinte); 4542/4542 custos reais e 30/30 fechamentos iguais. Pendente em entrega separada: 16 telas com filtro de data em UTC.
