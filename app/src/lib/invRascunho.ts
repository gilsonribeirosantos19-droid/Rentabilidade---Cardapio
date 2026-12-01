import { useCallback, useEffect, useRef, useState } from 'react'

// Contagem de inventário que NUNCA se perde (dono, 01/12/2026: deslogou no meio e perdeu tudo).
//  • cada número digitado vai na hora para um RASCUNHO neste aparelho (localStorage);
//  • e é gravado sozinho no banco ~1 s depois (inventario_itens.qtd_contada — só a contagem;
//    o estoque continua mudando SÓ quando o inventário é encerrado);
//  • se o save falhar (sessão caiu, sem internet), o rascunho fica e é recuperado ao reabrir.

const chave = (invId: string) => 'aiko-inv-rascunho-' + invId

export function lerRascunho(invId: string): Record<string, string> {
  try { const v = JSON.parse(localStorage.getItem(chave(invId)) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
function gravarRascunho(invId: string, m: Record<string, string>) {
  try { if (Object.keys(m).length) localStorage.setItem(chave(invId), JSON.stringify(m)); else localStorage.removeItem(chave(invId)) } catch { /* sem storage: segue só com o save no banco */ }
}

export type StatusSalvo = null | 'pendente' | 'salvando' | 'ok' | 'erro'

/** salvar(invId, { itemId: valorDigitado }) grava no banco; o hook cuida de esperar, repetir e do rascunho. */
export function useAutoSalvarContagem(salvar: (invId: string, vals: Record<string, string>) => Promise<void>, delay = 1200) {
  const pend = useRef<{ inv: string | null; vals: Record<string, string> }>({ inv: null, vals: {} })
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const rodando = useRef(false)
  const salvarRef = useRef(salvar)
  salvarRef.current = salvar
  const [status, setStatus] = useState<StatusSalvo>(null)

  const agendar = useCallback((ms: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flushRef.current() }, ms)
  }, [])

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    const inv = pend.current.inv
    if (!inv || rodando.current) return
    const lote = { ...pend.current.vals }
    if (!Object.keys(lote).length) return
    rodando.current = true
    setStatus('salvando')
    let falhou = false
    try {
      await salvarRef.current(inv, lote)
      // tira do pendente/rascunho só o que não foi redigitado enquanto salvava
      if (pend.current.inv === inv) for (const [id, v] of Object.entries(lote)) if (pend.current.vals[id] === v) delete pend.current.vals[id]
      const r = lerRascunho(inv)
      for (const [id, v] of Object.entries(lote)) if (r[id] === v) delete r[id]
      gravarRascunho(inv, r)
    } catch { falhou = true }
    finally { rodando.current = false }
    const sobra = pend.current.inv === inv && Object.keys(pend.current.vals).length > 0
    setStatus(falhou ? 'erro' : sobra ? 'pendente' : 'ok')
    if (sobra) agendar(falhou ? 10000 : delay)   // falhou: tenta de novo em 10 s (o rascunho já está guardado)
  }, [agendar, delay])
  const flushRef = useRef(flush)
  flushRef.current = flush

  /** registra um valor digitado (rascunho na hora + save no banco logo depois) */
  const marcar = useCallback((invId: string, itemId: string, valor: string) => {
    if (pend.current.inv !== invId) pend.current = { inv: invId, vals: {} }   // outro inventário: o anterior fica no rascunho
    pend.current.vals[itemId] = valor
    const r = lerRascunho(invId); r[itemId] = valor; gravarRascunho(invId, r)
    setStatus('pendente')
    agendar(delay)
  }, [agendar, delay])

  /** ao abrir: devolve o que está no rascunho e é diferente do banco (e já agenda o save disso) */
  const recuperar = useCallback((invId: string, doBanco: Record<string, string>): Record<string, string> => {
    const r = lerRascunho(invId), out: Record<string, string> = {}
    for (const [id, v] of Object.entries(r)) {
      if (!(id in doBanco)) { delete r[id]; continue }   // item que não existe mais
      if (doBanco[id] === v) { delete r[id]; continue }   // já está salvo
      out[id] = v
    }
    gravarRascunho(invId, r)
    pend.current = { inv: invId, vals: { ...out } }
    setStatus(Object.keys(out).length ? 'pendente' : null)
    if (Object.keys(out).length) agendar(300)
    return out
  }, [agendar])

  // saiu da aba / apagou a tela / fechou: tenta gravar na hora
  useEffect(() => {
    const h = () => { if (document.visibilityState === 'hidden') void flushRef.current() }
    const u = () => { void flushRef.current() }
    document.addEventListener('visibilitychange', h)
    window.addEventListener('pagehide', u)
    return () => { document.removeEventListener('visibilitychange', h); window.removeEventListener('pagehide', u); clearTimeout(timer.current) }
  }, [])

  return { marcar, flush, recuperar, status }
}

export function textoStatus(s: StatusSalvo): { txt: string; cor: string } | null {
  if (s === 'salvando' || s === 'pendente') return { txt: 'Salvando…', cor: '#64748b' }
  if (s === 'ok') return { txt: '✓ Salvo automaticamente', cor: '#059669' }
  if (s === 'erro') return { txt: '⚠ Sem conexão — guardado neste aparelho, tentando de novo', cor: '#b45309' }
  return null
}
