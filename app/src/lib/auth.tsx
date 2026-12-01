import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { setSentryUser } from './sentry'

export type Usuario = {
  id: string
  nome?: string
  email?: string
  role?: string
  perfil?: string
  tenant_id?: string
  loja_id?: string | null
  lojas_acesso?: string[] | null   // supervisor: lojas concedidas (null/vazio = todas)
  grupo?: string | null            // grupo de PERMISSÃO (separado do role/rota) — RBAC
}

type AuthCtx = {
  session: Session | null
  usuario: Usuario | null
  tenantId: string | null
  loading: boolean
  recovery: boolean                 // veio de um link "esqueci minha senha" → mostrar tela de nova senha
  clearRecovery: () => void
  signIn: (email: string, senha: string) => Promise<{ error?: string }>
  signOut: () => Promise<void>
}

const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx)
export const useAuth = () => useContext(Ctx)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [usuario, setUsuario] = useState<Usuario | null>(null)
  const [loading, setLoading] = useState(true)
  const [recovery, setRecovery] = useState(false)

  async function loadUsuario(s: Session | null, attempt = 0) {
    if (!s) {
      setUsuario(null)
      return
    }
    const { data, error } = await supabase
      .from('usuarios')
      .select('*')
      .eq('id', s.user.id)
      .limit(1)
      .maybeSingle()
    if (data) { setUsuario(data as Usuario); setSentryUser(data as Usuario); return }
    // Não veio a linha. Dois motivos logo após login / renovação de token idle:
    //  • ERRO (RLS/rede enquanto o token novo se estabiliza), ou
    //  • VAZIO sem erro (a leitura correu na frente do token → RLS devolveu nada).
    // Nos DOIS casos tentamos de novo (o perfil já carregado NUNCA é rebaixado — perder o
    // `perfil` faria o gerente cair no sistema principal). Sem o retry no caso VAZIO, em conexão
    // fria a pessoa caía numa tela sem tenant_id (sem menu) até dar F5.
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)))
      return loadUsuario(s, attempt + 1)
    }
    // Mantém o perfil anterior se houver; só usa o fallback mínimo (id/email) quando
    // realmente não existe linha em `usuarios` (sem erro) e nada foi carregado ainda.
    setUsuario((prev) => prev ?? (error ? null : { id: s.user.id, email: s.user.email }))
  }

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session)
      await loadUsuario(data.session)
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((evt, s) => {
      if (evt === 'PASSWORD_RECOVERY') setRecovery(true)   // clicou no link de redefinição de senha
      setSession(s)
      void loadUsuario(s)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // Logout automático por INATIVIDADE (30 min sem uso) — segurança: se a pessoa esquecer
  // logada no computador, a sessão cai sozinha e cobra senha de novo.
  // Correção (dono, 01/12/2026: "deslogou com eu usando e perdi o inventário"):
  //  • a atividade é COMPARTILHADA entre as abas (localStorage) — antes uma aba parada do AIKO
  //    deslogava e derrubava junto a aba que estava em uso;
  //  • 1 minuto antes aparece "Você ainda está aí?" com botão para continuar;
  //  • tela do celular apagada conta como inatividade (ao voltar, confere o tempo real).
  const [avisoSaida, setAvisoSaida] = useState<number | null>(null)
  const avisoRef = useRef<number | null>(null)
  const marcarAtividade = useRef<() => void>(() => {})
  useEffect(() => {
    if (!session) { avisoRef.current = null; setAvisoSaida(null); return }
    const LIMITE = 30 * 60 * 1000   // 30 minutos
    const AVISO = 60 * 1000         // avisa no último minuto
    const KEY = 'aiko-ultima-atividade'
    let ultima = Date.now(), ultimaGravada = 0
    const gravar = (agora: number) => { if (agora - ultimaGravada > 5000) { ultimaGravada = agora; try { localStorage.setItem(KEY, String(agora)) } catch { /* sem storage: vale só esta aba */ } } }
    const marca = () => { ultima = Date.now(); gravar(ultima); if (avisoRef.current != null) { avisoRef.current = null; setAvisoSaida(null) } }
    marcarAtividade.current = () => { ultimaGravada = 0; marca() }
    const tick = () => {
      let ult = ultima
      try { ult = Math.max(ult, Number(localStorage.getItem(KEY)) || 0) } catch { /* idem */ }
      const parado = Date.now() - ult
      if (parado >= LIMITE) { avisoRef.current = null; setAvisoSaida(null); void signOut(); return }
      if (parado >= LIMITE - AVISO) { const s = Math.ceil((LIMITE - parado) / 1000); if (avisoRef.current !== s) { avisoRef.current = s; setAvisoSaida(s) } }
      else if (avisoRef.current != null) { avisoRef.current = null; setAvisoSaida(null) }
    }
    const eventos: (keyof WindowEventMap)[] = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click', 'wheel', 'input']
    eventos.forEach((e) => window.addEventListener(e, marca, { passive: true }))
    const vis = () => { if (document.visibilityState === 'visible') tick() }
    document.addEventListener('visibilitychange', vis)
    ultimaGravada = 0; marca()
    const iv = setInterval(tick, 1000)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', vis); eventos.forEach((e) => window.removeEventListener(e, marca)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!session])

  async function signIn(email: string, senha: string) {
    const { error } = await supabase.auth.signInWithPassword({ email, password: senha })
    if (error) return { error: error.message }
    return {}
  }

  async function signOut() {
    setSentryUser(null)
    await supabase.auth.signOut()
  }

  return (
    <Ctx.Provider
      value={{ session, usuario, tenantId: usuario?.tenant_id ?? null, loading, recovery, clearRecovery: () => setRecovery(false), signIn, signOut }}
    >
      {children}
      {session && avisoSaida != null && (
        <div role="alertdialog" aria-modal="true" aria-labelledby="aiko-aviso-saida" style={{ position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(15,23,42,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 14, padding: '22px 24px', maxWidth: 380, width: '100%', boxShadow: '0 20px 50px rgba(0,0,0,.25)', textAlign: 'center', fontFamily: 'inherit' }}>
            <div id="aiko-aviso-saida" style={{ fontSize: 17, fontWeight: 800, color: '#0f172a', marginBottom: 6 }}>Você ainda está aí?</div>
            <div style={{ fontSize: 13.5, color: '#475569', marginBottom: 16 }}>Por segurança, o sistema vai sair em <b>{avisoSaida}s</b> por falta de uso. O que você digitou no inventário já está salvo.</div>
            <button autoFocus onClick={() => marcarAtividade.current()} style={{ background: '#1d4ed8', color: '#fff', border: 'none', borderRadius: 9, padding: '11px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer', width: '100%' }}>Continuar conectado</button>
          </div>
        </div>
      )}
    </Ctx.Provider>
  )
}
