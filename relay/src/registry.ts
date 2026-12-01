import { DurableObject } from 'cloudflare:workers';

/**
 * The one list of all families on this relay, so the number of families can be capped: the
 * free Cloudflare quota (requests and rows written a day) covers a few hundred active families.
 * A single instance (`REGISTRY_NAME`). It only knows each family's Durable Object id, never
 * the family id from the invite or anything in it.
 *
 * Families from before the registry add themselves on their next request (`register`), so
 * the count catches up within days; only new families are ever refused.
 */
export class Registry extends DurableObject<Record<string, never>> {
  private sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: Record<string, never>) {
    super(ctx, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS families (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
    `);
  }

  /**
   * Adds a new family unless the relay already has `max`. True when the family is on the
   * list (also when it already was), false when the relay is full.
   */
  reserve(id: string, max: number): boolean {
    if (this.has(id)) return true;
    if (this.count() >= max) return false;
    this.sql.exec('INSERT INTO families (id, created_at) VALUES (?, ?)', id, Date.now());
    return true;
  }

  /** Adds a family that exists already (from before the registry), whatever the cap. */
  register(id: string): void {
    this.sql.exec('INSERT OR IGNORE INTO families (id, created_at) VALUES (?, ?)', id, Date.now());
  }

  /** Takes a deleted family off the list, which frees its place. */
  release(id: string): void {
    this.sql.exec('DELETE FROM families WHERE id = ?', id);
  }

  count(): number {
    return this.sql.exec('SELECT COUNT(*) AS n FROM families').one().n as number;
  }

  private has(id: string): boolean {
    return this.sql.exec('SELECT 1 FROM families WHERE id = ?', id).toArray().length > 0;
  }
}

/** The name of the single Registry instance. */
export const REGISTRY_NAME = 'all-families';
