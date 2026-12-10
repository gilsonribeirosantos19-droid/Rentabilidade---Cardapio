# Metodologia de Desenvolvimento — AIKO (OBRIGATÓRIA)

> Padrão permanente de desenvolvimento do AIKO. Vale para **qualquer desenvolvedor
> ou agente de IA** que altere o sistema. Aprovado pela diretoria em 2026-12-10.
> Referenciado em `CLAUDE.md` e `ARQUITETURA.md`.

---

## 1. Princípio-guia: robusto por dentro, simples por fora

- Os controles ficam **na estrutura** (banco, motor, regras centralizadas), não nas costas do usuário.
- Justificativa ou autorização é pedida **só quando o risco é relevante**.
- O peso da análise fica com quem desenvolve. Para quem decide, chega apenas:
  1. uma **tabela curta de impacto** (o que muda na rotina, com números reais);
  2. **uma pergunta** objetiva de decisão;
  3. o **SQL / alteração completo** antes de executar;
  4. a **tabela de testes** (OK/FALHOU) depois.

---

## 2. Proporcional ao risco

| Tipo de mudança | Processo |
|---|---|
| **Pequena** — ajuste visual, texto, layout, bug isolado sem efeito em dados | Direto: corrige → build/testes → preview. Sem etapas formais. |
| **Média** — regra nova numa tela, relatório, validação que bloqueia algo | Etapas resumidas: diagnóstico + impacto curto + testes. |
| **Crítica** — estoque, custo, CMV, NF-e, fiscal, permissões, segurança, banco compartilhado, histórico | **As 7 etapas completas** (seção 3). |

Na dúvida entre dois níveis, usar o mais alto.

---

## 3. As 7 etapas (mudanças críticas)

1. **Diagnóstico** — entender a causa pela **origem**, não pelo sintoma. Ler o código e o banco antes de propor.
2. **Análise dos dados reais** — consulta **só-leitura** no histórico (auditoria, razão, movimentos) para medir quantos casos reais existem e como cada regra os classificaria (livre / exceção / bloqueado). Lembrar: ausência de registro ≠ ausência de fato (ex.: sem saída registrada ≠ mercadoria não consumida).
3. **Impacto operacional** — mostrar, **antes de implementar**, o que muda na rotina de cada perfil (gerente, supervisor, diretoria, financeiro) e em quais telas.
4. **Proposta de solução** — regra clara, onde ela mora (banco/motor/tela), mensagens de bloqueio com orientação de regularização, e a **reversão** prevista.
5. **Implementação e validação** — SQL apresentado completo antes da execução; testes automatizados (com `ROLLBACK` quando tocam o banco compartilhado); regressão do que já funcionava; script de reversão pronto.
6. **Publicação e acompanhamento** — primeiro no **preview** (`feat/react-migration`); produção (`main`) **somente com ordem explícita** ("conferido"/"publica"). Acompanhar os primeiros dias de uso.
7. **Documentação permanente** — registrar a regra/decisão nos docs do projeto (`ARQUITETURA.md`, plano da etapa, este arquivo quando for regra geral).

---

## 4. Premissas permanentes

1. **Segurança e integridade dos dados** são prioridade (RLS por tenant, chaves só no servidor, SQL sempre escopado por `tenant_id`).
2. **Regras de negócio centralizadas** — uma regra existe em um lugar só (motor/RPC no banco, `lib/` no app); telas não reimplementam regra.
3. **Integração entre módulos** — Compras, NF-e, Estoque, Inventário, Produção, Custo e Financeiro conversam pelo mesmo motor.
4. **Histórico preservado e rastreável** — nada se apaga em silêncio; correção = contra-lançamento/estorno pela origem, com autor, data e motivo.
5. **Prevenção de duplicidades e inconsistências** — chaves anti-duplicidade, operações atômicas (tudo-ou-nada), revalidação antes de gravar.
6. **Validação na tela e no banco** — a tela orienta; o banco garante (a tela nunca é a única barreira).
7. **Experiência simples para o usuário** — mensagens claras, o mínimo de cliques e perguntas.
8. **Performance, escalabilidade e manutenção** — índices, sem consultas N+1, sem copiar-colar código.
9. **Preservar o que já funciona** — mudanças cirúrgicas; não trocar fonte de dado que funciona sem prova de equivalência.
10. **Aprovação prévia para mudanças críticas em produção** — banco compartilhado e `main` só com autorização explícita; sem correção retroativa de saldo/custo/histórico sem ordem específica.

---

## 5. Correção pela origem (regra derivada)

Movimento automático (NF-e, perda, transferência, CD, inventário, produção) **não se edita direto**:
corrige-se pelo processo que o gerou. Exceções só por permissão especial configurada no cadastro de
usuários (por loja), com justificativa registrada — e **nunca** contornando competência fechada ou
dependência que ainda não é tratada com segurança.
