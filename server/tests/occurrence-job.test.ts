import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ findMany: vi.fn(), upsert: vi.fn() }));
const prepare = vi.hoisted(() => vi.fn());
const blocked = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/prisma', () => ({ prisma: { appSetting: db } }));
vi.mock('../src/modules/reminders/occurrence-generation', () => ({ prepareAllReminderOccurrences: prepare }));
vi.mock('../src/modules/upgrades/upgrade.runtime', () => ({ isUpgradeBusinessBlocked: blocked }));

function clock(time: string, date = '2026-11-26') {
  vi.setSystemTime(new Date(date + 'T' + time + ':00+08:00'));
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clock('00:00');
  db.findMany.mockResolvedValue([{ key: 'installedAt', value: 'installed' }]);
  prepare.mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('北京时间期次生成与持久成功日', () => {
  it('连续失败只在零点、十分、二十分和其后各整点重试，次日继续', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    prepare.mockRejectedValue(new Error('部分规则失败'));
    const attempts = [];
    for (let minute = 0; minute < 1440; minute += 10) {
      const time = [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
      clock(time);
      const calls = prepare.mock.calls.length;
      await runOccurrenceJob();
      if (prepare.mock.calls.length !== calls) attempts.push(minute);
    }
    expect(attempts).toEqual([0, 10, 20, ...Array.from({ length: 23 }, (_, i) => (i + 1) * 60)]);
    expect(db.upsert).not.toHaveBeenCalled();
    clock('00:00', '2026-11-27');
    prepare.mockResolvedValue(undefined);
    await runOccurrenceJob();
    expect(db.upsert.mock.calls[0][0].update.value).toBe('2026-11-27');
  });

  it('补齐后标记写入失败不算成功，00:20 成功后当天不再查库', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    prepare.mockRejectedValueOnce(new Error('规则失败'));
    db.upsert.mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue({});
    await runOccurrenceJob();
    for (const slot of ['00:10', '00:20', '01:00', '23:50']) { clock(slot); await runOccurrenceJob(); }
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(db.upsert).toHaveBeenCalledTimes(2);
    expect(db.findMany).toHaveBeenCalledTimes(1);
  });

  it('同日重启读取成功日后直接跳过；升级解除后的首个检查点补缺', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    db.findMany.mockResolvedValue([{ key: 'installedAt', value: 'installed' },
      { key: 'reminders.occurrences.generatedThrough', value: '2026-11-26' }]);
    clock('09:23');
    await runOccurrenceJob();
    expect(prepare).not.toHaveBeenCalled();
    clock('09:30', '2026-11-27');
    blocked.mockReturnValue(true);
    await runOccurrenceJob();
    blocked.mockReturnValue(false);
    clock('09:40', '2026-11-27');
    await runOccurrenceJob();
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('上一轮跨日尚未完成时不叠加，也不把昨天的成功记到今天', async () => {
    const { runOccurrenceJob } = await import('../src/jobs/occurrence-job');
    let finish!: () => void;
    prepare.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    clock('23:00');
    const task = runOccurrenceJob();
    await Promise.resolve();
    clock('00:00', '2026-11-27');
    const same = runOccurrenceJob();
    expect(prepare).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([task, same]);
    expect(db.upsert.mock.calls[0][0].update.value).toBe('2026-11-26');
    await runOccurrenceJob();
    expect(db.upsert.mock.calls[1][0].update.value).toBe('2026-11-27');
  });
});
