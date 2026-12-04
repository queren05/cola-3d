import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { AJUSTES_DEFECTO } from "./coste";
import type { Acceso, Ajustes, Api, Cuenta, Datos, Filamento, Grupo, Pedido, Perfil } from "./types";

/** Supabase: la web solo lee las tablas; todo lo que escribe pasa por las funciones de supabase/schema.sql. */
export function apiSupabase(url: string, key: string, cuentas: boolean, previewFn: boolean): Api {
  const sb: SupabaseClient = createClient(url, key, { auth: { persistSession: cuentas, autoRefreshToken: cuentas } });

  async function rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(error.message.replace(/^.*?: /, ""));
    return data as T;
  }
  const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

  return {
    modo: "supabase",
    cuentas,
    async cargar(): Promise<Datos> {
      const [a, f, p] = await Promise.all([
        sb.from("ajustes").select("*").eq("id", 1).maybeSingle(),
        sb.from("filamentos").select("*").order("orden").order("creado"),
        sb.from("pedidos").select("*").order("creado"),
      ]);
      const err = a.error || f.error || p.error;
      if (err) throw new Error(err.message);
      const aj: Ajustes = a.data
        ? { precio_defecto: num(a.data.precio_defecto), peso_defecto: num(a.data.peso_defecto), luz_hora: num(a.data.luz_hora), merma_pct: num(a.data.merma_pct), bizum: String(a.data.bizum || ""), gratis_g: a.data.gratis_g === undefined || a.data.gratis_g === null ? 50 : num(a.data.gratis_g), pago_minimo: a.data.pago_minimo === undefined || a.data.pago_minimo === null ? 0.5 : num(a.data.pago_minimo), coste_real_kg: a.data.coste_real_kg === undefined || a.data.coste_real_kg === null ? 12 : num(a.data.coste_real_kg), limite_mes_g: a.data.limite_mes_g === undefined || a.data.limite_mes_g === null ? 0 : num(a.data.limite_mes_g), max_pendientes: a.data.max_pendientes === undefined || a.data.max_pendientes === null ? 0 : num(a.data.max_pendientes) }
        : AJUSTES_DEFECTO;
      const filamentos = (f.data || []).map((x) => ({ ...x, precio: x.precio === null ? null : Number(x.precio), peso: num(x.peso), stock_g: num(x.stock_g) })) as Filamento[];
      const pedidos = (p.data || []).map((x) => ({ ...x, coste: num(x.coste) })) as Pedido[];
      // me gusta y guardados (si aún no existen las tablas, la web sigue funcionando)
      const sesionActiva = cuentas ? (await sb.auth.getSession()).data.session : null;
      const nada = Promise.resolve({ data: [] as never[], error: null });
      const [v, g, pf, av, co, de] = await Promise.all([
        sb.from("votos").select("pedido_id,user_id"),
        sesionActiva ? sb.from("guardados").select("pedido_id,lista") : nada,
        sb.from("perfiles").select("user_id,nombre,avatar"),
        sesionActiva ? sb.from("avisos").select("id,pedido_id,texto,creado,leido").order("creado", { ascending: false }).limit(40) : nada,
        sb.from("comentarios").select("id,pedido_id,user_id,nombre,texto,creado").order("creado"),
        sesionActiva ? sb.from("deseos").select("*").order("creado", { ascending: false }) : nada,
      ]);
      const listas = g.error ? [] : ((g.data || []) as { pedido_id: string; lista?: string }[]).map((x) => ({ pedido_id: x.pedido_id, lista: x.lista || "Guardados" }));
      const perfiles: Datos["perfiles"] = {};
      for (const x of (pf.error ? [] : pf.data || []) as { user_id: string; nombre: string; avatar: string }[]) perfiles[x.user_id] = { nombre: x.nombre, avatar: x.avatar };
      return {
        ajustes: aj, filamentos, pedidos, votos: v.error ? [] : (v.data as Datos["votos"]) || [], guardados: [...new Set(listas.map((x) => x.pedido_id))], listas, perfiles,
        avisos: av.error ? [] : (av.data as Datos["avisos"]) || [],
        comentarios: co.error ? [] : (co.data as Datos["comentarios"]) || [],
        deseos: de.error ? [] : (de.data as Datos["deseos"]) || [],
      };
    },
    escuchar(cb) {
      let t: ReturnType<typeof setTimeout> | undefined;
      const aviso = () => {
        clearTimeout(t);
        t = setTimeout(cb, 250);
      };
      const ch = sb
        .channel("cola3d")
        .on("postgres_changes", { event: "*", schema: "public", table: "pedidos" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "filamentos" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "ajustes" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "votos" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "perfiles" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "avisos" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "comentarios" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "deseos" }, aviso)
        .on("postgres_changes", { event: "*", schema: "public", table: "miembros" }, aviso)
        .subscribe();
      // por si el tiempo real se corta: refresco al volver a la pestaña
      const vis = () => document.visibilityState === "visible" && aviso();
      document.addEventListener("visibilitychange", vis);
      // y cada 30 s con la pestaña delante, por si algún aviso del servidor no llega
      const cada = setInterval(() => document.visibilityState === "visible" && cb(), 30_000);
      return () => {
        clearTimeout(t);
        clearInterval(cada);
        document.removeEventListener("visibilitychange", vis);
        sb.removeChannel(ch);
      };
    },
    crearPedido: (p) => rpc("crear_pedido", { p }),
    async subirModelo(f) {
      const { data } = await sb.auth.getSession();
      const uid = data.session?.user.id;
      if (!uid) throw new Error("Entra con tu cuenta");
      const ext = (f.name.match(/\.(3mf|stl)$/i)?.[1] || "").toLowerCase();
      if (!ext) throw new Error("Solo archivos .3mf o .stl");
      if (f.size > 100 * 1024 * 1024) throw new Error("El archivo pasa de 100 MB");
      const ruta = `${uid}/${crypto.randomUUID()}.${ext}`;
      const { error } = await sb.storage.from("modelos").upload(ruta, f, { contentType: "application/octet-stream", upsert: false });
      if (error) throw new Error("No se ha podido subir el archivo");
      return ruta;
    },
    urlModelo: (ruta) => sb.storage.from("modelos").getPublicUrl(ruta).data.publicUrl,
    cancelarPedido: (id, token) => rpc("cancelar_pedido", { p_id: id, p_token: token }),
    comprobarClave: (clave) => rpc<boolean>("comprobar_clave", { p_clave: clave }),
    adminPedido: (clave, id, cambios) => rpc("admin_pedido", { p_clave: clave, p_id: id, p: cambios }),
    async subirFoto(pedidoId, foto) {
      const ruta = `${pedidoId}/${Date.now()}.jpg`;
      const { error } = await sb.storage.from("fotos").upload(ruta, foto, { contentType: "image/jpeg", upsert: false });
      if (error) throw new Error(error.message.includes("row-level") || error.message.includes("Unauthorized") ? "Solo el taller puede subir fotos" : "No se ha podido subir la foto");
      return sb.storage.from("fotos").getPublicUrl(ruta).data.publicUrl;
    },
    async borrarFoto(url) {
      const ruta = url.split("/object/public/fotos/")[1];
      if (ruta) await sb.storage.from("fotos").remove([decodeURIComponent(ruta)]);
    },
    adminBorrarPedido: (clave, id) => rpc("admin_borrar_pedido", { p_clave: clave, p_id: id }),
    adminCrearPieza: (clave, p) => rpc<string>("admin_crear_pieza", { p_clave: clave, p }),
    adminCuentas: (clave) => rpc<Cuenta[]>("admin_cuentas", { p_clave: clave }),
    adminRenombrar: (clave, userId, nombre) => rpc("admin_renombrar", { p_clave: clave, p_user: userId, p_nombre: nombre }),
    async miAcceso() {
      const { data, error } = await sb.rpc("mi_acceso", {});
      // sin el SQL de los grupos todavía: todo como antes
      if (error || !data) return null;
      const d = data as Acceso;
      return { taller: !!d.taller, grupo: d.grupo || null, limite_mes_g: num(d.limite_mes_g), max_pendientes: num(d.max_pendientes), usado_mes_g: num(d.usado_mes_g) };
    },
    unirme: (codigo) => rpc<Grupo>("unirme", { p_codigo: codigo }),
    adminGrupo: (clave, userId, grupo) => rpc("admin_grupo", { p_clave: clave, p_user: userId, p_grupo: grupo }),
    adminGrupos: (clave, userId, grupos) => rpc("admin_grupos", { p_clave: clave, p_user: userId, p_grupos: grupos }),
    adminInvitaciones: (clave) => rpc<{ grupo: Grupo; codigo: string }[]>("admin_invitaciones", { p_clave: clave }),
    adminNuevaInvitacion: (clave, grupo) => rpc<string>("admin_nueva_invitacion", { p_clave: clave, p_grupo: grupo }),
    votar: (id) => rpc<boolean>("votar", { p_id: id }),
    leerAvisos: () => rpc("leer_avisos", {}),
    comentar: (id, texto) => rpc("comentar", { p_id: id, p_texto: texto }),
    borrarComentario: (id) => rpc("borrar_comentario", { p_id: id }),
    crearDeseo: (texto) => rpc("crear_deseo", { p_texto: texto }),
    borrarDeseo: (id) => rpc("borrar_deseo", { p_id: id }),
    adminDeseo: (clave, id, cambios) => rpc("admin_deseo", { p_clave: clave, p_id: id, p: cambios }),
    guardar: (id) => rpc<boolean>("guardar", { p_id: id }),
    guardarEn: (id, lista) => rpc<boolean>("guardar_en", { p_id: id, p_lista: lista }),
    renombrarLista: (lista, nueva) => rpc("renombrar_lista", { p_lista: lista, p_nueva: nueva }),
    borrarLista: (lista) => rpc("borrar_lista", { p_lista: lista }),
    guardarPerfil: async (nombre, avatar) => {
      await rpc("guardar_perfil", { p_nombre: nombre, p_avatar: avatar });
      await sb.auth.refreshSession().catch(() => {});
    },
    async subirAvatar(foto) {
      const { data } = await sb.auth.getSession();
      const uid = data.session?.user.id;
      if (!uid) throw new Error("Entra con tu cuenta");
      const ruta = `${uid}/${Date.now()}.jpg`;
      const { error } = await sb.storage.from("avatares").upload(ruta, foto, { contentType: "image/jpeg" });
      if (error) throw new Error("No se ha podido subir la foto");
      return sb.storage.from("avatares").getPublicUrl(ruta).data.publicUrl;
    },
    pedirIgual: (id, nombre, copias, notas) => rpc("crear_pedido", { p: { copia_de: id, nombre, copias, notas } }),
    marcarVisita: async () => {
      await sb.rpc("marcar_visita", {});
    },
    adminFilamento: (clave, f) => rpc("admin_filamento", { p_clave: clave, f }),
    adminBorrarFilamento: (clave, id) => rpc("admin_borrar_filamento", { p_clave: clave, p_id: id }),
    adminAjustes: (clave, a) => rpc("admin_ajustes", { p_clave: clave, a }),
    adminCambiarClave: (clave, nueva) => rpc("admin_cambiar_clave", { p_clave: clave, p_nueva: nueva }),
    vistaPrevia: previewFn
      ? async (u) => {
          const { data, error } = await sb.functions.invoke("preview", { body: { url: u } });
          if (error || !data) return null;
          return data as { titulo?: string; imagen?: string; perfiles?: Perfil[] };
        }
      : undefined,
    ...(cuentas
      ? {
          async sesion() {
            const { data } = await sb.auth.getSession();
            const u = data.session?.user;
            if (!u) return null;
            return { id: u.id, email: u.email || "", nombre: String(u.user_metadata?.nombre || u.email?.split("@")[0] || "") };
          },
          async entrar(email: string, clave: string) {
            const { error } = await sb.auth.signInWithPassword({ email, password: clave });
            if (error) throw new Error(traducir(error.message));
          },
          async registrar(nombre: string, email: string, clave: string) {
            const { error } = await sb.auth.signUp({ email, password: clave, options: { data: { nombre }, emailRedirectTo: volver() } });
            if (error) throw new Error(traducir(error.message));
          },
          async salir() {
            await sb.auth.signOut();
          },
          soyAdmin: () => rpc<boolean>("soy_admin", {}),
          async recuperar(email: string) {
            const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: volver() });
            if (error) throw new Error(traducir(error.message));
          },
          async nuevaClave(clave: string) {
            const { error } = await sb.auth.updateUser({ password: clave });
            if (error) throw new Error(traducir(error.message));
          },
          alRecuperar(cb: () => void) {
            const { data } = sb.auth.onAuthStateChange((ev) => {
              if (ev === "PASSWORD_RECOVERY") cb();
            });
            return () => data.subscription.unsubscribe();
          },
        }
      : {}),
  };
}

/** la dirección de la web sin la parte de #/… (para los enlaces de los correos) */
const volver = () => location.origin + location.pathname;

function traducir(m: string): string {
  if (/invalid login credentials/i.test(m)) return "Correo o contraseña incorrectos";
  if (/already registered|already exists/i.test(m)) return "Ese correo ya tiene cuenta";
  if (/email not confirmed/i.test(m)) return "Confirma tu correo antes de entrar";
  if (/password.*(at least|characters)/i.test(m)) return "La contraseña necesita al menos 6 caracteres";
  if (/same.*password|different from the old/i.test(m)) return "Pon una contraseña distinta a la anterior";
  if (/email rate limit/i.test(m)) return "Ahora mismo no se pueden mandar más correos. Prueba dentro de un rato";
  if (/security purposes.*after (\d+) seconds/i.test(m)) return `Espera ${m.match(/after (\d+) seconds/i)![1]} segundos y vuelve a probar`;
  if (/rate limit|too many|security purposes/i.test(m)) return "Demasiados intentos, espera un poco";
  if (/invalid.*email|unable to validate email/i.test(m)) return "El correo no es válido";
  return m;
}
