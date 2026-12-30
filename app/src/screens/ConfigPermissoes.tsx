import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useToastErr } from '../lib/toast'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { MODULES, ADMIN_ONLY_KEYS, ALWAYS_KEYS, type Module } from '../shell/nav'
import { PORTAL_PERM_MODULE } from '../lib/portalPerms'
import './config.css'

// Configurações › Permissões — grupos de acesso (grupos_acesso) + vincular usuários
// (usuarios.role = nome do grupo) + matriz de permissões por módulo (permissoes).

type Grupo = { id: string; nome: string; ativo?: boolean }
type Usuario = { id: string; nome?: string; email?: string; role?: string; grupo?: string | null; ativo?: boolean }
type Perm = { modulo: string; visualizar?: boolean; criar?: boolean; editar?: boolean; excluir?: boolean }

// A matriz espelha o MENU real (nav.ts): módulo → seção → tela. Cada TELA é uma linha de permissão
// (permissoes.modulo = a key do menu, ex.: 'estoque/entradas'). Admin-only e a Home ficam fora.
type NavLeaf = { key: string; label: string }
const PERM_MODULES = [...MODULES.filter((m) => !m.home), PORTAL_PERM_MODULE]   // + Portal (S1: só configura)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const leavesOf = (s: any): NavLeaf[] => ('group' in s ? s.items : [s]).filter((l: NavLeaf) => !ADMIN_ONLY_KEYS.has(l.key) && !ALWAYS_KEYS.has(l.key))
const modLeaves = (m: Module): NavLeaf[] => (m.sections ?? []).flatMap((s) => leavesOf(s))
const ALL_KEYS: string[] = PERM_MODULES.flatMap((m) => modLeaves(m)).map((l) => l.key)

// === Central de Permissões: os OUTROS sistemas da rede (Checklist/Avaliações/Manutenção).
// Guardado em `permissoes_sistemas` (tenant·perfil·sistema·modulo·nivel). Nível: 0 oculto · 1 ver · 2 editar.
// 1º incremento ADITIVO: só CONFIGURA (ainda não bloqueia nada). Cada sistema passa a obedecer quando ligarmos.
const SISTEMAS_EXT: { key: string; nome: string; cor: string; mods: string[] }[] = [
  { key: 'checklist', nome: 'Checklist', cor: '#14315F', mods: ['Hoje', 'Painel', 'Não Conformidades', 'Avaliações', 'Histórico', 'Equipe', 'Modelos', 'Usuários e Lojas', 'Empresas'] },
  { key: 'avaliacoes', nome: 'Avaliações', cor: '#2563eb', mods: ['Início', 'Avaliações', 'Comentários', 'Tratativas', 'Relatórios', 'Exportações', 'QR Codes', 'Configurações'] },
  { key: 'manutencao', nome: 'Manutenção', cor: '#b45309', mods: ['Painel', 'Programação Anual', 'Pendências por Loja', 'Solicitações', 'Histórico', 'Cadastros', 'Configurações'] },
]
const skey = (sis: string, mod: string) => sis + '|' + mod

type PState = Record<string, { hab: boolean; ct: boolean }>

export function ConfigPermissoes() {
  const { tenantId } = useAuth()
  const qc = useQueryClient()
  const [selId, setSelId] = useState<string | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [nome, setNome] = useState('')
  const [tab, setTab] = useState<'usuarios' | 'perms'>('usuarios')
  const [vinc, setVinc] = useState<Set<string>>(new Set())
  const [buscaUser, setBuscaUser] = useState('')          // Membros: busca por nome/e-mail
  const [soGrupo, setSoGrupo] = useState(true)            // Membros: mostrar só quem é do grupo
  const [perms, setPerms] = useState<PState>({})
  const [sysPerms, setSysPerms] = useState<Record<string, number>>({})   // Central: sistema|modulo → nível (0/1/2)
  const [sysOpen, setSysOpen] = useState<Set<string>>(new Set())         // cards de sistema recolhidos por padrão
  const { toast, setToast, showToast } = useToastErr(2600, 7000)

  const { data: grupos = [] } = useQuery({
    queryKey: ['cfg-grupos', tenantId], enabled: !!tenantId,
    queryFn: async () => { const { data } = await supabase.from('grupos_acesso').select('*').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as Grupo[] },
  })
  const { data: usuarios = [] } = useQuery({
    queryKey: ['cfg-perm-usuarios', tenantId], enabled: !!tenantId,
    queryFn: async () => { const { data } = await supabase.from('usuarios').select('*').eq('tenant_id', tenantId).order('nome'); return (data ?? []) as Usuario[] },
  })

  const grp = grupos.find((g) => g.id === selId)
  const isAdmin = (grp?.nome || '').toLowerCase() === 'administrador'
  const aberto = isNew || !!grp

  // permissões do grupo selecionado
  const { data: permData } = useQuery({
    queryKey: ['cfg-perm', tenantId, grp?.nome], enabled: !!tenantId && !!grp,
    queryFn: async () => { const { data } = await supabase.from('permissoes').select('modulo,visualizar,criar,editar,excluir').eq('tenant_id', tenantId).eq('perfil', grp!.nome); return (data ?? []) as Perm[] },
  })

  // Central: acesso do grupo aos OUTROS sistemas (tabela nova permissoes_sistemas)
  const { data: sysData } = useQuery({
    queryKey: ['cfg-perm-sys', tenantId, grp?.nome], enabled: !!tenantId && !!grp,
    queryFn: async () => { const { data } = await supabase.from('permissoes_sistemas').select('sistema,modulo,nivel').eq('tenant_id', tenantId).eq('perfil', grp!.nome); return (data ?? []) as { sistema: string; modulo: string; nivel: number }[] },
  })

  // init matriz quando carrega permissões / troca grupo
  useEffect(() => {
    if (!grp) return
    const out: PState = {}
    ALL_KEYS.forEach((k) => {
      if (isAdmin) { out[k] = { hab: true, ct: true }; return }
      const p = (permData ?? []).find((x) => x.modulo === k)
      // Portal sem linha salva = como é hoje (o Portal ainda não obedece à matriz: tudo liberado pelo papel)
      if (!p && k.startsWith('portal/')) { out[k] = { hab: true, ct: true }; return }
      const hab = p?.visualizar === true
      const ct = !!(p?.visualizar && (p.criar || p.editar || p.excluir))
      out[k] = { hab, ct }
    })
    setPerms(out)
  }, [permData, grp?.nome, isAdmin])

  // init matriz dos OUTROS sistemas (Central)
  useEffect(() => {
    if (!grp) return
    const out: Record<string, number> = {}
    SISTEMAS_EXT.forEach((s) => s.mods.forEach((m) => {
      if (isAdmin) { out[skey(s.key, m)] = 2; return }
      const r = (sysData ?? []).find((x) => x.sistema === s.key && x.modulo === m)
      out[skey(s.key, m)] = r ? Number(r.nivel) : 0
    }))
    setSysPerms(out)
  }, [sysData, grp?.nome, isAdmin])

  // ao trocar de grupo: AIKO aberto, os outros sistemas recolhidos
  useEffect(() => { setSysOpen(new Set(['aiko'])) }, [grp?.nome])

  // init vínculos de usuário quando troca grupo
  useEffect(() => {
    if (!grp) { setVinc(new Set()); return }
    setVinc(new Set(usuarios.filter((u) => u.grupo === grp.nome).map((u) => u.id)))
  }, [grp?.nome, usuarios])

  const selecionar = (id: string) => { const g = grupos.find((x) => x.id === id); if (!g) return; setSelId(id); setIsNew(false); setNome(g.nome); setTab('usuarios') }
  const novo = () => { setSelId(null); setIsNew(true); setNome(''); setTab('usuarios'); setVinc(new Set()) }
  const fechar = () => { setSelId(null); setIsNew(false); setNome('') }

  const grupoSaveMut = useMutation({
    mutationFn: async () => {
      const n = nome.trim(); if (!n) throw new Error('Informe o nome do grupo.')
      if (selId) { const { error } = await supabase.from('grupos_acesso').update({ nome: n }).eq('id', selId); if (error) throw error; return selId }
      const { data, error } = await supabase.from('grupos_acesso').insert({ tenant_id: tenantId, nome: n, ativo: true }).select('id').single(); if (error) throw error
      return (data as { id: string }).id
    },
    onSuccess: (id) => { qc.invalidateQueries({ queryKey: ['cfg-grupos'] }); setSelId(id); setIsNew(false); showToast(selId ? 'Grupo atualizado.' : 'Grupo criado.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })
  const grupoDelMut = useMutation({
    mutationFn: async () => {
      if (!selId || !grp) return
      // tira o grupo de permissão dos usuários deste grupo (a rota/role deles NÃO muda)
      await supabase.from('usuarios').update({ grupo: null }).eq('tenant_id', tenantId).eq('grupo', grp.nome)
      const { error } = await supabase.from('grupos_acesso').delete().eq('id', selId); if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['cfg-grupos'] }); qc.invalidateQueries({ queryKey: ['cfg-perm-usuarios'] }); fechar(); showToast('Grupo excluído.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })
  const [delAsk, setDelAsk] = useState(false)

  const vincSaveMut = useMutation({
    mutationFn: async () => {
      if (!grp) return
      for (const u of usuarios) {
        const nowIn = vinc.has(u.id), wasIn = u.grupo === grp.nome
        if (nowIn && !wasIn) { const { error } = await supabase.from('usuarios').update({ grupo: grp.nome }).eq('id', u.id); if (error) throw error }
        else if (!nowIn && wasIn) { const { error } = await supabase.from('usuarios').update({ grupo: null }).eq('id', u.id); if (error) throw error }
      }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['cfg-perm-usuarios'] }); showToast('Vínculos salvos.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })

  const permSaveMut = useMutation({
    mutationFn: async () => {
      if (!grp) return
      // 1) permissões do AIKO (tabela permissoes)
      const rows = ALL_KEYS.map((k) => { const s = perms[k] || { hab: false, ct: false }; return { tenant_id: tenantId, perfil: grp.nome, modulo: k, visualizar: s.hab, criar: s.hab && s.ct, editar: s.hab && s.ct, excluir: s.hab && s.ct } })
      const { error } = await supabase.from('permissoes').upsert(rows, { onConflict: 'tenant_id,perfil,modulo' }); if (error) throw error
      // 2) permissões dos OUTROS sistemas (tabela permissoes_sistemas) — o mesmo botão salva tudo.
      //    SEGURANÇA: só grava um sistema se o grupo tem ALGO liberado nele. Sistema sem nada marcado
      //    = NÃO controlado (apaga as linhas) → cai no fallback, pra NÃO trancar gerente real sem querer.
      const grants = SISTEMAS_EXT.map((s) => ({ s, has: s.mods.some((m) => (sysPerms[skey(s.key, m)] || 0) > 0) }))
      const sysRows = grants.filter((g) => g.has).flatMap(({ s }) => s.mods.map((m) => ({ tenant_id: tenantId, perfil: grp.nome, sistema: s.key, modulo: m, nivel: sysPerms[skey(s.key, m)] || 0 })))
      if (sysRows.length) { const { error: e2 } = await supabase.from('permissoes_sistemas').upsert(sysRows, { onConflict: 'tenant_id,perfil,sistema,modulo' }); if (e2) throw e2 }
      const semNada = grants.filter((g) => !g.has).map((g) => g.s.key)
      if (semNada.length) { const { error: e3 } = await supabase.from('permissoes_sistemas').delete().eq('tenant_id', tenantId).eq('perfil', grp.nome).in('sistema', semNada); if (e3) throw e3 }
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['cfg-perm'] }); qc.invalidateQueries({ queryKey: ['cfg-perm-sys'] }); showToast('Permissões salvas.') },
    onError: (e: Error) => showToast('Erro: ' + e.message, true),
  })

  // handlers da matriz
  const setMod = (id: string, next: { hab: boolean; ct: boolean }) => setPerms((p) => ({ ...p, [id]: next }))
  const onHab = (id: string, checked: boolean) => setMod(id, { hab: checked, ct: checked ? (perms[id]?.ct ?? false) : false })
  const onCT = (id: string, checked: boolean) => setMod(id, { hab: checked ? true : (perms[id]?.hab ?? false), ct: checked })
  const onSL = (id: string, checked: boolean) => setMod(id, { hab: checked, ct: false })
  // "marcar tudo" no cabeçalho do módulo (igual ao Everest)
  const setModAll = (m: Module, col: 'hab' | 'ct', val: boolean) => setPerms((p) => {
    const n = { ...p }
    modLeaves(m).forEach(({ key }) => { const cur = n[key] || { hab: false, ct: false }; n[key] = col === 'hab' ? { hab: val, ct: val ? cur.ct : false } : { hab: val ? true : cur.hab, ct: val } })
    return n
  })

  // handlers da matriz dos OUTROS sistemas — MESMA semântica do AIKO, guardada em nível 0/1/2:
  // 0 = oculto · 1 = Habilitado+Somente Leitura (só vê) · 2 = Habilitado+Controle Total (vê e edita)
  const setSys = (key: string, nivel: number) => setSysPerms((p) => ({ ...p, [key]: nivel }))
  const onHabSys = (key: string, checked: boolean) => setSys(key, checked ? ((sysPerms[key] ?? 0) === 2 ? 2 : 1) : 0)
  const onCTSys = (key: string, checked: boolean) => setSys(key, checked ? 2 : ((sysPerms[key] ?? 0) >= 1 ? 1 : 0))
  const onSLSys = (key: string, checked: boolean) => setSys(key, checked ? 1 : 0)
  const setSysAll = (s: (typeof SISTEMAS_EXT)[number], col: 'hab' | 'ct', val: boolean) => setSysPerms((p) => {
    const n = { ...p }
    s.mods.forEach((m) => { const key = skey(s.key, m); const cur = n[key] ?? 0; n[key] = col === 'hab' ? (val ? (cur === 2 ? 2 : 1) : 0) : (val ? 2 : (cur >= 1 ? 1 : 0)) })
    return n
  })

  const toggleVinc = (id: string) => setVinc((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })

  const grupoAtual = useMemo(() => Object.fromEntries(usuarios.map((u) => [u.id, u.grupo])) as Record<string, string | null | undefined>, [usuarios])

  return (
    <div className="cfg-screen">
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '11px 14px', margin: '12px 0 14px', fontSize: 12.5, color: '#166534', lineHeight: 1.5 }}>
        <span style={{ fontSize: 16, flexShrink: 0 }}>✅</span>
        <div><b>Controle de acesso por tela ATIVO.</b> Em cada tela escolha <b>“Somente Leitura”</b> (só vê) ou <b>“Controle Total”</b> (vê e edita) — o app <b>esconde do menu</b> as telas não marcadas e <b>esconde os botões de criar/editar/excluir</b> em quem for Somente Leitura. <b>Administrador vê tudo</b>; grupo <b>sem matriz</b> também (nada muda até você configurar). <br/>🔒 As regras também são <b>travadas no banco</b>: só o administrador altera grupos e permissões (não dá pra burlar pela API).</div>
      </div>

      <div className="perm-wrap">
        {/* ESQUERDA: grupos */}
        <div className="grp-panel">
          <div className="grp-head"><span className="lbl">Grupos de Acesso</span><button className="cfg-btn pri" style={{ height: 28, padding: '0 10px', fontSize: 12 }} onClick={novo}>+ Novo</button></div>
          {grupos.length === 0 ? <div className="grp-note" style={{ textAlign: 'center' }}>Nenhum grupo cadastrado</div>
            : grupos.map((g) => (
              <div key={g.id} className={'grp-item' + (g.id === selId ? ' on' : '')} onClick={() => selecionar(g.id)}>
                <span className="nm">{g.nome}</span>
                <span className={'st badge ' + (g.ativo !== false ? 'ok' : 'off')}>{g.ativo !== false ? 'Ativo' : 'Inativo'}</span>
              </div>
            ))}
        </div>

        {/* DIREITA: detalhe ou vazio */}
        {!aberto ? (
          <div className="grp-empty">Selecione um grupo para gerenciar (ou clique em “+ Novo”).</div>
        ) : (
          <div className="grp-detail">
            <div className="grp-dh">
              <input className="grp-nome-in" placeholder="Nome do grupo" value={nome} onChange={(e) => setNome(e.target.value)} disabled={isAdmin} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
                <button className="cfg-btn pri" style={{ height: 32 }} disabled={isAdmin || grupoSaveMut.isPending} onClick={() => grupoSaveMut.mutate()}>{grupoSaveMut.isPending ? 'Salvando…' : 'Salvar grupo'}</button>
                {selId && !isAdmin && <button className="cfg-btn danger" style={{ height: 32 }} onClick={() => setDelAsk(true)}>Excluir</button>}
                <button className="grp-x" onClick={fechar}>×</button>
              </div>
            </div>

            <div className="grp-tabs">
              <button className={tab === 'usuarios' ? 'on' : ''} onClick={() => setTab('usuarios')}>Membros</button>
              <button className={tab === 'perms' ? 'on' : ''} onClick={() => setTab('perms')} disabled={isNew}>Permissões</button>
            </div>

            {/* ABA MEMBROS */}
            {tab === 'usuarios' && (
              isNew ? <div className="grp-note">Salve o grupo primeiro para vincular usuários.</div>
                : (() => {
                  const membroDe = (u: Usuario) => vinc.has(u.id) || grupoAtual[u.id] === grp?.nome
                  const termo = buscaUser.trim().toLowerCase()
                  const lista = usuarios
                    .filter((u) => !termo || (u.nome || '').toLowerCase().includes(termo) || (u.email || '').toLowerCase().includes(termo))
                    .filter((u) => !soGrupo || membroDe(u))
                    .sort((a, b) => (membroDe(b) ? 1 : 0) - (membroDe(a) ? 1 : 0) || (a.nome || '').localeCompare(b.nome || ''))
                  const noGrupo = usuarios.filter(membroDe).length
                  const segBtn = (on: boolean, left: boolean): CSSProperties => ({ border: 0, borderRight: left ? '1px solid #e2e8f0' : '0', background: on ? '#f97316' : '#fff', color: on ? '#fff' : '#64748b', font: 'inherit', fontSize: 12, fontWeight: 600, padding: '7px 13px', cursor: 'pointer' })
                  return (
                    <>
                      <div className="grp-note">Usuários marcados pertencem ao grupo <b>{grp?.nome}</b> — <b>{noGrupo}</b> no grupo. Marque para adicionar, desmarque para remover.</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '0 0 10px', flexWrap: 'wrap' }}>
                        <input value={buscaUser} onChange={(e) => setBuscaUser(e.target.value)} placeholder="Buscar por nome ou e-mail…"
                          style={{ flex: 1, minWidth: 180, border: '1px solid #e2e8f0', borderRadius: 8, padding: '8px 11px', font: 'inherit', fontSize: 13 }} />
                        <div style={{ display: 'inline-flex', border: '1px solid #e2e8f0', borderRadius: 8, overflow: 'hidden' }}>
                          <button type="button" onClick={() => setSoGrupo(true)} style={segBtn(soGrupo, true)}>Do grupo</button>
                          <button type="button" onClick={() => setSoGrupo(false)} style={segBtn(!soGrupo, false)}>Todos</button>
                        </div>
                      </div>
                      <table className="vinc-tbl">
                        <thead><tr><th style={{ width: 40 }}>Sel.</th><th>Login / E-mail</th><th>Nome</th><th>Grupo Atual</th><th>Situação</th></tr></thead>
                        <tbody>
                          {lista.length === 0 ? <tr><td colSpan={5} style={{ color: '#94a3b8', padding: 14 }}>{soGrupo ? 'Nenhum usuário neste grupo ainda. Use “Todos” para adicionar.' : 'Nenhum usuário encontrado.'}</td></tr>
                            : lista.map((u) => (
                              <tr key={u.id}>
                                <td><input type="checkbox" checked={vinc.has(u.id)} onChange={() => toggleVinc(u.id)} /></td>
                                <td className="mono" style={{ fontSize: 11.5, color: '#475569' }}>{u.email || '—'}</td>
                                <td>{u.nome || '—'}</td>
                                <td style={{ fontSize: 11.5, color: '#64748b' }}>{grupoAtual[u.id] || '—'}</td>
                                <td><span className={'badge ' + (u.ativo !== false ? 'ok' : 'off')}>{u.ativo !== false ? 'Ativo' : 'Inativo'}</span></td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                      <div className="grp-foot"><button className="cfg-btn pri" disabled={vincSaveMut.isPending} onClick={() => vincSaveMut.mutate()}>{vincSaveMut.isPending ? 'Salvando…' : 'Salvar membros'}</button></div>
                    </>
                  )
                })()
            )}

            {/* ABA PERMISSÕES — AIKO + outros sistemas da rede, tudo numa aba só */}
            {tab === 'perms' && !isNew && (
              <>
                <div className="grp-note">O que o grupo <b>{grp?.nome}</b> acessa em cada sistema. Por tela: <b>Habilitado</b> (vê) · <b>Controle Total</b> (vê e edita) · <b>Somente Leitura</b>. O app esconde do menu o que não estiver habilitado. <br/>💡 Nos <b>outros sistemas</b>: deixar um sistema <b>sem nenhum módulo marcado = NÃO controlado</b> (a pessoa vê tudo, como hoje). Marque ao menos um módulo para o AIKO passar a mandar naquele sistema.</div>

                {/* CARD AIKO (sistema principal) */}
                {(() => {
                  const aikoOpen = sysOpen.has('aiko')
                  const libTelas = ALL_KEYS.filter((k) => perms[k]?.hab).length
                  return (
                    <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 12, overflow: 'hidden' }}>
                      <div onClick={() => setSysOpen((o) => { const n = new Set(o); n.has('aiko') ? n.delete('aiko') : n.add('aiko'); return n })}
                        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: '#f8fafc', borderBottom: aikoOpen ? '1px solid #eef2f7' : '0', cursor: 'pointer', userSelect: 'none' }}>
                        <span style={{ fontSize: 10, color: '#94a3b8', display: 'inline-block', transform: aikoOpen ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>▶</span>
                        <div style={{ width: 28, height: 28, borderRadius: 7, background: 'linear-gradient(135deg,#14315F,#f97316)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 800 }}>A</div>
                        <b style={{ fontSize: 13.5 }}>AIKO — Estoque / ERP</b>
                        <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 700, color: '#f97316', background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 20, padding: '2px 8px' }}>sistema principal</span>
                        <span style={{ marginLeft: 'auto', fontSize: 11.5, color: libTelas > 0 ? '#16a34a' : '#94a3b8', fontWeight: libTelas > 0 ? 600 : 400 }}>{libTelas} telas liberadas</span>
                      </div>
                      {aikoOpen && (
                        <table className="perm-matrix">
                          <thead><tr><th style={{ minWidth: 240 }}>Módulo / Tela</th><th className="pc">Habilitado</th><th className="pc">Controle Total</th><th className="pc">Somente Leitura</th></tr></thead>
                          <tbody>
                            {PERM_MODULES.map((m) => {
                              const keys = modLeaves(m).map((l) => l.key)
                              if (!keys.length) return null
                              const allHab = keys.every((k) => perms[k]?.hab)
                              const allCt = keys.every((k) => perms[k]?.ct)
                              return (
                                <Fragment key={m.id}>
                                  <tr className="grp-row">
                                    <td><b>{m.label}</b>{m.id === 'portal' && <span style={{ marginLeft: 8, fontSize: 11, color: '#94a3b8', fontWeight: 400 }}>só configuração — o Portal ainda segue o papel do usuário</span>}</td>
                                    <td className="pc"><input type="checkbox" disabled={isAdmin} checked={allHab} onChange={(e) => setModAll(m, 'hab', e.target.checked)} /></td>
                                    <td className="pc"><input type="checkbox" disabled={isAdmin} checked={allCt} onChange={(e) => setModAll(m, 'ct', e.target.checked)} /></td>
                                    <td className="pc" />
                                  </tr>
                                  {(m.sections ?? []).map((s, i) => {
                                    const items = leavesOf(s)
                                    if (!items.length) return null
                                    return (
                                      <Fragment key={i}>
                                        {'group' in s && <tr className="sub-row"><td colSpan={4} style={{ paddingLeft: 24, fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '.04em' }}>{s.group}</td></tr>}
                                        {items.map((it) => {
                                          const st = perms[it.key] || { hab: false, ct: false }
                                          const sl = st.hab && !st.ct
                                          return (
                                            <tr key={it.key} className={isAdmin ? 'perm-disabled' : ''}>
                                              <td style={{ paddingLeft: 36 }}>{it.label}</td>
                                              <td className="pc"><input type="checkbox" checked={st.hab} disabled={isAdmin} onChange={(e) => onHab(it.key, e.target.checked)} /></td>
                                              <td className="pc"><input type="checkbox" checked={st.ct} disabled={isAdmin} onChange={(e) => onCT(it.key, e.target.checked)} /></td>
                                              <td className="pc"><input type="checkbox" checked={sl} disabled={isAdmin} onChange={(e) => onSL(it.key, e.target.checked)} /></td>
                                            </tr>
                                          )
                                        })}
                                      </Fragment>
                                    )
                                  })}
                                </Fragment>
                              )
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )
                })()}

                {/* CARDS dos outros sistemas da rede */}
                {SISTEMAS_EXT.map((s) => { const aberto = sysOpen.has(s.key); const liberados = s.mods.filter((m) => (sysPerms[skey(s.key, m)] || 0) > 0).length; return (
                  <div key={s.key} style={{ border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 12, overflow: 'hidden' }}>
                    <div onClick={() => setSysOpen((o) => { const n = new Set(o); n.has(s.key) ? n.delete(s.key) : n.add(s.key); return n })}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: '#f8fafc', borderBottom: aberto ? '1px solid #eef2f7' : '0', cursor: 'pointer', userSelect: 'none' }}>
                      <span style={{ fontSize: 10, color: '#94a3b8', display: 'inline-block', transform: aberto ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }}>▶</span>
                      <div style={{ width: 28, height: 28, borderRadius: 7, background: s.cor, color: '#fff', display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 800 }}>{s.nome[0]}</div>
                      <b style={{ fontSize: 13.5 }}>{s.nome}</b>
                      <span style={{ marginLeft: 'auto', fontSize: 11.5, color: liberados > 0 ? '#16a34a' : '#94a3b8', fontWeight: liberados > 0 ? 600 : 400 }}>{liberados > 0 ? `${liberados} de ${s.mods.length} módulos` : 'não controlado (vê tudo)'}</span>
                    </div>
                    {aberto && <table className="perm-matrix">
                      <thead><tr><th style={{ minWidth: 200 }}>Módulo</th><th className="pc">Habilitado</th><th className="pc">Controle Total</th><th className="pc">Somente Leitura</th></tr></thead>
                      <tbody>
                        <tr className="grp-row">
                          <td><b>Todos os módulos</b></td>
                          <td className="pc"><input type="checkbox" disabled={isAdmin} checked={s.mods.every((m) => (sysPerms[skey(s.key, m)] ?? 0) >= 1)} onChange={(e) => setSysAll(s, 'hab', e.target.checked)} /></td>
                          <td className="pc"><input type="checkbox" disabled={isAdmin} checked={s.mods.every((m) => (sysPerms[skey(s.key, m)] ?? 0) >= 2)} onChange={(e) => setSysAll(s, 'ct', e.target.checked)} /></td>
                          <td className="pc" />
                        </tr>
                        {s.mods.map((m) => { const key = skey(s.key, m); const lvl = sysPerms[key] ?? 0; const hab = lvl >= 1, ct = lvl >= 2, sl = lvl === 1; return (
                          <tr key={m} className={isAdmin ? 'perm-disabled' : ''}>
                            <td style={{ paddingLeft: 28 }}>{m}</td>
                            <td className="pc"><input type="checkbox" checked={hab} disabled={isAdmin} onChange={(e) => onHabSys(key, e.target.checked)} /></td>
                            <td className="pc"><input type="checkbox" checked={ct} disabled={isAdmin} onChange={(e) => onCTSys(key, e.target.checked)} /></td>
                            <td className="pc"><input type="checkbox" checked={sl} disabled={isAdmin} onChange={(e) => onSLSys(key, e.target.checked)} /></td>
                          </tr>
                        ) })}
                      </tbody>
                    </table>}
                  </div>
                ) })}

                {!isAdmin && <div className="grp-foot"><button className="cfg-btn pri" disabled={permSaveMut.isPending} onClick={() => permSaveMut.mutate()}>{permSaveMut.isPending ? 'Salvando…' : 'Salvar permissões'}</button></div>}
                {isAdmin && <div className="grp-note">O grupo <b>Administrador</b> tem acesso total e não pode ser editado.</div>}
              </>
            )}
          </div>
        )}
      </div>

      <div className="adm-aviso">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth={2}><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
        <span><b>Administrador</b> — tem acesso total e não pode ser editado nem excluído.</span>
      </div>

      {delAsk && (
        <div className="cfg-ov" onClick={(e) => { if (e.target === e.currentTarget) setDelAsk(false) }}>
          <div className="cfg-modal" style={{ width: 'min(400px,94vw)' }}>
            <div className="mh"><h2>Excluir grupo</h2><button className="mx" onClick={() => setDelAsk(false)}>✕</button></div>
            <div className="mb"><p style={{ fontSize: 13, color: '#334155' }}>Excluir o grupo <b>{grp?.nome}</b>? Os usuários deste grupo ficam sem perfil.</p></div>
            <div className="mf">
              <button className="cfg-btn" onClick={() => setDelAsk(false)}>Cancelar</button>
              <button className="cfg-btn danger" disabled={grupoDelMut.isPending} onClick={() => { grupoDelMut.mutate(); setDelAsk(false) }}>Excluir</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={'cfg-toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
    </div>
  )
}
