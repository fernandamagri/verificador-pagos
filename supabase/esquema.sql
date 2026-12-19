-- Verificador de pagos: tablas y carpeta de fotos.
-- Pegalo entero en Supabase > SQL Editor > New query y tocá Run.
-- Se puede correr más de una vez: no borra nada que ya exista.

create table if not exists public.vp_extractos (
  id uuid primary key default gen_random_uuid(),
  banco text not null,
  archivo text,
  subido timestamptz not null default now(),
  desde date,
  hasta date,
  columnas jsonb,
  cantidad integer not null default 0
);

create table if not exists public.vp_movimientos (
  id bigserial primary key,
  extracto_id uuid not null references public.vp_extractos(id) on delete cascade,
  banco text not null,
  fecha date not null,
  monto numeric not null,
  descripcion text,
  referencia text
);
create index if not exists vp_movimientos_extracto on public.vp_movimientos (extracto_id);
create index if not exists vp_movimientos_monto_fecha on public.vp_movimientos (monto, fecha);

create table if not exists public.vp_comprobantes (
  id uuid primary key default gen_random_uuid(),
  creado timestamptz not null default now(),
  origen text not null default 'manual',
  foto_path text,
  monto numeric,
  moneda text,
  fecha date,
  hora text,
  nro_operacion text,
  cbu_destino text,
  titular_destino text,
  pagador text,
  cuit_pagador text,
  banco_origen text,
  dudas jsonb,
  veredicto text,
  verificado_en timestamptz,
  hallazgo jsonb,
  alertas jsonb,
  cobrado boolean not null default false,
  nota text
);
create index if not exists vp_comprobantes_creado on public.vp_comprobantes (creado desc);
create index if not exists vp_comprobantes_nro on public.vp_comprobantes (nro_operacion);

create table if not exists public.vp_usados (
  clave text primary key,
  cuando timestamptz not null default now(),
  nota text,
  comprobante_id uuid references public.vp_comprobantes(id) on delete set null
);

-- Datos del negocio que se cargan desde la pantalla Configuración.
create table if not exists public.vp_config (
  clave text primary key,
  valor jsonb,
  actualizado timestamptz not null default now()
);

-- Nadie entra a estas tablas desde afuera: solo la app, con la clave secreta.
alter table public.vp_extractos enable row level security;
alter table public.vp_movimientos enable row level security;
alter table public.vp_comprobantes enable row level security;
alter table public.vp_usados enable row level security;
alter table public.vp_config enable row level security;

-- Carpeta privada para las fotos de los comprobantes.
insert into storage.buckets (id, name, public)
values ('comprobantes', 'comprobantes', false)
on conflict (id) do nothing;
