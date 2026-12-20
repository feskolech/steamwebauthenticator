import { execute } from '../db/pool';

const STALE_PENDING_RECONCILE_MINUTES = 2;
const STALE_PENDING_TTL_MINUTES = 30;
/** A bot claim ('processing') older than this belongs to a callback that died before releasing it. */
const STALE_PROCESSING_MINUTES = 2;

/** Stale 'processing' claims go back to 'pending' if Steam still lists them, otherwise to 'expired'. */
async function sweepStaleProcessing(
  accountId: number,
  kind: 'trade' | 'login' | 'other',
  activeConfirmationIds: string[]
): Promise<void> {
  const stale = `account_id = ?
       AND kind = ?
       AND status = 'processing'
       AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`;
  if (activeConfirmationIds.length === 0) {
    await execute(`UPDATE confirmations_cache SET status = 'expired', updated_at = UTC_TIMESTAMP() WHERE ${stale}`, [
      accountId,
      kind,
      STALE_PROCESSING_MINUTES
    ]);
    return;
  }

  const placeholders = activeConfirmationIds.map(() => '?').join(', ');
  const params = [accountId, kind, STALE_PROCESSING_MINUTES, ...activeConfirmationIds];
  await execute(
    `UPDATE confirmations_cache SET status = 'pending', updated_at = UTC_TIMESTAMP()
     WHERE ${stale} AND confirmation_id IN (${placeholders})`,
    params
  );
  await execute(
    `UPDATE confirmations_cache SET status = 'expired', updated_at = UTC_TIMESTAMP()
     WHERE ${stale} AND confirmation_id NOT IN (${placeholders})`,
    params
  );
}

export async function expireStalePendingByKind(
  accountId: number,
  kind: 'trade' | 'login' | 'other',
  activeConfirmationIds: string[]
): Promise<void> {
  await sweepStaleProcessing(accountId, kind, activeConfirmationIds);

  if (activeConfirmationIds.length === 0) {
    await execute(
      `UPDATE confirmations_cache
       SET status = 'expired', updated_at = UTC_TIMESTAMP()
       WHERE account_id = ?
         AND kind = ?
         AND status = 'pending'
         AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`,
      [accountId, kind, STALE_PENDING_TTL_MINUTES]
    );
    return;
  }

  const placeholders = activeConfirmationIds.map(() => '?').join(', ');
  await execute(
    `UPDATE confirmations_cache
     SET status = 'expired', updated_at = UTC_TIMESTAMP()
     WHERE account_id = ?
       AND kind = ?
       AND status = 'pending'
       AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
       AND confirmation_id NOT IN (${placeholders})`,
    [accountId, kind, STALE_PENDING_RECONCILE_MINUTES, ...activeConfirmationIds]
  );
}
