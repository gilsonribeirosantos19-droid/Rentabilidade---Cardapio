import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { supabase } from './supabase'
import { useAuth } from './auth'

// is_cd = FINALIDADE da unidade (Configurações › Lojas › "Esta loja é um CD"). Nunca decidir pelo nome.
export type Loja = { id: string; nome: string; cnpj?: string; is_cd?: boolean }
// lojasVenda / cdIds: regra do dono (10/12) — unidade CD NÃO entra no custo dos pratos, na Engenharia
// de Cardápio nem no CMV teórico sobre vendas. Estoque/custo médio/transferências continuam usando `lojas`.
type LojaCtx = { lojas: Loja[]; lojasVenda: Loja[]; cdIds: Set<string>; lojaId: string | null; setLojaId: (id: string | null) => void }

const Ctx = createContext<LojaCtx>({ lojas: [], lojasVenda: [], cdIds: new Set(), lojaId: null, setLojaId: () => {} })
export const useLoja = () => useContext(Ctx)

export function LojaProvider({ children }: { children: ReactNode }) {
  const { tenantId } = useAuth()
  const [lojas, setLojas] = useState<Loja[]>([])
  const [lojaId, setLojaId] = useState<string | null>(null)

  useEffect(() => {
    if (!tenantId) { setLojas([]); setLojaId(null); return }
    let alive = true
    supabase.from('lojas').select('id,nome,cnpj,is_cd').eq('tenant_id', tenantId).eq('ativo', true).order('nome').then(({ data }) => {
      if (!alive) return
      const ls = (data ?? []) as Loja[]
      setLojas(ls)
      // 1 loja → auto-seleciona; várias → "Todas" (null). (A tela de Ficha usa Ponta Negra
      // por conta própria quando o global está em "Todas" — ver FichasTecnicas.)
      setLojaId(ls.length === 1 ? ls[0].id : null)
    })
    return () => { alive = false }
  }, [tenantId])

  const lojasVenda = useMemo(() => lojas.filter((l) => !l.is_cd), [lojas])
  const cdIds = useMemo(() => new Set(lojas.filter((l) => l.is_cd).map((l) => l.id)), [lojas])

  return <Ctx.Provider value={{ lojas, lojasVenda, cdIds, lojaId, setLojaId }}>{children}</Ctx.Provider>
}
