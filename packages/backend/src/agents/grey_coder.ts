import {
  GeneratedQueryRequestSchema,
  GeneratedQueryResultSchema,
  type GeneratedQueryRequest,
  type GeneratedQueryResult,
} from '@gwen/shared';
import { env } from '../config/env.js';
import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { GREY_READABLE_TABLES } from '../sql_guard/allowlist.js';
import { validateGreySql } from '../sql_guard/parser.js';
import { ollamaGenerate } from '../utils/ollama.js';

const SYSTEM_PROMPT = `You are Grey. Draft exactly ONE PostgreSQL SELECT (or WITH of SELECTs) that answers the question.
Rules:
- No DDL, DML, comments, semicolons (except an optional trailing one), SET, COPY, or SELECT INTO.
- No CROSS JOIN and no comma joins (FROM a, b).
- Tables you may use: ${GREY_READABLE_TABLES.join(', ')}.
- Never touch users, outbox_events, intent_embeddings, ledger_embeddings, library_documents, library_chunks.
- Include LIMIT ${env.SQL_GUARD_MAX_ROWS} or lower.
Return ONLY the SQL text.`;

export class GreyCoderAgent {
  public static async draftSelect(request: GeneratedQueryRequest): Promise<{ sql: string }> {
    const parsed = GeneratedQueryRequestSchema.parse(request);
    const sql = (
      await ollamaGenerate({
        model: env.MODEL_CODER,
        system: SYSTEM_PROMPT,
        prompt: parsed.question,
        temperature: 0.1,
      })
    )
      .replace(/^```sql\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    return { sql };
  }

  public static async draftAndGuard(request: GeneratedQueryRequest): Promise<GeneratedQueryResult> {
    const parsed = GeneratedQueryRequestSchema.parse(request);
    const { sql } = await this.draftSelect(parsed);
    const guard = validateGreySql(sql);

    await db.insert(auditLogs).values({
      action: guard.ok ? 'GREY_SQL_ACCEPTED' : 'GREY_SQL_REJECTED',
      actor: 'grey_coder',
      entityId: parsed.requestedBy,
      metadata: { question: parsed.question, sql, reason: guard.ok ? null : guard.reason },
    });

    return GeneratedQueryResultSchema.parse({
      question: parsed.question,
      sql,
      accepted: guard.ok,
      rejectionReason: guard.ok ? null : guard.reason,
      rows: [],
      rowCount: 0,
      truncated: false,
      executedAt: null,
    });
  }
}
