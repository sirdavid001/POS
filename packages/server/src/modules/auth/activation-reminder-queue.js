import { workerRuntime } from '../../config/runtime.js';

export const ACTIVATION_REMINDER_DELAY_SECONDS = 24 * 60 * 60;

export async function scheduleActivationReminder(
  storeId,
  { delaySeconds = ACTIVATION_REMINDER_DELAY_SECONDS } = {}
) {
  const queue = workerRuntime()?.env.ACTIVATION_REMINDERS;
  if (!queue) throw new Error('Activation reminder queue is missing');
  return queue.send({ storeId }, { delaySeconds });
}
