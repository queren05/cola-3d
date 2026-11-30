-- el taller pide en nombre de alguien con cuenta (mismo cálculo de coste que si lo pidiera él)
create or replace function public.admin_pedir_por(p_clave text, p_user uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_nombre text;
  v_url text := left(trim(coalesce(p->>'url', '')), 500);
  v_lineas jsonb := public._lineas(p->'lineas');
  v_cop int := least(50, greatest(1, coalesce((p->>'copias')::int, 1)));
  v_min int := least(10000, greatest(0, coalesce((p->>'minutos')::int, 0)));
  v_titulo text := left(coalesce(p->>'titulo', ''), 120);
  v_imagen text := left(coalesce(p->>'imagen', ''), 600);
  v_colores int; v_motivo text; v_det jsonb; v_id uuid;
begin
  perform public._exigir_admin(p_clave);
  select coalesce(nullif(left(trim(u.raw_user_meta_data->>'nombre'), 40), ''), split_part(u.email, '@', 1)) into v_nombre
  from auth.users u where u.id = p_user;
  if v_nombre is null then raise exception 'Esa cuenta no existe'; end if;
  if v_url !~* '^https?://([a-z0-9-]+\.)*makerworld\.com(\.cn)?/' then raise exception 'Solo modelos de MakerWorld'; end if;
  v_det := public._coste(v_lineas, v_min, v_cop);
  if (v_det->>'gramos')::numeric <= 0 then raise exception 'Faltan los gramos'; end if;
  v_det := public._aplicar_gratis(v_det, public._gratis_restante(p_user, v_nombre, null));
  select count(*) into v_colores from jsonb_array_elements(v_lineas) e where coalesce((e->>'gramos')::numeric, 0) > 0;
  if coalesce((p->>'otra_impresora')::boolean, false) then v_motivo := 'impresora';
  elsif v_colores > 4 then v_motivo := 'colores'; end if;
  if v_motivo is not null then v_det := v_det || jsonb_build_object('motivo', v_motivo); end if;
  insert into public.pedidos (nombre, user_id, url, titulo, imagen, lineas, minutos, copias, notas, coste, coste_detalle, historial, peticion)
  values (v_nombre, p_user, v_url, v_titulo, v_imagen, v_lineas, v_min, v_cop, left(coalesce(p->>'notas', ''), 600),
    (v_det->>'total')::numeric, v_det, jsonb_build_array(jsonb_build_object('estado', 'pendiente', 'fecha', now())), v_motivo is not null)
  returning id into v_id;
  insert into public.pedido_tokens values (v_id, encode(gen_random_bytes(18), 'hex'));
  return v_id;
end $$;
grant execute on function public.admin_pedir_por(text, uuid, jsonb) to anon, authenticated;
