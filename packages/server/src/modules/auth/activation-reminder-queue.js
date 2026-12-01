import { runsOnCloudflare, workerRuntime } from '../../config/runtime.js';

export const ACTIVATION_REMINDER_TOPIC = 'quickpos-activation-reminders';
export const ACTIVATION_REMINDER_DELAY_SECONDS = 24 * 60 * 60;
export const ACTIVATION_REMINDER_RETENTION_SECONDS = 2 * 24 * 60 * 60;

export async function scheduleActivationReminder(
  storeId,
  { delaySeconds = ACTIVATION_REMINDER_DELAY_SECONDS, sendFn } = {}
) {
  const queue = workerRuntime()?.env.ACTIVATION_REMINDERS;
  if (runsOnCloudflare && !sendFn) {
    if (!queue) throw new Error('Activation reminder queue is missing');
    return queue.send({ storeId }, { delaySeconds });
  }

  const enqueue = sendFn || (await import('@vercel/queue')).send;
  return enqueue(
    ACTIVATION_REMINDER_TOPIC,
    { storeId },
    {
      delaySeconds,
      retentionSeconds: ACTIVATION_REMINDER_RETENTION_SECONDS,
      idempotencyKey: `activation-reminder-${storeId}`,
    }
  );
}
