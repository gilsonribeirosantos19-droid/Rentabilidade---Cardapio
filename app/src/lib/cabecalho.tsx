// Cabeçalho global — "vaga" do seletor de unidade (dono 15/12/2026).
// O seletor de loja fica SEMPRE na mesma posição do cabeçalho. Telas que têm filtro de loja próprio
// (estado local da tela, regra própria) colocam esse filtro na vaga com <NoCabecalho>, em vez de no corpo.
// Só a aba ATIVA ocupa a vaga (as outras abas continuam montadas, escondidas).
import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Vaga = { el: HTMLElement | null; setEl: (el: HTMLElement | null) => void; active: string }
export const VagaCabecalhoCtx = createContext<Vaga>({ el: null, setEl: () => {}, active: '' })
export const TelaKeyCtx = createContext<string>('')

export function NoCabecalho({ children }: { children: ReactNode }) {
  const { el, active } = useContext(VagaCabecalhoCtx)
  const tela = useContext(TelaKeyCtx)
  if (!el || !tela || tela !== active) return null
  return createPortal(children, el)
}
