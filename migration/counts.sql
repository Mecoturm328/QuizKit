\set ON_ERROR_STOP on
SELECT 'SELECT jsonb_object_agg(table_name, row_count) FROM (' ||
       string_agg(format('SELECT %L AS table_name, count(*)::bigint AS row_count FROM %I.%I',
                         tablename, schemaname, tablename), ' UNION ALL ' ORDER BY tablename) ||
       ') AS inventory;'
FROM pg_tables WHERE schemaname = 'public'
\gexec
