import { useQuery } from '@tanstack/react-query'
import { supabase } from './supabase'
import { useAuth } from './auth'
import { ALWAYS_KEYS } from '../shell/nav'

// RBAC — enforcement de "visualizar" por módulo (Fase 1). Modelo SEGURO ("só grupos configurados"):
//  • admin (role começa com 'admin')         → vê tudo (nunca trava)
//  • grupo SEM matriz de permissões           → vê tudo (como era antes)
//  • grupo COM matriz                         → só os módulos marcados como "visualizar"
// A matriz vem da tela Config › Permissões (tabela `permissoes`: perfil=nome do grupo, modulo, visualizar...).

type PermRow = { modulo: string; visualizar?: boolean; criar?: boolean; editar?: boolean; excluir?: boolean }

// A matriz (tela Config › Permissões) agora guarda uma linha POR TELA — `permissoes.modulo` = a key
// do menu (ex.: 'estoque/entradas'). O enforcement é 1:1: pode ver a tela = o visualizar daquela key.

export function usePerms() {
  const { usuario } = useAuth()
  const role = usuario?.role || usuario?.perfil || ''
  const isAdmin = role.toLowerCase().startsWith('admin')
  const grupo = usuario?.grupo || ''   // o que a pessoa PODE ver vem do GRUPO (não da rota/role)
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['rbac-perms', usuario?.tenant_id, grupo],
    enabled: !!usuario?.tenant_id && !!grupo && !isAdmin,
    queryFn: async () => { const { data } = await supabase.from('permissoes').select('modulo,visualizar,criar,editar,excluir').eq('tenant_id', usuario!.tenant_id!).eq('perfil', grupo); return (data ?? []) as PermRow[] },
  })

  const byKey = new Map(rows.map((r) => [r.modulo, r]))
  const configurado = rows.length > 0   // "só grupos configurados": sem matriz = sem restrição

  // Exceções de Estoque (decisão 09/12): só aparece se a validação estiver LIGADA no tenant e o papel
  // for aprovador (mesma regra do banco: lower(role || perfil) ∈ papeis_aprovadores). Vale até para admin.
  const papel = String((usuario?.role || '').trim() || usuario?.perfil || '').toLowerCase()
  const { data: excAcesso = false } = useQuery({
    queryKey: ['exc-acesso', usuario?.tenant_id, papel], enabled: !!usuario?.tenant_id, staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('estoque_validacao_config').select('*').eq('tenant_id', usuario!.tenant_id!).maybeSingle()
      if (error || !data) return false
      const d = data as { ativo?: boolean; papeis_aprovadores?: string[] | null }
      return !!d.ativo && (d.papeis_aprovadores ?? ['admin', 'supervisor']).map((p) => p.toLowerCase()).includes(papel)
    },
  })

  // pode VER a tela? admin ou grupo não-configurado → sempre. Senão, "visualizar" daquela tela.
  // Tela que NÃO está na matriz salva (ex.: recém-criada) → não bloqueia.
  const podeVer = (navKey: string): boolean => {
    if (navKey === 'estoque/excecoes' && !excAcesso) return false
    if (navKey === 'estoque/conferencia-custo' && !isAdmin) return false   // só administrador (dono)
    if (isAdmin || !configurado || ALWAYS_KEYS.has(navKey)) return true
    const r = byKey.get(navKey)
    if (!r) return true
    return r.visualizar === true
  }

  // pode EDITAR (criar/editar/excluir)? Controle Total = sim; Somente Leitura = não.
  const podeEditar = (navKey: string): boolean => {
    if (isAdmin || !configurado) return true
    const r = byKey.get(navKey)
    if (!r) return true
    return r.criar === true || r.editar === true || r.excluir === true
  }

  return { podeVer, podeEditar, isAdmin, configurado, loading: isLoading }
}
