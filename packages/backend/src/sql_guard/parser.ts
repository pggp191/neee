import { parse, astVisitor, type Statement } from 'pgsql-ast-parser';
import { env } from '../config/env.js';
import {
  GREY_FORBIDDEN_FUNCTION_SET,
  GREY_FORBIDDEN_TABLE_SET,
  GREY_READABLE_SET,
} from './allowlist.js';

export type SqlGuardResult =
  | { ok: true; sql: string }
  | { ok: false; reason: string };

function rejectComments(sql: string): string | null {
  if (/--|\/\*|\*\//.test(sql)) return 'SQL comments are not allowed';
  return null;
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '');
}

function collectCteAliases(stmt: Statement): Set<string> {
  const aliases = new Set<string>();
  if (stmt.type === 'with') {
    for (const bind of stmt.bind ?? []) {
      if (bind.alias?.name) aliases.add(bind.alias.name);
    }
  }
  return aliases;
}

function walkSelectish(
  stmt: Statement,
  cteAliases: Set<string>,
  tables: Set<string>,
  issues: string[],
): void {
  if (stmt.type === 'with') {
    for (const bind of stmt.bind ?? []) {
      walkSelectish(bind.statement, cteAliases, tables, issues);
    }
    walkSelectish(stmt.in, cteAliases, tables, issues);
    return;
  }
  if (stmt.type !== 'select') {
    issues.push(`Only SELECT is allowed inside WITH (got ${stmt.type})`);
    return;
  }

  const from = stmt.from;
  if (!Array.isArray(from)) return;

  const implicit = from.slice(1).filter((item) => item.type === 'table' && !('join' in item && item.join));
  if (implicit.length > 0) {
    issues.push('implicit comma joins are not allowed');
  }

  for (const item of from) {
    if (item.type !== 'table') continue;
    const schema = item.name.schema;
    if (schema && schema !== 'public') {
      issues.push(`schema '${schema}' is not allowed`);
    }
    const name = item.name.name;
    if (name && !cteAliases.has(name)) tables.add(name);
    if (item.join?.type && /cross/i.test(item.join.type)) {
      issues.push('CROSS JOIN is not allowed');
    }
  }
}

function collectFunctions(stmt: Statement): string[] {
  const names: string[] = [];
  astVisitor(() => ({
    call(node) {
      const fn = node.function;
      const name = typeof fn === 'string' ? fn : fn.name;
      if (name) names.push(name.toLowerCase());
    },
  })).statement(stmt);
  return names;
}

function hasLimit(stmt: Statement): boolean {
  if (stmt.type === 'select') return Boolean(stmt.limit?.limit);
  if (stmt.type === 'with') return hasLimit(stmt.in);
  return false;
}

export function validateGreySql(rawSql: string): SqlGuardResult {
  const commentReason = rejectComments(rawSql);
  if (commentReason) return { ok: false, reason: commentReason };

  const trimmed = rawSql.trim();
  if (!trimmed) return { ok: false, reason: 'Empty SQL' };

  const body = stripTrailingSemicolon(trimmed);
  if (body.includes(';')) {
    return { ok: false, reason: 'Multiple statements are not allowed' };
  }

  let statements: Statement[];
  try {
    statements = parse(body);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'SQL parse failed' };
  }

  if (statements.length !== 1) {
    return { ok: false, reason: 'Exactly one statement is required' };
  }

  const stmt = statements[0];
  if (stmt.type !== 'select' && stmt.type !== 'with') {
    return { ok: false, reason: `Only SELECT is allowed (got ${stmt.type})` };
  }

  const cteAliases = collectCteAliases(stmt);
  const tables = new Set<string>();
  const issues: string[] = [];
  walkSelectish(stmt, cteAliases, tables, issues);

  for (const table of tables) {
    if (GREY_FORBIDDEN_TABLE_SET.has(table) || !GREY_READABLE_SET.has(table)) {
      issues.push(`table '${table}' is not on the Grey allowlist`);
    }
  }

  for (const fn of collectFunctions(stmt)) {
    if (GREY_FORBIDDEN_FUNCTION_SET.has(fn)) {
      issues.push(`function '${fn}' is not allowed`);
    }
  }

  if (issues.length > 0) {
    return { ok: false, reason: issues[0] };
  }

  let sql = body;
  if (!hasLimit(stmt)) {
    sql = `${body} LIMIT ${env.SQL_GUARD_MAX_ROWS}`;
  }

  return { ok: true, sql };
}
