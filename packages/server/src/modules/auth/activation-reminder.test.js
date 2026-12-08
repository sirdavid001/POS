import { describe, expect, test, vi } from 'vitest';
import { buildActivationReminder } from './activation-reminder.js';
import { withWorkerRuntime } from '../../config/runtime.js';
import {
  ACTIVATION_REMINDER_DELAY_SECONDS,
  scheduleActivationReminder,
} from './activation-reminder-queue.js';

describe('activation reminder queue', () => {
  test('queues a 24-hour reminder and supports immediate backfills', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await withWorkerRuntime({ ACTIVATION_REMINDERS: { send } }, {}, async () => {
      await scheduleActivationReminder(42);
      await scheduleActivationReminder(17, { delaySeconds: 0 });
    });

    expect(ACTIVATION_REMINDER_DELAY_SECONDS).toBe(86400);
    expect(send.mock.calls).toEqual([[{ storeId: 42 }, { delaySeconds: 86400 }], [{ storeId: 17 }, { delaySeconds: 0 }]]);
  });

  test('reports an unavailable queue instead of accepting a reminder', async () => {
    await expect(scheduleActivationReminder(42)).rejects.toThrow('queue is missing');
  });

  test('builds a professional activation email without support BCC content', () => {
    const message = buildActivationReminder({
      name: 'Store Owner',
      storeName: 'Example Store',
      activationUrl: 'https://quickpos.com.ng/account#billing',
      supportEmail: 'support@quickpos.com.ng',
    });

    expect(message.subject).toContain('Example Store');
    expect(message.html).toContain('Activate QuickPOS');
    expect(message.html).toContain('NGN or USD');
    expect(message.text).toContain('account#billing');
  });
});
