-- SCRIPT DE MIGRAÇÃO SUPABASE (PROJETO: mhbraffa)
-- Cole e execute este script no "SQL Editor" do Supabase:
-- https://supabase.com/dashboard/project/lvxluxcinohxnzddzhhh/sql/new

-- 1. Garantir colunas fiscais (ISS Retido / Alíquota de Tomador com 6 casas decimais) na tabela de clientes
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS retain_iss BOOLEAN DEFAULT FALSE;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS iss_rate NUMERIC(10, 6);

-- 2. Criar tabela de configurações do sistema na nuvem (Asaas, SMTP, Evolution, ISS Prestador, Templates, Webhook)
CREATE TABLE IF NOT EXISTS public.system_settings (
    key TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 3. Desativar RLS na tabela system_settings (seguindo o padrão atual do projeto)
ALTER TABLE public.system_settings DISABLE ROW LEVEL SECURITY;
