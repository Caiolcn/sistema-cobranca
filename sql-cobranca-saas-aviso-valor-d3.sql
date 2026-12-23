-- Aviso de valor novo na mensagem do D+3 (venc_vencido) da cobrança do Mensalli.
--
-- Coloca o espaço {{aviso_valor}} logo depois da linha "Plano X · R$ Y".
-- A função cobranca-saas troca esse espaço por uma frase SÓ para quem ainda
-- está na tabela antiga (2025) e vai mudar de valor se não pagar, e só a
-- partir da virada (01/01/2027). Para todo o resto, o espaço some.
--
-- ORDEM: rode este SQL SÓ DEPOIS de publicar a função cobranca-saas nova.
-- A função antiga não conhece {{aviso_valor}} e mandaria o texto cru.
--
-- Pode rodar mais de uma vez: se o espaço já estiver lá, não muda nada.

UPDATE public.templates_admin
SET mensagem   = replace(mensagem, 'Plano {{plano}} · *R$ {{valor}}*', 'Plano {{plano}} · *R$ {{valor}}*{{aviso_valor}}'),
    updated_at = now()
WHERE tipo = 'venc_vencido'
  AND mensagem LIKE '%Plano {{plano}} · *R$ {{valor}}*%'
  AND mensagem NOT LIKE '%{{aviso_valor}}%';

-- Conferência: tem_aviso deve vir true
SELECT tipo, mensagem LIKE '%{{aviso_valor}}%' AS tem_aviso, updated_at
FROM public.templates_admin
WHERE tipo = 'venc_vencido';
